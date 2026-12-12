const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const Module=require('node:module');
const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');
const root=path.resolve(__dirname,'..'),file=path.join(root,'src/dreaming/executeSingleDreaming053.ts');
const calls=[];let version=1,phase='paused';
const reviewDone={state:'done',turn:1,slot:0,batch:0,summaries:[],reads:[],suppliedSessions:new Set(),result:{summary:'ok',sourceIds:['s']}};
const mod=new Module(file,module);mod.filename=file;
mod.require=id=>{
 if(id==='./legacyDreaming053Resume')return{openLegacyDreaming053Resume:()=>{throw Error('Canonical execution opened a historical run');}};
 if(id==='./reviewExecution')return{executeDreamingReview:async input=>{calls.push(['review',input.scope,input.runId]);input.signal.throwIfAborted();input.onProgress?.(reviewDone);return reviewDone;}};
 if(id==='./review')return{dreamingReviewProgress:()=>reviewDone};
 if(id==='./memoryExecution')return{executeDreamingMemory:async input=>{calls.push(['memory',input.scope,input.runId]);return{state:'complete',results:{}};}};
 if(id==='./v2Execution')return{executeDreamingV2:async input=>{calls.push(['v2',input.scope,input.runId]);input.onRun?.({id:input.runId});return{state:'completed',documents:{}};}};
 if(id==='./singleDreaming053Compatibility')return{singleDreaming053ExecutionRepository:async owned=>({...owned,dreaming:{},dreamingV2:{}})};
 throw Error('Unexpected '+id);
};
mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,file);
const {executeSingleDreaming053}=mod.exports;
const base={getFieldGuideStorageContractVersion:async()=>2,singleDreaming053:{read:async()=>({snapshot:{version,fieldGuideContractVersion:2,modelRoute:'route',language:'en'},progress:{phase}})},withWorkflowOwnership:async(scope,task)=>{calls.push(['ownership',scope]);const ac=new AbortController();return task(base,ac.signal)}};
(async()=>{
 let r=await executeSingleDreaming053({repository:base,scope:{profileId:'p',viewerId:'v'},runId:'r'});assert.equal(r.version,1);assert.deepEqual(calls.map(x=>x[0]),['ownership','review','memory']);
 calls.length=0;version=2;r=await executeSingleDreaming053({repository:base,scope:{profileId:'p',viewerId:'v'},runId:'r'});assert.equal(r.version,2);assert.equal(r.result.state,'completed');assert.deepEqual(calls.map(x=>x[0]),['ownership','v2']);assert.deepEqual(calls[1][1],{profileId:'p',viewerId:'v',modelRoute:'route',language:'en'});
 phase='cancelled';await assert.rejects(executeSingleDreaming053({repository:base,scope:{profileId:'p',viewerId:'v'},runId:'r'}),/cancelled/);
 phase='paused';version=1;const ac=new AbortController();ac.abort(Error('stop'));await assert.rejects(executeSingleDreaming053({repository:base,scope:{profileId:'p',viewerId:'v'},runId:'r',signal:ac.signal}),/stop/);
 console.log('FG4 final execution PASS: workflow-owned V1 review+memory, V2 full engine routing, cancelled/STOP refusal');
})().catch(e=>{console.error(e);process.exitCode=1});
