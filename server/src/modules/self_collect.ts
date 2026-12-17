// 合作分站自有收款 · 规则和钱 (L5; docs/refactor/phase5-self-collect.md; 清单 docs/plans/合作伙伴自有收款-开发清单.md).
//
// The agent collects the customer's full payment itself and owes the platform
// its share: 平台应得 = 顾客实付 − 该单合作分成 (the commission formula is not
// changed). The agent prepays (like a wholesaler); at order time the platform's
// share is FROZEN in the agent's prepaid balance, DEDUCTED when the payment is
// confirmed and RELEASED when the order is cancelled. Not enough balance for an
// order → the agent's methods are not offered for it.
//
// Four kinds of collection:
//   qr_alipay / qr_wechat  personal QR code; the agent confirms each order by hand (limits, daily TOTP)
//   usdt                   the agent's own EVM 0x address; the USDT engine verifies (owner agent:<id>)
//   alipay                 an official Alipay instance owned by the agent (api_instances.owner_agent_id)
//   gateway                a Xunhu / ZPay instance owned by the agent; its callback confirms
// Everything sits behind agent_self_collect_enabled (default 0): while it is 0
// no method is offered and nothing here changes what the shop does.
//
// This file is imported by actions.ts (so both the web and the jobs process
// register the steps below). It only uses actions.ts functions inside function
// bodies (the two files import each other).
import type { Ctx } from "../space-sdk";
import { auditRow, now, randomId, settingRaw, sq, tx } from "../core/db";
import { on } from "../core/events";
import { registerCancelStep, cancelUnpaid, timeoutsPaused } from "../core/cancel";
import { transition } from "../core/order_state";
import { addHold, releaseHolds } from "../core/holds";
import { balanceMove, balanceOf, clawback } from "../core/ledgers";
import { settingValue } from "../core/settings_registry";
import { selfCollectStopped } from "../core/breaker"; // L3 熔断 (phase5-merge.md; one agent: phase5-breaker-rules.md)
import { currentSite } from "../core/site";
import { emit as emitAlert } from "../core/alerts";
import { registerMethodRule, registerUsdtOnlyThreshold } from "../core/allowed_methods";
import { depositCompensate, depositLocked, depositRecord, depositRequired, registerDepositRequirement } from "../core/agent_deposit";
import { paymentItems, type PaymentRow } from "../core/payments";
import { chainsForOwner, engineOn, registerOwnerGuard } from "../chain/engine";

export const SC_METHODS = ["qr_alipay", "qr_wechat", "usdt", "alipay", "gateway"] as const;
export type ScMethod = (typeof SC_METHODS)[number];
export const isScMethod = (m: string): m is ScMethod => (SC_METHODS as readonly string[]).includes(m);
export const SC_METHOD_LABEL: Record<ScMethod, string> = { qr_alipay: "支付宝收款码", qr_wechat: "微信收款码", usdt: "USDT", alipay: "支付宝", gateway: "微信 / 支付宝（聚合）" };
/** The method key in allowedMethods for an agent's own method (the product's methods are untouched). */
export const scRuleKey = (m: ScMethod) => `sc:${m}`;
/** orders.payment_method of a QR-code order (gateway / USDT orders use the gateway's own key). */
export const QR_METHOD_KEY: Record<"qr_alipay" | "qr_wechat", string> = { qr_alipay: "agent_qr_alipay", qr_wechat: "agent_qr_wechat" };
export const isQrMethodKey = (k: string | null | undefined) => k === QR_METHOD_KEY.qr_alipay || k === QR_METHOD_KEY.qr_wechat;
/** payment_status of a QR-code order waiting for the agent (kept out of the platform's proof queue and patrols). */
export const MANUAL_WAIT = "待合作伙伴确认";

export function scOn(ctx: Ctx): boolean {
  return settingValue(ctx, "agent_self_collect_enabled") === "1";
}
export const agentOfCollector = (collector: string | null | undefined): number | null => {
  const m = /^agent:(\d+)$/.exec(String(collector ?? ""));
  return m ? Number(m[1]) : null;
};

// ---- money accounts -------------------------------------------------------------------------------
// The deposit is the ONE shared account (core/agent_deposit.ts, also the certified tier's ¥1,000);
// the prepaid balance that pays the platform's share is agent_prepay (available / frozen).

export const PREPAY_ACCOUNT = (agentId: number | string) => ({ kind: "agent_prepay" as const, id: agentId });
export const depositHeldFen = depositLocked;
export const depositRequiredFen = depositRequired;
export function prepayOf(ctx: Ctx, agentId: number): { availableFen: number; frozenFen: number } {
  return { availableFen: balanceOf(ctx, PREPAY_ACCOUNT(agentId), "available").cnyFen, frozenFen: balanceOf(ctx, PREPAY_ACCOUNT(agentId), "frozen").cnyFen };
}
/** Money the agent paid in: first tops the deposit up to what is required, the rest goes to the prepaid balance. */
export function recordAgentTopup(ctx: Ctx, agentId: number, fen: number, opts: { ref: string; note: string; by: string; toDepositFirst?: boolean }): { depositFen: number; prepayFen: number } {
  const amount = Math.round(fen);
  if (!(amount > 0)) throw new Error("topup_amount");
  return tx(ctx, () => {
    const gap = opts.toDepositFirst === false ? 0 : Math.max(0, depositRequired(ctx, agentId) - depositLocked(ctx, agentId));
    const depositFen = Math.min(gap, amount);
    const prepayFen = amount - depositFen;
    if (depositFen > 0 && !depositRecord(ctx, agentId, depositFen, { ref: opts.ref, note: `保证金：${opts.note}`, by: opts.by }).ok) throw new Error("deposit_lock_failed");
    if (prepayFen > 0) balanceMove(ctx, PREPAY_ACCOUNT(agentId), "credit", { cnyFen: prepayFen }, { ref: opts.ref, note: opts.note, by: opts.by });
    auditRow(ctx, opts.by, "self_collect.topup", `agent:${agentId}`, { fen: amount, depositFen, prepayFen, ref: opts.ref, note: opts.note }, { operatorType: opts.by === "system" ? "system" : "owner", operatorId: opts.by });
    return { depositFen, prepayFen };
  });
}
registerDepositRequirement("self_collect", (ctx, agentId) => {
  const p = sq(ctx).query("SELECT deposit_required_fen AS f FROM agent_sc_profiles WHERE agent_id = ?").get(agentId) as { f: number | null } | null;
  if (!p) return 0;
  if (p.f != null) return Math.max(0, Number(p.f));
  return Math.max(0, Math.round((Number(settingValue(ctx, "agent_sc_deposit_cny")) || 0) * 100));
});

// ---- profile ------------------------------------------------------------------------------------

export type ScProfile = {
  agent_id: number; enabled: number; methods: string; deposit_required_fen: number | null; usdt_only_threshold_fen: number | null;
  tier: number; tier_since: number; limit_orders_day: number | null; limit_fen_day: number | null; limit_qty_spec_day: number | null;
  frozen: number; frozen_reason: string; frozen_at: number | null; manual_paused: number; manual_paused_reason: string;
  low_balance_alert_at: number | null; notes: string; created_at: number; updated_at: number;
};
export function profileOf(ctx: Ctx, agentId: number): ScProfile | null {
  return sq(ctx).query("SELECT * FROM agent_sc_profiles WHERE agent_id = ?").get(agentId) as ScProfile | null;
}
export function ensureProfile(ctx: Ctx, agentId: number): ScProfile {
  sq(ctx).query("INSERT OR IGNORE INTO agent_sc_profiles (agent_id, tier_since, created_at, updated_at) VALUES (?, ?, ?, ?)").run(agentId, now(), now(), now());
  return profileOf(ctx, agentId)!;
}
export const profileMethods = (p: ScProfile | null): ScMethod[] => String(p?.methods ?? "").split(",").map((s) => s.trim()).filter(isScMethod);

