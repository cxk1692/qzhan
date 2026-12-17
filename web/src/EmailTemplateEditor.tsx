// 邮件模板编辑（2026-10-21 邮件改版）：版式写在程序里（黑金），这里只改文字的几个格子，
// 右边实时预览，可以给自己发一封测试信。保存版本 +1，可恢复上一版（恢复只换标题和正文）。
import { useEffect, useState } from "react";
import { api } from "./api";
import { siteName } from "./brand";

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";

// *En: the same words in English, sent to customers who ordered in English (中英切换); empty = Chinese goes out
type Tpl = { key: string; name: string; subject: string; body: string; version: number; variables: string[]; preheader: string; chip: string; title: string; buttonLabel: string; notice: string; subjectEn: string; preheaderEn: string; chipEn: string; titleEn: string; bodyEn: string; buttonLabelEn: string; noticeEn: string };
type Inst = { key: string; name: string; mode: string; providerType: string; status: string };
type Form = Omit<Tpl, "version" | "variables">;
type Lang = "zh" | "en";
const field = "mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white";
const toForm = (t: Tpl): Form => ({ key: t.key, name: t.name, subject: t.subject, body: t.body, preheader: t.preheader, chip: t.chip, title: t.title, buttonLabel: t.buttonLabel, notice: t.notice, subjectEn: t.subjectEn ?? "", preheaderEn: t.preheaderEn ?? "", chipEn: t.chipEn ?? "", titleEn: t.titleEn ?? "", bodyEn: t.bodyEn ?? "", buttonLabelEn: t.buttonLabelEn ?? "", noticeEn: t.noticeEn ?? "" });
const draftOf = (f: Form) => ({ subject: f.subject, body: f.body, preheader: f.preheader, chip: f.chip, title: f.title, buttonLabel: f.buttonLabel, notice: f.notice, subjectEn: f.subjectEn, preheaderEn: f.preheaderEn, chipEn: f.chipEn, titleEn: f.titleEn, bodyEn: f.bodyEn, buttonLabelEn: f.buttonLabelEn, noticeEn: f.noticeEn });

