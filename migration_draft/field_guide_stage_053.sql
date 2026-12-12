-- DRAFT ONLY: transactional staging, NOT a registered migration.
-- Prerequisites: use an isolated copy/transaction, validate legacy schema 052 and all content hashes;
-- populate temp.fg053_decisions from field_guide_rank_052.sql, exactly once per legacy setting.
-- No durable schema, records, prompts or workflow are modified by this script.
CREATE TEMP TABLE fg053_guard (violations INTEGER NOT NULL CHECK(violations = 0));
INSERT INTO fg053_guard SELECT COUNT(*) FROM (
  SELECT ai_identity_id, language FROM main.field_guide_settings
  EXCEPT SELECT aiIdentityId, language FROM fg053_decisions
);
INSERT INTO fg053_guard SELECT COUNT(*) FROM (
  SELECT aiIdentityId, language FROM fg053_decisions
  EXCEPT SELECT ai_identity_id, language FROM main.field_guide_settings
);
INSERT INTO fg053_guard SELECT COUNT(*) FROM (
  SELECT aiIdentityId FROM fg053_decisions GROUP BY aiIdentityId
  HAVING SUM(selected) <> 1 OR COUNT(*) <> COUNT(DISTINCT language)
    OR SUM(rank = 1) <> 1 OR SUM(selected <> (rank = 1)) <> 0
);
INSERT INTO fg053_guard SELECT COUNT(*) FROM fg053_decisions d
JOIN main.field_guide_settings s ON s.ai_identity_id = d.aiIdentityId AND s.language = d.language
WHERE d.activeVersionId IS NOT s.active_version_id OR d.capacityTokens IS NOT s.capacity_tokens;

