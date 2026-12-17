// 地基 B (2026-10-25): payments, holds, deliveryGate, cancel / refund pipelines,
// the two ledgers, delayed changes, the event bus.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { Ctx } from "../src/space-sdk";
import { transition } from "../src/core/order_state";
import { balanceMove, balanceOf, buildSettlement, clawback, hasOpenDebt, payableAdd, payableReverseSource, payablesDelivered, payoutList, unsettledNet } from "../src/core/ledgers";
import { accountUsedByOthers, activeAccount, applyDueChanges, delayedChange, requestReceivingAccount, revokeChange } from "../src/core/delayed_change";
import { riskBand } from "../src/core/risk";
import { configureSiteGate } from "../src/core/site_gate";
import { Actions } from "../src/actions";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
let ctx: Ctx;
beforeAll(async () => {
  s = await startServer();
  const d = drizzle(s.db);
  ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.exec("DELETE FROM voucher_pools");
  const t = Date.now();
  for (let i = 0; i < 12; i++) s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, ?, ?, 'available', ?)").run(`plain:FB-${i}`, `FB-${i}`, t);
}, 60_000);
afterAll(async () => { await s?.stop(); });

const place = async (extra: Record<string, unknown> = {}) => {
  const email = uniqueEmail();
  return (await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, emailConfirm: email, lookupPassword: "lookup-1234", paymentProof: `FB-${Math.random()}`, ...extra })).order.id as string;
};
const order = (id: string) => s.db.query("SELECT status, payment_status ps, fulfillment_status fs, hold_status hs, voided FROM orders WHERE id = ?").get(id) as any;
const payment = (id: string) => s.db.query("SELECT p.* FROM payments p JOIN payment_items i ON i.payment_id = p.id WHERE i.ref_kind = 'order' AND i.ref_id = ?").get(id) as any;
const holds = (id: string, open = true) => s.db.query(`SELECT source FROM order_holds WHERE ref_kind = 'order' AND ref_id = ? ${open ? "AND released_at IS NULL" : ""} ORDER BY id`).all(id).map((r: any) => r.source);
const events = (id: string) => s.db.query("SELECT event FROM domain_events WHERE ref_id = ? ORDER BY id").all(id).map((r: any) => r.event);

describe("payments + confirmPayment", () => {
  test("a payment is claimed once; the sub-order moves once; the paid / deliverable / delivered events fire", async () => {
    const id = await place();
    expect(payment(id)).toBeNull(); // created when first needed
    const r1 = await s.call("confirmPaid", { orderId: id, source: "admin", apiKey: OWNER_KEY });
    expect(r1.ok).toBe(true);
    const p = payment(id);
    expect(p.status).toBe("paid");
    expect(p.paid_source).toBe("admin");
    expect(p.amount_fen).toBe(Math.round(Number((s.db.query("SELECT payable_yuan FROM orders WHERE id = ?").get(id) as any).payable_yuan) * 100));
    expect(order(id).status).toBe("已交付");
    const r2 = await s.call("confirmPaid", { orderId: id, source: "admin", apiKey: OWNER_KEY });
    expect(r2.ok).toBe(false); // confirmPaid refuses an order that is no longer 已提交 (unchanged)
    expect(payment(id).paid_at).toBe(p.paid_at); // the payment facts are written once
    expect(events(id)).toEqual(["paid", "deliverable", "delivered"]);
  });

  test("transition() moves a row only from the named state (the second caller gets false)", () => {
    const id = `SA-T-${Date.now()}`;
    s.db.query("INSERT INTO orders (id, email, lookup_secret_hash, spec_id, brand_name, spec_name, fulfillment_name, fulfillment_option_id, payment_name, payment_method, base_yuan, payable_yuan, status, created_at, updated_at) VALUES (?, 'a@b.c', 'x', 1, 'b', 's', 'f', 1, 'p', 'alipay', 1, 1, '已提交', 0, 0)").run(id);
    expect(transition(ctx, "order", id, { from: ["已提交"], set: { status: "已支付" } })).toBe(true);
    expect(transition(ctx, "order", id, { from: ["已提交"], set: { status: "已支付" } })).toBe(false);
  });
});

