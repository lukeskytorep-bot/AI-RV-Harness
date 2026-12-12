-- FG-2 CORE CANDIDATE. Do not register as migration 053 on its own.
-- Prerequisites: same write transaction as validation, SHA-256 verification,
-- rank and staging. All external workflow-dependent objects must be detached
-- and recreated for the single-memory contract before committing production data.
-- This file replaces the core tables only, not Dreaming or native write operations.
PRAGMA defer_foreign_keys=ON;


INSERT INTO fg053_guard SELECT COUNT(*) FROM main.sqlite_master WHERE name IN ('dreaming_memory_bases','dreaming_field_guide_activate','dreaming_preparation_check_memory','dreaming_preparation_bind_guide','dreaming_v2_settlement_guard','dreaming_v2_document_ready','dreaming_v2_incomplete_documents','dreaming_viewer_notes_activate','dreaming_v2_document_state','dreaming_v2_document_guard','dreaming_v2_document_reservation','dreaming_memory_settlement_guard','dreaming_v2_incomplete_history','dreaming_v2_document_history_before_settlement','dreaming_v2_check_history_before_insert','dreaming_v2_check_history_before_progress','dreaming_v2_check_history_before_settlement','dreaming_v2_evidence_guard_reserve','dreaming_v2_progress_guard');

INSERT INTO fg053_guard SELECT COUNT(*) FROM pragma_encoding WHERE encoding <> 'UTF-8';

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

CREATE TABLE field_guide_versions (
  id TEXT PRIMARY KEY NOT NULL,
  ai_identity_id TEXT NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
  legacy_language TEXT CHECK(legacy_language IS NULL OR legacy_language IN ('pl','en')),
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0,1)),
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
  CHECK(is_archived=0 OR legacy_language IS NOT NULL)
);

CREATE TABLE field_guide_settings (
  ai_identity_id TEXT NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
  capacity_tokens INTEGER NOT NULL DEFAULT 2048 CHECK(capacity_tokens IN (512,1024,2048,4096,8192)),
  active_version_id TEXT REFERENCES field_guide_versions(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(ai_identity_id)
);

CREATE TABLE field_guide_activation_events (
  id TEXT PRIMARY KEY NOT NULL,
  ai_identity_id TEXT NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
  legacy_language TEXT CHECK(legacy_language IS NULL OR legacy_language IN ('pl','en')),
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0,1)),
  from_version_id TEXT REFERENCES field_guide_versions(id) ON DELETE CASCADE,
  to_version_id TEXT NOT NULL REFERENCES field_guide_versions(id) ON DELETE CASCADE,
  activation_source TEXT NOT NULL CHECK(activation_source IN ('initial_version','legacy_profile_baseline','human_restore','training_reflection','dreaming')),
  created_at TEXT NOT NULL,
  CHECK(is_archived=0 OR legacy_language IS NOT NULL)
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

CREATE TABLE field_guide_legacy_settings (
  ai_identity_id TEXT NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
  language TEXT NOT NULL CHECK(language IN ('pl','en')),
  capacity_tokens INTEGER NOT NULL CHECK(capacity_tokens IN (512,1024,2048,4096,8192)),
  active_version_id TEXT REFERENCES field_guide_versions(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL,
  was_selected INTEGER NOT NULL CHECK(was_selected IN (0,1)),
  update_count INTEGER NOT NULL CHECK(update_count >= 0),
  last_activity TEXT NOT NULL,
  PRIMARY KEY(ai_identity_id, language)
);
CREATE UNIQUE INDEX idx_field_guide_legacy_selected ON field_guide_legacy_settings(ai_identity_id) WHERE was_selected=1;
CREATE UNIQUE INDEX idx_field_guide_versions_canonical_ordinal ON field_guide_versions(ai_identity_id,version_number) WHERE is_archived=0;
CREATE UNIQUE INDEX idx_field_guide_versions_archived_ordinal ON field_guide_versions(ai_identity_id,legacy_language,version_number) WHERE is_archived=1;
CREATE INDEX idx_field_guide_activation_identity ON field_guide_activation_events(ai_identity_id,created_at DESC) WHERE is_archived=0;
CREATE INDEX idx_field_guide_legacy_profile ON field_guide_legacy_baselines(profile_id,resolution_status);
-- Restore from the guarded projection before activating normal append-only triggers.
INSERT INTO field_guide_versions SELECT * FROM fg053_versions ORDER BY ai_identity_id,legacy_language,version_number;
INSERT INTO field_guide_settings SELECT * FROM fg053_settings;
INSERT INTO field_guide_activation_events SELECT * FROM fg053_activation_events;
INSERT INTO field_guide_legacy_baselines SELECT * FROM fg053_legacy_baselines;
INSERT INTO field_guide_legacy_settings SELECT * FROM fg053_legacy_settings;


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
     AND v.is_archived = 0 AND v.estimated_tokens <= NEW.capacity_tokens
 )
