// Redirect payment gateways as plug-ins (2026-10-20). Each one only signs a
// pay URL and verifies a callback; the order rules (who may pay, the amount,
// paying twice, paying after a timeout) live once in modules/gateway_pay.ts.
//
// Credentials: an api_instances row of this type (api key / secret / base
// URL in the admin) wins; with no instance the old environment variables are
// used, so nothing changes on deploy.
import { alipayConfigFrom, buildPagePayUrl, buildWapPayUrl, parseAlipayNotify, tradeQuery, verifyAlipayNotify, type AlipayConfig } from "../../alipay";
import { createXunhuPayment, getXunhuConfig, parseXunhuCallback, verifyXunhuNotify, xunhuNonce, xunhuSign, XUNHU_GATEWAY, type XunhuConfig } from "../../xunhu";
import { buildSubmitUrl, getZPayConfig, verifyCallback, type ZPayConfig } from "../../zpay";
import type { InstanceInfo, PaymentAdapter, PaymentQuery } from "../types";
import { DEFAULT_SITE_NAME } from "../../core/brand";
import { isHostedShop } from "../../core/hosted";
import { createHmac, timingSafeEqual } from "node:crypto";

// L3 熔断恢复对账: the order queries go through this fetch (tests swap it; nothing else uses it)
let queryFetch: typeof fetch = fetch;
export function setPaymentQueryFetch(f: typeof fetch | null): void {
  queryFetch = f ?? fetch;
}
async function getJson(url: string, init?: RequestInit): Promise<{ ok: true; json: any } | { ok: false; reason: string }> {
  try {
    const res = await queryFetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
    const text = await res.text();
    try { return { ok: true, json: JSON.parse(text) }; } catch { return { ok: false, reason: `not_json: ${text.slice(0, 80)}` }; }
  } catch (e) {
    return { ok: false, reason: `network: ${e instanceof Error ? e.message : String(e)}` };
  }
}
/** 易支付 查单 (api.php?act=order): code 1 + status 1 = paid. */
async function zpayQuery(cfg: ZPayConfig, orderId: string): Promise<PaymentQuery> {
  const u = `${cfg.gateway}api.php?act=order&pid=${encodeURIComponent(cfg.pid)}&key=${encodeURIComponent(cfg.key)}&out_trade_no=${encodeURIComponent(orderId)}`;
  const r = await getJson(u);
  if (!r.ok) return r;
  const j = r.json ?? {};
  if (Number(j.code) !== 1) return /不存在|not exist/i.test(String(j.msg ?? "")) ? { ok: true, paid: false, status: "not_exist", amount: "", tradeNo: "" } : { ok: false, reason: `zpay_query: ${String(j.msg ?? j.code ?? "")}`.slice(0, 120) };
  if (String(j.out_trade_no ?? orderId) !== orderId) return { ok: false, reason: "zpay_query: 返回的订单号对不上" };
  return { ok: true, paid: Number(j.status) === 1, status: String(j.status ?? ""), amount: String(j.money ?? ""), tradeNo: `zpay:${String(j.trade_no ?? "")}` };
}
/** 虎皮椒 查单 (payment/query.html, signed like the order): data.status OD = paid. */
async function xunhuQuery(cfg: XunhuConfig, orderId: string): Promise<PaymentQuery> {
  const params: Record<string, string> = { appid: cfg.appid, out_trade_order: orderId, time: String(Math.floor(Date.now() / 1000)), nonce_str: xunhuNonce() };
  params.hash = xunhuSign(params, cfg.appSecret);
  const url = cfg.gateway.replace(/\/do\.html$/, "/query.html");
  const r = await getJson(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params).toString() });
  if (!r.ok) return r;
  const j = r.json ?? {};
  if (Number(j.errcode) !== 0) return { ok: false, reason: `xunhu_query: ${String(j.errmsg ?? j.errcode ?? "")}`.slice(0, 120) };
  const d = j.data ?? {};
  return { ok: true, paid: String(d.status ?? "") === "OD", status: String(d.status ?? ""), amount: String(d.total_amount ?? d.total_fee ?? ""), tradeNo: `xunhu:${String(d.transaction_id ?? d.open_order_id ?? "")}` };
}

