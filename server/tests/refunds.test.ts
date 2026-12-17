// Refunds (2026-10-20): only paid orders, once, delivery stops, a sent
// upstream step raises a to-do, money that left cannot be "un-sent".
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer(); s.db.exec("UPDATE specs SET inventory_mode = 'manual', inventory_qty = 50 WHERE id = 1"); }, 30_000);
afterAll(async () => { await s?.stop(); });
const place = () => s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` });
const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
const refund = (orderId: string) => s.call("refundOrder", { orderId, apiKey: OWNER_KEY, reason: "t", secondConfirm: true });

test("an unpaid order cannot be refunded", async () => {
  const r = await place();
  expect((await refund(r.order.id)).reason).toStartWith("not_paid");
  expect((await s.call("adminCreateRefund", { apiKey: OWNER_KEY, orderId: r.order.id, amountYuan: 1 })).reason).toStartWith("not_paid");
  expect((s.db.query("SELECT COUNT(*) n FROM refund_records WHERE order_id = ?").get(r.order.id) as any).n).toBe(0);
});

test("two refunds at the same moment make one record", async () => {
  const r = await place();
  await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
  const out = await Promise.all([refund(r.order.id), refund(r.order.id), refund(r.order.id)]);
  expect(out.filter((x) => x.ok).length).toBe(1);
  expect((s.db.query("SELECT COUNT(*) n FROM refund_records WHERE order_id = ?").get(r.order.id) as any).n).toBe(1);
});

test("refunding stops delivery; a step already sent upstream raises a to-do", async () => {
  const r = await place();
  await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
  s.db.query("UPDATE fulfillment_steps SET status = '处理中', external_id = 'UP-1' WHERE order_id = ?").run(r.order.id);
  expect((await refund(r.order.id)).ok).toBe(true);
  expect((s.db.query("SELECT status FROM fulfillment_steps WHERE order_id = ?").all(r.order.id) as any[]).every((x) => x.status === "已作废")).toBe(true);
  expect((s.db.query("SELECT COUNT(*) n FROM anomalies WHERE order_id = ? AND kind = 'refund_upstream_in_flight'").get(r.order.id) as any).n).toBe(1);
});

test("a partial refund keeps the stock; an arrived refund cannot be moved back", async () => {
  const r = await place();
  await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
  const qty = () => (s.db.query("SELECT inventory_qty q FROM specs WHERE id = 1").get() as any).q;
  const before = qty();
  const c = await s.call("adminCreateRefund", { apiKey: OWNER_KEY, orderId: r.order.id, amountYuan: 5, reason: "差价" });
  const u = { apiKey: OWNER_KEY, refundId: c.refundId, reason: "到账", secondConfirm: true };
  expect((await s.call("adminUpdateRefundStatus", { ...u, status: "已到账" })).ok).toBe(true);
  expect(qty()).toBe(before);
  expect(order(r.order.id).status).not.toBe("已退款");
  expect((await s.call("adminUpdateRefundStatus", { ...u, status: "待处理" })).reason).toStartWith("already_arrived");
});
