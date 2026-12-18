// recommended). Change log in plain Chinese: docs/refactor/phase5-share.md.
//
// Everything is behind `share_enabled` (default 0). While it is off the share button is not
// shown, shareLink answers not_enabled, and the server routes below send a person to the home
// page (those URLs never meant anything before) and give crawlers no card.
//
// Share links (the domain the sharer is on):
//   /p/<spec id>             the product, no attribution of its own (an agent's domain already
//                            belongs to that agent)
//   /r/<code>/p/<spec id>    the same product through a click-token link: <code> is an agent's
//                            3 digits (main site, or a second-level agent on its parent's domain)
//                            or a promoter's 5 characters (main site only)
// A crawler (Telegram, Discord, X, WhatsApp, Facebook, Slack, …) gets a small HTML page with
// og:/twitter: tags; anyone else is redirected to the app, which records the click exactly as a
// plain /r/<code> visit does (link_click / promoter click token, 30 days, last click wins) and
// opens the product (#/p/<id>). The server never records a click for a crawler.
//
// Who the link carries (统一规范 第 12 条): an agent's site → that agent, never a promoter; on the
// main site a storefront showing an agent (its /r/ link) → that agent; otherwise a logged-in,
// active promoter → their code; otherwise nothing. Cards and posters show public facts only:
// product image, name, the lowest price ("¥xx 起", the agent's price on an agent's site) and the
// site name. No stock, no order data.
import { Actions, checkScope, findAgentByHost } from "../actions";
import { sessionPromoterId } from "../auth";
import { isMainSite, siteHost, siteName as shopName } from "../core/brand";
import { settingRaw, sq } from "../core/db";
import { normHost, siteFromHost, currentSite } from "../core/site";
import { routeOpen } from "../core/site_gate";
import { settingValue } from "../core/settings_registry";
import * as schema from "../schema";
import { defineAction, z, type ActionDef, type Ctx } from "../space-sdk";
import { isAgentEmail, PROMOTER_CODE_RE, promoterById, referralEnabled } from "./referral";

type AgentRow = typeof schema.agents.$inferSelect;
export type ShareLang = "zh" | "en";

export function shareEnabled(ctx: Ctx): boolean {
  return settingRaw(ctx, "share_enabled", "0").trim() === "1";
}
const AGENT_CODE_RE = /^\d{3}$/;
const DEFAULT_LOGO = "/assets/logo.webp";

// ---------------------------------------------------------------------------
// Crawlers. Anything not recognised is treated as a person (the plan: 识别不了的一律当真人).
// In-app browsers (WeChat, LINE, Telegram's own browser, …) are people and are not listed.
// ---------------------------------------------------------------------------
const CRAWLER_RE = /TelegramBot|Discordbot|Twitterbot|facebookexternalhit|Facebot|meta-externalagent|WhatsApp\/|Slackbot|Slack-ImgProxy|LinkedInBot|Pinterestbot|redditbot|SkypeUriPreview|Applebot|Googlebot|bingbot|vkShare|Embedly|Iframely|Mastodon\/|Bluesky Cardyb|line-poker|KakaoTalk-scrap|Google-InspectionTool|DuckDuckBot|YandexBot|Baiduspider/i;
export function isCrawler(userAgent: string | null | undefined): boolean {
  return !!userAgent && CRAWLER_RE.test(userAgent);
}

