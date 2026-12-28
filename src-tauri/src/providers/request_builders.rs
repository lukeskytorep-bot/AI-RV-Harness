use serde_json::{json, Map, Value};

use super::{ProviderChatRequest, ProviderContinuationState, ProviderKind, ProviderMessage};
use super::adapters::{endpoint, provider_family, ProviderFamily};

pub(super) fn build_chat_request(request: &ProviderChatRequest, base: &str) -> Result<(String, Value), String> {
    if let Some(profile) = request.custom_compatibility_profile {
        if !matches!(request.provider, ProviderKind::CustomOpenai) {
            return Err("Custom compatibility profile is only valid for Custom OpenAI-compatible routes.".into());
        }
        if profile == super::CustomOpenAiCompatibilityProfile::LlamaCpp {
            if request.reasoning_effort.is_some() || request.reasoning_max_tokens.is_some()
                || (request.reasoning_transport_value.is_some() && request.reasoning_transport_kind.as_deref() != Some("enabled_boolean")) {
                return Err("llama.cpp requires the Auto/On/Off reasoning switch; effort and reasoning token budgets are unsupported.".into());
            }
            if let Some(value) = request.reasoning_transport_value.as_deref() {
                if value != "true" && value != "false" { return Err("Invalid llama.cpp thinking boolean.".into()); }
            }
        }
    }
    match provider_family(request.provider) {
        ProviderFamily::OllamaCloud => super::ollama_cloud::build(request,base),
        ProviderFamily::Google => build_google_request(request, base),
        ProviderFamily::Anthropic => Ok(build_anthropic_request(request, base)),
        ProviderFamily::OpenaiCompatible => {
            let (url, body) = build_openai_compatible_request(request, base);
            if matches!(request.provider, ProviderKind::Openai) {
                super::openai_direct::validate(request)?;
                let mut direct = body;
                if let Some(p) = request.top_p { direct["top_p"] = json!(p); }
                return Ok((url, direct));
            }
            if matches!(request.provider, ProviderKind::Deepseek) {
                return deepseek_direct_request(request, url, body);
            }
            if !matches!(request.provider, ProviderKind::Zai) {
                return Ok((url, body));
            }
            let Value::Object(mut body) = body else {
                unreachable!("OpenAI-compatible request builder returns an object");
            };
            if request.reasoning_effort.is_none()
                && (request.reasoning_transport_kind.is_some() || request.reasoning_transport_value.is_some())
            {
                return Err("Explicit Z.AI reasoning requires a selected reasoning effort.".into());
            }
            if let Some(top_p) = request.top_p {
                body.insert("top_p".into(), json!(top_p));
            }
            super::zai::apply_reasoning(&mut body, &request.model_id, request.reasoning_effort.as_deref())?;
            if request.messages.iter().any(|message| matches!(&message.continuation_state, Some(ProviderContinuationState::Zai(_)))) {
                if !super::zai::preserved_thinking_enabled(&request.model_id, request.reasoning_effort.as_deref()) {
                    return Err("Z.AI preserved reasoning requires an eligible model with thinking enabled.".into());
                }
                let thinking = body.entry("thinking").or_insert_with(|| json!({ "type": "enabled" }));
                thinking["clear_thinking"] = Value::Bool(false);
            }
            Ok((url, Value::Object(body)))
        }
    }
}

