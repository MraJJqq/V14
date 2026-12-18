# VEGAS V14 architecture

## Design boundary
V14 keeps the V13 UI and interaction system. Only market-data transport, storage namespaces, timeframe values and runtime coordination are V14-specific. V13 source and deployment are not modified.

## Data flow
`Gate REST history + Gate WS updates → normalization → unified Gate controller → V14 IndexedDB → K-line view + EMA overlay`

The controller loads cached candles first. Historical pages are written incrementally in the background. WebSocket updates enter the same controller and persistence path. EMA uses closed candles only; an unfinished candle may be rendered as price data but is excluded from the EMA source series.

## Native timeframes
| UI value | Gate REST/WS interval | Seconds |
|---|---|---:|
| 15m | 15m | 900 |
| 30m | 30m | 1800 |
| 1H | 1h | 3600 |
| 4H | 4h | 14400 |
| 8H | 8h | 28800 |

REST requests specify `timezone=utc8`; local integrity checks validate UTC+8 candle boundaries. No synthetic aggregation is performed.

## Integrity and recovery
- **Cache rule:** detect missing timestamps between adjacent cached candles and reject misaligned timestamps.
- **Time rule:** compare the newest closed candle with the latest candle expected from Gate server time.
- **Repair:** backfill historical pages from the contract creation boundary when available; otherwise use the earliest locally known point or a bounded fallback. Repair retries use exponential backoff.
- **Realtime:** WebSocket candle updates are merged by timestamp; socket loss triggers a universe resync. Gate ping/pong detects a half-open connection.
- **EMA:** closed-candle source signature and timestamp list validate the separate EMA cache.

## Isolation
- IndexedDB: `vegas-v14-gate-cache`
- Drawings: `vegas-v14-drawings:`
- Viewport: `vegas-v14-kline-viewport-v1`
- Selected timeframe / random start: `vegas-v14-*`
- Service worker: `vegas-v14-static-*`
- Updater: `vegas-v14-update-reload:`

## Known verification boundary
Automated tests verify syntax, wiring, configured intervals, storage isolation and required Gate protocol contracts. They do not prove that every configured instrument exists as a live Gate USDT perpetual contract or that every browser/device can maintain the WebSocket. Those checks require live runtime verification before release.
