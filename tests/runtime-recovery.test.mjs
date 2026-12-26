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

test("hidden pages do not start recovery work",async()=>{
 const recovery=createRuntimeRecoverySupervisor({isHidden:()=>true});
 let calls=0;
 assert.equal(await recovery.runStartup("controller",async()=>{calls++;return true}),false);
 assert.equal(await recovery.requestRepair("BTC","1H",async()=>{calls++;return true}),false);
 assert.equal(calls,0);
});
