import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
 normalizeGateCandle, aggregateGateTwoHourCandles, aggregateGateDailyCandleFromHourly, alignGateCandleBoundary, findGateCandleGaps, expectedGateCandleStart, buildGateEmaArrays, dedupeGateCandleBuckets
} from "../kline/gate-kline-controller.js";

test("2H aggregation uses UTC+8 even-hour boundaries and exact OHLCV sums",()=>{const start=Date.UTC(2026,11,23,0,0,0)/1000,first={t:start,o:100,h:115,l:95,c:110,v:4,q:400},second={t:start+3600,o:110,h:130,l:90,c:120,v:5,q:500};assert.deepEqual(aggregateGateTwoHourCandles([first,second],(start+5400)*1000),[{t:start,o:100,h:130,l:90,c:120,v:9,q:900}]);assert.equal(aggregateGateTwoHourCandles([first,second],(start+5400)*1000)[0].t%7200,0);});
test("2H displays and updates from first live 1H half",()=>{const start=Date.UTC(2026,11,23,0,0,0)/1000,first={t:start,o:100,h:110,l:95,c:105,v:2,q:200};assert.deepEqual(aggregateGateTwoHourCandles([first],(start+1800)*1000),[{...first}]);const updated={...first,h:115,c:108,v:4,q:432};assert.deepEqual(aggregateGateTwoHourCandles([updated],(start+2400)*1000),[{...updated}]);});
test("2H stays provisional during second hour and merges only when both 1H halves exist",()=>{const start=Date.UTC(2026,11,23,0,0,0)/1000,first={t:start,o:100,h:110,l:95,c:105,v:2,q:200},second={t:start+3600,o:105,h:112,l:99,c:108,v:3,q:300};assert.deepEqual(aggregateGateTwoHourCandles([first],(start+5400)*1000),[{...first}]);assert.equal(aggregateGateTwoHourCandles([second],(start+5400)*1000).length,0);assert.deepEqual(aggregateGateTwoHourCandles([first,second],(start+5400)*1000),[{t:start,o:100,h:112,l:95,c:108,v:5,q:500}]);assert.equal(aggregateGateTwoHourCandles([first],(start+7200)*1000).length,0);});
test("Gate WebSocket candle objects normalize correctly",()=>{
 const row=normalizeGateCandle({t:1797638400,o:"10",h:"12",l:"9",c:"11",v:"4",sum:"44"});
 assert.deepEqual([row.t,row.o,row.h,row.l,row.c,row.v,row.q],[1797638400,10,12,9,11,4,44]);
});
test("Gate 8H gap detection uses native 28800-second intervals",()=>{
 const rows=[{t:0,o:1,h:1,l:1,c:1,v:1},{t:57600,o:1,h:1,l:1,c:1,v:1}];
 assert.deepEqual(findGateCandleGaps(rows,"8H"),[{from:28800,to:28800,count:1}]);
});
test("EMA values carry the last closed value onto the forming candle",()=>{
 const now=Date.parse("2026-12-19T12:34:56Z"),tf="1H",step=3600,latest=expectedGateCandleStart(tf,now);
 const rows=Array.from({length:700},(_,i)=>{const c=100+i;return {t:latest-(699-i)*step,o:c,h:c+1,l:c-1,c,v:1};});
 rows.push({t:latest+step,o:900,h:901,l:899,c:900,v:1});
 const result=buildGateEmaArrays(rows,tf,now);
 assert.equal(result.closed.length,700);
 assert.equal(result.values["676"][700],result.values["676"][699]);
});
test("Gate history request obeys the 2,000-candle range limit and V14 cache-first flow",async()=>{
 const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 assert.match(source,/\/api\/v4\/futures\/usdt\/candlesticks/);
 assert.match(source,/from,to/);
 assert.doesNotMatch(source,/from,to,limit:PAGE/);
 assert.match(source,/view\.setCandles\(rows/);
 assert.match(source,/void prepareEmaDisplay\(/);
 assert.match(source,/function repairUniverse\(/);
});

test("left-edge history pagination loads older Gate candles incrementally without forcing realtime repair",async()=>{
 const controller=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 const view=await readFile(new URL("../kline/v14-kline-view.js",import.meta.url),"utf8");
 const runtime=await readFile(new URL("../modules/v14-runtime.js",import.meta.url),"utf8");
 assert.match(controller,/async function loadOlderHistory\(\)/);
 assert.match(controller,/oldest-PAGE\*TF\[tf\]/);
 assert.match(controller,/fetchHistory\(contract,tf,start,end\)/);
 assert.match(controller,/history-edge-loaded/);
 assert.match(controller,/history-edge-exhausted/);
 assert.match(controller,/return Object\.freeze\(\{initialize,select,loadOlderHistory,/);
 assert.match(view,/onHistoryEdge=\(\)=>\{\}/);
 assert.match(view,/function checkHistoryEdge\(\)/);
 assert.match(view,/iAt\(0\)>32/);
 assert.match(view,/resolveViewportRight\(C,viewportState,W/);
 assert.match(runtime,/onHistoryEdge:\(\)=>\{if\(controllerReady&&controller\)return controller\.loadOlderHistory\(\);\}/);
});

test("Gate candles with different timestamps in one timeframe bucket collapse to one canonical candle",()=>{
 const start=Date.UTC(2026,11,26,8,0,0)/1000;
 const rows=dedupeGateCandleBuckets("1H",[
  {t:start,o:100,h:105,l:99,c:102,v:2,q:200},
  {t:start+37,o:102,h:108,l:101,c:107,v:3,q:321}
 ]);
 assert.equal(rows.length,1);
 assert.equal(rows[0].t,start);
 assert.equal(rows[0].c,107);
 assert.equal(rows[0].v,3);
});
test("Gate daily candle buckets remain aligned to UTC+8 midnight",()=>{
 const start=Date.UTC(2026,11,25,16,0,0)/1000;
 const rows=dedupeGateCandleBuckets("D",[
  {t:start,o:100,h:105,l:99,c:102,v:2,q:200},
  {t:start+3600,o:102,h:108,l:101,c:107,v:3,q:321}
 ]);
 assert.equal(rows.length,1);
 assert.equal(rows[0].t,start);
});
test("Gate REST daily history explicitly requests UTC+8",async()=>{
 const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 assert.match(source,/timezone:tf==="D"\?"utc8":undefined/);
});

test("all timeframe boundaries use the same UTC+8 alignment rule",()=>{
 const instant=Date.parse("2026-12-30T09:37:00Z");
 for(const [tf,step] of [["15m",900],["30m",1800],["1H",3600],["2H",7200],["4H",14400],["8H",28800],["D",86400]]){
  const expected=(Math.floor((Math.floor(instant/1000)+28800)/step)*step-28800)*1000;
  assert.equal(alignGateCandleBoundary(instant,tf),expected,tf);
 }
});
test("live daily candle is built from a complete UTC+8 hourly prefix",()=>{
 const start=Date.UTC(2026,11,29,16,0,0)/1000;
 const hourly=[
  {t:start,o:100,h:105,l:99,c:103,v:2,q:200},
  {t:start+3600,o:103,h:108,l:101,c:106,v:3,q:321},
  {t:start+7200,o:106,h:110,l:104,c:109,v:4,q:436}
 ];
 assert.deepEqual(aggregateGateDailyCandleFromHourly(hourly,start,(start+9000)*1000),
  {t:start,o:100,h:110,l:99,c:109,v:9,q:957});
 assert.equal(aggregateGateDailyCandleFromHourly([hourly[0],hourly[2]],start,(start+9000)*1000),null);
});
test("native daily websocket candles cannot overwrite UTC+8 hourly-derived daily candles",async()=>{
 const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 assert.match(source,/if\(tf==="D"&&streamMeta\.derivedFrom!=="1H"\)return/);
 assert.match(source,/if\(tf==="1H"\)return refreshLiveDailyFromHourly/);
});

test("hourly updates arriving during daily aggregation trigger a final rebuild",async()=>{
 const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 assert.match(source,/dailyBuildAgain\.add\(contract\)/);
 assert.match(source,/if\(dailyBuildAgain\.delete\(contract\)&&!destroyed\)/);
 assert.match(source,/queueMicrotask\(\(\)=>\{void refreshLiveDailyFromHourly/);
});
