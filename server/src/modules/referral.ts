// 推广员（推广链接和提成）· L6 (2026-10-27).
// Change log in plain Chinese: docs/refactor/phase5-referral.md.
//
// Everything is behind `referral_enabled` (default 0): while it is off, no
// promoter action answers, no click is recorded, nothing is attributed or accrued
// (refunds still take back what was booked before).
//
// How a commission happens (the foundation does the bookkeeping):
//   1. a visitor opens /r/<5 位编号> on the MAIN site → recordPromoterClick gives a
//      click token (30 days); the browser keeps only the latest click (agent or promoter);
//   2. at checkout the browser sends `promoterToken`; server.ts keeps it in the
//      request's site clue (core/site.ts) and every sub-order created in that request
//      is offered to onCreated (core/site.ts onSubOrderCreated): main site only, no
//      agent on the sub-order (an agent always wins), token valid, promoter active →
//      a referral_attributions row with the rate of that moment (self-referral → excluded);
//   3. "paid" event → a payable (payee promoter, kind referral) in state pending (待生效);
//      risk score ≥ referral_risk_block_score or self-referral → nothing;
//   4. "delivered" event → the ledger starts the cooling-off (referral_cooling_days = 7,
//      ledgers.registerCoolingDays); a sub-order that was held by risk / confirm / manual
//      is excluded (its row is reversed); the jobs tick moves it to settleable when due;
//   5. the weekly payout list (core/payouts.ts) lists settleable money ≥ ¥50, at most
// ¥2,000 per promoter per week, first
//   6. "refunded" event → the refund pipeline already added the reverse row; a commission
//      already paid comes back out of the next payout (or becomes a debt).
// Login: email + password + TOTP through auth.ts (identity "promoter"); the payout
// account changes through the 24 h delayed-change module.
import { createHash, randomBytes, randomInt } from "node:crypto";
import { audit, checkScope, sendTemplateMail, verifyTurnstileToken } from "../actions";
import { sessionPromoterId, stepUp } from "../auth";
import { emit as emitAlert } from "../core/alerts";
import { auditRow, now, settingRaw, sq, tx } from "../core/db";
import { on as onEvent, type SubOrderRef } from "../core/events";
import { accountIdFor, attachIdentity, identityConflict, normEmail, samePerson } from "../core/identity";
import { activeAccount, pendingChanges, requestReceivingAccount, type ReceivingKind } from "../core/delayed_change";
import { payableAdd, payableReverseOne, payablesDelivered, registerCoolingDays } from "../core/ledgers";
import { buildWeeklyPayout, confirmOverCap, markLinePaid, payoutLines, payoutLinesOf, payoutRuns, payoutSettlementId, payoutWeekKey, registerPayoutKind, withdrawFromPayout } from "../core/payouts";
import { siteBase } from "../core/brand";
import { currentSite, onSubOrderCreated } from "../core/site";
import { settingValue } from "../core/settings_registry";
import { defineAction, z, type Ctx } from "../space-sdk";
import { moreMenu } from "../core/menu_path";

// ---------------------------------------------------------------------------
// Settings and small helpers
// ---------------------------------------------------------------------------
export const BUSY = "too_frequent: 操作频繁，请稍后再试";
const NOT_ENABLED = "not_enabled: 推广员功能还没开放";
const SIGNUP_CODE_MINUTES = 10;

