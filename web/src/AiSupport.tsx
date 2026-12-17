// AI 客服聊天窗（2026-10-22，L5；方案 docs/plans/AI客服方案-要点.md）。
// 电脑 ≥1024：右下角「问问 AI」按钮 + 毛玻璃小窗；手机：没有浮动按钮，由「我的 → 联系我们」
// 和商品页「购买必读」下面的一行文字打开，整屏从底部滑上来。
// 玻璃最多 3 层（遮罩、面板、输入条）；金色只用在主按钮。语言跟随 lang；页脚常驻「AI 回答仅供参考」。
// 功能没开 / 当天额度用完 / AI 挂了：只显示人工联系方式和留言表单。
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { tf, tz, type Lang } from "./i18n";
import { safeHref } from "./rich";

export interface AiContact { name: string; content: string; link: string }
interface ChatLine { id: number; role: "user" | "assistant"; text: string; kind: string }

const GLASS: React.CSSProperties = { background: "var(--xp-glass-bg)", backdropFilter: "blur(24px) saturate(1.8)", WebkitBackdropFilter: "blur(24px) saturate(1.8)", border: "1px solid var(--xp-glass-border)", boxShadow: "0 18px 50px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.09)" };

/** Desktop only: the small glass button bottom-right (88 px above the bottom so the sticky order box stays clear). */
export function AiSupportButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={tz("问问 AI 客服")}
      className="jelly-press fixed bottom-6 right-6 z-40 flex items-center gap-2 rounded-full px-4 py-2.5 text-[13px] font-black"
      style={{ ...GLASS, color: "var(--xp-text)" }}>
      <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full" style={{ background: "var(--xp-gold)" }} />
      {tz("问问 AI")}
    </button>
  );
}

