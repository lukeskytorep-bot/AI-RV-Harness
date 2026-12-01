-- Expand the isolated activation table without rewriting published migrations.
DROP TRIGGER field_guide_activation_events_append_only_delete;
ALTER TABLE field_guide_activation_events RENAME TO field_guide_activation_events_before_043;


CREATE TABLE field_guide_activation_events (
  id TEXT PRIMARY KEY NOT NULL,
  ai_identity_id TEXT NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
  language TEXT NOT NULL CHECK(language IN ('pl','en')),
  from_version_id TEXT REFERENCES field_guide_versions(id) ON DELETE CASCADE,
  to_version_id TEXT NOT NULL REFERENCES field_guide_versions(id) ON DELETE CASCADE,
  activation_source TEXT NOT NULL CHECK(activation_source IN ('initial_version','legacy_profile_baseline','human_restore','training_reflection','dreaming')),
  created_at TEXT NOT NULL
);

INSERT INTO field_guide_activation_events (id, ai_identity_id, language, from_version_id, to_version_id, activation_source, created_at)
SELECT id, ai_identity_id, language, from_version_id, to_version_id, activation_source, created_at
FROM field_guide_activation_events_before_043;
DROP TABLE field_guide_activation_events_before_043;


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

-- A Training or restore write prepared before Dreaming must also respect the base.
CREATE TRIGGER field_guide_versions_current_base BEFORE INSERT ON field_guide_versions
WHEN NEW.previous_version_id IS NOT (
    SELECT active_version_id FROM field_guide_settings
    WHERE ai_identity_id = NEW.ai_identity_id AND language = NEW.language
)
BEGIN
    SELECT RAISE(ABORT, 'STALE_FIELD_GUIDE_BASE');
END;

CREATE TABLE dreaming_memory_settlements (
    run_id TEXT NOT NULL REFERENCES dreaming_runs(id) ON DELETE CASCADE,
    stage TEXT NOT NULL CHECK (stage IN ('field_guide', 'viewer_notes')),
    status TEXT NOT NULL CHECK (status IN ('updated', 'no_change', 'preserved', 'conflict')),
    version_id TEXT,
    plan_json TEXT NOT NULL CHECK (json_valid(plan_json)),
    created_at TEXT NOT NULL,
    PRIMARY KEY (run_id, stage)
);

CREATE VIEW dreaming_memory_bases AS
SELECT r.id AS run_id, r.profile_id, r.viewer_id, r.revision, r.snapshot_json, r.snapshot_sha256, r.progress_json,
    COALESCE(json_extract(r.snapshot_json, '$.fieldGuideLanguage'), json_extract(r.snapshot_json, '$.language')) AS guide_language,
    g.active_version_id AS guide_id, n.active_version_id AS notes_id,
    COALESCE(g.capacity_tokens, 2048) AS guide_capacity, COALESCE(n.capacity_tokens, 1024) AS notes_capacity
FROM dreaming_runs r
LEFT JOIN field_guide_settings g ON g.ai_identity_id = r.viewer_id
  AND g.language = COALESCE(json_extract(r.snapshot_json, '$.fieldGuideLanguage'), json_extract(r.snapshot_json, '$.language'))
LEFT JOIN ai_note_settings n ON n.ai_identity_id = r.viewer_id;