BEGIN
  SELECT RAISE(ABORT, 'active Field Guide version belongs to another AI identity, archive or exceeds capacity');
END;

CREATE TRIGGER field_guide_settings_active_identity_guard
BEFORE UPDATE OF active_version_id, capacity_tokens, ai_identity_id ON field_guide_settings
WHEN NEW.active_version_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM field_guide_versions v
   WHERE v.id = NEW.active_version_id
     AND v.ai_identity_id = NEW.ai_identity_id
     AND v.is_archived = 0 AND v.estimated_tokens <= NEW.capacity_tokens
 )
BEGIN
  SELECT RAISE(ABORT, 'active Field Guide version belongs to another AI identity, archive or exceeds capacity');
END;

CREATE TRIGGER field_guide_versions_lineage_identity_guard
BEFORE INSERT ON field_guide_versions
WHEN (
  NEW.previous_version_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM field_guide_versions v
    WHERE v.id = NEW.previous_version_id
      AND v.ai_identity_id = NEW.ai_identity_id
      AND v.is_archived = 0 AND v.version_number < NEW.version_number
  )
) OR (
  NEW.restored_from_version_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM field_guide_versions v
    WHERE v.id = NEW.restored_from_version_id
      AND v.ai_identity_id = NEW.ai_identity_id
      AND v.is_archived = 0 AND v.version_number < NEW.version_number
  )
)
BEGIN
  SELECT RAISE(ABORT, 'Field Guide version lineage crosses AI identity or archived lineage');
END;

CREATE TRIGGER field_guide_versions_append_only_update
BEFORE UPDATE ON field_guide_versions
WHEN NOT (
  NEW.id IS OLD.id
  AND NEW.ai_identity_id IS OLD.ai_identity_id
  AND NEW.legacy_language IS OLD.legacy_language
  AND NEW.is_archived IS OLD.is_archived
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
  AND NEW.resolved_language IS NULL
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
      AND v.is_archived = 0
  )
 ) AND NOT (
  EXISTS (SELECT 1 FROM controlled_purge_context WHERE id=1)
  AND NEW.id IS OLD.id AND NEW.profile_id IS OLD.profile_id
  AND NEW.original_content IS OLD.original_content
  AND NEW.source_profile_updated_at IS OLD.source_profile_updated_at
  AND NEW.created_at IS OLD.created_at AND NEW.resolution_status IS OLD.resolution_status
  AND NEW.resolved_language IS OLD.resolved_language AND NEW.resolved_at IS OLD.resolved_at
  AND (NEW.resolved_ai_identity_id IS OLD.resolved_ai_identity_id OR NEW.resolved_ai_identity_id IS NULL)
  AND (NEW.resolved_version_id IS OLD.resolved_version_id OR NEW.resolved_version_id IS NULL)
)
BEGIN
  SELECT RAISE(ABORT, 'legacy Field Guide baseline may only be resolved once');
END;

CREATE TRIGGER field_guide_activation_identity_guard
BEFORE INSERT ON field_guide_activation_events
WHEN NOT EXISTS (
  SELECT 1 FROM field_guide_versions v
  WHERE v.id = NEW.to_version_id
    AND v.ai_identity_id = NEW.ai_identity_id
    AND v.is_archived = 0 AND v.previous_version_id IS NEW.from_version_id
) OR (
  NEW.from_version_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM field_guide_versions v
    WHERE v.id = NEW.from_version_id
      AND v.ai_identity_id = NEW.ai_identity_id
      AND v.is_archived = 0
  )
)
BEGIN
  SELECT RAISE(ABORT, 'Field Guide activation crosses AI identity or archived lineage');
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
    WHERE ai_identity_id = NEW.ai_identity_id
)
BEGIN
    SELECT RAISE(ABORT, 'STALE_FIELD_GUIDE_BASE');
