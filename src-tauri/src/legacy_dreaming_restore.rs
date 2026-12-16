use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{Sqlite, SqliteConnection, Transaction};
use std::collections::HashSet;

fn digest(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

// Catalogues and settlement plans contain safe integers only. Snapshot numbers
// that include model settings are verified against their original UTF-8 bytes.
fn canonical(value: &Value) -> Result<String, String> {
    match value {
        Value::Array(values) => {
            let parts = values.iter().map(canonical).collect::<Result<Vec<_>, _>>()?;
            Ok(format!("[{}]", parts.join(",")))
        }
        Value::Object(object) => {
            let mut keys: Vec<_> = object.keys().collect();
            keys.sort_by(|left, right| left.encode_utf16().cmp(right.encode_utf16()));
            let parts = keys
                .into_iter()
                .map(|key| Ok(format!("{}:{}", json!(key), canonical(&object[key])?)))
                .collect::<Result<Vec<_>, String>>()?;
            Ok(format!("{{{}}}", parts.join(",")))
        }
        Value::Number(number) => match number.as_i64() {
            Some(integer) if integer.unsigned_abs() <= 9_007_199_254_740_991 => Ok(integer.to_string()),
            _ if number.as_f64() == Some(0.0) => Ok("0".to_string()),
            _ => Err("Invalid Dreaming V2 catalogue integer".to_string()),
        },
        _ => Ok(value.to_string()),
    }
}

fn parse(text: &str) -> Result<Value, String> {
    serde_json::from_str(text).map_err(|_| "Invalid Dreaming V2 JSON".to_string())
}

fn list<'a>(value: &'a Value, key: &str) -> Result<&'a [Value], String> {
    value[key].as_array().map(Vec::as_slice).ok_or_else(|| "Missing Dreaming V2 records".to_string())
}

fn text<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> {
    value[key].as_str().ok_or_else(|| "Missing Dreaming V2 text".to_string())
}

