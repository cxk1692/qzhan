// 2026-10-29: two half-price Plus orders paid in full by the owner's 60-yuan coupons (payable 0,
// paid_source coupon_zero) were flagged 「金额异常 ¥0」, which tripped the patrol breaker and stopped those
// very orders. A full-coupon order is not suspicious, and a clean patrol ends the anomaly streak.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
  s.db.exec("UPDATE specs SET price_yuan = 60, inventory_mode = 'unlimited', max_per_order = 10 WHERE id = 1");
}, 60_000);
afterAll(async () => { await s?.stop(); });

// the patrol breaker and its counters are runtime state in job_state since the foundation merge (were settings rows)
const setting = (k: string) => (s.db.query("SELECT value v FROM job_state WHERE key = ?").get(k) as { v: string } | null)?.v ?? "";

test("a 0-yuan order paid by a full coupon does not trip the breaker", async () => {
  const unit = (await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234" })).order.payableYuan as number;
  expect((await s.call("adminUpsertCoupon", { apiKey: OWNER_KEY, code: "FREEGPT1", couponType: "amount_off", discountYuan: unit, maxUses: 5 })).ok).toBe(true);
  const o = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", couponCode: "FREEGPT1", confirmZeroPay: true });
  expect(o.ok).toBe(true);
  expect(o.order.payableYuan).toBe(0);
  s.db.exec("INSERT OR REPLACE INTO job_state (key, value) VALUES ('superwatchdog_breaker_tripped', '0'), ('superwatchdog_consecutive_anomalies', '2')");
  for (let i = 0; i < 3; i++) expect((await s.call("adminRunWatchdog", { apiKey: OWNER_KEY })).ok).toBe(true);
  const flagged = s.db.query("SELECT COUNT(*) n FROM anomalies WHERE kind = 'patrol_suspicious' AND order_id = ?").get(o.order.id) as { n: number };
  expect(flagged.n).toBe(0);
  expect(setting("superwatchdog_breaker_tripped")).toBe("0");
}, 120_000);

test("an order waiting for a person is reported but does not trip the breaker", async () => {
  const o = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234" });
  expect(o.ok).toBe(true);
  await s.call("confirmPaid", { orderId: o.order.id, source: "admin", apiKey: OWNER_KEY });
  s.db.query("UPDATE orders SET status = '已支付', fulfillment_status = '待人工' WHERE id = ?").run(o.order.id);
  // retried just now, so the patrol reports it instead of retrying
  s.db.query("INSERT OR REPLACE INTO job_state (key, value) VALUES ('superwatchdog_retried', ?)").run(JSON.stringify({ [o.order.id]: Date.now() }));
  s.db.exec("INSERT OR REPLACE INTO job_state (key, value) VALUES ('superwatchdog_breaker_tripped', '0'), ('superwatchdog_consecutive_anomalies', '0')");
  for (let i = 0; i < 3; i++) expect((await s.call("adminRunWatchdog", { apiKey: OWNER_KEY })).ok).toBe(true);
  const reported = s.db.query("SELECT COUNT(*) n FROM anomalies WHERE kind = 'patrol_fulfillment_failed' AND order_id = ?").get(o.order.id) as { n: number };
  expect(reported.n).toBe(1);
  expect(setting("superwatchdog_breaker_tripped")).toBe("0");
}, 120_000);
