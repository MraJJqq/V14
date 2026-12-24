(function(root){
"use strict";
if(root.V14_INSTRUMENT_CATALOG)return;
const DEFINITIONS=[
 ["BTC","BTCUSDT","Bitcoin","bitcoin","Core"],["HYPE","HYPEUSDT","Hyperliquid","hyperliquid","Core"],["XAU","XAUUSDT","Gold","gold","Core"],["CL","CLUSDT","Crude Oil","crude-oil","Core"],["SKHYNIX","SKHYUSDT","SK hynix","sk-hynix","Stocks"],["MU","MUUSDT","Micron Technology","micron","Stocks"],["OPENAI","OPENAIUSDT","OpenAI","openai","Stocks"],["MSFT","MSFTUSDT","Microsoft","microsoft","Stocks"],["GOOGL","GOOGLUSDT","Alphabet","google","Stocks"],["SPCX","SPCXUSDT","SpaceX","spacex","Stocks"],["NVDA","NVDAUSDT","NVIDIA","nvidia","Stocks"],
 ["EURUSD","EURUSD","Euro / US Dollar","eurusd","Forex","EURUSD","gate-tradfi",["1H","4H","D"]],
 ["GBPUSD","GBPUSD","British Pound / US Dollar","gbpusd","Forex","GBPUSD","gate-tradfi",["1H","4H","D"]]
];
root.V14_INSTRUMENT_CATALOG=Object.freeze(DEFINITIONS.map(([symbol,contract,name,logo,logoGroup,cardLabel,marketDataSource,timeframes],index)=>Object.freeze({
 symbol,contract,name,logo,logoGroup,index,cardLabel:cardLabel||symbol+"USDT",marketDataSource:marketDataSource||"gate-futures",timeframes:timeframes||null,
 category:logoGroup==="Stocks"?"美股巨头":logoGroup==="Forex"?"外汇":"核心能源",signalSymbol:symbol==="SKHYNIX"?"SKHY":symbol
})));
})(globalThis);
