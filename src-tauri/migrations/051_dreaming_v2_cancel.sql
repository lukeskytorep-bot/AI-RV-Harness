-- Cancellation closes an inactive run without modifying its receipts or checkpoints.
DROP TRIGGER dreaming_v2_progress_guard;

CREATE TRIGGER dreaming_v2_progress_guard BEFORE UPDATE OF progress_json ON dreaming_runs
WHEN NOT (
    json_extract(OLD.snapshot_json, '$.version') IS 2
    AND json_extract(OLD.progress_json, '$.phase') IN ('paused', 'running')
    AND json_extract(OLD.progress_json, '$.expiresAt') <= unixepoch('now', 'subsec') * 1000
    AND json(NEW.progress_json) IS json_set(OLD.progress_json, '$.phase', 'cancelled', '$.owner', NULL, '$.expiresAt', 0)
)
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