type Usage = { monthUsed: number; monthQuota: number; todayUsed: number; recipientDailyMax: number; codeInlineMaxYuan: number; alertFrom: string };
/** The month's email count, and the few email settings (quota, per-address cap, codes-in-email limit, alert sender). */
export function EmailUsageCard({ usage, onMsg, onSaved }: { usage: Usage; onMsg: (m: string) => void; onSaved: () => void }) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const pct = usage.monthQuota > 0 ? Math.round((usage.monthUsed / usage.monthQuota) * 100) : 0;
  const fields: [key: string, label: string, current: string, hint: string][] = [
    ["email_monthly_quota", "每月额度（封）", String(usage.monthQuota), "Resend 套餐每月能发多少封"],
    ["email_recipient_daily_max", "同一邮箱每天最多（封）", String(usage.recipientDailyMax), "交付和退款不算"],
    ["email_code_inline_max_yuan", "卡密写进邮件的金额上限（元）", String(usage.codeInlineMaxYuan), "这个金额及以上只给「查看卡密」按钮"],
    ["alert_from", "告警发件人", usage.alertFrom, `如 ${siteName()} 提醒 <alerts@你的域名>，域名在 Resend 验证后再填`],
  ];
  const save = async (key: string, label: string) => {
    const value = (draft[key] ?? "").trim();
    if (key !== "alert_from" && !(Number(value) >= 0 && value !== "")) { onMsg(`${label}要填数字`); return; }
    if (key === "alert_from" && value && !/^.+<[^@<>\s]+@[^@<>\s]+>$|^[^@<>\s]+@[^@<>\s]+$/.test(value)) { onMsg("告警发件人格式：名称 <邮箱>，或只填邮箱"); return; }
    const r = await api.adminUpdateSetting({ key, value });
    onMsg(r.ok ? `${label}已保存` : r.reason); if (r.ok) { setDraft((d) => ({ ...d, [key]: "" })); onSaved(); }
  };
  return (
    <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
      <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>本月邮件额度</h2>
      <p className="mt-2 text-[13px] text-white/85">本月（北京时间）已发 <b>{usage.monthUsed}</b> / {usage.monthQuota} 封（{pct}%）· 今天 {usage.todayUsed} 封</p>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full" style={{ width: `${Math.min(100, pct)}%`, background: pct >= 90 ? "#e5484d" : GOLD }} /></div>
      <p className="mt-2 text-[11px] leading-relaxed text-white/45">用到 70%、90%、95% 会各提醒你一次；90% 起暂停汇总类邮件，95% 起暂停「办理中」这类进度邮件；交付、退款和安全邮件一直发。</p>
      <div className="mt-3 grid gap-2 md:grid-cols-2">
        {fields.map(([key, label, current, hint]) => (
          <label key={key} className="block"><span className="text-[11px] font-bold text-white/55">{label}</span>
            <span className="mt-1 flex gap-2"><input aria-label={label} value={draft[key] ?? ""} onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))} placeholder={current ? `现在 ${current}` : hint} className="flex-1 rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[12.5px] text-white" />
              <button type="button" onClick={() => void save(key, label)} className="flex-none rounded-full border px-3 py-1.5 text-[11px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>保存</button></span>
            <span className="mt-0.5 block text-[10.5px] text-white/35">{hint}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

export function EmailTemplateEditor({ templates, instances, footerText, onMsg, onSaved }: { templates: Tpl[]; instances: Inst[]; footerText: string; onMsg: (m: string) => void; onSaved: () => void }) {
  const [form, setForm] = useState<Form | null>(null);
  const [preview, setPreview] = useState<{ html: string; text: string; subject: string; preheader: string } | null>(null);
  const [plain, setPlain] = useState(false);
  const [lang, setLang] = useState<Lang>("zh");
  const [testTo, setTestTo] = useState("");
  const current = form ?? (templates.find((t) => t.key === "order_delivered") ? toForm(templates.find((t) => t.key === "order_delivered")!) : templates[0] ? toForm(templates[0]) : null);

  // the preview follows the words being typed (a short pause first)
  useEffect(() => {
    if (!current) return;
    const timer = window.setTimeout(() => {
      void api.adminPreviewEmailTemplate({ key: current.key, draft: draftOf(current), lang })
        .then((r) => { if (r.ok) setPreview({ html: r.html, text: r.text, subject: r.subject, preheader: r.preheader }); })
        .catch(() => { /* the preview is a convenience */ });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [lang, current?.key, current?.subject, current?.body, current?.preheader, current?.chip, current?.title, current?.buttonLabel, current?.notice, current?.subjectEn, current?.bodyEn, current?.preheaderEn, current?.chipEn, current?.titleEn, current?.buttonLabelEn, current?.noticeEn]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!current) return <p className="mt-3 text-[12px] text-white/45">还没有邮件模板。</p>;
  const set = (patch: Partial<Form>) => setForm({ ...current, ...patch });
  const variables = templates.find((t) => t.key === current.key)?.variables ?? [];
  const sender = instances.find((i) => i.status === "enabled" && i.mode !== "mock") ?? instances.find((i) => i.status === "enabled") ?? instances[0];
  // which box edits which field: the Chinese ones, or their English twins
  const en = lang === "en";
  const f = en
    ? { subject: "subjectEn", preheader: "preheaderEn", chip: "chipEn", title: "titleEn", body: "bodyEn", buttonLabel: "buttonLabelEn", notice: "noticeEn" } as const
    : { subject: "subject", preheader: "preheader", chip: "chip", title: "title", body: "body", buttonLabel: "buttonLabel", notice: "notice" } as const;

  const save = async () => {
    const r = await api.adminSaveEmailTemplate({ key: current.key, name: current.name, ...draftOf(current) });
    onMsg(r.ok ? `模板已保存，新版本 v${r.version}` : r.reason); if (r.ok) onSaved();
  };
  const restore = async () => {
    const r = await api.adminRestoreEmailTemplate({ key: current.key });
    onMsg(r.ok ? `已恢复上一版的标题和正文（现 v${r.version}），请重新选一下这个模板` : r.reason); if (r.ok) { setForm(null); onSaved(); }
  };
  const sendTest = async () => {
    const to = testTo.trim();
    if (!to) { onMsg("请先填测试收件邮箱"); return; }
    if (!sender) { onMsg("还没有发信实例（上面「发信实例」）"); return; }
    const r = await api.adminTestEmailInstance({ key: sender.key, to, templateKey: current.key });
    onMsg(r.ok ? `测试信已发出（${sender.name}，日志 #${r.logId}）。没保存的修改不会出现在测试信里，先保存再发。` : r.reason); onSaved();
  };

  return (
    <div>
      <div className="mt-3 flex flex-wrap gap-2">{templates.map((tp) => (
        <button key={tp.key} type="button" onClick={() => setForm(toForm(tp))} className="rounded-full border px-3 py-1.5 text-[11.5px] font-bold" style={current.key === tp.key ? { borderColor: GOLD, color: GOLD_HI } : { borderColor: "rgba(255,255,255,0.18)", color: "rgba(255,255,255,0.65)" }}>{tp.name} v{tp.version}</button>
      ))}</div>
      <p className="mt-2 text-[11px] leading-relaxed text-white/45">版式（黑金、表格、按钮、卡密框）写在程序里，这里只改文字。可用变量：{variables.join("、") || "无"}。页脚自动加在最后：{footerText || "（默认：请勿直接回复，回网站查订单或联系客服）"}。不要写「回复本邮件」之类的话，保存时会被拦截。卡号、有效期、CVV 写了也会变成 ••••。</p>
      <div className="mt-3 flex items-center gap-2" role="radiogroup" aria-label="模板语言">
        {(["zh", "en"] as Lang[]).map((l) => (
          <button key={l} type="button" role="radio" aria-checked={lang === l} onClick={() => setLang(l)} className="rounded-full border px-3 py-1.5 text-[11.5px] font-bold" style={lang === l ? { borderColor: GOLD, color: GOLD_HI } : { borderColor: "rgba(255,255,255,0.18)", color: "rgba(255,255,255,0.65)" }}>{l === "zh" ? "中文" : "English"}</button>
        ))}
        <span className="text-[11px] text-white/45">{en ? "英文下单的顾客收到这一版；留空的格子发中文。" : "中文下单的顾客收到这一版。"}</span>
      </div>
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <div className="grid content-start gap-2">
          <label className="block"><span className="text-[11px] font-bold text-white/55">模板名（后台看的）</span><input aria-label="邮件模板名" value={current.name} onChange={(e) => set({ name: e.target.value })} className={field} /></label>
          <label className="block"><span className="text-[11px] font-bold text-white/55">邮件标题{en ? "（English）" : ""}</span><input aria-label={en ? "邮件主题（英文）" : "邮件主题"} value={current[f.subject]} onChange={(e) => set({ [f.subject]: e.target.value })} className={field} /></label>
          <label className="block"><span className="text-[11px] font-bold text-white/55">预览行（收件箱里标题下面那行灰字）</span><input aria-label={en ? "邮件预览行（英文）" : "邮件预览行"} value={current[f.preheader]} onChange={(e) => set({ [f.preheader]: e.target.value })} className={field} /></label>
          <div className="grid grid-cols-[120px_1fr] gap-2">
            <label className="block"><span className="text-[11px] font-bold text-white/55">小标签</span><input aria-label={en ? "邮件小标签（英文）" : "邮件小标签"} value={current[f.chip]} onChange={(e) => set({ [f.chip]: e.target.value })} className={field} /></label>
            <label className="block"><span className="text-[11px] font-bold text-white/55">大标题</span><input aria-label={en ? "邮件大标题（英文）" : "邮件大标题"} value={current[f.title]} onChange={(e) => set({ [f.title]: e.target.value })} className={field} /></label>
          </div>
          <label className="block"><span className="text-[11px] font-bold text-white/55">正文</span><textarea aria-label={en ? "邮件正文（英文）" : "邮件正文"} value={current[f.body]} onChange={(e) => set({ [f.body]: e.target.value })} rows={4} className={field} /></label>
          <label className="block"><span className="text-[11px] font-bold text-white/55">按钮文字（留空 = 没有按钮）</span><input aria-label={en ? "邮件按钮文字（英文）" : "邮件按钮文字"} value={current[f.buttonLabel]} onChange={(e) => set({ [f.buttonLabel]: e.target.value })} className={field} /></label>
          <label className="block"><span className="text-[11px] font-bold text-white/55">提示框（留空 = 没有）</span><textarea aria-label={en ? "邮件提示框（英文）" : "邮件提示框"} value={current[f.notice]} onChange={(e) => set({ [f.notice]: e.target.value })} rows={2} className={field} /></label>
          <div className="mt-1 flex flex-wrap gap-2">
            <button type="button" onClick={() => void save()} className="rounded-full px-5 py-2.5 text-[12.5px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存模板</button>
            <button type="button" onClick={() => void restore()} className="rounded-full border border-white/20 px-4 py-2.5 text-[12px] font-bold text-white/75">恢复上一版</button>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <label className="flex-1"><span className="sr-only">测试收件邮箱</span><input aria-label="模板测试收件邮箱" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="发一封测试给我：填你的邮箱" className={`${field} mt-0`} /></label>
            <button type="button" onClick={() => void sendTest()} className="rounded-full border px-4 py-2.5 text-[12px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>发测试信</button>
          </div>
        </div>
        <div>
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold text-white/55">预览（示例数据）</p>
            <button type="button" onClick={() => setPlain(!plain)} className="rounded-full border border-white/20 px-3 py-1 text-[11px] font-bold text-white/70">{plain ? "看 HTML 版" : "看纯文字版"}</button>
          </div>
          {preview ? (
            <div className="mt-2 rounded-[14px] border border-white/10 bg-black/30 p-2">
              <p className="px-1 text-[12px] font-bold text-white/85">{preview.subject}</p>
              <p className="px-1 pb-2 text-[11px] text-white/45">{preview.preheader}</p>
              {plain
                ? <pre className="max-h-[640px] overflow-auto whitespace-pre-wrap rounded-[10px] bg-black/40 p-3 text-[12px] leading-relaxed text-white/80">{preview.text}</pre>
                : <iframe title="邮件预览" sandbox="" srcDoc={preview.html} className="h-[640px] w-full rounded-[10px] border-0 bg-black" />}
            </div>
          ) : <p className="mt-2 text-[12px] text-white/45">预览加载中…</p>}
        </div>
      </div>
    </div>
  );
}
