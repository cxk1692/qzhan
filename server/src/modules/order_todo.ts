// 订单页「要处理」（后台重整第 7 步，2026-11-03，方案页「订单：全部订单 · 要处理」）：店主要动手的订单，
// 和首页「要处理」（brief.ts）同一套规矩。原来的「待审核」页（风控、优惠券）并进来。
// 每单只给一件事（最要紧的那件），订单列表按它显示一句话和一个主按钮。
import { canonicalStatus, STATUS } from "../core/order_state";
import { sq } from "../core/db";
import type { Ctx } from "../space-sdk";

export type OrderTodo = "" | "coupon" | "risk" | "confirm" | "pay" | "paycheck" | "gwcheck" | "manual" | "unknown" | "failed";

type Row = { id: string; status: string; paymentStatus: string; fulfillmentStatus: string; holdStatus: string | null; couponHold: number | null; voided: number | null };

const ENDED: string[] = [STATUS.order.refunded, STATUS.order.cancelled, STATUS.order.rejected];

/** The one thing the owner has to do on this order, or "" (failed = order ids whose delivery task failed; unchecked = gatewayUnchecked). */
export function orderTodo(o: Row, failed: Set<string>, unchecked?: Set<string>): OrderTodo {
  // 第 9 次核对 G: the gateway said paid and we could not check it yet; also on an order the timeout had already cancelled (a late payment brings it back)
  if (unchecked?.has(o.id) && !ENDED.includes(canonicalStatus(o.status)) && o.status !== STATUS.order.paid && o.status !== STATUS.order.delivered) return "gwcheck";
  if ((o.voided ?? 0) === 1 || ENDED.includes(canonicalStatus(o.status))) return "";
  const hold = o.holdStatus ?? "";
  if ((o.couponHold ?? 0) === 1 && hold === "pending") return "coupon";
  if (hold === "risk_pending") return "risk";
  if (hold === "confirm_pending") return "confirm";
  const pay = canonicalStatus(o.paymentStatus);
  if (pay === STATUS.payment.checking) return "pay";
  if (pay === STATUS.payment.anomaly || pay === STATUS.payment.manualReview) return "paycheck";
  const ful = canonicalStatus(o.fulfillmentStatus);
  if (ful === STATUS.fulfillment.manual || ful === STATUS.fulfillment.manualReview) return o.status === STATUS.order.paid ? "manual" : "";
  if (ful === STATUS.fulfillment.unknown) return "unknown";
  if (ful === STATUS.fulfillment.failed || failed.has(o.id)) return "failed";
  return "";
}

/** order ids with a failed delivery task */
export function failedTaskOrders(ctx: Ctx): Set<string> {
  return new Set((sq(ctx).query("SELECT DISTINCT order_id id FROM fulfillment_tasks WHERE status = 'failed'").all() as { id: string }[]).map((r) => r.id));
}

/**
 * 第 9 次核对 G: orders whose payment the gateway vouched for but we could not check yet (gateway_checks): a 「paid」 notice whose 查单 failed, and any
 * row the hour of asking again gave up on (shown for 3 days: by then the gateway has stopped resending). A 「not paid yet」 notice is not shown: it is
 * either a moment early or forged, and the recheck tells which within 10 minutes.
 */
export function gatewayUnchecked(ctx: Ctx): Set<string> {
  try {
    return new Set((sq(ctx).query("SELECT order_id id FROM gateway_checks WHERE (state = 'open' AND why = 'confirm_failed') OR (state = 'gave_up' AND first_at > ?)").all(Date.now() - 3 * 86_400_000) as { id: string }[]).map((r) => r.id));
  } catch { return new Set(); } // a database from before 0219
}

/** how many orders are waiting for the owner (the badge on 订单 › 要处理) */
export function todoOrderCount(ctx: Ctx): number {
  const failed = failedTaskOrders(ctx);
  const unchecked = gatewayUnchecked(ctx);
  const rows = sq(ctx).query(`SELECT id, status, payment_status paymentStatus, fulfillment_status fulfillmentStatus, hold_status holdStatus, coupon_hold couponHold, voided
    FROM orders WHERE voided = 0 AND status NOT IN ('已退款', '已取消', '被拒绝')`).all() as Row[];
  const voidedUnchecked = unchecked.size ? (sq(ctx).query(`SELECT id, status, payment_status paymentStatus, fulfillment_status fulfillmentStatus, hold_status holdStatus, coupon_hold couponHold, voided
    FROM orders WHERE voided = 1 AND id IN (${[...unchecked].map(() => "?").join(",")})`).all(...unchecked) as Row[]) : [];
  return [...rows, ...voidedUnchecked].filter((r) => orderTodo(r, failed, unchecked) !== "").length;
}
