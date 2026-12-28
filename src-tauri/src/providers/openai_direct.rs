use super::ProviderChatRequest;
use serde_json::Value;
use std::sync::OnceLock;

// Only exact Chat Completions IDs use SSE. Unknown IDs retain the legacy transport.
pub(super) fn model(id: &str) -> Option<&'static Value> {
    static CONTRACT: OnceLock<Value> = OnceLock::new();
    CONTRACT.get_or_init(|| serde_json::from_str(include_str!(
        "../../../src/resources/openaiDirect.json"
    )).expect("embedded OpenAI model table")).get(id)
}

pub(super) fn validate(request: &ProviderChatRequest) -> Result<(), String> {
    let contract = model(&request.model_id);
    let effort = request.reasoning_effort.as_deref();
    if request.seed.is_some() || request.top_k.is_some()
        || (request.top_p.is_some() && contract.is_none())
    {
        return Err("additional sampling parameters are supported only for verified OpenAI top_p".into());
    }
    if request.reasoning_transport_value.as_deref().is_some_and(|v| Some(v) != effort)
        || request.reasoning_transport_kind.as_deref().is_some_and(|k| k != "effort" || effort.is_none())
    {
        return Err("OpenAI reasoning transport mismatch".into());
    }
    if contract.is_none() && (effort.is_some() || request.temperature.is_some()) {
        return Err("Unknown OpenAI model requires automatic reasoning and temperature".into());
    }
    if let Some(m) = contract {
        if request.temperature.is_some_and(|t| !(0.0..=2.0).contains(&t)) {
            return Err("OpenAI temperature must be between 0 and 2".into());
        }
        if let Some(e) = effort {
            if !m["efforts"].as_array().is_some_and(|list| list.iter().any(|v| v.as_str() == Some(e))) {
                return Err("Unsupported OpenAI reasoning effort".into());
            }
        }
        let sampling = m["sampling"] == "always"
            || (m["sampling"] == "none" && matches!(effort, None | Some("none")));
        if !sampling && (request.temperature.is_some() || request.top_p.is_some()) {
            return Err("Set OpenAI temperature and top_p to Auto for this model and effort".into());
        }
        if request.max_output_tokens.is_some_and(|n| Some(u64::from(n)) > m["output"].as_u64()) {
            return Err("OpenAI model output limit exceeded".into());
        }
    }
    Ok(())
}
