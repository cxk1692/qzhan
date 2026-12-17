// 2026-10-26: a cart of 10 items was scored as 10 orders by the "same email / same device, many orders
// in an hour" risk signals and went to review. One cart (one payment) now counts as one purchase;
// several separate payments still count one each.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
  s.db.exec("UPDATE specs SET max_per_order = 10 WHERE id = 1");
}, 60_000);
afterAll(async () => { await s?.stop(); });

const reasonsOf = (cartId: string) => (s.db.query("SELECT risk_reasons r FROM orders WHERE cart_id = ?").all(cartId) as { r: string }[]).flatMap((x) => JSON.parse(x.r) as string[]);
const cart = (email: string, device: string, qty: number) => s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: qty }], paymentOptionId: 3, email, lookupPassword: "lookup-1234", deviceCode: device });

test("one cart of 10 items is one purchase: no 'many orders' risk", async () => {
  const r = await cart(uniqueEmail(), "dev-cart-risk-1", 10);
  expect(r.reason).toBe("created");
  const reasons = reasonsOf(r.cartId);
  expect(reasons.some((x) => x.includes("1小时内"))).toBe(false);
});

test("separate payments still count: the 4th purchase in an hour from one email is flagged", async () => {
  const email = uniqueEmail();
  let last = "";
  for (let i = 0; i < 4; i++) {
    const r = await cart(email, `dev-cart-risk-2-${i}`, 2);
    expect(r.reason).toBe("created");
    last = r.cartId;
  }
  expect(reasonsOf(last).some((x) => x.includes("同一邮箱1小时内3次购买"))).toBe(true);
});
