//! FG-2 native integration candidate. Not registered as a Tauri command or migration.
//! Called only inside the existing, authorized workflow write transaction. The caller
//! must preserve existing ownership/lease checks and rollback a failed settlement.
//! SQL guards validate JSON, references, capacity and canonical lineage. SHA-256 is
//! computed here over the actual UTF-8 bytes (SQLite has no built-in SHA-256).
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{Acquire, Sqlite, Transaction};

const SQL_OWNER: &str = r#"SELECT profile_id FROM ai_identities WHERE id=? AND role='viewer'"#;
const SQL_ENSURE: &str = r#"INSERT INTO field_guide_settings(ai_identity_id,capacity_tokens,updated_at) VALUES (?,2048,?) ON CONFLICT(ai_identity_id) DO NOTHING"#;
const SQL_BASE: &str = r#"SELECT s.active_version_id,s.capacity_tokens,COALESCE(v.version_number,0) FROM field_guide_settings s LEFT JOIN field_guide_versions v ON v.id=s.active_version_id AND v.ai_identity_id=s.ai_identity_id AND v.is_archived=0 WHERE s.ai_identity_id=? AND (s.active_version_id IS NULL OR v.id IS NOT NULL)"#;
const SQL_VERSION: &str = r#"INSERT INTO field_guide_versions(id,ai_identity_id,version_number,content,content_sha256,estimated_tokens,estimator_version,capacity_tokens_at_creation,source_training_run_id,source_session_id,source_snapshot_json,lexicon_id,lexicon_version,previous_version_id,restored_from_version_id,created_at) VALUES (?,?,?,?,?,?,'conservative-char-v1',?,?,?,?,?,?,?,?,?)"#;
const SQL_EVENT: &str = r#"INSERT INTO field_guide_activation_events(id,ai_identity_id,from_version_id,to_version_id,activation_source,created_at) VALUES (?,?,?,?,?,?)"#;
const SQL_ACTIVATE: &str = r#"UPDATE field_guide_settings SET active_version_id=?,updated_at=? WHERE ai_identity_id=? AND active_version_id IS ? AND capacity_tokens=?"#;
const SQL_LEGACY: &str = r#"UPDATE field_guide_legacy_baselines SET resolution_status='resolved',resolved_ai_identity_id=?,resolved_language=NULL,resolved_version_id=?,resolved_at=? WHERE id=? AND profile_id=? AND resolution_status='unresolved'"#;
const SQL_RESULT: &str = r#"SELECT v.content,v.content_sha256,v.source_snapshot_json,v.estimated_tokens,v.capacity_tokens_at_creation FROM field_guide_versions v JOIN field_guide_settings s ON s.ai_identity_id=v.ai_identity_id AND s.active_version_id=v.id AND s.capacity_tokens=v.capacity_tokens_at_creation JOIN field_guide_activation_events e ON e.to_version_id=v.id AND e.ai_identity_id=v.ai_identity_id AND e.is_archived=0 AND e.legacy_language IS NULL AND e.from_version_id IS v.previous_version_id WHERE v.id=? AND v.ai_identity_id=? AND v.is_archived=0 AND v.legacy_language IS NULL AND v.previous_version_id IS ? AND e.activation_source=?"#;
const SQL_CAPACITY_CONTENT: &str = r#"SELECT content,estimated_tokens,json_extract(source_snapshot_json,'$.sourceKind') FROM field_guide_versions WHERE id=? AND ai_identity_id=? AND is_archived=0"#;
const SQL_CAPACITY_CHANGE: &str = r#"UPDATE field_guide_settings SET capacity_tokens=?,updated_at=? WHERE ai_identity_id=? AND active_version_id IS ? AND capacity_tokens=?"#;
const SQL_ALL_HASHES: &str = r#"SELECT id,content,content_sha256 FROM field_guide_versions ORDER BY id"#;

