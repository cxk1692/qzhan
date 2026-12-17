// 一页上架商品 (后台重整第 4 步, 2026-11-02). A hosted shop has 「自动发卡密」「人工发货」 and a first category from its
// first start (and an older shop on its next one); the page's payload keeps every field it does not show; a code product
// made the way the page makes it (existing actions, so every server rule applies) sells and delivers its code.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSpecSave, deliveryOf, keepForm, pastedCodes, putCodes, type CodeCalls, type LoadedSpec } from "../../web/src/admin/productPayload";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => {
  s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "products" });
  const plan = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
  expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: plan.aupVersion })).ok).toBe(true);
}, 60_000);
afterAll(async () => { await s?.stop(); });

const methods = () => s.db.query("SELECT id, name FROM fulfillment_methods WHERE name IN ('自动发卡密', '人工发货') ORDER BY sort_order").all() as { id: number; name: string }[];

describe("一页上架商品", () => {
  test("a hosted shop starts with 自动发卡密, 人工发货 and the category 全部商品; a restart adds nothing twice", async () => {
    expect(methods().map((m) => m.name)).toEqual(["自动发卡密", "人工发货"]);
    expect((s.db.query("SELECT name FROM categories").all() as { name: string }[]).map((c) => c.name)).toEqual(["全部商品"]);
    // the same database started again (an older shop on its next start)
    const dir = mkdtempSync(join(tmpdir(), "products-restart-"));
    s.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    copyFileSync(join(s.dir, "app.db"), join(dir, "app.db"));
    const copy = new Database(join(dir, "app.db"));
    copy.query("DELETE FROM fulfillment_methods WHERE name = '人工发货'").run(); // and one the owner deleted comes back once
    copy.close();
    const again = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "products" }, join(dir, "app.db"));
    try {
      expect((again.db.query("SELECT COUNT(*) n FROM fulfillment_methods WHERE name = '自动发卡密'").get() as { n: number }).n).toBe(1);
      expect((again.db.query("SELECT COUNT(*) n FROM fulfillment_methods WHERE name = '人工发货'").get() as { n: number }).n).toBe(1);
      expect((again.db.query("SELECT COUNT(*) n FROM categories").get() as { n: number }).n).toBe(1);
    } finally { await again.stop(); }
  }, 60_000);

  test("editing an old spec keeps every field the page does not show", () => {
    const loaded: LoadedSpec = {
      spec: { id: 7, brandId: 3, name: "旧名", description: "介绍", intro: "简介", mustRead: "旧须知", priceYuan: 99, inventoryMode: "manual", inventoryQty: 12, lowStockThreshold: 4,
        usdtRule: "fixed", fixedRate: "7.3", isSellable: 1, isFeatured: 1, sortOrder: 5, upstreamCode: "UP-1", mustReadAck: 0, commissionStream: "gpt_topup", maxPerOrder: 3, allowCardAddOn: 1 },
      paymentMethodIds: [11, 12], fulfillmentMethodIds: [21], automationFlowIds: [31],
    };
    const keep = buildSpecSave({ id: 7, name: "新名", priceYuan: 88, isSellable: true }, { brandId: 3, delivery: deliveryOf(loaded, 1, 2), autoMethodId: 1, manualMethodId: 2, paymentMethodIds: null, mustRead: "新须知", mustReadAck: true, maxPerOrder: 3, lowStockThreshold: 4 }, loaded, 0);
    expect(deliveryOf(loaded, 1, 2)).toBe("keep"); // a flow and a delivery method of its own: the page leaves them alone
    expect(keep.spec).toMatchObject({ id: 7, name: "新名", priceYuan: 88, description: "介绍", intro: "简介", inventoryMode: "manual", inventoryQty: 12, usdtRule: "fixed", fixedRate: "7.3", isFeatured: 1, sortOrder: 5, upstreamCode: "UP-1", commissionStream: "gpt_topup", maxPerOrder: 3, allowCardAddOn: 1, mustRead: "新须知", mustReadAck: 1 });
    expect(keep).toMatchObject({ paymentMethodIds: [11, 12], fulfillmentMethodIds: [21], automationFlowIds: [31], fulfillment: [], payments: [] });
    const codes = buildSpecSave({ id: 7, name: "新名", priceYuan: 88, isSellable: true }, { brandId: 3, delivery: "codes", autoMethodId: 1, manualMethodId: 2, paymentMethodIds: [11], mustRead: "", mustReadAck: false, maxPerOrder: 3, lowStockThreshold: 4 }, loaded, 0);
    expect(codes.spec.inventoryMode).toBe("pool"); // sent literally: the 轻量版 check reads it before the defaults
    expect(codes).toMatchObject({ fulfillmentMethodIds: [1], paymentMethodIds: [11] });
    expect(pastedCodes("A-1\n\n A-2 \nA-1\n")).toEqual({ codes: [{ code: "A-1", codeType: "code" }, { code: "A-2", codeType: "code" }], duplicates: 1, longText: false });
    // read the way 卡密库存 reads a paste (voucherParsing): 「账号 密码」 and links keep their kind
    expect(pastedCodes("me@x.com pass1\nhttps://x.test/r/1").codes).toEqual([{ code: "me@x.com\tpass1", codeType: "account" }, { code: "https://x.test/r/1", codeType: "link" }]);
    expect(pastedCodes("第一行说明\n第二行说明")).toMatchObject({ codes: [{ codeType: "text" }], longText: true });
    // the list's 在卖 switch: only isSellable changes
    const off = buildSpecSave({ id: 7, name: "旧名", priceYuan: 99, isSellable: false }, keepForm(loaded), loaded, 0);
    expect(off.spec).toMatchObject({ ...loaded.spec, isSellable: 0 });
    expect(off).toMatchObject({ paymentMethodIds: [11, 12], fulfillmentMethodIds: [21], automationFlowIds: [31] });
  });

  test("a code product made the page's way: sells, and the paid order gets its code", async () => {
    const cat = (await s.call("adminListCategories", { apiKey: OWNER_KEY })).categories[0];
    const brand = await s.call("adminUpsertBrand", { apiKey: OWNER_KEY, name: "测试会员", subtitle: "", description: "", accent: "gold", isFeatured: 0, sortOrder: 0, categoryId: cat.id });
    expect(brand.ok).toBe(true);
    const [auto, manual] = methods();
    const alipay = (await s.call("adminListPaymentMethods", { apiKey: OWNER_KEY })).methods.find((m: { methodKey: string; isActive: number }) => m.methodKey === "alipay" && m.isActive === 1);
    const save = await s.call("adminSaveSpec", { apiKey: OWNER_KEY, ...buildSpecSave({ name: "1 个月", priceYuan: 30, isSellable: true }, { brandId: brand.brandId, delivery: "codes", autoMethodId: auto!.id, manualMethodId: manual!.id, paymentMethodIds: [alipay.id], mustRead: "", mustReadAck: false, maxPerOrder: 10, lowStockThreshold: 3 }, null, 0) });
    expect(save.ok).toBe(true);
    const calls: CodeCalls = { createPool: (a) => s.call("adminCreateVoucherPool", { apiKey: OWNER_KEY, ...a }), importCodes: (a) => s.call("adminImportVoucherCodes", { apiKey: OWNER_KEY, ...a }) };
    const imp = await putCodes(calls, save.specId, "测试会员 · 1 个月", 3, pastedCodes("CODE-AAA\nCODE-BBB\nCODE-AAA").codes);
    expect(imp).toMatchObject({ ok: true, imported: 2 });
    // the spec has its 卡密库存, so the 卡密库存 page lists it with its count; a second save makes no second one
    expect((await putCodes(calls, save.specId, "测试会员 · 1 个月", 3, [])).ok).toBe(true);
    const pools = (await s.call("adminListVoucherPools", { apiKey: OWNER_KEY })).pools.filter((p: { specId: number }) => p.specId === save.specId);
    expect(pools.map((p: { availableCount: number }) => p.availableCount)).toEqual([2]);
    const email = uniqueEmail();
    const order = await s.call("createOrder", { specId: save.specId, fulfillmentOptionId: auto!.id, paymentOptionId: alipay.id, email, emailConfirm: email, lookupPassword: "lookup-1234", paymentProof: "JYM_B_2026110200001" });
    expect(order.ok).toBe(true);
    expect((await s.call("confirmPaid", { orderId: order.order.id, source: "admin", apiKey: OWNER_KEY })).ok).toBe(true);
    const row = s.db.query("SELECT status, delivery_credential c FROM orders WHERE id = ?").get(order.order.id) as { status: string; c: string };
    expect(row.status).toBe("已交付");
    expect(["CODE-AAA", "CODE-BBB"]).toContain(row.c);
    // 允许加购开卡 (aiqq.io) survives the page: adminGetSpec returns it and the 在卖 switch saves it back
    s.db.query("UPDATE specs SET allow_card_add_on = 1 WHERE id = ?").run(save.specId);
    const got = await s.call("adminGetSpec", { apiKey: OWNER_KEY, specId: save.specId });
    expect(got.spec.allowCardAddOn).toBe(1);
    const loaded: LoadedSpec = { spec: got.spec, paymentMethodIds: got.paymentMethodIds, fulfillmentMethodIds: got.fulfillmentMethodIds, automationFlowIds: got.automationFlowIds };
    expect((await s.call("adminSaveSpec", { apiKey: OWNER_KEY, ...buildSpecSave({ id: save.specId, name: "1 个月", priceYuan: 30, isSellable: false }, keepForm(loaded), loaded, 0) })).ok).toBe(true);
    expect(s.db.query("SELECT allow_card_add_on a, is_sellable s, inventory_mode m FROM specs WHERE id = ?").get(save.specId)).toEqual({ a: 1, s: 0, m: "pool" });
  });

  test("发信额度: a hosted shop at its daily allowance holds the delivery email; the order is still delivered", async () => {
    const cat = (await s.call("adminListCategories", { apiKey: OWNER_KEY })).categories[0];
    const brand = await s.call("adminUpsertBrand", { apiKey: OWNER_KEY, name: "额度测试", subtitle: "", description: "", accent: "gold", isFeatured: 0, sortOrder: 0, categoryId: cat.id });
    const [auto, manual] = methods();
    const alipay = (await s.call("adminListPaymentMethods", { apiKey: OWNER_KEY })).methods.find((m: { methodKey: string; isActive: number }) => m.methodKey === "alipay" && m.isActive === 1);
    const save = await s.call("adminSaveSpec", { apiKey: OWNER_KEY, ...buildSpecSave({ name: "日卡", priceYuan: 5, isSellable: true }, { brandId: brand.brandId, delivery: "codes", autoMethodId: auto!.id, manualMethodId: manual!.id, paymentMethodIds: [alipay.id], mustRead: "", mustReadAck: false, maxPerOrder: 10, lowStockThreshold: 3 }, null, 0) });
    await s.call("adminImportVoucherCodes", { apiKey: OWNER_KEY, specId: save.specId, codes: [{ code: "CAP-1", codeType: "code" }] });
    // 300 emails already today (the default allowance with no state from the 总控台)
    const ins = s.db.query("INSERT INTO email_logs (recipient, template_key, instance_key, subject, body, status, error, order_ref, created_at) VALUES ('x@shop.example', 't', 'email-mock-main', 's', '', '已发', '', 'X', ?)");
    const have = (s.db.query("SELECT COUNT(*) n FROM email_logs WHERE status != '跳过' AND created_at >= ?").get(Date.parse(`${new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)}T00:00:00+08:00`)) as { n: number }).n;
    for (let i = have; i < 300; i++) ins.run(Date.now());
    const email = uniqueEmail();
    const order = await s.call("createOrder", { specId: save.specId, fulfillmentOptionId: auto!.id, paymentOptionId: alipay.id, email, emailConfirm: email, lookupPassword: "lookup-1234", paymentProof: "JYM_B_2026110200077" });
    expect((await s.call("confirmPaid", { orderId: order.order.id, source: "admin", apiKey: OWNER_KEY })).ok).toBe(true);
    expect((s.db.query("SELECT status FROM orders WHERE id = ?").get(order.order.id) as { status: string }).status).toBe("已交付");
    const mail = s.db.query("SELECT status, error FROM email_logs WHERE order_ref = ? ORDER BY id DESC LIMIT 1").get(order.order.id) as { status: string; error: string };
    expect(mail.status).toBe("跳过");
    expect(mail.error).toStartWith("daily_cap: 今天的发信额度（300 封）已用完");
    s.db.query("DELETE FROM email_logs WHERE order_ref = 'X'").run();
  });

  // 全局核对第 11 条 (2026-11-05): with no plan state a shop counts as 基础版 (轻量版 is no longer sold), so its limits do not apply
  test("no plan state yet = 基础版: an 11th spec and a non-code product are both fine", async () => {
    const cat = (await s.call("adminListCategories", { apiKey: OWNER_KEY })).categories[0];
    const brand = await s.call("adminUpsertBrand", { apiKey: OWNER_KEY, name: "批量", subtitle: "", description: "", accent: "gold", isFeatured: 0, sortOrder: 0, categoryId: cat.id });
    const [auto, manual] = methods();
    const form = { brandId: brand.brandId, delivery: "codes" as const, autoMethodId: auto!.id, manualMethodId: manual!.id, paymentMethodIds: [] as number[], mustRead: "", mustReadAck: false, maxPerOrder: 10, lowStockThreshold: 3 };
    const have = (s.db.query("SELECT COUNT(*) n FROM specs WHERE is_sourced = 0").get() as { n: number }).n;
    for (let i = have; i < 10; i++) expect((await s.call("adminSaveSpec", { apiKey: OWNER_KEY, ...buildSpecSave({ name: `规格 ${i}`, priceYuan: 10, isSellable: true }, form, null, i) })).ok).toBe(true);
    const eleventh = await (await s.raw("adminSaveSpec", { apiKey: OWNER_KEY, ...buildSpecSave({ name: "第 11 个", priceYuan: 10, isSellable: true }, form, null, 11) })).text();
    expect(eleventh).not.toContain("plan_limit");
    expect(JSON.parse(eleventh).data.ok).toBe(true);
    const notCodes = await (await s.raw("adminSaveSpec", { apiKey: OWNER_KEY, ...buildSpecSave({ name: "人工的", priceYuan: 10, isSellable: true }, { ...form, delivery: "manual" }, null, 12) })).text();
    expect(notCodes).not.toContain("plan_locked");
  });
});
