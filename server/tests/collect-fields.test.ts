// 顾客填账号发货: the customer types the account to fill, the owner fills it by hand after payment.
// It ships unreleased; a shop can't set it up until the 总控台 gives it the widget. The whole way: the page's own payload, a real shop.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { COLLECT_PRESETS, buildSpecSave, collectFieldsOf, deliveryOf, type LoadedSpec, type ProductForm } from "../../web/src/admin/productPayload";
import { resolveWidgets, WIDGETS } from "../src/core/widgets";
import { PLAN_FEATURES } from "../src/core/plan";
import { LEGAL_TEMPLATES } from "../src/legal_templates";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const SHOP = "collect";
let issued = Date.now();
function signed(features: string[]): string {
  const state = { shop: SHOP, plan: "basic", expiresAt: Date.now() + 30 * 86_400_000, suspended: false, released: features.filter((f) => f === "collect_fields"), addons: [], features, issuedAt: ++issued };
  const body = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`;
}
const BASIC = resolveWidgets("basic", [], {}, {});

let s: TestServer;
let brandId = 0, qrId = 0, specId = 0, methodId = 0;
beforeAll(async () => {
  s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: SHOP, SA_CONTROL_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString() });
  expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed(BASIC) })).reason).toBe("applied");
  expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: (await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).aupVersion })).ok).toBe(true);
  const cat = (await s.call("adminListCategories", { apiKey: OWNER_KEY })).categories[0];
  brandId = (await s.call("adminUpsertBrand", { apiKey: OWNER_KEY, name: "QQ 音乐会员", subtitle: "", description: "", accent: "gold", isFeatured: 0, sortOrder: 0, categoryId: cat.id })).brandId;
  qrId = (s.db.query("SELECT id FROM payment_methods WHERE method_key = 'alipay' LIMIT 1").get() as { id: number }).id;
}, 60_000);
afterAll(async () => { await s?.stop(); });

const fields = [
  { key: "qq", label: "QQ 号", required: true, placeholder: "要充值的 QQ 号", secret: false },
  { key: "phone", label: "手机号", required: false, placeholder: "", secret: false },
];
const save = (f: object[] = fields) => s.call("adminSaveCollectMethod", { apiKey: OWNER_KEY, fields: f });
const form = (delivery: ProductForm["delivery"], collectMethodId = 0): ProductForm => ({ brandId, delivery, autoMethodId: 1, manualMethodId: 2, collectMethodId, paymentMethodIds: [qrId], mustRead: "", mustReadAck: false, maxPerOrder: 10, lowStockThreshold: 3 });
const loaded = (mode: string, ids: number[], flows: number[] = []): LoadedSpec => ({ spec: { id: 7, brandId, name: "x", description: "", intro: "", mustRead: "", priceYuan: 9, inventoryMode: mode, inventoryQty: 0, lowStockThreshold: 3, usdtRule: "global", fixedRate: null, isSellable: 1, isFeatured: 0, sortOrder: 0, upstreamCode: "", mustReadAck: 0, commissionStream: "goods", maxPerOrder: 10, allowCardAddOn: 0 }, paymentMethodIds: [], fulfillmentMethodIds: ids, automationFlowIds: flows });

describe("the widget", () => {
  test("ships unreleased, and a shop without it can't set it up", async () => {
    expect(WIDGETS.find((w) => w.key === "collect_fields")).toMatchObject({ tiers: [] });
    expect(PLAN_FEATURES.collect_fields).toMatchObject({ isNew: true, plan: "basic" });
    expect(BASIC).not.toContain("collect_fields");
    expect((await save()).reason).toStartWith("plan_locked");
    expect(s.db.query("SELECT 1 FROM fulfillment_methods WHERE required_fields_json != '[]'").get()).toBeNull();
  });
  test("ticked for 基础版 it is on that shop's list, and the shop may use it", async () => {
    expect(resolveWidgets("basic", [], { collect_fields: ["basic"] }, {})).toContain("collect_fields");
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed([...BASIC, "collect_fields"]) })).reason).toBe("applied");
    const r = await save();
    expect(r).toMatchObject({ ok: true, reason: "created" });
    methodId = r.methodId;
  });
});

describe("the method", () => {
  test("named after what it asks; the same fields use the same method, others a new one", async () => {
    const m = s.db.query("SELECT name, bound_instance_key k, is_active a, required_fields_json j FROM fulfillment_methods WHERE id = ?").get(methodId) as { name: string; k: string; a: number; j: string };
    expect(m).toMatchObject({ name: "填账号发货（QQ 号、手机号）", k: "", a: 1 });
    expect(JSON.parse(m.j)).toEqual([{ key: "qq", label: "QQ 号", placeholder: "要充值的 QQ 号", required: true, secret: false, multiline: false }, { key: "phone", label: "手机号", placeholder: "", required: false, secret: false, multiline: false }]);
    expect(await save()).toEqual({ ok: true, reason: "same", methodId });
    const other = await save([{ key: "telegram", label: "Telegram", required: true, placeholder: "", secret: false }]);
    expect(other.reason).toBe("created");
    expect(other.methodId).not.toBe(methodId);
  });
  test("bad lists are refused in plain words", async () => {
    expect((await save([{ label: " ", required: true, placeholder: "", secret: false }])).reason).toStartWith("field_label_invalid");
    expect((await save([{ label: "QQ", required: true, placeholder: "", secret: false }, { label: "QQ", required: true, placeholder: "", secret: false }])).reason).toStartWith("field_label_duplicate");
    expect((await save(Array.from({ length: 11 }, (_, i) => ({ label: `项${i}`, required: true, placeholder: "", secret: false })))).reason).toStartWith("too_many_fields");
    expect((await s.call("adminSaveCollectMethod", { apiKey: "wrong", fields })).ok).toBe(false);
  });
  test("a field asking for a password is encrypted even if nobody ticked 加密", async () => {
    const r = await save([{ label: "账号", required: true, placeholder: "", secret: false }, { label: "登录密码", required: true, placeholder: "", secret: false }, { label: "短信验证码", required: false, placeholder: "", secret: false }, { label: "Session Token", required: false, placeholder: "", secret: false }]);
    const j = JSON.parse((s.db.query("SELECT required_fields_json j FROM fulfillment_methods WHERE id = ?").get(r.methodId) as { j: string }).j) as { label: string; secret: boolean }[];
    expect(j.map((f) => [f.label, f.secret])).toEqual([["账号", false], ["登录密码", true], ["短信验证码", true], ["Session Token", true]]);
  });
  test("presets have keys the checks accept, and no two the same", async () => {
    expect(new Set(COLLECT_PRESETS.map((p) => p.key)).size).toBe(COLLECT_PRESETS.length);
    expect(COLLECT_PRESETS.map((p) => p.label)).toEqual(["手机号", "QQ 号", "微信号", "Telegram", "推特（X）", "邮箱账号"]);
    const r = await save(COLLECT_PRESETS.map((p) => ({ ...p, required: true, secret: false })));
    expect(r.ok).toBe(true);
    const j = JSON.parse((s.db.query("SELECT required_fields_json j FROM fulfillment_methods WHERE id = ?").get(r.methodId) as { j: string }).j) as { key: string }[];
    expect(j.map((f) => f.key)).toEqual(COLLECT_PRESETS.map((p) => p.key)); // kept as they are, not renamed f1, f2
  });
});

describe("the product page's payload", () => {
  test("collect: the method, no code stock, and the page knows it again when it opens the product", () => {
    const a = buildSpecSave({ name: "月卡", priceYuan: 15, isSellable: true }, form("collect", 33), null, 0);
    expect(a.spec.inventoryMode).toBe("unlimited");
    expect(a.fulfillmentMethodIds).toEqual([33]);
    expect(deliveryOf(loaded("unlimited", [33]), 1, 2, [33])).toBe("collect");
    expect(deliveryOf(loaded("unlimited", [2]), 1, 2, [33])).toBe("manual");
    expect(deliveryOf(loaded("pool", [33]), 1, 2, [33])).toBe("keep"); // codes and a form: made in the old editor, left alone
    expect(deliveryOf(loaded("unlimited", [33], [9]), 1, 2, [33])).toBe("keep"); // a flow of its own
    expect(deliveryOf(loaded("unlimited", [33, 2]), 1, 2, [33])).toBe("keep");
    // old callers (no list of collect methods) get what they got
    expect(deliveryOf(loaded("unlimited", [33]), 1, 2)).toBe("keep");
  });
  test("reads a method's fields; methods with an interface or a flow, or with nothing to fill, are not collect methods", () => {
    const base = { id: 1, boundInstanceKey: "", flowId: null as number | null, requiredFieldsJson: JSON.stringify(fields) };
    expect(collectFieldsOf(base)?.map((f) => f.key)).toEqual(["qq", "phone"]);
    expect(collectFieldsOf({ ...base, requiredFieldsJson: "[]" })).toBeNull();
    expect(collectFieldsOf({ ...base, requiredFieldsJson: "not json" })).toBeNull();
    expect(collectFieldsOf({ ...base, boundInstanceKey: "gpt" })).toBeNull();
    expect(collectFieldsOf({ ...base, flowId: 4 })).toBeNull();
  });
});

test("the shop privacy template says these accounts are collected, and what for (站长的同意, 2026-11-07)", () => {
  const privacy = LEGAL_TEMPLATES.privacy;
  expect(privacy.zh).toContain("手机号、QQ 号、微信号、Telegram 或推特账号，只用于办理该订单");
  expect(privacy.en).toContain("phone number, QQ, WeChat, Telegram or X account. It is used only to fulfil that order");
});

describe("the whole way", () => {
  let email = "", orderId = "";
  const buy = (specFields: Record<string, string>) => s.call("createOrder", { specId, fulfillmentOptionId: methodId, paymentOptionId: qrId, email, emailConfirm: email, lookupPassword: "lookup-1234", fields: specFields, paymentProof: "2026110722001234567890" });

  test("the shop asks for the account, and checkout shows it", async () => {
    const r = await s.call("adminSaveSpec", { apiKey: OWNER_KEY, ...buildSpecSave({ name: "月卡", priceYuan: 15, isSellable: true }, form("collect", methodId), null, 0) });
    expect(r.ok).toBe(true);
    specId = r.specId;
    const spec = (await s.call("getStorefront", {})).brands.flatMap((b: any) => b.specs).find((x: any) => x.id === specId);
    expect(spec.fulfillment).toHaveLength(1);
    expect(spec.fulfillment[0].name).toBe("填账号发货（QQ 号、手机号）");
    expect(spec.fulfillment[0].requiredFields.map((f: any) => [f.key, f.label, f.required])).toEqual([["qq", "QQ 号", true], ["phone", "手机号", false]]);
  });
  test("the required account must be there; the optional one need not", async () => {
    email = uniqueEmail();
    expect((await buy({})).reason).toBe("missing_qq");
    const r = await buy({ qq: "123456789" });
    expect(r.ok).toBe(true);
    orderId = r.order.id;
  });
  test("after payment it waits for the owner, who sees the account; no code is sent", async () => {
    const paid = await s.call("confirmPaid", { orderId, source: "admin", apiKey: OWNER_KEY });
    expect(paid.ok).toBe(true);
    const o = s.db.query("SELECT status, fulfillment_status f, fields_json j FROM orders WHERE id = ?").get(orderId) as { status: string; f: string; j: string };
    expect(o.status).toBe("已支付");
    expect(o.f).toBe("待人工");
    expect(JSON.parse(o.j)).toMatchObject({ qq: "123456789" });
    const detail = await s.call("adminGetOrderDetail", { apiKey: OWNER_KEY, orderId });
    expect(detail.customerFields).toEqual([{ key: "qq", label: "QQ 号", value: "123456789" }]); // under the name it was asked by; the empty optional one not at all
  });
  test("a field marked 加密 is not on the order page until 「查看」, which is recorded", async () => {
    const m = await save([{ key: "qq", label: "QQ 号", required: true, placeholder: "", secret: false }, { label: "登录密码", required: true, placeholder: "", secret: true }]);
    const r = await s.call("adminSaveSpec", { apiKey: OWNER_KEY, ...buildSpecSave({ name: "季卡", priceYuan: 40, isSellable: true }, form("collect", m.methodId), null, 1) });
    const key = (JSON.parse((s.db.query("SELECT required_fields_json j FROM fulfillment_methods WHERE id = ?").get(m.methodId) as { j: string }).j) as { key: string; secret: boolean }[]).find((f) => f.secret)!.key;
    const em = uniqueEmail();
    const o = await s.call("createOrder", { specId: r.specId, fulfillmentOptionId: m.methodId, paymentOptionId: qrId, email: em, emailConfirm: em, lookupPassword: "lookup-1234", fields: { qq: "555666", [key]: "pw-not-to-show" }, paymentProof: "2026110722001234567891" });
    expect(o.ok).toBe(true);
    const detail = await s.call("adminGetOrderDetail", { apiKey: OWNER_KEY, orderId: o.order.id });
    expect(detail.customerFields).toEqual([{ key: "qq", label: "QQ 号", value: "555666" }]);
    expect(JSON.stringify(detail)).not.toContain("pw-not-to-show");
    const seen = await s.call("adminRevealOrderFields", { apiKey: OWNER_KEY, orderId: o.order.id, reason: "人工办理" });
    expect(seen.fields[key]).toBe("pw-not-to-show");
  });
  test("a shop that loses the widget keeps selling what it has, and can't set up more", async () => {
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed(BASIC) })).reason).toBe("applied");
    expect((await save()).reason).toStartWith("plan_locked");
    const spec = (await s.call("getStorefront", {})).brands.flatMap((b: any) => b.specs).find((x: any) => x.id === specId);
    expect(spec.fulfillment[0].requiredFields).toHaveLength(2);
  });
});
