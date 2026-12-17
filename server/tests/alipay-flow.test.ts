// Official Alipay end to end (2026-10-21): accounts are added in the admin
// (owner key typed again), used only after their self-check, switched in one
// click; a cart is paid once through its lead order (amount = cart total + fee),
// the callback, a repeated callback, a wrong amount, a lost callback recovered
// by query, a page opened before a switch, and the daily limit.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { buildNotifySignContent, rsa2Sign } from "../src/alipay";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const APP_A = "2021000000000001";
const APP_B = "2021000000000002";
const appKeyA = generateKeyPairSync("rsa", { modulusLength: 2048 });
const appKeyB = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ali = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privatePem = (k: typeof appKeyA) => k.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const aliPub = (ali.publicKey.export({ type: "spki", format: "pem" }) as string).replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");

// we play Alipay's gateway for trade.query
let queryAnswer = `{"code":"40004","msg":"Business Failed","sub_code":"ACQ.TRADE_NOT_EXIST","sub_msg":"交易不存在"}`;
const gateway = Bun.serve({
  port: 0,
  async fetch(req) {
    const form = new URLSearchParams(await req.text());
    if (form.get("method") !== "alipay.trade.query") return new Response("{}");
    return new Response(`{"alipay_trade_query_response":${queryAnswer},"sign":"${rsa2Sign(queryAnswer, ali.privateKey)}"}`);
  },
});
const GATEWAY = `http://127.0.0.1:${gateway.port}/gateway.do`;
const NOT_EXIST = `{"code":"40004","msg":"Business Failed","sub_code":"ACQ.TRADE_NOT_EXIST","sub_msg":"交易不存在"}`;

let s: TestServer;
let payId = 0;
let keyA = "";
let keyB = "";
const email = uniqueEmail();
const PASS = "lookup-1234";
beforeAll(async () => {
  s = await startServer();
  payId = (s.db.query("SELECT id FROM payment_methods WHERE method_key = 'alipay_wap'").get() as any).id;
  s.db.query("UPDATE payment_methods SET is_active = 1 WHERE id = ?").run(payId);
  s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (1, ?, 0)").run(payId);
  s.db.exec("UPDATE specs SET inventory_mode = 'unlimited', max_per_order = 10 WHERE id = 1");
}, 60_000);
afterAll(async () => { await s?.stop(); gateway.stop(true); });

