// 虚拟币模拟交易所 — 币安 / OKX 风格的深色交易界面（移动端优先）。
// 行情与账户状态全部来自服务端 refresh 动作（60 秒自动刷新）；
// 下单、平仓、撤单、重置都走服务端动作，前端只做展示与预计值计算。

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "./fields";
import type { Actions } from "../../server/src/actions";
import {
  api,
  cancelProfitTrigger,
  closePositionPartial,
  setProfitTrigger,
  type ApiResponse,
  type ProfitTrigger,
} from "./api";

const FIELDS = actionFields<typeof Actions>();

type State = ApiResponse<typeof api, "refresh">;
type Ticker = State["tickers"][number];
type Position = State["positions"][number];
type Candle = ApiResponse<typeof api, "getKlines">["candles"][number];

// Muse UI 2.0 themes. CSS tokens live in theme.css; PAL mirrors the
// paint colors for SVG attributes, which cannot take var(). App sets
// PAL from the active theme before children render, so a theme switch
// repaints charts without remounting anything (form/gesture state and
// business data are untouched).
type ThemeKey = "neon" | "pro";
type Palette = {
  up: string; down: string; accent: string; warn: string;
  onAccent: string; onUp: string; dim: string; surface: string;
  accentSoft: string; accentSofter: string; accentBorder: string;
  // Up-direction soft fills, kept apart from accentSoft: in Pro the
  // accent is blue but gains must stay green.
  upSoft: string; upSofter: string;
  downSoft: string; downSofter: string; downBorder: string; downMuted: string;
  upGlow: string;
};
const PALETTES: Record<ThemeKey, Palette> = {
  neon: {
    up: "#b8f135", down: "#ff4d7e", accent: "#b8f135", warn: "#b8f135",
    onAccent: "#16240a", onUp: "#16240a", dim: "#8a8a93", surface: "#121214",
    accentSoft: "rgba(184,241,53,0.12)", accentSofter: "rgba(184,241,53,0.055)",
    accentBorder: "rgba(184,241,53,0.45)",
    upSoft: "rgba(184,241,53,0.12)", upSofter: "rgba(184,241,53,0.055)",
    downSoft: "rgba(255,77,126,0.12)", downSofter: "rgba(255,77,126,0.045)",
    downBorder: "rgba(255,77,126,0.22)", downMuted: "rgba(255,120,155,0.55)",
    upGlow: "rgba(184,241,53,0.32)",
  },
  pro: {
    up: "#2ebd85", down: "#f6465d", accent: "#4da3ff", warn: "#f0b90b",
    onAccent: "#04101f", onUp: "#04150d", dim: "#93a7c2", surface: "#111c30",
    accentSoft: "rgba(77,163,255,0.14)", accentSofter: "rgba(77,163,255,0.07)",
    accentBorder: "rgba(77,163,255,0.5)",
    upSoft: "rgba(46,189,133,0.14)", upSofter: "rgba(46,189,133,0.07)",
    downSoft: "rgba(246,70,93,0.14)", downSofter: "rgba(246,70,93,0.06)",
    downBorder: "rgba(246,70,93,0.30)", downMuted: "rgba(246,120,135,0.65)",
    upGlow: "rgba(46,189,133,0.28)",
  },
};
let PAL: Palette = PALETTES.neon;
const MA7_COLOR = "#e8e8ee";
const MA25_COLOR = "#9a9aa6";

const SYMBOLS = [
  "BTC", "ETH", "SOL", "BNB", "XRP", "DOGE",
  "ADA", "AVAX", "LINK", "LTC", "TRX", "DOT",
] as const;
// 12 locked symbols: Chinese name + upright glyph icon (BTC ₿ upright).
const SYMBOL_META: Record<string, { name: string; glyph: string; color: string }> = {
  BTC: { name: "比特币", glyph: "₿", color: "#f7931a" },
  ETH: { name: "以太坊", glyph: "Ξ", color: "#627eea" },
  SOL: { name: "索拉纳", glyph: "◎", color: "#9945ff" },
  BNB: { name: "币安币", glyph: "◆", color: "#f0b90b" },
  XRP: { name: "瑞波币", glyph: "✕", color: "#25a4e8" },
  DOGE: { name: "狗狗币", glyph: "Ð", color: "#c2a633" },
  ADA: { name: "艾达币", glyph: "₳", color: "#3468d1" },
  AVAX: { name: "雪崩币", glyph: "▲", color: "#e84142" },
  LINK: { name: "预言机", glyph: "⬡", color: "#2a5ada" },
  LTC: { name: "莱特币", glyph: "Ł", color: "#a6b9d0" },
  TRX: { name: "波场币", glyph: "◭", color: "#ff060a" },
  DOT: { name: "波卡币", glyph: "●", color: "#e6007a" },
};
function CoinIcon({ symbol, size = 22 }: { symbol: string; size?: number }) {
  const m = SYMBOL_META[symbol];
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-full font-bold leading-none text-white"
      style={{
        width: size, height: size, fontSize: Math.round(size * 0.58),
        background: m?.color ?? "#555", transform: "none",
      }}
    >
      {m?.glyph ?? symbol.slice(0, 1)}
    </span>
  );
}
/** Price text that pulses green/red briefly when the value ticks. */
function PulseNum({
  value, text, className, style,
}: {
  value: number; text: string; className?: string; style?: React.CSSProperties;
}) {
  const prev = useRef(value);
  const [dir, setDir] = useState<"" | "up" | "down">("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (value !== prev.current && prev.current !== 0) {
      setDir(value > prev.current ? "up" : "down");
      setTick((t) => t + 1);
    }
    prev.current = value;
  }, [value]);
  return (
    <span
      key={tick}
      className={`${className ?? ""} ${dir ? `price-pulse-${dir}` : ""}`}
      style={style}
    >
      {text}
    </span>
  );
}

const INTERVALS = [
  { key: "1m", label: "1分" },
  { key: "5m", label: "5分" },
  { key: "15m", label: "15分" },
  { key: "30m", label: "30分" },
  { key: "1h", label: "1时" },
  { key: "2h", label: "2时" },
  { key: "4h", label: "4时" },
  { key: "6h", label: "6时" },
  { key: "12h", label: "12时" },
  { key: "1d", label: "日线" },
  { key: "1w", label: "周线" },
] as const;
type IntervalKey = (typeof INTERVALS)[number]["key"];
const INTERVAL_MS: Record<IntervalKey, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "2h": 7_200_000,
  "4h": 14_400_000,
  "6h": 21_600_000,
  "12h": 43_200_000,
  "1d": 86_400_000,
  "1w": 604_800_000,
};

// Chart display settings (persisted locally). Default MA + VOL, like the
// original chart; everything else is opt-in so the plot stays clean.
type ChartSettings = {
  ma: boolean;
  ema: boolean;
  boll: boolean;
  vol: boolean;
  macd: boolean;
  rsi: boolean;
  kdj: boolean;
  priceLine: boolean;
  costLine: boolean;
};
const DEFAULT_CHART_SETTINGS: ChartSettings = {
  ma: true, ema: false, boll: false, vol: true,
  macd: false, rsi: false, kdj: false,
  priceLine: true, costLine: true,
};

function loadPref(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}
function savePref(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage unavailable (private mode etc.) — preferences just won't stick
  }
}

// ------------------------------------------------------------ formatting

function fmtPrice(v: number, dec: number): string {
  return v.toLocaleString("en-US", {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  });
}
function fmtMoney(v: number): string {
  return v.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
function fmtSigned(v: number): string {
  return `${v > 0 ? "+" : ""}${fmtMoney(v)}`;
}
function fmtPct(v: number): string {
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}
function fmtQty(v: number, dec: number): string {
  return v.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: dec,
  });
}
function fmtTime(ms: number): string {
  return new Date(ms).toLocaleTimeString("zh-CN", { hour12: false });
}
function fmtDateTime(ms: number): string {
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}-${dd} ${fmtTime(ms)}`;
}
function fmtCountdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}
function pnlColor(v: number): string {
  return v > 0 ? PAL.up : v < 0 ? PAL.down : "var(--dim)";
}
function fmtCandleTime(ms: number, intervalMs: number): string {
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  if (intervalMs >= 86_400_000) return `${d.getFullYear()}-${mm}-${dd}`;
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

// ---------------------------------------------------------------- charts
//
// Indicators are computed from the actual candle series (full loaded
// history, not just the visible slice) with standard seeding: SMA/EMA
// start once a full period exists, RSI is Wilder-smoothed, KDJ seeds
// K=D=50 at the first full 9-candle window. Early points stay null
// rather than showing invented values.

type NumArr = (number | null)[];

function smaSeries(candles: Candle[], period: number): NumArr {
  const out: NumArr = new Array(candles.length).fill(null);
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    sum += candles[i]?.c ?? 0;
    if (i >= period) sum -= candles[i - period]?.c ?? 0;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function emaOf(values: (number | null)[], period: number): NumArr {
  const out: NumArr = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let seedSum = 0;
  let seedCount = 0;
  let prev: number | null = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) continue;
    if (prev == null) {
      seedSum += v;
      seedCount += 1;
      if (seedCount === period) {
        prev = seedSum / period;
        out[i] = prev;
      }
    } else {
      prev = v * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}

function bollSeries(candles: Candle[], period = 20, mult = 2) {
  const mid = smaSeries(candles, period);
  const up: NumArr = new Array(candles.length).fill(null);
  const low: NumArr = new Array(candles.length).fill(null);
  for (let i = period - 1; i < candles.length; i++) {
    const m = mid[i];
    if (m == null) continue;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = (candles[j]?.c ?? 0) - m;
      sq += d * d;
    }
    const sd = Math.sqrt(sq / period);
    up[i] = m + mult * sd;
    low[i] = m - mult * sd;
  }
  return { mid, up, low };
}

function macdSeries(candles: Candle[]) {
  const closes = candles.map((c) => c.c);
  const ema12 = emaOf(closes, 12);
  const ema26 = emaOf(closes, 26);
  const dif: NumArr = candles.map((_, i) => {
    const a = ema12[i];
    const b = ema26[i];
    return a != null && b != null ? a - b : null;
  });
  const dea = emaOf(dif, 9);
  const hist: NumArr = candles.map((_, i) => {
    const a = dif[i];
    const b = dea[i];
    return a != null && b != null ? 2 * (a - b) : null;
  });
  return { dif, dea, hist };
}

function rsiSeries(candles: Candle[], period = 14): NumArr {
  const out: NumArr = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = (candles[i]?.c ?? 0) - (candles[i - 1]?.c ?? 0);
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  const value = () =>
    loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  out[period] = value();
  for (let i = period + 1; i < candles.length; i++) {
    const d = (candles[i]?.c ?? 0) - (candles[i - 1]?.c ?? 0);
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = value();
  }
  return out;
}

function kdjSeries(candles: Candle[], period = 9) {
  const kArr: NumArr = new Array(candles.length).fill(null);
  const dArr: NumArr = new Array(candles.length).fill(null);
  const jArr: NumArr = new Array(candles.length).fill(null);
  let k = 50;
  let d = 50;
  for (let i = period - 1; i < candles.length; i++) {
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      const c = candles[j];
      if (!c) continue;
      if (c.h > hh) hh = c.h;
      if (c.l < ll) ll = c.l;
    }
    const close = candles[i]?.c ?? 0;
    const rsv = hh > ll ? ((close - ll) / (hh - ll)) * 100 : 50;
    k = (2 / 3) * k + (1 / 3) * rsv;
    d = (2 / 3) * d + (1 / 3) * k;
    kArr[i] = k;
    dArr[i] = d;
    jArr[i] = 3 * k - 2 * d;
  }
  return { k: kArr, d: dArr, j: jArr };
}

type CostLine = { price: number; label: string; color: string };
type TradeMarker = {
  t: number; buy: boolean; text: string; label?: string;
  /** futures-open=green 多/空, futures-close=red 多/空, spot B green / S red */
  kind?: "open" | "close" | "spot";
};

const EMA12_COLOR = "#f5c542";
const EMA26_COLOR = "#7dd3fc";
const BOLL_COLOR = "#c084fc";
const DIF_COLOR = "#e8e8ee";
const DEA_COLOR = "#f5c542";
const RSI_COLOR = "#c084fc";
const K_COLOR = "#e8e8ee";
const D_COLOR = "#f5c542";
const J_COLOR = "#ff4d7e";

const DEFAULT_VISIBLE = 80;
const MIN_VISIBLE = 12;
const MAX_VISIBLE = 260;

type GestureState = {
  pointers: Map<number, { x: number; y: number; type: string }>;
  startX: number;
  startY: number;
  startMs: number;
  moved: number;
  axis: "none" | "x" | "y";
  crosshair: boolean;
  startRightMs: number;
  startCount: number;
  startYZoom: number;
  pinch: { dist: number; midFrac: number; count: number; rightMs: number } | null;
  longTimer: number | undefined;
};

/**
 * Interactive K-line chart on the existing hand-drawn SVG stack.
 *
 * Viewport is {count, rightMs}: how many candles are visible and the
 * time at the right edge (null = pinned to the latest candle). Anchoring
 * to time keeps the view stable when older history is prepended or the
 * latest candle updates. Gestures use Pointer Events with pointer
 * capture: one finger pans horizontally (touch-action: pan-y lets the
 * page keep vertical scrolling), two fingers pinch-zoom around their
 * midpoint, long-press (or mouse hover) shows the crosshair, double-tap
 * resets. In fullscreen (fill) vertical drags rescale the price axis.
 * Only the visible slice is drawn, so long histories stay cheap.
 */
function KlineChart({
  candles: rawCandles,
  priceDec,
  costLines = [],
  alertLines = [],
  markers = [],
  intervalMs = 900_000,
  chartKey = "",
  fill = false,
  rotated = false,
  settings = DEFAULT_CHART_SETTINGS,
  livePrice,
  onNeedHistory,
  historyLoading = false,
}: {
  candles: Candle[];
  priceDec: number;
  costLines?: CostLine[];
  alertLines?: CostLine[];
  markers?: TradeMarker[];
  intervalMs?: number;
  chartKey?: string;
  /** Fill the parent box (fullscreen overlay) instead of a fixed height. */
  fill?: boolean;
  /**
   * The fullscreen layer is CSS-rotated 90deg (forced landscape): the
   * chart's time axis runs down the screen and its price axis across
   * it, so pointer deltas/positions must be mapped into chart-local
   * coordinates before direction detection. Without this, a landscape
   * left-right drag (screen-vertical) is misread as a price-axis zoom.
   */
  rotated?: boolean;
  settings?: ChartSettings;
  livePrice?: number;
  onNeedHistory?: () => void;
  historyLoading?: boolean;
}) {
  const [picked, setPicked] = useState<TradeMarker | null>(null);
  const [count, setCount] = useState(DEFAULT_VISIBLE);
  const [rightMs, setRightMs] = useState<number | null>(null);
  const [yZoom, setYZoom] = useState(1);
  const [cross, setCross] = useState<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<GestureState>({
    pointers: new Map(),
    startX: 0, startY: 0, startMs: 0, moved: 0,
    axis: "none", crosshair: false,
    startRightMs: 0, startCount: DEFAULT_VISIBLE, startYZoom: 1,
    pinch: null, longTimer: undefined,
  });
  const lastTapRef = useRef<{ t: number; x: number; y: number } | null>(null);

  const resetView = () => {
    setCount(DEFAULT_VISIBLE);
    setRightMs(null);
    setYZoom(1);
    setCross(null);
  };
  useEffect(() => {
    setPicked(null);
    resetView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartKey]);

  // Rotating (forced-landscape toggle, device rotation, resize) swaps
  // the screen axes under any in-flight gesture: drop all pointer /
  // pinch / long-press state so stale start points and zoom baselines
  // from the old layout can never leak into the new one. The rect is
  // re-read on every pointer event, so no cached size survives either.
  useEffect(() => {
    const g = gestureRef.current;
    g.pointers.clear();
    g.pinch = null;
    g.axis = "none";
    g.crosshair = false;
    g.moved = 0;
    window.clearTimeout(g.longTimer);
    lastTapRef.current = null;
    setCross(null);
  }, [rotated]);
  useEffect(() => {
    const onResize = () => {
      const g = gestureRef.current;
      if (g.pointers.size === 0) {
        window.clearTimeout(g.longTimer);
        setCross(null);
      }
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, []);

  // Live price merged into the forming (last) candle so its body/wick
  // move with the ticker between kline refetches.
  const candles = useMemo<Candle[]>(() => {
    if (!livePrice || livePrice <= 0 || rawCandles.length === 0) return rawCandles;
    const last = rawCandles[rawCandles.length - 1];
    if (!last) return rawCandles;
    return [
      ...rawCandles.slice(0, -1),
      { ...last, c: livePrice, h: Math.max(last.h, livePrice), l: Math.min(last.l, livePrice) },
    ];
  }, [rawCandles, livePrice]);
  const len = candles.length;
  const firstT = candles[0]?.t ?? 0;
  const lastCandle = candles[len - 1];
  const latestRightMs = lastCandle ? lastCandle.t + intervalMs : 0;
  const effCount = Math.max(1, Math.min(count, Math.max(len, 1)));
  const effRightMs = rightMs ?? latestRightMs;
  const endPos = len > 0 ? (effRightMs - firstT) / intervalMs : 0;
  const startPos = endPos - effCount;
  const startIdx = Math.max(0, Math.floor(startPos));
  const endIdx = Math.min(len, Math.ceil(endPos));
  const visible = candles.slice(startIdx, endIdx);

  // Ask for older history as the left edge approaches the loaded start.
  const needHistoryRef = useRef(onNeedHistory);
  needHistoryRef.current = onNeedHistory;
  useEffect(() => {
    if (len > 0 && startIdx < 40) needHistoryRef.current?.();
  }, [startIdx, len, historyLoading]);

  const indicators = useMemo(() => {
    const closes = candles.map((c) => c.c);
    return {
      ma7: settings.ma ? smaSeries(candles, 7) : null,
      ma25: settings.ma ? smaSeries(candles, 25) : null,
      ema12: settings.ema ? emaOf(closes, 12) : null,
      ema26: settings.ema ? emaOf(closes, 26) : null,
      boll: settings.boll ? bollSeries(candles) : null,
      macd: settings.macd ? macdSeries(candles) : null,
      rsi: settings.rsi ? rsiSeries(candles) : null,
      kdj: settings.kdj ? kdjSeries(candles) : null,
    };
  }, [candles, settings]);

  // Wheel zoom (desktop), anchored at the cursor. Native listener so
  // preventDefault works.
  const wheelStateRef = useRef({ count, effRightMs, effCount, startPos, firstT, intervalMs, len, latestRightMs, rotated });
  wheelStateRef.current = { count, effRightMs, effCount, startPos, firstT, intervalMs, len, latestRightMs, rotated };
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const s = wheelStateRef.current;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || s.len === 0) return;
      const factor = Math.exp(-ev.deltaY * 0.0016);
      const newCount = Math.max(
        MIN_VISIBLE,
        Math.min(MAX_VISIBLE, s.count / factor),
      );
      const f = s.rotated
        ? rect.height === 0
          ? 0
          : (ev.clientY - rect.top) / rect.height
        : (ev.clientX - rect.left) / rect.width;
      const anchor = s.startPos + f * s.effCount;
      const newStartPos = anchor - f * newCount;
      const newRight = s.firstT + (newStartPos + newCount) * s.intervalMs;
      const minRight = s.firstT + Math.min(newCount, s.len) * s.intervalMs * 0.45;
      const maxRight = s.latestRightMs + newCount * s.intervalMs * 0.12;
      setCount(newCount);
      setRightMs(Math.max(minRight, Math.min(maxRight, newRight)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);


  if (len === 0) {
    return (
      <div
        className={`flex items-center justify-center text-sm text-[var(--dim)] ${
          fill ? "h-full" : "h-[240px]"
        }`}
      >
        K 线加载中…
      </div>
    );
  }

  const W = 720;
  const PRICE_H = 232;
  const VOL_H = settings.vol ? 42 : 0;
  const subPanels: ("macd" | "rsi" | "kdj")[] = [
    ...(settings.macd ? (["macd"] as const) : []),
    ...(settings.rsi ? (["rsi"] as const) : []),
    ...(settings.kdj ? (["kdj"] as const) : []),
  ];
  const SUB_H = 62;
  const TIME_H = 18;
  const H = PRICE_H + VOL_H + subPanels.length * SUB_H + TIME_H;
  const step = W / effCount;
  const bodyW = Math.max(1, Math.min(14, step * 0.62));
  const xOf = (i: number) => (i + 0.5 - startPos) * step;

  let min = Infinity;
  let max = -Infinity;
  let maxVol = 0;
  for (const c of visible) {
    if (c.l < min) min = c.l;
    if (c.h > max) max = c.h;
    if (c.v > maxVol) maxVol = c.v;
  }
  if (indicators.boll) {
    for (let i = startIdx; i < endIdx; i++) {
      const u = indicators.boll.up[i];
      const l = indicators.boll.low[i];
      if (u != null && u > max) max = u;
      if (l != null && l < min) min = l;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    min = (lastCandle?.c ?? 1) * 0.99;
    max = (lastCandle?.c ?? 1) * 1.01;
  }
  const pad = (max - min) * 0.1 || max * 0.01 || 1;
  min -= pad;
  max += pad;
  if (yZoom !== 1) {
    const center = (min + max) / 2;
    const half = (max - min) / 2 / yZoom;
    min = center - half;
    max = center + half;
  }
  const y = (v: number) => ((max - v) / (max - min)) * PRICE_H;
  const gridVals = [0.25, 0.5, 0.75].map((f) => min + (max - min) * f);

  const linePoints = (series: NumArr | null): string => {
    if (!series) return "";
    const pts: string[] = [];
    const from = Math.max(0, startIdx - 1);
    const to = Math.min(len, endIdx + 1);
    for (let i = from; i < to; i++) {
      const v = series[i];
      if (v != null) pts.push(`${xOf(i).toFixed(1)},${y(v).toFixed(1)}`);
    }
    return pts.join(" ");
  };

  const crossCandle = cross != null ? candles[cross] : undefined;
  const focusIdx = cross ?? len - 1;
  const focusCandle = candles[focusIdx];
  const legend: { label: string; value: string; color: string }[] = [];
  const pushLegend = (
    label: string,
    series: NumArr | null | undefined,
    color: string,
    dec = priceDec,
  ) => {
    if (!series) return;
    const v = series[focusIdx];
    legend.push({
      label,
      value: v != null ? fmtPrice(v, dec) : "—",
      color,
    });
  };
  pushLegend("MA7", indicators.ma7, MA7_COLOR);
  pushLegend("MA25", indicators.ma25, MA25_COLOR);
  pushLegend("EMA12", indicators.ema12, EMA12_COLOR);
  pushLegend("EMA26", indicators.ema26, EMA26_COLOR);
  if (indicators.boll) {
    pushLegend("BOLL上", indicators.boll.up, BOLL_COLOR);
    pushLegend("中", indicators.boll.mid, BOLL_COLOR);
    pushLegend("下", indicators.boll.low, BOLL_COLOR);
  }
  if (settings.vol && focusCandle) {
    legend.push({
      label: "VOL",
      value: fmtQty(focusCandle.v, 2),
      color: "var(--dim)",
    });
  }
  if (indicators.macd) {
    pushLegend("DIF", indicators.macd.dif, DIF_COLOR, Math.max(2, priceDec));
    pushLegend("DEA", indicators.macd.dea, DEA_COLOR, Math.max(2, priceDec));
    pushLegend("MACD", indicators.macd.hist, "var(--dim)", Math.max(2, priceDec));
  }
  if (indicators.rsi) pushLegend("RSI14", indicators.rsi, RSI_COLOR, 1);
  if (indicators.kdj) {
    pushLegend("K", indicators.kdj.k, K_COLOR, 1);
    pushLegend("D", indicators.kdj.d, D_COLOR, 1);
    pushLegend("J", indicators.kdj.j, J_COLOR, 1);
  }

  const latestPrice = livePrice ?? lastCandle?.c ?? 0;
  const latestUp = lastCandle ? latestPrice >= lastCandle.o : true;
  const priceTag = fmtPrice(latestPrice, priceDec);
  const priceTagW = priceTag.length * 6.4 + 12;
  const priceTagY = Math.max(9, Math.min(PRICE_H - 9, y(latestPrice)));

  // ---------------------------------------------------------- gestures
  const clampCount = (n: number) =>
    Math.max(MIN_VISIBLE, Math.min(MAX_VISIBLE, n));
  const clampRight = (ms: number, cnt: number) => {
    const minRight = firstT + Math.min(cnt, len) * intervalMs * 0.45;
    const maxRight = latestRightMs + cnt * intervalMs * 0.12;
    return Math.max(minRight, Math.min(maxRight, ms));
  };
  // Fraction along the chart's time axis for a screen point. Rotated
  // 90deg clockwise, the chart's left edge is the bounding box's top
  // edge and local +x runs down the screen; getBoundingClientRect()
  // already returns the rotated (axis-swapped) box, read fresh here.
  const fracAtClient = (
    clientX: number,
    clientY: number,
    rect: DOMRect,
  ): number =>
    rotated
      ? rect.height === 0
        ? 0
        : (clientY - rect.top) / rect.height
      : rect.width === 0
        ? 0
        : (clientX - rect.left) / rect.width;
  // Screen delta -> chart-local delta. Rotated: local +x (toward newer
  // candles) is screen-down, local +y (price down) is screen-left.
  const localDelta = (dcx: number, dcy: number) =>
    rotated ? { dx: dcy, dy: -dcx } : { dx: dcx, dy: dcy };
  // Chart width in screen pixels (the time-axis extent).
  const chartWidthPx = (rect: DOMRect) => (rotated ? rect.height : rect.width);
  const indexAtClient = (clientX: number, clientY: number): number => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return len - 1;
    const pos = startPos + fracAtClient(clientX, clientY, rect) * effCount;
    return Math.max(0, Math.min(len - 1, Math.floor(pos)));
  };
  const settlePin = (ms: number) => {
    if (ms >= latestRightMs - intervalMs * 0.02) setRightMs(null);
    else setRightMs(ms);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // capture is best-effort; move/up still fire on the element
    }
    g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    if (g.pointers.size === 1) {
      g.startX = e.clientX;
      g.startY = e.clientY;
      g.startMs = Date.now();
      g.moved = 0;
      g.axis = "none";
      g.crosshair = false;
      g.startRightMs = effRightMs;
      g.startCount = count;
      g.startYZoom = yZoom;
      g.pinch = null;
      if (e.pointerType !== "mouse") {
        window.clearTimeout(g.longTimer);
        g.longTimer = window.setTimeout(() => {
          if (g.pointers.size === 1 && g.moved < 10) {
            g.crosshair = true;
            const p = [...g.pointers.values()][0];
            if (p) setCross(indexAtClient(p.x, p.y));
            try {
              navigator.vibrate?.(12);
            } catch {
              // no haptics available
            }
          }
        }, 360);
      }
    } else if (g.pointers.size === 2) {
      window.clearTimeout(g.longTimer);
      g.crosshair = false;
      setCross(null);
      const pts = [...g.pointers.values()];
      const a = pts[0];
      const b = pts[1];
      const rect = wrapRef.current?.getBoundingClientRect();
      if (a && b && rect) {
        g.pinch = {
          dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
          midFrac: fracAtClient((a.x + b.x) / 2, (a.y + b.y) / 2, rect),
          count,
          rightMs: effRightMs,
        };
      }
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    // Mouse hover (no button held) drives the crosshair.
    if (e.pointerType === "mouse" && e.buttons === 0) {
      if (g.pointers.size === 0) setCross(indexAtClient(e.clientX, e.clientY));
      return;
    }
    if (!g.pointers.has(e.pointerId)) return;
    g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });

    if (g.pointers.size === 2 && g.pinch) {
      const pts = [...g.pointers.values()];
      const a = pts[0];
      const b = pts[1];
      if (!a || !b) return;
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const newCount = clampCount((g.pinch.count * g.pinch.dist) / dist);
      // Anchor the candle under the pinch midpoint so it stays put.
      const startEndPos = (g.pinch.rightMs - firstT) / intervalMs;
      const startStartPos = startEndPos - g.pinch.count;
      const anchor = startStartPos + g.pinch.midFrac * g.pinch.count;
      const f = fracAtClient((a.x + b.x) / 2, (a.y + b.y) / 2, rect);
      const newStartPos = anchor - f * newCount;
      const newRight = firstT + (newStartPos + newCount) * intervalMs;
      setCount(newCount);
      setRightMs(clampRight(newRight, newCount));
      return;
    }

    if (g.pointers.size !== 1) return;
    const { dx, dy } = localDelta(
      e.clientX - g.startX,
      e.clientY - g.startY,
    );
    g.moved = Math.max(g.moved, Math.hypot(dx, dy));
    if (g.moved >= 10) window.clearTimeout(g.longTimer);

    if (g.crosshair) {
      setCross(indexAtClient(e.clientX, e.clientY));
      return;
    }
    if (g.axis === "none" && g.moved >= 8) {
      g.axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
    }
    if (g.axis === "x") {
      const deltaCandles = (dx / chartWidthPx(rect)) * effCount;
      setRightMs(
        clampRight(g.startRightMs - deltaCandles * intervalMs, count),
      );
    } else if (g.axis === "y" && (fill || e.pointerType === "mouse")) {
      // Vertical drag rescales the price axis (fullscreen / mouse only;
      // on the inline chart vertical touch scrolls the page instead).
      setYZoom(
        Math.max(0.35, Math.min(6, g.startYZoom * Math.exp(-dy * 0.005))),
      );
    }
  };

  const endPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    const wasPinch = g.pointers.size >= 2;
    g.pointers.delete(e.pointerId);
    window.clearTimeout(g.longTimer);
    if (g.pointers.size === 1) {
      // Pinch -> single finger: re-anchor the pan snapshot to avoid a jump.
      const p = [...g.pointers.values()][0];
      if (p) {
        g.startX = p.x;
        g.startY = p.y;
        g.startRightMs = effRightMs;
        g.axis = "x";
        g.moved = 99;
      }
      g.pinch = null;
      return;
    }
    if (g.pointers.size > 0) return;
    g.pinch = null;
    if (rightMs != null) settlePin(rightMs);
    if (wasPinch || g.crosshair) return;
    const duration = Date.now() - g.startMs;
    if (duration < 280 && g.moved < 8) {
      const now = Date.now();
      const last = lastTapRef.current;
      if (
        last &&
        now - last.t < 330 &&
        Math.hypot(e.clientX - last.x, e.clientY - last.y) < 44
      ) {
        lastTapRef.current = null;
        resetView();
      } else {
        lastTapRef.current = { t: now, x: e.clientX, y: e.clientY };
        if (e.pointerType !== "mouse") {
          setCross(indexAtClient(e.clientX, e.clientY));
        }
      }
    }
  };

  const subPanel = (
    kind: "macd" | "rsi" | "kdj",
    top: number,
  ): React.ReactNode => {
    const seriesList: { data: NumArr; color: string; width: number }[] = [];
    let lo = Infinity;
    let hi = -Infinity;
    let guides: { v: number; label: string }[] = [];
    let histData: NumArr | null = null;
    if (kind === "macd" && indicators.macd) {
      seriesList.push(
        { data: indicators.macd.dif, color: DIF_COLOR, width: 1 },
        { data: indicators.macd.dea, color: DEA_COLOR, width: 1 },
      );
      histData = indicators.macd.hist;
      guides = [{ v: 0, label: "0" }];
    } else if (kind === "rsi" && indicators.rsi) {
      seriesList.push({ data: indicators.rsi, color: RSI_COLOR, width: 1.1 });
      lo = 0;
      hi = 100;
      guides = [
        { v: 30, label: "30" },
        { v: 70, label: "70" },
      ];
    } else if (kind === "kdj" && indicators.kdj) {
      seriesList.push(
        { data: indicators.kdj.k, color: K_COLOR, width: 1 },
        { data: indicators.kdj.d, color: D_COLOR, width: 1 },
        { data: indicators.kdj.j, color: J_COLOR, width: 1 },
      );
      lo = -10;
      hi = 110;
      guides = [
        { v: 20, label: "20" },
        { v: 80, label: "80" },
      ];
    }
    for (const s of seriesList) {
      for (let i = startIdx; i < endIdx; i++) {
        const v = s.data[i];
        if (v != null) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    }
    if (histData) {
      for (let i = startIdx; i < endIdx; i++) {
        const v = histData[i];
        if (v != null) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
      lo = -1;
      hi = 1;
    }
    const padV = (hi - lo) * 0.08;
    lo -= padV;
    hi += padV;
    const py = (v: number) => top + 4 + ((hi - v) / (hi - lo)) * (SUB_H - 10);
    const pts = (data: NumArr) => {
      const arr: string[] = [];
      const from = Math.max(0, startIdx - 1);
      const to = Math.min(len, endIdx + 1);
      for (let i = from; i < to; i++) {
        const v = data[i];
        if (v != null) arr.push(`${xOf(i).toFixed(1)},${py(v).toFixed(1)}`);
      }
      return arr.join(" ");
    };
    return (
      <g key={kind}>
        <line x1={0} x2={W} y1={top} y2={top} stroke="rgba(255,255,255,0.08)" strokeWidth={0.7} />
        <text x={6} y={top + 12} fill={PAL.dim} fontSize={10} className="num">
          {kind === "macd" ? "MACD(12,26,9)" : kind === "rsi" ? "RSI14" : "KDJ(9,3,3)"}
        </text>
        {guides.map((gd) => (
          <g key={gd.label}>
            <line
              x1={0} x2={W} y1={py(gd.v)} y2={py(gd.v)}
              stroke="rgba(255,255,255,0.10)" strokeWidth={0.6} strokeDasharray="3 4"
            />
            <text x={W - 6} y={py(gd.v) - 2} textAnchor="end" fill={PAL.dim} fontSize={9} className="num">
              {gd.label}
            </text>
          </g>
        ))}
        {histData &&
          visible.map((c, vi) => {
            const i = startIdx + vi;
            const v = histData?.[i];
            if (v == null) return null;
            const zeroY = py(0);
            const vy = py(v);
            return (
              <rect
                key={c.t}
                x={xOf(i) - bodyW / 2}
                y={Math.min(zeroY, vy)}
                width={bodyW}
                height={Math.max(0.6, Math.abs(vy - zeroY))}
                fill={v >= 0 ? PAL.up : PAL.down}
                opacity={0.55}
              />
            );
          })}
        {seriesList.map((s, si) => (
          <polyline
            key={si}
            points={pts(s.data)}
            fill="none"
            stroke={s.color}
            strokeWidth={s.width}
            opacity={0.85}
          />
        ))}
      </g>
    );
  };

  const bollBand = (() => {
    if (!indicators.boll) return null;
    const upper: string[] = [];
    const lower: string[] = [];
    const from = Math.max(0, startIdx - 1);
    const to = Math.min(len, endIdx + 1);
    for (let i = from; i < to; i++) {
      const u = indicators.boll.up[i];
      const l = indicators.boll.low[i];
      if (u != null && l != null) {
        upper.push(`${xOf(i).toFixed(1)},${y(u).toFixed(1)}`);
        lower.unshift(`${xOf(i).toFixed(1)},${y(l).toFixed(1)}`);
      }
    }
    if (upper.length < 2) return null;
    return [...upper, ...lower].join(" ");
  })();

  const timeTicks = [0, 1 / 3, 2 / 3, 1].map((f) => {
    const idx = Math.max(
      0,
      Math.min(len - 1, Math.floor(startPos + f * effCount)),
    );
    return { f, c: candles[idx] };
  });

  const crossChange =
    crossCandle && crossCandle.o > 0
      ? ((crossCandle.c - crossCandle.o) / crossCandle.o) * 100
      : 0;

  const chartHeightPx = 252 + subPanels.length * 58 - (settings.vol ? 0 : 34);

  return (
    <div className={fill ? "flex h-full min-h-0 min-w-0 flex-col" : "min-w-0"}>
      <div className="num mb-1 flex min-h-[16px] flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[11px] text-[var(--dim)]">
        {crossCandle ? (
          <span className="flex flex-wrap gap-x-2.5">
            <span className="text-[var(--text)]">
              {fmtCandleTime(crossCandle.t, intervalMs)}
            </span>
            <span>开 {fmtPrice(crossCandle.o, priceDec)}</span>
            <span>高 {fmtPrice(crossCandle.h, priceDec)}</span>
            <span>低 {fmtPrice(crossCandle.l, priceDec)}</span>
            <span>
              收{" "}
              <span style={{ color: crossCandle.c >= crossCandle.o ? PAL.up : PAL.down }}>
                {fmtPrice(crossCandle.c, priceDec)}
              </span>
            </span>
            <span style={{ color: pnlColor(crossChange) }}>
              {fmtPct(crossChange)}
            </span>
            <span>量 {fmtQty(crossCandle.v, 2)}</span>
          </span>
        ) : (
          <>
            {legend.map((l) => (
              <span key={l.label}>
                {l.label}{" "}
                <span style={{ color: l.color }}>{l.value}</span>
              </span>
            ))}
            {settings.costLine &&
              costLines.map((cl, i) => (
                <span key={`lg${i}`} style={{ color: cl.color }}>
                  {`┄ ${cl.label} ${fmtPrice(cl.price, priceDec)}`}
                </span>
              ))}
            {alertLines.map((al, i) => (
              <span key={`al${i}`} style={{ color: al.color }}>
                {`┄ ${al.label} ${fmtPrice(al.price, priceDec)}`}
              </span>
            ))}
          </>
        )}
        <span className="ml-auto hidden text-[10px] min-[480px]:inline">
          {historyLoading
            ? "加载历史中…"
            : rightMs != null
              ? "双击回到最新"
              : "拖动看历史 · 双指缩放 · 长按十字"}
        </span>
      </div>
      <div
        ref={wrapRef}
        className={fill ? "relative min-h-0 flex-1" : "relative"}
        style={{
          touchAction: fill ? "none" : "pan-y",
          cursor: "grab",
          userSelect: "none",
          WebkitUserSelect: "none",
          ...(fill ? {} : { height: chartHeightPx }),
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onPointerLeave={() => {
          if (gestureRef.current.pointers.size === 0) setCross(null);
        }}
        onContextMenu={(e) => e.preventDefault()}
        role="img"
        aria-label="K 线图，可拖动查看历史、双指缩放、长按显示十字光标"
      >
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="block h-full w-full max-w-full"
          preserveAspectRatio="none"
          aria-hidden
        >
          {gridVals.map((v, i) => (
            <line
              key={i}
              x1={0} x2={W} y1={y(v)} y2={y(v)}
              stroke="rgba(255,255,255,0.05)" strokeWidth={0.7}
            />
          ))}
          {bollBand && (
            <polygon points={bollBand} fill={BOLL_COLOR} opacity={0.07} />
          )}
          {visible.map((c, vi) => {
            const i = startIdx + vi;
            const x = xOf(i);
            const up = c.c >= c.o;
            const color = up ? PAL.up : PAL.down;
            const volH =
              settings.vol && maxVol > 0
                ? (c.v / maxVol) * (VOL_H - 6)
                : 0;
            return (
              <g key={c.t}>
                <line
                  x1={x} x2={x} y1={y(c.h)} y2={y(c.l)}
                  stroke={color} strokeWidth={1}
                />
                <rect
                  x={x - bodyW / 2}
                  y={y(Math.max(c.o, c.c))}
                  width={bodyW}
                  height={Math.max(1, Math.abs(y(c.o) - y(c.c)))}
                  fill={color}
                />
                {settings.vol && (
                  <rect
                    x={x - bodyW / 2}
                    y={PRICE_H + VOL_H - volH}
                    width={bodyW}
                    height={Math.max(0.5, volH)}
                    fill={color}
                    opacity={0.38}
                  />
                )}
              </g>
            );
          })}
          {indicators.ma7 && (
            <polyline points={linePoints(indicators.ma7)} fill="none" stroke={MA7_COLOR} strokeWidth={1} opacity={0.65} />
          )}
          {indicators.ma25 && (
            <polyline points={linePoints(indicators.ma25)} fill="none" stroke={MA25_COLOR} strokeWidth={1} opacity={0.55} />
          )}
          {indicators.ema12 && (
            <polyline points={linePoints(indicators.ema12)} fill="none" stroke={EMA12_COLOR} strokeWidth={1} opacity={0.8} />
          )}
          {indicators.ema26 && (
            <polyline points={linePoints(indicators.ema26)} fill="none" stroke={EMA26_COLOR} strokeWidth={1} opacity={0.8} />
          )}
          {indicators.boll && (
            <>
              <polyline points={linePoints(indicators.boll.up)} fill="none" stroke={BOLL_COLOR} strokeWidth={1} opacity={0.75} />
              <polyline points={linePoints(indicators.boll.mid)} fill="none" stroke={BOLL_COLOR} strokeWidth={0.8} opacity={0.45} strokeDasharray="4 3" />
              <polyline points={linePoints(indicators.boll.low)} fill="none" stroke={BOLL_COLOR} strokeWidth={1} opacity={0.75} />
            </>
          )}
          {settings.priceLine && lastCandle && (
            <line
              x1={0} x2={W - priceTagW} y1={y(latestPrice)} y2={y(latestPrice)}
              stroke={latestUp ? PAL.up : PAL.down} strokeWidth={0.8}
              strokeDasharray="4 4" opacity={0.65}
            />
          )}
          {settings.costLine &&
            costLines.map((cl, i) => {
              if (cl.price < min || cl.price > max) return null;
              const yy = y(cl.price);
              return (
                <g key={`cl${i}`}>
                  <line
                    x1={0} x2={W} y1={yy} y2={yy}
                    stroke={cl.color} strokeWidth={1} strokeDasharray="7 4" opacity={0.9}
                  />
                  <text
                    x={W - 6} y={yy - 4} textAnchor="end"
                    fill={cl.color} fontSize={10.5} className="num"
                  >
                    {`${cl.label} ${fmtPrice(cl.price, priceDec)}`}
                  </text>
                </g>
              );
            })}
          {alertLines.map((al, i) => {
            if (al.price < min || al.price > max) return null;
            const yy = y(al.price);
            return (
              <g key={`al${i}`}>
                <line
                  x1={0} x2={W} y1={yy} y2={yy}
                  stroke={al.color} strokeWidth={1} strokeDasharray="2 3" opacity={0.9}
                />
                <text
                  x={6} y={yy - 4}
                  fill={al.color} fontSize={10.5} className="num"
                >
                  {`${al.label} ${fmtPrice(al.price, priceDec)}`}
                </text>
              </g>
            );
          })}
          {(() => {
            const perCandle = new Map<number, number>();
            return markers.flatMap((m, mi) => {
              const idx = candles.findIndex(
                (c) => m.t >= c.t && m.t < c.t + intervalMs,
              );
              if (idx < startIdx || idx >= endIdx) return [];
              const c = candles[idx];
              if (!c) return [];
              const seen = perCandle.get(idx) ?? 0;
              perCandle.set(idx, seen + 1);
              const x = xOf(idx);
              const color =
                m.kind === "close" ? PAL.down : m.kind === "open" ? PAL.up : m.buy ? PAL.up : PAL.down;
              const cy = m.buy
                ? Math.min(y(c.l) + 13 + seen * 15, PRICE_H - 8)
                : Math.max(y(c.h) - 13 - seen * 15, 10);
              return [
                <g
                  key={`mk${mi}`}
                  onClick={() => setPicked(m)}
                  style={{ cursor: "pointer" }}
                  role="button"
                  aria-label={`成交标记：${m.text}`}
                >
                  <title>{m.text}</title>
                  <circle cx={x} cy={cy} r={7.5} fill={color} stroke="#000000" strokeWidth={1.2} />
                  <text
                    x={x} y={cy + 3.2} textAnchor="middle"
                    fill="#ffffff" fontSize={9} fontWeight={700}
                  >
                    {m.label ?? (m.buy ? "B" : "S")}
                  </text>
                </g>,
              ];
            });
          })()}
          {gridVals.map((v, i) => (
            <text
              key={`t${i}`} x={6} y={y(v) - 3}
              fill={PAL.dim} fontSize={10} className="num"
            >
              {fmtPrice(v, priceDec)}
            </text>
          ))}
          {/* latest price tag pinned to the right edge */}
          <g>
            <rect
              x={W - priceTagW}
              y={priceTagY - 9}
              width={priceTagW}
              height={18}
              rx={4}
              fill={latestUp ? PAL.up : PAL.down}
            />
            <text
              x={W - priceTagW / 2}
              y={priceTagY + 3.5}
              textAnchor="middle"
              fill={latestUp ? PAL.onUp : "#ffffff"}
              fontSize={10.5}
              fontWeight={700}
              className="num"
            >
              {priceTag}
            </text>
          </g>
          {subPanels.map((kind, i) =>
            subPanel(kind, PRICE_H + VOL_H + i * SUB_H),
          )}
          {crossCandle && cross != null && (
            <g>
              <line
                x1={xOf(cross)} x2={xOf(cross)} y1={0} y2={H - TIME_H}
                stroke="rgba(255,255,255,0.45)" strokeWidth={0.8} strokeDasharray="4 3"
              />
              <line
                x1={0} x2={W} y1={y(crossCandle.c)} y2={y(crossCandle.c)}
                stroke="rgba(255,255,255,0.30)" strokeWidth={0.8} strokeDasharray="4 3"
              />
              <circle
                cx={xOf(cross)} cy={y(crossCandle.c)} r={3}
                fill="#ffffff" stroke="#000000" strokeWidth={1}
              />
            </g>
          )}
          {timeTicks.map(({ f, c }) =>
            c ? (
              <text
                key={f}
                x={Math.max(34, Math.min(W - 34, f * W))}
                y={H - 5}
                textAnchor="middle"
                fill={PAL.dim}
                fontSize={10}
                className="num"
              >
                {fmtCandleTime(c.t, intervalMs)}
              </text>
            ) : null,
          )}
        </svg>
        {rightMs != null && (
          <button
            type="button"
            onClick={resetView}
            className="num absolute bottom-6 right-2 rounded-full px-3 py-1 text-[11px] font-semibold shadow-lg transition-all active:scale-[0.98]"
            style={{ background: PAL.accent, color: PAL.onAccent }}
          >
            回到最新
          </button>
        )}
      </div>
      {picked && (
        <p className="num mt-1 text-[11px]" style={{ color: picked.kind === "close" ? PAL.down : picked.buy ? PAL.up : PAL.down }}>
          {picked.text}
          <span className="ml-2 text-[var(--dim)]">（点其他标记可切换）</span>
        </p>
      )}
    </div>
  );
}


type CurvePoint = { t: number; v: number; k?: string };
type RenderPoint = CurvePoint & { idx: number };

/**
 * Lifetime equity curve: every recorded point from account opening to the
 * live total, in order — no period buckets, no filtering. The raw history
 * is never trimmed; when it grows large only the drawing is downsampled
 * (min/max per bucket, so each stretch's extremes survive, plus trade
 * points when they fit the budget). Statistics and tap readouts always
 * come from the raw points, not the downsampled drawing.
 */
const MAX_RENDER_POINTS = 900;

function lifetimePoints(
  curve: CurvePoint[],
  liveMs: number,
  liveV: number,
): CurvePoint[] {
  const sorted = [...curve]
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v))
    .sort((a, b) => a.t - b.t);
  const dedup: CurvePoint[] = [];
  for (const p of sorted) {
    const last = dedup[dedup.length - 1];
    if (last && last.t === p.t) dedup[dedup.length - 1] = p;
    else dedup.push(p);
  }
  const last = dedup[dedup.length - 1];
  if (!last) return [{ t: liveMs, v: liveV, k: "live" }];
  if (liveMs > last.t) return [...dedup, { t: liveMs, v: liveV, k: "live" }];
  if (liveMs === last.t) {
    return [...dedup.slice(0, -1), { t: liveMs, v: liveV, k: last.k ?? "live" }];
  }
  return dedup;
}

function downsampleForRender(points: CurvePoint[]): RenderPoint[] {
  if (points.length <= MAX_RENDER_POINTS) {
    return points.map((p, idx) => ({ ...p, idx }));
  }
  const keep = new Set<number>([0, points.length - 1]);
  const tradeIdx = points.flatMap((p, i) => (p.k === "trade" ? [i] : []));
  if (tradeIdx.length <= 300) tradeIdx.forEach((i) => keep.add(i));
  const bucketCount = Math.max(1, Math.floor(MAX_RENDER_POINTS / 2));
  const bucketSize = Math.ceil(points.length / bucketCount);
  for (let s = 0; s < points.length; s += bucketSize) {
    let minI = s;
    let maxI = s;
    const end = Math.min(points.length, s + bucketSize);
    for (let i = s; i < end; i++) {
      const v = points[i]?.v ?? 0;
      if (v < (points[minI]?.v ?? Infinity)) minI = i;
      if (v > (points[maxI]?.v ?? -Infinity)) maxI = i;
    }
    keep.add(minI);
    keep.add(maxI);
  }
  return [...keep]
    .sort((a, b) => a - b)
    .flatMap((idx) => {
      const p = points[idx];
      return p ? [{ ...p, idx }] : [];
    });
}

function fmtEqFull(t: number): string {
  return `${new Date(t).getFullYear()}-${fmtDateTime(t)}`;
}

function fmtEqTick(t: number, spanMs: number): string {
  if (spanMs <= 36 * 3600_000) return fmtTime(t).slice(0, 5);
  if (spanMs > 180 * 86_400_000) {
    const d = new Date(t);
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${mm}-${dd}`;
  }
  return fmtDateTime(t).slice(0, 11);
}