-- P2-A: do not trust a previously materialized plan, even if it is internally consistent.
-- Revalidate durable rows and recompute the full ranking from main in the caller's transaction.
-- Caller must roll back on any SQL error. Content SHA-256 verification is still a host prerequisite.
INSERT INTO fg053_guard SELECT COUNT(*) FROM (
-- FG-1 structural guard. Return ZERO rows before executing field_guide_rank_052.sql.
-- No changes to the database. Hash content separately in the host migration caller.
WITH line_versions AS (
  SELECT v.*, ROW_NUMBER() OVER (PARTITION BY ai_identity_id, language ORDER BY version_number) AS expected_number,
    LAG(id) OVER (PARTITION BY ai_identity_id, language ORDER BY version_number) AS expected_previous
  FROM main.field_guide_versions v
), source_snapshots AS (
  SELECT v.*, CASE WHEN json_valid(source_snapshot_json) THEN source_snapshot_json ELSE '{}' END AS snapshot
  FROM main.field_guide_versions v
), line_ends AS (
  SELECT ai_identity_id, language, id, estimated_tokens,
    ROW_NUMBER() OVER (PARTITION BY ai_identity_id, language ORDER BY version_number DESC) AS end_rank
  FROM main.field_guide_versions
), timestamps AS (
  SELECT id AS entity, created_at AS value FROM main.field_guide_versions
  UNION ALL SELECT id, created_at FROM main.field_guide_activation_events
  UNION ALL SELECT ai_identity_id || ':' || language, updated_at FROM main.field_guide_settings
), invalid AS (
  SELECT 'invalid_settings_owner_or_capacity' AS problem, s.ai_identity_id || ':' || s.language AS entity
  FROM main.field_guide_settings s LEFT JOIN main.ai_identities i ON i.id = s.ai_identity_id
  WHERE i.role IS NOT 'viewer' OR s.language NOT IN ('pl','en') OR s.capacity_tokens NOT IN (512,1024,2048,4096,8192)
  UNION ALL
  SELECT 'active_version_missing_or_not_line_end', s.ai_identity_id || ':' || s.language
  FROM main.field_guide_settings s LEFT JOIN line_ends v ON v.ai_identity_id = s.ai_identity_id AND v.language = s.language AND v.end_rank = 1
  WHERE s.active_version_id IS NOT v.id OR v.estimated_tokens > s.capacity_tokens
  UNION ALL
  SELECT 'invalid_version_metadata_or_lineage', v.id
  FROM line_versions v
  LEFT JOIN main.ai_identities i ON i.id = v.ai_identity_id
  LEFT JOIN main.field_guide_settings s ON s.ai_identity_id = v.ai_identity_id AND s.language = v.language
  LEFT JOIN main.field_guide_versions r ON r.id = v.restored_from_version_id
  WHERE i.role IS NOT 'viewer' OR s.ai_identity_id IS NULL OR v.language NOT IN ('pl','en')
     OR length(v.id) = 0 OR typeof(v.version_number) <> 'integer' OR v.version_number <> v.expected_number
     OR v.previous_version_id IS NOT v.expected_previous
     OR typeof(v.estimated_tokens) <> 'integer' OR v.estimated_tokens < 0 OR v.estimated_tokens > v.capacity_tokens_at_creation
     OR v.capacity_tokens_at_creation NOT IN (512,1024,2048,4096,8192)
     OR typeof(v.content) <> 'text' OR length(v.content_sha256) <> 64 OR v.content_sha256 GLOB '*[^a-f0-9]*'
     OR (v.restored_from_version_id IS NOT NULL AND (r.id IS NULL OR r.ai_identity_id IS NOT v.ai_identity_id OR r.language IS NOT v.language OR r.version_number >= v.version_number))
  UNION ALL
  SELECT 'version_without_activation', v.id FROM main.field_guide_versions v
  WHERE NOT EXISTS (SELECT 1 FROM main.field_guide_activation_events e WHERE e.to_version_id = v.id)
  UNION ALL
  SELECT 'invalid_activation', e.id FROM main.field_guide_activation_events e
  LEFT JOIN main.field_guide_versions v ON v.id = e.to_version_id
  LEFT JOIN main.field_guide_settings s ON s.ai_identity_id = e.ai_identity_id AND s.language = e.language
  WHERE v.id IS NULL OR s.ai_identity_id IS NULL OR length(e.id) = 0
    OR v.ai_identity_id IS NOT e.ai_identity_id OR v.language IS NOT e.language
    OR e.from_version_id IS NOT v.previous_version_id
    OR e.activation_source NOT IN ('initial_version','legacy_profile_baseline','human_restore','training_reflection','dreaming')
  UNION ALL
  SELECT 'invalid_activation_provenance', e.id FROM main.field_guide_activation_events e
  JOIN source_snapshots v ON v.id=e.to_version_id
  LEFT JOIN main.field_guide_versions r ON r.id=v.restored_from_version_id
  WHERE json_type(v.snapshot) IS NOT 'object'
    OR json_type(v.snapshot,'$.schemaVersion') NOT IN ('integer','real')
    OR json_extract(v.snapshot,'$.schemaVersion') IS NOT 1
    OR json_type(v.snapshot,'$.profileId') IS NOT 'text' OR length(json_extract(v.snapshot,'$.profileId'))=0
    OR json_type(v.snapshot,'$.capturedAt') IS NOT 'text' OR length(json_extract(v.snapshot,'$.capturedAt'))=0
    OR (e.activation_source='initial_version' AND (v.version_number<>1 OR v.previous_version_id IS NOT NULL
      OR COALESCE(json_extract(v.snapshot,'$.sourceKind'),'') NOT IN ('factory-baseline','clean-start')))
    OR (e.activation_source='legacy_profile_baseline' AND json_extract(v.snapshot,'$.sourceKind') IS NOT 'legacy-profile-baseline')
    OR (e.activation_source='training_reflection' AND (v.previous_version_id IS NULL OR json_extract(v.snapshot,'$.sourceKind') IS NOT 'training-reflection'))
    OR (e.activation_source='dreaming' AND json_extract(v.snapshot,'$.sourceKind') IS NOT 'dreaming')
    OR (e.activation_source='human_restore' AND (json_extract(v.snapshot,'$.sourceKind') IS NOT 'human-restore'
      OR v.previous_version_id IS NULL OR v.restored_from_version_id IS NULL
      OR json_extract(v.snapshot,'$.restoredFromVersionId') IS NOT v.restored_from_version_id
      OR r.id IS NULL OR r.content IS NOT v.content OR r.content_sha256 IS NOT v.content_sha256))
    OR (e.activation_source<>'human_restore' AND (v.restored_from_version_id IS NOT NULL OR json_extract(v.snapshot,'$.restoredFromVersionId') IS NOT NULL))
    OR (v.source_training_run_id IS NOT NULL AND json_extract(v.snapshot,'$.sourceTrainingRunId') IS NOT v.source_training_run_id)
    OR (v.source_session_id IS NOT NULL AND json_extract(v.snapshot,'$.sourceSessionId') IS NOT v.source_session_id)
  UNION ALL
  SELECT 'contradictory_activation_sources', to_version_id FROM main.field_guide_activation_events
  GROUP BY to_version_id HAVING COUNT(DISTINCT activation_source) > 1
  UNION ALL
  SELECT 'invalid_utc_timestamp', entity FROM timestamps
  WHERE length(value) NOT IN (20,22,23,24)
    OR substr(value,1,19) NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]'
    OR substr(value,-1) <> 'Z'
    OR (length(value) > 20 AND (substr(value,20,1) <> '.' OR substr(value,21,length(value)-21) GLOB '*[^0-9]*'))
    OR strftime('%Y-%m-%dT%H:%M:%fZ',value) IS NULL
    OR strftime('%Y-%m-%dT%H:%M:%S',value,'+0 seconds') <> substr(value,1,19)
)
SELECT problem, entity FROM invalid ORDER BY problem, entity
);
CREATE TEMP TABLE fg053_expected_decisions AS
-- FG-1 read-only selector for verified legacy schema 052. NOT a registered migration.
-- Run only after structural validation and SHA-256 verification; SQL does not recompute SHA-256.
WITH changed_versions AS (
  SELECT e.ai_identity_id, e.language, e.to_version_id,
         MIN(strftime('%Y-%m-%dT%H:%M:%fZ', e.created_at)) AS first_change
  FROM main.field_guide_activation_events e
  JOIN main.field_guide_versions new ON new.id = e.to_version_id
      AND new.ai_identity_id = e.ai_identity_id AND new.language = e.language
  JOIN main.field_guide_versions old ON old.id = e.from_version_id
      AND old.ai_identity_id = e.ai_identity_id AND old.language = e.language
  WHERE e.activation_source IN ('training_reflection','dreaming','human_restore')
    AND new.content <> old.content
  GROUP BY e.ai_identity_id, e.language, e.to_version_id
), counts AS (
  SELECT ai_identity_id, language, COUNT(*) AS update_count, MAX(first_change) AS last_change
  FROM changed_versions GROUP BY ai_identity_id, language
), unique_activations AS (
  SELECT ai_identity_id, language, to_version_id, MIN(strftime('%Y-%m-%dT%H:%M:%fZ', created_at)) AS first_activation
  FROM main.field_guide_activation_events GROUP BY ai_identity_id, language, to_version_id
), activities AS (
  SELECT ai_identity_id, language, MAX(first_activation) AS last_activation
  FROM unique_activations GROUP BY ai_identity_id, language
), lines AS (
  SELECT s.ai_identity_id, s.language, s.capacity_tokens, s.active_version_id,
         COALESCE(c.update_count, 0) AS update_count,
         COALESCE(c.last_change, a.last_activation, strftime('%Y-%m-%dT%H:%M:%fZ', s.updated_at)) AS last_activity
  FROM main.field_guide_settings s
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
INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT aiIdentityId, language, capacityTokens, activeVersionId, updateCount, lastActivity, rank, selected FROM fg053_expected_decisions EXCEPT SELECT aiIdentityId, language, capacityTokens, activeVersionId, updateCount, lastActivity, rank, selected FROM fg053_decisions);
INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT aiIdentityId, language, capacityTokens, activeVersionId, updateCount, lastActivity, rank, selected FROM fg053_decisions EXCEPT SELECT aiIdentityId, language, capacityTokens, activeVersionId, updateCount, lastActivity, rank, selected FROM fg053_expected_decisions);
INSERT INTO fg053_guard SELECT ABS((SELECT COUNT(*) FROM fg053_expected_decisions) - (SELECT COUNT(*) FROM fg053_decisions));

