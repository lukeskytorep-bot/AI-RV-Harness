import { DREAMING_SINGLE_WRITE_OPERATIONS } from "./dreamingWriteContract053";
import { SINGLE_FIELD_GUIDE_WRITE } from "./singleFieldGuideWriteContract";
// SECURITY-IPC-1C: fixed write registry. SQL text stays inside the application bundle;
// only the operation identifier and bound values cross the WebView -> Rust boundary.

export type DatabaseWriteOperation =
  | "native_connection_create"
  | "native_connection_bind"
  | "native_connection_identity"

  | "ai_center_update_ai_identities_01"
  | "ai_center_insert_ai_identities_01"
  | "ai_center_insert_ai_note_settings_01"
  | "ai_center_update_ai_note_settings_01"
  | "ai_center_update_ai_note_settings_02"
  | "ai_center_insert_ai_note_reflection_runs_01"
  | "ai_center_update_ai_note_reflection_runs_01"
  | "ai_center_update_ai_note_reflection_runs_02"
  | "ai_center_insert_ai_note_versions_01"
  | "ai_center_insert_ai_note_activation_events_01"
  | "ai_center_update_ai_note_settings_03"
  | "ai_center_update_ai_note_reflection_runs_03"
  | "ai_center_update_ai_note_reflection_runs_04"
  | "ai_center_insert_ai_note_activation_events_02"
  | "ai_center_update_ai_note_versions_01"
  | "ai_center_update_ai_note_reflection_runs_05"
  | "ai_center_update_ai_note_activation_events_01"
  | "ai_center_update_ai_note_versions_02"
  | "ai_center_update_ai_note_reflection_runs_06"
  | "ai_center_update_ai_note_reflection_runs_07"
  | "ai_center_update_ai_note_activation_events_02"
  | "field_guide_insert_settings_01"
  | "field_guide_insert_versions_01"
  | "field_guide_insert_activation_events_01"
  | "field_guide_update_settings_01"
  | "field_guide_update_legacy_baselines_01"
  | "field_guide_update_settings_02"
  | "export_insert_exports_01"
  | "judge_insert_judge_runs_01"
  | "judge_insert_judge_scores_01"
  | "monitor_insert_monitor_runs_01"
  | "monitor_insert_monitor_interventions_01"
  | "profiles_insert_profiles_01"
  | "profiles_update_profiles_01"
  | "profiles_update_profiles_02"
  | "profiles_update_profiles_03"
  | "profiles_update_profiles_04"
  | "research_insert_research_projects_01"
  | "research_update_research_projects_01"
  | "research_update_research_projects_02"
  | "research_update_research_projects_03"
  | "research_insert_research_conditions_01"
  | "research_insert_research_assignments_01"
  | "research_insert_blinding_mappings_01"
  | "research_update_research_projects_04"
  | "research_update_research_assignments_01"
  | "research_insert_research_results_01"
  | "sessions_insert_rv_sessions_01"
  | "sessions_update_rv_sessions_01"
  | "sessions_update_rv_sessions_02"
  | "sessions_insert_session_events_01"
  | "sessions_update_rv_sessions_03"
  | "sessions_insert_session_snapshots_01"
  | "sessions_update_rv_sessions_04"
  | "sessions_insert_reveals_01"
  | "sessions_update_rv_sessions_05"
  | "sessions_update_rv_sessions_06"
  | "sessions_acquire_post_reveal_review_lease_01"
  | "sessions_renew_post_reveal_review_lease_01"
  | "sessions_release_post_reveal_review_lease_01"
  | "sessions_insert_target_clarifications_01"
  | "settings_models_insert_app_settings_01"
  | "settings_models_delete_app_settings_01"
  | "settings_models_insert_credentials_metadata_01"
  | "settings_models_insert_provider_configs_01"
  | "settings_models_update_provider_configs_01"
  | "settings_models_update_credentials_metadata_01"
  | "settings_models_update_profiles_01"
  | "settings_models_delete_provider_configs_01"
  | "settings_models_delete_credentials_metadata_01"
  | "settings_models_update_provider_configs_02"
  | "settings_models_delete_model_registry_01"
  | "settings_models_insert_model_registry_01"
  | "settings_models_update_model_registry_01"
  | "settings_models_delete_model_registry_02"
  | "targets_insert_targets_01"
  | "targets_update_targets_01"
  | "targets_update_targets_02"
  | "targets_update_targets_03"
  | "targets_update_targets_04"
  | "targets_insert_target_usage_01"
  | "training_insert_training_runs_01"
  | "training_update_training_runs_01"
  | "training_update_training_runs_02"
  | "training_update_training_runs_03"
  | "training_update_training_runs_04"
  | "training_update_training_runs_05"
  | "telepathic_upsert_series_01"
  | "telepathic_upsert_participant_01"
  | "telepathic_upsert_round_01"
  | "telepathic_insert_target_01"
  | "telepathic_advance_target_01"
  | "telepathic_upsert_blind_01"
  | "telepathic_upsert_reflection_01"
  | "telepathic_upsert_call_01"
  | "telepathic_acquire_series_lease_01"
  | "telepathic_renew_series_lease_01"
  | "telepathic_release_series_lease_01"
  | "workspaces_conversations_insert_workspaces_01"
  | "workspaces_conversations_update_workspaces_01"
  | "workspaces_conversations_update_workspaces_02"
  | "workspaces_conversations_update_workspaces_03"
  | "workspaces_conversations_update_workspaces_04"
  | "workspaces_conversations_insert_chat_threads_01"
  | "workspaces_conversations_update_chat_threads_01"
  | "workspaces_conversations_update_chat_threads_02"
  | "workspaces_conversations_update_chat_threads_03"
  | "workspaces_conversations_update_chat_threads_04"
  | "workspaces_conversations_update_chat_threads_05"
  | "workspaces_conversations_insert_chat_messages_01"
  | "workspaces_conversations_update_chat_message_metadata_01"
  | "workspaces_conversations_update_chat_threads_06"
  | "continuation_insert_chat_message_provider_state_01"
  | "continuation_delete_chat_message_provider_state_01"
  | "dreaming_insert_run"
  | "dreaming_settle_memory"
  | "dreaming_update_run"
  | "dreaming_v2_update_run"
  | "dreaming_v2_settle"
  | "dreaming_v2_settle_memory"
  | "dreaming_single_insert_run_02"
  | "dreaming_single_update_run_02"
  | "dreaming_single_v2_update_run_02"
  | "dreaming_single_settle_memory_02"
  | "dreaming_single_v2_settle_02"
  | "dreaming_single_v2_settle_memory_02"
  | "field_guide_single_append_02"
  | "field_guide_single_capacity_02"
  | "field_guide_single_ensure_02"
  | "continuation_clear_chat_capture_marker_01"
  | "continuation_insert_session_event_provider_state_01"
  | "sqlite_update_workspaces_01"
  | "sqlite_update_profiles_01"
  | "sqlite_update_profiles_02"
  | "sqlite_update_workspaces_02"
  | "sqlite_insert_workspace_sources_01"
  | "sqlite_delete_workspace_sources_01"
  | "sqlite_insert_chat_thread_sources_01"
  | "sqlite_insert_protocols_01"
  | "sqlite_insert_protocol_versions_01";

