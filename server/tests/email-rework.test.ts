// The email rework: the
// black-gold layout with a plain-text twin, codes written out only under ¥500
// and a risk score under 30, no "paid" email for an order delivered at once,
// 正在办理 / 审核中 two minutes later, one address's daily cap, the monthly quota,
// the merged-alerts summary, the admin preview and the old-address notice.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { renderMailHtml, renderMailText } from "../src/email_layout";
import { openSecret as openWithEnvKey } from "../src/plugins/secrets";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const KEY = Buffer.alloc(32, 5).toString("base64");
// set only while opening: other test files' servers inherit this process's env
const openSecret = (v: string) => {
  process.env.SA_ENCRYPTION_KEY = KEY;
  try { return openWithEnvKey(v); } finally { delete process.env.SA_ENCRYPTION_KEY; }
};

let s: TestServer;
beforeAll(async () => {
  s = await startServer({ SA_ENCRYPTION_KEY: KEY });
  s.db.exec("UPDATE specs SET inventory_mode = 'pool', price_yuan = 30 WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.exec("DELETE FROM voucher_pools");
}, 60_000);
afterAll(async () => { await s?.stop(); });

const addCode = (c: string) => s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, ?, ?, 'available', ?)").run(`plain:${c}`, c, Date.now());
const place = async (email = uniqueEmail()) => (await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` })).order.id as string;
/** An order placed while in stock whose code is gone by payment time: paid, waiting for stock. */
const placeWaiting = async (email = uniqueEmail()) => {
  addCode(`TMP-${Math.random()}`);
  const id = await place(email);
  s.db.exec("DELETE FROM voucher_codes WHERE status = 'available'");
  return id;
};
const pay = (orderId: string, source = "admin") => s.call("confirmPaid", { orderId, source, apiKey: OWNER_KEY });
const mails = (ref: string) => (s.db.query("SELECT template_key k, status, body, error FROM email_logs WHERE order_ref = ? ORDER BY id").all(ref) as any[]).map((r) => ({ k: r.k, status: r.status, error: r.error, body: openSecret(r.body) || r.body }));
const tick = () => s.call("emailTick", { apiKey: OWNER_KEY });

test("Q站 介绍: the layout adds the line (with its link) only when given; aiqq.io's own emails have none", () => {
  const content = { subject: "s", preheader: "p", title: "t" } as Parameters<typeof renderMailHtml>[0];
  const withPromo = { brand: "小店", footer: "f", promo: { text: "本店由 Q站 提供开店服务", url: "https://q.example" } };
  expect(renderMailHtml(content, withPromo)).toContain('<a href="https://q.example"');
  expect(renderMailText(content, withPromo)).toContain("本店由 Q站 提供开店服务：https://q.example");
  expect(renderMailText(content, { brand: "AI基地", footer: "f" })).not.toContain("Q站");
});

test("the layout escapes every value and has a plain-text twin", () => {
  const content = { subject: "S", preheader: "P", chip: "已发货", title: "<script>x</script>", intro: "a & b", rows: [["订单号", "A<1>"] as [string, string]], codes: [{ name: "卡", codes: ["<b>CODE</b>"] }], button: { label: "看", url: "javascript:alert(1)" } };
  const html = renderMailHtml(content, { brand: "AI基地", footer: "f" });
  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("&lt;b&gt;CODE&lt;/b&gt;");
  expect(html).toContain('href="#"'); // only http(s) links
  expect(html).toContain("#e3c766"); // black-gold
  const text = renderMailText(content, { brand: "AI基地", footer: "f" });
  expect(text).toContain("卡密 1：<b>CODE</b>");
  expect(text).toContain("订单号：A<1>");
});

test("a small order delivered at once gets one email with its code, and no 'paid' email", async () => {
  addCode("SMALL-CODE-1");
  const id = await place();
  await pay(id);
  const m = mails(id);
  expect(m.map((x) => x.k)).toEqual(["order_delivered"]);
  expect(m[0].body).toContain("SMALL-CODE-1");
  expect(m[0].body).toContain(`#/order/${id}`);
  expect((s.db.query("SELECT delivery_mailed_at d FROM orders WHERE id = ?").get(id) as any).d).toBeGreaterThan(0);
  await tick();
  expect(mails(id).length).toBe(1);
}, 120_000);

test("¥500 and up: the email shows only the first characters and a 查看卡密 button", async () => {
  s.db.exec("UPDATE specs SET price_yuan = 600 WHERE id = 1");
  addCode("BIGCODE-XYZ-123");
  const id = await place();
  s.db.exec("UPDATE specs SET price_yuan = 30 WHERE id = 1");
  await pay(id);
  const body = mails(id)[0].body;
  expect(body).toContain("BIGC••••");
  expect(body).toContain("查看卡密");
  expect(body).not.toContain("BIGCODE-XYZ-123");
}, 120_000);

test("a risk score of 30+ also keeps the code out of the email", async () => {
  addCode("RISKY-CODE-9");
  const id = await place();
  s.db.query("UPDATE orders SET risk_score = 35 WHERE id = ?").run(id);
  await pay(id);
  const body = mails(id)[0].body;
  expect(body).not.toContain("RISKY-CODE-9");
  expect(body).toContain("RISK••••");
}, 120_000);

test("paid but not delivered 2 minutes later: one 正在办理 email; a held order gets 审核中", async () => {
  const waiting = await placeWaiting();
  await pay(waiting);
  s.db.query("UPDATE orders SET paid_at = ? WHERE id = ?").run(Date.now() - 3 * 60_000, waiting);
  const held = await placeWaiting();
  s.db.query("UPDATE orders SET risk_score = 90 WHERE id = ?").run(held);
  await pay(held, "patrol");
  expect((s.db.query("SELECT hold_status h FROM orders WHERE id = ?").get(held) as any).h).toBe("risk_pending");
  s.db.query("UPDATE orders SET paid_at = ? WHERE id = ?").run(Date.now() - 3 * 60_000, held);
  await tick();
  await tick();
  expect(mails(waiting).map((x) => x.k)).toEqual(["order_paid"]);
  expect(mails(held).map((x) => x.k)).toEqual(["order_in_review"]);
  expect(mails(held)[0].body).not.toContain("风险");
}, 120_000);

