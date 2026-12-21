// 伪装店主.
// A request from our server shows its address to whoever receives it, and our server can reach what the internet cannot (its own
// ports, the instance metadata). So a hosted shop's owner never gets it to call an address of their choosing: only the upstreams the
// platform supports. aiqq.io is ours and is not limited. 店主之间批发 (qzhan_shop) gets its address from the 总控台, not from the owner.
//
// 店主自己接的货源平台: an owner may name a supplier that speaks the
// Once passed the call still doesn't leave from here: it goes through the 货源中转 (relayFetch), so the supplier never sees this server.
// docs/refactor/pay-fee-supply-2026-11-07.md.
import type { Ctx } from "../space-sdk";
import { auditRow, sq } from "./db";
import { isHostedShop, isSelfHosted } from "./hosted";
import { currentPlan, onPlanApplied } from "./plan";
import { upstreamFormatProblem, upstreamHostOf } from "./upstream_format";

export const PLATFORM_UPSTREAM_HOSTS = ["orbitcard.cc", "zovocard.com", "bbpay.uk", "zpayz.cn", "xunhupay.com", "openapi.alipay.com", "alipaydev.com", "prodseller.com"];
export const UPSTREAM_REFUSED = "upstream_not_allowed: 托管店只能接平台支持的上游，这个地址不能用；要接新的上游请联系平台";
export const UPSTREAM_PENDING = "upstream_pending: 这个地址还在等平台审核，通过后会发邮件告诉你";
export const UPSTREAM_DENIED = "upstream_denied: 平台没有通过这个地址。如果是网址填错了，改成对方的接口地址再保存，会重新交给平台审核";
export const UPSTREAM_REVOKED = "upstream_denied: 平台没有通过这个网站（通过后又撤销了），换网址也不行；有疑问请联系平台（到项目主页提问）";
export const UPSTREAM_DENIED_FINAL = "upstream_denied: 这个网站已经重新提交过 3 次，不能再提交了，请联系平台（到项目主页提问）";
export const upstreamRefusal = (asked: "denied" | "revoked" | "denied_final") => (asked === "revoked" ? UPSTREAM_REVOKED : asked === "denied_final" ? UPSTREAM_DENIED_FINAL : UPSTREAM_DENIED);
const FROM_THE_CONTROL = new Set(["qzhan_shop"]);
/** the types an owner may bring their own address for */
export const OWNER_SUPPLY_TYPES = new Set(["prodseller"]);

/** Why a hosted shop's server may not call this address ("" = it may; an empty address means the adapter's own). */
export function upstreamProblem(url: string): string {
  const u = url.trim();
  if (!u || !isHostedShop()) return "";
  if (isSelfHosted()) return selfHostedUpstreamProblem(u);
  // tests run a fake upstream on this machine; never set on a server (an owner cannot set a process's environment)
  if (process.env.SA_UPSTREAM_ALLOW_LOCAL === "1" && /^http:\/\/127\.0\.0\.1:\d+(\/|$)/.test(u)) return "";
  let parsed: URL;
  try { parsed = new URL(u); } catch { return UPSTREAM_REFUSED; }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || (parsed.port && parsed.port !== "443")) return UPSTREAM_REFUSED;
  const host = parsed.hostname.toLowerCase();
  return PLATFORM_UPSTREAM_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)) ? "" : UPSTREAM_REFUSED;
}
export const SELF_UPSTREAM_REFUSED = "upstream_not_allowed: 这个地址不能用：要填对方网站的 http(s) 网址，不能是本机或内网地址";
/**
 * 单店版: the server is the owner's own, so any public http(s) address may be called, directly, with no review. What never is: the
 * server itself and its private network (a staff key, or a supplier's answer, must not reach the machine's own ports or a cloud's
 * metadata address).
 */
