// docs/refactor/supply-dialects-2026-11-26.md). A hosted shop; a fake 总控台 that relays to a fake eklas (docs.eklas.dev) and a fake
// CupponHub (cupponhub.shop/reseller/api/docs/), as their documentation describes them. The owner saves the address the way 1号火箭铺 did
// (eklas's /v1, CupponHub's Reseller Panel page), starts it, and buys: into the 卡密库存, and for every paid order. A refusal is a refusal;
// anything unclear is 结果未知 and is not bought again.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { resolveWidgets } from "../src/core/widgets";
import { dialectFor, supplyBannedWords } from "../src/plugins/adapters/supplier_dialects";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const SHOP = "dialect1";
const EKLAS_KEY = "tgb_live_good0123456789";
const CUPPON_KEY = "ch_live_good0123456789abcdefghijklmnopqrstuvwxyzABCD";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
let issued = Date.now();
const signed = () => { const body = Buffer.from(JSON.stringify({ shop: SHOP, plan: "basic", expiresAt: Date.now() + 30 * 86_400_000, suspended: false, released: [], addons: [], features: resolveWidgets("basic", [], {}, {}), upstreamHosts: ["api.eklas.dev", "cupponhub.shop", "batman.sarl"], upstreamDenied: [], blockedWords: ["反代", "破甲", "破限", "reverse proxy", "赌场"], issuedAt: ++issued })).toString("base64url"); return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`; };

type Seen = { method: string; url: string; headers: Record<string, string>; body?: string };
const seen: Seen[] = [];
const posts = (host: string) => seen.filter((x) => x.method === "POST" && x.url.includes(host));

// ---- eklas, as docs.eklas.dev says
const ek = { mode: "ok" as "ok" | "noMoney" | "deliveryFailed" | "boom", orders: new Map<string, string[]>(), n: 0 };
const EK_PRODUCTS = [
  { id: 55, name: "Netflix 1 Month — Private", type: "code", price: 4.5, currency: "USDT", in_stock: true, stock: 20, unlimited_stock: false, delivery: "instant", max_quantity: 10, requires: [] },
  { id: 72, name: "Telegram Premium — 3 Months", type: "telegram_premium", price: 11, currency: "USDT", in_stock: true, unlimited_stock: true, delivery: "instant", max_quantity: 1, requires: ["telegram_username"] },
  { id: 80, name: "Hand delivered", type: "code", price: 2, currency: "USDT", in_stock: true, stock: 3, unlimited_stock: false, delivery: "manual", max_quantity: 5, requires: [] },
  { id: 90, name: "Codex SMS 接码 +1", type: "code", price: 0.5, currency: "USDT", in_stock: true, stock: 99, unlimited_stock: false, delivery: "instant", max_quantity: 10, requires: [] },
  { id: 91, name: "Streaming pack", description: "comes with a free V P N", type: "code", price: 1, currency: "USDT", in_stock: true, stock: 99, unlimited_stock: false, delivery: "instant", max_quantity: 10, requires: [] },
];
const ekErr = (status: number, code: string) => ({ status, body: JSON.stringify({ success: false, error: { code, message: code, http_status: status } }) });
function eklas(url: URL, method: string, headers: Record<string, string>, body?: string): { status: number; body: string } {
  if (headers["x-api-key"] !== EKLAS_KEY) return ekErr(401, "invalid_key");
  const path = url.pathname.replace(/^\/v1/, "");
  if (method === "GET" && path === "/products") return { status: 200, body: JSON.stringify({ success: true, data: EK_PRODUCTS, meta: { page: 1, limit: 100, total: EK_PRODUCTS.length } }) };
  const one = /^\/products\/(\d+)$/.exec(path);
  if (method === "GET" && one) { const p = EK_PRODUCTS.find((x) => String(x.id) === one[1]); return p ? { status: 200, body: JSON.stringify({ success: true, data: p }) } : ekErr(404, "not_found"); }
  if (method === "POST" && path === "/orders") {
    const b = JSON.parse(body ?? "{}") as { product_id: number; quantity: number; client_order_id: string };
    if (ek.mode === "noMoney") return ekErr(402, "insufficient_balance");
    if (ek.mode === "deliveryFailed") return ekErr(502, "delivery_failed");
    if (ek.mode === "boom") return { status: 500, body: "<html>oops</html>" };
    const items = ek.orders.get(b.client_order_id) ?? Array.from({ length: b.quantity }, () => `NFLX-${++ek.n}`);
    ek.orders.set(b.client_order_id, items);
    return { status: 200, body: JSON.stringify({ success: true, data: { id: 9800 + ek.n, status: "completed", product_id: b.product_id, quantity: b.quantity, client_order_id: b.client_order_id, items, content: items.join("\n") } }) };
  }
  return ekErr(404, "not_found");
}

// ---- CupponHub, as cupponhub.shop/reseller/api/docs/ says
const cp = { mode: "ok" as "ok" | "idemConflict" | "noStock", orders: new Map<string, string[]>(), n: 0 };
function cuppon(url: URL, method: string, headers: Record<string, string>, body?: string): { status: number; body: string } {
  if (url.pathname !== "/reseller/api/") return { status: 404, body: "<html>Not Found</html>" };
  if (headers["x-api-key"] !== CUPPON_KEY) return { status: 401, body: JSON.stringify({ ok: false, error: "invalid_api_key" }) };
  const action = url.searchParams.get("action");
  if (method === "GET" && action === "products") return { status: 200, body: JSON.stringify({ ok: true, products: [{ key: "duolingo_year", name: "DUOLINGO 1 YEAR", stock: 262, price_usdt_from: "0.450000", price_version_id: 12, price_source: "versioned", max_quantity: 500 }, { key: "kyc_verified_acc", name: "Verified account", stock: 5, price_usdt_from: "3.000000", max_quantity: 5 }, { key: "casino_chips", name: "赌场筹码", stock: 5, price_usdt_from: "1.000000", max_quantity: 5 }] }) };
  if (method === "POST" && action === "purchase") {
    const idem = headers["idempotency-key"] ?? "";
    if (!idem) return { status: 400, body: JSON.stringify({ ok: false, error: "missing_idempotency_key" }) };
    if (cp.mode === "idemConflict") return { status: 409, body: JSON.stringify({ ok: false, error: "idempotency_conflict" }) };
    if (cp.mode === "noStock") return { status: 409, body: JSON.stringify({ ok: false, error: "insufficient_stock" }) };
    const b = JSON.parse(body ?? "{}") as { product: string; quantity: number };
    const items = cp.orders.get(idem) ?? Array.from({ length: b.quantity }, () => `DUO-${++cp.n}`);
    const replay = cp.orders.has(idem);
    cp.orders.set(idem, items);
    return { status: 201, body: JSON.stringify({ ok: true, idempotent_replay: replay, order: { order_id: `RA-${cp.n}`, product: b.product, quantity: b.quantity, status: "completed", items } }) };
  }
  return { status: 404, body: JSON.stringify({ ok: false, error: "unknown_endpoint" }) };
}

// ---- VenteBot (batman.sarl), as its swagger (Reseller API 1.2.0) says
const VENTE_KEY = "vb_live_good0123456789abcdef";
type VMode = "ok" | "pending" | "stuck" | "noMoney" | "lostButCharged" | "lostNoCharge" | "lostUncertain";
const vb = { mode: "ok" as VMode, orders: new Map<string, { id: number; items: string[]; polls: number }>(), n: 0, lookups: 0 };
const VB_PRODUCTS = [
  { id: 1, name: "API test", description: "", price_usd: 0, delivery_type: "api_test", stock: null, api_test: true },
  { id: 10, name: "ChatGPT Plus 1 month", description: "Shared account", price_usd: 3.5, delivery_type: "stock", stock: 40, api_test: false },
  { id: 12, name: "Grok 1 month", description: "Manual activation", price_usd: 5, delivery_type: "activation", stock: null, api_test: false },
  { id: 14, name: "Gemini Pro 1 year", description: "", price_usd: 2, delivery_type: "supplier_api", stock: null, api_test: false },
  { id: 20, name: "Telegram account", description: "with SMS 接码", price_usd: 1, delivery_type: "stock", stock: 5, api_test: false },
];
const vbErr = (status: number, code: string) => ({ status, body: JSON.stringify({ success: false, code, message: code }) });
const vbOrder = (o: { id: number; items: string[] }, status: string) => ({ id: o.id, order_number: o.id, status, product_id: 10, quantity: o.items.length, items: status === "COMPLETED" ? o.items.map((a, i) => ({ id: i + 1, account_data: a })) : [] });
function vente(url: URL, method: string, headers: Record<string, string>, body?: string): { status: number; body: string } {
  if (!url.pathname.startsWith("/api/reseller/")) return { status: 404, body: JSON.stringify({ detail: "Not Found" }) };
  if (headers["x-api-key"] !== VENTE_KEY) return vbErr(401, "INVALID_API_KEY");
  const path = url.pathname.slice("/api/reseller".length);
  if (method === "GET" && path === "/products") return { status: 200, body: JSON.stringify({ success: true, products: VB_PRODUCTS, services: [{ key: "muse_buff", name: "Muse AI tokens", available: true, price_per_billion: 0.5 }] }) };
  if (method === "POST" && path === "/orders") {
    const b = JSON.parse(body ?? "{}") as { product_id: number; quantity: number; idempotency_key: string };
    if (vb.mode === "noMoney") return vbErr(402, "INSUFFICIENT_BALANCE");
    if (vb.mode === "lostNoCharge") return vbErr(503, "SUPPLIER_UNAVAILABLE");
    const o = vb.orders.get(b.idempotency_key) ?? { id: 7000 + ++vb.n, items: Array.from({ length: b.quantity }, (_, i) => `vb${vb.n}-${i}@example.test:pw`), polls: 0 };
    vb.orders.set(b.idempotency_key, o);
    if (vb.mode === "lostButCharged" || vb.mode === "lostUncertain") return { status: 500, body: "Internal Server Error" };
    const status = vb.mode === "pending" || vb.mode === "stuck" ? "PAID_PENDING_DELIVERY" : "COMPLETED";
    return { status: 200, body: JSON.stringify({ success: true, status: "ok", idempotent: false, order: vbOrder(o, status) }) };
  }
  if (method === "GET" && path === "/orders/lookup") {
    vb.lookups++;
    const k = url.searchParams.get("idempotency_key") ?? "";
    const o = vb.orders.get(k);
    const request_status = vb.mode === "lostNoCharge" ? "failed_no_charge" : vb.mode === "lostUncertain" ? "uncertain" : o ? "completed" : null;
    if (!request_status) return vbErr(404, "NOT_FOUND");
    return { status: 200, body: JSON.stringify({ success: true, results: [{ request_status, idempotency_key: k, failure_code: request_status === "failed_no_charge" ? "SUPPLIER_UNAVAILABLE" : null, order: request_status === "completed" && o ? vbOrder(o, "COMPLETED") : null }], total: 1 }) };
  }
  const one = /^\/orders\/(\d+)$/.exec(path);
  if (method === "GET" && one) {
    const o = [...vb.orders.values()].find((x) => String(x.id) === one[1]);
    if (!o) return vbErr(404, "ORDER_NOT_FOUND");
    o.polls++;
    return { status: 200, body: JSON.stringify({ success: true, order: vbOrder(o, vb.mode === "stuck" ? "PAID_PENDING_DELIVERY" : "COMPLETED") }) };
  }
  return vbErr(404, "NOT_FOUND");
}

let s: TestServer;
let control: ReturnType<typeof Bun.serve>;
const call = (action: string, args: Record<string, unknown> = {}) => s.call(action, { apiKey: OWNER_KEY, ...args });
const saveInstance = async (name: string, baseUrl: string, apiKey: string, extra: Record<string, unknown> = {}) => call("adminUpsertInstance", { name, type: "prodseller", mode: "mock", baseUrl, authType: "none", envRef: "", timeoutSec: 10, retryCount: 0, configJson: "{}", notes: "", capabilities: {}, secrets: { api_key: apiKey, api_secret: "", clear: [] }, ...extra });
const instanceRow = (key: string) => s.db.query("SELECT id, mode, enabled FROM api_instances WHERE key = ?").get(key) as { id: number; mode: string; enabled: number };
const codesOf = (specId: number) => (s.db.query("SELECT COUNT(*) n FROM voucher_codes WHERE status = 'available' AND (spec_id = ? OR pool_id IN (SELECT id FROM voucher_pools WHERE spec_id = ?))").get(specId, specId) as { n: number }).n;
const taskOf = (specId: number) => s.db.query("SELECT status, last_error e FROM restock_tasks WHERE spec_id = ? ORDER BY id DESC LIMIT 1").get(specId) as { status: string; e: string };
let brandId = 0;
async function newSpec(name: string): Promise<number> {
  const method = (s.db.query("SELECT id FROM fulfillment_methods WHERE name = '人工发货'").get() as { id: number }).id;
  const pay = (s.db.query("SELECT id FROM payment_methods WHERE method_key = 'alipay' AND is_active = 1").get() as { id: number }).id;
  const r = await call("adminSaveSpec", { spec: { brandId, name, description: "", intro: "", mustRead: "", priceYuan: 60, inventoryMode: "unlimited", inventoryQty: 0, lowStockThreshold: 3, usdtRule: "global", fixedRate: null, isSellable: 1, isFeatured: 0, sortOrder: 0, upstreamCode: "", mustReadAck: 0, commissionStream: "goods", maxPerOrder: 10, allowCardAddOn: 0 }, fulfillment: [], payments: [], paymentMethodIds: [pay], fulfillmentMethodIds: [method], automationFlowIds: [] });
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
async function runNow(specId: number) {
  s.db.query("DELETE FROM restock_tasks WHERE spec_id = ? AND status = 'pending'").run(specId);
  return call("adminTriggerRestock", { specId, runNow: true });
}

beforeAll(async () => {
  control = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => {
    const path = new URL(req.url).pathname;
    const body = (await req.json()) as { url: string; method: string; headers: Record<string, string>; body?: string };
    if (!path.startsWith("/upstream-relay/")) return Response.json({ ok: true });
    const u = new URL(body.url);
    seen.push({ method: body.method, url: body.url, headers: body.headers ?? {}, body: body.body });
    const answer = u.hostname === "api.eklas.dev" ? eklas(u, body.method, body.headers ?? {}, body.body) : u.hostname === "cupponhub.shop" ? cuppon(u, body.method, body.headers ?? {}, body.body) : u.hostname === "batman.sarl" ? vente(u, body.method, body.headers ?? {}, body.body) : null;
    return answer ? Response.json({ ok: true, ...answer }) : Response.json({ ok: false, sent: false, reason: "not_passed: 这个地址没有通过平台审核" });
  } });
  s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: SHOP, SA_CONTROL_URL: `http://127.0.0.1:${control.port}`, SA_CONTROL_TOKEN: "shop-token-0123", SA_TEST_SUPPLIER_POLL_MS: "50", SA_CONTROL_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString() });
  expect((await call("adminApplyPlanState", { signed: signed() })).reason).toBe("applied");
  expect((await call("adminAcceptAup", { version: (await call("adminPlanStatus")).aupVersion })).ok).toBe(true);
  const cat = (await call("adminListCategories")).categories[0];
  brandId = (await call("adminUpsertBrand", { name: "会员", subtitle: "", description: "", accent: "gold", isFeatured: 0, sortOrder: 0, categoryId: cat.id })).brandId;
}, 60_000);
afterAll(async () => { await s?.stop(); control?.stop(true); });

