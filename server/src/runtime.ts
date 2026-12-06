// Local runtime shim — replaces the "@hatch/space-sdk" surface that
// server/src/actions.ts was written against, so the exact same trading
// logic runs standalone:
//
//   - `defineAction` is an identity registration: it keeps the
//     { description, request, response, handler } shape and the generic
//     typing the client derives its request/response types from.
//   - `z` is plain zod (the platform re-exported it too).
//   - `Ctx` is the per-process context the server entry builds: `db()`
//     hands out the singleton drizzle (bun:sqlite) database, and
//     `invalidateQueries()` is a no-op — in the standalone build the
//     browser refetches state itself after every mutation.

import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { z } from "zod";

export { z };

export interface Ctx {
  db: <
    S extends Record<string, unknown> = Record<string, unknown>,
  >() => BunSQLiteDatabase<S>;
  invalidateQueries: () => void;
}

export interface ActionDef<
  Req extends z.ZodType = z.ZodType,
  Res extends z.ZodType = z.ZodType,
> {
  description?: string;
  request: Req;
  response: Res;
  handler: (ctx: Ctx, args: z.infer<Req>) => Promise<z.infer<Res>>;
}

export function defineAction<
  Req extends z.ZodType,
  Res extends z.ZodType,
>(def: ActionDef<Req, Res>): ActionDef<Req, Res> {
  return def;
}

// The actions module is just a name -> definition registry.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ActionsModule = Record<string, ActionDef<any, any>>;
