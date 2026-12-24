import { createLifecycleScope } from "../shared/lifecycle.js?v=v14-kline-20261222-01";
const lifecycle=createLifecycleScope();
const CATALOG=globalThis.V14_INSTRUMENT_CATALOG;
if(!Array.isArray(CATALOG)||CATALOG.length<1)throw new Error("V14 instrument catalog unavailable");
const LOGOS=Object.freeze(Object.fromEntries(CATALOG.map(item=>[item.symbol,[item.logo,item.logoGroup]])));
const ROOT="../../assets/logos/";
const INSTRUMENTS_BY_SYMBOL=Object.freeze(Object.fromEntries(CATALOG.map(item=>[item.symbol,item])));
const TIMEFRAME_MS=Object.freeze({"15m":900000,"30m":1800000,"1H":3600000,"2H":7200000,"4H":14400000,"8H":28800000,"D":86400000});
let intervalMs=TIMEFRAME_MS["4H"];
const brand=document.getElementById("logo-brand"),image=document.getElementById("logo-image"),label=document.getElementById("logo-symbol"),countdown=document.getElementById("logo-countdown");
let current="",pending=null,transitioning=false,clockTimer=null,logoRequest=0;
function apply(symbol){
 const entry=LOGOS[symbol];
 if(!entry){image.hidden=true;image.removeAttribute("src");label.textContent="";current=symbol||"";return;}
 const request=++logoRequest;
 const src=ROOT+entry[1]+"/"+entry[0]+".svg";
 image.hidden=true;
 const preload=new Image();
 preload.onload=()=>{
  if(request!==logoRequest)return;
  image.src=src;image.alt=symbol;image.hidden=false;
  label.textContent=symbol;current=symbol;renderCountdown();
  brand.style.opacity="1";
 };
 preload.onerror=()=>{
  if(request!==logoRequest)return;
  image.hidden=true;label.textContent="";current=symbol;
  renderCountdown();
 };
 preload.src=src;
}
function setSymbol(symbol){
 if(typeof symbol!=="string"||!symbol)return;
 if(transitioning){pending=symbol;return;}
 if(symbol===current)return;
 if(!current){apply(symbol);return;}
 pending=symbol;transitioning=true;brand.style.opacity="0";
 lifecycle.timeout(()=>{
  const next=pending;pending=null;
  if(next)apply(next);
  else brand.style.opacity="1";
  lifecycle.timeout(()=>{
   transitioning=false;
   const queued=pending;pending=null;
   if(queued&&queued!==current)setSymbol(queued);
  },1500);
 },1500);
}
function renderCountdown(){
 // Date.now() reads the device's system clock (iPhone when opened on iPhone).
 const now=Date.now();
 if(!current){countdown.hidden=true;return;}
 // Gate native candle periods close on UTC-aligned interval boundaries.
 const instrument=INSTRUMENTS_BY_SYMBOL[current];
 let nextClose;
 if(instrument?.marketDataSource==="gate-tradfi"){
  const parts=new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",timeZoneName:"shortOffset"}).formatToParts(new Date(now));
  const zone=parts.find(part=>part.type==="timeZoneName")?.value||"GMT-5";
  const match=zone.match(/GMT([+-])(\\d{1,2})(?::(\\d{2}))?/);
  const nyOffsetMinutes=match?(match[1]==="-"?-1:1)*(Number(match[2])*60+Number(match[3]||0)):-300;
  const gateOffsetMs=(7*3600+nyOffsetMinutes*60)*1000;
  nextClose=(Math.floor((now+gateOffsetMs)/intervalMs)+1)*intervalMs-gateOffsetMs;
 }else nextClose=(Math.floor(now/intervalMs)+1)*intervalMs;
 const remainingMinutes=Math.max(0,Math.ceil((nextClose-now)/60000));
 const hours=Math.floor(remainingMinutes/60),minutes=remainingMinutes%60;
 countdown.textContent=[hours,minutes].map(v=>String(v).padStart(2,"0")).join(":");
 countdown.hidden=false;
}
function scheduleClock(){
 if(clockTimer!==null)window.clearTimeout(clockTimer);
 const now=Date.now();
 const delay=Math.max(50,60000-(now%60000)+25);
 clockTimer=window.setTimeout(()=>{
  clockTimer=null;
  renderCountdown();
  if(document.visibilityState!=="hidden")scheduleClock();
 },delay);
}
function startClock(){if(clockTimer!==null)return;renderCountdown();scheduleClock();}
function stopClock(){if(clockTimer!==null)window.clearTimeout(clockTimer);clockTimer=null;}
function setTimeframe(value){
 const next=TIMEFRAME_MS[value];
 if(!next)return;
 intervalMs=next;
 countdown.setAttribute("aria-label","当前"+value+"K线剩余时间");
 renderCountdown();
}
lifecycle.listen(window,"message",event=>{
 if(event.origin!==location.origin||event.source!==window.parent)return;
 const data=event.data;
 if(!data||typeof data!=="object")return;
 if(data.type==="VEGAS_LOGO_SET_SYMBOL"&&typeof data.symbol==="string"&&Object.hasOwn(LOGOS,data.symbol))setSymbol(data.symbol);
 if(data.type==="VEGAS_LOGO_SET_TIMEFRAME"&&typeof data.timeframe==="string"&&Object.hasOwn(TIMEFRAME_MS,data.timeframe))setTimeframe(data.timeframe);
});
lifecycle.listen(document,"visibilitychange",()=>{
 if(document.visibilityState==="hidden")stopClock();
 else startClock();
});
lifecycle.listen(window,"pageshow",()=>{if(document.visibilityState!=="hidden")startClock();});
lifecycle.listen(window,"pagehide",event=>{if(event?.persisted===false){stopClock();lifecycle.destroy();}});
brand.style.opacity="0";
startClock();
