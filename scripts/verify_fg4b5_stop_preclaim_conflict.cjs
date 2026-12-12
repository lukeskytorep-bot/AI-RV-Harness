/* Independent deterministic regression of P2-09, P3-02 and settlement conflicts. */
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const Module=require('node:module');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');
const root=path.resolve(__dirname,'..');
function load(relative,req){const file=path.join(root,relative);const m=new Module(file,module);if(req)m.require=req;m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,file);return m.exports}
const driver=load('src/dreaming/runSingleDreaming053Lease.ts');
const {resumeSingleDreaming053}=load('src/dreaming/resumeSingleDreaming053.ts', id=>{if(id==='./runSingleDreaming053Lease')return driver;throw Error(id)});
function deferred(){let release;const promise=new Promise(resolve=>release=resolve);return {promise,release}}
function fixture(v){const scope={profileId:'p',viewerId:'v'};let run={id:'run'+v,scope,revision:0,snapshot:{version:v,fieldGuideContractVersion:2},progress:{phase:'paused',owner:null,ownerEpoch:0,expiresAt:0,attempts:[]}};let claims=0,pauses=0,forceStatus='no_change',renewGate=null, pauseGate=null;const check=(rev,owner,epoch)=>{if(run.revision!==rev||run.progress.owner!==owner||run.progress.ownerEpoch!==epoch)throw Error('STALE_DREAMING_REVISION')};const bump=()=>{run=structuredClone(run);run.revision++;return structuredClone(run)};
const store={
 async read(){return structuredClone(run)},
 async claim(s,id,owner){claims++;run.progress.phase='running';run.progress.owner=owner;run.progress.ownerEpoch++;run.progress.expiresAt=Date.now()+30000;return bump()},
 async renew(s,id,rev,owner,epoch){check(rev,owner,epoch);if(renewGate)await renewGate.promise;run.progress.expiresAt=Date.now()+30000;return bump()},
 async pause(s,id,rev,owner,epoch){check(rev,owner,epoch);if(pauseGate)await pauseGate.promise;pauses++;run.progress.phase='paused';run.progress.owner=null;run.progress.expiresAt=0;return bump()},
 async checkpoint(s,id,rev,owner,epoch,attempts){check(rev,owner,epoch);run.progress.attempts=structuredClone(attempts);return bump()},
 async settleMemory(s,id,rev,owner,epoch){check(rev,owner,epoch);return {status:forceStatus,versionId:null}},
};return {store,scope,get run(){return structuredClone(run)},get claims(){return claims},get pauses(){return pauses},setStatus:s=>forceStatus=s,gateRenew:g=>renewGate=g,gatePause:g=>pauseGate=g}}
const spin=async predicate=>{for(let i=0;i<1000;i++){if(predicate())return;await new Promise(r=>setImmediate(r))}throw Error('condition not reached')};
(async()=>{for(const v of [1,2]){
  const invalid=fixture(v),repository={withWorkflowOwnership:async (_s,fn)=>fn({singleDreaming053:invalid.store},new AbortController().signal)};
  await assert.rejects(resumeSingleDreaming053({repository,scope:invalid.scope,runId:invalid.run.id,owner:'o',heartbeatMs:15000,work:async()=>''}),/heartbeat/);
  assert.equal(invalid.claims,0,'invalid heartbeat must not claim');
  const f=fixture(v);const claimed=await f.store.claim(f.scope,f.run.id,'o');const stop=new AbortController();const gate=deferred();f.gateRenew(gate);let entered=false;
  const task=driver.runSingleDreaming053Lease({store:f.store,scope:f.scope,run:claimed,owner:'o',heartbeatMs:14000,stopSignal:stop.signal},async()=>{entered=true;return 'provider done'});
  await spin(()=>entered); // final renew is pending by the next microtask
  await new Promise(r=>setImmediate(r));stop.abort(Error('STOP during final renew'));gate.release();
  await assert.rejects(task,/STOP during final renew/);assert.equal(f.pauses,1);
  const after=fixture(v),claimed2=await after.store.claim(after.scope,after.run.id,'o');const stop2=new AbortController();const pauseGate=deferred();after.gatePause(pauseGate);let pauseStarted=false;const originalPause=after.store.pause;after.store.pause=async(...args)=>{pauseStarted=true;return originalPause(...args)};
  const second=driver.runSingleDreaming053Lease({store:after.store,scope:after.scope,run:claimed2,owner:'o',stopSignal:stop2.signal,heartbeatMs:14000},async()=>42);
  await spin(()=>pauseStarted);stop2.abort(Error('STOP during cleanup'));pauseGate.release();await assert.rejects(second,/STOP during cleanup/);assert.equal(after.pauses,1);
  const conflict=fixture(v);conflict.setStatus('conflict');const claimed3=await conflict.store.claim(conflict.scope,conflict.run.id,'o');let later=false;
  await assert.rejects(driver.runSingleDreaming053Lease({store:conflict.store,scope:conflict.scope,run:claimed3,owner:'o',heartbeatMs:14000},async ctx=>{await ctx.settleMemory('field_guide',{mode:'no_change'},null);later=true;await ctx.checkpoint([])}),e=>e instanceof driver.DreamingLeaseLost);
  assert.equal(later,false,'conflict must stop continuation');assert.equal(conflict.pauses,0,'poisoned driver cannot pause after conflict');
  console.log(`V${v}: P2-09 final renew / cleanup STOP, P3-02 preclaim, settlement conflict fail closed PASS`);
}})().catch(e=>{console.error(e);process.exitCode=1});
