// 收入页最上面（后台重整第 7 步，方案页「收入：今天 / 30 天 / 自定义、退款、收款方式」）：选一段时间，看收了多少、退了多少、
// 净收入，按收款方式分开。口径和收入报表一样（adminFinanceDashboard：已付款的单算实收，退款以「已到账」为准，演练单不算）。
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { financeDashboardApi } from "../api";
import { Field, Money, Panel, Skeleton, Stat } from "./ui";

type Range = "today" | "7d" | "30d" | "custom";
const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export function IncomeSummary({ onReport }: { onReport?: () => void }) {
  const [range, setRange] = useState<Range>("30d");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const today = startOfDay(new Date());
  const span = range === "today" ? { startDate: today }
    : range === "7d" ? { startDate: today - 6 * DAY }
    : range === "30d" ? { startDate: today - 29 * DAY }
    : { startDate: from ? new Date(`${from}T00:00:00`).getTime() : undefined, endDate: to ? new Date(`${to}T23:59:59.999`).getTime() : undefined };
  const q = useQuery({ queryKey: ["admin-income", span.startDate ?? 0, "endDate" in span ? span.endDate ?? 0 : 0], queryFn: () => financeDashboardApi.adminFinanceDashboard({ ...span, pageSize: 1 }) });
  const sum = q.data?.ok ? q.data.summary : null;
  const methods = q.data?.methodBreakdown ?? [];
  const fen = (yuan: number) => Math.round(yuan * 100);
  return (
    <Panel className="adm-income" aria-label="收入">
      <div className="adm-prod-tabs" aria-label="时间">{([["today", "今天"], ["7d", "最近 7 天"], ["30d", "最近 30 天"], ["custom", "自己选"]] as const).map(([k, label]) => (
        <button key={k} type="button" aria-pressed={range === k} data-on={range === k ? "true" : "false"} onClick={() => setRange(k)}>{label}</button>
      ))}</div>
      {range === "custom" ? <div className="adm-orders-dates">
        <Field label="从">{(id) => <input id={id} className="adm-input" type="date" aria-label="收入开始日期" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
        <Field label="到">{(id) => <input id={id} className="adm-input" type="date" aria-label="收入结束日期" value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
      </div> : null}
      {q.isLoading ? <Skeleton lines={3} tall /> : !sum ? <p role="alert" className="adm-prod-msg">收入读不出来：{q.data?.reason ?? "网络不太好，稍后再试"}</p> : (
        <>
          <div className="adm-income-hero">
            <span className="adm-stat-label">净收入（收到的钱减去已到账的退款）</span>
            <Money fen={fen(sum.netRevenue)} size="xl" />
          </div>
          <div className="adm-income-stats">
            <Stat label="收到的钱" value={<Money fen={fen(sum.totalRevenue)} size="md" />} sub={`${methods.reduce((n, m) => n + m.orderCount, 0)} 单付了钱`} />
            <Stat label="退款" value={<Money fen={fen(sum.refundTotal)} size="md" />} sub={`${sum.refundCount} 笔已到账`} />
            <Stat label="还没确认到账" value={<Money fen={fen(sum.pendingAmount)} size="md" />} sub="顾客下了单、钱还没确认" />
          </div>
          <div className="adm-income-methods">
            <span className="adm-stat-label">按收款方式</span>
            {methods.length ? methods.map((m) => (
              <div key={m.method} className="adm-income-method">
                <span>{m.name}</span>
                <span className="adm-income-bar" aria-hidden="true"><i style={{ width: `${Math.max(2, m.share)}%` }} /></span>
                <span className="adm-fig">¥{m.revenue.toFixed(2)} · {m.orderCount} 单</span>
              </div>
            )) : <p className="adm-field-hint">这段时间还没有收到钱。</p>}
          </div>
          {onReport ? <button type="button" className="adm-b" data-kind="text" data-size="sm" onClick={onReport}>按天、按商品看 → 收入报表</button> : null}
        </>
      )}
    </Panel>
  );
}
