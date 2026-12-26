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
