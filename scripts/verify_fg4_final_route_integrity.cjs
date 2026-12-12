const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const Module=require('node:module');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');
const file=path.resolve(__dirname,'../src/dreaming/startSingleDreaming053.ts');
const caps={inputModalities:['text'],outputModalities:['text'],supportsVision:false,supportsStreaming:true,reasoning:{supported:false,efforts:[],confidence:'verified'},temperature:{supported:true,confidence:'verified'},supportedParameters:[],source:'provider',capturedAt:'x'};
const config={id:'config',provider:'openrouter',credentialId:'credential-1',enabled:true,customOutputTokenField:'max_tokens'};
const model={providerConfigId:'config',provider:'openrouter',modelId:'model',route:'route',capabilities:caps};
const identity={id:'v',profileId:'p',role:'viewer',routeStatus:'available',provider:'openrouter',providerConfigId:'config',credentialFingerprint:'fp',normalizedBaseUrl:undefined,modelId:'model',modelRoute:'route'};
const proof={fieldGuideVersionId:'guide1',viewerNotesVersionId:null,preparation:{route:{provider:'openrouter',providerConfigId:'config',credentialFingerprint:'fp',modelId:'model',normalizedBaseUrl:null},memory:{fieldGuide:{versionId:'guide1',content:'content',sha256:'proof',capacityTokens:2048},viewerNotes:{versionId:null,content:'',sha256:'empty',capacityTokens:1024}}}};
const fullRoute={provider:'openrouter',providerConfigId:'config',credentialId:'credential-1',credentialFingerprint:'fp',normalizedBaseUrl:null,modelId:'model',capabilities:caps,streamingMode:'streaming',customOutputTokenField:'max_tokens'};
let inserted,savedSnapshot,configs=[structuredClone(config)],models=[structuredClone(model)],ids=[structuredClone(identity)],calls=[];
const mod=new Module(file,module);mod.filename=file;
mod.require=id=>{
 if(id==='./singleDreamingMemory')return{readSingleDreamingMemory:async()=>{calls.push('memory');return structuredClone(proof)}};
 if(id==='../aiCenter/viewerIdentitySelection')return{requireExistingViewerIdentity:async({identityId})=>{calls.push('identity');const found=ids.find(i=>i.id===identityId);if(!found)throw Error('binding mismatch');return structuredClone(found)}};
 if(id==='../providers/capacityPreflight')return{streamingTransportMode:()=> 'streaming'};
 throw Error('Unexpected dependency '+id);
};
mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,file);
const {startSingleDreaming053}=mod.exports;
const owned={
 singleDreaming053:{async insert(scope,id,snapshot){calls.push('insert');inserted={scope,id,snapshot};return {id,scope,revision:0,snapshot,progress:{phase:'paused'}}}},
 listProviderConfigs:async()=>structuredClone(configs),listProviderModels:async()=>structuredClone(models),listAiIdentities:async()=>structuredClone(ids),
};
const repository={async withWorkflowOwnership(_scope,action){calls.push('owner');return action(owned)}};
const base={repository,profile:{id:'p'},identity:structuredClone(identity),language:'en',runId:'r'};
const candidate=(version=1)=>({version,language:'en',modelRoute:'route',sources:[{sessionId:'s',eventId:'e',text:'source'}],fieldGuideVersionId:'guide1',viewerNotesVersionId:null,preparation:{route:structuredClone(fullRoute),memory:structuredClone(proof.preparation.memory),resources:{}}});
(async()=>{
 for(const version of [1,2]){
  calls=[];inserted=undefined;
  const out=await startSingleDreaming053({...base,candidate:candidate(version)});
  assert.equal(out.snapshot.fieldGuideContractVersion,2);
  assert.deepEqual(out.snapshot.preparation.route,fullRoute);
  for(const key of ['credentialId','capabilities','streamingMode','customOutputTokenField'])assert.ok(Object.hasOwn(out.snapshot.preparation.route,key),key);
  assert.ok(calls.includes('insert'));savedSnapshot=structuredClone(out.snapshot);
 }
 for(const change of [
  r=>{r.credentialId='wrong'},r=>{r.capabilities={...caps,supportsStreaming:false}},r=>{r.streamingMode='non_streaming'},r=>{r.customOutputTokenField=null},
 ]){
  inserted=undefined;const bad=candidate(1);change(bad.preparation.route);
  await assert.rejects(startSingleDreaming053({...base,candidate:bad}),/route is stale/);assert.equal(inserted,undefined);
 }
 // Feed the persisted route into the actual historical/current provider-route checker.
 const engineFile=path.resolve(__dirname,'../src/dreaming/attemptExecution.ts');
 const engine=new Module(engineFile,module);engine.filename=engineFile;
 engine.require=id=>{
  if(id==='../aiCenter/viewerIdentitySelection')return{requireExistingViewerIdentity:async()=>structuredClone(identity)};
  if(id==='../aiCenter/viewerIdentityRoute')return{normalizedViewerBaseUrl:u=>u?.trim().replace(/\/+$/,'').toLowerCase()||undefined};
  if(id==='../providers/capacityPreflight')return{streamingTransportMode:()=> 'streaming',preflightProviderCapacity:async()=>({verified:true})};
  if(id==='./review')return{assertDreamingReviewPlan:r=>r.snapshot.preparation,dreamingReviewProgress:()=>({})};
  if(id==='../application/sha256')return{sha256Text:async()=> 'a'.repeat(64)};
  if(id==='../storage/dreamingV2Memory')return{expectedV2Memory:()=>null,ownV2MemoryHistory:()=>true};
  if(id==='./v2Consolidation')return{readDreamingDocumentTask:()=>null};
  if(id==='./v2CustomCapacity')return{assessCustomDreamingCapacity:()=>({}),DREAMING_CUSTOM_CAPACITY_POLICY:{}};
  if(id==='./v2EvidenceHistory')return{matchesDreamingEvidenceHistory:()=>true};
  if(id==='../providers/capabilities')return{resolveGenerationSettings:()=>({effective:{}})};
  if(id==='../providers/inputTokenEstimate')return{estimateProviderInputTokens:()=>({estimatedInputTokens:1})};
  if(id==='../providers/native')return{discoverOpenRouterModelEndpoints:async()=>[]};
  if(id==='../providers/outputRecovery')return{ANALYTICAL_OUTPUT_INITIAL_TOKENS:1,ANALYTICAL_OUTPUT_RECOVERY_TOKENS:1,assertCompleteAnalyticalResponse:()=>{},isOutputLimitFailure:()=>false};
  if(id==='../providers/requestExecutor')return{executeProviderChat:async()=>({})};
  if(id==='../providers/responseEvidence')return{classifyProviderFailure:()=>'',parseProviderResponseEvidence:()=>null,providerAttemptOutcomes:()=>[]};
  if(id==='../sessions/streamingRepetitionGuard')return{runWithStreamingRepetitionGuard:async()=>({})};
  if(id==='../storage')return{isTauriRuntime:()=>true};
  if(id==='./run')return{assertDreamingText:()=>{}};
  if(id==='../providers/operationResourceProfiles')return{learningObjectOutputAllowance:()=>1};
  if(id==='./responseJson')return{dreamingReplyFailure:()=>null};
  if(id==='./v2Messages')return{buildDreamingV2Messages:()=>[],DREAMING_V2_DIAGNOSTIC_UNITS:{},DREAMING_V2_PREPARATION_PROTOCOL:1,dreamingV2OperationKind:()=>'',dreamingV2Output:()=>1,dreamingV2PathId:()=>'',measureDreamingV2Messages:()=>({})};
  if(id==='./v2StorageContract')return{canonicalDreamingJson:JSON.stringify};
  throw Error('Unexpected engine dependency '+id);
 };
 engine._compile(ts.transpileModule(fs.readFileSync(engineFile,'utf8')+'\nexport { currentReviewRoute };\n',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,engineFile);
 const engineRepo={listProfiles:async()=>[{id:'p'}],listProviderConfigs:async()=>[structuredClone(config)],listProviderModels:async()=>[structuredClone(model)]};
 const engineRun={scope:{profileId:'p',viewerId:'v'},snapshot:savedSnapshot};
 const checked=await engine.exports.currentReviewRoute(engineRepo,engineRun);assert.equal(checked.config.credentialId,'credential-1');assert.deepEqual(checked.model.capabilities,caps);

 // Provider config change between the first and final full-route read is refused.
 let configReads=0;owned.listProviderConfigs=async()=>{configReads++;const c=structuredClone(config);if(configReads>=2)c.customOutputTokenField=undefined;return[c]};
 inserted=undefined;await assert.rejects(startSingleDreaming053({...base,candidate:candidate(1)}),/route changed during Start/);assert.equal(inserted,undefined);
 console.log('FG4 FINAL route integrity PASS: full credential/capability/transport route preserved and revalidated for V1/V2; stale changes refused');
})().catch(e=>{console.error(e);process.exitCode=1});
