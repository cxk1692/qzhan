// Coupons and stock (2026-10-20): no oversell, no double use of the last
// coupon, coupon uses come back on every cancel, codes go only to their own
// product, and a refunded order's code is not sold again.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
}, 30_000);
afterAll(async () => {
  await s?.stop();
});

const PASSWORD = "lookup-1234";
const place = (extra: Record<string, unknown> = {}) =>
  s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: PASSWORD, ...extra });
const pay = (orderId: string) => s.call("confirmPaid", { orderId, source: "admin", apiKey: OWNER_KEY });
const coupon = (code: string, extra: Record<string, unknown> = {}) =>
  s.call("adminUpsertCoupon", { apiKey: OWNER_KEY, code, name: code, couponType: "amount_off", discountYuan: 10, ...extra });
const used = (code: string) => (s.db.query("SELECT used_count n FROM coupons WHERE code = ?").get(code) as any).n as number;

describe("coupons", () => {
  test("the last use cannot be taken twice by orders placed at the same time", async () => {
    await coupon("LAST1", { maxUses: 1 });
    const results = await Promise.all(Array.from({ length: 5 }, () => place({ couponCode: "LAST1" })));
    expect(results.filter((r) => r.ok).length).toBe(1);
    expect(used("LAST1")).toBe(1);
  });

  test("cancelling in the admin gives the use back", async () => {
    await coupon("BACK1", { maxUses: 1 });
    const r = await place({ couponCode: "BACK1" });
    expect(used("BACK1")).toBe(1);
    const c = await s.call("adminCancelOrder", { apiKey: OWNER_KEY, orderId: r.order.id, reason: "test", secondConfirm: true });
    expect(c.ok).toBe(true);
    expect(used("BACK1")).toBe(0);
    expect((await place({ couponCode: "BACK1" })).ok).toBe(true);
  });

  test("one per email also covers +tags and Gmail dots", async () => {
    await coupon("ONEPER", { perEmailMax: 1 });
    expect((await place({ couponCode: "ONEPER", email: "jane.doe@gmail.com" })).ok).toBe(true);
    const again = await place({ couponCode: "ONEPER", email: "janedoe+2@gmail.com" });
    expect(again.ok).toBe(false);
    expect(again.reason).toBe("coupon_per_email_used_up");
  });
});

describe("stock", () => {
  test("the last manual unit is sold once; the other payments wait for stock", async () => {
    s.db.exec("UPDATE specs SET inventory_mode = 'manual', inventory_qty = 1 WHERE id = 1");
    const orders = await Promise.all(Array.from({ length: 4 }, () => place()));
    const paid = await Promise.all(orders.map((o) => pay(o.order.id)));
    // every payment counts (the money is in) ...
    expect(paid.filter((p) => p.ok).length).toBe(4);
    // ... but only one of them gets the unit; the others wait in the manual queue.
    // (2026-10-21, 2B: the count itself comes off when that order is delivered.)
    const ids = orders.map((o) => o.order.id);
    const claimed = (s.db.query(`SELECT COUNT(*) n FROM inventory_ledger WHERE kind = 'deduct_pending' AND order_id IN (${ids.map(() => "?").join(",")})`).get(...ids) as any).n;
    expect(claimed).toBe(1);
    const deducts = (s.db.query(`SELECT COUNT(*) n FROM inventory_ledger WHERE kind = 'deduct' AND order_id IN (${ids.map(() => "?").join(",")})`).get(...ids) as any).n;
    const qty = (s.db.query("SELECT inventory_qty q FROM specs WHERE id = 1").get() as any).q;
    expect([deducts, qty]).toEqual(deducts === 1 ? [1, 0] : [0, 1]); // delivered at once, or still to deliver
    const waiting = (s.db.query(`SELECT COUNT(*) n FROM anomalies WHERE kind = 'paid_out_of_stock' AND resolved_at IS NULL AND order_id IN (${ids.map(() => "?").join(",")})`).get(...ids) as any).n;
    expect(waiting).toBe(3);
    s.db.exec("UPDATE anomalies SET resolved_at = 1 WHERE kind = 'paid_out_of_stock'");
    s.db.exec("UPDATE specs SET inventory_qty = 100 WHERE id = 1");
  });

  test("pool codes go only to their own product, and a refunded code is not resold", async () => {
    s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
    s.db.exec("DELETE FROM voucher_codes"); // the seed has demo codes for spec 1
    const t = Date.now();
    // an untagged code in a pool for another product: must not be used for spec 1
    const otherPool = Number(s.db.query("INSERT INTO voucher_pools (name, spec_id) VALUES ('其他商品', 2)").run().lastInsertRowid);
    s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('其他商品', ?, NULL, 'plain:OTHER-1', 'h-other', 'available', ?)").run(otherPool, t);
    expect((await place()).reason).toBe("sold_out");

    const pool = Number(s.db.query("INSERT INTO voucher_pools (name, spec_id) VALUES ('本商品', 1)").run().lastInsertRowid);
    s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('本商品', ?, NULL, 'plain:MINE-1', 'h-mine', 'available', ?)").run(pool, t);
    const r = await place();
    expect((await pay(r.order.id)).ok).toBe(true);
    expect((s.db.query("SELECT delivery_credential c FROM orders WHERE id = ?").get(r.order.id) as any).c).toBe("MINE-1");

    await s.call("refundOrder", { orderId: r.order.id, apiKey: OWNER_KEY, reason: "test", secondConfirm: true });
    const code = s.db.query("SELECT id, status FROM voucher_codes WHERE code_hash = 'h-mine'").get() as any;
    expect(code.status).toBe("refunded");
    expect((await place()).reason).toBe("sold_out"); // the refunded code stays off sale

    const back = await s.call("adminRestoreVoucherCode", { apiKey: OWNER_KEY, id: code.id, confirm: true });
    expect(back.ok).toBe(true);
    const next = await place();
    expect((await pay(next.order.id)).ok).toBe(true);
    expect((s.db.query("SELECT delivery_credential c FROM orders WHERE id = ?").get(next.order.id) as any).c).toBe("MINE-1");
    s.db.exec("UPDATE specs SET inventory_mode = 'manual' WHERE id = 1");
  });
});

