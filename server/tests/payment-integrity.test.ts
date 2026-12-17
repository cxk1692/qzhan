// Payment integrity (2026-10-20): amounts and rates come from the server,
// a payment proof can be used once across the whole site, and customer GPT
// sessions are not kept.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
}, 30_000);
afterAll(async () => {
  await s?.stop();
});

const PASSWORD = "lookup-1234";
const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
const usdtOrder = (pinnedRate?: string) =>
  s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 1, email: uniqueEmail(), lookupPassword: PASSWORD, ...(pinnedRate ? { pinnedRate } : {}) });

describe("the rate sent by the browser", () => {
  test("a forged rate is ignored", async () => {
    const r = await usdtOrder("1000");
    const o = order(r.order.id);
    // seed: global_usdt_rate 7 → payable 176 ≈ 25–27 USDT, never 0.176
    expect(Number(o.usdt_amount)).toBeGreaterThan(20);
    expect(Number(o.usdt_rate)).toBeLessThan(10);
  });

  test("the quoted rate is kept when it matches the server", async () => {
    const r = await usdtOrder("7");
    const o = order(r.order.id);
    expect(o.usdt_rate).toBe("7");
    expect(o.usdt_amount).toBe((176 / 7).toFixed(6));
  });

  test("a rate within 2% is accepted, beyond 2% is not", async () => {
    expect(order((await usdtOrder("7.1")).order.id).usdt_rate).toBe("7.1");
    expect(order((await usdtOrder("7.5")).order.id).usdt_rate).not.toBe("7.5");
  });
});

describe("one proof, one order", () => {
  const TX = "0x" + "ab".repeat(32);
  const alipay = (proof?: string) =>
    s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: PASSWORD, ...(proof ? { paymentProof: proof } : {}) });

  test("the same tx hash in another letter case is refused", async () => {
    const first = await alipay(TX);
    expect(first.ok).toBe(true);
    expect(order(first.order.id).payment_proof).toBe(TX);
    const second = await alipay(TX.toUpperCase().replace("0X", "0x"));
    expect(second.ok).toBe(false);
    expect(second.reason).toStartWith("proof_already_used");
  });

  test("a proof submitted later is checked against every order", async () => {
    const email = uniqueEmail();
    const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, lookupPassword: PASSWORD });
    const res = await s.call("submitPaymentProof", { orderId: r.order.id, email, lookupPassword: PASSWORD, paymentProof: TX.toUpperCase().replace("0X", "0x") });
    expect(res.ok).toBe(false);
    expect(order(r.order.id).payment_proof).toBeNull();
  });

  test("a proof already used by a wholesaler recharge is refused", async () => {
    const tx = "0x" + "cd".repeat(32);
    s.db.query("INSERT INTO wholesaler_ledger (wholesaler_id, kind, amount_cents, balance_after_cents, ref_id, note, created_at) VALUES (1, 'recharge', 1, 1, ?, '', ?)").run(tx, Date.now());
    const r = await alipay(tx);
    expect(r.ok).toBe(false);
  });
});

describe("GPT sessions are not kept", () => {
  test("finished, refunded, cancelled and old orders lose their session; waiting ones keep it", async () => {
    const t = Date.now();
    const ins = (id: string, status: string, pay: string, ful: string, createdAt: number) =>
      s.db
        .query(
          `INSERT INTO gpt_subscriptions (id, email, lookup_secret_hash, plan_type, plan_name, session_json_enc, status, payment_status, fulfillment_status, email_status, idempotency_key, created_at, updated_at)
           VALUES (?, 'a@example.com', 'x', 'gpt-plus', '', 'enc:secret', ?, ?, ?, '待发', 'k-' || ?1, ?, ?)`,
        )
        .run(id, status, pay, ful, createdAt, createdAt);
    ins("G-done", "已交付", "已确认", "成功", t);
    ins("G-refund", "已退款", "已确认", "失败", t);
    ins("G-old", "已提交", "待核验", "排队", t - 8 * 86400_000);
    ins("G-wait", "已提交", "待核验", "排队", t);
    ins("G-retry", "已支付", "已确认", "失败", t);
    s.db.exec(await Bun.file(new URL("../drizzle/0071_gpt_session_purge.sql", import.meta.url)).text());
    const sess = (id: string) => (s.db.query("SELECT session_json_enc v FROM gpt_subscriptions WHERE id = ?").get(id) as any).v;
    expect(sess("G-done")).toBe("");
    expect(sess("G-refund")).toBe("");
    expect(sess("G-old")).toBe("");
    expect(sess("G-wait")).toBe("enc:secret");
    expect(sess("G-retry")).toBe("enc:secret");
  });
});
