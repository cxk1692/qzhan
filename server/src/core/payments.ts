// 地基 B · 付款单 payments (统一规范 第 1 条; USDT 方案的 payment_intents 就是它).
//
// One row per payment, for every channel (USDT, official Alipay, Xunhu/WeChat,
// ZPay, personal QR / proof, wholesaler balance, a zero-price coupon order).
// The sub-orders a payment covers are its items (payment_items): a cart's
// items share one payment; an order and the card application of its bundle
// share one payment (the application follows the order: it is confirmed when
// the order is delivered, as before).
//
// confirmPayment() is the one way a payment becomes paid: it claims the row
// in one conditional UPDATE (pending → paid; a second confirmation is a no-op),
// records the facts (source, proof, amount, time) once — they are never
// rewritten for risk — and then hands "paid" to each sub-order (lead first):
// the sub-order's own handler moves it with transition(), and every sub-order
// that moved emits the "paid" event features subscribe to.
//
// Amounts are integers: CNY in fen (amount_fen), USDT in micro-units (usdt_micro).
import type { Ctx } from "../space-sdk";
import { auditRow, now, randomId, settingRaw, sq, tx } from "./db";
import { emitEvent, type SubOrderKind, type SubOrderRef } from "./events";

export type PaymentStatus = "pending" | "paid" | "expired" | "cancelled";
export type PaymentRow = {
  id: string; site_id: string; collector: string; channel: string; method_key: string; instance_key: string;
  amount_fen: number; usdt_micro: number; paid_fen: number | null; paid_usdt_micro: number | null;
  status: PaymentStatus; expires_at: number | null; proof: string; paid_source: string; paid_at: number | null;
  cart_id: string | null; legacy_bundle_id: string | null; created_at: number; updated_at: number;
};
export type PaymentItem = { payment_id: string; ref_kind: SubOrderKind; ref_id: string; role: "lead" | "item" | "follower"; amount_fen: number; seq: number };

export const toFen = (yuan: unknown): number => Math.round((Number(yuan) || 0) * 100);
export const toUsdtMicro = (usdt: unknown): number => {
  const s = String(usdt ?? "").trim();
  if (!s || !/^\d+(\.\d+)?$/.test(s)) return 0;
  const [i, f = ""] = s.split(".");
  return Number(i) * 1_000_000 + Number((f + "000000").slice(0, 6));
};

const TABLE_OF: Record<string, string> = { order: "orders", card_application: "card_applications", card_recharge: "card_recharges", gpt: "gpt_subscriptions" };

export function paymentById(ctx: Ctx, id: string): PaymentRow | null {
  return sq(ctx).query("SELECT * FROM payments WHERE id = ?").get(id) as PaymentRow | null;
}
export function paymentOf(ctx: Ctx, ref: SubOrderRef): PaymentRow | null {
  return sq(ctx).query("SELECT p.* FROM payments p JOIN payment_items i ON i.payment_id = p.id WHERE i.ref_kind = ? AND i.ref_id = ?").get(ref.kind, ref.id) as PaymentRow | null;
}
export function paymentItems(ctx: Ctx, paymentId: string): PaymentItem[] {
  return sq(ctx).query("SELECT * FROM payment_items WHERE payment_id = ? ORDER BY seq, ref_id").all(paymentId) as PaymentItem[];
}

type SubRow = { id: string; status: string; payment_method?: string; payment_instance_key?: string; payable_yuan?: number; due_yuan?: string; usdt_amount?: string | null; cart_id?: string | null; bundle_id?: string | null; site_id?: string; collector?: string; created_at: number; payment_proof?: string | null };
function subRow(ctx: Ctx, ref: SubOrderRef): SubRow | null {
  const t = TABLE_OF[ref.kind];
  if (!t) return null;
  return sq(ctx).query(`SELECT * FROM ${t} WHERE id = ?`).get(ref.id) as SubRow | null;
}

/** When an unpaid payment times out (统一规范 13: the timeout hangs on the payment only). */
function expiresFor(ctx: Ctx, row: SubRow, kind: SubOrderKind): number | null {
  if (kind !== "order") return null;
  if (row.status === "待支付") return row.created_at + (Number(settingRaw(ctx, "pending_order_timeout_min", "30")) || 30) * 60_000;
  return row.created_at + (Number(settingRaw(ctx, "unpaid_order_cancel_hours", "24")) || 24) * 3600_000;
}

