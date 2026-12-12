//! Candidate fixed SQL mapping (generated).

pub(crate) const DREAMING_SINGLE_INSERT_RUN_02: &str = r#"INSERT INTO dreaming_runs (id, profile_id, viewer_id, revision, snapshot_json, snapshot_sha256, created_at, progress_json) SELECT $1,$2,$3,0,$4,$5,$6,$7 WHERE json_extract($4, '$.fieldGuideContractVersion') IS 2 ON CONFLICT(id) DO NOTHING /* field-guide-contract-2 */"#;

pub(crate) const DREAMING_SINGLE_UPDATE_RUN_02: &str = r#"UPDATE dreaming_runs SET revision = revision + 1, progress_json = $1 WHERE id = $2 AND profile_id = $3 AND viewer_id = $4 AND revision = $5 AND json_extract(snapshot_json, '$.version') = 1 AND EXISTS (SELECT 1 FROM profiles WHERE id = $3 AND archived_at IS NULL) AND (json_type(progress_json, '$.memoryConflict') IS NULL OR (json_extract(progress_json, '$.memoryConflict') IS json_extract($1, '$.memoryConflict') AND json_array_length(progress_json, '$.attempts') = json_array_length($1, '$.attempts'))) /* field-guide-contract-2 */"#;

pub(crate) const DREAMING_SINGLE_V2_UPDATE_RUN_02: &str = r#"UPDATE dreaming_runs SET revision = revision + 1, progress_json = $1
WHERE id = $2 AND profile_id = $3 AND viewer_id = $4 AND revision = $5
  AND json_extract(snapshot_json, '$.version') = 2
  AND (
    json_extract(snapshot_json, '$.preparation.resources.preparationProtocol') IS NOT 1
    OR json_array_length($1, '$.attempts') <= json_array_length(progress_json, '$.attempts')
    OR (json_extract(snapshot_json, '$.preparation.resources.consolidationProtocol') IS 1
      AND json_extract($1, '$.attempts[#-1].operation') IN ('field_guide', 'viewer_notes'))
    OR EXISTS (
      SELECT 1 FROM dreaming_memory_bases b
      LEFT JOIN field_guide_versions guide ON guide.id = b.guide_id
      LEFT JOIN ai_note_versions notes ON notes.id = b.notes_id
      WHERE b.run_id = $2
        AND EXISTS (SELECT 1 FROM dreaming_single_guide_live live WHERE live.run_id=b.run_id)
        AND b.guide_id IS json_extract(b.snapshot_json, '$.fieldGuideVersionId')
        AND b.notes_id IS json_extract(b.snapshot_json, '$.viewerNotesVersionId')
        AND b.guide_capacity = json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.capacityTokens')
        AND b.notes_capacity = json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.capacityTokens')
        AND (b.guide_id IS NULL OR (guide.content_sha256 = json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.sha256')
          AND guide.content = json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.content')))
        AND (b.notes_id IS NULL OR (notes.content_sha256 = json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.sha256')
          AND notes.content = json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.content')))
    )
  ) /* field-guide-contract-2 */"#;

pub(crate) const DREAMING_SINGLE_SETTLE_MEMORY_02: &str = r#"INSERT INTO dreaming_memory_settlements (run_id, stage, status, version_id, plan_json, created_at)
                SELECT b.run_id, $1,
                  CASE
                    WHEN b.stale THEN 'conflict'
                    WHEN json_extract($5, '$.mode') = 'preserve_exhausted' THEN 'preserved'
                    WHEN $4 IS NULL OR b.identical THEN 'no_change'
                    ELSE 'updated'
                  END,
                  CASE
                    WHEN b.stale THEN NULL
                    WHEN $4 IS NOT NULL AND NOT b.identical THEN $4
                    WHEN $1 = 'field_guide' THEN b.guide_id
                    ELSE b.notes_id
                  END,
                  $5, $6
                FROM (
                  SELECT m.*,
                    (
                      NOT EXISTS (SELECT 1 FROM dreaming_single_guide_live live WHERE live.run_id=m.run_id)
                      OR m.guide_id IS NOT json_extract($5, '$.expectedGuideId')
                      OR ($1 = 'viewer_notes' AND m.notes_id IS NOT json_extract($5, '$.expectedNotesId'))
                      OR (CASE WHEN $1 = 'field_guide' THEN m.guide_capacity ELSE m.notes_capacity END) != json_extract($5, '$.capacity')
                    ) AS stale,
                    EXISTS (
                      SELECT 1 FROM field_guide_versions g
                      WHERE $1 = 'field_guide' AND g.id = m.guide_id
                        AND g.content_sha256 = json_extract($5, '$.contentSha256')
                        AND g.content = json_extract($5, '$.content')
                      UNION ALL
                      SELECT 1 FROM ai_note_versions n
                      WHERE $1 = 'viewer_notes' AND n.id = m.notes_id
                        AND n.content_sha256 = json_extract($5, '$.contentSha256')
                        AND n.content = json_extract($5, '$.content')
                    ) AS identical
                  FROM dreaming_memory_bases m
                  WHERE m.run_id = $2 AND m.profile_id = $3 AND m.viewer_id = $7
                ) b
                WHERE NOT EXISTS (SELECT 1 FROM dreaming_memory_settlements WHERE run_id = b.run_id AND stage = $1) /* field-guide-contract-2 */"#;

pub(crate) const DREAMING_SINGLE_V2_SETTLE_02: &str = r#"INSERT INTO dreaming_hypothesis_settlements (run_id, run_revision, owner, owner_epoch, payload, payload_sha256, base_revision, base_sha256, result_revision, result_sha256, created_at) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11 FROM dreaming_runs WHERE id = $1 AND profile_id = $12 AND viewer_id = $13 AND json_extract(snapshot_json, '$.modelRoute') = $14 AND json_extract(snapshot_json, '$.language') = $15 /* field-guide-contract-2 */"#;

pub(crate) const DREAMING_SINGLE_V2_SETTLE_MEMORY_02: &str = r#"INSERT INTO dreaming_memory_settlements (run_id, stage, status, version_id, plan_json, created_at)
SELECT run_id, $2, CASE result_status WHEN 'skipped' THEN 'no_change' ELSE result_status END,
  CASE result_status WHEN 'updated' THEN $4 WHEN 'conflict' THEN NULL ELSE base_id END,
  json_set($3,
    '$.journal', CASE result_status WHEN 'updated' THEN json_extract($3, '$.journal') ELSE NULL END,
    '$.promotions', CASE result_status WHEN 'updated' THEN json_extract($3, '$.promotions') ELSE json_array() END,
    '$.result', json_object(
      'status', result_status,
      'versionId', CASE result_status WHEN 'updated' THEN $4 WHEN 'conflict' THEN NULL ELSE base_id END,
      'documentSha256', CASE result_status WHEN 'updated' THEN json_extract($3, '$.contentSha256') ELSE base_hash END,
      'journalSha256', CASE result_status WHEN 'updated' THEN json_extract($3, '$.journal.sha256') ELSE NULL END,
      'blockedPromotionKeys', json_extract($3, '$.blockedPromotionKeys'),
      'promotedKeys', json(CASE result_status WHEN 'updated' THEN
        (SELECT json_group_array(json_extract(p.value, '$.key')) FROM json_each($3, '$.promotions') p)
        ELSE '[]' END)
    )
  ), $5
FROM (
  SELECT b.run_id,
    CASE $2 WHEN 'field_guide' THEN b.expected_guide_id ELSE b.expected_notes_id END AS base_id,
    CASE $2 WHEN 'field_guide' THEN b.expected_guide_hash ELSE b.expected_notes_hash END AS base_hash,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM dreaming_v2_document_ready WHERE run_id = b.run_id)
        OR json_extract($3, '$.mode') = 'conflict' THEN 'conflict'
      WHEN json_extract($3, '$.mode') = 'skip' THEN 'skipped'
      WHEN json_extract($3, '$.mode') = 'preserve_exhausted' THEN 'preserved'
      WHEN json_type($3, '$.content') IS NOT 'text'
        OR json_extract($3, '$.contentSha256') IS CASE $2 WHEN 'field_guide' THEN b.expected_guide_hash ELSE b.expected_notes_hash END THEN 'no_change'
      ELSE 'updated'
    END AS result_status
  FROM dreaming_v2_document_state b WHERE b.run_id = $1 AND b.profile_id = $6 AND b.viewer_id = $7
) /* field-guide-contract-2 */"#;