#[derive(Debug, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub(crate) struct SingleGuideAppend {
    pub version_id: String,
    pub activation_id: String,
    pub ai_identity_id: String,
    pub expected_base_version_id: Option<String>,
    pub content: String,
    pub content_sha256: String,
    pub estimated_tokens: i64,
    pub source_snapshot_json: String,
    pub source_training_run_id: Option<String>,
    pub source_session_id: Option<String>,
    pub lexicon_id: Option<String>,
    pub lexicon_version: Option<String>,
    pub restored_from_version_id: Option<String>,
    pub legacy_baseline_id: Option<String>,
    pub activation_source: String,
    pub created_at: String,
}

fn db_error(error: sqlx::Error) -> String { error.to_string() }
fn check_digest(content: &str, expected: &str) -> Result<(), String> {
    if format!("{:x}", Sha256::digest(content.as_bytes())) != expected {
        return Err("Field Guide content SHA-256 mismatch".into());
    }
    Ok(())
}
fn estimate_field_guide_tokens(content: &str) -> i64 {
    // Same UTF-16 length and floating-point operation order as conservative-char-v1.
    (content.encode_utf16().count() as f64 / 3.5 * 1.15).ceil() as i64
}
fn is_supported_capacity(capacity: i64) -> bool {
    [512,1024,2048,4096,8192].contains(&capacity)
}
fn is_ai_update(source: &str) -> bool {
    matches!(source, "training_reflection" | "dreaming")
}
fn check_capacity(content: &str, estimated_tokens: i64, capacity: i64, activation_source: &str) -> Result<(),String> {
    let actual_estimate=estimate_field_guide_tokens(content);
    if !is_supported_capacity(capacity) || estimated_tokens != actual_estimate || actual_estimate > capacity {
        return Err("Field Guide content exceeds configured capacity or has invalid size".into());
    }
    if is_ai_update(activation_source) {
        if content.len() > capacity as usize * 5 {
            return Err("Field Guide exceeds the conservative UTF-8 byte limit".into());
        }
        // Same prefix semantics as the existing case-insensitive JS regex (no
        // closing bracket required). ASCII-only folding preserves that contract.
        let lower=content.to_ascii_lowercase();
        if ["[end field guide data", "[system", "[developer", "[begin data:", "[end data:"].iter().any(|prefix| lower.contains(*prefix)) {
            return Err("Field Guide contains a reserved control delimiter".into());
        }
    }
    Ok(())
}
fn check_capacity_change(content: &str, stored_estimate: i64, old_capacity: i64, capacity: i64, source_kind: &str) -> Result<(),String> {
    if !is_supported_capacity(capacity) || stored_estimate > capacity || estimate_field_guide_tokens(content) > capacity {
        return Err("Capacity cannot be reduced below active Field Guide size".into());
    }
    if capacity < old_capacity && matches!(source_kind, "training-reflection" | "dreaming") && content.len() > capacity as usize * 5 {
        return Err("Capacity cannot be reduced below the active Field Guide UTF-8 byte limit".into());
    }
    Ok(())
}
fn optional_ref<'a>(source: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    match source.get(key) {
        None => Ok(None),
        Some(value) => value.as_str().filter(|s| !s.trim().is_empty()).map(Some)
            .ok_or_else(|| format!("Invalid Field Guide sourceSnapshot.{key}")),
    }
}
fn check_input(input: &SingleGuideAppend, profile_id: &str) -> Result<(), String> {
    check_digest(&input.content, &input.content_sha256)?;
    if [&input.version_id, &input.activation_id, &input.ai_identity_id].iter().any(|id| id.trim().is_empty()) {
        return Err("Invalid Field Guide record ID".into());
    }
    let source: Value = serde_json::from_str(&input.source_snapshot_json)
        .map_err(|_| "Invalid Field Guide sourceSnapshot JSON".to_string())?;
    if source.get("schemaVersion").and_then(Value::as_i64) != Some(1)
        || source.get("profileId").and_then(Value::as_str) != Some(profile_id) {
        return Err("Invalid Field Guide sourceSnapshot schema or owner".into());
    }
    let kind=source.get("sourceKind").and_then(Value::as_str);
    let kind_ok=match input.activation_source.as_str() {
        "initial_version" => matches!(kind,Some("factory-baseline"|"clean-start")),
        "legacy_profile_baseline" => kind==Some("legacy-profile-baseline"),
        "human_restore" => kind==Some("human-restore"),
        "training_reflection" => kind==Some("training-reflection"),
        "dreaming" => kind==Some("dreaming"),
        _=>false,
    };
    if !kind_ok { return Err("Field Guide activation/source kind mismatch".into()); }
    for (field, expected) in [
        ("sourceTrainingRunId", input.source_training_run_id.as_deref()),
        ("sourceSessionId", input.source_session_id.as_deref()),
        ("lexiconId", input.lexicon_id.as_deref()),
        ("lexiconVersion", input.lexicon_version.as_deref()),
        ("restoredFromVersionId", input.restored_from_version_id.as_deref()),
        ("legacyBaselineId", input.legacy_baseline_id.as_deref()),
    ] {
        if optional_ref(&source, field)? != expected {
            return Err(format!("Field Guide sourceSnapshot.{field} mismatch"));
        }
    }
    if (input.activation_source=="human_restore") != input.restored_from_version_id.is_some()
        || (input.activation_source=="legacy_profile_baseline") != input.legacy_baseline_id.is_some() {
        return Err("Invalid Field Guide activation provenance".into());
    }
    // Full raw JSON (including duplicate keys), timestamps and other source fields
    // are checked by the installed SQL proof guards on the insert, before commit.
    Ok(())
}