describe("eklas", () => {
  let key = "", poolSpec = 0;
  test("开始用 with the address the owner typed: a wrong key stays off; the right one lists the goods, priced in USDT", async () => {
    key = (await saveInstance("zzk", "https://api.eklas.dev/v1", "tgb_live_wrong0123456789")).key;
    const bad = await call("adminSupplyStart", { key });
    expect(bad.reason).toContain("钥匙不对");
    expect(instanceRow(key)).toMatchObject({ mode: "mock", enabled: 0 });
    expect((await saveInstance("zzk", "https://api.eklas.dev/v1", EKLAS_KEY, { id: instanceRow(key).id, key })).ok).toBe(true);
    const started = await call("adminSupplyStart", { key });
    expect(started).toMatchObject({ ok: true, products: 3 });
    expect(started.reason).toContain("另有 2 个碰到禁售清单");
    expect(instanceRow(key)).toMatchObject({ mode: "live", enabled: 1 });
    expect(seen.at(-1)).toMatchObject({ method: "GET", url: "https://api.eklas.dev/v1/products?page=1&limit=100" });
    expect(seen.at(-1)!.headers["x-api-key"]).toBe(EKLAS_KEY); // the only key header the 中转 passes
    // one that needs a Telegram username, or a person to deliver it, can't be bought by itself
    expect((await call("adminSupplyCatalog", { key })).products).toEqual([
      { id: "55", name: "Netflix 1 Month — Private", price: 4.5, currency: "USDT", stock: 20, auto: true },
      { id: "72", name: "Telegram Premium — 3 Months", price: 11, currency: "USDT", stock: null, auto: false },
      { id: "80", name: "Hand delivered", price: 2, currency: "USDT", stock: 3, auto: false },
    ]);
  });
  test("卡密库存: a batch is bought with our order number as client_order_id, and the codes go in", async () => {
    poolSpec = await newSpec("奈飞（库存）");
    expect((await call("adminSupplyBind", { key, specId: poolSpec, mode: "pool", productId: "55", lowStockThreshold: 2, restockQuantity: 4 })).ok).toBe(true);
    expect(await runNow(poolSpec)).toMatchObject({ ok: true, bought: true });
    expect(codesOf(poolSpec)).toBe(4);
    const p = posts("api.eklas.dev");
    expect(p).toHaveLength(1);
    expect(p[0]!.url).toBe("https://api.eklas.dev/v1/orders");
    expect(JSON.parse(p[0]!.body!)).toEqual({ product_id: 55, quantity: 4, client_order_id: expect.stringMatching(/^restock-\d+$/) });
  }, 30_000);
  test("每单直接买: one code for a paid order", async () => {
    const spec = await newSpec("奈飞（现买）");
    expect((await call("adminSupplyBind", { key, specId: spec, mode: "order", productId: "55" })).ok).toBe(true);
    const before = posts("api.eklas.dev").length;
    const id = await buy(spec);
    const o = s.db.query("SELECT status, delivery_credential c FROM orders WHERE id = ?").get(id) as { status: string; c: string };
    expect(o).toMatchObject({ status: "已交付", c: expect.stringMatching(/^NFLX-\d+$/) });
    expect(posts("api.eklas.dev").slice(before).map((x) => JSON.parse(x.body!).quantity)).toEqual([1]);
  }, 30_000);
  test("a product that needs 资料 or a person is refused before anything is bought; more than it sells at once too", async () => {
    const spec = await newSpec("TG 会员");
    expect((await call("adminSupplyBind", { key, specId: spec, mode: "pool", productId: "72", lowStockThreshold: 1, restockQuantity: 1 })).ok).toBe(true);
    const before = posts("api.eklas.dev").length;
    const r = await runNow(spec);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("不能自动进货");
    expect(taskOf(spec).status).toBe("failed");
    expect((await call("adminSupplyBind", { key, specId: spec, mode: "pool", productId: "55", lowStockThreshold: 1, restockQuantity: 50 })).ok).toBe(true);
    const big = await runNow(spec);
    expect(big.reason).toContain("一次最多卖 10 个");
    expect(taskOf(spec).status).toBe("failed");
    expect(posts("api.eklas.dev").length).toBe(before);
  }, 30_000);
  test("goods that touch the 禁售清单 can't be bound, and aren't bought even when their id is typed in by hand", async () => {
    const spec = await newSpec("Codex");
    const r = await call("adminSupplyBind", { key, specId: spec, mode: "pool", productId: "90", lowStockThreshold: 1, restockQuantity: 1 });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("banned");
    expect(r.reason).toContain("接码");
    // the 卡密库存 page takes a supplier's product id as typed: the adapter looks at the product (here its description) before it buys
    expect((await call("adminSupplyBind", { key, specId: spec, mode: "pool", productId: "55", lowStockThreshold: 1, restockQuantity: 1 })).ok).toBe(true);
    s.db.query("UPDATE voucher_pools SET provider_product_id = '91' WHERE spec_id = ?").run(spec);
    const before = posts("api.eklas.dev").length;
    const b = await runNow(spec);
    expect(b.ok).toBe(false);
    expect(b.reason).toContain("禁售清单（vpn）");
    expect(taskOf(spec).status).toBe("failed");
    expect(posts("api.eklas.dev").length).toBe(before);
  }, 30_000);
  test("no money and 发不出货（已退款） are plain refusals; a 500 is 结果未知 and isn't bought again", async () => {
    ek.mode = "noMoney";
    const a = await runNow(poolSpec);
    expect(a.reason).toContain("余额不够");
    expect(taskOf(poolSpec).status).toBe("failed");
    ek.mode = "deliveryFailed";
    const b = await runNow(poolSpec);
    expect(b.reason).toContain("退回");
    expect(taskOf(poolSpec).status).toBe("failed");
    ek.mode = "boom";
    const before = posts("api.eklas.dev").length;
    const c = await runNow(poolSpec);
    expect(c.reason).toStartWith("restock_unknown");
    expect(c.reason).toContain("系统不会自己再买");
    expect(taskOf(poolSpec).status).toBe("unknown");
    ek.mode = "ok";
    expect((await call("adminProcessRestockTasks")).done).toBe(0);
    expect(posts("api.eklas.dev").length).toBe(before + 1);
    expect(codesOf(poolSpec)).toBe(4);
    s.db.query("UPDATE restock_tasks SET status = 'failed' WHERE spec_id = ? AND status = 'unknown'").run(poolSpec);
  }, 30_000);
});

