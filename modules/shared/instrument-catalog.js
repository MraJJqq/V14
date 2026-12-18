(function(root){
"use strict";
if(root.V14_INSTRUMENT_CATALOG)return;
const DEFINITIONS=[
 ["BTC","BTC_USDT","Bitcoin","bitcoin","Core"],
 ["HYPE","HYPE_USDT","Hyperliquid","hyperliquid","Core"],
 ["XAU","XAU_USDT","Gold","gold","Core"],
 ["CL","CL_USDT","Crude Oil","crude-oil","Core"],
 ["SKHYNIX","SKHYNIX_USDT","SK hynix","sk-hynix","Stocks"],
 ["MU","MU_USDT","Micron Technology","micron","Stocks"],
 ["OPENAI","OPENAI_USDT","OpenAI","openai","Stocks"],
 ["MSFT","MSFT_USDT","Microsoft","microsoft","Stocks"],
 ["GOOGL","GOOGL_USDT","Alphabet","google","Stocks"],
 ["SPCX","SPCX_USDT","SpaceX","spacex","Stocks"],
 ["NVDA","NVDA_USDT","NVIDIA","nvidia","Stocks"]
];
root.V14_INSTRUMENT_CATALOG=Object.freeze(DEFINITIONS.map(([symbol,contract,name,logo,logoGroup],index)=>Object.freeze({symbol,contract,name,logo,logoGroup,index,category:logoGroup==="Stocks"?"美股巨头":"核心能源",signalSymbol:symbol==="SKHYNIX"?"SKHY":symbol})));
})(globalThis);
