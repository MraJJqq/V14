import test from "node:test";
import assert from "node:assert/strict";
import { EMA_PERIODS } from "../kline/ema-engine.js";
import { buildGateEmaArrays, expectedGateCandleStart } from "../kline/gate-kline-controller.js";
const TIMEFRAMES=["15m","30m","1H","4H","8H"];
const STEP={"15m":900,"30m":1800,"1H":3600,"4H":14400,"8H":28800};

test("unfinished Gate candles are excluded from EMA input for every native period",()=>{
 const now=Date.parse("2026-12-19T12:34:56Z");
 for(const tf of TIMEFRAMES){
  const step=STEP[tf],latestClosed=expectedGateCandleStart(tf,now);
  const closed=Array.from({length:700},(_,i)=>{const c=100+i;return {t:latestClosed-(699-i)*step,o:c,h:c+2,l:c-1,c,v:1,q:1};});
  const forming={t:latestClosed+step,o:800,h:805,l:799,c:804,v:2,q:2};
  const rows=[...closed,forming],result=buildGateEmaArrays(rows,tf,now);
  assert.equal(result.closed.length,700,tf);
  for(const period of EMA_PERIODS){
   assert.equal(result.values[String(period)].length,701,tf+" EMA "+period);
   assert.ok(Number.isFinite(result.values[String(period)][699]),tf+" closed EMA "+period);
   assert.equal(result.values[String(period)][700],result.values[String(period)][699],tf+" forming candle carry "+period);
  }
 }
});
