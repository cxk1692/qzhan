// 商品 › 抽奖转盘（L7，2026-10-28，docs/refactor/phase5-lottery.md）。
// 一页五块：总开关和数字设置 → 本期活动（时间、文案；开始 / 结束 / 开新一期）→ 奖品和概率（保存校验、模拟 1 万次）
// → 中奖和发放（待确认的大奖：确认 / 作废写原因；退款扣回：已从退款扣除）→ 抽奖记录（邮箱打码、筛选、导出）。
// 现金打款在「合作伙伴和批发 › 推广员」那张每周打款清单里（同一张清单，类型显示「抽奖现金」）。
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

const yuan = (fen: number) => `¥${(Math.round(fen) / 100).toFixed(2)}`;
const day = (ms: number | null) => (ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const input = "mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[13px] text-white";
const btn = "rounded-full border border-white/20 px-3 py-1 text-[12px] font-bold text-white/85 disabled:opacity-40";
const goldBtn = "rounded-full px-3 py-1 text-[12px] font-bold text-black disabled:opacity-40";
const gold = { background: "linear-gradient(180deg, #e3c766, #c9a227)" };
const card = "rounded-[18px] border border-white/10 bg-white/[0.04] p-4";
const toLocal = (ms: number | null) => (ms ? new Date(ms - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : "");
const fromLocal = (s: string) => (s ? new Date(s).getTime() : null);

const SETTING_ROWS: { key: string; label: string; unit: string }[] = [
  { key: "lottery_min_paid_yuan", label: "一次付款超过", unit: "元可抽" },
  { key: "lottery_count_kinds", label: "计入类型（goods,gpt,open_card,recharge）", unit: "" },
  { key: "lottery_daily_draws_per_person", label: "每人每天最多抽", unit: "次" },
  { key: "lottery_chance_days", label: "抽奖机会有效", unit: "天" },
  { key: "lottery_approval_min_yuan", label: "现金多少起要确认", unit: "元" },
  { key: "lottery_cooling_days", label: "现金冷静期（交付后）", unit: "天" },
  { key: "lottery_cash_budget_day_yuan", label: "现金预算 / 天", unit: "元" },
  { key: "lottery_cash_budget_month_yuan", label: "现金预算 / 月", unit: "元" },
  { key: "lottery_coupon_budget_month_yuan", label: "购物券面额预算 / 月", unit: "元" },
  { key: "lottery_person_cash_days", label: "单人现金：几天内一次", unit: "天" },
  { key: "lottery_person_cash_max_yuan", label: "单人现金合计上限", unit: "元" },
  { key: "lottery_claim_days", label: "现金领取期限", unit: "天" },
  { key: "lottery_swap_ratio", label: "现金换券倍数", unit: "倍" },
  { key: "lottery_rate_guard_multiple", label: "中奖率超过设定几倍就暂停现金", unit: "倍" },
  { key: "lottery_agent_sites", label: "合作分站也能抽（0/1）", unit: "" },
  { key: "lottery_cash_paused", label: "现金奖暂停（0/1）", unit: "" },
  { key: "lottery_color_bg_from", label: "颜色：背景上", unit: "" },
  { key: "lottery_color_bg_mid", label: "颜色：背景中", unit: "" },
  { key: "lottery_color_bg_to", label: "颜色：背景下", unit: "" },
  { key: "lottery_color_cell", label: "颜色：中奖格", unit: "" },
  { key: "lottery_color_cell_alt", label: "颜色：中奖格（间隔）", unit: "" },
  { key: "lottery_color_none", label: "颜色：谢谢参与", unit: "" },
  { key: "lottery_color_gold", label: "颜色：金", unit: "" },
  { key: "lottery_color_gold_light", label: "颜色：浅金", unit: "" },
];
type PrizeIn = { cell: number; nameZh: string; nameEn: string; kind: "none" | "coupon" | "cash"; faceFen: number; minSpendFen: number; couponDays: number; oddsBp: number; quotaDay: number; quotaWeek: number; quotaMonth: number; needsApproval: boolean; grand: boolean };
const KIND_LABEL: Record<string, string> = { none: "谢谢参与", coupon: "购物券", cash: "现金" };
const STATUS_FILTERS: [string, string][] = [["approval", "待确认大奖"], ["", "全部"], ["pending", "待生效"], ["claimable", "可领取"], ["awaiting_payout", "待打款"], ["paid", "已打款"], ["clawed_back", "已扣回"], ["void", "已作废"]];

export function LotteryAdmin() {
  const qc = useQueryClient();
  const ov = useQuery({ queryKey: ["admin-lottery"], queryFn: () => api.adminLotteryOverview({}) });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["admin-lottery"] }); void qc.invalidateQueries({ queryKey: ["admin-lottery-rewards"] }); void qc.invalidateQueries({ queryKey: ["admin-lottery-draws"] }); };
  const run = async (fn: () => Promise<{ ok: boolean; reason: string }>, okText = "好了") => {
    if (busy) return;
    setBusy(true); setMsg("");
    try { const r = await fn(); setMsg(r.ok ? okText : r.reason); } finally { setBusy(false); refresh(); }
  };
  const d = ov.data?.ok ? ov.data : null;
  const cur = d?.current ?? null;

  return (
    <div className="space-y-5 text-white">
      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-[15px] font-black">抽奖转盘（总开关）：{d?.enabled ? <span className="text-emerald-300">已打开</span> : <span className="text-white/60">关着</span>}</p>
            <p className="mt-1 text-[12px] text-white/55">关着时前台没有入口、付款不生成抽奖机会，和以前完全一样。已经中的奖照常生效、打款和扣回。</p>
            {d ? <p className="mt-1 text-[12px] text-white/70">今天：抽 {d.today.draws} 次 · 中奖 {d.today.wins} · 现金 {yuan(d.today.cashFen)} / {yuan(d.budgets.cashDayFen)}　本月：现金 {yuan(d.month.cashFen)} / {yuan(d.budgets.cashMonthFen)} · 券面额 {yuan(d.month.couponFaceFen)} / {yuan(d.budgets.couponMonthFen)}</p> : null}
            {d && d.waitingApproval > 0 ? <p className="mt-1 text-[12px] text-amber-200">有 {d.waitingApproval} 个现金大奖等你确认（见下面「中奖和发放」）。</p> : null}
            {d && d.openDebts > 0 ? <p className="mt-1 text-[12px] text-amber-200">有 {d.openDebts} 笔奖品要从退款里扣回。</p> : null}
            {d && d.faqMissing > 0 ? (
              <p className="mt-1 text-[12px] text-amber-200">AI 客服还不会回答抽奖的问题。打开抽奖那天点：
                <button type="button" disabled={busy} className={`${btn} ml-1`} onClick={() => void run(() => api.adminLotteryAddFaq({}).then((r) => ({ ok: r.ok, reason: r.reason })), "抽奖问答已加进 AI 客服")}>加进 AI 客服问答</button>
              </p>
            ) : null}
          </div>
          <button type="button" disabled={busy || !d} className={d?.enabled ? btn : goldBtn} style={d?.enabled ? undefined : gold} onClick={() => {
            if (!window.confirm(d?.enabled ? "确定关掉抽奖吗？已经中的奖照常处理。" : "确定打开抽奖吗？打开后付款满条件的顾客马上能抽（记得先「开始本期」）。")) return;
            void run(() => api.adminUpdateSetting({ key: "lottery_enabled", value: d?.enabled ? "0" : "1" }), "开关已改");
          }}>{d?.enabled ? "关掉" : "打开"}</button>
        </div>
        {d ? <SettingsGrid values={d.settings} onSaved={refresh} /> : null}
      </section>

      {msg ? <p role="alert" className="rounded-[12px] bg-amber-500/15 px-3 py-2 text-[12.5px] text-amber-100">{msg}</p> : null}

      {d ? <CampaignCard key={cur?.id ?? 0} d={d} busy={busy} run={run} /> : null}
      {d && cur ? <PrizesCard key={`p-${cur.id}-${cur.status}`} campaignId={cur.id} status={cur.status} initial={d.prizes as PrizeIn[]} maxPrizeYuan={d.maxPrizeYuan} busy={busy} run={run} /> : null}
      <RewardsCard busy={busy} run={run} />
      <DrawsCard />
    </div>
  );
}

