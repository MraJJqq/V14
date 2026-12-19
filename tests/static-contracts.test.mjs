import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read=path=>readFile(new URL("../"+path,import.meta.url),"utf8");
test("V14 runtime retains V13 UI and uses only Gate market services",async()=>{
 const runtime=await read("modules/v14-runtime.js");
 assert.match(runtime,/createV9KlineView/);
 assert.match(runtime,/mountV9DrawingTools/);
 assert.match(runtime,/createGateKlineController/);
 assert.match(runtime,/createGateWebSocketSubscriptions/);
 assert.match(runtime,/createV10BackfillSystem/);
 assert.doesNotMatch(runtime,/Bitget|createBitget|api\.bitget\.com/);
});
test("five native Gate timeframes are the only selectable periods",async()=>{
 const runtime=await read("modules/v14-runtime.js"),wheel=await read("modules/timeframe-switch/index.html");
 assert.match(runtime,/TIMEFRAMES=\["15m","30m","1H","4H","8H"\]/);
 assert.match(wheel,/RAW=\['15m','30m','1H','4H','8H'\]/);
 assert.doesNotMatch(wheel,/RAW=\[[^\]]*'D'/);
});
test("rolling cards retain V13 interaction and paused default behavior",async()=>{
 const cards=await read("cards/rolling-cards.js");
 assert.match(cards,/var paused=true;/);
 assert.match(cards,/window\.V13_INSTRUMENT_CATALOG/);
 assert.match(cards,/window\.updateQuotes=function/);
});
test("V14 entry point loads Gate runtime and V13-compatible visual modules",async()=>{
 const html=await read("index.html");
 assert.match(html,/<title>VEGAS V14/);
 assert.match(html,/modules\/v14-runtime\.js/);
 assert.match(html,/cards\/rolling-cards\.css/);
 assert.match(html,/v9-modules\.css/);
});

test("logo countdown recognizes all five Gate-native periods, including UTC-aligned 8H",async()=>{
 const logo=await read("modules/logo/logo.js");
 assert.match(logo,/"8H":28800000/);
 assert.doesNotMatch(logo,/"D":86400000|TIMEFRAME_MS\.D/);
 assert.match(logo,/const nextClose=\(Math\.floor\(now\/intervalMs\)\+1\)\*intervalMs/);
});

test("V14 keeps viewport and drawing persistence isolated from V13",async()=>{
 const viewport=await read("kline/v9-viewport-state.js"),drawing=await read("modules/drawing-tools/v9-drawing-tools.js");
 assert.match(viewport,/VIEWPORT_STORAGE_KEY="vegas-v14-kline-viewport-v1"/);
 assert.match(drawing,/vegas-v14-drawings:/);
 assert.doesNotMatch(viewport,/vegas-v13-kline-viewport/);
 assert.doesNotMatch(drawing,/vegas-v13-drawings:/);
});