export const DREAMING_V2_UPDATE_SQL = `UPDATE dreaming_runs SET revision = revision + 1, progress_json = $1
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
  )`;
export const DREAMING_V2_SETTLE_SQL = "INSERT INTO dreaming_hypothesis_settlements (run_id, run_revision, owner, owner_epoch, payload, payload_sha256, base_revision, base_sha256, result_revision, result_sha256, created_at) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11 FROM dreaming_runs WHERE id = $1 AND profile_id = $12 AND viewer_id = $13 AND json_extract(snapshot_json, '$.modelRoute') = $14 AND json_extract(snapshot_json, '$.language') = $15";

export const DREAMING_V2_MEMORY_SQL = `INSERT INTO dreaming_memory_settlements (run_id, stage, status, version_id, plan_json, created_at)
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
)`;

export const DREAMING_SETTLEMENT_SQL = `INSERT INTO dreaming_memory_settlements (run_id, stage, status, version_id, plan_json, created_at)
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
WHERE NOT EXISTS (SELECT 1 FROM dreaming_memory_settlements WHERE run_id = b.run_id AND stage = $1)`;

const WRITE_OPERATIONS = new Map<string, DatabaseWriteOperation>([
  [normalizeWriteSql(DREAMING_SINGLE_WRITE_OPERATIONS.dreaming_single_insert_run_02.sql), "dreaming_single_insert_run_02"],
  [normalizeWriteSql(DREAMING_SINGLE_WRITE_OPERATIONS.dreaming_single_update_run_02.sql), "dreaming_single_update_run_02"],
  [normalizeWriteSql(DREAMING_SINGLE_WRITE_OPERATIONS.dreaming_single_v2_update_run_02.sql), "dreaming_single_v2_update_run_02"],
  [normalizeWriteSql(DREAMING_SINGLE_WRITE_OPERATIONS.dreaming_single_settle_memory_02.sql), "dreaming_single_settle_memory_02"],
  [normalizeWriteSql(DREAMING_SINGLE_WRITE_OPERATIONS.dreaming_single_v2_settle_02.sql), "dreaming_single_v2_settle_02"],
  [normalizeWriteSql(DREAMING_SINGLE_WRITE_OPERATIONS.dreaming_single_v2_settle_memory_02.sql), "dreaming_single_v2_settle_memory_02"],
  [normalizeWriteSql(SINGLE_FIELD_GUIDE_WRITE.append), "field_guide_single_append_02"],
  [normalizeWriteSql(SINGLE_FIELD_GUIDE_WRITE.capacity), "field_guide_single_capacity_02"],
  [normalizeWriteSql(SINGLE_FIELD_GUIDE_WRITE.ensure), "field_guide_single_ensure_02"],

  ["INSERT INTO provider_configs(id,provider,label,credential_id,credential_hint,base_url,enabled,created_at,updated_at,auth_mode,connection_identity_id,connection_revision) VALUES($1,'ollama_native',$2,NULL,NULL,$3,0,$4,$4,'none',$5,1)", "native_connection_create"],
  ["INSERT INTO profile_native_connection_routes(profile_id,provider_config_id,connection_identity_id,connection_revision,normalized_endpoint,created_at) VALUES($1,$2,$3,$4,$5,$6)", "native_connection_bind"],
  ["INSERT INTO ai_identities(id,profile_id,credential_fingerprint,credential_display,provider_config_id,provider,normalized_base_url,model_id,model_route,model_display_name,role,route_status,first_used_at,last_used_at,created_at,updated_at,identity_kind,connection_identity_id,connection_revision) VALUES($1,$2,NULL,NULL,$3,'ollama_native',$4,$5,$6,$7,'viewer','unavailable',$8,$8,$8,$8,'connection',$9,$10) ON CONFLICT DO NOTHING", "native_connection_identity"],

  ["UPDATE ai_identities SET credential_display = $1, provider_config_id = $2, model_id = $3, model_display_name = $4, route_status = 'available', last_used_at = $5, updated_at = $5 WHERE id = $6", "ai_center_update_ai_identities_01"],
  ["INSERT INTO ai_identities (id, profile_id, credential_fingerprint, credential_display, provider_config_id, provider, normalized_base_url, model_id, model_route, model_display_name, role, route_status, first_used_at, last_used_at, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'available',$12,$12,$12,$12)", "ai_center_insert_ai_identities_01"],
  ["INSERT INTO ai_note_settings (ai_identity_id, note_type, capacity_tokens, default_enabled, experimental_status, updated_at) VALUES ($1,'viewer_self_notes',1024,1,'experimental',$2)", "ai_center_insert_ai_note_settings_01"],
  ["UPDATE ai_note_settings SET capacity_tokens = $1, updated_at = $2 WHERE ai_identity_id = $3", "ai_center_update_ai_note_settings_01"],
  ["UPDATE ai_note_settings SET default_enabled = $1, updated_at = $2 WHERE ai_identity_id = $3", "ai_center_update_ai_note_settings_02"],
  ["INSERT INTO ai_note_reflection_runs (id, ai_identity_id, note_type, source_session_id, source_workspace_id, source_snapshot_json, base_version_id, base_content_sha256, reflection_packet_sha256, packet_json, attempt_count, status, created_at) VALUES ($1,$2,'viewer_self_notes',$3,$4,$5,$6,$7,$8,$9,0,'PENDING',$10)", "ai_center_insert_ai_note_reflection_runs_01"],
  ["UPDATE ai_note_reflection_runs SET status = $1, failure_message = $2, attempt_count = attempt_count + $3, provider_request_id = COALESCE($4, provider_request_id), raw_final_response_sha256 = COALESCE($5, raw_final_response_sha256), completed_at = $6 WHERE id = $7", "ai_center_update_ai_note_reflection_runs_01"],
  ["UPDATE ai_note_reflection_runs SET status = 'NO_CHANGE', attempt_count = attempt_count + $1, change_summary = $2, provider_request_id = $3, raw_final_response_sha256 = $4, completed_at = $5 WHERE id = $6", "ai_center_update_ai_note_reflection_runs_02"],
  ["INSERT INTO ai_note_versions (id, ai_identity_id, version_number, content, content_sha256, estimated_tokens, estimator_version, capacity_tokens_at_creation, source_session_id, source_workspace_id, source_snapshot_json, protocol_id, session_run_type, change_summary, base_version_id, base_content_sha256, reflection_run_id, reflection_packet_sha256, model_route_snapshot, generation_settings_json, created_at) VALUES ($1,$2,$3,$4,$5,$6,'conservative-char-v1',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)", "ai_center_insert_ai_note_versions_01"],
  ["INSERT INTO ai_note_activation_events (id, ai_identity_id, from_version_id, to_version_id, activation_source, workspace_id, source_session_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", "ai_center_insert_ai_note_activation_events_01"],
  ["UPDATE ai_note_settings SET active_version_id = $1, updated_at = $2 WHERE ai_identity_id = $3", "ai_center_update_ai_note_settings_03"],
  ["UPDATE ai_note_reflection_runs SET status = 'UPDATE', attempt_count = attempt_count + $1, change_summary = $2, provider_request_id = $3, raw_final_response_sha256 = $4, completed_at = $5 WHERE id = $6", "ai_center_update_ai_note_reflection_runs_03"],
  ["UPDATE ai_note_reflection_runs SET status = 'STALE_BASE', failure_message = $1, completed_at = $2 WHERE id = $3", "ai_center_update_ai_note_reflection_runs_04"],
  ["INSERT INTO ai_note_activation_events (id, ai_identity_id, from_version_id, to_version_id, activation_source, workspace_id, created_at) VALUES ($1,$2,$3,$4,'human_restore',$5,$6)", "ai_center_insert_ai_note_activation_events_02"],
  ["UPDATE ai_note_versions SET source_session_id = NULL, source_workspace_id = NULL WHERE source_workspace_id = $1", "ai_center_update_ai_note_versions_01"],
  ["UPDATE ai_note_reflection_runs SET source_session_id = NULL, source_workspace_id = NULL WHERE source_workspace_id = $1", "ai_center_update_ai_note_reflection_runs_05"],
  ["UPDATE ai_note_activation_events SET source_session_id = NULL, workspace_id = NULL WHERE workspace_id = $1", "ai_center_update_ai_note_activation_events_01"],
  ["UPDATE ai_note_versions SET source_session_id = NULL WHERE source_session_id = $1", "ai_center_update_ai_note_versions_02"],
  ["UPDATE ai_note_reflection_runs SET source_session_id = NULL WHERE source_session_id = $1", "ai_center_update_ai_note_reflection_runs_06"],
  ["UPDATE ai_note_reflection_runs SET source_snapshot_json = $1, base_version_id = $2, base_content_sha256 = $3, reflection_packet_sha256 = $4, packet_json = $5, status = 'PENDING', failure_message = NULL, provider_request_id = NULL, raw_final_response_sha256 = NULL, change_summary = NULL, completed_at = NULL WHERE id = $6 AND status NOT IN ('UPDATE','NO_CHANGE','STALE_BASE')", "ai_center_update_ai_note_reflection_runs_07"],
  ["UPDATE ai_note_activation_events SET source_session_id = NULL WHERE source_session_id = $1", "ai_center_update_ai_note_activation_events_02"],
  ["INSERT INTO field_guide_settings (ai_identity_id, language, capacity_tokens, updated_at) VALUES ($1,$2,$3,$4)", "field_guide_insert_settings_01"],
  ["INSERT INTO field_guide_versions (id, ai_identity_id, language, version_number, content, content_sha256, estimated_tokens, estimator_version, capacity_tokens_at_creation, source_training_run_id, source_session_id, source_snapshot_json, lexicon_id, lexicon_version, previous_version_id, restored_from_version_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'conservative-char-v1',$8,$9,$10,$11,$12,$13,$14,$15,$16)", "field_guide_insert_versions_01"],
  ["INSERT INTO field_guide_activation_events (id, ai_identity_id, language, from_version_id, to_version_id, activation_source, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", "field_guide_insert_activation_events_01"],
  ["UPDATE field_guide_settings SET active_version_id = $1, updated_at = $2 WHERE ai_identity_id = $3 AND language = $4", "field_guide_update_settings_01"],
  ["UPDATE field_guide_legacy_baselines SET resolution_status = 'resolved', resolved_ai_identity_id = $1, resolved_language = $2, resolved_version_id = $3, resolved_at = $4 WHERE id = $5 AND resolution_status = 'unresolved'", "field_guide_update_legacy_baselines_01"],
  ["UPDATE field_guide_settings SET capacity_tokens = $1, updated_at = $2 WHERE ai_identity_id = $3 AND language = $4", "field_guide_update_settings_02"],
  ["INSERT INTO exports (id, workspace_id, research_project_id, export_type, artifact_path, manifest_hash, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)", "export_insert_exports_01"],
  ["INSERT INTO judge_runs (id, session_id, judge_index, model_route, rubric_version, anonymous_session_id, packet_hash, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", "judge_insert_judge_runs_01"],
  ["INSERT INTO judge_scores (id, judge_run_id, gestalt, verifiable_features, activity_function_event, confabulation_control, total, rationale_json, frozen_at, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)", "judge_insert_judge_scores_01"],
  ["INSERT INTO monitor_runs (id, session_id, model_route, prompt_version_id, library_version, max_interventions, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)", "monitor_insert_monitor_runs_01"],
  ["INSERT INTO monitor_interventions (id, monitor_run_id, sequence_number, decision, command_id, viewer_evidence, command_text, rationale, created_at) SELECT $1, $2, COALESCE(MAX(sequence_number), 0) + 1, $3, $4, $5, $6, $7, $8 FROM monitor_interventions WHERE monitor_run_id = $2", "monitor_insert_monitor_interventions_01"],
  ["INSERT INTO profiles ( id, display_name, human_display_name, note, credential_id, default_viewer_model_id, default_viewer_reasoning_effort, default_viewer_temperature, default_viewer_custom_temperature_mode, default_viewer_custom_reasoning_mode, default_viewer_sampling_enabled, default_viewer_top_p, default_viewer_top_k, default_viewer_seed, default_viewer_system_prompt, default_monitor_system_prompt, default_monitor_provider_config_id, default_monitor_model_id, default_judge_provider_config_id, default_judge_model_id, created_at, updated_at, target_code_mode, clean_start ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)", "profiles_insert_profiles_01"],
  ["UPDATE profiles SET display_name = $1, human_display_name = $2, note = $3, updated_at = $4, target_code_mode = COALESCE($5, target_code_mode) WHERE id = $6 AND archived_at IS NULL", "profiles_update_profiles_01"],
  ["UPDATE profiles SET credential_id = $1, default_viewer_model_id = $2, default_viewer_reasoning_effort = $3, default_viewer_temperature = $4, default_viewer_custom_temperature_mode = $5, default_viewer_custom_reasoning_mode = $6, default_viewer_sampling_enabled = CASE WHEN $7 = 1 THEN $8 ELSE default_viewer_sampling_enabled END, default_viewer_top_p = CASE WHEN $7 = 1 THEN $9 ELSE default_viewer_top_p END, default_viewer_top_k = CASE WHEN $7 = 1 THEN $10 ELSE default_viewer_top_k END, default_viewer_seed = CASE WHEN $7 = 1 THEN $11 ELSE default_viewer_seed END, default_viewer_system_prompt = CASE WHEN clean_start = 1 THEN NULL ELSE $12 END, default_monitor_system_prompt = $13, default_monitor_provider_config_id = $14, default_monitor_model_id = $15, default_judge_provider_config_id = $16, default_judge_model_id = $17, updated_at = $18 WHERE id = $19 AND archived_at IS NULL", "profiles_update_profiles_02"],
  ["UPDATE profiles SET default_monitor_system_prompt = $1, updated_at = $2 WHERE id = $3", "profiles_update_profiles_03"],
  ["UPDATE profiles SET credential_id = $1, default_viewer_model_id = NULL, default_viewer_reasoning_effort = NULL, default_viewer_temperature = NULL, default_viewer_custom_temperature_mode = NULL, default_viewer_custom_reasoning_mode = NULL, updated_at = $2 WHERE id = $3", "profiles_update_profiles_04"],
  ["INSERT INTO research_projects (id, workspace_id, name, template_type, state, config_json, created_at, updated_at, archived_at) VALUES ($1, $2, $3, $4, 'Draft', $5, $6, $6, NULL)", "research_insert_research_projects_01"],
  ["UPDATE research_projects SET archived_at = $1, updated_at = $1 WHERE id = $2 AND archived_at IS NULL", "research_update_research_projects_01"],
  ["UPDATE research_projects SET archived_at = NULL, updated_at = $1 WHERE id = $2 AND archived_at IS NOT NULL", "research_update_research_projects_02"],
  ["UPDATE research_projects SET state = $1, updated_at = $2, scores_frozen_at = CASE WHEN $1 = 'ScoresFrozen' THEN COALESCE(scores_frozen_at, $2) ELSE scores_frozen_at END, unblinded_at = CASE WHEN $1 = 'Unblinded' THEN COALESCE(unblinded_at, $2) ELSE unblinded_at END WHERE id = $3 AND archived_at IS NULL", "research_update_research_projects_03"],
  ["INSERT INTO research_conditions (id, research_project_id, condition_key, condition_config_json) VALUES ($1, $2, $3, $4)", "research_insert_research_conditions_01"],
  ["INSERT INTO research_assignments (id, research_project_id, anonymous_session_id, session_id, target_id, target_id_snapshot, execution_order, judge_order, status) VALUES ($1, $2, $3, NULL, $4, $4, $5, $6, $7)", "research_insert_research_assignments_01"],
  ["INSERT INTO blinding_mappings (id, research_project_id, anonymous_session_id, condition_id, pair_key, pair_order, mapping_hash, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", "research_insert_blinding_mappings_01"],
  ["UPDATE research_projects SET state = 'Locked', config_hash = $1, locked_at = $2, updated_at = $2 WHERE id = $3 AND archived_at IS NULL AND state IN ('Draft','Preflight')", "research_update_research_projects_04"],
  ["UPDATE research_assignments SET session_id = $1, status = $2 WHERE id = $3", "research_update_research_assignments_01"],
  ["INSERT INTO research_results (id, research_project_id, results_json, results_hash, created_at) VALUES ($1, $2, $3, $4, $5)", "research_insert_research_results_01"],
  ["INSERT INTO rv_sessions (id, workspace_id, profile_id, session_code, state, run_type, pre_reveal_transcript, post_reveal_transcript, target_id, target_id_snapshot, research_project_id, created_at, updated_at) VALUES ($1, $2, $3, $4, 'Draft', $5, '', '', $6, $6, $7, $8, $8)", "sessions_insert_rv_sessions_01"],
  ["UPDATE rv_sessions SET state = $1, updated_at = $2, completed_at = CASE WHEN $1 = 'Completed' THEN $2 ELSE completed_at END WHERE id = $3", "sessions_update_rv_sessions_01"],
  ["UPDATE rv_sessions SET post_reveal_transcript = $1, updated_at = $2 WHERE id = $3", "sessions_update_rv_sessions_02"],
  ["INSERT INTO session_events (id, session_id, sequence_number, event_type, role, content, metadata_json, created_at) SELECT $1, $2, COALESCE(MAX(sequence_number), 0) + 1, $3, $4, $5, $6, $7 FROM session_events WHERE session_id = $2", "sessions_insert_session_events_01"],
  ["UPDATE rv_sessions SET pre_reveal_transcript = $1, updated_at = $2 WHERE id = $3", "sessions_update_rv_sessions_03"],
  ["INSERT INTO session_snapshots (id, session_id, snapshot_json, snapshot_hash, created_at) VALUES ($1, $2, $3, $4, $5)", "sessions_insert_session_snapshots_01"],
  ["UPDATE rv_sessions SET pre_reveal_transcript = $1, pre_reveal_hash = $2, pre_reveal_sealed_at = $3, state = 'AwaitingReveal', updated_at = $3 WHERE id = $4", "sessions_update_rv_sessions_04"],
  ["INSERT INTO reveals (id, session_id, reveal_source, reveal_text, artifact_manifest_json, reveal_hash, accepted_at) VALUES ($1, $2, $3, $4, $5, $6, $7)", "sessions_insert_reveals_01"],
  ["UPDATE rv_sessions SET archived_at = $1, updated_at = $1 WHERE id = $2 AND archived_at IS NULL", "sessions_update_rv_sessions_05"],
  ["UPDATE rv_sessions SET archived_at = NULL, updated_at = $1 WHERE id = $2 AND archived_at IS NOT NULL", "sessions_update_rv_sessions_06"],
  ["UPDATE rv_sessions SET post_reveal_review_lease_owner=$1, post_reveal_review_lease_expires_at=$2, post_reveal_review_lease_version=post_reveal_review_lease_version+1 WHERE id=$3 AND (post_reveal_review_lease_owner IS NULL OR post_reveal_review_lease_expires_at IS NULL OR post_reveal_review_lease_expires_at < $4)", "sessions_acquire_post_reveal_review_lease_01"],
  ["UPDATE rv_sessions SET post_reveal_review_lease_expires_at=$1 WHERE id=$2 AND post_reveal_review_lease_owner=$3 AND post_reveal_review_lease_version=$4 AND post_reveal_review_lease_expires_at IS NOT NULL AND post_reveal_review_lease_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')", "sessions_renew_post_reveal_review_lease_01"],
  ["UPDATE rv_sessions SET post_reveal_review_lease_owner=NULL, post_reveal_review_lease_expires_at=NULL WHERE id=$1 AND post_reveal_review_lease_owner=$2 AND post_reveal_review_lease_version=$3", "sessions_release_post_reveal_review_lease_01"],
  ["INSERT INTO target_clarifications (id, session_id, content, created_at) VALUES ($1, $2, $3, $4)", "sessions_insert_target_clarifications_01"],
  ["INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", "settings_models_insert_app_settings_01"],
  ["DELETE FROM app_settings WHERE key = $1", "settings_models_delete_app_settings_01"],
  ["INSERT INTO credentials_metadata (id, provider, label, fingerprint, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5)", "settings_models_insert_credentials_metadata_01"],
  ["INSERT INTO provider_configs (id, provider, label, credential_id, credential_hint, base_url, enabled, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $7)", "settings_models_insert_provider_configs_01"],
  ["UPDATE provider_configs SET credential_hint = $1, last_status = NULL, last_error = NULL, last_tested_at = NULL, updated_at = $2 WHERE id = $3", "settings_models_update_provider_configs_01"],
  ["UPDATE credentials_metadata SET fingerprint = $1, updated_at = $2 WHERE id = $3", "settings_models_update_credentials_metadata_01"],
  ["UPDATE profiles SET credential_id = CASE WHEN credential_id = $1 THEN NULL ELSE credential_id END, default_viewer_model_id = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_model_id END, default_viewer_reasoning_effort = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_reasoning_effort END, default_viewer_temperature = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_temperature END, default_viewer_custom_temperature_mode = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_custom_temperature_mode END, default_viewer_custom_reasoning_mode = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_custom_reasoning_mode END, default_monitor_provider_config_id = CASE WHEN default_monitor_provider_config_id = $2 THEN NULL ELSE default_monitor_provider_config_id END, default_monitor_model_id = CASE WHEN default_monitor_provider_config_id = $2 THEN NULL ELSE default_monitor_model_id END, default_judge_provider_config_id = CASE WHEN default_judge_provider_config_id = $2 THEN NULL ELSE default_judge_provider_config_id END, default_judge_model_id = CASE WHEN default_judge_provider_config_id = $2 THEN NULL ELSE default_judge_model_id END, updated_at = $3 WHERE credential_id = $1 OR default_monitor_provider_config_id = $2 OR default_judge_provider_config_id = $2", "settings_models_update_profiles_01"],
  ["DELETE FROM provider_configs WHERE id = $1", "settings_models_delete_provider_configs_01"],
  ["DELETE FROM credentials_metadata WHERE id = $1", "settings_models_delete_credentials_metadata_01"],
  ["UPDATE provider_configs SET last_tested_at = $1, last_status = $2, last_error = $3, updated_at = $1 WHERE id = $4", "settings_models_update_provider_configs_02"],
  ["DELETE FROM model_registry WHERE provider_config_id = $1", "settings_models_delete_model_registry_01"],
  ["INSERT INTO model_registry (provider_config_id, provider, model_id, display_name, route, capability_json, pricing_json, recommended, favorite, raw_metadata_json, refreshed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)", "settings_models_insert_model_registry_01"],
  ["UPDATE model_registry SET favorite = $1 WHERE provider_config_id = $2 AND model_id = $3", "settings_models_update_model_registry_01"],
  ["DELETE FROM model_registry", "settings_models_delete_model_registry_02"],
  ["INSERT INTO targets (id, collection, title, reveal_text, reveal_artifact_path, reveal_artifact_manifest_json, tags_json, source_metadata_json, content_hash, created_at, updated_at, archived_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, NULL)", "targets_insert_targets_01"],
  ["UPDATE targets SET title = $1, reveal_text = $2, tags_json = $3, content_hash = $4, updated_at = $5 WHERE id = $6 AND collection = 'user' AND archived_at IS NULL", "targets_update_targets_01"],
  ["UPDATE targets SET archived_at = $1, updated_at = $1 WHERE id = $2 AND collection = 'user' AND archived_at IS NULL", "targets_update_targets_02"],
  ["UPDATE targets SET archived_at = NULL, updated_at = $1 WHERE id = $2 AND collection = 'user' AND archived_at IS NOT NULL", "targets_update_targets_03"],
  ["UPDATE targets SET source_metadata_json = $1 WHERE id = $2 AND collection = 'training' AND retired_at IS NULL AND archived_at IS NULL", "targets_update_targets_04"],
  ["INSERT INTO target_usage (id, target_id, profile_id, research_project_id, session_id, used_at) VALUES ($1, $2, $3, $4, $5, $6)", "targets_insert_target_usage_01"],
  ["INSERT INTO training_runs (id, run_number, status, record_json, created_at, updated_at, archived_at) VALUES ($1, $2, $3, $4, $5, $5, NULL)", "training_insert_training_runs_01"],
  ["UPDATE training_runs SET status = $1, record_json = $2, updated_at = $3 WHERE id = $4 AND archived_at IS NULL", "training_update_training_runs_01"],
  ["UPDATE training_runs SET record_json = json_set(record_json, '$.archivedAt', $1, '$.updatedAt', $1), archived_at = $1, updated_at = $1 WHERE id = $2 AND archived_at IS NULL", "training_update_training_runs_02"],
  ["UPDATE training_runs SET record_json = $1, archived_at = NULL, updated_at = $2 WHERE id = $3 AND archived_at IS NOT NULL", "training_update_training_runs_03"],
  ["UPDATE training_runs SET status = $1, record_json = $2, updated_at = $3 WHERE id = $4 AND archived_at IS NULL AND COALESCE(json_extract(record_json, '$.termination.reason'), '') = ''", "training_update_training_runs_04"],
  ["UPDATE training_runs SET status = 'Interrupted', record_json = json_set(record_json, '$.status', 'Interrupted', '$.termination', json($1), '$.updatedAt', $2), updated_at = $2 WHERE id = $3 AND archived_at IS NULL AND status IN ('Paused', 'Interrupted', 'Running') AND COALESCE(json_extract(record_json, '$.currentIndex'), 0) < json_array_length(COALESCE(json_extract(record_json, '$.targetIds'), '[]')) AND COALESCE(json_extract(record_json, '$.termination.reason'), '') = ''", "training_update_training_runs_05"],
  ["INSERT INTO telepathic_series (id, series_workspace_id, mode, language, status, current_round_index, config_json, plan_json, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(id) DO UPDATE SET status=excluded.status, current_round_index=excluded.current_round_index, config_json=excluded.config_json, plan_json=excluded.plan_json, updated_at=excluded.updated_at WHERE json_extract(telepathic_series.config_json,'$.targetCodeContractVersion') IS json_extract(excluded.config_json,'$.targetCodeContractVersion') AND json_extract(telepathic_series.config_json,'$.targetCodeContract.version') IS json_extract(excluded.config_json,'$.targetCodeContract.version') AND json_extract(telepathic_series.config_json,'$.targetCodeContract.canonicalPolicy') IS json_extract(excluded.config_json,'$.targetCodeContract.canonicalPolicy') AND COALESCE(json_extract(telepathic_series.plan_json,'$._runtime.archiveRevision'),0) <= COALESCE(json_extract(excluded.plan_json,'$._runtime.archiveRevision'),0) AND (json_extract(telepathic_series.plan_json,'$._runtime.termination.reason') IS NULL OR (excluded.status='cancelled' AND json_extract(excluded.plan_json,'$._runtime.termination')=json_extract(telepathic_series.plan_json,'$._runtime.termination')))", "telepathic_upsert_series_01"],
  ["INSERT INTO telepathic_participants (series_id, participant_id, kind, display_name, profile_id, workspace_id, ai_identity_id, provider_config_id, credential_id, model_id, model_route, route_snapshot_json, field_guide_snapshot_json, viewer_notes_snapshot_json, final_reflection_text) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT(series_id, participant_id) DO UPDATE SET display_name=excluded.display_name, field_guide_snapshot_json=excluded.field_guide_snapshot_json, viewer_notes_snapshot_json=excluded.viewer_notes_snapshot_json, final_reflection_text=excluded.final_reflection_text", "telepathic_upsert_participant_01"],
  ["INSERT INTO telepathic_rounds (id, series_id, round_number, sender_participant_id, status, revealed_at, completed_at, blocked_reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO UPDATE SET status=excluded.status, revealed_at=excluded.revealed_at, completed_at=excluded.completed_at, blocked_reason=excluded.blocked_reason", "telepathic_upsert_round_01"],
  ["INSERT OR IGNORE INTO telepathic_targets (round_id, sender_participant_id, content, assets_manifest_json, content_sha256, status, locked_at, transmission_ready_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", "telepathic_insert_target_01"],
  ["UPDATE telepathic_targets SET status='transmission_ready', transmission_ready_at=$1 WHERE round_id=$2 AND status='locked'", "telepathic_advance_target_01"],
  ["INSERT INTO telepathic_blind_submissions (round_id, participant_id, status, first_text, second_text, provider_attempt_count, content_sha256, sealed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(round_id, participant_id) DO UPDATE SET status=excluded.status, first_text=excluded.first_text, second_text=excluded.second_text, provider_attempt_count=excluded.provider_attempt_count, content_sha256=excluded.content_sha256, sealed_at=excluded.sealed_at WHERE telepathic_blind_submissions.status NOT IN ('sealed','no_submission')", "telepathic_upsert_blind_01"],
  ["INSERT INTO telepathic_reflections (round_id, participant_id, role, reflection_text, share_others_consent, shared_answers_comment) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(round_id, participant_id) DO UPDATE SET reflection_text=excluded.reflection_text, share_others_consent=excluded.share_others_consent, shared_answers_comment=excluded.shared_answers_comment", "telepathic_upsert_reflection_01"],
  ["INSERT INTO telepathic_provider_calls (id, series_id, round_id, participant_id, call_stage, technical_attempt, status, scope_key, request_sha256, provider_request_id, response_text, error_message, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT(id) DO UPDATE SET status=excluded.status, provider_request_id=excluded.provider_request_id, response_text=excluded.response_text, error_message=excluded.error_message, updated_at=excluded.updated_at", "telepathic_upsert_call_01"],
  ["UPDATE telepathic_series SET run_lease_owner=$1, run_lease_expires_at=$2, run_lease_version=run_lease_version+1 WHERE id=$3 AND (run_lease_owner IS NULL OR run_lease_expires_at IS NULL OR run_lease_expires_at < $4)", "telepathic_acquire_series_lease_01"],
  ["UPDATE telepathic_series SET run_lease_expires_at=$1 WHERE id=$2 AND run_lease_owner=$3 AND run_lease_version=$4 AND run_lease_expires_at IS NOT NULL AND run_lease_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')", "telepathic_renew_series_lease_01"],
  ["UPDATE telepathic_series SET run_lease_owner=NULL, run_lease_expires_at=NULL WHERE id=$1 AND run_lease_owner=$2 AND run_lease_version=$3", "telepathic_release_series_lease_01"],
  ["INSERT INTO workspaces (id, profile_id, name, description, kind, created_at, updated_at, last_opened_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", "workspaces_conversations_insert_workspaces_01"],
  ["UPDATE workspaces SET name = $1, updated_at = $2 WHERE id = $3", "workspaces_conversations_update_workspaces_01"],
  ["UPDATE workspaces SET archived_at = $1, updated_at = $1 WHERE id = $2 AND archived_at IS NULL AND ((kind = 'conversation' AND EXISTS (SELECT 1 FROM workspaces sibling WHERE sibling.profile_id = workspaces.profile_id AND sibling.id <> workspaces.id AND sibling.archived_at IS NULL AND sibling.kind IN ('conversation', 'legacy_combined'))) OR (kind = 'rv' AND EXISTS (SELECT 1 FROM workspaces sibling WHERE sibling.profile_id = workspaces.profile_id AND sibling.id <> workspaces.id AND sibling.archived_at IS NULL AND sibling.kind IN ('rv', 'legacy_combined'))) OR (kind = 'legacy_combined' AND EXISTS (SELECT 1 FROM workspaces sibling WHERE sibling.profile_id = workspaces.profile_id AND sibling.id <> workspaces.id AND sibling.archived_at IS NULL AND sibling.kind IN ('conversation', 'legacy_combined')) AND EXISTS (SELECT 1 FROM workspaces sibling WHERE sibling.profile_id = workspaces.profile_id AND sibling.id <> workspaces.id AND sibling.archived_at IS NULL AND sibling.kind IN ('rv', 'legacy_combined'))))", "workspaces_conversations_update_workspaces_02"],
  ["UPDATE workspaces SET name = $1, archived_at = NULL, updated_at = $2 WHERE id = $3", "workspaces_conversations_update_workspaces_03"],
  ["UPDATE workspaces SET updated_at = $1, last_opened_at = $1 WHERE id = $2", "workspaces_conversations_update_workspaces_04"],
  ["INSERT INTO chat_threads (id, workspace_id, mode, thread_group_id, title, created_at, updated_at) VALUES ($1, $2, $3, NULL, $4, $5, $5)", "workspaces_conversations_insert_chat_threads_01"],
  ["UPDATE chat_threads SET updated_at = $1 WHERE id = $2 AND archived_at IS NULL", "workspaces_conversations_update_chat_threads_01"],
  ["UPDATE chat_threads SET title = $1, updated_at = $2 WHERE id = $3", "workspaces_conversations_update_chat_threads_02"],
  ["UPDATE chat_threads SET archived_at = $1, updated_at = $1 WHERE id = $2 AND archived_at IS NULL", "workspaces_conversations_update_chat_threads_03"],
  ["UPDATE chat_threads SET archived_at = NULL, updated_at = $1 WHERE id = $2", "workspaces_conversations_update_chat_threads_04"],
  ["UPDATE chat_threads SET formal_rv_state = $1, updated_at = $2 WHERE id = $3 AND mode = 'manual_rv'", "workspaces_conversations_update_chat_threads_05"],
  ["INSERT INTO chat_messages (id, thread_id, role, content, metadata_json, created_at) VALUES ($1, $2, $3, $4, $5, $6)", "workspaces_conversations_insert_chat_messages_01"],
  ["UPDATE chat_messages SET metadata_json = $1 WHERE id = $2 AND role = 'user'", "workspaces_conversations_update_chat_message_metadata_01"],
  ["UPDATE chat_threads SET updated_at = $1 WHERE id = $2", "workspaces_conversations_update_chat_threads_06"],
  ["INSERT INTO chat_message_provider_state (message_id, format, format_version, transport, replay_fingerprint_json, payload_json, payload_sha256, payload_size_bytes, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)", "continuation_insert_chat_message_provider_state_01"],
  ["DELETE FROM chat_message_provider_state WHERE message_id IN (SELECT id FROM chat_messages WHERE thread_id = $1)", "continuation_delete_chat_message_provider_state_01"],
  ["INSERT INTO dreaming_runs (id, profile_id, viewer_id, revision, snapshot_json, snapshot_sha256, created_at, progress_json) SELECT $1,$2,$3,0,$4,$5,$6,$7 WHERE json_type($4, '$.preparation.memory.guideHashes') IS NULL OR (json_type($8) = 'object' AND NOT EXISTS (SELECT 1 FROM json_each($4, '$.preparation.memory.guideHashes') proof LEFT JOIN field_guide_settings settings ON settings.ai_identity_id = $3 AND settings.language = proof.key LEFT JOIN field_guide_versions version ON version.id = settings.active_version_id WHERE settings.active_version_id IS NOT json_extract($8, '$.' || proof.key || '.id') OR version.content_sha256 IS NOT proof.value OR version.content IS NOT json_extract($8, '$.' || proof.key || '.content'))) ON CONFLICT(id) DO NOTHING", "dreaming_insert_run"],
  [normalizeWriteSql(DREAMING_V2_UPDATE_SQL), "dreaming_v2_update_run"],
  [DREAMING_V2_SETTLE_SQL, "dreaming_v2_settle"],
  [normalizeWriteSql(DREAMING_V2_MEMORY_SQL), "dreaming_v2_settle_memory"],
  [normalizeWriteSql(DREAMING_SETTLEMENT_SQL), "dreaming_settle_memory"],
  ["UPDATE dreaming_runs SET revision = revision + 1, progress_json = $1 WHERE id = $2 AND profile_id = $3 AND viewer_id = $4 AND revision = $5 AND json_extract(snapshot_json, '$.version') = 1 AND EXISTS (SELECT 1 FROM profiles WHERE id = $3 AND archived_at IS NULL) AND (json_type(progress_json, '$.memoryConflict') IS NULL OR (json_extract(progress_json, '$.memoryConflict') IS json_extract($1, '$.memoryConflict') AND json_array_length(progress_json, '$.attempts') = json_array_length($1, '$.attempts')))", "dreaming_update_run"],
  ["UPDATE chat_messages SET metadata_json = json_remove(metadata_json, '$.continuationCaptureInvalid') WHERE thread_id = $1 AND role = 'assistant' AND CASE WHEN json_valid(metadata_json) THEN json_type(metadata_json, '$.continuationCaptureInvalid') IS NOT NULL ELSE 0 END", "continuation_clear_chat_capture_marker_01"],
  ["INSERT INTO session_event_provider_state (session_event_id, format, format_version, transport, replay_fingerprint_json, payload_json, payload_sha256, payload_size_bytes, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)", "continuation_insert_session_event_provider_state_01"],
  ["UPDATE workspaces SET archived_at = $1, updated_at = $1 WHERE profile_id = $2 AND archived_at IS NULL", "sqlite_update_workspaces_01"],
  ["UPDATE profiles SET archived_at = $1, updated_at = $1 WHERE id = $2 AND archived_at IS NULL", "sqlite_update_profiles_01"],
  ["UPDATE profiles SET archived_at = NULL, updated_at = $1 WHERE id = $2", "sqlite_update_profiles_02"],
  ["UPDATE workspaces SET archived_at = NULL, updated_at = $1 WHERE profile_id = $2 AND archived_at = $3", "sqlite_update_workspaces_02"],
  ["INSERT INTO workspace_sources (id, workspace_id, source_type, display_name, content_hash, metadata_json, content_text, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", "sqlite_insert_workspace_sources_01"],
  ["DELETE FROM workspace_sources WHERE id = $1", "sqlite_delete_workspace_sources_01"],
  ["INSERT INTO chat_thread_sources (thread_id, source_id, active, updated_at) VALUES ($1, $2, $3, $4) ON CONFLICT(thread_id, source_id) DO UPDATE SET active = excluded.active, updated_at = excluded.updated_at", "sqlite_insert_chat_thread_sources_01"],
  ["INSERT INTO protocols (id, family, display_name, built_in, created_at) VALUES ($1, 'custom', $2, 0, $3)", "sqlite_insert_protocols_01"],
  ["INSERT INTO protocol_versions (id, protocol_id, version, language, content, ordered_steps_json, reveal_policy_json, content_hash, source_metadata_json, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)", "sqlite_insert_protocol_versions_01"],
]);

export function normalizeWriteSql(query: string): string {
  return query.trim().replace(/\s+/g, " ");
}

export function operationForWriteQuery(query: string): DatabaseWriteOperation {
  const normalized = normalizeWriteSql(query);
  const operation = WRITE_OPERATIONS.get(normalized);
  if (!operation) throw new Error("Unregistered SQLite write operation.");
  return operation;
}

export function registeredWriteOperationCount(): number {
  return WRITE_OPERATIONS.size;
}
