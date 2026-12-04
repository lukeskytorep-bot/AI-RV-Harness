CREATE TABLE dreaming_hypothesis_settlements (
    sequence INTEGER PRIMARY KEY,
    run_id TEXT NOT NULL UNIQUE REFERENCES dreaming_runs(id) ON DELETE CASCADE,
    run_revision INTEGER NOT NULL,
    owner TEXT NOT NULL,
    owner_epoch INTEGER NOT NULL,
    payload TEXT NOT NULL CHECK (json_valid(payload) AND length(CAST(payload AS BLOB)) <= 2000000),
    payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64 AND payload_sha256 NOT GLOB '*[^a-f0-9]*'),
    base_revision INTEGER NOT NULL CHECK (base_revision >= 0),
    base_sha256 TEXT NOT NULL CHECK (length(base_sha256) = 64 AND base_sha256 NOT GLOB '*[^a-f0-9]*'),
    result_revision INTEGER NOT NULL,
    result_sha256 TEXT NOT NULL CHECK (length(result_sha256) = 64 AND result_sha256 NOT GLOB '*[^a-f0-9]*'),
    created_at TEXT NOT NULL,
    CHECK (json_type(payload, '$.revisions') IS 'array' AND json_type(payload, '$.evidence') IS 'array'),
    CHECK (result_revision = base_revision + (json_array_length(payload, '$.revisions') > 0)),
    CHECK (result_revision != base_revision OR result_sha256 = base_sha256)
);

CREATE VIEW dreaming_hypothesis_history AS
SELECT s.*, r.profile_id, r.viewer_id,
       json_extract(r.snapshot_json, '$.modelRoute') AS model_route,
       json_extract(r.snapshot_json, '$.language') AS language
FROM dreaming_hypothesis_settlements s JOIN dreaming_runs r ON r.id = s.run_id;

CREATE TRIGGER dreaming_v2_insert_guard BEFORE INSERT ON dreaming_runs
BEGIN
    SELECT CASE WHEN json_type(NEW.snapshot_json, '$.version') IS NOT 'integer'
      OR json_extract(NEW.snapshot_json, '$.version') NOT IN (1, 2)
      OR json_type(NEW.progress_json, '$.attempts') IS NOT 'array'
      OR json_array_length(NEW.progress_json, '$.attempts') != 0
    THEN RAISE(ABORT, 'Invalid Dreaming run format') END;

    SELECT CASE WHEN json_extract(NEW.snapshot_json, '$.version') = 2 AND (
        json_extract(NEW.snapshot_json, '$.preparation.version') IS NOT 2
        OR EXISTS (
            SELECT 1 FROM json_tree(NEW.snapshot_json) field
            WHERE field.key IS NOT NULL GROUP BY field.parent, field.key HAVING COUNT(*) > 1
        )
        OR json_extract(NEW.snapshot_json, '$.preparation.resources.reviewProtocol') IS NOT 1
        OR json_extract(NEW.snapshot_json, '$.preparation.reflectionProtocol') IS NOT 2
        OR json_extract(NEW.snapshot_json, '$.preparation.reconsiderationProtocol') IS NOT 2
        OR json_extract(NEW.snapshot_json, '$.preparation.resources.maxDispatches') IS NOT 16
        OR json_extract(NEW.snapshot_json, '$.preparation.resources.slotsPerOperation') IS NOT 2
        OR json_type(NEW.snapshot_json, '$.hypotheses.active') IS NOT 'array'
        OR json_type(NEW.snapshot_json, '$.hypotheses.terminal') IS NOT 'array'
        OR json_array_length(NEW.snapshot_json, '$.hypotheses.active') > 32
        OR json_array_length(NEW.snapshot_json, '$.hypotheses.terminal') > 16
        OR json_type(NEW.snapshot_json, '$.language') IS NOT 'text'
        OR json_extract(NEW.snapshot_json, '$.language') NOT IN ('pl', 'en')
        OR json_extract(NEW.progress_json, '$.phase') IS NOT 'paused'
        OR json_type(NEW.progress_json, '$.owner') IS NOT 'null'
        OR json_extract(NEW.progress_json, '$.ownerEpoch') IS NOT 0
        OR json_extract(NEW.progress_json, '$.expiresAt') IS NOT 0
        OR json_extract(NEW.snapshot_json, '$.hypotheses.revision') IS NOT COALESCE((
            SELECT h.result_revision FROM dreaming_hypothesis_history h
            WHERE h.profile_id = NEW.profile_id AND h.viewer_id = NEW.viewer_id
              AND h.model_route = json_extract(NEW.snapshot_json, '$.modelRoute')
              AND h.language = json_extract(NEW.snapshot_json, '$.language')
            ORDER BY h.sequence DESC LIMIT 1
        ), 0)
        OR json_extract(NEW.snapshot_json, '$.hypotheses.sha256') IS NOT COALESCE((
            SELECT h.result_sha256 FROM dreaming_hypothesis_history h
            WHERE h.profile_id = NEW.profile_id AND h.viewer_id = NEW.viewer_id
              AND h.model_route = json_extract(NEW.snapshot_json, '$.modelRoute')
              AND h.language = json_extract(NEW.snapshot_json, '$.language')
            ORDER BY h.sequence DESC LIMIT 1
        ), '5667db9b1a2fcdffe269254c9c340590523b8998c19a4c4775c09d904a4d2e52')
    ) THEN RAISE(ABORT, 'Invalid or stale Dreaming V2 snapshot') END;
