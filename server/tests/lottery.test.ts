// 抽奖转盘 L7 (2026-10-28, docs/refactor/phase5-lottery.md): switch off = invisible; eligibility
// (amount strictly over the threshold, kinds, partners, agent sites, risk hold → released);
// odds sanity with a seeded roll; one draw per chance under concurrency; quotas, budgets and the
// per-person cash rule under concurrency; ≥ ¥50 needs approval; refund void / clawback; coupons
// single-item only; cash into the weekly payout list after the cooling-off; admin locks.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { Ctx } from "../src/space-sdk";
import { advanceCooling } from "../src/core/ledgers";
import { buildWeeklyPayout, markLinePaid } from "../src/core/payouts";
import { releaseEarly } from "../src/core/delayed_change";
import { runWithSite } from "../src/core/site";
import {
  afterDraw, chanceById, chanceToken, countKinds, drawChance, LotteryActions, lotteryTick, MAX_PRIZE_FEN, paymentEligibility, pickPrize,
  prizesOf, seededRoll, simulate, validatePrizes, type PrizeInput,
} from "../src/modules/lottery";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
let ctx: Ctx;
const sha = (x: string) => createHash("sha256").update(x).digest("hex");
const setSetting = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
const PW = "lookup-1234";
let ipSeq = 1;
const nextIp = () => `10.77.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`;