/// Migration checks the old table before cutover AND the new table before publication.
/// Both calls must use the SAME real transaction as rank, staging, cutover and commit.
pub(crate) async fn verify_all_field_guide_hashes(transaction: &mut Transaction<'_, Sqlite>) -> Result<usize,String> {
    let rows=sqlx::query_as::<_,(String,String,String)>(SQL_ALL_HASHES)
        .fetch_all(&mut **transaction).await.map_err(db_error)?;
    for (id,content,hash) in &rows {
        check_digest(content,hash).map_err(|error|format!("{error}: {id}"))?;
    }
    Ok(rows.len())
}

/// Verify the actual newly published row, NOT merely the caller's claimed hash.
/// Also used after trigger-driven Dreaming writes; a failure MUST abort its outer
/// settlement transaction, including hypothesis/evidence/progress updates.
pub(crate) async fn verify_published_single_guide(
    transaction: &mut Transaction<'_, Sqlite>, version_id: &str, identity_id: &str,
    expected_base: Option<&str>, activation_source: &str,
) -> Result<(),String> {
    let (content, hash, snapshot, estimated_tokens, capacity)=sqlx::query_as::<_,(String,String,String,i64,i64)>(SQL_RESULT)
        .bind(version_id).bind(identity_id).bind(expected_base).bind(activation_source)
        .fetch_one(&mut **transaction).await.map_err(db_error)?;
    check_digest(&content,&hash)?;
    check_capacity(&content,estimated_tokens,capacity,activation_source)?;
    let _: Value=serde_json::from_str(&snapshot).map_err(|_| "Invalid stored Field Guide sourceSnapshot".to_string())?;
    Ok(())
}

/// One savepoint inside the existing authorized write transaction. No partial
/// settings/version/event/legacy writes survive a refused append, even if the
/// caller handles the error and keeps its outer transaction alive.
pub(crate) async fn append_single_guide(
    transaction: &mut Transaction<'_, Sqlite>, input: &SingleGuideAppend,
) -> Result<(),String> {
    let mut savepoint=transaction.begin().await.map_err(db_error)?;
    match append_inner(&mut savepoint,input).await {
        Ok(())=>savepoint.commit().await.map_err(db_error),
        Err(error)=> {
            savepoint.rollback().await.map_err(|rollback| format!("{error}; Field Guide rollback failed: {rollback}"))?;
            Err(error)
        }
    }
}

