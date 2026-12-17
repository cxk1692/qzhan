// Payment gateways as plug-ins (2026-10-20): one set of order rules for all
// redirect gateways, credentials from an admin instance (or the old env vars),
// callbacks at /pay/notify/<instance>. Callbacks here are signed like the real
// gateways sign them.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { xunhuSign } from "../src/xunhu";
import { signParams } from "../src/zpay";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const XH_SECRET = "xh-secret-test";
const ZP_KEY = "zp-key-test";
const created: Record<string, string>[] = [];
const xunhu = Bun.serve({
  port: 0,
  async fetch(req) {
    const form = await req.formData();
    const p: Record<string, string> = {};
    form.forEach((v, k) => { p[k] = String(v); });
    created.push(p);
    return Response.json({ errcode: 0, url: `https://pay.example/xh/${p.trade_order_id}` });
  },
});

let s: TestServer;
let xhOpt = 0;
let zpOpt = 0;
beforeAll(async () => {
  s = await startServer({ ZPAY_PID: "1001", ZPAY_KEY: ZP_KEY, PAY_NOTIFY_BASE: "https://aiqq.io" });
  s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('xh-1', '虎皮椒主号', 'xunhu', 'live', 1, ?, ?)")
    .run(`http://127.0.0.1:${xunhu.port}`, JSON.stringify({ api_key: "appid-1", api_secret: XH_SECRET }));
  // spec 1 lists library payment methods: add two and tick them for the spec
  xhOpt = Number(s.db.query("INSERT INTO payment_methods (name, method_key, description, bound_instance_key, is_active, sort_order) VALUES ('微信支付', 'xunhu', '', 'xh-1', 1, 9)").run().lastInsertRowid);
  zpOpt = Number(s.db.query("INSERT INTO payment_methods (name, method_key, description, bound_instance_key, is_active, sort_order) VALUES ('ZPay', 'zpay', '', '', 1, 10)").run().lastInsertRowid);
  for (const id of [xhOpt, zpOpt]) s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (1, ?, ?)").run(id, id);
}, 30_000);
afterAll(async () => {
  await s?.stop();
  xunhu.stop(true);
});

const PASSWORD = "lookup-1234";
const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
const anomalies = (id: string, kind: string) => (s.db.query("SELECT COUNT(*) n FROM anomalies WHERE order_id = ? AND kind = ?").get(id, kind) as any).n as number;
async function place(paymentOptionId: number) {
  const email = uniqueEmail();
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId, email, emailConfirm: email, lookupPassword: PASSWORD });
  expect(r.ok).toBe(true);
  return { id: r.order.id as string, email };
}
function xhCallback(orderId: string, totalFee: string, txn = `wx-${orderId}`, secret = XH_SECRET) {
  const p: Record<string, string> = { trade_order_id: orderId, total_fee: totalFee, transaction_id: txn, status: "OD", plugins: "wechat", appid: "appid-1", time: "1", nonce_str: "n" };
  p.hash = xunhuSign(p, secret);
  return fetch(`${s.url}/pay/notify/xh-1`, { method: "POST", body: new URLSearchParams(p) });
}

