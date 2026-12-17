// 安全和系统 › 紧急熔断（L3，2026-10-26，docs/refactor/phase5-breaker.md）。
// 四块：熔断（升档 / 解除一档 / 恢复对账 / 等待执行的自动熔断 / 局部熔断 / 旧熔断器）、
// 暂停发货队列、规则（只记日志 / 真执行、门槛）、设置（开关、熔断专用验证器、Telegram 暗号）。
// 改动只有店主本人能做；其他后台账号只能看。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { isHostedShop, siteName } from "./brand";
import { confirmBox } from "./admin/dialogs"; // 后台自己的确认框（第 7 步收尾）

const fmt = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
const LEVEL_HELP = [
  "正常营业。",
  "1 档 停接单：不能下新单、不能付款；已付款的照常发货。",
  "2 档 停出货：再停发货、看卡密、退款、打款、批发接口；付款回调照常记账，付了钱的单停在「紧急停止中」。",
  "3 档 全站锁定：前台和合作伙伴站出维护页，合作伙伴和批发商全部下线；只留你的后台和付款回调。",
];
const LEVEL_COLOR = ["#34c759", "#ffcc00", "#ff9500", "#ff3b30"];
const card = "rounded-[16px] border border-white/10 bg-white/[0.04] p-4";
const btn = "rounded-[10px] px-3 py-2 text-[13px] font-bold disabled:opacity-40";
const input = "w-full rounded-[10px] border border-white/15 bg-black/40 px-3 py-2 text-[13px] text-white";
type Tab = "breaker" | "queue" | "rules" | "settings";

function Msg({ text }: { text: string }) {
  if (!text) return null;
  const bad = /失败|不对|没有|还没|refused|_|:/.test(text) && !text.startsWith("已");
  return <p role="status" className={`mt-2 rounded-[10px] border px-3 py-2 text-[12.5px] ${bad ? "border-red-400/30 bg-red-500/10 text-red-200" : "border-emerald-400/25 bg-emerald-500/10 text-emerald-200"}`}>{text}</p>;
}
const reasonText = (r: { ok: boolean; reason: string }, okText: string) => (r.ok ? okText : r.reason.replace(/^[a-z_]+:\s*/, ""));

export function BreakerAdmin({ isOwner, onBack }: { isOwner: boolean; onBack?: () => void }) {
  const [tab, setTab] = useState<Tab>("breaker");
  const tabs: [Tab, string][] = [["breaker", "停 / 恢复"], ["queue", "暂停发货队列"], ["rules", "自动规则"], ["settings", "设置"]];
  return (
    <div className="space-y-4">
      <div>
        {/* 后台重整第 7 步：这一页从「风控」页最上面的紧急停止卡进来，菜单里不再单列 */}
        {onBack ? <button type="button" onClick={onBack} className="adm-b" data-kind="text" data-size="sm">‹ 回到风控</button> : null}
        <h1 className="font-display text-[26px] font-black">紧急停止</h1>
        <p className="mt-1 text-[12.5px] text-white/55">出事时一键停下来，马上生效。恢复只能在这里，一次恢复一档，要紧急停止验证码，检查清单全部打勾。{isOwner ? "" : "（你现在不是店主账号，只能看。）"}</p>
      </div>
      <div role="tablist" className="flex flex-wrap gap-1 rounded-[14px] border border-white/10 bg-black/25 p-1">
        {tabs.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`rounded-[10px] px-4 py-2 text-[12.5px] font-black ${tab === k ? "bg-white/10 text-white" : "text-white/50"}`}>{label}</button>)}
      </div>
      {tab === "breaker" && <BreakerTab isOwner={isOwner} />}
      {tab === "queue" && <QueueTab isOwner={isOwner} />}
      {tab === "rules" && <RulesTab isOwner={isOwner} />}
      {tab === "settings" && <SettingsTab isOwner={isOwner} />}
    </div>
  );
}

function useOverview() {
  return useQuery({ queryKey: ["admin-breaker"], queryFn: () => api.adminBreakerOverview({}), refetchInterval: 10_000 });
}

