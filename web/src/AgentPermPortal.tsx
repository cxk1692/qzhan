// 合作中心 ›「权限和级别」(2026-10, phase5-agent-perm.md)。
// 合作伙伴自己看：现在是哪一级、能做什么（次数还剩多少）、永远不开放的事、保证金；申请升级（上传资料只存在本站）；
// 按顾客给的订单号：重发交付邮件 / 看完整邮箱（认证起）/ 申请退款、确认收款、补发 / 直接补发（合作级）；
// 我的申请；我的操作记录。敏感操作会弹「再输一次验证码」。
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { tz } from "./i18n";

const yuan = (fen: number) => `¥${(fen / 100).toFixed(fen % 100 === 0 ? 0 : 2)}`;
const when = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const box = "rounded-[24px] border-2 border-[#dde4ef] bg-white p-5";
const field = "mt-1.5 w-full rounded-[14px] border-2 border-[#dde4ef] px-3 py-2.5 text-sm text-black";
const pill = "jelly-press rounded-full border-2 border-black px-3.5 py-1.5 text-[12.5px] font-black disabled:opacity-40";
const plain = (reason: string) => reason.replace(/^[a-z_]+: /, "");
const STATUS: Record<string, string> = { pending: "等站长处理", done: "已处理", rejected: "没有通过", approved: "已通过", pending_review: "等站长复核", returned: "已退回保证金", deducted: "已从保证金扣除" };
const RESULT: Record<string, string> = { ok: "成功", failed: "没做成", denied: "被拒绝", violation: "越权" };

function fileToBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });
}

