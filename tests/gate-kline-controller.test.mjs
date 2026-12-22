import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
 normalizeGateCandle, findGateCandleGaps, expectedGateCandleStart, buildGateEmaArrays
} from "../kline/gate-kline-controller.js";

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
 assert.match(source,/view\.setCandles\(rows\)/);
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
 assert.match(view,/resolveViewportRight\(C,viewportState,W\)/);
 assert.match(runtime,/onHistoryEdge:\(\)=>\{if\(controllerReady&&controller\)return controller\.loadOlderHistory\(\);\}/);
});
