// 大单先放行. Above the shop's numbers an order paid on a machine's word waits for a person: counted with its cart
// and with what the same email paid in 24 hours, so splitting it up doesn't help.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { signParams } from "../src/zpay";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const ZP_KEY = "zpay-key-for-tests";
const PASSWORD = "lookup-pass-123";
let s: TestServer;
let method = 0;
const PRICE = 100; // with the seeded option's ¥30, an order is ¥130
const set = (key: string, value: string) => s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key, value });
const row = (id: string) => s.db.query("SELECT status, hold_status, hold_reason, fulfillment_status FROM orders WHERE id = ?").get(id) as { status: string; hold_status: string; hold_reason: string; fulfillment_status: string };
const pay = async (id: string, email: string) => {
  const c = await s.call("zpayCreatePayment", { orderId: id, email, lookupPassword: PASSWORD, payType: "alipay" });
  expect(c.ok).toBe(true);
  const p: Record<string, string> = { pid: "1001", out_trade_no: id, trade_no: `Z-${id}`, money: c.payableYuan, trade_status: "TRADE_SUCCESS", type: "alipay", name: "x" };
  p.sign = signParams(p, ZP_KEY);
  p.sign_type = "MD5";
  expect(await (await fetch(`${s.url}/zpay/notify?${new URLSearchParams(p)}`)).text()).toBe("success");
};
const one = async (email: string) => {
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: method, email, emailConfirm: email, lookupPassword: PASSWORD });
  expect(r.ok).toBe(true);
  return r.order.id as string;
};
const held = (id: string) => expect(row(id).hold_status).toBe("risk_pending");
const free = (id: string) => expect(row(id).hold_status).not.toBe("risk_pending");

beforeAll(async () => {
  s = await startServer({ ZPAY_PID: "1001", ZPAY_KEY: ZP_KEY, PAY_NOTIFY_BASE: "https://aiqq.io" });
  method = Number(s.db.query("INSERT INTO payment_methods (name, method_key, description, bound_instance_key, is_active, sort_order) VALUES ('ZPay', 'zpay', '', '', 1, 10)").run().lastInsertRowid);
  s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (1, ?, 9)").run(method);
  s.db.query("UPDATE specs SET price_yuan = ? WHERE id = 1").run(PRICE);
  s.db.query("UPDATE fulfillment_options SET price_delta_yuan = 0 WHERE id = 1").run();
  // this test is about amounts: the risk score has its own tests
  await set("risk_score_threshold", "1000");
  await set("risk_confirm_min", "900");
  await set("risk_confirm_max", "950");
}, 60_000);
afterAll(async () => { await s?.stop(); });

describe("大单先放行", () => {
  test("the shop's numbers are there by default and can be changed, 0 included; nonsense isn't taken", async () => {
    const st = (await s.call("adminGetPaymentSettings", { apiKey: OWNER_KEY })).settings;
    expect(st.big_order_hold_yuan ?? "2000").toBe("2000");
    expect((await set("big_order_hold_yuan", "abc")).ok).toBe(false);
    expect((await set("big_order_hold_yuan", "-1")).ok).toBe(false);
    expect((await set("big_order_hold_yuan", "0")).ok).toBe(true);
    expect((await set("big_order_hold_yuan", "250")).ok).toBe(true);
    expect((await set("big_order_hold_qty", "20")).ok).toBe(true);
  });
  test("one order over the amount waits; under it goes on", async () => {
    const small = uniqueEmail();
    const a = await one(small);
    await pay(a, small);
    free(a);
    await set("big_order_hold_yuan", "50");
    const email = uniqueEmail();
    const b = await one(email);
    await pay(b, email);
    held(b);
    expect(row(b).status).toBe("已支付");
    expect(row(b).fulfillment_status).toBe("风控审核");
    expect(row(b).hold_reason).toStartWith("大单：");
    expect(s.db.query("SELECT 1 FROM audit_log WHERE action = 'order.big_order_held' AND target = ?").get(b)).toBeTruthy();
    expect(s.db.query("SELECT 1 FROM anomalies WHERE kind = 'risk_hold' AND order_id = ?").get(b)).toBeTruthy();
    await set("big_order_hold_yuan", "250");
  });
  test("the attack that split it up: several orders from one email add up, however small each is", async () => {
    await set("big_order_hold_yuan", "300");
    const email = uniqueEmail();
    const [a, b, c] = [await one(email), await one(email), await one(email)];
    await pay(a, email);
    free(a);
    await pay(b, email);
    free(b); // ¥260
    await pay(c, email);
    held(c); // ¥390 in a day
    await set("big_order_hold_yuan", "250");
  });
  test("a person's word counts: an order confirmed by hand isn't held, and doesn't count against the next", async () => {
    const email = uniqueEmail();
    await set("big_order_hold_yuan", "50");
    const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 1, email, emailConfirm: email, lookupPassword: PASSWORD });
    expect(r.ok).toBe(true);
    const a = r.order.id as string;
    expect((await s.call("confirmPaid", { orderId: a, source: "admin", apiKey: OWNER_KEY })).ok).toBe(true);
    free(a);
    expect(row(a).status).not.toBe("待支付");
    await set("big_order_hold_yuan", "150");
    const b = await one(email);
    await pay(b, email);
    free(b); // ¥130 on its own; the ¥130 confirmed by hand isn't added
    await set("big_order_hold_yuan", "250");
  });
  test("released, it is delivered, and what was released doesn't count again", async () => {
    const email = uniqueEmail();
    await set("big_order_hold_yuan", "50");
    const a = await one(email);
    await pay(a, email);
    held(a);
    const r = await s.call("adminReleaseRiskHold", { apiKey: OWNER_KEY, orderId: a, note: "核对过", secondConfirm: true });
    expect(r.ok).toBe(true);
    expect(row(a).hold_status).toBe("risk_released");
    await set("big_order_hold_yuan", "150");
    const b = await one(email);
    await pay(b, email);
    free(b); // ¥130 on its own; the released ¥130 isn't added
    await set("big_order_hold_yuan", "250");
  });
  test("a cart over the count: every unit waits, and one release lets the whole cart go", async () => {
    await set("big_order_hold_yuan", "0");
    await set("big_order_hold_qty", "2");
    const email = uniqueEmail();
    const c = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 3 }], paymentOptionId: method, email, lookupPassword: PASSWORD });
    expect(c.ok).toBe(true);
    const lead = (c.orders?.[0]?.id ?? c.order?.id ?? c.orderIds?.[0] ?? c.leadOrderId) as string;
    await pay(lead, email);
    const ids = (s.db.query("SELECT id FROM orders WHERE cart_id = (SELECT cart_id FROM orders WHERE id = ?)").all(lead) as { id: string }[]).map((x) => x.id);
    expect(ids).toHaveLength(3);
    for (const id of ids) held(id);
    expect((await s.call("adminReleaseRiskHold", { apiKey: OWNER_KEY, orderId: ids[1]!, note: "核对过", secondConfirm: true })).ok).toBe(true);
    for (const id of ids) expect(row(id).hold_status).toBe("risk_released");
    await set("big_order_hold_qty", "20");
  });
  test("0 and 0 turn it off", async () => {
    await set("big_order_hold_yuan", "0");
    await set("big_order_hold_qty", "0");
    const email = uniqueEmail();
    const a = await one(email);
    await pay(a, email);
    free(a);
  });
});
