// Typed RPC client — standalone edition.
//
// Same shape as the hosted version: types come straight from
// `server/src/actions.ts` (no codegen), and `api.<action>(args)` POSTs
// `{ action, args }` to `./actions` and resolves with the typed response.
// Server-side business errors come back as `{ error }` and are rethrown as
// `Error`s so mutation `onError` handlers can toast `e.message`.

import type { Actions } from "../../server/src/actions";
import type { z } from "zod";

type ActionClient<A> = {
  [K in keyof A]: A[K] extends { request: infer Req; response: infer Res }
    ? (args: z.infer<Req>) => Promise<z.infer<Res>>
    : never;
};

// Re-exported for convenience so client code can do
//
//     import { api, type ApiResponse } from "./api";
//     type State = ApiResponse<typeof api, "refresh">;
export type ApiRequest<C, K extends keyof C> =
  C[K] extends (args: infer A) => unknown ? A : never;
export type ApiResponse<C, K extends keyof C> =
  C[K] extends (args: never) => Promise<infer R> ? R : never;

async function call(action: string, args: unknown): Promise<unknown> {
  // Hard timeout so a hung request can never leave a submit button
  // spinning/disabled forever (v0.6.0 instant-fill feedback).
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  let res: Response;
  try {
    res = await fetch("./actions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, args: args ?? {} }),
      signal: ctrl.signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      throw new Error("请求超时，请检查网络后重试（未确认成交前不要重复下单）");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => null)) as {
    result?: unknown;
    error?: string;
  } | null;
  if (!res.ok || data == null || typeof data.error === "string") {
    throw new Error(data?.error ?? `请求失败 (HTTP ${res.status})`);
  }
  return data.result;
}

export const api: ActionClient<typeof Actions> = new Proxy(
  {},
  {
    get: (_target, prop) => {
      if (typeof prop !== "string") return undefined;
      return (args: unknown) => call(prop, args);
    },
  },
) as ActionClient<typeof Actions>;


// ---- v0.6.0 actions agreed with the server side, not yet in the typed
// Actions map. Called through the same POST {action,args} channel;
// failures reject with Error so the UI can toast without crashing.
//
// Convention:
//   setProfitTrigger    { positionId, targetNetUsdt }
//   cancelProfitTrigger { positionId }
//   profitTriggers[] rides along on refresh/getState responses with
//   { positionId, targetNetUsdt, lastCheckAt, lastEstimatedNet,
//     quoteAgeMs, logs[] }
//   closePositionPartial { positionId, ratio }  (ratio 0..1) — a
//   dedicated action on purpose: if the server does not support it the
//   call errors out instead of silently full-closing the position.
export type ProfitTriggerLog =
  | string
  | { at?: number; time?: number; message?: string; text?: string; [k: string]: unknown };
export type ProfitTrigger = {
  id?: number;
  positionId: number;
  targetNetUsdt: number;
  status?: string;
  triggerPrice?: number | null;
  lastCheckAt?: number | null;
  lastEstimatedNet?: number | null;
  quoteAgeMs?: number | null;
  logs?: ProfitTriggerLog[];
};
export type ActionOk = { message?: string; profitTriggers?: ProfitTrigger[] };

export function callAction<T = ActionOk>(action: string, args: unknown): Promise<T> {
  return call(action, args) as Promise<T>;
}
// Both target field names are sent (zod strips unknown keys) so the
// client works whichever name the server schema settled on.
export async function setProfitTrigger(
  positionId: number,
  targetNetUsdt: number,
): Promise<ActionOk> {
  const args = { positionId, targetNetUsdt, targetNetPnl: targetNetUsdt };
  try {
    // Server settled on createProfitTrigger; fall back to the
    // originally agreed setProfitTrigger only if that action is absent.
    return await callAction("createProfitTrigger", args);
  } catch (e) {
    if (e instanceof Error && /未知操作|unknown/i.test(e.message)) {
      return callAction("setProfitTrigger", args);
    }
    throw e;
  }
}
export const cancelProfitTrigger = (positionId: number, ruleId?: number) =>
  callAction("cancelProfitTrigger", { positionId, id: ruleId, ruleId });
export const closePositionPartial = (positionId: number, ratio: number) =>
  callAction("closePositionPartial", { positionId, ratio });
