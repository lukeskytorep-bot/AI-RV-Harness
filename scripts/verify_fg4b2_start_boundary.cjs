/* TypeScript Start boundary with controlled AppRepository. Verifies ownership,
 * complete provider route retention and stale preparation refusal. */
const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const Module=require('node:module');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');
const file=path.resolve(__dirname,'../src/dreaming/startSingleDreaming053.ts');let calls=[];
const caps={inputModalities:['text'],outputModalities:['text'],supportsVision:false,supportsStreaming:true,reasoning:{supported:false,efforts:[],confidence:'verified'},temperature:{supported:true,confidence:'verified'},supportedParameters:[],source:'provider',capturedAt:'x'};
const identity={id:'v',profileId:'p',role:'viewer',routeStatus:'available',provider:'openrouter',providerConfigId:'config',credentialFingerprint:'fp',modelId:'model',modelRoute:'m'};
const config={id:'config',provider:'openrouter',credentialId:'credential-1',enabled:true,customOutputTokenField:null};
const model={providerConfigId:'config',provider:'openrouter',modelId:'model',route:'m',capabilities:caps};
const route={provider:'openrouter',providerConfigId:'config',credentialId:'credential-1',credentialFingerprint:'fp',normalizedBaseUrl:null,modelId:'model',capabilities:caps,streamingMode:'streaming',customOutputTokenField:null};
const proof={fieldGuideVersionId:'guide1',viewerNotesVersionId:null,preparation:{route:{provider:'openrouter',providerConfigId:'config',credentialFingerprint:'fp',modelId:'model',normalizedBaseUrl:null},memory:{fieldGuide:{versionId:'guide1',content:'content',sha256:'proof',capacityTokens:2048},viewerNotes:{versionId:null,content:'',sha256:'empty',capacityTokens:1024}}}};
const m=new Module(file,module);m.filename=file;m.require=id=>{
 if(id==='./singleDreamingMemory')return{readSingleDreamingMemory:async()=>{calls.push('prepare');return structuredClone(proof)}};
 if(id==='../aiCenter/viewerIdentitySelection')return{requireExistingViewerIdentity:async()=>structuredClone(identity)};
 if(id==='../providers/capacityPreflight')return{streamingTransportMode:()=> 'streaming'};
 throw Error('Unexpected dependency '+id);
};
m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {startSingleDreaming053}=m.exports;
const owned={singleDreaming053:{async insert(scope,id,snap){calls.push('insert');assert.equal(scope.profileId,'p');assert.equal(scope.viewerId,'v');return{id,snapshot:snap}}},listProviderConfigs:async()=>[structuredClone(config)],listProviderModels:async()=>[structuredClone(model)],listAiIdentities:async()=>[structuredClone(identity)]};
const repository={async withWorkflowOwnership(scope,action){calls.push('owner');assert.equal(scope.profileId,'p');return action(owned)}};
const base={repository,profile:{id:'p'},identity:structuredClone(identity),language:'en',runId:'new-run'};
const valid={version:1,language:'en',modelRoute:'m',sources:[{sessionId:'s',eventId:'e',text:'source'}],preparation:{resources:{},route:structuredClone(route),memory:structuredClone(proof.preparation.memory)}};
(async()=>{
 const result=await startSingleDreaming053({...base,candidate:valid});assert.equal(result.snapshot.fieldGuideContractVersion,2);assert.equal(result.snapshot.fieldGuideVersionId,'guide1');assert.deepEqual(result.snapshot.preparation.route,route);assert.ok(calls.includes('insert'));
 for(const field of ['fieldGuideLanguage','fieldGuideVersionId']){calls=[];const bad=structuredClone(valid);bad[field]=field==='fieldGuideLanguage'?'pl':'wrong';await assert.rejects(startSingleDreaming053({...base,candidate:bad}),/legacy|stale/);assert.ok(!calls.includes('insert'))}
 for(const which of ['route','memory']){calls=[];const bad=structuredClone(valid);bad.preparation[which]={forged:true};await assert.rejects(startSingleDreaming053({...base,candidate:bad}),/route is stale|memory is stale/);assert.ok(!calls.includes('insert'))}
 calls=[];await assert.rejects(startSingleDreaming053({...base,candidate:{...valid,language:'pl'}}),/mismatched/);assert.deepEqual(calls,[]);
 console.log('FG4B2: V1/V2 contract-2 Start ownership, full route, fresh canonical preparation, stale route/memory/legacy refusal: PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