function EquityChart({
  curve,
  liveEquity,
  liveMs,
  archived = false,
}: {
  curve: CurvePoint[];
  liveEquity: number;
  liveMs: number;
  /** Archived round from history: the end point is final, not live. */
  archived?: boolean;
}) {
  // Full-lifetime curve. Opens fitted to the box so the whole life from
  // account opening to the latest point is visible at once; the 细看 mode
  // widens it to a fixed px-per-point and scrolls horizontally for
  // detail (看开户 / 回到最新 jump between the ends there). The vertical
  // axis fits the lifetime high/low. Tapping shows that moment's time,
  // equity, and change versus the previous record and versus opening.
  const H = 164;
  const TOP = 24;
  const BOT = 20; // room for time labels under the plot
  const PAD_X = 10;
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickEndRef = useRef(true);
  const pendingScrollRef = useRef<"start" | "end" | null>(null);
  const [boxW, setBoxW] = useState(0);
  const [atEnd, setAtEnd] = useState(true);
  const [pickedI, setPickedI] = useState<number | null>(null);
  const [mode, setMode] = useState<"fit" | "detail">("fit");

  const raw = useMemo(
    () => lifetimePoints(curve, liveMs, liveEquity),
    [curve, liveMs, liveEquity],
  );
  const points = useMemo(() => downsampleForRender(raw), [raw]);
  const n = points.length;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth));
    ro.observe(el);
    setBoxW(el.clientWidth);
    return () => ro.disconnect();
  }, [n < 2]);

  // Fit mode: the whole lifetime squeezed into the visible box.
  // Detail mode: ~7px per drawn point, horizontally scrollable.
  const detailW = Math.max(boxW, PAD_X * 2 + Math.max(0, n - 1) * 7);
  const canDetail = boxW > 0 && detailW > boxW + 8;
  const W = mode === "detail" && canDetail ? detailW : Math.max(boxW, 300);
  const scrollable = mode === "detail" && canDetail;

  // Apply a queued jump after a mode switch re-lays the chart out, and
  // follow new points in detail mode while parked at the end.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (pendingScrollRef.current === "start") {
      el.scrollLeft = 0;
      pendingScrollRef.current = null;
    } else if (pendingScrollRef.current === "end") {
      el.scrollLeft = el.scrollWidth;
      pendingScrollRef.current = null;
    } else if (scrollable && stickEndRef.current) {
      el.scrollLeft = el.scrollWidth;
    }
  }, [W, n, scrollable]);

  // Lifetime statistics from the raw points (live point included).
  const firstRaw = raw[0];
  const lastRaw = raw[raw.length - 1];
  let hiRawI = 0;
  let loRawI = 0;
  raw.forEach((p, i) => {
    if (p.v > (raw[hiRawI]?.v ?? -Infinity)) hiRawI = i;
    if (p.v < (raw[loRawI]?.v ?? Infinity)) loRawI = i;
  });
  const hiRaw = raw[hiRawI];
  const loRaw = raw[loRawI];

  // No 累计收益 here: the card above already shows 总盈亏 (the same number).
  const header = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="text-xs text-[var(--dim)]">
        <span className="font-medium text-[var(--text)]">
          {archived ? "本轮资产曲线" : "全生命周期资产曲线"}
        </span>
        {firstRaw && (
          <>
            {" · 自 "}
            {fmtEqFull(firstRaw.t).slice(0, 10)}
            {archived ? " 开始" : " 开户"}
            {" · "}
            {raw.length} 个记录点
          </>
        )}
      </span>
      {canDetail && (
        <span
          className="ml-auto flex rounded-full bg-[var(--surface2)] p-0.5"
          role="group"
          aria-label="曲线显示方式"
        >
          {(
            [
              { key: "fit", label: "全貌" },
              { key: "detail", label: "细看" },
            ] as const
          ).map((o) => (
            <button
              key={o.key}
              type="button"
              aria-pressed={mode === o.key}
              onClick={() => {
                if (o.key === "detail" && mode !== "detail") {
                  pendingScrollRef.current = "end";
                  stickEndRef.current = true;
                  setAtEnd(true);
                }
                setMode(o.key);
              }}
              className={`min-h-[26px] rounded-full border px-3 text-[12px] transition-all active:scale-[0.98] ${mode === o.key ? "font-semibold" : "font-medium"}`}
              style={
                mode === o.key
                  ? {
                      background: "var(--sel-bg)",
                      borderColor: "var(--sel-border)",
                      color: "var(--sel-text)",
                    }
                  : { borderColor: "transparent", color: "var(--dim)" }
              }
            >
              {o.label}
            </button>
          ))}
        </span>
      )}
    </div>
  );

  if (n < 2 || !firstRaw || !lastRaw || !hiRaw || !loRaw) {
    return (
      <div>
        {header}
        <div className="flex h-[96px] items-center text-xs text-[var(--dim)]">
          资产曲线积累中（成交、净值变动超过 0.1% 或每小时记录一次总资产）
        </div>
      </div>
    );
  }

  const hiV = hiRaw.v;
  const loV = loRaw.v;
  // Where the lifetime extremes land in the drawn (downsampled) points;
  // min/max bucketing guarantees both survive.
  const maxI = Math.max(0, points.findIndex((p) => p.idx === hiRawI));
  const minI = Math.max(0, points.findIndex((p) => p.idx === loRawI));
  // Vertical axis fits the lifetime high/low (with headroom); a perfectly
  // flat history keeps a sane scale.
  let min = loV;
  let max = hiV;
  const pad = max > min ? Math.max((max - min) * 0.15, 10) : 100;
  min -= pad;
  max += pad;
  const x = (i: number) => PAD_X + (i / (n - 1)) * (W - PAD_X * 2);
  const y = (v: number) => TOP + (1 - (v - min) / (max - min)) * (H - TOP - BOT);
  // Catmull-Rom → cubic Bézier smoothing; control-point heights are
  // clamped between the segment's endpoints so smoothing never overshoots
  // the real high/low.
  const pts = points.map((p, i) => ({ x: x(i), y: y(p.v) }));
  let d = `M ${pts[0]?.x ?? 0},${(pts[0]?.y ?? 0).toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)] ?? p2;
    if (!p0 || !p1 || !p2 || !p3) continue;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const loY = Math.min(p1.y, p2.y);
    const hiY = Math.max(p1.y, p2.y);
    const c1y = Math.min(hiY, Math.max(loY, p1.y + (p2.y - p0.y) / 6));
    const c2y = Math.min(hiY, Math.max(loY, p2.y - (p3.y - p1.y) / 6));
    d += ` C ${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
  }
  const plotBot = H - BOT + 6;
  const area = `${d} L ${x(n - 1)},${plotBot} L ${x(0)},${plotBot} Z`;
  // Dual-tone fill split at the 100,000 initial-capital baseline: the
  // fill hugs the baseline — fluorescent green where the curve runs
  // above it, rose where it dips below — instead of one green wash to
  // the plot floor. When 100k falls outside the axis range the whole
  // area takes the single tone of the side the curve lives on.
  const baseInRange = 100000 >= min && 100000 <= max;
  const yBase = baseInRange ? y(100000) : plotBot;
  const areaToBase = `${d} L ${x(n - 1)},${yBase.toFixed(1)} L ${x(0)},${yBase.toFixed(1)} Z`;
  const lastP = pts[n - 1];
  const lastV = lastRaw.v;
  const hiP = pts[maxI];
  const loP = pts[minI];
  // In-plot labels for the lifetime high, low, and latest point. All
  // three stay visible: each tries a ring of candidate spots (preferred
  // side first, then flipped / shifted sideways) and takes the first
  // that collides with none already placed, instead of being dropped.
  // Placement order: latest, high, low.
  type LabelPos = { x: number; y: number };
  const labelBox = (p: LabelPos) => ({
    l: p.x - 42,
    r: p.x + 42,
    t: p.y - 14,
    b: p.y + 5,
  });
  const labelsCollide = (a: LabelPos, b: LabelPos) => {
    const ba = labelBox(a);
    const bb = labelBox(b);
    return ba.l < bb.r + 4 && bb.l < ba.r + 4 && ba.t < bb.b + 2 && bb.t < ba.b + 2;
  };
  const placedLabels: LabelPos[] = [];
  const placeLabel = (
    p: { x: number; y: number } | undefined,
    preferAbove: boolean,
    bias: { dx: number; dy: number } = { dx: 0, dy: 0 },
  ): LabelPos | null => {
    if (!p) return null;
    const above = Math.max(15, p.y - 11 + bias.dy);
    const below = Math.min(plotBot - 2, p.y + 16 + bias.dy);
    const sides = preferAbove ? [above, below] : [below, above];
    const candidates: LabelPos[] = [];
    for (const y of sides) {
      for (const dx of [0, -46, 46, -88, 88]) {
        candidates.push({
          x: Math.min(Math.max(p.x + dx + bias.dx, 40), W - 40),
          y,
        });
      }
    }
    const spot =
      candidates.find((c) => !placedLabels.some((q) => labelsCollide(c, q))) ??
      candidates[0];
    if (!spot) return null;
    placedLabels.push(spot);
    return spot;
  };
  const lastLabel = placeLabel(lastP, true);
  // Nudge the lifetime-high label left and slightly down so it clears
  // the peak point and the line running into it (no pressing, no graze).
  const hiLabel =
    maxI !== n - 1 ? placeLabel(hiP, true, { dx: -18, dy: 5 }) : null;
  const loLabel =
    loP && loP !== hiP && minI !== n - 1 ? placeLabel(loP, false) : null;
  const picked = pickedI != null ? points[pickedI] : null;
  const pickedP = pickedI != null ? pts[pickedI] : null;
  const pickedPrev = picked ? raw[picked.idx - 1] : undefined;
  const pickedStep = picked && pickedPrev ? picked.v - pickedPrev.v : null;
  const pickedStepPct =
    pickedStep != null && pickedPrev && pickedPrev.v !== 0
      ? (pickedStep / Math.abs(pickedPrev.v)) * 100
      : null;
  const pickedCum = picked ? picked.v - firstRaw.v : 0;
  const pickedCumPct =
    firstRaw.v !== 0 ? (pickedCum / Math.abs(firstRaw.v)) * 100 : 0;
  const spanMs = lastRaw.t - firstRaw.t;
  // Time labels evenly spaced across the width with evenly split times
  // (opening → latest), so the axis never jumps a segment: recording
  // points cluster around trades, and picking labels by point index
  // produced 12-06 / 12-08 / 12-16 style jumps. One label per ~150px.
  const tickIntervals = Math.max(2, Math.round((W - PAD_X * 2) / 150));
  const ticks = Array.from({ length: tickIntervals + 1 }, (_, k) => {
    const f = k / tickIntervals;
    return { xPos: PAD_X + f * (W - PAD_X * 2), t: firstRaw.t + f * spanMs };
  });

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 24;
    stickEndRef.current = end;
    setAtEnd(end);
  };
  const jumpToEnd = () => {
    stickEndRef.current = true;
    setAtEnd(true);
    setPickedI(null);
    if (!scrollable) {
      pendingScrollRef.current = "end";
      setMode("detail");
      return;
    }
    scrollRef.current?.scrollTo({
      left: scrollRef.current.scrollWidth,
      behavior: "smooth",
    });
  };
  const jumpToStart = () => {
    stickEndRef.current = false;
    setAtEnd(false);
    setPickedI(0);
    if (!scrollable) {
      pendingScrollRef.current = "start";
      setMode("detail");
      return;
    }
    scrollRef.current?.scrollTo({ left: 0, behavior: "smooth" });
  };
  const inspect = (clientX: number, rect: DOMRect) => {
    const px = clientX - rect.left;
    const i = Math.round(((px - PAD_X) / Math.max(1, W - PAD_X * 2)) * (n - 1));
    setPickedI(Math.min(n - 1, Math.max(0, i)));
  };

  return (
    <div>
      {header}
      {/* compact readout: lifetime high / low / latest in three columns */}
      <div className="num mt-2.5 grid grid-cols-3 gap-x-3">
        {[
          { label: "历史最高", value: hiV, t: hiRaw.t, color: PAL.up },
          { label: "历史最低", value: loV, t: loRaw.t, color: PAL.down },
          {
            label: archived ? "最终" : "最新",
            value: lastV,
            t: lastRaw.t,
            color: "var(--text)",
          },
        ].map((s) => (
          <div key={s.label} className="min-w-0">
            <div className="text-[10px] text-[var(--dim)]">{s.label}</div>
            <div
              className="money-wrap text-[13px] font-semibold leading-tight"
              style={{ color: s.color }}
            >
              {fmtMoney(s.value)}
            </div>
            <div className="truncate text-[10px] leading-tight text-[var(--dim)]">
              {fmtDateTime(s.t)}
            </div>
          </div>
        ))}
      </div>
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="mt-1 overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch]"
        aria-label="总资产曲线，可左右滑动查看全部历史"
      >
        <svg
          viewBox={`0 0 ${W} ${H}`}
          width={W}
          height={H}
          className="block"
          role="img"
          aria-label={`${archived ? "本轮" : "全生命周期"}资产曲线，自 ${fmtEqFull(firstRaw.t)} 起共 ${raw.length} 个记录点，可左右滑动，点按查看某时刻资产与变化`}
          onClick={(e) => inspect(e.clientX, e.currentTarget.getBoundingClientRect())}
        >
          <defs>
            {/* Old-style fill, one notch lighter: a soft fluorescent wash
                under the whole curve down to the plot floor, brightest at
                the line and fading downward, so the plot reads full but
                airy — the line itself carries the brightness. */}
            <linearGradient
              id={`eqWashUp-${uid}`}
              gradientUnits="userSpaceOnUse"
              x1="0" y1={TOP} x2="0" y2={plotBot}
            >
              <stop offset="0%" stopColor={PAL.up} stopOpacity={0.26} />
              <stop offset="45%" stopColor={PAL.up} stopOpacity={0.12} />
              <stop offset="100%" stopColor={PAL.up} stopOpacity={0.015} />
            </linearGradient>
            {/* Rose wash for the pocket where the curve dips below the
                100k baseline (and for a curve living entirely below it). */}
            <linearGradient
              id={`eqWashDown-${uid}`}
              gradientUnits="userSpaceOnUse"
              x1="0" y1={baseInRange ? yBase : TOP} x2="0" y2={plotBot}
            >
              <stop offset="0%" stopColor={PAL.down} stopOpacity={0.32} />
              <stop offset="100%" stopColor={PAL.down} stopOpacity={0.08} />
            </linearGradient>
            {/* Dot-matrix fill over the wash: sparse and faint just under
                the line, thinning out downward via a luminance mask. */}
            <pattern
              id={`eqDotsUp-${uid}`}
              width={11} height={11} patternUnits="userSpaceOnUse"
            >
              <circle cx={5.5} cy={5.5} r={1.15} fill={PAL.up} />
            </pattern>
            <pattern
              id={`eqDotsDown-${uid}`}
              width={11} height={11} patternUnits="userSpaceOnUse"
            >
              <circle cx={5.5} cy={5.5} r={1.15} fill={PAL.down} />
            </pattern>
            <linearGradient
              id={`eqDotFade-${uid}`}
              gradientUnits="userSpaceOnUse"
              x1="0" y1={TOP} x2="0" y2={plotBot}
            >
              <stop offset="0%" stopColor="#ffffff" stopOpacity={0.55} />
              <stop offset="55%" stopColor="#ffffff" stopOpacity={0.24} />
              <stop offset="100%" stopColor="#ffffff" stopOpacity={0.03} />
            </linearGradient>
            <linearGradient
              id={`eqDotFadeDown-${uid}`}
              gradientUnits="userSpaceOnUse"
              x1="0" y1={baseInRange ? yBase : TOP} x2="0" y2={plotBot}
            >
              <stop offset="0%" stopColor="#ffffff" stopOpacity={0.55} />
              <stop offset="100%" stopColor="#ffffff" stopOpacity={0.18} />
            </linearGradient>
            <mask id={`eqDotMask-${uid}`} maskUnits="userSpaceOnUse" x={0} y={0} width={W} height={H}>
              <rect x={0} y={0} width={W} height={H} fill={`url(#eqDotFade-${uid})`} />
            </mask>
            <mask id={`eqDotMaskDown-${uid}`} maskUnits="userSpaceOnUse" x={0} y={0} width={W} height={H}>
              <rect x={0} y={0} width={W} height={H} fill={`url(#eqDotFadeDown-${uid})`} />
            </mask>
            <clipPath id={`eqClipDown-${uid}`}>
              <rect x={0} y={yBase} width={W} height={Math.max(0, H - yBase)} />
            </clipPath>
          </defs>
          {/* full-height old-style fill: wash + dot matrix to the floor */}
          <path
            d={area}
            fill={`url(#${!baseInRange && max < 100000 ? `eqWashDown-${uid}` : `eqWashUp-${uid}`})`}
          />
          <path
            d={area}
            fill={`url(#${!baseInRange && max < 100000 ? `eqDotsDown-${uid}` : `eqDotsUp-${uid}`})`}
            mask={`url(#${!baseInRange && max < 100000 ? `eqDotMaskDown-${uid}` : `eqDotMask-${uid}`})`}
          />
          {/* rose pocket: only the part of the dip below the 100k
              baseline, painted over the green fill */}
          {baseInRange && (
            <>
              {/* opaque card-color underlay so rose doesn't muddy over green */}
              <path
                d={areaToBase}
                fill={PAL.surface}
                clipPath={`url(#eqClipDown-${uid})`}
              />
              <path
                d={areaToBase}
                fill={`url(#eqWashDown-${uid})`}
                clipPath={`url(#eqClipDown-${uid})`}
              />
              <path
                d={areaToBase}
                fill={`url(#eqDotsDown-${uid})`}
                clipPath={`url(#eqClipDown-${uid})`}
                mask={`url(#eqDotMaskDown-${uid})`}
              />
            </>
          )}
          {/* 100,000 initial-capital baseline (only when in range) */}
          {baseInRange && (
            <>
              <line
                x1={PAD_X} y1={y(100000)} x2={W - PAD_X} y2={y(100000)}
                stroke="#9a9aa2" strokeOpacity={0.38}
                strokeWidth={1} strokeDasharray="4 4"
              />
              <text
                x={PAD_X + 2} y={y(100000) + 12}
                fill={PAL.dim} fontSize={9} className="num"
                stroke={PAL.surface} strokeWidth={3} paintOrder="stroke"
              >
                100k
              </text>
            </>
          )}
          {/* thick neon line with a tight fluorescent glow (old style):
              a narrow, faint blurred halo under the solid core — the core
              keeps full brightness, only the halo is pulled back */}
          <path
            d={d}
            fill="none"
            stroke={PAL.up}
            strokeWidth={9}
            strokeOpacity={0.10}
            strokeLinejoin="round"
            strokeLinecap="round"
            style={{ filter: "blur(5px)" }}
          />
          <path
            d={d}
            fill="none"
            stroke={PAL.up}
            strokeWidth={4.5}
            strokeOpacity={0.18}
            strokeLinejoin="round"
            strokeLinecap="round"
            style={{ filter: "blur(2.5px)" }}
          />
          <path
            d={d}
            fill="none"
            stroke={PAL.up}
            strokeWidth={3}
            strokeLinejoin="round"
            strokeLinecap="round"
            style={{ filter: `drop-shadow(0 0 4px ${PAL.upGlow})` }}
          />
          {pts[0] && (
            <circle cx={pts[0].x} cy={pts[0].y} r={3} fill="#ffffff" stroke="#000000" strokeWidth={1.2} />
          )}
          {hiP && maxI !== n - 1 && (
            <>
              <circle cx={hiP.x} cy={hiP.y} r={3} fill={PAL.up} stroke="#000000" strokeWidth={1.2} />
              {hiLabel && (
                <>
                  <rect
                    x={hiLabel.x - (fmtMoney(hiV).length * 6.6 + 16) / 2}
                    y={hiLabel.y - 12.5}
                    width={fmtMoney(hiV).length * 6.6 + 16}
                    height={17} rx={8.5}
                    fill="rgba(18,20,22,0.85)"
                    stroke="rgba(255,255,255,0.16)" strokeWidth={1}
                  />
                  <text
                    x={hiLabel.x} y={hiLabel.y} textAnchor="middle"
                    fill={PAL.up} fontSize={11} fontWeight={600} className="num"
                  >
                    {fmtMoney(hiV)}
                  </text>
                </>
              )}
            </>
          )}
          {loP && loP !== hiP && minI !== n - 1 && (
            <>
              <circle cx={loP.x} cy={loP.y} r={3} fill={PAL.down} stroke="#000000" strokeWidth={1.2} />
              {loLabel && (
                <>
                  <rect
                    x={loLabel.x - (fmtMoney(loV).length * 6.6 + 16) / 2}
                    y={loLabel.y - 12.5}
                    width={fmtMoney(loV).length * 6.6 + 16}
                    height={17} rx={8.5}
                    fill="rgba(18,20,22,0.85)"
                    stroke="rgba(255,255,255,0.16)" strokeWidth={1}
                  />
                  <text
                    x={loLabel.x} y={loLabel.y} textAnchor="middle"
                    fill={PAL.down} fontSize={11} fontWeight={600} className="num"
                  >
                    {fmtMoney(loV)}
                  </text>
                </>
              )}
            </>
          )}
          {pickedP && picked && (
            <>
              <line
                x1={pickedP.x} y1={TOP - 6} x2={pickedP.x} y2={plotBot}
                stroke="#ffffff" strokeOpacity={0.45} strokeWidth={1} strokeDasharray="3 3"
              />
              <circle cx={pickedP.x} cy={pickedP.y} r={4} fill="#ffffff" stroke="#000000" strokeWidth={1.2} />
            </>
          )}
          {lastP && lastLabel && (
            <>
              <circle cx={lastP.x} cy={lastP.y} r={7} fill={PAL.up} opacity={0.22}>
                <animate attributeName="r" values="5;10;5" dur="2s" repeatCount="indefinite" />
                <animate attributeName="opacity" values="0.30;0.06;0.30" dur="2s" repeatCount="indefinite" />
              </circle>
              <circle cx={lastP.x} cy={lastP.y} r={3.5} fill={PAL.up} stroke="#000000" strokeWidth={1.2} />
              <rect
                x={lastLabel.x - (fmtMoney(lastV).length * 6.6 + 16) / 2}
                y={lastLabel.y - 12.5}
                width={fmtMoney(lastV).length * 6.6 + 16}
                height={17} rx={8.5}
                fill="rgba(18,20,22,0.85)"
                stroke="rgba(255,255,255,0.16)" strokeWidth={1}
              />
              <text
                x={lastLabel.x} y={lastLabel.y} textAnchor="middle"
                fill="#ffffff" fontSize={11} fontWeight={600} className="num"
              >
                {fmtMoney(lastV)}
              </text>
            </>
          )}
          {ticks.map((tk) => (
            <text
              key={tk.t}
              x={Math.min(Math.max(tk.xPos, 46), W - 46)} y={H - 4} textAnchor="middle"
              fill={PAL.dim} fontSize={10} className="num"
            >
              {fmtEqTick(tk.t, spanMs)}
            </text>
          ))}
        </svg>
      </div>
      <div className="mt-0.5 flex items-center gap-2">
      <p className="num min-w-0 flex-1 text-[11px] leading-relaxed text-[var(--dim)]" aria-live="polite">
        {picked ? (
          <>
            {fmtEqFull(picked.t)} · 总资产{" "}
            <span className="font-semibold text-[var(--text)]">{fmtMoney(picked.v)}</span>{" "}
            USDT
            {pickedStep != null && pickedStepPct != null ? (
              <>
                {" · 较前一记录 "}
                <span style={{ color: pnlColor(pickedStep) }}>
                  {fmtSigned(pickedStep)} ({fmtPct(pickedStepPct)})
                </span>
              </>
            ) : (
              <> · {archived ? "本轮起点" : "开户点"}</>
            )}
            {" · 较"}
            {archived ? "起点" : "开户"}{" "}
            <span style={{ color: pnlColor(pickedCum) }}>
              {fmtSigned(pickedCum)} ({fmtPct(pickedCumPct)})
            </span>
            <span>（点其他位置可切换）</span>
          </>
        ) : scrollable ? (
          "左右滑动看全部历史 · 点按曲线看某时刻资产与变化"
        ) : canDetail ? (
          `${archived ? "本轮" : "开户至今"}全貌 · 点按曲线看某时刻`
        ) : (
          "点按曲线看某时刻资产与变化"
        )}
      </p>
      {canDetail &&
        (!scrollable || atEnd ? (
          <button
            type="button"
            onClick={jumpToStart}
            className="min-h-[28px] shrink-0 rounded-full border border-[var(--border)] px-3 text-[12px] font-medium text-[var(--dim)] transition-all active:scale-[0.98]"
          >
            {archived ? "看开始" : "看开户"}
          </button>
        ) : (
          <button
            type="button"
            onClick={jumpToEnd}
            className="min-h-[28px] shrink-0 rounded-full bg-[var(--accent)] px-3 text-[12px] font-semibold text-[var(--on-accent)] transition-all active:scale-[0.98]"
          >
            {archived ? "回到最终" : "回到最新"}
          </button>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ toast

function Toast({ toast }: { toast: { kind: "ok" | "err"; text: string } | null }) {
  if (!toast) return null;
  return (
    <div
      className="toast-in fixed inset-x-0 bottom-28 z-[80] mx-auto w-fit max-w-[92vw] rounded-full border px-5 py-2.5 text-sm shadow-2xl"
      style={{
        background: toast.kind === "ok" ? "rgba(22,101,52,0.92)" : "rgba(127,29,29,0.92)",
        borderColor: toast.kind === "ok" ? "#39ff88" : PAL.down,
        color: "#ffffff",
        boxShadow: toast.kind === "ok" ? "0 0 18px rgba(57,255,136,0.35)" : undefined,
      }}
      role="status"
    >
      {toast.kind === "ok" ? "✓ " : "✕ "}{toast.text}
    </div>
  );
}

function useToast(): [
  { kind: "ok" | "err"; text: string } | null,
  (kind: "ok" | "err", text: string) => void,
] {
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const show = (kind: "ok" | "err", text: string) => {
    setToast({ kind, text });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), 4200);
  };
  return [toast, show];
}

// ------------------------------------------------------------------ icons

function ExpandIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M8 3H5a2 2 0 0 0-2 2v3" />
      <path d="M16 3h3a2 2 0 0 1 2 2v3" />
      <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
      <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

function RotateIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
      <path d="M21 3v5h-5" />
    </svg>
  );
}

function BellIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

function SlidersIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <line x1="4" x2="4" y1="21" y2="14" />
      <line x1="4" x2="4" y1="10" y2="3" />
      <line x1="12" x2="12" y1="21" y2="12" />
      <line x1="12" x2="12" y1="8" y2="3" />
      <line x1="20" x2="20" y1="21" y2="16" />
      <line x1="20" x2="20" y1="12" y2="3" />
      <line x1="2" x2="6" y1="14" y2="14" />
      <line x1="10" x2="14" y1="8" y2="8" />
      <line x1="18" x2="22" y1="16" y2="16" />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
      <path d="M21 3v5h-5" />
    </svg>
  );
}

function ThemeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

function EmptyPositionIcon() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 12V7H5a2 2 0 0 1 0-4h14v4" />
      <path d="M3 5v14a2 2 0 0 0 2 2h16v-5" />
      <path d="M18 12a2 2 0 0 0 0 4h4v-4Z" />
    </svg>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden
      style={{ transform: open ? "rotate(180deg)" : undefined, transition: "transform 0.15s" }}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

// ------------------------------------------------------------- order panel

function Seg<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: { key: T; label: string; color?: string }[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
}) {
  return (
    <div
      className="flex rounded-full bg-[var(--track)] p-1"
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((o) => {
        const active = o.key === value;
        return (
          <button
            key={o.key}
            type="button"
            onClick={() => onChange(o.key)}
            aria-pressed={active}
            className={`min-h-[34px] flex-1 rounded-full border px-2 text-sm transition-all active:scale-[0.98] ${active ? "font-semibold" : "font-medium"}`}
            style={{
              background: active ? "var(--surface2)" : "transparent",
              borderColor: active ? "var(--border-strong)" : "transparent",
              color: active ? (o.color ?? PAL.accent) : "var(--dim)",
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Binance-style buy/sell big color blocks. */
function SideSwitch<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: { key: T; label: string; color: string }[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
}) {
  return (
    <div className="flex gap-2" role="group" aria-label={ariaLabel}>
      {options.map((o) => {
        const active = o.key === value;
        return (
          <button
            key={o.key}
            type="button"
            onClick={() => onChange(o.key)}
            aria-pressed={active}
            className={`min-h-[44px] flex-1 rounded-full border text-[15px] transition-all active:scale-[0.98] ${active ? "font-bold" : "font-semibold"}`}
            style={{
              background: active ? o.color : "var(--surface2)",
              borderColor: active ? "transparent" : "var(--border)",
              color: active ? (o.color === PAL.up ? PAL.onUp : "#ffffff") : "var(--dim)",
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

const inputCls =
  "num w-full rounded-full border border-[var(--border)] bg-[var(--track)] px-4 py-2.5 text-right text-[15px] font-medium text-[var(--text)] outline-none transition-all placeholder:text-[var(--faint)] focus:border-[var(--accent)] focus:shadow-[0_0_0_3px_var(--accent-soft)]";

export type TradeIntent = {
  mode: "spot" | "futures";
  spotSide?: "buy" | "sell";
  futSide?: "long" | "short";
  nonce: number;
};
export type PriceFill = { price: number; nonce: number };

/** Scroll-vs-tap guard: a click that started as a scroll/drag (finger
 *  moved or page scrolled between down/up) is ignored, so scrolling
 *  past the order area never fires an order. Keyboard clicks pass. */
function useTapGuard() {
  const ref = useRef<{ x: number; y: number; scrollY: number } | null>(null);
  return {
    onPointerDown: (e: React.PointerEvent) => {
      ref.current = { x: e.clientX, y: e.clientY, scrollY: window.scrollY };
    },
    guard:
      (fn: () => void) =>
      (e: React.MouseEvent) => {
        const r = ref.current;
        ref.current = null;
        if (
          r &&
          (Math.hypot(e.clientX - r.x, e.clientY - r.y) > 12 ||
            Math.abs(window.scrollY - r.scrollY) > 6)
        ) {
          return;
        }
        fn();
      },
  };
}

/** Quantity/amount slider 0-100% with quick marks (UI 1.4). */
function AmountSlider({
  label, pct, onPct,
}: {
  label: string; pct: number; onPct: (f: number) => void;
}) {
  const v = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
  return (
    <div>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={Math.round(v)}
        aria-label={`${label}，当前 ${Math.round(v)}%`}
        className="qty-slider"
        onChange={(e) => onPct(Number(e.target.value) / 100)}
      />
      <div className="flex justify-between" role="group" aria-label={`${label}快捷比例`}>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <button
            key={f}
            type="button"
            aria-label={`使用 ${f * 100}%`}
            onClick={() => onPct(f)}
            className="num min-h-[26px] rounded-full px-2 text-[11px] font-medium transition-all active:scale-[0.98]"
            style={{
              color: Math.abs(v - f * 100) < 1 ? PAL.accent : "var(--dim)",
              background: Math.abs(v - f * 100) < 1 ? PAL.accentSoft : "transparent",
            }}
          >
            {f * 100}%
          </button>
        ))}
        <span className="num self-center text-[11px] font-semibold" style={{ color: PAL.accent }}>
          {Math.round(v)}%
        </span>
      </div>
    </div>
  );
}

function OrderPanel({
  state,
  symbol,
  ticker,
  showToast,
  intent,
  priceFill,
}: {
  state: State;
  symbol: string;
  ticker: Ticker | undefined;
  showToast: (kind: "ok" | "err", text: string) => void;
  intent?: TradeIntent | null;
  priceFill?: PriceFill | null;
}) {
  const queryClient = useQueryClient();
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["state"] });
    queryClient.invalidateQueries({ queryKey: ["reviews"] });
  };
  const [mode, setMode] = useState<"spot" | "futures">("spot");

  // spot form
  const [spotSide, setSpotSide] = useState<"buy" | "sell">("buy");
  const [spotType, setSpotType] = useState<"market" | "limit">("market");
  const [amount, setAmount] = useState("");
  const [sellQty, setSellQty] = useState("");
  const [limitPrice, setLimitPrice] = useState("");

  // futures form
  const [futSide, setFutSide] = useState<"long" | "short">("long");
  const [futType, setFutType] = useState<"market" | "limit">("market");
  const [margin, setMargin] = useState("");
  const [leverage, setLeverage] = useState(10);
  const [futLimit, setFutLimit] = useState("");
  // Optional reason, stored into the trade review snapshot on fill.
  const [reason, setReason] = useState("");

  const tap = useTapGuard();
  // Market-page entry (合约开多/开空, 现货买入/卖出) lands here in the
  // matching mode + direction.
  useEffect(() => {
    if (!intent) return;
    setMode(intent.mode);
    if (intent.spotSide) setSpotSide(intent.spotSide);
    if (intent.futSide) setFutSide(intent.futSide);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent?.nonce]);
  // Depth-book click fills the limit price of the active mode.
  useEffect(() => {
    if (!priceFill) return;
    const text = String(priceFill.price);
    if (mode === "spot") {
      setSpotType("limit");
      setLimitPrice(text);
    } else {
      setFutType("limit");
      setFutLimit(text);
    }
    showToast("ok", `已填入限价 ${text}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priceFill?.nonce]);

  const holding = state.holdings.find((h) => h.symbol === symbol);
  const price = ticker?.price ?? 0;
  const priceDec = ticker?.priceDec ?? 2;
  const qtyDec = ticker?.qtyDec ?? 4;
  const cash = state.account.cash;

  const spotMut = useMutation({
    mutationFn: async (args: Parameters<typeof api.placeSpotOrder>[0]) =>
      api.placeSpotOrder(args),
    onSuccess: (r) => {
      showToast("ok", r.message);
      setReason("");
      invalidate();
    },
    onError: (e) => showToast("err", e instanceof Error ? e.message : String(e)),
  });
  const futMut = useMutation({
    mutationFn: async (args: Parameters<typeof api.placeFuturesOrder>[0]) =>
      api.placeFuturesOrder(args),
    onSuccess: (r) => {
      showToast("ok", r.message);
      setReason("");
      invalidate();
    },
    onError: (e) => showToast("err", e instanceof Error ? e.message : String(e)),
  });

  const amountNum = Number(amount) || 0;
  const sellQtyNum = Number(sellQty) || 0;
  const limitNum = Number(limitPrice) || 0;
  const marginNum = Number(margin) || 0;
  const futLimitNum = Number(futLimit) || 0;

  // --- spot estimates
  const spotExec =
    spotType === "limit"
      ? limitNum
      : spotSide === "buy"
        ? price * 1.0005
        : price * 0.9995;
  const spotEstQty =
    spotSide === "buy"
      ? spotExec > 0
        ? amountNum / spotExec
        : 0
      : sellQtyNum;
  const spotEstFee =
    spotSide === "buy"
      ? spotEstQty * spotExec * 0.001
      : sellQtyNum * spotExec * 0.001;

  // --- futures estimates
  const futExec =
    futType === "limit"
      ? futLimitNum
      : futSide === "long"
        ? price * 1.0005
        : price * 0.9995;
  const futNotional = marginNum * leverage;
  const futEstFee = futNotional * 0.0005;
  const futEstQty = futExec > 0 ? futNotional / futExec : 0;
  const futEstLiq =
    futExec > 0
      ? futSide === "long"
        ? (futExec * (1 - 1 / leverage)) / (1 - 0.005)
        : (futExec * (1 + 1 / leverage)) / (1 + 0.005)
      : 0;

  const submitSpot = () => {
    if (!ticker) return showToast("err", "行情加载中，请稍候");
    if (spotSide === "buy") {
      if (!(amountNum >= 10)) return showToast("err", "买入金额不能低于 10 USDT");
      if (spotType === "limit" && !(limitNum > 0))
        return showToast("err", "请填写限价");
      spotMut.mutate({
        symbol: symbol as (typeof SYMBOLS)[number],
        side: "buy",
        type: spotType,
        amountUsdt: amountNum,
        limitPrice: spotType === "limit" ? limitNum : undefined,
        reason: reason.trim() || undefined,
      });
    } else {
      if (!(sellQtyNum > 0)) return showToast("err", "请填写卖出数量");
      if (spotType === "limit" && !(limitNum > 0))
        return showToast("err", "请填写限价");
      const sellValue = sellQtyNum * (spotType === "limit" ? limitNum : price);
      if (sellValue < 10)
        return showToast("err", "卖出金额不能低于 10 USDT");
      spotMut.mutate({
        symbol: symbol as (typeof SYMBOLS)[number],
        side: "sell",
        type: spotType,
        qty: sellQtyNum,
        limitPrice: spotType === "limit" ? limitNum : undefined,
        reason: reason.trim() || undefined,
      });
    }
  };

  const submitFutures = () => {
    if (!ticker) return showToast("err", "行情加载中，请稍候");
    if (!(marginNum > 0)) return showToast("err", "请填写保证金金额");
    if (futType === "limit" && !(futLimitNum > 0))
      return showToast("err", "请填写限价");
    futMut.mutate({
      symbol: symbol as (typeof SYMBOLS)[number],
      side: futSide,
      type: futType,
      margin: marginNum,
      leverage,
      limitPrice: futType === "limit" ? futLimitNum : undefined,
      reason: reason.trim() || undefined,
    });
  };

  return (
    <div className="card min-w-0 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-4 [touch-action:pan-y]">
      <Seg
        ariaLabel="交易类型"
        value={mode}
        onChange={setMode}
        options={[
          { key: "spot", label: "现货" },
          { key: "futures", label: "合约 · 永续" },
        ]}
      />

      {mode === "spot" && (
        <div className="fade-slide mt-4 space-y-4">
          <SideSwitch
            ariaLabel="现货方向"
            value={spotSide}
            onChange={setSpotSide}
            options={[
              { key: "buy", label: "买入", color: PAL.up },
              { key: "sell", label: "卖出", color: PAL.down },
            ]}
          />
          <Seg
            ariaLabel="现货订单类型"
            value={spotType}
            onChange={setSpotType}
            options={[
              { key: "market", label: "市价" },
              { key: "limit", label: "限价" },
            ]}
          />
          {spotType === "limit" && (
            <div>
              <label htmlFor="spot-limit" className="mb-1 block text-xs text-[var(--dim)]">
                限价 (USDT)
              </label>
              <input
                id="spot-limit"
                {...FIELDS.placeSpotOrder.limitPrice}
                className={inputCls}
                inputMode="decimal"
                placeholder={price ? fmtPrice(price, priceDec) : "0.00"}
                value={limitPrice}
                onChange={(e) => setLimitPrice(e.target.value)}
              />
            </div>
          )}
          {spotSide === "buy" ? (
            <div>
              <label htmlFor="spot-amount" className="mb-1 flex justify-between text-xs text-[var(--dim)]">
                <span>买入金额 (USDT)</span>
                <span className="num">可用 {fmtMoney(cash)}</span>
              </label>
              <input
                id="spot-amount"
                {...FIELDS.placeSpotOrder.amountUsdt}
                className={inputCls}
                inputMode="decimal"
                placeholder="≥ 10"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
              <AmountSlider
                label="买入金额比例"
                pct={cash > 0 ? (amountNum / (cash / 1.001)) * 100 : 0}
                onPct={(f) =>
                  // Fee is charged on top, so 100% leaves room for 0.1%.
                  setAmount(String(Math.floor((cash / 1.001) * f * 100) / 100))
                }
              />
            </div>
          ) : (
            <div>
              <label htmlFor="spot-qty" className="mb-1 flex justify-between text-xs text-[var(--dim)]">
                <span>卖出数量 ({symbol})</span>
                <span className="num">持有 {holding ? fmtQty(holding.qty, qtyDec) : "0"}</span>
              </label>
              <input
                id="spot-qty"
                {...FIELDS.placeSpotOrder.qty}
                className={inputCls}
                inputMode="decimal"
                placeholder="0"
                value={sellQty}
                onChange={(e) => setSellQty(e.target.value)}
              />
              <AmountSlider
                label="卖出数量比例"
                pct={holding && holding.qty > 0 ? (sellQtyNum / holding.qty) * 100 : 0}
                onPct={(f) =>
                  setSellQty(String(Math.floor((holding?.qty ?? 0) * f * 10 ** qtyDec) / 10 ** qtyDec))
                }
              />
            </div>
          )}
          <div className="space-y-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--track)] px-3.5 py-3.5 text-[13px] text-[var(--dim)] [&_span.num]:font-medium">
            <div className="flex justify-between">
              <span>可用余额</span>
              <span className="num text-[var(--text)]">{fmtMoney(cash)} USDT</span>
            </div>
            <div className="flex justify-between">
              <span>{spotType === "market" ? "预计成交价（含滑点）" : "成交价（限价）"}</span>
              <span className="num text-[var(--text)]">{spotExec > 0 ? fmtPrice(spotExec, priceDec) : "—"}</span>
            </div>
            <div className="flex justify-between">
              <span>预计数量</span>
              <span className="num text-[var(--text)]">{spotEstQty > 0 ? `${fmtQty(spotEstQty, qtyDec)} ${symbol}` : "—"}</span>
            </div>
            <div className="flex justify-between">
              <span>预计手续费 (0.1%)</span>
              <span className="num text-[var(--text)]">{spotEstFee > 0 ? `${fmtMoney(spotEstFee)} USDT` : "—"}</span>
            </div>
          </div>
          <div>
            <label htmlFor="spot-reason" className="mb-1 block text-xs text-[var(--dim)]">
              {spotSide === "buy" ? "买入理由（可选，存进复盘）" : "卖出理由（可选，存进复盘）"}
            </label>
            <input
              id="spot-reason"
              {...FIELDS.placeSpotOrder.reason}
              className="w-full rounded-full border border-[var(--border)] bg-[var(--track)] px-4 py-2.5 text-[14px] text-[var(--text)] outline-none transition-all placeholder:text-[var(--faint)] focus:border-[var(--accent)] focus:shadow-[0_0_0_3px_var(--accent-soft)]"
              placeholder="为什么下这一单？"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <button
            type="button"
            onPointerDown={tap.onPointerDown}
            onClick={tap.guard(submitSpot)}
            disabled={spotMut.isPending}
            className="scroll-mb-nav min-h-[50px] w-full rounded-full text-base font-bold tracking-wide disabled:opacity-40 transition-all active:scale-[0.98]"
            style={{
              background: spotSide === "buy" ? PAL.up : PAL.down,
              color: spotSide === "buy" ? PAL.onUp : "#ffffff",
            }}
          >
            {spotMut.isPending ? "成交中…" : `${spotSide === "buy" ? "买入" : "卖出"} ${symbol}`}
          </button>
        </div>
      )}

      {mode === "futures" && (
        <div className="fade-slide mt-4 space-y-4">
          <SideSwitch
            ariaLabel="合约方向"
            value={futSide}
            onChange={setFutSide}
            options={[
              { key: "long", label: "开多", color: PAL.up },
              { key: "short", label: "开空", color: PAL.down },
            ]}
          />
          <Seg
            ariaLabel="合约订单类型"
            value={futType}
            onChange={setFutType}
            options={[
              { key: "market", label: "市价" },
              { key: "limit", label: "限价" },
            ]}
          />
          <div>
            <span className="mb-1 flex justify-between text-xs text-[var(--dim)]">
              <span>杠杆（逐仓）</span>
              <span className="num" style={{ color: PAL.accent }}>{leverage} 倍</span>
            </span>
            <div className="flex gap-1.5" role="group" aria-label="杠杆倍数">
              {[1, 2, 3, 5, 10, 15, 20].map((l) => (
                <button
                  key={l}
                  type="button"
                  aria-label={`${l}倍杠杆`}
                  aria-pressed={leverage === l}
                  onClick={() => setLeverage(l)}
                  className="num min-h-[34px] flex-1 rounded-full border text-[13px] font-semibold transition-all active:scale-[0.98]"
                  style={{
                    background: leverage === l ? "var(--sel-bg)" : "var(--surface2)",
                    borderColor: leverage === l ? "var(--sel-border)" : "transparent",
                    color: leverage === l ? "var(--sel-text)" : "var(--dim)",
                  }}
                >
                  {l}×
                </button>
              ))}
            </div>
          </div>
          {futType === "limit" && (
            <div>
              <label htmlFor="fut-limit" className="mb-1 block text-xs text-[var(--dim)]">
                限价 (USDT)
              </label>
              <input
                id="fut-limit"
                {...FIELDS.placeFuturesOrder.limitPrice}
                className={inputCls}
                inputMode="decimal"
                placeholder={price ? fmtPrice(price, priceDec) : "0.00"}
                value={futLimit}
                onChange={(e) => setFutLimit(e.target.value)}
              />
            </div>
          )}
          <div>
            <label htmlFor="fut-margin" className="mb-1 flex justify-between text-xs text-[var(--dim)]">
              <span>保证金 (USDT)</span>
              <span className="num">可用 {fmtMoney(cash)}</span>
            </label>
            <input
              id="fut-margin"
              {...FIELDS.placeFuturesOrder.margin}
              className={inputCls}
              inputMode="decimal"
              placeholder="≥ 10 ÷ 杠杆"
              value={margin}
              onChange={(e) => setMargin(e.target.value)}
            />
            <AmountSlider
              label="保证金比例"
              pct={cash > 0 ? (marginNum / (cash / (1 + leverage * 0.0005))) * 100 : 0}
              onPct={(f) =>
                // Margin + open fee come from the same cash; 100% leaves fee room.
                setMargin(String(Math.floor((cash / (1 + leverage * 0.0005)) * f * 100) / 100))
              }
            />
          </div>
          <div className="space-y-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--track)] px-3.5 py-3.5 text-[13px] text-[var(--dim)] [&_span.num]:font-medium">
            <div className="flex justify-between">
              <span>可用余额</span>
              <span className="num text-[var(--text)]">{fmtMoney(cash)} USDT</span>
            </div>
            <div className="flex justify-between">
              <span>{futType === "market" ? "预计开仓价（含滑点）" : "开仓价（限价）"}</span>
              <span className="num text-[var(--text)]">{futExec > 0 ? fmtPrice(futExec, priceDec) : "—"}</span>
            </div>
            <div className="flex justify-between">
              <span>名义价值 / 数量</span>
              <span className="num text-[var(--text)]">
                {futNotional > 0 ? `${fmtMoney(futNotional)} / ${fmtQty(futEstQty, qtyDec)}` : "—"}
              </span>
            </div>
            <div className="flex justify-between">
              <span>所需保证金（含开仓手续费）</span>
              <span className="num text-[var(--text)]">
                {marginNum > 0 ? `${fmtMoney(marginNum + futEstFee)} USDT` : "—"}
              </span>
            </div>
            <div className="flex justify-between">
              <span>预计手续费 (0.05%)</span>
              <span className="num text-[var(--text)]">{futEstFee > 0 ? `${fmtMoney(futEstFee)} USDT` : "—"}</span>
            </div>
            <div className="flex justify-between">
              <span>预估爆仓价（开仓后动态变化）</span>
              <span className="num" style={{ color: PAL.warn }}>
                {futEstLiq > 0 ? fmtPrice(futEstLiq, priceDec) : "—"}
              </span>
            </div>
          </div>
          <div>
            <label htmlFor="fut-reason" className="mb-1 block text-xs text-[var(--dim)]">
              开仓理由（可选，存进复盘）
            </label>
            <input
              id="fut-reason"
              {...FIELDS.placeFuturesOrder.reason}
              className="w-full rounded-full border border-[var(--border)] bg-[var(--track)] px-4 py-2.5 text-[14px] text-[var(--text)] outline-none transition-all placeholder:text-[var(--faint)] focus:border-[var(--accent)] focus:shadow-[0_0_0_3px_var(--accent-soft)]"
              placeholder="为什么开这一仓？看到什么信号？"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <button
            type="button"
            onPointerDown={tap.onPointerDown}
            onClick={tap.guard(submitFutures)}
            disabled={futMut.isPending}
            className="scroll-mb-nav min-h-[50px] w-full rounded-full text-base font-bold tracking-wide disabled:opacity-40 transition-all active:scale-[0.98]"
            style={{
              background: futSide === "long" ? PAL.up : PAL.down,
              color: futSide === "long" ? PAL.onUp : "#ffffff",
            }}
          >
            {futMut.isPending
              ? "成交中…"
              : `${futSide === "long" ? "开多" : "开空"} ${symbol} · ${leverage}倍`}
          </button>
          <p className="text-[11px] leading-relaxed text-[var(--dim)]">
            逐仓：单仓最大亏损为该仓保证金，爆仓不影响其他仓位与现货。
          </p>
        </div>
      )}
    </div>
  );
}

// -------------------------------------------------------------- order book

type DepthData = ApiResponse<typeof api, "getDepth">;

function DepthBook({
  symbol,
  ticker,
  onPickPrice,
}: {
  symbol: string;
  ticker: Ticker | undefined;
  onPickPrice?: (price: number) => void;
}) {
  const [open, setOpen] = useState(true);
  const depthQ = useQuery({
    queryKey: ["depth", symbol],
    queryFn: () =>
      api.getDepth({ symbol: symbol as (typeof SYMBOLS)[number] }),
    refetchInterval: 60000,
  });
  const priceDec = ticker?.priceDec ?? 2;
  const qtyDec = Math.max(ticker?.qtyDec ?? 4, 2);
  const data: DepthData | undefined = depthQ.data;
  // Show the best 7 levels per side (the action returns 10).
  const asks = data ? data.asks.slice(0, 7) : [];
  const bids = data ? data.bids.slice(0, 7) : [];
  const asksDesc = [...asks].reverse();
  const maxQty = Math.max(1e-12, ...asks.map((a) => a.qty), ...bids.map((b) => b.qty));
  const bestAsk = asks[0];
  const bestBid = bids[0];
  const spread =
    bestAsk && bestBid ? bestAsk.price - bestBid.price : null;
  const sourceLabel =
    data?.source === "binance"
      ? "币安"
      : data?.source === "bybit"
        ? "Bybit"
        : data?.source === "okx"
          ? "OKX"
          : "";

  const row = (
    lv: { price: number; qty: number },
    side: "ask" | "bid",
    i: number,
  ) => (
    <button
      key={`${side}${i}`}
      type="button"
      onClick={() => onPickPrice?.(lv.price)}
      aria-label={`点盘口填入限价 ${fmtPrice(lv.price, priceDec)}`}
      title="点击填入限价"
      className="num relative flex min-h-[22px] w-full items-center justify-between px-1 py-px text-left text-[11px] leading-[15px] transition-all active:scale-[0.99]"
    >
      <span
        className="absolute inset-y-0 right-0"
        style={{
          width: `${Math.max(2, (lv.qty / maxQty) * 100)}%`,
          background:
            side === "ask" ? PAL.downSoft : PAL.upSoft,
        }}
        aria-hidden
      />
      <span className="relative" style={{ color: side === "ask" ? PAL.down : PAL.up }}>
        {fmtPrice(lv.price, priceDec)}
      </span>
      <span className="relative text-[var(--text)]">
        {fmtQty(lv.qty, qtyDec)}
      </span>
    </button>
  );

  return (
    <section
      aria-label="盘口深度"
      className="card min-w-0 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={open ? "收起盘口" : "展开盘口"}
        className="flex w-full items-center justify-between gap-2 px-0.5 text-left"
      >
        <span className="flex items-baseline gap-2">
          <span className="text-[13px] font-semibold">盘口</span>
          <span className="text-[10px] text-[var(--faint)]">点价格填限价</span>
          <span
            className="num text-[13px] font-semibold"
            style={{ color: ticker ? pnlColor(ticker.changePct) : "var(--text)" }}
          >
            {ticker ? fmtPrice(ticker.price, priceDec) : "—"}
          </span>
        </span>
        <span className="flex items-center gap-1.5 text-[11px] text-[var(--dim)]">
          {sourceLabel ? `来源 ${sourceLabel}` : ""}
          <ChevronIcon open={open} />
        </span>
      </button>
      {open && (
        <>
          <div className="num flex justify-between px-1 text-[10px] leading-4 text-[var(--dim)]">
            <span>价格 (USDT)</span>
            <span>数量 ({symbol})</span>
          </div>
          {depthQ.isPending && (
            <p className="py-4 text-center text-xs text-[var(--dim)]">盘口加载中…</p>
          )}
          {depthQ.error && !data && (
            <p className="py-4 text-center text-xs" style={{ color: PAL.down }}>
              盘口加载失败，稍后自动重试
            </p>
          )}
          {data && (
            <>
              <div>{asksDesc.map((lv, i) => row(lv, "ask", i))}</div>
              <div className="my-0.5 flex flex-wrap items-baseline gap-x-2.5 border-y border-[var(--border)] px-1 py-1">
                <span
                  className="num text-[15px] font-semibold"
                  style={{ color: ticker ? pnlColor(ticker.changePct) : "var(--text)" }}
                >
                  {ticker ? fmtPrice(ticker.price, priceDec) : "—"}
                </span>
                <span className="num text-[10px] text-[var(--dim)]">
                  价差 {spread != null ? fmtPrice(spread, priceDec) : "—"}
                  {spread != null && ticker && ticker.price > 0
                    ? ` (${((spread / ticker.price) * 100).toFixed(3)}%)`
                    : ""}
                </span>
              </div>
              <div>{bids.map((lv, i) => row(lv, "bid", i))}</div>
            </>
          )}
        </>
      )}
    </section>
  );
}

// ------------------------------------------------------------ rules (collapsible)

function RulesSection() {
  const [open, setOpen] = useState(false);
  return (
    <section className="mt-4 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] text-[13px] leading-relaxed text-[var(--dim)]">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={open ? "收起交易规则说明" : "展开交易规则说明"}
        className="flex w-full items-center justify-between gap-2 px-5 py-4 text-left"
      >
        <span className="text-sm font-semibold text-[var(--text)]">交易规则说明</span>
        <span className="text-[var(--dim)]">
          <ChevronIcon open={open} />
        </span>
      </button>
      <div
        className="grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none"
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
        aria-hidden={!open}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="px-5 pb-5">
            <ul className="list-disc space-y-2.5 pl-5 leading-[1.8]">
              <li>本空间为<strong className="text-[var(--text)]">模拟盘</strong>：本金 100,000 USDT 为虚拟资金，不连接任何真实交易所账户，盈亏不涉及真实资产。</li>
              <li>行情来自交易所公开接口（币安优先，Bybit / OKX 备用），打开页面拉取一次、每 60 秒自动刷新，也可手动刷新；页面顶部显示行情更新时间。</li>
              <li><strong className="text-[var(--text)]">盘口与图表标记</strong>：盘口为交易所公开深度数据（显示买卖各 7 档，随行情一同刷新，点标题栏可收起）；K 线右上角按钮可进入大图模式（支持横屏与强制横置）；K 线上的虚线是你的持仓成本线（合约开仓价 / 现货平均成本），圆圈标记是历史成交：合约不用 B/S，圈内汉字「多/空」、绿色=开仓、红色=平仓（15px 小圆）；现货绿色 B=买入、红色 S=卖出。点盘口任意一档价格可填入限价，点击标记可看成交价与时间，落在当前周期可见范围之外的成交不显示标记。</li>
              <li><strong className="text-[var(--text)]">滑点</strong>：市价单按最新价加 0.05% 滑点成交（买入/开多 ×1.0005，卖出/开空 ×0.9995）；限价单按限价成交、无滑点。</li>
              <li><strong className="text-[var(--text)]">手续费</strong>：现货 0.1%（买卖各收一次），合约 0.05%（开仓、平仓各收一次），下单前在按钮上方显示预计手续费。</li>
              <li><strong className="text-[var(--text)]">限价挂单</strong>：用 1 分钟 K 线判定触价——买单看该分钟最低价 ≤ 限价，卖单看最高价 ≥ 限价；挂单会冻结相应金额、保证金或持仓，撤销即退回。最小下单额 10 USDT。</li>
              <li><strong className="text-[var(--text)]">爆仓判定</strong>：逐仓模式，维持保证金率 0.5%。每次刷新用最新 1 分钟 K 线的高低价判定（多头看最低价、空头看最高价是否触及动态爆仓价），触发后按爆仓价结算并锁定仓位；爆仓价随保证金被手续费、资金费侵蚀而动态变化，持仓面板实时展示。单仓最大亏损为该仓保证金，不倒欠、不影响其他仓位。</li>
              <li><strong className="text-[var(--text)]">资金费率</strong>：每 8 小时结算一次，对齐 UTC 00:00 / 08:00 / 16:00（北京时间 08:00 / 16:00 / 24:00），费率取币安合约的真实当前费率（取不到时按 0.01%）；费率为正时多头支付、空头收取，为负时反之，金额 = 持仓名义价值 × 费率，从该仓保证金中扣加，每次结算生成账单。离线期间错过的结算会在下次刷新时补结。</li>
              <li><strong className="text-[var(--text)]">账单</strong>：每笔完成的交易都分列毛盈亏、手续费、滑点成本、资金费、净盈亏五项，可在「账单」页签逐笔核对。价格按币安该交易对精度、金额保留 2 位小数，全局一致。</li>
              <li><strong className="text-[var(--text)]">交易复盘</strong>：每笔交易前后完整波动都留存——开仓前 24 小时 1 分钟线（成交时从交易所历史补齐）、持仓全程每分钟 OHLCV + 未平仓量 + 资金费率 + 浮盈（每次刷新与每小时结算追加）、平仓后 4 小时 15 分钟线（随时间补全，看是否卖早）；开仓 / 平仓快照另存 32 根 15 分钟 K 线 + RSI14 + MACD + 成交量量比 + 未平仓量 + 资金费率，以及当时价格、净值、仓位占比。分钟线保留 90 天，之后降级为 15 分钟线永久存，不删记录。复盘页点开一笔默认看完整时间轴，可分段切 1 分钟细看、点按任意一根看该分钟详情。下单时可填开仓理由，事后补复盘笔记。无操作不记录，国际新闻不存、复盘时按时间上网对照；重置账户不清复盘记录，重置时还开着的仓位在复盘里标为「重置清仓」。</li>
              <li><strong className="text-[var(--text)]">资产曲线</strong>：全生命周期一条曲线，自开户起连续记录——成交时必记、总资产变动超过 0.1% 时记、每小时保底记一次，记录点持久保存不删除（点多时只对画面降采样）。默认显示开户至今全貌，切「细看」可左右滑动回看全部历史，点按看某时刻资产与变化；重置账户时整条曲线归档到「历史战绩」，新一轮独立记录。</li>
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------ trade reviews
//
// One record per filled trade: the full fluctuation timeline around it
// (24h of 1m before the open, every 1m while held with OI / funding /
// unrealized PnL, 4h of 15m after the close; 1m degrades to 15m after
// 90 days), open/close scene snapshots (32 x 15m + RSI14 / MACD /
// volume ratio / OI / funding), price, equity, position ratio,
// best/worst unrealized PnL while held, plus the trader's own open
// reason and review note. Nothing is stored when nothing trades.

type ReviewSummary = ApiResponse<typeof api, "getReviews">["reviews"][number];
type ReviewDetail = ApiResponse<typeof api, "getReviewDetail">["review"];

function reviewStatus(status: string): { label: string; color: string } {
  switch (status) {
    case "open": return { label: "持仓中", color: PAL.warn };
    case "closed": return { label: "已平仓", color: PAL.up };
    case "liquidated": return { label: "已爆仓", color: PAL.down };
    case "filled": return { label: "已成交", color: PAL.up };
    case "reset": return { label: "重置清仓", color: PAL.dim };
    default: return { label: status, color: PAL.dim };
  }
}

function reviewSideLabel(r: { kind: string; side: string; leverage: number | null }): string {
  if (r.kind === "spot") return r.side === "buy" ? "现货买入" : "现货卖出";
  return `${r.side === "long" ? "做多" : "做空"} ${r.leverage ?? 1}×`;
}

function fmtDuration(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60000));
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d > 0) return `${d}天${h}小时${m}分`;
  if (h > 0) return `${h}小时${m}分`;
  return `${m}分钟`;
}

function fmtFundingRate(r: number | null): string {
  return r == null ? "—" : `${(r * 100).toFixed(4)}%`;
}

function ReviewStat({
  label,
  value,
  color,
  sub,
}: {
  label: string;
  value: string;
  color?: string;
  sub?: string;
}) {
  return (
    <span className="text-[var(--dim)]">
      {label}
      <br />
      <span className="text-[13px]" style={{ color: color ?? "var(--text)" }}>
        {value}
      </span>
      {sub && (
        <>
          <br />
          <span className="text-[11px]">{sub}</span>
        </>
      )}
    </span>
  );
}

function ReviewNotes({
  review,
  showToast,
}: {
  review: ReviewDetail;
  showToast: (kind: "ok" | "err", text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState(review.openReason);
  const [note, setNote] = useState(review.reviewNote);
  const save = useMutation({
    mutationFn: async () =>
      api.updateReview({ id: review.id, openReason: reason, reviewNote: note }),
    onSuccess: (r) => {
      showToast("ok", r.message);
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
      queryClient.invalidateQueries({ queryKey: ["review", review.id] });
    },
    onError: (e) =>
      showToast("err", e instanceof Error ? e.message : String(e)),
  });
  const dirty = reason !== review.openReason || note !== review.reviewNote;
  const areaCls =
    "w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--track)] px-3.5 py-2.5 text-[14px] leading-relaxed text-[var(--text)] outline-none transition-colors placeholder:text-[var(--faint)] focus:border-[var(--accent)]";
  return (
    <div className="mt-3 space-y-3">
      <div>
        <label
          htmlFor={`review-reason-${review.id}`}
          className="mb-1 block text-xs text-[var(--dim)]"
        >
          {review.kind === "spot" ? "下单理由" : "开仓理由"}
        </label>
        <textarea
          id={`review-reason-${review.id}`}
          {...FIELDS.updateReview.openReason}
          className={areaCls}
          rows={2}
          placeholder="当时为什么下这一单？看到什么信号、什么位置？"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <div>
        <label
          htmlFor={`review-note-${review.id}`}
          className="mb-1 block text-xs text-[var(--dim)]"
        >
          复盘笔记
        </label>
        <textarea
          id={`review-note-${review.id}`}
          {...FIELDS.updateReview.reviewNote}
          className={areaCls}
          rows={3}
          placeholder="这笔做对了什么、错在哪？下次同样的盘面怎么处理？"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      <button
        type="button"
        disabled={!dirty || save.isPending}
        onClick={() => save.mutate()}
        className="min-h-[40px] rounded-full px-5 text-sm font-bold transition-all active:scale-[0.98] disabled:opacity-40"
        style={{ background: PAL.accent, color: PAL.onAccent }}
      >
        {save.isPending ? "保存中…" : "保存理由与笔记"}
      </button>
    </div>
  );
}

type TimelineCandle =
  ApiResponse<typeof api, "getReviewTimeline">["candles"][number];

const PHASE_LABEL: Record<string, string> = {
  pre: "开仓前",
  hold: "持仓中",
  post: "平仓后",
};

function fmtOi(oi: number, symbol: string): string {
  return `${oi.toLocaleString("en-US", {
    maximumFractionDigits: oi >= 100 ? 0 : 2,
  })} ${symbol}`;
}

function fmtMacd(v: number | null): string {
  if (v == null) return "—";
  const dec = Math.abs(v) >= 1 ? 2 : Math.abs(v) >= 0.01 ? 4 : 6;
  return `${v > 0 ? "+" : ""}${v.toFixed(dec)}`;
}

/**
 * Full fluctuation timeline chart: time-scaled candles across the pre /
 * hold / post phases (shaded bands), open/close markers and cost lines,
 * volume, and the unrealized-PnL strip for the holding period. Tap any
 * candle to read that minute's OHLCV, open interest, funding rate and
 * floating PnL.
 */
function TimelineChart({
  candles,
  priceDec,
  symbol,
  kind,
  openMs,
  closeMs,
  openPrice,
  closePrice,
  isLongSide,
  chartKey,
}: {
  candles: TimelineCandle[];
  priceDec: number;
  symbol: string;
  kind: string;
  openMs: number;
  closeMs: number | null;
  openPrice: number;
  closePrice: number | null;
  isLongSide: boolean;
  chartKey: string;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => {
    setPicked(null);
  }, [chartKey]);
  const W = 720;
  const hasUpnl = candles.some((c) => c.upnl != null);
  const H = hasUpnl ? 348 : 300;
  const VOL_H = 36;
  const UPNL_H = hasUpnl ? 46 : 0;
  const plotH = H - VOL_H - UPNL_H - 22;
  if (candles.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  let maxVol = 0;
  for (const c of candles) {
    if (c.l < min) min = c.l;
    if (c.h > max) max = c.h;
    if (c.v > maxVol) maxVol = c.v;
  }
  const pad = (max - min) * 0.1 || max * 0.01 || 1;
  min -= pad;
  max += pad;
  const t0 = candles[0]?.t ?? 0;
  const lastC = candles[candles.length - 1];
  const t1 = (lastC?.t ?? t0) + (lastC?.intervalMin ?? 15) * 60000;
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => ((max - v) / (max - min)) * plotH + 14;
  const gridVals = [0.25, 0.5, 0.75].map((f) => min + (max - min) * f);

  // Contiguous phase bands.
  const bands: { phase: string; from: number; to: number }[] = [];
  for (const c of candles) {
    const end = c.t + c.intervalMin * 60000;
    const lastBand = bands[bands.length - 1];
    if (lastBand && lastBand.phase === c.phase) lastBand.to = end;
    else bands.push({ phase: c.phase, from: c.t, to: end });
  }
  const bandFill: Record<string, string> = {
    pre: "rgba(255,255,255,0.03)",
    hold: PAL.accentSofter,
    post: PAL.downSofter,
  };
  const bandLabel = (phase: string): string =>
    kind === "spot"
      ? phase === "pre"
        ? "成交前24h"
        : "成交后4h"
      : phase === "pre"
        ? "开仓前24h"
        : phase === "hold"
          ? "持仓"
          : "平仓后4h";

  const upnlPts = candles.filter((c) => c.upnl != null);
  const upnlTop = plotH + 22;
  let upnlMin = 0;
  let upnlMax = 0;
  for (const c of upnlPts) {
    if ((c.upnl ?? 0) < upnlMin) upnlMin = c.upnl ?? 0;
    if ((c.upnl ?? 0) > upnlMax) upnlMax = c.upnl ?? 0;
  }
  const uy = (v: number) =>
    upnlTop +
    ((upnlMax - v) / Math.max(1, upnlMax - upnlMin)) * (UPNL_H - 8) +
    4;
  const upnlLine = upnlPts
    .map((c) => `${x(c.t + c.intervalMin * 30000).toFixed(1)},${uy(c.upnl ?? 0).toFixed(1)}`)
    .join(" ");
  const lastUpnl = upnlPts[upnlPts.length - 1]?.upnl ?? 0;

  const pickedCandle = picked != null ? candles[picked] : undefined;
  const hiCandle = candles.reduce((a, c) => (c.h > a.h ? c : a), candles[0] as TimelineCandle);
  const loCandle = candles.reduce((a, c) => (c.l < a.l ? c : a), candles[0] as TimelineCandle);

  return (
    <div className="min-w-0">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="block h-[260px] w-full max-w-full cursor-pointer sm:h-[320px]"
        preserveAspectRatio="none"
        role="img"
        aria-label="完整波动时间轴 K 线图（开仓前、持仓、平仓后分段）"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const ratio = (e.clientX - rect.left) / Math.max(1, rect.width);
          const t = t0 + ratio * (t1 - t0);
          let best = 0;
          let bestDist = Infinity;
          candles.forEach((c, i) => {
            const d = Math.abs(c.t + c.intervalMin * 30000 - t);
            if (d < bestDist) {
              bestDist = d;
              best = i;
            }
          });
          setPicked(best);
        }}
      >
        {bands.map((b, i) => (
          <g key={`band${i}`}>
            <rect
              x={x(b.from)} y={0}
              width={Math.max(0, x(b.to) - x(b.from))} height={H - VOL_H}
              fill={bandFill[b.phase] ?? "transparent"}
            />
            {x(b.to) - x(b.from) > 64 && (
              <text
                x={x(b.from) + 6} y={12}
                fill={PAL.dim} fontSize={10.5}
              >
                {bandLabel(b.phase)}
              </text>
            )}
          </g>
        ))}
        {gridVals.map((v, i) => (
          <g key={`g${i}`}>
            <line x1={0} x2={W} y1={y(v)} y2={y(v)} stroke="rgba(255,255,255,0.05)" strokeWidth={0.7} />
            <text x={6} y={y(v) - 3} fill={PAL.dim} fontSize={10} className="num">
              {fmtPrice(v, priceDec)}
            </text>
          </g>
        ))}
        {candles.map((c, i) => {
          const cx = x(c.t + c.intervalMin * 30000);
          const bw = Math.min(
            14,
            Math.max(1, ((c.intervalMin * 60000) / Math.max(1, t1 - t0)) * W * 0.65),
          );
          const up = c.c >= c.o;
          const color = up ? PAL.up : PAL.down;
          const volH = maxVol > 0 ? (c.v / maxVol) * (VOL_H - 4) : 0;
          return (
            <g key={`${c.phase}-${c.t}`}>
              <line x1={cx} x2={cx} y1={y(c.h)} y2={y(c.l)} stroke={color} strokeWidth={1} />
              <rect
                x={cx - bw / 2}
                y={y(Math.max(c.o, c.c))}
                width={bw}
                height={Math.max(1, Math.abs(y(c.o) - y(c.c)))}
                fill={color}
                opacity={picked === i ? 1 : 0.92}
              />
              <rect
                x={cx - bw / 2}
                y={H - volH}
                width={bw}
                height={Math.max(0.5, volH)}
                fill={color}
                opacity={0.38}
              />
              {picked === i && (
                <line
                  x1={cx} x2={cx} y1={0} y2={H - VOL_H}
                  stroke="rgba(255,255,255,0.45)" strokeWidth={1}
                  strokeDasharray="3 3"
                />
              )}
            </g>
          );
        })}
        {[
          { price: openPrice, label: kind === "spot" ? "成交价" : "开仓价", color: isLongSide ? PAL.up : PAL.down },
          ...(closePrice != null
            ? [{ price: closePrice, label: "平仓价", color: isLongSide ? PAL.down : PAL.up }]
            : []),
        ].map((cl, i) =>
          cl.price >= min && cl.price <= max ? (
            <g key={`cl${i}`}>
              <line
                x1={0} x2={W} y1={y(cl.price)} y2={y(cl.price)}
                stroke={cl.color} strokeWidth={1} strokeDasharray="7 4" opacity={0.85}
              />
              <text x={W - 6} y={y(cl.price) - 4} textAnchor="end" fill={cl.color} fontSize={10.5} className="num">
                {`${cl.label} ${fmtPrice(cl.price, priceDec)}`}
              </text>
            </g>
          ) : null,
        )}
        {[
          { t: openMs, label: kind === "spot" ? "成交" : "开仓", color: isLongSide ? PAL.up : PAL.down },
          ...(closeMs != null
            ? [{ t: closeMs, label: "平仓", color: isLongSide ? PAL.down : PAL.up }]
            : []),
        ].map((m, i) =>
          m.t >= t0 && m.t <= t1 ? (
            <g key={`mk${i}`}>
              <line
                x1={x(m.t)} x2={x(m.t)} y1={14} y2={H - VOL_H}
                stroke={m.color} strokeWidth={1.2} opacity={0.9}
              />
              <circle cx={x(m.t)} cy={22} r={9} fill={m.color} stroke="#000000" strokeWidth={1.2} />
              <text x={x(m.t)} y={25.5} textAnchor="middle" fill="#000000" fontSize={9} fontWeight={700}>
                {m.label.slice(0, 1)}
              </text>
            </g>
          ) : null,
        )}
        {hasUpnl && (
          <g>
            <line
              x1={0} x2={W} y1={uy(0)} y2={uy(0)}
              stroke="rgba(255,255,255,0.18)" strokeWidth={0.8}
              strokeDasharray="4 4"
            />
            <polyline
              points={upnlLine} fill="none"
              stroke={lastUpnl >= 0 ? PAL.up : PAL.down} strokeWidth={1.6}
            />
            <text x={6} y={upnlTop + 11} fill={PAL.dim} fontSize={10}>
              持仓浮盈
            </text>
            <text x={W - 6} y={upnlTop + 11} textAnchor="end" fill={PAL.dim} fontSize={10} className="num">
              {`最高 ${fmtSigned(upnlMax)} · 最低 ${fmtSigned(upnlMin)}`}
            </text>
          </g>
        )}
      </svg>
      {pickedCandle ? (
        <p className="num mt-1 text-[11px] leading-relaxed text-[var(--dim)]">
          <span className="text-[var(--text)]">
            {fmtDateTime(pickedCandle.t)}
          </span>
          {` · ${PHASE_LABEL[pickedCandle.phase] ?? pickedCandle.phase} · ${pickedCandle.intervalMin}分钟线`}
          {` · 开 ${fmtPrice(pickedCandle.o, priceDec)} 高 ${fmtPrice(pickedCandle.h, priceDec)} 低 ${fmtPrice(pickedCandle.l, priceDec)} 收 ${fmtPrice(pickedCandle.c, priceDec)}`}
          {` · 量 ${fmtQty(pickedCandle.v, 2)}`}
          {pickedCandle.oi != null && ` · 未平仓量 ${fmtOi(pickedCandle.oi, symbol)}`}
          {pickedCandle.fundingRate != null &&
            ` · 资金费率 ${fmtFundingRate(pickedCandle.fundingRate)}`}
          {pickedCandle.upnl != null && (
            <span style={{ color: pnlColor(pickedCandle.upnl) }}>
              {` · 浮盈 ${fmtSigned(pickedCandle.upnl)}`}
            </span>
          )}
        </p>
      ) : (
        <p className="num mt-1 text-[11px] leading-relaxed text-[var(--dim)]">
          {`${fmtDateTime(t0)} → ${fmtDateTime(t1)} · ${candles.length} 根 · 最高 ${fmtPrice(hiCandle.h, priceDec)}（${fmtDateTime(hiCandle.t)}）· 最低 ${fmtPrice(loCandle.l, priceDec)}（${fmtDateTime(loCandle.t)}）· 点按任意一根看该分钟详情`}
        </p>
      )}
    </div>
  );
}

type TimelineView = "all15" | "pre1" | "hold1" | "post15";

function ReviewTimeline({ review: r }: { review: ReviewDetail }) {
  const [view, setView] = useState<TimelineView>("all15");
  const query = useQuery({
    queryKey: ["review-timeline", r.id, view],
    queryFn: () =>
      api.getReviewTimeline({
        id: r.id,
        phase:
          view === "all15"
            ? "all"
            : view === "pre1"
              ? "pre"
              : view === "hold1"
                ? "hold"
                : "post",
        resolution: view === "all15" || view === "post15" ? "15m" : "1m",
      }),
  });
  const isLongSide = r.side === "long" || r.side === "buy";
  const tl = r.timeline;
  const options: { key: TimelineView; label: string }[] =
    r.kind === "spot"
      ? [
          { key: "all15", label: "全程15分钟" },
          { key: "pre1", label: "成交前1分钟" },
          { key: "post15", label: "成交后15分钟" },
        ]
      : [
          { key: "all15", label: "全程15分钟" },
          { key: "pre1", label: "开仓前1分钟" },
          { key: "hold1", label: "持仓1分钟" },
          { key: "post15", label: "平仓后15分钟" },
        ];
  const data = query.data;
  return (
    <div className="min-w-0">
      <div
        className="flex flex-wrap gap-1.5"
        role="group"
        aria-label="完整波动时间轴分段"
      >
        {options.map((o) => (
          <button
            key={o.key}
            type="button"
            aria-pressed={view === o.key}
            onClick={() => setView(o.key)}
            className="min-h-[34px] rounded-full px-3.5 text-[13px] font-medium transition-all active:scale-[0.98]"
            style={{
              background: view === o.key ? "var(--surface2)" : "var(--track)",
              color: view === o.key ? PAL.accent : "var(--dim)",
              border: "1px solid var(--border)",
            }}
          >
            {o.label}
          </button>
        ))}
      </div>
      <p className="num mt-2 text-[11px] leading-relaxed text-[var(--dim)]">
        {r.kind === "spot"
          ? `成交前24h ${tl.preCount} 根 · 成交后4h ${tl.postCount}/${tl.postExpected} 根`
          : `开仓前24h ${tl.preCount} 根 · 持仓 ${tl.holdCount} 根分钟线 · 平仓后4h ${tl.postCount}/${tl.postExpected} 根`}
        {tl.postComplete
          ? " · 已完整"
          : tl.postDueMs != null
            ? ` · 平仓后段补全至 ${fmtDateTime(tl.postDueMs)}`
            : " · 持仓中，平仓后开始记录后4小时"}
        {tl.degraded && " · 分钟线已满90天，降级为15分钟线永久存"}
      </p>
      <div className="mt-1 min-w-0">
        {query.isPending ? (
          <p className="py-6 text-center text-sm text-[var(--dim)]">
            时间轴加载中…
          </p>
        ) : query.isError ? (
          <p className="py-6 text-center text-sm" style={{ color: PAL.down }}>
            时间轴加载失败，请稍后重试
          </p>
        ) : data && data.candles.length > 0 ? (
          <>
            <TimelineChart
              candles={data.candles}
              priceDec={r.priceDec}
              symbol={r.symbol}
              kind={r.kind}
              openMs={r.openMs}
              closeMs={r.closeMs}
              openPrice={r.openPrice}
              closePrice={r.closePrice}
              isLongSide={isLongSide}
              chartKey={`timeline-${r.id}-${view}`}
            />
            {data.actualIntervalMin > 1 && view !== "all15" && view !== "post15" && (
              <p className="mt-1 text-[11px] text-[var(--dim)]">
                {data.degraded
                  ? "这段分钟线已降级为15分钟线（保留90天后降级、永久存）"
                  : `这段太长，本图聚合为${data.actualIntervalMin}分钟显示；原始1分钟线已存，分段查看仍是分钟级`}
              </p>
            )}
          </>
        ) : (
          <p className="py-6 text-center text-sm text-[var(--dim)]">
            这段时间轴还在补齐（行情源暂时没给全），下次刷新或打开复盘时自动重试
          </p>
        )}
      </div>
    </div>
  );
}

function ReviewDetailView({
  id,
  showToast,
}: {
  id: number;
  showToast: (kind: "ok" | "err", text: string) => void;
}) {
  const detail = useQuery({
    queryKey: ["review", id],
    queryFn: () => api.getReviewDetail({ id }),
  });
  const [snapPick, setSnapPick] = useState<"timeline" | "open" | "close">(
    "timeline",
  );
  const [interval, setIntervalKey] = useState<"15m" | "1h">("15m");
  const r = detail.data?.review;
  if (detail.isPending) {
    return <p className="py-4 text-center text-sm text-[var(--dim)]">复盘现场加载中…</p>;
  }
  if (detail.isError || !r) {
    return (
      <p className="py-4 text-center text-sm" style={{ color: PAL.down }}>
        复盘记录加载失败，请稍后重试
      </p>
    );
  }
  const dec = r.priceDec;
  const isLongSide = r.side === "long" || r.side === "buy";
  // The full fluctuation timeline is the default view; the open/close
  // scene snapshots stay one tap away.
  const snapSide = snapPick === "close" ? "close" : "open";
  const snapshot = snapSide === "close" ? r.closeSnapshot : r.openSnapshot;
  const candles = snapshot
    ? interval === "15m"
      ? snapshot.m15
      : snapshot.h1
    : [];
  const markers: TradeMarker[] = [
    {
      t: r.openMs,
      buy: isLongSide,
      label: r.kind === "spot" ? (r.side === "buy" ? "买" : "卖") : "开",
      text: `${r.kind === "spot" ? "成交" : "开仓"} ${fmtDateTime(r.openMs)} @ ${fmtPrice(r.openPrice, dec)}`,
    },
  ];
  if (r.closeMs != null && r.closePrice != null) {
    markers.push({
      t: r.closeMs,
      buy: !isLongSide,
      label: "平",
      text: `${r.status === "liquidated" ? "爆仓" : "平仓"} ${fmtDateTime(r.closeMs)} @ ${fmtPrice(r.closePrice, dec)}`,
    });
  }
  const costLines: CostLine[] = [
    {
      price: r.openPrice,
      label: r.kind === "spot" ? "成交价" : "开仓价",
      color: isLongSide ? PAL.up : PAL.down,
    },
  ];
  if (r.closePrice != null) {
    costLines.push({
      price: r.closePrice,
      label: r.status === "liquidated" ? "爆仓价" : "平仓价",
      color: isLongSide ? PAL.down : PAL.up,
    });
  }
  const markerInRange = (t: number) =>
    candles.length > 0 &&
    t >= (candles[0]?.t ?? Infinity) &&
    t < (candles[candles.length - 1]?.t ?? 0) + INTERVAL_MS[interval];
  const openInRange = markerInRange(r.openMs);
  const closeInRange = r.closeMs != null && markerInRange(r.closeMs);

  return (
    <div className="fade-slide mt-3 border-t border-[var(--border)] pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <div
          className="flex rounded-full bg-[var(--track)] p-1"
          role="group"
          aria-label="复盘现场选择"
        >
          {(
            r.kind === "spot"
              ? [
                  { key: "timeline" as const, label: "完整时间轴", has: true },
                  { key: "open" as const, label: "成交现场", has: r.openSnapshot != null },
                ]
              : [
                  { key: "timeline" as const, label: "完整时间轴", has: true },
                  { key: "open" as const, label: "开仓现场", has: r.openSnapshot != null },
                  { key: "close" as const, label: r.status === "liquidated" ? "爆仓现场" : "平仓现场", has: r.closeSnapshot != null },
                ]
          ).map((o) => (
            <button
              key={o.key}
              type="button"
              disabled={!o.has}
              aria-pressed={snapPick === o.key}
              onClick={() => setSnapPick(o.key)}
              className="min-h-[34px] rounded-full px-3.5 text-sm font-medium transition-all active:scale-[0.98] disabled:opacity-35"
              style={{
                background: snapPick === o.key ? "var(--surface2)" : "transparent",
                color: snapPick === o.key ? PAL.accent : "var(--dim)",
              }}
            >
              {o.label}
            </button>
          ))}
        </div>
        {snapPick !== "timeline" && snapshot && snapshot.h1.length > 0 && (
          <div className="w-[168px]">
            <Seg
              ariaLabel="复盘 K 线周期"
              value={interval}
              onChange={setIntervalKey}
              options={[
                { key: "15m", label: "15分钟" },
                { key: "1h", label: "1小时" },
              ]}
            />
          </div>
        )}
        {snapPick !== "timeline" && (
          <span className="num text-[11px] text-[var(--dim)]">
            {candles.length} 根{interval === "15m" ? "15分钟" : "1小时"}线 · 含成交量
            {snapshot ? ` · 来源 ${snapshot.source}` : ""}
          </span>
        )}
      </div>

      {snapPick === "timeline" ? (
        <div className="mt-2 min-w-0">
          <ReviewTimeline review={r} />
        </div>
      ) : (
      <div className="mt-2 min-w-0">
        {candles.length > 0 ? (
          <KlineChart
            candles={candles}
            priceDec={dec}
            costLines={costLines}
            markers={markers}
            intervalMs={INTERVAL_MS[interval]}
            chartKey={`review-${r.id}-${snapSide}-${interval}`}
          />
        ) : (
          <p className="py-6 text-center text-sm text-[var(--dim)]">
            {snapshot
              ? "这份快照的 K 线当时抓取失败，只有下方数据留存"
              : r.kind === "futures" && snapSide === "open"
                ? "开仓现场未留存（此仓开于复盘功能上线前），平仓现场已记录"
                : "暂无这份现场快照"}
          </p>
        )}
      </div>
      )}
      {snapPick !== "timeline" && candles.length > 0 && (
        <p className="num mt-1 text-[11px] text-[var(--dim)]">
          <span style={{ color: isLongSide ? PAL.up : PAL.down }}>
            {r.kind === "spot" ? "成交" : "开仓"} {fmtDateTime(r.openMs)} @ {fmtPrice(r.openPrice, dec)}
            {openInRange ? "" : "（不在本图范围）"}
          </span>
          {r.closeMs != null && r.closePrice != null && (
            <span style={{ color: isLongSide ? PAL.down : PAL.up }}>
              {"  ·  "}
              {r.status === "liquidated" ? "爆仓" : "平仓"} {fmtDateTime(r.closeMs)} @ {fmtPrice(r.closePrice, dec)}
              {closeInRange ? "" : "（不在本图范围）"}
            </span>
          )}
          {"  ·  点标记看详情"}
        </p>
      )}

      <div className="num mt-3 grid grid-cols-3 gap-x-3 gap-y-2.5 text-xs sm:grid-cols-5">
        <ReviewStat label={r.kind === "spot" ? "成交价" : "开仓价"} value={fmtPrice(r.openPrice, dec)} sub={fmtDateTime(r.openMs)} />
        {r.closePrice != null && (
          <ReviewStat
            label={r.status === "liquidated" ? "爆仓价" : "平仓价"}
            value={fmtPrice(r.closePrice, dec)}
            sub={r.closeMs != null ? fmtDateTime(r.closeMs) : undefined}
          />
        )}
        <ReviewStat label="数量" value={`${fmtQty(r.qty, r.qtyDec)} ${r.symbol}`} />
        {r.margin != null && (
          <ReviewStat label="保证金" value={`${fmtMoney(r.margin)} USDT`} />
        )}
        {r.closeMs != null && (
          <ReviewStat label="持仓时长" value={fmtDuration(r.closeMs - r.openMs)} />
        )}
        <ReviewStat
          label="开仓时净值"
          value={r.openEquity != null ? fmtMoney(r.openEquity) : "—"}
          sub={r.openPositionRatio != null ? `仓位占比 ${r.openPositionRatio.toFixed(2)}%` : undefined}
        />
        {r.closePrice != null && (
          <ReviewStat
            label="平仓时净值"
            value={r.closeEquity != null ? fmtMoney(r.closeEquity) : "—"}
            sub={r.closePositionRatio != null ? `仓位占比 ${r.closePositionRatio.toFixed(2)}%` : undefined}
          />
        )}
        <ReviewStat label="资金费率（开仓时）" value={fmtFundingRate(r.openFundingRate)} />
        {r.closePrice != null && (
          <ReviewStat label="资金费率（平仓时）" value={fmtFundingRate(r.closeFundingRate)} />
        )}
        <ReviewStat
          label={r.kind === "spot" ? "未平仓量（成交时）" : "未平仓量（开仓时）"}
          value={r.openOi != null ? fmtOi(r.openOi, r.symbol) : "—"}
          sub={
            r.openOi != null
              ? `≈ ${(r.openOi * r.openPrice).toLocaleString("en-US", { maximumFractionDigits: 0 })} USDT`
              : undefined
          }
        />
        {r.closePrice != null && (
          <ReviewStat
            label="未平仓量（平仓时）"
            value={r.closeOi != null ? fmtOi(r.closeOi, r.symbol) : "—"}
            sub={
              r.closeOi != null
                ? `≈ ${(r.closeOi * r.closePrice).toLocaleString("en-US", { maximumFractionDigits: 0 })} USDT`
                : undefined
            }
          />
        )}
        {r.openIndicators && (
          <ReviewStat
            label={r.kind === "spot" ? "指标（成交时）" : "指标（开仓时）"}
            value={`RSI14 ${r.openIndicators.rsi14 != null ? r.openIndicators.rsi14.toFixed(1) : "—"}`}
            sub={`MACD柱 ${fmtMacd(r.openIndicators.macdHist)} · 量比 ${r.openIndicators.volRatio != null ? r.openIndicators.volRatio.toFixed(2) : "—"}`}
          />
        )}
        {r.closePrice != null && r.closeIndicators && (
          <ReviewStat
            label="指标（平仓时）"
            value={`RSI14 ${r.closeIndicators.rsi14 != null ? r.closeIndicators.rsi14.toFixed(1) : "—"}`}
            sub={`MACD柱 ${fmtMacd(r.closeIndicators.macdHist)} · 量比 ${r.closeIndicators.volRatio != null ? r.closeIndicators.volRatio.toFixed(2) : "—"}`}
          />
        )}
        {r.kind === "futures" && (
          <>
            <ReviewStat
              label="最大浮盈"
              value={r.maxUpnl != null ? fmtSigned(r.maxUpnl) : "—"}
              color={r.maxUpnl != null ? pnlColor(r.maxUpnl) : undefined}
              sub={
                r.maxUpnlPrice != null
                  ? `@ ${fmtPrice(r.maxUpnlPrice, dec)}${r.maxUpnlMs != null ? ` · ${fmtDateTime(r.maxUpnlMs)}` : ""}`
                  : undefined
              }
            />
            <ReviewStat
              label="最大浮亏"
              value={r.minUpnl != null ? fmtSigned(r.minUpnl) : "—"}
              color={r.minUpnl != null ? pnlColor(r.minUpnl) : undefined}
              sub={
                r.minUpnlPrice != null
                  ? `@ ${fmtPrice(r.minUpnlPrice, dec)}${r.minUpnlMs != null ? ` · ${fmtDateTime(r.minUpnlMs)}` : ""}`
                  : undefined
              }
            />
          </>
        )}
        {r.grossPnl != null && (
          <ReviewStat label="毛盈亏" value={fmtSigned(r.grossPnl)} color={pnlColor(r.grossPnl)} />
        )}
        {r.kind === "futures" && (
          <ReviewStat
            label="资金费合计"
            value={fmtSigned(-r.fundingTotal)}
            color={pnlColor(-r.fundingTotal)}
          />
        )}
        {r.netPnl != null && (
          <ReviewStat label="净盈亏" value={`${fmtSigned(r.netPnl)} USDT`} color={pnlColor(r.netPnl)} />
        )}
      </div>
      {r.kind === "futures" && (
        <p className="mt-2 text-[11px] leading-relaxed text-[var(--dim)]">
          最大浮盈 / 浮亏按持仓期间每分钟 K 线极值跟踪（未扣手续费与资金费）；指标按 15
          分钟线计算，量比为最近一根已完成 15 分钟量 ÷ 前 20 根均量；未平仓量为交易所
          5 分钟序列映射到每分钟，历史取不到的时段留空不编造。
        </p>
      )}

      <ReviewNotes key={r.id} review={r} showToast={showToast} />
    </div>
  );
}

function ReviewSection({
  showToast,
}: {
  showToast: (kind: "ok" | "err", text: string) => void;
}) {
  const list = useQuery({
    queryKey: ["reviews"],
    queryFn: () => api.getReviews({}),
  });
  const [openId, setOpenId] = useState<number | null>(null);
  const reviews: ReviewSummary[] = list.data?.reviews ?? [];
  if (list.isPending) {
    return <p className="py-6 text-center text-sm text-[var(--dim)]">复盘记录加载中…</p>;
  }
  if (list.isError) {
    return (
      <p className="py-6 text-center text-sm" style={{ color: PAL.down }}>
        复盘记录加载失败，请稍后重试
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <p className="px-1 pb-1 text-xs leading-relaxed text-[var(--dim)]">
        每笔交易前后完整波动自动留存：开仓前 24 小时分钟线、持仓全程分钟线（带未平仓量 /
        资金费率 / 浮盈）、平仓后 4 小时 15 分钟线；快照含 32 根 15 分钟 K 线与 RSI /
        MACD / 量比。分钟线保留 90 天后降级为 15 分钟线永久存。点开一笔看完整时间轴，国际新闻复盘时按时间上网对照。
      </p>
      {reviews.length === 0 && (
        <p className="py-6 text-center text-sm text-[var(--dim)]">
          暂无复盘记录，下一笔成交起自动留存现场
        </p>
      )}
      {reviews.map((r) => {
        const st = reviewStatus(r.status);
        const isLongSide = r.side === "long" || r.side === "buy";
        const expanded = openId === r.id;
        return (
          <div
            key={r.id}
            className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface2)] px-3.5 py-3"
          >
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={`${r.symbol} ${reviewSideLabel(r)} 复盘详情`}
              onClick={() => setOpenId(expanded ? null : r.id)}
              className="w-full text-left"
            >
              <div className="flex flex-nowrap items-center justify-between gap-x-1.5">
                <div className="num flex min-w-0 flex-nowrap items-center gap-x-1.5">
                  <span className="whitespace-nowrap text-[15px] font-semibold">{r.symbol}/USDT</span>
                  <span
                    className="whitespace-nowrap text-xs font-medium"
                    style={{ color: isLongSide ? PAL.up : PAL.down }}
                  >
                    {reviewSideLabel(r)}
                  </span>
                  <span
                    className="whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                    style={{ color: st.color, border: `1px solid ${st.color}` }}
                  >
                    {st.label}
                  </span>
                </div>
                <span className="flex shrink-0 items-center gap-1.5">
                  {r.netPnl != null && (
                    <span
                      className="num text-[15px] font-bold"
                      style={{ color: pnlColor(r.netPnl) }}
                    >
                      {fmtSigned(r.netPnl)}
                    </span>
                  )}
                  <ChevronIcon open={expanded} />
                </span>
              </div>
              <div className="num mt-1.5 text-[13px] text-[var(--dim)]">
                价格 <span className="text-[var(--text)]">{fmtPrice(r.openPrice, r.priceDec)}</span>
                {r.closePrice != null ? (
                  <> → <span className="text-[var(--text)]">{fmtPrice(r.closePrice, r.priceDec)}</span></>
                ) : null}
              </div>
              <div className="num mt-1 flex flex-wrap gap-x-3 text-[11px] text-[var(--faint)]">
                <span>
                  {fmtDateTime(r.openMs)}
                  {r.closeMs != null ? ` → ${fmtDateTime(r.closeMs)}` : ""}
                </span>
                {r.kind === "futures" && r.maxUpnl != null && (
                  <span>
                    最大浮盈{" "}
                    <span style={{ color: pnlColor(r.maxUpnl) }}>
                      {fmtSigned(r.maxUpnl)}
                    </span>
                  </span>
                )}
                {r.kind === "futures" && r.minUpnl != null && (
                  <span>
                    最大浮亏{" "}
                    <span style={{ color: pnlColor(r.minUpnl) }}>
                      {fmtSigned(r.minUpnl)}
                    </span>
                  </span>
                )}
                {r.hasReason && <span style={{ color: PAL.accent }}>已写开仓理由</span>}
                {r.hasNote && <span style={{ color: PAL.accent }}>已写复盘笔记</span>}
                {!expanded && <span>点开看现场 K 线</span>}
              </div>
            </button>
            {expanded && <ReviewDetailView id={r.id} showToast={showToast} />}
          </div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------ bottom tabs

function orderStatus(status: string): { label: string; color: string } {
  switch (status) {
    case "pending": return { label: "挂单中", color: PAL.warn };
    case "filled": return { label: "已成交", color: PAL.up };
    case "cancelled": return { label: "已撤销", color: PAL.dim };
    case "liquidated": return { label: "已爆仓", color: PAL.down };
    default: return { label: status, color: PAL.dim };
  }
}
const BILL_KIND: Record<string, string> = {
  spot_trade: "现货交易",
  futures_open: "合约开仓",
  futures_close: "合约平仓",
  liquidation: "爆仓强平",
  funding: "资金费",
};

function sideLabel(o: { market: string; side: string }): string {
  if (o.market === "spot") return o.side === "buy" ? "买入" : "卖出";
  return o.side === "long" ? "做多" : "做空";
}

type RecordTab = "positions" | "pending" | "orders" | "bills" | "reviews" | "history";

function fmtTriggerLog(log: unknown): string {
  if (typeof log === "string") return log;
  if (log && typeof log === "object") {
    const o = log as Record<string, unknown>;
    const msg = typeof o.message === "string" ? o.message : typeof o.text === "string" ? o.text : typeof o.note === "string" ? o.note : "";
    const at = typeof o.at === "number" ? o.at : typeof o.time === "number" ? o.time : typeof o.t === "number" ? o.t : null;
    const est = typeof o.estNetPnl === "number" ? ` · 预估净盈利 ${fmtSigned(o.estNetPnl)}` : "";
    return `${at ? `${fmtDateTime(at)} ` : ""}${msg || JSON.stringify(o)}${est}`;
  }
  return String(log);
}

/** 盈利触发自动全平规则卡 (v0.6.0): set/cancel a net-profit target for
 *  one futures position; server checks and full-closes on trigger.
 *  Status (last check / estimated net / quote age / logs) rides along
 *  on the refresh response as profitTriggers[]. Server errors toast
 *  and never crash the card. */
function ProfitTriggerCard({
  position, trigger, showToast,
}: {
  position: Position;
  trigger?: ProfitTrigger;
  showToast: (kind: "ok" | "err", text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [target, setTarget] = useState(trigger ? String(trigger.targetNetUsdt) : "");
  useEffect(() => {
    if (trigger) setTarget(String(trigger.targetNetUsdt));
  }, [trigger?.targetNetUsdt]);
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["state"] });
  const setMut = useMutation({
    mutationFn: (v: number) => setProfitTrigger(position.id, v),
    onSuccess: (r) => {
      showToast("ok", r.message ?? `已挂盈利全平规则：净盈利 ≥ ${target} USDT 时整仓全平`);
      invalidate();
    },
    onError: (e) =>
      showToast("err", `规则设置失败：${e instanceof Error ? e.message : String(e)}`),
  });
  const cancelMut = useMutation({
    mutationFn: () => cancelProfitTrigger(position.id, trigger?.id),
    onSuccess: (r) => {
      showToast("ok", r.message ?? "已取消盈利全平规则");
      invalidate();
    },
    onError: (e) =>
      showToast("err", `取消规则失败：${e instanceof Error ? e.message : String(e)}`),
  });
  const busy = setMut.isPending || cancelMut.isPending;
  const logs = trigger?.logs ?? [];
  return (
    <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--track)] px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[13px] font-semibold">
          盈利触发自动全平
          {trigger ? (
            <span className="ml-2 rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: PAL.upSoft, color: PAL.up }}>
              {trigger.status === "triggered" ? "已触发全平" : trigger.status === "cancelled" ? "已取消" : "生效中"} · 净盈利 ≥ {fmtMoney(trigger.targetNetUsdt)} USDT
              {trigger.triggerPrice != null ? ` · 触发价约 ${fmtMoney(trigger.triggerPrice)}` : ""}
            </span>
          ) : (
            <span className="ml-2 text-[11px] font-normal text-[var(--dim)]">未设置</span>
          )}
        </span>
      </div>
      <div className="mt-2 flex gap-2">
        <label className="sr-only" htmlFor={`pt-${position.id}`}>净盈利目标 (USDT)</label>
        <input
          id={`pt-${position.id}`}
          className={inputCls}
          inputMode="decimal"
          placeholder="净盈利目标 USDT，如 300"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            const v = Number(target);
            if (!(v > 0)) return showToast("err", "请填写大于 0 的净盈利目标 (USDT)");
            setMut.mutate(v);
          }}
          className="min-h-[44px] shrink-0 rounded-full px-4 text-sm font-bold transition-all active:scale-[0.98] disabled:opacity-40"
          style={{ background: PAL.up, color: PAL.onUp }}
        >
          {setMut.isPending ? "挂单中…" : trigger ? "更新规则" : "挂规则"}
        </button>
        {trigger && (
          <button
            type="button"
            disabled={busy}
            onClick={() => cancelMut.mutate()}
            className="min-h-[44px] shrink-0 rounded-full border border-[var(--border)] px-4 text-sm transition-all active:scale-[0.98] disabled:opacity-40"
          >
            {cancelMut.isPending ? "取消中…" : "取消规则"}
          </button>
        )}
      </div>
      {trigger && (
        <div className="num mt-2 space-y-1 text-[12px] text-[var(--dim)]">
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <span>上次检查 <span className="text-[var(--text)]">{trigger.lastCheckAt ? fmtDateTime(trigger.lastCheckAt) : "—"}</span></span>
            <span>预估净盈利{" "}
              <span style={{ color: trigger.lastEstimatedNet != null ? pnlColor(trigger.lastEstimatedNet) : undefined }}>
                {trigger.lastEstimatedNet != null ? `${fmtSigned(trigger.lastEstimatedNet)} USDT` : "—"}
              </span>
            </span>
            <span>行情年龄 <span className="text-[var(--text)]">{trigger.quoteAgeMs != null ? `${(trigger.quoteAgeMs / 1000).toFixed(1)} 秒` : "—"}</span></span>
          </div>
          {logs.length > 0 && (
            <ul className="max-h-28 space-y-0.5 overflow-y-auto border-t border-[var(--border)] pt-1.5 text-[11px] leading-relaxed">
              {[...logs].slice(-6).reverse().map((log, i) => (
                <li key={i} className="money-wrap">{fmtTriggerLog(log)}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--faint)]">
        服务端按最新行情估算净盈利（含平仓手续费），达到目标后整仓全平；检查节奏以服务端日志为准。
      </p>
    </div>
  );
}

// One tabbed records card, mounted twice in UI 2.0: 资产页 takes
// 持仓/挂单, 记录页 takes 订单/账单/复盘/历史. Same rendering as before.
function BottomTabs({
  state,
  tabKeys,
  onClosePosition,
  onCancelOrder,
  cancellingId,
  closingId,
  profitTriggers,
  showToast,
}: {
  state: State;
  tabKeys: RecordTab[];
  onClosePosition: (p: Position) => void;
  onCancelOrder: (id: number) => void;
  cancellingId: number | null;
  closingId?: number | null;
  profitTriggers?: ProfitTrigger[];
  showToast: (kind: "ok" | "err", text: string) => void;
}) {
  const [tab, setTab] = useState<RecordTab>(tabKeys[0] ?? "positions");
  const [partialId, setPartialId] = useState<number | null>(null);
  const [partialPct, setPartialPct] = useState(50);
  const tap = useTapGuard();
  const queryClient = useQueryClient();
  const partialMut = useMutation({
    mutationFn: (args: { id: number; ratio: number }) =>
      closePositionPartial(args.id, args.ratio),
    onSuccess: (r) => {
      showToast("ok", r.message ?? "部分平仓已成交");
      setPartialId(null);
      queryClient.invalidateQueries({ queryKey: ["state"] });
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
    },
    onError: (e) =>
      showToast("err", `部分平仓未执行：${e instanceof Error ? e.message : String(e)}`),
  });
  const [openHistoryId, setOpenHistoryId] = useState<number | null>(null);
  const pending = state.orders.filter((o) => o.status === "pending");
  const tickerOf = (s: string) => state.tickers.find((t) => t.symbol === s);
  const allTabs: { key: RecordTab; label: string }[] = [
    { key: "positions", label: `持仓 (${state.positions.length + state.holdings.length})` },
    { key: "pending", label: `挂单 (${pending.length})` },
    { key: "orders", label: "订单" },
    { key: "bills", label: "账单" },
    { key: "reviews", label: "复盘" },
    { key: "history", label: "历史" },
  ];
  const tabs = allTabs.filter((t) => tabKeys.includes(t.key));
  return (
    <section className="card mt-4 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-2.5 sm:p-3">
      <div
        className="flex gap-1 overflow-x-auto rounded-full bg-[var(--track)] p-1"
        role="tablist"
        aria-label="持仓与记录"
      >
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`min-h-[36px] flex-1 whitespace-nowrap rounded-full border px-1 text-[13px] transition-[background-color,border-color,color,transform] duration-200 active:scale-[0.98] sm:px-3 ${tab === t.key ? "font-semibold" : "font-medium"}`}
            style={{
              background: tab === t.key ? "var(--sel-bg)" : "transparent",
              borderColor: tab === t.key ? "var(--sel-border)" : "transparent",
              color: tab === t.key ? "var(--sel-text)" : "var(--dim)",
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div key={tab} className="fade-slide p-1.5 pt-3 sm:p-2 sm:pt-3">
        {tab === "positions" && (
          <div className="space-y-3">
            {state.positions.length === 0 && state.holdings.length === 0 && (
              <div className="flex flex-col items-center px-4 py-12 text-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-full border border-[var(--border)] text-[var(--faint)]">
                  <EmptyPositionIcon />
                </span>
                <p className="mt-3.5 text-sm font-medium text-[var(--dim)]">暂无持仓</p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--faint)]">
                  去「交易」页下第一单，持仓会显示在这里
                </p>
              </div>
            )}
            {state.positions.map((p) => {
              const tk = tickerOf(p.symbol);
              const dec = tk?.priceDec ?? 2;
              const ratioColor =
                p.marginRatioPct <= 1.5 ? PAL.down : p.marginRatioPct <= 5 ? PAL.warn : "var(--dim)";
              return (
                <article
                  key={p.id}
                  className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface2)] p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <CoinIcon symbol={p.symbol} />
                      <span className="text-[15px] font-semibold">{p.symbol} {SYMBOL_META[p.symbol]?.name ?? ""}/USDT 永续</span>
                      <span
                        className="rounded-full px-2 py-0.5 text-xs font-semibold"
                        style={{
                          background: p.side === "long" ? PAL.up : PAL.down,
                          color: p.side === "long" ? PAL.onUp : "#ffffff",
                        }}
                      >
                        {p.side === "long" ? "多" : "空"} {p.leverage}×
                      </span>
                      {p.marginRatioPct <= 5 && (
                        <span className="text-xs font-medium" style={{ color: ratioColor }}>
                          {p.marginRatioPct <= 1.5 ? "⚠ 临近爆仓" : "⚠ 保证金率偏低"}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="num mt-2 grid grid-cols-3 gap-x-3 gap-y-1.5 text-xs [&>span]:min-w-0 [&_span]:break-all sm:grid-cols-5">
                    <span className="text-[var(--dim)]">开仓价<br /><span className="text-[13px] text-[var(--text)]">{fmtPrice(p.entryPrice, dec)}</span></span>
                    <span className="text-[var(--dim)]">最新价<br /><span className="text-[13px] text-[var(--text)]">{fmtPrice(p.price, dec)}</span></span>
                    <span className="text-[var(--dim)]">数量<br /><span className="text-[13px] text-[var(--text)]">{fmtQty(p.qty, tk?.qtyDec ?? 4)}</span></span>
                    <span className="text-[var(--dim)]">保证金<br /><span className="text-[13px] text-[var(--text)]">{fmtMoney(p.margin)}</span></span>
                    <span className="text-[var(--dim)]">未实现盈亏<br /><span className="text-[13px]" style={{ color: pnlColor(p.upnl) }}>{fmtSigned(p.upnl)} ({fmtPct(p.upnlPct)})</span></span>
                    <span className="text-[var(--dim)]">预估爆仓价<br /><span className="text-[13px]" style={{ color: PAL.warn }}>{fmtPrice(p.liqPrice, dec)}</span></span>
                    <span className="text-[var(--dim)]">保证金率<br /><span className="text-[13px]" style={{ color: ratioColor }}>{p.marginRatioPct.toFixed(2)}%</span></span>
                    <span className="text-[var(--dim)]">已结资金费<br /><span className="text-[13px] text-[var(--text)]">{fmtSigned(-p.fundingPaid)}</span></span>
                  </div>
                  <button
                    type="button"
                    disabled={closingId === p.id}
                    onPointerDown={tap.onPointerDown}
                    onClick={tap.guard(() => onClosePosition(p))}
                    aria-label={`一键全平 ${p.symbol} ${p.side === "long" ? "多" : "空"} ${p.leverage}倍整仓`}
                    className="mt-3 min-h-[52px] w-full rounded-full text-base font-bold tracking-wide text-white shadow-lg transition-all active:scale-[0.98] disabled:opacity-40"
                    style={{ background: PAL.down, boxShadow: "0 6px 22px rgba(255,77,109,0.35)" }}
                  >
                    {closingId === p.id ? "全平中…" : "一键全平 · 整仓平仓"}
                  </button>
                  <div className="mt-1.5 text-right">
                    <button
                      type="button"
                      aria-expanded={partialId === p.id}
                      onClick={() => { setPartialId(partialId === p.id ? null : p.id); setPartialPct(50); }}
                      className="min-h-[30px] rounded-full px-2 text-[12px] text-[var(--dim)] underline-offset-2 transition-all hover:text-[var(--text)] active:scale-[0.98]"
                    >
                      部分平仓 {partialId === p.id ? "▴" : "▸"}
                    </button>
                  </div>
                  {partialId === p.id && (
                    <div className="fade-slide rounded-[var(--radius)] border border-[var(--border)] bg-[var(--track)] px-3.5 py-3">
                      <AmountSlider label="部分平仓比例" pct={partialPct} onPct={(f) => setPartialPct(Math.round(f * 100))} />
                      <button
                        type="button"
                        disabled={partialMut.isPending || partialPct <= 0 || partialPct >= 100}
                        onPointerDown={tap.onPointerDown}
                        onClick={tap.guard(() => partialMut.mutate({ id: p.id, ratio: partialPct / 100 }))}
                        className="mt-1 min-h-[40px] w-full rounded-full border text-sm font-semibold transition-all active:scale-[0.98] disabled:opacity-40"
                        style={{ borderColor: PAL.down, color: PAL.down }}
                      >
                        {partialMut.isPending ? "部分平仓中…" : `部分平仓 ${partialPct}%`}
                      </button>
                      <p className="mt-1 text-[11px] text-[var(--faint)]">整仓退出请用上方一键全平；部分平仓为小入口。</p>
                    </div>
                  )}
                  <ProfitTriggerCard
                    position={p}
                    trigger={profitTriggers?.find((t) => t.positionId === p.id)}
                    showToast={showToast}
                  />
                </article>
              );
            })}
            {state.holdings.map((h) => {
              const tk = tickerOf(h.symbol);
              const dec = tk?.priceDec ?? 2;
              return (
                <article
                  key={h.symbol}
                  className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface2)] p-3.5"
                >
                  <div className="flex items-center gap-2">
                    <CoinIcon symbol={h.symbol} />
                    <span className="text-[15px] font-semibold">{h.symbol} {SYMBOL_META[h.symbol]?.name ?? ""}/USDT 现货</span>
                  </div>
                  <div className="num mt-2 grid grid-cols-3 gap-x-3 gap-y-1.5 text-xs [&>span]:min-w-0 [&_span]:break-all sm:grid-cols-5">
                    <span className="text-[var(--dim)]">持仓数量<br /><span className="text-[13px] text-[var(--text)]">{fmtQty(h.qty, tk?.qtyDec ?? 4)}</span></span>
                    <span className="text-[var(--dim)]">成本价<br /><span className="text-[13px] text-[var(--text)]">{fmtPrice(h.avgCost, dec)}</span></span>
                    <span className="text-[var(--dim)]">最新价<br /><span className="text-[13px] text-[var(--text)]">{fmtPrice(h.price, dec)}</span></span>
                    <span className="text-[var(--dim)]">市值<br /><span className="text-[13px] text-[var(--text)]">{fmtMoney(h.value)}</span></span>
                    <span className="text-[var(--dim)]">浮动盈亏<br /><span className="text-[13px]" style={{ color: pnlColor(h.pnl) }}>{fmtSigned(h.pnl)} ({fmtPct(h.pnlPct)})</span></span>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {tab === "pending" && (
          <div className="space-y-2">
            {pending.length === 0 && (
              <p className="py-6 text-center text-sm text-[var(--dim)]">暂无挂单</p>
            )}
            {pending.map((o) => {
              const tk = tickerOf(o.symbol);
              const dec = tk?.priceDec ?? 2;
              return (
                <div
                  key={o.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface2)] px-3.5 py-3"
                >
                  <div className="num text-sm">
                    <span className="font-medium">{o.symbol}/USDT</span>{" "}
                    <span style={{ color: o.side === "buy" || o.side === "long" ? PAL.up : PAL.down }}>
                      {o.market === "spot" ? "现货" : "合约"} {sideLabel(o)}
                      {o.leverage ? ` ${o.leverage}×` : ""}
                    </span>{" "}
                    <span className="text-[var(--dim)]">
                      限价 {o.limitPrice != null ? fmtPrice(o.limitPrice, dec) : "—"} · 数量 {fmtQty(o.qty, tk?.qtyDec ?? 4)} · {fmtDateTime(o.createdMs)}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={cancellingId === o.id}
                    onClick={() => onCancelOrder(o.id)}
                    className="min-h-[36px] rounded-full border border-[var(--border)] px-4 text-sm transition-all hover:border-[var(--down)] hover:text-[var(--down)] active:scale-[0.98] disabled:opacity-50"
                  >
                    {cancellingId === o.id ? "撤销中…" : "撤销"}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {tab === "orders" && (
          <div className="space-y-2">
            {state.orders.length === 0 && (
              <p className="py-6 text-center text-sm text-[var(--dim)]">暂无订单记录</p>
            )}
            {state.orders.map((o) => {
              const st = orderStatus(o.status);
              const tk = tickerOf(o.symbol);
              const dec = tk?.priceDec ?? 2;
              const shownPrice = o.fillPrice ?? o.limitPrice;
              return (
                <div
                  key={o.id}
                  className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface2)] px-3.5 py-3"
                >
                  {/* tier 1: identity + status + net PnL, the loudest line */}
                  <div className="flex flex-nowrap items-center justify-between gap-x-1.5">
                    <div className="num flex min-w-0 flex-nowrap items-center gap-x-1.5">
                      <span className="whitespace-nowrap text-[15px] font-semibold">{o.symbol}/USDT</span>
                      <span
                        className="whitespace-nowrap text-xs font-medium"
                        style={{ color: o.side === "buy" || o.side === "long" ? PAL.up : PAL.down }}
                      >
                        {o.market === "spot" ? "现货" : "合约"} {sideLabel(o)}
                        {o.leverage ? ` ${o.leverage}×` : ""}
                      </span>
                      <span className="whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-semibold" style={{ color: st.color, border: `1px solid ${st.color}` }}>
                        {st.label}
                      </span>
                    </div>
                    {o.netPnl != null && (
                      <span
                        className="num money-wrap min-w-0 text-right text-[15px] font-bold"
                        style={{ color: pnlColor(o.netPnl) }}
                        title="净盈亏"
                        aria-label={`净盈亏 ${fmtSigned(o.netPnl)}`}
                      >
                        {fmtSigned(o.netPnl)}
                      </span>
                    )}
                  </div>
                  {/* tier 2: price / qty / amount */}
                  <div className="num mt-1.5 text-[13px] text-[var(--dim)]">
                    {shownPrice != null ? <>价格 <span className="text-[var(--text)]">{fmtPrice(shownPrice, dec)}</span> · </> : ""}
                    数量 <span className="text-[var(--text)]">{fmtQty(o.qty, tk?.qtyDec ?? 4)}</span>
                    {" · "}金额 <span className="text-[var(--text)]">{fmtMoney(o.amountUsdt)} USDT</span>
                    {" · "}{o.type === "market" ? "市价" : "限价"}
                    {o.note ? ` · ${o.note}` : ""}
                  </div>
                  {/* tier 3: fee + time, quietest */}
                  <div className="num mt-1 text-[11px] text-[var(--faint)]">
                    手续费 {fmtMoney(o.fee)} · {fmtDateTime(o.filledMs ?? o.createdMs)}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {tab === "bills" && (
          <div className="space-y-2">
            {state.bills.length === 0 && (
              <p className="py-6 text-center text-sm text-[var(--dim)]">暂无账单，完成第一笔交易后这里会逐项列明</p>
            )}
            {state.bills.map((b) => (
              <div
                key={b.id}
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface2)] px-3.5 py-3"
              >
                {/* tier 1: kind + description + net, loudest */}
                <div className="flex flex-nowrap items-center justify-between gap-x-2">
                  <span className="rounded-full bg-[var(--track)] px-2 py-0.5 text-[11px] font-semibold text-[var(--dim)]">
                    {BILL_KIND[b.kind] ?? b.kind}
                  </span>
                  <span className="num money-wrap min-w-0 text-right text-[15px] font-bold" style={{ color: pnlColor(b.net) }}>
                    {fmtSigned(b.net)}
                    <span className="ml-0.5 text-[9px] font-medium text-[var(--faint)]">USDT 净额</span>
                  </span>
                </div>
                {/* tier 2: description + gross / slippage / funding split */}
                <div className="num mt-1.5 text-[13px] font-medium">{b.description}</div>
                <div className="num mt-1 flex flex-wrap gap-x-3 text-[13px] text-[var(--dim)]">
                  <span>毛盈亏 <span style={{ color: pnlColor(b.grossPnl) }}>{fmtSigned(b.grossPnl)}</span></span>
                  <span>滑点 <span className="text-[var(--text)]">-{fmtMoney(b.slippage)}</span></span>
                  <span>资金费 <span style={{ color: pnlColor(-b.funding) }}>{fmtSigned(-b.funding)}</span></span>
                </div>
                {/* tier 3: fee + time, quietest */}
                <div className="num mt-1 text-[11px] text-[var(--faint)]">
                  手续费 -{fmtMoney(b.fee)} · {fmtDateTime(b.createdMs)}
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === "reviews" && <ReviewSection showToast={showToast} />}

        {tab === "history" && (
          <div className="space-y-2">
            {state.history.length === 0 && (
              <p className="py-6 text-center text-sm text-[var(--dim)]">暂无历史战绩，重置账户后上一轮成绩会存到这里</p>
            )}
            {state.history.map((h, i) => (
              <div
                key={h.id}
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface2)] px-3.5 py-3"
              >
                <div className="num flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-sm">
                  <span className="shrink-0 font-semibold">第 {state.history.length - i} 轮</span>
                  <span className="money-wrap min-w-0 text-right text-[15px] font-bold" style={{ color: pnlColor(h.totalPnl) }}>
                    {fmtSigned(h.totalPnl)}
                    <span className="ml-1 text-[10px] font-medium text-[var(--faint)]">总盈亏</span>
                  </span>
                </div>
                <div className="num mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[13px] text-[var(--dim)]">
                  <span>
                    最终净值 <span className="money-wrap text-[var(--text)]">{fmtMoney(h.finalEquity)}</span>
                    {" · "}交易 {h.tradeCount} 笔 · 爆仓 {h.liquidationCount} 次
                  </span>
                  {h.equityCurve.length >= 2 && (
                    <button
                      type="button"
                      aria-expanded={openHistoryId === h.id}
                      aria-label={`第 ${state.history.length - i} 轮资产曲线`}
                      onClick={() =>
                        setOpenHistoryId(openHistoryId === h.id ? null : h.id)
                      }
                      className="min-h-[30px] rounded-full border border-[var(--border)] px-3 text-xs font-medium text-[var(--dim)] transition-all active:scale-[0.98]"
                    >
                      {openHistoryId === h.id ? "收起曲线" : "资产曲线"}
                    </button>
                  )}
                </div>
                <div className="num mt-1 text-[11px] text-[var(--faint)]">
                  {fmtDateTime(h.startedMs)} → {fmtDateTime(h.endedMs)}
                </div>
                {openHistoryId === h.id && h.equityCurve.length >= 2 && (
                  <div className="fade-slide mt-3 border-t border-[var(--border)] pt-3">
                    <EquityChart
                      curve={h.equityCurve}
                      liveEquity={h.finalEquity}
                      liveMs={h.endedMs}
                      archived
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------- app

type PriceAlert = {
  id: string;
  symbol: string;
  target: number;
  dir: "above" | "below";
  createdMs: number;
  triggeredMs: number | null;
};

function loadAlerts(): PriceAlert[] {
  const raw = loadPref("sim-alerts");
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (a): a is PriceAlert =>
      typeof a === "object" && a !== null &&
      typeof (a as PriceAlert).id === "string" &&
      typeof (a as PriceAlert).symbol === "string" &&
      typeof (a as PriceAlert).target === "number" &&
      ((a as PriceAlert).dir === "above" || (a as PriceAlert).dir === "below"),
  );
}


function ToggleChip({
  label,
  desc,
  on,
  onToggle,
}: {
  label: string;
  desc: string;
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`${label} ${desc}，${on ? "已开启" : "已关闭"}`}
      onClick={onToggle}
      className="flex min-h-[48px] items-center justify-between gap-2 rounded-[var(--radius)] border px-3 py-2 text-left transition-all active:scale-[0.98]"
      style={{
        borderColor: on ? PAL.accentBorder : "var(--border)",
        background: on ? PAL.accentSoft : "var(--surface2)",
      }}
    >
      <span>
        <span
          className="block text-sm font-semibold"
          style={{ color: on ? PAL.accent : "var(--text)" }}
        >
          {label}
        </span>
        <span className="block text-[11px] text-[var(--dim)]">{desc}</span>
      </span>
      <span
        aria-hidden
        className="relative h-[22px] w-[38px] shrink-0 rounded-full transition-colors"
        style={{ background: on ? PAL.accent : "var(--track2)" }}
      >
        <span
          className="absolute top-[3px] h-[16px] w-[16px] rounded-full bg-white transition-all"
          style={{ left: on ? 19 : 3 }}
        />
      </span>
    </button>
  );
}

function IndicatorPanel({
  settings,
  onChange,
  onClose,
}: {
  settings: ChartSettings;
  onChange: (s: ChartSettings) => void;
  onClose: () => void;
}) {
  const toggle = (key: keyof ChartSettings) =>
    onChange({ ...settings, [key]: !settings[key] });
  const sections: {
    title: string;
    items: { key: keyof ChartSettings; label: string; desc: string }[];
  }[] = [
    {
      title: "主图指标",
      items: [
        { key: "ma", label: "MA", desc: "MA7 / MA25 均线" },
        { key: "ema", label: "EMA", desc: "EMA12 / EMA26" },
        { key: "boll", label: "BOLL", desc: "布林带 (20, 2)" },
      ],
    },
    {
      title: "副图指标",
      items: [
        { key: "vol", label: "VOL", desc: "成交量" },
        { key: "macd", label: "MACD", desc: "(12, 26, 9)" },
        { key: "rsi", label: "RSI", desc: "RSI14 强弱" },
        { key: "kdj", label: "KDJ", desc: "(9, 3, 3)" },
      ],
    },
    {
      title: "图表设置",
      items: [
        { key: "priceLine", label: "最新价格线", desc: "虚线 + 右侧价格标签" },
        { key: "costLine", label: "持仓成本线", desc: "开仓价 / 现货成本" },
      ],
    },
  ];
  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/70 p-3 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="指标与图表设置"
      onClick={onClose}
    >
      <div
        className="sheet-up max-h-[86dvh] w-full max-w-md overflow-y-auto rounded-[22px] border border-[var(--border)] bg-[var(--surface)] p-5 pb-safe"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">指标与图表设置</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭指标设置"
            className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)] transition-all active:scale-[0.98]"
          >
            <CloseIcon />
          </button>
        </div>
        {sections.map((sec) => (
          <div key={sec.title} className="mt-4">
            <div className="mb-2 text-xs font-medium text-[var(--dim)]">
              {sec.title}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {sec.items.map((it) => (
                <ToggleChip
                  key={it.key}
                  label={it.label}
                  desc={it.desc}
                  on={settings[it.key]}
                  onToggle={() => toggle(it.key)}
                />
              ))}
            </div>
          </div>
        ))}
        <p className="mt-4 text-[11px] leading-relaxed text-[var(--dim)]">
          默认只开 MA + VOL，避免图表拥挤。指标按当前周期 K 线实时计算，切换周期自动同步。
        </p>
      </div>
    </div>
  );
}

function AlertsPanel({
  symbol,
  price,
  priceDec,
  alerts,
  priceDecFor,
  onAdd,
  onDelete,
  onRearm,
  onClose,
}: {
  symbol: string;
  price: number | undefined;
  priceDec: number;
  alerts: PriceAlert[];
  priceDecFor: (symbol: string) => number;
  onAdd: (target: number) => void;
  onDelete: (id: string) => void;
  onRearm: (id: string) => void;
  onClose: () => void;
}) {
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const target = Number(input);
  const valid = input.trim() !== "" && Number.isFinite(target) && target > 0;
  const dir =
    valid && price != null ? (target >= price ? "above" : "below") : null;
  const submit = () => {
    if (!valid) {
      setError("请输入大于 0 的目标价格");
      return;
    }
    if (price != null && Math.abs(target - price) / price < 0.0001) {
      setError("目标价与现价太接近，换个价格");
      return;
    }
    setError("");
    setInput("");
    onAdd(target);
  };
  const quick = (pct: number) => {
    if (price == null) return;
    setInput(String(Number((price * (1 + pct)).toFixed(priceDec))));
    setError("");
  };
  const sorted = [...alerts].sort((a, b) => {
    const aDone = a.triggeredMs != null ? 1 : 0;
    const bDone = b.triggeredMs != null ? 1 : 0;
    return aDone - bDone || b.createdMs - a.createdMs;
  });
  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/70 p-3 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="价格提醒"
      onClick={onClose}
    >
      <div
        className="sheet-up max-h-[86dvh] w-full max-w-md overflow-y-auto rounded-[22px] border border-[var(--border)] bg-[var(--surface)] p-5 pb-safe"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">价格提醒</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭价格提醒"
            className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)] transition-all active:scale-[0.98]"
          >
            <CloseIcon />
          </button>
        </div>
        <p className="num mt-2 text-sm text-[var(--dim)]">
          {symbol}/USDT 现价{" "}
          <span className="text-[var(--text)]">
            {price != null ? fmtPrice(price, priceDec) : "—"}
          </span>
          ，到价后在应用内弹窗提醒。
        </p>
        <div className="mt-3 flex gap-2">
          <input
            value={input}
            onChange={(e) => {
              setInput(e.target.value.replace(/[^0-9.]/g, ""));
              setError("");
            }}
            inputMode="decimal"
            placeholder="目标价格"
            aria-label={`${symbol} 目标价格`}
            className="num min-h-[44px] min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--track)] px-4 text-sm text-[var(--text)] outline-none focus:border-[var(--accent)]"
          />
          <button
            type="button"
            onClick={submit}
            className="min-h-[44px] shrink-0 rounded-full px-5 text-sm font-semibold transition-all active:scale-[0.98]"
            style={{ background: PAL.accent, color: PAL.onAccent }}
          >
            添加提醒
          </button>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {[
            { label: "-5%", pct: -0.05 },
            { label: "-3%", pct: -0.03 },
            { label: "-1%", pct: -0.01 },
            { label: "+1%", pct: 0.01 },
            { label: "+3%", pct: 0.03 },
            { label: "+5%", pct: 0.05 },
          ].map((q) => (
            <button
              key={q.label}
              type="button"
              onClick={() => quick(q.pct)}
              aria-label={`目标价设为现价 ${q.label}`}
              className="num min-h-[32px] rounded-full border border-[var(--border)] px-3 text-xs text-[var(--dim)] transition-all active:scale-[0.98]"
              style={{ color: q.pct > 0 ? PAL.up : PAL.down }}
            >
              {q.label}
            </button>
          ))}
          {dir && (
            <span className="num ml-auto self-center text-xs text-[var(--dim)]">
              {symbol} {dir === "above" ? "涨到" : "跌到"}{" "}
              {fmtPrice(target, priceDec)} 时提醒
            </span>
          )}
        </div>
        {error && (
          <p className="mt-2 text-xs" style={{ color: PAL.down }} role="alert">
            {error}
          </p>
        )}
        <div className="mt-4 border-t border-[var(--border)] pt-3">
          {sorted.length === 0 ? (
            <p className="py-3 text-center text-sm text-[var(--dim)]">
              还没有提醒，设一个目标价试试
            </p>
          ) : (
            <ul className="space-y-2">
              {sorted.map((a) => {
                const done = a.triggeredMs != null;
                return (
                  <li
                    key={a.id}
                    className="num flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface2)] px-3 py-2.5 text-sm"
                    style={{ opacity: done ? 0.55 : 1 }}
                  >
                    <span className="font-semibold">{a.symbol}</span>
                    <span style={{ color: a.dir === "above" ? PAL.up : PAL.down }}>
                      {a.dir === "above" ? "涨到" : "跌到"}{" "}
                      {fmtPrice(a.target, priceDecFor(a.symbol))}
                    </span>
                    <span className="ml-auto text-[11px] text-[var(--dim)]">
                      {done
                        ? `已触发 ${fmtDateTime(a.triggeredMs ?? a.createdMs)}`
                        : "生效中"}
                    </span>
                    {done && (
                      <button
                        type="button"
                        onClick={() => onRearm(a.id)}
                        aria-label={`重新启用 ${a.symbol} ${fmtPrice(a.target, priceDecFor(a.symbol))} 提醒`}
                        className="min-h-[32px] shrink-0 rounded-full border border-[var(--border)] px-2.5 text-[11px] text-[var(--dim)] transition-all active:scale-[0.98]"
                      >
                        重新启用
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDelete(a.id)}
                      aria-label={`删除 ${a.symbol} ${fmtPrice(a.target, priceDecFor(a.symbol))} 提醒`}
                      className="flex min-h-[32px] min-w-[32px] shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)] transition-all active:scale-[0.98]"
                    >
                      <CloseIcon />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------- UI 2.0 shell
//
// Five bottom tabs （首页/行情/交易/资产/记录）. All five pages stay
// mounted (hidden ones display:none) so switching never loses the
// chart viewport, order-form input, sub-tab or scroll of components;
// symbol + period live in App and are shared across pages.

type Page = "home" | "market" | "trade" | "assets" | "records";

function NavIcon({ page }: { page: Page }) {
  const common = {
    width: 21, height: 21, viewBox: "0 0 24 24", fill: "none",
    stroke: "currentColor", strokeWidth: 1.9,
    strokeLinecap: "round" as const, strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (page) {
    case "home":
      return (<svg {...common}><path d="m3 10.5 9-7.5 9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M9.5 21v-6h5v6" /></svg>);
    case "market":
      return (<svg {...common}><path d="M3 3v18h18" /><path d="m7 14 4-4 3 3 5-6" /></svg>);
    case "trade":
      return (<svg {...common}><path d="M7 4 3.5 7.5 7 11" /><path d="M3.5 7.5H17" /><path d="m17 13 3.5 3.5L17 20" /><path d="M20.5 16.5H7" /></svg>);
    case "assets":
      return (<svg {...common}><path d="M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" /><path d="M16 12.5h.01" strokeWidth={2.6} /></svg>);
    case "records":
      return (<svg {...common}><path d="M6 3h12v18l-2-1.6L14 21l-2-1.6L10 21l-2-1.6L6 21Z" /><path d="M9 8h6M9 12h6" /></svg>);
  }
}

// Horizontally scrollable symbol cards (native overflow-x, fixed-width
// cards, hidden scrollbar) — shared by 行情页 and 交易页.
function SymbolStrip({
  tickers,
  symbol,
  onSelect,
  stripRef,
}: {
  tickers: Ticker[];
  symbol: string;
  onSelect: (s: string) => void;
  stripRef?: React.RefObject<HTMLElement | null>;
}) {
  return (
    <nav
      ref={stripRef}
      aria-label="币种列表"
      className="no-scrollbar touch-scroll-x -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-3"
    >
      {tickers.map((t) => {
        const active = t.symbol === symbol;
        return (
          <button
            key={t.symbol}
            type="button"
            data-symbol={t.symbol}
            onClick={() => onSelect(t.symbol)}
            aria-pressed={active}
            aria-label={`${t.symbol}/USDT ${fmtPrice(t.price, t.priceDec)} ${fmtPct(t.changePct)}`}
            className="num min-h-[54px] w-[140px] shrink-0 rounded-[var(--radius)] border px-2.5 py-2 text-left transition-all active:scale-[0.98]"
            style={{
              borderColor: active ? PAL.accentBorder : "var(--border)",
              background: active ? PAL.accentSoft : "var(--surface2)",
            }}
          >
            <span className="flex items-center justify-between gap-1">
              <span className="flex min-w-0 items-center gap-1.5">
                <CoinIcon symbol={t.symbol} size={20} />
                <span
                  className="truncate text-[13px] font-semibold"
                  style={{ color: active ? PAL.accent : "var(--text)" }}
                >
                  {t.symbol}
                  <span className="ml-1 text-[11px] font-normal text-[var(--dim)]">{SYMBOL_META[t.symbol]?.name ?? ""}</span>
                </span>
              </span>
              <span style={{ color: pnlColor(t.changePct) }} className="text-[11px] font-semibold">
                {fmtPct(t.changePct)}
              </span>
            </span>
            <PulseNum
              value={t.price}
              text={fmtPrice(t.price, t.priceDec)}
              className="mt-0.5 block text-[13px] font-medium"
              style={{ color: active ? "var(--text)" : "var(--dim)" }}
            />
          </button>
        );
      })}
      {tickers.length === 0 && (
        <p className="px-2 py-4 text-sm text-[var(--dim)]">行情源暂时不可用</p>
      )}
    </nav>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [toast, showToast] = useToast();
  // Remember the last symbol / period / chart settings / price alerts
  // locally so reopening the space lands where the user left off.
  const [symbol, setSymbol] = useState<string>(() => {
    const v = loadPref("sim-symbol");
    return typeof v === "string" && (SYMBOLS as readonly string[]).includes(v)
      ? v
      : "BTC";
  });
  const [interval, setIntervalKey] = useState<IntervalKey>(() => {
    const v = loadPref("sim-interval");
    return typeof v === "string" &&
      INTERVALS.some((iv) => iv.key === v)
      ? (v as IntervalKey)
      : "15m";
  });
  const [chartSettings, setChartSettings] = useState<ChartSettings>(() => {
    const v = loadPref("sim-chart-settings");
    if (typeof v === "object" && v !== null) {
      return { ...DEFAULT_CHART_SETTINGS, ...(v as Partial<ChartSettings>) };
    }
    return DEFAULT_CHART_SETTINGS;
  });
  const [alerts, setAlerts] = useState<PriceAlert[]>(loadAlerts);
  const [panelOpen, setPanelOpen] = useState<null | "indicators" | "alerts">(null);
  const [tradeIntent, setTradeIntent] = useState<TradeIntent | null>(null);
  const [priceFill, setPriceFill] = useState<PriceFill | null>(null);
  const [intervalMenuOpen, setIntervalMenuOpen] = useState(false);
  const lastIntervalRef = useRef(0);
  const [resetOpen, setResetOpen] = useState(false);
  const [chartFull, setChartFull] = useState(false);
  const [chartRotated, setChartRotated] = useState(false);
  // UI 2.0: five-tab page + theme, both remembered locally.
  const [page, setPage] = useState<Page>(() => {
    const v = loadPref("sim-page");
    return v === "market" || v === "trade" || v === "assets" || v === "records"
      ? v
      : "home";
  });
  const [theme, setTheme] = useState<ThemeKey>(() =>
    loadPref("sim-theme") === "pro" ? "pro" : "neon",
  );
  // Repaint SVG colors for this render pass (children read PAL).
  PAL = PALETTES[theme];
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    savePref("sim-theme", theme);
  }, [theme]);
  // UI 1.3: cross-fade theme colors for 200ms instead of a hard flash.
  // The class is only present during the switch, so live price colors
  // and the K-line never lag behind a permanent transition.
  const themeAnimTimer = useRef<number | null>(null);
  const toggleTheme = () => {
    const root = document.documentElement;
    root.classList.add("theme-anim");
    setTheme(theme === "neon" ? "pro" : "neon");
    if (themeAnimTimer.current != null) {
      window.clearTimeout(themeAnimTimer.current);
    }
    themeAnimTimer.current = window.setTimeout(() => {
      root.classList.remove("theme-anim");
      themeAnimTimer.current = null;
    }, 260);
  };
  useEffect(() => savePref("sim-page", page), [page]);
  const goPage = (p: Page) => {
    setPage(p);
    window.scrollTo({ top: 0 });
  };
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [refreshSpin, setRefreshSpin] = useState(false);
  const symbolStripRef = useRef<HTMLElement>(null);
  const stripScrolledRef = useRef(false);

  useEffect(() => savePref("sim-symbol", symbol), [symbol]);
  useEffect(() => savePref("sim-interval", interval), [interval]);
  useEffect(
    () => savePref("sim-chart-settings", chartSettings),
    [chartSettings],
  );
  useEffect(() => savePref("sim-alerts", alerts), [alerts]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Fullscreen chart layer: lock page scroll and let Esc close it.
  useEffect(() => {
    if (!chartFull) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setChartFull(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [chartFull]);

  const stateQ = useQuery({
    queryKey: ["state"],
    queryFn: () => api.refresh({}),
    refetchInterval: 60000,
  });
  const klinesQ = useQuery({
    queryKey: ["klines", symbol, interval],
    queryFn: () =>
      api.getKlines({
        symbol: symbol as (typeof SYMBOLS)[number],
        interval,
        limit: 300,
      }),
    refetchInterval: 60000,
  });

  // Older K-line history, loaded on demand as the user pans left and
  // cached per symbol+period so switching back keeps what was loaded.
  // The latest page always comes from klinesQ (fresh last candle wins
  // on merge); history pages only ever prepend.
  const historyCacheRef = useRef(
    new Map<
      string,
      { candles: Candle[]; hasMore: boolean; loading: boolean; failAt: number }
    >(),
  );
  const [historyVer, setHistoryVer] = useState(0);
  const histKey = `${symbol}-${interval}`;
  const mergedCandles = useMemo<Candle[]>(() => {
    const extras = historyCacheRef.current.get(histKey)?.candles ?? [];
    const latest = klinesQ.data?.candles ?? [];
    if (extras.length === 0) return latest;
    const byT = new Map<number, Candle>();
    for (const c of extras) byT.set(c.t, c);
    for (const c of latest) byT.set(c.t, c);
    return [...byT.values()].sort((a, b) => a.t - b.t);
    // historyVer bumps when a history page lands in the cache
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [klinesQ.data, histKey, historyVer]);
  const historyLoading =
    historyCacheRef.current.get(histKey)?.loading ?? false;
  const loadHistory = useCallback(async () => {
    const key = histKey;
    let entry = historyCacheRef.current.get(key);
    if (!entry) {
      entry = { candles: [], hasMore: true, loading: false, failAt: 0 };
      historyCacheRef.current.set(key, entry);
    }
    if (entry.loading || !entry.hasMore) return;
    if (Date.now() - entry.failAt < 15_000) return;
    const earliest = mergedCandles[0]?.t;
    if (earliest == null) return;
    entry.loading = true;
    setHistoryVer((v) => v + 1);
    try {
      const got = await api.getKlines({
        symbol: symbol as (typeof SYMBOLS)[number],
        interval,
        beforeMs: earliest,
        limit: 300,
      });
      const older = got.candles.filter((c) => c.t < earliest);
      const byT = new Map<number, Candle>();
      for (const c of older) byT.set(c.t, c);
      for (const c of entry.candles) byT.set(c.t, c);
      entry.candles = [...byT.values()].sort((a, b) => a.t - b.t);
      entry.hasMore = older.length >= 50;
    } catch {
      entry.failAt = Date.now();
    } finally {
      entry.loading = false;
      setHistoryVer((v) => v + 1);
    }
  }, [histKey, mergedCandles, symbol, interval]);

  const state = stateQ.data;
  const ticker = state?.tickers.find((t) => t.symbol === symbol);
  // profitTriggers[] may ride along on refresh (server v0.6.0); parse
  // defensively so an absent/malformed field never breaks the UI.
  const profitTriggers = useMemo<ProfitTrigger[]>(() => {
    const raw = (state as (State & { profitTriggers?: unknown }) | undefined)
      ?.profitTriggers;
    if (!Array.isArray(raw)) return [];
    const num = (...vs: unknown[]) =>
      vs.find((v): v is number => typeof v === "number") ?? null;
    return raw
      .flatMap((r) => {
        if (!r || typeof r !== "object") return [];
        const o = r as Record<string, unknown>;
        const target = num(o.targetNetUsdt, o.targetNetPnl);
        if (typeof o.positionId !== "number" || target == null) return [];
        return [{
          id: typeof o.id === "number" ? o.id : undefined,
          positionId: o.positionId,
          targetNetUsdt: target,
          status: typeof o.status === "string" ? o.status : undefined,
          triggerPrice: num(o.triggerPrice),
          lastCheckAt: num(o.lastCheckAt, o.lastCheckedMs),
          lastEstimatedNet: num(o.lastEstimatedNet, o.lastEstNetPnl),
          quoteAgeMs: num(o.quoteAgeMs, o.lastMarketAgeMs),
          logs: (Array.isArray(o.logs) ? o.logs : Array.isArray(o.checkLog) ? o.checkLog : []) as ProfitTrigger["logs"],
        }];
      })
      // Active rule wins when a position also has finished ones listed.
      .sort((a, b) => Number(b.status === "active") - Number(a.status === "active"));
  }, [state]);

  // Keep the selected symbol card visible in the horizontal strip
  // (matters on reopen, when the remembered symbol may be off-screen).
  useEffect(() => {
    if (!state || state.tickers.length === 0) return;
    const el = symbolStripRef.current?.querySelector(
      `[data-symbol="${symbol}"]`,
    );
    el?.scrollIntoView({
      inline: "nearest",
      block: "nearest",
      behavior: stripScrolledRef.current ? "smooth" : "auto",
    });
    stripScrolledRef.current = true;
  }, [state, symbol]);

  // Keep the active period fully visible in the scrollable period bars
  // (inline + fullscreen copies). `page` is a dependency on purpose:
  // pages stay mounted but hidden, so entering the market page must
  // re-run this or the selected capsule sits half-cut at the strip's
  // right edge (scrollIntoView is a no-op while display:none).
  useEffect(() => {
    document
      .querySelectorAll(`[data-interval="${interval}"]`)
      .forEach((el) =>
        el.scrollIntoView({ inline: "nearest", block: "nearest" }),
      );
  }, [interval, chartFull, page]);

  // In-app price alerts: checked against every fresh ticker batch.
  useEffect(() => {
    if (!state || state.tickers.length === 0) return;
    const hit = alerts.filter((a) => {
      if (a.triggeredMs != null) return false;
      const t = state.tickers.find((x) => x.symbol === a.symbol);
      if (!t) return false;
      return a.dir === "above" ? t.price >= a.target : t.price <= a.target;
    });
    if (hit.length === 0) return;
    const now = Date.now();
    const hitIds = new Set(hit.map((a) => a.id));
    setAlerts((prev) =>
      prev.map((a) => (hitIds.has(a.id) ? { ...a, triggeredMs: now } : a)),
    );
    const first = hit[0];
    if (first) {
      const t = state.tickers.find((x) => x.symbol === first.symbol);
      showToast(
        "ok",
        `价格提醒：${first.symbol} 已${first.dir === "above" ? "涨到" : "跌到"} ${fmtPrice(first.target, t?.priceDec ?? 2)}（现价 ${t ? fmtPrice(t.price, t.priceDec) : "—"}）${hit.length > 1 ? `，另有 ${hit.length - 1} 条提醒触发` : ""}`,
      );
      try {
        navigator.vibrate?.([120, 60, 120]);
      } catch {
        // no haptics available
      }
    }
    // showToast is recreated per render; state/alerts drive this check
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, alerts]);
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["state"] });
    queryClient.invalidateQueries({ queryKey: ["reviews"] });
  };

  const closeMut = useMutation({
    mutationFn: async (id: number) => api.closePosition({ positionId: id }),
    onSuccess: (r) => {
      showToast("ok", r.message);
      invalidate();
    },
    onError: (e) => showToast("err", e instanceof Error ? e.message : String(e)),
  });
  const cancelMut = useMutation({
    mutationFn: async (id: number) => api.cancelOrder({ orderId: id }),
    onSuccess: (r) => {
      showToast("ok", r.message);
      invalidate();
    },
    onError: (e) => showToast("err", e instanceof Error ? e.message : String(e)),
  });
  const resetMut = useMutation({
    mutationFn: async () => api.resetAccount({}),
    onSuccess: (r) => {
      showToast("ok", r.message);
      setResetOpen(false);
      invalidate();
    },
    onError: (e) => showToast("err", e instanceof Error ? e.message : String(e)),
  });

  const costLines = useMemo<CostLine[]>(() => {
    if (!state) return [];
    const lines: CostLine[] = [];
    for (const p of state.positions.filter((p) => p.symbol === symbol)) {
      lines.push({
        price: p.entryPrice,
        label: `合约${p.side === "long" ? "多" : "空"} ${p.leverage}× 开仓价`,
        color: p.side === "long" ? PAL.up : PAL.down,
      });
    }
    const h = state.holdings.find((x) => x.symbol === symbol);
    if (h) lines.push({ price: h.avgCost, label: "现货成本", color: "#e8e8ec" });
    return lines;
  }, [state, symbol]);

  const tradeMarkers = useMemo<TradeMarker[]>(() => {
    if (!state) return [];
    return state.orders
      .filter(
        (o) =>
          o.symbol === symbol &&
          o.fillPrice != null &&
          (o.status === "filled" || o.status === "liquidated"),
      )
      .map((o) => {
        const t = o.filledMs ?? o.createdMs;
        const dec =
          state.tickers.find((x) => x.symbol === o.symbol)?.priceDec ?? 2;
        const isClose =
          o.status === "liquidated" || /平仓|爆仓|强平/.test(o.note ?? "");
        const isFut = o.market !== "spot";
        return {
          t,
          // Placement: below candle for long-open/short-close/spot-buy.
          buy: isFut
            ? (o.side === "long") !== isClose
            : o.side === "buy",
          kind: isFut ? (isClose ? "close" as const : "open" as const) : "spot" as const,
          label: isFut
            ? o.side === "long" ? "多" : "空"
            : o.side === "buy" ? "B" : "S",
          text: `${o.market === "spot" ? "现货" : "合约"}${isFut && isClose ? "平仓" : sideLabel(o)}${
            o.leverage ? ` ${o.leverage}×` : ""
          }${o.note ? `（${o.note}）` : ""} @ ${fmtPrice(o.fillPrice ?? 0, dec)} · ${fmtDateTime(t)}`,
        };
      });
  }, [state, symbol]);

  const acc = state?.account;
  const eqParts = acc ? fmtMoney(acc.totalEquity).split(".") : null;
  const eqInt = eqParts?.[0] ?? "";
  const eqDec = eqParts?.[1] ?? "00";
  const sourceLabel =
    state?.source === "binance"
      ? "币安"
      : state?.source === "bybit"
        ? "Bybit"
        : state?.source === "okx"
          ? "OKX"
          : "—";

  // 24h change amount derived from the rolling-24h change percentage.
  const chgAmt =
    ticker && ticker.changePct > -100
      ? ticker.price - ticker.price / (1 + ticker.changePct / 100)
      : 0;

  const alertLines = useMemo<CostLine[]>(
    () =>
      alerts
        .filter((a) => a.symbol === symbol && a.triggeredMs == null)
        .map((a) => ({
          price: a.target,
          label: a.dir === "above" ? "提醒↑" : "提醒↓",
          color: "#f5c542",
        })),
    [alerts, symbol],
  );
  const activeAlertCount = alerts.filter((a) => a.triggeredMs == null).length;

  // Horizontally scrollable period bar (native overflow-x, hidden
  // scrollbar); all eleven periods swipe through in their own scroll
  // region. Capsules are shrink-0 so none is ever compressed; the
  // trailing spacer guarantees the last capsule (周线) ends fully
  // visible with right-hand breathing room, since end padding on a
  // flex scroll container is not reliably honored.
  const pickInterval = (k: IntervalKey) => {
    const now = Date.now();
    // Anti-misclick / anti-double-tap: same period or a second tap
    // within 400ms is ignored instead of refetching twice.
    if (k === interval || now - lastIntervalRef.current < 400) return;
    lastIntervalRef.current = now;
    setIntervalMenuOpen(false);
    setIntervalKey(k);
  };
  const PRIMARY_INTERVALS = INTERVALS.filter((iv) =>
    ["1m", "5m", "15m", "30m", "1h", "4h"].includes(iv.key),
  );
  const EXTRA_INTERVALS = INTERVALS.filter(
    (iv) => !PRIMARY_INTERVALS.some((p) => p.key === iv.key),
  );
  const extraActive = EXTRA_INTERVALS.find((iv) => iv.key === interval);
  const intervalGroup = (
    <div
      className="relative flex min-w-0 flex-1 gap-1 rounded-full bg-[var(--track)] p-1"
      role="group"
      aria-label="K线周期"
    >
      {PRIMARY_INTERVALS.map((iv) => (
        <button
          key={iv.key}
          type="button"
          aria-pressed={interval === iv.key}
          data-interval={iv.key}
          aria-label={`K线周期 ${iv.label}`}
          onClick={() => pickInterval(iv.key)}
          className={`min-h-[34px] min-w-0 flex-1 rounded-full border px-1 text-xs transition-all active:scale-[0.98] ${interval === iv.key ? "font-semibold" : "font-medium"}`}
          style={{
            background: interval === iv.key ? "var(--sel-bg)" : "transparent",
            borderColor: interval === iv.key ? "var(--sel-border)" : "transparent",
            color: interval === iv.key ? "var(--sel-text)" : "var(--dim)",
          }}
        >
          {iv.label}
        </button>
      ))}
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={intervalMenuOpen}
        aria-label={`更多K线周期${extraActive ? `，当前 ${extraActive.label}` : ""}`}
        onClick={() => setIntervalMenuOpen((o) => !o)}
        className={`min-h-[34px] shrink-0 rounded-full border px-2.5 text-xs transition-all active:scale-[0.98] ${extraActive ? "font-semibold" : "font-medium"}`}
        style={{
          background: extraActive ? "var(--sel-bg)" : "transparent",
          borderColor: extraActive ? "var(--sel-border)" : "transparent",
          color: extraActive ? "var(--sel-text)" : "var(--dim)",
        }}
      >
        {extraActive ? extraActive.label : "更多"} ▾
      </button>
      {intervalMenuOpen && (
        <div
          role="menu"
          aria-label="更多K线周期"
          className="sheet-up absolute right-0 top-[calc(100%+6px)] z-30 flex gap-1 rounded-full border border-[var(--border)] bg-[var(--surface2)] p-1 shadow-2xl"
        >
          {EXTRA_INTERVALS.map((iv) => (
            <button
              key={iv.key}
              type="button"
              role="menuitem"
              aria-pressed={interval === iv.key}
              data-interval={iv.key}
              aria-label={`K线周期 ${iv.label}`}
              onClick={() => pickInterval(iv.key)}
              className={`min-h-[34px] shrink-0 rounded-full border px-3 text-xs transition-all active:scale-[0.98] ${interval === iv.key ? "font-semibold" : "font-medium"}`}
              style={{
                background: interval === iv.key ? "var(--sel-bg)" : "transparent",
                borderColor: interval === iv.key ? "var(--sel-border)" : "transparent",
                color: interval === iv.key ? "var(--sel-text)" : "var(--dim)",
              }}
            >
              {iv.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  // Indicator / alert tools are deliberately a different shape from the
  // period capsules: small outlined tags (not solid pills), so the two
  // rows read as different controls at a glance.
  const chartToolButtons = (
    <>
      <button
        type="button"
        onClick={() => setPanelOpen("indicators")}
        aria-label="指标与图表设置"
        title="指标与图表设置"
        className="flex min-h-[32px] shrink-0 items-center gap-1 rounded-[10px] border border-[var(--border-strong)] px-2.5 text-[11px] text-[var(--dim)] transition-all hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-[0.98]"
      >
        <SlidersIcon />
        指标
      </button>
      <button
        type="button"
        onClick={() => setPanelOpen("alerts")}
        aria-label={`价格提醒${activeAlertCount > 0 ? `，${activeAlertCount} 条生效中` : ""}`}
        title="价格提醒"
        className="relative flex min-h-[32px] shrink-0 items-center gap-1 rounded-[10px] border border-[var(--border-strong)] px-2.5 text-[11px] text-[var(--dim)] transition-all hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-[0.98]"
      >
        <BellIcon />
        提醒
        {activeAlertCount > 0 && (
          <span
            className="num absolute -right-1 -top-1 flex h-[16px] min-w-[16px] items-center justify-center rounded-full px-0.5 text-[10px] font-bold"
            style={{ background: PAL.accent, color: PAL.onAccent }}
          >
            {activeAlertCount}
          </span>
        )}
      </button>
    </>
  );

  const chartProps = {
    candles: mergedCandles,
    priceDec: ticker?.priceDec ?? 2,
    costLines,
    alertLines,
    markers: tradeMarkers,
    intervalMs: INTERVAL_MS[interval],
    chartKey: `${symbol}-${interval}`,
    settings: chartSettings,
    livePrice: ticker?.price,
    onNeedHistory: () => void loadHistory(),
    historyLoading,
  };

  const chartBody = klinesQ.data ? (
    <KlineChart {...chartProps} />
  ) : (
    <div className="flex h-[240px] items-center justify-center text-sm text-[var(--dim)]">
      {klinesQ.error ? "K 线加载失败，稍后自动重试" : "K 线加载中…"}
    </div>
  );

  return (
    <div className="relative min-h-screen overflow-x-clip bg-[var(--bg)] text-[var(--text)]">
      <div aria-hidden className="aurora-bg" />
      {/* slim top bar (UI 1.2): quiet sim label, icon-only theme /
          refresh, low-weight reset (confirm dialog still guards it) */}
      <header
        className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--header-bg)] backdrop-blur"
        style={{
          paddingTop: "calc(max(env(safe-area-inset-top), 8px) + 4px)",
        }}
      >
        <div className="mx-auto flex max-w-[1440px] items-center gap-2 px-4 py-1.5">
          <span className="flex shrink-0 items-center gap-1.5 text-[11px] font-medium tracking-wide text-[var(--faint)]">
            <span
              aria-hidden
              className="h-1.5 w-1.5 rounded-full"
              style={{ background: PAL.accent, opacity: 0.65 }}
            />
            模拟盘<span className="hidden min-[420px]:inline"> · 虚拟资金</span>
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              aria-label={`切换主题，当前 ${theme === "neon" ? "Neon" : "Pro"}，点按切到 ${theme === "neon" ? "Pro" : "Neon"}`}
              title={`主题：${theme === "neon" ? "Neon" : "Pro"}（点按切换）`}
              onClick={toggleTheme}
              className="flex min-h-[34px] min-w-[34px] items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)] transition-all hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-[0.98]"
            >
              <ThemeIcon />
            </button>
            <button
              type="button"
              aria-label="刷新行情"
              aria-busy={stateQ.isFetching || refreshSpin}
              title="刷新行情"
              disabled={stateQ.isFetching || refreshSpin}
              onClick={() => {
                setRefreshSpin(true);
                window.setTimeout(() => setRefreshSpin(false), 680);
                void stateQ.refetch();
                void klinesQ.refetch();
                void queryClient.invalidateQueries({ queryKey: ["depth"] });
              }}
              className="flex min-h-[34px] min-w-[34px] items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)] transition-all hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-[0.98] disabled:opacity-70"
            >
              <span className={refreshSpin ? "spin-once" : undefined}>
                <RefreshIcon />
              </span>
            </button>
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => setResetOpen(true)}
              className="min-h-[34px] shrink-0 rounded-full px-2 text-xs transition-all active:scale-[0.98]"
              style={{ color: PAL.downMuted }}
            >
              重置账户
            </button>
          </div>
        </div>
      </header>

      <main className="pb-nav-clear relative z-[1] mx-auto max-w-[1440px] px-4 pt-4">
        {stateQ.isPending && (
          <p className="py-16 text-center text-sm text-[var(--dim)]">
            正在接入行情与账户数据…
          </p>
        )}
        {stateQ.error && !state && (
          <div className="py-16 text-center">
            <p className="text-sm text-[var(--down)]">加载失败，请重试</p>
            <button
              type="button"
              onClick={() => void stateQ.refetch()}
              className="mt-3 min-h-[42px] rounded-full border border-[var(--border)] px-5 text-sm transition-all hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-[0.98]"
            >
              重新加载
            </button>
          </div>
        )}

        {state && (
          <>
            {/* ===== 首页 ===== */}
            <div className={page === "home" ? "fade-slide" : "hidden"}>
            {/* asset overview card: total equity is the visual center,
                PnL secondary, sub-balances and the equity curve below */}
            <section
              aria-label="资产总览"
              className="card rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-5"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="text-[13px] font-medium text-[var(--dim)]">总资产</span>
                <span className="num text-[11px] text-[var(--dim)]">
                  行情来源 {sourceLabel} · 更新于 {fmtTime(state.updatedMs)}
                  {!state.marketOk ? " · 行情源暂时不可用，显示上次账户状态" : ""}
                </span>
              </div>
              <div className="num mt-2 flex flex-wrap items-baseline gap-x-2">
                <span className={`money-wrap text-[42px] font-bold leading-none tracking-tight ${acc ? (acc.totalPnl >= 0 ? "asset-glow-up" : "asset-glow-down") : ""}`}>
                  {acc ? `$${eqInt}` : "—"}
                </span>
                {acc && (
                  <span className={`text-xl font-medium ${acc.totalPnl >= 0 ? "asset-glow-up" : "asset-glow-down"}`}>.{eqDec}</span>
                )}
                <span className="text-sm font-medium text-[var(--dim)]">USDT</span>
              </div>
              <div className="num mt-3 flex items-center gap-2 text-sm">
                <span className="text-xs text-[var(--dim)]">总盈亏</span>
                <span
                  className="rounded-full px-2.5 py-0.5 text-[13px] font-semibold"
                  style={{
                    color: acc ? pnlColor(acc.totalPnl) : undefined,
                    background: acc
                      ? acc.totalPnl >= 0
                        ? PAL.upSoft
                        : PAL.downSoft
                      : undefined,
                  }}
                >
                  {acc ? `${fmtSigned(acc.totalPnl)} (${fmtPct(acc.totalPnlPct)})` : "—"}
                </span>
              </div>
              <div className="num mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-[var(--border)] pt-4 sm:grid-cols-4">
                {[
                  { label: "可用余额", value: acc?.cash },
                  { label: "现货市值", value: acc?.spotValue },
                  { label: "保证金占用", value: acc?.marginUsed },
                  { label: "挂单冻结", value: acc?.frozen },
                ].map((s) => (
                  <div key={s.label}>
                    <div className="text-[11px] tracking-wide text-[var(--dim)]">{s.label}</div>
                    <div className="mt-0.5 text-[15px] font-medium">
                      {s.value != null ? fmtMoney(s.value) : "—"}
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-3.5">
                <EquityChart
                  curve={state.equityCurve}
                  liveEquity={acc?.totalEquity ?? 0}
                  liveMs={state.updatedMs}
                />
              </div>
            </section>


            {/* quick entries + market overview (home, UI 2.0) */}
            <nav aria-label="快捷入口" className="mt-4 grid grid-cols-4 gap-2">
              {(
                [
                  { key: "market", label: "看行情" },
                  { key: "trade", label: "去交易" },
                  { key: "assets", label: `持仓 ${state.positions.length + state.holdings.length}` },
                  { key: "records", label: "复盘" },
                ] as { key: Page; label: string }[]
              ).map((q) => (
                <button
                  key={q.key}
                  type="button"
                  onClick={() => goPage(q.key)}
                  className="card flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] text-[13px] font-medium transition-all hover:border-[var(--border-strong)] active:scale-[0.98]"
                  style={{ color: "var(--text)" }}
                >
                  <span style={{ color: PAL.accent }}>
                    <NavIcon page={q.key} />
                  </span>
                  {q.label}
                </button>
              ))}
            </nav>
            <section
              aria-label="市场概览"
              className="card mt-4 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-4"
            >
              <div className="flex items-baseline justify-between">
                <h2 className="text-[15px] font-semibold">市场概览</h2>
                <span className="num text-[11px] text-[var(--dim)]">
                  {sourceLabel} · {fmtTime(state.updatedMs)} 更新
                </span>
              </div>
              <div className="mt-2 divide-y divide-[var(--border)]">
                {state.tickers.map((t) => (
                  <button
                    key={t.symbol}
                    type="button"
                    onClick={() => {
                      setSymbol(t.symbol);
                      goPage("market");
                    }}
                    aria-label={`查看 ${t.symbol}/USDT 行情，现价 ${fmtPrice(t.price, t.priceDec)}，24 小时 ${fmtPct(t.changePct)}`}
                    className="num flex min-h-[48px] w-full items-center gap-3 py-2 text-left transition-all active:scale-[0.98]"
                  >
                    <span className="flex w-32 shrink-0 items-center gap-2">
                      <CoinIcon symbol={t.symbol} />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold">{t.symbol}</span>
                        <span className="block truncate text-[11px] text-[var(--dim)]">{SYMBOL_META[t.symbol]?.name ?? ""}</span>
                      </span>
                    </span>
                    <PulseNum
                      value={t.price}
                      text={fmtPrice(t.price, t.priceDec)}
                      className="money-wrap min-w-0 flex-1 text-right text-sm font-medium"
                    />
                    <span
                      className="w-[76px] shrink-0 rounded-full py-1 text-center text-xs font-semibold"
                      style={{
                        color: pnlColor(t.changePct),
                        background: t.changePct >= 0 ? PAL.upSofter : PAL.downSofter,
                      }}
                    >
                      {fmtPct(t.changePct)}
                    </span>
                  </button>
                ))}
                {state.tickers.length === 0 && (
                  <p className="py-4 text-sm text-[var(--dim)]">行情源暂时不可用</p>
                )}
              </div>
            </section>
            </div>

            {/* ===== 行情 ===== */}
            <div className={page === "market" ? "fade-slide" : "hidden"}>
              {/* chart: one big rounded container — symbol strip, price,
                  stats and the K-line layered inside */}
              <section className="card min-w-0 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-4">
                <SymbolStrip
                  tickers={state.tickers}
                  symbol={symbol}
                  onSelect={setSymbol}
                  stripRef={symbolStripRef}
                />
                <div className="flex flex-wrap items-start justify-between gap-2 border-t border-[var(--border)] pt-3">
                  <div>
                    <div className="flex items-center gap-2 text-xs font-medium tracking-wide text-[var(--faint)]">
                      <CoinIcon symbol={symbol} size={26} />
                      <span>
                        <span className="text-sm font-semibold text-[var(--text)]">{symbol} {SYMBOL_META[symbol]?.name ?? ""}</span>
                        <span className="font-normal">/USDT</span>
                      </span>
                    </div>
                    <div className="num mt-1 flex flex-wrap items-baseline gap-x-2.5">
                      <PulseNum
                        value={ticker?.price ?? 0}
                        text={ticker ? fmtPrice(ticker.price, ticker.priceDec) : "—"}
                        className="money-wrap text-[44px] font-bold leading-none tracking-tight"
                        style={{ color: ticker ? pnlColor(ticker.changePct) : PAL.up }}
                      />
                      {ticker && (
                        <span
                          className="rounded-full px-2 py-0.5 text-xs font-semibold"
                          style={{
                            color: pnlColor(ticker.changePct),
                            background:
                              ticker.changePct >= 0 ? PAL.upSoft : PAL.downSoft,
                          }}
                        >
                          {fmtPct(ticker.changePct)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                {ticker && (
                  <>
                    <div className="num mt-2.5 grid grid-cols-2 gap-x-3 gap-y-2.5 border-t border-[var(--border)] pt-2.5 min-[480px]:grid-cols-4">
                      <div>
                        <div className="text-[10px] tracking-wide text-[var(--faint)]">24h 最高</div>
                        <div className="mt-0.5 text-[13px] font-medium">
                          {fmtPrice(ticker.high, ticker.priceDec)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] tracking-wide text-[var(--faint)]">24h 最低</div>
                        <div className="mt-0.5 text-[13px] font-medium">
                          {fmtPrice(ticker.low, ticker.priceDec)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] tracking-wide text-[var(--faint)]">24h 涨跌</div>
                        <div
                          className="mt-0.5 text-[13px] font-medium"
                          style={{ color: pnlColor(chgAmt) }}
                        >
                          {fmtSigned(chgAmt)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] tracking-wide text-[var(--faint)]">24h 成交额</div>
                        <div className="mt-0.5 text-[13px] font-medium">
                          {(ticker.volumeQuote / 1_000_000).toFixed(1)}M
                        </div>
                      </div>
                    </div>
                    <div className="num mt-1.5 flex flex-wrap items-baseline gap-x-1.5 text-[10px] leading-relaxed text-[var(--faint)]">
                      <span>
                        资金费率{" "}
                        <span style={{ color: pnlColor(-ticker.fundingRate) }}>
                          {(ticker.fundingRate * 100).toFixed(4)}%
                        </span>
                      </span>
                      <span aria-hidden>·</span>
                      <span>
                        下次结算倒计时{" "}
                        <span className="text-[var(--dim)]">
                          {fmtCountdown(state.nextFundingMs - nowMs)}
                        </span>
                      </span>
                      <span>（UTC 00:00 / 08:00 / 16:00）</span>
                    </div>
                  </>
                )}
                <div className="mt-3 flex items-center gap-2">
                  {intervalGroup}
                  <span aria-hidden className="h-5 w-px shrink-0 bg-[var(--border)]" />
                  {chartToolButtons}
                  <button
                    type="button"
                    onClick={() => setChartFull(true)}
                    aria-label="全屏查看 K 线"
                    title="全屏查看 K 线"
                    className="flex min-h-[38px] min-w-[38px] shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)] transition-all hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-[0.98]"
                  >
                    <ExpandIcon />
                  </button>
                </div>
                <div className="mt-2 min-w-0">{chartBody}</div>
                <div className="scroll-mb-nav mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(
                    [
                      { label: "合约开多", intent: { mode: "futures", futSide: "long" } as const, bg: PAL.up, fg: PAL.onUp },
                      { label: "合约开空", intent: { mode: "futures", futSide: "short" } as const, bg: PAL.down, fg: "#ffffff" },
                      { label: "现货买入", intent: { mode: "spot", spotSide: "buy" } as const, bg: PAL.upSoft, fg: PAL.up },
                      { label: "现货卖出", intent: { mode: "spot", spotSide: "sell" } as const, bg: PAL.downSoft, fg: PAL.down },
                    ]
                  ).map((e) => (
                    <button
                      key={e.label}
                      type="button"
                      onClick={() => {
                        setTradeIntent({ ...e.intent, nonce: Date.now() });
                        goPage("trade");
                      }}
                      aria-label={`去交易页${e.label} ${symbol}`}
                      className="min-h-[46px] rounded-full text-[15px] font-bold tracking-wide transition-all active:scale-[0.98]"
                      style={{ background: e.bg, color: e.fg }}
                    >
                      {e.label}
                    </button>
                  ))}
                </div>
              </section>

            </div>

            {/* ===== 交易 ===== */}
            <div className={page === "trade" ? "fade-slide" : "hidden"}>
              <section className="card min-w-0 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] px-4 pt-4">
                <SymbolStrip
                  tickers={state.tickers}
                  symbol={symbol}
                  onSelect={setSymbol}
                />
              </section>
              <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[290px_minmax(0,1fr)]">
                <div className="order-2 min-w-0 lg:order-1">
                  <DepthBook symbol={symbol} ticker={ticker} onPickPrice={(price) => setPriceFill({ price, nonce: Date.now() })} />
                </div>
                <div className="order-1 min-w-0 lg:order-2">
                  <OrderPanel
                    state={state}
                    symbol={symbol}
                    ticker={ticker}
                    showToast={showToast}
                    intent={tradeIntent}
                    priceFill={priceFill}
                  />
                </div>
              </div>
            </div>

            {/* ===== 资产 ===== */}
            <div className={page === "assets" ? "fade-slide" : "hidden"}>

            <section
              aria-label="账户余额"
              className="card rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-5"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="text-[13px] font-medium text-[var(--dim)]">总资产 (USDT)</span>
                <span className="num text-[11px] text-[var(--dim)]">
                  更新于 {fmtTime(state.updatedMs)}
                </span>
              </div>
              <div className="num mt-2 flex flex-wrap items-baseline gap-x-2.5">
                <span className={`money-wrap text-[34px] font-bold leading-none tracking-tight ${acc ? (acc.totalPnl >= 0 ? "asset-glow-up" : "asset-glow-down") : ""}`}>
                  {acc ? `$${fmtMoney(acc.totalEquity)}` : "—"}
                </span>
                <span
                  className="rounded-full px-2.5 py-0.5 text-[13px] font-semibold"
                  style={{
                    color: acc ? pnlColor(acc.totalPnl) : undefined,
                    background: acc
                      ? acc.totalPnl >= 0
                        ? PAL.upSoft
                        : PAL.downSoft
                      : undefined,
                  }}
                >
                  {acc ? `${fmtSigned(acc.totalPnl)} (${fmtPct(acc.totalPnlPct)})` : ""}
                </span>
              </div>
              <div className="num mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-[var(--border)] pt-4 sm:grid-cols-4">
                {[
                  { label: "可用余额", value: acc?.cash },
                  { label: "现货市值", value: acc?.spotValue },
                  { label: "保证金占用", value: acc?.marginUsed },
                  { label: "挂单冻结", value: acc?.frozen },
                ].map((b) => (
                  <div key={b.label}>
                    <div className="text-[11px] tracking-wide text-[var(--dim)]">{b.label}</div>
                    <div className="mt-0.5 text-[15px] font-medium">
                      {b.value != null ? fmtMoney(b.value) : "—"}
                    </div>
                  </div>
                ))}
              </div>
            </section>
            <BottomTabs
              state={state}
              tabKeys={["positions", "pending"]}
              onClosePosition={(p) => closeMut.mutate(p.id)}
              closingId={closeMut.isPending ? (closeMut.variables ?? null) : null}
              profitTriggers={profitTriggers}
              onCancelOrder={(id) => cancelMut.mutate(id)}
              cancellingId={cancelMut.isPending ? (cancelMut.variables ?? null) : null}
              showToast={showToast}
            />
            </div>

            {/* ===== 记录 ===== */}
            <div className={page === "records" ? "fade-slide" : "hidden"}>
            <BottomTabs
              state={state}
              tabKeys={["orders", "bills", "reviews", "history"]}
              onClosePosition={(p) => closeMut.mutate(p.id)}
              closingId={closeMut.isPending ? (closeMut.variables ?? null) : null}
              profitTriggers={profitTriggers}
              onCancelOrder={(id) => cancelMut.mutate(id)}
              cancellingId={cancelMut.isPending ? (cancelMut.variables ?? null) : null}
              showToast={showToast}
            />

            {/* rules (collapsible, collapsed by default) */}
            <RulesSection />
            </div>
          </>
        )}
      </main>

      {/* UI 2.0 bottom navigation: five tabs, icon + label, safe-area aware */}
      <nav
        aria-label="主导航"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border)] bg-[var(--nav-bg)] backdrop-blur"
      >
        <div className="mx-auto grid max-w-[640px] grid-cols-5 px-2 pb-safe pt-1.5">
          {(
            [
              { key: "home", label: "首页" },
              { key: "market", label: "行情" },
              { key: "trade", label: "交易" },
              { key: "assets", label: "资产" },
              { key: "records", label: "记录" },
            ] as { key: Page; label: string }[]
          ).map((t) => {
            const active = page === t.key;
            return (
              <button
                key={t.key}
                type="button"
                aria-current={active ? "page" : undefined}
                aria-label={t.label}
                onClick={() => goPage(t.key)}
                className={`flex min-h-[54px] flex-col items-center justify-center gap-0.5 rounded-[var(--radius)] text-[11px] transition-all active:scale-[0.98] ${active ? "font-semibold" : "font-medium"}`}
                style={{ color: active ? PAL.accent : "var(--dim)" }}
              >
                <NavIcon page={t.key} />
                {t.label}
                <span
                  aria-hidden
                  className="h-[3px] w-[18px] rounded-full"
                  style={{ background: active ? PAL.accent : "transparent" }}
                />
              </button>
            );
          })}
        </div>
      </nav>

      {/* fullscreen chart layer (fixed overlay, no native Fullscreen API) */}
      {chartFull && (
        <div
          className="fixed inset-0 z-[60] bg-[var(--bg)]"
          role="dialog"
          aria-modal="true"
          aria-label="K 线大图"
        >
          <div
            className="flex flex-col px-3 pb-safe pt-safe"
            style={
              chartRotated
                ? {
                    position: "absolute",
                    left: "50%",
                    top: "50%",
                    width: "100dvh",
                    height: "100dvw",
                    transform: "translate(-50%, -50%) rotate(90deg)",
                  }
                : { width: "100%", height: "100%" }
            }
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="num flex flex-wrap items-baseline gap-x-3">
                  <span className="text-lg font-bold">{symbol}/USDT</span>
                  <span
                    className="text-[28px] font-bold leading-none tracking-tight"
                    style={{
                      color: ticker ? pnlColor(ticker.changePct) : PAL.up,
                    }}
                  >
                    {ticker ? fmtPrice(ticker.price, ticker.priceDec) : "—"}
                  </span>
                  <span
                    className="text-sm font-semibold"
                    style={{ color: ticker ? pnlColor(ticker.changePct) : undefined }}
                  >
                    {ticker ? fmtPct(ticker.changePct) : ""}
                  </span>
                </div>
                <div className="num mt-1 text-[11px] text-[var(--dim)]">
                  {ticker && (
                    <>
                      24h 高 {fmtPrice(ticker.high, ticker.priceDec)} · 低{" "}
                      {fmtPrice(ticker.low, ticker.priceDec)} · 资金费率{" "}
                      <span style={{ color: pnlColor(-ticker.fundingRate) }}>
                        {(ticker.fundingRate * 100).toFixed(4)}%
                      </span>
                    </>
                  )}
                </div>
              </div>
              <div className="flex items-start gap-1.5">
                <button
                  type="button"
                  onClick={() => setChartRotated((r) => !r)}
                  aria-pressed={chartRotated}
                  aria-label={chartRotated ? "恢复竖向显示" : "旋转图表，横置显示"}
                  title={chartRotated ? "恢复竖向" : "横置显示"}
                  className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-full border px-1 transition-all active:scale-[0.98]"
                  style={{
                    borderColor: chartRotated ? PAL.accent : "var(--border)",
                    color: chartRotated ? PAL.accent : "var(--dim)",
                  }}
                >
                  <RotateIcon />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setChartFull(false);
                    setChartRotated(false);
                  }}
                  aria-label="关闭大图，返回普通模式"
                  title="关闭大图"
                  className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-full border border-[var(--border)] text-[var(--text)] transition-all hover:border-[var(--down)] hover:text-[var(--down)] active:scale-[0.98]"
                >
                  <CloseIcon />
                </button>
              </div>
            </div>
            <div className="mt-2 flex items-center gap-1.5">
              {intervalGroup}
              {chartToolButtons}
            </div>
            <div className="mt-2 min-h-0 flex-1">
              {klinesQ.data ? (
                <KlineChart fill rotated={chartRotated} {...chartProps} />
              ) : (
                <div className="flex h-full items-center justify-center text-sm text-[var(--dim)]">
                  {klinesQ.error ? "K 线加载失败，稍后自动重试" : "K 线加载中…"}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* reset confirm */}
      {resetOpen && (
        <div className="dialog-backdrop fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="确认重置账户">
          <div className="sheet-up w-full max-w-sm rounded-[22px] border border-[var(--border)] bg-[var(--surface)] p-5">
            <h3 className="text-base font-semibold">重置模拟账户？</h3>
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              当前持仓、挂单、订单和账单将被清空，本金恢复 100,000 USDT。
              本轮成绩（最终净值 {acc ? fmtMoney(acc.totalEquity) : "—"}、总盈亏{" "}
              {acc ? fmtSigned(acc.totalPnl) : "—"}）和整条资产曲线会先归档到「历史战绩」供复盘，
              新一轮从开户点重新记录，不与旧轮混合。「复盘」里的交易现场记录保留不清。
            </p>
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setResetOpen(false)}
                className="min-h-[44px] flex-1 rounded-full border border-[var(--border)] text-sm transition-all active:scale-[0.98]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={resetMut.isPending}
                onClick={() => resetMut.mutate()}
                className="min-h-[44px] flex-1 rounded-full text-sm font-bold text-white transition-all active:scale-[0.98] disabled:opacity-40"
                style={{ background: PAL.down }}
              >
                {resetMut.isPending ? "重置中…" : "确认重置"}
              </button>
            </div>
          </div>
        </div>
      )}

      {panelOpen === "indicators" && (
        <IndicatorPanel
          settings={chartSettings}
          onChange={setChartSettings}
          onClose={() => setPanelOpen(null)}
        />
      )}
      {panelOpen === "alerts" && (
        <AlertsPanel
          key={symbol}
          symbol={symbol}
          price={ticker?.price}
          priceDec={ticker?.priceDec ?? 2}
          alerts={alerts}
          priceDecFor={(s) =>
            state?.tickers.find((t) => t.symbol === s)?.priceDec ?? 2
          }
          onAdd={(target) => {
            const dir =
              ticker && target >= ticker.price ? "above" : "below";
            setAlerts((prev) => [
              ...prev,
              {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                symbol,
                target,
                dir,
                createdMs: Date.now(),
                triggeredMs: null,
              },
            ]);
            showToast(
              "ok",
              `已设置提醒：${symbol} ${dir === "above" ? "涨到" : "跌到"} ${fmtPrice(target, ticker?.priceDec ?? 2)} 时提醒`,
            );
          }}
          onDelete={(id) =>
            setAlerts((prev) => prev.filter((a) => a.id !== id))
          }
          onRearm={(id) =>
            setAlerts((prev) =>
              prev.map((a) =>
                a.id === id ? { ...a, triggeredMs: null } : a,
              ),
            )
          }
          onClose={() => setPanelOpen(null)}
        />
      )}

      <Toast toast={toast} />
    </div>
  );
}
