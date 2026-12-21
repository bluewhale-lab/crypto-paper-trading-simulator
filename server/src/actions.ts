// Virtual crypto exchange — server actions.
//
// All funds are simulated. Market data comes from public exchange APIs
// (Binance first, Bybit second, OKX as a reachable fallback; no keys).
// Every refresh / trade / hourly settleCheck runs the settlement engine:
// pending limit fills, liquidation checks and missed funding settlements,
// all judged on 1-minute candles per the agreed rules.

import { defineAction, z, type ActionsModule, type Ctx } from "./runtime";
import {
  and, asc, desc, eq, gte, inArray, lt, lte, or, sql,
} from "drizzle-orm";
import * as schema from "./schema";

// ---------------------------------------------------------------- constants

export const SYMBOLS = [
  "BTC", "ETH", "SOL", "BNB", "XRP", "DOGE",
  "ADA", "AVAX", "LINK", "LTC", "TRX", "DOT",
] as const;
type Sym = (typeof SYMBOLS)[number];

// Price/qty decimals per pair, from Binance exchangeInfo (tickSize/stepSize).
const PRECISION: Record<Sym, { priceDec: number; qtyDec: number }> = {
  BTC: { priceDec: 2, qtyDec: 5 },
  ETH: { priceDec: 2, qtyDec: 4 },
  SOL: { priceDec: 2, qtyDec: 3 },
  BNB: { priceDec: 2, qtyDec: 3 },
  XRP: { priceDec: 4, qtyDec: 1 },
  DOGE: { priceDec: 5, qtyDec: 0 },
  ADA: { priceDec: 4, qtyDec: 1 },
  AVAX: { priceDec: 3, qtyDec: 2 },
  LINK: { priceDec: 3, qtyDec: 2 },
  LTC: { priceDec: 2, qtyDec: 3 },
  TRX: { priceDec: 4, qtyDec: 1 },
  DOT: { priceDec: 3, qtyDec: 2 },
};

const INITIAL_CASH = 100_000;
const SPOT_FEE_RATE = 0.001; // 0.1%
const FUTURES_FEE_RATE = 0.0005; // 0.05%
const SLIPPAGE_RATE = 0.0005; // 0.05% on market orders
const MAINT_RATE = 0.005; // maintenance margin rate 0.5%
const FUNDING_INTERVAL_MS = 8 * 3600 * 1000; // UTC 00:00 / 08:00 / 16:00
const DEFAULT_FUNDING_RATE = 0.0001; // 0.01% fallback
const MIN_ORDER_USDT = 10;
// Equity-curve recording rules: a point is written only when a trade fills,
// when equity has moved more than 0.1% since the last recorded point
// (at most one such point per 5 minutes), or as an hourly fallback point.
// Unchanged equity records nothing, so flat stretches stop burying the
// moments that actually moved.
const EQUITY_MOVE_RATE = 0.001; // 0.1%
const EQUITY_MOVE_MIN_GAP_MS = 5 * 60 * 1000;
const EQUITY_HOUR_MS = 3600 * 1000;
// Trade-review timeline (the full fluctuation record around each trade):
// 24h of 1m candles before the open, every 1m candle while held, 4h of
// 15m candles after the close. 1m rows degrade to 15m after 90 days and
// are then kept permanently — resolution steps down, nothing is deleted.
const MINUTE_MS = 60 * 1000;
const PRE_TIMELINE_MS = 24 * 3600 * 1000;
const POST_TIMELINE_MS = 4 * 3600 * 1000;
const DEGRADE_AFTER_MS = 90 * 24 * 3600 * 1000;
const SNAPSHOT_M15_COUNT = 32;
// Recorded points are the account's lifetime history and are never deleted
// or aggregated away server-side; when there are many, the client only
// downsamples what it draws.

// ------------------------------------------------------------------ helpers

const roundTo = (x: number, dec: number): number => {
  const f = 10 ** dec;
  return Math.round((x + Number.EPSILON) * f) / f;
};
const money = (x: number): number => roundTo(x, 2);
const floorTo = (x: number, dec: number): number => {
  const f = 10 ** dec;
  return Math.floor((x + 1e-12) * f) / f;
};
const priceDec = (s: Sym): number => PRECISION[s].priceDec;
const qtyDec = (s: Sym): number => PRECISION[s].qtyDec;
const roundPrice = (s: Sym, p: number): number => roundTo(p, priceDec(s));
const isSym = (s: string): s is Sym =>
  (SYMBOLS as readonly string[]).includes(s);

type Pos = typeof schema.futuresPositions.$inferSelect;
type Ord = typeof schema.orders.$inferSelect;

const effMargin = (p: Pos): number => money(p.margin - p.fundingPaid);
const dirSign = (side: "long" | "short"): number => (side === "long" ? 1 : -1);
const upnlAt = (p: Pos, price: number): number =>
  money(dirSign(p.side) * (price - p.entryPrice) * p.qty);
const equityAt = (p: Pos, price: number): number =>
  money(effMargin(p) + upnlAt(p, price) - p.openFee);

/** Dynamic liquidation price: solves equity(P) = notional(P) * 0.5%. */
function liqPrice(p: Pos): number {
  const em = effMargin(p);
  const raw =
    p.side === "long"
      ? (p.entryPrice * p.qty - em + p.openFee) / (p.qty * (1 - MAINT_RATE))
      : (p.entryPrice * p.qty + em - p.openFee) / (p.qty * (1 + MAINT_RATE));
  return roundPrice(p.symbol as Sym, Math.max(raw, 0));
}

// -------------------------------------------------------------- market data

type Ticker = {
  price: number;
  changePct: number;
  high: number;
  low: number;
  volumeQuote: number;
};
type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };
type Source = "binance" | "bybit" | "okx";
type Market = {
  source: Source;
  tickers: Map<Sym, Ticker>;
  funding: Map<Sym, number>;
  nextFundingMs: number;
};

async function fetchJson(url: string, timeoutMs = 9000): Promise<unknown> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as unknown;
}

const num = (v: unknown): number => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : 0;
};

async function binanceTickers(): Promise<Map<Sym, Ticker> | null> {
  const list = SYMBOLS.map((s) => `"${s}USDT"`).join(",");
  const query = `symbols=${encodeURIComponent(`[${list}]`)}`;
  for (const host of ["https://api.binance.com", "https://data-api.binance.vision"]) {
    try {
      const raw = await fetchJson(`${host}/api/v3/ticker/24hr?${query}`);
      if (!Array.isArray(raw)) continue;
      const map = new Map<Sym, Ticker>();
      for (const row of raw as Record<string, unknown>[]) {
        const sym = String(row.symbol ?? "").replace(/USDT$/, "");
        if (!isSym(sym)) continue;
        map.set(sym, {
          price: num(row.lastPrice),
          changePct: num(row.priceChangePercent),
          high: num(row.highPrice),
          low: num(row.lowPrice),
          volumeQuote: num(row.quoteVolume),
        });
      }
      if (map.size >= 10) return map;
    } catch {
      // try next host
    }
  }
  return null;
}

async function bybitTickers(): Promise<Map<Sym, Ticker> | null> {
  try {
    const raw = (await fetchJson(
      "https://api.bybit.com/v5/market/tickers?category=spot",
    )) as { result?: { list?: Record<string, unknown>[] } };
    const list = raw.result?.list ?? [];
    const map = new Map<Sym, Ticker>();
    for (const row of list) {
      const sym = String(row.symbol ?? "").replace(/USDT$/, "");
      if (!isSym(sym)) continue;
      map.set(sym, {
        price: num(row.lastPrice),
        changePct: num(row.price24hPcnt) * 100,
        high: num(row.highPrice24h),
        low: num(row.lowPrice24h),
        volumeQuote: num(row.turnover24h),
      });
    }
    return map.size >= 10 ? map : null;
  } catch {
    return null;
  }
}

async function okxTickers(): Promise<Map<Sym, Ticker> | null> {
  try {
    const raw = (await fetchJson(
      "https://www.okx.com/api/v5/market/tickers?instType=SPOT",
    )) as { data?: Record<string, unknown>[] };
    const map = new Map<Sym, Ticker>();
    for (const row of raw.data ?? []) {
      const inst = String(row.instId ?? "");
      if (!inst.endsWith("-USDT")) continue;
      const sym = inst.slice(0, -5);
      if (!isSym(sym)) continue;
      const last = num(row.last);
      const open = num(row.open24h);
      map.set(sym, {
        price: last,
        changePct: open > 0 ? ((last - open) / open) * 100 : 0,
        high: num(row.high24h),
        low: num(row.low24h),
        volumeQuote: num(row.volCcy24h),
      });
    }
    return map.size >= 10 ? map : null;
  } catch {
    return null;
  }
}

async function fetchFunding(): Promise<{ rates: Map<Sym, number>; nextMs: number }> {
  const rates = new Map<Sym, number>();
  let nextMs = 0;
  for (const url of [
    "https://fapi.binance.com/fapi/v1/premiumIndex",
    "https://www.binance.com/fapi/v1/premiumIndex",
  ]) {
    try {
      const raw = await fetchJson(url);
      if (!Array.isArray(raw)) continue;
      for (const row of raw as Record<string, unknown>[]) {
        const sym = String(row.symbol ?? "").replace(/USDT$/, "");
        if (!isSym(sym)) continue;
        rates.set(sym, num(row.lastFundingRate));
        const nf = num(row.nextFundingTime);
        if (nf > 0 && (nextMs === 0 || nf < nextMs)) nextMs = nf;
      }
      if (rates.size >= 10) return { rates, nextMs };
    } catch {
      // try next host
    }
  }
  if (rates.size === 0) {
    // OKX fallback, one call per symbol.
    await Promise.all(
      SYMBOLS.map(async (s) => {
        try {
          const raw = (await fetchJson(
            `https://www.okx.com/api/v5/public/funding-rate?instId=${s}-USDT-SWAP`,
          )) as { data?: Record<string, unknown>[] };
          const row = (raw.data ?? [])[0];
          if (row) rates.set(s, num(row.fundingRate));
        } catch {
          // leave unset -> default rate applies
        }
      }),
    );
  }
  return { rates, nextMs };
}

async function getMarket(): Promise<Market | null> {
  let source: Source = "binance";
  let tickers = await binanceTickers();
  if (!tickers) {
    source = "bybit";
    tickers = await bybitTickers();
  }
  if (!tickers) {
    source = "okx";
    tickers = await okxTickers();
  }
  if (!tickers) return null;
  const funding = await fetchFunding();
  const now = Date.now();
  const nextBoundary =
    Math.floor(now / FUNDING_INTERVAL_MS) * FUNDING_INTERVAL_MS +
    FUNDING_INTERVAL_MS;
  return {
    source,
    tickers,
    funding: funding.rates,
    nextFundingMs: funding.nextMs > now ? funding.nextMs : nextBoundary,
  };
}

// All eleven chart periods are native on every source in the chain
// (Binance 1m..1w, Bybit minute counts + D/W, OKX 1m..1W), so no
// client-side aggregation is ever needed and every candle is aligned
// by the exchange itself.
const BINANCE_INTERVAL: Record<string, string> = {
  "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m",
  "1h": "1h", "2h": "2h", "4h": "4h", "6h": "6h", "12h": "12h",
  "1d": "1d", "1w": "1w",
};
const BYBIT_INTERVAL: Record<string, string> = {
  "1m": "1", "5m": "5", "15m": "15", "30m": "30",
  "1h": "60", "2h": "120", "4h": "240", "6h": "360", "12h": "720",
  "1d": "D", "1w": "W",
};
const OKX_INTERVAL: Record<string, string> = {
  "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m",
  "1h": "1H", "2h": "2H", "4h": "4H", "6h": "6H", "12h": "12H",
  "1d": "1D", "1w": "1W",
};

async function getCandles(
  symbol: Sym,
  interval: string,
  limit: number,
  // When set, return the `limit` candles ending at this moment (the
  // candle containing it included) instead of the latest ones. Trade
  // review snapshots use it so a limit fill or liquidation detected
  // hours later still stores the scene as of the fill itself.
  endTimeMs?: number,
): Promise<{ candles: Candle[]; source: Source } | null> {
  const bi = BINANCE_INTERVAL[interval] ?? "15m";
  for (const host of ["https://api.binance.com", "https://data-api.binance.vision"]) {
    try {
      const raw = await fetchJson(
        `${host}/api/v3/klines?symbol=${symbol}USDT&interval=${bi}&limit=${limit}` +
          (endTimeMs != null ? `&endTime=${endTimeMs}` : ""),
      );
      if (!Array.isArray(raw) || raw.length === 0) continue;
      const candles = (raw as unknown[][]).map((k) => ({
        t: num(k[0]),
        o: num(k[1]),
        h: num(k[2]),
        l: num(k[3]),
        c: num(k[4]),
        v: num(k[5]),
      }));
      return { candles, source: "binance" };
    } catch {
      // next host / source
    }
  }
  try {
    const raw = (await fetchJson(
      `https://api.bybit.com/v5/market/kline?category=spot&symbol=${symbol}USDT&interval=${BYBIT_INTERVAL[interval] ?? "15"}&limit=${limit}` +
        (endTimeMs != null ? `&end=${endTimeMs}` : ""),
    )) as { result?: { list?: string[][] } };
    const list = raw.result?.list ?? [];
    if (list.length > 0) {
      const candles = list
        .map((k) => ({
          t: num(k[0]), o: num(k[1]), h: num(k[2]), l: num(k[3]), c: num(k[4]), v: num(k[5]),
        }))
        .sort((a, b) => a.t - b.t);
      return { candles, source: "bybit" };
    }
  } catch {
    // fall through to OKX
  }
  try {
    const bar = OKX_INTERVAL[interval] ?? "15m";
    if (endTimeMs == null) {
      const raw = (await fetchJson(
        `https://www.okx.com/api/v5/market/candles?instId=${symbol}-USDT&bar=${bar}&limit=${Math.min(limit, 300)}`,
      )) as { data?: string[][] };
      const list = raw.data ?? [];
      if (list.length > 0) {
        const candles = list
          .map((k) => ({
            t: num(k[0]), o: num(k[1]), h: num(k[2]), l: num(k[3]), c: num(k[4]), v: num(k[5]),
          }))
          .sort((a, b) => a.t - b.t);
        return { candles, source: "okx" };
      }
    } else {
      // Older pages: OKX market/candles only serves the recent window,
      // history-candles pages backwards with `after` (100 per page).
      const rows: Candle[] = [];
      let after = endTimeMs + 1;
      for (let page = 0; page < 6 && rows.length < limit; page++) {
        const raw = (await fetchJson(
          `https://www.okx.com/api/v5/market/history-candles?instId=${symbol}-USDT&bar=${bar}&limit=100&after=${after}`,
        )) as { data?: string[][] };
        const list = raw.data ?? [];
        if (list.length === 0) break;
        const pageRows = list.map((k) => ({
          t: num(k[0]), o: num(k[1]), h: num(k[2]), l: num(k[3]), c: num(k[4]), v: num(k[5]),
        }));
        rows.push(...pageRows);
        after = Math.min(...pageRows.map((c) => c.t));
        if (list.length < 100) break;
      }
      const byT = new Map<number, Candle>();
      for (const c of rows) if (c.t <= endTimeMs) byT.set(c.t, c);
      const candles = [...byT.values()]
        .sort((a, b) => a.t - b.t)
        .slice(-limit);
      if (candles.length > 0) return { candles, source: "okx" };
    }
  } catch {
    // no source reachable
  }
  return null;
}

// ------------------------------------------- timeline history data sources
//
// The review timeline needs candle ranges, not just the latest page:
// 24h of 1m before an open is 1440 candles, a long hold is thousands.
// Binance serves 1000 per page with startTime/endTime (vision domain
// included), Bybit the same shape, OKX history-candles pages backwards
// with `after`. Open interest history is Binance's 5-minute series
// (futures/data/openInterestHist, roughly the last 30 days); funding
// history is the settled-rate series. Anything a source no longer
// serves stays null in storage — never interpolated or invented.

const floorMs = (t: number, span: number): number => Math.floor(t / span) * span;

