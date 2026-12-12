/* Regression gate for the safe FG-3B compatibility bridge.
 * It deliberately exercises the historical Browser repository against a format-2
 * marker, without starting an actual migration or requiring native dependencies.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
let ts;
try { ts = require('typescript'); }
catch { throw Error('Run after npm ci so the project TypeScript compiler is available.'); }
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root,'src/storage/browser/fieldGuideRepository.ts'),'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'rvh-fg-legacy-'));
class MemoryStorage {
  constructor(){this.map = new Map();}
  get length(){return this.map.size;}
  key(i){return [...this.map.keys()][i] ?? null;}
  getItem(key){return this.map.get(key) ?? null;}
  setItem(key,value){this.map.set(key,String(value));}
  removeItem(key){this.map.delete(key);}
  clear(){this.map.clear();}
  digest(){return crypto.createHash('sha256').update(JSON.stringify([...this.map])).digest('hex');}
}
(async()=>{
  try {
    const directory=path.join(tmp,'storage','browser');fs.mkdirSync(directory,{recursive:true});
    const result=ts.transpileModule(source,{fileName:'fieldGuideRepository.ts',compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
    assert.equal(result.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,'legacy repository syntax');
    fs.writeFileSync(path.join(directory,'fieldGuideRepository.js'),result.outputText);
    fs.writeFileSync(path.join(tmp,'storage','repository.js'),"exports.nowIso=()=> '2026-12-11T00:00:00.000Z'; exports.createId=(prefix)=>prefix+'_unit';\n");
    const {BrowserFieldGuideRepository}=require(path.join(directory,'fieldGuideRepository.js'));
    const storage=new MemoryStorage();storage.setItem('rvh.dev.ai_identities',JSON.stringify([{id:'viewer',role:'viewer',profileId:'profile'}]));
    const repository=new BrowserFieldGuideRepository({storage});
    assert.equal((await repository.getFieldGuideBundle('viewer','en')).language,'en','legacy 052 baseline must still work');
    storage.setItem('rvh.dev.field_guide_format','2');const preserved=storage.digest();
    const calls=[
      ()=>repository.getFieldGuideBundle('viewer','pl'),
      ()=>repository.getExistingFieldGuideBundle('viewer','pl'),
      ()=>repository.listFieldGuideVersions('viewer','pl'),
      ()=>repository.listFieldGuideActivationEvents('viewer','pl'),
      ()=>repository.listFieldGuideLegacyBaselines('profile'),
      ()=>repository.setFieldGuideCapacity('viewer','pl',512),
      ()=>repository.restoreFieldGuideVersion('viewer','pl','historical'),
      ()=>repository.createFieldGuideVersion({aiIdentityId:'viewer',language:'pl',content:'',sourceSnapshot:{},estimatedTokens:0,activationSource:'initial_version'}),
    ];
    for (const call of calls) {
      await assert.rejects(call(),/Legacy Field Guide repository cannot read or write migrated memory/);
      assert.equal(storage.digest(),preserved,'legacy access must not mutate canonical format-2 memory');
    }
    for (const file of ['src/storage/repository.ts','src/storage/browserRepository.ts','src/storage/sqliteRepository.ts']) {
      assert.match(fs.readFileSync(path.join(root,file),'utf8'),/singleFieldGuide/,'new contract missing in '+file);
    }
    console.log('FG3B bridge: legacy 052 read PASS; 8/8 legacy operations refused after format 2, no mutation; sidecar contracts PASS');
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
})().catch(err=>{console.error(err);process.exitCode=1;});
