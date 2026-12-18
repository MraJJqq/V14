import test from "node:test";
import assert from "node:assert/strict";
import {buildGateSubscriptionPlan} from "../kline/gate-websocket-subscriptions.js";

test("subscribes every V14 instrument to all five native Gate timeframe feeds",()=>{
 const instruments=Array.from({length:11},(_,index)=>({symbol:"S"+index,gateContract:"S"+index+"_USDT"}));
 const plan=buildGateSubscriptionPlan(instruments);
 assert.equal(plan.length,55);
 assert.equal(plan[0].contract,"S0_USDT");
 assert.equal(new Set(plan.map(item=>item.key)).size,55);
 assert.deepEqual([...new Set(plan.map(item=>item.timeframe))],["15m","30m","1H","4H","8H"]);
 assert.deepEqual(plan.slice(0,5).map(item=>item.interval),["15m","30m","1h","4h","8h"]);
});

test("derives contract names from USDT symbols and deduplicates identical contracts",()=>{
 const plan=buildGateSubscriptionPlan([{symbol:"BTC",contract:"BTCUSDT"},{symbol:"BTC2",gateContract:"BTC_USDT"}]);
 assert.equal(plan.length,5);
 assert.deepEqual(plan.map(item=>item.key),["15m|BTC_USDT","30m|BTC_USDT","1h|BTC_USDT","4h|BTC_USDT","8h|BTC_USDT"]);
});
