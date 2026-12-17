// 地基 B · 发货闸门 deliveryGate(子单) (统一规范 第 4 条, 熔断清单 A 第 5 条).
//
// Every path that sends goods out asks this one function first, in this order:
//   1. breaker   site level >= 2 (停出货), or a local breaker check registered by
//                L3 (spec / payment instance / coupon / agent …) → held "熔断暂停"
//   2. holds     any unreleased order_holds row → not deliverable
//   3. floor     paid below cost, or below delivery_floor_list_pct (default 50) %
//                of the list price → a "floor" hold + alert (an approved coupon
//                hold is the exception). On from launch day (setting
//   4. payment   the payment is final (sub-order 已支付 + 已确认, payments row paid)
//   5. stock     take the stock (the registered stock taker; idempotent)
// When everything passes the "deliverable" event is emitted.
//
// The owner's own manual handling may pass `by: "owner"`: it skips the site
// breaker level (店主本人单笔手动处理放行并审计) but never the holds.
import type { Ctx } from "../space-sdk";
import { auditRow, settingRaw, sq } from "./db";
import { emit as emitAlert } from "./alerts";
import { emitEvent, type SubOrderRef } from "./events";
import { addHold, openHolds, wasReleased, type HoldRow } from "./holds";
import { paymentOf } from "./payments";
import { breakerLevel } from "./site_gate";

export type StockResult = { ok: boolean; reason: string; credential?: string | null };
export type GateResult =
  | { ok: true; stock: StockResult | null }
  | { ok: false; reason: "breaker" | "local_breaker" | "held" | "below_floor" | "payment_not_final" | "out_of_stock" | "stock_error" | "not_found"; detail: string; holds?: HoldRow[]; stock?: StockResult };

export type GateOptions = { source: string; by?: "owner" | "admin" | "system" | "customer"; /** take the stock (default true for orders) */ takeStock?: boolean };

/** Local breakers (L3): return a reason to stop this sub-order, or "". */
type LocalCheck = (ctx: Ctx, ref: SubOrderRef) => string | Promise<string>;
const localChecks: { name: string; fn: LocalCheck }[] = [];
export function registerLocalBreakerCheck(name: string, fn: LocalCheck): void {
  const i = localChecks.findIndex((c) => c.name === name);
  if (i >= 0) localChecks.splice(i, 1);
  localChecks.push({ name, fn });
}

type StockTaker = (ctx: Ctx, ref: SubOrderRef) => Promise<StockResult>;
const stockTakers = new Map<string, StockTaker>();
/** actions.ts registers how stock is taken for orders (deductInventory). */
export function registerStockTaker(kind: SubOrderRef["kind"], fn: StockTaker): void {
  stockTakers.set(kind, fn);
}

/**
 * L3 熔断: how a held sub-order is sent out again once its breaker hold is released (the
 * paused-delivery queue). actions.ts registers orders (deliverPaid, which asks this gate again).
 */
export type RedeliverResult = { ok: boolean; delivered: boolean; reason: string };
type Redeliverer = (ctx: Ctx, id: string) => Promise<RedeliverResult>;
const redeliverers = new Map<string, Redeliverer>();
export function registerRedeliverer(kind: SubOrderRef["kind"], fn: Redeliverer): void {
  redeliverers.set(kind, fn);
}
export async function redeliver(ctx: Ctx, ref: SubOrderRef): Promise<RedeliverResult> {
  const fn = redeliverers.get(ref.kind);
  return fn ? fn(ctx, ref.id) : { ok: false, delivered: false, reason: "no_redeliverer: 这种子单放行后请到它自己的页面点重试" };
}

type OrderFloorRow = { id: string; spec_id: number; spec_name: string; payable_yuan: number; base_yuan: number; delta_yuan: number; agent_markup_yuan: number; coupon_code: string | null; hold_status: string; status: string; payment_status: string };

/** The floor rule for one order: "" when fine, else the reason it is below the floor. */
export function floorBreach(ctx: Ctx, o: OrderFloorRow): string {
  if (settingRaw(ctx, "delivery_floor_enabled", "0").trim() !== "1") return "";
  // an approved coupon hold (the owner looked at the price already) is the exception
  if (o.hold_status === "approved" || wasReleased(ctx, { kind: "order", id: o.id }, "coupon")) return "";
  // released once by a person (they looked at the price): not held again
  if (wasReleased(ctx, { kind: "order", id: o.id }, "floor")) return "";
  const paidFen = Math.round(Number(o.payable_yuan) * 100);
  const cost = sq(ctx).query("SELECT cost_cents FROM spec_costs WHERE spec_id = ?").get(o.spec_id) as { cost_cents: number } | null;
  if (cost && cost.cost_cents > 0 && paidFen < cost.cost_cents) return `实付 ¥${(paidFen / 100).toFixed(2)} 低于成本 ¥${(cost.cost_cents / 100).toFixed(2)}`;
  const pct = Number(settingRaw(ctx, "delivery_floor_list_pct", "50"));
  const listFen = Math.round((Number(o.base_yuan) + Number(o.delta_yuan) + Number(o.agent_markup_yuan || 0)) * 100);
  if (Number.isFinite(pct) && pct > 0 && listFen > 0 && paidFen * 100 < listFen * pct) return `实付 ¥${(paidFen / 100).toFixed(2)} 低于标价 ¥${(listFen / 100).toFixed(2)} 的 ${pct}%`;
  return "";
}