type AgentLite = { id: number; name: string; email: string; status: string; ref_code: string; link_enabled: number; custom_domain: string; goods_rate_pct: string; commission_ratio: string };
export function agentLite(ctx: Ctx, id: number): AgentLite | null {
  return sq(ctx).query("SELECT id, name, email, status, ref_code, link_enabled, custom_domain, goods_rate_pct, commission_ratio FROM agents WHERE id = ?").get(id) as AgentLite | null;
}
function parentOf(ctx: Ctx, childId: number): AgentLite | null {
  const link = sq(ctx).query("SELECT parent_agent_id AS p FROM agent_children WHERE child_agent_id = ?").get(childId) as { p: number } | null;
  if (!link) return null;
  const a = agentLite(ctx, link.p);
  return a && a.status === "approved" ? a : null;
}

// ---- receiving details an agent has now ---------------------------------------------------------

export type QrAccount = { id: number; agent_id: number; kind: string; payee_name: string; image_url: string; status: string; activated_at: number | null };
export function activeQr(ctx: Ctx, agentId: number, kind: "qr_alipay" | "qr_wechat"): QrAccount | null {
  return sq(ctx).query("SELECT * FROM agent_sc_accounts WHERE agent_id = ? AND kind = ? AND status = 'active' ORDER BY id DESC LIMIT 1").get(agentId, kind) as QrAccount | null;
}
type InstanceLite = { key: string; type: string; enabled: number; mode: string; owner_agent_id: number; config_json: string; base_url: string; name: string };
export function agentInstances(ctx: Ctx, agentId: number): InstanceLite[] {
  return sq(ctx).query("SELECT key, type, enabled, mode, owner_agent_id, config_json, base_url, name FROM api_instances WHERE owner_agent_id = ? ORDER BY id").all(agentId) as InstanceLite[];
}
export function instanceOwner(ctx: Ctx, key: string | null | undefined): number {
  if (!key) return 0;
  const r = sq(ctx).query("SELECT owner_agent_id AS o FROM api_instances WHERE key = ?").get(key) as { o: number } | null;
  return Number(r?.o ?? 0) || 0;
}
const parseCfg = (j: string | null | undefined): Record<string, unknown> => { try { const v = JSON.parse(j || "{}"); return v && typeof v === "object" ? v as Record<string, unknown> : {}; } catch { return {}; } };

/** Same fingerprint as actions.ts alipayFingerprint (a self-check counts only for the keys it ran on). */
async function alipayReady(row: InstanceLite): Promise<boolean> {
  const { createHash } = await import("node:crypto");
  const c = parseCfg(row.config_json);
  const fp = createHash("sha256").update([c.app_id, c.alipay_public_key, c.api_secret_enc ?? c.api_secret, row.base_url].map((v) => String(v ?? "")).join("\n")).digest("hex").slice(0, 16);
  const t = (c.self_test ?? {}) as { ok?: unknown; fp?: unknown };
  return t.ok === true && t.fp === fp;
}
/** A Xunhu / ZPay instance passed its self-check payment for the keys it has now. */
export async function gatewayFingerprint(row: { config_json: string; base_url: string }): Promise<string> {
  const { createHash } = await import("node:crypto");
  const c = parseCfg(row.config_json);
  return createHash("sha256").update([c.api_key_enc ?? c.api_key, c.api_secret_enc ?? c.api_secret, row.base_url].map((v) => String(v ?? "")).join("\n")).digest("hex").slice(0, 16);
}
async function gatewayReady(row: InstanceLite): Promise<boolean> {
  const t = (parseCfg(row.config_json).sc_self_test ?? {}) as { ok?: unknown; fp?: unknown };
  return t.ok === true && t.fp === (await gatewayFingerprint(row));
}
async function usableInstance(ctx: Ctx, agentId: number, kind: "alipay" | "gateway"): Promise<InstanceLite | null> {
  for (const r of agentInstances(ctx, agentId)) {
    if (r.enabled !== 1 || r.mode !== "live") continue;
    if (kind === "alipay" && r.type === "alipay_wap" && (await alipayReady(r))) return r;
    if (kind === "gateway" && (r.type === "xunhu" || r.type === "zpay") && (await gatewayReady(r))) return r;
  }
  return null;
}

export type MethodState = { method: ScMethod; label: string; ticked: boolean; ready: boolean; why: string; instanceKey: string };
export type Readiness = { on: boolean; enabled: boolean; frozen: boolean; depositOk: boolean; depositHeldFen: number; depositRequiredFen: number; availableFen: number; frozenFen: number; methods: MethodState[]; usable: ScMethod[]; why: string };

/** What an agent can offer right now, and why not. */
export async function readiness(ctx: Ctx, agentId: number): Promise<Readiness> {
  const p = profileOf(ctx, agentId);
  const ticked = new Set(profileMethods(p));
  const held = depositHeldFen(ctx, agentId), need = depositRequiredFen(ctx, agentId);
  const bal = prepayOf(ctx, agentId);
  const on = scOn(ctx);
  const base = { on, enabled: (p?.enabled ?? 0) === 1, frozen: (p?.frozen ?? 0) === 1, depositOk: held >= need, depositHeldFen: held, depositRequiredFen: need, availableFen: bal.availableFen, frozenFen: bal.frozenFen };
  // L3 熔断 (phase5-breaker.md, wired in phase5-merge.md): the feature breaker takes every agent method away;
  // a breaker on this one agent (an automatic rule, phase5-breaker-rules.md) takes this agent's away
  const why = !on ? "总开关没打开" : selfCollectStopped(ctx, agentId) ?"平台临时维护，暂停店主收款" : !base.enabled ? "平台还没给这个合作伙伴开自有收款" : base.frozen ? `已冻结：${p?.frozen_reason || "平台暂停"}` : !base.depositOk ? `保证金不足（需要 ¥${(need / 100).toFixed(2)}，现有 ¥${(held / 100).toFixed(2)}）` : "";
  const methods: MethodState[] = [];
  for (const m of SC_METHODS) {
    let ready = false, mwhy = "", instanceKey = "";
    if (!ticked.has(m)) mwhy = "平台没有勾选这种方式";
    else if (m === "qr_alipay" || m === "qr_wechat") {
      if ((p?.manual_paused ?? 0) === 1) mwhy = `手动收款已暂停：${p?.manual_paused_reason || "异常"}`;
      else if (!activeQr(ctx, agentId, m)) mwhy = "还没有生效的收款码（上传后 24 小时生效）";
      else ready = true;
    } else if (m === "usdt") {
      if (!engineOn(ctx)) mwhy = "USDT 自动收款还没打开";
      else if (chainsForOwner(ctx, `agent:${agentId}`).length === 0) mwhy = "还没有生效的 USDT 地址（填写后 24 小时生效）";
      else ready = true;
    } else {
      const inst = await usableInstance(ctx, agentId, m);
      if (!inst) mwhy = m === "alipay" ? "还没有通过自检的支付宝账号" : "还没有通过自检的聚合收款账号";
      else { ready = true; instanceKey = inst.key; }
    }
    methods.push({ method: m, label: SC_METHOD_LABEL[m], ticked: ticked.has(m), ready: ready && !why, why: why || mwhy, instanceKey });
  }
  return { ...base, methods, usable: methods.filter((x) => x.ready).map((x) => x.method), why };
}

// ---- which agent sells on this request ----------------------------------------------------------

/**
 * The agent whose own methods this request may see: the request must come in on
 * an agent's own domain (never the main site, never another agent's site); the
 * seller is that agent, or one of its second-level agents selling there under
 * /r/<code>.
 */
export function sellerForRequest(ctx: Ctx, agentRef: string | null | undefined): number | null {
  const site = currentSite();
  if (site.agentId == null) return null;
  const code = String(agentRef ?? "").trim();
  if (!code) return site.agentId;
  const a = sq(ctx).query("SELECT id, status, link_enabled FROM agents WHERE ref_code = ?").get(code) as { id: number; status: string; link_enabled: number } | null;
  if (!a || a.status !== "approved" || (a.link_enabled ?? 1) !== 1) return site.agentId;
  if (a.id === site.agentId) return a.id;
  const parent = parentOf(ctx, a.id);
  return parent && parent.id === site.agentId ? a.id : null;
}

// ---- products ------------------------------------------------------------------------------------

