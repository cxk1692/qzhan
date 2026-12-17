// 抽奖转盘 · L7 (2026-10-28).
// Change log in plain Chinese: docs/refactor/phase5-lottery.md.
//
// Everything is behind `lottery_enabled` (default 0): while it is off no chance is
// created, the storefront shows nothing and every customer action answers
// not_enabled. Prizes won before the switch went off keep their course (refunds,
// payouts, expiry) so nobody loses what they won.
//
// How it goes (the foundation does the bookkeeping):
//   1. "paid" event → one chance per PAYMENT (payments.id unique): the counted
//      sub-orders (goods / codes + GPT by default; never card opening / top-up)
//      must add up to MORE than lottery_min_paid_yuan; main site only (agent
//      sites later: lottery_agent_sites); agents, promoters and wholesalers
//      themselves never get one (email / device / IP). Highest risk score of the
//      payment ≥ risk_score_threshold, or a blocking hold → the chance waits
//      ("held") and is activated (with an email) when the hold is released.
//   2. the customer spins (payment success page, 我的订单 with email + lookup
//      password, or the signed link in the email): the server rolls crypto
//      random 0–9999 against the campaign's odds (万分比), checks quotas, budgets
//      and the per-person cash limits INSIDE one immediate transaction, writes
//      the draw, then answers with the cell. One chance → one draw (unique).
//   3. the prize waits (pending) until every counted sub-order is delivered
//      approval when ≥ lottery_approval_min_yuan (or flagged / risk 30–49), then
//      the customer claims it (payout account + email code) or swaps it for a
//      ≈1.5× coupon; claimed cash is a payable (payee lottery) that cools off
//      7 days after delivery and is paid through the ONE weekly payout list.
//   4. "refunded" event → the chance or prize is voided; a used coupon or paid
// cash becomes a debt to take out of the refund; an
//      open debt blocks further draws.
// 熔断 (phase5-breaker.md, wired in phase5-merge.md): the feature breaker "lottery_cash" (抽奖现金) stops
// lotteryDraw and lotteryClaimCash with a neutral answer; the chance / prize is kept and works again once
// the breaker is lifted. offerChance still records chances (a paid customer's chance is never lost to a
// breaker; drawing it is what is stopped). The weekly payout list is under the "payout" feature.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { audit, checkScope, registerMailAddon, registerSummaryRows, sendTemplateMail, verifySecretHash } from "../actions";
import { noteWrongSecret } from "../auth";
import { emit as emitAlert } from "../core/alerts";
import { auditRow, now, randomId, settingRaw, sq, tx, upsertTodo } from "../core/db";
import { accountHash, accountUsedByOthers, activeAccount, requestReceivingAccount, type ReceivingKind } from "../core/delayed_change";
import { on as onEvent, type SubOrderRef } from "../core/events";
import { accountIdFor, identitiesOf, normEmail } from "../core/identity";
import { clawback, coolingDaysFor, hasOpenDebt, payableAdd, payableReverseOne, registerCoolingDays } from "../core/ledgers";
import { paymentById, paymentItems, paymentOf, type PaymentItem } from "../core/payments";
import { registerPayoutKind, withdrawFromPayout } from "../core/payouts";
import { riskConfirmRange, riskThreshold } from "../core/risk";
import { settingValue } from "../core/settings_registry";
import { featureStopped } from "../core/breaker"; // L3 熔断 (phase5-merge.md)
const BREAKER_STOPPED = "circuit_open: 抽奖暂停中，你的抽奖机会和奖品都保留，恢复后可以继续";
import { siteBase } from "../core/brand";
import { currentSite } from "../core/site";
import { defineAction, z, type Ctx } from "../space-sdk";

// ---------------------------------------------------------------------------
// Constants, settings, time windows
// ---------------------------------------------------------------------------
/** 合规硬限制：最高奖不超过 ¥50,000（写死在代码里，后台改不了）. */
export const MAX_PRIZE_FEN = 5_000_000;
export const CELLS = 8;
const NOT_ENABLED = "not_enabled: 抽奖活动还没开放";
const NOT_FOUND = "not_found: 没找到这次抽奖，请检查邮箱和查单密码";
const CLAIM_CODE_MINUTES = 10;
const DAY = 86400_000;
const BJ = 8 * 3600_000;

export function lotteryEnabled(ctx: Ctx): boolean {
  return settingRaw(ctx, "lottery_enabled", "0").trim() === "1";
}
/** Shown on this site: switch on, and on an agent's domain only when agent sites are switched on. */
export function lotteryVisible(ctx: Ctx): boolean {
  if (!lotteryEnabled(ctx)) return false;
  return currentSite().agentId === null || settingValue(ctx, "lottery_agent_sites") === "1";
}
function num(ctx: Ctx, key: string): number {
  const n = Number(settingValue(ctx, key));
  return Number.isFinite(n) ? n : 0;
}
const fenSetting = (ctx: Ctx, key: string) => Math.round(num(ctx, key) * 100);

export function bjDayStart(t = now()): number {
  return Math.floor((t + BJ) / DAY) * DAY - BJ;
}
export function bjWeekStart(t = now()): number {
  const d = bjDayStart(t);
  return d - ((new Date(d + BJ).getUTCDay() + 6) % 7) * DAY;
}
export function bjMonthStart(t = now()): number {
  const b = new Date(t + BJ);
  return Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), 1) - BJ;
}
const bjDate = (t: number) => new Date(t + BJ).toISOString().slice(0, 10);

export type Category = "goods" | "gpt" | "open_card" | "recharge";
export const CATEGORY_LABEL: Record<Category, string> = { goods: "商品 / 卡密", gpt: "GPT 代充", open_card: "开卡", recharge: "卡充值" };
export function countKinds(ctx: Ctx): Set<Category> {
  return new Set(settingValue(ctx, "lottery_count_kinds").split(",").map((s) => s.trim()).filter((s): s is Category => s in CATEGORY_LABEL));
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const maskEmail = (e: string) => {
  const [u = "", d = ""] = e.split("@");
  return `${u.slice(0, 2)}***@${d}`;
};
const maskAccount = (s: string) => (s.length > 8 ? `${s.slice(0, 3)}****${s.slice(-4)}` : s.replace(/.(?=.{2})/g, "•"));
const yuan = (fen: number) => (Math.round(fen) / 100).toFixed(fen % 100 === 0 ? 0 : fen % 10 === 0 ? 1 : 2);

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------
export type PrizeKind = "none" | "coupon" | "cash";
export type PrizeRow = { id: number; campaign_id: number; cell: number; name_zh: string; name_en: string; kind: PrizeKind; face_fen: number; min_spend_fen: number; coupon_days: number; odds_bp: number; quota_day: number; quota_week: number; quota_month: number; needs_approval: number; grand: number };
export type CampaignRow = { id: number; name: string; status: "draft" | "active" | "ended"; starts_at: number | null; ends_at: number | null; title_zh: string; title_en: string; note_zh: string; note_en: string; odds_version: string; rules_snapshot_json: string; activated_at: number | null; ended_at: number | null; created_at: number; updated_at: number };
export type ChanceStatus = "available" | "held" | "drawn" | "expired" | "void" | "excluded";
export type ChanceRow = { id: string; payment_id: string; player_id: number; email_norm: string; device: string; ip: string; site_id: string; lang: string; amount_fen: number; refunded_fen: number; risk_max: number; status: ChanceStatus; reason: string; expires_at: number; delivered_at: number | null; drawn_at: number | null; created_at: number; updated_at: number };
export type RewardStatus = "pending" | "available" | "awaiting_approval" | "claimable" | "awaiting_payout" | "paid" | "void" | "clawed_back" | "expired";
export type RewardRow = { id: number; draw_id: number; chance_id: string; payment_id: string; campaign_id: number; prize_id: number; player_id: number; email_norm: string; kind: "coupon" | "cash"; name_zh: string; name_en: string; face_fen: number; min_spend_fen: number; coupon_days: number; coupon_id: number | null; swapped_from_fen: number | null; status: RewardStatus; needs_approval: number; approval_reason: string; approved_by: string; approved_at: number | null; payable_id: number | null; claim_deadline: number | null; reminded_at: number | null; effective_at: number | null; debt_fen: number; note: string; created_at: number; updated_at: number };
type DrawRow = { id: number; chance_id: string; campaign_id: number; odds_version: string; roll: number; rolled_prize_id: number | null; prize_id: number | null; cell: number; outcome: string; downgrade_reason: string; email_norm: string; device: string; ip: string; created_at: number };

export const REWARD_STATUS_TEXT: Record<RewardStatus, string> = {
  pending: "待生效（订单交付后生效）", available: "可用", awaiting_approval: "待确认", claimable: "可领取", awaiting_payout: "待打款",
  paid: "已打款", void: "已作废", clawed_back: "已扣回", expired: "已过期",
};
const REWARD_STATUS_EN: Record<RewardStatus, string> = {
  pending: "Pending (active after delivery)", available: "Ready to use", awaiting_approval: "Being reviewed", claimable: "Ready to claim", awaiting_payout: "Payout scheduled",
  paid: "Paid", void: "Cancelled", clawed_back: "Taken back", expired: "Expired",
};

function campaignById(ctx: Ctx, id: number): CampaignRow | null {
  return sq(ctx).query("SELECT * FROM lottery_campaigns WHERE id = ?").get(id) as CampaignRow | null;
}
/** The campaign that runs now (active, inside its dates). */
export function activeCampaign(ctx: Ctx, t = now()): CampaignRow | null {
  return sq(ctx).query("SELECT * FROM lottery_campaigns WHERE status = 'active' AND (starts_at IS NULL OR starts_at <= ?) AND (ends_at IS NULL OR ends_at > ?) ORDER BY id DESC LIMIT 1").get(t, t) as CampaignRow | null;
}
export function prizesOf(ctx: Ctx, campaignId: number): PrizeRow[] {
  return sq(ctx).query("SELECT * FROM lottery_prizes WHERE campaign_id = ? ORDER BY cell").all(campaignId) as PrizeRow[];
}
export function chanceById(ctx: Ctx, id: string): ChanceRow | null {
  return sq(ctx).query("SELECT * FROM lottery_chances WHERE id = ?").get(id) as ChanceRow | null;
}
function chanceOfPayment(ctx: Ctx, paymentId: string): ChanceRow | null {
  return sq(ctx).query("SELECT * FROM lottery_chances WHERE payment_id = ?").get(paymentId) as ChanceRow | null;
}
export function chanceOfRef(ctx: Ctx, ref: { kind: string; id: string }): ChanceRow | null {
  return sq(ctx).query("SELECT c.* FROM lottery_chances c JOIN payment_items i ON i.payment_id = c.payment_id WHERE i.ref_kind = ? AND i.ref_id = ?").get(ref.kind, ref.id) as ChanceRow | null;
}
export function rewardById(ctx: Ctx, id: number): RewardRow | null {
  return sq(ctx).query("SELECT * FROM lottery_rewards WHERE id = ?").get(id) as RewardRow | null;
}
function rewardOfChance(ctx: Ctx, chanceId: string): RewardRow | null {
  return sq(ctx).query("SELECT * FROM lottery_rewards WHERE chance_id = ?").get(chanceId) as RewardRow | null;
}
function drawOfChance(ctx: Ctx, chanceId: string): DrawRow | null {
  return sq(ctx).query("SELECT * FROM lottery_draws WHERE chance_id = ?").get(chanceId) as DrawRow | null;
}
function playerFor(ctx: Ctx, email: string, lang: string): number {
  const em = normEmail(email);
  sq(ctx).query("INSERT OR IGNORE INTO lottery_players (email_norm, lang, created_at) VALUES (?, ?, ?)").run(em, lang === "en" ? "en" : "zh", now());
  return (sq(ctx).query("SELECT id FROM lottery_players WHERE email_norm = ?").get(em) as { id: number }).id;
}
function playerById(ctx: Ctx, id: number | string): { id: number; email_norm: string; lang: string } | null {
  return sq(ctx).query("SELECT id, email_norm, lang FROM lottery_players WHERE id = ?").get(Number(id)) as { id: number; email_norm: string; lang: string } | null;
}
function resolveTodo(ctx: Ctx, kind: string, instanceKey: string): void {
  try { sq(ctx).query("UPDATE anomalies SET resolved_at = ?, updated_at = ? WHERE kind = ? AND instance_key = ? AND resolved_at IS NULL").run(now(), now(), kind, instanceKey); } catch { /* no anomalies table on a bare DB */ }
}

// ---------------------------------------------------------------------------
// The signed link (每笔付款一个，30 天，只能抽奖和看本次奖品)
// ---------------------------------------------------------------------------
function linkSecret(): string {
  return process.env.SA_ENCRYPTION_KEY || process.env.SA_PEPPER_SECRET || "aiqq-lottery-links";
}
function linkSig(ch: { id: string; created_at: number }): string {
  return createHmac("sha256", linkSecret()).update(`lottery|${ch.id}|${ch.created_at}`).digest("base64url").slice(0, 32);
}
export function chanceToken(ch: { id: string; created_at: number }): string {
  return `${ch.id}.${linkSig(ch)}`;
}
export function chanceByToken(ctx: Ctx, token: string): ChanceRow | null {
  const [id = "", sig = ""] = token.trim().split(".");
  if (!id || sig.length !== 32) return null;
  const ch = chanceById(ctx, id);
  if (!ch) return null;
  const want = Buffer.from(linkSig(ch)), got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got) ? ch : null;
}
export const lotteryLink = (ch: { id: string; created_at: number }) => `${siteBase()}/#/lottery/${encodeURIComponent(chanceToken(ch))}`;

// ---------------------------------------------------------------------------
// Prizes: pick, validate, simulate
// ---------------------------------------------------------------------------
/** The prize a roll 0–9999 lands on (cumulative odds by cell; anything left over is "thanks"). */
export function pickPrize<T extends { cell: number; odds_bp: number; kind: string }>(prizes: T[], roll: number): T {
  const sorted = [...prizes].sort((a, b) => a.cell - b.cell);
  let cum = 0;
  for (const p of sorted) {
    cum += Math.max(0, p.odds_bp);
    if (roll < cum) return p;
  }
  return sorted.find((p) => p.kind === "none") ?? sorted[0]!;
}
/** A deterministic roll source for tests and the simulation (mulberry32 → 0–9999). */
export function seededRoll(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * 10000);
  };
}
const cryptoRoll = () => randomInt(0, 10000);

export type PrizeInput = { cell: number; nameZh: string; nameEn: string; kind: PrizeKind; faceFen: number; minSpendFen: number; couponDays: number; oddsBp: number; quotaDay: number; quotaWeek: number; quotaMonth: number; needsApproval: boolean; grand: boolean };
const toInput = (p: PrizeRow): PrizeInput => ({ cell: p.cell, nameZh: p.name_zh, nameEn: p.name_en, kind: p.kind, faceFen: p.face_fen, minSpendFen: p.min_spend_fen, couponDays: p.coupon_days, oddsBp: p.odds_bp, quotaDay: p.quota_day, quotaWeek: p.quota_week, quotaMonth: p.quota_month, needsApproval: p.needs_approval === 1, grand: p.grand === 1 });