END;

-- No new language lineage or write into archived data is permitted.
CREATE TRIGGER field_guide_new_version_canonical BEFORE INSERT ON field_guide_versions
WHEN NEW.is_archived<>0 OR NEW.legacy_language IS NOT NULL OR NOT EXISTS (
 SELECT 1 FROM field_guide_settings s WHERE s.ai_identity_id=NEW.ai_identity_id
 AND NEW.estimated_tokens <= s.capacity_tokens AND NEW.capacity_tokens_at_creation=s.capacity_tokens
 AND NEW.version_number=COALESCE((SELECT v.version_number+1 FROM field_guide_versions v WHERE v.id=s.active_version_id),1)
)
BEGIN SELECT RAISE(ABORT,'Field Guide requires a canonical setting, capacity and next version'); END;
CREATE TRIGGER field_guide_new_activation_canonical BEFORE INSERT ON field_guide_activation_events
WHEN NEW.is_archived<>0 OR NEW.legacy_language IS NOT NULL
BEGIN SELECT RAISE(ABORT,'Archived Field Guide is read-only'); END;
CREATE TRIGGER field_guide_settings_activation_cas BEFORE UPDATE OF active_version_id ON field_guide_settings
WHEN NEW.active_version_id IS NOT OLD.active_version_id
 AND NOT (NEW.active_version_id IS NULL AND EXISTS (SELECT 1 FROM controlled_purge_context WHERE id=1))
 AND NOT EXISTS (SELECT 1 FROM field_guide_versions v JOIN field_guide_activation_events e ON e.to_version_id=v.id
   WHERE v.id=NEW.active_version_id AND v.ai_identity_id=NEW.ai_identity_id AND v.is_archived=0
     AND v.previous_version_id IS OLD.active_version_id AND e.is_archived=0
     AND e.from_version_id IS OLD.active_version_id AND e.ai_identity_id=NEW.ai_identity_id)
BEGIN SELECT RAISE(ABORT,'STALE_FIELD_GUIDE_BASE or missing activation'); END;
CREATE TRIGGER field_guide_settings_owner_immutable BEFORE UPDATE OF ai_identity_id ON field_guide_settings
WHEN NEW.ai_identity_id IS NOT OLD.ai_identity_id
BEGIN SELECT RAISE(ABORT,'Field Guide owner cannot change'); END;
CREATE TRIGGER field_guide_settings_delete_guard BEFORE DELETE ON field_guide_settings
WHEN NOT EXISTS (SELECT 1 FROM controlled_purge_context WHERE id=1)
BEGIN SELECT RAISE(ABORT,'Field Guide settings are preserved'); END;
CREATE TRIGGER field_guide_legacy_settings_no_insert BEFORE INSERT ON field_guide_legacy_settings
BEGIN SELECT RAISE(ABORT,'Legacy Field Guide settings are read-only'); END;
CREATE TRIGGER field_guide_legacy_settings_no_update BEFORE UPDATE ON field_guide_legacy_settings
WHEN NOT (EXISTS (SELECT 1 FROM controlled_purge_context WHERE id=1)
 AND NEW.ai_identity_id IS OLD.ai_identity_id AND NEW.language IS OLD.language
 AND NEW.capacity_tokens IS OLD.capacity_tokens AND NEW.updated_at IS OLD.updated_at
 AND NEW.was_selected IS OLD.was_selected AND NEW.update_count IS OLD.update_count AND NEW.last_activity IS OLD.last_activity
 AND (NEW.active_version_id IS OLD.active_version_id OR NEW.active_version_id IS NULL))
BEGIN SELECT RAISE(ABORT,'Legacy Field Guide settings are read-only'); END;
CREATE TRIGGER field_guide_legacy_settings_no_delete BEFORE DELETE ON field_guide_legacy_settings
WHEN NOT EXISTS (SELECT 1 FROM controlled_purge_context WHERE id=1)
BEGIN SELECT RAISE(ABORT,'Legacy Field Guide settings are read-only'); END;
-- Keep old pins for historic proof, but they must no longer control new writes.
CREATE TRIGGER field_guide_legacy_pin_no_insert BEFORE INSERT ON dreaming_common_guides
BEGIN SELECT RAISE(ABORT,'Legacy Dreaming guide choice is read-only'); END;
CREATE TRIGGER field_guide_legacy_pin_no_update BEFORE UPDATE ON dreaming_common_guides
BEGIN SELECT RAISE(ABORT,'Legacy Dreaming guide choice is read-only'); END;
CREATE TRIGGER field_guide_legacy_pin_no_delete BEFORE DELETE ON dreaming_common_guides
WHEN NOT EXISTS (SELECT 1 FROM controlled_purge_context WHERE id=1)
BEGIN SELECT RAISE(ABORT,'Legacy Dreaming guide choice is read-only'); END;


