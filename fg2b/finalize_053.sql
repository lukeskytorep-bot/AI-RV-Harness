-- Check all installed dependency objects before allowing host commit.
INSERT INTO fg053_guard SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE name='dreaming_preparation_bind_guide');
INSERT INTO fg053_guard SELECT COUNT(*) FROM pragma_foreign_key_check;
-- Force SQLite to resolve all view definitions, including history views. The
-- history queries themselves remain read-only and preserve archived IDs.
SELECT COUNT(*) FROM dreaming_memory_bases;
SELECT COUNT(*) FROM dreaming_single_guide_legacy_eligible;
SELECT COUNT(*) FROM dreaming_single_guide_live;
SELECT COUNT(*) FROM dreaming_v2_document_state;
SELECT COUNT(*) FROM dreaming_v2_document_ready;
SELECT COUNT(*) FROM dreaming_v2_incomplete_documents;
SELECT COUNT(*) FROM dreaming_v2_incomplete_history;
DROP VIEW temp.fg053_original_versions;
DROP VIEW temp.fg053_original_events;
DROP VIEW temp.fg053_original_settings;
DROP TABLE temp.fg053_versions;
DROP TABLE temp.fg053_activation_events;
DROP TABLE temp.fg053_settings;
DROP TABLE temp.fg053_legacy_settings;
DROP TABLE temp.fg053_legacy_baselines;
DROP TABLE temp.fg053_legacy_dreaming_pins;
DROP TABLE temp.fg053_expected_decisions;
DROP TABLE temp.fg053_decisions;
DROP TABLE temp.fg053_guard;
DROP TABLE temp.fg053_startup_guard;
