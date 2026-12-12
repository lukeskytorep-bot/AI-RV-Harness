//! Native startup coordinator for the Field Guide 053 migration.
//!
//! Must run before tauri-plugin-sql load and before any AppRepository/write
//! commands, on the same exclusive startup-ownership boundary as storage restore.
//! Never register a bare 053 static SQL migration: the entire graph, SHA checks,
//! and _sqlx_migrations entry must commit or roll back together.
use sha2::{Digest, Sha256, Sha384};
use sqlx::{Connection, Row, Sqlite, SqliteConnection, Transaction};

use crate::field_guide_migration_053::apply_field_guide_053;
use crate::field_guide_single_write::verify_all_field_guide_hashes;
use crate::migrations::MIGRATION_SPECS;

const VERSION: i64 = 53;
const LEDGER_053_SQL: &str = include_str!("../../src-tauri/migrations/053_field_guide_single_memory_native.sql");
const BUNDLE_SHA384_HEX: &str = "405982978b011ddd886f95f4cd39c7db6cf1cb8d0e909f420f4d26015a72b652cf9839cb67498a5b9053d359d500d4e4";
const DESCRIPTION: &str = "field_guide_single_memory_053_native_coordinator";
// These files must be shipped at repository root with this candidate module.
// The ordering and encoding match verify_fg053_atomic_startup.py exactly.
const BUNDLE_FILES: [&str; 7] = [
    include_str!("../../fg2b/preflight_053.sql"),
    include_str!("../../migration_draft/field_guide_rank_052.sql"),
    include_str!("../../migration_draft/field_guide_stage_053.sql"),
    include_str!("../../fg2b/drop_052_dependencies.sql"),
    include_str!("../../fg2_core/field_guide_cutover_core.sql"),
    include_str!("../../fg2b/dreaming_053_objects.sql"),
    include_str!("../../fg2b/finalize_053.sql"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Startup053Result {
    Applied,
    AlreadyApplied,
}

fn map_err(err: sqlx::Error) -> String { err.to_string() }

fn bundle_checksum() -> Vec<u8> {
    let mut sha = Sha384::new();
    for (index, content) in BUNDLE_FILES.iter().enumerate() {
        sha.update(b"FG053\0");
        sha.update(index.to_string().as_bytes());
        sha.update(b"\0");
        sha.update(content.as_bytes());
        sha.update(b"\0");
    }
    sha.finalize().to_vec()
}

fn verify_bundle_seal() -> Result<(), String> {
    let actual = bundle_checksum().iter().map(|b| format!("{b:02x}")).collect::<String>();
    if actual != BUNDLE_SHA384_HEX {
        return Err("Field Guide 053 source SQL bundle checksum differs from audited bundle".into());
    }
    Ok(())
}

async fn inspect_ledger(tx: &mut Transaction<'_, Sqlite>) -> Result<usize, String> {
    let rows = sqlx::query(
        "SELECT version, description, success, checksum FROM _sqlx_migrations ORDER BY version",
    ).fetch_all(&mut **tx).await.map_err(map_err)?;
    if !(MIGRATION_SPECS.len() == 52 || MIGRATION_SPECS.len() == 53) || !(rows.len() == 52 || rows.len() == 53) {
        return Err("Field Guide 053 requires exact 052 ledger or verified 053 ledger".into());
    }
    if MIGRATION_SPECS.len() == 53 {
        let expected = &MIGRATION_SPECS[52];
        if expected.version != VERSION || expected.description != DESCRIPTION || expected.sql != LEDGER_053_SQL {
            return Err("Field Guide 053 registry does not declare the exact native sentinel".into());
        }
    }
    for (row, spec) in rows.iter().take(52).zip(MIGRATION_SPECS.iter().take(52)) {
        let version: i64 = row.try_get("version").map_err(map_err)?;
        let name: String = row.try_get("description").map_err(map_err)?;
        let success: i64 = row.try_get("success").map_err(map_err)?;
        let digest: Vec<u8> = row.try_get("checksum").map_err(map_err)?;
        if version != spec.version || name != spec.description || success != 1
            || digest != Sha384::digest(spec.sql.as_bytes()).to_vec() {
            return Err(format!("Field Guide 053 refuses modified 052 ledger at {version}"));
        }
    }
    if rows.len() == 53 {
        let last = &rows[52];
        let version: i64 = last.try_get("version").map_err(map_err)?;
        let name: String = last.try_get("description").map_err(map_err)?;
        let success: i64 = last.try_get("success").map_err(map_err)?;
        let digest: Vec<u8> = last.try_get("checksum").map_err(map_err)?;
        if version != VERSION || name != DESCRIPTION || success != 1 || digest != Sha384::digest(LEDGER_053_SQL.as_bytes()).to_vec() {
            return Err("Field Guide 053 ledger/checksum mismatch on restart".into());
        }
    }
    Ok(rows.len())
}

// Audited protection graph: all persistent triggers (including indirect writers),
// plus protected table DDL, views and indexes, matched case-insensitively.
// SQLITE sqlite_master.sql is preserved by SQLite CREATE statement execution;
// compare the exact stored DDL digest, not only object name/presence.
async fn verify_protective_graph_053(tx: &mut Transaction<'_, Sqlite>) -> Result<(), String> {
    let expected: serde_json::Value = serde_json::from_str(include_str!("../../fg2b/fg053_expected_graph.json"))
        .map_err(|e| format!("Field Guide 053 graph manifest invalid: {e}"))?;
    let expected = expected.as_array().ok_or("Field Guide 053 graph manifest is not an array")?;
    let actual = sqlx::query(
        "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL AND type IN ('table','trigger','view','index') AND (type='trigger' OR substr(lower(name),1,12)='field_guide_' OR substr(lower(name),1,9)='dreaming_' OR substr(lower(tbl_name),1,12)='field_guide_' OR substr(lower(tbl_name),1,9)='dreaming_') ORDER BY type,name",
    ).fetch_all(&mut **tx).await.map_err(map_err)?;
    if actual.len() != expected.len() { return Err("Field Guide 053 protective graph object count mismatch".into()); }
    for (row, want) in actual.iter().zip(expected.iter()) {
        let kind: String = row.try_get("type").map_err(map_err)?;
        let name: String = row.try_get("name").map_err(map_err)?;
        let table: String = row.try_get("tbl_name").map_err(map_err)?;
        let ddl: String = row.try_get("sql").map_err(map_err)?;
        let hash = Sha256::digest(ddl.as_bytes()).iter().map(|b| format!("{b:02x}")).collect::<String>();
        if want.get("type").and_then(|v| v.as_str()) != Some(kind.as_str())
            || want.get("name").and_then(|v| v.as_str()) != Some(name.as_str())
            || want.get("table").and_then(|v| v.as_str()) != Some(table.as_str())
            || want.get("sha256").and_then(|v| v.as_str()) != Some(hash.as_str()) {
            return Err(format!("Field Guide 053 protective graph mismatch: {kind} {name}"));
        }
    }
    Ok(())
}

async fn verify_post_schema(tx: &mut Transaction<'_, Sqlite>) -> Result<(), String> {
    verify_protective_graph_053(tx).await?;
    let settings_language: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pragma_table_info('field_guide_settings') WHERE name='language'",
    ).fetch_one(&mut **tx).await.map_err(map_err)?;
    let archive_column: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pragma_table_info('field_guide_versions') WHERE name='is_archived'",
    ).fetch_one(&mut **tx).await.map_err(map_err)?;
    if settings_language != 0 || archive_column != 1 {
        return Err("Field Guide 053 ledger does not match migrated table shape".into());
    }
    let orphaned_trigger: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM sqlite_master WHERE name='dreaming_preparation_bind_guide'",
    ).fetch_one(&mut **tx).await.map_err(map_err)?;
    if orphaned_trigger != 0 { return Err("Retired Dreaming guide pin trigger still exists".into()); }
    for view in ["dreaming_memory_bases", "dreaming_single_guide_live", "dreaming_v2_document_ready"] {
        let stmt = format!("SELECT count(*) FROM {view}");
        let _: i64 = sqlx::query_scalar(&stmt).fetch_one(&mut **tx).await.map_err(map_err)?;
    }
    let checks: Vec<String> = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_all(&mut **tx).await.map_err(map_err)?;
    if checks.len() != 1 || checks[0] != "ok" { return Err("Field Guide 053 integrity_check failed".into()); }
    let fk_count: i64 = sqlx::query_scalar("SELECT count(*) FROM pragma_foreign_key_check")
        .fetch_one(&mut **tx).await.map_err(map_err)?;
    if fk_count != 0 { return Err("Field Guide 053 foreign_key_check failed".into()); }
    verify_all_field_guide_hashes(tx).await?;
    Ok(())
}