type SpecLite = { id: number; name: string; inventoryMode?: string; inventory_mode?: string; isSourced?: number | null; commissionStream?: string | null; priceYuan?: number };
function availableCodes(ctx: Ctx, specId: number): number {
  return (sq(ctx).query("SELECT COUNT(*) AS n FROM voucher_codes c WHERE c.status = 'available' AND (c.spec_id = ? OR c.pool_id IN (SELECT id FROM voucher_pools WHERE spec_id = ?))").get(specId, specId) as { n: number }).n;
}
function openReservations(ctx: Ctx, specId: number): number {
  return (sq(ctx).query("SELECT COUNT(*) AS n FROM agent_sc_orders WHERE spec_id = ? AND state = 'frozen'").get(specId) as { n: number }).n;
}
/** 第一版只开卡密类商品; a self-collected order takes at most agent_sc_stock_share_pct of the live stock; low / sold out → not sold. */
export function specRefusal(ctx: Ctx, spec: SpecLite, units = 1): string | null {
  const mode = spec.inventoryMode ?? spec.inventory_mode ?? "";
  if (mode !== "pool" || spec.isSourced === 1 || spec.commissionStream === "gpt_topup") return "self_collect_product: 这个商品不能用店主收款，请换一种付款方式";
  const n = availableCodes(ctx, spec.id);
  if (n < 20) return "self_collect_low_stock: 这个商品库存不多，暂时不能用店主收款，请换一种付款方式";
  const pct = Math.max(0, Math.min(100, Number(settingValue(ctx, "agent_sc_stock_share_pct")) || 0));
  if (openReservations(ctx, spec.id) + units > Math.floor((n * pct) / 100)) return "self_collect_stock_share: 这个商品现在用店主收款的人太多，请换一种付款方式";
  return null;
}

// ---- money: what the agent keeps, what the platform is owed ------------------------------------

function ratePct(a: AgentLite): number {
  const raw = String(a.goods_rate_pct ?? "");
  const v = Number(raw);
  if (raw !== "" && Number.isFinite(v)) return v;
  const legacy = Number(a.commission_ratio || 0) * 100;
  return Number.isFinite(legacy) ? legacy : 0;
}
const money2 = (n: number) => Math.round(n * 100) / 100;
/**
 * The agent's own commission on a goods order, yuan — the SAME formula
 * deliverPaid / accrueCommission use (actions.ts), so 平台应得 = 实付 − this.
 * The parent's cut (when the seller is a second-level agent) stays in the
 * platform's share: the platform still owes it to the parent (payables).
 */
export function ownCommissionYuan(ctx: Ctx, agentId: number, o: { payableYuan: number; baseYuan: number; markupYuan: number; parentMarkupYuan: number }): number {
  const agent = agentLite(ctx, agentId);
  if (!agent || !(o.payableYuan > 0)) return 0;
  const parent = parentOf(ctx, agentId);
  const ownRate = ratePct(agent);
  const parentRate = parent ? ratePct(parent) : 0;
  const rate = parent ? Math.min(ownRate, parentRate) : ownRate;
  if (o.markupYuan > 0) {
    const cut = Math.max(0, Math.min(100, Number(settingRaw(ctx, "agent_markup_platform_cut_pct", "0")) || 0));
    const parentMk = Math.min(o.markupYuan, Number(o.parentMarkupYuan) || 0);
    const total = (o.baseYuan * ownRate) / 100 + ((o.markupYuan - parentMk) * (100 - cut)) / 100;
    return Math.max(0, money2(total - (parent ? (o.baseYuan * (ownRate - rate)) / 100 : 0)));
  }
  return Math.max(0, money2((o.payableYuan * rate) / 100));
}

export type ScOrderRow = { order_id: string; agent_id: number; method: string; spec_id: number; cart_id: string | null; payable_fen: number; platform_share_fen: number; agent_share_fen: number; state: string; payer_note: string; confirmed_by: string; confirm_note: string; confirmed_at: number | null; created_at: number; updated_at: number };
export function scOrder(ctx: Ctx, orderId: string): ScOrderRow | null {
  return sq(ctx).query("SELECT * FROM agent_sc_orders WHERE order_id = ?").get(orderId) as ScOrderRow | null;
}
/** accrueCommission asks this: the agent that collected this sub-order itself (it kept its share at the till: no payable). */
export function selfCollectedBy(ctx: Ctx, sourceKind: string, sourceId: string): number | null {
  if (sourceKind !== "order") return null;
  try {
    const r = sq(ctx).query("SELECT agent_id FROM agent_sc_orders WHERE order_id = ?").get(sourceId) as { agent_id: number } | null;
    return r ? r.agent_id : null;
  } catch { return null; }
}

// ---- createOrder: the plan, the freeze ------------------------------------------------------------

export type ScPay = { id: number; specId: number; name: string; description: string; methodKey: string; boundInstanceKey: string; sortOrder: number };
export type ScPlan = { ok: true; agentId: number; collector: string; method: ScMethod; ruleKey: string; pay: ScPay; rowPatch: { collector: string; paymentStatus?: string } } | { ok: false; reason: string };

/** createOrder / createCart: can this order be paid to the seller itself with `choice`? */
export async function selfCollectPlan(ctx: Ctx, o: { choice: string; spec: SpecLite; agentRef?: string | null; addOn?: boolean; units?: number }): Promise<ScPlan> {
  if (!scOn(ctx)) return { ok: false, reason: "self_collect_off: 这种付款方式现在不能用，请换一种" };
  if (!isScMethod(o.choice)) return { ok: false, reason: "self_collect_method: 没有这种付款方式" };
  const agentId = sellerForRequest(ctx, o.agentRef);
  if (agentId == null) return { ok: false, reason: "self_collect_site: 这种付款方式只能在合作伙伴自己的网站上用" };
  if (o.addOn) return { ok: false, reason: "self_collect_addon: 加购开卡的订单不能用店主收款，请换一种付款方式" };
  const r = await readiness(ctx, agentId);
  const st = r.methods.find((m) => m.method === o.choice)!;
  if (!st.ready) return { ok: false, reason: `self_collect_unavailable: 店主暂时不能用这种方式收款，请换一种付款方式` };
  const why = specRefusal(ctx, o.spec, o.units ?? 1);
  if (why) return { ok: false, reason: why };
  const m = o.choice;
  const collector = `agent:${agentId}`;
  const base = { id: 0, specId: o.spec.id, description: "", sortOrder: 0 };
  let pay: ScPay;
  if (m === "qr_alipay" || m === "qr_wechat") pay = { ...base, name: SC_METHOD_LABEL[m], methodKey: QR_METHOD_KEY[m], boundInstanceKey: "" };
  else if (m === "usdt") pay = { ...base, name: "USDT", methodKey: "usdt", boundInstanceKey: "" };
  else {
    const inst = sq(ctx).query("SELECT key, type, name FROM api_instances WHERE key = ?").get(st.instanceKey) as { key: string; type: string; name: string };
    pay = { ...base, name: m === "alipay" ? "支付宝" : inst.type === "xunhu" ? "微信支付" : "聚合支付", methodKey: inst.type === "xunhu" ? "xunhu" : inst.type === "zpay" ? "zpay" : "alipay_wap", boundInstanceKey: inst.key };
  }
  const rowPatch: { collector: string; paymentStatus?: string } = { collector };
  if (m === "qr_alipay" || m === "qr_wechat") rowPatch.paymentStatus = MANUAL_WAIT;
  return { ok: true, agentId, collector, method: m, ruleKey: scRuleKey(m), pay, rowPatch };
}

