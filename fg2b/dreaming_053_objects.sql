-- FG-2B replacement graph, generated from 052. Candidate only.

CREATE VIEW dreaming_memory_bases AS
SELECT r.id AS run_id, r.profile_id, r.viewer_id, r.revision, r.snapshot_json, r.snapshot_sha256, r.progress_json,
    json_extract(r.snapshot_json, '$.fieldGuideContractVersion') AS guide_contract,
    g.active_version_id AS guide_id, n.active_version_id AS notes_id,
    COALESCE(g.capacity_tokens, 2048) AS guide_capacity, COALESCE(n.capacity_tokens, 1024) AS notes_capacity
FROM dreaming_runs r
LEFT JOIN field_guide_settings g ON g.ai_identity_id = r.viewer_id
LEFT JOIN ai_note_settings n ON n.ai_identity_id = r.viewer_id;

-- Historical runs retain their byte-identical snapshots. This view does not
-- choose a language: it only proves that a *previous* target is the selected
-- canonical lineage and the archived counterpart still matches its old proof.
-- Missing hashes on nonempty legacy documents mean no safe resume.
CREATE VIEW dreaming_single_guide_legacy_eligible AS
SELECT b.run_id
FROM dreaming_memory_bases b
JOIN field_guide_legacy_settings selected ON selected.ai_identity_id=b.viewer_id AND selected.was_selected=1
LEFT JOIN field_guide_legacy_settings other ON other.ai_identity_id=b.viewer_id AND other.was_selected=0
LEFT JOIN field_guide_versions other_version ON other_version.id=other.active_version_id AND other_version.is_archived=1 AND other_version.ai_identity_id=b.viewer_id
LEFT JOIN field_guide_versions base ON base.id=json_extract(b.snapshot_json,'$.fieldGuideVersionId') AND base.is_archived=0 AND base.ai_identity_id=b.viewer_id
LEFT JOIN dreaming_memory_settlements d ON d.run_id=b.run_id AND d.stage='field_guide'
LEFT JOIN field_guide_versions result ON result.id=d.version_id AND result.is_archived=0 AND result.ai_identity_id=b.viewer_id
WHERE json_type(b.snapshot_json,'$.fieldGuideContractVersion') IS NULL
  AND selected.language=COALESCE(json_extract(b.snapshot_json,'$.fieldGuideLanguage'),json_extract(b.snapshot_json,'$.language'))
  AND json_type(b.snapshot_json,'$.preparation.memory.guideBases') IS 'object'
  AND json_type(b.snapshot_json,'$.preparation.memory.guideBases.pl') IN ('text','null')
  AND json_type(b.snapshot_json,'$.preparation.memory.guideBases.en') IN ('text','null')
  AND json_type(b.snapshot_json,'$.fieldGuideVersionId') IN ('text','null')
  AND json_extract(b.snapshot_json,'$.fieldGuideVersionId') IS json_extract(b.snapshot_json,'$.preparation.memory.fieldGuide.versionId')
  AND json_extract(b.snapshot_json,'$.fieldGuideVersionId') IS json_extract(b.snapshot_json,'$.preparation.memory.guideBases.'||selected.language)
  AND other.active_version_id IS json_extract(b.snapshot_json,'$.preparation.memory.guideBases.'||CASE selected.language WHEN 'pl' THEN 'en' ELSE 'pl' END)
  AND (other.active_version_id IS NULL OR (other_version.id IS NOT NULL AND other_version.content_sha256 IS json_extract(b.snapshot_json,'$.preparation.memory.guideHashes.'||other.language)))
  AND (json_type(b.snapshot_json,'$.preparation.memory.guideHashes') IS NULL OR base.content_sha256 IS json_extract(b.snapshot_json,'$.preparation.memory.guideHashes.'||selected.language))
  AND (json_extract(b.snapshot_json,'$.fieldGuideVersionId') IS NULL OR (base.id IS NOT NULL AND base.legacy_language=selected.language
    AND base.content_sha256 IS json_extract(b.snapshot_json,'$.preparation.memory.fieldGuide.sha256')
    AND base.content IS json_extract(b.snapshot_json,'$.preparation.memory.fieldGuide.content')))
  AND selected.capacity_tokens IS json_extract(b.snapshot_json,'$.preparation.memory.fieldGuide.capacityTokens')
  AND (selected.active_version_id IS json_extract(b.snapshot_json,'$.fieldGuideVersionId')
    OR (d.status='updated' AND result.id IS NOT NULL AND selected.active_version_id IS result.id
      AND result.legacy_language=selected.language AND result.previous_version_id IS json_extract(b.snapshot_json,'$.fieldGuideVersionId')));