function SettingsGrid({ values, onSaved }: { values: Record<string, string>; onSaved: () => void }) {
  const [vals, setVals] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const save = async (key: string) => {
    const v = (vals[key] ?? "").trim();
    if (!v) return;
    const r = await api.adminUpdateSetting({ key, value: v });
    setMsg(r.ok ? "已保存" : r.reason);
    if (r.ok) { setVals((x) => ({ ...x, [key]: "" })); onSaved(); }
  };
  return (
    <div className="mt-4">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {SETTING_ROWS.map((r) => (
          <label key={r.key} className="block rounded-[12px] border border-white/10 p-2 text-[12px]">
            <span className="text-white/60">{r.label}（现在 {values[r.key] ?? "…"}{r.unit}）</span>
            <div className="flex gap-1">
              <input value={vals[r.key] ?? ""} onChange={(e) => setVals((x) => ({ ...x, [r.key]: e.target.value }))} className={input} placeholder={values[r.key] ?? ""} />
              <button type="button" className={`${btn} mt-1`} onClick={() => void save(r.key)}>存</button>
            </div>
          </label>
        ))}
      </div>
      {msg ? <p className="mt-2 text-[12px] text-amber-200">{msg}</p> : null}
    </div>
  );
}

type Run = (fn: () => Promise<{ ok: boolean; reason: string }>, okText?: string) => Promise<void>;
type Overview = NonNullable<Awaited<ReturnType<typeof api.adminLotteryOverview>>>;

