CREATE TABLE dreaming_common_guides (
    viewer_id TEXT PRIMARY KEY NOT NULL REFERENCES ai_identities(id) ON DELETE CASCADE,
    language TEXT NOT NULL CHECK (language IN ('pl', 'en'))
);

CREATE TRIGGER dreaming_preparation_check_memory BEFORE INSERT ON dreaming_runs
WHEN json_type(NEW.snapshot_json, '$.preparation') = 'object'
BEGIN
    SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM ai_identities a
        LEFT JOIN dreaming_common_guides choice ON choice.viewer_id = a.id
        LEFT JOIN field_guide_settings pl ON pl.ai_identity_id = a.id AND pl.language = 'pl'
        LEFT JOIN field_guide_settings en ON en.ai_identity_id = a.id AND en.language = 'en'
        LEFT JOIN ai_note_settings notes ON notes.ai_identity_id = a.id
        LEFT JOIN field_guide_versions guide_version ON guide_version.id = json_extract(NEW.snapshot_json, '$.fieldGuideVersionId')
        LEFT JOIN ai_note_versions notes_version ON notes_version.id = notes.active_version_id
        WHERE a.id = NEW.viewer_id
          AND json_extract(NEW.snapshot_json, '$.fieldGuideLanguage') IN ('pl', 'en')
          AND (choice.language IS NULL OR choice.language = json_extract(NEW.snapshot_json, '$.fieldGuideLanguage'))
          AND pl.active_version_id IS json_extract(NEW.snapshot_json, '$.preparation.memory.guideBases.pl')
          AND en.active_version_id IS json_extract(NEW.snapshot_json, '$.preparation.memory.guideBases.en')
          AND COALESCE(CASE json_extract(NEW.snapshot_json, '$.fieldGuideLanguage')
              WHEN 'pl' THEN pl.capacity_tokens ELSE en.capacity_tokens END, 2048)
              = json_extract(NEW.snapshot_json, '$.preparation.memory.fieldGuide.capacityTokens')
          AND notes.active_version_id IS json_extract(NEW.snapshot_json, '$.viewerNotesVersionId')
          AND COALESCE(notes.capacity_tokens, 1024) = json_extract(NEW.snapshot_json, '$.preparation.memory.viewerNotes.capacityTokens')
          AND (guide_version.id IS NULL OR (
              guide_version.content = json_extract(NEW.snapshot_json, '$.preparation.memory.fieldGuide.content')
              AND guide_version.content_sha256 = json_extract(NEW.snapshot_json, '$.preparation.memory.fieldGuide.sha256')))
          AND (notes_version.id IS NULL OR (
              notes_version.content = json_extract(NEW.snapshot_json, '$.preparation.memory.viewerNotes.content')
              AND notes_version.content_sha256 = json_extract(NEW.snapshot_json, '$.preparation.memory.viewerNotes.sha256')))
          AND a.route_status = 'available'
          AND a.provider = json_extract(NEW.snapshot_json, '$.preparation.route.provider')
          AND a.normalized_base_url = COALESCE(json_extract(NEW.snapshot_json, '$.preparation.route.normalizedBaseUrl'), '')
          AND a.provider_config_id = json_extract(NEW.snapshot_json, '$.preparation.route.providerConfigId')
          AND a.credential_fingerprint = json_extract(NEW.snapshot_json, '$.preparation.route.credentialFingerprint')
          AND a.model_id = json_extract(NEW.snapshot_json, '$.preparation.route.modelId')
    ) THEN RAISE(ABORT, 'Dreaming memory or Viewer binding changed') END;
END;

CREATE TRIGGER dreaming_preparation_bind_guide AFTER INSERT ON dreaming_runs
WHEN json_type(NEW.snapshot_json, '$.preparation') = 'object'
BEGIN
    INSERT INTO dreaming_common_guides (viewer_id, language)
    VALUES (NEW.viewer_id, json_extract(NEW.snapshot_json, '$.fieldGuideLanguage'))
    ON CONFLICT(viewer_id) DO NOTHING;
END;
