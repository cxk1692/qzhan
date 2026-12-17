// 货源平台 › 开始用、用在哪些商品.
// A hosted shop, a fake 总控台 that passes one supplier address and relays the calls to a fake supplier speaking the ProdSeller protocol.
// The owner starts the platform (a real look with the key), picks the supplier's goods, and uses them for a product: in its 卡密库存 with
// 快没了自动补, or bought for every paid order. One platform per product; a purchase in doubt pins the pool; nothing else is touched.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { Database } from "bun:sqlite";
import { hostedJobsOn } from "../src/core/hosted";
import { resolveWidgets } from "../src/core/widgets";
import { buildSpecSave, deliveryOf, type LoadedSpec, type ProductForm } from "../../web/src/admin/productPayload";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const SHOP = "bind1";
const URL_A = "https://supplier-a.example/v1";
const URL_B = "https://supplier-b.example/v1";
const GOOD_KEY = "their-key-0123456789";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
let issued = Date.now();
const signed = (extra: Record<string, unknown> = {}) => { const body = Buffer.from(JSON.stringify({ shop: SHOP, plan: "pro", expiresAt: Date.now() + 30 * 86_400_000, suspended: false, released: [], addons: [], features: resolveWidgets("pro", [], {}, {}), upstreamHosts: ["supplier-a.example"], upstreamDenied: [], issuedAt: ++issued, ...extra })).toString("base64url"); return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`; };

// the supplier behind the relay
const supplier = { orders: [] as { productId: string; quantity: number; idem: string }[], noMoney: false, n: 0, lost: false, slowMs: 0 };
const PRODUCTS = [
  { id: "P1", name: "奈飞月卡", price: 5, currency: "USD", stock: 50, requiresEmailActivation: false },
  { id: "P2", name: "要邮箱激活的", price: 1, currency: "USD", stock: 9, requiresEmailActivation: true },
];
function supply(url: string, method: string, headers: Record<string, string>, body: string | undefined): { status: number; body: string } {
  if (headers["x-api-key"] !== GOOD_KEY) return { status: 401, body: "{}" };
  const path = new URL(url).pathname.replace(/^\/v1/, "");
  if (method === "GET" && path === "/products") return { status: 200, body: JSON.stringify({ products: PRODUCTS }) };
  const one = path.match(/^\/products\/(.+)$/);
  if (method === "GET" && one) { const p = PRODUCTS.find((x) => x.id === decodeURIComponent(one[1]!)); return p ? { status: 200, body: JSON.stringify(p) } : { status: 404, body: "{}" }; }
  if (method === "POST" && path === "/orders") {
    if (supplier.noMoney) return { status: 402, body: "{}" };
    const b = JSON.parse(body ?? "{}") as { productId: string; quantity: number };
    const idem = headers["idempotency-key"] ?? "";
    const seen = supplier.orders.find((o) => o.idem === idem);
    const keys = Array.from({ length: b.quantity }, (_, i) => `SUP-${idem}-${i}`);
    if (!seen) supplier.orders.push({ productId: b.productId, quantity: b.quantity, idem });
    return { status: 200, body: JSON.stringify({ deliveredKeys: keys }) };
  }
  return { status: 404, body: "{}" };
}

let s: TestServer;
let control: ReturnType<typeof Bun.serve>;
const relayed: string[] = [];
const call = (action: string, args: Record<string, unknown> = {}) => s.call(action, { apiKey: OWNER_KEY, ...args });
const saveInstance = async (name: string, baseUrl: string, apiKey: string, extra: Record<string, unknown> = {}) => call("adminUpsertInstance", { name, type: "prodseller", mode: "mock", baseUrl, authType: "none", envRef: "", timeoutSec: 10, retryCount: 0, configJson: "{}", notes: "", capabilities: {}, secrets: { api_key: apiKey, api_secret: "", clear: [] }, ...extra });
const instanceRow = (key: string) => s.db.query("SELECT id, mode, enabled FROM api_instances WHERE key = ?").get(key) as { id: number; mode: string; enabled: number };
const specRow = (id: number) => s.db.query("SELECT inventory_mode m, upstream_code u FROM specs WHERE id = ?").get(id) as { m: string; u: string };
const methodOf = (specId: number) => s.db.query("SELECT f.name, f.bound_instance_key k FROM spec_fulfillment_methods l JOIN fulfillment_methods f ON f.id = l.fulfillment_method_id WHERE l.spec_id = ?").all(specId) as { name: string; k: string }[];
const poolOf = (specId: number) => s.db.query("SELECT id, provider_key k, provider_product_id p, auto_restock a, low_stock_threshold t, restock_quantity q FROM voucher_pools WHERE spec_id = ?").get(specId) as { id: number; k: string; p: string; a: number; t: number; q: number } | null;
const codesOf = (specId: number) => (s.db.query("SELECT COUNT(*) n FROM voucher_codes WHERE status = 'available' AND (spec_id = ? OR pool_id IN (SELECT id FROM voucher_pools WHERE spec_id = ?))").get(specId, specId) as { n: number }).n;
let brandId = 0;
async function newSpec(name: string, delivery: "manual" | "codes" = "manual"): Promise<number> {
  const method = (s.db.query("SELECT id FROM fulfillment_methods WHERE name = ?").get(delivery === "codes" ? "自动发卡密" : "人工发货") as { id: number }).id;
  const pay = (s.db.query("SELECT id FROM payment_methods WHERE method_key = 'alipay' AND is_active = 1").get() as { id: number }).id;
  const r = await call("adminSaveSpec", { spec: { brandId, name, description: "", intro: "", mustRead: "", priceYuan: 60, inventoryMode: delivery === "codes" ? "pool" : "unlimited", inventoryQty: 0, lowStockThreshold: 3, usdtRule: "global", fixedRate: null, isSellable: 1, isFeatured: 0, sortOrder: 0, upstreamCode: "", mustReadAck: 0, commissionStream: "goods", maxPerOrder: 10, allowCardAddOn: 0 }, fulfillment: [], payments: [], paymentMethodIds: [pay], fulfillmentMethodIds: [method], automationFlowIds: [] });
  expect(r.ok).toBe(true);
  return r.specId;
}
async function buy(specId: number): Promise<string> {
  const pay = (s.db.query("SELECT id FROM payment_methods WHERE method_key = 'alipay' AND is_active = 1").get() as { id: number }).id;
  const method = (s.db.query("SELECT fulfillment_method_id id FROM spec_fulfillment_methods WHERE spec_id = ?").get(specId) as { id: number }).id;
  const email = uniqueEmail();
  const order = await s.call("createOrder", { specId, fulfillmentOptionId: method, paymentOptionId: pay, email, emailConfirm: email, lookupPassword: "lookup-1234", paymentProof: `JYM_${Date.now()}${Math.floor(Math.random() * 1e6)}` });
  expect(order.order?.id ?? order.reason).toStartWith(order.order ? "" : "x");
  expect((await s.call("confirmPaid", { orderId: order.order.id, source: "admin", apiKey: OWNER_KEY })).ok).toBe(true);
  return order.order.id;
}
let keyA = "", keyB = "";

beforeAll(async () => {
  control = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => {
    const path = new URL(req.url).pathname;
    const body = (await req.json()) as { url: string; method: string; headers: Record<string, string>; body?: string };
    if (path.startsWith("/upstream-relay/")) {
      relayed.push(`${body.method} ${body.url}`);
      if (!body.url.startsWith(URL_A)) return Response.json({ ok: false, sent: false, reason: "upstream_not_passed: 这个地址没通过" });
      if (supplier.slowMs && body.method === "POST") await Bun.sleep(supplier.slowMs);
      const answer = supply(body.url, body.method, body.headers ?? {}, body.body);
      // 第 10 次核对 J: the supplier sold it, but its answer never came back through the relay
      if (supplier.lost && body.method === "POST") return Response.json({ ok: false, sent: true, reason: "upstream_timeout: 对方没回答" });
      return Response.json({ ok: true, ...answer });
    }
    return Response.json({ ok: true });
  } });
  s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: SHOP, SA_CONTROL_URL: `http://127.0.0.1:${control.port}`, SA_CONTROL_TOKEN: "shop-token-0123", SA_CONTROL_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString() });
  expect((await call("adminApplyPlanState", { signed: signed() })).reason).toBe("applied");
  expect((await call("adminAcceptAup", { version: (await call("adminPlanStatus")).aupVersion })).ok).toBe(true);
  const cat = (await call("adminListCategories")).categories[0];
  brandId = (await call("adminUpsertBrand", { name: "奈飞", subtitle: "", description: "", accent: "gold", isFeatured: 0, sortOrder: 0, categoryId: cat.id })).brandId;
}, 60_000);
afterAll(async () => { await s?.stop(); control?.stop(true); });