function zpayCfg(inst: InstanceInfo | null): ZPayConfig | null {
  if (inst && inst.apiKey && inst.secret) {
    return { pid: inst.apiKey, key: inst.secret, gateway: (inst.baseUrl || "https://zpayz.cn/").replace(/\/+$/, "/") };
  }
  return isHostedShop() ? null : getZPayConfig();
}
function xunhuCfg(inst: InstanceInfo | null): XunhuConfig | null {
  if (inst && inst.apiKey && inst.secret) return { appid: inst.apiKey, appSecret: inst.secret, gateway: (inst.baseUrl || XUNHU_GATEWAY).replace(/\/+$/, "") };
  // a hosted shop is paid only on the owner's own 虎皮椒 account (the 收款 card, 2026-11-14), never on keys in the server's environment
  return isHostedShop() ? null : getXunhuConfig();
}
/**
 * 测试连接 for a 虎皮椒 account (the 收款 card): ask about an order that does not exist. 虎皮椒 answers a wrong AppSecret with
 * errcode 500 「invalid sign!」 (xunhupay.com/doc/api/search.html); an answer about the AppID or a closed account is a no as well.
 * Any other answer means it took the signature. The real proof is the owner's own small test order.
 */
export async function xunhuKeyCheck(inst: InstanceInfo): Promise<{ ok: boolean; note: string }> {
  if (!inst.apiKey || !inst.secret) return { ok: false, note: "还没填 AppID 和 AppSecret" };
  const q = await xunhuQuery({ appid: inst.apiKey, appSecret: inst.secret, gateway: (inst.baseUrl || XUNHU_GATEWAY).replace(/\/+$/, "") }, `QZTEST${Date.now().toString(36).toUpperCase()}`);
  if (q.ok) return { ok: true, note: "虎皮椒已连上，AppID 和 AppSecret 对得上" };
  const said = q.reason.replace(/^xunhu_query:\s*/, "").slice(0, 80);
  if (/^network:/.test(q.reason)) return { ok: false, note: `连不上虎皮椒，过一会儿再试：${said.replace(/^network:\s*/, "")}` };
  if (/^not_json:/.test(q.reason)) return { ok: false, note: "虎皮椒的回答看不懂，过一会儿再试" };
  if (/sign|签名/i.test(said)) return { ok: false, note: "AppSecret 不对：虎皮椒说签名错误。请从虎皮椒后台重新复制 AppSecret" };
  if (/app_?id|商户|merchant|授权|unauthori|forbidden|禁用|冻结|关闭|停用|disabled|权限/i.test(said)) return { ok: false, note: `虎皮椒不认这个 AppID，或者这个收款渠道现在不能用：${said}` };
  return { ok: true, note: `虎皮椒已连上，认了这对钥匙（试查一笔不存在的单，它答：${said}）` };
}
// An Alipay account is an alipay_wap instance (2026-10-21): app_id and Alipay's
// public key in its config, the app private key its write-only secret. No env
// or key files; several accounts can exist, the payment method uses one.
export function alipayStatusOf(inst: InstanceInfo | null) {
  if (!inst) return { ok: false as const, reason: "没有选定支付宝账号" };
  return alipayConfigFrom({ appId: inst.config.app_id, privateKey: inst.secret, publicKey: inst.config.alipay_public_key, gateway: inst.baseUrl });
}
export function alipayCfg(inst: InstanceInfo | null): AlipayConfig | null {
  const s = alipayStatusOf(inst);
  return s.ok ? s.cfg : null;
}

