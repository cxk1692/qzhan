// 去品牌化 (B 端清单第 1 步, 2026-10-31): the shop's name and address are not written into the pages.
// The name comes from <meta name="site-name">, which the server adds to index.html when 店铺资料 › 站名 is set;
// aiqq.io has none and stays 「AI基地」. The address is the one the page was opened on.
export const DEFAULT_SITE_NAME = "AI基地";

export function siteName(): string {
  return document.querySelector('meta[name="site-name"]')?.getAttribute("content")?.trim() || DEFAULT_SITE_NAME;
}
/** Keep the header in sync with either admin profile form, without reloading the shop. */
export function syncSiteName(name: string) {
  if (!isHostedShop() || !name.trim() || name.trim() === siteName()) return;
  let tag = document.querySelector<HTMLMetaElement>('meta[name="site-name"]');
  if (!tag) {
    tag = document.createElement("meta");
    tag.name = "site-name";
    document.head.appendChild(tag);
  }
  tag.content = name.trim();
  window.dispatchEvent(new Event("sa-site-name"));
}
export function subscribeSiteName(refresh: () => void) {
  window.addEventListener("sa-site-name", refresh);
  return () => window.removeEventListener("sa-site-name", refresh);
}
/** This site's host, lower case, without www (aiqq.io on aiqq.io and www.aiqq.io). */
export function siteHost(): string {
  return window.location.hostname.toLowerCase().replace(/^www\./, "");
}
/** The address the page was opened on (https://host, a local port and http in development). */
export function siteOrigin(): string {
  return window.location.origin;
}
/** API examples are written with https://aiqq.io (their English translations too): show this site instead. */
export function apiDoc(text: string): string {
  return text.split("https://aiqq.io").join(siteOrigin());
}
/** A shop we host for a customer (<meta name="hosted-shop">): no 开卡 / 卡片充值 there. */
export function isHostedShop(): boolean {
  return document.querySelector('meta[name="hosted-shop"]')?.getAttribute("content") === "1";
}
/** 单店版 (<meta name="self-hosted">): the open-source shop on its owner's own server; isHostedShop() is true there too. */
export function isSelfHosted(): boolean {
  return isHostedShop() && document.querySelector('meta[name="self-hosted"]')?.getAttribute("content") === "1";
}
/** 单店版: the project's home page, linked from 「由 Q站 搭建」 (ADDITIONAL-TERMS.md 1), and its source code. The server's copy: core/brand.ts. */
export const QZHAN_PROJECT_URL = "https://aiqq.io";
export const QZHAN_SOURCE_URL = "https://github.com/sanqian30006688/qzhan";
/** 单店版 「关于」 › 反馈和交流: the maintainer's own X account, for owners' feedback (README 「反馈和交流」 too) */
export const QZHAN_CONTACT_X = "https://x.com/starry2023";
/** What the admin calls the shop itself: 「本店」 in a hosted shop, 「主站」 on aiqq.io (which also has agent sites). */
export function siteWord(): string {
  return isHostedShop() ? "本店" : "主站";
}
/** 合规: the platform's report form for this hosted shop (<meta name="report-url">), or "". */
export function reportUrl(): string {
  const u = document.querySelector('meta[name="report-url"]')?.getAttribute("content") ?? "";
  return /^https:\/\//.test(u) ? u : "";
}
/** 店铺模板 (B 端清单第 2c 步; 2026-12-03 橱窗版 / 价目单版): the styles with a home page of their own, which borrow the 商城's
 *  查订单 / 订单 / 付款 pages in their own colours: 单页版 lite-*, 橱窗版 show-*, 价目单版 menu-* (ShowcaseShop.tsx). "" is the 商城.
 *  The same list as the server's SHOP_TEMPLATES (core/settings_registry.ts). */
export const PAGE_TEMPLATES = ["lite-blue", "lite-orange", "lite-dark", "show-white", "show-black", "show-color", "show-night", "menu-paper", "menu-night"] as const;
export const isPageTemplate = (t: string): boolean => (PAGE_TEMPLATES as readonly string[]).includes(t);
export function shopTemplate(): string {
  const t = document.querySelector('meta[name="shop-template"]')?.getAttribute("content") ?? "";
  return isPageTemplate(t) ? t : "";
}
