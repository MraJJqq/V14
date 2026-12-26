const DEFAULT_RETRY_DELAYS=Object.freeze([1000,2000,4000,8000]);
const keyOf=(symbol,timeframe)=>String(symbol)+"|"+String(timeframe);

/**
 * Event-driven recovery coordinator for existing, idempotent controller/backfill
 * operations. It does not create transports or alter market-data calculations.
 */
export function createRuntimeRecoverySupervisor({
 isHidden=()=>false,
 onState=()=>{},
 delayImpl=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
 now=()=>Date.now(),
 retryDelays=DEFAULT_RETRY_DELAYS,
 repairCooldownMs=30000
}={}){
 const startupInFlight=new Map(),startupReady=new Set();
 const repairInFlight=new Map(),repairAttemptAt=new Map(),repairControllers=new Map();
 let destroyed=false;
 const emit=(status,extra={})=>{if(destroyed)return;try{onState({status,...extra})}catch{}};
 const wait=ms=>delayImpl(Math.max(0,Number(ms)||0));

 async function runStartup(name,task){
  const id=String(name||"startup");
  if(destroyed||isHidden())return false;
  if(startupReady.has(id))return true;
  if(startupInFlight.has(id))return startupInFlight.get(id);
  if(typeof task!=="function")throw new TypeError("startup task must be a function");
  const job=(async()=>{
   const delays=Array.isArray(retryDelays)?retryDelays:[];
   const maxAttempts=delays.length+1;
   for(let attempt=1;attempt<=maxAttempts;attempt++){
    if(destroyed||isHidden())return false;
    try{
     const result=await task();
     if(destroyed)return false;
     if(result!==false){startupReady.add(id);emit("startup-recovered",{module:id,attempt});return true;}
     throw new Error("startup task reported not-ready");
    }catch(error){
     if(destroyed)return false;
     emit("startup-retry",{module:id,attempt,maxAttempts,error:String(error?.message||error)});
     if(attempt===maxAttempts)return false;
     await wait(delays[attempt-1]);
    }
   }
   return false;
  })().finally(()=>startupInFlight.delete(id));
  startupInFlight.set(id,job);
  return job;
 }

 async function requestRepair(symbol,timeframe,repair,reason="runtime-recovery"){
  if(destroyed||isHidden()||typeof repair!=="function")return false;
  const key=keyOf(symbol,timeframe);
  if(repairInFlight.has(key))return repairInFlight.get(key);
  const last=repairAttemptAt.get(key);
  if(last!==undefined){
   const remaining=repairCooldownMs-(now()-last);
   if(remaining>0){emit("repair-cooldown",{symbol,timeframe,remaining,reason});return false;}
  }
  repairAttemptAt.set(key,now());
  const controller=new AbortController();
  repairControllers.set(key,controller);
  const delays=Array.isArray(retryDelays)?retryDelays:[];
  const waitUntilVisible=async()=>{
   while(!destroyed&&!controller.signal.aborted&&isHidden())await wait(1000);
   return !destroyed&&!controller.signal.aborted;
  };
  const job=(async()=>{
   const maxAttempts=delays.length+1;
   for(let attempt=1;attempt<=maxAttempts;attempt++){
    if(destroyed||controller.signal.aborted)return false;
    if(!await waitUntilVisible())return false;
    try{
     const result=await repair(controller.signal);
     if(destroyed||controller.signal.aborted)return false;
     if(result!==false){
      emit("repair-complete",{symbol,timeframe,reason,attempt});
      return true;
     }
     throw new Error("repair task reported not-complete");
    }catch(error){
     if(destroyed||controller.signal.aborted)return false;
     emit("repair-failed",{symbol,timeframe,reason,attempt,error:String(error?.message||error)});
     if(attempt===maxAttempts){
      emit("repair-exhausted",{symbol,timeframe,reason,attempts:maxAttempts});
      return false;
     }
     emit("repair-retry",{symbol,timeframe,reason,attempt,nextAttempt:attempt+1,delay:delays[attempt-1]});
     await wait(delays[attempt-1]);
    }
   }
   return false;
  })().finally(()=>{
   if(repairInFlight.get(key)===job)repairInFlight.delete(key);
   if(repairControllers.get(key)===controller)repairControllers.delete(key);
  });
  repairInFlight.set(key,job);
  return job;
 }

 function destroy(){
  if(destroyed)return;
  destroyed=true;
  for(const controller of repairControllers.values())controller.abort();
  repairControllers.clear();
  startupInFlight.clear();
  repairInFlight.clear();
 }
 return Object.freeze({
  runStartup,requestRepair,destroy,
  get state(){return Object.freeze({destroyed,startupReady:[...startupReady],startupInFlight:startupInFlight.size,repairInFlight:repairInFlight.size,repairCooldowns:repairAttemptAt.size});}
 });
}
