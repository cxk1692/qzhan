// Admin API for the jobs page: list status + recent runs, toggle a job,
// change its interval, request a run now, reset the USDT patrol breaker.
// Merged into the action table in server.ts (see AllActions there).
import { and, desc, eq } from "drizzle-orm";
import { audit, checkScope, gatewayTimeoutCheck } from "../actions";
import { cancelUnpaid, effectiveAgeMs, timeoutsPaused } from "../core/cancel";
import { stateGet as runtimeStateGet } from "../core/job_state";
import * as schema from "../schema";
import { defineAction, z } from "../space-sdk";

const jobOut = z.object({
  key: z.string(),
  title: z.string(),
  enabled: z.boolean(),
  intervalSec: z.number(),
  schedule: z.string(),
  runRequested: z.boolean(),
  lastStartedAt: z.number().nullable(),
  lastFinishedAt: z.number().nullable(),
  lastStatus: z.string(),
  lastSummary: z.string(),
  consecutiveFailures: z.number(),
});

const runOut = z.object({
  id: z.number(),
  jobKey: z.string(),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
  status: z.string(),
  summary: z.string(),
});

function readState<T>(rows: { key: string; value: string }[], key: string, fallback: T): T {
  const r = rows.find((x) => x.key === key);
  if (!r) return fallback;
  try {
    return JSON.parse(r.value) as T;
  } catch {
    return fallback;
  }
}

