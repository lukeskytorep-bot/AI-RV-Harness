const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Module=require('node:module');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');
const root=path.resolve(__dirname,'..');
const p=path.join(root,'src/dreaming/prepareSingleDreaming053.ts');
const js=ts.transpileModule(fs.readFileSync(p,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const calls=[];
const legacySnapshot=(version)=>({
  version, language:'en', fieldGuideLanguage:'en', fieldGuideContractVersion:1,
  modelRoute:'openrouter:model', sources:[{id:'s1'}],
  preparation:{route:{provider:'old',providerConfigId:'old',credentialFingerprint:'old',modelId:'old',normalizedBaseUrl:'old',capabilities:{reasoning:true}},memory:{legacy:true},resources:{budgets:[{kind:'review',tokens:1234}]}}
});
async function prepareDreaming(input){calls.push(['v1',input]);return {scope:{profileId:'p',viewerId:'v'},selection:{ids:['s1']},snapshot:legacySnapshot(1),blockers:['guide_choice','capacity']};}
async function prepareDreamingV2(input){calls.push(['v2',input]);return {selection:{ids:['s2']},snapshot:legacySnapshot(2),blockers:['guide_choice'],hypothesisContextTokens:777};}
async function readSingleDreamingMemory(){return {fieldGuideVersionId:'fg-7',viewerNotesVersionId:'vn-2',preparation:{route:{provider:'openrouter',providerConfigId:'cfg',credentialFingerprint:'fp',normalizedBaseUrl:'',modelId:'model'},memory:{fieldGuide:{versionId:'fg-7',sha256:'fgsha'},viewerNotes:{versionId:'vn-2',sha256:'vnsha'}}}};}
const m=new Module(p,module);m.filename=p;
m.require=id=>{
 if(id==='./prepare')return {prepareDreaming};
 if(id==='./prepareV2')return {prepareDreamingV2};
 if(id==='./singleDreamingMemory')return {readSingleDreamingMemory};
 throw Error('Unexpected dependency '+id);
};
m._compile(js,p);
const {prepareSingleDreaming053}=m.exports;
const baseRepo={
 getFieldGuideStorageContractVersion:async()=>2,
 singleFieldGuide:{getExistingFieldGuideBundle:async()=>null,listFieldGuideLegacyBaselines:async()=>[]},
 dreaming:{},dreamingV2:{}, listSingleDreaming053:async()=>[],
};
const profile={id:'p',cleanStart:false};
const identity={id:'v',profileId:'p',role:'viewer',routeStatus:'available',provider:'openrouter',providerConfigId:'cfg',credentialFingerprint:'fp',normalizedBaseUrl:'',modelId:'model'};
(async()=>{
 for(const version of [1,2]){
  const out=await prepareSingleDreaming053({repository:baseRepo,profile,identity,language:'en',version,requestedSessions:10,lexiconMode:'full',timeoutMs:1000});
  assert.equal(out.snapshot.version,version);
  assert.equal(out.snapshot.fieldGuideLanguage,undefined);
  assert.equal(out.snapshot.fieldGuideContractVersion,2);
  assert.equal(out.snapshot.fieldGuideVersionId,'fg-7');
  assert.equal(out.snapshot.viewerNotesVersionId,'vn-2');
  assert.deepEqual(out.snapshot.preparation.memory,{fieldGuide:{versionId:'fg-7',sha256:'fgsha'},viewerNotes:{versionId:'vn-2',sha256:'vnsha'}});
  assert.deepEqual(out.snapshot.preparation.route,{provider:'openrouter',providerConfigId:'cfg',credentialFingerprint:'fp',normalizedBaseUrl:'',modelId:'model',capabilities:{reasoning:true}});
  assert.ok(!out.blockers.includes('guide_choice'));
  if(version===1)assert.deepEqual(out.blockers,['capacity']); else assert.deepEqual(out.blockers,[]);
  if(version===2)assert.equal(out.diagnostics.hypothesisContextTokens,777);
 }
 assert.equal(calls.length,2);
 assert.equal(calls[0][1].repository.getFieldGuideStorageContractVersion instanceof Function,true);
 await assert.rejects(()=>prepareSingleDreaming053({repository:baseRepo,profile,identity:{...identity,routeStatus:'disabled'},language:'en',version:1,requestedSessions:10,lexiconMode:'full',timeoutMs:1000}),/unavailable/i);
 await assert.rejects(()=>prepareSingleDreaming053({repository:baseRepo,profile,identity:{...identity,profileId:'other'},language:'en',version:1,requestedSessions:10,lexiconMode:'full',timeoutMs:1000}),/does not belong/i);
 console.log('FG4 final prepare PASS: mature V1/V2 preparation projected to contract 2; route/memory rebased; legacy guide blocker removed; invalid viewer rejected');
})().catch(err=>{console.error(err);process.exitCode=1});
