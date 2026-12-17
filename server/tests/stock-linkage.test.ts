// Product ↔ stock (2026-10-20): one rule for "codes this spec can sell" in the
// storefront, checkout, delivery and wholesale; a paid order that finds the
// stock empty stays paid and is delivered when stock arrives.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
const KEY = "ws-stock-key-0001";
beforeAll(async () => {
  s = await startServer();
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.exec("DELETE FROM voucher_pools");
  const t = Date.now();
  // one code tagged with the spec but in no pool: retail and wholesale both see it
  s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, 'plain:ONLY-1', 'only-1', 'available', ?)").run(t);
  s.db.query("INSERT INTO wholesalers (name, contact, api_key, discount_rate, balance_cents, rate_limit_per_min, is_active, created_at, updated_at) VALUES ('WS2', '', ?, 0.9, 1000000000, 60, 1, ?, ?)").run(KEY, t, t);
}, 30_000);
afterAll(async () => { await s?.stop(); });

const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
const spec1 = async () => {
  const st = await s.call("getStorefront", {});
  for (const b of st.brands ?? []) for (const sp of b.specs) if (sp.id === 1) return sp;
  return null;
};
const place = () => s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` });

test("storefront and wholesale count the same codes", async () => {
  expect((await spec1())?.inventoryQty).toBe(1);
  const w = await s.call("wholesalerGetProducts", { wholesalerKey: KEY });
  expect(w.products.find((p: any) => p.specId === 1)?.stock).toBe(1);
});

test("paid with the stock gone: stays paid, waits, and is delivered when codes are imported", async () => {
  const a = await place();
  const b = await place();
  expect(a.ok && b.ok).toBe(true);
  await s.call("confirmPaid", { orderId: a.order.id, source: "admin", apiKey: OWNER_KEY });
  expect(order(a.order.id).delivery_credential).toBe("ONLY-1");
  // the storefront now says sold out, and new orders are refused
  expect((await spec1())?.inventoryQty).toBe(0);
  expect((await place()).reason).toBe("sold_out");
  // b had been placed before: its payment still counts
  const pb = await s.call("confirmPaid", { orderId: b.order.id, source: "admin", apiKey: OWNER_KEY });
  expect(pb.ok).toBe(true);
  expect(order(b.order.id)).toMatchObject({ status: "已支付", payment_status: "已确认", fulfillment_status: "待人工" });
  expect((s.db.query("SELECT COUNT(*) n FROM anomalies WHERE order_id = ? AND kind = 'paid_out_of_stock' AND resolved_at IS NULL").get(b.order.id) as any).n).toBe(1);
  // the compensation scan does not "deliver" it without a code
  expect((await s.call("adminRunCompensation", { apiKey: OWNER_KEY })).ok).toBe(true);
  expect(order(b.order.id).status).toBe("已支付");
  expect(order(b.order.id).delivery_credential).toBeNull();
  // stock arrives
  const imp = await s.call("adminImportVoucherCodes", { apiKey: OWNER_KEY, specId: 1, codes: [{ code: "NEW-2" }] });
  expect(imp.imported).toBe(1);
  expect(order(b.order.id).delivery_credential).toBe("NEW-2");
  expect((s.db.query("SELECT COUNT(*) n FROM anomalies WHERE order_id = ? AND kind = 'paid_out_of_stock' AND resolved_at IS NULL").get(b.order.id) as any).n).toBe(0);
});

test("a product hidden by its category cannot be bought through the API", async () => {
  s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, 'plain:HID-1', 'hid-1', 'available', ?)").run(Date.now());
  const cat = (s.db.query("SELECT b.category_id c FROM specs s JOIN brands b ON b.id = s.brand_id WHERE s.id = 1").get() as any).c;
  s.db.query("UPDATE categories SET is_active = 0 WHERE id = ?").run(cat);
  expect((await place()).reason).toBe("not_sellable");
  s.db.query("UPDATE categories SET is_active = 1 WHERE id = ?").run(cat);
  expect((await place()).ok).toBe(true);
});

test("restock does not buy for a product taken off sale", async () => {
  const pool = Number(s.db.query("INSERT INTO voucher_pools (name, spec_id, auto_restock, provider_key, provider_product_id) VALUES ('p', 1, 1, 'prodseller', 'X')").run().lastInsertRowid);
  s.db.exec("UPDATE specs SET is_sellable = 0 WHERE id = 1");
  const id = Number(s.db.query("INSERT INTO restock_tasks (spec_id, pool_id, product_id, qty, status, created_at) VALUES (1, ?, 'X', 1, 'pending', ?)").run(pool, Date.now()).lastInsertRowid);
  await s.call("adminProcessRestockTasks", { apiKey: OWNER_KEY });
  expect(s.db.query("SELECT status, last_error e FROM restock_tasks WHERE id = ?").get(id)).toEqual({ status: "failed", e: "spec_not_on_sale" });
  s.db.exec("UPDATE specs SET is_sellable = 1 WHERE id = 1");
});
