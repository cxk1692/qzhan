// Storefront stock: customers see a stock level and how
// many sold, never the count. 大量 100+, 有货 20–99, 少量 1–19, 告罄 0.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { startServer, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer(); }, 60_000);
afterAll(async () => { await s?.stop(); });

const specOf = async (id: number) => {
  const r = await s.call("getStorefront", {});
  return r.brands.flatMap((b: any) => b.specs).find((x: any) => x.id === id);
};

test("a manual-stock spec shows only its level, never the number", async () => {
  for (const [qty, level, shown] of [[150, "plenty", 100], [100, "plenty", 100], [99, "in_stock", 20], [20, "in_stock", 20], [19, "low", 1], [1, "low", 1], [0, "sold_out", 0]] as const) {
    s.db.query("UPDATE specs SET inventory_mode = 'manual', inventory_qty = ?, is_sellable = 1 WHERE id = 1").run(qty);
    const spec = await specOf(1);
    expect([qty, spec.stockLevel, spec.inventoryQty]).toEqual([qty, level, shown]);
  }
  s.db.query("UPDATE specs SET inventory_qty = 137 WHERE id = 1").run();
  const raw = JSON.stringify(await s.call("getStorefront", {}));
  expect(raw).not.toContain('"inventoryQty":137');
});

test("sold counts paid and delivered orders, not unpaid, cancelled or refunded ones", async () => {
  const before = (await specOf(1)).soldCount;
  const t = Date.now();
  const add = (id: string, status: string, voided = 0) =>
    s.db.query(`INSERT INTO orders (id, email, lookup_secret_hash, spec_id, brand_name, spec_name, fulfillment_name, fulfillment_option_id, payment_name, payment_method, base_yuan, payable_yuan, status, voided, created_at, updated_at)
                VALUES (?, 'x@example.com', 'x', 1, '', '', '', 1, '', '', 1, 1, ?, ?, ?, ?)`)
      .run(id, status, voided, t, t);
  add("SOLD-1", "已支付"); add("SOLD-2", "已交付"); add("SOLD-3", "已提交"); add("SOLD-4", "已退款"); add("SOLD-5", "已支付", 1);
  expect((await specOf(1)).soldCount - before).toBe(2);
});
