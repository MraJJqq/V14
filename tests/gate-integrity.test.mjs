import test from "node:test";
import assert from "node:assert/strict";
import {
 normalizeGateCandle, findGateCandleGaps, expectedGateCandleStart,
 alignGateCandleBoundary, countMisalignedGateCandles, checkGateSeriesIntegrity,
 gateBucketStartSeconds, gateBucketEndSeconds, aggregateGateDailyCandles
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
test("Gate WebSocket amount field maps to quote turnover",()=>{
 const row=normalizeGateCandle({t:"1797638400",o:"100",h:"110",l:"90",c:"105",v:"12",a:"1260",w:false});
 assert.deepEqual([row.t,row.o,row.h,row.l,row.c,row.v,row.q],[1797638400,100,110,90,105,12,1260]);
});
test("Gate history candle arrays use the documented timestamp-volume-close-high-low-open order",()=>{
 const row=normalizeGateCandle(["1797638400","12","105","110","90","100"]);
 assert.deepEqual([row.t,row.o,row.h,row.l,row.c,row.v],[1797638400,100,110,90,105,12]);
});
test("all six selectable Gate intervals align to UTC boundaries",()=>{
 const now=Date.UTC(2026,11,19,12,34,56);
 for(const tf of ["15m","30m","1H","2H","4H","8H","D"]){
  const step={ "15m":900,"30m":1800,"1H":3600,"2H":7200,"4H":14400,"8H":28800,"D":86400 }[tf];
  const offset=tf==="D"?8*3600:0;
  assert.equal((alignGateCandleBoundary(now,tf)/1000+offset)%step,0);
  assert.equal((expectedGateCandleStart(tf,now)+offset)%step,0);
 }
});
test("unified time buckets use UTC+8 midnight for D and exact period ends",()=>{
 const dailyStart=Date.UTC(2026,11,29,16)/1000;
 assert.equal(gateBucketStartSeconds(dailyStart-1,"D"),dailyStart-86400);
 assert.equal(gateBucketStartSeconds(dailyStart,"D"),dailyStart);
 assert.equal(gateBucketEndSeconds(dailyStart,"D"),dailyStart+86400);
 for(const tf of ["15m","30m","1H","2H","4H","8H","D"]){
  const start=gateBucketStartSeconds(dailyStart,tf);
  const step={"15m":900,"30m":1800,"1H":3600,"2H":7200,"4H":14400,"8H":28800,"D":86400}[tf];
  assert.equal(gateBucketEndSeconds(start,tf)-start,step);
 }
});
test("daily candles are rebuilt from contiguous 1H data on UTC+8 day boundaries",()=>{
 const start=Date.UTC(2026,11,29,16)/1000;
 const hourly=[
  {t:start,o:100,h:110,l:95,c:105,v:2,q:200},
  {t:start+3600,o:105,h:115,l:100,c:112,v:3,q:330},
  {t:start+7200,o:112,h:120,l:108,c:118,v:4,q:472}
 ];
 const daily=aggregateGateDailyCandles(hourly,Date.UTC(2026,11,29,18,30));
 assert.equal(daily.length,1);
 assert.deepEqual([daily[0].t,daily[0].o,daily[0].h,daily[0].l,daily[0].c,daily[0].v,daily[0].q],[start,100,120,95,118,9,1002]);
 assert.deepEqual(aggregateGateDailyCandles([hourly[0],hourly[2]],Date.UTC(2026,11,29,18,30)),[]);
});
test("daily candle keeps the latest completed 1H close at the hour boundary",()=>{
 const start=Date.UTC(2026,11,29,16)/1000;
 const hourly=[
  {t:start,o:100,h:110,l:95,c:105,v:2,q:200},
  {t:start+3600,o:105,h:115,l:100,c:112,v:3,q:330}
 ];
 const daily=aggregateGateDailyCandles(hourly,(start+7200)*1000);
 assert.equal(daily.length,1);
 assert.deepEqual([daily[0].t,daily[0].o,daily[0].h,daily[0].l,daily[0].c,daily[0].v,daily[0].q],[start,100,115,95,112,5,530]);
});
test("daily aggregation rolls over cleanly at UTC+8 midnight",()=>{
 const previousStart=Date.UTC(2026,11,28,16)/1000;
 const currentStart=previousStart+86400;
 const hourly=[
  {t:currentStart-3600,o:90,h:95,l:88,c:94,v:5,q:470},
  {t:currentStart,o:100,h:105,l:98,c:103,v:2,q:206}
 ];
 const daily=aggregateGateDailyCandles(hourly,Date.UTC(2026,11,29,16,30));
 assert.equal(daily.length,1);
 assert.deepEqual([daily[0].t,daily[0].o,daily[0].h,daily[0].l,daily[0].c,daily[0].v,daily[0].q],[currentStart,100,105,98,103,2,206]);
 assert.deepEqual(aggregateGateDailyCandles([hourly[0]],Date.UTC(2026,11,29,16,30)),[]);
});
test("internal gap detector identifies missing native candles",()=>{
 const rows=[{t:100000,o:1,h:1,l:1,c:1,v:0,q:0},{t:100000+3*3600,o:1,h:1,l:1,c:1,v:0,q:0}];
 assert.deepEqual(findGateCandleGaps(rows,"1H"),[{from:103600,to:107200,count:2}]);
});
test("Gate WebSocket plan subscribes native feeds while D is derived from 1H",()=>{
 const plan=buildGateSubscriptionPlan(INSTRUMENTS.map(x=>({...x,gateContract:GATE_CONTRACTS[x.symbol]})));
 assert.equal(plan.length,55);
 assert.deepEqual([...new Set(plan.map(x=>x.timeframe))],["15m","30m","1H","4H","8H"]);
 assert.equal(plan.some(x=>x.timeframe==="D"),false);
});