function CampaignCard({ d, busy, run }: { d: Overview; busy: boolean; run: Run }) {
  const c = d.current;
  const [f, setF] = useState({ name: c?.name ?? "", startsAt: toLocal(c?.startsAt ?? null), endsAt: toLocal(c?.endsAt ?? null), titleZh: c?.titleZh ?? "", titleEn: c?.titleEn ?? "", noteZh: c?.noteZh ?? "", noteEn: c?.noteEn ?? "" });
  const STATUS: Record<string, string> = { draft: "草稿", active: "进行中", ended: "已结束" };
  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[15px] font-black">本期活动 {c ? `· ${c.name}（${STATUS[c.status] ?? c.status}）` : ""}{c?.oddsVersion ? <span className="ml-2 text-[11.5px] font-normal text-white/50">概率版本 {c.oddsVersion}</span> : null}</p>
        <div className="flex flex-wrap gap-2">
          {c?.status === "draft" ? <button type="button" disabled={busy} className={goldBtn} style={gold} onClick={() => { if (window.confirm("开始后奖品和概率就锁定了（只能加份数、延长时间、改文案）。确定开始吗？")) void run(() => api.adminLotteryStartCampaign({ id: c.id }), "本期已开始"); }}>开始本期</button> : null}
          {c?.status === "active" ? <button type="button" disabled={busy} className={btn} onClick={() => { if (window.confirm("确定结束本期吗？结束后顾客抽不了，直到你开始新一期。")) void run(() => api.adminLotteryEndCampaign({ id: c.id }), "本期已结束"); }}>结束本期</button> : null}
          {c?.status !== "draft" ? <button type="button" disabled={busy} className={btn} onClick={() => void run(() => api.adminLotteryNewCampaign({ name: "" }).then((r) => ({ ok: r.ok, reason: r.reason })), "新一期草稿已建好（复制了上期奖品）")}>开新一期</button> : null}
        </div>
      </div>
      {c && c.status !== "ended" ? (
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="text-[12px] text-white/60">名称<input className={input} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="text-[12px] text-white/60">中文标题<input className={input} value={f.titleZh} onChange={(e) => setF({ ...f, titleZh: e.target.value })} /></label>
          <label className="text-[12px] text-white/60">开始时间（空 = 开始后马上生效{c.status === "active" ? "；进行中不能改" : ""}）<input type="datetime-local" className={input} value={f.startsAt} disabled={c.status === "active"} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></label>
          <label className="text-[12px] text-white/60">结束时间（空 = 不设{c.status === "active" ? "；进行中只能延后" : ""}）<input type="datetime-local" className={input} value={f.endsAt} onChange={(e) => setF({ ...f, endsAt: e.target.value })} /></label>
          <label className="text-[12px] text-white/60">英文标题<input className={input} value={f.titleEn} onChange={(e) => setF({ ...f, titleEn: e.target.value })} /></label>
          <div />
          <label className="text-[12px] text-white/60">规则页补充说明（中文）<textarea className={input} rows={3} value={f.noteZh} onChange={(e) => setF({ ...f, noteZh: e.target.value })} /></label>
          <label className="text-[12px] text-white/60">规则页补充说明（英文）<textarea className={input} rows={3} value={f.noteEn} onChange={(e) => setF({ ...f, noteEn: e.target.value })} /></label>
          <div className="sm:col-span-2"><button type="button" disabled={busy} className={goldBtn} style={gold} onClick={() => void run(() => api.adminLotterySaveCampaign({ id: c.id, name: f.name, startsAt: fromLocal(f.startsAt), endsAt: fromLocal(f.endsAt), titleZh: f.titleZh, titleEn: f.titleEn, noteZh: f.noteZh, noteEn: f.noteEn }), "活动设置已保存")}>保存活动设置</button></div>
        </div>
      ) : null}
      <p className="mt-3 text-[11.5px] text-white/45">首页横幅：在「店铺设置 › 横幅和公告」新建一条，「点了去哪里」选站内页面 <code>#/lottery</code>，只投主站。</p>
    </section>
  );
}

