// 后台「客服 › AI 客服」（2026-10-22，L5）：总开关和用哪家 AI、用量、密钥（只写）、知识来源、
// 限速、试一试、问答库（增改删、排序、开关）、答不上的问题（一键补成问答）。后台只用中文。
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { siteWord } from "./brand";
import { confirmBox } from "./admin/dialogs"; // 后台自己的确认框（第 7 步收尾）

const card = "rounded-xl border border-white/10 bg-white/[0.03] p-4";
const input = "w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-sm text-white placeholder:text-white/30";
const btn = "rounded-lg border border-white/15 px-3 py-1.5 text-sm text-white/85 hover:bg-white/10 disabled:opacity-50";
const goldBtn = "rounded-lg bg-[#c9a227] px-3 py-1.5 text-sm font-medium text-black disabled:opacity-50";

const KIND_LABEL: Record<string, string> = { answer: "AI 回答", faq: "问答库直答", filtered: "出口拦截（改成人工）", blocked: "顾客发了敏感内容", refused: "套话被拒", fallback: "AI 不可用 / 到上限", handoff: "留言找人工" };
const LIMITS: { key: string; label: string; hint: string }[] = [
  { key: "ai_support_daily_max", label: "全站每天最多几条", hint: "到了就自动收起 AI，只显示人工联系方式（默认 200）" },
  { key: "ai_support_ip_per_10min", label: "同一 IP 10 分钟最多", hint: "默认 20 条" },
  { key: "ai_support_ip_per_day", label: "同一 IP 每天最多", hint: "默认 100 条" },
  { key: "ai_support_max_chars", label: "每条最多几个字", hint: "默认 500" },
  { key: "ai_support_max_turns", label: "一次对话最多几轮", hint: "默认 20" },
];

function fmt(ts: number): string { return new Date(ts).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }); }

