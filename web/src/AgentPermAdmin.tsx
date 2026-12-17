// 合作伙伴和批发 › 权限和分级 (2026-10, phase5-agent-perm.md)。
// 总开关和分级开关、每个级别能做什么（开关 + 次数 / 金额上限）、每个合作伙伴的级别 / 暂停 / 单项例外 / 保证金、
// 待审核（升级申请、合作申请退款 / 确认收款 / 补发、合作级补发的 7 天复核）、全部合作伙伴的操作记录。
// 永不开放的 4 项（确认主站收款、给主站单退款、看卡密、放行风控扣住）只显示，不能开。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { GOLD, GOLD_HI } from "./RichEditor";
import { confirmBox, promptBox } from "./admin/dialogs"; // 后台自己的确认框（第 7 步收尾）

const TIER_LABEL: Record<string, string> = { basic: "基础", certified: "认证", partner: "合作" };
const TIERS = ["basic", "certified", "partner"] as const;
type Tier = (typeof TIERS)[number];
const yuan = (fen: number) => `¥${(fen / 100).toFixed(fen % 100 === 0 ? 0 : 2)}`;
const when = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const card = "rounded-[16px] border border-white/10 bg-white/[0.03] p-4";
const input = "rounded-[10px] border border-white/15 bg-black/40 px-2 py-1 text-[12.5px] text-white";
const btn = "rounded-full border px-3 py-1 text-[11.5px] font-bold disabled:opacity-40";
const goldBtn = { borderColor: GOLD, color: GOLD_HI };
const RESULT: Record<string, { label: string; cls: string }> = {
  ok: { label: "成功", cls: "text-emerald-300" }, failed: { label: "没做成", cls: "text-white/60" },
  denied: { label: "被拒绝", cls: "text-amber-300" }, violation: { label: "越权", cls: "text-red-300" },
};
const REQ_LABEL: Record<string, string> = { refund: "退款", confirm: "确认收款", resend: "补发" };

