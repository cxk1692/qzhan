// Core order flow against the real server and a fresh database:
//   place order → look it up → confirm payment → fulfilment → refund,
// plus the unpaid-timeout cancel and the maintenance switch.
// Seed data (migrations): spec 1 "Plus" (manual stock 20) with fulfilment
// option 2 "开卡自付" (manual, no fields) and payment options 1 USDT / 2 支付宝.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
}, 30_000);
afterAll(async () => {
  await s?.stop();
});

const PASSWORD = "lookup-1234";
const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
const stock = () => (s.db.query("SELECT inventory_qty FROM specs WHERE id = 1").get() as any).inventory_qty as number;

async function place(extra: Record<string, unknown> = {}) {
  const email = uniqueEmail();
  const r = await s.call("createOrder", {
    specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3,
    email, emailConfirm: email, lookupPassword: PASSWORD,
    paymentProof: `ALIPAY-${Date.now()}-${Math.random().toString(36).slice(2)}`, ...extra,
  });
  return { r, email };
}

describe("placing an order", () => {
  test("creates a submitted order awaiting payment check", async () => {
    const { r } = await place();
    expect(r.ok).toBe(true);
    const o = order(r.order.id);
    expect(o.status).toBe("已提交");
    expect(o.payment_status).toBe("待核验");
    expect(o.payable_yuan).toBe(146 + 30);
    expect(o.lookup_secret_hash).not.toContain(PASSWORD);
  });

  test("USDT orders get a unique 6-decimal amount", async () => {
    const a = (await place({ paymentOptionId: 1, paymentProof: undefined })).r.order.id;
    const b = (await place({ paymentOptionId: 1, paymentProof: undefined })).r.order.id;
    const [oa, ob] = [order(a), order(b)];
    expect(oa.usdt_amount).toMatch(/^\d+\.\d{6}$/);
    expect(oa.usdt_amount).not.toBe(ob.usdt_amount);
    const rate = Number(oa.usdt_rate);
    expect(rate).toBeGreaterThan(6.64);
    expect(rate).toBeLessThanOrEqual(6.65);
  });

  test("rejects a mistyped confirmation email", async () => {
    const r = await s.call("createOrder", {
      specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3,
      email: "a@example.com", emailConfirm: "b@example.com", lookupPassword: PASSWORD,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("email_confirm_mismatch");
  });

  test("rejects a blacklisted email", async () => {
    const email = uniqueEmail();
    s.db.query("INSERT INTO blacklist (type, value, reason, created_at) VALUES ('email', ?, 'test', ?)").run(email, Date.now());
    const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, lookupPassword: PASSWORD });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("blacklisted");
  });

  test("only accepts the options the storefront lists for this spec", async () => {
    // spec 1 lists library methods; id 2 is the drill-only USDT method of another spec
    // (and, in the old per-spec table, id 2 was spec 1's 支付宝 — the old lookup took that)
    const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 2, email: uniqueEmail(), lookupPassword: PASSWORD });
    expect(r.reason).toBe("bad_option");
    // spec 2 does not offer 开卡自付 (library id 1)
    const r2 = await s.call("createOrder", { specId: 2, fulfillmentOptionId: 1, paymentOptionId: 1, email: uniqueEmail(), lookupPassword: PASSWORD });
    expect(r2.reason).toBe("bad_option");
  });

  test("rejects a spec that is not for sale", async () => {
    const r = await s.call("createOrder", { specId: 3, fulfillmentOptionId: 2, paymentOptionId: 2, email: uniqueEmail(), lookupPassword: PASSWORD });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("not_sellable");
  });
});

describe("looking up orders", () => {
  test("needs the right password", async () => {
    const { r, email } = await place();
    const good = await s.call("lookupOrders", { email, lookupPassword: PASSWORD });
    expect(good.orders.map((o: any) => o.id)).toEqual([r.order.id]);
    const bad = await s.call("lookupOrders", { email, lookupPassword: "wrong-pass" });
    expect(bad.orders).toEqual([]);
  });
});

describe("confirming payment", () => {
  test("is refused without an admin key", async () => {
    const { r } = await place();
    const res = await s.call("confirmPaid", { orderId: r.order.id, source: "admin" });
    expect(res.ok).toBe(false);
    expect(res.reason).toStartWith("forbidden");
    expect(order(r.order.id).status).toBe("已提交");
  });

  test("is refused with a wrong key", async () => {
    const { r } = await place();
    const res = await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: "not-the-key" });
    expect(res.ok).toBe(false);
    expect(order(r.order.id).status).toBe("已提交");
  });

  test("moves the order to paid and only once", async () => {
    const { r } = await place();
    const first = await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
    expect(first.ok).toBe(true);
    const o = order(r.order.id);
    expect(["已支付", "已交付"]).toContain(o.status);
    expect(o.payment_status).toBe("已确认");
    expect(o.paid_source).toBe("admin");
    const again = await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
    expect(again.ok).toBe(false);
    expect(again.reason).toStartWith("illegal_from_");
  });

  test("an order cannot be marked delivered directly", async () => {
    const { r } = await place();
    const res = await s.call("attemptDirectDeliver", { orderId: r.order.id });
    expect(res.ok).toBe(false);
    expect(order(r.order.id).status).toBe("已提交");
  });
});

