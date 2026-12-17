// 风险分 30–49 发货前确认链接 (2026-10-22): an order scoring in the band whose
// payment the system confirmed is held and the customer gets one email with a
// single-use link; 确认 releases it like an admin release. Scores at or above
// risk_score_threshold keep the admin review; scores below the band deliver.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.exec("DELETE FROM voucher_pools");
  const t = Date.now();
  for (let i = 0; i < 8; i++) s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, ?, ?, 'available', ?)").run(`plain:CONF-${i}`, `CONF-${i}`, t);
}, 120_000);
afterAll(async () => { await s?.stop(); });

const place = async (score: number) => {
  const id = (await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` })).order.id as string;
  s.db.query("UPDATE orders SET risk_score = ? WHERE id = ?").run(score, id);
  return id;
};
const pay = (orderId: string, source = "patrol") => s.call("confirmPaid", { orderId, source, apiKey: OWNER_KEY });
const row = (id: string) => s.db.query("SELECT status, fulfillment_status fs, hold_status hs FROM orders WHERE id = ?").get(id) as any;
const confirmMails = (ref: string) => s.db.query("SELECT body FROM email_logs WHERE order_ref = ? AND template_key = 'order_confirm_delivery' ORDER BY id").all(ref) as { body: string }[];
const tokenIn = (body: string) => body.match(/#\/confirm\/([A-Za-z0-9_-]{20,})/)?.[1] ?? "";

test("a score in the band, paid automatically: held, and one email with a link", async () => {
  const id = await place(35);
  expect((await pay(id)).ok).toBe(true);
  expect(row(id)).toEqual({ status: "已支付", fs: "等顾客确认", hs: "confirm_pending" });
  const mails = confirmMails(id);
  expect(mails).toHaveLength(1);
  const token = tokenIn(mails[0]!.body);
  expect(token.length).toBeGreaterThanOrEqual(40);
  // only the hash is stored
  expect((s.db.query("SELECT COUNT(*) n FROM order_delivery_confirms WHERE token_hash = ?").get(token) as any).n).toBe(0);
  expect((s.db.query("SELECT COUNT(*) n FROM order_delivery_confirms WHERE ref = ? AND used_at IS NULL").get(id) as any).n).toBe(1);
});

test("a wrong token does nothing; the right one delivers, once", async () => {
  const id = await place(40);
  await pay(id);
  const token = tokenIn(confirmMails(id)[0]!.body);
  const wrong = await s.call("customerConfirmDelivery", { token: token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA") });
  expect(wrong).toEqual({ ok: false, reason: "invalid", delivered: false });
  expect(row(id).hs).toBe("confirm_pending");
  const r = await s.call("customerConfirmDelivery", { token });
  expect(r.ok).toBe(true);
  expect(row(id).status).toBe("已交付");
  expect((await s.call("customerConfirmDelivery", { token })).reason).toBe("used");
});

test("an expired link shows expired and releases nothing", async () => {
  const id = await place(45);
  await pay(id);
  const token = tokenIn(confirmMails(id)[0]!.body);
  s.db.query("UPDATE order_delivery_confirms SET expires_at = ? WHERE ref = ?").run(Date.now() - 1000, id);
  expect((await s.call("customerConfirmDelivery", { token })).reason).toBe("expired");
  expect(row(id).hs).toBe("confirm_pending");
});

test("the admin can still release a waiting order from the risk list", async () => {
  const id = await place(30);
  await pay(id);
  const rel = await s.call("adminReleaseRiskHold", { apiKey: OWNER_KEY, orderId: id, secondConfirm: true });
  expect(rel.ok).toBe(true);
  expect(row(id).status).toBe("已交付");
  // the customer's link no longer releases anything
  expect((await s.call("customerConfirmDelivery", { token: tokenIn(confirmMails(id)[0]!.body) })).reason).toBe("not_waiting");
});

test("the email tick reminds once after 12 hours with a fresh link", async () => {
  const id = await place(49);
  await pay(id);
  s.db.query("UPDATE order_delivery_confirms SET created_at = ? WHERE ref = ?").run(Date.now() - 13 * 3600_000, id);
  await s.call("emailTick", { apiKey: OWNER_KEY });
  await s.call("emailTick", { apiKey: OWNER_KEY });
  const mails = confirmMails(id);
  expect(mails).toHaveLength(2);
  expect(tokenIn(mails[1]!.body)).not.toBe(tokenIn(mails[0]!.body));
  expect((await s.call("customerConfirmDelivery", { token: tokenIn(mails[1]!.body) })).ok).toBe(true);
  expect(row(id).status).toBe("已交付");
  expect((await s.call("customerConfirmDelivery", { token: tokenIn(mails[0]!.body) })).reason).toBe("used");
});

test("outside the band nothing changes: below delivers, at the threshold the admin reviews, by hand delivers", async () => {
  const low = await place(29);
  await pay(low);
  expect(row(low).status).toBe("已交付");
  const high = await place(50);
  await pay(high);
  expect(row(high)).toEqual({ status: "已支付", fs: "风控审核", hs: "risk_pending" });
  expect(confirmMails(high)).toHaveLength(0);
  const byHand = await place(35);
  await pay(byHand, "admin");
  expect(row(byHand).status).toBe("已交付");
  expect(confirmMails(low).length + confirmMails(byHand).length).toBe(0);
});

test("the band settings are validated", async () => {
  const set = (key: string, value: string) => s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key, value });
  expect((await set("risk_confirm_max", "60")).reason).toStartWith("setting_invalid");
  expect((await set("risk_confirm_min", "abc")).reason).toStartWith("setting_invalid");
  expect((await set("risk_confirm_min", "45.5")).reason).toStartWith("setting_invalid");
  expect((await set("risk_confirm_min", "48")).ok).toBe(true);
  expect((await set("risk_confirm_max", "40")).reason).toStartWith("setting_invalid");
  expect((await set("risk_confirm_min", "30")).ok).toBe(true);
});
