// The control plane names the contracting party, shop, exact products and permitted channels.
// No URL or permission comes from a shop form or a gateway response.
export const channels = ["alipay", "wxpay"] as const;
export type Channel = (typeof channels)[number];
export type Provider = {
  id: string;
  name: string;
  domain: string;
  base: string;
  apply: string;
  terms: string;
  conditions: string;
  channels: Channel[];
  specIds: number[];
};
export const BB_BASE = "https://bbpay.uk/epay/";
export const managed = (type: string) => type === "epay_wxpay" || type === "epay_alipay";
function safeUrl(value: unknown, base = false) {
  if (typeof value !== "string" || value.length > 500) return false;
  const u = new URL(value);
  const local = process.env.SA_UPSTREAM_ALLOW_LOCAL === "1" && u.hostname === "127.0.0.1" && u.protocol === "http:";
  return (
    (local || u.protocol === "https:") &&
    !u.username &&
    !u.password &&
    (!base || (!u.search && !u.hash && value.endsWith("/") && u.href === value))
  );
}
export function readDirectory(value: unknown): Provider[] {
  if (!Array.isArray(value) || value.length > 20) return [];
  const out: Provider[] = [];
  for (const item of value)
    try {
      const { id, name, domain, base, apply, terms, conditions, channels: allowed, specIds } = item;
      if (
        typeof id !== "string" ||
        !/^[a-z][a-z0-9_-]{1,30}$/.test(id) ||
        ![name, domain, conditions].every((s) => typeof s === "string" && s.trim() && s.length <= 500) ||
        !/^[a-z0-9][a-z0-9.-]+\.[a-z]{2,}$/.test(domain) ||
        !safeUrl(base, true) ||
        !safeUrl(apply) ||
        !safeUrl(terms) ||
        !Array.isArray(allowed) ||
        !allowed.length ||
        !allowed.every((c) => channels.includes(c)) ||
        !Array.isArray(specIds) ||
        specIds.length > 2000 ||
        !specIds.every((n) => Number.isSafeInteger(n) && n > 0)
      )
        continue;
      if (
        id === "bbpay" ? base !== BB_BASE || allowed.join() !== "alipay" : new URL(base).hostname.endsWith("bbpay.uk")
      )
        continue;
      if (out.some((p) => p.id === id)) return [];
      out.push({ id, name, domain, base, apply, terms, conditions, channels: allowed, specIds });
    } catch {
      /* malformed entry */
    }
  return out;
}
export function shopDirectory(shop: string, domain: string): Provider[] {
  try {
    const rows = JSON.parse(process.env.QZ_PAY_GATEWAYS ?? "{}")[shop];
    return readDirectory(rows?.map((p: Provider) => ({ ...p, domain })));
  } catch {
    return [];
  }
}