/** "" when the 8 cells can be saved; else why not (概率合计 100%、最高奖 ≤ ¥50,000 …). */
export function validatePrizes(ps: PrizeInput[]): string {
  if (ps.length !== CELLS) return `cells: 转盘固定 ${CELLS} 格`;
  const cells = new Set(ps.map((p) => p.cell));
  if (cells.size !== CELLS || ps.some((p) => !Number.isInteger(p.cell) || p.cell < 0 || p.cell >= CELLS)) return "cells: 格子编号要是 0 到 7，各一个";
  const sum = ps.reduce((t, p) => t + p.oddsBp, 0);
  if (ps.some((p) => !Number.isInteger(p.oddsBp) || p.oddsBp < 0)) return "odds_invalid: 概率要填 0 以上（精确到 0.01%）";
  if (sum !== 10000) return `odds_sum: 概率合计要正好 100%（现在是 ${(sum / 100).toFixed(2)}%）`;
  if (!ps.some((p) => p.kind === "none")) return "none_required: 至少要有一格「谢谢参与」（份数或预算用完时落到这一格）";
  for (const p of ps) {
    const label = `第 ${p.cell + 1} 格`;
    if (!p.nameZh.trim()) return `name_required: ${label}要写中文名称`;
    if (![p.quotaDay, p.quotaWeek, p.quotaMonth].every((q) => Number.isInteger(q) && q >= 0)) return `quota_invalid: ${label}份数要填 0 以上的整数（0 = 不限）`;
    if (p.faceFen > MAX_PRIZE_FEN) return `prize_too_big: ${label}超过最高奖上限 ¥50,000`;
    if (p.kind === "none") {
      if (p.faceFen !== 0) return `none_value: ${label}「谢谢参与」不能有面额`;
    } else if (p.kind === "cash") {
      if (!Number.isInteger(p.faceFen) || p.faceFen <= 0) return `face_invalid: ${label}现金面额要大于 0`;
    } else if (p.kind === "coupon") {
      if (!Number.isInteger(p.faceFen) || p.faceFen <= 0 || p.faceFen % 100 !== 0) return `face_invalid: ${label}券面额要是整数元`;
      if (p.minSpendFen % 100 !== 0 || p.minSpendFen < 0) return `min_spend_invalid: ${label}券门槛要是整数元`;
      if (p.minSpendFen > 0 && p.minSpendFen <= p.faceFen) return `min_spend_invalid: ${label}券门槛要大于面额（或填 0 = 无门槛）`;
      if (!Number.isInteger(p.couponDays) || p.couponDays < 1 || p.couponDays > 365) return `coupon_days_invalid: ${label}券有效天数要 1–365`;
    } else return `kind_invalid: ${label}类型只能是 谢谢参与 / 购物券 / 现金`;
  }
  return "";
}
export function oddsVersion(ps: PrizeInput[]): string {
  const norm = [...ps].sort((a, b) => a.cell - b.cell).map((p) => [p.cell, p.kind, p.faceFen, p.minSpendFen, p.oddsBp, p.needsApproval ? 1 : 0, p.grand ? 1 : 0]);
  return sha(JSON.stringify(norm)).slice(0, 12);
}
/** Coupons are valued at 30% (about 3 in 10 are used); cash in full. */
const COUPON_USE = 0.3;
export function expectedValueFen(ps: PrizeInput[]): { cashFen: number; couponFen: number; totalFen: number } {
  const cash = ps.filter((p) => p.kind === "cash").reduce((t, p) => t + (p.faceFen * p.oddsBp) / 10000, 0);
  const coupon = ps.filter((p) => p.kind === "coupon").reduce((t, p) => t + (p.faceFen * p.oddsBp * COUPON_USE) / 10000, 0);
  return { cashFen: Math.round(cash * 100) / 100, couponFen: Math.round(coupon * 100) / 100, totalFen: Math.round((cash + coupon) * 100) / 100 };
}
/**
 * 「模拟 1 万次」: 10,000 rolls for the distribution, and 30 days × paymentsPerDay
 * draws with the daily / weekly / monthly quotas and the cash budgets for a month's cost.
 */
export function simulate(ps: PrizeInput[], o: { paymentsPerDay: number; cashBudgetDayFen: number; cashBudgetMonthFen: number; couponBudgetMonthFen: number; minPaidFen: number; seed?: number }) {
  const roll = seededRoll(o.seed ?? 20261028);
  const rows = ps.map((p) => ({ ...p, odds_bp: p.oddsBp, kind: p.kind }));
  const counts = new Map<number, number>();
  for (let i = 0; i < 10000; i++) {
    const p = pickPrize(rows, roll());
    counts.set(p.cell, (counts.get(p.cell) ?? 0) + 1);
  }
  // a month: quotas (day / week / month) and budgets; a prize over its limit falls to "thanks"
  let cash = 0, couponFace = 0;
  const month = new Map<number, number>();
  for (let d = 0; d < 30; d++) {
    const day = new Map<number, number>();
    if (d % 7 === 0) for (const p of rows) month.set(-1 - p.cell, 0); // week counters
    let cashDay = 0;
    for (let i = 0; i < o.paymentsPerDay; i++) {
      const p = pickPrize(rows, roll());
      if (p.kind === "none") continue;
      const dn = day.get(p.cell) ?? 0, wn = month.get(-1 - p.cell) ?? 0, mn = month.get(p.cell) ?? 0;
      if ((p.quotaDay && dn >= p.quotaDay) || (p.quotaWeek && wn >= p.quotaWeek) || (p.quotaMonth && mn >= p.quotaMonth)) continue;
      if (p.kind === "cash" && (cashDay + p.faceFen > o.cashBudgetDayFen || cash + p.faceFen > o.cashBudgetMonthFen)) continue;
      if (p.kind === "coupon" && couponFace + p.faceFen > o.couponBudgetMonthFen) continue;
      day.set(p.cell, dn + 1); month.set(-1 - p.cell, wn + 1); month.set(p.cell, mn + 1);
      if (p.kind === "cash") { cash += p.faceFen; cashDay += p.faceFen; } else couponFace += p.faceFen;
    }
  }
  const ev = expectedValueFen(ps);
  return {
    perCell: ps.map((p) => ({ cell: p.cell, name: p.nameZh, oddsPct: p.oddsBp / 100, hits: counts.get(p.cell) ?? 0 })),
    avgValueFen: ev.totalFen, avgCashFen: ev.cashFen, avgCouponFen: ev.couponFen,
    monthCashFen: cash, monthCouponFaceFen: couponFace, monthCostFen: Math.round(cash + couponFace * COUPON_USE),
    // 每次平均价值超过付款门槛的 10% 标红
    tooRich: ev.totalFen > o.minPaidFen * 0.1,
  };
}

// ---------------------------------------------------------------------------
// Eligibility (a payment)
// ---------------------------------------------------------------------------
type ItemFacts = { kind: string; id: string; category: Category; amountFen: number; email: string; ip: string; device: string; risk: number; lang: string; siteId: string };
function itemFacts(ctx: Ctx, it: PaymentItem): ItemFacts | null {
  const db = sq(ctx);
  if (it.ref_kind === "order") {
    const o = db.query("SELECT o.email, o.ip, o.device_code, o.risk_score, o.lang, o.site_id, s.commission_stream FROM orders o LEFT JOIN specs s ON s.id = o.spec_id WHERE o.id = ?").get(it.ref_id) as { email: string; ip: string | null; device_code: string | null; risk_score: number | null; lang: string | null; site_id: string | null; commission_stream: string | null } | null;
    if (!o) return null;
    return { kind: "order", id: it.ref_id, category: o.commission_stream === "gpt_topup" ? "gpt" : "goods", amountFen: it.amount_fen, email: o.email, ip: o.ip ?? "", device: o.device_code ?? "", risk: Number(o.risk_score ?? 0), lang: o.lang === "en" ? "en" : "zh", siteId: o.site_id || "main" };
  }
  const table = ({ gpt: "gpt_subscriptions", card_application: "card_applications", card_recharge: "card_recharges" } as Record<string, string>)[it.ref_kind];
  if (!table) return null;
  const r = db.query(`SELECT email, site_id FROM ${table} WHERE id = ?`).get(it.ref_id) as { email: string; site_id: string | null } | null;
  if (!r) return null;
  const category: Category = it.ref_kind === "gpt" ? "gpt" : it.ref_kind === "card_application" ? "open_card" : "recharge";
  return { kind: it.ref_kind, id: it.ref_id, category, amountFen: it.amount_fen, email: r.email, ip: "", device: "", risk: 0, lang: "zh", siteId: r.site_id || "main" };
}
function countedItems(ctx: Ctx, paymentId: string): ItemFacts[] {
  const kinds = countKinds(ctx);
  return paymentItems(ctx, paymentId).map((i) => itemFacts(ctx, i)).filter((f): f is ItemFacts => !!f && kinds.has(f.category));
}
const hadEvent = (ctx: Ctx, event: string, f: { kind: string; id: string }) => !!sq(ctx).query("SELECT 1 FROM domain_events WHERE event = ? AND ref_kind = ? AND ref_id = ? LIMIT 1").get(event, f.kind, f.id);
/** Holds that keep a chance waiting (the 30–49 confirm link and the breaker do not). */
const BLOCKING_HOLDS = ["risk", "manual", "payment_check", "floor", "coupon"];
function blockingHold(ctx: Ctx, items: { kind: string; id: string }[]): boolean {
  for (const f of items) {
    if (sq(ctx).query(`SELECT 1 FROM order_holds WHERE ref_kind = ? AND ref_id = ? AND released_at IS NULL AND source IN (${BLOCKING_HOLDS.map(() => "?").join(",")}) LIMIT 1`).get(f.kind, f.id, ...BLOCKING_HOLDS)) return true;
  }
  return false;
}

/** "" when the buyer is nobody's partner; else which clue matched (agents, promoters, wholesalers themselves cannot draw). */
export function partnerReason(ctx: Ctx, c: { email: string; ip: string; device: string }): string {
  const db = sq(ctx);
  const em = normEmail(c.email);
  if (em) {
    const acc = accountIdFor(ctx, em, false);
    if (acc !== null && identitiesOf(ctx, acc).some((i) => i.kind === "agent" || i.kind === "promoter" || i.kind === "wholesaler")) return "partner_email";
    try {
      if (db.query("SELECT 1 FROM agents WHERE lower(trim(email)) = ? AND status != 'rejected' LIMIT 1").get(em)) return "partner_email";
      if (db.query("SELECT 1 FROM wholesalers WHERE lower(trim(contact)) = ? LIMIT 1").get(em)) return "partner_email";
      if (db.query("SELECT 1 FROM promoters WHERE email_norm = ? LIMIT 1").get(em)) return "partner_email";
    } catch { /* table missing on a bare DB */ }
  }
  try {
    if (c.device && db.query("SELECT 1 FROM promoters WHERE signup_device = ? LIMIT 1").get(c.device)) return "partner_device";
    if (c.ip && db.query("SELECT 1 FROM promoters WHERE signup_ip = ? LIMIT 1").get(c.ip)) return "partner_ip";
    if (c.ip && db.query("SELECT 1 FROM sessions WHERE identity_kind IN ('agent','promoter','wholesaler') AND ip_summary = ? AND created_at > ? LIMIT 1").get(c.ip, now() - 90 * DAY)) return "partner_ip";
  } catch { /* table missing on a bare DB */ }
  return "";
}

export type Eligibility = { ok: boolean; reason: string; held: boolean; amountFen: number; email: string; ip: string; device: string; riskMax: number; lang: string; siteId: string };
/** May this (paid) payment draw? Amount, kinds, site, partners, risk. */
export function paymentEligibility(ctx: Ctx, paymentId: string): Eligibility {
  const empty: Eligibility = { ok: false, reason: "", held: false, amountFen: 0, email: "", ip: "", device: "", riskMax: 0, lang: "zh", siteId: "main" };
  const pay = paymentById(ctx, paymentId);
  if (!pay) return { ...empty, reason: "no_payment" };
  if (pay.status !== "paid") return { ...empty, reason: "not_paid" };
  const items = countedItems(ctx, paymentId);
  if (items.length === 0) return { ...empty, reason: "kind_not_counted" };
  const amountFen = items.reduce((t, i) => t + Math.max(0, i.amountFen), 0);
  const first = items[0]!;
  const facts = { ...empty, amountFen, email: normEmail(first.email), ip: items.find((i) => i.ip)?.ip ?? "", device: items.find((i) => i.device)?.device ?? "", riskMax: Math.max(...items.map((i) => i.risk)), lang: first.lang, siteId: pay.site_id || first.siteId || "main" };
  // 严格大于门槛（默认 ¥10）
  if (amountFen <= fenSetting(ctx, "lottery_min_paid_yuan")) return { ...facts, reason: "below_min" };
  if (facts.siteId !== "main" && settingValue(ctx, "lottery_agent_sites") !== "1") return { ...facts, reason: "agent_site" };
  const partner = partnerReason(ctx, facts);
  if (partner) return { ...facts, reason: partner };
  const held = facts.riskMax >= riskThreshold(ctx) || blockingHold(ctx, items);
  return { ...facts, ok: true, reason: held ? "held" : "ok", held };
}

// ---------------------------------------------------------------------------
// Chances: created on "paid", activated when a hold is released
// ---------------------------------------------------------------------------
/** The payment of this sub-order was paid: one chance for the payment (idempotent). Returns "" when a chance was created. */
export async function offerChance(ctx: Ctx, ref: { kind: string; id: string }): Promise<string> {
  if (!lotteryEnabled(ctx)) return "disabled";
  const pay = paymentOf(ctx, ref as SubOrderRef);
  if (!pay) return "no_payment";
  const existing = chanceOfPayment(ctx, pay.id);
  if (existing) {
    // a later item of the same cart got held: the chance waits too
    if (existing.status === "available" && blockingHold(ctx, countedItems(ctx, pay.id))) {
      sq(ctx).query("UPDATE lottery_chances SET status = 'held', reason = 'hold', updated_at = ? WHERE id = ? AND status = 'available'").run(now(), existing.id);
    }
    return "exists";
  }
  const el = paymentEligibility(ctx, pay.id);
  if (!el.ok && !el.reason.startsWith("partner_")) return el.reason;
  const id = randomId("LC", 10);
  const status: ChanceStatus = !el.ok ? "excluded" : el.held ? "held" : "available";
  const reason = !el.ok ? el.reason : el.held ? (el.riskMax >= riskThreshold(ctx) ? "risk" : "hold") : "";
  const r = tx(ctx, () => {
    const playerId = playerFor(ctx, el.email, el.lang);
    return sq(ctx).query(`INSERT OR IGNORE INTO lottery_chances (id, payment_id, player_id, email_norm, device, ip, site_id, lang, amount_fen, refunded_fen, risk_max, status, reason, expires_at, delivered_at, drawn_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, NULL, NULL, ?, ?)`).run(id, pay.id, playerId, el.email, el.device.slice(0, 120), el.ip.slice(0, 64), el.siteId, el.lang, el.amountFen, el.riskMax, status, reason, now() + Math.max(1, num(ctx, "lottery_chance_days")) * DAY, now(), now());
  });
  if (r.changes !== 1) return "exists";
  auditRow(ctx, "system", status === "excluded" ? "lottery.chance_excluded" : "lottery.chance_created", `payment:${pay.id}`, { chanceId: id, status, reason, amountFen: el.amountFen, riskMax: el.riskMax }, { operatorType: "system" });
  if (status !== "excluded") await multiEmailCheck(ctx, el);
  return status === "excluded" ? el.reason : "";
}