-- Future live settings have exactly one identity key and no language.
CREATE TEMP TABLE fg053_settings (
  ai_identity_id TEXT PRIMARY KEY NOT NULL,
  capacity_tokens INTEGER NOT NULL DEFAULT 2048 CHECK(capacity_tokens IN (512,1024,2048,4096,8192)),
  active_version_id TEXT,
  updated_at TEXT NOT NULL
);
INSERT INTO fg053_settings
SELECT s.ai_identity_id, s.capacity_tokens, s.active_version_id, s.updated_at
FROM main.field_guide_settings s JOIN fg053_decisions d
  ON d.aiIdentityId = s.ai_identity_id AND d.language = s.language AND d.selected = 1;

-- Preserve both exact settings records as legacy proof, not another active memory API.
CREATE TEMP TABLE fg053_legacy_settings AS
SELECT s.*, d.selected AS was_selected, d.updateCount AS update_count, d.lastActivity AS last_activity
FROM main.field_guide_settings s JOIN fg053_decisions d
  ON d.aiIdentityId = s.ai_identity_id AND d.language = s.language;
CREATE UNIQUE INDEX temp.fg053_legacy_settings_key ON fg053_legacy_settings(ai_identity_id,language);

-- Common immutable version store; language is retained only for old versions as proof.
-- New versions in the eventual production migration have NULL legacy_language and is_archived = 0.
CREATE TEMP TABLE fg053_versions (
  id TEXT PRIMARY KEY NOT NULL,
  ai_identity_id TEXT NOT NULL,
  legacy_language TEXT CHECK(legacy_language IS NULL OR legacy_language IN ('pl','en')),
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0,1)),
  version_number INTEGER NOT NULL CHECK(version_number > 0),
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  estimated_tokens INTEGER NOT NULL CHECK(estimated_tokens >= 0),
  estimator_version TEXT NOT NULL CHECK(estimator_version = 'conservative-char-v1'),
  capacity_tokens_at_creation INTEGER NOT NULL CHECK(capacity_tokens_at_creation IN (512,1024,2048,4096,8192)),
  source_training_run_id TEXT,
  source_session_id TEXT,
  source_snapshot_json TEXT NOT NULL,
  lexicon_id TEXT,
  lexicon_version TEXT,
  previous_version_id TEXT,
  restored_from_version_id TEXT,
  created_at TEXT NOT NULL,
  CHECK(is_archived = 0 OR legacy_language IS NOT NULL)
);
CREATE UNIQUE INDEX temp.fg053_canonical_ordinal ON fg053_versions(ai_identity_id,version_number) WHERE is_archived = 0;
CREATE UNIQUE INDEX temp.fg053_archived_ordinal ON fg053_versions(ai_identity_id,legacy_language,version_number) WHERE is_archived = 1;
INSERT INTO fg053_versions
SELECT v.id, v.ai_identity_id, v.language, 1-d.selected, v.version_number, v.content, v.content_sha256,
  v.estimated_tokens, v.estimator_version, v.capacity_tokens_at_creation, v.source_training_run_id,
  v.source_session_id, v.source_snapshot_json, v.lexicon_id, v.lexicon_version, v.previous_version_id,
  v.restored_from_version_id, v.created_at
