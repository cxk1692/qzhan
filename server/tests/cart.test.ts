// Cart: one payment, one sub-order per item. The
// lead order carries the payment; confirming any item pays the whole cart;
// items in stock go out at once, the rest when stock arrives; one email.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
const addCodes = (codes: string[]) => {
  const t = Date.now();
  for (const c of codes) s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, ?, ?, 'available', ?)").run(`plain:${c}`, c, t);
};
beforeAll(async () => {
  s = await startServer();
  s.db.exec("UPDATE specs SET inventory_mode = 'pool', max_per_order = 10 WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.exec("DELETE FROM voucher_pools");
  addCodes(["CART-A", "CART-B", "CART-C"]);
}, 60_000);
afterAll(async () => { await s?.stop(); });

const orders = (cartId: string) => s.db.query("SELECT id, status, payment_status ps, fulfillment_status fs, delivery_credential cred, payable_yuan p, usdt_amount u, voided FROM orders WHERE cart_id = ? ORDER BY id").all(cartId) as any[];
const mails = (ref: string) => (s.db.query("SELECT template_key k FROM email_logs WHERE order_ref = ?").all(ref) as any[]).map((r) => r.k);

let cartId = "";
let lead = "";
test("five of one item: five sub-orders under one cart; the lead carries the payment", async () => {
  const email = uniqueEmail();
  const r = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 5 }], paymentOptionId: 3, email, lookupPassword: "lookup-1234" });
  expect(r.reason).toBe("created");
  cartId = r.cartId; lead = r.leadOrderId;
  const rows = orders(cartId);
  expect(rows.length).toBe(5);
  expect(rows.some((o) => o.id === lead)).toBe(true);
  const each = rows[0].p;
  expect(r.payableYuan).toBe(5 * each);
  const cart = s.db.query("SELECT lead_order_id l, item_count n, payable_yuan p FROM carts WHERE id = ?").get(cartId) as any;
  expect(cart).toEqual({ l: lead, n: 5, p: 5 * each });
  // the others are paid through the lead, not five separate proofs to check
  expect(rows.filter((o) => o.id !== lead).every((o) => o.ps === "随主单付款")).toBe(true);
});

test("confirming any item pays the whole cart: 3 in stock go out, 2 wait for stock; one email", async () => {
  const follower = orders(cartId).find((o) => o.id !== lead).id;
  const paid = await s.call("confirmPaid", { orderId: follower, source: "admin", apiKey: OWNER_KEY });
  expect(paid.ok).toBe(true);
  const rows = orders(cartId);
  expect(rows.filter((o) => o.status === "已交付").map((o) => o.cred).sort()).toEqual(["CART-A", "CART-B", "CART-C"]);
  expect(rows.filter((o) => o.status === "已支付").length).toBe(2);
  // one delivery email for the cart (the delivery template, since the 2026-10-21 email rework)
  expect(mails(cartId)).toEqual(["order_delivered"]);
  for (const o of rows) expect(mails(o.id).filter((k: string) => k === "order_paid" || k === "order_delivered")).toEqual([]);
  // the email tick sends no 正在办理 for a cart: its email already says 2 are coming
  await s.call("emailTick", { apiKey: OWNER_KEY });
  expect(mails(cartId)).toEqual(["order_delivered"]);
});

test("stock arriving later delivers the rest in one restock email", async () => {
  addCodes(["CART-D", "CART-E"]);
  const r = await s.call("adminRetryOutOfStock", { apiKey: OWNER_KEY });
  expect(r.ok).toBe(true);
  const rows = orders(cartId);
  expect(rows.every((o) => o.status === "已交付")).toBe(true);
  // nothing of the cart waits any more: the next email tick sends one restock email for both
  const tick = await s.call("emailTick", { apiKey: OWNER_KEY });
  expect(tick.backfills).toBe(1);
  expect(mails(cartId)).toEqual(["order_delivered", "order_backfill"]);
  expect((s.db.query("SELECT COUNT(*) n FROM orders WHERE cart_id = ? AND delivery_mailed_at IS NULL").get(cartId) as any).n).toBe(0);
  // and the compensation scan does not mail the cart's items again
  await s.call("adminRunCompensation", { apiKey: OWNER_KEY });
  for (const o of rows) expect(mails(o.id)).toEqual([]);
});

test("a spec's per-order limit is enforced", async () => {
  s.db.exec("UPDATE specs SET max_per_order = 3 WHERE id = 1");
  const shown = (await s.call("getStorefront", {})).brands.flatMap((b: any) => b.specs).find((x: any) => x.id === 1);
  expect(shown.maxPerOrder).toBe(3);
  const r = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 2 }, { specId: 1, fulfillmentOptionId: 1, quantity: 2 }], paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234" });
  expect(r.ok).toBe(false);
  expect(r.reason).toStartWith("over_max_per_order");
  s.db.exec("UPDATE specs SET max_per_order = 10 WHERE id = 1");
});

test("the cart switch of the order code cannot be used from outside", async () => {
  addCodes(["CART-F"]);
  const res = await s.raw("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}`, _cart: { cartId: "CART-EVIL", lead: false, lookupHash: "x" } });
  const body: any = await res.json();
  const row = s.db.query("SELECT cart_id c, lookup_secret_hash h FROM orders WHERE id = ?").get(body.data.order.id) as any;
  expect(row.c).toBeNull();
  expect(row.h).not.toBe("x");
});
