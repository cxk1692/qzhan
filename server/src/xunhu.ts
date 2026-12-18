// 虎皮椒（Xunhu Pay）微信支付模块 —— 独立支付渠道，与其他支付方式隔离。
// 下单：服务端 POST https://api.xunhupay.com/payment/do.html（表单），返回 JSON 中的 url 跳转支付。
// 回调：POST /xunhu/notify（表单），验 hash 签名通过且 status=OD 后自动确认。
// 密钥从环境变量读取（XUNHU_APPID / XUNHU_APPSECRET），不硬编码，不进数据库。

import { createHash, randomBytes } from "node:crypto";
import { siteBase } from "./core/brand";
import { safeEqual } from "./core/safe_equal";

export const XUNHU_GATEWAY = "https://api.xunhupay.com/payment/do.html";
export const XUNHU_VERSION = "1.1";

export interface XunhuConfig {
  appid: string;
  appSecret: string;
  gateway: string;
}

export function getXunhuConfig(): XunhuConfig | null {
  const appid = (process.env.XUNHU_APPID ?? "").trim();
  const appSecret = (process.env.XUNHU_APPSECRET ?? "").trim();
  const gateway = (process.env.XUNHU_GATEWAY ?? XUNHU_GATEWAY).trim().replace(/\/+$/, "");
  if (!appid || !appSecret) return null;
  return { appid, appSecret, gateway };
}

/**
 * 虎皮椒签名算法（官方 PHP/Python SDK：generate_xh_hash）：
 * 1. 按参数名 ASCII 从小到大排序，hash、空值不参与
 * 2. 拼成 key=value&key=value（值不做 URL 编码）
 * 3. 字符串末尾直接拼接 AppSecret，MD5，小写
 */
export function xunhuSign(params: Record<string, string>, appSecret: string): string {
  const keys = Object.keys(params)
    .filter((k) => k !== "hash" && params[k] !== "" && params[k] != null)
    .sort();
  const prestr = keys.map((k) => `${k}=${params[k]}`).join("&");
  return createHash("md5").update(prestr + appSecret, "utf8").digest("hex");
}

/** 校验虎皮椒回调签名 */
export function verifyXunhuNotify(params: Record<string, string>, appSecret: string): boolean {
  const given = (params["hash"] ?? "").toLowerCase();
  if (!given) return false;
  return safeEqual(xunhuSign(params, appSecret).toLowerCase(), given);
}

/** 随机字符串（nonce_str） */
export function xunhuNonce(len = 16): string {
  return randomBytes(Math.ceil(len / 2)).toString("hex").slice(0, len);
}

/** 构建下单请求参数（含 hash 签名） */
export function buildXunhuOrderParams(opts: {
  cfg: XunhuConfig;
  tradeOrderId: string;
  totalFeeYuan: string; // 元，保留两位小数，如 "2.04"
  title: string;
  notifyUrl: string;
  returnUrl: string;
  callbackUrl: string;
}): Record<string, string> {
  const { cfg, tradeOrderId, totalFeeYuan, title, notifyUrl, returnUrl, callbackUrl } = opts;
  const nowSec = String(Math.floor(Date.now() / 1000));
  const params: Record<string, string> = {
    version: XUNHU_VERSION,
    lang: "zh-cn",
    plugins: "wechat",
    appid: cfg.appid,
    trade_order_id: tradeOrderId,
    payment: "wechat",
    is_app: "Y",
    total_fee: totalFeeYuan,
    title,
    description: "",
    time: nowSec,
    notify_url: notifyUrl,
    return_url: returnUrl,
    callback_url: callbackUrl,
    nonce_str: `${nowSec}${xunhuNonce(8)}`,
  };
  params["hash"] = xunhuSign(params, cfg.appSecret);
  return params;
}

export interface XunhuCreateResult {
  ok: boolean;
  url: string;
  errmsg: string;
}

/**
 * 服务端下单：POST 表单到虎皮椒网关，解析 JSON 返回中的支付跳转 url。
 * 成功返回 { ok: true, url }；失败返回 { ok: false, errmsg }。
 */
export async function createXunhuPayment(
  cfg: XunhuConfig,
  opts: {
    tradeOrderId: string;
    totalFeeYuan: string;
    title: string;
    notifyUrl: string;
    returnUrl: string;
    callbackUrl: string;
  },
): Promise<XunhuCreateResult> {
  const params = buildXunhuOrderParams({ cfg, ...opts });
  const body = new URLSearchParams(params);
  let resp: Response;
  try {
    resp = await fetch(cfg.gateway, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: `${siteBase()}/`,
      },
      body: body.toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    return { ok: false, url: "", errmsg: `network_error:${err instanceof Error ? err.message : String(err)}` };
  }
  const text = await resp.text();
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { ok: false, url: "", errmsg: `bad_json:${text.slice(0, 200)}` };
  }
  const url = typeof data["url"] === "string" ? (data["url"] as string) : "";
  if (!url) {
    const errmsg =
      typeof data["errmsg"] === "string"
        ? (data["errmsg"] as string)
        : typeof data["msg"] === "string"
          ? (data["msg"] as string)
          : `no_url:${text.slice(0, 200)}`;
    return { ok: false, url: "", errmsg };
  }
  return { ok: true, url, errmsg: "" };
}

/** 虎皮椒回调关键字段 */
export interface XunhuCallback {
  tradeOrderId: string;
  totalFee: string;
  transactionId: string;
  status: string;
  plugins: string;
}

export function parseXunhuCallback(params: Record<string, string>): XunhuCallback {
  return {
    tradeOrderId: (params["trade_order_id"] ?? "").trim(),
    totalFee: (params["total_fee"] ?? "").trim(),
    transactionId: (params["transaction_id"] ?? "").trim(),
    status: (params["status"] ?? "").trim(),
    plugins: (params["plugins"] ?? "").trim(),
  };
}
