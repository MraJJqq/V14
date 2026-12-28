import { GATE_TIMEFRAMES } from "./gate-kline-controller.js";
const DB_NAME="vegas-v14-backfill-tasks",DB_VERSION=1,STORE="tasks",LIFECYCLE_KEY="vegas-v14-backfill-lifecycle";
const keyOf=(contract,timeframe)=>"gate-usdt:"+contract+":"+timeframe;
const waitMs=attempt=>Math.min(300000,15000*2**Math.min(5,Math.max(0,attempt-1)));
export function createV14BackfillSystem({controller,instruments=[],isHidden=()=>false,onState=()=>{}}={}){
 if(!controller||!Array.isArray(instruments))throw new TypeError("V14 backfill requires a controller and instrument list");
 let dbPromise=null,paused=true,stopped=false,running=false,runPromise=null,retryTimer=null;
 const emit=state=>{try{onState(state)}catch{}};
 function openDB(){
  if(dbPromise)return dbPromise;
  dbPromise=new Promise((resolve,reject)=>{
   if(!("indexedDB" in globalThis)){reject(new Error("IndexedDB unavailable for V14 backfill task persistence"));return;}
   const request=indexedDB.open(DB_NAME,DB_VERSION);
   request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains(STORE))request.result.createObjectStore(STORE,{keyPath:"id"});};
   request.onsuccess=()=>{request.result.onversionchange=()=>request.result.close();resolve(request.result);};
   request.onerror=()=>reject(request.error||new Error("V14 backfill database open failed"));
   request.onblocked=()=>reject(new Error("V14 backfill database upgrade blocked"));
  }).catch(error=>{dbPromise=null;throw error;});
  return dbPromise;
 }
 async function readAll(){
  const d=await openDB();
  return new Promise((resolve,reject)=>{const request=d.transaction(STORE,"readonly").objectStore(STORE).getAll();request.onsuccess=()=>resolve(request.result||[]);request.onerror=()=>reject(request.error);});
 }
 async function writeTask(task){
  const d=await openDB();
  return new Promise((resolve,reject)=>{const tx=d.transaction(STORE,"readwrite");tx.objectStore(STORE).put({...task,updatedAt:Date.now()});tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error||new Error("V14 backfill task write failed"));});
 }
 const ownerId=globalThis.crypto?.randomUUID?.()||("backfill-"+Date.now()+"-"+Math.random().toString(36).slice(2));
 async function ensurePendingTask(task){
  const d=await openDB();
  return new Promise((resolve,reject)=>{
   const tx=d.transaction(STORE,"readwrite"),store=tx.objectStore(STORE),request=store.get(task.id);
   request.onsuccess=()=>{
    const current=request.result,now=Date.now();
    if(!current||current.status==="completed"||(current.status==="running"&&Number(current.leaseUntil||0)<=now))store.put({...task,status:"pending",ownerId:null,leaseUntil:0,updatedAt:now});
   };
   request.onerror=()=>{try{tx.abort()}catch(_){}};
   tx.oncomplete=resolve;
   tx.onerror=tx.onabort=()=>reject(tx.error||new Error("V14 backfill task ensure failed"));
  });
 }
 async function finishOwnedTask(task){
  const d=await openDB();
  return new Promise((resolve,reject)=>{
   const tx=d.transaction(STORE,"readwrite"),store=tx.objectStore(STORE),request=store.get(task.id);
   let saved=false;
   request.onsuccess=()=>{const current=request.result;if(current?.status==="running"&&current.ownerId===ownerId){store.put({...task,updatedAt:Date.now()});saved=true;}};
   request.onerror=()=>{try{tx.abort()}catch(_){}};
   tx.oncomplete=()=>resolve(saved);
   tx.onerror=tx.onabort=()=>reject(tx.error||new Error("V14 backfill task completion failed"));
  });
 }
 async function claimTask(id,now){
  const d=await openDB();
  return new Promise((resolve,reject)=>{
   const tx=d.transaction(STORE,"readwrite"),store=tx.objectStore(STORE),request=store.get(id);
   let claimed=null;
   request.onsuccess=()=>{
    const task=request.result;
    if(!task||task.status==="completed"||(task.nextRetryAt||0)>now||(task.status==="running"&&Number(task.leaseUntil||0)>now&&task.ownerId!==ownerId))return;
    claimed={...task,status:"running",ownerId,startedAt:now,leaseUntil:now+120000,updatedAt:now};
    store.put(claimed);
   };
   request.onerror=()=>{try{tx.abort()}catch(_){}};
   tx.oncomplete=()=>resolve(claimed);
   tx.onerror=tx.onabort=()=>reject(tx.error||new Error("V14 backfill task claim failed"));
  });
 }
 async function renewTask(id){
  const d=await openDB();
  return new Promise((resolve,reject)=>{
   const tx=d.transaction(STORE,"readwrite"),store=tx.objectStore(STORE),request=store.get(id);
   let renewed=false;
   request.onsuccess=()=>{const task=request.result;if(task?.status==="running"&&task.ownerId===ownerId){store.put({...task,leaseUntil:Date.now()+120000,updatedAt:Date.now()});renewed=true;}};
   request.onerror=()=>{try{tx.abort()}catch(_){}};
   tx.oncomplete=()=>resolve(renewed);
   tx.onerror=tx.onabort=()=>reject(tx.error||new Error("V14 backfill lease renewal failed"));
  });
 }
 async function ensureTasks(){
  const previous=new Map((await readAll()).map(task=>[task.id,task]));
  for(const instrument of instruments)for(const timeframe of GATE_TIMEFRAMES){
   const id=keyOf(instrument.gateContract||instrument.contract,timeframe),old=previous.get(id);
   const complete=await controller.isSeriesComplete(instrument,timeframe).catch(()=>false);
   if(complete){if(old?.status!=="completed")await writeTask({id,symbol:instrument.symbol,contract:instrument.gateContract||instrument.contract,timeframe,status:"completed",attempt:0,nextRetryAt:0,lastError:null});}
   else await ensurePendingTask({id,symbol:instrument.symbol,contract:instrument.gateContract||instrument.contract,timeframe,attempt:0,nextRetryAt:0,lastError:null});
  }
 }
 function readLifecycleMarker(){try{return JSON.parse(localStorage.getItem(LIFECYCLE_KEY)||"null")}catch{return null}}
 function writeLifecycleMarker(value){try{localStorage.setItem(LIFECYCLE_KEY,JSON.stringify(value))}catch{}}
 async function recoverInterruptedLifecycle(){
  const marker=readLifecycleMarker();
  if(!marker||!Number.isFinite(marker.backgroundAt))return false;
  writeLifecycleMarker({...marker,backgroundAt:null,foregroundAt:Date.now()});
  emit({status:"backfill-resume-window",from:marker.backgroundAt,to:Date.now(),requeued:0});
  return true;
 }
 function clearRetry(){if(retryTimer!==null){clearTimeout(retryTimer);retryTimer=null;}}
 function scheduleRetry(at){
  clearRetry();if(paused||stopped||isHidden())return;
  retryTimer=setTimeout(()=>{retryTimer=null;void runQueue();},Math.max(0,at-Date.now()));
 }
 async function runQueue(){
  if(running)return runPromise;
  if(paused||stopped||isHidden())return false;
  running=true;
  runPromise=(async()=>{
   while(!paused&&!stopped&&!isHidden()){
    const tasks=await readAll(),pending=tasks.filter(task=>task.status!=="completed").sort((a,b)=>(a.nextRetryAt||0)-(b.nextRetryAt||0)||String(a.id).localeCompare(String(b.id)));
    if(!pending.length){emit({status:"backfill-complete",total:tasks.length,completed:tasks.length});return true;}
    const now=Date.now(),task=pending.find(item=>(item.status!=="running"||Number(item.leaseUntil||0)<=now)&&(item.nextRetryAt||0)<=now);
    if(!task){scheduleRetry(Math.min(...pending.map(item=>Math.max(item.nextRetryAt||0,item.status==="running"?(item.leaseUntil||now+1000):0))));return false;}
    const instrument=instruments.find(item=>item.symbol===task.symbol);
    if(!instrument){await writeTask({...task,status:"failed",lastError:"instrument-not-found",nextRetryAt:now+300000});continue;}
    const claimed=await claimTask(task.id,now);if(!claimed){await new Promise(resolve=>setTimeout(resolve,100));continue;}
    const leaseTimer=setInterval(()=>{void renewTask(task.id).catch(()=>{});},30000);
    emit({status:"backfill-series-started",symbol:task.symbol,timeframe:task.timeframe});
    try{
     await controller.repairSeries(instrument,task.timeframe,{managed:true});
     const complete=await controller.isSeriesComplete(instrument,task.timeframe);
     if(!complete)throw new Error("series completion proof not persisted");
     await finishOwnedTask({...claimed,status:"completed",ownerId:null,leaseUntil:0,attempt:0,nextRetryAt:0,lastError:null,completedAt:Date.now()});
     emit({status:"backfill-series-completed",symbol:task.symbol,timeframe:task.timeframe});
    }catch(error){
     const attempt=(Number(task.attempt)||0)+1,nextRetryAt=Date.now()+waitMs(attempt);
     await finishOwnedTask({...claimed,status:"pending",ownerId:null,leaseUntil:0,attempt,nextRetryAt,lastError:String(error?.message||error)});
     emit({status:"backfill-series-retry",symbol:task.symbol,timeframe:task.timeframe,attempt,nextRetryAt,error:String(error?.message||error)});
    }finally{clearInterval(leaseTimer);}
   }
   return false;
  })().finally(()=>{running=false;runPromise=null;});
  return runPromise;
 }
 async function start(){
  if(stopped||isHidden())return false;
  paused=false;await ensureTasks();await recoverInterruptedLifecycle();return runQueue();
 }
 function suspend(){if(stopped)return;paused=true;clearRetry();const marker=readLifecycleMarker()||{};writeLifecycleMarker({...marker,backgroundAt:Number.isFinite(marker.backgroundAt)?marker.backgroundAt:Date.now(),backgroundRecordedAt:Date.now()});emit({status:"backfill-paused"});}
 async function resume(){if(stopped||isHidden())return false;paused=false;const interrupted=await recoverInterruptedLifecycle();if(interrupted)await ensureTasks();return runQueue();}
 async function requestRepair(symbol,timeframe,{signal}={}) {
  const instrument=instruments.find(item=>item.symbol===symbol);
  if(!instrument||!GATE_TIMEFRAMES.includes(timeframe))throw new TypeError("Unsupported V14 backfill target");
  const abortError=()=>{const error=new Error("Backfill repair waiter aborted");error.name="AbortError";return error;};
  if(signal?.aborted)throw abortError();
  const id=keyOf(instrument.gateContract||instrument.contract,timeframe);
  const old=(await readAll()).find(task=>task.id===id)||{};
  const alreadyComplete=old.status==="completed"&&await controller.isSeriesComplete(instrument,timeframe).catch(()=>false);
  if(alreadyComplete)return true;
  // Preserve an existing pending task's retry count and nextRetryAt. A recovery
  // waiter must not reset the queue's own backoff on every manager retry.
  if(!old.id||old.status==="completed"||old.status==="failed") {
   await writeTask({...old,id,symbol,contract:instrument.gateContract||instrument.contract,timeframe,status:"pending",attempt:0,nextRetryAt:0,lastError:null});
  }
  if(paused||stopped)throw new Error("V14 backfill queue is not active");
  const queueRun=runQueue();
  if(signal) {
   let onAbort;
   const aborted=new Promise((_,reject)=>{onAbort=()=>reject(abortError());signal.addEventListener("abort",onAbort,{once:true});if(signal.aborted)onAbort();});
   try{await Promise.race([queueRun,aborted]);}
   finally{signal.removeEventListener("abort",onAbort);}
  } else await runQueue();
  // Wait for this exact persisted task, not merely for runQueue() to return:
  // runQueue may return while another task is active or this task is backoff-pending.
  while(true) {
   if(signal?.aborted)throw abortError();
   if(stopped)throw new Error("V14 backfill queue stopped before repair completed");
   const task=(await readAll()).find(item=>item.id===id);
   if(task?.status==="completed") {
    const complete=await controller.isSeriesComplete(instrument,timeframe).catch(()=>false);
    if(complete)return true;
    throw new Error("Backfill task completed without verified series coverage");
   }
   if(task?.status==="failed")throw new Error(task.lastError||"Backfill task failed");
   if(!paused&&!stopped&&!isHidden())void runQueue();
   await new Promise(resolve=>setTimeout(resolve,250));
  }
 }
 async function exportDiagnostics(){const tasks=await readAll(),counts={pending:0,running:0,completed:0,failed:0};for(const task of tasks)counts[task.status]=(counts[task.status]||0)+1;return {database:DB_NAME,total:tasks.length,counts,tasks};}
 function destroy(){if(stopped)return;if(!paused){const marker=readLifecycleMarker()||{};writeLifecycleMarker({...marker,backgroundAt:Number.isFinite(marker.backgroundAt)?marker.backgroundAt:Date.now(),backgroundRecordedAt:Date.now()});}stopped=true;paused=true;clearRetry();if(dbPromise)void dbPromise.then(d=>d.close()).catch(()=>{});}
 return Object.freeze({start,suspend,resume,requestRepair,exportDiagnostics,destroy,get state(){return Object.freeze({running,paused,stopped,retryPending:retryTimer!==null});}});
}