/** Freeze the platform's share before the order row is written. Refuses when the prepaid balance is short. */
export function selfCollectFreeze(ctx: Ctx, plan: Extract<ScPlan, { ok: true }>, o: { orderId: string; payableYuan: number; baseYuan: number; markupYuan: number; parentMarkupYuan: number; specId: number; cartId?: string | null; couponHold?: boolean }): { ok: boolean; reason: string } {
  if (o.couponHold) return { ok: false, reason: "self_collect_coupon_hold: 这笔优惠券订单要人工审核，不能用店主收款，请换一种付款方式" };
  const payableFen = Math.round(o.payableYuan * 100);
  const agentShareFen = Math.min(payableFen, Math.round(ownCommissionYuan(ctx, plan.agentId, o) * 100));
  const platformShareFen = Math.max(0, payableFen - agentShareFen);
  try {
    tx(ctx, () => {
      const f = balanceMove(ctx, PREPAY_ACCOUNT(plan.agentId), "freeze", { cnyFen: platformShareFen }, { ref: o.orderId, note: "下单冻结平台应得", by: "system" });
      if (!f.ok) throw new Error("short");
      sq(ctx).query(`INSERT INTO agent_sc_orders (order_id, agent_id, method, spec_id, cart_id, payable_fen, platform_share_fen, agent_share_fen, state, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'frozen', ?, ?)`).run(o.orderId, plan.agentId, plan.method, o.specId, o.cartId ?? null, payableFen, platformShareFen, agentShareFen, now(), now());
    });
  } catch (e) {
    if (e instanceof Error && e.message === "short") {
      void lowBalanceNotice(ctx, plan.agentId, platformShareFen);
      return { ok: false, reason: "agent_balance_low: 店主暂时不能用这种方式收款，请换一种付款方式" };
    }
    throw e;
  }
  auditRow(ctx, "system", "self_collect.frozen", o.orderId, { agentId: plan.agentId, method: plan.method, payableFen, platformShareFen, agentShareFen }, { operatorType: "system" });
  return { ok: true, reason: "frozen" };
}

/** Put the frozen share back (cancel before payment, a cart that failed to build). Idempotent. */
export function selfCollectRelease(ctx: Ctx, orderIds: string[], reason: string): number {
  let n = 0;
  for (const id of orderIds) {
    const row = scOrder(ctx, id);
    if (!row || row.state !== "frozen") continue;
    const ok = tx(ctx, () => {
      if (sq(ctx).query("UPDATE agent_sc_orders SET state = 'released', updated_at = ? WHERE order_id = ? AND state = 'frozen'").run(now(), id).changes !== 1) return false;
      if (!balanceMove(ctx, PREPAY_ACCOUNT(row.agent_id), "release", { cnyFen: row.platform_share_fen }, { ref: id, note: `放回：${reason}`, by: "system" }).ok) throw new Error("release_failed");
      return true;
    });
    if (ok) { n++; auditRow(ctx, "system", "self_collect.released", id, { agentId: row.agent_id, fen: row.platform_share_fen, reason }, { operatorType: "system" }); }
  }
  return n;
}

/** Make sure the share is frozen again (money came for an order whose freeze was released). */
function refreeze(ctx: Ctx, row: ScOrderRow): boolean {
  if (row.state === "frozen") return true;
  if (row.state !== "released" && row.state !== "unfunded") return row.state === "deducted";
  try {
    return tx(ctx, () => {
      if (sq(ctx).query("UPDATE agent_sc_orders SET state = 'frozen', updated_at = ? WHERE order_id = ? AND state = ?").run(now(), row.order_id, row.state).changes !== 1) return false;
      if (!balanceMove(ctx, PREPAY_ACCOUNT(row.agent_id), "freeze", { cnyFen: row.platform_share_fen }, { ref: row.order_id, note: "到账后重新冻结", by: "system" }).ok) throw new Error("short");
      return true;
    });
  } catch (e) {
    if (e instanceof Error && e.message === "short") return false;
    throw e;
  }
}
function deduct(ctx: Ctx, row: ScOrderRow): boolean {
  return tx(ctx, () => {
    if (sq(ctx).query("UPDATE agent_sc_orders SET state = 'deducted', updated_at = ? WHERE order_id = ? AND state = 'frozen'").run(now(), row.order_id).changes !== 1) return false;
    if (!balanceMove(ctx, PREPAY_ACCOUNT(row.agent_id), "deduct", { cnyFen: row.platform_share_fen }, { ref: row.order_id, note: "付款确认，扣平台应得", by: "system" }).ok) throw new Error("deduct_failed");
    return true;
  });
}

/** The payment of a self-collected order was confirmed: deduct (re-freezing first if needed); can't → hold, no delivery. */
async function onPaid(ctx: Ctx, orderId: string): Promise<void> {
  const row = scOrder(ctx, orderId);
  if (!row || row.state === "deducted" || row.state === "returned" || row.state === "clawed") return;
  const fresh = refreeze(ctx, row) ? scOrder(ctx, orderId)! : null;
  if (fresh && fresh.state === "frozen" && deduct(ctx, fresh)) {
    auditRow(ctx, "system", "self_collect.deducted", orderId, { agentId: row.agent_id, fen: row.platform_share_fen }, { operatorType: "system" });
    void lowBalanceNotice(ctx, row.agent_id, 0);
    return;
  }
  // the money is in (the payment fact stands) but the platform's share cannot be taken: nothing goes out
  sq(ctx).query("UPDATE agent_sc_orders SET state = 'unfunded', updated_at = ? WHERE order_id = ? AND state != 'deducted'").run(now(), orderId);
  addHold(ctx, { kind: "order", id: orderId }, { source: "manual", reason: "合作伙伴自有收款：余额不够扣平台应得，等合作伙伴充值或站长处理" });
  transition(ctx, "order", orderId, { from: ["已支付"], set: { fulfillmentStatus: "需人工审核", updatedAt: now() } });
  await emitAlert(ctx, "agent_sc_unfunded", { subject: `【AI基地】合作伙伴自收款单扣不到平台应得 ${orderId}`, body: `合作伙伴 #${row.agent_id} 的订单 ${orderId} 已收款，但预存余额不够扣平台应得 ¥${(row.platform_share_fen / 100).toFixed(2)}。没有发货。请让合作伙伴充值后在后台「合作伙伴自有收款」点「重新扣款」，或决定放行（放行会从应付或保证金里扣回）。`, todo: { orderId, title: `合作伙伴自收款单扣不到平台应得 ${orderId}` } });
  auditRow(ctx, "system", "self_collect.unfunded", orderId, { agentId: row.agent_id, fen: row.platform_share_fen }, { operatorType: "system" });
}

export function retryFunding(ctx: Ctx, orderId: string, by: string): { ok: boolean; reason: string } {
  const row = scOrder(ctx, orderId);
  if (!row) return { ok: false, reason: "not_found" };
  if (row.state === "deducted") return { ok: true, reason: "already_deducted" };
  if (row.state !== "unfunded") return { ok: false, reason: `state_${row.state}` };
  if (!refreeze(ctx, row) || !deduct(ctx, scOrder(ctx, orderId)!)) {
    sq(ctx).query("UPDATE agent_sc_orders SET state = 'unfunded', updated_at = ? WHERE order_id = ? AND state = 'frozen'").run(now(), orderId);
    return { ok: false, reason: "agent_balance_low: 合作伙伴余额还是不够" };
  }
  releaseHolds(ctx, { kind: "order", id: orderId }, { sources: ["manual"], by: "owner", who: by, note: "合作伙伴自收款：已扣到平台应得" });
  auditRow(ctx, by, "self_collect.share_deducted_late", orderId, { fen: row.platform_share_fen }, { operatorType: "owner", operatorId: by });
  return { ok: true, reason: "deducted" };
}

// ---- the cancel pipeline, events, the USDT owner guard ---------------------------------------------

registerCancelStep("freeze", (ctx, ref) => { if (ref.kind === "order") selfCollectRelease(ctx, [ref.id], "订单取消"); });

on("paid", "self_collect", async (ctx, p) => { if (p.ref?.kind === "order") await onPaid(ctx, p.ref.id); });