const place = async (extra: Record<string, unknown> = {}) => {
  const email = (extra.email as string) ?? uniqueEmail();
  const r = await callAt(nextIp(), "createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, emailConfirm: email, lookupPassword: PW, paymentProof: `LT-${Math.random()}`, ...extra });
  expect(r.ok).toBe(true);
  return r.order.id as string;
};
const pay = (id: string) => s.call("confirmPaid", { orderId: id, source: "admin", apiKey: OWNER_KEY });
const chanceOf = (orderId: string) => s.db.query("SELECT c.* FROM lottery_chances c JOIN payment_items i ON i.payment_id = c.payment_id WHERE i.ref_kind = 'order' AND i.ref_id = ?").get(orderId) as any;
const rewardOf = (chanceId: string) => s.db.query("SELECT * FROM lottery_rewards WHERE chance_id = ?").get(chanceId) as any;
const coupon = (id: number) => s.db.query("SELECT * FROM coupons WHERE id = ?").get(id) as any;
const addCodes = (n: number) => { const t = Date.now(); for (let i = 0; i < n; i++) s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, ?, ?, 'available', ?)").run(`plain:LT-${t}-${i}`, `LT-${t}-${i}`, t); };
async function paidChance(extra: Record<string, unknown> = {}): Promise<{ orderId: string; email: string; ch: any }> {
  const email = (extra.email as string) ?? uniqueEmail();
  const orderId = await place({ ...extra, email });
  await pay(orderId);
  return { orderId, email, ch: chanceOf(orderId) };
}
/** Spin in-process with a fixed roll (each spin from its own IP unless told otherwise). */
async function spin(chanceId: string, roll: number, ip = nextIp()) {
  const r = drawChance(ctx, chanceId, { ip, roll: () => roll });
  await afterDraw(ctx, r);
  return r;
}
/** A browser call with its own client IP. */
async function callAt(ip: string, action: string, args: Record<string, unknown>): Promise<any> {
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", "x-real-ip": ip }, body: JSON.stringify({ action, args }) });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
const tokenOf = (chanceId: string) => chanceToken(chanceById(ctx, chanceId)!);

/** 8 cells: one prize at 100%, the rest 0% (a "thanks" cell is required). */
function onlyPrize(p: Partial<PrizeInput> & { kind: "cash" | "coupon"; faceFen: number }): PrizeInput[] {
  const base = { nameEn: "", minSpendFen: 0, couponDays: 30, quotaDay: 0, quotaWeek: 0, quotaMonth: 0, needsApproval: false, grand: false };
  const cells: PrizeInput[] = [{ ...base, cell: 0, nameZh: "谢谢参与", kind: "none", faceFen: 0, couponDays: 0, oddsBp: 0 }];
  cells.push({ ...base, cell: 1, nameZh: p.kind === "cash" ? `现金 ¥${p.faceFen / 100}` : "测试券", oddsBp: 10000, ...p } as PrizeInput);
  for (let c = 2; c < 8; c++) cells.push({ ...base, cell: c, nameZh: `满20减2-${c}`, kind: "coupon", faceFen: 200, minSpendFen: 2000, oddsBp: 0 });
  return cells;
}
async function useCampaign(prizes: PrizeInput[]): Promise<number> {
  const ov = await s.call("adminLotteryOverview", { apiKey: OWNER_KEY });
  for (const c of ov.campaigns) if (c.status === "active") expect((await s.call("adminLotteryEndCampaign", { apiKey: OWNER_KEY, id: c.id })).ok).toBe(true);
  const n = await s.call("adminLotteryNewCampaign", { apiKey: OWNER_KEY });
  expect(n.ok).toBe(true);
  const saved = await s.call("adminLotterySavePrizes", { apiKey: OWNER_KEY, campaignId: n.id, prizes });
  expect(saved.reason).toBe("ok");
  expect((await s.call("adminLotteryStartCampaign", { apiKey: OWNER_KEY, id: n.id })).ok).toBe(true);
  return n.id;
}
let DEFAULT_PRIZES: PrizeInput[] = [];
/** Insert a row filling every NOT NULL column without a default (for sub-orders the HTTP API cannot make cheaply). */
function insertMinimal(table: string, values: Record<string, unknown>): void {
  const cols = s.db.query(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown; pk: number }[];
  const row: Record<string, unknown> = {};
  for (const c of cols) if (c.notnull && c.dflt_value === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 0 : "";
  Object.assign(row, values);
  const keys = Object.keys(row);
  s.db.query(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...(keys.map((k) => row[k]) as any[]));
}

beforeAll(async () => {
  s = await startServer({ SA_RATE_LIMIT_MAX: "100000" });
  const d = drizzle(s.db);
  ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.exec("DELETE FROM voucher_pools");
  addCodes(120);
  DEFAULT_PRIZES = prizesOf(ctx, 1).map((p) => ({ cell: p.cell, nameZh: p.name_zh, nameEn: p.name_en, kind: p.kind, faceFen: p.face_fen, minSpendFen: p.min_spend_fen, couponDays: p.coupon_days, oddsBp: p.odds_bp, quotaDay: p.quota_day, quotaWeek: p.quota_week, quotaMonth: p.quota_month, needsApproval: p.needs_approval === 1, grand: p.grand === 1 }));
}, 120_000);
// Windows sometimes still holds the temp folder for a moment after the server exits (EBUSY); the folder is a throw-away
afterAll(async () => { await s?.stop().catch(() => {}); });

describe("switch off = invisible", () => {
  test("defaults: off, campaign 1 is a draft with the agreed table; nothing answers and a paid order gets no chance", async () => {
    const info = await s.call("lotteryPublicInfo", {});
    expect(info.enabled).toBe(false);
    expect(info.prizes).toEqual([]);
    expect(info.colors.gold).toBe("#C9A24D");
    // the default table (starry 2026-10-21): 55% thanks, 42% coupons, 3% cash (¥5–¥888)
    const odds = (k: string) => DEFAULT_PRIZES.filter((p) => p.kind === k).reduce((t, p) => t + p.oddsBp, 0);
    expect([odds("none"), odds("coupon"), odds("cash")]).toEqual([5500, 4200, 300]);
    expect(DEFAULT_PRIZES.filter((p) => p.kind === "cash").map((p) => p.faceFen)).toEqual([500, 1880, 8800, 88800]);
    expect((s.db.query("SELECT status FROM lottery_campaigns WHERE id = 1").get() as any).status).toBe("draft");
    const { orderId, email } = await paidChance();
    expect(chanceOf(orderId)).toBeNull();
    expect((await s.call("lotteryMine", { email, lookupPassword: PW, orderId })).reason).toStartWith("not_enabled");
    expect((await s.call("lotteryDraw", { email, lookupPassword: PW, orderId, chanceId: "LC-X" })).reason).toStartWith("not_enabled");
    const sf = await s.call("getStorefront", {});
    expect(sf.settings?.lottery_enabled ?? "0").toBe("0");
    expect(s.db.query("SELECT COUNT(*) AS n FROM lottery_chances").get()).toEqual({ n: 0 });
  });
});

describe("eligibility", () => {
  test("switch on + the campaign started: a paid ¥176 order gets one chance; the rules page shows the table", async () => {
    setSetting("lottery_enabled", "1");
    setSetting("lottery_daily_draws_per_person", "100");
    for (const k of ["lottery_cash_budget_day_yuan", "lottery_cash_budget_month_yuan", "lottery_coupon_budget_month_yuan"]) setSetting(k, "100000");
    setSetting("lottery_rate_guard_multiple", "20");
    expect((await s.call("adminLotteryStartCampaign", { apiKey: OWNER_KEY, id: 1 })).ok).toBe(true);
    const { ch } = await paidChance();
    expect(ch.status).toBe("available");
    expect(ch.amount_fen).toBe(17600);
    expect(ch.expires_at - Date.now()).toBeGreaterThan(29 * 86400_000);
    expect(ch.delivered_at).not.toBeNull(); // the codes went out at once
    const info = await s.call("lotteryPublicInfo", {});
    expect(info.enabled).toBe(true);
    expect(info.prizes.map((p: any) => p.oddsPct)).toEqual(DEFAULT_PRIZES.map((p) => p.oddsBp / 100));
    expect(info.rules.minPaidYuan).toBe(10);
    expect(info.rules.maxPrizeYuan).toBe(50000);
    expect(info.campaign.oddsVersion).toMatch(/^[0-9a-f]{12}$/);
  });

  test("strictly MORE than the threshold (equal does not count)", async () => {
    setSetting("lottery_min_paid_yuan", "176");
    const eq = await paidChance();
    expect(eq.ch).toBeNull();
    setSetting("lottery_min_paid_yuan", "175.99");
    expect((await paidChance()).ch.status).toBe("available");
    setSetting("lottery_min_paid_yuan", "10");
  });

  test("kinds: goods and GPT count by default; card opening and top-up never do", async () => {
    expect([...countKinds(ctx)].sort()).toEqual(["goods", "gpt"]);
    // a GPT top-up product (commission stream gpt_topup) counts only as "gpt"
    s.db.exec("UPDATE specs SET commission_stream = 'gpt_topup' WHERE id = 1");
    setSetting("lottery_count_kinds", "goods");
    expect((await paidChance()).ch).toBeNull();
    setSetting("lottery_count_kinds", "goods,gpt");
    expect((await paidChance()).ch.status).toBe("available");
    s.db.exec("UPDATE specs SET commission_stream = 'goods' WHERE id = 1");
    // a payment that only covers a card top-up: not counted
    const rid = `RC-LT-${Date.now()}`;
    insertMinimal("card_recharges", { id: rid, email: uniqueEmail(), due_yuan: "500", status: "已支付", created_at: Date.now(), updated_at: Date.now() });
    insertMinimal("payments", { id: `PAY-LT-${rid}`, site_id: "main", collector: "platform", channel: "usdt", amount_fen: 50000, status: "paid", created_at: Date.now(), updated_at: Date.now() });
    s.db.query("INSERT INTO payment_items (payment_id, ref_kind, ref_id, role, amount_fen, seq) VALUES (?, 'card_recharge', ?, 'item', 50000, 0)").run(`PAY-LT-${rid}`, rid);
    expect(paymentEligibility(ctx, `PAY-LT-${rid}`).reason).toBe("kind_not_counted");
    setSetting("lottery_count_kinds", "goods,gpt,recharge");
    expect(paymentEligibility(ctx, `PAY-LT-${rid}`).ok).toBe(true);
    setSetting("lottery_count_kinds", "goods,gpt");
  });

  test("partners, promoters and wholesalers themselves cannot draw (email / device)", async () => {
    const agentEmail = uniqueEmail();
    s.db.query("INSERT INTO agents (name, contact, email, ref_code, status, created_at) VALUES ('抽奖合作伙伴', '', ?, '941', 'approved', ?)").run(agentEmail, Date.now());
    const a = await paidChance({ email: agentEmail });
    expect(a.ch.status).toBe("excluded");
    expect(a.ch.reason).toBe("partner_email");
    s.db.query("INSERT INTO promoters (code, email, email_norm, name, status, lang, created_via, signup_ip, signup_device, consent_json, clicks, frozen_reason, note, created_at, updated_at) VALUES ('LTPR1', ?, ?, '', 'active', 'zh', 'admin', '', 'dev-promoter-lt', '{}', 0, '', '', ?, ?)").run("p-lt@example.com", "p-lt@example.com", Date.now(), Date.now());
    const p = await paidChance({ deviceCode: "dev-promoter-lt" });
    expect(p.ch.reason).toBe("partner_device");
    const wEmail = uniqueEmail();
    insertMinimal("wholesalers", { name: "抽奖批发", contact: wEmail, api_key: `lt-${Date.now()}`, created_at: Date.now(), updated_at: Date.now() });
    expect((await paidChance({ email: wEmail })).ch.reason).toBe("partner_email");
    // an excluded chance is never shown or drawable
    const mine = await s.call("lotteryMine", { email: agentEmail, lookupPassword: PW, orderId: a.orderId });
    expect(mine.chances).toEqual([]);
    expect(drawChance(ctx, a.ch.id, { roll: () => 0 }).reason).toStartWith("not_available");
  });

  test("partner sites: not counted (and the wheel is hidden there) until lottery_agent_sites is on", async () => {
    const { ch } = await paidChance();
    s.db.query("UPDATE payments SET site_id = 'agent:7' WHERE id = ?").run(ch.payment_id);
    expect(paymentEligibility(ctx, ch.payment_id).reason).toBe("agent_site");
    const onAgent = await runWithSite({ siteId: "agent:7", host: "shop.example", agentId: 7 }, () => (LotteryActions.lotteryPublicInfo as any).handler(ctx, {}));
    expect(onAgent.enabled).toBe(false);
    setSetting("lottery_agent_sites", "1");
    expect(paymentEligibility(ctx, ch.payment_id).ok).toBe(true);
    const onAgent2 = await runWithSite({ siteId: "agent:7", host: "shop.example", agentId: 7 }, () => (LotteryActions.lotteryPublicInfo as any).handler(ctx, {}));
    expect(onAgent2.enabled).toBe(true);
    setSetting("lottery_agent_sites", "0");
  });

  test("risk score ≥ 50: the chance waits; when the operator releases the order it becomes drawable and an email goes out", async () => {
    const email = uniqueEmail();
    const id = await place({ email });
    s.db.query("UPDATE orders SET risk_score = 60 WHERE id = ?").run(id);
    // an automatic confirmation (a person confirming by hand is not held, and then neither is the chance)
    await s.call("confirmPaid", { orderId: id, source: "patrol", apiKey: OWNER_KEY });
    expect(chanceOf(id).status).toBe("held");
    expect(chanceOf(id).reason).toBe("risk");
    expect(drawChance(ctx, chanceOf(id).id, { roll: () => 0 }).reason).toStartWith("not_available");
    const rel = await s.call("adminReleaseRiskHold", { apiKey: OWNER_KEY, orderId: id, note: "测试放行", secondConfirm: true });
    expect(rel.ok).toBe(true);
    expect(chanceOf(id).status).toBe("available");
    expect((s.db.query("SELECT COUNT(*) AS n FROM email_logs WHERE template_key = 'lottery_chance' AND recipient = ?").get(email) as any).n).toBe(1);
  });
});

describe("the draw", () => {
  test("odds sanity: 200,000 seeded rolls land within a few standard deviations of each cell's odds; boundaries are exact", () => {
    const rows = DEFAULT_PRIZES.map((p) => ({ ...p, odds_bp: p.oddsBp }));
    const roll = seededRoll(42);
    const n = 200_000;
    const hits = new Map<number, number>();
    for (let i = 0; i < n; i++) { const p = pickPrize(rows, roll()); hits.set(p.cell, (hits.get(p.cell) ?? 0) + 1); }
    for (const p of rows) {
      const want = p.odds_bp / 10000, got = (hits.get(p.cell) ?? 0) / n;
      expect(Math.abs(got - want)).toBeLessThan(5 * Math.sqrt((want * (1 - want)) / n) + 2 / n);
    }
    expect(pickPrize(rows, 0).cell).toBe(0);
    expect(pickPrize(rows, 5499).kind).toBe("none");
    expect(pickPrize(rows, 5500).cell).toBe(1);
    expect(pickPrize(rows, 9999).faceFen).toBe(88800);
    // the same seed gives the same sequence (the simulation is repeatable)
    const a = seededRoll(7), b = seededRoll(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });

  test("over HTTP: written before it answers; one chance → one draw even with 10 clicks at once", async () => {
    const { ch, email, orderId } = await paidChance();
    const r = await s.call("lotteryDraw", { email, lookupPassword: PW, orderId, chanceId: ch.id });
    expect(r.ok).toBe(true);
    const d = s.db.query("SELECT * FROM lottery_draws WHERE chance_id = ?").get(ch.id) as any;
    expect(d.cell).toBe(r.cell);
    expect(d.roll).toBeGreaterThanOrEqual(0);
    expect(chanceOf(orderId).status).toBe("drawn");
    expect((await s.call("lotteryDraw", { email, lookupPassword: PW, orderId, chanceId: ch.id })).reason).toBe("already_drawn");
    // wrong password / somebody else's chance
    expect((await s.call("lotteryDraw", { email, lookupPassword: "wrong-pass", orderId, chanceId: ch.id })).reason).toStartWith("not_found");
    // ten clicks at once on a fresh chance (signed link)
    const fresh = await paidChance();
    const token = tokenOf(fresh.ch.id);
    const all = await Promise.all(Array.from({ length: 10 }, () => callAt(nextIp(), "lotteryDraw", { token, chanceId: fresh.ch.id })));
    expect(all.every((x) => x.ok)).toBe(true);
    expect(new Set(all.map((x) => x.cell)).size).toBe(1);
    expect(all.filter((x) => x.reason === "drawn").length).toBe(1);
    expect((s.db.query("SELECT COUNT(*) AS n FROM lottery_draws WHERE chance_id = ?").get(fresh.ch.id) as any).n).toBe(1);
  }, 120_000);

  test("the signed link sees only its own chance and never the order; a forged link sees nothing", async () => {
    const one = await paidChance();
    const mine = await s.call("lotteryMine", { token: tokenOf(one.ch.id) });
    expect(mine.ok).toBe(true);
    expect(mine.viaLink).toBe(true);
    expect(mine.chances.length).toBe(1);
    expect(mine.chances[0].refs).toEqual([]);
    expect(mine.chances[0].amountFen).toBe(0);
    expect(mine.email).toContain("***");
    expect((await s.call("lotteryMine", { token: `${one.ch.id}.${"A".repeat(32)}` })).reason).toStartWith("not_found");
    // email + lookup password: every chance of that email, with the order refs (order page tags)
    const byPw = await s.call("lotteryMine", { email: one.email, lookupPassword: PW, orderId: one.orderId });
    expect(byPw.chances[0].refs).toContain(one.orderId);
  });

  test("a coupon prize: bound to the email, used once, enabled only after delivery (already delivered → at once)", async () => {
    const { ch, email } = await paidChance();
    const r = await spin(ch.id, 5600); // cell 1: 满20减2
    expect(r.outcome).toBe("won");
    const rw = rewardOf(ch.id);
    expect(rw.kind).toBe("coupon");
    expect(rw.status).toBe("available");
    const c = coupon(rw.coupon_id);
    expect(c.code).toMatch(/^LT[0-9A-F]{10}$/);
    expect([c.discount_yuan, c.min_spend_yuan, c.max_uses, c.per_email_max, c.enabled]).toEqual([2, 20, 1, 1, 1]);
    expect(JSON.parse(c.bound_emails_json)).toEqual([email]);
    expect(c.valid_to - Date.now()).toBeGreaterThan(29 * 86400_000);
    expect((s.db.query("SELECT COUNT(*) AS n FROM email_logs WHERE template_key = 'lottery_won' AND recipient = ?").get(email) as any).n).toBe(1);
  });

  test("a prize drawn BEFORE delivery waits (pending, coupon disabled) and takes effect on delivery", async () => {
    const keep = s.db.query("SELECT COUNT(*) AS n FROM voucher_codes WHERE status = 'available'").get() as any;
    const orderId = await place();
    s.db.exec("UPDATE voucher_codes SET status = 'reserved_lt' WHERE status = 'available'");
    await pay(orderId); // paid, out of stock: not delivered
    const ch = chanceOf(orderId);
    expect(ch.status).toBe("available"); // paid → drawable at once
    expect(ch.delivered_at).toBeNull();
    await spin(ch.id, 8300); // cell 3: 满50减5
    const rw = rewardOf(ch.id);
    expect(rw.status).toBe("pending");
    expect(coupon(rw.coupon_id).enabled).toBe(0);
    s.db.exec("UPDATE voucher_codes SET status = 'available' WHERE status = 'reserved_lt'");
    expect(keep.n).toBeGreaterThan(0);
    // delivered: the event every delivery path emits
    const { emitEvent } = await import("../src/core/events");
    s.db.query("UPDATE orders SET status = '已交付' WHERE id = ?").run(orderId);
    await emitEvent(ctx, "delivered", { ref: { kind: "order", id: orderId } });
    expect(chanceOf(orderId).delivered_at).not.toBeNull();
    const after = rewardOf(ch.id);
    expect(after.status).toBe("available");
    expect(coupon(after.coupon_id).enabled).toBe(1);
  }, 60_000);

  test("3 spins a day per email / device / IP; the chance is kept for tomorrow", async () => {
    setSetting("lottery_daily_draws_per_person", "3");
    const email = uniqueEmail();
    const cs = [];
    for (let i = 0; i < 4; i++) cs.push((await paidChance({ email })).ch);
    for (let i = 0; i < 3; i++) expect((await spin(cs[i].id, 0)).ok).toBe(true);
    const fourth = await spin(cs[3].id, 0);
    expect(fourth.reason).toStartWith("daily_limit");
    expect(chanceById(ctx, cs[3].id)!.status).toBe("available");
    // tomorrow (yesterday's draws moved back a day) it works
    s.db.query("UPDATE lottery_draws SET created_at = created_at - 86400000 WHERE email_norm = ?").run(email);
    expect((await spin(cs[3].id, 0)).ok).toBe(true);
    setSetting("lottery_daily_draws_per_person", "100");
  });
});

describe("limits under concurrency", () => {
  test("the daily cash budget: 8 people spin at once, only ¥15 (3 × ¥5) goes out, the rest falls to thanks", async () => {
    await useCampaign(onlyPrize({ kind: "cash", faceFen: 500 }));
    setSetting("lottery_cash_budget_day_yuan", "15");
    const cs = [];
    for (let i = 0; i < 8; i++) cs.push((await paidChance()).ch);
    s.db.exec("DELETE FROM lottery_rewards WHERE kind = 'cash'"); // a clean day for this budget
    const res = await Promise.all(cs.map((c) => callAt(nextIp(), "lotteryDraw", { token: tokenOf(c.id), chanceId: c.id })));
    expect(res.every((r) => r.ok)).toBe(true);
    expect(res.filter((r) => r.outcome === "won").length).toBe(3);
    expect(res.filter((r) => r.outcome === "downgraded").length).toBe(5);
    expect((s.db.query("SELECT COALESCE(SUM(face_fen),0) AS f FROM lottery_rewards WHERE kind = 'cash'").get() as any).f).toBe(1500);
    expect((s.db.query("SELECT downgrade_reason AS r FROM lottery_draws WHERE outcome = 'downgraded' ORDER BY id DESC LIMIT 1").get() as any).r).toBe("budget_day");
    // the wheel greys the cell once the budget is used up
    expect((await s.call("lotteryPublicInfo", {})).prizes.find((p: any) => p.kind === "cash").exhausted).toBe(true);
    setSetting("lottery_cash_budget_day_yuan", "100000");
  }, 180_000);

  test("a daily quota of 2: 6 people at once, exactly 2 win", async () => {
    await useCampaign(onlyPrize({ kind: "cash", faceFen: 500, quotaDay: 2 }));
    const cs = [];
    for (let i = 0; i < 6; i++) cs.push((await paidChance()).ch);
    const res = await Promise.all(cs.map((c) => callAt(nextIp(), "lotteryDraw", { token: tokenOf(c.id), chanceId: c.id })));
    expect(res.filter((r) => r.outcome === "won").length).toBe(2);
    expect((s.db.query("SELECT downgrade_reason AS r FROM lottery_draws WHERE outcome = 'downgraded' ORDER BY id DESC LIMIT 1").get() as any).r).toBe("quota_day");
  }, 180_000);

  test("one person: cash once in 30 days (same email, or same IP), at most ¥100; a grand prize is exempt", async () => {
    await useCampaign(onlyPrize({ kind: "cash", faceFen: 500 }));
    const email = uniqueEmail();
    const a = (await paidChance({ email })).ch, b = (await paidChance({ email })).ch;
    const [ra, rb] = await Promise.all([callAt(nextIp(), "lotteryDraw", { token: tokenOf(a.id), chanceId: a.id }), callAt(nextIp(), "lotteryDraw", { token: tokenOf(b.id), chanceId: b.id })]);
    expect([ra.outcome, rb.outcome].sort()).toEqual(["downgraded", "won"]);
    // a different email from the same IP is the same person
    const ip = nextIp();
    const c = (await paidChance()).ch, d = (await paidChance()).ch;
    expect((await spin(c.id, 0, ip)).outcome).toBe("won");
    const rd = await spin(d.id, 0, ip);
    expect(rd.outcome).toBe("downgraded");
    expect(rd.downgrade).toBe("person_once");
    // a ¥120 (non-grand) prize is over the ¥100 cap even for a first win
    await useCampaign(onlyPrize({ kind: "cash", faceFen: 12000 }));
    expect((await spin((await paidChance()).ch.id, 0)).downgrade).toBe("person_cap");
    // the grand prize ignores the per-person rule
    await useCampaign(onlyPrize({ kind: "cash", faceFen: 500, grand: true }));
    const e = (await paidChance({ email })).ch;
    expect((await spin(e.id, 0)).outcome).toBe("won");
  }, 180_000);
});

describe("approval ≥ ¥50", () => {
  test("¥88 waits for the operator (to-do), cannot be claimed; approved → claimable; ¥18.8 needs nothing", async () => {
    await useCampaign(onlyPrize({ kind: "cash", faceFen: 8800 }));
    const { ch } = await paidChance();
    await spin(ch.id, 0);
    const rw = rewardOf(ch.id);
    expect(rw.needs_approval).toBe(1);
    expect(rw.approval_reason).toContain("≥ ¥50");
    expect(rw.status).toBe("awaiting_approval");
    expect((s.db.query("SELECT COUNT(*) AS n FROM anomalies WHERE kind = 'lottery_approval' AND instance_key = ? AND resolved_at IS NULL").get(`reward:${rw.id}`) as any).n).toBe(1);
    expect((await s.call("lotterySendClaimCode", { token: tokenOf(ch.id), rewardId: rw.id })).reason).toStartWith("not_claimable");
    expect((await s.call("adminLotteryOverview", { apiKey: OWNER_KEY })).waitingApproval).toBeGreaterThanOrEqual(1);
    expect((await s.call("adminLotteryDecide", { apiKey: OWNER_KEY, rewardId: rw.id, decision: "approve" })).ok).toBe(true);
    expect(rewardOf(ch.id).status).toBe("claimable");
    expect((s.db.query("SELECT COUNT(*) AS n FROM anomalies WHERE kind = 'lottery_approval' AND instance_key = ? AND resolved_at IS NULL").get(`reward:${rw.id}`) as any).n).toBe(0);
    await useCampaign(onlyPrize({ kind: "cash", faceFen: 1880 }));
    const small = (await paidChance()).ch;
    await spin(small.id, 0);
    expect(rewardOf(small.id).status).toBe("claimable");
    expect(rewardOf(small.id).needs_approval).toBe(0);
    // risk 30–49 forces approval on any cash
    const risky = (await paidChance()).ch;
    s.db.query("UPDATE lottery_chances SET risk_max = 40 WHERE id = ?").run(risky.id);
    await spin(risky.id, 0);
    expect(rewardOf(risky.id).approval_reason).toContain("风险分 40");
    // voiding needs a reason
    expect((await s.call("adminLotteryDecide", { apiKey: OWNER_KEY, rewardId: rewardOf(risky.id).id, decision: "void" })).reason).toStartWith("reason_required");
    expect((await s.call("adminLotteryDecide", { apiKey: OWNER_KEY, rewardId: rewardOf(risky.id).id, decision: "void", reason: "测试作废" })).ok).toBe(true);
    expect(rewardOf(risky.id).status).toBe("void");
  }, 180_000);
});

describe("refunds", () => {
  const refund = (orderId: string) => s.call("refundOrder", { orderId, apiKey: OWNER_KEY, reason: "测试退款", secondConfirm: true });

  test("not drawn → void; a cart refunded in part keeps the chance while the rest is still over ¥10", async () => {
    const { ch, orderId } = await paidChance();
    expect((await refund(orderId)).ok).toBe(true);
    expect(chanceById(ctx, ch.id)!.status).toBe("void");
    const email = uniqueEmail();
    const cart = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 2 }], paymentOptionId: 3, email, lookupPassword: PW, paymentProof: `LT-C-${Math.random()}` });
    expect(cart.ok).toBe(true);
    await pay(cart.orders[0].id);
    const cc = chanceOf(cart.orders[0].id);
    expect(cc.amount_fen).toBe(35200);
    expect((await refund(cart.orders[1].id)).ok).toBe(true);
    const kept = chanceById(ctx, cc.id)!;
    expect(kept.status).toBe("available");
    expect(kept.refunded_fen).toBe(17600);
    expect((await refund(cart.orders[0].id)).ok).toBe(true);
    expect(chanceById(ctx, cc.id)!.status).toBe("void");
  }, 120_000);

  test("coupon unused → void (disabled); coupon used → taken back from the refund (a debt blocks spinning until settled)", async () => {
    await useCampaign(onlyPrize({ kind: "coupon", faceFen: 500, minSpendFen: 5000 }));
    const a = await paidChance();
    await spin(a.ch.id, 0);
    expect((await refund(a.orderId)).ok).toBe(true);
    expect(rewardOf(a.ch.id).status).toBe("void");
    expect(coupon(rewardOf(a.ch.id).coupon_id).enabled).toBe(0);
    const email = uniqueEmail();
    const b = await paidChance({ email });
    await spin(b.ch.id, 0);
    s.db.query("UPDATE coupons SET used_count = 1 WHERE id = ?").run(rewardOf(b.ch.id).coupon_id);
    expect((await refund(b.orderId)).ok).toBe(true);
    const rw = rewardOf(b.ch.id);
    expect(rw.status).toBe("clawed_back");
    expect(rw.debt_fen).toBe(500);
    expect((s.db.query("SELECT COUNT(*) AS n FROM anomalies WHERE kind = 'lottery_clawback' AND resolved_at IS NULL").get() as any).n).toBeGreaterThanOrEqual(1);
    const next = await paidChance({ email });
    expect((await spin(next.ch.id, 0)).reason).toStartWith("debt");
    expect((await s.call("adminLotterySettleDebt", { apiKey: OWNER_KEY, rewardId: rw.id, note: "退款少退了 5 元" })).ok).toBe(true);
    expect((await spin(next.ch.id, 0)).ok).toBe(true);
  }, 120_000);

  test("cash: claimable → void; claimed (in the ledger) → reversed; already paid → a debt", async () => {
    await useCampaign(onlyPrize({ kind: "cash", faceFen: 500 }));
    const a = await paidChance();
    await spin(a.ch.id, 0);
    expect(rewardOf(a.ch.id).status).toBe("claimable");
    await refund(a.orderId);
    expect(rewardOf(a.ch.id).status).toBe("void");
    const b = await paidChance();
    await spin(b.ch.id, 0);
    const rb = rewardOf(b.ch.id);
    const pid = Number(s.db.query("INSERT INTO payables (payee_kind, payee_id, kind, source_kind, source_id, cny_fen, usdt_micro, state, created_at, state_at) VALUES ('lottery', ?, 'lottery_cash', 'lottery_reward', ?, 500, 0, 'cooling_off', ?, ?)").run(String(rb.player_id), String(rb.id), Date.now(), Date.now()).lastInsertRowid);
    s.db.query("UPDATE lottery_rewards SET status = 'awaiting_payout', payable_id = ? WHERE id = ?").run(pid, rb.id);
    await refund(b.orderId);
    expect(rewardOf(b.ch.id).status).toBe("void");
    expect((s.db.query("SELECT COALESCE(SUM(cny_fen),0) AS f FROM payables WHERE source_kind = 'lottery_reward' AND source_id = ?").get(String(rb.id)) as any).f).toBe(0);
    const c = await paidChance();
    await spin(c.ch.id, 0);
    const rc = rewardOf(c.ch.id);
    const pid2 = Number(s.db.query("INSERT INTO payables (payee_kind, payee_id, kind, source_kind, source_id, cny_fen, usdt_micro, state, settlement_id, created_at, state_at) VALUES ('lottery', ?, 'lottery_cash', 'lottery_reward', ?, 500, 0, 'paid', 'PO-OLD', ?, ?)").run(String(rc.player_id), String(rc.id), Date.now(), Date.now()).lastInsertRowid);
    s.db.query("UPDATE lottery_rewards SET status = 'paid', payable_id = ? WHERE id = ?").run(pid2, rc.id);
    await refund(c.orderId);
    expect(rewardOf(c.ch.id).status).toBe("clawed_back");
    expect(rewardOf(c.ch.id).debt_fen).toBe(500);
    expect((s.db.query("SELECT kind, cny_fen FROM payables WHERE source_id = ? AND kind = 'debt'").get(String(rc.id)) as any).cny_fen).toBe(-500);
  }, 120_000);
});