export function referralEnabled(ctx: Ctx): boolean {
  return settingRaw(ctx, "referral_enabled", "0").trim() === "1";
}
function numSetting(ctx: Ctx, key: string): number {
  const n = Number(settingValue(ctx, key));
  return Number.isFinite(n) ? n : 0;
}
export type Category = "card_code" | "gpt" | "open_card" | "recharge";
const RATE_KEY: Record<Category, string> = { card_code: "referral_rate_card_code", gpt: "referral_rate_gpt", open_card: "referral_rate_open_card", recharge: "referral_rate_recharge" };
export const CATEGORY_LABEL: Record<Category, string> = { card_code: "卡密", gpt: "GPT 代充", open_card: "开卡", recharge: "充值" };
/** The current rate of a category in basis points (5% = 500). */
export function rateBpFor(ctx: Ctx, cat: Category): number {
  return Math.max(0, Math.min(5000, Math.round(numSetting(ctx, RATE_KEY[cat]) * 100)));
}
function rules(ctx: Ctx) {
  return {
    coolingDays: numSetting(ctx, "referral_cooling_days"),
    attributionDays: Math.max(1, numSetting(ctx, "referral_attribution_days") || 30),
    payoutMinYuan: numSetting(ctx, "referral_payout_min_yuan"),
    weeklyCapYuan: numSetting(ctx, "referral_weekly_cap_yuan"),
  };
}
function ratesPct(ctx: Ctx): Record<Category, number> {
  return { card_code: rateBpFor(ctx, "card_code") / 100, gpt: rateBpFor(ctx, "gpt") / 100, open_card: rateBpFor(ctx, "open_card") / 100, recharge: rateBpFor(ctx, "recharge") / 100 };
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const promoterLink = (code: string) => `${siteBase()}/r/${code}`;
const maskRef = (id: string) => (id.length > 9 ? `${id.slice(0, 6)}****${id.slice(-3)}` : id.replace(/.(?=.{2})/g, "*"));
const maskAccount = (s: string) => (s.length > 8 ? `${s.slice(0, 3)}****${s.slice(-4)}` : s.replace(/.(?=.{2})/g, "•"));
const fen2yuan = (f: number) => Math.round(f) / 100;

// ---------------------------------------------------------------------------
// Promoters
// ---------------------------------------------------------------------------
export type PromoterRow = {
  id: number; code: string; email: string; email_norm: string; name: string; status: "active" | "frozen"; lang: string; created_via: string;
  signup_ip: string; signup_device: string; consent_json: string; consent_at: number | null; consent_ip: string; clicks: number;
  frozen_reason: string; frozen_at: number | null; note: string; created_at: number; updated_at: number;
};
export function promoterById(ctx: Ctx, id: number | string): PromoterRow | null {
  return sq(ctx).query("SELECT * FROM promoters WHERE id = ?").get(Number(id)) as PromoterRow | null;
}
function promoterByCode(ctx: Ctx, code: string): PromoterRow | null {
  return sq(ctx).query("SELECT * FROM promoters WHERE code = ?").get(code.trim().toUpperCase()) as PromoterRow | null;
}
function promoterByEmail(ctx: Ctx, email: string): PromoterRow | null {
  return sq(ctx).query("SELECT * FROM promoters WHERE email_norm = ?").get(normEmail(email)) as PromoterRow | null;
}
function hasPassword(ctx: Ctx, id: number): boolean {
  const r = sq(ctx).query("SELECT password_hash FROM auth_credentials WHERE identity_kind = 'promoter' AND identity_id = ?").get(String(id)) as { password_hash: string } | null;
  return !!r?.password_hash;
}
// 5 letters / digits, at least one letter (agent codes are 3 digits); no 0 O 1 I
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const PROMOTER_CODE_RE = /^[A-Z0-9]{5}$/;
function newPromoterCode(ctx: Ctx): string {
  for (let i = 0; i < 200; i++) {
    let c = "";
    for (let j = 0; j < 5; j++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    if (!/[A-Z]/.test(c)) continue;
    if (!sq(ctx).query("SELECT 1 FROM promoters WHERE code = ?").get(c)) return c;
  }
  throw new Error("promoter_code_exhausted");
}
/** The email is an agent's (approved or waiting): agents cannot also be promoters (core/identity EXCLUSIVE). */
export function isAgentEmail(ctx: Ctx, email: string): boolean {
  const em = normEmail(email);
  if (!em) return false;
  if (sq(ctx).query("SELECT 1 FROM agents WHERE lower(trim(email)) = ? AND status != 'rejected' LIMIT 1").get(em)) return true;
  const acc = accountIdFor(ctx, em, false);
  return acc !== null && identityConflict(ctx, acc, "promoter") !== "";
}
/** IPs the promoter used: sign-up and logins of the last 90 days (for the self-referral check). */
function promoterIps(ctx: Ctx, p: PromoterRow): string[] {
  const ips = new Set<string>();
  if (p.signup_ip) ips.add(p.signup_ip);
  try {
    for (const r of sq(ctx).query("SELECT DISTINCT ip_summary FROM sessions WHERE identity_kind = 'promoter' AND identity_id = ? AND created_at > ?").all(String(p.id), now() - 90 * 86400_000) as { ip_summary: string }[]) {
      if (r.ip_summary) ips.add(r.ip_summary);
    }
  } catch { /* no sessions table on a bare DB */ }
  return [...ips];
}
/** "" when the buyer is not the promoter; else which clue matched (email / account / device / ip). */
export function selfReferralReason(ctx: Ctx, p: PromoterRow, buyer: { email: string; ip: string; device: string }): string {
  const byEmail = samePerson(ctx, { email: p.email, device: p.signup_device }, { email: buyer.email, device: buyer.device });
  if (byEmail.same) return `self_${byEmail.by[0]}`;
  for (const ip of promoterIps(ctx, p)) if (samePerson(ctx, { ip }, { ip: buyer.ip }).same) return "self_ip";
  return "";
}

// ---------------------------------------------------------------------------
// Sign-up limits: each device or IP opens once; repeat attempts all get BUSY
// ---------------------------------------------------------------------------
/** "" when this sign-up may go on; else the real reason (logged, never shown: the customer sees BUSY). */
export function signupRefusal(ctx: Ctx, o: { email: string; ip: string; device: string }): string {
  const em = normEmail(o.email);
  const existing = promoterByEmail(ctx, em);
  // a promoter the admin opened by hand claims the account here (sets the password); shared IPs are fine then
  if (existing && existing.created_via === "admin" && !hasPassword(ctx, existing.id)) return "";
  if (existing) return "email_taken";
  if (isAgentEmail(ctx, em)) return "agent";
  if (o.ip && sq(ctx).query("SELECT 1 FROM promoters WHERE signup_ip = ? LIMIT 1").get(o.ip)) return "ip_used";
  if (o.device && sq(ctx).query("SELECT 1 FROM promoters WHERE signup_device = ? LIMIT 1").get(o.device)) return "device_used";
  if (o.ip) {
    const limit = Math.max(1, numSetting(ctx, "referral_signup_ip_hourly") || 5);
    const n = (sq(ctx).query("SELECT COUNT(*) AS n FROM promoter_signup_attempts WHERE ip = ? AND created_at > ?").get(o.ip, now() - 3600_000) as { n: number }).n;
    if (n >= limit) return "ip_hourly";
  }
  return "";
}
function noteAttempt(ctx: Ctx, o: { ip: string; device: string; email: string; step: string; outcome: string }): void {
  sq(ctx).query("INSERT INTO promoter_signup_attempts (ip, device, email_norm, step, outcome, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(o.ip.slice(0, 64), o.device.slice(0, 120), normEmail(o.email).slice(0, 200), o.step, o.outcome, now());
}
async function turnstileRefusal(ctx: Ctx, token: string | undefined): Promise<string> {
  const r = await verifyTurnstileToken(ctx, token);
  if (r === "ok") return "";
  if (r === "skip") return process.env.SA_FAIL_CLOSED === "1" ? "turnstile_not_configured: 人机验证还没配置好，请稍后再试" : "";
  return "turnstile_failed: 请完成人机验证";
}

// ---------------------------------------------------------------------------
// Attribution (a sub-order is created)
// ---------------------------------------------------------------------------
type SubFacts = { email: string; siteId: string; agentId: number | null; riskScore: number; category: Category; ip: string; device: string; baseFen: number };
const TABLE: Record<string, string> = { order: "orders", card_application: "card_applications", card_recharge: "card_recharges", gpt: "gpt_subscriptions" };
function subFacts(ctx: Ctx, ref: { kind: string; id: string }): SubFacts | null {
  const db = sq(ctx);
  const item = db.query("SELECT amount_fen FROM payment_items WHERE ref_kind = ? AND ref_id = ?").get(ref.kind, ref.id) as { amount_fen: number } | null;
  if (ref.kind === "order") {
    const o = db.query("SELECT o.email, o.site_id, o.agent_id, o.risk_score, o.ip, o.device_code, o.payable_yuan, s.commission_stream FROM orders o LEFT JOIN specs s ON s.id = o.spec_id WHERE o.id = ?").get(ref.id) as { email: string; site_id: string; agent_id: number | null; risk_score: number | null; ip: string | null; device_code: string | null; payable_yuan: number; commission_stream: string | null } | null;
    if (!o) return null;
    return { email: o.email, siteId: o.site_id || "main", agentId: o.agent_id ?? null, riskScore: Number(o.risk_score ?? 0), category: o.commission_stream === "gpt_topup" ? "gpt" : "card_code", ip: o.ip ?? "", device: o.device_code ?? "", baseFen: item?.amount_fen ?? Math.round(Number(o.payable_yuan) * 100) };
  }
  const table = TABLE[ref.kind];
  if (!table) return null;
  const r = db.query(`SELECT email, site_id, agent_id, due_yuan FROM ${table} WHERE id = ?`).get(ref.id) as { email: string; site_id: string; agent_id: number | null; due_yuan: string } | null;
  if (!r) return null;
  const category: Category = ref.kind === "card_application" ? "open_card" : ref.kind === "card_recharge" ? "recharge" : "gpt";
  return { email: r.email, siteId: r.site_id || "main", agentId: r.agent_id ?? null, riskScore: 0, category, ip: "", device: "", baseFen: item?.amount_fen ?? Math.round(Number(r.due_yuan || 0) * 100) };
}
type ClickRow = { id: number; promoter_id: number; created_at: number; expires_at: number };
function clickByToken(ctx: Ctx, token: string): ClickRow | null {
  const t = token.trim();
  if (!t || t.length > 120) return null;
  return sq(ctx).query("SELECT id, promoter_id, created_at, expires_at FROM promoter_clicks WHERE token_hash = ?").get(sha(t)) as ClickRow | null;
}

export type AttributionRow = { ref_kind: string; ref_id: string; promoter_id: number; click_id: number; category: Category; rate_bp: number; base_fen: number | null; commission_fen: number; status: "attributed" | "accrued" | "excluded" | "reversed"; reason: string; payable_id: number | null; email_norm: string; ip: string; device: string; created_at: number; updated_at: number };
function attribution(ctx: Ctx, ref: { kind: string; id: string }): AttributionRow | null {
  return sq(ctx).query("SELECT * FROM referral_attributions WHERE ref_kind = ? AND ref_id = ?").get(ref.kind, ref.id) as AttributionRow | null;
}

/**
 * A sub-order was just created in this request. Main site only; an agent on the
 * sub-order (their domain or their /r/ link) always wins; the click must be valid
 * and the promoter active. Returns why it was not attributed ("" = attributed).
 */
export function attributeSubOrder(ctx: Ctx, ref: { kind: SubOrderRef["kind"]; id: string }): string {
  if (!referralEnabled(ctx)) return "disabled";
  const site = currentSite();
  const token = site.clue?.promoterToken ?? "";
  if (!token) return "no_token";
  if (site.agentId !== null) return "agent_site";
  const sub = subFacts(ctx, ref);
  if (!sub) return "no_sub_order";
  if (sub.siteId !== "main" || sub.agentId) return "agent_order";
  const click = clickByToken(ctx, token);
  if (!click) return "bad_token";
  if (click.expires_at < now()) return "click_expired";
  const p = promoterById(ctx, click.promoter_id);
  if (!p || p.status !== "active") return "promoter_inactive";
  if (isAgentEmail(ctx, p.email)) return "promoter_is_agent";
  const buyer = { email: sub.email, ip: sub.ip || site.clue?.ip || "", device: sub.device || site.clue?.device || "" };
  const self = selfReferralReason(ctx, p, buyer);
  const r = sq(ctx).query(`INSERT OR IGNORE INTO referral_attributions (ref_kind, ref_id, promoter_id, click_id, category, rate_bp, base_fen, commission_fen, status, reason, payable_id, email_norm, ip, device, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, NULL, ?, ?, ?, ?, ?)`)
    .run(ref.kind, ref.id, p.id, click.id, sub.category, rateBpFor(ctx, sub.category), self ? "excluded" : "attributed", self, normEmail(buyer.email), buyer.ip.slice(0, 64), buyer.device.slice(0, 120), now(), now());
  if (r.changes === 1) auditRow(ctx, "system", "referral.attributed", `${ref.kind}:${ref.id}`, { promoterId: p.id, clickId: click.id, category: sub.category, excluded: self }, { operatorType: "system" });
  return self;
}
onSubOrderCreated("referral", (ctx, ref) => { attributeSubOrder(ctx, ref); });

// ---------------------------------------------------------------------------
// Accrual (paid / delivered / refunded events)
// ---------------------------------------------------------------------------
const HOLD_SOURCES_EXCLUDED = ["risk", "confirm", "manual"];
function riskOrHoldReason(ctx: Ctx, ref: { kind: string; id: string }, sub: SubFacts | null): string {
  const block = numSetting(ctx, "referral_risk_block_score") || 30;
  if (sub && sub.riskScore >= block) return "risk_score";
  const held = sq(ctx).query(`SELECT 1 FROM order_holds WHERE ref_kind = ? AND ref_id = ? AND source IN (${HOLD_SOURCES_EXCLUDED.map(() => "?").join(",")}) LIMIT 1`).get(ref.kind, ref.id, ...HOLD_SOURCES_EXCLUDED);
  return held ? "held" : "";
}
function exclude(ctx: Ctx, a: AttributionRow, reason: string, baseFen?: number): void {
  sq(ctx).query("UPDATE referral_attributions SET status = 'excluded', reason = ?, base_fen = COALESCE(?, base_fen), updated_at = ? WHERE ref_kind = ? AND ref_id = ?").run(reason, baseFen ?? null, now(), a.ref_kind, a.ref_id);
  auditRow(ctx, "system", "referral.excluded", `${a.ref_kind}:${a.ref_id}`, { promoterId: a.promoter_id, reason }, { operatorType: "system" });
}

/** The sub-order was paid: book the commission as pending (待生效). Idempotent. */
export async function accrueOnPaid(ctx: Ctx, ref: { kind: string; id: string }): Promise<void> {
  if (!referralEnabled(ctx)) return;
  const a = attribution(ctx, ref);
  if (!a || a.status !== "attributed") return;
  const sub = subFacts(ctx, ref);
  const p = promoterById(ctx, a.promoter_id);
  const baseFen = Math.max(0, sub?.baseFen ?? 0);
  const why = !sub || !p ? "no_sub_order"
    : selfReferralReason(ctx, p, { email: sub.email, ip: a.ip, device: a.device }) || riskOrHoldReason(ctx, ref, sub)
      || (a.rate_bp <= 0 ? "rate_zero" : "") || (Math.floor((baseFen * a.rate_bp) / 10000) <= 0 ? "amount_zero" : "");
  if (why) { exclude(ctx, a, why, baseFen); return; }
  const fen = Math.floor((baseFen * a.rate_bp) / 10000);
  const booked = tx(ctx, () => {
    if (sq(ctx).query("UPDATE referral_attributions SET status = 'accrued', base_fen = ?, commission_fen = ?, updated_at = ? WHERE ref_kind = ? AND ref_id = ? AND status = 'attributed'").run(baseFen, fen, now(), ref.kind, ref.id).changes !== 1) return false;
    const pid = payableAdd(ctx, { payeeKind: "promoter", payeeId: a.promoter_id, kind: "referral", sourceKind: ref.kind, sourceId: ref.id, cnyFen: fen, state: "pending", note: `${CATEGORY_LABEL[a.category]} ${a.rate_bp / 100}%` });
    sq(ctx).query("UPDATE referral_attributions SET payable_id = ? WHERE ref_kind = ? AND ref_id = ?").run(pid, ref.kind, ref.id);
    return true;
  });
  if (!booked) return;
  auditRow(ctx, "system", "referral.accrued", `${ref.kind}:${ref.id}`, { promoterId: a.promoter_id, baseFen, rateBp: a.rate_bp, commissionFen: fen }, { operatorType: "system" });
  await checkAnomaly(ctx, a);
}

/** Delivered: start the cooling-off, or drop the commission of a sub-order that was held. */
export async function onDelivered(ctx: Ctx, ref: { kind: string; id: string }): Promise<void> {
  let a = attribution(ctx, ref);
  if (!a) return;
  if (a.status === "attributed") { await accrueOnPaid(ctx, ref); a = attribution(ctx, ref); }
  if (!a || a.status !== "accrued") return;
  const why = riskOrHoldReason(ctx, ref, subFacts(ctx, ref));
  if (why) {
    if (a.payable_id) payableReverseOne(ctx, a.payable_id, `referral excluded: ${why}`);
    exclude(ctx, a, why);
    return;
  }
  payablesDelivered(ctx, ref.kind, ref.id); // idempotent: the "payables" subscriber usually did it already
}

/** Refunded: the refund pipeline added the reverse rows; mark the attribution (and reverse it if a path skipped the pipeline). */
export function onRefunded(ctx: Ctx, ref: { kind: string; id: string }, reason: string): void {
  const a = attribution(ctx, ref);
  if (!a || a.status === "reversed") return;
  if (a.payable_id) payableReverseOne(ctx, a.payable_id, `refund: ${reason}`);
  const wasPaid = a.payable_id ? (sq(ctx).query("SELECT state FROM payables WHERE id = ?").get(a.payable_id) as { state: string } | null)?.state === "paid" : false;
  sq(ctx).query("UPDATE referral_attributions SET status = 'reversed', reason = ?, updated_at = ? WHERE ref_kind = ? AND ref_id = ?").run(a.status === "excluded" ? a.reason : "refunded", now(), ref.kind, ref.id);
  auditRow(ctx, "system", wasPaid ? "referral.clawback" : "referral.reversed", `${ref.kind}:${ref.id}`, { promoterId: a.promoter_id, commissionFen: a.commission_fen, reason }, { operatorType: "system" });
}

onEvent("paid", "referral", async (ctx, p) => { if (p.ref) await accrueOnPaid(ctx, p.ref); });
// delivered: a commission booked before the switch went off is still checked (held → dropped); a new one is only booked while on
onEvent("delivered", "referral", async (ctx, p) => { if (p.ref) await onDelivered(ctx, p.ref); });
onEvent("refunded", "referral", (ctx, p) => { if (p.ref) onRefunded(ctx, p.ref, String(p.reason ?? "")); });
registerCoolingDays("promoter", "referral_cooling_days", "7");

/** 异常提醒: many of one promoter's orders from one IP in 24 h, or an odd click → order rate. */
async function checkAnomaly(ctx: Ctx, a: AttributionRow): Promise<void> {
  try {
    const since = now() - 86400_000;
    const sameIp = Math.max(2, numSetting(ctx, "referral_alert_same_ip") || 5);
    if (a.ip) {
      const n = (sq(ctx).query("SELECT COUNT(*) AS n FROM referral_attributions WHERE promoter_id = ? AND ip = ? AND created_at > ? AND status IN ('accrued','attributed')").get(a.promoter_id, a.ip, since) as { n: number }).n;
      if (n >= sameIp) {
        const body = `推广员 #${a.promoter_id} 24 小时内有 ${n} 单来自同一个 IP（${a.ip}）。可能是自己刷单，请到后台「${moreMenu("营销 › 推广员")}」看一下，必要时停用。`;
        await emitAlert(ctx, `referral_anomaly_ip_${a.promoter_id}`, { subject: `【AI基地】推广员订单异常：同一 IP ${n} 单`, body, todo: { title: `推广员 #${a.promoter_id} 同 IP 多单`, detail: body } });
      }
    }
    const orders = (sq(ctx).query("SELECT COUNT(*) AS n FROM referral_attributions WHERE promoter_id = ? AND created_at > ? AND status IN ('accrued','attributed')").get(a.promoter_id, since) as { n: number }).n;
    const clicks = (sq(ctx).query("SELECT COUNT(*) AS n FROM promoter_clicks WHERE promoter_id = ? AND created_at > ?").get(a.promoter_id, since) as { n: number }).n;
    if (orders >= 10 && orders > clicks * 0.8) {
      const body = `推广员 #${a.promoter_id} 24 小时内 ${clicks} 次点击带来 ${orders} 单，下单率异常高（正常远低于一半）。请到后台看一下这些订单是不是同一批人。`;
      await emitAlert(ctx, `referral_anomaly_rate_${a.promoter_id}`, { subject: "【AI基地】推广员订单异常：下单率过高", body, todo: { title: `推广员 #${a.promoter_id} 下单率异常`, detail: body } });
    }
  } catch (e) {
    console.error("[referral] anomaly check failed:", e);
  }
}

// ---------------------------------------------------------------------------
// The weekly payout list (core/payouts.ts) and money views
// ---------------------------------------------------------------------------
registerPayoutKind({
  payeeKind: "promoter",
  label: "推广员",
  accountPurpose: "payout",
  minFen: (ctx) => Math.round(numSetting(ctx, "referral_payout_min_yuan") * 100),
  weeklyCapFen: (ctx) => Math.round(numSetting(ctx, "referral_weekly_cap_yuan") * 100),
  blocked: (ctx, id) => {
    const p = promoterById(ctx, id);
    if (!p) return "not_found: 推广员不存在";
    if (p.status === "frozen") return "frozen: 推广员已停用，提成冻结";
    if (isAgentEmail(ctx, p.email)) return "promoter_is_agent: 这个邮箱现在是合作伙伴，不能再拿推广提成";
    return "";
  },
  describe: (ctx, id) => {
    const p = promoterById(ctx, id);
    return { name: p ? `${p.name || p.email}（${p.code}）` : `推广员 #${id}`, email: p?.email ?? "" };
  },
  onPaid: async (ctx, line) => {
    const p = promoterById(ctx, line.payeeId);
    if (!p) return;
    await sendTemplateMail(ctx, "referral_payout_paid", p.email, { amount: fen2yuan(line.cnyFen).toFixed(2), week: line.weekKey, account: maskAccount(line.account) }, line.settlementId, { lang: p.lang === "en" ? "en" : "zh", buttonUrl: `${siteBase()}/#/promoter` });
  },
});

type MoneyBuckets = { pendingFen: number; coolingFen: number; settleableFen: number; inPayoutFen: number; paidFen: number };
function bucketsOf(ctx: Ctx, promoterId: number): MoneyBuckets {
  const rows = sq(ctx).query("SELECT state, COALESCE(SUM(cny_fen),0) AS f FROM payables WHERE payee_kind = 'promoter' AND payee_id = ? GROUP BY state").all(String(promoterId)) as { state: string; f: number }[];
  const by = (s: string) => Number(rows.find((r) => r.state === s)?.f ?? 0);
  return { pendingFen: by("pending"), coolingFen: by("cooling_off"), settleableFen: by("settleable"), inPayoutFen: by("in_settlement"), paidFen: by("paid") };
}
/** What the promoter (and the admin) sees for one attributed sub-order. */
function displayState(ctx: Ctx, a: AttributionRow): string {
  if (a.status === "reversed") return "已退款";
  if (a.status === "excluded") return "不计提成";
  if (a.status === "attributed") {
    const st = (sq(ctx).query(`SELECT status FROM ${TABLE[a.ref_kind] ?? "orders"} WHERE id = ?`).get(a.ref_id) as { status: string } | null)?.status ?? "";
    return st === "已取消" || st === "已作废" ? "已取消" : "待付款";
  }
  const p = a.payable_id ? (sq(ctx).query("SELECT state FROM payables WHERE id = ?").get(a.payable_id) as { state: string } | null) : null;
  return ({ pending: "待生效", cooling_off: "冷静期", settleable: "可结算", in_settlement: "打款中", paid: "已打款" } as Record<string, string>)[p?.state ?? ""] ?? "待生效";
}
const EXCLUDE_TEXT: Record<string, string> = {
  self_email: "自己的订单", self_account: "自己的订单", self_device: "自己的设备下单", self_ip: "自己的网络下单",
  risk_score: "风险分较高", held: "被风控暂缓过", rate_zero: "这类商品比例为 0", amount_zero: "金额太小", no_sub_order: "订单不存在", refunded: "已退款",
};
const excludeText = (r: string) => EXCLUDE_TEXT[r] ?? (r ? r : "");

// ---------------------------------------------------------------------------
// AI 客服问答 (added by the admin with one click when the program opens, so the
// FAQ never talks about promoters while the switch is off)
// ---------------------------------------------------------------------------
export const REFERRAL_FAQ: { q: string; a: string; qe: string; ae: string }[] = [
  { q: "怎么成为推广员？", a: "在网站底部点「成为推广员」，用邮箱验证码注册，年满 18 岁、同意推广员协议即可，不用审核。每台设备或每个网络只能注册一次；合作伙伴不能同时当推广员。", qe: "How do I become a referrer?", ae: "Tap \"Become a referrer\" at the bottom of the site and sign up with an email code. You must be 18+ and accept the Referral Agreement; there is no review. One sign-up per device or network; partners cannot also be referrers." },
  { q: "推广员提成多少？怎么算？", a: "比例在注册页公开（默认卡密 5%、GPT 代充 3%），按顾客实付金额算。顾客点你的链接后 30 天内在主站付款才算，多人推广算最后一次点击。自己买、高风险订单和退款的订单没有提成。", qe: "How much commission do referrers earn?", ae: "The rates are shown on the sign-up page (by default 5% on codes and 3% on GPT top-ups), on what the customer actually paid. Only orders paid on the main site within 30 days of clicking your link count; the last click wins. Your own orders, high-risk orders and refunded orders earn nothing." },
  { q: "推广提成什么时候打款？", a: "订单交付后再过 7 天变成可结算。可结算满 ¥50 每周打款一次，每人每周最多 ¥2,000，超出的部分顺延。收款账号修改 24 小时后生效。", qe: "When are referral commissions paid?", ae: "Commission becomes payable 7 days after delivery. We pay weekly once you reach ¥50, up to ¥2,000 per week; anything above rolls over. Payout account changes take effect after 24 hours." },
  { q: "在合作伙伴的网站买东西算推广吗？", a: "不算。合作分站上的订单永远归该合作伙伴，推广链接只在主站有效。", qe: "Do orders on partner sites count as referrals?", ae: "No. Orders on a partner's site always belong to that partner; referral links only work on the main site." },
];
/** Adds the promoter questions that are not in the FAQ yet (by question); returns how many were added. */
export function addReferralFaq(ctx: Ctx): number {
  let n = 0;
  const maxSort = Number((sq(ctx).query("SELECT COALESCE(MAX(sort_order), 0) AS m FROM ai_faq").get() as { m: number }).m);
  for (const [i, f] of REFERRAL_FAQ.entries()) {
    if (sq(ctx).query("SELECT 1 FROM ai_faq WHERE question = ?").get(f.q)) continue;
    sq(ctx).query("INSERT INTO ai_faq (question, answer, question_en, answer_en, enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)").run(f.q, f.a, f.qe, f.ae, maxSort + i + 1, now(), now());
    n++;
  }
  return n;
}
function referralFaqMissing(ctx: Ctx): number {
  try {
    return REFERRAL_FAQ.filter((f) => !sq(ctx).query("SELECT 1 FROM ai_faq WHERE question = ?").get(f.q)).length;
  } catch { return 0; }
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
const okReason = z.object({ ok: z.boolean(), reason: z.string() });
const consentSchema = z.object({ adult: z.boolean(), agreed: z.boolean(), versions: z.record(z.string(), z.string()).default({}) });
const ratesOut = z.object({ card_code: z.number(), gpt: z.number(), open_card: z.number(), recharge: z.number() });
const rulesOut = z.object({ coolingDays: z.number(), attributionDays: z.number(), payoutMinYuan: z.number(), weeklyCapYuan: z.number() });
const bucketsOut = z.object({ pendingFen: z.number(), coolingFen: z.number(), settleableFen: z.number(), inPayoutFen: z.number(), paidFen: z.number() });
const payoutLineOut = z.object({ settlementId: z.string(), weekKey: z.string(), payeeKind: z.string(), payeeId: z.string(), label: z.string(), name: z.string(), email: z.string(), cnyFen: z.number(), heldFen: z.number(), first: z.boolean(), accountKind: z.string(), account: z.string(), accountLabel: z.string(), status: z.enum(["listed", "paid"]), overCapConfirmedBy: z.string(), paidBy: z.string(), paidAt: z.number().nullable(), note: z.string(), createdAt: z.number() });

async function promoterOf(ctx: Ctx, key: string | undefined): Promise<PromoterRow | null> {
  if (!key) return null;
  const id = await sessionPromoterId(ctx.db(), key);
  return id === null ? null : promoterById(ctx, id);
}

export const ReferralActions = {
  /** The sign-up page: is it open, the public rates and rules. */
  referralPublicInfo: defineAction({
    request: z.object({}),
    response: z.object({ ok: z.boolean(), enabled: z.boolean(), rates: ratesOut, rules: rulesOut, turnstileSiteKey: z.string() }),
    async handler(ctx) {
      return { ok: true, enabled: referralEnabled(ctx), rates: ratesPct(ctx), rules: rules(ctx), turnstileSiteKey: settingRaw(ctx, "turnstile_site_key", "").trim() };
    },
  }),

  /** /r/<5 位编号> on the main site: one click, one token (30 days). */
  recordPromoterClick: defineAction({
    request: z.object({ code: z.string().max(20), deviceCode: z.string().max(120).optional(), clientIp: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), code: z.string(), token: z.string(), expiresAt: z.number().nullable() }),
    async handler(ctx, args) {
      const code = args.code.trim().toUpperCase();
      const fail = (reason: string) => ({ ok: false, reason, code, token: "", expiresAt: null });
      if (!referralEnabled(ctx)) return fail(NOT_ENABLED);
      if (currentSite().agentId !== null) return fail("agent_site: 推广链接只在主站有效");
      if (!PROMOTER_CODE_RE.test(code)) return fail("invalid_code");
      const p = promoterByCode(ctx, code);
      if (!p || p.status !== "active") return fail("promoter_not_found_or_frozen");
      const token = `sa-ref-${randomBytes(18).toString("base64url")}`;
      const expiresAt = now() + rules(ctx).attributionDays * 86400_000;
      sq(ctx).query("INSERT INTO promoter_clicks (promoter_id, token_hash, ip, device, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)").run(p.id, sha(token), (args.clientIp ?? "").slice(0, 64), (args.deviceCode ?? "").slice(0, 120), now(), expiresAt);
      sq(ctx).query("UPDATE promoters SET clicks = clicks + 1 WHERE id = ?").run(p.id);
      return { ok: true, reason: "recorded", code, token, expiresAt };
    },
  }),

  /** Step 1 of sign-up: an email code (Turnstile; each device / IP once; repeat attempts get BUSY). */
  referralSendSignupCode: defineAction({
    request: z.object({ email: z.string().email().max(200), deviceCode: z.string().max(120).default(""), turnstileToken: z.string().optional(), lang: z.enum(["zh", "en"]).default("zh"), clientIp: z.string().optional() }),
    response: okReason,
    async handler(ctx, args) {
      if (!referralEnabled(ctx)) return { ok: false, reason: NOT_ENABLED };
      const ip = (args.clientIp ?? "").trim(), device = args.deviceCode.trim(), email = normEmail(args.email);
      const human = await turnstileRefusal(ctx, args.turnstileToken);
      if (human) return { ok: false, reason: human };
      const why = signupRefusal(ctx, { email, ip, device })
        || (sq(ctx).query("SELECT 1 FROM promoter_signup_codes WHERE email_norm = ? AND created_at > ?").get(email, now() - 60_000) ? "code_too_soon" : "");
      noteAttempt(ctx, { ip, device, email, step: "code", outcome: why || "ok" });
      if (why) {
        await audit(ctx, "customer", "referral.signup_refused", email, { step: "code", reason: why, ip }, { operatorType: "customer" });
        return { ok: false, reason: BUSY };
      }
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      sq(ctx).query("INSERT INTO promoter_signup_codes (email_norm, code_hash, ip, device, attempts, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, 0, ?, ?, NULL)").run(email, sha(`${email}|${code}`), ip.slice(0, 64), device.slice(0, 120), now(), now() + SIGNUP_CODE_MINUTES * 60_000);
      await sendTemplateMail(ctx, "referral_signup_code", email, { code }, "referral_signup", { lang: args.lang });
      return { ok: true, reason: "sent" };
    },
  }),

  /** Step 2: code + password + consent (18+, 推广员协议 / 服务条款 / 隐私政策) → the promoter exists; log in to bind the authenticator. */
  referralSignup: defineAction({
    request: z.object({ email: z.string().email().max(200), code: z.string().min(4).max(10), password: z.string().min(10, "密码至少 10 位").max(200), name: z.string().max(60).default(""), deviceCode: z.string().max(120).default(""), lang: z.enum(["zh", "en"]).default("zh"), consent: consentSchema, clientIp: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), code: z.string() }),
    async handler(ctx, args) {
      const fail = (reason: string) => ({ ok: false, reason, code: "" });
      if (!referralEnabled(ctx)) return fail(NOT_ENABLED);
      if (!args.consent.adult || !args.consent.agreed) return fail("consent_required: 请确认已年满 18 周岁，并同意《推广员协议》《服务条款》《隐私政策》");
      const ip = (args.clientIp ?? "").trim(), device = args.deviceCode.trim(), email = normEmail(args.email);
      // the code: newest unused, unexpired, at most 5 tries
      const row = sq(ctx).query("SELECT id, code_hash, attempts, expires_at FROM promoter_signup_codes WHERE email_norm = ? AND used_at IS NULL ORDER BY id DESC LIMIT 1").get(email) as { id: number; code_hash: string; attempts: number; expires_at: number } | null;
      if (!row || row.expires_at < now() || row.attempts >= 5) return fail("bad_code: 验证码不对或已过期，请重新获取");
      if (row.code_hash !== sha(`${email}|${args.code.trim()}`)) {
        sq(ctx).query("UPDATE promoter_signup_codes SET attempts = attempts + 1 WHERE id = ?").run(row.id);
        return fail("bad_code: 验证码不对或已过期，请重新获取");
      }
      const why = signupRefusal(ctx, { email, ip, device });
      noteAttempt(ctx, { ip, device, email, step: "signup", outcome: why || "ok" });
      if (why) {
        await audit(ctx, "customer", "referral.signup_refused", email, { step: "signup", reason: why, ip }, { operatorType: "customer" });
        return fail(BUSY);
      }
      const hash = await Bun.password.hash(args.password);
      const consent = JSON.stringify({ adult: true, agreed: true, versions: args.consent.versions });
      let result: { id: number; code: string } | null = null;
      try {
        result = tx(ctx, () => {
          if (sq(ctx).query("UPDATE promoter_signup_codes SET used_at = ? WHERE id = ? AND used_at IS NULL").run(now(), row.id).changes !== 1) throw new Error("code_used");
          let p = promoterByEmail(ctx, email);
          if (p) {
            sq(ctx).query("UPDATE promoters SET consent_json = ?, consent_at = ?, consent_ip = ?, lang = ?, name = CASE WHEN ? != '' THEN ? ELSE name END, updated_at = ? WHERE id = ?").run(consent, now(), ip.slice(0, 64), args.lang, args.name.trim(), args.name.trim(), now(), p.id);
          } else {
            const code = newPromoterCode(ctx);
            const ins = sq(ctx).query(`INSERT INTO promoters (code, email, email_norm, name, status, lang, created_via, signup_ip, signup_device, consent_json, consent_at, consent_ip, clicks, frozen_reason, frozen_at, note, created_at, updated_at)
              VALUES (?, ?, ?, ?, 'active', ?, 'self', ?, ?, ?, ?, ?, 0, '', NULL, '', ?, ?) RETURNING id`).get(code, args.email.trim(), email, args.name.trim(), args.lang, ip.slice(0, 64), device.slice(0, 120), consent, now(), ip.slice(0, 64), now(), now()) as { id: number };
            p = promoterById(ctx, ins.id)!;
          }
          const idr = attachIdentity(ctx, { email, kind: "promoter", refId: p.id });
          if (!idr.ok) throw new Error(`identity:${idr.reason}`);
          sq(ctx).query("INSERT INTO auth_credentials (identity_kind, identity_id, password_hash, password_set_at, updated_at) VALUES ('promoter', ?, ?, ?, ?) ON CONFLICT(identity_kind, identity_id) DO UPDATE SET password_hash = excluded.password_hash, password_set_at = excluded.password_set_at, updated_at = excluded.updated_at")
            .run(String(p.id), hash, now(), now());
          return { id: p.id, code: p.code };
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await audit(ctx, "customer", "referral.signup_refused", email, { step: "signup", reason: msg.slice(0, 200), ip }, { operatorType: "customer" });
        return fail(BUSY);
      }
      await audit(ctx, "customer", "referral.signed_up", `promoter:${result.id}`, { code: result.code, ip, device: device ? "yes" : "no", consent: args.consent.versions }, { operatorType: "promoter", operatorId: String(result.id) });
      await sendTemplateMail(ctx, "referral_welcome", email, { code: result.code, link: promoterLink(result.code) }, `promoter:${result.id}`, { lang: args.lang, buttonUrl: `${siteBase()}/#/promoter` });
      return { ok: true, reason: "ok", code: result.code };
    },
  }),

  /** The promoter's own page: link, rates, numbers, orders (masked), payouts, payout account. */
  referralMe: defineAction({
    request: z.object({ promoterKey: z.string() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(),
      me: z.object({
        code: z.string(), name: z.string(), email: z.string(), status: z.string(), frozenReason: z.string(), link: z.string(), createdAt: z.number(), clicks: z.number(),
        rates: ratesOut, rules: rulesOut, money: bucketsOut, orderCount: z.number(),
        orders: z.array(z.object({ ref: z.string(), category: z.string(), amountFen: z.number(), commissionFen: z.number(), state: z.string(), note: z.string(), createdAt: z.number() })),
        payouts: z.array(z.object({ weekKey: z.string(), cnyFen: z.number(), status: z.string(), paidAt: z.number().nullable() })),
        account: z.object({ kind: z.string(), masked: z.string(), label: z.string() }).nullable(),
        pendingAccount: z.array(z.object({ summary: z.string(), effectiveAt: z.number() })),
      }).nullable(),
    }),
    async handler(ctx, args) {
      if (!referralEnabled(ctx)) return { ok: false, reason: NOT_ENABLED, me: null };
      const p = await promoterOf(ctx, args.promoterKey);
      if (!p) return { ok: false, reason: "not_logged_in: 还没登录或登录已失效", me: null };
      const atts = sq(ctx).query("SELECT * FROM referral_attributions WHERE promoter_id = ? ORDER BY created_at DESC LIMIT 200").all(p.id) as AttributionRow[];
      const count = (sq(ctx).query("SELECT COUNT(*) AS n FROM referral_attributions WHERE promoter_id = ? AND status != 'excluded'").get(p.id) as { n: number }).n;
      const acc = activeAccount(ctx, { kind: "promoter", id: p.id }, "payout");
      return {
        ok: true, reason: "ok",
        me: {
          code: p.code, name: p.name, email: p.email, status: p.status, frozenReason: p.frozen_reason, link: promoterLink(p.code), createdAt: p.created_at, clicks: p.clicks,
          rates: ratesPct(ctx), rules: rules(ctx), money: bucketsOf(ctx, p.id), orderCount: count,
          orders: atts.map((a) => ({ ref: maskRef(a.ref_id), category: CATEGORY_LABEL[a.category] ?? a.category, amountFen: a.base_fen ?? 0, commissionFen: a.status === "accrued" ? a.commission_fen : 0, state: displayState(ctx, a), note: a.status === "excluded" || a.status === "reversed" ? excludeText(a.reason) : "", createdAt: a.created_at })),
          payouts: payoutLinesOf(ctx, "promoter", String(p.id)).map((l) => ({ weekKey: l.weekKey, cnyFen: l.cnyFen, status: l.status, paidAt: l.paidAt })),
          account: acc ? { kind: acc.kind, masked: maskAccount(acc.account), label: acc.label ? `${acc.label.slice(0, 1)}**` : "" } : null,
          pendingAccount: pendingChanges(ctx, { kind: "promoter", id: p.id }).map((c) => ({ summary: c.summary, effectiveAt: c.effective_at })),
        },
      };
    },
  }),

  /** The payout account (支付宝 + 实名, or a USDT address): fresh TOTP, takes effect 24 h later, emails the promoter. */
  referralSetPayoutAccount: defineAction({
    request: z.object({ promoterKey: z.string(), kind: z.enum(["alipay", "usdt_evm"]), account: z.string().min(3).max(120), label: z.string().max(40).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), effectiveAt: z.number() }),
    async handler(ctx, args) {
      if (!referralEnabled(ctx)) return { ok: false, reason: NOT_ENABLED, effectiveAt: 0 };
      const p = await promoterOf(ctx, args.promoterKey);
      if (!p) return { ok: false, reason: "not_logged_in: 还没登录或登录已失效", effectiveAt: 0 };
      const su = await stepUp(ctx, args.promoterKey);
      if (!su.ok) return { ok: false, reason: su.reason, effectiveAt: 0 };
      const account = args.account.trim();
      if (args.kind === "usdt_evm" && !/^0x[0-9a-fA-F]{40}$/.test(account)) return { ok: false, reason: "bad_account: USDT（BSC / ERC20）地址格式不对，应以 0x 开头、共 42 位", effectiveAt: 0 };
      if (args.kind === "alipay" && !args.label.trim()) return { ok: false, reason: "name_required: 支付宝要填实名（收款人姓名），打款时核对", effectiveAt: 0 };
      const r = await requestReceivingAccount(ctx, { owner: { kind: "promoter", id: p.id }, purpose: "payout", kind: args.kind as ReceivingKind, account, label: args.label.trim(), requestedBy: `promoter:${p.id}`, totpVerified: true, notify: [p.email] });
      if (!r.ok) return { ok: false, reason: r.reason, effectiveAt: 0 };
      return { ok: true, reason: r.duplicates ? "requested_duplicate" : "requested", effectiveAt: r.effectiveAt };
    },
  }),

  // ---- admin ----
  adminReferralOverview: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), enabled: z.boolean(), rates: ratesOut, rules: rulesOut, weekKey: z.string(), faqMissing: z.number(),
      totals: bucketsOut,
      promoters: z.array(z.object({ id: z.number(), code: z.string(), name: z.string(), email: z.string(), status: z.string(), frozenReason: z.string(), createdVia: z.string(), hasPassword: z.boolean(), clicks: z.number(), orders: z.number(), money: bucketsOut, hasAccount: z.boolean(), accountChangePending: z.boolean(), isAgent: z.boolean(), createdAt: z.number() })),
    }),
    async handler(ctx, args) {
      const empty = { enabled: false, rates: ratesPct(ctx), rules: rules(ctx), weekKey: payoutWeekKey(), faqMissing: 0, totals: { pendingFen: 0, coolingFen: 0, settleableFen: 0, inPayoutFen: 0, paidFen: 0 }, promoters: [] };
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminReferralOverview");
      if (!auth.ok) return { ok: false, reason: auth.reason, ...empty };
      const rows = sq(ctx).query("SELECT * FROM promoters ORDER BY created_at DESC LIMIT 500").all() as PromoterRow[];
      const orders = new Map((sq(ctx).query("SELECT promoter_id, COUNT(*) AS n FROM referral_attributions WHERE status != 'excluded' GROUP BY promoter_id").all() as { promoter_id: number; n: number }[]).map((r) => [r.promoter_id, r.n]));
      const totals: MoneyBuckets = { pendingFen: 0, coolingFen: 0, settleableFen: 0, inPayoutFen: 0, paidFen: 0 };
      const promoters = rows.map((p) => {
        const money = bucketsOf(ctx, p.id);
        for (const k of Object.keys(totals) as (keyof MoneyBuckets)[]) totals[k] += money[k];
        return { id: p.id, code: p.code, name: p.name, email: p.email, status: p.status, frozenReason: p.frozen_reason, createdVia: p.created_via, hasPassword: hasPassword(ctx, p.id), clicks: p.clicks, orders: orders.get(p.id) ?? 0, money, hasAccount: !!activeAccount(ctx, { kind: "promoter", id: p.id }, "payout"), accountChangePending: pendingChanges(ctx, { kind: "promoter", id: p.id }).length > 0, isAgent: isAgentEmail(ctx, p.email), createdAt: p.created_at };
      });
      return { ok: true, reason: "ok", ...empty, enabled: referralEnabled(ctx), faqMissing: referralFaqMissing(ctx), totals, promoters };
    },
  }),

  /** One click: put the 4 promoter questions into the AI support FAQ (only the missing ones). */
  adminReferralAddFaq: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), added: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminReferralAddFaq");
      if (!auth.ok) return { ok: false, reason: auth.reason, added: 0 };
      const added = addReferralFaq(ctx);
      await audit(ctx, auth.caller.operatorType, "referral.faq_added", "ai_faq", { added, keyId: auth.caller.row.id }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok", added };
    },
  }),

  adminPromoterDetail: defineAction({
    request: z.object({ apiKey: z.string(), id: z.number().int().positive() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(),
      promoter: z.object({ id: z.number(), code: z.string(), name: z.string(), email: z.string(), status: z.string(), frozenReason: z.string(), createdVia: z.string(), link: z.string(), signupIp: z.string(), consent: z.string(), consentAt: z.number().nullable(), note: z.string(), clicks: z.number(), money: bucketsOut, account: z.object({ kind: z.string(), account: z.string(), label: z.string() }).nullable(), createdAt: z.number() }).nullable(),
      orders: z.array(z.object({ refKind: z.string(), refId: z.string(), category: z.string(), rateBp: z.number(), amountFen: z.number(), commissionFen: z.number(), state: z.string(), reason: z.string(), ip: z.string(), createdAt: z.number() })),
      payouts: z.array(payoutLineOut),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminPromoterDetail", `promoter:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, promoter: null, orders: [], payouts: [] };
      const p = promoterById(ctx, args.id);
      if (!p) return { ok: false, reason: "not_found: 推广员不存在", promoter: null, orders: [], payouts: [] };
      const acc = activeAccount(ctx, { kind: "promoter", id: p.id }, "payout");
      const atts = sq(ctx).query("SELECT * FROM referral_attributions WHERE promoter_id = ? ORDER BY created_at DESC LIMIT 500").all(p.id) as AttributionRow[];
      return {
        ok: true, reason: "ok",
        promoter: { id: p.id, code: p.code, name: p.name, email: p.email, status: p.status, frozenReason: p.frozen_reason, createdVia: p.created_via, link: promoterLink(p.code), signupIp: p.signup_ip, consent: p.consent_json, consentAt: p.consent_at, note: p.note, clicks: p.clicks, money: bucketsOf(ctx, p.id), account: acc ? { kind: acc.kind, account: acc.account, label: acc.label } : null, createdAt: p.created_at },
        orders: atts.map((a) => ({ refKind: a.ref_kind, refId: a.ref_id, category: CATEGORY_LABEL[a.category] ?? a.category, rateBp: a.rate_bp, amountFen: a.base_fen ?? 0, commissionFen: a.commission_fen, state: displayState(ctx, a), reason: excludeText(a.reason), ip: a.ip, createdAt: a.created_at })),
        payouts: payoutLinesOf(ctx, "promoter", String(p.id)),
      };
    },
  }),

  /** 手动开通 (people behind a shared IP): no device / IP limit; they set the password on the sign-up page with an email code. */
  adminCreatePromoter: defineAction({
    request: z.object({ apiKey: z.string(), email: z.string().email().max(200), name: z.string().max(60).default(""), note: z.string().max(200).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), id: z.number(), code: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminCreatePromoter", args.email);
      if (!auth.ok) return { ok: false, reason: auth.reason, id: 0, code: "" };
      const email = normEmail(args.email);
      if (promoterByEmail(ctx, email)) return { ok: false, reason: "exists: 这个邮箱已经是推广员", id: 0, code: "" };
      if (isAgentEmail(ctx, email)) return { ok: false, reason: "identity_conflict: 这个邮箱是合作伙伴，合作伙伴不能同时当推广员", id: 0, code: "" };
      let out: { id: number; code: string };
      try {
        out = tx(ctx, () => {
          const code = newPromoterCode(ctx);
          const ins = sq(ctx).query(`INSERT INTO promoters (code, email, email_norm, name, status, lang, created_via, signup_ip, signup_device, consent_json, consent_at, consent_ip, clicks, frozen_reason, frozen_at, note, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'active', 'zh', 'admin', '', '', '{}', NULL, '', 0, '', NULL, ?, ?, ?) RETURNING id`).get(code, args.email.trim(), email, args.name.trim(), args.note.trim(), now(), now()) as { id: number };
          const idr = attachIdentity(ctx, { email, kind: "promoter", refId: ins.id });
          if (!idr.ok) throw new Error(idr.reason);
          return { id: ins.id, code };
        });
      } catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : String(e), id: 0, code: "" };
      }
      await audit(ctx, auth.caller.operatorType, "referral.created_by_admin", `promoter:${out.id}`, { email, code: out.code, keyId: auth.caller.row.id }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok", ...out };
    },
  }),

  /** 停用 / 恢复: a frozen promoter's link stops working and their unpaid commission waits (out of the payout list). */
  adminSetPromoterStatus: defineAction({
    request: z.object({ apiKey: z.string(), id: z.number().int().positive(), status: z.enum(["active", "frozen"]), reason: z.string().max(200).default("") }),
    response: okReason,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminSetPromoterStatus", `promoter:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const p = promoterById(ctx, args.id);
      if (!p) return { ok: false, reason: "not_found: 推广员不存在" };
      if (args.status === "frozen" && !args.reason.trim()) return { ok: false, reason: "reason_required: 停用要写原因（会发给推广员）" };
      sq(ctx).query("UPDATE promoters SET status = ?, frozen_reason = ?, frozen_at = ?, updated_at = ? WHERE id = ?").run(args.status, args.status === "frozen" ? args.reason.trim() : "", args.status === "frozen" ? now() : null, now(), p.id);
      const withdrawn = args.status === "frozen" ? withdrawFromPayout(ctx, "promoter", String(p.id), auth.caller.operatorId || "owner") : 0;
      await audit(ctx, auth.caller.operatorType, args.status === "frozen" ? "referral.frozen" : "referral.unfrozen", `promoter:${p.id}`, { reason: args.reason, withdrawnLines: withdrawn, keyId: auth.caller.row.id }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      if (args.status === "frozen" && p.status !== "frozen") await sendTemplateMail(ctx, "referral_frozen", p.email, { reason: args.reason.trim() }, `promoter:${p.id}`, { lang: p.lang === "en" ? "en" : "zh" });
      return { ok: true, reason: "ok" };
    },
  }),

  /** 手动调整: add (or take) money, settleable at once, with a note. */
  adminAdjustPromoter: defineAction({
    request: z.object({ apiKey: z.string(), id: z.number().int().positive(), amountYuan: z.number().min(-100000).max(100000), note: z.string().min(2).max(200) }),
    response: okReason,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminAdjustPromoter", `promoter:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const p = promoterById(ctx, args.id);
      if (!p) return { ok: false, reason: "not_found: 推广员不存在" };
      const fen = Math.round(args.amountYuan * 100);
      if (fen === 0) return { ok: false, reason: "amount_invalid: 金额不能是 0" };
      const ref = `ADJ-${now()}-${randomBytes(3).toString("hex")}`;
      payableAdd(ctx, { payeeKind: "promoter", payeeId: p.id, kind: fen > 0 ? "referral" : "clawback", sourceKind: "adjust", sourceId: ref, cnyFen: fen, state: "settleable", note: `人工调整：${args.note.trim()}` });
      await audit(ctx, auth.caller.operatorType, "referral.adjusted", `promoter:${p.id}`, { amountFen: fen, note: args.note, ref, keyId: auth.caller.row.id }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok" };
    },
  }),

  /** A frozen promoter's unpaid commission is not paid out (每条加一条反向行). */
  adminForfeitPromoterCommission: defineAction({
    request: z.object({ apiKey: z.string(), id: z.number().int().positive(), note: z.string().min(2).max(200) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), reversedFen: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminForfeitPromoterCommission", `promoter:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, reversedFen: 0 };
      const p = promoterById(ctx, args.id);
      if (!p) return { ok: false, reason: "not_found: 推广员不存在", reversedFen: 0 };
      if (p.status !== "frozen") return { ok: false, reason: "not_frozen: 先停用这个推广员，再决定不发放", reversedFen: 0 };
      withdrawFromPayout(ctx, "promoter", String(p.id), auth.caller.operatorId || "owner");
      const rows = sq(ctx).query("SELECT id, cny_fen FROM payables WHERE payee_kind = 'promoter' AND payee_id = ? AND kind = 'referral' AND cny_fen > 0 AND state IN ('pending','cooling_off','settleable') AND id NOT IN (SELECT reverses_id FROM payables WHERE reverses_id IS NOT NULL)").all(String(p.id)) as { id: number; cny_fen: number }[];
      let total = 0;
      for (const r of rows) if (payableReverseOne(ctx, r.id, `不发放：${args.note.trim()}`)) total += r.cny_fen;
      await audit(ctx, auth.caller.operatorType, "referral.forfeited", `promoter:${p.id}`, { reversedFen: total, rows: rows.length, note: args.note, keyId: auth.caller.row.id }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok", reversedFen: total };
    },
  }),

  /** The weekly payout list (all payout kinds: promoters now, lottery cash later). */
  adminPayoutList: defineAction({
    request: z.object({ apiKey: z.string(), settlementId: z.string().max(40).optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), settlementId: z.string(), weekKey: z.string(), lines: z.array(payoutLineOut), runs: z.array(z.object({ settlementId: z.string(), weekKey: z.string(), lines: z.number(), listedFen: z.number(), heldFen: z.number(), paidLines: z.number() })) }),
    async handler(ctx, args) {
      const weekKey = payoutWeekKey();
      const settlementId = args.settlementId || payoutSettlementId(weekKey);
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminPayoutList", settlementId);
      if (!auth.ok) return { ok: false, reason: auth.reason, settlementId, weekKey, lines: [], runs: [] };
      return { ok: true, reason: "ok", settlementId, weekKey: settlementId.replace(/^PO-/, ""), lines: payoutLines(ctx, settlementId), runs: payoutRuns(ctx) };
    },
  }),

  adminBuildPayoutList: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), settlementId: z.string(), lines: z.array(payoutLineOut), skipped: z.array(z.object({ payeeKind: z.string(), payeeId: z.string(), cnyFen: z.number(), reason: z.string() })) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminBuildPayoutList");
      if (!auth.ok) return { ok: false, reason: auth.reason, settlementId: "", lines: [], skipped: [] };
      const r = buildWeeklyPayout(ctx, { by: auth.caller.operatorId || "owner" });
      await audit(ctx, auth.caller.operatorType, "payout.built", r.settlementId, { lines: r.lines.length, skipped: r.skipped.length, keyId: auth.caller.row.id }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok", settlementId: r.settlementId, lines: r.lines, skipped: r.skipped };
    },
  }),

  adminConfirmPayoutOverCap: defineAction({
    request: z.object({ apiKey: z.string(), settlementId: z.string().max(40), payeeKind: z.string().max(20), payeeId: z.string().max(40) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), addedFen: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminConfirmPayoutOverCap", args.settlementId);
      if (!auth.ok) return { ok: false, reason: auth.reason, addedFen: 0 };
      return confirmOverCap(ctx, args.settlementId, args.payeeKind, args.payeeId, auth.caller.operatorId || "owner");
    },
  }),

  adminMarkPayoutLinePaid: defineAction({
    request: z.object({ apiKey: z.string(), settlementId: z.string().max(40), payeeKind: z.string().max(20), payeeId: z.string().max(40), note: z.string().max(200).default("") }),
    response: okReason,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminMarkPayoutLinePaid", args.settlementId);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const r = await markLinePaid(ctx, args.settlementId, args.payeeKind, args.payeeId, auth.caller.operatorId || "owner", args.note);
      if (r.ok) await audit(ctx, auth.caller.operatorType, "payout.line_paid", args.settlementId, { payeeKind: args.payeeKind, payeeId: args.payeeId, keyId: auth.caller.row.id }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return r;
    },
  }),
};
