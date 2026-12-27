// Drizzle schema for the virtual crypto exchange (all funds are simulated).
//
// Money/price/qty columns are REAL (floats) and every write path rounds with
// the shared helpers in actions.ts: prices to the pair's Binance tick
// decimals, quantities to the pair's step decimals, money to 2 decimals.

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Singleton row (id = 1): cash balance plus settlement bookkeeping.
export const accountState = sqliteTable("account_state", {
  id: integer("id").primaryKey(),
  cash: real("cash").notNull(),
  // JSON array of { t: ms epoch, v: total equity } points for the curve.
  equityCurve: text("equity_curve").notNull().default("[]"),
  // Last funding boundary (UTC 00/08/16) already settled, ms epoch.
  lastFundingMs: integer("last_funding_ms").notNull().default(0),
  // Last time the 1m-candle settlement checks ran, ms epoch.
  lastCheckMs: integer("last_check_ms").notNull().default(0),
  roundStartedMs: integer("round_started_ms").notNull().default(0),
});

export const spotHoldings = sqliteTable("spot_holdings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  symbol: text("symbol").notNull().unique(),
  qty: real("qty").notNull(),
  avgCost: real("avg_cost").notNull(),
});

export const orders = sqliteTable("orders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  market: text("market", { enum: ["spot", "futures"] }).notNull(),
  symbol: text("symbol").notNull(),
  // spot: buy/sell; futures open: long/short.
  side: text("side", { enum: ["buy", "sell", "long", "short"] }).notNull(),
  type: text("type", { enum: ["market", "limit"] }).notNull(),
  limitPrice: real("limit_price"),
  // Snapshot reference: avg cost for a spot limit sell (frozen at placement).
  refPrice: real("ref_price"),
  qty: real("qty").notNull(),
  amountUsdt: real("amount_usdt").notNull(),
  leverage: integer("leverage"),
  margin: real("margin"),
  status: text("status", {
    enum: ["pending", "filled", "cancelled", "liquidated"],
  }).notNull(),
  fillPrice: real("fill_price"),
  fee: real("fee").notNull().default(0),
  slippageCost: real("slippage_cost").notNull().default(0),
  grossPnl: real("gross_pnl"),
  fundingTotal: real("funding_total").notNull().default(0),
  netPnl: real("net_pnl"),
  positionId: integer("position_id"),
  // Optional reason typed at placement; carried into the trade review
  // snapshot when a limit order eventually fills.
  openReason: text("open_reason").notNull().default(""),
  note: text("note").notNull().default(""),
  createdMs: integer("created_ms").notNull(),
  filledMs: integer("filled_ms"),
});

export const futuresPositions = sqliteTable("futures_positions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  symbol: text("symbol").notNull(),
  side: text("side", { enum: ["long", "short"] }).notNull(),
  leverage: integer("leverage").notNull(),
  qty: real("qty").notNull(),
  entryPrice: real("entry_price").notNull(),
  // Reference (pre-slippage) price at open, for the bill's gross PnL.
  refEntryPrice: real("ref_entry_price").notNull(),
  openSlippage: real("open_slippage").notNull().default(0),
  margin: real("margin").notNull(),
  openFee: real("open_fee").notNull(),
  // Cumulative net funding cost charged to this position (+ paid, - received).
  fundingPaid: real("funding_paid").notNull().default(0),
  status: text("status", { enum: ["open", "closed", "liquidated"] }).notNull(),
  closePrice: real("close_price"),
  closeFee: real("close_fee").notNull().default(0),
  grossPnl: real("gross_pnl"),
  netPnl: real("net_pnl"),
  openedMs: integer("opened_ms").notNull(),
  closedMs: integer("closed_ms"),
});

// One row per completed money event; the five-way split is the audit trail.
export const bills = sqliteTable("bills", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", {
    enum: ["spot_trade", "futures_open", "futures_close", "liquidation", "funding"],
  }).notNull(),
  symbol: text("symbol"),
  description: text("description").notNull(),
  grossPnl: real("gross_pnl").notNull().default(0),
  fee: real("fee").notNull().default(0),
  slippage: real("slippage").notNull().default(0),
  // Funding cost borne by the user (+ paid, - received).
  funding: real("funding").notNull().default(0),
  net: real("net").notNull().default(0),
  createdMs: integer("created_ms").notNull(),
});