pub(super) fn build_openai_compatible_request(request: &ProviderChatRequest, base: &str) -> (String, Value) {
    let mut body = Map::new();
    body.insert("model".into(), Value::String(request.model_id.clone()));
    body.insert("messages".into(), Value::Array(request.messages.iter().map(|message| openai_message(request.provider, message)).collect()));
    if let Some(value) = request.temperature {
        body.insert("temperature".into(), json!(value));
    }
    if matches!(request.provider, ProviderKind::Openrouter | ProviderKind::CustomOpenai | ProviderKind::Mistral | ProviderKind::Blackbox | ProviderKind::Deepseek) {
        if let Some(value) = request.top_p {
            body.insert("top_p".into(), json!(value));
        }
        if let Some(value) = request.top_k {
            body.insert("top_k".into(), json!(value));
        }
        if let Some(value) = request.seed {
            let wire_name = if matches!(request.provider, ProviderKind::Mistral) { "random_seed" } else { "seed" };
            body.insert(wire_name.into(), json!(value));
        }
    }
    if let Some(value) = request.max_output_tokens {
        body.insert(openai_compatible_output_token_field(request).into(), json!(value));
    }
    if matches!(request.provider, ProviderKind::Openrouter) {
        if let Some(value) = request.reasoning_max_tokens {
            body.insert("reasoning".into(), json!({ "max_tokens": value }));
        } else if let Some(value) = request.reasoning_transport_value.as_deref().or(request.reasoning_effort.as_deref()) {
            let kind = request.reasoning_transport_kind.as_deref().unwrap_or("effort");
            if kind == "enabled_boolean" {
                body.insert("reasoning".into(), json!({ "enabled": value == "true" }));
            } else {
                body.insert("reasoning".into(), json!({ "effort": value }));
            }
        }
    } else if matches!(request.provider, ProviderKind::CustomOpenai) {
        if let Some(value) = request.reasoning_transport_value.as_deref().or(request.reasoning_effort.as_deref()) {
            if request.custom_compatibility_profile == Some(super::CustomOpenAiCompatibilityProfile::LlamaCpp) {
                body.insert("chat_template_kwargs".into(), json!({ "enable_thinking": value == "true" }));
            } else if request.reasoning_transport_kind.as_deref() == Some("enabled_boolean") {
                body.insert("reasoning".into(), json!({ "enabled": value == "true" }));
            } else {
                body.insert("reasoning_effort".into(), json!(value));
            }
        }
    } else if !matches!(request.provider, ProviderKind::Zai | ProviderKind::Deepseek) {
        if let Some(value) = request.reasoning_transport_value.as_deref().or(request.reasoning_effort.as_deref()) {
            body.insert("reasoning_effort".into(), json!(value));
        }
    }
    if matches!(request.provider, ProviderKind::Openrouter) {
        if let Some(routing) = request.provider_routing.as_ref() {
            let mut provider = Map::new();
            if !routing.order.is_empty() {
                provider.insert("order".into(), json!(&routing.order));
            }
            if !routing.only.is_empty() {
                provider.insert("only".into(), json!(&routing.only));
            }
            if !routing.ignore.is_empty() {
                provider.insert("ignore".into(), json!(&routing.ignore));
            }
            if let Some(value) = routing.allow_fallbacks {
                provider.insert("allow_fallbacks".into(), json!(value));
            }
            if let Some(value) = routing.require_parameters {
                provider.insert("require_parameters".into(), json!(value));
            }
            if !provider.is_empty() {
                body.insert("provider".into(), Value::Object(provider));
            }
        }
    }
    (endpoint(base, "chat/completions"), Value::Object(body))
}

/// DeepSeek Chat Completions: default (absent) is thinking ON/high.
/// Never reinterpret OpenRouter reasoning transport or silently clamp samplers.
fn deepseek_direct_request(request: &ProviderChatRequest, url: String, body: Value) -> Result<(String, Value), String> {
    let Value::Object(mut body) = body else { unreachable!("OpenAI-compatible builder returns object") };
    if request.reasoning_max_tokens.is_some() || request.top_k.is_some() || request.seed.is_some() {
        return Err("DeepSeek direct does not support a separate reasoning budget, top_k or seed".into());
    }
    let known = matches!(request.model_id.as_str(), "deepseek-flash" | "deepseek-v4-pro");
    if !known && (request.reasoning_effort.is_some() || request.temperature.is_some() || request.top_p.is_some()) {
        return Err("Unknown DeepSeek direct model: manual reasoning and sampling require verified model metadata".into());
    }
    if request.reasoning_effort.is_none() && (request.reasoning_transport_kind.is_some() || request.reasoning_transport_value.is_some()) {
        return Err("DeepSeek reasoning transport requires the original selected effort".into());
    }
    let thinking = request.reasoning_effort.as_deref() != Some("none");
    if let Some(effort) = request.reasoning_effort.as_deref() {
        if !matches!(effort, "none" | "low" | "high" | "max") {
            return Err("DeepSeek direct supports only reasoning OFF, LOW, HIGH or MAX".into());
        }
        if effort == "none" {
            if request.reasoning_transport_kind.as_deref() != Some("enabled_boolean")
                || request.reasoning_transport_value.as_deref() != Some("false") {
                return Err("DeepSeek OFF requires the explicit disabled thinking transport".into());
            }
            body.insert("thinking".into(), json!({"type":"disabled"}));
        } else {
            if request.reasoning_transport_kind.as_deref() != Some("effort")
                || request.reasoning_transport_value.as_deref() != Some(effort) {
                return Err("DeepSeek thinking effort transport does not match the selected effort".into());
            }
            body.insert("thinking".into(), json!({"type":"enabled"}));
            body.insert("reasoning_effort".into(), json!(effort));
        }
    }
    if let Some(temperature) = request.temperature {
        if !temperature.is_finite() || !(0.0..=2.0).contains(&temperature) {
            return Err("DeepSeek temperature must be between 0 and 2".into());
        }
        if thinking { return Err("DeepSeek ignores manual temperature in thinking mode".into()); }
    }
    if let Some(top_p) = request.top_p {
        if !top_p.is_finite() || !(0.0 < top_p && top_p <= 1.0) {
            return Err("DeepSeek top_p must be above 0 and at most 1".into());
        }
        if request.model_id == "deepseek-flash" {
            if !thinking { return Err("DeepSeek Flash ignores top_p with thinking disabled".into()); }
            if top_p < 0.95 { return Err("DeepSeek Flash clamps thinking top_p below 0.95".into()); }
        } else if thinking {
            return Err("DeepSeek V4 Pro ignores top_p in thinking mode".into());
        }
    }
    Ok((url, Value::Object(body)))
}

