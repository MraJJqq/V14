import test from "node:test";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { createV10BackfillSystem, fetchRange, hasVerifiedCompletedHistory, isVerifiedHistoryBoundary, repairSparseRangeGaps, shouldRunFullHistoryAudit, shouldSkipCompletedSeries } from "../kline/backfill/v10-backfill-system.js";
import { createKlineMaintenanceCoordinator } from "../kline/maintenance-coordinator.js";
import { createGateKlineController, expectedLatestCandleTimestamp, hasEmaValueArrays } from "../kline/gate-kline-controller.js";


test("completed series are refreshed on open and resume instead of being skipped",()=>{
 const verified={completedHistoryVerified:true};
 assert.equal(shouldSkipCompletedSeries({...verified,reason:"scheduled"}),true);
 assert.equal(shouldSkipCompletedSeries({...verified,reason:"open"}),false);
 assert.equal(shouldSkipCompletedSeries({...verified,reason:"resume"}),false);
 assert.equal(shouldSkipCompletedSeries({...verified,reason:"reconnect"}),false);
 assert.equal(shouldSkipCompletedSeries({...verified,reason:"scheduled",localCacheReadFailed:true}),false);
 assert.equal(shouldSkipCompletedSeries({...verified,reason:"scheduled",explicitTargetRepair:true}),false);
});

test("series-level EMA snapshots require every configured period and exact candle alignment",()=>{
 const periods=[12,36,43,144,169,576,676],values=Object.fromEntries(periods.map(period=>[String(period),[1,2,3]]));
 assert.equal(hasEmaValueArrays(values,3),true);
 assert.equal(hasEmaValueArrays({...values,"676":[1,2]},3),false);
 const missing={...values};delete missing["144"];
 assert.equal(hasEmaValueArrays(missing,3),false);
});

test("historical completion requires a series-bound proof anchored to the actual oldest candle", () => {
 const key="gate-usdt:SIM_USDT:4H",tf="4H",oldest=14400;
 const firstVerifiedAt=Date.now()-60000,proof={version:2,seriesKey:key,timeframe:tf,oldestTimestamp:oldest,method:"gate-api-empty-multi-window-confirmed",firstVerifiedAt,verifiedAt:Date.now(),confirmationRounds:2,probeWindows:[{from:14200,to:14399},{from:14000,to:14199}],emptyWindows:2};
 const meta={historyBoundaryReached:true,historyBoundaryStatus:proof.method,historyBoundaryProof:proof};
 assert.equal(isVerifiedHistoryBoundary(meta,key,[candle(oldest)],tf),true);
 assert.equal(isVerifiedHistoryBoundary(meta,"gate-usdt:OTHER_USDT:4H",[candle(oldest)],tf),false);
 assert.equal(isVerifiedHistoryBoundary(meta,key,[candle(oldest+3600)],tf),false);
 assert.equal(isVerifiedHistoryBoundary({...meta,historyBoundaryProof:{...proof,emptyWindows:1}},key,[candle(oldest)],tf),false);
 const legacyProof={...proof,version:1};delete legacyProof.firstVerifiedAt;delete legacyProof.confirmationRounds;
 assert.equal(isVerifiedHistoryBoundary({...meta,historyBoundaryProof:legacyProof},key,[candle(oldest)],tf),false,"legacy single-round Gate boundary proofs must be rechecked");
 assert.equal(isVerifiedHistoryBoundary({...meta,historyBoundaryProof:{...proof,timeframe:"1H"}},key,[candle(oldest)],tf),false);
 assert.equal(isVerifiedHistoryBoundary({historyBoundaryReached:true,historyBoundaryStatus:proof.method},key,[candle(oldest)],tf),false);
});

test("a local gap stays a targeted repair; only structural corruption requires a full source audit",()=>{
 assert.equal(shouldRunFullHistoryAudit({internalGapCount:2}),false);
 assert.equal(shouldRunFullHistoryAudit({metadataCountMismatch:true,internalGapCount:2}),false);
 assert.equal(shouldRunFullHistoryAudit({metadataCountMismatch:true,internalGapCount:0}),true);
 assert.equal(shouldRunFullHistoryAudit({invalidRowCount:1}),true);
 assert.equal(shouldRunFullHistoryAudit({rowKeyMismatch:true}),true);
 assert.equal(shouldRunFullHistoryAudit({forceSourceAudit:true}),true);
});
const hour=3600;
const candle = (t, close=101) => [t, 5, close, close+2, close-2, close-1];
test("sparse historical Gate response is repaired by fetching the exact missing candle", async()=>{
 const start=Date.UTC(2026,11,1)/1000,rows=[
  {t:start,o:100,h:103,l:99,c:101,v:5},
  {t:start+3600,o:101,h:104,l:100,c:102,v:6},
  {t:start+10800,o:103,h:106,l:102,c:105,v:8}
 ];
 const requested=[];
 const result=await repairSparseRangeGaps(rows,"1H",start,start+10800,async timestamp=>{
  requested.push(timestamp);
  return [{t:timestamp,o:102,h:105,l:101,c:103,v:7}];
 });
 assert.deepEqual(requested,[start+7200]);
 assert.deepEqual(result.map(row=>row.t),[start,start+3600,start+7200,start+10800]);
});
test("sparse Gate range recovery processes more than twenty missing candles in batches",async()=>{
 const start=Date.UTC(2026,11,1)/1000;
 const rows=[
  {t:start,o:100,h:103,l:99,c:101,v:5},
  {t:start+26*3600,o:126,h:129,l:125,c:127,v:31}
 ];
 const requested=[];
 const result=await repairSparseRangeGaps(rows,"1H",start,start+26*3600,async timestamp=>{
  requested.push(timestamp);
  const close=100+(timestamp-start)/3600;
  return [{t:timestamp,o:close,h:close+2,l:close-2,c:close+1,v:7}];
 });
 assert.equal(requested.length,25,"all missing candles must be fetched, not capped at twenty");
 assert.equal(result.length,27);
 assert.deepEqual(result.map(row=>row.t),Array.from({length:27},(_,index)=>start+index*3600));
});
test("an empty single-candle Gate page is recovered from a wider aligned history window", async()=>{
 const oldFetch=globalThis.fetch,target=Date.UTC(2026,11,1)/1000+10*8*hour,requests=[];
 globalThis.fetch=async input=>{
  const url=new URL(String(input)),from=Number(url.searchParams.get("from")),to=Number(url.searchParams.get("to"));
  requests.push({from,to});
  if(to-from+1<=8*hour)return response([]);
  return response([candle(target-8*hour),candle(target),candle(target+8*hour)]);
 };
 try{
  const result=await fetchRange("SIM_USDT","8H",target,target,new AbortController().signal,"gate-usdt:SIM_USDT:8H");
  assert.deepEqual(result.map(row=>row.t),[target],"only the exact missing candle may be merged from the wider response");
  assert.ok(requests.some(range=>range.to-range.from+1>8*hour),"targeted recovery must query neighboring history rather than repeat the empty one-candle request");
 }finally{globalThis.fetch=oldFetch}
});

