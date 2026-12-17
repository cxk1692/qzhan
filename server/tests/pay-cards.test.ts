// 收款卡片 (后台重整第 5 步, 2026-11-02). Turning a card on puts its payment method on every product (a product still on
// its own old payment options is left alone); turning it off takes it off the shop; the BBpay keys go in on the card
// (write-only, tested before the card can take money); the plan rules stay the server's (BBpay from 专业版 or the add-on,
// 2026-11-04; it was from 基础版).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const SHOP = "cards";
let issued = Date.now();
function signed(plan: string, addons: string[] = []): string {
  const state = { shop: SHOP, plan, expiresAt: Date.now() + 30 * 86_400_000, suspended: false, released: [], addons, issuedAt: ++issued };
  const body = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`;
}
const KEY = "bbp_test_cardkey123";
const fake = Bun.serve({
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/api/vibe/account") {
      return req.headers.get("authorization") === `Bearer ${KEY}` ? Response.json({ name: "卡片店", plan: "basic", expires_at: "2027-03-01", grace_until: "2027-03-04", status: "active", livemode: false }) : Response.json({ error: "unauthorized" }, { status: 401 });
    }
    return new Response("{}", { status: 404 });
  },
});

let s: TestServer;
const specs: number[] = [];
let manual = 0;
beforeAll(async () => {
  s = await startServer({ SA_HOSTED_SHOP: "1", SA_UPSTREAM_ALLOW_LOCAL: "1", SA_SHOP_ID: SHOP, SA_CONTROL_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString() });
  expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("basic") })).reason).toBe("applied");
  const plan = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
  expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: plan.aupVersion })).ok).toBe(true);
  // three products: two with no payment methods yet, one still on its own old per-product payment option
  const cat = (await s.call("adminListCategories", { apiKey: OWNER_KEY })).categories[0];
  const brand = await s.call("adminUpsertBrand", { apiKey: OWNER_KEY, name: "会员", subtitle: "", description: "", accent: "gold", isFeatured: 0, sortOrder: 0, categoryId: cat.id });
  manual = (s.db.query("SELECT id FROM fulfillment_methods WHERE name = '人工发货'").get() as { id: number }).id;
  for (const name of ["月卡", "季卡", "年卡"]) {
    const r = await s.call("adminSaveSpec", { apiKey: OWNER_KEY, spec: { brandId: brand.brandId, name, priceYuan: 30, inventoryMode: "unlimited" }, fulfillment: [], payments: [], paymentMethodIds: [], fulfillmentMethodIds: [manual], automationFlowIds: [] });
    expect(r.ok).toBe(true);
    specs.push(r.specId);
  }
  s.db.query("INSERT INTO payment_options (spec_id, name, description, method_key, sort_order) VALUES (?, '微信（旧）', '', 'wechat', 0)").run(specs[2]);
}, 60_000);
afterAll(async () => { await s?.stop(); fake.stop(true); });

const cards = async () => (await s.call("adminPayCards", { apiKey: OWNER_KEY })).cards as { kind: string; on: boolean; allowed: boolean; locked: string; ready: boolean; missing: string; methodId: number; detail: Record<string, any> }[];
const card = async (kind: string) => (await cards()).find((c) => c.kind === kind)!;
const sw = (kind: string, on: boolean) => s.call("adminPayCardSwitch", { apiKey: OWNER_KEY, kind, on });
const shopKeys = async (specId: number) => {
  const sf = await s.call("getStorefront", {});
  const spec = sf.brands.flatMap((b: any) => b.specs).find((x: any) => x.id === specId);
  return (spec?.payments ?? []).map((p: any) => p.methodKey) as string[];
};

describe("收款卡片", () => {
  test("a new 基础版 shop: every card is there; the seeded 支付宝 and USDT are on but not set up yet; 官方支付宝 says 专业版; 虎皮椒 is not released", async () => {
    const all = await cards();
    expect(all.map((c) => c.kind)).toEqual(["qr_alipay", "qr_wechat", "bbpay", "usdt", "alipay_official", "xunhu", "stripe"]);
    expect(all.map((c) => [c.kind, c.on, c.ready, c.missing])).toEqual([
      ["qr_alipay", true, false, "先上传收款码"], ["qr_wechat", false, false, "先上传收款码"], ["bbpay", false, false, "先填 BBpay 密钥和签名密钥"],
      ["usdt", true, false, "先在「USDT 收款」里填收款地址"], ["alipay_official", false, false, "先在下面添加支付宝账号，并通过自检"], ["xunhu", false, false, "先填虎皮椒的 AppID 和 AppSecret"],
      ["stripe", false, false, "先填 Stripe 受限密钥（rk_live_ 开头）"],
    ]);
    expect(await card("alipay_official")).toMatchObject({ allowed: false, locked: "官方支付宝从专业版起可用" });
    expect(await card("xunhu")).toMatchObject({ allowed: false, locked: "「微信支付（虎皮椒）」还没有对本店开放" }); // tests/xunhu-card.test.ts
    expect((await sw("qr_wechat", true)).reason).toBe("not_ready: 先上传收款码");
  });

  test("USDT 汇率 can be found: the card shows it, 「USDT 收款」 changes it, on 基础版 too", async () => {
    expect(((await card("usdt")).detail as { rate?: string }).rate).toBe("7");
    expect((await s.call("adminUsdtOverview", { apiKey: OWNER_KEY })).settings.global_usdt_rate).toBe("7");
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "global_usdt_rate", value: "6.65" })).ok).toBe(true);
    expect(((await card("usdt")).detail as { rate?: string }).rate).toBe("6.65");
    expect((await s.call("getPaymentInfo", { kind: "membership", methodKey: "usdt", payableYuan: 66.5 }))).toMatchObject({ rate: "6.65", usdtAmount: "10.00" });
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "global_usdt_rate", value: "0" })).ok).toBe(false);
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "global_usdt_rate", value: "7" })).ok).toBe(true);
    const page = readFileSync(join(import.meta.dir, "../../web/src/UsdtAdmin.tsx"), "utf8");
    expect(page).toContain('setSetting("global_usdt_rate", v, "保存汇率")');
    expect(readFileSync(join(import.meta.dir, "../../web/src/admin/PayCardsPage.tsx"), "utf8")).toContain("汇率：1 USDT = ¥");
  });

  test("BBpay: keys on the card (never shown again), tested, then on: the products all take it; off: the shop stops showing it", async () => {
    // 基础版 has it without any add-on
    expect(await card("bbpay")).toMatchObject({ allowed: true, locked: "" });
    expect((await s.call("adminPayCardSave", { apiKey: OWNER_KEY, kind: "bbpay", bbpayKey: "sk_wrong" })).reason).toStartWith("bad_key");
    const saved = await s.call("adminPayCardSave", { apiKey: OWNER_KEY, kind: "bbpay", bbpayKey: KEY, bbpaySecret: "whsec_card_0123" });
    expect(saved.ok).toBe(true);
    expect(JSON.stringify(await cards())).not.toContain(KEY);
    expect((await sw("bbpay", true)).reason).toBe("not_ready: 先测试连接");
    s.db.query("UPDATE api_instances SET base_url = ? WHERE key = ?").run(`http://127.0.0.1:${fake.port}`, saved.instanceKey);
    const t = await s.call("adminTestInstance", { apiKey: OWNER_KEY, key: saved.instanceKey });
    expect(t).toMatchObject({ ok: true, reason: "BBpay 已连上：卡片店，正常，有效期到 2027/3/1（测试密钥）" });
    const on = await sw("bbpay", true);
    expect(on).toMatchObject({ ok: true, linked: 2, legacy: 1 }); // the product on its own old option is left as it was
    expect(await card("bbpay")).toMatchObject({ on: true, ready: true, detail: { testKey: true, hasKey: true, hasSecret: true } });
    expect(await shopKeys(specs[0]!)).toEqual(["bbpay"]);
    expect(await shopKeys(specs[1]!)).toEqual(["bbpay"]);
    expect(await shopKeys(specs[2]!)).toEqual(["wechat"]);
    const methodId = (await card("bbpay")).methodId;
    const buy = async (specId: number) => { const email = uniqueEmail(); return s.call("createOrder", { specId, fulfillmentOptionId: manual, paymentOptionId: methodId, email, emailConfirm: email, lookupPassword: "lookup-1234" }); };
    expect((await buy(specs[0]!)).ok).toBe(true);
    expect((await buy(specs[1]!)).ok).toBe(true);
    // a second 打开 adds nothing twice
    expect((await sw("bbpay", true)).linked).toBe(0);
    // new keys must be tested again; the card keeps its state until then
    await s.call("adminPayCardSave", { apiKey: OWNER_KEY, kind: "bbpay", bbpaySecret: "whsec_card_4567" });
    expect(await card("bbpay")).toMatchObject({ on: true, ready: false, missing: "先测试连接" });
    expect((await sw("bbpay", false)).ok).toBe(true);
    expect(await shopKeys(specs[0]!)).toEqual([]);
    expect((await buy(specs[0]!)).ok).toBe(false);
    expect(await card("bbpay")).toMatchObject({ on: false });
  });

  test("收款码: the receiver on the card, the code uploaded, then on for every product", async () => {
    expect((await s.call("adminPayCardSave", { apiKey: OWNER_KEY, kind: "qr_alipay", receiver: "张*", payUrl: "http://x" })).reason).toStartWith("bad_url");
    expect((await s.call("adminPayCardSave", { apiKey: OWNER_KEY, kind: "qr_alipay", receiver: "张*" })).ok).toBe(true);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64").toString("base64");
    expect((await s.call("paymentUploadAlipayQr", { apiKey: OWNER_KEY, mime: "image/png", dataBase64: png, publicBaseUrl: "", which: "alipay" })).ok).toBe(true);
    expect(await card("qr_alipay")).toMatchObject({ ready: true, detail: { receiver: "张*" } });
    expect((await sw("qr_alipay", true))).toMatchObject({ ok: true, linked: 2 });
    expect(await shopKeys(specs[1]!)).toContain("alipay");
  });

  test("轻量版 without the BBpay add-on: the card says so and the server refuses it; with the add-on it works again", async () => {
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("lite") })).reason).toBe("applied");
    expect(await card("bbpay")).toMatchObject({ allowed: false, locked: "BBpay 2027 年 1 月 18 日停止服务，本店不再用它收款，请换一种收款方式" });
    expect((await sw("bbpay", true)).reason).toStartWith("plan_locked");
    expect((await s.call("adminPayCardSave", { apiKey: OWNER_KEY, kind: "bbpay", bbpayKey: KEY })).reason).toStartWith("plan_locked");
    expect((await card("qr_alipay")).allowed).toBe(true); // 收款码 and USDT are in every plan
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("lite", ["bbpay"]) })).reason).toBe("applied");
    expect((await card("bbpay")).allowed).toBe(true);
  });
});

