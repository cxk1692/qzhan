// Stripe for a hosted shop.
//
// The owner's OWN Stripe account: a restricted key (rk_live_…) from that account goes on the 收款 card; the money goes to the owner's
// Stripe balance and on to the owner's bank. Q站 never holds it. Not Stripe Connect on purpose: a Connect platform answers to Stripe for
// what its accounts sell, and much of what shops sell (AI subscriptions and 代充, game credits, gift cards) Stripe prohibits or restricts
// (stripe.com/restricted-businesses, read 2026-11-27) — Q站's own Stripe account (官网 fees only, modules/qzhan_sales.ts) stays out of it.
// That account is instance qzhan-stripe of type "stripe" on aiqq.io; this adapter is type "stripe_shop" and only works on a hosted shop.
//
// The webhook is made on the owner's account by the card's 测试连接 (stripeShopConnect: <shop>/pay/notify/<instance key>); its whsec_ is
// kept sealed as the instance's secret. A notice is never believed alone: gatewayDenies asks Stripe for the order's sessions again (query).
// One Stripe account may serve several shops or other sites, and every event of the account reaches every endpoint: each session carries
// metadata qz_shop + qz_order and client_reference_id "<shop>-<order>", and an event about anything else is answered 200 and left alone
// (a refusal would make Stripe resend it for days and finally switch the endpoint off). Change notes: docs/refactor/stripe-shop-2026-11-27.md.
import { isHostedShop } from "../../core/hosted";
import { STRIPE_BASE, STRIPE_METHOD_NAMES, stripeCall, stripeDefaultPmc, stripeError, stripeMethodsOf, stripeMethodsOfPmc, verifyStripeSignature, type StripeCfg } from "../../modules/stripe_api";
import type { InstanceInfo, PaymentAdapter, PaymentNotify, PaymentQuery } from "../types";

/** only real money: a test key (sk_test_ / rk_test_) would let anyone "pay" with Stripe's test card 4242… and get the goods */
export const STRIPE_SHOP_KEY_RE = /^(rk|sk)_live_[A-Za-z0-9]{10,}$/;
export const STRIPE_SHOP_EVENTS = [
  "checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed",
  "charge.refunded", "charge.dispute.created", "charge.dispute.closed",
] as const;
/** Stripe's shortest checkout session is 30 minutes; a little more for clocks that differ */
const SESSION_MIN = 32;

const shopId = () => (process.env.SA_SHOP_ID || "").replace(/[^A-Za-z0-9_-]/g, "");
export const stripeShopRef = (orderId: string) => `${shopId()}-${orderId}`;

type Cfg = StripeCfg & { whsec: string; methods: string[]; pmc: string };
function cfgOf(inst: InstanceInfo | null): Cfg | null {
  if (!isHostedShop() || !shopId() || !inst || !STRIPE_SHOP_KEY_RE.test(inst.apiKey) || !/^whsec_[A-Za-z0-9_]+$/.test(inst.secret)) return null;
  const methods = Array.isArray(inst.config.methods) ? (inst.config.methods as unknown[]).map(String).filter((m) => m in STRIPE_METHOD_NAMES) : [];
  const pmc = /^pmc_[A-Za-z0-9]+$/.test(String(inst.config.pmc_id ?? "")) ? String(inst.config.pmc_id) : "";
  return { key: inst.apiKey, base: inst.baseUrl || STRIPE_BASE, whsec: inst.secret, methods, pmc };
}

type Session = { id: string; url?: string; status?: string; payment_status?: string; amount_total?: number; currency?: string; livemode?: boolean; mode?: string;
  client_reference_id?: string | null; metadata?: Record<string, string> | null; payment_intent?: string | { id: string } | null; expires_at?: number };
