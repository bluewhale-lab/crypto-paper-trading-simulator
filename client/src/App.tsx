// 虚拟币模拟交易所 — 币安 / OKX 风格的深色交易界面（移动端优先）。
// 行情与账户状态全部来自服务端 refresh 动作（60 秒自动刷新）；
// 下单、平仓、撤单、重置都走服务端动作，前端只做展示与预计值计算。

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "./fields";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type State = ApiResponse<typeof api, "refresh">;
type Ticker = State["tickers"][number];
type Position = State["positions"][number];
type Candle = ApiResponse<typeof api, "getKlines">["candles"][number];

const UP = "#b8f135";
const DOWN = "#ff4d7e";
const ACCENT = "#b8f135";
const WARN = "#b8f135";
const MA7_COLOR = "#e8e8ee";
const MA25_COLOR = "#9a9aa6";

const SYMBOLS = [
  "BTC", "ETH", "SOL", "BNB", "XRP", "DOGE",
  "ADA", "AVAX", "LINK", "LTC", "TRX", "DOT",
] as const;
const INTERVALS = [
  { key: "15m", label: "15分钟" },
  { key: "1h", label: "1小时" },
  { key: "4h", label: "4小时" },
  { key: "1d", label: "日线" },
] as const;
type IntervalKey = (typeof INTERVALS)[number]["key"];
const INTERVAL_MS: Record<IntervalKey, number> = {
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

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
  return v > 0 ? UP : v < 0 ? DOWN : "var(--dim)";
}

// ---------------------------------------------------------------- charts

function smaAt(candles: Candle[], period: number, i: number): number | null {
  if (i < period - 1) return null;
  let sum = 0;
  for (let j = i - period + 1; j <= i; j++) sum += candles[j]?.c ?? 0;
  return sum / period;
}

type CostLine = { price: number; label: string; color: string };
type TradeMarker = { t: number; buy: boolean; text: string; label?: string };

