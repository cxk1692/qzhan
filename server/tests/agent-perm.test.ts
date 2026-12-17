// 合作后台权限和分级 (phase5-agent-perm.md): the one permission check, never-allowed operations,
// alerts, the master switch off = today's behaviour, and the agent / promoter exclusion.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { Ctx } from "../src/space-sdk";
import { Actions } from "../src/actions";
import { SelfCollectActions } from "../src/modules/self_collect_actions"; // merged lines: every action taking an agent key is wrapped
import { ReferralActions } from "../src/modules/referral";
import { LotteryActions } from "../src/modules/lottery";
import { AGENT_ACTION_PERMS, AgentPermActions, agentPermTick, notifyAgentHandoff } from "../src/modules/agent_perm";
import { NEVER_PERMS, TIERS, agentCan, setOverride, setTier, setTierRule } from "../src/core/agent_perm";
import { depositLocked, registerDepositRequirement, depositRequired } from "../src/core/agent_deposit";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
let ctx: Ctx;
const sessions = new Map<number, string>();
let A = 0, B = 0, LEGACY = 0;
const LEGACY_KEY = "agent-perm-legacy-key-01";

const setSetting = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
const permOn = (on: boolean) => setSetting("agent_perm_enabled", on ? "1" : "0");
const tiersOn = (on: boolean) => setSetting("agent_tiers_enabled", on ? "1" : "0");

