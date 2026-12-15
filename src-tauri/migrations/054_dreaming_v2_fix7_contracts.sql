-- Admit FIX7 alongside legacy contracts. Rebuild guards and views only.

DROP TRIGGER dreaming_v2_insert_guard;
DROP TRIGGER dreaming_v2_document_reservation;
DROP TRIGGER dreaming_v2_document_history_before_settlement;
DROP VIEW dreaming_v2_incomplete_history;
DROP VIEW dreaming_v2_incomplete_documents;
DROP VIEW dreaming_v2_document_ready;
DROP VIEW dreaming_v2_document_state;

CREATE TRIGGER dreaming_v2_insert_guard BEFORE INSERT ON dreaming_runs
BEGIN
    SELECT CASE WHEN json_type(NEW.snapshot_json, '$.version') IS NOT 'integer'
      OR json_extract(NEW.snapshot_json, '$.version') NOT IN (1, 2)
      OR json_type(NEW.progress_json, '$.attempts') IS NOT 'array'
      OR json_array_length(NEW.progress_json, '$.attempts') != 0
    THEN RAISE(ABORT, 'Invalid Dreaming run format') END;

    SELECT CASE WHEN json_extract(NEW.snapshot_json, '$.version') = 2 AND (
        json_extract(NEW.snapshot_json, '$.preparation.version') IS NOT 2
        OR EXISTS (
            SELECT 1 FROM json_tree(NEW.snapshot_json) field
            WHERE field.key IS NOT NULL GROUP BY field.parent, field.key HAVING COUNT(*) > 1
        )
        OR json_extract(NEW.snapshot_json, '$.preparation.resources.reviewProtocol') IS NOT 1
        OR NOT (
          (json_extract(NEW.snapshot_json, '$.preparation.reflectionProtocol') IS 2
           AND json_extract(NEW.snapshot_json, '$.preparation.reconsiderationProtocol') IS 2)
          OR
          (json_extract(NEW.snapshot_json, '$.preparation.reflectionProtocol') IS 3
           AND json_extract(NEW.snapshot_json, '$.preparation.reconsiderationProtocol') IS 3
           AND json_extract(NEW.snapshot_json, '$.preparation.resources.consolidationProtocol') IS 2
           AND json_extract(NEW.snapshot_json, '$.preparation.resources.promptContractVersion') IS 3
           AND json_extract(NEW.snapshot_json, '$.preparation.resources.validatorVersion') IS 2
           AND json_extract(NEW.snapshot_json, '$.preparation.resources.decisionPlanVersion') IS 2
           AND json_extract(NEW.snapshot_json, '$.preparation.resources.fragmentMapVersion') IS 1
           AND json_extract(NEW.snapshot_json, '$.preparation.resources.exportFormatVersion') IS 3
           AND json_type(NEW.snapshot_json, '$.preparation.resources.fragmentMaps.field_guide') IS 'array'
           AND json_type(NEW.snapshot_json, '$.preparation.resources.fragmentMaps.viewer_notes') IS 'array')
          OR
          (json_extract(NEW.snapshot_json, '$.preparation.reflectionProtocol') IS 3
           AND json_extract(NEW.snapshot_json, '$.preparation.reconsiderationProtocol') IS 3
           AND json_extract(NEW.snapshot_json, '$.preparation.resources.consolidationProtocol') IS 3
           AND json_extract(NEW.snapshot_json, '$.preparation.resources.promptContractVersion') IS 4
           AND json_extract(NEW.snapshot_json, '$.preparation.resources.validatorVersion') IS 3
           AND json_extract(NEW.snapshot_json, '$.preparation.resources.decisionPlanVersion') IS 2
           AND json_extract(NEW.snapshot_json, '$.preparation.resources.fragmentMapVersion') IS 2
           AND json_extract(NEW.snapshot_json, '$.preparation.resources.exportFormatVersion') IS 4
           AND json_type(NEW.snapshot_json, '$.preparation.resources.fragmentMaps.field_guide') IS 'array'
           AND json_type(NEW.snapshot_json, '$.preparation.resources.fragmentMaps.viewer_notes') IS 'array')
        )
        OR json_extract(NEW.snapshot_json, '$.preparation.resources.maxDispatches') IS NOT 16
        OR json_extract(NEW.snapshot_json, '$.preparation.resources.slotsPerOperation') IS NOT 2
        OR json_type(NEW.snapshot_json, '$.hypotheses.active') IS NOT 'array'
        OR json_type(NEW.snapshot_json, '$.hypotheses.terminal') IS NOT 'array'
        OR json_array_length(NEW.snapshot_json, '$.hypotheses.active') > 32
        OR json_array_length(NEW.snapshot_json, '$.hypotheses.terminal') > 16
        OR json_type(NEW.snapshot_json, '$.language') IS NOT 'text'
        OR json_extract(NEW.snapshot_json, '$.language') NOT IN ('pl', 'en')
        OR json_extract(NEW.progress_json, '$.phase') IS NOT 'paused'
        OR json_type(NEW.progress_json, '$.owner') IS NOT 'null'
        OR json_extract(NEW.progress_json, '$.ownerEpoch') IS NOT 0
        OR json_extract(NEW.progress_json, '$.expiresAt') IS NOT 0
        OR json_extract(NEW.snapshot_json, '$.hypotheses.revision') IS NOT COALESCE((
            SELECT h.result_revision FROM dreaming_hypothesis_history h
            WHERE h.profile_id = NEW.profile_id AND h.viewer_id = NEW.viewer_id
              AND h.model_route = json_extract(NEW.snapshot_json, '$.modelRoute')
              AND h.language = json_extract(NEW.snapshot_json, '$.language')
            ORDER BY h.sequence DESC LIMIT 1
        ), 0)
        OR json_extract(NEW.snapshot_json, '$.hypotheses.sha256') IS NOT COALESCE((
            SELECT h.result_sha256 FROM dreaming_hypothesis_history h
            WHERE h.profile_id = NEW.profile_id AND h.viewer_id = NEW.viewer_id
              AND h.model_route = json_extract(NEW.snapshot_json, '$.modelRoute')
              AND h.language = json_extract(NEW.snapshot_json, '$.language')
            ORDER BY h.sequence DESC LIMIT 1
        ), '5667db9b1a2fcdffe269254c9c340590523b8998c19a4c4775c09d904a4d2e52')
    ) THEN RAISE(ABORT, 'Invalid or stale Dreaming V2 snapshot') END;
