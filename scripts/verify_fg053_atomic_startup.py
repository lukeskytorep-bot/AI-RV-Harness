#!/usr/bin/env python3
"""Independent, disposable SQLite rehearsal of FG-053 startup + 052 ledger.

Usage: python verify_fg053_atomic_startup.py <FG3A-P2-01A candidate root> <restored-052 source root>
This is a test reference, not a production runner or a SQLx substitute.
"""
from pathlib import Path
import hashlib, json, sqlite3, sys, re

ROOT=Path(sys.argv[1]).resolve(); BASE=Path(sys.argv[2]).resolve()
assert (ROOT/'fg2b/dreaming_053_objects.sql').is_file(), ROOT
assert (BASE/'src-tauri/src/migrations.rs').is_file(), BASE
# Use the shipped fixture constructors and SQL ranker, without running their tests.
ns={'__file__':str(ROOT/'tests/sqlite_fixtures.py'),'__name__':'fixture_import'}
source=(ROOT/'tests/sqlite_fixtures.py').read_text(encoding='utf-8')
exec(source.split('\nc = make_db()')[0],ns)
ns['BASE']=BASE  # fixture module normally reads sys.argv[1]
make_db,populate,fixture=ns['make_db'],ns['populate'],ns['FIXTURE']
rank=ns['RANK']

PHASES=[('stage',ROOT/'migration_draft/field_guide_stage_053.sql'),
        ('drop_deps',ROOT/'fg2b/drop_052_dependencies.sql'),
        ('cutover',ROOT/'fg2_core/field_guide_cutover_core.sql'),
        ('dreaming',ROOT/'fg2b/dreaming_053_objects.sql')]
PREFLIGHT=ROOT/'fg2b/preflight_053.sql'; FINALIZE=ROOT/'fg2b/finalize_053.sql'
# Deterministic reference digest for the compound 053 migration. Its contract
# must be explicitly adopted by the future Rust/SQLx registry before deployment.
BUNDLE_FILES=[PREFLIGHT,ROOT/'migration_draft/field_guide_rank_052.sql',*map(lambda p:p[1],PHASES),FINALIZE]
BUNDLE=b''.join(b'FG053\x00'+str(i).encode()+b'\x00'+f.read_bytes()+b'\x00' for i,f in enumerate(BUNDLE_FILES))
BUNDLE_SHA384=hashlib.sha384(BUNDLE).digest()
assert BUNDLE_SHA384.hex()=='405982978b011ddd886f95f4cd39c7db6cf1cb8d0e909f420f4d26015a72b652cf9839cb67498a5b9053d359d500d4e4'
SENTINEL=(Path(__file__).resolve().parents[1]/'src-tauri/migrations/053_field_guide_single_memory_native.sql').read_bytes()
LEDGER_053_SHA384=hashlib.sha384(SENTINEL).digest()
DESC_053='field_guide_single_memory_053_native_coordinator'

def exec_sql(c,s):
    buf=''
    for line in s.splitlines(keepends=True):
        buf+=line
        if sqlite3.complete_statement(buf):
            c.execute(buf);buf=''
    assert not buf.strip(),buf

def ledger_specs():
    src=(BASE/'src-tauri/src/migrations.rs').read_text()
    matches=re.findall(r'MigrationSpec\s*\{\s*version:\s*(\d+),\s*description:\s*"([^"]+)",\s*sql:\s*include_str!\("\.\./migrations/([^"\)]+)"\)',src)
    assert len(matches)==52,len(matches)
    return [(int(v),name,hashlib.sha384((BASE/'src-tauri/migrations'/fname).read_bytes()).digest()) for v,name,fname in matches]

SPECS=ledger_specs()
assert [v for v,_,_ in SPECS]==list(range(1,53))

def make_ledger(c):
    c.execute('''CREATE TABLE _sqlx_migrations (
        version BIGINT PRIMARY KEY, description TEXT NOT NULL, installed_on TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        success BOOLEAN NOT NULL, checksum BLOB NOT NULL, execution_time BIGINT NOT NULL)''')
    c.executemany('INSERT INTO _sqlx_migrations(version,description,success,checksum,execution_time) VALUES (?,?,1,?,0)',SPECS)
    c.commit()

def verify_ledger(c):
    rows=c.execute('SELECT version,description,success,checksum FROM _sqlx_migrations ORDER BY version').fetchall()
    assert len(rows)==52, 'requires exact 052 ledger without 053/future/holes'
    for row,(v,d,h) in zip(rows,SPECS):
        assert tuple(row)==(v,d,1,h),'mismatched 052 registry/checksum/success'