const piOf = (s: { payment_intent?: string | { id: string } | null }) => (typeof s.payment_intent === "string" ? s.payment_intent : s.payment_intent?.id ?? "");
/** a session we made for this shop's order (both marks agree); anything else on the account is not ours */
function ours(s: Session, orderId?: string): boolean {
  const o = s.metadata?.qz_order ?? "";
  return !!o && s.metadata?.qz_shop === shopId() && s.client_reference_id === stripeShopRef(o) && (orderId === undefined || o === orderId);
}
const yuanOf = (fen: unknown) => (Number(fen ?? 0) / 100).toFixed(2);

async function getSession(c: Cfg, id: string): Promise<{ ok: true; s: Session | null } | { ok: false; reason: string }> {
  if (!/^cs_live_[A-Za-z0-9]+$/.test(id)) return { ok: true, s: null };
  const r = await stripeCall(c, "GET", `/v1/checkout/sessions/${encodeURIComponent(id)}`);
  if (!r.ok) return { ok: false, reason: `network: ${r.reason}` };
  if (r.status === 404) return { ok: true, s: null };
  if (r.status !== 200) return { ok: false, reason: stripeError(r.status, r.json) };
  return { ok: true, s: r.json as Session };
}

/** what the customer may read about a refusal (the order page shows the words after 「stripe_…: 」) */
function createError(status: number, json: any): string {
  const code = String(json?.error?.code ?? "");
  if (code === "amount_too_small") return "stripe_amount_too_small: 金额太小，Stripe 收不了这么小的单，请换一种付款方式";
  if (status === 401 || status === 403) return `stripe_not_configured: 店铺的 Stripe 收款暂时不能用，请换一种付款方式（${stripeError(status, json).slice(0, 120)}）`;
  return stripeError(status, json);
}

