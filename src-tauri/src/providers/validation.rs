use serde_json::Value;

use super::{ProviderChatRequest, ProviderContinuationState};

pub(super) fn validate_request_id(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 80
        || !value.chars().all(|character| character.is_ascii_alphanumeric() || character == '-')
    {
        return Err("invalid provider request id".to_string());
    }
    Ok(())
}

pub(super) fn validate_chat_request(request: &ProviderChatRequest) -> Result<(), String> {
    if let Some(request_id) = request.request_id.as_deref() {
        validate_request_id(request_id)?;
    }
    if request.model_id.trim().is_empty() {
        return Err("model id is required".to_string());
    }
    if request.messages.is_empty() {
        return Err("at least one message is required".to_string());
    }
    if request
        .messages
        .iter()
        .any(|message| !matches!(message.role.as_str(), "system" | "user" | "assistant"))
    {
        return Err("unsupported chat role".to_string());
    }
    for message in &request.messages {
        if let Some(state) = message.continuation_state.as_ref() {
            if message.role != "assistant" {
                return Err("continuation state is allowed only on assistant messages".to_string());
            }
            let supported = matches!(
                (request.provider, state),
                (super::ProviderKind::Openrouter, ProviderContinuationState::OpenRouter(_))
                    | (super::ProviderKind::Google, ProviderContinuationState::Google(_))
                    | (super::ProviderKind::Anthropic, ProviderContinuationState::Anthropic(_))
                    | (super::ProviderKind::Mistral, ProviderContinuationState::Mistral(_))
                    | (super::ProviderKind::OllamaCloud, ProviderContinuationState::Ollama(_))
                    | (super::ProviderKind::Zai, ProviderContinuationState::Zai(_))
                    | (super::ProviderKind::CustomOpenai, ProviderContinuationState::Custom(_))
            );
            if !supported {
                return Err("continuation state belongs to a different or unsupported provider transport".to_string());
            }
        }
        if !message.images.is_empty() && message.role != "user" {
            return Err("image input is allowed only on user messages".to_string());
        }
        if message.images.len() > 8 {
            return Err("a message may contain at most 8 images".to_string());
        }
        for image in &message.images {
            if !matches!(image.mime_type.as_str(), "image/png" | "image/jpeg" | "image/webp" | "image/gif") {
                return Err("unsupported image MIME type".to_string());
            }
            if image.data_base64.is_empty() || image.data_base64.len() > 35 * 1024 * 1024 {
                return Err("invalid image payload size".to_string());
            }
        }
    }
    if request.custom_output_token_field.is_some() && !matches!(request.provider, super::ProviderKind::CustomOpenai) {
        return Err("output-token wire override is allowed only for Custom OpenAI-compatible providers".to_string());
    }
    if request.custom_streaming_enabled && !matches!(request.provider, super::ProviderKind::CustomOpenai) {
        return Err("streaming transport override is allowed only for Custom OpenAI-compatible providers".to_string());
    }
    if let Some(value) = request.temperature {
        if !value.is_finite() {
            return Err("temperature must be finite".to_string());
        }
    }
    let zai = matches!(request.provider, super::ProviderKind::Zai);
    if zai {
        if request.top_k.is_some() || request.seed.is_some() {
            return Err("Z.AI supports only top_p as an additional sampling parameter".into());
        }
        if let Some(top_p) = request.top_p {
            if !super::zai::is_known_model(&request.model_id) {
                return Err("Z.AI top_p is not verified for this model".into());
            }
            if !(0.01..=1.0).contains(&top_p) {
                return Err("Z.AI top_p must be between 0.01 and 1".into());
            }
        }
    }
    const JS_MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
    if matches!(request.provider, super::ProviderKind::Openai) { super::openai_direct::validate(request)?; }
    let has_additional_sampling = request.top_p.is_some() || request.top_k.is_some() || request.seed.is_some();
    if has_additional_sampling {
        if !zai && !matches!(request.provider, super::ProviderKind::Openai | super::ProviderKind::Openrouter | super::ProviderKind::CustomOpenai | super::ProviderKind::Mistral | super::ProviderKind::Blackbox | super::ProviderKind::OllamaCloud | super::ProviderKind::Deepseek) {
            return Err("additional sampling parameters are supported only for verified OpenRouter, Custom OpenAI-compatible, Mistral, Blackbox, DeepSeek or Z.AI requests".to_string());
        }
        if matches!(request.provider, super::ProviderKind::Openrouter) {
            if request.provider_routing.as_ref().and_then(|routing| routing.require_parameters) != Some(true) {
                return Err("OpenRouter additional sampling requires provider.require_parameters=true".to_string());
            }
        } else if request.provider_routing.as_ref().and_then(|routing| routing.require_parameters).is_some() {
            return Err("provider.require_parameters is OpenRouter-only and must not be sent for Custom OpenAI-compatible, Mistral direct, or Blackbox requests".to_string());
        }
    } else if request.provider_routing.as_ref().and_then(|routing| routing.require_parameters) == Some(true) {
        return Err("provider.require_parameters=true is reserved for manual OpenRouter sampling".to_string());
    }
    if let Some(value) = request.top_p {
        if !value.is_finite() || !(0.0..=1.0).contains(&value) {
            return Err("top_p must be a finite number between 0 and 1".to_string());
        }
    }
    if let Some(value) = request.top_k {
        if value > JS_MAX_SAFE_INTEGER {
            return Err("top_k exceeds the safe TypeScript/JSON transport range".to_string());
        }
    }
    if let Some(value) = request.seed {
        if value > JS_MAX_SAFE_INTEGER {
            return Err("seed exceeds the safe TypeScript/JSON transport range".to_string());
        }
    }
    if let Some(value) = request.reasoning_effort.as_deref() {
        if !matches!(value, "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max") {
            return Err("invalid reasoning effort".to_string());
        }
    }
    if let Some(value) = request.reasoning_max_tokens {
        if !matches!(request.provider, super::ProviderKind::Openrouter) {
            return Err("exact reasoning token budget is supported only for OpenRouter requests".to_string());
        }
        if value == 0 {
            return Err("reasoning max tokens must be positive".to_string());
        }
        if request.reasoning_effort.is_some() || request.reasoning_transport_kind.is_some() || request.reasoning_transport_value.is_some() {
            return Err("reasoning max tokens cannot be combined with reasoning effort transport".to_string());
        }
    }
    if let Some(kind) = request.reasoning_transport_kind.as_deref() {
        if !matches!(kind, "effort" | "enabled_boolean" | "thinking_level") {
            return Err("invalid reasoning transport kind".to_string());
        }
        if request.reasoning_transport_value.as_deref().unwrap_or_default().is_empty() {
            return Err("reasoning transport value is required".to_string());
        }
    }
    if let Some(value) = request.timeout_ms {
        if !(1_000..=600_000).contains(&value) {
            return Err("request timeout must be between 1000 and 600000 ms".to_string());
        }
    }
    if let Some(policy) = request.timeout_policy.as_ref() {
        if !matches!(policy.timeout_class.as_str(), "interactive" | "analytical" | "long_reasoning") {
            return Err("invalid provider timeout class".to_string());
        }
        if !(1_000..=600_000).contains(&policy.first_event_timeout_ms)
            || !(1_000..=600_000).contains(&policy.idle_timeout_ms)
            || !(1_000..=600_000).contains(&policy.non_streaming_timeout_ms)
            || !(60_000..=7_200_000).contains(&policy.absolute_emergency_timeout_ms)
        {
            return Err("invalid provider timeout policy".to_string());
        }
    }
    Ok(())
}



