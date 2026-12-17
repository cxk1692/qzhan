// 支付宝手机网站支付（Alipay WAP Pay）—— alipay.trade.wap.pay 跳转付款 + 异步通知 RSA2 验签，
// 另有 alipay.trade.query（后台「自检」和通知丢失时主动查单）。
//
// 2026-10-21 重做（支付宝官方接口方案）：
// - 只用「密钥 / 公钥模式」，和开放平台「接口加签方式」一致；证书模式的代码删掉了
//   （以前写死公钥模式，验签公钥却先从证书文件读，两边不一致就验签失败）。
// - 每个支付宝账号是后台「API 实例」里一个 alipay_wap 实例：app_id、支付宝公钥在配置里，
//   应用私钥是只写不读的加密密钥（api_secret）。不再读服务器上的文件或环境变量。
// - 应用私钥 PKCS8 和 PKCS1 都认；读不出来时 alipayConfigFrom() 写清原因，不再静默返回 null。
// - timestamp 用北京时间（UTC+8）；服务器是 UTC，以前差 8 小时。
// 签名（RSA2）：请求只过滤 sign 和空值（sign_type 参与签名），异步通知验签过滤 sign / sign_type / 空值，按参数名 ASCII 排序拼 key=value&…（值不编码），SHA256withRSA，base64。

import { createPrivateKey, createPublicKey, createSign, createVerify, type KeyObject } from "node:crypto";

export const ALIPAY_GATEWAY_PROD = "https://openapi.alipay.com/gateway.do";
export const ALIPAY_WAP_PRODUCT_CODE = "QUICK_WAP_WAY";

export interface AlipayConfig {
  appId: string;
  appPrivateKey: KeyObject;
  alipayPublicKey: KeyObject;
  gateway: string;
}
/** Body of a PEM (or bare base64, or a dotenv "\n" one-liner) as DER bytes, plus the PEM label if any. */
function keyBytes(raw: string): { der: Buffer; label: string } | null {
  let s = (raw ?? "").trim().replace(/\\n/g, "\n");
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1);
  if (!s) return null;
  const m = s.match(/-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END/);
  const b64 = (m ? m[2]! : s).replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(b64)) return null;
  return { der: Buffer.from(b64, "base64"), label: m ? m[1]!.trim() : "" };
}
/** The app private key, PKCS8 or PKCS1 (the Alipay key tool can produce either). */
export function parsePrivateKey(raw: string): KeyObject {
  const k = keyBytes(raw);
  if (!k) throw new Error("应用私钥为空或不是 base64");
  const order: ("pkcs8" | "pkcs1")[] = k.label === "RSA PRIVATE KEY" ? ["pkcs1", "pkcs8"] : ["pkcs8", "pkcs1"];
  for (const type of order) {
    try {
      const key = createPrivateKey({ key: k.der, format: "der", type });
      if (key.asymmetricKeyType === "rsa") return key;
    } catch { /* try the other one */ }
  }
  throw new Error("应用私钥读不出来（既不是 PKCS8 也不是 PKCS1 的 RSA 私钥）");
}
export function parsePublicKey(raw: string): KeyObject {
  const k = keyBytes(raw);
  if (!k) throw new Error("支付宝公钥为空或不是 base64");
  for (const type of ["spki", "pkcs1"] as const) {
    try { return createPublicKey({ key: k.der, format: "der", type }); } catch { /* next */ }
  }
  throw new Error("支付宝公钥读不出来");
}