const TABLE_OF: Record<string, string> = { order: "orders", card_application: "card_applications", card_recharge: "card_recharges", gpt: "gpt_subscriptions" };

/** The one question every delivery path asks. */
export async function deliveryGate(ctx: Ctx, ref: SubOrderRef, opts: GateOptions): Promise<GateResult> {
  const owner = opts.by === "owner";
  // 1. breaker
  if (!owner && breakerLevel() >= 2) {
    if (ref.kind !== "wholesaler_order") addHold(ctx, ref, { source: "breaker", reason: "熔断暂停（全站停出货）" });
    return { ok: false, reason: "breaker", detail: "熔断暂停" };
  }
  for (const c of localChecks) {
    const why = await c.fn(ctx, ref);
    if (why) {
      if (ref.kind !== "wholesaler_order") addHold(ctx, ref, { source: "breaker", reason: `熔断暂停（${why}）` });
      return { ok: false, reason: "local_breaker", detail: why };
    }
  }
  // 2. holds
  const holds = openHolds(ctx, ref).filter((h) => !(owner && h.source === "breaker"));
  if (holds.length > 0) return { ok: false, reason: "held", detail: holds.map((h) => h.source).join(","), holds };
  if (ref.kind === "wholesaler_order") return { ok: true, stock: null }; // paid from balance; stock is taken by its own path
  const t = TABLE_OF[ref.kind];
  const row = t ? (sq(ctx).query(`SELECT * FROM ${t} WHERE id = ?`).get(ref.id) as (OrderFloorRow & { status: string; payment_status: string }) | null) : null;
  if (!row) return { ok: false, reason: "not_found", detail: ref.id };
  // 3. floor (goods orders)
  if (ref.kind === "order") {
    const why = floorBreach(ctx, row);
    if (why) {
      addHold(ctx, ref, { source: "floor", reason: why });
      auditRow(ctx, "system", "order.floor_held", ref.id, { reason: why, source: opts.source }, { operatorType: "system" });
      await emitAlert(ctx, "delivery_floor", {
        subject: `【AI基地】实付低于成本，已扣住 ${ref.id}`,
        body: `${row.spec_name}：${why}。钱已收到（${opts.source}），没有发货。请到后台核对后放行或退款。`,
        todo: { orderId: ref.id, title: `实付低于底线已扣住 ${ref.id}`, detail: `${row.spec_name}：${why}。核对后放行或退款。`, pinned: true, escalated: true },
      });
      return { ok: false, reason: "below_floor", detail: why };
    }
  }
  // 4. payment final
  if (row.status !== "已支付" || row.payment_status !== "已确认") return { ok: false, reason: "payment_not_final", detail: `${row.status}/${row.payment_status}` };
  const pay = paymentOf(ctx, ref);
  if (pay && pay.status !== "paid") {
    // a sub-order confirmed by an older path that did not go through confirmPayment: the
    // sub-order's own confirmed payment is the fact; bring the payment row in line (logged)
    sq(ctx).query("UPDATE payments SET status = 'paid', paid_source = CASE WHEN paid_source = '' THEN 'sub_order' ELSE paid_source END, paid_at = COALESCE(paid_at, ?), updated_at = ? WHERE id = ? AND status != 'paid'").run(Date.now(), Date.now(), pay.id);
    auditRow(ctx, "system", "payment.healed_from_sub_order", pay.id, { ref, was: pay.status }, { operatorType: "system" });
  }
  // 5. stock
  let stock: StockResult | null = null;
  if (opts.takeStock !== false) {
    const taker = stockTakers.get(ref.kind);
    if (taker) {
      stock = await taker(ctx, ref);
      if (!stock.ok) {
        const oos = stock.reason === "sold_out" || stock.reason === "pool_empty";
        return { ok: false, reason: oos ? "out_of_stock" : "stock_error", detail: stock.reason, stock };
      }
    }
  }
  await emitEvent(ctx, "deliverable", { ref, source: opts.source });
  return { ok: true, stock };
}
