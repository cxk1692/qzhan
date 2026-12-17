// Restock purchases cost money (2026-10-20): a task is bought once; an
// unclear outcome (timeout) is retried with the SAME idempotency key; no
// new purchase while one is unclear; at most N automatic purchases a day.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

type Call = { key: string; at: number };
const orders: Call[] = [];
let mode: "hang" | "ok" = "hang";
const supplier = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/products/P1")) return Response.json({ id: "P1", requiresEmailActivation: false });
    if (url.pathname.endsWith("/orders") && req.method === "POST") {
      const key = req.headers.get("idempotency-key") ?? "";
      orders.push({ key, at: Date.now() });
      if (mode === "hang") {
        await Bun.sleep(1500); // longer than the test timeout below
        return Response.json({ deliveredKeys: [] });
      }
      // a real supplier returns the same order for the same key
      const n = new Set(orders.map((o) => o.key)).size;
      return Response.json({ deliveredKeys: [`KEY-${key}-A`, `KEY-${key}-B`], orderNo: n });
    }
    return new Response("nf", { status: 404 });
  },
});

let s: TestServer;
let poolId = 0;
beforeAll(async () => {
  s = await startServer({ PRODSELLER_BASE_URL: `http://127.0.0.1:${supplier.port}/v1`, PRODSELLER_API_KEY: "test", PRODSELLER_TIMEOUT_MS: "500" });
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.exec("DELETE FROM voucher_pools"); // the seed has a demo pool for spec 1
  poolId = Number(s.db.query("INSERT INTO voucher_pools (name, spec_id, auto_restock, provider_key, provider_product_id, low_stock_threshold, restock_quantity) VALUES ('补货池', 1, 1, 'prodseller', 'P1', 5, 2)").run().lastInsertRowid);
  s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('补货池', ?, 1, 'plain:SEED-1', 'seed-1', 'available', ?)").run(poolId, Date.now());
}, 30_000);
afterAll(async () => {
  await s?.stop();
  supplier.stop(true);
});

const tasks = () => s.db.query("SELECT id, status, attempts FROM restock_tasks ORDER BY id").all() as any[];
const process = () => s.call("adminProcessRestockTasks", { apiKey: OWNER_KEY });

test("a timeout is 'unknown', retried with the same key, and blocks new purchases", async () => {
  // selling the last code queues a restock task
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234" });
  expect((await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY })).ok).toBe(true);
  expect(tasks().map((t) => t.status)).toEqual(["pending"]);

  // the supplier hangs: outcome unknown (may have charged), not "failed"
  await Promise.all([process(), process()]); // two processors at once: only one purchase request
  expect(orders.length).toBe(1);
  expect(tasks()[0].status).toBe("unknown");

  // a manual trigger is refused while the outcome is unknown
  const trig = await s.call("adminTriggerRestock", { apiKey: OWNER_KEY, specId: 1 });
  expect(trig.ok).toBe(false);
  expect(tasks().length).toBe(1);

  // retry: same idempotency key, codes arrive, task done
  mode = "ok";
  await process();
  expect(orders.length).toBe(2);
  expect(orders[0]!.key).toBe(orders[1]!.key);
  expect(tasks()[0].status).toBe("done");
  const n = s.db.query("SELECT COUNT(*) n FROM voucher_codes WHERE pool_id = ? AND status = 'available'").get(poolId) as any;
  expect(n.n).toBe(2);
});

test("at most restock_daily_max automatic purchases per day", async () => {
  s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('restock_daily_max', '1')");
  // stock is low again after the next sale, but one purchase already happened today
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234" });
  await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
  expect(tasks().length).toBe(1);
});

test("code check 4 (I): a pool with no purchaser chosen is not restocked by hand (no fall-back to the old default purchaser)", async () => {
  s.db.query("UPDATE voucher_pools SET provider_key = '' WHERE id = ?").run(poolId);
  const before = orders.length, taskCount = tasks().length;
  try {
    const trig = await s.call("adminTriggerRestock", { apiKey: OWNER_KEY, specId: 1 });
    expect([trig.ok, trig.queued]).toEqual([false, false]);
    expect(trig.reason).toStartWith("no_provider");
    expect(tasks().length).toBe(taskCount);
    expect(orders.length).toBe(before);
  } finally {
    s.db.query("UPDATE voucher_pools SET provider_key = 'prodseller' WHERE id = ?").run(poolId);
  }
});
