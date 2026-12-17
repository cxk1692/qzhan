// 选品池: one product with several specs (each its own price / cost /
// stock), and 「手动发货」 behind sourced_manual_delivery_enabled: the customer fills the product's
// fields, the agent who sold it (or the owner) delivers by hand. Commission stays as before.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
const KEY_A = "sourced-agent-a-secret-01";
const KEY_B = "sourced-agent-b-secret-02";
const REF_A = "741", REF_B = "742";
let agentA = 0, agentB = 0;
const PASSWORD = "lookup-7788";

beforeAll(async () => {
  s = await startServer();
  agentA = Number(s.db.query("INSERT INTO agents (name, contact, ref_code, status, secret_hash, goods_rate_pct, created_at) VALUES ('选品合作伙伴A', '', ?, 'approved', ?, '8', ?)").run(REF_A, await Bun.password.hash(KEY_A), Date.now()).lastInsertRowid);
  agentB = Number(s.db.query("INSERT INTO agents (name, contact, ref_code, status, secret_hash, goods_rate_pct, created_at) VALUES ('选品合作伙伴B', '', ?, 'approved', ?, '8', ?)").run(REF_B, await Bun.password.hash(KEY_B), Date.now()).lastInsertRowid);
}, 60_000);
afterAll(async () => {
  await s?.stop();
});

const save = (args: Record<string, unknown>) => s.call("adminSaveSourcedProduct", { apiKey: OWNER_KEY, ...args });
const list = async () => (await s.call("adminListSourcedProducts", { apiKey: OWNER_KEY })) as any;
const shop = async (ref: string) => (await s.call("getStorefront", { agentRef: ref })).sourcedSpecs as any[];
const setSwitch = (v: "0" | "1") => s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "sourced_manual_delivery_enabled", value: v });
const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
const comms = (orderId: string) => s.db.query("SELECT agent_id, stream, base_cny, rate_pct, commission_cny, status FROM agent_commissions WHERE source_id = ?").all(orderId) as any[];
function addCodes(specId: number, n: number, tag: string) {
  for (let i = 0; i < n; i++) s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, ?, ?, ?, 'available', ?)").run(specId, `plain:${tag}-${i}`, `${tag}-${i}`, Date.now());
}
// the 办理方式 the agent shop offers first for a spec (any bound agent's shop lists the same), and its surcharge
const FIRST_FUL = new Map<number, { id: number; delta: number }>();
async function firstFul(specId: number): Promise<{ id: number; delta: number }> {
  if (!FIRST_FUL.has(specId)) {
    for (const ref of [REF_A, REF_B]) {
      const f = (await shop(ref)).find((x) => x.id === specId)?.fulfillment[0];
      if (f) { FIRST_FUL.set(specId, { id: f.id, delta: f.priceDeltaYuan }); break; }
    }
  }
  return FIRST_FUL.get(specId) ?? { id: 1, delta: 0 };
}
async function buy(specId: number, ref: string, fields: Record<string, string> = {}, email = uniqueEmail()) {
  const ful = await firstFul(specId);
  return s.call("createOrder", { specId, fulfillmentOptionId: ful.id, paymentOptionId: 1, email, emailConfirm: email, lookupPassword: PASSWORD, agentRef: ref, fields });
}
async function paid(specId: number, ref: string, fields: Record<string, string> = {}) {
  const email = uniqueEmail();
  const r = await buy(specId, ref, fields, email);
  expect(r.ok).toBe(true);
  const p = await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
  expect(p.ok).toBe(true);
  return { id: r.order.id as string, email };
}