export const JobsAdminActions = {
  adminListJobs: defineAction({
    request: z.object({ apiKey: z.string(), runsLimit: z.number().int().min(1).max(200).default(30), jobKey: z.string().optional() }),
    response: z.object({
      ok: z.boolean(),
      reason: z.string(),
      jobs: z.array(jobOut),
      runs: z.array(runOut),
      usdtBreaker: z.object({ tripped: z.boolean(), reason: z.string(), trippedAt: z.number().nullable() }),
      // 2026-10-29: the patrol breaker (superwatchdog) stops every money move incl. GPT 自动代充; it had no reset button
      watchdogBreaker: z.object({ tripped: z.boolean(), reason: z.string() }).default({ tripped: false, reason: "" }),
      alerts: z.array(z.object({ at: z.number(), key: z.string(), text: z.string() })),
    }),
    async handler(ctx, args) {
      const empty = { jobs: [], runs: [], usdtBreaker: { tripped: false, reason: "", trippedAt: null }, watchdogBreaker: { tripped: false, reason: "" }, alerts: [] };
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminListJobs");
      if (!auth.ok) return { ok: false, reason: auth.reason, ...empty };
      const db = ctx.db<typeof schema>();
      const jobs = await db.select().from(schema.jobs);
      let q = db.select().from(schema.jobRuns).orderBy(desc(schema.jobRuns.id)).limit(args.runsLimit).$dynamic();
      if (args.jobKey) q = q.where(eq(schema.jobRuns.jobKey, args.jobKey));
      const runs = await q;
      const state = await db.select().from(schema.jobState);
      const breaker = readState(state, "usdt_patrol", { tripped: false, reason: "", trippedAt: null as number | null });
      const alerts = readState(state, "alerts", { items: [] as { at: number; key: string; text: string }[] }).items ?? [];
      // the patrol breaker is runtime state (job_state) since the foundation merge, not a setting
      const wd = new Map(["superwatchdog_breaker_tripped", "superwatchdog_breaker_reason"].map((k) => [k, runtimeStateGet(ctx, k, "")] as const));
      return {
        ok: true,
        reason: "ok",
        jobs: jobs.map((j) => ({
          key: j.key,
          title: j.title,
          enabled: j.enabled === 1,
          intervalSec: j.intervalSec,
          schedule: j.schedule,
          runRequested: j.runRequested === 1,
          lastStartedAt: j.lastStartedAt,
          lastFinishedAt: j.lastFinishedAt,
          lastStatus: j.lastStatus,
          lastSummary: j.lastSummary,
          consecutiveFailures: j.consecutiveFailures,
        })),
        runs: runs.map((r) => ({ id: r.id, jobKey: r.jobKey, startedAt: r.startedAt, finishedAt: r.finishedAt, status: r.status, summary: r.summary })),
        usdtBreaker: { tripped: !!breaker.tripped, reason: String(breaker.reason ?? ""), trippedAt: breaker.trippedAt ?? null },
        watchdogBreaker: { tripped: wd.get("superwatchdog_breaker_tripped") === "1", reason: wd.get("superwatchdog_breaker_reason") ?? "" },
        alerts: alerts.slice(0, 30),
      };
    },
  }),

  adminUpdateJob: defineAction({
    request: z.object({
      apiKey: z.string(),
      key: z.string(),
      enabled: z.boolean().optional(),
      // At least 60 s; at most one week.
      intervalSec: z.number().int().min(60).max(7 * 24 * 3600).optional(),
    }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminUpdateJob", `job:${args.key}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = ctx.db<typeof schema>();
      const before = (await db.select().from(schema.jobs).where(eq(schema.jobs.key, args.key)))[0];
      if (!before) return { ok: false, reason: "not_found" };
      const patch: Partial<typeof schema.jobs.$inferInsert> = { updatedAt: Date.now() };
      if (args.enabled !== undefined) patch.enabled = args.enabled ? 1 : 0;
      if (args.intervalSec !== undefined) {
        if (before.schedule.includes('"weekly"')) return { ok: false, reason: "weekly_job_interval_fixed" };
        patch.intervalSec = args.intervalSec;
      }
      await db.update(schema.jobs).set(patch).where(eq(schema.jobs.key, args.key));
      await audit(ctx, auth.caller.operatorType, "job.updated", `job:${args.key}`, { enabled: args.enabled, intervalSec: args.intervalSec }, {
        operatorType: auth.caller.operatorType,
        operatorId: auth.caller.operatorId,
        before: { enabled: before.enabled, intervalSec: before.intervalSec },
      });
      return { ok: true, reason: "updated" };
    },
  }),

  adminRunJobNow: defineAction({
    request: z.object({ apiKey: z.string(), key: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminRunJobNow", `job:${args.key}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = ctx.db<typeof schema>();
      const r = await db.update(schema.jobs).set({ runRequested: 1, updatedAt: Date.now() }).where(eq(schema.jobs.key, args.key)).returning({ key: schema.jobs.key });
      if (r.length === 0) return { ok: false, reason: "not_found" };
      await audit(ctx, auth.caller.operatorType, "job.run_requested", `job:${args.key}`, {}, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "queued" };
    },
  }),

  adminResetUsdtPatrolBreaker: defineAction({
    request: z.object({ apiKey: z.string(), secondConfirm: z.boolean().default(false) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminResetUsdtPatrolBreaker");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!args.secondConfirm) return { ok: false, reason: "second_confirm_required: 复位熔断需要二次确认" };
      const db = ctx.db<typeof schema>();
      const value = JSON.stringify({ tripped: false, reason: "", trippedAt: null, consecutiveAnomalies: 0 });
      await db.insert(schema.jobState).values({ key: "usdt_patrol", value }).onConflictDoUpdate({ target: schema.jobState.key, set: { value } });
      await audit(ctx, auth.caller.operatorType, "job.usdt_breaker_reset", "job:usdt-proof-patrol", {}, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "reset" };
    },
  }),

  // Cancel one unpaid order that has gone past the unpaid timeout. Used by the
  // stale-unpaid-cancel job AFTER it has checked the chain for a matching USDT
  // deposit. Same effect as adminCancelOrder plus coupon rollback; no email.
  cancelStaleUnpaidOrder: defineAction({
    request: z.object({ apiKey: z.string(), orderId: z.string(), hours: z.number(), checked: z.string().default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:confirm_paid", "cancelStaleUnpaidOrder", args.orderId);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = ctx.db<typeof schema>();
      const o = (await db.select().from(schema.orders).where(eq(schema.orders.id, args.orderId)))[0];
      if (!o) return { ok: false, reason: "not_found" };
      if (o.status !== "已提交" || o.paymentStatus !== "待核验" || (o.voided ?? 0) === 1) return { ok: false, reason: `state_changed_${o.status}_${o.paymentStatus}` };
      // 地基 B: the clock stands still while the site is closed (maintenance / breaker)
      if (timeoutsPaused()) return { ok: false, reason: "paused_site_closed" };
      if (effectiveAgeMs(ctx, o.createdAt) < args.hours * 3600 * 1000) return { ok: false, reason: "too_recent" };
      const proofs = await db.select().from(schema.paymentProofs).where(eq(schema.paymentProofs.orderId, o.id));
      if (proofs.length > 0 || (o.paymentProof ?? "").trim()) return { ok: false, reason: "has_payment_proof" };
      // 第 9 次核对 G: an order that went to ZPay / 虎皮椒 / BBpay is asked about first, as the chain is for USDT; no answer → not cancelled
      const atGateway = await gatewayTimeoutCheck(ctx, o);
      if (atGateway === "paid") return { ok: false, reason: "paid_at_gateway" };
      if (atGateway === "keep") return { ok: false, reason: "gateway_unchecked" };
      // 地基 B: the one cancel pipeline; a cart's lead goes with the rest of its cart (one payment);
      // the coupon goes back through the pipeline's coupon step
      const moved = await cancelUnpaid(ctx, { kind: "order", id: o.id }, { reason: "unpaid_timeout", by: auth.caller.operatorType, as: "expired", from: ["已提交"] });
      if (!moved.includes(o.id)) return { ok: false, reason: "state_changed" };
      await audit(ctx, auth.caller.operatorType, "order.unpaid_timeout_cancelled", o.id, { hours: args.hours, checked: args.checked }, {
        operatorType: auth.caller.operatorType,
        operatorId: auth.caller.operatorId,
        before: { paymentStatus: o.paymentStatus, voided: o.voided },
        after: { paymentStatus: "已取消", voided: 1 },
      });
      return { ok: true, reason: "cancelled" };
    },
  }),
};
