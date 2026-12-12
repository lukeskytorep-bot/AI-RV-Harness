use serde::{Deserialize, Serialize};
use serde_json::{Map as JsonMap, Value as JsonValue};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteConnection, SqliteRow},
    Column, Connection, Row, Sqlite, Transaction, TypeInfo, ValueRef,
};
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

const DATABASE_URL: &str = "sqlite:rv_harness.db";
const MAX_TRANSACTION_STATEMENTS: usize = 5_000;

#[derive(Debug, Clone, Copy, Deserialize)]
pub enum DatabaseWriteOperation {
    #[serde(rename = "native_connection_create")]
    NativeConnectionCreate,
    #[serde(rename = "native_connection_bind")]
    NativeConnectionBind,
    #[serde(rename = "native_connection_identity")]
    NativeConnectionIdentity,

    #[serde(rename = "ai_center_update_ai_identities_01")]
    AiCenterUpdateAiIdentities01,
    #[serde(rename = "ai_center_insert_ai_identities_01")]
    AiCenterInsertAiIdentities01,
    #[serde(rename = "ai_center_insert_ai_note_settings_01")]
    AiCenterInsertAiNoteSettings01,
    #[serde(rename = "ai_center_update_ai_note_settings_01")]
    AiCenterUpdateAiNoteSettings01,
    #[serde(rename = "ai_center_update_ai_note_settings_02")]
    AiCenterUpdateAiNoteSettings02,
    #[serde(rename = "ai_center_insert_ai_note_reflection_runs_01")]
    AiCenterInsertAiNoteReflectionRuns01,
    #[serde(rename = "ai_center_update_ai_note_reflection_runs_01")]
    AiCenterUpdateAiNoteReflectionRuns01,
    #[serde(rename = "ai_center_update_ai_note_reflection_runs_02")]
    AiCenterUpdateAiNoteReflectionRuns02,
    #[serde(rename = "ai_center_insert_ai_note_versions_01")]
    AiCenterInsertAiNoteVersions01,
    #[serde(rename = "ai_center_insert_ai_note_activation_events_01")]
    AiCenterInsertAiNoteActivationEvents01,
    #[serde(rename = "ai_center_update_ai_note_settings_03")]
    AiCenterUpdateAiNoteSettings03,
    #[serde(rename = "ai_center_update_ai_note_reflection_runs_03")]
    AiCenterUpdateAiNoteReflectionRuns03,
    #[serde(rename = "ai_center_update_ai_note_reflection_runs_04")]
    AiCenterUpdateAiNoteReflectionRuns04,
    #[serde(rename = "ai_center_insert_ai_note_activation_events_02")]
    AiCenterInsertAiNoteActivationEvents02,
    #[serde(rename = "ai_center_update_ai_note_versions_01")]
    AiCenterUpdateAiNoteVersions01,
    #[serde(rename = "ai_center_update_ai_note_reflection_runs_05")]
    AiCenterUpdateAiNoteReflectionRuns05,
    #[serde(rename = "ai_center_update_ai_note_activation_events_01")]
    AiCenterUpdateAiNoteActivationEvents01,
    #[serde(rename = "ai_center_update_ai_note_versions_02")]
    AiCenterUpdateAiNoteVersions02,
    #[serde(rename = "ai_center_update_ai_note_reflection_runs_06")]
    AiCenterUpdateAiNoteReflectionRuns06,
    #[serde(rename = "ai_center_update_ai_note_reflection_runs_07")]
    AiCenterUpdateAiNoteReflectionRuns07,
    #[serde(rename = "ai_center_update_ai_note_activation_events_02")]
    AiCenterUpdateAiNoteActivationEvents02,
    #[serde(rename = "field_guide_insert_settings_01")]
    FieldGuideInsertSettings01,
    #[serde(rename = "field_guide_insert_versions_01")]
    FieldGuideInsertVersions01,
    #[serde(rename = "field_guide_insert_activation_events_01")]
    FieldGuideInsertActivationEvents01,
    #[serde(rename = "field_guide_update_settings_01")]
    FieldGuideUpdateSettings01,
    #[serde(rename = "field_guide_update_legacy_baselines_01")]
    FieldGuideUpdateLegacyBaselines01,
    #[serde(rename = "field_guide_update_settings_02")]
    FieldGuideUpdateSettings02,
    #[serde(rename = "export_insert_exports_01")]
    ExportInsertExports01,
    #[serde(rename = "judge_insert_judge_runs_01")]
    JudgeInsertJudgeRuns01,
    #[serde(rename = "judge_insert_judge_scores_01")]
    JudgeInsertJudgeScores01,
    #[serde(rename = "monitor_insert_monitor_runs_01")]
    MonitorInsertMonitorRuns01,
    #[serde(rename = "monitor_insert_monitor_interventions_01")]
    MonitorInsertMonitorInterventions01,
    #[serde(rename = "profiles_insert_profiles_01")]
    ProfilesInsertProfiles01,
    #[serde(rename = "profiles_update_profiles_01")]
    ProfilesUpdateProfiles01,
    #[serde(rename = "profiles_update_profiles_02")]
    ProfilesUpdateProfiles02,
    #[serde(rename = "profiles_update_profiles_03")]
    ProfilesUpdateProfiles03,
    #[serde(rename = "profiles_update_profiles_04")]
    ProfilesUpdateProfiles04,
    #[serde(rename = "research_insert_research_projects_01")]
    ResearchInsertResearchProjects01,
    #[serde(rename = "research_update_research_projects_01")]
    ResearchUpdateResearchProjects01,
    #[serde(rename = "research_update_research_projects_02")]
    ResearchUpdateResearchProjects02,
    #[serde(rename = "research_update_research_projects_03")]
    ResearchUpdateResearchProjects03,
    #[serde(rename = "research_insert_research_conditions_01")]
    ResearchInsertResearchConditions01,
    #[serde(rename = "research_insert_research_assignments_01")]
    ResearchInsertResearchAssignments01,
    #[serde(rename = "research_insert_blinding_mappings_01")]
    ResearchInsertBlindingMappings01,
    #[serde(rename = "research_update_research_projects_04")]
    ResearchUpdateResearchProjects04,
    #[serde(rename = "research_update_research_assignments_01")]
    ResearchUpdateResearchAssignments01,
    #[serde(rename = "research_insert_research_results_01")]
    ResearchInsertResearchResults01,
    #[serde(rename = "sessions_insert_rv_sessions_01")]
    SessionsInsertRvSessions01,
    #[serde(rename = "sessions_update_rv_sessions_01")]
    SessionsUpdateRvSessions01,
    #[serde(rename = "sessions_update_rv_sessions_02")]
    SessionsUpdateRvSessions02,
    #[serde(rename = "sessions_insert_session_events_01")]
    SessionsInsertSessionEvents01,
    #[serde(rename = "sessions_update_rv_sessions_03")]
    SessionsUpdateRvSessions03,
    #[serde(rename = "sessions_insert_session_snapshots_01")]
    SessionsInsertSessionSnapshots01,
    #[serde(rename = "sessions_update_rv_sessions_04")]
    SessionsUpdateRvSessions04,
    #[serde(rename = "sessions_insert_reveals_01")]
    SessionsInsertReveals01,
    #[serde(rename = "sessions_update_rv_sessions_05")]
    SessionsUpdateRvSessions05,
    #[serde(rename = "sessions_update_rv_sessions_06")]
    SessionsUpdateRvSessions06,
    #[serde(rename = "sessions_acquire_post_reveal_review_lease_01")]
    SessionsAcquirePostRevealReviewLease01,
    #[serde(rename = "sessions_renew_post_reveal_review_lease_01")]
    SessionsRenewPostRevealReviewLease01,
    #[serde(rename = "sessions_release_post_reveal_review_lease_01")]
    SessionsReleasePostRevealReviewLease01,
    #[serde(rename = "sessions_insert_target_clarifications_01")]
    SessionsInsertTargetClarifications01,
    #[serde(rename = "settings_models_insert_app_settings_01")]
    SettingsModelsInsertAppSettings01,
    #[serde(rename = "settings_models_delete_app_settings_01")]
    SettingsModelsDeleteAppSettings01,
    #[serde(rename = "settings_models_insert_credentials_metadata_01")]
    SettingsModelsInsertCredentialsMetadata01,
    #[serde(rename = "settings_models_insert_provider_configs_01")]
    SettingsModelsInsertProviderConfigs01,
    #[serde(rename = "settings_models_update_provider_configs_01")]
    SettingsModelsUpdateProviderConfigs01,
    #[serde(rename = "settings_models_update_credentials_metadata_01")]
    SettingsModelsUpdateCredentialsMetadata01,
    #[serde(rename = "settings_models_update_profiles_01")]
    SettingsModelsUpdateProfiles01,
    #[serde(rename = "settings_models_delete_provider_configs_01")]
    SettingsModelsDeleteProviderConfigs01,
    #[serde(rename = "settings_models_delete_credentials_metadata_01")]
    SettingsModelsDeleteCredentialsMetadata01,
    #[serde(rename = "settings_models_update_provider_configs_02")]
    SettingsModelsUpdateProviderConfigs02,
    #[serde(rename = "settings_models_delete_model_registry_01")]
    SettingsModelsDeleteModelRegistry01,
    #[serde(rename = "settings_models_insert_model_registry_01")]
    SettingsModelsInsertModelRegistry01,
    #[serde(rename = "settings_models_update_model_registry_01")]
    SettingsModelsUpdateModelRegistry01,
    #[serde(rename = "settings_models_delete_model_registry_02")]
    SettingsModelsDeleteModelRegistry02,
    #[serde(rename = "targets_insert_targets_01")]
    TargetsInsertTargets01,
    #[serde(rename = "targets_update_targets_01")]
    TargetsUpdateTargets01,
    #[serde(rename = "targets_update_targets_02")]
    TargetsUpdateTargets02,
    #[serde(rename = "targets_update_targets_03")]
    TargetsUpdateTargets03,
    #[serde(rename = "targets_update_targets_04")]
    TargetsUpdateTargets04,
    #[serde(rename = "targets_insert_target_usage_01")]
    TargetsInsertTargetUsage01,
    #[serde(rename = "training_insert_training_runs_01")]
    TrainingInsertTrainingRuns01,
    #[serde(rename = "training_update_training_runs_01")]
    TrainingUpdateTrainingRuns01,
    #[serde(rename = "training_update_training_runs_02")]
    TrainingUpdateTrainingRuns02,
    #[serde(rename = "training_update_training_runs_03")]
    TrainingUpdateTrainingRuns03,
    #[serde(rename = "training_update_training_runs_04")]
    TrainingUpdateTrainingRuns04,
    #[serde(rename = "training_update_training_runs_05")]
    TrainingUpdateTrainingRuns05,
    #[serde(rename = "telepathic_upsert_series_01")]
    TelepathicUpsertSeries01,
    #[serde(rename = "telepathic_upsert_participant_01")]
    TelepathicUpsertParticipant01,
    #[serde(rename = "telepathic_upsert_round_01")]
    TelepathicUpsertRound01,
    #[serde(rename = "telepathic_insert_target_01")]
    TelepathicInsertTarget01,
    #[serde(rename = "telepathic_advance_target_01")]
    TelepathicAdvanceTarget01,
    #[serde(rename = "telepathic_upsert_blind_01")]
    TelepathicUpsertBlind01,
    #[serde(rename = "telepathic_upsert_reflection_01")]
    TelepathicUpsertReflection01,
    #[serde(rename = "telepathic_upsert_call_01")]
    TelepathicUpsertCall01,
    #[serde(rename = "telepathic_acquire_series_lease_01")]
    TelepathicAcquireSeriesLease01,
    #[serde(rename = "telepathic_renew_series_lease_01")]
    TelepathicRenewSeriesLease01,
    #[serde(rename = "telepathic_release_series_lease_01")]
    TelepathicReleaseSeriesLease01,
    #[serde(rename = "workspaces_conversations_insert_workspaces_01")]
    WorkspacesConversationsInsertWorkspaces01,
    #[serde(rename = "workspaces_conversations_update_workspaces_01")]
    WorkspacesConversationsUpdateWorkspaces01,
    #[serde(rename = "workspaces_conversations_update_workspaces_02")]
    WorkspacesConversationsUpdateWorkspaces02,
    #[serde(rename = "workspaces_conversations_update_workspaces_03")]
    WorkspacesConversationsUpdateWorkspaces03,
    #[serde(rename = "workspaces_conversations_update_workspaces_04")]
    WorkspacesConversationsUpdateWorkspaces04,
    #[serde(rename = "workspaces_conversations_insert_chat_threads_01")]
    WorkspacesConversationsInsertChatThreads01,
    #[serde(rename = "workspaces_conversations_update_chat_threads_01")]
    WorkspacesConversationsUpdateChatThreads01,
    #[serde(rename = "workspaces_conversations_update_chat_threads_02")]
    WorkspacesConversationsUpdateChatThreads02,
    #[serde(rename = "workspaces_conversations_update_chat_threads_03")]
    WorkspacesConversationsUpdateChatThreads03,
    #[serde(rename = "workspaces_conversations_update_chat_threads_04")]
    WorkspacesConversationsUpdateChatThreads04,
    #[serde(rename = "workspaces_conversations_update_chat_threads_05")]
    WorkspacesConversationsUpdateChatThreads05,
    #[serde(rename = "workspaces_conversations_insert_chat_messages_01")]
    WorkspacesConversationsInsertChatMessages01,
    #[serde(rename = "workspaces_conversations_update_chat_message_metadata_01")]
    WorkspacesConversationsUpdateChatMessageMetadata01,
    #[serde(rename = "workspaces_conversations_update_chat_threads_06")]
    WorkspacesConversationsUpdateChatThreads06,
    #[serde(rename = "continuation_insert_chat_message_provider_state_01")]
    ContinuationInsertChatMessageProviderState01,
    #[serde(rename = "continuation_delete_chat_message_provider_state_01")]
    ContinuationDeleteChatMessageProviderState01,
    #[serde(rename = "dreaming_insert_run")]
    DreamingInsertRun,
    #[serde(rename = "dreaming_settle_memory")]
    DreamingSettleMemory,
    #[serde(rename = "dreaming_update_run")]
    DreamingUpdateRun,
    #[serde(rename = "dreaming_v2_update_run")]
    DreamingV2UpdateRun,
    #[serde(rename = "dreaming_v2_settle")]
    DreamingV2Settle,
    #[serde(rename = "dreaming_v2_settle_memory")]
    DreamingV2SettleMemory,
    #[serde(rename = "dreaming_single_insert_run_02")]
    DreamingSingleInsertRun02,
    #[serde(rename = "dreaming_single_update_run_02")]
    DreamingSingleUpdateRun02,
    #[serde(rename = "dreaming_single_v2_update_run_02")]
    DreamingSingleV2UpdateRun02,
    #[serde(rename = "dreaming_single_settle_memory_02")]
    DreamingSingleSettleMemory02,
    #[serde(rename = "dreaming_single_v2_settle_02")]
    DreamingSingleV2Settle02,
    #[serde(rename = "dreaming_single_v2_settle_memory_02")]
    DreamingSingleV2SettleMemory02,
    #[serde(rename = "field_guide_single_append_02")]
    FieldGuideSingleAppend02,
    #[serde(rename = "field_guide_single_capacity_02")]
    FieldGuideSingleCapacity02,
    #[serde(rename = "field_guide_single_ensure_02")]
    FieldGuideSingleEnsure02,
    #[serde(rename = "continuation_clear_chat_capture_marker_01")]
    ContinuationClearChatCaptureMarker01,
    #[serde(rename = "continuation_insert_session_event_provider_state_01")]
    ContinuationInsertSessionEventProviderState01,
    #[serde(rename = "sqlite_update_workspaces_01")]
    SqliteUpdateWorkspaces01,
    #[serde(rename = "sqlite_update_profiles_01")]
    SqliteUpdateProfiles01,
    #[serde(rename = "sqlite_update_profiles_02")]
    SqliteUpdateProfiles02,
    #[serde(rename = "sqlite_update_workspaces_02")]
    SqliteUpdateWorkspaces02,
    #[serde(rename = "sqlite_insert_workspace_sources_01")]
    SqliteInsertWorkspaceSources01,
    #[serde(rename = "sqlite_delete_workspace_sources_01")]
    SqliteDeleteWorkspaceSources01,
    #[serde(rename = "sqlite_insert_chat_thread_sources_01")]
    SqliteInsertChatThreadSources01,
    #[serde(rename = "sqlite_insert_protocols_01")]
    SqliteInsertProtocols01,
    #[serde(rename = "sqlite_insert_protocol_versions_01")]
    SqliteInsertProtocolVersions01,
}

