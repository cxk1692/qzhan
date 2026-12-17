// 地基 B · 取消管道 (统一规范 第 13 条).
//
// One way to cancel unpaid sub-orders. The timeout hangs on the payment only
// (payments.expires_at), and its clock stands still while the site is closed
// (maintenance / breaker: site_gate.pausedMsBetween). Cancelling:
//   1. moves each sub-order with transition() (only from an unpaid state, so a
//      payment that lands at the same moment wins);
//   2. closes the payment (pending → cancelled / expired);
//   3. puts things back in this order: frozen agent money, stock reservations,
//      the coupon use, lottery chances (each step registered by its owner);
//   4. emits "cancelled" for every sub-order that moved.
// A payment gateway's own order should expire before ours (gatewayExpiryMinutes;
// passing it to each adapter is left for the payment lines), so money does not
// arrive for a cancelled order; if it still does, the paid-after-cancel rule
// (revive or a to-do, in applyGatewayPaid) handles it.
import { eq } from "drizzle-orm";
import * as schema from "../schema";
import type { Ctx } from "../space-sdk";
import { auditRow, now, settingRaw, sq } from "./db";
import { emitEvent, type SubOrderRef } from "./events";
import { transition, STATUS } from "./order_state";
import { closePayment, ensurePayment, paymentItems } from "./payments";
import { gatePausedNow, pausedMsBetween } from "./site_gate";

export const CANCEL_STEPS = ["freeze", "stock", "coupon", "lottery"] as const;
export type CancelStep = (typeof CANCEL_STEPS)[number];
type StepFn = (ctx: Ctx, ref: SubOrderRef) => Promise<void> | void;
const steps = new Map<CancelStep, StepFn>();
/** The owner of each put-back step registers it (actions.ts: coupon; L5: freeze; L6: lottery). */
export function registerCancelStep(step: CancelStep, fn: StepFn): void {
  steps.set(step, fn);
}

/** Age of a sub-order not counting the time the site was closed. */
export function effectiveAgeMs(ctx: Ctx, createdAt: number, at = now()): number {
  return at - createdAt - pausedMsBetween(ctx, createdAt, at);
}
/** Timeout cancellations do nothing while the site is closed. */
export function timeoutsPaused(): boolean {
  return gatePausedNow();
}

export type CancelOptions = {
  reason: string;
  by: string;
  /** the payment closes as "expired" (timeout) or "cancelled" (a person) */
  as: "expired" | "cancelled";
  /** status words the sub-order may be cancelled from (default: unpaid ones) */
  from?: readonly string[];
  /** cancel only this sub-order, not the rest of its payment (each gateway order runs on its own clock) */
  onlyThis?: boolean;
};

/** Cancel one unpaid order (and, for a cart, the rest of its payment). Returns the ids that moved. */
export async function cancelUnpaid(ctx: Ctx, ref: SubOrderRef, opts: CancelOptions): Promise<string[]> {
  if (ref.kind !== "order") throw new Error("cancel pipeline: only orders are cancelled automatically so far");
  const pay = ensurePayment(ctx, ref);
  const refs: SubOrderRef[] = pay && !opts.onlyThis ? paymentItems(ctx, pay.id).filter((i) => i.ref_kind === "order").map((i) => ({ kind: i.ref_kind, id: i.ref_id })) : [ref];
  if (!refs.some((r) => r.id === ref.id)) refs.unshift(ref);
  const from = opts.from ?? [STATUS.order.submitted, STATUS.order.pending];
  const moved: string[] = [];
  const at = now();
  for (const r of refs) {
    const ok = transition(ctx, "order", r.id, {
      from,
      where: eq(schema.orders.voided, 0),
      set: { voided: 1, paymentStatus: STATUS.payment.cancelled, fulfillmentStatus: STATUS.fulfillment.cancelled, updatedAt: at },
    });
    if (ok) moved.push(r.id);
  }
  if (moved.length === 0) return moved;
  // the payment closes once none of its sub-orders still waits for it
  const stillOpen = pay ? (sq(ctx).query("SELECT COUNT(*) AS n FROM payment_items i JOIN orders o ON o.id = i.ref_id AND i.ref_kind = 'order' WHERE i.payment_id = ? AND o.voided = 0 AND o.status IN ('待支付','已提交')").get(pay.id) as { n: number }).n : 0;
  if (pay && stillOpen === 0) closePayment(ctx, pay.id, opts.as);
  for (const id of moved) {
    for (const s of CANCEL_STEPS) {
      const fn = steps.get(s);
      if (!fn) continue;
      try { await fn(ctx, { kind: "order", id }); } catch (e) { auditRow(ctx, "system", "cancel.step_failed", id, { step: s, error: e instanceof Error ? e.message : String(e) }, { operatorType: "system" }); }
    }
    await emitEvent(ctx, "cancelled", { ref: { kind: "order", id }, reason: opts.reason, paymentId: pay?.id });
  }
  auditRow(ctx, opts.by, "cancel.pipeline", ref.id, { moved, reason: opts.reason, as: opts.as }, { operatorType: opts.by === "system" ? "system" : opts.by });
  return moved;
}

/** The default gateway page lifetime: a little shorter than our own timeout (minutes). */
export function gatewayExpiryMinutes(ctx: Ctx): number {
  const ours = Number(settingRaw(ctx, "pending_order_timeout_min", "30")) || 30;
  return Math.max(5, ours - 5);
}
