// 去品牌化 (B 端清单第 1 步, 2026-10-31): the shop's name, its own address and its company come from
// settings and the environment instead of being written into the code. The defaults are aiqq.io's own,
// so aiqq.io looks and behaves exactly as before; a hosted shop gets its own PAY_RETURN_BASE (env) and
// its own 店铺资料 (settings site_name, company_legal_name, …).
import type { Ctx } from "../space-sdk";
import { settingRaw } from "./db";

export const DEFAULT_SITE_NAME = "AI基地";
export const DEFAULT_COMPANY = "STARRY AI AGENT LLC";
export const DEFAULT_BASE = "https://aiqq.io";
/** 单店版: the project's home page that 「由 Q站 搭建」 links to (ADDITIONAL-TERMS.md 1); the page's copy is web/src/brand.ts */
export const QZHAN_PROJECT_URL = "https://aiqq.io";

/** The shop's own address, https://host without a trailing slash: PAY_RETURN_BASE, else https://aiqq.io. */
export function siteBase(): string {
  return (process.env.PAY_RETURN_BASE || DEFAULT_BASE).trim().replace(/\/+$/, "");
}
/** The host of siteBase(), lower case, no www. */
export function siteHost(): string {
  try {
    return new URL(siteBase()).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return new URL(DEFAULT_BASE).hostname;
  }
}
/** aiqq.io itself (no PAY_RETURN_BASE of its own): the Q站 官网 lives only here. */
export function isMainSite(): boolean {
  return siteBase() === DEFAULT_BASE;
}
/** The main site itself or one of its subdomains (www, edge, …). */
export function isMainHost(host: string): boolean {
  const h = (host ?? "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  const own = siteHost();
  return h === own || h.endsWith(`.${own}`);
}

/** The shop's name (店铺资料 › 站名, setting site_name). */
export function siteName(ctx: Ctx): string {
  try {
    return settingRaw(ctx, "site_name", "").trim() || DEFAULT_SITE_NAME;
  } catch {
    return DEFAULT_SITE_NAME; // no settings table (a bare test DB)
  }
}

/**
 * Owner alerts say 【AI基地】 in the code (some fifty places, and the 日报 template); the senders of everything
 * that goes to the owner (alerts.emit, the owner mailer, the jobs notifier) swap the name for the shop's own.
 */
export function rebrand(ctx: Ctx, text: string): string {
  const name = siteName(ctx);
  // a name that itself contains 「AI基地」 is left alone (the senders may pass one text through twice)
  if (name.includes(DEFAULT_SITE_NAME) || !text.includes(DEFAULT_SITE_NAME)) return text;
  return text.split(DEFAULT_SITE_NAME).join(name);
}
/** rebrand() on every string inside plain data (an owner email's content). */
export function rebrandAll<T>(ctx: Ctx, value: T): T {
  const name = siteName(ctx);
  if (name.includes(DEFAULT_SITE_NAME)) return value;
  const json = JSON.stringify(value);
  if (!json.includes(DEFAULT_SITE_NAME)) return value;
  return JSON.parse(json.split(DEFAULT_SITE_NAME).join(JSON.stringify(name).slice(1, -1))) as T;
}

/** The address aiqq.io sends from when its mail instance names none, or still names the old stargpt.org one. */
export const MAIN_SENDER = "noreply@aiqq.io";
/**
 * The From address of a mail this server sends (customer mails, owner alerts, test mails). stargpt.org was AI基地's
 * domain and is no longer used: aiqq.io sends as
 * noreply@aiqq.io, the 总控台's own address for Q站. A hosted shop keeps what the 总控台 set on its instance.
 */
export function senderAddress(configured: string | null | undefined): string {
  const a = (configured ?? "").trim();
  if (isMainSite() && (!a || /@(?:[a-z0-9-]+\.)*stargpt\.org$/i.test(a))) return MAIN_SENDER;
  return a || "noreply@stargpt.org";
}