// One row per finished round, written by the reset action before wiping.
// equityCurve archives that round's full lifetime curve (JSON array of
// { t, v, k }) so a reset never mixes rounds and the old trajectory stays
// viewable; null for rounds finished before archiving existed.
export const historyRounds = sqliteTable("history_rounds", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  finalEquity: real("final_equity").notNull(),
  totalPnl: real("total_pnl").notNull(),
  tradeCount: integer("trade_count").notNull(),
  liquidationCount: integer("liquidation_count").notNull(),
  startedMs: integer("started_ms").notNull(),
  endedMs: integer("ended_ms").notNull(),
  equityCurve: text("equity_curve"),
});

// One row per reviewed trade, written ONLY when a trade actually fills
// (futures open / close / liquidation, spot buy / sell) — no operation,
// no record. Each event stores the scene exactly as it was: a snapshot
// of 32 x 15m candles with volume ending at the event plus RSI14, MACD,
// volume ratio, open interest and funding rate (older rows hold the
// previous 80 x 15m + 60 x 1h shape), the price, total equity and
// position ratio at that moment. The full fluctuation timeline around
// the trade lives in tradeTimelineCandles below. Futures rows pair the
// open and close snapshots of one position and track the best and worst
// unrealized PnL seen while it was held. Rows survive account resets
// (they are the trading journal, not account state); open fields stay
// null when a position opened before reviews existed.
export const tradeReviews = sqliteTable("trade_reviews", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", { enum: ["futures", "spot"] }).notNull(),
  symbol: text("symbol").notNull(),
  side: text("side", { enum: ["buy", "sell", "long", "short"] }).notNull(),
  leverage: integer("leverage"),
  qty: real("qty").notNull(),
  margin: real("margin"),
  positionId: integer("position_id"),
  // "reset": position was still open when the account was reset, so the
  // journal row is closed out at the reset moment instead of showing
  // 持仓中 forever for a position that no longer exists.
  status: text("status", {
    enum: ["open", "closed", "liquidated", "filled", "reset"],
  }).notNull(),
  openMs: integer("open_ms").notNull(),
  openPrice: real("open_price").notNull(),
  openRefPrice: real("open_ref_price"),
  openFundingRate: real("open_funding_rate"),
  openEquity: real("open_equity"),
  // Margin (futures) or trade amount (spot) as % of total equity.
  openPositionRatio: real("open_position_ratio"),
  // JSON { source, capturedMs, m15: Candle[80], h1: Candle[60] }.
  openSnapshot: text("open_snapshot"),
  closeMs: integer("close_ms"),
  closePrice: real("close_price"),
  closeRefPrice: real("close_ref_price"),
  closeFundingRate: real("close_funding_rate"),
  closeEquity: real("close_equity"),
  closePositionRatio: real("close_position_ratio"),
  closeSnapshot: text("close_snapshot"),
  // Best / worst unrealized PnL observed while held (price move only,
  // before fees), with the moment and price that produced it.
  maxUpnl: real("max_upnl"),
  maxUpnlMs: integer("max_upnl_ms"),
  maxUpnlPrice: real("max_upnl_price"),
  minUpnl: real("min_upnl"),
  minUpnlMs: integer("min_upnl_ms"),
  minUpnlPrice: real("min_upnl_price"),
  grossPnl: real("gross_pnl"),
  fundingTotal: real("funding_total").notNull().default(0),
  netPnl: real("net_pnl"),
  // Open interest (base-asset units, e.g. BTC) at the open / close
  // moment, and JSON indicator packs { rsi14, macdDif, macdDea,
  // macdHist, volRatio } computed on 15m candles ending at the event.
  openOi: real("open_oi"),
  closeOi: real("close_oi"),
  openIndicators: text("open_indicators"),
  closeIndicators: text("close_indicators"),
  // Last time the timeline sync (pre / hold / post capture, backfill or
  // post-completion) ran for this review; throttles repeat attempts.
  timelineSyncedMs: integer("timeline_synced_ms").notNull().default(0),
  openReason: text("open_reason").notNull().default(""),
  reviewNote: text("review_note").notNull().default(""),
  createdMs: integer("created_ms").notNull(),
  updatedMs: integer("updated_ms").notNull(),
});

