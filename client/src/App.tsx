// 虚拟币模拟交易所 — 深色交易终端界面。
// 行情与账户状态全部来自服务端 refresh 动作（60 秒自动刷新）；
// 下单、平仓、撤单、重置都走服务端动作，前端只做展示与预计值计算。

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type State = ApiResponse<typeof api, "refresh">;
type Ticker = State["tickers"][number];
type Position = State["positions"][number];
type Candle = ApiResponse<typeof api, "getKlines">["candles"][number];

const UP = "#16c784";
const DOWN = "#ea3943";
const ACCENT = "#38bdf8";
const WARN = "#f0b90b";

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

function KlineChart({ candles, priceDec }: { candles: Candle[]; priceDec: number }) {
  const W = 720;
  const H = 300;
  const VOL_H = 36;
  if (candles.length === 0) {
    return (
      <div className="flex h-[240px] items-center justify-center text-sm text-[var(--dim)]">
        K 线加载中…
      </div>
    );
  }
  let min = Infinity;
  let max = -Infinity;
  for (const c of candles) {
    if (c.l < min) min = c.l;
    if (c.h > max) max = c.h;
  }
  const pad = (max - min) * 0.07 || max * 0.01 || 1;
  min -= pad;
  max += pad;
  const plotH = H - VOL_H - 8;
  const y = (v: number) => ((max - v) / (max - min)) * plotH;
  const step = W / candles.length;
  const bodyW = Math.max(1.5, step * 0.6);
  const last = candles[candles.length - 1];
  const gridVals = [0.25, 0.5, 0.75].map((f) => min + (max - min) * f);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="block h-[240px] w-full sm:h-[300px]"
      preserveAspectRatio="none"
      role="img"
      aria-label="K 线图"
    >
      {gridVals.map((v, i) => (
        <g key={i}>
          <line x1={0} x2={W} y1={y(v)} y2={y(v)} stroke="#1c2530" strokeWidth={0.7} />
        </g>
      ))}
      {candles.map((c, i) => {
        const x = i * step + step / 2;
        const up = c.c >= c.o;
        const color = up ? UP : DOWN;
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
          </g>
        );
      })}
      {last && (
        <line
          x1={0} x2={W} y1={y(last.c)} y2={y(last.c)}
          stroke={ACCENT} strokeWidth={0.8} strokeDasharray="4 4" opacity={0.7}
        />
      )}
      {gridVals.map((v, i) => (
        <text
          key={`t${i}`} x={6} y={y(v) - 3}
          fill="#8b98a5" fontSize={10} className="num"
        >
          {fmtPrice(v, priceDec)}
        </text>
      ))}
      {last && (
        <text x={6} y={H - 10} fill="#8b98a5" fontSize={10} className="num">
          {`最新 ${fmtPrice(last.c, priceDec)}`}
        </text>
      )}
    </svg>
  );
}

function EquityChart({ curve }: { curve: { t: number; v: number }[] }) {
  const W = 720;
  const H = 72;
  if (curve.length < 2) {
    return (
      <div className="flex h-[72px] items-center text-xs text-[var(--dim)]">
        净值曲线积累中（每分钟记录一次总资产）
      </div>
    );
  }
  let min = Infinity;
  let max = -Infinity;
  for (const p of curve) {
    if (p.v < min) min = p.v;
    if (p.v > max) max = p.v;
  }
  const pad = (max - min) * 0.15 || 100;
  min -= pad;
  max += pad;
  const x = (i: number) => (i / (curve.length - 1)) * W;
  const y = (v: number) => H - ((v - min) / (max - min)) * H;
  const pts = curve.map((p, i) => `${x(i)},${y(p.v)}`).join(" ");
  const lastV = curve[curve.length - 1]?.v ?? 0;
  const color = lastV >= 100000 ? UP : DOWN;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="block h-[72px] w-full"
      preserveAspectRatio="none"
      role="img"
      aria-label="净值变化曲线"
    >
      <polygon points={`0,${H} ${pts} ${W},${H}`} fill={color} opacity={0.05} />
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.4} />
    </svg>
  );
}

// ------------------------------------------------------------------ toast

