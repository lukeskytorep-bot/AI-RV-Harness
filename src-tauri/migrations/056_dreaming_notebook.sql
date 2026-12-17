CREATE TABLE dreaming_notebooks (
    viewer_id TEXT PRIMARY KEY NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    document TEXT NOT NULL CHECK(json_valid(document)
        AND json_type(document,'$.content') IS 'text'
        AND json_type(document,'$.revision') IS 'integer'
        AND json_extract(document,'$.capacity') IN (512,1024))
);

DROP TRIGGER dreaming_standard_progress;
CREATE TRIGGER dreaming_standard_progress BEFORE UPDATE OF progress_json ON dreaming_runs
BEGIN
    SELECT CASE WHEN json_extract(OLD.snapshot_json, '$.version') IS NOT 1
        OR json_array_length(NEW.progress_json, '$.attempts') >
            CASE WHEN json_type(OLD.snapshot_json,'$.preparation.notebook') IS 'object' THEN 13 ELSE 12 END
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

CREATE TRIGGER dreaming_save_notebook AFTER UPDATE OF progress_json ON dreaming_runs
WHEN json_type(OLD.progress_json,'$.notebookResult') IS NULL
    AND json_extract(NEW.progress_json,'$.notebookResult.status') = 'saved'
BEGIN
    SELECT CASE WHEN COALESCE((SELECT json_extract(document,'$.revision') FROM dreaming_notebooks
        WHERE viewer_id = NEW.viewer_id),0) IS NOT json_extract(OLD.snapshot_json,'$.preparation.notebook.revision')
        OR json_extract(NEW.progress_json,'$.notebookResult.document.revision') IS NOT
           json_extract(OLD.snapshot_json,'$.preparation.notebook.revision') + 1
        OR json_extract(NEW.progress_json,'$.notebookResult.document.capacity') IS NOT
           json_extract(OLD.snapshot_json,'$.preparation.notebook.capacity')
    THEN RAISE(ABORT, 'Dreaming notebook changed') END;
    INSERT INTO dreaming_notebooks(viewer_id,profile_id,document)
    VALUES(NEW.viewer_id,NEW.profile_id,json_extract(NEW.progress_json,'$.notebookResult.document'))
    ON CONFLICT(viewer_id) DO UPDATE SET document = excluded.document;
END;