function Switch({ k, label, desc, on, onDone }: { k: string; label: string; desc: string; on: boolean; onDone: () => void }) {
  const [msg, setMsg] = useState("");
  const flip = async () => {
    if (!await confirmBox(on ? `确定关掉「${label}」吗？` : `确定打开「${label}」吗？`)) return;
    const r = await api.adminUpdateSetting({ key: k, value: on ? "0" : "1" });
    setMsg(r.ok ? "" : r.reason);
    onDone();
  };
  return (
    <div className="flex flex-wrap items-center gap-3 py-1.5">
      <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-black ${on ? "bg-emerald-500/20 text-emerald-200" : "bg-white/10 text-white/60"}`}>{on ? "已打开" : "关着"}</span>
      <span className="text-[13px] font-bold">{label}</span>
      <span className="text-[11.5px] text-white/50">{desc}</span>
      <button type="button" onClick={() => void flip()} className={`ml-auto ${btn}`} style={goldBtn}>{on ? "关掉" : "打开"}</button>
      {msg ? <span className="w-full text-[11.5px] text-red-300">{msg}</span> : null}
    </div>
  );
}

export function AgentPermAdmin() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"agents" | "matrix" | "review" | "log">("agents");
  const [agentId, setAgentId] = useState<number | null>(null);
  const q = useQuery({ queryKey: ["admin-agent-perm"], queryFn: () => api.adminAgentPermOverview({}) });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["admin-agent-perm"] }); void qc.invalidateQueries({ queryKey: ["admin-agent-perm-detail"] }); void qc.invalidateQueries({ queryKey: ["admin-agent-perm-review"] }); };
  const d = q.data?.ok ? q.data : null;
  if (q.isLoading) return <p className="text-[13px] text-white/60">读取中…</p>;
  if (!d) return <p className="text-[13px] text-red-300">{q.data?.reason ?? "读取失败"}</p>;
  const pendingAll = d.pending.applications + d.pending.requests + d.pending.resends;
  return (
    <div className="space-y-4">
      <div className={card}>
        <h2 className="text-[15px] font-black">开关</h2>
        <p className="mt-1 text-[12px] text-white/55">两个都关着时，合作后台和现在完全一样。先开「权限框架」：合作伙伴现有的功能照常能用，每一步都记操作记录，碰别人的单会报警并自动暂停；再开「分级」：基础 / 认证 / 合作三级生效。</p>
        <Switch k="agent_perm_enabled" label="合作权限框架（总开关）" desc="关着 = 现状" on={d.enabled} onDone={refresh} />
        <Switch k="agent_tiers_enabled" label="合作伙伴分级" desc="要先开总开关；关着时所有合作伙伴按「基础」" on={d.tiersEnabled} onDone={refresh} />
        <Switch k="agent_perm_suspend_on_violation" label="越权时自动暂停权限" desc="合作伙伴碰了别人的单：暂停到你恢复为止（只能查看）" on={d.suspendOnViolation} onDone={refresh} />
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          {d.tiers.map((t) => (
            <div key={t.tier} className="rounded-[12px] border border-white/10 p-3">
              <p className="text-[13px] font-black">{t.label}级 · 保证金 {yuan(t.depositFen)}</p>
              <p className="mt-1 text-[11.5px] text-white/55">{t.requirement}</p>
            </div>
          ))}
        </div>
      </div>

      <div role="tablist" className="flex flex-wrap gap-2">
        {([["agents", "合作伙伴"], ["matrix", "每级能做什么"], ["review", `待审核${pendingAll ? `（${pendingAll}）` : ""}`], ["log", "操作记录"]] as const).map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`${btn} ${tab === k ? "bg-white/10" : ""}`} style={goldBtn}>{label}</button>
        ))}
      </div>

      {tab === "agents" && (
        <div className={card}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-[12.5px]">
              <thead className="text-white/50"><tr><th className="py-1">合作伙伴</th><th>级别</th><th>保证金</th><th>24 小时</th><th>状态</th><th /></tr></thead>
              <tbody>
                {d.agents.map((a) => (
                  <tr key={a.id} className="border-t border-white/5">
                    <td className="py-1.5">#{a.id} {a.name} <span className="text-white/40">{a.refCode}</span>{a.status !== "approved" ? <span className="ml-1 text-white/40">（{a.status}）</span> : null}</td>
                    <td>{TIER_LABEL[a.tier] ?? a.tier}{a.overrides ? <span className="ml-1 text-[11px] text-amber-200">例外 {a.overrides}</span> : null}</td>
                    <td className={a.depositLockedFen < a.depositRequiredFen ? "text-amber-300" : ""}>{yuan(a.depositLockedFen)} / {yuan(a.depositRequiredFen)}{a.depositFrozenFen ? <span className="ml-1 text-white/50">冻结 {yuan(a.depositFrozenFen)}</span> : null}</td>
                    <td>{a.ops24h} 次{a.problems24h ? <span className="ml-1 text-red-300">拒绝 {a.problems24h}</span> : null}</td>
                    <td>{a.suspended ? <span className="text-red-300">已暂停</span> : <span className="text-white/50">正常</span>}</td>
                    <td><button type="button" onClick={() => setAgentId(a.id === agentId ? null : a.id)} className={btn} style={goldBtn}>{a.id === agentId ? "收起" : "管理"}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {agentId ? <AgentDetail agentId={agentId} perms={d.perms} onChange={refresh} /> : null}
        </div>
      )}

      {tab === "matrix" && <Matrix perms={d.perms} never={d.never} onChange={refresh} />}
      {tab === "review" && <Review onChange={refresh} />}
      {tab === "log" && <OpLog />}
    </div>
  );
}

type PermRow = { key: string; label: string; group: string; legacy: boolean; fixed: boolean; note: string; rules: Record<string, { enabled: boolean; dailyCap: number; perOrderDailyCap: number; amountCapFen: number; dailyAmountCapFen: number; needsApproval: boolean; custom: boolean }> };

function Matrix({ perms, never, onChange }: { perms: PermRow[]; never: { key: string; label: string }[]; onChange: () => void }) {
  const [msg, setMsg] = useState("");
  const save = async (tier: Tier, p: PermRow, patch: Partial<PermRow["rules"][string]>) => {
    const cur = p.rules[tier]!;
    const r = await api.adminSetAgentTierRule({ tier, perm: p.key, rule: { enabled: cur.enabled, dailyCap: cur.dailyCap, perOrderDailyCap: cur.perOrderDailyCap, amountCapFen: cur.amountCapFen, dailyAmountCapFen: cur.dailyAmountCapFen, needsApproval: cur.needsApproval, ...patch } });
    setMsg(r.ok ? "已保存" : r.reason);
    onChange();
  };
  const reset = async (tier: Tier, p: PermRow) => { const r = await api.adminSetAgentTierRule({ tier, perm: p.key, reset: true }); setMsg(r.ok ? "已恢复默认" : r.reason); onChange(); };
  const num = (label: string, v: number, onSave: (n: number) => void, unitFen = false) => (
    <label className="flex items-center gap-1 text-[11px] text-white/55">{label}
      <input type="number" min={0} defaultValue={unitFen ? v / 100 : v} onBlur={(e) => { const n = Math.max(0, Number(e.target.value) || 0); const val = unitFen ? Math.round(n * 100) : Math.round(n); if (val !== v) onSave(val); }} className={`${input} w-16`} />
    </label>
  );
  return (
    <div className="space-y-3">
      <div className={card}>
        <h3 className="text-[14px] font-black">永远不开放（任何级别、任何例外都不能开）</h3>
        <ul className="mt-2 list-disc pl-5 text-[12.5px] text-white/70">{never.map((n) => <li key={n.key}>{n.label}</li>)}</ul>
      </div>
      {msg ? <p className="text-[12px] text-amber-200">{msg}</p> : null}
      {perms.map((p) => (
        <div key={p.key} className={card}>
          <p className="text-[13px] font-black">{p.label} <span className="ml-1 text-[11px] font-normal text-white/40">{p.group}{p.legacy ? " · 合作伙伴现有功能" : " · 新功能"}</span></p>
          {p.note ? <p className="mt-0.5 text-[11.5px] text-white/50">{p.note}</p> : null}
          {p.fixed ? <p className="mt-1 text-[11.5px] text-white/50">固定开着（暂停的合作伙伴也能查看）。</p> : (
            <div className="mt-2 grid gap-2 md:grid-cols-3">
              {TIERS.map((t) => {
                const r = p.rules[t]!;
                return (
                  <div key={t} className="rounded-[12px] border border-white/10 p-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[12px] font-bold">{TIER_LABEL[t]}</span>
                      <button type="button" onClick={() => void save(t, p, { enabled: !r.enabled })} className={`${btn} ${r.enabled ? "bg-emerald-500/20 text-emerald-200" : "text-white/60"}`} style={{ borderColor: "rgba(255,255,255,0.2)" }}>{r.enabled ? "能做" : "不能"}</button>
                      {r.custom ? <button type="button" onClick={() => void reset(t, p)} className="text-[11px] text-white/50 underline">恢复默认</button> : null}
                    </div>
                    {r.enabled ? (
                      <div className="mt-1.5 flex flex-wrap gap-2">
                        {num("24h 次数", r.dailyCap, (n) => void save(t, p, { dailyCap: n }))}
                        {num("每单 24h", r.perOrderDailyCap, (n) => void save(t, p, { perOrderDailyCap: n }))}
                        {num("单笔 ¥", r.amountCapFen, (n) => void save(t, p, { amountCapFen: n }), true)}
                        {num("24h 合计 ¥", r.dailyAmountCapFen, (n) => void save(t, p, { dailyAmountCapFen: n }), true)}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ))}
      <p className="text-[11.5px] text-white/45">数字填 0 = 不限。改完点别处就保存。</p>
    </div>
  );
}

function AgentDetail({ agentId, perms, onChange }: { agentId: number; perms: PermRow[]; onChange: () => void }) {
  const q = useQuery({ queryKey: ["admin-agent-perm-detail", agentId], queryFn: () => api.adminAgentPermDetail({ agentId }) });
  const [msg, setMsg] = useState("");
  const [dep, setDep] = useState({ amount: "", ref: "", note: "" });
  const d = q.data?.ok ? q.data : null;
  if (!d) return <p className="mt-3 text-[12px] text-white/60">{q.isLoading ? "读取中…" : q.data?.reason}</p>;
  const done = (r: { ok: boolean; reason: string }) => { setMsg(r.ok ? "已保存" : r.reason); onChange(); void q.refetch(); };
  const setTier = async (tier: Tier) => { const reason = await promptBox(`把级别改成「${TIER_LABEL[tier]}」的原因：`); if (!reason) return; done(await api.adminSetAgentTier({ agentId, tier, reason })); };
  const suspend = async () => { const reason = await promptBox(d.suspended ? "恢复权限的说明：" : "暂停全部权限的原因："); if (!reason) return; done(await api.adminSetAgentSuspended({ agentId, suspended: !d.suspended, reason })); };
  const override = async (perm: string, enabled: boolean | null) => done(await api.adminSetAgentPermOverride({ agentId, perm, enabled }));
  const record = async () => {
    const amountYuan = Number(dep.amount);
    if (!(amountYuan > 0) || !dep.ref.trim()) { setMsg("金额和转账凭证（USDT 哈希或对公流水号）都要填"); return; }
    if (!await confirmBox(`确认收到这个合作伙伴的保证金 ¥${amountYuan}（${dep.ref}）？`)) return;
    done(await api.adminRecordAgentDeposit({ agentId, amountYuan, ref: dep.ref.trim(), note: dep.note.trim() }));
    setDep({ amount: "", ref: "", note: "" });
  };
  const refund = async () => {
    const amount = await promptBox("退回多少保证金（元）？退出流程：最后一单交付后 30 天、结清后原路退回。");
    const amountYuan = Number(amount);
    if (!(amountYuan > 0)) return;
    const note = await promptBox("退回说明（原路退回到哪里）：");
    if (!note) return;
    const r = await api.adminRefundAgentDeposit({ agentId, amountYuan, note });
    done({ ok: r.ok, reason: r.reason });
  };
  const ov = new Map(d.overrides.map((o) => [o.perm, o.enabled] as const));
  return (
    <div className="mt-4 space-y-3 border-t border-white/10 pt-4">
      {msg ? <p className="text-[12px] text-amber-200">{msg}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-bold">级别：{TIER_LABEL[d.tier]}{d.effectiveTier !== d.tier ? `（分级关着，现在按${TIER_LABEL[d.effectiveTier]}）` : ""}</span>
        {TIERS.filter((t) => t !== d.tier).map((t) => <button key={t} type="button" onClick={() => void setTier(t)} className={btn} style={goldBtn}>改成{TIER_LABEL[t]}</button>)}
        <button type="button" onClick={() => void suspend()} className={btn} style={{ borderColor: d.suspended ? GOLD : "#f87171", color: d.suspended ? GOLD_HI : "#fca5a5" }}>{d.suspended ? "恢复权限" : "暂停全部权限"}</button>
        {d.suspended ? <span className="text-[11.5px] text-red-300">暂停原因：{d.suspendReason}（{when(d.suspendedAt)}）</span> : null}
      </div>

      <div>
        <p className="text-[13px] font-bold">保证金：{yuan(d.deposit.lockedFen)}（要求 {yuan(d.deposit.requiredFen)}）{d.deposit.frozenFen ? `，补发待复核冻结 ${yuan(d.deposit.frozenFen)}` : ""}</p>
        <p className="text-[11.5px] text-white/50">认证级的 ¥1,000 就是自有收款的投诉保证金，同一笔，不叠加。只收 USDT / 对公转账。</p>
        <div className="mt-1.5 flex flex-wrap gap-2">
          <input placeholder="金额（元）" value={dep.amount} onChange={(e) => setDep({ ...dep, amount: e.target.value })} className={`${input} w-24`} />
          <input placeholder="转账凭证" value={dep.ref} onChange={(e) => setDep({ ...dep, ref: e.target.value })} className={`${input} w-48`} />
          <input placeholder="备注" value={dep.note} onChange={(e) => setDep({ ...dep, note: e.target.value })} className={`${input} w-40`} />
          <button type="button" onClick={() => void record()} className={btn} style={goldBtn}>记保证金到账</button>
          <button type="button" onClick={() => void refund()} className={btn} style={{ borderColor: "rgba(255,255,255,0.25)", color: "rgba(255,255,255,0.7)" }}>退回保证金</button>
        </div>
        {d.deposit.history.length ? (
          <ul className="mt-2 max-h-40 overflow-y-auto text-[11.5px] text-white/60">
            {d.deposit.history.map((h) => <li key={h.id}>{when(h.at)} · {h.bucket === "locked" ? "保证金" : h.bucket === "frozen" ? "冻结" : "可用"} {h.fen > 0 ? "+" : ""}{yuan(h.fen)} · {h.note || h.kind} {h.ref ? `（${h.ref}）` : ""}</li>)}
          </ul>
        ) : null}
      </div>

      <div>
        <p className="text-[13px] font-bold">这个合作伙伴现在能做什么（单项例外只对这个合作伙伴有效）</p>
        <div className="mt-1.5 space-y-1">
          {d.perms.map((p) => {
            const def = perms.find((x) => x.key === p.key);
            const o = ov.get(p.key);
            return (
              <div key={p.key} className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className={p.allowed ? "text-emerald-300" : "text-white/40"}>{p.allowed ? "✓" : "✗"}</span>
                <span>{p.label}</span>
                {!p.allowed && p.why ? <span className="text-white/40">（{p.why}）</span> : null}
                {p.used24h ? <span className="text-white/40">24h 用了 {p.used24h} 次</span> : null}
                {def && !def.fixed ? (
                  <span className="ml-auto flex gap-1">
                    {o === undefined ? null : <span className="text-amber-200">例外：{o ? "放开" : "关掉"}</span>}
                    <button type="button" onClick={() => void override(p.key, true)} className="text-[11px] underline text-white/60">单独放开</button>
                    <button type="button" onClick={() => void override(p.key, false)} className="text-[11px] underline text-white/60">单独关掉</button>
                    {o !== undefined ? <button type="button" onClick={() => void override(p.key, null)} className="text-[11px] underline text-white/60">跟级别走</button> : null}
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      <div>
        <p className="text-[13px] font-bold">最近操作</p>
        <LogTable entries={d.log.map((e) => ({ ...e, agentName: "" }))} />
      </div>
    </div>
  );
}

function LogTable({ entries }: { entries: { id: number; agentId: number; agentName: string; action: string; permLabel: string; target: string; result: string; reason: string; amountFen: number; ip: string; createdAt: number }[] }) {
  if (!entries.length) return <p className="text-[12px] text-white/50">还没有记录。</p>;
  return (
    <div className="max-h-[420px] overflow-auto">
      <table className="w-full min-w-[640px] text-left text-[11.5px]">
        <thead className="text-white/45"><tr><th className="py-1">时间</th><th>合作伙伴</th><th>做什么</th><th>对象</th><th>结果</th></tr></thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.id} className="border-t border-white/5 align-top">
              <td className="py-1 whitespace-nowrap">{when(e.createdAt)}</td>
              <td>#{e.agentId} {e.agentName}</td>
              <td>{e.permLabel}<span className="block text-white/35">{e.action}</span></td>
              <td>{e.target}{e.amountFen ? ` · ${yuan(e.amountFen)}` : ""}</td>
              <td className={RESULT[e.result]?.cls ?? ""}>{RESULT[e.result]?.label ?? e.result}{e.reason ? <span className="block text-white/45">{e.reason.replace(/^[a-z_]+: /, "")}</span> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function OpLog() {
  const [problems, setProblems] = useState(false);
  const q = useQuery({ queryKey: ["admin-agent-oplog", problems], queryFn: () => api.adminAgentOpLog({ problemsOnly: problems }) });
  return (
    <div className={card}>
      <label className="flex items-center gap-2 text-[12.5px]"><input type="checkbox" checked={problems} onChange={(e) => setProblems(e.target.checked)} />只看被拒绝和越权的</label>
      <div className="mt-2">{q.data?.ok ? <LogTable entries={q.data.entries} /> : <p className="text-[12px] text-white/60">{q.isLoading ? "读取中…" : q.data?.reason}</p>}</div>
    </div>
  );
}

function Review({ onChange }: { onChange: () => void }) {
  const apps = useQuery({ queryKey: ["admin-agent-perm-review", "apps"], queryFn: () => api.adminListAgentTierApplications({ status: "pending" }) });
  const reqs = useQuery({ queryKey: ["admin-agent-perm-review", "reqs"], queryFn: () => api.adminListAgentRequests({ status: "pending" }) });
  const resends = useQuery({ queryKey: ["admin-agent-perm-review", "resends"], queryFn: () => api.adminListAgentResends({ status: "pending_review" }) });
  const [msg, setMsg] = useState("");
  const [doc, setDoc] = useState<{ name: string; mime: string; dataUrl: string } | null>(null);
  const after = (r: { ok: boolean; reason: string }) => { setMsg(r.ok ? "已处理" : r.reason); onChange(); void apps.refetch(); void reqs.refetch(); void resends.refetch(); };
  const decideApp = async (id: string, approve: boolean) => { const note = await promptBox(approve ? "批准说明（例如：实名核对通过，身份证尾号对得上）：" : "拒绝原因（会发给合作伙伴）："); if (!note) return; after(await api.adminDecideAgentTierApplication({ applicationId: id, approve, note })); };
  const showDoc = async (id: string, index: number) => { const r = await api.adminGetAgentTierDoc({ applicationId: id, index }); if (r.ok) setDoc(r); else setMsg(r.reason); };
  const decideReq = async (id: string, done: boolean) => { const note = await promptBox(done ? "处理说明（例如：已在订单页退款）：" : "不同意的原因（会发给合作伙伴）："); if (!note) return; after(await api.adminDecideAgentRequest({ id, done, note })); };
  const review = async (id: string, outcome: "return" | "deduct") => { const note = await promptBox(outcome === "return" ? "退回保证金的说明（平台承担）：" : "扣除的说明（合作伙伴承担）："); if (!note) return; after(await api.adminReviewAgentResend({ id, outcome, note })); };
  return (
    <div className="space-y-3">
      {msg ? <p className="text-[12px] text-amber-200">{msg}</p> : null}
      <div className={card}>
        <h3 className="text-[14px] font-black">升级申请</h3>
        <p className="text-[11.5px] text-white/50">看资料 → 记保证金到账（在「合作伙伴」里点管理）→ 批准。审核结束后资料文件会删掉，只留核对结果和身份证尾号。</p>
        {(apps.data?.ok ? apps.data.applications : []).map((a) => (
          <div key={a.id} className="mt-2 rounded-[12px] border border-white/10 p-3 text-[12.5px]">
            <p className="font-bold">#{a.agentId} {a.agentName} → {TIER_LABEL[a.toTier] ?? a.toTier} <span className="font-normal text-white/40">{when(a.createdAt)}</span></p>
            <p className="text-white/70">实名：{a.realName}（身份证尾号 {a.idLast4}）{a.licenseName ? ` · 执照：${a.licenseName} ${a.licenseNo}` : ""}</p>
            {a.note ? <p className="text-white/60">说明：{a.note}</p> : null}
            <p className={a.depositLockedFen >= a.depositNeededFen ? "text-emerald-300" : "text-amber-300"}>保证金 {yuan(a.depositLockedFen)} / 要求 {yuan(a.depositNeededFen)}</p>
            <ul className="text-[11.5px] text-white/50">{a.hints.map((h) => <li key={h}>· {h}</li>)}</ul>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {a.docs.map((dd, i) => <button key={i} type="button" onClick={() => void showDoc(a.id, i)} className="text-[11.5px] underline text-white/70">看资料 {i + 1}（{dd.name}）</button>)}
              <button type="button" onClick={() => void decideApp(a.id, true)} className={btn} style={goldBtn}>批准</button>
              <button type="button" onClick={() => void decideApp(a.id, false)} className={btn} style={{ borderColor: "rgba(255,255,255,0.25)", color: "rgba(255,255,255,0.7)" }}>拒绝</button>
            </div>
          </div>
        ))}
        {apps.data?.ok && !apps.data.applications.length ? <p className="mt-2 text-[12px] text-white/50">没有待审核的申请。</p> : null}
      </div>
      {doc ? (
        <div className={card}>
          <div className="flex items-center"><p className="text-[12.5px] font-bold">{doc.name}</p><button type="button" onClick={() => setDoc(null)} className="ml-auto text-[12px] underline">关掉</button></div>
          {doc.mime === "application/pdf" ? <iframe title={doc.name} src={doc.dataUrl} className="mt-2 h-[480px] w-full rounded-[8px] bg-white" /> : <img src={doc.dataUrl} alt={doc.name} className="mt-2 max-h-[480px] rounded-[8px]" />}
        </div>
      ) : null}

      <div className={card}>
        <h3 className="text-[14px] font-black">合作申请（退款 / 确认收款 / 补发）</h3>
        <p className="text-[11.5px] text-white/50">合作伙伴只能申请，钱和货的操作还是你在「订单」里做。做完回来点「已处理」，合作伙伴会收到邮件。</p>
        {(reqs.data?.ok ? reqs.data.requests : []).map((r) => (
          <div key={r.id} className="mt-2 flex flex-wrap items-center gap-2 rounded-[12px] border border-white/10 p-3 text-[12.5px]">
            <span className="font-bold">合作申请{REQ_LABEL[r.kind] ?? r.kind}</span>
            <span>{r.orderId}</span><span className="text-white/50">{yuan(r.amountFen)} · #{r.agentId} {r.agentName} · {when(r.createdAt)}</span>
            <span className="w-full text-white/70">理由：{r.reason}</span>
            <button type="button" onClick={() => void decideReq(r.id, true)} className={btn} style={goldBtn}>已处理</button>
            <button type="button" onClick={() => void decideReq(r.id, false)} className={btn} style={{ borderColor: "rgba(255,255,255,0.25)", color: "rgba(255,255,255,0.7)" }}>不同意</button>
          </div>
        ))}
        {reqs.data?.ok && !reqs.data.requests.length ? <p className="mt-2 text-[12px] text-white/50">没有待处理的申请。</p> : null}
      </div>

      <div className={card}>
        <h3 className="text-[14px] font-black">合作级补发复核（7 天内）</h3>
        <p className="text-[11.5px] text-white/50">补发的钱已经先从保证金里冻结。货有问题（平台承担）→ 退回；合作伙伴的责任 → 扣除。</p>
        {(resends.data?.ok ? resends.data.resends : []).map((r) => (
          <div key={r.id} className="mt-2 flex flex-wrap items-center gap-2 rounded-[12px] border border-white/10 p-3 text-[12.5px]">
            <span className="font-bold">{r.orderId}</span><span>{yuan(r.amountFen)}</span>
            <span className={r.reviewDueAt < Date.now() ? "text-red-300" : "text-white/50"}>#{r.agentId} {r.agentName} · 复核期限 {when(r.reviewDueAt)}</span>
            <span className="w-full text-white/70">理由：{r.reason}</span>
            <button type="button" onClick={() => void review(r.id, "return")} className={btn} style={goldBtn}>退回保证金</button>
            <button type="button" onClick={() => void review(r.id, "deduct")} className={btn} style={{ borderColor: "rgba(255,255,255,0.25)", color: "rgba(255,255,255,0.7)" }}>扣除</button>
          </div>
        ))}
        {resends.data?.ok && !resends.data.resends.length ? <p className="mt-2 text-[12px] text-white/50">没有待复核的补发。</p> : null}
      </div>
    </div>
  );
}