describe("multi-spec sourced product (卡券自动发货)", () => {
  let productId = 0;
  let specIds: number[] = [];

  test("created with several specs at once, listed as one product", async () => {
    const r = await save({ name: "音乐会员卡", description: "多规格测试", deliveryMode: "voucher", platformCommissionRate: 20, specs: [
      { name: "月卡", priceYuan: 10, costYuan: 6.5 },
      { name: "季卡", priceYuan: 30, costYuan: 20 },
    ] });
    expect(r.ok).toBe(true);
    productId = r.productId;
    specIds = r.specIds;
    expect(specIds).toHaveLength(2);
    const p = (await list()).items.find((x: any) => x.id === productId);
    expect(p).toMatchObject({ name: "音乐会员卡", deliveryMode: "voucher", platformCommissionRate: "20", priceYuan: 10 });
    expect(p.specs.map((x: any) => [x.name, x.priceYuan, x.costYuan, x.inventoryMode, x.stock])).toEqual([["月卡", 10, 6.5, "pool", 0], ["季卡", 30, 20, "pool", 0]]);
    expect(s.db.query("SELECT sourced_product_id p, is_sourced i, is_sellable v FROM specs WHERE id = ?").get(specIds[1]!)).toEqual({ p: productId, i: 1, v: 0 });
  });

  test("bound to a partner per product; the partner shop shows one product with both specs; another partner sees nothing", async () => {
    expect((await s.call("adminBindSourcedProduct", { apiKey: OWNER_KEY, productId, agentIds: [agentA] })).bound).toBe(1);
    expect((s.db.query("SELECT COUNT(*) n FROM agent_sourced_products WHERE agent_id = ? AND commission_rate = '20'").get(agentA) as any).n).toBe(2);
    addCodes(specIds[0]!, 3, "MONTH");
    addCodes(specIds[1]!, 3, "QUARTER");
    const specs = await shop(REF_A);
    expect(specs.map((x) => [x.id, x.name, x.priceYuan, x.sourcedProductId, x.sourcedProductName, x.sourcedDelivery])).toEqual([
      [specIds[0], "月卡", 10, productId, "音乐会员卡", "voucher"],
      [specIds[1], "季卡", 30, productId, "音乐会员卡", "voucher"],
    ]);
    expect(await shop(REF_B)).toEqual([]);
    // never on the main storefront
    const main = await s.call("getStorefront", {});
    expect(main.brands.flatMap((b: any) => b.specs).some((x: any) => specIds.includes(x.id))).toBe(false);
  });

  test("each spec is ordered at its own price and delivered from its own codes", async () => {
    const q = await paid(specIds[1]!, REF_A);
    const o = order(q.id);
    const delta = (await firstFul(specIds[1]!)).delta;
    expect(o).toMatchObject({ status: "已交付", spec_name: "季卡", brand_name: "音乐会员卡", base_yuan: 30, payable_yuan: 30 + delta, is_sourced_order: 1, agent_id: agentA });
    expect(o.delivery_credential).toStartWith("QUARTER-");
    const m = await paid(specIds[0]!, REF_A);
    expect(order(m.id).payable_yuan).toBe(10 + (await firstFul(specIds[0]!)).delta);
    expect(order(m.id).delivery_credential).toStartWith("MONTH-");
    // the other agent cannot buy it
    expect((await buy(specIds[0]!, REF_B)).reason).toStartWith("sourced_not_bound");
  });

  test("commission is exactly as for a sourced product made the old way (one spec, same price and rate)", async () => {
    const old = await s.call("adminCreateSourcedProduct", { apiKey: OWNER_KEY, name: "老式单规格", priceYuan: 30, platformCommissionRate: 20 });
    expect(old.ok).toBe(true);
    expect((await s.call("adminBindSourcedProduct", { apiKey: OWNER_KEY, specId: old.specId, agentIds: [agentA] })).ok).toBe(true);
    addCodes(old.specId, 2, "OLD");
    const ref = await paid(old.specId, REF_A);
    const multi = s.db.query("SELECT id FROM orders WHERE spec_id = ? AND status = '已交付' LIMIT 1").get(specIds[1]!) as any;
    const shape = (rows: any[]) => rows.map(({ agent_id, stream, base_cny, rate_pct, commission_cny, status }) => ({ agent_id, stream, base_cny, rate_pct, commission_cny, status }));
    expect(shape(comms(multi.id))).toEqual(shape(comms(ref.id)));
    const pay = order(ref.id).payable_yuan;
    expect(comms(ref.id)).toEqual([{ agent_id: agentA, stream: "sourced", base_cny: pay.toFixed(2), rate_pct: "80", commission_cny: (pay * 0.8).toFixed(2), status: "accrued" }]);
  });

  test("editing: rename, new price, a new spec bound to the same partners, a spec removed", async () => {
    const r = await save({ id: productId, name: "音乐会员", description: "改过", deliveryMode: "voucher", platformCommissionRate: 20, specs: [
      { id: specIds[0], name: "月卡", priceYuan: 12 },
      { name: "年卡", priceYuan: 100, costYuan: 70 },
    ], removeSpecIds: [specIds[1]] });
    expect(r.ok).toBe(true);
    const p = (await list()).items.find((x: any) => x.id === productId);
    expect(p.name).toBe("音乐会员");
    expect(p.specs.map((x: any) => [x.name, x.priceYuan])).toEqual([["月卡", 12], ["年卡", 100]]);
    const yearId = r.specIds[1];
    expect(s.db.query("SELECT agent_id a, commission_rate r, status st FROM agent_sourced_products WHERE spec_id = ?").all(yearId)).toEqual([{ a: agentA, r: "20", st: "active" }]);
    expect((s.db.query("SELECT COUNT(*) n FROM agent_sourced_products WHERE spec_id = ?").get(specIds[1]!) as any).n).toBe(0);
    expect((await shop(REF_A)).filter((x) => x.sourcedProductId === productId).map((x) => x.name)).toEqual(["月卡", "年卡"]);
    // the removed spec's paid order is untouched
    expect((s.db.query("SELECT COUNT(*) n FROM orders WHERE spec_id = ? AND status = '已交付'").get(specIds[1]!) as any).n).toBe(1);
    // a product keeps at least one spec; a spec of another product cannot be edited here
    expect((await save({ id: productId, name: "音乐会员", deliveryMode: "voucher", specs: [{ id: specIds[0], name: "月卡", priceYuan: 12 }], removeSpecIds: [specIds[0]] })).reason).toStartWith("spec_conflict");
    expect((await save({ id: productId, name: "音乐会员", deliveryMode: "voucher", specs: [{ id: 1, name: "x", priceYuan: 1 }] })).reason).toStartWith("spec_not_in_product");
  });
});