// from what the platform owes the agent, then the deposit, then as a debt (ledgers.clawback).
on("deliverable", "self_collect", (ctx, p) => {
  if (p.ref?.kind !== "order") return;
  const row = scOrder(ctx, p.ref.id);
  if (!row || row.state !== "unfunded") return;
  if (refreeze(ctx, row) && deduct(ctx, scOrder(ctx, row.order_id)!)) return;
  if (sq(ctx).query("UPDATE agent_sc_orders SET state = 'clawed', updated_at = ? WHERE order_id = ? AND state IN ('unfunded','frozen')").run(now(), row.order_id).changes !== 1) return;
  const c = clawback(ctx, { payeeKind: "agent", payeeId: row.agent_id, cnyFen: row.platform_share_fen, sourceKind: "order", sourceId: row.order_id, reason: "合作伙伴自收款单放行，平台应得没扣到" });
  auditRow(ctx, "system", "self_collect.clawed", row.order_id, { agentId: row.agent_id, fen: row.platform_share_fen, ...c }, { operatorType: "system" });
});

// A refund: before the goods went out, the platform's share goes back to the balance (the agent refunds the
on("refunded", "self_collect", (ctx, p) => {
  if (p.ref?.kind !== "order") return;
  const row = scOrder(ctx, p.ref.id);
  if (!row) return;
  if (row.state === "frozen") { selfCollectRelease(ctx, [row.order_id], "退款"); return; }
  if (row.state !== "deducted") return;
  const o = sq(ctx).query("SELECT delivered_at FROM orders WHERE id = ?").get(row.order_id) as { delivered_at: number | null } | null;
  if (o?.delivered_at) {
    auditRow(ctx, "system", "self_collect.refund_after_delivery", row.order_id, { agentId: row.agent_id, fen: row.platform_share_fen, note: "已发货：平台应得不自动退回，等站长判定" }, { operatorType: "system" });
    return;
  }
  returnShare(ctx, row.order_id, "system", "确认后没发出就退款");
});

/** Give the platform's share of a self-collected order back to the agent's balance (once). */
export function returnShare(ctx: Ctx, orderId: string, by: string, note: string): { ok: boolean; reason: string } {
  const row = scOrder(ctx, orderId);
  if (!row) return { ok: false, reason: "not_found" };
  if (row.state === "returned") return { ok: true, reason: "already_returned" };
  if (row.state !== "deducted" && row.state !== "clawed") return { ok: false, reason: `state_${row.state}: 这单还没扣过平台应得` };
  const ok = tx(ctx, () => {
    if (sq(ctx).query("UPDATE agent_sc_orders SET state = 'returned', updated_at = ? WHERE order_id = ? AND state = ?").run(now(), orderId, row.state).changes !== 1) return false;
    balanceMove(ctx, PREPAY_ACCOUNT(row.agent_id), "credit", { cnyFen: row.platform_share_fen }, { ref: orderId, note: `退回平台应得：${note}`, by });
    return true;
  });
  if (ok) auditRow(ctx, by, "self_collect.share_returned", orderId, { agentId: row.agent_id, fen: row.platform_share_fen, note }, { operatorType: by === "system" ? "system" : "owner", operatorId: by });
  return ok ? { ok: true, reason: "returned" } : { ok: false, reason: "changed" };
}

// 统一规范 rule 2: a self-collected payment must freeze again before the engine confirms it.
registerOwnerGuard("agent:", async (ctx, pay: PaymentRow) => {
  for (const it of paymentItems(ctx, pay.id)) {
    if (it.ref_kind !== "order") continue;
    const row = scOrder(ctx, it.ref_id);
    if (!row) continue;
    if (!refreeze(ctx, row)) {
      auditRow(ctx, "system", "self_collect.usdt_guard_refused", it.ref_id, { agentId: row.agent_id, fen: row.platform_share_fen }, { operatorType: "system" });
      await emitAlert(ctx, "agent_sc_unfunded", { subject: `【AI基地】合作伙伴 USDT 到账但冻不上平台应得 ${it.ref_id}`, body: `合作伙伴 #${row.agent_id} 的订单 ${it.ref_id} 收到了 USDT，但预存余额不够重新冻结平台应得 ¥${(row.platform_share_fen / 100).toFixed(2)}，没有确认、没有发货。合作伙伴充值后在「USDT 收款」里重新匹配这笔入账。` });
      return { ok: false, reason: `合作伙伴余额不够重新冻结平台应得（¥${(row.platform_share_fen / 100).toFixed(2)}），钱已到账但不发货，请人工处理` };
    }
  }
  return { ok: true, reason: "ok" };
});

// 裁决规则 allowedMethods: step 2 (site + collector) and step 7 (agent balance) for the agent's own methods.
registerMethodRule({
  name: "agent_self_collect_site", order: 20,
  run: async (ctx, q, current) => {
    const out: Record<string, string> = {};
    const mine = current.filter((m) => m.startsWith("sc:"));
    if (mine.length === 0) return out;
    const agentId = agentOfCollector(q.collector);
    const site = currentSite();
    const ok = scOn(ctx) && agentId != null && site.agentId != null && (site.agentId === agentId || parentOf(ctx, agentId)?.id === site.agentId);
    const r = ok ? await readiness(ctx, agentId!) : null;
    for (const m of mine) if (!r || !r.usable.includes(m.slice(3) as ScMethod)) out[m] = "self_collect_unavailable: 店主暂时不能用这种方式收款";
    return out;
  },
});
registerMethodRule({
  name: "agent_self_collect_balance", order: 70,
  run: (ctx, q, current) => {
    const out: Record<string, string> = {};
    const mine = current.filter((m) => m.startsWith("sc:"));
    const agentId = agentOfCollector(q.collector);
    if (mine.length === 0 || agentId == null) return out;
    // the platform's share is at most the whole payment less the agent's rate (exact amount is frozen at order time)
    const a = agentLite(ctx, agentId);
    const estimate = Math.max(0, Math.round(q.amountFen * (1 - (a ? ratePct(a) : 0) / 100)));
    if (prepayOf(ctx, agentId).availableFen < estimate) for (const m of mine) out[m] = "agent_balance_low: 店主暂时不能用这种方式收款";
    return out;
  },
});
registerUsdtOnlyThreshold((ctx, collector) => {
  const id = agentOfCollector(collector);
  if (id == null) return null;
  const v = profileOf(ctx, id)?.usdt_only_threshold_fen;
  return v != null && v > 0 ? Number(v) : null;
});

// ---- gateway callbacks: only the instance recorded on the order may pay it --------------------------

/** Why this gateway instance may not open / pay this order (agent A's keys can never pay agent B's or the platform's order). */
export function instanceRefusal(ctx: Ctx, order: { collector?: string | null; paymentInstanceKey?: string | null }, instKey: string | null): string | null {
  const orderAgent = agentOfCollector(order.collector) ?? 0;
  if (instKey == null) return orderAgent ? "instance_mismatch: 合作伙伴自收款单只认合作伙伴自己的收款账号" : null;
  const instAgent = instanceOwner(ctx, instKey);
  if (instAgent !== orderAgent) return "instance_mismatch: 收款账号和订单的收款方不一致";
  if (orderAgent && (order.paymentInstanceKey ?? "") !== instKey) return "instance_mismatch: 合作伙伴自收款单只认下单时记录的收款账号";
  return null;
}
export const isAgentCollected = (o: { collector?: string | null }) => agentOfCollector(o.collector) != null;

/** A Xunhu / ZPay self-check payment came back signed by the instance's keys: the instance is usable. */
export async function selfTestPaid(ctx: Ctx, instKey: string | null, n: { orderId?: string | null; amount?: string | null }): Promise<{ ok: boolean; reason: string }> {
  const t = sq(ctx).query("SELECT * FROM agent_sc_gateway_tests WHERE test_id = ?").get(String(n.orderId ?? "")) as { test_id: string; instance_key: string; agent_id: number; amount_yuan: string; passed_at: number | null } | null;
  if (!t || !instKey || t.instance_key !== instKey) return { ok: false, reason: "self_test_unknown" };
  if (t.passed_at) return { ok: true, reason: "already_passed" };
  if (Number(n.amount ?? 0).toFixed(2) !== Number(t.amount_yuan).toFixed(2)) return { ok: false, reason: "self_test_amount" };
  const row = sq(ctx).query("SELECT config_json, base_url FROM api_instances WHERE key = ?").get(instKey) as { config_json: string; base_url: string } | null;
  if (!row) return { ok: false, reason: "instance_not_found" };
  const cfg = { ...parseCfg(row.config_json), sc_self_test: { ok: true, at: now(), fp: await gatewayFingerprint(row) } };
  sq(ctx).query("UPDATE api_instances SET config_json = ?, last_test_at = ?, last_test_ok = 1, test_status = 'passed' WHERE key = ?").run(JSON.stringify(cfg), now(), instKey);
  sq(ctx).query("UPDATE agent_sc_gateway_tests SET passed_at = ? WHERE test_id = ?").run(now(), t.test_id);
  auditRow(ctx, "system", "self_collect.gateway_self_test_passed", `instance:${instKey}`, { agentId: t.agent_id }, { operatorType: "system" });
  return { ok: true, reason: "self_test_passed" };
}
export function newSelfTest(ctx: Ctx, agentId: number, instKey: string): { testId: string; amountYuan: string } {
  const testId = randomId("SCTEST", 10);
  const amountYuan = "0.10";
  sq(ctx).query("INSERT INTO agent_sc_gateway_tests (test_id, instance_key, agent_id, amount_yuan, created_at) VALUES (?, ?, ?, ?, ?)").run(testId, instKey, agentId, amountYuan, now());
  return { testId, amountYuan };
}

