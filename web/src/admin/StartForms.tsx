// Only unsaved input lives here. A fresh adminBrief determines the next step after each save.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { syncSiteName } from "../brand";
import { Button, Skeleton } from "./ui";
import { pastedCodes, plainSpecLabel, putCodes } from "./productPayload";

const plain = (s: string) => s.replace(/^[a-z_]+:\s*/, "");

export function StartProfile() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["adminLegalOverview"], queryFn: () => api.adminLegalOverview({}) });
  const [name, setName] = useState<string>();
  const [via, setVia] = useState("邮箱");
  const [value, setValue] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  if (q.isPending) return <Skeleton lines={3} />;
  if (!q.data?.ok) return <p role="alert">店铺资料读不到，请刷新或打开完整设置。</p>;
  const shop = name ?? q.data.company.site_name ?? "";
  const save = async () => {
    const content = value.trim();
    if (!shop.trim() || !content || busy) return;
    if (via === "邮箱" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(content)) { setMsg("邮箱要像 name@example.com 这样。"); return; }
    setBusy(true); setMsg("");
    try {
      const r = await api.adminSaveCompanyInfo({ site_name: shop.trim(), ...(via === "邮箱" ? { support_email: content } : {}) });
      if (!r.ok) { setMsg(plain(r.reason)); return; }
      syncSiteName(shop);
      if (via !== "邮箱") {
        const contact = await api.adminSaveContactMethod({ name: via, content, link: "", sortOrder: 0, isEnabled: 1 });
        if (!contact.ok) { setMsg("店名已保存，联系方式没加上。" + plain(contact.reason)); return; }
      }
      setMsg("已保存，正在检查下一步…");
      for (const k of ["adminLegalOverview", "admin-contact-methods", "contact-methods", "storefront"]) void qc.invalidateQueries({ queryKey: [k] });
      await qc.invalidateQueries({ queryKey: ["admin-brief"] });
    } catch { setMsg("请检查联系方式的格式。如果已经保存，请刷新查看进度。"); }
    finally { setBusy(false); }
  };
  return <form className="adm-start-form" onSubmit={e => { e.preventDefault(); void save(); }}>
    <label className="adm-field"><span>店名</span><input required className="adm-input" value={shop} maxLength={40} onChange={e => setName(e.target.value)} placeholder="例如 小周的数字铺" /></label>
    <div className="adm-field"><span>顾客有问题，怎么联系你？</span>
      <div className="adm-start-contact">
        <select className="adm-input" aria-label="联系方式" value={via} onChange={e => { setVia(e.target.value); setValue(""); setMsg(""); }}>
          {["邮箱", "微信", "Telegram", "QQ"].map(x => <option key={x}>{x}</option>)}
        </select>
        <input required aria-label="客服联系方式" className="adm-input" type={via === "邮箱" ? "email" : "text"} maxLength={200} value={value} onChange={e => setValue(e.target.value)} placeholder={via === "邮箱" ? "客服邮箱" : via === "Telegram" ? "@用户名" : via + "号"} />
      </div>
      <small>店名和这条联系方式会公开显示在店里。</small>
    </div>
    {msg && <p role="status">{msg}</p>}
    <div><Button kind="primary" type="submit" disabled={!shop.trim() || !value.trim() || busy}>{busy ? "正在保存…" : "保存，继续下一步"}</Button></div>
  </form>;
}

export function StartStock() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-specs-all"], queryFn: () => api.adminListSpecs({}) });
  const [draft, setDraft] = useState<{ id: number; text: string } | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  if (q.isPending) return <Skeleton lines={3} />;
  const empty = q.data?.specs.filter(s => !s.isSourced && s.isSellable && s.inventoryMode === "pool" && s.availableCodes === 0) ?? [];
  const item = draft ? empty.find(s => s.id === draft.id) : empty[0];
  const value = draft?.text ?? "";
  if (!item) return <p role="status">库存状态已变化或暂时读不到，请先核对卡密库存。</p>;
  const title = plainSpecLabel(item.brandName + " · " + item.name);
  const parsed = pastedCodes(value);
  const save = async () => {
    setBusy(true); setMsg("");
    try {
      const r = await putCodes({ createPool: a => api.adminCreateVoucherPool(a), importCodes: a => api.adminImportVoucherCodes(a) },
        item.id, title, item.lowStockThreshold, parsed.codes);
      if (!r.ok) { setMsg("已放入 " + r.imported + " 张。" + plain(r.reason)); return; }
      if (!r.imported) { setMsg("没有放入新卡密，请检查是否已经用过。"); return; }
      setMsg(title + " 已放入 " + r.imported + " 张。"); setDraft(null);
      for (const k of ["admin-specs-all", "admin-voucher-pools", "admin-voucher-codes", "storefront", "admin-brief"]) void qc.invalidateQueries({ queryKey: [k] });
    } catch { setMsg("没收到结果，请先核对库存再继续。"); }
    finally { setBusy(false); }
  };
  return <div className="adm-start-form">
    <label className="adm-field"><span>给「{title}」补货 · 还有 {empty.length} 种缺货</span>
      <textarea rows={4} className="adm-input" placeholder="粘贴要发给顾客的兑换码，一行一张" value={value} onChange={e => setDraft({ id: item.id, text: e.target.value })} />
    </label>
    <p>{parsed.longText ? "这整段内容会作为 1 张发给顾客。" : "识别到 " + parsed.codes.length + " 张，重复 " + parsed.duplicates + " 张已去掉。"}</p>
    {msg && <p role="status">{msg}</p>}
    <div><Button kind="primary" disabled={busy || !parsed.codes.length} onClick={() => void save()}>{busy ? "正在放入…" : "放进库存，继续"}</Button></div>
  </div>;
}
