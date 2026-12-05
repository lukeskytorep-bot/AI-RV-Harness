-- V2 document settlements use the same atomic activation triggers as V1.
-- The plan envelope also carries promotion receipts and a catalogue journal row.
DROP TRIGGER dreaming_v2_no_legacy_settlement;
DROP TRIGGER dreaming_memory_settlement_guard;
DROP VIEW dreaming_hypothesis_history;

CREATE VIEW dreaming_hypothesis_history AS
SELECT s.sequence * 3 AS sequence, s.run_id, s.run_revision, s.owner, s.owner_epoch,
       s.payload, s.payload_sha256, s.base_revision, s.base_sha256, s.result_revision, s.result_sha256, s.created_at,
       r.profile_id, r.viewer_id, json_extract(r.snapshot_json, '$.modelRoute') AS model_route,
       json_extract(r.snapshot_json, '$.language') AS language, NULL AS stage
FROM dreaming_hypothesis_settlements s JOIN dreaming_runs r ON r.id = s.run_id
UNION ALL
SELECT s.sequence * 3 + CASE d.stage WHEN 'field_guide' THEN 1 ELSE 2 END,
       d.run_id, json_extract(d.plan_json, '$.revision'), json_extract(d.plan_json, '$.owner'), json_extract(d.plan_json, '$.epoch'),
       json_extract(d.plan_json, '$.journal.payload'), json_extract(d.plan_json, '$.journal.sha256'),
       json_extract(d.plan_json, '$.journal.baseRevision'), json_extract(d.plan_json, '$.journal.baseSha256'),
       json_extract(d.plan_json, '$.journal.resultRevision'), json_extract(d.plan_json, '$.journal.resultSha256'), d.created_at,
       r.profile_id, r.viewer_id, json_extract(r.snapshot_json, '$.modelRoute'),
       json_extract(r.snapshot_json, '$.language'), d.stage
FROM dreaming_memory_settlements d JOIN dreaming_hypothesis_settlements s ON s.run_id = d.run_id
JOIN dreaming_runs r ON r.id = d.run_id
WHERE d.status = 'updated' AND json_type(d.plan_json, '$.journal') IS 'object'
  AND json_extract(d.plan_json, '$.v2') IS 1;

