// 店主自己接的货源平台. What an address has to be before it can
// even be asked for, and what it has to resolve to each time we call it. No dependencies: the 总控台 uses this too.
import { lookup } from "node:dns/promises";

export type HostLookup = (host: string) => Promise<string[]>;
const realLookup: HostLookup = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

/** The host of an address, lower case; "" when it can't be read. */
export function upstreamHostOf(url: string): string {
  try { return new URL(url.trim()).hostname.toLowerCase(); } catch { return ""; }
}

const NOT_PUBLIC_NAME = /(^|\.)(localhost|local|internal|intranet|lan|home|arpa|invalid)$/;
/** Ours: a shop on our own server is 「拿货」, and our server must not be made to call itself. */
const OUR_DOMAINS = /(^|\.)(aiqq\.io|qqai\.app|qzhanxx\.com)$/;

/** Why this can't be a supplier's address ("" = it can be asked for): https on the normal port, a public name, nothing else. */
export function upstreamFormatProblem(url: string): string {
  let u: URL;
  try { u = new URL(url.trim()); } catch { return "upstream_format: 地址要写成 https://对方的域名/路径"; }
  if (u.protocol !== "https:") return "upstream_format: 地址要以 https:// 开头";
  if (u.username || u.password) return "upstream_format: 地址里不能带账号密码";
  if (u.port && u.port !== "443") return "upstream_format: 地址不能带别的端口";
  const host = u.hostname.toLowerCase();
  // (the URL parser has already turned 0x7f.1 and 2130706433 into 127.0.0.1)
  if (host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host)) return "upstream_format: 要填域名，不能填 IP";
  if (!host.includes(".") || NOT_PUBLIC_NAME.test(host)) return "upstream_format: 这不是公网域名";
  if (OUR_DOMAINS.test(host)) return "upstream_format: 这是 Q站 自己的地址；从别的 Q站 店进货用「拿货」";
  return "";
}

/** An address that isn't on the public internet: loopback, private ranges, link-local (the cloud's metadata lives there), carrier NAT, multicast. */
export function isPrivateAddress(ip: string): boolean {
  const a = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  const v4 = mapped ? mapped[1]! : a;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) {
    const [p, q] = v4.split(".").map(Number) as [number, number];
    return p === 0 || p === 10 || p === 127 || p >= 224 || (p === 100 && q >= 64 && q <= 127) || (p === 169 && q === 254) || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 192 && q === 0) || (p === 198 && (q === 18 || q === 19));
  }
  return a === "::" || a === "::1" || /^(fc|fd|fe[89ab]|ff)/.test(a) || a.startsWith("64:ff9b:") || a.startsWith("2001:db8:");
}

/** What a name resolves to now. Every address has to be public, or the answer could be chosen after the check (a name can change at any time). */
export async function resolvedAddressProblem(host: string, look: HostLookup = realLookup): Promise<{ problem: string; ips: string[] }> {
  let ips: string[];
  try { ips = await look(host); } catch { return { problem: "upstream_address: 这个域名现在解析不出来", ips: [] }; }
  if (!ips.length) return { problem: "upstream_address: 这个域名现在解析不出来", ips: [] };
  return { problem: ips.some(isPrivateAddress) ? "upstream_address: 这个域名指向内网地址，不能用" : "", ips };
}
