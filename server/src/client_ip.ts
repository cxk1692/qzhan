// The customer's real IP (2026-10-21, risk plan phase 1).
//
// nginx sets X-Real-IP to the address that connected to it. When that address
// is Cloudflare's, CF-Connecting-IP (set by Cloudflare) is the customer. When
// it is not — an agent's own domain pointing straight at the server — the
// connecting address IS the customer, and a CF-Connecting-IP they sent
// themselves is ignored (it used to be trusted first, so anyone reaching the
// server directly could pick any IP and slip the per-IP limits).
//
// Cloudflare's published ranges: https://www.cloudflare.com/ips/ (stable for years).
export const CF_V4 = ["173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22"];
export const CF_V6 = ["2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32"];

export function v4ToInt(ip: string): number | null {
  const p = ip.split(".");
  if (p.length !== 4) return null;
  let n = 0;
  for (const s of p) {
    if (!/^\d{1,3}$/.test(s)) return null;
    const v = Number(s);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}
export function v6ToBigInt(ip: string): bigint | null {
  const [head, tail] = ip.toLowerCase().split("::");
  if (ip.split("::").length > 2) return null;
  const h = head ? head.split(":") : [];
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
  const groups = tail !== undefined ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  if (groups.length !== 8) return null;
  let n = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    n = (n << 16n) + BigInt(parseInt(g, 16));
  }
  return n;
}
function inRanges(ip: string): boolean {
  const v4 = v4ToInt(ip.startsWith("::ffff:") ? ip.slice(7) : ip);
  if (v4 != null) {
    return CF_V4.some((r) => {
      const [base, bits] = r.split("/");
      const b = v4ToInt(base!)!;
      const mask = Number(bits) === 0 ? 0 : (0xffffffff << (32 - Number(bits))) >>> 0;
      return ((v4 & mask) >>> 0) === ((b & mask) >>> 0);
    });
  }
  const v6 = v6ToBigInt(ip);
  if (v6 == null) return false;
  return CF_V6.some((r) => {
    const [base, bits] = r.split("/");
    const shift = BigInt(128 - Number(bits));
    return (v6 >> shift) === (v6ToBigInt(base!)! >> shift);
  });
}
export const isCloudflareIp = (ip: string) => inRanges(ip.trim());

/** headers: the request's; socketIp: who connected to us (when nginx is not in front). */
export function realClientIp(headers: Headers, socketIp = ""): string {
  const cf = (headers.get("cf-connecting-ip") || "").trim();
  // X-Real-IP is set by nginx from the connection; behind nginx our own socket peer is 127.0.0.1
  const peer = (headers.get("x-real-ip") || "").trim() || socketIp.trim();
  if (peer && isCloudflareIp(peer)) return cf || peer;
  return peer;
}
