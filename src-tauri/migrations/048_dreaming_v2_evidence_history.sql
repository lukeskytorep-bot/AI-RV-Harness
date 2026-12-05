-- Within an immutable, scoped settlement stream, count plus the identity and
-- digest of the latest row changes on append (including NO_CHANGE) or purge.
CREATE VIEW dreaming_v2_stale_evidence AS
SELECT r.id AS run_id
FROM dreaming_runs r
WHERE json_type(r.snapshot_json, '$.hypothesisEvidence') IS NOT NULL
  AND (
    json_extract(r.snapshot_json, '$.hypothesisEvidence.version') IS NOT 1
    OR json_type(r.snapshot_json, '$.hypothesisEvidence.history.count') IS NOT 'integer'
    OR json_type(r.snapshot_json, '$.hypothesisEvidence.entries') IS NOT 'array'
    OR json_array_length(r.snapshot_json, '$.hypothesisEvidence.entries') IS NOT json_array_length(r.snapshot_json, '$.hypotheses.active')
    OR json_extract(r.snapshot_json, '$.hypothesisEvidence.history.count') IS NOT (
      SELECT COUNT(*) FROM dreaming_hypothesis_history h
      WHERE h.profile_id = r.profile_id AND h.viewer_id = r.viewer_id
        AND h.model_route = json_extract(r.snapshot_json, '$.modelRoute')
        AND h.language = json_extract(r.snapshot_json, '$.language')
    )
    OR json_array(json_extract(r.snapshot_json, '$.hypothesisEvidence.history.lastRunId'),
                  json_extract(r.snapshot_json, '$.hypothesisEvidence.history.lastSha256')) IS NOT COALESCE((
      SELECT json_array(h.run_id, h.payload_sha256) FROM dreaming_hypothesis_history h
      WHERE h.profile_id = r.profile_id AND h.viewer_id = r.viewer_id
        AND h.model_route = json_extract(r.snapshot_json, '$.modelRoute')
        AND h.language = json_extract(r.snapshot_json, '$.language')
      ORDER BY h.sequence DESC LIMIT 1
    ), json_array(NULL, NULL))
  );

CREATE TRIGGER dreaming_v2_evidence_guard_insert AFTER INSERT ON dreaming_runs
WHEN EXISTS (SELECT 1 FROM dreaming_v2_stale_evidence WHERE run_id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'Dreaming evidence history changed');
END;

CREATE TRIGGER dreaming_v2_evidence_guard_reserve BEFORE UPDATE OF progress_json ON dreaming_runs
WHEN (
    json_extract(NEW.progress_json, '$.ownerEpoch') IS NOT json_extract(OLD.progress_json, '$.ownerEpoch')
    OR json_array_length(NEW.progress_json, '$.attempts') > json_array_length(OLD.progress_json, '$.attempts')
  ) AND EXISTS (SELECT 1 FROM dreaming_v2_stale_evidence WHERE run_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'Dreaming evidence history changed');
END;

CREATE TRIGGER dreaming_v2_evidence_guard_settle BEFORE INSERT ON dreaming_hypothesis_settlements
WHEN EXISTS (SELECT 1 FROM dreaming_v2_stale_evidence WHERE run_id = NEW.run_id)
BEGIN
  SELECT RAISE(ABORT, 'Dreaming evidence history changed');
END;
