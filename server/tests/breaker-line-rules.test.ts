// Automatic breaker rules the other lines add (熔断清单 B2 最后一段, docs/refactor/phase5-breaker-rules.md):
// promoter commissions, lottery cash, agents' own collection. For each rule: it fires at the threshold,
// not below it; switched off it says nothing; in log mode (the default) or with the master switch off
// it only writes a hit; live with the master switch on it trips its local breaker.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { Ctx } from "../src/space-sdk";
import { captureTelegram } from "../src/core/alerts";
import { featureStopped, invalidateLocalBreakers, localBreakerFor, selfCollectStopped } from "../src/core/breaker";
import { actionThreshold, ensureRuleRows, evaluateRules, executeDuePending, loadRule } from "../src/core/breaker_rules";
import { depositRecord } from "../src/core/agent_deposit";
import { readiness } from "../src/modules/self_collect";
import { startServer, type TestServer } from "./helpers";

let s: TestServer;
let ctx: Ctx;
const DAY = 86400_000;

beforeAll(async () => {
  s = await startServer();
  const d = drizzle(s.db);
  ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
  captureTelegram(() => {});
  ensureRuleRows(ctx);
}, 120_000);
afterAll(async () => {
  captureTelegram(null);
  await s?.stop();
});

const NEW_RULES = ["referral_commission_surge", "lottery_cash_hour", "lottery_cash_day", "self_collect_confirm_burst", "self_collect_over_deposit"];
const setRule = (key: string, patch: Record<string, unknown>) => {
  const sets = Object.entries(patch).map(([k]) => `${k} = ?`).join(", ");
  s.db.query(`UPDATE breaker_rules SET ${sets} WHERE key = ?`).run(...(Object.values(patch) as any[]), key);
};
const hits = (key: string) => s.db.query("SELECT * FROM breaker_rule_hits WHERE rule_key = ? ORDER BY id").all(key) as any[];
/** the hits that reached the action threshold (below it a rule may still log an alert-stage hit) */
const actionHits = (key: string) => hits(key).filter((h) => h.stage === "action");
const stages = (key: string) => hits(key).map((h) => h.stage);
const clearHits = (key: string) => s.db.query("DELETE FROM breaker_rule_hits WHERE rule_key = ?").run(key);
const master = (on: boolean) => s.db.query("UPDATE settings SET value = ? WHERE key = 'breaker_auto_enabled'").run(on ? "1" : "0");
function releaseAll() {
  s.db.exec("UPDATE circuit_breakers SET released_at = 1 WHERE released_at IS NULL");
  invalidateLocalBreakers();
}

describe("defaults: every new rule is log only, the master switch is off", () => {
  test("rows exist with mode log; nothing acts", () => {
    for (const k of NEW_RULES) {
      const r = loadRule(ctx, k);
      expect([k, r?.mode, r?.enabled]).toEqual([k, "log", 1]);
    }
    expect((s.db.query("SELECT value FROM settings WHERE key = 'breaker_auto_enabled'").get() as any).value).toBe("0");
  });
  // The once-a-minute guard was one for the whole process: on a fast machine the test file before this one had just
  // filled its own database, so this file's database got no rows and 11 tests failed (2026-10-31, the Mac).
  test("a second database within the same minute still gets its rows", () => {
    ensureRuleRows(ctx);
    const other = new Database(":memory:");
    other.exec((s.db.query("SELECT sql FROM sqlite_master WHERE name = 'breaker_rules'").get() as { sql: string }).sql);
    const d = drizzle(other);
    const otherCtx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
    ensureRuleRows(otherCtx);
    expect(NEW_RULES.map((k) => loadRule(otherCtx, k)?.mode)).toEqual(NEW_RULES.map(() => "log"));
    other.close();
  });
});

