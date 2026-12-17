// 法律文书第二步。
//   - 前台：getLegalDocument（某份文书的现行版本或指定版本 + 历史版本表）、getLegalVersions（结账勾选记哪一版）。
//   - 合作伙伴：partnerLegalStatus / partnerAcceptLegal。合作伙伴和批发商第一次进后台、或合作协议出了已生效的
//     「重大变更」版本后，要勾选同意；合作伙伴在同意之前后台只能看（PARTNER_GATED_ACTIONS 里的操作被拒）。
//   - 后台「法律与公司信息」（只有站长）：公司信息、文书版本、发布新版本（要再输一次验证码，见 auth.ts
//     STEP_UP_ACTIONS）、同意记录查询。全部写操作记审计日志。
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { createHash } from "node:crypto";
import { audit, checkScope, findAgentBySecret, getSetting, wholesalerByKey } from "../actions";
import { currentRequest } from "../auth";
import {
  beijingDate, beijingMidnight, currentVersions, docVersions, LEGAL_DOC_TYPES, LEGAL_TITLES, legalMarkdownProblem, partnerLegalState, partnerSubject,
  pendingOf, pickCurrent, PARTNER_DOC, recordConsents, type LegalDocType, type LegalRow, type PartnerKind,
} from "../legal_store";
import * as schema from "../schema";
import { defineAction, z, type Ctx } from "../space-sdk";
import { DEFAULT_COMPANY, DEFAULT_SITE_NAME, siteHost } from "../core/brand";
import { isHostedShop } from "../core/hosted";
import { renderLegalPlaceholders, type LegalPlaceholder } from "../legal_templates";

const dbOf = (ctx: Ctx) => ctx.db<typeof schema>();
const docType = z.enum(LEGAL_DOC_TYPES);
const COMPANY_KEYS = ["company_legal_name", "company_address", "support_email", "privacy_email", "support_hours", "copyright_year"] as const;
// same words as QzhanHome COMPANY / COMPANY_ADDRESS). A hosted shop starts with these two empty, so an owner's 店铺资料 form
const COMPANY_DEFAULTS: Record<(typeof COMPANY_KEYS)[number], string> = {
  company_legal_name: "示例经营者（以「Q站」名义经营的英国个人经营者）",
  company_address: "1 Example Street, Example Town EX1 1AA, United Kingdom",
  support_email: `support@${siteHost()}`,
  privacy_email: `privacy@${siteHost()}`,
  support_hours: "北京时间 14:00-02:00",
  copyright_year: "2026",
};
// 店铺资料 (去品牌化, B 端清单第 1 步): the shop's name and logo, and the technical-provider line in the footer
// (a hosted shop: 「技术服务：STARRY AI AGENT LLC」; empty on aiqq.io, which STARRY runs itself). Optional when saving.
const SHOP_KEYS = ["site_name", "site_logo_url", "tech_provider_name"] as const;
const SHOP_DEFAULTS: Record<(typeof SHOP_KEYS)[number], string> = { site_name: DEFAULT_SITE_NAME, site_logo_url: "", tech_provider_name: "" };
const MAX_BODY = 200_000;
async function placeholderValues(ctx: Ctx): Promise<Partial<Record<LegalPlaceholder, string>>> {
  const rows = await dbOf(ctx).select().from(schema.settings).where(inArray(schema.settings.key, [...COMPANY_KEYS, ...SHOP_KEYS]));
  const v = (k: string) => rows.find((r) => r.key === k)?.value ?? "";
  return {
    company: v("company_legal_name"), address: v("company_address"), site: siteHost(), support_email: v("support_email"),
    // a hosted shop's documents name Q站 as the technical provider, never our company
    privacy_email: v("privacy_email") || v("support_email"), support_hours: v("support_hours"), tech_provider: isHostedShop() ? "Q站" : v("tech_provider_name") || DEFAULT_COMPANY,
  };
}