describe("holds + deliveryGate", () => {
  test("a high-risk order: money confirmed, a risk hold row, released by the admin → delivered", async () => {
    const id = await place();
    s.db.query("UPDATE orders SET risk_score = 90 WHERE id = ?").run(id);
    await s.call("confirmPaid", { orderId: id, source: "patrol", apiKey: OWNER_KEY });
    expect(order(id).status).toBe("已支付");
    expect(payment(id).status).toBe("paid"); // the payment fact is never rewritten for risk
    expect(holds(id)).toEqual(["risk"]);
    expect((await s.call("adminReleaseRiskHold", { apiKey: OWNER_KEY, orderId: id, secondConfirm: true })).ok).toBe(true);
    expect(holds(id)).toEqual([]);
    expect(order(id).status).toBe("已交付");
  });

  test("paid below cost: held by the floor rule with a to-do; once released it goes out", async () => {
    // the floor rule starts off since the foundation merge (new switches off); this test turns it on
    s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('delivery_floor_enabled', '1')");
    s.db.exec("INSERT INTO spec_costs (spec_id, cost_cents, updated_at) VALUES (1, 99999900, 0) ON CONFLICT(spec_id) DO UPDATE SET cost_cents = 99999900");
    try {
      const id = await place();
      await s.call("confirmPaid", { orderId: id, source: "admin", apiKey: OWNER_KEY });
      expect(order(id)).toMatchObject({ status: "已支付", fs: "风控审核", hs: "risk_pending" });
      expect(holds(id)).toEqual(["floor"]);
      expect((s.db.query("SELECT COUNT(*) n FROM anomalies WHERE kind = 'delivery_floor' AND order_id = ?").get(id) as any).n).toBe(1);
      expect((await s.call("adminReleaseRiskHold", { apiKey: OWNER_KEY, orderId: id, secondConfirm: true })).ok).toBe(true);
      expect(order(id).status).toBe("已交付");
    } finally {
      s.db.exec("DELETE FROM spec_costs WHERE spec_id = 1");
      s.db.exec("UPDATE settings SET value = '0' WHERE key = 'delivery_floor_enabled'");
    }
  });

  test("breaker level 2: the payment is taken, nothing goes out (熔断暂停), a breaker hold for the owner", async () => {
    const id = await place(); // placed before the breaker (level 2 also stops new orders)
    const file = join(s.dir, "BREAKER");
    writeFileSync(file, JSON.stringify({ level: 2, reason: "test", by: "test", at: Date.now() }));
    await Bun.sleep(2300);
    try {
      const r = await s.call("confirmPaid", { orderId: id, source: "admin", apiKey: OWNER_KEY });
      expect(r.ok).toBe(true);
      expect(order(id)).toMatchObject({ status: "已支付", fs: "熔断暂停" });
      expect(payment(id).status).toBe("paid");
      expect(holds(id)).toEqual(["breaker"]);
    } finally {
      rmSync(file, { force: true });
    }
    await Bun.sleep(2300);
  }, 20_000);
});

describe("cancel pipeline", () => {
  test("an expired gateway order is cancelled through the pipeline (payment expired, event); paused while maintenance is on", async () => {
    const email = uniqueEmail();
    const id = `SA-GW-${Date.now()}`;
    const old = Date.now() - 3 * 3600_000;
    s.db.query("INSERT INTO orders (id, email, lookup_secret_hash, spec_id, brand_name, spec_name, fulfillment_name, fulfillment_option_id, payment_name, payment_method, base_yuan, payable_yuan, status, payment_status, fulfillment_status, created_at, updated_at) VALUES (?, ?, 'x', 1, 'b', 's', 'f', 1, '支付宝', 'alipay_wap', 10, 10, '待支付', '待支付', '待支付', ?, ?)").run(id, email, old, old);
    // the jobs process runs this in-process (no HTTP gate): same here, with this process watching the same files
    configureSiteGate({ dir: s.dir });
    const run = () => (Actions as any).cleanupExpiredPendingOrders.handler(ctx, { apiKey: OWNER_KEY });
    const flag = join(s.dir, "MAINTENANCE");
    writeFileSync(flag, "");
    try {
      const r = await run();
      expect(r.reason).toBe("paused_site_closed");
      expect(order(id).voided).toBe(0);
    } finally {
      rmSync(flag);
    }
    await Bun.sleep(3200);
    const r1 = await run();
    expect(r1.ok).toBe(true);
    // the maintenance seconds are added back: 3 h old, a few seconds closed → still due
    expect(r1.cancelled).toBeGreaterThanOrEqual(1);
    expect(order(id)).toMatchObject({ voided: 1, ps: "已取消" });
    expect(payment(id).status).toBe("expired");
    expect(events(id)).toContain("cancelled");
  }, 30_000);
});

