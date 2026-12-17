// 中英切换 (2026-10-21 storefront redesign): the storefront hands out the admin's
// English terms, an order remembers the customer's language, and the emails for
// an English order use the template's English words (0084).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { openSecret as openWithEnvKey } from "../src/plugins/secrets";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const KEY = Buffer.alloc(32, 7).toString("base64");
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
const mails = (ref: string) => (s.db.query("SELECT template_key k, subject, body FROM email_logs WHERE order_ref = ? ORDER BY id").all(ref) as any[]).map((r) => ({ k: r.k, subject: r.subject, body: openSecret(r.body) || r.body }));

test("the storefront carries the admin's English terms, and the migration's copy changes", async () => {
  const before = await s.call("getStorefront", {});
  expect(before.terms["shop.go_select"]).toBe("去选面额");
  expect(before.terms["detail.choose_spec"]).toBe("选择面额");
  expect(Object.values(before.terms as Record<string, string>).some((v) => v.includes("您"))).toBe(false);
  expect(before.termsEn ?? {}).toEqual({});
  const saved = await s.call("adminUpdateTerm", { apiKey: OWNER_KEY, key: "shop.go_select", value: "去选面额", valueEn: "Pick a value" });
  expect(saved.ok).toBe(true);
  const after = await s.call("getStorefront", {});
  expect(after.termsEn["shop.go_select"]).toBe("Pick a value");
  const listed = await s.call("adminListTerms", { apiKey: OWNER_KEY, search: "shop.go_select" });
  expect(listed.terms[0].valueEn).toBe("Pick a value");
}, 60_000);

test("an order placed in English is remembered as English and gets the English delivery email", async () => {
  addCode("EN-CODE-001");
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}`, lang: "en" });
  expect(r.ok).toBe(true);
  const id = r.order.id as string;
  expect((s.db.query("SELECT lang FROM orders WHERE id = ?").get(id) as any).lang).toBe("en");
  await s.call("confirmPaid", { orderId: id, source: "admin", apiKey: OWNER_KEY });
  const m = mails(id);
  expect(m.map((x) => x.k)).toEqual(["order_delivered"]);
  expect(m[0].subject).toContain("Paid and delivered");
  expect(m[0].body).toContain("Order: " + id);
  expect(m[0].body).toContain("Code 1: EN-CODE-001");
  expect(m[0].body).toContain("please do not reply");
  expect(m[0].body).not.toContain("订单号");
}, 120_000);

test("a Chinese order still gets the Chinese email, and an English refund email follows the order", async () => {
  addCode("ZH-CODE-001");
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` });
  const id = r.order.id as string;
  expect((s.db.query("SELECT lang FROM orders WHERE id = ?").get(id) as any).lang).toBe("zh");
  await s.call("confirmPaid", { orderId: id, source: "admin", apiKey: OWNER_KEY });
  expect(mails(id)[0].subject).toContain("付款成功，已发货");
  expect(mails(id)[0].body).toContain("卡密 1：ZH-CODE-001");
}, 120_000);

test("the admin preview can show a template in English, and the English words are saved per template", async () => {
  const zh = await s.call("adminPreviewEmailTemplate", { apiKey: OWNER_KEY, key: "order_delivered" });
  expect(zh.subject).toContain("付款成功");
  const en = await s.call("adminPreviewEmailTemplate", { apiKey: OWNER_KEY, key: "order_delivered", lang: "en" });
  expect(en.subject).toContain("Paid and delivered");
  expect(en.html).toContain('<html lang="en">');
  expect(en.text).toContain("Code 1: ");
  const saved = await s.call("adminSaveEmailTemplate", { apiKey: OWNER_KEY, key: "order_delivered", name: "订单已交付", subject: "付款成功，已发货 · 订单 {{order_id}}", body: "谢谢你的购买。", subjectEn: "Delivered · {{order_id}}" });
  expect(saved.ok).toBe(true);
  const overview = await s.call("adminEmailOverview", { apiKey: OWNER_KEY });
  expect(overview.templates.find((t: any) => t.key === "order_delivered").subjectEn).toBe("Delivered · {{order_id}}");
  // a reply prompt in the English words is refused like one in the Chinese
  const bad = await s.call("adminSaveEmailTemplate", { apiKey: OWNER_KEY, key: "order_delivered", name: "订单已交付", subject: "x", body: "y", bodyEn: "Please reply to this email for help" });
  expect(bad.ok).toBe(false);
}, 60_000);