def verify_hashes(c):
    rows=c.execute('SELECT content,content_sha256 FROM field_guide_versions').fetchall()
    for content,expected in rows:
        assert hashlib.sha256(content.encode('utf-8')).hexdigest()==expected,'corrupt content SHA'
    return len(rows)

# Audited 053 object graph from the independently restored 001-052 fixture.
# Reject a missing, renamed, retargeted or redefined trigger/view/index.
EXPECTED_GRAPH=json.loads((Path(__file__).resolve().parents[1]/'fg2b/fg053_expected_graph.json').read_text(encoding='utf-8'))
GRAPH_QUERY="SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL AND type IN ('table','trigger','view','index') AND (type='trigger' OR substr(lower(name),1,12)='field_guide_' OR substr(lower(name),1,9)='dreaming_' OR substr(lower(tbl_name),1,12)='field_guide_' OR substr(lower(tbl_name),1,9)='dreaming_') ORDER BY type,name"

def check_protective_graph(c):
    actual=[dict(type=t,name=n,table=tb,sha256=hashlib.sha256(sql.encode('utf-8')).hexdigest()) for t,n,tb,sql in c.execute(GRAPH_QUERY)]
    assert actual==EXPECTED_GRAPH, 'Field Guide 053 protective object graph mismatch'

def check_after(c, expected_count):
    check_protective_graph(c)
    assert verify_hashes(c)==expected_count
    assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
    assert not c.execute('PRAGMA foreign_key_check').fetchall()
    assert not c.execute('SELECT 1 FROM sqlite_master WHERE name="dreaming_preparation_bind_guide"').fetchall()
    for n in ('dreaming_memory_bases','dreaming_single_guide_live','dreaming_v2_document_ready'):
        c.execute('SELECT COUNT(*) FROM '+n).fetchone()
    assert not c.execute("SELECT 1 FROM sqlite_temp_master WHERE name LIKE 'fg053_%'").fetchall()

def migrate(c, fail_at=None):
    # Must be the first write connection and exclusive application-startup gate.
    assert c.execute('PRAGMA foreign_keys').fetchone()[0]==1
    c.execute('BEGIN IMMEDIATE')
    try:
        verify_ledger(c)
        if fail_at=='ledger':raise RuntimeError('injected ledger failure')
        exec_sql(c,PREFLIGHT.read_text())
        n=verify_hashes(c)
        if fail_at=='preflight':raise RuntimeError('injected preflight failure')
        exec_sql(c,'CREATE TEMP TABLE fg053_decisions AS '+rank+'\n')
        for name,path in PHASES:
            exec_sql(c,path.read_text())
            if fail_at==name:raise RuntimeError('injected '+name+' failure')
        assert verify_hashes(c)==n,'version count changed'
        assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
        assert not c.execute('PRAGMA foreign_key_check').fetchall()
        exec_sql(c,FINALIZE.read_text())
        check_after(c,n)
        if fail_at=='finalize':raise RuntimeError('injected finalize failure')
        c.execute('INSERT INTO _sqlx_migrations(version,description,success,checksum,execution_time) VALUES (53,?,1,?,0)',(DESC_053,LEDGER_053_SHA384))
        if fail_at=='ledger053':raise RuntimeError('injected ledger053 failure')
        c.commit()
    except BaseException:
        c.rollback();raise
    return n

def startup(c):
    """Idempotent startup contract: 052 is upgraded; verified 053 is read-only."""
    ledger=c.execute('SELECT version,description,success,checksum FROM _sqlx_migrations ORDER BY version').fetchall()
    if len(ledger)==53:
        assert ledger[-1]==(53,DESC_053,1,LEDGER_053_SHA384),'untrusted 053 ledger'
        assert [tuple(x) for x in ledger[:52]]==[(v,d,1,h) for v,d,h in SPECS], 'tampered prefix ledger'
        assert not c.execute("SELECT 1 FROM pragma_table_info('field_guide_settings') WHERE name='language'").fetchall(),'053 ledger on old schema'
        check_after(c,verify_hashes(c))
        return 'existing-053'
    return 'applied-053' if migrate(c) >= 0 else None

def clone(source):
    c=sqlite3.connect(':memory:', isolation_level=None)
    source.backup(c)
    c.execute('PRAGMA foreign_keys=ON')
    return c

def dump(c):return '\n'.join(c.iterdump())