test("one address gets at most N progress emails a day; delivery emails always go", async () => {
  s.db.exec("INSERT INTO settings (key, value) VALUES ('email_recipient_daily_max', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
  const email = uniqueEmail();
  const a = await placeWaiting(email), b = await placeWaiting(email);
  for (const id of [a, b]) { await pay(id); s.db.query("UPDATE orders SET paid_at = ? WHERE id = ?").run(Date.now() - 3 * 60_000, id); }
  await tick();
  const statuses = [...mails(a), ...mails(b)].filter((x) => x.k === "order_paid").map((x) => x.status).sort();
  expect(statuses).toEqual(["已发", "跳过"]);
  addCode("CAP-CODE-1");
  const c = await place(email);
  await pay(c);
  expect(mails(c)[0]).toMatchObject({ k: "order_delivered", status: "已发" });
  s.db.exec("UPDATE settings SET value = '20' WHERE key = 'email_recipient_daily_max'");
}, 120_000);

test("near the month's quota progress emails pause; delivery emails still go", async () => {
  s.db.exec("INSERT INTO settings (key, value) VALUES ('email_monthly_quota', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
  const waiting = await placeWaiting();
  await pay(waiting);
  s.db.query("UPDATE orders SET paid_at = ? WHERE id = ?").run(Date.now() - 3 * 60_000, waiting);
  await tick();
  expect(mails(waiting)[0]).toMatchObject({ k: "order_paid", status: "跳过" });
  expect(mails(waiting)[0].error).toStartWith("quota");
  addCode("QUOTA-CODE-1");
  const d = await place();
  await pay(d);
  expect(mails(d)[0]).toMatchObject({ k: "order_delivered", status: "已发" });
  // the owner was told once that the month's quota is used up
  expect((s.db.query("SELECT COUNT(*) n FROM alert_throttle WHERE kind LIKE 'email_quota_95_%'").get() as any).n).toBe(1);
  s.db.exec("UPDATE settings SET value = '50000' WHERE key = 'email_monthly_quota'");
}, 120_000);

test("alerts held back by the merge window go out later as one summary", async () => {
  const email = "spammer@example.com";
  s.db.query("INSERT INTO blacklist (type, value, created_at) VALUES ('email', ?, ?)").run(email, Date.now());
  for (let i = 0; i < 3; i++) expect((await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, lookupPassword: "lookup-1234" })).reason).toStartWith("blacklisted");
  for (let i = 0; i < 50 && (s.db.query("SELECT suppressed n FROM alert_throttle WHERE kind = 'blacklist_email'").get() as any)?.n !== 2; i++) await Bun.sleep(100);
  s.db.query("UPDATE alert_throttle SET last_sent_at = ? WHERE kind = 'blacklist_email'").run(Date.now() - 61 * 60_000);
  const r = await tick();
  expect(r.digests).toBe(1);
  const digest = mails("digest");
  expect(digest.length).toBe(1);
  expect(digest[0].body).toContain("黑名单邮箱尝试下单：2 条");
  expect((s.db.query("SELECT suppressed n FROM alert_throttle WHERE kind = 'blacklist_email'").get() as any).n).toBe(0);
}, 120_000);

test("the admin previews a template's words in the layout, and saves them", async () => {
  const p = await s.call("adminPreviewEmailTemplate", { apiKey: OWNER_KEY, key: "order_delivered", draft: { title: "标题 <测试>" } });
  expect(p.ok).toBe(true);
  expect(p.html).toContain("标题 &lt;测试&gt;");
  expect(p.html).toContain("GPTP-7Q2M-XK9D-4LRT"); // sample codes
  expect(p.text).toContain("在网站查看订单");
  const saved = await s.call("adminSaveEmailTemplate", { apiKey: OWNER_KEY, key: "order_delivered", name: "交付", subject: "付款成功 · {{order_id}}", body: "谢谢", preheader: "pre", chip: "已发货", title: "已发货啦", buttonLabel: "看订单", notice: "注意" });
  expect(saved.ok).toBe(true);
  const ov = await s.call("adminEmailOverview", { apiKey: OWNER_KEY });
  expect(ov.templates.find((t: any) => t.key === "order_delivered")).toMatchObject({ title: "已发货啦", buttonLabel: "看订单", notice: "注意" });
  expect(ov.usage.monthQuota).toBe(50000);
  const refused = await s.call("adminSaveEmailTemplate", { apiKey: OWNER_KEY, key: "order_delivered", name: "交付", subject: "x", body: "y", notice: "有问题请回复本邮件" });
  expect(refused.reason).toStartWith("template_reply_prompt_forbidden");
}, 120_000);

test("changing an order's email tells the old address", async () => {
  const old = uniqueEmail();
  addCode("MOVE-CODE-1");
  const id = await place(old);
  const r = await s.call("adminUpdateOrderEmail", { apiKey: OWNER_KEY, orderId: id, newEmail: "new-owner@example.com", reason: "顾客要求", secondConfirm: true });
  expect(r.ok).toBe(true);
  const notice = (s.db.query("SELECT recipient, template_key k FROM email_logs WHERE order_ref = ? AND template_key = 'order_email_changed'").get(id) as any);
  expect(notice).toMatchObject({ recipient: old, k: "order_email_changed" });
}, 120_000);
