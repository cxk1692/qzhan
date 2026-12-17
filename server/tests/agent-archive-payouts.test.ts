// 2026-10-27 (0192): 合作伙伴归档 / 恢复 / 彻底删除，和「待打款」列表。
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
let helperKey = "";
let readerKey = "";

function addAgent(name: string, code: string, status = "approved", secret?: string, secretHash?: string): number {
  return Number(
    s.db.query("INSERT INTO agents (name, contact, ref_code, status, secret_hash, created_at) VALUES (?, '', ?, ?, ?, ?)")
      .run(name, code, status, secret ? secretHash! : null, Date.now()).lastInsertRowid,
  );
}
function settlement(id: string, agentId: number, status: string, amount: string, extra: { method?: string; account?: string; confirmedAt?: number | null; weekKey?: string } = {}) {
  s.db.query(`INSERT INTO agent_settlements (id, agent_id, agent_name, week_key, total_commission, status, created_at, confirmed_at, payout_method, payout_account)
    VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?)`).run(id, agentId, extra.weekKey ?? "2026-W42", amount, status, Date.now(), extra.confirmedAt ?? null, extra.method ?? "", extra.account ?? "");
}
const agentRow = (id: number) => s.db.query("SELECT status, archived_at, archived_prev_status FROM agents WHERE id = ?").get(id) as { status: string; archived_at: number | null; archived_prev_status: string } | null;
const audits = (action: string, target: string) => (s.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = ? AND target = ?").get(action, target) as { n: number }).n;
const listed = async () => (await s.call("adminListAgents", { apiKey: OWNER_KEY })).agents as { id: number; status: string; archivedAt: number | null; archivedPrevStatus: string }[];

beforeAll(async () => {
  s = await startServer();
  helperKey = (await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "helper", scopes: ["settings:write", "dashboard:read"] })).plainKey;
  readerKey = (await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "reader", scopes: ["dashboard:read"] })).plainKey;
}, 60_000);
afterAll(async () => {
  await s?.stop();
});

test("archiving disables login and link, keeps history, and restore puts back the previous status", async () => {
  const SECRET = "agent-archive-secret-01";
  const id = addAgent("要归档的合作伙伴", "731", "approved", SECRET, await Bun.password.hash(SECRET));
  settlement("AS-ARCH-1", id, "已结算", "12.00");
  // works before
  expect((await s.call("agentListMySettlements", { secretKey: SECRET })).ok).toBe(true);
  expect((await s.call("recordAgentClick", { refCode: "731" })).ok).toBe(true);

  const r = await s.call("adminArchiveAgents", { apiKey: OWNER_KEY, agentIds: [id] });
  expect(r).toMatchObject({ ok: true, archived: 1 });
  expect(agentRow(id)).toMatchObject({ status: "disabled", archived_prev_status: "approved" });
  expect(agentRow(id)!.archived_at).toBeGreaterThan(0);
  expect(audits("agent.archived", `agent:${id}`)).toBe(1);
  // the list marks it archived (the page hides those by default and shows them under 已归档)
  expect((await listed()).find((a) => a.id === id)).toMatchObject({ archivedPrevStatus: "approved", status: "disabled" });
  // no login, link not honoured; the settlement row is still there
  expect((await s.call("agentListMySettlements", { secretKey: SECRET })).ok).toBe(false);
  expect((await s.call("recordAgentClick", { refCode: "731" })).ok).toBe(false);
  expect((s.db.query("SELECT COUNT(*) AS n FROM agent_settlements WHERE agent_id = ?").get(id) as { n: number }).n).toBe(1);
  // 解冻 / a status edit cannot bring an archived agent back; only 恢复 does
  expect((await s.call("adminSetAgentStatus", { apiKey: OWNER_KEY, agentId: id, status: "approved" })).reason).toStartWith("agent_archived");
  expect((await s.call("adminUpsertAgent", { apiKey: OWNER_KEY, id, name: "要归档的合作伙伴", status: "approved" })).reason).toStartWith("agent_archived");
  expect(agentRow(id)!.status).toBe("disabled");
  // archiving again is skipped
  expect((await s.call("adminArchiveAgents", { apiKey: OWNER_KEY, agentIds: [id] })).skipped).toEqual([{ agentId: id, reason: "already_archived" }]);

  const back = await s.call("adminRestoreAgent", { apiKey: OWNER_KEY, agentId: id });
  expect(back).toMatchObject({ ok: true, status: "approved" });
  expect(agentRow(id)).toMatchObject({ status: "approved", archived_at: null, archived_prev_status: "" });
  expect(audits("agent.restored", `agent:${id}`)).toBe(1);
  expect((await s.call("agentListMySettlements", { secretKey: SECRET })).ok).toBe(true);
  expect((await s.call("recordAgentClick", { refCode: "731" })).ok).toBe(true);
}, 60_000);

