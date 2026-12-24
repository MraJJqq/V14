const API_BASE = "https://api.gateio.ws/api/v4/tradfi";
const TIMEFRAME_TYPES = Object.freeze({ "1H": "1h", "4H": "4h", D: "1d" });
const DEFAULT_POLL_INTERVAL_MS = 60_000;
const SYMBOLS = Object.freeze(["EURUSD", "GBPUSD"]);

function assertSymbol(symbol) {
  if (!SYMBOLS.includes(String(symbol))) throw new TypeError("Unsupported Gate TradFi symbol");
  return String(symbol);
}

function unwrapData(payload, label) {
  if (!payload || typeof payload !== "object" || payload.label || !payload.data || typeof payload.data !== "object") {
    throw new Error("Gate TradFi " + label + " response is invalid" + (payload?.message ? ": " + payload.message : ""));
  }
  return payload.data;
}

export function normalizeGateTradFiCandle(raw) {
  if (!raw || typeof raw !== "object") return null;
  const t = Number(raw.t);
  const row = { t: Math.trunc(t), o: Number(raw.o), h: Number(raw.h), l: Number(raw.l), c: Number(raw.c), v: 0, q: 0 };
  if (!Number.isSafeInteger(row.t) || row.t <= 0 ||
      ![row.o, row.h, row.l, row.c].every(Number.isFinite) ||
      row.o <= 0 || row.h < Math.max(row.o, row.c, row.l) || row.l > Math.min(row.o, row.c, row.h)) return null;
  return Object.freeze(row);
}

export function normalizeGateTradFiTicker(symbol, payload) {
  const data = unwrapData(payload, "ticker");
  const last = Number(data.last_price);
  const open = Number(data.today_open_price ?? data.last_today_close_price);
  if (!(last > 0) || !Number.isFinite(last) || !(open > 0) || !Number.isFinite(open)) {
    throw new Error("Gate TradFi ticker has no valid last/open price for " + symbol);
  }
  return Object.freeze({
    symbol,
    last,
    open,
    high: Number(data.highest_price),
    low: Number(data.lowest_price),
    bid: Number(data.bid_price),
    ask: Number(data.ask_price),
    status: String(data.status || ""),
    openTime: Number(data.open_time) || 0,
    closeTime: Number(data.close_time) || 0,
    nextOpenTime: Number(data.next_open_time) || 0,
    timestamp: Number(payload.timestamp) || 0
  });
}

export function createGateTradFiRestAdapter({
  fetchImpl = globalThis.fetch,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  onTicker = () => {},
  onCandles = () => {},
  onError = () => {},
  isPaused = () => false
} = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("Gate TradFi adapter requires fetch");
  if (!Number.isFinite(pollIntervalMs) || pollIntervalMs < 1000) throw new RangeError("Invalid Gate TradFi poll interval");

  let destroyed = false;
  let running = false;
  let timer = null;
  let cycle = Promise.resolve();
  let generation = 0;
  let requestChain = Promise.resolve();
  let lastRequestStartedAt = 0;
  const latestCandleAt = new Map();

  function scheduledFetch(url, init) {
    const task = requestChain.then(async () => {
      const wait = Math.max(0, 120 - (Date.now() - lastRequestStartedAt));
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      lastRequestStartedAt = Date.now();
      return fetchImpl(url, init);
    });
    requestChain = task.catch(() => {});
    return task;
  }

  async function get(path, params = {}) {
    const url = new URL(API_BASE + path);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    const response = await scheduledFetch(url.toString(), {
      method: "GET",
      cache: "no-store",
      headers: { Accept: "application/json" }
    });
    if (!response.ok) {
      const error = new Error("Gate TradFi HTTP " + response.status);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  async function fetchSymbols() {
    const payload = await get("/symbols");
    const data = unwrapData(payload, "symbols");
    if (!Array.isArray(data.list)) throw new Error("Gate TradFi symbol list is invalid");
    return data.list.filter(item => item && typeof item.symbol === "string");
  }

  async function fetchTicker(symbol) {
    symbol = assertSymbol(symbol);
    const payload = await get("/symbols/" + encodeURIComponent(symbol) + "/tickers");
    return normalizeGateTradFiTicker(symbol, payload);
  }

  async function fetchCandles(symbol, timeframe, { beginTime, endTime, limit = 500 } = {}) {
    symbol = assertSymbol(symbol);
    const klineType = TIMEFRAME_TYPES[timeframe];
    if (!klineType) throw new TypeError("Unsupported Gate TradFi timeframe");
    const boundedLimit = Math.max(1, Math.min(500, Math.trunc(Number(limit) || 500)));
    const payload = await get("/symbols/" + encodeURIComponent(symbol) + "/klines", {
      kline_type: klineType,
      begin_time: beginTime,
      end_time: endTime,
      limit: boundedLimit
    });
    const data = unwrapData(payload, "klines");
    if (!Array.isArray(data.list)) throw new Error("Gate TradFi kline list is invalid");
    return data.list.map(normalizeGateTradFiCandle).filter(Boolean).sort((a, b) => a.t - b.t);
  }

  async function pollOnce() {
    if (destroyed || isPaused()) return false;
    const run = ++generation;
    const tasks = [];
    for (const symbol of SYMBOLS) {
      tasks.push((async () => {
        const ticker = await fetchTicker(symbol);
        if (!destroyed && run === generation) onTicker(ticker);
      })().catch(error => onError({ symbol, kind: "ticker", error })));
      for (const timeframe of Object.keys(TIMEFRAME_TYPES)) {
        tasks.push((async () => {
          const key = symbol + "|" + timeframe;
          const previous = latestCandleAt.get(key) || 0;
          const step = timeframe === "1H" ? 3600 : timeframe === "4H" ? 14400 : 86400;
          const candles = await fetchCandles(symbol, timeframe, {
            beginTime: previous ? Math.max(0, previous - step) : undefined,
            limit: previous ? 5 : 500
          });
          if (candles.length) latestCandleAt.set(key, Math.max(previous, candles[candles.length - 1].t));
          if (!destroyed && run === generation) onCandles({ symbol, timeframe, candles });
        })().catch(error => onError({ symbol, timeframe, kind: "candles", error })));
      }
    }
    await Promise.all(tasks);
    return !destroyed && run === generation;
  }

  function schedule() {
    if (!running || destroyed || timer !== null) return;
    timer = setTimeout(async () => {
      timer = null;
      if (!running || destroyed) return;
      await cycle.catch(() => {});
      if (!running || destroyed) return;
      if (!isPaused()) {
        cycle = pollOnce().catch(error => onError({ kind: "cycle", error }));
        await cycle;
      }
      schedule();
    }, pollIntervalMs);
  }

  function start() {
    if (destroyed || running) return false;
    running = true;
    cycle = pollOnce().catch(error => onError({ kind: "cycle", error }));
    schedule();
    return true;
  }

  function suspend() {
    if (destroyed || !running) return;
    running = false;
    generation++;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function resume() {
    if (destroyed || running) return false;
    running = true;
    cycle = pollOnce().catch(error => onError({ kind: "cycle", error }));
    schedule();
    return true;
  }

  function destroy() {
    if (destroyed) return;
    suspend();
    destroyed = true;
    generation++;
  }

  return Object.freeze({
    fetchSymbols,
    fetchTicker,
    fetchCandles,
    pollOnce,
    start,
    suspend,
    resume,
    destroy,
    get state() {
      return Object.freeze({ running, destroyed, pollIntervalMs, symbols: SYMBOLS, timeframes: Object.keys(TIMEFRAME_TYPES) });
    }
  });
}
