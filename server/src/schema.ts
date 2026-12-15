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