impl DatabaseWriteOperation {
    fn sql(self) -> &'static str {
        match self {
            Self::DreamingSingleInsertRun02 => crate::dreaming_write_contract_053::DREAMING_SINGLE_INSERT_RUN_02,
            Self::DreamingSingleUpdateRun02 => crate::dreaming_write_contract_053::DREAMING_SINGLE_UPDATE_RUN_02,
            Self::DreamingSingleV2UpdateRun02 => crate::dreaming_write_contract_053::DREAMING_SINGLE_V2_UPDATE_RUN_02,
            Self::DreamingSingleSettleMemory02 => crate::dreaming_write_contract_053::DREAMING_SINGLE_SETTLE_MEMORY_02,
            Self::DreamingSingleV2Settle02 => crate::dreaming_write_contract_053::DREAMING_SINGLE_V2_SETTLE_02,
            Self::DreamingSingleV2SettleMemory02 => crate::dreaming_write_contract_053::DREAMING_SINGLE_V2_SETTLE_MEMORY_02,
            Self::FieldGuideSingleAppend02 | Self::FieldGuideSingleCapacity02 | Self::FieldGuideSingleEnsure02 => unreachable!("typed Field Guide operation is dispatched before SQL"),
            Self::NativeConnectionCreate => "INSERT INTO provider_configs(id,provider,label,credential_id,credential_hint,base_url,enabled,created_at,updated_at,auth_mode,connection_identity_id,connection_revision) VALUES($1,'ollama_native',$2,NULL,NULL,$3,0,$4,$4,'none',$5,1)",
            Self::NativeConnectionBind => "INSERT INTO profile_native_connection_routes(profile_id,provider_config_id,connection_identity_id,connection_revision,normalized_endpoint,created_at) VALUES($1,$2,$3,$4,$5,$6)",
            Self::NativeConnectionIdentity => "INSERT INTO ai_identities(id,profile_id,credential_fingerprint,credential_display,provider_config_id,provider,normalized_base_url,model_id,model_route,model_display_name,role,route_status,first_used_at,last_used_at,created_at,updated_at,identity_kind,connection_identity_id,connection_revision) VALUES($1,$2,NULL,NULL,$3,'ollama_native',$4,$5,$6,$7,'viewer','unavailable',$8,$8,$8,$8,'connection',$9,$10) ON CONFLICT DO NOTHING",
            Self::AiCenterUpdateAiIdentities01 => "UPDATE ai_identities SET credential_display = $1, provider_config_id = $2, model_id = $3, model_display_name = $4, route_status = 'available', last_used_at = $5, updated_at = $5 WHERE id = $6",
            Self::AiCenterInsertAiIdentities01 => "INSERT INTO ai_identities (id, profile_id, credential_fingerprint, credential_display, provider_config_id, provider, normalized_base_url, model_id, model_route, model_display_name, role, route_status, first_used_at, last_used_at, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'available',$12,$12,$12,$12)",
            Self::AiCenterInsertAiNoteSettings01 => "INSERT INTO ai_note_settings (ai_identity_id, note_type, capacity_tokens, default_enabled, experimental_status, updated_at) VALUES ($1,'viewer_self_notes',1024,1,'experimental',$2)",
            Self::AiCenterUpdateAiNoteSettings01 => "UPDATE ai_note_settings SET capacity_tokens = $1, updated_at = $2 WHERE ai_identity_id = $3",
            Self::AiCenterUpdateAiNoteSettings02 => "UPDATE ai_note_settings SET default_enabled = $1, updated_at = $2 WHERE ai_identity_id = $3",
            Self::AiCenterInsertAiNoteReflectionRuns01 => "INSERT INTO ai_note_reflection_runs (id, ai_identity_id, note_type, source_session_id, source_workspace_id, source_snapshot_json, base_version_id, base_content_sha256, reflection_packet_sha256, packet_json, attempt_count, status, created_at) VALUES ($1,$2,'viewer_self_notes',$3,$4,$5,$6,$7,$8,$9,0,'PENDING',$10)",
            Self::AiCenterUpdateAiNoteReflectionRuns01 => "UPDATE ai_note_reflection_runs SET status = $1, failure_message = $2, attempt_count = attempt_count + $3, provider_request_id = COALESCE($4, provider_request_id), raw_final_response_sha256 = COALESCE($5, raw_final_response_sha256), completed_at = $6 WHERE id = $7",
            Self::AiCenterUpdateAiNoteReflectionRuns02 => "UPDATE ai_note_reflection_runs SET status = 'NO_CHANGE', attempt_count = attempt_count + $1, change_summary = $2, provider_request_id = $3, raw_final_response_sha256 = $4, completed_at = $5 WHERE id = $6",
            Self::AiCenterInsertAiNoteVersions01 => "INSERT INTO ai_note_versions (id, ai_identity_id, version_number, content, content_sha256, estimated_tokens, estimator_version, capacity_tokens_at_creation, source_session_id, source_workspace_id, source_snapshot_json, protocol_id, session_run_type, change_summary, base_version_id, base_content_sha256, reflection_run_id, reflection_packet_sha256, model_route_snapshot, generation_settings_json, created_at) VALUES ($1,$2,$3,$4,$5,$6,'conservative-char-v1',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)",
            Self::AiCenterInsertAiNoteActivationEvents01 => "INSERT INTO ai_note_activation_events (id, ai_identity_id, from_version_id, to_version_id, activation_source, workspace_id, source_session_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
            Self::AiCenterUpdateAiNoteSettings03 => "UPDATE ai_note_settings SET active_version_id = $1, updated_at = $2 WHERE ai_identity_id = $3",
            Self::AiCenterUpdateAiNoteReflectionRuns03 => "UPDATE ai_note_reflection_runs SET status = 'UPDATE', attempt_count = attempt_count + $1, change_summary = $2, provider_request_id = $3, raw_final_response_sha256 = $4, completed_at = $5 WHERE id = $6",
            Self::AiCenterUpdateAiNoteReflectionRuns04 => "UPDATE ai_note_reflection_runs SET status = 'STALE_BASE', failure_message = $1, completed_at = $2 WHERE id = $3",
            Self::AiCenterInsertAiNoteActivationEvents02 => "INSERT INTO ai_note_activation_events (id, ai_identity_id, from_version_id, to_version_id, activation_source, workspace_id, created_at) VALUES ($1,$2,$3,$4,'human_restore',$5,$6)",
            Self::AiCenterUpdateAiNoteVersions01 => "UPDATE ai_note_versions SET source_session_id = NULL, source_workspace_id = NULL WHERE source_workspace_id = $1",
            Self::AiCenterUpdateAiNoteReflectionRuns05 => "UPDATE ai_note_reflection_runs SET source_session_id = NULL, source_workspace_id = NULL WHERE source_workspace_id = $1",
            Self::AiCenterUpdateAiNoteActivationEvents01 => "UPDATE ai_note_activation_events SET source_session_id = NULL, workspace_id = NULL WHERE workspace_id = $1",
            Self::AiCenterUpdateAiNoteVersions02 => "UPDATE ai_note_versions SET source_session_id = NULL WHERE source_session_id = $1",
            Self::AiCenterUpdateAiNoteReflectionRuns06 => "UPDATE ai_note_reflection_runs SET source_session_id = NULL WHERE source_session_id = $1",
            Self::AiCenterUpdateAiNoteReflectionRuns07 => "UPDATE ai_note_reflection_runs SET source_snapshot_json = $1, base_version_id = $2, base_content_sha256 = $3, reflection_packet_sha256 = $4, packet_json = $5, status = 'PENDING', failure_message = NULL, provider_request_id = NULL, raw_final_response_sha256 = NULL, change_summary = NULL, completed_at = NULL WHERE id = $6 AND status NOT IN ('UPDATE','NO_CHANGE','STALE_BASE')",
            Self::AiCenterUpdateAiNoteActivationEvents02 => "UPDATE ai_note_activation_events SET source_session_id = NULL WHERE source_session_id = $1",
            Self::FieldGuideInsertSettings01 => "INSERT INTO field_guide_settings (ai_identity_id, language, capacity_tokens, updated_at) VALUES ($1,$2,$3,$4)",
            Self::FieldGuideInsertVersions01 => "INSERT INTO field_guide_versions (id, ai_identity_id, language, version_number, content, content_sha256, estimated_tokens, estimator_version, capacity_tokens_at_creation, source_training_run_id, source_session_id, source_snapshot_json, lexicon_id, lexicon_version, previous_version_id, restored_from_version_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'conservative-char-v1',$8,$9,$10,$11,$12,$13,$14,$15,$16)",
            Self::FieldGuideInsertActivationEvents01 => "INSERT INTO field_guide_activation_events (id, ai_identity_id, language, from_version_id, to_version_id, activation_source, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
            Self::FieldGuideUpdateSettings01 => "UPDATE field_guide_settings SET active_version_id = $1, updated_at = $2 WHERE ai_identity_id = $3 AND language = $4",
            Self::FieldGuideUpdateLegacyBaselines01 => "UPDATE field_guide_legacy_baselines SET resolution_status = 'resolved', resolved_ai_identity_id = $1, resolved_language = $2, resolved_version_id = $3, resolved_at = $4 WHERE id = $5 AND resolution_status = 'unresolved'",
            Self::FieldGuideUpdateSettings02 => "UPDATE field_guide_settings SET capacity_tokens = $1, updated_at = $2 WHERE ai_identity_id = $3 AND language = $4",
            Self::ExportInsertExports01 => "INSERT INTO exports (id, workspace_id, research_project_id, export_type, artifact_path, manifest_hash, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
            Self::JudgeInsertJudgeRuns01 => "INSERT INTO judge_runs (id, session_id, judge_index, model_route, rubric_version, anonymous_session_id, packet_hash, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
            Self::JudgeInsertJudgeScores01 => "INSERT INTO judge_scores (id, judge_run_id, gestalt, verifiable_features, activity_function_event, confabulation_control, total, rationale_json, frozen_at, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)",
            Self::MonitorInsertMonitorRuns01 => "INSERT INTO monitor_runs (id, session_id, model_route, prompt_version_id, library_version, max_interventions, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
            Self::MonitorInsertMonitorInterventions01 => "INSERT INTO monitor_interventions (id, monitor_run_id, sequence_number, decision, command_id, viewer_evidence, command_text, rationale, created_at) SELECT $1, $2, COALESCE(MAX(sequence_number), 0) + 1, $3, $4, $5, $6, $7, $8 FROM monitor_interventions WHERE monitor_run_id = $2",
            Self::ProfilesInsertProfiles01 => "INSERT INTO profiles ( id, display_name, human_display_name, note, credential_id, default_viewer_model_id, default_viewer_reasoning_effort, default_viewer_temperature, default_viewer_custom_temperature_mode, default_viewer_custom_reasoning_mode, default_viewer_sampling_enabled, default_viewer_top_p, default_viewer_top_k, default_viewer_seed, default_viewer_system_prompt, default_monitor_system_prompt, default_monitor_provider_config_id, default_monitor_model_id, default_judge_provider_config_id, default_judge_model_id, created_at, updated_at, target_code_mode, clean_start ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)",
            Self::ProfilesUpdateProfiles01 => "UPDATE profiles SET display_name = $1, human_display_name = $2, note = $3, updated_at = $4, target_code_mode = COALESCE($5, target_code_mode) WHERE id = $6 AND archived_at IS NULL",
            Self::ProfilesUpdateProfiles02 => "UPDATE profiles SET credential_id = $1, default_viewer_model_id = $2, default_viewer_reasoning_effort = $3, default_viewer_temperature = $4, default_viewer_custom_temperature_mode = $5, default_viewer_custom_reasoning_mode = $6, default_viewer_sampling_enabled = CASE WHEN $7 = 1 THEN $8 ELSE default_viewer_sampling_enabled END, default_viewer_top_p = CASE WHEN $7 = 1 THEN $9 ELSE default_viewer_top_p END, default_viewer_top_k = CASE WHEN $7 = 1 THEN $10 ELSE default_viewer_top_k END, default_viewer_seed = CASE WHEN $7 = 1 THEN $11 ELSE default_viewer_seed END, default_viewer_system_prompt = CASE WHEN clean_start = 1 THEN NULL ELSE $12 END, default_monitor_system_prompt = $13, default_monitor_provider_config_id = $14, default_monitor_model_id = $15, default_judge_provider_config_id = $16, default_judge_model_id = $17, updated_at = $18 WHERE id = $19 AND archived_at IS NULL",
            Self::ProfilesUpdateProfiles03 => "UPDATE profiles SET default_monitor_system_prompt = $1, updated_at = $2 WHERE id = $3",
            Self::ProfilesUpdateProfiles04 => "UPDATE profiles SET credential_id = $1, default_viewer_model_id = NULL, default_viewer_reasoning_effort = NULL, default_viewer_temperature = NULL, default_viewer_custom_temperature_mode = NULL, default_viewer_custom_reasoning_mode = NULL, updated_at = $2 WHERE id = $3",
            Self::ResearchInsertResearchProjects01 => "INSERT INTO research_projects (id, workspace_id, name, template_type, state, config_json, created_at, updated_at, archived_at) VALUES ($1, $2, $3, $4, 'Draft', $5, $6, $6, NULL)",
            Self::ResearchUpdateResearchProjects01 => "UPDATE research_projects SET archived_at = $1, updated_at = $1 WHERE id = $2 AND archived_at IS NULL",
            Self::ResearchUpdateResearchProjects02 => "UPDATE research_projects SET archived_at = NULL, updated_at = $1 WHERE id = $2 AND archived_at IS NOT NULL",
            Self::ResearchUpdateResearchProjects03 => "UPDATE research_projects SET state = $1, updated_at = $2, scores_frozen_at = CASE WHEN $1 = 'ScoresFrozen' THEN COALESCE(scores_frozen_at, $2) ELSE scores_frozen_at END, unblinded_at = CASE WHEN $1 = 'Unblinded' THEN COALESCE(unblinded_at, $2) ELSE unblinded_at END WHERE id = $3 AND archived_at IS NULL",
            Self::ResearchInsertResearchConditions01 => "INSERT INTO research_conditions (id, research_project_id, condition_key, condition_config_json) VALUES ($1, $2, $3, $4)",
            Self::ResearchInsertResearchAssignments01 => "INSERT INTO research_assignments (id, research_project_id, anonymous_session_id, session_id, target_id, target_id_snapshot, execution_order, judge_order, status) VALUES ($1, $2, $3, NULL, $4, $4, $5, $6, $7)",
            Self::ResearchInsertBlindingMappings01 => "INSERT INTO blinding_mappings (id, research_project_id, anonymous_session_id, condition_id, pair_key, pair_order, mapping_hash, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
            Self::ResearchUpdateResearchProjects04 => "UPDATE research_projects SET state = 'Locked', config_hash = $1, locked_at = $2, updated_at = $2 WHERE id = $3 AND archived_at IS NULL AND state IN ('Draft','Preflight')",
            Self::ResearchUpdateResearchAssignments01 => "UPDATE research_assignments SET session_id = $1, status = $2 WHERE id = $3",
            Self::ResearchInsertResearchResults01 => "INSERT INTO research_results (id, research_project_id, results_json, results_hash, created_at) VALUES ($1, $2, $3, $4, $5)",
            Self::SessionsInsertRvSessions01 => "INSERT INTO rv_sessions (id, workspace_id, profile_id, session_code, state, run_type, pre_reveal_transcript, post_reveal_transcript, target_id, target_id_snapshot, research_project_id, created_at, updated_at) VALUES ($1, $2, $3, $4, 'Draft', $5, '', '', $6, $6, $7, $8, $8)",
            Self::SessionsUpdateRvSessions01 => "UPDATE rv_sessions SET state = $1, updated_at = $2, completed_at = CASE WHEN $1 = 'Completed' THEN $2 ELSE completed_at END WHERE id = $3",
            Self::SessionsUpdateRvSessions02 => "UPDATE rv_sessions SET post_reveal_transcript = $1, updated_at = $2 WHERE id = $3",
            Self::SessionsInsertSessionEvents01 => "INSERT INTO session_events (id, session_id, sequence_number, event_type, role, content, metadata_json, created_at) SELECT $1, $2, COALESCE(MAX(sequence_number), 0) + 1, $3, $4, $5, $6, $7 FROM session_events WHERE session_id = $2",
            Self::SessionsUpdateRvSessions03 => "UPDATE rv_sessions SET pre_reveal_transcript = $1, updated_at = $2 WHERE id = $3",
            Self::SessionsInsertSessionSnapshots01 => "INSERT INTO session_snapshots (id, session_id, snapshot_json, snapshot_hash, created_at) VALUES ($1, $2, $3, $4, $5)",
            Self::SessionsUpdateRvSessions04 => "UPDATE rv_sessions SET pre_reveal_transcript = $1, pre_reveal_hash = $2, pre_reveal_sealed_at = $3, state = 'AwaitingReveal', updated_at = $3 WHERE id = $4",
            Self::SessionsInsertReveals01 => "INSERT INTO reveals (id, session_id, reveal_source, reveal_text, artifact_manifest_json, reveal_hash, accepted_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
            Self::SessionsUpdateRvSessions05 => "UPDATE rv_sessions SET archived_at = $1, updated_at = $1 WHERE id = $2 AND archived_at IS NULL",
            Self::SessionsUpdateRvSessions06 => "UPDATE rv_sessions SET archived_at = NULL, updated_at = $1 WHERE id = $2 AND archived_at IS NOT NULL",
            Self::SessionsAcquirePostRevealReviewLease01 => "UPDATE rv_sessions SET post_reveal_review_lease_owner=$1, post_reveal_review_lease_expires_at=$2, post_reveal_review_lease_version=post_reveal_review_lease_version+1 WHERE id=$3 AND (post_reveal_review_lease_owner IS NULL OR post_reveal_review_lease_expires_at IS NULL OR post_reveal_review_lease_expires_at < $4)",
            Self::SessionsRenewPostRevealReviewLease01 => "UPDATE rv_sessions SET post_reveal_review_lease_expires_at=$1 WHERE id=$2 AND post_reveal_review_lease_owner=$3 AND post_reveal_review_lease_version=$4 AND post_reveal_review_lease_expires_at IS NOT NULL AND post_reveal_review_lease_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')",
            Self::SessionsReleasePostRevealReviewLease01 => "UPDATE rv_sessions SET post_reveal_review_lease_owner=NULL, post_reveal_review_lease_expires_at=NULL WHERE id=$1 AND post_reveal_review_lease_owner=$2 AND post_reveal_review_lease_version=$3",
            Self::SessionsInsertTargetClarifications01 => "INSERT INTO target_clarifications (id, session_id, content, created_at) VALUES ($1, $2, $3, $4)",
            Self::SettingsModelsInsertAppSettings01 => "INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            Self::SettingsModelsDeleteAppSettings01 => "DELETE FROM app_settings WHERE key = $1",
            Self::SettingsModelsInsertCredentialsMetadata01 => "INSERT INTO credentials_metadata (id, provider, label, fingerprint, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5)",
            Self::SettingsModelsInsertProviderConfigs01 => "INSERT INTO provider_configs (id, provider, label, credential_id, credential_hint, base_url, enabled, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $7)",
            Self::SettingsModelsUpdateProviderConfigs01 => "UPDATE provider_configs SET credential_hint = $1, last_status = NULL, last_error = NULL, last_tested_at = NULL, updated_at = $2 WHERE id = $3",
            Self::SettingsModelsUpdateCredentialsMetadata01 => "UPDATE credentials_metadata SET fingerprint = $1, updated_at = $2 WHERE id = $3",
            Self::SettingsModelsUpdateProfiles01 => "UPDATE profiles SET credential_id = CASE WHEN credential_id = $1 THEN NULL ELSE credential_id END, default_viewer_model_id = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_model_id END, default_viewer_reasoning_effort = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_reasoning_effort END, default_viewer_temperature = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_temperature END, default_viewer_custom_temperature_mode = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_custom_temperature_mode END, default_viewer_custom_reasoning_mode = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_custom_reasoning_mode END, default_monitor_provider_config_id = CASE WHEN default_monitor_provider_config_id = $2 THEN NULL ELSE default_monitor_provider_config_id END, default_monitor_model_id = CASE WHEN default_monitor_provider_config_id = $2 THEN NULL ELSE default_monitor_model_id END, default_judge_provider_config_id = CASE WHEN default_judge_provider_config_id = $2 THEN NULL ELSE default_judge_provider_config_id END, default_judge_model_id = CASE WHEN default_judge_provider_config_id = $2 THEN NULL ELSE default_judge_model_id END, updated_at = $3 WHERE credential_id = $1 OR default_monitor_provider_config_id = $2 OR default_judge_provider_config_id = $2",
            Self::SettingsModelsDeleteProviderConfigs01 => "DELETE FROM provider_configs WHERE id = $1",
            Self::SettingsModelsDeleteCredentialsMetadata01 => "DELETE FROM credentials_metadata WHERE id = $1",
            Self::SettingsModelsUpdateProviderConfigs02 => "UPDATE provider_configs SET last_tested_at = $1, last_status = $2, last_error = $3, updated_at = $1 WHERE id = $4",
            Self::SettingsModelsDeleteModelRegistry01 => "DELETE FROM model_registry WHERE provider_config_id = $1",
            Self::SettingsModelsInsertModelRegistry01 => "INSERT INTO model_registry (provider_config_id, provider, model_id, display_name, route, capability_json, pricing_json, recommended, favorite, raw_metadata_json, refreshed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
            Self::SettingsModelsUpdateModelRegistry01 => "UPDATE model_registry SET favorite = $1 WHERE provider_config_id = $2 AND model_id = $3",
            Self::SettingsModelsDeleteModelRegistry02 => "DELETE FROM model_registry",
            Self::TargetsInsertTargets01 => "INSERT INTO targets (id, collection, title, reveal_text, reveal_artifact_path, reveal_artifact_manifest_json, tags_json, source_metadata_json, content_hash, created_at, updated_at, archived_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, NULL)",
            Self::TargetsUpdateTargets01 => "UPDATE targets SET title = $1, reveal_text = $2, tags_json = $3, content_hash = $4, updated_at = $5 WHERE id = $6 AND collection = 'user' AND archived_at IS NULL",
            Self::TargetsUpdateTargets02 => "UPDATE targets SET archived_at = $1, updated_at = $1 WHERE id = $2 AND collection = 'user' AND archived_at IS NULL",
            Self::TargetsUpdateTargets03 => "UPDATE targets SET archived_at = NULL, updated_at = $1 WHERE id = $2 AND collection = 'user' AND archived_at IS NOT NULL",
            Self::TargetsUpdateTargets04 => "UPDATE targets SET source_metadata_json = $1 WHERE id = $2 AND collection = 'training' AND retired_at IS NULL AND archived_at IS NULL",
            Self::TargetsInsertTargetUsage01 => "INSERT INTO target_usage (id, target_id, profile_id, research_project_id, session_id, used_at) VALUES ($1, $2, $3, $4, $5, $6)",
            Self::TrainingInsertTrainingRuns01 => "INSERT INTO training_runs (id, run_number, status, record_json, created_at, updated_at, archived_at) VALUES ($1, $2, $3, $4, $5, $5, NULL)",
            Self::TrainingUpdateTrainingRuns01 => "UPDATE training_runs SET status = $1, record_json = $2, updated_at = $3 WHERE id = $4 AND archived_at IS NULL",
            Self::TrainingUpdateTrainingRuns02 => "UPDATE training_runs SET record_json = json_set(record_json, '$.archivedAt', $1, '$.updatedAt', $1), archived_at = $1, updated_at = $1 WHERE id = $2 AND archived_at IS NULL",
            Self::TrainingUpdateTrainingRuns03 => "UPDATE training_runs SET record_json = $1, archived_at = NULL, updated_at = $2 WHERE id = $3 AND archived_at IS NOT NULL",
            Self::TrainingUpdateTrainingRuns04 => "UPDATE training_runs SET status = $1, record_json = $2, updated_at = $3 WHERE id = $4 AND archived_at IS NULL AND COALESCE(json_extract(record_json, '$.termination.reason'), '') = ''",
            Self::TrainingUpdateTrainingRuns05 => "UPDATE training_runs SET status = 'Interrupted', record_json = json_set(record_json, '$.status', 'Interrupted', '$.termination', json($1), '$.updatedAt', $2), updated_at = $2 WHERE id = $3 AND archived_at IS NULL AND status IN ('Paused', 'Interrupted', 'Running') AND COALESCE(json_extract(record_json, '$.currentIndex'), 0) < json_array_length(COALESCE(json_extract(record_json, '$.targetIds'), '[]')) AND COALESCE(json_extract(record_json, '$.termination.reason'), '') = ''",
            Self::TelepathicUpsertSeries01 => "INSERT INTO telepathic_series (id, series_workspace_id, mode, language, status, current_round_index, config_json, plan_json, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(id) DO UPDATE SET status=excluded.status, current_round_index=excluded.current_round_index, config_json=excluded.config_json, plan_json=excluded.plan_json, updated_at=excluded.updated_at WHERE json_extract(telepathic_series.config_json,'$.targetCodeContractVersion') IS json_extract(excluded.config_json,'$.targetCodeContractVersion') AND json_extract(telepathic_series.config_json,'$.targetCodeContract.version') IS json_extract(excluded.config_json,'$.targetCodeContract.version') AND json_extract(telepathic_series.config_json,'$.targetCodeContract.canonicalPolicy') IS json_extract(excluded.config_json,'$.targetCodeContract.canonicalPolicy') AND COALESCE(json_extract(telepathic_series.plan_json,'$._runtime.archiveRevision'),0) <= COALESCE(json_extract(excluded.plan_json,'$._runtime.archiveRevision'),0) AND (json_extract(telepathic_series.plan_json,'$._runtime.termination.reason') IS NULL OR (excluded.status='cancelled' AND json_extract(excluded.plan_json,'$._runtime.termination')=json_extract(telepathic_series.plan_json,'$._runtime.termination')))",
            Self::TelepathicUpsertParticipant01 => "INSERT INTO telepathic_participants (series_id, participant_id, kind, display_name, profile_id, workspace_id, ai_identity_id, provider_config_id, credential_id, model_id, model_route, route_snapshot_json, field_guide_snapshot_json, viewer_notes_snapshot_json, final_reflection_text) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT(series_id, participant_id) DO UPDATE SET display_name=excluded.display_name, field_guide_snapshot_json=excluded.field_guide_snapshot_json, viewer_notes_snapshot_json=excluded.viewer_notes_snapshot_json, final_reflection_text=excluded.final_reflection_text",
            Self::TelepathicUpsertRound01 => "INSERT INTO telepathic_rounds (id, series_id, round_number, sender_participant_id, status, revealed_at, completed_at, blocked_reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO UPDATE SET status=excluded.status, revealed_at=excluded.revealed_at, completed_at=excluded.completed_at, blocked_reason=excluded.blocked_reason",
            Self::TelepathicInsertTarget01 => "INSERT OR IGNORE INTO telepathic_targets (round_id, sender_participant_id, content, assets_manifest_json, content_sha256, status, locked_at, transmission_ready_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
            Self::TelepathicAdvanceTarget01 => "UPDATE telepathic_targets SET status='transmission_ready', transmission_ready_at=$1 WHERE round_id=$2 AND status='locked'",
            Self::TelepathicUpsertBlind01 => "INSERT INTO telepathic_blind_submissions (round_id, participant_id, status, first_text, second_text, provider_attempt_count, content_sha256, sealed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(round_id, participant_id) DO UPDATE SET status=excluded.status, first_text=excluded.first_text, second_text=excluded.second_text, provider_attempt_count=excluded.provider_attempt_count, content_sha256=excluded.content_sha256, sealed_at=excluded.sealed_at WHERE telepathic_blind_submissions.status NOT IN ('sealed','no_submission')",
            Self::TelepathicUpsertReflection01 => "INSERT INTO telepathic_reflections (round_id, participant_id, role, reflection_text, share_others_consent, shared_answers_comment) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(round_id, participant_id) DO UPDATE SET reflection_text=excluded.reflection_text, share_others_consent=excluded.share_others_consent, shared_answers_comment=excluded.shared_answers_comment",
            Self::TelepathicUpsertCall01 => "INSERT INTO telepathic_provider_calls (id, series_id, round_id, participant_id, call_stage, technical_attempt, status, scope_key, request_sha256, provider_request_id, response_text, error_message, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT(id) DO UPDATE SET status=excluded.status, provider_request_id=excluded.provider_request_id, response_text=excluded.response_text, error_message=excluded.error_message, updated_at=excluded.updated_at",
            Self::TelepathicAcquireSeriesLease01 => "UPDATE telepathic_series SET run_lease_owner=$1, run_lease_expires_at=$2, run_lease_version=run_lease_version+1 WHERE id=$3 AND (run_lease_owner IS NULL OR run_lease_expires_at IS NULL OR run_lease_expires_at < $4)",
            Self::TelepathicRenewSeriesLease01 => "UPDATE telepathic_series SET run_lease_expires_at=$1 WHERE id=$2 AND run_lease_owner=$3 AND run_lease_version=$4 AND run_lease_expires_at IS NOT NULL AND run_lease_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')",
            Self::TelepathicReleaseSeriesLease01 => "UPDATE telepathic_series SET run_lease_owner=NULL, run_lease_expires_at=NULL WHERE id=$1 AND run_lease_owner=$2 AND run_lease_version=$3",
            Self::WorkspacesConversationsInsertWorkspaces01 => "INSERT INTO workspaces (id, profile_id, name, description, kind, created_at, updated_at, last_opened_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
            Self::WorkspacesConversationsUpdateWorkspaces01 => "UPDATE workspaces SET name = $1, updated_at = $2 WHERE id = $3",
            Self::WorkspacesConversationsUpdateWorkspaces02 => "UPDATE workspaces SET archived_at = $1, updated_at = $1 WHERE id = $2 AND archived_at IS NULL AND ((kind = 'conversation' AND EXISTS (SELECT 1 FROM workspaces sibling WHERE sibling.profile_id = workspaces.profile_id AND sibling.id <> workspaces.id AND sibling.archived_at IS NULL AND sibling.kind IN ('conversation', 'legacy_combined'))) OR (kind = 'rv' AND EXISTS (SELECT 1 FROM workspaces sibling WHERE sibling.profile_id = workspaces.profile_id AND sibling.id <> workspaces.id AND sibling.archived_at IS NULL AND sibling.kind IN ('rv', 'legacy_combined'))) OR (kind = 'legacy_combined' AND EXISTS (SELECT 1 FROM workspaces sibling WHERE sibling.profile_id = workspaces.profile_id AND sibling.id <> workspaces.id AND sibling.archived_at IS NULL AND sibling.kind IN ('conversation', 'legacy_combined')) AND EXISTS (SELECT 1 FROM workspaces sibling WHERE sibling.profile_id = workspaces.profile_id AND sibling.id <> workspaces.id AND sibling.archived_at IS NULL AND sibling.kind IN ('rv', 'legacy_combined'))))",
            Self::WorkspacesConversationsUpdateWorkspaces03 => "UPDATE workspaces SET name = $1, archived_at = NULL, updated_at = $2 WHERE id = $3",
            Self::WorkspacesConversationsUpdateWorkspaces04 => "UPDATE workspaces SET updated_at = $1, last_opened_at = $1 WHERE id = $2",
            Self::WorkspacesConversationsInsertChatThreads01 => "INSERT INTO chat_threads (id, workspace_id, mode, thread_group_id, title, created_at, updated_at) VALUES ($1, $2, $3, NULL, $4, $5, $5)",
            Self::WorkspacesConversationsUpdateChatThreads01 => "UPDATE chat_threads SET updated_at = $1 WHERE id = $2 AND archived_at IS NULL",
            Self::WorkspacesConversationsUpdateChatThreads02 => "UPDATE chat_threads SET title = $1, updated_at = $2 WHERE id = $3",
            Self::WorkspacesConversationsUpdateChatThreads03 => "UPDATE chat_threads SET archived_at = $1, updated_at = $1 WHERE id = $2 AND archived_at IS NULL",
            Self::WorkspacesConversationsUpdateChatThreads04 => "UPDATE chat_threads SET archived_at = NULL, updated_at = $1 WHERE id = $2",
            Self::WorkspacesConversationsUpdateChatThreads05 => "UPDATE chat_threads SET formal_rv_state = $1, updated_at = $2 WHERE id = $3 AND mode = 'manual_rv'",
            Self::WorkspacesConversationsInsertChatMessages01 => "INSERT INTO chat_messages (id, thread_id, role, content, metadata_json, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
            Self::WorkspacesConversationsUpdateChatMessageMetadata01 => "UPDATE chat_messages SET metadata_json = $1 WHERE id = $2 AND role = 'user'",
            Self::WorkspacesConversationsUpdateChatThreads06 => "UPDATE chat_threads SET updated_at = $1 WHERE id = $2",
            Self::ContinuationInsertChatMessageProviderState01 => "INSERT INTO chat_message_provider_state (message_id, format, format_version, transport, replay_fingerprint_json, payload_json, payload_sha256, payload_size_bytes, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
            Self::ContinuationDeleteChatMessageProviderState01 => "DELETE FROM chat_message_provider_state WHERE message_id IN (SELECT id FROM chat_messages WHERE thread_id = $1)",
            Self::DreamingInsertRun => "INSERT INTO dreaming_runs (id, profile_id, viewer_id, revision, snapshot_json, snapshot_sha256, created_at, progress_json) SELECT $1,$2,$3,0,$4,$5,$6,$7 WHERE json_type($4, '$.preparation.memory.guideHashes') IS NULL OR (json_type($8) = 'object' AND NOT EXISTS (SELECT 1 FROM json_each($4, '$.preparation.memory.guideHashes') proof LEFT JOIN field_guide_settings settings ON settings.ai_identity_id = $3 AND settings.language = proof.key LEFT JOIN field_guide_versions version ON version.id = settings.active_version_id WHERE settings.active_version_id IS NOT json_extract($8, '$.' || proof.key || '.id') OR version.content_sha256 IS NOT proof.value OR version.content IS NOT json_extract($8, '$.' || proof.key || '.content'))) ON CONFLICT(id) DO NOTHING",
            Self::DreamingSettleMemory => r#"INSERT INTO dreaming_memory_settlements (run_id, stage, status, version_id, plan_json, created_at)
                SELECT b.run_id, $1,
                  CASE
                    WHEN b.stale THEN 'conflict'
                    WHEN json_extract($5, '$.mode') = 'preserve_exhausted' THEN 'preserved'
                    WHEN $4 IS NULL OR b.identical THEN 'no_change'
                    ELSE 'updated'
                  END,
                  CASE
                    WHEN b.stale THEN NULL
                    WHEN $4 IS NOT NULL AND NOT b.identical THEN $4
                    WHEN $1 = 'field_guide' THEN b.guide_id
                    ELSE b.notes_id
                  END,
                  $5, $6
                FROM (
                  SELECT m.*,
                    (
                      m.guide_id IS NOT json_extract($5, '$.expectedGuideId')
                      OR ($1 = 'viewer_notes' AND m.notes_id IS NOT json_extract($5, '$.expectedNotesId'))
                      OR (CASE WHEN $1 = 'field_guide' THEN m.guide_capacity ELSE m.notes_capacity END) != json_extract($5, '$.capacity')
                    ) AS stale,
                    EXISTS (
                      SELECT 1 FROM field_guide_versions g
                      WHERE $1 = 'field_guide' AND g.id = m.guide_id
                        AND g.content_sha256 = json_extract($5, '$.contentSha256')
                        AND g.content = json_extract($5, '$.content')
                      UNION ALL
                      SELECT 1 FROM ai_note_versions n
                      WHERE $1 = 'viewer_notes' AND n.id = m.notes_id
                        AND n.content_sha256 = json_extract($5, '$.contentSha256')
                        AND n.content = json_extract($5, '$.content')
                    ) AS identical
                  FROM dreaming_memory_bases m
                  WHERE m.run_id = $2 AND m.profile_id = $3 AND m.viewer_id = $7
                ) b
                WHERE NOT EXISTS (SELECT 1 FROM dreaming_memory_settlements WHERE run_id = b.run_id AND stage = $1)"#,
            Self::DreamingV2UpdateRun => "UPDATE dreaming_runs SET revision = revision + 1, progress_json = $1
WHERE id = $2 AND profile_id = $3 AND viewer_id = $4 AND revision = $5
  AND json_extract(snapshot_json, '$.version') = 2
  AND (
    json_extract(snapshot_json, '$.preparation.resources.preparationProtocol') IS NOT 1
    OR json_array_length($1, '$.attempts') <= json_array_length(progress_json, '$.attempts')
    OR (json_extract(snapshot_json, '$.preparation.resources.consolidationProtocol') IS 1
      AND json_extract($1, '$.attempts[#-1].operation') IN ('field_guide', 'viewer_notes'))
    OR EXISTS (
      SELECT 1 FROM dreaming_memory_bases b
      LEFT JOIN field_guide_settings pl ON pl.ai_identity_id = b.viewer_id AND pl.language = 'pl'
      LEFT JOIN field_guide_settings en ON en.ai_identity_id = b.viewer_id AND en.language = 'en'
      LEFT JOIN field_guide_versions pl_version ON pl_version.id = pl.active_version_id
      LEFT JOIN field_guide_versions en_version ON en_version.id = en.active_version_id
      LEFT JOIN field_guide_versions guide ON guide.id = b.guide_id
      LEFT JOIN ai_note_versions notes ON notes.id = b.notes_id
      WHERE b.run_id = $2
        AND pl.active_version_id IS json_extract(b.snapshot_json, '$.preparation.memory.guideBases.pl')
        AND en.active_version_id IS json_extract(b.snapshot_json, '$.preparation.memory.guideBases.en')
        AND pl_version.content_sha256 IS json_extract(b.snapshot_json, '$.preparation.memory.guideHashes.pl')
        AND en_version.content_sha256 IS json_extract(b.snapshot_json, '$.preparation.memory.guideHashes.en')
        AND b.notes_id IS json_extract(b.snapshot_json, '$.viewerNotesVersionId')
        AND b.guide_capacity = json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.capacityTokens')
        AND b.notes_capacity = json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.capacityTokens')
        AND (b.guide_id IS NULL OR (guide.content_sha256 = json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.sha256')
          AND guide.content = json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.content')))
        AND (b.notes_id IS NULL OR (notes.content_sha256 = json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.sha256')
          AND notes.content = json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.content')))
    )
  )",
            Self::DreamingV2SettleMemory => r#"INSERT INTO dreaming_memory_settlements (run_id, stage, status, version_id, plan_json, created_at)
SELECT run_id, $2, CASE result_status WHEN 'skipped' THEN 'no_change' ELSE result_status END,
  CASE result_status WHEN 'updated' THEN $4 WHEN 'conflict' THEN NULL ELSE base_id END,
  json_set($3,
    '$.journal', CASE result_status WHEN 'updated' THEN json_extract($3, '$.journal') ELSE NULL END,
    '$.promotions', CASE result_status WHEN 'updated' THEN json_extract($3, '$.promotions') ELSE json_array() END,
    '$.result', json_object(
      'status', result_status,
      'versionId', CASE result_status WHEN 'updated' THEN $4 WHEN 'conflict' THEN NULL ELSE base_id END,
      'documentSha256', CASE result_status WHEN 'updated' THEN json_extract($3, '$.contentSha256') ELSE base_hash END,
      'journalSha256', CASE result_status WHEN 'updated' THEN json_extract($3, '$.journal.sha256') ELSE NULL END,
      'blockedPromotionKeys', json_extract($3, '$.blockedPromotionKeys'),
      'promotedKeys', json(CASE result_status WHEN 'updated' THEN
        (SELECT json_group_array(json_extract(p.value, '$.key')) FROM json_each($3, '$.promotions') p)
        ELSE '[]' END)
    )
  ), $5
FROM (
  SELECT b.run_id,
    CASE $2 WHEN 'field_guide' THEN b.expected_guide_id ELSE b.expected_notes_id END AS base_id,
    CASE $2 WHEN 'field_guide' THEN b.expected_guide_hash ELSE b.expected_notes_hash END AS base_hash,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM dreaming_v2_document_ready WHERE run_id = b.run_id)
        OR json_extract($3, '$.mode') = 'conflict' THEN 'conflict'
      WHEN json_extract($3, '$.mode') = 'skip' THEN 'skipped'
      WHEN json_extract($3, '$.mode') = 'preserve_exhausted' THEN 'preserved'
      WHEN json_type($3, '$.content') IS NOT 'text'
        OR json_extract($3, '$.contentSha256') IS CASE $2 WHEN 'field_guide' THEN b.expected_guide_hash ELSE b.expected_notes_hash END THEN 'no_change'
      ELSE 'updated'
    END AS result_status
  FROM dreaming_v2_document_state b WHERE b.run_id = $1 AND b.profile_id = $6 AND b.viewer_id = $7
)"#,
            Self::DreamingV2Settle => "INSERT INTO dreaming_hypothesis_settlements (run_id, run_revision, owner, owner_epoch, payload, payload_sha256, base_revision, base_sha256, result_revision, result_sha256, created_at) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11 FROM dreaming_runs WHERE id = $1 AND profile_id = $12 AND viewer_id = $13 AND json_extract(snapshot_json, '$.modelRoute') = $14 AND json_extract(snapshot_json, '$.language') = $15",
            Self::DreamingUpdateRun => "UPDATE dreaming_runs SET revision = revision + 1, progress_json = $1 WHERE id = $2 AND profile_id = $3 AND viewer_id = $4 AND revision = $5 AND json_extract(snapshot_json, '$.version') = 1 AND EXISTS (SELECT 1 FROM profiles WHERE id = $3 AND archived_at IS NULL) AND (json_type(progress_json, '$.memoryConflict') IS NULL OR (json_extract(progress_json, '$.memoryConflict') IS json_extract($1, '$.memoryConflict') AND json_array_length(progress_json, '$.attempts') = json_array_length($1, '$.attempts')))",
            Self::ContinuationClearChatCaptureMarker01 => "UPDATE chat_messages SET metadata_json = json_remove(metadata_json, '$.continuationCaptureInvalid') WHERE thread_id = $1 AND role = 'assistant' AND CASE WHEN json_valid(metadata_json) THEN json_type(metadata_json, '$.continuationCaptureInvalid') IS NOT NULL ELSE 0 END",
            Self::ContinuationInsertSessionEventProviderState01 => "INSERT INTO session_event_provider_state (session_event_id, format, format_version, transport, replay_fingerprint_json, payload_json, payload_sha256, payload_size_bytes, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
            Self::SqliteUpdateWorkspaces01 => "UPDATE workspaces SET archived_at = $1, updated_at = $1 WHERE profile_id = $2 AND archived_at IS NULL",
            Self::SqliteUpdateProfiles01 => "UPDATE profiles SET archived_at = $1, updated_at = $1 WHERE id = $2 AND archived_at IS NULL",
            Self::SqliteUpdateProfiles02 => "UPDATE profiles SET archived_at = NULL, updated_at = $1 WHERE id = $2",
            Self::SqliteUpdateWorkspaces02 => "UPDATE workspaces SET archived_at = NULL, updated_at = $1 WHERE profile_id = $2 AND archived_at = $3",
            Self::SqliteInsertWorkspaceSources01 => "INSERT INTO workspace_sources (id, workspace_id, source_type, display_name, content_hash, metadata_json, content_text, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
            Self::SqliteDeleteWorkspaceSources01 => "DELETE FROM workspace_sources WHERE id = $1",
            Self::SqliteInsertChatThreadSources01 => "INSERT INTO chat_thread_sources (thread_id, source_id, active, updated_at) VALUES ($1, $2, $3, $4) ON CONFLICT(thread_id, source_id) DO UPDATE SET active = excluded.active, updated_at = excluded.updated_at",
            Self::SqliteInsertProtocols01 => "INSERT INTO protocols (id, family, display_name, built_in, created_at) VALUES ($1, 'custom', $2, 0, $3)",
            Self::SqliteInsertProtocolVersions01 => "INSERT INTO protocol_versions (id, protocol_id, version, language, content, ordered_steps_json, reveal_policy_json, content_hash, source_metadata_json, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        }
    }

    fn expected_values(self) -> usize {
        match self {
            Self::DreamingSingleInsertRun02 => 7,
            Self::DreamingSingleUpdateRun02 => 5,
            Self::DreamingSingleV2UpdateRun02 => 5,
            Self::DreamingSingleSettleMemory02 => 7,
            Self::DreamingSingleV2Settle02 => 15,
            Self::DreamingSingleV2SettleMemory02 => 7,
            Self::FieldGuideSingleAppend02 => 1,
            Self::FieldGuideSingleCapacity02 => 3,
            Self::FieldGuideSingleEnsure02 => 2,
            Self::NativeConnectionCreate => 5,
            Self::NativeConnectionBind => 6,
            Self::NativeConnectionIdentity => 10,
            Self::AiCenterUpdateAiIdentities01 => 6,
            Self::AiCenterInsertAiIdentities01 => 12,
            Self::AiCenterInsertAiNoteSettings01 => 2,
            Self::AiCenterUpdateAiNoteSettings01 => 3,
            Self::AiCenterUpdateAiNoteSettings02 => 3,
            Self::AiCenterInsertAiNoteReflectionRuns01 => 10,
            Self::AiCenterUpdateAiNoteReflectionRuns01 => 7,
            Self::AiCenterUpdateAiNoteReflectionRuns02 => 6,
            Self::AiCenterInsertAiNoteVersions01 => 20,
            Self::AiCenterInsertAiNoteActivationEvents01 => 8,
            Self::AiCenterUpdateAiNoteSettings03 => 3,
            Self::AiCenterUpdateAiNoteReflectionRuns03 => 6,
            Self::AiCenterUpdateAiNoteReflectionRuns04 => 3,
            Self::AiCenterInsertAiNoteActivationEvents02 => 6,
            Self::AiCenterUpdateAiNoteVersions01 => 1,
            Self::AiCenterUpdateAiNoteReflectionRuns05 => 1,
            Self::AiCenterUpdateAiNoteActivationEvents01 => 1,
            Self::AiCenterUpdateAiNoteVersions02 => 1,
            Self::AiCenterUpdateAiNoteReflectionRuns06 => 1,
            Self::AiCenterUpdateAiNoteReflectionRuns07 => 6,
            Self::AiCenterUpdateAiNoteActivationEvents02 => 1,
            Self::FieldGuideInsertSettings01 => 4,
            Self::FieldGuideInsertVersions01 => 16,
            Self::FieldGuideInsertActivationEvents01 => 7,
            Self::FieldGuideUpdateSettings01 => 4,
            Self::FieldGuideUpdateLegacyBaselines01 => 5,
            Self::FieldGuideUpdateSettings02 => 4,
            Self::ExportInsertExports01 => 7,
            Self::JudgeInsertJudgeRuns01 => 8,
            Self::JudgeInsertJudgeScores01 => 9,
            Self::MonitorInsertMonitorRuns01 => 7,
            Self::MonitorInsertMonitorInterventions01 => 8,
            Self::ProfilesInsertProfiles01 => 24,
            Self::ProfilesUpdateProfiles01 => 6,
            Self::ProfilesUpdateProfiles02 => 19,
            Self::ProfilesUpdateProfiles03 => 3,
            Self::ProfilesUpdateProfiles04 => 3,
            Self::ResearchInsertResearchProjects01 => 6,
            Self::ResearchUpdateResearchProjects01 => 2,
            Self::ResearchUpdateResearchProjects02 => 2,
            Self::ResearchUpdateResearchProjects03 => 3,
            Self::ResearchInsertResearchConditions01 => 4,
            Self::ResearchInsertResearchAssignments01 => 7,
            Self::ResearchInsertBlindingMappings01 => 8,
            Self::ResearchUpdateResearchProjects04 => 3,
            Self::ResearchUpdateResearchAssignments01 => 3,
            Self::ResearchInsertResearchResults01 => 5,
            Self::SessionsInsertRvSessions01 => 8,
            Self::SessionsUpdateRvSessions01 => 3,
            Self::SessionsUpdateRvSessions02 => 3,
            Self::SessionsInsertSessionEvents01 => 7,
            Self::SessionsUpdateRvSessions03 => 3,
            Self::SessionsInsertSessionSnapshots01 => 5,
            Self::SessionsUpdateRvSessions04 => 4,
            Self::SessionsInsertReveals01 => 7,
            Self::SessionsUpdateRvSessions05 => 2,
            Self::SessionsUpdateRvSessions06 => 2,
            Self::SessionsAcquirePostRevealReviewLease01 => 4,
            Self::SessionsRenewPostRevealReviewLease01 => 4,
            Self::SessionsReleasePostRevealReviewLease01 => 3,
            Self::SessionsInsertTargetClarifications01 => 4,
            Self::SettingsModelsInsertAppSettings01 => 3,
            Self::SettingsModelsDeleteAppSettings01 => 1,
            Self::SettingsModelsInsertCredentialsMetadata01 => 5,
            Self::SettingsModelsInsertProviderConfigs01 => 7,
            Self::SettingsModelsUpdateProviderConfigs01 => 3,
            Self::SettingsModelsUpdateCredentialsMetadata01 => 3,
            Self::SettingsModelsUpdateProfiles01 => 3,
            Self::SettingsModelsDeleteProviderConfigs01 => 1,
            Self::SettingsModelsDeleteCredentialsMetadata01 => 1,
            Self::SettingsModelsUpdateProviderConfigs02 => 4,
            Self::SettingsModelsDeleteModelRegistry01 => 1,
            Self::SettingsModelsInsertModelRegistry01 => 11,
            Self::SettingsModelsUpdateModelRegistry01 => 3,
            Self::SettingsModelsDeleteModelRegistry02 => 0,
            Self::TargetsInsertTargets01 => 10,
            Self::TargetsUpdateTargets01 => 6,
            Self::TargetsUpdateTargets02 => 2,
            Self::TargetsUpdateTargets03 => 2,
            Self::TargetsUpdateTargets04 => 2,
            Self::TargetsInsertTargetUsage01 => 6,
            Self::TrainingInsertTrainingRuns01 => 5,
            Self::TrainingUpdateTrainingRuns01 => 4,
            Self::TrainingUpdateTrainingRuns02 => 2,
            Self::TrainingUpdateTrainingRuns03 => 3,
            Self::TrainingUpdateTrainingRuns04 => 4,
            Self::TrainingUpdateTrainingRuns05 => 3,
            Self::TelepathicUpsertSeries01 => 10,
            Self::TelepathicUpsertParticipant01 => 15,
            Self::TelepathicUpsertRound01 => 8,
            Self::TelepathicInsertTarget01 => 8,
            Self::TelepathicAdvanceTarget01 => 2,
            Self::TelepathicUpsertBlind01 => 8,
            Self::TelepathicUpsertReflection01 => 6,
            Self::TelepathicUpsertCall01 => 14,
            Self::TelepathicAcquireSeriesLease01 => 4,
            Self::TelepathicRenewSeriesLease01 => 4,
            Self::TelepathicReleaseSeriesLease01 => 3,
            Self::WorkspacesConversationsInsertWorkspaces01 => 8,
            Self::WorkspacesConversationsUpdateWorkspaces01 => 3,
            Self::WorkspacesConversationsUpdateWorkspaces02 => 2,
            Self::WorkspacesConversationsUpdateWorkspaces03 => 3,
            Self::WorkspacesConversationsUpdateWorkspaces04 => 2,
            Self::WorkspacesConversationsInsertChatThreads01 => 5,
            Self::WorkspacesConversationsUpdateChatThreads01 => 2,
            Self::WorkspacesConversationsUpdateChatThreads02 => 3,
            Self::WorkspacesConversationsUpdateChatThreads03 => 2,
            Self::WorkspacesConversationsUpdateChatThreads04 => 2,
            Self::WorkspacesConversationsUpdateChatThreads05 => 3,
            Self::WorkspacesConversationsInsertChatMessages01 => 6,
            Self::WorkspacesConversationsUpdateChatMessageMetadata01 => 2,
            Self::WorkspacesConversationsUpdateChatThreads06 => 2,
            Self::ContinuationInsertChatMessageProviderState01 => 9,
            Self::ContinuationDeleteChatMessageProviderState01 => 1,
            Self::DreamingInsertRun => 8,
            Self::DreamingSettleMemory => 7,
            Self::DreamingUpdateRun | Self::DreamingV2UpdateRun => 5,
            Self::DreamingV2Settle => 15,
            Self::DreamingV2SettleMemory => 7,
            Self::ContinuationClearChatCaptureMarker01 => 1,
            Self::ContinuationInsertSessionEventProviderState01 => 9,
            Self::SqliteUpdateWorkspaces01 => 2,
            Self::SqliteUpdateProfiles01 => 2,
            Self::SqliteUpdateProfiles02 => 2,
            Self::SqliteUpdateWorkspaces02 => 3,
            Self::SqliteInsertWorkspaceSources01 => 8,
            Self::SqliteDeleteWorkspaceSources01 => 1,
            Self::SqliteInsertChatThreadSources01 => 4,
            Self::SqliteInsertProtocols01 => 3,
            Self::SqliteInsertProtocolVersions01 => 10,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseWriteStatement {
    pub(crate) operation: DatabaseWriteOperation,
    #[serde(default)]
    pub(crate) values: Vec<JsonValue>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseWriteResult {
    rows_affected: u64,
}

pub(crate) async fn execute_statement(transaction:&mut Transaction<'_,Sqlite>,statement:DatabaseWriteStatement)->Result<u64,String>{
    execute_statement_internal(transaction,statement,None).await
}
pub(crate) async fn execute_statement_internal(
    transaction:&mut Transaction<'_,Sqlite>,statement:DatabaseWriteStatement,owned_research:Option<&str>,
)->Result<u64,String>{
    if statement.values.len() != statement.operation.expected_values() {
        return Err("database write operation received an invalid value count".to_string());
    }
    // FIELD GUIDE CONTRACT 053 candidate: fail closed on mixed schemas.
    let legacy_field_guide_write = matches!(statement.operation, DatabaseWriteOperation::FieldGuideInsertSettings01 | DatabaseWriteOperation::FieldGuideInsertVersions01 | DatabaseWriteOperation::FieldGuideInsertActivationEvents01 | DatabaseWriteOperation::FieldGuideUpdateSettings01 | DatabaseWriteOperation::FieldGuideUpdateLegacyBaselines01 | DatabaseWriteOperation::FieldGuideUpdateSettings02 | DatabaseWriteOperation::DreamingInsertRun | DatabaseWriteOperation::DreamingUpdateRun | DatabaseWriteOperation::DreamingV2UpdateRun | DatabaseWriteOperation::DreamingSettleMemory | DatabaseWriteOperation::DreamingV2Settle | DatabaseWriteOperation::DreamingV2SettleMemory);
    let single_field_guide_write = matches!(statement.operation, DatabaseWriteOperation::DreamingSingleInsertRun02 | DatabaseWriteOperation::DreamingSingleUpdateRun02 | DatabaseWriteOperation::DreamingSingleV2UpdateRun02 | DatabaseWriteOperation::DreamingSingleSettleMemory02 | DatabaseWriteOperation::DreamingSingleV2Settle02 | DatabaseWriteOperation::DreamingSingleV2SettleMemory02 | DatabaseWriteOperation::FieldGuideSingleAppend02 | DatabaseWriteOperation::FieldGuideSingleCapacity02 | DatabaseWriteOperation::FieldGuideSingleEnsure02);
    if legacy_field_guide_write || single_field_guide_write {
        let old:i64=sqlx::query_scalar("SELECT COUNT(*) FROM pragma_table_info('field_guide_settings') WHERE name='language'")
            .fetch_one(&mut **transaction).await.map_err(|e|e.to_string())?;
        let new:i64=sqlx::query_scalar("SELECT COUNT(*) FROM pragma_table_info('field_guide_versions') WHERE name='is_archived'")
            .fetch_one(&mut **transaction).await.map_err(|e|e.to_string())?;
        if (legacy_field_guide_write && (old!=1 || new!=0)) || (single_field_guide_write && (old!=0 || new!=1)) {
            return Err("Field Guide writer/schema contract mismatch".into());
        }
        if single_field_guide_write && owned_research.is_some() {return Err("Research learning is read-only".into());}
    }
    if single_field_guide_write {
        use crate::dreaming_single_write::Operation as Single;
        let op=match statement.operation {
            DatabaseWriteOperation::DreamingSingleInsertRun02 => Single::Insert,
            DatabaseWriteOperation::DreamingSingleUpdateRun02 => Single::ProgressV1,
            DatabaseWriteOperation::DreamingSingleV2UpdateRun02 => Single::ProgressV2,
            DatabaseWriteOperation::DreamingSingleSettleMemory02 => Single::MemoryV1,
            DatabaseWriteOperation::DreamingSingleV2Settle02 => Single::AnalysisV2,
            DatabaseWriteOperation::DreamingSingleV2SettleMemory02 => Single::MemoryV2,
            DatabaseWriteOperation::FieldGuideSingleAppend02 => {
                let input:crate::field_guide_single_write::SingleGuideAppend=serde_json::from_value(statement.values[0].clone()).map_err(|e|e.to_string())?;
                if input.activation_source=="dreaming" {return Err("Dreaming must use its dedicated settlement".into());}
                crate::field_guide_single_write::append_single_guide(transaction,&input).await?;
                return Ok(1);
            },
            DatabaseWriteOperation::FieldGuideSingleEnsure02 => {
                let id=statement.values[0].as_str().ok_or_else(||"Invalid Field Guide identity".to_string())?;
                let time=statement.values[1].as_str().ok_or_else(||"Invalid Field Guide timestamp".to_string())?;
                return crate::field_guide_single_write::ensure_single_guide_settings(transaction,id,time).await;
            },
            DatabaseWriteOperation::FieldGuideSingleCapacity02 => {
                let id=statement.values[0].as_str().ok_or_else(||"Invalid Field Guide identity".to_string())?;
                let capacity=statement.values[1].as_i64().ok_or_else(||"Invalid Field Guide capacity".to_string())?;
                let time=statement.values[2].as_str().ok_or_else(||"Invalid Field Guide timestamp".to_string())?;
                crate::field_guide_single_write::set_single_guide_capacity(transaction,id,capacity,time).await?;
                return Ok(1);
            },
            _=>return Err("Unknown single Field Guide write".into()),
        };
        return crate::dreaming_single_write::execute(transaction,op,statement.values).await;
    }
    match statement.operation {
        DatabaseWriteOperation::DreamingSettleMemory => {
            if statement.values[4].as_str().and_then(|value| serde_json::from_str::<JsonValue>(value).ok())
                .is_some_and(|plan| plan.get("v2").is_some()) {
                return Err("V2 memory requires the dedicated Dreaming write".to_string());
            }
        }
        DatabaseWriteOperation::DreamingInsertRun => {
            crate::dreaming_v2_storage::validate_insert(&statement.values)?;
            crate::dreaming_v2_storage::validate_new_catalog(transaction, &statement.values).await?;
        }
        DatabaseWriteOperation::DreamingV2UpdateRun => {
            crate::dreaming_v2_storage::validate_progress(&statement.values)?;
            crate::dreaming_v2_storage::validate_existing_run(transaction, &statement.values).await?;
        }
        DatabaseWriteOperation::DreamingV2SettleMemory => {
            crate::dreaming_v2_storage::validate_document(transaction, &statement.values).await?;
        }
        DatabaseWriteOperation::DreamingV2Settle => {
            crate::dreaming_v2_storage::validate_settlement(transaction, &statement.values).await?;
        }
        _ => {}
    }
    let session_value_index = match statement.operation {
        DatabaseWriteOperation::SessionsUpdateRvSessions01 | DatabaseWriteOperation::SessionsUpdateRvSessions02 | DatabaseWriteOperation::SessionsUpdateRvSessions03 => Some(2),
        DatabaseWriteOperation::SessionsInsertSessionEvents01 | DatabaseWriteOperation::SessionsInsertTargetClarifications01 | DatabaseWriteOperation::JudgeInsertJudgeRuns01 => Some(1),
        DatabaseWriteOperation::SessionsUpdateRvSessions04 => Some(3),
        DatabaseWriteOperation::SessionsInsertSessionSnapshots01 | DatabaseWriteOperation::SessionsInsertReveals01 => Some(0),
        _ => None,
    };
    if let Some(index) = session_value_index {
        if let Some(session_id) = statement.values.get(index).and_then(JsonValue::as_str) {
            let ended: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_events WHERE session_id=$1 AND event_type='RV_USER_FINISHED'")
                .bind(session_id).fetch_one(&mut **transaction).await.map_err(|error|error.to_string())?;
            if ended > 0 { return Err("RV session was ended by the user; active writes are refused".into()); }
        }
    }
    let research_id_index=match statement.operation {
        DatabaseWriteOperation::ResearchUpdateResearchProjects01 | DatabaseWriteOperation::ResearchUpdateResearchProjects02=>Some(1),
        DatabaseWriteOperation::ResearchUpdateResearchProjects03 | DatabaseWriteOperation::ResearchUpdateResearchProjects04 => Some(2),
        DatabaseWriteOperation::ResearchInsertResearchConditions01 | DatabaseWriteOperation::ResearchInsertResearchAssignments01 | DatabaseWriteOperation::ResearchInsertBlindingMappings01 | DatabaseWriteOperation::ResearchInsertResearchResults01=>Some(1),
        DatabaseWriteOperation::SessionsInsertRvSessions01=>Some(6),
        DatabaseWriteOperation::TargetsInsertTargetUsage01=>Some(3),
        _=>None,
    };
    let mut research_id=research_id_index.and_then(|index|statement.values.get(index)).and_then(JsonValue::as_str).map(str::to_owned);
    if matches!(statement.operation,DatabaseWriteOperation::ResearchUpdateResearchAssignments01) {
        if let Some(id)=statement.values.get(2).and_then(JsonValue::as_str){research_id=sqlx::query_scalar("SELECT research_project_id FROM research_assignments WHERE id=$1").bind(id).fetch_optional(&mut **transaction).await.map_err(|e|e.to_string())?;}
    }else if let Some(index)=session_value_index {
        if let Some(id)=statement.values.get(index).and_then(JsonValue::as_str){
            research_id=sqlx::query_scalar::<_,Option<String>>("SELECT research_project_id FROM rv_sessions WHERE id=$1").bind(id).fetch_optional(&mut **transaction).await.map_err(|e|e.to_string())?.flatten();
        }
    }
    if matches!(statement.operation,DatabaseWriteOperation::JudgeInsertJudgeScores01) {
        if let Some(id)=statement.values.get(1).and_then(JsonValue::as_str){research_id=sqlx::query_scalar::<_,Option<String>>("SELECT s.research_project_id FROM judge_runs j JOIN rv_sessions s ON s.id=j.session_id WHERE j.id=$1").bind(id).fetch_optional(&mut **transaction).await.map_err(|e|e.to_string())?.flatten();}
    }
    if let Some(id)=research_id {
        if let Some(owned_id)=owned_research {if id!=owned_id {return Err("Research write scope mismatch".into());}}
        let active:i64=sqlx::query_scalar("SELECT COUNT(*) FROM app_settings WHERE key='rvh.workflow.v1:research:' || $1 AND json_extract(value,'$.owner') IS NOT NULL AND json_extract(value,'$.expiresAt') > strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(&id).fetch_one(&mut **transaction).await.map_err(|e|e.to_string())?;
        if active>0 && owned_research!=Some(id.as_str()) {return Err("Research ownership is required for active writes".into());}
        let ended:i64=sqlx::query_scalar("SELECT COUNT(*) FROM app_settings WHERE key='rvh.research.end.v1:' || $1").bind(&id).fetch_one(&mut **transaction).await.map_err(|e|e.to_string())?;
        if ended>0 && !matches!(statement.operation,DatabaseWriteOperation::ResearchUpdateResearchProjects01|DatabaseWriteOperation::ResearchUpdateResearchProjects02) {return Err("Research execution was ended by the user; active writes are refused".into());}
    }
    if owned_research.is_some() && matches!(statement.operation,DatabaseWriteOperation::AiCenterUpdateAiIdentities01|DatabaseWriteOperation::AiCenterInsertAiIdentities01|DatabaseWriteOperation::AiCenterInsertAiNoteSettings01|DatabaseWriteOperation::AiCenterUpdateAiNoteSettings01|DatabaseWriteOperation::AiCenterUpdateAiNoteSettings02|DatabaseWriteOperation::AiCenterInsertAiNoteReflectionRuns01|DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns01|DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns02|DatabaseWriteOperation::AiCenterInsertAiNoteVersions01|DatabaseWriteOperation::AiCenterInsertAiNoteActivationEvents01|DatabaseWriteOperation::AiCenterUpdateAiNoteSettings03|DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns03|DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns04|DatabaseWriteOperation::AiCenterInsertAiNoteActivationEvents02|DatabaseWriteOperation::AiCenterUpdateAiNoteVersions01|DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns05|DatabaseWriteOperation::AiCenterUpdateAiNoteActivationEvents01|DatabaseWriteOperation::AiCenterUpdateAiNoteVersions02|DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns06|DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns07|DatabaseWriteOperation::AiCenterUpdateAiNoteActivationEvents02|DatabaseWriteOperation::FieldGuideInsertSettings01|DatabaseWriteOperation::FieldGuideInsertVersions01|DatabaseWriteOperation::FieldGuideInsertActivationEvents01|DatabaseWriteOperation::FieldGuideUpdateSettings01|DatabaseWriteOperation::FieldGuideUpdateLegacyBaselines01|DatabaseWriteOperation::FieldGuideUpdateSettings02) {return Err("Research learning is read-only".into());}
    let mut query = sqlx::query(statement.operation.sql());
    if matches!(statement.operation, DatabaseWriteOperation::SettingsModelsInsertAppSettings01 | DatabaseWriteOperation::SettingsModelsDeleteAppSettings01)
        && statement.values.first().and_then(JsonValue::as_str).is_some_and(|key| key.starts_with("rvh.workflow.v1:") || key.starts_with("rvh.research.end.v1:") || key.starts_with(crate::research_evaluation::PREFIX)) {
        return Err("Workflow ownership keys are reserved for the ownership command".into());
    }
    for value in statement.values {
        query = match value {
            JsonValue::Null => query.bind(Option::<String>::None),
            JsonValue::Bool(value) => query.bind(value),
            JsonValue::Number(value) => {
                if let Some(value) = value.as_i64() {
                    query.bind(value)
                } else if let Some(value) = value.as_u64() {
                    if value <= i64::MAX as u64 { query.bind(value as i64) } else { query.bind(value as f64) }
                } else {
                    query.bind(value.as_f64().unwrap_or_default())
                }
            }
            JsonValue::String(value) => query.bind(value),
            structured @ (JsonValue::Array(_) | JsonValue::Object(_)) => query.bind(structured.to_string()),
        };
    }
    let rows = query.execute(&mut **transaction).await.map(|result| result.rows_affected()).map_err(|error| error.to_string())?;
    // This runs inside both ordinary and fenced transactions, before any child
    // statements. A rejected parent is a conflict, never a successful no-op.
    if matches!(statement.operation, DatabaseWriteOperation::TelepathicUpsertSeries01) && rows != 1 {
        return Err("Stale telepathic archive revision conflict".to_string());
    }
    Ok(rows)
}

pub(crate) async fn sqlite_pool(db_instances: &State<'_, DbInstances>) -> Result<sqlx::SqlitePool, String> {
    let instances = db_instances.0.read().await;
    match instances.get(DATABASE_URL) {
        Some(DbPool::Sqlite(pool)) => Ok(pool.clone()),
        None => Err("RV Harness database is not loaded".to_string()),
    }
}

fn validate_read_query_shape(query: &str) -> Result<(), String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("database read query is empty".to_string());
    }
    if trimmed.contains(';') {
        return Err("database read channel accepts exactly one statement".to_string());
    }
    let keyword = trimmed
        .split_whitespace()
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    if keyword != "SELECT" && keyword != "WITH" {
        return Err("database read channel accepts SELECT/WITH statements only".to_string());
    }
    Ok(())
}

async fn open_read_only_connection(path: &std::path::Path) -> Result<SqliteConnection, String> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .create_if_missing(false)
        .foreign_keys(true);
    let mut connection = SqliteConnection::connect_with(&options)
        .await
        .map_err(|error| format!("read-only database cannot be opened: {error}"))?;
    sqlx::query("PRAGMA query_only = ON")
        .execute(&mut connection)
        .await
        .map_err(|error| format!("read-only database guard cannot be enabled: {error}"))?;
    Ok(connection)
}

fn row_to_json(row: &SqliteRow) -> Result<JsonValue, String> {
    let mut object = JsonMap::new();
    for (index, column) in row.columns().iter().enumerate() {
        let raw = row.try_get_raw(index).map_err(|error| error.to_string())?;
        let value = if raw.is_null() {
            JsonValue::Null
        } else {
            let type_info = raw.type_info();
            match type_info.name() {
                "INTEGER" | "NUMERIC" => row
                    .try_get::<i64, _>(index)
                    .map(JsonValue::from)
                    .unwrap_or(JsonValue::Null),
                "REAL" => row
                    .try_get::<f64, _>(index)
                    .map(JsonValue::from)
                    .unwrap_or(JsonValue::Null),
                "TEXT" => row
                    .try_get::<String, _>(index)
                    .map(JsonValue::from)
                    .unwrap_or(JsonValue::Null),
                "BOOLEAN" => row
                    .try_get::<bool, _>(index)
                    .map(JsonValue::from)
                    .unwrap_or(JsonValue::Null),
                "BLOB" => row
                    .try_get::<Vec<u8>, _>(index)
                    .map(|value| JsonValue::Array(value.into_iter().map(JsonValue::from).collect()))
                    .unwrap_or(JsonValue::Null),
                "NULL" => JsonValue::Null,
                other => return Err(format!("unsupported SQLite result type: {other}")),
            }
        };
        object.insert(column.name().to_string(), value);
    }
    Ok(JsonValue::Object(object))
}

async fn execute_read_only_query(
    path: &std::path::Path,
    query: &str,
    values: Vec<JsonValue>,
) -> Result<Vec<JsonValue>, String> {
    validate_read_query_shape(query)?;
    let mut connection = open_read_only_connection(path).await?;
    let mut statement = sqlx::query(query);
    for value in values {
        if value.is_null() {
            statement = statement.bind(None::<JsonValue>);
        } else if value.is_string() {
            statement = statement.bind(value.as_str().unwrap_or_default().to_owned());
        } else if let Some(number) = value.as_number() {
            statement = statement.bind(number.as_f64().unwrap_or_default());
        } else {
            statement = statement.bind(value);
        }
    }
    let rows = statement
        .fetch_all(&mut connection)
        .await
        .map_err(|error| error.to_string())?;
    let output = rows.iter().map(row_to_json).collect::<Result<Vec<_>, _>>()?;
    connection.close().await.map_err(|error| error.to_string())?;
    Ok(output)
}

#[tauri::command]
pub async fn database_initialize(db_instances: State<'_, DbInstances>) -> Result<(), String> {
    let pool = sqlite_pool(&db_instances).await?;
    let mode: String = sqlx::query_scalar("PRAGMA journal_mode = WAL")
        .fetch_one(&pool)
        .await
        .map_err(|error| error.to_string())?;
    if !mode.eq_ignore_ascii_case("wal") {
        return Err(format!("database journal mode initialization returned {mode}"));
    }
    Ok(())
}

#[tauri::command]
pub async fn database_select_readonly(
    app: tauri::AppHandle,
    query: String,
    values: Vec<JsonValue>,
) -> Result<Vec<JsonValue>, String> {
    let path = crate::storage::database_path(&app)?;
    execute_read_only_query(&path, &query, values).await
}

#[tauri::command]
pub async fn database_execute_write(
    db_instances: State<'_, DbInstances>,
    statement: DatabaseWriteStatement,
) -> Result<DatabaseWriteResult, String> {
    let pool = sqlite_pool(&db_instances).await?;
    let mut transaction = pool.begin().await.map_err(|error| error.to_string())?;
    let rows_affected = execute_statement(&mut transaction, statement).await?;
    transaction.commit().await.map_err(|error| error.to_string())?;
    Ok(DatabaseWriteResult { rows_affected })
}

#[tauri::command]
pub async fn database_execute_write_batch(
    db_instances: State<'_, DbInstances>,
    statements: Vec<DatabaseWriteStatement>,
) -> Result<Vec<u64>, String> {
    if statements.is_empty() { return Ok(Vec::new()); }
    if statements.len() > MAX_TRANSACTION_STATEMENTS {
        return Err("database transaction contains too many statements".to_string());
    }
    let pool = sqlite_pool(&db_instances).await?;
    let mut transaction = pool.begin().await.map_err(|error| error.to_string())?;
    let mut rows_affected = Vec::with_capacity(statements.len());
    for statement in statements {
        match execute_statement(&mut transaction, statement).await {
            Ok(rows) => rows_affected.push(rows),
            Err(message) => {
                transaction.rollback().await.map_err(|rollback_error| format!("{message}; rollback failed: {rollback_error}"))?;
                return Err(message);
            }
        }
    }
    transaction.commit().await.map_err(|error| error.to_string())?;
    Ok(rows_affected)
}

#[tauri::command]
pub async fn database_execute_telepathic_fenced_write_batch(
    db_instances: State<'_, DbInstances>,
    series_id: String,
    lease_owner: String,
    lease_version: i64,
    statements: Vec<DatabaseWriteStatement>,
) -> Result<Vec<u64>, String> {
    if statements.is_empty() { return Ok(Vec::new()); }
    if statements.len() > MAX_TRANSACTION_STATEMENTS {
        return Err("database transaction contains too many statements".to_string());
    }
    let pool = sqlite_pool(&db_instances).await?;
    execute_telepathic_fenced_batch(&pool, &series_id, &lease_owner, lease_version, statements).await
}

// A retry re-enters this function and checks the current lease inside a fresh
// write transaction. BEGIN IMMEDIATE avoids a SELECT -> writer upgrade racing
// the native heartbeat. Only a confirmed rollback may expose a retryable error.
async fn execute_telepathic_fenced_batch(
    pool: &sqlx::SqlitePool,
    series_id: &str,
    lease_owner: &str,
    lease_version: i64,
    statements: Vec<DatabaseWriteStatement>,
) -> Result<Vec<u64>, String> {
    let mut transaction = pool.begin_with("BEGIN IMMEDIATE").await.map_err(|error| error.to_string())?;
    let outcome = async {
        let lease_valid: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM telepathic_series WHERE id=$1 AND run_lease_owner=$2 AND run_lease_version=$3 AND run_lease_expires_at IS NOT NULL AND run_lease_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')",
        )
        .bind(series_id)
        .bind(lease_owner)
        .bind(lease_version)
        .fetch_one(&mut *transaction)
        .await
        .map_err(|error| error.to_string())?;
        if lease_valid != 1 {
            return Err("telepathic series lease lost before fenced checkpoint".to_string());
        }
        let mut rows_affected = Vec::with_capacity(statements.len());
        for statement in statements {
            rows_affected.push(execute_statement(&mut transaction, statement).await?);
        }
        Ok(rows_affected)
    }.await;
    match outcome {
        Ok(rows) => {
            // A failed commit acknowledgement is not proof of rollback. Do not
            // replay the batch automatically, even when its text mentions BUSY.
            transaction.commit().await.map_err(|error| format!("[sqlite-no-retry] telepathic commit outcome requires checkpoint inspection: {error}"))?;
            Ok(rows)
        }
        Err(message) => {
            transaction.rollback().await.map_err(|error| format!("[sqlite-no-retry] {message}; rollback failed: {error}"))?;
            Err(message)
        }
    }
}

#[tauri::command]
pub async fn database_execute_post_reveal_review_fenced_write_batch(
    db_instances: State<'_, DbInstances>,
    session_id: String,
    lease_owner: String,
    lease_version: i64,
    statements: Vec<DatabaseWriteStatement>,
) -> Result<Vec<u64>, String> {
    if statements.is_empty() { return Ok(Vec::new()); }
    if statements.len() > MAX_TRANSACTION_STATEMENTS {
        return Err("database transaction contains too many statements".to_string());
    }
    let pool = sqlite_pool(&db_instances).await?;
    let mut transaction = pool.begin().await.map_err(|error| error.to_string())?;
    let lease_valid: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM rv_sessions WHERE id=$1 AND post_reveal_review_lease_owner=$2 AND post_reveal_review_lease_version=$3 AND post_reveal_review_lease_expires_at IS NOT NULL AND post_reveal_review_lease_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')",
    )
    .bind(&session_id)
    .bind(&lease_owner)
    .bind(lease_version)
    .fetch_one(&mut *transaction)
    .await
    .map_err(|error| error.to_string())?;
    if lease_valid != 1 {
        transaction.rollback().await.map_err(|error| error.to_string())?;
        return Err("post-Reveal review lease lost before fenced checkpoint".to_string());
    }
    let mut rows_affected = Vec::with_capacity(statements.len());
    for statement in statements {
        match execute_statement(&mut transaction, statement).await {
            Ok(rows) => rows_affected.push(rows),
            Err(message) => {
                transaction.rollback().await.map_err(|rollback_error| format!("{message}; rollback failed: {rollback_error}"))?;
                return Err(message);
            }
        }
    }
    transaction.commit().await.map_err(|error| error.to_string())?;
    Ok(rows_affected)
}

#[tauri::command]
pub async fn database_snapshot(
    app: tauri::AppHandle,
    db_instances: State<'_, DbInstances>,
    destination_path: String,
) -> Result<(), String> {
    if destination_path.trim().is_empty() { return Err("snapshot destination is empty".to_string()); }
    let destination = crate::storage::validate_database_snapshot_destination(&app, &destination_path)?;
    let pool = sqlite_pool(&db_instances).await?;
    sqlx::query("VACUUM INTO $1")
        .bind(destination.to_string_lossy().to_string())
        .execute(&pool)
        .await
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ControlledPurgeKind {
    Profile,
    Workspace,
    Conversation,
    RvSession,
    Training,
    Research,
    Target,
    TelepathicSeries,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlledPurgeRequest {
    kind: ControlledPurgeKind,
    id: String,
    #[serde(default)]
    expected_archive_revision: Option<i64>,
}

async fn purge_exec(transaction: &mut Transaction<'_, Sqlite>, sql: &'static str, id: &str) -> Result<u64, String> {
    sqlx::query(sql).bind(id).execute(&mut **transaction).await.map(|r| r.rows_affected()).map_err(|e| e.to_string())
}

async fn ensure_archived(transaction: &mut Transaction<'_, Sqlite>, table: &'static str, id: &str) -> Result<(), String> {
    let sql = match table {
        "profiles" => "SELECT COUNT(*) FROM profiles WHERE id = $1 AND archived_at IS NOT NULL",
        "workspaces" => "SELECT COUNT(*) FROM workspaces WHERE id = $1 AND archived_at IS NOT NULL",
        "chat_threads" => "SELECT COUNT(*) FROM chat_threads WHERE id = $1 AND archived_at IS NOT NULL",
        "rv_sessions" => "SELECT COUNT(*) FROM rv_sessions WHERE id = $1 AND archived_at IS NOT NULL",
        "training_runs" => "SELECT COUNT(*) FROM training_runs WHERE id = $1 AND archived_at IS NOT NULL",
        "research_projects" => "SELECT COUNT(*) FROM research_projects WHERE id = $1 AND archived_at IS NOT NULL",
        "targets" => "SELECT COUNT(*) FROM targets WHERE id = $1 AND collection = 'user' AND archived_at IS NOT NULL",
        "telepathic_series" => "SELECT COUNT(*) FROM telepathic_series WHERE id=$1 AND json_valid(plan_json) AND json_type(plan_json,'$._runtime.archivedAt')='text' AND length(trim(json_extract(plan_json,'$._runtime.archivedAt')))>0",
        _ => return Err("unsupported purge entity".to_string()),
    };
    let count: i64 = sqlx::query_scalar(sql).bind(id).fetch_one(&mut **transaction).await.map_err(|e| e.to_string())?;
    if count != 1 { return Err("Permanent Delete is available only for an archived record.".to_string()); }
    Ok(())
}

#[tauri::command]
pub async fn database_controlled_purge(
    db_instances: State<'_, DbInstances>,
    request: ControlledPurgeRequest,
) -> Result<(), String> {
    if request.id.trim().is_empty() { return Err("purge id is empty".to_string()); }
    let pool = sqlite_pool(&db_instances).await?;
    controlled_purge_with_pool(&pool, request).await
}

async fn controlled_purge_with_pool(pool: &sqlx::SqlitePool, request: ControlledPurgeRequest) -> Result<(), String> {
    if request.id.trim().is_empty() { return Err("purge id is empty".to_string()); }
    let mut tx = pool.begin().await.map_err(|error| error.to_string())?;

    let table = match request.kind {
        ControlledPurgeKind::Profile => "profiles",
        ControlledPurgeKind::Workspace => "workspaces",
        ControlledPurgeKind::Conversation => "chat_threads",
        ControlledPurgeKind::RvSession => "rv_sessions",
        ControlledPurgeKind::Training => "training_runs",
        ControlledPurgeKind::Research => "research_projects",
        ControlledPurgeKind::Target => "targets",
        ControlledPurgeKind::TelepathicSeries => "telepathic_series",
    };
    ensure_archived(&mut tx, table, &request.id).await?;

    if matches!(request.kind, ControlledPurgeKind::TelepathicSeries) {
        let expected = request.expected_archive_revision.ok_or_else(|| "Telepathy purge requires the Deletion Preview archive revision.".to_string())?;
        let actual: i64 = sqlx::query_scalar("SELECT COALESCE(json_extract(plan_json,'$._runtime.archiveRevision'),0) FROM telepathic_series WHERE id=$1")
            .bind(&request.id).fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;
        if expected < 0 || expected != actual { return Err("Telepathy changed after Deletion Preview.".to_string()); }
        let blocked: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM telepathic_series WHERE id=$1 AND (status='running' OR (run_lease_owner IS NOT NULL AND (run_lease_expires_at IS NULL OR julianday(run_lease_expires_at) IS NULL OR run_lease_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))))")
            .bind(&request.id).fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;
        if blocked > 0 { return Err("Stop Telepathy execution or wait for its lease before deleting.".to_string()); }
    }
    if matches!(request.kind, ControlledPurgeKind::Profile | ControlledPurgeKind::Workspace) {
        let sql = if matches!(request.kind, ControlledPurgeKind::Workspace) {
            "SELECT COUNT(*) FROM telepathic_series s WHERE s.series_workspace_id=$1 OR EXISTS (SELECT 1 FROM telepathic_participants p WHERE p.series_id=s.id AND p.workspace_id=$1)"
        } else {
            "SELECT COUNT(*) FROM telepathic_series s WHERE s.series_workspace_id IN (SELECT id FROM workspaces WHERE profile_id=$1) OR EXISTS (SELECT 1 FROM telepathic_participants p WHERE p.series_id=s.id AND (p.profile_id=$1 OR p.workspace_id IN (SELECT id FROM workspaces WHERE profile_id=$1)))"
        };
        let count: i64 = sqlx::query_scalar(sql).bind(&request.id).fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;
        if count > 0 { return Err("Delete Telepathy series referencing this Profile/Workspace first.".to_string()); }
    }

    if matches!(request.kind, ControlledPurgeKind::RvSession) {
        let research_owned: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM rv_sessions WHERE id = $1 AND research_project_id IS NOT NULL")
            .bind(&request.id).fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;
        let training_owned: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM training_runs t WHERE json_valid(t.record_json) AND (EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(t.record_json, '$.sessionIds'), '[]')) WHERE value = $1) OR json_extract(t.record_json, '$.activeTargetCheckpoint.sessionId') = $1)"
        ).bind(&request.id).fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;
        if research_owned > 0 { return Err("Research-owned sessions are deleted with their Research project.".to_string()); }
        if training_owned > 0 { return Err("Training-owned sessions are deleted with their Training run.".to_string()); }
    }