/** Candles with start time in [startMs, endMs), paginated. */
async function getCandlesRange(
  symbol: Sym,
  intervalMin: 1 | 15,
  startMs: number,
  endMs: number,
): Promise<{ candles: Candle[]; source: Source } | null> {
  const span = intervalMin * MINUTE_MS;
  const start = floorMs(startMs, span);
  if (endMs <= start) return { candles: [], source: "binance" };
  const collect = (rows: Candle[]): Candle[] => {
    const byT = new Map<number, Candle>();
    for (const c of rows) {
      if (c.t >= start && c.t < endMs && c.h > 0) byT.set(c.t, c);
    }
    return [...byT.values()].sort((a, b) => a.t - b.t);
  };
  for (const host of ["https://api.binance.com", "https://data-api.binance.vision"]) {
    try {
      const rows: Candle[] = [];
      let cursor = start;
      for (let page = 0; page < 90 && cursor < endMs; page++) {
        const raw = await fetchJson(
          `${host}/api/v3/klines?symbol=${symbol}USDT&interval=${intervalMin}m&limit=1000&startTime=${cursor}&endTime=${endMs - 1}`,
        );
        if (!Array.isArray(raw) || raw.length === 0) break;
        for (const k of raw as unknown[][]) {
          rows.push({
            t: num(k[0]), o: num(k[1]), h: num(k[2]),
            l: num(k[3]), c: num(k[4]), v: num(k[5]),
          });
        }
        const lastT = rows[rows.length - 1]?.t ?? cursor;
        cursor = lastT + span;
        if (raw.length < 1000) break;
      }
      const candles = collect(rows);
      if (candles.length > 0) return { candles, source: "binance" };
    } catch {
      // next host / source
    }
  }
  try {
    const rows: Candle[] = [];
    let cursor = start;
    for (let page = 0; page < 90 && cursor < endMs; page++) {
      const raw = (await fetchJson(
        `https://api.bybit.com/v5/market/kline?category=spot&symbol=${symbol}USDT&interval=${intervalMin}&limit=1000&start=${cursor}&end=${endMs - 1}`,
      )) as { result?: { list?: string[][] } };
      const list = raw.result?.list ?? [];
      if (list.length === 0) break;
      const pageRows = list
        .map((k) => ({
          t: num(k[0]), o: num(k[1]), h: num(k[2]),
          l: num(k[3]), c: num(k[4]), v: num(k[5]),
        }))
        .sort((a, b) => a.t - b.t);
      rows.push(...pageRows);
      cursor = (pageRows[pageRows.length - 1]?.t ?? cursor) + span;
      if (list.length < 1000) break;
    }
    const candles = collect(rows);
    if (candles.length > 0) return { candles, source: "bybit" };
  } catch {
    // fall through to OKX
  }
  try {
    const rows: Candle[] = [];
    let after = endMs;
    for (let page = 0; page < 220 && after > start; page++) {
      const raw = (await fetchJson(
        `https://www.okx.com/api/v5/market/history-candles?instId=${symbol}-USDT&bar=${intervalMin}m&limit=100&after=${after}`,
      )) as { data?: string[][] };
      const list = raw.data ?? [];
      if (list.length === 0) break;
      const pageRows = list.map((k) => ({
        t: num(k[0]), o: num(k[1]), h: num(k[2]),
        l: num(k[3]), c: num(k[4]), v: num(k[5]),
      }));
      rows.push(...pageRows);
      const minT = Math.min(...pageRows.map((c) => c.t));
      if (minT <= start || list.length < 100) break;
      after = minT;
    }
    const candles = collect(rows);
    if (candles.length > 0) return { candles, source: "okx" };
  } catch {
    // no source reachable
  }
  return null;
}

type OiPoint = { t: number; oi: number };
type FundingPoint = { t: number; rate: number };

/** Current open interest in base-asset units (e.g. BTC). */
async function fetchOiCurrent(symbol: Sym): Promise<number | null> {
  for (const host of ["https://fapi.binance.com", "https://www.binance.com"]) {
    try {
      const raw = (await fetchJson(
        `${host}/fapi/v1/openInterest?symbol=${symbol}USDT`,
      )) as { openInterest?: unknown };
      const oi = num(raw.openInterest);
      if (oi > 0) return oi;
    } catch {
      // next host / source
    }
  }
  try {
    const raw = (await fetchJson(
      `https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${symbol}-USDT-SWAP`,
    )) as { data?: Record<string, unknown>[] };
    const oi = num((raw.data ?? [])[0]?.oiCcy);
    if (oi > 0) return oi;
  } catch {
    // unavailable
  }
  return null;
}

/** 5-minute open-interest history (Binance; ~30 days retention). */
async function fetchOiHistory(
  symbol: Sym,
  startMs: number,
  endMs: number,
): Promise<OiPoint[]> {
  const out: OiPoint[] = [];
  let cursor = startMs;
  for (let page = 0; page < 40 && cursor <= endMs; page++) {
    let raw: unknown = null;
    for (const host of ["https://fapi.binance.com", "https://www.binance.com"]) {
      try {
        raw = await fetchJson(
          `${host}/futures/data/openInterestHist?symbol=${symbol}USDT&period=5m&limit=500&startTime=${cursor}&endTime=${endMs}`,
        );
        if (Array.isArray(raw)) break;
        raw = null;
      } catch {
        raw = null;
      }
    }
    if (!Array.isArray(raw) || raw.length === 0) break;
    for (const row of raw as Record<string, unknown>[]) {
      const t = num(row.timestamp);
      const oi = num(row.sumOpenInterest);
      if (t > 0 && oi > 0) out.push({ t, oi });
    }
    const lastT = out[out.length - 1]?.t ?? cursor;
    cursor = lastT + 5 * MINUTE_MS;
    if (raw.length < 500) break;
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Settled funding rates with fundingTime in [startMs, endMs]. */
async function fetchFundingHistory(
  symbol: Sym,
  startMs: number,
  endMs: number,
): Promise<FundingPoint[]> {
  const out: FundingPoint[] = [];
  let cursor = startMs;
  for (let page = 0; page < 20 && cursor <= endMs; page++) {
    let raw: unknown = null;
    for (const host of ["https://fapi.binance.com", "https://www.binance.com"]) {
      try {
        raw = await fetchJson(
          `${host}/fapi/v1/fundingRate?symbol=${symbol}USDT&limit=1000&startTime=${cursor}&endTime=${endMs}`,
        );
        if (Array.isArray(raw)) break;
        raw = null;
      } catch {
        raw = null;
      }
    }
    if (!Array.isArray(raw) || raw.length === 0) break;
    for (const row of raw as Record<string, unknown>[]) {
      const t = num(row.fundingTime);
      if (t > 0) out.push({ t, rate: num(row.fundingRate) });
    }
    const lastT = out[out.length - 1]?.t ?? cursor;
    cursor = lastT + 1;
    if (raw.length < 1000) break;
  }
  if (out.length > 0) return out.sort((a, b) => a.t - b.t);
  try {
    const raw = (await fetchJson(
      `https://www.okx.com/api/v5/public/funding-rate-history?instId=${symbol}-USDT-SWAP&limit=100`,
    )) as { data?: Record<string, unknown>[] };
    for (const row of raw.data ?? []) {
      const t = num(row.fundingTime);
      if (t >= startMs && t <= endMs) {
        out.push({ t, rate: num(row.fundingRate) });
      }
    }
  } catch {
    // unavailable
  }
  return out.sort((a, b) => a.t - b.t);
}

// ------------------------------------------------------------- indicators

type Indicators = {
  rsi14: number | null;
  macdDif: number | null;
  macdDea: number | null;
  macdHist: number | null;
  volRatio: number | null;
  basedOn: number;
};

/**
 * RSI14 (Wilder), MACD(12,26,9) and volume ratio on 15m candles ending
 * at the event. The event candle itself is included at its then-current
 * close (the scene as seen); the volume ratio compares the last
 * completed 15m candle with the mean of the 20 before it, so a
 * half-finished event candle cannot fake a volume collapse.
 */
function computeIndicators(candles: Candle[], atMs: number): Indicators {
  const out: Indicators = {
    rsi14: null, macdDif: null, macdDea: null, macdHist: null,
    volRatio: null, basedOn: candles.length,
  };
  if (candles.length === 0) return out;
  const closes = candles.map((c) => c.c);
  if (closes.length >= 15) {
    let gain = 0;
    let loss = 0;
    for (let i = 1; i <= 14; i++) {
      const d = (closes[i] ?? 0) - (closes[i - 1] ?? 0);
      if (d > 0) gain += d;
      else loss -= d;
    }
    gain /= 14;
    loss /= 14;
    for (let i = 15; i < closes.length; i++) {
      const d = (closes[i] ?? 0) - (closes[i - 1] ?? 0);
      gain = (gain * 13 + Math.max(d, 0)) / 14;
      loss = (loss * 13 + Math.max(-d, 0)) / 14;
    }
    out.rsi14 =
      loss === 0 ? 100 : roundTo(100 - 100 / (1 + gain / loss), 2);
  }
  if (closes.length >= 35) {
    const ema = (period: number): number[] => {
      const k = 2 / (period + 1);
      const arr: number[] = [];
      let prev = closes[0] ?? 0;
      for (let i = 0; i < closes.length; i++) {
        prev = i === 0 ? prev : (closes[i] ?? 0) * k + prev * (1 - k);
        arr.push(prev);
      }
      return arr;
    };
    const ema12 = ema(12);
    const ema26 = ema(26);
    const dif = closes.map((_, i) => (ema12[i] ?? 0) - (ema26[i] ?? 0));
    const k9 = 2 / 10;
    let dea = dif[0] ?? 0;
    for (let i = 1; i < dif.length; i++) {
      dea = (dif[i] ?? 0) * k9 + dea * (1 - k9);
    }
    const lastDif = dif[dif.length - 1] ?? 0;
    out.macdDif = roundTo(lastDif, 8);
    out.macdDea = roundTo(dea, 8);
    out.macdHist = roundTo((lastDif - dea) * 2, 8);
  }
  const completed = candles.filter((c) => c.t + 15 * MINUTE_MS <= atMs);
  if (completed.length >= 21) {
    const last = completed[completed.length - 1];
    const prev20 = completed.slice(-21, -1);
    const avg = prev20.reduce((a, c) => a + c.v, 0) / prev20.length;
    if (last && avg > 0) out.volRatio = roundTo(last.v / avg, 2);
  }
  return out;
}

function parseIndicators(raw: string | null): Indicators | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<Indicators>;
    const n = (v: unknown): number | null =>
      typeof v === "number" && Number.isFinite(v) ? v : null;
    return {
      rsi14: n(p.rsi14),
      macdDif: n(p.macdDif),
      macdDea: n(p.macdDea),
      macdHist: n(p.macdHist),
      volRatio: n(p.volRatio),
      basedOn: typeof p.basedOn === "number" ? p.basedOn : 0,
    };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------- order book

type DepthLevel = { price: number; qty: number };

function parseLevels(rows: unknown): DepthLevel[] {
  if (!Array.isArray(rows)) return [];
  const out: DepthLevel[] = [];
  for (const r of rows as unknown[][]) {
    const price = num(r[0]);
    const qty = num(r[1]);
    if (price > 0 && qty >= 0) out.push({ price, qty });
  }
  return out.slice(0, 10);
}

/** Order-book depth, same host order as the ticker chain. */
async function fetchDepth(
  symbol: Sym,
): Promise<{ bids: DepthLevel[]; asks: DepthLevel[]; source: Source } | null> {
  for (const host of ["https://api.binance.com", "https://data-api.binance.vision"]) {
    try {
      const raw = (await fetchJson(
        `${host}/api/v3/depth?symbol=${symbol}USDT&limit=10`,
      )) as { bids?: unknown; asks?: unknown };
      const bids = parseLevels(raw.bids);
      const asks = parseLevels(raw.asks);
      if (bids.length > 0 && asks.length > 0)
        return { bids, asks, source: "binance" };
    } catch {
      // next host / source
    }
  }
  try {
    const raw = (await fetchJson(
      `https://api.bybit.com/v5/market/orderbook?category=spot&symbol=${symbol}USDT&limit=10`,
    )) as { result?: { b?: unknown; a?: unknown } };
    const bids = parseLevels(raw.result?.b);
    const asks = parseLevels(raw.result?.a);
    if (bids.length > 0 && asks.length > 0)
      return { bids, asks, source: "bybit" };
  } catch {
    // fall through to OKX
  }
  try {
    const raw = (await fetchJson(
      `https://www.okx.com/api/v5/market/books?instId=${symbol}-USDT&sz=10`,
    )) as { data?: { bids?: unknown; asks?: unknown }[] };
    const book = (raw.data ?? [])[0];
    const bids = parseLevels(book?.bids);
    const asks = parseLevels(book?.asks);
    if (bids.length > 0 && asks.length > 0)
      return { bids, asks, source: "okx" };
  } catch {
    // no source reachable
  }
  return null;
}

// ------------------------------------------------------------ account state

type Account = typeof schema.accountState.$inferSelect;
type Holding = typeof schema.spotHoldings.$inferSelect;

async function ensureAccount(ctx: Ctx): Promise<Account> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.accountState)
    .where(eq(schema.accountState.id, 1));
  const existing = rows[0];
  if (existing) return existing;
  const now = Date.now();
  const fresh: Account = {
    id: 1,
    cash: INITIAL_CASH,
    equityCurve: JSON.stringify([{ t: now, v: INITIAL_CASH, k: "open" }]),
    lastFundingMs:
      Math.floor(now / FUNDING_INTERVAL_MS) * FUNDING_INTERVAL_MS,
    lastCheckMs: now,
    roundStartedMs: now,
  };
  await db.insert(schema.accountState).values(fresh);
  return fresh;
}

async function saveCash(ctx: Ctx, cash: number): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db
    .update(schema.accountState)
    .set({ cash: money(cash) })
    .where(eq(schema.accountState.id, 1));
}

async function addHolding(
  ctx: Ctx,
  symbol: Sym,
  addQty: number,
  basisPrice: number,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.spotHoldings)
    .where(eq(schema.spotHoldings.symbol, symbol));
  const h = rows[0];
  if (h) {
    const qty = roundTo(h.qty + addQty, qtyDec(symbol));
    const avg =
      qty > 0 ? (h.qty * h.avgCost + addQty * basisPrice) / qty : basisPrice;
    await db
      .update(schema.spotHoldings)
      .set({ qty, avgCost: roundPrice(symbol, avg) })
      .where(eq(schema.spotHoldings.id, h.id));
  } else {
    await db.insert(schema.spotHoldings).values({
      symbol,
      qty: roundTo(addQty, qtyDec(symbol)),
      avgCost: roundPrice(symbol, basisPrice),
    });
  }
}

async function reduceHolding(
  ctx: Ctx,
  symbol: Sym,
  subQty: number,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.spotHoldings)
    .where(eq(schema.spotHoldings.symbol, symbol));
  const h = rows[0];
  if (!h) return;
  const qty = roundTo(h.qty - subQty, qtyDec(symbol));
  if (qty <= 0) {
    await db
      .delete(schema.spotHoldings)
      .where(eq(schema.spotHoldings.id, h.id));
  } else {
    await db
      .update(schema.spotHoldings)
      .set({ qty })
      .where(eq(schema.spotHoldings.id, h.id));
  }
}

async function insertBill(
  ctx: Ctx,
  bill: {
    kind: "spot_trade" | "futures_open" | "futures_close" | "liquidation" | "funding";
    symbol: string | null;
    description: string;
    grossPnl: number;
    fee: number;
    slippage: number;
    funding: number;
    net: number;
  },
): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db.insert(schema.bills).values({
    kind: bill.kind,
    symbol: bill.symbol,
    description: bill.description,
    grossPnl: money(bill.grossPnl),
    fee: money(bill.fee),
    slippage: money(bill.slippage),
    funding: money(bill.funding),
    net: money(bill.net),
    createdMs: Date.now(),
  });
}

// ------------------------------------------------------- trade reviews
//
// Precise per-trade journal: a snapshot is captured ONLY when a trade
// actually fills (futures open / close / liquidation, spot buy / sell) —
// no operation, no record, nothing stored for idle time. Each event
// keeps 32 x 15m candles with volume ending at the event, plus RSI14,
// MACD, volume ratio, open interest, funding rate, price, total equity
// and position ratio at that moment; the full minute-by-minute
// fluctuation before / during / after the trade is stored separately
// in trade_timeline_candles (see syncReviewTimeline). A later review
// therefore replays the exact scene instead of re-querying the
// exchange and hoping history still matches. Snapshot failures never
// block the trade itself: recording is best-effort around the fill.
// Rows captured before this upgrade hold 80 x 15m + 60 x 1h and no
// indicator pack; their indicators/OI are backfilled into the dedicated
// columns on first timeline sync, the original snapshot untouched.

type Snapshot = {
  v?: number;
  source: string;
  capturedMs: number;
  m15: Candle[];
  h1: Candle[];
  indicators?: Indicators | null;
  oi?: number | null;
  fundingRate?: number | null;
};

type CapturedScene = {
  json: string;
  indicators: Indicators;
  oi: number | null;
};

