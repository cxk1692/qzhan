// ZPay（易支付）支付模块 —— 独立支付渠道，与其他支付方式隔离。
// 支持支付宝/微信：跳转收银台（submit.php）+ 异步回调（notify_url）自动确认。
// 手续费 2% 由用户承担：实付金额 = 订单金额 × 1.02。

import { createHash } from "node:crypto";
import { safeEqual } from "./core/safe_equal";

export const ZPAY_FEE_RATE = 0.02;

export interface ZPayConfig {
  pid: string;
  key: string;
  gateway: string;
}

export function getZPayConfig(): ZPayConfig | null {
  const pid = (process.env.ZPAY_PID ?? "").trim();
  const key = (process.env.ZPAY_KEY ?? "").trim();
  const gateway = (process.env.ZPAY_GATEWAY ?? "https://zpayz.cn/").trim().replace(/\/+$/, "/");
  if (!pid || !key) return null;
  return { pid, key, gateway };
}

/**
 * ZPay MD5 签名算法：
 * 1. 所有参数按参数名 ASCII 从小到大排序，sign、sign_type、空值不参与
 * 2. 拼成 key=value&key=value（值不做 URL 编码）
 * 3. 字符串末尾拼接商户密钥，MD5，小写
 */
export function signParams(params: Record<string, string>, key: string): string {
  const keys = Object.keys(params)
    .filter((k) => k !== "sign" && k !== "sign_type" && params[k] !== "" && params[k] != null)
    .sort();
  const prestr = keys.map((k) => `${k}=${params[k]}`).join("&");
  return createHash("md5").update(prestr + key, "utf8").digest("hex");
}

/** 校验回调签名 */
export function verifyCallback(params: Record<string, string>, key: string): boolean {
  const given = (params["sign"] ?? "").toLowerCase();
  if (!given) return false;
  return safeEqual(signParams(params, key).toLowerCase(), given);
}

/** 含 2% 手续费的实付金额（元，保留两位小数） */
export function zpayPayable(orderAmountYuan: number): string {
  const v = Math.round(orderAmountYuan * (1 + ZPAY_FEE_RATE) * 100) / 100;
  return v.toFixed(2);
}

/** 构建跳转收银台 URL（submit.php） */
export function buildSubmitUrl(opts: {
  cfg: ZPayConfig;
  orderId: string;
  specName: string;
  payableYuan: number;
  payType: "alipay" | "wxpay";
  notifyUrl: string;
  returnUrl: string;
  sitename?: string;
  /** Exact amount to charge (fee already included). Without it: payableYuan × 1.02. */
  money?: string;
}): string {
  const { cfg, orderId, specName, payableYuan, payType, notifyUrl, returnUrl, sitename } = opts;
  const params: Record<string, string> = {
    pid: cfg.pid,
    type: payType,
    out_trade_no: orderId,
    notify_url: notifyUrl,
    return_url: returnUrl,
    name: specName,
    money: opts.money ?? zpayPayable(payableYuan),
  };
  if (sitename) params["sitename"] = sitename;
  const sign = signParams(params, cfg.key);
  const qs = Object.keys(params)
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
    .join("&");
  return `${cfg.gateway}submit.php?${qs}&sign=${sign}&sign_type=MD5`;
}

/** 从回调参数解析出关键字段 */
export interface ZPayCallback {
  pid: string;
  outTradeNo: string;
  tradeNo: string;
  money: string;
  tradeStatus: string;
  type: string;
  param: string;
}

export function parseCallback(searchParams: URLSearchParams): ZPayCallback {
  return {
    pid: searchParams.get("pid") ?? "",
    outTradeNo: searchParams.get("out_trade_no") ?? "",
    tradeNo: searchParams.get("trade_no") ?? "",
    money: searchParams.get("money") ?? "",
    tradeStatus: searchParams.get("trade_status") ?? "",
    type: searchParams.get("type") ?? "",
    param: searchParams.get("param") ?? "",
  };
}

export function callbackParamsToRecord(searchParams: URLSearchParams): Record<string, string> {
  const rec: Record<string, string> = {};
  searchParams.forEach((v, k) => {
    rec[k] = v;
  });
  return rec;
}
