-- AI CENTER CAPACITY: expand the existing capacity CHECKs only.

-- Run inside the existing migration transaction with foreign keys enabled.

-- Copy dependent activation/legacy rows as well: dropping a parent can otherwise

-- cascade deletes or clear lineage. Preserve the existing schema, guards and data.

PRAGMA defer_foreign_keys=ON;

CREATE TEMP TABLE backup_052_ai_note_versions AS SELECT * FROM ai_note_versions;

CREATE TEMP TABLE backup_052_ai_note_settings AS SELECT * FROM ai_note_settings;

CREATE TEMP TABLE backup_052_ai_note_activation_events AS SELECT * FROM ai_note_activation_events;

CREATE TEMP TABLE backup_052_field_guide_versions AS SELECT * FROM field_guide_versions;

CREATE TEMP TABLE backup_052_field_guide_settings AS SELECT * FROM field_guide_settings;

CREATE TEMP TABLE backup_052_field_guide_activation_events AS SELECT * FROM field_guide_activation_events;

CREATE TEMP TABLE backup_052_field_guide_legacy_baselines AS SELECT * FROM field_guide_legacy_baselines;

DROP TRIGGER ai_note_settings_active_identity_guard;

DROP TRIGGER ai_note_settings_active_identity_guard_insert;

DROP TRIGGER ai_note_versions_stale_base_guard;

DROP TRIGGER ai_note_activation_append_only_update;

DROP TRIGGER ai_note_activation_identity_guard;

DROP TRIGGER ai_note_versions_append_only_update;

DROP TRIGGER ai_note_versions_append_only_delete;

DROP TRIGGER ai_note_activation_append_only_delete;

DROP TRIGGER field_guide_settings_viewer_identity_guard;

DROP TRIGGER field_guide_versions_viewer_identity_guard;

DROP TRIGGER field_guide_settings_active_identity_insert_guard;

DROP TRIGGER field_guide_settings_active_identity_guard;

DROP TRIGGER field_guide_versions_lineage_identity_guard;

DROP TRIGGER field_guide_versions_append_only_update;

DROP TRIGGER field_guide_versions_append_only_delete;

DROP TRIGGER field_guide_legacy_baselines_delete_guard;

DROP TRIGGER field_guide_legacy_baseline_resolution_guard;

DROP TRIGGER field_guide_activation_identity_guard;

DROP TRIGGER field_guide_activation_events_append_only;

DROP TRIGGER field_guide_activation_events_append_only_delete;

DROP TRIGGER field_guide_versions_current_base;

DROP TABLE field_guide_legacy_baselines;

DROP TABLE field_guide_activation_events;

DROP TABLE field_guide_settings;

DROP TABLE field_guide_versions;

DROP TABLE ai_note_activation_events;

DROP TABLE ai_note_settings;

DROP TABLE ai_note_versions;

CREATE TABLE ai_note_versions (
  id TEXT PRIMARY KEY NOT NULL,
  ai_identity_id TEXT NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK(version_number > 0),
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  estimated_tokens INTEGER NOT NULL CHECK(estimated_tokens >= 0),
  estimator_version TEXT NOT NULL CHECK(estimator_version = 'conservative-char-v1'),
  capacity_tokens_at_creation INTEGER NOT NULL CHECK(capacity_tokens_at_creation IN (512,1024,2048,4096,8192)),
  source_session_id TEXT REFERENCES rv_sessions(id) ON DELETE SET NULL,
  source_workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  source_snapshot_json TEXT NOT NULL,
  protocol_id TEXT NOT NULL,
  session_run_type TEXT NOT NULL,
  change_summary TEXT NOT NULL,
  base_version_id TEXT REFERENCES ai_note_versions(id) ON DELETE RESTRICT,
  base_content_sha256 TEXT,
  reflection_run_id TEXT NOT NULL UNIQUE REFERENCES ai_note_reflection_runs(id) ON DELETE RESTRICT,
  reflection_packet_sha256 TEXT NOT NULL,
  model_route_snapshot TEXT NOT NULL,
  generation_settings_json TEXT NOT NULL,
  upstream_provider_snapshot TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(ai_identity_id, version_number)
);

