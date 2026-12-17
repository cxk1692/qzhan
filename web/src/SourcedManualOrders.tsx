// 合作后台「选品池商品」里的「待手动发货」(2026-10-27, 0193)：自己店里卖出的手动发货订单，
// 看顾客填的资料，办好后填交付内容点「已交付」（订单变已交付，顾客收到交付邮件，查单能看到）。
import { useEffect, useState } from "react";
import { api } from "./api";
import { tf, tz } from "./i18n";

type ManualOrder = {
  orderId: string; productName: string; specName: string; payableYuan: number; email: string;
  status: string; fulfillmentStatus: string; canDeliver: boolean; paidAt: number | null; waitingMinutes: number; overdue: boolean;
  deliveredAt: number | null; delivery: string; fields: { key: string; label: string; type: string; value: string; secret: boolean }[];
};
const manualApi = api as unknown as {
  agentListSourcedManualOrders: (args: { secretKey: string }) => Promise<{ ok: boolean; reason: string; pending: ManualOrder[]; delivered: ManualOrder[] }>;
  agentRevealSourcedOrderFields: (args: { secretKey: string; orderId: string }) => Promise<{ ok: boolean; reason: string; fields: Record<string, string> }>;
  agentDeliverSourcedOrder: (args: { secretKey: string; orderId: string; content: string; note: string }) => Promise<{ ok: boolean; reason: string }>;
};
const reasonText = (reason: string) => {
  if (reason === "invalid_key") return tz("登录已过期，请重新登录。");
  const i = reason.indexOf(": ");
  return i > 0 ? tz(reason.slice(i + 2)) : reason || tz("后端没有返回具体原因");
};
const waited = (min: number) => (min < 60 ? tf("{0} 分钟", min) : min < 1440 ? tf("{0} 小时", Math.floor(min / 60)) : tf("{0} 天", Math.floor(min / 1440)));
const typeLabel: Record<string, string> = { text: "文字", account: "账号", link: "链接", contact: "联系方式" };

