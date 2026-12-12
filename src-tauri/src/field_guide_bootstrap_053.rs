//! Starts SQLite on the native Field Guide schema. Called exclusively after storage compatibility and
//! backup approval, before tauri-plugin-sql Database.load or any AppRepository IPC.
//! SQLx Migrator applies recognized 001..052 on new/supported databases, then the
//! compound native transaction creates 053 atomically with the ledger entry.
use crate::field_guide_startup_053::ensure_field_guide_053;
use crate::migrations::MIGRATION_SPECS;
use sqlx::{
    migrate::{Migration, MigrationSource, MigrationType, Migrator},
    sqlite::SqliteConnectOptions,
    Connection, SqliteConnection,
};
use std::{error::Error, future::Future, path::Path, pin::Pin};

#[derive(Debug)]
struct EmbeddedMigrations052;
impl MigrationSource<'static> for EmbeddedMigrations052 {
    fn resolve(
        self,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<Vec<Migration>, Box<dyn Error + Sync + Send>>>
                + Send
                + 'static,
        >,
    > {
        Box::pin(async move {
            Ok(MIGRATION_SPECS
                .iter()
                .take(52)
                .map(|spec| {
                    Migration::new(
                        spec.version,
                        spec.description.into(),
                        MigrationType::Simple,
                        spec.sql.into(),
                        false,
                    )
                })
                .collect::<Vec<_>>())
        })
    }
}

async fn migrations_to_052() -> Result<Migrator, String> {
    if MIGRATION_SPECS.len() != 53
        || !MIGRATION_SPECS
            .iter()
            .enumerate()
            .all(|(i, spec)| spec.version == (i + 1) as i64)
    {
        return Err("FG053 requires an exact contiguous 001..053 registry".into());
    }
    Migrator::new(EmbeddedMigrations052)
        .await
        .map_err(|e| e.to_string())
}

async fn migrate_to_052(connection: &mut SqliteConnection) -> Result<(), String> {
    migrations_to_052()
        .await?
        .run_direct(connection)
        .await
        .map_err(|error| format!("FG053 SQLx 001-052: {error}"))
}

async fn prepare_connection_053(connection: &mut SqliteConnection) -> Result<(), String> {
    let has_ledger: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='_sqlx_migrations'",
    )
    .fetch_one(&mut *connection)
    .await
    .map_err(|error| error.to_string())?;
    let current: Option<i64> = if has_ledger == 1 {
        sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations WHERE success=1")
            .fetch_one(&mut *connection)
            .await
            .map_err(|error| error.to_string())?
    } else {
        None
    };
    match current {
        Some(53) => {} // Do not invoke the 052 migrator on an upgraded database.
        Some(version) if (21..=52).contains(&version) => migrate_to_052(connection).await?,
        None if has_ledger == 0 => migrate_to_052(connection).await?,
        _ => return Err("FG053 refuses unsupported or incomplete migration ledger".into()),
    }
    ensure_field_guide_053(connection).await?;
    Ok(())
}

/// Call after storage compatibility and backup approval and before plugin SQL load.
pub(crate) async fn prepare_native_053(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("FG053 data directory: {error}"))?;
    }
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .foreign_keys(true)
        .busy_timeout(std::time::Duration::from_secs(5));
    let mut connection = SqliteConnection::connect_with(&options)
        .await
        .map_err(|error| format!("FG053 open: {error}"))?;
    let operation = prepare_connection_053(&mut connection).await;
    let closed = connection
        .close()
        .await
        .map_err(|error| format!("FG053 close: {error}"));
    operation.and(closed)
}