export function AgentPermPortal({ secretKey }: { secretKey: string }) {
  const me = useQuery({ queryKey: ["agent-perm-me"], queryFn: () => api.agentMyPermissions({ secretKey }) });
  const reqs = useQuery({ queryKey: ["agent-perm-reqs"], queryFn: () => api.agentListMyRequests({ secretKey }) });
  const [showLog, setShowLog] = useState(false);
  const log = useQuery({ queryKey: ["agent-perm-log"], queryFn: () => api.agentOpLog({ secretKey }), enabled: showLog });
  const d = me.data?.ok ? me.data : null;
  if (me.isLoading) return <div className={box}><p className="text-[13px] text-[#6b7690]">{tz("读取中…")}</p></div>;
  if (!d) return <div className={box}><p className="text-[13px] text-[#991b1b]">{plain(me.data?.reason ?? tz("读取失败"))}</p></div>;
  const allowed = (key: string) => d.perms.find((p) => p.key === key)?.allowed ?? false;
  const refresh = () => { void me.refetch(); void reqs.refetch(); if (showLog) void log.refetch(); };
  return (
    <div className="space-y-3">
      <div className={box}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-display text-[17px] font-black">{tz("我的级别")}：{d.tierLabel}</h3>
          {d.suspended ? <span className="rounded-full bg-[#fef2f2] px-3 py-1 text-[11.5px] font-black text-[#991b1b]">{tz("权限已暂停")}</span> : null}
        </div>
        {!d.enabled ? <p className="mt-1.5 text-[12.5px] text-[#6b7690]">{tz("权限和分级还没开放，你现在能用的功能和以前一样。")}</p> : null}
        {d.suspended ? <p className="mt-1.5 text-[12.5px] font-semibold text-[#991b1b]">{tz("原因")}：{d.suspendReason || tz("请联系平台")}。{tz("暂停期间只能查看。")}</p> : null}
        <p className="mt-2 text-[12.5px] text-[#43536e]">{tz("保证金")}：{yuan(d.deposit.lockedFen)}{d.deposit.requiredFen ? ` / ${tz("要求")} ${yuan(d.deposit.requiredFen)}` : ""}{d.deposit.frozenFen ? `（${tz("补发待复核")} ${yuan(d.deposit.frozenFen)}）` : ""}</p>
        <p className="mt-0.5 text-[11.5px] text-[#6b7690]">{tz("分成比例和级别无关。保证金只收 USDT 或对公转账，到账后由平台记账。")}</p>
        <div className="mt-3 space-y-1.5">
          {d.perms.map((p) => (
            <div key={p.key} className="flex flex-wrap items-start gap-2 text-[12.5px]">
              <span className={p.allowed ? "font-black text-[#15803d]" : "font-black text-[#98a2b8]"}>{p.allowed ? "✓" : "✗"}</span>
              <span className={p.allowed ? "text-black" : "text-[#98a2b8]"}>{p.label}</span>
              {p.allowed && p.rule.dailyCap ? <span className="text-[11.5px] text-[#6b7690]">（24 {tz("小时内还能用")} {Math.max(0, p.rule.dailyCap - p.used24h)} / {p.rule.dailyCap} {tz("次")}）</span> : null}
              {!p.allowed && p.why && d.enabled ? <span className="text-[11.5px] text-[#98a2b8]">（{p.why}）</span> : null}
            </div>
          ))}
        </div>
        <div className="mt-3 rounded-[16px] bg-[#f7f9fc] p-3">
          <p className="text-[12px] font-black text-[#43536e]">{tz("任何级别都不能做的事")}</p>
          <ul className="mt-1 list-disc pl-5 text-[12px] text-[#6b7690]">{d.never.map((n) => <li key={n.key}>{n.label}</li>)}</ul>
        </div>
      </div>

      {d.enabled ? <OrderTools secretKey={secretKey} allowed={allowed} onDone={refresh} /> : null}
      {d.tiersEnabled ? <Upgrade secretKey={secretKey} tiers={d.tiers} current={d.tier} pending={d.applications.some((a) => a.status === "pending")} applications={d.applications} onDone={refresh} /> : null}
      {d.enabled && (allowed("ai.handoff") || d.handoffOptIn) ? <Handoff secretKey={secretKey} on={d.handoffOptIn} onDone={refresh} /> : null}

      {reqs.data?.ok && (reqs.data.requests.length > 0 || reqs.data.resends.length > 0) ? (
        <div className={box}>
          <h3 className="font-display text-[16px] font-black">{tz("我的申请")}</h3>
          <div className="mt-2 space-y-1.5 text-[12.5px]">
            {reqs.data.requests.map((r) => <p key={r.id}>{when(r.createdAt)} · {r.kind === "refund" ? tz("申请退款") : r.kind === "confirm" ? tz("申请确认收款") : tz("申请补发")} {r.orderId} · <b>{STATUS[r.status] ?? r.status}</b>{r.decisionNote ? `（${r.decisionNote}）` : ""}</p>)}
            {reqs.data.resends.map((r) => <p key={r.id}>{when(r.createdAt)} · {tz("直接补发")} {r.orderId} {yuan(r.amountFen)} · <b>{STATUS[r.status] ?? r.status}</b>{r.reviewNote ? `（${r.reviewNote}）` : ""}</p>)}
          </div>
        </div>
      ) : null}

      <div className={box}>
        <div className="flex items-center"><h3 className="font-display text-[16px] font-black">{tz("我的操作记录")}</h3><button type="button" onClick={() => setShowLog(!showLog)} className={`ml-auto ${pill}`}>{showLog ? tz("收起") : tz("查看")}</button></div>
        {showLog ? (
          log.data?.ok ? (
            log.data.entries.length ? (
              <ul className="mt-2 max-h-80 space-y-1 overflow-y-auto text-[12px] text-[#43536e]">
                {log.data.entries.map((e) => <li key={e.id}>{when(e.createdAt)} · {e.permLabel}{e.target ? ` · ${e.target}` : ""} · <b className={e.result === "ok" ? "text-[#15803d]" : e.result === "failed" ? "" : "text-[#991b1b]"}>{RESULT[e.result] ?? e.result}</b>{e.reason ? `（${plain(e.reason)}）` : ""}</li>)}
              </ul>
            ) : <p className="mt-2 text-[12.5px] text-[#6b7690]">{tz("还没有记录（权限框架打开后才开始记）。")}</p>
          ) : <p className="mt-2 text-[12.5px] text-[#6b7690]">{log.isLoading ? tz("读取中…") : plain(log.data?.reason ?? "")}</p>
        ) : null}
      </div>
    </div>
  );
}

