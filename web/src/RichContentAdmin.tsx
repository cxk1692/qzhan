// 商品 › 商品详情 (2026-10-25, phase5-rich-content.md)。
// 每个品牌写一份「商品介绍」和「购买必读」，面额可以各自补充一段（前台接在品牌那段后面）。
// 英文：保存中文后自动翻译；你自己改过的英文不会被覆盖，中文再改时只提示「英文可能过时」。
// 每次保存留一个版本（最近 30 个），可以预览、恢复。公共片段写一次，多个商品引用。
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { GOLD, GOLD_HI, RichEditor, RichPreview, SwitchRow } from "./RichEditor";
import { confirmBox } from "./admin/dialogs"; // 后台自己的确认框（第 7 步收尾）

type Target = { ownerType: "brand" | "spec" | "snippet"; ownerId: number; field: "intro" | "must_read" | "body"; label: string };
const FIELD_LABEL = { intro: "商品介绍", must_read: "购买必读", body: "片段内容" } as const;
const fmt = (ms: number) => (ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false }) : "");
const goldBtn = { background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` };

function DocEditor({ target, snippets, uploadsOn, onSaved }: { target: Target; snippets: { id: number; title: string }[]; uploadsOn: boolean; onSaved: (id: number) => void }) {
  const qc = useQueryClient();
  const key = ["admin-rich-doc", target.ownerType, target.ownerId, target.field];
  const q = useQuery({ queryKey: key, queryFn: () => api.adminGetRichDoc({ ownerType: target.ownerType, ownerId: target.ownerId, field: target.field }), enabled: !(target.ownerType === "snippet" && target.ownerId === 0) });
  const doc = q.data?.ok ? q.data.doc : null;
  const [zh, setZh] = useState("");
  const [en, setEn] = useState("");
  const [title, setTitle] = useState("");
  const [enMode, setEnMode] = useState<"auto" | "manual">("auto");
  const [lang, setLang] = useState<"zh" | "en">("zh");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [showVersions, setShowVersions] = useState(false);
  const [versionPreview, setVersionPreview] = useState<{ id: number; htmlZh: string; htmlEn: string } | null>(null);
  useEffect(() => {
    if (target.ownerType === "snippet" && target.ownerId === 0) { setZh(""); setEn(""); setTitle(""); setEnMode("auto"); return; }
    if (!q.data?.ok) return;
    setZh(doc ? doc.htmlZh : q.data.prefillZh);
    setEn(doc?.htmlEn ?? "");
    setTitle(doc?.title ?? "");
    setEnMode(doc?.enSource === "manual" ? "manual" : "auto");
  }, [q.data, target.ownerType, target.ownerId]);

  const save = async () => {
    setBusy(true);
    try {
      const r = await api.adminSaveRichDoc({ ownerType: target.ownerType, ownerId: target.ownerId, field: target.field, title, htmlZh: zh, htmlEn: enMode === "manual" ? en : "", enMode });
      setMsg(r.ok ? (enMode === "auto" ? "已保存。英文正在自动翻译，稍后刷新就能看到。" : "已保存（英文按你写的，不会被自动覆盖）") : r.reason);
      if (r.ok && r.doc) { onSaved(r.doc.id); setZh(r.doc.htmlZh); }
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ["admin-rich-doc"] });
      void qc.invalidateQueries({ queryKey: ["admin-rich-overview"] });
    }
  };
  const retranslate = async () => {
    if (!doc) return;
    setBusy(true);
    try { const r = await api.adminRetranslateRichDoc({ docId: doc.id }); setMsg(r.ok ? (r.translated ? "已重新翻译" : "已排队，稍后自动翻译") : r.reason); setEnMode("auto"); }
    finally { setBusy(false); void qc.invalidateQueries({ queryKey: key }); }
  };
  const openVersion = async (id: number) => {
    const r = await api.adminGetRichDocVersion({ versionId: id });
    if (r.ok) setVersionPreview({ id, htmlZh: r.htmlZh, htmlEn: r.htmlEn });
  };
  const restore = async (id: number) => {
    if (!await confirmBox("把内容恢复到这个版本吗？现在的内容会留成一个新版本，之后还能再恢复回来。")) return;
    const r = await api.adminRestoreRichDocVersion({ versionId: id });
    setMsg(r.ok ? "已恢复" : r.reason);
    setVersionPreview(null);
    void qc.invalidateQueries({ queryKey: key });
  };

  const isSnippet = target.ownerType === "snippet";
  const previewHtml = lang === "en" ? (enMode === "manual" ? en : doc?.htmlEn || "") || zh : zh;
  return (
    <div className="mt-3 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-[15px] font-black">{target.label}</h2>
        {doc ? <span className="text-[11px] text-white/45">上次保存 {fmt(doc.updatedAt)}</span> : <span className="text-[11px] text-white/45">还没保存过{q.data?.prefillZh ? "（下面先放了原来的纯文字介绍）" : ""}</span>}
        {doc ? <button type="button" onClick={() => setShowVersions((v) => !v)} className="ml-auto rounded-full border border-white/20 px-3 py-1 text-[11.5px] font-bold text-white/75">历史版本（{q.data?.versions.length ?? 0}）</button> : null}
      </div>
      {isSnippet ? (
        <label className="mt-3 block"><span className="text-[11px] font-bold text-white/55">片段名字（只在后台看到）</span>
          <input aria-label="片段名字" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[13px] text-white" /></label>
      ) : null}
      {isSnippet && q.data?.usedBy.length ? <p className="mt-2 text-[11.5px] text-white/55">有 {q.data.usedBy.length} 处在用：{q.data.usedBy.map((u) => `${u.ownerType === "brand" ? "品牌" : "面额"} #${u.ownerId} ${FIELD_LABEL[u.field as "intro"] ?? u.field}`).join("、")}</p> : null}

      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <div className="min-w-0 space-y-3">
          <div>
            <p className="mb-1 text-[11px] font-bold text-white/55">中文</p>
            <RichEditor value={zh} onChange={setZh} ariaLabel={`${target.label} 中文`} snippets={snippets} allowSnippets={!isSnippet} uploadsOn={uploadsOn} />
          </div>
          <div>
            <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px] font-bold text-white/55">
              <span>English</span>
              <label className="flex items-center gap-1"><input type="radio" name={`en-${key.join("-")}`} checked={enMode === "auto"} onChange={() => setEnMode("auto")} /> 自动翻译</label>
              <label className="flex items-center gap-1"><input type="radio" name={`en-${key.join("-")}`} checked={enMode === "manual"} onChange={() => { setEnMode("manual"); if (!en && doc?.htmlEn) setEn(doc.htmlEn); }} /> 我自己写</label>
              {doc ? <button type="button" disabled={busy} onClick={() => void retranslate()} className="ml-auto rounded-full border px-2.5 py-0.5 text-[11px] font-bold disabled:opacity-50" style={{ borderColor: GOLD, color: GOLD_HI }}>重新翻译</button> : null}
            </div>
            {doc?.enStale && doc.enSource === "manual" ? <p className="mb-1 rounded-[10px] bg-amber-500/15 px-2.5 py-1.5 text-[11.5px] font-bold text-amber-200">中文已更新，英文可能过时（点「重新翻译」，或自己改英文）</p> : null}
            {doc?.enStale && doc.enSource !== "manual" ? <p className="mb-1 text-[11.5px] text-white/50">中文改过了，英文在排队重新翻译（每 10 分钟一次，或点「重新翻译」）</p> : null}
            {enMode === "manual"
              ? <RichEditor value={en} onChange={setEn} ariaLabel={`${target.label} 英文`} snippets={snippets} allowSnippets={!isSnippet} uploadsOn={uploadsOn} placeholder="Write the English here…" />
              : <p className="rounded-[12px] border border-white/10 px-3 py-2 text-[11.5px] text-white/50">{doc?.htmlEn ? "已有自动翻译的英文，右边预览切到 EN 能看到。" : "保存后自动翻译成英文；没翻好之前，英文顾客看到中文。"}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy || (isSnippet && !title.trim())} onClick={() => void save()} className="rounded-full px-5 py-2 text-[13px] font-black text-black disabled:opacity-40" style={goldBtn}>{busy ? "保存中…" : "保存"}</button>
            {msg ? <span className="text-[12px] font-semibold" style={{ color: GOLD_HI }}>{msg}</span> : null}
          </div>
        </div>
        <div className="min-w-0">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-bold">
            <span className="text-white/55">预览</span>
            <button type="button" onClick={() => setLang("zh")} className={`rounded-full px-2.5 py-1 ${lang === "zh" ? "bg-white/20 text-white" : "text-white/50"}`}>中</button>
            <button type="button" onClick={() => setLang("en")} className={`rounded-full px-2.5 py-1 ${lang === "en" ? "bg-white/20 text-white" : "text-white/50"}`}>EN</button>
            <span className="text-white/35">（公共片段在前台展开，这里显示占位）</span>
          </div>
          <RichPreview html={previewHtml} />
        </div>
      </div>

      {showVersions && q.data?.ok ? (
        <div className="mt-4 rounded-[16px] border border-white/10 bg-black/30 p-3" role="dialog" aria-label="历史版本">
          <p className="text-[12px] font-black">历史版本（最近 30 个）</p>
          <div className="mt-2 space-y-1.5">
            {q.data.versions.map((v) => (
              <div key={v.id} className="flex flex-wrap items-center gap-2 text-[11.5px]">
                <span className="font-bold text-white/80">#{v.id}</span>
                <span className="text-white/60">{fmt(v.savedAt)}</span>
                <span className="text-white/45">{v.savedBy.startsWith("owner") ? "店主" : v.savedBy}</span>
                {v.note ? <span className="text-white/45">· {v.note}</span> : null}
                <span className="text-white/35">{v.zhChars} 字符</span>
                <button type="button" onClick={() => void openVersion(v.id)} className="ml-auto rounded-full border border-white/20 px-2.5 py-0.5 font-bold text-white/75">预览</button>
                <button type="button" onClick={() => void restore(v.id)} className="rounded-full border px-2.5 py-0.5 font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>恢复</button>
              </div>
            ))}
          </div>
          {versionPreview ? <div className="mt-3"><p className="mb-1 text-[11.5px] text-white/55">版本 #{versionPreview.id} 的中文：</p><RichPreview html={versionPreview.htmlZh} /></div> : null}
        </div>
      ) : null}
    </div>
  );
}