pub(super) fn validate_openrouter_reasoning_detail(detail: &Value, index: usize) -> Result<(), String> {
    const MAX_IDENTIFIER_CHARS: usize = 512;
    let path = format!("reasoningDetails[{index}]");
    let Some(object) = detail.as_object() else {
        return Err(format!("{path} / unexpected_type"));
    };
    let kind = match object.get("type") {
        Some(Value::String(value)) => value.as_str(),
        None => return Err(format!("{path}.type / missing_required")),
        Some(_) => return Err(format!("{path}.type / unexpected_type")),
    };
    let allowed: &[&str] = match kind {
        "reasoning.summary" => &["type", "summary", "id", "format", "index"],
        "reasoning.encrypted" => &["type", "data", "id", "format", "index"],
        "reasoning.text" => &["type", "text", "signature", "id", "format", "index"],
        _ => return Err(format!("{path}.type / unexpected_value")),
    };
    if !object.keys().all(|key| allowed.contains(&key.as_str())) {
        return Err(format!("{path} / unexpected_field"));
    }

    if let Some(id) = object.get("id") {
        match id {
            Value::Null => {}
            Value::String(value) if value.encode_utf16().count() <= MAX_IDENTIFIER_CHARS => {}
            Value::String(_) => return Err(format!("{path}.id / too_long")),
            _ => return Err(format!("{path}.id / unexpected_type")),
        }
    }
    if let Some(format) = object.get("format") {
        match format {
            Value::Null => {}
            Value::String(value) if matches!(
                value.as_str(),
                "unknown"
                    | "openai-responses-v1"
                    | "azure-openai-responses-v1"
                    | "bedrock-openai-responses-v1"
                    | "bedrock-xai-responses-v1"
                    | "xai-responses-v1"
                    | "meta-responses-v1"
                    | "anthropic-claude-v1"
                    | "google-gemini-v1"
            ) => {}
            Value::String(_) => return Err(format!("{path}.format / unexpected_value")),
            _ => return Err(format!("{path}.format / unexpected_type")),
        }
    }
    if let Some(index_value) = object.get("index") {
        if index_value.as_u64().is_none() {
            return Err(format!("{path}.index / unexpected_type"));
        }
    }

    match kind {
        "reasoning.summary" => match object.get("summary") {
            Some(Value::String(_)) => Ok(()),
            None => Err(format!("{path}.summary / missing_required")),
            Some(_) => Err(format!("{path}.summary / unexpected_type")),
        },
        "reasoning.encrypted" => match object.get("data") {
            Some(Value::String(_)) => Ok(()),
            None => Err(format!("{path}.data / missing_required")),
            Some(_) => Err(format!("{path}.data / unexpected_type")),
        },
        "reasoning.text" => {
            let text = match object.get("text") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) => Some(value.as_str()),
                Some(_) => return Err(format!("{path}.text / unexpected_type")),
            };
            let signature = match object.get("signature") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) => Some(value.as_str()),
                Some(_) => return Err(format!("{path}.signature / unexpected_type")),
            };
            if text.is_none() && !signature.is_some_and(|value| !value.is_empty()) {
                return Err(format!("{path} / missing_replay_data"));
            }
            Ok(())
        }
        _ => unreachable!("OpenRouter detail kind checked above"),
    }
}