export function selfHostedUpstreamProblem(u: string): string {
  if (process.env.SA_UPSTREAM_ALLOW_LOCAL === "1" && /^http:\/\/127\.0\.0\.1:\d+(\/|$)/.test(u)) return "";
  let parsed: URL;
  try { parsed = new URL(u); } catch { return SELF_UPSTREAM_REFUSED; }
  if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) return SELF_UPSTREAM_REFUSED;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host.includes(".") && !host.includes(":")) return SELF_UPSTREAM_REFUSED; // localhost, a bare container name
  if (/(^|\.)(localhost|local|internal|home\.arpa)$/.test(host)) return SELF_UPSTREAM_REFUSED;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return SELF_UPSTREAM_REFUSED;
  }
  if (host.includes(":") && (host === "::1" || host === "::" || /^(fc|fd|fe8|fe9|fea|feb)/.test(host) || host.startsWith("::ffff:"))) return SELF_UPSTREAM_REFUSED;
  return "";
}

export type UpstreamReview = "" | "approved" | "pending" | "denied" | "bad";
/** Where an owner's supplier address stands: "" = no review needed (the adapter's own address, a platform upstream, aiqq.io). */
export function supplyUpstreamReview(ctx: Ctx, url: string): UpstreamReview {
  const u = url.trim();
  if (!u || !upstreamProblem(u)) return "";
  if (upstreamFormatProblem(u) || isSelfHosted()) return "bad";
  const host = upstreamHostOf(u);
  const s = currentPlan(ctx).state;
  if (s?.upstreamHosts?.includes(host)) return "approved";
  return s?.upstreamDenied?.includes(host) ? "denied" : "pending";
}
/** Without a ctx nothing an owner brought counts as passed: the safe answer for a caller that can't read the state. */
export function instanceUpstreamProblem(type: string, url: string, ctx?: Ctx): string {
  if (FROM_THE_CONTROL.has(type)) return "";
  if (isSelfHosted()) return url.trim() ? selfHostedUpstreamProblem(url.trim()) : "";
  if (ctx && OWNER_SUPPLY_TYPES.has(type)) {
    const r = supplyUpstreamReview(ctx, url);
    return r === "" || r === "approved" ? "" : r === "pending" ? UPSTREAM_PENDING : r === "denied" ? UPSTREAM_DENIED : UPSTREAM_REFUSED;
  }
  return upstreamProblem(url);
}
/**
 * 货源中转: a supplier an owner brought is never called from this server, or it would see the address. The call goes to the
 * 总控台, which checks the host is passed for this shop and hands it to a Cloudflare Worker. RELAY_NOT_SENT: nothing went out, so nothing was charged.
 */
