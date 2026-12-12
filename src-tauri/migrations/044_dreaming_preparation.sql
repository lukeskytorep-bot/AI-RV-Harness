CREATE TRIGGER dreaming_preparation_check_memory BEFORE INSERT ON dreaming_runs
WHEN json_type(NEW.snapshot_json, '$.preparation') = 'object'
BEGIN
    SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM ai_identities a
        LEFT JOIN field_guide_settings fg ON fg.ai_identity_id = a.id
        LEFT JOIN ai_note_settings notes ON notes.ai_identity_id = a.id
        LEFT JOIN field_guide_versions guide_version ON guide_version.id = json_extract(NEW.snapshot_json, '$.fieldGuideVersionId')
        LEFT JOIN ai_note_versions notes_version ON notes_version.id = notes.active_version_id
        WHERE a.id = NEW.viewer_id
          AND fg.active_version_id IS json_extract(NEW.snapshot_json, '$.fieldGuideVersionId')
          AND fg.active_version_id IS json_extract(NEW.snapshot_json, '$.preparation.memory.fieldGuide.versionId')
          AND COALESCE(fg.capacity_tokens, 2048)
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
