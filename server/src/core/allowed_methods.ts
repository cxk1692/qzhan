// 裁决规则 · 付款方式可用性 allowedMethods(payment) (统一规范「裁决规则」; owned by the USDT line, L4).
//
// ONE function decides which payment methods a payment may use. The page shows
// its answer; the order-creating actions ask it again (never trust the page).
// Once the money has arrived it is never used to refuse it.
//
// The ladder, in this order (each step can only take methods away):
//   1. site gate          maintenance / breaker ≥ 1 → nothing (the dispatcher refuses too)
//   2. site + collector   L5 registers its rule (agent self-collect methods on the agent's domain)
//   3. local breaker      L3 registers its rule (a method / product switched off)
//   4. product methods    what the product(s) accept; a cart passes the intersection
//   5. ≥ ¥200 USDT only   this payment (after coupons, incl. agent markup), or it plus what the same
//                         email / device paid by Alipay or WeChat in the last 24 h, reaches the
//                         threshold → USDT only. Whitelisted emails and wholesalers are exempt.
//                         Switch: usdt_only_threshold_enabled (default 0). An agent's own threshold
//                         for its self-collect payments comes from registerUsdtOnlyThreshold (L5).
//   6. Alipay limit       restricted period: main site only, within the account's limit for today
//                         (rule "alipay_limit", registered by actions.ts around alipayRefusal; createOrder,
//                         createCart and the gateway page ask it through ruleRefusal — one place)
//   7. agent balance      L5 registers its rule (enough balance to freeze the platform's share)
import type { Ctx } from "../space-sdk";
import { now, sq } from "./db";
import { settingValue } from "./settings_registry";
import { gateStatus } from "./site_gate";

export type MethodQuery = {
  /** method keys the product(s) accept (a cart: the intersection) */
  methods: string[];
  /** this payment after coupons, incl. agent markup, in fen */
  amountFen: number;
  email?: string;
  deviceCode?: string;
  /** 'platform' or 'agent:<id>' */
  collector?: string;
  siteId?: string;
  host?: string;
  /** a wholesaler pays from its balance: never USDT-only */
  wholesaler?: boolean;
  /** the gateway account a payment page was / will be opened on (the Alipay limit is per account) */
  instanceKey?: string;
};
export type MethodDecision = {
  allowed: string[];
  /** method → why it is not offered ("code: 中文") */
  refused: Record<string, string>;
  usdtOnly: boolean;
  thresholdFen: number;
  /** what the same email / device paid by Alipay / WeChat in the last 24 h (fen) */
  accumulatedFen: number;
};

export type MethodRule = {
  name: string;
  /** ladder position: 20 collector, 30 local breaker, 60 Alipay limit, 70 agent balance */
  order: number;
  run: (ctx: Ctx, q: MethodQuery, current: string[]) => Promise<Record<string, string>> | Record<string, string>;
};
const rules: MethodRule[] = [];
/** Other lines add their step (the returned map lists the methods it takes away, with the reason). */
export function registerMethodRule(rule: MethodRule): void {
  const i = rules.findIndex((r) => r.name === rule.name);
  if (i >= 0) rules.splice(i, 1);
  rules.push(rule);
  rules.sort((a, b) => a.order - b.order);
}
type ThresholdFn = (ctx: Ctx, collector: string) => number | null;
let thresholdFor: ThresholdFn | null = null;
/** L5: an agent's own USDT-only threshold (fen) for its self-collect payments; null = the platform's. */
export function registerUsdtOnlyThreshold(fn: ThresholdFn): void {
  thresholdFor = fn;
}

export const isUsdtMethod = (m: string) => m.toLowerCase().includes("usdt");
export const USDT_ONLY_REASON = "usdt_only: 满 ¥200 的订单只支持 USDT 付款";
const ALIPAY_WECHAT_CHANNELS = ["alipay_wap", "alipay_personal", "wechat_personal", "xunhu", "zpay", "epay_wxpay", "epay_alipay"];

export function usdtOnlyOn(ctx: Ctx): boolean {
  return settingValue(ctx, "usdt_only_threshold_enabled") === "1";
}
function whitelisted(ctx: Ctx, email: string): boolean {
  const e = email.trim().toLowerCase();
  if (!e) return false;
  return settingValue(ctx, "usdt_only_whitelist").split(/[\s,;，；]+/).map((x) => x.trim().toLowerCase()).filter(Boolean).includes(e);
}

