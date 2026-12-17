// 待打款（2026-10-27）：所有合作伙伴、所有周期里合作伙伴已经确认、还没打款的结算单，一张表。
// 收款账户店主看全（可以复制）；「标记已打款」用原来的 adminMarkSettlementPaid（要动态验证码，记审计，给合作伙伴发邮件）。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";

export const PENDING_PAYOUTS_KEY = ["admin-pending-payouts"] as const;
type Payout = Awaited<ReturnType<typeof api.adminListPendingPayouts>>["payouts"][number];

function money(value: string | number): string {
  const amount = Number(value || 0);
  return `¥${Number.isFinite(amount) ? amount.toFixed(2) : "0.00"}`;
}
function when(value: number | null): string {
  if (value == null) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}
function period(p: Payout): string {
  if (!p.periodStart) return p.weekKey || "—";
  return `${p.weekKey}（${new Date(p.periodStart).toLocaleDateString()} 至 ${new Date(p.periodEnd - 86400000).toLocaleDateString()}）`;
}

export function PendingPayouts() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: PENDING_PAYOUTS_KEY, queryFn: () => api.adminListPendingPayouts({}), retry: false });
  const [message, setMessage] = useState("");
  const [confirming, setConfirming] = useState<Payout | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = q.data?.payouts ?? [];

  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); setMessage("收款账户已复制"); } catch { setMessage("复制失败，请长按账户手动复制"); }
  };
  const markPaid = async (p: Payout) => {
    setConfirming(null);
    setBusy(true);
    try {
      const result = await api.adminMarkSettlementPaid({ settlementId: p.id });
      setMessage(result.ok ? `已标记打款：${p.agentName} ${money(p.amount)}，已发邮件通知合作伙伴` : result.reason || "标记失败");
      await Promise.all([qc.invalidateQueries({ queryKey: PENDING_PAYOUTS_KEY }), qc.invalidateQueries({ queryKey: ["admin-agents"] })]);
    } catch { setMessage("标记失败，请检查网络后重试"); } finally { setBusy(false); }
  };

  return (
    <section className="mt-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-[16px] border p-4" style={{ borderColor: "rgba(201,162,39,0.45)", background: "rgba(201,162,39,0.07)" }}><p className="text-[11px] font-bold text-white/55">待打款合计</p><p className="mt-2 text-[26px] font-black" style={{ color: GOLD_HI }}>{money(q.data?.total ?? 0)}</p></div>
        <div className="rounded-[16px] border border-white/10 bg-white/[0.045] p-4"><p className="text-[11px] font-bold text-white/45">待打款笔数</p><p className="mt-2 text-[26px] font-black text-white">{q.data?.count ?? 0} 笔</p></div>
      </div>
      <p className="mt-3 text-[11.5px] leading-relaxed text-white/45">这里是合作伙伴已经确认（选好收款方式、填好账户）、还没打款的结算单，所有合作伙伴所有周期都在。打完款点「标记已打款」，这一行就会消失，合作伙伴会收到邮件。</p>
      {q.data?.accountsMasked ? <p className="mt-2 rounded-[12px] border border-amber-300/25 bg-amber-400/[0.07] px-3 py-2 text-[11.5px] text-amber-100">收款账户只有店主能看全，这里打了码。</p> : null}
      {message ? <p role="status" aria-live="polite" className="mt-3 rounded-[12px] border border-white/10 bg-white/[0.05] px-4 py-3 text-[12.5px] font-bold text-white/85">{message}</p> : null}
      {q.isPending ? <p className="mt-4 text-[12px] text-white/45">正在加载待打款…</p> : null}
      {q.isError || q.data?.ok === false ? <p role="alert" className="mt-4 rounded-[14px] border border-red-400/30 bg-red-500/10 p-3 text-[12px] text-red-200">待打款加载失败：{q.data?.reason || "请刷新后重试"}</p> : null}

      <div className="mt-4 space-y-2">
        {rows.map((p) => (
          <article key={p.id} className="rounded-[16px] border border-white/10 bg-white/[0.04] p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2"><h3 className="text-[14px] font-black text-white">{p.agentName}</h3><span className="text-[11px] font-bold" style={{ color: GOLD_HI }}>专属码 {p.refCode || "—"} · ID {p.agentNumber}</span>{p.agentArchived ? <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10.5px] font-black text-white/60">已归档</span> : null}{p.autoConfirmed ? <span className="rounded-full bg-amber-300/15 px-2 py-0.5 text-[10.5px] font-black text-amber-100">48 小时自动确认</span> : null}</div>
                <p className="mt-1 text-[11px] text-white/45">周期 {period(p)} · 确认于 {when(p.confirmedAt)}</p>
                <p className="mt-0.5 break-all text-[10.5px] text-white/35">{p.id}</p>
              </div>
              <p className="text-[20px] font-black text-white">{money(p.amount)}</p>
            </div>
            <div className="mt-3 grid gap-3 border-t border-white/[0.07] pt-3 sm:grid-cols-[160px_minmax(0,1fr)_auto] sm:items-end">
              <div><p className="text-[11px] text-white/40">收款方式</p><p className="mt-0.5 text-[12.5px] font-bold text-white/85">{p.payoutMethod || "合作伙伴没选（自动确认）"}</p></div>
              <div className="min-w-0"><p className="text-[11px] text-white/40">收款账户</p><div className="mt-0.5 flex flex-wrap items-center gap-2"><code className="select-all break-all rounded-[8px] bg-black/40 px-2 py-1 text-[12.5px] font-bold text-white">{p.payoutAccount || "合作伙伴没填，先联系合作伙伴"}</code>{p.payoutAccount && !q.data?.accountsMasked ? <button type="button" onClick={() => void copy(p.payoutAccount)} className="rounded-full border border-white/20 px-3 py-1 text-[11px] font-bold text-white/75">复制</button> : null}</div></div>
              <button type="button" disabled={busy} onClick={() => setConfirming(p)} className="rounded-full px-4 py-2.5 text-[12.5px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>标记已打款</button>
            </div>
          </article>
        ))}
        {!q.isPending && rows.length === 0 && q.data?.ok !== false ? <p className="rounded-[16px] border border-dashed border-white/15 px-4 py-9 text-center text-[12px] text-white/45">没有待打款的结算单</p> : null}
      </div>

      {confirming ? (
        <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/75 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="确认已打款">
          <div className="w-full max-w-md rounded-[22px] border border-white/15 bg-[#121316] p-5">
            <h2 className="font-display text-[18px] font-black">确认已经打款</h2>
            <p className="mt-2 whitespace-pre-line text-[12.5px] leading-relaxed text-white/60">{`${confirming.agentName}（专属码 ${confirming.refCode || "—"}）\n周期：${confirming.weekKey || "—"}\n金额：${money(confirming.amount)}\n收款：${confirming.payoutMethod || "—"} ${confirming.payoutAccount || ""}\n\n请确认钱已经打出去了。标记后结算单变成「已结算」，合作伙伴会收到邮件，不能撤回。需要再输入一次动态验证码。`}</p>
            <div className="mt-5 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setConfirming(null)} className="rounded-full border border-white/20 px-4 py-2.5 text-[12px] font-bold text-white/80">取消</button>
              <button type="button" disabled={busy} onClick={() => void markPaid(confirming)} className="rounded-full px-4 py-2.5 text-[12.5px] font-black text-black disabled:opacity-40" style={{ background: GOLD_HI }}>确认已打款</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
