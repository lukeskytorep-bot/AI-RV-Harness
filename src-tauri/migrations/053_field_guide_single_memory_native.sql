-- FG-053 must run under the exclusive native startup migration coordinator.
-- This is intentionally a fail-closed SQLx registry sentinel, NOT the migration.
-- If tauri-plugin-sql tries to apply version 053 before the native coordinator,
-- it must fail rather than marking an unconverted 052 database as migrated.
INSERT INTO fg053_native_startup_coordinator_is_required (never_apply) VALUES (1);
