// 发货流程（2026-10-20）：多步发货，每步 = 一个接口实例 + 它的一个动作。
// 发货方式选「按流程」时，付款后按这里的步骤依次执行；改流程只影响之后的新订单。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";

type StepDraft = { instanceKey: string; actionName: string };
type Draft = { id: number; name: string; enabled: number; failurePolicy: "manual" | "stop"; steps: StepDraft[] };
const BLANK: Draft = { id: 0, name: "", enabled: 1, failurePolicy: "manual", steps: [{ instanceKey: "", actionName: "" }] };

const field = "mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white";

export function FlowsAdmin() {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [msg, setMsg] = useState("");
  const [usedBy, setUsedBy] = useState<string[]>([]);
  const flowsQ = useQuery({ queryKey: ["admin-flows"], queryFn: () => api.adminListFlows({}) });
  const instancesQ = useQuery({ queryKey: ["admin-instances"], queryFn: () => api.adminListInstances({}) });
  const adaptersQ = useQuery({ queryKey: ["admin-adapters"], queryFn: () => api.adminListAdapters({}) });
  const instances = instancesQ.data?.instances ?? [];
  const adapters = adaptersQ.data?.adapters ?? [];
  // the actions an instance offers: its adapter's actions; a manual instance has one "人工处理" step
  const actionsOf = (key: string) => {
    const inst = instances.find((i) => i.key === key);
    if (!inst) return [];
    if (inst.type === "manual") return [{ key: "manual", label: "人工处理", description: "进人工队列，操作员办完后确认" }];
    return adapters.find((a) => a.type === inst.type)?.fulfillmentActions ?? [];
  };

  const open = async (id: number) => {
    setMsg("");
    const r = await api.adminGetFlowDetail({ id });
    if (!r.ok || !r.flow) { setMsg(r.reason); return; }
    setDraft({ id: r.flow.id, name: r.flow.name, enabled: r.flow.enabled, failurePolicy: r.flow.failurePolicy === "stop" ? "stop" : "manual", steps: r.steps.map((s) => ({ instanceKey: s.instanceKey, actionName: s.actionName })) });
    setUsedBy(r.usedBy);
  };
  const save = async () => {
    if (!draft) return;
    const steps = draft.steps.filter((s) => s.instanceKey && s.actionName).map((s) => ({ ...s, params: {} }));
    if (!draft.name.trim() || steps.length === 0) { setMsg("请填写名称，并至少设置一个完整的步骤"); return; }
    const r = await api.adminUpsertFlow({ id: draft.id || undefined, name: draft.name.trim(), enabled: draft.enabled, failurePolicy: draft.failurePolicy, steps });
    setMsg(r.ok ? "已保存。之后的新订单按新流程执行，已下的订单不受影响。" : r.reason);
    if (r.ok) { qc.invalidateQueries({ queryKey: ["admin-flows"] }); setDraft({ ...draft, id: r.id }); }
  };
  const remove = async () => {
    if (!draft?.id) return;
    const r = await api.adminDeleteFlow({ id: draft.id });
    setMsg(r.ok ? "已删除" : r.reason);
    if (r.ok) { setDraft(null); qc.invalidateQueries({ queryKey: ["admin-flows"] }); }
  };
  const setStep = (i: number, patch: Partial<StepDraft>) => draft && setDraft({ ...draft, steps: draft.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });

  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-[26px] font-black">发货流程</h1>
          <p className="mt-1 text-[12.5px] text-white/50">一个流程是几步发货动作，按顺序执行。发货方式里选「按流程」就会用它。某一步结果不明时会停下来转人工，不会自动重做。</p>
        </div>
        <button type="button" onClick={() => { setDraft({ ...BLANK, steps: [{ instanceKey: "", actionName: "" }] }); setUsedBy([]); setMsg(""); }} className="shrink-0 rounded-full px-5 py-2.5 text-[13px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>新建流程</button>
      </div>
      {msg ? <p className="mt-3 rounded-[14px] border border-white/15 bg-white/[0.05] p-3 text-[12.5px] font-semibold text-white/85">{msg}</p> : null}
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        {(flowsQ.data?.flows ?? []).map((f) => (
          <button key={f.id} type="button" onClick={() => open(f.id)} className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4 text-left hover:border-white/25">
            <span className="font-display text-[15px] font-black">{f.name}</span>
            <span className={`ml-2 rounded-full px-2 py-0.5 text-[10px] font-black ${f.enabled ? "bg-emerald-500/15 text-emerald-200" : "bg-white/10 text-white/45"}`}>{f.enabled ? "启用中" : "已停用"}</span>
          </button>
        ))}
        {flowsQ.data && flowsQ.data.flows.length === 0 ? <p className="text-[12px] text-white/45">还没有流程。大多数商品直接在发货方式里绑一个接口实例就够了。</p> : null}
      </div>

      {draft ? (
        <div className="mt-5 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
          <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>{draft.id ? "编辑流程" : "新建流程"}</h2>
          <div className="mt-3 grid gap-2 md:grid-cols-3">
            <label className="block"><span className="text-[11px] font-bold text-white/55">名称</span><input aria-label="流程名称" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={field} /></label>
            <label className="block"><span className="text-[11px] font-bold text-white/55">某一步失败时</span><select aria-label="失败处理" value={draft.failurePolicy} onChange={(e) => setDraft({ ...draft, failurePolicy: e.target.value === "stop" ? "stop" : "manual" })} className={field}><option value="manual">转人工继续</option><option value="stop">停止</option></select></label>
            <label className="flex items-end gap-2 pb-3 text-[12px] font-black text-white/75"><input type="checkbox" aria-label="启用流程" checked={draft.enabled === 1} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked ? 1 : 0 })} /> 启用</label>
          </div>
          <p className="mt-4 text-[11px] font-bold text-white/55">步骤</p>
          {draft.steps.map((s, i) => {
            const acts = actionsOf(s.instanceKey);
            return (
              <div key={i} className="mt-2 grid items-end gap-2 rounded-[14px] border border-white/10 p-3 md:grid-cols-[2rem_1fr_1fr_auto]">
                <span className="font-display text-[15px] font-black text-white/60">{i + 1}</span>
                <label className="block"><span className="text-[11px] font-bold text-white/55">接口实例</span><select aria-label={`第${i + 1}步实例`} value={s.instanceKey} onChange={(e) => { const a = actionsOf(e.target.value); setStep(i, { instanceKey: e.target.value, actionName: a[0]?.key ?? "" }); }} className={field}><option value="">请选择</option>{instances.map((inst) => <option key={inst.key} value={inst.key}>{inst.name}{inst.mode === "live" ? "" : "（模拟）"}</option>)}</select></label>
                <label className="block"><span className="text-[11px] font-bold text-white/55">动作</span><select aria-label={`第${i + 1}步动作`} value={s.actionName} onChange={(e) => setStep(i, { actionName: e.target.value })} className={field} disabled={!s.instanceKey}>{acts.length === 0 ? <option value="">这个实例没有可用动作</option> : acts.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}</select></label>
                <button type="button" onClick={() => setDraft({ ...draft, steps: draft.steps.filter((_, j) => j !== i) })} disabled={draft.steps.length <= 1} className="mb-1 rounded-full border border-red-400/50 px-3 py-1.5 text-[11.5px] font-bold text-red-300 disabled:opacity-30">删除</button>
              </div>
            );
          })}
          <button type="button" onClick={() => setDraft({ ...draft, steps: [...draft.steps, { instanceKey: "", actionName: "" }] })} disabled={draft.steps.length >= 10} className="mt-2 rounded-full border px-4 py-2 text-[12px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>+ 加一步</button>
          {usedBy.length ? <p className="mt-3 text-[11.5px] text-white/50">正在使用：{usedBy.join("；")}</p> : null}
          <div className="mt-4 flex gap-2">
            <button type="button" onClick={save} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存流程</button>
            {draft.id ? <button type="button" onClick={remove} className="rounded-full border border-red-400/50 px-5 py-2.5 text-[13px] font-bold text-red-300">删除流程</button> : null}
            <button type="button" onClick={() => setDraft(null)} className="rounded-full border border-white/15 px-5 py-2.5 text-[13px] font-bold text-white/70">关闭</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