test("sparse recovery continues repairing later gaps when an earlier timestamp is unavailable",async()=>{
 const start=Date.UTC(2026,11,1)/1000,rows=[
  {t:start,o:100,h:103,l:99,c:101,v:5},
  {t:start+7200,o:102,h:105,l:101,c:103,v:7},
  {t:start+14400,o:104,h:107,l:103,c:105,v:9}
 ];
 const attempts=new Map();
 await assert.rejects(
  repairSparseRangeGaps(rows,"1H",start,start+14400,async timestamp=>{
   attempts.set(timestamp,(attempts.get(timestamp)||0)+1);
   if(timestamp===start+3600)return [];
   return [{t:timestamp,o:103,h:106,l:102,c:104,v:8}];
  }),
  /Gate historical candle unavailable/
 );
 assert.equal(attempts.get(start+3600),2,"the unavailable timestamp receives two targeted attempts");
 assert.equal(attempts.get(start+10800),1,"a later missing timestamp is still repaired after the earlier one fails");
});
const response = rows => ({ok:true,status:200,headers:{get:()=>null},json:async()=>rows});
async function openMarketDB(){
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open("vegas-v14-market-cache",3);
  req.onupgradeneeded=()=>{const db=req.result;if(!db.objectStoreNames.contains("candleRows")){const s=db.createObjectStore("candleRows",{keyPath:"id"});s.createIndex("series","series",{unique:false})}if(!db.objectStoreNames.contains("seriesMeta"))db.createObjectStore("seriesMeta",{keyPath:"id"});if(!db.objectStoreNames.contains("emaRows")){const s=db.createObjectStore("emaRows",{keyPath:"id"});s.createIndex("series","series",{unique:false})}if(!db.objectStoreNames.contains("candles"))db.createObjectStore("candles",{keyPath:"id"})};
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
 });
}
async function openBackfillDB(){
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open("vegas-v14-backfill",2);
  req.onupgradeneeded=()=>{const db=req.result;if(!db.objectStoreNames.contains("tasks"))db.createObjectStore("tasks",{keyPath:"id"});if(!db.objectStoreNames.contains("staging")){const s=db.createObjectStore("staging",{keyPath:"id"});s.createIndex("series","series",{unique:false})}if(!db.objectStoreNames.contains("locks"))db.createObjectStore("locks",{keyPath:"id"})};
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
 });
}
async function clearMarketSeries(db,keys){
 const tx=db.transaction(["candleRows","seriesMeta","emaRows"],"readwrite"),store=tx.objectStore("candleRows"),emaStore=tx.objectStore("emaRows");
 for(const key of keys){
  const req=store.index("series").getAll(key);
  req.onsuccess=()=>{for(const row of req.result||[])store.delete(row.id)};
  tx.objectStore("seriesMeta").delete(key);
  const emaReq=emaStore.index("series").getAll(key);emaReq.onsuccess=()=>{for(const row of emaReq.result||[])emaStore.delete(row.id)};
 }
 await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error)});
}
async function seed(){
 const keys=["15m","30m","1H","4H","8H"].map(tf=>"gate-usdt:SIM_USDT:"+tf),cleanupMarket=await openMarketDB();
 await clearMarketSeries(cleanupMarket,keys);cleanupMarket.close();
 const cleanupBackfill=await openBackfillDB(),cleanupTx=cleanupBackfill.transaction(["tasks","staging","locks"],"readwrite");
  cleanupTx.objectStore("locks").clear();
 for(const key of keys){cleanupTx.objectStore("tasks").delete(key);const req=cleanupTx.objectStore("staging").index("series").getAll(key);req.onsuccess=()=>{for(const row of req.result||[])cleanupTx.objectStore("staging").delete(row.id)}}
 await new Promise((resolve,reject)=>{cleanupTx.oncomplete=resolve;cleanupTx.onerror=cleanupTx.onabort=()=>reject(cleanupTx.error)});cleanupBackfill.close();
 const db=await openMarketDB(),tx=db.transaction(["candleRows","emaRows","seriesMeta"],"readwrite");
 const now=Date.now(),expected=expectedLatestCandleTimestamp("4H",now),t=expected-2*4*hour,key="gate-usdt:SIM_USDT:4H",currentHour=Math.floor(now/3600000)*hour;
 const oneHourKey="gate-usdt:SIM_USDT:1H",hourlyRows=Array.from({length:12},(_,i)=>candle(currentHour-(11-i)*hour));
 for(const row of hourlyRows)tx.objectStore("candleRows").put({id:oneHourKey+"|"+row[0],series:oneHourKey,...{t:row[0],v:row[1],c:row[2],h:row[3],l:row[4],o:row[5]}});
 const oldestHour=hourlyRows[0][0],probeSpan=100*hour,probeFrom=Math.max(0,oldestHour-probeSpan),probe2To=probeFrom-1,probe2From=Math.max(0,probe2To-probeSpan+1);
 const boundaryProof={version:2,seriesKey:oneHourKey,timeframe:"1H",oldestTimestamp:oldestHour,method:"gate-api-empty-multi-window-confirmed",firstVerifiedAt:now-60000,verifiedAt:now,confirmationRounds:2,probeWindows:[{from:probeFrom,to:oldestHour-1},{from:probe2From,to:probe2To}],emptyWindows:2};
 tx.objectStore("seriesMeta").put({id:oneHourKey,historyBoundaryReached:true,historyBoundaryStatus:boundaryProof.method,historyBoundaryProof:boundaryProof,historyComplete:true,latestGapStatus:"clear",candleCount:hourlyRows.length,oldestTimestamp:oldestHour,newestTimestamp:hourlyRows.at(-1)[0],cacheMode:"indexeddb"});
 tx.objectStore("candleRows").put({id:key+"|"+t,series:key,t,o:776,h:779,l:775,c:777,v:1});
 tx.objectStore("emaRows").put({id:"sentinel",series:"sentinel",t:1,e12:777});
 await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error)});
 db.close();return {key,t};
}
async function readOne(store,key){
 const db=await openMarketDB();return new Promise((resolve,reject)=>{const tx=db.transaction([store],"readonly"),req=tx.objectStore(store).get(key);req.onsuccess=()=>{const value=req.result||null;db.close();resolve(value)};req.onerror=()=>{db.close();reject(req.error)}});
}


test("interrupted routine revalidation preserves an existing verified history state", async()=>{
 const contract="SIM_USDT",key="gate-usdt:"+contract+":1H",now=Date.now(),t=expectedLatestCandleTimestamp("1H",now);
 const firstVerifiedAt=now-60000,probeFrom=Math.max(0,t-100*hour),probe2To=probeFrom-1,probe2From=Math.max(0,probe2To-100*hour+1);
 const proof={version:2,seriesKey:key,timeframe:"1H",oldestTimestamp:t,method:"gate-api-empty-multi-window-confirmed",firstVerifiedAt,verifiedAt:now,confirmationRounds:2,probeWindows:[{from:probeFrom,to:t-1},{from:probe2From,to:probe2To}],emptyWindows:2};
 const market=await openMarketDB();
 await clearMarketSeries(market,[key]);
 const tx=market.transaction(["candleRows","seriesMeta"],"readwrite");
 tx.objectStore("candleRows").put({id:key+"|"+t,series:key,t,o:100,h:103,l:99,c:101,v:5});
 tx.objectStore("seriesMeta").put({id:key,historyComplete:true,historyBoundaryReached:true,historyBoundaryStatus:proof.method,historyBoundaryProof:proof,latestGapStatus:"clear",candleCount:1,oldestTimestamp:t,newestTimestamp:t,fullHistoryGateAuditVersion:2,fullHistoryGateVerifiedAt:now,requestStatus:"history-complete-verified"});
 await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error)});
 market.close();
 const enteredResolvers=[],rejectors=[];
 const entered=new Promise(resolve=>enteredResolvers.push(resolve));
 const system=createV10BackfillSystem({
  instruments:[{symbol:"SIM",gateContract:contract}],
  isHidden:()=>false,
  verifySeries:()=>new Promise((_,reject)=>{rejectors.push(reject);enteredResolvers[0]?.()}),
  onState:()=>{}
 });
 const oldFetch=globalThis.fetch;
 globalThis.fetch=async()=>response([]);
 try{
  const running=system.start("manual-refresh",key);
  await Promise.race([entered,new Promise((_,reject)=>setTimeout(()=>reject(new Error("verified series did not reach EMA handoff")),5000))]);
  system.suspend();
  for(const reject of rejectors)reject(new Error("simulated page suspension during routine verification"));
  await running;
  const meta=await readOne("seriesMeta",key);
  assert.equal(meta.historyComplete,true,"a previously verified history series must not be downgraded by an interrupted routine scan");
  assert.equal(meta.latestGapStatus,"clear","routine scan interruption must preserve the last verified latest-gap state");
  assert.equal(meta.historyBoundaryReached,true,"the valid historical boundary proof must remain intact");
 }finally{
  system.destroy();
  globalThis.fetch=oldFetch;
 }
});




