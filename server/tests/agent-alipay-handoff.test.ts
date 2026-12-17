// Alipay on agent sites: an agent domain lists 支付宝 again; paying hands the
// customer to the main site's payment-only page /pay/<order id>?t=<token>. The token opens only that
// order, expires, cannot be forged; the Alipay page it opens returns to the agent domain, and the
// callback goes to the main site as before. The main site's own flow is unchanged.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { buildNotifySignContent, rsa2Sign } from "../src/alipay";
import { payHandoffKey, signPayHandoff } from "../src/pay_handoff";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const APP_ID = "2021000000000011";
const appKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ali = generateKeyPairSync("rsa", { modulusLength: 2048 });
const aliPub = (ali.publicKey.export({ type: "spki", format: "pem" }) as string).replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
const NOT_EXIST = `{"code":"40004","msg":"Business Failed","sub_code":"ACQ.TRADE_NOT_EXIST","sub_msg":"交易不存在"}`;
const gateway = Bun.serve({ port: 0, fetch: () => new Response(`{"alipay_trade_query_response":${NOT_EXIST},"sign":"${rsa2Sign(NOT_EXIST, ali.privateKey)}"}`) });

const ENC_KEY = randomBytes(32).toString("base64");
const AGENT_HOST = "shop-handoff.com";
const PASS = "lookup-5678";
let s: TestServer;
let payId = 0;
let instKey = "";