export function RichContentAdmin() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-rich-overview"], queryFn: () => api.adminRichContentOverview({}) });
  const data = q.data?.ok ? q.data : null;
  const [tab, setTab] = useState<"products" | "snippets">("products");
  const [brandId, setBrandId] = useState(0);
  const [specId, setSpecId] = useState(0); // 0 = the brand itself
  const [field, setField] = useState<"intro" | "must_read">("intro");
  const [snippetId, setSnippetId] = useState<number | null>(null);
  const [msg, setMsg] = useState("");
  const brands = data?.brands ?? [];
  const brand = brands.find((b) => b.id === brandId) ?? brands[0];
  const spec = brand?.specs.find((s) => s.id === specId);
  const snippets = (data?.snippets ?? []).map((s) => ({ id: s.id, title: s.title }));
  const hasDoc = (ownerType: string, ownerId: number) => (data?.docs ?? []).filter((d) => d.ownerType === ownerType && d.ownerId === ownerId);
  const uploadsOn = !!data?.switches.uploads;

  const delSnippet = async (id: number) => {
    if (!await confirmBox("删除这个公共片段吗？（还在用的删不掉）")) return;
    const r = await api.adminDeleteSnippet({ id });
    setMsg(r.ok ? "已删除" : r.reason);
    if (r.ok && snippetId === id) setSnippetId(null);
    void qc.invalidateQueries({ queryKey: ["admin-rich-overview"] });
  };

  return (
    <div>
      <h1 className="font-display text-[26px] font-black">商品详情</h1>
      <p className="mt-1 text-[12.5px] text-white/50">图文版的商品介绍和购买必读。每个品牌写一份，面额可以补充一段，前台接在品牌那段后面。合作伙伴站用同一份内容，合作伙伴不能改。</p>
      <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] px-4 py-2">
        <SwitchRow settingKey="rich_content_enabled" label="前台显示图文详情" desc="关着时前台照旧显示原来的纯文字" on={!!data?.switches.richContent} />
        {!uploadsOn ? <p className="pb-1 text-[11.5px] text-white/45">插图片要先打开「图片上传」（店铺设置 › 横幅和公告）。</p> : null}
      </div>
      <div className="mt-4 flex gap-2">
        <button type="button" onClick={() => setTab("products")} className={`rounded-full px-4 py-1.5 text-[12.5px] font-black ${tab === "products" ? "bg-white text-black" : "border border-white/20 text-white/70"}`}>商品</button>
        <button type="button" onClick={() => setTab("snippets")} className={`rounded-full px-4 py-1.5 text-[12.5px] font-black ${tab === "snippets" ? "bg-white text-black" : "border border-white/20 text-white/70"}`}>公共片段（{snippets.length}）</button>
      </div>
      {q.isPending ? <p className="mt-4 text-[12px] text-white/45">加载中…</p> : null}
      {!q.isPending && q.data && !q.data.ok ? <p className="mt-4 text-[12px] text-red-300">{q.data.reason}</p> : null}
      {msg ? <p className="mt-2 text-[12px] font-semibold" style={{ color: GOLD_HI }}>{msg}</p> : null}

      {tab === "products" && brand ? (
        <div className="mt-3">
          <div className="flex flex-wrap gap-2">
            <label className="text-[11px] font-bold text-white/55">品牌
              <select aria-label="选择品牌" value={brand.id} onChange={(e) => { setBrandId(Number(e.target.value)); setSpecId(0); }} className="ml-2 rounded-[10px] border border-white/15 bg-black/60 px-2 py-1.5 text-[12.5px] text-white">
                {brands.map((b) => <option key={b.id} value={b.id}>{b.name}{hasDoc("brand", b.id).length ? " ✓" : ""}</option>)}
              </select>
            </label>
            <label className="text-[11px] font-bold text-white/55">写给
              <select aria-label="写给品牌还是某个面额" value={specId} onChange={(e) => setSpecId(Number(e.target.value))} className="ml-2 rounded-[10px] border border-white/15 bg-black/60 px-2 py-1.5 text-[12.5px] text-white">
                <option value={0}>整个品牌</option>
                {brand.specs.map((s) => <option key={s.id} value={s.id}>面额：{s.name}{hasDoc("spec", s.id).length ? " ✓" : ""}</option>)}
              </select>
            </label>
            <div className="flex gap-1">
              {(["intro", "must_read"] as const).map((f) => (
                <button key={f} type="button" onClick={() => setField(f)} className={`rounded-full px-3 py-1 text-[12px] font-bold ${field === f ? "bg-white/20 text-white" : "text-white/55"}`}>{spec ? `补充${FIELD_LABEL[f]}` : FIELD_LABEL[f]}</button>
              ))}
            </div>
          </div>
          <DocEditor
            key={`${spec ? "spec" : "brand"}-${spec?.id ?? brand.id}-${field}`}
            target={{ ownerType: spec ? "spec" : "brand", ownerId: spec?.id ?? brand.id, field, label: spec ? `${brand.name} · ${spec.name} · 补充${FIELD_LABEL[field]}` : `${brand.name} · ${FIELD_LABEL[field]}` }}
            snippets={snippets} uploadsOn={uploadsOn} onSaved={() => undefined}
          />
          <p className="mt-2 text-[11.5px] text-white/40">「购买必读」下单前的勾选（必须同意）还在「商品和面额」里设置，这里不改。</p>
        </div>
      ) : null}

      {tab === "snippets" ? (
        <div className="mt-3">
          <p className="text-[12px] text-white/50">写一次、多处用：比如「发货说明」「售后规则」。在商品详情的工具栏「插入公共片段」引用；改片段，所有引用的地方一起变。</p>
          <div className="mt-2 space-y-1.5">
            {(data?.snippets ?? []).map((s) => (
              <div key={s.id} className="flex flex-wrap items-center gap-2 rounded-[14px] border border-white/10 bg-white/[0.04] px-3 py-2 text-[12.5px]">
                <span className="font-black">{s.title}</span>
                <span className="text-[11px] text-white/45">#{s.id} · {s.usedBy} 处在用 · {fmt(s.updatedAt)}</span>
                <button type="button" onClick={() => setSnippetId(s.id)} className="ml-auto rounded-full border border-white/20 px-3 py-0.5 text-[11.5px] font-bold text-white/75">编辑</button>
                <button type="button" onClick={() => void delSnippet(s.id)} className="rounded-full border border-red-400/40 px-3 py-0.5 text-[11.5px] font-bold text-red-300">删除</button>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => setSnippetId(0)} className="mt-3 rounded-full px-4 py-1.5 text-[12.5px] font-black text-black" style={goldBtn}>新建片段</button>
          {snippetId !== null ? (
            <DocEditor key={`snippet-${snippetId}`} target={{ ownerType: "snippet", ownerId: snippetId, field: "body", label: snippetId ? "编辑公共片段" : "新建公共片段" }} snippets={[]} uploadsOn={uploadsOn} onSaved={(id) => setSnippetId(id)} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
