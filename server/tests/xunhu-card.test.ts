// 微信支付（虎皮椒）. The 收款 card holds the owner's own 虎皮椒
// AppID and AppSecret (write-only), tests them by asking 虎皮椒 about an order that does not exist, and opens only after the owner ticks the
// risk notice (虎皮椒's own agreement forbids 游戏卡密 and 虚拟发卡). The widget pay_xunhu ships 未发布; with it the shop takes WeChat
// payments on the owner's account only (never on keys in the server's environment); without it the card, the order and the payment are refused.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveWidgets, WIDGETS } from "../src/core/widgets";
import { xunhuSign } from "../src/xunhu";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const SHOP = "wxshop";
const APPID = "201906112233";
const SECRET = "xhSecret0123456789abcdef";
let issued = Date.now();
/** a state as the 总控台 signs it; with widgets, pay_xunhu ticked for 旗舰版 */
function signed(plan: string, widgets: boolean): string {
  const set = { pay_xunhu: ["flagship"] };
  const extra = widgets ? { features: resolveWidgets(plan, [], set, {}), tiers: Object.fromEntries(WIDGETS.map((w) => [w.key, w.key === "pay_xunhu" ? set.pay_xunhu : w.tiers])) } : {};
  const state = { shop: SHOP, plan, expiresAt: Date.now() + 30 * 86_400_000, suspended: false, released: [], addons: [], issuedAt: ++issued, ...extra };
  const body = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`;
}

// a 虎皮椒 that checks the hash like the real one (xunhupay.com/doc/api/pay.html, search.html)
const created: Record<string, string>[] = [];
const paid = new Map<string, string>(); // our order id -> amount
const form = async (req: Request) => Object.fromEntries(new URLSearchParams(await req.text())) as Record<string, string>;
const fake = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method !== "POST") return new Response("{}", { status: 404 });
    const p = await form(req);
    if (p.appid !== APPID || xunhuSign(p, SECRET) !== p.hash) return Response.json({ errcode: 500, errmsg: "invalid sign!" });
    if (url.pathname === "/payment/do.html") {
      created.push(p);
      return Response.json({ errcode: 0, errmsg: "success!", url: `https://xunhu.example/pay/${p.trade_order_id}`, url_qrcode: `https://xunhu.example/qr/${p.trade_order_id}` });
    }
    if (url.pathname === "/payment/query.html") {
      const amount = paid.get(p.out_trade_order ?? "");
      if (amount === undefined) return Response.json({ errcode: 40004, errmsg: "订单不存在" });
      return Response.json({ errcode: 0, errmsg: "success!", data: { status: "OD", open_order_id: `x-${p.out_trade_order}`, total_amount: amount, transaction_id: `wx${p.out_trade_order}` } });
    }
    return new Response("{}", { status: 404 });
  },
});

let s: TestServer;
let specId = 0;
let brandId = 0;
let manual = 0;
const PASSWORD = "lookup-1234";
beforeAll(async () => {
  s = await startServer({
    SA_HOSTED_SHOP: "1", SA_UPSTREAM_ALLOW_LOCAL: "1", SA_SHOP_ID: SHOP, SA_CONTROL_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString(),
    PAY_NOTIFY_BASE: "https://wx.example", SA_TEST_SKIP_GATEWAY_CONFIRM: "0",
    // aiqq.io's old 虎皮椒 keys in the environment: a hosted shop must never take money on them
    XUNHU_APPID: APPID, XUNHU_APPSECRET: SECRET, XUNHU_GATEWAY: `http://127.0.0.1:${fake.port}/payment/do.html`,
  });
  expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("flagship", false) })).reason).toBe("applied");
  const plan = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
  expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: plan.aupVersion })).ok).toBe(true);
  const cat = (await s.call("adminListCategories", { apiKey: OWNER_KEY })).categories[0];
  const brand = await s.call("adminUpsertBrand", { apiKey: OWNER_KEY, name: "会员", subtitle: "", description: "", accent: "gold", isFeatured: 0, sortOrder: 0, categoryId: cat.id });
  manual = (s.db.query("SELECT id FROM fulfillment_methods WHERE name = '人工发货'").get() as { id: number }).id;
  brandId = brand.brandId;
  const r = await s.call("adminSaveSpec", { apiKey: OWNER_KEY, spec: { brandId: brand.brandId, name: "月卡", priceYuan: 30, inventoryMode: "unlimited" }, fulfillment: [], payments: [], paymentMethodIds: [], fulfillmentMethodIds: [manual], automationFlowIds: [] });
  expect(r.ok).toBe(true);
  specId = r.specId;
}, 60_000);
afterAll(async () => { await s?.stop(); fake.stop(true); });

