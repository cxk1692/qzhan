// 法律文书第二步：版本和同意记录的读写。
// 只依赖 schema，actions.ts（下单记同意）和 modules/legal.ts（页面、后台、合作伙伴）都用它。
//
// 规则：
//   - 改文书 = 新增一个版本（legal_documents 只追加，数据库触发器拦住改和删）。
//   - 现行版本 = 已发布且 effective_at ≤ 现在的最高版本号；第一版生效前先显示第一版（页面不会空）。
//   - 生效日期按北京时间当天 0 点算。
//   - 合作伙伴（合作伙伴、批发商）没同意过合作协议，或之后发布了已生效的「重大变更」版本 → 要重新同意。
import { and, desc, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import * as schema from "./schema";

export const LEGAL_DOC_TYPES = ["terms", "privacy", "refund", "agent", "referral"] as const;
export type LegalDocType = (typeof LEGAL_DOC_TYPES)[number];
/** What the 我已阅读并同意 box at checkout covers. */
export const CHECKOUT_DOCS: LegalDocType[] = ["terms", "refund", "privacy"];
/** What agents and wholesalers accept in the partner portal. */
export const PARTNER_DOC: LegalDocType = "agent";
export const LEGAL_TITLES: Record<LegalDocType, string> = { terms: "服务条款", privacy: "隐私政策", refund: "退款与交付政策", agent: "合作分站协议", referral: "推广员协议" };

const BEIJING_OFFSET_MS = 8 * 3600_000;
/** 2026-10-24 for a timestamp, in Beijing time. */
export function beijingDate(ts: number): string {
  return new Date(ts + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}
/** 00:00 Beijing time of a YYYY-MM-DD date, or null when the date is not real. */
export function beijingMidnight(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!m) return null;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (beijingDate(ts) !== date.trim()) return null;
  return ts - BEIJING_OFFSET_MS;
}

type Versioned = { version: number; effectiveAt: number; publishedAt: number | null };
/** The version in force at `at` (pure; see the rules at the top). */
export function pickCurrent<T extends Versioned>(rows: T[], at: number): T | null {
  const published = rows.filter((r) => r.publishedAt != null).sort((a, b) => a.version - b.version);
  if (published.length === 0) return null;
  const inForce = published.filter((r) => r.effectiveAt <= at);
  return inForce.length ? inForce[inForce.length - 1]! : published[0]!;
}
/** Published versions above the current one that are not in force yet (pure). */
export function pendingOf<T extends Versioned>(rows: T[], at: number): T[] {
  const cur = pickCurrent(rows, at);
  return rows.filter((r) => r.publishedAt != null && r.effectiveAt > at && (!cur || r.version > cur.version)).sort((a, b) => a.version - b.version);
}

export type LegalRow = typeof schema.legalDocuments.$inferSelect;
export async function docVersions(db: any, doc: LegalDocType): Promise<LegalRow[]> {
  return (await db.select().from(schema.legalDocuments).where(eq(schema.legalDocuments.docType, doc))) as LegalRow[];
}
/** Current version number of every document (0 when a document has none). */
export async function currentVersions(db: any, at = Date.now()): Promise<Record<LegalDocType, number>> {
  const rows = (await db.select({ docType: schema.legalDocuments.docType, version: schema.legalDocuments.version, effectiveAt: schema.legalDocuments.effectiveAt, publishedAt: schema.legalDocuments.publishedAt }).from(schema.legalDocuments)) as (Versioned & { docType: string })[];
  const out = {} as Record<LegalDocType, number>;
  for (const d of LEGAL_DOC_TYPES) out[d] = pickCurrent(rows.filter((r) => r.docType === d), at)?.version ?? 0;
  return out;
}

/**
 * Documents whose version the page sent is not the current one (the customer saw an older text, e.g. the page
 * stayed open across midnight when a new version took effect). Only plain version numbers ("1", "v2") count:
 * pages from before the version table sent a date ("2026-10-24") and are not refused for it.
 */
export function outdatedDocs(sent: Record<string, string>, current: Record<LegalDocType, number>, docs: LegalDocType[] = CHECKOUT_DOCS): LegalDocType[] {
  return docs.filter((d) => {
    const m = /^v?(\d+)$/i.exec((sent[d] ?? "").trim());
    return !!m && current[d] > 0 && Number(m[1]) !== current[d];
  });
}

export const uaHash = (ua: string | undefined) => (ua && ua.trim() ? createHash("sha256").update(ua.trim()).digest("hex").slice(0, 32) : "");

export type ConsentInput = { subjectType: "order" | "cart" | "partner" | "application"; subjectId: string; docs: { doc: LegalDocType; version: number }[]; ip?: string; siteId?: string; userAgent?: string; agreedAt?: number };
/** Appends one consent row per document (documents without a version are skipped). */
export async function recordConsents(db: any, c: ConsentInput): Promise<number> {
  const rows = c.docs.filter((d) => d.version > 0).map((d) => ({ subjectType: c.subjectType, subjectId: c.subjectId, docType: d.doc, version: d.version, agreedAt: c.agreedAt ?? Date.now(), ip: (c.ip ?? "").trim().slice(0, 64), siteId: (c.siteId ?? "").trim().toLowerCase().slice(0, 200), userAgentHash: uaHash(c.userAgent) }));
  if (rows.length) await db.insert(schema.legalConsents).values(rows);
  return rows.length;
}
/** Consents at checkout: the current terms / refund / privacy versions. */
export async function recordCheckoutConsent(db: any, subjectType: "order" | "cart", subjectId: string, meta: { ip?: string; siteId?: string; userAgent?: string }): Promise<void> {
  const cur = await currentVersions(db);
  await recordConsents(db, { subjectType, subjectId, docs: CHECKOUT_DOCS.map((doc) => ({ doc, version: cur[doc] })), ...meta });
}

export type PartnerKind = "agent" | "wholesaler";
export const partnerSubject = (kind: PartnerKind, id: number | string) => `${kind}:${id}`;
export type PartnerLegalState = { needs: boolean; why: "" | "first" | "major"; version: number; effectiveAt: number | null; acceptedVersion: number; changeNote: string };
/** Does this partner have to (re-)accept the agent agreement before doing anything but look? */
export async function partnerLegalState(db: any, subjectId: string, at = Date.now()): Promise<PartnerLegalState> {
  const rows = await docVersions(db, PARTNER_DOC);
  const cur = pickCurrent(rows, at);
  if (!cur) return { needs: false, why: "", version: 0, effectiveAt: null, acceptedVersion: 0, changeNote: "" };
  const last = (await db.select({ version: schema.legalConsents.version }).from(schema.legalConsents)
    .where(and(eq(schema.legalConsents.subjectType, "partner"), eq(schema.legalConsents.subjectId, subjectId), eq(schema.legalConsents.docType, PARTNER_DOC)))
    .orderBy(desc(schema.legalConsents.version)).limit(1))[0] as { version: number } | undefined;
  const accepted = last?.version ?? 0;
  const base = { version: cur.version, effectiveAt: cur.effectiveAt, acceptedVersion: accepted };
  if (accepted === 0) return { ...base, needs: true, why: "first", changeNote: "" };
  const major = rows.filter((r) => r.publishedAt != null && r.isMajor === 1 && r.version > accepted && r.version <= cur.version && r.effectiveAt <= at).sort((a, b) => b.version - a.version)[0];
  return major ? { ...base, needs: true, why: "major", changeNote: major.changeNote } : { ...base, needs: false, why: "", changeNote: "" };
}

/**
 * The Markdown a legal document may use: text, headings, lists, tables, links, bold, rules. No images, HTML or
 * scripts, no code blocks; links only to https / http pages, site paths, anchors or mailto. "" when it is fine.
 */
export function legalMarkdownProblem(md: string): string {
  if (/<\s*[a-zA-Z!/?]/.test(md)) return "不能用 HTML 标签（包括 <script>、<img>、<a>），只用 Markdown";
  if (/!\[/.test(md)) return "不能放图片";
  if (/```|~~~/.test(md)) return "不能用代码块";
  for (const m of md.matchAll(/\]\(([^)]*)\)/g)) {
    const href = (m[1] ?? "").trim();
    if (!/^(https?:\/\/|\/|#|mailto:)/i.test(href)) return `链接「${href.slice(0, 60)}」不行：只能是 https:// 网址、站内路径（/legal/terms）或 mailto: 邮箱`;
  }
  return "";
}