CREATE TABLE ai_note_settings (
  ai_identity_id TEXT PRIMARY KEY NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
  note_type TEXT NOT NULL DEFAULT 'viewer_self_notes' CHECK(note_type = 'viewer_self_notes'),
  capacity_tokens INTEGER NOT NULL DEFAULT 1024 CHECK(capacity_tokens IN (512,1024,2048,4096,8192)),
  default_enabled INTEGER NOT NULL DEFAULT 1 CHECK(default_enabled IN (0,1)),
  active_version_id TEXT,
  experimental_status TEXT NOT NULL DEFAULT 'experimental' CHECK(experimental_status = 'experimental'),
  updated_at TEXT NOT NULL
);

CREATE TABLE ai_note_activation_events (
  id TEXT PRIMARY KEY NOT NULL,
  ai_identity_id TEXT NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
  from_version_id TEXT REFERENCES ai_note_versions(id) ON DELETE RESTRICT,
  to_version_id TEXT NOT NULL REFERENCES ai_note_versions(id) ON DELETE RESTRICT,
  activation_source TEXT NOT NULL CHECK(activation_source IN ('model_update','model_confirmed','human_restore','initial_version')),
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  source_session_id TEXT REFERENCES rv_sessions(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE field_guide_versions (
  id TEXT PRIMARY KEY NOT NULL,
  ai_identity_id TEXT NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
  language TEXT NOT NULL CHECK(language IN ('pl','en')),
  version_number INTEGER NOT NULL CHECK(version_number > 0),
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  estimated_tokens INTEGER NOT NULL CHECK(estimated_tokens >= 0),
  estimator_version TEXT NOT NULL CHECK(estimator_version = 'conservative-char-v1'),
  capacity_tokens_at_creation INTEGER NOT NULL CHECK(capacity_tokens_at_creation IN (512,1024,2048,4096,8192)),
  source_training_run_id TEXT REFERENCES training_runs(id) ON DELETE SET NULL,
  source_session_id TEXT REFERENCES rv_sessions(id) ON DELETE SET NULL,
  source_snapshot_json TEXT NOT NULL,
  lexicon_id TEXT,
  lexicon_version TEXT,
  previous_version_id TEXT REFERENCES field_guide_versions(id) ON DELETE CASCADE,
  restored_from_version_id TEXT REFERENCES field_guide_versions(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  UNIQUE(ai_identity_id, language, version_number)
);

CREATE TABLE field_guide_settings (
  ai_identity_id TEXT NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
  language TEXT NOT NULL CHECK(language IN ('pl','en')),
  capacity_tokens INTEGER NOT NULL DEFAULT 2048 CHECK(capacity_tokens IN (512,1024,2048,4096,8192)),
  active_version_id TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(ai_identity_id, language)
);

CREATE TABLE field_guide_activation_events (
  id TEXT PRIMARY KEY NOT NULL,
  ai_identity_id TEXT NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
  language TEXT NOT NULL CHECK(language IN ('pl','en')),
  from_version_id TEXT REFERENCES field_guide_versions(id) ON DELETE CASCADE,
  to_version_id TEXT NOT NULL REFERENCES field_guide_versions(id) ON DELETE CASCADE,
  activation_source TEXT NOT NULL CHECK(activation_source IN ('initial_version','legacy_profile_baseline','human_restore','training_reflection','dreaming')),
  created_at TEXT NOT NULL
);

CREATE TABLE field_guide_legacy_baselines (
  id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  original_content TEXT NOT NULL,
  source_profile_updated_at TEXT NOT NULL,
  resolution_status TEXT NOT NULL DEFAULT 'unresolved' CHECK(resolution_status IN ('unresolved','resolved','factory-equivalent')),
  resolved_ai_identity_id TEXT REFERENCES ai_identities(id) ON DELETE SET NULL,
  resolved_language TEXT CHECK(resolved_language IS NULL OR resolved_language IN ('pl','en')),
  resolved_version_id TEXT REFERENCES field_guide_versions(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE(profile_id)
);

INSERT INTO ai_note_versions SELECT * FROM backup_052_ai_note_versions;

INSERT INTO ai_note_settings SELECT * FROM backup_052_ai_note_settings;

INSERT INTO ai_note_activation_events SELECT * FROM backup_052_ai_note_activation_events;

INSERT INTO field_guide_versions SELECT * FROM backup_052_field_guide_versions;

INSERT INTO field_guide_settings SELECT * FROM backup_052_field_guide_settings;

INSERT INTO field_guide_activation_events SELECT * FROM backup_052_field_guide_activation_events;

INSERT INTO field_guide_legacy_baselines SELECT * FROM backup_052_field_guide_legacy_baselines;

CREATE INDEX idx_ai_note_versions_identity ON ai_note_versions(ai_identity_id, version_number DESC);

CREATE INDEX idx_ai_note_activation_identity ON ai_note_activation_events(ai_identity_id, created_at DESC);

CREATE TRIGGER ai_note_settings_active_identity_guard
BEFORE UPDATE OF active_version_id ON ai_note_settings
WHEN NEW.active_version_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM ai_note_versions v WHERE v.id = NEW.active_version_id AND v.ai_identity_id = NEW.ai_identity_id)
BEGIN
  SELECT RAISE(ABORT, 'active Viewer Notes version belongs to another AI identity');
END;

CREATE TRIGGER ai_note_settings_active_identity_guard_insert
BEFORE INSERT ON ai_note_settings
WHEN NEW.active_version_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM ai_note_versions v WHERE v.id = NEW.active_version_id AND v.ai_identity_id = NEW.ai_identity_id)
BEGIN
  SELECT RAISE(ABORT, 'active Viewer Notes version belongs to another AI identity');
END;

CREATE TRIGGER ai_note_versions_stale_base_guard
BEFORE INSERT ON ai_note_versions
WHEN COALESCE((SELECT active_version_id FROM ai_note_settings WHERE ai_identity_id = NEW.ai_identity_id), '') <> COALESCE(NEW.base_version_id, '')
 OR COALESCE((SELECT content_sha256 FROM ai_note_versions WHERE id = (SELECT active_version_id FROM ai_note_settings WHERE ai_identity_id = NEW.ai_identity_id)), '') <> COALESCE(NEW.base_content_sha256, '')
BEGIN
  SELECT RAISE(ABORT, 'STALE_BASE');
END;

CREATE TRIGGER ai_note_activation_append_only_update
BEFORE UPDATE ON ai_note_activation_events
WHEN NOT (
  NEW.id IS OLD.id
  AND NEW.ai_identity_id IS OLD.ai_identity_id
  AND NEW.from_version_id IS OLD.from_version_id
  AND NEW.to_version_id IS OLD.to_version_id
  AND NEW.activation_source IS OLD.activation_source
  AND (NEW.workspace_id IS OLD.workspace_id OR (OLD.workspace_id IS NOT NULL AND NEW.workspace_id IS NULL))
  AND (NEW.source_session_id IS OLD.source_session_id OR (OLD.source_session_id IS NOT NULL AND NEW.source_session_id IS NULL))
  AND NEW.created_at IS OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'Viewer Notes activation history is append-only');
END;

CREATE TRIGGER ai_note_activation_identity_guard
BEFORE INSERT ON ai_note_activation_events
WHEN NOT EXISTS (SELECT 1 FROM ai_note_versions v WHERE v.id = NEW.to_version_id AND v.ai_identity_id = NEW.ai_identity_id)
 OR (NEW.from_version_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ai_note_versions v WHERE v.id = NEW.from_version_id AND v.ai_identity_id = NEW.ai_identity_id))
BEGIN
  SELECT RAISE(ABORT, 'Viewer Notes activation version belongs to another AI identity');
END;

CREATE TRIGGER ai_note_versions_append_only_update
BEFORE UPDATE ON ai_note_versions
WHEN NOT EXISTS (SELECT 1 FROM controlled_purge_context WHERE id = 1)
 AND NOT (
  NEW.id IS OLD.id
  AND NEW.ai_identity_id IS OLD.ai_identity_id
  AND NEW.version_number IS OLD.version_number
  AND NEW.content IS OLD.content
  AND NEW.content_sha256 IS OLD.content_sha256
  AND NEW.estimated_tokens IS OLD.estimated_tokens
  AND NEW.estimator_version IS OLD.estimator_version
  AND NEW.capacity_tokens_at_creation IS OLD.capacity_tokens_at_creation
  AND (NEW.source_session_id IS OLD.source_session_id OR (OLD.source_session_id IS NOT NULL AND NEW.source_session_id IS NULL))
  AND (NEW.source_workspace_id IS OLD.source_workspace_id OR (OLD.source_workspace_id IS NOT NULL AND NEW.source_workspace_id IS NULL))
  AND NEW.source_snapshot_json IS OLD.source_snapshot_json
  AND NEW.protocol_id IS OLD.protocol_id
  AND NEW.session_run_type IS OLD.session_run_type
  AND NEW.change_summary IS OLD.change_summary
  AND NEW.base_version_id IS OLD.base_version_id
  AND NEW.base_content_sha256 IS OLD.base_content_sha256
  AND NEW.reflection_run_id IS OLD.reflection_run_id
  AND NEW.reflection_packet_sha256 IS OLD.reflection_packet_sha256
  AND NEW.model_route_snapshot IS OLD.model_route_snapshot
  AND NEW.generation_settings_json IS OLD.generation_settings_json
  AND NEW.upstream_provider_snapshot IS OLD.upstream_provider_snapshot
  AND NEW.created_at IS OLD.created_at
 )
BEGIN
  SELECT RAISE(ABORT, 'Viewer Notes versions are append-only');
END;

CREATE TRIGGER ai_note_versions_append_only_delete
BEFORE DELETE ON ai_note_versions
WHEN NOT EXISTS (SELECT 1 FROM controlled_purge_context WHERE id = 1)
BEGIN
  SELECT RAISE(ABORT, 'Viewer Notes versions are append-only');
END;

CREATE TRIGGER ai_note_activation_append_only_delete
BEFORE DELETE ON ai_note_activation_events
WHEN NOT EXISTS (SELECT 1 FROM controlled_purge_context WHERE id = 1)
BEGIN
  SELECT RAISE(ABORT, 'Viewer Notes activation history is append-only');
END;

CREATE INDEX idx_field_guide_versions_identity_language ON field_guide_versions(ai_identity_id, language, version_number DESC);

CREATE INDEX idx_field_guide_legacy_profile ON field_guide_legacy_baselines(profile_id, resolution_status);

CREATE TRIGGER field_guide_settings_viewer_identity_guard
BEFORE INSERT ON field_guide_settings
WHEN NOT EXISTS (
  SELECT 1 FROM ai_identities i
  WHERE i.id = NEW.ai_identity_id AND i.role = 'viewer'
)
BEGIN
  SELECT RAISE(ABORT, 'Field Guide settings require a Viewer identity');
END;

CREATE TRIGGER field_guide_versions_viewer_identity_guard
BEFORE INSERT ON field_guide_versions
WHEN NOT EXISTS (
  SELECT 1 FROM ai_identities i
  WHERE i.id = NEW.ai_identity_id AND i.role = 'viewer'
)
BEGIN
  SELECT RAISE(ABORT, 'Field Guide versions require a Viewer identity');
END;

CREATE TRIGGER field_guide_settings_active_identity_insert_guard
BEFORE INSERT ON field_guide_settings
WHEN NEW.active_version_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM field_guide_versions v
   WHERE v.id = NEW.active_version_id
     AND v.ai_identity_id = NEW.ai_identity_id
     AND v.language = NEW.language
 )
