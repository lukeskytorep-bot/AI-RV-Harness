/* FG-4C 053 native history: run transpiled production TypeScript on a real
   temporary in-memory SQLite fixture. Never touches a user database. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');
const { DatabaseSync } = require('node:sqlite');
const ts = require(process.env.TYPESCRIPT_MODULE || '/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript/lib/typescript.js');
const src = fs.readFileSync(path.join(__dirname,'../src/storage/sqlite/singleDreaming053Store.ts'),'utf8');
const js = ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,strict:true}}).outputText;
const mod = new Module('singleDreaming053Store.cjs', module);
mod.filename = path.join(__dirname,'singleDreaming053Store.cjs');
mod.paths = module.paths;
mod.require = id => {
  if (id === '../../application/sha256') return {sha256Text: async text => crypto.createHash('sha256').update(text).digest('hex')};
  if (id === '../dreamingWriteContract053') return {DREAMING_SINGLE_WRITE_OPERATIONS:{}};
  return require(id);
};
mod._compile(js,mod.filename);
const {SqliteSingleDreaming053Store} = mod.exports;
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE dreaming_runs(id TEXT PRIMARY KEY,profile_id TEXT,viewer_id TEXT,revision INTEGER,snapshot_json TEXT,snapshot_sha256 TEXT,progress_json TEXT,created_at TEXT);`);
const sha = text => crypto.createHash('sha256').update(text).digest('hex');
const scope={profileId:'profile-A',viewerId:'viewer-A'};
const snapshot = JSON.stringify({fieldGuideContractVersion:2,version:1,language:'en',sources:[{id:'one'}]});
const p = JSON.stringify({phase:'paused',owner:null,ownerEpoch:0,expiresAt:0,attempts:[]});
const ins=db.prepare('INSERT INTO dreaming_runs VALUES(?,?,?,?,?,?,?,?)');
ins.run('id-1','profile-A','viewer-A',0,snapshot,sha(snapshot),p,'2026-12-11T00:00:00.000Z');
ins.run('id-other','profile-B','viewer-A',0,snapshot,sha(snapshot),p,'2026-12-11T00:00:01.000Z');
const oldSnapshot=JSON.stringify({version:1,language:'pl',modelRoute:'old-route'});
ins.run('id-old','profile-A','viewer-A',0,oldSnapshot,sha(oldSnapshot),p,'2026-12-11T00:00:02.000Z');
let writes=0,unsafe=0;
const io={
  select:async (sql,values)=>{ assert.match(sql,/^\s*SELECT/i);return db.prepare(sql.replace(/\$\d+/g,'?')).all(...values); },
  fixedWrite:async()=>{writes++;throw Error('READ_ONLY');},
  assertWritable053:async()=>{unsafe++;throw Error('READ_ONLY');}
};
(async()=>{
 const store = new SqliteSingleDreaming053Store(io);
 const a=await store.list(scope); assert.equal(a.length,1);assert.equal(a[0].id,'id-1');
 assert.equal((await store.list({profileId:'profile-B',viewerId:'viewer-A'}))[0].id,'id-other');
 assert.deepEqual(await store.list({profileId:'profile-A',viewerId:'viewer-B'}),[]);
 const old=await store.listLegacy(scope); assert.equal(old.length,1);assert.equal(old[0].id,'id-old');assert.equal(old[0].language,'pl');
 assert.deepEqual(await store.listLegacy({profileId:'profile-A',viewerId:'viewer-B'}),[]);
 await assert.rejects(()=>store.list(scope,101),/limit/);
 db.prepare('UPDATE dreaming_runs SET snapshot_json=? WHERE id=?').run(snapshot+' ','id-1');
 await assert.rejects(()=>store.list(scope),/Corrupt/);
 db.prepare('UPDATE dreaming_runs SET snapshot_json=? WHERE id=?').run(oldSnapshot+' ','id-old');
 await assert.rejects(()=>store.listLegacy(scope),/Corrupt/);
 assert.equal(writes,0); assert.equal(unsafe,0);
 console.log('FG4C history PASS: 053 scope isolation, legacy 052 read-only visibility, SHA corruption refusal, read-only (0 writes)');
})().catch(err=>{console.error(err);process.exitCode=1;});