function newAgent(name: string, ref: string, secretHash = ""): number {
  const id = Number(s.db.query("INSERT INTO agents (name, contact, email, ref_code, status, secret_hash, created_at) VALUES (?, '', ?, ?, 'approved', ?, ?)").run(name, `${ref.toLowerCase()}@agents.example.com`, ref, secretHash, Date.now() - 100 * 86_400_000).lastInsertRowid);
  const raw = randomBytes(24).toString("base64url");
  s.db.query("INSERT INTO sessions (id_hash, identity_kind, identity_id, scopes, setup_state, totp_verified_at, created_at, expires_at, last_seen_at) VALUES (?, 'agent', ?, 'agent', '', ?, ?, ?, ?)")
    .run(createHash("sha256").update(raw).digest("hex"), String(id), Date.now(), Date.now(), Date.now() + 86_400_000, Date.now());
  sessions.set(id, raw);
  return id;
}
/** Call as an agent through its browser session (password + TOTP login). */
async function as(agentId: number, action: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", cookie: `sa_session=${sessions.get(agentId)}` }, body: JSON.stringify({ action, args }) });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
const staleTotp = (agentId: number) => s.db.query("UPDATE sessions SET totp_verified_at = ? WHERE identity_id = ? AND identity_kind = 'agent'").run(Date.now() - 3600_000, String(agentId));
const freshTotp = (agentId: number) => s.db.query("UPDATE sessions SET totp_verified_at = ? WHERE identity_id = ? AND identity_kind = 'agent'").run(Date.now(), String(agentId));

let seq = 0;
function order(o: { agentId: number | null; status?: string; ps?: string; yuan?: number; createdAt?: number; risk?: number; proof?: string; withCode?: boolean }): string {
  const id = `SA-AP-${Date.now()}-${seq++}`;
  const status = o.status ?? "已交付";
  s.db.query(`INSERT INTO orders (id, email, lookup_secret_hash, spec_id, brand_name, spec_name, fulfillment_name, fulfillment_option_id, payment_name, payment_method, base_yuan, payable_yuan, status, payment_status, fulfillment_status, agent_id, risk_score, payment_proof, delivery_credential, created_at, updated_at)
    VALUES (?, ?, 'x', 1, '品牌', '测试面额', '自动', 1, '支付宝', 'alipay', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, `buyer${seq}@customers.example.com`, o.yuan ?? 50, o.yuan ?? 50, status, o.ps ?? (status === "已提交" ? "待核验" : "已确认"), status === "已交付" ? "已完成" : "待处理", o.agentId, o.risk ?? 0, o.proof ?? null, status === "已交付" ? "OLD-CODE" : null, o.createdAt ?? Date.now(), Date.now());
  if (o.withCode !== false && status === "已交付") s.db.query("INSERT INTO voucher_codes (pool_name, spec_id, code, code_hash, status, order_id, created_at) VALUES ('', 1, ?, ?, 'used', ?, ?)").run(`plain:OLD-${id}`, `old-${id}`, id, Date.now());
  return id;
}
const opRows = (agentId: number) => s.db.query("SELECT action, perm, result, reason FROM agent_op_log WHERE agent_id = ? ORDER BY id").all(agentId) as { action: string; perm: string; result: string; reason: string }[];
const state = (agentId: number) => s.db.query("SELECT * FROM agent_perm_state WHERE agent_id = ?").get(agentId) as any;
const unsuspend = (agentId: number) => s.db.query("UPDATE agent_perm_state SET suspended = 0, suspend_reason = '' WHERE agent_id = ?").run(agentId);
const clearLog = () => s.db.exec("DELETE FROM agent_op_log");

beforeAll(async () => {
  s = await startServer();
  const d = drizzle(s.db);
  ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  for (let i = 0; i < 20; i++) s.db.query("INSERT INTO voucher_codes (pool_name, spec_id, code, code_hash, status, created_at) VALUES ('', 1, ?, ?, 'available', ?)").run(`plain:NEW-${i}`, `new-${i}`, Date.now());
  A = newAgent("合作伙伴甲", "701");
  B = newAgent("合作伙伴乙", "702");
  LEGACY = newAgent("老合作伙伴", "703", await Bun.password.hash(LEGACY_KEY));
}, 120_000);
afterAll(async () => { await s?.stop(); });

describe("switches off = today's behaviour", () => {
  test("defaults are off; existing partner actions run as before and nothing is logged; new actions are off", async () => {
    expect((s.db.query("SELECT value FROM settings WHERE key = 'agent_perm_enabled'").get() as any).value).toBe("0");
    expect((s.db.query("SELECT value FROM settings WHERE key = 'agent_tiers_enabled'").get() as any).value).toBe("0");
    const other = order({ agentId: B, status: "已提交", createdAt: Date.now() - 2 * 3600_000 });
    expect((await as(A, "agentCancelOrder", { orderId: other })).reason).toBe("not_yours");
    expect((await as(A, "agentPortalLogin", {})).ok).toBe(true);
    expect((await s.call("agentListChildren", { secretKey: LEGACY_KEY })).ok).toBe(true);
    expect(opRows(A)).toEqual([]);
    expect(state(A)).toBeNull(); // no suspension while off
    const mine = order({ agentId: A });
    expect((await as(A, "agentRevealEmail", { orderId: mine })).reason).toMatch(/^feature_off/);
    expect((await as(A, "agentResendDeliveryEmail", { orderId: mine })).reason).toMatch(/^feature_off/);
    expect((await as(A, "agentRequestAction", { kind: "refund", orderId: mine, reason: "顾客说没收到" })).reason).toMatch(/^feature_off/);
    expect((await as(A, "agentDirectResend", { orderId: mine, reason: "卡密无效" })).reason).toMatch(/^feature_off/);
  });

  test("every existing action that takes a partner key goes through the permission wrapper", () => {
    const all = { ...Actions, ...SelfCollectActions, ...ReferralActions, ...LotteryActions } as Record<string, { request: any }>;
    // (adminSetTurnstileKeys has a field named secretKey too: the Turnstile secret, an owner action)
    const keyed = Object.entries(all).filter(([n, d]) => !n.startsWith("admin") && d?.request?.shape && "secretKey" in d.request.shape).map(([n]) => n);
    const own = Object.keys(AgentPermActions);
    expect(keyed.filter((n) => !(n in AGENT_ACTION_PERMS) && !own.includes(n))).toEqual([]);
  });
});

describe("the framework switched on", () => {
  test("each partner action is logged; a denied attempt is logged and alerts the operator", async () => {
    permOn(true);
    clearLog();
    expect((await as(A, "agentPortalLogin", {})).ok).toBe(true);
    expect((await as(A, "agentListChildren", {})).ok).toBe(true);
    expect(opRows(A).map((r) => [r.action, r.result])).toEqual([["agentPortalLogin", "ok"], ["agentListChildren", "ok"]]);
    // basic tier asking for the full email: refused, logged, alert
    const mine = order({ agentId: A });
    const r = await as(A, "agentRevealEmail", { orderId: mine });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/^tier_not_allowed/);
    expect(opRows(A).at(-1)).toMatchObject({ action: "agentRevealEmail", perm: "customer.email_reveal", result: "denied" });
    expect(s.db.query("SELECT kind FROM alert_throttle WHERE kind = 'agent_perm_denied'").get()).not.toBeNull();
  });

  test("an attempt on another partner's order is a violation: alert, to-do, all permissions suspended", async () => {
    const other = order({ agentId: B, status: "已提交", createdAt: Date.now() - 2 * 3600_000 });
    expect((await as(A, "agentCancelOrder", { orderId: other })).reason).toBe("not_yours");
    expect(opRows(A).at(-1)).toMatchObject({ action: "agentCancelOrder", result: "violation" });
    expect(state(A).suspended).toBe(1);
    expect(s.db.query("SELECT 1 FROM anomalies WHERE kind = 'agent_perm_violation' AND resolved_at IS NULL").get()).not.toBeNull();
    expect(s.db.query("SELECT status FROM orders WHERE id = ?").get(other)).toMatchObject({ status: "已提交" });
    // suspended: only reading is left
    const saved = await as(A, "agentSaveMyPrice", { specId: 1, customPriceYuan: 9999 });
    expect(saved.ok).toBe(false);
    expect(saved.reason).toMatch(/^suspended/);
    expect((await as(A, "agentListMyPrices", {})).ok).toBe(true);
    // a made-up order id is not a violation
    unsuspend(A);
    expect((await as(A, "agentCancelOrder", { orderId: "SA-NOPE" })).reason).toBe("not_yours");
    expect(state(A).suspended).toBe(0);
    expect((await s.call("adminSetAgentSuspended", { apiKey: OWNER_KEY, agentId: B, suspended: true, reason: "测试" })).ok).toBe(true);
    expect(state(B).suspended).toBe(1);
    expect((await s.call("adminSetAgentSuspended", { apiKey: OWNER_KEY, agentId: B, suspended: false, reason: "恢复" })).ok).toBe(true);
    expect(state(B).suspended).toBe(0);
  });

  test("a parent partner touching its child's order is refused the same way", async () => {
    const child = newAgent("二级", "704");
    s.db.query("INSERT INTO agent_children (parent_agent_id, child_agent_id, share_percent, created_at) VALUES (?, ?, '50', ?)").run(B, child, Date.now());
    const childOrder = order({ agentId: child, status: "已提交", createdAt: Date.now() - 2 * 3600_000 });
    expect((await as(B, "agentUpdateProof", { orderId: childOrder, proof: "PROOF-X" })).reason).toBe("not_yours");
    expect(state(B).suspended).toBe(1);
    unsuspend(B);
  });
});

describe("never-allowed operations", () => {
  test("refused at every tier, with any override, and they cannot be opened by the operator either", async () => {
    tiersOn(true);
    for (const tier of TIERS) {
      setTier(ctx, A, tier, "test", "test");
      for (const perm of Object.keys(NEVER_PERMS)) {
        expect(setOverride(ctx, A, perm, true, "test").ok).toBe(false);
        expect(setTierRule(ctx, tier, perm, { enabled: true, dailyCap: 0, perOrderDailyCap: 0, amountCapFen: 0, dailyAmountCapFen: 0, needsApproval: false }, "test").ok).toBe(false);
        const r = await agentCan(ctx, { id: A, status: "approved" }, perm, { quiet: true });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toMatch(/^never_allowed/);
      }
    }
    permOn(false); // even with the framework off
    for (const perm of Object.keys(NEVER_PERMS)) expect((await agentCan(ctx, { id: A }, perm, { quiet: true })).ok).toBe(false);
    permOn(true);
    expect((await s.call("adminSetAgentPermOverride", { apiKey: OWNER_KEY, agentId: A, perm: "order.refund", enabled: true })).reason).toMatch(/^never_allowed/);
    expect((await s.call("adminSetAgentTierRule", { apiKey: OWNER_KEY, tier: "partner", perm: "hold.release", rule: { enabled: true, dailyCap: 0, perOrderDailyCap: 0, amountCapFen: 0, dailyAmountCapFen: 0, needsApproval: false } })).reason).toMatch(/^never_allowed/);
  });

  test("a partner partner's session cannot confirm payment, refund, release a hold, or see codes", async () => {
    setTier(ctx, A, "partner", "test", "test");
    const unpaid = order({ agentId: A, status: "已提交", proof: "PAID-PROOF-1" });
    const paid = order({ agentId: A, status: "已支付" });
    for (const [action, args] of [["confirmPaid", { orderId: unpaid, source: "admin" }], ["refundOrder", { orderId: paid, secondConfirm: true }], ["adminReleaseRiskHold", { orderId: paid, secondConfirm: true }]] as const) {
      const r = await as(A, action, args as Record<string, unknown>);
      expect(r.ok).toBe(false);
    }
    expect(s.db.query("SELECT status FROM orders WHERE id = ?").get(unpaid)).toMatchObject({ status: "已提交" });
    expect(s.db.query("SELECT status FROM orders WHERE id = ?").get(paid)).toMatchObject({ status: "已支付" });
    const delivered = order({ agentId: A });
    const portal = await as(A, "agentPortalLogin", {});
    expect(JSON.stringify(portal)).not.toContain("OLD-CODE");
    const fullEmail = (s.db.query("SELECT email FROM orders WHERE id = ?").get(delivered) as { email: string }).email;
    expect(JSON.stringify(portal)).not.toContain(fullEmail);
    // instead of codes: resend the delivery email to the customer's original address
    const re = await as(A, "agentResendDeliveryEmail", { orderId: delivered });
    expect(re.ok).toBe(true);
    expect(re.emailMasked).toMatch(/\*\*\*\*@customers\.example\.com$/);
  });
});

describe("tiers, step-up and caps", () => {
  test("tiers off: everyone is basic whatever the record says", async () => {
    setTier(ctx, A, "certified", "test", "test");
    tiersOn(false);
    expect((await as(A, "agentRevealEmail", { orderId: order({ agentId: A }) })).reason).toMatch(/^tier_not_allowed/);
    expect((await as(A, "agentMyPermissions", {})).tier).toBe("basic");
    tiersOn(true);
    expect((await as(A, "agentMyPermissions", {})).tier).toBe("certified");
  });

  test("email reveal (certified+): fresh TOTP, session only, orders of 30 days, 30 per 24 hours", async () => {
    clearLog();
    const mine = order({ agentId: A });
    staleTotp(A);
    expect((await as(A, "agentRevealEmail", { orderId: mine })).reason).toMatch(/^step_up_required/);
    freshTotp(A);
    const ok = await as(A, "agentRevealEmail", { orderId: mine });
    expect(ok.ok).toBe(true);
    expect(ok.email).toMatch(/@customers\.example\.com$/);
    expect(ok.left24h).toBe(29);
    // an old key (no session) is not enough for this
    s.db.query("INSERT INTO agent_perm_state (agent_id, tier, updated_at) VALUES (?, 'certified', ?) ON CONFLICT(agent_id) DO UPDATE SET tier = 'certified'").run(LEGACY, Date.now());
    const legacyOrder = order({ agentId: LEGACY });
    expect((await s.call("agentRevealEmail", { secretKey: LEGACY_KEY, orderId: legacyOrder })).reason).toMatch(/^session_required/);
    expect((await as(A, "agentRevealEmail", { orderId: order({ agentId: A, createdAt: Date.now() - 31 * 86_400_000 }) })).reason).toMatch(/^too_old/);
    // the 31st in 24 hours is refused (and alerts)
    for (let i = 0; i < 29; i++) s.db.query("INSERT INTO agent_op_log (agent_id, action, perm, target, result, created_at) VALUES (?, 'agentRevealEmail', 'customer.email_reveal', 'order:x', 'ok', ?)").run(A, Date.now());
    const capped = await as(A, "agentRevealEmail", { orderId: mine });
    expect(capped.reason).toMatch(/^daily_cap/);
    expect(s.db.query("SELECT kind FROM alert_throttle WHERE kind = 'agent_email_reveal_cap'").get()).not.toBeNull();
    // a basic agent never could
    expect((await as(B, "agentRevealEmail", { orderId: order({ agentId: B }) })).reason).toMatch(/^tier_not_allowed/);
  });

  test("resend the delivery email: 3 times per order per 24 hours", async () => {
    const mine = order({ agentId: B });
    for (let i = 0; i < 3; i++) expect((await as(B, "agentResendDeliveryEmail", { orderId: mine })).ok).toBe(true);
    expect((await as(B, "agentResendDeliveryEmail", { orderId: mine })).reason).toMatch(/^per_order_cap/);
    expect((await as(B, "agentResendDeliveryEmail", { orderId: order({ agentId: B }) })).ok).toBe(true);
  });

  test("the operator's per-partner exception opens or closes one permission", async () => {
    expect((await s.call("adminSetAgentPermOverride", { apiKey: OWNER_KEY, agentId: B, perm: "pricing.edit", enabled: false, note: "暂停改价" })).ok).toBe(true);
    expect((await as(B, "agentSaveMyPrice", { specId: 1, customPriceYuan: null })).reason).toMatch(/^tier_not_allowed/);
    expect((await s.call("adminSetAgentPermOverride", { apiKey: OWNER_KEY, agentId: B, perm: "pricing.edit", enabled: null })).ok).toBe(true);
    expect((await as(B, "agentSaveMyPrice", { specId: 1, customPriceYuan: null })).ok).toBe(true);
  });
});

describe("deposit and partner direct re-send", () => {
  test("not for basic / certified; partner needs the deposit; caps per amount, per 24 hours, count", async () => {
    clearLog();
    freshTotp(A);
    s.db.exec("DELETE FROM spec_costs WHERE spec_id = 1");
    setTier(ctx, A, "certified", "test", "test");
    expect((await as(A, "agentDirectResend", { orderId: order({ agentId: A }), reason: "卡密无效" })).reason).toMatch(/^tier_not_allowed/);
    setTier(ctx, A, "partner", "test", "test");
    const o1 = order({ agentId: A, yuan: 50 });
    expect((await as(A, "agentDirectResend", { orderId: o1, reason: "卡密无效" })).reason).toMatch(/^deposit_insufficient/);
    const rec = await s.call("adminRecordAgentDeposit", { apiKey: OWNER_KEY, agentId: A, amountYuan: 5000, ref: "USDT-TX-001" });
    expect(rec).toMatchObject({ ok: true, lockedFen: 500000 });
    expect((await s.call("adminRecordAgentDeposit", { apiKey: OWNER_KEY, agentId: A, amountYuan: 5000, ref: "USDT-TX-001" })).reason).toMatch(/^duplicate_ref/);
    const r1 = await as(A, "agentDirectResend", { orderId: o1, reason: "卡密无效" });
    expect(r1).toMatchObject({ ok: true, amountFen: 5000 });
    expect(depositLocked(ctx, A)).toBe(495000);
    const row = s.db.query("SELECT delivery_credential FROM orders WHERE id = ?").get(o1) as any;
    expect(row.delivery_credential).toMatch(/^NEW-/);
    expect(s.db.query("SELECT status FROM voucher_codes WHERE code_hash = ?").get(`old-${o1}`)).toMatchObject({ status: "replaced" });
    expect(s.db.query("SELECT COUNT(*) AS n FROM voucher_codes WHERE order_id = ? AND status = 'used'").get(o1)).toMatchObject({ n: 1 });
    // single amount cap ¥100
    expect((await as(A, "agentDirectResend", { orderId: order({ agentId: A, yuan: 150 }), reason: "卡密无效" })).reason).toMatch(/^amount_cap/);
    // risk score ≥ 30
    expect((await as(A, "agentDirectResend", { orderId: order({ agentId: A, yuan: 20, risk: 35 }), reason: "卡密无效" })).reason).toMatch(/^risk_high/);
    // ¥50 + ¥100 + ¥100 = ¥250; another ¥60 would pass ¥300 (count cap raised for a moment so the amount cap is what stops it)
    expect((await as(A, "agentDirectResend", { orderId: order({ agentId: A, yuan: 100 }), reason: "卡密无效" })).ok).toBe(true);
    expect((await as(A, "agentDirectResend", { orderId: order({ agentId: A, yuan: 100 }), reason: "卡密无效" })).ok).toBe(true);
    expect((await s.call("adminSetAgentTierRule", { apiKey: OWNER_KEY, tier: "partner", perm: "order.direct_resend", rule: { enabled: true, dailyCap: 5, perOrderDailyCap: 0, amountCapFen: 10000, dailyAmountCapFen: 30000, needsApproval: false } })).ok).toBe(true);
    expect((await as(A, "agentDirectResend", { orderId: order({ agentId: A, yuan: 60 }), reason: "卡密无效" })).reason).toMatch(/^daily_amount_cap/);
    expect((await s.call("adminSetAgentTierRule", { apiKey: OWNER_KEY, tier: "partner", perm: "order.direct_resend", reset: true })).ok).toBe(true);
    // a 4th, even a small one: 3 per 24 hours
    expect((await as(A, "agentDirectResend", { orderId: order({ agentId: A, yuan: 10 }), reason: "卡密无效" })).reason).toMatch(/^daily_cap/);
    expect(depositLocked(ctx, A)).toBe(500000 - 25000);
    expect(s.db.query("SELECT COUNT(*) AS n FROM agent_resends WHERE agent_id = ? AND status = 'pending_review'").get(A)).toMatchObject({ n: 3 });
    expect(s.db.query("SELECT 1 FROM anomalies WHERE kind = 'agent_direct_resend'").get()).not.toBeNull();
  });

  test("the operator reviews within 7 days: return (back to the deposit) or deduct; once only", async () => {
    const rows = s.db.query("SELECT id, amount_fen FROM agent_resends WHERE agent_id = ? AND status = 'pending_review' ORDER BY created_at").all(A) as { id: string; amount_fen: number }[];
    const before = depositLocked(ctx, A);
    expect((await s.call("adminReviewAgentResend", { apiKey: OWNER_KEY, id: rows[0]!.id, outcome: "return", note: "货的问题，平台承担" })).ok).toBe(true);
    expect(depositLocked(ctx, A)).toBe(before + rows[0]!.amount_fen);
    expect((await s.call("adminReviewAgentResend", { apiKey: OWNER_KEY, id: rows[1]!.id, outcome: "deduct", note: "合作伙伴承担" })).ok).toBe(true);
    expect(depositLocked(ctx, A)).toBe(before + rows[0]!.amount_fen);
    expect((await s.call("adminReviewAgentResend", { apiKey: OWNER_KEY, id: rows[1]!.id, outcome: "return", note: "再来一次" })).reason).toMatch(/^not_pending/);
    const frozen = s.db.query("SELECT COALESCE(SUM(cny_fen),0) AS f FROM balance_ledger WHERE account_kind = 'agent_deposit' AND account_id = ? AND bucket = 'frozen'").get(String(A)) as any;
    expect(frozen.f).toBe(rows[2]!.amount_fen);
    s.db.query("UPDATE agent_resends SET review_due_at = ? WHERE id = ?").run(Date.now() - 1000, rows[2]!.id);
    expect((await agentPermTick(ctx)).overdue).toBe(1);
  });

  test("the deposit account is the one self-collect will use: requirements are the largest, not added up", () => {
    setTier(ctx, B, "certified", "test", "test");
    expect(depositRequired(ctx, B)).toBe(100000);
    registerDepositRequirement("self_collect_test", (_c, id) => (id === B ? 100000 : 0));
    expect(depositRequired(ctx, B)).toBe(100000);
    registerDepositRequirement("self_collect_test", () => 0);
    setTier(ctx, B, "basic", "test", "test");
  });

  test("a deposit short of the tier for 7 days: reminder first, then down to the tier it still covers", async () => {
    // A is partner (needs ¥5,000) with less locked now
    s.db.query("UPDATE agent_perm_state SET deposit_short_since = NULL WHERE agent_id = ?").run(A);
    await agentPermTick(ctx);
    expect(state(A).deposit_short_since).toBeGreaterThan(0);
    expect(state(A).tier).toBe("partner");
    s.db.query("UPDATE agent_perm_state SET deposit_short_since = ? WHERE agent_id = ?").run(Date.now() - 8 * 86_400_000, A);
    expect((await agentPermTick(ctx)).downgraded).toBe(1);
    expect(state(A).tier).toBe("certified"); // ¥4,800-ish still covers ¥1,000
  });
});

describe("requests to the operator", () => {
  test("refund / confirm / re-send requests: conditions, no duplicates, the operator decides", async () => {
    clearLog();
    const paid = order({ agentId: B, status: "已支付" });
    staleTotp(B);
    expect((await as(B, "agentRequestAction", { kind: "refund", orderId: paid, reason: "顾客重复下单" })).reason).toMatch(/^step_up_required/);
    freshTotp(B);
    const r = await as(B, "agentRequestAction", { kind: "refund", orderId: paid, reason: "顾客重复下单" });
    expect(r.ok).toBe(true);
    expect((await as(B, "agentRequestAction", { kind: "refund", orderId: paid, reason: "再申请一次" })).reason).toMatch(/^already_pending/);
    expect((await as(B, "agentRequestAction", { kind: "confirm", orderId: paid, reason: "顾客说付了" })).reason).toMatch(/^not_waiting/);
    expect((await as(B, "agentRequestAction", { kind: "confirm", orderId: order({ agentId: B, status: "已提交" }), reason: "顾客说付了" })).reason).toMatch(/^no_proof/);
    expect((await as(B, "agentRequestAction", { kind: "confirm", orderId: order({ agentId: B, status: "已提交", proof: "TX-AP-1" }), reason: "顾客说付了" })).ok).toBe(true);
    expect((await as(B, "agentRequestAction", { kind: "refund", orderId: order({ agentId: A, status: "已支付" }), reason: "碰别人的单" })).reason).toMatch(/^not_yours/);
    expect(state(B).suspended).toBe(1);
    unsuspend(B);
    const list = await s.call("adminListAgentRequests", { apiKey: OWNER_KEY });
    const mine = list.requests.find((x: any) => x.id === r.requestId);
    expect(mine).toMatchObject({ kind: "refund", status: "pending", amountFen: 5000 });
    expect((await s.call("adminDecideAgentRequest", { apiKey: OWNER_KEY, id: r.requestId, done: true, note: "已在订单页退款" })).ok).toBe(true);
    expect((await as(B, "agentListMyRequests", {})).requests.find((x: any) => x.id === r.requestId).status).toBe("done");
    // the request did not refund anything by itself
    expect(s.db.query("SELECT status FROM orders WHERE id = ?").get(paid)).toMatchObject({ status: "已支付" });
  });
});

describe("tier upgrade", () => {
  test("apply with documents → the operator needs the deposit → approve → documents deleted", async () => {
    setTier(ctx, B, "basic", "test", "test");
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001", "hex").toString("base64");
    const ap = await as(B, "agentApplyTier", { toTier: "certified", realName: "张三", idLast4: "123X", docs: [{ name: "身份证.png", mime: "image/png", dataBase64: png }] });
    expect(ap.ok).toBe(true);
    expect((await as(B, "agentApplyTier", { toTier: "certified", realName: "张三", idLast4: "123X", docs: [{ name: "a.png", mime: "image/png", dataBase64: png }] })).reason).toMatch(/^already_pending/);
    const docsDir = join(s.dir, "agent-docs");
    expect(readdirSync(docsDir).filter((f) => f.startsWith(ap.applicationId)).length).toBe(1);
    const doc = await s.call("adminGetAgentTierDoc", { apiKey: OWNER_KEY, applicationId: ap.applicationId, index: 0 });
    expect(doc.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect((await s.call("adminDecideAgentTierApplication", { apiKey: OWNER_KEY, applicationId: ap.applicationId, approve: true, note: "实名核对通过" })).reason).toMatch(/^deposit_short/);
    expect((await s.call("adminRecordAgentDeposit", { apiKey: OWNER_KEY, agentId: B, amountYuan: 1000, ref: "BANK-0001" })).ok).toBe(true);
    expect((await s.call("adminDecideAgentTierApplication", { apiKey: OWNER_KEY, applicationId: ap.applicationId, approve: true, note: "实名核对通过" })).ok).toBe(true);
    expect(state(B).tier).toBe("certified");
    expect(readdirSync(docsDir).filter((f) => f.startsWith(ap.applicationId)).length).toBe(0);
    expect((await s.call("adminGetAgentTierDoc", { apiKey: OWNER_KEY, applicationId: ap.applicationId, index: 0 })).reason).toMatch(/^docs_deleted/);
    const kept = s.db.query("SELECT real_name, id_last4, status FROM agent_tier_applications WHERE id = ?").get(ap.applicationId) as any;
    expect(kept).toMatchObject({ real_name: "张三", id_last4: "123X", status: "approved" });
    expect(existsSync(docsDir)).toBe(true);
  });

  test("AI handoff goes to a certified partner who opted in, never to a basic one", async () => {
    expect((await as(B, "agentSetHandoff", { on: true })).ok).toBe(true);
    expect(await notifyAgentHandoff(ctx, "702", "c@customers.example.com", "要人工")).toBe(true);
    setTier(ctx, B, "basic", "test", "test");
    expect(await notifyAgentHandoff(ctx, "702", "c@customers.example.com", "要人工")).toBe(false);
    expect((await as(B, "agentSetHandoff", { on: true })).reason).toMatch(/^tier_not_allowed/);
  });

  test("the admin overview and the partner's own pages answer", async () => {
    const o = await s.call("adminAgentPermOverview", { apiKey: OWNER_KEY });
    expect(o.ok).toBe(true);
    expect(o.perms.length).toBeGreaterThan(5);
    expect(o.never.length).toBe(4);
    expect(o.agents.find((a: any) => a.id === A)).toBeTruthy();
    expect((await s.call("adminAgentPermDetail", { apiKey: OWNER_KEY, agentId: A })).ok).toBe(true);
    expect((await s.call("adminAgentOpLog", { apiKey: OWNER_KEY, problemsOnly: true })).entries.length).toBeGreaterThan(0);
    const mineLog = await as(B, "agentOpLog", {});
    expect(mineLog.ok).toBe(true);
    expect(mineLog.entries.every((e: any) => e.agentId === B)).toBe(true);
    const me = await as(B, "agentMyPermissions", {});
    expect(me.ok).toBe(true);
    expect(me.never.length).toBe(4);
  });
});

describe("partner and promoter cannot be the same person", () => {
  const apply = async (email: string) => {
    // main 10-23 limits agent applications per IP per hour; these come from one test IP
    s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('agent_apply_ip_per_hour', '1000'), ('agent_apply_global_per_hour', '1000')");
    const r = await s.call("submitAgentApplication", { applicantName: "推广员甲", email, emailConfirm: email, contact: "@x", contactType: "telegram", channelText: "朋友圈", agreementAccepted: true, thresholdAnswer: "accept" });
    expect(r.ok).toBe(true);
    return r.applicationId as string;
  };
  const approve = (id: string) => s.call("adminApproveAgentApplication", { apiKey: OWNER_KEY, applicationId: id, attributionDays: 30, mode: "random", reason: "通过" });

  test("an email that already has a promoter identity is refused, in plain Chinese", async () => {
    const email = "promoter-one@example.com";
    s.db.query("INSERT OR IGNORE INTO accounts (email_norm, created_at) VALUES (?, ?)").run(email, Date.now());
    const acc = (s.db.query("SELECT id FROM accounts WHERE email_norm = ?").get(email) as { id: number }).id;
    s.db.query("INSERT INTO account_identities (account_id, kind, ref_id, status, created_at) VALUES (?, 'promoter', 'P1', 'active', ?)").run(acc, Date.now());
    const r = await approve(await apply(email));
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("identity_conflict: 这个邮箱已经是推广员，合作伙伴和推广员不能同时做");
    expect(s.db.query("SELECT 1 FROM agents WHERE email = ?").get(email)).toBeNull();
  });

  test("the promoters table (推广员线) is checked too when it exists; other emails still pass", async () => {
    // after the merge the real table from 0202_referral.sql exists (code / email_norm / times are NOT NULL)
    s.db.exec("CREATE TABLE IF NOT EXISTS promoters (id INTEGER PRIMARY KEY, email TEXT, status TEXT)");
    const cols = (s.db.query("PRAGMA table_info(promoters)").all() as { name: string }[]).map((c) => c.name);
    if (cols.includes("code")) s.db.query("INSERT INTO promoters (code, email, email_norm, status, created_at, updated_at) VALUES ('PT2AB', 'Promoter-Two@Example.com', 'promoter-two@example.com', 'active', ?, ?)").run(Date.now(), Date.now());
    else s.db.query("INSERT INTO promoters (email, status) VALUES ('Promoter-Two@Example.com', 'active')").run();
    expect((await approve(await apply("promoter-two@example.com"))).reason).toMatch(/^identity_conflict: 这个邮箱已经是推广员/);
    expect((await approve(await apply("plain-agent@example.com"))).ok).toBe(true);
  });
});