/// The caller must guarantee no plugin SQL migrator, IPC writer, restore,
/// backup, or other startup instance is active. The early no-op UPDATE obtains
/// SQLite's RESERVED write lock before reading the ledger (deferred BEGIN
/// followed by UPDATE is equivalent for subsequent reads to BEGIN IMMEDIATE).
/// Error must block startup, never silently fall back to 052 or repair 053.
pub(crate) async fn ensure_field_guide_053(connection: &mut SqliteConnection) -> Result<Startup053Result, String> {
    verify_bundle_seal()?;
    let mut tx = connection.begin().await.map_err(map_err)?;
    let outcome = async {
        let fk_on: i64 = sqlx::query_scalar("PRAGMA foreign_keys")
            .fetch_one(&mut *tx).await.map_err(map_err)?;
        if fk_on != 1 { return Err("Field Guide 053 requires foreign_keys ON".into()); }
        let changed = sqlx::query(
            "UPDATE _sqlx_migrations SET execution_time=execution_time WHERE version=52",
        ).execute(&mut *tx).await.map_err(map_err)?;
        if changed.rows_affected() != 1 { return Err("Field Guide 052 marker is missing".into()); }
        let ledger_count = inspect_ledger(&mut tx).await?;
        if ledger_count == 53 {
            verify_post_schema(&mut tx).await?;
            return Ok(Startup053Result::AlreadyApplied);
        }
        let old_count = verify_all_field_guide_hashes(&mut tx).await?;
        apply_field_guide_053(&mut tx).await?;
        verify_post_schema(&mut tx).await?;
        let new_count = verify_all_field_guide_hashes(&mut tx).await?;
        if old_count != new_count { return Err("Field Guide 053 changed version count".into()); }
        sqlx::query("INSERT INTO _sqlx_migrations(version,description,success,checksum,execution_time) VALUES (53,?,1,?,0)")
            .bind(DESCRIPTION).bind(Sha384::digest(LEDGER_053_SQL.as_bytes()).to_vec()).execute(&mut *tx).await.map_err(map_err)?;
        Ok(Startup053Result::Applied)
    }.await;
    match outcome {
        Ok(status) => {
            // In AlreadyApplied mode the no-op lock update is discarded.
            if status == Startup053Result::AlreadyApplied {
                tx.rollback().await.map_err(map_err)?;
            } else {
                tx.commit().await.map_err(map_err)?;
            }
            Ok(status)
        }
        Err(reason) => {
            tx.rollback().await.map_err(|e| format!("{reason}; startup rollback failed: {e}"))?;
            Err(reason)
        }
    }
}

/// Verify an imported/restored 053 database without any mutation.
/// The result must be checked *before* admitting restored data to AppRepository.
pub(crate) async fn verify_readonly_053(path: &std::path::Path) -> Result<(), String> {
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    verify_bundle_seal()?;
    let options = SqliteConnectOptions::new().filename(path)
        .read_only(true).create_if_missing(false).foreign_keys(true);
    let pool = SqlitePoolOptions::new().max_connections(1)
        .connect_with(options).await.map_err(map_err)?;
    let result = async {
        let mut tx = pool.begin().await.map_err(map_err)?;
        let count = inspect_ledger(&mut tx).await?;
        if count != 53 { return Err("Field Guide restored database is not 053".into()); }
        verify_post_schema(&mut tx).await?;
        tx.rollback().await.map_err(map_err)?;
        Ok::<(), String>(())
    }.await;
    pool.close().await;
    result
}