END;

CREATE VIEW dreaming_v2_document_state AS
SELECT b.*,
    CASE WHEN d.run_id IS NULL THEN json_extract(b.snapshot_json, '$.fieldGuideVersionId') ELSE d.version_id END AS expected_guide_id,
    COALESCE(json_extract(d.plan_json, '$.result.documentSha256'), json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.sha256')) AS expected_guide_hash,
    json_extract(b.snapshot_json, '$.viewerNotesVersionId') AS expected_notes_id,
    json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.sha256') AS expected_notes_hash,
    d.status AS guide_status,
    d.plan_json AS guide_plan
FROM dreaming_memory_bases b
JOIN dreaming_hypothesis_settlements analysis ON analysis.run_id = b.run_id
LEFT JOIN dreaming_memory_settlements d ON d.run_id = b.run_id AND d.stage = 'field_guide'
WHERE json_extract(b.snapshot_json, '$.preparation.resources.consolidationProtocol') IN (1, 2, 3);

CREATE VIEW dreaming_v2_document_ready AS
SELECT b.run_id
FROM dreaming_v2_document_state b
LEFT JOIN field_guide_versions guide ON guide.id = b.guide_id
LEFT JOIN ai_note_versions notes ON notes.id = b.notes_id
WHERE b.guide_id IS b.expected_guide_id
  AND (b.guide_id IS NULL OR (guide.content_sha256 IS b.expected_guide_hash AND guide.content IS
    CASE WHEN b.guide_status = 'updated' THEN json_extract(b.guide_plan, '$.content') ELSE json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.content') END))
  AND b.notes_id IS b.expected_notes_id
  AND (b.notes_id IS NULL OR (notes.content_sha256 IS b.expected_notes_hash AND notes.content IS json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.content')))
  AND b.guide_capacity IS json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.capacityTokens')
  AND b.notes_capacity IS json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.capacityTokens')
  AND b.run_id IS (
    SELECT h.run_id FROM dreaming_hypothesis_history h
    WHERE h.profile_id = b.profile_id AND h.viewer_id = b.viewer_id
      AND h.model_route = json_extract(b.snapshot_json, '$.modelRoute')
      AND h.language = json_extract(b.snapshot_json, '$.language')
    ORDER BY h.sequence DESC LIMIT 1
  );

CREATE TRIGGER dreaming_v2_document_reservation BEFORE UPDATE OF progress_json ON dreaming_runs
WHEN json_extract(OLD.snapshot_json, '$.preparation.resources.consolidationProtocol') IN (1, 2, 3)
  AND json_array_length(NEW.progress_json, '$.attempts') > json_array_length(OLD.progress_json, '$.attempts')
  AND EXISTS (SELECT 1 FROM dreaming_hypothesis_settlements WHERE run_id = OLD.id)
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM dreaming_v2_document_state b
    JOIN dreaming_v2_document_ready ready ON ready.run_id = b.run_id
    WHERE b.run_id = OLD.id
      AND NOT EXISTS (SELECT 1 FROM dreaming_memory_settlements d WHERE d.run_id = b.run_id
        AND d.stage = json_extract(NEW.progress_json, '$.attempts[#-1].operation'))
      AND (
        (json_extract(NEW.progress_json, '$.attempts[#-1].operation') = 'field_guide' AND b.guide_status IS NULL)
        OR (json_extract(NEW.progress_json, '$.attempts[#-1].operation') = 'viewer_notes'
          AND b.guide_status IN ('updated', 'no_change', 'preserved')
          AND json_type(NEW.progress_json, '$.attempts[#-1].guideDependency') = 'object'
          AND json_extract(NEW.progress_json, '$.attempts[#-1].guideDependency.versionId') IS b.expected_guide_id
          AND json_extract(NEW.progress_json, '$.attempts[#-1].guideDependency.sha256') IS b.expected_guide_hash)
      )
  ) THEN RAISE(ABORT, 'Dreaming V2 document reservation changed') END;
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
    WHERE json_extract(r.snapshot_json, '$.preparation.resources.consolidationProtocol') IN (1, 2, 3)
      AND NOT EXISTS (
        SELECT 1 FROM settlements s WHERE s.run_id = r.id AND s.stage = v.stage
          AND s.status = 'updated' AND s.version_id = v.id
      )
)
SELECT r.id AS run_id, r.profile_id, r.viewer_id,
       json_extract(r.snapshot_json, '$.modelRoute') AS model_route,
       json_extract(r.snapshot_json, '$.language') AS language
FROM broken JOIN dreaming_runs r ON r.id = broken.run_id;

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