export const zpayPayment: PaymentAdapter = {
  type: "zpay",
  label: "ZPay（易支付）",
  methodKeys: ["zpay", "zpay_alipay", "zpay_wxpay"],
  defaultFeeRate: 0.02,
  ackOk: "success",
  ackFail: "error",
  configured: (inst) => zpayCfg(inst) != null,
  async create({ inst, orderId, subject, payable, variant, notifyUrl, returnUrl, siteName }) {
    const cfg = zpayCfg(inst);
    if (!cfg) return { ok: false, reason: "zpay_not_configured" };
    const payType = variant === "wxpay" ? "wxpay" : "alipay";
    // buildSubmitUrl signs "money" = payable exactly as given
    const payUrl = buildSubmitUrl({ cfg, orderId, specName: subject, payableYuan: Number(payable), payType, notifyUrl, returnUrl, sitename: siteName || DEFAULT_SITE_NAME, money: payable });
    return { ok: true, payUrl };
  },
  parseNotify(inst, p) {
    const cfg = zpayCfg(inst);
    if (!cfg) return { ok: false, reason: "zpay_not_configured" };
    const orderId = (p.out_trade_no ?? "").trim();
    if (!verifyCallback(p, cfg.key)) return { ok: false, reason: "bad_sign", orderId };
    if (p.pid && p.pid !== cfg.pid) return { ok: false, reason: "pid_mismatch", orderId };
    const status = p.trade_status ?? "";
    return { ok: true, paid: status === "TRADE_SUCCESS", status, orderId, amount: p.money ?? "", tradeNo: `zpay:${p.trade_no ?? ""}` };
  },
  async query(inst, orderId) {
    const cfg = zpayCfg(inst);
    return cfg ? zpayQuery(cfg, orderId) : { ok: false, reason: "zpay_not_configured" };
  },
};

export const xunhuPayment: PaymentAdapter = {
  type: "xunhu",
  label: "虎皮椒（微信）",
  methodKeys: ["xunhu", "xunhu_wechat"],
  defaultFeeRate: 0.03,
  ackOk: "success",
  ackFail: "failed",
  configured: (inst) => xunhuCfg(inst) != null,
  async create({ inst, orderId, subject, payable, notifyUrl, returnUrl }) {
    const cfg = xunhuCfg(inst);
    if (!cfg) return { ok: false, reason: "xunhu_not_configured" };
    const res = await createXunhuPayment(cfg, { tradeOrderId: orderId, totalFeeYuan: payable, title: subject, notifyUrl, returnUrl, callbackUrl: returnUrl });
    return res.ok ? { ok: true, payUrl: res.url } : { ok: false, reason: `xunhu_error:${res.errmsg}`.slice(0, 200) };
  },
  parseNotify(inst, p) {
    const cfg = xunhuCfg(inst);
    if (!cfg) return { ok: false, reason: "xunhu_not_configured" };
    const cb = parseXunhuCallback(p);
    if (!verifyXunhuNotify(p, cfg.appSecret)) return { ok: false, reason: "bad_sign", orderId: cb.tradeOrderId };
    if (p.appid && p.appid !== cfg.appid) return { ok: false, reason: "appid_mismatch", orderId: cb.tradeOrderId };
    return { ok: true, paid: cb.status === "OD", status: cb.status, orderId: cb.tradeOrderId, amount: cb.totalFee, tradeNo: `xunhu:${cb.transactionId}` };
  },
  async query(inst, orderId) {
    const cfg = xunhuCfg(inst);
    return cfg ? xunhuQuery(cfg, orderId) : { ok: false, reason: "xunhu_not_configured" };
  },
};