describe("CupponHub", () => {
  let key = "", spec = 0;
  test("the Reseller Panel address the owner copied still reaches the API; 开始用 lists its goods", async () => {
    key = (await saveInstance("xx", "https://cupponhub.shop/reseller/panel/", CUPPON_KEY)).key;
    const started = await call("adminSupplyStart", { key });
    expect(started).toMatchObject({ ok: true, products: 1 });
    expect(started.reason).toContain("另有 2 个碰到禁售清单"); // KYC by our list, 赌场 by the 总控台's
    expect(seen.at(-1)!.url).toBe("https://cupponhub.shop/reseller/api/?action=products");
    expect((await call("adminSupplyCatalog", { key })).products).toEqual([{ id: "duolingo_year", name: "DUOLINGO 1 YEAR", price: 0.45, currency: "USDT", stock: 262, auto: true }]);
  });
  test("卡密库存 and 每单直接买: every purchase carries an Idempotency-Key", async () => {
    spec = await newSpec("多邻国（库存）");
    expect((await call("adminSupplyBind", { key, specId: spec, mode: "pool", productId: "duolingo_year", lowStockThreshold: 1, restockQuantity: 3 })).ok).toBe(true);
    expect(await runNow(spec)).toMatchObject({ ok: true, bought: true });
    expect(codesOf(spec)).toBe(3);
    const p = posts("cupponhub.shop");
    expect(p[0]!.url).toBe("https://cupponhub.shop/reseller/api/?action=purchase");
    expect(p[0]!.headers["idempotency-key"]).toMatch(/^restock-\d+$/);
    expect(JSON.parse(p[0]!.body!)).toEqual({ product: "duolingo_year", quantity: 3 });
    const each = await newSpec("多邻国（现买）");
    expect((await call("adminSupplyBind", { key, specId: each, mode: "order", productId: "duolingo_year" })).ok).toBe(true);
    const id = await buy(each);
    expect(s.db.query("SELECT status, delivery_credential c FROM orders WHERE id = ?").get(id)).toMatchObject({ status: "已交付", c: expect.stringMatching(/^DUO-\d+$/) });
  }, 30_000);
  test("a product hit only by the 总控台's own word list isn't bought either", async () => {
    s.db.query("UPDATE voucher_pools SET provider_product_id = 'casino_chips' WHERE spec_id = ?").run(spec);
    const before = posts("cupponhub.shop").length;
    expect((await runNow(spec)).reason).toContain("禁售清单（赌场）");
    expect(posts("cupponhub.shop").length).toBe(before);
    s.db.query("UPDATE voucher_pools SET provider_product_id = 'duolingo_year' WHERE spec_id = ?").run(spec);
  }, 30_000);
  test("no stock is a refusal; a clash on the Idempotency-Key is 结果未知 (the first one may have been charged)", async () => {
    cp.mode = "noStock";
    expect((await runNow(spec)).reason).toContain("没货");
    expect(taskOf(spec).status).toBe("failed");
    cp.mode = "idemConflict";
    expect((await runNow(spec)).reason).toStartWith("restock_unknown");
    expect(taskOf(spec).status).toBe("unknown");
    cp.mode = "ok";
  }, 30_000);
});