function KlineChart({
  candles,
  priceDec,
  costLines = [],
  markers = [],
  intervalMs = 900_000,
  chartKey = "",
  fill = false,
}: {
  candles: Candle[];
  priceDec: number;
  costLines?: CostLine[];
  markers?: TradeMarker[];
  intervalMs?: number;
  chartKey?: string;
  /** Fill the parent box (fullscreen overlay) instead of a fixed height. */
  fill?: boolean;
}) {
  const [picked, setPicked] = useState<TradeMarker | null>(null);
  useEffect(() => {
    setPicked(null);
  }, [chartKey]);
  const W = 720;
  const H = 300;
  const VOL_H = 40;
  if (candles.length === 0) {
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
  let min = Infinity;
  let max = -Infinity;
  let maxVol = 0;
  for (const c of candles) {
    if (c.l < min) min = c.l;
    if (c.h > max) max = c.h;
    if (c.v > maxVol) maxVol = c.v;
  }
  const pad = (max - min) * 0.12 || max * 0.01 || 1;
  min -= pad;
  max += pad;
  const plotH = H - VOL_H - 10;
  const y = (v: number) => ((max - v) / (max - min)) * plotH;
  const step = W / candles.length;
  const bodyW = Math.max(1.5, step * 0.6);
  const last = candles[candles.length - 1];
  const gridVals = [0.25, 0.5, 0.75].map((f) => min + (max - min) * f);
  const maLine = (period: number) => {
    const pts: string[] = [];
    for (let i = 0; i < candles.length; i++) {
      const v = smaAt(candles, period, i);
      if (v != null) pts.push(`${(i * step + step / 2).toFixed(1)},${y(v).toFixed(1)}`);
    }
    return pts.join(" ");
  };
  const lastMa7 = smaAt(candles, 7, candles.length - 1);
  const lastMa25 = smaAt(candles, 25, candles.length - 1);
  return (
    <div className={fill ? "flex h-full min-h-0 min-w-0 flex-col" : "min-w-0"}>
      <div className="num mb-1 flex flex-wrap gap-x-4 text-[11px] text-[var(--dim)]">
        <span>
          MA7{" "}
          <span style={{ color: MA7_COLOR }}>
            {lastMa7 != null ? fmtPrice(lastMa7, priceDec) : "—"}
          </span>
        </span>
        <span>
          MA25{" "}
          <span style={{ color: MA25_COLOR }}>
            {lastMa25 != null ? fmtPrice(lastMa25, priceDec) : "—"}
          </span>
        </span>
        {costLines.map((cl, i) => (
          <span key={`lg${i}`} style={{ color: cl.color }}>
            {`┄ ${cl.label} ${fmtPrice(cl.price, priceDec)}`}
          </span>
        ))}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className={
          fill
            ? "block min-h-0 w-full max-w-full flex-1"
            : "block h-[240px] w-full max-w-full sm:h-[300px]"
        }
        preserveAspectRatio="none"
        role="img"
        aria-label="K 线图（含 MA7 与 MA25 均线）"
      >
        {gridVals.map((v, i) => (
          <g key={i}>
            <line x1={0} x2={W} y1={y(v)} y2={y(v)} stroke="rgba(255,255,255,0.05)" strokeWidth={0.7} />
          </g>
        ))}
        {candles.map((c, i) => {
          const x = i * step + step / 2;
          const up = c.c >= c.o;
          const color = up ? UP : DOWN;
          const volH = maxVol > 0 ? (c.v / maxVol) * (VOL_H - 4) : 0;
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
              <rect
                x={x - bodyW / 2}
                y={H - volH}
                width={bodyW}
                height={Math.max(0.5, volH)}
                fill={color}
                opacity={0.38}
              />
            </g>
          );
        })}
        <polyline points={maLine(7)} fill="none" stroke={MA7_COLOR} strokeWidth={1} opacity={0.65} />
        <polyline points={maLine(25)} fill="none" stroke={MA25_COLOR} strokeWidth={1} opacity={0.55} />
        {last && (
          <line
            x1={0} x2={W} y1={y(last.c)} y2={y(last.c)}
            stroke={ACCENT} strokeWidth={0.8} strokeDasharray="4 4" opacity={0.7}
          />
        )}
        {costLines.map((cl, i) => {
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
        {(() => {
          const perCandle = new Map<number, number>();
          return markers.flatMap((m, mi) => {
            const idx = candles.findIndex(
              (c) => m.t >= c.t && m.t < c.t + intervalMs,
            );
            if (idx < 0) return [];
            const c = candles[idx];
            if (!c) return [];
            const seen = perCandle.get(idx) ?? 0;
            perCandle.set(idx, seen + 1);
            const x = idx * step + step / 2;
            const color = m.buy ? UP : DOWN;
            const cy = m.buy
              ? Math.min(y(c.l) + 13 + seen * 15, plotH - 8)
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
                <circle cx={x} cy={cy} r={8} fill={color} stroke="#000000" strokeWidth={1.2} />
                <text
                  x={x} y={cy + 3.5} textAnchor="middle"
                  fill="#ffffff" fontSize={9.5} fontWeight={700}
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
            fill="#8a8a93" fontSize={10} className="num"
          >
            {fmtPrice(v, priceDec)}
          </text>
        ))}
        {last && (
          <text x={6} y={H - VOL_H - 14} fill="#8a8a93" fontSize={10} className="num">
            {`最新 ${fmtPrice(last.c, priceDec)}`}
          </text>
        )}
      </svg>
      {picked && (
        <p className="num mt-1 text-[11px]" style={{ color: picked.buy ? UP : DOWN }}>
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
              className="min-h-[26px] rounded-full px-3 text-[12px] font-medium transition-all active:scale-[0.96]"
              style={
                mode === o.key
                  ? { background: "var(--accent)", color: "var(--on-accent)" }
                  : { color: "var(--dim)" }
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
          { label: "历史最高", value: hiV, t: hiRaw.t, color: UP },
          { label: "历史最低", value: loV, t: loRaw.t, color: DOWN },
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
              className="truncate text-[13px] font-semibold leading-tight"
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
              <stop offset="0%" stopColor={UP} stopOpacity={0.26} />
              <stop offset="45%" stopColor={UP} stopOpacity={0.12} />
              <stop offset="100%" stopColor={UP} stopOpacity={0.015} />
            </linearGradient>
            {/* Rose wash for the pocket where the curve dips below the
                100k baseline (and for a curve living entirely below it). */}
            <linearGradient
              id={`eqWashDown-${uid}`}
              gradientUnits="userSpaceOnUse"
              x1="0" y1={baseInRange ? yBase : TOP} x2="0" y2={plotBot}
            >
              <stop offset="0%" stopColor={DOWN} stopOpacity={0.32} />
              <stop offset="100%" stopColor={DOWN} stopOpacity={0.08} />
            </linearGradient>
            {/* Dot-matrix fill over the wash: sparse and faint just under
                the line, thinning out downward via a luminance mask. */}
            <pattern
              id={`eqDotsUp-${uid}`}
              width={11} height={11} patternUnits="userSpaceOnUse"
            >
              <circle cx={5.5} cy={5.5} r={1.15} fill={UP} />
            </pattern>
            <pattern
              id={`eqDotsDown-${uid}`}
              width={11} height={11} patternUnits="userSpaceOnUse"
            >
              <circle cx={5.5} cy={5.5} r={1.15} fill={DOWN} />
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
                fill="#121214"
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
                fill="#8a8a93" fontSize={9} className="num"
                stroke="#121214" strokeWidth={3} paintOrder="stroke"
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
            stroke={UP}
            strokeWidth={4.5}
            strokeOpacity={0.18}
            strokeLinejoin="round"
            strokeLinecap="round"
            style={{ filter: "blur(2.5px)" }}
          />
          <path
            d={d}
            fill="none"
            stroke={UP}
            strokeWidth={3}
            strokeLinejoin="round"
            strokeLinecap="round"
            style={{ filter: "drop-shadow(0 0 4px rgba(184,241,53,0.45))" }}
          />
          {pts[0] && (
            <circle cx={pts[0].x} cy={pts[0].y} r={3} fill="#ffffff" stroke="#000000" strokeWidth={1.2} />
          )}
          {hiP && maxI !== n - 1 && (
            <>
              <circle cx={hiP.x} cy={hiP.y} r={3} fill={UP} stroke="#000000" strokeWidth={1.2} />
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
                    fill={UP} fontSize={11} fontWeight={600} className="num"
                  >
                    {fmtMoney(hiV)}
                  </text>
                </>
              )}
            </>
          )}
          {loP && loP !== hiP && minI !== n - 1 && (
            <>
              <circle cx={loP.x} cy={loP.y} r={3} fill={DOWN} stroke="#000000" strokeWidth={1.2} />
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
                    fill={DOWN} fontSize={11} fontWeight={600} className="num"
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
              <circle cx={lastP.x} cy={lastP.y} r={3.5} fill={UP} stroke="#000000" strokeWidth={1.2} />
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
              fill="#8a8a93" fontSize={10} className="num"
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
            className="min-h-[28px] shrink-0 rounded-full border border-[var(--border)] px-3 text-[12px] font-medium text-[var(--dim)] transition-all active:scale-[0.96]"
          >
            {archived ? "看开始" : "看开户"}
          </button>
        ) : (
          <button
            type="button"
            onClick={jumpToEnd}
            className="min-h-[28px] shrink-0 rounded-full bg-[var(--accent)] px-3 text-[12px] font-semibold text-[var(--on-accent)] transition-all active:scale-[0.96]"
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
      className="toast-in fixed inset-x-0 bottom-6 z-50 mx-auto w-fit max-w-[92vw] rounded-full border px-5 py-2.5 text-sm shadow-2xl"
      style={{
        background: "#1c1c1f",
        borderColor: toast.kind === "ok" ? UP : DOWN,
        color: "var(--text)",
      }}
      role="status"
    >
      {toast.text}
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

function RefreshIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
      <path d="M21 3v5h-5" />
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
      className="flex rounded-full bg-[#000000] p-1"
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
            className="min-h-[34px] flex-1 rounded-full px-2 text-sm font-medium transition-all active:scale-[0.97]"
            style={{
              background: active ? "var(--surface2)" : "transparent",
              color: active ? (o.color ?? ACCENT) : "var(--dim)",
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
            className="min-h-[44px] flex-1 rounded-full text-[15px] font-semibold transition-all active:scale-[0.97]"
            style={{
              background: active ? o.color : "var(--surface2)",
              color: active ? (o.color === UP ? "#000000" : "#ffffff") : "var(--dim)",
              opacity: active ? 1 : 0.8,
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
  "num w-full rounded-full border border-[var(--border)] bg-[#000000] px-4 py-2.5 text-right text-[15px] text-[var(--text)] outline-none transition-colors placeholder:text-[#55555e] focus:border-[#b8f135]";

function OrderPanel({
  state,
  symbol,
  ticker,
  showToast,
}: {
  state: State;
  symbol: string;
  ticker: Ticker | undefined;
  showToast: (kind: "ok" | "err", text: string) => void;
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

  const pctButtons = (onPick: (f: number) => void) => (
    <div className="flex rounded-full bg-[#000000] p-1" role="group" aria-label="按比例快捷填入">
      {[0.25, 0.5, 0.75, 1].map((f) => (
        <button
          key={f}
          type="button"
          aria-label={`使用 ${f * 100}%`}
          onClick={() => onPick(f)}
          className="min-h-[30px] flex-1 rounded-full text-xs text-[var(--dim)] transition-all hover:bg-[var(--surface2)] hover:text-[var(--text)] active:scale-[0.95]"
        >
          {f * 100}%
        </button>
      ))}
    </div>
  );

  return (
    <div className="min-w-0 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-4">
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
              { key: "buy", label: "买入", color: UP },
              { key: "sell", label: "卖出", color: DOWN },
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
              <div className="mt-1.5">
                {pctButtons((f) =>
                  // Fee is charged on top of the amount, so 100% must leave
                  // room for the 0.1% fee or the server rejects the order.
                  setAmount(String(Math.floor((cash / 1.001) * f * 100) / 100)),
                )}
              </div>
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
              <div className="mt-1.5">
                {pctButtons((f) =>
                  setSellQty(String(Math.floor((holding?.qty ?? 0) * f * 10 ** qtyDec) / 10 ** qtyDec)),
                )}
              </div>
            </div>
          )}
          <div className="space-y-1.5 rounded-[var(--radius)] bg-[#000000] px-3.5 py-3 text-xs text-[var(--dim)]">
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
              className="w-full rounded-full border border-[var(--border)] bg-[#000000] px-4 py-2.5 text-[14px] text-[var(--text)] outline-none transition-colors placeholder:text-[#55555e] focus:border-[#b8f135]"
              placeholder="为什么下这一单？"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <button
            type="button"
            onClick={submitSpot}
            disabled={spotMut.isPending}
            className="min-h-[50px] w-full rounded-full text-base font-bold disabled:opacity-40 transition-all active:scale-[0.98]"
            style={{
              background: spotSide === "buy" ? UP : DOWN,
              color: spotSide === "buy" ? "#000000" : "#ffffff",
            }}
          >
            {spotMut.isPending ? "提交中…" : `${spotSide === "buy" ? "买入" : "卖出"} ${symbol}`}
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
              { key: "long", label: "开多", color: UP },
              { key: "short", label: "开空", color: DOWN },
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
              <span className="num" style={{ color: ACCENT }}>{leverage} 倍</span>
            </span>
            <div className="flex gap-1.5" role="group" aria-label="杠杆倍数">
              {[1, 2, 3, 5, 10, 15, 20].map((l) => (
                <button
                  key={l}
                  type="button"
                  aria-label={`${l}倍杠杆`}
                  aria-pressed={leverage === l}
                  onClick={() => setLeverage(l)}
                  className="min-h-[34px] flex-1 rounded-full text-[13px] font-semibold transition-all active:scale-[0.93]"
                  style={{
                    background: leverage === l ? ACCENT : "var(--surface2)",
                    color: leverage === l ? "#000000" : "var(--dim)",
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
            <div className="mt-1.5">
              {pctButtons((f) =>
                // Margin + open fee (margin × leverage × 0.05%) come out of
                // the same cash, so scale 100% down to leave room for the fee.
                setMargin(
                  String(
                    Math.floor((cash / (1 + leverage * 0.0005)) * f * 100) / 100,
                  ),
                ),
              )}
            </div>
          </div>
          <div className="space-y-1.5 rounded-[var(--radius)] bg-[#000000] px-3.5 py-3 text-xs text-[var(--dim)]">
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
              <span className="num" style={{ color: WARN }}>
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
              className="w-full rounded-full border border-[var(--border)] bg-[#000000] px-4 py-2.5 text-[14px] text-[var(--text)] outline-none transition-colors placeholder:text-[#55555e] focus:border-[#b8f135]"
              placeholder="为什么开这一仓？看到什么信号？"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <button
            type="button"
            onClick={submitFutures}
            disabled={futMut.isPending}
            className="min-h-[50px] w-full rounded-full text-base font-bold disabled:opacity-40 transition-all active:scale-[0.98]"
            style={{
              background: futSide === "long" ? UP : DOWN,
              color: futSide === "long" ? "#000000" : "#ffffff",
            }}
          >
            {futMut.isPending
              ? "提交中…"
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
}: {
  symbol: string;
  ticker: Ticker | undefined;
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
    <div
      key={`${side}${i}`}
      className="num relative flex items-center justify-between px-1 py-px text-[11px] leading-[15px]"
    >
      <span
        className="absolute inset-y-0 right-0"
        style={{
          width: `${Math.max(2, (lv.qty / maxQty) * 100)}%`,
          background:
            side === "ask" ? "rgba(255,77,126,0.13)" : "rgba(184,241,53,0.13)",
        }}
        aria-hidden
      />
      <span className="relative" style={{ color: side === "ask" ? DOWN : UP }}>
        {fmtPrice(lv.price, priceDec)}
      </span>
      <span className="relative text-[var(--text)]">
        {fmtQty(lv.qty, qtyDec)}
      </span>
    </div>
  );

  return (
    <section
      aria-label="盘口深度"
      className="min-w-0 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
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
            <p className="py-4 text-center text-xs" style={{ color: DOWN }}>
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
              <li><strong className="text-[var(--text)]">盘口与图表标记</strong>：盘口为交易所公开深度数据（显示买卖各 7 档，随行情一同刷新，点标题栏可收起）；K 线右上角按钮可进入大图模式（支持横屏与强制横置）；K 线上的虚线是你的持仓成本线（合约开仓价 / 现货平均成本），B / S 圆点是历史成交标记（绿色 B 为买入 / 开多，红色 S 为卖出 / 开空），点击标记可看成交价与时间，落在当前周期可见范围之外的成交不显示标记。</li>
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

const REVIEW_STATUS: Record<string, { label: string; color: string }> = {
  open: { label: "持仓中", color: WARN },
  closed: { label: "已平仓", color: UP },
  liquidated: { label: "已爆仓", color: DOWN },
  filled: { label: "已成交", color: UP },
  reset: { label: "重置清仓", color: "#8a8a93" },
};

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
    "w-full rounded-[var(--radius)] border border-[var(--border)] bg-[#000000] px-3.5 py-2.5 text-[14px] leading-relaxed text-[var(--text)] outline-none transition-colors placeholder:text-[#55555e] focus:border-[#b8f135]";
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
        className="min-h-[40px] rounded-full px-5 text-sm font-bold transition-all active:scale-[0.97] disabled:opacity-40"
        style={{ background: ACCENT, color: "#000000" }}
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
    hold: "rgba(184,241,53,0.055)",
    post: "rgba(255,77,126,0.045)",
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
                fill="#8a8a93" fontSize={10.5}
              >
                {bandLabel(b.phase)}
              </text>
            )}
          </g>
        ))}
        {gridVals.map((v, i) => (
          <g key={`g${i}`}>
            <line x1={0} x2={W} y1={y(v)} y2={y(v)} stroke="rgba(255,255,255,0.05)" strokeWidth={0.7} />
            <text x={6} y={y(v) - 3} fill="#8a8a93" fontSize={10} className="num">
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
          const color = up ? UP : DOWN;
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
          { price: openPrice, label: kind === "spot" ? "成交价" : "开仓价", color: isLongSide ? UP : DOWN },
          ...(closePrice != null
            ? [{ price: closePrice, label: "平仓价", color: isLongSide ? DOWN : UP }]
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
          { t: openMs, label: kind === "spot" ? "成交" : "开仓", color: isLongSide ? UP : DOWN },
          ...(closeMs != null
            ? [{ t: closeMs, label: "平仓", color: isLongSide ? DOWN : UP }]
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
              stroke={lastUpnl >= 0 ? UP : DOWN} strokeWidth={1.6}
            />
            <text x={6} y={upnlTop + 11} fill="#8a8a93" fontSize={10}>
              持仓浮盈
            </text>
            <text x={W - 6} y={upnlTop + 11} textAnchor="end" fill="#8a8a93" fontSize={10} className="num">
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
            className="min-h-[34px] rounded-full px-3.5 text-[13px] font-medium transition-all active:scale-[0.97]"
            style={{
              background: view === o.key ? "var(--surface2)" : "#000000",
              color: view === o.key ? ACCENT : "var(--dim)",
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
          <p className="py-6 text-center text-sm" style={{ color: DOWN }}>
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
      <p className="py-4 text-center text-sm" style={{ color: DOWN }}>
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
      color: isLongSide ? UP : DOWN,
    },
  ];
  if (r.closePrice != null) {
    costLines.push({
      price: r.closePrice,
      label: r.status === "liquidated" ? "爆仓价" : "平仓价",
      color: isLongSide ? DOWN : UP,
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
          className="flex rounded-full bg-[#000000] p-1"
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
              className="min-h-[34px] rounded-full px-3.5 text-sm font-medium transition-all active:scale-[0.97] disabled:opacity-35"
              style={{
                background: snapPick === o.key ? "var(--surface2)" : "transparent",
                color: snapPick === o.key ? ACCENT : "var(--dim)",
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
          <span style={{ color: isLongSide ? UP : DOWN }}>
            {r.kind === "spot" ? "成交" : "开仓"} {fmtDateTime(r.openMs)} @ {fmtPrice(r.openPrice, dec)}
            {openInRange ? "" : "（不在本图范围）"}
          </span>
          {r.closeMs != null && r.closePrice != null && (
            <span style={{ color: isLongSide ? DOWN : UP }}>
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
      <p className="py-6 text-center text-sm" style={{ color: DOWN }}>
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
        const st = REVIEW_STATUS[r.status] ?? { label: r.status, color: "#8a8a93" };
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
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="num text-sm">
                  <span className="font-medium">{r.symbol}/USDT</span>{" "}
                  <span style={{ color: isLongSide ? UP : DOWN }}>
                    {reviewSideLabel(r)}
                  </span>{" "}
                  <span className="text-[var(--dim)]">
                    {fmtPrice(r.openPrice, r.priceDec)}
                    {r.closePrice != null
                      ? ` → ${fmtPrice(r.closePrice, r.priceDec)}`
                      : ""}
                    {" · "}
                    {fmtDateTime(r.openMs)}
                    {r.closeMs != null ? ` → ${fmtDateTime(r.closeMs)}` : ""}
                  </span>
                </div>
                <span className="flex items-center gap-2">
                  {r.netPnl != null && (
                    <span
                      className="num text-sm font-semibold"
                      style={{ color: pnlColor(r.netPnl) }}
                    >
                      {fmtSigned(r.netPnl)}
                    </span>
                  )}
                  <span
                    className="rounded-full px-2 py-0.5 text-xs font-medium"
                    style={{ color: st.color, border: `1px solid ${st.color}` }}
                  >
                    {st.label}
                  </span>
                  <ChevronIcon open={expanded} />
                </span>
              </div>
              <div className="num mt-1 flex flex-wrap gap-x-3 text-xs text-[var(--dim)]">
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
                {r.hasReason && <span style={{ color: ACCENT }}>已写开仓理由</span>}
                {r.hasNote && <span style={{ color: ACCENT }}>已写复盘笔记</span>}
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

const ORDER_STATUS: Record<string, { label: string; color: string }> = {
  pending: { label: "挂单中", color: WARN },
  filled: { label: "已成交", color: UP },
  cancelled: { label: "已撤销", color: "#8a8a93" },
  liquidated: { label: "已爆仓", color: DOWN },
};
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

function BottomTabs({
  state,
  onClosePosition,
  onCancelOrder,
  cancellingId,
  showToast,
}: {
  state: State;
  onClosePosition: (p: Position) => void;
  onCancelOrder: (id: number) => void;
  cancellingId: number | null;
  showToast: (kind: "ok" | "err", text: string) => void;
}) {
  const [tab, setTab] = useState<"positions" | "pending" | "orders" | "bills" | "reviews" | "history">("positions");
  const [openHistoryId, setOpenHistoryId] = useState<number | null>(null);
  const pending = state.orders.filter((o) => o.status === "pending");
  const tickerOf = (s: string) => state.tickers.find((t) => t.symbol === s);
  const tabs = [
    { key: "positions" as const, label: `持仓 (${state.positions.length + state.holdings.length})` },
    { key: "pending" as const, label: `挂单 (${pending.length})` },
    { key: "orders" as const, label: "订单" },
    { key: "bills" as const, label: "账单" },
    { key: "reviews" as const, label: "复盘" },
    { key: "history" as const, label: "历史" },
  ];
  return (
    <section className="mt-4 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-2.5 sm:p-3">
      <div
        className="flex gap-1 overflow-x-auto rounded-full bg-[#000000] p-1"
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
            className="min-h-[36px] flex-1 whitespace-nowrap rounded-full px-1 text-[13px] font-medium transition-all active:scale-[0.96] sm:px-3"
            style={{
              background: tab === t.key ? ACCENT : "transparent",
              color: tab === t.key ? "#000000" : "var(--dim)",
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
              <p className="py-6 text-center text-sm text-[var(--dim)]">暂无持仓，去右侧面板下第一单</p>
            )}
            {state.positions.map((p) => {
              const tk = tickerOf(p.symbol);
              const dec = tk?.priceDec ?? 2;
              const ratioColor =
                p.marginRatioPct <= 1.5 ? DOWN : p.marginRatioPct <= 5 ? WARN : "var(--dim)";
              return (
                <article
                  key={p.id}
                  className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface2)] p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[15px] font-semibold">{p.symbol}/USDT 永续</span>
                      <span
                        className="rounded-full px-2 py-0.5 text-xs font-semibold"
                        style={{
                          background: p.side === "long" ? UP : DOWN,
                          color: p.side === "long" ? "#000000" : "#ffffff",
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
                    <button
                      type="button"
                      onClick={() => onClosePosition(p)}
                      className="min-h-[36px] rounded-full border border-[var(--border)] px-4 text-sm text-[var(--text)] transition-all hover:border-[#ff4d7e] hover:text-[#ff4d7e] active:scale-[0.96]"
                    >
                      一键平仓
                    </button>
                  </div>
                  <div className="num mt-2 grid grid-cols-3 gap-x-3 gap-y-1.5 text-xs sm:grid-cols-5">
                    <span className="text-[var(--dim)]">开仓价<br /><span className="text-[13px] text-[var(--text)]">{fmtPrice(p.entryPrice, dec)}</span></span>
                    <span className="text-[var(--dim)]">最新价<br /><span className="text-[13px] text-[var(--text)]">{fmtPrice(p.price, dec)}</span></span>
                    <span className="text-[var(--dim)]">数量<br /><span className="text-[13px] text-[var(--text)]">{fmtQty(p.qty, tk?.qtyDec ?? 4)}</span></span>
                    <span className="text-[var(--dim)]">保证金<br /><span className="text-[13px] text-[var(--text)]">{fmtMoney(p.margin)}</span></span>
                    <span className="text-[var(--dim)]">未实现盈亏<br /><span className="text-[13px]" style={{ color: pnlColor(p.upnl) }}>{fmtSigned(p.upnl)} ({fmtPct(p.upnlPct)})</span></span>
                    <span className="text-[var(--dim)]">预估爆仓价<br /><span className="text-[13px]" style={{ color: WARN }}>{fmtPrice(p.liqPrice, dec)}</span></span>
                    <span className="text-[var(--dim)]">保证金率<br /><span className="text-[13px]" style={{ color: ratioColor }}>{p.marginRatioPct.toFixed(2)}%</span></span>
                    <span className="text-[var(--dim)]">已结资金费<br /><span className="text-[13px] text-[var(--text)]">{fmtSigned(-p.fundingPaid)}</span></span>
                  </div>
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
                    <span className="text-[15px] font-semibold">{h.symbol}/USDT 现货</span>
                  </div>
                  <div className="num mt-2 grid grid-cols-3 gap-x-3 gap-y-1.5 text-xs sm:grid-cols-5">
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
                    <span style={{ color: o.side === "buy" || o.side === "long" ? UP : DOWN }}>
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
                    className="min-h-[36px] rounded-full border border-[var(--border)] px-4 text-sm transition-all hover:border-[#ff4d7e] hover:text-[#ff4d7e] active:scale-[0.96] disabled:opacity-50"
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
              const st = ORDER_STATUS[o.status] ?? { label: o.status, color: "#8a8a93" };
              const tk = tickerOf(o.symbol);
              const dec = tk?.priceDec ?? 2;
              const shownPrice = o.fillPrice ?? o.limitPrice;
              return (
                <div
                  key={o.id}
                  className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface2)] px-3.5 py-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="num text-sm">
                      <span className="font-medium">{o.symbol}/USDT</span>{" "}
                      <span className="text-[var(--dim)]">
                        {o.market === "spot" ? "现货" : "合约"} · {sideLabel(o)}
                        {o.leverage ? ` ${o.leverage}×` : ""} · {o.type === "market" ? "市价" : "限价"}
                        {o.note ? ` · ${o.note}` : ""}
                      </span>
                    </div>
                    <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ color: st.color, border: `1px solid ${st.color}` }}>
                      {st.label}
                    </span>
                  </div>
                  <div className="num mt-1 text-xs text-[var(--dim)]">
                    {shownPrice != null ? `价格 ${fmtPrice(shownPrice, dec)} · ` : ""}
                    数量 {fmtQty(o.qty, tk?.qtyDec ?? 4)} · 金额 {fmtMoney(o.amountUsdt)} USDT · 手续费 {fmtMoney(o.fee)}
                    {o.netPnl != null && (
                      <> · 净盈亏 <span style={{ color: pnlColor(o.netPnl) }}>{fmtSigned(o.netPnl)}</span></>
                    )}
                    {" · "}{fmtDateTime(o.filledMs ?? o.createdMs)}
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
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm">
                    <span className="mr-2 rounded-full bg-[#000000] px-2 py-0.5 text-xs text-[var(--dim)]">
                      {BILL_KIND[b.kind] ?? b.kind}
                    </span>
                    {b.description}
                  </span>
                  <span className="num text-sm font-semibold" style={{ color: pnlColor(b.net) }}>
                    {fmtSigned(b.net)} USDT
                  </span>
                </div>
                <div className="num mt-1.5 grid grid-cols-5 gap-1 text-[11px] text-[var(--dim)]">
                  <span>毛盈亏<br /><span className="text-xs" style={{ color: pnlColor(b.grossPnl) }}>{fmtSigned(b.grossPnl)}</span></span>
                  <span>手续费<br /><span className="text-xs text-[var(--text)]">-{fmtMoney(b.fee)}</span></span>
                  <span>滑点成本<br /><span className="text-xs text-[var(--text)]">-{fmtMoney(b.slippage)}</span></span>
                  <span>资金费<br /><span className="text-xs" style={{ color: pnlColor(-b.funding) }}>{fmtSigned(-b.funding)}</span></span>
                  <span>时间<br /><span className="text-xs text-[var(--text)]">{fmtDateTime(b.createdMs)}</span></span>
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
                <div className="num flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span>
                    第 {state.history.length - i} 轮
                    <span className="ml-2 text-xs text-[var(--dim)]">
                      {fmtDateTime(h.startedMs)} → {fmtDateTime(h.endedMs)}
                    </span>
                  </span>
                  <span className="text-xs text-[var(--dim)]">
                    最终净值 <span className="text-[13px] text-[var(--text)]">{fmtMoney(h.finalEquity)}</span>
                    {" · "}总盈亏 <span style={{ color: pnlColor(h.totalPnl) }}>{fmtSigned(h.totalPnl)}</span>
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
                      className="min-h-[30px] rounded-full border border-[var(--border)] px-3 text-xs font-medium text-[var(--dim)] transition-all active:scale-[0.96]"
                    >
                      {openHistoryId === h.id ? "收起曲线" : "资产曲线"}
                    </button>
                  )}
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

export function App() {
  const queryClient = useQueryClient();
  const [toast, showToast] = useToast();
  const [symbol, setSymbol] = useState<string>("BTC");
  const [interval, setIntervalKey] = useState<IntervalKey>("15m");
  const [closeTarget, setCloseTarget] = useState<Position | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [chartFull, setChartFull] = useState(false);
  const [chartRotated, setChartRotated] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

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
      api.getKlines({ symbol: symbol as (typeof SYMBOLS)[number], interval }),
    refetchInterval: 60000,
  });

  const state = stateQ.data;
  const ticker = state?.tickers.find((t) => t.symbol === symbol);
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["state"] });
    queryClient.invalidateQueries({ queryKey: ["reviews"] });
  };

  const closeMut = useMutation({
    mutationFn: async (id: number) => api.closePosition({ positionId: id }),
    onSuccess: (r) => {
      showToast("ok", r.message);
      setCloseTarget(null);
      invalidate();
    },
    onError: (e) => {
      showToast("err", e instanceof Error ? e.message : String(e));
      setCloseTarget(null);
    },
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

  const closeEstimate = useMemo(() => {
    if (!closeTarget) return null;
    const exec =
      closeTarget.side === "long"
        ? closeTarget.price * 0.9995
        : closeTarget.price * 1.0005;
    const fee = closeTarget.qty * exec * 0.0005;
    const dir = closeTarget.side === "long" ? 1 : -1;
    const gross = dir * (exec - closeTarget.entryPrice) * closeTarget.qty;
    const net = gross - fee;
    return { exec, fee, net };
  }, [closeTarget]);

  const costLines = useMemo<CostLine[]>(() => {
    if (!state) return [];
    const lines: CostLine[] = [];
    for (const p of state.positions.filter((p) => p.symbol === symbol)) {
      lines.push({
        price: p.entryPrice,
        label: `合约${p.side === "long" ? "多" : "空"} ${p.leverage}× 开仓价`,
        color: p.side === "long" ? UP : DOWN,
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
        return {
          t,
          buy: o.side === "buy" || o.side === "long",
          text: `${o.market === "spot" ? "现货" : "合约"}${sideLabel(o)}${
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

  const intervalGroup = (
    <div className="flex gap-1 rounded-full bg-[#000000] p-1" role="group" aria-label="K线周期">
      {INTERVALS.map((iv) => (
        <button
          key={iv.key}
          type="button"
          aria-pressed={interval === iv.key}
          onClick={() => setIntervalKey(iv.key)}
          className="min-h-[30px] rounded-full px-3 text-xs font-medium transition-all active:scale-[0.95]"
          style={{
            background: interval === iv.key ? ACCENT : "transparent",
            color: interval === iv.key ? "#000000" : "var(--dim)",
          }}
        >
          {iv.label}
        </button>
      ))}
    </div>
  );

  const chartBody = klinesQ.data ? (
    <KlineChart
      candles={klinesQ.data.candles}
      priceDec={ticker?.priceDec ?? 2}
      costLines={costLines}
      markers={tradeMarkers}
      intervalMs={INTERVAL_MS[interval]}
      chartKey={`${symbol}-${interval}`}
    />
  ) : (
    <div className="flex h-[240px] items-center justify-center text-sm text-[var(--dim)]">
      {klinesQ.error ? "K 线加载失败，稍后自动重试" : "K 线加载中…"}
    </div>
  );

  return (
    <div className="min-h-screen overflow-x-clip bg-[var(--bg)] text-[var(--text)]">
      {/* slim top bar: badge + quiet circular / capsule actions */}
      <header
        className="sticky top-0 z-40 border-b border-[var(--border)] bg-[rgba(0,0,0,0.92)] backdrop-blur"
        style={{
          paddingTop: "calc(max(env(safe-area-inset-top), 8px) + 12px)",
        }}
      >
        <div className="mx-auto flex max-w-[1440px] items-center gap-3 px-4 py-2.5">
          <span
            className="rounded-full px-3 py-1 text-xs font-bold tracking-wide"
            style={{ background: "rgba(184,241,53,0.12)", color: ACCENT, border: `1px solid ${ACCENT}` }}
          >
            模拟盘 · 虚拟资金
          </span>
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              aria-label="刷新行情"
              title="刷新行情"
              onClick={() => {
                void stateQ.refetch();
                void klinesQ.refetch();
                void queryClient.invalidateQueries({ queryKey: ["depth"] });
              }}
              className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)] transition-all hover:border-[#b8f135] hover:text-[#b8f135] active:scale-[0.93]"
            >
              <span className={stateQ.isFetching ? "animate-spin" : undefined}>
                <RefreshIcon />
              </span>
            </button>
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => setResetOpen(true)}
              className="min-h-[38px] rounded-full border px-4 text-[13px] transition-all active:scale-[0.96]"
              style={{
                borderColor: "rgba(255,77,126,0.22)",
                color: "rgba(255,120,155,0.55)",
              }}
            >
              重置账户
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-4 pb-10 pt-4">
        {stateQ.isPending && (
          <p className="py-16 text-center text-sm text-[var(--dim)]">
            正在接入行情与账户数据…
          </p>
        )}
        {stateQ.error && !state && (
          <div className="py-16 text-center">
            <p className="text-sm text-[#ff4d7e]">加载失败，请重试</p>
            <button
              type="button"
              onClick={() => void stateQ.refetch()}
              className="mt-3 min-h-[42px] rounded-full border border-[var(--border)] px-5 text-sm transition-all hover:border-[#b8f135] hover:text-[#b8f135] active:scale-[0.96]"
            >
              重新加载
            </button>
          </div>
        )}

        {state && (
          <>
            {/* asset overview card: total equity is the visual center,
                PnL secondary, sub-balances and the equity curve below */}
            <section
              aria-label="资产总览"
              className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-5"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="text-[13px] text-[var(--dim)]">总资产</span>
                <span className="num text-[11px] text-[var(--dim)]">
                  行情来源 {sourceLabel} · 更新于 {fmtTime(state.updatedMs)}
                  {!state.marketOk ? " · 行情源暂时不可用，显示上次账户状态" : ""}
                </span>
              </div>
              <div className="num mt-2 flex flex-wrap items-baseline gap-x-2">
                <span className="text-[42px] font-bold leading-none tracking-tight">
                  {acc ? eqInt : "—"}
                </span>
                {acc && (
                  <span className="text-xl font-medium text-[var(--dim)]">.{eqDec}</span>
                )}
                <span className="text-sm" style={{ color: "#8E9297" }}>USDT</span>
              </div>
              <div className="num mt-2.5 text-sm">
                <span className="mr-1.5 text-xs text-[var(--dim)]">总盈亏</span>
                <span
                  className="font-semibold"
                  style={{ color: acc ? pnlColor(acc.totalPnl) : undefined }}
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
                    <div className="text-[11px] text-[var(--dim)]">{s.label}</div>
                    <div className="mt-0.5 text-[15px] font-medium">
                      {s.value != null ? fmtMoney(s.value) : "—"}
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-2">
                <EquityChart
                  curve={state.equityCurve}
                  liveEquity={acc?.totalEquity ?? 0}
                  liveMs={state.updatedMs}
                />
              </div>
            </section>

            <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_250px_320px] xl:grid-cols-[minmax(0,1fr)_290px_340px]">

              {/* chart: one big rounded container — symbol strip, price,
                  stats and the K-line layered inside */}
              <section className="min-w-0 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-4">
                <nav
                  aria-label="币种列表"
                  className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-3"
                >
                  {state.tickers.map((t) => {
                    const active = t.symbol === symbol;
                    return (
                      <button
                        key={t.symbol}
                        type="button"
                        onClick={() => setSymbol(t.symbol)}
                        aria-pressed={active}
                        className="num min-h-[54px] shrink-0 rounded-[var(--radius)] border px-1.5 py-2 text-left transition-all active:scale-[0.96]"
                        style={{
                          borderColor: active ? ACCENT : "transparent",
                          background: active ? "rgba(184,241,53,0.10)" : "var(--surface2)",
                        }}
                      >
                        <span className="flex items-baseline justify-between gap-1">
                          <span
                            className="text-[13px] font-semibold"
                            style={{ color: active ? ACCENT : "var(--text)" }}
                          >
                            {t.symbol}
                            <span className="ml-0.5 text-[10px] font-normal text-[var(--dim)]">/USDT</span>
                          </span>
                          <span style={{ color: pnlColor(t.changePct) }} className="text-[11px]">
                            {fmtPct(t.changePct)}
                          </span>
                        </span>
                        <span
                          className="mt-0.5 block text-[13px]"
                          style={{ color: active ? "var(--text)" : "var(--dim)" }}
                        >
                          {fmtPrice(t.price, t.priceDec)}
                        </span>
                      </button>
                    );
                  })}
                  {state.tickers.length === 0 && (
                    <p className="px-2 py-4 text-sm text-[var(--dim)]">行情源暂时不可用</p>
                  )}
                </nav>
                <div className="flex flex-wrap items-start justify-between gap-2 border-t border-[var(--border)] pt-3">
                  <div>
                    <div className="text-sm font-semibold text-[var(--dim)]">
                      {symbol}
                      <span className="font-normal">/USDT</span>
                    </div>
                    <div className="num mt-1 flex flex-wrap items-baseline gap-x-2.5">
                      <span
                        className="text-[34px] font-bold leading-none tracking-tight"
                        style={{ color: UP }}
                      >
                        {ticker ? fmtPrice(ticker.price, ticker.priceDec) : "—"}
                      </span>
                      {ticker && (
                        <span
                          className="rounded-full px-2 py-0.5 text-xs font-semibold"
                          style={{
                            color: pnlColor(ticker.changePct),
                            background:
                              ticker.changePct >= 0
                                ? "rgba(184,241,53,0.12)"
                                : "rgba(255,77,126,0.12)",
                          }}
                        >
                          {fmtPct(ticker.changePct)}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-start gap-1.5">
                    {intervalGroup}
                    <button
                      type="button"
                      onClick={() => setChartFull(true)}
                      aria-label="全屏查看 K 线"
                      title="全屏查看 K 线"
                      className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)] transition-all hover:border-[#b8f135] hover:text-[#b8f135] active:scale-[0.93]"
                    >
                      <ExpandIcon />
                    </button>
                  </div>
                </div>
                {ticker && (
                  <>
                    <div className="num mt-3 grid grid-cols-2 gap-x-3 gap-y-3 border-t border-[var(--border)] pt-3 min-[480px]:grid-cols-4">
                      <div>
                        <div className="text-[10px] text-[var(--dim)]">24h 最高</div>
                        <div className="mt-0.5 text-[13px] font-medium">
                          {fmtPrice(ticker.high, ticker.priceDec)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[var(--dim)]">24h 最低</div>
                        <div className="mt-0.5 text-[13px] font-medium">
                          {fmtPrice(ticker.low, ticker.priceDec)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[var(--dim)]">24h 涨跌</div>
                        <div
                          className="mt-0.5 text-[13px] font-medium"
                          style={{ color: pnlColor(chgAmt) }}
                        >
                          {fmtSigned(chgAmt)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[var(--dim)]">24h 成交额</div>
                        <div className="mt-0.5 text-[13px] font-medium">
                          {(ticker.volumeQuote / 1_000_000).toFixed(1)}M
                        </div>
                      </div>
                    </div>
                    <div className="num mt-2 flex flex-wrap items-baseline gap-x-1.5 text-[11px] leading-relaxed text-[var(--dim)]">
                      <span>
                        资金费率{" "}
                        <span style={{ color: pnlColor(-ticker.fundingRate) }}>
                          {(ticker.fundingRate * 100).toFixed(4)}%
                        </span>
                      </span>
                      <span aria-hidden>·</span>
                      <span>
                        下次结算倒计时{" "}
                        <span style={{ color: ACCENT }}>
                          {fmtCountdown(state.nextFundingMs - nowMs)}
                        </span>
                      </span>
                      <span>（UTC 00:00 / 08:00 / 16:00）</span>
                    </div>
                  </>
                )}
                <div className="mt-2 min-w-0">{chartBody}</div>
              </section>

              {/* order book */}
              <DepthBook symbol={symbol} ticker={ticker} />

              {/* order panel */}
              <div className="min-w-0">
                <OrderPanel
                  state={state}
                  symbol={symbol}
                  ticker={ticker}
                  showToast={showToast}
                />
              </div>
            </div>

            <BottomTabs
              state={state}
              onClosePosition={(p) => setCloseTarget(p)}
              onCancelOrder={(id) => cancelMut.mutate(id)}
              cancellingId={cancelMut.isPending ? (cancelMut.variables ?? null) : null}
              showToast={showToast}
            />

            {/* rules (collapsible, collapsed by default) */}
            <RulesSection />
          </>
        )}
      </main>

      {/* fullscreen chart layer (fixed overlay, no native Fullscreen API) */}
      {chartFull && (
        <div
          className="fixed inset-0 z-[60] bg-[var(--bg)]"
          role="dialog"
          aria-modal="true"
          aria-label="K 线大图"
        >
          <div
            className="flex flex-col p-3 pt-safe"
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
                    style={{ color: UP }}
                  >
                    {ticker ? fmtPrice(ticker.price, ticker.priceDec) : "—"}
                  </span>
                  <span style={{ color: ticker ? pnlColor(ticker.changePct) : undefined }}>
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
                {intervalGroup}
                <button
                  type="button"
                  onClick={() => setChartRotated((r) => !r)}
                  aria-pressed={chartRotated}
                  aria-label={chartRotated ? "恢复竖向显示" : "旋转图表，横置显示"}
                  title={chartRotated ? "恢复竖向" : "横置显示"}
                  className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-full border px-1 transition-all active:scale-[0.93]"
                  style={{
                    borderColor: chartRotated ? ACCENT : "var(--border)",
                    color: chartRotated ? ACCENT : "var(--dim)",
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
                  className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-full border border-[var(--border)] text-[var(--text)] transition-all hover:border-[#ff4d7e] hover:text-[#ff4d7e] active:scale-[0.93]"
                >
                  <CloseIcon />
                </button>
              </div>
            </div>
            <div className="mt-2 min-h-0 flex-1">
              {klinesQ.data ? (
                <KlineChart
                  fill
                  candles={klinesQ.data.candles}
                  priceDec={ticker?.priceDec ?? 2}
                  costLines={costLines}
                  markers={tradeMarkers}
                  intervalMs={INTERVAL_MS[interval]}
                  chartKey={`${symbol}-${interval}`}
                />
              ) : (
                <div className="flex h-full items-center justify-center text-sm text-[var(--dim)]">
                  {klinesQ.error ? "K 线加载失败，稍后自动重试" : "K 线加载中…"}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* close-position confirm */}
      {closeTarget && closeEstimate && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="确认平仓">
          <div className="sheet-up w-full max-w-sm rounded-[22px] border border-[var(--border)] bg-[var(--surface)] p-5">
            <h3 className="text-base font-semibold">
              确认平仓 {closeTarget.symbol}/USDT {closeTarget.side === "long" ? "多" : "空"} {closeTarget.leverage}×
            </h3>
            <div className="num mt-3 space-y-1.5 text-sm text-[var(--dim)]">
              <div className="flex justify-between"><span>预计平仓价（含滑点）</span><span className="text-[var(--text)]">{fmtPrice(closeEstimate.exec, ticker?.priceDec ?? 2)}</span></div>
              <div className="flex justify-between"><span>预计平仓手续费</span><span className="text-[var(--text)]">{fmtMoney(closeEstimate.fee)} USDT</span></div>
              <div className="flex justify-between"><span>预计本次盈亏（未扣开仓费与已结资金费）</span><span style={{ color: pnlColor(closeEstimate.net) }}>{fmtSigned(closeEstimate.net)} USDT</span></div>
            </div>
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setCloseTarget(null)}
                className="min-h-[44px] flex-1 rounded-full border border-[var(--border)] text-sm transition-all active:scale-[0.97]"
              >
                再想想
              </button>
              <button
                type="button"
                disabled={closeMut.isPending}
                onClick={() => closeMut.mutate(closeTarget.id)}
                className="min-h-[44px] flex-1 rounded-full text-sm font-semibold text-white transition-all active:scale-[0.97] disabled:opacity-40"
                style={{ background: DOWN }}
              >
                {closeMut.isPending ? "平仓中…" : "确认平仓"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* reset confirm */}
      {resetOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="确认重置账户">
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
                className="min-h-[44px] flex-1 rounded-full border border-[var(--border)] text-sm transition-all active:scale-[0.97]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={resetMut.isPending}
                onClick={() => resetMut.mutate()}
                className="min-h-[44px] flex-1 rounded-full text-sm font-semibold text-white transition-all active:scale-[0.97] disabled:opacity-40"
                style={{ background: DOWN }}
              >
                {resetMut.isPending ? "重置中…" : "确认重置"}
              </button>
            </div>
          </div>
        </div>
      )}

      <Toast toast={toast} />
    </div>
  );
}