function BreakerTab({ isOwner }: { isOwner: boolean }) {
  const qc = useQueryClient();
  const q = useOverview();
  const [level, setLevel] = useState(1);
  const [reason, setReason] = useState("");
  const [totp, setTotp] = useState("");
  const [lowerTotp, setLowerTotp] = useState("");
  const [note, setNote] = useState("");
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [recon, setRecon] = useState<Awaited<ReturnType<typeof api.adminBreakerRunRecon>>["report"]>(null);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [local, setLocal] = useState({ scope: "spec", id: "", action: "stop", reason: "" });
  const [releaseTotp, setReleaseTotp] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-breaker"] });
  const run = async (fn: () => Promise<string>) => { setBusy(true); try { setMsg(await fn()); } finally { setBusy(false); void refresh(); } };
  const d = q.data;
  if (q.isLoading) return <p className="text-white/50">加载中…</p>;
  if (!d?.ok) return <p className="text-red-300">读取失败：{d?.reason ?? String(q.error ?? "")}</p>;

  const raise = () => run(async () => {
    if (!await confirmBox(`确认停到 ${d.levelNames[level]}？\n${LEVEL_HELP[level]}`)) return "";
    const r = await api.adminBreakerRaise({ level, reason, totp });
    if (r.ok) { setReason(""); setTotp(""); }
    return reasonText(r, "已停，马上生效。");
  });
  const lower = () => run(async () => {
    const r = await api.adminBreakerLower({ totp: lowerTotp, checklist: checks, note });
    if (r.ok) { setLowerTotp(""); setChecks({}); setNote(""); }
    return reasonText(r, `已恢复一档，现在是 ${d.levelNames[r.level]}。`);
  });
  const runRecon = () => run(async () => {
    const r = await api.adminBreakerRunRecon({});
    if (r.ok) { setRecon(r.report); setLabels(r.verdictLabels); }
    return reasonText(r, "恢复对账已生成，请逐条看完。");
  });
  const loadRecon = async () => { const r = await api.adminBreakerGetRecon({}); if (r.ok) { setRecon(r.report); setLabels(r.verdictLabels); } };

  return (
    <div className="space-y-4">
      <div className={card} style={{ borderColor: `${LEVEL_COLOR[d.level]}66` }}>
        <p className="text-[12px] text-white/50">现在的档位</p>
        <p className="mt-1 text-[24px] font-black" style={{ color: LEVEL_COLOR[d.level] }}>{d.levelName}</p>
        <p className="mt-1 text-[12.5px] text-white/60">{LEVEL_HELP[d.level]}</p>
        {d.level > 0 ? <p className="mt-2 text-[12.5px] text-white/70">原因：{d.levelReason || "—"} · 操作：{d.levelBy || "—"} · {fmt(d.levelAt)}</p> : null}
        {d.maintenance ? <p className="mt-2 text-[12.5px] text-amber-200">维护开关也开着（MAINTENANCE 文件）。</p> : null}
        {!d.manualEnabled ? <p className="mt-2 text-[12.5px] text-amber-200">{isHostedShop() ? "手动紧急停止还没打开：按钮暂时不能用。" : "手动紧急停止还没打开：按钮和 Telegram 指令暂时不能用。"}到「设置」打开。</p> : null}
      </div>

      {isOwner && d.level < 3 ? (
        <div className={card} style={{ borderColor: "#ff3b3066" }}>
          <h2 className="text-[16px] font-black text-red-300">停下来</h2>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            {[1, 2, 3].filter((n) => n > d.level).map((n) => (
              <label key={n} className={`cursor-pointer rounded-[12px] border p-3 text-[12.5px] ${level === n ? "border-red-400/60 bg-red-500/10" : "border-white/10"}`}>
                <input type="radio" name="brk-level" className="mr-2" checked={level === n} onChange={() => setLevel(n)} />
                <b>{d.levelNames[n]}</b>
                <span className="mt-1 block text-white/55">{LEVEL_HELP[n]}</span>
              </label>
            ))}
          </div>
          <input aria-label="停的原因" className={`${input} mt-3`} placeholder="一句话原因（必填，会写进记录）" value={reason} onChange={(e) => setReason(e.target.value)} />
          <input aria-label="紧急停止验证码" className={`${input} mt-2`} inputMode="numeric" placeholder={d.totpBound ? "紧急停止专用验证器的 6 位码（或一个备份码）" : "还没绑紧急停止专用验证器：这次会要你输登录用的动态码"} value={totp} onChange={(e) => setTotp(e.target.value.trim())} />
          <button type="button" disabled={busy || !reason.trim() || level <= d.level} onClick={() => void raise()} className={`${btn} mt-3 w-full bg-red-600 text-white`}>停到 {d.levelNames[level]}</button>
        </div>
      ) : null}

      {d.level > 0 ? (
        <div className={card}>
          <h2 className="text-[16px] font-black">恢复一档（{d.levelNames[d.level]} → {d.levelNames[d.level - 1]}）</h2>
          <p className="mt-1 text-[12px] text-white/50">每次只降一档。先生成「恢复对账」并看完，再把清单全部打勾。</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy || !isOwner} onClick={() => void runRecon()} className={`${btn} bg-white/10`}>生成恢复对账</button>
            <button type="button" onClick={() => void loadRecon()} className={`${btn} bg-white/5`}>看上次的对账</button>
            <span className="text-[12px] text-white/50">{d.episode?.reconAt ? `这次停已生成过对账（${fmt(d.episode.reconAt)}）` : "这次停还没生成对账"}</span>
          </div>
          <div className="mt-3 space-y-2">
            {d.checklist.map((c) => (
              <label key={c.key} className="flex items-start gap-2 text-[13px]"><input type="checkbox" className="mt-1" checked={!!checks[c.key]} onChange={(e) => setChecks({ ...checks, [c.key]: e.target.checked })} />{c.label}</label>
            ))}
          </div>
          <input aria-label="解除说明" className={`${input} mt-3`} placeholder="说明（可不填）" value={note} onChange={(e) => setNote(e.target.value)} />
          <input aria-label="解除用的紧急停止验证码" className={`${input} mt-2`} inputMode="numeric" placeholder="紧急停止专用验证器的 6 位码（或一个备份码）" value={lowerTotp} onChange={(e) => setLowerTotp(e.target.value.trim())} />
          <button type="button" disabled={busy || !isOwner || !lowerTotp || d.checklist.some((c) => !checks[c.key])} onClick={() => void lower()} className={`${btn} mt-3 w-full bg-emerald-600 text-white`}>恢复一档</button>
        </div>
      ) : null}
      <Msg text={msg} />

      {recon ? <ReconView report={recon} labels={labels} /> : null}

      {d.pendingHits.length > 0 ? (
        <div className={card} style={{ borderColor: "#ff950066" }}>
          <h2 className="text-[16px] font-black text-amber-200">等着执行的自动停</h2>
          {d.pendingHits.map((h) => (
            <div key={h.id} className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-black/30 p-3 text-[12.5px]">
              <span>{h.title}（{h.scope}）：{h.value}，门槛 {h.threshold} · {fmt(h.executeAt)} 执行</span>
              {isOwner ? <button type="button" className={`${btn} bg-amber-500 text-black`} onClick={() => void run(async () => reasonText(await api.adminBreakerCancelHit({ id: h.id }), "已取消"))}>取消</button> : null}
            </div>
          ))}
        </div>
      ) : null}

      <div className={card}>
        <h2 className="text-[16px] font-black">单独停</h2>
        <p className="mt-1 text-[12px] text-white/50">只停一个商品、一个收款通道、一张券、一个批发商或一个功能，不影响别的。解除要紧急停止验证码。</p>
        {d.locals.length === 0 ? <p className="mt-2 text-[12.5px] text-white/50">现在没有。</p> : d.locals.map((r) => (
          <div key={r.id} className="mt-2 rounded-[10px] bg-black/30 p-3 text-[12.5px]">
            <p><b>{r.scopeLabel}</b> {r.scopeId} · {r.action === "hide" ? "隐藏" : r.action === "hold" ? "扣住" : "停用"} · {r.source === "auto" ? `自动（${r.ruleKey}）` : "手动"} · {fmt(r.trippedAt)}{r.expiresAt ? ` · ${fmt(r.expiresAt)} 自动到期` : ""}</p>
            <p className="text-white/55">{r.reason}</p>
            {isOwner ? (
              <div className="mt-2 flex gap-2">
                <input aria-label="解除单独停的验证码" className={input} placeholder={d.totpBound ? "紧急停止验证码" : "登录动态码会弹窗要"} value={releaseTotp} onChange={(e) => setReleaseTotp(e.target.value.trim())} />
                <button type="button" disabled={busy} className={`${btn} bg-emerald-600 text-white`} onClick={() => void run(async () => { const res = await api.adminBreakerReleaseLocal({ id: r.id, totp: releaseTotp }); if (res.ok) setReleaseTotp(""); return reasonText(res, "已解除"); })}>解除</button>
              </div>
            ) : null}
          </div>
        ))}
        {isOwner ? (
          <div className="mt-3 grid gap-2 sm:grid-cols-4">
            <select aria-label="停什么" className={input} value={local.scope} onChange={(e) => setLocal({ ...local, scope: e.target.value, id: "" })}>{d.scopes.filter((x) => !["login", "admin_key", "person"].includes(x.key)).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
            {local.scope === "feature"
              ? <select aria-label="哪个功能" className={input} value={local.id} onChange={(e) => setLocal({ ...local, id: e.target.value })}><option value="">选功能</option>{d.features.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select>
              : <input aria-label="编号" className={input} placeholder={local.scope === "spec" ? "规格编号" : local.scope === "payment_instance" ? "通道 key（如 zpay、xunhu、alipay_wap 或实例 key）" : local.scope === "coupon" ? "券码" : "编号（* = 全部）"} value={local.id} onChange={(e) => setLocal({ ...local, id: e.target.value })} />}
            <select aria-label="怎么停" className={input} value={local.action} onChange={(e) => setLocal({ ...local, action: e.target.value })}><option value="stop">停用</option><option value="hold">扣住发货</option><option value="hide">隐藏（收款通道）</option></select>
            <input aria-label="单独停原因" className={input} placeholder="原因" value={local.reason} onChange={(e) => setLocal({ ...local, reason: e.target.value })} />
            <button type="button" disabled={busy || !local.id || !local.reason} className={`${btn} bg-red-600 text-white sm:col-span-4`} onClick={() => void run(async () => reasonText(await api.adminBreakerTripLocal({ scope: local.scope as never, id: local.id, action: local.action as never, reason: local.reason }), "已停用"))}>单独停</button>
          </div>
        ) : null}
      </div>

      {isHostedShop() ? null : <div className={card}>
        <h2 className="text-[16px] font-black">原来的两个熔断器</h2>
        <p className="mt-1 text-[12px] text-white/50">逻辑没变，只是放在这里一起看和复位。</p>
        <LegacyRow label="USDT 自动核验" tripped={d.legacy.usdtPatrol.tripped} reason={d.legacy.usdtPatrol.reason} onReset={isOwner ? async () => { const r = await api.adminResetUsdtPatrolBreaker({ secondConfirm: true }); setMsg(reasonText(r, "USDT 自动暂停已解除")); void refresh(); } : undefined} />
        <LegacyRow label="订单看门狗（superwatchdog）" tripped={d.legacy.superWatchdog.tripped} reason={d.legacy.superWatchdog.reason} onReset={isOwner ? async () => { const r = await api.adminResetSuperWatchdogBreaker({}); setMsg(reasonText(r, "看门狗熔断已复位")); void refresh(); } : undefined} />
      </div>}
    </div>
  );
}

function LegacyRow({ label, tripped, reason, onReset }: { label: string; tripped: boolean; reason: string; onReset?: () => Promise<void> }) {
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-black/30 p-3 text-[12.5px]">
      <span>{label}：{tripped ? <b className="text-amber-200">已停（{reason || "—"}）</b> : <span className="text-emerald-300">正常</span>}</span>
      {tripped && onReset ? <button type="button" className={`${btn} bg-amber-500 text-black`} onClick={async () => await confirmBox("确认已经查过原因，要复位吗？") && void onReset()}>复位</button> : null}
    </div>
  );
}