BEGIN
  SELECT RAISE(ABORT, 'active Field Guide version belongs to another AI identity or language');
END;

CREATE TRIGGER field_guide_settings_active_identity_guard
BEFORE UPDATE OF active_version_id ON field_guide_settings
WHEN NEW.active_version_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM field_guide_versions v
   WHERE v.id = NEW.active_version_id
     AND v.ai_identity_id = NEW.ai_identity_id
     AND v.language = NEW.language
 )
BEGIN
  SELECT RAISE(ABORT, 'active Field Guide version belongs to another AI identity or language');
END;

CREATE TRIGGER field_guide_versions_lineage_identity_guard
BEFORE INSERT ON field_guide_versions
WHEN (
  NEW.previous_version_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM field_guide_versions v
    WHERE v.id = NEW.previous_version_id
      AND v.ai_identity_id = NEW.ai_identity_id
      AND v.language = NEW.language
  )
) OR (
  NEW.restored_from_version_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM field_guide_versions v
    WHERE v.id = NEW.restored_from_version_id
      AND v.ai_identity_id = NEW.ai_identity_id
      AND v.language = NEW.language
  )
)
BEGIN
  SELECT RAISE(ABORT, 'Field Guide version lineage crosses AI identity or language');
END;

CREATE TRIGGER field_guide_versions_append_only_update
BEFORE UPDATE ON field_guide_versions
WHEN NOT (
  NEW.id IS OLD.id
  AND NEW.ai_identity_id IS OLD.ai_identity_id
  AND NEW.language IS OLD.language
  AND NEW.version_number IS OLD.version_number
  AND NEW.content IS OLD.content
  AND NEW.content_sha256 IS OLD.content_sha256
  AND NEW.estimated_tokens IS OLD.estimated_tokens
  AND NEW.estimator_version IS OLD.estimator_version
  AND NEW.capacity_tokens_at_creation IS OLD.capacity_tokens_at_creation
  AND (NEW.source_training_run_id IS OLD.source_training_run_id OR (OLD.source_training_run_id IS NOT NULL AND NEW.source_training_run_id IS NULL))
  AND (NEW.source_session_id IS OLD.source_session_id OR (OLD.source_session_id IS NOT NULL AND NEW.source_session_id IS NULL))
  AND NEW.source_snapshot_json IS OLD.source_snapshot_json
  AND NEW.lexicon_id IS OLD.lexicon_id
  AND NEW.lexicon_version IS OLD.lexicon_version
  AND NEW.previous_version_id IS OLD.previous_version_id
  AND NEW.restored_from_version_id IS OLD.restored_from_version_id
  AND NEW.created_at IS OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'Field Guide versions are append-only');