fn openai_compatible_output_token_field(request: &ProviderChatRequest) -> &'static str {
    match request.provider {
        ProviderKind::Openrouter | ProviderKind::Openai => "max_completion_tokens",
        ProviderKind::Zai | ProviderKind::Deepseek | ProviderKind::Mistral | ProviderKind::Blackbox => "max_tokens",
        ProviderKind::CustomOpenai => request.custom_output_token_field.unwrap_or(super::CustomOpenAiOutputTokenField::MaxTokens).as_str(),
        ProviderKind::Google | ProviderKind::Anthropic | ProviderKind::OllamaCloud => unreachable!("native provider routed through OpenAI-compatible request builder"),
    }
}

fn openai_message(provider: ProviderKind, message: &ProviderMessage) -> Value {
    let content = if matches!(provider, ProviderKind::Mistral) {
        if let Some(ProviderContinuationState::Mistral(state)) = message.continuation_state.as_ref() {
            Value::Array(state.content.clone())
        } else if message.images.is_empty() {
            Value::String(message.content.clone())
        } else {
            let mut parts = vec![json!({ "type": "text", "text": message.content })];
            for image in &message.images {
                parts.push(json!({ "type": "image_url", "image_url": { "url": format!("data:{};base64,{}", image.mime_type, image.data_base64) } }));
            }
            Value::Array(parts)
        }
    } else if message.images.is_empty() {
        Value::String(message.content.clone())
    } else {
        let mut parts = vec![json!({ "type": "text", "text": message.content })];
        for image in &message.images {
            parts.push(json!({ "type": "image_url", "image_url": { "url": format!("data:{};base64,{}", image.mime_type, image.data_base64) } }));
        }
        Value::Array(parts)
    };
    let mut object = Map::new();
    object.insert("role".into(), Value::String(message.role.clone()));
    object.insert("content".into(), content);
    if matches!(provider, ProviderKind::Zai) {
        if let Some(ProviderContinuationState::Zai(state)) = message.continuation_state.as_ref() {
            object.insert("reasoning_content".into(), Value::String(state.reasoning_content.clone()));
        }
    }
    if matches!(provider, ProviderKind::CustomOpenai) {
        if let Some(ProviderContinuationState::Custom(state)) = message.continuation_state.as_ref() {
            object.insert("reasoning_content".into(), Value::String(state.reasoning_content.clone()));
        }
    }
    if matches!(provider, ProviderKind::Openrouter) {
        if let Some(ProviderContinuationState::OpenRouter(state)) = message.continuation_state.as_ref() {
            object.insert("reasoning_details".into(), Value::Array(state.reasoning_details.clone()));
        }
    }
    Value::Object(object)
}