test("resume detects and repairs a completed-cache gap outside the offline window without a full-history audit",async()=>{
 const contract="SIM_TARGETED_GAP_USDT",key="gate-usdt:"+contract+":1H",now=Date.now(),latest=expectedLatestCandleTimestamp("1H",now),oldest=latest-11*hour,missing=latest-5*hour;
 const rows=Array.from({length:12},(_,index)=>oldest+index*hour).filter(timestamp=>timestamp!==missing).map(timestamp=>candle(timestamp));
 const proof={version:2,seriesKey:key,timeframe:"1H",oldestTimestamp:oldest,method:"gate-api-empty-multi-window-confirmed",firstVerifiedAt:now-60000,verifiedAt:now,confirmationRounds:2,probeWindows:[{from:oldest-100*hour,to:oldest-1},{from:oldest-200*hour,to:oldest-100*hour-1}],emptyWindows:2};
 const market=await openMarketDB(),tx=market.transaction(["candleRows","seriesMeta"],"readwrite");
 for(const row of rows)tx.objectStore("candleRows").put({id:key+"|"+row[0],series:key,t:row[0],v:row[1],c:row[2],h:row[3],l:row[4],o:row[5]});
 tx.objectStore("seriesMeta").put({id:key,historyComplete:true,historyBoundaryReached:true,historyBoundaryStatus:proof.method,historyBoundaryProof:proof,latestGapStatus:"clear",candleCount:12,oldestTimestamp:oldest,newestTimestamp:latest,cacheIntegrityStatus:"verified",structureVerified:true,requestStatus:"history-complete-verified"});
 await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error)});market.close();
 const back=await openBackfillDB(),taskTx=back.transaction(["tasks","staging","locks"],"readwrite");
 taskTx.objectStore("tasks").put({id:key,key,symbol:"SIM_TARGETED_GAP",contract,timeframe:"1H",status:"completed",attempt:0,result:{boundaryReached:true}});
 taskTx.objectStore("locks").clear();await new Promise((resolve,reject)=>{taskTx.oncomplete=resolve;taskTx.onerror=taskTx.onabort=()=>reject(taskTx.error)});back.close();
 const oldFetch=globalThis.fetch,previousLocalStorage=globalThis.localStorage,lifecycleValues=new Map();let boundaryAuditRequests=0,targetedRequests=0,latestRequests=0;
 globalThis.localStorage={getItem:key=>lifecycleValues.get(key)||null,setItem:(key,value)=>lifecycleValues.set(key,String(value)),removeItem:key=>lifecycleValues.delete(key)};
 globalThis.localStorage.setItem("vegas-v14-backfill-lifecycle-v2",JSON.stringify({backgroundAt:now-60000}));
 globalThis.fetch=async input=>{
  const url=new URL(String(input)),from=Number(url.searchParams.get("from")),to=Number(url.searchParams.get("to"));
  if(url.searchParams.has("from")&&url.searchParams.has("to")){
   if(from<=oldest&&to>=latest){boundaryAuditRequests++;return response(rows.map(row=>row))}
   if(to<oldest){boundaryAuditRequests++;return response([])}
   if(from===missing&&to===missing){targetedRequests++;return response([candle(missing)])}
  }else{
   latestRequests++;
   return response(rows.slice(-3));
  }
  return response([]);
 };
 const system=createV10BackfillSystem({instruments:[{symbol:"SIM_TARGETED_GAP",gateContract:contract}],isHidden:()=>false,verifySeries:async()=>({emaUpdated:true,emaVerified:true}),onSeriesUpdated:async()=>({emaUpdated:true,emaVerified:true})});
 try{
  const result=await system.start("open",key);
  assert.equal(result.failed,0,JSON.stringify(result));
  assert.equal(targetedRequests,1,"only the missing candle range should be requested");
  assert.equal(latestRequests,1,"resume must refresh Gate latest candles even when local coverage metadata says current");
  assert.equal(boundaryAuditRequests,0,"an intact oldest-boundary proof must prevent a full historical source audit");
  const meta=await readOne("seriesMeta",key);
  assert.equal(meta.historyBoundaryReached,true);
  assert.equal(meta.historyComplete,true);
 }finally{
  system.destroy();globalThis.fetch=oldFetch;globalThis.localStorage.removeItem("vegas-v14-backfill-lifecycle-v2");if(previousLocalStorage===undefined)delete globalThis.localStorage;else globalThis.localStorage=previousLocalStorage;
  const cleanMarket=await openMarketDB();await clearMarketSeries(cleanMarket,[key]);cleanMarket.close();
  const cleanBack=await openBackfillDB(),cleanTx=cleanBack.transaction(["tasks","staging","locks"],"readwrite");
  cleanTx.objectStore("tasks").delete(key);cleanTx.objectStore("locks").delete(key);
  const staged=cleanTx.objectStore("staging").index("series").getAll(key);
  staged.onsuccess=()=>{for(const row of staged.result||[])cleanTx.objectStore("staging").delete(row.id)};
  await new Promise((resolve,reject)=>{cleanTx.oncomplete=resolve;cleanTx.onerror=cleanTx.onabort=()=>reject(cleanTx.error)});cleanBack.close();
 }
});
test("backfill exposes only the independent historical lifecycle", () => {
 const system=createV10BackfillSystem({instruments:[],isHidden:()=>false});
 assert.equal(typeof system.start,"function");
 assert.equal(typeof system.suspend,"function");
 assert.equal(typeof system.resume,"function");
 assert.equal(system.reconcileLatest,undefined,"the backfill engine must not expose a second latest-candle sweep");
 system.destroy();
});