/** Agent actions that change something: refused until the agent has accepted the current agent agreement. */
export const PARTNER_GATED_ACTIONS = new Set([
  "agentConfirmSettlement", "agentSaveMyPrice", "agentSaveMyGptPrice", "agentCreateChild", "agentSetChildShare",
  "agentSaveBranding", "agentUpdateBranding", "agentUploadLogo",
]);
export const PARTNER_ACCEPT_REASON = "legal_accept_required: 请先阅读并同意最新的《合作分站协议》，同意之前后台只能查看";
/** server.ts calls this for PARTNER_GATED_ACTIONS after the request parsed: "" = go ahead. */
export async function partnerLegalGate(ctx: Ctx, args: Record<string, unknown>): Promise<string> {
  if ((await getSetting(ctx, "legal_partner_accept_required", "1")).trim() !== "1") return "";
  const key = typeof args.secretKey === "string" ? args.secretKey : "";
  if (!key) return "";
  const agent = await findAgentBySecret(dbOf(ctx), key);
  if (!agent) return ""; // the handler answers invalid_key itself
  return (await partnerLegalState(dbOf(ctx), partnerSubject("agent", agent.id))).needs ? PARTNER_ACCEPT_REASON : "";
}

async function partnerOf(ctx: Ctx, args: { secretKey?: string; wholesalerKey?: string }): Promise<{ kind: PartnerKind; id: number; name: string } | null> {
  if (args.secretKey && args.secretKey.trim().length >= 4) {
    const a = await findAgentBySecret(dbOf(ctx), args.secretKey);
    if (a) return { kind: "agent", id: a.id, name: a.name };
  }
  if (args.wholesalerKey && args.wholesalerKey.trim().length >= 4) {
    const w = await wholesalerByKey(ctx, args.wholesalerKey);
    if (w) return { kind: "wholesaler", id: w.id, name: w.name };
  }
  return null;
}

