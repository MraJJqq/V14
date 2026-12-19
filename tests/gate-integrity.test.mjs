import test from "node:test";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { isValidCandle, findCandleGaps, findRealtimeCandleGaps, findMissingRangeTimestamps, expectedLatestCandleTimestamp, hasLatestCoverage, buildPatrolPlan } from "../kline/gate-kline-controller.js";
import { buildGateSubscriptionPlan, websocketReconnectDelay } from "../kline/gate-websocket-subscriptions.js";
import { shouldRunFullHistoryAudit } from "../kline/backfill/v10-backfill-system.js";
await import("../modules/shared/instrument-catalog.js");
const { INSTRUMENTS, GATE_CONTRACTS } = await import("../modules/shared/universe-v13.js");

test("Gate contract mapping preserves the complete V13 instrument universe",()=>{
 assert.equal(INSTRUMENTS.length,11);
 assert.deepEqual(INSTRUMENTS.map(x=>x.symbol),["BTC","HYPE","XAU","CL","SKHYNIX","MU","OPENAI","MSFT","GOOGL","SPCX","NVDA"]);
 for(const item of INSTRUMENTS) assert.equal(GATE_CONTRACTS[item.symbol],item.contract.replace(/USDT$/,"_USDT"));
});
test("Gate websocket subscribes every instrument to all five native intervals",()=>{
 const plan=buildGateSubscriptionPlan(INSTRUMENTS.map(x=>({...x,gateContract:GATE_CONTRACTS[x.symbol]})));
 assert.equal(plan.length,55);
 assert.deepEqual([...new Set(plan.map(x=>x.timeframe))],["15m","30m","1H","4H","8H"]);
 assert.equal(new Set(plan.map(x=>x.key)).size,55);
});
test("Gate native candle alignment and gap detection use exact period boundaries",()=>{
 const base=Date.UTC(2026,11,19,0,0,0)/1000;
 const rows=[{t:base,o:10,h:11,l:9,c:10,v:1},{t:base+1800,o:10,h:12,l:10,c:11,v:2}];
 assert.equal(isValidCandle(rows[0],"15m"),true);
 assert.equal(isValidCandle({...rows[0],t:base+60},"15m"),false);
 assert.equal(findCandleGaps(rows,"15m")[0].missingCount,1);
 assert.deepEqual(findMissingRangeTimestamps(rows,"15m",base,base+1800,10).samples,[base+900]);
});
test("latest candle time is the last fully closed native bucket",()=>{
 const now=Date.UTC(2026,11,19,10,37,0);
 assert.equal(expectedLatestCandleTimestamp("15m",now),Date.UTC(2026,11,19,10,15,0)/1000);
 const rows=[{t:Date.UTC(2026,11,19,10,15,0)/1000,o:10,h:11,l:9,c:10,v:1}];
 assert.equal(hasLatestCoverage(rows,"15m",now,0),true);
});
test("cache patrol plan and source audit are bounded by actual integrity conditions",()=>{
 const plan=buildPatrolPlan(INSTRUMENTS.map(x=>({...x,gateContract:GATE_CONTRACTS[x.symbol]})));
 assert.equal(plan.length,55);
 assert.equal(shouldRunFullHistoryAudit({internalGapCount:3}),false);
 assert.equal(shouldRunFullHistoryAudit({invalidRowCount:1}),true);
 assert.equal(shouldRunFullHistoryAudit({forceSourceAudit:true}),true);
});
test("websocket reconnect delay uses capped exponential backoff",()=>{
 assert.equal(websocketReconnectDelay(0),1000);
 assert.equal(websocketReconnectDelay(1),2000);
 assert.equal(websocketReconnectDelay(20),30000);
});


