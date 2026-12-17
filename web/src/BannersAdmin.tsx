// 店铺设置 › 横幅和公告 (2026-10-25, phase5-rich-content.md)。
// 首页轮播（最多显示 5 张）、首页公告条、分类页顶部图、商品页顶部图。每条可以选在哪些站显示
// （主站 / 所有合作伙伴站 / 某几个合作伙伴），开始和结束时间，过期的自动灰掉。合作伙伴不能自己建横幅。
import { useState, type DragEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { isHostedShop, siteWord } from "./brand";
import { GOLD, GOLD_HI, SwitchRow, uploadContentImage } from "./RichEditor";
import { Button, ConfirmDialog, Panel, PanelHead, Skeleton } from "./admin/ui";

const SLOTS = [
  { key: "home_carousel", label: "首页轮播", tip: "搜索框下面，最多显示 5 张，5 秒换一张。没有图片时显示成一张文字卡片。建议电脑图 1600×500、手机图 800×400。" },
  { key: "home_notice", label: "首页公告条", tip: "首页最上面一行字，只显示排在最前面的一条。" },
  { key: "category_top", label: "分类页顶部图", tip: "顾客点开某个分类时显示在分类按钮下面。可以只给某个分类。" },
  { key: "product_top", label: "商品页顶部图", tip: "商品页标题上面。可以只给某个商品。" },
] as const;
type SlotKey = (typeof SLOTS)[number]["key"];
const LINKS = [
  { key: "none", label: "不跳转" }, { key: "spec", label: "某个规格" }, { key: "brand", label: "某个商品" }, { key: "category", label: "某个分类" },
  { key: "search", label: "搜索一个词" }, { key: "page", label: "站内页面" }, { key: "external", label: "外部网址（https）" },
] as const;
type LinkKey = (typeof LINKS)[number]["key"];

type Form = {
  id?: number; slot: SlotKey; slotRef: number;
  imageDesktop: string; imageMobile: string; imageEnDesktop: string; imageEnMobile: string;
  textZh: string; textEn: string; subtextZh: string; subtextEn: string; enMode: "auto" | "manual";
  linkType: LinkKey; linkValue: string; startsAt: string; endsAt: string; sites: string[]; isActive: number; sortOrder: number;
};
const BLANK: Form = { slot: "home_carousel", slotRef: 0, imageDesktop: "", imageMobile: "", imageEnDesktop: "", imageEnMobile: "", textZh: "", textEn: "", subtextZh: "", subtextEn: "", enMode: "auto", linkType: "none", linkValue: "", startsAt: "", endsAt: "", sites: ["main"], isActive: 1, sortOrder: 0 };
const toLocal = (ms: number | null) => { if (!ms) return ""; const d = new Date(ms); const p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const fromLocal = (s: string) => (s ? new Date(s).getTime() : null);
const fmt = (ms: number | null) => (ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const goldBtn = { background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` };
const input = "mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[13px] text-white";

function ImagePick({ label, value, onChange, uploadsOn }: { label: string; value: string; onChange: (v: string) => void; uploadsOn: boolean }) {
  const [msg, setMsg] = useState("");
  return (
    <div className="rounded-[12px] border border-white/10 p-2">
      <p className="text-[11px] font-bold text-white/55">{label}</p>
      {value ? <img src={value} alt="" className="mt-1 max-h-24 rounded-[8px]" /> : <p className="mt-1 text-[11px] text-white/35">没有图片</p>}
      <div className="mt-1 flex gap-2">
        <label className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${uploadsOn ? "" : "pointer-events-none opacity-40"}`} style={{ borderColor: GOLD, color: GOLD_HI }}>
          上传
          <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" disabled={!uploadsOn} onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; setMsg("上传中…"); const r = await uploadContentImage(f); setMsg(r.ok ? "" : r.reason); if (r.ok) onChange(r.path); }} />
        </label>
        {value ? <button type="button" onClick={() => onChange("")} className="rounded-full border border-white/20 px-2.5 py-0.5 text-[11px] font-bold text-white/70">去掉</button> : null}
      </div>
      {msg ? <p className="mt-1 text-[11px] text-amber-200">{msg}</p> : null}
    </div>
  );
}

export function BannersAdmin() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-banners"], queryFn: () => api.adminListBanners({}) });
  const data = q.data?.ok ? q.data : null;
  const [form, setForm] = useState<Form | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const uploadsOn = !!q.data?.switches.uploads;
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["admin-banners"] }); void qc.invalidateQueries({ queryKey: ["store-banners"], refetchType: "all" }); };
  const agents = data?.agents ?? [];
  const siteText = (sites: string[]) => sites.map((s) => s === "main" ? siteWord() : s === "all_agents" ? "所有合作伙伴站" : (() => { const a = agents.find((x) => `agent:${x.id}` === s); return a ? `合作伙伴 ${a.name}` : s; })()).join("、");

  const edit = (b: NonNullable<typeof data>["banners"][number]) => setForm({
    id: b.id, slot: b.slot as SlotKey, slotRef: b.slotRef, imageDesktop: b.imageDesktop, imageMobile: b.imageMobile, imageEnDesktop: b.imageEnDesktop, imageEnMobile: b.imageEnMobile,
    textZh: b.textZh, textEn: b.textEn, subtextZh: b.subtextZh, subtextEn: b.subtextEn, enMode: b.enSource === "manual" ? "manual" : "auto",
    linkType: b.linkType as LinkKey, linkValue: b.linkValue, startsAt: toLocal(b.startsAt), endsAt: toLocal(b.endsAt), sites: b.sites, isActive: b.isActive, sortOrder: b.sortOrder,
  });
  const save = async () => {
    if (!form) return;
    setBusy(true);
    try {
      const r = await api.adminSaveBanner({ banner: { ...form, startsAt: fromLocal(form.startsAt), endsAt: fromLocal(form.endsAt) } });
      setMsg(r.ok ? `已保存${r.warning ? `。注意：${r.warning}` : ""}` : r.reason);
      if (r.ok) { setForm(null); refresh(); }
    } finally { setBusy(false); }
  };
  // 后台重整第 7 步收尾：删除前用后台自己的确认框（不再是浏览器弹窗）
  const [deleting, setDeleting] = useState<number | null>(null);
  const del = async (id: number) => {
    const r = await api.adminDeleteBanner({ id });
    setMsg(r.ok ? "已删除" : r.reason);
    refresh();
  };
  const toggle = async (b: NonNullable<typeof data>["banners"][number]) => {
    const r = await api.adminSaveBanner({ banner: { id: b.id, slot: b.slot as SlotKey, slotRef: b.slotRef, imageDesktop: b.imageDesktop, imageMobile: b.imageMobile, imageEnDesktop: b.imageEnDesktop, imageEnMobile: b.imageEnMobile, textZh: b.textZh, textEn: b.textEn, subtextZh: b.subtextZh, subtextEn: b.subtextEn, enMode: b.enSource === "manual" ? "manual" : "auto", linkType: b.linkType as LinkKey, linkValue: b.linkValue, startsAt: b.startsAt, endsAt: b.endsAt, sites: b.sites, isActive: b.isActive ? 0 : 1, sortOrder: b.sortOrder } });
    setMsg(r.ok ? (b.isActive ? "已下架" : "已上架") : r.reason);
    refresh();
  };
  const reorder = async (slot: string, ids: number[]) => {
    const r = await api.adminReorderBanners({ ids });
    setMsg(r.ok ? `「${SLOTS.find((s) => s.key === slot)?.label}」的顺序已保存` : r.reason);
    refresh();
  };

  return (
    <div className="adm-orders">
      <div className="adm-prod-head"><h1>横幅和公告</h1><Button kind="primary" onClick={() => setForm({ ...BLANK })}>新建横幅 / 公告</Button></div>
      <p className="adm-orders-hint">首页轮播、公告条、分类页和商品页顶部的图。每条可以选在哪些站显示、什么时候开始和结束。图片只能用本站上传的。</p>

      <Panel aria-label="开关">
        <PanelHead title="开关" aside="默认都关着" />
        <SwitchRow settingKey="banners_enabled" label="前台显示横幅和公告" desc={isHostedShop() ? "关着时店铺首页不显示横幅和公告" : "关着时首页照旧显示原来的 GPT 代充卡片"} on={!!q.data?.switches.banners} />
        <SwitchRow settingKey="uploads_enabled" label="图片上传" desc="横幅和商品详情插图都要先打开它；图片存在本站，每周跟着上传文件一起备份" on={uploadsOn} />
        <SwitchRow settingKey="rich_content_enabled" label="前台显示图文商品详情" desc="在「商品 › 商品详情」里写" on={!!q.data?.switches.richContent} />
      </Panel>
      {msg ? <p role="status" className="adm-prod-msg" data-ok={/^已|顺序已保存/.test(msg) || msg.includes("已保存") ? "true" : "false"}>{msg}</p> : null}
      {q.isPending ? <Skeleton lines={3} /> : null}
      {q.data && !q.data.ok ? <p role="alert" className="adm-prod-msg">{q.data.reason}</p> : null}

      {form ? (
        <div className="mt-4 rounded-[20px] border border-white/15 bg-white/[0.05] p-4" role="dialog" aria-label={form.id ? "编辑横幅" : "新建横幅"}>
          <h2 className="font-display text-[15px] font-black">{form.id ? "编辑" : "新建"}</h2>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <label className="block"><span className="text-[11px] font-bold text-white/55">位置</span>
              <select aria-label="位置" value={form.slot} onChange={(e) => setForm({ ...form, slot: e.target.value as SlotKey, slotRef: 0 })} className={input}>{SLOTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>
              <span className="mt-1 block text-[11px] text-white/45">{SLOTS.find((s) => s.key === form.slot)?.tip}</span>
            </label>
            {form.slot === "category_top" || form.slot === "product_top" ? (
              <label className="block"><span className="text-[11px] font-bold text-white/55">{form.slot === "category_top" ? "只给哪个分类" : "只给哪个商品"}</span>
                <select aria-label="只给哪个" value={form.slotRef} onChange={(e) => setForm({ ...form, slotRef: Number(e.target.value) })} className={input}>
                  <option value={0}>全部</option>
                  {(form.slot === "category_top" ? data?.categories ?? [] : data?.brands ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </label>
            ) : null}
            <label className="block"><span className="text-[11px] font-bold text-white/55">{form.slot === "home_notice" ? "公告内容（中文）" : "标题（中文，也是图片的说明文字）"}</span>
              <input aria-label="中文标题" value={form.textZh} maxLength={200} onChange={(e) => setForm({ ...form, textZh: e.target.value })} className={input} /></label>
            {form.slot === "home_carousel" ? (
              <label className="block"><span className="text-[11px] font-bold text-white/55">第二行（没有图片时显示，可不填）</span>
                <input aria-label="中文第二行" value={form.subtextZh} maxLength={300} onChange={(e) => setForm({ ...form, subtextZh: e.target.value })} className={input} /></label>
            ) : null}
            <div className="md:col-span-2">
              <div className="flex flex-wrap items-center gap-3 text-[11px] font-bold text-white/55">
                <span>English</span>
                <label className="flex items-center gap-1"><input type="radio" checked={form.enMode === "auto"} onChange={() => setForm({ ...form, enMode: "auto" })} /> 自动翻译</label>
                <label className="flex items-center gap-1"><input type="radio" checked={form.enMode === "manual"} onChange={() => setForm({ ...form, enMode: "manual" })} /> 我自己写</label>
              </div>
              {form.enMode === "manual" ? (
                <div className="grid gap-2 md:grid-cols-2">
                  <input aria-label="英文标题" value={form.textEn} maxLength={200} onChange={(e) => setForm({ ...form, textEn: e.target.value })} placeholder="English title" className={input} />
                  {form.slot === "home_carousel" ? <input aria-label="英文第二行" value={form.subtextEn} maxLength={300} onChange={(e) => setForm({ ...form, subtextEn: e.target.value })} placeholder="Second line" className={input} /> : null}
                </div>
              ) : <p className="mt-1 text-[11px] text-white/40">保存后自动翻译（定时任务每 10 分钟一次）；没翻好之前英文顾客看到中文。</p>}
            </div>
            {form.slot !== "home_notice" ? (
              <div className="grid gap-2 md:col-span-2 md:grid-cols-4">
                <ImagePick label="电脑版图片" value={form.imageDesktop} onChange={(v) => setForm({ ...form, imageDesktop: v })} uploadsOn={uploadsOn} />
                <ImagePick label="手机版图片（可不填）" value={form.imageMobile} onChange={(v) => setForm({ ...form, imageMobile: v })} uploadsOn={uploadsOn} />
                <ImagePick label="英文电脑版（可不填）" value={form.imageEnDesktop} onChange={(v) => setForm({ ...form, imageEnDesktop: v })} uploadsOn={uploadsOn} />
                <ImagePick label="英文手机版（可不填）" value={form.imageEnMobile} onChange={(v) => setForm({ ...form, imageEnMobile: v })} uploadsOn={uploadsOn} />
              </div>
            ) : null}
            <label className="block"><span className="text-[11px] font-bold text-white/55">点了去哪里</span>
              <select aria-label="跳转" value={form.linkType} onChange={(e) => setForm({ ...form, linkType: e.target.value as LinkKey, linkValue: "" })} className={input}>{LINKS.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}</select></label>
            {form.linkType === "spec" || form.linkType === "brand" || form.linkType === "category" ? (
              <label className="block"><span className="text-[11px] font-bold text-white/55">选一个</span>
                <select aria-label="跳转到" value={form.linkValue} onChange={(e) => setForm({ ...form, linkValue: e.target.value })} className={input}>
                  <option value="">请选择</option>
                  {form.linkType === "spec" ? (data?.specs ?? []).map((s) => <option key={s.id} value={s.id}>{(data?.brands ?? []).find((b) => b.id === s.brandId)?.name ?? ""} · {s.name}</option>)
                    : (form.linkType === "brand" ? data?.brands ?? [] : data?.categories ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </label>
            ) : form.linkType !== "none" ? (
              <label className="block"><span className="text-[11px] font-bold text-white/55">{form.linkType === "search" ? "搜索词" : form.linkType === "page" ? "站内地址（/ 或 #/ 开头，如 #/legal/refund）" : "网址（https:// 开头）"}</span>
                <input aria-label="跳转地址" value={form.linkValue} maxLength={500} onChange={(e) => setForm({ ...form, linkValue: e.target.value })} className={input} /></label>
            ) : <span />}
            <label className="block"><span className="text-[11px] font-bold text-white/55">开始时间（空 = 马上）</span><input aria-label="开始时间" type="datetime-local" value={form.startsAt} onChange={(e) => setForm({ ...form, startsAt: e.target.value })} className={input} /></label>
            <label className="block"><span className="text-[11px] font-bold text-white/55">结束时间（空 = 一直）</span><input aria-label="结束时间" type="datetime-local" value={form.endsAt} onChange={(e) => setForm({ ...form, endsAt: e.target.value })} className={input} /></label>
            <div className="md:col-span-2">
              <p className="text-[11px] font-bold text-white/55">在哪些站显示</p>
              <div className="mt-1 flex flex-wrap gap-3 text-[12.5px]">
                {[["main", siteWord()], ["all_agents", "所有合作伙伴站"]].map(([k, l]) => (
                  <label key={k} className="flex items-center gap-1.5"><input type="checkbox" checked={form.sites.includes(k!)} onChange={(e) => setForm({ ...form, sites: e.target.checked ? [...form.sites, k!] : form.sites.filter((x) => x !== k) })} /> {l}</label>
                ))}
              </div>
              {!form.sites.includes("all_agents") && agents.length ? (
                <div className="mt-2 flex max-h-32 flex-wrap gap-2 overflow-auto text-[12px]">
                  {agents.filter((a) => a.approved).map((a) => (
                    <label key={a.id} className="flex items-center gap-1 rounded-full border border-white/10 px-2 py-0.5"><input type="checkbox" checked={form.sites.includes(`agent:${a.id}`)} onChange={(e) => setForm({ ...form, sites: e.target.checked ? [...form.sites, `agent:${a.id}`] : form.sites.filter((x) => x !== `agent:${a.id}`) })} /> {a.name}（{a.refCode}）</label>
                  ))}
                </div>
              ) : null}
              <p className="mt-1 text-[11px] text-amber-200/80">提到支付宝的横幅请选只在主站显示（合作伙伴站不能用支付宝）。</p>
            </div>
            <label className="flex items-center gap-2 text-[12.5px] font-bold"><input type="checkbox" checked={form.isActive === 1} onChange={(e) => setForm({ ...form, isActive: e.target.checked ? 1 : 0 })} /> 上架</label>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void save()} className="rounded-full px-5 py-2 text-[13px] font-black text-black disabled:opacity-40" style={goldBtn}>{busy ? "保存中…" : "保存"}</button>
            <button type="button" onClick={() => setForm(null)} className="rounded-full border border-white/25 px-5 py-2 text-[13px] font-bold text-white/70">取消</button>
          </div>
        </div>
      ) : null}

      {SLOTS.map((slot) => {
        const rows = (data?.banners ?? []).filter((b) => b.slot === slot.key).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
        const move = (from: number, to: number) => { if (to < 0 || to >= rows.length || from === to) return; const ids = rows.map((r) => r.id); const [x] = ids.splice(from, 1); ids.splice(to, 0, x!); void reorder(slot.key, ids); };
        const onDrop = (e: DragEvent, to: number) => { e.preventDefault(); const from = rows.findIndex((r) => r.id === drag); setDrag(null); if (from >= 0) move(from, to); };
        return (
          <section key={slot.key} className="mt-5">
            <h2 className="font-display text-[16px] font-black">{slot.label} <span className="text-[11.5px] font-normal text-white/45">（{rows.length}）拖动或用箭头排序</span></h2>
            {rows.length === 0 ? <p className="mt-1 text-[12px] text-white/40">还没有</p> : null}
            <div className="mt-2 space-y-2">
              {rows.map((b, idx) => (
                <div key={b.id} draggable onDragStart={() => setDrag(b.id)} onDragOver={(e) => e.preventDefault()} onDrop={(e) => onDrop(e, idx)}
                  className={`flex flex-wrap items-center gap-3 rounded-[16px] border border-white/10 bg-white/[0.04] p-3 ${b.live ? "" : "opacity-50"}`}>
                  <span className="cursor-grab text-white/40" aria-hidden>⋮⋮</span>
                  {b.imageDesktop || b.imageMobile ? <img src={b.imageDesktop || b.imageMobile} alt="" className="h-12 w-24 rounded-[8px] object-cover" /> : null}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-black">{b.textZh || "（没有文字）"}</p>
                    <p className="text-[11px] text-white/50">
                      {siteText(b.sites)} · {b.startsAt || b.endsAt ? `${fmt(b.startsAt) || "现在"} → ${fmt(b.endsAt) || "一直"}` : "一直显示"}
                      {b.expired ? " · 已过期" : !b.isActive ? " · 已下架" : !b.live ? " · 还没开始" : ""}
                      {" · "}展示 {b.impressions} · 点击 {b.clicks}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11.5px] font-bold">
                    <button type="button" aria-label="上移" onClick={() => move(idx, idx - 1)} className="rounded-full border border-white/20 px-2 py-0.5 text-white/70">↑</button>
                    <button type="button" aria-label="下移" onClick={() => move(idx, idx + 1)} className="rounded-full border border-white/20 px-2 py-0.5 text-white/70">↓</button>
                    <button type="button" onClick={() => edit(b)} className="rounded-full border border-white/20 px-2.5 py-0.5 text-white/75">编辑</button>
                    <button type="button" onClick={() => void toggle(b)} className="rounded-full border px-2.5 py-0.5" style={{ borderColor: GOLD, color: GOLD_HI }}>{b.isActive ? "下架" : "上架"}</button>
                    <button type="button" onClick={() => setDeleting(b.id)} className="rounded-full border border-red-400/40 px-2.5 py-0.5 text-red-300">删除</button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        );
      })}
      <ConfirmDialog open={deleting !== null} title="删除这条横幅" consequence={"删了就没了，展示和点击数也一起删。\n只想暂时不显示的话，用「下架」。"} reversible={false} confirmLabel="删除" danger onCancel={() => setDeleting(null)} onConfirm={() => { const id = deleting; setDeleting(null); if (id !== null) void del(id); }} />
    </div>
  );
}
