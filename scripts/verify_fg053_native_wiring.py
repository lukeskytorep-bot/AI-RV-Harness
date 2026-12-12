#!/usr/bin/env python3
"""Static source wiring audit. Does not compile Rust, emulate Tauri or prove cross-process locking."""
from pathlib import Path
import hashlib, json, re
ROOT=Path(__file__).resolve().parents[1]
BASE=Path(__import__('sys').argv[1]).resolve() if len(__import__('sys').argv)>1 else None
read=lambda path:(ROOT/path).read_text(encoding='utf-8')
registry=read('src-tauri/src/migrations.rs')
entries=re.findall(r'version: (\d+),\s*description: "([^"]+)",\s*sql: include_str!\("([^\"]+)"\)',registry)
assert [int(version) for version,_,_ in entries]==list(range(1,54)),len(entries)
assert entries[-1][1]=='field_guide_single_memory_053_native_coordinator'
sentinel=read('src-tauri/migrations/053_field_guide_single_memory_native.sql')
assert 'fg053_native_startup_coordinator_is_required' in sentinel
assert 'INSERT INTO fg053_native_startup_coordinator_is_required' in sentinel
assert not re.search(r'CREATE\s+TABLE\s+field_guide',sentinel,re.I)
bootstrap=read('src-tauri/src/field_guide_bootstrap_053.rs')
assert "migrate_to_052(connection).await?" in bootstrap and ".run_direct(connection)" in bootstrap
assert 'Some(53)' in bootstrap and 'if (21..=52).contains(&version)' in bootstrap
assert 'MigrationSource' in bootstrap and 'Migrator::new' in bootstrap
assert 'with_migrations' not in bootstrap  # not available in SQLx 0.8.6
assert "ensure_field_guide_053(connection).await?" in bootstrap
assert 'create_if_missing(true)' in bootstrap and 'foreign_keys(true)' in bootstrap
storage=read('src-tauri/src/storage.rs')
i=storage.index('pub async fn prepare_database_for_load');j=storage.index('async fn inspect_database_compatibility_path',i)
section=storage[i:j]
assert section.index('backup_database_before_migrations') < section.rindex('prepare_native_053')
assert 'DatabaseCompatibilityKind::Legacy' in section and 'DatabaseCompatibilityKind::CorruptOrUnknown' in section
assert 'ensure_initialization_marker(&path)?;' in section
assert 'verify_readonly_053(path).await?' in storage
assert 'migration_version >= 53 { 2 } else { 3 }' in storage
lib=read('src-tauri/src/lib.rs')
for m in ['field_guide_bootstrap_053','field_guide_startup_053','field_guide_single_write','field_guide_migration_053','dreaming_single_write','dreaming_write_contract_053']:
 assert 'mod '+m+';' in lib, m
startup=read('src-tauri/src/field_guide_startup_053.rs')
for term in ['verify_protective_graph_053','verify_readonly_053','ensure_field_guide_053','inspect_ledger','verify_all_field_guide_hashes','apply_field_guide_053']:
 assert term in startup, term
assert 'sqlx::query("INSERT INTO _sqlx_migrations(version,description,success,checksum,execution_time) VALUES (53' in startup
assert 'Sha384::digest(LEDGER_053_SQL.as_bytes())' in startup
assert len(json.loads(read('fg2b/fg053_expected_graph.json')))==135
assert '"migrate"' in read('src-tauri/Cargo.toml')
assert 'legacy_field_guide_write' in read('src-tauri/src/database.rs')
if BASE:
    ui=(BASE/'src/storage/index.ts').read_text(encoding='utf-8')
    assert ui.index('prepareDatabaseForLoad()') < ui.index('SqliteRepository.connect()')
    print('UI prepare before SQL plugin load: PASS (against supplied 052 base)')
print('REGISTRY 001..053, SENTINEL, NATIVE COORDINATOR, RESTORE GRAPH, WRITE GATE: STATIC PASS')
print('WARNING: Static source checks are not a Rust build, Tauri IPC or full app regression.')
