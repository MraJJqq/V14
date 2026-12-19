const WS_URL="wss://fx-ws.gateio.ws/v4/ws/usdt";
const CHANNEL="futures.tickers";
const ACK_TIMEOUT_MS=12000,STALE_AFTER_MS=45000,STALE_CHECK_MS=15000;
const RECONNECT_BASE_MS=1000,RECONNECT_MAX_MS=30000;

export function normalizeGateCardTicker(row){
 const contract=String(row?.contract||""),last=Number(row?.last);
 if(!contract||!Number.isFinite(last)||last<=0)return null;
 const change=row?.change_price==null?NaN:Number(row.change_price);
 let open=Number.isFinite(change)?last-change:NaN;
 if(!(open>0)){
  const percentage=row?.change_percentage==null?NaN:Number(row.change_percentage);
  if(Number.isFinite(percentage)&&percentage>-100)open=last/(1+percentage/100);
 }
 return open>0&&Number.isFinite(open)?Object.freeze({contract,last,open}):null;
}
export function gateTickerReconnectDelay(attempt){
 return Math.min(RECONNECT_MAX_MS,RECONNECT_BASE_MS*2**Math.min(5,Math.max(0,Number(attempt)||0)));
}
export function createGateCardTickerSubscriptions({
 instruments=[],onTicker=()=>{},onStale=()=>{},onResync=()=>{},onState=()=>{},
 WebSocketImpl=globalThis.WebSocket,setTimeoutImpl=setTimeout,clearTimeoutImpl=clearTimeout,
 setIntervalImpl=setInterval,clearIntervalImpl=clearInterval,now=()=>Date.now()
}={}){
 if(!Array.isArray(instruments)||typeof onTicker!=="function")throw new TypeError("Gate card ticker requires an instrument list and onTicker");
 const contracts=[...new Set(instruments.map(item=>String(item?.gateContract||item?.contract||"").replace(/USDT$/,"_USDT")).filter(Boolean))];
 let socket=null,started=false,destroyed=false,attempt=0,generation=0,nextId=1,subscribeId=0,acknowledged=false,lastPongAt=0,connectedAt=0;
 let reconnectTimer=0,ackTimer=0,pingTimer=0,watchdogTimer=0,staleTimer=0;
 const lastUpdate=new Map(),staleReported=new Set(),retryTimers=new Map();
 const emit=(status,extra={})=>{try{onState({status,...extra})}catch(error){console.warn("[VEGAS V14 card ticker]",error)}};
 function clearTimers(){
  if(reconnectTimer)clearTimeoutImpl(reconnectTimer);
  if(ackTimer)clearTimeoutImpl(ackTimer);
  if(pingTimer)clearIntervalImpl(pingTimer);
  if(watchdogTimer)clearIntervalImpl(watchdogTimer);
  if(staleTimer)clearIntervalImpl(staleTimer);
  reconnectTimer=ackTimer=pingTimer=watchdogTimer=staleTimer=0;
  for(const timer of retryTimers.values())clearTimeoutImpl(timer);
  retryTimers.clear();
 }
 function send(message){
  if(socket?.readyState!==WebSocketImpl.OPEN)return false;
  try{socket.send(JSON.stringify(message));return true}catch(error){emit("card-ticker-send-failed",{error:String(error?.message||error)});return false}
 }
 function closeSocket(reason){
  clearTimers();acknowledged=false;
  const old=socket;socket=null;
  if(old){old.onopen=old.onmessage=old.onerror=old.onclose=null;try{old.close(1000,reason||"ticker-reset")}catch(_){}}
 }
 function scheduleReconnect(reason){
  if(!started||destroyed||reconnectTimer)return;
  const wait=gateTickerReconnectDelay(attempt++);
  emit("card-ticker-reconnect-scheduled",{reason,wait,attempt});
  reconnectTimer=setTimeoutImpl(()=>{reconnectTimer=0;connect()},wait);
 }
 function resubscribeContract(contract){
  if(!started||destroyed||socket?.readyState!==WebSocketImpl.OPEN||retryTimers.has(contract))return;
  const time=Math.floor(now()/1000);
  send({id:nextId++,time,channel:CHANNEL,event:"unsubscribe",payload:[contract]});
  const id=setTimeoutImpl(()=>{
   retryTimers.delete(contract);
   if(started&&!destroyed&&socket?.readyState===WebSocketImpl.OPEN){
    send({id:nextId++,time:Math.floor(now()/1000),channel:CHANNEL,event:"subscribe",payload:[contract]});
    emit("card-ticker-resubscribed",{contract});
   }
  },500);
  retryTimers.set(contract,id);
 }
 function checkStale(){
  if(!started||destroyed||socket?.readyState!==WebSocketImpl.OPEN||!acknowledged)return;
  const current=now();
  for(const contract of contracts){
   const last=lastUpdate.get(contract)||connectedAt;
   if(current-last<STALE_AFTER_MS||staleReported.has(contract))continue;
   staleReported.add(contract);
   emit("card-ticker-stale",{contract,ageMs:current-last});
   try{onStale(contract)}catch(error){emit("card-ticker-stale-callback-failed",{contract,error:String(error?.message||error)})}
   resubscribeContract(contract);
  }
 }
 function connect(){
  if(!started||destroyed||socket)return;
  if(typeof WebSocketImpl!=="function"){emit("card-ticker-websocket-unavailable");return}
  let ws;try{ws=new WebSocketImpl(WS_URL)}catch(error){emit("card-ticker-socket-construction-failed",{error:String(error?.message||error)});scheduleReconnect("constructor");return}
  socket=ws;const id=++generation;acknowledged=false;connectedAt=0;
  emit("card-ticker-connecting",{contracts:contracts.length});
  ws.onopen=()=>{
   if(socket!==ws||id!==generation||!started)return;
   connectedAt=now();lastPongAt=connectedAt;
   for(const contract of contracts)lastUpdate.set(contract,connectedAt);
   subscribeId=nextId++;
   send({id:subscribeId,time:Math.floor(now()/1000),channel:CHANNEL,event:"subscribe",payload:contracts});
   ackTimer=setTimeoutImpl(()=>{
    ackTimer=0;
    if(socket===ws&&!acknowledged){emit("card-ticker-ack-timeout",{contracts:contracts.length});try{ws.close()}catch(_){}}
   },ACK_TIMEOUT_MS);
   pingTimer=setIntervalImpl(()=>{if(socket===ws&&ws.readyState===WebSocketImpl.OPEN)send({time:Math.floor(now()/1000),channel:"futures.ping"})},20000);
   watchdogTimer=setIntervalImpl(()=>{if(socket===ws&&ws.readyState===WebSocketImpl.OPEN&&now()-lastPongAt>65000){emit("card-ticker-heartbeat-timeout");try{ws.close()}catch(_){}}},20000);
   staleTimer=setIntervalImpl(checkStale,STALE_CHECK_MS);
  };
  ws.onmessage=event=>{
   if(socket!==ws||id!==generation||!started)return;
   let message;try{message=JSON.parse(event.data)}catch(_){return}
   if(message.channel==="futures.pong"||message.event==="pong"){lastPongAt=now();return}
   if(message.channel===CHANNEL&&message.event==="subscribe"){
    if(message.error||message.result?.status==="error"){emit("card-ticker-subscribe-failed",{error:message.error||message.result||message});try{ws.close()}catch(_){}return}
    if(Number(message.id)===subscribeId){
     acknowledged=true;if(ackTimer)clearTimeoutImpl(ackTimer);ackTimer=0;
     emit("card-ticker-subscription-ready",{contracts:contracts.length});
     if(attempt>0){try{onResync({reconnected:true,contracts:contracts.length})}catch(error){emit("card-ticker-resync-failed",{error:String(error?.message||error)})}}
    }
    return;
   }
   if(message.event==="error"){emit("card-ticker-server-error",{error:message.error||message.result||message});try{ws.close()}catch(_){}return}
   if(message.channel!==CHANNEL||message.event!=="update"||!Array.isArray(message.result))return;
   for(const row of message.result){
    const quote=normalizeGateCardTicker(row);
    if(!quote||!contracts.includes(quote.contract))continue;
    lastUpdate.set(quote.contract,now());staleReported.delete(quote.contract);
    try{onTicker(quote.contract,row)}catch(error){emit("card-ticker-update-callback-failed",{contract:quote.contract,error:String(error?.message||error)})}
    emit("card-ticker-update",{contract:quote.contract});
   }
  };
  ws.onerror=()=>{try{ws.close()}catch(_){}};
  ws.onclose=()=>{
   if(socket!==ws)return;
   socket=null;clearTimers();acknowledged=false;
   if(connectedAt&&now()-connectedAt>=60000)attempt=0;
   emit("card-ticker-disconnected");scheduleReconnect("socket-close");
  };
 }
 function start(){if(destroyed||started)return false;started=true;connect();return true}
 function suspend(){if(destroyed||!started)return;started=false;closeSocket("page-hidden");emit("card-ticker-suspended")}
 function resume(){if(destroyed)return false;if(started&&socket)return true;started=true;connect();emit("card-ticker-resumed");return true}
 function destroy(){if(destroyed)return;started=false;destroyed=true;closeSocket("destroyed");emit("card-ticker-destroyed")}
 return Object.freeze({start,suspend,resume,destroy,get state(){return Object.freeze({started,destroyed,connected:!!socket&&socket.readyState===WebSocketImpl.OPEN,acknowledged,contracts:contracts.length,updatedContracts:lastUpdate.size,staleContracts:staleReported.size,reconnectAttempt:attempt})}});
}
