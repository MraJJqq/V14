# VEGAS V14 · Gate.io

V14 preserves the V13 presentation and interaction layer while replacing the market-data path with Gate.io USDT perpetual futures native REST and WebSocket feeds. V13 remains unchanged. Deployment is disabled until explicitly approved.

## UI preservation
- The V13 page shell, cards, logo module, drawing tools, K-line view, EMA overlay, responsive styles and interaction code are retained.
- V14 only changes the instrument catalog binding, five-period wheel values and V14 storage/release namespaces.
- No chart resampling or synthetic timeframe aggregation is used.

## Market data
- Instruments are validated against Gate `GET /api/v4/futures/usdt/contracts`.
- Native intervals: `15m`, `30m`, `1h`, `4h`, `8h`.
- Historical candles: `GET /api/v4/futures/usdt/candlesticks`, with UTC+8 alignment and bounded 2,000-candle time windows.
- Live candles and tickers: `wss://fx-ws.gateio.ws/v4/ws/usdt`, channels `futures.candlesticks` and `futures.tickers`.
- WebSocket heartbeat uses Gate's `futures.ping` / `futures.pong` protocol; subscription requests carry IDs for acknowledgement tracking.
- K-lines are cached in V14 IndexedDB. Cache continuity, UTC+8 boundary alignment and latest-closed-candle time checks trigger automatic repair with bounded retry.
- EMA is calculated locally from closed candles and cached separately from K-line rows.

## Runtime layers
1. **UI shell** — V13 presentation modules retained as the visual baseline.
2. **V14 coordinator** — `modules/v14-runtime.js`; symbol/timeframe transitions and lifecycle.
3. **Gate transport** — `kline/gate-websocket-subscriptions.js`; native candle/ticker feeds, heartbeat, acknowledgements and reconnect.
4. **Series controller** — `kline/gate-kline-controller.js`; REST history, IndexedDB, UTC+8 integrity checks, background repair and EMA cache.
5. **Indicators and rendering** — existing V13 EMA engine and chart renderer, fed by the Gate controller.
6. **Isolation** — V14 IndexedDB, localStorage, service-worker cache, updater and drawing/viewport keys.

## Validate
- Node.js 22+: `npm test`.
- GitHub Actions runs static and contract tests on each push.
- Real contract availability, live exchange responses, browser rendering and long-running reconnect behavior still require a live browser/device verification. Static CI cannot prove those runtime properties.
- Automatic deployment is disabled. Do not deploy until the full live verification and explicit approval are complete.
