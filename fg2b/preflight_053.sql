-- This is a startup-only migration, under a real BEGIN IMMEDIATE transaction.
-- Reject live leases rather than rewriting the old workflow's snapshots.
CREATE TEMP TABLE fg053_startup_guard (violations INTEGER NOT NULL CHECK(violations=0));
INSERT INTO fg053_startup_guard SELECT COUNT(*) FROM pragma_foreign_keys WHERE foreign_keys<>1;
INSERT INTO fg053_startup_guard SELECT COUNT(*) FROM dreaming_runs
WHERE json_extract(progress_json,'$.phase')='running'
  AND json_extract(progress_json,'$.expiresAt')>unixepoch('now','subsec')*1000;
INSERT INTO fg053_startup_guard SELECT COUNT(*) FROM app_settings
WHERE key LIKE 'rvh.workflow.v1:%'
  AND CASE WHEN json_valid(value) THEN json_extract(value,'$.owner') IS NOT NULL
    AND json_extract(value,'$.expiresAt')>strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE 1 END;