fn validate_anthropic_thinking_block(value: &Value) -> bool {
    let Some(object) = value.as_object() else { return false; };
    match object.get("type").and_then(Value::as_str) {
        Some("thinking") => {
            object.len() == 3
                && object.get("thinking").and_then(Value::as_str).is_some()
                && object.get("signature").and_then(Value::as_str).is_some_and(|value| !value.is_empty())
        }
        Some("redacted_thinking") => {
            object.len() == 2
                && object.get("data").and_then(Value::as_str).is_some_and(|value| !value.is_empty())
        }
        _ => false,
    }
}

fn validate_mistral_content_chunk(value: &Value) -> bool {
    let Some(object) = value.as_object() else { return false; };
    match object.get("type").and_then(Value::as_str) {
        Some("text") => object.len() == 2 && object.get("text").and_then(Value::as_str).is_some(),
        Some("thinking") => {
            if object.len() != 2 { return false; }
            let Some(items) = object.get("thinking").and_then(Value::as_array) else { return false; };
            !items.is_empty() && items.iter().all(|item| {
                let Some(inner) = item.as_object() else { return false; };
                inner.len() == 2
                    && inner.get("type").and_then(Value::as_str) == Some("text")
                    && inner.get("text").and_then(Value::as_str).is_some()
            })
        }
        _ => false,
    }
}