END;

CREATE TRIGGER field_guide_versions_append_only_delete
BEFORE DELETE ON field_guide_versions
WHEN NOT EXISTS (SELECT 1 FROM controlled_purge_context WHERE id = 1)
BEGIN
  SELECT RAISE(ABORT, 'Field Guide versions are append-only');
END;

CREATE TRIGGER field_guide_legacy_baselines_delete_guard
BEFORE DELETE ON field_guide_legacy_baselines
WHEN NOT EXISTS (SELECT 1 FROM controlled_purge_context WHERE id = 1)
BEGIN
  SELECT RAISE(ABORT, 'legacy Field Guide baselines are preserved');
END;

CREATE TRIGGER field_guide_legacy_baseline_resolution_guard
BEFORE UPDATE ON field_guide_legacy_baselines
WHEN NOT (
  OLD.resolution_status = 'unresolved'
  AND NEW.id IS OLD.id
  AND NEW.profile_id IS OLD.profile_id
  AND NEW.original_content IS OLD.original_content
  AND NEW.source_profile_updated_at IS OLD.source_profile_updated_at
  AND NEW.created_at IS OLD.created_at
  AND NEW.resolution_status = 'resolved'
  AND NEW.resolved_ai_identity_id IS NOT NULL
  AND NEW.resolved_language IS NOT NULL
  AND NEW.resolved_version_id IS NOT NULL
  AND NEW.resolved_at IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM ai_identities i
    WHERE i.id = NEW.resolved_ai_identity_id
      AND i.profile_id = NEW.profile_id
      AND i.role = 'viewer'
  )
  AND EXISTS (
    SELECT 1 FROM field_guide_versions v
    WHERE v.id = NEW.resolved_version_id
      AND v.ai_identity_id = NEW.resolved_ai_identity_id
      AND v.language = NEW.resolved_language
  )
)
BEGIN
  SELECT RAISE(ABORT, 'legacy Field Guide baseline may only be resolved once');