// a call as the browser on a given site (nginx passes the Host header through)
const callOn = async (host: string, action: string, args: Record<string, unknown> = {}) => {
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", host }, body: JSON.stringify({ action, args }) });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
};
const alipayListed = (sf: any) => sf.brands.flatMap((b: any) => b.specs).find((x: any) => x.id === 1).payments.some((p: any) => p.methodKey === "alipay_wap");
const orderOn = async (host: string, email: string) => {
  const r = await callOn(host, "createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: payId, email, lookupPassword: PASS });
  expect(r.reason).toBe("created");
  return r.order as { id: string; payableYuan: number };
};
const handoffOf = (payUrl: string) => {
  const u = new URL(payUrl);
  return { u, orderId: decodeURIComponent(u.pathname.replace(/^\/pay\//, "")), token: u.searchParams.get("t") ?? "" };
};

beforeAll(async () => {
  s = await startServer({ SA_ENCRYPTION_KEY: ENC_KEY });
  payId = (s.db.query("SELECT id FROM payment_methods WHERE method_key = 'alipay_wap'").get() as any).id;
  s.db.query("UPDATE payment_methods SET is_active = 1 WHERE id = ?").run(payId);
  s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (1, ?, 0)").run(payId);
  s.db.exec("UPDATE specs SET inventory_mode = 'unlimited', max_per_order = 10 WHERE id = 1");
  s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, custom_domain, link_enabled) VALUES ('合作伙伴甲', '', '733', 'approved', ?, ?, 1)").run(Date.now(), AGENT_HOST);
  const r = await s.call("adminSaveAlipayAccount", { apiKey: OWNER_KEY, confirmKey: OWNER_KEY, name: "公司支付宝", appId: APP_ID, alipayPublicKey: aliPub, privateKey: appKey.privateKey.export({ type: "pkcs8", format: "pem" }) as string, gateway: `http://127.0.0.1:${gateway.port}/gateway.do` });
  instKey = r.key;
  expect((await s.call("adminAlipaySelfTest", { apiKey: OWNER_KEY, instanceKey: instKey })).ok).toBe(true);
  expect((await s.call("adminSwitchAlipayAccount", { apiKey: OWNER_KEY, confirmKey: OWNER_KEY, instanceKey: instKey })).reason).toBe("switched");
}, 120_000);
afterAll(async () => { await s?.stop(); gateway.stop(true); });

test("a partner domain lists 支付宝 again, with the same fee rate as the main site", async () => {
  const main = await callOn("aiqq.io", "getStorefront", {});
  const agent = await callOn(AGENT_HOST, "getStorefront", {});
  expect(alipayListed(main)).toBe(true);
  expect(alipayListed(agent)).toBe(true);
  expect(agent.settings.fee_rate_alipay_wap).toBe(main.settings.fee_rate_alipay_wap);
});

test("paying on the partner domain hands off to the main site's payment page; the page shows only the order", async () => {
  const email = uniqueEmail();
  const order = await orderOn(AGENT_HOST, email);
  const r = await callOn(AGENT_HOST, "alipayCreatePayment", { orderId: order.id, email, lookupPassword: PASS, origin: `https://${AGENT_HOST}` });
  expect(r).toMatchObject({ ok: true, reason: "handoff" });
  const { u, orderId, token } = handoffOf(r.payUrl);
  expect(u.origin).toBe("https://aiqq.io");
  expect(orderId).toBe(order.id);
  expect(r.payUrl).not.toContain(encodeURIComponent(email));
  expect(r.payUrl).not.toContain(email);
  expect(r.payUrl).not.toContain(PASS);
  // nothing was opened at Alipay yet
  expect((s.db.query("SELECT gateway_payable g FROM orders WHERE id = ?").get(order.id) as any).g).toBe("");

  const info = await callOn("aiqq.io", "getPayHandoff", { orderId, token });
  const expectedTotal = (Math.round(order.payableYuan * 1.02 * 100) / 100).toFixed(2);
  expect(info).toMatchObject({ ok: true, state: "payable", payableYuan: expectedTotal, orderAmountYuan: Number(order.payableYuan).toFixed(2), backUrl: `https://${AGENT_HOST}/#/order/${order.id}` });
  expect(info.items).toHaveLength(1);
  expect(info.items[0].quantity).toBe(1);
  // only the fields the page needs: no catalog, no main-site price, no customer details
  expect(Object.keys(info).sort()).toEqual(["backUrl", "feeYuan", "items", "ok", "orderAmountYuan", "payableYuan", "reason", "state"]);
  const text = JSON.stringify(info);
  for (const leak of ["brands", "categories", "priceYuan", "basePriceYuan", "specs", email, "733", "合作伙伴甲"]) expect(text).not.toContain(leak);

  // the button: Alipay's page returns to the agent domain; the callback stays on the main site
  const p = await callOn("aiqq.io", "payHandoffAlipay", { orderId, token });
  expect(p.ok).toBe(true);
  expect(p.payableYuan).toBe(expectedTotal);
  const ap = new URL(p.payUrl);
  expect(ap.searchParams.get("return_url")).toBe(`https://${AGENT_HOST}/#/order/${order.id}`);
  expect(JSON.parse(ap.searchParams.get("biz_content")!).quit_url).toBe(`https://${AGENT_HOST}/#/order/${order.id}`);
  const notifyUrl = ap.searchParams.get("notify_url")!;
  expect(notifyUrl).toBe(`https://aiqq.io/pay/notify/${instKey}`);
  expect((s.db.query("SELECT payment_instance_key k, gateway_payable g FROM orders WHERE id = ?").get(order.id) as any)).toEqual({ k: instKey, g: expectedTotal });

  // the callback confirms the payment exactly as before; the page then says it is paid
  const n: Record<string, string> = { app_id: APP_ID, trade_status: "TRADE_SUCCESS", sign_type: "RSA2", out_trade_no: order.id, trade_no: "T-H1", total_amount: expectedTotal };
  n.sign = rsa2Sign(buildNotifySignContent(n), ali.privateKey);
  const ack = await (await fetch(`${s.url}/pay/notify/${encodeURIComponent(instKey)}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(n).toString() })).text();
  expect(ack).toBe("success");
  expect(["已支付", "已交付"]).toContain((s.db.query("SELECT status FROM orders WHERE id = ?").get(order.id) as any).status);
  expect((await callOn("aiqq.io", "getPayHandoff", { orderId, token })).state).toBe("paid");
}, 60_000);

test("a token opens only its own order; forged, altered and expired tokens are refused", async () => {
  const email = uniqueEmail();
  const a = await orderOn(AGENT_HOST, email);
  const b = await orderOn(AGENT_HOST, email);
  const { token } = handoffOf((await callOn(AGENT_HOST, "alipayCreatePayment", { orderId: a.id, email, lookupPassword: PASS })).payUrl);
  // another order with this token
  expect((await callOn("aiqq.io", "getPayHandoff", { orderId: b.id, token })).reason).toBe("handoff_invalid");
  expect((await callOn("aiqq.io", "payHandoffAlipay", { orderId: b.id, token })).reason).toBe("handoff_invalid");
  // a changed host or signature
  const [exp, , sig] = token.split(".");
  const otherHost = `${exp}.${Buffer.from("evil.example").toString("base64url")}.${sig}`;
  expect((await callOn("aiqq.io", "getPayHandoff", { orderId: a.id, token: otherHost })).reason).toBe("handoff_invalid");
  const laterExp = `${(parseInt(exp!, 36) + 3_600_000).toString(36)}.${token.split(".")[1]}.${sig}`;
  expect((await callOn("aiqq.io", "payHandoffAlipay", { orderId: a.id, token: laterExp })).reason).toBe("handoff_invalid");
  // signed with a key the server does not have
  const forged = signPayHandoff(payHandoffKey({ SA_ENCRYPTION_KEY: randomBytes(32).toString("base64") })!, a.id, AGENT_HOST, Date.now() + 600_000);
  expect((await callOn("aiqq.io", "payHandoffAlipay", { orderId: a.id, token: forged })).reason).toBe("handoff_invalid");
  for (const junk of ["", "x", "a.b.c", "zz.zz.zz"]) expect((await callOn("aiqq.io", "getPayHandoff", { orderId: a.id, token: junk })).ok).toBe(false);
  // genuine but expired (made with the server's own key)
  const expired = signPayHandoff(payHandoffKey({ SA_ENCRYPTION_KEY: ENC_KEY })!, a.id, AGENT_HOST, Date.now() - 1000);
  const e = await callOn("aiqq.io", "getPayHandoff", { orderId: a.id, token: expired });
  expect(e).toMatchObject({ ok: false, reason: "handoff_expired", items: [], payableYuan: "" });
  expect((await callOn("aiqq.io", "payHandoffAlipay", { orderId: a.id, token: expired })).reason).toBe("handoff_expired");
  // the payment page cannot be used from an agent domain
  expect((await callOn(AGENT_HOST, "payHandoffAlipay", { orderId: a.id, token })).reason).toBe("handoff_main_site_only");
  // nothing above opened an Alipay page
  expect((s.db.query("SELECT COUNT(*) n FROM orders WHERE id IN (?, ?) AND gateway_payable != ''").get(a.id, b.id) as any).n).toBe(0);
}, 60_000);

test("a partner-site cart hands off its lead order, with every item on the page", async () => {
  const email = uniqueEmail();
  const c = await callOn(AGENT_HOST, "createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 2 }], paymentOptionId: payId, email, lookupPassword: PASS });
  expect(c.reason).toBe("created");
  const follower = (s.db.query("SELECT id FROM orders WHERE cart_id = ? AND id != ?").get(c.cartId, c.leadOrderId) as any).id as string;
  // paying from a follower still hands off the lead
  const r = await callOn(AGENT_HOST, "alipayCreatePayment", { orderId: follower, email, lookupPassword: PASS });
  const { orderId, token } = handoffOf(r.payUrl);
  expect(orderId).toBe(c.leadOrderId);
  const info = await callOn("aiqq.io", "getPayHandoff", { orderId, token });
  expect(info.items.reduce((n: number, it: any) => n + it.quantity, 0)).toBe(2);
  expect(info.orderAmountYuan).toBe(Number(c.payableYuan).toFixed(2));
  const p = await callOn("aiqq.io", "payHandoffAlipay", { orderId, token });
  const ap = new URL(p.payUrl);
  expect(ap.searchParams.get("return_url")).toBe(`https://${AGENT_HOST}/#/order/${c.leadOrderId}`);
  expect(JSON.parse(ap.searchParams.get("biz_content")!).subject).toContain("等 2 件");
}, 60_000);

test("Alipay's daily limit still applies on partner domains", async () => {
  s.db.exec("INSERT INTO settings (key, value) VALUES ('alipay_daily_limit', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
  try {
    expect(alipayListed(await callOn(AGENT_HOST, "getStorefront", {}))).toBe(false);
    const r = await callOn(AGENT_HOST, "createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: payId, email: uniqueEmail(), lookupPassword: PASS });
    expect(r.reason).toStartWith("alipay_daily_limit");
  } finally {
    s.db.exec("DELETE FROM settings WHERE key = 'alipay_daily_limit'");
  }
});

test("the main site is unchanged: Alipay opens directly and returns to the main site", async () => {
  const email = uniqueEmail();
  const order = await orderOn("aiqq.io", email);
  const r = await callOn("aiqq.io", "alipayCreatePayment", { orderId: order.id, email, lookupPassword: PASS, origin: "https://aiqq.io" });
  expect(r.ok).toBe(true);
  expect(r.reason).toBe("created");
  const ap = new URL(r.payUrl);
  expect(ap.origin).toBe(`http://127.0.0.1:${gateway.port}`);
  expect(ap.searchParams.get("return_url")).toBe(`https://aiqq.io/#/order/${order.id}`);
  expect(ap.searchParams.get("notify_url")).toBe(`https://aiqq.io/pay/notify/${instKey}`);
  // the token path is not a way round email + lookup password on the main site either
  expect((await callOn("aiqq.io", "alipayCreatePayment", { orderId: order.id, email, lookupPassword: "wrong-pass" })).reason).toBe("order_not_found");
});

test("the payment page is served on /pay/<id>, also during maintenance, and keeps the token out of caches and referrers", async () => {
  const page = await fetch(`${s.url}/pay/SA-20261025-ABCDEF?t=x`);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("<html>");
  expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  expect(page.headers.get("cache-control")).toBe("no-store");
  await Bun.write(`${s.dir}/MAINTENANCE`, "1");
  try {
    await Bun.sleep(3100); // the flag is re-read every 3 seconds
    expect(await (await fetch(`${s.url}/pay/SA-20261025-ABCDEF?t=x`)).text()).toContain("<html>app</html>");
    const r = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "getPayHandoff", args: { orderId: "SA-1", token: "x" } }) });
    expect(r.status).toBe(200);
    // the shop itself is still closed
    const shop = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "createOrder", args: {} }) });
    expect(shop.status).toBe(503);
  } finally {
    const { rmSync } = await import("node:fs");
    rmSync(`${s.dir}/MAINTENANCE`, { force: true });
  }
}, 30_000);

test("the /pay page carries its own tab title, not the main site's name", async () => {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  writeFileSync(join(s.dir, "index.html"), "<!doctype html><html><head><title>AI基地</title></head><body></body></html>");
  const res = await fetch(`${s.url}/pay/SA-TITLE-1?t=x`);
  const html = await res.text();
  expect(html).toContain("<title>安全支付</title>");
  expect(html).not.toContain("AI基地");
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
});