async fn append_inner(transaction: &mut Transaction<'_, Sqlite>, input: &SingleGuideAppend) -> Result<(),String> {
    let profile_id=sqlx::query_scalar::<_,String>(SQL_OWNER).bind(&input.ai_identity_id)
        .fetch_one(&mut **transaction).await.map_err(db_error)?;
    check_input(input,&profile_id)?;
    sqlx::query(SQL_ENSURE).bind(&input.ai_identity_id).bind(&input.created_at)
        .execute(&mut **transaction).await.map_err(db_error)?;
    let (base,capacity,ordinal)=sqlx::query_as::<_,(Option<String>,i64,i64)>(SQL_BASE)
        .bind(&input.ai_identity_id).fetch_one(&mut **transaction).await.map_err(db_error)?;
    if base != input.expected_base_version_id { return Err("STALE_FIELD_GUIDE_BASE".into()); }
    check_capacity(&input.content,input.estimated_tokens,capacity,&input.activation_source)?;
    let version_number=ordinal.checked_add(1).ok_or_else(|| "Invalid Field Guide ordinal".to_string())?;
    sqlx::query(SQL_VERSION)
        .bind(&input.version_id).bind(&input.ai_identity_id).bind(version_number)
        .bind(&input.content).bind(&input.content_sha256).bind(input.estimated_tokens).bind(capacity)
        .bind(input.source_training_run_id.as_deref()).bind(input.source_session_id.as_deref()).bind(&input.source_snapshot_json)
        .bind(input.lexicon_id.as_deref()).bind(input.lexicon_version.as_deref()).bind(base.as_deref())
        .bind(input.restored_from_version_id.as_deref()).bind(&input.created_at)
        .execute(&mut **transaction).await.map_err(db_error)?;
    sqlx::query(SQL_EVENT).bind(&input.activation_id).bind(&input.ai_identity_id).bind(base.as_deref())
        .bind(&input.version_id).bind(&input.activation_source).bind(&input.created_at)
        .execute(&mut **transaction).await.map_err(db_error)?;
    let affected=sqlx::query(SQL_ACTIVATE).bind(&input.version_id).bind(&input.created_at)
        .bind(&input.ai_identity_id).bind(base.as_deref()).bind(capacity)
        .execute(&mut **transaction).await.map_err(db_error)?.rows_affected();
    if affected!=1 { return Err("STALE_FIELD_GUIDE_BASE".into()); }
    if let Some(baseline)=input.legacy_baseline_id.as_deref() {
        let affected=sqlx::query(SQL_LEGACY).bind(&input.ai_identity_id).bind(&input.version_id)
            .bind(&input.created_at).bind(baseline).bind(&profile_id)
            .execute(&mut **transaction).await.map_err(db_error)?.rows_affected();
        if affected!=1 { return Err("Legacy Field Guide baseline unavailable".into()); }
    }
    verify_published_single_guide(transaction,&input.version_id,&input.ai_identity_id,base.as_deref(),&input.activation_source).await
}

/// Idempotent settings initialization. Never reset a concurrent existing capacity.
/// The identity check and insert share the caller's authorized transaction.
pub(crate) async fn ensure_single_guide_settings(
    transaction: &mut Transaction<'_, Sqlite>, identity_id: &str, updated_at: &str,
) -> Result<u64,String> {
    sqlx::query_scalar::<_,String>(SQL_OWNER).bind(identity_id).fetch_one(&mut **transaction).await.map_err(db_error)?;
    let rows=sqlx::query(SQL_ENSURE).bind(identity_id).bind(updated_at).execute(&mut **transaction).await.map_err(db_error)?.rows_affected();
    Ok(rows)
}

