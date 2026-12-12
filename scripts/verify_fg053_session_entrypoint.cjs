/* Regression harness for the REAL prepareFieldGuideForSession source with mocked
   external identity/storage dependencies. NOT an end-to-end UI/Tauri test. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');
let ts;
try { ts = require('typescript'); } catch { ts = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'typescript')); }
const root = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(root,'src/aiCenter/fieldGuide.ts'),'utf8');
const js = ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const identities = {id:'viewer-1',profileId:'profile-1',role:'viewer',routeStatus:'available',modelRoute:'m',provider:'openrouter'};
const called=[];
class SingleFieldGuideLinkRequiredError extends Error {constructor(profileId,baselineIds){super('link required');this.profileId=profileId;this.baselineIds=baselineIds;}}
const readerPath = path.join(root, 'src/aiCenter/fieldGuideRead.ts');
const reader = new Module(readerPath, module);
reader._compile(ts.transpileModule(fs.readFileSync(readerPath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, readerPath);
const mocks={
 './fieldGuideRead': reader.exports,
 './prepareSingleFieldGuide':{
    SingleFieldGuideLinkRequiredError,
    async prepareSingleFieldGuideForViewer(input){called.push('single:'+input.language);if(input.profile.failLink)throw new SingleFieldGuideLinkRequiredError(input.profile.id,['baseline-1']);return {fieldGuideContractVersion:2,aiIdentityId:input.identity.id,versionId:'canonical-v1',versionNumber:1,content:'one guide',contentSha256:'hash',estimatedTokens:3,estimatorVersion:'conservative-char-v1',capacityTokens:2048,modelRoute:'m',capturedAt:'now',sourceKind:'factory-baseline'};}
 },
 './memoryValidation':{estimateFieldGuideTokens:()=>1},
 '../application/sha256':{sha256Text:async()=> 'hash'},
 '../resources/systemPrompts':{factoryViewerFieldGuide:()=> 'factory',isExactLegacyFactoryViewerEditable:()=>false,stripKnownLockedBaseVocabulary:c=>c,buildEffectiveViewerPrompt:(l,c)=>l+':'+c,VIEWER_PROMPT_VERSION:'v'},
 './viewerIdentitySelection':{requireExistingViewerIdentity:async()=>identities},
 './viewerIdentityRoute':{ensureViewerIdentityForRoute:async()=>identities},
};
const filename=path.join(root,'src/aiCenter/fieldGuide.ts');
const m=new Module(filename,module);m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));
const original=m.require.bind(m);
m.require=(id)=>mocks[id]??original(id);
m._compile(js,filename);
const {prepareFieldGuideForSession,FieldGuideLinkRequiredError}=m.exports;
const profile={id:'profile-1',name:'P',createdAt:'now',updatedAt:'now'};
const base={profile,providerConfig:{},model:{route:'m'},aiIdentityId:'viewer-1'};
(async()=>{
 let oldCalls=0;
 let repo={getFieldGuideStorageContractVersion:async()=>2,singleFieldGuide:{},getFieldGuideBundle:async()=>{oldCalls++;throw Error('legacy access forbidden');},dreaming:{commonGuideLanguage:async()=>{oldCalls++;throw Error('legacy pin forbidden');}}};
 const en=await prepareFieldGuideForSession({...base,repository:repo,language:'en'});
 const pl=await prepareFieldGuideForSession({...base,repository:repo,language:'pl'});
 assert.equal(en.versionId,pl.versionId);assert.equal(en.fieldGuideContractVersion,2);assert.equal(en.language,'en');assert.equal(pl.language,'pl');assert.equal(oldCalls,0);
 assert.deepEqual(called,['single:en','single:pl']);
 console.log('PASS: new RV/Chat/Training shared entrypoint uses one canonical version across EN/PL; no legacy pin');
 try{await prepareFieldGuideForSession({...base,repository:repo,profile:{...profile,failLink:true},language:'en'});assert.fail('expected error');}
 catch(e){assert.ok(e instanceof FieldGuideLinkRequiredError);assert.deepEqual(e.baselineIds,['baseline-1']);}
 console.log('PASS: original UI link-required exception semantics retained');
 const historical={aiIdentityId:'viewer-1',language:'en',id:'historical-v2',versionNumber:2,content:'old guide',contentSha256:'hash',estimatedTokens:3,sourceSnapshot:{sourceKind:'factory-baseline'}};
 const oldrepo={getFieldGuideStorageContractVersion:async()=>1,dreaming:{commonGuideLanguage:async()=>null},getFieldGuideBundle:async()=>({activeVersion:historical,settings:{capacityTokens:2048}})};
 const legacy=await prepareFieldGuideForSession({...base,repository:oldrepo,language:'en'});
 assert.equal(legacy.versionId,'historical-v2');assert.equal(legacy.fieldGuideContractVersion,undefined);
 console.log('PASS: 052 route retains original language-keyed session behaviour');
 const broken={getFieldGuideStorageContractVersion:async()=>2};
 await assert.rejects(prepareFieldGuideForSession({...base,repository:broken,language:'en'}),/repository unavailable/);
 console.log('PASS: 053 with missing canonical repository fails closed');
})().catch(err=>{console.error(err);process.exitCode=1;});
