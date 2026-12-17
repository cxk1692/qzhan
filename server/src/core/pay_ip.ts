// 下单和付款同一个网络.
// docs/refactor/pay-ip-2026-11-30.md
//
// The 总控台 switch comes to each hosted shop in its signed state (payIpCheck). When it is on,
// a buyer who starts paying an order on our side — 去支付 at a gateway (BBpay, Stripe, 虎皮椒, 官方支付宝, ZPay) or opening USDT 自动到账 — must be
// on the network the order was made from: the same IPv4 /24 or the same IPv6 /64 (a phone's or a home's address moves inside these; IPv4 against
// IPv6 counts as another network). Otherwise nothing opens and the buyer is told to order again from where they are now.
//
// What it cannot see, and does not claim to: a 收款码 screenshot, the gateway's own pay page passed on after it opened, a USDT transfer — those
// happen off our site, and only the payment platform knows who paid. Orders with no recorded IP (from before the IP was kept, made internally)
// are not checked; payment callbacks never are (they come from the platform, not the buyer).
import { currentRequest } from "../auth";
import { v4ToInt, v6ToBigInt } from "../client_ip";
import type { Ctx } from "../space-sdk";
import { currentPlan } from "./plan";

export const PAY_IP_REASON = "pay_ip_mismatch: 为了防止骗子让别人代付，付款要用下单时的同一个网络。你现在的网络和下单时不一样（比如手机从 Wi-Fi 换成了流量），请在现在这个网络下重新下单，再付款";

type Net = { v: 4; key: number } | { v: 6; key: bigint } | null;
function netOf(raw: string): Net {
  let ip = raw.trim().toLowerCase().replace(/%.*$/, ""); // a zone id (fe80::1%eth0) is not part of the address
  if (ip.startsWith("::ffff:") && ip.includes(".")) ip = ip.slice(7); // an IPv4 address the socket wrote as IPv6
  const v4 = v4ToInt(ip);
  if (v4 != null) return { v: 4, key: v4 >>> 8 }; // /24
  const v6 = ip.includes(":") ? v6ToBigInt(ip) : null;
  return v6 != null ? { v: 6, key: v6 >> 64n } : null; // /64
}

/** the same /24 (IPv4) or /64 (IPv6); an address we cannot read only matches itself */
export function sameNetwork(a: string, b: string): boolean {
  const x = netOf(a), y = netOf(b);
  if (!x || !y) return a.trim().toLowerCase() === b.trim().toLowerCase();
  return x.v === y.v && x.key === y.key;
}

/** the network only (1.2.3.x, 2001:db8:1:2::/64), for the 操作记录: enough to see what happened, not the buyer's address */
export function netLabel(raw: string): string {
  const n = netOf(raw);
  if (!n) return raw.trim() ? "?" : "";
  if (n.v === 4) return `${n.key >>> 16}.${(n.key >>> 8) & 255}.${n.key & 255}.x`;
  const g = [48n, 32n, 16n, 0n].map((s) => ((n.key >> s) & 0xffffn).toString(16));
  return `${g.join(":")}::/64`;
}

/** the 总控台 switch, as this hosted shop's signed state carries it (aiqq.io itself has no state: off) */
export function payIpCheckOn(ctx: Ctx): boolean {
  const v = currentPlan(ctx);
  return v.hosted && v.state?.payIpCheck === true;
}

/**
 * "" = go on; else the refusal, with the networks for the 操作记录. `orderIp`: the IP the order (a cart: its lead order) was made from;
 * `nowIp`: the request's, from server.ts (never from the buyer's own arguments).
 */
export function payIpRefusal(ctx: Ctx, orderIp: string | null | undefined, nowIp = currentRequest()?.ip ?? ""): { reason: string; orderNet: string; nowNet: string } | null {
  if (!payIpCheckOn(ctx)) return null;
  const made = (orderIp ?? "").trim(), here = nowIp.trim();
  if (!made || !here || sameNetwork(made, here)) return null;
  return { reason: PAY_IP_REASON, orderNet: netLabel(made), nowNet: netLabel(here) };
}