/** A held chance becomes drawable once no blocking hold is left; the customer gets an email. */
export async function activateIfReleased(ctx: Ctx, ref: { kind: string; id: string }): Promise<boolean> {
  const ch = chanceOfRef(ctx, ref);
  if (!ch || ch.status !== "held" || !lotteryEnabled(ctx)) return false;
  const items = countedItems(ctx, ch.payment_id);
  if (blockingHold(ctx, items)) return false;
  if (items.every((i) => hadEvent(ctx, "refunded", i))) return false;
  const expires = now() + Math.max(1, num(ctx, "lottery_chance_days")) * DAY;
  if (sq(ctx).query("UPDATE lottery_chances SET status = 'available', reason = '', expires_at = ?, updated_at = ? WHERE id = ? AND status = 'held'").run(expires, now(), ch.id).changes !== 1) return false;
  auditRow(ctx, "system", "lottery.chance_released", `payment:${ch.payment_id}`, { chanceId: ch.id }, { operatorType: "system" });
  await sendTemplateMail(ctx, "lottery_chance", ch.email_norm, { days: String(Math.max(1, num(ctx, "lottery_chance_days"))) }, `lottery:${ch.id}`, { lang: ch.lang === "en" ? "en" : "zh", buttonUrl: lotteryLink(ch) });
  return true;
}

/** Every counted sub-order of the payment was delivered: the prize (if any) takes effect. */
export async function onDelivered(ctx: Ctx, ref: { kind: string; id: string }): Promise<void> {
  await activateIfReleased(ctx, ref);
  const ch = chanceOfRef(ctx, ref);
  if (!ch || ch.delivered_at) return;
  const items = countedItems(ctx, ch.payment_id).filter((i) => !hadEvent(ctx, "refunded", i));
  if (items.length === 0 || !items.every((i) => hadEvent(ctx, "delivered", i))) return;
  if (sq(ctx).query("UPDATE lottery_chances SET delivered_at = ?, updated_at = ? WHERE id = ? AND delivered_at IS NULL").run(now(), now(), ch.id).changes !== 1) return;
  await makeEffective(ctx, ch.id);
}

/** pending → coupon usable / cash claimable. */
export async function makeEffective(ctx: Ctx, chanceId: string): Promise<void> {
  const r = rewardOfChance(ctx, chanceId);
  if (!r || r.status !== "pending") return;
  if (r.kind === "coupon") {
    tx(ctx, () => {
      if (sq(ctx).query("UPDATE lottery_rewards SET status = 'available', effective_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'").run(now(), now(), r.id).changes !== 1) return;
      if (r.coupon_id) sq(ctx).query("UPDATE coupons SET enabled = 1, valid_from = ?, valid_to = ? WHERE id = ?").run(now(), now() + r.coupon_days * DAY, r.coupon_id);
    });
  } else if (r.needs_approval === 1 && !r.approved_at) {
    sq(ctx).query("UPDATE lottery_rewards SET status = 'awaiting_approval', effective_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'").run(now(), now(), r.id);
  } else {
    sq(ctx).query("UPDATE lottery_rewards SET status = 'claimable', effective_at = ?, claim_deadline = ?, updated_at = ? WHERE id = ? AND status = 'pending'").run(now(), now() + Math.max(1, num(ctx, "lottery_claim_days")) * DAY, now(), r.id);
  }
  auditRow(ctx, "system", "lottery.reward_effective", `reward:${r.id}`, { kind: r.kind }, { operatorType: "system" });
}

/** 设备 / IP 多邮箱: three or more emails on one device or IP within 7 days. */
async function multiEmailCheck(ctx: Ctx, el: Eligibility): Promise<void> {
  try {
    for (const [col, v] of [["device", el.device], ["ip", el.ip]] as const) {
      if (!v) continue;
      const n = (sq(ctx).query(`SELECT COUNT(DISTINCT email_norm) AS n FROM lottery_chances WHERE ${col} = ? AND created_at > ?`).get(v, now() - 7 * DAY) as { n: number }).n;
      if (n >= 3) {
        const body = `7 天内同一个${col === "ip" ? " IP" : "设备"}有 ${n} 个不同邮箱获得抽奖机会（最新：${maskEmail(el.email)}）。可能是一人多号刷奖，请到后台「商品 › 抽奖转盘 › 抽奖记录」看一下。`;
        await emitAlert(ctx, "lottery_multi_email", { subject: `【AI基地】抽奖异常：同一${col === "ip" ? " IP" : "设备"} ${n} 个邮箱`, body, todo: { instanceKey: `${col}:${sha(v).slice(0, 12)}`, title: `抽奖：同一${col === "ip" ? " IP" : "设备"}多个邮箱`, detail: body } });
      }
    }
  } catch (e) { console.error("[lottery] multi-email check failed:", e); }
}

// ---------------------------------------------------------------------------
// Limits: quotas, budgets, the per-person cash rule
// ---------------------------------------------------------------------------
/** Cash given out since `since` (a swapped prize counts at its cash value). */
function cashUsedFen(ctx: Ctx, since: number): number {
  return Number((sq(ctx).query("SELECT COALESCE(SUM(CASE WHEN kind = 'cash' THEN face_fen ELSE COALESCE(swapped_from_fen, 0) END), 0) AS f FROM lottery_rewards WHERE created_at >= ? AND status NOT IN ('void','expired')").get(since) as { f: number }).f);
}
function couponFaceFen(ctx: Ctx, since: number): number {
  return Number((sq(ctx).query("SELECT COALESCE(SUM(face_fen), 0) AS f FROM lottery_rewards WHERE kind = 'coupon' AND swapped_from_fen IS NULL AND created_at >= ? AND status NOT IN ('void','expired')").get(since) as { f: number }).f);
}
/** Lottery players who used the same payout account as this one (the same person). */
function playersSharingAccount(ctx: Ctx, playerId: number): number[] {
  const rows = sq(ctx).query("SELECT DISTINCT b.owner_id AS id FROM receiving_accounts a JOIN receiving_accounts b ON b.account_hash = a.account_hash WHERE a.owner_kind = 'lottery' AND a.owner_id = ? AND b.owner_kind = 'lottery'").all(String(playerId)) as { id: string }[];
  return [...new Set([playerId, ...rows.map((r) => Number(r.id))])];
}
type Who = { email: string; device: string; ips: string[]; playerId: number };
/** Non-grand cash this person won within the window (same email, device, IP — of the order or of the spin — or payout account). */
function personCash(ctx: Ctx, who: Who, since: number): { count: number; fen: number } {
  const players = playersSharingAccount(ctx, who.playerId);
  const ips = [...new Set(who.ips.filter(Boolean))];
  if (ips.length === 0) ips.push("\u0000none");
  const inIps = ips.map(() => "?").join(",");
  const r = sq(ctx).query(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN r.kind = 'cash' THEN r.face_fen ELSE r.swapped_from_fen END), 0) AS f
    FROM lottery_rewards r JOIN lottery_chances c ON c.id = r.chance_id JOIN lottery_draws d ON d.id = r.draw_id JOIN lottery_prizes p ON p.id = r.prize_id
    WHERE r.created_at >= ? AND r.status NOT IN ('void','expired') AND (r.kind = 'cash' OR r.swapped_from_fen IS NOT NULL) AND p.grand = 0
      AND (r.email_norm = ? OR (? != '' AND (c.device = ? OR d.device = ?)) OR c.ip IN (${inIps}) OR d.ip IN (${inIps}) OR r.player_id IN (${players.map(() => "?").join(",")}))`)
    .get(since, who.email, who.device, who.device, who.device, ...ips, ...ips, ...players) as { n: number; f: number };
  return { count: Number(r.n), fen: Number(r.f) };
}
export const BLOCK_TEXT: Record<string, string> = {
  quota_day: "今天的份数已抽完", quota_week: "本周的份数已抽完", quota_month: "本月的份数已抽完", cash_paused: "现金奖暂停中",
  budget_day: "今天的现金预算已用完", budget_month: "本月的现金预算已用完", coupon_budget: "本月的购物券预算已用完",
  person_once: "同一人 30 天内只能中一次现金", person_cap: "同一人 30 天内现金合计已到上限",
};
/** "" when this prize can still be given; else why it falls to "thanks" (`who` null = only the shop-wide limits). */
function blockReason(ctx: Ctx, p: PrizeRow, who: Who | null): string {
  const count = (since: number) => (sq(ctx).query("SELECT COUNT(*) AS n FROM lottery_rewards WHERE prize_id = ? AND created_at >= ? AND status != 'void'").get(p.id, since) as { n: number }).n;
  if (p.quota_day > 0 && count(bjDayStart()) >= p.quota_day) return "quota_day";
  if (p.quota_week > 0 && count(bjWeekStart()) >= p.quota_week) return "quota_week";
  if (p.quota_month > 0 && count(bjMonthStart()) >= p.quota_month) return "quota_month";
  if (p.kind === "cash") {
    if (settingRaw(ctx, "lottery_cash_paused", "0").trim() === "1") return "cash_paused";
    if (cashUsedFen(ctx, bjDayStart()) + p.face_fen > fenSetting(ctx, "lottery_cash_budget_day_yuan")) return "budget_day";
    if (cashUsedFen(ctx, bjMonthStart()) + p.face_fen > fenSetting(ctx, "lottery_cash_budget_month_yuan")) return "budget_month";
    if (who && p.grand !== 1) {
      const mine = personCash(ctx, who, now() - Math.max(1, num(ctx, "lottery_person_cash_days")) * DAY);
      if (mine.count >= 1) return "person_once";
      if (mine.fen + p.face_fen > fenSetting(ctx, "lottery_person_cash_max_yuan")) return "person_cap";
    }
  }
  if (p.kind === "coupon" && couponFaceFen(ctx, bjMonthStart()) + p.face_fen > fenSetting(ctx, "lottery_coupon_budget_month_yuan")) return "coupon_budget";
  return "";
}
function approvalReason(ctx: Ctx, p: PrizeRow, ch: ChanceRow): string {
  if (p.kind !== "cash") return "";
  const why: string[] = [];
  if (p.needs_approval === 1) why.push("奖品设为需确认");
  if (p.face_fen >= fenSetting(ctx, "lottery_approval_min_yuan")) why.push(`现金 ≥ ¥${num(ctx, "lottery_approval_min_yuan")}`);
  const band = riskConfirmRange(ctx);
  if (ch.risk_max >= band.min && ch.risk_max < riskThreshold(ctx)) why.push(`风险分 ${ch.risk_max}`);
  return why.join("；");
}

// ---------------------------------------------------------------------------
// The draw
// ---------------------------------------------------------------------------
function issueCoupon(ctx: Ctx, o: { email: string; faceFen: number; minSpendFen: number; name: string }): number {
  for (let i = 0; i < 20; i++) {
    const code = `LT${randomBytes(8).toString("hex").toUpperCase().slice(0, 10)}`;
    if (sq(ctx).query("SELECT 1 FROM coupons WHERE code = ?").get(code)) continue;
    const r = sq(ctx).query(`INSERT INTO coupons (code, name, discount_yuan, min_spend_yuan, spec_id, used_count, max_uses, enabled, coupon_type, valid_from, valid_to, per_email_max, bound_emails_json)
      VALUES (?, ?, ?, ?, NULL, 0, 1, 0, 'threshold_off', NULL, NULL, 1, ?) RETURNING id`).get(code, o.name.slice(0, 60), Math.round(o.faceFen / 100), Math.round(o.minSpendFen / 100), JSON.stringify([normEmail(o.email)])) as { id: number };
    return r.id;
  }
  throw new Error("coupon_code_exhausted");
}
function couponRow(ctx: Ctx, id: number | null): { code: string; used_count: number; enabled: number; valid_to: number | null } | null {
  if (!id) return null;
  return sq(ctx).query("SELECT code, used_count, enabled, valid_to FROM coupons WHERE id = ?").get(id) as { code: string; used_count: number; enabled: number; valid_to: number | null } | null;
}
function couponUsed(ctx: Ctx, id: number | null): boolean {
  if (!id) return false;
  const c = couponRow(ctx, id);
  if (c && c.used_count > 0) return true;
  return !!sq(ctx).query("SELECT 1 FROM coupon_redemptions WHERE coupon_id = ? LIMIT 1").get(id);
}

export type DrawResult = { ok: boolean; reason: string; cell: number; prizeId: number | null; rewardId: number | null; outcome: string; downgrade: string; alreadyDrawn: boolean };
const drawFail = (reason: string): DrawResult => ({ ok: false, reason, cell: -1, prizeId: null, rewardId: null, outcome: "", downgrade: "", alreadyDrawn: false });

/**
 * Spin. Everything (claim the chance, the limits, the draw row, the prize row)
 * happens in ONE immediate transaction: two clicks get one result, and two
 * customers cannot both take the last share of a quota or budget.
 */
export function drawChance(ctx: Ctx, chanceId: string, o: { ip?: string; device?: string; roll?: () => number } = {}): DrawResult {
  const run = (): DrawResult => {
    const ch = chanceById(ctx, chanceId);
    if (!ch) return drawFail(NOT_FOUND);
    if (ch.status === "drawn") {
      const d = drawOfChance(ctx, ch.id);
      return { ok: true, reason: "already_drawn", cell: d?.cell ?? -1, prizeId: d?.prize_id ?? null, rewardId: rewardOfChance(ctx, ch.id)?.id ?? null, outcome: d?.outcome ?? "", downgrade: d?.downgrade_reason ?? "", alreadyDrawn: true };
    }
    if (ch.status === "void") return drawFail("void: 订单已退款，这次抽奖机会已作废");
    if (ch.status === "expired") return drawFail("expired: 抽奖机会已过期");
    if (ch.status !== "available") return drawFail("not_available: 这次付款现在不能抽奖");
    if (ch.expires_at <= now()) {
      sq(ctx).query("UPDATE lottery_chances SET status = 'expired', updated_at = ? WHERE id = ? AND status = 'available'").run(now(), ch.id);
      return drawFail("expired: 抽奖机会已过期");
    }
    const camp = activeCampaign(ctx);
    if (!camp) return drawFail("no_campaign: 现在没有进行中的抽奖活动");
    const ip = (o.ip || ch.ip || "").slice(0, 64), device = (o.device || ch.device || "").slice(0, 120);
    const limit = Math.max(1, num(ctx, "lottery_daily_draws_per_person"));
    const today = (sq(ctx).query("SELECT COUNT(*) AS n FROM lottery_draws WHERE created_at >= ? AND (email_norm = ? OR (? != '' AND device = ?) OR (? != '' AND ip = ?))").get(bjDayStart(), ch.email_norm, device, device, ip, ip) as { n: number }).n;
    if (today >= limit) return drawFail(`daily_limit: 今天已经抽了 ${limit} 次，明天再来抽（这次机会保留）`);
    if (hasOpenDebt(ctx, "lottery", ch.player_id)) return drawFail("debt: 你有一笔奖品需要退回，先联系客服处理后才能再抽");
    const prizes = prizesOf(ctx, camp.id);
    if (prizes.length !== CELLS) return drawFail("no_campaign: 抽奖活动还没设置好");
    const roll = Math.max(0, Math.min(9999, Math.floor((o.roll ?? cryptoRoll)())));
    const rolled = pickPrize(prizes, roll);
    let final = rolled, why = "";
    if (rolled.kind !== "none") {
      why = blockReason(ctx, rolled, { email: ch.email_norm, device, ips: [ip, ch.ip], playerId: ch.player_id });
      if (why) final = prizes.find((p) => p.kind === "none")!;
    }
    if (sq(ctx).query("UPDATE lottery_chances SET status = 'drawn', drawn_at = ?, updated_at = ? WHERE id = ? AND status = 'available'").run(now(), now(), ch.id).changes !== 1) return drawFail("busy: 请稍后再试");
    const outcome = final.kind === "none" ? (why ? "downgraded" : "none") : "won";
    const drawId = (sq(ctx).query(`INSERT INTO lottery_draws (chance_id, campaign_id, odds_version, roll, rolled_prize_id, prize_id, cell, outcome, downgrade_reason, email_norm, device, ip, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`).get(ch.id, camp.id, camp.odds_version, roll, rolled.id, final.id, final.cell, outcome, why, ch.email_norm, device, ip, now()) as { id: number }).id;
    let rewardId: number | null = null;
    if (final.kind !== "none") {
      const needs = approvalReason(ctx, final, ch);
      const couponId = final.kind === "coupon" ? issueCoupon(ctx, { email: ch.email_norm, faceFen: final.face_fen, minSpendFen: final.min_spend_fen, name: `抽奖券·${final.name_zh}` }) : null;
      rewardId = (sq(ctx).query(`INSERT INTO lottery_rewards (draw_id, chance_id, payment_id, campaign_id, prize_id, player_id, email_norm, kind, name_zh, name_en, face_fen, min_spend_fen, coupon_days, coupon_id, swapped_from_fen, status, needs_approval, approval_reason, approved_by, approved_at, payable_id, claim_deadline, reminded_at, effective_at, debt_fen, note, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending', ?, ?, '', NULL, NULL, NULL, NULL, NULL, 0, '', ?, ?) RETURNING id`)
        .get(drawId, ch.id, ch.payment_id, camp.id, final.id, ch.player_id, ch.email_norm, final.kind, final.name_zh, final.name_en, final.face_fen, final.min_spend_fen, final.coupon_days, couponId, needs ? 1 : 0, needs, now(), now()) as { id: number }).id;
    }
    auditRow(ctx, "customer", "lottery.drawn", `chance:${ch.id}`, { drawId, roll, rolledPrize: rolled.id, prize: final.id, outcome, downgrade: why, rewardId, oddsVersion: camp.odds_version }, { operatorType: "customer" });
    return { ok: true, reason: "drawn", cell: final.cell, prizeId: final.id, rewardId, outcome, downgrade: why, alreadyDrawn: false };
  };
  return sq(ctx).transaction(run).immediate();
}

