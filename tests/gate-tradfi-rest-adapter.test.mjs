import test from "node:test";
import assert from "node:assert/strict";
import { createGateTradFiRestAdapter, normalizeGateTradFiCandle, normalizeGateTradFiTicker } from "../kline/gate-tradfi-rest-adapter.js";

test("normalizes Gate TradFi OHLC candles into the V14 candle shape", () => {
  assert.deepEqual(normalizeGateTradFiCandle({ t: 1760000000, o: "1.1", h: "1.2", l: "1.0", c: "1.15" }), {
    t: 1760000000, o: 1.1, h: 1.2, l: 1, c: 1.15, v: 0, q: 0
  });
  assert.equal(normalizeGateTradFiCandle({ t: 0, o: "1", h: "0.9", l: "0.8", c: "0.95" }), null);
});

test("normalizes TradFi ticker fields without confusing percentage and price change", () => {
  const ticker = normalizeGateTradFiTicker("EURUSD", {
    timestamp: 1760000000000,
    data: { last_price: "1.17", today_open_price: "1.16", highest_price: "1.18", lowest_price: "1.15", bid_price: "1.1699", ask_price: "1.1701", status: "open" }
  });
  assert.equal(ticker.last, 1.17);
  assert.equal(ticker.open, 1.16);
  assert.equal(ticker.bid, 1.1699);
  assert.equal(ticker.ask, 1.1701);
});

test("requests the documented REST routes and native FX timeframe mapping", async () => {
  const urls = [];
  const adapter = createGateTradFiRestAdapter({
    fetchImpl: async url => {
      urls.push(new URL(url));
      const isTicker = url.includes("/tickers");
      return {
        ok: true,
        json: async () => isTicker
          ? { timestamp: 1760000000000, data: { last_price: "1.17", today_open_price: "1.16" } }
          : { timestamp: 1760000000000, data: { list: [{ t: 1760000000, o: "1.1", h: "1.2", l: "1.0", c: "1.15" }] } }
      };
    }
  });
  await adapter.fetchTicker("EURUSD");
  const candles = await adapter.fetchCandles("GBPUSD", "4H", { beginTime: 1759990000, endTime: 1760000000, limit: 50 });
  assert.equal(candles.length, 1);
  assert.equal(urls[0].pathname, "/api/v4/tradfi/symbols/EURUSD/tickers");
  assert.equal(urls[1].pathname, "/api/v4/tradfi/symbols/GBPUSD/klines");
  assert.equal(urls[1].searchParams.get("kline_type"), "4h");
  assert.equal(urls[1].searchParams.get("begin_time"), "1759990000");
  assert.equal(urls[1].searchParams.get("limit"), "50");
  await assert.rejects(() => adapter.fetchTicker("BTC"), /Unsupported Gate TradFi symbol/);
  await assert.rejects(() => adapter.fetchCandles("EURUSD", "2H"), /Unsupported Gate TradFi timeframe/);
  adapter.destroy();
});

test("one-minute polling serializes the two FX tickers and six candle requests", async () => {
  let active = 0, maxActive = 0;
  const urls = [], quotes = [], candles = [];
  const adapter = createGateTradFiRestAdapter({
    fetchImpl: async url => {
      urls.push(url);
      active++; maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 2));
      active--;
      const isTicker = url.includes("/tickers");
      const isSymbols = url.endsWith("/symbols");
      return {
        ok: true,
        json: async () => isSymbols
          ? { data: { list: [{ symbol: "EURUSD" }, { symbol: "GBPUSD" }] } }
          : isTicker
            ? { timestamp: 1760000000000, data: { last_price: "1.17", today_open_price: "1.16" } }
            : { data: { list: [{ t: 1760000000, o: "1.1", h: "1.2", l: "1.0", c: "1.15" }] } }
      };
    },
    onTicker: quote => quotes.push(quote),
    onCandles: batch => candles.push(batch)
  });
  await adapter.pollOnce();
  const symbols = await adapter.fetchSymbols();
  assert.equal(urls.length, 9);
  assert.equal(maxActive, 1);
  assert.equal(quotes.length, 2);
  assert.equal(candles.length, 6);
  assert.deepEqual(symbols.map(item => item.symbol), ["EURUSD", "GBPUSD"]);
  assert.equal(adapter.state.pollIntervalMs, 60_000);
  adapter.destroy();
});