describe("手动发货", () => {
  let productId = 0;
  let unlimitedSpec = 0, stockSpec = 0;
  let orderA = "";

  test("switch off (default): no manual option", async () => {
    expect((s.db.query("SELECT value FROM settings WHERE key = 'sourced_manual_delivery_enabled'").get() as any).value).toBe("0");
    expect((await list()).manualEnabled).toBe(false);
    const r = await save({ name: "代开会员", deliveryMode: "manual", specs: [{ name: "一个月", priceYuan: 15 }] });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("manual_delivery_off");
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "sourced_manual_delivery_enabled", value: "2" })).reason).toStartWith("setting_invalid");
  });

  test("switch on: a manual product with customer fields and two specs", async () => {
    expect((await setSwitch("1")).ok).toBe(true);
    expect((await list()).manualEnabled).toBe(true);
    const r = await save({ name: "音乐会员代开", description: "填账号，人工开通", deliveryMode: "manual", platformCommissionRate: 15,
      fields: [
        { label: "音乐账号", type: "account", required: true, placeholder: "手机号或邮箱" },
        { label: "账号密码", type: "account", required: true, secret: true },
        { label: "主页链接", type: "link", required: false },
        { label: "联系方式", type: "contact", required: false },
      ],
      specs: [{ name: "一个月", priceYuan: 15, costYuan: 9 }, { name: "一年", priceYuan: 150, stock: 5 }] });
    expect(r.ok).toBe(true);
    productId = r.productId;
    [unlimitedSpec, stockSpec] = r.specIds;
    const p = (await list()).items.find((x: any) => x.id === productId);
    expect(p.fields.map((f: any) => [f.key, f.label, f.type, f.required, f.secret])).toEqual([["f1", "音乐账号", "account", true, false], ["f2", "账号密码", "account", true, true], ["f3", "主页链接", "link", false, false], ["f4", "联系方式", "contact", false, false]]);
    expect(p.specs.map((x: any) => [x.inventoryMode, x.stock])).toEqual([["unlimited", null], ["manual", 5]]);
    expect((await s.call("adminBindSourcedProduct", { apiKey: OWNER_KEY, productId, agentIds: [agentA] })).ok).toBe(true);
    const specs = (await shop(REF_A)).filter((x) => x.sourcedProductId === productId);
    expect(specs.map((x) => x.name)).toEqual(["一个月", "一年"]);
    expect(specs[0].sourcedDelivery).toBe("manual");
    expect(specs[0].fulfillment).toHaveLength(1);
    expect(specs[0].fulfillment[0].name).toBe("人工发货");
    expect(specs[0].fulfillment[0].priceDeltaYuan).toBe(0);
    expect(specs[0].fulfillment[0].requiredFields.map((f: any) => [f.key, f.required, f.secret, f.type])).toEqual([["f1", true, false, "account"], ["f2", true, true, "account"], ["f3", false, false, "link"], ["f4", false, false, "contact"]]);
  });

  test("checkout refuses without the required fields, and a bad link", async () => {
    expect((await buy(stockSpec, REF_A, { f2: "pw" })).reason).toBe("missing_f1");
    expect((await buy(stockSpec, REF_A, { f1: "13800000000" })).reason).toBe("missing_f2");
    expect((await buy(stockSpec, REF_A, { f1: "13800000000", f2: "pw", f3: "not a link" })).reason).toStartWith("field_invalid");
    // only the 人工发货 option (the first one) is accepted
    const email = uniqueEmail();
    const other = (await shop(REF_A)).find((x) => x.id === stockSpec).fulfillment[0].id === 3 ? 2 : 3;
    expect((await s.call("createOrder", { specId: stockSpec, fulfillmentOptionId: other, paymentOptionId: 1, email, emailConfirm: email, lookupPassword: PASSWORD, agentRef: REF_A, fields: { f1: "a", f2: "b" } })).reason).toBe("bad_option");
  });

  test("paid: waits in the selling partner's 待手动发货 list with the fields; secret fields only on 查看", async () => {
    const o = await paid(stockSpec, REF_A, { f1: "13800000000", f2: "MyPass#1", f3: "https://music.example.com/u/1", login_info: "ignored" });
    orderA = o.id;
    const row = order(orderA);
    expect(row).toMatchObject({ status: "已支付", fulfillment_status: "待人工", fulfillment_name: "人工发货", fulfillment_instance_key: "sourced-manual", payable_yuan: 150, delta_yuan: 0, is_sourced_order: 1, agent_id: agentA, delivery_credential: null });
    expect(JSON.parse(row.fields_json)).toEqual({ f1: "13800000000", f2: "[已加密]", f3: "https://music.example.com/u/1" });
    expect(row.secret_fields_enc).not.toBe("");
    const l = await s.call("agentListSourcedManualOrders", { secretKey: KEY_A });
    expect(l.ok).toBe(true);
    const item = l.pending.find((x: any) => x.orderId === orderA);
    expect(item).toMatchObject({ productName: "音乐会员代开", specName: "一年", payableYuan: 150, canDeliver: true, overdue: false });
    expect(item.email).not.toBe(o.email); // masked for the agent
    expect(item.fields.map((f: any) => [f.label, f.value, f.secret])).toEqual([["音乐账号", "13800000000", false], ["账号密码", "[已加密]", true], ["主页链接", "https://music.example.com/u/1", false]]);
    const rev = await s.call("agentRevealSourcedOrderFields", { secretKey: KEY_A, orderId: orderA });
    expect(rev.fields.f2).toBe("MyPass#1");
    expect((s.db.query("SELECT operator_type t FROM audit_log WHERE action = 'order.secret_fields_viewed' AND target = ?").get(orderA) as any).t).toBe("agent");
    // the owner sees it too, with the full email
    const adm = await s.call("adminListSourcedManualOrders", { apiKey: OWNER_KEY });
    expect(adm.pending.find((x: any) => x.orderId === orderA)).toMatchObject({ email: o.email, agentName: "选品合作伙伴A", canDeliver: true });
  });

  test("a partner of another shop can neither see nor deliver it", async () => {
    const l = await s.call("agentListSourcedManualOrders", { secretKey: KEY_B });
    expect(l.pending).toEqual([]);
    expect((await s.call("agentDeliverSourcedOrder", { secretKey: KEY_B, orderId: orderA, content: "hack" })).reason).toStartWith("not_yours");
    expect((await s.call("agentRevealSourcedOrderFields", { secretKey: KEY_B, orderId: orderA })).reason).toStartWith("not_yours");
    expect(order(orderA).status).toBe("已支付");
    // and a normal (voucher) order is not a manual one
    const v = s.db.query("SELECT id FROM orders WHERE agent_id = ? AND status = '已交付' LIMIT 1").get(agentA) as any;
    expect((await s.call("agentDeliverSourcedOrder", { secretKey: KEY_A, orderId: v.id, content: "x" })).reason).toStartWith("not_manual_sourced");
  });

  test("the partner delivers: 已交付, delivery email, order lookup shows the content, stock goes down, audited", async () => {
    expect((await s.call("agentDeliverSourcedOrder", { secretKey: KEY_A, orderId: orderA, content: "   " })).reason).toStartWith("content_required");
    const before = (s.db.query("SELECT inventory_qty q FROM specs WHERE id = ?").get(stockSpec) as any).q;
    const r = await s.call("agentDeliverSourcedOrder", { secretKey: KEY_A, orderId: orderA, content: "已为 13800000000 开通一年会员", note: "到期日 2027-10-27" });
    expect(r).toEqual({ ok: true, reason: "delivered" });
    const row = order(orderA);
    expect(row.status).toBe("已交付");
    expect(row.delivery_credential).toBe("已为 13800000000 开通一年会员\n\n备注：到期日 2027-10-27");
    expect(row.delivery_credential_type).toBe("text");
    expect(row.secret_fields_enc).toBe("");
    expect(row.delivered_at).toBeGreaterThan(0);
    expect((s.db.query("SELECT inventory_qty q FROM specs WHERE id = ?").get(stockSpec) as any).q).toBe(before - 1);
    expect((s.db.query("SELECT COUNT(*) n FROM email_logs WHERE order_ref = ? AND template_key = 'order_delivered'").get(orderA) as any).n).toBe(1);
    const lk = await s.call("lookupOrders", { email: row.email, lookupPassword: PASSWORD });
    expect(lk.orders[0]).toMatchObject({ id: orderA, status: "已交付", deliveryCredential: row.delivery_credential, deliveryCredentialType: "text" });
    const a = s.db.query("SELECT operator_type t, operator_id i FROM audit_log WHERE action = 'order.sourced_manual_delivered' AND target = ?").get(orderA) as any;
    expect(a).toEqual({ t: "agent", i: String(agentA) });
    expect((await s.call("agentDeliverSourcedOrder", { secretKey: KEY_A, orderId: orderA, content: "again" })).reason).toStartWith("already_delivered");
    const l = await s.call("agentListSourcedManualOrders", { secretKey: KEY_A });
    expect(l.pending.some((x: any) => x.orderId === orderA)).toBe(false);
    expect(l.delivered.find((x: any) => x.orderId === orderA).delivery).toBe(row.delivery_credential);
  });

  test("commission of a manual order is the same sourced cut as always (accrued at payment)", async () => {
    expect(comms(orderA)).toEqual([{ agent_id: agentA, stream: "sourced", base_cny: "150.00", rate_pct: "85", commission_cny: "127.50", status: "accrued" }]);
  });

  test("the owner can deliver too (note only)", async () => {
    const o = await paid(unlimitedSpec, REF_A, { f1: "user@example.com", f2: "x" });
    const r = await s.call("adminDeliverSourcedOrder", { apiKey: OWNER_KEY, orderId: o.id, note: "已开通，请查收" });
    expect(r.ok).toBe(true);
    expect(order(o.id)).toMatchObject({ status: "已交付", delivery_credential: "已开通，请查收" });
    expect((s.db.query("SELECT operator_type t FROM audit_log WHERE action = 'order.sourced_manual_delivered' AND target = ?").get(o.id) as any).t).toBe("owner");
  });

  test("switch off again: manual products leave the shop and checkout; no new manual products", async () => {
    expect((await setSwitch("0")).ok).toBe(true);
    expect((await shop(REF_A)).some((x) => x.sourcedProductId === productId)).toBe(false);
    expect((await buy(unlimitedSpec, REF_A, { f1: "a", f2: "b" })).reason).toBe("not_sellable");
    expect((await save({ name: "另一个", deliveryMode: "manual", specs: [{ name: "x", priceYuan: 1 }] })).reason).toStartWith("manual_delivery_off");
    // voucher products are unaffected
    expect((await shop(REF_A)).some((x) => x.sourcedDelivery === "voucher")).toBe(true);
  });
});

