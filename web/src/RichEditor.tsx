// 商品富文本编辑器 + 后台共用小零件 (2026-10-25, phase5-rich-content.md)。
// 不加新依赖：用浏览器自带的可编辑区域。工具栏只开清单第 14 条那几样（小标题、加粗、列表、链接、
// 图片、金/红提示框、折叠段落、分隔线、公共片段），没有字号和任意颜色。
// 粘贴一律当纯文字（别处复制来的样式和脚本进不来）；服务器保存时还会再按白名单清洗一遍。
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { ProductRichContent } from "./rich";
import { confirmBox } from "./admin/dialogs"; // 后台自己的确认框（第 7 步收尾）

export const GOLD = "#c9a227";
export const GOLD_HI = "#e3c766";

/** 读文件 → base64 → 上传到本站（只收 PNG / JPG / WebP，5MB 以内；服务器再查一遍）。 */
export async function uploadContentImage(file: File): Promise<{ ok: boolean; path: string; reason: string }> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) return { ok: false, path: "", reason: "只能上传 PNG / JPG / WebP 图片" };
  if (file.size > 5 * 1024 * 1024) return { ok: false, path: "", reason: "图片不能超过 5MB" };
  const dataUrl = await new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result ?? "")); r.onerror = () => reject(r.error); r.readAsDataURL(file); });
  const dataBase64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const res = await api.adminUploadContentImage({ name: file.name.slice(0, 120), mime: file.type, dataBase64 });
  return { ok: res.ok, path: res.path, reason: res.ok ? "" : res.reason };
}

