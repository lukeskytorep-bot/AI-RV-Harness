CREATE TRIGGER dreaming_run_authorize_progress BEFORE UPDATE OF progress_json ON dreaming_runs
BEGIN
    SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM profiles p JOIN ai_identities a ON a.profile_id = p.id
        WHERE p.id = OLD.profile_id AND p.archived_at IS NULL
          AND a.id = OLD.viewer_id AND a.role = 'viewer'
          AND a.model_route = json_extract(OLD.snapshot_json, '$.modelRoute')
    ) THEN RAISE(ABORT, 'Dreaming Viewer cannot execute this run') END;
END;

CREATE TRIGGER dreaming_run_preserve_attempts BEFORE UPDATE OF progress_json ON dreaming_runs
BEGIN
    SELECT CASE WHEN json_type(NEW.progress_json, '$.attempts') IS NOT 'array'
        OR json_type(OLD.progress_json, '$.attempts') IS NOT 'array'
        OR json_array_length(NEW.progress_json, '$.attempts') NOT BETWEEN
            json_array_length(OLD.progress_json, '$.attempts') AND json_array_length(OLD.progress_json, '$.attempts') + 1
        OR (json_array_length(NEW.progress_json, '$.attempts') > json_array_length(OLD.progress_json, '$.attempts')
            AND (
                json_type(NEW.progress_json, '$.attempts[#-1].outcome') IS NOT 'null'
                OR json_type(NEW.progress_json, '$.attempts[#-1].contractSha256') IS NOT 'text'
                OR length(json_extract(NEW.progress_json, '$.attempts[#-1].contractSha256')) != 64
                OR json_extract(NEW.progress_json, '$.attempts[#-1].contractSha256') GLOB '*[^0-9a-f]*'
            ))
    THEN RAISE(ABORT, 'Dreaming reservations are append-only') END;

    SELECT CASE WHEN EXISTS (
        SELECT 1
        FROM json_each(OLD.progress_json, '$.attempts') previous
        JOIN json_each(NEW.progress_json, '$.attempts') next ON next.key = previous.key
        WHERE json_remove(previous.value, '$.outcome') IS NOT json_remove(next.value, '$.outcome')
           OR (json_extract(previous.value, '$.outcome') IS NOT json_extract(next.value, '$.outcome')
               AND NOT (
                   json_type(previous.value, '$.outcome') IS 'null'
                       AND COALESCE(json_extract(next.value, '$.outcome.kind'), '') IN ('failed', 'dispatch_unknown', 'response_received', 'resolved_unknown')
                   OR json_extract(previous.value, '$.outcome.kind') IS 'dispatch_unknown'
                       AND json_extract(next.value, '$.outcome.kind') IS 'resolved_unknown'
                   OR json_extract(previous.value, '$.outcome.kind') IS 'response_received'
                       AND json_type(previous.value, '$.outcome.validation') IS NULL
                       AND json_type(next.value, '$.outcome.validation') IS 'object'
                       AND json_remove(next.value, '$.outcome.validation') IS json(previous.value)
               ))
    ) THEN RAISE(ABORT, 'Dreaming attempt outcome cannot be replaced') END;
END;