export function AiSupportChat({ open, onClose, lang, agentRef, desktop, getTurnstileToken, seedQuestion, fallbackContacts }: {
  open: boolean; onClose: () => void; lang: Lang; agentRef: string; desktop: boolean;
  /** "" when Turnstile is not configured on this site */
  getTurnstileToken: () => Promise<string>;
  /** a question to send as soon as the panel opens (from a "请联系客服" notice), or "" */
  seedQuestion: string;
  /** the contact methods the page already shows (used until the status call answers) */
  fallbackContacts: AiContact[];
}) {
  const [conversationId, setConversationId] = useState("");
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [input, setInput] = useState("");
  const [humanOnly, setHumanOnly] = useState(false);
  const [contacts, setContacts] = useState<AiContact[] | null>(null);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [hoEmail, setHoEmail] = useState("");
  const [hoNote, setHoNote] = useState("");
  const [hoMsg, setHoMsg] = useState("");
  const [error, setError] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const seeded = useRef("");

  const status = useQuery({
    queryKey: ["ai-support-status", lang, agentRef],
    queryFn: () => api.aiSupportStatus({ lang, agentRef: agentRef || undefined }),
    enabled: open,
    staleTime: 60_000,
  });
  useEffect(() => {
    if (!status.data) return;
    setHumanOnly(status.data.humanOnly);
    setContacts(status.data.contacts);
  }, [status.data]);

  const push = (role: ChatLine["role"], text: string, kind = "") => setLines((cur) => [...cur, { id: ++seq.current, role, text, kind }]);

  const ask = useMutation({
    mutationFn: async (message: string) => {
      const turnstileToken = conversationId ? undefined : (await getTurnstileToken()) || undefined;
      return api.aiSupportAsk({ conversationId: conversationId || undefined, message, turnstileToken, lang, agentRef: agentRef || undefined });
    },
    onSuccess: (r) => {
      if (r.contacts?.length) setContacts(r.contacts);
      if (r.ok) {
        setConversationId(r.conversationId);
        push("assistant", r.reply, r.kind);
        if (r.kind === "filtered" || r.kind === "fallback") setHandoffOpen(true);
        return;
      }
      if (r.humanOnly) { setHumanOnly(true); if (r.reply) push("assistant", r.reply, "fallback"); return; }
      if (r.reply) push("assistant", r.reply, "fallback");
      setError(reasonText(r.reason));
    },
    onError: () => { setError(tz("网络不太顺，请再试一次或联系人工客服。")); },
  });

  const send = (text: string) => {
    const msg = text.trim();
    if (!msg || ask.isPending || humanOnly) return;
    setError("");
    push("user", msg);
    setInput("");
    ask.mutate(msg);
  };

  const handoff = useMutation({
    mutationFn: async () => {
      // a note without a conversation passes Turnstile first (2026-11-02)
      const turnstileToken = conversationId ? undefined : (await getTurnstileToken()) || undefined;
      return api.aiSupportHandoff({ conversationId: conversationId || undefined, email: hoEmail.trim(), note: hoNote.trim(), lang, agentRef: agentRef || undefined, turnstileToken });
    },
    onSuccess: (r) => {
      if (r.ok) { setConversationId(r.conversationId); setHoMsg(tz("已收到，人工客服会尽快回复到你的邮箱。")); setHoNote(""); }
      else setHoMsg(reasonText(r.reason));
    },
    onError: () => setHoMsg(tz("提交失败，请直接用下面的联系方式。")),
  });

  // a seeded question is sent once per opening
  useEffect(() => {
    if (!open) { seeded.current = ""; return; }
    if (seedQuestion && seeded.current !== seedQuestion && status.data && !status.data.humanOnly) { seeded.current = seedQuestion; send(seedQuestion); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, seedQuestion, status.data]);
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" }); }, [lines, handoffOpen, humanOnly]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  const shownContacts = contacts ?? fallbackContacts;
  const quick = status.data?.quickQuestions ?? [];
  const maxChars = status.data?.maxChars ?? 500;
  const title = status.data?.storeName ? tf("{0} · AI 客服", status.data.storeName) : tz("AI 客服");

  const contactBlock = (
    <div className="rounded-[16px] p-3" style={{ background: "rgba(255,255,255,0.05)", border: "1px solid var(--xp-border)" }}>
      <p className="text-[12.5px] font-black" style={{ color: "var(--xp-text)" }}>{tz("人工客服联系方式")}</p>
      <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--xp-dim)" }}>{tz("工作时间：北京时间 14:00–02:00")}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {shownContacts.map((c, i) => {
          const cls = "rounded-full px-3 py-1.5 text-[12px] font-bold";
          const style: React.CSSProperties = { border: "1px solid var(--xp-border-strong)", color: "var(--xp-text)", background: "rgba(255,255,255,0.06)" };
          const label = `${c.name} ${c.content}`;
          return c.link ? <a key={`${c.name}-${i}`} href={safeHref(c.link)} target={c.link.startsWith("mailto:") ? undefined : "_blank"} rel="noreferrer" className={`jelly-press ${cls}`} style={style}>{label}</a> : <span key={`${c.name}-${i}`} className={cls} style={style}>{label}</span>;
        })}
        {shownContacts.length === 0 ? <span className="text-[12px]" style={{ color: "var(--xp-dim)" }}>{tz("暂未设置联系方式")}</span> : null}
      </div>
    </div>
  );
  const handoffForm = (
    <form className="rounded-[16px] p-3" style={{ background: "rgba(255,255,255,0.05)", border: "1px solid var(--xp-border)" }} onSubmit={(e) => { e.preventDefault(); if (!handoff.isPending) handoff.mutate(); }}>
      <p className="text-[12.5px] font-black" style={{ color: "var(--xp-text)" }}>{tz("留言给人工客服")}</p>
      <input aria-label={tz("你的邮箱")} type="email" required value={hoEmail} onChange={(e) => setHoEmail(e.target.value)} placeholder={tz("你的邮箱（用来回复你）")} className="mt-2 w-full rounded-[12px] px-3 py-2 text-[13px]" style={{ background: "var(--xp-inset)", border: "1px solid var(--xp-border)", color: "var(--xp-text)" }} />
      <input aria-label={tz("一句话说明")} value={hoNote} maxLength={300} onChange={(e) => setHoNote(e.target.value)} placeholder={tz("一句话说明问题（不要放 session 或卡密）")} className="mt-2 w-full rounded-[12px] px-3 py-2 text-[13px]" style={{ background: "var(--xp-inset)", border: "1px solid var(--xp-border)", color: "var(--xp-text)" }} />
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-[11.5px]" style={{ color: hoMsg.includes("已收到") || hoMsg.includes("received") ? "var(--xp-success-text)" : "var(--xp-danger-text)" }}>{hoMsg}</span>
        <button type="submit" disabled={handoff.isPending || !hoEmail.trim()} className="jelly-press rounded-full px-4 py-1.5 text-[12.5px] font-black disabled:opacity-50" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)" }}>{handoff.isPending ? tz("提交中…") : tz("提交留言")}</button>
      </div>
    </form>
  );

  const panel = (
    <div role="dialog" aria-modal={!desktop} aria-label={title}
      className={desktop ? "xp-ai-panel fixed bottom-[88px] right-6 z-50 flex w-[380px] max-w-[calc(100vw-48px)] flex-col overflow-hidden rounded-[26px]" : "xp-ai-panel fixed inset-x-0 bottom-0 z-50 flex max-h-[92vh] flex-col overflow-hidden rounded-t-[26px]"}
      style={{ ...GLASS, height: desktop ? "min(560px, calc(100vh - 120px))" : undefined, color: "var(--xp-text)" }}>
      <div className="flex items-center justify-between px-4 py-3" style={{ borderBottom: "1px solid var(--xp-border)" }}>
        <div>
          <p className="font-display text-[15px] font-black">{title}</p>
          <p className="text-[11px]" style={{ color: "var(--xp-dim)" }}>{humanOnly ? tz("AI 暂时休息，人工客服在") : tz("24 小时在线 · 回答只供参考")}</p>
        </div>
        <button type="button" onClick={onClose} aria-label={tz("关闭")} className="jelly-press h-9 w-9 rounded-full text-[18px] font-black" style={{ background: "rgba(255,255,255,0.08)" }}>×</button>
      </div>

      <div ref={listRef} className="flex-1 space-y-2.5 overflow-y-auto px-4 py-3" style={{ minHeight: desktop ? 0 : "45vh" }}>
        {humanOnly ? (
          <>
            <p className="text-[13px] leading-relaxed" style={{ color: "var(--xp-body-text)" }}>{status.data?.enabled ? tz("今天的 AI 客服额度已用完，请直接联系人工客服。") : tz("AI 客服暂时没有开放，请直接联系人工客服。")}</p>
            {contactBlock}
            {handoffForm}
          </>
        ) : (
          <>
            {lines.length === 0 ? (
              <div>
                <p className="text-[13px] leading-relaxed" style={{ color: "var(--xp-body-text)" }}>{tz("你好，我是 AI 客服。关于购买、付款、发货、查订单的问题可以直接问我；订单本身请到「查订单」页查看。")}</p>
                {quick.length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {quick.map((q) => <button key={q} type="button" onClick={() => send(q)} className="jelly-press rounded-full px-3 py-1.5 text-[12px] font-bold" style={{ border: "1px solid var(--xp-border-strong)", background: "rgba(255,255,255,0.06)", color: "var(--xp-text)" }}>{q}</button>)}
                  </div>
                ) : null}
              </div>
            ) : null}
            {lines.map((l) => (
              <div key={l.id} className={`flex ${l.role === "user" ? "justify-end" : "justify-start"}`}>
                <div className="max-w-[85%] whitespace-pre-wrap rounded-[16px] px-3.5 py-2.5 text-[13px] leading-relaxed"
                  style={l.role === "user" ? { background: "rgba(255,255,255,0.12)", color: "var(--xp-text)" } : { background: "rgba(255,255,255,0.05)", border: "1px solid var(--xp-border)", color: "var(--xp-body-text)" }}>
                  {l.text}
                </div>
              </div>
            ))}
            {ask.isPending ? <p className="text-[12px]" style={{ color: "var(--xp-dim)" }}>{tz("正在想…")}</p> : null}
            {error ? <p role="alert" className="text-[12px] font-semibold" style={{ color: "var(--xp-danger-text)" }}>{error}</p> : null}
            {handoffOpen ? <>{contactBlock}{handoffForm}</> : null}
          </>
        )}
      </div>

      {!humanOnly ? (
        <form className="px-3 pb-2 pt-2" style={{ borderTop: "1px solid var(--xp-border)" }} onSubmit={(e) => { e.preventDefault(); send(input); }}>
          <div className="flex items-center gap-2">
            <input aria-label={tz("输入问题")} value={input} maxLength={maxChars} onChange={(e) => setInput(e.target.value)} placeholder={tz("输入问题…")} disabled={ask.isPending}
              className="min-w-0 flex-1 rounded-full px-4 py-2.5 text-[13px]" style={{ background: "var(--xp-inset)", border: "1px solid var(--xp-border)", color: "var(--xp-text)" }} />
            <button type="submit" disabled={ask.isPending || !input.trim()} className="jelly-press flex-none rounded-full px-4 py-2.5 text-[13px] font-black disabled:opacity-50" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)" }}>{tz("发送")}</button>
          </div>
          <div className="mt-1.5 flex items-center justify-between px-1">
            <button type="button" onClick={() => setHandoffOpen((v) => !v)} className="text-[12px] font-bold underline" style={{ color: "var(--xp-dim)" }}>{handoffOpen ? tz("收起人工联系方式") : tz("找人工")}</button>
            <span className="text-[11px]" style={{ color: "var(--xp-faint)" }}>{input.length}/{maxChars}</span>
          </div>
        </form>
      ) : null}
      <p className="px-4 pb-3 text-center text-[10.5px]" style={{ color: "var(--xp-faint)" }}>{tz("AI 回答仅供参考，以页面和人工客服为准")}</p>
    </div>
  );

  if (desktop) return panel;
  return (
    <div className="fixed inset-0 z-50" style={{ background: "rgba(0,0,0,0.55)", backdropFilter: "blur(6px)", WebkitBackdropFilter: "blur(6px)" }} onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}>{panel}</div>
    </div>
  );
}

/** The explanation after "code: " in a refusal, in the customer's language. */
function reasonText(reason: string): string {
  const i = reason.indexOf(": ");
  const text = i >= 0 ? reason.slice(i + 2) : reason;
  return tz(text);
}
