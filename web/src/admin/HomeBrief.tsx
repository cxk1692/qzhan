// 首页。
// 数字来自 adminBrief（modules/brief.ts）：营收口径和收入报表一样，按店铺时区算天。没有可比数据就不显示涨跌，今天没开单不写「¥0」，
// 里程碑只在真的达到时出现。套餐和到期日来自 adminPlanStatus（托管店）。
// 2026-12-09：还没开过单的托管店，首页先是「开张路线图」（admin/RoadMap.tsx、admin/road.ts），
// 不再是一排「还没开单」的数字；每一步都做完，换成「开张了」+ 店铺网址，下面才是经营数字。
import { useId, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import type { AdminPage } from "../adminPages";
import { isHostedShop, siteName } from "../brand";
import { homeMode, NEW_PRODUCT_INTENT, roadOf } from "./road";
import { HmdListingAsk } from "./HmdListingCard";
import { OpenedCard, RoadMap, ShopLink } from "./RoadMap";
import { Button, EmptyState, Panel, ProgressBar, Skeleton } from "./ui";

const WEEK = ["日", "一", "二", "三", "四", "五", "六"];
function greeting(d: Date): string {
  const h = d.getHours();
  return h < 5 ? "夜深了" : h < 11 ? "早上好" : h < 13 ? "中午好" : h < 18 ? "下午好" : "晚上好";
}
const shortDay = (t: number) => new Date(t).toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
const ymd = (t: number) => new Date(t).toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }).replace(/\//g, "-");
const yuanText = (fen: number, digits = 2) => `¥${(fen / 100).toLocaleString("en-US", { maximumFractionDigits: digits })}`;

/** the big number: ¥ and the cents smaller */
function Yuan({ fen }: { fen: number }) {
  const y = Math.floor(Math.abs(fen) / 100), c = Math.abs(fen) % 100;
  return <span className="adm-dash-num adm-fig"><small>¥</small>{y.toLocaleString("en-US")}<small>.{String(c).padStart(2, "0")}</small></span>;
}
function Count({ n, unit }: { n: number; unit: string }) {
  return <span className="adm-dash-num adm-fig">{n.toLocaleString("en-US")}<small>{unit}</small></span>;
}

/** a smooth area chart: the line through every point, filled down to the bottom */
function Area({ points, label, height = 92 }: { points: number[]; label: string; height?: number }) {
  const id = useId().replace(/:/g, "");
  if (points.length < 2) return null;
  const w = 320, top = 8, bottom = height - 4;
  const max = Math.max(...points, 1);
  const xy = points.map((v, i) => [(i / (points.length - 1)) * w, bottom - (v / max) * (bottom - top)] as const);
  let d = `M${xy[0]![0]} ${xy[0]![1].toFixed(1)}`;
  for (let i = 0; i < xy.length - 1; i++) {
    const p0 = xy[i - 1] ?? xy[i]!, p1 = xy[i]!, p2 = xy[i + 1]!, p3 = xy[i + 2] ?? p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = Math.min(bottom, p1[1] + (p2[1] - p0[1]) / 6);
    const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = Math.min(bottom, p2[1] - (p3[1] - p1[1]) / 6);
    d += ` C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return (
    <svg className="adm-dash-area" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" role="img" aria-label={label} style={{ height }}>
      <defs>
        <linearGradient id={`ag${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--adm-dash-accent)" stopOpacity="0.26" />
          <stop offset="1" stopColor="var(--adm-dash-accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${d} L${w} ${height} L0 ${height} Z`} fill={`url(#ag${id})`} />
      <path d={d} fill="none" stroke="var(--adm-dash-accent)" strokeWidth={2.2} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const ICON: Record<string, string> = {
  store: "M3 9.5 4.6 4h14.8L21 9.5M3 9.5v.5a3 3 0 0 0 6 0v-.5m-6 0h18m-12 0v.5a3 3 0 0 0 6 0v-.5m0 0v.5a3 3 0 0 0 6 0v-.5M5 12.5V20h14v-7.5M9.5 20v-4.5h5V20",
  up: "M12 19V5m0 0-6 6m6-6 6 6",
  bag: "M6 8h12l-1 12H7L6 8Zm3 0V6a3 3 0 0 1 6 0v2",
  todo: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  users: "M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19m16 0v-1.5a3.5 3.5 0 0 0-2.5-3.35M10 10.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm6-6.4a3 3 0 0 1 0 5.8",
  receipt: "M6 3h12v18l-3-2-3 2-3-2-3 2V3Zm3 5h6m-6 4h6",
  chart: "M4 19h16M7 15l3-4 3 2 4-6",
  flag: "M5 21V4m0 0h11l-2 4 2 4H5",
  plus: "M12 5v14M5 12h14",
  key: "M15 7a4 4 0 1 1-3.9 4.9L4 19v-3h3v-3h3l1.1-1.1A4 4 0 0 1 15 7Zm1 1.5h.01",
  card: "M3 7h18v10H3zM3 10h18",
  arrow: "M7 17 17 7m0 0H9m8 0v8",
  chevron: "m9 6 6 6-6 6",
  bolt: "M13 3 5 14h6l-1 7 8-11h-6l1-7Z",
  spark: "M12 3v4m0 10v4M3 12h4m10 0h4M6 6l2.5 2.5m7 7L18 18M6 18l2.5-2.5m7-7L18 6",
};
function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg className="adm-dash-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICON[name]} />
    </svg>
  );
}
function Head({ icon, title, aside, onMore }: { icon: string; title: string; aside?: ReactNode; onMore?: () => void }) {
  return (
    <div className="adm-dash-head">
      <span className="adm-dash-title"><Icon name={icon} />{title}</span>
      {aside ? <span className="adm-dash-aside">{aside}</span> : null}
      {onMore ? <button type="button" className="adm-dash-more" onClick={onMore} aria-label={`打开${title}`}><Icon name="chevron" size={16} /></button> : null}
    </div>
  );
}

const ago = (t: number) => {
  const m = Math.max(0, Math.round((Date.now() - t) / 60_000));
  return m < 2 ? "刚刚" : m < 60 ? `${m} 分钟前` : m < 1440 ? `${Math.floor(m / 60)} 小时前` : `${Math.floor(m / 1440)} 天前`;
};
const clock = (h: number) => `${String(h).padStart(2, "0")}:00`;


export function HomeBrief({ onGo, canOpen = () => true, owner = false }: { owner?: boolean; onGo: (page: AdminPage) => void; /** whether this viewer may open a page (the plan has it) */ canOpen?: (page: AdminPage) => boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-brief"], queryFn: () => api.adminBrief({}), refetchInterval: 120_000 });
  const hosted = isHostedShop();
  const planQ = useQuery({ queryKey: ["admin-plan"], queryFn: () => api.adminPlanStatus({}), enabled: hosted, staleTime: 60_000 });
  const [statusOpen, setStatusOpen] = useState(false);
  const [view, setView] = useState<"start" | "daily" | "report" | null>(() => {
    try { return window.sessionStorage.getItem("sa-admin-home") === "daily" ? "daily" : null; } catch { return null; }
  });
  const changeView = (next: "start" | "daily" | "report") => {
    setView(next);
    try { if (next === "daily") window.sessionStorage.setItem("sa-admin-home", next); else window.sessionStorage.removeItem("sa-admin-home"); } catch { /* private window */ }
  };
  const [setupOpen, setSetupOpen] = useState(false);
  const [msg, setMsg] = useState("");
  const dismiss = useMutation({
    mutationFn: () => api.adminDismissSetupChecklist({}),
    onSuccess: (r) => { if (r.ok) void qc.invalidateQueries({ queryKey: ["admin-brief"] }); else setMsg(r.reason.replace(/^[a-z_]+:\s*/, "")); },
  });
  const d = q.data;
  const today = new Date();
  if (q.isPending) return <div className="adm-dash"><Panel><Skeleton lines={4} tall /></Panel></div>;
  if (!d?.ok) return <Panel><p className="adm-brief-muted">{d?.reason ? `首页的数字读不到：${d.reason.replace(/^[a-z_]+:\s*/, "")}` : "首页的数字暂时读不到，请刷新再试。"}</p></Panel>;

  const plan = planQ.data?.ok && planQ.data.hasState ? planQ.data : null;
  const lifetime = !!plan && plan.expiresAt - Date.now() > 50 * 365 * 86_400_000;
  const setupDone = d.setup.items.filter((i) => i.done).length;
  const nextSetup = d.setup.items.find((i) => !i.done);
  const fen7 = d.dayFen.slice(-7), orders7 = d.dayOrders.slice(-7);
  const yesterdayFen = d.dayFen.length >= 2 ? d.dayFen[d.dayFen.length - 2]! : 0;
  const name = siteName();
  const repeatShare = d.customers ? d.repeatCustomers / d.customers : 0;
  const QUICK: { icon: string; label: string; page: AdminPage }[] = [
    { icon: "plus", label: "上架商品", page: "products" },
    { icon: "key", label: "放卡密", page: "voucherpools" },
    { icon: "card", label: "收款方式", page: "paylib" },
    { icon: "receipt", label: "全部订单", page: "trade" },
  ];
  // 开张路线图 (2026-12-09): which home this shop gets (admin/road.ts)
  const road = roadOf(d.setup.items);
  const mode = homeMode({ hosted, show: d.setup.show, items: d.setup.items, totalOrders: d.totalOrders });
  const easy = hosted && owner && canOpen("more");
  const canShare = !!plan && !plan.kycPending && plan.aupAccepted && ["active", "grace"].includes(plan.stage) && d.status.tone !== "bad";
  const goQuick = (page: AdminPage) => {
    if (page === "products" && easy) {
      try { window.sessionStorage.setItem(NEW_PRODUCT_INTENT, "1"); } catch { /* opens the list */ }
    }
    onGo(page);
  };
  const setup = easy && view !== "report" && !road.opened && (view === "start" || (view === null && mode === "road"));
  const todos = d.todos.filter(t => canOpen(t.page as AdminPage) && !(setup && road.now?.key === "codes" && t.key === "stock"));
  const todoList = todos.length ? (
    <div className="adm-dash-todos">
      {(easy ? todos : todos.slice(0, 4)).map((t) => (
        <div key={t.key} className="adm-dash-todo">
          <i data-tone={t.tone} aria-hidden="true" />
          <span>{t.text}</span>
          <Button kind="primary" size="sm" onClick={() => onGo(t.page as AdminPage)}>{t.button}</Button>
        </div>
      ))}
    </div>
  ) : null;

  if (easy && view !== "report") {
    const details = d.status.details.filter(t => !t.startsWith("发信还是测试") || !todos.some(x => x.key === "mail"));
    const urgent = todos.some(t => t.tone === "bad" || t.page === "trade_review" || t.key === "ai_requests");
    const pending = todoList && <section className="adm-dash-card" aria-label="要处理">
        <Head icon="todo" title="现在要处理" aside={todos.length + " 件"} />
        {todoList}
      </section>;
    return <div className="adm-dash adm-owner-home">
      {details.length > 0 && <div className="adm-brief-status">{details.map(t => <p key={t}>{t}</p>)}</div>}
      {(!setup || urgent) && pending}
      {setup ? <RoadMap road={road} onGo={onGo} canOpen={canOpen} onDismiss={() => changeView("daily")}
        lite={!plan || plan.plan === "lite"} bbpayOn={!!plan?.features.find(x => x.key === "bbpay")?.allowed} share={canShare} />
        : <>
          <Panel className="adm-today">
            <div className="adm-start-head">
              <b>{name} · 今天</b><Button kind="text" size="sm" onClick={() => changeView("report")}>查看详细报表 ›</Button>
            </div>
            <div className="adm-today-numbers">
              <button type="button" onClick={() => onGo("finance")}><span>今天收入</span><b>{yuanText(d.todayFen)}</b></button>
              <button type="button" onClick={() => onGo("trade")}><span>已付款订单</span><b>{d.todayOrders} 单</b></button>
            </div>
            {!todoList && <p>现在没有要处理的事。</p>}
            {!road.opened && <div className="adm-start-head"><span>{road.now?.key === "order" ? "等第一单" : road.now?.key === "codes" ? "有商品缺货" : road.now?.title.join("")}</span>
              <Button size="sm" kind="primary" onClick={() => changeView("start")}>继续开张路线 ›</Button></div>}
            <ShopLink share={canShare && (road.opened || road.now?.key === "order")} />
          </Panel>
          <nav className="adm-tasks" aria-label="常用操作">
            {[...QUICK, { icon: "spark", label: "连接自己的 AI", page: "aihosting" as const }, { icon: "store", label: "店铺资料", page: "profile" as const }]
              .filter(x => canOpen(x.page)).map(x => <button key={x.page} type="button" onClick={() => goQuick(x.page)}><Icon name={x.icon} />{x.label}<Icon name="chevron" size={15} /></button>)}
          </nav>
          {road.opened && road.later.length > 0 && d.setup.show && <Button kind="text" onClick={() => onGo("legal")}>查看服务条款和退款政策 ›</Button>}
        </>}
      {setup && !urgent && pending}
      <HmdListingAsk />
    </div>;
  }

  return (
    <div className="adm-dash">
      {easy && <div><Button size="sm" onClick={() => changeView("daily")}>‹ 回到经营首页</Button></div>}
      <div className="adm-dash-top">
        <p className="adm-dash-date"><b>{today.getMonth() + 1} 月 {today.getDate()} 日 星期{WEEK[today.getDay()]}</b>　{greeting(today)}</p>
        <button type="button" className="adm-brief-live" data-tone={d.status.tone} onClick={() => setStatusOpen((v) => !v)} aria-expanded={statusOpen} data-tip={d.status.details.length ? "点开看详情" : undefined}>
          <i aria-hidden="true" />{d.status.text}
        </button>
      </div>
      {statusOpen && d.status.details.length ? <Panel className="adm-brief-status">{d.status.details.map((t) => <p key={t}>{t}</p>)}</Panel> : null}

      {mode === "opened" && canShare ? <OpenedCard later={road.later} onGo={onGo} canOpen={canOpen} onDismiss={() => dismiss.mutate()} dismissing={dismiss.isPending} /> : null}
      {mode === "opened" && msg ? <p className="adm-brief-err">{msg}</p> : null}
      {mode === "strip" ? (
        <Panel className="adm-brief-setup" aria-label="开店清单">
          <div className="adm-brief-setup-row">
            <span>开店清单 <b className="adm-fig">{setupDone} / {d.setup.items.length}</b>{nextSetup ? `，下一步：${nextSetup.label}` : ""}</span>
            <ProgressBar value={setupDone / d.setup.items.length} label="开店清单进度" />
            {nextSetup && nextSetup.page ? <Button kind="primary" size="sm" onClick={() => onGo(nextSetup.page as AdminPage)}>去做</Button> : nextSetup ? <Button kind="primary" size="sm" onClick={() => window.open("#/", "_blank")}>去下单</Button> : null}
            <Button kind="text" size="sm" onClick={() => setSetupOpen((v) => !v)} aria-expanded={setupOpen}>{setupOpen ? "收起清单" : "看全部"}</Button>
          </div>
          {setupOpen ? (
            <ol className="adm-brief-setup-list">
              {d.setup.items.map((i) => (
                <li key={i.key} data-done={i.done ? "true" : "false"}>
                  <span className="adm-brief-check" aria-hidden="true">{i.done ? "✓" : ""}</span>
                  <span className="flex-1">{i.label}</span>
                  {!i.done && i.page ? <Button kind="text" size="sm" onClick={() => onGo(i.page as AdminPage)}>去做 ›</Button> : null}
                </li>
              ))}
              <li className="adm-brief-setup-foot">
                <span className="flex-1">都弄好了，或者想自己慢慢来？</span>
                <Button kind="text" size="sm" disabled={dismiss.isPending} onClick={() => dismiss.mutate()} data-tip="把开店清单收起来，以后不再显示">不再显示</Button>
              </li>
              {msg ? <li className="adm-brief-err">{msg}</li> : null}
            </ol>
          ) : null}
        </Panel>
      ) : null}

      <div className="adm-dash-grid">
        <section className="adm-dash-card adm-dash-shop adm-dash-span2" aria-label="店铺">
          <div className="adm-dash-shop-main">
            <div className="adm-dash-head">
              <span className="adm-dash-title"><Icon name="store" />店铺</span>
              <span className="adm-dash-pill" data-tone={d.status.tone}><i aria-hidden="true" />{d.status.tone === "ok" ? "营业中" : d.status.text}</span>
            </div>
            <div className="adm-dash-id">
              <span className="adm-dash-avatar" aria-hidden="true">{name.slice(0, 1)}</span>
              <div>
                <b className="adm-dash-name">{name}</b>
                <div className="adm-dash-chips">
                  {plan ? <span>{plan.planName}</span> : null}
                  {plan ? <span>{lifetime ? "长期有效" : `到期 ${ymd(plan.expiresAt)}`}</span> : null}
                  {d.openDays ? <span>开店第 {d.openDays} 天</span> : null}
                </div>
              </div>
            </div>
            <div className="adm-dash-kv">
              <div><small>累计订单</small><b className="adm-fig">{d.totalOrders.toLocaleString("en-US")}</b></div>
              <div><small>顾客</small><b className="adm-fig">{d.customers.toLocaleString("en-US")}</b></div>
              <div><small>要处理</small><b className="adm-fig">{d.todos.length}</b></div>
            </div>
          </div>
          <div className="adm-dash-blob">
            <svg viewBox="0 0 200 200" aria-hidden="true"><path d="M43.6 -55.6C55.7 -44.4 63.5 -29 67.6 -12.3C71.7 4.4 72.1 22.4 63.7 35.2C55.4 48 38.3 55.6 21.2 61.5C4.1 67.4 -13 71.6 -29.7 67.1C-46.4 62.6 -62.7 49.3 -69.4 32.6C-76.1 15.9 -73.2 -4.2 -65.6 -21.1C-58 -38 -45.7 -51.8 -31.2 -62.3C-16.7 -72.8 0 -80 14.9 -77.1C29.8 -74.2 31.5 -66.8 43.6 -55.6Z" transform="translate(100 100)" /></svg>
            <a className="adm-dash-go" href="#/" target="_blank" rel="noreferrer" aria-label="看我的店（新窗口）"><Icon name="arrow" size={26} /></a>
            <span className="adm-dash-go-label">看我的店</span>
          </div>
        </section>

        <section className="adm-dash-card adm-dash-metric" aria-label="今天收入">
          <Head icon="up" title="今天收入" aside={fen7.some((v) => v > 0) ? <>7 天最高 <span className="adm-fig">{yuanText(Math.max(...fen7), 0)}</span></> : undefined} />
          {d.todayOrders ? <Yuan fen={d.todayFen} /> : <span className="adm-dash-num adm-dash-none">还没开单</span>}
          <p className="adm-dash-sub">{yesterdayFen ? <>昨天 <span className="adm-fig">{yuanText(yesterdayFen)}</span></> : "昨天没有收入"}</p>
          <Area points={fen7} label="近 7 天每天的收入" />
        </section>

        <section className="adm-dash-card adm-dash-metric" aria-label="今天订单">
          <Head icon="bag" title="今天订单" aside={orders7.some((v) => v > 0) ? <>7 天最多 <span className="adm-fig">{Math.max(...orders7)}</span> 单</> : undefined} />
          <Count n={d.todayOrders} unit="单" />
          <p className="adm-dash-sub">{d.windowOrders ? <>平均每单 <span className="adm-fig">{yuanText(d.avgFen)}</span></> : "第一单来了这里就有数"}</p>
          <Area points={orders7} label="近 7 天每天的订单数" />
        </section>
      </div>

      <nav className="adm-dash-quick" aria-label="常用">
        <span className="adm-dash-quick-label"><Icon name="bolt" />常用</span>
        {QUICK.filter(x => canOpen(x.page)).map((x) => <button key={x.page} type="button" onClick={() => goQuick(x.page)}><Icon name={x.icon} />{x.label}</button>)}
      </nav>

      <div className="adm-dash-grid">
        <section className="adm-dash-card adm-dash-span2" aria-label="要处理">
          <Head icon="todo" title="要处理" aside={d.todos.length ? `${d.todos.length} 件` : undefined} onMore={() => onGo("trade_review")} />
          {todoList ?? <EmptyState text="没有要处理的事。" />}
        </section>

        <section className="adm-dash-card" aria-label="顾客">
          <Head icon="users" title="顾客" />
          <Count n={d.customers} unit="位" />
          <p className="adm-dash-sub">{d.repeatCustomers ? <>回头客 <span className="adm-fig">{d.repeatCustomers}</span> 位</> : "还没有回头客"}</p>
          <div className="adm-dash-bar" role="img" aria-label={`回头客占 ${Math.round(repeatShare * 100)}%`}><span style={{ width: `${Math.max(repeatShare * 100, d.repeatCustomers ? 3 : 0)}%` }} /></div>
          <p className="adm-dash-legend"><i />回头客 <span className="adm-fig">{Math.round(repeatShare * 100)}%</span><i data-light="true" />新顾客</p>
        </section>

        <section className="adm-dash-card" aria-label="里程碑">
          <Head icon="flag" title="里程碑" aside={d.milestone ? shortDay(d.milestone.at) : undefined} />
          {d.milestone ? <b className="adm-dash-ms">{d.milestone.title}</b> : <p className="adm-dash-sub">第一单就是第一个里程碑。</p>}
          {d.next.title ? (
            <div className="adm-dash-next">
              <p className="adm-dash-sub">下一站：{d.next.title}{d.next.remainingFen ? <>，还差 <span className="adm-fig">{yuanText(d.next.remainingFen)}</span></> : null}</p>
              <div className="adm-dash-bar"><span style={{ width: `${Math.round(d.next.progress * 100)}%` }} /></div>
            </div>
          ) : <p className="adm-dash-sub">所有里程碑都达成了。</p>}
        </section>
      </div>

      <section className="adm-dash-card adm-dash-wide" aria-label={d.windowLabel}>
        <div className="adm-dash-wide-top">
          <div>
            <Head icon="chart" title={d.windowLabel} />
            <Yuan fen={d.windowFen} />
            {d.deltaPct !== null && d.deltaPct > 0 ? <span className="adm-dash-up">↗ 较前 30 天 +{d.deltaPct}%</span> : null}
          </div>
          <div className="adm-dash-wide-stats">
            <div><small>订单</small><b className="adm-fig">{d.windowOrders}</b></div>
            <div><small>平均每单</small><b className="adm-fig">{yuanText(d.avgFen, 0)}</b></div>
          </div>
        </div>
        {d.dayFen.some((v) => v > 0) ? <Area points={d.dayFen} label="每天的收入" height={150} /> : <p className="adm-dash-sub">第一单来了以后，这里会画出每天的收入。</p>}
      </section>

    </div>
  );
}