-- Additional guards for NEW canonical rows only. Run after the historical projection
-- has been copied. Existing historical JSON and hashes must never be rewritten.
-- SQLite checks structure/lineage, NOT a cryptographic digest of content. The native
-- host must recompute SHA-256 inside the same write transaction before publication.
CREATE TRIGGER field_guide_new_version_proof BEFORE INSERT ON field_guide_versions
BEGIN
  SELECT CASE WHEN json_valid(NEW.source_snapshot_json) <> 1
    THEN RAISE(ABORT,'Invalid Field Guide sourceSnapshot JSON') END;
  SELECT CASE WHEN json_type(NEW.source_snapshot_json) IS NOT 'object'
    OR json_type(NEW.source_snapshot_json,'$.schemaVersion') IS NOT 'integer'
    OR json_extract(NEW.source_snapshot_json,'$.schemaVersion') IS NOT 1
    OR json_type(NEW.source_snapshot_json,'$.profileId') IS NOT 'text'
    OR trim(json_extract(NEW.source_snapshot_json,'$.profileId')) = ''
    OR NOT EXISTS (SELECT 1 FROM ai_identities i WHERE i.id=NEW.ai_identity_id
      AND i.role='viewer' AND i.profile_id=json_extract(NEW.source_snapshot_json,'$.profileId'))
    OR json_type(NEW.source_snapshot_json,'$.sourceKind') IS NOT 'text'
    OR json_extract(NEW.source_snapshot_json,'$.sourceKind') NOT IN
       ('factory-baseline','clean-start','legacy-profile-baseline','human-restore','training-reflection','dreaming')
    OR json_type(NEW.source_snapshot_json,'$.capturedAt') IS NOT 'text'
    OR EXISTS (SELECT 1 FROM json_each(NEW.source_snapshot_json) GROUP BY key HAVING COUNT(*) > 1)
    THEN RAISE(ABORT,'Invalid Field Guide sourceSnapshot schema or owner') END;
  -- Round-trip the exact UTC calendar representation; julianday normalizes invalid days.
  SELECT CASE WHEN 2 <> (
    SELECT COUNT(*) FROM (SELECT json_extract(NEW.source_snapshot_json,'$.capturedAt') AS stamp UNION ALL SELECT NEW.created_at)
    WHERE (length(stamp)=20 OR length(stamp) BETWEEN 22 AND 24)
      AND substr(stamp,1,19) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]'
      AND substr(stamp,-1)='Z'
      AND (length(stamp)=20 OR (substr(stamp,20,1)='.' AND substr(stamp,21,length(stamp)-21) NOT GLOB '*[^0-9]*'))
      AND strftime('%Y-%m-%dT%H:%M:%fZ',julianday(stamp)) =
          substr(stamp,1,19)||'.'||CASE WHEN length(stamp)=20 THEN '000'
            ELSE substr(substr(stamp,21,length(stamp)-21)||'000',1,3) END||'Z'
  ) THEN RAISE(ABORT,'Invalid Field Guide sourceSnapshot capturedAt or createdAt') END;
  SELECT CASE WHEN length(NEW.content_sha256)<>64 OR NEW.content_sha256 GLOB '*[^0-9a-f]*'
    OR EXISTS (SELECT 1 FROM json_each(NEW.source_snapshot_json)
      WHERE key IN ('dreamingSnapshotSha256','dreamingRequestSha256','dreamingResponseSha256','lexiconSha256','fieldGuideUpdatePacketSha256')
      AND (type<>'text' OR length(value)<>64 OR value GLOB '*[^0-9a-f]*'))
    OR EXISTS (SELECT 1 FROM json_each(NEW.source_snapshot_json)
      WHERE key IN ('sourceTrainingRunId','sourceSessionId','restoredFromVersionId','legacyBaselineId','lexiconId','lexiconVersion','dreamingRunId','legacyProfileUpdatedAt')
      AND (type<>'text' OR trim(value)=''))
    OR EXISTS (SELECT 1 FROM json_each(NEW.source_snapshot_json)
      WHERE key IN ('sourceSessionCode','changeSummary') AND type<>'text')
    OR NEW.source_training_run_id IS NOT json_extract(NEW.source_snapshot_json,'$.sourceTrainingRunId')
    OR NEW.source_session_id IS NOT json_extract(NEW.source_snapshot_json,'$.sourceSessionId')
    OR NEW.restored_from_version_id IS NOT json_extract(NEW.source_snapshot_json,'$.restoredFromVersionId')
    OR NEW.lexicon_id IS NOT json_extract(NEW.source_snapshot_json,'$.lexiconId')
    OR NEW.lexicon_version IS NOT json_extract(NEW.source_snapshot_json,'$.lexiconVersion')
    THEN RAISE(ABORT,'Invalid Field Guide proof references or hash format') END;
  SELECT CASE WHEN json_type(NEW.source_snapshot_json,'$.identitySnapshot') IS NOT NULL AND (
    json_type(NEW.source_snapshot_json,'$.identitySnapshot') IS NOT 'object'
    OR json_extract(NEW.source_snapshot_json,'$.identitySnapshot.aiIdentityId') IS NOT NEW.ai_identity_id
    OR json_extract(NEW.source_snapshot_json,'$.identitySnapshot.profileId') IS NOT json_extract(NEW.source_snapshot_json,'$.profileId')
    OR json_type(NEW.source_snapshot_json,'$.identitySnapshot.credentialFingerprint') IS NOT 'text'
    OR trim(json_extract(NEW.source_snapshot_json,'$.identitySnapshot.credentialFingerprint'))=''
    OR json_type(NEW.source_snapshot_json,'$.identitySnapshot.provider') IS NOT 'text'
    OR trim(json_extract(NEW.source_snapshot_json,'$.identitySnapshot.provider'))=''
    OR json_type(NEW.source_snapshot_json,'$.identitySnapshot.modelId') IS NOT 'text'
    OR trim(json_extract(NEW.source_snapshot_json,'$.identitySnapshot.modelId'))=''
    OR json_type(NEW.source_snapshot_json,'$.identitySnapshot.modelRoute') IS NOT 'text'
    OR trim(json_extract(NEW.source_snapshot_json,'$.identitySnapshot.modelRoute'))=''
    OR (json_type(NEW.source_snapshot_json,'$.identitySnapshot.normalizedBaseUrl') IS NOT NULL AND
      (json_type(NEW.source_snapshot_json,'$.identitySnapshot.normalizedBaseUrl') IS NOT 'text'
      OR trim(json_extract(NEW.source_snapshot_json,'$.identitySnapshot.normalizedBaseUrl'))=''))
    OR EXISTS (SELECT 1 FROM json_each(NEW.source_snapshot_json,'$.identitySnapshot') GROUP BY key HAVING COUNT(*) > 1)
  ) THEN RAISE(ABORT,'Invalid Field Guide identitySnapshot') END;
  SELECT CASE WHEN
    (json_extract(NEW.source_snapshot_json,'$.sourceKind') IN ('factory-baseline','clean-start')
      AND (NEW.previous_version_id IS NOT NULL OR NEW.version_number<>1))
    OR (json_extract(NEW.source_snapshot_json,'$.sourceKind')='training-reflection' AND NEW.previous_version_id IS NULL)
    OR ((json_extract(NEW.source_snapshot_json,'$.sourceKind')='human-restore') <> (NEW.restored_from_version_id IS NOT NULL))
    OR (NEW.restored_from_version_id IS NOT NULL AND (NEW.previous_version_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM field_guide_versions v WHERE v.id=NEW.restored_from_version_id
      AND v.ai_identity_id=NEW.ai_identity_id AND v.is_archived=0 AND v.version_number<NEW.version_number
      AND v.estimated_tokens <= NEW.capacity_tokens_at_creation
      AND v.content IS NEW.content AND v.content_sha256 IS NEW.content_sha256)))
    OR ((json_extract(NEW.source_snapshot_json,'$.sourceKind')='legacy-profile-baseline') <>
       (json_type(NEW.source_snapshot_json,'$.legacyBaselineId') IS NOT NULL))
    OR (json_type(NEW.source_snapshot_json,'$.legacyBaselineId') IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM field_guide_legacy_baselines b WHERE b.id=json_extract(NEW.source_snapshot_json,'$.legacyBaselineId')
        AND b.profile_id=json_extract(NEW.source_snapshot_json,'$.profileId') AND b.resolution_status='unresolved'))
    THEN RAISE(ABORT,'Invalid Field Guide source lineage or restore proof') END;
