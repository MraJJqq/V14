export function createV14MaintenanceCoordinator({controller,backfill,isHidden=()=>false}={}){
 if(!controller||!backfill)throw new TypeError("V14 maintenance requires controller and backfill");
 let started=false,stopped=false;
 async function start(){if(stopped||isHidden())return false;if(started)return true;started=true;try{return await backfill.start()}catch(error){started=false;throw error;}}
 function suspend(){if(stopped)return;backfill.suspend();}
 async function resume(){if(stopped||isHidden())return false;if(!started)return start();void (controller.resyncAllLatest?.()||controller.resyncLatest())?.catch?.(()=>{});return backfill.resume();}
 function destroy(){if(stopped)return;stopped=true;backfill.destroy();}
 return Object.freeze({start,suspend,resume,destroy,get state(){return Object.freeze({started,stopped,backfill:backfill.state});}});
}
