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

import {createGateWebSocketSubscriptions} from "../kline/gate-websocket-subscriptions.js";
import {normalizeGateCardTicker} from "../cards/gate-card-ticker.js";
class FakeWebSocket{
 static OPEN=1;static instances=[];
 constructor(url){this.url=url;this.readyState=0;this.sent=[];FakeWebSocket.instances.push(this)}
 send(value){this.sent.push(JSON.parse(value))}
 open(){this.readyState=FakeWebSocket.OPEN;this.onopen?.()}
 message(value){this.onmessage?.({data:JSON.stringify(value)})}
 close(){this.readyState=3;this.onclose?.()}
}
function fakeTimers(){let next=1;const scheduled=[];return{scheduled,setTimeout(fn,delay){const id=next++;scheduled.push({id,fn,delay});return id},clearTimeout(){},setInterval(){return next++},clearInterval(){}}}
test("shares the Gate WebSocket for all 55 K-line feeds and the 11 card tickers",()=>{
 FakeWebSocket.instances.length=0;const timers=fakeTimers(),updates=[];
 const instruments=Array.from({length:11},(_,index)=>({symbol:"S"+index,gateContract:"S"+index+"_USDT"}));
 const manager=createGateWebSocketSubscriptions({instruments,onTicker:(contract,row)=>updates.push([contract,row.last]),WebSocketImpl:FakeWebSocket,setTimeoutImpl:timers.setTimeout,clearTimeoutImpl:timers.clearTimeout,setIntervalImpl:timers.setInterval,clearIntervalImpl:timers.clearInterval});
 manager.start();const ws=FakeWebSocket.instances[0];ws.open();
 const ticker=ws.sent.find(message=>message.channel==="futures.tickers");
 assert.equal(ticker.payload.length,11);assert.equal(manager.state.subscriptions,55);assert.equal(manager.state.tickerSubscriptions,11);
 ws.message({id:ticker.id,channel:"futures.tickers",event:"subscribe",error:null,result:{status:"success"}});
 assert.equal(manager.state.tickerAcknowledged,true);
 ws.message({channel:"futures.tickers",event:"update",result:[{contract:"S0_USDT",last:"123",change_price:"3"}]});
 assert.deepEqual(updates,[["S0_USDT","123"]]);manager.destroy();
});
test("normalizes Gate ticker last and daily open prices",()=>{
 assert.deepEqual(normalizeGateCardTicker({contract:"BTC_USDT",last:"110",change_price:"10"}),{contract:"BTC_USDT",last:110,open:100});
 assert.deepEqual(normalizeGateCardTicker({contract:"BTC_USDT",last:"110",change_percentage:"10"}),{contract:"BTC_USDT",last:110,open:100});
 assert.equal(normalizeGateCardTicker({contract:"BTC_USDT",last:"0"}),null);
});

test("drops out-of-order Gate candle pushes per contract and timeframe",()=>{
 FakeWebSocket.instances.length=0;const timers=fakeTimers(),updates=[];
 const manager=createGateWebSocketSubscriptions({
  instruments:[{symbol:"BTC",gateContract:"BTC_USDT"}],
  onCandle:(contract,timeframe,rows,meta)=>updates.push({contract,timeframe,close:rows[0].c,pushTime:meta.pushTime}),
  WebSocketImpl:FakeWebSocket,setTimeoutImpl:timers.setTimeout,clearTimeoutImpl:timers.clearTimeout,
  setIntervalImpl:timers.setInterval,clearIntervalImpl:timers.clearInterval
 });
 manager.start();const ws=FakeWebSocket.instances[0];ws.open();
 const candle=(close,time)=>ws.message({channel:"futures.candlesticks",event:"update",time,result:[{n:"1h_BTC_USDT",t:"100",o:"1",h:"2",l:"1",c:String(close),v:"3"}]});
 candle(10,100);candle(9,99);candle(11,100);candle(12,101);
 assert.deepEqual(updates.map(item=>item.close),["10","11","12"]);
 assert.deepEqual(updates.map(item=>item.pushTime),[100000,100000,101000]);
 manager.destroy();
});

test("recycles the Gate WebSocket before the V13 23-hour connection limit",()=>{
 FakeWebSocket.instances.length=0;const timers=fakeTimers(),states=[];
 const manager=createGateWebSocketSubscriptions({
  instruments:[{symbol:"BTC",gateContract:"BTC_USDT"}],
  onState:state=>states.push(state.status),
  WebSocketImpl:FakeWebSocket,setTimeoutImpl:timers.setTimeout,clearTimeoutImpl:timers.clearTimeout,
  setIntervalImpl:timers.setInterval,clearIntervalImpl:timers.clearInterval
 });
 manager.start();const ws=FakeWebSocket.instances[0];ws.open();
 const rotation=timers.scheduled.find(timer=>timer.delay===23*60*60*1000);
 assert.ok(rotation,"Gate connection must schedule a planned recycle at 23 hours");
 rotation.fn();
 assert.equal(manager.state.connected,false);
 assert.ok(states.includes("websocket-planned-reconnect"));
 manager.destroy();
});