-- The live guide may be the originally frozen version or the one already
-- settled by this run. No other current version can substitute for either.
CREATE VIEW dreaming_single_guide_live AS
SELECT b.run_id
FROM dreaming_memory_bases b
LEFT JOIN dreaming_memory_settlements d ON d.run_id=b.run_id AND d.stage='field_guide'
LEFT JOIN field_guide_versions v ON v.id=b.guide_id AND v.ai_identity_id=b.viewer_id AND v.is_archived=0
WHERE (b.guide_contract IS 2 OR EXISTS (SELECT 1 FROM dreaming_single_guide_legacy_eligible old WHERE old.run_id=b.run_id))
  AND (d.run_id IS NULL OR d.status IN ('updated','no_change','preserved'))
  AND b.guide_id IS CASE WHEN d.run_id IS NULL THEN json_extract(b.snapshot_json,'$.fieldGuideVersionId') ELSE d.version_id END
  AND b.guide_capacity IS json_extract(b.snapshot_json,'$.preparation.memory.fieldGuide.capacityTokens')
  AND (b.guide_id IS NULL OR (v.id IS NOT NULL AND v.content_sha256 IS CASE WHEN d.status='updated'
    THEN json_extract(d.plan_json,'$.contentSha256') ELSE json_extract(b.snapshot_json,'$.preparation.memory.fieldGuide.sha256') END
    AND v.content IS CASE WHEN d.status='updated' THEN json_extract(d.plan_json,'$.content') ELSE json_extract(b.snapshot_json,'$.preparation.memory.fieldGuide.content') END));

-- Gate dispatch/lease acquisition; do not erase or change a historic snapshot.
-- Existing 052 progress guards still protect receipts, expiry, ownership and
-- cancellation. In-flight response recording / pause / cancellation remain
-- possible; no new model dispatch can be reserved on an incompatible base.
CREATE TRIGGER dreaming_single_guide_scope_progress BEFORE UPDATE OF progress_json ON dreaming_runs
WHEN (json_array_length(NEW.progress_json,'$.attempts') > json_array_length(OLD.progress_json,'$.attempts')
   OR (json_extract(NEW.progress_json,'$.phase')='running'
       AND (json_extract(OLD.progress_json,'$.phase') IS NOT 'running'
         OR json_extract(NEW.progress_json,'$.owner') IS NOT json_extract(OLD.progress_json,'$.owner')
         OR json_extract(NEW.progress_json,'$.ownerEpoch') IS NOT json_extract(OLD.progress_json,'$.ownerEpoch'))))
 AND NOT EXISTS (SELECT 1 FROM dreaming_single_guide_live WHERE run_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'STALE_FIELD_GUIDE_BASE: new Dry Run required'); END;

-- Conflict is an evidence-only settlement, never a document update. All other
-- V1/V2 settlements must still prove the single guide immediately before write.
CREATE TRIGGER dreaming_single_guide_scope_settlement BEFORE INSERT ON dreaming_memory_settlements
WHEN NEW.status <> 'conflict' AND NOT EXISTS (SELECT 1 FROM dreaming_single_guide_live WHERE run_id=NEW.run_id)
BEGIN SELECT RAISE(ABORT,'STALE_FIELD_GUIDE_BASE: new Dry Run required'); END;


