# V14 architecture

## Baseline
The UI and interaction layer is carried forward from V13: full-screen layout, K-line/EMA rendering, viewport state, drawing tools, logo module, rolling cards, page lifecycle and symbol/timeframe transition behavior.

## Gate adapter
- Gate USDT perpetual REST: `https://api.gateio.ws/api/v4/futures/usdt`
- Gate WebSocket: `wss://fx-ws.gateio.ws/v4/ws/usdt`
- Native periods: `15m`, `30m`, `1H`, `4H`, `8H`.
- Gate contract IDs use the `_USDT` suffix.

## K-line lifecycle
1. Read the selected series from IndexedDB and render available cache.
2. Start latest-data reconciliation and historical backfill.
3. Subscribe to all configured native periods over Gate WebSocket.
4. Reject stale out-of-order pushes while allowing equal-time updates to the active candle.
5. Verify cache/time coverage, recover missing ranges and retry failed repairs.
6. Rebuild and persist EMA from closed candles; render through the V13 EMA overlay.
7. Suspend/resume REST maintenance and WebSocket subscriptions with page lifecycle events.

## Ownership
V14 runtime owns the UI lifecycle and Gate service wiring. The Gate controller owns candle persistence, latest reconciliation, EMA persistence and rendering handoff. The backfill system owns historical coverage and recovery. The maintenance coordinator serializes lifecycle-triggered maintenance.
