use std::time::{Duration, Instant};

use futures_util::StreamExt;
use reqwest::RequestBuilder;
use serde::Serialize;
use serde_json::{json, Map, Value};
use tauri::ipc::Channel;

use super::{ProviderCallError, ProviderTimeoutPolicy};
use super::errors::{provider_error_metadata, request_error, safe_provider_error};
use super::transport::{retry_after_ms, run_cancellable_chat_request};

// Hard transport guards. They bound stream memory independently from model/output settings.
pub(super) const MAX_PENDING_SSE_EVENT_BYTES: usize = 2 * 1024 * 1024;
pub(super) const MAX_ACCUMULATED_STREAM_DATA_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "event", content = "data")]
pub(crate) enum ProviderStreamEvent {
    TttWaiting,
    TttReady,
    Started { provider_request_id: Option<String> },
    ContentDelta { content: String },
    Finished { finish_reason: Option<String> },
}

#[derive(Debug)]
pub(super) struct StreamingChatResult {
    pub(super) payload: Value,
    pub(super) response_evidence: Box<super::response_evidence::ProviderResponseEvidence>,
    pub(super) request_id: Option<String>,
    pub(super) semantic_output_started: bool,
    pub(super) continuation_diagnostics: ProviderContinuationStreamDiagnostics,
}

#[derive(Clone, Debug, Default, Serialize)]
pub(super) struct ProviderContinuationStreamDiagnostics {
    pub(super) raw_sse_events: u64,
    pub(super) received_reasoning_detail_items: u64,
    pub(super) logical_reasoning_blocks: u64,
    pub(super) reasoning_details_present: bool,
}

#[derive(Debug, PartialEq)]
pub(super) enum SseFrame {
    Comment,
    Data(String),
}

#[derive(Default)]
pub(super) struct SseDecoder {
    buffer: Vec<u8>,
}

impl SseDecoder {
    pub(super) fn push(&mut self, bytes: &[u8]) -> Result<Vec<SseFrame>, ProviderCallError> {
        // Only the last three buffered bytes can participate in a delimiter
        // split across the old/new chunk boundary. Starting there avoids
        // rescanning the entire growing event for every network chunk.
        let mut search_from = self.buffer.len().saturating_sub(3);
        self.buffer.extend_from_slice(bytes);
        let mut frames = Vec::new();
        while let Some((boundary, delimiter_len)) = next_event_boundary(&self.buffer, search_from) {
            if boundary > MAX_PENDING_SSE_EVENT_BYTES {
                return Err(stream_size_error(
                    "provider SSE event exceeded the maximum buffered event size",
                ));
            }
            let event = self.buffer.drain(..boundary).collect::<Vec<_>>();
            self.buffer.drain(..delimiter_len);
            if let Some(frame) = parse_sse_event(&event)? {
                frames.push(frame);
            }
            // drain() changed every offset. Scan the remaining bytes once
            // from their new beginning so multiple events in one chunk are
            // still decoded in order.
            search_from = 0;
        }
        if self.buffer.len() > MAX_PENDING_SSE_EVENT_BYTES {
            return Err(stream_size_error(
                "provider SSE event exceeded the maximum buffered event size",
            ));
        }
        Ok(frames)
    }

    pub(super) fn finish(&mut self) -> Result<Vec<SseFrame>, ProviderCallError> {
        if self.buffer.is_empty() {
            return Ok(Vec::new());
        }
        if self.buffer.len() > MAX_PENDING_SSE_EVENT_BYTES {
            return Err(stream_size_error(
                "provider SSE event exceeded the maximum buffered event size",
            ));
        }
        let event = std::mem::take(&mut self.buffer);
        Ok(parse_sse_event(&event)?.into_iter().collect())
    }
}

fn next_event_boundary(buffer: &[u8], search_from: usize) -> Option<(usize, usize)> {
    let mut index = search_from.min(buffer.len());
    while index < buffer.len() {
        match buffer[index] {
            b'\r'
                if index + 3 < buffer.len()
                    && buffer[index + 1] == b'\n'
                    && buffer[index + 2] == b'\r'
                    && buffer[index + 3] == b'\n' =>
            {
                return Some((index, 4));
            }
            b'\n' if index + 1 < buffer.len() && buffer[index + 1] == b'\n' => {
                return Some((index, 2));
            }
            _ => {}
        }
        index += 1;
    }
    None
}

fn stream_size_error(message: &str) -> ProviderCallError {
    ProviderCallError::new("response_body_too_large", message, "reading_body")
}

fn parse_sse_event(event: &[u8]) -> Result<Option<SseFrame>, ProviderCallError> {
    if event.is_empty() {
        return Ok(None);
    }
    let text = std::str::from_utf8(event).map_err(|error| {
        ProviderCallError::new(
            "response_body_decode",
            format!("provider SSE event was not valid UTF-8: {error}"),
            "parsing_body",
        )
    })?;
    let mut data_lines = Vec::new();
    let mut saw_comment = false;
    for raw_line in text.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if line.starts_with(':') {
            saw_comment = true;
            continue;
        }
        if let Some(value) = line.strip_prefix("data:") {
            data_lines.push(value.strip_prefix(' ').unwrap_or(value).to_string());
        }
    }
    if !data_lines.is_empty() {
        Ok(Some(SseFrame::Data(data_lines.join("\n"))))
    } else if saw_comment {
        Ok(Some(SseFrame::Comment))
    } else {
        Ok(None)
    }
}

use super::reasoning::route_tags;

#[derive(Default)]
struct LiveVisibleContentFilter {
    custom: bool,
    final_started: bool,
    pending: String,
    reasoning_close_tag: Option<&'static str>,
}

