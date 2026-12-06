// Standalone server entry.
//
// One Bun process does everything the hosting platform used to do:
//   - opens ./data.db (bun:sqlite) and applies the drizzle/*.sql
//     migrations on first boot;
//   - POST /actions dispatches { action, args } to the handlers in
//     ./actions.ts (the unmodified trading logic), validating args with
//     each action's zod request schema;
//   - serves the built client from dist/ (run `bun run build` first —
//     `bun start` does it for you);
//   - runs settleCheck every 60 seconds in-process, replacing the
//     platform's scheduled task (funding settlement, limit-order fills,
//     liquidation checks).
//
// Usage: bun install && bun start   ->   http://localhost:3000

import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Actions } from "./actions";
import type { Ctx } from "./runtime";
import * as schema from "./schema";

const ROOT = join(import.meta.dir, "..", "..");
const DIST = join(ROOT, "dist");
const DB_PATH = process.env.DATA_DB ?? join(ROOT, "data.db");
const PORT = Number(process.env.PORT ?? 3000);

// ---------------------------------------------------------------- database

const sqlite = new Database(DB_PATH, { create: true });
sqlite.exec(
  "CREATE TABLE IF NOT EXISTS __standalone_migrations " +
    "(name TEXT PRIMARY KEY, applied_ms INTEGER NOT NULL)",
);
const appliedRows = sqlite
  .query("SELECT name FROM __standalone_migrations")
  .all() as { name: string }[];
const applied = new Set(appliedRows.map((r) => r.name));
const migDir = join(ROOT, "drizzle");
for (const file of readdirSync(migDir)
  .filter((f) => f.endsWith(".sql"))
  .sort()) {
  if (applied.has(file)) continue;
  const sql = readFileSync(join(migDir, file), "utf8");
  const statements = sql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
  sqlite.transaction(() => {
    for (const st of statements) sqlite.exec(st);
    sqlite
      .query(
        "INSERT INTO __standalone_migrations (name, applied_ms) VALUES (?, ?)",
      )
      .run(file, Date.now());
  })();
  console.log(`[db] applied migration ${file}`);
}

const db = drizzle(sqlite, { schema });
const ctx: Ctx = {
  db: (() => db) as Ctx["db"],
  invalidateQueries: () => {},
};

// ------------------------------------------------------------------ server

type ActionMap = Record<
  string,
  {
    request: { parse: (v: unknown) => unknown };
    handler: (c: Ctx, args: never) => Promise<unknown>;
  }
>;
const actionMap = Actions as unknown as ActionMap;

async function handleAction(name: string, rawArgs: unknown): Promise<unknown> {
  const def = actionMap[name];
  if (!def) throw new Error(`未知操作：${name}`);
  const args = def.request.parse(rawArgs ?? {});
  return def.handler(ctx, args as never);
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/actions") {
      if (req.method !== "POST") {
        return Response.json({ error: "仅支持 POST" }, { status: 405 });
      }
      try {
        const body = (await req.json()) as {
          action?: string;
          args?: unknown;
        } | null;
        if (!body || typeof body.action !== "string") {
          return Response.json({ error: "缺少 action 字段" }, { status: 400 });
        }
        const result = await handleAction(body.action, body.args);
        return Response.json({ result });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return Response.json({ error: message }, { status: 400 });
      }
    }
    if (req.method === "GET" || req.method === "HEAD") {
      const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const filePath = join(DIST, rel);
      if (filePath.startsWith(DIST)) {
        const file = Bun.file(filePath);
        if (await file.exists()) return new Response(file);
      }
      const index = Bun.file(join(DIST, "index.html"));
      if (await index.exists()) return new Response(index);
      return new Response(
        "Client not built yet — run `bun run build` (or start via `bun start`).",
        { status: 503 },
      );
    }
    return new Response("Not Found", { status: 404 });
  },
});

console.log(
  `虚拟币模拟交易所 (standalone) listening on http://localhost:${server.port}`,
);
console.log(`[db] ${DB_PATH}`);

// ------------------------------------------------------- settlement ticker

const settle = async () => {
  try {
    const r = await Actions.settleCheck.handler(ctx, {});
    if (!r.ok) {
      console.warn("[settleCheck] market unavailable, will retry in 60s");
    } else if (r.fills + r.liquidations + r.fundingEvents > 0) {
      console.log(
        `[settleCheck] fills=${r.fills} liquidations=${r.liquidations} fundingEvents=${r.fundingEvents}`,
      );
    }
  } catch (err) {
    console.error(
      "[settleCheck] failed:",
      err instanceof Error ? err.message : err,
    );
  }
};
setInterval(settle, 60_000);