END;

CREATE TRIGGER field_guide_new_activation_proof BEFORE INSERT ON field_guide_activation_events
WHEN NOT EXISTS (
  SELECT 1 FROM field_guide_versions v WHERE v.id=NEW.to_version_id AND v.ai_identity_id=NEW.ai_identity_id
    AND v.is_archived=0 AND v.legacy_language IS NULL AND v.previous_version_id IS NEW.from_version_id AND v.created_at=NEW.created_at
    AND NOT EXISTS (SELECT 1 FROM field_guide_activation_events e WHERE e.to_version_id=v.id)
    AND CASE NEW.activation_source
      WHEN 'initial_version' THEN json_extract(v.source_snapshot_json,'$.sourceKind') IN ('factory-baseline','clean-start')
      WHEN 'legacy_profile_baseline' THEN json_extract(v.source_snapshot_json,'$.sourceKind')='legacy-profile-baseline'
      WHEN 'human_restore' THEN json_extract(v.source_snapshot_json,'$.sourceKind')='human-restore'
      WHEN 'training_reflection' THEN json_extract(v.source_snapshot_json,'$.sourceKind')='training-reflection'
      WHEN 'dreaming' THEN json_extract(v.source_snapshot_json,'$.sourceKind')='dreaming'
      ELSE 0 END
)
BEGIN SELECT RAISE(ABORT,'Invalid Field Guide activation proof'); END;