END;

CREATE INDEX idx_field_guide_activation_identity_language ON field_guide_activation_events(ai_identity_id, language, created_at DESC);

CREATE TRIGGER field_guide_activation_identity_guard
BEFORE INSERT ON field_guide_activation_events
WHEN NOT EXISTS (
  SELECT 1 FROM field_guide_versions v
  WHERE v.id = NEW.to_version_id
    AND v.ai_identity_id = NEW.ai_identity_id
    AND v.language = NEW.language
) OR (
  NEW.from_version_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM field_guide_versions v
    WHERE v.id = NEW.from_version_id
      AND v.ai_identity_id = NEW.ai_identity_id
      AND v.language = NEW.language
  )
)
BEGIN
  SELECT RAISE(ABORT, 'Field Guide activation crosses AI identity or language');
END;

CREATE TRIGGER field_guide_activation_events_append_only
BEFORE UPDATE ON field_guide_activation_events
BEGIN
  SELECT RAISE(ABORT, 'Field Guide activation history is append-only');
END;

CREATE TRIGGER field_guide_activation_events_append_only_delete
BEFORE DELETE ON field_guide_activation_events
WHEN NOT EXISTS (SELECT 1 FROM controlled_purge_context WHERE id = 1)
BEGIN
  SELECT RAISE(ABORT, 'Field Guide activation history is append-only');
