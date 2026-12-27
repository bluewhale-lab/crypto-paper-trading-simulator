# Crypto Paper Trading Simulator · 虚拟币模拟交易所

[中文](README.md) | English

![Version](https://img.shields.io/badge/version-v0.6.0-blueviolet)
![Data](https://img.shields.io/badge/market%20data-Binance%20public%20API-2ea44f)
![Funds](https://img.shields.io/badge/funds-virtual%20USDT-blue)
![Spot](https://img.shields.io/badge/spot%20%2B%20perpetuals-1--20x-orange)
![License](https://img.shields.io/badge/license-MIT-lightgrey)

Current version: **v0.6.0** (standalone edition: runs on your own machine, used from your browser)

A cryptocurrency paper-trading simulator wired to **real market data** with **virtual funds**: spot + USDT-margined perpetuals with slippage, fees, dynamic liquidation prices and funding-rate settlement. The prices are real, the money is fake, and the rules follow real-exchange conventions.

## Platform support

| Platform | Status |
| --- | --- |
| Desktop (Windows / macOS / Linux) | ✅ Runs locally, used in the browser (current release) |
| Mobile (iOS / Android) | No native app yet; the UI is responsive and works in mobile browsers |

> A mobile app may land in a later release if there is enough demand — feel free to open an Issue to nudge the project along.

## Screenshots

| Desktop | Mobile |
| --- | --- |
| ![Desktop](docs/screenshot-desktop.png) | ![Mobile](docs/screenshot-mobile.png) |

Dark trading terminal in pure black with a fluorescent lime-green accent: an asset card on top (large total-equity figure + equity curve), and below it a market card combining the pair strip, latest price, 24h stats, candlestick chart (15m / 1h / 4h / 1d, with moving averages and volume), order-book depth and the order panel, followed by positions / open orders / order history / bills / past rounds. Large rounded cards and capsule buttons; mobile-first, with a three-column layout on desktop.

## Run it locally (standalone)

This repository runs on its own: a single Bun process serves the trading API, the web UI, and a settlement job that ticks every 60 seconds. No hosting platform required.

**How it runs: on your own machine.** The server runs on your computer and you use it from your browser. Your account and trading data live only in a local `data.db` file and **never leave your machine** — the only outbound traffic is fetching public market data. Market data is multi-source: Binance is primary, with Bybit and OKX as automatic fallbacks. Note that **Binance is access-restricted in some regions**; if Binance is unreachable where you are, the app automatically switches to a fallback source, which may briefly delay quotes.

Requirements:

- [Bun](https://bun.sh) 1.x (runtime + package manager)
- Network access to the Binance / Bybit / OKX public market-data APIs

Easiest way (recommended for beginners):

- **Windows**: double-click `start.bat` — it checks for Bun, installs dependencies, starts the server, and opens your browser.
- **Mac / Linux**: run `./start.sh` (or `bash start.sh`) in the project folder — same flow.

Or the two manual commands:

```bash
bun install
bun start
```

Then open **http://localhost:3000** in your browser (change the port with the `PORT` environment variable).

Notes:

- `bun start` builds the frontend into `dist/` first, then starts the server; `bun run build` only builds.
- Account data is stored in `data.db` (SQLite) in the project root and the tables are created automatically on first launch. Delete it to start over with a fresh account; override the path with the `DATA_DB` environment variable.
- Market data and funding rates come from public APIs — no API key needed. All funds are virtual USDT.

## Features

- **12 USDT pairs**: BTC, ETH, SOL, BNB, XRP, DOGE, ADA, AVAX, LINK, LTC, TRX, DOT
- **Spot**: market / limit orders; limit orders fill on 1-minute-candle touches, can be cancelled, and frozen funds are refunded in full
- **Perpetuals**: isolated margin per position, 1–20x leverage, long and short, market / limit entries, one-click close
- **Dynamic liquidation price**: recomputed live from position equity, judged on 1-minute candle highs/lows, settled at the liquidation price, position locked after liquidation
- **Funding**: real Binance funding rates, settled every 8 hours (UTC 00 / 08 / 16), with missed settlements back-filled automatically
- **Five-line bills**: every trade is split into gross PnL / fees / slippage cost / funding / net PnL, and the sum of all bills reconciles exactly with the account's total PnL
- **Round history**: resetting the account archives the finished round (final equity, total PnL, trade count, liquidation count)
- Auto-refresh while the page is open (60s) plus a manual refresh button, with the market-data timestamp shown on the page

## Trading rules

| Item | Spot | Perpetuals (isolated) |
| --- | --- | --- |
| Fee | 0.1% (each side) | 0.05% (open and close) |
| Slippage | 0.05% on market orders (buy ×1.0005 / sell ×0.9995); none on limit orders | Same as spot |
| Leverage | — | 1–20x |
| Maintenance margin rate | — | 0.5% |
| Minimum order | 10 USDT | 10 USDT |
| Starting virtual balance | 100,000 USDT (resettable) | Same account as spot |

Liquidation price formulas (adjusted dynamically as position margin changes):

- Long: `entry × (1 − 1/leverage) / (1 − 0.005)`
- Short: `entry × (1 + 1/leverage) / (1 + 0.005)`

Margin-ratio warnings come in two stages: yellow, then red. A position's maximum loss is capped at its own margin — no negative equity, no spillover to other positions.

## Tech stack

- Frontend: React + TypeScript
- Backend: Bun + TypeScript server actions + SQLite (Drizzle migrations), one process serving the frontend and the settlement timer
- Market data: Binance public API (official public data domain as primary), Bybit / OKX automatic fallbacks; funding rates from Binance futures premiumIndex

## About this project

The requirements and trading-rule design are the author's own; implementation was AI-assisted. It is a learning project: the point is not the UI, but getting the core exchange rules — slippage, fees, liquidation judgement, funding, and bill reconciliation — right, to the cent.

## Contact

For questions and feature requests, please open an Issue — or reach out by email: zyun67472@gmail.com

## Changelog

- **v0.6.0** (2026-12-27): UI 1.4 trading-interaction polish + profit-trigger auto close. Click order-book levels to fill limit price, quantity slider, chart period anti-double-tap and scroll mis-tap guards; restrained aurora background, icons and Chinese names for all 12 pairs, price pulse, glowing equity curve, dollar-green breathing total-assets display; market page split into futures long/short and spot buy/sell entries; record amounts no longer overlap; live price merged into the forming candle, drag to browse history, single-row periods (1m/5m/15m/30m/1h/4h + dropdown), futures trade markers as circled long/short characters (green open, red close); prominent one-tap full-close button with partial close as a small entry. Server: 12-pair quote cache with staleness guard (fill within 5s, refresh then fill at 5-15s, reject beyond 15s), instant fills with async review backfill; new profit-trigger auto close — set a net-profit target on a futures position and the server watches with a 40s-per-minute 2s sampling window plus 1-minute candle extreme back-check, closing the whole position on touch, with a rule card showing check time, estimated net profit, quote age and check log. Note: docs screenshots still show the previous UI; updated screenshots pending. Existing databases migrate automatically; user data stays local and is never sent back.
- **v0.5.0** (2026-12-21): Muse UI 1.3 frozen — five-tab bottom navigation (Home/Market/Trade/Assets/Records), Neon pure-black fluorescent and Pro deep blue-black themes with local persistence, large market price integrated with the candlestick chart; 11 chart periods with swipe selection that remembers period and symbol, one-finger drag / pinch zoom / long-press crosshair / double-tap reset, EMA/MACD/RSI/KDJ/BOLL/VOL indicator toggles, in-app price alerts; refined visual hierarchy and interaction feedback (press scale, page fade, theme transition), fixing period-capsule clipping and buy/sell buttons hidden under the bottom navigation. Trading engine and rules unchanged; existing databases migrate automatically without data loss.
- **v0.4.1** (2026-12-20): Trade reviews upgraded to a full fluctuation record — 24h of 1-minute candles before the open (backfilled from exchange history at the fill), every 1-minute candle while held with open interest, funding rate and unrealized PnL, and 4h of 15-minute candles after the close; open/close snapshots store 32 x 15m candles plus RSI14, MACD, volume ratio, open interest and funding rate. Minute rows are kept for 90 days, then degraded to 15-minute rows and kept permanently — nothing is deleted; older trades backfill automatically when their review is opened. Trading rules unchanged; existing databases migrate automatically without data loss.
- **v0.4.0** (2026-12-17): Trade review records — every fill automatically saves the candle and account scene at that moment, with entry/exit markers and review notes; plus bug fixes. Trading rules unchanged.
- **v0.3.0** (2026-12-16): Equity-curve system upgrade — the hour/day/week/month/all period switcher is gone, replaced by a full lifetime equity curve: recorded continuously from account opening, full view by default, a detail mode you can swipe through, tap any point for its time, equity and change, all-time high/low/latest stats, and render-only downsampling that never deletes raw records. Recording rules: every fill is recorded, equity moves over 0.1% are recorded (at most one per 5 minutes), plus an hourly fallback point; unchanged equity no longer writes flat points. Resetting archives the whole curve into the round history, and each new round records independently. Visuals: thick glowing line with dot-gradient fill, a dashed 100k principal baseline with magenta fill below it, capsule labels for high/low/latest that never sit on the line, a dimmed reset button with confirmation, top safe-area padding, and the third ticker card fully visible. Trading rules unchanged; existing databases migrate automatically without data loss.
- **v0.2.1** (2026-12-07): A brand-new visual design — pure-black background, fluorescent lime-green primary color, magenta for down moves, large rounded cards and capsule buttons; the old Binance-yellow palette is gone. Asset-card layering with a large total-equity figure, an integrated market card, more breathing room in the candlestick chart with refined moving-average/volume rendering, and a unified corner-radius system (24px large cards / 18px small cards / 22px dialogs). Also fixes mobile and desktop sizing (anti-overflow grid tracks, 2x2 24h stats, rebalanced three-column desktop layout). Visual-only update: features and trading rules unchanged. Also synced from the platform edition: order-book depth (10 levels per side) and candle volume data (read-only market data).
- **v0.2** (2026-12-06): Standalone edition — no hosting-platform dependency; Bun local server + local SQLite, one-click start scripts (start.bat / start.sh), bilingual README.
- **v0.1** (2026-12-06): First public release — spot and USDT-margined perpetual paper trading across 12 pairs, with slippage, fees, dynamic liquidation prices, funding settlement and five-line bills.

## Disclaimer

For learning and simulation only. It connects to no real exchange account, involves no real funds, and is not investment advice. Cryptocurrency derivatives are extremely risky; never treat simulated results as a basis for live trading.

## License

MIT