export const stripeShopPayment: PaymentAdapter = {
  type: "stripe_shop",
  label: "Stripe（银行卡、Apple Pay、Google Pay）",
  methodKeys: ["stripe"],
  defaultFeeRate: 0,
  ackOk: "ok",
  ackFail: "fail",
  rawBody: true,
  configured: (inst) => cfgOf(inst) != null,
  async create({ inst, orderId, subject, payable, returnUrl, refs }) {
    const c = cfgOf(inst);
    if (!c) return { ok: false, reason: "stripe_shop_not_configured" };
    const fen = Math.round(Number(payable) * 100);
    if (!Number.isInteger(fen) || fen <= 0) return { ok: false, reason: "bad_amount" };
    // the page opened last for this order: the same one while it is open for the same amount (one payable page per order);
    // an open one for another amount is closed first; when Stripe can't be asked, no second page is made
    const last = refs?.length ? refs[refs.length - 1]! : "";
    if (last) {
      const g = await getSession(c, last);
      if (!g.ok) return { ok: false, reason: "stripe_busy: 连不上 Stripe，请过一会儿再点「去支付」" };
      const s = g.s;
      if (s && ours(s, orderId)) {
        if (s.payment_status === "paid") return { ok: false, reason: "stripe_already_paid: 这笔订单已经付过了，稍等一会儿会自动确认" };
        if (s.status === "open" && s.url && s.amount_total === fen && Number(s.expires_at ?? 0) * 1000 > Date.now() + 120_000) return { ok: true, payUrl: s.url, ref: s.id };
        if (s.status === "open") {
          const x = await stripeCall(c, "POST", `/v1/checkout/sessions/${encodeURIComponent(s.id)}/expire`);
          if (!x.ok || (x.status !== 200 && !(x.status === 400 && /expire|complete/i.test(String(x.json?.error?.message ?? ""))))) return { ok: false, reason: "stripe_busy: 上一个付款页还没关掉，请过一会儿再试" };
        }
      }
    }
    const meta = { qz_shop: shopId(), qz_order: orderId };
    const r = await stripeCall(c, "POST", "/v1/checkout/sessions", {
      mode: "payment",
      line_items: [{ quantity: 1, price_data: { currency: "cny", unit_amount: fen, product_data: { name: subject.slice(0, 250) || orderId } } }],
      // no payment_method_types (the 2026 API refuses it): the page shows what the owner switched on in Stripe 「Settings › Payment methods」
      ...(c.pmc ? { payment_method_configuration: c.pmc } : {}),
      // WeChat Pay on a web page: Stripe's page shows a QR code to scan (docs.stripe.com/payments/wechat-pay/accept-a-payment)
      ...(c.methods.includes("wechat_pay") ? { payment_method_options: { wechat_pay: { client: "web" } } } : {}),
      client_reference_id: stripeShopRef(orderId),
      metadata: meta,
      payment_intent_data: { metadata: meta, description: `${orderId}` },
      success_url: returnUrl, cancel_url: returnUrl,
      expires_at: Math.floor(Date.now() / 1000) + SESSION_MIN * 60,
      locale: "auto",
      custom_text: { submit: { message: `卖家：${String(inst?.config?.account_name || "本店").slice(0, 60)}（店主自己的 Stripe 账号收款）。Q站 只提供开店工具，不是卖家，也不经手这笔钱。` } },
    });
    if (!r.ok) return { ok: false, reason: "stripe_busy: 连不上 Stripe，请过一会儿再试" };
    if (r.status !== 200 || typeof r.json?.url !== "string" || typeof r.json?.id !== "string") return { ok: false, reason: createError(r.status, r.json) };
    if (r.json.livemode !== true) return { ok: false, reason: "stripe_mode_mismatch: Stripe 说这不是正式收款" };
    return { ok: true, payUrl: String(r.json.url), ref: String(r.json.id) };
  },
  parseNotify(inst, p): PaymentNotify {
    const c = cfgOf(inst);
    if (!c) return { ok: false, reason: "stripe_shop_not_configured" };
    const raw = p.__raw ?? "";
    if (!verifyStripeSignature(raw, p.__sig ?? "", c.whsec)) return { ok: false, reason: "bad_sign" };
    let ev: { type?: string; livemode?: boolean; data?: { object?: Record<string, any> } };
    try { ev = JSON.parse(raw); } catch { return { ok: false, reason: "bad_json" }; }
    // a live endpoint only ever gets live events
    if (ev.livemode !== true) return { ok: false, reason: "livemode_mismatch" };
    const type = String(ev.type ?? "");
    const obj = (ev.data?.object ?? {}) as Record<string, any>;
    const ignore = (why: string): PaymentNotify => ({ ok: true, paid: false, status: `IGNORE:${why}`, orderId: "", amount: "", tradeNo: "" });
    if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
      const s = obj as Session;
      if (!ours(s) || s.mode !== "payment") return ignore("not_ours");
      const orderId = String(s.metadata!.qz_order);
      // completed but the money is still on its way (some methods): async_payment_succeeded follows
      if (s.payment_status !== "paid") return ignore(`unpaid_${s.payment_status ?? ""}`);
      if (String(s.currency ?? "").toLowerCase() !== "cny") return { ok: false, reason: "currency_mismatch", orderId };
      return { ok: true, paid: true, status: "paid", orderId, amount: yuanOf(s.amount_total), tradeNo: `stripe:${piOf(s) || s.id}` };
    }
    // refunds and disputes: whose order it is comes from the order that kept this payment as its proof (actions.ts), never the event's word
    if (type === "charge.refunded") {
      const pi = piOf(obj);
      if (!pi || (obj.metadata?.qz_shop && obj.metadata.qz_shop !== shopId())) return ignore("not_ours");
      return { ok: true, paid: false, status: "REFUND:charge.refunded", orderId: "", amount: yuanOf(obj.amount_refunded), tradeNo: `stripe:${pi}` };
    }
    if (type === "charge.dispute.created" || type === "charge.dispute.closed") {
      const pi = piOf(obj);
      if (!pi) return ignore("not_ours");
      const due = Number(obj.evidence_details?.due_by ?? 0);
      return { ok: true, paid: false, status: `DISPUTE:${type === "charge.dispute.created" ? "created" : "closed"}:${String(obj.status ?? "")}:${String(obj.reason ?? "").slice(0, 40)}:${due > 0 ? due : ""}`, orderId: "", amount: yuanOf(obj.amount), tradeNo: `stripe:${pi}` };
    }
    return ignore(type || "unknown");
  },
  async query(inst, orderId, refs): Promise<PaymentQuery> {
    const c = cfgOf(inst);
    if (!c) return { ok: false, reason: "stripe_shop_not_configured" };
    let last = "";
    for (const id of [...(refs ?? [])].reverse()) {
      const g = await getSession(c, id);
      if (!g.ok) return { ok: false, reason: g.reason };
      const s = g.s;
      if (!s || !ours(s, orderId) || s.livemode !== true) continue;
      if (s.payment_status === "paid" && String(s.currency ?? "").toLowerCase() === "cny") return { ok: true, paid: true, status: "paid", amount: yuanOf(s.amount_total), tradeNo: `stripe:${piOf(s) || s.id}` };
      last ||= String(s.status ?? "");
    }
    return { ok: true, paid: false, status: last || "not_exist", amount: "", tradeNo: "" };
  },
};