/** After a win: email, approval to-do, budget and win-rate alerts, and the prize takes effect if the order is already delivered. */
export async function afterDraw(ctx: Ctx, res: DrawResult): Promise<void> {
  if (!res.ok || res.alreadyDrawn || !res.rewardId) return;
  const r = rewardById(ctx, res.rewardId);
  if (!r) return;
  const ch = chanceById(ctx, r.chance_id)!;
  try {
    if (r.needs_approval === 1) {
      const body = `${maskEmail(r.email_norm)} 抽中「${r.name_zh}」（¥${yuan(r.face_fen)}），原因：${r.approval_reason}。请到后台「商品 › 抽奖转盘 › 中奖和发放」确认或作废。`;
      await emitAlert(ctx, "lottery_approval", { subject: `【AI基地】抽奖大奖待确认 ¥${yuan(r.face_fen)}`, body, todo: { instanceKey: `reward:${r.id}`, title: `抽奖现金待确认 ¥${yuan(r.face_fen)}`, detail: body } });
    }
    const coupon = couponRow(ctx, r.coupon_id);
    const how = r.kind === "coupon"
      ? `券码 ${coupon?.code ?? ""}，订单交付后可用，有效 ${r.coupon_days} 天，只能用于单件购买（购物车暂不能用券）。`
      : `订单交付后${r.needs_approval ? "，经过人工确认，" : ""}在「我的奖品」填写支付宝或 USDT（BSC 网络）收款地址领取，再过 ${coolingDaysFor(ctx, "lottery")} 天冷静期每周打款；也可以换成约 ${num(ctx, "lottery_swap_ratio")} 倍的购物券。`;
    const howEn = r.kind === "coupon"
      ? `Coupon code ${coupon?.code ?? ""}. It works once your order is delivered, for ${r.coupon_days} days, on single-item purchases only (not in the cart).`
      : `Once your order is delivered${r.needs_approval ? " and we have reviewed the prize" : ""}, claim it under My prizes with an Alipay account or a USDT address on BSC; it is paid in the weekly payout after a ${coolingDaysFor(ctx, "lottery")}-day cooling-off. You can also swap it for a coupon worth about ${num(ctx, "lottery_swap_ratio")}×.`;
    await sendTemplateMail(ctx, "lottery_won", r.email_norm, { prize: r.name_zh, prize_en: r.name_en || r.name_zh, how, how_en: howEn }, `lottery:${r.id}`, { lang: ch.lang === "en" ? "en" : "zh", buttonUrl: lotteryLink(ch) });
    if (ch.delivered_at) await makeEffective(ctx, ch.id);
    await budgetAlerts(ctx);
    if (r.kind === "cash") await rateGuard(ctx, r.campaign_id);
  } catch (e) {
    console.error("[lottery] after draw failed:", e);
  }
}

