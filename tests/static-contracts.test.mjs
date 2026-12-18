import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import path from "node:path";
import {fileURLToPath} from "node:url";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const read=p=>readFile(path.join(root,p),"utf8");
test("V14 JavaScript modules parse",async()=>{
 const files=["modules/v14-runtime.js","modules/shared/config.js","modules/shared/instrument-catalog.js","modules/shared/universe-v14.js","modules/shared/lifecycle.js","modules/shared/page-lifecycle-v9.js","modules/logo/logo.js","cards/rolling-cards.js","modules/drawing-tools/v9-drawing-tools.js","modules/kline-rotation-pause.js","kline/gate-kline-controller.js","kline/gate-websocket-subscriptions.js","kline/v9-kline-view.js","kline/v9-vegas-ema.js","kline/ema-engine.js","kline/v9-viewport-state.js","app-update.js","service-worker.js"];
 for(const file of files){const r=spawnSync(process.execPath,["--check",path.join(root,file)],{encoding:"utf8"});assert.equal(r.status,0,file+": "+r.stderr);}
});
test("five native Gate periods are configured consistently",async()=>{
 const cfg=await read("modules/shared/config.js"),wheel=await read("modules/timeframe-switch/index.html"),controller=await read("kline/gate-kline-controller.js"),ws=await read("kline/gate-websocket-subscriptions.js"),runtime=await read("modules/v14-runtime.js");
 for(const tf of ['"15m"','"30m"','"1H"','"4H"','"8H"'])assert.ok(cfg.includes(tf)&&controller.includes(tf));
 assert.ok(wheel.includes("RAW=['15m','30m','1H','4H','8H']"));
 assert.ok(ws.includes('"15m":"15m","30m":"30m","1H":"1h","4H":"4h","8H":"8h"'));
 assert.ok(runtime.includes('TIMEFRAMES=["15m","30m","1H","4H","8H"]'));
});
test("V14 logo countdown supports exactly the five runtime periods",async()=>{
 const logo=await read("modules/logo/logo.js"),runtime=await read("modules/v14-runtime.js");
 const expected='{"15m":900000,"30m":1800000,"1H":3600000,"4H":14400000,"8H":28800000}';
 assert.ok(logo.includes('TIMEFRAME_MS=Object.freeze('+expected+')'));
 for(const tf of ['"15m"','"30m"','"1H"','"4H"','"8H"'])assert.ok(runtime.includes(tf)&&logo.includes(tf));
 assert.ok(!logo.includes('"6H"')&&!logo.includes('"D"'));
 assert.ok(logo.includes('const nextClose=(Math.floor(now/intervalMs)+1)*intervalMs'));
});
test("V14 market engine is Gate-only and uses isolated storage",async()=>{
 const c=await read("kline/gate-kline-controller.js"),w=await read("kline/gate-websocket-subscriptions.js"),r=await read("modules/v14-runtime.js"),u=await read("modules/shared/universe-v14.js");
 assert.ok(c.includes("https://api.gateio.ws/api/v4"));
 assert.ok(c.includes("futures/usdt/candlesticks")||c.includes("/futures/usdt/candlesticks"));
 assert.ok(c.includes("vegas-v14-gate-cache"));
 assert.ok(w.includes("wss://fx-ws.gateio.ws/v4/ws/usdt"));
 assert.ok(w.includes("futures.candlesticks"));
 assert.ok(r.includes("createGateKlineController")&&r.includes("createGateWebSocketSubscriptions"));
 assert.ok(r.includes("/futures/usdt/tickers")&&r.includes("/futures/usdt/contracts"));
 assert.ok(u.includes("V14_INSTRUMENT_CATALOG"));
 for(const source of [c,w,r])assert.ok(!/bitget|api\.bitget|V13Kline/i.test(source));
});
test("V14 keeps the V13 UI shell and all 11 instrument cards",async()=>{
 const html=await read("index.html"),cards=await read("cards/rolling-cards.js"),logo=await read("modules/logo/logo.js"),catalog=await read("modules/shared/instrument-catalog.js");
 for(const id of ['id="kline-host"','id="logo-frame"','id="timeframe-frame"','id="rolling-cards-frame"'])assert.ok(html.includes(id));
 assert.ok(html.includes("modules/v14-runtime.js"));
 assert.ok(cards.includes("V14_INSTRUMENT_CATALOG")&&logo.includes("V14_INSTRUMENT_CATALOG"));
 assert.equal((catalog.match(/\["[A-Z]+","[A-Z0-9_]+"/g)||[]).length,11);
});
test("V14 local state is isolated from V13",async()=>{
 const draw=await read("modules/drawing-tools/v9-drawing-tools.js"),viewport=await read("kline/v9-viewport-state.js"),runtime=await read("modules/v14-runtime.js"),sw=await read("service-worker.js"),update=await read("app-update.js");
 for(const s of [draw,viewport,runtime,sw,update])assert.ok(!s.includes("vegas-v13-"));
 assert.ok(draw.includes("vegas-v14-drawings:"));
 assert.ok(viewport.includes("vegas-v14-kline-viewport-v1"));
 assert.ok(sw.includes("vegas-v14-static-"));
 assert.ok(update.includes("vegas-v14-update-reload:"));
});
test("Gate K-line pipeline checks cache continuity and latest closed candle",async()=>{
 const c=await read("kline/gate-kline-controller.js");
 assert.ok(c.includes("function gaps("));
 assert.ok(c.includes("latestExpected"));
 assert.ok(c.includes("verified:ok"));
 assert.ok(c.includes("function closed("));
 assert.ok(c.includes("calculateVegasEma(done)"));
 assert.ok(c.includes("indexedDB.open(DB_NAME,DB_VERSION)"));
 assert.ok(c.includes("scheduleRepairRetry(item,tf)"));
 assert.ok(c.includes('if(!ok){emit("repair-incomplete"'));
 assert.ok(c.includes("retryAttempts.delete(key)"));
});
test("timeframe embedded script parses",async()=>{
 const s=await read("modules/timeframe-switch/index.html"),a=s.indexOf("<script>"),b=s.indexOf("</script>",a);
 assert.ok(a>=0&&b>a);const r=spawnSync(process.execPath,["--check"],{input:s.slice(a+8,b),encoding:"utf8"});assert.equal(r.status,0,r.stderr);
});
