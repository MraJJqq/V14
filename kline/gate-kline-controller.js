import { EMA_DEFS, calculateVegasEma, emaSourceSignature } from "./ema-engine.js";

const API="https://api.gateio.ws/api/v4";
const TF=Object.freeze({"15m":900,"30m":1800,"1H":3600,"4H":14400,"8H":28800});
const WS=Object.freeze({"15m":"15m","30m":"30m","1H":"1h","4H":"4h","8H":"8h"});
const PAGE=2000,DB_NAME="vegas-v14-gate-cache",DB_VERSION=2,EMA_VERSION=1;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const keyOf=(contract,tf)=>"gate-usdt:"+contract+":"+tf;
const align=(t,tf)=>Math.floor((t+28800)/TF[tf])*TF[tf]-28800;
function normalize(raw){
 const t=Number(raw?.t),row={t:Math.trunc(t),o:Number(raw?.o),h:Number(raw?.h),l:Number(raw?.l),c:Number(raw?.c),v:Number(raw?.v??0),q:Number(raw?.sum??raw?.a??0)};
 if(!Number.isSafeInteger(row.t)||row.t<=0||![row.o,row.h,row.l,row.c,row.v,row.q].every(Number.isFinite)||row.o<=0||row.h<Math.max(row.o,row.c,row.l)||row.l>Math.min(row.o,row.c,row.h))return null;
 return row;
}
function merge(...sets){const m=new Map();for(const rows of sets)for(const r of rows||[])if(r)m.set(r.t,r);return [...m.values()].sort((a,b)=>a.t-b.t);}
function aligned(rows,tf){const step=TF[tf],offset=28800;return rows.filter(r=>Math.floor((r.t+offset)/step)*step-offset!==r.t).length;}
function gaps(rows,tf){const out=[],step=TF[tf];for(let i=1;i<rows.length;i++){const n=Math.round((rows[i].t-rows[i-1].t)/step)-1;if(n>0)out.push({from:rows[i-1].t+step,to:rows[i].t-step,count:n});}return out;}
function closed(rows,tf,now){return rows.filter(r=>r.t+TF[tf]<=now);}
function emaData(rows,tf,now){const done=closed(rows,tf,now),calc=calculateVegasEma(done),idx=new Map(done.map((r,i)=>[r.t,i])),out={};for(const d of EMA_DEFS){const vals=new Array(rows.length).fill(null),src=calc.get(d.period);let last=null;for(let i=0;i<rows.length;i++){const j=idx.get(rows[i].t);if(j!==undefined){const x=src?.[j];last=Number.isFinite(x)&&x>0?x:null;vals[i]=last;}else vals[i]=last;}out[String(d.period)]=vals;}return {closed:done,values:out,signature:emaSourceSignature(done),timestamps:rows.map(r=>r.t)};}
export function createGateKlineController({view,instruments,isHidden=()=>false,onState=()=>{}}={}){
 if(!view||!Array.isArray(instruments)||!instruments.length)throw new TypeError("Gate controller requires view and instruments");
 let dbp=null,destroyed=false,initialized=false,token=0;const historyStarts=new Map();let current={symbol:"",contract:"",timeframe:"4H"},activeRows=[],repairing=new Map(),queue=new Map(),serverOffset=0;
 const diag={rest:0,ws:0,repairs:0,failures:0};const retryTimers=new Map(),retryAttempts=new Map(),emaRenderMarkers=new Map();
 const emit=(status,extra={})=>{try{onState({status,...extra})}catch{}};
 function db(){if(dbp)return dbp;dbp=new Promise((resolve,reject)=>{const q=indexedDB.open(DB_NAME,DB_VERSION);q.onupgradeneeded=()=>{const d=q.result;if(!d.objectStoreNames.contains("candles")){const s=d.createObjectStore("candles",{keyPath:["key","t"]});s.createIndex("series","key");}if(!d.objectStoreNames.contains("meta"))d.createObjectStore("meta",{keyPath:"key"});if(!d.objectStoreNames.contains("ema"))d.createObjectStore("ema",{keyPath:"key"});};q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});return dbp;}
 async function read(key){const d=await db(),tx=d.transaction("candles","readonly"),req=tx.objectStore("candles").index("series").getAll(key);return new Promise((res,rej)=>{req.onsuccess=()=>res((req.result||[]).sort((a,b)=>a.t-b.t));req.onerror=()=>rej(req.error);});}
 async function write(key,rows){if(!rows.length)return;const d=await db();await new Promise((res,rej)=>{const tx=d.transaction("candles","readwrite"),s=tx.objectStore("candles");for(const r of rows)s.put({...r,key});tx.oncomplete=res;tx.onerror=()=>rej(tx.error);});}
 async function readEma(key){const d=await db();return new Promise((res,rej)=>{const q=d.transaction("ema","readonly").objectStore("ema").get(key);q.onsuccess=()=>res(q.result||null);q.onerror=()=>rej(q.error);});}
 async function writeEma(key,value){const d=await db();await new Promise((res,rej)=>{const tx=d.transaction("ema","readwrite");tx.objectStore("ema").put({key,...value});tx.oncomplete=res;tx.onerror=()=>rej(tx.error);});}
 async function getMeta(key){const d=await db();return new Promise((res,rej)=>{const q=d.transaction("meta","readonly").objectStore("meta").get(key);q.onsuccess=()=>res(q.result||null);q.onerror=()=>rej(q.error);});}
 async function putMeta(meta){const d=await db();await new Promise((res,rej)=>{const tx=d.transaction("meta","readwrite");tx.objectStore("meta").put(meta);tx.oncomplete=res;tx.onerror=()=>rej(tx.error);});}
 async function request(path,params){diag.rest++;const u=new URL(API+path);for(const [k,v] of Object.entries(params))u.searchParams.set(k,String(v));const r=await fetch(u,{cache:"no-store",headers:{Accept:"application/json"}});if(!r.ok)throw new Error("Gate REST "+r.status);return r.json();}
 async function serverTime(){try{const x=await request("/spot/time",{});if(Number(x.server_time)>0)serverOffset=Number(x.server_time)*1000-Date.now();}catch{}}
 async function fetchHistory(contract,tf,from,to,onPage=async()=>{}){
  const rows=[];let cursor=from,guard=0;
  while(cursor<=to&&guard++<10000&&!destroyed){const end=Math.min(to,cursor+TF[tf]*(PAGE-1));const page=await request("/futures/usdt/candlesticks",{contract,interval:WS[tf],from:cursor,to:end,timezone:"utc8"}).catch(async e=>{throw e;});if(!Array.isArray(page))throw new Error("Gate candlestick payload invalid");if(!page.length)break;const batch=[];for(const x of page){const n=normalize(x);if(n){rows.push(n);batch.push(n);}}if(batch.length)await onPage(merge(batch));const max=Math.max(...page.map(x=>Number(x.t)||0));if(max<cursor||max>=end)cursor=end+TF[tf];else cursor=max+TF[tf];if(page.length<PAGE)break;await wait(80);}
  return merge(rows);
 }
 function scheduleRepairRetry(item,tf){const key=keyOf(item.contract,tf);if(destroyed||retryTimers.has(key))return;const attempt=(retryAttempts.get(key)||0)+1;retryAttempts.set(key,attempt);const timer=setTimeout(()=>{retryTimers.delete(key);if(!destroyed&&!isHidden())void repair(item,tf).catch(()=>{});},Math.min(300000,15000*2**Math.min(attempt-1,5)));retryTimers.set(key,timer);emit("repair-retry-scheduled",{contract:item.contract,timeframe:tf,attempt});}
 async function repair(item,tf,force=false){
  const key=keyOf(item.contract,tf);if(repairing.has(key))return repairing.get(key);
  const job=(async()=>{diag.repairs++;const now=Math.floor((Date.now()+serverOffset)/1000),latest=align(now,tf)-TF[tf];let rows=await read(key),meta=await getMeta(key);
   const start=historyStarts.get(item.contract)??(rows[0]?.t??latest-365*86400),ranges=[];
   const addRange=(from,to)=>{from=Math.max(start,Math.floor(from));to=Math.min(latest,Math.floor(to));if(from<=to)ranges.push({from,to});};
   if(!rows.length){const recentFrom=Math.max(start,latest-TF[tf]*(PAGE-1));addRange(recentFrom,latest);if(recentFrom>start)addRange(start,recentFrom-TF[tf]);}
   else{
    if(!meta?.historyBoundaryReached&&rows[0].t>start+TF[tf])addRange(start,rows[0].t-TF[tf]);
    for(const gap of gaps(rows,tf))addRange(gap.from-TF[tf],gap.to+TF[tf]);
    const last=closed(rows,tf,now).at(-1)?.t??0;if(last<latest||force)addRange(Math.max(start,(rows.at(-1)?.t??latest)-TF[tf]*2),latest);
   }
   ranges.sort((a,b)=>b.to-a.to);
   for(const range of ranges){const fresh=await fetchHistory(item.contract,tf,range.from,range.to,async batch=>{await write(key,batch);if(current.contract===item.contract&&current.timeframe===tf){activeRows=merge(activeRows,batch);render(activeRows,tf);}});rows=merge(rows,fresh);}
   const miss=gaps(rows,tf),misaligned=aligned(rows,tf),last=closed(rows,tf,now).at(-1)?.t??0,ok=rows.length>0&&miss.length===0&&misaligned===0&&last===latest;
   const historyBoundaryReached=rows.length>0&&rows[0].t<=start+TF[tf];
   await putMeta({key,updatedAt:Date.now(),earliest:rows[0]?.t??null,latest:rows.at(-1)?.t??null,latestExpected:latest,gapCount:miss.reduce((n,g)=>n+g.count,0),misaligned,verified:ok,historyBoundaryReached,emaVersion:EMA_VERSION});
   if(current.contract===item.contract&&current.timeframe===tf){activeRows=rows;render(rows,tf);emit(ok?"integrity-ok":"integrity-pending",{symbol:item.symbol,timeframe:tf,gaps:miss,misaligned,latest,lastExpected:latest});}
   if(!ok){emit("repair-incomplete",{contract:item.contract,timeframe:tf,gaps:miss,misaligned,latest,lastExpected:latest});scheduleRepairRetry(item,tf);}
   else{const timer=retryTimers.get(key);if(timer)clearTimeout(timer);retryTimers.delete(key);retryAttempts.delete(key);}
   return ok;
  })().catch(e=>{diag.failures++;emit("repair-failed",{contract:item.contract,timeframe:tf,error:String(e)});scheduleRepairRetry(item,tf);throw e;}).finally(()=>repairing.delete(key));
  repairing.set(key,job);return job;
 }
 function render(rows,tf,cachedEma=null){if(!rows?.length)return;view.setCandles(rows);try{const key=keyOf(current.contract,tf),now=Math.floor((Date.now()+serverOffset)/1000),done=closed(rows,tf,now),last=done.at(-1),marker=[rows[0]?.t??0,rows.length,last?.t??0,last?.c??0].join(":");if(!cachedEma&&emaRenderMarkers.get(key)===marker)return;const e=emaData(rows,tf,now),valid=cachedEma&&cachedEma.version===EMA_VERSION&&cachedEma.signature===e.signature&&JSON.stringify(cachedEma.timestamps)===JSON.stringify(e.timestamps);const values=valid?cachedEma.values:e.values;view.setVegasEmaCandles(rows,values);emaRenderMarkers.set(key,marker);if(!valid)void writeEma(key,{version:EMA_VERSION,signature:e.signature,timestamps:e.timestamps,values:e.values,updatedAt:Date.now()}).catch(()=>{});}catch(err){console.warn("[V14 EMA]",err);}}
 async function select(symbol,contract,tf){if(destroyed||!TF[tf])return false;const id=++token;current={symbol,contract,timeframe:tf};activeRows=[];const key=keyOf(contract,tf);emaRenderMarkers.delete(key);view.setCandles([]);view.setVegasEmaCandles([],{ },false);try{const cached=await read(key),cachedEma=await readEma(key);if(id!==token)return false;activeRows=cached;if(cached.length)render(cached,tf,cachedEma);emit("selected",{symbol,contract,timeframe:tf,cached:cached.length});void repair(instruments.find(x=>x.contract===contract)||{symbol,contract},tf).catch(()=>{});return id===token;}catch(e){emit("selection-failed",{symbol,contract,timeframe:tf,error:String(e)});return false;}}
 async function ingestRealtime(contract,tf,raw,streamMeta={}){if(!TF[tf]||destroyed)return false;const exchangeTime=Number(streamMeta.pushTime);if(exchangeTime>0)serverOffset=exchangeTime-Date.now();const item=instruments.find(x=>x.contract===contract);if(!item)return false;const rows=(Array.isArray(raw)?raw:[raw]).map(normalize).filter(Boolean);if(!rows.length)return false;diag.ws+=rows.length;const key=keyOf(contract,tf),previous=queue.get(key)||Promise.resolve();const job=previous.catch(()=>{}).then(async()=>{await write(key,rows);if(current.contract===contract&&current.timeframe===tf){activeRows=merge(activeRows,rows);render(activeRows,tf);}const cached=await read(key);if(gaps(cached,tf).length)void repair(item,tf).catch(()=>{});});queue.set(key,job);try{await job;return true;}finally{if(queue.get(key)===job)queue.delete(key);}}
 async function resyncLatest(){const item=instruments.find(x=>x.contract===current.contract);return item?repair(item,current.timeframe):false;}
 async function repairUniverse({instruments:subset=instruments,skipActive=false}={}){for(const item of subset){for(const tf of Object.keys(TF)){if(skipActive&&item.contract===current.contract&&tf===current.timeframe)continue;try{await repair(item,tf);}catch{}}}}
 async function initialize(){await serverTime();try{const contracts=await request("/futures/usdt/contracts",{});if(Array.isArray(contracts))for(const row of contracts){let t=Number(row.create_time??row.listing_time??0);if(t>1e12)t=Math.floor(t/1000);if(t>0)historyStarts.set(row.name,t);}}catch(e){emit("contract-metadata-unavailable",{error:String(e)});}initialized=true;return true;}
 function exportDiagnostics(){return Object.freeze({...diag,current:{...current},db:DB_NAME,initialized,repairs:repairing.size});}
 function destroy(){destroyed=true;token++;for(const timer of retryTimers.values())clearTimeout(timer);retryTimers.clear();try{dbp?.then(d=>d.close())}catch{}}
 return Object.freeze({initialize,select,ingestRealtime,resyncLatest,repairUniverse,repairSeries:(item,tf)=>repair(item,tf,true),exportDiagnostics,destroy,get state(){return Object.freeze({...current,rows:activeRows.length});},get maintenanceState(){const running=repairing.size>0||queue.size>0;return Object.freeze({known:true,backfillRunning:!initialized||running,backfillRetryPending:retryTimers.size>0,maintenanceRunning:running,maintenancePending:false,maintenanceSuspended:isHidden(),destroyed});}});
}
export {TF as GATE_TIMEFRAME_SECONDS,keyOf as gateSeriesKey,normalize as normalizeGateCandle,gaps as findGateCandleGaps,align as alignGateCandleBoundary};
