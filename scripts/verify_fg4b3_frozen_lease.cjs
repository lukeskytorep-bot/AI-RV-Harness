/* FG-4B3 isolated contract tests. Executes transpiled production TypeScript.
 * IO is deterministic fake, NOT native SQLx or a cross-process lease proof. */
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const Module=require('node:module');const crypto=require('node:crypto');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');
const root=path.resolve(__dirname,'..');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const transpile=p=>ts.transpileModule(fs.readFileSync(p,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const opmod=new Module('ops',module);opmod._compile(transpile(path.join(root,'src/storage/dreamingWriteContract053.ts')),'ops');
const operations=opmod.exports.DREAMING_SINGLE_WRITE_OPERATIONS;
const filename=path.join(root,'src/storage/sqlite/singleDreaming053Store.ts');const mod=new Module(filename,module);
mod.require=id=>{if(id==='../../application/sha256')return {sha256Text:async s=>hash(s)};if(id==='../dreamingWriteContract053')return {DREAMING_SINGLE_WRITE_OPERATIONS:operations};throw Error(id)};
mod._compile(transpile(filename),filename);const {SqliteSingleDreaming053Store}=mod.exports;
const doc={versionId:null,content:'',sha256:hash(''),capacityTokens:2048};
const snapshot=v=>({version:v,fieldGuideContractVersion:2,language:'en',modelRoute:'m',sources:[{text:'original'}],fieldGuideVersionId:null,viewerNotesVersionId:null,preparation:{route:{provider:'p',providerConfigId:'c',credentialFingerprint:'f',modelId:'m'},memory:{fieldGuide:{...doc},viewerNotes:{...doc}}}});
const rows=new Map(),settlements=new Map();let now=100000;
let gate=Promise.resolve();let release=null;
const pauseIo=()=>{gate=new Promise(r=>release=r);};
const io={
 async assertWritable053(){await gate},
 async select(sql,args){if(sql.includes('FROM dreaming_memory_settlements')){const r=settlements.get(args[0]+':'+args[1]);return r?[structuredClone(r)]:[];}const r=rows.get(args[0]);return r&&r.profile_id===args[1]&&r.viewer_id===args[2]?[structuredClone(r)]:[]},
 async fixedWrite(sql,args){
  if(sql===operations.dreaming_single_insert_run_02.sql){if(rows.has(args[0]))return {rowsAffected:0};rows.set(args[0],{id:args[0],profile_id:args[1],viewer_id:args[2],revision:0,snapshot_json:args[3],snapshot_sha256:args[4],created_at:args[5],progress_json:args[6]});return {rowsAffected:1};}
  if(sql===operations.dreaming_single_update_run_02.sql||sql===operations.dreaming_single_v2_update_run_02.sql){const r=rows.get(args[1]);if(!r||r.revision!==args[4])return {rowsAffected:0};r.revision++;r.progress_json=args[0];return {rowsAffected:1};}
  if(sql===operations.dreaming_single_settle_memory_02.sql||sql===operations.dreaming_single_v2_settle_memory_02.sql){const v2=sql===operations.dreaming_single_v2_settle_memory_02.sql, id=args[v2?0:1],stage=args[v2?1:0];if(settlements.has(id+':'+stage))return {rowsAffected:0};settlements.set(id+':'+stage,{status:'no_change',version_id:null});return {rowsAffected:1};}
  throw Error('Unexpected SQL');
 }
};
(async()=>{
 const store=new SqliteSingleDreaming053Store(io,()=>now);
 for(const v of [1,2]){
  const sc={profileId:'p',viewerId:'v'},draft=snapshot(v);
  pauseIo();const pending=store.insert(sc,'frozen'+v,draft);
  draft.sources[0].text='forged';sc.viewerId='foreign';release();
  const inserted=await pending;
  assert.equal(inserted.scope.viewerId,'v');assert.equal(inserted.snapshot.sources[0].text,'original');
  assert.equal(rows.get('frozen'+v).viewer_id,'v');
  assert.equal(JSON.parse(rows.get('frozen'+v).snapshot_json).sources[0].text,'original');
  const running=await store.claim({profileId:'p',viewerId:'v'},'frozen'+v,'owner');
  const workScope={profileId:'p',viewerId:'v'},attempts=[{step:'original'}];
  pauseIo();const checkpointPending=store.checkpoint(workScope,'frozen'+v,running.revision,'owner',running.progress.ownerEpoch,attempts);
  attempts[0].step='tampered';workScope.viewerId='foreign';release();
  const checkpointed=await checkpointPending;
  assert.equal(checkpointed.progress.attempts[0].step,'original');
  assert.equal(checkpointed.scope.viewerId,'v');
  now+=29_000;
  const renewed=await store.renew({profileId:'p',viewerId:'v'},'frozen'+v,checkpointed.revision,'owner',running.progress.ownerEpoch);
  assert.equal(renewed.progress.expiresAt,now+30_000);
  assert.equal(renewed.progress.ownerEpoch,running.progress.ownerEpoch);
  assert.equal(renewed.revision,checkpointed.revision+1);
  await assert.rejects(store.renew({profileId:'p',viewerId:'v'},'frozen'+v,checkpointed.revision,'owner',running.progress.ownerEpoch),/STALE_DREAMING_REVISION/);
  now+=30_001;
  await assert.rejects(store.renew({profileId:'p',viewerId:'v'},'frozen'+v,renewed.revision,'owner',running.progress.ownerEpoch),/lease was lost/);
  now-=30_001;
  const plan={mode:'preserve_exhausted',stage:'field_guide'};const settleScope={profileId:'p',viewerId:'v'};
  pauseIo();const settlePending=store.settleMemory(settleScope,'frozen'+v,renewed.revision,'owner',running.progress.ownerEpoch,'field_guide',plan,null);
  settleScope.viewerId='foreign';plan.stage='viewer_notes';release();
  assert.equal((await settlePending).status,'no_change');
  assert.equal(settlements.has('frozen'+v+':field_guide'),true);
  console.log('V'+v+': inputs frozen before await; renew CAS & expiration; settlement frozen: PASS');
 }
})().catch(err=>{console.error(err);process.exitCode=1});
