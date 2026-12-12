/* Executes transpiled production boundary/driver on a deterministic fake.
 * Does not simulate native Tauri or actual provider traffic. */
const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const Module=require('node:module');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');
const root=path.resolve(__dirname,'..');
function transpile(file){return ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;}
const driverPath=path.join(root,'src/dreaming/runSingleDreaming053Lease.ts');const driver=new Module(driverPath,module);driver._compile(transpile(driverPath),driverPath);
const resumePath=path.join(root,'src/dreaming/resumeSingleDreaming053.ts');const mod=new Module(resumePath,module);
mod.require=id=>{if(id==='./runSingleDreaming053Lease')return driver.exports;throw Error(id)};
mod._compile(transpile(resumePath),resumePath);
const {resumeSingleDreaming053}=mod.exports;
const wait=n=>new Promise(r=>setTimeout(r,n));
(async()=>{
 for(const v of [1,2]){
  const scope={profileId:'p',viewerId:'v'};let inOwnership=false;
  let run={id:'run'+v,scope:{...scope},revision:0,snapshot:{version:v,fieldGuideContractVersion:2},progress:{phase:'paused',owner:null,ownerEpoch:0,expiresAt:0,attempts:[]}};
  const abort=new AbortController();let renew=0,pause=0,claim=0;
  function valid(rev,owner,epoch){if(!inOwnership||run.revision!==rev||run.progress.owner!==owner||run.progress.ownerEpoch!==epoch)throw Error('owner/CAS');}
  const store={
    async read(s,id){assert.ok(inOwnership);return structuredClone(run)},
    async claim(s,id,owner){assert.ok(inOwnership);assert.equal(run.progress.phase,'paused');claim++;run={...run,revision:run.revision+1,progress:{...run.progress,phase:'running',owner,ownerEpoch:run.progress.ownerEpoch+1,expiresAt:Date.now()+30_000}};return structuredClone(run)},
    async renew(s,id,rev,owner,epoch){valid(rev,owner,epoch);renew++;run={...run,revision:run.revision+1,progress:{...run.progress,expiresAt:Date.now()+30_000}};return structuredClone(run)},
    async checkpoint(s,id,rev,owner,epoch,attempts){valid(rev,owner,epoch);run={...run,revision:run.revision+1,progress:{...run.progress,attempts:structuredClone(attempts)}};return structuredClone(run)},
    async settleMemory(s,id,rev,owner,epoch,stage,plan,version){valid(rev,owner,epoch);return {status:'no_change',versionId:null}},
    async pause(s,id,rev,owner,epoch){valid(rev,owner,epoch);pause++;run={...run,revision:run.revision+1,progress:{...run.progress,phase:'paused',owner:null,expiresAt:0}};return structuredClone(run)}
  };
  const repository={async withWorkflowOwnership(request,fn){assert.equal(request.profileId,'p');inOwnership=true;try{return await fn({singleDreaming053:store},abort.signal)}finally{inOwnership=false}}};
  const input={repository,scope,owner:'worker',runId:'run'+v,heartbeatMs:7,work:async ctx=>{await wait(22);await ctx.checkpoint([{note:'safe'}]);return 'complete'}};
  const first=await resumeSingleDreaming053(input);assert.equal(first.value,'complete');assert.equal(claim,1);assert.ok(renew>=2);assert.equal(pause,1);assert.equal(run.progress.phase,'paused');assert.equal(run.progress.attempts[0].note,'safe');
  const second=await resumeSingleDreaming053({...input,work:async ctx=>'resume-ok'});assert.equal(second.value,'resume-ok');assert.equal(claim,2);assert.equal(run.progress.ownerEpoch,2);assert.equal(pause,2);
  const noWriter={async withWorkflowOwnership(s,fn){return fn({},new AbortController().signal)}};
  await assert.rejects(resumeSingleDreaming053({...input,repository:noWriter}),/unavailable/);
  console.log(`V${v}: ownership held during provider, renew/checkpoint/pause; next Resume new epoch PASS`);
 }
})().catch(err=>{console.error(err);process.exitCode=1});