// CI-only branch snapshot: validate the same main-branch repair tree.
test("independent backfill repairs incomplete periods, preserves valid rows, and never writes EMA", async()=>{
 const realNow=Date.now,stableNow=Math.floor(realNow()/(2*hour*1000))*2*hour*1000+30*60*1000;Date.now=()=>stableNow;
 const seeded=await seed(),oldFetch=globalThis.fetch,events=[],updated=[];let verifyCalls=0;
 const now=Date.now(),currentHour=Math.floor(now/3600000)*hour;
  const extraDB=await openMarketDB(),extraTx=extraDB.transaction(["candleRows","seriesMeta"],"readwrite");
  for(const tf of ["15m","30m","8H"]){
   const step=tf==="15m"?900:tf==="30m"?1800:8*hour,expected=expectedLatestCandleTimestamp(tf,now),key="gate-usdt:SIM_USDT:"+tf;
   const rows=Array.from({length:12},(_,i)=>candle(expected-(11-i)*step)),oldest=rows[0][0];
   for(const row of rows)extraTx.objectStore("candleRows").put({id:key+"|"+row[0],series:key,t:row[0],v:row[1],c:row[2],h:row[3],l:row[4],o:row[5]});
   const probeFrom=Math.max(0,oldest-100*step),probe2To=probeFrom-1,probe2From=Math.max(0,probe2To-100*step+1);
   const proof={version:2,seriesKey:key,timeframe:tf,oldestTimestamp:oldest,method:"gate-api-empty-multi-window-confirmed",firstVerifiedAt:now-60000,verifiedAt:now,confirmationRounds:2,probeWindows:[{from:probeFrom,to:oldest-1},{from:probe2From,to:probe2To}],emptyWindows:2};
   extraTx.objectStore("seriesMeta").put({id:key,historyComplete:true,historyBoundaryReached:true,historyBoundaryStatus:proof.method,historyBoundaryProof:proof,latestGapStatus:"clear",requestStatus:"history-complete-verified",candleCount:rows.length,oldestTimestamp:oldest,newestTimestamp:expected,fullHistoryGateAuditVersion:2,fullHistoryGateVerifiedAt:now,cacheIntegrityStatus:"verified",structureVerified:true,cacheIntegrityIssues:[],cacheIntegrityCheckedAt:now});
  }
  await new Promise((resolve,reject)=>{extraTx.oncomplete=resolve;extraTx.onerror=extraTx.onabort=()=>reject(extraTx.error)});extraDB.close();
 let historical4hPageSent=false,latestRequests=0;
 const hourly=Array.from({length:12},(_,i)=>candle(currentHour-(11-i)*hour));
 globalThis.fetch=async input=>{
  const url=new URL(String(input)),interval=url.searchParams.get("interval");
  if(!url.searchParams.has("from"))latestRequests++;
  if(url.searchParams.has("from")){
   const from=Number(url.searchParams.get("from")),to=Number(url.searchParams.get("to"));
   if(interval==="4h"&&!historical4hPageSent){historical4hPageSent=true;return response([candle(Math.floor(to/(4*hour))*4*hour)])}
   if(from<currentHour-100*hour)return response([]);
   if(interval==="1h"){const rows=[];for(let t=from;t<=to;t+=hour)rows.push(candle(t));return response(rows)}
   const tf=interval==="15m"?"15m":interval==="30m"?"30m":interval==="4h"?"4H":"8H",step=tf==="15m"?900:tf==="30m"?1800:tf==="4H"?4*hour:8*hour,rows=[];
   for(let t=from;t<=to;t+=step)rows.push(candle(t));
   return response(rows);
  }
  if(interval==="1h")return response(hourly);
  const tf=interval==="15m"?"15m":interval==="30m"?"30m":interval==="4h"?"4H":"8H",step=tf==="15m"?900:tf==="30m"?1800:tf==="4H"?4*hour:8*hour,expected=expectedLatestCandleTimestamp(tf,now);
  return response([candle(expected-2*step),candle(expected-step),candle(expected)]);
 };
 const system=createV10BackfillSystem({instruments:[{symbol:"SIM",gateContract:"SIM_USDT"}],isHidden:()=>false,onSeriesUpdated:async detail=>{updated.push(detail);return {emaUpdated:true,emaVerified:true}},verifySeries:async()=>{verifyCalls++;return true},onState:s=>events.push(s)});
 try{
  await system.start();
  assert.ok(events.some(event=>event.status==="backfill-series-failed"&&event.retryPending===true),"a single patrol must leave an unconfirmed Gate history boundary pending");
  try{
   for(let pass=1;pass<=5&&new Set(events.filter(event=>event.status==="backfill-series-completed").map(event=>event.timeframe)).size<5;pass++){
    // Advance the independent boundary proof while keeping the test clock stable.
    Date.now=()=>stableNow+pass*60000;
    await system.start();
   }
  }finally{Date.now=()=>stableNow}
  const result=events.filter(event=>event.status==="backfill-finished").at(-1);
  assert.ok(result,JSON.stringify(events));
  assert.ok(result.total>=1,"a resumed pass may contain only the remaining incomplete series");
  assert.equal(new Set(events.filter(event=>event.status==="backfill-series-completed").map(event=>event.timeframe)).size,5,"all five timeframe series must eventually complete");
  assert.equal(result.failed,0,JSON.stringify(events.filter(x=>x.status.includes("failed"))));
  const pageProgress=events.find(event=>event.status==="backfill-series-progress"&&event.timeframe==="4H");
  assert.ok(pageProgress&&Number.isFinite(pageProgress.historyCursor),"multi-page history must persist a per-series cursor");
  assert.ok(events.some(event=>event.status==="backfill-series-scan-skipped"&&event.timeframe!=="4H"),"other periods must independently trust their verified local cache while 4H yields");
  const preserved=await readOne("candleRows",seeded.key+"|"+seeded.t);
  assert.equal(preserved.c,101,"valid existing candle must be corrected to Gate OHLC data");
  assert.equal(await readOne("emaRows",seeded.key+"|"+seeded.t),null,"backfill must not write EMA rows directly");
  const ema=await readOne("emaRows","sentinel");
  assert.equal(ema.e12,777,"backfill must leave existing EMA storage untouched");
  assert.ok(verifyCalls>=1,"a changed series must verify its EMA cache after the Gate history scan");
  const callbacksAfterFirstRun=updated.length;
  const firstAuditMeta=await readOne("seriesMeta",seeded.key);
  let firstFullHistoryAuditAt=firstAuditMeta.fullHistoryGateVerifiedAt;
  assert.ok(Number.isFinite(firstFullHistoryAuditAt),"a structural integrity mismatch must retain explicit full-history Gate verification");
  assert.equal(firstAuditMeta.fullHistoryGateAuditVersion,2,"explicit integrity repair must persist its Gate audit version");
  assert.equal((await readOne("seriesMeta","gate-usdt:SIM_USDT:1H")).fullHistoryGateAuditVersion,undefined,"a structurally valid 1H series must not receive a duplicate full-history audit");
  const auditedSeed=await readOne("candleRows",seeded.key+"|"+seeded.t);
  assert.equal(auditedSeed._gateHistoryVerifiedAt,firstFullHistoryAuditAt,"explicit integrity repair must persist the source verification timestamp");
  globalThis.window={indexedDB:globalThis.indexedDB};
  const diagnosticController=createGateKlineController({instruments:[{symbol:"SIM",gateContract:"SIM_USDT"}],isHidden:()=>true});
  try{
   const klineDiagnostics=await diagnosticController.exportDiagnostics();
   const auditedSeries=klineDiagnostics.series.find(item=>item.key===seeded.key);
   assert.ok(auditedSeries,"the audited series must appear in the cache report");
   assert.equal(auditedSeries.fullHistoryGateVerifiedAt,firstFullHistoryAuditAt);
   assert.equal(auditedSeries.sourceAuditFingerprintMatches,true,"the diagnostic must match the explicit integrity audit fingerprint");
   assert.equal(auditedSeries.gateHistoryUnverifiedRows,0,"all rows in the repaired series must be covered by its explicit audit");
  }finally{diagnosticController.destroy()}
  const verifyCallsBeforeRestart=verifyCalls;
  const staleMetaDB=await openMarketDB();
  const staleMetaTx=staleMetaDB.transaction(["seriesMeta"],"readwrite");
  const staleMetaReq=staleMetaTx.objectStore("seriesMeta").get(seeded.key);
  staleMetaReq.onsuccess=()=>staleMetaTx.objectStore("seriesMeta").put({...staleMetaReq.result,updatedAt:Date.now()-120000});
  await new Promise((resolve,reject)=>{staleMetaTx.oncomplete=resolve;staleMetaTx.onerror=staleMetaTx.onabort=()=>reject(staleMetaTx.error)});
  staleMetaDB.close();
  const latestRequestsBeforeRestart=latestRequests;
  const restartEventOffset=events.length;
  await system.start("open");
  assert.equal((await readOne("seriesMeta",seeded.key)).fullHistoryGateVerifiedAt,firstFullHistoryAuditAt,"routine startup must not repeat the explicit full-history audit");
  assert.equal(latestRequests-latestRequestsBeforeRestart,5,"startup must refresh the latest tail for all five completed timeframe series");
  const restartSkipped=new Set(events.slice(restartEventOffset).filter(x=>x.status==="backfill-series-scan-skipped").map(x=>x.timeframe));
  assert.equal(restartSkipped.size,0,"startup must not skip completed series before refreshing their latest tail");
  const restartScanned=new Set(events.slice(restartEventOffset).filter(x=>x.status==="backfill-series-completed"||(x.status==="backfill-series-failed"&&x.retryPending===true)).map(x=>x.timeframe));
  assert.equal(restartScanned.size,5,"startup must refresh all five latest tails without repeating their full-history source audits");
  const delayedCleanup=updated.slice(callbacksAfterFirstRun);
  assert.equal(verifyCalls-verifyCallsBeforeRestart,0,"unchanged K-line rows must not trigger redundant EMA handoffs after a fresh full-history Gate scan");
  const callbacksAfterRestart=updated.length,verifyCallsAfterRestart=verifyCalls;
  await system.start();
  assert.equal(verifyCalls-verifyCallsAfterRestart,0,"routine patrols with unchanged verified rows must skip redundant EMA handoffs");
  const resumeEventOffset=events.length;
  system.suspend();
  await system.resume();
  const resumedSkips=new Set(events.slice(resumeEventOffset).filter(event=>event.status==="backfill-series-scan-skipped").map(event=>event.timeframe));
  assert.equal(resumedSkips.size,0,"page resume must refresh completed series rather than skip their latest tails");
  const resumedScanned=new Set(events.slice(resumeEventOffset).filter(event=>event.status==="backfill-series-completed"||(event.status==="backfill-series-failed"&&event.retryPending===true)).map(event=>event.timeframe));
  assert.equal(resumedScanned.size,5,"page resume must refresh all five latest tails without repeating completed history scans");
  assert.equal((await readOne("seriesMeta",seeded.key)).fullHistoryGateVerifiedAt,firstFullHistoryAuditAt,"routine resume must not repeat the explicit full-history audit");
  await system.start();
  assert.equal((await readOne("seriesMeta",seeded.key)).fullHistoryGateVerifiedAt,firstFullHistoryAuditAt,"routine retries must not repeat the explicit full-history audit");
  const report=await system.exportDiagnostics();
  assert.equal(report.totalTasks,5);
  assert.equal(report.statusCounts.completed,5);
 } finally {
  system.destroy();globalThis.fetch=oldFetch;Date.now=realNow;
 }
});



