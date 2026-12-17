-- Retain historical dispatch ceilings. The optional third slot belongs to one document.
DROP TRIGGER dreaming_standard_progress;
CREATE TRIGGER dreaming_standard_progress BEFORE UPDATE OF progress_json ON dreaming_runs
BEGIN
    SELECT CASE WHEN json_extract(OLD.snapshot_json, '$.version') IS NOT 1
        OR json_array_length(NEW.progress_json, '$.attempts') >
            CASE WHEN json_type(OLD.snapshot_json,'$.preparation.resources.finalCompression') = 'true'
                AND json_type(OLD.snapshot_json,'$.preparation.notebook') = 'object' THEN 15
              WHEN json_type(OLD.snapshot_json,'$.preparation.notebook') IS 'object' THEN 13 ELSE 12 END
        OR (json_array_length(NEW.progress_json, '$.attempts') > json_array_length(OLD.progress_json, '$.attempts')
            AND COALESCE(json_extract(NEW.progress_json, '$.attempts[#-1].operation'), '') NOT IN ('review', 'field_guide', 'viewer_notes')
            AND NOT (json_type(OLD.snapshot_json,'$.preparation.notebook') IS 'object'
                AND json_extract(NEW.progress_json,'$.attempts[#-1].operation') IS 'hypotheses_repair'
                AND json_extract(NEW.progress_json,'$.attempts[#-1].turn') IS 0
                AND json_extract(NEW.progress_json,'$.attempts[#-1].slot') IS 0
                AND NOT EXISTS (SELECT 1 FROM json_each(OLD.progress_json,'$.attempts')
                    WHERE json_extract(value,'$.operation') = 'hypotheses_repair')))
        OR (json_type(OLD.progress_json,'$.notebookResult') IS NOT NULL AND
            json_extract(OLD.progress_json,'$.notebookResult') IS NOT json_extract(NEW.progress_json,'$.notebookResult'))
    THEN RAISE(ABORT, 'Unsupported Dreaming V1 reservation') END;
END;

CREATE TRIGGER dreaming_compression_guard BEFORE UPDATE OF progress_json ON dreaming_runs
WHEN json_array_length(NEW.progress_json,'$.attempts') > json_array_length(OLD.progress_json,'$.attempts')
 AND json_extract(NEW.progress_json,'$.attempts[#-1].slot') >= 2
BEGIN
    SELECT CASE WHEN json_type(OLD.snapshot_json,'$.preparation.resources.finalCompression') IS NOT 'true'
        OR json_type(OLD.snapshot_json,'$.preparation.notebook') IS NOT 'object'
        OR json_extract(NEW.progress_json,'$.attempts[#-1].slot') IS NOT 2
        OR json_extract(NEW.progress_json,'$.attempts[#-1].turn') IS NOT 0
        OR json_extract(NEW.progress_json,'$.attempts[#-1].operation') NOT IN ('field_guide','viewer_notes')
        OR json_extract(OLD.progress_json,'$.attempts[#-1].operation') IS NOT json_extract(NEW.progress_json,'$.attempts[#-1].operation')
        OR json_extract(OLD.progress_json,'$.attempts[#-1].slot') IS NOT 1
        OR json_extract(OLD.progress_json,'$.attempts[#-1].outcome.kind') IS NOT 'response_received'
        OR json_extract(OLD.progress_json,'$.attempts[#-1].outcome.validation.kind') IS NOT 'rejected'
        OR json_extract(OLD.progress_json,'$.attempts[#-1].outcome.validation.reason') IS NOT 'capacity'
        OR EXISTS (SELECT 1 FROM json_each(OLD.progress_json,'$.attempts') prior
            WHERE json_extract(prior.value,'$.operation') = json_extract(NEW.progress_json,'$.attempts[#-1].operation')
              AND json_extract(prior.value,'$.slot') = 2)
    THEN RAISE(ABORT, 'Unauthorized third Dreaming attempt') END;
END;

-- Same settlement checks as 049, with confirmed exhaustion also allowed at slot 2.
DROP TRIGGER dreaming_memory_settlement_guard;
CREATE TRIGGER dreaming_memory_settlement_guard BEFORE INSERT ON dreaming_memory_settlements
WHEN (SELECT json_extract(snapshot_json, '$.version') FROM dreaming_runs WHERE id = NEW.run_id) IS 1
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
                        AND json_extract(attempt.value, '$.slot') IN (1, 2)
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
