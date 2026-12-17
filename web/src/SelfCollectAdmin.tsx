// 合作伙伴和批发 › 合作伙伴自有收款（L5, docs/refactor/phase5-self-collect.md；后台改版风格 B）。
// 总开关、每个合作伙伴的开关和收款方式、记充值、改上限和保证金、冻结、待生效的收款资料（在「延迟生效」提前放行）、
// 自收款单（「实际收到」只算扣到的平台应得）、扣不到平台应得的单、投诉和赔付、实例归属、马上处理一次。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";
const field = "mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[12.5px] text-white";
const btn = "rounded-full border border-white/25 px-3 py-1.5 text-[11.5px] font-bold text-white/85 disabled:opacity-50";
const goldBtn = { background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` };
const box = "rounded-[20px] border border-white/10 bg-white/[0.04] p-4";
const msgOf = (reason: string) => reason.replace(/^[a-z_]+: /, "");
const yuan = (fen: number | null | undefined) => (fen == null ? "—" : `¥${(fen / 100).toFixed(2)}`);
const fmt = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false }) : "—");
const METHODS: { key: "qr_alipay" | "qr_wechat" | "usdt" | "alipay" | "gateway"; label: string }[] = [
  { key: "qr_alipay", label: "支付宝收款码" }, { key: "qr_wechat", label: "微信收款码" }, { key: "usdt", label: "USDT（EVM 0x）" }, { key: "alipay", label: "支付宝官方" }, { key: "gateway", label: "虎皮椒 / ZPay" },
];
type Draft = { enabled: boolean; methods: string[]; deposit: string; usdtOnly: string; ordersDay: string; yuanDay: string; qtySpec: string; notes: string };

export function SelfCollectAdmin() {
  const qc = useQueryClient();
  const ov = useQuery({ queryKey: ["admin-sc"], queryFn: () => api.adminScOverview({}), refetchInterval: 30_000 });
  const [tab, setTab] = useState<"agents" | "orders" | "complaints">("agents");
  const orders = useQuery({ queryKey: ["admin-sc-orders"], queryFn: () => api.adminScOrders({ limit: 200 }), enabled: tab === "orders" });
  const complaints = useQuery({ queryKey: ["admin-sc-complaints"], queryFn: () => api.adminScComplaints({ status: "open" }), enabled: tab === "complaints" });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [topup, setTopup] = useState<Record<number, { amount: string; note: string }>>({});
  const [comp, setComp] = useState<Record<string, { amount: string; note: string }>>({});
  const [owner, setOwner] = useState({ instanceKey: "", agentId: "" });
  const refresh = () => { for (const k of ["admin-sc", "admin-sc-orders", "admin-sc-complaints"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const run = async (label: string, fn: () => Promise<{ ok: boolean; reason: string }>) => {
    setBusy(true); setMsg(`${label}…`);
    try { const r = await fn(); setMsg(r.ok ? `${label}：完成` : `${label}：${msgOf(r.reason)}`); } catch { setMsg(`${label}：网络错误`); }
    setBusy(false); refresh();
  };
  const d = ov.data;
  if (!d) return <p className="mt-4 text-[13px] text-white/60">{ov.isLoading ? "加载中…" : "读不到自有收款设置"}</p>;
  if (!d.ok) return <p className="mt-4 text-[13px] text-red-300">{msgOf(d.reason)}</p>;
  const draftOf = (a: (typeof d.agents)[number]): Draft => drafts[a.agentId] ?? {
    enabled: a.enabled, methods: a.methods, deposit: (a.depositRequiredFen / 100).toFixed(0), usdtOnly: a.usdtOnlyThresholdFen != null ? String(a.usdtOnlyThresholdFen / 100) : "",
    ordersDay: String(a.limits.ordersDay), yuanDay: String(a.limits.fenDay / 100), qtySpec: String(a.limits.qtySpecDay), notes: a.notes,
  };
  const setDraft = (id: number, patch: Partial<Draft>, base: Draft) => setDrafts({ ...drafts, [id]: { ...base, ...patch } });
  const num = (s: string) => (s.trim() === "" ? null : Number(s));

  return (
    <div className="mt-4 space-y-4">
      <div className={box}>
        <h1 className="font-display text-[22px] font-black" style={{ color: GOLD_HI }}>合作伙伴自有收款</h1>
        <p className="mt-1 text-[11.5px] leading-relaxed text-white/55">合作伙伴在自己网站上直接收顾客的钱，平台应得（顾客实付 − 合作分成）下单时从合作伙伴预存里冻结，确认收款时扣掉，取消时放回。保证金（默认 ¥1,000）只用于赔付顾客投诉。改收款资料要动态码，24 小时后生效（可在「延迟生效」提前放行）。第一版只开卡密类商品。</p>
        {msg ? <p role="status" className="mt-2 text-[12px] font-semibold" style={{ color: GOLD_HI }}>{msg}</p> : null}
        <div className="mt-3 flex flex-wrap items-center gap-3 text-[12.5px] text-white/80">
          <label className="flex items-center gap-2"><input type="checkbox" checked={d.on} disabled={busy} onChange={() => { if (window.confirm(d.on ? "关掉合作伙伴自有收款？顾客马上看不到合作伙伴的收款方式（已下的单照常处理）。" : "打开合作伙伴自有收款？只有你开通了的合作伙伴、在他们自己的网站上才会出现。")) void run("总开关", () => api.adminUpdateSetting({ key: "agent_self_collect_enabled", value: d.on ? "0" : "1" })); }} className="h-4 w-4" />总开关（要动态码）</label>
          <button type="button" className={btn} disabled={busy} onClick={() => void run("马上处理一次", async () => { const r = await api.adminScTick({}); return { ok: r.ok, reason: r.ok ? `取消 ${r.cancelled}，投诉到期 ${r.escalated}，升档 ${r.upgraded}` : r.reason }; })}>马上处理一次（超时 / 投诉 / 升档）</button>
        </div>
        {d.pendingChanges.length ? (
          <div className="mt-3 rounded-[14px] border border-white/10 bg-black/30 p-3 text-[12px] text-white/70">
            <b className="text-white">等待生效的收款资料</b>（在「安全和系统 › 延迟生效」提前放行或撤销）
            {d.pendingChanges.map((c) => <p key={c.id}>合作伙伴 #{c.ownerId} · {c.summary} · {fmt(c.effectiveAt)} · {c.id}</p>)}
          </div>
        ) : null}
        <div className="mt-3 flex gap-2">
          {([["agents", "合作伙伴"], ["orders", "自收款单"], ["complaints", "投诉和赔付"]] as const).map(([k, l]) => <button key={k} type="button" className={tab === k ? "rounded-full px-3 py-1.5 text-[11.5px] font-black text-black" : btn} style={tab === k ? goldBtn : undefined} onClick={() => setTab(k)}>{l}</button>)}
        </div>
      </div>

      {tab === "agents" && d.agents.map((a) => {
        const dr = draftOf(a);
        const tp = topup[a.agentId] ?? { amount: "", note: "" };
        return (
          <div key={a.agentId} className={box}>
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-white/80">
              <b className="text-[14px] text-white">{a.name}</b><span className="text-white/45">#{a.agentId} · {a.refCode} · {a.domain || "没有域名"}</span>
              {a.frozen ? <span className="rounded-full bg-red-500/20 px-2 py-0.5 text-red-200">已冻结：{a.frozenReason}</span> : null}
              {a.manualPaused ? <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-amber-200">手动收款暂停：{a.manualPausedReason}</span> : null}
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 text-[12px] md:grid-cols-6">
              {[["可用", yuan(a.availableFen)], ["冻结", yuan(a.frozenFen)], ["保证金", `${yuan(a.depositFen)} / ${yuan(a.depositRequiredFen)}`], ["待合作伙伴确认", String(a.waiting)], ["扣不到应得", String(a.unfunded)], ["未结投诉", String(a.openComplaints)]].map(([l, v]) => (
                <div key={l} className="rounded-[12px] border border-white/10 bg-black/30 p-2"><p className="text-[10.5px] text-white/50">{l}</p><p className="font-display text-[15px] font-black text-white">{v}</p></div>
              ))}
            </div>
            <p className="mt-2 text-[12px] text-white/60">顾客现在能用：{a.usable.length ? a.usable.map((m) => METHODS.find((x) => x.key === m)?.label ?? m).join("、") : `没有（${a.why || "还没有生效的收款资料"}）`}</p>
            <div className="mt-2 grid gap-2 text-[12px] text-white/75 md:grid-cols-4">
              <label className="flex items-center gap-2"><input type="checkbox" checked={dr.enabled} onChange={(e) => setDraft(a.agentId, { enabled: e.target.checked }, dr)} />给这个合作伙伴开自有收款</label>
              <div className="md:col-span-3 flex flex-wrap gap-3">{METHODS.map((m) => <label key={m.key} className="flex items-center gap-1"><input type="checkbox" checked={dr.methods.includes(m.key)} onChange={(e) => setDraft(a.agentId, { methods: e.target.checked ? [...dr.methods, m.key] : dr.methods.filter((x) => x !== m.key) }, dr)} />{m.label}</label>)}</div>
              <label>保证金（元）<input className={field} inputMode="numeric" value={dr.deposit} onChange={(e) => setDraft(a.agentId, { deposit: e.target.value }, dr)} /></label>
              <label>收款码每天单数<input className={field} inputMode="numeric" value={dr.ordersDay} onChange={(e) => setDraft(a.agentId, { ordersDay: e.target.value }, dr)} /></label>
              <label>收款码每天金额（元）<input className={field} inputMode="numeric" value={dr.yuanDay} onChange={(e) => setDraft(a.agentId, { yuanDay: e.target.value }, dr)} /></label>
              <label>每个规格每天件数<input className={field} inputMode="numeric" value={dr.qtySpec} onChange={(e) => setDraft(a.agentId, { qtySpec: e.target.value }, dr)} /></label>
              <label>满额只能 USDT（元，空 = 平台的）<input className={field} inputMode="numeric" value={dr.usdtOnly} onChange={(e) => setDraft(a.agentId, { usdtOnly: e.target.value }, dr)} /></label>
              <label className="md:col-span-3">备注<input className={field} value={dr.notes} onChange={(e) => setDraft(a.agentId, { notes: e.target.value }, dr)} /></label>
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" disabled={busy} className="rounded-full px-4 py-1.5 text-[11.5px] font-black text-black" style={goldBtn} onClick={() => void run(`保存 ${a.name}`, () => api.adminScSaveAgent({
                agentId: a.agentId, enabled: dr.enabled, methods: dr.methods as never, depositRequiredYuan: num(dr.deposit), usdtOnlyThresholdYuan: num(dr.usdtOnly),
                limitOrdersDay: num(dr.ordersDay), limitYuanDay: num(dr.yuanDay), limitQtySpecDay: num(dr.qtySpec), notes: dr.notes,
              }))}>保存</button>
              {a.frozen || a.manualPaused ? <button type="button" disabled={busy} className={btn} onClick={() => void run("解除冻结", () => api.adminScUnfreeze({ agentId: a.agentId }))}>解除冻结 / 恢复手动收款</button>
                : <button type="button" disabled={busy} className={btn} onClick={() => { const reason = window.prompt("冻结原因（合作伙伴会收到邮件）"); if (reason) void run("冻结", () => api.adminScFreeze({ agentId: a.agentId, reason })); }}>冻结</button>}
            </div>
            <div className="mt-3 grid gap-2 text-[12px] text-white/75 md:grid-cols-4">
              <label>记充值（元）<input className={field} inputMode="decimal" value={tp.amount} onChange={(e) => setTopup({ ...topup, [a.agentId]: { ...tp, amount: e.target.value } })} /></label>
              <label className="md:col-span-2">备注（转账单号等）<input className={field} value={tp.note} onChange={(e) => setTopup({ ...topup, [a.agentId]: { ...tp, note: e.target.value } })} /></label>
              <button type="button" disabled={busy || !(Number(tp.amount) > 0) || !tp.note.trim()} className={`${btn} self-end`} onClick={() => void run("记充值", async () => { const r = await api.adminScRecordTopup({ agentId: a.agentId, amountYuan: Number(tp.amount), note: tp.note }); return { ok: r.ok, reason: r.ok ? `保证金 ${yuan(r.depositFen)}，预存 ${yuan(r.prepayFen)}` : r.reason }; })}>记充值（先补保证金）</button>
            </div>
            <button type="button" disabled={busy} className={`${btn} mt-2`} onClick={() => { const v = window.prompt("调整预存余额（元，负数 = 提现 / 扣减）"); const note = v ? window.prompt("原因") : null; if (v && note) void run("调整余额", () => api.adminScAdjust({ agentId: a.agentId, account: "prepay", amountYuan: Number(v), note })); }}>调整预存 / 提现（只有所有者）</button>
          </div>
        );
      })}
      {tab === "agents" ? (
        <div className={box}>
          <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>收款实例的归属合作伙伴</h2>
          <p className="mt-1 text-[11.5px] text-white/50">把一个支付宝 / 虎皮椒 / ZPay 实例设成某个合作伙伴的（0 = 平台的）。合作伙伴的实例只在那个合作伙伴的网站上出现，回调只确认那个合作伙伴的订单，永远不会被平台当成当前支付宝账号。</p>
          <div className="mt-2 grid gap-2 md:grid-cols-3">
            <input className={field} placeholder="实例 key" value={owner.instanceKey} onChange={(e) => setOwner({ ...owner, instanceKey: e.target.value })} />
            <input className={field} placeholder="合作伙伴 #（0 = 平台）" inputMode="numeric" value={owner.agentId} onChange={(e) => setOwner({ ...owner, agentId: e.target.value })} />
            <button type="button" disabled={busy || !owner.instanceKey} className={btn} onClick={() => void run("设置归属", () => api.adminScSetInstanceOwner({ instanceKey: owner.instanceKey.trim(), agentId: Number(owner.agentId) || 0 }))}>保存（要动态码）</button>
          </div>
        </div>
      ) : null}

      {tab === "orders" && (
        <div className={box}>
          {orders.data?.ok ? (
            <>
              <p className="text-[12.5px] text-white/75">实收（顾客付给合作伙伴）{yuan(orders.data.totals.payableFen)} · <b className="text-white">平台实际收到 {yuan(orders.data.totals.receivedFen)}</b> · 冻结中 {yuan(orders.data.totals.frozenFen)} · 合作分成 {yuan(orders.data.totals.agentShareFen)}</p>
              <div className="mt-2 space-y-1.5 text-[12px] text-white/75">
                {orders.data.orders.map((o) => (
                  <div key={o.orderId} className="rounded-[12px] border border-white/[0.08] bg-black/30 p-2">
                    <p><b className="text-white">{o.orderId}</b> · {o.agentName} · {o.methodLabel} · {o.specName} · {yuan(o.payableFen)} · 应得 {yuan(o.platformShareFen)} · <b>{o.state}</b> · {o.orderStatus}/{o.paymentStatus} · {fmt(o.createdAt)}</p>
                    {o.payerNote || o.confirmNote ? <p className="text-white/50">顾客：{o.payerNote || "—"} · 确认：{o.confirmedBy} {o.confirmNote}</p> : null}
                    <div className="mt-1 flex flex-wrap gap-2">
                      {o.waiting ? <button type="button" disabled={busy} className={btn} onClick={() => { const note = window.prompt("你代合作伙伴确认收款（不受上限限制）。备注："); if (note !== null) void run("代为确认", () => api.adminScConfirmManual({ orderId: o.orderId, note })); }}>代为确认收款</button> : null}
                      {o.state === "unfunded" ? <>
                        <button type="button" disabled={busy} className={btn} onClick={() => void run("重新扣款并发货", () => api.adminScRetryFunding({ orderId: o.orderId, mode: "deduct" }))}>重新扣款并发货</button>
                        <button type="button" disabled={busy} className={btn} onClick={() => { if (window.confirm("不等充值直接放行发货？平台应得会从合作伙伴的应付分成、保证金里扣回，不够记欠款。")) void run("放行", () => api.adminScRetryFunding({ orderId: o.orderId, mode: "release" })); }}>直接放行</button>
                      </> : null}
                      {o.state === "deducted" ? <button type="button" disabled={busy} className={btn} onClick={() => { const note = window.prompt("货有问题，把平台应得退回合作伙伴余额？原因："); if (note) void run("退回余额", () => api.adminScReturnShare({ orderId: o.orderId, note })); }}>判定货有问题：退回余额</button> : null}
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : <p className="text-[12.5px] text-white/60">{orders.isLoading ? "加载中…" : msgOf(orders.data?.reason ?? "")}</p>}
        </div>
      )}

      {tab === "complaints" && (
        <div className={box}>
          <p className="text-[11.5px] text-white/50">合作伙伴 48 小时内没处理的投诉会提醒你。赔付从这个合作伙伴的保证金里出（你再按顾客留下的方式退给顾客），同时暂停这个合作伙伴的自有收款。</p>
          <div className="mt-2 space-y-2 text-[12px] text-white/75">
            {(complaints.data?.complaints ?? []).map((c) => {
              const cp = comp[c.id] ?? { amount: "", note: "" };
              return (
                <div key={c.id} className="rounded-[12px] border border-white/[0.08] bg-black/30 p-2">
                  <p><b className="text-white">{c.orderId}</b> · {c.agentName} · <b>{c.status}</b> · 期限 {fmt(c.dueAt)} · 保证金 {yuan(c.depositFen)}</p>
                  <p>{c.email}：{c.reason}</p>
                  {c.agentReply ? <p className="text-white/55">合作伙伴处理：{c.agentReply}</p> : null}
                  <div className="mt-1 grid gap-2 md:grid-cols-4">
                    <input className={field} placeholder="赔付金额（元）" inputMode="decimal" value={cp.amount} onChange={(e) => setComp({ ...comp, [c.id]: { ...cp, amount: e.target.value } })} />
                    <input className={`${field} md:col-span-2`} placeholder="说明" value={cp.note} onChange={(e) => setComp({ ...comp, [c.id]: { ...cp, note: e.target.value } })} />
                    <div className="flex gap-2 self-end">
                      <button type="button" disabled={busy || !(Number(cp.amount) > 0) || cp.note.trim().length < 2} className="rounded-full px-3 py-1.5 text-[11.5px] font-black text-black" style={goldBtn} onClick={() => void run("从保证金赔付", () => api.adminScCompensate({ complaintId: c.id, amountYuan: Number(cp.amount), note: cp.note }))}>赔付</button>
                      <button type="button" disabled={busy || cp.note.trim().length < 2} className={btn} onClick={() => void run("结案", () => api.adminScCloseComplaint({ complaintId: c.id, note: cp.note }))}>不赔付结案</button>
                    </div>
                  </div>
                </div>
              );
            })}
            {complaints.data?.ok && complaints.data.complaints.length === 0 ? <p className="text-white/50">没有未结的投诉</p> : null}
          </div>
        </div>
      )}
    </div>
  );
}
