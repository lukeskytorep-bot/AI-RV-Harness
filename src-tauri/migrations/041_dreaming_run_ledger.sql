CREATE TABLE dreaming_runs (
    id TEXT PRIMARY KEY NOT NULL,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    viewer_id TEXT NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK (revision >= 0),
    snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
    snapshot_sha256 TEXT NOT NULL CHECK (length(snapshot_sha256) = 64),
    created_at TEXT NOT NULL,
    progress_json TEXT NOT NULL CHECK (json_valid(progress_json))
);

CREATE INDEX dreaming_runs_by_owner ON dreaming_runs(profile_id, viewer_id);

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
                  AND s.research_project_id IS NULL AND s.state = 'Completed' AND s.completed_at IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM session_events stop WHERE stop.session_id = s.id AND stop.event_type = 'RV_USER_FINISHED')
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

CREATE TRIGGER dreaming_run_keep_snapshot BEFORE UPDATE ON dreaming_runs
WHEN NEW.id IS NOT OLD.id OR NEW.profile_id IS NOT OLD.profile_id OR NEW.viewer_id IS NOT OLD.viewer_id
  OR NEW.snapshot_json IS NOT OLD.snapshot_json OR NEW.snapshot_sha256 IS NOT OLD.snapshot_sha256
  OR NEW.created_at IS NOT OLD.created_at OR NEW.revision != OLD.revision + 1
BEGIN
    SELECT RAISE(ABORT, 'Dreaming snapshot is immutable');
END;

-- The frozen text must not survive permanent deletion of its source.
CREATE TRIGGER dreaming_forget_deleted_viewer_event BEFORE DELETE ON session_events
WHEN OLD.event_type = 'POST_REVEAL_ASSISTANT'
BEGIN
    DELETE FROM dreaming_runs
    WHERE EXISTS (
        SELECT 1 FROM json_each(dreaming_runs.snapshot_json, '$.sources') source
        WHERE json_extract(source.value, '$.eventId') = OLD.id
    );
END;
