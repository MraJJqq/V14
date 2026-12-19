# VEGAS V14 · Gate

V14 uses the V13 system template. The only product-level differences are the Gate market-data adapter and Gate-native candle periods.

- Instruments: BTC, HYPE, XAU, CL, SKHYNIX, MU, OPENAI, MSFT, GOOGL, SPCX, NVDA.
- Native periods: 15m, 30m, 1H, 4H, 8H.
- Presentation and interaction: V13 K-line/EMA view, drawing tools, logo, rolling cards, page lifecycle, symbol rotation and timeframe transitions.
- Market adapter: Gate USDT perpetual futures REST + WebSocket.
- Data lifecycle: cache-first rendering, IndexedDB persistence, independent background history repair, real-time candle ingestion, and non-blocking EMA preparation.

Run validation with `npm test`.
