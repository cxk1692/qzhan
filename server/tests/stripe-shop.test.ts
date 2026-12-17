// Stripe for hosted shops. The owner's own Stripe account:
// a live restricted key on the 收款 card (write-only; test keys refused), 测试连接 reads the account and makes the webhook to this shop,
// a risk tick before it opens (Stripe prohibits reselling AI subscriptions and 代充) with the risky products named, Stripe's checkout
// page in CNY, a signed webhook that is never believed without asking Stripe about the order's own sessions, events of the same account
// that are not this shop's answered 200 and left alone, refunds and disputes as todos. The widget pay_stripe ships 未发布.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes, sign as edSign } from "node:crypto";
import { resolveWidgets, WIDGETS } from "../src/core/widgets";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { stripeSignatureHeader } from "../src/modules/stripe_api";
import { openSecret } from "../src/plugins/secrets";
import type { Ctx } from "../src/space-sdk";
import { PAYMENT_ADAPTERS } from "../src/plugins/registry";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const SHOP = "stshop";
const LIVE_KEY = "rk_live_51ShopOwnerKey0123456789";
let issued = Date.now();
function signed(plan: string, ticked: boolean, more: Record<string, unknown> = {}): string {
  const set = { pay_stripe: ["pro", "flagship"] };
  const extra = ticked ? { features: resolveWidgets(plan, [], set, {}), tiers: Object.fromEntries(WIDGETS.map((w) => [w.key, w.key === "pay_stripe" ? set.pay_stripe : w.tiers])) } : {};
  const state = { shop: SHOP, plan, expiresAt: Date.now() + 30 * 86_400_000, suspended: false, released: [], addons: [], issuedAt: ++issued, ...extra, ...more };
  const body = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`;
}

// ---- a fake Stripe: the owner's account, its webhook endpoints, its checkout sessions ----
type Sess = { id: string; object: string; url: string; status: string; payment_status: string; amount_total: number; currency: string; livemode: boolean; mode: string;
  client_reference_id: string; metadata: Record<string, string>; payment_intent: string | null; expires_at: number };
const st = {
  charges: true,
  hooks: [{ id: "we_owner_other", url: "https://owner-other-site.example/hook", status: "enabled", secret: "whsec_other", events: ["*"] }] as { id: string; url: string; status: string; secret: string; events: string[] }[],
  sessions: new Map<string, Sess>(),
  created: [] as Record<string, string>[],
  expired: [] as string[],
  n: 0,
  wide: false,
};
const formOf = (body: string) => Object.fromEntries(new URLSearchParams(body)) as Record<string, string>;
const stripe = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (req.headers.get("authorization") !== `Bearer ${LIVE_KEY}`) return Response.json({ error: { message: "Invalid API Key provided" } }, { status: 401 });
    const p = url.pathname;
    if (req.method === "GET" && p === "/v1/account") return Response.json({ id: "acct_owner", country: "HK", charges_enabled: st.charges, capabilities: { card_payments: "active" }, settings: { dashboard: { display_name: "小星数码" } } });
    if (req.method === "GET" && p === "/v1/payment_method_configurations") return Response.json({ object: "list", data: [{ id: "pmc_owner1", is_default: true, active: true, card: { available: true, display_preference: { value: "on" } }, wechat_pay: { available: true, display_preference: { value: "on" } }, alipay: { available: false, display_preference: { value: "off" } } }] });
    if (req.method === "GET" && p === "/v1/webhook_endpoints") return Response.json({ data: st.hooks.map(({ secret: _s, ...h }) => h) });
    if (req.method === "POST" && p === "/v1/webhook_endpoints") {
      const f = formOf(await req.text());
      const h = { id: `we_${++st.n}`, url: f.url!, status: "enabled", secret: `whsec_shop${st.n}abcdefghij`, events: Object.entries(f).filter(([k]) => k.startsWith("enabled_events")).map(([, v]) => v) };
      st.hooks.push(h);
      return Response.json({ id: h.id, url: h.url, status: h.status, secret: h.secret });
    }
    if (req.method === "GET" && ["/v1/payouts", "/v1/transfers", "/v1/balance", "/v1/refunds", "/v1/customers"].includes(p))
      return st.wide && p !== "/v1/customers" ? Response.json({ object: p === "/v1/balance" ? "balance" : "list", data: [] }) : Response.json({ error: { type: "invalid_request_error", message: "The provided key does not have the required permissions" } }, { status: 403 });
    let m = /^\/v1\/webhook_endpoints\/(.+)$/.exec(p);
    if (m) {
      const h = st.hooks.find((x) => x.id === m![1]);
      if (!h) return Response.json({ error: { message: "No such webhook endpoint" } }, { status: 404 });
      if (req.method === "DELETE") { st.hooks = st.hooks.filter((x) => x !== h); return Response.json({ id: h.id, deleted: true }); }
      return Response.json({ id: h.id, url: h.url, status: h.status, enabled_events: h.events });
    }
    if (req.method === "POST" && p === "/v1/checkout/sessions") {
      const f = formOf(await req.text());
      if (Object.keys(f).some((k) => k.startsWith("payment_method_types"))) return Response.json({ error: { message: "The `payment_method_types` parameter is no longer supported" } }, { status: 400 });
      if (Number(f["line_items[0][price_data][unit_amount]"]) < 400) return Response.json({ error: { code: "amount_too_small", message: "Amount must convert to at least 400 cents" } }, { status: 400 });
      st.created.push(f);
      const id = `cs_live_${++st.n}abc`;
      const s: Sess = { id, object: "checkout.session", url: `https://checkout.stripe.example/c/pay/${id}`, status: "open", payment_status: "unpaid", amount_total: Number(f["line_items[0][price_data][unit_amount]"]),
        currency: f["line_items[0][price_data][currency]"]!, livemode: true, mode: f.mode!, client_reference_id: f.client_reference_id!,
        metadata: { qz_shop: f["metadata[qz_shop]"]!, qz_order: f["metadata[qz_order]"]! }, payment_intent: null, expires_at: Number(f.expires_at) };
      st.sessions.set(id, s);
      return Response.json(s);
    }
    m = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(p);
    if (req.method === "POST" && m) { const s = st.sessions.get(m[1]!)!; s.status = "expired"; st.expired.push(s.id); return Response.json(s); }
    m = /^\/v1\/checkout\/sessions\/([^/]+)$/.exec(p);
    if (req.method === "GET" && m) { const s = st.sessions.get(m[1]!); return s ? Response.json(s) : Response.json({ error: { message: "No such checkout.session" } }, { status: 404 }); }
    return Response.json({ error: { message: "no route" } }, { status: 404 });
  },
});
const pay = (id: string) => { const s = st.sessions.get(id)!; const pi = `pi_${++st.n}st`; Object.assign(s, { status: "complete", payment_status: "paid", payment_intent: pi }); return pi; };