/**
 * The payment of a sub-order, created when it has none (new sub-orders, and
 * rows from before the payments table). A cart item joins its cart's payment;
 * an order of a bundle and the bundle's card application share one.
 */
export function ensurePayment(ctx: Ctx, ref: SubOrderRef): PaymentRow | null {
  return tx(ctx, () => {
    const have = paymentOf(ctx, ref);
    if (have) return have;
    const row = subRow(ctx, ref);
    if (!row) return null;
    const db = sq(ctx);
    // the payment to join: same cart, or same bundle
    let pid: string | null = null;
    if (row.cart_id) {
      pid = (db.query("SELECT i.payment_id FROM payment_items i JOIN orders o ON o.id = i.ref_id AND i.ref_kind = 'order' WHERE o.cart_id = ? LIMIT 1").get(row.cart_id) as { payment_id: string } | null)?.payment_id ?? null;
    }
    if (!pid && row.bundle_id) {
      pid = (db.query("SELECT payment_id FROM payment_items WHERE (ref_kind = 'order' AND ref_id IN (SELECT id FROM orders WHERE bundle_id = ?)) OR (ref_kind = 'card_application' AND ref_id IN (SELECT id FROM card_applications WHERE bundle_id = ?)) LIMIT 1").get(row.bundle_id, row.bundle_id) as { payment_id: string } | null)?.payment_id ?? null;
    }
    const amountFen = ref.kind === "order" ? toFen(row.payable_yuan) : toFen(row.due_yuan);
    const role: PaymentItem["role"] = ref.kind === "card_application" && row.bundle_id ? "follower" : "item";
    if (!pid) {
      pid = randomId("PAY", 12);
      let cartFen = amountFen, cartUsdt = toUsdtMicro(row.usdt_amount);
      if (row.cart_id) {
        const cart = db.query("SELECT payable_yuan, usdt_amount FROM carts WHERE id = ?").get(row.cart_id) as { payable_yuan: number; usdt_amount: string | null } | null;
        if (cart) { cartFen = toFen(cart.payable_yuan); cartUsdt = toUsdtMicro(cart.usdt_amount); }
      }
      const paid = row.status === "已支付" || row.status === "已交付" || row.status === "已退款";
      db.query(`INSERT INTO payments (id, site_id, collector, channel, method_key, instance_key, amount_fen, usdt_micro, status, expires_at, proof, paid_source, paid_at, cart_id, legacy_bundle_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', NULL, ?, ?, ?, ?)`).run(
        pid, row.site_id || "main", row.collector || "platform", channelOf(row.payment_method ?? ""), row.payment_method ?? "", row.payment_instance_key ?? "",
        cartFen, cartUsdt, paid ? "paid" : "pending", paid ? null : expiresFor(ctx, row, ref.kind), (row.payment_proof ?? "").trim(),
        row.cart_id ?? null, row.bundle_id ?? null, row.created_at, now(),
      );
    }
    const add = (kind: SubOrderKind, id: string, r: PaymentItem["role"], fen: number) => {
      const seq = (db.query("SELECT COUNT(*) AS n FROM payment_items WHERE payment_id = ?").get(pid) as { n: number }).n;
      db.query("INSERT OR IGNORE INTO payment_items (payment_id, ref_kind, ref_id, role, amount_fen, seq) VALUES (?, ?, ?, ?, ?, ?)").run(pid, kind, id, r, fen, seq);
    };
    add(ref.kind, ref.id, role, amountFen);
    // the sub-orders paid together with this one: the rest of its cart, the rest of its bundle
    if (row.cart_id) {
      for (const o of db.query("SELECT id, payable_yuan FROM orders WHERE cart_id = ? ORDER BY id").all(row.cart_id) as { id: string; payable_yuan: number }[]) add("order", o.id, "item", toFen(o.payable_yuan));
    }
    if (row.bundle_id) {
      for (const o of db.query("SELECT id, payable_yuan FROM orders WHERE bundle_id = ? AND cart_id IS NULL").all(row.bundle_id) as { id: string; payable_yuan: number }[]) add("order", o.id, "item", toFen(o.payable_yuan));
      for (const a of db.query("SELECT id, due_yuan FROM card_applications WHERE bundle_id = ?").all(row.bundle_id) as { id: string; due_yuan: string }[]) add("card_application", a.id, "follower", toFen(a.due_yuan));
    }
    return paymentById(ctx, pid);
  });
}