describe("cash: claim, cooling-off, the weekly payout list", () => {
  test("claim with an email code → 24 h account change → 7 days after delivery settleable → listed → paid (email)", async () => {
    await useCampaign(onlyPrize({ kind: "cash", faceFen: 500 }));
    const { ch, email } = await paidChance();
    await spin(ch.id, 0);
    const rw = rewardOf(ch.id);
    const token = tokenOf(ch.id);
    expect((await s.call("lotterySendClaimCode", { token, rewardId: rw.id })).ok).toBe(true);
    s.db.query("UPDATE lottery_claim_codes SET code_hash = ? WHERE reward_id = ?").run(sha(`${rw.id}|123456`), rw.id);
    expect((await s.call("lotteryClaimCash", { token, rewardId: rw.id, code: "000000", kind: "alipay", account: "winner@alipay.test", label: "张三" })).reason).toStartWith("bad_code");
    // USDT only to an EVM address on BSC (0x + 40 hex); no TRC20
    expect((await s.call("lotteryClaimCash", { token, rewardId: rw.id, code: "123456", kind: "usdt_evm", account: "nope", label: "" })).reason).toStartWith("bad_account");
    expect((await s.call("lotteryClaimCash", { token, rewardId: rw.id, code: "123456", kind: "usdt_evm", account: `0x${"a".repeat(39)}`, label: "" })).reason).toStartWith("bad_account");
    expect((await s.call("lotteryClaimCash", { token, rewardId: rw.id, code: "123456", kind: "usdt_evm", account: "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE", label: "" })).reason).toStartWith("bad_account");
    expect((await s.raw("lotteryClaimCash", { token, rewardId: rw.id, code: "123456", kind: "usdt_tron", account: "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE", label: "" })).ok).toBe(false);
    const claimed = await s.call("lotteryClaimCash", { token, rewardId: rw.id, code: "123456", kind: "alipay", account: "winner@alipay.test", label: "张三" });
    expect(claimed.ok).toBe(true);
    expect(claimed.effectiveAt).toBeGreaterThan(Date.now() + 23 * 3600_000);
    const after = rewardOf(ch.id);
    expect(after.status).toBe("awaiting_payout");
    const p = s.db.query("SELECT * FROM payables WHERE id = ?").get(after.payable_id) as any;
    expect([p.payee_kind, p.kind, p.cny_fen, p.state]).toEqual(["lottery", "lottery_cash", 500, "cooling_off"]);
    expect(Math.round((p.cooling_until - after.effective_at) / 86400_000)).toBe(7);
    const at = Date.now() + 21 * 86400_000;
    expect(buildWeeklyPayout(ctx, { by: "test", at }).lines.find((l) => l.payeeKind === "lottery" && l.payeeId === String(after.player_id))).toBeUndefined();
    s.db.query("UPDATE payables SET cooling_until = ? WHERE id = ?").run(Date.now() - 1, p.id);
    await advanceCooling(ctx);
    // settleable, but the account only takes effect after 24 h → skipped this week
    const built = buildWeeklyPayout(ctx, { by: "test", at });
    expect(built.skipped.find((k) => k.payeeKind === "lottery" && k.payeeId === String(after.player_id))?.reason).toStartWith("no_account");
    const change = s.db.query("SELECT id FROM delayed_changes WHERE owner_kind = 'lottery' AND owner_id = ? AND status = 'pending'").get(String(after.player_id)) as any;
    expect(await releaseEarly(ctx, change.id, "owner")).toBe(true);
    const listed = buildWeeklyPayout(ctx, { by: "test", at });
    const line = listed.lines.find((l) => l.payeeKind === "lottery" && l.payeeId === String(after.player_id))!;
    expect(line.cnyFen).toBe(500);
    expect(line.label).toBe("抽奖现金");
    expect(line.account).toBe("winner@alipay.test");
    expect((await markLinePaid(ctx, line.settlementId, "lottery", line.payeeId, "test")).ok).toBe(true);
    expect(rewardOf(ch.id).status).toBe("paid");
    expect((s.db.query("SELECT COUNT(*) AS n FROM email_logs WHERE template_key = 'lottery_cash_paid' AND recipient = ?").get(email) as any).n).toBe(1);
  }, 120_000);

  test("a USDT claim goes to a BSC 0x address (mixed-case checksum accepted)", async () => {
    const { ch } = await paidChance();
    await spin(ch.id, 0);
    const rw = rewardOf(ch.id);
    const token = tokenOf(ch.id);
    await s.call("lotterySendClaimCode", { token, rewardId: rw.id });
    s.db.query("UPDATE lottery_claim_codes SET code_hash = ? WHERE reward_id = ?").run(sha(`${rw.id}|333333`), rw.id);
    const r = await s.call("lotteryClaimCash", { token, rewardId: rw.id, code: "333333", kind: "usdt_evm", account: "0x52908400098527886E0F7030069857D2E4169EE7", label: "" });
    expect(r.ok).toBe(true);
    expect(rewardOf(ch.id).status).toBe("awaiting_payout");
    const change = s.db.query("SELECT id FROM delayed_changes WHERE owner_kind = 'lottery' AND owner_id = ? AND status = 'pending'").get(String(rw.player_id)) as any;
    expect(await releaseEarly(ctx, change.id, "owner")).toBe(true);
    expect((s.db.query("SELECT kind FROM receiving_accounts WHERE owner_kind = 'lottery' AND owner_id = ? AND status = 'active'").get(String(rw.player_id)) as any).kind).toBe("usdt_evm");
  });

  test("swap ¥5 cash for an ¥8 coupon (no minimum, bound, usable)", async () => {
    const { ch } = await paidChance();
    await spin(ch.id, 0);
    const rw = rewardOf(ch.id);
    const r = await s.call("lotterySwapToCoupon", { token: tokenOf(ch.id), rewardId: rw.id });
    expect(r.ok).toBe(true);
    const after = rewardOf(ch.id);
    expect([after.kind, after.face_fen, after.swapped_from_fen, after.status]).toEqual(["coupon", 800, 500, "available"]);
    const c = coupon(after.coupon_id);
    expect([c.code, c.discount_yuan, c.min_spend_yuan, c.enabled, c.max_uses]).toEqual([r.couponCode, 8, 0, 1, 1]);
    expect((await s.call("lotterySwapToCoupon", { token: tokenOf(ch.id), rewardId: rw.id })).ok).toBe(false);
  });

  test("a payout account used by a partner is refused; one shared by two lottery emails = one person", async () => {
    const { ch } = await paidChance();
    await spin(ch.id, 0);
    const rw = rewardOf(ch.id);
    s.db.query("INSERT INTO receiving_accounts (owner_kind, owner_id, purpose, kind, account_hash, account_enc, label, status, change_id, created_at, activated_at, retired_at) VALUES ('promoter', '1', 'payout', 'alipay', ?, '', '', 'active', '', ?, ?, NULL)")
      .run((await import("../src/core/delayed_change")).accountHash("alipay", "partner@alipay.test"), Date.now(), Date.now());
    const token = tokenOf(ch.id);
    await s.call("lotterySendClaimCode", { token, rewardId: rw.id });
    s.db.query("UPDATE lottery_claim_codes SET code_hash = ? WHERE reward_id = ?").run(sha(`${rw.id}|222222`), rw.id);
    expect((await s.call("lotteryClaimCash", { token, rewardId: rw.id, code: "222222", kind: "alipay", account: "partner@alipay.test", label: "李四" })).reason).toStartWith("account_not_allowed");
    // the account the earlier winner uses (winner@alipay.test, active) → the same person who already had cash this month
    s.db.query("UPDATE lottery_claim_codes SET used_at = NULL WHERE reward_id = ?").run(rw.id);
    expect((await s.call("lotteryClaimCash", { token, rewardId: rw.id, code: "222222", kind: "alipay", account: "winner@alipay.test", label: "张三" })).reason).toStartWith("person_once");
    expect((s.db.query("SELECT COUNT(*) AS n FROM anomalies WHERE kind = 'lottery_account_reuse'").get() as any).n).toBeGreaterThanOrEqual(1);
  });
});

