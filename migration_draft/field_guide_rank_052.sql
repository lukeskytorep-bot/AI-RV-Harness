-- FG-1 read-only selector for verified legacy schema 052. NOT a registered migration.
-- Run only after structural validation and SHA-256 verification; SQL does not recompute SHA-256.
WITH changed_versions AS (
  SELECT e.ai_identity_id, e.language, e.to_version_id,
         MIN(strftime('%Y-%m-%dT%H:%M:%fZ', e.created_at)) AS first_change
  FROM field_guide_activation_events e
  JOIN field_guide_versions new ON new.id = e.to_version_id
      AND new.ai_identity_id = e.ai_identity_id AND new.language = e.language
  JOIN field_guide_versions old ON old.id = e.from_version_id
      AND old.ai_identity_id = e.ai_identity_id AND old.language = e.language
  WHERE e.activation_source IN ('training_reflection','dreaming','human_restore')
    AND new.content <> old.content
  GROUP BY e.ai_identity_id, e.language, e.to_version_id
), counts AS (
  SELECT ai_identity_id, language, COUNT(*) AS update_count, MAX(first_change) AS last_change
  FROM changed_versions GROUP BY ai_identity_id, language
), unique_activations AS (
  SELECT ai_identity_id, language, to_version_id, MIN(strftime('%Y-%m-%dT%H:%M:%fZ', created_at)) AS first_activation
  FROM field_guide_activation_events GROUP BY ai_identity_id, language, to_version_id
), activities AS (
  SELECT ai_identity_id, language, MAX(first_activation) AS last_activation
  FROM unique_activations GROUP BY ai_identity_id, language
), lines AS (
  SELECT s.ai_identity_id, s.language, s.capacity_tokens, s.active_version_id,
         COALESCE(c.update_count, 0) AS update_count,
         COALESCE(c.last_change, a.last_activation, strftime('%Y-%m-%dT%H:%M:%fZ', s.updated_at)) AS last_activity
  FROM field_guide_settings s
  LEFT JOIN counts c USING(ai_identity_id, language)
  LEFT JOIN activities a USING(ai_identity_id, language)
), ranked AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY ai_identity_id ORDER BY
    (active_version_id IS NOT NULL) DESC, update_count DESC, last_activity DESC,
    COALESCE(active_version_id, '') COLLATE BINARY ASC, language COLLATE BINARY ASC) AS rank
  FROM lines
)
SELECT ai_identity_id AS aiIdentityId, language, capacity_tokens AS capacityTokens,
       active_version_id AS activeVersionId, update_count AS updateCount, last_activity AS lastActivity,
       rank, rank = 1 AS selected
FROM ranked ORDER BY ai_identity_id COLLATE BINARY, rank;