describe("开始用", () => {
  test("an address the operator hasn't passed can't start, and can't be used for anything", async () => {
    const r = await saveInstance("别家B", URL_B, GOOD_KEY);
    expect(r.reason).toStartWith("pending_review");
    keyB = r.key;
    expect((await call("adminSupplyStart", { key: keyB })).reason).toStartWith("upstream_pending");
    expect(instanceRow(keyB)).toMatchObject({ mode: "mock", enabled: 0 });
    const b = await call("adminSupplyBindings");
    expect(b.platforms.find((p: { key: string }) => p.key === keyB)).toMatchObject({ ready: false, review: "pending" });
    const spec = await newSpec("B 的商品");
    expect((await call("adminSupplyBind", { key: keyB, specId: spec, mode: "pool", productId: "P1" })).reason).toStartWith("upstream_pending");
    expect(relayed.some((x) => x.includes("supplier-b"))).toBe(false);
  });
  test("a real look with the key: a wrong key stays off; the right one is 正式 and on in one click", async () => {
    const r = await saveInstance("别家A", URL_A, "wrong-key-0123456789");
    keyA = r.key;
    expect(instanceRow(keyA)).toMatchObject({ mode: "mock", enabled: 0 });
    const bad = await call("adminSupplyStart", { key: keyA });
    expect(bad.ok).toBe(false);
    expect(bad.reason).toContain("钥匙不对");
    expect(instanceRow(keyA)).toMatchObject({ mode: "mock", enabled: 0 });
    expect((await saveInstance("别家A", URL_A, GOOD_KEY, { id: instanceRow(keyA).id, key: keyA })).ok).toBe(true);
    const ok = await call("adminSupplyStart", { key: keyA });
    expect(ok).toMatchObject({ ok: true, products: 2 });
    expect(instanceRow(keyA)).toMatchObject({ mode: "live", enabled: 1 });
    expect((await call("adminSupplyBindings")).platforms.find((p: { key: string }) => p.key === keyA)).toMatchObject({ ready: true, review: "approved" });
    // and the 卡密库存 page can choose it
    expect((await call("adminListSupplySources")).sources.map((x: { key: string }) => x.key)).toContain(keyA);
  });
  test("the supplier's goods to pick from, with price and stock; one it can't deliver by itself is marked", async () => {
    const r = await call("adminSupplyCatalog", { key: keyA });
    expect(r.ok).toBe(true);
    expect(r.products).toEqual([
      { id: "P1", name: "奈飞月卡", price: 5, currency: "USD", stock: 50, auto: true },
      { id: "P2", name: "要邮箱激活的", price: 1, currency: "USD", stock: 9, auto: false },
    ]);
    expect((await call("adminSupplyCatalog", { key: keyB })).ok).toBe(false);
  });
});