def assert_rejected(source,mutate=None,tag=''):
    c=clone(source)
    if mutate:mutate(c);c.commit()
    before=dump(c)
    try:migrate(c)
    except (AssertionError,sqlite3.Error,RuntimeError,ValueError):pass
    else:raise AssertionError('unsafe migration ACCEPTED: '+tag)
    assert dump(c)==before,'partial changes despite failure: '+tag
    assert not c.in_transaction,tag
    c.close();print('DENY + exact rollback:',tag)

def assert_startup_rejected(source,mutate,tag):
    c=clone(source)
    mutate(c);c.commit();before=dump(c)
    try:startup(c)
    except (AssertionError,sqlite3.Error,RuntimeError,ValueError):pass
    else:raise AssertionError('unsafe startup ACCEPTED: '+tag)
    assert dump(c)==before and not c.in_transaction,'restart mutated data: '+tag
    c.close();print('DENY + no changes on restart:',tag)

# Registration safety: plugin's 053 SQL by itself is deliberately invalid.
unsafe=make_db();populate(unsafe,fixture['input']);make_ledger(unsafe)
unsafe_before=dump(unsafe)
try:unsafe.execute(SENTINEL.decode('utf-8'))
except sqlite3.OperationalError as ex:assert 'no such table' in str(ex).lower()
else:raise AssertionError('sentinel incorrectly ran as a normal SQL migration')
assert dump(unsafe)==unsafe_before
unsafe.close()
print('PASS: standalone SQLx 053 sentinel refuses plugin-only migration')

c0=make_db();populate(c0,fixture['input']);make_ledger(c0)
assert len(c0.execute('SELECT * FROM field_guide_versions').fetchall())==110
assert len(c0.execute('SELECT * FROM field_guide_activation_events').fetchall())==114
normal=clone(c0);n=migrate(normal)
assert n==110
assert len(normal.execute('SELECT * FROM field_guide_activation_events').fetchall())==114
assert normal.execute('SELECT description,checksum FROM _sqlx_migrations WHERE version=53').fetchone()==(DESC_053,LEDGER_053_SHA384)
assert normal.execute('SELECT COUNT(*) FROM _sqlx_migrations').fetchone()[0]==53
check_after(normal,110)
print('PASS: atomic 052 -> 053, SHA-256, FK, views, 110/114 history, committed ledger 53')
before_restart=dump(normal)
assert startup(normal)=='existing-053'
assert dump(normal)==before_restart
print('PASS: valid 053 restart is idempotent and read-only')
assert_rejected(normal,tag='raw migration cannot reapply 053')

for phase in ('ledger','preflight','stage','drop_deps','cutover','dreaming','finalize','ledger053'):
    x=clone(c0);before=dump(x)
    try:migrate(x,fail_at=phase)
    except (RuntimeError,AssertionError,sqlite3.Error):pass
    else:raise AssertionError('fault injection did not fail '+phase)
    assert dump(x)==before,'atomicity breach '+phase
    assert not x.in_transaction
    print('PASS: exact 052 rollback after injected '+phase)
    x.close()
assert_startup_rejected(normal,lambda c:c.execute("UPDATE _sqlx_migrations SET checksum=x'00' WHERE version=53"),'tampered 053 checksum')
assert_startup_rejected(normal,lambda c:c.execute('DROP VIEW dreaming_single_guide_live'),'missing 053 live view')
for obj in EXPECTED_GRAPH:
    if obj['type']=='trigger':
        assert_startup_rejected(normal,lambda c,n=obj['name']:c.execute('DROP TRIGGER "'+n+'"'),'missing trigger '+obj['name'])
    elif obj['type']=='view':
        assert_startup_rejected(normal,lambda c,n=obj['name']:c.execute('DROP VIEW "'+n+'"'),'missing view '+obj['name'])
    elif obj['type']=='index':
        assert_startup_rejected(normal,lambda c,n=obj['name']:c.execute('DROP INDEX "'+n+'"'),'missing index '+obj['name'])
    elif obj['type']=='table':
        assert_startup_rejected(normal,lambda c,n=obj['name']:c.execute('ALTER TABLE "'+n+'" ADD COLUMN fg053_probe_extra INTEGER'),'redefined protected table '+obj['name'])

def replace_trigger(c):
    c.execute('DROP TRIGGER dreaming_preparation_check_memory')
    c.execute('CREATE TRIGGER dreaming_preparation_check_memory BEFORE INSERT ON dreaming_runs BEGIN SELECT 1; END')
assert_startup_rejected(normal,replace_trigger,'same-name weakened trigger definition')

def replace_view(c):
    c.execute('DROP VIEW dreaming_memory_bases')
    c.execute('CREATE VIEW dreaming_memory_bases AS SELECT 1 AS dummy')
