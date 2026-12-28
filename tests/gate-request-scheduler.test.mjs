import test from "node:test";
import assert from "node:assert/strict";
import { requestGateJSON, gateRequestSchedulerState } from "../kline/gate-request-scheduler.js";
import { withKlineSeriesLock } from "../kline/series-coordinator.js";

 // Node has no browser IndexedDB lock provider; emulate the Web Locks API for same-runtime tests.
 const testLockQueues=new Map();
 Object.defineProperty(globalThis,"navigator",{configurable:true,value:{locks:{async request(name,options,callback){
  const previous=testLockQueues.get(name)||Promise.resolve();
  let release;const gate=new Promise(resolve=>{release=resolve;});
  const tail=previous.catch(()=>{}).then(()=>gate);testLockQueues.set(name,tail);
  await previous.catch(()=>{});
  try{if(options?.signal?.aborted)throw Object.assign(new Error("aborted"),{name:"AbortError"});return await callback();}
  finally{release();if(testLockQueues.get(name)===tail)testLockQueues.delete(name);}
 }}}});

const response=()=>({ok:true,status:200,headers:{get:()=>null},json:async()=>[{t:1,c:2}]});
test("Gate scheduler coalesces identical in-flight requests in one runtime",async()=>{
 let calls=0;
 const fetchImpl=async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,15));return response();};
 const url="https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract=BTC_USDT&interval=1h&limit=2000";
 const [a,b]=await Promise.all([
  requestGateJSON(url,{seriesKey:"gate-usdt:BTC_USDT:1H",fetchImpl}),
  requestGateJSON(url,{seriesKey:"gate-usdt:BTC_USDT:1H",fetchImpl})
 ]);
 assert.equal(calls,1);
 assert.deepEqual(a.rows,[{t:1,c:2}]);
 assert.deepEqual(b.rows,[{t:1,c:2}]);
 assert.equal(gateRequestSchedulerState().active,0);
});
test("Gate scheduler enforces its three-request concurrency ceiling",async()=>{
 let active=0,maxActive=0;
 const fetchImpl=async()=>{active++;maxActive=Math.max(maxActive,active);await new Promise(resolve=>setTimeout(resolve,15));active--;return response();};
 const requests=Array.from({length:7},(_,i)=>requestGateJSON("https://api.gateio.ws/candles?series="+i,{seriesKey:"series-"+i,fetchImpl}));
 await Promise.all(requests);
 assert.ok(maxActive<=3,"observed concurrency "+maxActive);
 assert.equal(gateRequestSchedulerState().active,0);
});
test("Gate series lock serializes writes for the same series",async()=>{
 let active=0,maxActive=0;
 const work=()=>withKlineSeriesLock("same-series",async()=>{active++;maxActive=Math.max(maxActive,active);await new Promise(resolve=>setTimeout(resolve,10));active--;});
 await Promise.all([work(),work(),work()]);
 assert.equal(maxActive,1);
});