END;

CREATE TRIGGER dreaming_v2_progress_guard BEFORE UPDATE OF progress_json ON dreaming_runs
BEGIN
    SELECT CASE WHEN json_extract(OLD.snapshot_json, '$.version') IS NOT 2 AND (
        json_extract(OLD.snapshot_json, '$.version') IS NOT 1
        OR json_array_length(NEW.progress_json, '$.attempts') > 12
        OR (json_array_length(NEW.progress_json, '$.attempts') > json_array_length(OLD.progress_json, '$.attempts')
            AND COALESCE(json_extract(NEW.progress_json, '$.attempts[#-1].operation'), '') NOT IN ('review', 'field_guide', 'viewer_notes'))
    ) THEN RAISE(ABORT, 'Unsupported Dreaming V1 reservation') END;

    SELECT CASE WHEN json_extract(OLD.snapshot_json, '$.version') IS 2 AND (
        json_array_length(NEW.progress_json, '$.attempts') > 16
        OR NOT EXISTS (
            SELECT 1 FROM ai_identities a
            WHERE a.id = OLD.viewer_id AND a.profile_id = OLD.profile_id AND a.route_status = 'available'
              AND a.provider_config_id = json_extract(OLD.snapshot_json, '$.preparation.route.providerConfigId')
              AND a.provider = json_extract(OLD.snapshot_json, '$.preparation.route.provider')
              AND a.credential_fingerprint = json_extract(OLD.snapshot_json, '$.preparation.route.credentialFingerprint')
              AND a.model_id = json_extract(OLD.snapshot_json, '$.preparation.route.modelId')
              AND a.normalized_base_url = COALESCE(json_extract(OLD.snapshot_json, '$.preparation.route.normalizedBaseUrl'), '')
        )
        OR (json_extract(NEW.progress_json, '$.phase') IS NOT 'running'
            OR json_type(NEW.progress_json, '$.owner') IS NOT 'text'
            OR length(json_extract(NEW.progress_json, '$.owner')) = 0
            OR json_type(NEW.progress_json, '$.expiresAt') IS NOT 'integer'
            OR json_extract(NEW.progress_json, '$.expiresAt') <= unixepoch('now', 'subsec') * 1000)
        OR NOT (
            (json_extract(OLD.progress_json, '$.phase') IS NOT 'cancelled'
                AND json_extract(OLD.progress_json, '$.expiresAt') <= unixepoch('now', 'subsec') * 1000
                AND json_extract(NEW.progress_json, '$.ownerEpoch') IS json_extract(OLD.progress_json, '$.ownerEpoch') + 1
                AND json_extract(NEW.progress_json, '$.attempts') IS json_extract(OLD.progress_json, '$.attempts'))
            OR (json_extract(OLD.progress_json, '$.phase') IS 'running'
                AND json_extract(OLD.progress_json, '$.expiresAt') > unixepoch('now', 'subsec') * 1000
                AND json_extract(NEW.progress_json, '$.ownerEpoch') IS json_extract(OLD.progress_json, '$.ownerEpoch')
                AND json_extract(NEW.progress_json, '$.owner') IS json_extract(OLD.progress_json, '$.owner')
                AND json_extract(NEW.progress_json, '$.expiresAt') IS json_extract(OLD.progress_json, '$.expiresAt'))
        )
        OR EXISTS (
            SELECT 1 FROM json_each(NEW.progress_json, '$.attempts') a
            WHERE COALESCE(json_extract(a.value, '$.operation'), '') NOT IN ('review', 'reflection', 'reconsideration')
               OR json_type(a.value, '$.turn') IS NOT 'integer'
               OR json_extract(a.value, '$.turn') NOT BETWEEN 0 AND CASE json_extract(a.value, '$.operation') WHEN 'review' THEN 3 ELSE 0 END
               OR json_type(a.value, '$.slot') IS NOT 'integer' OR json_extract(a.value, '$.slot') NOT IN (0, 1)
               OR json_type(a.value, '$.ownerEpoch') IS NOT 'integer'
               OR json_extract(a.value, '$.ownerEpoch') NOT BETWEEN 1 AND json_extract(NEW.progress_json, '$.ownerEpoch')
               OR EXISTS (
                   SELECT 1 FROM json_each(NEW.progress_json, '$.attempts') prior
                   WHERE prior.key < a.key
                     AND json_extract(prior.value, '$.operation') = json_extract(a.value, '$.operation')
                     AND json_extract(prior.value, '$.turn') = json_extract(a.value, '$.turn')
                     AND json_extract(prior.value, '$.slot') = json_extract(a.value, '$.slot')
               )
               OR (json_extract(a.value, '$.slot') = 1 AND NOT EXISTS (
                   SELECT 1 FROM json_each(NEW.progress_json, '$.attempts') first
                   WHERE first.key < a.key AND json_extract(first.value, '$.slot') = 0
                     AND json_extract(first.value, '$.operation') = json_extract(a.value, '$.operation')
                     AND json_extract(first.value, '$.turn') = json_extract(a.value, '$.turn')
                     AND (json_extract(first.value, '$.outcome.kind') IN ('failed', 'resolved_unknown')
                       OR json_extract(first.value, '$.outcome.validation.kind') = 'rejected')
               ))
        )
        OR ((json_extract(NEW.progress_json, '$.ownerEpoch') IS NOT json_extract(OLD.progress_json, '$.ownerEpoch')
            OR json_array_length(NEW.progress_json, '$.attempts') > json_array_length(OLD.progress_json, '$.attempts')) AND (
            EXISTS (SELECT 1 FROM dreaming_hypothesis_settlements WHERE run_id = OLD.id)
            OR json_extract(OLD.snapshot_json, '$.hypotheses.sha256') IS NOT COALESCE((
                SELECT h.result_sha256 FROM dreaming_hypothesis_history h
                WHERE h.profile_id = OLD.profile_id AND h.viewer_id = OLD.viewer_id
                  AND h.model_route = json_extract(OLD.snapshot_json, '$.modelRoute')
                  AND h.language = json_extract(OLD.snapshot_json, '$.language')
                ORDER BY h.sequence DESC LIMIT 1
            ), '5667db9b1a2fcdffe269254c9c340590523b8998c19a4c4775c09d904a4d2e52')
            OR json_extract(OLD.snapshot_json, '$.hypotheses.revision') IS NOT COALESCE((
                SELECT h.result_revision FROM dreaming_hypothesis_history h
                WHERE h.profile_id = OLD.profile_id AND h.viewer_id = OLD.viewer_id
                  AND h.model_route = json_extract(OLD.snapshot_json, '$.modelRoute')
                  AND h.language = json_extract(OLD.snapshot_json, '$.language')
                ORDER BY h.sequence DESC LIMIT 1
            ), 0)
        ))
        OR (json_array_length(NEW.progress_json, '$.attempts') > json_array_length(OLD.progress_json, '$.attempts') AND (
            json_extract(NEW.progress_json, '$.attempts[#-1].ownerEpoch') IS NOT json_extract(NEW.progress_json, '$.ownerEpoch')
            OR (json_extract(NEW.progress_json, '$.attempts[#-1].operation') = 'review'
              AND EXISTS (SELECT 1 FROM json_each(OLD.progress_json, '$.attempts') prior
                WHERE json_extract(prior.value, '$.operation') != 'review'))
            OR (json_extract(NEW.progress_json, '$.attempts[#-1].operation') = 'reflection'
              AND EXISTS (SELECT 1 FROM json_each(OLD.progress_json, '$.attempts') prior
                WHERE json_extract(prior.value, '$.operation') = 'reconsideration'))
            OR EXISTS (
              SELECT 1 FROM json_each(OLD.progress_json, '$.attempts') earlier
              WHERE json_type(earlier.value, '$.outcome') IS 'null'
                OR json_extract(earlier.value, '$.outcome.kind') = 'dispatch_unknown'
                OR (json_extract(earlier.value, '$.outcome.kind') = 'response_received'
                  AND json_type(earlier.value, '$.outcome.validation') IS NULL)
            )
            OR (json_extract(NEW.progress_json, '$.attempts[#-1].operation') IN ('reflection', 'reconsideration')
              AND NOT EXISTS (
                SELECT 1 FROM json_each(OLD.progress_json, '$.attempts') earlier
                WHERE json_extract(earlier.value, '$.outcome.validation.kind') = 'accepted'
                  AND json_extract(earlier.value, '$.operation') =
                    CASE json_extract(NEW.progress_json, '$.attempts[#-1].operation') WHEN 'reflection' THEN 'review' ELSE 'reflection' END
              ))
        ))
        OR EXISTS (
            SELECT 1 FROM json_each(OLD.progress_json, '$.attempts') prior
            JOIN json_each(NEW.progress_json, '$.attempts') next ON next.key = prior.key
            WHERE json_type(prior.value, '$.outcome') IS 'null'
              AND json_extract(next.value, '$.outcome.kind') = 'response_received'
              AND (json_type(next.value, '$.outcome.validation') IS NOT NULL
                OR json_extract(prior.value, '$.ownerEpoch') IS NOT json_extract(OLD.progress_json, '$.ownerEpoch'))
        )
        OR EXISTS (
            SELECT 1 FROM json_each(OLD.progress_json, '$.attempts') prior
            JOIN json_each(NEW.progress_json, '$.attempts') next ON next.key = prior.key
            WHERE json_extract(prior.value, '$.outcome.kind') IS NOT 'resolved_unknown'
              AND json_extract(next.value, '$.outcome.kind') IS 'resolved_unknown'
              AND (json_type(next.value, '$.outcome.decision.reason') IS NOT 'text'
                OR length(trim(json_extract(next.value, '$.outcome.decision.reason'))) NOT BETWEEN 1 AND 2048
                OR json_type(next.value, '$.outcome.decision.at') IS NOT 'text'
                OR json_extract(next.value, '$.outcome.decision.epoch') IS NOT json_extract(NEW.progress_json, '$.ownerEpoch')
                OR (json_type(prior.value, '$.outcome') IS 'null'
                  AND (json_extract(next.value, '$.outcome.decision.prior') IS NOT 'reserved'
                    OR json_extract(prior.value, '$.ownerEpoch') IS json_extract(NEW.progress_json, '$.ownerEpoch')))
                OR (json_extract(prior.value, '$.outcome.kind') IS 'dispatch_unknown'
                  AND json_extract(next.value, '$.outcome.decision.prior') IS NOT 'dispatch_unknown'))
        )
    ) THEN RAISE(ABORT, 'Invalid Dreaming V2 progress') END;
