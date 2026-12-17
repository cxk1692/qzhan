// 地基 A · runtime state (统一规范 第 7 条): counters and one-off marks are not
// settings. They live in job_state (key → text), shared by both processes.
// Migration 0200 copied the old settings rows here (superwatchdog_*,
// gpt_plans_migrated); the settings rows stay as read-only legacy.
import type { Ctx } from "../space-sdk";
import { sq } from "./db";

export function stateGet(ctx: Ctx, key: string, fallback = ""): string {
  const row = sq(ctx).query("SELECT value FROM job_state WHERE key = ?").get(key) as { value: string } | null;
  return row?.value ?? fallback;
}
export function stateSet(ctx: Ctx, key: string, value: string): void {
  sq(ctx).query("INSERT INTO job_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}
export function stateNum(ctx: Ctx, key: string, fallback: number): number {
  const v = Number(stateGet(ctx, key, String(fallback)));
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}
