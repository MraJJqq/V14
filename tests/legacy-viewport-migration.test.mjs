import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("V14 removes a per-series V6 viewport key only after V14 persistence succeeds", async () => {
  const source = await readFile(new URL("../kline/v14-kline-view.js", import.meta.url), "utf8");
  const start = source.indexOf("function migrateLegacyViewportKey(key){");
  const end = source.indexOf("\nfunction ask()", start);
  assert.ok(start >= 0 && end > start, "legacy migration function exists");
  const migration = source.slice(start, end);
  const write = migration.indexOf('localStorage.setItem(VIEWPORT_STORAGE_KEY,JSON.stringify(legacy))');
  const remove = migration.indexOf('localStorage.removeItem("vegas-v6-viewport:"+key)');
  assert.ok(write >= 0, "V14 state is persisted");
  const activate = migration.indexOf("viewportState=legacy");
  const initialized = migration.indexOf("viewportKeyInitialized=true");
  const cleanupTry = migration.indexOf("try{localStorage.removeItem");
  assert.ok(remove > write, "legacy key cleanup follows successful V14 persistence");
  assert.ok(activate > write && initialized > activate, "V14 migration state activates immediately after persistence");
  assert.ok(cleanupTry > initialized, "legacy cleanup is isolated after V14 state activation");
  assert.match(migration.slice(cleanupTry), /try\{localStorage\.removeItem\([^)]*\)\}catch\(_\)\{\}/, "legacy cleanup failure is swallowed without aborting migration state");
});

test("V14 keeps the global legacy viewport migration guarded by normalized data", async () => {
  const source = await readFile(new URL("../kline/v14-viewport-state.js", import.meta.url), "utf8");
  assert.match(source, /const LEGACY_STORAGE_KEY="vegas-v6-kline-viewport-v2"/);
  assert.match(source, /if\(!legacy\)return null;storage\?\.setItem\(VIEWPORT_STORAGE_KEY,JSON\.stringify\(legacy\)\);storage\?\.removeItem\(LEGACY_STORAGE_KEY\)/);
});