fn is_hash(value: &Value) -> bool {
    value.as_str().is_some_and(|s| {
        s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

const DURABLE_CATALOG_TOKENS: u64 = 65536;
fn catalog_hash_with_limit(active: &[Value], terminal: &[Value], max_tokens: u64) -> Result<String, String> {
    let payload = canonical(&json!({ "active": active, "terminal": terminal }))?;
    let units = payload.encode_utf16().count() as u64;
    // Equivalent to ceil((units / 3.5 + 6) * 1.15) <= max_tokens.
    if active.len() > 32 || terminal.len() > 16 || (units * 2 + 42) * 23 > max_tokens * 140 {
        return Err("Dreaming V2 catalogue capacity exceeded".to_string());
    }
    Ok(digest(&payload))
}

fn catalog_hash(active: &[Value], terminal: &[Value]) -> Result<String, String> {
    catalog_hash_with_limit(active, terminal, DURABLE_CATALOG_TOKENS)
}

fn checked_plan(payload: &str, hash: &str) -> Result<Value, String> {
    let plan = parse(payload)?;
    let mut signed = json!({ "evidence": list(&plan, "evidence")?, "revisions": list(&plan, "revisions")? });
    if let Some(binding) = plan.get("binding") {
        if binding.as_object().map(serde_json::Map::len) != Some(4)
            || binding["validatorVersion"] != 2 || binding["planVersion"] != 2
            || !is_hash(&binding["analysisCanonicalSha256"]) || !is_hash(&binding["decisionPlanSha256"]) {
            return Err("Invalid Dreaming V2 plan binding".into());
        }
        signed["binding"] = binding.clone();
    }
    if payload.len() > 2_000_000 || digest(payload) != hash || canonical(&plan)? != payload
        || plan.as_object().map_or(0, |item| item.len()) != 4 + usize::from(plan.get("binding").is_some())
        || !is_hash(&plan["receiptSha256"])
        || digest(&canonical(&signed)?)
            != text(&plan, "planSha256")?
    {
        return Err("Invalid Dreaming V2 settlement data".to_string());
    }
    Ok(plan)
}

fn empty_js_text(text: &str) -> bool {
    text.trim_matches(|c| matches!(c, '\u{0009}'..='\u{000D}' | '\u{0020}' | '\u{00A0}' | '\u{1680}'
        | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')).is_empty()
}

fn bounded(value: &Value, key: &str, length: usize) -> bool {
    value[key].as_str().is_some_and(|s| !empty_js_text(s) && s.chars().count() <= length)
}

fn apply(
    active: &mut Vec<Value>,
    terminal: &mut Vec<Value>,
    known: &mut HashSet<String>,
    plan: &Value,
) -> Result<bool, String> {
    let revisions = list(plan, "revisions")?;
    let visible: HashSet<String> = active.iter().chain(terminal.iter())
        .filter_map(|item| item["id"].as_str().map(str::to_owned)).collect();
    let mut ids = HashSet::new();
    let mut created = 0;
    for item in revisions {
        let id = text(item, "id")?;
        let revision = item["revision"].as_u64().unwrap_or_default();
        let position = active.iter().position(|old| old["id"] == id);
        let lifecycle = text(item, "lifecycle")?;
        if !ids.insert(id) || !matches!(lifecycle, "open" | "rejected" | "archived")
            || !matches!(item["assessment"].as_str(), Some("new" | "unchanged" | "strengthened" | "weakened" | "mixed" | "insufficient_evidence"))
            || item.as_object().map_or(0, |object| object.len()) != 9 + usize::from(item.get("relatedHypothesisId").is_some()) + usize::from(item.get("reasonSource").is_some())
            || item.get("reasonSource").is_some_and(|v| !matches!(v.as_str(), Some("model_decision" | "hypothesis_basis" | "system_action")))
            || ![("id", 200), ("title", 120), ("statement", 1000), ("scopeOfClaim", 400), ("nextCheck", 600), ("reason", 800)]
                .iter().all(|(key, size)| bounded(item, key, *size))
            || item.get("relatedHypothesisId").is_some_and(|link| link.as_str().is_none_or(|id| empty_js_text(id) || id.chars().count() > 200))
        {
            return Err("Invalid Dreaming V2 hypothesis revision".to_string());
        }
        if let Some(position) = position {
            if active[position]["revision"].as_u64().and_then(|n| n.checked_add(1)) != Some(revision)
                || active[position].get("relatedHypothesisId") != item.get("relatedHypothesisId")
            {
                return Err("Stale Dreaming V2 hypothesis revision".to_string());
            }
            if lifecycle == "open" {
                active[position] = item.clone();
            } else {
                active.remove(position);
            }
        } else {
            created += 1;
            if revision != 1 || created > 8 || !known.insert(id.to_owned())
                || item["relatedHypothesisId"].as_str().is_some_and(|link| !visible.contains(link))
            {
                return Err("Invalid new Dreaming V2 hypothesis".to_string());
            }
            if lifecycle == "open" {
                active.push(item.clone());
            }
        }
        if lifecycle != "open" {
            terminal.insert(0, json!({ "id": id, "revision": revision, "title": item["title"], "lifecycle": lifecycle }));
        }
    }
    terminal.truncate(16);
    let mut citations = HashSet::new();
    for evidence in list(plan, "evidence")? {
        let id = text(evidence, "hypothesisId")?;
        let event = text(evidence, "eventId")?;
        if !ids.contains(id) || !citations.insert((id, event))
            || evidence.as_object().map_or(0, |object| object.len()) != 6
            || !bounded(evidence, "reason", 400) || !bounded(evidence, "sessionId", 200)
            || !bounded(evidence, "eventId", 200) || !is_hash(&evidence["sourceSha256"])
            || !matches!(evidence["stance"].as_str(), Some("support" | "contradict" | "ambiguous"))
        {
            return Err("Invalid Dreaming V2 hypothesis evidence".to_string());
        }
    }
    Ok(!revisions.is_empty())
}

#[derive(Default)]
struct Catalog {
    active: Vec<Value>,
    terminal: Vec<Value>,
    known: HashSet<String>,
    revision: i64,
}

impl Catalog {
    fn hash(&self) -> Result<String, String> {
        catalog_hash(&self.active, &self.terminal)
    }


    fn apply(&mut self, plan: &Value) -> Result<(), String> {
        if apply(&mut self.active, &mut self.terminal, &mut self.known, plan)? {
            self.revision += 1;
        }
        Ok(())
    }
}

fn apply_promotions(catalog: &mut Catalog, plan: &Value) -> Result<(), String> {
    let revisions = list(plan, "revisions")?;
    if revisions.is_empty() || revisions.len() > 8 || !list(plan, "evidence")?.is_empty() {
        return Err("Invalid Dreaming V2 promotion journal".to_string());
    }
    for item in revisions {
        let id = text(item, "id")?;
        let position = catalog.active.iter().position(|old| old["id"] == id)
            .ok_or_else(|| "Dreaming V2 promotion has no open hypothesis".to_string())?;
        let mut expected = catalog.active.remove(position);
        let revision = expected["revision"].as_u64().and_then(|revision| revision.checked_add(1))
            .ok_or_else(|| "Invalid Dreaming V2 promotion revision".to_string())?;
        expected["lifecycle"] = json!("promoted");
        expected["revision"] = json!(revision);
        if &expected != item {
            return Err("Dreaming V2 promotion modified the hypothesis".to_string());
        }
        catalog.terminal.insert(0, json!({
            "id": id, "revision": revision, "title": item["title"], "lifecycle": "promoted"
        }));
    }
    catalog.terminal.truncate(16);
    catalog.revision += 1;
    Ok(())
}

async fn load_catalog(
    connection: &mut SqliteConnection,
    profile: &str,
    viewer: &str,
    route: &str,
    language: &str,
) -> Result<Catalog, String> {
    let incomplete: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM dreaming_v2_incomplete_history WHERE profile_id = $1 AND viewer_id = $2 AND model_route = $3 AND language = $4)",
    )
    .bind(profile)
    .bind(viewer)
    .bind(route)
    .bind(language)
    .fetch_one(&mut *connection)
    .await
    .map_err(|error| error.to_string())?;
    if incomplete {
        return Err("Incomplete Dreaming V2 hypothesis history".to_string());
    }
    let rows = sqlx::query_as::<_, (String, String, i64, String, i64, String)>(
        "SELECT payload, payload_sha256, base_revision, base_sha256, result_revision, result_sha256 FROM dreaming_hypothesis_history WHERE profile_id = $1 AND viewer_id = $2 AND model_route = $3 AND language = $4 ORDER BY sequence",
    )
    .bind(profile)
    .bind(viewer)
    .bind(route)
    .bind(language)
    .fetch_all(connection)
    .await
    .map_err(|e| e.to_string())?;
    let mut catalog = Catalog::default();
    let mut hash = catalog.hash()?;
    for (payload, checksum, base_revision, base_hash, result_revision, result_hash) in rows {
        if base_revision != catalog.revision || base_hash != hash {
            return Err("Invalid Dreaming V2 settlement history".to_string());
        }
        let plan = checked_plan(&payload, &checksum)?;
        // Settlements on the original journal could never contain promoted revisions.
        // On schema 049 only immutable document settlements contribute this row shape.
        if list(&plan, "revisions")?.iter().any(|item| item["lifecycle"] == "promoted") {
            apply_promotions(&mut catalog, &plan)?;
        } else {
            catalog.apply(&plan)?;
        }
        hash = catalog.hash()?;
        if result_revision != catalog.revision || result_hash != hash {
            return Err("Invalid Dreaming V2 settlement history".to_string());
        }
    }
    Ok(catalog)
}

/// Backup and restore use one read transaction so the checkpoint and journal
/// cannot be inspected on opposite sides of a concurrent settlement.
pub(crate) async fn validate_restore_history(
    transaction: &mut Transaction<'_, Sqlite>,
) -> Result<(), String> {
    let scopes = sqlx::query_as::<_, (String, String, String, String)>(
        "SELECT DISTINCT profile_id, viewer_id, json_extract(snapshot_json, '$.modelRoute'), json_extract(snapshot_json, '$.language') FROM dreaming_runs WHERE json_extract(snapshot_json, '$.version') = 2",
    )
    .fetch_all(&mut **transaction)
    .await
    .map_err(|error| error.to_string())?;
    for (profile, viewer, route, language) in scopes {
        load_catalog(transaction, &profile, &viewer, &route, &language).await?;
    }
    Ok(())
}
