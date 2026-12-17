import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { parseBatch, type VoucherPreviewItem, type VoucherType } from "./voucherParsing";
import { confirmBox } from "./admin/dialogs"; // 后台自己的确认框（第 7 步收尾）
import { productLabel, RestockDoubtNote, useSupplyCatalog } from "./admin/SupplyBind"; // 货源平台的商品列表 (2026-11-10)；补货结果不明 (第 10 次核对 J)
import { NEW_PRODUCT_INTENT } from "./admin/road";
import { plainSpecLabel } from "./admin/productPayload";
import { FlowSteps, goAdmin } from "./admin/ui"; // 页顶的流程图、大白话：不说「池子」「绑定」「导入」

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";

type ImportMode = "single" | "batch" | "file";
type ImportCodeType = "code" | "account" | "link" | "text";
type PoolForm = {
  id: number;
  name: string;
  specId: string;
  lowStockThreshold: number;
  restockQuantity: number;
  autoRestock: number;
  providerKey: string;
  providerProductId: string;
};
type PreviewItem = VoucherPreviewItem;
type PoolSpec = { id: number; name: string; brandName: string; priceYuan: number; isSourced: number };
type VoucherPoolsAdminProps = {
  initialSpecId?: number;
  initialSpecName?: string;
  onBack?: () => void;
};

const TYPE_LABEL: Record<VoucherType, string> = {
  code: "纯卡密",
  account: "账号密码",
  link: "链接",
  long_text: "长文本",
};

const EMPTY_FORM: PoolForm = {
  id: 0,
  name: "",
  specId: "",
  lowStockThreshold: 10,
  restockQuantity: 30,
  autoRestock: 0,
  providerKey: "prodseller",
  providerProductId: "",
};

type SupplySource = { key: string; name: string; kind: string; products: Array<{ label: string; externalProductId: string }> };

// One dropdown for both kinds of purchaser; a pool's current one stays listed even if it was removed.
function SupplierSelect({ label, value, sources, currentName, disabled, onChange }: { label: string; value: string; sources: SupplySource[]; currentName?: string; disabled?: boolean; onChange: (key: string) => void }) {
  const instances = sources.filter((source) => source.kind === "instance");
  const providers = sources.filter((source) => source.kind === "provider");
  const known = sources.some((source) => source.key === value);
  return (
    <select aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} className="mt-2 w-full rounded-[14px] border border-white/15 bg-[#17171b] px-3.5 py-3 text-sm text-white disabled:opacity-50">
      <option value="">请选择货源平台</option>
      {value && !known ? <option value={value}>{currentName || value}（当前）</option> : null}
      {providers.length === 0 ? instances.map((source) => <option key={source.key} value={source.key}>{source.name}</option>) : instances.length > 0 ? <optgroup label="API 实例（密钥在后台填写）">{instances.map((source) => <option key={source.key} value={source.key}>{source.name}</option>)}</optgroup> : null}
      {providers.length > 0 ? <optgroup label="采购方管理">{providers.map((source) => <option key={source.key} value={source.key}>{source.name}</option>)}</optgroup> : null}
    </select>
  );
}

