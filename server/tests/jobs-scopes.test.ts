// Job actions (2026-10-21): the ones that change data need more than a
// read-only key, and the unpaid-order cleanup only cancels orders still unpaid.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
let reader = "";
beforeAll(async () => {
  s = await startServer();
  s.db.exec("UPDATE specs SET inventory_mode = 'manual', inventory_qty = 50 WHERE id = 1");
  reader = (await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "reader", scopes: ["orders:read", "dashboard:read"] })).plainKey;
}, 60_000);
afterAll(async () => { await s?.stop(); });

test("a read-only key cannot cancel orders, confirm settlements or run the watchdog", async () => {
  for (const action of ["cleanupExpiredPendingOrders", "autoConfirmSettlements", "adminRunWatchdog"]) {
    const r = await s.call(action, { apiKey: reader });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("forbidden");
  }
  for (const action of ["cleanupExpiredPendingOrders", "autoConfirmSettlements", "adminRunWatchdog"]) {
    expect((await s.call(action, { apiKey: OWNER_KEY })).ok).toBe(true);
  }
});

test("the cleanup cancels an expired unpaid order and never a paid one", async () => {
  const o = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` });
  const p = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` });
  const old = Date.now() - 3 * 3600 * 1000;
  s.db.query("UPDATE orders SET status = '待支付', created_at = ? WHERE id IN (?, ?)").run(old, o.order.id, p.order.id);
  // (the paid-between-list-and-cancel race itself can't be timed from here; the cancel is now conditional)
  s.db.query("UPDATE orders SET status = '已支付', payment_status = '已确认' WHERE id = ?").run(p.order.id);
  const r = await s.call("cleanupExpiredPendingOrders", { apiKey: OWNER_KEY });
  expect(r.ok).toBe(true);
  const row = (id: string) => s.db.query("SELECT status, voided, payment_status ps FROM orders WHERE id = ?").get(id) as any;
  expect(row(o.order.id)).toEqual({ status: "待支付", voided: 1, ps: "已取消" });
  expect(row(p.order.id)).toEqual({ status: "已支付", voided: 0, ps: "已确认" });
});
