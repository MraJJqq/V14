import { createLifecycleScope } from "./shared/lifecycle.js";
import { INSTRUMENTS, GATE_CONTRACTS, createSessionQueue } from "./shared/universe-v14.js";
import { mountV14DrawingTools } from "./drawing-tools/v14-drawing-tools.js";
import { createPageLifecycle } from "./shared/page-lifecycle-v14.js";
import { createV14KlineView } from "../kline/v14-kline-view.js";
import { createGateKlineController } from "../kline/gate-kline-controller.js";
import { createGateWebSocketSubscriptions } from "../kline/gate-websocket-subscriptions.js";
import { createGateTradFiRestAdapter } from "../kline/gate-tradfi-rest-adapter.js";
import { normalizeGateCardTicker } from "../cards/gate-card-ticker.js";
import { createKlineRotationPause } from "./kline-rotation-pause.js";
import { createV14BackfillSystem } from "../kline/v14-backfill-system.js";
import { createV14MaintenanceCoordinator } from "../kline/v14-maintenance-coordinator.js";

const lifecycle=createLifecycleScope();
const app=document.getElementById("app"),rollingFrame=document.getElementById("rolling-cards-frame"),logoFrame=document.getElementById("logo-frame"),timeframeFrame=document.getElementById("timeframe-frame"),klineHost=document.getElementById("kline-host");
const STORAGE="vegas-v14-selected-timeframe",RANDOM_START="vegas-v14-last-random-start",TIMEFRAMES=["15m","30m","1H","2H","4H","8H","D"];
let timeframe="4H",destroyed=false,logoIndex=0,rotationTimer=null,transitionTimer=null,interactionResumeTimer=null,userRotationPaused=true,transitionActive=false,activeTarget=null,queuedTarget=null,transitionRun=0,pageLifecycle=null,subscriptionManager=null,forexAdapter=null,controller=null,backfill=null,maintenance=null,activeUniverse=INSTRUMENTS,universeReady=false,controllerReady=false,pendingRealtime=[];
const interactionLocks=new Set();
let sessionQueue=[...createSessionQueue()],previous="";
try{const saved=localStorage.getItem(STORAGE);if(TIMEFRAMES.includes(saved))timeframe=saved;previous=localStorage.getItem(RANDOM_START)||"";const first=sessionQueue.findIndex(item=>item.symbol!==previous);if(first>0)sessionQueue=[...sessionQueue.slice(first),...sessionQueue.slice(0,first)];else if(first<0&&sessionQueue.length>1)sessionQueue.push(sessionQueue.shift());localStorage.setItem(RANDOM_START,sessionQueue[0]?.symbol||"");}catch{}
const hidden=()=>pageLifecycle?pageLifecycle.isSuspended():document.hidden;
function sendLogoSymbol(index=logoIndex){const item=sessionQueue[index];if(item)logoFrame?.contentWindow?.postMessage({type:"VEGAS_LOGO_SET_SYMBOL",symbol:item.symbol},location.origin);}
function sendLogoTimeframe(value=timeframe){logoFrame?.contentWindow?.postMessage({type:"VEGAS_LOGO_SET_TIMEFRAME",timeframe:value},location.origin);}
function sendLogoState(index=logoIndex,value=timeframe){sendLogoSymbol(index);sendLogoTimeframe(value);}
function supportedTimeframes(symbol=sessionQueue[desiredTarget().symbolIndex]?.symbol){
 const item=INSTRUMENTS.find(value=>value.symbol===symbol);
 return item?.timeframes||TIMEFRAMES;
}
function sendTimeframeState(value=timeframe){timeframeFrame?.contentWindow?.postMessage({type:"VEGAS_TIMEFRAME_SET",timeframe:value,options:supportedTimeframes()},location.origin);}
function setInteractionLock(source,active){
 if(destroyed)return;
 if(active){interactionLocks.add(source);if(interactionResumeTimer!==null){clearTimeout(interactionResumeTimer);interactionResumeTimer=null;}if(rotationTimer!==null){clearTimeout(rotationTimer);rotationTimer=null;}return;}
 interactionLocks.delete(source);
 if(interactionLocks.size||interactionResumeTimer!==null||transitionActive)return;
 interactionResumeTimer=setTimeout(()=>{interactionResumeTimer=null;if(!destroyed&&!hidden()&&!interactionLocks.size&&!userRotationPaused)scheduleSymbolRotation();},0);
}
const view=createV14KlineView({host:klineHost,onInteractionChange:setInteractionLock,onHistoryEdge:()=>{if(controllerReady&&controller)return controller.loadOlderHistory();}});
const drawingTools=mountV14DrawingTools({app,onModeChange:active=>setInteractionLock("drawing-tools",active)});
let drawingRefresh1=null,drawingRefresh2=null;
function refreshDrawingLayout(){if(destroyed||drawingRefresh1!==null||drawingRefresh2!==null)return;drawingRefresh1=lifecycle.animationFrame(()=>{drawingRefresh1=null;drawingRefresh2=lifecycle.animationFrame(()=>{drawingRefresh2=null;if(!destroyed)drawingTools.refreshLayout();});});}
lifecycle.listen(window,"resize",refreshDrawingLayout,{passive:true});
lifecycle.listen(window,"orientationchange",refreshDrawingLayout,{passive:true});
if(window.screen?.orientation)lifecycle.listen(window.screen.orientation,"change",refreshDrawingLayout,{passive:true});
if(window.visualViewport)lifecycle.listen(window.visualViewport,"resize",refreshDrawingLayout,{passive:true});
function setUserRotationPaused(paused){if(userRotationPaused===paused)return;userRotationPaused=paused;if(paused){if(rotationTimer!==null){clearTimeout(rotationTimer);rotationTimer=null;}if(interactionResumeTimer!==null){clearTimeout(interactionResumeTimer);interactionResumeTimer=null;}return;}if(!destroyed&&!hidden()&&!interactionLocks.size&&!transitionActive)scheduleSymbolRotation();}
const rotationPause=createKlineRotationPause({target:klineHost,onToggle:()=>setUserRotationPaused(!userRotationPaused)});
lifecycle.listen(document,"keydown",event=>{if(event.code!=="Space"||event.repeat)return;const t=event.target;if(t&&(t.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))return;event.preventDefault();setUserRotationPaused(!userRotationPaused);},{capture:true,passive:false});
const GATE_INSTRUMENTS=INSTRUMENTS.map(item=>Object.freeze({...item,gateContract:GATE_CONTRACTS[item.symbol]}));
const controllerState=()=>controller?.state||{symbol:"",contract:"",timeframe};
controller=createGateKlineController({view,instruments:GATE_INSTRUMENTS,dataSources:{"gate-tradfi":{fetchCandles:(symbol,tf,options)=>forexAdapter.fetchCandles(symbol,tf,options)}},isHidden:hidden,onState:state=>{
 if(state.status==="latest-resync-repair-needed"&&backfill)void backfill.requestRepair(state.symbol,state.timeframe).catch(error=>console.warn("[V14 backfill repair request]",error));
  if(["repair-failed","selection-failed","realtime-gap-repair-failed","realtime-cache-write-failed"].includes(state.status))console.warn("[V14 Gate]",state);
}});
function selectSymbol(symbol){
 const item=activeUniverse.find(x=>x.symbol===symbol),contract=GATE_CONTRACTS[symbol];
 if(!item||!contract)return Promise.resolve(false);
 drawingTools.setSymbol(symbol);return controller.select(symbol,contract,timeframe);
}
const cardWsTickerAt=new Map();
function publishForexCardQuote(row){
 const contract=GATE_CONTRACTS[row.symbol],item=INSTRUMENTS.find(value=>value.symbol===row.symbol);
 const quote=normalizeGateCardTicker({contract,last:row.last,change_price:row.last-row.open});
 if(!item||!quote||typeof window.updateQuotes!=="function")return false;
 window.updateQuotes([[item.index,quote.last,quote.open]]);return true;
}
function publishCardQuote(contract,row,source="ws"){
 const quote=normalizeGateCardTicker({...row,contract}),item=INSTRUMENTS.find(value=>GATE_CONTRACTS[value.symbol]===contract);
 if(!item||!quote)return false;
 if(source==="ws")cardWsTickerAt.set(contract,Date.now());
 else if(Date.now()-(cardWsTickerAt.get(contract)||0)<15000)return false;
 if(typeof window.updateQuotes!=="function"){console.error("[V14] window.updateQuotes is unavailable");return false;}
 window.updateQuotes([[item.index,quote.last,quote.open]]);return true;
}
const cardQuoteRequests=new Set();
async function refreshCardQuote(item){
 if(!item||hidden()||cardQuoteRequests.has(item.symbol))return;
 cardQuoteRequests.add(item.symbol);
 try{
  const response=await fetch("https://api.gateio.ws/api/v4/futures/usdt/tickers",{cache:"no-store",headers:{Accept:"application/json"}});
  if(!response.ok)throw new Error("Gate ticker HTTP "+response.status);
  const rows=await response.json();if(!Array.isArray(rows))throw new Error("Gate ticker payload invalid");
  const contract=GATE_CONTRACTS[item.symbol],row=rows.find(value=>String(value.contract||"")===contract);
  if(!publishCardQuote(contract,row,"rest"))throw new Error("Gate ticker payload invalid");
 }catch(error){console.warn("[V14 Gate card REST fallback]",item.symbol,String(error))}
 finally{cardQuoteRequests.delete(item.symbol)}
}
async function refreshAllCardQuotes(){
 if(hidden())return;
 try{
  const response=await fetch("https://api.gateio.ws/api/v4/futures/usdt/tickers",{cache:"no-store",headers:{Accept:"application/json"}});
  if(!response.ok)throw new Error("Gate tickers HTTP "+response.status);
  const rows=await response.json();if(!Array.isArray(rows))throw new Error("Gate tickers payload invalid");
  const byContract=new Map(rows.map(row=>[String(row.contract||""),row]));
  for(const item of INSTRUMENTS.filter(value=>value.marketDataSource!=="gate-tradfi"))publishCardQuote(GATE_CONTRACTS[item.symbol],byContract.get(GATE_CONTRACTS[item.symbol]),"rest");
 }catch(error){console.warn("[V14 Gate card initial REST]",String(error))}
}
function startMarketSubscriptions(){
 if(subscriptionManager)return;
 subscriptionManager=createGateWebSocketSubscriptions({
  instruments:GATE_INSTRUMENTS.filter(item=>item.marketDataSource!=="gate-tradfi"),
  onCandle:(contract,tf,rows,meta)=>{
   if(!controllerReady){if(pendingRealtime.length>=500)pendingRealtime.shift();pendingRealtime.push([contract,tf,rows,meta]);return}
   void controller.ingestRealtime(contract,tf,rows,meta).catch(error=>console.warn("[V14 Gate realtime write]",error));
  },
  onTicker:(contract,row)=>publishCardQuote(contract,row),
  onTickerStale:contract=>{const item=INSTRUMENTS.find(value=>GATE_CONTRACTS[value.symbol]===contract);if(item)void refreshCardQuote(item);},
  onResync:()=>{if(controllerReady)void controller.resyncLatest().catch(error=>console.warn("[V14 Gate resync]",error));},
  isHidden:hidden,
  onState:state=>{
   if(["websocket-subscribe-failed","websocket-subscribe-ack-timeout","websocket-heartbeat-timeout","websocket-reconnect-scheduled","websocket-ticker-stale"].includes(state.status))console.warn("[V14 Gate WS]",state);
  }
 });
 if(!hidden())subscriptionManager.start();
 forexAdapter=createGateTradFiRestAdapter({
  pollIntervalMs:60000,
  onTicker:publishForexCardQuote,
  onCandles:({symbol,timeframe,candles})=>{
   const contract=GATE_CONTRACTS[symbol];
   if(!controllerReady){if(pendingRealtime.length>=500)pendingRealtime.shift();pendingRealtime.push([contract,timeframe,candles,{source:"rest-poll",pushTime:Date.now()}]);return;}
   void controller.ingestRealtime(contract,timeframe,candles,{source:"rest-poll",pushTime:Date.now()}).catch(error=>console.warn("[V14 TradFi REST candle]",symbol,timeframe,String(error)));
  },
  onError:state=>console.warn("[V14 Gate TradFi REST]",state.symbol||"",state.timeframe||state.kind||"",String(state.error||""))
 });
 if(!hidden())forexAdapter.start();
 void refreshAllCardQuotes();
}
function clearRotationTimers(){if(rotationTimer!==null){clearTimeout(rotationTimer);rotationTimer=null;}if(transitionTimer!==null){clearTimeout(transitionTimer);transitionTimer=null;}}
function desiredTarget(){return queuedTarget||activeTarget||{symbolIndex:logoIndex,timeframe};}
async function beginTransition(target){
 if(destroyed||hidden())return;
 const next={symbolIndex:target.symbolIndex,timeframe:target.timeframe};
 const nextItem=sessionQueue[next.symbolIndex];
 if(nextItem?.timeframes&&!nextItem.timeframes.includes(next.timeframe))next.timeframe="1H";
 if(next.symbolIndex===logoIndex&&next.timeframe===timeframe){scheduleSymbolRotation();return;}
 transitionActive=true;activeTarget=next;const previousState={symbolIndex:logoIndex,timeframe},run=++transitionRun;
 if(rotationTimer!==null){clearTimeout(rotationTimer);rotationTimer=null;}
 const symbolChanged=next.symbolIndex!==logoIndex,timeframeChanged=next.timeframe!==timeframe;
 if(!symbolChanged&&timeframeChanged){
  // V14 timeframe changes are immediate: no fade class and no animation delay.
  timeframe=next.timeframe;try{localStorage.setItem(STORAGE,timeframe)}catch{}if(!queuedTarget||queuedTarget.timeframe===timeframe)sendTimeframeState(timeframe);sendLogoTimeframe(timeframe);
  const item=sessionQueue[logoIndex],previousItem=sessionQueue[previousState.symbolIndex];
  let applied=false;
  try{applied=await controller.select(item.symbol,GATE_CONTRACTS[item.symbol],timeframe);}
  catch(error){console.warn("[V14] timeframe selection failed",error);}
  if(destroyed||hidden()||run!==transitionRun)return;
  const selected=controllerState();
  const committed=applied===true&&selected.symbol===item.symbol&&selected.contract===GATE_CONTRACTS[item.symbol]&&selected.timeframe===timeframe;
  if(!committed){
   console.warn("[V14] timeframe selection not committed; restoring previous timeframe",{
    expected:{symbol:item.symbol,contract:GATE_CONTRACTS[item.symbol],timeframe},
    actual:{symbol:selected.symbol,contract:selected.contract,timeframe:selected.timeframe},
    selectionApplied:applied
   });
   timeframe=previousState.timeframe;try{localStorage.setItem(STORAGE,timeframe)}catch{}
   sendTimeframeState(timeframe);sendLogoTimeframe(timeframe);
   if(previousItem){
    try{
     const restored=await controller.select(previousItem.symbol,GATE_CONTRACTS[previousItem.symbol],timeframe),state=controllerState();
     if(restored!==true||state.symbol!==previousItem.symbol||state.contract!==GATE_CONTRACTS[previousItem.symbol]||state.timeframe!==timeframe){
      console.warn("[V14] previous timeframe restore not committed",{restored,actual:state});
     }
    }catch(error){console.warn("[V14] previous timeframe restore failed",error);}
   }
  }
  if(destroyed||hidden()||run!==transitionRun)return;
  transitionActive=false;activeTarget=null;const queued=queuedTarget;queuedTarget=null;
  if(queued&&(queued.symbolIndex!==logoIndex||queued.timeframe!==timeframe))beginTransition(queued);
  else if(!interactionLocks.size&&!userRotationPaused)scheduleSymbolRotation();
  return;
 }
 app.classList.add("is-symbol-transitioning");
 if(symbolChanged){sendLogoSymbol(next.symbolIndex);sendTimeframeState(timeframe);}
 transitionTimer=setTimeout(async()=>{
  transitionTimer=null;if(destroyed||hidden()||run!==transitionRun)return;
  logoIndex=next.symbolIndex;
  if(timeframeChanged){timeframe=next.timeframe;try{localStorage.setItem(STORAGE,timeframe)}catch{}if(!queuedTarget||queuedTarget.timeframe===timeframe)sendTimeframeState(timeframe);sendLogoTimeframe(timeframe);}
  const item=sessionQueue[logoIndex];
  if(symbolChanged)drawingTools.setSymbol(item.symbol);
  let selected=false;try{selected=await controller.select(item.symbol,GATE_CONTRACTS[item.symbol],timeframe);}catch(error){console.warn("[V14] selection failed",error);}
  if(destroyed||hidden()||run!==transitionRun)return;
  const state=controllerState(),selectionCommitted=state.symbol===item.symbol&&state.contract===GATE_CONTRACTS[item.symbol]&&state.timeframe===timeframe;
  if(!selectionCommitted){
   const prior=sessionQueue[previousState.symbolIndex];logoIndex=previousState.symbolIndex;timeframe=previousState.timeframe;try{localStorage.setItem(STORAGE,timeframe)}catch{}sendLogoState(logoIndex,timeframe);sendTimeframeState(timeframe);if(prior)drawingTools.setSymbol(prior.symbol);
   if(prior)await controller.select(prior.symbol,GATE_CONTRACTS[prior.symbol],timeframe);
  }else if(!selected)console.warn("[V14] selected cache displayed, integrity repair remains pending");
  if(destroyed||hidden()||run!==transitionRun)return;
  app.classList.remove("is-symbol-transitioning");
  transitionTimer=setTimeout(()=>{transitionTimer=null;if(run!==transitionRun)return;transitionActive=false;activeTarget=null;const queued=queuedTarget;queuedTarget=null;if(queued&&(queued.symbolIndex!==logoIndex||queued.timeframe!==timeframe))beginTransition(queued);else if(!interactionLocks.size&&!userRotationPaused)scheduleSymbolRotation();},1500);
 },1500);
}
function resolveSupportedIndex(index,direction=1){if(!sessionQueue.length)return -1;let candidate=((index%sessionQueue.length)+sessionQueue.length)%sessionQueue.length;for(let n=0;n<sessionQueue.length;n++){if(activeUniverse.some(item=>item.symbol===sessionQueue[candidate].symbol))return candidate;candidate=(candidate+direction+sessionQueue.length)%sessionQueue.length;}return -1;}
function requestTransition(patch){if(destroyed||hidden()||!sessionQueue.length)return;const next={...desiredTarget(),...patch};if(Object.hasOwn(patch,"symbolIndex")){next.symbolIndex=resolveSupportedIndex(next.symbolIndex,1);if(next.symbolIndex<0)return;}if(transitionActive){queuedTarget=next;return;}if(next.symbolIndex===logoIndex&&next.timeframe===timeframe)return;beginTransition(next);}
function switchTimeframe(next){if(!supportedTimeframes(sessionQueue[desiredTarget().symbolIndex]?.symbol).includes(next)||next===desiredTarget().timeframe)return;try{localStorage.setItem(STORAGE,next)}catch{}requestTransition({timeframe:next});}
function scheduleSymbolRotation(){if(destroyed||hidden()||interactionLocks.size||userRotationPaused||transitionActive)return;if(rotationTimer!==null)clearTimeout(rotationTimer);rotationTimer=setTimeout(()=>{rotationTimer=null;requestTransition({symbolIndex:(logoIndex+1)%sessionQueue.length});},7000);}
function transitionToIndex(index){if(destroyed||hidden()||interactionLocks.size||!sessionQueue.length)return;const normalized=resolveSupportedIndex(index,index>=desiredTarget().symbolIndex?1:-1);if(normalized<0||normalized===desiredTarget().symbolIndex)return;requestTransition({symbolIndex:normalized});}
lifecycle.listen(document,"keydown",event=>{if(event.key!=="ArrowLeft"&&event.key!=="ArrowRight")return;const t=event.target;if(t&&(t.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))return;if(destroyed||hidden()||interactionLocks.size||!sessionQueue.length)return;event.preventDefault();transitionToIndex(desiredTarget().symbolIndex+(event.key==="ArrowRight"?1:-1));},{capture:true,passive:false});
function startSymbolRotation(){if(destroyed||hidden())return;sendLogoState();scheduleSymbolRotation();}
function stopSymbolRotation(){transitionRun++;clearRotationTimers();transitionActive=false;activeTarget=null;queuedTarget=null;app.classList.remove("is-symbol-transitioning");}
function initializeCards(){if(typeof window.setCardOrder!=="function")return false;const ok=window.setCardOrder(sessionQueue.map(x=>x.symbol));if(ok){rollingFrame?.classList.add("is-ready");}return ok;}
if(!initializeCards()&&document.readyState!=="complete")lifecycle.listen(window,"load",initializeCards,{once:true});
function suspendRuntime(){if(destroyed)return;maintenance?.suspend();subscriptionManager?.suspend();forexAdapter?.suspend();drawingTools.cancelInteractions();interactionLocks.clear();if(interactionResumeTimer!==null){clearTimeout(interactionResumeTimer);interactionResumeTimer=null;}document.documentElement.classList.add("vegas-page-hidden");stopSymbolRotation();}
async function resumeRuntime(){if(destroyed||hidden()||!universeReady)return;document.documentElement.classList.remove("vegas-page-hidden");if(drawingTools.enabled)setInteractionLock("drawing-tools",true);if(!controllerState().contract)await selectSymbol(sessionQueue[logoIndex].symbol);subscriptionManager?.resume();subscriptionManager?.start();forexAdapter?.resume();if(maintenance)void maintenance.resume();else void controller.resyncLatest();refreshDrawingLayout();startSymbolRotation();void refreshAllCardQuotes();}
function teardown(){if(destroyed)return;destroyed=true;drawingTools.destroy();if(interactionResumeTimer!==null)clearTimeout(interactionResumeTimer);interactionLocks.clear();pageLifecycle?.destroy();subscriptionManager?.destroy();forexAdapter?.destroy();maintenance?.destroy();controller?.destroy();stopSymbolRotation();rotationPause.destroy();view.destroy();lifecycle.destroy();}
pageLifecycle=createPageLifecycle({documentRef:document,windowRef:window,onSuspend:suspendRuntime,onResume:resumeRuntime,onPageHideFinal:teardown});
document.documentElement.classList.toggle("vegas-page-hidden",hidden());
lifecycle.listen(window,"beforeunload",teardown,{once:true});
lifecycle.listen(logoFrame,"load",()=>{if(!hidden()){if(transitionActive&&activeTarget)sendLogoState(activeTarget.symbolIndex,timeframe);else sendLogoState();}});
lifecycle.listen(timeframeFrame,"load",()=>sendTimeframeState());
lifecycle.listen(window,"message",event=>{
 if(event.origin!==location.origin)return;
 if(event.source===timeframeFrame?.contentWindow){
  if(event.data?.type==="VEGAS_TIMEFRAME_CHANGE"&&typeof event.data.timeframe==="string"){switchTimeframe(event.data.timeframe);return;}
  if(event.data?.type==="VEGAS_TIMEFRAME_INTERACTION"&&typeof event.data.active==="boolean"){setInteractionLock("timeframe-wheel",event.data.active);return;}
  if(event.data?.type==="VEGAS_KEYBOARD_ACTION"){const key=event.data.key;if(key==="Space"){if(!event.data.repeat&&!destroyed&&!hidden())setUserRotationPaused(!userRotationPaused);return;}if(key==="ArrowLeft"||key==="ArrowRight"){if(destroyed||hidden()||interactionLocks.size)return;transitionToIndex(desiredTarget().symbolIndex+(key==="ArrowRight"?1:-1));return;}}
  return;
 }
 if(event.source!==window)return;
 if(event.data?.type==="VEGAS_CARD_INTERACTION"&&typeof event.data.active==="boolean"){setInteractionLock("rolling-cards",event.data.active);return;}
 if(event.data?.type==="VEGAS_CARD_SELECT"&&typeof event.data.symbol==="string"){const index=sessionQueue.findIndex(item=>item.symbol===event.data.symbol);if(index>=0)transitionToIndex(index);}
});
async function boot(){
 startMarketSubscriptions();
 try{
  await controller.initialize();
  const cryptoInstruments=INSTRUMENTS.filter(item=>item.marketDataSource!=="gate-tradfi");
  const forexInstruments=INSTRUMENTS.filter(item=>item.marketDataSource==="gate-tradfi");
  let supportedCrypto=cryptoInstruments,supportedForex=forexInstruments;
  try{
   const response=await fetch("https://api.gateio.ws/api/v4/futures/usdt/contracts",{cache:"no-store",headers:{Accept:"application/json"}});
   if(!response.ok)throw new Error("Gate contracts HTTP "+response.status);
   const rows=await response.json();if(!Array.isArray(rows))throw new Error("Gate contracts payload invalid");
   const available=new Set(rows.map(item=>String(item.name||"")));
   supportedCrypto=cryptoInstruments.filter(item=>available.has(GATE_CONTRACTS[item.symbol]));
   const unsupported=cryptoInstruments.filter(item=>!available.has(GATE_CONTRACTS[item.symbol]));
   if(unsupported.length)console.warn("[V14] Gate unsupported futures contracts",unsupported.map(x=>GATE_CONTRACTS[x.symbol]));
  }catch(error){console.warn("[V14] Gate futures contract-list validation unavailable; using configured crypto contracts",String(error));}
  try{
   const rows=await forexAdapter.fetchSymbols(),available=new Map(rows.map(item=>[item.symbol,item]));
   supportedForex=forexInstruments.filter(item=>available.has(item.contract));
   const unsupported=forexInstruments.filter(item=>!supportedForex.includes(item));
   if(unsupported.length)console.warn("[V14] Gate TradFi symbols unavailable",unsupported.map(item=>item.contract));
  }catch(error){console.warn("[V14] Gate TradFi symbol-list validation unavailable; using configured forex symbols",String(error));}
  const supported=[...supportedCrypto,...supportedForex];
  if(!supported.length)throw new Error("Gate returned no configured V14 instruments");
  activeUniverse=supported.map(item=>Object.freeze({...item,gateContract:GATE_CONTRACTS[item.symbol]}));
  const selectedIndex=sessionQueue.findIndex(item=>GATE_CONTRACTS[item.symbol]===controllerState().contract&&supported.some(x=>x.symbol===item.symbol));
  const initial=selectedIndex>=0?selectedIndex:sessionQueue.findIndex(item=>supported.some(x=>x.symbol===item.symbol));
  if(initial>=0){
   logoIndex=initial;const item=sessionQueue[initial];
   if(item.timeframes&&!item.timeframes.includes(timeframe)){timeframe="1H";try{localStorage.setItem(STORAGE,timeframe)}catch{}}
   if(controllerState().contract!==GATE_CONTRACTS[item.symbol]&&!hidden()){drawingTools.setSymbol(item.symbol);await selectSymbol(item.symbol);}
  }
  controllerReady=true;
  for(const [contract,tf,rows,meta] of pendingRealtime.splice(0))void controller.ingestRealtime(contract,tf,rows,meta).catch(error=>console.warn("[V14 Gate queued realtime write]",error));
  universeReady=true;
  backfill=createV14BackfillSystem({controller,instruments:activeUniverse,isHidden:hidden,onState:state=>{if(state.status==="backfill-series-retry")console.warn("[V14 backfill]",state);else if(state.status==="backfill-complete")console.info("[V14 backfill]",state);}});
  maintenance=createV14MaintenanceCoordinator({controller,backfill,isHidden:hidden});
  if(!hidden())void maintenance.start().catch(error=>console.error("[V14 backfill start]",error));
  startSymbolRotation();sendLogoState();sendTimeframeState();void refreshAllCardQuotes();
 }catch(error){
  controllerReady=true;universeReady=true;console.error("[V14 Gate boot]",error);
  for(const [contract,tf,rows,meta] of pendingRealtime.splice(0))void controller.ingestRealtime(contract,tf,rows,meta).catch(()=>{});
  if(!hidden())startSymbolRotation();
 }
}
window.V14Kline=Object.freeze({
 select:selectSymbol,setTimeframe:switchTimeframe,
 refresh:()=>controller.resyncLatest(),
 repairSeries:(symbol,tf)=>{const item=GATE_INSTRUMENTS.find(x=>x.symbol===symbol);if(!item||!TIMEFRAMES.includes(tf))return Promise.reject(new TypeError("Unsupported V14 repair target"));return controller.repairSeries(item,tf,{forceHistory:true});},
 exportDiagnostics:()=>controller.exportDiagnostics(),
 get state(){return controllerState();},
 get maintenanceState(){return controller.maintenanceState;},
 get backfillState(){return backfill?.state||null;}
});
void boot();
console.info("[VEGAS V14] V14 runtime mounted with Gate data source",INSTRUMENTS.length,"instruments",TIMEFRAMES);
