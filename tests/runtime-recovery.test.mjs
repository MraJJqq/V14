import test from "node:test";
import assert from "node:assert/strict";
import { createRuntimeRecoverySupervisor } from "../modules/shared/runtime-recovery.js";

test("startup retries transient failure and memoizes a successful module",async()=>{
 const delays=[],recovery=createRuntimeRecoverySupervisor({delayImpl:async ms=>delays.push(ms)});
 let calls=0;
 const task=async()=>++calls>=3;
 assert.equal(await recovery.runStartup("controller",task),true);
 assert.equal(await recovery.runStartup("controller",task),true);
 assert.equal(calls,3);
 assert.deepEqual(delays,[1000,2000]);
});

test("concurrent repair requests for one series share one repair",async()=>{
 let now=1000,calls=0,release;
 const recovery=createRuntimeRecoverySupervisor({now:()=>now,repairCooldownMs:30000});
 const repair=()=>{calls++;return new Promise(resolve=>{release=resolve})};
 const a=recovery.requestRepair("BTC","1H",repair);
 const b=recovery.requestRepair("BTC","1H",repair);
 await new Promise(resolve=>setTimeout(resolve,0));
 assert.equal(calls,1);
 release(true);
 assert.equal(await a,true);
 assert.equal(await b,true);
 assert.equal(await recovery.requestRepair("BTC","1H",repair),false);
 now+=30001;
 assert.equal(await recovery.requestRepair("BTC","1H",async()=>{calls++;return true}),true);
 assert.equal(calls,2);
});

test("repair returning false is a failure and retries until success",async()=>{
 const events=[],delays=[];
 const recovery=createRuntimeRecoverySupervisor({retryDelays:[10,20],delayImpl:async ms=>delays.push(ms),onState:e=>events.push(e)});
 let calls=0;
 assert.equal(await recovery.requestRepair("BTC","15m",async()=>++calls===3),true);
 assert.equal(calls,3);
 assert.deepEqual(delays,[10,20]);
 assert.equal(events.filter(e=>e.status==="repair-failed").length,2);
 assert.equal(events.filter(e=>e.status==="repair-complete").length,1);
 assert.equal(events.some(e=>e.status==="repair-exhausted"),false);
});

test("undefined repair result is not accepted as completed",async()=>{
 const events=[],recovery=createRuntimeRecoverySupervisor({retryDelays:[1],delayImpl:async()=>{},onState:e=>events.push(e)});
 let calls=0;
 assert.equal(await recovery.requestRepair("DOGE","1H",async()=>{calls++;}),false);
 assert.equal(calls,2);
 assert.equal(events.some(e=>e.status==="repair-complete"),false);
 assert.equal(events.filter(e=>e.status==="repair-exhausted").length,1);
});

test("thrown repair errors are retried and exhaustion is reported",async()=>{
 const events=[],recovery=createRuntimeRecoverySupervisor({retryDelays:[1],delayImpl:async()=>{},onState:e=>events.push(e)});
 let calls=0;
 assert.equal(await recovery.requestRepair("ETH","1H",async()=>{calls++;throw new Error("offline")}),false);
 assert.equal(calls,2);
 assert.equal(events.filter(e=>e.status==="repair-failed").length,2);
 assert.equal(events.filter(e=>e.status==="repair-exhausted").length,1);
 assert.equal(events.some(e=>e.status==="repair-complete"),false);
});

test("repair waits while hidden and resumes when page becomes visible",async()=>{
 let hidden=false,calls=0;
 const delays=[];
 const recovery=createRuntimeRecoverySupervisor({
  retryDelays:[5],
  isHidden:()=>hidden,
  delayImpl:async ms=>{delays.push(ms);if(ms===1000)hidden=false;}
 });
 assert.equal(await recovery.requestRepair("ADA","1H",async()=>{
  calls++;
  if(calls===1){hidden=true;return false;}
  return true;
 }),true);
 assert.equal(calls,2);
 assert.deepEqual(delays,[5,1000]);
});

test("destroy aborts in-flight repair and suppresses late completion events",async()=>{
 let release,signal;
 const events=[],recovery=createRuntimeRecoverySupervisor({onState:e=>events.push(e)});
 const job=recovery.requestRepair("SOL","4H",s=>{signal=s;return new Promise(resolve=>{release=resolve})});
 await new Promise(resolve=>setTimeout(resolve,0));
 recovery.destroy();
 assert.equal(signal.aborted,true);
 release(true);
 assert.equal(await job,false);
 assert.equal(events.some(e=>e.status==="repair-complete"),false);
 assert.equal(recovery.state.destroyed,true);
});

test("different series can repair concurrently without sharing state",async()=>{
 const recovery=createRuntimeRecoverySupervisor();
 const [a,b]=await Promise.all([
  recovery.requestRepair("BTC","1H",async()=>true),
  recovery.requestRepair("ETH","4H",async()=>true)
 ]);
 assert.equal(a,true);
 assert.equal(b,true);
});

test("hidden pages do not start recovery work",async()=>{
 const recovery=createRuntimeRecoverySupervisor({isHidden:()=>true});
 let calls=0;
 assert.equal(await recovery.runStartup("controller",async()=>{calls++;return true}),false);
 assert.equal(await recovery.requestRepair("BTC","1H",async()=>{calls++;return true}),false);
 assert.equal(calls,0);
});