test("a frozen partner comes back frozen; several partners archive at once", async () => {
  const frozen = addAgent("冻结的合作伙伴", "732", "disabled");
  const pending = addAgent("待审核合作伙伴", "733", "pending");
  const r = await s.call("adminArchiveAgents", { apiKey: OWNER_KEY, agentIds: [frozen, pending, 999999] });
  expect(r).toMatchObject({ ok: true, archived: 2 });
  expect(r.skipped).toEqual([{ agentId: 999999, reason: "not_found" }]);
  expect(agentRow(pending)).toMatchObject({ status: "disabled", archived_prev_status: "pending" });
  expect((await s.call("adminRestoreAgent", { apiKey: OWNER_KEY, agentId: frozen })).status).toBe("disabled");
  expect((await s.call("adminRestoreAgent", { apiKey: OWNER_KEY, agentId: pending })).status).toBe("pending");
  expect((await s.call("adminRestoreAgent", { apiKey: OWNER_KEY, agentId: pending })).reason).toStartWith("not_archived");
});

test("only the owner archives, restores or deletes", async () => {
  const id = addAgent("别人动不了", "734");
  expect((await s.call("adminArchiveAgents", { apiKey: helperKey, agentIds: [id] })).reason).toStartWith("owner_only");
  expect(agentRow(id)!.archived_at).toBeNull();
  await s.call("adminArchiveAgents", { apiKey: OWNER_KEY, agentIds: [id] });
  expect((await s.call("adminRestoreAgent", { apiKey: helperKey, agentId: id })).reason).toStartWith("owner_only");
  expect((await s.call("adminDeleteAgent", { apiKey: helperKey, agentId: id })).reason).toStartWith("owner_only");
  expect((await s.call("adminDeleteAgent", { apiKey: readerKey, agentId: id })).reason).toStartWith("forbidden");
  expect(agentRow(id)).not.toBeNull();
  expect((s.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'auth.denied' AND target = ?").get(`agent:${id}`) as { n: number }).n).toBeGreaterThanOrEqual(2);
});

test("delete is refused while there is history and allowed for a clean archived partner", async () => {
  const used = addAgent("有记录的合作伙伴", "735");
  await s.call("adminArchiveAgents", { apiKey: OWNER_KEY, agentIds: [used] });
  s.db.query(`INSERT INTO agent_commissions (id, agent_id, agent_ref, stream, source_kind, source_id, base_cny, rate_pct, commission_cny, status, created_at)
    VALUES ('C-DEL-1', ?, '735', 'goods', 'order', 'ORD-X', '100', '10', '10.00', 'accrued', ?)`).run(used, Date.now());
  settlement("AS-DEL-1", used, "已结算", "10.00");
  const check = await s.call("adminDeleteAgent", { apiKey: OWNER_KEY, agentId: used, dryRun: true });
  expect(check).toMatchObject({ ok: true, deletable: false });
  expect(check.blockers.join(" ")).toContain("佣金");
  expect(check.blockers.join(" ")).toContain("结算");
  const refused = await s.call("adminDeleteAgent", { apiKey: OWNER_KEY, agentId: used });
  expect(refused.ok).toBe(false);
  expect(refused.reason).toStartWith("has_history");
  expect(agentRow(used)).not.toBeNull();
  expect(audits("agent.delete_refused", `agent:${used}`)).toBe(1);

  // a parent with a sub-agent cannot go either
  const parent = addAgent("有下级的合作伙伴", "736");
  const child = addAgent("下级", "737");
  s.db.query("INSERT INTO agent_children (parent_agent_id, child_agent_id, share_percent, created_at) VALUES (?, ?, '5', ?)").run(parent, child, Date.now());
  await s.call("adminArchiveAgents", { apiKey: OWNER_KEY, agentIds: [parent] });
  expect((await s.call("adminDeleteAgent", { apiKey: OWNER_KEY, agentId: parent, dryRun: true })).blockers.join(" ")).toContain("下级");

  // clean, but not archived yet: archive first
  const clean = addAgent("从没用过的合作伙伴", "738");
  const notArchived = await s.call("adminDeleteAgent", { apiKey: OWNER_KEY, agentId: clean, dryRun: true });
  expect(notArchived.deletable).toBe(false);
  expect(notArchived.blockers.join(" ")).toContain("归档");
  await s.call("adminArchiveAgents", { apiKey: OWNER_KEY, agentIds: [clean] });
  expect((await s.call("adminDeleteAgent", { apiKey: OWNER_KEY, agentId: clean, dryRun: true })).deletable).toBe(true);
  const del = await s.call("adminDeleteAgent", { apiKey: OWNER_KEY, agentId: clean });
  expect(del).toMatchObject({ ok: true, reason: "deleted" });
  expect(agentRow(clean)).toBeNull();
  expect(audits("agent.deleted", `agent:${clean}`)).toBe(1);
  // its code rests before anyone else can take it
  expect((s.db.query("SELECT status FROM agent_code_history WHERE code = '738'").get() as { status: string }).status).toBe("cooldown");
});

test("待打款 lists confirmed, unpaid settlements of every partner with method and account; paying removes the row", async () => {
  // earlier tests' rows are not 已确认; clear them so the totals are this test's own
  s.db.exec("DELETE FROM agent_settlements");
  const a = addAgent("打款甲", "741");
  const b = addAgent("打款乙", "742");
  const t = Date.now();
  settlement("AS-PAY-A1", a, "已确认", "30.50", { method: "USDT", account: "TXyz1234567890abcdef", confirmedAt: t - 2000, weekKey: "2026-W41" });
  settlement("AS-PAY-B1", b, "已确认", "19.50", { method: "支付宝", account: "13800001111", confirmedAt: t - 1000, weekKey: "2026-W42" });
  settlement("AS-PAY-A0", a, "待确认", "99.00");
  settlement("AS-PAY-B0", b, "已结算", "88.00");
  await s.call("adminArchiveAgents", { apiKey: OWNER_KEY, agentIds: [b] }); // an archived agent is still owed its money

  const list = await s.call("adminListPendingPayouts", { apiKey: OWNER_KEY });
  expect(list).toMatchObject({ ok: true, count: 2, total: "50.00", accountsMasked: false });
  expect(list.payouts.map((p: { id: string }) => p.id)).toEqual(["AS-PAY-A1", "AS-PAY-B1"]);
  expect(list.payouts[0]).toMatchObject({ agentId: a, agentName: "打款甲", refCode: "741", weekKey: "2026-W41", amount: "30.50", payoutMethod: "USDT", payoutAccount: "TXyz1234567890abcdef", confirmedAt: t - 2000, agentArchived: false });
  expect(list.payouts[1]).toMatchObject({ agentName: "打款乙", payoutMethod: "支付宝", payoutAccount: "13800001111", agentArchived: true });

  // another admin key sees the account masked
  const masked = await s.call("adminListPendingPayouts", { apiKey: readerKey });
  expect(masked.accountsMasked).toBe(true);
  expect(masked.payouts[0].payoutAccount).not.toContain("1234567890");

  const paid = await s.call("adminMarkSettlementPaid", { apiKey: OWNER_KEY, settlementId: "AS-PAY-A1" });
  expect(paid.ok).toBe(true);
  expect(audits("agent.settlement_paid", "AS-PAY-A1")).toBe(1);
  const after = await s.call("adminListPendingPayouts", { apiKey: OWNER_KEY });
  expect(after).toMatchObject({ count: 1, total: "19.50" });
  expect(after.payouts[0].id).toBe("AS-PAY-B1");
  // paying twice is refused by the same rule
  expect((await s.call("adminMarkSettlementPaid", { apiKey: OWNER_KEY, settlementId: "AS-PAY-A1" })).ok).toBe(false);
});
