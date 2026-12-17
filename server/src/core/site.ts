// 地基 A · 站点和归属 (统一规范 第 12 条).
//
// At the start of every /actions request the dispatcher works out which site
// the request came in on (from Host) and keeps it for the whole request
// (currentSite()). When a sub-order is created it gets, once and for good:
//   site_id    "main" or "agent:<id>" (the agent's domain, or the agent's
//              storefront link /r/<code> — the order is attributed to that agent)
//   collector  who receives the money: "platform" (today always), or
//              "agent:<id>" once agent self-collection (L5) is switched on
//   attribution  agent_id / agent_ref / attribution_source (existing columns)
//   payment_instance_key  (existing column; the payments table keeps the
//              instance per payment, see payments.ts)
// None of these change afterwards. Agent queries filter by agent_id in SQL.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Ctx } from "../space-sdk";
import { sq } from "./db";

/**
 * What the browser told us about where the customer came from, for attribution
 * that is not an agent's (推广员 L6: the click token of /r/<5 位编号>). server.ts
 * takes `promoterToken` out of the request args and keeps it here with the IP
 * and device code; the line that attributes reads it when a sub-order is created.
 */
export type SiteClue = { promoterToken: string; ip: string; device: string };
export type SiteInfo = { siteId: string; host: string; agentId: number | null; clue?: SiteClue };
const MAIN: SiteInfo = { siteId: "main", host: "", agentId: null };
const store = new AsyncLocalStorage<SiteInfo>();

export function normHost(raw: string): string {
  let d = (raw ?? "").trim().toLowerCase();
  d = d.replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0] ?? "";
  return d.replace(/:\d+$/, "").replace(/\.$/, "").replace(/^www\./, "");
}

/** The site a Host header belongs to: an agent's own domain, else the main site. */
export function siteFromHost(ctx: Ctx, host: string): SiteInfo {
  const h = normHost(host);
  if (!h) return MAIN;
  // 合作伙伴自有域名 (0207, modules/agent_domains.ts agentIdByHost): the agent_domains rows (not removed) for the host
  // or its www decide — an active row is that agent's shop, live rows but none active = the main site; only a
  // host with no row falls back to the old agents.custom_domain column
  try {
    const live = sq(ctx).query("SELECT agent_id, status FROM agent_domains WHERE hostname IN (?, ?) AND status != 'removed'").all(h, `www.${h}`) as { agent_id: number; status: string }[];
    if (live.length) {
      const active = live.find((r) => r.status === "active");
      return active ? { siteId: `agent:${active.agent_id}`, host: h, agentId: active.agent_id } : { ...MAIN, host: h };
    }
  } catch { /* agent_domains missing in a bare test DB */ }
  try {
    const rows = sq(ctx).query("SELECT id, custom_domain FROM agents WHERE custom_domain != ''").all() as { id: number; custom_domain: string }[];
    for (const r of rows) {
      if (r.custom_domain.split(",").map(normHost).filter(Boolean).includes(h)) return { siteId: `agent:${r.id}`, host: h, agentId: r.id };
    }
  } catch { /* agents table missing in a bare test DB */ }
  return { ...MAIN, host: h };
}

export function runWithSite<T>(site: SiteInfo, fn: () => T): T {
  return store.run(site, fn);
}
/** The current request's site (main outside a request: jobs, callbacks). */
export function currentSite(): SiteInfo {
  return store.getStore() ?? MAIN;
}

/**
 * The fields a new sub-order is stamped with. The site is the request's site;
 * on the main domain an order attributed to an agent (their /r/ link) belongs
 * to that agent's storefront.
 */
export function newSubOrderSite(attributedAgentId: number | null | undefined): { siteId: string; collector: string } {
  const s = currentSite();
  const siteId = s.agentId !== null ? s.siteId : attributedAgentId ? `agent:${attributedAgentId}` : "main";
  return { siteId, collector: "platform" };
}

/**
 * A sub-order row was just written (its site and agent are fixed). Lines that
 * attribute it to somebody else (推广员) register here instead of adding code to
 * every create action; actions.ts calls subOrderCreated() right after each insert.
 * A hook that throws is logged and never fails the order.
 */
type CreatedHook = (ctx: Ctx, ref: { kind: "order" | "card_application" | "card_recharge" | "gpt"; id: string }) => Promise<void> | void;
const createdHooks = new Map<string, CreatedHook>();
export function onSubOrderCreated(name: string, fn: CreatedHook): void {
  createdHooks.set(name, fn);
}
export async function subOrderCreated(ctx: Ctx, ref: { kind: "order" | "card_application" | "card_recharge" | "gpt"; id: string }): Promise<void> {
  for (const [name, fn] of createdHooks) {
    try { await fn(ctx, ref); } catch (e) { console.error(`[site] created hook ${name} failed:`, e); }
  }
}
