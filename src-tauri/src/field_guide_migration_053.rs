//! Applies the Field Guide 053 cutover within the startup transaction.
//! Caller must hold the startup/load fence and use a single BEGIN IMMEDIATE
//! transaction, at exact schema 052. The migration ledger entry must be committed
//! by the eventual migration runner in this SAME outer transaction.
use sqlx::{Acquire, Sqlite, Transaction};
use super::field_guide_single_write::verify_all_field_guide_hashes;

const PREFLIGHT: &str = include_str!("../../fg2b/preflight_053.sql");
const RANK: &str = include_str!("../../migration_draft/field_guide_rank_052.sql");
const STAGE: &str = include_str!("../../migration_draft/field_guide_stage_053.sql");
const DROP_DEPENDENCIES: &str = include_str!("../../fg2b/drop_052_dependencies.sql");
const CUTOVER: &str = include_str!("../../fg2_core/field_guide_cutover_core.sql");
const REPLACE_DEPENDENCIES: &str = include_str!("../../fg2b/dreaming_053_objects.sql");
const FINALIZE: &str = include_str!("../../fg2b/finalize_053.sql");

fn db_error(error: sqlx::Error) -> String { error.to_string() }
async fn execute(transaction: &mut Transaction<'_, Sqlite>, sql: &str) -> Result<(), String> {
    sqlx::raw_sql(sql).execute(&mut **transaction).await.map_err(db_error)?;
    Ok(())
}

/// The savepoint ensures there is no half-replaced graph even if the caller
/// catches the error. Never commit or write a migration ledger from this helper.
/// The final registered host must also verify the exact 052 registry/checksums.
pub(crate) async fn apply_field_guide_053(transaction: &mut Transaction<'_, Sqlite>) -> Result<(), String> {
    let mut migration=transaction.begin().await.map_err(db_error)?;
    let result=async {
        let foreign_keys: i64=sqlx::query_scalar("PRAGMA foreign_keys").fetch_one(&mut *migration).await.map_err(db_error)?;
        if foreign_keys!=1 { return Err("Field Guide 053 requires foreign keys ON".into()); }
        let schema: i64=sqlx::query_scalar("SELECT COUNT(*) FROM pragma_table_info('field_guide_settings') WHERE name='language'")
            .fetch_one(&mut *migration).await.map_err(db_error)?;
        if schema!=1 { return Err("Field Guide 053 requires legacy schema 052".into()); }
        execute(&mut migration,PREFLIGHT).await?;
        let old_count=verify_all_field_guide_hashes(&mut migration).await?;
        let decisions=format!("CREATE TEMP TABLE fg053_decisions AS {RANK}");
        execute(&mut migration,&decisions).await?;
        execute(&mut migration,STAGE).await?;
        execute(&mut migration,DROP_DEPENDENCIES).await?;
        execute(&mut migration,CUTOVER).await?;
        execute(&mut migration,REPLACE_DEPENDENCIES).await?;
        let new_count=verify_all_field_guide_hashes(&mut migration).await?;
        if old_count!=new_count { return Err("Field Guide version count changed".into()); }
        let integrity: Vec<String>=sqlx::query_scalar("PRAGMA integrity_check").fetch_all(&mut *migration).await.map_err(db_error)?;
        if integrity.len()!=1 || integrity[0]!="ok" { return Err("Field Guide 053 integrity check failed".into()); }
        execute(&mut migration,FINALIZE).await?;
        Ok::<(),String>(())
    }.await;
    match result {
        Ok(())=>migration.commit().await.map_err(db_error),
        Err(message)=>{
            migration.rollback().await.map_err(|error|format!("{message}; migration rollback failed: {error}"))?;
            Err(message)
        }
    }
}