-- Defense in depth for the 053 candidate, not an authorization or hash boundary.
-- Database encoding is checked before cutover. For valid UTF-8, count UTF-16
-- units (ASCII/2/3-byte scalar = 1, 4-byte scalar = 2, continuation = 0).
-- conservative-char-v1 = ceil(units*23/70) for the bounded document domain.
-- ASCII takes the fast path. Bound the non-ASCII byte scan before executing it.
-- Existing rows were copied before installing these guards: do not rewrite or
-- reject historical estimates in the migration. Host must validate Unicode,
-- actual SHA-256, full provenance and authorization inside the same transaction.
CREATE TRIGGER field_guide_new_version_content_guard BEFORE INSERT ON field_guide_versions
BEGIN
  SELECT CASE WHEN typeof(NEW.content)<>'text' OR typeof(NEW.estimated_tokens)<>'integer'
    OR length(CAST(NEW.content AS BLOB))>3*((NEW.capacity_tokens_at_creation*70)/23)
    THEN RAISE(ABORT,'Invalid Field Guide content size') END;
  SELECT CASE WHEN NEW.estimated_tokens <> (CASE WHEN length(CAST(NEW.content AS BLOB))=length(NEW.content) THEN
        (length(NEW.content)*23+69)/70
      ELSE (WITH RECURSIVE octets(pos,units) AS (
        SELECT 1,0 UNION ALL
        SELECT pos+1,units+CASE
          WHEN hex(substr(CAST(NEW.content AS BLOB),pos,1))<'80' THEN 1
          WHEN hex(substr(CAST(NEW.content AS BLOB),pos,1))<'C0' THEN 0
          WHEN hex(substr(CAST(NEW.content AS BLOB),pos,1))<'F0' THEN 1 ELSE 2 END
        FROM octets WHERE pos<=length(CAST(NEW.content AS BLOB))
      ) SELECT (MAX(units)*23+69)/70 FROM octets) END)
    THEN RAISE(ABORT,'Field Guide estimated tokens mismatch') END;
  SELECT CASE WHEN json_valid(NEW.source_snapshot_json)=1 THEN CASE
    WHEN json_extract(NEW.source_snapshot_json,'$.sourceKind') IN ('training-reflection','dreaming')
    AND (length(CAST(NEW.content AS BLOB))>NEW.capacity_tokens_at_creation*5
      OR instr(lower(NEW.content),'[end field guide data')>0
      OR instr(lower(NEW.content),'[system')>0
      OR instr(lower(NEW.content),'[developer')>0
      OR instr(lower(NEW.content),'[begin data:')>0
      OR instr(lower(NEW.content),'[end data:')>0)
    THEN RAISE(ABORT,'Invalid Field Guide AI update content') END END;
