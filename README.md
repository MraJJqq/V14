# VEGAS V14 · Gate

V14 is a standalone Gate-based application. Its presentation and interaction modules retain proven implementations; the market adapter and native candle periods are Gate-specific.

- Instruments: BTC, HYPE, XAU, CL, SKHYNIX, MU, OPENAI, MSFT, GOOGL, SPCX, NVDA.
- Native periods: 15m, 30m, 1H, 4H, 8H.
- Presentation and interaction: established K-line/EMA view, drawing tools, logo, rolling cards, page lifecycle, symbol rotation and timeframe transitions.
- Market adapter: Gate USDT perpetual futures REST + WebSocket.
- Data lifecycle: cache-first rendering, IndexedDB persistence, independent background history repair, real-time candle ingestion, and non-blocking EMA preparation.

Run validation with `npm test`.