/** Open interest nearest to (and not after) a moment, from history. */
async function oiNear(sym: Sym, atMs: number): Promise<number | null> {
  if (Date.now() - atMs < 10 * MINUTE_MS) {
    const current = await fetchOiCurrent(sym).catch(() => null);
    if (current != null) return current;
  }
  const series = await fetchOiHistory(
    sym,
    atMs - 2 * 3600 * 1000,
    atMs + 5 * MINUTE_MS,
  ).catch(() => [] as OiPoint[]);
  let best: OiPoint | null = null;
  for (const p of series) {
    if (p.t <= atMs + MINUTE_MS) best = p;
  }
  return best?.oi ?? series[0]?.oi ?? null;
}

async function captureSnapshot(
  sym: Sym,
  atMs: number,
  fundingRate: number | null,
): Promise<CapturedScene> {
  // 200 x 15m ending at the event: the last 32 are stored as the scene,
  // the whole run feeds RSI14 / MACD / volume ratio.
  const [long15, oi] = await Promise.all([
    getCandles(sym, "15m", 200, atMs).catch(() => null),
    oiNear(sym, atMs).catch(() => null),
  ]);
  const all = long15?.candles ?? [];
  const indicators = computeIndicators(all, atMs);
  const snap: Snapshot = {
    v: 2,
    source: long15?.source ?? "none",
    capturedMs: Date.now(),
    m15: all.slice(-SNAPSHOT_M15_COUNT),
    h1: [],
    indicators,
    oi,
    fundingRate,
  };
  return { json: JSON.stringify(snap), indicators, oi };
}

function parseSnapshot(raw: string | null): Snapshot | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<Snapshot>;
    const candles = (v: unknown): Candle[] =>
      Array.isArray(v)
        ? v.filter(
            (c): c is Candle =>
              typeof c === "object" && c !== null &&
              typeof (c as Candle).t === "number",
          )
        : [];
    return {
      v: typeof p.v === "number" ? p.v : 1,
      source: typeof p.source === "string" ? p.source : "none",
      capturedMs: typeof p.capturedMs === "number" ? p.capturedMs : 0,
      m15: candles(p.m15),
      h1: candles(p.h1),
      indicators: p.indicators
        ? parseIndicators(JSON.stringify(p.indicators))
        : null,
      oi: typeof p.oi === "number" ? p.oi : null,
      fundingRate:
        typeof p.fundingRate === "number" ? p.fundingRate : null,
    };
  } catch {
    return null;
  }
}

/** Total equity right now, same formula buildState reports. */
async function totalEquityNow(ctx: Ctx, market: Market): Promise<number> {
  const db = ctx.db<typeof schema>();
  const account = await ensureAccount(ctx);
  const holdingRows = await db.select().from(schema.spotHoldings);
  let spotValue = 0;
  for (const h of holdingRows) {
    const px = market.tickers.get(h.symbol as Sym)?.price ?? h.avgCost;
    spotValue += money(h.qty * px);
  }
  const openPos = await db
    .select()
    .from(schema.futuresPositions)
    .where(eq(schema.futuresPositions.status, "open"));
  let posValue = 0;
  for (const p of openPos) {
    const px = market.tickers.get(p.symbol as Sym)?.price ?? p.entryPrice;
    posValue += Math.max(0, effMargin(p) + upnlAt(p, px));
  }
  const pendingRows = await db
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.status, "pending"));
  let frozen = 0;
  for (const o of pendingRows) {
    if (o.market === "spot" && o.side === "buy") {
      frozen += o.qty * (o.limitPrice ?? 0) + o.fee;
    } else if (o.market === "spot" && o.side === "sell") {
      const px = market.tickers.get(o.symbol as Sym)?.price ?? o.limitPrice ?? 0;
      frozen += o.qty * px;
    } else if (o.market === "futures") {
      frozen += (o.margin ?? 0) + o.fee;
    }
  }
  return money(account.cash + spotValue + money(posValue) + money(frozen));
}

const ratioPct = (amount: number, equity: number): number | null =>
  equity > 0 ? roundTo((amount / equity) * 100, 2) : null;

async function safely(label: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (e) {
    console.error(`trade review ${label} failed`, e);
  }
}

type ReviewOpenFields = {
  kind: "futures" | "spot";
  symbol: Sym;
  side: "buy" | "sell" | "long" | "short";
  leverage: number | null;
  qty: number;
  margin: number | null;
  positionId: number | null;
  status: "open" | "filled";
  openMs: number;
  openPrice: number;
  openRefPrice: number;
  /** Margin (futures) or trade amount (spot), for the position ratio. */
  ratioAmount: number;
  equity?: number;
  reason: string;
  grossPnl?: number | null;
  netPnl?: number | null;
};

async function recordReviewOpen(
  ctx: Ctx,
  market: Market,
  f: ReviewOpenFields,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const equity = f.equity ?? (await totalEquityNow(ctx, market));
  const fundingRate = market.funding.get(f.symbol) ?? DEFAULT_FUNDING_RATE;
  const scene = await captureSnapshot(f.symbol, f.openMs, fundingRate);
  const seedUpnl =
    f.kind === "futures"
      ? money(
          dirSign(f.side === "short" ? "short" : "long") *
            (f.openRefPrice - f.openPrice) *
            f.qty,
        )
      : null;
  const now = Date.now();
  const inserted = await db
    .insert(schema.tradeReviews)
    .values({
    kind: f.kind,
    symbol: f.symbol,
    side: f.side,
    leverage: f.leverage,
    qty: f.qty,
    margin: f.margin,
    positionId: f.positionId,
    status: f.status,
    openMs: f.openMs,
    openPrice: f.openPrice,
    openRefPrice: f.openRefPrice,
    openFundingRate: fundingRate,
    openEquity: equity,
    openPositionRatio: ratioPct(f.ratioAmount, equity),
    openSnapshot: scene.json,
    openOi: scene.oi,
    openIndicators: JSON.stringify(scene.indicators),
    maxUpnl: seedUpnl,
    maxUpnlMs: seedUpnl != null ? f.openMs : null,
    maxUpnlPrice: seedUpnl != null ? f.openRefPrice : null,
    minUpnl: seedUpnl,
    minUpnlMs: seedUpnl != null ? f.openMs : null,
    minUpnlPrice: seedUpnl != null ? f.openRefPrice : null,
    grossPnl: f.grossPnl ?? null,
    fundingTotal: 0,
    netPnl: f.netPnl ?? null,
    openReason: f.reason,
    reviewNote: "",
    createdMs: now,
    updatedMs: now,
    })
    .returning();
  // Backfill the 24h of 1m candles before the open right away (and, for
  // a backdated limit fill, whatever hold/post time has already passed).
  const review = inserted[0];
  if (review) await syncReviewTimeline(ctx, review, { market });
}

type ReviewCloseFields = {
  status: "closed" | "liquidated";
  closeMs: number;
  closePrice: number;
  closeRefPrice: number;
  equity?: number;
  grossPnl: number;
  netPnl: number;
};

async function recordReviewClose(
  ctx: Ctx,
  market: Market,
  pos: Pos,
  f: ReviewCloseFields,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const sym = pos.symbol as Sym;
  const equity = f.equity ?? (await totalEquityNow(ctx, market));
  const fundingRate = market.funding.get(sym) ?? DEFAULT_FUNDING_RATE;
  const scene = await captureSnapshot(sym, f.closeMs, fundingRate);
  const closeFields = {
    status: f.status,
    closeMs: f.closeMs,
    closePrice: f.closePrice,
    closeRefPrice: f.closeRefPrice,
    closeFundingRate: fundingRate,
    closeEquity: equity,
    closePositionRatio: ratioPct(pos.margin, equity),
    closeSnapshot: scene.json,
    closeOi: scene.oi,
    closeIndicators: JSON.stringify(scene.indicators),
    grossPnl: f.grossPnl,
    fundingTotal: money(pos.fundingPaid),
    netPnl: f.netPnl,
    updatedMs: Date.now(),
  };
  const rows = await db
    .select()
    .from(schema.tradeReviews)
    .where(eq(schema.tradeReviews.positionId, pos.id))
    .orderBy(desc(schema.tradeReviews.id));
  const existing = rows[0];
  if (existing) {
    if (existing.closeMs != null) return; // already recorded
    await db
      .update(schema.tradeReviews)
      .set(closeFields)
      .where(eq(schema.tradeReviews.id, existing.id));
    // Finalize the hold minutes up to the close and start the post
    // window; the post 4h completes on later syncs as time passes.
    await syncReviewTimeline(
      ctx,
      { ...existing, ...closeFields },
      { market },
    );
    return;
  }
  // Position opened before reviews existed: still keep the close scene,
  // with the open side filled from the position row and no open snapshot.
  const finalUpnl = upnlAt(pos, f.closeRefPrice);
  const now = Date.now();
  await db.insert(schema.tradeReviews).values({
    kind: "futures",
    symbol: sym,
    side: pos.side,
    leverage: pos.leverage,
    qty: pos.qty,
    margin: pos.margin,
    positionId: pos.id,
    openMs: pos.openedMs,
    openPrice: pos.entryPrice,
    openRefPrice: pos.refEntryPrice,
    openFundingRate: null,
    openEquity: null,
    openPositionRatio: null,
    openSnapshot: null,
    maxUpnl: finalUpnl,
    maxUpnlMs: f.closeMs,
    maxUpnlPrice: f.closeRefPrice,
    minUpnl: finalUpnl,
    minUpnlMs: f.closeMs,
    minUpnlPrice: f.closeRefPrice,
    openReason: "",
    reviewNote: "",
    createdMs: now,
    ...closeFields,
  });
  const created = (
    await db
      .select()
      .from(schema.tradeReviews)
      .where(eq(schema.tradeReviews.positionId, pos.id))
      .orderBy(desc(schema.tradeReviews.id))
  )[0];
  if (created) await syncReviewTimeline(ctx, created, { market });
}

/**
 * Folds observed prices into the position's best/worst unrealized PnL.
 * Called from settlement with the 1m candles it already fetched (each
 * candle contributes its favorable and adverse extreme), and once more
 * with the final price at close/liquidation.
 */
async function updateExcursion(
  ctx: Ctx,
  pos: Pos,
  points: { t: number; price: number }[],
): Promise<void> {
  if (points.length === 0) return;
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.tradeReviews)
    .where(eq(schema.tradeReviews.positionId, pos.id))
    .orderBy(desc(schema.tradeReviews.id));
  const review = rows[0];
  if (!review || review.closeMs != null) return;
  let { maxUpnl, maxUpnlMs, maxUpnlPrice, minUpnl, minUpnlMs, minUpnlPrice } =
    review;
  let changed = false;
  for (const pt of points) {
    if (pt.t < pos.openedMs - 60000 || !(pt.price > 0)) continue;
    const u = upnlAt(pos, pt.price);
    if (maxUpnl == null || u > maxUpnl) {
      maxUpnl = u; maxUpnlMs = pt.t; maxUpnlPrice = pt.price; changed = true;
    }
    if (minUpnl == null || u < minUpnl) {
      minUpnl = u; minUpnlMs = pt.t; minUpnlPrice = pt.price; changed = true;
    }
  }
  if (!changed) return;
  await db
    .update(schema.tradeReviews)
    .set({
      maxUpnl, maxUpnlMs, maxUpnlPrice,
      minUpnl, minUpnlMs, minUpnlPrice,
      updatedMs: Date.now(),
    })
    .where(eq(schema.tradeReviews.id, review.id));
}

function excursionPoints(pos: Pos, candles: Candle[]): { t: number; price: number }[] {
  const pts: { t: number; price: number }[] = [];
  for (const cd of candles) {
    if (cd.t + 60000 <= pos.openedMs) continue;
    pts.push({ t: cd.t, price: pos.side === "long" ? cd.h : cd.l });
    pts.push({ t: cd.t, price: pos.side === "long" ? cd.l : cd.h });
  }
  return pts;
}

// ------------------------------------------------- review timeline sync
//
// The complete fluctuation record around every trade, in three phases
// (see schema): pre = 24h of 1m before the open, hold = every 1m while
// a futures position is open (OHLCV + open interest + funding rate +
// unrealized PnL), post = 4h of 15m after the close. Capture points:
//   open/fill  -> pre is backfilled from exchange history immediately;
//   settlement -> hold minutes are appended for open positions (the
//                 same 1m candles the liquidation check already fetched);
//   close      -> hold is finalized, post starts;
//   maintenance (refresh / hourly settleCheck) and opening a review
//              -> post completes as its 4h elapse, older trades that
//                 predate the timeline are backfilled phase by phase,
//                 and 1m rows older than 90 days degrade to 15m.
// Every step is best-effort around trading: a failed fetch leaves the
// phase incomplete and a later sync retries, it never blocks a fill.

type ReviewRow = typeof schema.tradeReviews.$inferSelect;
type TimelinePhase = "pre" | "hold" | "post";
type TimelineCounts = {
  pre1m: number; pre15m: number;
  hold1m: number; hold15m: number;
  post15m: number;
  holdLastT: number | null;
  postLastT: number | null;
};

async function timelineCounts(
  ctx: Ctx,
  reviewId: number,
): Promise<TimelineCounts> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select({
      phase: schema.tradeTimelineCandles.phase,
      intervalMin: schema.tradeTimelineCandles.intervalMin,
      n: sql<number>`count(*)`,
      maxT: sql<number | null>`max(${schema.tradeTimelineCandles.t})`,
    })
    .from(schema.tradeTimelineCandles)
    .where(eq(schema.tradeTimelineCandles.reviewId, reviewId))
    .groupBy(
      schema.tradeTimelineCandles.phase,
      schema.tradeTimelineCandles.intervalMin,
    );
  const out: TimelineCounts = {
    pre1m: 0, pre15m: 0, hold1m: 0, hold15m: 0, post15m: 0,
    holdLastT: null, postLastT: null,
  };
  for (const r of rows) {
    if (r.phase === "pre" && r.intervalMin === 1) out.pre1m = r.n;
    if (r.phase === "pre" && r.intervalMin === 15) out.pre15m = r.n;
    if (r.phase === "hold" && r.intervalMin === 1) {
      out.hold1m = r.n;
      out.holdLastT = r.maxT;
    }
    if (r.phase === "hold" && r.intervalMin === 15) out.hold15m = r.n;
    if (r.phase === "post") {
      out.post15m = r.n;
      out.postLastT = r.maxT;
    }
  }
  return out;
}

/** Expected post-phase candle count once the full 4h has elapsed. */
function postExpectedCount(anchorMs: number): number {
  const start = floorMs(anchorMs, 15 * MINUTE_MS);
  return Math.ceil((anchorMs + POST_TIMELINE_MS - start) / (15 * MINUTE_MS));
}

type TimelineMeta = {
  preCount: number;
  holdCount: number;
  postCount: number;
  postExpected: number;
  postComplete: boolean;
  postDueMs: number | null;
  degraded: boolean;
  complete: boolean;
};

function timelineMeta(review: ReviewRow, counts: TimelineCounts): TimelineMeta {
  const now = Date.now();
  const anchor =
    review.kind === "spot" ? review.openMs : review.closeMs;
  const postExpected = anchor != null ? postExpectedCount(anchor) : 0;
  const postComplete =
    anchor != null &&
    now >= anchor + POST_TIMELINE_MS &&
    counts.post15m >= postExpected;
  const degraded = counts.pre15m > 0 || counts.hold15m > 0;
  const preDone = counts.pre1m >= 1400 || counts.pre15m >= 90;
  const holdDone =
    review.kind === "spot" ||
    (review.closeMs != null &&
      (counts.hold1m > 0 || counts.hold15m > 0) &&
      (counts.holdLastT == null ||
        counts.holdLastT >= floorMs(review.closeMs, MINUTE_MS) - MINUTE_MS));
  const indicatorsDone =
    review.openIndicators != null &&
    (review.closeMs == null || review.kind === "spot" ||
      review.closeIndicators != null);
  return {
    preCount: counts.pre1m + counts.pre15m,
    holdCount: counts.hold1m + counts.hold15m,
    postCount: counts.post15m,
    postExpected,
    postComplete,
    postDueMs: anchor != null ? anchor + POST_TIMELINE_MS : null,
    degraded,
    complete: preDone && holdDone && postComplete && indicatorsDone,
  };
}

function oiAt(series: OiPoint[], t: number, spanMs: number): number | null {
  let best: number | null = null;
  for (const p of series) {
    if (p.t <= t + spanMs) best = p.oi;
    else break;
  }
  return best;
}

/**
 * Funding rate of the settlement cycle a candle belongs to: the rate
 * that settles at the end of its cycle (history), or the current
 * predicted rate for the still-open cycle.
 */
function fundingAt(
  series: FundingPoint[],
  t: number,
  current: number | null,
): number | null {
  for (const p of series) {
    if (p.t > t) return p.rate;
  }
  return current ?? series[series.length - 1]?.rate ?? null;
}