test("an older single-spec sourced product becomes a one-spec product at start, and keeps selling", async () => {
  const brand = (s.db.query("SELECT id FROM brands WHERE name = '合作选品池'").get() as any).id;
  const specId = Number(s.db.query("INSERT INTO specs (brand_id, name, description, price_yuan, inventory_mode, is_sellable, is_sourced, sourced_commission_rate) VALUES (?, '旧选品', '旧描述', 25, 'pool', 0, 1, '12')").run(brand, ).lastInsertRowid);
  s.db.query("INSERT INTO spec_fulfillment_methods (spec_id, fulfillment_method_id, sort_order) VALUES (?, 1, 1)").run(specId);
  s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (?, 1, 1)").run(specId);
  s.db.query("INSERT INTO agent_sourced_products (agent_id, spec_id, commission_rate, status, created_at) VALUES (?, ?, '12', 'active', ?)").run(agentB, specId, Date.now());
  s.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const s2 = await startServer({}, join(s.dir, "app.db"));
  try {
    const p = s2.db.query("SELECT p.id, p.name, p.description, p.delivery_mode m, p.platform_commission_rate r FROM specs s JOIN sourced_products p ON p.id = s.sourced_product_id WHERE s.id = ?").get(specId) as any;
    expect(p).toMatchObject({ name: "旧选品", description: "旧描述", m: "voucher", r: "12" });
    const items = (await s2.call("adminListSourcedProducts", { apiKey: OWNER_KEY })).items;
    expect(items.find((x: any) => x.id === p.id).specs.map((x: any) => x.id)).toEqual([specId]);
    const specs = (await s2.call("getStorefront", { agentRef: REF_B })).sourcedSpecs;
    expect(specs.map((x: any) => [x.id, x.sourcedProductName])).toEqual([[specId, "旧选品"]]);
  } finally {
    await s2.stop();
  }
}, 60_000);
