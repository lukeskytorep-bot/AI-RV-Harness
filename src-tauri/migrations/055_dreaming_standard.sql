-- Executed in the migration transaction. Refuse ambiguous ownership before purging.
CREATE TEMP TABLE dream55_check (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO dream55_check SELECT NOT EXISTS (
    SELECT 1 FROM dreaming_runs r WHERE json_type(snapshot_json,'$.version') IS NOT 'integer'
    OR json_extract(snapshot_json,'$.version') NOT IN (1,2)
    OR (SELECT COUNT(*) FROM json_each(r.snapshot_json) WHERE key='version') <> 1
);
INSERT INTO dream55_check SELECT NOT EXISTS (
    SELECT 1 FROM (
        SELECT run_id FROM dreaming_hypothesis_settlements UNION SELECT run_id FROM dreaming_hypothesis_checkpoints
        UNION SELECT run_id FROM dreaming_v2_document_checkpoints
    ) aux LEFT JOIN dreaming_runs r ON r.id=aux.run_id WHERE json_extract(r.snapshot_json,'$.version') IS NOT 2
);
INSERT INTO controlled_purge_context (id,reason,started_at) VALUES (1,'retire_dreaming_v2',CURRENT_TIMESTAMP);
DELETE FROM dreaming_runs WHERE json_extract(snapshot_json,'$.version') = 2;
DELETE FROM controlled_purge_context WHERE id=1 AND reason='retire_dreaming_v2';
INSERT INTO dream55_check SELECT NOT EXISTS (SELECT 1 FROM dreaming_hypothesis_settlements)
    AND NOT EXISTS (SELECT 1 FROM dreaming_hypothesis_checkpoints)
    AND NOT EXISTS (SELECT 1 FROM dreaming_v2_document_checkpoints)
    AND NOT EXISTS (SELECT 1 FROM dreaming_runs WHERE json_extract(snapshot_json,'$.version') IS NOT 1);
DROP TRIGGER dreaming_forget_deleted_viewer_event;
DROP TRIGGER dreaming_v2_check_history_before_insert;
DROP TRIGGER dreaming_v2_check_history_before_progress;
DROP TRIGGER dreaming_v2_check_history_before_settlement;
DROP TRIGGER dreaming_v2_checkpoint_delete_guard;
DROP TRIGGER dreaming_v2_checkpoint_immutable;
DROP TRIGGER dreaming_v2_document_checkpoint_delete_guard;
DROP TRIGGER dreaming_v2_document_checkpoint_immutable;
DROP TRIGGER dreaming_v2_document_checkpoint_record;
DROP TRIGGER dreaming_v2_document_guard;
DROP TRIGGER dreaming_v2_document_history_before_settlement;
DROP TRIGGER dreaming_v2_document_reservation;
DROP TRIGGER dreaming_v2_evidence_guard_insert;
DROP TRIGGER dreaming_v2_evidence_guard_reserve;
DROP TRIGGER dreaming_v2_evidence_guard_settle;
DROP TRIGGER dreaming_v2_insert_guard;
DROP TRIGGER dreaming_v2_no_legacy_settlement;
DROP TRIGGER dreaming_v2_progress_guard;
DROP TRIGGER dreaming_v2_record_checkpoint;
DROP TRIGGER dreaming_v2_run_delete_guard;
DROP TRIGGER dreaming_v2_settlement_delete_guard;
DROP TRIGGER dreaming_v2_settlement_guard;
DROP TRIGGER dreaming_v2_settlement_immutable;
DROP VIEW dreaming_hypothesis_history;
DROP VIEW dreaming_v2_document_ready;
DROP VIEW dreaming_v2_document_state;
DROP VIEW dreaming_v2_incomplete_documents;
DROP VIEW dreaming_v2_incomplete_history;
DROP VIEW dreaming_v2_stale_evidence;
DROP TABLE dreaming_hypothesis_checkpoints;
DROP TABLE dreaming_hypothesis_settlements;
DROP TABLE dreaming_v2_document_checkpoints;

CREATE TRIGGER dreaming_forget_deleted_viewer_event BEFORE DELETE ON session_events
WHEN OLD.event_type = 'POST_REVEAL_ASSISTANT'
BEGIN
    DELETE FROM dreaming_runs
    WHERE EXISTS (
        SELECT 1 FROM json_each(dreaming_runs.snapshot_json, '$.sources') source
        WHERE json_extract(source.value, '$.eventId') = OLD.id
    );
END;

CREATE TRIGGER dreaming_standard_insert BEFORE INSERT ON dreaming_runs
BEGIN
    SELECT CASE WHEN json_type(NEW.snapshot_json, '$.version') IS NOT 'integer'
      OR json_extract(NEW.snapshot_json, '$.version') IS NOT 1
      OR json_type(NEW.progress_json, '$.attempts') IS NOT 'array'
      OR json_array_length(NEW.progress_json, '$.attempts') != 0
    THEN RAISE(ABORT, 'Invalid Dreaming run format') END;
END;

CREATE TRIGGER dreaming_standard_progress BEFORE UPDATE OF progress_json ON dreaming_runs
BEGIN
    SELECT CASE WHEN (
        json_extract(OLD.snapshot_json, '$.version') IS NOT 1
        OR json_array_length(NEW.progress_json, '$.attempts') > 12
        OR (json_array_length(NEW.progress_json, '$.attempts') > json_array_length(OLD.progress_json, '$.attempts')
            AND COALESCE(json_extract(NEW.progress_json, '$.attempts[#-1].operation'), '') NOT IN ('review', 'field_guide', 'viewer_notes'))
    ) THEN RAISE(ABORT, 'Unsupported Dreaming V1 reservation') END;
END;
INSERT INTO dream55_check SELECT NOT EXISTS (SELECT 1 FROM pragma_foreign_key_check);
DROP TABLE dream55_check;
