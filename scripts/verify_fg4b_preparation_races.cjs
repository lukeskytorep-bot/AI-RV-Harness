/* FG-4B P2-07: independent real TypeScript transpilation with deterministic
 * interruption at the first asynchronous SHA. No production writes. */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Module=require('node:module');
const crypto=require('node:crypto');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');
const root=path.resolve(__dirname,'..');
const p=path.join(root,'src/dreaming/singleDreamingMemory.ts');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
let release,entered,gateEnabled;
async function sha256Text(s){
  if(gateEnabled){gateEnabled=false;entered();await new Promise(r=>release=r);}
  return hash(s);
}
const js=ts.transpileModule(fs.readFileSync(p,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const m=new Module(p,module);m.filename=p;
m.require=id=>{
 if(id==='../application/sha256')return {sha256Text};
 if(id==='../resources/systemPrompts')return {factoryViewerFieldGuide:lang=>'FACTORY:'+lang,isExactLegacyFactoryViewerEditable:s=>s==='factory-editable'};
 throw Error('Unexpected dependency '+id);
};
m._compile(js,p);
const {readSingleDreamingMemory}=m.exports;
async function scenario(label,change,expectRejected){
 let profile={id:'p',cleanStart:false},identity={id:'v',profileId:'p',role:'viewer',routeStatus:'available',provider:'openrouter',providerConfigId:'config',credentialFingerprint:'fingerprint',modelId:'model',normalizedBaseUrl:''};
 let baselines=[],writes=0,readCount=0;
 let storedProfile=structuredClone(profile),storedIdentity=structuredClone(identity);
 const repo={
  getFieldGuideStorageContractVersion:async()=>2,
  listProfiles:async()=>[structuredClone(storedProfile)],
  listAiIdentities:async()=>[structuredClone(storedIdentity)],
  singleFieldGuide:{
   getExistingFieldGuideBundle:async()=>{readCount++;return null},
   listFieldGuideLegacyBaselines:async()=>structuredClone(baselines),
   createFieldGuideVersion:async()=>{writes++;throw Error('READ ONLY!')},
  },
  getExistingViewerNoteBundle:async()=>null,
 };
 let started;
 const enteredPromise=new Promise(r=>started=r);
 entered=started;gateEnabled=true;
 const operation=readSingleDreamingMemory({repository:repo,profile,identity,language:'en'});
 await enteredPromise;
 change({profile,identity,baselines,setProfile:p=>storedProfile=p,setIdentity:i=>storedIdentity=i});
 release();
 if(expectRejected)await assert.rejects(operation,/changed|unavailable|legacy|binding/i,label);
 else await operation;
 assert.equal(writes,0,label+' must not write');
 console.log('PASS:',label,expectRejected?'rejected':'accepted','reads:',readCount);
}
(async()=>{
 await scenario('stable baseline control',()=>{},false);
 await scenario('custom baseline appears during SHA',s=>s.baselines.push({profileId:'p',resolutionStatus:'unresolved',originalContent:'custom'}),true);
 await scenario('caller identity fingerprint mutated during SHA',s=>{s.identity.credentialFingerprint='forged';s.setIdentity(structuredClone(s.identity));},true);
 await scenario('profile archived during SHA',s=>{s.profile.archivedAt='2026-12-11T00:00:00.000Z';s.setProfile(structuredClone(s.profile));},true);
 await scenario('route changed only in repository during SHA',s=>{const i=structuredClone(s.identity);i.modelId='new-model';s.setIdentity(i);},true);
 await scenario('clean start toggled during SHA',s=>{const p=structuredClone(s.profile);p.cleanStart=true;s.setProfile(p);},true);
})().catch(err=>{console.error(err);process.exitCode=1});
