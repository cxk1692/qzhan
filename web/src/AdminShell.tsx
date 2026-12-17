import { taskMatches } from "./adminPages";
// 后台外壳（后台重整第 2 步，2026-11-02，交接清单「新外壳和菜单」；样图 admin-rework/后台重整方案.html）。
// 曜石黑为默认，系统是浅色模式时自动换瓷白；店主也可以在菜单底部手动选「跟随系统 / 曜石黑 / 瓷白」（只存在这台设备上）。
// 电脑（1024 以上）：左边菜单 + 顶栏（组名、页面标签）；手机：底部 首页 / 商品 / 收款 / 订单 / 我的，「我的」是各组 + 搜索 + 外观 + 退出。
// 2026-12-09：托管店的菜单是短的：首页 · 商品 · 进货 · 收款 · 订单 · 店铺，
// 其余都在「更多功能」一页里（adminPages.ts shortGroups / moreSections）；一组里不常用的页收在标签最后的「更多」后面。
// aiqq.io 自己的后台照旧是全部各组（多「开卡充值」「高级」）。
// 样式都在 theme.css 的 `.adm-*` 段里；菜单和页面的说明来自页面登记表 adminPages.ts。
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { isHostedShop, isSelfHosted, siteName, subscribeSiteName } from "./brand";
import { guideUrl } from "./QzhanGuide"; // 店主手册 (2026-11-05)
// the pages and who sees them: adminPages.ts (后台重整第 1 步)
import { ADMIN_GROUPS, hiddenInGroup, isMorePage, shortGroups, subTabsOf, type AdminGroupKey, type AdminPage } from "./adminPages";
import { TipLayer } from "./AdminTips"; // 按钮和菜单的提示
import { DialogHost } from "./admin/dialogs"; // 后台自己的确认框（替掉浏览器弹窗）
export type { AdminGroupKey, AdminPage };

type PageMeta = { key: AdminPage; label: string; desc: string; soon?: boolean; navHidden?: boolean; parent?: string; subLabel?: string; group: (typeof ADMIN_GROUPS)[number] };

const PAGE_INDEX: Record<string, PageMeta> = {};
for (const group of ADMIN_GROUPS) for (const page of group.pages) PAGE_INDEX[page.key] = { ...page, group };

export function adminPageMeta(page: AdminPage): PageMeta {
  return PAGE_INDEX[page] ?? (PAGE_INDEX.dashboard as PageMeta);
}
export function isAdminPage(value: string | null | undefined): value is AdminPage {
  return !!value && value in PAGE_INDEX;
}

// 一套线性图标（样图里的 symbol），不用 emoji
const ICON_PATHS: Record<string, ReactNode> = {
  home: <path d="M3 9.5 10 4l7 5.5V16a1 1 0 0 1-1 1h-3.5v-4.5h-5V17H4a1 1 0 0 1-1-1z" />,
  order: <><rect x="4" y="3" width="12" height="14" rx="2" /><path d="M7 7.5h6M7 10.5h6M7 13.5h3.5" /></>,
  box: <path d="M3.5 6.5 10 3l6.5 3.5v7L10 17l-6.5-3.5z M3.5 6.5 10 10l6.5-3.5 M10 10v7" />,
  pay: <><rect x="2.5" y="5" width="15" height="11" rx="2" /><path d="M2.5 8.5h15" /></>,
  mega: <><path d="M4 8v4h2.5L13 15.5v-11L6.5 8z" /><path d="M15.5 8a3 3 0 0 1 0 4" /></>,
  people: <><circle cx="7.5" cy="7" r="2.6" /><circle cx="14" cy="8" r="2" /><path d="M2.8 16c.6-2.6 2.4-4 4.7-4s4.1 1.4 4.7 4M12.5 12.3c2.2-.4 3.9.8 4.6 3.2" /></>,
  shop: <path d="M3.5 8.5V16a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V8.5M2.5 8.5 4 3.5h12l1.5 5c0 1.2-1 2-2.2 2s-2.3-.8-2.3-2c0 1.2-1 2-2.4 2-1.3 0-2.4-.8-2.4-2 0 1.2-1 2-2.3 2s-2.4-.8-2.4-2z" />,
  shield: <><path d="M10 2.8 16 5v4.6c0 3.6-2.5 6.3-6 7.6-3.5-1.3-6-4-6-7.6V5z" /><path d="m7.4 10 1.8 1.8 3.4-3.6" /></>,
  user: <><circle cx="10" cy="7" r="3" /><path d="M4 17c.8-3 3-4.6 6-4.6s5.2 1.6 6 4.6" /></>,
  card: <><rect x="2.5" y="5" width="15" height="10" rx="2" /><path d="M2.5 8.5h15M5.5 12h3" /></>,
  bolt: <path d="M11 2.5 4.5 11H10l-1 6.5L15.5 9H10z" />,
  truck: <><path d="M2.5 5.5h9v8h-9zM11.5 8.5h3.2l2.8 2.8v2.2h-6" /><circle cx="5.8" cy="15" r="1.5" /><circle cx="14.2" cy="15" r="1.5" /></>,
  grid: <><rect x="3.5" y="3.5" width="5" height="5" rx="1.2" /><rect x="11.5" y="3.5" width="5" height="5" rx="1.2" /><rect x="3.5" y="11.5" width="5" height="5" rx="1.2" /><rect x="11.5" y="11.5" width="5" height="5" rx="1.2" /></>,
  search: <><circle cx="9" cy="9" r="5.5" /><path d="m13.5 13.5 3.5 3.5" /></>,
  out: <path d="M11 4h4a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-4M8 13.5 4.5 10 8 6.5M4.5 10H13" />,
};
export function AdmIcon({ name, className }: { name: string; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" className={className ?? "adm-ic"} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      {ICON_PATHS[name] ?? ICON_PATHS.box}
    </svg>
  );
}