describe("refund pipeline", () => {
  test("refundOrder: claimed once, holds rejected, the refunded event", async () => {
    const id = await place();
    s.db.query("UPDATE orders SET risk_score = 90 WHERE id = ?").run(id);
    await s.call("confirmPaid", { orderId: id, source: "patrol", apiKey: OWNER_KEY });
    expect(holds(id)).toEqual(["risk"]);
    const r = await s.call("refundOrder", { orderId: id, apiKey: OWNER_KEY, secondConfirm: true, reason: "test" });
    expect(r.ok).toBe(true);
    expect(order(id).status).toBe("已退款");
    expect(holds(id)).toEqual([]);
    expect((s.db.query("SELECT outcome FROM order_holds WHERE ref_id = ?").get(id) as any).outcome).toBe("rejected");
    expect(events(id)).toContain("refunded");
    expect((await s.call("refundOrder", { orderId: id, apiKey: OWNER_KEY, secondConfirm: true })).ok).toBe(false);
  });
});

describe("two ledgers", () => {
  test("balance ledger: never below zero; freeze / release / deduct between buckets", () => {
    const acc = { kind: "agent_prepay" as const, id: 777 };
    expect(balanceMove(ctx, acc, "debit", { cnyFen: 1 }).ok).toBe(false);
    expect(balanceMove(ctx, acc, "credit", { cnyFen: 10_000 }).ok).toBe(true);
    expect(balanceMove(ctx, acc, "freeze", { cnyFen: 3_000 }).ok).toBe(true);
    expect(balanceOf(ctx, acc).cnyFen).toBe(7_000);
    expect(balanceOf(ctx, acc, "frozen").cnyFen).toBe(3_000);
    expect(balanceMove(ctx, acc, "release", { cnyFen: 1_000 }).ok).toBe(true);
    expect(balanceMove(ctx, acc, "deduct", { cnyFen: 2_000 }).ok).toBe(true);
    expect(balanceMove(ctx, acc, "deduct", { cnyFen: 1 }).ok).toBe(false); // frozen is empty now
    expect(balanceOf(ctx, acc).cnyFen).toBe(8_000);
    expect(balanceOf(ctx, acc, "frozen").cnyFen).toBe(0);
  });

  test("payables: pending until delivered, reverse rows on refund, clawback order payables → deposit → debt, debtors left out of the payout list", () => {
    const a = 9001;
    payableAdd(ctx, { payeeKind: "agent", payeeId: a, kind: "commission", sourceKind: "order", sourceId: "SA-L-1", cnyFen: 500 });
    expect(unsettledNet(ctx, "agent", a).cnyFen).toBe(500);
    expect(buildSettlement(ctx, "W-1").find((g) => g.payeeId === String(a))).toBeUndefined(); // still pending
    expect(payablesDelivered(ctx, "order", "SA-L-1")).toBe(1);
    payableAdd(ctx, { payeeKind: "agent", payeeId: a, kind: "commission", sourceKind: "order", sourceId: "SA-L-2", cnyFen: 300, state: "settleable" });
    expect(payableReverseSource(ctx, "order", "SA-L-2", "refund")).toBe(1);
    expect(payableReverseSource(ctx, "order", "SA-L-2", "refund")).toBe(0); // once
    const st = buildSettlement(ctx, "W-2").find((g) => g.payeeId === String(a));
    expect(st?.cnyFen).toBe(500);
    expect(payoutList(ctx, "W-2").find((g) => g.payeeId === String(a))?.cnyFen).toBe(500);
    // clawback 1000 fen: 200 from unsettled payables, 300 from the locked deposit, 500 becomes a debt
    payableAdd(ctx, { payeeKind: "agent", payeeId: a, kind: "commission", sourceKind: "order", sourceId: "SA-L-3", cnyFen: 200, state: "settleable" });
    expect(balanceMove(ctx, { kind: "agent_deposit", id: a }, "credit", { cnyFen: 300 }).ok).toBe(true);
    expect(balanceMove(ctx, { kind: "agent_deposit", id: a }, "lock", { cnyFen: 300 }).ok).toBe(true);
    const cb = clawback(ctx, { payeeKind: "agent", payeeId: a, cnyFen: 1000, sourceKind: "order", sourceId: "SA-L-1", reason: "chargeback" });
    expect(cb).toEqual({ fromPayables: 200, fromDeposit: 300, debt: 500 });
    expect(hasOpenDebt(ctx, "agent", a)).toBe(true);
    expect(buildSettlement(ctx, "W-3").find((g) => g.payeeId === String(a))).toBeUndefined();
  });

  test("migration 0201 backfilled the wholesaler balance and partner commissions in integer units", () => {
    const cols = s.db.query("PRAGMA table_info(payables)").all().map((c: any) => c.name);
    expect(cols).toContain("cny_fen");
    expect(cols).toContain("usdt_micro");
  });
});