test("backfill does not run a competing periodic latest-candle patrol", async () => {
 const oldFetch=globalThis.fetch,oldSetInterval=globalThis.setInterval;
 const states=[];let fiveSecondIntervals=0;
 globalThis.setInterval=(fn,delay,...args)=>{if(delay===5000)fiveSecondIntervals++;return oldSetInterval(fn,delay,...args)};
 globalThis.fetch=async input=>{
  const url=new URL(String(input)),interval=url.searchParams.get("interval");
  const from=Number(url.searchParams.get("from")),to=Number(url.searchParams.get("to"));
  if(interval==="1h"){const rows=[];for(let time=from;time<=to;time+=hour)rows.push(candle(time));return response(rows)}
  return response([candle(from)]);
 };
 const system=createV10BackfillSystem({instruments:[],isHidden:()=>false,onState:state=>states.push(state)});
 try{
  await system.start();
  assert.equal(fiveSecondIntervals,0,"history backfill must not install the closed-candle polling timer");
  assert.equal(states.some(state=>state.status==="post-close-reconciliation"),false);
 }finally{system.destroy();globalThis.fetch=oldFetch;globalThis.setInterval=oldSetInterval}
});

test("engine startup failure is retried after IndexedDB becomes available", async()=>{
 const events=[],system=createV10BackfillSystem({instruments:[],isHidden:()=>false,onState:s=>events.push(s)});
 const originalOpen=indexedDB.open.bind(indexedDB),originalSetTimeout=globalThis.setTimeout;
 let failOnce=true,retry=null;
 indexedDB.open=(...args)=>{if(failOnce){failOnce=false;throw new Error("temporary IndexedDB unavailable")}return originalOpen(...args)};
 globalThis.setTimeout=(fn,delay,...args)=>{
  if(delay>=30000){retry=()=>fn(...args);return {unref(){}}}
  return originalSetTimeout(fn,delay,...args);
 };
 try{
  await system.start();
  assert.ok(retry,"engine failure must schedule an automatic retry");
  assert.equal(system.state.retryPending,true,"the updater-facing state must report a scheduled retry as active work");
  assert.ok(system.state.retryAt>Date.now(),"the updater-facing state must expose the scheduled retry deadline");
  indexedDB.open=originalOpen;
  globalThis.setTimeout=originalSetTimeout;
  retry();
  for(let i=0;i<50&&!events.some(s=>s.status==="backfill-finished");i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.ok(events.some(s=>s.status==="backfill-finished"),"same engine must restart normally once IndexedDB recovers");
 }finally{
  indexedDB.open=originalOpen;
  globalThis.setTimeout=originalSetTimeout;
  system.destroy();
 }
});

test("hidden startup waits for resume and duplicate starts do not create parallel runs", async()=>{
 let hidden=true;const events=[];
 const system=createV10BackfillSystem({instruments:[],isHidden:()=>hidden,onState:s=>events.push(s)});
 try{
  await system.start();
  assert.equal(events.some(s=>s.status==="backfill-started"),false);
  hidden=false;system.resume();
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(events.filter(s=>s.status==="backfill-started").length,1);
  assert.equal(events.filter(s=>s.status==="backfill-finished").length,1);
 }finally{system.destroy()}
});


test("engine retry uses increasing capped backoff across consecutive startup failures", async()=>{
 const events=[],system=createV10BackfillSystem({instruments:[],isHidden:()=>false,onState:s=>events.push(s)});
 const originalOpen=indexedDB.open.bind(indexedDB),originalSetTimeout=globalThis.setTimeout;
 const delays=[];let failCount=4;
 indexedDB.open=(...args)=>{if(failCount>0){failCount--;throw new Error("temporary IndexedDB startup failure")}return originalOpen(...args)};
 globalThis.setTimeout=(fn,delay,...args)=>{
  if(delay>=30000){delays.push({fn,delay,args});return {unref(){}}}
  return originalSetTimeout(fn,delay,...args);
 };
 try{
  for(let i=0;i<4;i++){
   if(i===0)await system.start();
   else{
    const retry=delays.shift();
    assert.ok(retry,"failed engine must have a retry timer");
    retry.fn(...retry.args);
    for(let n=0;n<100&&(events.filter(s=>s.status==="backfill-engine-failed").length<i+1||system.state.running);n++)await new Promise(resolve=>originalSetTimeout(resolve,5));
   }
   assert.equal(events.filter(s=>s.status==="backfill-engine-failed").length,i+1);
   const scheduled=delays[0];
   const expectedDelay=[60000,120000,240000,300000][i];
   assert.ok(scheduled?.delay<=expectedDelay&&scheduled?.delay>expectedDelay-1000,"retry delay should match the capped backoff within timer scheduling precision");
  }
 }finally{
  indexedDB.open=originalOpen;globalThis.setTimeout=originalSetTimeout;system.destroy();
 }
});

test("partial database startup failure releases the already-open backfill database", async()=>{
 const originalOpen=indexedDB.open.bind(indexedDB);let calls=0;
 indexedDB.open=(...args)=>{calls++;if(calls===2)throw new Error("market database temporarily unavailable");return originalOpen(...args)};
 const system=createV10BackfillSystem({instruments:[],isHidden:()=>false});
 try{
  await system.start();
  assert.equal(calls,2);
  indexedDB.open=originalOpen;
  const db=await new Promise((resolve,reject)=>{
   const req=indexedDB.open("vegas-v14-backfill",3);
   const timer=setTimeout(()=>reject(new Error("backfill DB remained blocked by leaked connection")),250);
   req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains("upgrade-probe"))req.result.createObjectStore("upgrade-probe")};
   req.onsuccess=()=>{clearTimeout(timer);resolve(req.result)};
   req.onerror=()=>{clearTimeout(timer);reject(req.error)};
   req.onblocked=()=>{};
  });
  db.close();
  await new Promise((resolve,reject)=>{
   const req=indexedDB.deleteDatabase("vegas-v14-backfill");
   req.onsuccess=resolve;req.onerror=()=>reject(req.error);req.onblocked=()=>reject(new Error("backfill DB deletion blocked after connection cleanup test"));
  });
 }finally{indexedDB.open=originalOpen;system.destroy()}
});