function OrderTools({ secretKey, allowed, onDone }: { secretKey: string; allowed: (k: string) => boolean; onDone: () => void }) {
  const [orderId, setOrderId] = useState("");
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const id = orderId.trim();
  const run = async (fn: () => Promise<{ ok: boolean; reason: string }>, okText: (r: any) => string) => {
    if (!id) { setMsg({ ok: false, text: tz("先填订单号") }); return; }
    setBusy(true);
    try {
      const r = await fn();
      setMsg({ ok: r.ok, text: r.ok ? okText(r) : plain(r.reason) });
      if (r.ok) onDone();
    } finally { setBusy(false); }
  };
  const needReason = () => { if (reason.trim().length < 2) { setMsg({ ok: false, text: tz("请写一下原因") }); return false; } return true; };
  return (
    <div className={box}>
      <h3 className="font-display text-[16px] font-black">{tz("订单处理")}</h3>
      <p className="mt-1 text-[12px] text-[#6b7690]">{tz("填顾客发给你的订单号。看不到卡密：顾客说没收到，就重发交付邮件到他下单时的邮箱。退款和确认收款只能申请，由平台处理。")}</p>
      <label className="mt-3 block text-[12px] font-bold text-[#43536e]">{tz("订单号")}<input value={orderId} onChange={(e) => setOrderId(e.target.value)} placeholder="SA-…" className={field} /></label>
      <label className="mt-2 block text-[12px] font-bold text-[#43536e]">{tz("原因（申请和补发要写）")}<input value={reason} onChange={(e) => setReason(e.target.value)} className={field} /></label>
      <div className="mt-3 flex flex-wrap gap-2">
        {allowed("order.resend_email") ? <button type="button" disabled={busy} className={pill} onClick={() => void run(() => api.agentResendDeliveryEmail({ secretKey, orderId: id }), (r) => `${tz("已重发到")} ${r.emailMasked}`)}>{tz("重发交付邮件")}</button> : null}
        {allowed("customer.email_reveal") ? <button type="button" disabled={busy} className={pill} onClick={() => void run(() => api.agentRevealEmail({ secretKey, orderId: id }), (r) => `${tz("顾客邮箱")}：${r.email}${r.left24h >= 0 ? `（24 ${tz("小时内还能看")} ${r.left24h} ${tz("次")}）` : ""}`)}>{tz("看完整邮箱")}</button> : null}
        {allowed("order.request_refund") ? <button type="button" disabled={busy} className={pill} onClick={() => needReason() && void run(() => api.agentRequestAction({ secretKey, kind: "refund", orderId: id, reason: reason.trim() }), () => tz("已申请退款，等站长处理"))}>{tz("申请退款")}</button> : null}
        {allowed("order.request_confirm") ? <button type="button" disabled={busy} className={pill} onClick={() => needReason() && void run(() => api.agentRequestAction({ secretKey, kind: "confirm", orderId: id, reason: reason.trim() }), () => tz("已申请确认收款，等站长核对"))}>{tz("申请确认收款")}</button> : null}
        {allowed("order.request_resend") ? <button type="button" disabled={busy} className={pill} onClick={() => needReason() && void run(() => api.agentRequestAction({ secretKey, kind: "resend", orderId: id, reason: reason.trim() }), () => tz("已申请补发，等站长处理"))}>{tz("申请补发")}</button> : null}
        {allowed("order.direct_resend") ? <button type="button" disabled={busy} className={`${pill} bg-black text-[#e3c766]`} onClick={() => { if (!needReason()) return; if (!window.confirm(tz("直接补发一个新卡密给顾客？这一单的金额会先从你的保证金里扣出，站长7 天内复核退回或扣除。"))) return; void run(() => api.agentDirectResend({ secretKey, orderId: id, reason: reason.trim() }), (r) => `${tz("已补发，保证金先扣")} ${yuan(r.amountFen)}`); }}>{tz("直接补发")}</button> : null}
      </div>
      {msg ? <p className={`mt-3 rounded-[14px] p-3 text-[12.5px] font-semibold ${msg.ok ? "bg-[#f0fdf4] text-[#166534]" : "bg-[#fef2f2] text-[#991b1b]"}`}>{msg.text}</p> : null}
    </div>
  );
}

