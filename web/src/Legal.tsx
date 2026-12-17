// 法律文书：/legal/terms 等 5 个页面、页脚公司信息、下单前的同意勾选、合作伙伴同意合作协议。
// 第一步（2026-10-22）正文随代码发布在 public/legal/*.md（中英两节，「## 中文版」「## English Version」）。
// 第二步（0100，2026-10-23）正文来自版本表（getLegalDocument）：现行版本 + 历史版本；读不到时退回 .md 文件。
import { useEffect, useState, type ReactNode } from "react";
import { api } from "./api";
import { tz, type Lang } from "./i18n";
import { isHostedShop, isSelfHosted, reportUrl, siteHost, siteName } from "./brand";
import { BuiltWith } from "./BuiltWith";
import { HomeScreenLink } from "./HomeScreen"; // 添加到手机主屏幕 (2026-12-01)

export type LegalDoc = "terms" | "privacy" | "refund" | "agent" | "referral";
export const LEGAL_DOCS: LegalDoc[] = ["terms", "privacy", "refund", "agent", "referral"];
// what pages from before the version table sent; the server does not refuse it (fallback when the versions cannot be read)
export const LEGAL_VERSION = "2026-10-24";
export const CONSENT_VERSIONS: Record<"terms" | "refund" | "privacy", string> = { terms: LEGAL_VERSION, refund: LEGAL_VERSION, privacy: LEGAL_VERSION };

/** The versions the checkout box covers right now ("1", "2", …); the order sends them back so the server can tell a stale page. */
export function useConsentVersions(): Record<"terms" | "refund" | "privacy", string> {
  const [v, setV] = useState(CONSENT_VERSIONS);
  useEffect(() => {
    let alive = true;
    const load = () => api.getLegalVersions({}).then((r) => {
      if (!alive || !r?.ok) return;
      const n = r.versions as Record<string, number>;
      if (n.terms && n.refund && n.privacy) setV({ terms: String(n.terms), refund: String(n.refund), privacy: String(n.privacy) });
    }).catch(() => { /* keep the fallback */ });
    void load();
    // a new version can take effect while the page is open (midnight Beijing time)
    const t = window.setInterval(() => void load(), 30 * 60_000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);
  return v;
}

/** ?v=2 on /legal/terms, or #/legal/terms?v=2 */
function legalVersionParam(): number | undefined {
  const hash = window.location.hash;
  const m = /^#\/legal\//.test(hash) ? hash.match(/[?&]v=(\d+)/) : window.location.search.match(/[?&]v=(\d+)/);
  return m ? Number(m[1]) : undefined;
}

const TITLES: Record<LegalDoc, [string, string]> = {
  terms: ["服务条款", "Terms of Service"],
  privacy: ["隐私政策", "Privacy Policy"],
  refund: ["退款与交付政策", "Refund & Delivery Policy"],
  agent: ["合作分站协议", "Partner Sub-site Agreement"],
  referral: ["推广员协议", "Referral Agreement"],
};
export const legalTitle = (doc: LegalDoc, lang: Lang) => TITLES[doc][lang === "en" ? 1 : 0];
/** aiqq.io is the Q站 官网 now (retail ended 2026-11-04, the partner and referral programmes ended): it lists only its terms and
 * privacy policy; the retail-era documents still open by their links, for orders and partners from before, marked as such.
 * A hosted shop lists its own documents as before. */
const RETIRED_ON_MAIN: LegalDoc[] = ["refund", "agent", "referral"];
const listedDocs = (): LegalDoc[] => (isHostedShop() ? LEGAL_DOCS : LEGAL_DOCS.filter((d) => !RETIRED_ON_MAIN.includes(d)));
const retiredNote = (doc: LegalDoc, en: boolean) => (!isHostedShop() && RETIRED_ON_MAIN.includes(doc)
  ? (en ? "aiqq.io stopped retail sales and its partner and referral programmes on 4 November 2026, and after-sales support for them has ended. This document is kept as a record; aiqq.io now provides the Q站 shop service under its Terms of Service and Privacy Policy." : "aiqq.io 已于 2026 年 11 月 4 日结束零售、合作伙伴和推广员计划，相关售后也已结束。这份文书只作留存；现在 aiqq.io 提供 Q站 开店服务，适用《服务条款》和《隐私政策》。")
  : "");

/** The legal page a URL asks for: /legal/terms or #/legal/terms. */
export function legalRoute(): LegalDoc | null {
  // the hash wins: the links between legal pages are #/legal/… even on a /legal/terms page
  const m = window.location.hash.match(/^#\/legal\/([a-z]+)/) ?? window.location.pathname.match(/^\/legal\/([a-z]+)\/?$/);
  const doc = m?.[1] as LegalDoc | undefined;
  return doc && LEGAL_DOCS.includes(doc) ? doc : null;
}

// ---- a small Markdown renderer for these texts: headings, paragraphs, lists, tables, bold, links, rules ----
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] != null) out.push(<strong key={`${key}-${i++}`}>{m[1]}</strong>);
    else {
      const href = /^(https?:\/\/|\/|#|mailto:)/i.test(m[3]!) ? m[3]! : "#";
      out.push(<a key={`${key}-${i++}`} href={href} className="underline" style={{ color: "var(--xp-gold-hi)" }}>{m[2]}</a>);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
export function MarkdownLite({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0, k = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const level = h[1]!.length;
      const cls = level <= 2 ? "mt-8 text-[20px]" : level === 3 ? "mt-6 text-[16px]" : "mt-4 text-[14px]";
      blocks.push(<p key={k++} role="heading" aria-level={level} className={`font-display font-black ${cls}`}>{inline(h[2]!, `h${k}`)}</p>);
      i++; continue;
    }
    if (/^---+\s*$/.test(line)) { blocks.push(<hr key={k++} className="my-6 border-white/10" />); i++; continue; }
    if (/^\s*\|/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i]!)) {
        const cells = lines[i]!.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      blocks.push(
        <div key={k++} className="my-3 overflow-x-auto"><table className="w-full border-collapse text-[13px]"><tbody>
          {rows.map((r, ri) => <tr key={ri}>{r.map((c, ci) => ri === 0 ? <th key={ci} className="border border-white/10 px-2 py-1.5 text-left font-black">{inline(c, `t${k}${ri}${ci}`)}</th> : <td key={ci} className="border border-white/10 px-2 py-1.5 align-top">{inline(c, `t${k}${ri}${ci}`)}</td>)}</tr>)}
        </tbody></table></div>,
      );
      continue;
    }
    if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i]!)) { items.push(lines[i]!.replace(/^\s*([-*]|\d+[.)])\s+/, "")); i++; }
      const List = ordered ? "ol" : "ul";
      blocks.push(<List key={k++} className={`my-2 space-y-1 pl-5 ${ordered ? "list-decimal" : "list-disc"}`}>{items.map((it, ii) => <li key={ii}>{inline(it, `l${k}${ii}`)}</li>)}</List>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,4}\s|---+\s*$|\s*\||\s*([-*]|\d+[.)])\s)/.test(lines[i]!)) { para.push(lines[i]!); i++; }
    blocks.push(<p key={k++} className="my-2">{inline(para.join(" "), `p${k}`)}</p>);
  }
  return <>{blocks}</>;
}