/**
 * 测试连接 on the 收款 card: the account can take money (and which ways), and the webhook to this shop exists — made here if not.
 * Returns the config to keep (account, methods, webhook) and the webhook's secret when a new one was made.
 */
/**
 * few things it does not need (only reads: nothing changes, nothing read is kept). A 200 means the key has that permission (write includes read). */
const STRIPE_WIDE_PROBES: { path: string; name: string }[] = [
  { path: "/v1/payouts", name: "提现" },
  { path: "/v1/transfers", name: "转账" },
  { path: "/v1/balance", name: "看余额" },
  { path: "/v1/refunds", name: "退款" },
  { path: "/v1/customers", name: "顾客资料" },
];
async function stripeTooWide(c: StripeCfg): Promise<string[]> {
  if (c.key.startsWith("sk_")) return ["这是完整密钥（sk_live_），什么都能做"];
  const out: string[] = [];
  for (const p of STRIPE_WIDE_PROBES) {
    const r = await stripeCall(c, "GET", p.path, p.path === "/v1/balance" ? undefined : { limit: 1 });
    if (r.ok && r.status === 200) out.push(p.name);
  }
  return out;
}

export async function stripeShopConnect(inst: InstanceInfo, notifyUrl: string): Promise<{ ok: boolean; note: string; patch: Record<string, unknown>; whsec?: string }> {
  if (!isHostedShop() || !shopId()) return { ok: false, note: "Stripe 收款只给托管店用", patch: {} };
  if (!STRIPE_SHOP_KEY_RE.test(inst.apiKey)) return { ok: false, note: "还没填 Stripe 密钥（rk_live_ 开头的受限密钥）", patch: {} };
  const c: StripeCfg = { key: inst.apiKey, base: inst.baseUrl || STRIPE_BASE };
  const a = await stripeCall(c, "GET", "/v1/account");
  if (!a.ok) return { ok: false, note: a.reason, patch: {} };
  if (a.status !== 200) return { ok: false, note: stripeError(a.status, a.json).replace(/^stripe_error:\s*/, ""), patch: {} };
  const acct = a.json, name = String(acct?.settings?.dashboard?.display_name || acct?.business_profile?.name || "你的账号").slice(0, 60);
  if (acct?.charges_enabled !== true) return { ok: false, note: `Stripe 账号「${name}」还不能收款：资料没交完或还在审核。在 Stripe 后台把它要的资料补齐，再点一次测试`, patch: {} };
  const wide = await stripeTooWide(c);
  const pm = await stripeCall(c, "GET", "/v1/payment_method_configurations", { limit: 20 });
  const fromPmc = pm.ok && pm.status === 200 ? stripeMethodsOfPmc(pm.json) : null;
  const pmcId = fromPmc && pm.ok ? String(stripeDefaultPmc(pm.json)?.id ?? "") : "";
  const methods = fromPmc ?? stripeMethodsOf(acct);
  if (!methods.length) return { ok: false, note: `Stripe 账号「${name}」没有打开能用的付款方式：在 Stripe 后台「设置 › 付款方式」至少打开银行卡`, patch: {} };
  // the webhook: kept while it still exists at this address with every event; otherwise ours goes (the old address too) and a new one is made
  const cfg = inst.config;
  let hookId = String(cfg.webhook_id ?? "");
  let whsec: string | undefined;
  if (hookId && inst.secret && cfg.webhook_url === notifyUrl && cfg.account_id === acct.id) {
    const h = await stripeCall(c, "GET", `/v1/webhook_endpoints/${encodeURIComponent(hookId)}`);
    if (!h.ok) return { ok: false, note: h.reason, patch: {} };
    const has: string[] = Array.isArray(h.json?.enabled_events) ? h.json.enabled_events : [];
    if (h.status !== 200 || h.json?.status !== "enabled" || h.json?.url !== notifyUrl) hookId = "";
    else if (!(has.includes("*") || STRIPE_SHOP_EVENTS.every((e) => has.includes(e)))) {
      const up = await stripeCall(c, "POST", `/v1/webhook_endpoints/${encodeURIComponent(hookId)}`, { enabled_events: [...STRIPE_SHOP_EVENTS] });
      if (!up.ok || up.status !== 200) hookId = "";
    }
  } else hookId = "";
  if (!hookId) {
    const list = await stripeCall(c, "GET", "/v1/webhook_endpoints", { limit: 100 });
    if (!list.ok) return { ok: false, note: list.reason, patch: {} };
    if (list.status !== 200) return { ok: false, note: stripeError(list.status, list.json).replace(/^stripe_error:\s*/, ""), patch: {} };
    // only ours: this address, or the one this card made before (the shop's address changed); never the owner's other endpoints
    for (const e of (Array.isArray(list.json?.data) ? list.json.data : []) as { id: string; url: string }[]) {
      if (e.url === notifyUrl || (cfg.webhook_id && e.id === cfg.webhook_id)) await stripeCall(c, "DELETE", `/v1/webhook_endpoints/${encodeURIComponent(e.id)}`);
    }
    const made = await stripeCall(c, "POST", "/v1/webhook_endpoints", { url: notifyUrl, enabled_events: [...STRIPE_SHOP_EVENTS], description: "店铺收款通知（店铺后台「收款方式 › Stripe」自动建的，不要删）" });
    if (!made.ok) return { ok: false, note: made.reason, patch: {} };
    if (made.status !== 200 || typeof made.json?.secret !== "string") return { ok: false, note: `没建成付款通知：${stripeError(made.status, made.json).replace(/^stripe_error:\s*/, "")}`, patch: {} };
    hookId = String(made.json.id);
    whsec = String(made.json.secret);
  }
  const names = methods.map((m) => STRIPE_METHOD_NAMES[m]).join("、");
  const country = String(acct?.country ?? "").toUpperCase();
  const pmcNote = fromPmc ? "" : "（这把密钥读不到 Stripe 的「付款方式」设置，微信、支付宝可能认不出：给它加「Payment Method Configurations 读」）";
  const wideNote = wide.length ? `。注意：这把密钥的权限比收款要的多（${wide.join("、")}），钥匙一旦泄露，别人能动你的钱或顾客资料。请在 Stripe 后台按店主手册新建一把只勾那 4 项的受限密钥，换上后删掉这把` : "";
  return {
    ok: true,
    note: `Stripe 已连上：${name}${country ? `（${country}）` : ""}，能收${names}${pmcNote}${wideNote}`,
    patch: { too_wide: wide, account_id: String(acct.id ?? ""), account_name: name, country, methods, pmc_id: /^pmc_[A-Za-z0-9]+$/.test(pmcId) ? pmcId : "", webhook_id: hookId, webhook_url: notifyUrl },
    whsec,
  };
}