let s: TestServer;
let specId = 0, brandId = 0, manual = 0;
const PASSWORD = "lookup-1234";
const NOTIFY = "https://stshop.example";
beforeAll(async () => {
  s = await startServer({
    SA_HOSTED_SHOP: "1", SA_UPSTREAM_ALLOW_LOCAL: "1", SA_SHOP_ID: SHOP, SA_CONTROL_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString(),
    PAY_NOTIFY_BASE: NOTIFY, SA_TEST_SKIP_GATEWAY_CONFIRM: "0", SA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  });
  expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("pro", false) })).reason).toBe("applied");
  const plan = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
  expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: plan.aupVersion })).ok).toBe(true);
  const cat = (await s.call("adminListCategories", { apiKey: OWNER_KEY })).categories[0];
  const brand = await s.call("adminUpsertBrand", { apiKey: OWNER_KEY, name: "会员", subtitle: "", description: "", accent: "gold", isFeatured: 0, sortOrder: 0, categoryId: cat.id });
  manual = (s.db.query("SELECT id FROM fulfillment_methods WHERE name = '人工发货'").get() as { id: number }).id;
  brandId = brand.brandId;
  const r = await s.call("adminSaveSpec", { apiKey: OWNER_KEY, spec: { brandId, name: "设计素材月卡", priceYuan: 30, inventoryMode: "unlimited" }, fulfillment: [], payments: [], paymentMethodIds: [], fulfillmentMethodIds: [manual], automationFlowIds: [] });
  expect(r.ok).toBe(true);
  specId = r.specId;
}, 60_000);
afterAll(async () => { await s?.stop(); stripe.stop(true); });

