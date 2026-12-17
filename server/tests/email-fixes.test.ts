// Email fixes ahead of the email rework (2026-10-21): a card's number, expiry
// the CVV once); GPT emails have their scenarios on a fresh install; a full
// refund sends one email; repeated owner alerts of one kind are merged.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";
import { openSecret as openWithEnvKey } from "../src/plugins/secrets";

const KEY = Buffer.alloc(32, 9).toString("base64");
// set only while opening: other test files' servers inherit this process's env
const openSecret = (v: string) => {
  process.env.SA_ENCRYPTION_KEY = KEY;
  try { return openWithEnvKey(v); } finally { delete process.env.SA_ENCRYPTION_KEY; }
};
const ID_NUMBER = "ID-20261021-77";

let s: TestServer;
let plat = "";
beforeAll(async () => {
  s = await startServer({ SA_ENCRYPTION_KEY: KEY });
  plat = (s.db.query("SELECT value FROM settings WHERE key = 'current_card_platform'").get() as any)?.value ?? "platform-a";
  const t = Date.now();
  const hash = await Bun.password.hash(ID_NUMBER);
  s.db.query("INSERT INTO card_applications (id, holder_name, email, lookup_secret_hash, first_topup_usd, status, payment_status, fulfillment_status, platform_key, created_at, updated_at) VALUES ('CV-1', 'ZHANG SAN', 'card@example.com', ?, '10', '已支付', '已确认', '待人工', ?, ?, ?)").run(hash, plat, t, t);
  s.db.exec("UPDATE specs SET inventory_mode = 'manual', inventory_qty = 50 WHERE id = 1");
}, 60_000);
afterAll(async () => { await s?.stop(); });

const view = (idNumber: string, holderName = "ZHANG SAN", last4 = "9999") => s.call("viewCard", { holderName, idNumber, last4 });

test("a fresh install has the corrected card template and the GPT email scenarios", () => {
  const tpl = s.db.query("SELECT subject, body, button_label b FROM email_templates WHERE key = 'card_delivered'").get() as any;
  expect(`${tpl.subject}${tpl.body}`).not.toContain("card_number");
  // the email's button opens 查看我的卡 (0082 layout)
  expect(tpl.b).toBe("查看完整卡信息");
  const scen = (s.db.query("SELECT event_key FROM email_scenarios WHERE event_key LIKE 'gpt_%'").all() as any[]).map((r) => r.event_key);
  for (const k of ["gpt_subscription_succeeded", "gpt_subscription_failed", "gpt_captcha_required"]) expect(scen).toContain(k);
});

test("the card email has the last 4 digits only, even when the template asks for the number and CVV", async () => {
  // what the live template looked like
  s.db.exec("UPDATE email_templates SET body = '卡号 {{card_number}} 有效期 {{expiry}} CVV {{cvv}} 尾号 {{card_last4}} 查看 {{card_link}}' WHERE key = 'card_delivered'");
  const r = await s.call("adminManualIssueCard", { apiKey: OWNER_KEY, applicationId: "CV-1", cardNumber: "4111 2222 3333 9999", expiry: "12/29", cvv: "987", secondConfirm: true });
  expect(r).toMatchObject({ ok: true, emailSent: true });
  const log = s.db.query("SELECT subject, body FROM email_logs WHERE order_ref = 'CV-1'").get() as any;
  const body = openSecret(log.body);
  expect(body).toContain("尾号 9999");
  expect(body).toContain("#/card/view");
  for (const secret of ["4111", "2222 3333", "12/29", "987"]) expect(`${log.subject}${body}`).not.toContain(secret);
  // the CVV is kept sealed for 查看我的卡
  const card = s.db.query("SELECT cvv_enc, cvv_expires_at FROM card_registry WHERE last4 = '9999'").get() as any;
  expect(card.cvv_enc).toStartWith("enc:v1:");
  expect(card.cvv_expires_at).toBeGreaterThan(Date.now() + 6 * 86400_000);
}, 120_000);

test("查看我的卡 shows the full card, and the CVV only the first time", async () => {
  expect((await view("wrong-id")).reason).toStartWith("not_found");
  const first = await view(ID_NUMBER);
  expect(first).toMatchObject({ ok: true, card: { cardNumber: "4111222233339999", expiry: "12/29", cvv: "987", cvvState: "shown" } });
  expect((s.db.query("SELECT cvv_enc FROM card_registry WHERE last4 = '9999'").get() as any).cvv_enc).toBe("");
  const again = await view(ID_NUMBER);
  expect(again).toMatchObject({ ok: true, card: { cardNumber: "4111222233339999", cvv: "", cvvState: "already_shown" } });
}, 120_000);

test("ten wrong tries lock a name for an hour", async () => {
  s.db.query("INSERT INTO card_registry (card_number, last4, holder_name, lookup_secret_hash, platform_key, created_at) VALUES ('5555000011112222', '2222', 'LI SI', ?, ?, ?)").run(await Bun.password.hash("right-id"), plat, Date.now());
  for (let i = 0; i < 10; i++) expect((await view(`bad-${i}`, "LI SI", "0000")).reason).toStartWith("not_found");
  expect((await view("right-id", "LI SI", "2222")).reason).toStartWith("too_many_attempts");
}, 120_000);

test("a full refund sends one email", async () => {
  const placed = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` });
  const id = placed.order.id;
  await s.call("confirmPaid", { orderId: id, source: "admin", apiKey: OWNER_KEY });
  const payable = (s.db.query("SELECT payable_yuan p FROM orders WHERE id = ?").get(id) as any).p;
  const before = (s.db.query("SELECT COUNT(*) n FROM email_logs WHERE order_ref = ?").get(id) as any).n;
  const c = await s.call("adminCreateRefund", { apiKey: OWNER_KEY, orderId: id, amountYuan: payable, reason: "全额" });
  expect((await s.call("adminUpdateRefundStatus", { apiKey: OWNER_KEY, refundId: c.refundId, status: "已到账", reason: "到账", secondConfirm: true })).orderStatus).toBe("已退款");
  const after = s.db.query("SELECT template_key t FROM email_logs WHERE order_ref = ? ORDER BY id").all(id) as any[];
  expect(after.length - before).toBe(1);
  expect(after.at(-1).t).toBe("refund_arrived");
}, 120_000);

test("repeated alerts of one kind are merged into one", async () => {
  const email = "bad-actor@example.com";
  s.db.query("INSERT INTO blacklist (type, value, created_at) VALUES ('email', ?, ?)").run(email, Date.now());
  for (let i = 0; i < 5; i++) {
    const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` });
    expect(r.reason).toStartWith("blacklisted");
  }
  let row: any = null;
  for (let i = 0; i < 50; i++) {
    row = s.db.query("SELECT last_sent_at, suppressed FROM alert_throttle WHERE kind = 'blacklist_email'").get();
    if (row?.suppressed === 4) break;
    await Bun.sleep(100);
  }
  expect(row.last_sent_at).toBeGreaterThan(0);
  expect(row.suppressed).toBe(4);
}, 120_000);
