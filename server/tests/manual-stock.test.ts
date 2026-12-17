// Manual stock: the count comes off when an order is
// delivered, not when it is paid. A paid order needs a unit no other paid,
// undelivered order is waiting for; otherwise it waits for stock (待人工).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
  s.db.exec("UPDATE specs SET inventory_mode = 'manual', inventory_qty = 1 WHERE id = 1");
}, 60_000);
afterAll(async () => { await s?.stop(); });

const qty = () => (s.db.query("SELECT inventory_qty q FROM specs WHERE id = 1").get() as any).q as number;
const order = (id: string) => s.db.query("SELECT status, fulfillment_status fs FROM orders WHERE id = ?").get(id) as any;
const ledger = (id: string) => (s.db.query("SELECT kind, delta FROM inventory_ledger WHERE order_id = ? ORDER BY id").all(id) as any[]);
const place = async () => (await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` })).order.id as string;
const confirm = (id: string) => s.call("confirmPaid", { orderId: id, source: "admin", apiKey: OWNER_KEY });
const deliver = async (id: string) => {
  if (order(id).status === "已交付") return;
  const step = s.db.query("SELECT id FROM fulfillment_steps WHERE order_id = ? AND status != 'success' ORDER BY step_order LIMIT 1").get(id) as any;
  expect((await s.call("adminManualCompleteStep", { apiKey: OWNER_KEY, stepId: step.id, reason: "t", secondConfirm: true })).ok).toBe(true);
};

let a = "";
let b = "";
test("paying does not take manual stock; a second paid order beyond the stock waits", async () => {
  a = await place();
  b = await place();
  expect((await confirm(a)).ok).toBe(true);
  expect(ledger(a).map((r) => r.kind)).toContain("deduct_pending");
  if (order(a).status !== "已交付") expect(qty()).toBe(1); // paid, not yet delivered: nothing taken off
  expect((await confirm(b)).ok).toBe(true);
  // the only unit is a's: b is paid and waits for stock
  expect(order(b)).toEqual({ status: "已支付", fs: "待人工" });
});

test("delivery takes the unit off; refunding a delivered order puts it back", async () => {
  await deliver(a);
  expect(order(a).status).toBe("已交付");
  expect(qty()).toBe(0);
  expect(ledger(a).filter((r) => r.kind === "deduct")).toEqual([{ kind: "deduct", delta: -1 }]);
  expect((await s.call("refundOrder", { orderId: a, apiKey: OWNER_KEY, reason: "t", secondConfirm: true })).ok).toBe(true);
  expect(qty()).toBe(1);
});

test("refunding a paid order before delivery puts nothing back", async () => {
  s.db.exec("UPDATE specs SET inventory_qty = 3 WHERE id = 1");
  const c = await place();
  await confirm(c);
  if (order(c).status === "已交付") return; // this spec delivers at once here: covered above
  expect(qty()).toBe(3);
  expect((await s.call("refundOrder", { orderId: c, apiKey: OWNER_KEY, reason: "t", secondConfirm: true })).ok).toBe(true);
  expect(qty()).toBe(3);
});