describe("用在哪些商品", () => {
  let poolSpec = 0, orderSpec = 0;
  test("卡密库存: a product gets its 卡密库存 and 快没了自动补; the next restock run buys the first batch", async () => {
    poolSpec = await newSpec("月卡（库存）");
    const r = await call("adminSupplyBind", { key: keyA, specId: poolSpec, mode: "pool", productId: "P1", lowStockThreshold: 5, restockQuantity: 10 });
    expect(r).toMatchObject({ ok: true, queued: true });
    expect(specRow(poolSpec).m).toBe("pool");
    expect(methodOf(poolSpec)).toEqual([{ name: "自动发卡密", k: "" }]);
    expect(poolOf(poolSpec)).toMatchObject({ k: keyA, p: "P1", a: 1, t: 5, q: 10 });
    const before = supplier.orders.length;
    expect((await call("adminProcessRestockTasks")).done).toBe(1);
    expect(supplier.orders.slice(before)).toEqual([{ productId: "P1", quantity: 10, idem: expect.stringMatching(/^restock-\d+$/) }]);
    expect(codesOf(poolSpec)).toBe(10);
    const b = (await call("adminSupplyBindings")).specs.find((x: { specId: number }) => x.specId === poolSpec);
    expect(b).toMatchObject({ available: 10, other: "", binding: { instanceKey: keyA, mode: "pool", productId: "P1", autoRestock: true, lowStockThreshold: 5, restockQuantity: 10 } });
    // a customer gets one of them
    const id = await buy(poolSpec);
    expect((s.db.query("SELECT delivery_credential c FROM orders WHERE id = ?").get(id) as { c: string }).c).toStartWith("SUP-restock-");
  }, 30_000);
  test("每单直接买: the product is bought from the platform for every paid order, once", async () => {
    orderSpec = await newSpec("月卡（现买）");
    expect((await call("adminSupplyBind", { key: keyA, specId: orderSpec, mode: "order", productId: "P1" })).ok).toBe(true);
    expect(specRow(orderSpec)).toEqual({ m: "unlimited", u: "P1" });
    expect(methodOf(orderSpec)).toEqual([{ name: "自动发货", k: keyA }]);
    const before = supplier.orders.length;
    const id = await buy(orderSpec);
    const o = s.db.query("SELECT status, delivery_credential c FROM orders WHERE id = ?").get(id) as { status: string; c: string };
    expect(o.status).toBe("已交付");
    expect(o.c).toStartWith("SUP-");
    expect(supplier.orders.slice(before)).toEqual([{ productId: "P1", quantity: 1, idem: expect.any(String) }]);
    expect((await call("adminSupplyBindings")).specs.find((x: { specId: number }) => x.specId === orderSpec).binding).toMatchObject({ instanceKey: keyA, mode: "order", productId: "P1" });
  }, 30_000);
  test("商品页: a 每单从货源平台买 product shows as such and stays bound when saved again; a new one starts as 人工发货 until bound", async () => {
    // what ProductsPage reads (loadSpec) and sends (buildSpecSave) for delivery 「每单从货源平台买」
    const load = async (id: number): Promise<LoadedSpec> => {
      const r = await call("adminGetSpec", { specId: id });
      return { spec: { ...r.spec, fixedRate: r.spec.fixedRate ?? null, upstreamCode: r.spec.upstreamCode ?? "" }, paymentMethodIds: r.paymentMethodIds, fulfillmentMethodIds: r.fulfillmentMethodIds, automationFlowIds: r.automationFlowIds };
    };
    const ids = (s.db.query("SELECT id FROM fulfillment_methods WHERE name IN ('自动发卡密', '人工发货') ORDER BY name = '人工发货'").all() as { id: number }[]).map((m) => m.id);
    const supplyIds = (s.db.query("SELECT id FROM fulfillment_methods WHERE bound_instance_key = ?").all(keyA) as { id: number }[]).map((m) => m.id);
    const form: ProductForm = { brandId, delivery: "supply", autoMethodId: ids[0]!, manualMethodId: ids[1]!, paymentMethodIds: null, mustRead: "", mustReadAck: false, maxPerOrder: 10, lowStockThreshold: 3, upstreamCode: "" };
    const loaded = await load(orderSpec);
    expect(deliveryOf(loaded, ids[0]!, ids[1]!, [], supplyIds)).toBe("supply");
    expect((await call("adminSaveSpec", buildSpecSave({ id: orderSpec, name: "月卡（现买）", priceYuan: 66, isSellable: true }, form, loaded, 0))).ok).toBe(true);
    expect(specRow(orderSpec)).toEqual({ m: "unlimited", u: "P1" });
    expect(methodOf(orderSpec)).toEqual([{ name: "自动发货", k: keyA }]);
    const fresh = buildSpecSave({ name: "季卡（现买）", priceYuan: 150, isSellable: true }, form, null, 1);
    expect(fresh.spec).toMatchObject({ inventoryMode: "unlimited", upstreamCode: "" });
    expect(fresh.fulfillmentMethodIds).toEqual([ids[1]!]);
  });
  test("每单直接买 waits while the 卡密库存 still has codes (they'd be stranded)", async () => {
    const r = await call("adminSupplyBind", { key: keyA, specId: poolSpec, mode: "order", productId: "P1" });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("codes_left");
    expect(specRow(poolSpec).m).toBe("pool");
  });
  test("a purchase in doubt keeps the pool on its platform and product; settled, it can change", async () => {
    s.db.query("INSERT INTO restock_tasks (spec_id, pool_id, product_id, qty, status, created_at) VALUES (?, ?, 'P1', 10, 'unknown', ?)").run(poolSpec, poolOf(poolSpec)!.id, Date.now());
    const r = await call("adminSupplyBind", { key: keyA, specId: poolSpec, mode: "pool", productId: "P9" });
    expect(r.reason).toStartWith("restock_unknown");
    expect((await call("adminSupplyBind", { key: keyA, specId: poolSpec, mode: "off" })).reason).toStartWith("restock_unknown");
    // the same platform and product with other numbers is fine
    expect((await call("adminSupplyBind", { key: keyA, specId: poolSpec, mode: "pool", productId: "P1", lowStockThreshold: 3, restockQuantity: 20 })).ok).toBe(true);
    s.db.query("UPDATE restock_tasks SET status = 'failed' WHERE spec_id = ? AND status = 'unknown'").run(poolSpec);
    expect((await call("adminSupplyBind", { key: keyA, specId: poolSpec, mode: "pool", productId: "P9" })).ok).toBe(true);
  });
  test("取消: the pool stops buying and keeps its codes; 每单直接买 goes back to 人工发货", async () => {
    expect((await call("adminSupplyBind", { key: keyB, specId: poolSpec, mode: "off" })).reason).toStartWith("not_bound");
    expect((s.db.query("SELECT COUNT(*) n FROM restock_tasks WHERE spec_id = ? AND status = 'pending'").get(poolSpec) as { n: number }).n).toBe(1); // queued by the P9 change, not sent
    expect((await call("adminSupplyBind", { key: keyA, specId: poolSpec, mode: "off" })).reason).toBe("off_pool");
    expect(poolOf(poolSpec)).toMatchObject({ k: "", a: 0 });
    expect((s.db.query("SELECT COUNT(*) n FROM restock_tasks WHERE spec_id = ? AND status = 'pending'").get(poolSpec) as { n: number }).n).toBe(0);
    expect(codesOf(poolSpec)).toBe(9);
    expect(specRow(poolSpec).m).toBe("pool");
    expect((await call("adminSupplyBind", { key: keyA, specId: orderSpec, mode: "off" })).reason).toBe("off_manual");
    expect(methodOf(orderSpec)).toEqual([{ name: "人工发货", k: "" }]);
    expect(specRow(orderSpec).u).toBe("");
    const b = (await call("adminSupplyBindings")).specs;
    expect(b.find((x: { specId: number }) => x.specId === poolSpec).binding).toBeNull();
    expect(b.find((x: { specId: number }) => x.specId === orderSpec).binding).toBeNull();
  });
  test("a product delivered another way (发货流程) is left alone; nothing without a product picked", async () => {
    const spec = await newSpec("走流程的");
    expect((await call("adminSupplyBind", { key: keyA, specId: spec, mode: "pool", productId: "" })).reason).toStartWith("no_product");
    s.db.query("INSERT INTO spec_automations (spec_id, flow_id, attach_order, failure_policy) VALUES (?, 1, 0, 'manual')").run(spec);
    expect((await call("adminSupplyBind", { key: keyA, specId: spec, mode: "pool", productId: "P1" })).reason).toStartWith("not_here");
    expect(specRow(spec).m).toBe("unlimited");
  });
  test("立即补一批: bought now, or told plainly why not (nothing was taken when the supplier said no money)", async () => {
    const spec = await newSpec("现在就进");
    expect((await call("adminSupplyBind", { key: keyA, specId: spec, mode: "pool", productId: "P1", lowStockThreshold: 1, restockQuantity: 4 })).ok).toBe(true);
    s.db.query("DELETE FROM restock_tasks WHERE spec_id = ?").run(spec); // the queued first batch: this test buys by hand
    supplier.noMoney = true;
    const no = await call("adminTriggerRestock", { specId: spec, runNow: true });
    expect(no.ok).toBe(false);
    expect(no.reason).toContain("余额不够");
    expect(codesOf(spec)).toBe(0);
    supplier.noMoney = false;
    expect(await call("adminTriggerRestock", { specId: spec, runNow: true })).toMatchObject({ ok: true, bought: true });
    expect(codesOf(spec)).toBe(4);
  }, 30_000);
  test("a shop without the 数字货源平台 widget can't start or bind (what it has stays readable)", async () => {
    const features = resolveWidgets("pro", [], {}, {}).filter((f: string) => f !== "inst_prodseller");
    expect((await call("adminApplyPlanState", { signed: signed({ features }) })).reason).toBe("applied");
    for (const [a, extra] of [["adminSupplyBind", { key: keyA, specId: 1, mode: "off" }], ["adminSupplyStart", { key: keyA }]] as const) {
      const r = await s.raw(a, { apiKey: OWNER_KEY, ...extra });
      expect(JSON.stringify(await r.json())).toContain("plan_locked");
    }
    expect((await call("adminSupplyBindings")).ok).toBe(true);
    expect((await call("adminApplyPlanState", { signed: signed() })).reason).toBe("applied");
  });
});

