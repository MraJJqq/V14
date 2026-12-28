import { EMA_DEFS, calculateVegasEma, emaSourceSignature, advanceEmaValue, seedEmaValue } from "./ema-engine.js";
import { requestGateJSON } from "./gate-request-scheduler.js";
import { withKlineSeriesLock } from "./series-coordinator.js";
import { isValidHistoryBoundaryProof } from "./history-boundary-proof.js";

const API="https://api.gateio.ws";
const WS_INTERVALS=Object.freeze({"15m":"15m","30m":"30m","1H":"1h","4H":"4h","8H":"8h","D":"1d"});
const TF=Object.freeze({"15m":900,"30m":1800,"1H":3600,"2H":7200,"4H":14400,"8H":28800,"D":86400});
const LABELS=Object.freeze(Object.keys(TF));
const PAGE=2000,MAX_PAGES=1000,EMA_BUILD_VERSION=4;
const sourceSeconds=tf=>tf==="2H"?TF["1H"]:TF[tf];
const historyWindow=tf=>(PAGE-1)*sourceSeconds(tf)*1000;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const seriesKey=(contract,tf)=>"gate-usdt:"+contract+":"+tf;
const contractOf=instrument=>String(instrument?.gateContract||instrument?.contract||"");
function align(ms,tf){const step=TF[tf]*1000,offset=tf==="D"?8*3600000:0;return Math.floor((ms+offset)/step)*step-offset;}
function normalize(raw){
 let t,o,h,l,c,v,q=0;
 if(Array.isArray(raw)){[t,v,c,h,l,o]=raw;}
 else if(raw&&typeof raw==="object"){t=raw.t??raw.ts??raw.timestamp;o=raw.o??raw.open;h=raw.h??raw.high;l=raw.l??raw.low;c=raw.c??raw.close;v=raw.v??raw.volume;q=raw.sum??raw.turnover??raw.q??0;}
 t=Number(t);if(t>1e12)t=Math.floor(t/1000);
 const row={t:Math.trunc(t),o:+o,h:+h,l:+l,c:+c,v:+(v??0),q:+(q??0)};
 if(!Number.isSafeInteger(row.t)||row.t<=0||![row.o,row.h,row.l,row.c,row.v,row.q].every(Number.isFinite)||row.o<=0||row.h<Math.max(row.o,row.c,row.l)||row.l>Math.min(row.o,row.c,row.h))return null;
 return row;
}
export function aggregateGateTwoHourCandles(input,now=Date.now()){
 const source=merge("1H",(Array.isArray(input)?input:[]).map(normalize).filter(Boolean)),groups=new Map(),nowSeconds=Number(now)/1000;
 for(const row of source){const start=Math.floor(row.t/7200)*7200;let group=groups.get(start);if(!group){group={first:null,second:null};groups.set(start,group);}if(row.t===start)group.first=row;else if(row.t===start+3600)group.second=row;}
 const out=[];
 for(const [start,group] of [...groups].sort((a,b)=>a[0]-b[0])){const first=group.first,second=group.second;if(first&&second)out.push({t:start,o:first.o,h:Math.max(first.h,second.h),l:Math.min(first.l,second.l),c:second.c,v:first.v+second.v,q:first.q+second.q});else if(first&&nowSeconds>=start&&nowSeconds<start+7200)out.push({...first,t:start});}
 return out;
}
function merge(tf,...sets){
 const step=TF[tf],offset=tf==="D"?8*3600:0,map=new Map();
 for(const rows of sets)for(const row of rows||[])if(row&&Number.isFinite(Number(row.t))){
  const sourceT=Number(row.t),bucket=Math.floor((sourceT+offset)/step)*step-offset,previous=map.get(bucket);
  if(!previous||Number(row.sourceTime||0)>Number(previous.row.sourceTime||0)||(Number(row.sourceTime||0)===Number(previous.row.sourceTime||0)&&sourceT>=previous.sourceT))map.set(bucket,{row:{...row,t:bucket},sourceT});
 }
 return [...map.values()].map(item=>item.row).sort((a,b)=>a.t-b.t);
}
function gaps(rows,tf){const step=TF[tf],out=[];for(let i=1;i<rows.length;i++){const count=Math.round((rows[i].t-rows[i-1].t)/step)-1;if(count>0)out.push({from:rows[i-1].t+step,to:rows[i].t-step,count});}return out;}
function aligned(rows,tf){const offset=tf==="D"?8*3600:0;return rows.filter(row=>(row.t+offset)%TF[tf]!==0).length;}
function expected(tf,now){const step=TF[tf],offset=tf==="D"?8*3600:0;return Math.floor((Math.floor(now/1000)+offset)/step)*step-offset-step;}
function closedRows(rows,tf,now){return rows.filter(row=>row.t+TF[tf]<=now/1000);}
function emaArrays(rows,tf,now){
 const closed=closedRows(rows,tf,now),calculated=calculateVegasEma(closed),closedByTime=new Map(closed.map((row,index)=>[row.t,index])),out={};
 for(const def of EMA_DEFS){
  const values=new Array(rows.length).fill(null),source=calculated.get(def.period);let carried=null;
  for(let i=0;i<rows.length;i++){
   const closedIndex=closedByTime.get(rows[i].t);
   if(closedIndex!==undefined){const value=source?.[closedIndex];carried=Number.isFinite(value)&&value>0?value:null;values[i]=carried;}
   else if(rows[i].t>0)values[i]=carried;
  }
  out[String(def.period)]=values;
 }
 return {closed,values:out,signature:emaSourceSignature(closed),timestamps:rows.map(row=>row.t)};
}
function incrementalEmaArrays(previousRows,rows,tf,now,previousValues){
 const closed=closedRows(rows,tf,now),lastClosed=closed.at(-1),closedIndex=lastClosed?rows.findIndex(row=>row.t===lastClosed.t):-1;
 if(!Array.isArray(previousRows)||!previousRows.length||!previousValues||closedIndex!==previousRows.length-1||rows.length!==previousRows.length+1)return emaArrays(rows,tf,now);
 const priorIndex=previousRows.length-2,out={};
 for(const def of EMA_DEFS){
  const source=previousValues[String(def.period)];
  if(!Array.isArray(source)||source.length!==previousRows.length)return emaArrays(rows,tf,now);
  const values=source.slice();values.length=rows.length;
  let value=null;
  if(closed.length>=def.period){
   if(closed.length===def.period)value=seedEmaValue(closed,def.period);
   else{
    const previous=source[priorIndex];
    if(!Number.isFinite(previous)||previous<=0)return emaArrays(rows,tf,now);
    value=advanceEmaValue(lastClosed.c,previous,def.period);
   }
  }
  values[closedIndex]=Number.isFinite(value)&&value>0?value:null;
  for(let i=closedIndex+1;i<rows.length;i++)values[i]=values[closedIndex];
  out[String(def.period)]=values;
 }
 return {closed,values:out,signature:emaSourceSignature(closed),timestamps:rows.map(row=>row.t)};
}
function integrity(rows,tf,now){
 const missing=gaps(rows,tf),misaligned=aligned(rows,tf),closed=closedRows(rows,tf,now),last=closed.at(-1)?.t??null,exp=expected(tf,now),lag=last===null?Infinity:Math.floor((exp-last)/TF[tf]);
 return {ok:rows.length>0&&missing.length===0&&misaligned===0&&lag===0,gaps:missing,misaligned,latest:last,expected:exp,lag,count:rows.length,closedCount:closed.length};
}
export function createGateKlineController({view,instruments,isHidden=()=>false,onState=()=>{}}={}){
 if(!view||!Array.isArray(instruments)||!instruments.length)throw new TypeError("Gate controller requires a K-line view and instrument catalog");
 let dbPromise=null,serverOffset=0,lastServerSyncAt=0,lastServerSyncAttemptAt=0,initialized=false,destroyed=false,selectionToken=0,current={symbol:"",contract:"",timeframe:"4H"},activeRows=[],activeMeta=null,activeVerified=false,activeKey="";
 const repairing=new Map(),lastBySeries=new Map(),emaBuildVersion=new Map(),ingestQueues=new Map(),retryTimers=new Map(),retryAttempts=new Map();
 const olderHistoryLoads=new Map();
 const lastRealtimeAt=new Map(),watchdogInFlight=new Set();
 let realtimeWatchdogTimer=null;
 const hotSeriesCache=new Map(),hotMetaCache=new Map(),HOT_SERIES_LIMIT=8;
 let universeRepairPromise=null,universeRepairAgain=null,allSeriesResyncPromise=null;
 const diagnostics={restRequests:0,wsCandles:0,repairs:0,repairFailures:0,historyPages:0};
 function touchCache(cache,key,value){cache.delete(key);cache.set(key,value);while(cache.size>HOT_SERIES_LIMIT)cache.delete(cache.keys().next().value)}
 function getHotSeries(key){if(!hotSeriesCache.has(key))return null;const value=hotSeriesCache.get(key);touchCache(hotSeriesCache,key,value);return value}
 function setHotSeries(key,rows){if(Array.isArray(rows))touchCache(hotSeriesCache,key,rows)}
 function getHotMeta(key){if(!hotMetaCache.has(key))return undefined;const value=hotMetaCache.get(key);touchCache(hotMetaCache,key,value);return value}
 const hotCacheChannel=typeof BroadcastChannel!=="undefined"?new BroadcastChannel("vegas-v14-gate-cache-v1"):null;
 if(hotCacheChannel)hotCacheChannel.onmessage=event=>{const key=event.data?.key;if(typeof key==="string"){hotSeriesCache.delete(key);hotMetaCache.delete(key);hotEmaCache.delete(key)}};
 function invalidateHotCaches(key){hotSeriesCache.delete(key);hotMetaCache.delete(key);try{hotCacheChannel?.postMessage({key})}catch(_){}}
 const emit=(status,extra={})=>{try{onState({status,...extra})}catch(error){console.warn("[V14 Gate state]",error)}};
 const db=()=>{if(dbPromise)return dbPromise;dbPromise=new Promise((resolve,reject)=>{const request=indexedDB.open("vegas-v14-gate-cache",2);request.onupgradeneeded=()=>{const d=request.result;if(!d.objectStoreNames.contains("candles")){const s=d.createObjectStore("candles",{keyPath:["key","t"]});s.createIndex("series","key",{unique:false});}if(!d.objectStoreNames.contains("meta"))d.createObjectStore("meta",{keyPath:"key"});if(!d.objectStoreNames.contains("ema"))d.createObjectStore("ema",{keyPath:"key"});};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});return dbPromise;};
 async function request(path,params={},signal,priority="history"){
  diagnostics.restRequests++;
  const url=new URL(API+path);for(const [key,value] of Object.entries(params))if(value!==undefined&&value!==null)url.searchParams.set(key,String(value));
  const tf=Object.keys(WS_INTERVALS).find(label=>WS_INTERVALS[label]===params.interval);
  const key=params.contract&&tf?seriesKey(params.contract,tf):null;
  const result=await requestGateJSON(url.toString(),{signal,priority,seriesKey:key,shouldContinue:()=>!destroyed&&!isHidden()});
  if(!Array.isArray(result.rows))throw new Error("Gate API payload invalid");
  return result.rows;
 }
 async function retry(fn,attempts=1){let error;for(let i=0;i<attempts;i++){try{return await fn();}catch(e){error=e;if(i===attempts-1)break;await delay(Math.min(8000,500*2**i));}}throw error;}
 async function syncServerTime(){lastServerSyncAttemptAt=Date.now();const before=Date.now(),response=await fetch(API+"/api/v4/spot/time",{cache:"no-store"});if(!response.ok)throw new Error("Gate server time HTTP "+response.status);const json=await response.json(),raw=Number(json.server_time),time=raw>1e12?raw:raw*1000,after=Date.now();if(!Number.isFinite(time))throw new Error("Gate server time invalid");serverOffset=time-(before+after)/2;lastServerSyncAt=after;return serverOffset;}
 async function refreshServerTimeIfStale(){const now=Date.now();if(now-lastServerSyncAt>30*60*1000&&now-lastServerSyncAttemptAt>5*60*1000)await retry(syncServerTime);}
 async function replaceSeriesRows(key,rows){
  const d=await db();
  return new Promise((resolve,reject)=>{const tx=d.transaction("candles","readwrite"),store=tx.objectStore("candles"),index=store.index("series"),cursor=index.openCursor(IDBKeyRange.only(key));
   cursor.onsuccess=()=>{const item=cursor.result;if(item){item.delete();item.continue();return;}for(const row of rows)store.put({...row,key,source:row.source||"bucket-dedupe",sourceTime:Number(row.sourceTime)||0,updatedAt:Date.now()});};
   tx.oncomplete=()=>{invalidateHotCaches(key);resolve()};tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error("IndexedDB bucket dedupe aborted"));
  });
 }
 async function readSeries(key){
  const hot=getHotSeries(key);if(hot)return hot;
  const d=await db();return new Promise((resolve,reject)=>{const r=d.transaction("candles","readonly").objectStore("candles").index("series").getAll(IDBKeyRange.only(key));
   r.onsuccess=async()=>{try{
    const tf=key.slice(key.lastIndexOf(":")+1),raw=r.result.map(({t,o,h,l,c,v,q,sourceTime})=>({t,o,h,l,c,v,q,sourceTime})).sort((a,b)=>a.t-b.t);
    const rows=merge(tf,raw).map(({t,o,h,l,c,v,q,sourceTime,source})=>({t,o,h,l,c,v,q,sourceTime,source}));
    // Normalize legacy bucket duplicates in memory; never delete/rewrite a live series from a read path.
    setHotSeries(key,rows);resolve(rows);
   }catch(error){reject(error)}};
   r.onerror=()=>reject(r.error);
  });
 }
 async function countSeriesRows(key){
  return (await readSeries(key)).length;
 }
 async function readMeta(key){
  const hot=getHotMeta(key);if(hot!==undefined)return hot;
  const d=await db();return new Promise((resolve,reject)=>{const r=d.transaction("meta","readonly").objectStore("meta").get(key);r.onsuccess=()=>{const value=r.result||null;touchCache(hotMetaCache,key,value);resolve(value)};r.onerror=()=>reject(r.error);});
 }
 async function writeRows(key,rows,source,sourceTime=Date.now()+serverOffset){
  rows=merge(key.slice(key.lastIndexOf(":")+1),rows);if(!rows.length)return [];const d=await db();
  return new Promise((resolve,reject)=>{
   const tx=d.transaction(["candles","meta"],"readwrite"),store=tx.objectStore("candles"),meta=tx.objectStore("meta"),accepted=[];
   let remaining=rows.length,inserted=0,metaQueued=false;
   const updateMeta=()=>{
    if(remaining!==0||metaQueued)return;
    metaQueued=true;
    const countRequest=store.index("series").count(IDBKeyRange.only(key));
    countRequest.onsuccess=()=>{
     const getMeta=meta.get(key);
     getMeta.onsuccess=()=>{
      const oldMeta=getMeta.result||{},hasCount=Number.isFinite(Number(oldMeta.candleCount));
      const candleCount=hasCount?Number(oldMeta.candleCount)+inserted:countRequest.result||0;
      const newestTimestamp=Math.max(Number(oldMeta.newestTimestamp)||0,...rows.map(row=>row.t));
      const oldestTimestamp=Math.min(Number(oldMeta.oldestTimestamp)||Infinity,...rows.map(row=>row.t));
      meta.put({...oldMeta,key,updatedAt:Date.now(),lastSource:source,lastWriteCount:accepted.length,candleCount,newestTimestamp,oldestTimestamp:Number.isFinite(oldestTimestamp)?oldestTimestamp:null});
     };
    };
   };
   for(const row of rows){
    const get=store.get([key,row.t]);
    get.onsuccess=()=>{
     const old=get.result;
     if(!old||Number(old.sourceTime||0)<=sourceTime){
      if(!old)inserted++;
      const written={...row,sourceTime};
      store.put({...written,key,source,sourceTime,updatedAt:Date.now()});
      accepted.push(written);
     }
     remaining--;updateMeta();
    };
    get.onerror=()=>{try{tx.abort()}catch(_){}};
   }
   tx.oncomplete=()=>{invalidateHotCaches(key);resolve(accepted)};
   tx.onerror=()=>reject(tx.error);
   tx.onabort=()=>reject(tx.error||new Error("IndexedDB candle write aborted"));
  });
 }
 async function writeMeta(key,value){const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction("meta","readwrite"),store=tx.objectStore("meta"),request=store.get(key);request.onsuccess=()=>store.put({...request.result,...value,key});tx.oncomplete=()=>{hotMetaCache.delete(key);try{hotCacheChannel?.postMessage({key})}catch(_){}resolve()};tx.onerror=()=>reject(tx.error);});}
 async function markIncomplete(key){await writeMeta(key,{complete:false,integrityPending:true,checkedAt:Date.now()});}
 function scheduleRepairRetry(instrument,tf){
  const key=seriesKey(contractOf(instrument),tf);if(destroyed||isHidden()||retryTimers.has(key))return;
  const attempt=(retryAttempts.get(key)||0)+1;if(attempt>5){emit("repair-retry-exhausted",{symbol:instrument.symbol,timeframe:tf});return;}
  retryAttempts.set(key,attempt);const wait=Math.min(5*60*1000,15000*2**(attempt-1));
  const timer=setTimeout(()=>{retryTimers.delete(key);if(destroyed||isHidden())return;void repairSeries(instrument,tf).catch(()=>{});},wait);
  retryTimers.set(key,timer);emit("repair-retry-scheduled",{symbol:instrument.symbol,timeframe:tf,attempt,wait});
 }
 async function readEma(key){const d=await db();return new Promise((resolve,reject)=>{const r=d.transaction("ema","readonly").objectStore("ema").get(key);r.onsuccess=()=>resolve(r.result||null);r.onerror=()=>reject(r.error);});}
 async function writeEma(key,signature,values,closedCount,timestamps){const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction("ema","readwrite");tx.objectStore("ema").put({key,signature,values,closedCount,timestamps,emaBuildVersion:EMA_BUILD_VERSION,updatedAt:Date.now()});tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});}
 const hotEmaCache=new Map();
 function getHotEma(key,rows,tf,now=Date.now()+serverOffset){
  const entry=hotEmaCache.get(key);
  if(!entry||entry.timestamps.length!==rows.length||entry.timestamps.some((timestamp,index)=>timestamp!==rows[index].t)||
     entry.signature!==emaSourceSignature(closedRows(rows,tf,now))){hotEmaCache.delete(key);return null}
  hotEmaCache.delete(key);hotEmaCache.set(key,entry);return entry.values;
 }
 function getHotEmaForRollover(key,rows,tf,now=Date.now()+serverOffset){
  const entry=hotEmaCache.get(key);
  if(!entry||rows.length<2||entry.timestamps.length!==rows.length||entry.timestamps.some((timestamp,index)=>timestamp!==rows[index].t)||
     entry.signature!==emaSourceSignature(closedRows(rows.slice(0,-1),tf,now))){hotEmaCache.delete(key);return null}
  hotEmaCache.delete(key);hotEmaCache.set(key,entry);return entry.values;
 }
 function setHotEma(key,rows,values,tf,now=Date.now()+serverOffset){
  hotEmaCache.delete(key);
  hotEmaCache.set(key,{timestamps:rows.map(row=>row.t),signature:emaSourceSignature(closedRows(rows,tf,now)),values});
  while(hotEmaCache.size>8)hotEmaCache.delete(hotEmaCache.keys().next().value);
 }
 function emaCacheMatches(cached,rows,tf,now){
  const closed=closedRows(rows,tf,now),cachedValues=cached?.values||{},requiredLength=rows.length;
  const valuesLengthMismatch=Object.values(cachedValues).some(values=>!Array.isArray(values)||values.length!==requiredLength);
  const missingPeriods=EMA_DEFS.some(def=>!Array.isArray(cachedValues[String(def.period)]));
  const timestampMismatch=!Array.isArray(cached?.timestamps)||cached.timestamps.length!==rows.length||cached.timestamps.some((timestamp,index)=>timestamp!==rows[index].t);
  return rows.length>0&&gaps(rows,tf).length===0&&closed.length>=Math.min(...EMA_DEFS.map(def=>def.period))&&
   cached?.emaBuildVersion===EMA_BUILD_VERSION&&cached.signature===emaSourceSignature(closed)&&cached.closedCount===closed.length&&
   cached.values&&!valuesLengthMismatch&&!missingPeriods&&!timestampMismatch;
 }
 async function prepareEmaDisplay(key,rows,tf,token,revision,symbol,contract){
  const matches=()=>!destroyed&&token===selectionToken&&emaBuildVersion.get(key)===revision&&
   current.symbol===symbol&&current.contract===contract&&current.timeframe===tf;
  const currentRows=()=>activeKey===key&&Array.isArray(activeRows)?activeRows:rows;
  let targetRows=currentRows(),now=Date.now()+serverOffset;
  const displayReady=targetRows.length>0&&gaps(targetRows,tf).length===0&&closedRows(targetRows,tf,now).length>=Math.min(...EMA_DEFS.map(def=>def.period));
  if(!displayReady)return;
  let values=getHotEma(key,targetRows,tf,now);
  if(values){if(matches())view.setVegasEmaCandles(targetRows,values);return}
  const cached=await readEma(key).catch(()=>null);
  if(!matches())return;
  targetRows=currentRows();now=Date.now()+serverOffset;
  if(emaCacheMatches(cached,targetRows,tf,now)){
   values=cached.values;setHotEma(key,targetRows,values,tf,now);
   if(matches())view.setVegasEmaCandles(targetRows,values);
   return;
  }
  const computed=emaArrays(targetRows,tf,now);
  if(!matches())return;
  await writeEma(key,computed.signature,computed.values,computed.closed.length,computed.timestamps);
  if(!matches())return;
  targetRows=currentRows();now=Date.now()+serverOffset;
  if(computed.timestamps.length!==targetRows.length||computed.timestamps.some((timestamp,index)=>timestamp!==targetRows[index].t)||
     computed.signature!==emaSourceSignature(closedRows(targetRows,tf,now)))return;
  setHotEma(key,targetRows,computed.values,tf,now);
  view.setVegasEmaCandles(targetRows,computed.values);
  emit("ema-cache-background-ready",{symbol,timeframe:tf,count:targetRows.length,source:"rebuilt"});
 }
 async function applyView(rows,meta,verified,token=selectionToken,symbol=current.symbol,contract=current.contract,tf=current.timeframe){
  const matches=()=>token===selectionToken&&current.symbol===symbol&&current.contract===contract&&current.timeframe===tf;
  if(!matches())return false;
  const key=seriesKey(contract,tf),previousActiveKey=activeKey;rows=merge(tf,rows);
  activeKey=key;activeRows=rows;activeMeta=meta;activeVerified=verified;
  setHotSeries(key,rows);if(meta)touchCache(hotMetaCache,key,meta);
  const now=Date.now()+serverOffset,check=integrity(rows,tf,now),revision=(emaBuildVersion.get(key)||0)+1;
  emaBuildVersion.set(key,revision);
  // K-line cache is the first display source; EMA verification/rebuild never blocks it.
  view.setCandles(rows,{lastCandleEnd:rows.length?align(rows.at(-1).t*1000,tf)/1000+TF[tf]:null,captureCurrentViewport:previousActiveKey===key});
  if(previousActiveKey!==key)view.setVegasEmaCandles([],{},false);
  else view.setVegasEmaCandles(rows,null,true);
  view.setHistoryStatus(symbol,check.closedCount,Boolean(verified&&meta?.historyBoundaryReached),verified&&meta?.historyBoundaryReached?(check.closedCount>=676?"ready":"exchange-history-exhausted"):"incomplete",null,tf);
  void prepareEmaDisplay(key,rows,tf,token,revision,symbol,contract).catch(error=>emit("ema-cache-background-failed",{symbol,timeframe:tf,error:String(error)}));
  return true;
 }
 async function fetchLatest(contract,tf){
  const sourceTf=tf==="2H"?"1H":tf,rows=(await request("/api/v4/futures/usdt/candlesticks",{contract,interval:WS_INTERVALS[sourceTf],limit:PAGE,timezone:tf==="D"?"utc8":undefined},undefined,"latest")).map(normalize).filter(Boolean).sort((a,b)=>a.t-b.t);
  return tf==="2H"?aggregateGateTwoHourCandles(rows,Date.now()+serverOffset):rows;
 }
 async function fetchHistory(contract,tf,start,end){
  const sourceTf=tf==="2H"?"1H":tf,from=Math.floor(align(start,sourceTf)/1000),to=Math.floor(align(end,sourceTf)/1000);
  if(to<=from)return [];
  const rows=(await request("/api/v4/futures/usdt/candlesticks",{contract,interval:WS_INTERVALS[sourceTf],from,to,timezone:tf==="D"?"utc8":undefined})).map(normalize).filter(Boolean).sort((a,b)=>a.t-b.t);
  return tf==="2H"?aggregateGateTwoHourCandles(rows,Date.now()+serverOffset):rows;
 }
 async function probeHistoryBoundary(contract,tf,key,oldest,meta){
  const step=TF[tf],span=100*step,firstFrom=Math.max(0,oldest-span),firstTo=oldest-1;
  const secondTo=firstFrom-1,secondFrom=Math.max(0,secondTo-span+1);
  const first=firstTo>=firstFrom?await retry(()=>fetchHistory(contract,tf,firstFrom*1000,firstTo*1000)):[];
  const second=secondTo>=secondFrom?await retry(()=>fetchHistory(contract,tf,secondFrom*1000,secondTo*1000)):[];
  const recovered=merge(tf,first,second);
  if(recovered.length)return {rows:recovered};
  const probeWindows=[{from:firstFrom,to:firstTo},{from:secondFrom,to:secondTo}],previous=meta?.historyBoundaryCandidate,now=Date.now();
  const same=previous?.seriesKey===key&&previous?.timeframe===tf&&previous?.oldestTimestamp===oldest&&Array.isArray(previous.probeWindows)&&previous.probeWindows.length===2&&previous.probeWindows.every((window,index)=>window.from===probeWindows[index].from&&window.to===probeWindows[index].to);
  if(same&&Number.isFinite(previous.firstCheckedAt)&&now-previous.firstCheckedAt>=30000)return {proof:{version:2,seriesKey:key,timeframe:tf,oldestTimestamp:oldest,method:"gate-api-empty-multi-window-confirmed",firstVerifiedAt:previous.firstCheckedAt,verifiedAt:now,confirmationRounds:2,probeWindows,emptyWindows:2},status:"gate-api-empty-multi-window-confirmed"};
  return {candidate:{version:1,seriesKey:key,timeframe:tf,oldestTimestamp:oldest,firstCheckedAt:same?previous.firstCheckedAt:now,probeWindows},pending:true};
 }
 async function repairSeries(instrument,tf,{forceHistory=false,managed=false}={}){
  if(destroyed)throw new Error("controller destroyed");const key=seriesKey(contractOf(instrument),tf);
  if(repairing.has(key))return repairing.get(key);
  const job=withKlineSeriesLock(key,async()=>{
   const requestSelectionToken=selectionToken;await refreshServerTimeIfStale();const requestStartedAt=Date.now()+serverOffset;diagnostics.repairs++;
   let rows=await readSeries(key),meta=await readMeta(key);
   const latest=await retry(()=>fetchLatest(contractOf(instrument),tf));
   rows=merge(tf,rows,latest);if(latest.length){await writeRows(key,latest,"rest-latest",requestStartedAt);rows=await readSeries(key);lastBySeries.set(key,rows.at(-1)?.t??0);}
   if(current.symbol===instrument.symbol&&current.contract===contractOf(instrument)&&current.timeframe===tf){const liveMeta=await readMeta(key),liveCheck=integrity(rows,tf,Date.now()+serverOffset);await applyView(rows,liveMeta,Boolean(liveMeta?.historyBoundaryReached&&liveCheck.ok&&isValidHistoryBoundaryProof(liveMeta.historyBoundaryProof,{key,timeframe:tf,oldestTimestamp:rows[0]?.t??null,status:liveMeta.historyBoundaryStatus})),requestSelectionToken,instrument.symbol,contractOf(instrument),tf);}
   let pageCount=0,historyBoundaryProof=meta?.historyBoundaryProof||null,historyBoundaryStatus=meta?.historyBoundaryStatus||null,boundaryCandidate=meta?.historyBoundaryCandidate||null,boundaryPending=false;
   let historyBoundaryReached=meta?.historyBoundaryReached===true&&isValidHistoryBoundaryProof(historyBoundaryProof,{key,timeframe:tf,oldestTimestamp:rows[0]?.t??null,status:historyBoundaryStatus})&&!forceHistory;
   if(forceHistory){historyBoundaryProof=null;historyBoundaryStatus=null;boundaryCandidate=null;}
   let cursor=rows[0]?.t??Math.floor((Date.now()+serverOffset)/1000);
   if(!historyBoundaryReached){
    while(cursor>0&&pageCount<MAX_PAGES&&!isHidden()&&!destroyed){
     const start=Math.max(0,cursor*1000-historyWindow(tf)),page=await retry(()=>fetchHistory(contractOf(instrument),tf,start,cursor*1000));
     pageCount++;diagnostics.historyPages++;
     if(!page.length){
      const probe=await probeHistoryBoundary(contractOf(instrument),tf,key,cursor,meta);
      if(probe.rows?.length){rows=merge(tf,rows,probe.rows);cursor=rows[0].t;boundaryCandidate=null;meta={...meta,historyBoundaryCandidate:null};continue;}
      if(probe.proof){historyBoundaryReached=true;historyBoundaryProof=probe.proof;historyBoundaryStatus=probe.status;boundaryCandidate=null;break;}
      boundaryCandidate=probe.candidate;boundaryPending=true;break;
     }
     const older=page.filter(row=>row.t<cursor);
     if(!older.length){throw new Error("Gate 历史分页游标没有向前推进");}
     rows=merge(tf,rows,older);cursor=older[0].t;
     if(page.length<PAGE&&page[0].t*1000>start+TF[tf]*1000){
      const probe=await probeHistoryBoundary(contractOf(instrument),tf,key,cursor,meta);
      if(probe.rows?.length){rows=merge(tf,rows,probe.rows);cursor=rows[0].t;boundaryCandidate=null;meta={...meta,historyBoundaryCandidate:null};continue;}
      if(probe.proof){historyBoundaryReached=true;historyBoundaryProof=probe.proof;historyBoundaryStatus=probe.status;boundaryCandidate=null;break;}
      boundaryCandidate=probe.candidate;boundaryPending=true;break;
     }
     await delay(80);
    }
    
    if(pageCount>=MAX_PAGES&&!historyBoundaryReached)throw new Error("历史分页达到安全上限，未确认最早边界");
   }
   const missing=gaps(rows,tf);
   for(const gap of missing){
    let end=(gap.to+TF[tf])*1000,lower=gap.from*1000-TF[tf]*1000,attempt=0;
    while(end>lower&&attempt++<MAX_PAGES&&!isHidden()&&!destroyed){
     const page=await retry(()=>fetchHistory(contractOf(instrument),tf,Math.max(lower,end-historyWindow(tf)),end));
     if(!page.length)break;
     const older=page.filter(row=>row.t*1000<end);
     if(!older.length)break;
     rows=merge(tf,rows,older);const next=older[0].t*1000;if(next>=end)break;end=next;
    }
   }
   await writeRows(key,rows,"rest-repair",requestStartedAt);
   rows=await readSeries(key);lastBySeries.set(key,rows.at(-1)?.t??0);
   const result=integrity(rows,tf,Date.now()+serverOffset);
   const complete=result.ok&&historyBoundaryReached&&isValidHistoryBoundaryProof(historyBoundaryProof,{key,timeframe:tf,oldestTimestamp:rows[0]?.t??null,status:historyBoundaryStatus});
   const closed=closedRows(rows,tf,Date.now()+serverOffset);
   await writeMeta(key,{complete,historyBoundaryReached:complete,historyBoundaryProof:complete?historyBoundaryProof:null,historyBoundaryStatus:complete?historyBoundaryStatus:"not-yet-confirmed",historyBoundaryCandidate:boundaryCandidate,candleCount:rows.length,oldestTimestamp:rows[0]?.t??null,newestTimestamp:rows.at(-1)?.t??null,historyBarsAvailable:rows.length,closedCount:closed.length,emaReady:closed.length>=676,checkedAt:Date.now(),gapCount:result.gaps.length,misalignedCount:result.misaligned,latest:result.latest,expected:result.expected,lag:result.lag,pages:pageCount,integrityPending:false});
   if(!complete)throw new Error("完整性未通过：gap="+result.gaps.length+" misaligned="+result.misaligned+" lag="+result.lag+" pages="+pageCount+" historyBoundary="+historyBoundaryReached+(boundaryPending?"（历史边界等待第二轮确认）":""));
   const retryTimer=retryTimers.get(key);if(retryTimer){clearTimeout(retryTimer);retryTimers.delete(key);}retryAttempts.delete(key);
   if(current.symbol===instrument.symbol&&current.contract===contractOf(instrument)&&current.timeframe===tf){await applyView(rows,await readMeta(key),true,requestSelectionToken,instrument.symbol,contractOf(instrument),tf);emit("series-complete",{symbol:instrument.symbol,timeframe:tf,count:rows.length,historyBoundaryReached});}
   return rows;
  }).catch(error=>{diagnostics.repairFailures++;emit("repair-failed",{symbol:instrument.symbol,timeframe:tf,error:String(error)});if(!managed)scheduleRepairRetry(instrument,tf);throw error;}).finally(()=>repairing.delete(key));
  repairing.set(key,job);return job;
 }
 async function loadOlderHistory(){
  if(destroyed||isHidden()||!current.symbol||!current.contract||!LABELS.includes(current.timeframe))return {loaded:0,skipped:true};
  const {symbol,contract,timeframe:tf}=current,key=seriesKey(contract,tf),token=selectionToken;
  const instrument=instruments.find(item=>item.symbol===symbol&&contractOf(item)===contract);
  if(!instrument)return {loaded:0,skipped:true};
  const existing=olderHistoryLoads.get(key);if(existing)return existing;
  const job=withKlineSeriesLock(key,async()=>{
   if(destroyed||isHidden()||token!==selectionToken||current.symbol!==symbol||current.contract!==contract||current.timeframe!==tf)return {loaded:0,stale:true};
   const rows=await readSeries(key),oldest=rows[0]?.t;
   if(!Number.isFinite(oldest)||oldest<=0)return {loaded:0,empty:true};
   const meta=await readMeta(key);
   if(meta?.historyBoundaryReached&&isValidHistoryBoundaryProof(meta.historyBoundaryProof,{key,timeframe:tf,oldestTimestamp:oldest,status:meta.historyBoundaryStatus}))return {loaded:0,boundary:true};
   const start=Math.max(0,(oldest-PAGE*TF[tf])*1000),end=(oldest-1)*1000;
   const page=await retry(()=>fetchHistory(contract,tf,start,end));
   const older=page.filter(row=>row.t<oldest);
   if(!older.length){
    const probe=await probeHistoryBoundary(contract,tf,key,oldest,meta);
    if(probe.rows?.length){
     await writeRows(key,probe.rows,"rest-history-edge",Date.now()+serverOffset);
     const expanded=merge(tf,await readSeries(key),activeKey===key?activeRows:[]);
     if(token===selectionToken&&current.symbol===symbol&&current.contract===contract&&current.timeframe===tf)await applyView(expanded,await readMeta(key),false,token,symbol,contract,tf);
     emit("history-edge-loaded",{symbol,timeframe:tf,count:probe.rows.length,total:expanded.length});
     return {loaded:probe.rows.length,total:expanded.length};
    }
    if(probe.proof){
     const latestRows=await readSeries(key),check=integrity(latestRows,tf,Date.now()+serverOffset);
     await writeMeta(key,{historyBoundaryReached:true,historyBoundaryProof:probe.proof,historyBoundaryStatus:probe.status,complete:check.ok,candleCount:latestRows.length,oldestTimestamp:latestRows[0]?.t??null,newestTimestamp:latestRows.at(-1)?.t??null,checkedAt:Date.now()});
     emit("history-edge-exhausted",{symbol,timeframe:tf,oldestTimestamp:oldest});
     return {loaded:0,boundary:true};
    }
    await writeMeta(key,{historyBoundaryCandidate:probe.candidate||meta?.historyBoundaryCandidate||null,historyBoundaryReached:false,complete:false});
    emit("history-edge-pending",{symbol,timeframe:tf,oldestTimestamp:oldest});
    return {loaded:0,pending:true};
   }
   await writeRows(key,older,"rest-history-edge",Date.now()+serverOffset);
   const expanded=merge(tf,await readSeries(key),activeKey===key?activeRows:[]);
   if(token===selectionToken&&current.symbol===symbol&&current.contract===contract&&current.timeframe===tf){
    const nextMeta=await readMeta(key);
    await applyView(expanded,nextMeta,false,token,symbol,contract,tf);
   }
   emit("history-edge-loaded",{symbol,timeframe:tf,count:older.length,total:expanded.length,oldestTimestamp:expanded[0]?.t??null});
   return {loaded:older.length,total:expanded.length};
  }).finally(()=>{if(olderHistoryLoads.get(key)===job)olderHistoryLoads.delete(key);});
  olderHistoryLoads.set(key,job);return job;
 }
 async function select(symbol,contract,tf){
  if(!LABELS.includes(tf))return false;const instrument=instruments.find(item=>item.symbol===symbol&&contractOf(item)===contract);if(!instrument)return false;
  const token=++selectionToken;current={symbol,contract,timeframe:tf};const key=seriesKey(contract,tf);
  try{
   const [cached,meta]=await Promise.all([readSeries(key),readMeta(key)]);if(token!==selectionToken)return false;
   const quick=integrity(cached,tf,Date.now()+serverOffset),verified=Boolean(meta?.historyBoundaryReached&&quick.ok&&isValidHistoryBoundaryProof(meta.historyBoundaryProof,{key,timeframe:tf,oldestTimestamp:cached[0]?.t??null,status:meta.historyBoundaryStatus}));
   await applyView(cached,meta,verified,token,symbol,contract,tf);if(token!==selectionToken)return false;emit("cache-shown",{symbol,timeframe:tf,count:cached.length,verified});
   void repairSeries(instrument,tf).then(async rows=>{
    if(token!==selectionToken||current.symbol!==symbol||current.contract!==contract||current.timeframe!==tf)return;
    const latestMeta=await readMeta(key);await applyView(rows,latestMeta,Boolean(latestMeta?.historyBoundaryReached&&isValidHistoryBoundaryProof(latestMeta.historyBoundaryProof,{key,timeframe:tf,oldestTimestamp:rows[0]?.t??null,status:latestMeta.historyBoundaryStatus})),token,symbol,contract,tf);
   }).catch(error=>{if(token===selectionToken)emit("selection-repair-pending",{symbol,timeframe:tf,error:String(error)});});
   return true;
  }catch(error){if(token===selectionToken){const rows=await readSeries(key).catch(()=>[]);const meta=await readMeta(key).catch(()=>null);const quick=integrity(rows,tf,Date.now()+serverOffset),cachedVerified=Boolean(meta?.historyBoundaryReached&&quick.ok&&isValidHistoryBoundaryProof(meta.historyBoundaryProof,{key,timeframe:tf,oldestTimestamp:rows[0]?.t??null,status:meta.historyBoundaryStatus}));await applyView(rows,meta,cachedVerified,token,symbol,contract,tf);emit("selection-failed",{symbol,timeframe:tf,error:String(error)});}return false;}
 }
 async function ingestRealtimeNowUnlocked(contract,tf,incoming,streamMeta={}){
  if(destroyed||!LABELS.includes(tf)||!Array.isArray(incoming)||!incoming.length)return;
  const instrument=instruments.find(item=>contractOf(item)===contract);if(!instrument)return;
  const key=seriesKey(contract,tf);lastRealtimeAt.set(key,Date.now());let rows=merge(tf,incoming.map(normalize).filter(Boolean));if(!rows.length)return;
  diagnostics.wsCandles+=rows.length;
  let last=lastBySeries.get(key);
  if(last===undefined){const cached=await readSeries(key);last=cached.at(-1)?.t??0;lastBySeries.set(key,last);}
  let gap=false;for(const row of rows){if(last&&row.t>last+TF[tf])gap=true;if(row.t>last)last=row.t;}
  if(tf==="1H"){
   const sourceRows=merge("1H",await readSeries(seriesKey(contract,"1H")),rows).slice(-8);
   const derived=aggregateGateTwoHourCandles(sourceRows,Date.now()+serverOffset);
   if(derived.length)void ingestRealtime(contract,"2H",derived,{...streamMeta,derivedFrom:"1H"}).catch(error=>emit("two-hour-aggregation-failed",{symbol:instrument.symbol,timeframe:"2H",error:String(error)}));
  }
  const sourceTime=Number(streamMeta.pushTime)||Date.now()+serverOffset;
  lastBySeries.set(key,last);
  const activeToken=selectionToken;
  if(current.symbol===instrument.symbol&&current.contract===contract&&current.timeframe===tf){
   const merged=merge(tf,activeRows,rows);
   if(activeToken===selectionToken&&current.symbol===instrument.symbol&&current.contract===contract&&current.timeframe===tf){
    const previousRows=activeRows,previousLatest=previousRows.at(-1)?.t??0,latest=merged.at(-1)?.t??0;
    const candleRolled=latest>previousLatest,previousByTime=new Map(previousRows.map(row=>[row.t,row])),nowSeconds=(Date.now()+serverOffset)/1000;
    const closedCorrection=rows.some(row=>{const old=previousByTime.get(row.t);return row.t+TF[tf]<=nowSeconds&&(!old||["o","h","l","c","v","q"].some(field=>Number(old[field])!==Number(row[field])));});
    const previousEma=candleRolled?getHotEmaForRollover(key,previousRows,tf,Date.now()+serverOffset):null;
    activeKey=key;activeRows=merged;setHotSeries(key,merged);
    if(candleRolled||closedCorrection)emaBuildVersion.set(key,(emaBuildVersion.get(key)||0)+1);
    // Paint the exchange update before local persistence or background repair.
    view.setCandles(merged,{lastCandleEnd:merged.length?align(merged.at(-1).t*1000,tf)/1000+TF[tf]:null,captureCurrentViewport:true});
    if(candleRolled||closedCorrection){
     const now=Date.now()+serverOffset,computed=candleRolled&&previousEma?incrementalEmaArrays(previousRows,merged,tf,now,previousEma):emaArrays(merged,tf,now);
     setHotEma(key,merged,computed.values,tf,now);
     view.setVegasEmaCandles(merged,computed.values);
     void writeEma(key,computed.signature,computed.values,computed.closed.length,computed.timestamps).catch(error=>emit("realtime-ema-cache-write-failed",{symbol:instrument.symbol,timeframe:tf,error:String(error)}));
    }else{
     view.setVegasEmaCandles(merged,null,true);
    }
   }
  }
  // Persist asynchronously so IndexedDB latency cannot hold up the live chart or
  // serialize subsequent WebSocket messages behind a storage transaction.
  const persistence=writeRows(key,rows,"websocket",sourceTime).then(async accepted=>{if(activeKey===key){setHotSeries(key,activeRows);if(accepted.length<rows.length&&current.contract===contract&&current.timeframe===tf){const persisted=await readSeries(key),meta=await readMeta(key);if(activeKey===key)await applyView(persisted,meta,activeVerified,activeToken,instrument.symbol,contract,tf);}}}).catch(async error=>{
   await markIncomplete(key).catch(()=>{});
   emit("realtime-cache-write-failed",{symbol:instrument.symbol,timeframe:tf,error:String(error)});
   void repairSeries(instrument,tf).catch(repairError=>emit("realtime-cache-write-repair-failed",{symbol:instrument.symbol,timeframe:tf,error:String(repairError)}));
  });
  await persistence;
  if(gap){
   await markIncomplete(key);
   emit("realtime-gap",{symbol:instrument.symbol,timeframe:tf});
   void repairSeries(instrument,tf).then(()=>emit("realtime-gap-repaired",{symbol:instrument.symbol,timeframe:tf})).catch(error=>emit("realtime-gap-repair-failed",{symbol:instrument.symbol,timeframe:tf,error:String(error)}));
  }
 }
 async function ingestRealtimeNow(contract,tf,incoming,streamMeta={}){const key=seriesKey(contract,tf);return withKlineSeriesLock(key,()=>ingestRealtimeNowUnlocked(contract,tf,incoming,streamMeta));}
 function ingestRealtime(contract,tf,incoming,streamMeta={}){
  if(destroyed||!LABELS.includes(tf)||!Array.isArray(incoming)||!incoming.length)return Promise.resolve();
  const key=seriesKey(contract,tf),previous=ingestQueues.get(key)||Promise.resolve();
  const job=previous.catch(()=>{}).then(()=>ingestRealtimeNow(contract,tf,incoming,streamMeta));
  ingestQueues.set(key,job);
  return job.finally(()=>{if(ingestQueues.get(key)===job)ingestQueues.delete(key);});
 }
 async function resyncLatestUnlocked(){
  const item=instruments.find(x=>x.symbol===current.symbol),tf=current.timeframe;
  if(!item||!tf||destroyed)return null;
  const key=seriesKey(contractOf(item),tf),token=selectionToken;
  await refreshServerTimeIfStale();
  const requestStartedAt=Date.now()+serverOffset;
  const latest=await retry(()=>fetchLatest(contractOf(item),tf));
  if(latest.length)await writeRows(key,latest,"rest-resync-latest",requestStartedAt);
  const rows=await readSeries(key),meta=await readMeta(key);
  lastBySeries.set(key,rows.at(-1)?.t??0);
  const check=integrity(rows,tf,Date.now()+serverOffset);
  const proofValid=Boolean(meta?.historyBoundaryReached&&isValidHistoryBoundaryProof(meta.historyBoundaryProof,{key,timeframe:tf,oldestTimestamp:rows[0]?.t??null,status:meta.historyBoundaryStatus}));
  if(token===selectionToken&&current.symbol===item.symbol&&current.contract===contractOf(item)&&current.timeframe===tf){
   await applyView(rows,meta,proofValid&&check.ok,token,item.symbol,contractOf(item),tf);
  }
  const needsRepair=!check.ok||!proofValid;
  if(needsRepair)emit("latest-resync-repair-needed",{symbol:item.symbol,timeframe:tf,gaps:check.gaps.length,misaligned:check.misaligned,latest:check.latest,expected:check.expected,historyProof:proofValid});
  return {symbol:item.symbol,timeframe:tf,needsRepair,count:rows.length};
 }
 async function resyncLatest(){
  const item=instruments.find(x=>x.symbol===current.symbol),tf=current.timeframe;
  if(!item||!tf||destroyed)return null;
  const key=seriesKey(contractOf(item),tf);
  // fetchLatest is performed inside the locked latest-only resync routine.
  return withKlineSeriesLock(key,()=>resyncLatestUnlocked());
 }
 async function resyncAllLatestUnlocked(){
  if(destroyed||isHidden())return [];
  await refreshServerTimeIfStale();
  const results=[];
  let batch=[];
  for(const item of instruments){
   for(const tf of LABELS){
    if(destroyed||isHidden())return results;
    const key=seriesKey(contractOf(item),tf);
    batch.push(withKlineSeriesLock(key,async()=>{
     const token=selectionToken,startedAt=Date.now()+serverOffset;
     const latest=await retry(()=>fetchLatest(contractOf(item),tf));
     if(latest.length)await writeRows(key,latest,"rest-resync-all",startedAt);
     const rows=await readSeries(key),meta=await readMeta(key);
     lastBySeries.set(key,rows.at(-1)?.t??0);
     const check=integrity(rows,tf,Date.now()+serverOffset);
     if(token===selectionToken&&current.symbol===item.symbol&&current.contract===contractOf(item)&&current.timeframe===tf){
      const proofValid=Boolean(meta?.historyBoundaryReached&&isValidHistoryBoundaryProof(meta.historyBoundaryProof,{key,timeframe:tf,oldestTimestamp:rows[0]?.t??null,status:meta.historyBoundaryStatus}));
      await applyView(rows,meta,proofValid&&check.ok,token,item.symbol,contractOf(item),tf);
     }
     return {symbol:item.symbol,timeframe:tf,needsRepair:!check.ok,gaps:check.gaps.length,misaligned:check.misaligned,latest:check.latest,expected:check.expected};
    }).catch(error=>({symbol:item.symbol,timeframe:tf,error:String(error),needsRepair:true})));
    if(batch.length===3){
     const completed=await Promise.all(batch);results.push(...completed);batch=[];
     for(const result of completed){if(result.needsRepair){const itemRef=instruments.find(value=>value.symbol===result.symbol);if(itemRef)void repairSeries(itemRef,result.timeframe).catch(error=>emit("all-series-resync-repair-failed",{symbol:result.symbol,timeframe:result.timeframe,error:String(error)}));}}
     await delay(100);
    }
   }
  }
  if(batch.length){
   const completed=await Promise.all(batch);results.push(...completed);
   for(const result of completed){if(result.needsRepair){const itemRef=instruments.find(value=>value.symbol===result.symbol);if(itemRef)void repairSeries(itemRef,result.timeframe).catch(error=>emit("all-series-resync-repair-failed",{symbol:result.symbol,timeframe:result.timeframe,error:String(error)}));}}
  }
  emit("all-series-latest-resync-complete",{series:results.length,needsRepair:results.filter(item=>item.needsRepair).length,failed:results.filter(item=>item.error).length});
  return results;
 }
 async function resyncAllLatest(){
  if(allSeriesResyncPromise)return allSeriesResyncPromise;
  const job=resyncAllLatestUnlocked().finally(()=>{if(allSeriesResyncPromise===job)allSeriesResyncPromise=null;});
  allSeriesResyncPromise=job;
  return job;
 }
 function repairUniverse(options={skipActive:true,instruments}){
  if(universeRepairPromise){if(options.skipActive===false)universeRepairAgain=options;return universeRepairPromise;}
  const job=(async()=>{let next=options;do{for(const item of next.instruments||instruments){for(const tf of LABELS){if(destroyed||isHidden())return;if(next.skipActive!==false&&item.symbol===current.symbol&&tf===current.timeframe)continue;try{await repairSeries(item,tf);}catch(error){console.warn("[V13 Gate background repair]",item.symbol,tf,error);}await delay(120);}}next=universeRepairAgain;universeRepairAgain=null;}while(next&&!destroyed&&!isHidden());})().finally(()=>{if(universeRepairPromise===job)universeRepairPromise=null;});
  universeRepairPromise=job;return job;
 }
 async function exportDiagnostics(){const entries=[];for(const item of instruments)for(const tf of LABELS){const key=seriesKey(contractOf(item),tf),[rows,meta]=await Promise.all([readSeries(key),readMeta(key)]);entries.push({symbol:item.symbol,contract:contractOf(item),timeframe:tf,count:rows.length,integrity:integrity(rows,tf,Date.now()+serverOffset),meta});}return {source:"Gate USDT-FUTURES",serverOffset,diagnostics,series:entries};}
 async function isSeriesComplete(instrument,tf){
  if(!LABELS.includes(tf))return false;
  const key=seriesKey(contractOf(instrument),tf),[meta,count]=await Promise.all([readMeta(key),countSeriesRows(key)]);
  return count>0&&meta?.complete===true&&meta?.historyBoundaryReached===true&&meta.candleCount===count&&
   isValidHistoryBoundaryProof(meta.historyBoundaryProof,{key,timeframe:tf,oldestTimestamp:meta.oldestTimestamp,status:meta.historyBoundaryStatus});
 }
 function startRealtimeWatchdog(){
  if(realtimeWatchdogTimer!==null)return;
  const now=Date.now();
  for(const item of instruments)for(const tf of LABELS){const key=seriesKey(contractOf(item),tf);if(!lastRealtimeAt.has(key))lastRealtimeAt.set(key,now);}
  realtimeWatchdogTimer=setInterval(()=>{
   if(destroyed||isHidden()||globalThis.navigator?.onLine===false)return;
   const currentTime=Date.now();
   for(const item of instruments)for(const tf of LABELS){
    const key=seriesKey(contractOf(item),tf),last=lastRealtimeAt.get(key)||currentTime;
    if(currentTime-last<300000||watchdogInFlight.has(key))continue;
    watchdogInFlight.add(key);lastRealtimeAt.set(key,currentTime);
    void repairSeries(item,tf).then(()=>lastRealtimeAt.set(key,Date.now())).catch(error=>emit("realtime-watchdog-repair-failed",{symbol:item.symbol,timeframe:tf,error:String(error)})).finally(()=>watchdogInFlight.delete(key));
   }
  },60000);
 }
 async function initialize(){try{await syncServerTime();initialized=true;startRealtimeWatchdog();return true;}catch(error){initialized=true;startRealtimeWatchdog();emit("server-time-unavailable",{error:String(error)});return false;}}
 function destroy(){destroyed=true;selectionToken++;if(realtimeWatchdogTimer!==null){clearInterval(realtimeWatchdogTimer);realtimeWatchdogTimer=null;}for(const timer of retryTimers.values())clearTimeout(timer);retryTimers.clear();for(const job of repairing.values())void job.catch(()=>{});hotCacheChannel?.close();hotSeriesCache.clear();hotMetaCache.clear();hotEmaCache.clear();}
 return Object.freeze({initialize,select,loadOlderHistory,ingestRealtime,resyncLatest,resyncAllLatest,repairUniverse,repairSeries,isSeriesComplete,exportDiagnostics,destroy,get state(){return Object.freeze({...current,serverOffset,rows:activeRows.length,verified:activeVerified});},get serverOffset(){return serverOffset;},get maintenanceState(){const running=repairing.size>0||ingestQueues.size>0||Boolean(universeRepairPromise)||watchdogInFlight.size>0;return Object.freeze({known:true,backfillRunning:!initialized||running,backfillRetryPending:retryTimers.size>0,maintenanceRunning:running,maintenancePending:false,maintenanceSuspended:isHidden(),destroyed});}});
}
export { LABELS as GATE_TIMEFRAMES, WS_INTERVALS as GATE_WS_INTERVALS, TF as GATE_TIMEFRAME_SECONDS, seriesKey as gateSeriesKey, normalize as normalizeGateCandle, gaps as findGateCandleGaps, aligned as countMisalignedGateCandles, expected as expectedGateCandleStart, align as alignGateCandleBoundary, integrity as checkGateSeriesIntegrity, closedRows as getClosedGateCandles, emaArrays as buildGateEmaArrays, merge as dedupeGateCandleBuckets };
