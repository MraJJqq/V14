# VEGAS V14 · Gate

V14 is rebuilt on the V13 presentation and interaction baseline. The market-data adapter is Gate USDT perpetual futures.

- Instruments: BTC, HYPE, XAU, CL, SKHYNIX, MU, OPENAI, MSFT, GOOGL, SPCX, NVDA.
- Native Gate candle periods: 15m, 30m, 1H, 4H, 8H.
- UI baseline: V13 K-line view, EMA overlay, drawing tools, logo, rolling cards and timeframe wheel.
- Market pipeline: Gate REST history/latest + Gate WebSocket candles/tickers + IndexedDB cache + backfill and maintenance recovery.

Run validation with `npm test`.
