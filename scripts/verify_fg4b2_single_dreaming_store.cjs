/* Isolated native-operation adapter contract test. Simulates fixed-operation
 * dispatcher and CAS, not proof of actual Tauri or SQLite trigger execution. */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Module=require('node:module');
const crypto=require('node:crypto');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');
const root=path.resolve(__dirname,'..');
const filename=path.join(root,'src/storage/sqlite/singleDreaming053Store.ts');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const src=fs.readFileSync(filename,'utf8');
const moduleInstance=new Module(filename,module);
moduleInstance.filename=filename;
// TypeScript raw require unsupported by Node by default; source constants are
// transpiled directly without rewriting production imports.
function transpile(file){return ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;}
const operationModule=new Module('operation',module);
operationModule._compile(transpile(path.join(root,'src/storage/dreamingWriteContract053.ts')),'operation');
const operations=operationModule.exports.DREAMING_SINGLE_WRITE_OPERATIONS;
moduleInstance.require=id=>{
 if(id==='../../application/sha256')return {sha256Text:async s=>hash(s)};
 if(id==='../dreamingWriteContract053')return {DREAMING_SINGLE_WRITE_OPERATIONS:operations};
 throw Error('Unexpected dependency '+id);
};
moduleInstance._compile(ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,filename);
const {SqliteSingleDreaming053Store}=moduleInstance.exports;
const scope={profileId:'p',viewerId:'v'};
const doc={versionId:null,content:'',sha256:hash(''),capacityTokens:2048};
const makeSnapshot=version=>({version,fieldGuideContractVersion:2,language:'en',modelRoute:'openrouter:model',sources:[{sessionId:'s',eventId:'e',text:'source'}],fieldGuideVersionId:null,viewerNotesVersionId:null,preparation:{route:{provider:'openrouter',providerConfigId:'config',credentialFingerprint:'fp',modelId:'model',normalizedBaseUrl:null},memory:{fieldGuide:{...doc},viewerNotes:{...doc,capacityTokens:1024}}}});
const rows=new Map(),written=[],settlements=new Map();
let gate=true, time=100000;
const io={
 async assertWritable053(){if(!gate)throw Error('053 lifecycle fence closed');},
 async select(sql,args){
  if(sql.includes('FROM dreaming_memory_settlements')){
    const item=settlements.get(args[0]+':'+args[1]);return item?[structuredClone(item)]:[];
  }
  assert.match(sql,/FROM dreaming_runs/);const r=rows.get(args[0]);return r&&r.profile_id===args[1]&&r.viewer_id===args[2]?[structuredClone(r)]:[]
 },
 async fixedWrite(sql,params){
  written.push(sql);
  if(sql===operations.dreaming_single_insert_run_02.sql){
   if(rows.has(params[0]))return {rowsAffected:0};
   rows.set(params[0],{id:params[0],profile_id:params[1],viewer_id:params[2],revision:0,snapshot_json:params[3],snapshot_sha256:params[4],created_at:params[5],progress_json:params[6]});return {rowsAffected:1};
  }
  if(sql===operations.dreaming_single_update_run_02.sql||sql===operations.dreaming_single_v2_update_run_02.sql){
   const r=rows.get(params[1]);if(!r||r.revision!==params[4])return {rowsAffected:0};
   r.progress_json=params[0];r.revision++;return {rowsAffected:1};
  }
  if(sql===operations.dreaming_single_settle_memory_02.sql||sql===operations.dreaming_single_v2_settle_memory_02.sql){
   const v2=sql===operations.dreaming_single_v2_settle_memory_02.sql;
   const stage=params[v2?1:0],id=params[v2?0:1],resultVersionId=params[v2?3:3];
   const key=id+':'+stage;
   if(settlements.has(key))return {rowsAffected:0};
   settlements.set(key,{status:'no_change',version_id:resultVersionId});
   return {rowsAffected:1};
  }
  throw Error('UNEXPECTED SQL');
 }
};
async function test(){
 const api=new SqliteSingleDreaming053Store(io,()=>time);
 for(const version of [1,2]){
  const id='run'+version;const run=await api.insert(scope,id,makeSnapshot(version));
  assert.equal(run.revision,0);assert.equal(run.progress.phase,'paused');
  const claimed=await api.claim(scope,id,'owner');assert.equal(claimed.progress.ownerEpoch,1);
  await assert.rejects(api.claim(scope,id,'other'),/unavailable/);
  await assert.rejects(api.checkpoint(scope,id,claimed.revision,'other',1,[]),/lease was lost/);
  await assert.rejects(api.checkpoint(scope,id,0,'owner',1,[]),/STALE_DREAMING_REVISION/);
  const checkpointed=await api.checkpoint(scope,id,claimed.revision,'owner',1,[{operation:'review',turn:0,slot:0,ownerEpoch:1,outcome:null}]);
  assert.equal(checkpointed.progress.attempts.length,1);
  await assert.rejects(api.checkpoint(scope,id,checkpointed.revision,'owner',1,[]),/truncated/);
  await assert.rejects(api.settleMemory(scope,id,checkpointed.revision,'other',1,'field_guide',{},null),/lease was lost/);
  await assert.rejects(api.settleMemory(scope,id,checkpointed.revision,'owner',1,'field_guide',{stage:'viewer_notes'},null),/stage mismatch/);
  await assert.rejects(api.settleMemory(scope,id,checkpointed.revision,'owner',1,'field_guide',{content:'changed',contentSha256:'0'.repeat(64)},null),/content hash mismatch/);
  const settled=await api.settleMemory(scope,id,checkpointed.revision,'owner',1,'field_guide',
    {stage:'field_guide',mode:'preserve_exhausted'},null);
  assert.equal(settled.status,'no_change');
  await assert.rejects(api.settleMemory(scope,id,checkpointed.revision,'owner',1,'field_guide',
    {stage:'field_guide',mode:'preserve_exhausted'},null),/already committed/);
  const paused=await api.pause(scope,id,checkpointed.revision,'owner',1);
  assert.equal(paused.progress.owner,null);assert.equal(paused.progress.phase,'paused');
  await assert.rejects(api.pause(scope,id,paused.revision,'owner',1),/lease was lost/);
  await assert.rejects(api.insert(scope,id,makeSnapshot(version)),/already exists/);
  const bad=makeSnapshot(version);bad.preparation.route.modelId=123;
  await assert.rejects(api.insert(scope,'bad-model'+version,bad),/route/);
  const legacy=makeSnapshot(version);legacy.fieldGuideLanguage='pl';
  await assert.rejects(api.insert(scope,'legacy'+version,legacy),/contract-2/);
  const forged=makeSnapshot(version);forged.preparation.memory.fieldGuide.content='forged';
  await assert.rejects(api.insert(scope,'forged'+version,forged),/hash mismatch/);
  assert.equal(await api.read({profileId:'foreign',viewerId:'v'},id),null);
 }
 gate=false;
 await assert.rejects(api.insert(scope,'closed',makeSnapshot(1)),/fence closed/);
 await assert.rejects(api.claim(scope,'run1','owner'),/fence closed/);
 assert.equal(rows.size,2);
 assert.equal(written.filter(sql=>sql===operations.dreaming_single_insert_run_02.sql).length,4);
 console.log('FG4B2: V1/V2 immutable insert, snapshot proof, native fixed operation routing, revision CAS, lease owner, checkpoint, V1/V2 fixed-operation settlement proof, pause, closed fence: PASS');
}
test().catch(e=>{console.error(e);process.exitCode=1});