describe("推广员提成暴涨 (referral_commission_surge)", () => {
  const KEY = "referral_commission_surge";
  let seq = 0;
  const commission = (yuan: number, at = Date.now(), kind = "referral") =>
    s.db.query("INSERT INTO payables (payee_kind, payee_id, kind, source_kind, source_id, cny_fen, state, created_at, state_at) VALUES ('promoter', '1', ?, 'order', ?, ?, 'pending', ?, ?)")
      .run(kind, `T-${++seq}`, Math.round(yuan * 100), at, at);

  test("fires at ¥1,000 with no history, not at ¥999.99; refunds' reverse rows and other payees do not count", async () => {
    commission(999.99);
    commission(500, Date.now(), "clawback");
    s.db.query("INSERT INTO payables (payee_kind, payee_id, kind, cny_fen, state, created_at, state_at) VALUES ('agent', '1', 'commission', 50000, 'pending', ?, ?)").run(Date.now(), Date.now());
    await evaluateRules(ctx, "monitor");
    expect(hits(KEY).length).toBe(0);
    commission(0.01);
    await evaluateRules(ctx, "monitor");
    expect(hits(KEY).map((h) => [h.outcome, h.stage, h.value, h.threshold])).toEqual([["logged", "action", 1000, 1000]]);
    expect(featureStopped(ctx, "payout")).toBe(false);
  });

  test("the threshold follows the 4 windows before: 2 × their average when that is above ¥1,000", async () => {
    clearHits(KEY);
    // 4 earlier weeks with ¥3,200 in all → average ¥800 → threshold max(1000, 1600) = 1600
    for (let w = 1; w <= 4; w++) commission(800, Date.now() - (7 * w + 3) * DAY);
    // older than the 4 windows: not in the average
    commission(100000, Date.now() - 40 * DAY);
    expect(actionThreshold(ctx, loadRule(ctx, KEY)!)).toBe(1600);
    await evaluateRules(ctx, "monitor");
    expect(hits(KEY).length).toBe(0); // ¥1,000 this week is below ¥1,600
    commission(600);
    await evaluateRules(ctx, "monitor");
    expect(hits(KEY).map((h) => [h.value, h.threshold])).toEqual([[1600, 1600]]);
  });

  test("off switch: a disabled rule writes nothing; live with the master off only logs; live + master: 2-minute window, then payouts stop", async () => {
    clearHits(KEY);
    setRule(KEY, { enabled: 0 });
    await evaluateRules(ctx, "monitor");
    expect(hits(KEY).length).toBe(0);
    setRule(KEY, { enabled: 1, mode: "live" });
    await evaluateRules(ctx, "monitor");
    expect(hits(KEY).map((h) => h.outcome)).toEqual(["logged"]);
    clearHits(KEY);
    master(true);
    try {
      await evaluateRules(ctx, "monitor");
      expect(hits(KEY).map((h) => h.outcome)).toEqual(["pending"]);
      expect(featureStopped(ctx, "payout")).toBe(false);
      s.db.query("UPDATE breaker_rule_hits SET execute_at = ? WHERE rule_key = ?").run(Date.now() - 1, KEY);
      expect(await executeDuePending(ctx)).toBe(1);
      invalidateLocalBreakers();
      expect(featureStopped(ctx, "payout")).toBe(true);
      expect(localBreakerFor(ctx, "feature", "payout")?.source).toBe("auto");
    } finally {
      master(false);
      setRule(KEY, { mode: "log" });
      releaseAll();
      s.db.exec("DELETE FROM payables WHERE payee_kind = 'promoter'");
    }
  }, 30_000);
});

