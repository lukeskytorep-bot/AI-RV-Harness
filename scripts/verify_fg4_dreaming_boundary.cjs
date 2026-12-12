/* Offline regression of actual transpiled FG4 boundary and read-only memory code.
 * This does not exercise the production Dreaming run/settlement writer. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const crypto = require('node:crypto');
let ts; try {ts=require('typescript')} catch {ts=require('/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript')}
const root=path.resolve(__dirname,'..');
const hash=(text)=>crypto.createHash('sha256').update(text).digest('hex');
function load(rel, mocks){
 const filename=path.join(root,rel);const code=fs.readFileSync(filename,'utf8');
 const js=ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const m=new Module(filename,module);m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));
 const baseRequire=m.require.bind(m);m.require=id=>Object.hasOwn(mocks,id)?mocks[id]:baseRequire(id);m._compile(js,filename);return m.exports;
}
const {assertLegacyDreamingCreationContract}=load('src/dreaming/singleDreamingBoundary.ts',{});
const {readSingleDreamingMemory}=load('src/dreaming/singleDreamingMemory.ts',{
 '../application/sha256':{sha256Text:async text=>hash(text)},
 '../resources/systemPrompts':{factoryViewerFieldGuide:lang=>`FACTORY:${lang}`,isExactLegacyFactoryViewerEditable:s=>s==='factory-editable'},
});
const profile={id:'p',cleanStart:false};
const identity={id:'v',profileId:'p',role:'viewer',routeStatus:'available',provider:'openrouter',providerConfigId:'config',credentialFingerprint:'fingerprint',modelId:'model',normalizedBaseUrl:''};
let writes=0, reads=0;
let guide=null,notes=null,legacy=[];
const repository={
 listProfiles: async()=>[profile],
 listAiIdentities: async()=>[identity],
 getFieldGuideStorageContractVersion:async()=>2,
 singleFieldGuide:{
  getExistingFieldGuideBundle:async()=>{reads++;return guide},
  listFieldGuideLegacyBaselines:async()=>legacy,
  createFieldGuideVersion:async()=>{writes++;throw Error('MUST NEVER WRITE FROM DRY RUN')},
 },
 getExistingViewerNoteBundle:async()=>{reads++;return notes},
};
(async()=>{
 await assert.rejects(assertLegacyDreamingCreationContract(repository),/DREAMING_053_FENCED_WRITER_REQUIRED/);
 await assertLegacyDreamingCreationContract({getFieldGuideStorageContractVersion:async()=>1});
 console.log('PASS: V1/V2 legacy write path denied after 053, permitted on 052');
 const en=await readSingleDreamingMemory({repository,profile,identity,language:'en'});
 const pl=await readSingleDreamingMemory({repository,profile,identity,language:'pl'});
 assert.equal(en.fieldGuideContractVersion,2);assert.equal(en.fieldGuideVersionId,null);
 assert.equal(en.preparation.memory.fieldGuide.content,'FACTORY:en');
 assert.equal(pl.preparation.memory.fieldGuide.content,'FACTORY:pl');
 assert.equal(writes,0);
 console.log('PASS: read-only first factory locale baseline; no writes');
 guide={settings:{capacityTokens:512},activeVersion:{id:'shared-1',aiIdentityId:'v',content:'SHARED',contentSha256:hash('SHARED')}};
 notes={settings:{capacityTokens:1024,activeVersionId:'note-1'},activeVersion:{id:'note-1',aiIdentityId:'v',content:'NOTES',contentSha256:hash('NOTES')}};
 const crossEn=await readSingleDreamingMemory({repository,profile,identity,language:'en'});
 const crossPl=await readSingleDreamingMemory({repository,profile,identity,language:'pl'});
 assert.equal(crossEn.preparation.memory.fieldGuide.content,crossPl.preparation.memory.fieldGuide.content);
 assert.equal(crossEn.fieldGuideVersionId,crossPl.fieldGuideVersionId);
 assert.equal(crossEn.preparation.memory.fieldGuide.capacityTokens,512);
 assert.equal(crossEn.viewerNotesVersionId,'note-1');assert.equal(writes,0);
 assert(!Object.hasOwn(crossEn.preparation.memory,'guideBases'));
 assert(!Object.hasOwn(crossEn,'fieldGuideLanguage'));
 console.log('PASS: one canonical guide for EN/PL, independent Viewer Notes, no legacy pins');
 guide={...guide,activeVersion:{...guide.activeVersion,contentSha256:hash('TAMPER')}};
 await assert.rejects(readSingleDreamingMemory({repository,profile,identity,language:'en'}),/hash mismatch/);
 console.log('PASS: tampered canonical document rejected');
 // A previously linked active canonical guide takes precedence over a stale
 // unresolved legacy baseline. Guard only applies when there is no active guide.
 guide={settings:{capacityTokens:512},activeVersion:{id:'shared-2',aiIdentityId:'v',content:'APPROVED',contentSha256:hash('APPROVED')}};
 notes=null;legacy=[{resolutionStatus:'unresolved',originalContent:'custom'}];
 const linked=await readSingleDreamingMemory({repository,profile,identity,language:'en'});
 assert.equal(linked.fieldGuideVersionId,'shared-2');
 console.log('PASS: existing active guide is not blocked by stale unresolved baseline');
 guide=null;notes=null;legacy=[{resolutionStatus:'unresolved',originalContent:'custom'}];
 await assert.rejects(readSingleDreamingMemory({repository,profile,identity,language:'pl'}),/Unresolved custom legacy/);
 console.log('PASS: unresolved custom baseline rejected');
 legacy=[];profile.cleanStart=true;const clean=await readSingleDreamingMemory({repository,profile,identity,language:'en'});
 assert.equal(clean.preparation.memory.fieldGuide.content,'');assert.equal(writes,0);
 console.log('PASS: Clean Start empty; dry run never publishes memory');
})().catch(err=>{console.error(err);process.exitCode=1;});

// Verify BOTH real preparation modules invoke the boundary before legacy
// repository reads/side effects, including Start and Dry Run.
(async()=>{
 let accidental=0;
 const boundary={assertLegacyDreamingCreationContract:async repo=>{
   if(await repo.getFieldGuideStorageContractVersion()===2)throw Error('DREAMING_053_FENCED_WRITER_REQUIRED');
 }};
 for(const [rel,methods] of [
   ['src/dreaming/prepare.ts',['prepareDreaming','startPreparedDreaming']],
   ['src/dreaming/prepareV2.ts',['prepareDreamingV2','startPreparedDreamingV2']],
 ]){
  const filename=path.join(root,rel);const source=fs.readFileSync(filename,'utf8');
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const m=new Module(filename,module);m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));
  m.require=id=>id==='./singleDreamingBoundary'?boundary:{};
  m._compile(compiled,filename);
  for(const name of methods){
    const repo={getFieldGuideStorageContractVersion:async()=>2,get dreaming(){accidental++;throw Error('legacy Dreaming store accessed');}};
    await assert.rejects(m.exports[name]({repository:repo,language:'en'},{}),/DREAMING_053_FENCED_WRITER_REQUIRED/,rel+' '+name);
  }
 }
 assert.equal(accidental,0);
 console.log('PASS: V1/V2 real Dry Run and Start entrypoints reject 053 before touching legacy store');
})().catch(err=>{console.error(err);process.exitCode=1;});
