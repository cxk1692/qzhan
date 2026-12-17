// 地基 A · 网站闸门 (统一规范 第 8 条, 熔断清单 A 第 1、3、4、7 条).
//
// Two switches, both files next to the database, both re-read on a short cache
// so no restart is needed:
//   MAINTENANCE  exists = maintenance (the old switch; `touch` / `rm`)
//   BREAKER      JSON {level:0-3, reason, by, at}; missing = level 0.
//                A file that cannot be read or parsed keeps the LAST good level
//                and raises an alert (it never silently opens the site).
// The gate is checked ONCE, in the /actions dispatcher (server.ts), by the
// action's category (action_categories.ts); payment callbacks are separate
// HTTP routes and always pass. The stricter of the two switches wins.
//
// While maintenance is on or the breaker is at level >= 1, the unpaid-order
// timeout clocks stand still (pausedMsBetween): an order cannot time out
// because the customer was locked out.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Ctx } from "../space-sdk";
import { ACTION_CATEGORIES, type ActionCategory } from "./action_categories";
import { auditRow, now, sq } from "./db";

export type BreakerLevel = 0 | 1 | 2 | 3;
export type BreakerState = { level: BreakerLevel; reason: string; by: string; at: number };

let gateDir = "";
let onProblem: ((msg: string) => void) | null = null;
/** server.ts and the jobs runtime call this once with the database folder. */
export function configureSiteGate(opts: { dir: string; onProblem?: (msg: string) => void }): void {
  gateDir = opts.dir;
  onProblem = opts.onProblem ?? null;
  maintCache = { at: 0, on: false };
  breakerCache = { at: 0, state: { level: 0, reason: "", by: "", at: 0 } };
}
export const maintenancePath = () => join(gateDir, "MAINTENANCE");
export const breakerPath = () => join(gateDir, "BREAKER");
const breakerLogPath = () => join(gateDir, "BREAKER.log");

let maintCache = { at: 0, on: false };
export function maintenanceOn(): boolean {
  if (!gateDir) return false;
  const t = now();
  if (t - maintCache.at > 3000) maintCache = { at: t, on: existsSync(maintenancePath()) };
  return maintCache.on;
}

let breakerCache: { at: number; state: BreakerState } = { at: 0, state: { level: 0, reason: "", by: "", at: 0 } };
let lastProblemAt = 0;
function parseBreaker(text: string): BreakerState | null {
  try {
    const j = JSON.parse(text) as Partial<BreakerState>;
    const level = Number(j.level);
    if (![0, 1, 2, 3].includes(level)) return null;
    return { level: level as BreakerLevel, reason: String(j.reason ?? ""), by: String(j.by ?? ""), at: Number(j.at ?? 0) || 0 };
  } catch {
    return null;
  }
}
export function breakerState(): BreakerState {
  if (!gateDir) return breakerCache.state;
  const t = now();
  if (t - breakerCache.at <= 2000) return breakerCache.state;
  breakerCache.at = t;
  if (!existsSync(breakerPath())) {
    breakerCache.state = { level: 0, reason: "", by: "", at: 0 };
    return breakerCache.state;
  }
  let parsed: BreakerState | null = null;
  try {
    parsed = parseBreaker(readFileSync(breakerPath(), "utf8"));
  } catch {
    parsed = null;
  }
  if (parsed) breakerCache.state = parsed;
  else if (onProblem && t - lastProblemAt > 10 * 60_000) {
    lastProblemAt = t;
    onProblem(`熔断文件 ${breakerPath()} 读不出或格式不对，按上次的档位 ${breakerCache.state.level} 处理。`);
  }
  return breakerCache.state;
}
export const breakerLevel = (): BreakerLevel => breakerState().level;

// ---- the decision ----------------------------------------------------------------------------

export function categoryOf(action: string): ActionCategory | undefined {
  return Object.hasOwn(ACTION_CATEGORIES, action) ? ACTION_CATEGORIES[action] : undefined;
}

/** Maintenance: the admin keeps working; a few customer reads stay open (as before 2026-10-25). */
const MAINTENANCE_OPEN_CATEGORIES = new Set<ActionCategory>(["admin_read", "admin_write", "admin_payout", "owner_only", "auth"]);
export const MAINTENANCE_OPEN_ACTIONS = new Set([
  "getStorefront", "getContactMethods", "listCards",
  // main 2026-10-23 / 10-25: the legal pages and the main site's Alipay page for agent-site orders stay open in maintenance
  "getLegalDocument", "getLegalVersions", "getPayHandoff", "payHandoffAlipay",
]);

