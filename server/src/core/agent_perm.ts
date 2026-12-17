// 合作后台权限和分级 · 权限框架 (L2 第二段, docs/plans/合作后台权限-开发清单.md, change log
// docs/refactor/phase5-agent-perm.md).
//
// ONE check for every agent action: agentCan(ctx, agent, perm, opts). It looks at
//   1. never-allowed operations (NEVER_PERMS): refused at every tier, no override can open them
//      (confirming payment / refunding main-site orders, viewing codes, releasing risk holds)
//   2. the master switch agent_perm_enabled (0 = today's behaviour: the agent's existing
//      functions pass, the new ones are off)
//   3. the agent's state: suspended → only reading the portal is left
//   4. the agent's tier (basic / certified / partner; everyone is basic while
//      agent_tiers_enabled = 0) → the tier's rule for this permission (code default, or the
//   5. caps: per 24 hours, per order per 24 hours, per amount, amount per 24 hours
// order that is not the agent's own is a violation: logged, urgent alert, and the agent's
// permissions are suspended (setting agent_perm_suspend_on_violation, default 1).
//
// Tables: 0203_agent_perm.sql (was 0300 on its branch). The per-request agent memo lets the action wrapper resolve the
// agent once (a legacy key costs one slow hash) and the handler's own lookup reuse it.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Ctx } from "../space-sdk";
import { emit as emitAlert } from "./alerts";
import { auditRow, now, settingRaw, sq, tableExists } from "./db";
import { accountIdFor, identityConflict, normEmail } from "./identity";
import { moreMenu } from "./menu_path";

// ---- tiers ---------------------------------------------------------------------------------------

export const TIERS = ["basic", "certified", "partner"] as const;
export type Tier = (typeof TIERS)[number];
export const TIER_LABEL: Record<Tier, string> = { basic: "基础", certified: "认证", partner: "合作" };
export const TIER_RANK: Record<Tier, number> = { basic: 0, certified: 1, partner: 2 };
export const TIER_REQUIREMENT: Record<Tier, string> = {
  basic: "现有合作伙伴默认，不用保证金",
  certified: "实名人工核对 + 满 30 天无投诉违规 + 保证金 ¥1,000（就是自有收款的投诉保证金，同一笔）",
  partner: "营业执照或特批 + 满 90 天 + 近 30 天有效单 ≥100 或流水 ≥¥20,000、投诉率 <1% + 保证金 ¥5,000",
};
export const isTier = (v: unknown): v is Tier => typeof v === "string" && (TIERS as readonly string[]).includes(v);

