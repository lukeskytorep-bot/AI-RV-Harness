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

pub(crate) fn validate_insert(values: &[Value]) -> Result<(), String> {
    let source = bind_text(values, 3)?;
    let snapshot = parse(source)?;
    if snapshot["version"] != 2 {
        return Ok(());
    }
    let catalog = &snapshot["hypotheses"];
    if source.len() > 2_000_000 || digest(source) != bind_text(values, 4)?
        || catalog_hash(list(catalog, "active")?, list(catalog, "terminal")?)? != text(catalog, "sha256")?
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
            || preparation["reconsiderationProtocol"] != 3 || preparation["resources"]["promptContractVersion"] != 3) {
        return Err("Unsupported Dreaming V2 evidence merge version".to_string());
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
        "evidence_merge",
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

fn catalog_hash(active: &[Value], terminal: &[Value]) -> Result<String, String> {
    let payload = canonical(&json!({ "active": active, "terminal": terminal }))?;
    let units = payload.encode_utf16().count();
    // Equivalent to ceil((units / 3.5 + 6) * 1.15) <= 8192.
    if active.len() > 32 || terminal.len() > 16 || (units * 2 + 42) * 23 > 8192 * 140 {
        return Err("Dreaming V2 catalogue capacity exceeded".to_string());
    }
    Ok(digest(&payload))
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
    let compact = parse(&snapshot)?["preparation"]["resources"]["decisionPlanVersion"] == 2;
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
    if values[8].as_i64() != Some(catalog.revision) || bind_text(values, 9)? != catalog.hash()? {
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

fn verify_fragment_receipts(attempts: &[Value], stage: &str, document: &Value) -> Result<(), String> {
    let invalid = || "Invalid Dreaming fragment repair".to_string();
    let mut matching = attempts.iter().rev().filter(|a| a["operation"] == stage);
    let attempt = matching.next().ok_or_else(invalid)?;
    let validation = &attempt["outcome"]["validation"];
    let receipt = &attempt["outcome"]["receipt"];
    let mut decoded = fragment_json(text(receipt, "text")?)?;
    if digest(&canonical(&decoded)?) != text(&validation["normalization"], "canonicalSha256")? {
        return Err(invalid());
    }
    if let Some(repair) = validation.get("repair") {
        let first = matching.next().ok_or_else(invalid)?;
        let prior = &first["outcome"]["receipt"];
        if attempt["slot"] != 1 || first["slot"] != 0 || first["outcome"]["validation"]["kind"] != "rejected"
            || prior["rawSha256"] != repair["firstRawSha256"] { return Err(invalid()); }
        let original = fragment_json(text(prior, "text")?)?;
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
    let memory = &preparation["memory"][if guide { "fieldGuide" } else { "viewerNotes" }];
    let base = text(memory, "content")?;
    let fragments = list(&preparation["resources"]["fragmentMaps"], stage)?;
    let mut edits = Vec::new();
    let mut keys = Vec::new();
    let mut seen = HashSet::new();
    let mut seen_edits = HashSet::new();
    let mut sources = HashSet::new();
    let mut inserted_at_root = false;
    let skipped: HashSet<_> = list(plan, "deferred")?.iter().chain(list(plan, "alreadyPresent")?)
        .filter(|item| item["destination"] == stage)
        .map(|item| (item["kind"].as_str(), item["key"].as_str())).collect();
    if document["version"] != 2 || plan["capacity"] != memory["capacityTokens"] { return Err(invalid()); }
    for (order, op) in list(document, "operations")?.iter().enumerate() {
        let action = text(op, "op")?;
        match action {
            "insertPromotion" | "defer" => {
                let key = text(op, "key")?;
                let decision = approved.iter().find(|d| d["key"] == key).ok_or_else(invalid)?;
                if !seen.insert(key) { return Err(invalid()); }
                if skipped.contains(&(Some("promotion"), Some(key))) { continue; }
                if action != "insertPromotion" { return Err(invalid()); }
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
                edits.push((offset, offset, order, value));
                keys.push(json!(key));
                for evidence in list(&decision["candidate"], "evidence")? {
                    let frozen = list(snapshot, "sources")?.iter().find(|s| s["eventId"] == evidence["eventId"]).ok_or_else(invalid)?;
                    sources.insert(text(frozen, "sessionId")?);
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
                let target = fragments.iter().find(|f| f["id"] == op["fragmentId"]).ok_or_else(invalid)?;
                let (start, end) = fragment_range(base, target)?;
                if !bounded(op, "text", 1200) || (base[..start].trim().is_empty() && base[end..].trim().is_empty())
                    || (target["kind"] != "heading" && fragments.iter().filter(|f| f["kind"] != "heading").count() == 1) {
                    return Err(invalid());
                }
                edits.push((start, end, order, text(op, "text")?.to_owned()));
                for source in list(item, "sourceIds")? { sources.insert(source.as_str().ok_or_else(invalid)?); }
            }
            _ => return Err(invalid()),
        }
    }
    if seen.len() != approved.len() || seen_edits.len() != maintenance.len()
        || sources.len() != list(plan, "sourceIds")?.len()
        || list(plan, "sourceIds")?.iter().any(|id| id.as_str().is_none_or(|s| !sources.contains(s))) {
        return Err(invalid());
    }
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
    let fragments = snapshot["preparation"]["resources"]["consolidationProtocol"] == 2;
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
        verify_fragment_receipts(attempts, stage, &document)?;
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
        for stage in ["field_guide", "viewer_notes"] {
            let hash = digest(&first.to_string());
            let mut attempts = vec![
                json!({"operation":stage,"slot":0,"outcome":{"receipt":{"text":first.to_string(),"rawSha256":hash},"validation":{"kind":"rejected"}}}),
                json!({"operation":stage,"slot":1,"outcome":{"receipt":{"text":format!("```json\n{}\n```",second)},"validation":{
                    "normalization":{"canonicalSha256":digest(&canonical(&second).unwrap())},
                    "repair":{"firstRawSha256":hash,"refs":[-1,0]}}}}),
            ];
            assert!(super::verify_fragment_receipts(&attempts, stage, &plan).is_ok());
            attempts[1]["outcome"]["validation"]["repair"]["refs"] = json!([0,-1]);
            assert!(super::verify_fragment_receipts(&attempts, stage, &plan).is_err());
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
}
