/* Start input mutation negative test using actual transpiled TS + controlled owner. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');const file=path.resolve(__dirname,'../src/dreaming/startSingleDreaming053.ts');
let release;const barrier=new Promise(r=>release=r);let given;
const caps={};const identityFrozen={id:'original-viewer',profileId:'original',role:'viewer',routeStatus:'available',provider:'p',providerConfigId:'cfg',credentialFingerprint:'fp',modelId:'m',modelRoute:'route'};
const route={provider:'p',providerConfigId:'cfg',credentialId:'cred',credentialFingerprint:'fp',normalizedBaseUrl:null,modelId:'m',capabilities:caps,streamingMode:'streaming',customOutputTokenField:null};
const memory={fieldGuide:{versionId:null,content:'',sha256:'f'},viewerNotes:{versionId:null,content:'',sha256:'n'}};
const proof={fieldGuideVersionId:null,viewerNotesVersionId:null,preparation:{route:{provider:'p',providerConfigId:'cfg',credentialFingerprint:'fp',modelId:'m',normalizedBaseUrl:null},memory}};
const m=new Module(file,module);m.filename=file;m.require=id=>{
 if(id==='./singleDreamingMemory')return{readSingleDreamingMemory:async({profile,identity})=>{assert.equal(profile.id,'original');assert.equal(identity.id,'original-viewer');return structuredClone(proof)}};
 if(id==='../aiCenter/viewerIdentitySelection')return{requireExistingViewerIdentity:async()=>structuredClone(identityFrozen)};
 if(id==='../providers/capacityPreflight')return{streamingTransportMode:()=> 'streaming'};throw Error(id)
};
m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,file);const {startSingleDreaming053}=m.exports;
const owned={singleDreaming053:{async insert(scope,id,snapshot){given={scope,id,snapshot};return given}},listProviderConfigs:async()=>[{id:'cfg',provider:'p',credentialId:'cred',enabled:true}],listProviderModels:async()=>[{providerConfigId:'cfg',provider:'p',modelId:'m',route:'route',capabilities:caps}],listAiIdentities:async()=>[structuredClone(identityFrozen)]};
const repository={async withWorkflowOwnership(_scope,cb){await barrier;return cb(owned)}};
(async()=>{const profile={id:'original'},identity=structuredClone(identityFrozen),candidate={version:2,language:'en',modelRoute:'route',sources:[{sessionId:'s',eventId:'e',text:'original'}],preparation:{route:structuredClone(route),memory:structuredClone(memory),resources:{}}};const pending=startSingleDreaming053({repository,profile,identity,language:'en',runId:'run',candidate});profile.id='mutated';identity.id='mutated';candidate.sources[0].text='mutated';candidate.preparation.route.credentialId='mutated';release();await pending;assert.equal(given.scope.profileId,'original');assert.equal(given.scope.viewerId,'original-viewer');assert.equal(given.snapshot.sources[0].text,'original');assert.equal(given.snapshot.preparation.route.credentialId,'cred');console.log('FG4B3 Start: profile, identity, candidate and complete provider route frozen before ownership await: PASS')})().catch(err=>{console.error(err);process.exitCode=1});