fn mistral_visible_content(content: &[Value]) -> Option<String> {
    if !content.iter().all(validate_mistral_content_chunk) { return None; }
    Some(content.iter()
        .filter(|chunk| chunk.get("type").and_then(Value::as_str) == Some("text"))
        .filter_map(|chunk| chunk.get("text").and_then(Value::as_str))
        .collect::<String>())
}

fn canonical_base64(value: &str) -> bool {
    if value.is_empty() || !value.len().is_multiple_of(4) {
        return false;
    }
    if !value.chars().all(|character| character.is_ascii_alphanumeric() || character == '+' || character == '/' || character == '=') {
        return false;
    }
    match value.find('=') {
        None => true,
        Some(index) => index >= value.len().saturating_sub(2) && value[index..].chars().all(|character| character == '='),
    }
}

pub(super) fn validate_continuation_bindings(request: &ProviderChatRequest, normalized_endpoint: &str) -> Result<(), String> {
    const MAX_BLOCKS: usize = 64;
    const MAX_BLOCK_BYTES: usize = 512 * 1024;
    const MAX_STATE_BYTES: usize = 2 * 1024 * 1024;
    const MAX_REQUEST_BYTES: usize = 8 * 1024 * 1024;

    let mut request_bytes = 0usize;
    for message in &request.messages {
        let Some(state) = message.continuation_state.as_ref() else { continue; };
        if message.role != "assistant" {
            return Err("continuation state is allowed only on assistant messages".to_string());
        }

        let state_bytes = match state {
            ProviderContinuationState::OpenRouter(state) => {
                if !matches!(request.provider, super::ProviderKind::Openrouter) {
                    return Err("OpenRouter continuation state cannot be replayed through this provider".to_string());
                }
                if state.schema_version != 1
                    || state.transport != "openrouter"
                    || state.format != "openrouter-reasoning-details"
                    || state.replay_fingerprint.transport != "openrouter"
                    || state.replay_fingerprint.state_format != "openrouter-reasoning-details"
                    || state.replay_fingerprint.state_format_version != 1
                {
                    return Err("unsupported OpenRouter continuation state".to_string());
                }
                if state.replay_fingerprint.normalized_endpoint != normalized_endpoint
                    || state.replay_fingerprint.provider_config_id != request.provider_config_id
                    || state.replay_fingerprint.credential_id != request.credential_id
                    || state.replay_fingerprint.requested_model_id != request.model_id
                {
                    return Err("OpenRouter continuation fingerprint is incompatible with this request".to_string());
                }
                if state.reasoning_details.len() > MAX_BLOCKS {
                    return Err("OpenRouter continuation state exceeds block count limit".to_string());
                }
                for (index, detail) in state.reasoning_details.iter().enumerate() {
                    validate_openrouter_reasoning_detail(detail, index)
                        .map_err(|reason| format!("replay_validation / {reason}"))?;
                    let bytes = serde_json::to_vec(detail).map_err(|_| "invalid OpenRouter continuation detail".to_string())?.len();
                    if bytes > MAX_BLOCK_BYTES {
                        return Err("OpenRouter continuation state contains an oversized block".to_string());
                    }
                }
                serde_json::to_vec(state).map_err(|_| "invalid OpenRouter continuation state".to_string())?.len()
            }
            ProviderContinuationState::Google(state) => {
                if !matches!(request.provider, super::ProviderKind::Google) {
                    return Err("Google continuation state cannot be replayed through this provider".to_string());
                }
                if state.schema_version != 1
                    || state.transport != "google-native"
                    || state.format != "google-thought-parts"
                    || state.replay_fingerprint.transport != "google-native"
                    || state.replay_fingerprint.state_format != "google-thought-parts"
                    || state.replay_fingerprint.state_format_version != 1
                {
                    return Err("unsupported Google continuation state".to_string());
                }
                if state.replay_fingerprint.normalized_endpoint != normalized_endpoint
                    || state.replay_fingerprint.provider_config_id != request.provider_config_id
                    || state.replay_fingerprint.credential_id != request.credential_id
                    || state.replay_fingerprint.requested_model_id != request.model_id
                {
                    return Err("Google continuation fingerprint is incompatible with this request".to_string());
                }
                if state.parts.is_empty() || state.parts.len() > MAX_BLOCKS {
                    return Err("Google continuation state has an invalid part count".to_string());
                }
                let visible_content = state.parts.iter()
                    .filter(|part| part.thought != Some(true))
                    .map(|part| part.text.as_str())
                    .collect::<String>();
                if visible_content != message.content {
                    return Err("Google continuation parts do not match the bound assistant message content".to_string());
                }
                let mut has_continuation_signal = false;
                for part in &state.parts {
                    if let Some(signature) = part.thought_signature.as_deref() {
                        if signature.len() > MAX_BLOCK_BYTES || !canonical_base64(signature) {
                            return Err("invalid Google thoughtSignature".to_string());
                        }
                        has_continuation_signal = true;
                    }
                    if part.thought == Some(true) {
                        has_continuation_signal = true;
                    }
                    let bytes = serde_json::to_vec(part).map_err(|_| "invalid Google continuation part".to_string())?.len();
                    if bytes > MAX_BLOCK_BYTES {
                        return Err("Google continuation state contains an oversized part".to_string());
                    }
                }
                if !has_continuation_signal {
                    return Err("Google continuation state contains no thought or thoughtSignature data".to_string());
                }
                serde_json::to_vec(state).map_err(|_| "invalid Google continuation state".to_string())?.len()
            }
            ProviderContinuationState::Anthropic(state) => {
                if !matches!(request.provider, super::ProviderKind::Anthropic) {
                    return Err("Anthropic continuation state cannot be replayed through this provider".to_string());
                }
                if state.schema_version != 1
                    || state.transport != "anthropic-native"
                    || state.format != "anthropic-thinking-blocks"
                    || state.replay_fingerprint.transport != "anthropic-native"
                    || state.replay_fingerprint.state_format != "anthropic-thinking-blocks"
                    || state.replay_fingerprint.state_format_version != 1
                {
                    return Err("unsupported Anthropic continuation state".to_string());
                }
                if state.replay_fingerprint.normalized_endpoint != normalized_endpoint
                    || state.replay_fingerprint.provider_config_id != request.provider_config_id
                    || state.replay_fingerprint.credential_id != request.credential_id
                    || state.replay_fingerprint.requested_model_id != request.model_id
                {
                    return Err("Anthropic continuation fingerprint is incompatible with this request".to_string());
                }
                if state.blocks.is_empty() || state.blocks.len() > MAX_BLOCKS {
                    return Err("Anthropic continuation state has an invalid block count".to_string());
                }
                if !message.images.is_empty() {
                    return Err("Anthropic continuation state cannot be replayed on an assistant message with images".to_string());
                }
                for block in &state.blocks {
                    if !validate_anthropic_thinking_block(block) {
                        return Err("invalid Anthropic thinking block".to_string());
                    }
                    let bytes = serde_json::to_vec(block).map_err(|_| "invalid Anthropic thinking block".to_string())?.len();
                    if bytes > MAX_BLOCK_BYTES {
                        return Err("Anthropic continuation state contains an oversized block".to_string());
                    }
                }
                serde_json::to_vec(state).map_err(|_| "invalid Anthropic continuation state".to_string())?.len()
            }
            ProviderContinuationState::Mistral(state) => {
                if !matches!(request.provider, super::ProviderKind::Mistral) {
                    return Err("Mistral continuation state cannot be replayed through this provider".to_string());
                }
                if state.schema_version != 1
                    || state.transport != "mistral-native"
                    || state.format != "mistral-assistant-content"
                    || state.replay_fingerprint.transport != "mistral-native"
                    || state.replay_fingerprint.state_format != "mistral-assistant-content"
                    || state.replay_fingerprint.state_format_version != 1
                {
                    return Err("unsupported Mistral continuation state".to_string());
                }
                if state.replay_fingerprint.normalized_endpoint != normalized_endpoint
                    || state.replay_fingerprint.provider_config_id != request.provider_config_id
                    || state.replay_fingerprint.credential_id != request.credential_id
                    || state.replay_fingerprint.requested_model_id != request.model_id
                {
                    return Err("Mistral continuation fingerprint is incompatible with this request".to_string());
                }
                if state.content.is_empty() || state.content.len() > MAX_BLOCKS {
                    return Err("Mistral continuation state has an invalid chunk count".to_string());
                }
                if !message.images.is_empty() {
                    return Err("Mistral continuation state cannot be replayed on an assistant message with images".to_string());
                }
                let visible = mistral_visible_content(&state.content)
                    .ok_or_else(|| "invalid Mistral assistant content chunk".to_string())?;
                if visible != message.content {
                    return Err("Mistral continuation chunks do not match the bound assistant message content".to_string());
                }
                if !state.content.iter().any(|chunk| chunk.get("type").and_then(Value::as_str) == Some("thinking"))
                    || !state.content.iter().any(|chunk| chunk.get("type").and_then(Value::as_str) == Some("text"))
                {
                    return Err("Mistral continuation state must preserve both thinking and visible text chunks".to_string());
                }
                for chunk in &state.content {
                    let bytes = serde_json::to_vec(chunk).map_err(|_| "invalid Mistral assistant content chunk".to_string())?.len();
                    if bytes > MAX_BLOCK_BYTES {
                        return Err("Mistral continuation state contains an oversized chunk".to_string());
                    }
                }
                serde_json::to_vec(state).map_err(|_| "invalid Mistral continuation state".to_string())?.len()
            }
            ProviderContinuationState::Zai(state) => {
                if !matches!(request.provider, super::ProviderKind::Zai)
                    || !super::zai::preserved_thinking_enabled(&request.model_id, request.reasoning_effort.as_deref())
                {
                    return Err("Z.AI preserved reasoning requires an eligible model with thinking enabled.".into());
                }
                let fingerprint = &state.replay_fingerprint;
                if state.schema_version != 1 || state.transport != "zai-direct" || state.format != "zai-reasoning-content"
                    || fingerprint.transport != "zai-direct" || fingerprint.state_format != state.format
                    || fingerprint.state_format_version != 1
                {
                    return Err("Unsupported Z.AI continuation format.".into());
                }
                if fingerprint.normalized_endpoint != normalized_endpoint
                    || fingerprint.provider_config_id != request.provider_config_id
                    || fingerprint.credential_id != request.credential_id
                    || fingerprint.requested_model_id != request.model_id
                {
                    return Err("Z.AI continuation fingerprint mismatch.".into());
                }
                if !message.images.is_empty() || state.visible_content != message.content
                    || state.reasoning_content.trim().is_empty() || state.reasoning_content.len() > MAX_BLOCK_BYTES
                {
                    return Err("Z.AI reasoning is invalid or does not match the assistant text.".into());
                }
                serde_json::to_vec(state).map_err(|_| "Invalid Z.AI continuation state.".to_string())?.len()
            }
            ProviderContinuationState::Custom(state) => {
                if !matches!(request.provider, super::ProviderKind::CustomOpenai)
                    || request.custom_compatibility_profile != Some(super::CustomOpenAiCompatibilityProfile::LlamaCpp)
                    || request.reasoning_transport_value.as_deref() != Some("true")
                    || request.reasoning_transport_kind.as_deref() != Some("enabled_boolean") {
                    return Err("Custom thinking replay requires explicit llama.cpp thinking ON".into());
                }
                if state.schema_version != 1 || state.transport != "custom-openai" || state.format != "custom-reasoning-content"
                    || state.replay_fingerprint.transport != "custom-openai" || state.replay_fingerprint.state_format != "custom-reasoning-content"
                    || state.replay_fingerprint.state_format_version != 1 {
                    return Err("unsupported Custom thinking continuation format".into());
                }
                if state.replay_fingerprint.normalized_endpoint != normalized_endpoint
                    || state.replay_fingerprint.provider_config_id != request.provider_config_id
                    || state.replay_fingerprint.credential_id != request.credential_id
                    || state.replay_fingerprint.requested_model_id != request.model_id {
                    return Err("Custom thinking fingerprint mismatch".into());
                }
                if !message.images.is_empty() || state.visible_content != message.content || state.reasoning_content.trim().is_empty()
                    || state.reasoning_content.len() > MAX_BLOCK_BYTES {
                    return Err("Custom thinking is invalid or does not match assistant text".into());
                }
                serde_json::to_vec(state).map_err(|_| "invalid Custom thinking state".to_string())?.len()
            }
            ProviderContinuationState::Ollama(state) => {
                if !matches!(request.provider, super::ProviderKind::OllamaCloud) {
                    return Err("Ollama continuation state cannot be replayed through this provider".to_string());
                }
                if state.schema_version != 1
                    || state.transport != "ollama-cloud"
                    || state.format != "ollama-thinking-content"
                    || state.replay_fingerprint.transport != "ollama-cloud"
                    || state.replay_fingerprint.state_format != "ollama-thinking-content"
                    || state.replay_fingerprint.state_format_version != 1
                {
                    return Err("unsupported Ollama continuation state".to_string());
                }
                if state.replay_fingerprint.normalized_endpoint != normalized_endpoint
                    || state.replay_fingerprint.provider_config_id != request.provider_config_id
                    || state.replay_fingerprint.credential_id != request.credential_id
                    || state.replay_fingerprint.requested_model_id != request.model_id
                {
                    return Err("Ollama continuation fingerprint is incompatible with this request".to_string());
                }
                if state.content.is_empty() || state.content.len() > MAX_BLOCKS {
                    return Err("Ollama continuation state has an invalid chunk count".to_string());
                }
                if !message.images.is_empty() {
                    return Err("Ollama continuation state cannot be replayed on an assistant message with images".to_string());
                }
                let visible = mistral_visible_content(&state.content)
                    .ok_or_else(|| "invalid Ollama assistant content chunk".to_string())?;
                if visible != message.content {
                    return Err("Ollama continuation chunks do not match the bound assistant message content".to_string());
                }
                if !state.content.iter().any(|chunk| chunk.get("type").and_then(Value::as_str) == Some("thinking"))
                    || !state.content.iter().any(|chunk| chunk.get("type").and_then(Value::as_str) == Some("text"))
                {
                    return Err("Ollama continuation state must preserve both thinking and visible text chunks".to_string());
                }
                for chunk in &state.content {
                    let bytes = serde_json::to_vec(chunk).map_err(|_| "invalid Ollama assistant content chunk".to_string())?.len();
                    if bytes > MAX_BLOCK_BYTES {
                        return Err("Ollama continuation state contains an oversized chunk".to_string());
                    }
                }
                serde_json::to_vec(state).map_err(|_| "invalid Ollama continuation state".to_string())?.len()
            }
        };

        if state_bytes > MAX_STATE_BYTES {
            return Err("provider continuation state exceeds per-message size limit".to_string());
        }
        request_bytes = request_bytes.saturating_add(state_bytes);
        if request_bytes > MAX_REQUEST_BYTES {
            return Err("provider continuation states exceed per-request size limit".to_string());
        }
    }
    Ok(())
}
