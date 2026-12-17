// 地基 (foundation, 2026-10-25): small shared helpers for the core modules.
//
// The core modules talk to SQLite directly (the same bun:sqlite handle Drizzle
// wraps) so that a claim + its follow-up rows can run in ONE synchronous
// transaction: no other request of this process can interleave, and the other
// process (jobs) is kept out by SQLite's write lock.
import type { Database } from "bun:sqlite";
import type { Ctx } from "../space-sdk";

export const now = () => Date.now();

/** The raw bun:sqlite handle behind ctx.db(). */
export function sq(ctx: Ctx): Database {
  return (ctx.db() as unknown as { $client: Database }).$client;
}

/** Run `fn` inside one SQLite transaction (nested calls become savepoints). */
export function tx<T>(ctx: Ctx, fn: () => T): T {
  return sq(ctx).transaction(fn)();
}

export function tableExists(ctx: Ctx, name: string): boolean {
  return !!sq(ctx).query("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name);
}

export function settingRaw(ctx: Ctx, key: string, fallback = ""): string {
  const row = sq(ctx).query("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | null;
  return row?.value ?? fallback;
}

export function randomId(prefix: string, n = 8): string {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  let out = "";
  for (const b of bytes) out += alphabet[b % 36];
  return `${prefix}-${out}`;
}

/** One audit_log row (the same table and shape as actions.ts `audit`). */
export function auditRow(ctx: Ctx, actor: string, action: string, target: string, detail: unknown, opts?: { operatorType?: string; operatorId?: string; before?: unknown; after?: unknown }): void {
  sq(ctx)
    .query("INSERT INTO audit_log (actor, action, target, detail_json, operator_type, operator_id, before_json, after_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(
      actor, action, target, JSON.stringify(detail ?? {}),
      opts?.operatorType ?? (actor === "system" ? "system" : actor === "customer" ? "customer" : actor),
      opts?.operatorId ?? "",
      opts?.before ? JSON.stringify(opts.before) : "",
      opts?.after ? JSON.stringify(opts.after) : "",
      now(),
    );
}

/** A to-do on the admin dashboard (the `anomalies` table): one open row per kind + order + instance. */
export function upsertTodo(ctx: Ctx, opts: { kind: string; orderId?: string | null; instanceKey?: string | null; title: string; detail?: string; pinned?: boolean; escalated?: boolean }): string {
  const db = sq(ctx);
  const existing = db
    .query("SELECT id, detail, pinned, escalated FROM anomalies WHERE kind = ? AND IFNULL(order_id,'') = ? AND IFNULL(instance_key,'') = ? AND resolved_at IS NULL LIMIT 1")
    .get(opts.kind, opts.orderId ?? "", opts.instanceKey ?? "") as { id: string; detail: string; pinned: number; escalated: number } | null;
  if (existing) {
    db.query("UPDATE anomalies SET title = ?, detail = ?, pinned = ?, escalated = ?, updated_at = ? WHERE id = ?")
      .run(opts.title, opts.detail ?? existing.detail, opts.pinned ? 1 : existing.pinned, opts.escalated ? 1 : existing.escalated, now(), existing.id);
    return existing.id;
  }
  const id = `ANOM-${now()}-${randomId("x", 6).slice(2)}`;
  db.query("INSERT INTO anomalies (id, order_id, kind, title, detail, pinned, escalated, timeout_flag, age_minutes, customer_nudged, instance_key, resolved_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, NULL, ?, ?)")
    .run(id, opts.orderId ?? null, opts.kind, opts.title, opts.detail ?? "", opts.pinned ? 1 : 0, opts.escalated ? 1 : 0, opts.instanceKey ?? null, now(), now());
  return id;
}

/** drizzle's bun-sqlite run() result. */
export function changesOf(r: unknown): number {
  return Number((r as { changes?: number } | null)?.changes ?? 0);
}
