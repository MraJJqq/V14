import { withKlineNamedLock } from "./cross-tab-locks.js";

export async function withKlineSeriesLock(key, work, options = {}) {
  return withKlineNamedLock("vegas-v14-kline:" + String(key), work, { ...options, failClosed: false });
}
