import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolveViewportRight } from "../kline/v14-viewport-state.js";

const base = 1700000000;
const state = (anchorTime, anchorOffset = 0) => ({
  version: 2, barW: 9, anchorTime, anchorOffset, anchorAtLatest: false
});

test("V14 maps an anchor to the candle interval that contains it", () => {
  const hourly = [{ t: base }, { t: base + 3600 }];
  assert.equal(resolveViewportRight(hourly, state(base + 45 * 60), 320, base + 7200), 0);
});

test("V14 maps exact interval boundaries to the new candle", () => {
  const hourly = [{ t: base }, { t: base + 3600 }];
  assert.equal(resolveViewportRight(hourly, state(base + 3600), 320, base + 7200), 1);
});

test("V14 preserves offset inside the latest unfinished candle interval", () => {
  const latest = [{ t: base + 3600 }];
  assert.equal(resolveViewportRight(latest, state(base + 3600 + 45 * 60, 0.25), 320, base + 7200), 0.25);
});

test("V14 clears offset only after the actual final interval boundary", () => {
  const latest = [{ t: base + 3600 }];
  assert.equal(resolveViewportRight(latest, state(base + 7200, 0.25), 320, base + 7200), 0);
});

test("V14 handles UTC+8 daily candle boundaries", () => {
  const utc8DayStart = Math.floor((1798732800 + 8 * 3600) / 86400) * 86400 - 8 * 3600;
  const daily = [{ t: utc8DayStart }];
  const dailyEnd = utc8DayStart + 86400;
  assert.equal(resolveViewportRight(daily, state(dailyEnd - 60, 0.5), 320, dailyEnd), 0.5);
  assert.equal(resolveViewportRight(daily, state(dailyEnd, 0.5), 320, dailyEnd), 0);
});

test("V14 preserves the original anchor through a round-trip timeframe switch", () => {
  const anchorTime = base + 45 * 60, original = state(anchorTime, 0.25);
  const hourly = [{ t: base }, { t: base + 3600 }];
  const fifteenMinute = Array.from({ length: 5 }, (_, i) => ({ t: base + i * 900 }));
  assert.equal(resolveViewportRight(hourly, original, 320, base + 7200), 0.25);
  assert.equal(resolveViewportRight(fifteenMinute, original, 320, base + 5 * 900), 3.25);
  assert.equal(original.anchorTime, anchorTime);
  assert.equal(original.anchorOffset, 0.25);
});

test("V14 does not replace the preserved anchor while new candles are installed", async () => {
  const source = await readFile(new URL("../kline/v14-kline-view.js", import.meta.url), "utf8");
  const start = source.indexOf("function setCandles(");
  const end = source.indexOf("function setVegasEmaCandles", start);
  assert.ok(start >= 0 && end > start, "setCandles function exists");
  const setter = source.slice(start, end);
  assert.ok(setter.includes("captureCurrentViewport=false"));
  assert.ok(setter.includes("if(preserveViewport&&captureCurrentViewport&&C.length)"));
  assert.ok(setter.includes("else{setRight(C.length-1+RIGHT_GAP_BARS);saveViewport();"));
  assert.equal(setter.includes("lastCandleEnd=null"), true);
});

test("V14 removes the obsolete nearest-candle helper", async () => {
  const source = await readFile(new URL("../kline/v14-viewport-state.js", import.meta.url), "utf8");
  assert.equal(source.includes("nearestCandleIndex"), false);
});

test("controller captures the live viewport only for same-series updates",async()=>{const source=await readFile(new URL("../kline/gate-kline-controller.js",import.meta.url),"utf8");assert.ok(source.includes("captureCurrentViewport:previousActiveKey===key"));assert.ok(source.includes("captureCurrentViewport:true"));});