CREATE VIEW dreaming_v2_document_state AS
SELECT b.*,
    CASE WHEN d.run_id IS NULL THEN json_extract(b.snapshot_json, '$.fieldGuideVersionId') ELSE d.version_id END AS expected_guide_id,
    COALESCE(json_extract(d.plan_json, '$.result.documentSha256'), json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.sha256')) AS expected_guide_hash,
    json_extract(b.snapshot_json, '$.viewerNotesVersionId') AS expected_notes_id,
    json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.sha256') AS expected_notes_hash,
    d.status AS guide_status,
    d.plan_json AS guide_plan
FROM dreaming_memory_bases b
JOIN dreaming_hypothesis_settlements analysis ON analysis.run_id = b.run_id
LEFT JOIN dreaming_memory_settlements d ON d.run_id = b.run_id AND d.stage = 'field_guide'
WHERE json_extract(b.snapshot_json, '$.preparation.resources.consolidationProtocol') IS 1;

CREATE VIEW dreaming_v2_document_ready AS
SELECT b.run_id
FROM dreaming_v2_document_state b
LEFT JOIN field_guide_settings other ON other.ai_identity_id = b.viewer_id AND other.language <> b.guide_language
LEFT JOIN field_guide_versions other_version ON other_version.id = other.active_version_id
LEFT JOIN field_guide_versions guide ON guide.id = b.guide_id
LEFT JOIN ai_note_versions notes ON notes.id = b.notes_id
WHERE b.guide_id IS b.expected_guide_id
  AND (b.guide_id IS NULL OR (guide.content_sha256 IS b.expected_guide_hash AND guide.content IS
    CASE WHEN b.guide_status = 'updated' THEN json_extract(b.guide_plan, '$.content') ELSE json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.content') END))
  AND b.notes_id IS b.expected_notes_id
  AND (b.notes_id IS NULL OR (notes.content_sha256 IS b.expected_notes_hash AND notes.content IS json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.content')))
  AND b.guide_capacity IS json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.capacityTokens')
  AND b.notes_capacity IS json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.capacityTokens')
  AND other.active_version_id IS json_extract(b.snapshot_json, '$.preparation.memory.guideBases.' || CASE b.guide_language WHEN 'pl' THEN 'en' ELSE 'pl' END)
  AND other_version.content_sha256 IS json_extract(b.snapshot_json, '$.preparation.memory.guideHashes.' || CASE b.guide_language WHEN 'pl' THEN 'en' ELSE 'pl' END)
  AND b.run_id IS (
    SELECT h.run_id FROM dreaming_hypothesis_history h
    WHERE h.profile_id = b.profile_id AND h.viewer_id = b.viewer_id
      AND h.model_route = json_extract(b.snapshot_json, '$.modelRoute')
      AND h.language = json_extract(b.snapshot_json, '$.language')
    ORDER BY h.sequence DESC LIMIT 1
  );

CREATE TRIGGER dreaming_v2_no_legacy_settlement BEFORE INSERT ON dreaming_memory_settlements
WHEN (SELECT json_extract(snapshot_json, '$.version') FROM dreaming_runs WHERE id = NEW.run_id) IS NOT 1
  AND json_extract(NEW.plan_json, '$.v2') IS NOT 1
BEGIN
    SELECT RAISE(ABORT, 'Dreaming settlement requires a compatible run');
END;

CREATE TRIGGER dreaming_v2_document_guard BEFORE INSERT ON dreaming_memory_settlements
WHEN json_extract(NEW.plan_json, '$.v2') IS 1
BEGIN
    SELECT CASE WHEN NOT EXISTS (
      SELECT 1 FROM dreaming_v2_document_state b
      JOIN profiles p ON p.id = b.profile_id AND p.archived_at IS NULL
      JOIN ai_identities a ON a.id = b.viewer_id AND a.profile_id = b.profile_id AND a.role = 'viewer' AND a.route_status = 'available'
      WHERE b.run_id = NEW.run_id AND a.model_route = json_extract(b.snapshot_json, '$.modelRoute')
        AND a.provider_config_id = json_extract(b.snapshot_json, '$.preparation.route.providerConfigId')
        AND a.provider = json_extract(b.snapshot_json, '$.preparation.route.provider')
        AND a.credential_fingerprint = json_extract(b.snapshot_json, '$.preparation.route.credentialFingerprint')
        AND a.model_id = json_extract(b.snapshot_json, '$.preparation.route.modelId')
        AND a.normalized_base_url = COALESCE(json_extract(b.snapshot_json, '$.preparation.route.normalizedBaseUrl'), '')
        AND b.revision IS json_extract(NEW.plan_json, '$.revision')
        AND json_extract(b.progress_json, '$.phase') IS 'running'
        AND json_extract(b.progress_json, '$.owner') IS json_extract(NEW.plan_json, '$.owner')
        AND json_extract(b.progress_json, '$.ownerEpoch') IS json_extract(NEW.plan_json, '$.epoch')
        AND json_extract(b.progress_json, '$.expiresAt') > unixepoch('now', 'subsec') * 1000
        AND b.expected_guide_id IS json_extract(NEW.plan_json, '$.expectedGuideId')
        AND b.expected_guide_hash IS json_extract(NEW.plan_json, '$.expectedGuideHash')
        AND b.expected_notes_id IS json_extract(NEW.plan_json, '$.expectedNotesId')
        AND b.expected_notes_hash IS json_extract(NEW.plan_json, '$.expectedNotesHash')
        AND (NEW.stage = 'field_guide' OR b.guide_status IN ('updated', 'no_change', 'preserved'))
        AND (NEW.status = 'conflict' OR EXISTS (SELECT 1 FROM dreaming_v2_document_ready WHERE run_id = b.run_id))
        AND (NEW.status = 'conflict' OR (
          json_extract(NEW.plan_json, '$.mode') = 'skip' AND NOT EXISTS (
            SELECT 1 FROM json_each(b.progress_json, '$.attempts') attempt
            WHERE json_extract(attempt.value, '$.operation') IS NEW.stage
          )
        ) OR EXISTS (
          SELECT 1 FROM json_each(b.progress_json, '$.attempts') attempt
          WHERE json_extract(attempt.value, '$.operation') IS NEW.stage
            AND json_extract(attempt.value, '$.contractSha256') IS json_extract(NEW.plan_json, '$.contractSha256')
            AND json_extract(attempt.value, '$.slot') IS json_extract(NEW.plan_json, '$.slot')
            AND (NEW.stage = 'field_guide' OR (
              json_type(attempt.value, '$.guideDependency') = 'object'
              AND json_extract(attempt.value, '$.guideDependency.versionId') IS b.expected_guide_id
              AND json_extract(attempt.value, '$.guideDependency.sha256') IS b.expected_guide_hash
            ))
            AND (
              (json_extract(NEW.plan_json, '$.mode') = 'apply'
                AND json_extract(attempt.value, '$.outcome.validation.kind') = 'accepted'
                AND json_extract(attempt.value, '$.outcome.validation.acceptedSha256') IS json_extract(NEW.plan_json, '$.acceptedSha256')
                AND json_extract(attempt.value, '$.outcome.receipt.rawSha256') IS json_extract(NEW.plan_json, '$.responseSha256'))
              OR (json_extract(NEW.plan_json, '$.mode') = 'preserve_exhausted'
                AND json_extract(attempt.value, '$.slot') = 1
                AND (json_extract(attempt.value, '$.outcome.kind') IN ('failed', 'resolved_unknown')
                  OR json_extract(attempt.value, '$.outcome.validation.kind') = 'rejected'))
            )
        ))
    ) THEN RAISE(ABORT, 'Dreaming V2 lost document scope or receipt') END;

    SELECT CASE WHEN NEW.status = 'updated' AND (
        NEW.version_id IS NULL OR json_type(NEW.plan_json, '$.content') IS NOT 'text'
        OR json_extract(NEW.plan_json, '$.estimatedTokens') NOT BETWEEN 1 AND json_extract(NEW.plan_json, '$.capacity')
        OR length(CAST(json_extract(NEW.plan_json, '$.content') AS BLOB)) > json_extract(NEW.plan_json, '$.capacity') * 5
        OR json_extract(NEW.plan_json, '$.capacity') IS NOT (
          SELECT CASE NEW.stage WHEN 'field_guide' THEN guide_capacity ELSE notes_capacity END
          FROM dreaming_v2_document_state WHERE run_id = NEW.run_id
        )
    ) THEN RAISE(ABORT, 'Dreaming V2 memory exceeds capacity or has invalid content') END;
END;

-- Each accepted document may reserve two slots only after analysis. Viewer
-- Notes must use the exact settled Guide, even when its status is NO_CHANGE.
CREATE TRIGGER dreaming_v2_document_reservation BEFORE UPDATE OF progress_json ON dreaming_runs
WHEN json_extract(OLD.snapshot_json, '$.preparation.resources.consolidationProtocol') IS 1
  AND json_array_length(NEW.progress_json, '$.attempts') > json_array_length(OLD.progress_json, '$.attempts')
  AND EXISTS (SELECT 1 FROM dreaming_hypothesis_settlements WHERE run_id = OLD.id)
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM dreaming_v2_document_state b
    JOIN dreaming_v2_document_ready ready ON ready.run_id = b.run_id
    WHERE b.run_id = OLD.id
      AND NOT EXISTS (SELECT 1 FROM dreaming_memory_settlements d WHERE d.run_id = b.run_id
        AND d.stage = json_extract(NEW.progress_json, '$.attempts[#-1].operation'))
      AND (
        (json_extract(NEW.progress_json, '$.attempts[#-1].operation') = 'field_guide' AND b.guide_status IS NULL)
        OR (json_extract(NEW.progress_json, '$.attempts[#-1].operation') = 'viewer_notes'
          AND b.guide_status IN ('updated', 'no_change', 'preserved')
          AND json_type(NEW.progress_json, '$.attempts[#-1].guideDependency') = 'object'
          AND json_extract(NEW.progress_json, '$.attempts[#-1].guideDependency.versionId') IS b.expected_guide_id
          AND json_extract(NEW.progress_json, '$.attempts[#-1].guideDependency.sha256') IS b.expected_guide_hash)
      )
  ) THEN RAISE(ABORT, 'Dreaming V2 document reservation changed') END;
END;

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
                        AND json_extract(attempt.value, '$.slot') = 1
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

DROP TRIGGER dreaming_v2_progress_guard;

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
        OR NOT (
            (
                json_extract(NEW.progress_json, '$.phase') IS 'running'
                AND json_type(NEW.progress_json, '$.owner') IS 'text'
                AND length(json_extract(NEW.progress_json, '$.owner')) > 0
                AND json_type(NEW.progress_json, '$.expiresAt') IS 'integer'
                AND json_extract(NEW.progress_json, '$.expiresAt') > unixepoch('now', 'subsec') * 1000
                AND (
                    (json_extract(OLD.progress_json, '$.phase') IS NOT 'cancelled'
                        AND json_extract(OLD.progress_json, '$.expiresAt') <= unixepoch('now', 'subsec') * 1000
                        AND json_extract(NEW.progress_json, '$.ownerEpoch') IS json_extract(OLD.progress_json, '$.ownerEpoch') + 1
                        AND json_extract(NEW.progress_json, '$.attempts') IS json_extract(OLD.progress_json, '$.attempts'))
                    OR (json_extract(OLD.progress_json, '$.phase') IS 'running'
                        AND json_extract(OLD.progress_json, '$.expiresAt') > unixepoch('now', 'subsec') * 1000
                        AND json_extract(NEW.progress_json, '$.ownerEpoch') IS json_extract(OLD.progress_json, '$.ownerEpoch')
                        AND json_extract(NEW.progress_json, '$.owner') IS json_extract(OLD.progress_json, '$.owner')
                        AND (json_extract(NEW.progress_json, '$.expiresAt') IS json_extract(OLD.progress_json, '$.expiresAt')
                            OR (json_extract(NEW.progress_json, '$.expiresAt') > json_extract(OLD.progress_json, '$.expiresAt')
                                AND json_extract(NEW.progress_json, '$.expiresAt') <= unixepoch('now', 'subsec') * 1000 + 30000
                                AND json_extract(NEW.progress_json, '$.attempts') IS json_extract(OLD.progress_json, '$.attempts'))))
                )
            )
            OR (json_extract(OLD.progress_json, '$.phase') IS 'running'
                AND json_extract(OLD.progress_json, '$.expiresAt') > unixepoch('now', 'subsec') * 1000
                AND json_extract(NEW.progress_json, '$.phase') IS 'paused'
                AND json_type(NEW.progress_json, '$.owner') IS 'null'
                AND json_extract(NEW.progress_json, '$.expiresAt') IS 0
                AND json_extract(NEW.progress_json, '$.ownerEpoch') IS json_extract(OLD.progress_json, '$.ownerEpoch')
                AND json_extract(NEW.progress_json, '$.attempts') IS json_extract(OLD.progress_json, '$.attempts'))
        )
        OR (json_type(OLD.progress_json, '$.preflightRefusal') IS NOT NULL AND (
            json_extract(NEW.progress_json, '$.preflightRefusal') IS NOT json_extract(OLD.progress_json, '$.preflightRefusal')
            OR json_extract(NEW.progress_json, '$.phase') IS NOT 'paused'
            OR json_extract(NEW.progress_json, '$.attempts') IS NOT json_extract(OLD.progress_json, '$.attempts')
        ))
        OR (json_type(NEW.progress_json, '$.preflightRefusal') IS NOT NULL AND (
            json_extract(NEW.progress_json, '$.phase') IS NOT 'paused'
            OR COALESCE(json_extract(NEW.progress_json, '$.preflightRefusal'), '') NOT IN ('complete_reply_exceeds_budget', 'payload_exceeds_budget')
        ))
        OR EXISTS (
            SELECT 1 FROM json_each(NEW.progress_json, '$.attempts') a
            WHERE (COALESCE(json_extract(a.value, '$.operation'), '') NOT IN ('review', 'reflection', 'reconsideration')
               AND NOT (json_extract(a.value, '$.operation') IN ('field_guide', 'viewer_notes')
                 AND EXISTS (SELECT 1 FROM dreaming_v2_document_state WHERE run_id = OLD.id)))
               OR (json_extract(OLD.snapshot_json, '$.preparation.resources.executionProtocol') IS 1
                   AND json_extract(a.value, '$.outcome.validation.kind') IS 'accepted'
                   AND (json_type(a.value, '$.outcome.validation.normalization') IS NOT 'object'
                       OR json_extract(a.value, '$.outcome.validation.normalization.version') IS NOT 1
                       OR json_extract(a.value, '$.outcome.validation.normalization.rawSha256') IS NOT json_extract(a.value, '$.outcome.receipt.rawSha256')))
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
        OR (NOT EXISTS (SELECT 1 FROM dreaming_v2_document_state WHERE run_id = OLD.id)
            AND (json_extract(NEW.progress_json, '$.ownerEpoch') IS NOT json_extract(OLD.progress_json, '$.ownerEpoch')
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

DROP TRIGGER dreaming_v2_evidence_guard_reserve;
CREATE TRIGGER dreaming_v2_evidence_guard_reserve BEFORE UPDATE OF progress_json ON dreaming_runs
WHEN (
    json_extract(NEW.progress_json, '$.ownerEpoch') IS NOT json_extract(OLD.progress_json, '$.ownerEpoch')
    OR json_array_length(NEW.progress_json, '$.attempts') > json_array_length(OLD.progress_json, '$.attempts')
  ) AND NOT EXISTS (SELECT 1 FROM dreaming_v2_document_state WHERE run_id = OLD.id)
  AND EXISTS (SELECT 1 FROM dreaming_v2_stale_evidence WHERE run_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'Dreaming evidence history changed');
END;
