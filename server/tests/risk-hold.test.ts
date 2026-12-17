// Risk control, phase 1 (2026-10-21): a high-risk order is held after payment
// on every channel (not only USDT) until an admin releases or refunds it;
// a score at or above risk_refuse_score is refused before payment once
// risk_refuse_enabled is on (log-only before that).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.exec("DELETE FROM voucher_pools");
  const t = Date.now();
  for (const c of ["RISK-A", "RISK-B", "RISK-C"]) s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, ?, ?, 'available', ?)").run(`plain:${c}`, c, t);
}, 60_000);
afterAll(async () => { await s?.stop(); });

const place = async (email = uniqueEmail()) => s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` });
const row = (id: string) => s.db.query("SELECT status, fulfillment_status fs, hold_status hs, delivery_credential cred FROM orders WHERE id = ?").get(id) as any;
const openHold = (id: string) => (s.db.query("SELECT COUNT(*) n FROM anomalies WHERE kind = 'risk_hold' AND order_id = ? AND resolved_at IS NULL").get(id) as any).n as number;

test("an automatic confirmation of a high-risk order takes the money but delivers nothing", async () => {
  const o = (await place()).order.id;
  s.db.query("UPDATE orders SET risk_score = 90 WHERE id = ?").run(o);
  const r = await s.call("confirmPaid", { orderId: o, source: "patrol", apiKey: OWNER_KEY });
  expect(r.ok).toBe(true);
  expect(row(o)).toEqual({ status: "已支付", fs: "风控审核", hs: "risk_pending", cred: null });
  expect(openHold(o)).toBe(1);
  // released by an admin: now it goes out
  const rel = await s.call("adminReleaseRiskHold", { apiKey: OWNER_KEY, orderId: o, secondConfirm: true });
  expect(rel.ok).toBe(true);
  expect(row(o).status).toBe("已交付");
  expect(row(o).cred).toStartWith("RISK-");
  expect(openHold(o)).toBe(0);
  expect((await s.call("adminReleaseRiskHold", { apiKey: OWNER_KEY, orderId: o, secondConfirm: true })).ok).toBe(false);
});

test("a held order can be refunded instead; a person confirming by hand is not held", async () => {
  const held = (await place()).order.id;
  s.db.query("UPDATE orders SET risk_score = 90 WHERE id = ?").run(held);
  await s.call("confirmPaid", { orderId: held, source: "patrol", apiKey: OWNER_KEY });
  expect((await s.call("refundOrder", { orderId: held, apiKey: OWNER_KEY, reason: "t", secondConfirm: true })).ok).toBe(true);
  expect(openHold(held)).toBe(0);
  const byHand = (await place()).order.id;
  s.db.query("UPDATE orders SET risk_score = 90 WHERE id = ?").run(byHand);
  await s.call("confirmPaid", { orderId: byHand, source: "admin", apiKey: OWNER_KEY });
  expect(row(byHand).status).toBe("已交付");
});

test("a score at the refuse line is only logged until refusing is switched on", async () => {
  s.db.exec("INSERT INTO settings (key, value) VALUES ('risk_refuse_score', '10') ON CONFLICT(key) DO UPDATE SET value = '10'");
  // a mail domain not seen today scores 15
  const logged = await place(`a${Date.now()}@fresh-domain-${Date.now()}.example`);
  expect(logged.ok).toBe(true);
  expect((s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'order.risk_would_refuse'").get() as any).n).toBeGreaterThan(0);
  s.db.exec("INSERT INTO settings (key, value) VALUES ('risk_refuse_enabled', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
  const refused = await place(`b${Date.now()}@other-domain-${Date.now()}.example`);
  expect(refused.ok).toBe(false);
  expect(refused.reason).toStartWith("risk_refused");
  s.db.exec("DELETE FROM settings WHERE key IN ('risk_refuse_score', 'risk_refuse_enabled')");
});
