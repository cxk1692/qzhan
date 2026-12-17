// 商品英文（2026-10-22 中英切换）：规格、品牌、分类的中文由服务器自动翻成英文（定时任务，用后台填的
// Anthropic API key）；这里能看、能手改，手改过的不再自动覆盖；清空英文就回到自动翻译。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";
const KIND_LABEL: Record<string, string> = { category: "分类", brand: "品牌", spec: "规格" };
const FIELD_LABEL: Record<string, string> = { name: "名称", subtitle: "副标题", description: "介绍", intro: "简介", mustRead: "购买必读" };

export function ProductEnglishAdmin() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-translations"], queryFn: () => api.adminListContentTranslations({}) });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const [keyDraft, setKeyDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = q.data?.ok ? q.data.rows : [];
  const id = (r: { kind: string; refId: number; field: string }) => `${r.kind}:${r.refId}:${r.field}`;
  const pending = rows.filter((r) => !r.en || r.stale).length;

  const saveKey = async () => {
    const r = await api.adminSetAiKeys({ anthropicApiKey: keyDraft.trim() });
    setMsg(r.ok ? "API key 已保存（只写，不会再显示）" : r.reason); if (r.ok) { setKeyDraft(""); void qc.invalidateQueries({ queryKey: ["admin-translations"] }); }
  };
  const translateNow = async () => {
    setBusy(true);
    try { const r = await api.adminTranslateContent({ limit: 25 }); setMsg(r.ok ? (r.reason === "nothing_to_do" ? "没有要翻译的" : `这次翻了 ${r.translated} 条，还剩 ${r.pending} 条（定时任务每 10 分钟会继续）`) : r.reason); }
    finally { setBusy(false); void qc.invalidateQueries({ queryKey: ["admin-translations"] }); void qc.invalidateQueries({ queryKey: ["storefront"], refetchType: "all" }); }
  };
  const save = async (r: typeof rows[number]) => {
    const textEn = draft[id(r)] ?? r.en;
    const res = await api.adminSaveContentTranslation({ kind: r.kind as "spec" | "brand" | "category", refId: r.refId, field: r.field, textEn });
    setMsg(res.ok ? (res.reason === "reset" ? `已清空，${r.label} 的${FIELD_LABEL[r.field] ?? r.field}会重新自动翻译` : `已保存 ${r.label} 的${FIELD_LABEL[r.field] ?? r.field}（不再自动覆盖）`) : res.reason);
    setDraft((d) => { const n = { ...d }; delete n[id(r)]; return n; });
    void qc.invalidateQueries({ queryKey: ["admin-translations"] }); void qc.invalidateQueries({ queryKey: ["storefront"], refetchType: "all" });
  };

  return (
    <div>
      <h1 className="font-display text-[26px] font-black">商品英文</h1>
      <p className="mt-1 text-[12.5px] text-white/50">顾客切到 English 时看到的商品名称、介绍、购买必读。中文改了会自动重新翻译；你在这里改过的英文不会被覆盖，清空就回到自动翻译。</p>
      <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[13px] font-bold">{q.data?.keySet ? "翻译密钥：已设置" : "翻译密钥：还没设置"}</span>
          <span className="text-[12px] text-white/50">待翻译 {pending} 条 / 共 {rows.length} 条</span>
          <button type="button" disabled={busy || !q.data?.keySet} onClick={() => void translateNow()} className="rounded-full px-4 py-2 text-[12px] font-black text-black disabled:opacity-50" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{busy ? "翻译中…" : "现在翻译一批"}</button>
        </div>
        <label className="mt-3 block"><span className="text-[11px] font-bold text-white/55">Anthropic API key（只写：保存后不显示；和 AI 客服共用）</span>
          <span className="mt-1 flex gap-2"><input aria-label="Anthropic API key" type="password" autoComplete="off" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} placeholder="sk-ant-…" className="flex-1 rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[12.5px] text-white" />
            <button type="button" disabled={!keyDraft.trim()} onClick={() => void saveKey()} className="flex-none rounded-full border px-3 py-1.5 text-[11px] font-bold disabled:opacity-50" style={{ borderColor: GOLD, color: GOLD_HI }}>保存密钥</button></span>
        </label>
        {msg ? <p className="mt-2 text-[12px] font-semibold" style={{ color: GOLD_HI }}>{msg}</p> : null}
      </div>
      {q.isPending ? <p className="mt-4 text-[12px] text-white/45">加载中…</p> : null}
      <div className="mt-4 space-y-2">
        {rows.map((r) => (
          <div key={id(r)} className="rounded-[16px] border border-white/10 bg-white/[0.04] p-3">
            <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
              <span className="rounded-full bg-white/10 px-2 py-0.5 font-bold text-white/70">{KIND_LABEL[r.kind] ?? r.kind}</span>
              <span className="font-black text-white/85">{r.label}</span>
              <span className="text-white/50">{FIELD_LABEL[r.field] ?? r.field}</span>
              {r.manual ? <span className="rounded-full bg-[#f08a24]/20 px-2 py-0.5 font-bold text-[#f3b36a]">手改</span> : r.stale ? <span className="text-amber-200">中文改了，等重新翻译</span> : !r.en ? <span className="text-white/40">还没翻译</span> : <span className="text-emerald-200">自动</span>}
            </div>
            <p className="mt-1.5 whitespace-pre-wrap text-[12.5px] text-white/70">{r.zh}</p>
            <textarea aria-label={`${r.label} ${FIELD_LABEL[r.field] ?? r.field} 英文`} value={draft[id(r)] ?? r.en} onChange={(e) => setDraft((d) => ({ ...d, [id(r)]: e.target.value }))} rows={r.field === "name" || r.field === "subtitle" ? 1 : 3} placeholder="English（留空 = 自动翻译）" className="mt-2 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[12.5px] text-white placeholder:text-white/25" />
            {draft[id(r)] !== undefined && draft[id(r)] !== r.en ? <button type="button" onClick={() => void save(r)} className="mt-2 rounded-full px-4 py-1.5 text-[11.5px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存英文</button> : null}
          </div>
        ))}
      </div>
    </div>
  );
}
