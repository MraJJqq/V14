import test from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { createV14BackfillSystem } from "../kline/v14-backfill-system.js";
import { GATE_TIMEFRAMES } from "../kline/gate-kline-controller.js";

test("V14 backfill persists completion and repairs only incomplete series after a hidden lifecycle window",async()=>{
 const previousStorage=globalThis.localStorage;
 const values=new Map();
 globalThis.localStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value))};
 const complete=new Set(),calls=[];
 const instrument={symbol:"BTC",contract:"BTC_USDT",gateContract:"BTC_USDT"};
 const controller={
  async isSeriesComplete(item,tf){return complete.has(tf)},
  async repairSeries(item,tf,options){assert.equal(options.managed,true);calls.push(tf);complete.add(tf);}
 };
 const backfill=createV14BackfillSystem({controller,instruments:[instrument],isHidden:()=>false});
 try{
  await backfill.start();
  let report=await backfill.exportDiagnostics();
  assert.equal(report.counts.completed,GATE_TIMEFRAMES.length);
  assert.equal(calls.length,GATE_TIMEFRAMES.length);
  backfill.suspend();
  const interruptedTimeframe=GATE_TIMEFRAMES[0];
  complete.delete(interruptedTimeframe);
  await backfill.resume();
  report=await backfill.exportDiagnostics();
  assert.equal(report.counts.completed,GATE_TIMEFRAMES.length);
  assert.equal(calls.length,GATE_TIMEFRAMES.length+1);
  assert.equal(calls.at(-1),interruptedTimeframe);
 }finally{
  backfill.destroy();
  if(previousStorage===undefined)delete globalThis.localStorage;else globalThis.localStorage=previousStorage;
 }
});


test("V14 requestRepair resolves only after the requested series is verified complete",async()=>{
 const previousStorage=globalThis.localStorage,values=new Map();
 globalThis.localStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value))};
 const complete=new Set(),calls=[],instrument={symbol:"ETH",contract:"ETH_USDT",gateContract:"ETH_USDT"};
 const controller={async isSeriesComplete(item,tf){return complete.has(tf)},async repairSeries(item,tf,options){assert.equal(options.managed,true);calls.push(tf);complete.add(tf)}};
 const backfill=createV14BackfillSystem({controller,instruments:[instrument],isHidden:()=>false});
 try{
  await backfill.start();
  const tf=GATE_TIMEFRAMES[0];complete.delete(tf);
  assert.equal(await backfill.requestRepair("ETH",tf),true);
  assert.equal(calls.filter(value=>value===tf).length,2);
  const report=await backfill.exportDiagnostics();
  assert.equal(report.tasks.find(task=>task.symbol==="ETH"&&task.timeframe===tf).status,"completed");
 }finally{backfill.destroy();if(previousStorage===undefined)delete globalThis.localStorage;else globalThis.localStorage=previousStorage;}
});

test("V14 requestRepair waits for the exact task to finish before resolving",async()=>{
 const previousStorage=globalThis.localStorage,values=new Map();
 globalThis.localStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value))};
 const complete=new Set(GATE_TIMEFRAMES),instrument={symbol:"WAIT",contract:"WAIT_USDT",gateContract:"WAIT_USDT"};
 let release;
 const controller={async isSeriesComplete(item,tf){return complete.has(tf)},async repairSeries(item,tf){await new Promise(resolve=>{release=resolve});complete.add(tf)}};
 const backfill=createV14BackfillSystem({controller,instruments:[instrument],isHidden:()=>false});
 try{
  await backfill.start();
  const tf=GATE_TIMEFRAMES[0];complete.delete(tf);
  const job=backfill.requestRepair("WAIT",tf);
  for(let i=0;i<50&&!release;i++)await new Promise(resolve=>setTimeout(resolve,1));
  assert.equal(typeof release,"function","target task should have started");
  let settled=false;void job.then(()=>{settled=true});
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(settled,false,"requestRepair must not resolve before target series is complete");
  release();
  assert.equal(await job,true);
  assert.equal(complete.has(tf),true);
 }finally{backfill.destroy();if(previousStorage===undefined)delete globalThis.localStorage;else globalThis.localStorage=previousStorage;}
});

test("V14 requestRepair abort cancels only its waiter, not the shared queue task",async()=>{
 const previousStorage=globalThis.localStorage,values=new Map();
 globalThis.localStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value))};
 const complete=new Set(),instrument={symbol:"SOL",contract:"SOL_USDT",gateContract:"SOL_USDT"};
 let release;
 const controller={async isSeriesComplete(item,tf){return complete.has(tf)},async repairSeries(item,tf){complete.add(tf)}};
 const backfill=createV14BackfillSystem({controller,instruments:[instrument],isHidden:()=>false});
 try{
  await backfill.start();
  const tf=GATE_TIMEFRAMES[0];complete.delete(tf);
  controller.repairSeries=async(item,timeframe)=>{await new Promise(resolve=>{release=resolve});complete.add(timeframe)};
  const aborter=new AbortController(),job=backfill.requestRepair("SOL",tf,{signal:aborter.signal});
  for(let i=0;i<50&&!release;i++)await new Promise(resolve=>setTimeout(resolve,1));
  assert.equal(typeof release,"function","backfill repair must start before abort");aborter.abort();
  await assert.rejects(job,error=>error.name==="AbortError");
  release();
  for(let i=0;i<20&&!complete.has(tf);i++)await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(complete.has(tf),true);
 }finally{backfill.destroy();if(previousStorage===undefined)delete globalThis.localStorage;else globalThis.localStorage=previousStorage;}
});
