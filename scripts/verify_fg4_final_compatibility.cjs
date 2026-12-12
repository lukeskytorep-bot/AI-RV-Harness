const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const Module=require('node:module');const crypto=require('node:crypto');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');
const root=path.resolve(__dirname,'..'),file=path.join(root,'src/dreaming/singleDreaming053Compatibility.ts');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
class DreamingRuns{constructor(store,_clock,memory){this.store=store;this.memory=memory;}get(...a){return this.store.get(...a)}}
class DreamingV2Repository{constructor(store){this.store=store;}get(...a){return this.store.get(...a)}}
const mod=new Module(file,module);mod.filename=file;
mod.require=id=>{
 if(id==='../application/sha256')return{sha256Text:async s=>hash(s)};
 if(id==='../storage/repository')return{createId:p=>p+'-id'};
 if(id==='../storage/dreamingRuns')return{DreamingRuns};
 if(id==='../storage/dreamingV2')return{DreamingV2Repository};
 if(id==='./v2StorageContract')return{canonicalDreamingJson:v=>JSON.stringify(v)};
 throw Error('Unexpected runtime dependency '+id);
};
mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,file);
const {singleDreaming053ExecutionRepository,dreaming053CompatibilitySnapshot}=mod.exports;
const doc={versionId:'g1',content:'guide',sha256:hash('guide'),capacityTokens:2048};
const snapshot=v=>({version:v,fieldGuideContractVersion:2,language:'en',modelRoute:'route',sources:[{sessionId:'s',eventId:'e',text:'x',sha256:hash('x')}],fieldGuideVersionId:'g1',viewerNotesVersionId:'n1',preparation:{memory:{fieldGuide:doc,viewerNotes:{versionId:'n1',content:'notes',sha256:hash('notes'),capacityTokens:1024}},resources:{},route:{}} ,...(v===2?{hypotheses:{revision:0,sha256:hash('{}'),active:[],terminal:[]}}:{})});
const calls=[];let raw={id:'r',scope:{profileId:'p',viewerId:'v'},revision:0,snapshot:snapshot(1),snapshotSha256:'raw',createdAt:'2026-01-01T00:00:00Z',progress:{phase:'paused',owner:null,ownerEpoch:0,expiresAt:0,attempts:[]}};
const single={
 async list(){return [structuredClone(raw)]}, async read(){return structuredClone(raw)},
 async claim(_s,_id,owner){calls.push('claim');raw.progress={...raw.progress,phase:'running',owner,ownerEpoch:raw.progress.ownerEpoch+1,expiresAt:999999};raw.revision++;return structuredClone(raw)},
 async commitOwnedProgress(_s,_id,_rev,_owner,_epoch,p){calls.push('progress');raw.progress=structuredClone(p);raw.revision++;return structuredClone(raw)},
 async pause(_s,_id,_rev,_owner,_epoch,refusal){calls.push('pause');raw.progress={...raw.progress,phase:'paused',owner:null,expiresAt:0,...(refusal?{preflightRefusal:refusal}:{})};raw.revision++;return structuredClone(raw)},
 async cancel(){calls.push('cancel');raw.progress={...raw.progress,phase:'cancelled',owner:null,expiresAt:0};raw.revision++;return structuredClone(raw)},
 async memorySettlement(){return null},async memoryBases(){return{guideId:'g1',notesId:'n1',guideCapacity:2048,notesCapacity:1024}},
 async v2MemoryResult(_s,_id,stage){return stage==='field_guide'?{status:'no_change',versionId:'g1',documentSha256:doc.sha256,promotedKeys:[],blockedPromotionKeys:[],journalSha256:null}:null},
 async hypothesisHistory(){return[]},async settleV2Analysis(){calls.push('analysis')},
 async settleMemory(){calls.push('memory');return{status:'no_change',versionId:'g1'}}
};
const bundle={identityId:'v',settings:{aiIdentityId:'v',capacityTokens:2048,activeVersionId:'g1',updatedAt:'x'},activeVersion:{id:'g1',aiIdentityId:'v',content:'guide',contentSha256:doc.sha256,capacityTokens:2048,sourceSnapshot:{sourceKind:'manual'},createdAt:'x'},versions:[],activationEvents:[]};
const base={singleDreaming053:single,singleFieldGuide:{getExistingFieldGuideBundle:async()=>bundle},getFieldGuideStorageContractVersion:async()=>2,listProfiles:async()=>[{id:'p'}],listAiIdentities:async()=>[{id:'v',profileId:'p',role:'viewer',routeStatus:'available',modelRoute:'route'}]};
(async()=>{
 const compatible=dreaming053CompatibilitySnapshot(snapshot(1));assert.equal(compatible.fieldGuideLanguage,'en');assert.deepEqual(compatible.preparation.memory.guideBases,{pl:'g1',en:'g1'});
 const repo=await singleDreaming053ExecutionRepository(base);
 let run=await repo.dreaming.store.get({profileId:'p',viewerId:'v'},'r');assert.equal(run.snapshot.fieldGuideLanguage,'en');assert.notEqual(run.snapshotSha256,'raw');
 const claimed={...run,revision:1,phase:'running',owner:'o',ownerEpoch:1,expiresAt:999999};assert.equal(await repo.dreaming.store.replace(claimed,run.revision),true);assert.equal(calls.at(-1),'claim');
 raw.progress.expiresAt=Date.now()+100000;run=await repo.dreaming.store.get(raw.scope,'r');const progressed={...run,revision:run.revision+1,attempts:[{operation:'review',turn:0,slot:0,ownerEpoch:run.ownerEpoch,contractSha256:'a'.repeat(64),outcome:null}]};assert.equal(await repo.dreaming.store.replace(progressed,run.revision),true);assert.equal(calls.at(-1),'progress');
 run=await repo.dreaming.store.get(raw.scope,'r');const paused={...run,revision:run.revision+1,phase:'paused',owner:null,expiresAt:0};assert.equal(await repo.dreaming.store.replace(paused,run.revision),true);assert.equal(calls.at(-1),'pause');
 raw={...raw,revision:0,snapshot:snapshot(2),progress:{phase:'paused',owner:null,ownerEpoch:0,expiresAt:0,attempts:[]}};
 const v2=await repo.dreamingV2.store.get({profileId:'p',viewerId:'v',modelRoute:'route',language:'en'},'r');assert.equal(v2.snapshot.fieldGuideLanguage,'en');assert.equal(v2.memoryV2.field_guide.status,'no_change');
 raw.progress={phase:'running',owner:'o',ownerEpoch:1,expiresAt:Date.now()+100000,attempts:[]};raw.revision=1;
 await repo.dreamingV2.store.settle({...v2,revision:1,phase:'running',owner:'o',ownerEpoch:1,expiresAt:raw.progress.expiresAt},{runId:'r',payload:'{}',sha256:hash('{}'),baseRevision:0,baseSha256:'b',resultRevision:0,resultSha256:'b',createdAt:'x'});assert.equal(calls.at(-1),'analysis');
 const legacy=await repo.getExistingFieldGuideBundle('v','pl');assert.equal(legacy.language,'pl');assert.equal(legacy.activeVersion.language,'pl');
 console.log('FG4 final compatibility PASS: contract-2 snapshot projection, V1 CAS transitions, V2 state/analysis bridge, canonical Field Guide read-only projection');
})().catch(e=>{console.error(e);process.exitCode=1});
