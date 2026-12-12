/* Executes production TypeScript with a deterministic in-memory lease adapter.
 * It is NOT a native SQLite/SQLx integration or a real provider call. */
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const Module=require('node:module');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');
const root=path.resolve(__dirname,'..');
const filename=path.join(root,'src/dreaming/runSingleDreaming053Lease.ts');
const source=fs.readFileSync(filename,'utf8');
const {outputText}=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
const m=new Module(filename,module);m._compile(outputText,filename);
const {runSingleDreaming053Lease,DreamingLeaseLost}=m.exports;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function fixture(v){
  const scope={profileId:'p',viewerId:'v'};let run={id:'run'+v,scope:{...scope},revision:1,
    progress:{phase:'running',owner:'owner',ownerEpoch:1,expiresAt:Date.now()+30_000,attempts:[]},
    snapshot:{version:v}};
  const counters={renew:0,checkpoint:0,settle:0,pause:0};let hijack=false,failRenew=false;
  const check=(rev,owner,epoch)=>{
    if(hijack||run.revision!==rev||owner!==run.progress.owner||epoch!==run.progress.ownerEpoch||run.progress.expiresAt<=Date.now())
      throw Error('STALE_DREAMING_REVISION');
  };
  const store={
    async renew(s,id,rev,owner,epoch){check(rev,owner,epoch);counters.renew++;run=structuredClone(run);run.revision++;run.progress.expiresAt=Date.now()+30_000;if(failRenew)throw Error('native lease lost');return structuredClone(run)},
    async checkpoint(s,id,rev,owner,epoch,attempts){check(rev,owner,epoch);counters.checkpoint++;run=structuredClone(run);run.revision++;run.progress.attempts=structuredClone(attempts);return structuredClone(run)},
    async settleMemory(s,id,rev,owner,epoch,stage,plan,versionId){check(rev,owner,epoch);assert.equal(stage,'field_guide');assert.equal(plan.mode,'no_change');counters.settle++;return {status:'no_change',versionId:null}},
    async pause(s,id,rev,owner,epoch){check(rev,owner,epoch);counters.pause++;run=structuredClone(run);run.revision++;run.progress.phase='paused';run.progress.owner=null;run.progress.expiresAt=0;return structuredClone(run)},
  };
  return {scope,store,counters,initial:structuredClone(run),getRun:()=>structuredClone(run),hijack:()=>{hijack=true},failRenew:()=>{failRenew=true}};
}
(async()=>{
 for(const v of [1,2]){
  const f=fixture(v), attempts=[{step:'original'}];
  const p=runSingleDreaming053Lease({store:f.store,scope:f.scope,run:f.initial,owner:'owner',heartbeatMs:7},async ctx=>{
    await wait(35); // multiple heartbeat ticks during an outstanding provider call
    const checkpoint=ctx.checkpoint(attempts);attempts[0].step='tampered';
    await checkpoint;
    await ctx.settleMemory('field_guide',{mode:'no_change'},null);
    return 'done';
  });
  f.scope.viewerId='foreign';
  const done=await p;
  assert.equal(done.value,'done');assert.equal(done.run.progress.phase,'paused');
  assert.ok(f.counters.renew>=2);assert.equal(f.counters.checkpoint,1);assert.equal(f.counters.settle,1);assert.equal(f.counters.pause,1);
  assert.equal(done.run.progress.attempts[0].step,'original');
  const stop=fixture(v),stopController=new AbortController();let contextAfterStop;
  const stopping=runSingleDreaming053Lease({store:stop.store,scope:stop.scope,run:stop.initial,owner:'owner',heartbeatMs:7,stopSignal:stopController.signal},async ctx=>{
    contextAfterStop=ctx;
    return new Promise(()=>{}); // non-cooperative provider, stop must still settle the owned lease
  });
  await wait(12);stopController.abort(Error('STOP'));
  await assert.rejects(stopping,/STOP/);assert.equal(stop.counters.pause,1);
  await assert.rejects(contextAfterStop.checkpoint([{step:'late'}]),/STOP|finished/);
  const lost=fixture(v);
  const losing=runSingleDreaming053Lease({store:lost.store,scope:lost.scope,run:lost.initial,owner:'owner',heartbeatMs:7},async ctx=>{
    return new Promise(()=>{});
  });
  await wait(12);lost.hijack();
  await assert.rejects(losing,e=>e instanceof DreamingLeaseLost);
  assert.equal(lost.counters.pause,0); // never pause a lease acquired by somebody else
  const early=fixture(v),earlyStop=new AbortController();earlyStop.abort(Error('pre-start STOP'));
  await assert.rejects(runSingleDreaming053Lease({store:early.store,scope:early.scope,run:early.initial,owner:'owner',stopSignal:earlyStop.signal,heartbeatMs:7},async()=>''),/pre-start STOP/);
  assert.equal(early.counters.pause,1); // no leaked owner if STOP raced with claim
  const rejected=fixture(v);rejected.initial.progress.owner='someone-else';
  await assert.rejects(runSingleDreaming053Lease({store:rejected.store,scope:rejected.scope,run:rejected.initial,owner:'owner',heartbeatMs:7},async()=>''),/Invalid or unowned/);
  console.log(`V${v}: provider heartbeat, serial CAS/checkpoint/settlement, freeze, STOP/pause, takeover fail-closed PASS`);
 }
})().catch(err=>{console.error(err);process.exitCode=1});
