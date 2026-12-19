import test from "node:test";
import assert from "node:assert/strict";
import { isValidHistoryBoundaryProof } from "../kline/history-boundary-proof.js";


test("rejects malformed legacy v1 Gate-empty proofs instead of preserving them", () => {
  const key = "gate-usdt:SIM_USDT:1H", oldest = 3600;
  const proof = {
    version: 1, seriesKey: key, timeframe: "1H", oldestTimestamp: oldest,
    method: "gate-api-empty-multi-window-confirmed", verifiedAt: Date.now(),
    probeWindows: [], emptyWindows: 2
  };
  assert.equal(isValidHistoryBoundaryProof(proof, {
    key, timeframe: "1H", oldestTimestamp: oldest, status: proof.method
  }), false);
});