pub(super) fn build_google_request(request: &ProviderChatRequest, base: &str) -> Result<(String, Value), String> {
    let clean_model = request.model_id.trim().trim_start_matches("models/");
    if clean_model.contains('/') || clean_model.contains(':') {
        return Err("invalid Google model id".to_string());
    }
    let system_text = request
        .messages
        .iter()
        .filter(|message| message.role == "system")
        .map(|message| message.content.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");
    let contents = request
        .messages
        .iter()
        .filter(|message| message.role != "system")
        .map(|message| {
            let role = if message.role == "assistant" { "model" } else { "user" };
            let mut parts = if let Some(ProviderContinuationState::Google(state)) = message.continuation_state.as_ref() {
                state.parts.iter().map(|part| {
                    let mut value = Map::new();
                    value.insert("text".into(), Value::String(part.text.clone()));
                    if let Some(thought) = part.thought {
                        value.insert("thought".into(), Value::Bool(thought));
                    }
                    if let Some(signature) = part.thought_signature.as_ref() {
                        value.insert("thoughtSignature".into(), Value::String(signature.clone()));
                    }
                    Value::Object(value)
                }).collect::<Vec<_>>()
            } else {
                vec![json!({ "text": message.content })]
            };
            for image in &message.images {
                parts.push(json!({ "inlineData": { "mimeType": image.mime_type, "data": image.data_base64 } }));
            }
            json!({ "role": role, "parts": parts })
        })
        .collect::<Vec<_>>();
    let mut generation = Map::new();
    if let Some(value) = request.temperature {
        generation.insert("temperature".into(), json!(value));
    }
    if let Some(value) = request.max_output_tokens {
        generation.insert("maxOutputTokens".into(), json!(value));
    }
    if let Some(value) = request.reasoning_transport_value.as_deref().or(request.reasoning_effort.as_deref()) {
        let kind = request.reasoning_transport_kind.as_deref().unwrap_or("thinking_level");
        if kind == "enabled_boolean" {
            generation.insert("thinkingConfig".into(), json!({ "thinkingLevel": if value == "true" { "high" } else { "minimal" } }));
        } else {
            generation.insert("thinkingConfig".into(), json!({ "thinkingLevel": value }));
        }
    }
    let mut body = Map::new();
    body.insert("contents".into(), Value::Array(contents));
    if !system_text.is_empty() {
        body.insert("systemInstruction".into(), json!({ "parts": [{ "text": system_text }] }));
    }
    if !generation.is_empty() {
        body.insert("generationConfig".into(), Value::Object(generation));
    }
    Ok((endpoint(base, &format!("models/{clean_model}:generateContent")), Value::Object(body)))
}

pub(super) fn build_anthropic_request(request: &ProviderChatRequest, base: &str) -> (String, Value) {
    let system_text = request
        .messages
        .iter()
        .filter(|message| message.role == "system")
        .map(|message| message.content.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");
    let messages = request
        .messages
        .iter()
        .filter(|message| message.role != "system")
        .map(|message| {
            if let Some(ProviderContinuationState::Anthropic(state)) = message.continuation_state.as_ref() {
                let mut blocks = state.blocks.clone();
                blocks.push(json!({ "type": "text", "text": message.content }));
                json!({ "role": message.role, "content": blocks })
            } else if message.images.is_empty() {
                json!({ "role": message.role, "content": message.content })
            } else {
                let mut blocks = vec![json!({ "type": "text", "text": message.content })];
                for image in &message.images {
                    blocks.push(json!({ "type": "image", "source": { "type": "base64", "media_type": image.mime_type, "data": image.data_base64 } }));
                }
                json!({ "role": message.role, "content": blocks })
            }
        })
        .collect::<Vec<_>>();
    let mut body = Map::new();
    body.insert("model".into(), json!(request.model_id));
    body.insert("messages".into(), Value::Array(messages));
    body.insert("max_tokens".into(), json!(request.max_output_tokens.unwrap_or(8192)));
    if !system_text.is_empty() {
        body.insert("system".into(), json!(system_text));
    }
    if let Some(value) = request.temperature {
        body.insert("temperature".into(), json!(value));
    }
    // Exact Anthropic thinking controls vary by model generation. They are deliberately
    // not synthesized here; the dynamic registry currently leaves those levels unknown.
    (endpoint(base, "messages"), Value::Object(body))
}


pub(super) fn enable_chat_streaming(body: &mut Value) -> Result<(), String> {
    let object = body.as_object_mut().ok_or_else(|| "chat request body must be an object".to_string())?;
    object.insert("stream".into(), Value::Bool(true));
    Ok(())
}

pub(super) fn enable_mistral_chat_streaming(body: &mut Value) -> Result<(), String> {
    let object = body.as_object_mut().ok_or_else(|| "chat request body must be an object".to_string())?;
    object.insert("stream".into(), Value::Bool(true));
    Ok(())
}