/** Only the owner (站长) opens 法律与公司信息: an owner key or the owner's session. */
async function ownerOnly(ctx: Ctx, apiKey: string | undefined, action: string, target: string) {
  const auth = await checkScope(ctx, apiKey, "settings:write", action, target);
  if (!auth.ok) return auth;
  if (!auth.caller.isOwner) {
    await audit(ctx, auth.caller.operatorType, "auth.denied", target, { action, reason: "owner_only", keyId: auth.caller.row.id }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
    return { ok: false as const, reason: "owner_only: 只有站长（所有者）可以打开「法律与公司信息」" };
  }
  return auth;
}

const versionMeta = (r: LegalRow, cur: LegalRow | null, now: number) => ({
  version: r.version, effectiveAt: r.effectiveAt, effectiveDate: beijingDate(r.effectiveAt), publishedAt: r.publishedAt ?? 0, isMajor: r.isMajor === 1, changeNote: r.changeNote, createdBy: r.createdBy,
  state: (cur && r.version === cur.version ? "current" : r.effectiveAt > now && (!cur || r.version > cur.version) ? "pending" : "old") as "current" | "pending" | "old",
});
const metaOut = z.object({ version: z.number(), effectiveAt: z.number(), effectiveDate: z.string(), publishedAt: z.number(), isMajor: z.boolean(), changeNote: z.string(), createdBy: z.string(), state: z.enum(["current", "pending", "old"]) });
const publicMetaOut = z.object({ version: z.number(), effectiveAt: z.number(), effectiveDate: z.string(), publishedAt: z.number(), state: z.enum(["current", "pending", "old"]) });
const consentOut = z.object({ subjectType: z.string(), subjectId: z.string(), docType: z.string(), title: z.string(), version: z.number(), agreedAt: z.number(), ip: z.string(), siteId: z.string() });

export const LegalActions = {
  /** A legal page: the version in force (or the one asked for) and the list of versions. Public, open in maintenance. */
  getLegalDocument: defineAction({
    request: z.object({ doc: docType, version: z.number().int().positive().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), doc: z.string(), version: z.number(), effectiveAt: z.number(), effectiveDate: z.string(), publishedAt: z.number(), state: z.string(), bodyZh: z.string(), bodyEn: z.string(), history: z.array(publicMetaOut) }),
    async handler(ctx, args) {
      const now = Date.now();
      const rows = (await docVersions(dbOf(ctx), args.doc)).filter((r) => r.publishedAt != null);
      const cur = pickCurrent(rows, now);
      const pick = args.version ? rows.find((r) => r.version === args.version) ?? null : cur;
      const history = rows.sort((a, b) => b.version - a.version).map((r) => { const m = versionMeta(r, cur, now); return { version: m.version, effectiveAt: m.effectiveAt, effectiveDate: m.effectiveDate, publishedAt: m.publishedAt, state: m.state }; });
      if (!pick) return { ok: false, reason: "not_found", doc: args.doc, version: 0, effectiveAt: 0, effectiveDate: "", publishedAt: 0, state: "", bodyZh: "", bodyEn: "", history };
      const m = versionMeta(pick, cur, now);
      // {{company}} etc. in a document (the hosted shops' templates) come from 店铺资料
      const vals = await placeholderValues(ctx);
      return { ok: true, reason: "ok", doc: args.doc, version: pick.version, effectiveAt: pick.effectiveAt, effectiveDate: m.effectiveDate, publishedAt: pick.publishedAt ?? 0, state: m.state, bodyZh: renderLegalPlaceholders(pick.bodyZhMd, vals), bodyEn: renderLegalPlaceholders(pick.bodyEnMd, vals, true), history };
    },
  }),

  /** The version numbers the checkout box covers (the page sends them back with the order). */
  getLegalVersions: defineAction({
    request: z.object({}),
    response: z.object({ ok: z.boolean(), versions: z.record(z.string(), z.number()) }),
    async handler(ctx) {
      return { ok: true, versions: await currentVersions(dbOf(ctx)) };
    },
  }),

  /** Partner portal: must this agent / wholesaler accept the agent agreement first? */
  partnerLegalStatus: defineAction({
    request: z.object({ secretKey: z.string().optional(), wholesalerKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), needs: z.boolean(), why: z.string(), version: z.number(), effectiveDate: z.string(), acceptedVersion: z.number(), changeNote: z.string(), viewOnly: z.boolean() }),
    async handler(ctx, args) {
      const empty = { needs: false, why: "", version: 0, effectiveDate: "", acceptedVersion: 0, changeNote: "", viewOnly: false };
      const p = await partnerOf(ctx, args);
      if (!p) return { ok: false, reason: "not_logged_in: 还没登录或登录已失效", ...empty };
      const st = await partnerLegalState(dbOf(ctx), partnerSubject(p.kind, p.id));
      const gateOn = (await getSetting(ctx, "legal_partner_accept_required", "1")).trim() === "1";
      return { ok: true, reason: "ok", needs: st.needs, why: st.why, version: st.version, effectiveDate: st.effectiveAt ? beijingDate(st.effectiveAt) : "", acceptedVersion: st.acceptedVersion, changeNote: st.changeNote, viewOnly: st.needs && gateOn && p.kind === "agent" };
    },
  }),

  /** Partner ticks 我已阅读并同意《合作分站协议》: recorded with version, time, IP and site. */
  partnerAcceptLegal: defineAction({
    request: z.object({ secretKey: z.string().optional(), wholesalerKey: z.string().optional(), version: z.number().int().positive(), clientIp: z.string().optional(), requestHost: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const p = await partnerOf(ctx, args);
      if (!p) return { ok: false, reason: "not_logged_in: 还没登录或登录已失效" };
      const db = dbOf(ctx);
      const cur = pickCurrent(await docVersions(db, PARTNER_DOC), Date.now());
      if (!cur) return { ok: false, reason: "not_found: 还没有合作协议" };
      if (cur.version !== args.version) return { ok: false, reason: "legal_outdated: 协议刚更新了，请刷新页面看最新版本再同意" };
      const subject = partnerSubject(p.kind, p.id);
      await recordConsents(db, { subjectType: "partner", subjectId: subject, docs: [{ doc: PARTNER_DOC, version: cur.version }], ip: args.clientIp, siteId: args.requestHost, userAgent: currentRequest()?.ua });
      await audit(ctx, p.kind, "legal.partner_accepted", subject, { doc: PARTNER_DOC, version: cur.version, ip: args.clientIp ?? "" }, { operatorType: p.kind, operatorId: String(p.id) });
      return { ok: true, reason: "ok" };
    },
  }),

  /** 法律与公司信息: company info, and every document's current / pending versions. */
  adminLegalOverview: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), company: z.record(z.string(), z.string()), today: z.string(), docs: z.array(z.object({ doc: z.string(), title: z.string(), current: metaOut.nullable(), pending: z.array(metaOut), versions: z.array(metaOut) })), partnerGate: z.boolean() }),
    async handler(ctx, args) {
      const auth = await ownerOnly(ctx, args.apiKey, "adminLegalOverview", "legal");
      if (!auth.ok) return { ok: false, reason: auth.reason, company: {}, today: "", docs: [], partnerGate: false };
      const db = dbOf(ctx);
      const now = Date.now();
      const settingRows = await db.select().from(schema.settings).where(inArray(schema.settings.key, [...COMPANY_KEYS, ...SHOP_KEYS]));
      const company: Record<string, string> = {};
      for (const k of COMPANY_KEYS) company[k] = settingRows.find((r) => r.key === k)?.value ?? (isHostedShop() && (k === "company_legal_name" || k === "company_address") ? "" : COMPANY_DEFAULTS[k]);
      for (const k of SHOP_KEYS) company[k] = settingRows.find((r) => r.key === k)?.value ?? SHOP_DEFAULTS[k];
      const all = (await db.select().from(schema.legalDocuments)) as LegalRow[];
      const docs = LEGAL_DOC_TYPES.map((doc) => {
        const rows = all.filter((r) => r.docType === doc && r.publishedAt != null);
        const cur = pickCurrent(rows, now);
        return { doc, title: LEGAL_TITLES[doc], current: cur ? versionMeta(cur, cur, now) : null, pending: pendingOf(rows, now).map((r) => versionMeta(r, cur, now)), versions: rows.sort((a, b) => b.version - a.version).map((r) => versionMeta(r, cur, now)) };
      });
      return { ok: true, reason: "ok", company, today: beijingDate(now), docs, partnerGate: (await getSetting(ctx, "legal_partner_accept_required", "1")).trim() === "1" };
    },
  }),

  /** One version's text (the editor starts from the current one). */
  adminLegalVersion: defineAction({
    request: z.object({ apiKey: z.string(), doc: docType, version: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), bodyZh: z.string(), bodyEn: z.string(), meta: metaOut.nullable() }),
    async handler(ctx, args) {
      const auth = await ownerOnly(ctx, args.apiKey, "adminLegalVersion", `legal:${args.doc}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, bodyZh: "", bodyEn: "", meta: null };
      const rows = (await docVersions(dbOf(ctx), args.doc)).filter((r) => r.publishedAt != null);
      const r = rows.find((x) => x.version === args.version);
      if (!r) return { ok: false, reason: "not_found", bodyZh: "", bodyEn: "", meta: null };
      return { ok: true, reason: "ok", bodyZh: r.bodyZhMd, bodyEn: r.bodyEnMd, meta: versionMeta(r, pickCurrent(rows, Date.now()), Date.now()) };
    },
  }),

  /**
   * Publishes a new version (never changes an old one). Owner only; from a browser session it needs a fresh
   * authenticator code (auth.ts STEP_UP_ACTIONS). Effective from 00:00 Beijing time of effectiveDate (today or later).
   * isMajor: partners must accept it again once it is in force.
   */
  adminPublishLegalDocument: defineAction({
    request: z.object({ apiKey: z.string(), doc: docType, bodyZh: z.string(), bodyEn: z.string(), changeNote: z.string().max(500), effectiveDate: z.string(), isMajor: z.boolean().default(false) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), version: z.number(), effectiveAt: z.number() }),
    async handler(ctx, args) {
      const fail = (reason: string) => ({ ok: false, reason, version: 0, effectiveAt: 0 });
      const auth = await ownerOnly(ctx, args.apiKey, "adminPublishLegalDocument", `legal:${args.doc}`);
      if (!auth.ok) return fail(auth.reason);
      const bodyZh = args.bodyZh.replace(/\r\n/g, "\n").trim();
      const bodyEn = args.bodyEn.replace(/\r\n/g, "\n").trim();
      const note = args.changeNote.trim();
      if (!bodyZh || !bodyEn) return fail("body_required: 中文和英文都要填");
      if (bodyZh.length > MAX_BODY || bodyEn.length > MAX_BODY) return fail("body_too_long: 每种语言最多 20 万字");
      const problem = legalMarkdownProblem(bodyZh) || legalMarkdownProblem(bodyEn);
      if (problem) return fail(`markdown_not_allowed: ${problem}`);
      if (!note) return fail("change_note_required: 请写变更说明");
      const effectiveAt = beijingMidnight(args.effectiveDate);
      if (effectiveAt == null) return fail("effective_date_invalid: 生效日期格式是 2026-10-24");
      const now = Date.now();
      if (args.effectiveDate.trim() < beijingDate(now)) return fail("effective_date_past: 生效日期不能早于今天（北京时间）");
      const db = dbOf(ctx);
      const rows = await docVersions(db, args.doc);
      const before = pickCurrent(rows.filter((r) => r.publishedAt != null), now);
      if (before && before.bodyZhMd === bodyZh && before.bodyEnMd === bodyEn) return fail("no_change: 文字和现行版本一样，不用发布");
      const version = rows.reduce((m, r) => Math.max(m, r.version), 0) + 1;
      await db.insert(schema.legalDocuments).values({ docType: args.doc, version, effectiveAt, bodyZhMd: bodyZh, bodyEnMd: bodyEn, changeNote: note, isMajor: args.isMajor ? 1 : 0, createdBy: `${auth.caller.operatorType}:${auth.caller.operatorId}`, createdAt: now, publishedAt: now });
      const digest = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
      await audit(ctx, auth.caller.operatorType, "legal.published", `legal:${args.doc}:v${version}`, { doc: args.doc, version, effectiveDate: args.effectiveDate.trim(), isMajor: args.isMajor, changeNote: note }, {
        operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId,
        before: before ? { version: before.version, zhSha: digest(before.bodyZhMd), enSha: digest(before.bodyEnMd) } : undefined,
        after: { version, zhSha: digest(bodyZh), enSha: digest(bodyEn), zhChars: bodyZh.length, enChars: bodyEn.length },
      });
      return { ok: true, reason: "published", version, effectiveAt };
    },
  }),

  /** Company card (footer, emails, AI answers read these settings). Owner only, audited. */
  adminSaveCompanyInfo: defineAction({
    request: z.object({ apiKey: z.string(),
      // 2026-11-02 (后台重整第 6 步): each one optional, so 店铺资料 can save the shop's name before the company is filled in;
      // one that is sent still has to be right
      company_legal_name: z.string().min(1).max(200).optional(), company_address: z.string().min(1).max(300).optional(), support_email: z.string().email().max(200).optional(), privacy_email: z.string().email().max(200).optional(), support_hours: z.string().min(1).max(100).optional(), copyright_year: z.string().regex(/^\d{4}(-\d{4})?$/).optional(),
      // 店铺资料 (optional: a page that does not send them leaves them as they are)
      site_name: z.string().trim().min(1).max(40).optional(),
      site_logo_url: z.string().trim().max(500).regex(/^(https:\/\/[^\s"'<>]+|\.?\/[^\s"'<>]*)?$/, "Logo 要填 https:// 开头的地址，或网站里的路径（/ 开头）").optional(),
      tech_provider_name: z.string().trim().max(200).optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await ownerOnly(ctx, args.apiKey, "adminSaveCompanyInfo", "company_info");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = dbOf(ctx);
      const rows = await db.select().from(schema.settings).where(inArray(schema.settings.key, [...COMPANY_KEYS, ...SHOP_KEYS]));
      const before: Record<string, string> = {};
      const after: Record<string, string> = {};
      for (const k of [...COMPANY_KEYS, ...SHOP_KEYS]) {
        if (args[k] === undefined) continue;
        const old = rows.find((r) => r.key === k)?.value;
        const value = args[k].trim();
        if (old === value) continue;
        before[k] = old ?? "";
        after[k] = value;
        if (old === undefined) await db.insert(schema.settings).values({ key: k, value });
        else await db.update(schema.settings).set({ value }).where(eq(schema.settings.key, k));
      }
      if (Object.keys(after).length === 0) return { ok: true, reason: "unchanged" };
      await audit(ctx, auth.caller.operatorType, "legal.company_info_saved", "company_info", { keys: Object.keys(after) }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before, after });
      ctx.invalidateQueries();
      return { ok: true, reason: "saved" };
    },
  }),

  /**
   * Who agreed to which version: by order id (the order's own consent, or its cart's) or by partner
   * (agent:12, wholesaler:3, an agent's email or a wholesaler's contact).
   */
  adminLegalConsents: defineAction({
    request: z.object({ apiKey: z.string(), orderId: z.string().max(100).optional(), partner: z.string().max(200).optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), subject: z.string(), consents: z.array(consentOut), orderLegacy: z.object({ agreedAt: z.number().nullable(), versions: z.string(), ip: z.string() }).nullable() }),
    async handler(ctx, args) {
      const empty = { subject: "", consents: [] as z.infer<typeof consentOut>[], orderLegacy: null };
      const auth = await ownerOnly(ctx, args.apiKey, "adminLegalConsents", "legal_consents");
      if (!auth.ok) return { ok: false, reason: auth.reason, ...empty };
      const db = dbOf(ctx);
      const subjects: { type: string; id: string }[] = [];
      let label = "";
      let orderLegacy: { agreedAt: number | null; versions: string; ip: string } | null = null;
      const orderId = (args.orderId ?? "").trim();
      const partner = (args.partner ?? "").trim();
      if (orderId) {
        const o = (await db.select().from(schema.orders).where(eq(schema.orders.id, orderId)))[0];
        if (!o) return { ok: false, reason: "not_found: 没有这个订单号", ...empty };
        subjects.push({ type: "order", id: o.id });
        if (o.cartId) subjects.push({ type: "cart", id: o.cartId });
        label = o.cartId ? `订单 ${o.id}（购物车 ${o.cartId}）` : `订单 ${o.id}`;
        orderLegacy = { agreedAt: o.legalAgreedAt ?? null, versions: o.legalVersions ?? "", ip: o.legalIp ?? "" };
      } else if (partner) {
        const m = /^(agent|partner|wholesaler):(\d+)$/.exec(partner); // partner:12 is what the page says (2026-11-04: 「合作伙伴」); agent:12 still works
        if (m) subjects.push({ type: "partner", id: `${m[1] === "partner" ? "agent" : m[1]}:${m[2]}` });
        else {
          const low = partner.toLowerCase();
          const agents = (await db.select().from(schema.agents)).filter((a) => a.email.trim().toLowerCase() === low || a.refCode === partner);
          for (const a of agents) subjects.push({ type: "partner", id: partnerSubject("agent", a.id) });
          const ws = (await db.select().from(schema.wholesalers)).filter((w) => w.contact.trim().toLowerCase() === low);
          for (const w of ws) subjects.push({ type: "partner", id: partnerSubject("wholesaler", w.id) });
          const apps = (await db.select().from(schema.agentApplications)).filter((x) => x.email.trim().toLowerCase() === low || x.id === partner);
          for (const x of apps) subjects.push({ type: "application", id: x.id });
        }
        if (subjects.length === 0) return { ok: false, reason: "not_found: 没找到这个合作伙伴（可以输 partner:12、wholesaler:3、合作伙伴邮箱、合作伙伴码或批发商联系方式）", ...empty };
        label = subjects.map((s) => s.id).join("、");
      } else return { ok: false, reason: "query_required: 输订单号或合作伙伴", ...empty };
      const rows = (await db.select().from(schema.legalConsents).where(or(...subjects.map((s) => and(eq(schema.legalConsents.subjectType, s.type), eq(schema.legalConsents.subjectId, s.id))))).orderBy(desc(schema.legalConsents.agreedAt))) as (typeof schema.legalConsents.$inferSelect)[];
      return { ok: true, reason: "ok", subject: label, orderLegacy, consents: rows.map((r) => ({ subjectType: r.subjectType, subjectId: r.subjectId, docType: r.docType, title: LEGAL_TITLES[r.docType as LegalDocType] ?? r.docType, version: r.version, agreedAt: r.agreedAt, ip: r.ip, siteId: r.siteId })) };
    },
  }),
};