export const alipayWapPayment: PaymentAdapter = {
  type: "alipay_wap",
  label: "支付宝手机网站支付（官方）",
  methodKeys: ["alipay_wap"],
  defaultFeeRate: 0.02,
  ackOk: "success",
  ackFail: "fail",
  configured: (inst) => alipayCfg(inst) != null,
  async create({ inst, orderId, subject, payable, variant, notifyUrl, returnUrl, timeoutMin }) {
    const cfg = alipayCfg(inst);
    if (!cfg) return { ok: false, reason: "alipay_not_configured" };
    // variant "pc": a customer on a computer gets the desktop cashier (page.pay), same account, callback and query
    const payUrl = variant === "pc"
      ? buildPagePayUrl({ cfg, outTradeNo: orderId, totalAmountYuan: payable, subject: subject.slice(0, 128), notifyUrl, returnUrl, timeoutMin })
      : buildWapPayUrl({ cfg, outTradeNo: orderId, totalAmountYuan: payable, subject: subject.slice(0, 128), notifyUrl, returnUrl, quitUrl: returnUrl, timeoutMin });
    return { ok: true, payUrl };
  },
  parseNotify(inst, p) {
    const cfg = alipayCfg(inst);
    if (!cfg) return { ok: false, reason: "alipay_not_configured" };
    const n = parseAlipayNotify(p);
    if (!verifyAlipayNotify(p, cfg.alipayPublicKey)) return { ok: false, reason: "bad_sign", orderId: n.outTradeNo };
    if (n.appId !== cfg.appId) return { ok: false, reason: "app_id_mismatch", orderId: n.outTradeNo };
    const paid = n.tradeStatus === "TRADE_SUCCESS" || n.tradeStatus === "TRADE_FINISHED";
    return { ok: true, paid, status: n.tradeStatus, orderId: n.outTradeNo.trim(), amount: n.totalAmount, tradeNo: `alipay:${n.tradeNo}` };
  },
  async query(inst, orderId) {
    const cfg = alipayCfg(inst);
    if (!cfg) return { ok: false, reason: "alipay_not_configured" };
    const r = await tradeQuery(cfg, orderId, queryFetch);
    if (!r.ok) return { ok: false, reason: r.reason };
    if (!r.signedOk) return { ok: false, reason: "query_answer_unsigned: 支付宝的回答没有通过验签" };
    if (r.code !== "10000") return r.subCode === "ACQ.TRADE_NOT_EXIST" ? { ok: true, paid: false, status: "not_exist", amount: "", tradeNo: "" } : { ok: false, reason: `alipay_query: ${r.subCode || r.code} ${r.subMsg || r.msg}`.trim() };
    return { ok: true, paid: r.tradeStatus === "TRADE_SUCCESS" || r.tradeStatus === "TRADE_FINISHED", status: r.tradeStatus, amount: r.totalAmount, tradeNo: `alipay:${r.tradeNo}` };
  },
};