test("lease renewal failure aborts the current scan and automatically reacquires the lease", async()=>{
 await seed();
 const events=[],originalFetch=globalThis.fetch,originalSetInterval=globalThis.setInterval,originalClearInterval=globalThis.clearInterval,originalSetTimeout=globalThis.setTimeout;
 const externalDB=await new Promise((resolve,reject)=>{
  const req=indexedDB.open("vegas-v14-backfill",2);
  req.onupgradeneeded=()=>{const db=req.result;if(!db.objectStoreNames.contains("tasks"))db.createObjectStore("tasks",{keyPath:"id"});if(!db.objectStoreNames.contains("staging")){const s=db.createObjectStore("staging",{keyPath:"id"});s.createIndex("series","series",{unique:false})}if(!db.objectStoreNames.contains("locks"))db.createObjectStore("locks",{keyPath:"id"})};
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
 });
 const system=createV10BackfillSystem({instruments:[{symbol:"SIM",gateContract:"SIM_USDT"}],isHidden:()=>false,onState:s=>events.push(s)});
 let leaseTick=null,retry=null,blockRequests=true,fetchCalls=0;
 globalThis.setInterval=(fn,delay,...args)=>{
  if(delay===20000){leaseTick=()=>fn(...args);return 998877}
  return originalSetInterval(fn,delay,...args);
 };
 globalThis.clearInterval=id=>{if(id!==998877)originalClearInterval(id)};
 globalThis.setTimeout=(fn,delay,...args)=>{
  if(delay===30000){retry={fn,args,delay};return {unref(){}}}
  return originalSetTimeout(fn,delay,...args);
 };
 globalThis.fetch=(input,options={})=>{
  fetchCalls++;
  if(blockRequests)return new Promise((resolve,reject)=>{
   const signal=options.signal,abort=()=>reject(new Error("request aborted by lost lease"));
   if(signal?.aborted)abort();else signal?.addEventListener("abort",abort,{once:true});
  });
  const url=new URL(String(input)),interval=url.searchParams.get("interval");
  if(url.searchParams.has("from"))return Promise.resolve(response([]));
  const now=Date.now(),currentHour=Math.floor(now/3600000)*hour;
  if(interval==="1h")return Promise.resolve(response(Array.from({length:12},(_,i)=>candle(currentHour-(11-i)*hour))));
  const tf=interval==="15m"?"15m":interval==="30m"?"30m":interval==="4h"?"4H":"8H",step=tf==="15m"?900:tf==="30m"?1800:tf==="4H"?4*hour:8*hour,expected=expectedLatestCandleTimestamp(tf,now);
  return Promise.resolve(response([candle(expected-2*step),candle(expected-step),candle(expected)]));
 };
 try{
  const firstRun=system.start();
  for(let i=0;i<200&&(!leaseTick||fetchCalls<1);i++)await new Promise(resolve=>originalSetTimeout(resolve,5));
  assert.ok(leaseTick&&fetchCalls>0,"the scan must acquire a lease and begin fetching");
  await new Promise((resolve,reject)=>{
   const tx=externalDB.transaction(["locks"],"readwrite");
   tx.objectStore("locks").put({id:"global",owner:"other-tab",expiresAt:Date.now()+60000});
   tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);
  });
  leaseTick();
  await firstRun;
  assert.ok(events.some(s=>s.status==="backfill-lease-lost"),"lease ownership loss must be detected");
  assert.ok(retry,"lease loss must schedule automatic recovery");
  await new Promise((resolve,reject)=>{
   const tx=externalDB.transaction(["locks"],"readwrite");
   tx.objectStore("locks").put({id:"global",owner:"other-tab",expiresAt:0});
   tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);
  });
  blockRequests=false;
  retry.fn(...retry.args);
  for(let i=0;i<4000&&(!events.some(s=>s.status==="backfill-finished"&&s.interrupted===false)||system.state.running);i++)await new Promise(resolve=>originalSetTimeout(resolve,10));
  assert.ok(events.some(s=>s.status==="backfill-finished"&&s.interrupted===false),"the same system must reacquire the lease and finish a later scan: "+JSON.stringify({statuses:events.map(s=>s.status),state:system.state,fetchCalls}));
 }finally{
  externalDB.close();globalThis.fetch=originalFetch;globalThis.setInterval=originalSetInterval;globalThis.clearInterval=originalClearInterval;globalThis.setTimeout=originalSetTimeout;
  system.destroy();
 }
});