async function storeTimelineCandles(
  ctx: Ctx,
  review: ReviewRow,
  phase: TimelinePhase,
  intervalMin: 1 | 15,
  candles: Candle[],
  source: string,
  oiSeries: OiPoint[],
  fundingSeries: FundingPoint[],
  currentFunding: number | null,
  replacePhase = false,
): Promise<void> {
  if (candles.length === 0) return;
  const db = ctx.db<typeof schema>();
  const sorted = [...candles].sort((a, b) => a.t - b.t);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) return;
  if (replacePhase) {
    await db
      .delete(schema.tradeTimelineCandles)
      .where(
        and(
          eq(schema.tradeTimelineCandles.reviewId, review.id),
          eq(schema.tradeTimelineCandles.phase, phase),
          eq(schema.tradeTimelineCandles.intervalMin, intervalMin),
        ),
      );
  } else {
    await db
      .delete(schema.tradeTimelineCandles)
      .where(
        and(
          eq(schema.tradeTimelineCandles.reviewId, review.id),
          eq(schema.tradeTimelineCandles.phase, phase),
          eq(schema.tradeTimelineCandles.intervalMin, intervalMin),
          gte(schema.tradeTimelineCandles.t, first.t),
          lte(schema.tradeTimelineCandles.t, last.t),
        ),
      );
  }
  const spanMs = intervalMin * MINUTE_MS;
  const dir =
    review.side === "short" || review.side === "sell" ? -1 : 1;
  const rows = sorted.map((c) => ({
    reviewId: review.id,
    phase,
    intervalMin,
    t: c.t,
    o: c.o,
    h: c.h,
    l: c.l,
    c: c.c,
    v: c.v,
    oi: oiAt(oiSeries, c.t, spanMs),
    fundingRate: fundingAt(fundingSeries, c.t, currentFunding),
    upnl:
      phase === "hold" && review.kind === "futures"
        ? money(dir * (c.c - review.openPrice) * review.qty)
        : null,
    source,
  }));
  for (let i = 0; i < rows.length; i += 250) {
    await db
      .insert(schema.tradeTimelineCandles)
      .values(rows.slice(i, i + 250));
  }
}

type SyncOpts = {
  market?: Market | null;
  /** 1m candles settlement already fetched for this symbol. */
  holdCandles?: Candle[];
  holdSource?: string;
  oiSeries?: OiPoint[];
  force?: boolean;
};

async function syncReviewTimeline(
  ctx: Ctx,
  review: ReviewRow,
  opts: SyncOpts = {},
): Promise<void> {
  if (!isSym(review.symbol)) return;
  const sym = review.symbol;
  const db = ctx.db<typeof schema>();
  const now = Date.now();
  const counts = await timelineCounts(ctx, review.id);
  const meta = timelineMeta(review, counts);
  if (meta.complete && !opts.force) {
    // Stamp the sync time even when nothing was missing, or the
    // maintenance queue (oldest-sync first) would keep re-picking this
    // finished review and never reach the ones still incomplete.
    await db
      .update(schema.tradeReviews)
      .set({ timelineSyncedMs: now })
      .where(eq(schema.tradeReviews.id, review.id));
    return;
  }
  const currentFunding =
    opts.market?.funding.get(sym) ?? review.closeFundingRate ??
    review.openFundingRate;
  const retryGapOk =
    opts.force || now - review.timelineSyncedMs > 10 * MINUTE_MS;

  // ---- pre: 24h of 1m before the open (backfilled in one range fetch)
  const preDone = counts.pre1m >= 1400 || counts.pre15m >= 90;
  if (!preDone && retryGapOk) {
    const start = floorMs(review.openMs, MINUTE_MS) - PRE_TIMELINE_MS;
    const end = floorMs(review.openMs, MINUTE_MS);
    const [got, oiSeries, fundingSeries] = await Promise.all([
      getCandlesRange(sym, 1, start, end).catch(() => null),
      fetchOiHistory(sym, start, end).catch(() => [] as OiPoint[]),
      fetchFundingHistory(sym, start, end + FUNDING_INTERVAL_MS).catch(
        () => [] as FundingPoint[],
      ),
    ]);
    if (got && got.candles.length > 0) {
      await storeTimelineCandles(
        ctx, review, "pre", 1, got.candles, got.source,
        oiSeries, fundingSeries, currentFunding, true,
      );
    }
  }

  // ---- hold: every 1m while the futures position is/was open
  if (review.kind === "futures") {
    const holdStart = floorMs(review.openMs, MINUTE_MS);
    const holdEnd = review.closeMs ?? now + 1000;
    const lastT = counts.holdLastT;
    const tailStart = lastT != null ? lastT : holdStart;
    const needsTail =
      counts.hold15m === 0 &&
      (lastT == null || lastT < floorMs(holdEnd, MINUTE_MS));
    if (needsTail) {
      let candles: Candle[] = [];
      let source = opts.holdSource ?? "binance";
      const prefetched = (opts.holdCandles ?? []).filter(
        (c) => c.t >= tailStart && c.t < holdEnd,
      );
      const prefetchedCovers =
        prefetched.length > 0 &&
        (prefetched[0]?.t ?? Infinity) <= tailStart + MINUTE_MS;
      if (prefetchedCovers) {
        candles = prefetched;
      } else {
        const got = await getCandlesRange(sym, 1, tailStart, holdEnd).catch(
          () => null,
        );
        if (got) {
          candles = got.candles;
          source = got.source;
        }
      }
      if (candles.length > 0) {
        const spanMs = holdEnd - tailStart;
        // A shared OI series from settlement covers roughly the last
        // day; if this tail starts before it, fetch the exact range.
        const sharedOi = opts.oiSeries;
        const sharedCovers =
          sharedOi != null &&
          sharedOi.length > 0 &&
          (candles[0]?.t ?? 0) >= (sharedOi[0]?.t ?? Infinity) - 10 * MINUTE_MS;
        const oiSeries = sharedCovers
          ? sharedOi
          : await fetchOiHistory(
              sym,
              tailStart - 10 * MINUTE_MS,
              Math.min(now, holdEnd),
            ).catch(() => [] as OiPoint[]);
        // Short live tails belong to the current funding cycle, whose
        // rate is the market's predicted one; longer/backdated spans
        // need the settled-rate history to label each cycle correctly.
        const fundingSeries =
          spanMs > 2 * 3600 * 1000 || !opts.market
            ? await fetchFundingHistory(
                sym,
                tailStart,
                holdEnd + FUNDING_INTERVAL_MS,
              ).catch(() => [] as FundingPoint[])
            : [];
        await storeTimelineCandles(
          ctx, review, "hold", 1, candles, source,
          oiSeries, fundingSeries, currentFunding,
        );
      }
    }
  }

  // ---- post: 4h of 15m after the close/fill, completed as time passes
  const anchor = review.kind === "spot" ? review.openMs : review.closeMs;
  if (anchor != null && now > anchor && !meta.postComplete) {
    const dueEnd = anchor + POST_TIMELINE_MS;
    const start = floorMs(anchor, 15 * MINUTE_MS);
    const end = Math.min(now + 1000, dueEnd);
    const [got, oiSeries, fundingSeries] = await Promise.all([
      getCandlesRange(sym, 15, start, end).catch(() => null),
      fetchOiHistory(sym, start, Math.min(now, dueEnd)).catch(
        () => [] as OiPoint[],
      ),
      fetchFundingHistory(sym, start, dueEnd + FUNDING_INTERVAL_MS).catch(
        () => [] as FundingPoint[],
      ),
    ]);
    if (got && got.candles.length > 0) {
      await storeTimelineCandles(
        ctx, review, "post", 15, got.candles, got.source,
        oiSeries, fundingSeries, currentFunding, true,
      );
    }
  }

  // ---- indicator / OI backfill for trades captured before this upgrade
  const patch: Partial<ReviewRow> = {};
  if (review.openIndicators == null && retryGapOk) {
    const [long15, oi] = await Promise.all([
      getCandles(sym, "15m", 200, review.openMs).catch(() => null),
      oiNear(sym, review.openMs).catch(() => null),
    ]);
    if (long15 && long15.candles.length > 0) {
      patch.openIndicators = JSON.stringify(
        computeIndicators(long15.candles, review.openMs),
      );
    }
    if (review.openOi == null && oi != null) patch.openOi = oi;
  }
  if (
    review.kind === "futures" &&
    review.closeMs != null &&
    review.closeIndicators == null &&
    retryGapOk
  ) {
    const [long15, oi] = await Promise.all([
      getCandles(sym, "15m", 200, review.closeMs).catch(() => null),
      oiNear(sym, review.closeMs).catch(() => null),
    ]);
    if (long15 && long15.candles.length > 0) {
      patch.closeIndicators = JSON.stringify(
        computeIndicators(long15.candles, review.closeMs),
      );
    }
    if (review.closeOi == null && oi != null) patch.closeOi = oi;
  }

  await db
    .update(schema.tradeReviews)
    .set({ ...patch, timelineSyncedMs: now, updatedMs: now })
    .where(eq(schema.tradeReviews.id, review.id));
}

/**
 * 90-day degradation: 1m timeline rows older than the cutoff are
 * aggregated into 15m rows of the same phase (OI / funding / upnl take
 * the bucket's last value) and the 1m rows removed. The 15m record is
 * permanent; a decade of trades stays a few MB.
 */
async function degradeOldTimelines(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const cutoff = Date.now() - DEGRADE_AFTER_MS;
  const probe = await db
    .select({ id: schema.tradeTimelineCandles.id })
    .from(schema.tradeTimelineCandles)
    .where(
      and(
        eq(schema.tradeTimelineCandles.intervalMin, 1),
        lt(schema.tradeTimelineCandles.t, cutoff),
      ),
    )
    .limit(1);
  if (probe.length === 0) return;
  const groups = await db
    .select({
      reviewId: schema.tradeTimelineCandles.reviewId,
      phase: schema.tradeTimelineCandles.phase,
    })
    .from(schema.tradeTimelineCandles)
    .where(
      and(
        eq(schema.tradeTimelineCandles.intervalMin, 1),
        lt(schema.tradeTimelineCandles.t, cutoff),
      ),
    )
    .groupBy(
      schema.tradeTimelineCandles.reviewId,
      schema.tradeTimelineCandles.phase,
    )
    .limit(20);
  for (const g of groups) {
    const rows = await db
      .select()
      .from(schema.tradeTimelineCandles)
      .where(
        and(
          eq(schema.tradeTimelineCandles.reviewId, g.reviewId),
          eq(schema.tradeTimelineCandles.phase, g.phase),
          eq(schema.tradeTimelineCandles.intervalMin, 1),
          lt(schema.tradeTimelineCandles.t, cutoff),
        ),
      )
      .orderBy(asc(schema.tradeTimelineCandles.t));
    // Only degrade buckets that lie entirely before the cutoff, so a
    // still-recent partial bucket never loses its minute detail early.
    const buckets = new Map<number, typeof rows>();
    for (const r of rows) {
      const b = floorMs(r.t, 15 * MINUTE_MS);
      if (b + 15 * MINUTE_MS > cutoff) continue;
      const arr = buckets.get(b) ?? [];
      arr.push(r);
      buckets.set(b, arr);
    }
    if (buckets.size === 0) continue;
    const lastNonNull = <T,>(
      arr: typeof rows,
      pick: (r: (typeof rows)[number]) => T | null,
    ): T | null => {
      for (let i = arr.length - 1; i >= 0; i--) {
        const v = arr[i] ? pick(arr[i] as (typeof rows)[number]) : null;
        if (v != null) return v;
      }
      return null;
    };
    const degraded = [...buckets.entries()].map(([t, arr]) => {
      const first = arr[0];
      const last = arr[arr.length - 1];
      return {
        reviewId: g.reviewId,
        phase: g.phase,
        intervalMin: 15,
        t,
        o: first?.o ?? 0,
        h: Math.max(...arr.map((r) => r.h)),
        l: Math.min(...arr.map((r) => r.l)),
        c: last?.c ?? 0,
        v: arr.reduce((a, r) => a + r.v, 0),
        oi: lastNonNull(arr, (r) => r.oi),
        fundingRate: lastNonNull(arr, (r) => r.fundingRate),
        upnl: lastNonNull(arr, (r) => r.upnl),
        source: last?.source ?? "",
      };
    });
    const maxBucketEnd =
      Math.max(...degraded.map((d) => d.t)) + 15 * MINUTE_MS;
    // Delete only the exact buckets being rewritten. A range delete
    // would wipe 15m rows degraded by earlier runs (degradation
    // progresses bucket by bucket as the 90-day cutoff advances), and
    // those rows are the permanent record.
    await db
      .delete(schema.tradeTimelineCandles)
      .where(
        and(
          eq(schema.tradeTimelineCandles.reviewId, g.reviewId),
          eq(schema.tradeTimelineCandles.phase, g.phase),
          eq(schema.tradeTimelineCandles.intervalMin, 15),
          inArray(
            schema.tradeTimelineCandles.t,
            degraded.map((d) => d.t),
          ),
        ),
      );
    for (let i = 0; i < degraded.length; i += 250) {
      await db
        .insert(schema.tradeTimelineCandles)
        .values(degraded.slice(i, i + 250));
    }
    await db
      .delete(schema.tradeTimelineCandles)
      .where(
        and(
          eq(schema.tradeTimelineCandles.reviewId, g.reviewId),
          eq(schema.tradeTimelineCandles.phase, g.phase),
          eq(schema.tradeTimelineCandles.intervalMin, 1),
          lt(schema.tradeTimelineCandles.t, maxBucketEnd),
        ),
      );
  }
}

/**
 * Gradual maintenance on refresh / hourly settleCheck: degrade aged
 * minute rows, complete post windows whose 4h has elapsed, and
 * backfill older trades that predate the timeline (a couple per run,
 * oldest-sync first; complete reviews early-exit inside the sync).
 */
async function maintainTimelines(
  ctx: Ctx,
  market: Market,
): Promise<void> {
  await safely("timeline degrade", () => degradeOldTimelines(ctx));
  const db = ctx.db<typeof schema>();
  const staleBefore = Date.now() - 10 * MINUTE_MS;
  const candidates = await db
    .select()
    .from(schema.tradeReviews)
    .where(
      and(
        lt(schema.tradeReviews.timelineSyncedMs, staleBefore),
        or(
          eq(schema.tradeReviews.status, "closed"),
          eq(schema.tradeReviews.status, "liquidated"),
          eq(schema.tradeReviews.status, "reset"),
          eq(schema.tradeReviews.status, "filled"),
        ),
      ),
    )
    .orderBy(asc(schema.tradeReviews.timelineSyncedMs))
    .limit(2);
  for (const review of candidates) {
    await safely("timeline maintain", () =>
      syncReviewTimeline(ctx, review, { market }),
    );
  }
}

// -------------------------------------------------------- settlement engine

type SettleResult = { fills: number; liquidations: number; fundingEvents: number };

async function liquidatePosition(
  ctx: Ctx,
  account: Account,
  pos: Pos,
  settlePrice: number,
  whenMs: number,
  market: Market,
  // 1m extremes up to the liquidation, folded into the review's
  // max/min unrealized PnL. Without them a position that ran up and
  // then crashed between two settlement runs (or filled and liquidated
  // while the user was away) would report only the seed and the
  // liquidation point, losing the best excursion entirely.
  excursion: { t: number; price: number }[] = [],
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const dir = dirSign(pos.side);
  const grossExec = dir * (settlePrice - pos.entryPrice) * pos.qty;
  const payout = Math.max(0, money(effMargin(pos) + grossExec));
  const grossRef = money(dir * (settlePrice - pos.refEntryPrice) * pos.qty);
  const netPnl = money(payout - pos.margin - pos.openFee);
  account.cash = money(account.cash + payout);
  await saveCash(ctx, account.cash);
  await db
    .update(schema.futuresPositions)
    .set({
      status: "liquidated",
      closePrice: settlePrice,
      closeFee: 0,
      grossPnl: grossRef,
      netPnl,
      closedMs: whenMs,
    })
    .where(eq(schema.futuresPositions.id, pos.id));
  await db.insert(schema.orders).values({
    market: "futures",
    symbol: pos.symbol,
    side: pos.side,
    type: "market",
    limitPrice: null,
    refPrice: null,
    qty: pos.qty,
    amountUsdt: money(pos.qty * settlePrice),
    leverage: pos.leverage,
    margin: pos.margin,
    status: "liquidated",
    fillPrice: settlePrice,
    fee: money(pos.openFee),
    slippageCost: money(pos.openSlippage),
    grossPnl: grossRef,
    fundingTotal: money(pos.fundingPaid),
    netPnl,
    positionId: pos.id,
    note: "爆仓强平",
    createdMs: whenMs,
    filledMs: whenMs,
  });
  await insertBill(ctx, {
    kind: "liquidation",
    symbol: pos.symbol,
    description: `${pos.symbol} 永续 ${pos.side === "long" ? "做多" : "做空"} ${pos.leverage}倍 爆仓 @ ${settlePrice}`,
    // Event-based: open fee/slippage and funding were already billed on
    // their own events, so this bill is the liquidation's price result
    // alone and bill nets stay additive (see closePosition).
    grossPnl: grossRef,
    fee: 0,
    slippage: 0,
    funding: 0,
    net: grossRef,
  });
  pos.status = "liquidated";
  await safely("liquidation", async () => {
    await updateExcursion(ctx, pos, [
      ...excursion,
      { t: whenMs, price: settlePrice },
    ]);
    await recordReviewClose(ctx, market, pos, {
      status: "liquidated",
      closeMs: whenMs,
      closePrice: settlePrice,
      closeRefPrice: settlePrice,
      grossPnl: grossRef,
      netPnl,
    });
  });
}