FROM main.field_guide_versions v JOIN fg053_decisions d ON d.aiIdentityId=v.ai_identity_id AND d.language=v.language;

CREATE TEMP TABLE fg053_activation_events (
  id TEXT PRIMARY KEY NOT NULL, ai_identity_id TEXT NOT NULL,
  legacy_language TEXT CHECK(legacy_language IS NULL OR legacy_language IN ('pl','en')),
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0,1)),
  from_version_id TEXT, to_version_id TEXT NOT NULL,
  activation_source TEXT NOT NULL CHECK(activation_source IN ('initial_version','legacy_profile_baseline','human_restore','training_reflection','dreaming')),
  created_at TEXT NOT NULL,
  CHECK(is_archived=0 OR legacy_language IS NOT NULL)
);
INSERT INTO fg053_activation_events
SELECT e.id,e.ai_identity_id,e.language,1-d.selected,e.from_version_id,e.to_version_id,e.activation_source,e.created_at
FROM main.field_guide_activation_events e JOIN fg053_decisions d ON d.aiIdentityId=e.ai_identity_id AND d.language=e.language;
CREATE TEMP TABLE fg053_legacy_baselines AS SELECT * FROM main.field_guide_legacy_baselines;
CREATE TEMP TABLE fg053_legacy_dreaming_pins AS SELECT * FROM main.dreaming_common_guides;