test("failed tasks respect retry backoff unless an explicit repair is requested",async()=>{
 const market=await openMarketDB(),back=await openBackfillDB(),now=Date.now(),t=expectedLatestCandleTimestamp("4H",now);
 const completeKey="gate-usdt:SIM_USDT:4H",deferredKey="gate-usdt:SIM_USDT:8H",retryAt=Date.now()+120000;
 await clearMarketSeries(market,[completeKey,deferredKey]);
 const marketTx=market.transaction(["candleRows","seriesMeta"],"readwrite");
 marketTx.objectStore("candleRows").put({id:completeKey+"|"+t,series:completeKey,t,o:100,h:103,l:99,c:101,v:5});
 marketTx.objectStore("candleRows").put({id:completeKey+"|"+(t+1),series:completeKey,t:t+1,o:100,h:103,l:99,c:101,v:5});
 marketTx.objectStore("seriesMeta").put({id:completeKey,historyComplete:true,historyBoundaryReached:true,historyBoundaryStatus:"gate-api-empty-multi-window-confirmed",historyBoundaryProof:{version:1,seriesKey:completeKey,timeframe:"4H",oldestTimestamp:t,method:"gate-api-empty-multi-window-confirmed",verifiedAt:now,probeWindows:[{from:t-200,to:t-1},{from:t-400,to:t-201}],emptyWindows:2},candleCount:1,oldestTimestamp:t,newestTimestamp:t,requestStatus:"history-complete-verified"});
 marketTx.objectStore("seriesMeta").put({id:deferredKey,historyComplete:false,historyBoundaryReached:false,candleCount:0,oldestTimestamp:null,newestTimestamp:null,requestStatus:"history-gap-pending"});
 await new Promise((resolve,reject)=>{marketTx.oncomplete=resolve;marketTx.onerror=marketTx.onabort=()=>reject(marketTx.error)});
 const taskTx=back.transaction(["tasks"],"readwrite");
 taskTx.objectStore("tasks").put({id:completeKey,key:completeKey,symbol:"SIM",contract:"SIM_USDT",timeframe:"4H",status:"failed",attempt:2,nextRetryAt:retryAt,historyCursor:null});
 taskTx.objectStore("tasks").put({id:deferredKey,key:deferredKey,symbol:"SIM",contract:"SIM_USDT",timeframe:"8H",status:"failed",attempt:2,nextRetryAt:retryAt,historyCursor:null});
 await new Promise((resolve,reject)=>{taskTx.oncomplete=resolve;taskTx.onerror=taskTx.onabort=()=>reject(taskTx.error)});
 market.close();back.close();
 const events=[],requests=[],oldFetch=globalThis.fetch;
 globalThis.fetch=async input=>{requests.push(String(input));return response([])};
 const system=createV10BackfillSystem({instruments:[{symbol:"SIM",gateContract:"SIM_USDT"}],isHidden:()=>false,onState:s=>events.push(s)});
 const realNow=Date.now;
 try{
  await system.start();
  assert.ok(events.some(event=>event.status==="backfill-series-retry-deferred"&&event.key===completeKey));
  assert.ok(events.some(event=>event.status==="backfill-series-retry-deferred"&&event.key===deferredKey));
  assert.ok(!requests.some(url=>url.includes("interval=4h")||url.includes("interval=8h")),"not-yet-due failed series must not be requested");
  Date.now=()=>retryAt+1;
  await system.start();
  assert.ok(requests.some(url=>url.includes("interval=4h"))&&requests.some(url=>url.includes("interval=8h")),"both failed series become eligible when their retry time is reached");
  assert.equal((await readOne("candleRows",completeKey+"|"+(t+1))),null,"invalid cached rows must be removed when the failed task becomes eligible");
  const backDB=await openBackfillDB();
  const task=await new Promise((resolve,reject)=>{const tx=backDB.transaction(["tasks"],"readonly"),req=tx.objectStore("tasks").get(completeKey);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)});
  backDB.close();
  assert.equal(task.status,"failed","a Gate request failure must not be mistaken for a completed history scan");
 }finally{Date.now=realNow;system.destroy();globalThis.fetch=oldFetch}
});


test("saved history cursor is advisory and reconciles to the actual local oldest candle", async()=>{
 const seeded=await seed(),events=[],oldFetch=globalThis.fetch;
 const back=await openBackfillDB();
 try{const tx=back.transaction(["tasks"],"readwrite");tx.objectStore("tasks").put({id:seeded.key,key:seeded.key,symbol:"SIM",contract:"SIM_USDT",timeframe:"4H",status:"pending",historyCursor:1,attempt:0,nextRetryAt:0});await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error)})}finally{back.close()}
 globalThis.fetch=async input=>{const url=new URL(String(input)),interval=url.searchParams.get("interval");if(url.searchParams.has("from"))return response([]);if(interval==="1h")return response(Array.from({length:12},(_,i)=>candle(Math.floor(Date.now()/3600000)*hour-(11-i)*hour)));return response([candle(expectedLatestCandleTimestamp("4H"))])};
 const system=createV10BackfillSystem({instruments:[{symbol:"SIM",gateContract:"SIM_USDT"}],isHidden:()=>false,onState:s=>events.push(s)});
 try{await system.start();assert.ok(events.some(event=>event.status==="backfill-cursor-reconciled"),JSON.stringify(events))}finally{system.destroy();globalThis.fetch=oldFetch}
});


test("one local cache read failure is isolated to its series and does not abort the full patrol", async()=>{
 const contract="FAULT_USDT",events=[],market=await openMarketDB(),back=await openBackfillDB();
 const tasks=["15m","30m","1H","4H","8H"].map(timeframe=>{
  const key="gate-usdt:"+contract+":"+timeframe;
  return {id:key,key,symbol:"FAULT",contract,timeframe,status:"failed",attempt:1,nextRetryAt:Date.now()+120000,historyCursor:null};
 });
 const tx=back.transaction(["tasks"],"readwrite");
 for(const task of tasks)tx.objectStore("tasks").put(task);
 await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error)});
 market.close();back.close();
 const originalGetAll=IDBIndex.prototype.getAll,originalFetch=globalThis.fetch;
 let injected=0;
 IDBIndex.prototype.getAll=function(key){
  if(injected<2&&this.name==="series"&&String(key||"").startsWith("gate-usdt:"+contract+":1H")){
   injected++;
   throw new Error("simulated local IndexedDB cache read failure");
  }
  return originalGetAll.call(this,key);
 };
 globalThis.fetch=async()=>response([]);
 const system=createV10BackfillSystem({instruments:[{symbol:"FAULT",gateContract:contract}],isHidden:()=>false,onState:event=>events.push(event)});
 try{
  await system.start("manual-refresh");
  assert.equal(injected,1,"the local cache read fault must be isolated to its series during the direct active-period scan");
  assert.equal(events.filter(event=>event.status==="backfill-series-cache-check-failed").length,0);
  assert.equal(events.filter(event=>event.status==="backfill-series-cache-read-failed").length,0);
  assert.equal(events.filter(event=>event.status==="backfill-series-failed").length,5,"each series failure must be recorded independently without aborting the patrol");
  assert.ok(events.some(event=>event.status==="backfill-finished"&&event.total===5),"the complete patrol must finish despite one cache-check failure");
  assert.equal(events.filter(event=>event.status==="backfill-engine-failed").length,0,"a per-series cache failure must not become an engine failure");
  assert.ok(events.filter(event=>event.status==="backfill-series-failed").length>=4,"remaining failed series must be attempted independently");
 }finally{
  system.destroy();
  IDBIndex.prototype.getAll=originalGetAll;
  globalThis.fetch=originalFetch;
 }
});


