-- Keep settlement receipts independently of the journal. Both records have
-- the run as their parent so permanent source/profile purge can cascade.
CREATE TABLE dreaming_hypothesis_checkpoints (
    run_id TEXT PRIMARY KEY NOT NULL REFERENCES dreaming_runs(id) ON DELETE CASCADE,
    payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64 AND payload_sha256 NOT GLOB '*[^a-f0-9]*')
);

-- Existing 045 installations can have intact, previously settled runs.
INSERT INTO dreaming_hypothesis_checkpoints (run_id, payload_sha256)
SELECT run_id, payload_sha256 FROM dreaming_hypothesis_settlements;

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
);

CREATE TRIGGER dreaming_v2_check_history_before_insert BEFORE INSERT ON dreaming_runs
WHEN json_extract(NEW.snapshot_json, '$.version') = 2 AND EXISTS (
    SELECT 1 FROM dreaming_v2_incomplete_history i
    WHERE i.profile_id = NEW.profile_id AND i.viewer_id = NEW.viewer_id
      AND i.model_route = json_extract(NEW.snapshot_json, '$.modelRoute')
      AND i.language = json_extract(NEW.snapshot_json, '$.language')
)
BEGIN
    SELECT RAISE(ABORT, 'Incomplete Dreaming V2 hypothesis history');
END;

CREATE TRIGGER dreaming_v2_check_history_before_progress BEFORE UPDATE OF progress_json ON dreaming_runs
WHEN json_extract(OLD.snapshot_json, '$.version') = 2 AND EXISTS (
    SELECT 1 FROM dreaming_v2_incomplete_history i
    WHERE i.profile_id = OLD.profile_id AND i.viewer_id = OLD.viewer_id
      AND i.model_route = json_extract(OLD.snapshot_json, '$.modelRoute')
      AND i.language = json_extract(OLD.snapshot_json, '$.language')
)
BEGIN
    SELECT RAISE(ABORT, 'Incomplete Dreaming V2 hypothesis history');
END;

CREATE TRIGGER dreaming_v2_check_history_before_settlement BEFORE INSERT ON dreaming_hypothesis_settlements
WHEN EXISTS (
    SELECT 1 FROM dreaming_runs r JOIN dreaming_v2_incomplete_history i
        ON i.profile_id = r.profile_id AND i.viewer_id = r.viewer_id
        AND i.model_route = json_extract(r.snapshot_json, '$.modelRoute')
        AND i.language = json_extract(r.snapshot_json, '$.language')
    WHERE r.id = NEW.run_id
)
BEGIN
    SELECT RAISE(ABORT, 'Incomplete Dreaming V2 hypothesis history');
END;

CREATE TRIGGER dreaming_v2_record_checkpoint AFTER INSERT ON dreaming_hypothesis_settlements
BEGIN
    INSERT INTO dreaming_hypothesis_checkpoints (run_id, payload_sha256)
    VALUES (NEW.run_id, NEW.payload_sha256);
END;

CREATE TRIGGER dreaming_v2_checkpoint_immutable BEFORE UPDATE ON dreaming_hypothesis_checkpoints
BEGIN
    SELECT RAISE(ABORT, 'Dreaming V2 checkpoint is immutable');
END;

-- SQLite performs cascades after deleting the parent. A detached DELETE is
-- never part of purge, including when a controlled purge context is active.
CREATE TRIGGER dreaming_v2_checkpoint_delete_guard BEFORE DELETE ON dreaming_hypothesis_checkpoints
WHEN EXISTS (SELECT 1 FROM dreaming_runs WHERE id = OLD.run_id)
BEGIN
    SELECT RAISE(ABORT, 'Dreaming V2 checkpoint requires a run purge');
END;

CREATE TRIGGER dreaming_v2_settlement_delete_guard BEFORE DELETE ON dreaming_hypothesis_settlements
WHEN EXISTS (SELECT 1 FROM dreaming_runs WHERE id = OLD.run_id)
BEGIN
    SELECT RAISE(ABORT, 'Dreaming V2 settlement requires a run purge');
END;

CREATE TRIGGER dreaming_v2_run_delete_guard BEFORE DELETE ON dreaming_runs
WHEN json_extract(OLD.snapshot_json, '$.version') = 2
  AND NOT EXISTS (SELECT 1 FROM controlled_purge_context WHERE id = 1)
  AND EXISTS (SELECT 1 FROM profiles WHERE id = OLD.profile_id)
  AND EXISTS (SELECT 1 FROM ai_identities WHERE id = OLD.viewer_id)
BEGIN
    SELECT RAISE(ABORT, 'Dreaming V2 run deletion requires controlled purge');
END;
