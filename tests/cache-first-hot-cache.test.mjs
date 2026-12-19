import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("K-line series reads use a bounded LRU hot cache before IndexedDB", async () => {
  const source = await readFile(new URL("../kline/gate-kline-controller.js", import.meta.url), "utf8");
  assert.match(source, /const hotSeriesCache=new Map\(\),HOT_SERIES_LIMIT=8/);
  assert.match(source, /const hot=getHotSeries\(key\);if\(hot\)return hot;/);
  assert.match(source, /setHotSeries\(key,result\)/);
  assert.match(source, /while\(hotSeriesCache\.size>HOT_SERIES_LIMIT\)/);
  const volatileFallback = source.match(/function putMemory\(key,previous,rows,done,status,error\)\{[\s\S]*?\n \}/);
  assert.ok(volatileFallback, "volatile fallback must remain a distinct cache path");
  assert.match(volatileFallback[0], /hotSeriesCache\.delete\(key\);EMA_DISPLAY_HOT_CACHE\.delete\(key\);broadcastHotCacheInvalidation\(key\)/,
    "volatile writes must invalidate stale persisted hot rows before subsequent reads");
});

test("K-line writes refresh local hot rows and broadcast cross-tab invalidation", async () => {
  const source = await readFile(new URL("../kline/gate-kline-controller.js", import.meta.url), "utf8");
  assert.match(source, /updatedRows=merge\(hot\.candles\|\|\[\],rows\)/);
  assert.match(source, /hotCacheChannel\?\.postMessage\(\{key\}\)/);
  assert.match(source, /hotCacheChannel\.onmessage=event=>\{const key=event\.data\?\.key;[\s\S]*?hotSeriesCache\.delete\(key\)/);
  assert.match(source, /function destroy\(\)[\s\S]*?hotCacheChannel\?\.close\(\)/, "controller teardown must close its BroadcastChannel");
  assert.match(source, /function broadcastHotCacheInvalidation\(key\)\{try\{hotCacheChannel\?\.postMessage\(\{key\}\)\}catch\(_\)\{\}\}/);
});

test("EMA hot display values use constant-time row-identity validation", async () => {
  const source = await readFile(new URL("../kline/gate-kline-controller.js", import.meta.url), "utf8");
  assert.match(source, /const EMA_DISPLAY_HOT_CACHE=new Map\(\)/);
  const hotReader = source.match(/function getHotEma\(key,rows\)\{[\s\S]*?\n/);
  assert.ok(hotReader, "EMA hot-cache reader must exist");
  assert.match(hotReader[0], /entry\.rows!==rows/);
  assert.doesNotMatch(hotReader[0], /emaSourceSignature/,
    "symbol switching must not rescan every candle to validate the EMA hot cache");
  assert.match(source, /EMA_DISPLAY_HOT_CACHE\.set\(key,\{signature,rows,values\}\)/);
  assert.match(source, /setHotEma\(key,rows,values,closedEmaSourceSignature\(rows,tf\)\)/);
  assert.doesNotMatch(source, /setHotEma\(key,rows,values\)/, "every EMA hot-cache entry must carry the closed-candle source signature");
  assert.match(source, /hotSeriesCache\.delete\(key\);EMA_DISPLAY_HOT_CACHE\.delete\(key\)/,
    "K-line mutations must invalidate the corresponding EMA hot cache");
  assert.match(source, /hotCacheChannel\.onmessage=event=>\{const key=event\.data\?\.key;if\(typeof key===\"string\"\)\{hotSeriesCache\.delete\(key\);EMA_DISPLAY_HOT_CACHE\.delete\(key\)\}\}/);
});


test("persisted K-line merges rebind a still-valid EMA hot cache to the merged row snapshot", async () => {
  const source = await readFile(new URL("../kline/gate-kline-controller.js", import.meta.url), "utf8");
  const write = source.match(/tx\.oncomplete=\(\)=>\{memoryCache\.delete\(key\);memoryCacheIncomplete\.delete\(key\);([\s\S]*?)broadcastHotCacheInvalidation\(key\);resolve\(\)\}/);
  assert.ok(write, "successful IndexedDB writes must reconcile local hot caches");
  assert.match(write[1], /const hot=getHotSeries\(key\);let updatedRows=null/);
  assert.match(write[1], /updatedRows=merge\(hot\.candles\|\|\[\],rows\)/);
  assert.match(write[1], /sameEmaSourceRows\(hotEma\.rows,updatedRows,tf\)/,
    "EMA compatibility must be checked against the full merged series, not the incoming write batch");
  assert.match(write[1], /setHotEma\(key,updatedRows,hotEma\.values,hotEma\.signature\)/,
    "valid EMA values must be rebound to the exact merged K-line row identity");
});


test("routine EMA persistence does not discard a matching realtime hot cache",async()=>{
 const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 const update=source.match(/async function updateEmaCache\(key,rows,full=false\)\{[\s\S]*?\n \}\n async function persistEmaRepairTask/);
 assert.ok(update,"EMA cache update function must exist");
 assert.match(update[0],/const hotEma=EMA_DISPLAY_HOT_CACHE\.get\(key\);if\(!hotEma\|\|!sameEmaSourceRows\(hotEma\.rows,sourceRows,tf\)\)EMA_DISPLAY_HOT_CACHE\.delete\(key\)/,
  "a persisted update invalidates the hot EMA only when its closed-candle source no longer matches");
 const flush=source.match(/async function flushPendingWrites\(\)[\s\S]*?\n async function request/);
 assert.ok(flush,"realtime persistence flush must exist");
 assert.match(flush[0],/if\(emaValues\)setHotEma\(key,candles,emaValues,closedEmaSourceSignature\(candles,timeframe\)\)/,
  "after IndexedDB refresh, hot EMA must be rebound to the exact active candle array");
});


test("EMA rollover validates the prior closed-candle signature before using incremental values",async()=>{
 const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 const rollover=source.match(/function getHotEmaForRollover\(key,rows,tf\)\{[\s\S]*?\n/);
 assert.ok(rollover,"rollover EMA cache getter must exist");
 assert.match(rollover[0],/entry\.rows\.length!==rows\.length/);
 assert.match(rollover[0],/entry\.signature!==closedEmaSourceSignature\(rows\.slice\(0,-1\),tf\)/);
 assert.doesNotMatch(rollover[0],/entry\.rows!==rows/,
  "same-candle OHLC updates must not invalidate the rollover base when timestamps and closed inputs still match");
 assert.match(source,/const previousEma=candleRolled\?getHotEmaForRollover\(key,previousRows,tf\):null/,
  "same-candle ticks do not need to read or rebuild EMA; a rollover validates the closed source");
});


test("same-candle WebSocket writes skip EMA persistence and reuse the cached closed-candle values",async()=>{
 const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 const flush=source.match(/async function flushPendingWrites\(\)[\s\S]*?\n async function request/);
 assert.ok(flush,"realtime persistence flush must exist");
 assert.match(flush[0],/sameCandleRealtimeWrite\?\{status:"unchanged",updated:false,deferred:false,snapshot:activeWrite\?await read\(key\):null\}:await updateEmaCache\(key,p\.rows\)/,
  "EMA cache writes are skipped when the incoming push updates the same still-current candle timestamp");

 assert.match(flush[0],/candleCount:snapshot\?\.candles\?\.length\?\?writeInfo\?\.candleCount\?\?null/,
  "background same-candle events must not dereference an intentionally skipped snapshot");
 assert.match(flush[0],/const snapshot=emaResult\.snapshot\|\|\(activeWrite\?await read\(key\):null\)/,
  "background same-candle pushes must not open another snapshot read");
 assert.match(flush[0],/sameCandleRealtimeWrite\|\|sameEmaSourceRows\(previousCandles,candles,timeframe\)/,
  "same-candle repaint preserves the current EMA without scanning its full source again");
 assert.match(source,/const realtimeLatestOnly=\/websocket\|realtime\/i\.test\(String\(status\|\|""\)\)&&incomingRows\.length===1/);
});


test("active EMA rollover reuses the validated live cache before reading all EMA records",async()=>{
 const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 const flush=source.match(/async function flushPendingWrites\(\)[\s\S]*?\n async function request/);
 assert.ok(flush,"realtime persistence flush must exist");
 const hotIndex=flush[0].indexOf("getHotEmaForSource(key,candles,timeframe)");
 const dbIndex=flush[0].indexOf("const db=await getDB()");
 assert.ok(hotIndex>=0&&dbIndex>hotIndex,"a matching live EMA should be reused before the full IndexedDB EMA read");
 assert.match(source,/function getHotEmaForSource\(key,rows,tf\)[\s\S]*?entry\.signature!==closedEmaSourceSignature\(rows,tf\)/);
});


test("realtime persistence keeps the active series snapshot and safely gates same-candle EMA skips",async()=>{
 const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 assert.match(source,/sameCandleRealtimeWrite=realtimeWrite&&p\.rows\.length===1&&!!writeInfo&&!emaNeedsRepair\.has\(key\)&&writeInfo\.previousNewestTimestamp!==null/);
 assert.match(source,/else if\(key===keyOf\(contract,timeframe\)&&loadedKey===key\)\{updatedRows=merge\(candles,rows\);setHotSeries\(key,\{\.\.\.\(committedMeta\|\|previousMeta\)/);
});


test("a failed or deferred EMA rollover cannot be mistaken for a same-candle no-op on retry",async()=>{
 const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");
 const flush=source.match(/async function flushPendingWrites\(\)[\s\S]*?\n async function request/);
 assert.ok(flush);
 assert.match(flush[0],/sameCandleRealtimeWrite=realtimeWrite&&p\.rows\.length===1&&!!writeInfo&&!emaNeedsRepair\.has\(key\)/);
 assert.match(flush[0],/if\(!sameCandleRealtimeWrite\)\{if\(emaResult\.status==="failed"\)emaNeedsRepair\.add\(key\);else emaNeedsRepair\.delete\(key\)\}/);
 assert.match(flush[0],/failedKeys\.push\(key\);emaNeedsRepair\.add\(key\)/);
});
