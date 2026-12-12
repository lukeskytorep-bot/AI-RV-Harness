use serde_json::Value;
use sqlx::{Connection, Row, SqliteConnection};

use crate::migrations::{CURRENT_MIGRATION_VERSION, MIGRATION_SPECS};

// This fixture is intentionally inserted into the exact v0.7.13 schema-23 shape.
// It is NOT a public-v0.7.12 migration test. DATABASE-COMPATIBILITY-EPOCH-1 keeps
// migration versions 1..=20 behind the legacy compatibility gate.
const GREEN_V23_FIXTURE: &str = r#"
INSERT INTO profiles(id, display_name, default_viewer_system_prompt, created_at, updated_at)
VALUES ('profile-green', 'Green Profile', 'CUSTOM GREEN V23 VIEWER PROMPT', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z');
INSERT INTO workspaces(id, profile_id, name, created_at, updated_at, last_opened_at)
VALUES ('workspace-green', 'profile-green', 'Green Workspace', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z');
INSERT INTO chat_thread_groups(id, workspace_id, mode, title, created_at, updated_at)
VALUES ('group-green', 'workspace-green', 'conversation', 'Green Thread', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z');
INSERT INTO chat_threads(id, workspace_id, mode, title, created_at, updated_at, thread_group_id)
VALUES ('conversation-green', 'workspace-green', 'conversation', 'Green Conversation', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z', 'group-green');
INSERT INTO chat_messages(id, thread_id, role, content, created_at)
VALUES ('message-green', 'conversation-green', 'user', 'preserve me', '2026-09-16T00:00:00Z');
INSERT INTO targets(id, collection, title, reveal_text, created_at, updated_at)
VALUES ('target-green', 'user', 'Green Target', 'Reveal', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z');
INSERT INTO rv_sessions(id, workspace_id, profile_id, session_code, state, run_type, target_id, target_id_snapshot, created_at, updated_at)
VALUES ('session-green', 'workspace-green', 'profile-green', 'GREEN-001', 'Completed', 'automatic', 'target-green', 'target-green', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z');
INSERT INTO training_runs(id, run_number, status, record_json, created_at, updated_at)
VALUES ('training-green', 1, 'Completed', '{"name":"Green Training","sessionIds":["session-green"]}', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z');
INSERT INTO research_projects(id, workspace_id, name, template_type, state, config_json, config_hash, locked_at, created_at, updated_at)
VALUES ('research-green', 'workspace-green', 'Green Research', 'blind_series', 'Locked', '{}', 'hash', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z');
INSERT INTO research_conditions(id, research_project_id, condition_key, condition_config_json)
VALUES ('condition-green', 'research-green', 'A', '{}');
INSERT INTO research_assignments(id, research_project_id, anonymous_session_id, target_id, target_id_snapshot, execution_order, judge_order, status)
VALUES ('assignment-green', 'research-green', 'anon-green', 'target-green', 'target-green', 1, 1, 'pending');
INSERT INTO ai_identities(id, profile_id, credential_fingerprint, credential_display, provider_config_id, provider, normalized_base_url, model_id, model_route, model_display_name, role, first_used_at, last_used_at, created_at, updated_at)
VALUES ('ai-green', 'profile-green', 'fp', 'key-green', 'provider-config-green', 'openrouter', 'https://openrouter.ai/api/v1', 'model-green', 'openrouter:model-green', 'Model Green', 'viewer', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z');
INSERT INTO ai_note_settings(ai_identity_id, capacity_tokens, default_enabled, active_version_id, updated_at)
VALUES ('ai-green', 1024, 1, NULL, '2026-09-16T00:00:00Z');
INSERT INTO ai_note_reflection_runs(id, ai_identity_id, source_session_id, source_workspace_id, source_snapshot_json, reflection_packet_sha256, packet_json, attempt_count, status, created_at, completed_at)
VALUES ('reflection-green', 'ai-green', 'session-green', 'workspace-green', '{"schemaVersion":1,"sessionId":"session-green","sessionCode":"GREEN-001","workspaceId":"workspace-green","workspaceName":"Green Workspace","profileId":"profile-green","protocolId":"full_rcp","protocolVersion":"1.5a","sessionRunType":"automatic","capturedAt":"2026-09-16T00:00:00Z","trainingRunId":"training-green","trainingRunNumber":1,"trainingRunName":"Green Training"}', 'packet-sha', '{"protocolId":"full_rcp","protocolVersion":"1.5a","sessionRunType":"automatic"}', 1, 'UPDATE', '2026-09-16T00:00:00Z', '2026-09-16T00:00:00Z');
INSERT INTO ai_note_versions(id, ai_identity_id, version_number, content, content_sha256, estimated_tokens, estimator_version, capacity_tokens_at_creation, source_session_id, source_workspace_id, source_snapshot_json, protocol_id, session_run_type, change_summary, reflection_run_id, reflection_packet_sha256, model_route_snapshot, generation_settings_json, created_at)
VALUES ('note-green', 'ai-green', 1, 'green notes', 'note-sha', 10, 'conservative-char-v1', 1024, 'session-green', 'workspace-green', '{"schemaVersion":1,"sessionId":"session-green","sessionCode":"GREEN-001","workspaceId":"workspace-green","workspaceName":"Green Workspace","profileId":"profile-green","protocolId":"full_rcp","protocolVersion":"1.5a","sessionRunType":"automatic","capturedAt":"2026-09-16T00:00:00Z","trainingRunId":"training-green","trainingRunNumber":1,"trainingRunName":"Green Training"}', 'full_rcp', 'automatic', 'initial', 'reflection-green', 'packet-sha', 'openrouter:model-green', '{}', '2026-09-16T00:00:00Z');
UPDATE ai_note_settings SET active_version_id = 'note-green' WHERE ai_identity_id = 'ai-green';
INSERT INTO ai_note_activation_events(id, ai_identity_id, to_version_id, activation_source, workspace_id, source_session_id, created_at)
VALUES ('activation-green', 'ai-green', 'note-green', 'model_update', 'workspace-green', 'session-green', '2026-09-16T00:00:00Z');
"#;

async fn apply_sql(connection: &mut SqliteConnection, sql: &str) {
    sqlx::raw_sql(sql)
        .execute(connection)
        .await
        .expect("migration SQL should execute");
}

async fn foreign_key_violation_count(connection: &mut SqliteConnection) -> usize {
    sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(connection)
        .await
        .expect("foreign_key_check should execute")
        .len()
}

#[tokio::test]
async fn exact_green_v23_to_v24_preserves_existing_data_and_provenance() {
    let mut connection = SqliteConnection::connect("sqlite::memory:")
        .await
        .expect("in-memory SQLite should open");
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(&mut connection)
        .await
        .expect("foreign keys should be enabled");

    // Build the exact current-epoch schema used by the accepted green baseline.
    for migration in &MIGRATION_SPECS[..23] {
        apply_sql(&mut connection, migration.sql).await;
    }
    apply_sql(&mut connection, GREEN_V23_FIXTURE).await;
    assert_eq!(foreign_key_violation_count(&mut connection).await, 0);

    // VIEWER-LEARNING-1 upgrades only the accepted v0.7.13 schema 23 to 24.
    apply_sql(&mut connection, MIGRATION_SPECS[23].sql).await;

    let conversation = sqlx::query("SELECT title, thread_group_id FROM chat_threads WHERE id = 'conversation-green'")
        .fetch_one(&mut connection)
        .await
        .expect("green Conversation should survive the upgrade");
    assert_eq!(conversation.get::<String, _>("title"), "Green Conversation");
    assert_eq!(conversation.get::<Option<String>, _>("thread_group_id").as_deref(), Some("group-green"));

    let message = sqlx::query_scalar::<_, String>("SELECT content FROM chat_messages WHERE id = 'message-green'")
        .fetch_one(&mut connection)
        .await
        .expect("green message should survive the upgrade");
    assert_eq!(message, "preserve me");

    let note_snapshot = sqlx::query_scalar::<_, String>("SELECT source_snapshot_json FROM ai_note_versions WHERE id = 'note-green'")
        .fetch_one(&mut connection)
        .await
        .expect("Viewer Notes source snapshot should survive migration 024");
    let note_snapshot: Value = serde_json::from_str(&note_snapshot).expect("Viewer Notes source snapshot should be valid JSON");
    assert_eq!(note_snapshot.get("sessionId").and_then(Value::as_str), Some("session-green"));
    assert_eq!(note_snapshot.get("trainingRunId").and_then(Value::as_str), Some("training-green"));

    let legacy_baseline = sqlx::query("SELECT original_content, resolution_status, resolved_ai_identity_id, resolved_language FROM field_guide_legacy_baselines WHERE profile_id = 'profile-green'")
        .fetch_one(&mut connection)
        .await
        .expect("custom green v23 Viewer prompt should be preserved as a Field Guide legacy baseline");
    assert_eq!(legacy_baseline.get::<String, _>("original_content"), "CUSTOM GREEN V23 VIEWER PROMPT");
    assert_eq!(legacy_baseline.get::<String, _>("resolution_status"), "unresolved");
    assert!(legacy_baseline.get::<Option<String>, _>("resolved_ai_identity_id").is_none());
    assert!(legacy_baseline.get::<Option<String>, _>("resolved_language").is_none());

    let field_guide_versions = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM field_guide_versions")
        .fetch_one(&mut connection)
        .await
        .expect("Field Guide versions should be queryable");
    assert_eq!(field_guide_versions, 0, "migration 024 must not guess a Viewer identity or language");

    let purge_context_count = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM controlled_purge_context")
        .fetch_one(&mut connection)
        .await
        .expect("controlled purge context should remain available after migration 024");
    assert_eq!(purge_context_count, 0);

    let integrity = sqlx::query_scalar::<_, String>("PRAGMA integrity_check")
        .fetch_one(&mut connection)
        .await
        .expect("integrity_check should execute");
    assert_eq!(integrity, "ok");
    assert_eq!(foreign_key_violation_count(&mut connection).await, 0);
    assert_eq!(CURRENT_MIGRATION_VERSION, 52);
    assert_eq!(MIGRATION_SPECS.last().map(|migration| migration.version), Some(CURRENT_MIGRATION_VERSION));
}

#[tokio::test]
async fn exact_green_v24_to_v25_adds_provider_state_storage_without_mutating_existing_data() {
    let mut connection = SqliteConnection::connect("sqlite::memory:")
        .await
        .expect("in-memory SQLite should open");
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(&mut connection)
        .await
        .expect("foreign keys should be enabled");

    for migration in &MIGRATION_SPECS[..23] {
        apply_sql(&mut connection, migration.sql).await;
    }
    apply_sql(&mut connection, GREEN_V23_FIXTURE).await;
    apply_sql(&mut connection, MIGRATION_SPECS[23].sql).await;
    assert_eq!(foreign_key_violation_count(&mut connection).await, 0);

    let message_before = sqlx::query_scalar::<_, String>("SELECT content FROM chat_messages WHERE id = 'message-green'")
        .fetch_one(&mut connection)
        .await
        .expect("green message should exist before migration 025");
    apply_sql(&mut connection, MIGRATION_SPECS[24].sql).await;
    let message_after = sqlx::query_scalar::<_, String>("SELECT content FROM chat_messages WHERE id = 'message-green'")
        .fetch_one(&mut connection)
        .await
        .expect("green message should survive migration 025");
    assert_eq!(message_after, message_before);

    for table in ["chat_message_provider_state", "session_event_provider_state"] {
        let exists = sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .bind(table)
        .fetch_one(&mut connection)
        .await
        .expect("migration 025 table lookup should execute");
        assert_eq!(exists, 1, "migration 025 should create {table}");
    }

    sqlx::query("INSERT INTO chat_messages(id, thread_id, role, content, created_at) VALUES ('assistant-green', 'conversation-green', 'assistant', 'answer', '2026-09-24T00:00:00Z')")
        .execute(&mut connection)
        .await
        .expect("assistant message fixture should insert");
    sqlx::query("INSERT INTO session_events(id, session_id, sequence_number, event_type, role, content, metadata_json, created_at) VALUES ('event-green', 'session-green', 1, 'VIEWER_RESPONSE', 'assistant', 'answer', '{}', '2026-09-24T00:00:00Z')")
        .execute(&mut connection)
        .await
        .expect("session event fixture should insert");
    let payload = r#"{"schemaVersion":1,"transport":"openrouter","format":"openrouter-reasoning-details","replayFingerprint":{"transport":"openrouter"},"reasoningDetails":[]}"#;
    let fingerprint = r#"{"transport":"openrouter"}"#;
    let sha = "0".repeat(64);
    sqlx::query("INSERT INTO chat_message_provider_state(message_id, format, format_version, transport, replay_fingerprint_json, payload_json, payload_sha256, payload_size_bytes, created_at) VALUES ('assistant-green','openrouter-reasoning-details',1,'openrouter',?,?,?,?,'2026-09-24T00:00:00Z')")
        .bind(fingerprint)
        .bind(payload)
        .bind(&sha)
        .bind(payload.len() as i64)
        .execute(&mut connection)
        .await
        .expect("Conversation provider state fixture should insert");
    sqlx::query("INSERT INTO session_event_provider_state(session_event_id, format, format_version, transport, replay_fingerprint_json, payload_json, payload_sha256, payload_size_bytes, created_at) VALUES ('event-green','openrouter-reasoning-details',1,'openrouter',?,?,?,?,'2026-09-24T00:00:00Z')")
        .bind(fingerprint)
        .bind(payload)
        .bind(&sha)
        .bind(payload.len() as i64)
        .execute(&mut connection)
        .await
        .expect("Session provider state fixture should insert");

    sqlx::query("DELETE FROM chat_messages WHERE id = 'assistant-green'")
        .execute(&mut connection)
        .await
        .expect("assistant message should delete");
    sqlx::query("DELETE FROM session_events WHERE id = 'event-green'")
        .execute(&mut connection)
        .await
        .expect("session event should delete");
    let chat_state = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM chat_message_provider_state")
        .fetch_one(&mut connection)
        .await
        .expect("Conversation state count should query");
    let session_state = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM session_event_provider_state")
        .fetch_one(&mut connection)
        .await
        .expect("Session state count should query");
    assert_eq!(chat_state, 0, "Conversation provider state should cascade with its message");
    assert_eq!(session_state, 0, "Session provider state should cascade with its event");
    assert_eq!(foreign_key_violation_count(&mut connection).await, 0);
    assert_eq!(CURRENT_MIGRATION_VERSION, 52);
    assert_eq!(MIGRATION_SPECS.last().map(|migration| migration.version), Some(CURRENT_MIGRATION_VERSION));
}


#[tokio::test]
async fn exact_green_v25_to_v26_types_existing_workspaces_without_moving_history() {
    let mut connection = SqliteConnection::connect("sqlite::memory:").await.expect("in-memory SQLite should open");
    sqlx::query("PRAGMA foreign_keys = ON").execute(&mut connection).await.expect("foreign keys should be enabled");
    for migration in &MIGRATION_SPECS[..25] { apply_sql(&mut connection, migration.sql).await; }
    apply_sql(&mut connection, GREEN_V23_FIXTURE).await;
    let workspace_id_before = sqlx::query_scalar::<_, String>("SELECT id FROM workspaces WHERE id = 'workspace-green'").fetch_one(&mut connection).await.expect("green workspace should exist");
    apply_sql(&mut connection, MIGRATION_SPECS[25].sql).await;
    let row = sqlx::query("SELECT id, kind FROM workspaces WHERE id = 'workspace-green'").fetch_one(&mut connection).await.expect("green workspace should survive migration 026");
    assert_eq!(row.get::<String, _>("id"), workspace_id_before);
    assert_eq!(row.get::<String, _>("kind"), "legacy_combined");
    let message = sqlx::query_scalar::<_, String>("SELECT content FROM chat_messages WHERE id = 'message-green'").fetch_one(&mut connection).await.expect("green message should survive migration 026");
    assert_eq!(message, "preserve me");
    let integrity = sqlx::query_scalar::<_, String>("PRAGMA integrity_check").fetch_one(&mut connection).await.expect("integrity_check should execute");
    assert_eq!(integrity, "ok");
    assert_eq!(foreign_key_violation_count(&mut connection).await, 0);
    assert_eq!(CURRENT_MIGRATION_VERSION, 52);
}


#[tokio::test]
async fn exact_green_v26_to_v27_repairs_factory_classification_without_unlocking_history() {
    let mut connection = SqliteConnection::connect("sqlite::memory:")
        .await
        .expect("in-memory SQLite should open");
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(&mut connection)
        .await
        .expect("foreign keys should be enabled");

    for migration in &MIGRATION_SPECS[..26] {
        apply_sql(&mut connection, migration.sql).await;
    }

    sqlx::query("INSERT INTO profiles(id, display_name, created_at, updated_at) VALUES ('profile-v26', 'Profile v26', '2026-09-26T00:00:00Z', '2026-09-26T00:00:00Z')")
        .execute(&mut connection)
        .await
        .expect("profile fixture should insert");
    sqlx::query("INSERT INTO workspaces(id, profile_id, name, created_at, updated_at, last_opened_at, kind) VALUES ('workspace-v26', 'profile-v26', 'RV Workspace', '2026-09-26T00:00:00Z', '2026-09-26T00:00:00Z', '2026-09-26T00:00:00Z', 'rv')")
        .execute(&mut connection)
        .await
        .expect("workspace fixture should insert");

    let original_metadata = r#"{"origin":"bundled_factory_training_pack","packId":"factory-training-targets-84","category":"mountain_structure_contrast","categoryOrder":6,"subtype":"structure","sourceLegacyId":"target_0032.md"}"#;
    let original_title = "Historical factory target";
    let original_reveal = "Historical reveal must remain byte-identical";
    let original_hash = "historical-content-hash";
    sqlx::query(
        "INSERT INTO targets(id, collection, title, reveal_text, tags_json, source_metadata_json, content_hash, created_at, updated_at) VALUES (?, 'training', ?, ?, '[\"factory-training\",\"mountain_structure_contrast\",\"structure\"]', ?, ?, '2026-09-26T00:00:00Z', '2026-09-26T00:00:00Z')",
    )
    .bind("factory_training_01_06")
    .bind(original_title)
    .bind(original_reveal)
    .bind(original_metadata)
    .bind(original_hash)
    .execute(&mut connection)
    .await
    .expect("historical factory target should insert");

    sqlx::query("INSERT INTO target_usage(id, target_id, profile_id, session_id, used_at) VALUES ('usage-v26', 'factory_training_01_06', 'profile-v26', 'session-v26', '2026-09-26T00:00:01Z')")
        .execute(&mut connection)
        .await
        .expect("target usage fixture should insert");
    sqlx::query("INSERT INTO rv_sessions(id, workspace_id, profile_id, session_code, state, run_type, target_id, target_id_snapshot, created_at, updated_at) VALUES ('session-v26', 'workspace-v26', 'profile-v26', 'V26-001', 'Completed', 'automatic', 'factory_training_01_06', 'factory_training_01_06', '2026-09-26T00:00:01Z', '2026-09-26T00:00:01Z')")
        .execute(&mut connection)
        .await
        .expect("historical RV Session fixture should insert");

    let usage_before = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM target_usage WHERE target_id = 'factory_training_01_06'")
        .fetch_one(&mut connection)
        .await
        .expect("usage count should query");
    let session_before = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM rv_sessions WHERE target_id = 'factory_training_01_06'")
        .fetch_one(&mut connection)
        .await
        .expect("session count should query");

    apply_sql(&mut connection, MIGRATION_SPECS[26].sql).await;

    let row = sqlx::query("SELECT id, title, reveal_text, source_metadata_json, content_hash, created_at, updated_at FROM targets WHERE id = 'factory_training_01_06'")
        .fetch_one(&mut connection)
        .await
        .expect("upgraded factory target should remain readable");
    assert_eq!(row.get::<String, _>("id"), "factory_training_01_06");
    assert_eq!(row.get::<String, _>("title"), original_title);
    assert_eq!(row.get::<String, _>("reveal_text"), original_reveal);
    assert_eq!(row.get::<String, _>("content_hash"), original_hash);
    assert_eq!(row.get::<String, _>("created_at"), "2026-09-26T00:00:00Z");
    assert_eq!(row.get::<String, _>("updated_at"), "2026-09-26T00:00:00Z");

    let metadata: Value = serde_json::from_str(&row.get::<String, _>("source_metadata_json"))
        .expect("upgraded metadata should remain valid JSON");
    assert_eq!(metadata["origin"], "bundled_factory_training_pack");
    assert_eq!(metadata["packId"], "factory-training-targets-84");
    assert_eq!(metadata["sourceLegacyId"], "target_0032.md");
    assert_eq!(metadata["category"], "structures");
    assert_eq!(metadata["categoryOrder"], 2);
    assert_eq!(metadata["subtype"], "structure");

    let usage_after = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM target_usage WHERE target_id = 'factory_training_01_06'")
        .fetch_one(&mut connection)
        .await
        .expect("usage count should remain queryable");
    let session_after = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM rv_sessions WHERE target_id = 'factory_training_01_06'")
        .fetch_one(&mut connection)
        .await
        .expect("session count should remain queryable");
    assert_eq!(usage_after, usage_before);
    assert_eq!(session_after, session_before);

    let error = sqlx::query("UPDATE targets SET source_metadata_json = ? WHERE id = 'factory_training_01_06'")
        .bind(r#"{"category":"changed-after-upgrade"}"#)
        .execute(&mut connection)
        .await
        .expect_err("migration 027 must restore immutable target UPDATE guards");
    let database_error = error.as_database_error().expect("SQLite should return a database error");
    assert_eq!(database_error.code().as_deref(), Some("1811"));
    assert!(
        database_error.message().contains("used targets are locked")
            || database_error.message().contains("training targets are read-only"),
        "unexpected trigger message: {}",
        database_error.message(),
    );

    let integrity = sqlx::query_scalar::<_, String>("PRAGMA integrity_check")
        .fetch_one(&mut connection)
        .await
        .expect("integrity_check should execute");
    assert_eq!(integrity, "ok");
    assert_eq!(foreign_key_violation_count(&mut connection).await, 0);
    assert_eq!(CURRENT_MIGRATION_VERSION, 52);
    assert_eq!(MIGRATION_SPECS.last().map(|migration| migration.version), Some(CURRENT_MIGRATION_VERSION));
}

#[tokio::test]
async fn exact_green_v27_to_v28_adds_telepathic_exchange_storage_without_moving_existing_data() {
    let mut connection = SqliteConnection::connect("sqlite::memory:")
        .await
        .expect("in-memory SQLite should open");
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(&mut connection)
        .await
        .expect("foreign keys should be enabled");

    for migration in &MIGRATION_SPECS[..23] {
        apply_sql(&mut connection, migration.sql).await;
    }
    apply_sql(&mut connection, GREEN_V23_FIXTURE).await;
    for migration in &MIGRATION_SPECS[23..27] {
        apply_sql(&mut connection, migration.sql).await;
    }

    let message_before = sqlx::query_scalar::<_, String>("SELECT content FROM chat_messages WHERE id = 'message-green'")
        .fetch_one(&mut connection)
        .await
        .expect("green message should exist before migration 028");
    let workspace_before = sqlx::query_scalar::<_, String>("SELECT id FROM workspaces WHERE id = 'workspace-green'")
        .fetch_one(&mut connection)
        .await
        .expect("green workspace should exist before migration 028");

    apply_sql(&mut connection, MIGRATION_SPECS[27].sql).await;

    let message_after = sqlx::query_scalar::<_, String>("SELECT content FROM chat_messages WHERE id = 'message-green'")
        .fetch_one(&mut connection)
        .await
        .expect("green message should survive migration 028");
    let workspace_after = sqlx::query_scalar::<_, String>("SELECT id FROM workspaces WHERE id = 'workspace-green'")
        .fetch_one(&mut connection)
        .await
        .expect("green workspace should survive migration 028");
    assert_eq!(message_after, message_before);
    assert_eq!(workspace_after, workspace_before);

    for table in [
        "telepathic_series",
        "telepathic_participants",
        "telepathic_rounds",
        "telepathic_targets",
        "telepathic_blind_submissions",
        "telepathic_reflections",
        "telepathic_provider_calls",
    ] {
        let query = format!("SELECT COUNT(*) FROM {table}");
        let count = sqlx::query_scalar::<_, i64>(&query)
            .fetch_one(&mut connection)
            .await
            .expect("telepathic exchange table should be queryable");
        assert_eq!(count, 0, "migration 028 must not synthesize telepathic exchange data");
    }

    let integrity = sqlx::query_scalar::<_, String>("PRAGMA integrity_check")
        .fetch_one(&mut connection)
        .await
        .expect("integrity_check should execute");
    assert_eq!(integrity, "ok");
    assert_eq!(foreign_key_violation_count(&mut connection).await, 0);
    assert_eq!(CURRENT_MIGRATION_VERSION, 52);
    assert_eq!(MIGRATION_SPECS.last().map(|migration| migration.version), Some(CURRENT_MIGRATION_VERSION));
}


#[tokio::test]
async fn exact_green_v28_to_v29_adds_cross_instance_telepathic_run_lease_without_moving_series_data() {
    let mut connection = SqliteConnection::connect("sqlite::memory:")
        .await
        .expect("in-memory SQLite should open");
    sqlx::query("PRAGMA foreign_keys = ON").execute(&mut connection).await.expect("foreign keys should be enabled");
    for migration in &MIGRATION_SPECS[..28] { apply_sql(&mut connection, migration.sql).await; }

    sqlx::query("INSERT INTO profiles (id,display_name,created_at,updated_at) VALUES ('p-lease','P','2026-10-07T00:00:00Z','2026-10-07T00:00:00Z')")
        .execute(&mut connection).await.expect("profile insert");
    sqlx::query("INSERT INTO workspaces (id,profile_id,name,kind,created_at,updated_at,last_opened_at) VALUES ('w-lease','p-lease','W','conversation','2026-10-07T00:00:00Z','2026-10-07T00:00:00Z','2026-10-07T00:00:00Z')")
        .execute(&mut connection).await.expect("workspace insert");
    sqlx::query("INSERT INTO telepathic_series (id,series_workspace_id,mode,language,status,current_round_index,config_json,plan_json,created_at,updated_at) VALUES ('s-lease','w-lease','conversation_exchange','en','ready',0,'{}','{}','2026-10-07T00:00:00Z','2026-10-07T00:00:00Z')")
        .execute(&mut connection).await.expect("series insert");

    apply_sql(&mut connection, MIGRATION_SPECS[28].sql).await;
    let row = sqlx::query_as::<_, (Option<String>, Option<String>, i64)>("SELECT run_lease_owner,run_lease_expires_at,run_lease_version FROM telepathic_series WHERE id='s-lease'")
        .fetch_one(&mut connection).await.expect("lease columns should exist");
    assert_eq!(row, (None, None, 0));
    let integrity = sqlx::query_scalar::<_, String>("PRAGMA integrity_check").fetch_one(&mut connection).await.expect("integrity");
    assert_eq!(integrity, "ok");
    assert_eq!(foreign_key_violation_count(&mut connection).await, 0);
    assert_eq!(CURRENT_MIGRATION_VERSION, 52);
    assert_eq!(MIGRATION_SPECS.last().map(|migration| migration.version), Some(CURRENT_MIGRATION_VERSION));
}

#[tokio::test]
async fn exact_green_v30_to_v31_adds_post_reveal_review_lease_without_moving_session_data() {
    let mut connection = SqliteConnection::connect("sqlite::memory:")
        .await
        .expect("in-memory SQLite should open");
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(&mut connection).await.expect("foreign keys should be enabled");
    for migration in &MIGRATION_SPECS[..30] {
        apply_sql(&mut connection, migration.sql).await;
    }

    sqlx::query("INSERT INTO profiles (id,display_name,created_at,updated_at) VALUES ('p-review','P','2026-10-07T00:00:00Z','2026-10-07T00:00:00Z')")
        .execute(&mut connection).await.expect("profile insert");
    sqlx::query("INSERT INTO workspaces (id,profile_id,name,kind,created_at,updated_at,last_opened_at) VALUES ('w-review','p-review','W','rv','2026-10-07T00:00:00Z','2026-10-07T00:00:00Z','2026-10-07T00:00:00Z')")
        .execute(&mut connection).await.expect("workspace insert");
    sqlx::query("INSERT INTO rv_sessions (id,workspace_id,profile_id,session_code,state,run_type,pre_reveal_transcript,post_reveal_transcript,created_at,updated_at) VALUES ('s-review','w-review','p-review','RV-1','Revealed','automatic','','existing review text','2026-10-07T00:00:00Z','2026-10-07T00:00:00Z')")
        .execute(&mut connection).await.expect("session insert");

    apply_sql(&mut connection, MIGRATION_SPECS[30].sql).await;
    let row = sqlx::query_as::<_, (String, Option<String>, Option<String>, i64)>(
        "SELECT post_reveal_transcript,post_reveal_review_lease_owner,post_reveal_review_lease_expires_at,post_reveal_review_lease_version FROM rv_sessions WHERE id='s-review'"
    ).fetch_one(&mut connection).await.expect("post-Reveal review lease columns should exist");
    assert_eq!(row, ("existing review text".to_string(), None, None, 0));

    let integrity = sqlx::query_scalar::<_, String>("PRAGMA integrity_check")
        .fetch_one(&mut connection).await.expect("integrity");
    assert_eq!(integrity, "ok");
    assert_eq!(foreign_key_violation_count(&mut connection).await, 0);
    assert_eq!(CURRENT_MIGRATION_VERSION, 52);
    assert_eq!(MIGRATION_SPECS.last().map(|migration| migration.version), Some(CURRENT_MIGRATION_VERSION));
}


#[tokio::test]
async fn exact_green_v31_to_v32_adds_openrouter_sampling_profile_defaults_without_mutating_existing_profile_values() {
    let mut connection = SqliteConnection::connect("sqlite::memory:")
        .await
        .expect("in-memory SQLite should open");
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(&mut connection).await.expect("foreign keys should be enabled");
    for migration in &MIGRATION_SPECS[..31] {
        apply_sql(&mut connection, migration.sql).await;
    }

    sqlx::query("INSERT INTO profiles (id,display_name,default_viewer_model_id,default_viewer_temperature,created_at,updated_at) VALUES ('p-sampling','P','model-a',0.7,'2026-10-17T00:00:00Z','2026-10-17T00:00:00Z')")
        .execute(&mut connection).await.expect("legacy profile insert");

    apply_sql(&mut connection, MIGRATION_SPECS[31].sql).await;
    let row = sqlx::query_as::<_, (String, f64, i64, Option<f64>, Option<i64>, Option<i64>)>(
        "SELECT default_viewer_model_id,default_viewer_temperature,default_viewer_sampling_enabled,default_viewer_top_p,default_viewer_top_k,default_viewer_seed FROM profiles WHERE id='p-sampling'"
    ).fetch_one(&mut connection).await.expect("sampling columns should exist");
    assert_eq!(row, ("model-a".to_string(), 0.7, 0, None, None, None));

    let integrity = sqlx::query_scalar::<_, String>("PRAGMA integrity_check")
        .fetch_one(&mut connection).await.expect("integrity");
    assert_eq!(integrity, "ok");
    assert_eq!(foreign_key_violation_count(&mut connection).await, 0);
    assert_eq!(CURRENT_MIGRATION_VERSION, 52);
    assert_eq!(MIGRATION_SPECS.last().map(|migration| migration.version), Some(CURRENT_MIGRATION_VERSION));
}


#[tokio::test]
async fn exact_green_v32_to_v33_adds_custom_temperature_mode_without_mutating_legacy_temperature() {
    let mut connection = SqliteConnection::connect("sqlite::memory:").await.expect("in-memory SQLite should open");
    sqlx::query("PRAGMA foreign_keys = ON").execute(&mut connection).await.expect("foreign keys should be enabled");
    for migration in &MIGRATION_SPECS[..32] { apply_sql(&mut connection, migration.sql).await; }
    sqlx::query("INSERT INTO profiles (id,display_name,default_viewer_model_id,default_viewer_temperature,created_at,updated_at) VALUES ('p-custom-temp','P','model-a',0.2,'2026-10-19T00:00:00Z','2026-10-19T00:00:00Z')").execute(&mut connection).await.expect("legacy profile insert");
    apply_sql(&mut connection, MIGRATION_SPECS[32].sql).await;
    let row = sqlx::query_as::<_, (f64, Option<String>)>("SELECT default_viewer_temperature,default_viewer_custom_temperature_mode FROM profiles WHERE id='p-custom-temp'").fetch_one(&mut connection).await.expect("custom temperature column should exist");
    assert_eq!(row, (0.2, None));
    let integrity = sqlx::query_scalar::<_, String>("PRAGMA integrity_check").fetch_one(&mut connection).await.expect("integrity");
    assert_eq!(integrity, "ok");
    assert_eq!(foreign_key_violation_count(&mut connection).await, 0);
    assert_eq!(CURRENT_MIGRATION_VERSION, 52);
}


#[tokio::test]
async fn exact_green_v33_to_v34_adds_custom_reasoning_mode_without_mutating_existing_reasoning() {
    let mut connection = SqliteConnection::connect("sqlite::memory:").await.expect("in-memory SQLite should open");
    sqlx::query("PRAGMA foreign_keys = ON").execute(&mut connection).await.expect("foreign keys should be enabled");
    for migration in &MIGRATION_SPECS[..33] { apply_sql(&mut connection, migration.sql).await; }
    sqlx::query("INSERT INTO profiles (id,display_name,default_viewer_reasoning_effort,created_at,updated_at) VALUES ('p-custom-reason','P','high','2026-10-19T00:00:00Z','2026-10-19T00:00:00Z')").execute(&mut connection).await.expect("legacy profile insert");
    apply_sql(&mut connection, MIGRATION_SPECS[33].sql).await;
    let row = sqlx::query_as::<_, (String, Option<String>)>("SELECT default_viewer_reasoning_effort,default_viewer_custom_reasoning_mode FROM profiles WHERE id='p-custom-reason'").fetch_one(&mut connection).await.expect("custom reasoning column should exist");
    assert_eq!(row, ("high".to_string(), None));
    let integrity = sqlx::query_scalar::<_, String>("PRAGMA integrity_check").fetch_one(&mut connection).await.expect("integrity");
    assert_eq!(integrity, "ok");
    assert_eq!(foreign_key_violation_count(&mut connection).await, 0);
    assert_eq!(CURRENT_MIGRATION_VERSION, 52);
}
#[tokio::test]
async fn exact_green_v34_to_v35_preserves_memory_and_adds_disabled_keyless_identity() {
    let mut connection=SqliteConnection::connect("sqlite::memory:").await.unwrap();
    apply_sql(&mut connection,"PRAGMA foreign_keys=ON").await;
    for migration in &MIGRATION_SPECS[..23] { apply_sql(&mut connection,migration.sql).await; }
    apply_sql(&mut connection,GREEN_V23_FIXTURE).await;
    for migration in &MIGRATION_SPECS[23..34] { apply_sql(&mut connection,migration.sql).await; }
    let before:Vec<(String,String,String)>=sqlx::query_as("SELECT id,content,source_snapshot_json FROM ai_note_versions ORDER BY id").fetch_all(&mut connection).await.unwrap();
    let fingerprint:String=sqlx::query_scalar("SELECT credential_fingerprint FROM ai_identities WHERE id='ai-green'").fetch_one(&mut connection).await.unwrap();
    apply_sql(&mut connection,"BEGIN IMMEDIATE").await;
    apply_sql(&mut connection,MIGRATION_SPECS[34].sql).await;
    apply_sql(&mut connection,"COMMIT").await;
    let after:Vec<(String,String,String)>=sqlx::query_as("SELECT id,content,source_snapshot_json FROM ai_note_versions ORDER BY id").fetch_all(&mut connection).await.unwrap();
    assert_eq!(before,after);
    assert_eq!(fingerprint,sqlx::query_scalar::<_,String>("SELECT credential_fingerprint FROM ai_identities WHERE id='ai-green'").fetch_one(&mut connection).await.unwrap());
    assert_eq!(sqlx::query_scalar::<_,String>("SELECT config_hash FROM research_projects WHERE id='research-green'").fetch_one(&mut connection).await.unwrap(),"hash");
    apply_sql(&mut connection,"INSERT INTO provider_configs(id,provider,label,base_url,enabled,created_at,updated_at,auth_mode,connection_identity_id,connection_revision) VALUES('pending','ollama_native','Local','http://localhost:11434',0,'t','t','none','connection-identity',1)").await;
    assert_eq!(sqlx::query_scalar::<_,Option<String>>("SELECT credential_id FROM provider_configs WHERE id='pending'").fetch_one(&mut connection).await.unwrap(),None);
    assert!(sqlx::query("UPDATE provider_configs SET enabled=1 WHERE id='pending'").execute(&mut connection).await.is_err());
    assert!(sqlx::query("UPDATE ai_note_versions SET content='bad' WHERE id='note-green'").execute(&mut connection).await.is_err());
    assert_eq!(foreign_key_violation_count(&mut connection).await,0);
    assert_eq!(sqlx::query_scalar::<_,String>("PRAGMA integrity_check").fetch_one(&mut connection).await.unwrap(),"ok");
    assert_eq!(CURRENT_MIGRATION_VERSION, 52);
}

#[tokio::test]
async fn exact_green_v37_to_v38_defaults_legacy_profiles_and_validates_target_code_mode() {
    let mut connection = SqliteConnection::connect("sqlite::memory:").await.unwrap();
    for migration in &MIGRATION_SPECS[..37] { apply_sql(&mut connection, migration.sql).await; }
    apply_sql(&mut connection, "INSERT INTO profiles(id,display_name,created_at,updated_at) VALUES('legacy','Legacy','t','t')").await;
    apply_sql(&mut connection, MIGRATION_SPECS[37].sql).await;
    assert_eq!(sqlx::query_scalar::<_,String>("SELECT target_code_mode FROM profiles WHERE id='legacy'").fetch_one(&mut connection).await.unwrap(), "with_code");
    apply_sql(&mut connection, "UPDATE profiles SET target_code_mode='without_code' WHERE id='legacy'").await;
    assert!(sqlx::query("UPDATE profiles SET target_code_mode='invalid'").execute(&mut connection).await.is_err());
    assert!(sqlx::query("UPDATE profiles SET target_code_mode=NULL").execute(&mut connection).await.is_err());
    assert_eq!(sqlx::query_scalar::<_,String>("SELECT target_code_mode FROM profiles WHERE id='legacy'").fetch_one(&mut connection).await.unwrap(), "without_code");
    assert_eq!(sqlx::query_scalar::<_,String>("PRAGMA integrity_check").fetch_one(&mut connection).await.unwrap(), "ok");
    assert_eq!(foreign_key_violation_count(&mut connection).await, 0);
}
