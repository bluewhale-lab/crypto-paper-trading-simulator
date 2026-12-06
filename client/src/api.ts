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
  const res = await fetch("./actions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, args: args ?? {} }),
  });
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