-- Guard equality in both directions. No hash or provenance rewriting is allowed.
CREATE TEMP VIEW fg053_original_versions AS SELECT id,ai_identity_id,legacy_language AS language,version_number,content,content_sha256,estimated_tokens,estimator_version,capacity_tokens_at_creation,source_training_run_id,source_session_id,source_snapshot_json,lexicon_id,lexicon_version,previous_version_id,restored_from_version_id,created_at FROM fg053_versions;
CREATE TEMP VIEW fg053_original_events AS SELECT id,ai_identity_id,legacy_language AS language,from_version_id,to_version_id,activation_source,created_at FROM fg053_activation_events;
CREATE TEMP VIEW fg053_original_settings AS SELECT ai_identity_id,language,capacity_tokens,active_version_id,updated_at FROM fg053_legacy_settings;
INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM main.field_guide_versions EXCEPT SELECT * FROM fg053_original_versions);
INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM fg053_original_versions EXCEPT SELECT * FROM main.field_guide_versions);
INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM main.field_guide_activation_events EXCEPT SELECT * FROM fg053_original_events);
INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM fg053_original_events EXCEPT SELECT * FROM main.field_guide_activation_events);
INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM main.field_guide_settings EXCEPT SELECT * FROM fg053_original_settings);
INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM fg053_original_settings EXCEPT SELECT * FROM main.field_guide_settings);
INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM main.field_guide_legacy_baselines EXCEPT SELECT * FROM fg053_legacy_baselines);
INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM fg053_legacy_baselines EXCEPT SELECT * FROM main.field_guide_legacy_baselines);
INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM main.dreaming_common_guides EXCEPT SELECT * FROM fg053_legacy_dreaming_pins);
INSERT INTO fg053_guard SELECT COUNT(*) FROM (SELECT * FROM fg053_legacy_dreaming_pins EXCEPT SELECT * FROM main.dreaming_common_guides);

-- Temp tables do not reference the main schema with foreign keys: assert relationships explicitly.
INSERT INTO fg053_guard SELECT COUNT(*) FROM fg053_settings s
LEFT JOIN fg053_versions v ON v.id=s.active_version_id
WHERE s.active_version_id IS NOT NULL AND (v.id IS NULL OR v.ai_identity_id<>s.ai_identity_id OR v.is_archived<>0 OR v.estimated_tokens>s.capacity_tokens);
INSERT INTO fg053_guard SELECT COUNT(*) FROM fg053_versions v
LEFT JOIN fg053_versions p ON p.id=v.previous_version_id
LEFT JOIN fg053_versions r ON r.id=v.restored_from_version_id
WHERE (v.previous_version_id IS NOT NULL AND (p.id IS NULL OR p.ai_identity_id<>v.ai_identity_id OR p.is_archived<>v.is_archived OR p.version_number>=v.version_number))
   OR (v.restored_from_version_id IS NOT NULL AND (r.id IS NULL OR r.ai_identity_id<>v.ai_identity_id OR r.is_archived<>v.is_archived OR r.version_number>=v.version_number));
INSERT INTO fg053_guard SELECT COUNT(*) FROM fg053_activation_events e
LEFT JOIN fg053_versions v ON v.id=e.to_version_id
LEFT JOIN fg053_versions p ON p.id=e.from_version_id
WHERE v.id IS NULL OR v.ai_identity_id<>e.ai_identity_id OR v.is_archived<>e.is_archived
   OR e.from_version_id IS NOT v.previous_version_id
   OR (e.from_version_id IS NOT NULL AND (p.id IS NULL OR p.ai_identity_id<>e.ai_identity_id OR p.is_archived<>e.is_archived));
INSERT INTO fg053_guard SELECT COUNT(*) FROM fg053_legacy_baselines b
LEFT JOIN fg053_versions v ON v.id=b.resolved_version_id
WHERE b.resolved_version_id IS NOT NULL AND (v.id IS NULL OR v.ai_identity_id IS NOT b.resolved_ai_identity_id OR v.legacy_language IS NOT b.resolved_language);