/** Deposit a tier needs, in fen (settings; certified ¥1,000 = the self-collect complaint deposit). */
export function tierDepositFen(ctx: Ctx, tier: Tier): number {
  if (tier === "basic") return 0;
  const key = tier === "certified" ? "agent_tier_certified_deposit_fen" : "agent_tier_partner_deposit_fen";
  const n = Number(settingRaw(ctx, key, tier === "certified" ? "100000" : "500000"));
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

// ---- permissions ---------------------------------------------------------------------------------

export type Rule = { enabled: boolean; dailyCap: number; perOrderDailyCap: number; amountCapFen: number; dailyAmountCapFen: number; needsApproval: boolean };
const R = (enabled: boolean, more: Partial<Omit<Rule, "enabled">> = {}): Rule => ({ enabled, dailyCap: 0, perOrderDailyCap: 0, amountCapFen: 0, dailyAmountCapFen: 0, needsApproval: false, ...more });
const ALL = (more: Partial<Omit<Rule, "enabled">> = {}) => ({ basic: R(true, more), certified: R(true, more), partner: R(true, more) });

export type PermDef = {
  key: string;
  label: string;
  group: "看" | "订单" | "店铺" | "下级" | "结算" | "顾客" | "客服" | "收款";
  /** an agent function that exists today: passes while the master switch is off */
  legacy: boolean;
  /** shown but not editable (reading the portal is always allowed) */
  fixed?: boolean;
  tiers: Record<Tier, Rule>;
  note?: string;
};

export const PERMS: PermDef[] = [
  { key: "portal.view", label: "看合作后台（自己的单子、报表、结算、操作记录）", group: "看", legacy: true, fixed: true, tiers: ALL() },
  // the agent's functions of today (权限框架只开这些，第 7 条)
  { key: "order.cancel", label: "取消自己名下超 1 小时未付款的单", group: "订单", legacy: true, tiers: ALL() },
  { key: "order.proof_edit", label: "改一次付款凭证（待核验的单）", group: "订单", legacy: true, tiers: ALL() },
  { key: "pricing.edit", label: "改自己店的售价", group: "店铺", legacy: true, tiers: ALL() },
  { key: "brand.edit", label: "改店名、联系方式、Logo、主题", group: "店铺", legacy: true, tiers: ALL() },
  { key: "child.manage", label: "建二级合作伙伴、改二级分成", group: "下级", legacy: true, tiers: ALL() },
  { key: "settlement.confirm", label: "确认每周结算单", group: "结算", legacy: true, tiers: ALL() },
  // 合作伙伴自有收款 (phase5-self-collect.md, merged in phase5-merge.md): its own switch gates it; listed here so the
  // framework logs it and a suspended agent can only look (the reads are portal.view)
  { key: "selfcollect.manage", label: "自有收款：确认 / 取消收款码订单、改收款资料、自检、回复投诉、分成转进余额", group: "收款", legacy: true, tiers: ALL() },
  // 选品池手动发货 (main 2026-10-27): the agent sees what the customer filled in and delivers; a function of today (legacy)
  { key: "sourced.deliver", label: "选品池手动发货：看顾客填的资料并发货", group: "订单", legacy: true, tiers: ALL() },
  // new (master switch on)
  { key: "order.request_refund", label: "申请退款（主站收款单，站长处理）", group: "订单", legacy: false, tiers: ALL({ dailyCap: 10 }) },
  { key: "order.request_confirm", label: "申请确认收款（站长核对后确认）", group: "订单", legacy: false, tiers: ALL({ dailyCap: 20 }) },
  { key: "order.request_resend", label: "申请补发（站长处理）", group: "订单", legacy: false, tiers: ALL({ dailyCap: 10 }) },
  { key: "order.resend_email", label: "重发交付邮件到顾客原邮箱（代替看卡密）", group: "订单", legacy: false, tiers: ALL({ perOrderDailyCap: 3, dailyCap: 30 }) },
  {
    key: "order.direct_resend", label: "直接补发小额卡密（先扣保证金，站长7 天内复核）", group: "订单", legacy: false,
    tiers: { basic: R(false), certified: R(false), partner: R(true, { dailyCap: 3, amountCapFen: 10000, dailyAmountCapFen: 30000 }) },
    note: "单笔 ≤¥100、每天 ≤¥300、≤3 次；风险分 ≥30 的单不能补发",
  },
  {
    key: "customer.email_reveal", label: "逐单看顾客完整邮箱（要动态验证码）", group: "顾客", legacy: false,
    tiers: { basic: R(false), certified: R(true, { dailyCap: 30 }), partner: R(true, { dailyCap: 30 }) },
    note: "只看 30 天内的单；导出一律打码",
  },
  {
    key: "ai.handoff", label: "收 AI 客服转人工留言（合作伙伴自己选开不开）", group: "客服", legacy: false,
    tiers: { basic: R(false), certified: R(true), partner: R(true) },
  },
];
const PERM_INDEX = new Map(PERMS.map((p) => [p.key, p] as const));
export const permDef = (key: string): PermDef | undefined => PERM_INDEX.get(key);

/** Never allowed at any tier (an agent can only REQUEST the first two). */
export const NEVER_PERMS: Record<string, string> = {
  "order.confirm_payment": "确认主站收款单已付款（合作伙伴只能申请，站长确认）",
  "order.refund": "给主站收款单退款（合作伙伴只能申请，站长退）",
  "order.view_codes": "看卡密 / 卡号 / CVV / 加密资料（合作伙伴只能重发交付邮件到顾客原邮箱）",
  "hold.release": "放行风控扣住的单（只有站长）",
};
export const isNeverPerm = (key: string) => Object.hasOwn(NEVER_PERMS, key);

// ---- switches ------------------------------------------------------------------------------------

export const permOn = (ctx: Ctx) => settingRaw(ctx, "agent_perm_enabled", "0").trim() === "1";
export const tiersOn = (ctx: Ctx) => permOn(ctx) && settingRaw(ctx, "agent_tiers_enabled", "0").trim() === "1";

// ---- agent state ---------------------------------------------------------------------------------

export type AgentState = { agentId: number; tier: Tier; suspended: boolean; suspendReason: string; suspendedAt: number | null; suspendedBy: string; handoffOptIn: boolean; depositShortSince: number | null; tierChangedAt: number | null };
type StateRow = { agent_id: number; tier: string; suspended: number; suspend_reason: string; suspended_at: number | null; suspended_by: string; handoff_opt_in: number; deposit_short_since: number | null; tier_changed_at: number | null };

export function agentState(ctx: Ctx, agentId: number): AgentState {
  const r = sq(ctx).query("SELECT * FROM agent_perm_state WHERE agent_id = ?").get(agentId) as StateRow | null;
  return {
    agentId, tier: r && isTier(r.tier) ? r.tier : "basic", suspended: (r?.suspended ?? 0) === 1, suspendReason: r?.suspend_reason ?? "",
    suspendedAt: r?.suspended_at ?? null, suspendedBy: r?.suspended_by ?? "", handoffOptIn: (r?.handoff_opt_in ?? 0) === 1,
    depositShortSince: r?.deposit_short_since ?? null, tierChangedAt: r?.tier_changed_at ?? null,
  };
}
function ensureState(ctx: Ctx, agentId: number): void {
  sq(ctx).query("INSERT OR IGNORE INTO agent_perm_state (agent_id, tier, updated_at) VALUES (?, 'basic', ?)").run(agentId, now());
}
/** The tier that counts now (basic for everyone while tiers are off). */
export function effectiveTier(ctx: Ctx, agentId: number): Tier {
  return tiersOn(ctx) ? agentState(ctx, agentId).tier : "basic";
}

export function setTier(ctx: Ctx, agentId: number, tier: Tier, by: string, why: string): void {
  ensureState(ctx, agentId);
  const before = agentState(ctx, agentId).tier;
  sq(ctx).query("UPDATE agent_perm_state SET tier = ?, tier_changed_at = ?, deposit_short_since = NULL, updated_at = ? WHERE agent_id = ?").run(tier, now(), now(), agentId);
  auditRow(ctx, by, "agent_perm.tier_changed", `agent:${agentId}`, { from: before, to: tier, why }, { operatorType: by === "system" ? "system" : "owner", operatorId: by, before: { tier: before }, after: { tier } });
}
export function setSuspended(ctx: Ctx, agentId: number, suspended: boolean, by: string, why: string): void {
  ensureState(ctx, agentId);
  sq(ctx).query("UPDATE agent_perm_state SET suspended = ?, suspend_reason = ?, suspended_at = ?, suspended_by = ?, updated_at = ? WHERE agent_id = ?")
    .run(suspended ? 1 : 0, suspended ? why.slice(0, 300) : "", suspended ? now() : null, suspended ? by : "", now(), agentId);
  auditRow(ctx, by, suspended ? "agent_perm.suspended" : "agent_perm.unsuspended", `agent:${agentId}`, { why }, { operatorType: by === "system" ? "system" : "owner", operatorId: by });
}
export function setHandoffOptIn(ctx: Ctx, agentId: number, on: boolean): void {
  ensureState(ctx, agentId);
  sq(ctx).query("UPDATE agent_perm_state SET handoff_opt_in = ?, updated_at = ? WHERE agent_id = ?").run(on ? 1 : 0, now(), agentId);
}
export function setDepositShortSince(ctx: Ctx, agentId: number, at: number | null): void {
  ensureState(ctx, agentId);
  sq(ctx).query("UPDATE agent_perm_state SET deposit_short_since = ?, updated_at = ? WHERE agent_id = ?").run(at, now(), agentId);
}

// ---- rules ---------------------------------------------------------------------------------------

type RuleRow = { tier: string; perm: string; enabled: number; daily_cap: number; per_order_daily_cap: number; amount_cap_fen: number; daily_amount_cap_fen: number; needs_approval: number };
const ruleOf = (r: RuleRow): Rule => ({ enabled: r.enabled === 1, dailyCap: r.daily_cap, perOrderDailyCap: r.per_order_daily_cap, amountCapFen: r.amount_cap_fen, dailyAmountCapFen: r.daily_amount_cap_fen, needsApproval: r.needs_approval === 1 });

export function tierRule(ctx: Ctx, tier: Tier, perm: string): Rule {
  const def = permDef(perm);
  if (!def) return R(false);
  if (def.fixed) return def.tiers[tier];
  const row = sq(ctx).query("SELECT * FROM agent_tier_permissions WHERE tier = ? AND perm = ?").get(tier, perm) as RuleRow | null;
  return row ? ruleOf(row) : def.tiers[tier];
}
export function setTierRule(ctx: Ctx, tier: Tier, perm: string, rule: Rule, by: string): { ok: boolean; reason: string } {
  if (isNeverPerm(perm)) return { ok: false, reason: "never_allowed: 这一项任何级别都不能开" };
  const def = permDef(perm);
  if (!def) return { ok: false, reason: "unknown_perm: 没有这一项权限" };
  if (def.fixed) return { ok: false, reason: "fixed_perm: 这一项固定开着，不能改" };
  const n = (v: number) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  const before = tierRule(ctx, tier, perm);
  sq(ctx).query(`INSERT INTO agent_tier_permissions (tier, perm, enabled, daily_cap, per_order_daily_cap, amount_cap_fen, daily_amount_cap_fen, needs_approval, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tier, perm) DO UPDATE SET enabled = excluded.enabled, daily_cap = excluded.daily_cap, per_order_daily_cap = excluded.per_order_daily_cap,
    amount_cap_fen = excluded.amount_cap_fen, daily_amount_cap_fen = excluded.daily_amount_cap_fen, needs_approval = excluded.needs_approval, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(tier, perm, rule.enabled ? 1 : 0, n(rule.dailyCap), n(rule.perOrderDailyCap), n(rule.amountCapFen), n(rule.dailyAmountCapFen), rule.needsApproval ? 1 : 0, by, now());
  auditRow(ctx, by, "agent_perm.rule_changed", `${tier}:${perm}`, {}, { operatorType: "owner", operatorId: by, before, after: rule });
  return { ok: true, reason: "saved" };
}
export function resetTierRule(ctx: Ctx, tier: Tier, perm: string, by: string): void {
  sq(ctx).query("DELETE FROM agent_tier_permissions WHERE tier = ? AND perm = ?").run(tier, perm);
  auditRow(ctx, by, "agent_perm.rule_reset", `${tier}:${perm}`, {}, { operatorType: "owner", operatorId: by });
}

/** A per-agent exception: true = allow, false = deny, null = follow the tier. */
export function overrideOf(ctx: Ctx, agentId: number, perm: string): boolean | null {
  const r = sq(ctx).query("SELECT enabled FROM agent_perm_overrides WHERE agent_id = ? AND perm = ?").get(agentId, perm) as { enabled: number } | null;
  return r ? r.enabled === 1 : null;
}
export function setOverride(ctx: Ctx, agentId: number, perm: string, enabled: boolean | null, by: string, note = ""): { ok: boolean; reason: string } {
  if (isNeverPerm(perm)) return { ok: false, reason: "never_allowed: 这一项任何合作伙伴都不能开" };
  const def = permDef(perm);
  if (!def || def.fixed) return { ok: false, reason: "unknown_perm: 这一项不能单独设置" };
  if (enabled === null) sq(ctx).query("DELETE FROM agent_perm_overrides WHERE agent_id = ? AND perm = ?").run(agentId, perm);
  else sq(ctx).query("INSERT INTO agent_perm_overrides (agent_id, perm, enabled, note, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(agent_id, perm) DO UPDATE SET enabled = excluded.enabled, note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at")
    .run(agentId, perm, enabled ? 1 : 0, note.slice(0, 200), by, now());
  auditRow(ctx, by, "agent_perm.override_changed", `agent:${agentId}`, { perm, enabled, note }, { operatorType: "owner", operatorId: by });
  return { ok: true, reason: "saved" };
}
export function overridesOf(ctx: Ctx, agentId: number): { perm: string; enabled: boolean; note: string }[] {
  return (sq(ctx).query("SELECT perm, enabled, note FROM agent_perm_overrides WHERE agent_id = ? ORDER BY perm").all(agentId) as { perm: string; enabled: number; note: string }[]).map((r) => ({ perm: r.perm, enabled: r.enabled === 1, note: r.note }));
}

/** The rule that applies to this agent now (tier rule, opened or closed by an override). */
export function effectiveRule(ctx: Ctx, agentId: number, perm: string): { rule: Rule; tier: Tier; override: boolean | null } {
  const tier = effectiveTier(ctx, agentId);
  const base = tierRule(ctx, tier, perm);
  const ov = permDef(perm)?.fixed ? null : overrideOf(ctx, agentId, perm);
  if (ov === null) return { rule: base, tier, override: null };
  // an override opening a permission the tier does not have uses the highest tier's numbers
  const numbers = ov && !base.enabled ? tierRule(ctx, "partner", perm) : base;
  return { rule: { ...numbers, enabled: ov }, tier, override: ov };
}

// ---- operation log -------------------------------------------------------------------------------

export type OpResult = "ok" | "denied" | "failed" | "violation";
export type OpEntry = { agentId: number; action: string; perm: string; target?: string; result: OpResult; reason?: string; amountFen?: number; detail?: Record<string, unknown>; ip?: string };
let ipSource: () => string = () => "";
/** server wiring: where the request IP comes from (auth.ts currentRequest). */
export function setOpLogIpSource(fn: () => string): void { ipSource = fn; }

export function logOp(ctx: Ctx, e: OpEntry): number {
  const row = sq(ctx).query("INSERT INTO agent_op_log (agent_id, action, perm, target, result, reason, amount_fen, detail_json, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
    .get(e.agentId, e.action.slice(0, 80), e.perm.slice(0, 60), (e.target ?? "").slice(0, 120), e.result, (e.reason ?? "").slice(0, 300), Math.round(e.amountFen ?? 0), JSON.stringify(e.detail ?? {}).slice(0, 2000), (e.ip ?? ipSource() ?? "").slice(0, 64), now()) as { id: number };
  return row.id;
}
export type OpRow = { id: number; agent_id: number; action: string; perm: string; target: string; result: OpResult; reason: string; amount_fen: number; detail_json: string; ip: string; created_at: number };
export function opLog(ctx: Ctx, opts: { agentId?: number; result?: OpResult | "problems"; limit?: number; before?: number } = {}): OpRow[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (opts.agentId) { where.push("agent_id = ?"); args.push(opts.agentId); }
  if (opts.result === "problems") where.push("result IN ('denied','violation')");
  else if (opts.result) { where.push("result = ?"); args.push(opts.result); }
  if (opts.before) { where.push("id < ?"); args.push(opts.before); }
  const limit = Math.max(1, Math.min(500, opts.limit ?? 100));
  return sq(ctx).query(`SELECT * FROM agent_op_log ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ${limit}`).all(...args) as OpRow[];
}

const DAY = 86_400_000;
/** Successful uses of a permission in the last 24 hours (count, amount, and for one target). */
export function usage24h(ctx: Ctx, agentId: number, perm: string, target = ""): { count: number; amountFen: number; targetCount: number } {
  const since = now() - DAY;
  const r = sq(ctx).query("SELECT COUNT(*) AS n, COALESCE(SUM(amount_fen),0) AS a FROM agent_op_log WHERE agent_id = ? AND perm = ? AND result = 'ok' AND created_at > ?").get(agentId, perm, since) as { n: number; a: number };
  const t = target ? (sq(ctx).query("SELECT COUNT(*) AS n FROM agent_op_log WHERE agent_id = ? AND perm = ? AND target = ? AND result = 'ok' AND created_at > ?").get(agentId, perm, target, since) as { n: number }).n : 0;
  return { count: Number(r.n), amountFen: Number(r.a), targetCount: Number(t) };
}

// ---- the check -----------------------------------------------------------------------------------

export type AgentLike = { id: number; name?: string | null; refCode?: string | null; status?: string | null };
export type CanOptions = { action?: string; target?: string; amountFen?: number; /** do not log or alert a refusal (a page asking what is allowed) */ quiet?: boolean };
export type CanResult = { ok: true; tier: Tier; rule: Rule } | { ok: false; reason: string; tier: Tier };

const yuan = (fen: number) => `¥${(fen / 100).toFixed(fen % 100 === 0 ? 0 : 2)}`;

/** The one permission check every agent action uses. */
export async function agentCan(ctx: Ctx, agent: AgentLike, perm: string, opts: CanOptions = {}): Promise<CanResult> {
  const on = permOn(ctx);
  const tier = on ? effectiveTier(ctx, agent.id) : "basic";
  const deny = async (reason: string, alertKind: "agent_perm_denied" | "agent_perm_never" = "agent_perm_denied"): Promise<CanResult> => {
    if (!opts.quiet) await reportDenied(ctx, agent, perm, opts, reason, alertKind);
    return { ok: false, reason, tier };
  };
  if (isNeverPerm(perm)) return deny(`never_allowed: ${NEVER_PERMS[perm]}`, "agent_perm_never");
  const def = permDef(perm);
  if (!def) return deny("unknown_perm: 没有这一项权限");
  if (!on) {
    // master switch off: today's behaviour — the existing functions pass (and are not logged), new ones are off
    return def.legacy ? { ok: true, tier, rule: def.tiers.basic } : { ok: false, reason: "feature_off: 这个功能还没开放", tier };
  }
  if (agent.status && agent.status !== "approved") return deny("agent_inactive: 合作伙伴账号不可用");
  if (def.fixed) return { ok: true, tier, rule: def.tiers[tier] };
  const state = agentState(ctx, agent.id);
  if (state.suspended) return deny(`suspended: 你的合作权限已被暂停（${state.suspendReason || "请联系平台"}），现在只能查看`);
  const { rule } = effectiveRule(ctx, agent.id, perm);
  if (!rule.enabled) return deny(`tier_not_allowed: 你现在是「${TIER_LABEL[tier]}」级，不能${def.label.replace(/（.*$/, "")}`);
  const use = usage24h(ctx, agent.id, perm, opts.target ?? "");
  if (rule.dailyCap > 0 && use.count >= rule.dailyCap) return deny(`daily_cap: 24 小时内最多 ${rule.dailyCap} 次，已经用完`);
  if (rule.perOrderDailyCap > 0 && opts.target && use.targetCount >= rule.perOrderDailyCap) return deny(`per_order_cap: 这一单 24 小时内最多 ${rule.perOrderDailyCap} 次`);
  const amt = Math.round(opts.amountFen ?? 0);
  if (rule.amountCapFen > 0 && amt > rule.amountCapFen) return deny(`amount_cap: 单笔不能超过 ${yuan(rule.amountCapFen)}`);
  if (rule.dailyAmountCapFen > 0 && use.amountFen + amt > rule.dailyAmountCapFen) return deny(`daily_amount_cap: 24 小时内合计不能超过 ${yuan(rule.dailyAmountCapFen)}（已用 ${yuan(use.amountFen)}）`);
  return { ok: true, tier, rule };
}

async function reportDenied(ctx: Ctx, agent: AgentLike, perm: string, opts: CanOptions, reason: string, kind: string): Promise<void> {
  logOp(ctx, { agentId: agent.id, action: opts.action ?? perm, perm, target: opts.target, result: "denied", reason, amountFen: opts.amountFen });
  const who = `合作伙伴 #${agent.id}${agent.name ? `「${agent.name}」` : ""}${agent.refCode ? `（合作伙伴号 ${agent.refCode}）` : ""}`;
  await emitAlert(ctx, kind, {
    subject: `【AI基地】合作伙伴越权尝试：${who}`,
    body: `${who} 想做「${NEVER_PERMS[perm] ?? permDef(perm)?.label ?? perm}」${opts.target ? `（${opts.target}）` : ""}，被拒绝：${reason.replace(/^[a-z_]+: /, "")}\n后台「${moreMenu("合作伙伴和批发 › 合作伙伴")}」的「权限和分级 › 操作记录」可以看全部记录。`,
    everyMin: 10,
  });
}

/**
 * An attempt on something that is not the agent's own (another agent's order, a child's order …):
 * logged, urgent alert, and (setting agent_perm_suspend_on_violation = 1) every permission is suspended.
 */
export async function recordViolation(ctx: Ctx, agent: AgentLike, action: string, perm: string, target: string, why: string): Promise<void> {
  if (!permOn(ctx)) return;
  logOp(ctx, { agentId: agent.id, action, perm, target, result: "violation", reason: why });
  const suspend = settingRaw(ctx, "agent_perm_suspend_on_violation", "1").trim() === "1";
  if (suspend && !agentState(ctx, agent.id).suspended) setSuspended(ctx, agent.id, true, "system", `越权尝试：${action} ${target}`.slice(0, 200));
  const who = `合作伙伴 #${agent.id}${agent.name ? `「${agent.name}」` : ""}${agent.refCode ? `（合作伙伴号 ${agent.refCode}）` : ""}`;
  await emitAlert(ctx, "agent_perm_violation", {
    subject: `【AI基地】紧急：合作伙伴碰了不属于自己的单 ${who}`,
    body: `${who} 用「${action}」操作 ${target}，这不是他的单（${why}）。${suspend ? `已自动暂停这个合作伙伴的全部权限（只能查看），确认没问题后到后台「${moreMenu("合作伙伴和批发 › 合作伙伴")}」的「权限和分级」恢复。` : "按设置没有自动暂停。"}`,
    todo: { title: `合作伙伴越权尝试 ${who}`, detail: `${action} ${target}：${why}`, pinned: true, escalated: true },
  });
}

// ---- one agent per request (the action wrapper resolves it once) ---------------------------------

const memo = new AsyncLocalStorage<{ key: string; agent: unknown }>();
export function runWithAgentMemo<T>(key: string, agent: unknown, fn: () => T): T {
  return memo.run({ key, agent }, fn);
}
/** findAgentBySecret asks this first: the agent the wrapper already resolved for this key in this request. */
export function memoAgent(key: string): unknown | undefined {
  const m = memo.getStore();
  return m && m.key === key ? m.agent : undefined;
}

// ---- identities: an agent cannot also be a promoter -----------------------------------------------

export const PROMOTER_CONFLICT_REASON = "identity_conflict: 这个邮箱已经是推广员，合作伙伴和推广员不能同时做";
/**
 * "" when this email may become an agent, else the refusal. Checks the identity table (core/identity,
 * kind "promoter") and, when the promoters table exists (推广员线), a live promoter with this email.
 */
export function agentIdentityConflict(ctx: Ctx, email: string): string {
  const em = normEmail(email);
  if (!em) return "";
  const accountId = accountIdFor(ctx, em, false);
  if (accountId !== null && identityConflict(ctx, accountId, "agent")) return PROMOTER_CONFLICT_REASON;
  if (tableExists(ctx, "promoters")) {
    const cols = (sq(ctx).query("PRAGMA table_info(promoters)").all() as { name: string }[]).map((c) => c.name);
    if (cols.includes("email")) {
      const live = cols.includes("status") ? " AND IFNULL(status,'') NOT IN ('rejected','closed','ended','disabled','removed','cancelled','exited')" : "";
      if (sq(ctx).query(`SELECT 1 FROM promoters WHERE lower(trim(email)) = ?${live} LIMIT 1`).get(em)) return PROMOTER_CONFLICT_REASON;
    }
  }
  return "";
}