// ---- QR-code orders: the agent confirms each one by hand ------------------------------------------

function beijingDayStart(at = now()): number {
  const b = new Date(at + 8 * 3600_000);
  return Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate()) - 8 * 3600_000;
}
export { beijingDayStart as scBeijingDayStart };
export type Limits = { tier: number; ordersDay: number; fenDay: number; qtySpecDay: number };
export function limitsOf(ctx: Ctx, agentId: number): Limits {
  const p = profileOf(ctx, agentId);
  const tiers = settingValue(ctx, "agent_sc_manual_tiers").split(";").map((t) => t.split(",").map((x) => Number(x.trim()))).filter((t) => t.length === 3 && t.every((x) => Number.isFinite(x) && x >= 0));
  const tier = Math.max(0, Math.min((p?.tier ?? 0), Math.max(0, tiers.length - 1)));
  const t = tiers[tier] ?? [20, 2000, 10];
  return { tier, ordersDay: p?.limit_orders_day ?? t[0]!, fenDay: p?.limit_fen_day ?? Math.round(t[1]! * 100), qtySpecDay: p?.limit_qty_spec_day ?? t[2]! };
}
export function usedToday(ctx: Ctx, agentId: number): { orders: number; fen: number; perSpec: Map<number, number> } {
  const rows = sq(ctx).query("SELECT spec_id, payable_fen, cart_id FROM agent_sc_orders WHERE agent_id = ? AND method IN ('qr_alipay','qr_wechat') AND confirmed_at >= ?").all(agentId, beijingDayStart()) as { spec_id: number; payable_fen: number; cart_id: string | null }[];
  const perSpec = new Map<number, number>();
  for (const r of rows) perSpec.set(r.spec_id, (perSpec.get(r.spec_id) ?? 0) + 1);
  return { orders: rows.length, fen: rows.reduce((s, r) => s + r.payable_fen, 0), perSpec };
}

type OrderLite = { id: string; status: string; payment_status: string; payment_method: string; collector: string; voided: number; cart_id: string | null; created_at: number; ip: string; device_code: string | null; spec_id: number; payable_yuan: number; email: string };
function orderLite(ctx: Ctx, id: string): OrderLite | null {
  return sq(ctx).query("SELECT id, status, payment_status, payment_method, collector, voided, cart_id, created_at, ip, device_code, spec_id, payable_yuan, email FROM orders WHERE id = ?").get(id) as OrderLite | null;
}
/** The orders a confirmation covers: the whole cart (confirmed on its lead), or the one order. */
function coveredOrders(ctx: Ctx, o: OrderLite): OrderLite[] {
  if (!o.cart_id) return [o];
  return (sq(ctx).query("SELECT id FROM orders WHERE cart_id = ? ORDER BY id").all(o.cart_id) as { id: string }[]).map((r) => orderLite(ctx, r.id)!).filter(Boolean);
}

export async function pauseManual(ctx: Ctx, agentId: number, reason: string): Promise<void> {
  ensureProfile(ctx, agentId);
  if (sq(ctx).query("UPDATE agent_sc_profiles SET manual_paused = 1, manual_paused_reason = ?, updated_at = ? WHERE agent_id = ? AND manual_paused = 0").run(reason.slice(0, 300), now(), agentId).changes !== 1) return;
  auditRow(ctx, "system", "self_collect.manual_paused", `agent:${agentId}`, { reason }, { operatorType: "system" });
  await emitAlert(ctx, "agent_sc_anomaly", { subject: `【AI基地】合作伙伴 #${agentId} 手动收款已自动暂停`, body: `原因：${reason}\n请到后台「合作伙伴自有收款」核对后恢复。` });
  await agentNotice(ctx, agentId, "手动收款已暂停", `你的收款码收款已暂停：${reason}。平台核对后会恢复，有疑问请联系平台。`);
}

export type ConfirmManualResult = { ok: boolean; reason: string; delivered?: boolean };
/**
 * Confirm a QR-code payment. by "agent": limits, the anomaly checks, a payer
 * the normal path (risk, delivery gate, emails) like any other paid order.
 */
