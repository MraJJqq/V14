import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolveViewportRight } from "../kline/v14-viewport-state.js";

const base = 1700000000;
const state = (anchorTime, anchorOffset = 0) => ({
  version: 2,
  barW: 9,
  anchorTime,
  anchorOffset,
  anchorAtLatest: false
});

test("V14 maps an anchor to the candle interval that contains it", () => {
  const hourly = [{ t: base }, { t: base + 3600 }];
  assert.equal(resolveViewportRight(hourly, state(base + 45 * 60), 320), 0);
});

test("V14 maps exact interval boundaries to the new candle", () => {
  const hourly = [{ t: base }, { t: base + 3600 }];
  assert.equal(resolveViewportRight(hourly, state(base + 3600), 320), 1);
});

test("V14 preserves the original anchor through a round-trip timeframe switch", () => {
  const anchorTime = base + 45 * 60;
  const original = state(anchorTime, 0.25);
  const hourly = [{ t: base }, { t: base + 3600 }];
  const fifteenMinute = Array.from({ length: 5 }, (_, i) => ({ t: base + i * 900 }));
  assert.equal(resolveViewportRight(hourly, original, 320), 0.25);
  assert.equal(resolveViewportRight(fifteenMinute, original, 320), 3.25);
  assert.equal(original.anchorTime, anchorTime);
  assert.equal(original.anchorOffset, 0.25);
});

test("V14 does not replace the preserved anchor while new candles are installed", async () => {
  const source = await readFile(new URL("../kline/v14-kline-view.js", import.meta.url), "utf8");
  const start = source.indexOf("function setCandles(");
  const end = source.indexOf("function setVegasEmaCandles", start);
  assert.ok(start >= 0 && end > start, "setCandles function exists");
  const setter = source.slice(start, end);
  assert.equal(setter.includes("captureViewportState(C,right,barW)"), false);
  assert.equal(setter.includes("if(!viewportState)saveViewport()"), true);
});
