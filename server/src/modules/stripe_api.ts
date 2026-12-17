// Stripe: only the Q站 官网's own
// credits, gift / top-up cards, GPT top-ups, virtual cards) is restricted or prohibited by Stripe (stripe.com/restricted-businesses,
// read 2026-11-19) and collecting for them would be 二清. Stripe's Alipay is the cross-border product: the customer pays CNY in
// B2C only and Q站 sells to shop owners): it shows only once Stripe has switched it on for the account. No SDK: the few calls are plain form posts (api.stripe.com, the 2025+ API the account defaults to).
// Change notes: docs/refactor/stripe-qzhan-2026-11-19.md.
import { createHmac, timingSafeEqual } from "node:crypto";

export const STRIPE_BASE = "https://api.stripe.com";
/** the events the webhook endpoint (made by 「保存并测试」) asks for */
export const STRIPE_EVENTS = [
  "checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed",
  "charge.refunded", "charge.dispute.created", "charge.dispute.closed",
] as const;
/** Stripe's own minimum for a CNY charge is about ¥4 (0.50 USD); below it Stripe refuses the session */
export const STRIPE_KEY_RE = /^(sk|rk)_(live|test)_[A-Za-z0-9]{10,}$/;

export type StripeCfg = { key: string; base: string };
export type StripeAnswer = { ok: true; status: number; json: any } | { ok: false; reason: string };

/** Stripe's form encoding: nested objects and arrays in brackets (line_items[0][price_data][currency]=cny) */
export function stripeForm(obj: Record<string, unknown>): URLSearchParams {
  const out = new URLSearchParams();
  const walk = (prefix: string, v: unknown) => {
    if (v === undefined || v === null) return;
    if (Array.isArray(v)) { v.forEach((x, i) => walk(`${prefix}[${i}]`, x)); return; }
    if (typeof v === "object") { for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(prefix ? `${prefix}[${k}]` : k, x); return; }
    out.append(prefix, String(v));
  };
  walk("", obj);
  return out;
}

/** idempotencyKey: Stripe does a POST with the same key once, whatever is sent again (a refund asked twice is one refund) */
export async function stripeCall(cfg: StripeCfg, method: "GET" | "POST" | "DELETE", path: string, params?: Record<string, unknown>, idempotencyKey = ""): Promise<StripeAnswer> {
  const qs = method !== "POST" && params ? `?${stripeForm(params).toString()}` : "";
  try {
    const r = await fetch(`${cfg.base.replace(/\/+$/, "")}${path}${qs}`, {
      method,
      headers: { authorization: `Bearer ${cfg.key}`, ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}), ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}) },
      body: method === "POST" && params ? stripeForm(params).toString() : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const json = await r.json().catch(() => ({}));
    return { ok: true, status: r.status, json };
  } catch (e) {
    return { ok: false, reason: `连不上 Stripe：${e instanceof Error ? e.message : String(e)}`.slice(0, 160) };
  }
}

/** Stripe's error in plain words (never the key) */
export function stripeError(status: number, json: any): string {
  const msg = typeof json?.error?.message === "string" ? json.error.message.slice(0, 160) : "";
  const why = status === 401 ? "Stripe 密钥不对" : status === 403 ? "这把受限密钥少了权限（要给：Checkout Sessions 写、Webhook Endpoints 写、PaymentIntents 读、Charges 读、Disputes 读、账号信息读、Payment Method Configurations 读；退预存自动退款还要 Refunds 写）" : status === 429 ? "Stripe 说请求太多，稍后再试" : status >= 500 ? "Stripe 那边出错了，稍后再试" : "";
  return `stripe_error: ${status}${why ? ` ${why}` : ""}${msg ? `（${msg}）` : ""}`;
}

/** The Stripe-Signature header: t=<seconds>,v1=<hex HMAC-SHA256 of "t.raw" with the whsec_ secret>; 5 minutes either way. */
export function verifyStripeSignature(raw: string, header: string, secret: string, nowMs = Date.now(), toleranceSec = 300): boolean {
  if (!secret || !header) return false;
  let t = 0;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k === "t") t = Number(v);
    else if (k === "v1") sigs.push(v);
  }
  if (!Number.isFinite(t) || t <= 0 || !sigs.length) return false;
  if (Math.abs(nowMs / 1000 - t) > toleranceSec) return false;
  const want = Buffer.from(createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex"));
  return sigs.some((s) => { const got = Buffer.from(s); return got.length === want.length && timingSafeEqual(got, want); });
}

/** what Stripe sends (tests, and nothing else) */
export function stripeSignatureHeader(raw: string, secret: string, tSec = Math.floor(Date.now() / 1000)): string {
  return `t=${tSec},v1=${createHmac("sha256", secret).update(`${tSec}.${raw}`).digest("hex")}`;
}

/** the payment methods this account can take on the 官网 (CNY): cards, and Alipay / WeChat Pay once Stripe has switched them on */
export function stripeMethodsOf(account: any): string[] {
  const cap = (account?.capabilities ?? {}) as Record<string, string>;
  return [cap.card_payments === "active" ? "card" : "", cap.alipay_payments === "active" ? "alipay" : "", cap.wechat_pay_payments === "active" ? "wechat_pay" : ""].filter(Boolean);
}
/** Settings › Payment methods (the account's default Payment Method Configuration): Stripe's own "available" and the dashboard's
 *  on/off switch, per method. A restricted key can see this when the account object it gets back does not list every method as
 *  active (2026-11-20: the Q站 account's own view said wechat_pay_payments "active", the rk_live_ key's answer had only card).
 *  null when the list has no configuration to read. */
export function stripeDefaultPmc(list: any): any | null {
  const data: any[] = Array.isArray(list?.data) ? list.data : [];
  return data.find((c) => c?.is_default === true && c?.active !== false) ?? data.find((c) => c?.active !== false && !c?.application && !c?.parent) ?? null;
}
export function stripeMethodsOfPmc(list: any): string[] | null {
  const pmc = stripeDefaultPmc(list);
  if (!pmc) return null;
  const on = (k: string) => pmc[k]?.available === true && pmc[k]?.display_preference?.value === "on";
  return [on("card") ? "card" : "", on("alipay") ? "alipay" : "", on("wechat_pay") ? "wechat_pay" : ""].filter(Boolean);
}
export const STRIPE_METHOD_NAMES: Record<string, string> = { card: "银行卡", alipay: "支付宝", wechat_pay: "微信支付" };