describe("VenteBot (batman.sarl)", () => {
  let key = "", spec = 0;
  const vbPosts = () => posts("batman.sarl");
  test("开始用 with the address the owner typed: the goods list, without their API test product and without 「Muse AI」", async () => {
    key = (await saveInstance("jjk", "https://batman.sarl/api/reseller", "vb_live_wrong")).key;
    expect((await call("adminSupplyStart", { key })).reason).toContain("钥匙不对");
    expect(instanceRow(key)).toMatchObject({ mode: "mock", enabled: 0 });
    expect((await saveInstance("jjk", "https://batman.sarl/api/reseller", VENTE_KEY, { id: instanceRow(key).id, key })).ok).toBe(true);
    const started = await call("adminSupplyStart", { key });
    expect(started).toMatchObject({ ok: true, products: 3 });
    expect(started.reason).toContain("另有 1 个碰到禁售清单"); // 接码
    expect(seen.at(-1)).toMatchObject({ method: "GET", url: "https://batman.sarl/api/reseller/products?lang=zh" });
    expect(seen.at(-1)!.headers["x-api-key"]).toBe(VENTE_KEY);
    expect((await call("adminSupplyCatalog", { key })).products).toEqual([
      { id: "10", name: "ChatGPT Plus 1 month", price: 3.5, currency: "USD", stock: 40, auto: true },
      { id: "12", name: "Grok 1 month", price: 5, currency: "USD", stock: null, auto: false }, // needs the customer's Telegram ID / email
      { id: "14", name: "Gemini Pro 1 year", price: 2, currency: "USD", stock: null, auto: true },
    ]);
  });
  test("卡密库存 and 每单直接买: our order number is the idempotency_key, and only COMPLETED delivers", async () => {
    spec = await newSpec("Plus（库存）");
    expect((await call("adminSupplyBind", { key, specId: spec, mode: "pool", productId: "10", lowStockThreshold: 1, restockQuantity: 2 })).ok).toBe(true);
    expect(await runNow(spec)).toMatchObject({ ok: true, bought: true });
    expect(codesOf(spec)).toBe(2);
    const p = vbPosts();
    expect(p).toHaveLength(1);
    expect(p[0]!.url).toBe("https://batman.sarl/api/reseller/orders");
    expect(JSON.parse(p[0]!.body!)).toEqual({ product_id: 10, quantity: 2, idempotency_key: expect.stringMatching(/^restock-\d+$/) });
    const each = await newSpec("Plus（现买）");
    expect((await call("adminSupplyBind", { key, specId: each, mode: "order", productId: "10" })).ok).toBe(true);
    const id = await buy(each);
    expect(s.db.query("SELECT status, delivery_credential c FROM orders WHERE id = ?").get(id)).toMatchObject({ status: "已交付", c: expect.stringMatching(/^vb\d+-0@example\.test:pw$/) });
  }, 30_000);
  test("paid and still coming: we look at the order again until it is COMPLETED; if it never is, 结果未知 and no second purchase", async () => {
    vb.mode = "pending";
    expect(await runNow(spec)).toMatchObject({ ok: true, bought: true });
    expect(codesOf(spec)).toBe(4);
    vb.mode = "stuck";
    const before = vbPosts().length;
    const r = await runNow(spec);
    expect(r.reason).toStartWith("restock_unknown");
    expect(r.reason).toContain("还在发货");
    expect(taskOf(spec).status).toBe("unknown");
    vb.mode = "ok";
    expect((await call("adminProcessRestockTasks")).done).toBe(0);
    expect(vbPosts().length).toBe(before + 1);
    s.db.query("UPDATE restock_tasks SET status = 'failed' WHERE spec_id = ? AND status = 'unknown'").run(spec);
  }, 30_000);
  test("an 「activation」 product is refused before anything is bought", async () => {
    const grok = await newSpec("Grok");
    expect((await call("adminSupplyBind", { key, specId: grok, mode: "pool", productId: "12", lowStockThreshold: 1, restockQuantity: 1 })).ok).toBe(true);
    const before = vbPosts().length;
    const r = await runNow(grok);
    expect(r.reason).toContain("不能自动进货");
    expect(taskOf(grok).status).toBe("failed");
    expect(vbPosts().length).toBe(before);
  }, 30_000);
  test("an answer we can't read is settled by their lookup: charged → the codes; failed_no_charge → a refusal; uncertain → 结果未知", async () => {
    vb.mode = "noMoney";
    expect((await runNow(spec)).reason).toContain("余额不够");
    expect(taskOf(spec).status).toBe("failed");
    vb.mode = "lostButCharged";
    const n = codesOf(spec), looks = vb.lookups, before = vbPosts().length;
    expect(await runNow(spec)).toMatchObject({ ok: true, bought: true });
    expect(codesOf(spec)).toBe(n + 2);
    expect(vb.lookups).toBe(looks + 1);
    expect(vbPosts().length).toBe(before + 1); // looked up, not bought again
    vb.mode = "lostNoCharge";
    const b = await runNow(spec);
    expect(b.reason).toContain("没扣钱");
    expect(taskOf(spec).status).toBe("failed");
    vb.mode = "lostUncertain";
    const c = await runNow(spec);
    expect(c.reason).toStartWith("restock_unknown");
    expect(taskOf(spec).status).toBe("unknown");
    vb.mode = "ok";
    // never their Muse AI top-ups
    expect(seen.filter((x) => x.url.includes("muse"))).toEqual([]);
  }, 30_000);
});

