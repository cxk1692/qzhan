// L3 · 熔断: the per-request part of the gate (server.ts dispatchAction calls it once the
// arguments and the session are known). The site level itself is decided earlier, from the
// BREAKER file, by gateCheck (core/site_gate.ts); this adds what needs the request:
//   - the owner's own single manual handling at level ≥ 2 (refund, mark paid, resend the delivery
//     email …): passes for the owner, audited as breaker.owner_override; refused for anyone else;
//   - local breakers: a stopped spec or coupon refuses new orders for it; 退款 / 结算打款 / AI 客服
//     feature stops; a paused wholesaler (all, or one); all agents paused; a locked login;
//     a frozen admin key; the order-surge limit (人机验证必填 + 同 IP 10 分钟最多 3 单);
//   - the counters some rules read: failed logins, admin money actions (by credential and IP).
// Fast path: with no local breaker open and no override needed, it only notes the counters.
import { createHash } from "node:crypto";
import type { Ctx } from "../space-sdk";
import { resolveCaller, wholesalerByKey } from "../actions";
import type { SessionInfo } from "../auth";
import { categoryOf } from "../core/site_gate";
import { activeLocalBreakers, localBreakerFor, noteSignal, scopeHash } from "../core/breaker";
import { auditRow, now, sq } from "../core/db";

export type GateRefusal = { status: number; body: unknown };
const circuit = (message: string, error = "circuit_open"): GateRefusal => ({ status: 503, body: { error, message } });

const REFUND_ACTIONS = new Set(["refundOrder", "adminCreateRefund", "adminUpdateRefundStatus", "adminRefundCardRecord", "adminRefundGptSubscription"]);
// adminMarkPayoutLinePaid: the one weekly payout list (promoters, lottery cash) — added in phase5-merge.md
const PAYOUT_ACTIONS = new Set(["adminMarkSettlementPaid", "adminBatchMarkSettled", "agentConfirmSettlement", "adminMarkPayoutLinePaid"]);
const AI_ACTIONS = new Set(["aiSupportAsk", "aiSupportHandoff"]);
/** admin actions that move money (counted per credential for the admin_money_ops / admin_new_ip rules) */
export const MONEY_ADMIN_ACTIONS = new Set([
  "refundOrder", "adminCreateRefund", "adminUpdateRefundStatus", "adminRefundCardRecord", "adminRefundGptSubscription",
  "confirmPaid", "confirmCardApplicationPaid", "confirmCardRechargePaid", "adminBatchConfirmAlipay", "adminVerifyProof", "adminQuickVerifyCardProof",
  "adminMarkSettlementPaid", "adminBatchMarkSettled", "adminRechargeWholesaler",
]);
const ADMIN_CATEGORIES = new Set(["admin_read", "admin_write", "admin_payout", "owner_only"]);

/** The credential an admin request carries, as a stable id that never contains the key. */
export function credentialOf(args: Record<string, unknown>, session: SessionInfo | null): string {
  if (session) return `${session.kind}:${session.identityId}`;
  const k = typeof args.apiKey === "string" ? args.apiKey.trim() : "";
  return k ? `key:${scopeHash(k)}` : "";
}
export const loginScope = (identity: unknown, login: unknown) => scopeHash(`${String(identity ?? "")}:${String(login ?? "").trim().toLowerCase()}`);
const ipTag = (ip: string) => (ip ? createHash("sha256").update(`ip:${ip}`).digest("hex").slice(0, 12) : "");

async function isOwner(ctx: Ctx, args: Record<string, unknown>, session: SessionInfo | null): Promise<boolean> {
  if (session) return session.kind === "owner";
  const k = typeof args.apiKey === "string" ? args.apiKey : "";
  return !!k && !!(await resolveCaller(ctx, k))?.isOwner;
}