describe("coupons are single-item only", () => {
  test("a lottery coupon works on one product; the cart never takes it", async () => {
    await useCampaign(onlyPrize({ kind: "coupon", faceFen: 500, minSpendFen: 5000 }));
    const email = uniqueEmail();
    const { ch } = await paidChance({ email });
    await spin(ch.id, 0);
    const c = coupon(rewardOf(ch.id).coupon_id);
    const cart = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 1 }], paymentOptionId: 3, email, lookupPassword: PW, couponCode: c.code });
    // main 10-27 lets a cart take one coupon; a lottery coupon is refused there (single item only)
    expect(cart.ok).toBe(false);
    expect(cart.reason).toStartWith("coupon_single_item_only");
    expect(coupon(rewardOf(ch.id).coupon_id).used_count).toBe(0);
    // someone else's email cannot use it; the winner can, once
    expect((await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: PW, couponCode: c.code })).reason).toBe("coupon_email_mismatch");
    const one = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, emailConfirm: email, lookupPassword: PW, couponCode: c.code });
    expect(one.ok).toBe(true);
    expect(one.order.payableYuan).toBe(171);
  }, 120_000);
});

describe("admin", () => {
  test("prizes and odds are locked while running (only more shares); validation; simulation; history; FAQ once", async () => {
    await useCampaign(onlyPrize({ kind: "cash", faceFen: 500, quotaDay: 2 }));
    const ov = await s.call("adminLotteryOverview", { apiKey: OWNER_KEY });
    const active = ov.campaigns.find((c: any) => c.status === "active");
    const prizes = ov.prizes.map(({ id: _id, ...p }: any) => p);
    const withQuota = (q: number) => prizes.map((p: any) => (p.cell === 1 ? { ...p, quotaDay: q } : p));
    const changed = prizes.map((p: any) => (p.cell === 1 ? { ...p, faceFen: p.faceFen + 100 } : p));
    expect((await s.call("adminLotterySavePrizes", { apiKey: OWNER_KEY, campaignId: active.id, prizes: changed })).reason).toStartWith("locked");
    expect((await s.call("adminLotterySavePrizes", { apiKey: OWNER_KEY, campaignId: active.id, prizes: withQuota(5) })).ok).toBe(true); // 2 → 5: more
    expect((await s.call("adminLotterySavePrizes", { apiKey: OWNER_KEY, campaignId: active.id, prizes: withQuota(3) })).reason).toStartWith("locked"); // 5 → 3: fewer
    expect((await s.call("adminLotterySavePrizes", { apiKey: OWNER_KEY, campaignId: active.id, prizes: withQuota(0) })).ok).toBe(true); // 5 → no limit: more
    expect((await s.call("adminLotterySavePrizes", { apiKey: OWNER_KEY, campaignId: active.id, prizes: withQuota(9) })).reason).toStartWith("locked"); // no limit → 9: fewer
    // dates: only a later end while running
    expect((await s.call("adminLotterySaveCampaign", { apiKey: OWNER_KEY, id: active.id, name: "x", startsAt: active.startsAt, endsAt: Date.now() + 86400_000, titleZh: "t" })).reason).toStartWith("locked");
    // validation (pure)
    expect(validatePrizes(DEFAULT_PRIZES)).toBe("");
    expect(validatePrizes(DEFAULT_PRIZES.map((p) => (p.cell === 0 ? { ...p, oddsBp: 5000 } : p)))).toStartWith("odds_sum");
    expect(validatePrizes(DEFAULT_PRIZES.map((p) => (p.cell === 7 ? { ...p, faceFen: MAX_PRIZE_FEN + 1 } : p)))).toStartWith("prize_too_big");
    expect(validatePrizes(DEFAULT_PRIZES.map((p) => (p.cell === 0 ? { ...p, kind: "cash" as const, faceFen: 100 } : p)))).toStartWith("none_required");
    // simulation: ≈ ¥0.86 a spin (cash ¥0.38 + coupons ¥0.48 at 30% use), under 10% of ¥10
    const sim = simulate(DEFAULT_PRIZES, { paymentsPerDay: 50, cashBudgetDayFen: 15000, cashBudgetMonthFen: 150000, couponBudgetMonthFen: 300000, minPaidFen: 1000 });
    expect(sim.avgCashFen).toBeCloseTo(38.2, 1);
    expect(sim.avgCouponFen).toBeCloseTo(48, 1);
    expect(sim.tooRich).toBe(false);
    expect(sim.perCell.reduce((t, c) => t + c.hits, 0)).toBe(10000);
    const viaAdmin = await s.call("adminLotterySimulate", { apiKey: OWNER_KEY, campaignId: 1, paymentsPerDay: 50 });
    expect(viaAdmin.ok).toBe(true);
    expect(viaAdmin.avgValueFen).toBeCloseTo(86.2, 1);
    expect(simulate(DEFAULT_PRIZES.map((p) => (p.cell === 0 ? { ...p, oddsBp: 5000 } : p.cell === 2 ? { ...p, oddsBp: 740 } : p)), { paymentsPerDay: 50, cashBudgetDayFen: 15000, cashBudgetMonthFen: 150000, couponBudgetMonthFen: 300000, minPaidFen: 1000 }).tooRich).toBe(true);
    // history: masked emails, CSV
    const h = await s.call("adminLotteryDraws", { apiKey: OWNER_KEY, csv: true, limit: 20 });
    expect(h.rows.length).toBeGreaterThan(0);
    expect(h.rows.every((r: any) => r.email.includes("***"))).toBe(true);
    expect(h.csv.split("\n")[0]).toStartWith("时间,邮箱");
    expect((await s.call("adminLotteryRewards", { apiKey: OWNER_KEY, status: "approval" })).ok).toBe(true);
    // the AI FAQ only when the admin adds it, once
    expect((await s.call("adminLotteryOverview", { apiKey: OWNER_KEY })).faqMissing).toBe(1);
    expect((await s.call("adminLotteryAddFaq", { apiKey: OWNER_KEY })).added).toBe(1);
    expect((await s.call("adminLotteryAddFaq", { apiKey: OWNER_KEY })).added).toBe(0);
    // settings come from the registry (validated)
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "lottery_count_kinds", value: "goods,shoes" })).ok).toBe(false);
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "lottery_color_gold", value: "gold" })).ok).toBe(false);
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "lottery_color_gold", value: "#D4AF37" })).ok).toBe(true);
  }, 120_000);

  test("the win-rate guard pauses cash when today's cash wins run over N× the set odds", async () => {
    await useCampaign(DEFAULT_PRIZES);
    setSetting("lottery_rate_guard_multiple", "2");
    const camp = (s.db.query("SELECT id FROM lottery_campaigns WHERE status = 'active'").get() as any).id;
    const cash5 = (s.db.query("SELECT id, cell FROM lottery_prizes WHERE campaign_id = ? AND face_fen = 500 AND kind = 'cash'").get(camp) as any);
    for (let i = 0; i < 29; i++) s.db.query("INSERT INTO lottery_draws (chance_id, campaign_id, odds_version, roll, rolled_prize_id, prize_id, cell, outcome, downgrade_reason, email_norm, device, ip, created_at) VALUES (?, ?, '', 8100, ?, ?, ?, 'won', '', 'guard@example.com', '', '', ?)").run(`LC-GUARD-${i}`, camp, cash5.id, cash5.id, cash5.cell, Date.now());
    const { ch } = await paidChance();
    await spin(ch.id, 8100);
    expect((s.db.query("SELECT value FROM settings WHERE key = 'lottery_cash_paused'").get() as any).value).toBe("1");
    const next = (await paidChance()).ch;
    expect((await spin(next.id, 8100)).downgrade).toBe("cash_paused");
    setSetting("lottery_cash_paused", "0");
    setSetting("lottery_rate_guard_multiple", "20");
    s.db.exec("DELETE FROM lottery_draws WHERE chance_id LIKE 'LC-GUARD-%'");
  }, 60_000);

  test("jobs tick: expired chances and unclaimed cash; one reminder 3 days before the deadline", async () => {
    await useCampaign(onlyPrize({ kind: "cash", faceFen: 500, grand: true }));
    const old = (await paidChance()).ch;
    s.db.query("UPDATE lottery_chances SET expires_at = ? WHERE id = ?").run(Date.now() - 1, old.id);
    const { ch, email } = await paidChance();
    await spin(ch.id, 0);
    s.db.query("UPDATE lottery_rewards SET claim_deadline = ? WHERE chance_id = ?").run(Date.now() + 2 * 86400_000, ch.id);
    const t1 = await lotteryTick(ctx);
    expect(t1.expiredChances).toBeGreaterThanOrEqual(1);
    expect(t1.reminded).toBeGreaterThanOrEqual(1);
    expect(chanceById(ctx, old.id)!.status).toBe("expired");
    expect((await lotteryTick(ctx)).reminded).toBe(0);
    expect((s.db.query("SELECT COUNT(*) AS n FROM email_logs WHERE template_key = 'lottery_cash_claim_reminder' AND recipient = ?").get(email) as any).n).toBe(1);
    s.db.query("UPDATE lottery_rewards SET claim_deadline = ? WHERE chance_id = ?").run(Date.now() - 1, ch.id);
    expect((await lotteryTick(ctx)).expiredRewards).toBeGreaterThanOrEqual(1);
    expect(rewardOf(ch.id).status).toBe("expired");
  }, 60_000);

  test("switching off hides everything again (existing prizes keep their state)", async () => {
    setSetting("lottery_enabled", "0");
    const info = await s.call("lotteryPublicInfo", {});
    expect(info.enabled).toBe(false);
    const { orderId } = await paidChance();
    expect(chanceOf(orderId)).toBeNull();
    expect((await s.call("lotteryMine", { token: "LC-X.x" })).reason).toStartWith("not_enabled");
  });
});