END;

CREATE TRIGGER field_guide_capacity_actual_content_guard BEFORE UPDATE OF capacity_tokens ON field_guide_settings
WHEN NEW.active_version_id IS NOT NULL
BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM field_guide_versions v WHERE v.id=NEW.active_version_id
    AND (length(CAST(v.content AS BLOB))>3*((NEW.capacity_tokens*70)/23)
      OR (NEW.capacity_tokens<OLD.capacity_tokens
        AND json_extract(v.source_snapshot_json,'$.sourceKind') IN ('training-reflection','dreaming')
        AND length(CAST(v.content AS BLOB))>NEW.capacity_tokens*5)))
    THEN RAISE(ABORT,'Capacity cannot be reduced below active Field Guide size') END;
  SELECT CASE WHEN EXISTS (SELECT 1 FROM field_guide_versions v WHERE v.id=NEW.active_version_id
    AND NEW.capacity_tokens < (CASE WHEN length(CAST(v.content AS BLOB))=length(v.content) THEN
        (length(v.content)*23+69)/70
      ELSE (WITH RECURSIVE octets(pos,units) AS (
        SELECT 1,0 UNION ALL
        SELECT pos+1,units+CASE
          WHEN hex(substr(CAST(v.content AS BLOB),pos,1))<'80' THEN 1
          WHEN hex(substr(CAST(v.content AS BLOB),pos,1))<'C0' THEN 0
          WHEN hex(substr(CAST(v.content AS BLOB),pos,1))<'F0' THEN 1 ELSE 2 END
        FROM octets WHERE pos<=length(CAST(v.content AS BLOB))
      ) SELECT (MAX(units)*23+69)/70 FROM octets) END))
    THEN RAISE(ABORT,'Capacity cannot be reduced below active Field Guide size') END;
END;


INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM main.field_guide_versions EXCEPT SELECT * FROM fg053_versions);

INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM fg053_versions EXCEPT SELECT * FROM main.field_guide_versions);

INSERT INTO fg053_guard SELECT ABS((SELECT COUNT(*) FROM main.field_guide_versions)-(SELECT COUNT(*) FROM fg053_versions));

INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM main.field_guide_settings EXCEPT SELECT * FROM fg053_settings);

INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM fg053_settings EXCEPT SELECT * FROM main.field_guide_settings);

INSERT INTO fg053_guard SELECT ABS((SELECT COUNT(*) FROM main.field_guide_settings)-(SELECT COUNT(*) FROM fg053_settings));

INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM main.field_guide_activation_events EXCEPT SELECT * FROM fg053_activation_events);

INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM fg053_activation_events EXCEPT SELECT * FROM main.field_guide_activation_events);

INSERT INTO fg053_guard SELECT ABS((SELECT COUNT(*) FROM main.field_guide_activation_events)-(SELECT COUNT(*) FROM fg053_activation_events));

INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM main.field_guide_legacy_baselines EXCEPT SELECT * FROM fg053_legacy_baselines);

INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM fg053_legacy_baselines EXCEPT SELECT * FROM main.field_guide_legacy_baselines);

INSERT INTO fg053_guard SELECT ABS((SELECT COUNT(*) FROM main.field_guide_legacy_baselines)-(SELECT COUNT(*) FROM fg053_legacy_baselines));

INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM main.field_guide_legacy_settings EXCEPT SELECT * FROM fg053_legacy_settings);

INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM fg053_legacy_settings EXCEPT SELECT * FROM main.field_guide_legacy_settings);

INSERT INTO fg053_guard SELECT ABS((SELECT COUNT(*) FROM main.field_guide_legacy_settings)-(SELECT COUNT(*) FROM fg053_legacy_settings));

INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM main.dreaming_common_guides EXCEPT SELECT * FROM fg053_legacy_dreaming_pins);

INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM fg053_legacy_dreaming_pins EXCEPT SELECT * FROM main.dreaming_common_guides);

INSERT INTO fg053_guard SELECT ABS((SELECT COUNT(*) FROM main.dreaming_common_guides)-(SELECT COUNT(*) FROM fg053_legacy_dreaming_pins));

INSERT INTO fg053_guard SELECT COUNT(*) FROM pragma_foreign_key_check;