// ---------------------------------------------------------------------------
// Escaping for the card page (every value that goes into HTML goes through these).
// ---------------------------------------------------------------------------
export function escHtml(v: string): string {
  return String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
/** The card page has one inline script (it sends a person on to the shop) and loads nothing: its own policy, not the app's */
const CARD_CSP = "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
/** A value inside an inline <script>: JSON, with < > & and the line separators escaped. */
function jsString(v: string): string {
  return JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
export type ShareRoute = { specId: number; code: string };
/** /p/<id> or /r/<code>/p/<id> (an optional trailing slash); null for any other path. */
export function matchShareRoute(pathname: string): ShareRoute | null {
  const m = /^(?:\/r\/([A-Za-z0-9]{3,5}))?\/p\/(\d{1,9})\/?$/.exec(pathname);
  if (!m) return null;
  return { code: (m[1] ?? "").toUpperCase(), specId: Number(m[2]) };
}

/** http for a local development host, https for everything else (the site sits behind Cloudflare). */
export function originOf(rawHost: string): string {
  const h = (rawHost || "").trim().toLowerCase();
  const name = normHost(h);
  const local = name === "localhost" || name === "127.0.0.1" || name === "[::1]" || name.endsWith(".localhost") || name.endsWith(".test");
  const hostPart = h.replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0] ?? "";
  return `${local ? "http" : "https"}://${hostPart || siteHost()}`;
}

/**
 * The agent a link on this host should carry, from a code the visitor / sharer gave
 * (an agent's 3 digits). Agent domain: the domain's own agent, or its second-level agent
 * named by the code; main site: the agent named by the code, if its link is live.
 */
export async function shareAgentFor(ctx: Ctx, rawHost: string, code: string): Promise<{ agent: AgentRow; viaDomain: boolean } | null> {
  const live = (a: AgentRow | null | undefined): a is AgentRow => !!a && a.status === "approved" && (a.linkEnabled ?? 1) === 1;
  const db = ctx.db<typeof schema>();
  const domainAgent = await findAgentByHost(ctx, rawHost);
  const byCode = AGENT_CODE_RE.test(code) ? ((await db.select().from(schema.agents)).find((a) => a.refCode === code) ?? null) : null;
  if (domainAgent) {
    if (!live(domainAgent)) return null;
    if (live(byCode) && byCode.id !== domainAgent.id) {
      const link = (await db.select().from(schema.agentChildren)).find((l) => l.childAgentId === byCode.id);
      if (link && link.parentAgentId === domainAgent.id) return { agent: byCode, viaDomain: false };
    }
    return { agent: domainAgent, viaDomain: true };
  }
  return live(byCode) ? { agent: byCode, viaDomain: false } : null;
}

/** The logged-in promoter's code when a main-site share may carry it ("" otherwise). */
async function promoterCodeFor(ctx: Ctx, promoterKey: string | undefined): Promise<string> {
  if (!promoterKey || !referralEnabled(ctx) || currentSite().agentId !== null) return "";
  const id = await sessionPromoterId(ctx.db(), promoterKey).catch(() => null);
  if (id === null) return "";
  const p = promoterById(ctx, id);
  if (!p || p.status !== "active" || isAgentEmail(ctx, p.email) || !PROMOTER_CODE_RE.test(p.code)) return "";
  return p.code;
}

// ---------------------------------------------------------------------------
// The card: public facts of one product as this site shows it
// ---------------------------------------------------------------------------
export type ShareCard = {
  specId: number;
  title: string;
  priceYuan: number;
  siteName: string;
  /** a same-origin path ("/…") or an absolute https URL; "" = none */
  image: string;
  /** the site's logo, a same-origin path */
  logo: string;
};
type StoreSpec = { id: number; name: string; priceYuan: number; logoUrl?: string; en?: Record<string, string> };
type StoreBrand = { name: string; logoUrl?: string | null; en?: Record<string, string>; specs: StoreSpec[] };

function cleanImage(u: string | null | undefined): string {
  const v = String(u ?? "").trim();
  if (/^\/(?!\/)[A-Za-z0-9._~\/-]{1,300}$/.test(v)) return v;
  if (/^\.\/[A-Za-z0-9._~\/-]{1,300}$/.test(v)) return v.slice(1);
  if (/^https:\/\/[^\s"'<>]{1,500}$/.test(v)) return v;
  return "";
}

/**
 * The card of one product on this host (the agent's prices and name on an agent's site).
 * Reads through getStorefront so the price and visibility are exactly what the shop shows;
 * null when the product is not on sale here.
 */
export async function shareCard(ctx: Ctx, rawHost: string, agent: AgentRow | null, specId: number, lang: ShareLang): Promise<ShareCard | null> {
  const sf = (await (Actions.getStorefront as unknown as ActionDef).handler(ctx, { agentRef: agent?.refCode || undefined, requestHost: rawHost })) as {
    brands: StoreBrand[]; sourcedSpecs: StoreSpec[]; branding: { storeName: string; logoUrl: string } | null;
  };
  const siteName = agent ? (sf.branding?.storeName || agent.name || shopName(ctx)) : shopName(ctx);
  const logo = (agent ? cleanImage(sf.branding?.logoUrl) : "") || DEFAULT_LOGO;
  const en = (o: { en?: Record<string, string> }, k: string, zh: string) => (lang === "en" && o.en?.[k]?.trim() ? o.en[k]!.trim() : zh);
  for (const b of sf.brands ?? []) {
    const s = b.specs.find((x) => x.id === specId);
    if (!s) continue;
    const brandName = en(b, "name", b.name), specName = en(s, "name", s.name);
    const title = specName.startsWith(brandName) ? specName : `${brandName} ${specName}`;
    return { specId, title: title.trim().slice(0, 120), priceYuan: s.priceYuan, siteName, image: cleanImage(s.logoUrl) || cleanImage(b.logoUrl), logo };
  }
  const sourced = (sf.sourcedSpecs ?? []).find((x) => x.id === specId);
  if (sourced) return { specId, title: en(sourced, "name", sourced.name).slice(0, 120), priceYuan: sourced.priceYuan, siteName, image: cleanImage(sourced.logoUrl), logo };
  return null;
}

export function footerLine(ctx: Ctx, lang: ShareLang): string {
  return settingValue(ctx, lang === "en" ? "share_poster_footer_en" : "share_poster_footer").slice(0, 60);
}
export function priceLabel(priceYuan: number, lang: ShareLang): string {
  const p = Number.isInteger(priceYuan) ? String(priceYuan) : priceYuan.toFixed(2);
  return lang === "en" ? `From ¥${p}` : `¥${p} 起`;
}

/** The link-preview page for crawlers. Every value is escaped; a person who lands here is sent on. */
export function renderCardHtml(o: { title: string; description: string; siteName: string; url: string; image: string; target: string; lang: ShareLang }): string {
  const e = escHtml;
  return `<!doctype html>
<html lang="${o.lang === "en" ? "en" : "zh-CN"}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(o.title)}</title>
<meta name="description" content="${e(o.description)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${e(o.siteName)}">
<meta property="og:title" content="${e(o.title)}">
<meta property="og:description" content="${e(o.description)}">
<meta property="og:url" content="${e(o.url)}">
<meta property="og:image" content="${e(o.image)}">
<meta property="og:locale" content="${o.lang === "en" ? "en_US" : "zh_CN"}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${e(o.title)}">
<meta name="twitter:description" content="${e(o.description)}">
<meta name="twitter:image" content="${e(o.image)}">
</head><body>
<p><a href="${e(o.target)}">${e(o.title)}</a></p>
<script>location.replace(${jsString(o.target)})</script>
</body></html>`;
}

/** Where a person goes: the app shell, which records the click (if any) and opens the product. */
function personTarget(route: ShareRoute, agent: { agent: AgentRow; viaDomain: boolean } | null, onAgentDomain: boolean, found: boolean): string {
  // a promoter's code never travels on an agent's domain; an agent code only when it is that agent's (or its child's) link
  const code = agent ? (agent.viaDomain ? "" : agent.agent.refCode) : !onAgentDomain && PROMOTER_CODE_RE.test(route.code) && /[A-Z]/.test(route.code) ? route.code : "";
  const base = code ? `/r/${code}` : "/";
  return found ? `${base}#/p/${route.specId}` : base;
}

const NO_STORE = { "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin" };

/**
 * GET /p/<id> or /r/<code>/p/<id>. Returns the response, or null when the caller should go on
 * as for any other page (maintenance / breaker level 3: a person gets the upgrade page then).
 */
export async function handleShareRoute(ctx: Ctx, req: Request, url: URL, route: ShareRoute): Promise<Response | null> {
  // AI基地 is closed (2026-11-08): aiqq.io's old product links lead to the Q站 官网, for people and link previews alike
  if (isMainSite() && settingRaw(ctx, "retail_closed", "0") === "1") return new Response(null, { status: 302, headers: { location: "/", ...NO_STORE } });
  const rawHost = (req.headers.get("host") || url.host || "").trim().toLowerCase();
  const enabled = shareEnabled(ctx);
  const crawler = isCrawler(req.headers.get("user-agent"));
  const onAgentDomain = siteFromHost(ctx, rawHost).agentId !== null;
  if (crawler && enabled && routeOpen("share_card")) {
    const lang: ShareLang = url.searchParams.get("l") === "en" ? "en" : "zh";
    const origin = originOf(rawHost);
    const agent = await shareAgentFor(ctx, rawHost, route.code);
    const card = await shareCard(ctx, rawHost, agent?.agent ?? null, route.specId, lang).catch((e) => { console.error("[share] card failed:", e); return null; });
    const abs = (p: string) => (p.startsWith("/") ? `${origin}${p}` : p);
    const siteName = card?.siteName ?? (agent ? agent.agent.name : shopName(ctx));
    const footer = footerLine(ctx, lang);
    const html = card
      ? renderCardHtml({ title: card.title, description: [priceLabel(card.priceYuan, lang), siteName, footer].filter(Boolean).join(" · "), siteName, url: `${origin}${url.pathname}${lang === "en" ? "?l=en" : ""}`, image: abs(card.image || card.logo), target: personTarget(route, agent, onAgentDomain, true), lang })
      : renderCardHtml({ title: siteName, description: footer || siteName, siteName, url: `${origin}/`, image: abs(DEFAULT_LOGO), target: "/", lang });
    return new Response(req.method === "HEAD" ? null : html, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": CARD_CSP, ...NO_STORE } });
  }
  if (!routeOpen("share_redirect")) return null;
  // a person (or a crawler while the switch is off): to the app; an unknown or unsold product → the home page
  const agent = await shareAgentFor(ctx, rawHost, route.code).catch(() => null);
  let found = false;
  if (enabled) {
    try { found = !!sq(ctx).query("SELECT 1 FROM specs WHERE id = ? AND is_sellable = 1").get(route.specId); } catch { found = false; }
  }
  return new Response(null, { status: 302, headers: { location: personTarget(route, agent, onAgentDomain, found), ...NO_STORE } });
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
const cardOut = z.object({ title: z.string(), priceYuan: z.number(), priceLabel: z.string(), siteName: z.string(), image: z.string(), logo: z.string() });
const EMPTY_CARD = { title: "", priceYuan: 0, priceLabel: "", siteName: "", image: "", logo: "" };

export const ShareActions = {
  /**
   * The share link of one product for whoever is looking at it, decided here (not in the
   * browser): agent site → that agent; main site showing an agent → that agent; else a
   * logged-in promoter → their click-token link; else the plain link. Plus the card / poster facts.
   */
  shareLink: defineAction({
    request: z.object({ specId: z.number().int().positive(), agentRef: z.string().max(20).optional(), lang: z.enum(["zh", "en"]).default("zh"), promoterKey: z.string().optional(), requestHost: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), path: z.string(), url: z.string(), text: z.string(), withPromoter: z.boolean(), footer: z.string(), card: cardOut }),
    async handler(ctx, args) {
      const fail = (reason: string) => ({ ok: false, reason, path: "", url: "", text: "", withPromoter: false, footer: "", card: EMPTY_CARD });
      if (!shareEnabled(ctx)) return fail("not_enabled: 分享功能还没打开");
      const rawHost = (args.requestHost ?? "").trim().toLowerCase();
      const agent = await shareAgentFor(ctx, rawHost, (args.agentRef ?? "").trim().toUpperCase());
      const card = await shareCard(ctx, rawHost, agent?.agent ?? null, args.specId, args.lang);
      if (!card) return fail("not_found: 这个商品现在不在售");
      const promoterCode = agent ? "" : await promoterCodeFor(ctx, args.promoterKey);
      const prefix = agent ? (agent.viaDomain ? "" : `/r/${agent.agent.refCode}`) : promoterCode ? `/r/${promoterCode}` : "";
      const path = `${prefix}/p/${card.specId}${args.lang === "en" ? "?l=en" : ""}`;
      const url = `${originOf(rawHost)}${path}`;
      const label = priceLabel(card.priceYuan, args.lang);
      return {
        ok: true, reason: "ok", path, url,
        text: `${card.title} ${label} ${url}`,
        withPromoter: !!promoterCode,
        footer: footerLine(ctx, args.lang),
        card: { ...card, priceLabel: label },
      };
    },
  }),

  /** The admin page: the switch and the poster line (changed through adminUpdateSetting). */
  adminShareSettings: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), enabled: z.boolean(), footer: z.string(), footerEn: z.string(), referralEnabled: z.boolean() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminShareSettings");
      if (!auth.ok) return { ok: false, reason: auth.reason, enabled: false, footer: "", footerEn: "", referralEnabled: false };
      return { ok: true, reason: "ok", enabled: shareEnabled(ctx), footer: settingValue(ctx, "share_poster_footer"), footerEn: settingValue(ctx, "share_poster_footer_en"), referralEnabled: referralEnabled(ctx) };
    },
  }),
};
