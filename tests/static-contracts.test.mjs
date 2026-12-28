import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read=path=>readFile(new URL("../"+path,import.meta.url),"utf8");

test("V14 runtime retains the established UI lifecycle with Gate adapters",async()=>{
 const runtime=await read("modules/v14-runtime.js");
 for(const token of ["createV14KlineView","mountV14DrawingTools","createGateKlineController","createGateWebSocketSubscriptions","createV14BackfillSystem","pendingRealtime","userRotationPaused=true"])assert.ok(runtime.includes(token),token);
 assert.doesNotMatch(runtime,/Bitget|createBitget|api\.bitget\.com|createV10BackfillSystem|createKlineMaintenanceCoordinator/);
});
test("V14 timeframe switching has no fade animation or 1.5-second delay",async()=>{
 const runtime=await read("modules/v14-runtime.js");
 const start=runtime.indexOf("if(!symbolChanged&&timeframeChanged){");
 const end=runtime.indexOf("\n }\n app.classList.add",start);
 const branch=runtime.slice(start,end);
 assert.match(runtime,/async function beginTransition\(target\)\{/);
 assert.match(branch,/await controller\.select\(item\.symbol,GATE_CONTRACTS\[item\.symbol\],timeframe\)/);
 assert.doesNotMatch(branch,/is-symbol-transitioning|1500|setTimeout/);
 assert.match(runtime,/app\.classList\.add\("is-symbol-transitioning"\)/);
});
test("seven selectable Gate periods include native daily and 15m data",async()=>{
 const runtime=await read("modules/v14-runtime.js"),wheel=await read("modules/timeframe-switch/index.html"),logo=await read("modules/logo/logo.js");
 assert.match(runtime,/TIMEFRAMES=\["15m","30m","1H","2H","4H","8H","D"\]/);
 assert.match(wheel,/RAW=\['15m','30m','1H','2H','4H','8H','D'\]/);
 assert.match(logo,/"15m":900000/);assert.match(logo,/"8H":28800000/);assert.match(logo,/"D":86400000/);
 assert.match(wheel,/RAW=\[[^\]]*'D'/);assert.match(wheel,/height:calc\(var\(--ch\)\*8\.96\)/);assert.match(wheel,/line-height:1\.2;padding:0 \.08em;overflow:visible/);
 const controller=await read("kline/gate-kline-controller.js"),ws=await read("kline/gate-websocket-subscriptions.js");
 assert.match(controller,/"15m":900/);assert.match(controller,/"15m":"15m"/);assert.match(ws,/\["15m","15m"\]/);assert.match(controller,/"D":86400/);assert.match(controller,/"D":"1d"/);assert.match(ws,/\["1d","D"\]/);
});
test("rolling cards preserve V14 paused-by-default behavior and all eleven instruments",async()=>{
 const cards=await read("cards/rolling-cards.js"),catalog=await read("modules/shared/instrument-catalog.js");
 assert.match(cards,/var paused=true;/);
 assert.match(cards,/window\.updateQuotes=function/);
 assert.match(catalog,/\["NVDA","NVDAUSDT"/);
});
test("V14 entry point loads the Gate runtime and V14 presentation modules",async()=>{
 const html=await read("index.html");
 assert.match(html,/<title>VEGAS V14/);
 assert.match(html,/modules\/v14-runtime\.js/);
 assert.match(html,/cards\/rolling-cards\.css/);
 assert.match(html,/full-screen-dynamic\.css/);
});
test("Gate controller keeps cache-first K-line rendering and background EMA preparation",async()=>{
 const source=await read("kline/gate-kline-controller.js");
 assert.match(source,/view\.setCandles\(rows/);
 assert.match(source,/void prepareEmaDisplay\(/);
 assert.match(source,/void repairSeries\(instrument,tf\)/);
 assert.match(source,/function repairUniverse\(/);
 assert.match(source,/vegas-v14-gate-cache/);
 assert.doesNotMatch(source,/bitget|Bitget/);
});

test("V14 Gate controller restores cross-tab request coordination and history proof checks",async()=>{
 const controller=await read("kline/gate-kline-controller.js"),scheduler=await read("kline/gate-request-scheduler.js"),locks=await read("kline/cross-tab-locks.js"),proof=await read("kline/history-boundary-proof.js");
 assert.match(controller,/requestGateJSON/);assert.match(controller,/withKlineSeriesLock\(key/);assert.match(controller,/probeHistoryBoundary/);assert.match(controller,/isValidHistoryBoundaryProof/);
 assert.match(scheduler,/DEFAULT_CONCURRENCY = 3/);assert.match(scheduler,/withCrossTabRequestCache/);assert.match(locks,/vegas-v14-coordination-locks/);
 assert.match(proof,/"15m":900/);assert.match(proof,/"2H":7200/);assert.match(proof,/"30m":1800/);assert.match(proof,/"D":86400/);assert.match(proof,/"D":28800/);
});
test("V14 reconnect and page resume reconcile all subscribed series",async()=>{
 const runtime=await read("modules/v14-runtime.js");
 assert.match(runtime,/onResync:\(\)=>\{if\(controllerReady\)void \(controller\.resyncAllLatest\?\.\(\)\|\|controller\.resyncLatest\(\)\)\.catch\(error=>\{/);assert.match(runtime,/recoverSeries\(state\.symbol,state\.timeframe,"websocket-reconnect-resync"\)/);
 assert.match(runtime,/subscriptionManager\?\.start\(\);if\(maintenance\)void maintenance\.resume\(\);else void controller\.resyncLatest\(\);refreshDrawingLayout\(\)/);
});

test("V14 uses persistent backfill tasks and a lifecycle maintenance coordinator",async()=>{
 const runtime=await read("modules/v14-runtime.js"),backfill=await read("kline/v14-backfill-system.js"),maintenance=await read("kline/v14-maintenance-coordinator.js");
 assert.match(runtime,/createV14BackfillSystem/);assert.match(runtime,/createV14MaintenanceCoordinator/);assert.match(runtime,/maintenance\.start\(\)/);assert.match(runtime,/maintenance\?\.suspend\(\)/);assert.match(runtime,/maintenance\?\.destroy\(\)/);
 assert.match(backfill,/vegas-v14-backfill-tasks/);assert.match(backfill,/status:"completed"/);assert.match(backfill,/nextRetryAt/);assert.match(backfill,/recoverInterruptedLifecycle/);assert.match(backfill,/LIFECYCLE_KEY/);assert.match(backfill,/controller\.repairSeries\(instrument,task\.timeframe,\{managed:true\}\)/);
 assert.match(maintenance,/backfill\.resume\(\)/);assert.match(maintenance,/backfill\.suspend\(\)/);
});

test("V14 Gate history boundary proof requires two empty windows and two rounds for native intervals",async()=>{
 const {isValidHistoryBoundaryProof}=await import("../kline/history-boundary-proof.js");
 const oldest=1800000000,firstFrom=oldest-90000,firstTo=oldest-1,secondTo=firstFrom-1,secondFrom=firstFrom-90000,now=Date.now();
 const make=timeframe=>({version:2,seriesKey:"gate-usdt:BTC_USDT:"+timeframe,timeframe,oldestTimestamp:oldest,method:"gate-api-empty-multi-window-confirmed",firstVerifiedAt:now-30000,verifiedAt:now,confirmationRounds:2,probeWindows:[{from:firstFrom,to:firstTo},{from:secondFrom,to:secondTo}],emptyWindows:2});
 assert.equal(isValidHistoryBoundaryProof(make("2H"),{key:"gate-usdt:BTC_USDT:2H",timeframe:"2H",oldestTimestamp:oldest,status:"gate-api-empty-multi-window-confirmed"}),true);
 assert.equal(isValidHistoryBoundaryProof(make("30m"),{key:"gate-usdt:BTC_USDT:30m",timeframe:"30m",oldestTimestamp:oldest,status:"gate-api-empty-multi-window-confirmed"}),true);
 assert.equal(isValidHistoryBoundaryProof(make("15m"),{key:"gate-usdt:BTC_USDT:15m",timeframe:"15m",oldestTimestamp:oldest,status:"gate-api-empty-multi-window-confirmed"}),true);
 assert.equal(isValidHistoryBoundaryProof(make("D"),{key:"gate-usdt:BTC_USDT:D",timeframe:"D",oldestTimestamp:oldest,status:"gate-api-empty-multi-window-confirmed"}),true);
 const invalid=make("2H");invalid.confirmationRounds=1;
 assert.equal(isValidHistoryBoundaryProof(invalid),false);
});

test("V14 selected-series resync remains latest-only and delegates detected gaps to persistent backfill",async()=>{
 const controller=await read("kline/gate-kline-controller.js"),runtime=await read("modules/v14-runtime.js");
 const match=controller.match(/async function resyncLatestUnlocked\(\)\{([\s\S]*?)\n \}/);
 assert.ok(match,"explicit latest-only resync worker exists");
 assert.match(match[1],/fetchLatest/);
 assert.doesNotMatch(match[1],/repairSeries\(/);
 assert.match(match[1],/latest-resync-repair-needed/);
 assert.match(runtime,/recoverSeries\(state\.symbol,state\.timeframe,"controller-integrity"\)/);assert.match(runtime,/backfill\.requestRepair\(symbol,tf(?:,\{signal\})?\)/);
});


test("K-line integrity fixes require cross-tab coordination and recover each task safely",async()=>{
 const controller=await read("kline/gate-kline-controller.js"),series=await read("kline/series-coordinator.js"),requests=await read("kline/cross-tab-request-cache.js");
 const backfill=await read("kline/v14-backfill-system.js"),lifecycle=await read("modules/shared/page-lifecycle-v14.js");
 assert.match(series,/failClosed:\s*true/);
 assert.match(requests,/failClosed:\s*true/);
 assert.doesNotMatch(requests,/CoordinationUnavailableError"\)\s*return work\(signal\)/);
 assert.match(controller,/async function ingestRealtimeNow\(contract,tf,incoming,streamMeta=\{\}\)\{/);
 assert.match(controller,/withKlineSeriesLock\(key,\(\)=>ingestRealtimeNowUnlocked/);
 assert.doesNotMatch(controller,/rows=rows\.filter\(row=>!last\|\|row\.t>=last\)/);
 assert.match(controller,/closedCorrection/);
 assert.match(controller,/startRealtimeWatchdog/);
 assert.match(controller,/realtime-watchdog-repair-failed/);
 assert.match(controller,/currentTime-last<300000/);
 assert.match(backfill,/async function claimTask\(id,now\)/);
 assert.match(backfill,/leaseUntil/);
 assert.match(backfill,/finishOwnedTask/);
 assert.match(lifecycle,/addEventListener\("offline"/);
 assert.match(lifecycle,/addEventListener\("online"/);
});

test("reconnect recovery reconciles latest candles across every instrument and timeframe",async()=>{
 const controller=await read("kline/gate-kline-controller.js");
 const runtime=await read("modules/v14-runtime.js");
 const maintenance=await read("kline/v14-maintenance-coordinator.js");
 assert.match(controller,/async function resyncAllLatest\(\)/);
 assert.match(controller,/all-series-latest-resync-complete/);
 assert.match(runtime,/resyncAllLatest\?\.\(\)\|\|controller\.resyncLatest\(\)/);
 assert.match(maintenance,/resyncAllLatest\?\.\(\)\|\|controller\.resyncLatest\(\)/);
});
