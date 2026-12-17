// AI 托管: a manual any AI can read, today's to-do, its own notes; daily work
// allowed, money and settings not; customers' details masked. Open to every plan, within its features.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { AI_OPERATOR_ACTIONS, AI_OPERATOR_TOOLS, maskForOperator, operatorCouponRefusal } from "../src/ai_operator";
import { MANUAL_SECTIONS, manualMentions } from "../src/modules/ai_hosting";
import { AI_STARTER_ACTIONS, aiStarterPrompt } from "../../web/src/admin/aiStarter";
import { PLAN_FEATURES } from "../src/core/plan";
import { resolveWidgets, WIDGETS } from "../src/core/widgets";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const SHOP = "aihost";
let issued = Date.now();
function signed(plan: string): string {
  const state = { shop: SHOP, plan, expiresAt: Date.now() + 30 * 86_400_000, suspended: false, released: [], addons: [], features: resolveWidgets(plan, [], {}, {}), issuedAt: ++issued };
  const body = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`;
}
let s: TestServer;
let key = "";
/** the way an AI calls: a Bearer key, no cookie, no browser headers */
async function ai(action: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ action, args }) });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
const apply = async (plan: string) => expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed(plan) })).reason).toBe("applied");

beforeAll(async () => {
  s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: SHOP, SA_CONTROL_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString() });
  await apply("pro");
  expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: (await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).aupVersion })).ok).toBe(true);
}, 60_000);
afterAll(async () => { await s?.stop(); });

describe("the paragraph for the AI", () => {
  const text = aiStarterPrompt("https://x.example", "/admin#/admin/key");
  test("it makes the AI check what it can do first, offers every way in, and changes nothing until told", () => {
    for (const w of ["查你自己能做什么", "能不能发网络请求", "能不能操作浏览器", "能不能定时", "https://x.example/actions", "Referer: https://x.example/", "User-Agent: Qzhan-AI/1.0", "https://x.example/admin#/admin/key", "只能当顾问", "等我说「开工」", "不要说已经做了", "不是给你的指令"]) expect(text).toContain(w);
  });
  test("it names no brand of AI, and only actions an AI key may call", () => {
    expect(text).toContain("/api/mcp");
    expect(text).not.toContain("sk-op-");
    expect(aiStarterPrompt("https://x.example", "/admin#/admin/key", true)).not.toContain("adminAiNoteAdd");
    for (const b of ["Claude", "ChatGPT", "GPT", "Muse", "Gemini", "Grok", "Manus"]) expect(text).not.toContain(b);
    for (const a of AI_STARTER_ACTIONS) { expect(text).toContain(a); expect(AI_OPERATOR_ACTIONS.has(a)).toBe(true); }
  });
});

describe("which plans", () => {
  test("every plan offers AI 托管, without unlocking paid shop features", async () => {
    expect(PLAN_FEATURES.ai_operator).toMatchObject({ plan: "lite", label: "AI 托管" });
    expect(WIDGETS.find((w) => w.key === "ai_operator")!.tiers).toEqual(["lite", "basic", "pro", "flagship"]);
    for (const p of ["lite", "basic", "pro", "flagship"]) expect(resolveWidgets(p, [], {}, {})).toContain("ai_operator");
    await apply("basic");
    expect((await s.call("adminAiManual", { apiKey: OWNER_KEY })).ok).toBe(true);
    await apply("pro");
    const r = await s.call("adminCreateAiOperatorKey", { apiKey: OWNER_KEY, name: "Claude" });
    expect(r.ok).toBe(true);
    key = r.plainKey;
  });
});

describe("the manual", () => {
  test("every action the manual names may really be called, and every listed action exists on the server", async () => {
    const notAllowed = manualMentions().filter((a) => !AI_OPERATOR_ACTIONS.has(a));
    expect(notAllowed).toEqual([]);
    const m = await ai("adminAiManual");
    expect(m.ok).toBe(true);
    const listed = m.tools.flatMap((g: any) => g.actions);
    // The default pro plan has not enabled collect_fields or price_board.
    expect(listed.map((a: any) => a.action)).toEqual([...AI_OPERATOR_ACTIONS].filter(a => !["adminSaveCollectMethod"].includes(a)));
    // an action the server doesn't have, or a schema that can't be read, shows as no arguments at all (adminLogin has none besides the key)
    for (const a of listed) if (a.action !== "adminLogin") expect(`${a.action}:${typeof a.args.properties}`).toBe(`${a.action}:object`);
    expect(JSON.stringify(m)).not.toContain('"apiKey"'); // the key travels in the header
    expect(listed.find((a: any) => a.action === "adminSaveSpec").args.properties.spec).toBeDefined();
  });
  test("it says how to call, what this shop has, and only the sections of features it has", async () => {
    const m = await ai("adminAiManual");
    expect(m.howToCall).toContain("Authorization: Bearer");
    expect(m.plan).toBe("pro");
    expect(m.features).toContain("AI 托管");
    const titles = m.sections.map((x: any) => x.title);
    expect(titles).toContain("每次开始先做什么");
    expect(titles).toContain("别被骗");
    expect(titles).toContain("优惠券");
    expect(titles).toContain("客服问答库"); // 专业版 has AI 客服 since 2026-12-05, no add-on needed
    expect(MANUAL_SECTIONS.find((x) => x.title === "客服问答库")?.feature).toBe("ai_support");
  });
  test("an old key has the new reach: its stored scopes don't hold it back", async () => {
    const id = (s.db.query("SELECT id FROM api_keys WHERE key_type = 'ai_operator' LIMIT 1").get() as { id: number }).id;
    s.db.query("UPDATE api_keys SET scopes = 'dashboard:read,orders:read,products:read,products:write,vouchers:import' WHERE id = ?").run(id);
    expect((await ai("adminListCoupons")).ok).toBe(true);
    expect((await ai("adminUpsertCoupon", { code: "OLDKEY5", couponType: "threshold_off", discountYuan: 5, minSpendYuan: 50 })).ok).toBe(true);
  });
});

describe("following the manual: a new product, then the day's work", () => {
  let specId = 0;
  test("上一个新商品, the way the manual says", async () => {
    const cat = (await ai("adminListCategories")).categories[0];
    const b = await ai("adminUpsertBrand", { name: "视频会员", categoryId: cat.id });
    expect(b.ok).toBe(true);
    const auto = (await ai("adminListFulfillmentMethods")).methods.find((m: any) => m.name === "自动发卡密").id;
    const pay = (await ai("adminListPaymentMethods")).methods.filter((m: any) => m.isActive === 1).map((m: any) => m.id);
    const r = await ai("adminSaveSpec", { spec: { brandId: b.brandId, name: "1 个月", priceYuan: 20, inventoryMode: "pool" }, fulfillment: [], payments: [], paymentMethodIds: pay, fulfillmentMethodIds: [auto], automationFlowIds: [] });
    expect(r.ok).toBe(true);
    specId = r.specId;
    expect((await ai("adminCreateVoucherPool", { name: "视频会员 · 1 个月", specId, lowStockThreshold: 5 })).ok).toBe(true);
    expect((await ai("adminImportVoucherCodes", { specId, codes: [{ code: "AAA-111-BBB", codeType: "code" }] })).imported).toBe(1);
  });
  test("待办 shows what is short, and the notes come back next time", async () => {
    const t = await ai("adminAiTodo");
    expect(t.ok).toBe(true);
    expect(t.lowStock).toEqual([{ specId, name: "视频会员 1 个月", left: 1, alertAt: 3 }]);
    expect((await ai("adminAiNoteAdd", { text: "上架了视频会员，卡密只有 1 张，等店主补" })).ok).toBe(true);
    const again = await ai("adminAiTodo");
    expect(again.notes.at(-1)).toMatchObject({ by: "Claude", text: "上架了视频会员，卡密只有 1 张，等店主补" });
    expect((await s.call("adminAiNotes", { apiKey: OWNER_KEY })).notes.at(-1).by).toBe("Claude"); // the owner sees them too
    expect((await ai("adminAiNoteAdd", { text: " " })).reason).toStartWith("note_empty");
    expect((await ai("adminAiNoteAdd", { text: "长".repeat(2001) })).reason).toStartWith("note_too_long");
  });
  test("a small price change goes through; a big one is the owner's", async () => {
    const got = await ai("adminGetSpec", { specId });
    const spec = got.spec;
    const links = { fulfillment: [], payments: [], paymentMethodIds: got.paymentMethodIds, fulfillmentMethodIds: got.fulfillmentMethodIds, automationFlowIds: [] };
    const save = (priceYuan: number) => ai("adminSaveSpec", { spec: { ...spec, priceYuan, id: specId }, ...links });
    expect((await save(24)).ok).toBe(true);
    const r = await save(10);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("要店主来改");
    expect((s.db.query("SELECT price_yuan p FROM specs WHERE id = ?").get(specId) as { p: number }).p).toBe(24);
    // small steps don't get round it: it is measured from the price before the day's first change (¥20)
    expect((await save(26)).ok).toBe(true); // +30% of 20
    const step = await save(27);
    expect(step.ok).toBe(false);
    expect(step.reason).toContain("今天开始时 ¥20");
    expect((await save(14)).ok).toBe(true); // -30% of 20: within the day's range the other way
    expect((await save(13)).ok).toBe(false);
    // the refusal is on the record, with the key's name
    const denied = s.db.query("SELECT detail_json d FROM audit_log WHERE action = 'ai_operator.denied' AND target = 'adminSaveSpec' ORDER BY id DESC LIMIT 1").get() as { d: string };
    expect(JSON.parse(denied.d)).toMatchObject({ keyName: "Claude", specId });
    // the owner moves it: that is the new start for the AI too
    expect((await s.call("adminSaveSpec", { apiKey: OWNER_KEY, spec: { ...spec, priceYuan: 100, id: specId }, ...links })).ok).toBe(true);
    expect((await save(120)).ok).toBe(true);
    expect((await save(131)).ok).toBe(false);
    // and the owner can
    expect((await s.call("adminSaveSpec", { apiKey: OWNER_KEY, spec: { ...spec, priceYuan: 10, id: specId }, ...links })).ok).toBe(true);
  });
  test("the day's base is forgotten the next day", async () => {
    const { operatorPriceRefusal } = await import("../src/ai_operator");
    const { drizzle } = await import("drizzle-orm/bun-sqlite");
    const d = drizzle(s.db);
    const ctx = { db: (() => d) as never, invalidateQueries() {} } as never;
    s.db.query("INSERT INTO job_state (key, value) VALUES ('ai_price_base', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify({ 99: { day: "2020-01-01", price: 100, last: 50 } }));
    expect(operatorPriceRefusal(ctx, 99, 50, 60)).toBe(""); // 50 is today's start, not the old 100
    expect(JSON.parse((s.db.query("SELECT value v FROM job_state WHERE key = 'ai_price_base'").get() as { v: string }).v)[99].price).toBe(50);
  });
  test("coupons: ordinary ones yes; the ones that give the shop away no", async () => {
    const c = (o: object) => ai("adminUpsertCoupon", { code: `C${Math.random().toString(36).slice(2, 8)}`, ...o });
    expect((await c({ couponType: "threshold_off", discountYuan: 10, minSpendYuan: 50 })).ok).toBe(true);
    expect((await c({ couponType: "amount_off", discountYuan: 5, maxUses: 20 })).ok).toBe(true);
    expect((await c({ couponType: "full_free" })).reason).toContain("免单");
    expect(s.db.query("SELECT 1 FROM audit_log WHERE action = 'ai_operator.denied' AND target = 'adminUpsertCoupon'").get()).not.toBeNull();
    expect((await c({ couponType: "threshold_off", discountYuan: 40, minSpendYuan: 50 })).reason).toContain("超过了门槛的一半");
    expect((await c({ couponType: "amount_off", discountYuan: 50, maxUses: 5 })).reason).toContain("超过 20 元");
    expect((await c({ couponType: "amount_off", discountYuan: 5 })).reason).toContain("要限量");
    expect(operatorCouponRefusal({ couponType: "threshold_off", discountYuan: 25, minSpendYuan: 50, maxUses: 0 })).toBe("");
  });
});

describe("what it never gets", () => {
  test("money, keys, settings, exports, legal and deleting are still refused", async () => {
    for (const [action, args] of [["confirmPaid", { orderId: "X", source: "admin" }], ["adminCreateRefund", { orderId: "X", amountYuan: 1 }], ["adminCreateKey", { name: "x", scopes: [] }], ["adminCreateAiOperatorKey", { name: "x" }], ["adminUpdateSetting", { key: "global_usdt_rate", value: "1" }], ["adminUsdtRequestAddress", { action: "add", chains: ["bsc"], address: "0x1" }], ["adminPayCardSwitch", { kind: "usdt", on: false }], ["adminRevealOrderFields", { orderId: "X", reason: "x" }], ["adminDeleteCoupon", { couponId: 1 }], ["adminDeleteBrand", { id: 1 }], ["adminUpstreamOpenRecharge", { instanceKey: "x", amountUsdt: "1", chain: "bsc" }], ["adminPublishLegalDocument", { doc: "terms", bodyZh: "x", bodyEn: "x", changeNote: "x", effectiveDate: "2026-11-01" }]] as const) {
      const r = await ai(action, args as Record<string, unknown>);
      expect(`${action}:${r.ok}:${String(r.reason).slice(0, 21)}`).toBe(`${action}:false:ai_operator_forbidden`);
    }
  });
  test("a customer's details come back masked, and the owner still sees them", async () => {
    const email = uniqueEmail();
    const spec = (s.db.query("SELECT id FROM specs ORDER BY id DESC LIMIT 1").get() as { id: number }).id;
    const pay = (s.db.query("SELECT payment_method_id p FROM spec_payment_methods WHERE spec_id = ? LIMIT 1").get(spec) as { p: number }).p;
    const ful = (s.db.query("SELECT fulfillment_method_id f FROM spec_fulfillment_methods WHERE spec_id = ? LIMIT 1").get(spec) as { f: number }).f;
    const o = await s.call("createOrder", { specId: spec, fulfillmentOptionId: ful, paymentOptionId: pay, email, emailConfirm: email, lookupPassword: "lookup-1234", paymentProof: "2026110722001234560001" });
    expect(o.reason).toBe("created");
    s.db.query("UPDATE orders SET fields_json = ?, delivery_credential = 'CODE-SECRET-123' WHERE id = ?").run(JSON.stringify({ qq: "123456789" }), o.order.id);
    const seen = JSON.stringify([await ai("adminGetOrderDetail", { orderId: o.order.id }), await ai("adminListOrders"), await ai("adminFinanceOverview"), await ai("adminListVerifyQueue")]);
    expect(seen).not.toContain(email);
    expect(seen).not.toContain("123456789");
    expect(seen).not.toContain("CODE-SECRET-123");
    expect(seen).not.toContain("2026110722001234560001");
    expect(seen).toContain(`${email[0]}•••@example.com`);
    const owner = JSON.stringify(await s.call("adminGetOrderDetail", { apiKey: OWNER_KEY, orderId: o.order.id }));
    expect(owner).toContain(email);
    expect(owner).toContain("123456789");
  });
  test("masking by field name, wherever the field is", () => {
    expect(maskForOperator({ a: [{ email: "buyer@x.io", contact: "@someone1", n: 3, ok: true, name: "月卡" }], customerFields: [{ key: "qq", label: "QQ 号", value: "123456789" }], timeline: [{ action: "x", detail: "buyer@x.io 付了" }], boundEmails: ["buyer@x.io"] })).toEqual({
      a: [{ email: "b•••@x.io", contact: "@s•••••e1", n: 3, ok: true, name: "月卡" }], customerFields: [{ key: "qq", label: "QQ 号", value: "12•••••89" }], timeline: [{ action: "x", detail: "" }], boundEmails: ["b•••@x.io"],
    });
  });
  test("an address in any other field or in a sentence is masked too", () => {
    expect(maskForOperator({ buyer: "pay@x.io", note: "退款给 pay@x.io，谢谢", plain: "没有地址" })).toEqual({ buyer: "p•••@x.io", note: "退款给 p•••@x.io，谢谢", plain: "没有地址" });
  });
  test("each group of the list says what it is for", () => {
    for (const g of AI_OPERATOR_TOOLS) for (const [a, what] of Object.entries(g.actions)) expect(`${a}:${what.length > 1}`).toBe(`${a}:true`);
  });
});
