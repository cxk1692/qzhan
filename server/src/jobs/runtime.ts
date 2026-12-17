// Shared runtime for the jobs process: database handle, action context,
// an in-process action caller, and the job tables helpers.
//
// The jobs process opens the SAME SQLite file as the web server (WAL mode
// allows one writer + many readers across processes). It never applies
// migrations itself; it waits until the server has created the job tables.
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { JOB_ACTIONS } from "./action_table";
// 推广员 L6: its event subscribers (paid / delivered / refunded) and payout kind must exist in this process too
import "../modules/referral";
// 抽奖转盘 L7: its event subscribers (paid / deliverable / delivered / refunded) and payout kind too
import "../modules/lottery";
// Telegram 提醒: emailTick runs in this process (callAction below), so its minute has to be registered here too (2026-11-06: it only was in the web server, and nothing went out)
import "../modules/tg_alerts";
// 经营日报: the same (2026-11-06: no shop had ever got one)
import "../modules/brief";
import type { Ctx } from "../space-sdk";
import { dirname } from "node:path";
import { configureSiteGate } from "../core/site_gate";

export const DB_PATH = process.env.SA_DB_PATH ?? "/data/starry-ai-v2/app.db";
// 地基 A (2026-10-25): the jobs process sees the same MAINTENANCE / BREAKER files as the server
// (unpaid-order timeout clocks stand still while the site is closed).
configureSiteGate({ dir: dirname(DB_PATH) });
export const JOBS_API_KEY = process.env.JOBS_API_KEY ?? "";

export const sqlite = new Database(DB_PATH, { readwrite: true, create: false });
sqlite.exec("PRAGMA journal_mode=WAL;");
sqlite.exec("PRAGMA busy_timeout=5000;");

const db = drizzle(sqlite);
// One untyped Drizzle handle; each caller picks its schema type via ctx.db<typeof schema>().
export const ctx: Ctx = { db: (() => db) as Ctx["db"], invalidateQueries: () => {} };

export const now = () => Date.now();

/**
 * Call a backend action in-process, exactly as the HTTP dispatcher would:
 * the action's own zod schema validates the arguments, and the jobs API key
 * is injected so every call goes through the normal scope checks and audit.
 */
export async function callAction<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const all = JOB_ACTIONS;
  const def = all[name];
  if (!def) throw new Error(`unknown_action: ${name}`);
  const parsed = def.request.safeParse({ apiKey: JOBS_API_KEY, ...args });
  if (!parsed.success) throw new Error(`invalid_input for ${name}: ${parsed.error.message}`);
  return (await def.handler(ctx, parsed.data)) as T;
}

export function getSetting(key: string, fallback = ""): string {
  const row = sqlite.query("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | null;
  return row?.value ?? fallback;
}

// ---- persistent per-job state (cursor, breaker, seen txids) ----

export function loadState<T>(key: string, fallback: T): T {
  const row = sqlite.query("SELECT value FROM job_state WHERE key = ?").get(key) as { value: string } | null;
  if (!row) return fallback;
  try {
    return { ...fallback, ...(JSON.parse(row.value) as T) };
  } catch {
    return fallback;
  }
}

export function saveState(key: string, value: unknown): void {
  sqlite
    .query("INSERT INTO job_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, JSON.stringify(value));
}

export function jobTablesReady(): boolean {
  const rows = sqlite
    .query("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('jobs','job_runs','job_state')")
    .all();
  return rows.length === 3;
}
