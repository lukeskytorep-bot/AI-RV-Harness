const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const Module=require('node:module');const crypto=require('node:crypto');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const compatFile=path.resolve(__dirname,'../src/dreaming/singleDreaming053Compatibility.ts');
class DreamingRuns{constructor(store,_clock,memory){this.store=store;this.memory=memory}get(...a){return this.store.get(...a)}}class DreamingV2Repository{constructor(store){this.store=store}get(...a){return this.store.get(...a)}}
const cm=new Module(compatFile,module);cm.filename=compatFile;cm.require=id=>{
 if(id==='../application/sha256')return{sha256Text:async s=>hash(s)};if(id==='../storage/repository')return{createId:p=>p+'-id'};if(id==='../storage/dreamingRuns')return{DreamingRuns};if(id==='../storage/dreamingV2')return{DreamingV2Repository};if(id==='./v2StorageContract')return{canonicalDreamingJson:v=>JSON.stringify(v)};throw Error('Unexpected '+id)
};
cm._compile(ts.transpileModule(fs.readFileSync(compatFile,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,compatFile);
const {singleDreaming053ExecutionRepository}=cm.exports;
const doc={versionId:'g1',content:'guide',sha256:hash('guide'),capacityTokens:2048};const rawSnapshot={version:1,fieldGuideContractVersion:2,language:'en',modelRoute:'route',sources:[{sessionId:'s',eventId:'e',text:'x',sha256:hash('x')}],fieldGuideVersionId:'g1',viewerNotesVersionId:'n1',preparation:{memory:{fieldGuide:doc,viewerNotes:{versionId:'n1',content:'notes',sha256:hash('notes'),capacityTokens:1024}},resources:{},route:{}}};
const rawSha=hash(JSON.stringify(rawSnapshot));let raw={id:'r',scope:{profileId:'p',viewerId:'v'},revision:0,snapshot:rawSnapshot,snapshotSha256:rawSha,createdAt:'x',progress:{phase:'paused',owner:null,ownerEpoch:0,expiresAt:0,attempts:[]}};
const single={async list(){return[raw]},async read(){return structuredClone(raw)},async memorySettlement(){return null},async memoryBases(){return{guideId:'g1',notesId:'n1',guideCapacity:2048,notesCapacity:1024}},async v2MemoryResult(){return null},async hypothesisHistory(){return[]}};
const bundle={identityId:'v',settings:{aiIdentityId:'v',capacityTokens:2048,activeVersionId:'g1',updatedAt:'x'},activeVersion:{id:'g1',aiIdentityId:'v',content:'guide',contentSha256:doc.sha256,capacityTokens:2048,sourceSnapshot:{sourceKind:'manual'},createdAt:'x'},versions:[],activationEvents:[]};
const base={singleDreaming053:single,singleFieldGuide:{getExistingFieldGuideBundle:async()=>bundle},getFieldGuideStorageContractVersion:async()=>2,listProfiles:async()=>[{id:'p'}],listAiIdentities:async()=>[{id:'v',profileId:'p',role:'viewer',routeStatus:'available',modelRoute:'route'}]};
(async()=>{
 const repo=await singleDreaming053ExecutionRepository(base);const run=await repo.dreaming.store.get(raw.scope,'r');
 assert.notEqual(run.snapshotSha256,rawSha);assert.equal(run.persistedSnapshotSha256,rawSha);
 // Execute the actual exactSettledGuide implementation, exporting it only in this test harness.
 const engineFile=path.resolve(__dirname,'../src/dreaming/memoryExecution.ts');const engine=new Module(engineFile,module);engine.filename=engineFile;let history=[];
 engine.require=id=>{
  if(id==='../aiCenter/learningExecution')return{LEARNING_PROPOSAL_SLOTS:[0,1]};if(id==='../application/sha256')return{sha256Text:async s=>hash(s)};if(id==='../storage/dreamingSettlement')return{dreamingGuideLanguage:()=> 'en'};if(id==='./attemptExecution')return{loadDreamingRun:async()=>run};if(id==='./memoryProposals')return{};if(id==='./review')return{assertDreamingReviewPlan:r=>r.snapshot.preparation};if(id==='./run')return{};throw Error('Unexpected engine dependency '+id)
 };
 engine._compile(ts.transpileModule(fs.readFileSync(engineFile,'utf8')+'\nexport { exactSettledGuide };\n',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,engineFile);
 const input={repository:{listFieldGuideVersions:async()=>history}};
 history=[{id:'g2',content:'updated guide',contentSha256:hash('updated guide'),sourceSnapshot:{sourceKind:'dreaming',dreamingRunId:'r',dreamingSnapshotSha256:rawSha}}];
 assert.equal((await engine.exports.exactSettledGuide(input,{status:'updated',versionId:'g2'})).content,'updated guide');
 // Resume after a process gap rebuilds the compatibility projection. The raw
 // persisted identity must still verify the already-committed Field Guide.
 const resumedRun=await repo.dreaming.store.get(raw.scope,'r');
 assert.notEqual(resumedRun.snapshotSha256,rawSha);assert.equal(resumedRun.persistedSnapshotSha256,rawSha);
 assert.equal((await engine.exports.exactSettledGuide(input,{status:'updated',versionId:'g2'})).sha256,history[0].contentSha256);
 // A projected compatibility hash must not be accepted as persisted provenance.
 history[0].sourceSnapshot.dreamingSnapshotSha256=run.snapshotSha256;await assert.rejects(engine.exports.exactSettledGuide(input,{status:'updated',versionId:'g2'}),/could not verify/);
 history[0].sourceSnapshot.dreamingSnapshotSha256=rawSha;
 // A conflict can never be promoted into Viewer Notes input.
 await assert.rejects(engine.exports.exactSettledGuide(input,{status:'conflict',versionId:'g2'}),/conflicts/);
 // no_change continues to use the frozen document and requires its base version.
 const unchanged=await engine.exports.exactSettledGuide(input,{status:'no_change',versionId:'g1'});assert.equal(unchanged.sha256,doc.sha256);
 console.log('FG4 FINAL persisted provenance PASS: raw 053 SHA verifies UPDATE and Resume; projected SHA/conflict rejected; no_change preserved');
})().catch(e=>{console.error(e);process.exitCode=1});
