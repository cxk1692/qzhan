import type { InstanceInfo, PaymentAdapter } from "../types";
import type { Channel } from "../../core/pay_directory";
import { buildSubmitUrl, verifyCallback } from "../../zpay";

export type PaymentBinding = {
  provider: string;
  base: string;
  domain: string;
  channel: Channel;
  pid: string;
  key: string;
  recipient: string;
};
export function binding(secret: string): PaymentBinding | null {
  try {
    const c = JSON.parse(secret) as PaymentBinding;
    return c.key && c.pid && c.base && c.domain && c.recipient ? c : null;
  } catch {
    return null;
  }
}
// Selected providers must support form POST for both lookups. Never log a response body or put a key in the URL.
async function lookup(c: PaymentBinding, order?: string) {
  try {
    const body = new URLSearchParams({ pid: c.pid, key: c.key, act: order ? "order" : "query" });
    if (order) body.set("out_trade_no", order);
    const res = await fetch(c.base + "api.php", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(9000),
      redirect: "error",
    });
    if (!res.ok) return null;
    const j = (await res.json()) as Record<string, unknown>;
    return j && (j.code === 1 || j.code === "1") && String(j.pid) === c.pid ? j : null;
  } catch {
    return null;
  }
}
export async function recipient(c: PaymentBinding) {
  const j = await lookup(c);
  if (
    !j ||
    Number(j.active) !== 1 ||
    j.livemode !== true ||
    !(j.type === c.channel || (Array.isArray(j.channels) && j.channels.includes(c.channel)))
  )
    return "";
  return typeof j.name === "string" && j.name.length <= 100 ? j.name.trim() : "";
}
const money = (s: string) => /^\d{1,9}(\.\d{1,2})?$/.test(s) && Number(s) > 0;
const trade = (s: string) => /^[a-zA-Z0-9_-]{1,96}$/.test(s);
export function connectedPay(channel: Channel): PaymentAdapter {
  const type = "epay_" + channel;
  const config = (i: InstanceInfo | null) => {
    const c = i?.type === type && i.mode === "live" ? binding(i.secret) : null;
    return c?.channel === channel ? c : null;
  };
  const proof = (c: PaymentBinding, n: string) => ["epay", c.provider, c.pid, n].join(":");
  return {
    type,
    label: channel === "wxpay" ? "微信支付" : "支付宝",
    methodKeys: [type],
    defaultFeeRate: 0,
    ackOk: "success",
    ackFail: "error",
    configured: (i) => !!config(i),
    async create({ inst, orderId, subject, payable, siteName }) {
      const c = config(inst);
      if (!c || !inst || !money(payable)) return { ok: false, reason: "payment_unavailable" };
      if ((await recipient(c)) !== c.recipient)
        return { ok: false, reason: "payment_unavailable: 收款机构未确认账户权限，请联系店主" };
      const origin = "https://" + c.domain;
      const payUrl = buildSubmitUrl({
        cfg: { pid: c.pid, key: c.key, gateway: c.base },
        orderId: inst.key + "-" + orderId,
        specName: subject,
        payableYuan: Number(payable),
        payType: channel,
        notifyUrl: origin + "/pay/notify/" + inst.key,
        returnUrl: origin + "/#/order/" + orderId,
        sitename: siteName,
        money: payable,
      });
      return { ok: true, payUrl };
    },
    parseNotify(inst, p) {
      const c = config(inst);
      if (!c || !inst || !verifyCallback(p, c.key)) return { ok: false, reason: "bad_sign" };
      const prefix = inst.key + "-";
      if (
        p.pid !== c.pid ||
        p.type !== channel ||
        !p.out_trade_no?.startsWith(prefix) ||
        !trade(p.trade_no ?? "") ||
        !money(p.money ?? "")
      )
        return { ok: false, reason: "payment_mismatch" };
      return {
        ok: true,
        paid: p.trade_status === "TRADE_SUCCESS",
        status: p.trade_status ?? "",
        orderId: p.out_trade_no.slice(prefix.length),
        amount: p.money!,
        tradeNo: proof(c, p.trade_no!),
      };
    },
    async query(inst, orderId) {
      const c = config(inst);
      if (!c || !inst) return { ok: false, reason: "payment_unavailable" };
      const id = inst.key + "-" + orderId;
      const j = await lookup(c, id);
      // Some signed checkout links never get opened. Only a definitive answer for this exact order counts as unpaid.
      if (j?.type === channel && j.out_trade_no === id && j.status === "not_found") {
        return { ok: true, paid: false, status: "not_found", amount: "", tradeNo: "" };
      }
      if (
        !j ||
        j.type !== channel ||
        j.out_trade_no !== id ||
        !money(String(j.money)) ||
        ![0, 1, "0", "1"].includes(j.status as number) ||
        !trade(String(j.trade_no ?? ""))
      )
        return { ok: false, reason: "未能确认对应商户、渠道与订单，请到收款机构核实" };
      return {
        ok: true,
        paid: Number(j.status) === 1,
        status: String(j.status),
        amount: String(j.money),
        tradeNo: proof(c, String(j.trade_no)),
      };
    },
  };
}