CREATE TRIGGER dreaming_memory_settlement_guard BEFORE INSERT ON dreaming_memory_settlements
BEGIN
    SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM dreaming_memory_bases b
        JOIN profiles p ON p.id = b.profile_id AND p.archived_at IS NULL
        JOIN ai_identities a ON a.id = b.viewer_id AND a.profile_id = b.profile_id AND a.role = 'viewer'
        WHERE b.run_id = NEW.run_id AND a.model_route = json_extract(b.snapshot_json, '$.modelRoute')
          AND b.revision = json_extract(NEW.plan_json, '$.revision')
          AND json_extract(b.progress_json, '$.phase') = 'running'
          AND json_extract(b.progress_json, '$.owner') = json_extract(NEW.plan_json, '$.owner')
          AND json_extract(b.progress_json, '$.ownerEpoch') = json_extract(NEW.plan_json, '$.epoch')
          AND json_extract(b.progress_json, '$.expiresAt') > unixepoch('now', 'subsec') * 1000
          AND EXISTS (
              SELECT 1 FROM json_each(b.progress_json, '$.attempts') attempt
              WHERE json_extract(attempt.value, '$.operation') = NEW.stage
                AND json_extract(attempt.value, '$.turn') = 0
                AND json_extract(attempt.value, '$.slot') = json_extract(NEW.plan_json, '$.slot')
                AND (
                    (json_extract(NEW.plan_json, '$.mode') = 'apply'
                        AND json_extract(attempt.value, '$.outcome.kind') = 'response_received'
                        AND json_extract(attempt.value, '$.outcome.validation.kind') = 'accepted')
                    OR (json_extract(NEW.plan_json, '$.mode') = 'preserve_exhausted'
                        AND json_extract(attempt.value, '$.slot') = 1
                        AND (json_extract(attempt.value, '$.outcome.kind') = 'failed'
                             OR (json_extract(attempt.value, '$.outcome.kind') = 'response_received'
                                 AND json_extract(attempt.value, '$.outcome.validation.kind') = 'rejected')))
                )
                AND json_extract(attempt.value, '$.contractSha256') = json_extract(NEW.plan_json, '$.contractSha256')
                AND (NEW.stage = 'field_guide' OR (
                    json_type(attempt.value, '$.guideDependency') = 'object'
                    AND json_extract(attempt.value, '$.guideDependency.versionId') IS json_extract(NEW.plan_json, '$.expectedGuideId')
                ))
          )
          AND (
            (NEW.stage = 'field_guide' AND json_extract(b.snapshot_json, '$.fieldGuideVersionId') IS json_extract(NEW.plan_json, '$.expectedGuideId'))
            OR (NEW.stage = 'viewer_notes'
                AND json_extract(b.snapshot_json, '$.viewerNotesVersionId') IS json_extract(NEW.plan_json, '$.expectedNotesId')
                AND EXISTS (SELECT 1 FROM dreaming_memory_settlements guide WHERE guide.run_id = NEW.run_id
                  AND guide.stage = 'field_guide' AND guide.status IN ('updated', 'no_change', 'preserved')
                  AND guide.version_id IS json_extract(NEW.plan_json, '$.expectedGuideId')))
          )
    ) THEN RAISE(ABORT, 'Dreaming settlement lost execution scope or receipt') END;
    SELECT CASE WHEN NEW.status = 'updated' AND (
        NEW.version_id IS NULL OR json_type(NEW.plan_json, '$.content') IS NOT 'text'
        OR COALESCE(json_extract(NEW.plan_json, '$.estimatedTokens'), -1) < 0
        OR json_extract(NEW.plan_json, '$.estimatedTokens') > json_extract(NEW.plan_json, '$.capacity')
        OR length(CAST(json_extract(NEW.plan_json, '$.content') AS BLOB)) > json_extract(NEW.plan_json, '$.capacity') * 5
    ) THEN RAISE(ABORT, 'Dreaming memory exceeds capacity or has invalid content') END;
END;

CREATE TRIGGER dreaming_field_guide_activate AFTER INSERT ON dreaming_memory_settlements
WHEN NEW.stage = 'field_guide' AND NEW.status = 'updated'
BEGIN
    INSERT INTO field_guide_settings (ai_identity_id, language, updated_at)
    SELECT viewer_id, guide_language, NEW.created_at FROM dreaming_memory_bases WHERE run_id = NEW.run_id
    ON CONFLICT (ai_identity_id, language) DO NOTHING;
    INSERT INTO field_guide_versions (id, ai_identity_id, language, version_number, content, content_sha256,
        estimated_tokens, estimator_version, capacity_tokens_at_creation, source_snapshot_json, previous_version_id, created_at)
    SELECT NEW.version_id, b.viewer_id, b.guide_language,
        (SELECT COALESCE(MAX(v.version_number), 0) + 1 FROM field_guide_versions v WHERE v.ai_identity_id = b.viewer_id AND v.language = b.guide_language),
        json_extract(NEW.plan_json, '$.content'), json_extract(NEW.plan_json, '$.contentSha256'),
        json_extract(NEW.plan_json, '$.estimatedTokens'), 'conservative-char-v1', b.guide_capacity,
        json_object('schemaVersion', 1, 'sourceKind', 'dreaming', 'profileId', b.profile_id, 'dreamingRunId', NEW.run_id,
            'dreamingSnapshotSha256', b.snapshot_sha256, 'dreamingRequestSha256', json_extract(NEW.plan_json, '$.contractSha256'),
            'dreamingResponseSha256', json_extract(NEW.plan_json, '$.responseSha256'),
            'capturedAt', NEW.created_at, 'changeSummary', json_extract(NEW.plan_json, '$.changeSummary')),
        b.guide_id, NEW.created_at
    FROM dreaming_memory_bases b WHERE b.run_id = NEW.run_id;
    INSERT INTO field_guide_activation_events (id, ai_identity_id, language, from_version_id, to_version_id, activation_source, created_at)
    SELECT NEW.version_id, viewer_id, guide_language, guide_id, NEW.version_id, 'dreaming', NEW.created_at
    FROM dreaming_memory_bases WHERE run_id = NEW.run_id;
    UPDATE field_guide_settings SET active_version_id = NEW.version_id, updated_at = NEW.created_at
    WHERE (ai_identity_id, language) = (SELECT viewer_id, guide_language FROM dreaming_memory_bases WHERE run_id = NEW.run_id);