test("a hosted shop always runs the restock job (its owner has no 定时任务 page); aiqq.io keeps its own switch", () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE jobs (key TEXT, enabled INTEGER)");
  db.exec("INSERT INTO jobs VALUES ('restock-run', 0), ('order-watchdog', 0)");
  const before = process.env.SA_HOSTED_SHOP;
  delete process.env.SA_HOSTED_SHOP;
  expect(hostedJobsOn(db, ["restock-run"])).toBe(0);
  process.env.SA_HOSTED_SHOP = "1";
  expect(hostedJobsOn(db, ["restock-run"])).toBe(1);
  expect(hostedJobsOn(db, ["restock-run"])).toBe(0);
  if (before === undefined) delete process.env.SA_HOSTED_SHOP; else process.env.SA_HOSTED_SHOP = before;
  expect(db.query("SELECT key, enabled FROM jobs ORDER BY key").all()).toEqual([{ key: "order-watchdog", enabled: 0 }, { key: "restock-run", enabled: 1 }]);
});

// 第 10 次核对 J (2026-11-11): a platform an owner brought only "speaks the ProdSeller protocol"; whether it knows our order number (and gives
// back the same batch when asked again) we can't tell. A batch whose outcome is unclear is never bought again by itself there: the owner
// checks the supplier and says 对方没扣钱 / 对方扣了钱 (adminSettleRestockTask). And one statement makes a task, so two clicks buy once.
describe("第 10 次核对 J: a batch in doubt on a platform an owner brought", () => {
  const posts = () => relayed.filter((x) => x.startsWith("POST ") && x.endsWith("/orders")).length;
  const task = (id: number) => s.db.query("SELECT status, attempts, last_error e FROM restock_tasks WHERE id = ?").get(id) as { status: string; attempts: number; e: string };
  const todo = (id: number) => s.db.query("SELECT detail, resolved_at r FROM anomalies WHERE kind = 'restock_unknown' AND instance_key = ?").get(`restock:${id}`) as { detail: string; r: number | null } | null;
  test("not bought again by itself (the restock run, 现在进一批, changing the product all wait); 对方没扣钱 lets it go on", async () => {
    const spec = await newSpec("结果不明的");
    expect((await call("adminSupplyBind", { key: keyA, specId: spec, mode: "pool", productId: "P1", lowStockThreshold: 1, restockQuantity: 3 })).ok).toBe(true);
    const t = (s.db.query("SELECT id FROM restock_tasks WHERE spec_id = ? AND status = 'pending'").get(spec) as { id: number }).id;
    supplier.lost = true;
    const before = posts();
    await call("adminProcessRestockTasks");
    supplier.lost = false;
    expect(posts()).toBe(before + 1);
    expect(task(t)).toMatchObject({ status: "unknown", attempts: 1 });
    // the restock run comes round again: nothing is sent (it used to ask again up to 3 times with the same number)
    for (let i = 0; i < 3; i++) expect((await call("adminProcessRestockTasks")).processed).toBe(0);
    expect(posts()).toBe(before + 1);
    expect(task(t).status).toBe("unknown");
    // the owner is told, plainly, that nothing more is bought until they check
    expect(todo(t)).toMatchObject({ r: null, detail: expect.stringContaining("不会自己再买") });
    const doubt = { taskId: t, qty: 3, again: false, why: expect.any(String) };
    expect((await call("adminSupplyBindings")).specs.find((x: { specId: number }) => x.specId === spec).doubt).toMatchObject(doubt);
    const pool = (await call("adminListVoucherPools")).pools.find((p: { specId: number }) => p.specId === spec);
    expect(pool.doubt).toMatchObject(doubt);
    // 现在进一批 and a change of the pool's product are refused while it is in doubt
    const now = await call("adminTriggerRestock", { specId: spec, runNow: true });
    expect([now.ok, now.reason]).toEqual([false, expect.stringMatching(/^restock_unknown/)]);
    const moved = await call("adminUpdateVoucherPool", { id: pool.id, name: pool.name, specId: spec, lowStockThreshold: 1, restockQuantity: 3, autoRestock: 1, providerKey: keyA, providerProductId: "P9" });
    expect([moved.ok, moved.reason]).toEqual([false, expect.stringMatching(/^restock_unknown/)]);
    expect(posts()).toBe(before + 1);
    // the owner looked: there is no such order there
    const r = await call("adminSettleRestockTask", { taskId: t, outcome: "not_charged" });
    expect(r.ok).toBe(true);
    expect(task(t)).toMatchObject({ status: "failed", e: expect.stringContaining("owner_checked_not_charged") });
    expect(todo(t)!.r).not.toBeNull();
    expect((await call("adminSupplyBindings")).specs.find((x: { specId: number }) => x.specId === spec).doubt).toBeNull();
    expect((await call("adminSettleRestockTask", { taskId: t, outcome: "charged" })).reason).toStartWith("not_in_doubt");
    expect(s.db.query("SELECT 1 FROM audit_log WHERE action = 'restock_tasks.settled' AND target = ?").get(`spec:${spec}`)).not.toBeNull();
    // and restocking goes on
    expect(await call("adminTriggerRestock", { specId: spec, runNow: true })).toMatchObject({ ok: true, bought: true });
    expect(posts()).toBe(before + 2);
    expect(codesOf(spec)).toBe(3);
  }, 30_000);
  test("对方扣了钱: the batch counts as bought (its codes are imported by hand); nothing is bought for it", async () => {
    const spec = await newSpec("扣了钱的");
    expect((await call("adminSupplyBind", { key: keyA, specId: spec, mode: "pool", productId: "P1", lowStockThreshold: 1, restockQuantity: 2 })).ok).toBe(true);
    const t = (s.db.query("SELECT id FROM restock_tasks WHERE spec_id = ? AND status = 'pending'").get(spec) as { id: number }).id;
    s.db.query("UPDATE restock_tasks SET status = 'unknown', attempts = 1, last_error = 'interrupted' WHERE id = ?").run(t);
    const before = posts();
    expect((await call("adminSettleRestockTask", { taskId: t, outcome: "charged" })).ok).toBe(true);
    expect(task(t).status).toBe("done");
    expect(posts()).toBe(before);
    // a pending one is not "in doubt": nothing to settle
    const t2 = (s.db.query("INSERT INTO restock_tasks (spec_id, pool_id, product_id, qty, status, created_at) VALUES (?, ?, 'P1', 2, 'pending', ?)").run(spec, poolOf(spec)!.id, Date.now()).lastInsertRowid) as number;
    expect((await call("adminSettleRestockTask", { taskId: Number(t2), outcome: "not_charged" })).reason).toStartWith("not_in_doubt");
    s.db.query("DELETE FROM restock_tasks WHERE id = ?").run(t2);
  });
  test("现在进一批 clicked several times while the supplier is slow: one task, one purchase", async () => {
    const spec = await newSpec("连点的");
    expect((await call("adminSupplyBind", { key: keyA, specId: spec, mode: "pool", productId: "P1", lowStockThreshold: 1, restockQuantity: 2 })).ok).toBe(true);
    s.db.query("DELETE FROM restock_tasks WHERE spec_id = ?").run(spec);
    const before = posts();
    supplier.slowMs = 1500;
    const rs = await Promise.all(Array.from({ length: 6 }, () => call("adminTriggerRestock", { specId: spec, runNow: true }))).finally(() => { supplier.slowMs = 0; });
    expect(rs.filter((r) => r.bought)).toHaveLength(1);
    expect(rs.filter((r) => r.reason === "already_pending")).toHaveLength(5);
    expect((s.db.query("SELECT COUNT(*) n FROM restock_tasks WHERE spec_id = ?").get(spec) as { n: number }).n).toBe(1);
    expect(posts()).toBe(before + 1);
    expect(codesOf(spec)).toBe(2);
  }, 30_000);
});