type Report = NonNullable<Awaited<ReturnType<typeof api.adminBreakerRunRecon>>["report"]>;
function ReconView({ report, labels }: { report: Report; labels: Record<string, string> }) {
  const danger = (v: string) => v === "platform_paid_site_unpaid" || v === "site_paid_platform_unpaid";
  return (
    <div className={card}>
      <h2 className="text-[16px] font-black">恢复对账（{fmt(report.from)} — {fmt(report.to)}）</h2>
      <div className="mt-2 grid gap-2 text-[12.5px] sm:grid-cols-2">
        <p>停的期间确认的付款：{report.paymentsConfirmed.count} 笔，¥{report.paymentsConfirmed.amountYuan}</p>
        <p>停住的发货：{report.breakerHolds.created} 单（还没放行 {report.breakerHolds.stillOpen}）</p>
        <p>超时取消暂停了：{report.timeouts.pausedMinutes} 分钟（期间到期、恢复后顺延的付款 {report.timeouts.expiredDuringPause} 笔）</p>
        <p>自动规则：只记日志 {report.autoHits.logged}，执行 {report.autoHits.executed}，取消 {report.autoHits.cancelled}；单独停 {report.localBreakers.tripped} 个</p>
      </div>
      <p className="mt-2 text-[12.5px]">{Object.entries(report.counts).map(([k, n]) => `${labels[k] ?? k} ${n}`).join(" · ")}{report.truncated ? " · （单太多，只查了前一批）" : ""}</p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[640px] text-[12px]">
          <thead className="text-left text-white/50"><tr><th className="py-1">订单</th><th>通道</th><th>站内</th><th>平台</th><th>结论</th><th>说明</th></tr></thead>
          <tbody>
            {report.rows.map((r) => (
              <tr key={r.orderId} className={`border-t border-white/5 ${danger(r.verdict) ? "text-red-200" : ""}`}>
                <td className="py-1 font-mono">{r.orderId}</td><td>{r.channel}</td><td>{r.siteStatus}</td><td>{r.platform}</td><td>{labels[r.verdict] ?? r.verdict}</td><td className="text-white/60">{r.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function QueueTab({ isOwner }: { isOwner: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-breaker-queue"], queryFn: () => api.adminBreakerQueue({}), refetchInterval: 15_000 });
  const [msg, setMsg] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-breaker-queue"] });
  const d = q.data;
  if (!d?.ok) return <p className="text-white/50">{q.isLoading ? "加载中…" : `读取失败：${d?.reason ?? ""}`}</p>;
  return (
    <div className="space-y-3">
      <div className={card}>
        <p className="text-[13px]">停住没发货的订单 {d.rows.length} 单（按付款时间排）。放行时会重新检查金额底线、风险分和单独停；可疑的请单独退款。</p>
        {isOwner ? (
          <div className="mt-3 flex flex-wrap gap-2">
            {d.releaseAll
              ? <button type="button" className={`${btn} bg-white/10`} onClick={async () => { setMsg(reasonText(await api.adminBreakerReleaseAll({ cancel: true }), "已停止全部放行")); void refresh(); }}>停止全部放行</button>
              : <button type="button" disabled={d.rows.length === 0} className={`${btn} bg-emerald-600 text-white`} onClick={async () => { if (!await confirmBox(`全部放行？每分钟放 ${d.perMinute} 单，按付款时间先后。`)) return; setMsg(reasonText(await api.adminBreakerReleaseAll({}), "已开始，每分钟放一批")); void refresh(); }}>全部放行（每分钟 {d.perMinute} 单）</button>}
          </div>
        ) : null}
        <Msg text={msg} />
      </div>
      {d.rows.map((r) => (
        <div key={r.holdId} className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-white/10 p-3 text-[12.5px]">
          <div>
            <p className="font-mono">{r.id} <span className="text-white/50">{r.kind === "order" ? "" : `（${r.kind}）`}</span></p>
            <p className="text-white/60">{r.specName} · ¥{r.payableYuan} · {r.email} · 付款 {fmt(r.paidAt)} · 风险分 {r.riskScore}{r.riskBand === "hold" ? "（要人工看）" : ""}</p>
            {r.floorProblem ? <p className="text-red-200">{r.floorProblem}</p> : null}
          </div>
          {isOwner ? <button type="button" className={`${btn} bg-emerald-600 text-white`} onClick={async () => { setMsg(reasonText(await api.adminBreakerReleaseHold({ kind: r.kind as never, id: r.id }), "已放行")); void refresh(); }}>放行这一单</button> : null}
        </div>
      ))}
    </div>
  );
}

function RulesTab({ isOwner }: { isOwner: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-breaker-rules"], queryFn: () => api.adminBreakerRules({}) });
  const hits = useQuery({ queryKey: ["admin-breaker-hits"], queryFn: () => api.adminBreakerHits({ limit: 50 }) });
  const [draft, setDraft] = useState<Record<string, Record<string, number>>>({});
  const [msg, setMsg] = useState("");
  const d = q.data;
  if (!d?.ok) return <p className="text-white/50">{q.isLoading ? "加载中…" : `读取失败：${d?.reason ?? ""}`}</p>;
  const save = async (key: string, patch: Record<string, unknown>) => {
    const r = await api.adminBreakerUpdateRule({ key, ...patch });
    setMsg(reasonText(r, "已保存"));
    if (r.ok) setDraft((x) => { const n = { ...x }; delete n[key]; return n; });
    void qc.invalidateQueries({ queryKey: ["admin-breaker-rules"] });
  };
  const numField = (key: string, field: string, value: number, label: string) => (
    <label className="text-[11.5px] text-white/55">{label}
      <input aria-label={`${key} ${label}`} type="number" disabled={!isOwner} className={`${input} mt-0.5`} value={draft[key]?.[field] ?? value} onChange={(e) => setDraft({ ...draft, [key]: { ...draft[key], [field]: Number(e.target.value) } })} />
    </label>
  );
  return (
    <div className="space-y-3">
      <div className={card}>
        <p className="text-[13px]">所有规则上线后先「只记日志」两周，每周一 09:00（北京）发周报；你看过周报再逐条改成「真执行」。总开关「自动停真的执行」现在是 <b>{d.autoEnabled ? "开" : "关"}</b>（在「设置」里）。单笔实付低于成本就扣住不在这里，它从上线当天就生效。</p>
        <pre className="mt-2 whitespace-pre-wrap rounded-[10px] bg-black/30 p-3 text-[12px] text-white/70">{d.weeklyText}</pre>
        <Msg text={msg} />
      </div>
      {d.rules.map((r) => (
        <div key={r.key} className={card}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[14px] font-black">{r.group} · {r.title}</p>
            <div className="flex gap-2">
              <button type="button" disabled={!isOwner} className={`${btn} ${r.enabled ? "bg-white/10" : "bg-white/5 text-white/40"}`} onClick={() => void save(r.key, { enabled: !r.enabled })}>{r.enabled ? "已启用" : "已停用"}</button>
              <button type="button" disabled={!isOwner} className={`${btn} ${r.mode === "live" ? "bg-red-600 text-white" : "bg-white/10"}`} onClick={async () => { if (r.mode === "log" && !await confirmBox(`把「${r.title}」改成真执行？到门槛就会：${r.actionLabel}`)) return; void save(r.key, { mode: r.mode === "live" ? "log" : "live" }); }}>{r.mode === "live" ? "真执行" : "只记日志"}</button>
            </div>
          </div>
          <p className="mt-1 text-[12px] text-white/55">{r.desc}</p>
          <p className="mt-1 text-[12px] text-white/70">到门槛：{r.actionLabel}{r.cancelWindowSec ? `（先给 ${r.cancelWindowSec} 秒取消）` : ""} · 现在的门槛 {r.effectiveThreshold}{r.unit} · 7 天：{r.mode === "log" ? `本来会触发 ${r.hits7d.logged} 次` : `提醒 ${r.hits7d.alerted}，执行 ${r.hits7d.executed}，取消 ${r.hits7d.cancelled}`}</p>
          {isOwner ? (
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-6">
              {r.kind === "breaker" ? numField(r.key, "alertThreshold", r.alertThreshold, "提醒门槛") : null}
              {numField(r.key, "actionThreshold", r.actionThreshold, r.kind === "score" ? "门槛" : "动作门槛")}
              {numField(r.key, "windowSec", r.windowSec, "时间窗（秒）")}
              {r.kind === "breaker" ? numField(r.key, "cancelWindowSec", r.cancelWindowSec, "取消窗口（秒）") : numField(r.key, "points", r.points, "加减分")}
              {r.kind === "breaker" ? numField(r.key, "floor", r.floor, "下限") : null}
              {r.kind === "breaker" ? numField(r.key, "multiplier", r.multiplier, "7 天最高×倍数") : null}
              {draft[r.key] ? <button type="button" className={`${btn} col-span-2 bg-emerald-600 text-white sm:col-span-6`} onClick={() => void save(r.key, draft[r.key]!)}>保存门槛</button> : null}
            </div>
          ) : null}
        </div>
      ))}
      <div className={card}>
        <h2 className="text-[15px] font-black">最近命中</h2>
        {(hits.data?.hits ?? []).map((h) => <p key={h.id} className="mt-1 text-[12px] text-white/65">{fmt(h.createdAt)} · {h.title} · {h.scope} · {h.value}（门槛 {h.threshold}）· {({ logged: "只记日志", alerted: "已提醒", pending: "等待取消", executed: "已执行", cancelled: "已取消" } as Record<string, string>)[h.outcome] ?? h.outcome}</p>)}
      </div>
    </div>
  );
}

function SettingsTab({ isOwner }: { isOwner: boolean }) {
  const qc = useQueryClient();
  const q = useOverview();
  const [msg, setMsg] = useState("");
  const [setup, setSetup] = useState<{ otpauthUrl: string; backupCodes: string[] } | null>(null);
  const [current, setCurrent] = useState("");
  const [code, setCode] = useState("");
  const [pass, setPass] = useState("");
  const d = q.data;
  if (!d?.ok) return <p className="text-white/50">{q.isLoading ? "加载中…" : `读取失败：${d?.reason ?? ""}`}</p>;
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-breaker"] });
  const toggle = async (key: string, on: boolean, label: string) => {
    if (!await confirmBox(`${on ? "打开" : "关闭"}「${label}」？`)) return;
    const r = await api.adminUpdateSetting({ key, value: on ? "1" : "0" });
    setMsg(reasonText(r, on ? "已打开" : "已关闭"));
    void refresh();
  };
  const secret = setup ? new URL(setup.otpauthUrl).searchParams.get("secret") ?? "" : "";
  return (
    <div className="space-y-3">
      <div className={card}>
        <h2 className="text-[15px] font-black">开关</h2>
        <SwitchLine label={isHostedShop() ? "手动紧急停止（后台按钮）" : "手动紧急停止（后台按钮、Telegram 指令）"} on={d.manualEnabled} disabled={!isOwner} onChange={(v) => void toggle("breaker_manual_enabled", v, "手动紧急停止")} />
        <SwitchLine label="自动停真的执行（关着时所有规则只记日志）" on={d.autoEnabled} disabled={!isOwner} onChange={(v) => void toggle("breaker_auto_enabled", v, "自动停真的执行")} />
      </div>
      <div className={card}>
        <h2 className="text-[15px] font-black">紧急停止专用验证器 {d.totpBound ? <span className="text-emerald-300">（已绑定）</span> : <span className="text-amber-200">（还没绑定）</span>}</h2>
        <p className="mt-1 text-[12px] text-white/55">和登录用的不是同一个：在手机验证器里另加一条「{siteName()} 紧急停止」（以前绑的叫「熔断」）。恢复只认它。10 个备份码抄在纸上收好，每个只能用一次。</p>
        {isOwner && !setup ? (
          <div className="mt-2 flex gap-2">
            {d.totpBound ? <input aria-label="现在的紧急停止验证码" className={input} placeholder="换新的：先输现在这个的 6 位码" value={current} onChange={(e) => setCurrent(e.target.value.trim())} /> : null}
            <button type="button" className={`${btn} bg-white/10`} onClick={async () => { const r = await api.adminBreakerTotpSetup({ currentCode: current }); if (r.ok) setSetup({ otpauthUrl: r.otpauthUrl, backupCodes: r.backupCodes }); setMsg(reasonText(r, "照下面的步骤加到手机上")); }}>{d.totpBound ? "换一个" : "开始绑定"}</button>
          </div>
        ) : null}
        {setup ? (
          <div className="mt-3 space-y-2 text-[12.5px]">
            <a href={setup.otpauthUrl} className={`${btn} inline-block bg-white/10`}>在手机上打开验证器</a>
            <p>电脑上打不开？在验证器里选「手动输入」，抄这串密钥：<code className="break-all rounded bg-black/40 px-1">{secret}</code></p>
            <p>备份码（只显示这一次）：</p>
            <div className="grid grid-cols-2 gap-1 font-mono sm:grid-cols-5">{setup.backupCodes.map((c) => <span key={c} className="rounded bg-black/40 px-2 py-1">{c}</span>)}</div>
            <div className="flex gap-2">
              <input aria-label="新验证器的 6 位码" className={input} inputMode="numeric" placeholder={`输入手机上「${siteName()} 紧急停止」显示的 6 位码`} value={code} onChange={(e) => setCode(e.target.value.trim())} />
              <button type="button" className={`${btn} bg-emerald-600 text-white`} onClick={async () => { const r = await api.adminBreakerTotpConfirm({ code }); setMsg(reasonText(r, "已绑定")); if (r.ok) { setSetup(null); setCode(""); setCurrent(""); void refresh(); } }}>确认绑定</button>
            </div>
          </div>
        ) : null}
      </div>
      {isHostedShop() ? null : <div className={card}>
        <h2 className="text-[15px] font-black">Telegram 熔断暗号 {d.passphraseSet ? <span className="text-emerald-300">（已设置）</span> : <span className="text-amber-200">（还没设置）</span>}</h2>
        <p className="mt-1 text-[12px] text-white/55">在你的 Telegram 机器人里发「熔断 2 暗号」就能马上熔断（只能升档，永远不能解除）。暗号至少 8 个字、不要有空格，只存加密后的样子，谁都看不到原文。1 小时输错 5 次会锁 1 小时并提醒你。</p>
        {isOwner ? (
          <div className="mt-2 flex gap-2">
            <input aria-label="新暗号" type="password" className={input} placeholder="新暗号" value={pass} onChange={(e) => setPass(e.target.value)} />
            <button type="button" className={`${btn} bg-white/10`} disabled={pass.length < 8} onClick={async () => { const r = await api.adminBreakerSetPassphrase({ passphrase: pass }); setMsg(reasonText(r, "已保存")); if (r.ok) setPass(""); void refresh(); }}>保存</button>
          </div>
        ) : null}
      </div>}
      <Msg text={msg} />
    </div>
  );
}

function SwitchLine({ label, on, disabled, onChange }: { label: string; on: boolean; disabled: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="mt-2 flex items-center justify-between gap-3 text-[13px]">
      <span>{label}</span>
      <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} className={`${btn} ${on ? "bg-emerald-600 text-white" : "bg-white/10 text-white/60"}`}>{on ? "开" : "关"}</button>
    </div>
  );
}

/** 首页的红色按钮：店主才看得到，点进紧急熔断页；熔断中时显示档位。 */
export function BreakerHomeButton({ onOpen }: { onOpen: () => void }) {
  const q = useQuery({ queryKey: ["admin-breaker"], queryFn: () => api.adminBreakerOverview({}), refetchInterval: 30_000 });
  const lv = q.data?.ok ? q.data.level : 0;
  return (
    <button type="button" onClick={onOpen} className="mt-4 flex w-full items-center justify-between rounded-[16px] border px-4 py-3 text-left" style={{ borderColor: "#ff3b3088", background: lv > 0 ? "rgba(255,59,48,0.18)" : "rgba(255,59,48,0.08)" }}>
      <span className="text-[15px] font-black text-red-300">紧急停止</span>
      <span className="text-[12.5px] text-white/70">{lv > 0 ? `已停：${q.data?.ok ? q.data.levelName : ""}` : "出事时点这里，一键止损"}</span>
    </button>
  );
}