describe("抽奖现金暴涨 (lottery_cash_hour / lottery_cash_day)", () => {
  let draw = 0;
  const reward = (yuan: number, at = Date.now(), o: { kind?: "cash" | "coupon"; swappedFrom?: number } = {}) =>
    s.db.query(`INSERT INTO lottery_rewards (draw_id, chance_id, payment_id, campaign_id, prize_id, player_id, email_norm, kind, face_fen, swapped_from_fen, status, created_at, updated_at)
      VALUES (?, 'c', 'p', 1, 1, 1, 'x@example.com', ?, ?, ?, 'pending', ?, ?)`)
      .run(++draw, o.kind ?? "cash", Math.round(yuan * 100), o.swappedFrom == null ? null : Math.round(o.swappedFrom * 100), at, at);

  test("1 hour: fires at ¥100, not at ¥99.99; a cash prize swapped for a coupon counts its cash, an ordinary coupon does not", async () => {
    setRule("lottery_cash_day", { enabled: 0 });
    reward(88);
    reward(17, Date.now(), { kind: "coupon", swappedFrom: 11.99 }); // swapped: counts ¥11.99
    reward(50, Date.now(), { kind: "coupon" }); // a coupon prize: not cash
    reward(500, Date.now() - 2 * 3600_000); // outside the hour
    await evaluateRules(ctx, "monitor");
    expect(stages("lottery_cash_hour")).toEqual(["alert"]); // ¥99.99: past the ¥50 alert, below the ¥100 action
    reward(0.01);
    await evaluateRules(ctx, "monitor");
    expect(actionHits("lottery_cash_hour").map((h) => [h.outcome, h.value, h.threshold])).toEqual([["logged", 100, 100]]);
    expect(featureStopped(ctx, "lottery_cash")).toBe(false);
  });

  test("the day (Beijing): fires at ¥150, not at ¥149.99; yesterday does not count; the scope is the day", async () => {
    setRule("lottery_cash_hour", { enabled: 0 });
    setRule("lottery_cash_day", { enabled: 1 });
    s.db.exec("DELETE FROM lottery_rewards");
    const dayStart = Math.floor((Date.now() + 8 * 3600_000) / DAY) * DAY - 8 * 3600_000;
    reward(1000, dayStart - 1000); // yesterday (Beijing)
    reward(149.99);
    await evaluateRules(ctx, "monitor");
    expect(stages("lottery_cash_day")).toEqual(["alert"]); // ¥149.99 (yesterday's ¥1,000 left out)
    reward(0.01);
    await evaluateRules(ctx, "monitor");
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    expect(actionHits("lottery_cash_day").map((h) => [h.outcome, h.value, h.scope_type, h.scope_id])).toEqual([["logged", 150, "day", today]]);
  });

  test("off switch, then live + master: lottery cash stops at once", async () => {
    clearHits("lottery_cash_day");
    setRule("lottery_cash_day", { enabled: 0 });
    await evaluateRules(ctx, "monitor");
    expect(hits("lottery_cash_day").length).toBe(0);
    setRule("lottery_cash_day", { enabled: 1, mode: "live" });
    master(true);
    try {
      await evaluateRules(ctx, "monitor");
      expect(hits("lottery_cash_day").map((h) => h.outcome)).toEqual(["executed"]);
      invalidateLocalBreakers();
      expect(featureStopped(ctx, "lottery_cash")).toBe(true);
    } finally {
      master(false);
      setRule("lottery_cash_day", { mode: "log" });
      setRule("lottery_cash_hour", { enabled: 1 });
      releaseAll();
      s.db.exec("DELETE FROM lottery_rewards");
    }
  }, 30_000);
});