describe("confirming twice at the same moment", () => {
  test("an order is delivered once", async () => {
    s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
    s.db.exec("DELETE FROM voucher_codes");
    const pool = Number(s.db.query("INSERT INTO voucher_pools (name, spec_id) VALUES ('并发池', 1)").run().lastInsertRowid);
    for (const c of ["DUP-1", "DUP-2", "DUP-3"]) {
      s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('并发池', ?, 1, ?, ?, 'available', ?)").run(pool, "plain:" + c, c, Date.now());
    }
    const r = await place();
    await Promise.all([pay(r.order.id), pay(r.order.id), pay(r.order.id)]);
    expect((s.db.query("SELECT COUNT(*) n FROM voucher_codes WHERE status = 'used'").get() as any).n).toBe(1);
    s.db.exec("UPDATE specs SET inventory_mode = 'manual' WHERE id = 1");
  });

  test("a card recharge is credited once, and two recharges on one card both count", async () => {
    const t = Date.now();
    const plat = (s.db.query("SELECT key FROM card_platforms LIMIT 1").get() as any)?.key ?? "platform-a";
    s.db.exec(`UPDATE card_platforms SET fund_channel = 'api'`);
    s.db.query("INSERT INTO card_registry (card_number, last4, holder_name, platform_key, balance_usd, created_at) VALUES ('4000000000001234', '1234', 'T', ?, '0.00', ?)").run(plat, t);
    const ins = (id: string) =>
      s.db.query("INSERT INTO card_recharges (id, card_number, card_last4, email, amount_usd, status, payment_status, platform_key, created_at, updated_at) VALUES (?, '4000000000001234', '1234', 'a@example.com', '10', '已提交', '待核验', ?, ?, ?)").run(id, plat, t, t);
    ins("RC-1");
    ins("RC-2");
    const go = (rechargeId: string) => s.call("confirmCardRechargePaid", { rechargeId, source: "admin", apiKey: OWNER_KEY });
    await Promise.all([go("RC-1"), go("RC-1"), go("RC-2")]);
    // no live provider: both wait in the manual queue, nothing credited yet
    expect((s.db.query("SELECT balance_usd b FROM card_registry WHERE card_number = '4000000000001234'").get() as any).b).toBe("0.00");
    const done = (id: string) => s.call("adminManualCardComplete", { apiKey: OWNER_KEY, kind: "recharge", id, note: "已在上游充值", secondConfirm: true });
    await Promise.all([done("RC-1"), done("RC-1"), done("RC-2")]);
    expect((s.db.query("SELECT balance_usd b FROM card_registry WHERE card_number = '4000000000001234'").get() as any).b).toBe("20.00");
  });
});