    if matches!(request.kind, ControlledPurgeKind::Target) {
        let unfinished_training: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM training_runs t WHERE json_valid(t.record_json) AND COALESCE(json_extract(t.record_json, '$.status'), '') != 'Completed' AND EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(t.record_json, '$.targetIds'), '[]')) WHERE value = $1)"
        ).bind(&request.id).fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;
        let unfinished_research: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM research_projects r WHERE r.state NOT IN ('Complete','Interrupted','Failed') AND NOT EXISTS (SELECT 1 FROM app_settings WHERE key='rvh.research.end.v1:' || r.id) AND json_valid(r.config_json) AND EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(r.config_json, '$.targetIds'), '[]')) WHERE value = $1)"
        ).bind(&request.id).fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;
        if unfinished_training > 0 || unfinished_research > 0 {
            return Err("Target is still required by unfinished work.".to_string());
        }
    }

    sqlx::query("DELETE FROM controlled_purge_context").execute(&mut *tx).await.map_err(|e| e.to_string())?;
    sqlx::query("INSERT INTO controlled_purge_context (id, reason, started_at) VALUES (1, 'SECURITY-IPC-1C controlled purge', datetime('now'))")
        .execute(&mut *tx).await.map_err(|e| e.to_string())?;

    let result: Result<(), String> = async {
        match request.kind {
            ControlledPurgeKind::Profile => {
                purge_exec(&mut tx, "DELETE FROM app_settings WHERE key IN (SELECT 'rvh.research.end.v1:' || id FROM research_projects WHERE workspace_id IN (SELECT id FROM workspaces WHERE profile_id=$1)) OR key IN (SELECT 'rvh.workflow.v1:research:' || id FROM research_projects WHERE workspace_id IN (SELECT id FROM workspaces WHERE profile_id=$1)) OR key IN (SELECT a.key FROM app_settings a JOIN research_projects r ON substr(a.key,1,length('rvh.research.evaluation.v1:' || r.id || ':'))='rvh.research.evaluation.v1:' || r.id || ':' WHERE substr(a.key,1,27)='rvh.research.evaluation.v1:' AND r.workspace_id IN (SELECT id FROM workspaces WHERE profile_id=$1))", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM target_usage WHERE profile_id = $1 OR session_id IN (SELECT id FROM rv_sessions WHERE profile_id = $1) OR research_project_id IN (SELECT id FROM research_projects WHERE workspace_id IN (SELECT id FROM workspaces WHERE profile_id = $1))", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM ai_note_activation_events WHERE ai_identity_id IN (SELECT id FROM ai_identities WHERE profile_id = $1)", &request.id).await?;
                purge_exec(&mut tx, "UPDATE ai_note_settings SET active_version_id = NULL WHERE ai_identity_id IN (SELECT id FROM ai_identities WHERE profile_id = $1)", &request.id).await?;
                purge_exec(&mut tx, "UPDATE ai_note_versions SET base_version_id = NULL WHERE ai_identity_id IN (SELECT id FROM ai_identities WHERE profile_id = $1)", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM ai_note_versions WHERE ai_identity_id IN (SELECT id FROM ai_identities WHERE profile_id = $1)", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM ai_note_reflection_runs WHERE ai_identity_id IN (SELECT id FROM ai_identities WHERE profile_id = $1)", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM ai_note_settings WHERE ai_identity_id IN (SELECT id FROM ai_identities WHERE profile_id = $1)", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM ai_identities WHERE profile_id = $1", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM rv_sessions WHERE profile_id = $1", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM training_runs WHERE json_valid(record_json) AND (json_extract(record_json, '$.profileId') = $1 OR json_extract(record_json, '$.workspaceId') IN (SELECT id FROM workspaces WHERE profile_id = $1))", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM app_settings WHERE key = 'rvh.workflow.v1:' || $1", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM profiles WHERE id = $1 AND archived_at IS NOT NULL", &request.id).await?;
            }
            ControlledPurgeKind::Workspace => {
                purge_exec(&mut tx, "DELETE FROM app_settings WHERE key IN (SELECT 'rvh.research.end.v1:' || id FROM research_projects WHERE workspace_id=$1) OR key IN (SELECT 'rvh.workflow.v1:research:' || id FROM research_projects WHERE workspace_id=$1) OR key IN (SELECT a.key FROM app_settings a JOIN research_projects r ON substr(a.key,1,length('rvh.research.evaluation.v1:' || r.id || ':'))='rvh.research.evaluation.v1:' || r.id || ':' WHERE substr(a.key,1,27)='rvh.research.evaluation.v1:' AND r.workspace_id=$1)", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM target_usage WHERE session_id IN (SELECT id FROM rv_sessions WHERE workspace_id = $1) OR research_project_id IN (SELECT id FROM research_projects WHERE workspace_id = $1)", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM training_runs WHERE json_valid(record_json) AND json_extract(record_json, '$.workspaceId') = $1", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM workspaces WHERE id = $1 AND archived_at IS NOT NULL", &request.id).await?;
            }
            ControlledPurgeKind::Conversation => { purge_exec(&mut tx, "DELETE FROM chat_threads WHERE id = $1 AND archived_at IS NOT NULL", &request.id).await?; }
            ControlledPurgeKind::RvSession => {
                purge_exec(&mut tx, "DELETE FROM target_usage WHERE session_id = $1", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM rv_sessions WHERE id = $1 AND archived_at IS NOT NULL", &request.id).await?;
            }
            ControlledPurgeKind::Training => {
                purge_exec(&mut tx, "DELETE FROM target_usage WHERE session_id IN (SELECT value FROM training_runs t, json_each(COALESCE(json_extract(t.record_json, '$.sessionIds'), '[]')) WHERE t.id = $1) OR session_id = (SELECT json_extract(record_json, '$.activeTargetCheckpoint.sessionId') FROM training_runs WHERE id = $1)", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM rv_sessions WHERE id IN (SELECT value FROM training_runs t, json_each(COALESCE(json_extract(t.record_json, '$.sessionIds'), '[]')) WHERE t.id = $1) OR id = (SELECT json_extract(record_json, '$.activeTargetCheckpoint.sessionId') FROM training_runs WHERE id = $1)", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM training_runs WHERE id = $1 AND archived_at IS NOT NULL", &request.id).await?;
            }
            ControlledPurgeKind::Research => {
                purge_exec(&mut tx, "DELETE FROM app_settings WHERE key IN (SELECT 'rvh.research.end.v1:' || id FROM research_projects WHERE id=$1) OR key IN (SELECT 'rvh.workflow.v1:research:' || id FROM research_projects WHERE id=$1) OR key IN (SELECT a.key FROM app_settings a JOIN research_projects r ON substr(a.key,1,length('rvh.research.evaluation.v1:' || r.id || ':'))='rvh.research.evaluation.v1:' || r.id || ':' WHERE substr(a.key,1,27)='rvh.research.evaluation.v1:' AND r.id=$1)", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM target_usage WHERE research_project_id = $1 OR session_id IN (SELECT id FROM rv_sessions WHERE research_project_id = $1)", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM exports WHERE research_project_id = $1", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM rv_sessions WHERE research_project_id = $1", &request.id).await?;
                purge_exec(&mut tx, "DELETE FROM research_projects WHERE id = $1 AND archived_at IS NOT NULL", &request.id).await?;
            }
            ControlledPurgeKind::Target => { purge_exec(&mut tx, "DELETE FROM targets WHERE id = $1 AND collection = 'user' AND archived_at IS NOT NULL", &request.id).await?; }
            ControlledPurgeKind::TelepathicSeries => {
                // FK cascade is explicit in schema 028: participants, rounds,
                // targets, blind, reflections and calls. Runtime evidence lives
                // in plan_json. Global learning and external files are retained.
                let affected = purge_exec(&mut tx, "DELETE FROM telepathic_series WHERE id=$1 AND json_type(plan_json,'$._runtime.archivedAt')='text' AND length(trim(json_extract(plan_json,'$._runtime.archivedAt')))>0", &request.id).await?;
                if affected != 1 { return Err("Telepathy changed before deletion.".to_string()); }
            }
        }
        Ok(())
    }.await;

    if let Err(message) = result {
        let _ = tx.rollback().await;
        return Err(message);
    }
    sqlx::query("DELETE FROM controlled_purge_context WHERE id = 1").execute(&mut *tx).await.map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn checkpoint_pool() -> sqlx::SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1)
            .connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql("CREATE TABLE telepathic_series(id TEXT PRIMARY KEY, run_lease_owner TEXT, run_lease_version INTEGER, run_lease_expires_at TEXT); INSERT INTO telepathic_series VALUES('s','owner',1,'2999-01-01T00:00:00.000Z'); CREATE TABLE app_settings(key TEXT PRIMARY KEY NOT NULL, value TEXT, updated_at TEXT);")
            .execute(&pool).await.unwrap();
        pool
    }

    fn checkpoint_statement(key: JsonValue) -> DatabaseWriteStatement {
        DatabaseWriteStatement { operation: DatabaseWriteOperation::SettingsModelsInsertAppSettings01,
            values: vec![key, JsonValue::from("accepted"), JsonValue::from("t")] }
    }

    #[tokio::test]
    async fn checkpoint_rechecks_owner_version_and_expiry_on_every_attempt() {
        let pool = checkpoint_pool().await;
        for update in [
            "UPDATE telepathic_series SET run_lease_owner='other'",
            "UPDATE telepathic_series SET run_lease_owner='owner',run_lease_version=2",
            "UPDATE telepathic_series SET run_lease_version=1,run_lease_expires_at='2000-01-01T00:00:00.000Z'",
        ] {
            sqlx::query(update).execute(&pool).await.unwrap();
            let error = execute_telepathic_fenced_batch(&pool, "s", "owner", 1, vec![checkpoint_statement(JsonValue::from("result"))]).await.unwrap_err();
            assert!(error.contains("lease lost"));
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app_settings").fetch_one(&pool).await.unwrap();
            assert_eq!(count, 0);
        }
        pool.close().await;
    }

    #[tokio::test]
    async fn checkpoint_rolls_back_the_whole_batch_before_a_later_attempt() {
        let pool = checkpoint_pool().await;
        assert!(execute_telepathic_fenced_batch(&pool, "s", "owner", 1, vec![
            checkpoint_statement(JsonValue::from("first")), checkpoint_statement(JsonValue::Null)
        ]).await.is_err());
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app_settings").fetch_one(&pool).await.unwrap();
        assert_eq!(count, 0);
        assert_eq!(execute_telepathic_fenced_batch(&pool, "s", "owner", 1, vec![checkpoint_statement(JsonValue::from("first"))]).await.unwrap(), vec![1]);
        pool.close().await;
    }

    #[tokio::test]
    async fn checkpoint_waits_for_a_native_writer_then_rejects_its_stale_lease() {
        let directory = temp_read_case("checkpoint");
        let path = directory.join("checkpoint.sqlite");
        let options = SqliteConnectOptions::new().filename(&path).create_if_missing(true)
            .busy_timeout(std::time::Duration::from_secs(5));
        let pool = sqlx::sqlite::SqlitePoolOptions::new().max_connections(2).connect_with(options).await.unwrap();
        sqlx::raw_sql("CREATE TABLE telepathic_series(id TEXT PRIMARY KEY, run_lease_owner TEXT, run_lease_version INTEGER, run_lease_expires_at TEXT); INSERT INTO telepathic_series VALUES('s','owner',1,'2999-01-01T00:00:00.000Z'); CREATE TABLE app_settings(key TEXT PRIMARY KEY NOT NULL, value TEXT, updated_at TEXT);").execute(&pool).await.unwrap();
        let mut native_writer = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        sqlx::query("UPDATE telepathic_series SET run_lease_version=2").execute(&mut *native_writer).await.unwrap();
        {
            // Drop the pinned future and its connection state before pool teardown.
            let pending = execute_telepathic_fenced_batch(&pool, "s", "owner", 1, vec![checkpoint_statement(JsonValue::from("late"))]);
            tokio::pin!(pending);
            tokio::select! {
                result = &mut pending => panic!("checkpoint passed a held write lock: {result:?}"),
                _ = tokio::time::sleep(std::time::Duration::from_millis(50)) => {}
            }
            native_writer.commit().await.unwrap();
            assert!(pending.await.unwrap_err().contains("lease lost"));
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app_settings").fetch_one(&pool).await.unwrap();
            assert_eq!(count, 0);
        }
        pool.close().await;
        drop(pool);
        // SQLx's SQLite worker or a Windows scanner may release the file handle
        // just after close(). Retry only sharing/lock violations, never hide errors.
        for attempt in 0..40 {
            match std::fs::remove_dir_all(&directory) {
                Ok(()) => break,
                Err(error) if cfg!(windows)
                    && matches!(error.raw_os_error(), Some(32 | 33))
                    && attempt < 39 =>
                {
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
                Err(error) => panic!("checkpoint test cleanup failed for {}: {error}", directory.display()),
            }
        }
    }

    async fn telepathic_purge_pool() -> sqlx::SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql("PRAGMA foreign_keys=ON; CREATE TABLE profiles(id TEXT PRIMARY KEY, archived_at TEXT); CREATE TABLE workspaces(id TEXT PRIMARY KEY, profile_id TEXT, archived_at TEXT); INSERT INTO profiles VALUES('p','t'); INSERT INTO workspaces VALUES('w','p','t'); CREATE TABLE controlled_purge_context(id INTEGER PRIMARY KEY,reason TEXT,started_at TEXT);")
            .execute(&pool).await.unwrap();
        sqlx::raw_sql(include_str!("../migrations/028_telepathic_exchange_series.sql")).execute(&pool).await.unwrap();
        sqlx::raw_sql(include_str!("../migrations/029_telepathic_series_run_lease.sql")).execute(&pool).await.unwrap();
        for id in ["one", "two"] {
            sqlx::query("INSERT INTO telepathic_series(id,series_workspace_id,mode,language,status,config_json,plan_json,created_at,updated_at) VALUES($1,'w','ai_ai_training','en','paused','{}',$2,'t','t')")
                .bind(id).bind(r#"{"_runtime":{"version":1,"archivedAt":"t","archiveRevision":1,"transcript":[{"text":"hidden"}]}}"#).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO telepathic_participants(series_id,participant_id,kind,display_name,profile_id,workspace_id) VALUES($1,'a','ai','A','p','w')").bind(id).execute(&pool).await.unwrap();
            let round = format!("{id}-round");
            sqlx::query("INSERT INTO telepathic_rounds(id,series_id,round_number,sender_participant_id,status) VALUES($1,$2,1,'a','blind')").bind(&round).bind(id).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO telepathic_targets(round_id,sender_participant_id,content,content_sha256,status,locked_at) VALUES($1,'a','secret','hash','locked','t')").bind(&round).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO telepathic_blind_submissions(round_id,participant_id,status,first_text,content_sha256,sealed_at) VALUES($1,'a','sealed','blind','hash','t')").bind(&round).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO telepathic_reflections(round_id,participant_id,role,reflection_text) VALUES($1,'a','receiver','reflection')").bind(&round).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO telepathic_provider_calls(id,series_id,round_id,participant_id,call_stage,technical_attempt,status,scope_key,request_sha256,created_at,updated_at) VALUES($1,$2,$3,'a','receiver_first',1,'succeeded','scope','hash','t','t')").bind(format!("{id}-call")).bind(id).bind(&round).execute(&pool).await.unwrap();
        }
        pool
    }

    fn telepathic_purge_request(id: &str, revision: i64) -> ControlledPurgeRequest {
        serde_json::from_value(serde_json::json!({"kind":"telepathic_series","id":id,"expectedArchiveRevision":revision})).unwrap()
    }

    #[tokio::test]
    async fn controlled_telepathic_purge_rechecks_revision_archive_lease_and_preserves_other_series() {
        let pool = telepathic_purge_pool().await;
        assert!(controlled_purge_with_pool(&pool, telepathic_purge_request("one", 0)).await.is_err());
        sqlx::query("UPDATE telepathic_series SET plan_json=json_remove(plan_json,'$._runtime.archivedAt') WHERE id='one'").execute(&pool).await.unwrap();
        assert!(controlled_purge_with_pool(&pool, telepathic_purge_request("one", 1)).await.is_err());
        sqlx::query("UPDATE telepathic_series SET plan_json=json_set(plan_json,'$._runtime.archivedAt','t','$._runtime.archiveRevision',2),run_lease_owner='owner',run_lease_expires_at='2999-01-01T00:00:00.000Z' WHERE id='one'").execute(&pool).await.unwrap();
        assert!(controlled_purge_with_pool(&pool, telepathic_purge_request("one", 2)).await.is_err());
        let parent: ControlledPurgeRequest = serde_json::from_value(serde_json::json!({"kind":"workspace","id":"w"})).unwrap();
        assert!(controlled_purge_with_pool(&pool, parent).await.is_err());
        sqlx::query("UPDATE telepathic_series SET run_lease_expires_at='2000-01-01T00:00:00.000Z' WHERE id='one'").execute(&pool).await.unwrap();
        controlled_purge_with_pool(&pool, telepathic_purge_request("one", 2)).await.unwrap();
        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM telepathic_series WHERE id='two'").fetch_one(&pool).await.unwrap();
        assert_eq!(remaining, 1);
        let calls: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM telepathic_provider_calls").fetch_one(&pool).await.unwrap();
        assert_eq!(calls, 1);
        let check: String = sqlx::query_scalar("PRAGMA integrity_check").fetch_one(&pool).await.unwrap();
        assert_eq!(check, "ok");
        assert!(sqlx::query("PRAGMA foreign_key_check").fetch_all(&pool).await.unwrap().is_empty());
        pool.close().await;
    }

    #[tokio::test]
    async fn controlled_telepathic_purge_rolls_back_every_child_and_context_on_failure() {
        let pool = telepathic_purge_pool().await;
        sqlx::raw_sql("CREATE TRIGGER injected_purge_failure BEFORE DELETE ON telepathic_blind_submissions BEGIN SELECT RAISE(ABORT,'injected failure'); END;").execute(&pool).await.unwrap();
        assert!(controlled_purge_with_pool(&pool, telepathic_purge_request("one", 1)).await.is_err());
        let roots: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM telepathic_series").fetch_one(&pool).await.unwrap();
        let targets: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM telepathic_targets").fetch_one(&pool).await.unwrap();
        let context: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM controlled_purge_context").fetch_one(&pool).await.unwrap();
        assert_eq!((roots, targets, context), (2, 2, 0));
        pool.close().await;
    }

    fn temp_read_case(label: &str) -> std::path::PathBuf {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("system clock should be after unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "ai-rv-harness-{label}-{}-{nonce}",
            std::process::id()
        ));
        std::fs::create_dir_all(&directory).expect("test directory should be created");
        directory
    }

    async fn create_read_boundary_fixture(path: &std::path::Path) {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .foreign_keys(true);
        let mut connection = SqliteConnection::connect_with(&options)
            .await
            .expect("fixture database should open");
        sqlx::query("CREATE TABLE guarded_rows (id INTEGER PRIMARY KEY, value TEXT NOT NULL)")
            .execute(&mut connection)
            .await
            .expect("fixture table should be created");
        sqlx::query("INSERT INTO guarded_rows (id, value) VALUES (1, 'original')")
            .execute(&mut connection)
            .await
            .expect("fixture row should be inserted");
        connection.close().await.expect("fixture database should close");
    }

    async fn fixture_value(path: &std::path::Path) -> String {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .read_only(true)
            .create_if_missing(false);
        let mut connection = SqliteConnection::connect_with(&options)
            .await
            .expect("fixture database should reopen read-only");
        let value: String = sqlx::query_scalar("SELECT value FROM guarded_rows WHERE id = 1")
            .fetch_one(&mut connection)
            .await
            .expect("fixture value should be readable");
        connection.close().await.expect("fixture database should close");
        value
    }

    #[tokio::test]
    async fn read_channel_returns_select_rows() {
        let directory = temp_read_case("readonly-select");
        let database = directory.join("read-boundary.db");
        create_read_boundary_fixture(&database).await;

        let rows = execute_read_only_query(
            &database,
            "SELECT id, value FROM guarded_rows WHERE id = $1",
            vec![JsonValue::from(1)],
        )
        .await
        .expect("read channel should return rows");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], JsonValue::from(1));
        assert_eq!(rows[0]["value"], JsonValue::from("original"));

        std::fs::remove_dir_all(directory).expect("test directory should be removed");
    }

    #[tokio::test]
    async fn read_channel_preserves_sqlite_result_shapes() {
        let directory = temp_read_case("readonly-shapes");
        let database = directory.join("read-boundary.db");
        let options = SqliteConnectOptions::new()
            .filename(&database)
            .create_if_missing(true);
        let mut connection = SqliteConnection::connect_with(&options)
            .await
            .expect("shape fixture database should open");
        sqlx::query(
            "CREATE TABLE shape_rows (i INTEGER, r REAL, t TEXT, b BLOB, n TEXT)",
        )
        .execute(&mut connection)
        .await
        .expect("shape fixture table should be created");
        sqlx::query("INSERT INTO shape_rows (i, r, t, b, n) VALUES (7, 1.5, 'text', X'0102FF', NULL)")
            .execute(&mut connection)
            .await
            .expect("shape fixture row should be inserted");
        connection
            .close()
            .await
            .expect("shape fixture database should close");

        let rows = execute_read_only_query(
            &database,
            "SELECT i, r, t, b, n FROM shape_rows WHERE i = $1",
            vec![JsonValue::from(7)],
        )
        .await
        .expect("shape fixture should be readable");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["i"], JsonValue::from(7));
        assert_eq!(rows[0]["r"], JsonValue::from(1.5));
        assert_eq!(rows[0]["t"], JsonValue::from("text"));
        assert_eq!(rows[0]["b"], serde_json::json!([1, 2, 255]));
        assert_eq!(rows[0]["n"], JsonValue::Null);

        std::fs::remove_dir_all(directory).expect("test directory should be removed");
    }

    #[tokio::test]
    async fn read_channel_rejects_mutating_returning_statements_without_changes() {
        let directory = temp_read_case("readonly-returning");
        let database = directory.join("read-boundary.db");
        create_read_boundary_fixture(&database).await;

        for query in [
            "DELETE FROM guarded_rows WHERE id = 1 RETURNING id",
            "UPDATE guarded_rows SET value = 'changed' WHERE id = 1 RETURNING id",
            "INSERT INTO guarded_rows (id, value) VALUES (2, 'new') RETURNING id",
        ] {
            assert!(execute_read_only_query(&database, query, Vec::new()).await.is_err());
            assert_eq!(fixture_value(&database).await, "original");
        }

        std::fs::remove_dir_all(directory).expect("test directory should be removed");
    }

    #[tokio::test]
    async fn read_channel_rejects_pragma_attach_and_multiple_statements() {
        let directory = temp_read_case("readonly-shape");
        let database = directory.join("read-boundary.db");
        create_read_boundary_fixture(&database).await;
        let attached = directory.join("attached.db");

        let attempts = [
            "PRAGMA journal_mode = DELETE".to_string(),
            format!("ATTACH DATABASE '{}' AS escaped", attached.to_string_lossy()),
            "SELECT id FROM guarded_rows; DELETE FROM guarded_rows WHERE id = 1 RETURNING id".to_string(),
            "VACUUM INTO 'escaped.db'".to_string(),
        ];
        for query in attempts {
            assert!(execute_read_only_query(&database, &query, Vec::new()).await.is_err());
        }
        assert_eq!(fixture_value(&database).await, "original");
        assert!(!attached.exists(), "ATTACH must not create a file through the read channel");
        assert!(!directory.join("escaped.db").exists(), "VACUUM INTO must not create a file through the read channel");

        std::fs::remove_dir_all(directory).expect("test directory should be removed");
    }

    #[tokio::test]
    async fn stale_telepathic_parent_is_an_error_inside_transaction() {
        let mut connection = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE workspaces (id TEXT PRIMARY KEY)").execute(&mut connection).await.unwrap();
        sqlx::query("INSERT INTO workspaces VALUES ('w')").execute(&mut connection).await.unwrap();
        sqlx::raw_sql(include_str!("../migrations/028_telepathic_exchange_series.sql")).execute(&mut connection).await.unwrap();
        let statement = |plan: &str| DatabaseWriteStatement {
            operation: DatabaseWriteOperation::TelepathicUpsertSeries01,
            values: vec![JsonValue::from("s"), JsonValue::from("w"), JsonValue::from("conversation_exchange"), JsonValue::from("en"), JsonValue::from("paused"), JsonValue::from(0), JsonValue::from("{}"), JsonValue::from(plan), JsonValue::from("t"), JsonValue::from("t")],
        };
        let mut tx = connection.begin().await.unwrap();
        execute_statement(&mut tx, statement(r#"{"_runtime":{"archiveRevision":1,"archivedAt":"saved"}}"#)).await.unwrap();
        tx.commit().await.unwrap();
        for old_plan in ["{}", r#"{"_runtime":{"archiveRevision":0}}"#] {
            let mut tx = connection.begin().await.unwrap();
            sqlx::query("UPDATE telepathic_series SET status='running' WHERE id='s'").execute(&mut *tx).await.unwrap();
            let error = execute_statement(&mut tx, statement(old_plan)).await.unwrap_err();
            assert!(error.contains("revision conflict"));
            tx.rollback().await.unwrap();
            let status: String = sqlx::query_scalar("SELECT status FROM telepathic_series WHERE id='s'").fetch_one(&mut connection).await.unwrap();
            assert_eq!(status, "paused");
        }
    }

    #[tokio::test]
    async fn ended_telepathic_parent_rejects_stale_native_write_and_keeps_archive_support() {
        let mut connection = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE workspaces (id TEXT PRIMARY KEY)").execute(&mut connection).await.unwrap();
        sqlx::query("INSERT INTO workspaces VALUES ('w')").execute(&mut connection).await.unwrap();
        sqlx::raw_sql(include_str!("../migrations/028_telepathic_exchange_series.sql")).execute(&mut connection).await.unwrap();
        let statement = |status: &str, plan: &str| DatabaseWriteStatement {
            operation: DatabaseWriteOperation::TelepathicUpsertSeries01,
            values: vec![JsonValue::from("s"), JsonValue::from("w"), JsonValue::from("conversation_exchange"), JsonValue::from("en"), JsonValue::from(status), JsonValue::from(0), JsonValue::from("{}"), JsonValue::from(plan), JsonValue::from("t"), JsonValue::from("t")],
        };
        let ended = r#"{"_runtime":{"termination":{"reason":"user_finished","endedAt":"t"}}}"#;
        let mut tx = connection.begin().await.unwrap();
        execute_statement(&mut tx, statement("cancelled", ended)).await.unwrap();
        tx.commit().await.unwrap();
        for (status, plan) in [
            ("paused", r#"{"_runtime":{"archiveRevision":99}}"#),
            ("running", ended),
            ("cancelled", r#"{"_runtime":{"termination":{"reason":"user_finished","endedAt":"changed"}}}"#),
        ] {
            let mut tx = connection.begin().await.unwrap();
            let error = execute_statement(&mut tx, statement(status, plan)).await.unwrap_err();
            assert!(error.contains("revision conflict"));
            tx.rollback().await.unwrap();
            let actual: (String, String) = sqlx::query_as("SELECT status,plan_json FROM telepathic_series WHERE id='s'").fetch_one(&mut connection).await.unwrap();
            assert_eq!(actual, ("cancelled".to_string(), ended.to_string()));
        }
        let archived = r#"{"_runtime":{"archiveRevision":1,"archivedAt":"archive","termination":{"reason":"user_finished","endedAt":"t"}}}"#;
        let mut tx = connection.begin().await.unwrap();
        execute_statement(&mut tx, statement("cancelled", archived)).await.unwrap();
        tx.commit().await.unwrap();
        let actual: String = sqlx::query_scalar("SELECT plan_json FROM telepathic_series WHERE id='s'").fetch_one(&mut connection).await.unwrap();
        assert_eq!(actual, archived);
    }

    #[tokio::test]
    async fn telepathic_named_writes_round_trip_on_real_sqlite_028_schema() {
        let mut connection = SqliteConnection::connect("sqlite::memory:")
            .await
            .expect("in-memory telepathic fixture should open");
        sqlx::query("PRAGMA foreign_keys = ON")
            .execute(&mut connection)
            .await
            .expect("foreign keys should enable");
        sqlx::query("CREATE TABLE workspaces (id TEXT PRIMARY KEY NOT NULL)")
            .execute(&mut connection)
            .await
            .expect("minimal workspace fixture should be created");
        sqlx::query("INSERT INTO workspaces (id) VALUES ('workspace-series')")
            .execute(&mut connection)
            .await
            .expect("workspace fixture should be inserted");
        sqlx::raw_sql(include_str!("../migrations/028_telepathic_exchange_series.sql"))
            .execute(&mut connection)
            .await
            .expect("migration 028 should apply on a real SQLite connection");

        let mut tx = connection.begin().await.expect("telepathic transaction should begin");
        let statements = vec![
            DatabaseWriteStatement {
                operation: DatabaseWriteOperation::TelepathicUpsertSeries01,
                values: vec![
                    JsonValue::from("series-1"), JsonValue::from("workspace-series"), JsonValue::from("conversation_exchange"), JsonValue::from("en"),
                    JsonValue::from("running"), JsonValue::from(0), JsonValue::from("{\"seriesId\":\"series-1\"}"), JsonValue::from("{\"rounds\":[]}"),
                    JsonValue::from("2026-10-07T00:00:00.000Z"), JsonValue::from("2026-10-07T00:00:00.000Z"),
                ],
            },
            DatabaseWriteStatement {
                operation: DatabaseWriteOperation::TelepathicUpsertParticipant01,
                values: vec![
                    JsonValue::from("series-1"), JsonValue::from("nemo"), JsonValue::from("ai"), JsonValue::from("Nemo"),
                    JsonValue::Null, JsonValue::Null, JsonValue::Null, JsonValue::Null, JsonValue::Null, JsonValue::Null, JsonValue::Null,
                    JsonValue::Null, JsonValue::Null, JsonValue::Null, JsonValue::Null,
                ],
            },
            DatabaseWriteStatement {
                operation: DatabaseWriteOperation::TelepathicUpsertRound01,
                values: vec![
                    JsonValue::from("round-1"), JsonValue::from("series-1"), JsonValue::from(1), JsonValue::from("nemo"),
                    JsonValue::from("blind"), JsonValue::Null, JsonValue::Null, JsonValue::Null,
                ],
            },
            DatabaseWriteStatement {
                operation: DatabaseWriteOperation::TelepathicInsertTarget01,
                values: vec![
                    JsonValue::from("round-1"), JsonValue::from("nemo"), JsonValue::from("LOCKED TARGET"), JsonValue::from("[]"),
                    JsonValue::from("sha256-target"), JsonValue::from("locked"), JsonValue::from("2026-10-07T00:00:01.000Z"), JsonValue::Null,
                ],
            },
            DatabaseWriteStatement {
                operation: DatabaseWriteOperation::TelepathicAdvanceTarget01,
                values: vec![JsonValue::from("2026-10-07T00:00:02.000Z"), JsonValue::from("round-1")],
            },
            DatabaseWriteStatement {
                operation: DatabaseWriteOperation::TelepathicUpsertBlind01,
                values: vec![
                    JsonValue::from("round-1"), JsonValue::from("nemo"), JsonValue::from("sealed"), JsonValue::from("first"), JsonValue::from("second"),
                    JsonValue::from(1), JsonValue::from("sha256-blind"), JsonValue::from("2026-10-07T00:00:03.000Z"),
                ],
            },
            DatabaseWriteStatement {
                operation: DatabaseWriteOperation::TelepathicUpsertReflection01,
                values: vec![
                    JsonValue::from("round-1"), JsonValue::from("nemo"), JsonValue::from("sender"), JsonValue::from("reflection"), JsonValue::from("no"), JsonValue::Null,
                ],
            },
            DatabaseWriteStatement {
                operation: DatabaseWriteOperation::TelepathicUpsertCall01,
                values: vec![
                    JsonValue::from("call-1"), JsonValue::from("series-1"), JsonValue::from("round-1"), JsonValue::from("nemo"), JsonValue::from("sender_target"),
                    JsonValue::from(1), JsonValue::from("succeeded"), JsonValue::from("scope-1"), JsonValue::from("request-sha"), JsonValue::from("provider-request-1"),
                    JsonValue::from("response"), JsonValue::Null, JsonValue::from("2026-10-07T00:00:00.000Z"), JsonValue::from("2026-10-07T00:00:04.000Z"),
                ],
            },
        ];
        for statement in statements {
            execute_statement(&mut tx, statement)
                .await
                .expect("registered telepathic write should execute on SQLite");
        }
        tx.commit().await.expect("telepathic transaction should commit");

        let target: (String, String) = sqlx::query_as("SELECT content, status FROM telepathic_targets WHERE round_id = 'round-1'")
            .fetch_one(&mut connection)
            .await
            .expect("persisted target should be readable");
        assert_eq!(target.0, "LOCKED TARGET");
        assert_eq!(target.1, "transmission_ready");
        let call_status: String = sqlx::query_scalar("SELECT status FROM telepathic_provider_calls WHERE id = 'call-1'")
            .fetch_one(&mut connection)
            .await
            .expect("persisted provider ledger should be readable");
        assert_eq!(call_status, "succeeded");
        let blind_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM telepathic_blind_submissions WHERE round_id = 'round-1' AND status = 'sealed'")
            .fetch_one(&mut connection)
            .await
            .expect("persisted blind should be readable");
        assert_eq!(blind_count, 1);
    }

    #[test]
    fn every_named_write_has_static_sql_and_expected_arity() {
        let operations = [
            DatabaseWriteOperation::FieldGuideInsertSettings01,
            DatabaseWriteOperation::FieldGuideInsertVersions01,
            DatabaseWriteOperation::FieldGuideInsertActivationEvents01,
            DatabaseWriteOperation::FieldGuideUpdateSettings01,
            DatabaseWriteOperation::FieldGuideUpdateLegacyBaselines01,
            DatabaseWriteOperation::FieldGuideUpdateSettings02,
            DatabaseWriteOperation::AiCenterUpdateAiIdentities01,            DatabaseWriteOperation::AiCenterInsertAiIdentities01,            DatabaseWriteOperation::AiCenterInsertAiNoteSettings01,            DatabaseWriteOperation::AiCenterUpdateAiNoteSettings01,            DatabaseWriteOperation::AiCenterUpdateAiNoteSettings02,            DatabaseWriteOperation::AiCenterInsertAiNoteReflectionRuns01,            DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns01,            DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns02,            DatabaseWriteOperation::AiCenterInsertAiNoteVersions01,            DatabaseWriteOperation::AiCenterInsertAiNoteActivationEvents01,            DatabaseWriteOperation::AiCenterUpdateAiNoteSettings03,            DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns03,            DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns04,            DatabaseWriteOperation::AiCenterInsertAiNoteActivationEvents02,            DatabaseWriteOperation::AiCenterUpdateAiNoteVersions01,            DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns05,            DatabaseWriteOperation::AiCenterUpdateAiNoteActivationEvents01,            DatabaseWriteOperation::AiCenterUpdateAiNoteVersions02,            DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns06,            DatabaseWriteOperation::AiCenterUpdateAiNoteReflectionRuns07,            DatabaseWriteOperation::AiCenterUpdateAiNoteActivationEvents02,            DatabaseWriteOperation::ExportInsertExports01,            DatabaseWriteOperation::JudgeInsertJudgeRuns01,            DatabaseWriteOperation::JudgeInsertJudgeScores01,            DatabaseWriteOperation::MonitorInsertMonitorRuns01,            DatabaseWriteOperation::MonitorInsertMonitorInterventions01,            DatabaseWriteOperation::ProfilesInsertProfiles01,            DatabaseWriteOperation::ProfilesUpdateProfiles01,            DatabaseWriteOperation::ProfilesUpdateProfiles02,            DatabaseWriteOperation::ProfilesUpdateProfiles03,            DatabaseWriteOperation::ProfilesUpdateProfiles04,            DatabaseWriteOperation::ResearchInsertResearchProjects01,            DatabaseWriteOperation::ResearchUpdateResearchProjects01,            DatabaseWriteOperation::ResearchUpdateResearchProjects02,            DatabaseWriteOperation::ResearchUpdateResearchProjects03,            DatabaseWriteOperation::ResearchInsertResearchConditions01,            DatabaseWriteOperation::ResearchInsertResearchAssignments01,            DatabaseWriteOperation::ResearchInsertBlindingMappings01,            DatabaseWriteOperation::ResearchUpdateResearchProjects04,            DatabaseWriteOperation::ResearchUpdateResearchAssignments01,            DatabaseWriteOperation::ResearchInsertResearchResults01,            DatabaseWriteOperation::SessionsInsertRvSessions01,            DatabaseWriteOperation::SessionsUpdateRvSessions01,            DatabaseWriteOperation::SessionsUpdateRvSessions02,            DatabaseWriteOperation::SessionsInsertSessionEvents01,            DatabaseWriteOperation::SessionsUpdateRvSessions03,            DatabaseWriteOperation::SessionsInsertSessionSnapshots01,            DatabaseWriteOperation::SessionsUpdateRvSessions04,            DatabaseWriteOperation::SessionsInsertReveals01,            DatabaseWriteOperation::SessionsUpdateRvSessions05,            DatabaseWriteOperation::SessionsUpdateRvSessions06,            DatabaseWriteOperation::SessionsAcquirePostRevealReviewLease01,            DatabaseWriteOperation::SessionsRenewPostRevealReviewLease01,            DatabaseWriteOperation::SessionsReleasePostRevealReviewLease01,            DatabaseWriteOperation::SessionsInsertTargetClarifications01,            DatabaseWriteOperation::SettingsModelsInsertAppSettings01,            DatabaseWriteOperation::SettingsModelsDeleteAppSettings01,            DatabaseWriteOperation::SettingsModelsInsertCredentialsMetadata01,            DatabaseWriteOperation::SettingsModelsInsertProviderConfigs01,            DatabaseWriteOperation::SettingsModelsUpdateProviderConfigs01,            DatabaseWriteOperation::SettingsModelsUpdateCredentialsMetadata01,            DatabaseWriteOperation::SettingsModelsUpdateProfiles01,            DatabaseWriteOperation::SettingsModelsDeleteProviderConfigs01,            DatabaseWriteOperation::SettingsModelsDeleteCredentialsMetadata01,            DatabaseWriteOperation::SettingsModelsUpdateProviderConfigs02,            DatabaseWriteOperation::SettingsModelsDeleteModelRegistry01,            DatabaseWriteOperation::SettingsModelsInsertModelRegistry01,            DatabaseWriteOperation::SettingsModelsUpdateModelRegistry01,            DatabaseWriteOperation::SettingsModelsDeleteModelRegistry02,            DatabaseWriteOperation::TargetsInsertTargets01,            DatabaseWriteOperation::TargetsUpdateTargets01,            DatabaseWriteOperation::TargetsUpdateTargets02,            DatabaseWriteOperation::TargetsUpdateTargets03,            DatabaseWriteOperation::TargetsUpdateTargets04,            DatabaseWriteOperation::TargetsInsertTargetUsage01,            DatabaseWriteOperation::TrainingInsertTrainingRuns01,            DatabaseWriteOperation::TrainingUpdateTrainingRuns01,            DatabaseWriteOperation::TrainingUpdateTrainingRuns02,            DatabaseWriteOperation::TrainingUpdateTrainingRuns03,            DatabaseWriteOperation::TrainingUpdateTrainingRuns04,            DatabaseWriteOperation::TrainingUpdateTrainingRuns05,
            DatabaseWriteOperation::TelepathicUpsertSeries01,
            DatabaseWriteOperation::TelepathicUpsertParticipant01,
            DatabaseWriteOperation::TelepathicUpsertRound01,
            DatabaseWriteOperation::TelepathicInsertTarget01,
            DatabaseWriteOperation::TelepathicAdvanceTarget01,
            DatabaseWriteOperation::TelepathicUpsertBlind01,
            DatabaseWriteOperation::TelepathicUpsertReflection01,
            DatabaseWriteOperation::TelepathicUpsertCall01,
            DatabaseWriteOperation::TelepathicAcquireSeriesLease01,
            DatabaseWriteOperation::TelepathicRenewSeriesLease01,
            DatabaseWriteOperation::DreamingInsertRun,
            DatabaseWriteOperation::DreamingSettleMemory,
            DatabaseWriteOperation::DreamingUpdateRun,
            DatabaseWriteOperation::DreamingV2UpdateRun,
            DatabaseWriteOperation::DreamingV2Settle,
            DatabaseWriteOperation::DreamingV2SettleMemory,
            DatabaseWriteOperation::TelepathicReleaseSeriesLease01,            DatabaseWriteOperation::WorkspacesConversationsInsertWorkspaces01,            DatabaseWriteOperation::WorkspacesConversationsUpdateWorkspaces01,            DatabaseWriteOperation::WorkspacesConversationsUpdateWorkspaces02,            DatabaseWriteOperation::WorkspacesConversationsUpdateWorkspaces03,            DatabaseWriteOperation::WorkspacesConversationsUpdateWorkspaces04,            DatabaseWriteOperation::WorkspacesConversationsInsertChatThreads01,            DatabaseWriteOperation::WorkspacesConversationsUpdateChatThreads01,            DatabaseWriteOperation::WorkspacesConversationsUpdateChatThreads02,            DatabaseWriteOperation::WorkspacesConversationsUpdateChatThreads03,            DatabaseWriteOperation::WorkspacesConversationsUpdateChatThreads04,            DatabaseWriteOperation::WorkspacesConversationsUpdateChatThreads05,            DatabaseWriteOperation::WorkspacesConversationsInsertChatMessages01,            DatabaseWriteOperation::WorkspacesConversationsUpdateChatMessageMetadata01,            DatabaseWriteOperation::WorkspacesConversationsUpdateChatThreads06,            DatabaseWriteOperation::ContinuationInsertChatMessageProviderState01,            DatabaseWriteOperation::ContinuationDeleteChatMessageProviderState01,            DatabaseWriteOperation::ContinuationClearChatCaptureMarker01,            DatabaseWriteOperation::ContinuationInsertSessionEventProviderState01,            DatabaseWriteOperation::SqliteUpdateWorkspaces01,            DatabaseWriteOperation::SqliteUpdateProfiles01,            DatabaseWriteOperation::SqliteUpdateProfiles02,            DatabaseWriteOperation::SqliteUpdateWorkspaces02,            DatabaseWriteOperation::SqliteInsertWorkspaceSources01,            DatabaseWriteOperation::SqliteDeleteWorkspaceSources01,            DatabaseWriteOperation::SqliteInsertChatThreadSources01,            DatabaseWriteOperation::SqliteInsertProtocols01,            DatabaseWriteOperation::SqliteInsertProtocolVersions01
        ];
        assert_eq!(operations.len(), 131);
        for operation in operations {
            assert!(!operation.sql().trim().is_empty());
            assert!(!operation.sql().contains("{"));

            let mut highest_placeholder = 0usize;
            let bytes = operation.sql().as_bytes();
            let mut index = 0usize;
            while index < bytes.len() {
                if bytes[index] == b'$' {
                    let mut cursor = index + 1;
                    let mut value = 0usize;
                    let mut saw_digit = false;
                    while cursor < bytes.len() && bytes[cursor].is_ascii_digit() {
                        saw_digit = true;
                        value = value * 10 + usize::from(bytes[cursor] - b'0');
                        cursor += 1;
                    }
                    if saw_digit {
                        highest_placeholder = highest_placeholder.max(value);
                        index = cursor;
                        continue;
                    }
                }
                index += 1;
            }
            assert_eq!(
                operation.expected_values(),
                highest_placeholder,
                "expected_values must match the highest SQL placeholder for {:?}",
                operation,
            );
        }
    }
}