export function channelOf(methodKey: string): string {
  const m = methodKey.toLowerCase();
  if (m.includes("usdt")) return "usdt";
  if (m.startsWith("alipay_wap") || m === "alipay_official") return "alipay_wap";
  if (m === "wechat") return "wechat_personal"; // the owner's own 微信收款码 (B 端第 2d 步), confirmed by hand
  if (m.includes("xunhu") || m.includes("wechat")) return "xunhu";
  if (m === "epay_wxpay" || m === "epay_alipay") return m;
  if (m.includes("zpay")) return "zpay";
  if (m.includes("alipay") || m.includes("支付宝")) return "alipay_personal";
  return m || "unknown";
}

// ---- confirmPayment ----------------------------------------------------------------------------

export type ItemResult = { ok: boolean; claimed: boolean; reason?: string; value?: unknown; /** the handler emitted "paid" itself (right after its claim, before delivering) */ paidEmitted?: boolean };
export type PaidHandler = (ctx: Ctx, ref: SubOrderRef, info: { paymentId: string; source: string }) => Promise<ItemResult>;
const handlers = new Map<SubOrderKind, PaidHandler>();
/** Each sub-order kind says how it takes a confirmed payment (actions.ts registers order / card / recharge / gpt). */
export function registerPaidHandler(kind: SubOrderKind, fn: PaidHandler): void {
  handlers.set(kind, fn);
}

export type ConfirmOptions = {
  source: string;
  proof?: string;
  paidFen?: number;
  paidUsdtMicro?: number;
  /** override the registered handler for every item of this payment (a call site's own claim) */
  onItem?: PaidHandler;
};
export type ConfirmResult = { ok: boolean; reason: string; paymentId: string; newlyPaid: boolean; items: { ref: SubOrderRef; result: ItemResult }[] };

/** The order in which the sub-orders of a payment take it: a cart's lead first; followers are left to their lead. */
function dispatchOrder(ctx: Ctx, pay: PaymentRow, first: SubOrderRef): SubOrderRef[] {
  const items = paymentItems(ctx, pay.id).filter((i) => i.role !== "follower");
  let leadId = first.id;
  if (pay.cart_id) leadId = (sq(ctx).query("SELECT lead_order_id FROM carts WHERE id = ?").get(pay.cart_id) as { lead_order_id: string } | null)?.lead_order_id || first.id;
  const refs = items.map((i) => ({ kind: i.ref_kind, id: i.ref_id }));
  refs.sort((a, b) => (a.id === leadId ? -1 : b.id === leadId ? 1 : a.id.localeCompare(b.id)));
  if (!refs.some((r) => r.kind === first.kind && r.id === first.id)) refs.unshift(first);
  return refs;
}

/**
 * Confirm a payment (by any of its sub-orders). Claims the payment row once,
 * then each sub-order takes it through its handler. `ok` follows the lead
 * sub-order: when the lead refuses (e.g. it was cancelled by a person) and
 * this call had just claimed the payment, the claim is undone so the money is
 * handled by the caller's own rule (paid-after-cancel to-do).
 */