async function fillLimitOrder(
  ctx: Ctx,
  account: Account,
  order: Ord,
  fillCandleT: number,
  market: Market,
): Promise<Pos | null> {
  const db = ctx.db<typeof schema>();
  const sym = order.symbol as Sym;
  const limit = order.limitPrice ?? 0;
  const filledMs = fillCandleT + 60000;
  let created: Pos | null = null;
  // Review snapshot runs after the order row flips to filled, so the
  // equity it records no longer counts this order's frozen funds.
  let review: (() => Promise<void>) | null = null;

  if (order.market === "spot" && order.side === "buy") {
    // Cash (cost + fee) was frozen at placement; just deliver the coins.
    await addHolding(ctx, sym, order.qty, limit);
    order.grossPnl = 0;
    order.netPnl = money(-order.fee);
    await insertBill(ctx, {
      kind: "spot_trade",
      symbol: sym,
      description: `${sym} 现货限价买入 ${order.qty} @ ${limit}`,
      grossPnl: 0,
      fee: order.fee,
      slippage: 0,
      funding: 0,
      net: money(-order.fee),
    });
    const fee = order.fee;
    review = () =>
      recordReviewOpen(ctx, market, {
        kind: "spot", symbol: sym, side: "buy", leverage: null,
        qty: order.qty, margin: null, positionId: null, status: "filled",
        openMs: filledMs, openPrice: limit, openRefPrice: limit,
        ratioAmount: money(order.qty * limit),
        reason: order.openReason, grossPnl: 0, netPnl: money(-fee),
      });
  } else if (order.market === "spot" && order.side === "sell") {
    // Coins were frozen out of the holding at placement.
    const proceeds = money(order.qty * limit);
    const fee = money(proceeds * SPOT_FEE_RATE);
    account.cash = money(account.cash + proceeds - fee);
    await saveCash(ctx, account.cash);
    const basis = order.refPrice ?? limit;
    const gross = money((limit - basis) * order.qty);
    order.fee = fee;
    order.grossPnl = gross;
    order.netPnl = money(gross - fee);
    await insertBill(ctx, {
      kind: "spot_trade",
      symbol: sym,
      description: `${sym} 现货限价卖出 ${order.qty} @ ${limit}`,
      grossPnl: gross,
      fee,
      slippage: 0,
      funding: 0,
      net: money(gross - fee),
    });
    review = () =>
      recordReviewOpen(ctx, market, {
        kind: "spot", symbol: sym, side: "sell", leverage: null,
        qty: order.qty, margin: null, positionId: null, status: "filled",
        openMs: filledMs, openPrice: limit, openRefPrice: limit,
        ratioAmount: proceeds,
        reason: order.openReason, grossPnl: gross,
        netPnl: money(gross - fee),
      });
  } else if (order.market === "futures") {
    // Margin + estimated fee were frozen at placement.
    const margin = order.margin ?? 0;
    const lev = order.leverage ?? 1;
    const qty = floorTo((margin * lev) / limit, qtyDec(sym));
    const notional = qty * limit;
    const openFee = money(notional * FUTURES_FEE_RATE);
    const refund = money(order.fee - openFee);
    if (refund !== 0) {
      account.cash = money(account.cash + refund);
      await saveCash(ctx, account.cash);
    }
    const inserted = await db
      .insert(schema.futuresPositions)
      .values({
        symbol: sym,
        side: order.side === "long" ? "long" : "short",
        leverage: lev,
        qty,
        entryPrice: limit,
        refEntryPrice: limit,
        openSlippage: 0,
        margin,
        openFee,
        fundingPaid: 0,
        status: "open",
        openedMs: filledMs,
      })
      .returning();
    created = inserted[0] ?? null;
    order.fee = openFee;
    order.grossPnl = 0;
    order.netPnl = money(-openFee);
    order.qty = qty;
    order.amountUsdt = money(notional);
    order.positionId = created?.id ?? null;
    await insertBill(ctx, {
      kind: "futures_open",
      symbol: sym,
      description: `${sym} 永续限价${order.side === "long" ? "开多" : "开空"} ${lev}倍 @ ${limit}`,
      grossPnl: 0,
      fee: openFee,
      slippage: 0,
      funding: 0,
      net: money(-openFee),
    });
    if (created) {
      const posId = created.id;
      review = () =>
        recordReviewOpen(ctx, market, {
          kind: "futures", symbol: sym,
          side: order.side === "long" ? "long" : "short",
          leverage: lev, qty, margin, positionId: posId, status: "open",
          openMs: filledMs, openPrice: limit, openRefPrice: limit,
          ratioAmount: margin, reason: order.openReason,
        });
    }
  }

  order.status = "filled";
  order.fillPrice = limit;
  order.filledMs = filledMs;
  await db
    .update(schema.orders)
    .set({
      status: "filled",
      fillPrice: limit,
      filledMs,
      fee: order.fee,
      qty: order.qty,
      amountUsdt: order.amountUsdt,
      grossPnl: order.grossPnl,
      netPnl: order.netPnl,
      positionId: order.positionId,
    })
    .where(eq(schema.orders.id, order.id));
  if (review) await safely("limit fill", review);
  return created;
}

/**
 * Runs funding settlement, limit-order fills and liquidation checks against
 * the latest 1-minute candles. Called on every refresh, every trade action
 * and by the hourly settleCheck cron.
 */
async function runSettlement(
  ctx: Ctx,
  market: Market,
  opts?: { maintainTimelines?: boolean },
): Promise<SettleResult> {
  const db = ctx.db<typeof schema>();
  const account = await ensureAccount(ctx);
  const now = Date.now();
  const result: SettleResult = { fills: 0, liquidations: 0, fundingEvents: 0 };

  const positions = (
    await db
      .select()
      .from(schema.futuresPositions)
      .where(eq(schema.futuresPositions.status, "open"))
      .orderBy(asc(schema.futuresPositions.id))
  ).slice();
  const pending = (
    await db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.status, "pending"))
      .orderBy(asc(schema.orders.id))
  ).slice();

  // ---- funding: settle every missed UTC 00/08/16 boundary
  const lastBoundary = Math.floor(now / FUNDING_INTERVAL_MS) * FUNDING_INTERVAL_MS;
  if (account.lastFundingMs < lastBoundary) {
    for (const pos of positions) {
      const from = Math.max(account.lastFundingMs, pos.openedMs);
      const firstB =
        Math.floor(from / FUNDING_INTERVAL_MS) * FUNDING_INTERVAL_MS +
        FUNDING_INTERVAL_MS;
      if (firstB > lastBoundary) continue;
      const count =
        Math.floor((lastBoundary - firstB) / FUNDING_INTERVAL_MS) + 1;
      const ticker = market.tickers.get(pos.symbol as Sym);
      if (!ticker) continue;
      const rate = market.funding.get(pos.symbol as Sym) ?? DEFAULT_FUNDING_RATE;
      const cost = money(
        dirSign(pos.side) * rate * pos.qty * ticker.price * count,
      );
      if (cost === 0) continue;
      pos.fundingPaid = money(pos.fundingPaid + cost);
      result.fundingEvents += 1;
      await db
        .update(schema.futuresPositions)
        .set({ fundingPaid: pos.fundingPaid })
        .where(eq(schema.futuresPositions.id, pos.id));
      await insertBill(ctx, {
        kind: "funding",
        symbol: pos.symbol,
        description: `${pos.symbol} 永续资金费结算 ×${count} 期（费率 ${(rate * 100).toFixed(4)}%）`,
        grossPnl: 0,
        fee: 0,
        slippage: 0,
        funding: cost,
        net: money(-cost),
      });
    }
    account.lastFundingMs = lastBoundary;
  }

  // ---- 1m candles for every symbol with open exposure
  const needSymbols = new Set<string>();
  for (const p of positions) needSymbols.add(p.symbol);
  for (const o of pending) needSymbols.add(o.symbol);
  const candlesBySymbol = new Map<string, Candle[]>();
  await Promise.all(
    [...needSymbols].map(async (s) => {
      if (!isSym(s)) return;
      const got = await getCandles(s, "1m", 1000);
      if (got) candlesBySymbol.set(s, got.candles);
    }),
  );

  // ---- limit fills (judged on 1m candle high/low, filled at the limit)
  const newPositions: Pos[] = [];
  for (const order of pending) {
    if (order.limitPrice == null) continue;
    const candles = candlesBySymbol.get(order.symbol) ?? [];
    const hit = candles.find(
      (cd) =>
        cd.t + 60000 > order.createdMs &&
        (order.side === "buy" || order.side === "long"
          ? cd.l <= (order.limitPrice ?? Infinity)
          : cd.h >= (order.limitPrice ?? -Infinity)),
    );
    if (!hit) continue;
    const created = await fillLimitOrder(ctx, account, order, hit.t, market);
    result.fills += 1;
    if (created) newPositions.push(created);
  }
  positions.push(...newPositions);
  const newIds = new Set(newPositions.map((p) => p.id));

  // ---- liquidation checks (adverse-first within each minute candle)
  for (const pos of positions) {
    if (pos.status !== "open") continue;
    const candles = candlesBySymbol.get(pos.symbol) ?? [];
    const liq = liqPrice(pos);
    // Positions filled retroactively in this run (limit touched while the
    // user was away) must be scanned from their backdated open time, not
    // from the global lastCheckMs cursor, or a breach hours ago is missed.
    const sinceMs = newIds.has(pos.id)
      ? pos.openedMs
      : Math.max(pos.openedMs, account.lastCheckMs);
    const hit = candles.find(
      (cd) =>
        cd.t + 60000 > sinceMs &&
        cd.t >= pos.openedMs - 60000 &&
        (pos.side === "long" ? cd.l <= liq : cd.h >= liq),
    );
    if (hit) {
      await liquidatePosition(
        ctx, account, pos, liq, hit.t + 60000, market,
        excursionPoints(pos, candles.filter((cd) => cd.t <= hit.t)),
      );
      result.liquidations += 1;
      continue;
    }
    // Funding may have eaten the margin without a price touch.
    const ticker = market.tickers.get(pos.symbol as Sym);
    if (ticker && equityAt(pos, ticker.price) <= money(pos.qty * ticker.price * MAINT_RATE)) {
      await liquidatePosition(
        ctx, account, pos, ticker.price, now, market,
        excursionPoints(pos, candles),
      );
      result.liquidations += 1;
    }
  }

  // ---- review excursion: fold this run's 1m extremes into each open
  // position's best/worst unrealized PnL for later 复盘.
  for (const pos of positions) {
    if (pos.status !== "open") continue;
    await safely("excursion", () =>
      updateExcursion(
        ctx,
        pos,
        excursionPoints(pos, candlesBySymbol.get(pos.symbol) ?? []),
      ),
    );
  }

  // ---- review timeline: append this run's 1m candles to each open
  // position's hold phase (OHLCV + OI + funding + unrealized PnL), so
  // the whole holding period is on record minute by minute. OI history
  // is fetched once per symbol per run and shared across positions.
  const oiBySymbol = new Map<string, OiPoint[]>();
  for (const pos of positions) {
    if (pos.status !== "open" || !isSym(pos.symbol)) continue;
    await safely("timeline hold", async () => {
      const review = (
        await db
          .select()
          .from(schema.tradeReviews)
          .where(eq(schema.tradeReviews.positionId, pos.id))
          .orderBy(desc(schema.tradeReviews.id))
      )[0];
      if (!review || review.closeMs != null) return;
      let oiSeries = oiBySymbol.get(pos.symbol);
      if (!oiSeries) {
        oiSeries = await fetchOiHistory(
          pos.symbol as Sym,
          now - 26 * 3600 * 1000,
          now,
        ).catch(() => [] as OiPoint[]);
        oiBySymbol.set(pos.symbol, oiSeries);
      }
      await syncReviewTimeline(ctx, review, {
        market,
        holdCandles: candlesBySymbol.get(pos.symbol) ?? [],
        oiSeries,
      });
    });
  }

  // ---- funding backfill for positions filled retroactively in this run:
  // the global funding cursor has already advanced past the boundaries
  // between their backdated open time and now, so settle those here.
  for (const pos of newPositions) {
    if (pos.status !== "open") continue;
    const firstB =
      Math.floor(pos.openedMs / FUNDING_INTERVAL_MS) * FUNDING_INTERVAL_MS +
      FUNDING_INTERVAL_MS;
    if (firstB > lastBoundary) continue;
    const count =
      Math.floor((lastBoundary - firstB) / FUNDING_INTERVAL_MS) + 1;
    const ticker = market.tickers.get(pos.symbol as Sym);
    if (!ticker) continue;
    const rate = market.funding.get(pos.symbol as Sym) ?? DEFAULT_FUNDING_RATE;
    const cost = money(dirSign(pos.side) * rate * pos.qty * ticker.price * count);
    if (cost === 0) continue;
    pos.fundingPaid = money(pos.fundingPaid + cost);
    result.fundingEvents += 1;
    await db
      .update(schema.futuresPositions)
      .set({ fundingPaid: pos.fundingPaid })
      .where(eq(schema.futuresPositions.id, pos.id));
    await insertBill(ctx, {
      kind: "funding",
      symbol: pos.symbol,
      description: `${pos.symbol} 永续资金费补结 ×${count} 期（费率 ${(rate * 100).toFixed(4)}%）`,
      grossPnl: 0,
      fee: 0,
      slippage: 0,
      funding: cost,
      net: money(-cost),
    });
  }

  account.lastCheckMs = now;
  await db
    .update(schema.accountState)
    .set({ lastFundingMs: account.lastFundingMs, lastCheckMs: now })
    .where(eq(schema.accountState.id, 1));

  // Timeline maintenance rides refresh + the hourly cron only, never a
  // trade action, so backfilling an old trade can't delay a fill.
  if (opts?.maintainTimelines) {
    await safely("timeline maintain", () => maintainTimelines(ctx, market));
  }
  return result;
}

// ---------------------------------------------------------- equity curve

/** One recorded equity point. k: open | trade | move | hour | close (absent = legacy). */
type CurvePoint = { t: number; v: number; k?: string };

function parseCurve(raw: string): CurvePoint[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (pt): pt is CurvePoint =>
        typeof pt === "object" && pt !== null &&
        typeof (pt as { t?: unknown }).t === "number" &&
        typeof (pt as { v?: unknown }).v === "number",
    );
  } catch {
    return [];
  }
}

/**
 * Ensures every filled order (including liquidations and limit fills that
 * happened while the user was away) has a trade point on the curve at its
 * fill time. The value is the nearest recorded equity; direct market trades
 * additionally get an exact post-trade point from buildState's forceTrade.
 */
async function synthesizeTradePoints(
  ctx: Ctx,
  points: CurvePoint[],
  now: number,
  skipRecent: boolean,
): Promise<CurvePoint[]> {
  if (points.length === 0) return points;
  const db = ctx.db<typeof schema>();
  const filled = await db
    .select()
    .from(schema.orders)
    .where(
      or(
        eq(schema.orders.status, "filled"),
        eq(schema.orders.status, "liquidated"),
      ),
    )
    .orderBy(asc(schema.orders.id));
  const sorted = [...points].sort((a, b) => a.t - b.t);
  const tradeTimes = sorted.filter((p) => p.k === "trade").map((p) => p.t);
  const added: CurvePoint[] = [];
  let ptr = 0;
  for (const o of filled) {
    const t = o.filledMs;
    if (t == null || t > now) continue;
    // A just-executed direct trade gets its exact point via forceTrade;
    // don't also synthesize an approximate one seconds away from it.
    if (skipRecent && t >= now - 10 * 60 * 1000) continue;
    if (tradeTimes.some((et) => Math.abs(et - t) <= 2_000)) continue;
    while (ptr < sorted.length - 1 && (sorted[ptr + 1]?.t ?? Infinity) <= t) {
      ptr++;
    }
    const before = sorted[ptr];
    const after = sorted[ptr + 1];
    const nearest =
      before && after
        ? t - before.t <= after.t - t
          ? before
          : after
        : (before ?? after);
    if (!nearest) continue;
    added.push({ t, v: nearest.v, k: "trade" });
    tradeTimes.push(t);
  }
  if (added.length === 0) return points;
  return [...points, ...added].sort((a, b) => a.t - b.t);
}

