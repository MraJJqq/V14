# V14 architecture

## Template contract

V14 is an independent Gate-based application. It retains proven presentation and interaction implementations while using Gate REST/WebSocket market data and native timeframes (15m, 30m, 1H, 4H, 8H).

The following established implementations remain active: K-line view and viewport, EMA engine and overlay, drawing tools, logo module, rolling cards, timeframe wheel, lifecycle handling, symbol rotation, transition timing, pause behavior, cache-first rendering and background EMA preparation.

## Gate adapter

- REST base: `https://api.gateio.ws/api/v4/futures/usdt`
- WebSocket: `wss://fx-ws.gateio.ws/v4/ws/usdt`
- Native intervals: `15m`, `30m`, `1h`, `4h`, `8h`.
- Contract mapping: the V14 catalog symbols map to Gate `*_USDT` contract identifiers.
- Futures candle history uses Gate's object response fields `t/o/h/l/c/v/sum`; WebSocket candles use the same OHLCV fields.
- Historical requests use `from/to` Unix seconds without `limit`; request windows are bounded below Gate's 2,000-candle maximum.

## K-line and EMA lifecycle

1. Read the selected Gate series from the V14-specific IndexedDB cache.
2. Render available K-line cache immediately; do not block chart display on history or EMA validation.
3. Reconcile latest REST candles and backfill historical ranges in the background.
4. Subscribe to every configured instrument and all five native Gate intervals.
5. Persist real-time candle updates asynchronously; detect gaps and trigger targeted repair.
6. Build EMA only from closed candles. Prepare/rebuild EMA in the background and carry the last closed EMA value across the forming candle for display.
7. Keep bounded in-memory K-line, metadata and EMA hot caches; invalidate them on writes and cross-tab updates.
8. Suspend/resume REST repair and WebSocket subscriptions with page lifecycle events.

## Storage isolation

V14 uses its own Gate cache database and V14 local-storage namespaces. Legacy viewport state is read only through explicit migration paths: the global V6 viewport record is normalized and migrated once, and per-series V6 viewport keys are removed only after the V14 record is successfully persisted. Market data, drawing data and coordination remain in their V14-specific storage namespaces. The full-screen layout uses V14-prefixed CSS custom properties.