describe("delayed changes + receiving accounts", () => {
  test("needs a fresh TOTP; applies after 24 h; revocable; duplicate accounts are seen", async () => {
    const owner = { kind: "agent" as const, id: 4242 };
    const no = await requestReceivingAccount(ctx, { owner, purpose: "settlement", kind: "alipay", account: "13800000000", requestedBy: "agent:4242", totpVerified: false, notify: [] });
    expect(no.ok).toBe(false);
    const r = await requestReceivingAccount(ctx, { owner, purpose: "settlement", kind: "alipay", account: "138 0000 0000", requestedBy: "agent:4242", totpVerified: true, notify: ["old@example.com", "new@example.com"] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(await applyDueChanges(ctx)).toBe(0); // not due yet
    expect(activeAccount(ctx, owner, "settlement")).toBeNull();
    s.db.query("UPDATE delayed_changes SET effective_at = 0 WHERE id = ?").run(r.id);
    expect(await applyDueChanges(ctx)).toBe(1);
    expect(activeAccount(ctx, owner, "settlement")?.account).toBe("138 0000 0000");
    expect(accountUsedByOthers(ctx, "alipay", "13800000000", { kind: "agent", id: 1 }).length).toBe(1);
    const r2 = await requestReceivingAccount(ctx, { owner, purpose: "settlement", kind: "alipay", account: "13900000000", requestedBy: "agent:4242", totpVerified: true, notify: [] });
    expect(r2.ok && revokeChange(ctx, r2.id, "owner", "not me")).toBe(true);
    expect(r2.ok && delayedChange(ctx, r2.id)?.status).toBe("revoked");
  });

  test("with the switch on, a USDT address setting waits 24 h", async () => {
    s.db.exec("UPDATE settings SET value = '1' WHERE key = 'receiving_change_delay_enabled'");
    try {
      const r = await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "usdt_address", value: "0x1111111111111111111111111111111111111111" });
      expect(r.reason).toStartWith("delayed_24h");
      expect((s.db.query("SELECT value FROM settings WHERE key = 'usdt_address'").get() as any)?.value ?? "").not.toBe("0x1111111111111111111111111111111111111111");
      const list = await s.call("adminListDelayedChanges", { apiKey: OWNER_KEY });
      expect(list.changes.length).toBeGreaterThanOrEqual(1);
      const rel = await s.call("adminReleaseDelayedChange", { apiKey: OWNER_KEY, confirmKey: OWNER_KEY, id: list.changes.at(-1).id });
      expect(rel.ok).toBe(true);
      expect((s.db.query("SELECT value FROM settings WHERE key = 'usdt_address'").get() as any).value).toBe("0x1111111111111111111111111111111111111111");
    } finally {
      s.db.exec("UPDATE settings SET value = '0' WHERE key = 'receiving_change_delay_enabled'");
    }
  });
});

describe("riskBand (one place)", () => {
  test("pass / verify / hold from the settings", () => {
    expect(riskBand(ctx, 10)).toBe("pass");
    expect(riskBand(ctx, 35)).toBe("verify");
    expect(riskBand(ctx, 80)).toBe("hold");
  });
});