function PrizesCard({ campaignId, status, initial, maxPrizeYuan, busy, run }: { campaignId: number; status: string; initial: PrizeIn[]; maxPrizeYuan: number; busy: boolean; run: Run }) {
  const [rows, setRows] = useState<PrizeIn[]>(initial);
  const [ppd, setPpd] = useState("50");
  const [sim, setSim] = useState<Awaited<ReturnType<typeof api.adminLotterySimulate>> | null>(null);
  useEffect(() => setRows(initial), [initial]);
  const locked = status !== "draft";
  const sum = rows.reduce((t, p) => t + p.oddsBp, 0);
  const set = (cell: number, patch: Partial<PrizeIn>) => setRows((rs) => rs.map((p) => (p.cell === cell ? { ...p, ...patch } : p)));
  const num = (v: string) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return (
    <section className={card}>
      <p className="text-[15px] font-black">奖品和概率（8 格）</p>
      <p className="mt-1 text-[12px] text-white/55">{locked ? "本期进行中：奖品和概率已锁定，只能加份数、改名字。要改奖品请「结束本期」再「开新一期」。" : `草稿可以随便改。保存时检查：概率合计正好 100%、最高奖不超过 ¥${maxPrizeYuan.toLocaleString()}、至少一格「谢谢参与」。份数 0 = 不限。`}</p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[980px] text-left text-[12px]">
          <thead className="text-white/50"><tr><th>格</th><th>名称（中 / 英）</th><th>类型</th><th>面额（元）</th><th>券门槛（元）</th><th>券天数</th><th>概率 %</th><th>每天</th><th>每周</th><th>每月</th><th>需确认</th><th>大奖</th></tr></thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.cell} className="border-t border-white/10 align-top">
                <td className="py-1.5">{p.cell + 1}</td>
                <td><input className={input} value={p.nameZh} onChange={(e) => set(p.cell, { nameZh: e.target.value })} /><input className={input} value={p.nameEn} placeholder="English" onChange={(e) => set(p.cell, { nameEn: e.target.value })} /></td>
                <td><select className={input} disabled={locked} value={p.kind} onChange={(e) => set(p.cell, { kind: e.target.value as PrizeIn["kind"] })}>{Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
                <td><input className={input} disabled={locked} value={p.faceFen / 100} onChange={(e) => set(p.cell, { faceFen: Math.round(num(e.target.value) * 100) })} /></td>
                <td><input className={input} disabled={locked || p.kind !== "coupon"} value={p.minSpendFen / 100} onChange={(e) => set(p.cell, { minSpendFen: Math.round(num(e.target.value) * 100) })} /></td>
                <td><input className={input} disabled={locked || p.kind !== "coupon"} value={p.couponDays} onChange={(e) => set(p.cell, { couponDays: Math.round(num(e.target.value)) })} /></td>
                <td><input className={input} disabled={locked} value={p.oddsBp / 100} onChange={(e) => set(p.cell, { oddsBp: Math.round(num(e.target.value) * 100) })} /></td>
                <td><input className={input} value={p.quotaDay} onChange={(e) => set(p.cell, { quotaDay: Math.round(num(e.target.value)) })} /></td>
                <td><input className={input} value={p.quotaWeek} onChange={(e) => set(p.cell, { quotaWeek: Math.round(num(e.target.value)) })} /></td>
                <td><input className={input} value={p.quotaMonth} onChange={(e) => set(p.cell, { quotaMonth: Math.round(num(e.target.value)) })} /></td>
                <td className="pt-3"><input type="checkbox" disabled={locked} checked={p.needsApproval} onChange={(e) => set(p.cell, { needsApproval: e.target.checked })} /></td>
                <td className="pt-3"><input type="checkbox" disabled={locked} checked={p.grand} onChange={(e) => set(p.cell, { grand: e.target.checked })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={`mt-2 text-[12px] ${sum === 10000 ? "text-white/60" : "text-red-300"}`}>概率合计 {(sum / 100).toFixed(2)}%</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy || status === "ended"} className={goldBtn} style={gold} onClick={() => void run(() => api.adminLotterySavePrizes({ campaignId, prizes: rows }), "奖品已保存")}>保存奖品</button>
        <span className="text-[12px] text-white/60">每天约</span>
        <input className="w-20 rounded-[10px] border border-white/15 bg-black/40 px-2 py-1 text-[12px]" value={ppd} onChange={(e) => setPpd(e.target.value)} />
        <span className="text-[12px] text-white/60">笔付款</span>
        <button type="button" disabled={busy} className={btn} onClick={async () => setSim(await api.adminLotterySimulate({ prizes: rows, paymentsPerDay: Math.max(1, Math.round(num(ppd))) }))}>模拟 1 万次</button>
      </div>
      {sim ? (
        sim.ok ? (
          <div className={`mt-3 rounded-[12px] border p-3 text-[12px] ${sim.tooRich ? "border-red-400/60 bg-red-500/10 text-red-100" : "border-white/10 text-white/75"}`}>
            <p>每次平均价值 {yuan(sim.avgValueFen)}（现金 {yuan(sim.avgCashFen)} + 券 {yuan(sim.avgCouponFen)}，券按 3 成使用算）{sim.tooRich ? " —— 超过付款门槛的 10%，偏贵" : ""}</p>
            <p>按每天 {ppd} 笔、扣掉份数和预算后，每月约：现金 {yuan(sim.monthCashFen)}，券面额 {yuan(sim.monthCouponFaceFen)}，成本约 {yuan(sim.monthCostFen)}</p>
            <p className="mt-1 text-white/55">1 万次里各格：{sim.perCell.map((c) => `${c.name} ${c.hits}`).join("，")}</p>
          </div>
        ) : <p className="mt-2 text-[12px] text-red-300">{sim.reason}</p>
      ) : null}
    </section>
  );
}