function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} className={`relative h-6 w-11 flex-none rounded-full transition-colors ${on ? "bg-[#c9a227]" : "bg-white/20"}`}>
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${on ? "left-[22px]" : "left-0.5"}`} />
    </button>
  );
}

type FaqDraft = { id?: number; question: string; answer: string; questionEn: string; answerEn: string; enabled: number };
const emptyDraft: FaqDraft = { question: "", answer: "", questionEn: "", answerEn: "", enabled: 1 };

export function AiSupportAdmin() {
  const qc = useQueryClient();
  const [msg, setMsg] = useState("");
  const [secrets, setSecrets] = useState({ cfApiToken: "", cfAccountId: "", anthropicApiKey: "" });
  const [limitDraft, setLimitDraft] = useState<Record<string, string>>({});
  const [tryQ, setTryQ] = useState("");
  const [draft, setDraft] = useState<FaqDraft | null>(null);

  const st = useQuery({ queryKey: ["adminAiSupportSettings"], queryFn: () => api.adminAiSupportSettings({}), refetchInterval: 30_000 });
  const faq = useQuery({ queryKey: ["adminAiFaqList"], queryFn: () => api.adminAiFaqList({}) });
  const un = useQuery({ queryKey: ["adminAiSupportUnanswered"], queryFn: () => api.adminAiSupportUnanswered({ limit: 50 }) });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["adminAiSupportSettings"] }); void qc.invalidateQueries({ queryKey: ["adminAiFaqList"] }); void qc.invalidateQueries({ queryKey: ["adminAiSupportUnanswered"] }); };
  const report = (r: { ok: boolean; reason: string }, okText: string) => { setMsg(r.ok ? okText : `没有成功：${r.reason}`); refresh(); };

  const setSetting = useMutation({ mutationFn: (v: { key: string; value: string }) => api.adminUpdateSetting(v), onSuccess: (r) => report(r, "已保存") });
  const saveSecrets = useMutation({
    mutationFn: () => api.adminAiSupportSettings({ secrets }),
    onSuccess: (r) => { report(r, "密钥已加密保存（之后不会再显示）"); if (r.ok) setSecrets({ cfApiToken: "", cfAccountId: "", anthropicApiKey: "" }); },
  });
  const tryIt = useMutation({ mutationFn: () => api.adminAiSupportTry({ message: tryQ }) });
  const saveFaq = useMutation({
    mutationFn: (d: FaqDraft) => api.adminAiFaqSave({ id: d.id, question: d.question, answer: d.answer, questionEn: d.questionEn, answerEn: d.answerEn, enabled: d.enabled }),
    onSuccess: (r) => { report(r, "问答已保存"); if (r.ok) setDraft(null); },
  });
  const delFaq = useMutation({ mutationFn: (id: number) => api.adminAiFaqDelete({ id }), onSuccess: (r) => report(r, "已删除") });
  const reorder = useMutation({ mutationFn: (ids: number[]) => api.adminAiFaqReorder({ ids }), onSuccess: (r) => report(r, "顺序已更新") });

  const d = st.data;
  if (st.isLoading) return <div className="p-6 text-white/60">加载中…</div>;
  if (!d?.ok) return <div className="p-6 text-red-300">读取失败：{d?.reason ?? String(st.error ?? "")}</div>;
  const s = d.settings;
  const on = s.ai_support_enabled === "1";
  const provider = s.ai_support_provider === "anthropic" ? "anthropic" : "cf";
  const items = faq.data?.items ?? [];
  const move = (i: number, delta: number) => {
    const ids = items.map((x) => x.id);
    const j = i + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    reorder.mutate(ids);
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white">AI 客服</h2>
        <p className="mt-1 text-sm text-white/60">顾客在网站右下角（电脑）或「我的 → 联系我们」、商品页「购买必读」下面（手机）打开。AI 只看问答库、帮助教程和商品介绍，不查订单、不报价、不承诺退款。</p>
      </div>
      {msg && <div className="rounded-lg border border-white/10 bg-white/5 px-4 py-2 text-sm text-white/80">{msg}</div>}

      {/* 开关、服务商、用量 */}
      <div className={`${card} space-y-4`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-medium text-white">总开关</p>
            <p className="text-xs text-white/50">关掉后网站上所有 AI 入口都不显示。出问题时先关这里。</p>
          </div>
          <Switch on={on} label="AI 客服总开关" disabled={setSetting.isPending} onChange={async (v) => await confirmBox(v ? "打开 AI 客服？顾客马上就能看到。" : "关闭 AI 客服？网站上的入口会消失。") && setSetting.mutate({ key: "ai_support_enabled", value: v ? "1" : "0" })} />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-white/80">用哪家 AI：</span>
          {(["cf", "anthropic"] as const).map((p) => (
            <label key={p} className="flex items-center gap-1.5 text-sm text-white/85">
              <input type="radio" name="ai-provider" checked={provider === p} onChange={() => setSetting.mutate({ key: "ai_support_provider", value: p })} />
              {p === "cf" ? "Cloudflare Workers AI（免费档，起步用）" : "Anthropic（备用）"}
            </label>
          ))}
        </div>
        {d.platform ? <p className="mb-2 rounded-xl border border-sky-400/30 bg-sky-400/10 px-3 py-2 text-sm text-sky-200">AI 客服由 Q站 平台提供（Claude），不用自己办账号、填钥匙，费用已含在加购里；每天最多回答 200 条。想用自己的 AI 账号，在下面选好并填上钥匙，就会改用你自己的。</p> : null}
        <p className={`text-sm ${d.providerReady ? "text-emerald-300" : "text-amber-300"}`}>{d.providerReady ? "当前这家 AI 已经配好，可以用。" : `当前这家 AI 还不能用：${d.providerProblem.replace(/^[a-z_]+: /, "")}。没配好时顾客会看到人工联系方式。`}</p>
        <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
          {[["今天提问", `${d.usage.today} / ${d.usage.dailyMax}`], ["本月提问", String(d.usage.month)], ["今天对话", String(d.usage.conversationsToday)], ["今天找人工", String(d.usage.handoffsToday)], ["今天拦截/套话", String(d.usage.flaggedToday)]].map(([k, v]) => (
            <div key={k} className="rounded-lg bg-white/5 px-3 py-2"><div className="text-xs text-white/50">{k}</div><div className="text-lg font-semibold text-white">{v}</div></div>
          ))}
        </div>
      </div>

      {/* 密钥 */}
      <div className={`${card} space-y-3`}>
        <p className="font-medium text-white">密钥（只能填，不能看）</p>
        <p className="text-xs text-white/50">填了点保存就加密存在服务器上，以后只显示「已设置」。要换就再填一次。不要把密钥发在聊天里。</p>
        {([
          ["cfApiToken", "Cloudflare API token（只给 Workers AI 权限）", d.secretsSet.cfApiToken],
          ["cfAccountId", "Cloudflare 账户 ID", d.secretsSet.cfAccountId],
          ["anthropicApiKey", "Anthropic API key", d.secretsSet.anthropicApiKey],
        ] as const).map(([k, label, set]) => (
          <label key={k} className="block text-sm text-white/80">
            {label} <span className={set ? "text-emerald-300" : "text-white/40"}>{set ? "（已设置）" : "（未设置）"}</span>
            <input type="password" autoComplete="off" value={secrets[k]} onChange={(e) => setSecrets({ ...secrets, [k]: e.target.value })} placeholder={set ? "留空 = 不改" : "粘贴到这里"} className={`${input} mt-1`} />
          </label>
        ))}
        <button type="button" className={goldBtn} disabled={saveSecrets.isPending || !Object.values(secrets).some((v) => v.trim())} onClick={() => saveSecrets.mutate()}>保存密钥</button>
      </div>

      {/* 知识来源 + 限速 */}
      <div className={`${card} space-y-4`}>
        <p className="font-medium text-white">知识来源</p>
        {([["ai_support_use_articles", "帮助教程（后台「内容」里已发布的帮助文章）"], ["ai_support_use_products", "商品介绍和购买必读（不含价格）"]] as const).map(([k, label]) => (
          <div key={k} className="flex items-center justify-between gap-3 text-sm text-white/85">
            <span>{label}</span>
            <Switch on={s[k] === "1"} label={label} disabled={setSetting.isPending} onChange={(v) => setSetting.mutate({ key: k, value: v ? "1" : "0" })} />
          </div>
        ))}
        <p className="text-xs text-white/50">问答库永远会用。</p>
        <p className="pt-2 font-medium text-white">防刷限制</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {LIMITS.map((l) => (
            <label key={l.key} className="block text-sm text-white/80">
              {l.label}
              <div className="mt-1 flex gap-2">
                <input inputMode="numeric" value={limitDraft[l.key] ?? s[l.key] ?? ""} onChange={(e) => setLimitDraft({ ...limitDraft, [l.key]: e.target.value })} className={input} />
                <button type="button" className={btn} disabled={setSetting.isPending || (limitDraft[l.key] ?? s[l.key]) === s[l.key]} onClick={() => setSetting.mutate({ key: l.key, value: (limitDraft[l.key] ?? "").trim() })}>保存</button>
              </div>
              <span className="text-xs text-white/40">{l.hint}</span>
            </label>
          ))}
        </div>
      </div>

      {/* 试一试 */}
      <div className={`${card} space-y-3`}>
        <p className="font-medium text-white">试一试</p>
        <p className="text-xs text-white/50">像顾客一样问一句，看 AI 怎么答。不占顾客的用量，也不保存；用平台提供的 AI 时每天最多试 20 次。</p>
        <div className="flex gap-2">
          <input value={tryQ} onChange={(e) => setTryQ(e.target.value)} placeholder="例如：付了钱还是待支付怎么办" className={input} onKeyDown={(e) => { if (e.key === "Enter" && tryQ.trim()) tryIt.mutate(); }} />
          <button type="button" className={goldBtn} disabled={tryIt.isPending || !tryQ.trim()} onClick={() => tryIt.mutate()}>{tryIt.isPending ? "问中…" : "问一下"}</button>
        </div>
        {tryIt.data ? (
          <div className="rounded-lg bg-white/5 p-3 text-sm">
            <div className="text-xs text-white/50">{KIND_LABEL[tryIt.data.kind] ?? tryIt.data.kind}{tryIt.data.provider ? ` · ${tryIt.data.provider}` : ""} · {tryIt.data.ms} 毫秒{tryIt.data.error ? ` · 原因：${tryIt.data.error}` : ""}</div>
            <div className="mt-1 whitespace-pre-wrap text-white/90">{tryIt.data.ok ? tryIt.data.reply : tryIt.data.reason}</div>
          </div>
        ) : null}
      </div>

      {/* 问答库 */}
      <div className={`${card} space-y-3`}>
        <div className="flex items-center justify-between">
          <p className="font-medium text-white">问答库（{items.length} 条）</p>
          <button type="button" className={btn} onClick={() => setDraft({ ...emptyDraft })}>新增一条</button>
        </div>
        <p className="text-xs text-white/50">顾客问的和「客户会问」一字不差时直接用这里的回答；其它问题 AI 参考这里回答。前 4 条显示成聊天窗里的快捷按钮。回答里不能有邮箱、长数字。</p>
        {draft ? (
          <div id="ai-faq-draft" className="space-y-2 rounded-lg border border-[#c9a227]/40 p-3">
            <input value={draft.question} onChange={(e) => setDraft({ ...draft, question: e.target.value })} placeholder="客户会问（中文）" className={input} />
            <textarea value={draft.answer} onChange={(e) => setDraft({ ...draft, answer: e.target.value })} placeholder="AI 的回答（中文）" rows={3} className={input} />
            <input value={draft.questionEn} onChange={(e) => setDraft({ ...draft, questionEn: e.target.value })} placeholder="英文问题（可不填）" className={input} />
            <textarea value={draft.answerEn} onChange={(e) => setDraft({ ...draft, answerEn: e.target.value })} placeholder="英文回答（可不填，不填英文顾客也能看到 AI 翻译的回答）" rows={2} className={input} />
            <div className="flex gap-2">
              <button type="button" className={goldBtn} disabled={saveFaq.isPending || !draft.question.trim() || !draft.answer.trim()} onClick={() => saveFaq.mutate(draft)}>保存</button>
              <button type="button" className={btn} onClick={() => setDraft(null)}>取消</button>
            </div>
          </div>
        ) : null}
        <div className="divide-y divide-white/5">
          {items.map((f, i) => (
            <div key={f.id} className={`flex items-start gap-3 py-2.5 text-sm ${f.enabled ? "" : "opacity-50"}`}>
              <span className="w-6 shrink-0 pt-0.5 text-white/40">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <div className="text-white">{f.question}</div>
                <div className="mt-0.5 whitespace-pre-wrap text-white/60">{f.answer}</div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button type="button" className={btn} aria-label="上移" disabled={i === 0 || reorder.isPending} onClick={() => move(i, -1)}>↑</button>
                <button type="button" className={btn} aria-label="下移" disabled={i === items.length - 1 || reorder.isPending} onClick={() => move(i, 1)}>↓</button>
                <Switch on={f.enabled === 1} label={`启用：${f.question}`} onChange={(v) => saveFaq.mutate({ id: f.id, question: f.question, answer: f.answer, questionEn: f.questionEn, answerEn: f.answerEn, enabled: v ? 1 : 0 })} />
                <button type="button" className={btn} onClick={() => setDraft({ id: f.id, question: f.question, answer: f.answer, questionEn: f.questionEn, answerEn: f.answerEn, enabled: f.enabled })}>改</button>
                <button type="button" className={btn} onClick={async () => await confirmBox(`删除「${f.question}」？`) && delFaq.mutate(f.id)}>删</button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 答不上的问题 */}
      <div className={`${card} space-y-3`}>
        <p className="font-medium text-white">答不上的问题</p>
        <p className="text-xs text-white/50">顾客找人工、AI 回答被拦下、AI 不可用、套话被拒的记录（邮箱和长数字已打码，30 天后自动删除）。点「补成问答」把它加进问答库。</p>
        <div className="divide-y divide-white/5">
          {(un.data?.items ?? []).length === 0 ? <div className="py-3 text-sm text-white/50">暂无记录</div> : null}
          {(un.data?.items ?? []).map((r) => (
            <div key={r.id} className="flex flex-wrap items-start gap-3 py-2.5 text-sm">
              <span className="w-24 shrink-0 text-white/50">{fmt(r.createdAt)}</span>
              <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-xs text-white/70">{KIND_LABEL[r.kind] ?? r.kind}</span>
              <div className="min-w-0 flex-1">
                <div className="text-white">{r.question || "（没有问题内容）"}</div>
                {r.kind === "handoff" ? <div className="text-xs text-white/50">留言邮箱 {r.email || "—"} · {r.site === "main" ? siteWord() : `分站 ${r.site}`}</div> : <div className="text-xs text-white/50">{r.reply}</div>}
              </div>
              {r.question ? <button type="button" className={btn} onClick={() => { setDraft({ ...emptyDraft, question: r.question.slice(0, 200) }); window.setTimeout(() => document.getElementById("ai-faq-draft")?.scrollIntoView({ behavior: "smooth", block: "center" }), 50); }}>补成问答</button> : null}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