function Toast({ toast }: { toast: { kind: "ok" | "err"; text: string } | null }) {
  if (!toast) return null;
  return (
    <div
      className="fixed inset-x-0 bottom-5 z-50 mx-auto w-fit max-w-[92vw] rounded-lg border px-4 py-2.5 text-sm shadow-xl"
      style={{
        background: "#11161d",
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
    <div className="flex gap-1" role="group" aria-label={ariaLabel}>
      {options.map((o) => {
        const active = o.key === value;
        return (
          <button
            key={o.key}
            type="button"
            onClick={() => onChange(o.key)}
            aria-pressed={active}
            className="min-h-[36px] flex-1 rounded-md border px-2 text-sm font-medium transition-colors"
            style={{
              borderColor: active ? (o.color ?? ACCENT) : "var(--border)",
              background: active ? "rgba(56,189,248,0.10)" : "transparent",
              color: active ? (o.color ?? "var(--text)") : "var(--dim)",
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
  "num w-full rounded-md border border-[var(--border)] bg-[#0a0e13] px-2.5 py-2 text-right text-[15px] text-[var(--text)] outline-none focus:border-[#38bdf8]";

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
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["state"] });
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
      invalidate();
    },
    onError: (e) => showToast("err", e instanceof Error ? e.message : String(e)),
  });
  const futMut = useMutation({
    mutationFn: async (args: Parameters<typeof api.placeFuturesOrder>[0]) =>
      api.placeFuturesOrder(args),
    onSuccess: (r) => {
      showToast("ok", r.message);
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
    });
  };

  const pctButtons = (onPick: (f: number) => void) => (
    <div className="flex gap-1">
      {[0.25, 0.5, 0.75, 1].map((f) => (
        <button
          key={f}
          type="button"
          aria-label={`使用 ${f * 100}%`}
          onClick={() => onPick(f)}
          className="min-h-[30px] flex-1 rounded border border-[var(--border)] text-xs text-[var(--dim)] hover:text-[var(--text)]"
        >
          {f * 100}%
        </button>
      ))}
    </div>
  );

  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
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
        <div className="mt-3 space-y-3">
          <Seg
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
          <div className="space-y-1 rounded-md bg-[#0a0e13] px-2.5 py-2 text-xs text-[var(--dim)]">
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
          <button
            type="button"
            onClick={submitSpot}
            disabled={spotMut.isPending}
            className="min-h-[44px] w-full rounded-md text-[15px] font-semibold text-white disabled:opacity-50"
            style={{ background: spotSide === "buy" ? UP : DOWN }}
          >
            {spotMut.isPending ? "提交中…" : `${spotSide === "buy" ? "买入" : "卖出"} ${symbol}`}
          </button>
        </div>
      )}

      {mode === "futures" && (
        <div className="mt-3 space-y-3">
          <Seg
            ariaLabel="合约方向"
            value={futSide}
            onChange={setFutSide}
            options={[
              { key: "long", label: "做多", color: UP },
              { key: "short", label: "做空", color: DOWN },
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
            <label htmlFor="fut-lev" className="mb-1 flex justify-between text-xs text-[var(--dim)]">
              <span>杠杆（逐仓）</span>
              <span className="num text-[var(--text)]">{leverage} 倍</span>
            </label>
            <input
              id="fut-lev"
              {...FIELDS.placeFuturesOrder.leverage}
              type="range"
              min={1}
              max={20}
              step={1}
              value={leverage}
              onChange={(e) => setLeverage(Number(e.target.value))}
              className="w-full accent-[#38bdf8]"
              aria-label="杠杆倍数"
            />
            <div className="flex gap-1">
              {[1, 5, 10, 15, 20].map((l) => (
                <button
                  key={l}
                  type="button"
                  aria-label={`${l}倍杠杆`}
                  onClick={() => setLeverage(l)}
                  className="min-h-[30px] flex-1 rounded border text-xs"
                  style={{
                    borderColor: leverage === l ? ACCENT : "var(--border)",
                    color: leverage === l ? ACCENT : "var(--dim)",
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
          <div className="space-y-1 rounded-md bg-[#0a0e13] px-2.5 py-2 text-xs text-[var(--dim)]">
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
          <button
            type="button"
            onClick={submitFutures}
            disabled={futMut.isPending}
            className="min-h-[44px] w-full rounded-md text-[15px] font-semibold text-white disabled:opacity-50"
            style={{ background: futSide === "long" ? UP : DOWN }}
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

// ------------------------------------------------------------ bottom tabs

const ORDER_STATUS: Record<string, { label: string; color: string }> = {
  pending: { label: "挂单中", color: WARN },
  filled: { label: "已成交", color: UP },
  cancelled: { label: "已撤销", color: "#8b98a5" },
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
}: {
  state: State;
  onClosePosition: (p: Position) => void;
  onCancelOrder: (id: number) => void;
  cancellingId: number | null;
}) {
  const [tab, setTab] = useState<"positions" | "pending" | "orders" | "bills" | "history">("positions");
  const pending = state.orders.filter((o) => o.status === "pending");
  const tickerOf = (s: string) => state.tickers.find((t) => t.symbol === s);
  const tabs = [
    { key: "positions" as const, label: `持仓 (${state.positions.length + state.holdings.length})` },
    { key: "pending" as const, label: `挂单 (${pending.length})` },
    { key: "orders" as const, label: "订单记录" },
    { key: "bills" as const, label: "账单" },
    { key: "history" as const, label: "历史战绩" },
  ];
  return (
    <section className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
      <div className="flex gap-1 overflow-x-auto border-b border-[var(--border)] px-2 pt-2" role="tablist" aria-label="持仓与记录">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className="min-h-[38px] whitespace-nowrap rounded-t-md px-3 text-sm"
            style={{
              color: tab === t.key ? ACCENT : "var(--dim)",
              borderBottom: tab === t.key ? `2px solid ${ACCENT}` : "2px solid transparent",
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="p-3">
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
                  className="rounded-md border border-[var(--border)] bg-[var(--surface2)] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[15px] font-semibold">{p.symbol}/USDT 永续</span>
                      <span
                        className="rounded px-1.5 py-0.5 text-xs font-medium text-white"
                        style={{ background: p.side === "long" ? UP : DOWN }}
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
                      className="min-h-[36px] rounded-md border border-[var(--border)] px-3 text-sm text-[var(--text)] hover:border-[#ea3943] hover:text-[#ea3943]"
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
                  className="rounded-md border border-[var(--border)] bg-[var(--surface2)] p-3"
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
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--surface2)] px-3 py-2.5"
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
                    className="min-h-[36px] rounded-md border border-[var(--border)] px-3 text-sm hover:border-[#ea3943] hover:text-[#ea3943] disabled:opacity-50"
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
              const st = ORDER_STATUS[o.status] ?? { label: o.status, color: "#8b98a5" };
              const tk = tickerOf(o.symbol);
              const dec = tk?.priceDec ?? 2;
              const shownPrice = o.fillPrice ?? o.limitPrice;
              return (
                <div
                  key={o.id}
                  className="rounded-md border border-[var(--border)] bg-[var(--surface2)] px-3 py-2.5"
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
                    <span className="rounded px-1.5 py-0.5 text-xs font-medium" style={{ color: st.color, border: `1px solid ${st.color}` }}>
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
                className="rounded-md border border-[var(--border)] bg-[var(--surface2)] px-3 py-2.5"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm">
                    <span className="mr-2 rounded bg-[#0a0e13] px-1.5 py-0.5 text-xs text-[var(--dim)]">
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

        {tab === "history" && (
          <div className="space-y-2">
            {state.history.length === 0 && (
              <p className="py-6 text-center text-sm text-[var(--dim)]">暂无历史战绩，重置账户后上一轮成绩会存到这里</p>
            )}
            {state.history.map((h, i) => (
              <div
                key={h.id}
                className="num flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--surface2)] px-3 py-2.5 text-sm"
              >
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
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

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
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });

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

  const acc = state?.account;
  const sourceLabel =
    state?.source === "binance"
      ? "币安"
      : state?.source === "bybit"
        ? "Bybit"
        : state?.source === "okx"
          ? "OKX"
          : "—";

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      {/* account overview bar */}
      <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[rgba(7,9,12,0.94)] pt-safe backdrop-blur">
        <div className="mx-auto max-w-[1440px] px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span
              className="rounded px-2 py-1 text-xs font-bold tracking-wide"
              style={{ background: "rgba(56,189,248,0.14)", color: ACCENT, border: `1px solid ${ACCENT}` }}
            >
              模拟盘 · 虚拟资金
            </span>
            <div className="num flex flex-wrap items-baseline gap-x-5 gap-y-1 text-sm">
              <span>
                <span className="mr-1.5 text-xs text-[var(--dim)]">总资产</span>
                <span className="text-lg font-semibold">
                  {acc ? fmtMoney(acc.totalEquity) : "—"}
                </span>
                <span className="ml-1 text-xs text-[var(--dim)]">USDT</span>
              </span>
              <span className="hidden sm:inline">
                <span className="mr-1.5 text-xs text-[var(--dim)]">可用余额</span>
                {acc ? fmtMoney(acc.cash) : "—"}
              </span>
              <span className="hidden md:inline">
                <span className="mr-1.5 text-xs text-[var(--dim)]">现货市值</span>
                {acc ? fmtMoney(acc.spotValue) : "—"}
              </span>
              <span className="hidden md:inline">
                <span className="mr-1.5 text-xs text-[var(--dim)]">保证金占用</span>
                {acc ? fmtMoney(acc.marginUsed) : "—"}
              </span>
              {acc && acc.frozen > 0 && (
                <span className="hidden md:inline">
                  <span className="mr-1.5 text-xs text-[var(--dim)]">挂单冻结</span>
                  {fmtMoney(acc.frozen)}
                </span>
              )}
              <span>
                <span className="mr-1.5 text-xs text-[var(--dim)]">总盈亏</span>
                <span style={{ color: acc ? pnlColor(acc.totalPnl) : undefined }}>
                  {acc ? `${fmtSigned(acc.totalPnl)} (${fmtPct(acc.totalPnlPct)})` : "—"}
                </span>
              </span>
            </div>
            <div className="ml-auto flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void stateQ.refetch();
                  void klinesQ.refetch();
                }}
                className="min-h-[36px] rounded-md border border-[var(--border)] px-3 text-sm hover:border-[#38bdf8]"
              >
                {stateQ.isFetching ? "刷新中…" : "刷新行情"}
              </button>
              <button
                type="button"
                onClick={() => setResetOpen(true)}
                className="min-h-[36px] rounded-md border border-[var(--border)] px-3 text-sm text-[var(--dim)] hover:border-[#ea3943] hover:text-[#ea3943]"
              >
                重置账户
              </button>
            </div>
          </div>
          <div className="num mt-1.5 flex flex-wrap items-center gap-x-4 text-[11px] text-[var(--dim)]">
            <span>
              行情来源 {sourceLabel} · 更新于{" "}
              {state ? fmtTime(state.updatedMs) : "—"}
              {!state?.marketOk && state ? " · 行情源暂时不可用，显示上次账户状态" : ""}
            </span>
            <span>
              下次资金费结算倒计时{" "}
              <span style={{ color: ACCENT }}>
                {state ? fmtCountdown(state.nextFundingMs - nowMs) : "—"}
              </span>
              （UTC 00:00 / 08:00 / 16:00）
            </span>
            <span className="sm:hidden">
              可用 {acc ? fmtMoney(acc.cash) : "—"} · 现货 {acc ? fmtMoney(acc.spotValue) : "—"} · 保证金 {acc ? fmtMoney(acc.marginUsed) : "—"}
              {acc && acc.frozen > 0 ? ` · 冻结 ${fmtMoney(acc.frozen)}` : ""}
            </span>
          </div>
          {state && (
            <div className="mt-1 hidden lg:block">
              <EquityChart curve={state.equityCurve} />
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-3 pb-8 pt-3">
        {stateQ.isPending && (
          <p className="py-16 text-center text-sm text-[var(--dim)]">
            正在接入行情与账户数据…
          </p>
        )}
        {stateQ.error && !state && (
          <div className="py-16 text-center">
            <p className="text-sm text-[#ea3943]">加载失败，请重试</p>
            <button
              type="button"
              onClick={() => void stateQ.refetch()}
              className="mt-3 min-h-[40px] rounded-md border border-[var(--border)] px-4 text-sm"
            >
              重新加载
            </button>
          </div>
        )}

        {state && (
          <>
            <div className="grid gap-3 lg:grid-cols-[230px_minmax(0,1fr)_320px]">
              {/* symbol list: horizontal strip on phone, column on desktop */}
              <nav
                aria-label="币种列表"
                className="order-1 flex gap-1.5 overflow-x-auto pb-1 lg:order-none lg:flex-col lg:overflow-visible lg:pb-0"
              >
                {state.tickers.map((t) => {
                  const active = t.symbol === symbol;
                  return (
                    <button
                      key={t.symbol}
                      type="button"
                      onClick={() => setSymbol(t.symbol)}
                      aria-pressed={active}
                      className="num min-h-[52px] shrink-0 rounded-[var(--radius)] border px-3 py-2 text-left lg:w-full"
                      style={{
                        borderColor: active ? ACCENT : "var(--border)",
                        background: active ? "rgba(56,189,248,0.08)" : "var(--surface)",
                      }}
                    >
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="text-sm font-semibold">
                          {t.symbol}
                          <span className="ml-1 text-[11px] font-normal text-[var(--dim)]">/USDT</span>
                        </span>
                        <span style={{ color: pnlColor(t.changePct) }} className="text-xs">
                          {fmtPct(t.changePct)}
                        </span>
                      </span>
                      <span className="mt-0.5 block text-[15px]">
                        {fmtPrice(t.price, t.priceDec)}
                      </span>
                    </button>
                  );
                })}
                {state.tickers.length === 0 && (
                  <p className="px-2 py-4 text-sm text-[var(--dim)]">行情源暂时不可用</p>
                )}
              </nav>

              {/* chart */}
              <section className="order-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3 lg:order-none">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="num flex flex-wrap items-baseline gap-x-3">
                      <span className="text-xl font-bold">
                        {symbol}/USDT
                      </span>
                      <span
                        className="text-2xl font-semibold"
                        style={{ color: ticker ? pnlColor(ticker.changePct) : undefined }}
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
                          {fmtPrice(ticker.low, ticker.priceDec)} · 24h 成交额{" "}
                          {(ticker.volumeQuote / 1_000_000).toFixed(1)}M USDT · 资金费率{" "}
                          <span style={{ color: pnlColor(-ticker.fundingRate) }}>
                            {(ticker.fundingRate * 100).toFixed(4)}%
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex gap-1" role="group" aria-label="K线周期">
                    {INTERVALS.map((iv) => (
                      <button
                        key={iv.key}
                        type="button"
                        aria-pressed={interval === iv.key}
                        onClick={() => setIntervalKey(iv.key)}
                        className="min-h-[34px] rounded-md border px-2.5 text-xs"
                        style={{
                          borderColor: interval === iv.key ? ACCENT : "var(--border)",
                          color: interval === iv.key ? ACCENT : "var(--dim)",
                        }}
                      >
                        {iv.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="mt-2">
                  {klinesQ.data ? (
                    <KlineChart
                      candles={klinesQ.data.candles}
                      priceDec={ticker?.priceDec ?? 2}
                    />
                  ) : (
                    <div className="flex h-[240px] items-center justify-center text-sm text-[var(--dim)]">
                      {klinesQ.error ? "K 线加载失败，稍后自动重试" : "K 线加载中…"}
                    </div>
                  )}
                </div>
                <div className="mt-2 lg:hidden">
                  <p className="mb-1 text-[11px] text-[var(--dim)]">净值变化曲线</p>
                  <EquityChart curve={state.equityCurve} />
                </div>
              </section>

              {/* order panel */}
              <div className="order-3 lg:order-none">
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
            />

            {/* rules */}
            <section className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-[13px] leading-relaxed text-[var(--dim)]">
              <h2 className="mb-2 text-sm font-semibold text-[var(--text)]">交易规则说明</h2>
              <ul className="list-disc space-y-1.5 pl-5">
                <li>本空间为<strong className="text-[var(--text)]">模拟盘</strong>：本金 100,000 USDT 为虚拟资金，不连接任何真实交易所账户，盈亏不涉及真实资产。</li>
                <li>行情来自交易所公开接口（币安优先，Bybit / OKX 备用），打开页面拉取一次、每 60 秒自动刷新，也可手动刷新；页面顶部显示行情更新时间。</li>
                <li><strong className="text-[var(--text)]">滑点</strong>：市价单按最新价加 0.05% 滑点成交（买入/开多 ×1.0005，卖出/开空 ×0.9995）；限价单按限价成交、无滑点。</li>
                <li><strong className="text-[var(--text)]">手续费</strong>：现货 0.1%（买卖各收一次），合约 0.05%（开仓、平仓各收一次），下单前在按钮上方显示预计手续费。</li>
                <li><strong className="text-[var(--text)]">限价挂单</strong>：用 1 分钟 K 线判定触价——买单看该分钟最低价 ≤ 限价，卖单看最高价 ≥ 限价；挂单会冻结相应金额、保证金或持仓，撤销即退回。最小下单额 10 USDT。</li>
                <li><strong className="text-[var(--text)]">爆仓判定</strong>：逐仓模式，维持保证金率 0.5%。每次刷新用最新 1 分钟 K 线的高低价判定（多头看最低价、空头看最高价是否触及动态爆仓价），触发后按爆仓价结算并锁定仓位；爆仓价随保证金被手续费、资金费侵蚀而动态变化，持仓面板实时展示。单仓最大亏损为该仓保证金，不倒欠、不影响其他仓位。</li>
                <li><strong className="text-[var(--text)]">资金费率</strong>：每 8 小时结算一次，对齐 UTC 00:00 / 08:00 / 16:00（北京时间 08:00 / 16:00 / 24:00），费率取币安合约的真实当前费率（取不到时按 0.01%）；费率为正时多头支付、空头收取，为负时反之，金额 = 持仓名义价值 × 费率，从该仓保证金中扣加，每次结算生成账单。离线期间错过的结算会在下次刷新时补结。</li>
                <li><strong className="text-[var(--text)]">账单</strong>：每笔完成的交易都分列毛盈亏、手续费、滑点成本、资金费、净盈亏五项，可在「账单」页签逐笔核对。价格按币安该交易对精度、金额保留 2 位小数，全局一致。</li>
              </ul>
            </section>
          </>
        )}
      </main>

      {/* close-position confirm */}
      {closeTarget && closeEstimate && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="确认平仓">
          <div className="w-full max-w-sm rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h3 className="text-base font-semibold">
              确认平仓 {closeTarget.symbol}/USDT {closeTarget.side === "long" ? "多" : "空"} {closeTarget.leverage}×
            </h3>
            <div className="num mt-3 space-y-1.5 text-sm text-[var(--dim)]">
              <div className="flex justify-between"><span>预计平仓价（含滑点）</span><span className="text-[var(--text)]">{fmtPrice(closeEstimate.exec, ticker?.priceDec ?? 2)}</span></div>
              <div className="flex justify-between"><span>预计平仓手续费</span><span className="text-[var(--text)]">{fmtMoney(closeEstimate.fee)} USDT</span></div>
              <div className="flex justify-between"><span>预计本次盈亏（未扣开仓费与已结资金费）</span><span style={{ color: pnlColor(closeEstimate.net) }}>{fmtSigned(closeEstimate.net)} USDT</span></div>
            </div>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setCloseTarget(null)}
                className="min-h-[42px] flex-1 rounded-md border border-[var(--border)] text-sm"
              >
                再想想
              </button>
              <button
                type="button"
                disabled={closeMut.isPending}
                onClick={() => closeMut.mutate(closeTarget.id)}
                className="min-h-[42px] flex-1 rounded-md text-sm font-semibold text-white disabled:opacity-50"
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
          <div className="w-full max-w-sm rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h3 className="text-base font-semibold">重置模拟账户？</h3>
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              当前持仓、挂单、订单和账单将被清空，本金恢复 100,000 USDT。
              本轮成绩（最终净值 {acc ? fmtMoney(acc.totalEquity) : "—"}、总盈亏{" "}
              {acc ? fmtSigned(acc.totalPnl) : "—"}）会先存入「历史战绩」供复盘。
            </p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setResetOpen(false)}
                className="min-h-[42px] flex-1 rounded-md border border-[var(--border)] text-sm"
              >
                取消
              </button>
              <button
                type="button"
                disabled={resetMut.isPending}
                onClick={() => resetMut.mutate()}
                className="min-h-[42px] flex-1 rounded-md text-sm font-semibold text-white disabled:opacity-50"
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
