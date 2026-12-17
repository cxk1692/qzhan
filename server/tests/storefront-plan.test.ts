// 店面跟着套餐走: a shop whose plan has
// no 合作伙伴 shows none of it to customers (黑金合作价, 「我要合作」, 合作中心) and a partner's ref code is a plain visit there:
// the standard price, no partner on the order, no click counted. getStorefront tells the page what to hide (settings.shop_off).
// 专业版 and up, and aiqq.io itself, are as before.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { buildSpecSave } from "../../web/src/admin/productPayload";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const PEM = publicKey.export({ type: "spki", format: "pem" }).toString();
const SHOP = "shop-sf";
let issued = Date.now();
function signed(plan: string): string {
  const state = { shop: SHOP, plan, expiresAt: Date.now() + 30 * 86_400_000, suspended: false, released: [], addons: [], issuedAt: ++issued };
  const body = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`;
}

describe("a hosted shop's storefront follows its plan", () => {
  let s: TestServer;
  let ref = "";
  let std = 0, specId = 0, qrId = 0, manualId = 0, proof = 0;
  const apply = async (plan: string) => expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed(plan) })).ok).toBe(true);
  const front = () => s.call("getStorefront", { agentRef: ref });
  const priceOf = (sf: any, specId: number) => sf.brands.flatMap((b: any) => b.specs).find((x: any) => x.id === specId)?.priceYuan;
  const order = async () => {
    const email = uniqueEmail();
    const r = await s.call("createOrder", { specId, fulfillmentOptionId: manualId, paymentOptionId: qrId, email, emailConfirm: email, lookupPassword: "lookup-1234", agentRef: ref, paymentProof: `20261110220000000${++proof}0` });
    expect(r.reason).toBe("created");
    return s.db.query("SELECT agent_id, payable_yuan FROM orders WHERE id = ?").get(r.order.id) as { agent_id: number | null; payable_yuan: number };
  };
  beforeAll(async () => {
    s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: SHOP, SA_CONTROL_PUBLIC_KEY: PEM, PAY_RETURN_BASE: "https://shop.example" });
    const aup = (await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).aupVersion;
    expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: aup })).ok).toBe(true);
    // the shop was 专业版 with a product, a partner, a partner price, the 「我要合作」 card and its own 黑金合作价 ratio
    await apply("pro");
    const cat = (await s.call("adminListCategories", { apiKey: OWNER_KEY })).categories[0];
    const brandId = (await s.call("adminUpsertBrand", { apiKey: OWNER_KEY, name: "视频会员", subtitle: "", description: "", accent: "gold", isFeatured: 0, sortOrder: 0, categoryId: cat.id })).brandId;
    qrId = (s.db.query("SELECT id FROM payment_methods WHERE method_key = 'alipay' LIMIT 1").get() as { id: number }).id;
    manualId = (s.db.query("SELECT id FROM fulfillment_methods WHERE name = '人工发货'").get() as { id: number }).id;
    const form = { brandId, delivery: "manual" as const, autoMethodId: 0, manualMethodId: manualId, collectMethodId: 0, paymentMethodIds: [qrId], mustRead: "", mustReadAck: false, maxPerOrder: 10, lowStockThreshold: 3 };
    const saved = await s.call("adminSaveSpec", { apiKey: OWNER_KEY, ...buildSpecSave({ name: "月卡", priceYuan: 15, isSellable: true }, form, null, 0) });
    expect(saved.ok).toBe(true);
    specId = saved.specId;
    const a = await s.call("adminUpsertAgent", { apiKey: OWNER_KEY, name: "老合作伙伴", status: "approved" });
    expect(a.ok).toBe(true);
    const row = s.db.query("SELECT id FROM agents ORDER BY id DESC LIMIT 1").get() as { id: number };
    ref = "581"; // a partner's link code (the owner gives it when the partner is approved)
    s.db.query("UPDATE agents SET ref_code = ? WHERE id = ?").run(ref, row.id);
    std = 15;
    s.db.query("INSERT INTO agent_spec_prices (agent_id, spec_id, custom_price_yuan, updated_at) VALUES (?, ?, ?, ?)").run(row.id, specId, std + 7, Date.now());
    s.db.exec("INSERT INTO settings (key, value) VALUES ('promo_card_enabled', '1'), ('black_gold_price_ratio', '0.9') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("专业版: partners work as before; only 推广员 (旗舰版) is off", async () => {
    const sf = await front();
    expect(sf.agent?.refCode).toBe(ref);
    expect(priceOf(sf, specId)).toBe(std + 7);
    expect(sf.settings.shop_off).toBe("referral");
    expect(sf.settings.promo_card_enabled).toBe("1");
    expect(sf.settings.black_gold_price_ratio).toBe("0.9");
    expect((await s.call("recordAgentClick", { refCode: ref })).ok).toBe(true);
    expect(await order()).toEqual({ agent_id: expect.any(Number), payable_yuan: std + 7 });
  }, 60_000);

  test("基础版: no partner anywhere on the page, a partner's link is a plain visit, the order has the standard price and no partner", async () => {
    await apply("basic");
    const sf = await front();
    expect(sf.agent).toBe(null);
    expect(sf.branding).toBe(null);
    expect(priceOf(sf, specId)).toBe(std);
    expect(sf.settings.shop_off.split(",").sort()).toEqual(["agents", "referral", "wholesalers"]);
    for (const k of ["promo_card_enabled", "black_gold_price_ratio", "black_gold_price_ratio_gpt", "agent_poster_url"]) expect(sf.settings[k]).toBeUndefined();
    expect(await s.call("recordAgentClick", { refCode: ref })).toMatchObject({ ok: false, reason: "partners_off", token: "" });
    expect(await order()).toEqual({ agent_id: null, payable_yuan: std });
    // the partner's own page stays closed too (as before)
    expect((await s.call("adminUpsertAgent", { apiKey: OWNER_KEY, name: "新的", status: "approved" })).reason).toStartWith("plan_locked");
  }, 60_000);

  test("back on 专业版 the partner's link and price come back; 旗舰版 has everything", async () => {
    await apply("pro");
    expect(priceOf(await front(), specId)).toBe(std + 7);
    await apply("flagship");
    const sf = await front();
    expect(sf.settings.shop_off).toBeUndefined();
    expect(sf.agent?.refCode).toBe(ref);
  }, 60_000);
});

describe("aiqq.io (not hosted)", () => {
  let s: TestServer;
  beforeAll(async () => { s = await startServer(); }, 60_000);
  afterAll(async () => { await s?.stop(); });
  test("has no plan: nothing is hidden", async () => {
    const sf = await s.call("getStorefront", {});
    expect(sf.settings.shop_off).toBeUndefined();
  }, 60_000);
});
