-- A saved Viewer review remains evidence after the user closes an RV session.
DROP TRIGGER dreaming_run_validate_sources;
CREATE TRIGGER dreaming_run_validate_sources BEFORE INSERT ON dreaming_runs
BEGIN
    SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM profiles p JOIN ai_identities a ON a.profile_id = p.id
        WHERE p.id = NEW.profile_id AND p.archived_at IS NULL
          AND a.id = NEW.viewer_id AND a.role = 'viewer'
          AND a.model_route = json_extract(NEW.snapshot_json, '$.modelRoute')
    ) THEN RAISE(ABORT, 'Dreaming Viewer scope mismatch') END;
    SELECT CASE WHEN json_array_length(NEW.snapshot_json, '$.sources') IS NULL
        OR json_array_length(NEW.snapshot_json, '$.sources') = 0
        OR EXISTS (
            SELECT 1 FROM json_each(NEW.snapshot_json, '$.sources') source
            WHERE NOT EXISTS (
                SELECT 1 FROM rv_sessions s
                JOIN session_events e ON e.session_id = s.id
                JOIN reveals r ON r.session_id = s.id
                JOIN session_snapshots f ON f.session_id = s.id
                WHERE s.id = json_extract(source.value, '$.sessionId')
                  AND s.profile_id = NEW.profile_id AND s.archived_at IS NULL
                  AND s.research_project_id IS NULL AND (s.state = 'Revealed' OR (s.state = 'Completed' AND s.completed_at IS NOT NULL))
                  AND json_extract(f.snapshot_json, '$.telepathic') IS NULL
                  AND json_extract(f.snapshot_json, '$.researchProjectId') IS NULL
                  AND json_extract(f.snapshot_json, '$.profileId') = s.profile_id
                  AND json_extract(f.snapshot_json, '$.workspaceId') = s.workspace_id
                  AND json_extract(f.snapshot_json, '$.sessionId') = s.id
                  AND json_extract(f.snapshot_json, '$.modelRoute') = json_extract(NEW.snapshot_json, '$.modelRoute')
                  AND json_extract(f.snapshot_json, '$.sessionLanguage') = json_extract(NEW.snapshot_json, '$.language')
                  AND COALESCE(json_extract(f.snapshot_json, '$.rvSystemPrompt.fieldGuide.aiIdentityId'), json_extract(f.snapshot_json, '$.viewerNotes.aiIdentityId')) = NEW.viewer_id
                  AND COALESCE(json_extract(f.snapshot_json, '$.viewerNotes.aiIdentityId'), NEW.viewer_id) = NEW.viewer_id
                  AND e.id = json_extract(source.value, '$.eventId')
                  AND e.event_type = 'POST_REVEAL_ASSISTANT' AND e.role = 'assistant'
                  AND e.content = json_extract(source.value, '$.text')
            )
        ) THEN RAISE(ABORT, 'Dreaming source mismatch') END;
END;
