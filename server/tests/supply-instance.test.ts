// Supply as a plug-in (2026-10-20): a pool can name an admin instance, whose
// key and URL are used instead of the env variables. A disabled instance
// buys nothing.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const seen: { key: string; path: string }[] = [];
const supplier = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    seen.push({ key: req.headers.get("x-api-key") ?? "", path });
    if (path.endsWith("/products/P9")) return Response.json({ id: "P9", requiresEmailActivation: false });
    if (path.endsWith("/orders")) return Response.json({ deliveredKeys: ["INST-KEY-1"] });
    return new Response("nf", { status: 404 });
  },
});

let s: TestServer;
let poolId = 0;
beforeAll(async () => {
  s = await startServer({ PRODSELLER_API_KEY: "", BACKUP_SUPPLIER_KEY: "backup-key" });
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
  s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('ps-main', 'ProdSeller 主号', 'prodseller', 'live', 1, ?, ?)")
    .run(`http://127.0.0.1:${supplier.port}/v1`, JSON.stringify({ api_key: "from-admin" }));
  s.db.exec("DELETE FROM voucher_pools");
  poolId = Number(s.db.query("INSERT INTO voucher_pools (name, spec_id, auto_restock, provider_key, provider_product_id, low_stock_threshold, restock_quantity) VALUES ('实例池', 1, 1, 'ps-main', 'P9', 5, 1)").run().lastInsertRowid);
}, 30_000);
afterAll(async () => {
  await s?.stop();
  supplier.stop(true);
});
const addTask = () => Number(s.db.query("INSERT INTO restock_tasks (spec_id, pool_id, product_id, qty, status, created_at) VALUES (1, ?, 'P9', 1, 'pending', ?)").run(poolId, Date.now()).lastInsertRowid);
const task = (id: number) => s.db.query("SELECT status, last_error e FROM restock_tasks WHERE id = ?").get(id) as any;

test("the pool's instance supplies with its own key and URL", async () => {
  const id = addTask();
  await s.call("adminProcessRestockTasks", { apiKey: OWNER_KEY });
  expect(task(id).status).toBe("done");
  expect(seen.every((x) => x.key === "from-admin")).toBe(true);
  expect((s.db.query("SELECT COUNT(*) n FROM voucher_codes WHERE pool_id = ?").get(poolId) as any).n).toBe(1);
});

test("a disabled instance buys nothing", async () => {
  s.db.exec("UPDATE api_instances SET enabled = 0 WHERE key = 'ps-main'");
  seen.length = 0;
  const id = addTask();
  await s.call("adminProcessRestockTasks", { apiKey: OWNER_KEY });
  expect(task(id)).toMatchObject({ status: "failed", e: "unknown_provider" });
  expect(seen).toEqual([]);
});

test("a supplier from 采购方管理 is used with its own URL and env key", async () => {
  s.db.query("INSERT INTO restock_providers (key, name, provider_type, base_url, credential_ref, auth_header, enabled, created_at, updated_at) VALUES ('provider-77', '备用货源', 'api', ?, 'BACKUP_SUPPLIER_KEY', 'X-API-Key', 1, 0, 0)")
    .run(`http://127.0.0.1:${supplier.port}/v1`);
  s.db.query("UPDATE voucher_pools SET provider_key = 'provider-77' WHERE id = ?").run(poolId);
  seen.length = 0;
  const id = addTask();
  await s.call("adminProcessRestockTasks", { apiKey: OWNER_KEY });
  expect(task(id).status).toBe("done");
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((x) => x.key === "backup-key")).toBe(true);
});
