// 进货指南。
// 「进货」这一组的第一页：一棵「你现在手里有货吗？」的树，每个回答一条路（只列这家店的套餐有的），下面是进货前要看的 6 件事。
// Q站 不卖货也不供货：这里只指路和提醒，不推荐任何卖家。文字在 admin/supplyRules.ts（店主手册用同一份）。
import { useState } from "react";
import type { AdminPage } from "../adminPages";
import { NEW_PRODUCT_INTENT } from "./road";
import { HMD_URL, SUPPLY_FINE, SUPPLY_LEAD, SUPPLY_RULES, TRACE_URL } from "./supplyRules";
import { Button, PageLead, Panel } from "./ui";

const RULES_KEY = "sa-admin-supply-rules-seen";

/** 进货前要看的 6 件事。`fold`: on 全网比价 the card can be folded away once read (kept on this device). */
export function SupplyRules({ fold = false }: { fold?: boolean }) {
  const [open, setOpen] = useState(() => { if (!fold) return true; try { return window.localStorage.getItem(RULES_KEY) !== "1"; } catch { return true; } });
  const set = (next: boolean) => { setOpen(next); try { window.localStorage.setItem(RULES_KEY, next ? "" : "1"); } catch { /* private window: this visit only */ } };
  if (fold && !open) {
    return (
      <button type="button" className="adm-rules-folded jelly-press" onClick={() => set(true)} aria-expanded="false">
        <Alert /><b>从比价里找卖家进货，先看这 6 条</b><span>查靠不靠谱 · 先买 1 张 · 太便宜的要小心 · 问清售后 · 禁售的不进 · 价格以对方为准</span><em>展开 ›</em>
      </button>
    );
  }
  return (
    <Panel className="adm-rules" aria-label="进货前要看的 6 件事">
      <h2><Alert />从比价里找卖家进货，先看这 6 条</h2>
      <ol>
        {SUPPLY_RULES.map((r, i) => (
          <li key={r.title} data-never={r.never ? "true" : "false"}>
            <i aria-hidden="true">{i + 1}</i>
            <div><b>{r.title}</b><p>{r.text}</p></div>
          </li>
        ))}
      </ol>
      <p className="adm-rules-fine">{SUPPLY_FINE}</p>
      <div className="adm-rules-foot">
        <a href={TRACE_URL} target="_blank" rel="noreferrer noopener" className="adm-b jelly-press" data-kind="outline" data-size="sm">打开卡网溯源，查一家店 ↗</a>
        {fold ? <Button kind="text" size="sm" onClick={() => set(false)}>我看过了，收起</Button> : null}
      </div>
    </Panel>
  );
}
function Alert() {
  return <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"><path d="M10 3.2 17.3 16H2.7zM10 8v4M10 14v.1" /></svg>;
}

type Leaf = { tone: "a" | "b" | "c" | "d"; answer: string; title: string; lead: string; steps: string[]; button: string; page?: AdminPage; href?: string; primary?: boolean; newProduct?: boolean };

export function SupplyGuidePage({ onGo, canOpen }: { onGo: (page: AdminPage) => void; /** whether this shop's plan has the page */ canOpen: (page: AdminPage) => boolean }) {
  const leaves: Leaf[] = [
    { tone: "a", answer: "有，我有现成的卡密", title: "直接上架", lead: "最简单的一条路。", steps: ["上架商品，写名字和价格", "把卡密贴进去，一行一张", "顾客付款后自动发出"], button: "去上架商品", page: "products", primary: true, newProduct: true },
    ...(canOpen("upstream") ? [{ tone: "b", answer: "有个 Q站 店主给我供货", title: "拿货：不用囤货", lead: "对方会给你一串「供货码」。", steps: ["把供货码贴进来", "选商品，一键上架，改成你的价格", "每卖一单，自动从对方那里买一张发给顾客"], button: "去拿货", page: "upstream" } as Leaf] : []),
    ...(canOpen("instances") ? [{ tone: "c", answer: "我在货源平台有账号", title: "接货源平台：自动补货", lead: "对方平台会给你一把钥匙（API Key）。", steps: ["填平台和钥匙，别家平台要先等审核", "点「开始用」", "卡密快卖完时，自动替你进一批"], button: "接货源平台", page: "instances" } as Leaf] : []),
    { tone: "d", answer: "还没有货源", title: "先看行情，再找卖家", lead: "货名单上能看别家卖什么、卖多少钱。", steps: ["在货名单里搜你想卖的东西", "挑一家，自己去对方网站联系、进货", "拿到卡密，回来上架"], button: "打开货名单 ↗", href: HMD_URL },
  ];
  const go = (l: Leaf) => {
    if (l.href) { window.open(l.href, "_blank", "noopener"); return; }
    if (!l.page) return;
    if (l.newProduct) { try { window.sessionStorage.setItem(NEW_PRODUCT_INTENT, "1"); } catch { /* private window: the list opens instead */ } }
    onGo(l.page);
  };
  return (
    <div className="adm-ui adm-supplyguide">
      <PageLead title="货从哪里来">{SUPPLY_LEAD}</PageLead>
      <Panel className="adm-tree-card" aria-label="你现在手里有货吗？">
        <p className="adm-tree-root">你现在手里有货吗？</p>
        <div className="adm-tree" data-n={leaves.length}>
          {leaves.map((l) => (
            <section key={l.tone} className="adm-leaf" data-tone={l.tone} aria-label={l.answer}>
              <span className="adm-leaf-ans">{l.answer}</span>
              <h2>{l.title}</h2>
              <p>{l.lead}</p>
              <ol>{l.steps.map((t) => <li key={t}>{t}</li>)}</ol>
              <div className="adm-leaf-foot"><Button kind={l.primary ? "primary" : "outline"} size="sm" onClick={() => go(l)}>{l.button}</Button></div>
            </section>
          ))}
        </div>
        <p className="adm-tree-note">每天上午（北京时间 10 点以后）会有一封「今日行情」邮件发到你的邮箱：别家什么卖得动、最低卖多少钱。只供参考，卖什么由你自己定。</p>
      </Panel>
      <SupplyRules />
    </div>
  );
}