export async function confirmManual(ctx: Ctx, o: { orderId: string; by: "agent" | "owner"; agentId?: number; note: string; ip?: string; who: string }): Promise<ConfirmManualResult> {
  const order = orderLite(ctx, o.orderId);
  if (!order) return { ok: false, reason: "not_found" };
  const agentId = agentOfCollector(order.collector);
  if (agentId == null || !isQrMethodKey(order.payment_method)) return { ok: false, reason: "not_self_collect_qr: 这不是收款码订单" };
  if (o.by === "agent" && o.agentId !== agentId) return { ok: false, reason: "forbidden" };
  if ((order.voided ?? 0) === 1 || order.status !== "已提交") return { ok: false, reason: `illegal_from_${order.status}` };
  if (order.payment_status !== MANUAL_WAIT) return { ok: false, reason: "confirm_on_lead: 购物车请在主单上确认" };
  const note = o.note.trim();
  if (o.by === "agent" && note.length < 2) return { ok: false, reason: "payer_note_required: 请填付款人名字或付款单号后几位" };
  const items = coveredOrders(ctx, order);
  if (o.by === "agent") {
    const p = profileOf(ctx, agentId);
    if (!scOn(ctx) || (p?.enabled ?? 0) !== 1) return { ok: false, reason: "self_collect_off: 自有收款没开" };
    // L3 熔断 (phase5-breaker.md, wired in phase5-merge.md): the feature breaker stops the agent's confirmations (the owner may still confirm)
    if (selfCollectStopped(ctx, agentId)) return { ok: false, reason: "circuit_open: 平台临时维护，暂停确认收款" };
    if ((p?.frozen ?? 0) === 1) return { ok: false, reason: "self_collect_frozen: 平台已冻结你的自有收款，请联系平台" };
    if ((p?.manual_paused ?? 0) === 1) return { ok: false, reason: `manual_paused: 手动收款已暂停（${p?.manual_paused_reason}），请联系平台` };
    // anomalies (清单第 8 节): confirmed within seconds of the order; the customer's IP is the agent's; many orders from one IP / device
    const fastSec = Number(settingValue(ctx, "agent_sc_fast_confirm_seconds")) || 0;
    if (fastSec > 0 && now() - order.created_at < fastSec * 1000) {
      await pauseManual(ctx, agentId, `下单后 ${Math.round((now() - order.created_at) / 1000)} 秒就确认了收款（订单 ${order.id}）`);
      return { ok: false, reason: "too_fast: 下单后太快确认，手动收款已暂停，请联系平台" };
    }
    if (o.ip && order.ip && o.ip === order.ip) {
      await pauseManual(ctx, agentId, `顾客下单 IP 和合作伙伴登录 IP 相同（订单 ${order.id}）`);
      return { ok: false, reason: "same_ip: 顾客和你用的是同一个网络，手动收款已暂停，请联系平台" };
    }
    const sameSrc = (sq(ctx).query(`SELECT COUNT(DISTINCT COALESCE(o.cart_id, o.id)) AS n FROM agent_sc_orders s JOIN orders o ON o.id = s.order_id
      WHERE s.agent_id = ? AND s.method IN ('qr_alipay','qr_wechat') AND s.created_at >= ? AND ((? != '' AND o.ip = ?) OR (? != '' AND o.device_code = ?))`)
      .get(agentId, beijingDayStart(), order.ip ?? "", order.ip ?? "", order.device_code ?? "", order.device_code ?? "") as { n: number }).n;
    if (sameSrc >= 3) {
      await pauseManual(ctx, agentId, `今天同一 IP 或设备下了 ${sameSrc} 单收款码订单（订单 ${order.id}）`);
      return { ok: false, reason: "same_source: 同一顾客今天下单太多，手动收款已暂停，请联系平台" };
    }
    // limits (确认时检查)
    const lim = limitsOf(ctx, agentId), used = usedToday(ctx, agentId);
    const addFen = items.reduce((s, x) => s + Math.round(Number(x.payable_yuan) * 100), 0);
    if (used.orders + items.length > lim.ordersDay) return { ok: false, reason: `limit_orders: 今天已确认 ${used.orders} 单，上限 ${lim.ordersDay} 单` };
    if (used.fen + addFen > lim.fenDay) return { ok: false, reason: `limit_amount: 今天已确认 ¥${(used.fen / 100).toFixed(2)}，上限 ¥${(lim.fenDay / 100).toFixed(2)}` };
    const add = new Map<number, number>();
    for (const x of items) add.set(x.spec_id, (add.get(x.spec_id) ?? 0) + 1);
    for (const [spec, n] of add) if ((used.perSpec.get(spec) ?? 0) + n > lim.qtySpecDay) return { ok: false, reason: `limit_spec: 同一个商品今天最多确认 ${lim.qtySpecDay} 件` };
  }
  const t = now();
  for (const x of items) sq(ctx).query("UPDATE agent_sc_orders SET confirmed_by = ?, confirm_note = ?, confirmed_at = ?, updated_at = ? WHERE order_id = ? AND confirmed_at IS NULL").run(o.by === "agent" ? `agent:${agentId}` : `owner:${o.who}`, note.slice(0, 200), t, t, x.id);
  const A = await import("../actions");
  const db = ctx.db<typeof import("../schema")>();
  const { eq } = await import("drizzle-orm");
  const schema = await import("../schema");
  const full = (await db.select().from(schema.orders).where(eq(schema.orders.id, order.id)))[0]!;
  const paid = await A.enterPaid(ctx, full, o.by === "agent" ? "agent_qr" : "admin");
  if (!paid.ok) {
    for (const x of items) sq(ctx).query("UPDATE agent_sc_orders SET confirmed_by = '', confirm_note = '', confirmed_at = NULL WHERE order_id = ? AND confirmed_at = ?").run(x.id, t);
    return { ok: false, reason: paid.reason };
  }
  auditRow(ctx, o.who, "self_collect.manual_confirmed", order.id, { by: o.by, agentId, note, items: items.map((x) => x.id) }, { operatorType: o.by === "agent" ? "agent" : "owner", operatorId: o.by === "agent" ? String(agentId) : o.who });
  return { ok: true, reason: "confirmed", delivered: "delivered" in paid ? !!paid.delivered : false };
}

/** The agent did not get the money: cancel the QR order (the freeze goes back). */
export async function cancelManual(ctx: Ctx, orderId: string, agentId: number, reason: string): Promise<{ ok: boolean; reason: string }> {
  const order = orderLite(ctx, orderId);
  if (!order || agentOfCollector(order.collector) !== agentId || !isQrMethodKey(order.payment_method)) return { ok: false, reason: "not_found" };
  if (order.payment_status !== MANUAL_WAIT) return { ok: false, reason: "confirm_on_lead: 购物车请在主单上操作" };
  const moved = await cancelUnpaid(ctx, { kind: "order", id: orderId }, { reason: `合作伙伴没收到款：${reason}`.slice(0, 200), by: `agent:${agentId}`, as: "cancelled", from: ["已提交"] });
  return moved.length ? { ok: true, reason: "cancelled" } : { ok: false, reason: `illegal_from_${order.status}` };
}

// ---- complaints and compensation ----------------------------------------------------------------

export type ComplaintRow = { id: string; order_id: string; agent_id: number; email: string; reason: string; status: string; due_at: number; escalated_at: number | null; agent_reply: string; agent_replied_at: number | null; compensation_fen: number; resolved_by: string; resolve_note: string; resolved_at: number | null; created_at: number };
export async function fileComplaint(ctx: Ctx, orderId: string, email: string, reason: string): Promise<{ ok: boolean; reason: string; id: string }> {
  const row = scOrder(ctx, orderId);
  if (!row) return { ok: false, reason: "not_self_collect: 这笔订单不是店主收款的，请直接联系客服", id: "" };
  const open = sq(ctx).query("SELECT id FROM agent_sc_complaints WHERE order_id = ? AND status IN ('open','agent_handled','escalated')").get(orderId) as { id: string } | null;
  if (open) return { ok: true, reason: "already_open", id: open.id };
  const id = randomId("SCC", 10);
  const hours = Number(settingValue(ctx, "agent_sc_complaint_hours")) || 48;
  sq(ctx).query("INSERT INTO agent_sc_complaints (id, order_id, agent_id, email, reason, status, due_at, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)").run(id, orderId, row.agent_id, email.trim().toLowerCase(), reason.trim().slice(0, 1000), now() + hours * 3600_000, now());
  auditRow(ctx, "customer", "self_collect.complaint_filed", orderId, { id, agentId: row.agent_id }, { operatorType: "customer" });
  await agentNotice(ctx, row.agent_id, `订单 ${orderId} 收到顾客投诉`, `顾客投诉：${reason.trim().slice(0, 300)}\n请在 ${hours} 小时内到合作后台「自有收款 › 投诉」处理（补发、退款或说明）。超时不处理，平台会从你的保证金里赔付顾客，并暂停你的自有收款。`);
  await emitAlert(ctx, "agent_sc_complaint", { subject: `【AI基地】合作伙伴店投诉 ${orderId}`, body: `合作伙伴 #${row.agent_id} 的订单 ${orderId} 收到投诉：${reason.trim().slice(0, 300)}\n合作伙伴 ${hours} 小时内不处理会提醒你赔付。` });
  return { ok: true, reason: "filed", id };
}
export function replyComplaint(ctx: Ctx, id: string, agentId: number, reply: string): { ok: boolean; reason: string } {
  const r = sq(ctx).query("UPDATE agent_sc_complaints SET status = 'agent_handled', agent_reply = ?, agent_replied_at = ? WHERE id = ? AND agent_id = ? AND status IN ('open','escalated')").run(reply.trim().slice(0, 1000), now(), id, agentId);
  if (r.changes !== 1) return { ok: false, reason: "not_found" };
  auditRow(ctx, `agent:${agentId}`, "self_collect.complaint_replied", id, { reply: reply.slice(0, 200) }, { operatorType: "agent", operatorId: String(agentId) });
  return { ok: true, reason: "replied" };
}

export async function freezeAgent(ctx: Ctx, agentId: number, reason: string, by: string): Promise<void> {
  ensureProfile(ctx, agentId);
  if (sq(ctx).query("UPDATE agent_sc_profiles SET frozen = 1, frozen_reason = ?, frozen_at = ?, updated_at = ? WHERE agent_id = ? AND frozen = 0").run(reason.slice(0, 300), now(), now(), agentId).changes !== 1) return;
  auditRow(ctx, by, "self_collect.frozen_agent", `agent:${agentId}`, { reason }, { operatorType: by === "system" ? "system" : "owner", operatorId: by });
  await agentNotice(ctx, agentId, "自有收款已暂停", `平台暂停了你店里的自有收款：${reason}。顾客仍可以用平台收款下单。`);
}
export function unfreezeAgent(ctx: Ctx, agentId: number, by: string): boolean {
  const ok = sq(ctx).query("UPDATE agent_sc_profiles SET frozen = 0, frozen_reason = '', frozen_at = NULL, manual_paused = 0, manual_paused_reason = '', updated_at = ? WHERE agent_id = ?").run(now(), agentId).changes === 1;
  if (ok) auditRow(ctx, by, "self_collect.unfrozen_agent", `agent:${agentId}`, {}, { operatorType: "owner", operatorId: by });
  return ok;
}