export async function breakerRequestGate(ctx: Ctx, name: string, args: Record<string, unknown>, info: { ip: string; session: SessionInfo | null; ownerMay: boolean }): Promise<GateRefusal | null> {
  const cat = categoryOf(name);
  // 1. level ≥ 2 single actions: the owner's own handling passes
  if (info.ownerMay) {
    if (!(await isOwner(ctx, args, info.session))) return circuit("系统临时维护，这个操作暂停了（只有店主本人可以单笔处理）");
    auditRow(ctx, "owner", "breaker.owner_override", name, { cred: credentialOf(args, info.session) }, { operatorType: "owner" });
  }
  const open = activeLocalBreakers(ctx);
  if (open.length === 0) return null;
  const has = (scope: string) => open.some((r) => r.scope_type === scope);

  // 2. features
  const feature = (f: string) => localBreakerFor(ctx, "feature", f);
  if (REFUND_ACTIONS.has(name) && feature("refund") && !info.ownerMay) {
    if (!(await isOwner(ctx, args, info.session))) return circuit("退款暂时暂停（熔断），只有店主本人可以单笔处理");
    auditRow(ctx, "owner", "breaker.owner_override", name, { feature: "refund" }, { operatorType: "owner" });
  }
  if (PAYOUT_ACTIONS.has(name) && feature("payout") && !info.ownerMay) {
    if (name === "agentConfirmSettlement" || !(await isOwner(ctx, args, info.session))) return circuit(name === "agentConfirmSettlement" ? "平台临时维护" : "结算和打款暂时暂停（熔断），只有店主本人可以单笔处理");
    auditRow(ctx, "owner", "breaker.owner_override", name, { feature: "payout" }, { operatorType: "owner" });
  }
  if (AI_ACTIONS.has(name) && feature("ai_chat")) return circuit("AI 客服暂时关闭，请用页面上的联系方式找人工客服");

  // 3. new orders: a stopped spec, a stopped coupon, the order-surge limit
  if (cat === "order_create" || name === "previewCoupon") {
    const specIds: number[] = [];
    if (typeof args.specId === "number") specIds.push(args.specId);
    if (Array.isArray(args.items)) for (const it of args.items as { specId?: unknown }[]) if (typeof it?.specId === "number") specIds.push(it.specId);
    for (const sid of specIds) {
      const b = localBreakerFor(ctx, "spec", String(sid));
      if (b && b.action !== "hide") return circuit("这个商品暂时停售，请稍后再来");
    }
    const code = typeof args.couponCode === "string" ? args.couponCode.trim() : typeof args.code === "string" ? args.code.trim() : "";
    if (code && localBreakerFor(ctx, "coupon", code)) return circuit("这张优惠券暂时停用", "coupon_paused");
    if (cat === "order_create" && feature("order_surge")) {
      if (!(typeof args.turnstileToken === "string" && args.turnstileToken.trim())) return { status: 400, body: { error: "turnstile_required", message: "请先完成人机验证再下单" } };
      if (info.ip) {
        const n = (sq(ctx).query("SELECT COUNT(*) AS n FROM orders WHERE ip = ? AND created_at >= ?").get(info.ip, now() - 10 * 60_000) as { n: number }).n;
        if (n >= 3) return { status: 429, body: { error: "rate_limited", message: "下单太频繁，请 10 分钟后再试" } };
      }
    }
  }

  // 4. partners
  if (cat === "wholesaler" && has("wholesaler")) {
    if (localBreakerFor(ctx, "wholesaler", "*")) return circuit("系统临时维护，批发接口暂停");
    const key = typeof args.wholesalerKey === "string" ? args.wholesalerKey : "";
    const w = key ? await wholesalerByKey(ctx, key) : undefined;
    if (w && localBreakerFor(ctx, "wholesaler", String(w.id))) return circuit("系统临时维护，批发接口暂停");
  }
  if (cat === "agent" && open.some((r) => r.scope_type === "agent" && r.scope_id === "*")) return circuit("平台临时维护");

  // 5. a locked login / a frozen admin key
  if (name === "authLogin" && has("login") && localBreakerFor(ctx, "login", loginScope(args.identity, args.login))) {
    return { status: 200, body: { data: { ok: false, reason: "account_locked: 登录失败次数太多，这个账号锁定 30 分钟", needsTotp: false, setup: "" } } };
  }
  if (cat && ADMIN_CATEGORIES.has(cat) && has("admin_key")) {
    const cred = credentialOf(args, info.session);
    if (cred && !cred.startsWith("owner:") && localBreakerFor(ctx, "admin_key", cred) && !(await isOwner(ctx, args, info.session))) {
      return { status: 200, body: { data: { ok: false, reason: "account_frozen: 这个后台账号因为异常操作被冻结，请联系店主" } } };
    }
  }
  return null;
}

/** After the handler: the counters the login and admin rules read. Never throws. */
export function noteActionResult(ctx: Ctx, name: string, args: Record<string, unknown>, result: unknown, info: { ip: string; session: SessionInfo | null }): void {
  try {
    const r = (result ?? {}) as { ok?: unknown; reason?: unknown };
    if (name === "authLogin" && r.ok === false && typeof r.reason === "string" && /^(bad_login|bad_totp)/.test(r.reason)) {
      const login = String(args.login ?? "").trim().toLowerCase();
      const masked = login.length > 3 ? `${login.slice(0, 2)}***${login.slice(login.indexOf("@") > 0 ? login.indexOf("@") : login.length)}` : "***";
      noteSignal(ctx, "login_fail", loginScope(args.identity, args.login), 1, `${String(args.identity ?? "")}:${masked}`);
    }
    if (MONEY_ADMIN_ACTIONS.has(name) && r.ok === true) {
      const cred = credentialOf(args, info.session);
      if (cred) noteSignal(ctx, "admin_money", cred, 1, ipTag(info.ip));
    }
  } catch { /* counters never break a request */ }
}