/** 三个开关的一行：开 / 关 都要再点一次确认。 */
export function SwitchRow({ settingKey, label, desc, on }: { settingKey: "rich_content_enabled" | "banners_enabled" | "uploads_enabled"; label: string; desc: string; on: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const flip = async () => {
    if (!await confirmBox(on ? `确定关掉「${label}」吗？` : `确定打开「${label}」吗？打开后顾客马上能看到。`)) return;
    setBusy(true);
    try {
      const r = await api.adminUpdateSetting({ key: settingKey, value: on ? "0" : "1" });
      setMsg(r.ok ? "" : r.reason);
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ["admin-rich-overview"] });
      void qc.invalidateQueries({ queryKey: ["admin-banners"] });
      void qc.invalidateQueries({ queryKey: ["storefront"], refetchType: "all" });
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3 py-1.5">
      <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-black ${on ? "bg-emerald-500/20 text-emerald-200" : "bg-white/10 text-white/60"}`}>{on ? "已打开" : "关着"}</span>
      <span className="text-[13px] font-bold">{label}</span>
      <span className="text-[11.5px] text-white/50">{desc}</span>
      <button type="button" disabled={busy} onClick={() => void flip()} className="ml-auto rounded-full border px-3 py-1 text-[11.5px] font-bold disabled:opacity-50" style={{ borderColor: GOLD, color: GOLD_HI }}>{busy ? "…" : on ? "关掉" : "打开"}</button>
      {msg ? <span className="w-full text-[11.5px] text-red-300">{msg}</span> : null}
    </div>
  );
}

/** 预览：用前台同一个渲染，配上默认黑金主题的颜色；可切手机 / 电脑宽度。 */
const PREVIEW_VARS = {
  "--xp-text": "#f5f5f4", "--xp-body-text": "#d7dce4", "--xp-dim": "#a7adb8", "--xp-border": "rgba(255,255,255,0.09)", "--xp-border-strong": "rgba(255,255,255,0.18)",
  "--xp-tint-gold-bg": "rgba(227,199,102,0.09)", "--xp-tint-gold-text": "#f3d98a", "--xp-tint-red-bg": "rgba(220,38,38,0.13)", "--xp-danger-text": "#fca5a5",
  "--xp-blue-text": "#7cc0ff", "--xp-surface": "#101013", background: "#050506",
} as CSSProperties;
export function RichPreview({ html, empty = "（还没有内容）" }: { html: string; empty?: string }) {
  const [phone, setPhone] = useState(true);
  return (
    <div>
      <div className="mb-2 flex gap-1.5 text-[11px] font-bold">
        <button type="button" onClick={() => setPhone(true)} className={`rounded-full px-2.5 py-1 ${phone ? "bg-white/20 text-white" : "text-white/50"}`}>手机</button>
        <button type="button" onClick={() => setPhone(false)} className={`rounded-full px-2.5 py-1 ${!phone ? "bg-white/20 text-white" : "text-white/50"}`}>电脑</button>
      </div>
      <div className="mx-auto overflow-auto rounded-[16px] border border-white/10 p-4" style={{ ...PREVIEW_VARS, maxWidth: phone ? 390 : "100%", maxHeight: 520 }}>
        {html ? <ProductRichContent html={html} /> : <p className="text-[12px] text-white/40">{empty}</p>}
      </div>
    </div>
  );
}

const EDITOR_CSS = `
.rich-ed { min-height: 180px; outline: none; font-size: 14px; line-height: 1.8; color: #f5f5f7; }
.rich-ed h2 { font-size: 18px; font-weight: 900; margin: 10px 0 4px; }
.rich-ed h3 { font-size: 15.5px; font-weight: 900; margin: 8px 0 4px; }
.rich-ed p { margin: 4px 0; }
.rich-ed ul { list-style: disc; padding-left: 20px; } .rich-ed ol { list-style: decimal; padding-left: 20px; }
.rich-ed a { color: #7cc0ff; text-decoration: underline; }
.rich-ed img { max-width: 100%; border-radius: 12px; margin: 6px 0; }
.rich-ed hr { border: 0; border-top: 1px solid rgba(255,255,255,.2); margin: 10px 0; }
.rich-ed blockquote { border-left: 3px solid rgba(255,255,255,.3); padding-left: 10px; color: #aeaeb2; }
.rich-ed details { border: 1px solid rgba(255,255,255,.15); border-radius: 10px; padding: 4px 10px; margin: 6px 0; }
.rich-ed summary { font-weight: 900; }
.rich-ed div[data-callout="gold"] { background: rgba(227,199,102,.12); border: 1px solid rgba(227,199,102,.4); border-radius: 10px; padding: 6px 10px; margin: 6px 0; color: #f3d98a; }
.rich-ed div[data-callout="red"] { background: rgba(220,38,38,.15); border: 1px solid rgba(248,113,113,.4); border-radius: 10px; padding: 6px 10px; margin: 6px 0; color: #fca5a5; }
.rich-ed div[data-snippet] { border: 1px dashed rgba(255,255,255,.35); border-radius: 10px; padding: 6px 10px; margin: 6px 0; color: #aeaeb2; user-select: none; }
.rich-ed div[data-snippet]::before { content: "【公共片段 #" attr(data-snippet) "】前台会在这里显示这个片段"; font-size: 12px; }
.rich-ed:empty::before { content: attr(data-placeholder); color: rgba(255,255,255,.3); }
`;

/** Before HTML goes into the editable area: parsed inertly, no scripts / frames / handlers / styles. */
function inertClean(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style, iframe, object, embed, form, link, meta, svg, math, template, base").forEach((el) => el.remove());
  doc.body.querySelectorAll("*").forEach((el) => {
    for (const a of Array.from(el.attributes)) {
      const n = a.name.toLowerCase();
      if (n.startsWith("on") || n === "style" || n === "srcset" || ((n === "href" || n === "src") && !/^(https?:\/\/|\/(?!\/))/i.test(a.value.trim()))) el.removeAttribute(a.name);
    }
  });
  return doc.body.innerHTML;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * 可编辑区域。value 来自服务器（已清洗）；onChange 交回编辑后的 HTML（保存时服务器再清洗）。
 */
export function RichEditor({ value, onChange, ariaLabel, snippets = [], allowSnippets = true, uploadsOn, placeholder = "在这里写…" }: {
  value: string; onChange: (html: string) => void; ariaLabel: string;
  snippets?: { id: number; title: string }[]; allowSnippets?: boolean; uploadsOn: boolean; placeholder?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const last = useRef<string>("");
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [source, setSource] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    const el = ref.current;
    if (!el || source) return;
    if (value !== last.current) {
      el.innerHTML = inertClean(value);
      last.current = value;
      el.querySelectorAll("div[data-snippet]").forEach((d) => d.setAttribute("contenteditable", "false"));
    }
  }, [value, source]);
  const emit = () => { const el = ref.current; if (!el) return; last.current = el.innerHTML; onChange(el.innerHTML); };
  const focus = () => ref.current?.focus();
  const cmd = (name: string, arg?: string) => { focus(); document.execCommand(name, false, arg); emit(); };
  const insert = (html: string) => { focus(); document.execCommand("insertHTML", false, html); emit(); };
  const link = () => {
    // the browser's own box on purpose: ours would take the focus and the text you selected would be lost
    const url = window.prompt("链接地址（https:// 开头，或本站的 /开头路径）", "https://");
    if (!url) return;
    const u = url.trim();
    if (!(/^https?:\/\/[^/\\]/i.test(u) || (u.startsWith("/") && !u.startsWith("//")))) { setMsg("链接只能是 http(s):// 开头，或本站 / 开头的路径"); return; }
    cmd("createLink", u);
  };
  const addImage = async (file: File) => {
    if (!uploadsOn) { setMsg("图片上传还没打开（店铺设置 › 横幅和公告 › 开关）"); return; }
    setMsg("上传中…");
    const r = await uploadContentImage(file);
    if (!r.ok) { setMsg(r.reason); return; }
    setMsg("");
    const alt = window.prompt("给图片写一句说明（看不到图的人和搜索会读到）", "") ?? ""; // (the caret must stay in the editor)
    insert(`<img src="${escapeHtml(r.path)}" alt="${escapeHtml(alt.slice(0, 200))}">`);
  };
  const btn = "rounded-[10px] border border-white/15 px-2 py-1 text-[11.5px] font-bold text-white/80 hover:bg-white/10";
  return (
    <div className="rounded-[14px] border border-white/15 bg-black/30">
      <style>{EDITOR_CSS}</style>
      <div className="flex flex-wrap gap-1 border-b border-white/10 p-2" role="toolbar" aria-label={`${ariaLabel} 工具栏`}>
        <button type="button" className={btn} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("formatBlock", "<h2>")}>大标题</button>
        <button type="button" className={btn} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("formatBlock", "<h3>")}>小标题</button>
        <button type="button" className={btn} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("formatBlock", "<p>")}>正文</button>
        <button type="button" className={btn} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("bold")}><b>加粗</b></button>
        <button type="button" className={btn} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("insertUnorderedList")}>• 列表</button>
        <button type="button" className={btn} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("insertOrderedList")}>1. 编号</button>
        <button type="button" className={btn} onMouseDown={(e) => e.preventDefault()} onClick={link}>链接</button>
        <button type="button" className={btn} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("unlink")}>去掉链接</button>
        <button type="button" className={btn} onMouseDown={(e) => e.preventDefault()} onClick={() => fileRef.current?.click()} disabled={!uploadsOn} title={uploadsOn ? "" : "图片上传还没打开"}>图片</button>
        <button type="button" className={btn} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(`<div data-callout="gold"><p>金色提示：写在这里</p></div><p><br></p>`)}>金色提示框</button>
        <button type="button" className={btn} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(`<div data-callout="red"><p>红色提醒：写在这里</p></div><p><br></p>`)}>红色提醒框</button>
        <button type="button" className={btn} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(`<details><summary>点开看详情</summary><p>折叠的内容写在这里</p></details><p><br></p>`)}>折叠段落</button>
        <button type="button" className={btn} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("insertHorizontalRule")}>分隔线</button>
        {allowSnippets && snippets.length > 0 ? (
          <select aria-label="插入公共片段" value="" onChange={(e) => { const id = Number(e.target.value); if (id) insert(`<div data-snippet="${id}" contenteditable="false"></div><p><br></p>`); }} className="rounded-[10px] border border-white/15 bg-black/60 px-2 py-1 text-[11.5px] font-bold text-white/80">
            <option value="">插入公共片段…</option>
            {snippets.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
        ) : null}
        <button type="button" className={`${btn} ml-auto`} onClick={() => { last.current = ""; setSource((v) => !v); }}>{source ? "回到编辑" : "看 HTML"}</button>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void addImage(f); }} />
      </div>
      {source ? (
        <textarea aria-label={`${ariaLabel} HTML`} value={value} onChange={(e) => { last.current = ""; onChange(e.target.value); }} rows={10} className="w-full bg-transparent p-3 font-mono text-[12px] text-white/80 outline-none" />
      ) : (
        <div
          ref={ref}
          role="textbox"
          aria-multiline="true"
          aria-label={ariaLabel}
          data-placeholder={placeholder}
          contentEditable
          suppressContentEditableWarning
          className="rich-ed p-3"
          onInput={emit}
          onBlur={emit}
          onPaste={(e) => { e.preventDefault(); const t = e.clipboardData.getData("text/plain"); document.execCommand("insertText", false, t); emit(); }}
          onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f && f.type.startsWith("image/")) void addImage(f); }}
          onDragOver={(e) => e.preventDefault()}
        />
      )}
      {msg ? <p className="px-3 pb-2 text-[11.5px] font-semibold text-amber-200">{msg}</p> : null}
    </div>
  );
}
