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

fn bind_text(values: &[Value], index: usize) -> Result<&str, String> {
    values[index].as_str().ok_or_else(|| "Missing Dreaming V2 write argument".to_string())
}

fn is_hash(value: &Value) -> bool {
    value.as_str().is_some_and(|s| {
        s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

const DURABLE_CATALOG_TOKENS: u64 = 65536;
const LEGACY_CATALOG_TOKENS: u64 = 8192;

fn is_fix7_snapshot(snapshot: &Value) -> bool {
    snapshot["preparation"]["resources"]["promptContractVersion"] == 4
        || snapshot["preparation"]["resources"]["consolidationProtocol"] == 3
}

pub(crate) fn validate_insert(values: &[Value]) -> Result<(), String> {
    let source = bind_text(values, 3)?;
    let snapshot = parse(source)?;
    if snapshot["version"] != 2 {
        return Ok(());
    }
    let is_fix7 = is_fix7_snapshot(&snapshot);
    let catalog = &snapshot["hypotheses"];
    let max_catalog_tokens = if is_fix7 { DURABLE_CATALOG_TOKENS } else { LEGACY_CATALOG_TOKENS };
    if source.len() > 2_000_000 || digest(source) != bind_text(values, 4)?
        || catalog_hash_with_limit(list(catalog, "active")?, list(catalog, "terminal")?, max_catalog_tokens)? != text(catalog, "sha256")?
    {
        return Err("Invalid Dreaming V2 snapshot hash".to_string());
    }
    for source in list(&snapshot, "sources")? {
        if digest(text(source, "text")?) != text(source, "sha256")? {
            return Err("Invalid Dreaming V2 source hash".to_string());
        }
    }
    let preparation = &snapshot["preparation"];
    if preparation["resources"].get("evidenceMergeVersion").is_some_and(|version|
        version.as_u64() != Some(1) || preparation["reflectionProtocol"] != 3
            || preparation["reconsiderationProtocol"] != 3
            || !matches!(preparation["resources"]["promptContractVersion"].as_u64(), Some(3 | 4))) {
        return Err("Unsupported Dreaming V2 evidence merge version".to_string());
    }
    if is_fix7 {
        if let Some(view) = preparation["resources"].get("hypothesisView").filter(|v| !v.is_null()) {
            let limit = view["limitTokens"].as_u64().ok_or_else(|| "Invalid Dreaming V2 hypothesis view".to_string())?;
            let measured = view["viewTokens"].as_u64().ok_or_else(|| "Invalid Dreaming V2 hypothesis view".to_string())?;
            if limit == 0 || limit > LEGACY_CATALOG_TOKENS || measured > limit {
                return Err("Dreaming V2 hypothesis view capacity exceeded".to_string());
            }
        }
    }
    for document in [
        &preparation["memory"]["fieldGuide"],
        &preparation["memory"]["viewerNotes"],
        &preparation["lexicon"],
    ] {
        if digest(text(document, "content")?) != text(document, "sha256")? {
            return Err("Invalid Dreaming V2 prepared document hash".to_string());
        }
    }
    Ok(())
}

fn invalid_normalization(normalization: &Value, receipt: &Value) -> bool {
    if normalization.is_null() {
        return false;
    }
    let Some(operations) = normalization["operations"].as_array() else {
        return true;
    };
    let allowed = [
        "bom",
        "outer_whitespace",
        "fence",
        "trailing_commas",
        "document_alias",
        "source_alias",
        "short_alias",
        "evidence_merge",
        "local_maintenance_extract",
    ];
    let mut previous = None;
    for operation in operations {
        let Some(index) = allowed.iter().position(|name| Some(*name) == operation.as_str()) else {
            return true;
        };
        if previous.is_some_and(|prior| index <= prior) {
            return true;
        }
        previous = Some(index);
    }
    normalization.as_object().map(serde_json::Map::len) != Some(4)
        || normalization["version"].as_u64() != Some(1)
        || normalization["rawSha256"] != receipt["rawSha256"]
        || !is_hash(&normalization["canonicalSha256"])
}

fn valid_dispatch_diagnostic(attempt: &Value, d: &Value) -> bool {
    let outcome = &attempt["outcome"];
    let retry = match (outcome["kind"].as_str(), attempt["slot"].as_u64()) {
        (Some("response_received"), _) => "validation",
        (_, Some(1)) => "blocked",
        (Some("failed"), _) => "eligible",
        _ => "approval",
    };
    let count = |v: &Value| v.as_u64().is_some_and(|n| n <= 9_007_199_254_740_991);
    let id = &d["requestId"];
    d.as_object().is_some_and(|m| m.len() == 9 && ["requestId", "elapsedMs", "characters", "rule"].iter().all(|k| m.contains_key(*k)))
        && d["version"] == 1 && d["retry"] == retry
        && matches!(d["renewal"].as_str(), Some("ok" | "none" | "failed"))
        && match outcome["kind"].as_str() {
            Some("response_received") => d["providerOutcome"] == "response_finished",
            Some("failed") if d["source"] != "stream_repetition_detected" =>
                matches!(d["providerOutcome"].as_str(), Some("not_dispatched" | "response_finished")),
            _ => d["providerOutcome"] == "dispatch_unknown",
        }
        && (d["elapsedMs"].is_null() || count(&d["elapsedMs"]))
        && (id.is_null() || id.as_str().is_some_and(|s| s.len() == 36 && s.bytes().enumerate().all(|(i,b)|
            if matches!(i, 8 | 13 | 18 | 23) { b == b'-' } else { b.is_ascii_hexdigit() })))
        && match d["source"].as_str() {
            Some("stream_repetition_detected") => outcome["kind"] == "failed" && outcome["reason"] == "provider_failure"
                && outcome["evidence"].is_null() && count(&d["characters"])
                && d["rule"].as_str().is_some_and(|s| (1..=64).contains(&s.len())
                    && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')),
            Some("user_stop" | "panel_unmounted" | "provider_timeout" | "unknown" | "provider_failure" | "response_received") =>
                d["rule"].is_null() && d["characters"].is_null(),
            _ => false,
        }
}

pub(crate) fn validate_progress(values: &[Value]) -> Result<(), String> {
    let progress = parse(bind_text(values, 0)?)?;
    for attempt in list(&progress, "attempts")? {
        let outcome = &attempt["outcome"];
        if outcome.get("diagnostic").is_some_and(|d| !valid_dispatch_diagnostic(attempt, d)) {
            return Err("Invalid Dreaming V2 dispatch diagnostic".to_string());
        }
        if !is_hash(&attempt["contractSha256"]) {
            return Err("Invalid Dreaming V2 request hash".to_string());
        }
        if outcome["kind"] == "response_received" {
            let receipt = &outcome["receipt"];
            let raw = text(receipt, "text")?;
            let validation = &outcome["validation"];
            if empty_js_text(raw) || raw.len() > 2_000_000
                || receipt["contractSha256"] != attempt["contractSha256"]
                || digest(raw) != text(receipt, "rawSha256")?
                || match validation["kind"].as_str() {
                    Some("accepted") => !is_hash(&validation["acceptedSha256"])
                        || invalid_normalization(&validation["normalization"], receipt),
                    Some("rejected") => !matches!(validation["reason"].as_str(), Some("capacity" | "invalid_json" | "invalid_schema"))
                        || !validation["acceptedSha256"].is_null(),
                    _ => !validation.is_null(),
                }
            {
                return Err("Invalid Dreaming V2 receipt binding".to_string());
            }
        }
    }
    Ok(())
}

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

    fn hash_with_limit(&self, max_tokens: u64) -> Result<String, String> {
        catalog_hash_with_limit(&self.active, &self.terminal, max_tokens)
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

pub(crate) async fn validate_new_catalog(
    transaction: &mut Transaction<'_, Sqlite>,
    values: &[Value],
) -> Result<(), String> {
    let snapshot = parse(bind_text(values, 3)?)?;
    if snapshot["version"] != 2 {
        return Ok(());
    }
    let catalog = load_catalog(transaction, bind_text(values, 1)?, bind_text(values, 2)?,
        text(&snapshot, "modelRoute")?, text(&snapshot, "language")?).await?;
    if snapshot["hypotheses"]["revision"].as_i64() != Some(catalog.revision)
        || text(&snapshot["hypotheses"], "sha256")? != catalog.hash()? {
        return Err("Stale Dreaming V2 catalogue".to_string());
    }
    Ok(())
}

pub(crate) async fn validate_existing_run(
    transaction: &mut Transaction<'_, Sqlite>,
    values: &[Value],
) -> Result<(), String> {
    let profile = bind_text(values, 2)?;
    let viewer = bind_text(values, 3)?;
    let stored = sqlx::query_as::<_, (String, String, String)>(
        "SELECT snapshot_json, snapshot_sha256, progress_json FROM dreaming_runs WHERE id = $1 AND profile_id = $2 AND viewer_id = $3 AND json_extract(snapshot_json, '$.version') = 2",
    )
    .bind(bind_text(values, 1)?).bind(profile).bind(viewer)
    .fetch_optional(&mut **transaction).await.map_err(|e| e.to_string())?;
    if let Some((snapshot, hash, progress)) = stored {
        if digest(&snapshot) != hash {
            return Err("Invalid persisted Dreaming V2 snapshot".to_string());
        }
        let snapshot = parse(&snapshot)?;
        validate_progress(&[Value::String(progress)])?;
        load_catalog(transaction, profile, viewer, text(&snapshot, "modelRoute")?, text(&snapshot, "language")?).await?;
    }
    Ok(())
}

pub(crate) async fn validate_settlement(transaction: &mut Transaction<'_, Sqlite>, values: &[Value]) -> Result<(), String> {
    let plan = checked_plan(bind_text(values, 4)?, bind_text(values, 5)?)?;
    let profile = bind_text(values, 11)?;
    let viewer = bind_text(values, 12)?;
    let route = bind_text(values, 13)?;
    let language = bind_text(values, 14)?;
    let (snapshot, snapshot_sha256, progress) = sqlx::query_as::<_, (String, String, String)>(
        "SELECT snapshot_json, snapshot_sha256, progress_json FROM dreaming_runs WHERE id = $1 AND profile_id = $2 AND viewer_id = $3 AND json_extract(snapshot_json, '$.version') = 2",
    )
    .bind(bind_text(values, 0)?).bind(profile).bind(viewer)
    .fetch_one(&mut **transaction).await.map_err(|e| e.to_string())?;
    if digest(&snapshot) != snapshot_sha256 {
        return Err("Invalid persisted Dreaming V2 snapshot".to_string());
    }
    let parsed_snapshot = parse(&snapshot)?;
    let is_fix7 = is_fix7_snapshot(&parsed_snapshot);
    let compact = parsed_snapshot["preparation"]["resources"]["decisionPlanVersion"] == 2;
    if compact != plan.get("binding").is_some() { return Err("Dreaming V2 settlement contract mismatch".into()); }
    if compact {
        let state = parse(&progress)?;
        let last = list(&state, "attempts")?.last().ok_or("Missing analysis")?;
        if last["operation"] != "reconsideration"
            || last["outcome"]["validation"]["acceptedSha256"] != plan["planSha256"]
            || last["outcome"]["receipt"]["rawSha256"] != plan["receiptSha256"] {
            return Err("Dreaming V2 analysis receipt mismatch".into());
        }
    }
    validate_progress(&[Value::String(progress)])?;
    let mut catalog = load_catalog(transaction, profile, viewer, route, language).await?;
    if values[6].as_i64() != Some(catalog.revision) || bind_text(values, 7)? != catalog.hash()? {
        return Err("Stale Dreaming V2 catalogue".to_string());
    }
    catalog.apply(&plan)?;
    let result_hash = if is_fix7 { catalog.hash()? } else { catalog.hash_with_limit(LEGACY_CATALOG_TOKENS)? };
    if values[8].as_i64() != Some(catalog.revision) || bind_text(values, 9)? != result_hash {
        return Err("Invalid Dreaming V2 resulting catalogue".to_string());
    }
    Ok(())
}

// The receipt hash covers the provider's JSON. Only a scoped retry can carry
// a second, different digest for the ordered operations applied to memory.
fn fragment_json(raw: &str) -> Result<Value, String> {
    let mut body = raw.trim_start_matches('\u{feff}').trim();
    if let Some(fenced) = body.strip_prefix("```").and_then(|s| s.strip_suffix("```")) {
        let (lang, inner) = fenced.split_once('\n').ok_or("Invalid Dreaming fence")?;
        if !lang.trim().is_empty() && !lang.trim().eq_ignore_ascii_case("json") {
            return Err("Invalid Dreaming fence".into());
        }
        body = inner.trim();
    }
    if let Ok(value) = parse(body) { return Ok(value); }
    // Same trailing-comma compatibility as the renderer, preserving quoted strings.
    let mut clean = String::new();
    let mut quoted = false;
    let mut escaped = false;
    for (offset, ch) in body.char_indices() {
        if escaped { escaped = false; }
        else if quoted && ch == '\\' { escaped = true; }
        else if ch == '"' { quoted = !quoted; }
        else if !quoted && ch == ',' && body[offset + 1..].trim_start().starts_with(['}', ']']) { continue; }
        clean.push(ch);
    }
    parse(&clean)
}

fn resolve_fragment_aliases(decoded: &mut Value, alias_map: &Value) {
    let Some(hypotheses) = alias_map.get("hypotheses").and_then(Value::as_object) else { return; };
    let Some(ops) = decoded.get_mut("operations").and_then(Value::as_array_mut) else { return; };
    for entry in ops {
        let Some(obj) = entry.as_object_mut() else { continue; };
        let op = obj.get("op").and_then(Value::as_str);
        if matches!(op, Some("insertPromotion" | "defer")) {
            if let Some(key) = obj.get("key").and_then(Value::as_str) {
                if let Some(real) = hypotheses.get(key).and_then(Value::as_str) {
                    obj.insert("key".to_string(), Value::String(real.to_string()));
                }
            }
        }
    }
}

fn extract_local_maintenance_rust(decoded: &mut Value, base: &str, fragments: &[Value]) {
    let Some(ops) = decoded.get_mut("operations").and_then(Value::as_array_mut) else { return; };
    for entry in ops {
        let Some(obj) = entry.as_object_mut() else { continue; };
        if obj.get("op").and_then(Value::as_str) != Some("replaceMaintenance") { continue; }
        let (Some(fid), Some(raw_text)) = (
            obj.get("fragmentId").and_then(Value::as_str).map(str::to_owned),
            obj.get("text").and_then(Value::as_str).map(str::to_owned),
        ) else { continue; };
        let Some(target) = fragments.iter().find(|f| f["id"] == fid) else { continue; };
        let Ok((start, end)) = fragment_range(base, target) else { continue; };
        let prefix = &base[..start];
        let suffix = &base[end..];
        if prefix.trim().is_empty() && suffix.trim().is_empty() { continue; }
        let original = &base[start..end];
        if raw_text.len() <= original.len() || raw_text.len() < prefix.len() + suffix.len() { continue; }
        if !raw_text.starts_with(prefix) || !raw_text.ends_with(suffix) { continue; }
        let local = &raw_text[prefix.len()..raw_text.len() - suffix.len()];
        if !empty_js_text(local) {
            obj.insert("text".to_string(), Value::String(local.to_string()));
        }
    }
}

fn removal_range_for_merged_fragment(base: &str, start: usize, end: usize) -> (usize, usize) {
    let bytes = base.as_bytes();
    if end + 1 < bytes.len() && bytes[end] == b'\r' && bytes[end + 1] == b'\n' { return (start, end + 2); }
    if end < bytes.len() && bytes[end] == b'\n' { return (start, end + 1); }
    if start >= 2 && bytes[start - 2] == b'\r' && bytes[start - 1] == b'\n' { return (start - 2, end); }
    if start >= 1 && bytes[start - 1] == b'\n' { return (start - 1, end); }
    (start, end)
}

fn verify_fragment_receipts(snapshot: &Value, attempts: &[Value], stage: &str, document: &Value) -> Result<(), String> {
    let invalid = || "Invalid Dreaming fragment repair".to_string();
    let mut matching = attempts.iter().rev().filter(|a| a["operation"] == stage);
    let attempt = matching.next().ok_or_else(invalid)?;
    let validation = &attempt["outcome"]["validation"];
    let receipt = &attempt["outcome"]["receipt"];
    let alias_map = &snapshot["preparation"]["resources"]["aliasMap"];
    let guide = stage == "field_guide";
    let base = text(&snapshot["preparation"]["memory"][if guide { "fieldGuide" } else { "viewerNotes" }], "content")?;
    let fragments = list(&snapshot["preparation"]["resources"]["fragmentMaps"], stage)?;
    let is_fix7 = snapshot["preparation"]["resources"]["consolidationProtocol"] == 3;
    let mut decoded = fragment_json(text(receipt, "text")?)?;
    if !alias_map.is_null() { resolve_fragment_aliases(&mut decoded, alias_map); }
    if is_fix7 { extract_local_maintenance_rust(&mut decoded, base, fragments); }
    if digest(&canonical(&decoded)?) != text(&validation["normalization"], "canonicalSha256")? {
        return Err(invalid());
    }
    if let Some(repair) = validation.get("repair") {
        let first = matching.next().ok_or_else(invalid)?;
        let prior = &first["outcome"]["receipt"];
        if attempt["slot"] != 1 || first["slot"] != 0 || first["outcome"]["validation"]["kind"] != "rejected"
            || prior["rawSha256"] != repair["firstRawSha256"] { return Err(invalid()); }
        let mut original = fragment_json(text(prior, "text")?)?;
        if !alias_map.is_null() { resolve_fragment_aliases(&mut original, alias_map); }
        if is_fix7 { extract_local_maintenance_rust(&mut original, base, fragments); }
        let current = list(&decoded, "operations")?;
        let mut used = HashSet::new();
        let mut merged = Vec::new();
        for index in list(repair, "refs")? {
            let n = index.as_i64().ok_or_else(invalid)?;
            if !used.insert(n) { return Err(invalid()); }
            let entry = if n < 0 { list(&original, "operations")?.get((!n) as usize) } else { current.get(n as usize) };
            merged.push(entry.ok_or_else(invalid)?.clone());
        }
        if current.iter().any(|entry| !merged.contains(entry)) { return Err(invalid()); }
        decoded["operations"] = Value::Array(merged);
    }
    if decoded != *document { return Err(invalid()); }
    Ok(())
}

// Fragment ranges are UTF-16 offsets, as in the frozen TypeScript map.
fn fragment_range(base: &str, fragment: &Value) -> Result<(usize, usize), String> {
    let invalid = || "Invalid Dreaming fragment range".to_string();
    let offset = |key: &str| {
        let requested = fragment[key].as_u64().ok_or_else(invalid)?;
        let mut units = 0;
        for (byte, ch) in base.char_indices() {
            if units == requested { return Ok(byte); }
            units += ch.len_utf16() as u64;
        }
        if units == requested { Ok(base.len()) } else { Err(invalid()) }
    };
    let (start, end) = (offset("start")?, offset("end")?);
    if start >= end || digest(&base[start..end]) != text(fragment, "sha256")? { return Err(invalid()); }
    Ok((start, end))
}

fn fragment_result(snapshot: &Value, stage: &str, plan: &Value, document: &Value,
    approved: &[&Value], maintenance: &[&Value]) -> Result<Value, String> {
    let invalid = || "Invalid Dreaming fragment materialization".to_string();
    let guide = stage == "field_guide";
    let preparation = &snapshot["preparation"];
    let protocol = preparation["resources"]["consolidationProtocol"].as_u64().unwrap_or(2);
    let is_fix7 = protocol == 3;
    let memory = &preparation["memory"][if guide { "fieldGuide" } else { "viewerNotes" }];
    let base = text(memory, "content")?;
    let fragments = list(&preparation["resources"]["fragmentMaps"], stage)?;
    let mut substantive_edits = Vec::new();
    let mut auxiliary_edits = Vec::new();
    let mut keys = Vec::new();
    let mut seen = HashSet::new();
    let mut seen_edits = HashSet::new();
    let mut consumed_fragments = HashSet::new();
    let mut sources = HashSet::new();
    let mut inserted_at_root = false;
    let mut applied_maintenance = false;
    let skipped: HashSet<_> = list(plan, "deferred")?.iter().chain(list(plan, "alreadyPresent")?)
        .filter(|item| item["destination"] == stage)
        .map(|item| (item["kind"].as_str(), item["key"].as_str())).collect();
    let expected_doc_version = if is_fix7 { 3 } else { 2 };
    if document["version"] != expected_doc_version || plan["capacity"] != memory["capacityTokens"] { return Err(invalid()); }
    let mut pending_inserts: Vec<(usize, &str, &Value, &Value)> = Vec::new();
    let mut removal_ranges: Vec<(usize, usize)> = Vec::new();
    for (order, op) in list(document, "operations")?.iter().enumerate() {
        let action = text(op, "op")?;
        match action {
            "insertPromotion" | "defer" => {
                let key = text(op, "key")?;
                let (plan_idx, decision) = approved.iter().enumerate().find(|(_, d)| d["key"] == key).ok_or_else(invalid)?;
                if !seen.insert(key) { return Err(invalid()); }
                if skipped.contains(&(Some("promotion"), Some(key))) { continue; }
                if action != "insertPromotion" { return Err(invalid()); }
                if is_fix7 {
                    pending_inserts.push((plan_idx, key, op, decision));
                } else {
                    let offset = if op["after"].is_null() && fragments.is_empty() { 0 } else {
                        let target = fragments.iter().find(|f| f["id"] == op["after"]).ok_or_else(invalid)?;
                        fragment_range(base, target)?.1
                    };
                    let mut value = text(&decision["promotion"], "text")?.to_owned();
                    if (base.is_empty() && inserted_at_root) || (!base.is_empty() && !base[..offset].ends_with(['\n','\r'])) {
                        value.insert(0, '\n');
                    }
                    if offset < base.len() && !base[offset..].starts_with(['\n','\r']) { value.push('\n'); }
                    inserted_at_root = true;
                    substantive_edits.push((offset, offset, order, value));
                    keys.push(json!(key));
                    for evidence in list(&decision["candidate"], "evidence")? {
                        let frozen = list(snapshot, "sources")?.iter().find(|s| s["eventId"] == evidence["eventId"]).ok_or_else(invalid)?;
                        sources.insert(text(frozen, "sessionId")?);
                    }
                }
            }
            "replaceMaintenance" | "deferMaintenance" => {
                let id = text(op, "id")?;
                let prefix = if guide { "M-FG-" } else { "M-VN-" };
                let index = id.strip_prefix(prefix).and_then(|n| n.parse::<usize>().ok()).and_then(|n| n.checked_sub(1)).ok_or_else(invalid)?;
                let item = maintenance.get(index).ok_or_else(invalid)?;
                if !seen_edits.insert(index) { return Err(invalid()); }
                if skipped.contains(&(Some("maintenance"), Some(id))) { continue; }
                if action != "replaceMaintenance" || item["fragmentId"] != op["fragmentId"] { return Err(invalid()); }
                let fid = text(op, "fragmentId")?;
                if is_fix7 && !consumed_fragments.insert(fid) { return Err(invalid()); }
                let target = fragments.iter().find(|f| f["id"] == op["fragmentId"]).ok_or_else(invalid)?;
                let (start, end) = fragment_range(base, target)?;
                if !bounded(op, "text", 1200) || (base[..start].trim().is_empty() && base[end..].trim().is_empty())
                    || (target["kind"] != "heading" && fragments.iter().filter(|f| f["kind"] != "heading").count() == 1) {
                    return Err(invalid());
                }
                substantive_edits.push((start, end, if is_fix7 { 0 } else { order }, text(op, "text")?.to_owned()));
                applied_maintenance = true;
                for source in list(item, "sourceIds")? { sources.insert(source.as_str().ok_or_else(invalid)?); }
            }
            "condenseFragment" if is_fix7 => {
                let fid = text(op, "fragmentId")?;
                if !consumed_fragments.insert(fid) { return Err(invalid()); }
                let target = fragments.iter().find(|f| f["id"] == fid).ok_or_else(invalid)?;
                let (start, end) = fragment_range(base, target)?;
                let replacement = text(op, "text")?;
                if !bounded(op, "text", 1200) || replacement.encode_utf16().count() >= base[start..end].encode_utf16().count() {
                    return Err(invalid());
                }
                auxiliary_edits.push((start, end, 0usize, replacement.to_owned()));
            }
            "mergeFragments" if is_fix7 => {
                let target_id = text(op, "targetFragmentId")?;
                if !consumed_fragments.insert(target_id) { return Err(invalid()); }
                let target = fragments.iter().find(|f| f["id"] == target_id).ok_or_else(invalid)?;
                let (t_start, t_end) = fragment_range(base, target)?;
                let remove_ids = list(op, "removeFragmentIds")?;
                if remove_ids.is_empty() { return Err(invalid()); }
                let mut combined_utf16 = base[t_start..t_end].encode_utf16().count();
                let mut removals = Vec::new();
                for raw_id in remove_ids {
                    let rid = raw_id.as_str().ok_or_else(invalid)?;
                    if !consumed_fragments.insert(rid) { return Err(invalid()); }
                    let removed = fragments.iter().find(|f| f["id"] == rid).ok_or_else(invalid)?;
                    let (r_start, r_end) = fragment_range(base, removed)?;
                    combined_utf16 += base[r_start..r_end].encode_utf16().count();
                    let (del_start, del_end) = removal_range_for_merged_fragment(base, r_start, r_end);
                    removals.push((del_start, del_end));
                }
                let replacement = text(op, "text")?;
                if !bounded(op, "text", 1200) || replacement.encode_utf16().count() >= combined_utf16 {
                    return Err(invalid());
                }
                auxiliary_edits.push((t_start, t_end, 0usize, replacement.to_owned()));
                removal_ranges.extend(removals);
            }
            _ => return Err(invalid()),
        }
    }
    if !removal_ranges.is_empty() {
        removal_ranges.sort_unstable();
        let mut coalesced: Vec<(usize, usize)> = Vec::with_capacity(removal_ranges.len());
        for (start, end) in removal_ranges {
            if let Some(last) = coalesced.last_mut() {
                if start <= last.1 {
                    last.1 = last.1.max(end);
                    continue;
                }
            }
            coalesced.push((start, end));
        }
        for (start, end) in coalesced {
            auxiliary_edits.push((start, end, 0usize, String::new()));
        }
    }
    if is_fix7 {
        pending_inserts.sort_by_key(|(plan_idx, _, _, _)| *plan_idx);
        for (plan_idx, key, op, decision) in pending_inserts {
            let offset = if op["after"].is_null() && fragments.is_empty() { 0 } else {
                let target = fragments.iter().find(|f| f["id"] == op["after"]).ok_or_else(invalid)?;
                fragment_range(base, target)?.1
            };
            let mut value = text(&decision["promotion"], "text")?.to_owned();
            if (base.is_empty() && inserted_at_root) || (!base.is_empty() && !base[..offset].ends_with(['\n','\r'])) {
                value.insert(0, '\n');
            }
            if offset < base.len() && !base[offset..].starts_with(['\n','\r']) { value.push('\n'); }
            inserted_at_root = true;
            substantive_edits.push((offset, offset, plan_idx + 1, value));
            keys.push(json!(key));
            for evidence in list(&decision["candidate"], "evidence")? {
                let frozen = list(snapshot, "sources")?.iter().find(|s| s["eventId"] == evidence["eventId"]).ok_or_else(invalid)?;
                sources.insert(text(frozen, "sessionId")?);
            }
        }
    }
    if seen.len() != approved.len() || seen_edits.len() != maintenance.len()
        || sources.len() != list(plan, "sourceIds")?.len()
        || list(plan, "sourceIds")?.iter().any(|id| id.as_str().is_none_or(|s| !sources.contains(s))) {
        return Err(invalid());
    }
    let has_substantive = !keys.is_empty() || applied_maintenance;
    let mut edits = if has_substantive {
        let mut all = substantive_edits;
        all.extend(auxiliary_edits);
        all
    } else {
        Vec::new()
    };
    edits.sort_by_key(|e| std::cmp::Reverse((e.0, e.1, e.2)));
    let mut content = base.to_owned();
    let mut boundary = base.len();
    for (start, end, _, value) in edits {
        if end > boundary { return Err(invalid()); }
        content.replace_range(start..end, &value);
        boundary = start;
    }
    let limit = memory["capacityTokens"].as_u64().ok_or_else(invalid)?;
    if plan["content"] != content || digest(&content) != text(plan, "contentSha256")?
        || (content != base && (content.len() as u64 > limit * 5 || content.encode_utf16().count() as u64 * 23 > limit * 70)) {
        return Err(invalid());
    }
    let mut result = json!({"decision":"UPDATE", "promotedKeys":keys, "changeSummary":plan["changeSummary"], "sourceIds":plan["sourceIds"]});
    result[if guide { "fieldGuide" } else { "notes" }] = json!(content);
    Ok(result)
}

pub(crate) async fn validate_document(transaction: &mut Transaction<'_, Sqlite>, values: &[Value]) -> Result<(), String> {
    let invalid = || "Invalid Dreaming V2 document settlement".to_string();
    let run_id = bind_text(values, 0)?;
    let stage = bind_text(values, 1)?;
    let plan = parse(bind_text(values, 2)?)?;
    let profile = bind_text(values, 5)?;
    let viewer = bind_text(values, 6)?;
    let (snapshot, snapshot_hash, progress, guide_plan) = sqlx::query_as::<_, (String, String, String, Option<String>)>(
        "SELECT b.snapshot_json, b.snapshot_sha256, b.progress_json, b.guide_plan FROM dreaming_v2_document_state b WHERE b.run_id = $1 AND b.profile_id = $2 AND b.viewer_id = $3",
    )
    .bind(run_id).bind(profile).bind(viewer)
    .fetch_one(&mut **transaction).await.map_err(|error| error.to_string())?;
    if digest(&snapshot) != snapshot_hash || !matches!(stage, "field_guide" | "viewer_notes") || plan["v2"] != 1 || plan["stage"] != stage {
        return Err(invalid());
    }
    let snapshot = parse(&snapshot)?;
    let route = text(&snapshot, "modelRoute")?;
    let language = text(&snapshot, "language")?;
    let progress = parse(&progress)?;
    let attempts = list(&progress, "attempts")?;
    let final_analysis = attempts.iter().find(|attempt| attempt["operation"] == "reconsideration"
        && attempt["outcome"]["validation"]["kind"] == "accepted").ok_or_else(invalid)?;
    let analysis_text = text(&plan, "analysisCanonical")?;
    let analysis = parse(analysis_text)?;
    let fragments = matches!(snapshot["preparation"]["resources"]["consolidationProtocol"].as_u64(), Some(2 | 3));
    if fragments {
        let (payload, hash) = sqlx::query_as::<_, (String, String)>(
            "SELECT payload, payload_sha256 FROM dreaming_hypothesis_settlements WHERE run_id = $1")
            .bind(run_id).fetch_one(&mut **transaction).await.map_err(|e| e.to_string())?;
        let settled = checked_plan(&payload, &hash)?;
        if digest(analysis_text) != text(&settled["binding"], "decisionPlanSha256")?
            || settled["planSha256"] != final_analysis["outcome"]["validation"]["acceptedSha256"]
            || settled["receiptSha256"] != final_analysis["outcome"]["receipt"]["rawSha256"] { return Err(invalid()); }
    } else if digest(analysis_text) != text(&final_analysis["outcome"]["validation"]["normalization"], "canonicalSha256")? {
        return Err(invalid());
    }

    let guide_plan = guide_plan.as_deref().map(parse).transpose()?.unwrap_or(Value::Null);
    let guide_keys = guide_plan["result"]["promotedKeys"].as_array();
    let approved: Vec<&Value> = list(&analysis, "decisions")?.iter().filter(|decision| {
        let promotion = &decision["promotion"];
        decision["action"] == "PROMOTE" && promotion["destination"] == stage
            && promotion["requiresGuideKeys"].as_array().is_some_and(|dependencies| {
                dependencies.iter().all(|key| guide_keys.is_some_and(|keys| keys.contains(key)))
            })
    }).collect();
    let maintenance: Vec<&Value> = list(&analysis, "maintenance")?.iter()
        .filter(|item| item["destination"] == stage).collect();
    let mode = text(&plan, "mode")?;
    let promotions = list(&plan, "promotions")?;
    let journal = &plan["journal"];
    if mode != "apply" {
        if !matches!(mode, "skip" | "preserve_exhausted" | "conflict")
            || (mode == "skip" && (!approved.is_empty() || !maintenance.is_empty()))
            || !promotions.is_empty() || !journal.is_null() || !plan["content"].is_null() {
            return Err(invalid());
        }
        return Ok(());
    }

    let document_string = text(&plan, "canonicalDocument")?;
    let document = parse(document_string)?;
    let attempt = attempts.iter().rev().find(|attempt| attempt["operation"] == stage).ok_or_else(invalid)?;
    let outcome = &attempt["outcome"];
    let receipt = &outcome["receipt"];
    let validation = &outcome["validation"];
    let field = if stage == "field_guide" { "fieldGuide" } else { "notes" };
    if canonical(&document)? != document_string || digest(document_string) != text(&plan, "acceptedSha256")?
        || validation["acceptedSha256"] != plan["acceptedSha256"] || (!fragments && validation["normalization"]["canonicalSha256"] != plan["acceptedSha256"])
        || receipt["rawSha256"] != plan["responseSha256"] || attempt["contractSha256"] != plan["contractSha256"]
        || (!fragments && (document["changeSummary"] != plan["changeSummary"] || document["sourceIds"] != plan["sourceIds"])) {
        return Err(invalid());
    }

    let document = if fragments {
        verify_fragment_receipts(&snapshot, attempts, stage, &document)?;
        let result = fragment_result(&snapshot, stage, &plan, &document, &approved, &maintenance)?;
        if result["promotedKeys"] == json!([]) && promotions.is_empty() && journal.is_null()
            && plan["contentSha256"] == snapshot["preparation"]["memory"][if stage == "field_guide" { "fieldGuide" } else { "viewerNotes" }]["sha256"] {
            return Ok(());
        }
        result
    } else { document };
    let keys = list(&document, "promotedKeys")?;
    if document["decision"] == "NO_CHANGE" {
        if !document[field].is_null() || !keys.is_empty() || !promotions.is_empty() || !journal.is_null() || !plan["content"].is_null() {
            return Err(invalid());
        }
        return Ok(());
    }
    let content = text(&document, field)?;
    if document["decision"] != "UPDATE" || content != text(&plan, "content")?
        || digest(content) != text(&plan, "contentSha256")? || empty_js_text(content) {
        return Err(invalid());
    }
    let source_ids = list(&plan, "sourceIds")?;
    let sources = list(&snapshot, "sources")?;
    let mut citations = HashSet::new();
    if source_ids.is_empty() || !source_ids.iter().all(|source| {
        source.as_str().is_some_and(|id| citations.insert(id))
            && (maintenance.iter().any(|item| item["sourceIds"].as_array().is_some_and(|ids| ids.contains(source)))
                || approved.iter().any(|item| item["candidate"]["evidence"].as_array().is_some_and(|evidence| {
                    evidence.iter().any(|entry| sources.iter().any(|frozen| frozen["eventId"] == entry["eventId"] && &frozen["sessionId"] == source))
                })))
    }) {
        return Err(invalid());
    }

    let base = if stage == "field_guide" { "expectedGuideHash" } else { "expectedNotesHash" };
    let unchanged = plan["contentSha256"] == plan[base];
    let mut declared = HashSet::new();
    for key in keys {
        let id = key.as_str().ok_or_else(invalid)?;
        let decision = approved.iter().find(|decision| decision["key"] == *key).ok_or_else(invalid)?;
        if !declared.insert(id) || !content.contains(text(&decision["promotion"], "text")?) {
            return Err(invalid());
        }
    }
    if (keys.is_empty() && maintenance.is_empty()) || (!unchanged && keys.len() != promotions.len()) {
        return Err(invalid());
    }
    if keys.is_empty() || unchanged {
        if !promotions.is_empty() || !journal.is_null() {
            return Err(invalid());
        }
        return Ok(());
    }

    let mut catalog = load_catalog(transaction, profile, viewer, route, language).await?;
    let delta = checked_plan(text(journal, "payload")?, text(journal, "sha256")?)?;
    let revisions = list(&delta, "revisions")?;
    if journal["runId"] != run_id || journal["stage"] != stage || delta["receiptSha256"] != receipt["rawSha256"]
        || journal["baseRevision"] != catalog.revision || text(journal, "baseSha256")? != catalog.hash()?
        || promotions.len() != revisions.len() {
        return Err(invalid());
    }
    for ((promotion, revision), key) in promotions.iter().zip(revisions).zip(keys) {
        let decision = approved.iter().find(|decision| decision["key"] == *key).ok_or_else(invalid)?;
        let candidate_key = key.as_str().ok_or_else(invalid)?;
        let expected_id = if !list(&snapshot["hypotheses"], "active")?.iter().any(|item| item["id"] == candidate_key) {
            format!("hyp-{}", digest(&canonical(&json!([run_id, candidate_key]))?))
        } else {
            candidate_key.to_owned()
        };
        if promotion["key"] != *key || promotion["hypothesisId"] != expected_id || revision["id"] != expected_id
            || promotion["text"] != decision["promotion"]["text"]
            || promotion["requiresGuideKeys"] != decision["promotion"]["requiresGuideKeys"] {
            return Err(invalid());
        }
    }
    apply_promotions(&mut catalog, &delta)?;
    if journal["resultRevision"] != catalog.revision || text(journal, "resultSha256")? != catalog.hash()? {
        return Err(invalid());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{canonical, checked_plan, digest, invalid_normalization, parse, validate_progress, Catalog};
    use serde_json::json;

    #[test]
    fn canonical_storage_bytes_sort_index_keys_by_utf16() {
        let raw = r#"{"2":"ż","10":"quote\"","\ud800\udc00":"ok","\ue000":-0}"#;
        let expected = include_str!("../../tests/fixtures/dreaming-v2-canonical.json").trim_end();
        assert_eq!(canonical(&parse(raw).unwrap()).unwrap(), expected);
        assert!(parse(r#""\ud800""#).is_err());
        assert_ne!(canonical(&parse(r#"{"10":1,"10":2}"#).unwrap()).unwrap(), r#"{"10":1,"10":2}"#);
    }

    #[test]
    fn loop_diagnostic_excludes_raw_stream() {
        let attempt = json!({"slot": 0, "outcome": {"kind":"failed", "reason":"provider_failure"}});
        let mut d = json!({"version":1,"source":"stream_repetition_detected","elapsedMs":0,"requestId":null,
            "providerOutcome":"dispatch_unknown","renewal":"ok","retry":"eligible","rule":"repeated-tail-block","characters":240});
        assert!(super::valid_dispatch_diagnostic(&attempt, &d));
        d["raw"] = json!("synthetic");
        assert!(!super::valid_dispatch_diagnostic(&attempt, &d));
    }

    #[test]
    fn raw_receipt_hash_is_verified_before_progress_write() {
        let hash = digest("raw Ż\n");
        let text = json!({"attempts": [{
            "contractSha256": hash,
            "outcome": {"kind": "response_received", "receipt": {
                "text": "raw Ż\n", "contractSha256": hash, "rawSha256": hash
            }}
        }]});
        assert!(validate_progress(&[json!(text.to_string())]).is_ok());
        let mut tampered = text;
        tampered["attempts"][0]["outcome"]["receipt"]["text"] = json!("raw Ż\n");
        assert!(validate_progress(&[json!(tampered.to_string())]).is_err());
    }

    #[test]
    fn normalization_checkpoint_binds_receipt_and_ordered_operations() {
        let receipt = json!({ "rawSha256": digest("raw") });
        let mut checkpoint = json!({
            "version": 1,
            "operations": ["bom", "fence", "trailing_commas", "document_alias"],
            "rawSha256": digest("raw"),
            "canonicalSha256": digest("canonical"),
        });
        assert!(!invalid_normalization(&checkpoint, &receipt));
        checkpoint["operations"] = json!(["fence", "source_alias"]);
        assert!(!invalid_normalization(&checkpoint, &receipt));
        checkpoint["operations"] = json!(["source_alias", "evidence_merge"]);
        assert!(!invalid_normalization(&checkpoint, &receipt));
        checkpoint["operations"] = json!(["evidence_merge", "source_alias"]);
        assert!(invalid_normalization(&checkpoint, &receipt));
        checkpoint["operations"] = json!(["source_alias", "source_alias"]);
        assert!(invalid_normalization(&checkpoint, &receipt));
        checkpoint["operations"] = json!(["fence", "bom"]);
        assert!(invalid_normalization(&checkpoint, &receipt));
        checkpoint["operations"] = json!(["bom", "fence"]);
        checkpoint["rawSha256"] = json!(digest("different"));
        assert!(invalid_normalization(&checkpoint, &receipt));
    }

    #[test]
    fn catalog_retains_order_and_rejects_reuse_of_archived_hypotheses() {
        let mut catalog = Catalog::default();
        let initial = json!({"id":"h","revision":1,"title":"Title","statement":"Statement",
            "scopeOfClaim":"Scope","nextCheck":"Check","reason":"Reason","lifecycle":"open","assessment":"new"});
        let first = json!({"revisions":[initial], "evidence":[]});
        catalog.apply(&first).unwrap();
        assert_eq!(catalog.revision, 1);
        let mut archived = first.clone();
        archived["revisions"][0]["revision"] = json!(2);
        archived["revisions"][0]["lifecycle"] = json!("archived");
        catalog.apply(&archived).unwrap();
        assert!(catalog.active.is_empty());
        assert_eq!(catalog.terminal[0]["id"], "h");
        assert!(catalog.apply(&first).is_err());
    }

    #[tokio::test]
    async fn document_settlement_binds_approved_plan_receipt_and_source() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE dreaming_v2_document_state (run_id TEXT, profile_id TEXT, viewer_id TEXT,
               snapshot_json TEXT, snapshot_sha256 TEXT, progress_json TEXT, guide_plan TEXT);",
        ).execute(&pool).await.unwrap();
        let snapshot = r#"{"modelRoute":"route","language":"pl","sources":[{"eventId":"e","sessionId":"s"}]}"#;
        let analysis = canonical(&json!({"decisions": [], "maintenance": [
            {"destination":"field_guide", "priorText":"old", "intent":"revise", "sourceIds":["s"]}
        ]})).unwrap();
        let document = json!({"decision":"UPDATE", "fieldGuide":"complete guide 🧪", "changeSummary":"revised",
            "sourceIds":["s"], "promotedKeys":[]});
        let canonical_document = canonical(&document).unwrap();
        let accepted = digest(&canonical_document);
        let receipt = digest("receipt");
        let contract = digest("request");
        let progress = json!({"attempts": [
            {"operation":"reconsideration","outcome":{"validation":{"kind":"accepted","normalization":{"canonicalSha256":digest(&analysis)}}}},
            {"operation":"field_guide","contractSha256":contract,"outcome":{"validation":{
                "kind":"accepted","acceptedSha256":accepted,"normalization":{"canonicalSha256":accepted}},
                "receipt":{"rawSha256":receipt}}}
        ]});
        sqlx::query("INSERT INTO dreaming_v2_document_state VALUES ('run','p','v',$1,$2,$3,NULL)")
            .bind(snapshot).bind(digest(snapshot)).bind(progress.to_string()).execute(&pool).await.unwrap();
        let plan = json!({"stage":"field_guide", "v2":1, "mode":"apply", "promotions":[], "journal":null, "analysisCanonical":analysis,
            "canonicalDocument":canonical_document, "acceptedSha256":accepted, "responseSha256":receipt, "contractSha256":contract,
            "content":document["fieldGuide"], "contentSha256":digest(document["fieldGuide"].as_str().unwrap()),
            "changeSummary":document["changeSummary"], "sourceIds":document["sourceIds"]});
        let validate = |plan: serde_json::Value| vec![json!("run"), json!("field_guide"), json!(plan.to_string()),
            json!("doc"), json!("t"), json!("p"), json!("v")];
        let mut transaction = pool.begin().await.unwrap();
        assert!(super::validate_document(&mut transaction, &validate(plan.clone())).await.is_ok());
        let mut tampered = plan.clone();
        tampered["content"] = json!("foreign document");
        tampered["contentSha256"] = json!(digest("foreign document"));
        assert!(super::validate_document(&mut transaction, &validate(tampered)).await.is_err());
        let mut refused = plan;
        refused["mode"] = json!("skip");
        refused["content"] = serde_json::Value::Null;
        assert!(super::validate_document(&mut transaction, &validate(refused)).await.is_err());
    }

    #[test]
    fn only_a_document_journal_can_promote_the_exact_open_revision() {
        let mut catalog = Catalog::default();
        let initial = json!({"id":"h","revision":1,"title":"Title","statement":"Statement",
            "scopeOfClaim":"Scope","nextCheck":"Check","reason":"Reason","lifecycle":"open","assessment":"new"});
        catalog.apply(&json!({"revisions":[initial], "evidence":[]})).unwrap();
        let mut terminal = initial;
        terminal["lifecycle"] = json!("promoted");
        terminal["revision"] = json!(2);
        let journal = json!({"revisions":[terminal], "evidence":[]});
        assert!(catalog.apply(&journal).is_err());
        super::apply_promotions(&mut catalog, &journal).unwrap();
        assert_eq!(catalog.revision, 2);
        assert!(catalog.active.is_empty());
        assert_eq!(catalog.terminal[0]["lifecycle"], "promoted");
        assert!(super::apply_promotions(&mut catalog, &journal).is_err());
    }

    #[tokio::test]
    async fn rejects_forged_catalog_result_and_corrupt_persisted_history() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE dreaming_runs (id TEXT, profile_id TEXT, viewer_id TEXT, snapshot_json TEXT, snapshot_sha256 TEXT, progress_json TEXT);
             CREATE TABLE dreaming_v2_incomplete_history (profile_id TEXT, viewer_id TEXT, model_route TEXT, language TEXT);
             CREATE TABLE dreaming_hypothesis_history (sequence INTEGER, profile_id TEXT, viewer_id TEXT, model_route TEXT, language TEXT,
               payload TEXT, payload_sha256 TEXT, base_revision INTEGER, base_sha256 TEXT, result_revision INTEGER, result_sha256 TEXT);",
        ).execute(&pool).await.unwrap();
        let snapshot = r#"{"version":2}"#;
        sqlx::query("INSERT INTO dreaming_runs VALUES ('run','p','v',$1,$2,$3)")
            .bind(snapshot)
            .bind(digest(snapshot))
            .bind(r#"{"attempts":[]}"#)
            .execute(&pool)
            .await
            .unwrap();
        let delta = json!({"evidence": [], "revisions": []});
        let payload = canonical(&json!({
            "evidence": [], "revisions": [],
            "receiptSha256": digest("raw"),
            "planSha256": digest(&canonical(&delta).unwrap()),
        })).unwrap();
        let base = Catalog::default().hash().unwrap();
        let mut args = vec![json!("run"), json!(1), json!("owner"), json!(1), json!(payload), json!(digest(&payload)),
            json!(0), json!(base), json!(0), json!(base), json!("t"), json!("p"), json!("v"), json!("route"), json!("pl")];
        let mut transaction = pool.begin().await.unwrap();
        super::validate_settlement(&mut transaction, &args).await.unwrap();
        args[9] = json!(digest("forged result"));
        assert!(super::validate_settlement(&mut transaction, &args).await.is_err());
        args[9] = json!(base);
        sqlx::query("INSERT INTO dreaming_hypothesis_history VALUES (1,'p','v','route','pl',$1,'corrupted',0,$2,0,$2)")
            .bind(payload).bind(base).execute(&mut *transaction).await.unwrap();
        assert!(super::validate_settlement(&mut transaction, &args).await.is_err());
    }

    #[tokio::test]
    async fn restore_rejects_lost_no_change_history_with_real_checkpoint_schema() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE dreaming_runs (id TEXT PRIMARY KEY, profile_id TEXT, viewer_id TEXT, snapshot_json TEXT, progress_json TEXT);
             CREATE TABLE dreaming_hypothesis_settlements (
               sequence INTEGER PRIMARY KEY, run_id TEXT, payload TEXT, payload_sha256 TEXT,
               base_revision INTEGER, base_sha256 TEXT, result_revision INTEGER, result_sha256 TEXT
             );
             CREATE VIEW dreaming_hypothesis_history AS
               SELECT h.*, r.profile_id, r.viewer_id, 'route' AS model_route, 'pl' AS language
               FROM dreaming_hypothesis_settlements h JOIN dreaming_runs r ON r.id = h.run_id;",
        ).execute(&pool).await.unwrap();
        sqlx::raw_sql(include_str!("../migrations/046_dreaming_v2_history_checks.sql"))
            .execute(&pool).await.unwrap();
        let base = Catalog::default().hash().unwrap();
        let snapshot = json!({"version":2, "modelRoute":"route", "language":"pl",
            "hypotheses":{"revision":0, "sha256":base}});
        sqlx::query("INSERT INTO dreaming_runs VALUES ('run','p','v',$1,'{}')")
            .bind(snapshot.to_string()).execute(&pool).await.unwrap();
        let delta = json!({"evidence": [], "revisions": []});
        let payload = canonical(&json!({
            "evidence": [], "revisions": [],
            "receiptSha256": digest("raw"),
            "planSha256": digest(&canonical(&delta).unwrap()),
        })).unwrap();
        sqlx::query("INSERT INTO dreaming_hypothesis_settlements VALUES (1,'run',$1,$2,0,$3,0,$3)")
            .bind(&payload).bind(digest(&payload)).bind(&base).execute(&pool).await.unwrap();
        let mut transaction = pool.begin().await.unwrap();
        super::validate_restore_history(&mut transaction).await.unwrap();
        sqlx::raw_sql("DROP TRIGGER dreaming_v2_settlement_delete_guard; DELETE FROM dreaming_hypothesis_settlements;")
            .execute(&mut *transaction).await.unwrap();
        let error = super::validate_restore_history(&mut transaction).await.unwrap_err();
        assert_eq!(error, "Incomplete Dreaming V2 hypothesis history");
    }

    #[test]
    fn replay_fragment_repair_preserves_receipt_and_detects_reordered_sources() {
        let first = json!({"operations":[{"op":"insertPromotion","key":"a","after":null},{"op":"bogus"}]});
        let second = json!({"version":2,"summary":"naprawa","operations":[{"op":"insertPromotion","key":"b","after":null}]});
        let mut plan = second.clone();
        plan["operations"] = json!([first["operations"][0],second["operations"][0]]);
        let snapshot = json!({"preparation":{
            "memory":{"fieldGuide":{"content":""},"viewerNotes":{"content":""}},
            "resources":{"consolidationProtocol":2,"fragmentMaps":{"field_guide":[],"viewer_notes":[]}}
        }});
        for stage in ["field_guide", "viewer_notes"] {
            let hash = digest(&first.to_string());
            let mut attempts = vec![
                json!({"operation":stage,"slot":0,"outcome":{"receipt":{"text":first.to_string(),"rawSha256":hash},"validation":{"kind":"rejected"}}}),
                json!({"operation":stage,"slot":1,"outcome":{"receipt":{"text":format!("```json\n{}\n```",second)},"validation":{
                    "normalization":{"canonicalSha256":digest(&canonical(&second).unwrap())},
                    "repair":{"firstRawSha256":hash,"refs":[-1,0]}}}}),
            ];
            assert!(super::verify_fragment_receipts(&snapshot, &attempts, stage, &plan).is_ok());
            attempts[1]["outcome"]["validation"]["repair"]["refs"] = json!([0,-1]);
            assert!(super::verify_fragment_receipts(&snapshot, &attempts, stage, &plan).is_err());
        }
    }

    #[test]
    fn compact_settlement_authenticates_the_resolved_decision_plan() {
        let mut signed = json!({"evidence":[],"revisions":[],"binding":{
            "planVersion":2,"validatorVersion":2,"analysisCanonicalSha256":digest("analysis"),
            "decisionPlanSha256":digest("decisions")}});
        let hash = digest(&canonical(&signed).unwrap());
        signed["receiptSha256"] = json!(digest("response"));
        signed["planSha256"] = json!(hash);
        let payload = canonical(&signed).unwrap();
        assert!(checked_plan(&payload,&digest(&payload)).is_ok());
        signed["binding"]["decisionPlanSha256"] = json!(digest("changed"));
        let changed = canonical(&signed).unwrap();
        assert!(checked_plan(&changed,&digest(&changed)).is_err());
    }

    #[test]
    fn materialization_replays_utf16_ranges_and_protects_unrelated_text() {
        let base = "## 🧭\n\nOld\n\nKeep.";
        let snapshot = json!({"preparation":{
            "memory":{"fieldGuide":{"content":base,"capacityTokens":2048}},
            "resources":{"fragmentMaps":{"field_guide":[
                {"id":"FG-001","kind":"heading"},
                {"id":"FG-002","kind":"paragraph","start":7,"end":10,"sha256":digest("Old")},
                {"id":"FG-003","kind":"paragraph"}
            ]}}
        }});
        let maintenance = json!({"fragmentId":"FG-002","sourceIds":["s"]});
        let document = json!({"version":2,"operations":[
            {"op":"replaceMaintenance","id":"M-FG-1","fragmentId":"FG-002","text":"New"}
        ]});
        let content = "## 🧭\n\nNew\n\nKeep.";
        let mut plan = json!({"capacity":2048,"sourceIds":["s"],"changeSummary":"Edit","deferred":[],
            "alreadyPresent":[],"content":content,"contentSha256":digest(content)});
        let replay = |p: &serde_json::Value| super::fragment_result(&snapshot,"field_guide",p,&document,&[],&[&maintenance]);
        assert!(replay(&plan).is_ok());
        plan["content"] = json!("Test");
        plan["contentSha256"] = json!(digest("Test"));
        assert!(replay(&plan).is_err());
    }

    #[test]
    fn invalid_plan_hash_never_authorizes_a_settlement() {
        let payload = r#"{"evidence":[],"planSha256":"wrong","receiptSha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","revisions":[]}"#;
        assert!(checked_plan(payload, &digest(payload)).is_err());
    }

    #[test]
    fn fix7_condense_and_merge_materialization_matches_contract() {
        let base = "• First long bullet point text.\n• Second long bullet point text.\n• Third bullet.";
        let f1 = "• First long bullet point text.";
        let f2 = "• Second long bullet point text.";
        let f3 = "• Third bullet.";
        let f1_end = f1.encode_utf16().count();
        let f2_start = f1_end + 1;
        let f2_end = f2_start + f2.encode_utf16().count();
        let f3_start = f2_end + 1;
        let f3_end = f3_start + f3.encode_utf16().count();
        let snapshot = json!({"preparation":{
            "memory":{"viewerNotes":{"content":base,"capacityTokens":512}},
            "resources":{"consolidationProtocol":3,"fragmentMaps":{"viewer_notes":[
                {"id":"VN-001","kind":"list_item","start":0,"end":f1_end,"sha256":digest(f1)},
                {"id":"VN-002","kind":"list_item","start":f2_start,"end":f2_end,"sha256":digest(f2)},
                {"id":"VN-003","kind":"list_item","start":f3_start,"end":f3_end,"sha256":digest(f3)}
            ]}}
        }});
        let maintenance = json!({"fragmentId":"VN-003","sourceIds":["s1"]});
        let document = json!({"version":3,"operations":[
            {"op":"replaceMaintenance","id":"M-VN-1","fragmentId":"VN-003","text":"• Third updated."},
            {"op":"mergeFragments","targetFragmentId":"VN-001","removeFragmentIds":["VN-002"],"text":"• Merged 1+2."}
        ]});
        let content = "• Merged 1+2.\n• Third updated.";
        let plan = json!({"capacity":512,"content":content,"contentSha256":digest(content),
            "changeSummary":"ok","sourceIds":["s1"],"deferred":[],"alreadyPresent":[]});
        assert!(super::fragment_result(&snapshot, "viewer_notes", &plan, &document, &[], &[&maintenance]).is_ok());
    }

    #[test]
    fn fix7_adjacent_trailing_merge_coalesces_removal_ranges() {
        let bullets: Vec<String> = (1..=9)
            .map(|i| format!("• Bullet {i}: repeated sensory observation details."))
            .collect();
        let base = bullets.join("\n");
        let mut frags = Vec::new();
        let mut offset = 0usize;
        for (idx, b) in bullets.iter().enumerate() {
            let len = b.encode_utf16().count();
            frags.push(json!({
                "id": format!("VN-{:03}", idx + 1),
                "kind": "list_item",
                "start": offset,
                "end": offset + len,
                "sha256": digest(b),
            }));
            offset += len + 1;
        }
        let promo_text = "• Bullet 10: newly promoted insight.";
        let snapshot = json!({
            "sources": [{"sessionId": "s1", "eventId": "e1"}],
            "preparation": {
                "memory": {"viewerNotes": {"content": base, "capacityTokens": 512}},
                "resources": {"consolidationProtocol": 3, "fragmentMaps": {"viewer_notes": frags}}
            }
        });
        let approved = json!({
            "key": "new-1",
            "action": "PROMOTE",
            "promotion": {"destination": "viewer_notes", "text": promo_text, "requiresGuideKeys": []},
            "candidate": {"evidence": [{"eventId": "e1", "stance": "support", "reason": "ok"}]}
        });
        let document = json!({
            "version": 3,
            "operations": [
                {"op": "mergeFragments", "targetFragmentId": "VN-007", "removeFragmentIds": ["VN-008", "VN-009"], "text": "• Bullets 7-9 merged."},
                {"op": "insertPromotion", "key": "new-1", "after": "VN-007"}
            ]
        });
        let expected_lines: Vec<String> = (1..=6)
            .map(|i| format!("• Bullet {i}: repeated sensory observation details."))
            .chain(std::iter::once("• Bullets 7-9 merged.".to_string()))
            .chain(std::iter::once(promo_text.to_string()))
            .collect();
        let expected = format!("{}\n", expected_lines.join("\n"));
        let plan = json!({
            "capacity": 512,
            "content": expected,
            "contentSha256": digest(&expected),
            "changeSummary": "ok",
            "sourceIds": ["s1"],
            "deferred": [],
            "alreadyPresent": []
        });
        let result = super::fragment_result(&snapshot, "viewer_notes", &plan, &document, &[&approved], &[]);
        assert!(result.is_ok(), "Expected adjacent trailing merge to succeed, got: {result:?}");
    }

    #[tokio::test]
    async fn fix7_durable_24_hypothesis_catalog_persists_reopens_and_prepares_next_run() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE dreaming_runs (id TEXT, profile_id TEXT, viewer_id TEXT, snapshot_json TEXT, snapshot_sha256 TEXT, progress_json TEXT);
             CREATE TABLE dreaming_v2_incomplete_history (profile_id TEXT, viewer_id TEXT, model_route TEXT, language TEXT);
             CREATE TABLE dreaming_hypothesis_history (sequence INTEGER, profile_id TEXT, viewer_id TEXT, model_route TEXT, language TEXT,
               payload TEXT, payload_sha256 TEXT, base_revision INTEGER, base_sha256 TEXT, result_revision INTEGER, result_sha256 TEXT);",
        ).execute(&pool).await.unwrap();

        let make_snapshot = |active: &[serde_json::Value], revision: i64, catalog_sha: &str, fix7: bool, view_limit: u64, view_tokens: u64| {
            let fg = "Field guide content.";
            let vn = "Viewer notes content.";
            let lex = "Lexicon content.";
            let src_text = "Post-reveal text.";
            let mut resources = json!({
                "decisionPlanVersion": 2,
                "evidenceMergeVersion": 1,
                "promptContractVersion": if fix7 { 4 } else { 3 },
                "consolidationProtocol": if fix7 { 3 } else { 2 },
            });
            if fix7 {
                resources["hypothesisView"] = json!({
                    "version": 1,
                    "detailedIds": [],
                    "omittedIds": [],
                    "viewTokens": view_tokens,
                    "limitTokens": view_limit,
                });
            }
            json!({
                "version": 2,
                "modelRoute": "route-1",
                "language": "pl",
                "sources": [{"sessionId": "s1", "eventId": "e1", "text": src_text, "sha256": digest(src_text)}],
                "hypotheses": {
                    "revision": revision,
                    "sha256": catalog_sha,
                    "active": active,
                    "terminal": [],
                },
                "preparation": {
                    "version": 2,
                    "reflectionProtocol": 3,
                    "reconsiderationProtocol": 3,
                    "memory": {
                        "fieldGuide": {"content": fg, "sha256": digest(fg)},
                        "viewerNotes": {"content": vn, "sha256": digest(vn)},
                    },
                    "lexicon": {"content": lex, "sha256": digest(lex)},
                    "resources": resources,
                },
            })
        };

        let mut catalog = Catalog::default();
        // Persist 3 consecutive FIX7 runs x 8 detailed hypotheses = 24 hypotheses (~13,356+ tokens > 8,192).
        for batch in 0..3usize {
            let run_id = format!("run-fix7-{}", batch + 1);
            let base_rev = catalog.revision;
            let base_hash = catalog.hash().unwrap();
            let snap_val = make_snapshot(&catalog.active, base_rev, &base_hash, true, 8192, 7500);
            let snap_str = canonical(&snap_val).unwrap();
            let snap_sha = digest(&snap_str);

            let insert_vals = vec![json!(&run_id), json!("p"), json!("v"), json!(&snap_str), json!(&snap_sha)];
            super::validate_insert(&insert_vals).expect("FIX7 snapshot insert should pass");
            {
                let mut tx = pool.begin().await.unwrap();
                super::validate_new_catalog(&mut tx, &insert_vals).await.expect("FIX7 new catalog should pass");
                tx.commit().await.unwrap();
            }

            let revisions: Vec<serde_json::Value> = (0..8usize).map(|j| {
                let idx = batch * 8 + j + 1;
                json!({
                    "id": format!("hyp-{idx:02}"),
                    "revision": 1,
                    "title": format!("Hypothesis {idx} recurring perceptual boundary"),
                    "statement": format!("Detailed statement {idx}: {}", "perceptual texture and structural geometry ".repeat(18)),
                    "scopeOfClaim": "Observed across repeated blind sessions with clear boundary transitions. ".repeat(4),
                    "nextCheck": "Verify whether secondary impressions persist under varied target classes. ".repeat(5),
                    "reason": "Synthesized from multiple post-reveal notes preserving exceptions. ".repeat(5),
                    "reasonSource": "model_decision",
                    "lifecycle": "open",
                    "assessment": "new",
                })
            }).collect();

            let raw_receipt = format!("reconsideration-raw-{batch}");
            let raw_sha = digest(&raw_receipt);
            let binding = json!({
                "analysisCanonicalSha256": digest("analysis"),
                "decisionPlanSha256": digest("decisions"),
                "planVersion": 2,
                "validatorVersion": 2,
            });
            let signed = json!({"evidence": [], "revisions": revisions, "binding": binding});
            let plan_sha = digest(&canonical(&signed).unwrap());
            let plan_payload = canonical(&json!({
                "evidence": [],
                "revisions": revisions,
                "binding": binding,
                "receiptSha256": raw_sha,
                "planSha256": plan_sha,
            })).unwrap();
            let plan_payload_sha = digest(&plan_payload);

            let progress = json!({"attempts": [{
                "operation": "reconsideration",
                "contractSha256": digest("contract"),
                "outcome": {
                    "kind": "response_received",
                    "receipt": {"text": raw_receipt, "contractSha256": digest("contract"), "rawSha256": raw_sha},
                    "validation": {
                        "kind": "accepted",
                        "acceptedSha256": plan_sha,
                        "normalization": {"version": 1, "operations": [], "rawSha256": raw_sha, "canonicalSha256": raw_sha},
                    }
                }
            }]}).to_string();

            sqlx::query("INSERT INTO dreaming_runs VALUES ($1,'p','v',$2,$3,$4)")
                .bind(&run_id).bind(&snap_str).bind(&snap_sha).bind(&progress)
                .execute(&pool).await.unwrap();

            catalog.apply(&parse(&plan_payload).unwrap()).unwrap();
            let result_rev = catalog.revision;
            let result_hash = catalog.hash().unwrap();

            let settle_vals = vec![
                json!(&run_id), json!(0), json!(0), json!(0),
                json!(&plan_payload), json!(&plan_payload_sha),
                json!(base_rev), json!(&base_hash),
                json!(result_rev), json!(&result_hash),
                json!("t"), json!("p"), json!("v"), json!("route-1"), json!("pl"),
            ];
            {
                let mut tx = pool.begin().await.unwrap();
                super::validate_settlement(&mut tx, &settle_vals).await.expect("FIX7 settlement should pass");
                sqlx::query("INSERT INTO dreaming_hypothesis_history VALUES ($1,'p','v','route-1','pl',$2,$3,$4,$5,$6,$7)")
                    .bind((batch + 1) as i64)
                    .bind(&plan_payload).bind(&plan_payload_sha)
                    .bind(base_rev).bind(&base_hash)
                    .bind(result_rev).bind(&result_hash)
                    .execute(&mut *tx).await.unwrap();
                tx.commit().await.unwrap();
            }
        }

        // Verify the 24-hypothesis durable catalog genuinely exceeds the 8,192 legacy limit (~13,356+ tokens).
        assert_eq!(catalog.active.len(), 24);
        let payload_str = canonical(&json!({"active": catalog.active, "terminal": catalog.terminal})).unwrap();
        let units = payload_str.encode_utf16().count() as u64;
        let estimated_tokens = ((units * 2 + 42) * 23).div_ceil(140);
        assert!(estimated_tokens > 8192 && estimated_tokens <= 65536, "Expected >8192 and <=65536 tokens, got {estimated_tokens}");

        // Reopen existing run & restore full history from SQLite.
        {
            let mut tx = pool.begin().await.unwrap();
            super::validate_existing_run(&mut tx, &[json!("progress"), json!("run-fix7-3"), json!("p"), json!("v")]).await
                .expect("Reopening existing run with 24-hypothesis history must pass");
            super::validate_restore_history(&mut tx).await
                .expect("Restoring history with 24-hypothesis catalog must pass");
        }

        // Prepare and insert a 4th FIX7 run referencing the 24-hypothesis catalog with an 8,192-bounded prompt view.
        let final_hash = catalog.hash().unwrap();
        let next_snap = canonical(&make_snapshot(&catalog.active, catalog.revision, &final_hash, true, 8192, 7800)).unwrap();
        let next_vals = vec![json!("run-fix7-4"), json!("p"), json!("v"), json!(&next_snap), json!(digest(&next_snap))];
        super::validate_insert(&next_vals).expect("Preparing 4th FIX7 run on 24-hypothesis catalog must pass");
        {
            let mut tx = pool.begin().await.unwrap();
            super::validate_new_catalog(&mut tx, &next_vals).await
                .expect("Validating new catalog for 4th FIX7 run must pass");
        }

        // Prompt view limit > 8,192 is still rejected on FIX7.
        let bad_view_snap = canonical(&make_snapshot(&catalog.active, catalog.revision, &final_hash, true, 9000, 8500)).unwrap();
        let bad_view_vals = vec![json!("run-fix7-badview"), json!("p"), json!("v"), json!(&bad_view_snap), json!(digest(&bad_view_snap))];
        assert!(super::validate_insert(&bad_view_vals).is_err(), "View limit above 8192 must be rejected");

        // Legacy (non-FIX7) snapshot with >8,192 catalog tokens remains rejected for backward compatibility.
        let legacy_snap = canonical(&make_snapshot(&catalog.active, catalog.revision, &final_hash, false, 8192, 7800)).unwrap();
        let legacy_vals = vec![json!("run-legacy"), json!("p"), json!("v"), json!(&legacy_snap), json!(digest(&legacy_snap))];
        assert!(super::validate_insert(&legacy_vals).is_err(), "Legacy snapshot >8192 catalog tokens must still be rejected");
    }
}