test("the way of talking is chosen by the exact host only", () => {
  expect(dialectFor("https://api.eklas.dev/v1")?.name).toBe("eklas");
  expect(dialectFor("https://API.EKLAS.DEV/v1/")?.name).toBe("eklas");
  expect(dialectFor("https://cupponhub.shop/reseller/panel/")?.name).toBe("CupponHub");
  expect(dialectFor("https://batman.sarl/api/reseller")?.name).toBe("VenteBot");
  for (const u of ["https://api.eklas.dev.example.com/v1", "https://xapi.eklas.dev/v1", "https://eklas.dev/v1", "https://example.com/api.eklas.dev/v1", "https://example.com/?h=api.eklas.dev",
    "https://cupponhub.shop.example.com/reseller/api/", "https://www.cupponhub.shop/reseller/api/", "https://evilcupponhub.shop/", "https://user@example.com", "https://www.batman.sarl/api/reseller", "https://batman.sarl.example.com/api/reseller", "not a url", ""]) {
    expect(dialectFor(u)).toBeNull();
  }
});
test("the 禁售 words don't care about case, width or spaces, and the 总控台's words count too", () => {
  expect(supplyBannedWords("ＫＹＣ Verified")).toEqual(["kyc"]);
  expect(supplyBannedWords("free V P N inside")).toEqual(["vpn"]);
  expect(supplyBannedWords("Netflix 1 Month — Private")).toEqual([]);
  expect(supplyBannedWords("DUOLINGO 1 YEAR", ["赌场"])).toEqual([]);
  expect(supplyBannedWords("赌场筹码", ["赌场"])).toEqual(["赌场"]);
});