type Card = { kind: string; on: boolean; allowed: boolean; locked: string; ready: boolean; missing: string; methodId: number; detail: Record<string, any> };
const card = async () => ((await s.call("adminPayCards", { apiKey: OWNER_KEY })).cards as Card[]).find((c) => c.kind === "stripe")!;
const save = (args: Record<string, unknown>) => s.call("adminPayCardSave", { apiKey: OWNER_KEY, kind: "stripe", ...args });
const sw = (on: boolean) => s.call("adminPayCardSwitch", { apiKey: OWNER_KEY, kind: "stripe", on });
const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
const buy = async (methodId: number) => {
  const email = uniqueEmail();
  const r = await s.call("createOrder", { specId, fulfillmentOptionId: manual, paymentOptionId: methodId, email, emailConfirm: email, lookupPassword: PASSWORD });
  expect(r.ok).toBe(true);
  return { id: r.order.id as string, email };
};
const hookSecret = () => st.hooks.find((h) => h.url === `${NOTIFY}/pay/notify/stripe`)!.secret;
const send = async (ev: Record<string, unknown>, secret = hookSecret()) => {
  const raw = JSON.stringify({ id: `evt_${++st.n}`, object: "event", livemode: true, ...ev });
  const r = await fetch(`${s.url}/pay/notify/stripe`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": stripeSignatureHeader(raw, secret) }, body: raw });
  return { status: r.status, body: await r.text() };
};
const completed = (sess: Sess | Record<string, unknown>) => send({ type: "checkout.session.completed", data: { object: { ...sess } } });

describe("Stripe 收款（店主自己的 Stripe 账号）", () => {
  test("never Q站's own Stripe: the shop adapter is its own type, and the old type \"stripe\" (aiqq.io's 官网 account) is no shop gateway", () => {
    expect(PAYMENT_ADAPTERS.stripe).toBeUndefined();
    expect(PAYMENT_ADAPTERS.stripe_shop!.methodKeys).toEqual(["stripe"]);
  });

  test("shipped 未发布: the card is last, locked, and saves nothing", async () => {
    const kinds = ((await s.call("adminPayCards", { apiKey: OWNER_KEY })).cards as Card[]).map((c) => c.kind);
    expect(kinds).toEqual(["qr_alipay", "qr_wechat", "bbpay", "usdt", "alipay_official", "xunhu", "stripe"]);
    expect(await card()).toMatchObject({ allowed: false, locked: "「Stripe 收款」还没有对本店开放" });
    expect((await save({ stripeKey: LIVE_KEY })).reason).toBe("plan_locked: 「Stripe 收款」还没有对本店开放");
    expect(s.db.query("SELECT COUNT(*) n FROM api_instances WHERE type = 'stripe_shop'").get()).toEqual({ n: 0 });
    expect((await s.call("stripeCreatePayment", { orderId: "SA-x", email: "a@b.example", lookupPassword: "x" })).reason).toStartWith("plan_locked");
  });

  test("ticked: risky products named in red; only a live key; 测试连接 makes the webhook to this shop and leaves the owner's other ones alone", async () => {
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("pro", true) })).reason).toBe("applied");
    expect(await card()).toMatchObject({ allowed: true, ready: false, missing: "先填 Stripe 受限密钥（rk_live_ 开头）" });
    const add = async (name: string) => (await s.call("adminSaveSpec", { apiKey: OWNER_KEY, spec: { brandId, name, priceYuan: 10, inventoryMode: "unlimited" }, fulfillment: [], payments: [], paymentMethodIds: [], fulfillmentMethodIds: [manual], automationFlowIds: [] })).specId as number;
    const risky = [await add("ChatGPT Plus 代充"), await add("Steam 礼品卡")];
    const hits = (await card()).detail.riskHits;
    expect(hits.total).toBe(2);
    expect(hits.items[0]).toEqual({ id: risky[0], name: "会员 · ChatGPT Plus 代充", why: "转卖 AI 会员、账号或代充（Stripe 禁止：未经授权转卖品牌服务）" });
    expect(hits.items[1].why).toContain("礼品卡");
    s.db.query(`UPDATE specs SET is_sellable = 0 WHERE id IN (${risky.join(",")})`).run();

    expect((await save({ stripeKey: "sk_test_51abcdefghijklmnop" })).reason).toStartWith("test_key");
    expect((await save({ stripeKey: "pk_live_51abcdefghijklmnop" })).reason).toStartWith("bad_key");
    expect((await save({ stripeKey: "rk_live_ 12" })).reason).toStartWith("bad_key");
    const r = await save({ stripeKey: LIVE_KEY });
    expect(r).toMatchObject({ ok: true, instanceKey: "stripe" });
    const row = s.db.query("SELECT type, config_json FROM api_instances WHERE key = 'stripe'").get() as { type: string; config_json: string };
    expect(row.type).toBe("stripe_shop");
    expect(row.config_json).not.toContain(LIVE_KEY); // sealed
    expect(JSON.parse(row.config_json).key_hint).toBe("rk_live_…6789");
    s.db.query("UPDATE api_instances SET base_url = ? WHERE key = 'stripe'").run(`http://127.0.0.1:${stripe.port}`);
    expect(await card()).toMatchObject({ ready: false, missing: "先测试连接" });

    st.charges = false;
    expect((await s.call("adminTestInstance", { apiKey: OWNER_KEY, key: "stripe" })).reason).toContain("还不能收款");
    st.charges = true;
    const t = await s.call("adminTestInstance", { apiKey: OWNER_KEY, key: "stripe" });
    expect(t).toMatchObject({ ok: true, reason: "Stripe 已连上：小星数码（HK），能收银行卡、微信支付" });
    const hook = st.hooks.find((h) => h.url === `${NOTIFY}/pay/notify/stripe`)!;
    expect(hook.events.sort()).toEqual(["charge.dispute.closed", "charge.dispute.created", "charge.refunded", "checkout.session.async_payment_failed", "checkout.session.async_payment_succeeded", "checkout.session.completed"]);
    expect(st.hooks.some((h) => h.id === "we_owner_other")).toBe(true);
    const cfg = JSON.parse((s.db.query("SELECT config_json FROM api_instances WHERE key = 'stripe'").get() as { config_json: string }).config_json);
    expect(cfg).toMatchObject({ account_id: "acct_owner", pmc_id: "pmc_owner1", webhook_id: hook.id, methods: ["card", "wechat_pay"] });
    expect(JSON.stringify(cfg)).not.toContain(hook.secret);
    // the test again keeps the same webhook (and its secret)
    expect((await s.call("adminTestInstance", { apiKey: OWNER_KEY, key: "stripe" })).ok).toBe(true);
    expect(st.hooks.filter((h) => h.url === hook.url).map((h) => h.id)).toEqual([hook.id]);

    expect(await card()).toMatchObject({ ready: false, missing: "先读风险说明并勾选", detail: { account: "小星数码", country: "HK", tested: true } });
    expect((await sw(true)).reason).toBe("not_ready: 先读风险说明并勾选");
    expect((await save({ riskAccepted: true })).ok).toBe(true);
    expect((await sw(true)).ok).toBe(true);
    expect(await card()).toMatchObject({ on: true, ready: true });
  });

  test("the customer pays on Stripe's page in CNY; one open page per order; a forged or early notice delivers nothing; Stripe's own word does", async () => {
    const c = await card();
    const o = await buy(c.methodId);
    expect(order(o.id)).toMatchObject({ status: "待支付", payment_method: "stripe" });
    const r = await s.call("stripeCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    expect(r).toMatchObject({ ok: true, payableYuan: "30.00" });
    const f = st.created.at(-1)!;
    expect(f).toMatchObject({ mode: "payment", "line_items[0][price_data][currency]": "cny", "line_items[0][price_data][unit_amount]": "3000", client_reference_id: `${SHOP}-${o.id}`,
      "metadata[qz_shop]": SHOP, "metadata[qz_order]": o.id, payment_method_configuration: "pmc_owner1", "payment_method_options[wechat_pay][client]": "web" });
    expect(Number(f.expires_at) - Date.now() / 1000).toBeGreaterThan(30 * 60);
    const sess = [...st.sessions.values()].at(-1)!;
    // 去支付 again: the same page, not a second payable one
    expect((await s.call("stripeCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD })).payUrl).toBe(sess.url);
    expect(st.created.length).toBe(1);

    // a bad signature: refused
    expect((await completed({ ...sess, payment_status: "paid" }).then(() => send({ type: "checkout.session.completed", data: { object: { ...sess, payment_status: "paid" } } }, "whsec_wrong"))).status).toBe(400);
    // a signed notice that says paid while Stripe says unpaid: not delivered
    expect(order(o.id).status).toBe("待支付");
    // paid at Stripe: the notice goes through
    const pi = pay(sess.id);
    const ok = await completed(st.sessions.get(sess.id)!);
    expect(ok).toEqual({ status: 200, body: "ok" });
    expect(order(o.id)).toMatchObject({ payment_proof: `stripe:${pi}`, paid_source: "stripe_shop" });
    expect(["已支付", "已交付", "已提交"]).toContain(order(o.id).status);
    // the same notice again: nothing twice
    expect((await completed(st.sessions.get(sess.id)!)).status).toBe(200);
    expect((await s.call("stripeCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD })).ok).toBe(false);

    // a refund made in Stripe: a todo for the order the payment belongs to
    expect(await send({ type: "charge.refunded", data: { object: { id: "ch_1", object: "charge", payment_intent: pi, amount_refunded: 3000, metadata: {} } } })).toEqual({ status: 200, body: "ok" });
    expect(s.db.query("SELECT COUNT(*) n FROM anomalies WHERE order_id = ? AND resolved_at IS NULL").get(o.id)).toEqual({ n: 1 });
    // a dispute: a todo too, with Stripe's deadline
    expect(await send({ type: "charge.dispute.created", data: { object: { id: "dp_1", object: "dispute", payment_intent: pi, amount: 3000, reason: "fraudulent", status: "needs_response", evidence_details: { due_by: 1796000000 } } } })).toEqual({ status: 200, body: "ok" });
    const todo = s.db.query("SELECT title FROM anomalies WHERE order_id = ? AND title LIKE '%拒付%'").get(o.id) as { title: string } | null;
    expect(todo?.title).toBe(`订单 ${o.id}：顾客拒付了（Stripe），请到 Stripe 后台交证据`);
  });

  test("an amount changed on a page still open: the old page is closed before a new one; too small an order says so", async () => {
    const c = await card();
    const o = await buy(c.methodId);
    await s.call("stripeCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    const first = [...st.sessions.values()].at(-1)!;
    first.amount_total = 9999; // as if the fee changed (it never does for an open page; the session is checked anyway)
    const r = await s.call("stripeCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    expect(r.ok).toBe(true);
    expect(st.expired).toContain(first.id);
    expect(r.payUrl).not.toBe(first.url);
    const small = await s.call("adminSaveSpec", { apiKey: OWNER_KEY, spec: { brandId, name: "体验卡", priceYuan: 1, inventoryMode: "unlimited" }, fulfillment: [], payments: [], paymentMethodIds: [c.methodId], fulfillmentMethodIds: [manual], automationFlowIds: [] });
    const email = uniqueEmail();
    const so = await s.call("createOrder", { specId: small.specId, fulfillmentOptionId: manual, paymentOptionId: c.methodId, email, emailConfirm: email, lookupPassword: PASSWORD });
    expect((await s.call("stripeCreatePayment", { orderId: so.order.id, email, lookupPassword: PASSWORD })).reason).toStartWith("stripe_amount_too_small");
  });

  test("events of the same Stripe account that are not this shop's are answered 200 and change nothing", async () => {
    const c = await card();
    const o = await buy(c.methodId);
    await s.call("stripeCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    const sess = [...st.sessions.values()].at(-1)!;
    pay(sess.id);
    // another shop of the same owner, with the same order number
    const other = { ...st.sessions.get(sess.id)!, metadata: { qz_shop: "othershop", qz_order: o.id }, client_reference_id: `othershop-${o.id}` };
    expect(await completed(other)).toEqual({ status: 200, body: "ok" });
    // a sale of the owner's on another site (no marks of ours)
    expect(await completed({ ...other, metadata: {}, client_reference_id: null })).toEqual({ status: 200, body: "ok" });
    expect(await send({ type: "customer.created", data: { object: { id: "cus_1" } } })).toEqual({ status: 200, body: "ok" });
    expect(await send({ type: "charge.refunded", data: { object: { payment_intent: "pi_elsewhere", amount_refunded: 100, metadata: {} } } })).toEqual({ status: 200, body: "ok" });
    expect(order(o.id).status).toBe("待支付");
    // a test-mode event at the live endpoint: refused
    expect((await send({ type: "checkout.session.completed", livemode: false, data: { object: st.sessions.get(sess.id) } })).status).toBe(400);
    expect(order(o.id).status).toBe("待支付");
  });

  test("a product Stripe does not take never offers Stripe (list, order, payment); the 总控台's 人工复核 lets one through", async () => {
    const c = await card();
    const r = await s.call("adminSaveSpec", { apiKey: OWNER_KEY, spec: { brandId, name: "ChatGPT Plus 月卡", priceYuan: 20, inventoryMode: "unlimited" }, fulfillment: [], payments: [], paymentMethodIds: [c.methodId], fulfillmentMethodIds: [manual], automationFlowIds: [] });
    const gpt = r.specId as number;
    const listed = async (id: number) => {
      const sf = await s.call("getStorefront", {});
      const spec = sf.brands.flatMap((b: any) => b.specs).find((x: any) => x.id === id);
      return (spec?.payments ?? []).map((p: any) => p.methodKey) as string[];
    };
    expect(await listed(specId)).toContain("stripe");
    expect(await listed(gpt)).not.toContain("stripe");
    const email = uniqueEmail();
    const no = await s.call("createOrder", { specId: gpt, fulfillmentOptionId: manual, paymentOptionId: c.methodId, email, emailConfirm: email, lookupPassword: PASSWORD });
    expect(no.reason).toBe("stripe_not_allowed: 「ChatGPT Plus 月卡」不能用银行卡（Stripe）付款，请换一种付款方式");
    // an order made before the product was renamed into a blocked one: the payment page is not opened
    const before = st.created.length;
    const o = await buy(c.methodId);
    s.db.query("UPDATE specs SET name = 'Midjourney 代充' WHERE id = ?").run(specId);
    expect((await s.call("stripeCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD })).reason).toStartWith("stripe_not_allowed");
    expect(st.created.length).toBe(before);
    s.db.query("UPDATE specs SET name = '设计素材月卡' WHERE id = ?").run(specId);
    // 人工复核: the 总控台 passes the product, Stripe is offered again
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("pro", true, { stripeOk: [gpt] }) })).reason).toBe("applied");
    expect(await listed(gpt)).toContain("stripe");
    const ok = await s.call("createOrder", { specId: gpt, fulfillmentOptionId: manual, paymentOptionId: c.methodId, email, emailConfirm: email, lookupPassword: PASSWORD });
    expect(ok.ok).toBe(true);
    expect((await card()).detail.riskHits.items.map((h: any) => h.id)).not.toContain(gpt);
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("pro", true) })).reason).toBe("applied");
    expect(await listed(gpt)).not.toContain("stripe");
    s.db.query("UPDATE specs SET is_sellable = 0 WHERE id = ?").run(gpt);
  });

  test("测试连接 warns when the key can do more than take payments; the page and the emails say the seller is the shop", async () => {
    st.wide = true;
    const t = await s.call("adminTestInstance", { apiKey: OWNER_KEY, key: "stripe" });
    expect(t.ok).toBe(true);
    expect(t.reason).toContain("权限比收款要的多（提现、转账、看余额、退款）");
    expect((await card()).detail.tooWide).toEqual(["提现", "转账", "看余额", "退款"]);
    st.wide = false;
    expect((await s.call("adminTestInstance", { apiKey: OWNER_KEY, key: "stripe" })).reason).not.toContain("权限");
    expect((await card()).detail.tooWide).toEqual([]);

    const o = await buy((await card()).methodId);
    await s.call("stripeCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    expect(st.created.at(-1)!["custom_text[submit][message]"]).toStartWith("卖家：小星数码（店主自己的 Stripe 账号收款）。Q站 只提供开店工具，不是卖家");
    const sess = [...st.sessions.values()].at(-1)!;
    pay(sess.id);
    expect((await completed(st.sessions.get(sess.id)!)).status).toBe(200);
    // an order email of this order (rendered by emitEmail itself, as the shop would send it)
    const env = { hosted: process.env.SA_HOSTED_SHOP, key: process.env.SA_ENCRYPTION_KEY };
    process.env.SA_HOSTED_SHOP = "1";
    process.env.SA_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    const bodies: string[] = [];
    try {
      const d = drizzle(s.db);
      const ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} } as Ctx;
      s.db.exec("UPDATE email_scenarios SET enabled = 1 WHERE event_key = 'order_delivered'");
      const actions = await import("../src/actions");
      await actions.emitEmail(ctx, "order_delivered", o.email, {}, o.id);
      for (const r of s.db.query("SELECT body FROM email_logs WHERE order_ref = ? AND template_key = 'order_delivered'").all(o.id) as { body: string }[]) bodies.push(openSecret(r.body) || r.body);
    } finally {
      if (env.hosted === undefined) delete process.env.SA_HOSTED_SHOP; else process.env.SA_HOSTED_SHOP = env.hosted;
      if (env.key === undefined) delete process.env.SA_ENCRYPTION_KEY; else process.env.SA_ENCRYPTION_KEY = env.key;
    }
    expect(bodies.length).toBe(1);
    for (const b of bodies) expect(b).toContain("这笔订单付给卖家自己的 Stripe 账号；Q站 只提供开店工具，不是卖家");
  });

  test("taking the risk tick back switches the card off", async () => {
    expect((await save({ riskAccepted: false })).ok).toBe(true);
    expect(await card()).toMatchObject({ on: false, ready: false, missing: "先读风险说明并勾选" });
  });
});