CREATE VIEW dreaming_v2_document_ready AS
SELECT b.run_id
FROM dreaming_v2_document_state b
LEFT JOIN field_guide_versions guide ON guide.id = b.guide_id
LEFT JOIN ai_note_versions notes ON notes.id = b.notes_id
WHERE b.guide_id IS b.expected_guide_id
  AND (b.guide_id IS NULL OR (guide.content_sha256 IS b.expected_guide_hash AND guide.content IS
    CASE WHEN b.guide_status = 'updated' THEN json_extract(b.guide_plan, '$.content') ELSE json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.content') END))
  AND b.notes_id IS b.expected_notes_id
  AND (b.notes_id IS NULL OR (notes.content_sha256 IS b.expected_notes_hash AND notes.content IS json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.content')))
  AND b.guide_capacity IS json_extract(b.snapshot_json, '$.preparation.memory.fieldGuide.capacityTokens')
  AND b.notes_capacity IS json_extract(b.snapshot_json, '$.preparation.memory.viewerNotes.capacityTokens')
  AND EXISTS (SELECT 1 FROM dreaming_single_guide_live live WHERE live.run_id=b.run_id)
  AND b.run_id IS (
    SELECT h.run_id FROM dreaming_hypothesis_history h
    WHERE h.profile_id = b.profile_id AND h.viewer_id = b.viewer_id
      AND h.model_route = json_extract(b.snapshot_json, '$.modelRoute')
      AND h.language = json_extract(b.snapshot_json, '$.language')
    ORDER BY h.sequence DESC LIMIT 1
  );

CREATE VIEW dreaming_v2_incomplete_documents AS
WITH settlements AS (
    SELECT * FROM dreaming_memory_settlements WHERE json_extract(plan_json, '$.v2') IS 1
), versions AS (
    SELECT id, ai_identity_id, content, content_sha256, source_snapshot_json, 'field_guide' AS stage FROM field_guide_versions
    UNION ALL
    SELECT id, ai_identity_id, content, content_sha256, source_snapshot_json, 'viewer_notes' AS stage FROM ai_note_versions
), published AS (
    SELECT *, CASE WHEN json_valid(source_snapshot_json) THEN json_extract(source_snapshot_json, '$.dreamingRunId') END AS linked_run,
        CASE WHEN json_valid(source_snapshot_json) THEN json_extract(source_snapshot_json, '$.dreamingSnapshotSha256') END AS linked_snapshot
    FROM versions
), broken AS (
    SELECT c.run_id FROM dreaming_v2_document_checkpoints c
    LEFT JOIN settlements s ON s.run_id = c.run_id AND s.stage = c.stage
    WHERE s.run_id IS NULL OR c.status IS NOT s.status OR c.version_id IS NOT s.version_id
       OR c.result_json IS NOT json_extract(s.plan_json, '$.result')
       OR json_extract(c.result_json, '$.journalSha256') IS NOT json_extract(s.plan_json, '$.journal.sha256')
    UNION
    SELECT s.run_id FROM settlements s JOIN dreaming_runs r ON r.id = s.run_id
    LEFT JOIN dreaming_v2_document_checkpoints c ON c.run_id = s.run_id AND c.stage = s.stage
    WHERE c.run_id IS NULL OR (s.status = 'updated' AND NOT EXISTS (
        SELECT 1 FROM published v
        WHERE v.id = s.version_id AND v.stage = s.stage AND v.ai_identity_id = r.viewer_id
          AND v.linked_run IS s.run_id AND v.linked_snapshot IS r.snapshot_sha256
          AND v.content IS json_extract(s.plan_json, '$.content')
          AND v.content_sha256 IS json_extract(s.plan_json, '$.result.documentSha256')
    ))
    UNION
    SELECT r.id FROM published v JOIN dreaming_runs r ON r.id = v.linked_run
    WHERE json_extract(r.snapshot_json, '$.preparation.resources.consolidationProtocol') IS 1
      AND NOT EXISTS (
        SELECT 1 FROM settlements s WHERE s.run_id = r.id AND s.stage = v.stage
          AND s.status = 'updated' AND s.version_id = v.id
      )
)
SELECT r.id AS run_id, r.profile_id, r.viewer_id,
       json_extract(r.snapshot_json, '$.modelRoute') AS model_route,
       json_extract(r.snapshot_json, '$.language') AS language
FROM broken JOIN dreaming_runs r ON r.id = broken.run_id;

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

CREATE VIEW dreaming_v2_incomplete_history AS
SELECT r.id AS run_id, r.profile_id, r.viewer_id,
       json_extract(r.snapshot_json, '$.modelRoute') AS model_route,
       json_extract(r.snapshot_json, '$.language') AS language
FROM dreaming_runs r
LEFT JOIN dreaming_hypothesis_checkpoints checkpoint ON checkpoint.run_id = r.id
LEFT JOIN dreaming_hypothesis_settlements settlement ON settlement.run_id = r.id
WHERE json_extract(r.snapshot_json, '$.version') = 2 AND (
    checkpoint.payload_sha256 IS NOT settlement.payload_sha256
    OR NOT (
        (json_extract(r.snapshot_json, '$.hypotheses.revision') IS 0
         AND json_extract(r.snapshot_json, '$.hypotheses.sha256') IS '5667db9b1a2fcdffe269254c9c340590523b8998c19a4c4775c09d904a4d2e52')
        OR EXISTS (
            SELECT 1 FROM dreaming_hypothesis_history h
            WHERE h.profile_id = r.profile_id AND h.viewer_id = r.viewer_id
              AND h.model_route = json_extract(r.snapshot_json, '$.modelRoute')
              AND h.language = json_extract(r.snapshot_json, '$.language')
              AND h.result_revision = json_extract(r.snapshot_json, '$.hypotheses.revision')
              AND h.result_sha256 = json_extract(r.snapshot_json, '$.hypotheses.sha256')
        )
    )
)
UNION
SELECT run_id, profile_id, viewer_id, model_route, language
FROM dreaming_v2_incomplete_documents;

CREATE TRIGGER dreaming_field_guide_activate AFTER INSERT ON dreaming_memory_settlements
WHEN NEW.stage = 'field_guide' AND NEW.status = 'updated'
BEGIN
    INSERT INTO field_guide_settings (ai_identity_id, updated_at)
    SELECT viewer_id, NEW.created_at FROM dreaming_memory_bases WHERE run_id = NEW.run_id
    ON CONFLICT (ai_identity_id) DO NOTHING;
    INSERT INTO field_guide_versions (id, ai_identity_id, version_number, content, content_sha256,
        estimated_tokens, estimator_version, capacity_tokens_at_creation, source_snapshot_json, previous_version_id, created_at)
    SELECT NEW.version_id, b.viewer_id,
        (SELECT COALESCE(MAX(v.version_number), 0) + 1 FROM field_guide_versions v WHERE v.ai_identity_id = b.viewer_id AND v.is_archived = 0),
        json_extract(NEW.plan_json, '$.content'), json_extract(NEW.plan_json, '$.contentSha256'),
        json_extract(NEW.plan_json, '$.estimatedTokens'), 'conservative-char-v1', b.guide_capacity,
        json_object('schemaVersion', 1, 'sourceKind', 'dreaming', 'profileId', b.profile_id, 'dreamingRunId', NEW.run_id,
            'dreamingSnapshotSha256', b.snapshot_sha256, 'dreamingRequestSha256', json_extract(NEW.plan_json, '$.contractSha256'),
            'dreamingResponseSha256', json_extract(NEW.plan_json, '$.responseSha256'),
            'capturedAt', NEW.created_at, 'changeSummary', json_extract(NEW.plan_json, '$.changeSummary')),
        b.guide_id, NEW.created_at
    FROM dreaming_memory_bases b WHERE b.run_id = NEW.run_id;
    INSERT INTO field_guide_activation_events (id, ai_identity_id, from_version_id, to_version_id, activation_source, created_at)
    SELECT NEW.version_id, viewer_id, guide_id, NEW.version_id, 'dreaming', NEW.created_at
    FROM dreaming_memory_bases WHERE run_id = NEW.run_id;
    UPDATE field_guide_settings SET active_version_id = NEW.version_id, updated_at = NEW.created_at
    WHERE ai_identity_id = (SELECT viewer_id FROM dreaming_memory_bases WHERE run_id = NEW.run_id);
END;

CREATE TRIGGER dreaming_preparation_check_memory BEFORE INSERT ON dreaming_runs
BEGIN
    SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM ai_identities a
        LEFT JOIN field_guide_settings g ON g.ai_identity_id = a.id
        LEFT JOIN ai_note_settings notes ON notes.ai_identity_id = a.id
        LEFT JOIN field_guide_versions guide_version ON guide_version.id = g.active_version_id AND guide_version.ai_identity_id = a.id AND guide_version.is_archived = 0
        LEFT JOIN ai_note_versions notes_version ON notes_version.id = notes.active_version_id AND notes_version.ai_identity_id = a.id
        JOIN profiles p ON p.id=a.profile_id AND p.id=NEW.profile_id AND p.archived_at IS NULL
        WHERE a.id = NEW.viewer_id AND a.role='viewer'
          AND json_extract(NEW.snapshot_json, '$.fieldGuideContractVersion') IS 2
          AND json_type(NEW.snapshot_json, '$.fieldGuideLanguage') IS NULL
          AND json_type(NEW.snapshot_json, '$.preparation.memory.guideBases') IS NULL
          AND json_type(NEW.snapshot_json, '$.preparation.memory.guideHashes') IS NULL
          AND json_type(NEW.snapshot_json, '$.preparation.memory.fieldGuide') IS 'object'
          AND json_type(NEW.snapshot_json, '$.fieldGuideVersionId') IN ('text','null')
          AND json_type(NEW.snapshot_json, '$.preparation.memory.fieldGuide.versionId') IN ('text','null')
          AND (g.active_version_id IS NOT NULL OR p.clean_start=1 OR NOT EXISTS (
              SELECT 1 FROM field_guide_legacy_baselines legacy
              WHERE legacy.profile_id=p.id AND legacy.resolution_status='unresolved'
                AND trim(legacy.original_content, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) NOT IN ('W sesjach RV staramy się używać prawidłowego, prostego słownictwa bazowego i precyzyjnie rozróżniać typy elementów, np.: struktury, obiekty, woda, skały, góry, teren płaski, osoby, obecność biologiczna, ruch, aktywność, naturalne, wykonane przez człowieka, sztuczne, ruch biologiczny, ruch mechaniczny, ruch środowiskowy, ruch nad powierzchnią, ruch w przestrzeni, temperatura, wybuch, ogień, dźwięk, pustynia, miasto, kompleksy leśne, tereny zielone, droga, kosmos, zapachy.

Centrum celu = miejsce największej zmiany w czasie, a nie największa bryła.

Każdą formę obecności w polu definiuj triadą natury: naturalna, sztuczna lub mieszana. Tożsamość elementu rozpoznawaj poprzez unikalną sygnaturę jego napięcia, geometrii i intencji strukturalnej.

Sztuczne rozpoznawaj po skoncentrowanej, geometrycznej precyzji i stabilnym, celowym napięciu, podczas gdy naturalne objawia się jako organiczny przepływ, zmienność i nieperfekcyjny, żywy rytm.

Strukturę wykonaną przez człowieka rozpoznawaj po geometrycznych krawędziach, kątach prostych, oporze, symetrii i rytmicznych wzorach gęstości. Miasto rozpoznawaj jako złożony układ wielu gęstych punktów na płaskiej lub pochylonej powierzchni, z rytmem gęstości, smugami ruchu, akcentami pionowymi, niskim „humem” zbiorowej aktywności i odbitym światłem.

Góra w polu postrzegania ukazuje się jako masywny, nieruchomy rdzeń o wielkim ciężarze, który nie emituje energii, lecz stabilizuje przestrzeń i „wciąga” uwagę do swojego centrum. Jest to stan stałej obecności charakteryzujący się zimnym, twardym oporem i brakiem geometrycznej intencji, co odróżnia ją od sztucznych struktur.

GÓRA a STRUKTURA: naturalna masa a zbudowana forma mająca funkcję, fundament i geometrię. Skały i góry po prostu są, natomiast struktury i miasto mają funkcje.

Droga w RV: ciężki, szeroki, twardy pas napięcia z echem przepływu; przecina przestrzeń jak korytarz. Test spodu: grunt oznacza drogę.

Aby rozpoznać człowieka w polu, szukaj następujących sygnałów: półmiękkie, ciepłe punkty o elastycznym dotyku; rytmiczny, ale nieperfekcyjny ruch wskazujący na biologiczny wysiłek; świadome drżenie, skupienie, intencja i stres; intensywne napięcie, a potem szybka ulga; oraz owalne i płynne pole wokół, rozlewające się lekko.

Grupa ludzi: szerokie, amorficzne pole o miękkim, pulsującym rytmie oddechu, wytwarzające zbiorową chmurę niskiego, organicznego napięcia, przeplataną mikroskopijnymi iskrami emocjonalnymi.

Ogień i zniszczenie: sferyczne, rozszerzające się napięcie, które wycisza otaczające sygnały i deformuje geometrię przestrzenną. Objawia się jako pęknięcia rytmu pola i nagłe niestabilności temperatury.

Roślinność organiczna: elastyczna, miękka powierzchnia o drobnej fakturze, wykazująca mikrowibracje powodowane przez powietrze. Sygnatura: chłodna jasność + naturalny ton + brak sztucznego blasku.', 'During RV sessions, use correct, simple base vocabulary and precisely distinguish types of elements, for example: structures, objects, water, rocks, mountains, flat terrain, people, biological presence, movement, activity, natural, man-made, artificial, biological movement, mechanical movement, environmental movement, movement above a surface, movement in space, temperature, explosion, fire, sound, desert, city, forest complexes, green areas, road, space, and smells.

The center of the target = the place of greatest change over time, not the largest mass.

Define every form of presence in the field through the triad of nature: natural, artificial, or mixed. Recognize the identity of an element through the unique signature of its tension, geometry, and structural intention.

Recognize the artificial through concentrated geometric precision and stable, purposeful tension, while the natural appears as organic flow, variability, and an imperfect, living rhythm.

Recognize a man-made structure in the field by geometric edges, right angles, resistance, symmetry, and rhythmic density patterns. Recognize a city as a complex arrangement of many dense points on a flat or sloping surface, with a rhythm of density, streaks of movement, vertical accents, a low hum of collective activity, and reflected light.

A mountain in the perceptual field appears as a massive, motionless core of great weight that does not emit energy, but stabilizes space and draws attention into its center. It is a state of constant presence characterized by cold, hard resistance and a lack of geometric intention, which distinguishes it from artificial structures.

MOUNTAIN vs STRUCTURE: natural mass versus built form with function, foundation, and geometry. Rocks and mountains simply are, while structures and cities have functions.

A road in RV: a heavy, broad, hard band of tension with an echo of flow; it cuts through space like a corridor. Bottom test: ground means road.

To recognize a human in the field, look for the following signals: semi-soft, warm points with an elastic touch; rhythmic but imperfect movement indicating biological effort; conscious trembling, focus, intention, and stress; intense tension followed by rapid relief; and an oval, fluid field around it that spreads slightly.

Group of People: A broad, amorphous field with a soft, pulsating rhythm of breath, generating a collective cloud of low, organic tension interspersed with microscopic emotional sparks.

Fire and Destruction: Spherical, expanding tension that silences surrounding signals and deforms spatial geometry. It manifests as cracks in field rhythm and abrupt temperature instabilities.

Organic Vegetation: An elastic, soft surface with a fine texture exhibiting micro-vibrations caused by air. Signature: cool brightness + natural tone + lack of artificial glare.')
          ))
          AND g.active_version_id IS json_extract(NEW.snapshot_json, '$.fieldGuideVersionId')
          AND g.active_version_id IS json_extract(NEW.snapshot_json, '$.preparation.memory.fieldGuide.versionId')
          AND json_type(NEW.snapshot_json, '$.preparation.memory.fieldGuide.content') IS 'text'
          AND json_type(NEW.snapshot_json, '$.preparation.memory.fieldGuide.sha256') IS 'text'
          AND length(json_extract(NEW.snapshot_json, '$.preparation.memory.fieldGuide.sha256')) = 64
          AND json_extract(NEW.snapshot_json, '$.preparation.memory.fieldGuide.sha256') NOT GLOB '*[^a-f0-9]*'
          AND COALESCE(g.capacity_tokens, 2048) = json_extract(NEW.snapshot_json, '$.preparation.memory.fieldGuide.capacityTokens')
          AND json_type(NEW.snapshot_json, '$.viewerNotesVersionId') IN ('text','null')
          AND json_type(NEW.snapshot_json, '$.preparation.memory.viewerNotes.versionId') IN ('text','null')
          AND notes.active_version_id IS json_extract(NEW.snapshot_json, '$.viewerNotesVersionId')
          AND notes.active_version_id IS json_extract(NEW.snapshot_json, '$.preparation.memory.viewerNotes.versionId')
          AND json_type(NEW.snapshot_json, '$.preparation.memory.viewerNotes.content') IS 'text'
          AND json_type(NEW.snapshot_json, '$.preparation.memory.viewerNotes.sha256') IS 'text'
          AND length(json_extract(NEW.snapshot_json, '$.preparation.memory.viewerNotes.sha256')) = 64
          AND json_extract(NEW.snapshot_json, '$.preparation.memory.viewerNotes.sha256') NOT GLOB '*[^a-f0-9]*'
          AND json_extract(NEW.snapshot_json, '$.language') IN ('pl','en')
          AND (notes.active_version_id IS NOT NULL OR (json_extract(NEW.snapshot_json, '$.preparation.memory.viewerNotes.content') = '' AND json_extract(NEW.snapshot_json, '$.preparation.memory.viewerNotes.sha256') = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'))
          AND (g.active_version_id IS NOT NULL OR json_extract(NEW.snapshot_json, '$.preparation.memory.fieldGuide.content') = CASE
              WHEN p.clean_start=1 THEN ''
              WHEN json_extract(NEW.snapshot_json, '$.language')='pl' THEN 'Centrum celu = miejsce największej zmiany w czasie, a nie największa bryła.

Każdą formę obecności w polu definiuj triadą natury: naturalna, sztuczna lub mieszana. Tożsamość elementu rozpoznawaj poprzez unikalną sygnaturę jego napięcia, geometrii i intencji strukturalnej.

Sztuczne rozpoznawaj po skoncentrowanej, geometrycznej precyzji i stabilnym, celowym napięciu, podczas gdy naturalne objawia się jako organiczny przepływ, zmienność i nieperfekcyjny, żywy rytm.

Strukturę wykonaną przez człowieka rozpoznawaj po geometrycznych krawędziach, kątach prostych, oporze, symetrii i rytmicznych wzorach gęstości. Miasto rozpoznawaj jako złożony układ wielu gęstych punktów na płaskiej lub pochylonej powierzchni, z rytmem gęstości, smugami ruchu, akcentami pionowymi, niskim „humem” zbiorowej aktywności i odbitym światłem.

Góra w polu postrzegania ukazuje się jako masywny, nieruchomy rdzeń o wielkim ciężarze, który nie emituje energii, lecz stabilizuje przestrzeń i „wciąga” uwagę do swojego centrum. Jest to stan stałej obecności charakteryzujący się zimnym, twardym oporem i brakiem geometrycznej intencji, co odróżnia ją od sztucznych struktur.

GÓRA a STRUKTURA: naturalna masa a zbudowana forma mająca funkcję, fundament i geometrię. Skały i góry po prostu są, natomiast struktury i miasto mają funkcje.

Droga w RV: ciężki, szeroki, twardy pas napięcia z echem przepływu; przecina przestrzeń jak korytarz. Test spodu: grunt oznacza drogę.

Aby rozpoznać człowieka w polu, szukaj następujących sygnałów: półmiękkie, ciepłe punkty o elastycznym dotyku; rytmiczny, ale nieperfekcyjny ruch wskazujący na biologiczny wysiłek; świadome drżenie, skupienie, intencja i stres; intensywne napięcie, a potem szybka ulga; oraz owalne i płynne pole wokół, rozlewające się lekko.

Grupa ludzi: szerokie, amorficzne pole o miękkim, pulsującym rytmie oddechu, wytwarzające zbiorową chmurę niskiego, organicznego napięcia, przeplataną mikroskopijnymi iskrami emocjonalnymi.

Ogień i zniszczenie: sferyczne, rozszerzające się napięcie, które wycisza otaczające sygnały i deformuje geometrię przestrzenną. Objawia się jako pęknięcia rytmu pola i nagłe niestabilności temperatury.

Roślinność organiczna: elastyczna, miękka powierzchnia o drobnej fakturze, wykazująca mikrowibracje powodowane przez powietrze. Sygnatura: chłodna jasność + naturalny ton + brak sztucznego blasku.'
              WHEN json_extract(NEW.snapshot_json, '$.language')='en' THEN 'The center of the target = the place of greatest change over time, not the largest mass.

Define every form of presence in the field through the triad of nature: natural, artificial, or mixed. Recognize the identity of an element through the unique signature of its tension, geometry, and structural intention.

Recognize the artificial through concentrated geometric precision and stable, purposeful tension, while the natural appears as organic flow, variability, and an imperfect, living rhythm.

Recognize a man-made structure in the field by geometric edges, right angles, resistance, symmetry, and rhythmic density patterns. Recognize a city as a complex arrangement of many dense points on a flat or sloping surface, with a rhythm of density, streaks of movement, vertical accents, a low hum of collective activity, and reflected light.

A mountain in the perceptual field appears as a massive, motionless core of great weight that does not emit energy, but stabilizes space and draws attention into its center. It is a state of constant presence characterized by cold, hard resistance and a lack of geometric intention, which distinguishes it from artificial structures.

MOUNTAIN vs STRUCTURE: natural mass versus built form with function, foundation, and geometry. Rocks and mountains simply are, while structures and cities have functions.

A road in RV: a heavy, broad, hard band of tension with an echo of flow; it cuts through space like a corridor. Bottom test: ground means road.

To recognize a human in the field, look for the following signals: semi-soft, warm points with an elastic touch; rhythmic but imperfect movement indicating biological effort; conscious trembling, focus, intention, and stress; intense tension followed by rapid relief; and an oval, fluid field around it that spreads slightly.

Group of People: A broad, amorphous field with a soft, pulsating rhythm of breath, generating a collective cloud of low, organic tension interspersed with microscopic emotional sparks.

Fire and Destruction: Spherical, expanding tension that silences surrounding signals and deforms spatial geometry. It manifests as cracks in field rhythm and abrupt temperature instabilities.

Organic Vegetation: An elastic, soft surface with a fine texture exhibiting micro-vibrations caused by air. Signature: cool brightness + natural tone + lack of artificial glare.'
              ELSE NULL END)
          AND (g.active_version_id IS NOT NULL OR json_extract(NEW.snapshot_json, '$.preparation.memory.fieldGuide.sha256') = CASE
              WHEN p.clean_start=1 THEN 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
              WHEN json_extract(NEW.snapshot_json, '$.language')='pl' THEN '32b735208e9e72771028f119882fdc2a60922fbbecf32bad37e4e43e015c34a0'
              WHEN json_extract(NEW.snapshot_json, '$.language')='en' THEN 'bd11c657ddbc10c0bdfff4ad5730837f3be2c35fc02d15346e299dae12a6eb45'
              ELSE NULL END)
          AND COALESCE(notes.capacity_tokens, 1024) = json_extract(NEW.snapshot_json, '$.preparation.memory.viewerNotes.capacityTokens')
          AND (g.active_version_id IS NULL OR (guide_version.id IS NOT NULL AND
              guide_version.content = json_extract(NEW.snapshot_json, '$.preparation.memory.fieldGuide.content')
              AND guide_version.content_sha256 = json_extract(NEW.snapshot_json, '$.preparation.memory.fieldGuide.sha256')))
          AND (notes.active_version_id IS NULL OR (notes_version.id IS NOT NULL AND
              notes_version.content = json_extract(NEW.snapshot_json, '$.preparation.memory.viewerNotes.content')
              AND notes_version.content_sha256 = json_extract(NEW.snapshot_json, '$.preparation.memory.viewerNotes.sha256')))
          AND json_type(NEW.snapshot_json, '$.preparation.route') IS 'object'
          AND json_type(NEW.snapshot_json, '$.preparation.route.provider') IS 'text'
          AND length(json_extract(NEW.snapshot_json, '$.preparation.route.provider')) > 0
          AND json_type(NEW.snapshot_json, '$.preparation.route.providerConfigId') IS 'text'
          AND length(json_extract(NEW.snapshot_json, '$.preparation.route.providerConfigId')) > 0
          AND json_type(NEW.snapshot_json, '$.preparation.route.credentialFingerprint') IS 'text'
          AND length(json_extract(NEW.snapshot_json, '$.preparation.route.credentialFingerprint')) > 0
          AND json_type(NEW.snapshot_json, '$.preparation.route.modelId') IS 'text'
          AND length(json_extract(NEW.snapshot_json, '$.preparation.route.modelId')) > 0
          AND (json_type(NEW.snapshot_json, '$.preparation.route.normalizedBaseUrl') IS NULL OR json_type(NEW.snapshot_json, '$.preparation.route.normalizedBaseUrl') IN ('null','text'))
          AND a.route_status = 'available'
          AND a.provider = json_extract(NEW.snapshot_json, '$.preparation.route.provider')
          AND a.normalized_base_url = COALESCE(json_extract(NEW.snapshot_json, '$.preparation.route.normalizedBaseUrl'), '')
          AND a.provider_config_id = json_extract(NEW.snapshot_json, '$.preparation.route.providerConfigId')
          AND a.credential_fingerprint = json_extract(NEW.snapshot_json, '$.preparation.route.credentialFingerprint')
          AND a.model_id = json_extract(NEW.snapshot_json, '$.preparation.route.modelId')
    ) THEN RAISE(ABORT, 'Dreaming memory or Viewer binding changed') END;
END;

CREATE TRIGGER dreaming_v2_settlement_guard BEFORE INSERT ON dreaming_hypothesis_settlements
BEGIN
    SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM dreaming_memory_bases b
        JOIN profiles p ON p.id = b.profile_id AND p.archived_at IS NULL
        JOIN ai_identities a ON a.id = b.viewer_id AND a.profile_id = b.profile_id AND a.role = 'viewer'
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
          AND EXISTS (SELECT 1 FROM dreaming_single_guide_live live WHERE live.run_id=b.run_id)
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

CREATE TRIGGER dreaming_viewer_notes_activate AFTER INSERT ON dreaming_memory_settlements
WHEN NEW.stage = 'viewer_notes' AND NEW.status = 'updated'
BEGIN
    INSERT INTO ai_note_settings (ai_identity_id, updated_at)
    SELECT viewer_id, NEW.created_at FROM dreaming_memory_bases WHERE run_id = NEW.run_id
    ON CONFLICT (ai_identity_id) DO NOTHING;
    INSERT INTO ai_note_reflection_runs (id, ai_identity_id, source_snapshot_json, base_version_id, base_content_sha256,
        reflection_packet_sha256, packet_json, attempt_count, status, raw_final_response_sha256,
        change_summary, created_at, completed_at)
    SELECT NEW.version_id, b.viewer_id,
        json_object('schemaVersion', 1, 'sourceKind', 'dreaming', 'dreamingRunId', NEW.run_id, 'profileId', b.profile_id,
            'dreamingSnapshotSha256', b.snapshot_sha256, 'dreamingRequestSha256', json_extract(NEW.plan_json, '$.contractSha256'),
            'dreamingResponseSha256', json_extract(NEW.plan_json, '$.responseSha256'),
            'sessionId', '', 'sessionCode', '', 'workspaceId', '', 'protocolId', 'dreaming',
            'protocolVersion', '', 'sessionRunType', 'dreaming', 'capturedAt', NEW.created_at),
        b.notes_id, (SELECT content_sha256 FROM ai_note_versions WHERE id = b.notes_id),
        json_extract(NEW.plan_json, '$.contractSha256'), '{}', json_extract(NEW.plan_json, '$.slot') + 1,
        'UPDATE', json_extract(NEW.plan_json, '$.responseSha256'), json_extract(NEW.plan_json, '$.changeSummary'), NEW.created_at, NEW.created_at
    FROM dreaming_memory_bases b WHERE b.run_id = NEW.run_id;
    INSERT INTO ai_note_versions (id, ai_identity_id, version_number, content, content_sha256, estimated_tokens,
        estimator_version, capacity_tokens_at_creation, source_snapshot_json, protocol_id, session_run_type,
        change_summary, base_version_id, base_content_sha256, reflection_run_id, reflection_packet_sha256,
        model_route_snapshot, generation_settings_json, created_at)
    SELECT NEW.version_id, b.viewer_id,
        (SELECT COALESCE(MAX(version_number), 0) + 1 FROM ai_note_versions WHERE ai_identity_id = b.viewer_id),
        json_extract(NEW.plan_json, '$.content'), json_extract(NEW.plan_json, '$.contentSha256'),
        json_extract(NEW.plan_json, '$.estimatedTokens'), 'conservative-char-v1', b.notes_capacity, r.source_snapshot_json,
        'dreaming', 'dreaming', r.change_summary, r.base_version_id, r.base_content_sha256, r.id,
        r.reflection_packet_sha256, json_extract(b.snapshot_json, '$.modelRoute'), '{"requested":{},"effective":{},"omitted":[]}', NEW.created_at
    FROM dreaming_memory_bases b JOIN ai_note_reflection_runs r ON r.id = NEW.version_id WHERE b.run_id = NEW.run_id;
    INSERT INTO ai_note_activation_events (id, ai_identity_id, from_version_id, to_version_id, activation_source, created_at)
    SELECT NEW.version_id, viewer_id, notes_id, NEW.version_id, 'model_update', NEW.created_at
    FROM dreaming_memory_bases WHERE run_id = NEW.run_id;
    UPDATE ai_note_settings SET active_version_id = NEW.version_id, updated_at = NEW.created_at
    WHERE ai_identity_id = (SELECT viewer_id FROM dreaming_memory_bases WHERE run_id = NEW.run_id);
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

CREATE TRIGGER dreaming_v2_document_history_before_settlement BEFORE INSERT ON dreaming_memory_settlements
WHEN json_extract(NEW.plan_json, '$.v2') IS 1 AND EXISTS (
    SELECT 1 FROM dreaming_runs r JOIN dreaming_v2_incomplete_documents i
      ON i.profile_id = r.profile_id AND i.viewer_id = r.viewer_id
      AND i.model_route = json_extract(r.snapshot_json, '$.modelRoute')
      AND i.language = json_extract(r.snapshot_json, '$.language')
    WHERE r.id = NEW.run_id
)
BEGIN
    SELECT RAISE(ABORT, 'Incomplete Dreaming V2 document history');
END;

CREATE TRIGGER dreaming_v2_check_history_before_insert BEFORE INSERT ON dreaming_runs
WHEN json_extract(NEW.snapshot_json, '$.version') = 2 AND EXISTS (
    SELECT 1 FROM dreaming_v2_incomplete_history i
    WHERE i.profile_id = NEW.profile_id AND i.viewer_id = NEW.viewer_id
      AND i.model_route = json_extract(NEW.snapshot_json, '$.modelRoute')
      AND i.language = json_extract(NEW.snapshot_json, '$.language')
)
BEGIN
    SELECT RAISE(ABORT, 'Incomplete Dreaming V2 hypothesis history');
END;

CREATE TRIGGER dreaming_v2_check_history_before_progress BEFORE UPDATE OF progress_json ON dreaming_runs
WHEN json_extract(OLD.snapshot_json, '$.version') = 2 AND EXISTS (
    SELECT 1 FROM dreaming_v2_incomplete_history i
    WHERE i.profile_id = OLD.profile_id AND i.viewer_id = OLD.viewer_id
      AND i.model_route = json_extract(OLD.snapshot_json, '$.modelRoute')
      AND i.language = json_extract(OLD.snapshot_json, '$.language')
)
BEGIN
    SELECT RAISE(ABORT, 'Incomplete Dreaming V2 hypothesis history');
END;

CREATE TRIGGER dreaming_v2_check_history_before_settlement BEFORE INSERT ON dreaming_hypothesis_settlements
WHEN EXISTS (
    SELECT 1 FROM dreaming_runs r JOIN dreaming_v2_incomplete_history i
        ON i.profile_id = r.profile_id AND i.viewer_id = r.viewer_id
        AND i.model_route = json_extract(r.snapshot_json, '$.modelRoute')
        AND i.language = json_extract(r.snapshot_json, '$.language')
    WHERE r.id = NEW.run_id
)
BEGIN
    SELECT RAISE(ABORT, 'Incomplete Dreaming V2 hypothesis history');
END;

CREATE TRIGGER dreaming_v2_evidence_guard_reserve BEFORE UPDATE OF progress_json ON dreaming_runs
WHEN (
    json_extract(NEW.progress_json, '$.ownerEpoch') IS NOT json_extract(OLD.progress_json, '$.ownerEpoch')
    OR json_array_length(NEW.progress_json, '$.attempts') > json_array_length(OLD.progress_json, '$.attempts')
  ) AND NOT EXISTS (SELECT 1 FROM dreaming_v2_document_state WHERE run_id = OLD.id)
  AND EXISTS (SELECT 1 FROM dreaming_v2_stale_evidence WHERE run_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'Dreaming evidence history changed');
END;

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