// 第 9 次核对 E (2026-11-11): a delivery step is claimed before its upstream is called. Two runs reaching the same step at once (the order's
// own run, the 2-hour watchdog, the owner's 「重试这一步」) used to call the upstream twice; a platform that doesn't know our order number
// would sell twice. One that is cut off in the middle becomes 结果未知 for the owner.
describe("第 9 次核对 E: one call to the upstream per step", () => {
  const posts = () => relayed.filter((x) => x.startsWith("POST ") && x.endsWith("/orders")).length;
  const stepOf = (orderId: string) => s.db.query("SELECT id, status, attempt_count n, result_json j, last_error e FROM fulfillment_steps WHERE order_id = ? AND status != '已作废'").get(orderId) as { id: string; status: string; n: number; j: string; e: string };
  test("「重试这一步」 twice at once while the platform is slow: it is asked once, the order is delivered once", async () => {
    const spec = await newSpec("现买重试");
    expect((await call("adminSupplyBind", { key: keyA, specId: spec, mode: "order", productId: "P1" })).ok).toBe(true);
    supplier.noMoney = true;
    const id = await buy(spec);
    supplier.noMoney = false;
    expect(stepOf(id).status).toBe("failed");
    const before = posts();
    supplier.slowMs = 1500;
    const retry = () => call("adminIntervene", { orderId: id, stepId: stepOf(id).id, scope: "fulfillment", action: "retry_step", reason: "对方充好钱了", secondConfirm: true });
    await Promise.all([retry(), retry(), retry()]).finally(() => { supplier.slowMs = 0; });
    expect(posts()).toBe(before + 1);
    expect(stepOf(id)).toMatchObject({ status: "success", n: 2 });
    expect((s.db.query("SELECT status FROM orders WHERE id = ?").get(id) as { status: string }).status).toBe("已交付");
  }, 30_000);
  test("a step cut off while sending (a restart): after 10 minutes the poller makes it 结果未知 for the owner and sends nothing", async () => {
    const spec = await newSpec("现买中断");
    expect((await call("adminSupplyBind", { key: keyA, specId: spec, mode: "order", productId: "P1" })).ok).toBe(true);
    supplier.noMoney = true;
    const id = await buy(spec);
    supplier.noMoney = false;
    const st = stepOf(id);
    // what a claim left behind when the process stopped in the middle of the call
    s.db.query("UPDATE fulfillment_steps SET status = '处理中', attempt_count = attempt_count + 1, result_json = ? WHERE id = ?").run(JSON.stringify({ outcome: "sending", at: Date.now() }), st.id);
    const before = posts();
    await call("adminPollFulfillment");
    expect(stepOf(id).status).toBe("处理中"); // still being sent: left alone
    s.db.query("UPDATE fulfillment_steps SET result_json = ? WHERE id = ?").run(JSON.stringify({ outcome: "sending", at: Date.now() - 11 * 60_000 }), st.id);
    await call("adminPollFulfillment");
    expect(stepOf(id)).toMatchObject({ status: "结果未知", e: expect.stringContaining("interrupted") });
    expect(posts()).toBe(before);
    expect(s.db.query("SELECT 1 FROM anomalies WHERE kind = 'fulfillment_unknown' AND order_id = ? AND resolved_at IS NULL").get(id)).not.toBeNull();
    // and nothing sends it again by itself
    const again = await call("adminIntervene", { orderId: id, stepId: st.id, scope: "fulfillment", action: "retry_step", reason: "再试", secondConfirm: true });
    expect(again.ok).toBe(false);
    expect(posts()).toBe(before);
  }, 30_000);
});
