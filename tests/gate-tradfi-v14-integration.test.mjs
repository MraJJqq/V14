import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("V14 adds only EURUSD and GBPUSD as TradFi instruments with 1H/4H/D", async () => {
  const catalog = await read("../modules/shared/instrument-catalog.js");
  const config = await read("../modules/shared/config.js");
  assert.match(catalog, /\["EURUSD","EURUSD".*?"gate-tradfi",\["1H","4H","D"\]\]/);
  assert.match(catalog, /\["GBPUSD","GBPUSD".*?"gate-tradfi",\["1H","4H","D"\]\]/);
  assert.match(config, /instrumentCount:13/);
});

test("TradFi candles enter the existing V14 controller and use isolated cache keys", async () => {
  const controller = await read("../kline/gate-kline-controller.js");
  const runtime = await read("../modules/v14-runtime.js");
  assert.match(controller, /dataSources=\{\}/);
  assert.match(controller, /dataSources\["gate-tradfi"\]/);
  assert.match(controller, /seriesKey\(contract,tf,isTradFiInstrument\(instrumentForContract\(contract\)\)\?"gate-tradfi":"gate-usdt"\)/);
  assert.match(controller, /TRADFI_PAGE=500/);
  assert.match(controller, /isTradFiMarketOpenAt/);
  assert.match(controller, /if\(tf==="1H"&&!isTradFiInstrument\(instrument\)\)/);
  assert.match(runtime, /createGateTradFiRestAdapter/);
  assert.match(runtime, /controller\.ingestRealtime\(contract,timeframe,candles/);
  assert.match(runtime, /pollIntervalMs:60000/);
  assert.match(runtime, /GATE_INSTRUMENTS\.filter\(item=>item\.marketDataSource!=="gate-tradfi"\)/);
});

test("Forex period selection and backfill are limited without changing crypto periods", async () => {
  const backfill = await read("../kline/v14-backfill-system.js");
  const runtime = await read("../modules/v14-runtime.js");
  const wheel = await read("../modules/timeframe-switch/index.html");
  assert.match(backfill, /instrument\.timeframes\|\|GATE_TIMEFRAMES/);
  assert.match(backfill, /gate-tradfi:/);
  assert.match(runtime, /supportedTimeframes\(symbol=/);
  assert.match(runtime, /supportedTimeframes\(sessionQueue\[desiredTarget\(\)\.symbolIndex\]/);
  assert.match(wheel, /rebuildCards\(e\.data\.options,e\.data\.timeframe\)/);
});

test("Forex cards and Logo resolve their own local instrument assets", async () => {
  const cards = await read("../cards/rolling-cards.js");
  const logo = await read("../modules/logo/logo.js");
  assert.match(cards, /asset\.cardLabel\|\|name\+"USDT"/);
  assert.match(logo, /INSTRUMENTS_BY_SYMBOL/);
  assert.match(logo, /marketDataSource==="gate-tradfi"/);
});

test("Forex candle alignment follows Gate timestamps and skips normal market closures", async () => {
  const controller = await read("../kline/gate-kline-controller.js");
  assert.match(controller, /alignmentOffsets\.set\(contract\+"\\|"\+tf/);
  assert.match(controller, /function isTradFiHoliday\(/);
  assert.match(controller, /America\/New_York/);
  assert.match(controller, /function gaps\(rows,tf,tradfi=false/);
});
