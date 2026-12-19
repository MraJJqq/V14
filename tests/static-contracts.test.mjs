import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read=path=>readFile(new URL("../"+path,import.meta.url),"utf8");

test("V14 runtime is the V13 UI lifecycle template with Gate adapters",async()=>{
 const runtime=await read("modules/v14-runtime.js");
 for(const token of ["createV9KlineView","mountV9DrawingTools","createGateKlineController","createGateWebSocketSubscriptions","controller.repairUniverse","pendingRealtime","userRotationPaused=true"])assert.ok(runtime.includes(token),token);
 assert.doesNotMatch(runtime,/Bitget|createBitget|api\.bitget\.com|createV10BackfillSystem|createKlineMaintenanceCoordinator/);
});
test("V14 timeframe switching has no fade animation or 1.5-second delay",async()=>{
 const runtime=await read("modules/v14-runtime.js");
 const start=runtime.indexOf("if(!symbolChanged&&timeframeChanged){");
 const end=runtime.indexOf("\n }\n app.classList.add",start);
 const branch=runtime.slice(start,end);
 assert.match(runtime,/async function beginTransition\\(target\\)\\{/);
 assert.match(branch,/await controller\\.select\\(item\\.symbol,GATE_CONTRACTS\\[item\\.symbol\\],timeframe\\)/);
 assert.doesNotMatch(branch,/is-symbol-transitioning|1500|setTimeout/);
 assert.match(runtime,/app\\.classList\\.add\\("is-symbol-transitioning"\\)/);
});
test("only five native Gate periods are selectable",async()=>{
 const runtime=await read("modules/v14-runtime.js"),wheel=await read("modules/timeframe-switch/index.html"),logo=await read("modules/logo/logo.js");
 assert.match(runtime,/TIMEFRAMES=\["15m","30m","1H","4H","8H"\]/);
 assert.match(wheel,/RAW=\['15m','30m','1H','4H','8H'\]/);
 assert.match(logo,/"8H":28800000/);
 assert.doesNotMatch(wheel,/RAW=\[[^\]]*'D'/);
});
test("rolling cards preserve V13 paused-by-default behavior and all eleven instruments",async()=>{
 const cards=await read("cards/rolling-cards.js"),catalog=await read("modules/shared/instrument-catalog.js");
 assert.match(cards,/var paused=true;/);
 assert.match(cards,/window\.updateQuotes=function/);
 assert.match(catalog,/\["NVDA","NVDAUSDT"/);
});
test("V14 entry point loads the Gate runtime and V13 presentation modules",async()=>{
 const html=await read("index.html");
 assert.match(html,/<title>VEGAS V14/);
 assert.match(html,/modules\/v14-runtime\.js/);
 assert.match(html,/cards\/rolling-cards\.css/);
 assert.match(html,/full-screen-dynamic\.css/);
});
test("Gate controller keeps cache-first K-line rendering and background EMA preparation",async()=>{
 const source=await read("kline/gate-kline-controller.js");
 assert.match(source,/view\.setCandles\(rows\)/);
 assert.match(source,/void prepareEmaDisplay\(/);
 assert.match(source,/void repairSeries\(instrument,tf\)/);
 assert.match(source,/function repairUniverse\(/);
 assert.match(source,/vegas-v14-gate-cache/);
 assert.doesNotMatch(source,/bitget|Bitget/);
});
