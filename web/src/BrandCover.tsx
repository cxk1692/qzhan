// 商品主图 (B 端, 2026-10-31): one large picture or GIF per product (every plan), shown at the top of the product
// in the single-page shop. PNG / JPG / WebP / GIF up to 3MB; the server checks the real type and removes metadata.
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

const MAX = 3 * 1024 * 1024;
const TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

export function BrandCoverUpload({ brandId }: { brandId: number }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const store = useQuery({ queryKey: ["brand-cover", brandId], queryFn: () => api.getStorefront({}), enabled: brandId > 0 });
  const cover = store.data?.brands.find((b) => b.id === brandId)?.coverUrl ?? "";
  const done = async (text: string) => {
    setMsg(text);
    await Promise.all([qc.invalidateQueries({ queryKey: ["brand-cover", brandId] }), qc.invalidateQueries({ queryKey: ["storefront"] }), qc.invalidateQueries({ queryKey: ["lite-store"] })]);
  };
  const upload = async (file?: File) => {
    if (!file) return;
    if (!(TYPES as readonly string[]).includes(file.type)) { setMsg("只支持 PNG / JPG / WebP / GIF"); return; }
    if (file.size > MAX) { setMsg("主图不能超过 3MB"); return; }
    setBusy(true); setMsg("正在上传…");
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => (typeof r.result === "string" ? resolve(r.result) : reject(new Error("读取失败"))); r.onerror = () => reject(r.error ?? new Error("读取失败")); r.readAsDataURL(file); });
      const res = await api.adminUploadBrandCover({ brandId, mime: file.type as (typeof TYPES)[number], dataBase64: dataUrl.slice(dataUrl.indexOf(",") + 1) });
      if (res.ok) await done("主图已更新"); else setMsg(res.reason || "上传失败");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "上传失败");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };
  const clear = async () => {
    setBusy(true);
    const res = await api.adminUploadBrandCover({ brandId, clear: true }).catch(() => null);
    setBusy(false);
    if (res?.ok) await done("主图已去掉"); else setMsg(res?.reason || "没有成功");
  };
  if (!brandId) return <p className="mt-3 text-[11px] text-white/45">先保存商品，再上传主图</p>;
  return (
    <div className="mt-3 rounded-[14px] border border-white/10 bg-black/25 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1"><p className="text-[12.5px] font-black text-white">商品主图（可以是 GIF 动图）</p><p className="mt-0.5 text-[11px] text-white/45">显示在商品最上面；PNG / JPG / WebP / GIF，最多 3MB，建议横图</p></div>
        <input ref={input} aria-label="选择商品主图" type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(e) => void upload(e.target.files?.[0])} />
        <button type="button" disabled={busy} onClick={() => input.current?.click()} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-black text-white disabled:opacity-40">{busy ? "处理中…" : cover ? "换一张" : "上传主图"}</button>
        {cover ? <button type="button" disabled={busy} onClick={() => void clear()} className="rounded-full border border-red-400/40 px-4 py-2 text-[12px] font-bold text-red-300 disabled:opacity-40">去掉</button> : null}
      </div>
      {cover ? <img src={cover} alt="商品主图预览" className="mt-3 max-h-48 w-full rounded-[12px] object-cover" /> : null}
      {msg ? <p aria-live="polite" className="mt-2 text-[11.5px] text-white/70">{msg}</p> : null}
    </div>
  );
}
