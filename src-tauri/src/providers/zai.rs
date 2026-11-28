use std::{collections::BTreeMap, sync::OnceLock};

use serde::Deserialize;
use serde_json::{json, Map, Value};

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum ReasoningMode {
    Toggle,
    Effort,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReasoningContract {
    models: Vec<String>,
    mode: ReasoningMode,
    options: Vec<String>,
    legacy_efforts: BTreeMap<String, String>,
}

fn reasoning_contracts() -> &'static [ReasoningContract] {
    const SOURCE: &str = include_str!("../../../src/resources/zaiDirectReasoning.json");
    static CONTRACTS: OnceLock<Vec<ReasoningContract>> = OnceLock::new();
    CONTRACTS.get_or_init(|| serde_json::from_str(SOURCE).expect("bundled Z.AI reasoning contract"))
}

pub(super) fn is_known_model(model_id: &str) -> bool {
    reasoning_contract(model_id).is_some()
}

pub(super) fn preserved_thinking_enabled(model_id: &str, effort: Option<&str>) -> bool {
    if model_id == "glm-4.6" {
        return false;
    }
    reasoning_contract(model_id).is_some_and(|contract| {
        effort.is_none_or(|value| {
            let selected = contract.legacy_efforts.get(value).map_or(value, String::as_str);
            selected != "none" && contract.options.iter().any(|option| option == selected)
        })
    })
}

fn reasoning_contract(model_id: &str) -> Option<&'static ReasoningContract> {
    reasoning_contracts()
        .iter()
        .find(|entry| entry.models.iter().any(|model| model == model_id))
}

pub(super) fn apply_reasoning(
    body: &mut Map<String, Value>,
    model_id: &str,
    effort: Option<&str>,
) -> Result<(), String> {
    let Some(effort) = effort else {
        return Ok(());
    };

    let unsupported = || "Selected reasoning option is unsupported for this Z.AI model.".to_string();
    let contract = reasoning_contract(model_id).ok_or_else(unsupported)?;
    let selected = contract.legacy_efforts.get(effort).map_or(effort, String::as_str);
    if !contract.options.iter().any(|option| option == selected) {
        return Err(unsupported());
    }

    let mode = if selected == "none" { "disabled" } else { "enabled" };
    body.insert("thinking".into(), json!({ "type": mode }));
    if selected != "none" && matches!(contract.mode, ReasoningMode::Effort) {
        body.insert("reasoning_effort".into(), json!(selected));
    }
    Ok(())
}
