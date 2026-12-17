// 地基 B · 退款管道 refund(子单, 金额, 原因) (统一规范 第 13、14 条).
//
// One way to give money back for a paid sub-order:
//   1. (full refund) move the sub-order to 已退款 with transition() — claimed
//      once, so two clicks cannot refund twice;
//   2. run the registered steps in this order: stop delivery, record the refund,
//      put stock back, release the coupon, reverse the commission, email;
//   3. release its open holds as "rejected";
//   4. reverse its payables (the payables ledger, a reverse row per live row);
//   5. emit "refunded" — features (promoters, lottery, …) subscribe to it.
// Refund actions that do their own bookkeeping (card records, GPT, partial
// refund records) call refund() with claim:false; steps 3–5 still run once.
import type { Ctx } from "../space-sdk";
import { auditRow } from "./db";
import { emitEvent, type SubOrderRef } from "./events";
import { releaseHolds } from "./holds";
import { payableReverseSource } from "./ledgers";
import { STATUS, transition, isStateKind } from "./order_state";

export const REFUND_STEPS = ["stop_delivery", "record", "stock", "coupon", "commission", "mail"] as const;
export type RefundStep = (typeof REFUND_STEPS)[number];
export type RefundInfo = { amountFen: number; reason: string; by: string; operatorType: string; operatorId?: string; method?: string; refundId?: string };
type StepFn = (ctx: Ctx, ref: SubOrderRef, info: RefundInfo) => Promise<void> | void;
const steps = new Map<string, StepFn>();
/** Register a step for a kind of sub-order (key "order:stock" etc.). */
export function registerRefundStep(kind: SubOrderRef["kind"], step: RefundStep, fn: StepFn): void {
  steps.set(`${kind}:${step}`, fn);
}

export type RefundOptions = RefundInfo & {
  /** claim the sub-order as 已退款 first (full refund); false when the caller already did its own claim */
  claim: boolean;
  /** run only these registered steps (default: all of them) */
  only?: RefundStep[];
};

/** Returns false when the claim found the sub-order already refunded (nothing else ran). */
export async function refund(ctx: Ctx, ref: SubOrderRef, opts: RefundOptions): Promise<boolean> {
  if (opts.claim) {
    if (!isStateKind(ref.kind)) throw new Error(`refund: ${ref.kind} cannot be claimed here`);
    const ok = transition(ctx, ref.kind, ref.id, { from: [STATUS.order.paid, STATUS.order.delivered], set: { status: STATUS.order.refunded } as never });
    if (!ok) return false;
  }
  for (const s of REFUND_STEPS) {
    if (opts.only && !opts.only.includes(s)) continue;
    const fn = steps.get(`${ref.kind}:${s}`);
    if (fn) await fn(ctx, ref, opts);
  }
  releaseHolds(ctx, ref, { sources: "all", by: "owner", who: opts.by, note: `退款：${opts.reason}`, outcome: "rejected" });
  releaseHolds(ctx, ref, { sources: "all", by: "admin", who: opts.by, note: `退款：${opts.reason}`, outcome: "rejected" });
  payableReverseSource(ctx, ref.kind, ref.id, `refund: ${opts.reason}`);
  auditRow(ctx, opts.by, "refund.pipeline", `${ref.kind}:${ref.id}`, { amountFen: opts.amountFen, reason: opts.reason, claimed: opts.claim }, { operatorType: opts.operatorType, operatorId: opts.operatorId ?? "" });
  await emitEvent(ctx, "refunded", { ref, amountFen: opts.amountFen, reason: opts.reason, refundId: opts.refundId });
  return true;
}