describe("合作伙伴自有收款 (self_collect_confirm_burst / self_collect_over_deposit)", () => {
  let n = 0;
  const confirmed = (agentId: number, yuan = 10, by = `agent:${agentId}`, at = Date.now()) =>
    s.db.query("INSERT INTO agent_sc_orders (order_id, agent_id, method, spec_id, payable_fen, platform_share_fen, agent_share_fen, state, confirmed_by, confirmed_at, created_at, updated_at) VALUES (?, ?, 'qr_alipay', 1, ?, ?, 0, 'deducted', ?, ?, ?, ?)")
      .run(`SC-T-${++n}`, agentId, Math.round(yuan * 100), Math.round(yuan * 100), by, at, at, at);

  test("confirm burst: fires at 10 of the partner's own confirmations in an hour, not at 9; the operator's and older ones do not count", async () => {
    setRule("self_collect_over_deposit", { enabled: 0 });
    for (let i = 0; i < 9; i++) confirmed(701);
    confirmed(701, 10, "owner:starry");
    confirmed(701, 10, "agent:701", Date.now() - 2 * 3600_000);
    for (let i = 0; i < 12; i++) confirmed(702, 10, "agent:702", Date.now() - 2 * 3600_000);
    await evaluateRules(ctx, "monitor");
    expect(hits("self_collect_confirm_burst").map((h) => [h.stage, h.scope_id, h.value])).toEqual([["alert", "701", 9]]);
    confirmed(701);
    await evaluateRules(ctx, "monitor");
    expect(actionHits("self_collect_confirm_burst").map((h) => [h.outcome, h.scope_type, h.scope_id, h.value])).toEqual([["logged", "agent", "701", 10]]);
  });

  test("confirm burst off, then live + master: only that partner's own collection stops", async () => {
    clearHits("self_collect_confirm_burst");
    setRule("self_collect_confirm_burst", { enabled: 0 });
    await evaluateRules(ctx, "monitor");
    expect(hits("self_collect_confirm_burst").length).toBe(0);
    setRule("self_collect_confirm_burst", { enabled: 1, mode: "live", cancel_window_sec: 0 });
    master(true);
    s.db.exec("UPDATE settings SET value = '1' WHERE key = 'agent_self_collect_enabled'");
    try {
      await evaluateRules(ctx, "monitor");
      expect(hits("self_collect_confirm_burst").map((h) => h.outcome)).toEqual(["executed"]);
      invalidateLocalBreakers();
      expect(selfCollectStopped(ctx, 701)).toBe(true);
      expect(selfCollectStopped(ctx, 702)).toBe(false);
      expect(featureStopped(ctx, "agent_self_collect")).toBe(false);
      expect((await readiness(ctx, 701)).why).toBe("平台临时维护，暂停店主收款");
      expect((await readiness(ctx, 702)).why).not.toBe("平台临时维护，暂停店主收款");
    } finally {
      master(false);
      s.db.exec("UPDATE settings SET value = '0' WHERE key = 'agent_self_collect_enabled'");
      setRule("self_collect_confirm_burst", { mode: "log", cancel_window_sec: 120 });
      releaseAll();
    }
  }, 30_000);

  test("over deposit: fires when an hour's own confirmations reach the deposit (100%), not below; partners without a deposit requirement are skipped", async () => {
    setRule("self_collect_confirm_burst", { enabled: 0 });
    setRule("self_collect_over_deposit", { enabled: 1 });
    s.db.exec("DELETE FROM agent_sc_orders");
    const now = Date.now();
    // agent 801: ¥1,000 required and locked; agent 802: no profile → no requirement
    s.db.query("INSERT INTO agent_sc_profiles (agent_id, enabled, deposit_required_fen, created_at, updated_at) VALUES (801, 1, 100000, ?, ?)").run(now, now);
    expect(depositRecord(ctx, 801, 100000, { by: "test", note: "test deposit" }).ok).toBe(true);
    confirmed(801, 994);
    confirmed(802, 5000);
    await evaluateRules(ctx, "monitor");
    // 99.4% → 99: past the 80% alert, below 100%; agent 802 (no requirement) is not measured at all
    expect(hits("self_collect_over_deposit").map((x) => [x.stage, x.scope_id, x.value])).toEqual([["alert", "801", 99]]);
    confirmed(801, 6);
    await evaluateRules(ctx, "monitor");
    const h = actionHits("self_collect_over_deposit");
    expect(h.map((x) => [x.outcome, x.scope_id, x.value])).toEqual([["logged", "801", 100]]);
    expect(JSON.parse(h[0].detail_json)).toEqual({ confirmedYuan: 1000, depositYuan: 1000 });
  });

  test("over deposit off, then live + master: that partner stops at once", async () => {
    clearHits("self_collect_over_deposit");
    setRule("self_collect_over_deposit", { enabled: 0 });
    await evaluateRules(ctx, "monitor");
    expect(hits("self_collect_over_deposit").length).toBe(0);
    setRule("self_collect_over_deposit", { enabled: 1, mode: "live" });
    master(true);
    try {
      await evaluateRules(ctx, "monitor");
      expect(hits("self_collect_over_deposit").map((x) => x.outcome)).toEqual(["executed"]);
      invalidateLocalBreakers();
      expect(selfCollectStopped(ctx, 801)).toBe(true);
      expect(selfCollectStopped(ctx, 802)).toBe(false);
    } finally {
      master(false);
      setRule("self_collect_over_deposit", { mode: "log" });
      setRule("self_collect_confirm_burst", { enabled: 1 });
      releaseAll();
    }
  }, 30_000);
});