assert_startup_rejected(normal,replace_view,'same-name weakened view definition')
print('PASS: all',len(EXPECTED_GRAPH),'protective graph objects, drop detection, same-name replacement detection')

def unexpected_trigger(c):
    c.execute("CREATE TRIGGER unexpected_guard BEFORE INSERT ON field_guide_versions BEGIN SELECT RAISE(ABORT, 'unexpected'); END")
assert_startup_rejected(normal,unexpected_trigger,'unexpected trigger on protected table with unrelated name')

# SQLite treats table identifiers case-insensitively. A trigger referring to an
# upper-case table or an indirect writer on app_settings must still be detected.
def unexpected_uppercase(c):
    c.execute("CREATE TRIGGER unexpected_upper BEFORE INSERT ON FIELD_GUIDE_VERSIONS BEGIN SELECT RAISE(ABORT, 'unexpected'); END")
assert_startup_rejected(normal,unexpected_uppercase,'unexpected trigger with uppercase protected table name')
def indirect_writer(c):
    c.execute("CREATE TRIGGER unexpected_indirect AFTER INSERT ON app_settings BEGIN UPDATE field_guide_settings SET updated_at=updated_at; END")
assert_startup_rejected(normal,indirect_writer,'unexpected trigger on unrelated table mutating protected settings')

assert_startup_rejected(normal,lambda c:c.execute('ALTER TABLE field_guide_settings ADD COLUMN unauthorized_extra TEXT'),'protected table structure changed')
def unexpected_index(c):
    c.execute('CREATE INDEX unrelated_ix ON field_guide_settings(ai_identity_id)')
assert_startup_rejected(normal,unexpected_index,'index on protected table with unrelated name')


assert_rejected(c0,lambda c:c.execute('INSERT INTO _sqlx_migrations(version,description,success,checksum,execution_time) VALUES (53,?,?,?,0)',(DESC_053,1,LEDGER_053_SHA384)),'053 ledger without 053 schema')
assert_rejected(c0,lambda c:c.execute('INSERT INTO app_settings(key,value,updated_at) VALUES (?,?,?)',('rvh.workflow.v1:active',json.dumps({'owner':'actor','expiresAt':'2099-12-31T23:59:59.999Z'}),'2026-12-11T00:00:00Z')),'live workflow lease')
assert_rejected(c0,lambda c:c.execute("UPDATE _sqlx_migrations SET checksum=x'00' WHERE version=52"),'bad 052 checksum')
assert_rejected(c0,lambda c:c.execute("UPDATE _sqlx_migrations SET success=0 WHERE version=52"),'failed 052')
ghost=clone(c0)
ghost.execute('INSERT INTO _sqlx_migrations(version,description,success,checksum,execution_time) VALUES (53,?,?,?,0)',(DESC_053,1,LEDGER_053_SHA384))
try:startup(ghost)
except AssertionError:pass
else:raise AssertionError('forged 053 ledger accepted before schema migration')
print('PASS: forged 053 ledger with 052 schema refused at startup')
ghost.close()

assert_rejected(c0,lambda c:c.execute('DELETE FROM _sqlx_migrations WHERE version=51'),'missing 051')
assert_rejected(c0,lambda c:c.execute('INSERT INTO _sqlx_migrations(version,description,success,checksum,execution_time) VALUES (54,\'future\',1,x\'00\',0)'),'future 054')
assert_rejected(c0,lambda c:(c.execute('DROP TRIGGER field_guide_versions_append_only_update'),c.execute("UPDATE field_guide_versions SET content='tampered' WHERE id=(SELECT id FROM field_guide_versions LIMIT 1)")),'corrupt version SHA')
# Deliberately test locking with two physical SQLite connections: never interpret
# sqlite busy as permission to proceed on another connection.
import tempfile
with tempfile.TemporaryDirectory() as td:
    path=str(Path(td)/'lock.sqlite');a=sqlite3.connect(path,timeout=0.1,isolation_level=None);normal.backup(a)
    b=sqlite3.connect(path,timeout=0.1,isolation_level=None)
    a.execute('BEGIN IMMEDIATE')
    try:
        try:b.execute('BEGIN IMMEDIATE')
        except sqlite3.OperationalError as ex:assert 'locked' in str(ex).lower()
        else:raise AssertionError('second writer acquired startup lock')
    finally:a.rollback();a.close();b.close()
    print('PASS: concurrent connection cannot acquire second write transaction')
print('RESULT: ALL OFFLINE STARTUP/LEDGER/ROLLBACK PROBES PASS; Rust/Tauri startup NOT executed')
