import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";

type ProductDraft = { localId: string; label: string; externalProductId: string; enabled: number };
type ProviderForm = {
  id: number;
  name: string;
  providerType: "api";
  baseUrl: string;
  credentialRef: string;
  authHeader: string;
  enabled: number;
  products: ProductDraft[];
};

const EMPTY_FORM: ProviderForm = {
  id: 0,
  name: "",
  providerType: "api",
  baseUrl: "",
  credentialRef: "",
  authHeader: "X-API-Key",
  enabled: 1,
  products: [],
};

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} className={`relative h-8 w-14 rounded-full border-2 ${checked ? "border-[#8b711d] bg-[#c9a227]" : "border-white/20 bg-white/10"}`}><span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-transform ${checked ? "left-7" : "left-1"}`} /></button>;
}

export function RestockProvidersAdmin() {
  const qc = useQueryClient();
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<ProviderForm>(EMPTY_FORM);
  const [message, setMessage] = useState("");
  const [deleteId, setDeleteId] = useState<number | null>(null);

  const providersQ = useQuery({ queryKey: ["admin-restock-providers"], queryFn: () => api.adminListRestockProviders({ enabledOnly: false }) });
  const providers = providersQ.data?.providers ?? [];
  const deleteTarget = providers.find((provider) => provider.id === deleteId) ?? null;

  const saveProvider = useMutation({
    mutationFn: () => api.adminUpsertRestockProvider({
      id: form.id || undefined,
      name: form.name.trim(),
      providerType: form.providerType,
      baseUrl: form.baseUrl.trim(),
      credentialRef: form.credentialRef.trim(),
      authHeader: form.authHeader.trim(),
      enabled: form.enabled,
      products: form.products.map((product) => ({ label: product.label.trim(), externalProductId: product.externalProductId.trim(), enabled: product.enabled })),
    }),
    onSuccess: async (result) => {
      if (!result.ok) { setMessage(result.reason); return; }
      setMessage(form.id ? "采购方已更新" : "采购方已建立");
      setFormOpen(false);
      setForm(EMPTY_FORM);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["admin-restock-providers"] }),
        qc.invalidateQueries({ queryKey: ["admin-enabled-restock-providers"] }),
        qc.invalidateQueries({ queryKey: ["admin-voucher-pools"] }),
      ]);
    },
  });

  const deleteProvider = useMutation({
    mutationFn: (id: number) => api.adminDeleteRestockProvider({ id }),
    onSuccess: async (result) => {
      if (!result.ok) { setMessage(result.reason); setDeleteId(null); return; }
      setMessage("采购方已删除");
      setDeleteId(null);
      await qc.invalidateQueries({ queryKey: ["admin-restock-providers"] });
    },
  });

  const openCreate = () => { setForm(EMPTY_FORM); setMessage(""); setFormOpen(true); };
  const openEdit = (provider: (typeof providers)[number]) => {
    setForm({ id: provider.id, name: provider.name, providerType: "api", baseUrl: provider.baseUrl, credentialRef: provider.credentialRef, authHeader: provider.authHeader, enabled: provider.enabled, products: provider.products.map((product) => ({ localId: `saved-${product.id}`, label: product.label, externalProductId: product.externalProductId, enabled: product.enabled })) });
    setMessage("");
    setFormOpen(true);
  };
  const updateProduct = (index: number, patch: Partial<ProductDraft>) => setForm((current) => ({ ...current, products: current.products.map((product, productIndex) => productIndex === index ? { ...product, ...patch } : product) }));
  const removeProduct = (index: number) => setForm((current) => ({ ...current, products: current.products.filter((_, productIndex) => productIndex !== index) }));
  const canSave = form.name.trim().length > 0 && /^https:\/\//i.test(form.baseUrl.trim()) && /^[A-Z][A-Z0-9_]{2,79}$/.test(form.credentialRef.trim()) && form.authHeader.trim().length > 0 && form.products.every((product) => product.label.trim() && product.externalProductId.trim());

  if (providersQ.isPending) return <p className="text-[13px] text-white/55">正在加载采购方…</p>;

  if (formOpen) return (
    <div>
      <button type="button" onClick={() => setFormOpen(false)} className="text-[12.5px] font-bold text-white/60 underline">返回采购方列表</button>
      <h1 className="font-display mt-3 text-[26px] font-black">{form.id ? "编辑采购方" : "新建采购方"}</h1>
      <p className="mt-1 text-[12.5px] text-white/50">采购接口独立配置。卡密库存只保存选择结果，换采购方不会改动池内卡密。</p>
      <div className="mt-5 space-y-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4 md:p-5">
        <div className="grid gap-4 md:grid-cols-2">
          <label className="block"><span className="text-[12px] font-bold text-white/70">名称</span><input aria-label="采购方名称" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="例如 ProdSeller" className="mt-2 w-full rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm text-white" /></label>
          <label className="block"><span className="text-[12px] font-bold text-white/70">类型</span><select aria-label="采购方类型" value={form.providerType} onChange={() => setForm({ ...form, providerType: "api" })} className="mt-2 w-full rounded-[14px] border border-white/15 bg-[#17171b] px-3.5 py-3 text-sm text-white"><option value="api">API 对接</option></select></label>
          <label className="block md:col-span-2"><span className="text-[12px] font-bold text-white/70">API 地址</span><input aria-label="采购方API地址" inputMode="url" value={form.baseUrl} onChange={(event) => setForm({ ...form, baseUrl: event.target.value })} placeholder="https://example.com/v1" className="mt-2 w-full rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm text-white" /></label>
          <label className="block"><span className="text-[12px] font-bold text-white/70">密钥安全变量</span><input aria-label="采购方密钥安全变量" autoCapitalize="characters" value={form.credentialRef} onChange={(event) => setForm({ ...form, credentialRef: event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "") })} placeholder="例如 PRODSELLER_API_KEY" className="mt-2 w-full rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm text-white" /><span className="mt-2 block text-[11.5px] leading-relaxed text-white/45">这里只保存服务器安全变量名。密钥原文不会写入数据库，也不会回显到页面。</span></label>
          <label className="block"><span className="text-[12px] font-bold text-white/70">认证请求头</span><input aria-label="采购方认证请求头" value={form.authHeader} onChange={(event) => setForm({ ...form, authHeader: event.target.value })} placeholder="X-API-Key" className="mt-2 w-full rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm text-white" /></label>
        </div>
        <div className="flex items-center justify-between gap-4 rounded-[16px] border border-white/10 bg-black/20 p-3.5"><div><p className="text-[13px] font-black">启用采购方</p><p className="mt-1 text-[11.5px] text-white/45">停用后不能被新卡密库存选择，也不会生成新的补货任务。</p></div><Switch checked={form.enabled === 1} onChange={(checked) => setForm({ ...form, enabled: checked ? 1 : 0 })} label="启用采购方" /></div>

        <div className="border-t border-white/10 pt-4">
          <div className="flex items-center justify-between gap-3"><div><h2 className="font-display text-[17px] font-black">商品映射</h2><p className="mt-1 text-[11.5px] text-white/45">给对方平台商品编号起一个好认的名称，卡密库存里直接选择。</p></div><button type="button" onClick={() => setForm({ ...form, products: [...form.products, { localId: `new-${Date.now()}-${form.products.length}`, label: "", externalProductId: "", enabled: 1 }] })} className="flex-none rounded-full border border-white/20 px-4 py-2 text-[12px] font-black">添加商品</button></div>
          {form.products.length === 0 ? <p className="mt-4 rounded-[14px] border border-dashed border-white/15 p-4 text-center text-[12px] text-white/45">还没有商品映射。不开自动补货时可以先留空。</p> : <div className="mt-4 space-y-3">{form.products.map((product, index) => <div key={product.localId} className="grid gap-3 rounded-[16px] border border-white/10 bg-black/20 p-3 md:grid-cols-[1fr_1.2fr_auto]"><label><span className="text-[11.5px] font-bold text-white/60">显示名称</span><input aria-label={`第${index + 1}个映射名称`} value={product.label} onChange={(event) => updateProduct(index, { label: event.target.value })} placeholder="例如 Outlook 邮箱" className="mt-1.5 w-full rounded-[12px] border border-white/15 bg-black/30 px-3 py-2.5 text-[13px] text-white" /></label><label><span className="text-[11.5px] font-bold text-white/60">对方商品编号</span><input aria-label={`第${index + 1}个对方商品编号`} value={product.externalProductId} onChange={(event) => updateProduct(index, { externalProductId: event.target.value })} className="mt-1.5 w-full rounded-[12px] border border-white/15 bg-black/30 px-3 py-2.5 text-[13px] text-white" /></label><div className="flex items-end gap-2"><button type="button" onClick={() => updateProduct(index, { enabled: product.enabled === 1 ? 0 : 1 })} className="rounded-full border border-white/15 px-3 py-2.5 text-[11.5px] font-bold">{product.enabled === 1 ? "已启用" : "已停用"}</button><button type="button" aria-label={`删除第${index + 1}个商品映射`} onClick={() => removeProduct(index)} className="rounded-full border border-red-300/25 px-3 py-2.5 text-[11.5px] font-bold text-red-200">删除</button></div></div>)}</div>}
        </div>
        {message ? <p role="status" className="rounded-[14px] border border-white/10 bg-black/20 p-3 text-[12.5px] font-bold text-white/75">{message}</p> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" onClick={() => setFormOpen(false)} className="rounded-full border border-white/20 px-5 py-3 text-[13px] font-bold text-white/70">取消</button><button type="button" disabled={!canSave || saveProvider.isPending} onClick={() => saveProvider.mutate()} className="rounded-full border-2 border-[#6d5510] px-6 py-3 text-[13px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{saveProvider.isPending ? "正在保存…" : "保存采购方"}</button></div>
      </div>
    </div>
  );

  return (
    <div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between"><div><h1 className="font-display text-[26px] font-black">自动补货</h1><p className="mt-1 text-[12.5px] text-white/50">卡密快没了时，自动从货源平台进货：在这里设好从哪里进、进哪个商品。</p></div><button type="button" onClick={openCreate} className="rounded-full border-2 border-[#6d5510] px-5 py-3 text-[13px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>新增采购方</button></div>
      {message ? <p role="status" className="mt-4 rounded-[14px] border border-white/10 bg-white/[0.04] p-3 text-[12.5px] font-bold text-white/75">{message}</p> : null}
      {providersQ.isError || providersQ.data?.ok === false ? <div className="mt-5 rounded-[20px] border border-red-400/30 bg-red-500/10 p-5"><p className="font-bold text-red-100">采购方加载失败</p><button type="button" onClick={() => void providersQ.refetch()} className="mt-3 rounded-full border border-red-200/30 px-4 py-2 text-[12px] font-bold">重新加载</button></div> : providers.length === 0 ? <div className="mt-5 rounded-[20px] border border-dashed border-white/20 bg-white/[0.03] p-8 text-center"><p className="font-display text-[18px] font-black">还没有采购方</p><p className="mt-2 text-[12.5px] text-white/50">建立采购方后，卡密库存就能从已启用的采购方中选择。</p><button type="button" onClick={openCreate} className="mt-5 rounded-full px-5 py-3 text-[13px] font-black text-black" style={{ background: GOLD }}>建立第一个采购方</button></div> : <div className="mt-5 grid gap-4 lg:grid-cols-2">{providers.map((provider) => <article key={provider.id} className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4 md:p-5"><div className="flex items-start justify-between gap-3"><div><h2 className="font-display text-[18px] font-black">{provider.name}</h2><p className="mt-1 text-[11.5px] text-white/45">API 对接 · {provider.baseUrl}</p></div><span className={`flex-none rounded-full px-3 py-1 text-[11px] font-black ${provider.enabled === 1 ? "bg-emerald-400/15 text-emerald-200" : "bg-white/10 text-white/45"}`}>{provider.enabled === 1 ? "已启用" : "已停用"}</span></div><dl className="mt-4 grid grid-cols-2 gap-3 text-[12px]"><div><dt className="text-white/45">正在使用</dt><dd className="mt-1 font-bold text-white/80">{provider.poolCount} 个卡密库存</dd></div><div><dt className="text-white/45">商品映射</dt><dd className="mt-1 font-bold text-white/80">{provider.products.length} 个</dd></div><div><dt className="text-white/45">密钥</dt><dd className="mt-1 truncate font-bold text-white/80">安全变量 {provider.credentialRef}</dd></div><div><dt className="text-white/45">认证方式</dt><dd className="mt-1 font-bold text-white/80">{provider.authHeader}</dd></div></dl><div className="mt-5 flex gap-2"><button type="button" onClick={() => openEdit(provider)} className="flex-1 rounded-full border border-white/20 py-2.5 text-[13px] font-black">编辑</button><button type="button" onClick={() => setDeleteId(provider.id)} className="rounded-full border border-red-300/25 px-4 py-2.5 text-[13px] font-black text-red-200">删除</button></div></article>)}</div>}
      {deleteTarget ? <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="delete-provider-title"><div className="w-full max-w-sm rounded-[20px] border border-white/15 bg-[#17171b] p-5 shadow-2xl"><h2 id="delete-provider-title" className="font-display text-[19px] font-black">删除「{deleteTarget.name}」？</h2>{deleteTarget.poolCount > 0 ? <p className="mt-2 text-[12.5px] leading-relaxed text-red-100">还有 {deleteTarget.poolCount} 个卡密库存正在使用。请先到卡密库存更换采购方，当前不能删除。</p> : <p className="mt-2 text-[12.5px] leading-relaxed text-white/60">商品映射也会一起删除。这个操作不能撤销。</p>}<div className="mt-5 flex gap-2"><button type="button" onClick={() => setDeleteId(null)} className="flex-1 rounded-full border border-white/20 py-3 text-[12.5px] font-bold">返回</button>{deleteTarget.poolCount === 0 ? <button type="button" disabled={deleteProvider.isPending} onClick={() => deleteProvider.mutate(deleteTarget.id)} className="flex-1 rounded-full bg-red-500 py-3 text-[12.5px] font-black text-white disabled:opacity-50">{deleteProvider.isPending ? "正在删除…" : "确认删除"}</button> : null}</div></div></div> : null}
    </div>
  );
}