impl LiveVisibleContentFilter {
    fn filter_content(&mut self, value: Option<&Value>) -> String {
        match value {
            Some(Value::String(text)) => self.push_text(text),
            Some(Value::Array(parts)) => {
                let mut visible = String::new();
                for part in parts {
                    match part {
                        Value::String(text) => visible.push_str(&self.push_text(text)),
                        Value::Object(_) => {
                            let kind = part
                                .get("type")
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_ascii_lowercase();
                            let reasoning_part =
                                kind.contains("reason") || kind.contains("think") || kind.contains("thought");
                            if reasoning_part {
                                continue;
                            }
                            let text = part
                                .get("text")
                                .and_then(Value::as_str)
                                .or_else(|| part.pointer("/text/value").and_then(Value::as_str));
                            if let Some(text) = text {
                                visible.push_str(&self.push_text(text));
                            }
                        }
                        _ => {}
                    }
                }
                visible
            }
            _ => String::new(),
        }
    }

    fn push_text(&mut self, text: &str) -> String {
        if self.final_started { return text.to_string(); }
        self.pending.push_str(text);
        let mut visible = String::new();

        loop {
            if let Some(close_tag) = self.reasoning_close_tag {
                let lower = self.pending.to_ascii_lowercase();
                if let Some(offset) = lower.find(close_tag) {
                    let end = offset + close_tag.len();
                    self.pending.drain(..end);
                    self.reasoning_close_tag = None;
                    continue;
                }

                let keep = longest_ascii_suffix_prefix(&self.pending, &[close_tag]);
                if keep == 0 {
                    self.pending.clear();
                } else if self.pending.len() > keep {
                    self.pending.drain(..self.pending.len() - keep);
                }
                break;
            }

            let trimmed = self.pending.trim_start();
            if trimmed.is_empty() { break; }
            let whitespace = self.pending.len() - trimmed.len();
            let lower = trimmed.to_ascii_lowercase();
            if let Some((open, close)) = route_tags(self.custom).find(|(open, _)| lower.starts_with(*open)) {
                self.pending.drain(..whitespace + open.len());
                self.reasoning_close_tag = Some(*close);
                continue;
            }
            // A tag can be split across SSE chunks. Hold only the undecided
            // leading prefix; never rescan JSON or final prose for later tags.
            if route_tags(self.custom).any(|(open, _)| open.starts_with(lower.as_str())) { break; }
            self.final_started = true;
            visible.push_str(&std::mem::take(&mut self.pending));
            break;
        }

        visible
    }

    fn finish(&mut self) -> String {
        if self.reasoning_close_tag.is_some() {
            self.pending.clear();
            return String::new();
        }
        std::mem::take(&mut self.pending)
    }
}

fn longest_ascii_suffix_prefix(value: &str, candidates: &[&str]) -> usize {
    let lower = value
        .as_bytes()
        .iter()
        .map(u8::to_ascii_lowercase)
        .collect::<Vec<_>>();
    candidates
        .iter()
        .flat_map(|candidate| 1..candidate.len())
        .filter(|length| *length <= lower.len())
        .filter(|length| {
            let suffix = &lower[lower.len() - *length..];
            candidates.iter().any(|candidate| {
                candidate.len() > *length && &candidate.as_bytes()[..*length] == suffix
            })
        })
        .max()
        .unwrap_or(0)
}

#[derive(Default)]
struct OpenRouterReasoningDetailsAccumulator {
    details: Vec<Value>,
    field_seen: bool,
    received_items: u64,
}

impl OpenRouterReasoningDetailsAccumulator {
    fn ingest(&mut self, value: Option<&Value>) -> Result<(), &'static str> {
        let Some(value) = value else { return Ok(()); };
        if value.is_null() {
            return Ok(());
        }
        let Value::Array(items) = value else {
            return Err("provider streaming reasoning_details must be an array or null when present");
        };
        self.field_seen = true;
        self.received_items = self.received_items.saturating_add(items.len() as u64);
        for detail in items {
            if let Some(last) = self.details.last_mut() {
                if merge_openrouter_reasoning_delta(last, detail) {
                    continue;
                }
            }
            self.details.push(detail.clone());
        }
        Ok(())
    }
}

fn detail_has_only_known_keys(object: &Map<String, Value>, allowed: &[&str]) -> bool {
    object.keys().all(|key| allowed.contains(&key.as_str()))
}

fn nullable_string_field(value: Option<&Value>) -> bool {
    matches!(value, None | Some(Value::Null) | Some(Value::String(_)))
}

fn compatible_identity_string(left: &Map<String, Value>, right: &Map<String, Value>, key: &str) -> bool {
    let left_value = left.get(key);
    let right_value = right.get(key);
    if !nullable_string_field(left_value) || !nullable_string_field(right_value) {
        return false;
    }
    match (left_value, right_value) {
        (Some(Value::String(a)), Some(Value::String(b))) => a == b,
        (Some(Value::String(_)), None)
        | (None, Some(Value::String(_)))
        | (Some(Value::Null), Some(Value::String(_)))
        | (Some(Value::String(_)), Some(Value::Null)) => false,
        _ => true,
    }
}

fn compatible_fillable_string(left: &Map<String, Value>, right: &Map<String, Value>, key: &str) -> bool {
    let left_value = left.get(key);
    let right_value = right.get(key);
    if !nullable_string_field(left_value) || !nullable_string_field(right_value) {
        return false;
    }
    match (left_value, right_value) {
        (Some(Value::String(a)), Some(Value::String(b))) if !a.is_empty() && !b.is_empty() => a == b,
        _ => true,
    }
}