/**
 * Breaker matrix: the categories still OPEN at each level. Level 0 opens
 * everything. L3 (熔断) owns this table; the foundation ships the plan's
 * defaults: 1 停接单, 2 停出货, 3 全站锁定 (owner entrance, callbacks only).
 */
export const BREAKER_OPEN: Record<1 | 2 | 3, Set<ActionCategory>> = {
  1: new Set<ActionCategory>(["public_read", "customer", "delivery", "card_reveal", "agent", "wholesaler", "referral", "payout", "admin_payout", "admin_read", "admin_write", "owner_only", "auth", "callback_internal"]),
  2: new Set<ActionCategory>(["public_read", "customer", "agent", "referral", "admin_payout", "admin_read", "admin_write", "owner_only", "auth", "callback_internal"]),
  3: new Set<ActionCategory>(["admin_payout", "admin_read", "admin_write", "owner_only", "auth", "callback_internal"]),
};

/**
 * L3 熔断 (清单 A 第 6 条): single actions closed from a LOWER level than their
 * category says. `ownerMay`: the owner's own single manual handling still passes
 * (server.ts checks the caller and audits it as breaker.owner_override); every
 * other key, session or partner is refused.
 *   level ≥ 2 pauses: refunds, marking settlements / payouts paid, resending the
 *   delivery email, an agent cancelling or changing an order, buying stock.
 */
export const BREAKER_ACTION_RULES: Record<string, { closedFrom: 1 | 2 | 3; ownerMay: boolean }> = {
  refundOrder: { closedFrom: 2, ownerMay: true },
  adminCreateRefund: { closedFrom: 2, ownerMay: true },
  adminUpdateRefundStatus: { closedFrom: 2, ownerMay: true },
  adminRefundCardRecord: { closedFrom: 2, ownerMay: true },
  adminRefundGptSubscription: { closedFrom: 2, ownerMay: true },
  adminMarkSettlementPaid: { closedFrom: 2, ownerMay: true },
  adminBatchMarkSettled: { closedFrom: 2, ownerMay: true },
  adminResendDeliveryEmail: { closedFrom: 2, ownerMay: true },
  adminProcessRestockTasks: { closedFrom: 2, ownerMay: true },
  adminTriggerRestock: { closedFrom: 2, ownerMay: true },
  agentCancelOrder: { closedFrom: 2, ownerMay: false },
  agentUpdateProof: { closedFrom: 2, ownerMay: false },
};

export const GATE_MESSAGES = {
  maintenance: { error: "maintenance", message: "系统升级中，暂停服务" },
  breaker: { error: "circuit_open", message: "系统临时维护，暂停下单。已付款的订单不受影响，恢复后自动发货并邮件通知。" },
  // what agents (and later promoters) see in their portal (清单 A 第 9 条)
  breakerPartner: { error: "circuit_open", message: "平台临时维护" },
} as const;
const PARTNER_CATEGORIES = new Set<ActionCategory>(["agent", "referral", "payout"]);

export type GateDecision = { ok: true } | { ok: false; why: "maintenance" | "breaker"; status: 503; body: { error: string; message: string }; ownerMay?: boolean };

/** The one check in the /actions dispatcher. */
export function gateCheck(action: string): GateDecision {
  const cat = categoryOf(action);
  const level = breakerLevel();
  const refuse = (ownerMay = false): GateDecision => ({ ok: false, why: "breaker", status: 503, body: { ...(cat && PARTNER_CATEGORIES.has(cat) ? GATE_MESSAGES.breakerPartner : GATE_MESSAGES.breaker) }, ...(ownerMay ? { ownerMay: true } : {}) });
  if (level >= 1 && (!cat || !BREAKER_OPEN[level as 1 | 2 | 3].has(cat))) return refuse();
  const rule = Object.hasOwn(BREAKER_ACTION_RULES, action) ? BREAKER_ACTION_RULES[action] : undefined;
  if (rule && level >= rule.closedFrom) return refuse(rule.ownerMay);
  if (maintenanceOn() && !(MAINTENANCE_OPEN_ACTIONS.has(action) || (cat && MAINTENANCE_OPEN_CATEGORIES.has(cat)))) return { ok: false, why: "maintenance", status: 503, body: { ...GATE_MESSAGES.maintenance } };
  return { ok: true };
}