function RewardsCard({ busy, run }: { busy: boolean; run: Run }) {
  const [status, setStatus] = useState("approval");
  const q = useQuery({ queryKey: ["admin-lottery-rewards", status], queryFn: () => api.adminLotteryRewards({ status, limit: 300 }) });
  const rows = q.data?.ok ? q.data.rows : [];
  return (
    <section className={card}>
      <p className="text-[15px] font-black">中奖和发放</p>
      <p className="mt-1 text-[12px] text-white/55">≥ 设定金额的现金、风险分 30–49 的现金要你确认后顾客才能领。作废要写原因。退款时已用的券 / 已打的现金会变成「已扣回」，请从那次退款里扣掉，扣好后点「已从退款扣除」。现金打款在「合作伙伴和批发 › 推广员」的每周打款清单里。</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {STATUS_FILTERS.map(([k, v]) => <button key={k} type="button" className={status === k ? goldBtn : btn} style={status === k ? gold : undefined} onClick={() => setStatus(k)}>{v}</button>)}
      </div>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[860px] text-left text-[12px]">
          <thead className="text-white/50"><tr><th className="py-1">时间</th><th>邮箱</th><th>奖品</th><th>状态</th><th>说明</th><th>操作</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-white/10 align-top">
                <td className="py-1.5">{day(r.at)}</td>
                <td>{r.email}</td>
                <td>{r.name} · {yuan(r.faceFen)}{r.swappedFromFen ? `（现金 ${yuan(r.swappedFromFen)} 换的）` : ""}{r.couponCode ? <div className="font-mono text-white/50">{r.couponCode}{r.couponUsed ? " · 已用" : ""}</div> : null}</td>
                <td>{r.statusText}{r.needsApproval ? <div className="text-amber-200">待确认：{r.approvalReason}</div> : null}{r.debtFen > 0 ? <div className="text-amber-200">要从退款扣 {yuan(r.debtFen)}</div> : null}</td>
                <td className="max-w-[220px] text-white/55">{r.note}{r.payableState ? ` 应付：${r.payableState}` : ""}</td>
                <td className="space-x-1 whitespace-nowrap">
                  {r.needsApproval ? <button type="button" disabled={busy} className={goldBtn} style={gold} onClick={() => { if (window.confirm(`确认发 ${r.name}（${yuan(r.faceFen)}）给 ${r.email}？`)) void run(() => api.adminLotteryDecide({ rewardId: r.id, decision: "approve", reason: "" }), "已确认"); }}>确认</button> : null}
                  {["pending", "available", "awaiting_approval", "claimable"].includes(r.status) ? <button type="button" disabled={busy} className={btn} onClick={() => { const why = window.prompt("作废原因（会记进操作记录）："); if (why && why.trim()) void run(() => api.adminLotteryDecide({ rewardId: r.id, decision: "void", reason: why.trim() }), "已作废"); }}>作废</button> : null}
                  {r.status === "clawed_back" && r.debtFen > 0 ? <button type="button" disabled={busy} className={btn} onClick={() => { if (window.confirm(`确认已经从退款里少退了 ${yuan(r.debtFen)}？`)) void run(() => api.adminLotterySettleDebt({ rewardId: r.id, note: "" }), "已记为从退款扣除"); }}>已从退款扣除</button> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 ? <p className="mt-2 text-[12px] text-white/50">没有。</p> : null}
      </div>
    </section>
  );
}

