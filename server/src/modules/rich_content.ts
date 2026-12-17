// 商品富文本 + 图片上传 + 横幅和公告 (2026-10-25, L1 第二段).
// Plan: docs/plans/商品富文本和横幅-开发清单.md.
// Change log: docs/refactor/phase5-rich-content.md.
//
// Three switches, all off by default (migration 0100), each checked on the server:
//   rich_content_enabled  storefront gets the rich product description / 购买必读
//   banners_enabled       storefront gets banners and the announcement line
//   uploads_enabled       the admin may upload images (to <PUBLIC_DIR>/content-assets)
// banners per site (main site / all agent sites / one agent's site).
import { and, asc, desc, eq, inArray, like, sql } from "drizzle-orm";
import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { audit, checkScope, findAgentByHost, getSetting } from "../actions";
import { stripImageMetadata, sniffImage, type ImageKind } from "../image_clean";
import { openSecret } from "../plugins/secrets";
import { CONTENT_ASSET_RE, MAX_RICH_HTML, expandSnippets, htmlToPlainText, plainTextToHtml, safeLink, sanitizeRichHtml, snippetIdsOf } from "../rich_html";
import * as schema from "../schema";
import { defineAction, z, type Ctx } from "../space-sdk";
import { sourceHash, translateToEnglish } from "../translate";

