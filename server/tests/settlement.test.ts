// Agent settlement: weekly versioned settlement → admin review → one
// agent-facing settlement per agent that the agent can see and confirm.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
const SECRET = "agent-secret-0001";
const DAY = 86400_000;
let agentId = 0;

beforeAll(async () => {
  s = await startServer();
  const t = Date.now();
  agentId = Number(
    s.db
      .query("INSERT INTO agents (name, contact, ref_code, status, secret_hash, created_at) VALUES ('测试合作伙伴', '', '777', 'approved', ?, ?)")
      .run(await Bun.password.hash(SECRET), t).lastInsertRowid,
  );
}, 30_000);
afterAll(async () => {
  await s?.stop();
});

function commission(id: string, cny: string, createdAt: number, extra: Record<string, unknown> = {}) {
  const row = { status: "accrued", settlement_id: null, versioned_settlement_id: null, reversal_included_in: null, voided_at: null, stream: "goods", ...extra };
  s.db
    .query(
      `INSERT INTO agent_commissions (id, agent_id, agent_ref, stream, source_kind, source_id, base_cny, rate_pct, commission_cny, status,
         settlement_id, reversal_included_in, versioned_settlement_id, created_at, voided_at)
       VALUES (?, ?, '777', ?, 'order', ?, '100', '10', ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, agentId, row.stream, `ORD-${id}`, cny, row.status, row.settlement_id, row.reversal_included_in, row.versioned_settlement_id, createdAt, row.voided_at);
}

test("review publishes a settlement the partner can confirm, with correct refunds", async () => {
  const end = Date.now();
  const start = end - 7 * DAY;
  commission("C-this-week", "10.00", end - 2 * DAY); // normal: +10
  commission("C-old-unsettled", "4.00", start - 20 * DAY); // older, never settled: +4
  commission("C-gpt", "3.00", end - DAY, { stream: "gpt_topup" }); // +3 in its own stream
  commission("C-void-never-paid", "50.00", end - 3 * DAY, { status: "voided", voided_at: end - DAY }); // never paid: ignore
  commission("C-void-after-paid", "6.00", start - 10 * DAY, { status: "voided", voided_at: end - DAY, settlement_id: "SET-OLD" }); // paid before: −6
  commission("C-already-settled", "99.00", end - 2 * DAY, { settlement_id: "SET-OLD" }); // already in an old settlement: ignore

  const opened = await s.call("adminOpenSettlement", { apiKey: OWNER_KEY, periodStart: start, periodEnd: end });
  expect(opened.ok).toBe(true);
  const st = s.db.query("SELECT total_commission_cents FROM settlements WHERE id = ?").get(opened.id) as any;
  expect(st.total_commission_cents).toBe(1000 + 400 + 300 - 600);

  // nothing is visible to the agent before review
  expect((await s.call("agentListMySettlements", { secretKey: SECRET })).settlements).toEqual([]);

  const closed = await s.call("adminCloseSettlement", { apiKey: OWNER_KEY, id: opened.id, version: opened.version });
  expect(closed.ok).toBe(true);

  const mine = await s.call("agentListMySettlements", { secretKey: SECRET });
  expect(mine.settlements.length).toBe(1);
  const row = mine.settlements[0];
  expect(row.totalCommission).toBe("11.00");
  expect(row.goodsTotal).toBe("8.00");
  expect(row.gptTopupTotal).toBe("3.00");
  expect(row.status).toBe("待确认");

  // payout methods are configured by the admin (结算方式); unknown ones are refused
  const bad = await s.call("agentConfirmSettlement", { secretKey: SECRET, settlementId: row.id, payoutMethod: "USDT", payoutAccount: "0xabc" });
  expect(bad.reason).toBe("invalid_method");
  await s.call("adminSaveSettlementMethod", { apiKey: OWNER_KEY, name: "USDT", description: "", sortOrder: 0, isActive: 1 });
  // the agent page keeps methods with isActive === 1: the list must carry it (2026-10-26: the dropdown was empty)
  const listed = await s.call("agentListMySettlements", { secretKey: SECRET });
  expect(listed.methods).toContainEqual(expect.objectContaining({ name: "USDT", isActive: 1, sortOrder: 0 }));
  const ok = await s.call("agentConfirmSettlement", { secretKey: SECRET, settlementId: row.id, payoutMethod: "USDT", payoutAccount: "0xabc" });
  expect(ok.ok).toBe(true);

  // closing again does not publish twice; a new settlement picks up nothing already paid
  expect((await s.call("adminCloseSettlement", { apiKey: OWNER_KEY, id: opened.id, version: opened.version })).ok).toBe(false);
  const sheets = (s.db.query("SELECT COUNT(*) n FROM settlements").get() as { n: number }).n;
  const next = await s.call("adminOpenSettlement", { apiKey: OWNER_KEY, periodStart: end, periodEnd: end + 7 * DAY });
  expect(next.itemCount).toBe(0);
  // nothing to settle: no empty sheet and no 「请审核」 email from the weekly job (2026-11-04, after the agent programme ended)
  expect([next.ok, next.reason, next.id]).toEqual([true, "nothing_to_settle", ""]);
  expect((s.db.query("SELECT COUNT(*) n FROM settlements").get() as { n: number }).n).toBe(sheets);
});

test("a refund after the settlement was paid (已结算) is clawed back next period, not taken off the paid bill", async () => {
  const t = Date.now();
  s.db.query("INSERT INTO agent_settlements (id, agent_id, week_key, total_commission, open_card_total, orders_count, status, created_at, paid_at) VALUES ('SET-PAID', ?, '2026-W42', '5.00', '5.00', 1, '已结算', ?, ?)").run(agentId, t - 2 * DAY, t - DAY);
  s.db.query(
    `INSERT INTO agent_commissions (id, agent_id, agent_ref, stream, source_kind, source_id, base_cny, rate_pct, commission_cny, status, settlement_id, created_at)
     VALUES ('C-card-paid', ?, '777', 'open_card', 'card_application', 'CA-PAID', '30', '10', '5.00', 'accrued', 'SET-PAID', ?)`,
  ).run(agentId, t - 3 * DAY);
  const plat = (s.db.query("SELECT key FROM card_platforms LIMIT 1").get() as any).key;
  s.db.query("INSERT INTO card_applications (id, holder_name, email, lookup_secret_hash, first_topup_usd, status, payment_status, fulfillment_status, platform_key, agent_id, created_at, updated_at) VALUES ('CA-PAID', 'P', 'p@example.com', 'x', '10', '已交付', '已确认', '成功', ?, ?, ?, ?)").run(plat, agentId, t, t);

  const r = await s.call("adminRefundCardRecord", { apiKey: OWNER_KEY, kind: "application", id: "CA-PAID", reason: "t", secondConfirm: true });
  expect(r.ok).toBe(true);
  expect((s.db.query("SELECT total_commission t FROM agent_settlements WHERE id = 'SET-PAID'").get() as any).t).toBe("5.00");
  expect((s.db.query("SELECT status, reversal_included_in r FROM agent_commissions WHERE id = 'C-card-paid'").get() as any)).toEqual({ status: "voided", r: null });
  // the period ends after the refund (key checks are slow on some machines)
  const next = await s.call("adminOpenSettlement", { apiKey: OWNER_KEY, periodStart: t - 7 * DAY, periodEnd: Date.now() + 1000 });
  try {
    const items = s.db.query("SELECT commission_cents c FROM settlement_items WHERE settlement_id = ? AND order_id = 'CA-PAID'").all(next.id) as any[];
    expect(items).toEqual([{ c: -500 }]);
  } finally {
    // leave nothing open for the next test
    s.db.query("DELETE FROM settlement_items WHERE settlement_id = ?").run(next.id);
    s.db.query("DELETE FROM settlements WHERE id = ?").run(next.id);
    s.db.query("UPDATE agent_commissions SET reversal_included_in = 'DONE' WHERE id = 'C-card-paid'").run();
  }
});

test("migration 0070: refunds the old logic already deducted are not deducted again", async () => {
  const t = Date.now();
  // old logic: accrued and voided in the same week, put in settlement STL-OLD as a refund
  commission("C-old-logic", "7.00", t - 3 * DAY, { status: "voided", voided_at: t - 2 * DAY, versioned_settlement_id: "STL-OLD" });
  s.db.query("INSERT INTO settlement_items (settlement_id, agent_id, order_id, commission_cents, type, created_at) VALUES ('STL-OLD', ?, 'ORD-C-old-logic', -700, 'refund', ?)").run(agentId, t);
  // a legit one: credited in STL-OLD as an order, voided afterwards → must still be deducted
  commission("C-paid-then-void", "2.00", t - 9 * DAY, { status: "voided", voided_at: t - DAY, versioned_settlement_id: "STL-OLD" });
  s.db.query("INSERT INTO settlement_items (settlement_id, agent_id, order_id, commission_cents, type, created_at) VALUES ('STL-OLD', ?, 'ORD-C-paid-then-void', 200, 'order', ?)").run(agentId, t);

  s.db.exec(await Bun.file(new URL("../drizzle/0070_settlement_reversal_fix.sql", import.meta.url)).text());
  const rev = (id: string) => (s.db.query("SELECT reversal_included_in r FROM agent_commissions WHERE id = ?").get(id) as any).r;
  expect(rev("C-old-logic")).toBe("STL-OLD");
  expect(rev("C-paid-then-void")).toBeNull();

  const opened = await s.call("adminOpenSettlement", { apiKey: OWNER_KEY, periodStart: t - 7 * DAY, periodEnd: t + 1000 });
  const st = s.db.query("SELECT total_commission_cents c FROM settlements WHERE id = ?").get(opened.id) as any;
  expect(st.c).toBe(-200);
});
