// 中英切换.
// First visit: Chinese for a Chinese browser, English otherwise; a customer's choice is
// remembered. The admin stays Chinese. tz("中文") / tf("中文 {0}", x) return the English
// when English is on (EN_TEXT, keyed by the Chinese as written in the code), else the text.
import { EN_TEXT } from "./i18n-en";

export type Lang = "zh" | "en";
let current: Lang = "zh";

export function setCurrentLang(lang: Lang): void { current = lang; }
export function currentLang(): Lang { return current; }

export function detectLang(): Lang {
  try {
    const saved = window.localStorage.getItem("sa-lang");
    if (saved === "zh" || saved === "en") return saved;
  } catch { /* storage blocked: fall through to the browser language */ }
  const langs = (navigator.languages?.length ? navigator.languages : [navigator.language]).map((l) => (l || "").toLowerCase());
  return langs[0]?.startsWith("zh") ? "zh" : "en";
}
export function saveLang(lang: Lang): void {
  try { window.localStorage.setItem("sa-lang", lang); } catch { /* remembered for this visit only */ }
}

/** Plain text in the customer's language. */
export function tz(text: string): string {
  return current === "en" ? EN_TEXT[text] ?? text : text;
}
/** Text with {0}, {1}… filled in, in the customer's language. */
export function tf(pattern: string, ...args: unknown[]): string {
  const p = current === "en" ? EN_TEXT[pattern] ?? pattern : pattern;
  return p.replace(/\{(\d+)\}/g, (_m, i: string) => String(args[Number(i)] ?? ""));
}
export function termText(lang: Lang, key: string, fallback: string, terms: Record<string, string>, termsEn: Record<string, string>): string {
  if (lang === "en") return termsEn[key] || EN_TEXT[fallback] || fallback;
  return terms[key] ?? fallback;
}

/** Product content in the customer's language: the storefront carries `en` maps next to every spec / brand / category; in English, those
 * replace the Chinese fields they have, the rest stays Chinese. */
type WithEn = { en?: Record<string, string> } & Record<string, unknown>;
function applyEn<T extends WithEn>(row: T): T {
  const en = row.en;
  if (!en) return row;
  const out: Record<string, unknown> = { ...row };
  for (const k of Object.keys(en)) if (typeof out[k] === "string" && en[k]) out[k] = en[k];
  return out as T;
}
export function localizeStorefront<T>(data: T, lang: Lang): T {
  if (!data || lang !== "en") return data;
  const d = data as unknown as { brands?: WithEn[]; categories?: WithEn[]; recommended?: { brand: WithEn; spec: WithEn }[]; sourcedSpecs?: WithEn[] };
  const spec = (s: WithEn) => applyEn(s);
  return {
    ...(data as object),
    brands: (d.brands ?? []).map((b) => ({ ...applyEn(b), specs: ((b.specs as WithEn[] | undefined) ?? []).map(spec) })),
    categories: (d.categories ?? []).map(applyEn),
    recommended: (d.recommended ?? []).map((r) => ({ brand: applyEn(r.brand), spec: spec(r.spec) })),
    sourcedSpecs: (d.sourcedSpecs ?? []).map(spec),
  } as unknown as T;
}
