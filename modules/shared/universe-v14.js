import { V14_CONFIG } from "./config.js";
const DEFINITIONS=globalThis.V14_INSTRUMENT_CATALOG;
if(!Array.isArray(DEFINITIONS)||DEFINITIONS.length!==V14_CONFIG.app.instrumentCount)throw new Error("V14 instrument catalog unavailable");
export const INSTRUMENTS=Object.freeze(DEFINITIONS.map((item,index)=>Object.freeze({...item,index})));
export const GATE_CONTRACTS=Object.freeze(Object.fromEntries(INSTRUMENTS.map(item=>[item.symbol,item.contract.replace(/USDT$/,"_USDT")])));
export const INSTRUMENT_BY_CONTRACT=new Map(INSTRUMENTS.map(item=>[item.contract,item]));
export const INSTRUMENT_BY_SYMBOL=new Map(INSTRUMENTS.map(item=>[item.symbol,item]));
export function createSessionQueue(random=Math.random){const queue=[...INSTRUMENTS];for(let i=queue.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[queue[i],queue[j]]=[queue[j],queue[i]];}return Object.freeze(queue);}