// Full fluctuation timeline per reviewed trade, in three phases:
//   pre  — the 24h before the open/fill, 1-minute candles backfilled
//          from exchange history at the moment the trade fills;
//   hold — every 1-minute candle while a futures position is open,
//          appended on each settlement run, with open interest, the
//          funding rate of its settlement cycle and unrealized PnL at
//          the candle close;
//   post — the 4h after the close/fill, 15-minute candles, filled in
//          as that time passes (so a review can show whether the exit
//          was early).
// 1-minute rows are kept for 90 days, then degraded in place to
// 15-minute rows (same phase) and kept permanently — nothing is
// deleted outright, resolution just steps down. Rows survive account
// resets together with their review.
export const tradeTimelineCandles = sqliteTable("trade_timeline_candles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  reviewId: integer("review_id").notNull(),
  phase: text("phase", { enum: ["pre", "hold", "post"] }).notNull(),
  intervalMin: integer("interval_min").notNull(),
  // Candle start, ms epoch.
  t: integer("t").notNull(),
  o: real("o").notNull(),
  h: real("h").notNull(),
  l: real("l").notNull(),
  c: real("c").notNull(),
  v: real("v").notNull(),
  // Open interest in base-asset units (5-minute exchange series mapped
  // onto each minute); null when the exchange no longer serves that
  // far back — never interpolated or invented.
  oi: real("oi"),
  // Funding rate of the settlement cycle this candle belongs to.
  fundingRate: real("funding_rate"),
  // Unrealized PnL at candle close (hold phase only, before fees).
  upnl: real("upnl"),
  source: text("source").notNull().default(""),
});

// Profit-trigger auto-close rules (futures only): when the position's
// estimated net PnL (after open/close fees, slippage and funding) reaches
// targetNetPnl, the WHOLE position is closed at market — never partially.
// One active rule per position (creating a new one replaces the old).
// The server watcher samples the price every 2s inside a 40s window each
// minute and back-checks 1m candle extremes once a minute, so the rule
// keeps working with the page closed; checkLog keeps the most recent
// checks (JSON array of { t, price, estNetPnl, marketAgeMs, note }) so
// the UI can show exactly when it last looked and what it saw. Rows are
// local-only like everything else and are wiped on account reset.
export const profitTriggerRules = sqliteTable("profit_trigger_rules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  positionId: integer("position_id").notNull(),
  symbol: text("symbol").notNull(),
  side: text("side", { enum: ["long", "short"] }).notNull(),
  // Net-profit target in USDT; trigger when estimated net PnL >= this.
  targetNetPnl: real("target_net_pnl").notNull(),
  // Reference price at which estimated net PnL equals the target,
  // recomputed on every check (funding moves it); null until first check.
  triggerPrice: real("trigger_price"),
  status: text("status", {
    enum: ["active", "triggered", "cancelled"],
  }).notNull(),
  createdMs: integer("created_ms").notNull(),
  updatedMs: integer("updated_ms").notNull(),
  // Last watcher check: when, the price it saw, the estimated net PnL
  // at that price, and how old that quote was (ms). lastCheckNote says
  // what kind of check it was / why it did not trigger.
  lastCheckedMs: integer("last_checked_ms").notNull().default(0),
  lastPrice: real("last_price"),
  lastEstNetPnl: real("last_est_net_pnl"),
  lastMarketAgeMs: integer("last_market_age_ms"),
  lastCheckNote: text("last_check_note").notNull().default(""),
  // JSON array, most recent last, capped server-side.
  checkLog: text("check_log").notNull().default("[]"),
  // 1m-candle back-check cursor: start ms of the last completed candle
  // already examined for a needle through the trigger price. Seeded to
  // the creation minute so pre-creation extremes are never retroactive.
  lastCandleT: integer("last_candle_t").notNull().default(0),
  lastCandleCheckMs: integer("last_candle_check_ms").notNull().default(0),
  triggeredMs: integer("triggered_ms"),
  triggeredPrice: real("triggered_price"),
  triggeredNetPnl: real("triggered_net_pnl"),
  cancelledMs: integer("cancelled_ms"),
  // manual_close | liquidated | position_closed | replaced | user
  cancelReason: text("cancel_reason").notNull().default(""),
});