export async function confirmPayment(ctx: Ctx, ref: SubOrderRef, opts: ConfirmOptions): Promise<ConfirmResult> {
  const pay = ensurePayment(ctx, ref);
  if (!pay) return { ok: false, reason: "not_found", paymentId: "", newlyPaid: false, items: [] };
  const before = pay.status;
  const claim = sq(ctx).query("UPDATE payments SET status = 'paid', paid_source = ?, proof = CASE WHEN ? != '' THEN ? ELSE proof END, paid_fen = COALESCE(?, paid_fen, amount_fen), paid_usdt_micro = COALESCE(?, paid_usdt_micro), paid_at = ?, updated_at = ? WHERE id = ? AND status != 'paid'")
    .run(opts.source, opts.proof ?? "", opts.proof ?? "", opts.paidFen ?? null, opts.paidUsdtMicro ?? null, now(), now(), pay.id);
  const newlyPaid = claim.changes === 1;
  if (newlyPaid) auditRow(ctx, "system", "payment.confirmed", pay.id, { source: opts.source, first: ref, from: before }, { operatorType: "system" });
  const out: ConfirmResult = { ok: true, reason: newlyPaid ? "confirmed" : "already_paid", paymentId: pay.id, newlyPaid, items: [] };
  const order = dispatchOrder(ctx, pay, ref);
  for (let i = 0; i < order.length; i++) {
    const item = order[i]!;
    const fn = opts.onItem ?? handlers.get(item.kind);
    if (!fn) { out.items.push({ ref: item, result: { ok: true, claimed: false, reason: "no_handler" } }); continue; }
    let result: ItemResult;
    try {
      result = await fn(ctx, item, { paymentId: pay.id, source: opts.source });
    } catch (e) {
      result = { ok: false, claimed: false, reason: e instanceof Error ? e.message : String(e) };
    }
    out.items.push({ ref: item, result });
    if (i === 0 && !result.ok) {
      if (newlyPaid) {
        sq(ctx).query("UPDATE payments SET status = ?, paid_source = '', paid_at = NULL, updated_at = ? WHERE id = ? AND status = 'paid'").run(before, now(), pay.id);
        auditRow(ctx, "system", "payment.confirm_undone", pay.id, { reason: result.reason, lead: item }, { operatorType: "system" });
      }
      return { ...out, ok: false, reason: result.reason ?? "lead_refused", newlyPaid: false };
    }
    if (!result.ok && i > 0) auditRow(ctx, "system", "payment.item_failed", item.id, { paymentId: pay.id, reason: result.reason }, { operatorType: "system" });
    if (result.claimed && !result.paidEmitted) await emitEvent(ctx, "paid", { ref: item, paymentId: pay.id, source: opts.source });
  }
  return out;
}

/** A payment that is paid the moment it is made (wholesaler balance): one row, already paid. */
export function recordPaidPayment(ctx: Ctx, opts: { ref: SubOrderRef; channel: string; amountFen?: number; usdtMicro?: number; source: string; siteId?: string; collector?: string }): string {
  const id = randomId("PAY", 12);
  tx(ctx, () => {
    sq(ctx).query(`INSERT INTO payments (id, site_id, collector, channel, method_key, instance_key, amount_fen, usdt_micro, paid_fen, paid_usdt_micro, status, expires_at, proof, paid_source, paid_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, 'paid', NULL, '', ?, ?, ?, ?)`).run(id, opts.siteId ?? "main", opts.collector ?? "platform", opts.channel, opts.channel, opts.amountFen ?? 0, opts.usdtMicro ?? 0, opts.amountFen ?? 0, opts.usdtMicro ?? 0, opts.source, now(), now(), now());
    sq(ctx).query("INSERT OR IGNORE INTO payment_items (payment_id, ref_kind, ref_id, role, amount_fen, seq) VALUES (?, ?, ?, 'item', ?, 0)").run(id, opts.ref.kind, opts.ref.id, opts.amountFen ?? 0);
  });
  return id;
}

/** Mark an unpaid payment cancelled / expired (the cancel pipeline). Never touches a paid one. */
export function closePayment(ctx: Ctx, paymentId: string, status: "cancelled" | "expired"): boolean {
  return sq(ctx).query("UPDATE payments SET status = ?, updated_at = ? WHERE id = ? AND status = 'pending'").run(status, now(), paymentId).changes === 1;
}
/** A payment that timed out and was revived (money on its way): pending again. */
export function reopenPayment(ctx: Ctx, paymentId: string): boolean {
  return sq(ctx).query("UPDATE payments SET status = 'pending', updated_at = ? WHERE id = ? AND status IN ('cancelled','expired')").run(now(), paymentId).changes === 1;
}
/** The gateway instance a payment page was opened on (the instance is a fact of the payment). */
export function notePaymentInstance(ctx: Ctx, ref: SubOrderRef, methodKey: string, instanceKey: string): void {
  const pay = ensurePayment(ctx, ref);
  if (!pay || pay.status === "paid") return;
  sq(ctx).query("UPDATE payments SET method_key = ?, channel = ?, instance_key = ?, updated_at = ? WHERE id = ?").run(methodKey, channelOf(methodKey), instanceKey, now(), pay.id);
}