type Card = { kind: string; on: boolean; allowed: boolean; locked: string; ready: boolean; missing: string; methodId: number; detail: Record<string, any> };
const card = async () => ((await s.call("adminPayCards", { apiKey: OWNER_KEY })).cards as Card[]).find((c) => c.kind === "xunhu")!;
const save = (args: Record<string, unknown>) => s.call("adminPayCardSave", { apiKey: OWNER_KEY, kind: "xunhu", ...args });
const sw = (on: boolean) => s.call("adminPayCardSwitch", { apiKey: OWNER_KEY, kind: "xunhu", on });
const testConn = (key: string) => s.call("adminTestInstance", { apiKey: OWNER_KEY, key });
const shopKeys = async () => {
  const sf = await s.call("getStorefront", {});
  return ((sf.brands.flatMap((b: any) => b.specs).find((x: any) => x.id === specId)?.payments ?? []) as { methodKey: string }[]).map((p) => p.methodKey);
};
const buy = async (paymentOptionId: number) => {
  const email = uniqueEmail();
  const r = await s.call("createOrder", { specId, fulfillmentOptionId: manual, paymentOptionId, email, emailConfirm: email, lookupPassword: PASSWORD });
  return { r, id: (r.order?.id ?? "") as string, email };
};
const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
const notify = (fields: Record<string, string>, secret = SECRET) => {
  const p: Record<string, string> = { appid: APPID, status: "OD", plugins: "wechat", time: String(Math.floor(Date.now() / 1000)), nonce_str: `n${Math.random().toString(36).slice(2, 10)}`, ...fields };
  p.hash = xunhuSign(p, secret);
  return fetch(`${s.url}/pay/notify/xunhu`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(p) });
};