// ------------------------------------------------------------- state output

const tickerZ = z.object({
  symbol: z.string(), price: z.number(), changePct: z.number(),
  high: z.number(), low: z.number(), volumeQuote: z.number(),
  priceDec: z.number(), qtyDec: z.number(), fundingRate: z.number(),
});
const holdingZ = z.object({
  symbol: z.string(), qty: z.number(), avgCost: z.number(), price: z.number(),
  value: z.number(), pnl: z.number(), pnlPct: z.number(),
});
const positionZ = z.object({
  id: z.number(), symbol: z.string(), side: z.string(), leverage: z.number(),
  qty: z.number(), entryPrice: z.number(), price: z.number(), margin: z.number(),
  upnl: z.number(), upnlPct: z.number(), liqPrice: z.number(),
  marginRatioPct: z.number(), fundingPaid: z.number(), openedMs: z.number(),
});
const orderZ = z.object({
  id: z.number(), market: z.string(), symbol: z.string(), side: z.string(),
  type: z.string(), limitPrice: z.number().nullable(), qty: z.number(),
  amountUsdt: z.number(), leverage: z.number().nullable(),
  margin: z.number().nullable(), status: z.string(),
  fillPrice: z.number().nullable(), fee: z.number(), slippageCost: z.number(),
  grossPnl: z.number().nullable(), fundingTotal: z.number(),
  netPnl: z.number().nullable(), note: z.string(), createdMs: z.number(),
  filledMs: z.number().nullable(),
});
const billZ = z.object({
  id: z.number(), kind: z.string(), symbol: z.string().nullable(),
  description: z.string(), grossPnl: z.number(), fee: z.number(),
  slippage: z.number(), funding: z.number(), net: z.number(),
  createdMs: z.number(),
});
const historyZ = z.object({
  id: z.number(), finalEquity: z.number(), totalPnl: z.number(),
  tradeCount: z.number(), liquidationCount: z.number(),
  startedMs: z.number(), endedMs: z.number(),
  // That round's archived lifetime curve (empty for pre-archive rounds).
  equityCurve: z.array(
    z.object({ t: z.number(), v: z.number(), k: z.string().optional() }),
  ),
});
const stateResponse = z.object({
  marketOk: z.boolean(),
  source: z.string(),
  updatedMs: z.number(),
  nextFundingMs: z.number(),
  tickers: z.array(tickerZ),
  account: z.object({
    cash: z.number(), spotValue: z.number(), marginUsed: z.number(),
    frozen: z.number(),
    totalEquity: z.number(), totalPnl: z.number(), totalPnlPct: z.number(),
  }),
  holdings: z.array(holdingZ),
  positions: z.array(positionZ),
  orders: z.array(orderZ),
  bills: z.array(billZ),
  history: z.array(historyZ),
  equityCurve: z.array(
    z.object({ t: z.number(), v: z.number(), k: z.string().optional() }),
  ),
});
type StateOut = z.infer<typeof stateResponse>;

async function buildState(
  ctx: Ctx,
  market: Market | null,
  opts?: { forceTrade?: boolean; tradeMs?: number },
): Promise<StateOut> {
  const db = ctx.db<typeof schema>();
  const account = await ensureAccount(ctx);
  const now = Date.now();
  const priceOf = (h: Holding): number =>
    market?.tickers.get(h.symbol as Sym)?.price ?? h.avgCost;

  const holdingRows = await db.select().from(schema.spotHoldings);
  const holdings = holdingRows.map((h) => {
    const price = priceOf(h);
    const value = money(h.qty * price);
    const pnl = money((price - h.avgCost) * h.qty);
    return {
      symbol: h.symbol,
      qty: h.qty,
      avgCost: h.avgCost,
      price,
      value,
      pnl,
      pnlPct: h.avgCost > 0 ? roundTo(((price - h.avgCost) / h.avgCost) * 100, 2) : 0,
    };
  });
  const spotValue = money(holdings.reduce((a, h) => a + h.value, 0));

  const openPos = await db
    .select()
    .from(schema.futuresPositions)
    .where(eq(schema.futuresPositions.status, "open"))
    .orderBy(desc(schema.futuresPositions.id));
  const positions = openPos.map((p) => {
    const price = market?.tickers.get(p.symbol as Sym)?.price ?? p.entryPrice;
    const upnl = upnlAt(p, price);
    const equity = equityAt(p, price);
    const notional = p.qty * price;
    return {
      id: p.id,
      symbol: p.symbol,
      side: p.side,
      leverage: p.leverage,
      qty: p.qty,
      entryPrice: p.entryPrice,
      price,
      margin: effMargin(p),
      upnl,
      upnlPct: p.margin > 0 ? roundTo((upnl / p.margin) * 100, 2) : 0,
      liqPrice: liqPrice(p),
      marginRatioPct: notional > 0 ? roundTo((equity / notional) * 100, 2) : 0,
      fundingPaid: p.fundingPaid,
      openedMs: p.openedMs,
    };
  });
  const marginUsed = money(openPos.reduce((a, p) => a + effMargin(p), 0));
  const posValue = money(
    positions.reduce((a, p) => a + Math.max(0, p.margin + p.upnl), 0),
  );

  // Funds frozen by pending orders are still the user's assets: a spot
  // buy freezes cost + fee, a spot sell freezes coins (marked at the
  // current price), a futures open freezes margin + estimated fee.
  const pendingRows = await db
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.status, "pending"));
  let frozen = 0;
  for (const o of pendingRows) {
    if (o.market === "spot" && o.side === "buy") {
      frozen += o.qty * (o.limitPrice ?? 0) + o.fee;
    } else if (o.market === "spot" && o.side === "sell") {
      const px =
        market?.tickers.get(o.symbol as Sym)?.price ?? o.limitPrice ?? 0;
      frozen += o.qty * px;
    } else if (o.market === "futures") {
      frozen += (o.margin ?? 0) + o.fee;
    }
  }
  frozen = money(frozen);

  const totalEquity = money(account.cash + spotValue + posValue + frozen);
  const totalPnl = money(totalEquity - INITIAL_CASH);

  // Equity curve: the account's full lifetime history. Backfill a trade
  // point for every fill, then record a new point only on a trade fill, a
  // >0.1% equity move, or the hourly fallback. Stored points are never
  // deleted or aggregated; the client downsamples only what it draws.
  let curve = parseCurve(account.equityCurve);
  curve = await synthesizeTradePoints(ctx, curve, now, opts?.forceTrade === true);
  curve = [...curve].sort((a, b) => a.t - b.t);
  if (market) {
    const last = curve[curve.length - 1];
    if (opts?.forceTrade) {
      // Stamp the point at the fill time itself so later backfill
      // recognizes it as this trade's point and never duplicates it.
      const tradeT = opts.tradeMs ?? now;
      if (last && last.t === tradeT) {
        curve[curve.length - 1] = { t: tradeT, v: totalEquity, k: "trade" };
      } else {
        curve.push({ t: tradeT, v: totalEquity, k: "trade" });
        curve.sort((a, b) => a.t - b.t);
      }
    } else if (!last) {
      curve.push({ t: now, v: totalEquity, k: "open" });
    } else if (
      totalEquity !== last.v &&
      Math.abs(totalEquity - last.v) >
        Math.max(1, Math.abs(last.v)) * EQUITY_MOVE_RATE &&
      now - last.t >= EQUITY_MOVE_MIN_GAP_MS
    ) {
      curve.push({ t: now, v: totalEquity, k: "move" });
    } else if (now - last.t >= EQUITY_HOUR_MS) {
      curve.push({ t: now, v: totalEquity, k: "hour" });
    }
  }
  const serializedCurve = JSON.stringify(curve);
  if (serializedCurve !== account.equityCurve) {
    await db
      .update(schema.accountState)
      .set({ equityCurve: serializedCurve })
      .where(eq(schema.accountState.id, 1));
  }

  const orderRows = await db
    .select()
    .from(schema.orders)
    .orderBy(desc(schema.orders.id))
    .limit(100);
  const billRows = await db
    .select()
    .from(schema.bills)
    .orderBy(desc(schema.bills.id))
    .limit(100);
  const historyRows = await db
    .select()
    .from(schema.historyRounds)
    .orderBy(desc(schema.historyRounds.id))
    .limit(50);

  return {
    marketOk: market != null,
    source: market?.source ?? "none",
    updatedMs: now,
    nextFundingMs:
      market?.nextFundingMs ??
      Math.floor(now / FUNDING_INTERVAL_MS) * FUNDING_INTERVAL_MS +
        FUNDING_INTERVAL_MS,
    tickers: market
      ? SYMBOLS.flatMap((s) => {
          const t = market.tickers.get(s);
          if (!t) return [];
          return [{
            symbol: s,
            price: t.price,
            changePct: roundTo(t.changePct, 2),
            high: t.high,
            low: t.low,
            volumeQuote: money(t.volumeQuote),
            priceDec: PRECISION[s].priceDec,
            qtyDec: PRECISION[s].qtyDec,
            fundingRate: market.funding.get(s) ?? DEFAULT_FUNDING_RATE,
          }];
        })
      : [],
    account: {
      cash: account.cash,
      spotValue,
      marginUsed,
      frozen,
      totalEquity,
      totalPnl,
      totalPnlPct: roundTo((totalPnl / INITIAL_CASH) * 100, 2),
    },
    holdings,
    positions,
    orders: orderRows.map((o) => ({
      id: o.id, market: o.market, symbol: o.symbol, side: o.side,
      type: o.type, limitPrice: o.limitPrice, qty: o.qty,
      amountUsdt: o.amountUsdt, leverage: o.leverage, margin: o.margin,
      status: o.status, fillPrice: o.fillPrice, fee: o.fee,
      slippageCost: o.slippageCost, grossPnl: o.grossPnl,
      fundingTotal: o.fundingTotal, netPnl: o.netPnl, note: o.note,
      createdMs: o.createdMs, filledMs: o.filledMs,
    })),
    bills: billRows.map((b) => ({
      id: b.id, kind: b.kind, symbol: b.symbol, description: b.description,
      grossPnl: b.grossPnl, fee: b.fee, slippage: b.slippage,
      funding: b.funding, net: b.net, createdMs: b.createdMs,
    })),
    history: historyRows.map((h) => ({
      id: h.id, finalEquity: h.finalEquity, totalPnl: h.totalPnl,
      tradeCount: h.tradeCount, liquidationCount: h.liquidationCount,
      startedMs: h.startedMs, endedMs: h.endedMs,
      equityCurve: parseCurve(h.equityCurve ?? "[]"),
    })),
    equityCurve: curve,
  };
}

const okResponse = z.object({ ok: z.literal(true), message: z.string() });
type OkOut = z.infer<typeof okResponse>;

async function freshMarketOrThrow(): Promise<Market> {
  const market = await getMarket();
  if (!market) throw new Error("行情源暂时不可用，请稍后重试");
  return market;
}

const indicatorsZ = z
  .object({
    rsi14: z.number().nullable(),
    macdDif: z.number().nullable(),
    macdDea: z.number().nullable(),
    macdHist: z.number().nullable(),
    volRatio: z.number().nullable(),
    basedOn: z.number(),
  })
  .nullable();

const snapshotZ = z
  .object({
    v: z.number().optional(),
    source: z.string(),
    capturedMs: z.number(),
    m15: z.array(
      z.object({
        t: z.number(), o: z.number(), h: z.number(),
        l: z.number(), c: z.number(), v: z.number(),
      }),
    ),
    h1: z.array(
      z.object({
        t: z.number(), o: z.number(), h: z.number(),
        l: z.number(), c: z.number(), v: z.number(),
      }),
    ),
    indicators: indicatorsZ.optional(),
    oi: z.number().nullable().optional(),
    fundingRate: z.number().nullable().optional(),
  })
  .nullable();

/**
 * Opening a review is a capture point too: if its timeline is still
 * incomplete (post window elapsed, or an older trade never backfilled),
 * sync it now so the page shows the full fluctuation record instead of
 * waiting for the next maintenance run. Throttled so a source outage
 * doesn't make every open retry a multi-request backfill.
 */
async function ensureReviewTimeline(
  ctx: Ctx,
  review: ReviewRow,
): Promise<{ review: ReviewRow; counts: TimelineCounts; meta: TimelineMeta }> {
  let counts = await timelineCounts(ctx, review.id);
  let meta = timelineMeta(review, counts);
  const now = Date.now();
  const postDue =
    meta.postDueMs != null && now >= meta.postDueMs && !meta.postComplete;
  if (!meta.complete && (postDue || now - review.timelineSyncedMs > MINUTE_MS)) {
    const market = await getMarket().catch(() => null);
    await safely("timeline ensure", () =>
      syncReviewTimeline(ctx, review, { market, force: postDue }),
    );
    const db = ctx.db<typeof schema>();
    const fresh = (
      await db
        .select()
        .from(schema.tradeReviews)
        .where(eq(schema.tradeReviews.id, review.id))
    )[0];
    if (fresh) review = fresh;
    counts = await timelineCounts(ctx, review.id);
    meta = timelineMeta(review, counts);
  }
  return { review, counts, meta };
}

type TimelineRowOut = {
  t: number; o: number; h: number; l: number; c: number; v: number;
  oi: number | null; fundingRate: number | null; upnl: number | null;
  phase: string; intervalMin: number;
};

/** Phase-aware aggregation of timeline rows to a coarser interval. */
function aggregateTimelineRows(
  rows: TimelineRowOut[],
  targetMin: number,
): TimelineRowOut[] {
  const buckets = new Map<string, TimelineRowOut>();
  for (const r of rows) {
    if (r.intervalMin >= targetMin) {
      buckets.set(`${r.phase}|${r.t}|${r.intervalMin}`, r);
      continue;
    }
    const b = floorMs(r.t, targetMin * MINUTE_MS);
    const key = `${r.phase}|${b}|${targetMin}`;
    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, { ...r, t: b, intervalMin: targetMin });
    } else {
      existing.h = Math.max(existing.h, r.h);
      existing.l = Math.min(existing.l, r.l);
      existing.c = r.c;
      existing.v += r.v;
      existing.oi = r.oi ?? existing.oi;
      existing.fundingRate = r.fundingRate ?? existing.fundingRate;
      existing.upnl = r.upnl ?? existing.upnl;
    }
  }
  const phaseRank = (p: string): number =>
    p === "pre" ? 0 : p === "hold" ? 1 : 2;
  return [...buckets.values()].sort(
    (a, b) => a.t - b.t || phaseRank(a.phase) - phaseRank(b.phase),
  );
}

// ------------------------------------------------------------------ actions

