const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const Module=require('node:module');const crypto=require('node:crypto');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');
const file=path.resolve(__dirname,'../src/dreaming/singleDreaming053Compatibility.ts');const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
class DreamingRuns{constructor(store){this.store=store}}class DreamingV2Repository{constructor(store){this.store=store}}
const mod=new Module(file,module);mod.filename=file;mod.require=id=>{
 if(id==='../application/sha256')return{sha256Text:async s=>hash(s)};
 if(id==='../storage/repository')return{createId:p=>p+'-id'};
 if(id==='../storage/dreamingRuns')return{DreamingRuns};if(id==='../storage/dreamingV2')return{DreamingV2Repository};
 if(id==='./v2StorageContract')return{canonicalDreamingJson:v=>JSON.stringify(v)};throw Error('Unexpected '+id);
};
mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,file);
const {singleDreaming053ExecutionRepository}=mod.exports;
const doc={versionId:'g1',content:'guide',sha256:hash('guide'),capacityTokens:2048};
const snapshot=v=>({version:v,fieldGuideContractVersion:2,language:'en',modelRoute:'route',sources:[{sessionId:'s',eventId:'e',text:'x',sha256:hash('x')}],fieldGuideVersionId:'g1',viewerNotesVersionId:'n1',preparation:{memory:{fieldGuide:doc,viewerNotes:{versionId:'n1',content:'notes',sha256:hash('notes'),capacityTokens:1024}},resources:{},route:{}},...(v===2?{hypotheses:{revision:0,sha256:hash('{}'),active:[],terminal:[]}}:{})});
let raw;const calls=[];
const single={
 async list(){return[structuredClone(raw)]},async read(){return structuredClone(raw)},
 async claim(_scope,_id,owner){calls.push(['claim',owner]);if(raw.progress.phase==='cancelled'||raw.progress.expiresAt>Date.now())throw Error('Dreaming lease unavailable.');raw={...raw,revision:raw.revision+1,progress:{...raw.progress,phase:'running',owner,ownerEpoch:raw.progress.ownerEpoch+1,expiresAt:Date.now()+30000}};return structuredClone(raw)},
 async commitOwnedProgress(){throw Error('unused')},async pause(){throw Error('unused')},async cancel(){throw Error('unused')},async memorySettlement(){return null},
 async memoryBases(){return{guideId:'g1',notesId:'n1',guideCapacity:2048,notesCapacity:1024}},async v2MemoryResult(){return null},async hypothesisHistory(){return[]},async settleV2Analysis(){},async settleMemory(){return{status:'no_change',versionId:'g1'}}
};
const bundle={identityId:'v',settings:{aiIdentityId:'v',capacityTokens:2048,activeVersionId:'g1',updatedAt:'x'},activeVersion:{id:'g1',aiIdentityId:'v',content:'guide',contentSha256:doc.sha256,capacityTokens:2048,sourceSnapshot:{sourceKind:'manual'},createdAt:'x'},versions:[],activationEvents:[]};
const base={singleDreaming053:single,singleFieldGuide:{getExistingFieldGuideBundle:async()=>bundle},getFieldGuideStorageContractVersion:async()=>2,listProfiles:async()=>[{id:'p'}],listAiIdentities:async()=>[{id:'v',profileId:'p',role:'viewer',routeStatus:'available',modelRoute:'route'}]};
(async()=>{
 const repo=await singleDreaming053ExecutionRepository(base);
 for(const version of [1,2]){
  raw={id:'r',scope:{profileId:'p',viewerId:'v'},revision:7,snapshot:snapshot(version),snapshotSha256:hash(JSON.stringify(snapshot(version))),createdAt:'x',progress:{phase:'running',owner:'dead',ownerEpoch:3,expiresAt:Date.now()-1000,attempts:[]}};
  calls.length=0;const adapter=version===1?repo.dreaming.store:repo.dreamingV2.store;const scope=version===1?raw.scope:{...raw.scope,modelRoute:'route',language:'en'};
  const previous=await adapter.get(scope,'r');const next={...previous,revision:8,phase:'running',owner:'new',ownerEpoch:4,expiresAt:Date.now()+30000};
  const ok=version===1?await adapter.replace(next,7):await adapter.replace(next,previous);assert.equal(ok,true);assert.equal(raw.progress.owner,'new');assert.equal(raw.progress.ownerEpoch,4);assert.equal(calls.length,1);
  // The same old revision cannot win a second concurrent takeover.
  const duplicate=version===1?await adapter.replace(next,7):await adapter.replace(next,previous);assert.equal(duplicate,false);
  // A live lease remains protected by the underlying claim authority.
  raw={...raw,revision:9,progress:{...raw.progress,owner:'live',ownerEpoch:4,expiresAt:Date.now()+30000}};
  const livePrev=await adapter.get(scope,'r');const liveNext={...livePrev,revision:10,owner:'other',ownerEpoch:5,expiresAt:Date.now()+30000};
  await assert.rejects(version===1?adapter.replace(liveNext,9):adapter.replace(liveNext,livePrev),/lease unavailable/);
 }
 const ui=fs.readFileSync(path.resolve(__dirname,'../src/features/aiCenter/SingleDreaming053Panel.tsx'),'utf8');
 assert.match(ui,/phase===\"running\"\s*&&\s*run\.progress\.expiresAt<=Date\.now\(\)/);assert.match(ui,/canResume\(run\)/);assert.match(ui,/canCancel\(run\)/);
 console.log('FG4 FINAL expired-running recovery PASS: V1/V2 new epoch takeover, live-lease refusal, stale CAS refusal, UI Resume/Cancel exposure');
})().catch(e=>{console.error(e);process.exitCode=1});
