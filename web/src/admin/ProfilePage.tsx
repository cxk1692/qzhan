// 店铺资料（后台重整第 6 步，2026-11-02；交接清单「店铺资料一页」）：店名、Logo、客服邮箱和时间、时区、公司信息在一页。
// 2026-12-09：这是开张路线的第 1 步，一进来只有两节：① 你的店叫什么 ② 顾客有问题怎么找你
// （客服邮箱 + Telegram、微信这些联系方式，Admin.tsx 的「客服联系方式」列表放在这一节里），Logo、客服时间、时区、公司信息收进「更多设置」。
// 保存还是 adminSaveCompanyInfo（只有所有者能改），时区是 site_timezone（首页简报、经营日报、结算都按它分天）。
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { syncSiteName } from "../brand";
import { isHostedShop, isSelfHosted } from "../brand";
import type { AdminPage } from "../adminPages";
import { Button, NumSection, PageLead, Panel, Skeleton } from "./ui";
import { HmdListingCard } from "./HmdListingCard"; // 让货名单收录
import { SiteAddressCard } from "./SiteAddressCard"; // 网址：店主自己换前缀 (2026-11-03)

const plain = (reason: string) => reason.replace(/^[a-z_]+:\s*/, "");
const NAME = { key: "site_name", label: "店名", hint: "显示在网页最上面、后台左上角和发给顾客的邮件里", placeholder: "例如 小周的数字铺" } as const;
const MAIL = { key: "support_email", label: "客服邮箱", hint: "会写在店铺页脚和发给顾客的邮件里。没有邮箱可以空着，在下面加 Telegram 或微信", placeholder: "例如 kefu@example.com" } as const;
/** behind 「更多设置」 */
const SITE_MORE = [
  { key: "site_logo_url", label: "店铺图标（Logo）的图片地址", hint: "https:// 开头的图片地址；空着就用默认图标。换了以后，到「外观 › 手机主屏幕」把它做成手机桌面图标" },
  { key: "support_hours", label: "客服时间", hint: "例如：北京时间 10:00-22:00" },
] as const;
const SITE = [NAME, MAIL, ...SITE_MORE] as const;
const COMPANY = [
  { key: "company_legal_name", label: "公司名", hint: "页脚和邮件最后一行，法律文书里也用；不填就写店名" },
  { key: "company_address", label: "公司地址", hint: "英文标准格式" },
  { key: "privacy_email", label: "隐私邮箱", hint: "隐私政策里的联系邮箱，可以和客服邮箱一样" },
  { key: "copyright_year", label: "版权年份", hint: "例如 2026 或 2026-2027" },
] as const;
const ZONES: [string, string][] = [
  ["Asia/Shanghai", "北京时间（中国大陆）"], ["Asia/Hong_Kong", "香港"], ["Asia/Taipei", "台北"], ["Asia/Singapore", "新加坡"],
  ["Asia/Kuala_Lumpur", "吉隆坡"], ["Asia/Manila", "马尼拉"], ["Asia/Bangkok", "曼谷"], ["Asia/Jakarta", "雅加达"],
  ["Asia/Tokyo", "东京"], ["Asia/Seoul", "首尔"], ["Australia/Sydney", "悉尼"], ["Europe/London", "伦敦"], ["America/Los_Angeles", "洛杉矶"], ["UTC", "UTC"],
];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ProfilePage({ onGo, contacts }: {
  onGo: (page: AdminPage) => void;
  /** the list of other contact methods (Telegram, 微信…) and its form, drawn by Admin.tsx; shown inside 「顾客有问题怎么找你」 */
  contacts?: ReactNode;
}) {
  const qc = useQueryClient();
  const ov = useQuery({ queryKey: ["adminLegalOverview"], queryFn: () => api.adminLegalOverview({}) });
  const st = useQuery({ queryKey: ["admin-paysettings"], queryFn: () => api.adminGetPaymentSettings({}) });
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  if (ov.isPending || st.isPending) return <Panel><Skeleton lines={5} tall /></Panel>;
  if (!ov.data?.ok) return <Panel><p className="adm-prod-muted">{ov.data?.reason?.startsWith("owner_only") ? "店铺资料只有店主（所有者）能改。" : `读不到：${plain(ov.data?.reason ?? "请刷新")}`}</p></Panel>;
  const saved: Record<string, string> = { ...(ov.data.company as Record<string, string>), site_timezone: st.data?.settings?.site_timezone || "Asia/Shanghai" };
  const v = draft ?? saved;
  const set = (key: string, value: string) => setDraft({ ...v, [key]: value });

  const save = async () => {
    for (const k of ["support_email", "privacy_email"]) if (v[k]?.trim() && !EMAIL.test(v[k]!.trim())) { setMsg({ ok: false, text: "邮箱要像 name@example.com 这样" }); return; }
    if (v.copyright_year?.trim() && !/^\d{4}(-\d{4})?$/.test(v.copyright_year.trim())) { setMsg({ ok: false, text: "版权年份写成 2026 或 2026-2027" }); return; }
    if (!v.site_name?.trim()) { setMsg({ ok: false, text: "店名不能空着" }); return; }
    setBusy(true); setMsg(null);
    try {
      // a field left empty is not sent (the server keeps it as it is); the shop's name can be saved before the company is
      const args: Record<string, string> = { site_name: v.site_name.trim(), site_logo_url: (v.site_logo_url ?? "").trim() };
      for (const f of [...SITE, ...COMPANY]) if (f.key !== "site_name" && f.key !== "site_logo_url" && v[f.key]?.trim()) args[f.key] = v[f.key]!.trim();
      if (v.tech_provider_name !== undefined) args.tech_provider_name = v.tech_provider_name.trim();
      const r = await api.adminSaveCompanyInfo(args as Parameters<typeof api.adminSaveCompanyInfo>[0]);
      if (!r.ok) { setMsg({ ok: false, text: plain(r.reason) }); return; }
      syncSiteName(v.site_name);
      if (v.site_timezone !== saved.site_timezone) {
        const t = await api.adminUpdateSetting({ key: "site_timezone", value: v.site_timezone! });
        if (!t.ok) { setMsg({ ok: false, text: `时区没改成：${plain(t.reason)}` }); return; }
      }
      setDraft(null);
      setMsg({ ok: true, text: "已保存，店铺页面和邮件马上用新的资料。" });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error && e.message === "invalid_input" ? "有一项格式不对：店铺图标的图片地址要 https:// 开头，邮箱要像 name@example.com" : e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
      for (const k of ["adminLegalOverview", "admin-paysettings", "storefront", "admin-brief"]) void qc.invalidateQueries({ queryKey: [k] });
    }
  };

  const field = (f: { key: string; label: string; hint: string; placeholder?: string }) => (
    <label key={f.key} className="adm-field"><span>{f.label}</span><input className="adm-input" value={v[f.key] ?? ""} placeholder={f.placeholder} onChange={(e) => set(f.key, e.target.value)} /><small className="adm-prod-muted">{f.hint}</small></label>
  );
  const moreFilled = [...SITE_MORE, ...COMPANY].filter((f) => saved[f.key]?.trim()).length;
  return (
    <div className="adm-prod adm-ui adm-profile">
      <PageLead title="店铺资料">先填店名，再留一种顾客能找到你的联系方式，这一页就算完成。别的都可以以后再改。</PageLead>
      <NumSection n={1} title="你的店叫什么" note="必填">
        <div className="adm-profile-one">{field(NAME)}</div>
      </NumSection>
      <NumSection n={2} title="顾客有问题怎么找你" note="邮箱、Telegram、微信，留一种就行">
        <div className="adm-profile-one">{field(MAIL)}</div>
        {contacts ? <div className="adm-prod-sub adm-profile-contacts"><h3>Telegram、微信、QQ <small>想让顾客用这些找你，就加在这里；加了马上显示在店里</small></h3>{contacts}</div> : null}
      </NumSection>
      {/* 换网址 asks Q站's 总控台 (qqai.app addresses); a 单店版 owner points their own domain at their own server */}
      {isSelfHosted() ? <HmdListingCard /> : <SiteAddressCard />}
      <Panel>
        <details className="adm-moreset adm-prod-moreset">
          <summary>更多设置：店铺图标、客服时间、时区、公司信息 <small>{moreFilled ? `填了 ${moreFilled} 项` : "都可以以后再弄"}</small></summary>
          <div className="adm-moreset-body">
            <div className="adm-prod-grid">
              {SITE_MORE.map(field)}
              <label className="adm-field"><span>时区</span>
                <select className="adm-input" value={v.site_timezone ?? "Asia/Shanghai"} onChange={(e) => set("site_timezone", e.target.value)}>
                  {ZONES.map(([z, name]) => <option key={z} value={z}>{name}</option>)}
                  {ZONES.some(([z]) => z === v.site_timezone) ? null : <option value={v.site_timezone}>{v.site_timezone}</option>}
                </select>
                <small className="adm-prod-muted">首页的「今天」、经营日报几点发，都按这个时区算</small>
              </label>
            </div>
            <div className="adm-prod-sub">
              <h3>公司信息 <small>没有公司可以全部空着</small></h3>
              <div className="adm-prod-grid">{COMPANY.map(field)}</div>
            </div>
            {isHostedShop()
              ? <p className="adm-prod-muted">页脚最后一行固定是「{isSelfHosted() ? "由 Q站 搭建" : "Q站提供技术服务支持"}」。公司名、地址、客服邮箱只显示你填了的，服务条款和隐私政策里也用你填的。</p>
              : <div className="adm-prod-grid">{field({ key: "tech_provider_name", label: "技术服务方", hint: "页脚最后一行「技术服务：…」，不需要就留空" })}</div>}
            <p className="adm-prod-muted">店铺页面上的其他文字在<Button kind="text" size="sm" onClick={() => onGo("terms")}>网站文字</Button>，服务条款、隐私和退款政策在<Button kind="text" size="sm" onClick={() => onGo("legal")}>法律文书</Button>。</p>
          </div>
        </details>
      </Panel>
      {msg ? <p role={msg.ok ? "status" : "alert"} className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null}
      <div className="adm-prod-actions">
        <span className="adm-prod-actions-note">{draft ? "改了还没保存，点「保存」才算数" : ""}</span>
        {draft ? <Button kind="outline" onClick={() => { setDraft(null); setMsg(null); }}>不改了</Button> : null}
        <Button kind="primary" disabled={busy || !draft} onClick={() => void save()}>{busy ? "正在保存…" : "保存"}</Button>
      </div>
    </div>
  );
}
