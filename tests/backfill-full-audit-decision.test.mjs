import test from "node:test";
import assert from "node:assert/strict";
import { shouldRunFullHistoryAudit, hasVerifiedCompletedHistoryFromMetadata } from "../kline/backfill/v10-backfill-system.js";

test("ordinary internal candle gaps use targeted repair without a full-history download", () => {
  assert.equal(shouldRunFullHistoryAudit({metadataCountMismatch:true,internalGapCount:2}), false);
  assert.equal(shouldRunFullHistoryAudit({internalGapCount:1}), false);
});

test("actual cache corruption still requires a full-history audit", () => {
  assert.equal(shouldRunFullHistoryAudit({invalidRowCount:1,internalGapCount:1}), true);
  assert.equal(shouldRunFullHistoryAudit({rowKeyMismatch:true}), true);
  assert.equal(shouldRunFullHistoryAudit({metadataBoundsMismatch:true}), true);
  assert.equal(shouldRunFullHistoryAudit({metadataCountMismatch:true,internalGapCount:0}), true);
});

test("an explicitly requested source audit remains available", () => {
  assert.equal(shouldRunFullHistoryAudit({forceSourceAudit:true}), true);
});

test("verified completed history reuses its persisted fingerprint without loading every candle", () => {
  const oldest = 900000000;
  const method = "gate-api-empty-multi-window-confirmed";
  const fingerprint = "2:abc:def";
  const task = { status: "completed", result: { boundaryReached: true, count: 2, cacheFingerprint: fingerprint } };
  const meta = {
    historyBoundaryReached: true,
    historyComplete: true,
    historyBoundaryStatus: method,
    requestStatus: "history-complete-verified",
    latestGapStatus: "clear",
    cacheIntegrityStatus: "verified",
    structureVerified: true,
    newestTimestamp: 2000000000,
    candleCount: 2,
    oldestTimestamp: oldest,
    localHistoryFingerprint: fingerprint,
    localHistoryFingerprintCount: 2,
    historyBoundaryProof: {
      version: 2, timeframe: "15m", seriesKey: "gate-usdt:BTC_USDT:15m",
      oldestTimestamp: oldest, method, verifiedAt: 1700000030000,
      firstVerifiedAt: 1700000000000, confirmationRounds: 2, emptyWindows: 2,
      probeWindows: [
        { from: oldest - 900, to: oldest - 1 },
        { from: oldest - 1800, to: oldest - 901 }
      ]
    }
  };
  assert.equal(hasVerifiedCompletedHistoryFromMetadata(task, meta, "gate-usdt:BTC_USDT:15m", "15m"), true);
  assert.equal(hasVerifiedCompletedHistoryFromMetadata(task, { ...meta, localHistoryFingerprint: "changed" }, "gate-usdt:BTC_USDT:15m", "15m"), false);
  assert.equal(hasVerifiedCompletedHistoryFromMetadata({ ...task, status: "pending" }, meta, "gate-usdt:BTC_USDT:15m", "15m"), false);
});