const account = (over: Record<string, unknown>) => s.call("adminSaveAlipayAccount", { apiKey: OWNER_KEY, confirmKey: OWNER_KEY, name: "公司支付宝", appId: APP_A, alipayPublicKey: aliPub, privateKey: privatePem(appKeyA), gateway: GATEWAY, ...over });
const switchTo = (instanceKey: string, confirmKey = OWNER_KEY) => s.call("adminSwitchAlipayAccount", { apiKey: OWNER_KEY, confirmKey, instanceKey });
const selfTest = (instanceKey: string) => { queryAnswer = NOT_EXIST; return s.call("adminAlipaySelfTest", { apiKey: OWNER_KEY, instanceKey }); };
const alipayShown = async () => (await s.call("getStorefront", {})).brands.flatMap((b: any) => b.specs).find((x: any) => x.id === 1).payments.some((p: any) => p.methodKey === "alipay_wap");
const audits = (action: string) => (s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = ?").get(action) as any).n as number;
const cart = async () => {
  const r = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 2 }], paymentOptionId: payId, email, lookupPassword: PASS });
  expect(r.reason).toBe("created");
  return r as { cartId: string; leadOrderId: string; payableYuan: number };
};
const pay = async (orderId: string) => {
  const r = await s.call("alipayCreatePayment", { orderId, email, lookupPassword: PASS });
  expect(r.ok).toBe(true);
  const url = new URL(r.payUrl);
  return { url, payable: r.payableYuan as string, appId: url.searchParams.get("app_id"), notifyUrl: url.searchParams.get("notify_url")! };
};
const notify = async (instanceKey: string, appId: string, fields: Record<string, string>) => {
  const p: Record<string, string> = { app_id: appId, trade_status: "TRADE_SUCCESS", sign_type: "RSA2", ...fields };
  p.sign = rsa2Sign(buildNotifySignContent(p), ali.privateKey);
  return (await fetch(`${s.url}/pay/notify/${encodeURIComponent(instanceKey)}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(p).toString() })).text();
};
const statuses = (cartId: string) => (s.db.query("SELECT status FROM orders WHERE cart_id = ? ORDER BY id").all(cartId) as any[]).map((r) => r.status);

test("only the owner, typing the key again, adds an account; the general instance editor is closed to Alipay", async () => {
  const ai = await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "helper", scopes: ["settings:write"] });
  expect((await account({ apiKey: ai.plainKey, confirmKey: ai.plainKey })).reason).toStartWith("owner_only");
  expect((await account({ confirmKey: "" })).reason).toStartWith("reauth_failed");
  expect((await account({ confirmKey: "wrong-key-123456" })).reason).toStartWith("reauth_failed");
  expect((await s.call("adminUpsertInstance", { apiKey: OWNER_KEY, name: "后门支付宝", type: "alipay_wap", mode: "live" })).reason).toStartWith("alipay_use_panel");
  expect((await account({ appId: "123" })).reason).toContain("APPID");

  const r = await account({});
  expect(r).toMatchObject({ ok: true, reason: "created_needs_self_test" });
  keyA = r.key;
  expect(audits("alipay.account_created")).toBe(1);
  const list = await s.call("adminListAlipayAccounts", { apiKey: OWNER_KEY });
  expect(list.accounts).toHaveLength(1);
  expect(list.accounts[0]).toMatchObject({ key: keyA, appId: APP_A, privateKeySet: true, publicKeySet: true, selfTestOk: false, isCurrent: false });
  // the private key never comes back, and is stored sealed
  const body = privatePem(appKeyA).split("\n")[1]!;
  expect(JSON.stringify(list)).not.toContain(body);
  expect(JSON.stringify(await s.call("adminListInstances", { apiKey: OWNER_KEY }))).not.toContain(body);
}, 120_000);

test("an account is used only after its self-check passed", async () => {
  expect((await switchTo(keyA)).reason).toStartWith("self_test_required");
  expect(await alipayShown()).toBe(false);
  const refused = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 1 }], paymentOptionId: payId, email, lookupPassword: PASS });
  expect(refused.reason).toStartWith("alipay_not_configured");

  expect(await selfTest(keyA)).toMatchObject({ ok: true, configured: true, subCode: "ACQ.TRADE_NOT_EXIST", signedOk: true });
  expect((await switchTo(keyA, "wrong-key-123456")).reason).toStartWith("reauth_failed");
  expect(await switchTo(keyA)).toMatchObject({ ok: true, reason: "switched" });
  expect(audits("alipay.account_switched")).toBe(1);
  expect(await alipayShown()).toBe(true);
}, 120_000);

test("a cart is paid once on its lead: the amount is the cart total plus the fee; a repeated notice changes nothing", async () => {
  const c = await cart();
  const { url, payable, appId, notifyUrl } = await pay(c.leadOrderId);
  expect(appId).toBe(APP_A);
  expect(notifyUrl).toEndWith(`/pay/notify/${keyA}`);
  const biz = JSON.parse(url.searchParams.get("biz_content")!);
  expect(biz.out_trade_no).toBe(c.leadOrderId);
  expect(biz.total_amount).toBe((Math.round(c.payableYuan * 1.02 * 100) / 100).toFixed(2));
  expect(biz.subject).toContain("等 2 件");
  // 2026-11-02 (code check 3): Alipay closes the trade before we cancel the unpaid order (30 minutes): 25 at most
  expect(biz.timeout_express).toBe("25m");
  expect(await notify(keyA, APP_A, { out_trade_no: c.leadOrderId, trade_no: "T-1", total_amount: payable })).toBe("success");
  expect(statuses(c.cartId).every((st) => st === "已交付" || st === "已支付")).toBe(true);
  const tasks = (s.db.query("SELECT COUNT(*) n FROM fulfillment_tasks WHERE order_id IN (SELECT id FROM orders WHERE cart_id = ?)").get(c.cartId) as any).n;
  expect(await notify(keyA, APP_A, { out_trade_no: c.leadOrderId, trade_no: "T-1", total_amount: payable })).toBe("success");
  expect((s.db.query("SELECT COUNT(*) n FROM fulfillment_tasks WHERE order_id IN (SELECT id FROM orders WHERE cart_id = ?)").get(c.cartId) as any).n).toBe(tasks);
});

test("the shop shows the fee rate Alipay will charge (2026-10-23: it showed a fixed 2%)", async () => {
  s.db.query("INSERT INTO settings (key, value) VALUES ('alipay_wap_fee_rate', '0.03') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  try {
    const sf = await s.call("getStorefront", {});
    expect(sf.settings.fee_rate_alipay_wap).toBe("0.03");
    const c = await cart();
    const { url } = await pay(c.leadOrderId);
    expect(JSON.parse(url.searchParams.get("biz_content")!).total_amount).toBe((Math.round(c.payableYuan * 1.03 * 100) / 100).toFixed(2));
  } finally {
    s.db.query("DELETE FROM settings WHERE key = 'alipay_wap_fee_rate'").run();
  }
});

test("a notice for the wrong amount pays nothing", async () => {
  const c = await cart();
  await pay(c.leadOrderId);
  expect(await notify(keyA, APP_A, { out_trade_no: c.leadOrderId, trade_no: "T-2", total_amount: "0.01" })).toBe("fail");
  expect(statuses(c.cartId).every((st) => st === "待支付")).toBe(true);
});

test("a lost notice: the customer comes back, we ask Alipay, the cart is paid", async () => {
  const c = await cart();
  const { payable } = await pay(c.leadOrderId);
  queryAnswer = `{"code":"10000","msg":"Success","trade_status":"TRADE_SUCCESS","total_amount":"${payable}","trade_no":"T-3","out_trade_no":"${c.leadOrderId}"}`;
  const r = await s.call("customerCheckPayment", { orderId: c.leadOrderId, email, lookupPassword: PASS });
  expect(r.reason).toBe("confirmed");
  expect(statuses(c.cartId).every((st) => st !== "待支付")).toBe(true);
});

test("after a switch new payments go to the new account; a page opened on the old one still confirms", async () => {
  const old = await cart();
  const opened = await pay(old.leadOrderId);
  expect(opened.appId).toBe(APP_A);

  const b = await account({ name: "个人支付宝", appId: APP_B, privateKey: privatePem(appKeyB) });
  keyB = b.key;
  expect(keyB).not.toBe(keyA);
  await selfTest(keyB);
  expect((await switchTo(keyB)).reason).toBe("switched");

  const fresh = await cart();
  expect((await pay(fresh.leadOrderId)).appId).toBe(APP_B);
  // the old page: Alipay's notice for account A still pays its order
  expect(await notify(keyA, APP_A, { out_trade_no: old.leadOrderId, trade_no: "T-4", total_amount: opened.payable })).toBe("success");
  expect(statuses(old.cartId).every((st) => st !== "待支付")).toBe(true);
  // the current account cannot be deleted
  const del = await s.call("adminDeleteInstance", { apiKey: OWNER_KEY, key: keyB });
  expect(del.ok).toBe(false);
  expect(del.references).toContain("当前支付宝收款账号");
}, 120_000);

test("new keys on the current account take Alipay off until its self-check passes again", async () => {
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  expect((await account({ key: keyB, name: "个人支付宝", appId: APP_B, privateKey: privatePem(other) })).reason).toBe("updated_needs_self_test");
  expect(await alipayShown()).toBe(false);
  await selfTest(keyB);
  expect(await alipayShown()).toBe(true);
  // a new daily limit alone does not need a new self-check
  expect((await account({ key: keyB, name: "个人支付宝", appId: APP_B, privateKey: "", alipayPublicKey: "", dailyLimitYuan: 1 })).reason).toBe("updated");
}, 120_000);

test("an account's daily limit hides and refuses Alipay; the limit is per account", async () => {
  expect(await alipayShown()).toBe(false);
  const r = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 1 }], paymentOptionId: payId, email, lookupPassword: PASS });
  expect(r.reason).toStartWith("alipay_daily_limit");
  // back to the default limit for this account (20000), but a tiny default
  s.db.exec("INSERT INTO settings (key, value) VALUES ('alipay_daily_limit', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
  await account({ key: keyB, name: "个人支付宝", appId: APP_B, privateKey: "", alipayPublicKey: "", dailyLimitYuan: 0 });
  expect(await alipayShown()).toBe(false);
  await account({ key: keyB, name: "个人支付宝", appId: APP_B, privateKey: "", alipayPublicKey: "", dailyLimitYuan: 100000 });
  expect(await alipayShown()).toBe(true);
}, 120_000);