END;

CREATE TRIGGER dreaming_v2_settlement_guard BEFORE INSERT ON dreaming_hypothesis_settlements
BEGIN
    SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM dreaming_memory_bases b
        JOIN profiles p ON p.id = b.profile_id AND p.archived_at IS NULL
        JOIN ai_identities a ON a.id = b.viewer_id AND a.profile_id = b.profile_id AND a.role = 'viewer'
        LEFT JOIN field_guide_settings pl ON pl.ai_identity_id = a.id AND pl.language = 'pl'
        LEFT JOIN field_guide_settings en ON en.ai_identity_id = a.id AND en.language = 'en'
        LEFT JOIN field_guide_versions pl_version ON pl_version.id = pl.active_version_id
        LEFT JOIN field_guide_versions en_version ON en_version.id = en.active_version_id
        LEFT JOIN field_guide_versions guide ON guide.id = b.guide_id
        LEFT JOIN ai_note_versions notes ON notes.id = b.notes_id
        WHERE b.run_id = NEW.run_id AND b.revision = NEW.run_revision
          AND json_extract(b.snapshot_json, '$.version') = 2
          AND a.model_route = json_extract(b.snapshot_json, '$.modelRoute') AND a.route_status = 'available'
          AND a.provider_config_id = json_extract(b.snapshot_json, '$.preparation.route.providerConfigId')
          AND a.provider = json_extract(b.snapshot_json, '$.preparation.route.provider')
          AND a.credential_fingerprint = json_extract(b.snapshot_json, '$.preparation.route.credentialFingerprint')
          AND a.model_id = json_extract(b.snapshot_json, '$.preparation.route.modelId')
          AND a.normalized_base_url = COALESCE(json_extract(b.snapshot_json, '$.preparation.route.normalizedBaseUrl'), '')
          AND json_extract(b.progress_json, '$.phase') = 'running'
          AND json_extract(b.progress_json, '$.owner') = NEW.owner
          AND json_extract(b.progress_json, '$.ownerEpoch') = NEW.owner_epoch
          AND json_extract(b.progress_json, '$.expiresAt') > unixepoch('now', 'subsec') * 1000
          AND json_extract(b.progress_json, '$.attempts[#-1].operation') = 'reconsideration'
          AND json_extract(b.progress_json, '$.attempts[#-1].outcome.validation.kind') = 'accepted'
          AND json_extract(b.progress_json, '$.attempts[#-1].outcome.receipt.rawSha256') = json_extract(NEW.payload, '$.receiptSha256')
          AND json_extract(b.progress_json, '$.attempts[#-1].outcome.validation.acceptedSha256') = json_extract(NEW.payload, '$.planSha256')
          AND pl.active_version_id IS json_extract(b.snapshot_json, '$.preparation.memory.guideBases.pl')
          AND en.active_version_id IS json_extract(b.snapshot_json, '$.preparation.memory.guideBases.en')
          AND (json_type(b.snapshot_json, '$.preparation.memory.guideHashes') IS NULL OR (
            pl_version.content_sha256 IS json_extract(b.snapshot_json, '$.preparation.memory.guideHashes.pl')
            AND en_version.content_sha256 IS json_extract(b.snapshot_json, '$.preparation.memory.guideHashes.en')))
          AND b.guide_id IS json_extract(b.snapshot_json, '$.fieldGuideVersionId')
          AND b.notes_id IS json_extract(b.snapshot_json, '$.viewerNotesVersionId')
          AND b.guide_capacity = json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.capacityTokens')
          AND b.notes_capacity = json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.capacityTokens')
          AND (guide.id IS NULL OR (guide.content_sha256 = json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.sha256')
            AND guide.content = json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.content')))
          AND (notes.id IS NULL OR (notes.content_sha256 = json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.sha256')
            AND notes.content = json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.content')))
          AND NEW.base_revision = json_extract(b.snapshot_json, '$.hypotheses.revision')
          AND NEW.base_sha256 = json_extract(b.snapshot_json, '$.hypotheses.sha256')
          AND NEW.base_revision = COALESCE((
            SELECT h.result_revision FROM dreaming_hypothesis_history h
            WHERE h.profile_id = b.profile_id AND h.viewer_id = b.viewer_id
              AND h.model_route = a.model_route AND h.language = json_extract(b.snapshot_json, '$.language')
            ORDER BY h.sequence DESC LIMIT 1), 0)
          AND NEW.base_sha256 = COALESCE((
            SELECT h.result_sha256 FROM dreaming_hypothesis_history h
            WHERE h.profile_id = b.profile_id AND h.viewer_id = b.viewer_id
              AND h.model_route = a.model_route AND h.language = json_extract(b.snapshot_json, '$.language')
            ORDER BY h.sequence DESC LIMIT 1), '5667db9b1a2fcdffe269254c9c340590523b8998c19a4c4775c09d904a4d2e52')
          AND NOT EXISTS (
            SELECT 1 FROM json_each(NEW.payload, '$.evidence') evidence
            WHERE NOT EXISTS (
              SELECT 1 FROM json_each(b.snapshot_json, '$.sources') source
              WHERE json_extract(source.value, '$.eventId') = json_extract(evidence.value, '$.eventId')
                AND json_extract(source.value, '$.sessionId') = json_extract(evidence.value, '$.sessionId')
                AND json_extract(source.value, '$.sha256') = json_extract(evidence.value, '$.sourceSha256')
            )
          )
    ) THEN RAISE(ABORT, 'Stale or unauthorized Dreaming V2 settlement') END;
END;

CREATE TRIGGER dreaming_v2_settlement_immutable BEFORE UPDATE ON dreaming_hypothesis_settlements
BEGIN
    SELECT RAISE(ABORT, 'Dreaming hypothesis settlement is immutable');
END;

CREATE TRIGGER dreaming_v2_no_legacy_settlement BEFORE INSERT ON dreaming_memory_settlements
WHEN (SELECT json_extract(snapshot_json, '$.version') FROM dreaming_runs WHERE id = NEW.run_id) IS NOT 1
BEGIN
    SELECT RAISE(ABORT, 'Dreaming V1 settlement requires a V1 run');
END;

-- Later V2 snapshots can contain derivatives of a forgotten source. Purge
-- the affected V2 scope together with the original frozen runs.
DROP TRIGGER dreaming_forget_deleted_viewer_event;
CREATE TRIGGER dreaming_forget_deleted_viewer_event BEFORE DELETE ON session_events
WHEN OLD.event_type = 'POST_REVEAL_ASSISTANT'
BEGIN
    DELETE FROM dreaming_runs WHERE id IN (
        WITH direct AS MATERIALIZED (
            SELECT r.id, r.profile_id, r.viewer_id, r.snapshot_json
            FROM dreaming_runs r, json_each(r.snapshot_json, '$.sources') source
            WHERE json_extract(source.value, '$.eventId') = OLD.id
        )
        SELECT id FROM direct
        UNION
        SELECT r.id FROM dreaming_runs r JOIN direct d
          ON r.profile_id = d.profile_id AND r.viewer_id = d.viewer_id
          AND json_extract(r.snapshot_json, '$.version') = 2 AND json_extract(d.snapshot_json, '$.version') = 2
          AND json_extract(r.snapshot_json, '$.modelRoute') = json_extract(d.snapshot_json, '$.modelRoute')
          AND json_extract(r.snapshot_json, '$.language') = json_extract(d.snapshot_json, '$.language')
    );
END;
