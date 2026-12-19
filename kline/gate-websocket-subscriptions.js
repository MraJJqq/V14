const WS_URL="wss://fx-ws.gateio.ws/v4/ws/usdt";
const CHANNEL="futures.candlesticks",TICKER_CHANNEL="futures.tickers";
const NATIVE_INTERVALS=Object.freeze([["15m","15m"],["30m","30m"],["1h","1H"],["4h","4H"],["8h","8H"]]);
export const WS_SUBSCRIBE_ACK_TIMEOUT_MS=15000;
const RECONNECT_BASE_MS=1000,RECONNECT_MAX_MS=30000,TICKER_STALE_MS=45000;
export function websocketReconnectDelay(attempt){return Math.min(RECONNECT_MAX_MS,RECONNECT_BASE_MS*2**Math.min(5,Math.max(0,Number(attempt)||0)));}
export function buildGateSubscriptionPlan(instruments=[]){
 const seen=new Set(),plan=[];
 for(const instrument of instruments){
  const rawContract=String(instrument?.gateContract||instrument?.contract||"");
  const contract=rawContract.endsWith("_USDT")?rawContract:rawContract.replace(/USDT$/,"_USDT");
  if(!contract)continue;
  for(const [interval,timeframe] of NATIVE_INTERVALS){
   const key=interval+"|"+contract;
   if(seen.has(key))continue;
   seen.add(key);plan.push(Object.freeze({contract,interval,timeframe,key}));
  }
 }
 return plan;
}
export function createGateWebSocketSubscriptions({
 instruments=[],onCandle=()=>{},onTicker=()=>{},onTickerStale=()=>{},onResync=()=>{},onState=()=>{},
 WebSocketImpl=globalThis.WebSocket,setTimeoutImpl=setTimeout,clearTimeoutImpl=clearTimeout,
 setIntervalImpl=setInterval,clearIntervalImpl=clearInterval
}={}){
 if(typeof onCandle!=="function"||typeof onTicker!=="function")throw new TypeError("WebSocket subscription requires candle and ticker callbacks");
 const plan=buildGateSubscriptionPlan(instruments),byKey=new Map(plan.map(item=>[item.interval+"|"+item.contract,item]));
 const tickerContracts=[...new Set(plan.map(item=>item.contract))],tickerContractSet=new Set(tickerContracts);
 let socket=null,started=false,destroyed=false,attempt=0,nextId=1,lastPongAt=0,connectedAt=0;
 let reconnectTimer=0,rotationTimer=0,pingTimer=0,watchdogTimer=0,ackTimer=0,sendTimer=0,tickerWatchTimer=0,tickerAckTimer=0,tickerRetryBatchTimer=0;
 let pendingAcks=new Map(),acknowledged=0,connectionGeneration=0,hasReachedReady=false,tickerAcknowledged=false,tickerSubscribeId=0;
 const lastPush=new Map(),tickerLastSeen=new Map(),tickerStaleReported=new Set(),tickerRetryAt=new Map(),tickerRetryTimers=new Map();
 function clearTimers(){
  if(reconnectTimer)clearTimeoutImpl(reconnectTimer);
  if(rotationTimer)clearTimeoutImpl(rotationTimer);
  if(ackTimer)clearTimeoutImpl(ackTimer);
  if(sendTimer)clearTimeoutImpl(sendTimer);
  if(tickerAckTimer)clearTimeoutImpl(tickerAckTimer);
  if(tickerRetryBatchTimer)clearTimeoutImpl(tickerRetryBatchTimer);
  if(pingTimer)clearIntervalImpl(pingTimer);
  if(watchdogTimer)clearIntervalImpl(watchdogTimer);
  if(tickerWatchTimer)clearIntervalImpl(tickerWatchTimer);
  for(const timer of tickerRetryTimers.values())clearTimeoutImpl(timer);
  tickerRetryTimers.clear();
  reconnectTimer=rotationTimer=ackTimer=sendTimer=tickerAckTimer=tickerRetryBatchTimer=pingTimer=watchdogTimer=tickerWatchTimer=0;
 }
 function send(message){
  if(socket?.readyState!==WebSocketImpl.OPEN)return false;
  try{socket.send(JSON.stringify(message));return true}catch(error){onState({status:"websocket-send-failed",error:String(error?.message||error)});return false}
 }
 function closeSocket(reason){
  clearTimers();pendingAcks.clear();acknowledged=0;tickerAcknowledged=false;
  const old=socket;socket=null;
  if(old){old.onopen=old.onmessage=old.onerror=old.onclose=null;try{old.close(1000,reason||"subscription-reset")}catch(_){}}
 }
 function scheduleReconnect(reason){
  if(!started||destroyed||reconnectTimer)return;
  const delay=websocketReconnectDelay(attempt++);
  onState({status:"websocket-reconnect-scheduled",reason,retryInMs:delay,attempt});
  reconnectTimer=setTimeoutImpl(()=>{reconnectTimer=0;connect()},delay);
 }
 function subscribeTickerBatch(reason="retry"){
  if(!started||destroyed||socket?.readyState!==WebSocketImpl.OPEN||!tickerContracts.length||tickerRetryBatchTimer)return;
  tickerRetryBatchTimer=setTimeoutImpl(()=>{
   tickerRetryBatchTimer=0;
   if(!started||destroyed||socket?.readyState!==WebSocketImpl.OPEN)return;
   tickerAcknowledged=false;tickerSubscribeId=nextId++;
   send({id:tickerSubscribeId,time:Math.floor(Date.now()/1000),channel:TICKER_CHANNEL,event:"subscribe",payload:tickerContracts});
   tickerAckTimer=setTimeoutImpl(()=>{
    tickerAckTimer=0;
    if(socket?.readyState===WebSocketImpl.OPEN&&!tickerAcknowledged){
     onState({status:"websocket-ticker-ack-timeout",contracts:tickerContracts.length});
     subscribeTickerBatch("ack-timeout");
    }
   },WS_SUBSCRIBE_ACK_TIMEOUT_MS);
   onState({status:"websocket-ticker-subscribe-retry",reason});
  },5000);
 }
 function resubscribeTicker(contract){
  if(!started||destroyed||socket?.readyState!==WebSocketImpl.OPEN||tickerRetryTimers.has(contract))return;
  send({id:nextId++,time:Math.floor(Date.now()/1000),channel:TICKER_CHANNEL,event:"unsubscribe",payload:[contract]});
  const timer=setTimeoutImpl(()=>{
   tickerRetryTimers.delete(contract);
   if(started&&!destroyed&&socket?.readyState===WebSocketImpl.OPEN){
    send({id:nextId++,time:Math.floor(Date.now()/1000),channel:TICKER_CHANNEL,event:"subscribe",payload:[contract]});
    onState({status:"websocket-ticker-resubscribed",contract});
   }
  },500);
  tickerRetryTimers.set(contract,timer);
 }
 function checkTickerHealth(){
  if(!started||destroyed||socket?.readyState!==WebSocketImpl.OPEN||!tickerAcknowledged)return;
  const now=Date.now();
  for(const contract of tickerContracts){
   const last=tickerLastSeen.get(contract)||connectedAt;
   if(now-last<TICKER_STALE_MS)continue;
   if(!tickerStaleReported.has(contract)){
    tickerStaleReported.add(contract);
    onState({status:"websocket-ticker-stale",contract,ageMs:now-last});
    try{onTickerStale(contract)}catch(error){onState({status:"websocket-ticker-stale-callback-failed",contract,error:String(error?.message||error)})}
   }
   const retryAt=tickerRetryAt.get(contract)||0;
   if(now>=retryAt){resubscribeTicker(contract);tickerRetryAt.set(contract,now+60000)}
  }
 }
 function connect(){
  if(!started||destroyed||socket)return;
  if(typeof WebSocketImpl!=="function"){onState({status:"websocket-unavailable"});return}
  let ws;try{ws=new WebSocketImpl(WS_URL)}catch(_){scheduleReconnect("socket-construction-failed");return}
  socket=ws;connectedAt=0;const generation=++connectionGeneration;
  onState({status:"websocket-connecting",subscriptions:plan.length,tickerSubscriptions:tickerContracts.length});
  ws.onopen=()=>{
   if(socket!==ws||!started)return;
   connectedAt=Date.now();lastPongAt=connectedAt;pendingAcks.clear();acknowledged=0;tickerAcknowledged=false;
   tickerLastSeen.clear();tickerStaleReported.clear();tickerRetryAt.clear();
   rotationTimer=setTimeoutImpl(()=>{rotationTimer=0;if(socket===ws&&started){onState({status:"websocket-planned-reconnect"});try{ws.close()}catch(_){}}},23*60*60*1000);
   for(const contract of tickerContracts)tickerLastSeen.set(contract,connectedAt);
   tickerSubscribeId=nextId++;
   send({id:tickerSubscribeId,time:Math.floor(Date.now()/1000),channel:TICKER_CHANNEL,event:"subscribe",payload:tickerContracts});
   tickerAckTimer=setTimeoutImpl(()=>{
    tickerAckTimer=0;
    if(socket===ws&&!tickerAcknowledged){onState({status:"websocket-ticker-ack-timeout",contracts:tickerContracts.length});subscribeTickerBatch("initial-ack-timeout")}
   },WS_SUBSCRIBE_ACK_TIMEOUT_MS);
   let index=0;
   const sendNext=()=>{
    if(socket!==ws||generation!==connectionGeneration||ws.readyState!==WebSocketImpl.OPEN||!started)return;
    if(index>=plan.length){
     ackTimer=setTimeoutImpl(()=>{
      if(socket===ws&&pendingAcks.size){onState({status:"websocket-subscribe-ack-timeout",pending:pendingAcks.size,total:plan.length});try{ws.close()}catch(_){}}
     },WS_SUBSCRIBE_ACK_TIMEOUT_MS);
     return;
    }
    const sub=plan[index++],id=nextId++;pendingAcks.set(id,sub);
    if(!send({id,time:Math.floor(Date.now()/1000),channel:CHANNEL,event:"subscribe",payload:[sub.interval,sub.contract]})){try{ws.close()}catch(_){}return}
    sendTimer=setTimeoutImpl(sendNext,25);
   };
   pingTimer=setIntervalImpl(()=>{if(socket===ws&&ws.readyState===WebSocketImpl.OPEN)send({time:Math.floor(Date.now()/1000),channel:"futures.ping"})},20000);
   watchdogTimer=setIntervalImpl(()=>{if(socket===ws&&ws.readyState===WebSocketImpl.OPEN&&Date.now()-lastPongAt>65000){onState({status:"websocket-heartbeat-timeout"});try{ws.close()}catch(_){} }},20000);
   tickerWatchTimer=setIntervalImpl(checkTickerHealth,15000);
   sendNext();
  };
  ws.onmessage=event=>{
   if(socket!==ws||!started)return;
   let message;try{message=JSON.parse(event.data)}catch(_){return}
   if(message.channel==="futures.pong"||message.event==="pong"){lastPongAt=Date.now();return}
   if(message.event==="subscribe"&&message.channel===TICKER_CHANNEL){
    if(message.error||message.result?.status==="error"){
     tickerAcknowledged=false;onState({status:"websocket-ticker-subscribe-failed",error:message.error||message.result||message});
     subscribeTickerBatch("subscribe-error");return;
    }
    if(Number(message.id)===tickerSubscribeId){
     tickerAcknowledged=true;if(tickerAckTimer){clearTimeoutImpl(tickerAckTimer);tickerAckTimer=0}if(tickerRetryBatchTimer){clearTimeoutImpl(tickerRetryBatchTimer);tickerRetryBatchTimer=0}
     onState({status:"websocket-ticker-subscription-ready",contracts:tickerContracts.length});
    }
    return;
   }
   if(message.event==="subscribe"&&message.channel===CHANNEL){
    const id=Number(message.id),sub=pendingAcks.get(id);
    if(message.error||message.result?.status==="error"){
     onState({status:"websocket-subscribe-failed",channel:message.channel,contract:sub?.contract||"",timeframe:sub?.timeframe||"",error:message.error||message.result||message});
     try{ws.close()}catch(_){}return;
    }
    if(sub){pendingAcks.delete(id);acknowledged++}
    if(acknowledged===plan.length&&pendingAcks.size===0){
     if(ackTimer){clearTimeoutImpl(ackTimer);ackTimer=0}
     onState({status:"websocket-subscriptions-ready",subscriptions:plan.length,tickerSubscriptions:tickerContracts.length,tickerAcknowledged});
     const reconnected=hasReachedReady;hasReachedReady=true;
     if(reconnected){try{onResync({reconnected:true,subscriptions:plan.length,tickerSubscriptions:tickerContracts.length})}catch(error){onState({status:"websocket-resync-callback-failed",error:String(error?.message||error)})}}
    }
    return;
   }
   if(message.event==="error"&&message.channel===TICKER_CHANNEL){
    tickerAcknowledged=false;onState({status:"websocket-ticker-server-error",error:message.error||message.result||message});
    subscribeTickerBatch("server-error");return;
   }
   if(message.event==="error"){onState({status:"websocket-server-error",error:message.error||message.result||message});try{ws.close()}catch(_){}return}
   if(message.channel===TICKER_CHANNEL&&message.event==="update"&&Array.isArray(message.result)){
    if(!tickerAcknowledged){
     tickerAcknowledged=true;
     if(tickerAckTimer){clearTimeoutImpl(tickerAckTimer);tickerAckTimer=0}
     if(tickerRetryBatchTimer){clearTimeoutImpl(tickerRetryBatchTimer);tickerRetryBatchTimer=0}
     onState({status:"websocket-ticker-subscription-ready",contracts:tickerContracts.length,confirmedByUpdate:true});
    }
    for(const row of message.result){
     const contract=String(row?.contract||"");if(!tickerContractSet.has(contract))continue;
     const pushTime=Number(row.t)||Number(message.time_ms)||Number(message.time)*1000||Date.now(),key=contract+"|ticker",previous=lastPush.get(key)||0;
     if(pushTime<previous)continue;
     lastPush.set(key,pushTime);tickerLastSeen.set(contract,Date.now());tickerStaleReported.delete(contract);tickerRetryAt.delete(contract);
     try{onTicker(contract,row,{pushTime});onState({status:"websocket-ticker-update",contract})}catch(error){onState({status:"websocket-ticker-callback-failed",contract,error:String(error?.message||error)})}
    }
    return;
   }
   if(message.channel!==CHANNEL||message.event!=="update"||!Array.isArray(message.result))return;
   const pushTime=Number(message.time_ms)||Number(message.time)*1000||Date.now();
   for(const row of message.result){
    const identity=String(row?.n||""),separator=identity.indexOf("_");
    if(separator<=0)continue;
    const sub=byKey.get(identity.slice(0,separator)+"|"+identity.slice(separator+1));
    if(!sub)continue;
    const series=sub.contract+"|"+sub.timeframe,previous=lastPush.get(series)||0;
    // Match V13: ignore older exchange pushes while allowing equal-time updates.
    if(pushTime<previous)continue;
    lastPush.set(series,pushTime);
    onCandle(sub.contract,sub.timeframe,[row],{pushTime});
   }
  };
  ws.onerror=()=>{try{ws.close()}catch(_){}};
  ws.onclose=()=>{
   if(socket!==ws)return;
   socket=null;clearTimers();pendingAcks.clear();acknowledged=0;tickerAcknowledged=false;
   if(connectedAt>0&&Date.now()-connectedAt>=60000)attempt=0;
   onState({status:"websocket-disconnected"});scheduleReconnect("socket-close");
  };
 }
 function start(){if(destroyed||started)return false;started=true;connect();return true}
 function suspend(){if(destroyed)return;started=false;closeSocket("page-hidden")}
 function resume(){if(destroyed)return false;if(started&&socket)return true;started=true;connect();return true}
 function destroy(){if(destroyed)return;started=false;destroyed=true;closeSocket("destroyed")}
 return Object.freeze({start,suspend,resume,destroy,get state(){return Object.freeze({started,destroyed,connected:!!socket&&socket.readyState===WebSocketImpl.OPEN,subscriptions:plan.length,tickerSubscriptions:tickerContracts.length,expectedSubscriptions:plan.length,acknowledged,pendingAcks:pendingAcks.size,tickerAcknowledged,reconnectAttempt:attempt})}});
}