// ---- BBpay (2026-11-02) ------------------------------------------------------------------------------------
// The shop owner's own BBpay merchant: the money goes straight to the owner's own Alipay (BBpay and we never hold
// it). apiKey = the owner's BBpay key (bbp_live_… real money; bbp_test_… Alipay sandbox), secret = the whsec_ key of
// BBpay's Webhook page, which signs the per-order notify we ask for. BBpay's out_trade_no is unique across all of
// BBpay, not per merchant, so the shop's id goes in front of our order id (two hosted shops both have
// SA-20261102-…); the notify and the query map it back. API: https://bbpay.uk/llms.txt
export const BBPAY_BASE = "https://bbpay.uk";
const bbpayPrefix = () => `${(process.env.SA_SHOP_ID || "aiqq").replace(/[^A-Za-z0-9_-]/g, "") || "aiqq"}-`;
// BBpay closes an unpaid number after 15 minutes and never reopens it (409), while our order waits 30 minutes and
// 去支付 can bring it back within a day: the next number is `<order>_1`, `_2` … (order ids have no "_"), taken only
// once the one before is closed, so a customer never has two payable BBpay pages for one order.
const BBPAY_MAX_TRIES = 30;
export const bbpayTradeNo = (orderId: string, attempt = 0) => `${bbpayPrefix()}${orderId}${attempt > 0 ? `_${attempt}` : ""}`;
function bbpayOrderIdOf(tradeNo: string): string | null {
  const p = bbpayPrefix();
  return tradeNo.startsWith(p) ? tradeNo.slice(p.length).replace(/_\d{1,3}$/, "") || null : null;
}
type BbpayConfig = { key: string; whsec: string; base: string; live: boolean };
function bbpayCfg(inst: InstanceInfo | null): BbpayConfig | null {
  if (!inst || !inst.apiKey || !inst.secret) return null;
  return { key: inst.apiKey, whsec: inst.secret, base: (inst.baseUrl || BBPAY_BASE).replace(/\/+$/, ""), live: inst.apiKey.startsWith("bbp_live_") };
}
/** The per-order notify's sign: the fields without sign and empty ones, by name, k=v joined by &, HMAC-SHA256 hex. */
export function bbpaySign(params: Record<string, string>, whsec: string): string {
  const body = Object.keys(params).filter((k) => k !== "sign" && params[k] !== "" && params[k] != null).sort().map((k) => `${k}=${params[k]}`).join("&");
  return createHmac("sha256", whsec).update(body).digest("hex");
}
const BBPAY_PAID = new Set(["TRADE_SUCCESS", "TRADE_FINISHED"]);
async function bbpayCall(cfg: BbpayConfig, method: string, path: string, body?: unknown): Promise<{ ok: true; status: number; json: any } | { ok: false; reason: string }> {
  try {
    const res = await queryFetch(`${cfg.base}${path}`, { method, headers: { authorization: `Bearer ${cfg.key}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000) });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { ok: true, status: res.status, json };
  } catch (e) {
    return { ok: false, reason: `network: ${e instanceof Error ? e.message : String(e)}`.slice(0, 160) };
  }
}
const bbpayError = (status: number, json: any) => {
  const why = status === 401 ? "BBpay 密钥不对" : status === 402 ? "BBpay 还没付第一个月或已经到期" : status === 403 ? "BBpay 还没绑定支付宝" : status === 409 ? "这笔订单在 BBpay 已经付过或关闭了" : "";
  return `bbpay_error: ${status}${why ? ` ${why}` : ""}${json?.error ? ` (${String(json.error).slice(0, 80)})` : ""}${json?.sub_code ? ` ${String(json.sub_code).slice(0, 60)}` : ""}`;
};

export const bbpayPayment: PaymentAdapter = {
  type: "bbpay",
  label: "BBpay（支付宝直连）",
  methodKeys: ["bbpay"],
  defaultFeeRate: 0,
  ackOk: "success",
  ackFail: "fail",
  configured: (inst) => bbpayCfg(inst) != null,
  async create({ inst, orderId, subject, payable, variant, notifyUrl, returnUrl }) {
    const cfg = bbpayCfg(inst);
    if (!cfg) return { ok: false, reason: "bbpay_not_configured" };
    for (let n = 0; n < BBPAY_MAX_TRIES; n++) {
      const tradeNo = bbpayTradeNo(orderId, n);
      const r = await bbpayCall(cfg, "POST", "/api/vibe/orders", { out_trade_no: tradeNo, amount: payable, subject: subject.slice(0, 256), return_url: returnUrl, channel: variant === "pc" ? "page" : "wap", notify_url: notifyUrl });
      if (!r.ok) return { ok: false, reason: `bbpay_error: ${r.reason}` };
      if (r.status === 409) {
        // this number is paid, closed, or open for another amount: only a closed one lets us take the next
        const q = await bbpayCall(cfg, "GET", `/api/vibe/orders/${encodeURIComponent(tradeNo)}`);
        if (!q.ok) return { ok: false, reason: `bbpay_error: ${q.reason}` };
        const st = String(q.json?.trade_status ?? "");
        if (q.status >= 200 && q.status < 300 && st === "TRADE_CLOSED") continue;
        if (BBPAY_PAID.has(st)) return { ok: false, reason: "bbpay_already_paid: 这笔订单在 BBpay 已经付过了，稍等一会儿会自动确认" };
        if (st === "WAIT_BUYER_PAY") return { ok: false, reason: "bbpay_page_open: 上一个付款页还没关闭（金额不同），请 15 分钟后再试" };
        return { ok: false, reason: bbpayError(409, r.json) };
      }
      if (r.status < 200 || r.status >= 300 || !r.json?.pay_url) return { ok: false, reason: bbpayError(r.status, r.json) };
      // a test key pays in Alipay's sandbox: it must never pass for real money, nor the other way round
      if (r.json.livemode !== undefined && Boolean(r.json.livemode) !== cfg.live) return { ok: false, reason: "bbpay_mode_mismatch: BBpay 密钥是测试还是正式，和它的回答对不上" };
      return { ok: true, payUrl: String(r.json.pay_url) };
    }
    return { ok: false, reason: "bbpay_too_many_tries: 这笔订单付款页打开太多次了，请重新下单" };
  },
  parseNotify(inst, p) {
    const cfg = bbpayCfg(inst);
    if (!cfg) return { ok: false, reason: "bbpay_not_configured" };
    const tradeNo = (p.out_trade_no ?? "").trim();
    const orderId = bbpayOrderIdOf(tradeNo);
    if (!orderId) return { ok: false, reason: "foreign_trade_no", orderId: tradeNo };
    const want = bbpaySign(p, cfg.whsec), got = (p.sign ?? "").toLowerCase();
    if (got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) return { ok: false, reason: "bad_sign", orderId };
    if (!(Math.abs(Date.now() / 1000 - Number(p.timestamp ?? 0)) <= 300)) return { ok: false, reason: "stale_notify", orderId };
    if ((p.livemode ?? "") !== (cfg.live ? "true" : "false")) return { ok: false, reason: "livemode_mismatch", orderId };
    // 2026-11-03 code check 4 (M): BBpay sends refunds to the same address (event=refund.succeeded); never a payment
    const event = (p.event ?? "").trim();
    if (event.startsWith("refund")) return { ok: true, paid: false, status: `REFUND:${event}`, orderId, amount: p.refund_amount ?? p.amount ?? "", tradeNo: `bbpay:${p.trade_no ?? ""}` };
    const status = p.trade_status ?? "";
    return { ok: true, paid: BBPAY_PAID.has(status), status, orderId, amount: p.amount ?? "", tradeNo: `bbpay:${p.trade_no ?? ""}` };
  },
  async query(inst, orderId) {
    const cfg = bbpayCfg(inst);
    if (!cfg) return { ok: false, reason: "bbpay_not_configured" };
    // every number this order used (they run 0, 1, 2 … without gaps): a paid one wins, else the last one's state
    let last: PaymentQuery = { ok: true, paid: false, status: "not_exist", amount: "", tradeNo: "" };
    for (let n = 0; n < BBPAY_MAX_TRIES; n++) {
      const r = await bbpayCall(cfg, "GET", `/api/vibe/orders/${encodeURIComponent(bbpayTradeNo(orderId, n))}`);
      if (!r.ok) return { ok: false, reason: r.reason };
      if (r.status === 404) break;
      if (r.status < 200 || r.status >= 300) return { ok: false, reason: bbpayError(r.status, r.json) };
      const j = r.json ?? {};
      if (j.livemode !== undefined && Boolean(j.livemode) !== cfg.live) return { ok: false, reason: "livemode_mismatch" };
      const status = String(j.trade_status ?? "");
      // the query answer says total_amount; only the notice says amount (2026-11-08: reading amount here made every real payment look forged)
      const amount = String(j.total_amount ?? "");
      const paid = BBPAY_PAID.has(status);
      // an answer we can't read is not the gateway disagreeing: a refusal without the 「换密钥」 alarm, and BBpay resends
      if (paid && !amount) return { ok: false, reason: "bbpay_query: 查单结果里没有金额" };
      last = { ok: true, paid, status, amount, tradeNo: `bbpay:${String(j.trade_no ?? "")}` };
      if (last.paid) return last;
    }
    return last;
  },
};

/** BBpay's dates are Beijing days, the last one included ("2027-03-01" = until 23:59:59 that day); null = no end. */
function bbpayDate(v: unknown): number | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  const s = String(v);
  const at = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T23:59:59+08:00`) : Date.parse(s);
  return Number.isFinite(at) ? at : null;
}

/** BBpay 续期 (2026-11-02): redeem a 兑换码 on the owner's own BBpay account (its key); the same code again is a replay, not a second month. */
export async function bbpayRedeem(inst: InstanceInfo, code: string): Promise<{ ok: true; plan: string; months: number; expiresAt: number; replayed: boolean } | { ok: false; status: number; reason: string }> {
  const cfg = bbpayCfg(inst);
  if (!cfg) return { ok: false, status: 0, reason: "bbpay_not_configured" };
  const r = await bbpayCall(cfg, "POST", "/api/vibe/redeem", { code });
  if (!r.ok) return { ok: false, status: 0, reason: `bbpay_error: ${r.reason}` };
  if (r.status === 200 || r.status === 201) return { ok: true, plan: String(r.json?.plan ?? ""), months: Number(r.json?.months ?? 0), expiresAt: bbpayDate(r.json?.expires_at) ?? 0, replayed: r.json?.replayed === true };
  // a lifetime account takes no code (409, reason lifetime_account): nothing changes and the code stays unused
  if (r.status === 409 && r.json?.reason === "lifetime_account") return { ok: false, status: 409, reason: "bbpay_lifetime: 长期账号无需兑换" };
  const why = r.status === 401 ? "BBpay 密钥不对" : r.status === 404 ? "兑换码不存在" : r.status === 409 ? "兑换码已被别的账号用过或作废了" : r.status === 429 ? "兑换太频繁" : r.status === 400 ? "兑换码格式不对" : "";
  return { ok: false, status: r.status, reason: `bbpay_redeem_failed: ${r.status}${why ? ` ${why}` : ""}${r.json?.error ? ` (${String(r.json.error).slice(0, 80)})` : ""}` };
}

/** The owner's BBpay account (GET /api/vibe/account): its plan and paid-until, for the admin's 测试连接. */
export async function bbpayAccount(inst: InstanceInfo): Promise<{ ok: true; name: string; plan: string; expiresAt: number | null; graceUntil: number | null; status: string; livemode: boolean } | { ok: false; reason: string }> {
  const cfg = bbpayCfg(inst);
  if (!cfg) return { ok: false, reason: "bbpay_not_configured: 两把密钥都要填" };
  const r = await bbpayCall(cfg, "GET", "/api/vibe/account");
  if (!r.ok) return { ok: false, reason: `bbpay_error: ${r.reason}` };
  if (r.status !== 200) return { ok: false, reason: bbpayError(r.status, r.json) };
  const j = r.json ?? {};
  return { ok: true, name: String(j.name ?? ""), plan: String(j.plan ?? ""), expiresAt: bbpayDate(j.expires_at), graceUntil: bbpayDate(j.grace_until), status: String(j.status ?? ""), livemode: j.livemode === true };
}

/** 测试连接's verdict on the account bbpayAccount read, for the shop admin and the 总控台 alike. A 免费体验 account
 * has not paid its first month: BBpay refuses its live orders (402),
 * so a live key on it does not pass; its test key still does (sandbox orders work). Its paid-until is a past day, never shown. */
export function bbpayAccountVerdict(a: Extract<Awaited<ReturnType<typeof bbpayAccount>>, { ok: true }>, apiKey: string): { ok: boolean; note: string } {
  if (a.livemode !== apiKey.startsWith("bbp_live_")) return { ok: false, note: "BBpay 说这把密钥是测试还是正式，和密钥开头对不上" };
  const who = a.name || "你的账号";
  if (a.status === "trial") {
    if (a.livemode) return { ok: false, note: "BBpay 免费体验：还没付第一个月，正式收款会被拒绝。在 BBpay 付完第一个月再点一次测试" };
    return { ok: true, note: `BBpay 已连上：${who}，免费体验（测试密钥）。正式收款要先在 BBpay 付第一个月` };
  }
  const day = (t: number | null) => (t ? new Date(t).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" }) : "长期");
  const state = a.status === "active" ? "正常" : a.status === "grace" ? `已到期，宽限到 ${day(a.graceUntil)}` : a.status === "suspended" ? "已暂停（续费或兑换后恢复）" : a.status;
  return { ok: true, note: `BBpay 已连上：${who}，${state}，有效期到 ${day(a.expiresAt)}${a.livemode ? "" : "（测试密钥）"}` };
}