END;

CREATE TRIGGER dreaming_viewer_notes_activate AFTER INSERT ON dreaming_memory_settlements
WHEN NEW.stage = 'viewer_notes' AND NEW.status = 'updated'
BEGIN
    INSERT INTO ai_note_settings (ai_identity_id, updated_at)
    SELECT viewer_id, NEW.created_at FROM dreaming_memory_bases WHERE run_id = NEW.run_id
    ON CONFLICT (ai_identity_id) DO NOTHING;
    INSERT INTO ai_note_reflection_runs (id, ai_identity_id, source_snapshot_json, base_version_id, base_content_sha256,
        reflection_packet_sha256, packet_json, attempt_count, status, raw_final_response_sha256,
        change_summary, created_at, completed_at)
    SELECT NEW.version_id, b.viewer_id,
        json_object('schemaVersion', 1, 'sourceKind', 'dreaming', 'dreamingRunId', NEW.run_id, 'profileId', b.profile_id,
            'dreamingSnapshotSha256', b.snapshot_sha256, 'dreamingRequestSha256', json_extract(NEW.plan_json, '$.contractSha256'),
            'dreamingResponseSha256', json_extract(NEW.plan_json, '$.responseSha256'),
            'sessionId', '', 'sessionCode', '', 'workspaceId', '', 'protocolId', 'dreaming',
            'protocolVersion', '', 'sessionRunType', 'dreaming', 'capturedAt', NEW.created_at),
        b.notes_id, (SELECT content_sha256 FROM ai_note_versions WHERE id = b.notes_id),
        json_extract(NEW.plan_json, '$.contractSha256'), '{}', json_extract(NEW.plan_json, '$.slot') + 1,
        'UPDATE', json_extract(NEW.plan_json, '$.responseSha256'), json_extract(NEW.plan_json, '$.changeSummary'), NEW.created_at, NEW.created_at
    FROM dreaming_memory_bases b WHERE b.run_id = NEW.run_id;
    INSERT INTO ai_note_versions (id, ai_identity_id, version_number, content, content_sha256, estimated_tokens,
        estimator_version, capacity_tokens_at_creation, source_snapshot_json, protocol_id, session_run_type,
        change_summary, base_version_id, base_content_sha256, reflection_run_id, reflection_packet_sha256,
        model_route_snapshot, generation_settings_json, created_at)
    SELECT NEW.version_id, b.viewer_id,
        (SELECT COALESCE(MAX(version_number), 0) + 1 FROM ai_note_versions WHERE ai_identity_id = b.viewer_id),
        json_extract(NEW.plan_json, '$.content'), json_extract(NEW.plan_json, '$.contentSha256'),
        json_extract(NEW.plan_json, '$.estimatedTokens'), 'conservative-char-v1', b.notes_capacity, r.source_snapshot_json,
        'dreaming', 'dreaming', r.change_summary, r.base_version_id, r.base_content_sha256, r.id,
        r.reflection_packet_sha256, json_extract(b.snapshot_json, '$.modelRoute'), '{"requested":{},"effective":{},"omitted":[]}', NEW.created_at
    FROM dreaming_memory_bases b JOIN ai_note_reflection_runs r ON r.id = NEW.version_id WHERE b.run_id = NEW.run_id;
    INSERT INTO ai_note_activation_events (id, ai_identity_id, from_version_id, to_version_id, activation_source, created_at)
    SELECT NEW.version_id, viewer_id, notes_id, NEW.version_id, 'model_update', NEW.created_at
    FROM dreaming_memory_bases WHERE run_id = NEW.run_id;
    UPDATE ai_note_settings SET active_version_id = NEW.version_id, updated_at = NEW.created_at
    WHERE ai_identity_id = (SELECT viewer_id FROM dreaming_memory_bases WHERE run_id = NEW.run_id);
END;

CREATE TRIGGER dreaming_memory_settlement_checkpoint AFTER INSERT ON dreaming_memory_settlements
BEGIN
    UPDATE dreaming_runs SET revision = revision + 1 WHERE id = NEW.run_id;
END;

CREATE TRIGGER dreaming_memory_settlement_immutable BEFORE UPDATE ON dreaming_memory_settlements
BEGIN
    SELECT RAISE(ABORT, 'Dreaming memory settlement is immutable');
END;

CREATE TRIGGER dreaming_memory_settlement_independent_delete BEFORE DELETE ON dreaming_memory_settlements
WHEN EXISTS (SELECT 1 FROM dreaming_runs WHERE id = OLD.run_id)
BEGIN
    SELECT RAISE(ABORT, 'Dreaming memory settlement cannot be deleted independently');
END;