END;

CREATE TRIGGER field_guide_versions_current_base BEFORE INSERT ON field_guide_versions
WHEN NEW.previous_version_id IS NOT (
    SELECT active_version_id FROM field_guide_settings
    WHERE ai_identity_id = NEW.ai_identity_id AND language = NEW.language
)
BEGIN
    SELECT RAISE(ABORT, 'STALE_FIELD_GUIDE_BASE');
END;

CREATE TEMP TABLE guard_052_preservation (violations INTEGER NOT NULL CHECK(violations=0));

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM backup_052_ai_note_versions EXCEPT SELECT * FROM ai_note_versions);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM ai_note_versions EXCEPT SELECT * FROM backup_052_ai_note_versions);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM backup_052_ai_note_settings EXCEPT SELECT * FROM ai_note_settings);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM ai_note_settings EXCEPT SELECT * FROM backup_052_ai_note_settings);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM backup_052_ai_note_activation_events EXCEPT SELECT * FROM ai_note_activation_events);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM ai_note_activation_events EXCEPT SELECT * FROM backup_052_ai_note_activation_events);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM backup_052_field_guide_versions EXCEPT SELECT * FROM field_guide_versions);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM field_guide_versions EXCEPT SELECT * FROM backup_052_field_guide_versions);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM backup_052_field_guide_settings EXCEPT SELECT * FROM field_guide_settings);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM field_guide_settings EXCEPT SELECT * FROM backup_052_field_guide_settings);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM backup_052_field_guide_activation_events EXCEPT SELECT * FROM field_guide_activation_events);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM field_guide_activation_events EXCEPT SELECT * FROM backup_052_field_guide_activation_events);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM backup_052_field_guide_legacy_baselines EXCEPT SELECT * FROM field_guide_legacy_baselines);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM (SELECT * FROM field_guide_legacy_baselines EXCEPT SELECT * FROM backup_052_field_guide_legacy_baselines);

INSERT INTO guard_052_preservation SELECT COUNT(*) FROM pragma_foreign_key_check;

DROP TABLE backup_052_ai_note_versions;

DROP TABLE backup_052_ai_note_settings;

DROP TABLE backup_052_ai_note_activation_events;

DROP TABLE backup_052_field_guide_versions;

DROP TABLE backup_052_field_guide_settings;

DROP TABLE backup_052_field_guide_activation_events;

DROP TABLE backup_052_field_guide_legacy_baselines;

DROP TABLE guard_052_preservation;
