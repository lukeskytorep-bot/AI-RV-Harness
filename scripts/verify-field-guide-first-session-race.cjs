/* This test executes the actual prepareSingleFieldGuide TS helper with narrow
 * deterministic dependency doubles. No application DB or provider calls.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash}=require('node:crypto');
const ts=require('typescript');
const text=fs.readFileSync(path.resolve(__dirname,'../src/aiCenter/prepareSingleFieldGuide.ts'),'utf8');
const js=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const sha=async s=>createHash('sha256').update(s).digest('hex');
const stub={
 '../application/sha256':{sha256Text:sha},
 '../resources/systemPrompts':{
  factoryViewerFieldGuide:lang=>`Factory ${lang}`,
  isExactLegacyFactoryViewerEditable:()=>false,
  stripKnownLockedBaseVocabulary:s=>s,
  buildEffectiveViewerPrompt:(lang,content)=>`Prompt ${lang}: ${content}`,
  VIEWER_PROMPT_VERSION:'test',
 },
 './memoryValidation':{estimateFieldGuideTokens:s=>Math.ceil(s.length/3.5*1.15)},
};
const moduleRef={exports:{}};
new Function('require','exports','module',js)(id=>{assert(stub[id],`Unexpected require ${id}`);return stub[id];},moduleRef.exports,moduleRef);
const {prepareSingleFieldGuideForViewer,SingleFieldGuideLinkRequiredError}=moduleRef.exports;
const identity={id:'viewer',profileId:'profile',role:'viewer',routeStatus:'available',modelId:'model',modelRoute:'route',provider:'openrouter',credentialFingerprint:'fp'};
const profile={id:'profile',cleanStart:false};
const now=()=> '2026-12-11T00:00:00.000Z';
function makeRepo(){
 let active=null, attempts=0, published=0;
 return {
  get active(){return active;},get attempts(){return attempts;},get published(){return published;},
  async getExistingFieldGuideBundle(id){assert.equal(id,identity.id);return active?{activeVersion:active,settings:{capacityTokens:2048}}:null;},
  async listFieldGuideLegacyBaselines(){return [];},
  async createFieldGuideVersion(input){
   attempts++;await Promise.resolve();
   if(active)throw Error('STALE_FIELD_GUIDE_BASE');
   published++;active={id:'version-1',aiIdentityId:identity.id,versionNumber:1,content:input.content,contentSha256:input.contentSha256,estimatedTokens:input.estimatedTokens,estimatorVersion:'conservative-char-v1',sourceSnapshot:input.sourceSnapshot};
   return active;
  },
 };
}
(async()=>{
 const repo=makeRepo();
 const [en,pl]=await Promise.all([
  prepareSingleFieldGuideForViewer({repository:repo,identity,profile,language:'en',now}),
  prepareSingleFieldGuideForViewer({repository:repo,identity,profile,language:'pl',now}),
 ]);
 assert.equal(en.versionId,pl.versionId);
 assert.equal(en.versionId,'version-1');assert.equal(en.content,pl.content);
 assert.equal(repo.attempts,2);assert.equal(repo.published,1);
 assert.equal((await prepareSingleFieldGuideForViewer({repository:repo,identity,profile,language:'pl',now})).versionId,'version-1');
 assert.equal(repo.attempts,2);
 const onlySettings=makeRepo();
 const realRead=onlySettings.getExistingFieldGuideBundle;
 onlySettings.getExistingFieldGuideBundle=async id=>await realRead(id)??{settings:{capacityTokens:2048}};
 const seeded=await prepareSingleFieldGuideForViewer({repository:onlySettings,identity,profile,language:'pl',now});
 assert.equal(seeded.versionId,'version-1');assert.equal(onlySettings.published,1);
 const failRepo=makeRepo();
 failRepo.createFieldGuideVersion=async ()=>{throw Error('Storage quota exceeded');};
 await assert.rejects(prepareSingleFieldGuideForViewer({repository:failRepo,identity,profile,language:'en',now}),/Storage quota exceeded/);
 const staleNoWinner=makeRepo();staleNoWinner.createFieldGuideVersion=async()=>{throw Error('STALE_FIELD_GUIDE_BASE');};
 await assert.rejects(prepareSingleFieldGuideForViewer({repository:staleNoWinner,identity,profile,language:'en',now}),/STALE_FIELD_GUIDE_BASE/);
 const wrongOwner=makeRepo();wrongOwner.createFieldGuideVersion=async()=>{throw Error('STALE_FIELD_GUIDE_BASE');};
 wrongOwner.getExistingFieldGuideBundle=async()=>({activeVersion:{id:'foreign',aiIdentityId:'other',content:'x',contentSha256:await sha('x'),sourceSnapshot:{sourceKind:'factory-baseline'}},settings:{capacityTokens:2048}});
 await assert.rejects(prepareSingleFieldGuideForViewer({repository:wrongOwner,identity,profile,language:'en',now}),/Viewer identity/);
 const blocked=makeRepo();blocked.listFieldGuideLegacyBaselines=async()=>[{id:'custom',resolutionStatus:'unresolved',originalContent:'custom'}];
 await assert.rejects(prepareSingleFieldGuideForViewer({repository:blocked,identity,profile,language:'en',now}),SingleFieldGuideLinkRequiredError);
 assert.equal(blocked.published,0);
 // Distinguish native invoke string rejection from Browser Error. Never accept
 // a substring inside rollback failure, regardless of thrown value shape.
 async function raceWithRejection(rejection, shouldReconcile){
   const candidate=makeRepo();
   const oldCreate=candidate.createFieldGuideVersion;
   candidate.createFieldGuideVersion=async input=>{try{return await oldCreate(input)}catch{throw rejection}};
   const result=await Promise.allSettled(['en','pl'].map(language=>prepareSingleFieldGuideForViewer({repository:candidate,identity,profile,language,now})));
   assert.equal(candidate.published,1);
   assert.equal(result.filter(item=>item.status==='fulfilled').length,shouldReconcile?2:1);
   if(shouldReconcile)assert.equal(result[0].value.versionId,result[1].value.versionId);
   else assert.equal(result.filter(item=>item.status==='rejected')[0].reason,rejection);
 }
 await raceWithRejection('STALE_FIELD_GUIDE_BASE',true);
 await raceWithRejection(Error('STALE_FIELD_GUIDE_BASE'),true);
 await raceWithRejection('rollback failed; STALE_FIELD_GUIDE_BASE',false);
 await raceWithRejection(Error('rollback failed; STALE_FIELD_GUIDE_BASE'),false);
 await raceWithRejection('prefix STALE_FIELD_GUIDE_BASE suffix',false);
 await raceWithRejection(Error('STALE_FIELD_GUIDE_BASE; integrity failed'),false);
 await raceWithRejection({message:'STALE_FIELD_GUIDE_BASE'},false);
 console.log('Concurrent Factory EN/PL first-writer wins: PASS; single published version; settings-only first append PASS; stale without winner rejected; quota error preserved; foreign owner rejected; unresolved legacy blocked.');
})().catch(err=>{console.error(err);process.exitCode=1;});