type TierInfo = { tier: string; label: string; requirement: string; depositFen: number; current: boolean };
type AppInfo = { id: string; toTier: string; status: string; createdAt: number; reviewNote: string };
function Upgrade({ secretKey, tiers, current, pending, applications, onDone }: { secretKey: string; tiers: TierInfo[]; current: string; pending: boolean; applications: AppInfo[]; onDone: () => void }) {
  const rank = (t: string) => ["basic", "certified", "partner"].indexOf(t);
  const higher = tiers.filter((t) => rank(t.tier) > rank(current));
  const [to, setTo] = useState<"certified" | "partner">(higher[0]?.tier === "partner" ? "partner" : "certified");
  const [f, setF] = useState({ realName: "", idLast4: "", licenseName: "", licenseNo: "", note: "" });
  const [files, setFiles] = useState<File[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!files.length) { setMsg({ ok: false, text: tz("请上传身份证照片（合作级再加营业执照）") }); return; }
    if (files.some((x) => x.size > 3_000_000)) { setMsg({ ok: false, text: tz("每个文件不能超过 3 MB") }); return; }
    setBusy(true);
    try {
      const docs = await Promise.all(files.slice(0, 4).map(async (x) => ({ name: x.name.slice(0, 60), mime: x.type, dataBase64: await fileToBase64(x) })));
      const r = await api.agentApplyTier({ secretKey, toTier: to, ...f, docs });
      setMsg({ ok: r.ok, text: r.ok ? tz("已提交，站长审核后会发邮件给你。资料只存在本站，审核结束就删除。") : plain(r.reason) });
      if (r.ok) { setFiles([]); onDone(); }
    } finally { setBusy(false); }
  };
  return (
    <div className={box}>
      <h3 className="font-display text-[16px] font-black">{tz("升级")}</h3>
      <div className="mt-2 space-y-1.5">
        {tiers.map((t) => <p key={t.tier} className="text-[12.5px]"><b>{t.label}{t.current ? `（${tz("当前")}）` : ""}</b> · {tz("保证金")} {yuan(t.depositFen)} · <span className="text-[#6b7690]">{t.requirement}</span></p>)}
      </div>
      {applications.map((a) => <p key={a.id} className="mt-2 text-[12px] text-[#43536e]">{when(a.createdAt)} {tz("申请升到")}{tiers.find((t) => t.tier === a.toTier)?.label ?? a.toTier}：<b>{STATUS[a.status] ?? a.status}</b>{a.reviewNote ? `（${a.reviewNote}）` : ""}</p>)}
      {!higher.length ? <p className="mt-2 text-[12.5px] text-[#6b7690]">{tz("你已经是最高一级。")}</p> : pending ? <p className="mt-2 text-[12.5px] text-[#6b7690]">{tz("你的申请正在审核。")}</p> : (
        <div className="mt-3 space-y-2">
          <div className="flex gap-2">{higher.map((t) => <button key={t.tier} type="button" onClick={() => setTo(t.tier as "certified" | "partner")} className={`${pill} ${to === t.tier ? "bg-black text-[#e3c766]" : ""}`}>{tz("申请")}{t.label}</button>)}</div>
          <label className="block text-[12px] font-bold text-[#43536e]">{tz("真实姓名")}<input value={f.realName} onChange={(e) => setF({ ...f, realName: e.target.value })} className={field} /></label>
          <label className="block text-[12px] font-bold text-[#43536e]">{tz("身份证后 4 位")}<input value={f.idLast4} maxLength={4} onChange={(e) => setF({ ...f, idLast4: e.target.value })} className={field} /></label>
          {to === "partner" ? (
            <>
              <label className="block text-[12px] font-bold text-[#43536e]">{tz("营业执照名称（没有就写「申请特批」）")}<input value={f.licenseName} onChange={(e) => setF({ ...f, licenseName: e.target.value })} className={field} /></label>
              <label className="block text-[12px] font-bold text-[#43536e]">{tz("统一社会信用代码")}<input value={f.licenseNo} onChange={(e) => setF({ ...f, licenseNo: e.target.value })} className={field} /></label>
            </>
          ) : null}
          <label className="block text-[12px] font-bold text-[#43536e]">{tz("补充说明")}<input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} className={field} /></label>
          <label className="block text-[12px] font-bold text-[#43536e]">{tz("资料照片（png / jpg / webp / pdf，最多 4 个，每个 3 MB 内）")}
            <input type="file" multiple accept="image/png,image/jpeg,image/webp,application/pdf" onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 4))} className="mt-1.5 block text-[12px]" />
          </label>
          <button type="button" disabled={busy} onClick={() => void submit()} className="jelly-press w-full rounded-full border-[2.5px] border-black bg-black py-3 text-[14px] font-black text-white disabled:opacity-50">{busy ? tz("提交中…") : tz("提交升级申请")}</button>
        </div>
      )}
      {msg ? <p className={`mt-3 rounded-[14px] p-3 text-[12.5px] font-semibold ${msg.ok ? "bg-[#f0fdf4] text-[#166534]" : "bg-[#fef2f2] text-[#991b1b]"}`}>{msg.text}</p> : null}
    </div>
  );
}

function Handoff({ secretKey, on, onDone }: { secretKey: string; on: boolean; onDone: () => void }) {
  const [msg, setMsg] = useState("");
  const flip = async () => { const r = await api.agentSetHandoff({ secretKey, on: !on }); setMsg(r.ok ? "" : plain(r.reason)); onDone(); };
  return (
    <div className={box}>
      <div className="flex items-center gap-2">
        <h3 className="font-display text-[16px] font-black">{tz("AI 客服转人工")}</h3>
        <button type="button" onClick={() => void flip()} className={`ml-auto ${pill} ${on ? "bg-black text-[#e3c766]" : ""}`}>{on ? tz("已开（点一下关）") : tz("开启")}</button>
      </div>
      <p className="mt-1 text-[12px] text-[#6b7690]">{tz("开启后，顾客在你的店里找人工时，留言和邮箱会发到你的合作伙伴邮箱。")}</p>
      {msg ? <p className="mt-2 text-[12px] text-[#991b1b]">{msg}</p> : null}
    </div>
  );
}