export function AgentSourcedManualOrders({ secretKey }: { secretKey: string }) {
  const [data, setData] = useState<{ pending: ManualOrder[]; delivered: ManualOrder[] } | null>(null);
  const [loadMsg, setLoadMsg] = useState("");
  const [drafts, setDrafts] = useState<Record<string, { content: string; note: string }>>({});
  const [revealed, setRevealed] = useState<Record<string, Record<string, string>>>({});
  const [msg, setMsg] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");

  const load = async () => {
    try {
      const r = await manualApi.agentListSourcedManualOrders({ secretKey });
      if (r.ok) { setData({ pending: r.pending, delivered: r.delivered }); setLoadMsg(""); }
      else setLoadMsg(reasonText(r.reason));
    } catch { setLoadMsg(tz("待手动发货订单加载失败，请稍后再试。")); }
  };
  useEffect(() => { void load(); }, [secretKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const reveal = async (orderId: string) => {
    const r = await manualApi.agentRevealSourcedOrderFields({ secretKey, orderId });
    if (r.ok) setRevealed((cur) => ({ ...cur, [orderId]: r.fields }));
    else setMsg((cur) => ({ ...cur, [orderId]: reasonText(r.reason) }));
  };
  const deliver = async (o: ManualOrder) => {
    const d = drafts[o.orderId] ?? { content: "", note: "" };
    if (!d.content.trim() && !d.note.trim()) { setMsg((cur) => ({ ...cur, [o.orderId]: tz("请填写交付内容或备注。") })); return; }
    if (!window.confirm(tf("确定「{0}」已经办好了吗？点确定后订单变成已交付，交付内容会发邮件给顾客。", `${o.productName} · ${o.specName}`))) return;
    setBusy(o.orderId);
    try {
      const r = await manualApi.agentDeliverSourcedOrder({ secretKey, orderId: o.orderId, content: d.content, note: d.note });
      if (!r.ok) { setMsg((cur) => ({ ...cur, [o.orderId]: reasonText(r.reason) })); return; }
      setDrafts((cur) => { const n = { ...cur }; delete n[o.orderId]; return n; });
      await load();
    } catch { setMsg((cur) => ({ ...cur, [o.orderId]: tz("网络错误，请稍后重试") })); }
    finally { setBusy(""); }
  };

  const pending = data?.pending ?? [];
  const delivered = data?.delivered ?? [];
  return (
    <section aria-labelledby="sourced-manual-title" className="space-y-3">
      <div className="rounded-[24px] border-2 border-[#dde4ef] bg-white p-5">
        <div className="flex items-center justify-between gap-3"><h3 id="sourced-manual-title" className="font-display text-[17px] font-black text-black">{tz("待手动发货")}{pending.length > 0 ? <span className="ml-2 rounded-full bg-black px-2 py-0.5 align-middle text-[12px] text-[#e3c766]">{pending.length}</span> : null}</h3><button type="button" onClick={() => void load()} className="jelly-press rounded-full border-2 border-[#ccd5e2] bg-white px-3 py-1.5 text-[12px] font-black text-[#43536e]">{tz("刷新")}</button></div>
        <p className="mt-1.5 text-[12.5px] font-semibold leading-relaxed text-[#6b7690]">{tz("手动发货的选品池商品付款后在这里。按顾客填的资料办好，再填交付内容点「已交付」，顾客会收到邮件。超过 24 小时没交付会标红，平台也会看到。")}</p>
      </div>
      {loadMsg ? <p role="alert" className="rounded-[18px] border-2 border-[#fecaca] bg-[#fef2f2] p-4 text-[12.5px] font-bold text-[#991b1b]">{loadMsg}</p> : null}
      {data && pending.length === 0 ? <div className="rounded-[22px] border-2 border-[#dde4ef] bg-white p-5 text-[13px] font-semibold text-[#6b7690]">{tz("现在没有待手动发货的订单。")}</div> : null}
      {pending.map((o) => {
        const d = drafts[o.orderId] ?? { content: "", note: "" };
        const rv = revealed[o.orderId];
        return (
          <article key={o.orderId} className={`rounded-[22px] border-2 bg-white p-4 ${o.overdue ? "border-[#f87171]" : "border-[#dde4ef]"}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0"><h4 className="font-display text-[15px] font-black">{o.productName} · {o.specName}</h4><p className="mt-0.5 break-all text-[11.5px] font-semibold text-[#6b7690]">{o.orderId} · {o.email}</p></div>
              <div className="text-right"><p className="font-display text-[16px] font-black">¥{o.payableYuan}</p>{o.overdue ? <span className="mt-1 inline-block rounded-full bg-[#fee2e2] px-2 py-0.5 text-[10.5px] font-black text-[#991b1b]">{tz("超过 24 小时未交付")}</span> : null}</div>
            </div>
            <p className="mt-1.5 text-[11.5px] font-semibold text-[#6b7690]">{tf("已等 {0}", waited(o.waitingMinutes))}{o.canDeliver ? "" : ` · ${tz("暂时不能交付（在审核中）")}`}</p>
            {o.fields.length > 0 ? (
              <dl className="mt-3 grid gap-2 rounded-[16px] border border-[#eef1f6] bg-[#f7f9fc] p-3 sm:grid-cols-2">
                {o.fields.map((f) => <div key={f.key}><dt className="text-[11px] font-bold text-[#6b7690]">{f.label} · {tz(typeLabel[f.type] ?? f.type)}</dt><dd className="mt-0.5 select-all break-all text-[13.5px] font-black text-black">{f.secret ? (rv ? (rv[f.key] ?? "") : <span className="font-semibold text-[#6b7690]">{tz("已加密")} <button type="button" onClick={() => void reveal(o.orderId)} className="ml-1 font-black text-black underline">{tz("查看")}</button></span>) : (f.value || "—")}</dd></div>)}
              </dl>
            ) : <p className="mt-3 text-[12px] font-semibold text-[#6b7690]">{tz("顾客没有填资料。")}</p>}
            {o.canDeliver ? (
              <div className="mt-3 space-y-2">
                <textarea aria-label={tf("订单 {0} 交付内容", o.orderId)} rows={3} value={d.content} onChange={(e) => setDrafts((cur) => ({ ...cur, [o.orderId]: { ...d, content: e.target.value } }))} placeholder={tz("交付内容：发给顾客的账号、卡密、办理结果等")} className="w-full rounded-[16px] border-2 border-[#dde4ef] px-4 py-3 text-[13px] text-black placeholder:text-[#98a2b8]" />
                <input aria-label={tf("订单 {0} 备注", o.orderId)} value={d.note} onChange={(e) => setDrafts((cur) => ({ ...cur, [o.orderId]: { ...d, note: e.target.value } }))} placeholder={tz("备注（选填），如 到期日")} className="w-full rounded-[16px] border-2 border-[#dde4ef] px-4 py-3 text-[13px] text-black placeholder:text-[#98a2b8]" />
                <button type="button" disabled={busy === o.orderId} onClick={() => void deliver(o)} className="jelly-press w-full rounded-full border-2 border-black bg-black py-3 text-[13px] font-black text-white disabled:opacity-50">{busy === o.orderId ? tz("提交中…") : tz("已交付")}</button>
              </div>
            ) : null}
            {msg[o.orderId] ? <p role="alert" className="mt-2 rounded-[14px] bg-[#fef2f2] p-3 text-[12.5px] font-bold text-[#991b1b]">{msg[o.orderId]}</p> : null}
          </article>
        );
      })}
      {delivered.length > 0 ? (
        <details className="rounded-[22px] border-2 border-[#dde4ef] bg-white p-4">
          <summary className="cursor-pointer text-[13px] font-black text-[#43536e]">{tf("最近已交付（{0}）", delivered.length)}</summary>
          <div className="mt-3 space-y-2">{delivered.map((o) => <div key={o.orderId} className="rounded-[16px] border border-[#eef1f6] bg-[#f7f9fc] p-3 text-[12px]"><p className="font-black">{o.productName} · {o.specName} · ¥{o.payableYuan}</p><p className="mt-0.5 break-all font-semibold text-[#6b7690]">{o.orderId}</p><p className="mt-1.5 whitespace-pre-wrap break-all text-black">{o.delivery}</p></div>)}</div>
        </details>
      ) : null}
    </section>
  );
}
