// 店铺网址：托管店的店主在「店铺资料 › 网址」看现在的网址、换一个前缀
// （例：maodie.qqai.app → cha.qqai.app）。店里只问总控台（SA_CONTROL_URL，带自己的令牌 SA_CONTROL_TOKEN）；新网址的记录、
// 证书、Cloudflare、nginx、店里的地址都由总控台和服务器上的 worker 做，一两分钟。30 天能换一次；旧网址还能打开，自动跳到新网址。
import { audit, checkScope } from "../actions";
import { isHostedShop } from "../core/hosted";
import { defineAction, z } from "../space-sdk";

const check = z.object({ ok: z.boolean(), reason: z.string(), domain: z.string() });
// 店主自己的域名 (和平台网址互斥): the hostname being set up, where it stands, what the owner's CNAME should point at
const own = z.object({ domain: z.string(), state: z.string(), note: z.string(), cname: z.string() });
const noOwn = { domain: "", state: "", note: "", cname: "" };
const empty = { domain: "", prefix: "", suffix: "", ours: false, legacy: false, pending: "", error: "", nextChangeAt: 0, min: 3, max: 12, check: null, own: noOwn };
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/** one call to the 总控台's /site-address/<shop> with this shop's token */
async function control(method: "GET" | "POST", query = "", body?: unknown): Promise<Record<string, unknown>> {
  const base = (process.env.SA_CONTROL_URL ?? "").trim().replace(/\/+$/, "");
  const shop = (process.env.SA_SHOP_ID ?? "").trim();
  const token = (process.env.SA_CONTROL_TOKEN ?? "").trim();
  if (!isHostedShop() || !base || !shop || !token) throw new Error("not_hosted: 这家店不是在 Q站 开的，没有这个功能");
  let res: Response;
  try {
    res = await fetch(`${base}/site-address/${encodeURIComponent(shop)}${query}`, {
      method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error("control_unreachable: 平台暂时连不上，稍后再试");
  }
  if (!res.ok) throw new Error(`control_http: 平台暂时连不上（HTTP ${res.status}），稍后再试`);
  return (await res.json()) as Record<string, unknown>;
}

export const SiteAddressActions = {
  /** where the shop's address stands (and, with a prefix, whether that one would do) */
  adminSiteAddress: defineAction({
    request: z.object({ apiKey: z.string().optional(), prefix: z.string().max(40).optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), domain: z.string(), prefix: z.string(), suffix: z.string(), ours: z.boolean(), legacy: z.boolean(), pending: z.string(), error: z.string(), nextChangeAt: z.number(), min: z.number(), max: z.number(), check: check.nullable(), own }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminSiteAddress");
      if (!auth.ok) return { ok: false, reason: auth.reason, ...empty };
      try {
        const want = (args.prefix ?? "").trim().toLowerCase();
        const r = await control("GET", want ? `?prefix=${encodeURIComponent(want)}` : "");
        const c = r.check as { ok?: unknown; reason?: unknown; domain?: unknown } | null | undefined;
        const o = (r.own ?? {}) as Record<string, unknown>;
        return {
          ok: true, reason: "ok", domain: String(r.domain ?? ""), prefix: String(r.prefix ?? ""), suffix: String(r.suffix ?? ""), ours: r.ours === true, legacy: r.legacy === true,
          pending: String(r.pending ?? ""), error: String(r.error ?? ""), nextChangeAt: Number(r.nextChangeAt ?? 0) || 0, min: Number(r.min ?? 3) || 3, max: Number(r.max ?? 12) || 12,
          check: c ? { ok: c.ok === true, reason: String(c.reason ?? ""), domain: String(c.domain ?? "") } : null,
          own: { domain: String(o.domain ?? ""), state: String(o.state ?? ""), note: String(o.note ?? ""), cname: String(o.cname ?? "") },
        };
      } catch (e) {
        return { ok: false, reason: msg(e), ...empty };
      }
    },
  }),

  /** ask the 总控台 to move the shop to <prefix>.<our domain>; it answers at once, the move takes a minute or two */
  adminSiteAddressChange: defineAction({
    request: z.object({ apiKey: z.string().optional(), prefix: z.string().min(1).max(40), secondConfirm: z.boolean() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), domain: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminSiteAddressChange");
      if (!auth.ok) return { ok: false, reason: auth.reason, domain: "" };
      if (!args.secondConfirm) return { ok: false, reason: "second_confirm_required: 换网址要再确认一次", domain: "" };
      const prefix = args.prefix.trim().toLowerCase();
      try {
        const r = await control("POST", "", { prefix });
        const out = { ok: r.ok === true, reason: String(r.reason ?? ""), domain: String(r.domain ?? "") };
        await audit(ctx, auth.caller.operatorType, "shop.site_address_requested", out.domain || prefix, { prefix, ok: out.ok, reason: out.reason }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
        return out;
      } catch (e) {
        return { ok: false, reason: msg(e), domain: "" };
      }
    },
  }),

  /** 用自己的域名: start (hostname), look again now (check), or give it up before it goes live (cancel) */
  adminSiteAddressOwn: defineAction({
    request: z.object({ apiKey: z.string().optional(), hostname: z.string().max(200).optional(), check: z.boolean().optional(), cancel: z.boolean().optional(), secondConfirm: z.boolean().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), domain: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminSiteAddressOwn");
      if (!auth.ok) return { ok: false, reason: auth.reason, domain: "" };
      const body = args.cancel ? { cancelOwn: true } : args.check ? { checkOwn: true } : { own: (args.hostname ?? "").trim().toLowerCase() };
      if ("own" in body && !args.secondConfirm) return { ok: false, reason: "second_confirm_required: 用自己的域名要再确认一次", domain: "" };
      try {
        const r = await control("POST", "", body);
        const out = { ok: r.ok === true, reason: String(r.reason ?? ""), domain: String(r.domain ?? "") };
        if (!args.check) await audit(ctx, auth.caller.operatorType, args.cancel ? "shop.own_domain_cancel_requested" : "shop.own_domain_requested", out.domain, { ok: out.ok, reason: out.reason }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
        return out;
      } catch (e) {
        return { ok: false, reason: msg(e), domain: "" };
      }
    },
  }),
};