export const Actions = {
  refresh: defineAction({
    description:
      "拉取最新行情并运行结算（挂单成交、爆仓、资金费），返回账户、持仓、订单、账单与净值曲线的完整状态。",
    request: z.object({}),
    response: stateResponse,
    async handler(ctx): Promise<StateOut> {
      const market = await getMarket();
      if (market) {
        await runSettlement(ctx, market, { maintainTimelines: true });
      }
      return buildState(ctx, market);
    },
  }),

  getKlines: defineAction({
    description:
      "获取某个 USDT 交易对指定周期（1m/5m/15m/30m/1h/2h/4h/6h/12h/1d/1w）的 K 线数据；传 beforeMs 可按需加载该时刻之前的更早历史。",
    request: z.object({
      symbol: z.enum(SYMBOLS),
      interval: z.enum([
        "1m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "12h", "1d", "1w",
      ]),
      // History paging: return candles starting before this moment.
      beforeMs: z.number().int().positive().optional(),
      limit: z.number().int().min(10).max(500).optional(),
    }),
    response: z.object({
      source: z.string(),
      candles: z.array(
        z.object({
          t: z.number(), o: z.number(), h: z.number(),
          l: z.number(), c: z.number(), v: z.number(),
        }),
      ),
    }),
    async handler(_ctx, args) {
      const got = await getCandles(
        args.symbol,
        args.interval,
        args.limit ?? 300,
        args.beforeMs != null ? args.beforeMs - 1 : undefined,
      );
      if (!got) throw new Error("K 线数据暂时不可用，请稍后重试");
      return got;
    },
  }),

  getDepth: defineAction({
    description: "获取某个 USDT 交易对的盘口深度：卖盘与买盘各 10 档（价格 + 数量）。",
    request: z.object({
      symbol: z.enum(SYMBOLS),
    }),
    response: z.object({
      source: z.string(),
      bids: z.array(z.object({ price: z.number(), qty: z.number() })),
      asks: z.array(z.object({ price: z.number(), qty: z.number() })),
    }),
    async handler(_ctx, args) {
      const got = await fetchDepth(args.symbol);
      if (!got) throw new Error("盘口数据暂时不可用，请稍后重试");
      return got;
    },
  }),

  placeSpotOrder: defineAction({
    description: "现货下单：市价（带 0.05% 滑点）或限价挂单，手续费 0.1%。",
    request: z.object({
      symbol: z.enum(SYMBOLS),
      side: z.enum(["buy", "sell"]),
      type: z.enum(["market", "limit"]),
      amountUsdt: z.number().positive().max(100_000_000).optional(),
      qty: z.number().positive().max(1_000_000_000).optional(),
      limitPrice: z.number().positive().max(10_000_000).optional(),
      reason: z.string().trim().max(2000).optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkOut> {
      const db = ctx.db<typeof schema>();
      const market = await freshMarketOrThrow();
      await runSettlement(ctx, market);
      const account = await ensureAccount(ctx);
      const sym = args.symbol;
      const ticker = market.tickers.get(sym);
      if (!ticker) throw new Error("该币种行情暂时不可用");
      const ref = ticker.price;
      const now = Date.now();

      if (args.side === "buy" && args.type === "market") {
        const amount = args.amountUsdt ?? 0;
        if (amount < MIN_ORDER_USDT)
          throw new Error(`下单金额不能低于 ${MIN_ORDER_USDT} USDT`);
        const exec = roundPrice(sym, ref * (1 + SLIPPAGE_RATE));
        const qty = floorTo(amount / exec, qtyDec(sym));
        if (qty <= 0) throw new Error("下单金额太小，买不到最小数量");
        const cost = money(qty * exec);
        const fee = money(cost * SPOT_FEE_RATE);
        if (money(cost + fee) > account.cash)
          throw new Error(
            `可用余额不足：本次需要 ${money(cost + fee).toFixed(2)} USDT，可用 ${account.cash.toFixed(2)} USDT`,
          );
        account.cash = money(account.cash - cost - fee);
        await saveCash(ctx, account.cash);
        await addHolding(ctx, sym, qty, ref);
        const slippage = money((exec - ref) * qty);
        await db.insert(schema.orders).values({
          market: "spot", symbol: sym, side: "buy", type: "market",
          limitPrice: null, refPrice: ref, qty, amountUsdt: cost,
          leverage: null, margin: null, status: "filled", fillPrice: exec,
          fee, slippageCost: slippage, grossPnl: 0, fundingTotal: 0,
          netPnl: money(-fee - slippage), positionId: null,
          openReason: args.reason ?? "", note: "",
          createdMs: now, filledMs: now,
        });
        await insertBill(ctx, {
          kind: "spot_trade", symbol: sym,
          description: `${sym} 现货市价买入 ${qty} @ ${exec}`,
          grossPnl: 0, fee, slippage, funding: 0, net: money(-fee - slippage),
        });
        const stBuy = await buildState(ctx, market, { forceTrade: true, tradeMs: now });
        await safely("spot buy", () =>
          recordReviewOpen(ctx, market, {
            kind: "spot", symbol: sym, side: "buy", leverage: null,
            qty, margin: null, positionId: null, status: "filled",
            openMs: now, openPrice: exec, openRefPrice: ref,
            ratioAmount: cost, equity: stBuy.account.totalEquity,
            reason: args.reason ?? "", grossPnl: 0,
            netPnl: money(-fee - slippage),
          }),
        );
        ctx.invalidateQueries();
        return { ok: true, message: `买入成交：${qty} ${sym} @ ${exec}` };
      }

      if (args.side === "buy" && args.type === "limit") {
        const amount = args.amountUsdt ?? 0;
        if (amount < MIN_ORDER_USDT)
          throw new Error(`下单金额不能低于 ${MIN_ORDER_USDT} USDT`);
        if (args.limitPrice == null) throw new Error("请填写限价");
        const limit = roundPrice(sym, args.limitPrice);
        if (limit >= ref)
          throw new Error("买入限价高于现价，会立即成交，请改用市价单");
        const qty = floorTo(amount / limit, qtyDec(sym));
        const cost = money(qty * limit);
        if (qty <= 0 || cost < MIN_ORDER_USDT)
          throw new Error(`下单金额不能低于 ${MIN_ORDER_USDT} USDT`);
        const fee = money(cost * SPOT_FEE_RATE);
        if (money(cost + fee) > account.cash)
          throw new Error(
            `可用余额不足：挂单需冻结 ${money(cost + fee).toFixed(2)} USDT，可用 ${account.cash.toFixed(2)} USDT`,
          );
        account.cash = money(account.cash - cost - fee);
        await saveCash(ctx, account.cash);
        await db.insert(schema.orders).values({
          market: "spot", symbol: sym, side: "buy", type: "limit",
          limitPrice: limit, refPrice: ref, qty, amountUsdt: cost,
          leverage: null, margin: null, status: "pending", fillPrice: null,
          fee, slippageCost: 0, grossPnl: null, fundingTotal: 0,
          netPnl: null, positionId: null,
          openReason: args.reason ?? "", note: "挂单冻结金额",
          createdMs: now, filledMs: null,
        });
        ctx.invalidateQueries();
        return { ok: true, message: `限价买单已挂：${qty} ${sym} @ ${limit}` };
      }

      // sells need the holding row
      const holdingRows = await db
        .select()
        .from(schema.spotHoldings)
        .where(eq(schema.spotHoldings.symbol, sym));
      const holding = holdingRows[0];
      const sellQty = roundTo(args.qty ?? 0, qtyDec(sym));
      if (!holding || sellQty <= 0 || sellQty > holding.qty)
        throw new Error(
          `持仓数量不足：当前持有 ${holding?.qty ?? 0} ${sym}`,
        );

      if (args.type === "market") {
        if (money(sellQty * ref) < MIN_ORDER_USDT)
          throw new Error(`下单金额不能低于 ${MIN_ORDER_USDT} USDT`);
        const exec = roundPrice(sym, ref * (1 - SLIPPAGE_RATE));
        const proceeds = money(sellQty * exec);
        const fee = money(proceeds * SPOT_FEE_RATE);
        const gross = money((ref - holding.avgCost) * sellQty);
        const slippage = money((ref - exec) * sellQty);
        const net = money(gross - fee - slippage);
        account.cash = money(account.cash + proceeds - fee);
        await saveCash(ctx, account.cash);
        await reduceHolding(ctx, sym, sellQty);
        await db.insert(schema.orders).values({
          market: "spot", symbol: sym, side: "sell", type: "market",
          limitPrice: null, refPrice: ref, qty: sellQty, amountUsdt: proceeds,
          leverage: null, margin: null, status: "filled", fillPrice: exec,
          fee, slippageCost: slippage, grossPnl: gross, fundingTotal: 0,
          netPnl: net, positionId: null,
          openReason: args.reason ?? "", note: "",
          createdMs: now, filledMs: now,
        });
        await insertBill(ctx, {
          kind: "spot_trade", symbol: sym,
          description: `${sym} 现货市价卖出 ${sellQty} @ ${exec}`,
          grossPnl: gross, fee, slippage, funding: 0, net,
        });
        const stSell = await buildState(ctx, market, { forceTrade: true, tradeMs: now });
        await safely("spot sell", () =>
          recordReviewOpen(ctx, market, {
            kind: "spot", symbol: sym, side: "sell", leverage: null,
            qty: sellQty, margin: null, positionId: null, status: "filled",
            openMs: now, openPrice: exec, openRefPrice: ref,
            ratioAmount: proceeds, equity: stSell.account.totalEquity,
            reason: args.reason ?? "", grossPnl: gross, netPnl: net,
          }),
        );
        ctx.invalidateQueries();
        return { ok: true, message: `卖出成交：${sellQty} ${sym} @ ${exec}` };
      }

      // spot limit sell: freeze the coins out of the holding
      if (args.limitPrice == null) throw new Error("请填写限价");
      const limit = roundPrice(sym, args.limitPrice);
      if (limit <= ref)
        throw new Error("卖出限价低于现价，会立即成交，请改用市价单");
      if (money(sellQty * limit) < MIN_ORDER_USDT)
        throw new Error(`下单金额不能低于 ${MIN_ORDER_USDT} USDT`);
      await reduceHolding(ctx, sym, sellQty);
      await db.insert(schema.orders).values({
        market: "spot", symbol: sym, side: "sell", type: "limit",
        limitPrice: limit, refPrice: holding.avgCost, qty: sellQty,
        amountUsdt: money(sellQty * limit),
        leverage: null, margin: null, status: "pending", fillPrice: null,
        fee: 0, slippageCost: 0, grossPnl: null, fundingTotal: 0,
        netPnl: null, positionId: null,
        openReason: args.reason ?? "", note: "挂单冻结持仓",
        createdMs: now, filledMs: null,
      });
      ctx.invalidateQueries();
      return { ok: true, message: `限价卖单已挂：${sellQty} ${sym} @ ${limit}` };
    },
  }),

  placeFuturesOrder: defineAction({
    description:
      "合约开仓：USDT 本位永续逐仓，做多/做空，杠杆 1–20 倍，市价带滑点或限价挂单，手续费 0.05%。",
    request: z.object({
      symbol: z.enum(SYMBOLS),
      side: z.enum(["long", "short"]),
      type: z.enum(["market", "limit"]),
      margin: z.number().positive().max(100_000_000),
      leverage: z.number().int().min(1).max(20),
      limitPrice: z.number().positive().max(10_000_000).optional(),
      reason: z.string().trim().max(2000).optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkOut> {
      const db = ctx.db<typeof schema>();
      const market = await freshMarketOrThrow();
      await runSettlement(ctx, market);
      const account = await ensureAccount(ctx);
      const sym = args.symbol;
      const ticker = market.tickers.get(sym);
      if (!ticker) throw new Error("该币种行情暂时不可用");
      const ref = ticker.price;
      const now = Date.now();
      const margin = money(args.margin);
      const lev = args.leverage;
      if (money(margin * lev) < MIN_ORDER_USDT)
        throw new Error(`名义价值（保证金×杠杆）不能低于 ${MIN_ORDER_USDT} USDT`);

      if (args.type === "market") {
        const exec = roundPrice(
          sym,
          args.side === "long" ? ref * (1 + SLIPPAGE_RATE) : ref * (1 - SLIPPAGE_RATE),
        );
        const qty = floorTo((margin * lev) / exec, qtyDec(sym));
        if (qty <= 0) throw new Error("保证金太小，买不到最小数量");
        const notional = money(qty * exec);
        const openFee = money(notional * FUTURES_FEE_RATE);
        if (money(margin + openFee) > account.cash)
          throw new Error(
            `可用余额不足：保证金 ${margin.toFixed(2)} + 手续费 ${openFee.toFixed(2)}，可用 ${account.cash.toFixed(2)} USDT`,
          );
        account.cash = money(account.cash - margin - openFee);
        await saveCash(ctx, account.cash);
        const slippage = money(Math.abs(exec - ref) * qty);
        const inserted = await db
          .insert(schema.futuresPositions)
          .values({
            symbol: sym, side: args.side, leverage: lev, qty,
            entryPrice: exec, refEntryPrice: ref, openSlippage: slippage,
            margin, openFee, fundingPaid: 0, status: "open", openedMs: now,
          })
          .returning();
        const pos = inserted[0];
        await db.insert(schema.orders).values({
          market: "futures", symbol: sym, side: args.side, type: "market",
          limitPrice: null, refPrice: ref, qty, amountUsdt: notional,
          leverage: lev, margin, status: "filled", fillPrice: exec,
          fee: openFee, slippageCost: slippage, grossPnl: 0, fundingTotal: 0,
          netPnl: money(-openFee - slippage), positionId: pos?.id ?? null,
          openReason: args.reason ?? "",
          note: "开仓", createdMs: now, filledMs: now,
        });
        await insertBill(ctx, {
          kind: "futures_open", symbol: sym,
          description: `${sym} 永续市价${args.side === "long" ? "开多" : "开空"} ${lev}倍 @ ${exec}`,
          grossPnl: 0, fee: openFee, slippage, funding: 0,
          net: money(-openFee - slippage),
        });
        const stOpen = await buildState(ctx, market, { forceTrade: true, tradeMs: now });
        if (pos) {
          await safely("futures open", () =>
            recordReviewOpen(ctx, market, {
              kind: "futures", symbol: sym, side: args.side,
              leverage: lev, qty, margin, positionId: pos.id,
              status: "open", openMs: now, openPrice: exec,
              openRefPrice: ref, ratioAmount: margin,
              equity: stOpen.account.totalEquity,
              reason: args.reason ?? "",
            }),
          );
        }
        ctx.invalidateQueries();
        return {
          ok: true,
          message: `${args.side === "long" ? "开多" : "开空"}成交：${qty} ${sym} @ ${exec}（${lev}倍）`,
        };
      }

      // futures limit open: freeze margin + estimated fee
      if (args.limitPrice == null) throw new Error("请填写限价");
      const limit = roundPrice(sym, args.limitPrice);
      if (args.side === "long" && limit >= ref)
        throw new Error("做多限价高于现价，会立即成交，请改用市价单");
      if (args.side === "short" && limit <= ref)
        throw new Error("做空限价低于现价，会立即成交，请改用市价单");
      const estFee = money(margin * lev * FUTURES_FEE_RATE);
      if (money(margin + estFee) > account.cash)
        throw new Error(
          `可用余额不足：挂单需冻结 ${(margin + estFee).toFixed(2)} USDT，可用 ${account.cash.toFixed(2)} USDT`,
        );
      const estQty = floorTo((margin * lev) / limit, qtyDec(sym));
      if (estQty <= 0) throw new Error("保证金太小，买不到最小数量");
      account.cash = money(account.cash - margin - estFee);
      await saveCash(ctx, account.cash);
      await db.insert(schema.orders).values({
        market: "futures", symbol: sym, side: args.side, type: "limit",
        limitPrice: limit, refPrice: ref, qty: estQty,
        amountUsdt: money(estQty * limit),
        leverage: lev, margin, status: "pending", fillPrice: null,
        fee: estFee, slippageCost: 0, grossPnl: null, fundingTotal: 0,
        netPnl: null, positionId: null,
        openReason: args.reason ?? "", note: "挂单冻结保证金",
        createdMs: now, filledMs: null,
      });
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `限价${args.side === "long" ? "开多" : "开空"}单已挂 @ ${limit}（${lev}倍）`,
      };
    },
  }),

  closePosition: defineAction({
    description: "一键平仓：按市价（含滑点）平掉一个合约仓位并生成完整账单。",
    request: z.object({ positionId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<OkOut> {
      const db = ctx.db<typeof schema>();
      const market = await freshMarketOrThrow();
      await runSettlement(ctx, market);
      const account = await ensureAccount(ctx);
      const rows = await db
        .select()
        .from(schema.futuresPositions)
        .where(eq(schema.futuresPositions.id, args.positionId));
      const pos = rows[0];
      if (!pos || pos.status !== "open")
        throw new Error("仓位不存在、已平仓或已爆仓");
      const sym = pos.symbol as Sym;
      const ticker = market.tickers.get(sym);
      if (!ticker) throw new Error("该币种行情暂时不可用");
      const ref = ticker.price;
      const now = Date.now();
      const dir = dirSign(pos.side);
      const exec = roundPrice(
        sym,
        pos.side === "long" ? ref * (1 - SLIPPAGE_RATE) : ref * (1 + SLIPPAGE_RATE),
      );
      const closeFee = money(pos.qty * exec * FUTURES_FEE_RATE);
      const grossExec = dir * (exec - pos.entryPrice) * pos.qty;
      const payout = Math.max(0, money(effMargin(pos) + grossExec - closeFee));
      const grossRef = money(dir * (ref - pos.refEntryPrice) * pos.qty);
      const closeSlippage = money(Math.abs(ref - exec) * pos.qty);
      const netPnl = money(payout - pos.margin - pos.openFee);
      account.cash = money(account.cash + payout);
      await saveCash(ctx, account.cash);
      await db
        .update(schema.futuresPositions)
        .set({
          status: "closed", closePrice: exec, closeFee,
          grossPnl: grossRef, netPnl, closedMs: now,
        })
        .where(eq(schema.futuresPositions.id, pos.id));
      await db.insert(schema.orders).values({
        market: "futures", symbol: sym, side: pos.side, type: "market",
        limitPrice: null, refPrice: ref, qty: pos.qty,
        amountUsdt: money(pos.qty * exec),
        leverage: pos.leverage, margin: pos.margin, status: "filled",
        fillPrice: exec, fee: money(pos.openFee + closeFee),
        slippageCost: money(pos.openSlippage + closeSlippage),
        grossPnl: grossRef, fundingTotal: money(pos.fundingPaid),
        netPnl, positionId: pos.id, note: "手动平仓",
        createdMs: now, filledMs: now,
      });
      await insertBill(ctx, {
        kind: "futures_close", symbol: sym,
        description: `${sym} 永续平仓 ${pos.side === "long" ? "多" : "空"} ${pos.leverage}倍 @ ${exec}`,
        // Event-based ledger entry: only this close's own fee and slippage.
        // The open fee/slippage sit on the futures_open bill and funding on
        // its own funding bills, so all bill nets sum to the equity change
        // with nothing counted twice. (The close ORDER row still carries
        // the position's cumulative totals.)
        grossPnl: grossRef, fee: closeFee,
        slippage: closeSlippage,
        funding: 0, net: money(grossRef - closeFee - closeSlippage),
      });
      const stClose = await buildState(ctx, market, { forceTrade: true, tradeMs: now });
      await safely("futures close", async () => {
        await updateExcursion(ctx, pos, [{ t: now, price: ref }]);
        await recordReviewClose(ctx, market, pos, {
          status: "closed",
          closeMs: now,
          closePrice: exec,
          closeRefPrice: ref,
          equity: stClose.account.totalEquity,
          grossPnl: grossRef,
          netPnl,
        });
      });
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `已平仓 @ ${exec}，净盈亏 ${netPnl >= 0 ? "+" : ""}${netPnl.toFixed(2)} USDT`,
      };
    },
  }),

  cancelOrder: defineAction({
    description: "撤销一个挂单，并退回冻结的金额、保证金或持仓。",
    request: z.object({ orderId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<OkOut> {
      const db = ctx.db<typeof schema>();
      const market = await getMarket();
      if (market) await runSettlement(ctx, market);
      const account = await ensureAccount(ctx);
      const rows = await db
        .select()
        .from(schema.orders)
        .where(eq(schema.orders.id, args.orderId));
      const order = rows[0];
      if (!order || order.status !== "pending")
        throw new Error("订单不存在或已经结束，无法撤销");
      const sym = order.symbol as Sym;
      if (order.market === "spot" && order.side === "buy") {
        const refund = money(order.qty * (order.limitPrice ?? 0) + order.fee);
        account.cash = money(account.cash + refund);
        await saveCash(ctx, account.cash);
      } else if (order.market === "spot" && order.side === "sell") {
        await addHolding(ctx, sym, order.qty, order.refPrice ?? order.limitPrice ?? 0);
      } else if (order.market === "futures") {
        const refund = money((order.margin ?? 0) + order.fee);
        account.cash = money(account.cash + refund);
        await saveCash(ctx, account.cash);
      }
      await db
        .update(schema.orders)
        .set({ status: "cancelled", note: "已撤销，冻结已退回" })
        .where(eq(schema.orders.id, order.id));
      ctx.invalidateQueries();
      return { ok: true, message: "挂单已撤销，冻结金额已退回" };
    },
  }),

  resetAccount: defineAction({
    description:
      "重置模拟账户：把本轮成绩与整条资产曲线归档进历史战绩，然后清仓清账、恢复 100,000 USDT 本金，新一轮独立记账。交易复盘记录保留不清。",
    request: z.object({}),
    response: okResponse,
    async handler(ctx): Promise<OkOut> {
      const db = ctx.db<typeof schema>();
      const market = await getMarket();
      if (market) await runSettlement(ctx, market);
      const account = await ensureAccount(ctx);
      const state = await buildState(ctx, market);
      const allOrders = await db.select().from(schema.orders);
      const allPos = await db.select().from(schema.futuresPositions);
      const tradeCount = allOrders.filter(
        (o) => o.status === "filled" || o.status === "liquidated",
      ).length;
      const liquidationCount = allPos.filter(
        (p) => p.status === "liquidated",
      ).length;
      const now = Date.now();
      // Archive this round's whole lifetime curve, closed with a final
      // point at the reset moment, before the new round starts from a
      // fresh opening point — rounds never mix.
      const archivedCurve = [...state.equityCurve];
      const lastArchived = archivedCurve[archivedCurve.length - 1];
      if (lastArchived && lastArchived.t === now) {
        archivedCurve[archivedCurve.length - 1] = {
          t: now, v: state.account.totalEquity, k: "close",
        };
      } else {
        archivedCurve.push({ t: now, v: state.account.totalEquity, k: "close" });
      }
      await db.insert(schema.historyRounds).values({
        finalEquity: state.account.totalEquity,
        totalPnl: state.account.totalPnl,
        tradeCount,
        liquidationCount,
        startedMs: account.roundStartedMs,
        endedMs: now,
        equityCurve: JSON.stringify(archivedCurve),
      });
      await db.delete(schema.orders);
      await db.delete(schema.futuresPositions);
      await db.delete(schema.spotHoldings);
      await db.delete(schema.bills);
      // Reviews survive the reset, but a review whose position was still
      // open must not stay "open" （持仓中） forever — its position row is
      // gone and nothing will ever close it. Mark it reset-closed at
      // this moment; open snapshot and excursion extremes stay intact.
      await db
        .update(schema.tradeReviews)
        .set({ status: "reset", closeMs: now, updatedMs: now })
        .where(eq(schema.tradeReviews.status, "open"));
      await db
        .update(schema.accountState)
        .set({
          cash: INITIAL_CASH,
          equityCurve: JSON.stringify([{ t: now, v: INITIAL_CASH, k: "open" }]),
          lastFundingMs:
            Math.floor(now / FUNDING_INTERVAL_MS) * FUNDING_INTERVAL_MS,
          lastCheckMs: now,
          roundStartedMs: now,
        })
        .where(eq(schema.accountState.id, 1));
      ctx.invalidateQueries();
      return { ok: true, message: "已重置：本轮成绩已存入历史战绩，本金恢复 100,000 USDT" };
    },
  }),

  getReviews: defineAction({
    description:
      "交易复盘列表：每笔已成交交易一条记录（开仓/平仓价格、净盈亏、最大浮盈浮亏、是否有开仓理由与复盘笔记），不含 K 线快照本体。",
    request: z.object({}),
    response: z.object({
      reviews: z.array(
        z.object({
          id: z.number(), kind: z.string(), symbol: z.string(),
          side: z.string(), leverage: z.number().nullable(),
          qty: z.number(), margin: z.number().nullable(),
          status: z.string(), openMs: z.number(), openPrice: z.number(),
          closeMs: z.number().nullable(), closePrice: z.number().nullable(),
          maxUpnl: z.number().nullable(), minUpnl: z.number().nullable(),
          netPnl: z.number().nullable(),
          hasReason: z.boolean(), hasNote: z.boolean(),
          priceDec: z.number(), qtyDec: z.number(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tradeReviews)
        .orderBy(desc(schema.tradeReviews.id))
        // List rows carry no snapshot body, so a generous cap keeps the
        // whole journal reachable instead of silently dropping the
        // oldest trades past 200.
        .limit(1000);
      return {
        reviews: rows.map((r) => ({
          id: r.id, kind: r.kind, symbol: r.symbol, side: r.side,
          leverage: r.leverage, qty: r.qty, margin: r.margin,
          status: r.status, openMs: r.openMs, openPrice: r.openPrice,
          closeMs: r.closeMs, closePrice: r.closePrice,
          maxUpnl: r.maxUpnl, minUpnl: r.minUpnl, netPnl: r.netPnl,
          hasReason: r.openReason.trim().length > 0,
          hasNote: r.reviewNote.trim().length > 0,
          priceDec: isSym(r.symbol) ? PRECISION[r.symbol].priceDec : 2,
          qtyDec: isSym(r.symbol) ? PRECISION[r.symbol].qtyDec : 4,
        })),
      };
    },
  }),

  getReviewDetail: defineAction({
    description:
      "单笔交易复盘详情：开仓与平仓各自的现场快照（32 根 15 分钟 K 线 + RSI14/MACD/成交量量比/未平仓量/资金费率）、当时价格、净值、仓位占比、最大浮盈浮亏、完整波动时间轴的完整度（开仓前 24 小时分钟线 / 持仓全程分钟线 / 平仓后 4 小时）、开仓理由与复盘笔记。打开时自动补齐缺失的时间轴段。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      review: z.object({
        id: z.number(), kind: z.string(), symbol: z.string(),
        side: z.string(), leverage: z.number().nullable(),
        qty: z.number(), margin: z.number().nullable(),
        status: z.string(),
        openMs: z.number(), openPrice: z.number(),
        openRefPrice: z.number().nullable(),
        openFundingRate: z.number().nullable(),
        openEquity: z.number().nullable(),
        openPositionRatio: z.number().nullable(),
        openSnapshot: snapshotZ,
        closeMs: z.number().nullable(), closePrice: z.number().nullable(),
        closeRefPrice: z.number().nullable(),
        closeFundingRate: z.number().nullable(),
        closeEquity: z.number().nullable(),
        closePositionRatio: z.number().nullable(),
        closeSnapshot: snapshotZ,
        maxUpnl: z.number().nullable(), maxUpnlMs: z.number().nullable(),
        maxUpnlPrice: z.number().nullable(),
        minUpnl: z.number().nullable(), minUpnlMs: z.number().nullable(),
        minUpnlPrice: z.number().nullable(),
        grossPnl: z.number().nullable(), fundingTotal: z.number(),
        netPnl: z.number().nullable(),
        openOi: z.number().nullable(), closeOi: z.number().nullable(),
        openIndicators: indicatorsZ, closeIndicators: indicatorsZ,
        timeline: z.object({
          preCount: z.number(), holdCount: z.number(),
          postCount: z.number(), postExpected: z.number(),
          postComplete: z.boolean(),
          postDueMs: z.number().nullable(),
          degraded: z.boolean(), complete: z.boolean(),
        }),
        openReason: z.string(), reviewNote: z.string(),
        priceDec: z.number(), qtyDec: z.number(),
      }),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tradeReviews)
        .where(eq(schema.tradeReviews.id, args.id));
      const found = rows[0];
      if (!found) throw new Error("复盘记录不存在");
      const { review: r, meta } = await ensureReviewTimeline(ctx, found);
      return {
        review: {
          id: r.id, kind: r.kind, symbol: r.symbol, side: r.side,
          leverage: r.leverage, qty: r.qty, margin: r.margin,
          status: r.status,
          openMs: r.openMs, openPrice: r.openPrice,
          openRefPrice: r.openRefPrice,
          openFundingRate: r.openFundingRate,
          openEquity: r.openEquity,
          openPositionRatio: r.openPositionRatio,
          openSnapshot: parseSnapshot(r.openSnapshot),
          closeMs: r.closeMs, closePrice: r.closePrice,
          closeRefPrice: r.closeRefPrice,
          closeFundingRate: r.closeFundingRate,
          closeEquity: r.closeEquity,
          closePositionRatio: r.closePositionRatio,
          closeSnapshot: parseSnapshot(r.closeSnapshot),
          maxUpnl: r.maxUpnl, maxUpnlMs: r.maxUpnlMs,
          maxUpnlPrice: r.maxUpnlPrice,
          minUpnl: r.minUpnl, minUpnlMs: r.minUpnlMs,
          minUpnlPrice: r.minUpnlPrice,
          grossPnl: r.grossPnl, fundingTotal: r.fundingTotal,
          netPnl: r.netPnl,
          openOi: r.openOi, closeOi: r.closeOi,
          openIndicators:
            parseIndicators(r.openIndicators) ??
            parseSnapshot(r.openSnapshot)?.indicators ??
            null,
          closeIndicators:
            parseIndicators(r.closeIndicators) ??
            parseSnapshot(r.closeSnapshot)?.indicators ??
            null,
          timeline: meta,
          openReason: r.openReason, reviewNote: r.reviewNote,
          priceDec: isSym(r.symbol) ? PRECISION[r.symbol].priceDec : 2,
          qtyDec: isSym(r.symbol) ? PRECISION[r.symbol].qtyDec : 4,
        },
      };
    },
  }),

  getReviewTimeline: defineAction({
    description:
      "单笔交易的完整波动时间轴：开仓前 24 小时 1 分钟线、持仓全程 1 分钟线（OHLCV+未平仓量+资金费率+浮盈）、平仓后 4 小时 15 分钟线。可按段（pre/hold/post/all）与分辨率（1m/15m）查询；分钟线保留 90 天后降级为 15 分钟线永久存，降级后返回的即 15 分钟数据。",
    request: z.object({
      id: z.number().int().positive(),
      phase: z.enum(["all", "pre", "hold", "post"]).default("all"),
      resolution: z.enum(["1m", "15m"]).default("15m"),
    }),
    response: z.object({
      candles: z.array(
        z.object({
          t: z.number(), o: z.number(), h: z.number(),
          l: z.number(), c: z.number(), v: z.number(),
          oi: z.number().nullable(),
          fundingRate: z.number().nullable(),
          upnl: z.number().nullable(),
          phase: z.string(), intervalMin: z.number(),
        }),
      ),
      actualIntervalMin: z.number(),
      degraded: z.boolean(),
      complete: z.boolean(),
      postComplete: z.boolean(),
      postDueMs: z.number().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const found = (
        await db
          .select()
          .from(schema.tradeReviews)
          .where(eq(schema.tradeReviews.id, args.id))
      )[0];
      if (!found) throw new Error("复盘记录不存在");
      const { meta } = await ensureReviewTimeline(ctx, found);
      const rows = await db
        .select()
        .from(schema.tradeTimelineCandles)
        .where(
          args.phase === "all"
            ? eq(schema.tradeTimelineCandles.reviewId, args.id)
            : and(
                eq(schema.tradeTimelineCandles.reviewId, args.id),
                eq(schema.tradeTimelineCandles.phase, args.phase),
              ),
        )
        .orderBy(asc(schema.tradeTimelineCandles.t));
      let out: TimelineRowOut[] = rows.map((r) => ({
        t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v,
        oi: r.oi, fundingRate: r.fundingRate, upnl: r.upnl,
        phase: r.phase, intervalMin: r.intervalMin,
      }));
      let actualIntervalMin = args.resolution === "15m" ? 15 : 1;
      if (args.resolution === "15m") {
        out = aggregateTimelineRows(out, 15);
      } else if (out.length > 8000) {
        // Very long hold at 1m: aggregate for transport, stored
        // minute rows are untouched and segment queries stay 1m.
        const target = out.length > 24000 ? 15 : 5;
        out = aggregateTimelineRows(out, target);
        actualIntervalMin = target;
      }
      if (meta.degraded && actualIntervalMin < 15) actualIntervalMin = 15;
      return {
        candles: out,
        actualIntervalMin,
        degraded: meta.degraded,
        complete: meta.complete,
        postComplete: meta.postComplete,
        postDueMs: meta.postDueMs,
      };
    },
  }),

  updateReview: defineAction({
    description: "保存一笔复盘的开仓理由与复盘笔记。",
    request: z.object({
      id: z.number().int().positive(),
      openReason: z.string().trim().max(2000),
      reviewNote: z.string().trim().max(5000),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkOut> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tradeReviews)
        .where(eq(schema.tradeReviews.id, args.id));
      if (!rows[0]) throw new Error("复盘记录不存在");
      await db
        .update(schema.tradeReviews)
        .set({
          openReason: args.openReason,
          reviewNote: args.reviewNote,
          updatedMs: Date.now(),
        })
        .where(eq(schema.tradeReviews.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, message: "复盘笔记已保存" };
    },
  }),

  settleCheck: defineAction({
    description:
      "定时结算检查：对未平仓仓位与挂单补做资金费结算、挂单成交判定和爆仓判定，并维护复盘时间轴（追加持仓分钟线、补全平仓后 4 小时、回填旧交易、90 天分钟线降级为 15 分钟线），每小时由定时任务调用。",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      fills: z.number(),
      liquidations: z.number(),
      fundingEvents: z.number(),
      checkedAtMs: z.number(),
    }),
    async handler(ctx) {
      const market = await getMarket();
      if (!market) {
        return {
          ok: false, fills: 0, liquidations: 0, fundingEvents: 0,
          checkedAtMs: Date.now(),
        };
      }
      const r = await runSettlement(ctx, market, {
        maintainTimelines: true,
      });
      await buildState(ctx, market);
      if (r.fills + r.liquidations + r.fundingEvents > 0) {
        ctx.invalidateQueries();
      }
      return {
        ok: true,
        fills: r.fills,
        liquidations: r.liquidations,
        fundingEvents: r.fundingEvents,
        checkedAtMs: Date.now(),
      };
    },
  }),
} satisfies ActionsModule;