describe("虎皮椒 through an admin instance", () => {
  test("create uses the instance and fixes the amount; the signed callback pays once", async () => {
    const o = await place(xhOpt);
    expect(order(o.id).status).toBe("待支付");
    expect(order(o.id).payment_instance_key).toBe("xh-1");
    const c = await s.call("xunhuCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD, origin: "https://evil.example" });
    expect(c.ok).toBe(true);
    expect(c.payUrl).toBe(`https://pay.example/xh/${o.id}`);
    expect(c.payableYuan).toBe("181.28"); // 176 × 1.03
    const sent = created.at(-1)!;
    expect(sent.notify_url).toBe("https://aiqq.io/pay/notify/xh-1");
    expect(sent.return_url).toStartWith("https://aiqq.io/#/order/"); // not the foreign origin
    expect(order(o.id).gateway_payable).toBe("181.28");

    // the fee rate changes while the pay page is open: the callback still matches
    s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('xunhu_fee_rate', '0.05')");
    expect(await (await xhCallback(o.id, "181.28")).text()).toBe("success");
    expect(order(o.id)).toMatchObject({ status: expect.stringMatching(/已支付|已交付/), payment_proof: `xunhu:wx-${o.id}`, paid_source: "xunhu" });
    // retried callback: acknowledged, nothing happens twice
    expect(await (await xhCallback(o.id, "181.28")).text()).toBe("success");
    expect(anomalies(o.id, "double_payment")).toBe(0);
    s.db.exec("DELETE FROM settings WHERE key = 'xunhu_fee_rate'");
  });

  test("a bad signature or a wrong amount is refused", async () => {
    const o = await place(xhOpt);
    await s.call("xunhuCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    expect(await (await xhCallback(o.id, "181.28", "wx-x", "wrong-secret")).text()).toBe("failed");
    expect(await (await xhCallback(o.id, "1.00")).text()).toBe("failed");
    expect(order(o.id).status).toBe("待支付");
  });

  test("an order cancelled by the 5-minute timeout is revived by the callback and paid", async () => {
    const o = await place(xhOpt);
    await s.call("xunhuCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    s.db.query("UPDATE orders SET voided = 1, payment_status = '已取消', updated_at = ? WHERE id = ?").run(Date.now() - 60_000, o.id);
    expect(await (await xhCallback(o.id, "181.28")).text()).toBe("success");
    expect(order(o.id)).toMatchObject({ voided: 0, status: expect.stringMatching(/已支付|已交付/) });
  });

  // 2026-11-02 (code check 3): the timeout cancel gave the coupon use back; coming back, the order takes it again
  // within the coupon's limits, or does not come back (the late money goes to 取消后收到付款).
  const coupon = async (code: string, maxUses: number) => expect((await s.call("adminUpsertCoupon", { apiKey: OWNER_KEY, code, couponType: "amount_off", discountYuan: 10, maxUses })).ok).toBe(true);
  const used = (code: string) => (s.db.query("SELECT used_count n FROM coupons WHERE code = ?").get(code) as { n: number }).n;
  const placeWith = async (couponCode: string) => {
    const email = uniqueEmail();
    const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: xhOpt, email, emailConfirm: email, lookupPassword: PASSWORD, couponCode });
    expect(r.ok).toBe(true);
    await s.call("xunhuCreatePayment", { orderId: r.order.id, email, lookupPassword: PASSWORD });
    return { id: r.order.id as string, email };
  };
  const timeOut = async (id: string) => {
    s.db.query("UPDATE orders SET created_at = ? WHERE id = ?").run(Date.now() - 31 * 60_000, id);
    expect((await s.call("cleanupExpiredPendingOrders", { apiKey: OWNER_KEY })).ok).toBe(true);
    expect(order(id)).toMatchObject({ voided: 1, payment_status: "已取消" });
  };

  test("paid after the timeout: the coupon is taken again; with no use left the order is not revived and is flagged", async () => {
    await coupon("AGAIN5", 5);
    const a = await placeWith("AGAIN5");
    await timeOut(a.id);
    expect(used("AGAIN5")).toBe(0); // given back by the cancel
    expect(await (await xhCallback(a.id, order(a.id).gateway_payable)).text()).toBe("success");
    expect(order(a.id)).toMatchObject({ voided: 0, status: expect.stringMatching(/已支付|已交付/) });
    expect(used("AGAIN5")).toBe(1);
    expect((s.db.query("SELECT COUNT(*) n FROM coupon_redemptions WHERE order_id = ?").get(a.id) as { n: number }).n).toBe(1);

    await coupon("ONCE1", 1);
    const b = await placeWith("ONCE1");
    await timeOut(b.id);
    const c = await placeWith("ONCE1"); // someone else takes the use that came back
    expect(used("ONCE1")).toBe(1);
    expect(await (await xhCallback(b.id, order(b.id).gateway_payable)).text()).toBe("success");
    expect(order(b.id)).toMatchObject({ voided: 1, payment_proof: `xunhu:wx-${b.id}` });
    expect(used("ONCE1")).toBe(1); // not used twice
    expect(anomalies(b.id, "paid_after_cancel")).toBe(1);
    expect((s.db.query("SELECT detail FROM anomalies WHERE order_id = ? AND kind = 'paid_after_cancel'").get(b.id) as { detail: string }).detail).toContain("优惠券 ONCE1 已经用完");
    expect(order(c.id).voided).toBe(0);
  });

  test("去支付 again after the timeout: refused when the coupon has no use left, taken again when it has", async () => {
    await coupon("ONCE2", 1);
    const a = await placeWith("ONCE2");
    await timeOut(a.id);
    await placeWith("ONCE2");
    const r = await s.call("xunhuCreatePayment", { orderId: a.id, email: a.email, lookupPassword: PASSWORD });
    expect([r.ok, r.reason.startsWith("coupon_used_up")]).toEqual([false, true]);
    expect([order(a.id).voided, used("ONCE2")]).toEqual([1, 1]);

    await coupon("AGAIN6", 5);
    const b = await placeWith("AGAIN6");
    await timeOut(b.id);
    expect((await s.call("xunhuCreatePayment", { orderId: b.id, email: b.email, lookupPassword: PASSWORD })).ok).toBe(true);
    expect([order(b.id).voided, used("AGAIN6")]).toEqual([0, 1]);
  });

  test("money for an order cancelled long ago is flagged, never dropped and never delivered", async () => {
    const o = await place(xhOpt);
    await s.call("xunhuCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    s.db.query("UPDATE orders SET voided = 1, payment_status = '已取消', updated_at = ? WHERE id = ?").run(Date.now() - 3 * 86_400_000, o.id);
    expect(await (await xhCallback(o.id, "181.28")).text()).toBe("success");
    expect(order(o.id)).toMatchObject({ voided: 1, status: "待支付", payment_proof: `xunhu:wx-${o.id}` });
    expect(anomalies(o.id, "paid_after_cancel")).toBe(1);
  });

  test("a second, different payment for a paid order is flagged for a refund", async () => {
    const o = await place(xhOpt);
    await s.call("xunhuCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    await xhCallback(o.id, "181.28", "wx-first");
    expect(await (await xhCallback(o.id, "181.28", "wx-second")).text()).toBe("success");
    expect(anomalies(o.id, "double_payment")).toBe(1);
  });

  test("an order in 待支付 cannot be paid with a hand-typed proof", async () => {
    const o = await place(xhOpt);
    const r = await s.call("submitPaymentProof", { orderId: o.id, email: o.email, lookupPassword: PASSWORD, paymentProof: "FAKE-123" });
    expect(r.reason).toStartWith("api_payment_no_proof");
  });
});

describe("ZPay with the old environment variables", () => {
  test("legacy route still works", async () => {
    const o = await place(zpOpt);
    const c = await s.call("zpayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD, payType: "alipay" });
    expect(c.ok).toBe(true);
    expect(c.payableYuan).toBe("179.52"); // 176 × 1.02
    const u = new URL(c.payUrl);
    expect(u.searchParams.get("money")).toBe("179.52");
    expect(u.searchParams.get("notify_url")).toBe("https://aiqq.io/zpay/notify");
    const p: Record<string, string> = { pid: "1001", out_trade_no: o.id, trade_no: `Z-${o.id}`, money: "179.52", trade_status: "TRADE_SUCCESS", type: "alipay", name: "x" };
    p.sign = signParams(p, ZP_KEY);
    p.sign_type = "MD5";
    const res = await fetch(`${s.url}/zpay/notify?${new URLSearchParams(p)}`);
    expect(await res.text()).toBe("success");
    expect(order(o.id).payment_proof).toBe(`zpay:Z-${o.id}`);
    // a callback for another merchant id is refused even with a valid signature
    const o2 = await place(zpOpt);
    await s.call("zpayCreatePayment", { orderId: o2.id, email: o2.email, lookupPassword: PASSWORD, payType: "alipay" });
    const q: Record<string, string> = { pid: "9999", out_trade_no: o2.id, trade_no: "Z2", money: "179.52", trade_status: "TRADE_SUCCESS" };
    q.sign = signParams(q, ZP_KEY);
    expect((await fetch(`${s.url}/zpay/notify?${new URLSearchParams(q)}`)).status).toBe(400);
    expect(order(o2.id).status).toBe("待支付");
  });

  test("unknown instance on the generic route is 404", async () => {
    expect((await fetch(`${s.url}/pay/notify/nope`, { method: "POST" })).status).toBe(404);
  });
});