// ---- HTTP routes outside /actions (商品分享 /p/<id>, /r/<code>/p/<id>) ----------------------------
// Registered here like the actions: a link-preview card (public facts of one product, for
// crawlers) stays open in maintenance and at every breaker level; a person's redirect into the
// shop is a page and closes exactly when the storefront pages do (maintenance or level 3).
export type GateRoute = "share_card" | "share_redirect";
export const ROUTE_CATEGORIES: Record<GateRoute, "always_open" | "page"> = { share_card: "always_open", share_redirect: "page" };
export function routeOpen(route: GateRoute): boolean {
  if (ROUTE_CATEGORIES[route] === "always_open") return true;
  return !(maintenanceOn() || breakerLevel() >= 3);
}

// ---- writing the breaker (owner entrance, Telegram, server command) ---------------------------

export type BreakerChange = { level: BreakerLevel; reason: string; by: string; via: "owner" | "telegram" | "server" | "auto" };
/**
 * Write a new level. Telegram and automatic rules may only RAISE the level;
 * lowering is the owner's (L3 adds the checklist + breaker TOTP in front).
 * Appends to BREAKER.log, writes an audit row. The caller alerts (alerts.emit "breaker").
 */
export function setBreaker(ctx: Ctx, change: BreakerChange): { ok: true; from: BreakerLevel } | { ok: false; reason: string } {
  if (!gateDir) return { ok: false, reason: "gate_not_configured: 闸门目录没有设置" };
  breakerCache.at = 0;
  const from = breakerLevel();
  if ((change.via === "telegram" || change.via === "auto") && change.level <= from) return { ok: false, reason: "breaker_raise_only: Telegram 和自动规则只能升档，不能降档或解除" };
  if (change.via === "auto" && change.level > 2) return { ok: false, reason: "breaker_auto_max_2: 自动熔断最高 2 档" };
  const state: BreakerState = { level: change.level, reason: change.reason.slice(0, 500), by: change.by.slice(0, 120), at: now() };
  const tmp = `${breakerPath()}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, breakerPath());
  appendFileSync(breakerLogPath(), `${JSON.stringify({ ...state, from, via: change.via })}\n`);
  breakerCache = { at: now(), state };
  auditRow(ctx, change.by || "system", "breaker.set", `level:${change.level}`, { from, to: change.level, reason: state.reason, via: change.via }, { operatorType: change.via === "auto" ? "system" : "owner", operatorId: change.by });
  notePauseState(ctx);
  return { ok: true, from };
}

/** L3: one more line in the append-only BREAKER.log (local breakers, automatic hits, cancels). */
export function appendBreakerLog(entry: Record<string, unknown>): void {
  if (!gateDir) return;
  try {
    appendFileSync(breakerLogPath(), `${JSON.stringify({ at: now(), ...entry })}\n`);
  } catch { /* the audit row is the record */ }
}

// ---- timeout clocks stand still while the site is closed --------------------------------------

export function gatePausedNow(): boolean {
  return maintenanceOn() || breakerLevel() >= 1;
}
type Pause = { from: number; to: number | null };
function loadPauses(ctx: Ctx): Pause[] {
  try {
    const row = sq(ctx).query("SELECT value FROM job_state WHERE key = 'site_gate_pauses'").get() as { value: string } | null;
    const v = row ? (JSON.parse(row.value) as Pause[]) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
/** Record the open / close of a pause (called by the server every 30 s, by the timeout jobs, and on breaker writes). */
export function notePauseState(ctx: Ctx): void {
  try {
    const list = loadPauses(ctx);
    const open = list.length > 0 && list[list.length - 1]!.to === null;
    const paused = gatePausedNow();
    if (paused === open) return;
    if (paused) list.push({ from: now(), to: null });
    else list[list.length - 1]!.to = now();
    sq(ctx).query("INSERT INTO job_state (key, value) VALUES ('site_gate_pauses', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(list.slice(-50)));
  } catch { /* job_state missing in a very old DB: no pause bookkeeping */ }
}
/** Milliseconds of [from, to] during which the site was closed. */
export function pausedMsBetween(ctx: Ctx, from: number, to = now()): number {
  notePauseState(ctx);
  let ms = 0;
  for (const p of loadPauses(ctx)) {
    const a = Math.max(from, p.from), b = Math.min(to, p.to ?? to);
    if (b > a) ms += b - a;
  }
  return ms;
}

/** Status for the admin panel and the Telegram 「状态」 command. */
export function gateStatus(): { maintenance: boolean; breaker: BreakerState } {
  return { maintenance: maintenanceOn(), breaker: breakerState() };
}
