const DEFAULT_RETRY_DELAYS=Object.freeze([1000,2000,4000,8000]);
const keyOf=(symbol,timeframe)=>String(symbol)+"|"+String(timeframe);

/**
 * Small event-driven recovery coordinator shared by the page runtime.
 * It never creates transports or changes market data; it retries existing,
 * idempotent controller/backfill operations only.
 */
export function createRuntimeRecoverySupervisor({
 isHidden=()=>false,
 onState=()=>{},
 delayImpl=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
 now=()=>Date.now(),
 retryDelays=DEFAULT_RETRY_DELAYS,
 repairCooldownMs=30000
}={}){
 const startupInFlight=new Map(),startupReady=new Set(),repairInFlight=new Map(),repairAttemptAt=new Map();
 let destroyed=false;
 const emit=(status,extra={})=>{try{onState({status,...extra})}catch{}};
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
     if(result!==false){startupReady.add(id);emit("startup-recovered",{module:id,attempt});return true;}
     throw new Error("startup task reported not-ready");
    }catch(error){
     emit("startup-retry",{module:id,attempt,maxAttempts,error:String(error?.message||error)});
     if(attempt===maxAttempts)return false;
     await delayImpl(Math.max(0,Number(delays[attempt-1])||0));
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
  if(last!==undefined){const remaining=repairCooldownMs-(now()-last);if(remaining>0){emit("repair-cooldown",{symbol,timeframe,remaining,reason});return false;}}
  repairAttemptAt.set(key,now());
  const job=Promise.resolve().then(repair).then(result=>{
   emit("repair-complete",{symbol,timeframe,reason});
   return result===undefined?true:result;
  }).catch(error=>{
   emit("repair-failed",{symbol,timeframe,reason,error:String(error?.message||error)});
   return false;
  }).finally(()=>repairInFlight.delete(key));
  repairInFlight.set(key,job);
  return job;
 }
 function destroy(){destroyed=true;startupInFlight.clear();repairInFlight.clear();}
 return Object.freeze({
  runStartup,requestRepair,destroy,
  get state(){return Object.freeze({destroyed,startupReady:[...startupReady],startupInFlight:startupInFlight.size,repairInFlight:repairInFlight.size,repairCooldowns:repairAttemptAt.size});}
 });
}