test("failed Gate requests reconcile EMA from the persisted partial K-line series", async () => {
 const oldFetch=globalThis.fetch,events=[],handoffs=[];
 // A transport failure exercises the worker catch/recovery path for every timeframe.
 // Empty historical pages can instead enter the separate two-round boundary-confirmation path.
 globalThis.fetch=async()=>{throw new Error("synthetic Gate transport failure")};
 const system=createV10BackfillSystem({
  instruments:[{symbol:"SIM",gateContract:"SIM_USDT"}],
  isHidden:()=>false,
  onSeriesUpdated:async detail=>{handoffs.push(detail);return {emaUpdated:true,emaVerified:true}},
  onState:event=>events.push(event)
 });
 try{
  await system.start("manual-refresh");
  const failed=events.filter(event=>event.status==="backfill-series-failed"&&!event.retryPending);
  assert.ok(failed.length>=4,"each independently failing Gate worker path must record its transport failure");
  const failureRecoveries=handoffs.filter(item=>item.reason==="backfill-failure-ema-recovery");
  assert.equal(failureRecoveries.length,failed.length,"every worker exception must trigger EMA recovery from persisted rows");
  assert.ok(failureRecoveries.every(item=>item.key&&item.timeframe),"each recovery handoff must identify its exact series");
  assert.ok(events.some(event=>event.status==="backfill-finished"&&event.total>=1));
 }finally{
  system.destroy();
  globalThis.fetch=oldFetch;
 }
});


test("backfill scan returns an explicit zero-failure summary",async()=>{
 const events=[],system=createV10BackfillSystem({instruments:[],isHidden:()=>false,onState:event=>events.push(event)});
 try{
  const result=await system.start("scheduled");
  assert.deepEqual(result,{total:0,failed:0,failedKeys:[],interrupted:false});
  assert.ok(events.some(event=>event.status==="backfill-finished"&&event.total===0&&event.failed===0));
 }finally{system.destroy()}
});

 
test("completed backfill proof is never trusted when local cache rows contain a gap",()=>{
 const key="gate-usdt:SIM_USDT:1H",now=Date.now(),step=hour,oldest=expectedLatestCandleTimestamp("1H",now)-2*step;
 const rows=[0,2].map(index=>({id:key+"|"+(oldest+index*step),series:key,t:oldest+index*step,o:100,h:103,l:99,c:101,v:5}));
 const proof={version:2,seriesKey:key,timeframe:"1H",oldestTimestamp:oldest,method:"gate-api-empty-multi-window-confirmed",firstVerifiedAt:now-60000,verifiedAt:now,confirmationRounds:2,probeWindows:[{from:oldest-200,to:oldest-1},{from:oldest-400,to:oldest-201}],emptyWindows:2};
 const meta={historyBoundaryReached:true,historyComplete:true,historyBoundaryStatus:proof.method,historyBoundaryProof:proof,latestGapStatus:"clear",cacheIntegrityStatus:"verified",structureVerified:true,candleCount:2,oldestTimestamp:oldest,newestTimestamp:oldest+2*step};
 const task={status:"completed",result:{boundaryReached:true}};
 assert.equal(hasVerifiedCompletedHistory(task,meta,key,"1H",rows),false,"a completed marker cannot conceal an internal missing candle");
 const completeRows=[0,1,2].map(index=>({id:key+"|"+(oldest+index*step),series:key,t:oldest+index*step,o:100,h:103,l:99,c:101,v:5}));
 assert.equal(hasVerifiedCompletedHistory(task,{...meta,candleCount:3},key,"1H",completeRows),true,"a structurally complete local series may reuse its verified history proof");
});

test("maintenance resumes live K-line independently of a pending backfill cycle",async()=>{
 let releaseBackfill,controllerResumed=false,backfillResumeCalled=false;
 const pendingBackfill=new Promise(resolve=>{releaseBackfill=resolve});
 const controller={resume:()=>{controllerResumed=true;return Promise.resolve(true)},suspend(){},destroy(){}};
 const backfill={resume:()=>{backfillResumeCalled=true;return pendingBackfill},requestFullScan:()=>Promise.resolve({failed:0}),suspend(){},destroy(){}};
 const coordinator=createKlineMaintenanceCoordinator({controller,backfill,isHidden:()=>false});
 const initial=coordinator.run("open");
 await Promise.resolve();
 const resumed=coordinator.resume();
 await Promise.resolve();
 assert.equal(controllerResumed,true,"live K-line controller resumes without waiting for historical backfill");
 releaseBackfill({failed:0});
 await Promise.all([initial,resumed]);
 assert.equal(backfillResumeCalled,true);
 coordinator.destroy();
});
 
test("V14 resumes WebSocket subscriptions before asynchronous history maintenance",async()=>{
 const runtime=await readFile(new URL("../modules/v14-runtime.js",import.meta.url),"utf8");
 const start=runtime.indexOf("async function resumeRuntime()");
 const end=runtime.indexOf("\nfunction teardown()",start);
 assert.ok(start>=0&&end>start,"V14 resume lifecycle must exist");
 const resume=runtime.slice(start,end);
 assert.ok(resume.indexOf("subscriptionManager?.resume()")<resume.indexOf("maintenance?.resume()"),"live subscriptions must resume before background backfill");
 assert.doesNotMatch(resume,/await maintenance\?\.resume\(\)/,"resubscription must not wait for the full backfill cycle");
});

test("maintenance forwards websocket reconnect into a targeted backfill repair",async()=>{
 const calls=[];
 const controller={resume:async()=>true,suspend(){},destroy(){}};
 const backfill={requestRepair:async(...args)=>{calls.push(args);return {failed:0}},resume:async()=>({failed:0}),suspend(){},destroy(){}};
 const coordinator=createKlineMaintenanceCoordinator({controller,backfill,isHidden:()=>false});
 await coordinator.run("reconnect","gate-usdt:SIM_USDT:1H");
 assert.deepEqual(calls,[["reconnect","gate-usdt:SIM_USDT:1H"]]);
 coordinator.destroy();
});

test("live controller resume errors are surfaced without cancelling backfill",async()=>{
 let backfillCalled=false;
 const expectedError=new Error("live resume failed");
 const controller={resume:()=>Promise.reject(expectedError),suspend(){},destroy(){}};
 const backfill={resume:async()=>{backfillCalled=true;return {failed:0}},requestFullScan:async()=>({failed:0}),suspend(){},destroy(){}};
 const coordinator=createKlineMaintenanceCoordinator({controller,backfill,isHidden:()=>false});
 await assert.rejects(coordinator.resume(),error=>error===expectedError);
 assert.equal(backfillCalled,true,"backfill continues independently even when live resume fails");
 coordinator.destroy();
});


test("Gate backfill starts with the active symbol and timeframe like the V13 controller repair path",async()=>{
 const source=await readFile(new URL("../kline/backfill/v10-backfill-system.js",import.meta.url),"utf8");
 const runtime=await readFile(new URL("../modules/v14-runtime.js",import.meta.url),"utf8");
 assert.match(source,/getActiveSelection=\(\)=>\(\{\}\)/);
 assert.match(source,/const active=getActiveSelection\(\)\|\|\{\},plan=buildPatrolPlan\(instruments,active\.symbol\|\|"",active\.timeframe\|\|"4H"\)/);
 assert.match(runtime,/getActiveSelection:\(\)=>controller\?\.state\|\|\{\}/);
 assert.match(runtime,/async function selectKlineSeries\(symbol,contract,tf\).*maintenance\.run\("reconnect","gate-usdt:"\+contract\+":"\+tf\)/);
 assert.match(runtime,/onResync:\(\)=>\{void maintenance\.run\("reconnect"\)/);
});