/** One language's section of a bilingual legal file, without the drafting note at the top. */
export function legalSection(md: string, lang: Lang): { header: string; body: string } {
  const text = md.replace(/\r\n/g, "\n");
  const zhAt = text.indexOf("\n## 中文版");
  const enAt = text.indexOf("\n## English Version");
  // the header: the title, effective date and operator lines, minus the "> 草案" quote block
  const header = text.slice(0, zhAt > 0 ? zhAt : text.length).split("\n").filter((l) => !l.startsWith(">") && !/^#\s/.test(l) && !/^---+\s*$/.test(l)).join("\n").trim();
  let body = text;
  if (zhAt > 0 && enAt > zhAt) body = lang === "en" ? text.slice(enAt).replace(/^\n## English Version\s*\n/, "") : text.slice(zhAt, enAt).replace(/^\n## 中文版\s*\n/, "");
  return { header, body: body.replace(/\n---+\s*$/, "").trim() };
}

type LegalHistory = { version: number; effectiveDate: string; publishedAt: number; state: string };
type LegalLoaded = { version: number; effectiveDate: string; publishedAt: number; state: string; bodyZh: string; bodyEn: string; history: LegalHistory[] };
const dateOf = (ts: number) => (ts > 0 ? new Date(ts + 8 * 3600_000).toISOString().slice(0, 10) : "");

export function LegalPage({ doc, lang, onLang, onBack }: { doc: LegalDoc; lang: Lang; onLang: (l: Lang) => void; onBack: () => void }) {
  const [version, setVersion] = useState(legalVersionParam);
  const [loaded, setLoaded] = useState<LegalLoaded | null>(null);
  const [md, setMd] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const onRoute = () => setVersion(legalVersionParam());
    window.addEventListener("hashchange", onRoute);
    window.addEventListener("popstate", onRoute);
    return () => { window.removeEventListener("hashchange", onRoute); window.removeEventListener("popstate", onRoute); };
  }, []);
  useEffect(() => {
    let alive = true;
    setLoaded(null); setMd(null); setFailed(false);
    const fromFile = () => fetch(`/legal/${doc}.md`, { cache: "no-cache" }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status))))).then((t) => { if (alive) setMd(t); }).catch(() => { if (alive) setFailed(true); });
    api.getLegalDocument({ doc, version }).then((r) => {
      if (!alive) return;
      if (r?.ok) setLoaded(r as LegalLoaded); else void fromFile();
    }).catch(() => { if (alive) void fromFile(); });
    return () => { alive = false; };
  }, [doc, version]);
  useEffect(() => { document.title = `${legalTitle(doc, lang)} · ${siteHost()}`; }, [doc, lang]);
  const part = loaded ? { header: "", body: lang === "en" ? loaded.bodyEn : loaded.bodyZh } : md ? legalSection(md, lang) : null;
  const en = lang === "en";
  const stateNote = loaded && loaded.state !== "current" ? (loaded.state === "pending" ? (en ? `This version takes effect on ${loaded.effectiveDate}.` : `这一版将于 ${loaded.effectiveDate} 生效。`) : (en ? "This is an earlier version, no longer in force." : "这是以前的版本，已不再适用。")) : "";
  return (
    <div className="min-h-screen px-4 pb-16 pt-6 sm:px-6" style={{ background: "var(--xp-bg, #050506)", color: "var(--xp-text, #f2f2f3)" }}>
      <div className="mx-auto w-full max-w-[720px]">
        <div className="flex items-center justify-between gap-3">
          <button type="button" onClick={onBack} className="text-[13px] font-bold underline" style={{ color: "var(--xp-gold-hi)" }}>{isHostedShop() ? (lang === "en" ? "← Back to shop" : "← 返回商店") : (lang === "en" ? "← Back to home" : "← 返回首页")}</button>
          <button type="button" onClick={() => onLang(lang === "en" ? "zh" : "en")} className="rounded-full border border-white/20 px-3 py-1.5 text-[12px] font-bold">{lang === "en" ? "切换到中文" : "Switch to English"}</button>
        </div>
        <h1 className="font-display mt-6 text-[28px] font-black leading-tight">{legalTitle(doc, lang)}</h1>
        {loaded ? (
          <p className="mt-1 text-[12.5px] opacity-60">{en
            ? `Version v${loaded.version} · Effective ${loaded.effectiveDate} · Last updated ${dateOf(loaded.publishedAt)}`
            : `版本 v${loaded.version} · 生效日期 ${loaded.effectiveDate} · 上次更新 ${dateOf(loaded.publishedAt)}`}</p>
        ) : null}
        {retiredNote(doc, en) ? <p role="note" className="mt-3 rounded-[12px] border border-white/20 bg-white/[0.06] px-3 py-2 text-[12.5px]">{retiredNote(doc, en)}</p> : null}
        {stateNote ? <p role="note" className="mt-3 rounded-[12px] border border-[#e3c766]/40 bg-[#e3c766]/10 px-3 py-2 text-[12.5px]">{stateNote} <a href={`#/legal/${doc}`} className="underline" style={{ color: "var(--xp-gold-hi)" }}>{en ? "See the current version" : "看现行版本"}</a></p> : null}
        {failed ? <p className="mt-6 text-[14px]">{lang === "en" ? "This page could not be loaded. Please try again later." : "页面加载失败，请稍后再试。"}</p> : null}
        {!md && !loaded && !failed ? <p className="mt-6 text-[13px] opacity-60">{lang === "en" ? "Loading…" : "加载中…"}</p> : null}
        {part ? (
          <article className="mt-4 text-[14px] leading-relaxed">
            {part.header ? <div className="rounded-[14px] border border-white/10 bg-white/[0.04] px-4 py-2 text-[13px]"><MarkdownLite text={part.header} /></div> : null}
            <MarkdownLite text={part.body} />
          </article>
        ) : null}
        {loaded && loaded.history.length > 1 ? (
          <section className="mt-10 border-t border-white/10 pt-4 text-[12.5px]" aria-label={en ? "Version history" : "历史版本"}>
            <p className="font-black">{en ? "Version history" : "历史版本"}</p>
            <ul className="mt-2 space-y-1">
              {loaded.history.map((h) => (
                <li key={h.version}>
                  {h.version === loaded.version ? <span className="font-bold">v{h.version}</span> : <a href={`#/legal/${doc}?v=${h.version}`} className="underline" style={{ color: "var(--xp-gold-hi)" }}>v{h.version}</a>}
                  <span className="opacity-70">{" · "}{en ? `effective ${h.effectiveDate}` : `生效 ${h.effectiveDate}`}{h.state === "current" ? (en ? " · current" : " · 现行") : h.state === "pending" ? (en ? " · upcoming" : " · 待生效") : ""}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <nav className="mt-10 flex flex-wrap gap-x-4 gap-y-2 border-t border-white/10 pt-4 text-[12.5px]" aria-label={lang === "en" ? "Legal" : "法律文书"}>
          {listedDocs().map((d) => <a key={d} href={`#/legal/${d}`} className="underline opacity-80">{legalTitle(d, lang)}</a>)}
        </nav>
      </div>
    </div>
  );
}

/** 「北京时间 14:00-02:00」 → "14:00-02:00 Beijing time, UTC+8" (the setting is written in Chinese). */
function hoursEn(hours: string): string {
  const m = hours.match(/(\d{1,2}:\d{2})\s*[-–~至到]\s*(\d{1,2}:\d{2})/);
  return m ? `${m[1]}-${m[2]} Beijing time, UTC+8` : /[一-鿿]/.test(hours) ? "14:00-02:00 Beijing time, UTC+8" : hours;
}

/** Footer company line (06-页脚公司信息): main site, or an agent's store (no referral link there). */
export function LegalFooter({ settings, lang, agentName, agentContact }: { settings: Record<string, string>; lang: Lang; agentName?: string | null; agentContact?: string | null }) {
  // a hosted shop is the owner's: only what the owner filled in (店铺资料), never aiqq.io's company or address, and one
  // last line from BuiltWith (「由 Q站 搭建」 in a 单店版)
  const hosted = isHostedShop();
  const own = (k: string) => (settings[k] ?? "").trim();
  // aiqq.io: the settings (店铺资料), else Q站's operator since 2026-11-19 (a UK sole trader, QzhanHome COMPANY)
  const company = own("company_legal_name") || (hosted ? "" : "示例经营者（以「Q站」名义经营的英国个人经营者）");
  const address = own("company_address") || (hosted ? "" : "1 Example Street, Example Town EX1 1AA, United Kingdom");
  const email = own("support_email") || (hosted ? own("contact_email") : "");
  const hours = own("support_hours");
  const year = settings["copyright_year"] || "2026";
  const holder = company || siteName();
  // aiqq.io may name a technical provider (店铺资料 › 技术服务方); a hosted shop always says Q站
  const provider = hosted ? "" : own("tech_provider_name");
  // 店面跟着套餐走 (2026-11-10): a shop whose plan has no 推广员 (getStorefront settings.shop_off) does not link its 推广员协议
  const noReferral = (settings["shop_off"] ?? "").split(",").includes("referral");
  const docs: LegalDoc[] = agentName ? ["terms", "privacy", "refund"] : hosted ? ["terms", "privacy", "refund", ...(noReferral ? [] : ["referral" as const])] : ["terms", "privacy"];
  const en = lang === "en";
  return (
    <footer className="mt-8 px-1 pb-4 text-center text-[11px] leading-relaxed opacity-70">
      <p className="flex flex-wrap justify-center gap-x-3 gap-y-1">{docs.map((d) => <a key={d} href={`#/legal/${d}`} className="underline">{legalTitle(d, lang)}</a>)}{!agentName && hosted && settings["referral_enabled"] === "1" ? <a href="#/promoter/join" className="underline">{en ? "Become a referrer" : "成为推广员"}</a> : null}{email ? <a href={`mailto:${email}`} className="underline">{en ? "Contact" : "联系我们"}</a> : !hosted && !agentName ? <a href="https://github.com/sanqian30006688/qzhan/issues" target="_blank" rel="noreferrer" className="underline">{en ? "Contact (the project page)" : "联系我们（项目主页）"}</a> : null}{!agentName && hosted ? <HomeScreenLink settings={settings} lang={lang} /> : null}{reportUrl() ? <a href={reportUrl()} target="_blank" rel="noreferrer" className="underline">{en ? "Report" : "举报"}</a> : null}</p>
      {agentName ? (
        <>
          <p className="mt-2">{en ? `This store is run by ${agentName}. Products are supplied and delivered by ${holder}.` : `本站由 ${agentName} 经营，商品由 ${holder} 提供和交付。`}</p>
          {agentContact || email ? <p>{en ? "Support: " : "售后："}{agentContact ? `${agentContact}${email ? ` ${en ? "or" : "或"} ` : ""}` : ""}{email}</p> : null}
        </>
      ) : (
        <>
          {company ? <p className="mt-2">{en ? `${siteHost()} is operated by ${company}` : `${siteHost()} 由 ${company} 运营`}</p> : null}
          {address ? <p>{en ? "Address: " : "地址："}{address}</p> : null}
          {email ? <p>{en ? `Support: ${email}${hours ? ` (${hoursEn(hours)})` : ""}` : `客服邮箱：${email}${hours ? `（${hours}）` : ""}`}</p> : null}
          <p>{en ? "Not affiliated with OpenAI, Anthropic or other third-party brands; trademarks belong to their owners." : "本站与 OpenAI、Anthropic 等第三方品牌无隶属关系，相关商标归其权利人所有。"}</p>
        </>
      )}
      <p className="mt-1">© {year} {holder}{agentName ? "" : en ? ". All rights reserved." : "。保留所有权利。"}</p>
      {hosted ? <p><BuiltWith lang={lang} className={isSelfHosted() ? "underline" : undefined} /></p> : provider ? <p>{en ? `Technical service: ${provider}` : `技术服务：${provider}`}</p> : null}
    </footer>
  );
}

/** The 我已阅读并同意 line above every pay button (off by default). */
export function LegalConsent({ checked, onChange, lang, usdt }: { checked: boolean; onChange: (v: boolean) => void; lang: Lang; usdt?: boolean }) {
  const link = (d: LegalDoc) => <a href={`#/legal/${d}`} target="_blank" rel="noopener" className="underline" onClick={(e) => e.stopPropagation()}>{lang === "en" ? legalTitle(d, lang) : `《${legalTitle(d, lang)}》`}</a>;
  return (
    <div className="xp-legal-consent">
      <label className="flex items-start gap-2 text-[12.5px] font-semibold leading-relaxed">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 flex-none accent-[#b8860b]" />
        {lang === "en"
          ? <span>I have read and agree to the {link("terms")}, {link("refund")} and {link("privacy")}, and I understand that digital goods cannot be returned without reason once delivered.</span>
          : <span>我已阅读并同意{link("terms")}{link("refund")}{link("privacy")}，并理解数字商品交付后不支持无理由退款。</span>}
      </label>
      {usdt ? <p className="mt-1 pl-6 text-[11.5px] opacity-75">{tz("请使用页面显示的网络和金额一次转账，转错网络或地址无法找回。")}</p> : null}
    </div>
  );
}

/**
 * Partner portal (agent / wholesaler): accept 《合作分站协议》 the first time, and again after a major change
 * (清单第 4 项). Until then an agent's portal is view-only (the server refuses changes); 「先看看」 closes the box
 * and leaves a banner to come back to it.
 */
export function PartnerLegalPrompt({ keyArgs, lang }: { keyArgs: { secretKey: string } | { wholesalerKey: string }; lang: Lang }) {
  type Status = { needs: boolean; why: string; version: number; effectiveDate: string; changeNote: string; viewOnly: boolean };
  const [st, setSt] = useState<Status | null>(null);
  const [open, setOpen] = useState(true);
  const [ticked, setTicked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const keyValue = "secretKey" in keyArgs ? keyArgs.secretKey : keyArgs.wholesalerKey;
  const en = lang === "en";
  useEffect(() => {
    let alive = true;
    if (!keyValue) return;
    api.partnerLegalStatus(keyArgs).then((r) => { if (alive && r?.ok) setSt(r); }).catch(() => { /* no box when the status cannot be read */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyValue]);
  if (!st?.needs) return null;
  const title = en ? "Partner Sub-site Agreement" : "《合作分站协议》";
  const accept = async () => {
    if (!ticked) { setMsg(en ? "Please tick the box first." : "请先勾选同意。"); return; }
    setBusy(true); setMsg("");
    try {
      const r = await api.partnerAcceptLegal({ ...keyArgs, version: st.version });
      if (r.ok) { setSt({ ...st, needs: false }); return; }
      setMsg(r.reason.startsWith("legal_outdated") ? (en ? "The agreement was just updated. Please reload the page." : "协议刚更新了，请刷新页面再看一次。") : (en ? "That did not work, please try again." : "没有成功，请稍后再试。"));
    } catch { setMsg(en ? "Network error, please try again." : "网络错误，请稍后再试。"); } finally { setBusy(false); }
  };
  const lead = st.why === "major"
    ? (en ? `The ${title} has a major update (v${st.version}, effective ${st.effectiveDate}). Please read it and accept it again.` : `${title}有重大更新（v${st.version}，${st.effectiveDate} 生效），请阅读后重新确认同意。`)
    : (en ? `Before you use the partner portal, please read and accept the ${title} (v${st.version}).` : `使用合作伙伴后台之前，请先阅读并同意${title}（v${st.version}）。`);
  const limit = st.viewOnly ? (en ? "Until you accept, the portal is view-only: prices, store details, sub-partners and settlement confirmation are paused." : "同意之前后台只能查看：改价、店铺资料、二级合作伙伴和结算确认都暂停。") : "";
  if (!open) {
    return (
      <div role="status" className="rounded-[18px] border-2 border-[#e6d29a] bg-[#fdf8ea] p-3 text-[12.5px] font-semibold leading-relaxed text-[#6b5518]">
        {en ? `You have not accepted the latest ${title} yet.` : `你还没有同意最新的${title}。`}{limit ? ` ${limit}` : ""}
        <button type="button" onClick={() => setOpen(true)} className="ml-2 underline">{en ? "Read and accept" : "去阅读并同意"}</button>
      </div>
    );
  }
  return (
    <div className="fixed inset-0 z-[150] flex items-end justify-center p-3 sm:items-center" style={{ background: "rgba(0,0,0,0.55)" }} role="dialog" aria-modal="true" aria-labelledby="partner-legal-title">
      <div className="w-full max-w-[420px] rounded-[24px] border-2 border-black bg-white p-5 text-black">
        <h2 id="partner-legal-title" className="font-display text-[18px] font-black">{st.why === "major" ? (en ? "Agreement updated" : "协议有重大更新") : (en ? "Partner agreement" : "合作协议")}</h2>
        <p className="mt-2 text-[13px] leading-relaxed">{lead}</p>
        {st.why === "major" && st.changeNote ? <p className="mt-2 rounded-[12px] bg-[#f7f9fc] p-2.5 text-[12.5px] leading-relaxed">{en ? "What changed: " : "变更说明："}{st.changeNote}</p> : null}
        {limit ? <p className="mt-2 text-[12px] leading-relaxed text-[#6b7690]">{limit}</p> : null}
        <a href="#/legal/agent" target="_blank" rel="noopener" className="mt-3 inline-block text-[13px] font-bold underline" style={{ color: "#0b5fa5" }}>{en ? `Read the ${title}` : `阅读${title}`}</a>
        <label className="mt-3 flex items-start gap-2 text-[12.5px] font-semibold leading-relaxed">
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} className="mt-0.5 h-4 w-4 flex-none" />
          <span>{en ? `I have read and agree to the ${title} (v${st.version}).` : `我已阅读并同意${title}（v${st.version}）。`}</span>
        </label>
        {msg ? <p role="alert" className="mt-2 text-[12.5px] font-semibold text-[#b91c1c]">{msg}</p> : null}
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={() => setOpen(false)} className="jelly-press flex-1 rounded-full border-2 border-[#dde4ef] py-3 text-[13px] font-black">{en ? "Just look for now" : "先看看"}</button>
          <button type="button" disabled={busy} onClick={() => void accept()} className="jelly-press flex-[2] rounded-full border-2 border-black bg-black py-3 text-[13px] font-black text-white disabled:opacity-50">{busy ? (en ? "Saving…" : "正在提交…") : (en ? "Agree and continue" : "同意并继续")}</button>
        </div>
      </div>
    </div>
  );
}
