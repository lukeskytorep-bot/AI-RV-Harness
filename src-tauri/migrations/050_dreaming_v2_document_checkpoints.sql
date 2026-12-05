-- Keep one independent receipt for every V2 document outcome, even when no
-- document version or hypothesis revision is created.
CREATE TABLE dreaming_v2_document_checkpoints (
    run_id TEXT NOT NULL REFERENCES dreaming_runs(id) ON DELETE CASCADE,
    stage TEXT NOT NULL CHECK (stage IN ('field_guide', 'viewer_notes')),
    status TEXT NOT NULL,
    version_id TEXT,
    result_json TEXT NOT NULL CHECK (json_type(result_json) IS 'object'),
    PRIMARY KEY (run_id, stage)
);

INSERT INTO dreaming_v2_document_checkpoints (run_id, stage, status, version_id, result_json)
SELECT run_id, stage, status, version_id, json_extract(plan_json, '$.result')
FROM dreaming_memory_settlements WHERE json_extract(plan_json, '$.v2') IS 1;

CREATE TRIGGER dreaming_v2_document_checkpoint_record AFTER INSERT ON dreaming_memory_settlements
WHEN json_extract(NEW.plan_json, '$.v2') IS 1
BEGIN
    INSERT INTO dreaming_v2_document_checkpoints (run_id, stage, status, version_id, result_json)
    VALUES (NEW.run_id, NEW.stage, NEW.status, NEW.version_id, json_extract(NEW.plan_json, '$.result'));
END;

CREATE TRIGGER dreaming_v2_document_checkpoint_immutable BEFORE UPDATE ON dreaming_v2_document_checkpoints
BEGIN
    SELECT RAISE(ABORT, 'Dreaming document checkpoint is immutable');
END;

CREATE TRIGGER dreaming_v2_document_checkpoint_delete_guard BEFORE DELETE ON dreaming_v2_document_checkpoints
WHEN EXISTS (SELECT 1 FROM dreaming_runs WHERE id = OLD.run_id)
BEGIN
    SELECT RAISE(ABORT, 'Dreaming document checkpoint requires a run purge');
END;

CREATE VIEW dreaming_v2_incomplete_documents AS
WITH settlements AS (
    SELECT * FROM dreaming_memory_settlements WHERE json_extract(plan_json, '$.v2') IS 1
), versions AS (
    SELECT id, ai_identity_id, content, content_sha256, source_snapshot_json, 'field_guide' AS stage FROM field_guide_versions
    UNION ALL
    SELECT id, ai_identity_id, content, content_sha256, source_snapshot_json, 'viewer_notes' AS stage FROM ai_note_versions
), published AS (
    SELECT *, CASE WHEN json_valid(source_snapshot_json) THEN json_extract(source_snapshot_json, '$.dreamingRunId') END AS linked_run,
        CASE WHEN json_valid(source_snapshot_json) THEN json_extract(source_snapshot_json, '$.dreamingSnapshotSha256') END AS linked_snapshot
    FROM versions
), broken AS (
    SELECT c.run_id FROM dreaming_v2_document_checkpoints c
    LEFT JOIN settlements s ON s.run_id = c.run_id AND s.stage = c.stage
    WHERE s.run_id IS NULL OR c.status IS NOT s.status OR c.version_id IS NOT s.version_id
       OR c.result_json IS NOT json_extract(s.plan_json, '$.result')
       OR json_extract(c.result_json, '$.journalSha256') IS NOT json_extract(s.plan_json, '$.journal.sha256')
    UNION
    SELECT s.run_id FROM settlements s JOIN dreaming_runs r ON r.id = s.run_id
    LEFT JOIN dreaming_v2_document_checkpoints c ON c.run_id = s.run_id AND c.stage = s.stage
    WHERE c.run_id IS NULL OR (s.status = 'updated' AND NOT EXISTS (
        SELECT 1 FROM published v
        WHERE v.id = s.version_id AND v.stage = s.stage AND v.ai_identity_id = r.viewer_id
          AND v.linked_run IS s.run_id AND v.linked_snapshot IS r.snapshot_sha256
          AND v.content IS json_extract(s.plan_json, '$.content')
          AND v.content_sha256 IS json_extract(s.plan_json, '$.result.documentSha256')
    ))
    UNION
    SELECT r.id FROM published v JOIN dreaming_runs r ON r.id = v.linked_run
    WHERE json_extract(r.snapshot_json, '$.preparation.resources.consolidationProtocol') IS 1
      AND NOT EXISTS (
        SELECT 1 FROM settlements s WHERE s.run_id = r.id AND s.stage = v.stage
          AND s.status = 'updated' AND s.version_id = v.id
      )
)
SELECT r.id AS run_id, r.profile_id, r.viewer_id,
       json_extract(r.snapshot_json, '$.modelRoute') AS model_route,
       json_extract(r.snapshot_json, '$.language') AS language
FROM broken JOIN dreaming_runs r ON r.id = broken.run_id;

-- Reuse the history fence already shared by preparation, progress, and restore.
DROP VIEW dreaming_v2_incomplete_history;
CREATE VIEW dreaming_v2_incomplete_history AS
SELECT r.id AS run_id, r.profile_id, r.viewer_id,
       json_extract(r.snapshot_json, '$.modelRoute') AS model_route,
       json_extract(r.snapshot_json, '$.language') AS language
FROM dreaming_runs r
LEFT JOIN dreaming_hypothesis_checkpoints checkpoint ON checkpoint.run_id = r.id
LEFT JOIN dreaming_hypothesis_settlements settlement ON settlement.run_id = r.id
WHERE json_extract(r.snapshot_json, '$.version') = 2 AND (
    checkpoint.payload_sha256 IS NOT settlement.payload_sha256
    OR NOT (
        (json_extract(r.snapshot_json, '$.hypotheses.revision') IS 0
         AND json_extract(r.snapshot_json, '$.hypotheses.sha256') IS '5667db9b1a2fcdffe269254c9c340590523b8998c19a4c4775c09d904a4d2e52')
        OR EXISTS (
            SELECT 1 FROM dreaming_hypothesis_history h
            WHERE h.profile_id = r.profile_id AND h.viewer_id = r.viewer_id
              AND h.model_route = json_extract(r.snapshot_json, '$.modelRoute')
              AND h.language = json_extract(r.snapshot_json, '$.language')
              AND h.result_revision = json_extract(r.snapshot_json, '$.hypotheses.revision')
              AND h.result_sha256 = json_extract(r.snapshot_json, '$.hypotheses.sha256')
        )
    )
)
UNION
SELECT run_id, profile_id, viewer_id, model_route, language
FROM dreaming_v2_incomplete_documents;

CREATE TRIGGER dreaming_v2_document_history_before_settlement BEFORE INSERT ON dreaming_memory_settlements
WHEN json_extract(NEW.plan_json, '$.v2') IS 1 AND EXISTS (
    SELECT 1 FROM dreaming_runs r JOIN dreaming_v2_incomplete_documents i
      ON i.profile_id = r.profile_id AND i.viewer_id = r.viewer_id
      AND i.model_route = json_extract(r.snapshot_json, '$.modelRoute')
      AND i.language = json_extract(r.snapshot_json, '$.language')
    WHERE r.id = NEW.run_id
)
BEGIN
    SELECT RAISE(ABORT, 'Incomplete Dreaming V2 document history');
END;