describe("手续费 on the card", () => {
  const saveFee = (kind: string, feePercent: number) => s.call("adminPayCardSave", { apiKey: OWNER_KEY, kind, feePercent });
  const cardOf = async (kind: string) => (await s.call("adminPayCards", { apiKey: OWNER_KEY })).cards.find((c: { kind: string }) => c.kind === kind);
  test("BBpay: on the card, without touching the keys or the test result", async () => {
    const before = await cardOf("bbpay");
    expect(before.detail.hasKey).toBe(true);
    expect(before.detail.feePercent).toBe(0);
    expect((await saveFee("bbpay", 1.5)).ok).toBe(true);
    const after = await cardOf("bbpay");
    expect(after.detail.feePercent).toBe(1.5);
    expect([after.detail.hasKey, after.detail.hasSecret, after.detail.tested]).toEqual([before.detail.hasKey, before.detail.hasSecret, before.detail.tested]);
    expect((await s.call("getStorefront", {})).settings.fee_rate_bbpay).toBe("0.015");
    expect(s.db.query("SELECT 1 FROM audit_log WHERE action = 'pay_card.saved' AND detail_json LIKE '%feePercent%'").get()).toBeTruthy();
    expect((await saveFee("bbpay", 0)).ok).toBe(true);
  });
  test("a rate out of range is refused, and a 收款码 has no fee to set", async () => {
    await expect(saveFee("bbpay", 31)).rejects.toThrow();
    await expect(saveFee("bbpay", -1)).rejects.toThrow();
    expect((await saveFee("qr_alipay", 1)).reason).toStartWith("no_fee");
  });
  test("官方支付宝: locked below 专业版, then on the card too", async () => {
    expect((await saveFee("alipay_official", 3.5)).reason).toStartWith("plan_locked");
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("pro") })).reason).toBe("applied");
    expect((await saveFee("alipay_official", 3.5)).ok).toBe(true);
    expect((await cardOf("alipay_official")).detail.feePercent).toBe(3.5);
    expect((await s.call("getStorefront", {})).settings.fee_rate_alipay_wap).toBe("0.035");
  });
});