function ProductInput({ label, value, products, listId, onChange }: { label: string; value: string; products: SupplySource["products"]; listId: string; onChange: (value: string) => void }) {
  return (
    <>
      <input aria-label={label} list={listId} value={value} onChange={(event) => onChange(event.target.value)} placeholder="例如 12345" className="mt-2 w-full rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm text-white" />
      <datalist id={listId}>{products.map((product) => <option key={product.externalProductId} value={product.externalProductId}>{product.label}</option>)}</datalist>
    </>
  );
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} className={`relative h-8 w-14 rounded-full border-2 transition-colors ${checked ? "border-[#8b711d] bg-[#c9a227]" : "border-white/20 bg-white/10"}`}>
      <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-transform ${checked ? "left-7" : "left-1"}`} />
    </button>
  );
}

/** 空的卡密库存：去「商品」页，直接打开「上架新商品」 */
function goNewProduct() {
  try { window.sessionStorage.setItem(NEW_PRODUCT_INTENT, "1"); } catch { /* private window: the list opens instead */ }
  goAdmin("products");
}

export function VoucherPoolsAdmin({ initialSpecId, initialSpecName = "", onBack }: VoucherPoolsAdminProps = {}) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<PoolForm>(EMPTY_FORM);
  const [message, setMessage] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "available" | "used">("all");
  const [page, setPage] = useState(1);
  const [importMode, setImportMode] = useState<ImportMode>("batch");
  const [singleType, setSingleType] = useState<VoucherType>("code");
  const [singleContent, setSingleContent] = useState("");
  const [singleSecondary, setSingleSecondary] = useState("");
  const [batchText, setBatchText] = useState("");
  const [preview, setPreview] = useState<PreviewItem[]>([]);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [restockAction, setRestockAction] = useState<"trigger" | "process" | null>(null);
  const [rebindConfirmOpen, setRebindConfirmOpen] = useState(false);
  const [embeddedStarted, setEmbeddedStarted] = useState(false);
  const embedded = initialSpecId != null;

  const poolsQ = useQuery({
    queryKey: ["admin-voucher-pools"],
    queryFn: () => api.adminListVoucherPools({}),
  });
  const poolSpecsQ = useQuery({
    queryKey: ["admin-pool-specs"],
    queryFn: () => api.adminListPoolSpecs({}),
    enabled: formOpen,
  });
  // 2026-10-21: a pool can buy from an API instance (keys entered in the admin)
  // or an entry in 采购方管理; both come from one list.
  const sourcesQ = useQuery({
    queryKey: ["admin-supply-sources"],
    queryFn: () => api.adminListSupplySources({}),
  });
  const [quick, setQuick] = useState({ poolId: 0, providerKey: "", providerProductId: "" });
  const [checking, setChecking] = useState(false);
  const pools = poolsQ.data?.pools ?? [];
  const poolSpecs = (poolSpecsQ.data?.specs ?? []) as PoolSpec[];
  const selectedPool = pools.find((pool) => pool.id === detailId) ?? null;
  const codesQ = useQuery({
    queryKey: ["admin-voucher-codes", selectedPool?.specId, statusFilter, page],
    // The backend returns { code, codeType }; an account entry is "user password" in one string.
    queryFn: async () => {
      const r = await api.adminListVoucherCodes({ specId: selectedPool?.specId ?? 0, status: statusFilter === "all" ? undefined : statusFilter, page, pageSize: 20 });
      const codes = (r.codes ?? []).map((c) => {
        const [first, ...rest] = c.codeType === "account" ? c.code.split(/\s+/) : [c.code];
        return { ...c, content: first ?? c.code, contentType: c.codeType, secondaryContent: rest.join(" ") };
      });
      return { ...r, codes };
    },
    enabled: selectedPool != null && selectedPool.specId > 0,
  });

  const totalPages = Math.max(1, Math.ceil((codesQ.data?.total ?? 0) / 20));
  const poolBySpecId = useMemo(() => new Map(pools.filter((pool) => pool.specId > 0).map((pool) => [pool.specId, pool])), [pools]);
  const selectedFormSpecId = Number(form.specId);
  const occupiedByOtherPool = Number.isInteger(selectedFormSpecId) && selectedFormSpecId > 0
    ? poolBySpecId.get(selectedFormSpecId)
    : undefined;
  const bindingConflict = occupiedByOtherPool && occupiedByOtherPool.id !== form.id ? occupiedByOtherPool : null;
  const originalSpecId = form.id ? (pools.find((pool) => pool.id === form.id)?.specId ?? 0) : 0;
  const selectedSpec = poolSpecs.find((spec) => spec.id === selectedFormSpecId)
    ?? (embedded && initialSpecId === selectedFormSpecId ? { id: initialSpecId, name: initialSpecName, brandName: "", priceYuan: 0, isSourced: 1 } : undefined);
  const sources = sourcesQ.data?.sources ?? [];
  const sourceName = (key: string) => sources.find((source) => source.key === key)?.name;
  const selectedSource = sources.find((source) => source.key === form.providerKey);
  const originalProviderKey = form.id ? (pools.find((pool) => pool.id === form.id)?.providerKey ?? "") : "";
  // a started 货源平台 tells its products (adminSupplyCatalog); the old provider rows bring their own list
  const formCatalog = useSupplyCatalog(selectedSource?.kind === "instance" ? form.providerKey : "");
  const quickSource = sources.find((source) => source.key === quick.providerKey);
  const quickCatalog = useSupplyCatalog(quickSource?.kind === "instance" ? quick.providerKey : "");
  const catalogProducts = (c: typeof formCatalog) => (c.data?.ok ? c.data.products : []).map((p) => ({ externalProductId: p.id, label: productLabel(p) }));
  const sourceProducts = selectedSource?.products.length ? selectedSource.products : catalogProducts(formCatalog);
  const quickProducts = quickSource?.products.length ? quickSource.products : catalogProducts(quickCatalog);
  // the quick switch on a pool's page starts from that pool's current purchaser
  useEffect(() => {
    if (selectedPool && quick.poolId !== selectedPool.id) setQuick({ poolId: selectedPool.id, providerKey: selectedPool.providerKey, providerProductId: selectedPool.providerProductId });
  }, [quick.poolId, selectedPool]);

  useEffect(() => {
    if (!embedded || embeddedStarted || poolsQ.isPending || initialSpecId == null) return;
    const existingPool = pools.find((pool) => pool.specId === initialSpecId);
    if (existingPool) {
      setDetailId(existingPool.id);
    } else {
      setForm({ ...EMPTY_FORM, name: initialSpecName ? `${initialSpecName} 券池` : "选品池商品券池", specId: String(initialSpecId), providerKey: sources[0]?.key ?? "" });
      setFormOpen(true);
    }
    setEmbeddedStarted(true);
  }, [embedded, embeddedStarted, sources, initialSpecId, initialSpecName, pools, poolsQ.isPending]);

  useEffect(() => {
    if (!formOpen || form.providerKey || sources.length === 0) return;
    const firstSource = sources[0];
    if (firstSource) setForm((current) => ({ ...current, providerKey: firstSource.key }));
  }, [sources, form.providerKey, formOpen]);

  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["admin-voucher-pools"] }),
      qc.invalidateQueries({ queryKey: ["admin-voucher-codes"] }),
    ]);
  };

  const savePool = useMutation({
    mutationFn: async () => {
      const specId = Number(form.specId);
      if (!form.name.trim()) return { ok: false, reason: "先起个名字（自己看的，顾客看不到）", poolId: 0 };
      if (!Number.isInteger(specId) || specId <= 0) return { ok: false, reason: "先选这些卡密给哪个商品用", poolId: 0 };
      if (bindingConflict) return { ok: false, reason: `这个商品已经有卡密库存了：「${bindingConflict.name}」`, poolId: 0 };
      // a purchaser is needed only for automatic restock (2026-11-02: a new shop has none and could not keep its own codes)
      if (form.autoRestock === 1 && !form.providerKey) return { ok: false, reason: "开启自动补货要先选货源平台", poolId: 0 };
      if (form.providerKey && !selectedSource && form.providerKey !== originalProviderKey) return { ok: false, reason: "请选择已启用的货源平台", poolId: 0 };
      if (form.autoRestock === 1 && !form.providerProductId.trim()) return { ok: false, reason: "开启自动补货前请填写对方的商品编号", poolId: 0 };
      if (form.id) {
        const result = await api.adminUpdateVoucherPool({ id: form.id, name: form.name.trim(), specId, lowStockThreshold: form.lowStockThreshold, restockQuantity: form.restockQuantity, autoRestock: form.autoRestock, providerKey: form.providerKey, providerProductId: form.providerProductId.trim() });
        return { ...result, poolId: form.id };
      }
      return api.adminCreateVoucherPool({ name: form.name.trim(), specId, lowStockThreshold: form.lowStockThreshold, restockQuantity: form.restockQuantity, autoRestock: form.autoRestock, providerKey: form.providerKey, providerProductId: form.providerProductId.trim() });
    },
    onSuccess: async (result) => {
      if (!result.ok) { setMessage(result.reason); return; }
      setMessage(form.id ? "卡密库存已更新" : "卡密库存已建立");
      setRebindConfirmOpen(false);
      setFormOpen(false);
      setDetailId(result.poolId || form.id || null);
      await refresh();
    },
    onError: () => setMessage("保存失败，请稍后再试"),
  });

  const requestSavePool = () => {
    setMessage("");
    if (bindingConflict) {
      setMessage(`这个商品已经有卡密库存了：「${bindingConflict.name}」，请选别的商品`);
      return;
    }
    const isRebinding = form.id > 0 && originalSpecId > 0 && selectedFormSpecId > 0 && originalSpecId !== selectedFormSpecId;
    if (isRebinding) {
      setRebindConfirmOpen(true);
      return;
    }
    savePool.mutate();
  };

  const importCodes = useMutation({
    mutationFn: (request: { specId: number; poolId: number; codes: Array<{ code: string; codeType: ImportCodeType }> }) =>
      api.adminImportVoucherCodes({ ...request }),
    onSuccess: async (result) => {
      if (!result.ok) { setMessage(result.reason); return; }
      setMessage(`放进去了 ${result.imported} 张${result.skipped ? `，跳过 ${result.skipped} 张重复或认不出的` : ""}。顾客付款后会自动发出。`);
      setPreview([]);
      setBatchText("");
      setSingleContent("");
      setSingleSecondary("");
      if (fileRef.current) fileRef.current.value = "";
      await refresh();
    },
    onError: () => setMessage("没放进去，请稍后再试"),
  });

  const restoreCode = useMutation({
    mutationFn: (id: number) => api.adminRestoreVoucherCode({ id, confirm: true }),
    onSuccess: async (result) => {
      setMessage(result.ok ? "卡密已重新上架" : result.reason);
      if (result.ok) await refresh();
    },
    onError: () => setMessage("操作失败，请稍后再试"),
  });

  const deleteCode = useMutation({
    mutationFn: (id: number) => api.adminDeleteVoucherCode({ id }),
    onSuccess: async (result) => {
      setDeleteId(null);
      setMessage(result.ok ? "卡密已删除" : result.reason);
      if (result.ok) await refresh();
    },
    onError: () => { setDeleteId(null); setMessage("删除失败，请稍后再试"); },
  });

  const runRestock = async (kind: "trigger" | "process") => {
    if (!detailId || restockAction) return;
    setRestockAction(kind);
    setMessage(kind === "trigger" ? "正在执行补货…" : "正在检查补货任务…");
    try {
      const result = kind === "trigger"
        ? await api.adminTriggerRestock({ poolId: detailId, runNow: true })
        : await api.adminProcessRestockTasks({});
      if (!result.ok) setMessage(result.reason.replace(/^[a-z_]+:\s*/, ""));
      else if ("bought" in result) setMessage(result.bought ? "进到货了，卡密已经放进库存" : result.reason === "already_pending" ? "已经有一次补货在排队，等它做完" : result.reason.startsWith("breaker") ? result.reason.replace(/^[a-z_]+:\s*/, "") : result.queued ? "已加入补货队列" : "当前无需补货");
      else setMessage(`处理 ${result.processed} 个补货任务：成功 ${result.done}，失败 ${result.failed}`);
      if (result.ok) await refresh();
    } catch {
      setMessage(kind === "trigger" ? "补货执行失败，请稍后再试" : "补货检查失败，请稍后再试");
    } finally {
      setRestockAction(null);
    }
  };

  const confirmImport = () => {
    if (importCodes.isPending) return;
    if (!selectedPool || !Number.isInteger(selectedPool.specId) || selectedPool.specId <= 0) {
      setMessage("这个卡密库存不在了，或者还没有对应的商品。请返回列表重新进来");
      return;
    }
    const codes = preview.map(({ contentType, content, secondaryContent }) => ({
      code: contentType === "account" ? `${content}\t${secondaryContent}` : content,
      codeType: (contentType === "long_text" ? "text" : contentType) as ImportCodeType,
    }));
    if (codes.length === 0) {
      setMessage("还没有要放的卡密");
      return;
    }
    setMessage("正在放进库存…");
    importCodes.mutate({ specId: selectedPool.specId, poolId: selectedPool.id, codes });
  };

  const openCreate = () => { setForm({ ...EMPTY_FORM, providerKey: sources[0]?.key ?? "" }); setRebindConfirmOpen(false); setFormOpen(true); setMessage(""); };

  const saveQuickSupplier = useMutation({
    mutationFn: async () => {
      if (!selectedPool) return { ok: false, reason: "卡密库存不存在" };
      if (!quick.providerKey) return { ok: false, reason: "请选择货源平台" };
      if (selectedPool.autoRestock === 1 && !quick.providerProductId.trim()) return { ok: false, reason: "自动补货开着，对方的商品编号不能为空" };
      return api.adminUpdateVoucherPool({ id: selectedPool.id, name: selectedPool.name, specId: selectedPool.specId, lowStockThreshold: selectedPool.lowStockThreshold, restockQuantity: selectedPool.restockQuantity, autoRestock: selectedPool.autoRestock, providerKey: quick.providerKey, providerProductId: quick.providerProductId.trim() });
    },
    onSuccess: async (result) => {
      setMessage(result.ok ? "货源平台已更换，之后的补货都向新的货源平台下单" : result.reason);
      if (result.ok) await refresh();
    },
    onError: () => setMessage("保存失败，请稍后再试"),
  });

  const checkSupplier = async () => {
    if (checking) return;
    setChecking(true);
    setMessage("正在问货源平台要这个商品的库存…");
    try {
      const r = await api.adminCheckPoolSupplier({ providerKey: quick.providerKey, productId: quick.providerProductId.trim() });
      setMessage(r.ok ? (r.reachable ? `连接正常：货源平台这个商品现有库存 ${r.stock}` : r.reason) : r.reason);
    } catch {
      setMessage("检查失败，请稍后再试");
    } finally {
      setChecking(false);
    }
  };
  const openEdit = () => {
    if (!selectedPool) return;
    setForm({ id: selectedPool.id, name: selectedPool.name, specId: selectedPool.specId > 0 ? String(selectedPool.specId) : "", lowStockThreshold: selectedPool.lowStockThreshold, restockQuantity: selectedPool.restockQuantity, autoRestock: selectedPool.autoRestock, providerKey: selectedPool.providerKey, providerProductId: selectedPool.providerProductId });
    setRebindConfirmOpen(false);
    setFormOpen(true);
    setMessage("");
  };

  const makePreview = () => {
    if (importMode === "single") {
      const content = singleContent.trim();
      if (!content) { setMessage("请先填写要添加的内容"); return; }
      if (singleType === "account" && !singleSecondary.trim()) { setMessage("请把账号和密码都填完整"); return; }
      setPreview([{ localId: Date.now(), contentType: singleType, content: singleType === "long_text" ? singleContent : content, secondaryContent: singleSecondary.trim() }]);
      setMessage("");
      return;
    }
    const parsed = parseBatch(batchText);
    setPreview(parsed);
    setMessage(parsed.length > 0 ? `认出 ${parsed.length} 张。看一眼对不对，再点「放进库存」` : "没认出卡密：一行放一张再试试");
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".txt")) { setMessage("只能上传 .txt 文本文件"); return; }
    try {
      const text = await file.text();
      setBatchText(text);
      const parsed = parseBatch(text);
      setPreview(parsed);
      setMessage(parsed.length > 0 ? `从文件里认出 ${parsed.length} 张。看一眼对不对，再点「放进库存」` : "文件里没认出卡密：一行放一张再试试");
    } catch {
      setMessage("文件读取失败，请换一个文本文件再试");
    }
  };

  if (poolsQ.isPending) return <p className="text-[13px] text-white/55">正在加载卡密库存…</p>;

  const leavePoolForm = () => {
    if (embedded && !selectedPool) {
      onBack?.();
      return;
    }
    setFormOpen(false);
  };

  if (formOpen) {
    return (
      <section>
        <button type="button" onClick={leavePoolForm} className="text-[12.5px] font-bold text-white/60 underline">{embedded && !selectedPool ? "返回商品设置" : "返回卡密库存"}</button>
        <h1 className="font-display mt-3 text-[26px] font-black">{form.id ? "编辑卡密库存" : "新建卡密库存"}</h1>
        <p className="mt-1 text-[12.5px] text-white/50">一个商品（的一种规格）对应一个卡密库存。平时不用自己建：上架商品时选「自动发卡密」，这里会自动出现。下面的设置随时能回来改。</p>
        <div className="mt-5 max-w-2xl rounded-[20px] border border-white/10 bg-white/[0.04] p-4 md:p-5">
          <div className="grid gap-4 md:grid-cols-2">
            <label className="block md:col-span-2"><span className="text-[12px] font-bold text-white/70">名字（自己看的，顾客看不到）</span><input aria-label="卡密库存的名字" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="例如 ChatGPT 月卡" className="mt-2 w-full rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm text-white" /></label>
            <label className="block md:col-span-2">
              <span className="text-[12px] font-bold text-white/70">这些卡密给哪个商品用</span>
              <select
                aria-label="给哪个商品用"
                value={form.specId}
                disabled={embedded || poolSpecsQ.isPending || poolSpecsQ.isError || poolSpecsQ.data?.ok === false}
                onChange={(event) => { setForm({ ...form, specId: event.target.value }); setMessage(""); }}
                className={`mt-2 w-full rounded-[14px] border bg-[#17171b] px-3.5 py-3 text-sm text-white disabled:opacity-50 ${bindingConflict ? "border-red-400" : "border-white/15"}`}
              >
                <option value="">{poolSpecsQ.isPending ? "正在读商品…" : "选一个商品"}</option>
                {embedded && initialSpecId != null && !poolSpecs.some((spec) => spec.id === initialSpecId) ? <option value={initialSpecId}>{`${initialSpecName || "当前商品"} [选品池]`}</option> : null}
                {poolSpecs.map((spec) => {
                  const boundPool = poolBySpecId.get(spec.id);
                  const boundElsewhere = boundPool && boundPool.id !== form.id;
                  return <option key={`${spec.isSourced}-${spec.id}`} value={spec.id}>{`${plainSpecLabel(`${spec.brandName ? `${spec.brandName} - ` : ""}${spec.name}`)}${spec.isSourced === 1 ? " [选品池]" : ""}（¥${spec.priceYuan}）${boundElsewhere ? ` · 已经在用「${boundPool.name}」` : boundPool ? " · 现在用的就是它" : ""}`}</option>;
                })}
              </select>
              {poolSpecsQ.isError || poolSpecsQ.data?.ok === false ? <div className="mt-2 flex items-center gap-3"><p className="text-[11.5px] text-red-200">商品没读出来。</p><button type="button" onClick={() => void poolSpecsQ.refetch()} className="text-[11.5px] font-bold text-white underline">重新加载</button></div> : !poolSpecsQ.isPending && poolSpecs.length === 0 ? <p className="mt-2 text-[11.5px] text-[#f3d98a]">还没有能用的商品：先到「商品」上架一个，发货方式选「自动发卡密」。</p> : bindingConflict ? <p role="alert" className="mt-2 rounded-[12px] border border-red-400/35 bg-red-500/10 px-3 py-2.5 text-[11.5px] font-bold text-red-100">这个商品已经有卡密库存了：「{bindingConflict.name}」。一个商品只能有一个，请选别的商品。</p> : form.specId && selectedSpec ? <p className="mt-2 text-[11.5px] text-[#f3d98a]">保存后，这里的卡密发给买这个商品的顾客：{selectedSpec.brandName ? `${selectedSpec.brandName} - ` : ""}{selectedSpec.name}{selectedSpec.isSourced === 1 ? " [选品池]" : ""}</p> : null}
            </label>
            <label className="block"><span className="text-[12px] font-bold text-white/70">少于几张算「快没了」（提醒你；开了自动进货就去进）</span><input aria-label="少于几张算快没了" type="number" min={0} value={form.lowStockThreshold} onChange={(event) => setForm({ ...form, lowStockThreshold: Math.max(0, Number(event.target.value) || 0) })} className="mt-2 w-full rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm text-white" /></label>
            <label className="block"><span className="text-[12px] font-bold text-white/70">自动进货每次进几张</span><input aria-label="自动进货每次进几张" type="number" min={1} value={form.restockQuantity} onChange={(event) => setForm({ ...form, restockQuantity: Math.max(1, Number(event.target.value) || 1) })} className="mt-2 w-full rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm text-white" /></label>
            <div className="flex items-center justify-between rounded-[14px] border border-white/10 bg-black/25 px-3.5 py-3 md:col-span-2"><div><p className="text-[12px] font-bold text-white/70">自动进货</p><p className="mt-0.5 text-[11px] text-white/40">卡密快没了的时候，自动从下面的货源平台买一批（花你在对方平台的余额）。只卖自己的卡密不用开</p></div><Switch checked={form.autoRestock === 1} onChange={(checked) => setForm({ ...form, autoRestock: checked ? 1 : 0 })} label="自动进货" /></div>
            <label className="block"><span className="text-[12px] font-bold text-white/70">货源平台</span><SupplierSelect label="货源平台" value={form.providerKey} sources={sources} currentName={form.id ? pools.find((pool) => pool.id === form.id)?.providerName : undefined} disabled={sourcesQ.isPending || sourcesQ.data?.ok === false} onChange={(key) => setForm({ ...form, providerKey: key, providerProductId: key === form.providerKey ? form.providerProductId : "" })} />{sourcesQ.data?.ok === false || sourcesQ.isError ? <span className="mt-2 block text-[11.5px] text-red-200">货源平台加载失败，请稍后再试。</span> : !sourcesQ.isPending && sources.length === 0 ? <span className="mt-2 block text-[11.5px] text-[#f3d98a]">还没有能用的货源平台：先到「进货 › 货源平台」接一个，点它的「开始用」，这里就能选。</span> : null}</label>
            <label className="block"><span className="text-[12px] font-bold text-white/70">对方的商品编号</span><ProductInput label="对方的商品编号" value={form.providerProductId} products={sourceProducts} listId="pool-form-products" onChange={(value) => setForm({ ...form, providerProductId: value })} /><span className="mt-2 block text-[11px] text-white/40">{sourceProducts.length > 0 ? "点输入框，从对方的商品里选；也可以直接填编号" : "可以直接填货源平台后台里的商品编号"}。</span></label>
            {sources.length === 0 ? <p className="text-[11.5px] text-white/50 md:col-span-2">还没接货源平台：先到「进货 › 货源平台」接一个、点「开始用」，这里才能选。只卖自己的卡密不用管。</p> : null}
          </div>
          {message ? <p role="status" className="mt-4 rounded-[14px] border border-white/10 bg-black/30 p-3 text-[12.5px] text-white/75">{message}</p> : null}
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" onClick={leavePoolForm} className="rounded-full border border-white/20 px-5 py-3 text-[13px] font-bold text-white/70">取消</button><button type="button" disabled={savePool.isPending} onClick={requestSavePool} className="rounded-full border-2 border-[#6d5510] px-6 py-3 text-[13px] font-black text-black disabled:opacity-50" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{savePool.isPending ? "正在保存…" : "保存卡密库存"}</button></div>
        </div>
        {rebindConfirmOpen ? <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="rebind-title"><div className="w-full max-w-sm rounded-[20px] border border-white/15 bg-[#17171b] p-5 shadow-2xl"><h2 id="rebind-title" className="font-display text-[19px] font-black">换成给另一个商品用？</h2><p className="mt-2 text-[12.5px] leading-relaxed text-white/60">现在给「{pools.find((pool) => pool.id === form.id)?.specName ?? "原商品"}」用，要换成给「{selectedSpec ? `${selectedSpec.brandName ? `${selectedSpec.brandName} · ` : ""}${selectedSpec.name}${selectedSpec.isSourced === 1 ? " [选品池]" : ""}` : "新商品"}」用。里面现有的卡密也会改成发给买新商品的顾客。</p><div className="mt-5 flex gap-2"><button type="button" onClick={() => setRebindConfirmOpen(false)} className="flex-1 rounded-full border border-white/20 py-3 text-[12.5px] font-bold">先不换</button><button type="button" disabled={savePool.isPending} onClick={() => savePool.mutate()} className="flex-1 rounded-full bg-[#c9a227] py-3 text-[12.5px] font-black text-black disabled:opacity-50">{savePool.isPending ? "正在保存…" : "确认换"}</button></div></div></div> : null}
      </section>
    );
  }

  if (!selectedPool) {
    return (
      <section>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between"><div><h1 className="font-display text-[26px] font-black">卡密库存</h1><p className="mt-1 text-[12.5px] text-white/50">每个自动发卡密的商品，在这里有一格。点「放卡密」贴进去，顾客付款后系统自动发，卖一张少一张。</p></div>{pools.length ? <button type="button" onClick={openCreate} className="shrink-0 rounded-full border border-white/20 px-4 py-2.5 text-[12.5px] font-bold text-white/75">手动加一格</button> : null}</div>
        {embedded ? null : <FlowSteps className="mt-4" name="卡密" steps={[
          { label: "先有一个商品", hint: "发货方式选「自动发卡密」", state: pools.length ? "done" : "on" },
          { label: "贴卡密", hint: "一行一张，重复的自动去掉", state: pools.length ? "you" : undefined },
          { label: "顾客付款后自动发出", hint: "卖一张少一张", state: "auto" },
          { label: "快卖完了提醒你", hint: "后台首页会标出来", state: "auto" },
        ]} legend />}
        {message ? <p role="status" className="mt-4 rounded-[14px] border border-white/10 bg-white/[0.04] p-3 text-[12.5px] text-white/75">{message}</p> : null}
        {poolsQ.isError || poolsQ.data?.ok === false ? <div className="mt-5 rounded-[20px] border border-red-400/30 bg-red-500/10 p-5"><p className="font-bold text-red-100">卡密库存加载失败</p><button type="button" onClick={() => poolsQ.refetch()} className="mt-3 rounded-full border border-red-200/30 px-4 py-2 text-[12px] font-bold">重新加载</button></div> : pools.length === 0 ? <div className="mt-5 rounded-[20px] border border-dashed border-white/20 bg-white/[0.03] p-8 text-center"><p className="font-display text-[18px] font-black">这里还是空的</p><p className="mt-2 text-[12.5px] leading-relaxed text-white/50">{embedded ? "先建一个卡密库存，然后就能放卡密。" : "先上架一个商品，发货方式选「自动发卡密」，这里就会自动出现它的一格，然后就能放卡密。"}</p><div className="mt-5 flex flex-wrap items-center justify-center gap-3">{embedded ? null : <button type="button" onClick={goNewProduct} className="rounded-full px-5 py-3 text-[13px] font-black text-black" style={{ background: GOLD }}>去上架商品</button>}<button type="button" onClick={openCreate} className={embedded ? "rounded-full px-5 py-3 text-[13px] font-black text-black" : "rounded-full border border-white/20 px-5 py-3 text-[13px] font-bold text-white/80"} style={embedded ? { background: GOLD } : undefined}>{embedded ? "建第一个卡密库存" : "商品已经有了，手动建一个"}</button></div></div> : <div className="mt-5 grid gap-4 lg:grid-cols-2">{pools.map((pool) => <article key={pool.id} className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4 md:p-5"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><h2 className="font-display truncate text-[18px] font-black">{pool.name}</h2>{pool.specId > 0 ? <p className="mt-2 inline-flex max-w-full rounded-[10px] px-2.5 py-1.5 text-[11.5px] font-black" style={{ background: "var(--adm-auto-soft, rgba(142,207,255,0.15))", color: "var(--adm-blue, #bfe3ff)" }}><span className="truncate">发给买这个的顾客：{plainSpecLabel(pool.specName)}</span></p> : <p className="mt-2 inline-flex rounded-[10px] border border-red-400/45 bg-red-500/15 px-2.5 py-1.5 text-[11.5px] font-black text-red-100">还没有对应的商品</p>}</div><span className={`flex-none rounded-full px-3 py-1 text-[11px] font-black ${pool.autoRestock === 1 ? "bg-emerald-400/15 text-emerald-200" : "bg-white/10 text-white/45"}`}>{pool.autoRestock === 1 ? "自动进货开着" : "自动进货没开"}</span></div><dl className="mt-4 grid grid-cols-2 gap-3 text-[12px]"><div><dt className="text-white/45">还剩（张）</dt><dd className="font-display mt-0.5 text-[24px] font-black" style={{ color: pool.availableCount < pool.lowStockThreshold ? "var(--adm-red, #ff9d9d)" : `var(--adm-gold-text, ${GOLD_HI})` }}>{pool.availableCount}</dd></div><div><dt className="text-white/45">{pool.autoRestock === 1 ? "自动进货" : "快没了的提醒"}</dt><dd className="mt-1 font-bold text-white/80">{pool.autoRestock === 1 ? `少于 ${pool.lowStockThreshold} 张时进 ${pool.restockQuantity} 张` : `少于 ${pool.lowStockThreshold} 张时提醒你`}</dd></div>{pool.autoRestock === 1 || pool.providerProductId ? <><div><dt className="text-white/45">货源平台</dt><dd className="mt-1 font-bold text-white/80">{pool.providerName}</dd></div><div><dt className="text-white/45">对方的商品编号</dt><dd className="mt-1 truncate font-bold text-white/80">{pool.providerProductId || "未填写"}</dd></div></> : null}</dl><button type="button" onClick={() => { setDetailId(pool.id); setPage(1); setStatusFilter("all"); setMessage(""); }} className="mt-5 w-full rounded-full border border-white/20 py-2.5 text-[13px] font-black text-white">放卡密、看卡密</button></article>)}</div>}
      </section>
    );
  }

  return (
    <section>
      <button type="button" onClick={() => { if (embedded) { onBack?.(); return; } setDetailId(null); setPreview([]); setMessage(""); }} className="text-[12.5px] font-bold text-white/60 underline">{embedded ? "返回商品设置" : "返回卡密库存列表"}</button>
      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div><h1 className="font-display text-[26px] font-black">{selectedPool.name}</h1><p className="mt-1 text-[12.5px] text-white/50">发给买「{plainSpecLabel(selectedPool.specName)}」的顾客 · 还剩 {selectedPool.availableCount} 张</p></div><button type="button" onClick={openEdit} className="rounded-full border border-white/20 px-4 py-2.5 text-[12.5px] font-bold text-white/80">改设置</button></div>
      {message ? <p role="status" className="mt-4 rounded-[14px] border border-white/10 bg-white/[0.04] p-3 text-[12.5px] leading-relaxed text-white/75">{message}</p> : null}

      <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(260px,0.75fr)]">
        <div className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4 md:p-5">
          <h2 className="font-display text-[17px] font-black" style={{ color: GOLD_HI }}>放卡密</h2>
          <div className="mt-4 grid grid-cols-3 gap-2" role="tablist" aria-label="怎么放">{(["batch", "single", "file"] as ImportMode[]).map((mode) => <button key={mode} type="button" role="tab" aria-selected={importMode === mode} onClick={() => { setImportMode(mode); setPreview([]); setMessage(""); }} className={`rounded-full px-2 py-2.5 text-[12px] font-black ${importMode === mode ? "bg-[#c9a227] text-black" : "bg-white/8 text-white/65"}`}>{mode === "single" ? "加一张" : mode === "batch" ? "一次贴很多" : "传文本文件"}</button>)}</div>

          {importMode === "single" ? <div className="mt-4 space-y-3"><label className="block"><span className="text-[12px] font-bold text-white/70">内容类型</span><select aria-label="内容类型" value={singleType} onChange={(event) => setSingleType(event.target.value as VoucherType)} className="mt-2 w-full rounded-[14px] border border-white/15 bg-[#17171b] px-3.5 py-3 text-sm text-white">{Object.entries(TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label className="block"><span className="text-[12px] font-bold text-white/70">{singleType === "account" ? "账号" : singleType === "long_text" ? "完整内容" : singleType === "link" ? "链接" : "卡密"}</span>{singleType === "long_text" ? <textarea aria-label="完整内容" rows={6} value={singleContent} onChange={(event) => setSingleContent(event.target.value)} className="mt-2 w-full resize-y rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm text-white" /> : <input aria-label={singleType === "account" ? "账号" : singleType === "link" ? "链接" : "卡密"} value={singleContent} onChange={(event) => setSingleContent(event.target.value)} className="mt-2 w-full rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm text-white" />}</label>{singleType === "account" ? <label className="block"><span className="text-[12px] font-bold text-white/70">密码</span><input aria-label="密码" value={singleSecondary} onChange={(event) => setSingleSecondary(event.target.value)} className="mt-2 w-full rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm text-white" /></label> : null}</div> : importMode === "batch" ? <div className="mt-4"><label className="block"><span className="text-[12px] font-bold text-white/70">一行放一张，直接粘贴</span><textarea aria-label="批量卡密内容" rows={8} value={batchText} onChange={(event) => setBatchText(event.target.value)} placeholder={"链接会识别为链接\nuser@example.com password123\nABCD-EFGH-IJKL"} className="mt-2 w-full resize-y rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm leading-relaxed text-white placeholder:text-white/25" /></label><p className="mt-2 text-[11.5px] leading-relaxed text-white/45">链接会自动认出来。账号和密码写在同一行，中间用空格或冒号隔开。别的一行就是一张卡密。</p></div> : <div className="mt-4 rounded-[16px] border border-dashed border-white/20 bg-black/20 p-5 text-center"><p className="text-[12.5px] font-bold text-white/70">选择一个 .txt 文本文件</p><p className="mt-1 text-[11.5px] text-white/40">文件里一行算一张，放进库存前还能一张一张检查、修改。</p><input ref={fileRef} aria-label="上传文本文件" type="file" accept=".txt,text/plain" onChange={(event) => void handleFile(event.target.files?.[0])} className="mt-4 block w-full text-[12px] text-white/60 file:mr-3 file:rounded-full file:border-0 file:bg-[#c9a227] file:px-4 file:py-2 file:font-black file:text-black" /></div>}
          {importMode !== "file" ? <button type="button" onClick={makePreview} className="mt-4 w-full rounded-full border border-white/20 py-3 text-[13px] font-black text-white">下一步：先看一眼</button> : null}
        </div>

        <div className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4 md:p-5"><h2 className="font-display text-[17px] font-black">自动进货</h2><p className="mt-1 text-[11.5px] leading-relaxed text-white/45">接了货源平台才用得上：卡密快没了，自动从对方买一批。只卖自己的卡密不用管这一块。</p>{selectedPool.doubt ? <RestockDoubtNote doubt={selectedPool.doubt} platform={selectedPool.providerName} className="mt-3 grid gap-2 rounded-[14px] border border-[#c9a227]/50 bg-[#c9a227]/10 p-3 text-[12px] leading-relaxed text-white/80" onDone={(m) => { setMessage(m.text); void refresh(); }} /> : null}<dl className="mt-4 space-y-3 text-[12px]"><div className="flex justify-between gap-4"><dt className="text-white/45">少于几张算快没了</dt><dd className="font-bold">{selectedPool.lowStockThreshold} 张</dd></div><div className="flex justify-between gap-4"><dt className="text-white/45">每次进几张</dt><dd className="font-bold">{selectedPool.restockQuantity} 张</dd></div><div className="flex justify-between gap-4"><dt className="text-white/45">自动进货</dt><dd className="font-bold">{selectedPool.autoRestock === 1 ? "开着" : "没开"}</dd></div><div className="flex justify-between gap-4"><dt className="text-white/45">货源平台</dt><dd className="font-bold">{selectedPool.providerName}</dd></div></dl><div className="mt-5 rounded-[14px] border border-white/10 bg-black/25 p-3"><p className="text-[12px] font-bold text-white/70">更换货源平台</p><SupplierSelect label="更换货源平台" value={quick.providerKey} sources={sources} currentName={sourceName(selectedPool.providerKey) ?? selectedPool.providerName} disabled={sourcesQ.isPending} onChange={(key) => setQuick({ ...quick, providerKey: key, providerProductId: key === selectedPool.providerKey ? selectedPool.providerProductId : "" })} /><ProductInput label="更换后的对方的商品编号" value={quick.providerProductId} products={quickProducts} listId="pool-quick-products" onChange={(value) => setQuick({ ...quick, providerProductId: value })} /><div className="mt-3 grid grid-cols-2 gap-2"><button type="button" disabled={checking || !quick.providerKey || !quick.providerProductId.trim()} onClick={() => void checkSupplier()} className="rounded-full border border-white/20 py-2.5 text-[12px] font-bold disabled:opacity-40">{checking ? "检查中…" : "检查货源平台"}</button><button type="button" disabled={saveQuickSupplier.isPending || (quick.providerKey === selectedPool.providerKey && quick.providerProductId.trim() === selectedPool.providerProductId)} onClick={() => saveQuickSupplier.mutate()} className="rounded-full bg-[#c9a227] py-2.5 text-[12px] font-black text-black disabled:opacity-40">{saveQuickSupplier.isPending ? "保存中…" : "保存货源平台"}</button></div><p className="mt-2 text-[11px] text-white/40">「检查货源平台」只查库存，不下单、不花钱。</p></div><div className="mt-5 space-y-2"><button type="button" disabled={restockAction != null} onClick={() => void runRestock("process")} className="w-full rounded-full border border-white/20 py-3 text-[12.5px] font-black disabled:cursor-wait disabled:opacity-50">{restockAction === "process" ? "检查中…" : "手动补货检查"}</button><button type="button" disabled={restockAction != null} onClick={() => void runRestock("trigger")} className="w-full rounded-full border-2 border-[#6d5510] py-3 text-[12.5px] font-black text-black disabled:cursor-wait disabled:opacity-50" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{restockAction === "trigger" ? "执行中…" : "立即执行补货"}</button></div></div>
      </div>

      {preview.length > 0 ? <div className="mt-4 rounded-[20px] border border-[#c9a227]/40 bg-[#c9a227]/[0.06] p-4 md:p-5"><div className="flex items-center justify-between gap-3"><div><h2 className="font-display text-[17px] font-black" style={{ color: GOLD_HI }}>先看一眼，对了再放进库存</h2><p className="mt-1 text-[11.5px] text-white/50">共 {preview.length} 张。认错了的可以改，也可以删掉。</p></div><button type="button" disabled={importCodes.isPending} onClick={confirmImport} className="flex-none rounded-full bg-[#c9a227] px-4 py-2.5 text-[12px] font-black text-black disabled:opacity-50">{importCodes.isPending ? "正在放…" : "放进库存"}</button></div><div className="mt-4 space-y-2">{preview.map((item, index) => <div key={item.localId} className="grid gap-2 rounded-[14px] border border-white/10 bg-black/25 p-3 sm:grid-cols-[120px_minmax(0,1fr)_auto]"><select aria-label={`第 ${index + 1} 条内容类型`} value={item.contentType} onChange={(event) => setPreview((current) => current.map((row) => row.localId === item.localId ? { ...row, contentType: event.target.value as VoucherType } : row))} className="rounded-[12px] border border-white/15 bg-[#17171b] px-3 py-2.5 text-[12px] text-white">{Object.entries(TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><div className="min-w-0 space-y-2"><input aria-label={`第 ${index + 1} 条主要内容`} value={item.content} onChange={(event) => setPreview((current) => current.map((row) => row.localId === item.localId ? { ...row, content: event.target.value } : row))} className="w-full rounded-[12px] border border-white/10 bg-black/30 px-3 py-2.5 text-[12px] text-white" />{item.contentType === "account" ? <input aria-label={`第 ${index + 1} 条密码`} value={item.secondaryContent} onChange={(event) => setPreview((current) => current.map((row) => row.localId === item.localId ? { ...row, secondaryContent: event.target.value } : row))} placeholder="密码" className="w-full rounded-[12px] border border-white/10 bg-black/30 px-3 py-2.5 text-[12px] text-white" /> : null}</div><button type="button" aria-label={`删除第 ${index + 1} 条预览`} onClick={() => setPreview((current) => current.filter((row) => row.localId !== item.localId))} className="rounded-full border border-red-300/20 px-3 py-2 text-[11.5px] font-bold text-red-200">删除</button></div>)}</div></div> : null}

      <div className="mt-5 rounded-[20px] border border-white/10 bg-white/[0.04] p-4 md:p-5"><div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between"><div><h2 className="font-display text-[17px] font-black">这里面的卡密</h2><p className="mt-1 text-[11.5px] text-white/45">共 {codesQ.data?.total ?? 0} 张</p></div><label className="block"><span className="sr-only">卡密状态筛选</span><select aria-label="卡密状态筛选" value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value as "all" | "available" | "used"); setPage(1); }} className="w-full rounded-full border border-white/15 bg-[#17171b] px-4 py-2.5 text-[12px] text-white sm:w-auto"><option value="all">全部</option><option value="available">还没卖</option><option value="used">已发给顾客</option></select></label></div>
        {codesQ.isPending ? <p className="mt-5 text-[12.5px] text-white/50">正在加载卡密…</p> : (codesQ.data?.codes ?? []).length === 0 ? <div className="mt-5 rounded-[14px] border border-dashed border-white/15 p-6 text-center text-[12.5px] text-white/45">这个筛选条件下还没有卡密。</div> : <div className="mt-4 space-y-2">{(codesQ.data?.codes ?? []).map((code) => <article key={code.id} className="rounded-[14px] border border-white/10 bg-black/25 p-3"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="rounded-full bg-white/10 px-2.5 py-1 text-[10.5px] font-black text-white/65">{TYPE_LABEL[code.contentType as VoucherType] ?? code.contentType}</span><span className={`rounded-full px-2.5 py-1 text-[10.5px] font-black ${code.status === "available" ? "bg-emerald-400/15 text-emerald-200" : "bg-white/10 text-white/45"}`}>{code.status === "available" ? "还没卖" : code.status === "refunded" ? "已退款收回" : "已发给顾客"}</span></div><p className="mt-2 break-all text-[12.5px] font-semibold leading-relaxed text-white/85">{code.content}</p>{code.contentType === "account" ? <p className="mt-1 break-all text-[12px] text-white/55">密码：{code.secondaryContent}</p> : null}{code.orderId ? <p className="mt-1 text-[11px] text-white/35">发给订单：{code.orderId}</p> : null}</div>{code.status === "available" ? <button type="button" onClick={() => setDeleteId(code.id)} className="flex-none rounded-full border border-red-300/20 px-3 py-2 text-[11.5px] font-bold text-red-200">删除</button> : code.status === "refunded" ? <button type="button" disabled={restoreCode.isPending} onClick={async () => { if (await confirmBox("这张卡密来自已退款的订单，顾客当时已经能看到它。确认它没被用过、要重新上架吗？")) restoreCode.mutate(code.id); }} className="flex-none rounded-full border border-white/20 px-3 py-2 text-[11.5px] font-bold text-white/80">重新上架</button> : null}</div></article>)}</div>}
        <div className="mt-4 flex items-center justify-between"><button type="button" disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))} className="rounded-full border border-white/15 px-4 py-2 text-[12px] font-bold disabled:opacity-30">上一页</button><p className="text-[11.5px] text-white/45">第 {page} / {totalPages} 页</p><button type="button" disabled={page >= totalPages} onClick={() => setPage((current) => Math.min(totalPages, current + 1))} className="rounded-full border border-white/15 px-4 py-2 text-[12px] font-bold disabled:opacity-30">下一页</button></div>
      </div>

      {deleteId != null ? <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="delete-code-title"><div className="w-full max-w-sm rounded-[20px] border border-white/15 bg-[#17171b] p-5 shadow-2xl"><h2 id="delete-code-title" className="font-display text-[19px] font-black">确认删除这张卡密？</h2><p className="mt-2 text-[12.5px] leading-relaxed text-white/55">删除后不能恢复。已经发给顾客的卡密不会出现删除按钮。</p><div className="mt-5 flex gap-2"><button type="button" onClick={() => setDeleteId(null)} className="flex-1 rounded-full border border-white/20 py-3 text-[12.5px] font-bold">取消</button><button type="button" disabled={deleteCode.isPending} onClick={() => deleteCode.mutate(deleteId)} className="flex-1 rounded-full bg-red-500 py-3 text-[12.5px] font-black text-white disabled:opacity-50">确认删除</button></div></div></div> : null}
    </section>
  );
}
