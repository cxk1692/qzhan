// Voucher pool purchasers (2026-10-21): a pool can buy from an API instance
// of a supply type as well as from 采购方管理; the product id can be typed in;
// "check purchaser" reads the product's stock and never buys.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const orders: string[] = [];
const upstream = Bun.serve({
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/products/P1") return Response.json({ id: "P1", stock: 42 });
    if (req.method === "GET" && path.startsWith("/products/")) return Response.json({ error: "not found" }, { status: 404 });
    orders.push(`${req.method} ${path}`);
    return Response.json({ error: "unexpected" }, { status: 500 });
  },
});

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
  s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('ps-live', 'ProdSeller 正式', 'prodseller', 'live', 1, ?, ?)")
    .run(`http://127.0.0.1:${upstream.port}`, JSON.stringify({ api_key: "k" }));
  s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('ps-off', 'ProdSeller 停用', 'prodseller', 'live', 0, '', '{}')").run();
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id IN (1, 2)");
  s.db.exec("DELETE FROM voucher_pools WHERE spec_id IN (1, 2)"); // seeded pools: one pool per spec
}, 60_000);
afterAll(async () => {
  await s?.stop();
  upstream.stop(true);
});

test("live supply instances are offered next to 采购方管理; disabled ones are not", async () => {
  const r = await s.call("adminListSupplySources", { apiKey: OWNER_KEY });
  const keys = r.sources.map((x: any) => x.key);
  expect(keys).toContain("ps-live");
  expect(keys).not.toContain("ps-off");
  expect(r.sources.find((x: any) => x.key === "ps-live").kind).toBe("instance");
});

test("a pool can use an API instance with a typed-in product id, and switch purchaser", async () => {
  const created = await s.call("adminCreateVoucherPool", { apiKey: OWNER_KEY, name: "实例池", specId: 1, providerKey: "ps-live", providerProductId: "P1", autoRestock: 0 });
  expect(created.reason).toBe("created");
  const pool = (await s.call("adminListVoucherPools", { apiKey: OWNER_KEY })).pools.find((p: any) => p.id === created.poolId);
  expect(pool.providerName).toBe("ProdSeller 正式");
  const base = { apiKey: OWNER_KEY, id: created.poolId, name: "实例池", specId: 1, lowStockThreshold: 10, restockQuantity: 30, autoRestock: 0, providerProductId: "P1" };
  expect((await s.call("adminUpdateVoucherPool", { ...base, providerKey: "ps-off" })).ok).toBe(false);
  expect((await s.call("adminUpdateVoucherPool", { ...base, providerKey: "no-such" })).ok).toBe(false);
});

test("a pool keeps a purchaser it already has (legacy prodseller) when other settings change", async () => {
  const id = Number(s.db.query("INSERT INTO voucher_pools (name, spec_id, provider_key) VALUES ('老池', 2, 'prodseller')").run().lastInsertRowid);
  const r = await s.call("adminUpdateVoucherPool", { apiKey: OWNER_KEY, id, name: "老池改名", specId: 2, lowStockThreshold: 5, restockQuantity: 10, autoRestock: 0, providerKey: "prodseller", providerProductId: "" });
  expect(r.ok).toBe(true);
  const pool = (await s.call("adminListVoucherPools", { apiKey: OWNER_KEY })).pools.find((p: any) => p.id === id);
  expect(pool.providerName).not.toContain("已移除");
});

test("checking a purchaser reads the stock and never places an order", async () => {
  const ok = await s.call("adminCheckPoolSupplier", { apiKey: OWNER_KEY, providerKey: "ps-live", productId: "P1" });
  expect(ok).toMatchObject({ ok: true, reachable: true, stock: 42 });
  const missing = await s.call("adminCheckPoolSupplier", { apiKey: OWNER_KEY, providerKey: "ps-live", productId: "NOPE" });
  expect(missing).toMatchObject({ ok: true, reachable: false });
  const off = await s.call("adminCheckPoolSupplier", { apiKey: OWNER_KEY, providerKey: "ps-off", productId: "P1" });
  expect(off.ok).toBe(false);
  expect(orders).toEqual([]);
});

// 2026-11-02: a new hosted shop has no purchaser, so its owner could not keep codes of their own in a pool
test("a pool without a purchaser: fine without automatic restock; restock needs one; its codes import and sell", async () => {
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 3");
  s.db.exec("DELETE FROM voucher_pools WHERE spec_id = 3");
  expect((await s.call("adminCreateVoucherPool", { apiKey: OWNER_KEY, name: "自己的卡密", specId: 3, autoRestock: 1, providerProductId: "P1" })).reason).toBe("开启自动补货要先选货源平台");
  const created = await s.call("adminCreateVoucherPool", { apiKey: OWNER_KEY, name: "自己的卡密", specId: 3, autoRestock: 0 });
  expect(created.reason).toBe("created");
  const base = { apiKey: OWNER_KEY, id: created.poolId, name: "自己的卡密", specId: 3, lowStockThreshold: 0, restockQuantity: 30, providerProductId: "" };
  expect((await s.call("adminUpdateVoucherPool", { ...base, autoRestock: 0, providerKey: "" })).ok).toBe(true);
  expect((await s.call("adminUpdateVoucherPool", { ...base, autoRestock: 1, providerKey: "" })).reason).toBe("开启自动补货要先选货源平台");
  const imported = await s.call("adminImportVoucherCodes", { apiKey: OWNER_KEY, poolId: created.poolId, codes: [{ code: "DEMO-0001" }, { code: "DEMO-0002" }] });
  expect([imported.ok, imported.imported]).toEqual([true, 2]);
});
