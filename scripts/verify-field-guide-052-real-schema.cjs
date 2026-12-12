/* Replays real SQLite migrations 001-052 in disposable node:sqlite memory and
 * executes the changed legacy schema gate. No production database is opened.
 * Usage: NODE_PATH=$(npm root -g) node scripts/verify-field-guide-052-real-schema.cjs /verified/base_052
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');
const base = process.argv[2];
if (!base) throw new Error('Provide verified 052 repository path containing src-tauri/migrations.');
const directory = path.resolve(base, 'src-tauri/migrations');
const migrations = fs.readdirSync(directory).filter(name => /^\d{3}_[\w-]+\.sql$/.test(name)).sort();
assert.equal(migrations.length, 52, 'Expected exactly migration scripts 001..052');
assert.match(migrations[0], /^001_/);
assert.match(migrations[51], /^052_/);
const db = new DatabaseSync(':memory:');
for (const name of migrations) db.exec(fs.readFileSync(path.resolve(directory, name),'utf8'));
// In a real app SQLx owns the migration ledger. Scripted replay must record
// the same 052 completion marker explicitly.
db.exec(`CREATE TABLE _sqlx_migrations(version INTEGER NOT NULL, success INTEGER NOT NULL);
  INSERT INTO _sqlx_migrations VALUES(52,1);`);
const source = fs.readFileSync(path.resolve(__dirname, '../src/storage/sqlite/fieldGuideRepository.ts'), 'utf8');
const js = ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const moduleRef={exports:{}};
new Function('require','exports','module',js)(id=> {
 if(id==='../repository') return { createId:x=>x+'-test', nowIso:()=>new Date(0).toISOString() };
 throw Error('Unexpected import '+id);
},moduleRef.exports,moduleRef);
let writes=0;
const repo = new moduleRef.exports.SqliteFieldGuideRepository({
 select: async(q,params=[]) => {
  const stmt=db.prepare(q); return stmt.all(Object.fromEntries(params.map((v,i)=>[String(i+1),v])));
 },
 executeWrite: async()=>{writes++;throw Error('Unexpected write');},
 executeTransaction: async()=>{writes++;throw Error('Unexpected transaction');},
});
(async()=> {
 assert.deepEqual(await repo.listFieldGuideLegacyBaselines('unused'),[]);
 assert.equal(await repo.getExistingFieldGuideBundle('missing','pl'),null);
 db.exec('UPDATE _sqlx_migrations SET success=0 WHERE version=52');
 await assert.rejects(repo.listFieldGuideLegacyBaselines('unused'),/requires completed schema 052/);
 db.exec('UPDATE _sqlx_migrations SET success=1 WHERE version=52');
 db.exec('INSERT INTO _sqlx_migrations VALUES(53,0)');
 await assert.rejects(repo.listFieldGuideLegacyBaselines('unused'),/requires completed schema 052/);
 db.exec('DELETE FROM _sqlx_migrations WHERE version=53');
 // The schema alone may contain an extra migration column/format marker.
 db.exec('ALTER TABLE field_guide_versions ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0');
 await assert.rejects(repo.listFieldGuideLegacyBaselines('unused'),/cannot read or write migrated memory/);
 assert.equal(writes,0);
 console.log('Real migrated 001-052 schema with simulated successful SQLx ledger: PASS; failure/future marker and added 053 column refused; 0 writes.');
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>db.close());