fn merge_late_format(left: &mut Map<String, Value>, right: &Map<String, Value>) {
    let left_missing = !matches!(left.get("format"), Some(Value::String(value)) if !value.is_empty());
    if left_missing {
        if let Some(Value::String(format)) = right.get("format") {
            if !format.is_empty() {
                left.insert("format".to_string(), Value::String(format.clone()));
            }
        }
    }
}

fn merge_late_signature(left: &mut Map<String, Value>, right: &Map<String, Value>) {
    let left_missing = !matches!(left.get("signature"), Some(Value::String(value)) if !value.is_empty());
    if left_missing {
        if let Some(Value::String(signature)) = right.get("signature") {
            if !signature.is_empty() {
                left.insert("signature".to_string(), Value::String(signature.clone()));
            }
        }
    }
}

// OpenRouter stream canonicalization is intentionally narrow: only contiguous
// summary/text deltas with compatible known identity/format fields may merge.
// Stream `index` is preserved from the first delta but is not used as block identity.
fn merge_openrouter_reasoning_delta(last: &mut Value, next: &Value) -> bool {
    let (Some(last_object), Some(next_object)) = (last.as_object_mut(), next.as_object()) else {
        return false;
    };
    let Some(last_type) = last_object.get("type").and_then(Value::as_str) else { return false; };
    let Some(next_type) = next_object.get("type").and_then(Value::as_str) else { return false; };
    if last_type != next_type || !matches!(last_type, "reasoning.summary" | "reasoning.text") {
        return false;
    }
    let is_text = last_type == "reasoning.text";

    let (payload_key, allowed): (&str, &[&str]) = if is_text {
        ("text", &["type", "text", "signature", "id", "format", "index"])
    } else {
        ("summary", &["type", "summary", "id", "format", "index"])
    };
    if !detail_has_only_known_keys(last_object, allowed) || !detail_has_only_known_keys(next_object, allowed) {
        return false;
    }
    if !compatible_identity_string(last_object, next_object, "id")
        || !compatible_fillable_string(last_object, next_object, "format")
    {
        return false;
    }
    if is_text && !compatible_fillable_string(last_object, next_object, "signature") {
        return false;
    }
    let next_fragment = match next_object.get(payload_key) {
        Some(Value::String(fragment)) => fragment.as_str(),
        None | Some(Value::Null)
            if is_text && matches!(next_object.get("signature"), Some(Value::String(value)) if !value.is_empty()) => "",
        _ => return false,
    };
    let Some(Value::String(last_fragment)) = last_object.get_mut(payload_key) else { return false; };
    last_fragment.push_str(next_fragment);
    merge_late_format(last_object, next_object);
    if is_text {
        merge_late_signature(last_object, next_object);
    }
    true
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum StreamingFlavor {
    #[default]
    OpenRouter,
    CustomOpenAi,
    Mistral,
    Blackbox,
    Zai,
    Deepseek,
}

#[derive(Default)]
pub(super) struct OpenRouterStreamAccumulator {
    flavor: StreamingFlavor,
    content: String,
    reasoning: String,
    zai_reasoning_content: String,
    zai_reasoning_format_invalid: bool,
    reasoning_details: OpenRouterReasoningDetailsAccumulator,
    custom_reasoning_details: Vec<Value>,
    custom_reasoning_details_seen: bool,
    mistral_content: Vec<Value>,
    mistral_saw_thinking: bool,
    finish_reason: Option<String>,
    native_finish_reason: Option<String>,
    actual_model: Option<String>,
    actual_provider: Option<String>,
    response_id: Option<String>,
    usage: Option<Value>,
    openrouter_metadata: Option<Value>,
    accumulated_stream_data_bytes: usize,
    raw_sse_events: u64,
    live_visible_content_filter: LiveVisibleContentFilter,
    done: bool,
    pub(super) semantic_output_started: bool,
}

impl OpenRouterStreamAccumulator {
    pub(super) fn custom_openai() -> Self { Self { flavor: StreamingFlavor::CustomOpenAi, ..Self::default() } }
    fn mistral() -> Self { Self { flavor: StreamingFlavor::Mistral, ..Self::default() } }
    fn blackbox() -> Self { Self { flavor: StreamingFlavor::Blackbox, ..Self::default() } }
    fn zai() -> Self { Self { flavor: StreamingFlavor::Zai, ..Self::default() } }
    pub(super) fn deepseek() -> Self { Self { flavor: StreamingFlavor::Deepseek, ..Self::default() } }

    fn process_frame_with_events(&mut self, frame: SseFrame, secret: &str, request_id: Option<&str>) -> Result<Vec<ProviderStreamEvent>, ProviderCallError> {
        match frame {
            SseFrame::Comment => Ok(Vec::new()),
            SseFrame::Data(data) => self.process_data_with_events(&data, secret, request_id),
        }
    }

    pub(super) fn process_data_with_events(&mut self, data: &str, secret: &str, request_id: Option<&str>) -> Result<Vec<ProviderStreamEvent>, ProviderCallError> {
        self.raw_sse_events = self.raw_sse_events.saturating_add(1);
        let Some(next_total) = self
            .accumulated_stream_data_bytes
            .checked_add(data.len())
            .filter(|total| *total <= MAX_ACCUMULATED_STREAM_DATA_BYTES)
        else {
            return Err(self.error(
                "response_body_too_large",
                "provider streaming response exceeded the maximum accumulated data size",
                "reading_body",
                request_id,
            ));
        };
        self.accumulated_stream_data_bytes = next_total;
        if data.trim() == "[DONE]" {
            self.done = true;
            let mut events = Vec::new();
            let visible_tail = self.live_visible_content_filter.finish();
            if !visible_tail.is_empty() {
                events.push(ProviderStreamEvent::ContentDelta { content: visible_tail });
            }
            events.push(ProviderStreamEvent::Finished { finish_reason: self.finish_reason.clone() });
            return Ok(events);
        }
        let payload: Value = serde_json::from_str(data).map_err(|error| {
            self.error(
                "invalid_provider_json",
                format!("provider returned malformed SSE JSON: {error}"),
                "parsing_body",
                request_id,
            )
        })?;
        let zai_error = self.flavor == StreamingFlavor::Zai
            && payload.get("code").is_some() && payload.get("message").and_then(Value::as_str).is_some();
        if zai_error {
            return Err(stream_provider_error(
                &json!({ "error": { "code": payload["code"], "message": payload["message"] } }),
                secret,
                request_id,
                self.semantic_output_started,
            ));
        }
        if payload.get("error").is_some() {
            let event_has_semantic_output = payload
                .get("choices")
                .and_then(Value::as_array)
                .and_then(|choices| choices.first())
                .and_then(|choice| choice.get("delta"))
                .is_some_and(|delta| {
                    let content = super::reasoning::extract_openai_text(delta.get("content"));
                    let (native_reasoning, _) = super::reasoning::extract_openai_reasoning(delta, None);
                    let reasoning = native_reasoning.unwrap_or_default();
                    first_semantic_chunk(
                        delta,
                        &content,
                        &reasoning,
                        delta.get("reasoning_details").and_then(Value::as_array).map(Vec::as_slice),
                        self.flavor,
                    )
                });
            return Err(stream_provider_error(
                &payload,
                secret,
                request_id,
                self.semantic_output_started || event_has_semantic_output,
            ));
        }

        if let Some(value) = payload.get("id").and_then(Value::as_str) {
            self.response_id = Some(value.to_string());
        }
        if let Some(value) = payload.get("model").and_then(Value::as_str) {
            self.actual_model = Some(value.to_string());
        }
        if let Some(value) = payload.get("provider").and_then(Value::as_str) {
            self.actual_provider = Some(value.to_string());
        }
        if let Some(value) = payload.get("openrouter_metadata") {
            self.openrouter_metadata = Some(value.clone());
        }
        if let Some(value) = payload.get("usage") {
            if !value.is_null() {
                self.usage = Some(value.clone());
            }
        }

        let Some(choice) = payload.get("choices").and_then(Value::as_array).and_then(|choices| choices.first()) else {
            return Ok(Vec::new());
        };
        if matches!(self.flavor, StreamingFlavor::Blackbox) {
            if let Some(choice_error) = choice.get("error").filter(|value| !value.is_null()) {
                let delta = choice.get("delta").unwrap_or(&Value::Null);
                let content = super::reasoning::extract_openai_text(delta.get("content"));
                let (native_reasoning, _) = super::reasoning::extract_openai_reasoning(delta, None);
                let reasoning = native_reasoning.unwrap_or_default();
                let event_has_semantic_output = first_semantic_chunk(
                    delta,
                    &content,
                    &reasoning,
                    delta.get("reasoning_details").and_then(Value::as_array).map(Vec::as_slice),
                    self.flavor,
                );
                let mut normalized_error_payload = payload.clone();
                if let Some(object) = normalized_error_payload.as_object_mut() {
                    object.insert("error".to_string(), choice_error.clone());
                }
                return Err(stream_provider_error(
                    &normalized_error_payload,
                    secret,
                    request_id,
                    self.semantic_output_started || event_has_semantic_output,
                ));
            }
        }
        if let Some(value) = choice.get("finish_reason").and_then(Value::as_str) {
            self.finish_reason = Some(value.to_string());
        }
        if let Some(value) = choice.get("native_finish_reason").and_then(Value::as_str) {
            self.native_finish_reason = Some(value.to_string());
        }
        let delta = choice.get("delta").unwrap_or(&Value::Null);
        let content = super::reasoning::extract_openai_text(delta.get("content"));
        let (native_reasoning, _) = super::reasoning::extract_openai_reasoning(delta, None);
        // Per-delta trimming in the generic reasoning extractor treats " " and
        // "\n" as absent. For DeepSeek and Custom OpenAI the exact string is a stream fragment:
        // dropping it would join adjacent words and corrupt the final trace.
        let reasoning = if matches!(self.flavor, StreamingFlavor::CustomOpenAi | StreamingFlavor::OpenRouter) {
            native_reasoning.or_else(|| ["reasoning", "reasoning_content", "thinking"].iter()
                .filter_map(|field| delta.get(*field).and_then(Value::as_str))
                .find(|s| !s.is_empty()).map(str::to_owned)).unwrap_or_default()
        } else if self.flavor == StreamingFlavor::Deepseek {
            delta.get("reasoning_content").and_then(Value::as_str)
                .map(str::to_owned).unwrap_or_else(|| native_reasoning.unwrap_or_default())
        } else {
            native_reasoning.unwrap_or_default()
        };
        let reasoning_details_value = delta.get("reasoning_details");
        let reasoning_details = reasoning_details_value.and_then(Value::as_array);
        if first_semantic_chunk(delta, &content, &reasoning, reasoning_details.map(Vec::as_slice), self.flavor) {
            self.semantic_output_started = true;
        }
        let mut events = Vec::new();
        if !content.is_empty() {
            self.content.push_str(&content);
        }
        self.live_visible_content_filter.custom = matches!(self.flavor, StreamingFlavor::CustomOpenAi);
        let visible_content = self.live_visible_content_filter.filter_content(delta.get("content"));
        if !visible_content.is_empty() {
            events.push(ProviderStreamEvent::ContentDelta { content: visible_content });
        }
        if !reasoning.is_empty() {
            self.reasoning.push_str(&reasoning);
        }
        if self.flavor == StreamingFlavor::Zai {
            match delta.get("reasoning_content") {
                Some(Value::String(fragment)) => self.zai_reasoning_content.push_str(fragment),
                None | Some(Value::Null) => {
                    if !reasoning.is_empty() { self.zai_reasoning_format_invalid = true; }
                }
                Some(_) => self.zai_reasoning_format_invalid = true,
            }
        }
        if self.flavor == StreamingFlavor::OpenRouter {
            self.reasoning_details.ingest(reasoning_details_value).map_err(|message| {
                self.error("invalid_provider_json", message, "parsing_body", request_id)
            })?;
        } else if let Some(value) = reasoning_details_value {
            self.custom_reasoning_details_seen = true;
            match value {
                Value::Null => {}
                Value::Array(items) => self.custom_reasoning_details.extend(items.iter().cloned()),
                _ => return Err(self.error("invalid_provider_json", "provider streaming reasoning_details must be an array or null when present", "parsing_body", request_id)),
            }
        }
        if self.flavor == StreamingFlavor::Mistral {
            self.ingest_mistral_content(delta.get("content"), request_id)?;
        }
        Ok(events)
    }

    fn ingest_mistral_content(&mut self, value: Option<&Value>, request_id: Option<&str>) -> Result<(), ProviderCallError> {
        let Some(value) = value else { return Ok(()); };
        match value {
            Value::Null => Ok(()),
            Value::String(text) => {
                if !text.is_empty() { self.push_mistral_text(text); }
                Ok(())
            }
            Value::Array(parts) => {
                for part in parts {
                    let Some(object) = part.as_object() else {
                        return Err(self.error("invalid_provider_json", "Mistral streaming content chunks must be objects", "parsing_body", request_id));
                    };
                    match object.get("type").and_then(Value::as_str) {
                        Some("thinking") => {
                            let Some(thinking) = object.get("thinking").and_then(Value::as_array) else {
                                return Err(self.error("invalid_provider_json", "Mistral thinking chunk must contain a thinking array", "parsing_body", request_id));
                            };
                            self.mistral_saw_thinking = true;
                            self.push_mistral_thinking(thinking, request_id)?;
                        }
                        Some("text") => {
                            let Some(text) = object.get("text").and_then(Value::as_str) else {
                                return Err(self.error("invalid_provider_json", "Mistral text chunk must contain text", "parsing_body", request_id));
                            };
                            if !text.is_empty() { self.push_mistral_text(text); }
                        }
                        Some(other) => {
                            return Err(self.error("invalid_provider_json", format!("unsupported Mistral streaming content chunk type: {other}"), "parsing_body", request_id));
                        }
                        None => {
                            return Err(self.error("invalid_provider_json", "Mistral streaming content chunk is missing type", "parsing_body", request_id));
                        }
                    }
                }
                Ok(())
            }
            _ => Err(self.error("invalid_provider_json", "Mistral streaming delta.content must be a string, array, or null", "parsing_body", request_id)),
        }
    }

    fn push_mistral_text(&mut self, text: &str) {
        if let Some(last) = self.mistral_content.last_mut().and_then(Value::as_object_mut) {
            if last.get("type").and_then(Value::as_str) == Some("text") {
                if let Some(Value::String(existing)) = last.get_mut("text") {
                    existing.push_str(text);
                    return;
                }
            }
        }
        self.mistral_content.push(json!({"type":"text","text":text}));
    }

    fn push_mistral_thinking(&mut self, thinking: &[Value], request_id: Option<&str>) -> Result<(), ProviderCallError> {
        let mut texts = Vec::new();
        for item in thinking {
            let Some(object) = item.as_object() else {
                return Err(self.error("invalid_provider_json", "Mistral thinking entries must be objects", "parsing_body", request_id));
            };
            if object.get("type").and_then(Value::as_str) != Some("text") {
                return Err(self.error("invalid_provider_json", "Mistral thinking entries must be text chunks", "parsing_body", request_id));
            }
            let Some(text) = object.get("text").and_then(Value::as_str) else {
                return Err(self.error("invalid_provider_json", "Mistral thinking text chunk is missing text", "parsing_body", request_id));
            };
            if !text.is_empty() { texts.push(text); }
        }
        if texts.is_empty() { return Ok(()); }
        if let Some(last) = self.mistral_content.last_mut().and_then(Value::as_object_mut) {
            if last.get("type").and_then(Value::as_str) == Some("thinking") {
                if let Some(Value::Array(existing)) = last.get_mut("thinking") {
                    for text in texts {
                        if let Some(Value::Object(previous)) = existing.last_mut() {
                            if previous.get("type").and_then(Value::as_str) == Some("text") {
                                if let Some(Value::String(current)) = previous.get_mut("text") {
                                    current.push_str(text);
                                    continue;
                                }
                            }
                        }
                        existing.push(json!({"type":"text","text":text}));
                    }
                    return Ok(());
                }
            }
        }
        let items = texts.into_iter().map(|text| json!({"type":"text","text":text})).collect::<Vec<_>>();
        self.mistral_content.push(json!({"type":"thinking","thinking":items}));
        Ok(())
    }

    fn error(&self, code: &str, message: impl Into<String>, phase: &str, request_id: Option<&str>) -> ProviderCallError {
        let mut error = ProviderCallError::new(code, message, phase);
        error.metadata.provider_request_id = request_id.map(|value| value.to_string().into_boxed_str());
        if self.semantic_output_started {
            error.metadata.semantic_output_started = Some(true);
        }
        error
    }

    pub(super) fn finish(self, request_id: Option<String>) -> Result<StreamingChatResult, ProviderCallError> {
        if !self.done {
            let mut error = ProviderCallError::new(
                "response_body_read",
                "provider streaming response ended before [DONE]",
                "reading_body",
            );
            error.metadata.provider_request_id = request_id.clone().map(String::into_boxed_str);
            if self.semantic_output_started {
                error.metadata.semantic_output_started = Some(true);
            }
            return Err(error);
        }
        let semantic_output_started = self.semantic_output_started;
        let mut message = Map::new();
        message.insert("role".into(), Value::String("assistant".to_string()));
        if self.flavor == StreamingFlavor::Mistral && self.mistral_saw_thinking {
            message.insert("content".into(), Value::Array(self.mistral_content.clone()));
        } else {
            message.insert("content".into(), Value::String(self.content));
        }
        if self.flavor == StreamingFlavor::Deepseek && !self.reasoning.is_empty() {
            message.insert("reasoning_content".into(), Value::String(self.reasoning));
        } else if self.flavor == StreamingFlavor::Zai && !self.zai_reasoning_format_invalid && !self.zai_reasoning_content.trim().is_empty() {
            message.insert("reasoning_content".into(), Value::String(self.zai_reasoning_content));
        } else if self.flavor != StreamingFlavor::Mistral && !self.reasoning.is_empty() {
            message.insert("reasoning".into(), Value::String(self.reasoning));
        }
        if self.flavor == StreamingFlavor::OpenRouter && self.reasoning_details.field_seen {
            message.insert("reasoning_details".into(), Value::Array(self.reasoning_details.details.clone()));
        } else if matches!(self.flavor, StreamingFlavor::CustomOpenAi | StreamingFlavor::Blackbox) && self.custom_reasoning_details_seen {
            message.insert("reasoning_details".into(), Value::Array(self.custom_reasoning_details.clone()));
        }
        let mut choice = Map::new();
        choice.insert("index".into(), json!(0));
        choice.insert("message".into(), Value::Object(message));
        choice.insert(
            "finish_reason".into(),
            self.finish_reason.map(Value::String).unwrap_or(Value::Null),
        );
        if let Some(native) = self.native_finish_reason {
            choice.insert("native_finish_reason".into(), Value::String(native));
        }
        let mut payload = Map::new();
        payload.insert("choices".into(), Value::Array(vec![Value::Object(choice)]));
        if let Some(value) = self.response_id {
            payload.insert("id".into(), Value::String(value));
        }
        if let Some(value) = self.actual_model {
            payload.insert("model".into(), Value::String(value));
        }
        if let Some(value) = self.actual_provider {
            payload.insert("provider".into(), Value::String(value));
        }
        if let Some(value) = self.usage {
            payload.insert("usage".into(), value);
        }
        if let Some(value) = self.openrouter_metadata {
            payload.insert("openrouter_metadata".into(), value);
        }
        let payload = Value::Object(payload);
        let response_evidence = super::response_evidence::finished(Some(&payload), request_id.as_deref(), "sse_done");
        Ok(StreamingChatResult {
            payload,
            response_evidence,
            request_id,
            semantic_output_started,
            continuation_diagnostics: ProviderContinuationStreamDiagnostics {
                raw_sse_events: self.raw_sse_events,
                received_reasoning_detail_items: self.reasoning_details.received_items,
                logical_reasoning_blocks: self.reasoning_details.details.len() as u64,
                reasoning_details_present: self.reasoning_details.field_seen,
            },
        })
    }
}

fn first_semantic_chunk(delta: &Value, content: &str, reasoning: &str, reasoning_details: Option<&[Value]>, flavor: StreamingFlavor) -> bool {
    !content.is_empty()
        // DeepSeek reasoning whitespace is buffered verbatim, but cannot alone
        // close the safe-retry window. Other providers keep the prior contract.
        || (!reasoning.is_empty() && (flavor != StreamingFlavor::Deepseek || !reasoning.trim().is_empty()))
        || reasoning_details.is_some_and(|details| !details.is_empty())
        || delta.get("reasoning_details").is_some_and(|value| !value.is_null() && !value.is_array())
        || delta.get("tool_calls").and_then(Value::as_array).is_some_and(|calls| !calls.is_empty())
}


fn stream_provider_error(payload: &Value, secret: &str, request_id: Option<&str>, semantic_output_started: bool) -> ProviderCallError {
    let (provider_error_type, provider_code) = provider_error_metadata(payload);
    let raw_message = payload.pointer("/error/message")
        .and_then(Value::as_str)
        .or_else(|| payload.get("error").and_then(Value::as_str))
        .unwrap_or("provider returned an SSE error event");
    let safe_message = raw_message.replace(secret, "[REDACTED]").chars().take(1200).collect::<String>();
    let mut failure = ProviderCallError::new("provider_error", safe_message, "reading_body");
    failure.metadata.provider_error_type = provider_error_type;
    failure.metadata.provider_code = provider_code;
    failure.metadata.provider_request_id = request_id.map(|value| value.to_string().into_boxed_str());
    if semantic_output_started {
        failure.metadata.semantic_output_started = Some(true);
    }
    failure
}

fn response_request_id(response: &reqwest::Response) -> Option<String> {
    response
        .headers()
        .get("x-generation-id")
        .or_else(|| response.headers().get("x-request-id"))
        .or_else(|| response.headers().get("request-id"))
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

fn timeout_error(message: &str, phase: &str, request_id: Option<&str>, semantic_output_started: bool) -> ProviderCallError {
    let mut error = ProviderCallError::new("timeout", message, phase);
    error.metadata.provider_request_id = request_id.map(|value| value.to_string().into_boxed_str());
    if semantic_output_started {
        error.metadata.semantic_output_started = Some(true);
    }
    error
}

fn remaining_until(deadline: Instant) -> Option<Duration> {
    deadline.checked_duration_since(Instant::now()).filter(|duration| !duration.is_zero())
}

fn earlier_deadline(a: Instant, b: Instant) -> Instant {
    a.min(b)
}

async fn send_streaming_chat_request(
    builder: RequestBuilder,
    request_id: Option<&str>,
    secret: &str,
    policy: &ProviderTimeoutPolicy,
    on_stream: Option<&Channel<ProviderStreamEvent>>,
    flavor: StreamingFlavor,
) -> Result<StreamingChatResult, ProviderCallError> {
    let first_event_timeout = Duration::from_millis(policy.first_event_timeout_ms);
    let idle_timeout = Duration::from_millis(policy.idle_timeout_ms);
    let emergency_timeout = Duration::from_millis(policy.absolute_emergency_timeout_ms);

    run_cancellable_chat_request(request_id, "reading_body", async move {
        let started = Instant::now();
        let first_event_deadline = started + first_event_timeout;
        let emergency_deadline = started + emergency_timeout;
        let header_deadline = earlier_deadline(first_event_deadline, emergency_deadline);
        let Some(header_wait) = remaining_until(header_deadline) else {
            return Err(timeout_error("provider first-event timeout elapsed before dispatch", "awaiting_headers", None, false));
        };
        let response = tokio::time::timeout(header_wait, builder.send())
            .await
            .map_err(|_| timeout_error("provider first-event timeout while awaiting response headers", "awaiting_headers", None, false))?
            .map_err(|error| request_error(error, "awaiting_headers"))?;

        let status = response.status();
        let retry_after = retry_after_ms(response.headers());
        let rv_delay = super::transport::ttt_retry_ms(response.headers());
        let provider_request_id = response_request_id(&response);
        if status.is_success() {
            if let Some(channel) = on_stream {
                let _ = channel.send(ProviderStreamEvent::Started { provider_request_id: provider_request_id.clone() });
            }
        }
        if !status.is_success() {
            let error_body_deadline = earlier_deadline(
                Instant::now() + Duration::from_millis(policy.non_streaming_timeout_ms),
                emergency_deadline,
            );
            let Some(wait) = remaining_until(error_body_deadline) else {
                return Err(timeout_error("provider timeout while reading error response", "reading_body", provider_request_id.as_deref(), false));
            };
            let body = tokio::time::timeout(wait, response.text())
                .await
                .map_err(|_| timeout_error("provider timeout while reading error response", "reading_body", provider_request_id.as_deref(), false))?
                .map_err(|error| request_error(error, "reading_body"))?;
            let parsed = serde_json::from_str::<Value>(&body).ok();
            let (provider_error_type, provider_code) = parsed.as_ref().map(provider_error_metadata).unwrap_or_default();
            let mut failure = ProviderCallError::new(
                "http_status",
                safe_provider_error(status, &body, secret, retry_after),
                "reading_body",
            );
            failure.metadata.http_status = Some(status.as_u16());
            failure.metadata.provider_error_type = provider_error_type;
            failure.metadata.provider_code = provider_code;
            failure.metadata.ttt_retry_ms = rv_delay;
            failure.metadata.retry_after_ms = retry_after;
            failure.metadata.response_evidence = Some(super::response_evidence::finished(parsed.as_ref(), provider_request_id.as_deref(), "body_read"));
            failure.metadata.provider_request_id = provider_request_id.map(String::into_boxed_str);
            return Err(failure);
        }

        let mut stream = response.bytes_stream();
        let mut decoder = SseDecoder::default();
        let mut accumulator = match flavor {
            StreamingFlavor::CustomOpenAi => OpenRouterStreamAccumulator::custom_openai(),
            StreamingFlavor::Mistral => OpenRouterStreamAccumulator::mistral(),
            StreamingFlavor::Blackbox => OpenRouterStreamAccumulator::blackbox(),
            StreamingFlavor::Zai => OpenRouterStreamAccumulator::zai(),
            StreamingFlavor::Deepseek => OpenRouterStreamAccumulator::deepseek(),
            StreamingFlavor::OpenRouter => OpenRouterStreamAccumulator::default(),
        };
        let mut saw_transport_activity = false;
        let mut last_transport_activity = started;

        loop {
            if accumulator.done {
                return accumulator.finish(provider_request_id);
            }
            let activity_deadline = if saw_transport_activity {
                last_transport_activity + idle_timeout
            } else {
                first_event_deadline
            };
            let deadline = earlier_deadline(activity_deadline, emergency_deadline);
            let Some(wait) = remaining_until(deadline) else {
                let emergency = Instant::now() >= emergency_deadline;
                let message = if emergency {
                    "provider streaming emergency timeout elapsed"
                } else if saw_transport_activity {
                    "provider streaming idle timeout elapsed"
                } else {
                    "provider first-event timeout elapsed"
                };
                return Err(timeout_error(message, "reading_body", provider_request_id.as_deref(), accumulator.semantic_output_started));
            };
            let next = tokio::time::timeout(wait, stream.next())
                .await
                .map_err(|_| {
                    let emergency = Instant::now() >= emergency_deadline;
                    let message = if emergency {
                        "provider streaming emergency timeout elapsed"
                    } else if saw_transport_activity {
                        "provider streaming idle timeout elapsed"
                    } else {
                        "provider first-event timeout elapsed"
                    };
                    timeout_error(message, "reading_body", provider_request_id.as_deref(), accumulator.semantic_output_started)
                })?;
            match next {
                Some(Ok(bytes)) => {
                    if !bytes.is_empty() {
                        saw_transport_activity = true;
                        last_transport_activity = Instant::now();
                    }
                    let frames = decoder.push(&bytes).map_err(|mut error| {
                        error.metadata.provider_request_id = provider_request_id.clone().map(String::into_boxed_str);
                        if accumulator.semantic_output_started {
                            error.metadata.semantic_output_started = Some(true);
                        }
                        error
                    })?;
                    for frame in frames {
                        let events = accumulator.process_frame_with_events(frame, secret, provider_request_id.as_deref())?;
                        if let Some(channel) = on_stream {
                            for event in events {
                                let _ = channel.send(event);
                            }
                        }
                    }
                }
                Some(Err(error)) => {
                    let mut failure = request_error(error, "reading_body");
                    failure.metadata.provider_request_id = provider_request_id.clone().map(String::into_boxed_str);
                    if accumulator.semantic_output_started {
                        failure.metadata.semantic_output_started = Some(true);
                    }
                    return Err(failure);
                }
                None => {
                    let frames = decoder.finish().map_err(|mut error| {
                        error.metadata.provider_request_id = provider_request_id.clone().map(String::into_boxed_str);
                        if accumulator.semantic_output_started {
                            error.metadata.semantic_output_started = Some(true);
                        }
                        error
                    })?;
                    for frame in frames {
                        let events = accumulator.process_frame_with_events(frame, secret, provider_request_id.as_deref())?;
                        if let Some(channel) = on_stream {
                            for event in events {
                                let _ = channel.send(event);
                            }
                        }
                    }
                    return accumulator.finish(provider_request_id);
                }
            }
        }
    }).await
}


pub(super) async fn send_openrouter_streaming_chat_request(
    builder: RequestBuilder,
    request_id: Option<&str>,
    secret: &str,
    policy: &ProviderTimeoutPolicy,
    on_stream: Option<&Channel<ProviderStreamEvent>>,
) -> Result<StreamingChatResult, ProviderCallError> {
    send_streaming_chat_request(builder, request_id, secret, policy, on_stream, StreamingFlavor::OpenRouter).await
}

pub(super) async fn send_custom_openai_streaming_chat_request(
    builder: RequestBuilder,
    request_id: Option<&str>,
    secret: &str,
    policy: &ProviderTimeoutPolicy,
    on_stream: Option<&Channel<ProviderStreamEvent>>,
) -> Result<StreamingChatResult, ProviderCallError> {
    send_streaming_chat_request(builder, request_id, secret, policy, on_stream, StreamingFlavor::CustomOpenAi).await
}


pub(super) async fn send_mistral_streaming_chat_request(
    builder: RequestBuilder,
    request_id: Option<&str>,
    secret: &str,
    policy: &ProviderTimeoutPolicy,
    on_stream: Option<&Channel<ProviderStreamEvent>>,
) -> Result<StreamingChatResult, ProviderCallError> {
    send_streaming_chat_request(builder, request_id, secret, policy, on_stream, StreamingFlavor::Mistral).await
}

pub(super) async fn send_blackbox_streaming_chat_request(
    builder: RequestBuilder,
    request_id: Option<&str>,
    secret: &str,
    policy: &ProviderTimeoutPolicy,
    on_stream: Option<&Channel<ProviderStreamEvent>>,
) -> Result<StreamingChatResult, ProviderCallError> {
    send_streaming_chat_request(builder, request_id, secret, policy, on_stream, StreamingFlavor::Blackbox).await
}

pub(super) async fn send_zai_streaming_chat_request(
    builder: RequestBuilder,
    request_id: Option<&str>,
    secret: &str,
    policy: &ProviderTimeoutPolicy,
    on_stream: Option<&Channel<ProviderStreamEvent>>,
) -> Result<StreamingChatResult, ProviderCallError> {
    send_streaming_chat_request(builder, request_id, secret, policy, on_stream, StreamingFlavor::Zai).await
}

/// Direct DeepSeek streaming uses Chat Completions SSE, not the Responses API event format.
pub(super) async fn send_deepseek_streaming_chat_request(
    builder: RequestBuilder,
    request_id: Option<&str>,
    secret: &str,
    policy: &ProviderTimeoutPolicy,
    on_stream: Option<&Channel<ProviderStreamEvent>>,
) -> Result<StreamingChatResult, ProviderCallError> {
    send_streaming_chat_request(builder, request_id, secret, policy, on_stream, StreamingFlavor::Deepseek).await
}

#[test]
fn gemma_channels_are_custom_only_and_chunk_safe() {
    let raw = "<|channel>thoughtprivate<channel|>answer";
    for cut in 0..=raw.len() {
        let mut filter = LiveVisibleContentFilter { custom: true, ..Default::default() };
        let visible = filter.push_text(&raw[..cut]) + &filter.push_text(&raw[cut..]) + &filter.finish();
        assert_eq!(visible, "answer");
    }
    assert_eq!(LiveVisibleContentFilter::default().push_text(raw), raw);
    let parsed = super::reasoning::split_for_route(raw, true).unwrap();
    assert_eq!(parsed.content, "answer");
    assert_eq!(parsed.reasoning, "private");
    assert!(super::reasoning::split_for_route("thought ordinary text", true).is_none());
    assert!(super::reasoning::split_for_route("<|channel>thoughtpartial", true).unwrap().incomplete);
}

#[test]
fn custom_thinking_preserves_whitespace_deltas() {
    let mut stream = OpenRouterStreamAccumulator::custom_openai();
    for piece in ["one", " ", "two", "\n", "three"] {
        let data = json!({"choices":[{"index":0,"delta":{"reasoning_content":piece}}]});
        stream.process_data_with_events(&data.to_string(), "secret", None).unwrap();
    }
    for field in ["reasoning", "thinking"] {
        for piece in [" ", "four", "\n"] {
            let data = json!({"choices":[{"index":0,"delta":{(field):piece}}]});
            stream.process_data_with_events(&data.to_string(), "secret", None).unwrap();
        }
    }
    assert_eq!(stream.reasoning, "one two\nthree four\n four\n");
    assert!(stream.content.is_empty());
}