/// Typed capacity operation; call only behind existing owner/workflow authorization.
/// Reads the real active content under the same transaction, rather than trusting
/// the stored estimate. CAS and savepoint cover initialization and the update.
pub(crate) async fn set_single_guide_capacity(
    transaction: &mut Transaction<'_, Sqlite>, identity_id: &str,
    capacity: i64, updated_at: &str,
) -> Result<(),String> {
    if !is_supported_capacity(capacity) { return Err("Unsupported Field Guide capacity".into()); }
    let mut savepoint=transaction.begin().await.map_err(db_error)?;
    match set_capacity_inner(&mut savepoint,identity_id,capacity,updated_at).await {
        Ok(())=>savepoint.commit().await.map_err(db_error),
        Err(error)=> {
            savepoint.rollback().await.map_err(|rollback| format!("{error}; Field Guide rollback failed: {rollback}"))?;
            Err(error)
        }
    }
}

async fn set_capacity_inner(transaction: &mut Transaction<'_, Sqlite>, identity_id: &str, capacity: i64, updated_at: &str) -> Result<(),String> {
    sqlx::query_scalar::<_,String>(SQL_OWNER).bind(identity_id).fetch_one(&mut **transaction).await.map_err(db_error)?;
    sqlx::query(SQL_ENSURE).bind(identity_id).bind(updated_at).execute(&mut **transaction).await.map_err(db_error)?;
    let (base,old_capacity,_)=sqlx::query_as::<_,(Option<String>,i64,i64)>(SQL_BASE)
        .bind(identity_id).fetch_one(&mut **transaction).await.map_err(db_error)?;
    if let Some(version_id)=base.as_deref() {
        let (content,estimate,source_kind)=sqlx::query_as::<_,(String,i64,String)>(SQL_CAPACITY_CONTENT)
            .bind(version_id).bind(identity_id).fetch_one(&mut **transaction).await.map_err(db_error)?;
        check_capacity_change(&content,estimate,old_capacity,capacity,&source_kind)?;
    }
    let affected=sqlx::query(SQL_CAPACITY_CHANGE).bind(capacity).bind(updated_at).bind(identity_id)
        .bind(base.as_deref()).bind(old_capacity).execute(&mut **transaction).await.map_err(db_error)?.rows_affected();
    if affected!=1 { return Err("STALE_FIELD_GUIDE_BASE".into()); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sha256_is_computed_not_accepted_by_shape() {
        assert!(check_digest("abc","ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad").is_ok());
        assert!(check_digest("abc",&"0".repeat(64)).is_err());
    }
    #[test]
    fn full_update_contract_and_historical_capacity() {
        let ascii="x".repeat(2000);
        assert_eq!(estimate_field_guide_tokens(&ascii),658);
        assert!(check_capacity(&ascii,1,2048,"training_reflection").is_err());
        assert!(check_capacity(&ascii,658,2048,"training_reflection").is_ok());
        assert!(check_capacity_change(&ascii,1,2048,512,"training-reflection").is_err());
        let emoji="😀".repeat(650);
        assert_eq!(estimate_field_guide_tokens(&emoji),428);
        assert!(check_capacity(&emoji,428,512,"dreaming").is_err());
        assert!(check_capacity_change(&emoji,428,1024,512,"dreaming").is_err());
        for delimiter in ["[SYSTEM]", "[dEvElOpEr", "[BEGIN DATA:", "[END DATA:", "[END FIELD GUIDE DATA"] {
            assert!(check_capacity(delimiter,estimate_field_guide_tokens(delimiter),512,"training_reflection").is_err());
            assert!(check_capacity(delimiter,estimate_field_guide_tokens(delimiter),512,"human_restore").is_ok());
        }
        assert!(check_capacity("",0,512,"initial_version").is_ok());
    }

}