/** Alipay / WeChat money the same email or device paid in the last 24 hours (fen). */
export function paidByAlipayWechat24h(ctx: Ctx, email: string, deviceCode: string): number {
  const e = email.trim().toLowerCase();
  const dev = deviceCode.trim();
  if (!e && !dev) return 0;
  const marks = ALIPAY_WECHAT_CHANNELS.map(() => "?").join(",");
  const row = sq(ctx).query(`SELECT COALESCE(SUM(COALESCE(p.paid_fen, p.amount_fen)), 0) AS fen FROM payments p
    WHERE p.status = 'paid' AND p.paid_at >= ? AND p.channel IN (${marks}) AND EXISTS (
      SELECT 1 FROM payment_items i WHERE i.payment_id = p.id AND (
        (i.ref_kind = 'order' AND i.ref_id IN (SELECT id FROM orders WHERE (? != '' AND lower(email) = ?) OR (? != '' AND device_code = ?)))
        OR (i.ref_kind = 'card_application' AND i.ref_id IN (SELECT id FROM card_applications WHERE ? != '' AND lower(email) = ?))
        OR (i.ref_kind = 'card_recharge' AND i.ref_id IN (SELECT id FROM card_recharges WHERE ? != '' AND lower(email) = ?))
        OR (i.ref_kind = 'gpt' AND i.ref_id IN (SELECT id FROM gpt_subscriptions WHERE ? != '' AND lower(email) = ?))))`)
    .get(now() - 24 * 3600_000, ...ALIPAY_WECHAT_CHANNELS, e, e, dev, dev, e, e, e, e, e, e) as { fen: number };
  return Number(row?.fen ?? 0);
}

export async function allowedMethods(ctx: Ctx, q: MethodQuery): Promise<MethodDecision> {
  const refused: Record<string, string> = {};
  let current = [...new Set(q.methods)];
  const drop = (m: string, why: string) => { refused[m] = why; current = current.filter((x) => x !== m); };
  const out = (extra: Partial<MethodDecision> = {}): MethodDecision => ({ allowed: current, refused, usdtOnly: false, thresholdFen: 0, accumulatedFen: 0, ...extra });
  // 1. site gate
  const g = gateStatus();
  if (g.maintenance || g.breaker.level >= 1) {
    for (const m of [...current]) drop(m, "circuit_open: 系统临时维护，暂停下单");
    return out();
  }
  // 2–3 (registered rules below 40), 4 is the input itself
  for (const r of rules.filter((x) => x.order < 40)) for (const [m, why] of Object.entries(await r.run(ctx, q, current))) if (current.includes(m)) drop(m, why);
  // 5. ≥ threshold → USDT only
  let usdtOnly = false, thresholdFen = 0, accumulatedFen = 0;
  if (usdtOnlyOn(ctx) && !q.wholesaler && current.some((m) => !isUsdtMethod(m))) {
    const own = q.collector && thresholdFor ? thresholdFor(ctx, q.collector) : null;
    thresholdFen = own ?? Math.round((Number(settingValue(ctx, "usdt_only_threshold_cny")) || 200) * 100);
    if (thresholdFen > 0 && !whitelisted(ctx, q.email ?? "")) {
      usdtOnly = q.amountFen >= thresholdFen;
      if (!usdtOnly) {
        accumulatedFen = paidByAlipayWechat24h(ctx, q.email ?? "", q.deviceCode ?? "");
        usdtOnly = q.amountFen + accumulatedFen >= thresholdFen;
      }
      if (usdtOnly) for (const m of [...current]) if (!isUsdtMethod(m)) drop(m, USDT_ONLY_REASON);
    }
  }
  // 6–7 (registered rules from 40 on)
  for (const r of rules.filter((x) => x.order >= 40)) for (const [m, why] of Object.entries(await r.run(ctx, q, current))) if (current.includes(m)) drop(m, why);
  return out({ usdtOnly, thresholdFen, accumulatedFen });
}

/**
 * For the order-creating actions: the ≥ ¥200 step (5) for this one method, or null.
 * Does nothing at all while the USDT-only switch is off, so existing behaviour is
 * unchanged. (The site gate is the dispatcher's job; the other steps sit where
 * their checks always were and are asked through ruleRefusal.)
 */
export async function methodRefusal(ctx: Ctx, q: Omit<MethodQuery, "methods"> & { method: string }): Promise<string | null> {
  if (!usdtOnlyOn(ctx) || q.wholesaler || isUsdtMethod(q.method)) return null;
  const own = q.collector && thresholdFor ? thresholdFor(ctx, q.collector) : null;
  const thresholdFen = own ?? Math.round((Number(settingValue(ctx, "usdt_only_threshold_cny")) || 200) * 100);
  if (!(thresholdFen > 0) || whitelisted(ctx, q.email ?? "")) return null;
  if (q.amountFen >= thresholdFen) return USDT_ONLY_REASON;
  return q.amountFen + paidByAlipayWechat24h(ctx, q.email ?? "", q.deviceCode ?? "") >= thresholdFen ? USDT_ONLY_REASON : null;
}

/** One registered step of the ladder on its own (e.g. "alipay_limit" where a payment page is opened). */
export async function ruleRefusal(ctx: Ctx, name: string, q: Omit<MethodQuery, "methods"> & { method: string }): Promise<string | null> {
  const rule = rules.find((r) => r.name === name);
  // fail closed: a step that should exist and does not refuses (never silently skipped)
  if (!rule) return `rule_missing: ${name}`;
  const refused = await rule.run(ctx, { ...q, methods: [q.method] }, [q.method]);
  return refused[q.method] ?? null;
}
export function registeredRules(): string[] {
  return rules.map((r) => r.name);
}