describe("refunds", () => {
  test("need a key and a second confirmation, then restore stock", async () => {
    const { r } = await place();
    await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
    const afterPaid = stock();

    const noKey = await s.call("refundOrder", { orderId: r.order.id, secondConfirm: true });
    expect(noKey.ok).toBe(false);
    const noConfirm = await s.call("refundOrder", { orderId: r.order.id, apiKey: OWNER_KEY, reason: "test" });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.reason).toStartWith("second_confirm_required");

    const ok = await s.call("refundOrder", { orderId: r.order.id, apiKey: OWNER_KEY, reason: "customer asked", secondConfirm: true });
    expect(ok.ok).toBe(true);
    expect(order(r.order.id).status).toBe("已退款");
    const rec = s.db.query("SELECT amount_yuan, reason FROM refund_records WHERE order_id = ?").all(r.order.id) as any[];
    expect(rec).toEqual([{ amount_yuan: 176, reason: "customer asked" }]);
    expect(stock()).toBeGreaterThanOrEqual(afterPaid);

    const twice = await s.call("refundOrder", { orderId: r.order.id, apiKey: OWNER_KEY, reason: "again", secondConfirm: true });
    expect(twice.ok).toBe(false);
    expect(twice.reason).toBe("already_refunded");
  });
});

describe("unpaid timeout cancel", () => {
  const age = (id: string, hours: number) =>
    s.db.query("UPDATE orders SET created_at = ? WHERE id = ?").run(Date.now() - hours * 3600_000, id);

  test("cancels an old order with no payment proof", async () => {
    const { r } = await place({ paymentProof: undefined });
    age(r.order.id, 30);
    const res = await s.call("cancelStaleUnpaidOrder", { apiKey: OWNER_KEY, orderId: r.order.id, hours: 24, checked: "test" });
    expect(res).toEqual({ ok: true, reason: "cancelled" });
    const o = order(r.order.id);
    expect(o.voided).toBe(1);
    expect(o.payment_status).toBe("已取消");
  });

  test("keeps orders that are recent, have a proof, or are already paid", async () => {
    const recent = (await place({ paymentProof: undefined })).r.order.id;
    const withProof = (await place()).r.order.id;
    age(withProof, 30);
    const paid = (await place({ paymentProof: undefined })).r.order.id;
    await s.call("confirmPaid", { orderId: paid, source: "admin", apiKey: OWNER_KEY });
    age(paid, 30);

    const go = (orderId: string) => s.call("cancelStaleUnpaidOrder", { apiKey: OWNER_KEY, orderId, hours: 24 });
    expect((await go(recent)).reason).toBe("too_recent");
    expect((await go(withProof)).reason).toBe("has_payment_proof");
    expect((await go(paid)).reason).toStartWith("state_changed_");
    for (const id of [recent, withProof, paid]) expect(order(id).voided).toBe(0);
  });

  test("needs an admin key", async () => {
    const { r } = await place({ paymentProof: undefined });
    age(r.order.id, 30);
    const res = await s.call("cancelStaleUnpaidOrder", { apiKey: "nope-nope", orderId: r.order.id, hours: 24 });
    expect(res.ok).toBe(false);
    expect(order(r.order.id).voided).toBe(0);
  });
});

describe("maintenance switch", () => {
  test("closes the shop but keeps admin, callbacks and health open", async () => {
    const flag = join(s.dir, "MAINTENANCE");
    writeFileSync(flag, "");
    await Bun.sleep(3200); // flag is re-read every 3 s
    try {
      const page = await fetch(`${s.url}/`);
      expect(page.status).toBe(503);
      expect(await page.text()).toContain("系统升级中");
      expect((await s.raw("createOrder", {})).status).toBe(503);
      expect((await s.raw("wholesalerGetBalance", {})).status).toBe(503);
      expect((await s.raw("agentPortalLogin", {})).status).toBe(503);
      expect((await fetch(`${s.url}/healthz`)).status).toBe(200);
      expect((await s.raw("getContactMethods", {})).status).toBe(200);
      const admin = await s.call("adminListJobs", { apiKey: OWNER_KEY });
      expect(admin.ok).toBe(true);
      // payment callback still reaches its handler (it rejects the bad signature itself)
      expect((await fetch(`${s.url}/zpay/notify?out_trade_no=x`)).status).not.toBe(503);
    } finally {
      rmSync(flag);
    }
    await Bun.sleep(3200);
    expect(existsSync(flag)).toBe(false);
    expect((await fetch(`${s.url}/`)).status).toBe(200);
  }, 15_000);
});

describe("manual products", () => {
  test("paying does not mark the order delivered or email a placeholder credential", async () => {
    s.db.exec("UPDATE specs SET inventory_mode = 'manual', inventory_qty = 50 WHERE id = 1");
    const { r } = await place(); // fulfilment option 2 = 人工办理 (manual-main)
    await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
    const o = order(r.order.id);
    expect(o.status).toBe("已支付");
    expect(o.fulfillment_status).toBe("待人工");
    const mails = s.db.query("SELECT template_key FROM email_logs WHERE order_ref = ?").all(r.order.id) as any[];
    expect(mails.map((m) => m.template_key)).not.toContain("order_delivered");
  });

  test("the operator completes it in the admin; then it is delivered", async () => {
    const { r } = await place();
    await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
    const step = s.db.query("SELECT id FROM fulfillment_steps WHERE order_id = ? AND status = '待人工'").get(r.order.id) as any;
    const done = await s.call("adminManualCompleteStep", { apiKey: OWNER_KEY, stepId: step.id, reason: "已办理", secondConfirm: true });
    expect(done.ok).toBe(true);
    expect(order(r.order.id).status).toBe("已交付");
  });
});