test("Gate server clock is calibrated before subscriptions and drives closed-candle boundaries",async()=>{
 const controller=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 const runtime=await readFile(new URL("../modules/v14-runtime.js",import.meta.url),"utf8");
 const backfill=await readFile(new URL("../kline/backfill/v10-backfill-system.js",import.meta.url),"utf8");
 assert.match(controller,/GATE_SERVER_TIME_URL="https:\/\/api\.gateio\.ws\/api\/v4\/spot\/time"/);
 assert.match(controller,/GATE_SERVER_OFFSET=serverTime-\(before\+after\)\/2/);
 assert.ok((controller.match(/now=Date\.now\(\)\+GATE_SERVER_OFFSET/g)||[]).length>=8,
  "candle closure, latest coverage and EMA readiness must use Gate-adjusted time");
 assert.match(controller,/async function initialize\(\)[\s\S]*?syncServerTime\(\)/);
 assert.match(controller,/async function refreshServerTimeIfStale\(\)/);
 assert.match(controller,/return Object\.freeze\(\{initialize,refreshServerTimeIfStale,select/);
 assert.match(runtime,/await controller\.initialize\(\)[\s\S]*?startMarketSubscriptions\(\)/,
  "Gate server time must be calibrated before the WebSocket subscription manager starts");
 assert.match(backfill,/refreshServerTime=async\(\)=>false/);
 assert.match(backfill,/marketDB=await openMarketDB\(\);\s*await refreshServerTime\(\)/,
  "backfill must refresh the Gate clock before checking candle time boundaries");
 assert.match(runtime,/refreshServerTime:\(\)=>controller\.refreshServerTimeIfStale\(\)/);
});


test("Gate realtime controller preserves exchange push timestamps in the local provenance clock",async()=>{
 const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 const runtime=await readFile(new URL("../modules/v14-runtime.js",import.meta.url),"utf8");
 assert.match(source,/async function ingestRealtime\(nextContract,tf,rawRows,streamMeta=\{\}\)/);
 assert.match(source,/pushTime=Number\(streamMeta\?\.pushTime\),receivedAt=Number\.isFinite\(pushTime\)&&pushTime>0\?pushTime-GATE_SERVER_OFFSET:sourceTimestamp\(\)/);
 assert.match(runtime,/onCandle:\(contract,tf,rows,meta\)=>\{void controller\.ingestRealtime\(contract,tf,rows,meta\)/);
});


test("realtime gap detection checks only the previous tail and incoming candles",()=>{
 const base=Date.UTC(2026,11,19,0,0,0)/1000,step=900;
 const existing=new Proxy([{t:base}],{get(target,property,receiver){
  if(property===Symbol.iterator||property==="map"||property==="filter")throw new Error("existing history must not be scanned");
  return Reflect.get(target,property,receiver);
 }});
 const gaps=findRealtimeCandleGaps(existing,[{t:base+step*3,o:10,h:11,l:9,c:10,v:1}],"15m");
 assert.deepEqual(gaps,[{from:base+step,to:base+step*2,missingCount:2,misaligned:false}]);
});


test("realtime continuity checks do not normalize or merge the full cached history",async()=>{
 const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 const helper=source.match(/export function findRealtimeCandleGaps\(existingRows,incomingRows,tf\)\{[\s\S]*?\n\}/);
 assert.ok(helper,"realtime gap helper must exist");
 assert.doesNotMatch(helper[0],/normalize\(existingRows|mergeCandleRows|findCandleGaps/,
  "per-push gap detection must inspect only the cached tail and incoming rows");
});


test("realtime gap checks compare pushes with the pre-write cached tail",async()=>{
 const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 const flush=source.match(/async function flushPendingWrites\(\)[\s\S]*?\n async function request/);
 assert.ok(flush);
 assert.match(flush[0],/previousTail=writeInfo\?\.previousNewestTimestamp==null\?\[\]:\[\{t:writeInfo\.previousNewestTimestamp\}\]/);
 assert.match(flush[0],/findRealtimeCandleGaps\(previousTail,p\.rows,seriesTimeframe\)/,
  "the gap check must compare incoming rows with the persisted pre-write tail, not the already-merged snapshot");
});