describe("微信支付（虎皮椒）收款卡片", () => {
  test("shipped 未发布: the card is there in its old place, locked, and saves nothing", async () => {
    const kinds = ((await s.call("adminPayCards", { apiKey: OWNER_KEY })).cards as Card[]).map((c) => c.kind);
    expect(kinds).toEqual(["qr_alipay", "qr_wechat", "bbpay", "usdt", "alipay_official", "xunhu", "stripe"]);
    expect(await card()).toMatchObject({ allowed: false, locked: "「微信支付（虎皮椒）」还没有对本店开放" });
    expect((await save({ xunhuAppId: APPID, xunhuAppSecret: SECRET })).reason).toBe("plan_locked: 「微信支付（虎皮椒）」还没有对本店开放");
    expect(s.db.query("SELECT COUNT(*) n FROM api_instances WHERE type = 'xunhu'").get()).toEqual({ n: 0 });
  });

  test("ticked for 旗舰版: the card opens to set up; the server's own 虎皮椒 keys are never used by a hosted shop", async () => {
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("flagship", true) })).reason).toBe("applied");
    expect(await card()).toMatchObject({ allowed: true, on: false, ready: false, missing: "先填虎皮椒的 AppID 和 AppSecret" });
    expect((await sw(true)).reason).toBe("not_ready: 先填虎皮椒的 AppID 和 AppSecret");
    // a 虎皮椒 method with no account of the owner's (as the old 全部收款方式 page could make): the payment is refused, not sent with the env keys
    const mid = Number(s.db.query("INSERT INTO payment_methods (name, method_key, description, config_json, bound_instance_key, is_active, sort_order) VALUES ('微信支付（虎皮椒）', 'xunhu', '', '{}', '', 1, 0)").run().lastInsertRowid);
    s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (?, ?, 0)").run(specId, mid);
    const o = await buy(mid);
    expect(o.r.ok).toBe(true);
    const r = await s.call("xunhuCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    expect(r).toMatchObject({ ok: false, reason: "xunhu_not_configured" });
    expect(created).toHaveLength(0);
    s.db.query("UPDATE payment_methods SET is_active = 0 WHERE id = ?").run(mid);
  });

  test("the card names in red what is on sale here that 虎皮椒's agreement forbids; it stops nothing", async () => {
    expect((await card()).detail.riskHits).toEqual({ total: 0, items: [] });
    const add = async (name: string, inventoryMode: string) => (await s.call("adminSaveSpec", { apiKey: OWNER_KEY, spec: { brandId, name, priceYuan: 10, inventoryMode }, fulfillment: [], payments: [], paymentMethodIds: [], fulfillmentMethodIds: [manual], automationFlowIds: [] })).specId as number;
    const ids = [await add("原神 648 创世结晶", "pool"), await add("Visa 虚拟卡", "unlimited"), await add("年卡", "unlimited")];
    expect((await card()).detail.riskHits).toEqual({ total: 2, items: [
      { name: "会员 · 原神 648 创世结晶", why: "游戏充值、游戏卡密；卡密自动发货（虎皮椒协议里的「虚拟发卡」）" },
      { name: "会员 · Visa 虚拟卡", why: "虚拟卡、信用卡" },
    ] });
    // a product taken off sale is not named
    s.db.query(`UPDATE specs SET is_sellable = 0 WHERE id IN (${ids.join(",")})`).run();
    expect((await card()).detail.riskHits.total).toBe(0);
  });

  test("the keys go in on the card (never shown again), are tested at 虎皮椒, then the risk notice is ticked, then it opens on every product", async () => {
    expect((await save({ xunhuAppId: APPID })).reason).toBe("missing: 第一次要把 AppID 和 AppSecret 都填上");
    expect((await save({ xunhuAppId: "2019 0611", xunhuAppSecret: SECRET })).reason).toStartWith("bad_key");
    expect((await save({ xunhuAppId: APPID, xunhuAppSecret: "短" })).reason).toStartWith("bad_secret");
    const saved = await save({ xunhuAppId: APPID, xunhuAppSecret: "wrongSecret000000" });
    expect(saved).toMatchObject({ ok: true, instanceKey: "xunhu" });
    const inst = s.db.query("SELECT type, enabled, mode, config_json FROM api_instances WHERE key = 'xunhu'").get() as { type: string; enabled: number; mode: string; config_json: string };
    expect(inst).toMatchObject({ type: "xunhu", enabled: 0, mode: "live" });
    expect(Object.keys(JSON.parse(inst.config_json)).sort()).toEqual(["api_key_enc", "api_secret_enc", "fee_rate"]); // sealed like BBpay's (plugins/secrets.ts)
    expect(JSON.parse(inst.config_json).fee_rate).toBe(0); // no fee until the owner sets one
    expect(JSON.stringify(await s.call("adminPayCards", { apiKey: OWNER_KEY }))).not.toContain(APPID);
    expect(await card()).toMatchObject({ ready: false, missing: "先测试连接", detail: { hasKey: true, hasSecret: true, tested: false, riskOk: false, feePercent: 0 } });
    // the test asks the real 虎皮椒 (here a fake one, at the address only a test may point to)
    s.db.query("UPDATE api_instances SET base_url = ? WHERE key = 'xunhu'").run(`http://127.0.0.1:${fake.port}/payment/do.html`);
    expect(await testConn("xunhu")).toMatchObject({ ok: false, reason: "AppSecret 不对：虎皮椒说签名错误。请从虎皮椒后台重新复制 AppSecret" });
    expect((await save({ xunhuAppSecret: SECRET })).ok).toBe(true);
    expect(await testConn("xunhu")).toMatchObject({ ok: true, reason: "虎皮椒已连上，认了这对钥匙（试查一笔不存在的单，它答：订单不存在）" });
    expect(await card()).toMatchObject({ ready: false, missing: "先读风险说明并勾选", detail: { tested: true } });
    expect((await sw(true)).reason).toBe("not_ready: 先读风险说明并勾选");
    // the notice the owner reads names 虎皮椒's own rules
    const notice = ((await card()).detail.riskNotice as string[]).join("");
    for (const words of ["游戏卡密", "虚拟发卡", "冻结收款，余额不退", "截图付款码"]) expect(notice).toContain(words);
    expect((await save({ riskAccepted: true })).ok).toBe(true);
    expect(s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'pay_card.risk_accepted'").get()).toEqual({ n: 1 });
    expect(await card()).toMatchObject({ ready: true, detail: { riskOk: true } });
    const on = await sw(true);
    expect(on).toMatchObject({ ok: true });
    expect(await card()).toMatchObject({ on: true, ready: true });
    expect(s.db.query("SELECT enabled FROM api_instances WHERE key = 'xunhu'").get()).toEqual({ enabled: 1 });
    expect(await shopKeys()).toContain("xunhu");
    expect((await s.call("getStorefront", {})).settings.fee_rate_xunhu).toBe("0");
  });

  test("a customer pays on the owner's 虎皮椒: the order's own notify address, a signed notice checked at 虎皮椒, delivered once", async () => {
    const o = await buy((await card()).methodId);
    expect(o.r.ok).toBe(true);
    const r = await s.call("xunhuCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    expect(r).toMatchObject({ ok: true, payUrl: `https://xunhu.example/pay/${o.id}`, payableYuan: "30.00", feeYuan: "0.00" });
    expect(created.at(-1)).toMatchObject({ appid: APPID, trade_order_id: o.id, total_fee: "30.00", notify_url: "https://wx.example/pay/notify/xunhu", payment: "wechat" });
    const base = { trade_order_id: o.id, total_fee: "30.00", transaction_id: `wx${o.id}` };
    expect(await (await notify(base, "wrongSecret000000")).text()).toBe("failed");
    // signed right, but 虎皮椒 has no such payment: refused
    expect(await (await notify(base)).text()).toBe("failed");
    expect(order(o.id).status).toBe("待支付");
    paid.set(o.id, "30.00");
    expect(await (await notify(base)).text()).toBe("success");
    expect(order(o.id)).toMatchObject({ status: expect.stringMatching(/已支付|已交付|待人工/), payment_proof: `xunhu:wx${o.id}` });
    expect(await (await notify(base)).text()).toBe("success"); // sent again: nothing twice
  });

  test("手续费 on the card: the shop shows it and 虎皮椒 is asked for the amount with it", async () => {
    expect((await save({ feePercent: 2 })).ok).toBe(true);
    expect((await card()).detail.feePercent).toBe(2);
    expect((await s.call("getStorefront", {})).settings.fee_rate_xunhu).toBe("0.02");
    const o = await buy((await card()).methodId);
    const r = await s.call("xunhuCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    expect(r).toMatchObject({ ok: true, payableYuan: "30.60", feeYuan: "0.60" });
    expect(created.at(-1)!.total_fee).toBe("30.60");
  });

  test("taking the risk tick back turns the card off; ticking again lets it open again", async () => {
    expect(await card()).toMatchObject({ on: true });
    expect((await save({ riskAccepted: false })).ok).toBe(true);
    expect(await card()).toMatchObject({ on: false, ready: false, missing: "先读风险说明并勾选", detail: { riskOk: false } });
    expect(await shopKeys()).not.toContain("xunhu");
    expect((await sw(true)).reason).toBe("not_ready: 先读风险说明并勾选");
    expect((await save({ riskAccepted: true })).ok).toBe(true);
    expect((await sw(true)).ok).toBe(true);
    expect(await shopKeys()).toContain("xunhu");
  });

  test("a shop without the widget (专业版): the card is locked, the method goes off, orders and payments on it are refused", async () => {
    const o = await buy((await card()).methodId); // placed while it was open
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("pro", true) })).reason).toBe("applied");
    expect(await card()).toMatchObject({ allowed: false, on: false, locked: "「微信支付（虎皮椒）」是旗舰版起的功能，升级后可用" });
    expect(await shopKeys()).not.toContain("xunhu");
    expect((await sw(true)).reason).toBe("plan_locked: 「微信支付（虎皮椒）」是旗舰版起的功能，升级后可用");
    expect((await save({ xunhuAppSecret: SECRET })).reason).toStartWith("plan_locked");
    expect((await s.call("xunhuCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD })).reason).toStartWith("plan_locked");
    expect((await buy((await card()).methodId)).r.ok).toBe(false);
    // nor through the old 全部收款方式 / 接口 page
    expect((await s.call("adminUpsertInstance", { apiKey: OWNER_KEY, key: "xunhu-2", name: "虎皮椒 2", type: "xunhu", enabled: 0, mode: "live", baseUrl: "", configJson: "{}" })).reason).toStartWith("plan_locked");
  });

  test("the words: the admin card says 虎皮椒, not 「微信官方支付 即将上线」", () => {
    const read = (f: string) => readFileSync(join(import.meta.dir, "../../web/src", f), "utf8");
    expect(read("admin/PayCardsPage.tsx")).toContain("我读过虎皮椒的协议，我卖的东西不在它禁止的范围里");
    expect(read("admin/PayCardsPage.tsx")).toContain("个商品可能不符合虎皮椒的协议");
  });
});
