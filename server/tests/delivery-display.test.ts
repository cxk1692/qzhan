// 查单页的交付内容：the lookup
// gives the customer everything delivered for their own orders, in full and
// with its kind, and nothing to anyone without the lookup password.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
}, 30_000);
afterAll(async () => {
  await s?.stop();
});

const PASSWORD = "lookup-5678";

async function deliveredOrder(credential: string, type: string) {
  const email = uniqueEmail();
  const r = await s.call("createOrder", {
    specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3,
    email, emailConfirm: email, lookupPassword: PASSWORD,
    paymentProof: `ALIPAY-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  });
  expect(r.ok).toBe(true);
  s.db.query("UPDATE orders SET status = '已交付', payment_status = '已确认', fulfillment_status = '成功', delivery_credential = ?, delivery_credential_type = ?, delivered_at = ? WHERE id = ?")
    .run(credential, type, Date.now(), r.order.id);
  return { id: r.order.id as string, email };
}

describe("delivered content in the order lookup", () => {
  test("comes back whole: long, several lines, account and password", async () => {
    const longText = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行 使用说明 https://example.com/step/${i + 1} ${"x".repeat(60)}`).join("\n");
    const account = "buyer.account@example.com\tP@ss word:with-colon 12345";
    const codes = Array.from({ length: 12 }, (_, i) => `CODE-${String(i).padStart(4, "0")}-ABCDEFGHIJKLMNOPQRSTUVWXYZ`).join("\n");
    const a = await deliveredOrder(longText, "long_text");
    const b = await deliveredOrder(account, "account");
    const c = await deliveredOrder(codes, "code");
    for (const [o, cred, type] of [[a, longText, "long_text"], [b, account, "account"], [c, codes, "code"]] as const) {
      const r = await s.call("lookupOrders", { email: o.email, lookupPassword: PASSWORD });
      expect(r.orders).toHaveLength(1);
      expect(r.orders[0].id).toBe(o.id);
      expect(r.orders[0].deliveryCredential).toBe(cred);
      expect(r.orders[0].deliveryCredentialType).toBe(type);
    }
  });

  test("orders without a stored kind say so with an empty kind", async () => {
    const o = await deliveredOrder("ONLY-ONE-CODE", "");
    const r = await s.call("lookupOrders", { email: o.email, lookupPassword: PASSWORD });
    expect(r.orders[0].deliveryCredential).toBe("ONLY-ONE-CODE");
    expect(r.orders[0].deliveryCredentialType).toBe("");
  });

  test("nothing without the right lookup password", async () => {
    const o = await deliveredOrder("SECRET-CODE-1\nSECRET-CODE-2", "code");
    const bad = await s.call("lookupOrders", { email: o.email, lookupPassword: "wrong-pass" });
    expect(bad.orders).toEqual([]);
    const other = await s.call("lookupOrders", { email: uniqueEmail(), lookupPassword: PASSWORD });
    expect(other.orders).toEqual([]);
  });
});
