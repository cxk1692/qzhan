// 微信收款码 (B 端第 2d 步, 2026-10-31): the owner uploads a WeChat 经营码; the customer scans it, pays, fills in the
// 交易单号; the owner checks the money arrived and confirms. Same rules as the 支付宝收款码 (one proof per order,
// confirmed by hand), its own setting and its own payment channel (counted with Alipay / WeChat money in 24 h).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
const PASSWORD = "lookup-1234";
let s: TestServer;
beforeAll(async () => { s = await startServer(); }, 60_000);
afterAll(async () => { await s?.stop(); });

const setting = (key: string) => (s.db.query("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | null)?.value ?? "";
const quote = () => s.call("getPaymentInfo", { kind: "membership", methodKey: "wechat", specId: 1, payableYuan: 10 });

test("the owner uploads the WeChat code: its own setting, served by the shop, the Alipay code untouched", async () => {
  const alipayBefore = setting("alipay_qr_url");
  const r = await s.call("paymentUploadAlipayQr", { apiKey: OWNER_KEY, mime: "image/png", dataBase64: PNG.toString("base64"), publicBaseUrl: "", which: "wechat" });
  expect([r.ok, r.url.startsWith("/payment-assets/wechat-qr-")]).toEqual([true, true]);
  expect(existsSync(join(s.dir, r.url))).toBe(true);
  expect(setting("wechat_qr_url")).toBe(r.url);
  expect(setting("alipay_qr_url")).toBe(alipayBefore);
  expect((await quote()).wechatQrUrl).toBe(r.url);
  expect((await s.call("paymentUploadAlipayQr", { apiKey: OWNER_KEY, mime: "image/png", dataBase64: Buffer.from("<svg/>").toString("base64"), which: "wechat" })).ok).toBe(false);
}, 60_000);

test("a code set up in 收款方式库 fills what the settings leave empty", async () => {
  s.db.exec("DELETE FROM settings WHERE key IN ('wechat_qr_url', 'wechat_receiver')");
  expect((await s.call("adminSavePaymentMethod", { apiKey: OWNER_KEY, method: { name: "微信收款码", methodKey: "wechat", configJson: JSON.stringify({ receiver: "小王的店", qrUrl: "/payment-assets/wx.png" }) } })).ok).toBe(true);
  const q = await quote();
  expect([q.wechatReceiver, q.wechatQrUrl]).toEqual(["小王的店", "/payment-assets/wx.png"]);
}, 60_000);

test("the customer pays by the WeChat code, fills in the 交易单号; the owner confirms", async () => {
  // the product offers the 收款方式库 method (spec 1 takes its options from the library)
  const optionId = (s.db.query("SELECT id FROM payment_methods WHERE method_key = 'wechat'").get() as { id: number }).id;
  s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (1, ?, 9)").run(optionId);
  const email = uniqueEmail();
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: optionId, email, lookupPassword: PASSWORD });
  expect(r.ok).toBe(true);
  const proof = "4200002345202610311234567890";
  expect((await s.call("submitPaymentProof", { orderId: r.order.id, email, lookupPassword: PASSWORD, paymentProof: proof })).reason).toBe("submitted");
  const o = s.db.query("SELECT payment_method, payment_status, payment_proof FROM orders WHERE id = ?").get(r.order.id);
  expect(o).toEqual({ payment_method: "wechat", payment_status: "待核验", payment_proof: proof });
  // one proof, one order
  const email2 = uniqueEmail();
  const other = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: optionId, email: email2, lookupPassword: PASSWORD });
  expect((await s.call("submitPaymentProof", { orderId: other.order.id, email: email2, lookupPassword: PASSWORD, paymentProof: proof })).reason).toContain("不能重复使用");
  const c = await s.call("confirmPaid", { apiKey: OWNER_KEY, orderId: r.order.id, source: "admin" });
  expect([c.ok, c.reason]).toEqual([true, "paid"]);
  // its payment is WeChat money paid to the owner's own code (counted with Alipay / WeChat in 24 h)
  expect(s.db.query("SELECT p.channel, p.status FROM payments p JOIN payment_items i ON i.payment_id = p.id WHERE i.ref_kind = 'order' AND i.ref_id = ?").get(r.order.id)).toEqual({ channel: "wechat_personal", status: "paid" });
}, 60_000);