async function budgetAlerts(ctx: Ctx): Promise<void> {
  const checks: [string, string, number, number][] = [
    ["cash_day", "今天的现金预算", cashUsedFen(ctx, bjDayStart()), fenSetting(ctx, "lottery_cash_budget_day_yuan")],
    ["cash_month", "本月的现金预算", cashUsedFen(ctx, bjMonthStart()), fenSetting(ctx, "lottery_cash_budget_month_yuan")],
    ["coupon_month", "本月的购物券预算", couponFaceFen(ctx, bjMonthStart()), fenSetting(ctx, "lottery_coupon_budget_month_yuan")],
  ];
  for (const [key, label, used, budget] of checks) {
    if (budget <= 0) continue;
    const pct = used / budget;
    const level = pct >= 1 ? 100 : pct >= 0.8 ? 80 : 0;
    if (!level) continue;
    const win = key === "cash_day" ? bjDate(now()) : bjDate(now()).slice(0, 7);
    await emitAlert(ctx, `lottery_budget_${key}_${level}_${win}`, { subject: `【AI基地】抽奖${label}已用 ${Math.round(pct * 100)}%`, body: `${label}已用 ¥${yuan(used)} / ¥${yuan(budget)}。${level === 100 ? "到顶后这类奖品显示「已抽完」，抽中的落到「谢谢参与」。" : "快到顶了，需要的话在后台加预算。"}` });
  }
}
/** 当天实际现金中奖率超过设定的 N 倍（默认 2）→ 自动暂停现金格并报警. */
async function rateGuard(ctx: Ctx, campaignId: number): Promise<void> {
  const since = bjDayStart();
  const draws = (sq(ctx).query("SELECT COUNT(*) AS n FROM lottery_draws WHERE created_at >= ?").get(since) as { n: number }).n;
  if (draws < 30) return;
  const wins = (sq(ctx).query("SELECT COUNT(*) AS n FROM lottery_draws d JOIN lottery_prizes p ON p.id = d.prize_id WHERE d.created_at >= ? AND p.kind = 'cash'").get(since) as { n: number }).n;
  const set = prizesOf(ctx, campaignId).filter((p) => p.kind === "cash").reduce((t, p) => t + p.odds_bp, 0) / 10000;
  const multiple = Math.max(1, num(ctx, "lottery_rate_guard_multiple"));
  if (set <= 0 || wins / draws <= multiple * set) return;
  if (settingRaw(ctx, "lottery_cash_paused", "0").trim() === "1") return;
  sq(ctx).query("INSERT INTO settings (key, value) VALUES ('lottery_cash_paused', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
  auditRow(ctx, "system", "lottery.cash_paused", "lottery_cash_paused", { draws, wins, setPct: set * 100 }, { operatorType: "system" });
  const body = `今天 ${draws} 次抽奖里有 ${wins} 次中了现金（${((wins / draws) * 100).toFixed(1)}%），超过设定概率 ${(set * 100).toFixed(2)}% 的 ${multiple} 倍。现金格已自动暂停（抽中落到「谢谢参与」）。查明后在「商品 › 抽奖转盘」把「现金奖暂停」改回 0。`;
  await emitAlert(ctx, "lottery_rate_guard", { subject: "【AI基地】抽奖现金中奖率异常，已自动暂停现金奖", body, todo: { instanceKey: bjDate(now()), title: "抽奖现金奖已自动暂停", detail: body } });
}

// ---------------------------------------------------------------------------
// Refunds: void or claw back
// ---------------------------------------------------------------------------
async function toDebt(ctx: Ctx, r: RewardRow, how: "coupon_used" | "cash_paid", reason: string): Promise<void> {
  let debt = r.face_fen;
  if (how === "cash_paid") {
    debt = clawback(ctx, { payeeKind: "lottery", payeeId: r.player_id, cnyFen: r.face_fen, sourceKind: "lottery_reward", sourceId: String(r.id), reason: `抽奖现金退款扣回：${reason}` }).debt;
  } else {
    payableAdd(ctx, { payeeKind: "lottery", payeeId: r.player_id, kind: "debt", sourceKind: "lottery_reward", sourceId: String(r.id), cnyFen: -r.face_fen, state: "settleable", note: `抽奖券已使用，退款时扣回：${reason}` });
  }
  sq(ctx).query("UPDATE lottery_rewards SET status = 'clawed_back', debt_fen = ?, note = ?, updated_at = ? WHERE id = ?").run(debt, `退款扣回：${reason}`.slice(0, 300), now(), r.id);
  auditRow(ctx, "system", "lottery.clawback", `reward:${r.id}`, { how, faceFen: r.face_fen, debtFen: debt, reason }, { operatorType: "system" });
  if (debt > 0) {
    const body = `付款 ${r.payment_id} 退款了，但这次抽中的「${r.name_zh}」${how === "coupon_used" ? "购物券已经用掉" : "现金已经打款"}。请从这次退款里扣掉 ¥${yuan(debt)}；扣好后在「商品 › 抽奖转盘 › 中奖和发放」点「已从退款扣除」。在那之前这个人不能再抽奖。`;
    await emitAlert(ctx, "lottery_clawback", { subject: `【AI基地】抽奖奖品要从退款里扣 ¥${yuan(debt)}`, body, todo: { instanceKey: `reward:${r.id}`, title: `抽奖扣回 ¥${yuan(debt)}（从退款扣）`, detail: body } });
  }
}
async function voidReward(ctx: Ctx, r: RewardRow, reason: string): Promise<void> {
  if (r.status === "void" || r.status === "clawed_back" || r.status === "expired") return;
  if (r.kind === "coupon") {
    if (couponUsed(ctx, r.coupon_id)) { await toDebt(ctx, r, "coupon_used", reason); return; }
    if (r.coupon_id) sq(ctx).query("UPDATE coupons SET enabled = 0 WHERE id = ?").run(r.coupon_id);
  } else if (r.status === "paid" || (r.payable_id && (sq(ctx).query("SELECT state FROM payables WHERE id = ?").get(r.payable_id) as { state: string } | null)?.state === "paid")) {
    await toDebt(ctx, r, "cash_paid", reason);
    return;
  } else if (r.payable_id) {
    const st = (sq(ctx).query("SELECT state FROM payables WHERE id = ?").get(r.payable_id) as { state: string } | null)?.state;
    if (st === "in_settlement") withdrawFromPayout(ctx, "lottery", String(r.player_id), "system");
    payableReverseOne(ctx, r.payable_id, `抽奖作废：${reason}`);
  }
  sq(ctx).query("UPDATE lottery_rewards SET status = 'void', note = ?, updated_at = ? WHERE id = ?").run(`作废：${reason}`.slice(0, 300), now(), r.id);
  resolveTodo(ctx, "lottery_approval", `reward:${r.id}`);
  auditRow(ctx, "system", "lottery.reward_void", `reward:${r.id}`, { reason, from: r.status }, { operatorType: "system" });
}

/** A counted sub-order was refunded: keep the chance / prize while what is left is still over the threshold; else void it or claw it back. */
export async function onRefunded(ctx: Ctx, ref: { kind: string; id: string }, amountFen: number | undefined, reason: string): Promise<void> {
  const ch = chanceOfRef(ctx, ref);
  if (!ch) return;
  const item = countedItems(ctx, ch.payment_id).find((i) => i.kind === ref.kind && i.id === ref.id);
  if (!item) return; // a sub-order that was not counted (card opening …) does not change the chance
  const fen = Math.max(0, Math.round(Number(amountFen ?? 0))) || item.amountFen;
  sq(ctx).query("UPDATE lottery_chances SET refunded_fen = refunded_fen + ?, updated_at = ? WHERE id = ?").run(fen, now(), ch.id);
  const fresh = chanceById(ctx, ch.id)!;
  const left = fresh.amount_fen - fresh.refunded_fen;
  if (left > fenSetting(ctx, "lottery_min_paid_yuan")) {
    auditRow(ctx, "system", "lottery.refund_kept", `chance:${ch.id}`, { refundedFen: fen, leftFen: left }, { operatorType: "system" });
    return;
  }
  if (fresh.status === "available" || fresh.status === "held") {
    sq(ctx).query("UPDATE lottery_chances SET status = 'void', reason = 'refunded', updated_at = ? WHERE id = ? AND status IN ('available','held')").run(now(), ch.id);
    auditRow(ctx, "system", "lottery.chance_void", `chance:${ch.id}`, { reason }, { operatorType: "system" });
    return;
  }
  const r = rewardOfChance(ctx, ch.id);
  if (r) await voidReward(ctx, r, reason || "退款");
}

onEvent("paid", "lottery", async (ctx, p) => { if (p.ref) await offerChance(ctx, p.ref); });
onEvent("deliverable", "lottery", async (ctx, p) => { if (p.ref) await activateIfReleased(ctx, p.ref); });
onEvent("delivered", "lottery", async (ctx, p) => { if (p.ref) await onDelivered(ctx, p.ref); });
onEvent("refunded", "lottery", async (ctx, p) => { if (p.ref) await onRefunded(ctx, p.ref, p.amountFen, String(p.reason ?? "")); });
registerCoolingDays("lottery", "lottery_cooling_days", "7");

// ---------------------------------------------------------------------------
// Cash: claim (payout account + email code), swap, the weekly payout list
// ---------------------------------------------------------------------------
const ACCOUNT_PURPOSE = "lottery_payout";
registerPayoutKind({
  payeeKind: "lottery",
  label: "抽奖现金",
  accountPurpose: ACCOUNT_PURPOSE,
  minFen: () => 0,
  weeklyCapFen: () => 0,
  blocked: (ctx, id) => (activeAccount(ctx, { kind: "lottery", id }, ACCOUNT_PURPOSE) ? "" : "no_account: 收款账号还没生效（填写后 24 小时生效）"),
  describe: (ctx, id) => {
    const p = playerById(ctx, id);
    return { name: p ? `抽奖 ${maskEmail(p.email_norm)}` : `抽奖 #${id}`, email: p?.email_norm ?? "" };
  },
  onPaid: async (ctx, line) => {
    const rows = sq(ctx).query("SELECT r.id FROM lottery_rewards r JOIN payables p ON p.id = r.payable_id WHERE r.player_id = ? AND r.status = 'awaiting_payout' AND p.state = 'paid'").all(Number(line.payeeId)) as { id: number }[];
    for (const r of rows) sq(ctx).query("UPDATE lottery_rewards SET status = 'paid', updated_at = ? WHERE id = ? AND status = 'awaiting_payout'").run(now(), r.id);
    const p = playerById(ctx, line.payeeId);
    if (p) await sendTemplateMail(ctx, "lottery_cash_paid", p.email_norm, { amount: yuan(line.cnyFen), account: maskAccount(line.account) }, line.settlementId, { lang: p.lang === "en" ? "en" : "zh", buttonUrl: `${siteBase()}/#/lottery` });
  },
});

function checkAccount(kind: string, account: string, label: string): string {
  if (kind === "usdt_evm" && !/^0x[0-9a-fA-F]{40}$/.test(account)) return "bad_account: USDT（BSC）地址格式不对，应以 0x 开头、共 42 位";
  if (kind === "alipay" && account.length < 5) return "bad_account: 请填写正确的支付宝账号（手机号或邮箱）";
  if (kind === "alipay" && !label.trim()) return "name_required: 支付宝要填实名（收款人姓名），打款时核对";
  return "";
}

/** Claim a claimable cash prize to a payout account (verified by the email code). */
export async function claimCash(ctx: Ctx, r: RewardRow, o: { kind: "alipay" | "usdt_evm"; account: string; label: string }): Promise<{ ok: boolean; reason: string; effectiveAt: number }> {
  const fail = (reason: string) => ({ ok: false, reason, effectiveAt: 0 });
  const account = o.account.trim();
  const bad = checkAccount(o.kind, account, o.label);
  if (bad) return fail(bad);
  const owner = { kind: "lottery" as const, id: r.player_id };
  const others = accountUsedByOthers(ctx, o.kind as ReceivingKind, account, owner);
  if (others.some((x) => x.ownerKind !== "lottery")) {
    auditRow(ctx, "customer", "lottery.claim_refused", `reward:${r.id}`, { reason: "partner_account" }, { operatorType: "customer" });
    return fail("account_not_allowed: 这个收款账号不能用来领奖，请换一个或联系客服");
  }
  const shared = others.filter((x) => x.ownerKind === "lottery").map((x) => Number(x.ownerId));
  if (shared.length) {
    // 同一收款账号被多个邮箱使用 → 视为一人 + 报警
    const body = `抽奖领现金时，收款账号和另外 ${shared.length} 个抽奖邮箱相同（${maskEmail(r.email_norm)}）。视为同一人：30 天内只能领一次现金。`;
    await emitAlert(ctx, "lottery_account_reuse", { subject: "【AI基地】抽奖收款账号被多个邮箱使用", body, todo: { instanceKey: accountHash(o.kind as ReceivingKind, account).slice(4, 20), title: "抽奖：同一收款账号多个邮箱", detail: body } });
    const since = now() - Math.max(1, num(ctx, "lottery_person_cash_days")) * DAY;
    const grand = (sq(ctx).query("SELECT grand FROM lottery_prizes WHERE id = ?").get(r.prize_id) as { grand: number } | null)?.grand === 1;
    const other = sq(ctx).query(`SELECT 1 FROM lottery_rewards r JOIN lottery_prizes p ON p.id = r.prize_id WHERE r.player_id IN (${shared.map(() => "?").join(",")}) AND r.created_at >= ? AND r.status NOT IN ('void','expired') AND (r.kind = 'cash' OR r.swapped_from_fen IS NOT NULL) AND p.grand = 0 LIMIT 1`).get(...shared, since);
    if (other && !grand) return fail("person_once: 同一人 30 天内只能领一次现金（这个收款账号已经领过）");
  }
  const act = activeAccount(ctx, owner, ACCOUNT_PURPOSE);
  const same = act && act.kind === o.kind && accountHash(o.kind as ReceivingKind, act.account) === accountHash(o.kind as ReceivingKind, account);
  let effectiveAt = now();
  if (!same) {
    const req = await requestReceivingAccount(ctx, { owner, purpose: ACCOUNT_PURPOSE, kind: o.kind as ReceivingKind, account, label: o.label.trim(), requestedBy: `lottery:${r.player_id}`, totpVerified: true /* 邮箱验证码已核对 */, notify: [r.email_norm] });
    if (!req.ok) return fail(req.reason);
    effectiveAt = req.effectiveAt;
  }
  const days = coolingDaysFor(ctx, "lottery");
  const until = (r.effective_at ?? now()) + days * DAY;
  const ok = tx(ctx, () => {
    const cur = rewardById(ctx, r.id);
    if (!cur || cur.status !== "claimable") return false;
    const state = until <= now() ? "settleable" : "cooling_off";
    const pid = payableAdd(ctx, { payeeKind: "lottery", payeeId: r.player_id, kind: "lottery_cash", sourceKind: "lottery_reward", sourceId: String(r.id), cnyFen: r.face_fen, state, note: `抽奖现金 ${r.name_zh}` });
    if (state === "cooling_off") sq(ctx).query("UPDATE payables SET cooling_until = ? WHERE id = ?").run(until, pid);
    sq(ctx).query("UPDATE lottery_rewards SET status = 'awaiting_payout', payable_id = ?, updated_at = ? WHERE id = ? AND status = 'claimable'").run(pid, now(), r.id);
    return true;
  });
  if (!ok) return fail("not_claimable: 这个奖品现在不能领取");
  auditRow(ctx, "customer", "lottery.cash_claimed", `reward:${r.id}`, { kind: o.kind, account: maskAccount(account), payoutAfter: until }, { operatorType: "customer" });
  return { ok: true, reason: "claimed", effectiveAt };
}

/** 换成购物券：约 1.5 倍取整（¥5→¥8，¥18.8→¥28，¥88→¥132）的无门槛券，绑定邮箱、一次性. */
export function swapValueFen(ctx: Ctx, cashFen: number): number {
  return Math.round((cashFen / 100) * Math.max(1, num(ctx, "lottery_swap_ratio"))) * 100;
}
export function swapToCoupon(ctx: Ctx, r: RewardRow): { ok: boolean; reason: string; couponCode: string } {
  if (r.kind !== "cash" || r.status !== "claimable") return { ok: false, reason: "not_swappable: 只有可领取的现金奖可以换券", couponCode: "" };
  const fen = swapValueFen(ctx, r.face_fen);
  const out = tx(ctx, () => {
    const cur = rewardById(ctx, r.id);
    if (!cur || cur.status !== "claimable") return null;
    const couponId = issueCoupon(ctx, { email: r.email_norm, faceFen: fen, minSpendFen: 0, name: `抽奖换券·¥${yuan(fen)}` });
    sq(ctx).query("UPDATE coupons SET enabled = 1, valid_from = ?, valid_to = ? WHERE id = ?").run(now(), now() + 30 * DAY, couponId);
    sq(ctx).query("UPDATE lottery_rewards SET kind = 'coupon', swapped_from_fen = face_fen, face_fen = ?, min_spend_fen = 0, coupon_days = 30, coupon_id = ?, status = 'available', claim_deadline = NULL, updated_at = ? WHERE id = ? AND status = 'claimable'").run(fen, couponId, now(), r.id);
    return couponRow(ctx, couponId)!.code;
  });
  if (!out) return { ok: false, reason: "not_swappable: 只有可领取的现金奖可以换券", couponCode: "" };
  auditRow(ctx, "customer", "lottery.swapped", `reward:${r.id}`, { cashFen: r.face_fen, couponFen: fen }, { operatorType: "customer" });
  return { ok: true, reason: "swapped", couponCode: out };
}

// ---------------------------------------------------------------------------
// Jobs tick: expiry and the claim reminder (3 days before the deadline, once)
// ---------------------------------------------------------------------------
export async function lotteryTick(ctx: Ctx): Promise<{ expiredChances: number; expiredRewards: number; reminded: number }> {
  const expiredChances = sq(ctx).query("UPDATE lottery_chances SET status = 'expired', updated_at = ? WHERE status IN ('available','held') AND expires_at <= ?").run(now(), now()).changes;
  const expiredRewards = sq(ctx).query("UPDATE lottery_rewards SET status = 'expired', updated_at = ? WHERE status = 'claimable' AND claim_deadline <= ?").run(now(), now()).changes;
  let reminded = 0;
  const due = sq(ctx).query("SELECT * FROM lottery_rewards WHERE status = 'claimable' AND reminded_at IS NULL AND claim_deadline > ? AND claim_deadline <= ?").all(now(), now() + 3 * DAY) as RewardRow[];
  for (const r of due) {
    if (sq(ctx).query("UPDATE lottery_rewards SET reminded_at = ? WHERE id = ? AND reminded_at IS NULL").run(now(), r.id).changes !== 1) continue;
    const ch = chanceById(ctx, r.chance_id);
    await sendTemplateMail(ctx, "lottery_cash_claim_reminder", r.email_norm, { amount: yuan(r.face_fen), deadline: new Date((r.claim_deadline ?? now()) + BJ).toISOString().slice(0, 10) }, `lottery:${r.id}`, { lang: ch?.lang === "en" ? "en" : "zh", buttonUrl: ch ? lotteryLink(ch) : `${siteBase()}/#/lottery` });
    reminded++;
  }
  return { expiredChances, expiredRewards, reminded };
}

// ---------------------------------------------------------------------------
// Emails: the 「去抽奖」 block in the paid / delivered emails; the daily summary line
// ---------------------------------------------------------------------------
const ADDON_EVENTS = new Set(["order_paid", "order_delivered", "cart_delivered", "bundle_delivered", "gpt_subscription_succeeded"]);
registerMailAddon("lottery", (ctx, eventKey, orderRef, lang) => {
  if (!ADDON_EVENTS.has(eventKey) || !orderRef || !lotteryEnabled(ctx)) return [];
  const ch = (sq(ctx).query(`SELECT c.* FROM lottery_chances c WHERE c.status = 'available' AND c.expires_at > ? AND c.payment_id IN (
      SELECT payment_id FROM payment_items WHERE ref_id = ?
      UNION SELECT id FROM payments WHERE cart_id = ? OR legacy_bundle_id = ?) LIMIT 1`).get(now(), orderRef, orderRef, orderRef) as ChanceRow | null);
  if (!ch) return [];
  const days = Math.max(1, Math.ceil((ch.expires_at - now()) / DAY));
  return [lang === "en" ? `This payment comes with a free spin (valid ${days} days): ${lotteryLink(ch)}` : `这次付款可以抽奖一次（${days} 天内有效）：${lotteryLink(ch)}`];
});
registerSummaryRows("lottery", (ctx, start, end) => {
  const draws = (sq(ctx).query("SELECT COUNT(*) AS n FROM lottery_draws WHERE created_at >= ? AND created_at < ?").get(start, end) as { n: number }).n;
  if (!lotteryEnabled(ctx) && draws === 0) return [];
  const wins = (sq(ctx).query("SELECT COUNT(*) AS n FROM lottery_draws WHERE created_at >= ? AND created_at < ? AND outcome = 'won'").get(start, end) as { n: number }).n;
  const coupons = (sq(ctx).query("SELECT COUNT(*) AS n FROM lottery_rewards WHERE created_at >= ? AND created_at < ? AND kind = 'coupon' AND swapped_from_fen IS NULL").get(start, end) as { n: number }).n;
  const cash = Number((sq(ctx).query("SELECT COALESCE(SUM(face_fen),0) AS f FROM lottery_rewards WHERE created_at >= ? AND created_at < ? AND (kind = 'cash' OR swapped_from_fen IS NOT NULL)").get(start, end) as { f: number }).f);
  const budget = fenSetting(ctx, "lottery_cash_budget_month_yuan");
  const pct = budget > 0 ? Math.round((cashUsedFen(ctx, bjMonthStart()) / budget) * 100) : 0;
  const waiting = (sq(ctx).query("SELECT COUNT(*) AS n FROM lottery_rewards WHERE needs_approval = 1 AND approved_at IS NULL AND status IN ('pending','awaiting_approval')").get() as { n: number }).n;
  return [["抽奖", `${draws} 次 · 中奖 ${wins} · 券 ${coupons} 张 · 现金 ¥${yuan(cash)} · 本月现金预算已用 ${pct}% · 待确认大奖 ${waiting}`]];
});

// ---------------------------------------------------------------------------
// AI 客服问答 (added by the admin with one click, never seeded: the FAQ must not talk about a lottery that is off)
// ---------------------------------------------------------------------------
export const LOTTERY_FAQ: { q: string; a: string; qe: string; ae: string }[] = [
  { q: "抽奖怎么玩？奖品怎么领？", a: "单次付款满足活动条件（商品、卡密、GPT 代充）后可以抽奖一次。奖品、概率、领取方法和退款规则都写在抽奖页面底部的「活动规则」里，请以规则页为准；对中奖有疑问请联系人工客服。", qe: "How does the lucky draw work and how do I get my prize?", ae: "A qualifying payment (products, codes, GPT top-ups) comes with one spin. Prizes, odds, how to claim and the refund rules are all on the Rules page at the bottom of the lucky draw page; that page is what counts. For questions about a prize, contact a person from our team." },
];
export function addLotteryFaq(ctx: Ctx): number {
  let n = 0;
  const maxSort = Number((sq(ctx).query("SELECT COALESCE(MAX(sort_order), 0) AS m FROM ai_faq").get() as { m: number }).m);
  for (const [i, f] of LOTTERY_FAQ.entries()) {
    if (sq(ctx).query("SELECT 1 FROM ai_faq WHERE question = ?").get(f.q)) continue;
    sq(ctx).query("INSERT INTO ai_faq (question, answer, question_en, answer_en, enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)").run(f.q, f.a, f.qe, f.ae, maxSort + i + 1, now(), now());
    n++;
  }
  return n;
}
function lotteryFaqMissing(ctx: Ctx): number {
  try { return LOTTERY_FAQ.filter((f) => !sq(ctx).query("SELECT 1 FROM ai_faq WHERE question = ?").get(f.q)).length; } catch { return 0; }
}

// ---------------------------------------------------------------------------
// Who is asking (customer side)
// ---------------------------------------------------------------------------
type Viewer = { email: string; chanceId: string | null };
const identityArgs = {
  token: z.string().max(200).optional(),
  email: z.string().max(200).optional(),
  lookupPassword: z.string().max(200).optional(),
  orderId: z.string().max(80).optional(),
};
type IdentityArgs = { token?: string; email?: string; lookupPassword?: string; orderId?: string };
/** The signed link (one chance), or email + 查单密码 (all of that email's chances). */
async function viewerOf(ctx: Ctx, a: IdentityArgs): Promise<Viewer | null> {
  if (a.token) {
    const ch = chanceByToken(ctx, a.token);
    return ch ? { email: ch.email_norm, chanceId: ch.id } : null;
  }
  const em = normEmail(a.email);
  if (!em || !a.lookupPassword) return null;
  const db = sq(ctx);
  const cand = a.orderId
    ? [...(db.query("SELECT lookup_secret_hash AS h FROM orders WHERE id = ? AND lower(trim(email)) = ?").all(a.orderId, em) as { h: string }[]), ...(db.query("SELECT lookup_secret_hash AS h FROM gpt_subscriptions WHERE id = ? AND lower(trim(email)) = ?").all(a.orderId, em) as { h: string }[])]
    : [...(db.query("SELECT lookup_secret_hash AS h FROM orders WHERE lower(trim(email)) = ? ORDER BY created_at DESC LIMIT 5").all(em) as { h: string }[]), ...(db.query("SELECT lookup_secret_hash AS h FROM gpt_subscriptions WHERE lower(trim(email)) = ? ORDER BY created_at DESC LIMIT 3").all(em) as { h: string }[])];
  for (const c of cand) if (c.h && (await verifySecretHash(c.h, a.lookupPassword))) return { email: em, chanceId: null };
  if (cand.some((c) => c.h)) noteWrongSecret(); // 防猜密码 (server.ts)
  return null;
}
function viewerOwns(v: Viewer, ch: { id: string; email_norm: string }): boolean {
  return v.chanceId ? v.chanceId === ch.id : v.email === ch.email_norm;
}

function publicPrize(ctx: Ctx, p: PrizeRow) {
  return { id: p.id, cell: p.cell, name: p.name_zh, nameEn: p.name_en, kind: p.kind, faceFen: p.face_fen, minSpendFen: p.min_spend_fen, couponDays: p.coupon_days, oddsPct: p.odds_bp / 100, quotaDay: p.quota_day, quotaWeek: p.quota_week, quotaMonth: p.quota_month, needsApproval: p.needs_approval === 1, grand: p.grand === 1, exhausted: p.kind !== "none" && blockReason(ctx, p, null) !== "" };
}
function rulesOf(ctx: Ctx) {
  return {
    minPaidYuan: num(ctx, "lottery_min_paid_yuan"), countKinds: [...countKinds(ctx)], chanceDays: num(ctx, "lottery_chance_days"), dailyDraws: num(ctx, "lottery_daily_draws_per_person"),
    claimDays: num(ctx, "lottery_claim_days"), coolingDays: coolingDaysFor(ctx, "lottery"), approvalMinYuan: num(ctx, "lottery_approval_min_yuan"),
    cashBudgetDayYuan: num(ctx, "lottery_cash_budget_day_yuan"), cashBudgetMonthYuan: num(ctx, "lottery_cash_budget_month_yuan"), couponBudgetMonthYuan: num(ctx, "lottery_coupon_budget_month_yuan"),
    personCashDays: num(ctx, "lottery_person_cash_days"), personCashMaxYuan: num(ctx, "lottery_person_cash_max_yuan"), swapRatio: num(ctx, "lottery_swap_ratio"), maxPrizeYuan: MAX_PRIZE_FEN / 100,
  };
}
export const COLOR_KEYS = ["lottery_color_bg_from", "lottery_color_bg_mid", "lottery_color_bg_to", "lottery_color_cell", "lottery_color_cell_alt", "lottery_color_none", "lottery_color_gold", "lottery_color_gold_light"] as const;
function colorsOf(ctx: Ctx): Record<string, string> {
  return Object.fromEntries(COLOR_KEYS.map((k) => [k.replace("lottery_color_", ""), settingValue(ctx, k)]));
}
function rewardOut(ctx: Ctx, r: RewardRow) {
  const c = couponRow(ctx, r.coupon_id);
  const st = r.kind === "coupon" && r.status === "available" && couponUsed(ctx, r.coupon_id) ? "used" : r.status;
  return {
    id: r.id, chanceId: r.chance_id, kind: r.kind, name: r.name_zh, nameEn: r.name_en, faceFen: r.face_fen, minSpendFen: r.min_spend_fen, swappedFromFen: r.swapped_from_fen,
    status: st, statusText: st === "used" ? "已使用" : REWARD_STATUS_TEXT[r.status], statusTextEn: st === "used" ? "Used" : REWARD_STATUS_EN[r.status],
    couponCode: r.kind === "coupon" && (r.status === "available" || r.status === "pending") ? c?.code ?? "" : "",
    couponValidTo: r.status === "available" ? c?.valid_to ?? null : null, claimDeadline: r.claim_deadline, swapValueFen: r.kind === "cash" ? swapValueFen(ctx, r.face_fen) : 0,
    needsApproval: r.needs_approval === 1 && !r.approved_at, createdAt: r.created_at,
  };
}
const rewardOutSchema = z.object({ id: z.number(), chanceId: z.string(), kind: z.string(), name: z.string(), nameEn: z.string(), faceFen: z.number(), minSpendFen: z.number(), swappedFromFen: z.number().nullable(), status: z.string(), statusText: z.string(), statusTextEn: z.string(), couponCode: z.string(), couponValidTo: z.number().nullable(), claimDeadline: z.number().nullable(), swapValueFen: z.number(), needsApproval: z.boolean(), createdAt: z.number() });
const prizeOutSchema = z.object({ id: z.number(), cell: z.number(), name: z.string(), nameEn: z.string(), kind: z.string(), faceFen: z.number(), minSpendFen: z.number(), couponDays: z.number(), oddsPct: z.number(), quotaDay: z.number(), quotaWeek: z.number(), quotaMonth: z.number(), needsApproval: z.boolean(), grand: z.boolean(), exhausted: z.boolean() });
const rulesOutSchema = z.object({ minPaidYuan: z.number(), countKinds: z.array(z.string()), chanceDays: z.number(), dailyDraws: z.number(), claimDays: z.number(), coolingDays: z.number(), approvalMinYuan: z.number(), cashBudgetDayYuan: z.number(), cashBudgetMonthYuan: z.number(), couponBudgetMonthYuan: z.number(), personCashDays: z.number(), personCashMaxYuan: z.number(), swapRatio: z.number(), maxPrizeYuan: z.number() });
const campaignPublicSchema = z.object({ id: z.number(), name: z.string(), title: z.string(), titleEn: z.string(), note: z.string(), noteEn: z.string(), startsAt: z.number().nullable(), endsAt: z.number().nullable(), oddsVersion: z.string() });

// ---------------------------------------------------------------------------
// Admin helpers
// ---------------------------------------------------------------------------
export const LOTTERY_SETTING_KEYS = [
  "lottery_enabled", "lottery_min_paid_yuan", "lottery_count_kinds", "lottery_agent_sites", "lottery_daily_draws_per_person", "lottery_chance_days",
  "lottery_approval_min_yuan", "lottery_cooling_days", "lottery_cash_budget_day_yuan", "lottery_cash_budget_month_yuan", "lottery_coupon_budget_month_yuan",
  "lottery_person_cash_days", "lottery_person_cash_max_yuan", "lottery_claim_days", "lottery_swap_ratio", "lottery_cash_paused", "lottery_rate_guard_multiple", ...COLOR_KEYS,
] as const;
function statsSince(ctx: Ctx, since: number) {
  const q = (sql: string) => Number((sq(ctx).query(sql).get(since) as { n: number }).n);
  return {
    draws: q("SELECT COUNT(*) AS n FROM lottery_draws WHERE created_at >= ?"),
    wins: q("SELECT COUNT(*) AS n FROM lottery_draws WHERE created_at >= ? AND outcome = 'won'"),
    coupons: q("SELECT COUNT(*) AS n FROM lottery_rewards WHERE created_at >= ? AND kind = 'coupon' AND swapped_from_fen IS NULL"),
    cashFen: cashUsedFen(ctx, since),
    couponFaceFen: couponFaceFen(ctx, since),
  };
}
const statsSchema = z.object({ draws: z.number(), wins: z.number(), coupons: z.number(), cashFen: z.number(), couponFaceFen: z.number() });
const campaignAdminSchema = z.object({ id: z.number(), name: z.string(), status: z.string(), startsAt: z.number().nullable(), endsAt: z.number().nullable(), titleZh: z.string(), titleEn: z.string(), noteZh: z.string(), noteEn: z.string(), oddsVersion: z.string(), activatedAt: z.number().nullable(), endedAt: z.number().nullable(), createdAt: z.number() });
const campaignAdmin = (c: CampaignRow) => ({ id: c.id, name: c.name, status: c.status, startsAt: c.starts_at, endsAt: c.ends_at, titleZh: c.title_zh, titleEn: c.title_en, noteZh: c.note_zh, noteEn: c.note_en, oddsVersion: c.odds_version, activatedAt: c.activated_at, endedAt: c.ended_at, createdAt: c.created_at });
const prizeInputSchema = z.object({ cell: z.number().int(), nameZh: z.string().max(40), nameEn: z.string().max(60).default(""), kind: z.enum(["none", "coupon", "cash"]), faceFen: z.number().int().min(0), minSpendFen: z.number().int().min(0).default(0), couponDays: z.number().int().min(0).default(30), oddsBp: z.number().int().min(0).max(10000), quotaDay: z.number().int().min(0).default(0), quotaWeek: z.number().int().min(0).default(0), quotaMonth: z.number().int().min(0).default(0), needsApproval: z.boolean().default(false), grand: z.boolean().default(false) });
function auditCaller(caller: { operatorType: string; operatorId: string; row: { id: number } }) {
  return { operatorType: caller.operatorType, operatorId: caller.operatorId };
}
const okReason = z.object({ ok: z.boolean(), reason: z.string() });

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
export const LotteryActions = {
  /** The wheel and the rules page (generated from the settings and the current campaign). */
  lotteryPublicInfo: defineAction({
    request: z.object({}),
    response: z.object({ ok: z.boolean(), enabled: z.boolean(), campaign: campaignPublicSchema.nullable(), prizes: z.array(prizeOutSchema), rules: rulesOutSchema, colors: z.record(z.string(), z.string()) }),
    async handler(ctx) {
      const rules = rulesOf(ctx), colors = colorsOf(ctx);
      if (!lotteryVisible(ctx)) return { ok: true, enabled: false, campaign: null, prizes: [], rules, colors };
      const c = activeCampaign(ctx);
      return {
        ok: true, enabled: true, rules, colors,
        campaign: c ? { id: c.id, name: c.name, title: c.title_zh, titleEn: c.title_en, note: c.note_zh, noteEn: c.note_en, startsAt: c.starts_at, endsAt: c.ends_at, oddsVersion: c.odds_version } : null,
        prizes: c ? prizesOf(ctx, c.id).map((p) => publicPrize(ctx, p)) : [],
      };
    },
  }),

  /** 我的奖品 / the success page card / the email link: the viewer's chances and prizes (a link sees only its own). */
  lotteryMine: defineAction({
    request: z.object(identityArgs),
    response: z.object({ ok: z.boolean(), reason: z.string(), viaLink: z.boolean(), email: z.string(), chances: z.array(z.object({ id: z.string(), amountFen: z.number(), status: z.string(), expiresAt: z.number(), delivered: z.boolean(), refs: z.array(z.string()), rewardId: z.number().nullable(), cell: z.number() })), rewards: z.array(rewardOutSchema) }),
    async handler(ctx, args) {
      const empty = { viaLink: false, email: "", chances: [], rewards: [] };
      if (!lotteryVisible(ctx)) return { ok: false, reason: NOT_ENABLED, ...empty };
      const v = await viewerOf(ctx, args);
      if (!v) return { ok: false, reason: NOT_FOUND, ...empty };
      const chances = (v.chanceId
        ? sq(ctx).query("SELECT * FROM lottery_chances WHERE id = ?").all(v.chanceId)
        : sq(ctx).query("SELECT * FROM lottery_chances WHERE email_norm = ? AND status IN ('available','drawn','expired','void') ORDER BY created_at DESC LIMIT 100").all(v.email)) as ChanceRow[];
      const visible = chances.filter((c) => c.status !== "held" && c.status !== "excluded");
      return {
        ok: true, reason: "ok", viaLink: !!v.chanceId, email: v.chanceId ? maskEmail(v.email) : v.email,
        chances: visible.map((c) => {
          const r = rewardOfChance(ctx, c.id);
          return {
            id: c.id, amountFen: v.chanceId ? 0 : c.amount_fen, status: c.status === "available" && c.expires_at <= now() ? "expired" : c.status, expiresAt: c.expires_at, delivered: !!c.delivered_at,
            // the link never shows the order (清单：不暴露订单内容)
            refs: v.chanceId ? [] : paymentItems(ctx, c.payment_id).map((i) => i.ref_id),
            rewardId: r?.id ?? null, cell: drawOfChance(ctx, c.id)?.cell ?? -1,
          };
        }),
        rewards: (v.chanceId
          ? (sq(ctx).query("SELECT * FROM lottery_rewards WHERE chance_id = ?").all(v.chanceId) as RewardRow[])
          : (sq(ctx).query("SELECT * FROM lottery_rewards WHERE email_norm = ? ORDER BY created_at DESC LIMIT 100").all(v.email) as RewardRow[])).map((r) => rewardOut(ctx, r)),
      };
    },
  }),

  /** Spin: the server decides; the draw is written before the cell is returned. */
  lotteryDraw: defineAction({
    request: z.object({ ...identityArgs, chanceId: z.string().max(40), deviceCode: z.string().max(120).optional(), clientIp: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), cell: z.number(), outcome: z.string(), prize: prizeOutSchema.nullable(), reward: rewardOutSchema.nullable() }),
    async handler(ctx, args) {
      const fail = (reason: string) => ({ ok: false, reason, cell: -1, outcome: "", prize: null, reward: null });
      if (!lotteryVisible(ctx)) return fail(NOT_ENABLED);
      if (featureStopped(ctx, "lottery_cash")) return fail(BREAKER_STOPPED); // L3 熔断: the chance stays, draw after it is lifted
      const v = await viewerOf(ctx, args);
      const ch = chanceById(ctx, args.chanceId);
      if (!v || !ch || !viewerOwns(v, ch)) return fail(NOT_FOUND);
      const res = drawChance(ctx, ch.id, { ip: args.clientIp ?? "", device: args.deviceCode ?? "" });
      if (!res.ok) return fail(res.reason);
      await afterDraw(ctx, res);
      const prize = res.prizeId ? (sq(ctx).query("SELECT * FROM lottery_prizes WHERE id = ?").get(res.prizeId) as PrizeRow | null) : null;
      const reward = res.rewardId ? rewardById(ctx, res.rewardId) : null;
      return { ok: true, reason: res.reason, cell: res.cell, outcome: res.outcome, prize: prize ? publicPrize(ctx, prize) : null, reward: reward ? rewardOut(ctx, reward) : null };
    },
  }),

  /** Step 1 of claiming cash: an email code to the winner's address. */
  lotterySendClaimCode: defineAction({
    request: z.object({ ...identityArgs, rewardId: z.number().int().positive(), lang: z.enum(["zh", "en"]).default("zh") }),
    response: okReason,
    async handler(ctx, args) {
      if (!lotteryVisible(ctx)) return { ok: false, reason: NOT_ENABLED };
      const v = await viewerOf(ctx, args);
      const r = rewardById(ctx, args.rewardId);
      if (!v || !r || !viewerOwns(v, { id: r.chance_id, email_norm: r.email_norm })) return { ok: false, reason: NOT_FOUND };
      if (r.kind !== "cash" || r.status !== "claimable") return { ok: false, reason: "not_claimable: 这个奖品现在不能领取" };
      if (sq(ctx).query("SELECT 1 FROM lottery_claim_codes WHERE reward_id = ? AND created_at > ?").get(r.id, now() - 60_000)) return { ok: false, reason: "too_soon: 验证码刚发过，请 1 分钟后再试" };
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      sq(ctx).query("INSERT INTO lottery_claim_codes (reward_id, code_hash, attempts, created_at, expires_at, used_at) VALUES (?, ?, 0, ?, ?, NULL)").run(r.id, sha(`${r.id}|${code}`), now(), now() + CLAIM_CODE_MINUTES * 60_000);
      await sendTemplateMail(ctx, "lottery_claim_code", r.email_norm, { code }, `lottery:${r.id}`, { lang: args.lang });
      return { ok: true, reason: "sent" };
    },
  }),

  /** Step 2: the code + 支付宝账号和实名 or a USDT address on BSC (0x…) → paid in the weekly list after the cooling-off. */
  lotteryClaimCash: defineAction({
    request: z.object({ ...identityArgs, rewardId: z.number().int().positive(), code: z.string().min(4).max(10), kind: z.enum(["alipay", "usdt_evm"]), account: z.string().min(3).max(120), label: z.string().max(40).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), effectiveAt: z.number() }),
    async handler(ctx, args) {
      if (!lotteryVisible(ctx)) return { ok: false, reason: NOT_ENABLED, effectiveAt: 0 };
      if (featureStopped(ctx, "lottery_cash")) return { ok: false, reason: BREAKER_STOPPED, effectiveAt: 0 }; // L3 熔断: claim later (the deadline is long)
      const v = await viewerOf(ctx, args);
      const r = rewardById(ctx, args.rewardId);
      if (!v || !r || !viewerOwns(v, { id: r.chance_id, email_norm: r.email_norm })) return { ok: false, reason: NOT_FOUND, effectiveAt: 0 };
      if (r.kind !== "cash" || r.status !== "claimable") return { ok: false, reason: "not_claimable: 这个奖品现在不能领取", effectiveAt: 0 };
      const row = sq(ctx).query("SELECT id, code_hash, attempts, expires_at FROM lottery_claim_codes WHERE reward_id = ? AND used_at IS NULL ORDER BY id DESC LIMIT 1").get(r.id) as { id: number; code_hash: string; attempts: number; expires_at: number } | null;
      if (!row || row.expires_at < now() || row.attempts >= 5) return { ok: false, reason: "bad_code: 验证码不对或已过期，请重新获取", effectiveAt: 0 };
      if (row.code_hash !== sha(`${r.id}|${args.code.trim()}`)) {
        sq(ctx).query("UPDATE lottery_claim_codes SET attempts = attempts + 1 WHERE id = ?").run(row.id);
        return { ok: false, reason: "bad_code: 验证码不对或已过期，请重新获取", effectiveAt: 0 };
      }
      // a typo in the account does not spend the code; anything after this point does
      const bad = checkAccount(args.kind, args.account.trim(), args.label);
      if (bad) return { ok: false, reason: bad, effectiveAt: 0 };
      sq(ctx).query("UPDATE lottery_claim_codes SET used_at = ? WHERE id = ?").run(now(), row.id);
      return claimCash(ctx, r, { kind: args.kind, account: args.account, label: args.label });
    },
  }),

  /** 换成购物券（约 1.5 倍、无门槛、绑定邮箱、一次性、只能单件购买）. */
  lotterySwapToCoupon: defineAction({
    request: z.object({ ...identityArgs, rewardId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), couponCode: z.string() }),
    async handler(ctx, args) {
      if (!lotteryVisible(ctx)) return { ok: false, reason: NOT_ENABLED, couponCode: "" };
      const v = await viewerOf(ctx, args);
      const r = rewardById(ctx, args.rewardId);
      if (!v || !r || !viewerOwns(v, { id: r.chance_id, email_norm: r.email_norm })) return { ok: false, reason: NOT_FOUND, couponCode: "" };
      return swapToCoupon(ctx, r);
    },
  }),

  // ---- admin ----
  adminLotteryOverview: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), enabled: z.boolean(), settings: z.record(z.string(), z.string()), maxPrizeYuan: z.number(),
      campaigns: z.array(campaignAdminSchema), current: campaignAdminSchema.nullable(), prizes: z.array(prizeInputSchema.extend({ id: z.number() })),
      today: statsSchema, month: statsSchema, budgets: z.object({ cashDayFen: z.number(), cashMonthFen: z.number(), couponMonthFen: z.number() }),
      waitingApproval: z.number(), openDebts: z.number(), faqMissing: z.number(),
    }),
    async handler(ctx, args) {
      const zero = { draws: 0, wins: 0, coupons: 0, cashFen: 0, couponFaceFen: 0 };
      const empty = { enabled: false, settings: {}, maxPrizeYuan: MAX_PRIZE_FEN / 100, campaigns: [], current: null, prizes: [], today: zero, month: zero, budgets: { cashDayFen: 0, cashMonthFen: 0, couponMonthFen: 0 }, waitingApproval: 0, openDebts: 0, faqMissing: 0 };
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminLotteryOverview");
      if (!auth.ok) return { ok: false, reason: auth.reason, ...empty };
      const campaigns = sq(ctx).query("SELECT * FROM lottery_campaigns ORDER BY id DESC LIMIT 50").all() as CampaignRow[];
      const current = campaigns.find((c) => c.status === "active") ?? campaigns.find((c) => c.status === "draft") ?? campaigns[0] ?? null;
      return {
        ok: true, reason: "ok", enabled: lotteryEnabled(ctx), maxPrizeYuan: MAX_PRIZE_FEN / 100,
        settings: Object.fromEntries(LOTTERY_SETTING_KEYS.map((k) => [k, settingValue(ctx, k)])),
        campaigns: campaigns.map(campaignAdmin), current: current ? campaignAdmin(current) : null,
        prizes: current ? prizesOf(ctx, current.id).map((p) => ({ id: p.id, ...toInput(p) })) : [],
        today: statsSince(ctx, bjDayStart()), month: statsSince(ctx, bjMonthStart()),
        budgets: { cashDayFen: fenSetting(ctx, "lottery_cash_budget_day_yuan"), cashMonthFen: fenSetting(ctx, "lottery_cash_budget_month_yuan"), couponMonthFen: fenSetting(ctx, "lottery_coupon_budget_month_yuan") },
        waitingApproval: (sq(ctx).query("SELECT COUNT(*) AS n FROM lottery_rewards WHERE needs_approval = 1 AND approved_at IS NULL AND status IN ('pending','awaiting_approval')").get() as { n: number }).n,
        openDebts: (sq(ctx).query("SELECT COUNT(*) AS n FROM lottery_rewards WHERE status = 'clawed_back' AND debt_fen > 0").get() as { n: number }).n,
        faqMissing: lotteryFaqMissing(ctx),
      };
    },
  }),

  /** 活动设置: a draft is fully editable; while running only the name, texts and a LATER end time; an ended one not at all. */
  adminLotterySaveCampaign: defineAction({
    request: z.object({ apiKey: z.string(), id: z.number().int().positive(), name: z.string().max(40), startsAt: z.number().nullable(), endsAt: z.number().nullable(), titleZh: z.string().max(60), titleEn: z.string().max(80).default(""), noteZh: z.string().max(2000).default(""), noteEn: z.string().max(3000).default("") }),
    response: okReason,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminLotterySaveCampaign", `campaign:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const c = campaignById(ctx, args.id);
      if (!c) return { ok: false, reason: "not_found: 没有这一期" };
      if (c.status === "ended") return { ok: false, reason: "ended: 这一期已经结束，不能再改" };
      if (args.startsAt && args.endsAt && args.endsAt <= args.startsAt) return { ok: false, reason: "dates_invalid: 结束时间要晚于开始时间" };
      if (c.status === "active") {
        if (args.startsAt !== c.starts_at) return { ok: false, reason: "locked: 活动进行中不能改开始时间" };
        if (c.ends_at !== null && (args.endsAt === null ? false : args.endsAt < c.ends_at)) return { ok: false, reason: "locked: 活动进行中只能延长结束时间，不能提前" };
        if (c.ends_at === null && args.endsAt !== null) return { ok: false, reason: "locked: 活动进行中只能延长结束时间，不能提前" };
      }
      sq(ctx).query("UPDATE lottery_campaigns SET name = ?, starts_at = ?, ends_at = ?, title_zh = ?, title_en = ?, note_zh = ?, note_en = ?, updated_at = ? WHERE id = ?").run(args.name.trim(), args.startsAt, args.endsAt, args.titleZh.trim(), args.titleEn.trim(), args.noteZh, args.noteEn, now(), c.id);
      await audit(ctx, auth.caller.operatorType, "lottery.campaign_saved", `campaign:${c.id}`, { status: c.status }, { ...auditCaller(auth.caller), before: campaignAdmin(c), after: campaignAdmin(campaignById(ctx, c.id)!) });
      return { ok: true, reason: "ok" };
    },
  }),

  /** 奖品和概率: a draft takes all 8 cells (合计 100%、最高奖 ≤ ¥50,000); a running one only MORE shares. */
  adminLotterySavePrizes: defineAction({
    request: z.object({ apiKey: z.string(), campaignId: z.number().int().positive(), prizes: z.array(prizeInputSchema).max(CELLS) }),
    response: okReason,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminLotterySavePrizes", `campaign:${args.campaignId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const c = campaignById(ctx, args.campaignId);
      if (!c) return { ok: false, reason: "not_found: 没有这一期" };
      if (c.status === "ended") return { ok: false, reason: "ended: 这一期已经结束，不能再改" };
      const why = validatePrizes(args.prizes);
      if (why) return { ok: false, reason: why };
      const old = prizesOf(ctx, c.id);
      if (c.status === "active") {
        const more = (o: number, n: number) => (o === 0 ? n === 0 : n === 0 || n >= o);
        for (const p of args.prizes) {
          const o = old.find((x) => x.cell === p.cell);
          if (!o) return { ok: false, reason: "locked: 活动进行中不能改奖品和概率" };
          const a = toInput(o);
          const same = a.kind === p.kind && a.faceFen === p.faceFen && a.minSpendFen === p.minSpendFen && a.couponDays === p.couponDays && a.oddsBp === p.oddsBp && a.needsApproval === p.needsApproval && a.grand === p.grand;
          if (!same) return { ok: false, reason: "locked: 活动进行中不能改奖品和概率；要改请「结束本期」再「开新一期」（只允许加份数、延长时间、改文案）" };
          if (!more(a.quotaDay, p.quotaDay) || !more(a.quotaWeek, p.quotaWeek) || !more(a.quotaMonth, p.quotaMonth)) return { ok: false, reason: "locked: 活动进行中份数只能加，不能减" };
        }
        tx(ctx, () => {
          for (const p of args.prizes) sq(ctx).query("UPDATE lottery_prizes SET name_zh = ?, name_en = ?, quota_day = ?, quota_week = ?, quota_month = ? WHERE campaign_id = ? AND cell = ?").run(p.nameZh.trim(), p.nameEn.trim(), p.quotaDay, p.quotaWeek, p.quotaMonth, c.id, p.cell);
        });
      } else {
        tx(ctx, () => {
          sq(ctx).query("DELETE FROM lottery_prizes WHERE campaign_id = ?").run(c.id);
          for (const p of args.prizes) {
            sq(ctx).query("INSERT INTO lottery_prizes (campaign_id, cell, name_zh, name_en, kind, face_fen, min_spend_fen, coupon_days, odds_bp, quota_day, quota_week, quota_month, needs_approval, grand) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
              .run(c.id, p.cell, p.nameZh.trim(), p.nameEn.trim(), p.kind, p.faceFen, p.kind === "coupon" ? p.minSpendFen : 0, p.kind === "coupon" ? p.couponDays : 0, p.oddsBp, p.quotaDay, p.quotaWeek, p.quotaMonth, p.needsApproval ? 1 : 0, p.grand ? 1 : 0);
          }
        });
      }
      await audit(ctx, auth.caller.operatorType, "lottery.prizes_saved", `campaign:${c.id}`, { status: c.status }, { ...auditCaller(auth.caller), before: old.map(toInput), after: args.prizes });
      return { ok: true, reason: "ok" };
    },
  }),

  /** 开始本期: the prize table is checked, its odds version and a rules snapshot are kept, and it is locked. */
  adminLotteryStartCampaign: defineAction({
    request: z.object({ apiKey: z.string(), id: z.number().int().positive() }),
    response: okReason,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminLotteryStartCampaign", `campaign:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const c = campaignById(ctx, args.id);
      if (!c || c.status !== "draft") return { ok: false, reason: "not_draft: 只有草稿可以开始" };
      if (sq(ctx).query("SELECT 1 FROM lottery_campaigns WHERE status = 'active' AND id != ?").get(c.id)) return { ok: false, reason: "one_active: 先结束进行中的那一期" };
      const ps = prizesOf(ctx, c.id).map(toInput);
      const why = validatePrizes(ps);
      if (why) return { ok: false, reason: why };
      const version = oddsVersion(ps);
      const snapshot = { at: now(), prizes: ps, rules: rulesOf(ctx), settings: Object.fromEntries(LOTTERY_SETTING_KEYS.map((k) => [k, settingValue(ctx, k)])), expectedValueFen: expectedValueFen(ps) };
      sq(ctx).query("UPDATE lottery_campaigns SET status = 'active', odds_version = ?, rules_snapshot_json = ?, activated_at = ?, updated_at = ? WHERE id = ? AND status = 'draft'").run(version, JSON.stringify(snapshot), now(), now(), c.id);
      await audit(ctx, auth.caller.operatorType, "lottery.campaign_started", `campaign:${c.id}`, { oddsVersion: version }, auditCaller(auth.caller));
      return { ok: true, reason: "ok" };
    },
  }),

  adminLotteryEndCampaign: defineAction({
    request: z.object({ apiKey: z.string(), id: z.number().int().positive() }),
    response: okReason,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminLotteryEndCampaign", `campaign:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (sq(ctx).query("UPDATE lottery_campaigns SET status = 'ended', ended_at = ?, updated_at = ? WHERE id = ? AND status = 'active'").run(now(), now(), args.id).changes !== 1) return { ok: false, reason: "not_active: 这一期不在进行中" };
      await audit(ctx, auth.caller.operatorType, "lottery.campaign_ended", `campaign:${args.id}`, {}, auditCaller(auth.caller));
      return { ok: true, reason: "ok" };
    },
  }),

  /** 开新一期: a draft that copies the latest prize table. */
  adminLotteryNewCampaign: defineAction({
    request: z.object({ apiKey: z.string(), name: z.string().max(40).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), id: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminLotteryNewCampaign");
      if (!auth.ok) return { ok: false, reason: auth.reason, id: 0 };
      if (sq(ctx).query("SELECT 1 FROM lottery_campaigns WHERE status = 'draft'").get()) return { ok: false, reason: "draft_exists: 已经有一个草稿，先改它或开始它", id: 0 };
      const last = sq(ctx).query("SELECT * FROM lottery_campaigns ORDER BY id DESC LIMIT 1").get() as CampaignRow | null;
      const id = tx(ctx, () => {
        const n = (sq(ctx).query("SELECT COUNT(*) AS n FROM lottery_campaigns").get() as { n: number }).n + 1;
        const ins = sq(ctx).query("INSERT INTO lottery_campaigns (name, status, starts_at, ends_at, title_zh, title_en, note_zh, note_en, odds_version, rules_snapshot_json, created_at, updated_at) VALUES (?, 'draft', NULL, NULL, ?, ?, ?, ?, '', '{}', ?, ?) RETURNING id")
          .get(args.name.trim() || `第 ${n} 期`, last?.title_zh ?? "付款抽好礼", last?.title_en ?? "Spin to win", last?.note_zh ?? "", last?.note_en ?? "", now(), now()) as { id: number };
        if (last) sq(ctx).query("INSERT INTO lottery_prizes (campaign_id, cell, name_zh, name_en, kind, face_fen, min_spend_fen, coupon_days, odds_bp, quota_day, quota_week, quota_month, needs_approval, grand) SELECT ?, cell, name_zh, name_en, kind, face_fen, min_spend_fen, coupon_days, odds_bp, quota_day, quota_week, quota_month, needs_approval, grand FROM lottery_prizes WHERE campaign_id = ?").run(ins.id, last.id);
        return ins.id;
      });
      await audit(ctx, auth.caller.operatorType, "lottery.campaign_created", `campaign:${id}`, { copiedFrom: last?.id ?? null }, auditCaller(auth.caller));
      return { ok: true, reason: "ok", id };
    },
  }),

  /** 模拟 1 万次: the distribution, the average value per spin and a month's cost (quotas and budgets applied). */
  adminLotterySimulate: defineAction({
    request: z.object({ apiKey: z.string(), campaignId: z.number().int().positive().optional(), prizes: z.array(prizeInputSchema).max(CELLS).optional(), paymentsPerDay: z.number().int().min(1).max(100000).default(50) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), perCell: z.array(z.object({ cell: z.number(), name: z.string(), oddsPct: z.number(), hits: z.number() })), avgValueFen: z.number(), avgCashFen: z.number(), avgCouponFen: z.number(), monthCashFen: z.number(), monthCouponFaceFen: z.number(), monthCostFen: z.number(), tooRich: z.boolean() }),
    async handler(ctx, args) {
      const empty = { perCell: [], avgValueFen: 0, avgCashFen: 0, avgCouponFen: 0, monthCashFen: 0, monthCouponFaceFen: 0, monthCostFen: 0, tooRich: false };
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminLotterySimulate");
      if (!auth.ok) return { ok: false, reason: auth.reason, ...empty };
      const ps = args.prizes ?? (args.campaignId ? prizesOf(ctx, args.campaignId).map(toInput) : []);
      const why = validatePrizes(ps);
      if (why) return { ok: false, reason: why, ...empty };
      return { ok: true, reason: "ok", ...simulate(ps, { paymentsPerDay: args.paymentsPerDay, cashBudgetDayFen: fenSetting(ctx, "lottery_cash_budget_day_yuan"), cashBudgetMonthFen: fenSetting(ctx, "lottery_cash_budget_month_yuan"), couponBudgetMonthFen: fenSetting(ctx, "lottery_coupon_budget_month_yuan"), minPaidFen: fenSetting(ctx, "lottery_min_paid_yuan") }) };
    },
  }),

  /** 抽奖记录 (emails masked; filter; CSV export). */
  adminLotteryDraws: defineAction({
    request: z.object({ apiKey: z.string(), outcome: z.enum(["", "won", "none", "downgraded"]).default(""), email: z.string().max(200).default(""), limit: z.number().int().min(1).max(5000).default(200), csv: z.boolean().default(false) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), rows: z.array(z.object({ id: z.number(), at: z.number(), email: z.string(), cell: z.number(), prize: z.string(), outcome: z.string(), downgrade: z.string(), roll: z.number(), oddsVersion: z.string(), campaignId: z.number(), rewardId: z.number().nullable(), rewardStatus: z.string() })), csv: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminLotteryDraws");
      if (!auth.ok) return { ok: false, reason: auth.reason, rows: [], csv: "" };
      const where: string[] = [], params: (string | number)[] = [];
      if (args.outcome) { where.push("d.outcome = ?"); params.push(args.outcome); }
      if (args.email.trim()) { where.push("d.email_norm = ?"); params.push(normEmail(args.email)); }
      const rows = (sq(ctx).query(`SELECT d.*, p.name_zh AS prize_name, r.id AS reward_id, r.status AS reward_status FROM lottery_draws d LEFT JOIN lottery_prizes p ON p.id = d.prize_id LEFT JOIN lottery_rewards r ON r.draw_id = d.id ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY d.id DESC LIMIT ?`).all(...params, args.limit) as (DrawRow & { prize_name: string | null; reward_id: number | null; reward_status: string | null })[])
        .map((d) => ({ id: d.id, at: d.created_at, email: maskEmail(d.email_norm), cell: d.cell, prize: d.prize_name ?? "", outcome: d.outcome, downgrade: BLOCK_TEXT[d.downgrade_reason] ?? d.downgrade_reason, roll: d.roll, oddsVersion: d.odds_version, campaignId: d.campaign_id, rewardId: d.reward_id, rewardStatus: d.reward_status ? REWARD_STATUS_TEXT[d.reward_status as RewardStatus] ?? d.reward_status : "" }));
      const cell = (s: unknown) => `"${String(s ?? "").replace(/"/g, '""')}"`;
      const csv = args.csv ? ["时间,邮箱,格子,奖品,结果,落空原因,随机数,概率版本,期,奖品状态", ...rows.map((r) => [new Date(r.at + BJ).toISOString().slice(0, 19).replace("T", " "), r.email, r.cell + 1, r.prize, r.outcome, r.downgrade, r.roll, r.oddsVersion, r.campaignId, r.rewardStatus].map(cell).join(","))].join("\n") : "";
      return { ok: true, reason: "ok", rows, csv };
    },
  }),

  /** 中奖和发放. */
  adminLotteryRewards: defineAction({
    request: z.object({ apiKey: z.string(), status: z.string().max(30).default(""), limit: z.number().int().min(1).max(1000).default(300) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), rows: z.array(z.object({ id: z.number(), at: z.number(), email: z.string(), kind: z.string(), name: z.string(), faceFen: z.number(), swappedFromFen: z.number().nullable(), status: z.string(), statusText: z.string(), needsApproval: z.boolean(), approvalReason: z.string(), approvedBy: z.string(), couponCode: z.string(), couponUsed: z.boolean(), payableState: z.string(), debtFen: z.number(), paymentId: z.string(), claimDeadline: z.number().nullable(), note: z.string() })) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminLotteryRewards");
      if (!auth.ok) return { ok: false, reason: auth.reason, rows: [] };
      const list = (args.status === "approval"
        ? sq(ctx).query("SELECT * FROM lottery_rewards WHERE needs_approval = 1 AND approved_at IS NULL AND status IN ('pending','awaiting_approval') ORDER BY id DESC LIMIT ?").all(args.limit)
        : args.status ? sq(ctx).query("SELECT * FROM lottery_rewards WHERE status = ? ORDER BY id DESC LIMIT ?").all(args.status, args.limit)
          : sq(ctx).query("SELECT * FROM lottery_rewards ORDER BY id DESC LIMIT ?").all(args.limit)) as RewardRow[];
      return {
        ok: true, reason: "ok",
        rows: list.map((r) => ({
          id: r.id, at: r.created_at, email: maskEmail(r.email_norm), kind: r.kind, name: r.name_zh, faceFen: r.face_fen, swappedFromFen: r.swapped_from_fen, status: r.status, statusText: REWARD_STATUS_TEXT[r.status],
          needsApproval: r.needs_approval === 1 && !r.approved_at, approvalReason: r.approval_reason, approvedBy: r.approved_by, couponCode: couponRow(ctx, r.coupon_id)?.code ?? "", couponUsed: couponUsed(ctx, r.coupon_id),
          payableState: r.payable_id ? (sq(ctx).query("SELECT state FROM payables WHERE id = ?").get(r.payable_id) as { state: string } | null)?.state ?? "" : "", debtFen: r.debt_fen, paymentId: r.payment_id, claimDeadline: r.claim_deadline, note: r.note,
        })),
      };
    },
  }),

  /** 确认 / 作废 a prize (作废 needs a reason). */
  adminLotteryDecide: defineAction({
    request: z.object({ apiKey: z.string(), rewardId: z.number().int().positive(), decision: z.enum(["approve", "void"]), reason: z.string().max(200).default("") }),
    response: okReason,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminLotteryDecide", `reward:${args.rewardId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const r = rewardById(ctx, args.rewardId);
      if (!r) return { ok: false, reason: "not_found: 没有这个奖品" };
      const by = auth.caller.operatorId || "owner";
      if (args.decision === "approve") {
        if (r.needs_approval !== 1 || r.approved_at) return { ok: false, reason: "no_approval_needed: 这个奖品不需要确认" };
        if (r.status !== "pending" && r.status !== "awaiting_approval") return { ok: false, reason: "not_waiting: 这个奖品不在等待确认" };
        tx(ctx, () => {
          sq(ctx).query("UPDATE lottery_rewards SET approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?").run(by, now(), now(), r.id);
          sq(ctx).query("UPDATE lottery_rewards SET status = 'claimable', claim_deadline = ?, updated_at = ? WHERE id = ? AND status = 'awaiting_approval'").run(now() + Math.max(1, num(ctx, "lottery_claim_days")) * DAY, now(), r.id);
        });
      } else {
        if (!args.reason.trim()) return { ok: false, reason: "reason_required: 作废要写原因" };
        if (!["pending", "available", "awaiting_approval", "claimable"].includes(r.status)) return { ok: false, reason: "not_voidable: 已领取 / 已打款的奖品不能在这里作废（退款时会自动扣回）" };
        await voidReward(ctx, r, `后台作废：${args.reason.trim()}`);
      }
      resolveTodo(ctx, "lottery_approval", `reward:${r.id}`);
      await audit(ctx, auth.caller.operatorType, args.decision === "approve" ? "lottery.approved" : "lottery.voided", `reward:${r.id}`, { reason: args.reason, faceFen: r.face_fen }, { ...auditCaller(auth.caller), before: { status: r.status }, after: { status: rewardById(ctx, r.id)?.status } });
      return { ok: true, reason: "ok" };
    },
  }),

  adminLotterySettleDebt: defineAction({
    request: z.object({ apiKey: z.string(), rewardId: z.number().int().positive(), note: z.string().max(200).default("") }),
    response: okReason,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminLotterySettleDebt", `reward:${args.rewardId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const r = rewardById(ctx, args.rewardId);
      if (!r || r.status !== "clawed_back" || r.debt_fen <= 0) return { ok: false, reason: "no_debt: 这个奖品没有待扣回的钱" };
      tx(ctx, () => {
        const rows = sq(ctx).query("SELECT id, cny_fen FROM payables WHERE payee_kind = 'lottery' AND payee_id = ? AND source_kind = 'lottery_reward' AND source_id = ? AND kind IN ('debt','clawback') AND state = 'settleable'").all(String(r.player_id), String(r.id)) as { id: number; cny_fen: number }[];
        const owed = -rows.reduce((t, x) => t + x.cny_fen, 0);
        const ids = rows.map((x) => x.id);
        if (owed > 0) ids.push(payableAdd(ctx, { payeeKind: "lottery", payeeId: r.player_id, kind: "clawback", sourceKind: "lottery_reward", sourceId: String(r.id), cnyFen: owed, state: "settleable", note: `已从退款扣除${args.note.trim() ? `：${args.note.trim()}` : ""}` }));
        for (const id of ids) sq(ctx).query("UPDATE payables SET state = 'paid', settlement_id = 'LOTTERY-REFUND-OFFSET', state_at = ? WHERE id = ?").run(now(), id);
        sq(ctx).query("UPDATE lottery_rewards SET debt_fen = 0, note = ?, updated_at = ? WHERE id = ?").run(`已从退款扣除 ¥${yuan(r.debt_fen)}`, now(), r.id);
      });
      resolveTodo(ctx, "lottery_clawback", `reward:${r.id}`);
      await audit(ctx, auth.caller.operatorType, "lottery.debt_settled", `reward:${r.id}`, { debtFen: r.debt_fen, note: args.note }, auditCaller(auth.caller));
      return { ok: true, reason: "ok" };
    },
  }),

  adminLotteryAddFaq: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), added: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminLotteryAddFaq");
      if (!auth.ok) return { ok: false, reason: auth.reason, added: 0 };
      const added = addLotteryFaq(ctx);
      await audit(ctx, auth.caller.operatorType, "lottery.faq_added", "ai_faq", { added }, auditCaller(auth.caller));
      return { ok: true, reason: "ok", added };
    },
  }),
};