export async function compensate(ctx: Ctx, complaintId: string, fen: number, note: string, by: string): Promise<{ ok: boolean; reason: string }> {
  const c = sq(ctx).query("SELECT * FROM agent_sc_complaints WHERE id = ?").get(complaintId) as ComplaintRow | null;
  if (!c) return { ok: false, reason: "not_found" };
  if (c.status === "compensated" || c.status === "rejected") return { ok: false, reason: `already_${c.status}` };
  const r0 = depositCompensate(ctx, c.agent_id, fen, { ref: c.order_id, note: `投诉 ${c.id}：${note}`, by });
  const r = r0.ok ? r0 : { ok: false, reason: r0.reason.startsWith("deposit_insufficient") ? "deposit_insufficient: 保证金不够赔付这个金额" : r0.reason };
  if (!r.ok) return r;
  sq(ctx).query("UPDATE agent_sc_complaints SET status = 'compensated', compensation_fen = ?, resolved_by = ?, resolve_note = ?, resolved_at = ? WHERE id = ?").run(Math.round(fen), by, note.slice(0, 500), now(), c.id);
  await freezeAgent(ctx, c.agent_id, `投诉 ${c.order_id} 由平台从保证金赔付 ¥${(fen / 100).toFixed(2)}`, by);
  try {
    const A = await import("../actions");
    const o = sq(ctx).query("SELECT agent_id, lang FROM orders WHERE id = ?").get(c.order_id) as { agent_id: number | null; lang: string | null } | null;
    await A.emitEmail(ctx, "agent_sc_compensated", c.email, { order_id: c.order_id, amount: (fen / 100).toFixed(2) }, c.order_id, { brand: await A.brandFor(ctx, o?.agent_id ?? null), lang: A.mailLangOf(o) });
  } catch (e) { console.error("[self-collect] compensation mail failed:", e); }
  auditRow(ctx, by, "self_collect.compensated", c.order_id, { complaintId, fen, agentId: c.agent_id, note }, { operatorType: "owner", operatorId: by });
  return { ok: true, reason: "compensated" };
}
export function rejectComplaint(ctx: Ctx, complaintId: string, note: string, by: string): { ok: boolean; reason: string } {
  const ok = sq(ctx).query("UPDATE agent_sc_complaints SET status = 'rejected', resolved_by = ?, resolve_note = ?, resolved_at = ? WHERE id = ? AND status IN ('open','agent_handled','escalated')").run(by, note.slice(0, 500), now(), complaintId).changes === 1;
  if (ok) auditRow(ctx, by, "self_collect.complaint_closed", complaintId, { note }, { operatorType: "owner", operatorId: by });
  return ok ? { ok: true, reason: "closed" } : { ok: false, reason: "not_found" };
}

// ---- emails to the agent ------------------------------------------------------------------------

export async function agentNotice(ctx: Ctx, agentId: number, title: string, message: string): Promise<void> {
  try {
    const a = agentLite(ctx, agentId);
    if (!a?.email) return;
    const A = await import("../actions");
    await A.emitEmail(ctx, "agent_sc_notice", a.email, { title, message }, `agent:${agentId}`, {});
  } catch (e) { console.error("[self-collect] partner mail failed:", e); }
}
async function lowBalanceNotice(ctx: Ctx, agentId: number, neededFen: number): Promise<void> {
  const p = profileOf(ctx, agentId);
  if (!p) return;
  const lowFen = Math.round((Number(settingValue(ctx, "agent_sc_low_balance_cny")) || 0) * 100);
  const avail = prepayOf(ctx, agentId).availableFen;
  if (avail >= Math.max(lowFen, neededFen)) return;
  if (p.low_balance_alert_at && now() - p.low_balance_alert_at < 12 * 3600_000) return;
  sq(ctx).query("UPDATE agent_sc_profiles SET low_balance_alert_at = ? WHERE agent_id = ?").run(now(), agentId);
  await agentNotice(ctx, agentId, "自有收款余额偏低", `你的预存余额只剩 ¥${(avail / 100).toFixed(2)}。余额不够一单的平台应得时，顾客就看不到你的收款方式（会改用平台收款或显示暂停收款）。请尽快充值。`);
  await emitAlert(ctx, "agent_sc_low_balance", { subject: `【AI基地】合作伙伴 #${agentId} 自收款余额偏低`, body: `预存余额 ¥${(avail / 100).toFixed(2)}。`, everyMin: 720 });
}

// ---- the jobs tick ------------------------------------------------------------------------------

export async function selfCollectTick(ctx: Ctx): Promise<{ cancelled: number; escalated: number; upgraded: number }> {
  const out = { cancelled: 0, escalated: 0, upgraded: 0 };
  if (!timeoutsPaused()) {
    const hours = Number(settingValue(ctx, "agent_sc_manual_timeout_hours")) || 24;
    const due = sq(ctx).query(`SELECT o.id FROM orders o WHERE o.status = '已提交' AND o.payment_status = ? AND o.voided = 0 AND o.created_at < ? AND o.collector LIKE 'agent:%' LIMIT 200`).all(MANUAL_WAIT, now() - hours * 3600_000) as { id: string }[];
    for (const r of due) {
      const moved = await cancelUnpaid(ctx, { kind: "order", id: r.id }, { reason: `收款码订单 ${hours} 小时没确认`, by: "system", as: "expired", from: ["已提交"] });
      out.cancelled += moved.length;
    }
  }
  const late = sq(ctx).query("SELECT * FROM agent_sc_complaints WHERE status = 'open' AND due_at <= ? AND escalated_at IS NULL").all(now()) as ComplaintRow[];
  for (const c of late) {
    if (sq(ctx).query("UPDATE agent_sc_complaints SET status = 'escalated', escalated_at = ? WHERE id = ? AND status = 'open'").run(now(), c.id).changes !== 1) continue;
    out.escalated++;
    await emitAlert(ctx, "agent_sc_complaint_overdue", { subject: `【AI基地】合作伙伴没在时限内处理投诉 ${c.order_id}`, body: `合作伙伴 #${c.agent_id} 没有处理订单 ${c.order_id} 的投诉。请在后台「合作伙伴自有收款 › 投诉」决定是否从保证金赔付（赔付会同时暂停该合作伙伴的自收款）。`, todo: { orderId: c.order_id, title: `合作伙伴投诉超时未处理 ${c.order_id}` } });
  }
  const days = Number(settingValue(ctx, "agent_sc_tier_upgrade_days")) || 30;
  const maxTier = Math.max(0, settingValue(ctx, "agent_sc_manual_tiers").split(";").filter(Boolean).length - 1);
  const cands = sq(ctx).query("SELECT agent_id, tier, tier_since FROM agent_sc_profiles WHERE enabled = 1 AND frozen = 0 AND tier < ? AND tier_since <= ?").all(maxTier, now() - days * 86400_000) as { agent_id: number; tier: number; tier_since: number }[];
  for (const p of cands) {
    const complaints = (sq(ctx).query("SELECT COUNT(*) AS n FROM agent_sc_complaints WHERE agent_id = ? AND created_at >= ?").get(p.agent_id, p.tier_since) as { n: number }).n;
    if (complaints > 0) { sq(ctx).query("UPDATE agent_sc_profiles SET tier_since = ? WHERE agent_id = ?").run(now(), p.agent_id); continue; }
    if (sq(ctx).query("UPDATE agent_sc_profiles SET tier = tier + 1, tier_since = ?, updated_at = ? WHERE agent_id = ? AND tier = ?").run(now(), now(), p.agent_id, p.tier).changes === 1) {
      out.upgraded++;
      auditRow(ctx, "system", "self_collect.tier_up", `agent:${p.agent_id}`, { from: p.tier, to: p.tier + 1 }, { operatorType: "system" });
    }
  }
  return out;
}