/** An account's config from its admin entry, or why it is not usable (shown by the self-check). */
export function alipayConfigFrom(raw: { appId?: unknown; privateKey?: unknown; publicKey?: unknown; gateway?: unknown }): { ok: true; cfg: AlipayConfig } | { ok: false; reason: string } {
  const appId = String(raw.appId ?? "").trim();
  if (!/^\d{16}$/.test(appId)) return { ok: false, reason: "APPID 应是 16 位数字" };
  if (!String(raw.privateKey ?? "").trim()) return { ok: false, reason: "还没有填应用私钥" };
  if (!String(raw.publicKey ?? "").trim()) return { ok: false, reason: "还没有填支付宝公钥" };
  try {
    return {
      ok: true,
      cfg: {
        appId,
        appPrivateKey: parsePrivateKey(String(raw.privateKey)),
        alipayPublicKey: parsePublicKey(String(raw.publicKey)),
        gateway: (String(raw.gateway ?? "").trim() || ALIPAY_GATEWAY_PROD).replace(/\/+$/, ""),
      },
    };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
function signContent(params: Record<string, string>, drop: string[]): string {
  return Object.keys(params)
    .filter((k) => !drop.includes(k) && params[k] !== "" && params[k] != null)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
}
/** What we sign on a request (wap.pay link, trade.query): every non-empty parameter except sign; sign_type is signed too. */
export function buildSignContent(params: Record<string, string>): string {
  return signContent(params, ["sign"]);
}
/** What Alipay signed on an async notify: every non-empty parameter except sign and sign_type. */
export function buildNotifySignContent(params: Record<string, string>): string {
  return signContent(params, ["sign", "sign_type"]);
}
export function rsa2Sign(content: string, privateKey: KeyObject | string): string {
  return createSign("RSA-SHA256").update(content, "utf8").sign(privateKey, "base64");
}
export function rsa2Verify(content: string, signatureB64: string, publicKey: KeyObject | string): boolean {
  try {
    return createVerify("RSA-SHA256").update(content, "utf8").verify(publicKey, signatureB64, "base64");
  } catch {
    return false;
  }
}

/** yyyy-MM-dd HH:mm:ss in Beijing time (UTC+8, no daylight saving). */
export function alipayTimestamp(d: Date = new Date()): string {
  const b = new Date(d.getTime() + 8 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${b.getUTCFullYear()}-${p(b.getUTCMonth() + 1)}-${p(b.getUTCDate())} ${p(b.getUTCHours())}:${p(b.getUTCMinutes())}:${p(b.getUTCSeconds())}`;
}

function commonParams(cfg: AlipayConfig, method: string, biz: Record<string, string>, at?: Date): Record<string, string> {
  return { app_id: cfg.appId, method, format: "JSON", charset: "utf-8", sign_type: "RSA2", timestamp: alipayTimestamp(at), version: "1.0", biz_content: JSON.stringify(biz) };
}
const query = (params: Record<string, string>) => Object.keys(params).map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k]!)}`).join("&");

/** timeoutMin: Alipay closes the trade after this many minutes (timeout_express), so nobody pays long after we cancelled. */
const payWindow = (biz: Record<string, string>, timeoutMin?: number) => { if (timeoutMin && timeoutMin > 0) biz.timeout_express = `${Math.max(1, Math.floor(timeoutMin))}m`; };
/** 手机网站支付跳转 URL（alipay.trade.wap.pay） */
export function buildWapPayUrl(opts: { cfg: AlipayConfig; outTradeNo: string; totalAmountYuan: string; subject: string; notifyUrl: string; returnUrl: string; quitUrl?: string; timeoutMin?: number; at?: Date }): string {
  const { cfg } = opts;
  const biz: Record<string, string> = { out_trade_no: opts.outTradeNo, product_code: ALIPAY_WAP_PRODUCT_CODE, total_amount: opts.totalAmountYuan, subject: opts.subject };
  if (opts.quitUrl) biz.quit_url = opts.quitUrl;
  payWindow(biz, opts.timeoutMin);
  const params = { ...commonParams(cfg, "alipay.trade.wap.pay", biz, opts.at), notify_url: opts.notifyUrl, return_url: opts.returnUrl };
  const sign = rsa2Sign(buildSignContent(params), cfg.appPrivateKey);
  return `${cfg.gateway}?${query(params)}&sign=${encodeURIComponent(sign)}`;
}

/** 电脑网站支付跳转 URL（alipay.trade.page.pay，2026-10-22）：同一个应用、同一套回调和查单，只是收银台换成电脑版。 */
export const ALIPAY_PAGE_PRODUCT_CODE = "FAST_INSTANT_TRADE_PAY";
export function buildPagePayUrl(opts: { cfg: AlipayConfig; outTradeNo: string; totalAmountYuan: string; subject: string; notifyUrl: string; returnUrl: string; timeoutMin?: number; at?: Date }): string {
  const { cfg } = opts;
  const biz: Record<string, string> = { out_trade_no: opts.outTradeNo, product_code: ALIPAY_PAGE_PRODUCT_CODE, total_amount: opts.totalAmountYuan, subject: opts.subject };
  payWindow(biz, opts.timeoutMin);
  const params = { ...commonParams(cfg, "alipay.trade.page.pay", biz, opts.at), notify_url: opts.notifyUrl, return_url: opts.returnUrl };
  const sign = rsa2Sign(buildSignContent(params), cfg.appPrivateKey);
  return `${cfg.gateway}?${query(params)}&sign=${encodeURIComponent(sign)}`;
}

/** 异步通知验签（RSA2，支付宝公钥） */
export function verifyAlipayNotify(params: Record<string, string>, alipayPublicKey: KeyObject | string): boolean {
  const sign = params.sign ?? "";
  if (!sign || (params.sign_type ?? "").toUpperCase() !== "RSA2") return false;
  return rsa2Verify(buildNotifySignContent(params), sign, alipayPublicKey);
}

export interface AlipayNotify { appId: string; outTradeNo: string; tradeNo: string; totalAmount: string; tradeStatus: string; buyerId: string }
export function parseAlipayNotify(params: Record<string, string>): AlipayNotify {
  return { appId: params.app_id ?? "", outTradeNo: params.out_trade_no ?? "", tradeNo: params.trade_no ?? "", totalAmount: params.total_amount ?? "", tradeStatus: params.trade_status ?? "", buyerId: params.buyer_id ?? "" };
}

export type TradeQuery =
  | { ok: true; code: string; msg: string; subCode: string; subMsg: string; tradeStatus: string; totalAmount: string; tradeNo: string; outTradeNo: string; signedOk: boolean }
  | { ok: false; reason: string };

/** The signed part of a gateway answer: the raw JSON of `<name>` exactly as sent (it is what Alipay signed). */
export function signedSlice(body: string, name: string): string | null {
  const key = `"${name}":`;
  const start = body.indexOf(key);
  if (start < 0) return null;
  let i = start + key.length;
  while (body[i] === " ") i++;
  if (body[i] !== "{") return null;
  let depth = 0, inStr = false;
  for (let j = i; j < body.length; j++) {
    const ch = body[j];
    if (inStr) { if (ch === "\\") j++; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return body.slice(i, j + 1);
  }
  return null;
}

/** alipay.trade.query. The answer counts only when its signature checks out (signedOk). */
export async function tradeQuery(cfg: AlipayConfig, outTradeNo: string, fetchImpl: typeof fetch = fetch): Promise<TradeQuery> {
  const params = commonParams(cfg, "alipay.trade.query", { out_trade_no: outTradeNo });
  const sign = rsa2Sign(buildSignContent(params), cfg.appPrivateKey);
  let body = "";
  try {
    const res = await fetchImpl(cfg.gateway, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded;charset=utf-8" }, body: `${query(params)}&sign=${encodeURIComponent(sign)}`, signal: AbortSignal.timeout(15_000) });
    body = await res.text();
  } catch (e) {
    return { ok: false, reason: `network: ${e instanceof Error ? e.message : String(e)}` };
  }
  let json: any;
  try { json = JSON.parse(body); } catch { return { ok: false, reason: `支付宝返回的不是 JSON：${body.slice(0, 120)}` }; }
  const r = json.alipay_trade_query_response ?? json.error_response ?? {};
  const slice = signedSlice(body, json.alipay_trade_query_response ? "alipay_trade_query_response" : "error_response");
  const signedOk = !!slice && typeof json.sign === "string" && rsa2Verify(slice, json.sign, cfg.alipayPublicKey);
  return { ok: true, code: String(r.code ?? ""), msg: String(r.msg ?? ""), subCode: String(r.sub_code ?? ""), subMsg: String(r.sub_msg ?? ""), tradeStatus: String(r.trade_status ?? ""), totalAmount: String(r.total_amount ?? ""), tradeNo: String(r.trade_no ?? ""), outTradeNo: String(r.out_trade_no ?? ""), signedOk };
}

/** 金额格式化为两位小数（与支付宝 total_amount 对账用） */
export function yuan2(yuan: number): string {
  return (Math.round(yuan * 100) / 100).toFixed(2);
}