function DrawsCard() {
  const [outcome, setOutcome] = useState<"" | "won" | "none" | "downgraded">("");
  const [email, setEmail] = useState("");
  const q = useQuery({ queryKey: ["admin-lottery-draws", outcome, email], queryFn: () => api.adminLotteryDraws({ outcome, email, limit: 200, csv: false }) });
  const rows = q.data?.ok ? q.data.rows : [];
  const exportCsv = async () => {
    const r = await api.adminLotteryDraws({ outcome, email, limit: 5000, csv: true });
    if (!r.ok) return;
    const blob = new Blob([`﻿${r.csv}`], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `lottery-draws-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[15px] font-black">抽奖记录</p>
        <button type="button" className={btn} onClick={() => void exportCsv()}>导出 CSV</button>
      </div>
      <div className="mt-2 flex flex-wrap gap-2 text-[12px]">
        <select className="rounded-[10px] border border-white/15 bg-black/40 px-2 py-1" value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)}>
          <option value="">全部结果</option><option value="won">中奖</option><option value="none">谢谢参与</option><option value="downgraded">抽中但已抽完</option>
        </select>
        <input className="rounded-[10px] border border-white/15 bg-black/40 px-2 py-1" placeholder="按完整邮箱筛选" value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-[12px]">
          <thead className="text-white/50"><tr><th className="py-1">时间</th><th>邮箱</th><th>格</th><th>奖品</th><th>结果</th><th>随机数</th><th>概率版本</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-white/10">
                <td className="py-1.5">{day(r.at)}</td><td>{r.email}</td><td>{r.cell + 1}</td><td>{r.prize}</td>
                <td>{r.outcome === "won" ? "中奖" : r.outcome === "none" ? "谢谢参与" : `已抽完（${r.downgrade}）`}{r.rewardStatus ? ` · ${r.rewardStatus}` : ""}</td>
                <td>{r.roll}</td><td>{r.oddsVersion}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
