/* Standalone transition regression. Node 22 + globally installed TypeScript.
 * Uses the actual TS module and Node's in-memory SQLite, not user's database.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../src/storage/sqlite/fieldGuideRepository.ts'), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const moduleRef = { exports: {} };
new Function('require','module','exports',js)((id)=>{
  if(id === '../repository') return { createId: (x) => x + '-test', nowIso: () => '2026-12-11T00:00:00Z' };
  throw Error('Unexpected runtime import: '+id);
},moduleRef,moduleRef.exports);
const { SqliteFieldGuideRepository } = moduleRef.exports;
const db = new DatabaseSync(':memory:');
// Mirror the column names of the real migration 052. Missing structures must
// not accidentally pass the legacy guard just because a pragma returned zero.
const schema = {
 field_guide_settings: 'ai_identity_id language capacity_tokens active_version_id updated_at',
 field_guide_versions: 'id ai_identity_id language version_number content content_sha256 estimated_tokens estimator_version capacity_tokens_at_creation source_training_run_id source_session_id source_snapshot_json lexicon_id lexicon_version previous_version_id restored_from_version_id created_at',
 field_guide_activation_events: 'id ai_identity_id language from_version_id to_version_id activation_source created_at',
 field_guide_legacy_baselines: 'id profile_id original_content source_profile_updated_at resolution_status resolved_ai_identity_id resolved_language resolved_version_id created_at resolved_at',
};
function createTable(name, cols) { db.exec(`CREATE TABLE ${name} (${cols.split(' ').map(col=>`${col} ${col.includes('tokens')||col==='version_number'?'INTEGER':'TEXT'}`).join(',')})`); }
db.exec('CREATE TABLE ai_identities(id TEXT, profile_id TEXT, role TEXT); CREATE TABLE _sqlx_migrations (version INTEGER, success INTEGER); INSERT INTO _sqlx_migrations VALUES(52,1);');
for(const [name, columns] of Object.entries(schema)) createTable(name,columns);
db.exec(`INSERT INTO ai_identities VALUES ('viewer', 'profile', 'viewer');
 INSERT INTO field_guide_settings(ai_identity_id,language,capacity_tokens,active_version_id,updated_at)
 VALUES ('viewer','pl',2048,NULL,'2026-12-11T00:00:00Z');`);
const trace = [];
let writes = 0;
const repo = new SqliteFieldGuideRepository({
  select: async (query, values = []) => {
    trace.push(query);
    // SQLite's numbered $1 placeholders accept a positional array.
    const stmt=db.prepare(query);
    const names=[...query.matchAll(/\$(\d+)/g)].map(m=>Number(m[1]));
    const max=Math.max(0,...names);
    if(values.length !== max) throw Error(`Bind mismatch ${values.length} vs ${max}: ${query}`);
    return stmt.all(Object.fromEntries(values.map((v, i) => [String(i+1), v])));
  },
  executeWrite: async () => { writes++; throw Error('Unexpected write during transition gate test'); },
  executeTransaction: async () => { writes++; throw Error('Unexpected transaction during transition gate test'); },
});
const oldPublicCalls = [
  ['getFieldGuideBundle', () => repo.getFieldGuideBundle('viewer','pl')],
  ['getExistingFieldGuideBundle', () => repo.getExistingFieldGuideBundle('viewer','pl')],
  ['listFieldGuideVersions', () => repo.listFieldGuideVersions('viewer','pl')],
  ['listFieldGuideActivationEvents', () => repo.listFieldGuideActivationEvents('viewer','pl')],
  ['listFieldGuideLegacyBaselines', () => repo.listFieldGuideLegacyBaselines('profile')],
  ['createFieldGuideVersion', () => repo.createFieldGuideVersion({ aiIdentityId:'viewer', language:'pl' })],
  ['resolveLegacyFieldGuideBaseline', () => repo.resolveLegacyFieldGuideBaseline({ aiIdentityId:'viewer', baselineId:'x' })],
  ['setFieldGuideCapacity', () => repo.setFieldGuideCapacity('viewer','pl',2048)],
  ['restoreFieldGuideVersion', () => repo.restoreFieldGuideVersion('viewer','pl','x')],
];
(async () => {
  // Ordinary 052 read is permitted and still returns its settings unchanged.
  const old = await repo.getExistingFieldGuideBundle('viewer','pl');
  assert.equal(old.settings.capacityTokens, 2048);
  assert.equal(old.settings.language,'pl');
  assert.equal(writes,0);
  // Missing table, missing column, and broken ledger must all fail closed.
  const reject = (call=()=>repo.listFieldGuideLegacyBaselines('profile')) =>
    assert.rejects(call(), /Legacy Field Guide repository/, 'incomplete schema incorrectly accepted');
  db.exec('DROP TABLE field_guide_versions');
  await reject();
  createTable('field_guide_versions',schema.field_guide_versions);
  db.exec('ALTER TABLE field_guide_versions DROP COLUMN language');
  await reject();
  db.exec('DROP TABLE field_guide_versions');
  createTable('field_guide_versions',schema.field_guide_versions);
  db.exec('DROP TABLE _sqlx_migrations');
  await reject();
  db.exec('CREATE TABLE _sqlx_migrations (version INTEGER,success INTEGER); INSERT INTO _sqlx_migrations VALUES (52,0)');
  await reject();
  db.exec('UPDATE _sqlx_migrations SET success=1');
  await repo.listFieldGuideLegacyBaselines('profile');
  db.exec('INSERT INTO _sqlx_migrations VALUES (53,1)');
  await reject();
  db.exec('DELETE FROM _sqlx_migrations WHERE version=53');
  // Completed 053: reject every public legacy operation even for a stale object.
  db.exec(`DROP TABLE field_guide_settings;
    CREATE TABLE field_guide_settings (ai_identity_id TEXT, capacity_tokens INTEGER, active_version_id TEXT, updated_at TEXT);
    ALTER TABLE field_guide_versions ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0;
    INSERT INTO field_guide_settings VALUES ('viewer',2048,NULL,'2026-12-11T00:00:00Z');`);
  for(const [name,call] of oldPublicCalls){
    const before=trace.length;
    await assert.rejects(call(), /Legacy Field Guide repository cannot read or write migrated memory\./,name);
    assert.equal(trace.length,before+1, name+' ran further SQL after schema mismatch');
  }
  assert.equal(writes,0);
  // Also reject mixed/partial schemas (does not try to repair them).
  db.exec(`ALTER TABLE field_guide_settings ADD COLUMN language TEXT;`);
  await reject(()=>repo.getExistingFieldGuideBundle('viewer','pl'));
  assert.equal(writes,0);
  console.log('Real 052-shaped schema and SQLx 052 marker PASS; missing versions/column/ledger and failed/future ledger rejected; 9/9 legacy calls refused on 053; mixed refused; 0 writes PASS');
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>db.close());