// 外观：跟随系统（默认）/ 曜石黑 / 瓷白，存在这台设备上
export type AdminLook = "system" | "obsidian" | "porcelain";
const LOOK_KEY = "sa-admin-look";
const LOOKS: { key: AdminLook; label: string; tip: string }[] = [
  { key: "system", label: "跟随系统", tip: "电脑或手机是深色就用曜石黑，浅色就用瓷白" },
  { key: "obsidian", label: "曜石黑", tip: "一直用深色" },
  { key: "porcelain", label: "瓷白", tip: "一直用浅色" },
];
function readLook(): AdminLook {
  try {
    const v = window.localStorage.getItem(LOOK_KEY);
    return v === "obsidian" || v === "porcelain" ? v : "system";
  } catch {
    return "system";
  }
}

// 手机底栏：首页 / 商品 / 收款 / 订单 + 我的（和左边菜单一个顺序）
const PHONE_BAR: { group: AdminGroupKey; label: string }[] = [
  { group: "home", label: "首页" },
  { group: "products", label: "商品" },
  { group: "pay", label: "收款" },
  { group: "orders", label: "订单" },
];

// 「更多」: the groups whose extra tabs the owner opened, kept on this device
const TABS_KEY = "sa-admin-more-tabs";
function readExpanded(): ReadonlySet<string> {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(TABS_KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export type AdminBadges = Partial<Record<AdminPage, number>>;
type ShellPage = { key: AdminPage; label: string; desc: string; soon?: boolean; navHidden?: boolean; parent?: string; subLabel?: string; more?: boolean };
type ShellGroup = { key: AdminGroupKey; title: string; icon: string; more?: boolean; pages: readonly ShellPage[] };

export function AdminShell({ page, onNavigate, badges, user, onLogout, allowedPages, upgradeTo, planLine, feeCard, children }: {
  page: AdminPage;
  onNavigate: (page: AdminPage) => void;
  badges: AdminBadges;
  user: { name: string; role: string; scopeCount: number };
  onLogout: () => void;
  // the pages this viewer may open (adminPages.ts visiblePages: hosted or not, plan, AI operator key); empty groups are hidden
  allowedPages: ReadonlySet<AdminPage>;
  /** 「升级到 X 版」 at the foot of the menu (a hosted shop below 旗舰版) */
  upgradeTo?: string;
  /** under the shop's name: 「专业版 · 到期 12-02」 (a hosted shop) */
  planLine?: string;
  /** 预存 + 按单手续费 (2026-11-29): the balance, on a card that opens the 升级套餐 page with the book (a 旗舰版 shop has no upgrade card) */
  feeCard?: string;
  children: ReactNode;
}) {
  // every group with the pages this viewer may open: the search, the numbers and aiqq.io's own menu
  const allGroups = useMemo<readonly ShellGroup[]>(
    () => (ADMIN_GROUPS as unknown as readonly ShellGroup[]).map((g) => ({ ...g, pages: g.pages.filter((p) => !p.navHidden && allowedPages.has(p.key)) })).filter((g) => g.pages.length > 0),
    [allowedPages],
  );
  // 更多功能 (2026-12-09): a hosted shop's menu is the short one; the rest opens from the 「更多功能」 page
  const short = isHostedShop() && allowedPages.has("more");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(readExpanded);
  const groups = useMemo<readonly ShellGroup[]>(
    () => (short ? (shortGroups(allowedPages, page, expanded) as unknown as readonly ShellGroup[]) : allGroups),
    [short, allGroups, allowedPages, page, expanded],
  );
  const phoneBar = PHONE_BAR.filter((b) => groups.some((g) => g.key === b.group));
  const metaRaw = adminPageMeta(page);
  const meta = { ...metaRaw, group: groups.find((g) => g.key === metaRaw.group.key) ?? allGroups.find((g) => g.key === metaRaw.group.key) ?? (metaRaw.group as unknown as ShellGroup) };
  // the 「更多功能」 page itself, or a page of a group that is not in the short menu (营销 › 优惠券): the menu lights 「更多功能」
  const inMore = short && (page === "more" || !groups.some((g) => g.key === metaRaw.group.key));
  // 「更多」 at the end of a short-menu group's tabs: its extra pages (店铺 › 邮件、网站文字…)
  const moreTabs = short && !inMore ? hiddenInGroup(allowedPages, metaRaw.group.key) : 0;
  const tabsOpen = moreTabs > 0 && meta.group.pages.some((p) => p.more);
  const toggleTabs = () => {
    const next = new Set(expanded);
    if (tabsOpen) next.delete(metaRaw.group.key); else next.add(metaRaw.group.key);
    setExpanded(next);
    try { window.localStorage.setItem(TABS_KEY, JSON.stringify([...next])); } catch { /* private window: this visit only */ }
    // closing while an extra page is open: back to the group's first page, or the tabs would open again at once
    if (tabsOpen && isMorePage(page)) { const first = meta.group.pages.find((p) => !p.more); if (first) onNavigate(first.key); }
  };
  // 合并的页（后台重整第 7 步）：「合作伙伴 › 权限和分级」这类页亮着父页的菜单标签，页顶一排父页和它的子页
  const tabKey = (metaRaw.parent ?? page) as AdminPage;
  const allowedRows = useMemo(() => (ADMIN_GROUPS as unknown as readonly ShellGroup[]).flatMap((g) => g.pages.filter((p) => allowedPages.has(p.key)).map((p) => ({ ...p, group: g }))), [allowedPages]);
  const subTabs = subTabsOf(allowedPages, tabKey, page, short, expanded) as unknown as readonly ShellPage[];
  const tabBadge = (key: AdminPage): number => (badges[key] ?? 0) + allowedRows.filter((p) => p.parent === key).reduce((sum, p) => sum + (badges[p.key] ?? 0), 0);
  const [navSearch, setNavSearch] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [look, setLook] = useState<AdminLook>(readLook);
  const chooseLook = (next: AdminLook) => {
    setLook(next);
    try { window.localStorage.setItem(LOOK_KEY, next); } catch { /* private window: this visit only */ }
  };
  const sideSearchRef = useRef<HTMLInputElement>(null);
  const moreSearchRef = useRef<HTMLInputElement>(null);
  const shopName = useSyncExternalStore(subscribeSiteName, siteName);
  const host = typeof window !== "undefined" ? window.location.host : "";

  // a group's number counts every page of it, the ones behind 「更多」 too
  const groupBadge = (groupKey: AdminGroupKey): number => {
    const group = allGroups.find((g) => g.key === groupKey);
    return group ? group.pages.reduce((sum, p) => sum + tabBadge(p.key), 0) : 0;
  };
  // what 「更多功能」 holds for this viewer: the groups outside the short menu, and their numbers (a 结算单 waiting must still show)
  const moreGroups = short ? allGroups.filter((g) => !groups.some((x) => x.key === g.key)) : [];
  const moreBadge = moreGroups.reduce((sum, g) => sum + groupBadge(g.key), 0);
  const query = navSearch.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!query) return [];
    const list: (ShellPage & { group: ShellGroup })[] = [];
    for (const group of allGroups) for (const p of [...group.pages, ...allowedRows.filter((r) => r.group.key === group.key && r.parent)]) {
      if ((short && taskMatches(p.key, query)) || p.label.toLowerCase().includes(query) || p.desc.toLowerCase().includes(query) || group.title.includes(query)) list.push({ ...p, group });
    }
    return list;
  }, [query, allGroups, allowedRows, short]);

  // Ctrl K（Mac 上 ⌘K）：电脑聚焦菜单搜索，手机打开「我的」
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (window.matchMedia("(min-width: 1024px)").matches) sideSearchRef.current?.focus();
        else { setMoreOpen(true); window.setTimeout(() => moreSearchRef.current?.focus(), 50); }
      }
      if (e.key === "Escape") setMoreOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => { setMoreOpen(false); setNavSearch(""); window.scrollTo({ top: 0 }); }, [page]);

  const go = (next: AdminPage) => { onNavigate(next); setMoreOpen(false); setNavSearch(""); };
  const goGroup = (groupKey: AdminGroupKey) => {
    const group = groups.find((g) => g.key === groupKey) ?? allGroups.find((g) => g.key === groupKey);
    if (!group) return;
    const first = group.pages.find((p) => !p.soon) ?? group.pages[0];
    if (first) go(first.key);
  };

  const searchResults = query ? (
    <div className="adm-search-list">
      {matches.map((m) => (
        <button key={m.key} type="button" onClick={() => go(m.key)} data-tip={m.desc} className="adm-search-item jelly-press" disabled={!!m.soon}>
          <span className="adm-search-crumb">{short && m.group.more ? "更多功能 › " : ""}{m.group.title} ›</span> <span>{m.label}</span>
          {m.soon ? <span className="adm-soon-pill">即将推出</span> : null}
          {badges[m.key] ? <span className="adm-badge" aria-label={`${badges[m.key]} 项要处理`}>{badges[m.key]}</span> : null}
        </button>
      ))}
      {matches.length === 0 ? <p className="adm-search-empty">没找到，试试「补货」「改价」「没发货」</p> : null}
    </div>
  ) : null;

  const lookSwitch = (
    <div className="adm-look" role="group" aria-label="后台外观">
      {LOOKS.map((l) => (
        <button key={l.key} type="button" data-on={look === l.key ? "true" : "false"} data-tip={l.tip} aria-pressed={look === l.key} onClick={() => chooseLook(l.key)} className="adm-look-btn jelly-press">{l.label}</button>
      ))}
    </div>
  );
  const feeSide = feeCard && allowedPages.has("upgrade") ? (
    <button type="button" onClick={() => go("upgrade")} data-tip="" className="adm-side-card jelly-press">
      <span className="adm-side-card-title">按单付费 · {feeCard}</span>
      <span className="adm-side-card-desc">流水、充值、退预存</span>
    </button>
  ) : null;
  const upgradeCard = upgradeTo && allowedPages.has("upgrade") ? (
    <button type="button" onClick={() => go("upgrade")} data-tip="" className="adm-side-card adm-upgrade-card jelly-press">
      <span className="adm-upgrade-title">升级到{upgradeTo}</span>
      <span className="adm-upgrade-desc">看看能多出哪些功能</span>
    </button>
  ) : null;
  // 单店版: 「由 Q站 搭建」 in the admin's corner too, leading to 关于 (version, copyright, licence: GPL-3.0's Appropriate Legal Notices)
  const aboutCard = isSelfHosted() && allowedPages.has("upgrade") ? (
    <button type="button" onClick={() => go("upgrade")} data-tip="" className="adm-side-card jelly-press">
      <span className="adm-side-card-title">由 Q站 搭建</span>
      <span className="adm-side-card-desc">关于、版本和开源许可</span>
    </button>
  ) : null;
  // 店主手册: on the 官网 for a hosted shop's owner, in the source repository for 单店版 (aiqq.io's own admin has no use for it)
  const guideCard = isHostedShop() ? (
    <a href={guideUrl()} target="_blank" rel="noreferrer" data-tip="" className="adm-side-card jelly-press">
      <span className="adm-side-card-title">店主手册 ↗</span>
      <span className="adm-side-card-desc">开店后做什么、每个功能在哪里</span>
    </a>
  ) : null;
  const shopCard = (
    <a href="#/" data-tip="" className="adm-side-card jelly-press">
      <span className="adm-side-card-title">看我的店 ↗</span>
      <span className="adm-side-card-desc">{host}</span>
    </a>
  );

  return (
    <div className="adm min-h-screen" data-look={look}>
      <TipLayer />
      {/* 电脑：左侧菜单 */}
      {/* key={look}: Chrome does not repaint what sits on a frosted bar when the look changes; a fresh bar does */}
      <aside key={`side-${look}`} className="adm-side adm-glass hidden lg:flex" aria-label="后台菜单">
        <div className="adm-brand-row">
          <span className="adm-logo" aria-hidden="true">{(shopName.trim()[0] ?? "Q").toUpperCase()}</span>
          <div className="min-w-0">
            <p className="adm-brand-name">{shopName}</p>
            <p className="adm-brand-line">{planLine ?? "管理后台"}</p>
          </div>
        </div>
        <label className="adm-side-search">
          <span className="sr-only">搜索功能</span>
          <AdmIcon name="search" className="adm-side-search-ic" />
          <input ref={sideSearchRef} aria-label="搜索菜单" value={navSearch} onChange={(e) => setNavSearch(e.target.value)} placeholder="想做什么？  ⌘K" className="adm-input adm-input-search w-full" />
        </label>
        <nav aria-label="后台导航" className="adm-nav">
          {query ? searchResults : groups.map((g) => {
            const active = !inMore && g.key === meta.group.key;
            const n = groupBadge(g.key);
            return (
              <div key={g.key}>
                <button type="button" onClick={() => goGroup(g.key)} data-on={active ? "true" : "false"} data-tip={g.pages.length === 1 ? g.pages[0]!.desc : `这一组有：${g.pages.map((p) => p.label).join("、")}`} className="adm-group-btn jelly-press" aria-current={active ? "page" : undefined}>
                  <AdmIcon name={g.icon} />
                  <span className="flex-1 text-left">{g.title}</span>
                  {n ? <span className="adm-badge" aria-label={`${n} 项要处理`}>{n}</span> : null}
                </button>
                {active && g.pages.length > 1 ? (
                  <div className="adm-side-pages">
                    {g.pages.map((p) => (
                      <button key={p.key} type="button" onClick={() => go(p.key)} data-on={p.key === tabKey ? "true" : "false"} data-tip={p.desc} className="adm-side-page jelly-press" disabled={!!p.soon}>
                        <span className="flex-1 text-left">{p.label}</span>
                        {p.soon ? <span className="adm-soon-pill">即将推出</span> : null}
                        {tabBadge(p.key) ? <span className="adm-badge">{tabBadge(p.key)}</span> : null}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
          {/* 更多功能：短菜单以外的都在这一页；正在看其中一组时，这一组的页列在下面 */}
          {!query && short ? (
            <div className="adm-nav-more">
              <button type="button" onClick={() => go("more")} data-on={inMore ? "true" : "false"} data-tip="" className="adm-group-btn jelly-press" aria-current={inMore ? "page" : undefined}>
                <AdmIcon name="grid" />
                <span className="flex-1 text-left">更多功能<small>{moreGroups.map((g) => g.title).slice(0, 3).join("、") || "全部功能"}</small></span>
                {moreBadge ? <span className="adm-badge" aria-label={`${moreBadge} 项要处理`}>{moreBadge}</span> : null}
              </button>
              {inMore && page !== "more" && meta.group.pages.length > 0 ? (
                <div className="adm-side-pages">
                  <p className="adm-side-caption">{meta.group.title}</p>
                  {meta.group.pages.map((p) => (
                    <button key={p.key} type="button" onClick={() => go(p.key)} data-on={p.key === tabKey ? "true" : "false"} data-tip={p.desc} className="adm-side-page jelly-press" disabled={!!p.soon}>
                      <span className="flex-1 text-left">{p.label}</span>
                      {tabBadge(p.key) ? <span className="adm-badge">{tabBadge(p.key)}</span> : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </nav>
        <div className="adm-side-foot">
          {feeSide}
          {upgradeCard}
          {guideCard}
          {aboutCard}
          {shopCard}
          {lookSwitch}
          <div className="adm-user-row">
            <span className="adm-avatar" aria-hidden="true">{(user.name.trim()[0] ?? "我").toUpperCase()}</span>
            <div className="min-w-0 flex-1">
              <p className="adm-user-name truncate">{user.name || "—"}</p>
              <p className="adm-user-role">{user.role} · {user.scopeCount} 项权限</p>
            </div>
            <button type="button" onClick={onLogout} className="adm-icon-btn jelly-press" aria-label="退出登录" data-tip="退出后台，下次要重新登录。"><AdmIcon name="out" /></button>
          </div>
        </div>
      </aside>

      <div className="lg:pl-[248px]">
        {/* 顶栏：组名 + 页面标签 */}
        <header key={`top-${look}`} className="adm-top adm-glass">
          <div className="adm-top-row">
            <p className="adm-top-title">
              <AdmIcon name={page === "more" ? "grid" : meta.group.icon} className="adm-top-ic" />
              {inMore && page !== "more" ? <button type="button" onClick={() => go("more")} className="adm-top-crumb jelly-press" data-tip="回到「更多功能」，看还有哪些功能">更多功能 ›</button> : null}
              {page === "upgrade" && isSelfHosted() ? "关于" : metaRaw.navHidden && !metaRaw.parent ? metaRaw.label : meta.group.title}
            </p>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <button type="button" onClick={() => { if (window.matchMedia("(min-width: 1024px)").matches) sideSearchRef.current?.focus(); else { setMoreOpen(true); window.setTimeout(() => moreSearchRef.current?.focus(), 50); } }} className="adm-top-search jelly-press" aria-label="搜索功能" data-tip="按名字找功能，例如「退款」「卡密」">
                <AdmIcon name="search" className="adm-ic-sm" />
                <span className="hidden sm:inline">搜索</span>
              </button>
              <span className="adm-user-chip lg:hidden">{user.name || "—"}</span>
            </div>
          </div>
          {(!metaRaw.navHidden || metaRaw.parent) && (meta.group.pages.length > 1 || moreTabs > 0) ? (
            <div role="tablist" aria-label={`${meta.group.title}的页面`} className="adm-tabs no-scrollbar">
              {meta.group.pages.map((p) => (
                <button key={p.key} type="button" role="tab" aria-selected={p.key === tabKey} onClick={() => go(p.key)} data-on={p.key === tabKey ? "true" : "false"} data-tip={p.desc} className="adm-tab jelly-press" disabled={!!p.soon}>
                  {p.label}
                  {p.soon ? <span className="adm-soon-dot" aria-label="即将推出" /> : null}
                  {tabBadge(p.key) ? <span className="adm-badge">{tabBadge(p.key)}</span> : null}
                </button>
              ))}
              {/* 这一组里不常用的页：点「更多」排在后面，再点收起（这台设备记住） */}
              {moreTabs > 0 ? (
                <button type="button" onClick={toggleTabs} aria-expanded={tabsOpen} data-tip={tabsOpen ? "把不常用的几页收起来" : `「${meta.group.title}」里还有 ${moreTabs} 页不常用的`} className="adm-tab adm-tab-more jelly-press">
                  {tabsOpen ? "收起" : `更多 ${moreTabs}`}
                </button>
              ) : null}
            </div>
          ) : null}
        </header>

        <DialogHost />
        <main className="adm-main xp-page" key={page}>
          {subTabs.length > 1 ? (
            <div role="tablist" aria-label={`${adminPageMeta(tabKey).label}的分页`} className="adm-subtabs no-scrollbar">
              {subTabs.map((p) => (
                <button key={p.key} type="button" role="tab" aria-selected={p.key === page} data-on={p.key === page ? "true" : "false"} onClick={() => go(p.key)}>
                  {p.key === tabKey ? p.subLabel ?? p.label : p.label}
                  {badges[p.key] ? <span className="adm-badge">{badges[p.key]}</span> : null}
                </button>
              ))}
            </div>
          ) : null}
          {metaRaw.soon ? <SoonPage meta={metaRaw} /> : children}
        </main>
      </div>

      {/* 手机：底部 首页 / 订单 / 商品 / 收款 / 我的 */}
      <nav className="adm-bottom adm-glass lg:hidden" aria-label="后台底部导航">
        {phoneBar.map((item) => {
          const g = groups.find((x) => x.key === item.group)!;
          const active = !moreOpen && !inMore && meta.group.key === item.group;
          const n = groupBadge(item.group);
          return (
            <button key={item.group} type="button" onClick={() => goGroup(item.group)} data-on={active ? "true" : "false"} className="adm-bottom-item jelly-press" aria-current={active ? "page" : undefined}>
              <span className="adm-bottom-icon"><AdmIcon name={g.icon} /></span>
              <span>{item.label}</span>
              {n ? <span className="adm-badge adm-badge-float">{n}</span> : null}
            </button>
          );
        })}
        <button type="button" onClick={() => setMoreOpen((v) => !v)} data-on={moreOpen || inMore || !phoneBar.some((b) => b.group === meta.group.key) ? "true" : "false"} className="adm-bottom-item jelly-press" aria-expanded={moreOpen} aria-controls="adm-more-sheet">
          <span className="adm-bottom-icon"><AdmIcon name="user" /></span>
          <span>我的</span>
          {moreBadge ? <span className="adm-badge adm-badge-float">{moreBadge}</span> : null}
        </button>
      </nav>

      {moreOpen ? (
        <div className="adm-more-backdrop lg:hidden" onClick={() => setMoreOpen(false)}>
          <div id="adm-more-sheet" role="dialog" aria-label="我的" className="adm-more adm-glass" onClick={(e) => e.stopPropagation()}>
            <div className="adm-more-handle" aria-hidden="true" />
            <label className="block">
              <span className="sr-only">搜索功能</span>
              <input ref={moreSearchRef} aria-label="搜索功能" value={navSearch} onChange={(e) => setNavSearch(e.target.value)} placeholder="找功能，例如「退款」「卡密」" className="adm-input w-full" />
            </label>
            {query ? searchResults : (
              <div className="adm-more-grid">
                {groups.map((g) => {
                  const n = groupBadge(g.key);
                  return (
                    <button key={g.key} type="button" onClick={() => goGroup(g.key)} data-on={!inMore && g.key === meta.group.key ? "true" : "false"} data-tip="" className="adm-more-cell jelly-press">
                      <span className="adm-more-icon"><AdmIcon name={g.icon} /></span>
                      <span className="adm-more-title">{g.title}</span>
                      <span className="adm-more-desc">{g.pages.map((p) => p.label).join(" · ")}</span>
                      {n ? <span className="adm-badge adm-badge-float">{n}</span> : null}
                    </button>
                  );
                })}
                {short ? (
                  <button type="button" onClick={() => go("more")} data-on={inMore ? "true" : "false"} data-tip="" className="adm-more-cell jelly-press">
                    <span className="adm-more-icon"><AdmIcon name="grid" /></span>
                    <span className="adm-more-title">更多功能</span>
                    <span className="adm-more-desc">{moreGroups.map((g) => g.title).join(" · ") || "全部功能"}</span>
                    {moreBadge ? <span className="adm-badge adm-badge-float">{moreBadge}</span> : null}
                  </button>
                ) : null}
              </div>
            )}
            <div className="mt-4 grid gap-2">
              {feeSide}
              {upgradeCard}
              {guideCard}
              {aboutCard}
              {shopCard}
              {lookSwitch}
            </div>
            <div className="adm-more-foot">
              <div className="min-w-0">
                <p className="adm-user-name truncate">{user.name || "—"}</p>
                <p className="adm-user-role">{user.role} · {user.scopeCount} 项权限</p>
              </div>
              <button type="button" onClick={onLogout} className="adm-btn-ghost jelly-press flex-none">退出登录</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SoonPage({ meta }: { meta: PageMeta }) {
  return (
    <div className="adm-card p-5">
      <p className="adm-eyebrow">{meta.group.title} › {meta.label}</p>
      <h1 className="font-display mt-1 text-[24px] font-black">{meta.label}（即将推出）</h1>
      <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-[#aeaeb2]">{meta.desc}。这一页按上线规划在第二段（10-25 之后）做好，位置先留在这里，到时直接出现在这个标签下，不用再找。</p>
    </div>
  );
}
