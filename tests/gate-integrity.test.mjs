import test from "node:test";
import assert from "node:assert/strict";
import {
 normalizeGateCandle, findGateCandleGaps, expectedGateCandleStart,
 alignGateCandleBoundary, utc8BoundaryOffsetSeconds, countMisalignedGateCandles, checkGateSeriesIntegrity
} from "../kline/gate-kline-controller.js";
import { buildGateSubscriptionPlan } from "../kline/gate-websocket-subscriptions.js";
await import("../modules/shared/instrument-catalog.js");
const { INSTRUMENTS, GATE_CONTRACTS } = await import("../modules/shared/universe-v14.js");

test("Gate mapping preserves all eleven V14 instruments",()=>{
 assert.equal(INSTRUMENTS.length,11);
 assert.deepEqual(INSTRUMENTS.map(x=>x.symbol),["BTC","HYPE","XAU","CL","SKHYNIX","MU","OPENAI","MSFT","GOOGL","SPCX","NVDA"]);
 for(const item of INSTRUMENTS)assert.equal(GATE_CONTRACTS[item.symbol],item.contract.replace(/USDT$/,"_USDT"));
});
test("Gate futures candle objects normalize seconds and OHLCV",()=>{
 const row=normalizeGateCandle({t:"1797638400",o:"100",h:"110",l:"90",c:"105",v:"12",sum:"1260"});
 assert.deepEqual([row.t,row.o,row.h,row.l,row.c,row.v,row.q],[1797638400,100,110,90,105,12,1260]);
 assert.equal(normalizeGateCandle({t:"1797638400",o:"100",h:"90",l:"95",c:"105",v:"1"}),null);
});
test("Gate WebSocket amount maps into turnover for hourly-to-daily aggregation",()=>{const row=normalizeGateCandle({t:"1797638400",o:"100",h:"110",l:"90",c:"105",v:"12",a:"1260"});assert.equal(row.q,1260);});
test("Gate history candle arrays use the documented timestamp-volume-close-high-low-open order",()=>{
 const row=normalizeGateCandle(["1797638400","12","105","110","90","100"]);
 assert.deepEqual([row.t,row.o,row.h,row.l,row.c,row.v],[1797638400,100,110,90,105,12]);
});
test("all Gate intervals use the same UTC+8 boundary-offset rule",()=>{
 const now=Date.UTC(2026,11,19,12,34,56);
 for(const tf of ["15m","30m","1H","2H","4H","8H","D"]){
  const step={ "15m":900,"30m":1800,"1H":3600,"2H":7200,"4H":14400,"8H":28800,"D":86400 }[tf];
  const offset=utc8BoundaryOffsetSeconds(tf);
  assert.equal(offset,(8*3600)%step);
  assert.equal((alignGateCandleBoundary(now,tf)/1000+offset)%step,0);
  assert.equal((expectedGateCandleStart(tf,now)+offset)%step,0);
 }
});
test("internal gap detector identifies missing native candles",()=>{
 const rows=[{t:100000,o:1,h:1,l:1,c:1,v:0,q:0},{t:100000+3*3600,o:1,h:1,l:1,c:1,v:0,q:0}];
 assert.deepEqual(findGateCandleGaps(rows,"1H"),[{from:103600,to:107200,count:2}]);
});
test("Gate WebSocket subscribes five native feeds; D is derived from 1H",()=>{
 const plan=buildGateSubscriptionPlan(INSTRUMENTS.map(x=>({...x,gateContract:GATE_CONTRACTS[x.symbol]})));
 assert.equal(plan.length,55);
 assert.deepEqual([...new Set(plan.map(x=>x.timeframe))],["15m","30m","1H","4H","8H"]);
});