// ---------------------------------------------------------------------------
// Tables (0195_rich_content.sql, was 0100 on its branch). Kept here so schema.ts stays untouched.
// ---------------------------------------------------------------------------
export const contentDocs = sqliteTable("content_docs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerType: text("owner_type").notNull(),
  ownerId: integer("owner_id").notNull().default(0),
  field: text("field").notNull(),
  title: text("title").notNull().default(""),
  htmlZh: text("html_zh").notNull().default(""),
  htmlEn: text("html_en").notNull().default(""),
  textZh: text("text_zh").notNull().default(""),
  textEn: text("text_en").notNull().default(""),
  enSource: text("en_source").notNull().default("auto"),
  enStale: integer("en_stale").notNull().default(0),
  zhHash: text("zh_hash").notNull().default(""),
  updatedAt: integer("updated_at").notNull().default(0),
  updatedBy: text("updated_by").notNull().default(""),
});
export const contentDocVersions = sqliteTable("content_doc_versions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  docId: integer("doc_id").notNull(),
  htmlZh: text("html_zh").notNull().default(""),
  htmlEn: text("html_en").notNull().default(""),
  enSource: text("en_source").notNull().default("auto"),
  savedAt: integer("saved_at").notNull(),
  savedBy: text("saved_by").notNull().default(""),
  note: text("note").notNull().default(""),
});
export const banners = sqliteTable("banners", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  slot: text("slot").notNull(),
  slotRef: integer("slot_ref").notNull().default(0),
  imageDesktop: text("image_desktop").notNull().default(""),
  imageMobile: text("image_mobile").notNull().default(""),
  imageEnDesktop: text("image_en_desktop").notNull().default(""),
  imageEnMobile: text("image_en_mobile").notNull().default(""),
  textZh: text("text_zh").notNull().default(""),
  textEn: text("text_en").notNull().default(""),
  subtextZh: text("subtext_zh").notNull().default(""),
  subtextEn: text("subtext_en").notNull().default(""),
  enSource: text("en_source").notNull().default("auto"),
  linkType: text("link_type").notNull().default("none"),
  linkValue: text("link_value").notNull().default(""),
  startsAt: integer("starts_at"),
  endsAt: integer("ends_at"),
  sites: text("sites").notNull().default('["main"]'),
  isActive: integer("is_active").notNull().default(1),
  sortOrder: integer("sort_order").notNull().default(0),
  impressions: integer("impressions").notNull().default(0),
  clicks: integer("clicks").notNull().default(0),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
export const bannerHits = sqliteTable("banner_hits", {
  day: text("day").notNull(),
  bannerId: integer("banner_id").notNull(),
  kind: text("kind").notNull(),
  who: text("who").notNull(),
}, (t) => [primaryKey({ columns: [t.day, t.bannerId, t.kind, t.who] })]);

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
const now = () => Date.now();
const MAX_VERSIONS = 30;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const BANNER_SLOTS = ["home_carousel", "home_notice", "category_top", "product_top"] as const;
export const BANNER_LINK_TYPES = ["none", "spec", "brand", "category", "search", "page", "external"] as const;
const CAROUSEL_MAX = 5;

async function switchOn(ctx: Ctx, key: "rich_content_enabled" | "banners_enabled" | "uploads_enabled"): Promise<boolean> {
  return (await getSetting(ctx, key, "0")).trim() === "1";
}
function publicDir(): string {
  return process.env.SA_PUBLIC_DIR ?? join(import.meta.dir, "..", "public");
}
type Site = { kind: "main" } | { kind: "agent"; agentId: number };

/** Which site a storefront request belongs to: an agent's own domain, an agent link (/r/<code>), or the main site. */
export async function resolveStoreSite(ctx: Ctx, requestHost: string | undefined, agentRef: string | undefined): Promise<Site> {
  const db = ctx.db<typeof schema>();
  const hostAgent = requestHost ? await findAgentByHost(ctx, requestHost) : null;
  const host = hostAgent && hostAgent.status === "approved" ? hostAgent : null;
  const ref = (agentRef ?? "").trim();
  const refAgent = /^\d{3,8}$/.test(ref) ? (await db.select().from(schema.agents).where(and(eq(schema.agents.refCode, ref), eq(schema.agents.status, "approved"))))[0] ?? null : null;
  const refOk = refAgent && (refAgent.linkEnabled ?? 1) === 1 ? refAgent : null;
  if (host) {
    if (refOk && refOk.id !== host.id) {
      // a second-level agent's page lives on its parent's domain (/r/<code>)
      const link = (await db.select().from(schema.agentChildren).where(eq(schema.agentChildren.childAgentId, refOk.id)))[0];
      if (link && link.parentAgentId === host.id) return { kind: "agent", agentId: refOk.id };
    }
    return { kind: "agent", agentId: host.id };
  }
  if (refOk) return { kind: "agent", agentId: refOk.id };
  return { kind: "main" };
}

export function parseSites(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
export function bannerShownOn(sites: string[], site: Site): boolean {
  if (site.kind === "main") return sites.includes("main");
  return sites.includes("all_agents") || sites.includes(`agent:${site.agentId}`);
}
export function bannerLive(b: { isActive: number; startsAt: number | null; endsAt: number | null }, at: number): boolean {
  if (b.isActive !== 1) return false;
  if (b.startsAt != null && b.startsAt > at) return false;
  if (b.endsAt != null && b.endsAt <= at) return false;
  return true;
}

type DocRow = typeof contentDocs.$inferSelect;

async function snippetBodies(ctx: Ctx, ids: number[]): Promise<Map<number, string>> {
  if (ids.length === 0) return new Map();
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(contentDocs).where(and(eq(contentDocs.ownerType, "snippet"), inArray(contentDocs.id, ids)));
  return new Map(rows.map((r) => [r.id, r.htmlZh] as const));
}
async function snippetBodiesEn(ctx: Ctx, ids: number[]): Promise<Map<number, string>> {
  if (ids.length === 0) return new Map();
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(contentDocs).where(and(eq(contentDocs.ownerType, "snippet"), inArray(contentDocs.id, ids)));
  return new Map(rows.map((r) => [r.id, r.htmlEn || r.htmlZh] as const));
}
/** Final HTML for the storefront: snippets expanded one level, then cleaned once more. */
async function renderDocHtml(ctx: Ctx, html: string, lang: "zh" | "en"): Promise<string> {
  if (!html) return "";
  const ids = snippetIdsOf(html);
  const bodies = lang === "en" ? await snippetBodiesEn(ctx, ids) : await snippetBodies(ctx, ids);
  return sanitizeRichHtml(expandSnippets(html, bodies), { allowSnippets: false });
}
async function plainOf(ctx: Ctx, html: string, lang: "zh" | "en"): Promise<string> {
  return htmlToPlainText(await renderDocHtml(ctx, html, lang));
}

const docOut = z.object({
  id: z.number(), ownerType: z.string(), ownerId: z.number(), field: z.string(), title: z.string(),
  htmlZh: z.string(), htmlEn: z.string(), enSource: z.string(), enStale: z.number(), updatedAt: z.number(), updatedBy: z.string(),
});
const toDocOut = (d: DocRow) => ({ id: d.id, ownerType: d.ownerType, ownerId: d.ownerId, field: d.field, title: d.title, htmlZh: d.htmlZh, htmlEn: d.htmlEn, enSource: d.enSource, enStale: d.enStale, updatedAt: d.updatedAt, updatedBy: d.updatedBy });

async function findDoc(ctx: Ctx, ownerType: string, ownerId: number, field: string): Promise<DocRow | undefined> {
  const db = ctx.db<typeof schema>();
  if (ownerType === "snippet") return (await db.select().from(contentDocs).where(and(eq(contentDocs.ownerType, "snippet"), eq(contentDocs.id, ownerId))))[0];
  return (await db.select().from(contentDocs).where(and(eq(contentDocs.ownerType, ownerType), eq(contentDocs.ownerId, ownerId), eq(contentDocs.field, field))))[0];
}
async function addVersion(ctx: Ctx, d: DocRow, savedBy: string, note: string): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db.insert(contentDocVersions).values({ docId: d.id, htmlZh: d.htmlZh, htmlEn: d.htmlEn, enSource: d.enSource, savedAt: now(), savedBy, note });
  const keep = await db.select({ id: contentDocVersions.id }).from(contentDocVersions).where(eq(contentDocVersions.docId, d.id)).orderBy(desc(contentDocVersions.id)).limit(MAX_VERSIONS);
  if (keep.length === MAX_VERSIONS) {
    const oldest = keep[keep.length - 1]!.id;
    await db.delete(contentDocVersions).where(and(eq(contentDocVersions.docId, d.id), sql`${contentDocVersions.id} < ${oldest}`));
  }
}
const summary = (d: { htmlZh: string; htmlEn: string; enSource: string } | undefined) =>
  d ? { zhChars: d.htmlZh.length, zhHash: d.htmlZh ? sourceHash(d.htmlZh) : "", enChars: d.htmlEn.length, enSource: d.enSource } : null;

// ---------------------------------------------------------------------------
// translation (same key, model setting and switch as the product-name translation)
// ---------------------------------------------------------------------------
async function translateKey(ctx: Ctx): Promise<string> {
  const sealed = await getSetting(ctx, "ai_anthropic_api_key", "");
  return sealed ? openSecret(sealed) : "";
}
function pendingDoc(d: DocRow): boolean {
  return d.enSource !== "manual" && !!d.htmlZh && d.zhHash !== sourceHash(d.htmlZh);
}
/** Translate pending documents (or the given ones) and banner texts; returns how many were done. */
export async function translateRichContent(ctx: Ctx, opts: { docIds?: number[]; limit?: number } = {}): Promise<{ ok: boolean; reason: string; translated: number; pending: number }> {
  const db = ctx.db<typeof schema>();
  if ((await getSetting(ctx, "translate_enabled", "1")).trim() !== "1") return { ok: true, reason: "disabled", translated: 0, pending: 0 };
  const docs = (opts.docIds ? await db.select().from(contentDocs).where(inArray(contentDocs.id, opts.docIds)) : await db.select().from(contentDocs)).filter(pendingDoc);
  const bans = opts.docIds ? [] : (await db.select().from(banners)).filter((b) => b.enSource !== "manual" && ((b.textZh && !b.textEn) || (b.subtextZh && !b.subtextEn)));
  const pending = docs.length + bans.length;
  if (pending === 0) return { ok: true, reason: "nothing_to_do", translated: 0, pending: 0 };
  const key = await translateKey(ctx);
  if (!key) return { ok: false, reason: "no_key: 还没填 Anthropic API key", translated: 0, pending };
  const model = (await getSetting(ctx, "translate_model", "")).trim() || undefined;
  let translated = 0;
  try {
    // HTML documents: a few per request (they are long)
    const limit = Math.min(opts.limit ?? 10, 20);
    const docBatch = docs.slice(0, limit);
    for (let i = 0; i < docBatch.length; i += 3) {
      const part = docBatch.slice(i, i + 3);
      const out = await translateToEnglish(key, part.map((d) => ({ id: `doc:${d.id}`, text: d.htmlZh })), { model, html: true });
      for (const d of part) {
        const en = out[`doc:${d.id}`];
        if (!en) continue;
        const clean = sanitizeRichHtml(en, { allowSnippets: d.ownerType !== "snippet" });
        if (clean.length > MAX_RICH_HTML) continue;
        // only if nobody changed the Chinese or took over the English meanwhile
        const r = await db.update(contentDocs).set({ htmlEn: clean, textEn: await plainOf(ctx, clean, "en"), enSource: "auto", enStale: 0, zhHash: sourceHash(d.htmlZh) })
          .where(and(eq(contentDocs.id, d.id), eq(contentDocs.htmlZh, d.htmlZh), eq(contentDocs.enSource, d.enSource))).returning({ id: contentDocs.id });
        if (r.length) translated++;
      }
    }
    const banBatch = bans.slice(0, 25);
    if (banBatch.length) {
      const items = banBatch.flatMap((b) => [
        ...(b.textZh && !b.textEn ? [{ id: `b:${b.id}:t`, text: b.textZh }] : []),
        ...(b.subtextZh && !b.subtextEn ? [{ id: `b:${b.id}:s`, text: b.subtextZh }] : []),
      ]);
      const out = await translateToEnglish(key, items, { model });
      for (const b of banBatch) {
        const t = out[`b:${b.id}:t`], s = out[`b:${b.id}:s`];
        if (!t && !s) continue;
        await db.update(banners).set({ ...(t ? { textEn: t.slice(0, 200) } : {}), ...(s ? { subtextEn: s.slice(0, 300) } : {}) })
          .where(and(eq(banners.id, b.id), eq(banners.textZh, b.textZh), eq(banners.subtextZh, b.subtextZh), eq(banners.enSource, "auto")));
        translated++;
      }
    }
  } catch (e) {
    await audit(ctx, "system", "translate.rich_failed", "content", { error: String(e).slice(0, 200) }, { operatorType: "system" });
    return { ok: false, reason: `translate_failed: ${String(e).slice(0, 160)}`, translated, pending: pending - translated };
  }
  if (translated > 0) ctx.invalidateQueries();
  return { ok: true, reason: "ok", translated, pending: pending - translated };
}
/** Fire-and-forget translation right after a save (the job picks up anything this misses). */
function translateSoon(ctx: Ctx, docId: number) {
  void translateRichContent(ctx, { docIds: [docId] }).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// banner validation
// ---------------------------------------------------------------------------
const bannerIn = z.object({
  id: z.number().int().positive().optional(),
  slot: z.enum(BANNER_SLOTS),
  slotRef: z.number().int().min(0).default(0),
  imageDesktop: z.string().max(200).default(""),
  imageMobile: z.string().max(200).default(""),
  imageEnDesktop: z.string().max(200).default(""),
  imageEnMobile: z.string().max(200).default(""),
  textZh: z.string().max(200).default(""),
  textEn: z.string().max(200).default(""),
  subtextZh: z.string().max(300).default(""),
  subtextEn: z.string().max(300).default(""),
  enMode: z.enum(["auto", "manual"]).default("auto"),
  linkType: z.enum(BANNER_LINK_TYPES).default("none"),
  linkValue: z.string().max(500).default(""),
  startsAt: z.number().int().nullable().default(null),
  endsAt: z.number().int().nullable().default(null),
  sites: z.array(z.string().max(40)).min(1).max(500),
  isActive: z.number().int().min(0).max(1).default(1),
  sortOrder: z.number().int().min(-100000).max(100000).default(0),
});
type BannerIn = z.output<typeof bannerIn>;

async function checkBanner(ctx: Ctx, b: BannerIn): Promise<{ ok: true; linkValue: string; sites: string[] } | { ok: false; reason: string }> {
  const db = ctx.db<typeof schema>();
  for (const img of [b.imageDesktop, b.imageMobile, b.imageEnDesktop, b.imageEnMobile]) {
    if (img && !CONTENT_ASSET_RE.test(img.trim())) return { ok: false, reason: "bad_image: 图片只能用本站上传的（先上传再选）" };
  }
  const textZh = b.textZh.trim();
  if (b.slot === "home_notice" && !textZh) return { ok: false, reason: "need_text: 公告条要写一句中文" };
  if ((b.slot === "category_top" || b.slot === "product_top") && !b.imageDesktop.trim()) return { ok: false, reason: "need_image: 这个位置要上传一张电脑版图片" };
  if (b.slot === "home_carousel" && !b.imageDesktop.trim() && !textZh) return { ok: false, reason: "need_image_or_text: 首页轮播要一张图，或者至少写一句标题" };
  if (b.startsAt != null && b.endsAt != null && b.endsAt <= b.startsAt) return { ok: false, reason: "bad_time: 结束时间要晚于开始时间" };
  // where it goes
  const v = b.linkValue.trim();
  let linkValue = "";
  if (b.linkType === "spec" || b.linkType === "brand" || b.linkType === "category") {
    if (!/^\d{1,9}$/.test(v)) return { ok: false, reason: "bad_link: 请选择要跳转的商品 / 品牌 / 分类" };
    const id = Number(v);
    const table = b.linkType === "spec" ? schema.specs : b.linkType === "brand" ? schema.brands : schema.categories;
    const found = (await db.select({ id: table.id }).from(table).where(eq(table.id, id)))[0];
    if (!found) return { ok: false, reason: "bad_link: 要跳转的商品 / 品牌 / 分类不存在" };
    linkValue = String(id);
  } else if (b.linkType === "search") {
    if (!v || v.length > 60) return { ok: false, reason: "bad_link: 搜索词要 1-60 个字" };
    linkValue = v;
  } else if (b.linkType === "page") {
    if (!(/^#\/[A-Za-z0-9/_-]*$/.test(v) || (/^\/[A-Za-z0-9/_#-]*$/.test(v) && !v.startsWith("//")))) return { ok: false, reason: "bad_link: 站内页面要以 / 或 #/ 开头" };
    linkValue = v;
  } else if (b.linkType === "external") {
    const l = safeLink(v);
    if (!l || !l.external || !/^https:\/\//i.test(l.href)) return { ok: false, reason: "bad_link: 外部链接只能是 https:// 开头" };
    linkValue = l.href;
  }
  // which sites
  const sites = [...new Set(b.sites.map((s) => s.trim()).filter(Boolean))];
  if (sites.length === 0) return { ok: false, reason: "bad_sites: 至少选一个站点" };
  const agentIds: number[] = [];
  for (const s of sites) {
    if (s === "main" || s === "all_agents") continue;
    const m = /^agent:(\d{1,9})$/.exec(s);
    if (!m) return { ok: false, reason: `bad_sites: 不认识的站点 ${s}` };
    agentIds.push(Number(m[1]));
  }
  if (agentIds.length) {
    const found = await db.select({ id: schema.agents.id }).from(schema.agents).where(inArray(schema.agents.id, agentIds));
    if (found.length !== new Set(agentIds).size) return { ok: false, reason: "bad_sites: 有合作伙伴不存在" };
  }
  return { ok: true, linkValue, sites };
}

const bannerOut = z.object({
  id: z.number(), slot: z.string(), slotRef: z.number(),
  imageDesktop: z.string(), imageMobile: z.string(), imageEnDesktop: z.string(), imageEnMobile: z.string(),
  textZh: z.string(), textEn: z.string(), subtextZh: z.string(), subtextEn: z.string(),
  linkType: z.string(), linkValue: z.string(),
});
const adminBannerOut = bannerOut.extend({
  enSource: z.string(), startsAt: z.number().nullable(), endsAt: z.number().nullable(), sites: z.array(z.string()),
  isActive: z.number(), sortOrder: z.number(), impressions: z.number(), clicks: z.number(), live: z.boolean(), expired: z.boolean(), updatedAt: z.number(),
});
type BannerRow = typeof banners.$inferSelect;
const toBannerOut = (b: BannerRow) => ({ id: b.id, slot: b.slot, slotRef: b.slotRef, imageDesktop: b.imageDesktop, imageMobile: b.imageMobile, imageEnDesktop: b.imageEnDesktop, imageEnMobile: b.imageEnMobile, textZh: b.textZh, textEn: b.textEn, subtextZh: b.subtextZh, subtextEn: b.subtextEn, linkType: b.linkType, linkValue: b.linkValue });

const ok = z.object({ ok: z.boolean(), reason: z.string() });

// ---------------------------------------------------------------------------
// actions
// ---------------------------------------------------------------------------
export const RichContentActions = {
  // ======================= storefront (public) =======================

  /** Rich 商品介绍 and 购买必读 of one spec: the brand's text, then the spec's own note. */
  getProductRichContent: defineAction({
    request: z.object({ specId: z.number().int() }),
    response: z.object({ enabled: z.boolean(), introZh: z.string(), introEn: z.string(), mustReadZh: z.string(), mustReadEn: z.string(), mustReadTextZh: z.string(), mustReadTextEn: z.string() }),
    async handler(ctx, args) {
      const empty = { enabled: false, introZh: "", introEn: "", mustReadZh: "", mustReadEn: "", mustReadTextZh: "", mustReadTextEn: "" };
      if (!(await switchOn(ctx, "rich_content_enabled"))) return empty;
      const db = ctx.db<typeof schema>();
      const spec = (await db.select({ id: schema.specs.id, brandId: schema.specs.brandId }).from(schema.specs).where(eq(schema.specs.id, args.specId)))[0];
      if (!spec) return { ...empty, enabled: true };
      const docs = await db.select().from(contentDocs).where(sql`(${contentDocs.ownerType} = 'brand' AND ${contentDocs.ownerId} = ${spec.brandId}) OR (${contentDocs.ownerType} = 'spec' AND ${contentDocs.ownerId} = ${spec.id})`);
      const pick = (owner: string, field: string) => docs.find((d) => d.ownerType === owner && d.field === field);
      const join2 = async (field: string, lang: "zh" | "en") => {
        const parts: string[] = [];
        for (const owner of ["brand", "spec"]) {
          const d = pick(owner, field);
          if (!d || !d.htmlZh) continue;
          // English missing → that part in Chinese
          parts.push(await renderDocHtml(ctx, lang === "en" && d.htmlEn ? d.htmlEn : d.htmlZh, lang === "en" && d.htmlEn ? "en" : "zh"));
        }
        return parts.filter(Boolean).join("");
      };
      const mustReadZh = await join2("must_read", "zh"), mustReadEn = await join2("must_read", "en");
      return {
        enabled: true,
        introZh: await join2("intro", "zh"), introEn: await join2("intro", "en"),
        mustReadZh, mustReadEn, mustReadTextZh: htmlToPlainText(mustReadZh), mustReadTextEn: htmlToPlainText(mustReadEn),
      };
    },
  }),

  /** Banners and the announcement line for the site this request is on, inside their time windows. */
  getStoreBanners: defineAction({
    request: z.object({ agentRef: z.string().optional(), requestHost: z.string().optional() }),
    response: z.object({ enabled: z.boolean(), banners: z.array(bannerOut) }),
    async handler(ctx, args) {
      if (!(await switchOn(ctx, "banners_enabled"))) return { enabled: false, banners: [] };
      const db = ctx.db<typeof schema>();
      const site = await resolveStoreSite(ctx, args.requestHost, args.agentRef);
      const at = now();
      const rows = (await db.select().from(banners).where(eq(banners.isActive, 1)).orderBy(asc(banners.sortOrder), asc(banners.id)))
        .filter((b) => bannerLive(b, at) && bannerShownOn(parseSites(b.sites), site));
      let carousel = 0;
      const out = rows.filter((b) => b.slot !== "home_carousel" || ++carousel <= CAROUSEL_MAX).map(toBannerOut);
      return { enabled: true, banners: out };
    },
  }),

  /** One view / click per device per banner per day. */
  trackBanner: defineAction({
    request: z.object({ id: z.number().int().positive(), kind: z.enum(["view", "click"]), device: z.string().regex(/^[A-Za-z0-9-]{8,64}$/), clientIp: z.string().optional() }),
    response: ok,
    async handler(ctx, args) {
      if (!(await switchOn(ctx, "banners_enabled"))) return { ok: false, reason: "disabled" };
      const db = ctx.db<typeof schema>();
      const b = (await db.select({ id: banners.id }).from(banners).where(eq(banners.id, args.id)))[0];
      if (!b) return { ok: false, reason: "not_found" };
      const day = new Date().toISOString().slice(0, 10);
      const who = createHash("sha256").update(`banner|${args.device}|${args.clientIp ?? ""}`).digest("hex").slice(0, 32);
      const ins = await db.insert(bannerHits).values({ day, bannerId: b.id, kind: args.kind, who }).onConflictDoNothing().returning({ day: bannerHits.day });
      if (ins.length === 0) return { ok: true, reason: "counted_today" };
      if (args.kind === "view") await db.update(banners).set({ impressions: sql`${banners.impressions} + 1` }).where(eq(banners.id, b.id));
      else await db.update(banners).set({ clicks: sql`${banners.clicks} + 1` }).where(eq(banners.id, b.id));
      return { ok: true, reason: "counted" };
    },
  }),

  // ======================= admin: product descriptions =======================

  adminRichContentOverview: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(),
      switches: z.object({ richContent: z.boolean(), banners: z.boolean(), uploads: z.boolean() }),
      brands: z.array(z.object({ id: z.number(), name: z.string(), specs: z.array(z.object({ id: z.number(), name: z.string() })) })),
      docs: z.array(z.object({ id: z.number(), ownerType: z.string(), ownerId: z.number(), field: z.string(), title: z.string(), updatedAt: z.number(), enSource: z.string(), enStale: z.number(), hasEn: z.boolean() })),
      snippets: z.array(z.object({ id: z.number(), title: z.string(), updatedAt: z.number(), usedBy: z.number() })),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:read", "adminRichContentOverview");
      const switches = { richContent: await switchOn(ctx, "rich_content_enabled"), banners: await switchOn(ctx, "banners_enabled"), uploads: await switchOn(ctx, "uploads_enabled") };
      if (!auth.ok) return { ok: false, reason: auth.reason, switches, brands: [], docs: [], snippets: [] };
      const db = ctx.db<typeof schema>();
      const brandRows = (await db.select().from(schema.brands).orderBy(asc(schema.brands.sortOrder), asc(schema.brands.id))).filter((b) => b.name !== "合作选品池");
      const specRows = await db.select({ id: schema.specs.id, brandId: schema.specs.brandId, name: schema.specs.name, sortOrder: schema.specs.sortOrder }).from(schema.specs).orderBy(asc(schema.specs.sortOrder), asc(schema.specs.id));
      const docs = await db.select().from(contentDocs);
      const nonSnippets = docs.filter((d) => d.ownerType !== "snippet");
      return {
        ok: true, reason: "ok", switches,
        brands: brandRows.map((b) => ({ id: b.id, name: b.name, specs: specRows.filter((s) => s.brandId === b.id).map((s) => ({ id: s.id, name: s.name })) })),
        docs: nonSnippets.map((d) => ({ id: d.id, ownerType: d.ownerType, ownerId: d.ownerId, field: d.field, title: d.title, updatedAt: d.updatedAt, enSource: d.enSource, enStale: d.enStale, hasEn: !!d.htmlEn })),
        snippets: docs.filter((d) => d.ownerType === "snippet").map((s) => ({ id: s.id, title: s.title, updatedAt: s.updatedAt, usedBy: nonSnippets.filter((d) => snippetIdsOf(d.htmlZh).includes(s.id)).length })),
      };
    },
  }),

  /** One document for the editor, with its versions. No document yet: the old plain text, turned into paragraphs. */
  adminGetRichDoc: defineAction({
    request: z.object({ apiKey: z.string().optional(), ownerType: z.enum(["brand", "spec", "snippet"]), ownerId: z.number().int().min(0), field: z.enum(["intro", "must_read", "body"]) }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), doc: docOut.nullable(), prefillZh: z.string(), translationPending: z.boolean(),
      versions: z.array(z.object({ id: z.number(), savedAt: z.number(), savedBy: z.string(), note: z.string(), zhChars: z.number() })),
      usedBy: z.array(z.object({ ownerType: z.string(), ownerId: z.number(), field: z.string() })),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:read", "adminGetRichDoc");
      const none = { doc: null, prefillZh: "", translationPending: false, versions: [], usedBy: [] };
      if (!auth.ok) return { ok: false, reason: auth.reason, ...none };
      const db = ctx.db<typeof schema>();
      const d = await findDoc(ctx, args.ownerType, args.ownerId, args.field);
      let prefillZh = "";
      if (!d && args.ownerType === "spec") {
        const s = (await db.select().from(schema.specs).where(eq(schema.specs.id, args.ownerId)))[0];
        if (s) prefillZh = plainTextToHtml(args.field === "intro" ? s.intro : args.field === "must_read" ? s.mustRead : "");
      } else if (!d && args.ownerType === "brand" && args.field === "intro") {
        const b = (await db.select().from(schema.brands).where(eq(schema.brands.id, args.ownerId)))[0];
        if (b) prefillZh = plainTextToHtml(b.description);
      }
      const versions = d ? await db.select().from(contentDocVersions).where(eq(contentDocVersions.docId, d.id)).orderBy(desc(contentDocVersions.id)) : [];
      const usedBy = d && d.ownerType === "snippet"
        ? (await db.select().from(contentDocs).where(like(contentDocs.htmlZh, `%data-snippet="${d.id}"%`))).filter((x) => x.ownerType !== "snippet").map((x) => ({ ownerType: x.ownerType, ownerId: x.ownerId, field: x.field }))
        : [];
      return { ok: true, reason: "ok", doc: d ? toDocOut(d) : null, prefillZh, translationPending: d ? pendingDoc(d) : false, versions: versions.map((v) => ({ id: v.id, savedAt: v.savedAt, savedBy: v.savedBy, note: v.note, zhChars: v.htmlZh.length })), usedBy };
    },
  }),

  adminGetRichDocVersion: defineAction({
    request: z.object({ apiKey: z.string().optional(), versionId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), htmlZh: z.string(), htmlEn: z.string(), savedAt: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:read", "adminGetRichDocVersion");
      if (!auth.ok) return { ok: false, reason: auth.reason, htmlZh: "", htmlEn: "", savedAt: 0 };
      const db = ctx.db<typeof schema>();
      const v = (await db.select().from(contentDocVersions).where(eq(contentDocVersions.id, args.versionId)))[0];
      if (!v) return { ok: false, reason: "not_found", htmlZh: "", htmlEn: "", savedAt: 0 };
      return { ok: true, reason: "ok", htmlZh: v.htmlZh, htmlEn: v.htmlEn, savedAt: v.savedAt };
    },
  }),

  /**
 * Save a description / 购买必读 / snippet. The HTML is cleaned here; the English is either
 * when the Chinese changes later it is only marked 「可能过时」).
 */
  adminSaveRichDoc: defineAction({
    request: z.object({
      apiKey: z.string().optional(),
      ownerType: z.enum(["brand", "spec", "snippet"]), ownerId: z.number().int().min(0), field: z.enum(["intro", "must_read", "body"]),
      title: z.string().max(80).default(""),
      htmlZh: z.string().max(MAX_RICH_HTML * 2), htmlEn: z.string().max(MAX_RICH_HTML * 2).default(""),
      enMode: z.enum(["auto", "manual"]).default("auto"),
      note: z.string().max(100).default(""),
    }),
    response: z.object({ ok: z.boolean(), reason: z.string(), doc: docOut.nullable() }),
    async handler(ctx, args) {
      const target = `${args.ownerType}:${args.ownerId}:${args.field}`;
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminSaveRichDoc", target);
      if (!auth.ok) return { ok: false, reason: auth.reason, doc: null };
      const db = ctx.db<typeof schema>();
      const isSnippet = args.ownerType === "snippet";
      if (isSnippet !== (args.field === "body")) return { ok: false, reason: "bad_field: 公共片段用 body，商品用 intro / must_read", doc: null };
      if (args.ownerType === "brand" && !(await db.select({ id: schema.brands.id }).from(schema.brands).where(eq(schema.brands.id, args.ownerId)))[0]) return { ok: false, reason: "not_found: 品牌不存在", doc: null };
      if (args.ownerType === "spec" && !(await db.select({ id: schema.specs.id }).from(schema.specs).where(eq(schema.specs.id, args.ownerId)))[0]) return { ok: false, reason: "not_found: 面额不存在", doc: null };
      if (isSnippet && !args.title.trim()) return { ok: false, reason: "need_title: 公共片段要起个名字", doc: null };
      const zh = sanitizeRichHtml(args.htmlZh, { allowSnippets: !isSnippet });
      const enIn = sanitizeRichHtml(args.htmlEn, { allowSnippets: !isSnippet });
      if (zh.length > MAX_RICH_HTML || enIn.length > MAX_RICH_HTML) return { ok: false, reason: "too_long: 内容太长了（最多约 20 万字符）", doc: null };
      // snippets referenced must exist
      const missing = snippetIdsOf(zh + enIn).filter((id) => id > 0);
      if (missing.length) {
        const found = await db.select({ id: contentDocs.id }).from(contentDocs).where(and(eq(contentDocs.ownerType, "snippet"), inArray(contentDocs.id, missing)));
        if (found.length !== missing.length) return { ok: false, reason: "bad_snippet: 引用的公共片段不存在", doc: null };
      }
      const before = isSnippet && args.ownerId === 0 ? undefined : await findDoc(ctx, args.ownerType, args.ownerId, args.field);
      if (isSnippet && args.ownerId !== 0 && !before) return { ok: false, reason: "not_found: 公共片段不存在", doc: null };
      const zhHashNow = zh ? sourceHash(zh) : "";
      let htmlEn: string, enSource: string, zhHash: string, enStale: number;
      if (args.enMode === "manual") {
        const editedEn = !before || before.enSource !== "manual" || enIn !== before.htmlEn;
        htmlEn = enIn;
        enSource = "manual";
        // English kept by hand: the Chinese changing alone only marks it as possibly out of date
        zhHash = editedEn ? zhHashNow : before!.zhHash;
        enStale = editedEn ? 0 : (zhHash !== zhHashNow ? 1 : 0);
      } else {
        enSource = "auto";
        htmlEn = before && before.enSource === "auto" ? before.htmlEn : "";
        zhHash = before && before.enSource === "auto" ? before.zhHash : "";
        enStale = zh && zhHash !== zhHashNow ? 1 : 0;
      }
      const values = {
        title: args.title.trim(), htmlZh: zh, htmlEn, enSource, enStale, zhHash,
        textZh: await plainOf(ctx, zh, "zh"), textEn: htmlEn ? await plainOf(ctx, htmlEn, "en") : "",
        updatedAt: now(), updatedBy: `${auth.caller.operatorType}:${auth.caller.operatorId}`,
      };
      let saved: DocRow | undefined;
      if (before) {
        saved = (await db.update(contentDocs).set(values).where(eq(contentDocs.id, before.id)).returning())[0];
      } else {
        saved = (await db.insert(contentDocs).values({ ownerType: args.ownerType, ownerId: args.ownerId, field: args.field, ...values }).returning())[0];
      }
      if (!saved) return { ok: false, reason: "save_failed", doc: null };
      await addVersion(ctx, saved, values.updatedBy, args.note.trim());
      await audit(ctx, auth.caller.operatorType, "content.doc_saved", isSnippet ? `snippet:${saved.id}` : target, { enMode: args.enMode },
        { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before: summary(before), after: summary(saved) });
      if (pendingDoc(saved)) translateSoon(ctx, saved.id);
      ctx.invalidateQueries();
      return { ok: true, reason: "saved", doc: toDocOut(saved) };
    },
  }),

  /** Put an earlier version back (it becomes a new version itself). */
  adminRestoreRichDocVersion: defineAction({
    request: z.object({ apiKey: z.string().optional(), versionId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), doc: docOut.nullable() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminRestoreRichDocVersion", `content_version:${args.versionId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, doc: null };
      const db = ctx.db<typeof schema>();
      const v = (await db.select().from(contentDocVersions).where(eq(contentDocVersions.id, args.versionId)))[0];
      const before = v ? (await db.select().from(contentDocs).where(eq(contentDocs.id, v.docId)))[0] : undefined;
      if (!v || !before) return { ok: false, reason: "not_found", doc: null };
      const allow = { allowSnippets: before.ownerType !== "snippet" };
      const zh = sanitizeRichHtml(v.htmlZh, allow), en = sanitizeRichHtml(v.htmlEn, allow);
      const zhHashNow = zh ? sourceHash(zh) : "";
      const by = `${auth.caller.operatorType}:${auth.caller.operatorId}`;
      // the version's English comes back with it; automatic English counts as made from that Chinese
      const saved = (await db.update(contentDocs).set({
        htmlZh: zh, htmlEn: en, enSource: v.enSource === "manual" ? "manual" : "auto", zhHash: en ? zhHashNow : "", enStale: 0,
        textZh: await plainOf(ctx, zh, "zh"), textEn: en ? await plainOf(ctx, en, "en") : "", updatedAt: now(), updatedBy: by,
      }).where(eq(contentDocs.id, before.id)).returning())[0]!;
      await addVersion(ctx, saved, by, `恢复到 #${v.id}`);
      await audit(ctx, auth.caller.operatorType, "content.doc_restored", `content_doc:${before.id}`, { versionId: v.id }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before: summary(before), after: summary(saved) });
      if (pendingDoc(saved)) translateSoon(ctx, saved.id);
      ctx.invalidateQueries();
      return { ok: true, reason: "restored", doc: toDocOut(saved) };
    },
  }),

  /** 「重新翻译」: back to automatic English and translate now. */
  adminRetranslateRichDoc: defineAction({
    request: z.object({ apiKey: z.string().optional(), docId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), translated: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminRetranslateRichDoc", `content_doc:${args.docId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, translated: 0 };
      const db = ctx.db<typeof schema>();
      const d = (await db.select().from(contentDocs).where(eq(contentDocs.id, args.docId)))[0];
      if (!d) return { ok: false, reason: "not_found", translated: 0 };
      await db.update(contentDocs).set({ enSource: "auto", zhHash: "", enStale: d.htmlZh ? 1 : 0 }).where(eq(contentDocs.id, d.id));
      await audit(ctx, auth.caller.operatorType, "content.doc_retranslate", `content_doc:${d.id}`, { wasManual: d.enSource === "manual" }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      const r = await translateRichContent(ctx, { docIds: [d.id] });
      ctx.invalidateQueries();
      return { ok: r.ok, reason: r.reason, translated: r.translated };
    },
  }),

  adminDeleteSnippet: defineAction({
    request: z.object({ apiKey: z.string().optional(), id: z.number().int().positive() }),
    response: ok,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminDeleteSnippet", `snippet:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = ctx.db<typeof schema>();
      const s = await findDoc(ctx, "snippet", args.id, "body");
      if (!s) return { ok: false, reason: "not_found" };
      const users = (await db.select().from(contentDocs).where(like(contentDocs.htmlZh, `%data-snippet="${s.id}"%`))).filter((x) => x.ownerType !== "snippet");
      if (users.length) return { ok: false, reason: `in_use: 还有 ${users.length} 处在用这个片段，先从那里删掉` };
      await db.delete(contentDocVersions).where(eq(contentDocVersions.docId, s.id));
      await db.delete(contentDocs).where(eq(contentDocs.id, s.id));
      await audit(ctx, auth.caller.operatorType, "content.snippet_deleted", `snippet:${s.id}`, { title: s.title }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before: summary(s) });
      ctx.invalidateQueries();
      return { ok: true, reason: "deleted" };
    },
  }),

  /** For the jobs process (every 10 minutes with the product translation) and the admin button. */
  adminTranslateRichContent: defineAction({
    request: z.object({ apiKey: z.string().optional(), limit: z.number().int().min(1).max(20).optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), translated: z.number(), pending: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminTranslateRichContent");
      if (!auth.ok) return { ok: false, reason: auth.reason, translated: 0, pending: 0 };
      // nothing is shown while both switches are off: no translation cost either
      if (!(await switchOn(ctx, "rich_content_enabled")) && !(await switchOn(ctx, "banners_enabled"))) return { ok: true, reason: "switched_off", translated: 0, pending: 0 };
      return translateRichContent(ctx, { limit: args.limit });
    },
  }),

  // ======================= admin: image upload =======================

  /** PNG / JPEG / WebP up to 5 MB, checked by content, metadata removed, random name. Off until uploads_enabled = 1. */
  adminUploadContentImage: defineAction({
    request: z.object({ apiKey: z.string().optional(), name: z.string().max(200).default(""), mime: z.string().max(50), dataBase64: z.string().max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 8) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), path: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminUploadContentImage", "content-assets:new");
      if (!auth.ok) return { ok: false, reason: auth.reason, path: "" };
      if (!(await switchOn(ctx, "uploads_enabled"))) return { ok: false, reason: "uploads_disabled: 图片上传还没打开（店铺设置 › 横幅和公告 › 开关）", path: "" };
      const declared: Record<string, ImageKind> = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/webp": "webp" };
      const kind = declared[args.mime.trim().toLowerCase()];
      if (!kind) return { ok: false, reason: "unsupported_type: 只能上传 PNG / JPG / WebP 图片", path: "" };
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(args.dataBase64.replace(/\s+/g, ""))) return { ok: false, reason: "bad_data: 图片数据不对，请重新选择", path: "" };
      const buf = new Uint8Array(Buffer.from(args.dataBase64, "base64"));
      if (buf.length === 0) return { ok: false, reason: "bad_data: 图片是空的", path: "" };
      if (buf.length > MAX_IMAGE_BYTES) return { ok: false, reason: "too_big: 图片不能超过 5MB", path: "" };
      if (sniffImage(buf) !== kind) return { ok: false, reason: "type_mismatch: 文件内容和图片类型对不上（只认真正的 PNG / JPG / WebP）", path: "" };
      const clean = stripImageMetadata(kind, buf);
      if (!clean) return { ok: false, reason: "broken_image: 图片文件已损坏，换一张试试", path: "" };
      const file = `c-${randomBytes(10).toString("hex")}.${kind}`;
      const dir = join(publicDir(), "content-assets");
      try {
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, file), clean);
      } catch (e) {
        return { ok: false, reason: `write_failed: ${e instanceof Error ? e.message.slice(0, 120) : "io"}`, path: "" };
      }
      const path = `/content-assets/${file}`;
      await audit(ctx, auth.caller.operatorType, "content.image_uploaded", `content-assets:${file}`, { name: args.name.slice(0, 80), bytes: clean.length, removedBytes: buf.length - clean.length }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "uploaded", path };
    },
  }),

  // ======================= admin: banners =======================

  adminListBanners: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), banners: z.array(adminBannerOut),
      agents: z.array(z.object({ id: z.number(), name: z.string(), refCode: z.string(), approved: z.boolean() })),
      categories: z.array(z.object({ id: z.number(), name: z.string() })),
      brands: z.array(z.object({ id: z.number(), name: z.string() })),
      specs: z.array(z.object({ id: z.number(), brandId: z.number(), name: z.string() })),
      switches: z.object({ richContent: z.boolean(), banners: z.boolean(), uploads: z.boolean() }),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:read", "adminListBanners");
      const switches = { richContent: await switchOn(ctx, "rich_content_enabled"), banners: await switchOn(ctx, "banners_enabled"), uploads: await switchOn(ctx, "uploads_enabled") };
      if (!auth.ok) return { ok: false, reason: auth.reason, banners: [], agents: [], categories: [], brands: [], specs: [], switches };
      const db = ctx.db<typeof schema>();
      const at = now();
      const rows = await db.select().from(banners).orderBy(asc(banners.slot), asc(banners.sortOrder), asc(banners.id));
      return {
        ok: true, reason: "ok", switches,
        banners: rows.map((b) => ({ ...toBannerOut(b), enSource: b.enSource, startsAt: b.startsAt, endsAt: b.endsAt, sites: parseSites(b.sites), isActive: b.isActive, sortOrder: b.sortOrder, impressions: b.impressions, clicks: b.clicks, live: bannerLive(b, at), expired: b.endsAt != null && b.endsAt <= at, updatedAt: b.updatedAt })),
        agents: (await db.select({ id: schema.agents.id, name: schema.agents.name, refCode: schema.agents.refCode, status: schema.agents.status }).from(schema.agents).orderBy(asc(schema.agents.id))).map((a) => ({ id: a.id, name: a.name, refCode: a.refCode, approved: a.status === "approved" })),
        categories: (await db.select({ id: schema.categories.id, name: schema.categories.name }).from(schema.categories).orderBy(asc(schema.categories.sortOrder), asc(schema.categories.id))),
        brands: (await db.select({ id: schema.brands.id, name: schema.brands.name }).from(schema.brands).orderBy(asc(schema.brands.sortOrder), asc(schema.brands.id))).filter((b) => b.name !== "合作选品池"),
        specs: (await db.select({ id: schema.specs.id, brandId: schema.specs.brandId, name: schema.specs.name }).from(schema.specs).orderBy(asc(schema.specs.sortOrder), asc(schema.specs.id))),
      };
    },
  }),

  adminSaveBanner: defineAction({
    request: z.object({ apiKey: z.string().optional(), banner: bannerIn }),
    response: z.object({ ok: z.boolean(), reason: z.string(), id: z.number(), warning: z.string() }),
    async handler(ctx, args) {
      const b = args.banner;
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminSaveBanner", b.id ? `banner:${b.id}` : "banner:new");
      if (!auth.ok) return { ok: false, reason: auth.reason, id: 0, warning: "" };
      const db = ctx.db<typeof schema>();
      const before = b.id ? (await db.select().from(banners).where(eq(banners.id, b.id)))[0] : undefined;
      if (b.id && !before) return { ok: false, reason: "not_found", id: 0, warning: "" };
      const chk = await checkBanner(ctx, b);
      if (!chk.ok) return { ok: false, reason: chk.reason, id: 0, warning: "" };
      const textZh = b.textZh.trim(), subtextZh = b.subtextZh.trim();
      const notice = b.slot === "home_notice";
      // automatic English: redone when the Chinese changed
      const keepAutoEn = before && before.enSource === "auto" && before.textZh === textZh && before.subtextZh === subtextZh;
      const values = {
        slot: b.slot, slotRef: b.slot === "category_top" || b.slot === "product_top" ? b.slotRef : 0,
        imageDesktop: notice ? "" : b.imageDesktop.trim(), imageMobile: notice ? "" : b.imageMobile.trim(),
        imageEnDesktop: notice ? "" : b.imageEnDesktop.trim(), imageEnMobile: notice ? "" : b.imageEnMobile.trim(),
        textZh, subtextZh,
        textEn: b.enMode === "manual" ? b.textEn.trim() : keepAutoEn ? before!.textEn : "",
        subtextEn: b.enMode === "manual" ? b.subtextEn.trim() : keepAutoEn ? before!.subtextEn : "",
        enSource: b.enMode, linkType: b.linkType, linkValue: chk.linkValue,
        startsAt: b.startsAt, endsAt: b.endsAt, sites: JSON.stringify(chk.sites), isActive: b.isActive, sortOrder: b.sortOrder, updatedAt: now(),
      };
      let id = before?.id ?? 0;
      if (before) await db.update(banners).set(values).where(eq(banners.id, before.id));
      else id = (await db.insert(banners).values({ ...values, createdAt: now() }).returning({ id: banners.id }))[0]!.id;
      const brief = (x: { slot: string; textZh: string; isActive: number; sites: string; startsAt: number | null; endsAt: number | null; linkType: string; linkValue: string } | undefined) => x ? { slot: x.slot, text: x.textZh.slice(0, 40), isActive: x.isActive, sites: x.sites, startsAt: x.startsAt, endsAt: x.endsAt, link: `${x.linkType}:${x.linkValue}`.slice(0, 80) } : null;
      await audit(ctx, auth.caller.operatorType, before ? "banner.updated" : "banner.created", `banner:${id}`, { slot: b.slot }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before: brief(before), after: brief(values) });
      ctx.invalidateQueries();
      // 支付宝 only works on the main site: a banner mentioning it should not go to agent sites
      const mentionsAlipay = /支付宝|alipay/i.test(`${textZh} ${subtextZh} ${values.textEn} ${values.subtextEn}`);
      const warning = mentionsAlipay && chk.sites.some((s) => s !== "main") ? "提到支付宝的横幅建议只在主站显示（合作伙伴站不能用支付宝）" : "";
      return { ok: true, reason: before ? "updated" : "created", id, warning };
    },
  }),

  adminDeleteBanner: defineAction({
    request: z.object({ apiKey: z.string().optional(), id: z.number().int().positive() }),
    response: ok,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminDeleteBanner", `banner:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = ctx.db<typeof schema>();
      const before = (await db.select().from(banners).where(eq(banners.id, args.id)))[0];
      if (!before) return { ok: false, reason: "not_found" };
      await db.delete(banners).where(eq(banners.id, before.id));
      await db.delete(bannerHits).where(eq(bannerHits.bannerId, before.id));
      await audit(ctx, auth.caller.operatorType, "banner.deleted", `banner:${before.id}`, { slot: before.slot }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before: { slot: before.slot, text: before.textZh.slice(0, 40), sites: before.sites, impressions: before.impressions, clicks: before.clicks } });
      ctx.invalidateQueries();
      return { ok: true, reason: "deleted" };
    },
  }),

  /** Drag-to-sort inside one slot: ids in the new order. */
  adminReorderBanners: defineAction({
    request: z.object({ apiKey: z.string().optional(), ids: z.array(z.number().int().positive()).min(1).max(200) }),
    response: ok,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminReorderBanners", "banners");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = ctx.db<typeof schema>();
      const rows = await db.select({ id: banners.id }).from(banners).where(inArray(banners.id, args.ids));
      if (rows.length !== new Set(args.ids).size) return { ok: false, reason: "not_found: 有横幅不存在" };
      let i = 0;
      for (const id of args.ids) await db.update(banners).set({ sortOrder: (i++) * 10 }).where(eq(banners.id, id));
      await audit(ctx, auth.caller.operatorType, "banner.reordered", "banners", { ids: args.ids }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return { ok: true, reason: "reordered" };
    },
  }),
};

/**
 * Plain text of the rich 商品介绍 / 购买必读 per spec (brand part + spec part), for AI 客服.
 * Empty map while rich_content_enabled is off, so AI 客服 keeps the old plain fields.
 */
export async function richPlainTextBySpec(ctx: Ctx): Promise<Map<number, { intro: string; mustRead: string }>> {
  const out = new Map<number, { intro: string; mustRead: string }>();
  if (!(await switchOn(ctx, "rich_content_enabled"))) return out;
  const db = ctx.db<typeof schema>();
  const docs = (await db.select().from(contentDocs)).filter((d) => d.ownerType !== "snippet");
  if (docs.length === 0) return out;
  const specs = await db.select({ id: schema.specs.id, brandId: schema.specs.brandId }).from(schema.specs);
  for (const s of specs) {
    const part = (field: string) => ["brand", "spec"].map((o) => docs.find((d) => d.ownerType === o && d.ownerId === (o === "brand" ? s.brandId : s.id) && d.field === field)?.textZh ?? "").filter(Boolean).join("\n");
    const intro = part("intro"), mustRead = part("must_read");
    if (intro || mustRead) out.set(s.id, { intro, mustRead });
  }
  return out;
}
