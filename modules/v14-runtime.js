import { createLifecycleScope } from "./shared/lifecycle.js";
import { INSTRUMENTS, GATE_CONTRACTS, createSessionQueue } from "./shared/universe-v13.js";
import { mountV9DrawingTools } from "./drawing-tools/v9-drawing-tools.js";
import { createPageLifecycle } from "./shared/page-lifecycle-v9.js";
import { createV9KlineView } from "../kline/v9-kline-view.js";
import { createGateKlineController } from "../kline/gate-kline-controller.js";
import { createV10BackfillSystem } from "../kline/backfill/v10-backfill-system.js";
import { createKlineMaintenanceCoordinator } from "../kline/maintenance-coordinator.js";
import { createGateWebSocketSubscriptions } from "../kline/gate-websocket-subscriptions.js";
import { normalizeGateCardTicker } from "../cards/gate-card-ticker.js";

import { createKlineRotationPause } from "./kline-rotation-pause.js";

const lifecycle=createLifecycleScope();
const app=document.getElementById("app"),rollingFrame=document.getElementById("rolling-cards-frame"),logoFrame=document.getElementById("logo-frame"),timeframeFrame=document.getElementById("timeframe-frame"),klineHost=document.getElementById("kline-host");
const STORAGE="vegas-v14-selected-timeframe",RANDOM_START="vegas-v14-last-random-start",TIMEFRAMES=["15m","30m","1H","4H","8H"];
let timeframe="4H",destroyed=false,logoIndex=0,rotationTimer=null,transitionTimer=null,interactionResumeTimer=null,userRotationPaused=true,transitionActive=false,activeTarget=null,queuedTarget=null,transitionRun=0,pageLifecycle=null,subscriptionManager=null,controller=null,activeUniverse=INSTRUMENTS,universeReady=false,controllerReady=false,pendingRealtime=[];
const interactionLocks=new Set();
let sessionQueue=[...createSessionQueue()],previous="";
try{const saved=localStorage.getItem(STORAGE);if(TIMEFRAMES.includes(saved))timeframe=saved;previous=localStorage.getItem(RANDOM_START)||"";const first=sessionQueue.findIndex(item=>item.symbol!==previous);if(first>0)sessionQueue=[...sessionQueue.slice(first),...sessionQueue.slice(0,first)];else if(first<0&&sessionQueue.length>1)sessionQueue.push(sessionQueue.shift());localStorage.setItem(RANDOM_START,sessionQueue[0]?.symbol||"");}catch{}
const hidden=()=>pageLifecycle?pageLifecycle.isSuspended():document.hidden;
function sendLogoSymbol(index=logoIndex){const item=sessionQueue[index];if(item)logoFrame?.contentWindow?.postMessage({type:"VEGAS_LOGO_SET_SYMBOL",symbol:item.symbol},location.origin);}
function sendLogoTimeframe(value=timeframe){logoFrame?.contentWindow?.postMessage({type:"VEGAS_LOGO_SET_TIMEFRAME",timeframe:value},location.origin);}
function sendLogoState(index=logoIndex,value=timeframe){sendLogoSymbol(index);sendLogoTimeframe(value);}
function sendTimeframeState(value=timeframe){timeframeFrame?.contentWindow?.postMessage({type:"VEGAS_TIMEFRAME_SET",timeframe:value},location.origin);}
function setInteractionLock(source,active){
 if(destroyed)return;
 if(active){interactionLocks.add(source);if(interactionResumeTimer!==null){clearTimeout(interactionResumeTimer);interactionResumeTimer=null;}if(rotationTimer!==null){clearTimeout(rotationTimer);rotationTimer=null;}return;}
 interactionLocks.delete(source);
 if(interactionLocks.size||interactionResumeTimer!==null||transitionActive)return;
 interactionResumeTimer=setTimeout(()=>{interactionResumeTimer=null;if(!destroyed&&!hidden()&&!interactionLocks.size&&!userRotationPaused)scheduleSymbolRotation();},0);
}
const view=createV9KlineView({host:klineHost,onInteractionChange:setInteractionLock});
const drawingTools=mountV9DrawingTools({app,onModeChange:active=>setInteractionLock("drawing-tools",active)});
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
let backfill=null,maintenance=null;
controller=createGateKlineController({frame:{contentWindow:view},instruments:GATE_INSTRUMENTS,isHidden:hidden,onState:state=>{if(["request-failed","cache-unavailable","cache-write-failed","cache-read-failed","realtime-write-verification-failed"].includes(state.status))console.warn("[V14 Gate data]",state);if(["cache-integrity-mismatch","realtime-write-verification-failed","websocket-resync-failed"].includes(state.status)&&!destroyed&&!hidden())void maintenance?.run("integrity-mismatch",state.key);}});
backfill=createV10BackfillSystem({instruments:GATE_INSTRUMENTS,isHidden:hidden,getActiveSelection:()=>controller?.state||{},refreshServerTime:()=>controller.refreshServerTimeIfStale(),verifySeries:({contract,timeframe})=>controller.reconcileBackfillUpdate(contract,timeframe),onSeriesUpdated:({contract,timeframe})=>controller.reconcileBackfillUpdate(contract,timeframe),onState:state=>{if(["backfill-series-failed","backfill-engine-failed"].includes(state.status))console.warn("[V14 Gate backfill]",state);}});
maintenance=createKlineMaintenanceCoordinator({controller,backfill,isHidden:hidden});
async function selectKlineSeries(symbol,contract,tf){const selected=await controller.select(symbol,contract,tf);if(selected&&universeReady&&!hidden())void maintenance.run("reconnect","gate-usdt:"+contract+":"+tf);return selected;}
function selectSymbol(symbol){const item=activeUniverse.find(x=>x.symbol===symbol),contract=GATE_CONTRACTS[symbol];if(!item||!contract)return Promise.resolve(false);drawingTools.setSymbol(symbol);return selectKlineSeries(symbol,contract,timeframe);}
const cardTickerLastUpdate=new Map();
async function refreshCardQuotes(){
 if(hidden()||typeof window.updateQuotes!=="function")return;
 const startedAt=Date.now();
 try{
  const response=await fetch("https://api.gateio.ws/api/v4/futures/usdt/tickers",{cache:"no-store",headers:{Accept:"application/json"}});
  if(!response.ok)throw new Error("Gate tickers HTTP "+response.status);
  const rows=await response.json();if(!Array.isArray(rows))throw new Error("Gate tickers payload invalid");
  const byContract=new Map(rows.map(row=>[String(row.contract||""),row])),updates=[];
  for(const item of INSTRUMENTS){
   const contract=GATE_CONTRACTS[item.symbol];if((cardTickerLastUpdate.get(contract)||0)>startedAt)continue;
   const quote=normalizeGateCardTicker(byContract.get(contract));if(quote)updates.push([item.index,quote.last,quote.open]);
  }
  if(!hidden()&&updates.length)window.updateQuotes(updates);
 }catch(error){console.warn("[V14 Gate card REST]",String(error))}
}
function startMarketSubscriptions(){
 if(subscriptionManager)return;
 subscriptionManager=createGateWebSocketSubscriptions({
  instruments:GATE_INSTRUMENTS,
  onCandle:(contract,tf,rows,meta)=>{void controller.ingestRealtime(contract,tf,rows,meta).catch(error=>console.warn("[V14 Gate realtime]",error));},
  onTicker:(contract,row)=>{const quote=normalizeGateCardTicker(row),item=INSTRUMENTS.find(entry=>GATE_CONTRACTS[entry.symbol]===contract);if(quote&&item){cardTickerLastUpdate.set(contract,Date.now());window.updateQuotes?.([[item.index,quote.last,quote.open]]);}},
  onTickerStale:()=>void refreshCardQuotes(),
  onResync:()=>{void maintenance.run("reconnect");void refreshCardQuotes()},
  isHidden:hidden,
  onState:state=>{if(state.status!=="websocket-update"&&state.status!=="websocket-ticker-update")console.info("[V14 Gate WS]",state);}
 });
 if(!hidden())subscriptionManager.start();
 void refreshCardQuotes();
}
function clearRotationTimers(){if(rotationTimer!==null){clearTimeout(rotationTimer);rotationTimer=null;}if(transitionTimer!==null){clearTimeout(transitionTimer);transitionTimer=null;}}
function desiredTarget(){return queuedTarget||activeTarget||{symbolIndex:logoIndex,timeframe};}
function beginTransition(target){
 if(destroyed||hidden())return;
 const next={symbolIndex:target.symbolIndex,timeframe:target.timeframe};
 if(next.symbolIndex===logoIndex&&next.timeframe===timeframe){scheduleSymbolRotation();return;}
 transitionActive=true;activeTarget=next;const previousState={symbolIndex:logoIndex,timeframe},run=++transitionRun;
 if(rotationTimer!==null){clearTimeout(rotationTimer);rotationTimer=null;}
 const symbolChanged=next.symbolIndex!==logoIndex,timeframeChanged=next.timeframe!==timeframe;
 if(!symbolChanged&&timeframeChanged){
  app.classList.add("is-symbol-transitioning");
  timeframe=next.timeframe;try{localStorage.setItem(STORAGE,timeframe)}catch{}if(!queuedTarget||queuedTarget.timeframe===timeframe)sendTimeframeState(timeframe);sendLogoTimeframe(timeframe);
  const item=sessionQueue[logoIndex],previousItem=sessionQueue[previousState.symbolIndex];
  // Keep the old candles mounted until the full fade-out has completed.
  transitionTimer=setTimeout(async()=>{
   transitionTimer=null;if(destroyed||hidden()||run!==transitionRun)return;
   let applied=false;
   try{applied=await selectKlineSeries(item.symbol,GATE_CONTRACTS[item.symbol],timeframe);}
   catch(error){console.warn("[V13] timeframe selection failed",error);}
   if(destroyed||hidden()||run!==transitionRun)return;
   const selected=controllerState();
   const committed=applied===true&&selected.symbol===item.symbol&&selected.contract===item.contract&&selected.timeframe===timeframe;
   if(!committed){
    console.warn("[V13] timeframe selection not committed; restoring previous timeframe",{
     expected:{symbol:item.symbol,contract:item.contract,timeframe},
     actual:{symbol:selected.symbol,contract:selected.contract,timeframe:selected.timeframe},
     selectionApplied:applied
    });
    timeframe=previousState.timeframe;try{localStorage.setItem(STORAGE,timeframe)}catch{}
    sendTimeframeState(timeframe);sendLogoTimeframe(timeframe);
    if(previousItem){
     try{
      const restored=await selectKlineSeries(previousItem.symbol,GATE_CONTRACTS[previousItem.symbol],timeframe),state=controllerState();
      if(restored!==true||state.symbol!==previousItem.symbol||state.contract!==previousItem.contract||state.timeframe!==timeframe){
       console.warn("[V13] previous timeframe restore not committed",{restored,actual:state});
      }
     }catch(error){console.warn("[V13] previous timeframe restore failed",error);}
    }
   }
   if(destroyed||hidden()||run!==transitionRun)return;
   // New candles are now committed; fade them in, then release the transition lock.
   app.classList.remove("is-symbol-transitioning");
   transitionTimer=setTimeout(()=>{
    transitionTimer=null;if(destroyed||hidden()||run!==transitionRun)return;
    transitionActive=false;activeTarget=null;const queued=queuedTarget;queuedTarget=null;
    if(queued&&(queued.symbolIndex!==logoIndex||queued.timeframe!==timeframe))beginTransition(queued);
    else if(!interactionLocks.size&&!userRotationPaused)scheduleSymbolRotation();
   },1500);
  },1500);
  return;
 }
 app.classList.add("is-symbol-transitioning");
 if(symbolChanged)sendLogoSymbol(next.symbolIndex);
 transitionTimer=setTimeout(async()=>{
  transitionTimer=null;if(destroyed||hidden()||run!==transitionRun)return;
  logoIndex=next.symbolIndex;
  if(timeframeChanged){timeframe=next.timeframe;try{localStorage.setItem(STORAGE,timeframe)}catch{}if(!queuedTarget||queuedTarget.timeframe===timeframe)sendTimeframeState(timeframe);sendLogoTimeframe(timeframe);}
  const item=sessionQueue[logoIndex];
  if(symbolChanged)drawingTools.setSymbol(item.symbol);
  let selected=false;try{selected=await selectKlineSeries(item.symbol,GATE_CONTRACTS[item.symbol],timeframe);}catch(error){console.warn("[V13] selection failed",error);}
  if(destroyed||hidden()||run!==transitionRun)return;
  const state=controllerState(),selectionCommitted=state.symbol===item.symbol&&state.contract===item.contract&&state.timeframe===timeframe;
  if(!selectionCommitted){
   const prior=sessionQueue[previousState.symbolIndex];logoIndex=previousState.symbolIndex;timeframe=previousState.timeframe;try{localStorage.setItem(STORAGE,timeframe)}catch{}sendLogoState(logoIndex,timeframe);sendTimeframeState(timeframe);if(prior)drawingTools.setSymbol(prior.symbol);
   if(prior)await selectKlineSeries(prior.symbol,GATE_CONTRACTS[prior.symbol],timeframe);
  }else if(!selected)console.warn("[V13] selected cache displayed, integrity repair remains pending");
  if(destroyed||hidden()||run!==transitionRun)return;
  app.classList.remove("is-symbol-transitioning");
  transitionTimer=setTimeout(()=>{transitionTimer=null;if(run!==transitionRun)return;transitionActive=false;activeTarget=null;const queued=queuedTarget;queuedTarget=null;if(queued&&(queued.symbolIndex!==logoIndex||queued.timeframe!==timeframe))beginTransition(queued);else if(!interactionLocks.size&&!userRotationPaused)scheduleSymbolRotation();},1500);
 },1500);
}
function resolveSupportedIndex(index,direction=1){if(!sessionQueue.length)return -1;let candidate=((index%sessionQueue.length)+sessionQueue.length)%sessionQueue.length;for(let n=0;n<sessionQueue.length;n++){if(activeUniverse.some(item=>item.symbol===sessionQueue[candidate].symbol))return candidate;candidate=(candidate+direction+sessionQueue.length)%sessionQueue.length;}return -1;}
function requestTransition(patch){if(destroyed||hidden()||!sessionQueue.length)return;const next={...desiredTarget(),...patch};if(Object.hasOwn(patch,"symbolIndex")){next.symbolIndex=resolveSupportedIndex(next.symbolIndex,1);if(next.symbolIndex<0)return;}if(transitionActive){queuedTarget=next;return;}if(next.symbolIndex===logoIndex&&next.timeframe===timeframe)return;beginTransition(next);}
function switchTimeframe(next){if(!TIMEFRAMES.includes(next)||next===desiredTarget().timeframe)return;try{localStorage.setItem(STORAGE,next)}catch{}requestTransition({timeframe:next});}
function scheduleSymbolRotation(){if(destroyed||hidden()||interactionLocks.size||userRotationPaused||transitionActive)return;if(rotationTimer!==null)clearTimeout(rotationTimer);rotationTimer=setTimeout(()=>{rotationTimer=null;requestTransition({symbolIndex:(logoIndex+1)%sessionQueue.length});},7000);}
function transitionToIndex(index){if(destroyed||hidden()||interactionLocks.size||!sessionQueue.length)return;const normalized=resolveSupportedIndex(index,index>=desiredTarget().symbolIndex?1:-1);if(normalized<0||normalized===desiredTarget().symbolIndex)return;requestTransition({symbolIndex:normalized});}
lifecycle.listen(document,"keydown",event=>{if(event.key!=="ArrowLeft"&&event.key!=="ArrowRight")return;const t=event.target;if(t&&(t.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))return;if(destroyed||hidden()||interactionLocks.size||!sessionQueue.length)return;event.preventDefault();transitionToIndex(desiredTarget().symbolIndex+(event.key==="ArrowRight"?1:-1));},{capture:true,passive:false});
function startSymbolRotation(){if(destroyed||hidden())return;sendLogoState();scheduleSymbolRotation();}
function stopSymbolRotation(){transitionRun++;clearRotationTimers();transitionActive=false;activeTarget=null;queuedTarget=null;app.classList.remove("is-symbol-transitioning");}
function initializeCards(){if(typeof window.setCardOrder!=="function")return false;const ok=window.setCardOrder(sessionQueue.map(x=>x.symbol));if(ok){rollingFrame?.classList.add("is-ready");}return ok;}
if(!initializeCards()&&document.readyState!=="complete")lifecycle.listen(window,"load",initializeCards,{once:true});
function suspendRuntime(){if(destroyed)return;subscriptionManager?.suspend();maintenance?.suspend();drawingTools.cancelInteractions();interactionLocks.clear();if(interactionResumeTimer!==null){clearTimeout(interactionResumeTimer);interactionResumeTimer=null;}document.documentElement.classList.add("vegas-page-hidden");stopSymbolRotation();}
async function resumeRuntime(){if(destroyed||hidden()||!universeReady)return;document.documentElement.classList.remove("vegas-page-hidden");if(drawingTools.enabled)setInteractionLock("drawing-tools",true);subscriptionManager?.resume();subscriptionManager?.start();void maintenance?.resume().catch(error=>console.warn("[V14 maintenance resume]",String(error?.message||error)));refreshDrawingLayout();startSymbolRotation();void refreshCardQuotes();}
function teardown(){if(destroyed)return;destroyed=true;drawingTools.destroy();if(interactionResumeTimer!==null)clearTimeout(interactionResumeTimer);interactionLocks.clear();pageLifecycle?.destroy();subscriptionManager?.destroy();maintenance?.destroy();stopSymbolRotation();rotationPause.destroy();view.destroy();lifecycle.destroy();}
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
 try{await controller.initialize();}catch(error){console.warn("[V14 Gate clock]",String(error?.message||error))}
 startMarketSubscriptions();
 try{
  if(!hidden())await selectSymbol(sessionQueue[logoIndex].symbol);
  universeReady=true;
  if(!hidden())void maintenance.run("open");
  startSymbolRotation();sendLogoState();sendTimeframeState();void refreshCardQuotes();
 }catch(error){
  universeReady=true;console.error("[V14 Gate boot]",error);
  if(!hidden())startSymbolRotation();
 }
}
window.V14Kline=Object.freeze({select:selectSymbol,setTimeframe:switchTimeframe,refresh:()=>{const state=controller.state;return maintenance.run("manual-refresh","gate-usdt:"+state.contract+":"+state.timeframe)},exportDiagnostics:async()=>({market:await controller.exportDiagnostics(),backfill:await backfill.exportDiagnostics()}),get state(){return controllerState();},get maintenanceState(){const b=backfill?.state||{},m=maintenance?.state||{};return Object.freeze({known:true,backfillRunning:!!b.running,backfillRetryPending:!!b.retryPending,maintenanceRunning:!!m.running,maintenancePending:!!m.pendingRun,backfillPaused:!!b.paused,maintenanceSuspended:!!m.suspended,destroyed:!!m.destroyed});}});
void boot();
console.info("[VEGAS V14] V13 UI baseline mounted with Gate data source",INSTRUMENTS.length,"instruments",TIMEFRAMES);