export const relayFetch = async (url: string, init: RequestInit & { timeoutMs?: number }): Promise<Response> => {
  const notSent = (why: string) => Object.assign(new Error(why), { code: "RELAY_NOT_SENT" });
  const base = (process.env.SA_CONTROL_URL ?? "").trim().replace(/\/+$/, "");
  const shop = (process.env.SA_SHOP_ID ?? "").trim();
  const token = (process.env.SA_CONTROL_TOKEN ?? "").trim();
  if (!base || !shop || !token) throw notSent("中转没配好");
  const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
  let res: Response;
  try {
    res = await fetch(`${base}/upstream-relay/${encodeURIComponent(shop)}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ url, method: init.method ?? "GET", headers, body: init.body ?? undefined, ...(init.timeoutMs ? { timeoutMs: init.timeoutMs } : {}) }), signal: init.signal ?? AbortSignal.timeout(30_000) });
  } catch (e) {
    // gave up waiting: the 总控台 may already have passed it on. Couldn't connect at all: nothing went out.
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) throw e;
    throw notSent("连不上总控台");
  }
  if (!res.ok) throw notSent(`总控台答 HTTP ${res.status}`);
  const j = (await res.json()) as { ok?: boolean; sent?: boolean; reason?: string; status?: number; body?: string };
  if (!j.ok) throw j.sent ? new Error(`中转出错：${j.reason ?? ""}`) : notSent((j.reason ?? "中转没发出去").replace(/^[a-z_]+:\s*/, ""));
  return new Response(j.body ?? "", { status: j.status ?? 200 });
};
/**
 * GPT 代充平台 (core/gpt_platforms.ts, 2026-11-09): from a hosted shop every call leaves through the 中转, so the platform never sees the
 * server's address (and the owner never needs it for an IP 白名单). aiqq.io itself calls directly. undefined = directly.
 */
export function gptPlatformFetch(url: string): typeof relayFetch | undefined {
  if (!isHostedShop() || isSelfHosted()) return undefined;
  // tests run a fake platform on this machine; never set on a server
  if (process.env.SA_UPSTREAM_ALLOW_LOCAL === "1" && /^http:\/\/127\.0\.0\.1:\d+(\/|$)/.test(url.trim())) return undefined;
  return relayFetch;
}
/** How to reach this address: undefined = directly (the adapter's own, a platform upstream, aiqq.io). */
export function upstreamFetch(url: string): typeof relayFetch | undefined {
  if (isSelfHosted()) return undefined;
  return url.trim() && upstreamProblem(url) ? relayFetch : undefined;
}
/**
 * The 货源 form showed 「ProdSeller」 and saved "manual" until 2026-11-07, and the list hides that type: owners saved, saw nothing, and tried
 * again (Oyi 5 times, 耄耋 once). Those rows become what the owner chose, keys and all, and show up. The seed row and partners' own rows stay.
 * In a hosted shop, at start; once done there is nothing left for it to do, and new ones can't appear (adminUpsertInstance refuses them).
 */
export function repairSavedSupplyInstances(db: { query(sql: string): { run(): { changes: number } } }): number {
  if (!isHostedShop()) return 0;
  return db.query("UPDATE api_instances SET type = 'prodseller' WHERE type = 'manual' AND key <> 'manual-main' AND enabled = 0 AND COALESCE(owner_agent_id, 0) = 0").run().changes;
}
/**
 * refused (a corrected one on the same host is asked again, 2026-11-27); "revoked" / "denied_final": that host is never asked again
 *; "not_sent": it didn't get there (the owner saves again).
 */
export async function askPlatformForUpstream(name: string, baseUrl: string): Promise<"asked" | "denied" | "revoked" | "denied_final" | "not_sent"> {
  const base = (process.env.SA_CONTROL_URL ?? "").trim().replace(/\/+$/, "");
  const shop = (process.env.SA_SHOP_ID ?? "").trim();
  const token = (process.env.SA_CONTROL_TOKEN ?? "").trim();
  if (!base || !shop || !token) return "not_sent";
  try {
    const res = await fetch(`${base}/upstream-request/${encodeURIComponent(shop)}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ name, baseUrl }), signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return "not_sent";
    const j = (await res.json()) as { ok?: boolean; reason?: string };
    const why = String(j.reason ?? "").split(":")[0];
    return j.ok === true ? "asked" : why === "denied" || why === "revoked" || why === "denied_final" ? why : "not_sent";
  } catch { return "not_sent"; }
}

/**
 * signed state says which address became which. A platform here still on the old one takes the new one (same key, same products); whether
 * it may be called is still the review of the new host. Only an owner's own supplier platforms, and only a proper address.
 */
export function applyUpstreamMoves(ctx: Ctx): number {
  if (!isHostedShop()) return 0;
  const moves = currentPlan(ctx).state?.upstreamMoves ?? [];
  if (!moves.length) return 0;
  const db = sq(ctx);
  const norm = (u: string) => u.trim().replace(/\/+$/, "").toLowerCase();
  const rows = db.query(`SELECT id, key, base_url FROM api_instances WHERE type IN (${[...OWNER_SUPPLY_TYPES].map(() => "?").join(", ")}) AND COALESCE(base_url, '') <> ''`).all(...OWNER_SUPPLY_TYPES) as { id: number; key: string; base_url: string }[];
  let moved = 0;
  for (const r of rows) {
    const m = moves.find((x) => norm(x.from) === norm(r.base_url) && norm(x.to) !== norm(r.base_url));
    if (!m || upstreamFormatProblem(m.to.trim())) continue;
    if (db.query("UPDATE api_instances SET base_url = ? WHERE id = ? AND base_url = ?").run(m.to.trim(), r.id, r.base_url).changes) {
      moved++;
      auditRow(ctx, "system", "instance.upstream_moved", `instance:${r.key}`, { from: r.base_url, to: m.to.trim() }, { operatorType: "system" });
    }
  }
  if (moved) ctx.invalidateQueries();
  return moved;
}
onPlanApplied((ctx) => { applyUpstreamMoves(ctx); });