#[cfg(test)]
pub(crate) async fn prepare_test_database(pool: &sqlx::SqlitePool) {
    let mut connection = pool.acquire().await.expect("test database connection");
    prepare_connection_053(&mut connection)
        .await
        .expect("native test schema 053");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::field_guide_startup_053::Startup053Result;
    use sha2::{Digest, Sha256};

    async fn database_052() -> SqliteConnection {
        let options = SqliteConnectOptions::new()
            .in_memory(true)
            .foreign_keys(true);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        migrate_to_052(&mut connection).await.unwrap();
        sqlx::raw_sql(
            "INSERT INTO profiles(id,display_name,created_at,updated_at)
               VALUES ('p','Profile','t','t');
             INSERT INTO ai_identities(
               id,profile_id,credential_fingerprint,credential_display,provider_config_id,provider,
               model_id,model_route,model_display_name,role,first_used_at,last_used_at,created_at,updated_at
             ) VALUES ('v','p','fp','hint','pc','openrouter','m','openrouter:m','Model','viewer','t','t','t','t');",
        )
        .execute(&mut connection)
        .await
        .unwrap();
        connection
    }

    async fn insert_legacy_guide(
        connection: &mut SqliteConnection,
        language: &str,
        content: &str,
        hash: &str,
        updated_at: &str,
    ) {
        sqlx::query(
            "INSERT INTO field_guide_versions(
               id,ai_identity_id,language,version_number,content,content_sha256,estimated_tokens,
               estimator_version,capacity_tokens_at_creation,source_snapshot_json,created_at
             ) VALUES (?,'v',?,1,?,?,10,'conservative-char-v1',2048,?,?)",
        )
        .bind(language)
        .bind(language)
        .bind(content)
        .bind(hash)
        .bind(
            serde_json::json!({
                "schemaVersion": 1,
                "sourceKind": "clean-start",
                "profileId": "p",
                "capturedAt": updated_at,
            })
            .to_string(),
        )
        .bind(updated_at)
        .execute(&mut *connection)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO field_guide_settings(ai_identity_id,language,capacity_tokens,active_version_id,updated_at)
             VALUES ('v',?,2048,?,?)",
        )
        .bind(language)
        .bind(language)
        .bind(updated_at)
        .execute(&mut *connection)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO field_guide_activation_events(
               id,ai_identity_id,language,to_version_id,activation_source,created_at
             ) VALUES (?,'v',?,?,'initial_version',?)",
        )
        .bind(language)
        .bind(language)
        .bind(language)
        .bind(updated_at)
        .execute(&mut *connection)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn cutover_preserves_a_research_lock_that_references_the_archived_guide() {
        let mut connection = database_052().await;
        let pl = "Utrwalona treść eksperymentu";
        let pl_sha = format!("{:x}", Sha256::digest(pl.as_bytes()));
        insert_legacy_guide(&mut connection, "pl", pl, &pl_sha, "2026-01-01T00:00:00Z").await;
        insert_legacy_guide(
            &mut connection,
            "en",
            "Live guide",
            &format!("{:x}", Sha256::digest(b"Live guide")),
            "2026-02-01T00:00:00Z",
        )
        .await;

        let config = serde_json::json!({"conditions":[{
            "fieldGuide":{"versionId":"pl","aiIdentityId":"v","language":"pl","content":pl,"contentSha256":pl_sha}
        }]}).to_string();
        let config_hash = format!("{:x}", Sha256::digest(config.as_bytes()));
        sqlx::raw_sql(
            "INSERT INTO workspaces(id,profile_id,name,kind,created_at,updated_at,last_opened_at)
                 VALUES ('w','p','Workspace','rv','t','t','t');
             INSERT INTO research_projects(id,workspace_id,name,template_type,state,config_json,created_at,updated_at)
                 VALUES ('r','w','Historical study','historical','Draft','{}','t','t');
             INSERT INTO research_assignments(id,research_project_id,anonymous_session_id,execution_order,status)
                 VALUES ('a','r','anonymous-1',0,'planned');",
        ).execute(&mut connection).await.unwrap();
        sqlx::query("INSERT INTO research_conditions VALUES ('c','r','locked-guide',?)")
            .bind(&config)
            .execute(&mut connection)
            .await
            .unwrap();
        sqlx::query("INSERT INTO blinding_mappings(id,research_project_id,anonymous_session_id,condition_id,mapping_hash,created_at)
                     VALUES ('b','r','anonymous-1','c','fixture-mapping-hash','t')")
            .execute(&mut connection).await.unwrap();
        sqlx::query("UPDATE research_projects SET state='Locked',config_json=?,config_hash=?,locked_at='t' WHERE id='r'")
            .bind(&config).bind(&config_hash).execute(&mut connection).await.unwrap();

        ensure_field_guide_053(&mut connection).await.unwrap();
        let lock: (String,String,String,String,String,i64) = sqlx::query_as(
            "SELECT p.config_json, p.config_hash, c.condition_config_json, a.anonymous_session_id,
                    b.mapping_hash, g.is_archived
             FROM research_projects p
             JOIN research_conditions c ON c.research_project_id=p.id
             JOIN research_assignments a ON a.research_project_id=p.id
             JOIN blinding_mappings b ON b.condition_id=c.id AND b.anonymous_session_id=a.anonymous_session_id
             JOIN field_guide_versions g
                 ON g.id=json_extract(p.config_json,'$.conditions[0].fieldGuide.versionId')
                AND g.content=json_extract(p.config_json,'$.conditions[0].fieldGuide.content')
                AND g.content_sha256=json_extract(p.config_json,'$.conditions[0].fieldGuide.contentSha256')
             WHERE p.id='r' AND p.state='Locked' AND p.locked_at='t'",
        ).fetch_one(&mut connection).await.unwrap();
        assert_eq!(
            lock,
            (
                config.clone(),
                config_hash,
                config,
                "anonymous-1".into(),
                "fixture-mapping-hash".into(),
                1
            )
        );
        for tamper in [
            "UPDATE research_projects SET config_json='{}' WHERE id='r'",
            "UPDATE research_conditions SET condition_config_json='{}' WHERE id='c'",
            "UPDATE research_assignments SET execution_order=1 WHERE id='a'",
            "UPDATE blinding_mappings SET mapping_hash='changed' WHERE id='b'",
        ] {
            assert!(sqlx::query(tamper)
                .execute(&mut connection)
                .await
                .unwrap_err()
                .to_string()
                .contains("immutable"));
        }
    }

    #[tokio::test]
    async fn native_053_claim_keeps_historical_snapshot_and_rejects_drift() {
        use crate::dreaming_single_write::{execute, Operation};
        use serde_json::json;

        let mut connection = database_052().await;
        let pl = "Historyczna treść";
        let en = "Canonical frozen guide";
        let pl_sha = format!("{:x}", Sha256::digest(pl.as_bytes()));
        let en_sha = format!("{:x}", Sha256::digest(en.as_bytes()));
        insert_legacy_guide(&mut connection, "pl", pl, &pl_sha, "2026-01-01T00:00:00Z").await;
        insert_legacy_guide(&mut connection, "en", en, &en_sha, "2026-02-01T00:00:00Z").await;
        sqlx::raw_sql(
            r#"INSERT INTO workspaces(id,profile_id,name,kind,created_at,updated_at,last_opened_at)
                 VALUES ('w','p','Workspace','rv','t','t','t');
               INSERT INTO rv_sessions(id,workspace_id,profile_id,session_code,state,run_type,created_at,updated_at)
                 VALUES ('s','w','p','S','AwaitingReveal','automatic','t','t');
               INSERT INTO session_events(id,session_id,sequence_number,event_type,role,content,created_at)
                 VALUES ('e','s',1,'POST_REVEAL_ASSISTANT','assistant','review','t');
               INSERT INTO reveals(id,session_id,reveal_source,reveal_hash,accepted_at)
                 VALUES ('reveal','s','automatic_target','hash','t');
               UPDATE rv_sessions SET state='Completed', completed_at='t' WHERE id='s';
               INSERT INTO session_snapshots(id,session_id,snapshot_json,snapshot_hash,created_at)
                 VALUES ('f','s','{"sessionId":"s","profileId":"p","workspaceId":"w","sessionLanguage":"pl","modelRoute":"openrouter:m","viewerNotes":{"aiIdentityId":"v"}}','hash','t');"#,
        ).execute(&mut connection).await.unwrap();
        let frozen = json!({
            "version":1,"language":"pl","modelRoute":"openrouter:m","fieldGuideLanguage":"en",
            "fieldGuideVersionId":"en","viewerNotesVersionId":null,
            "sources":[{"sessionId":"s","eventId":"e","text":"review"}],
            "preparation":{
                "route":{"provider":"openrouter","providerConfigId":"pc","credentialFingerprint":"fp","modelId":"m"},
                "memory":{
                    "fieldGuide":{"versionId":"en","content":en,"sha256":en_sha,"capacityTokens":2048},
                    "viewerNotes":{"versionId":null,"capacityTokens":1024},
                    "guideBases":{"pl":"pl","en":"en"},
                    "guideHashes":{"pl":pl_sha,"en":en_sha}
                }
            }
        }).to_string();
        let frozen_sha = format!("{:x}", Sha256::digest(frozen.as_bytes()));
        let paused =
            json!({"phase":"paused","owner":null,"ownerEpoch":0,"expiresAt":0,"attempts":[]});
        for id in ["eligible", "changed"] {
            sqlx::query("INSERT INTO dreaming_runs VALUES (?,'p','v',0,?,?,'t',?)")
                .bind(id)
                .bind(&frozen)
                .bind(&frozen_sha)
                .bind(paused.to_string())
                .execute(&mut connection)
                .await
                .unwrap();
        }

        ensure_field_guide_053(&mut connection).await.unwrap();
        let mut tx = connection.begin().await.unwrap();
        let running = json!({"phase":"running","owner":"resume","ownerEpoch":1,
            "expiresAt":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64 + 20000,"attempts":[]});
        let claim = |id: &str| {
            vec![
                json!(running.to_string()),
                json!(id),
                json!("p"),
                json!("v"),
                json!(0),
            ]
        };
        assert_eq!(
            execute(&mut tx, Operation::ProgressV1, claim("eligible"))
                .await
                .unwrap(),
            1
        );
        sqlx::query(
            "UPDATE field_guide_settings SET capacity_tokens=4096 WHERE ai_identity_id='v'",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        assert!(execute(&mut tx, Operation::ProgressV1, claim("changed"))
            .await
            .unwrap_err()
            .contains("STALE_FIELD_GUIDE_BASE"));
        tx.commit().await.unwrap();
        let rows: Vec<(i64, String, String)> = sqlx::query_as(
            "SELECT revision,snapshot_json,snapshot_sha256 FROM dreaming_runs ORDER BY id",
        )
        .fetch_all(&mut connection)
        .await
        .unwrap();
        assert_eq!(
            rows,
            [
                (0, frozen.clone(), frozen_sha.clone()),
                (1, frozen, frozen_sha)
            ]
        );
    }

    #[tokio::test]
    async fn cutover_keeps_one_active_guide_and_preserves_the_other_in_history() {
        let mut connection = database_052().await;
        for (language, content, updated_at) in [
            ("pl", "Polski przewodnik", "2026-01-01T00:00:00Z"),
            ("en", "English field guide", "2026-02-01T00:00:00Z"),
        ] {
            let hash = format!("{:x}", Sha256::digest(content.as_bytes()));
            insert_legacy_guide(&mut connection, language, content, &hash, updated_at).await;
        }
        assert_eq!(
            ensure_field_guide_053(&mut connection).await.unwrap(),
            Startup053Result::Applied
        );
        assert_eq!(
            ensure_field_guide_053(&mut connection).await.unwrap(),
            Startup053Result::AlreadyApplied
        );

        let settings: Vec<String> =
            sqlx::query_scalar("SELECT active_version_id FROM field_guide_settings")
                .fetch_all(&mut connection)
                .await
                .unwrap();
        assert_eq!(settings, ["en"]);
        let guides: Vec<(String, String, i64)> =
            sqlx::query_as("SELECT id,content,is_archived FROM field_guide_versions ORDER BY id")
                .fetch_all(&mut connection)
                .await
                .unwrap();
        assert_eq!(
            guides,
            [
                ("en".into(), "English field guide".into(), 0),
                ("pl".into(), "Polski przewodnik".into(), 1),
            ]
        );
    }

    #[tokio::test]
    async fn cutover_rolls_back_if_a_legacy_content_hash_is_invalid() {
        let mut connection = database_052().await;
        insert_legacy_guide(
            &mut connection,
            "pl",
            "Corrupt guide",
            &"0".repeat(64),
            "2026-01-01T00:00:00Z",
        )
        .await;
        let error = ensure_field_guide_053(&mut connection).await.unwrap_err();
        assert!(error.contains("SHA-256"), "{error}");

        let version: i64 = sqlx::query_scalar("SELECT max(version) FROM _sqlx_migrations")
            .fetch_one(&mut connection)
            .await
            .unwrap();
        assert_eq!(version, 52);
        let guide: (String, String) =
            sqlx::query_as("SELECT language,content FROM field_guide_versions")
                .fetch_one(&mut connection)
                .await
                .unwrap();
        assert_eq!(guide, ("pl".into(), "Corrupt guide".into()));
    }
}
