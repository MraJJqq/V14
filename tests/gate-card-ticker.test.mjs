import test from "node:test";
import assert from "node:assert/strict";
import {createGateCardTickerSubscriptions,gateTickerReconnectDelay,normalizeGateCardTicker} from "../cards/gate-card-ticker.js";
class FakeWebSocket{
 static OPEN=1;static instances=[];
 constructor(url){this.url=url;this.readyState=0;this.sent=[];FakeWebSocket.instances.push(this)}
 send(value){this.sent.push(JSON.parse(value))}
 open(){this.readyState=FakeWebSocket.OPEN;this.onopen?.()}
 message(value){this.onmessage?.({data:JSON.stringify(value)})}
 close(code=1000,reason=""){this.readyState=3;this.onclose?.({code,reason})}
}
function makeTimers(){let next=1;const timeouts=new Map(),intervals=new Map();return{timeouts,intervals,setTimeout(fn){const id=next++;timeouts.set(id,fn);return id},clearTimeout(id){timeouts.delete(id)},setInterval(fn){const id=next++;intervals.set(id,fn);return id},clearInterval(id){intervals.delete(id)}}}
const instruments=Array.from({length:11},(_,index)=>({symbol:"S"+index,gateContract:"S"+index+"_USDT"}));
test("normalizes Gate last price and daily open price",()=>{
 assert.deepEqual(normalizeGateCardTicker({contract:"BTC_USDT",last:"110",change_price:"10"}),{contract:"BTC_USDT",last:110,open:100});
 assert.deepEqual(normalizeGateCardTicker({contract:"BTC_USDT",last:"110",change_percentage:"10"}),{contract:"BTC_USDT",last:110,open:100});
 assert.equal(normalizeGateCardTicker({contract:"BTC_USDT",last:"0",change_price:"1"}),null);
});
test("subscribes all 11 card tickers and forwards live updates",()=>{
 FakeWebSocket.instances.length=0;const clock=makeTimers(),updates=[],states=[];
 const manager=createGateCardTickerSubscriptions({instruments,onTicker:(contract,row)=>updates.push([contract,row.last]),onState:s=>states.push(s),WebSocketImpl:FakeWebSocket,setTimeoutImpl:clock.setTimeout,clearTimeoutImpl:clock.clearTimeout,setIntervalImpl:clock.setInterval,clearIntervalImpl:clock.clearInterval});
 manager.start();const ws=FakeWebSocket.instances[0];assert.equal(ws.url,"wss://fx-ws.gateio.ws/v4/ws/usdt");ws.open();
 const subscribe=ws.sent.find(message=>message.channel==="futures.tickers");assert.equal(subscribe.event,"subscribe");assert.equal(subscribe.payload.length,11);
 ws.message({id:subscribe.id,channel:"futures.tickers",event:"subscribe",error:null,result:{status:"success"}});
 assert.equal(manager.state.acknowledged,true);
 ws.message({channel:"futures.tickers",event:"update",result:[{contract:"S0_USDT",last:"123",change_price:"3"}]});
 assert.deepEqual(updates,[["S0_USDT","123"]]);
 assert.ok(states.some(state=>state.status==="card-ticker-subscription-ready"));
 assert.ok(states.some(state=>state.status==="card-ticker-update"&&state.contract==="S0_USDT"));
 manager.destroy();assert.equal(manager.state.destroyed,true);
});
test("suspends and resumes without leaving a duplicate socket",()=>{
 FakeWebSocket.instances.length=0;const clock=makeTimers();
 const manager=createGateCardTickerSubscriptions({instruments,WebSocketImpl:FakeWebSocket,setTimeoutImpl:clock.setTimeout,clearTimeoutImpl:clock.clearTimeout,setIntervalImpl:clock.setInterval,clearIntervalImpl:clock.clearInterval});
 manager.start();const first=FakeWebSocket.instances[0];first.open();manager.suspend();assert.equal(first.readyState,3);
 manager.resume();assert.equal(FakeWebSocket.instances.length,2);manager.destroy();
});
test("uses capped exponential reconnect delays",()=>{
 assert.deepEqual([0,1,2,3,4,5,6].map(gateTickerReconnectDelay),[1000,2000,4000,8000,16000,30000,30000]);
});
