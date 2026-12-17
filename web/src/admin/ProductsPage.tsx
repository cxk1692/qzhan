// 商品（后台重整第 4 步，2026-11-02；交接清单「一页上架商品」）：商品列表是卡片，上架一个商品只要一页——名称、分类、规格和价格、
// 怎么发货、粘贴卡密、顾客怎么付、购买须知，不常用的收进「更多设置」。保存时照旧调现有的动作（建分类、adminUpsertBrand、
// 每个规格 adminSaveSpec、自动发卡密的规格建好卡密库存再 adminImportVoucherCodes），所以服务端的每条规则（轻量版限制、禁售词下架、权限）照样管用。
// 界面上的「商品」= brand，「规格」= spec；参数怎么拼在 productPayload.ts（服务端测试也用它）。
// 2026-12-09：上架按 ①②③ 从上往下填。
// ① 只卖一种的商品只填商品名和价格（规格名保存时用「标准款」），想卖几种点「再加一种」才出现规格表；② 东西怎么给顾客，每种带一条小流程；
// ③ 跟着 ② 变：放卡密 / 你要做的事 / 顾客要填什么 / 从哪个平台买。图片、分类、顾客怎么付、购买须知收进「更多设置」。页顶一条四步流程图，
// 右边是词表和顾客看到的样子。保存照旧走上面那些动作，一条规则没动；首页路线图、进货指南带着 NEW_PRODUCT_INTENT 过来时直接打开「上架新商品」。
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { BrandCoverUpload } from "../BrandCover";
import { isHostedShop } from "../brand";
import { COLLECT_PRESETS, DEFAULT_SPEC_NAME, buildSpecSave, collectFieldsOf, deliveryOf, keepForm, pastedCodes, putCodes, rowsToSave, type CodeCalls, type CollectField, type Delivery, type LoadedSpec, type SpecRow } from "./productPayload";
import { NEW_PRODUCT_INTENT } from "./road";
import { SupplyProductSelect, useSupplyBindings } from "./SupplyBind";
import { Badge, Button, ChoiceCards, FlowLegend, FlowSteps, MiniFlow, MoreSettings, NumSection, PageLead, Panel, RadioCards, Skeleton, Toggle, WordList, goAdmin, type FlowStep } from "./ui";

const plain = (reason: string) => reason.replace(/^[a-z_]+:\s*/, "");
const yuan = (n: number) => `¥${n.toLocaleString("en-US")}`;

/** supplyProduct: the 货源平台's product this spec gets (卡密快没了自动进货, or 每单从货源平台买); "" = none */
type Row = SpecRow & { codes: string; showCodes: boolean; available: number; mode: string; supplyProduct: string };
/** how a spec uses a 货源平台 now (adminSupplyBindings) */
type SupplyNow = { instanceKey: string; mode: "pool" | "order"; productId: string; autoRestock: boolean; lowStockThreshold: number; restockQuantity: number };
type PayMode = "shop" | "custom" | "keep";
type Editor = {
  brandId: number; name: string; subtitle: string; categoryId: number; newCategory: string;
  rows: Row[]; delivery: Delivery; collect: CollectField[]; newField: string; payMode: PayMode; payIds: number[];
  mustRead: string; mustReadAck: boolean; maxPerOrder: number; lowStock: number; upstreamCode: string;
  loaded: Record<number, LoadedSpec>;
  /** 货源平台 (2026-11-10): the platform for 卡密快没了自动进货 (delivery codes) or 每单从货源平台买 (delivery supply); "" = none.
   *  supplyBelow / supplyQty: 少于几张时进几张. bindings: what each saved spec has now, so 保存 changes only what changed */
  supplyKey: string; supplyBelow: number; supplyQty: number; bindings: Record<number, SupplyNow | null>;
  /** the specs had different payment methods when opened: 「保持现在的设置」 stays on offer */
  mixedPay: boolean;
  /** several kinds: the 规格 table shows. false = one name and one price, the single spec is called DEFAULT_SPEC_NAME */
  multi: boolean;
};
const blankRow = (): Row => ({ name: "", priceYuan: 0, isSellable: true, codes: "", showCodes: true, available: 0, mode: "new", supplyProduct: "" });

async function loadSpec(id: number): Promise<LoadedSpec | null> {
  const r = await api.adminGetSpec({ specId: id });
  if (!r.ok || !r.spec) return null;
  const s = r.spec;
  return {
    spec: { id: s.id, brandId: s.brandId, name: s.name, description: s.description, intro: s.intro, mustRead: s.mustRead, priceYuan: s.priceYuan, inventoryMode: s.inventoryMode, inventoryQty: s.inventoryQty, lowStockThreshold: s.lowStockThreshold,
      usdtRule: s.usdtRule, fixedRate: s.fixedRate ?? null, isSellable: s.isSellable, isFeatured: s.isFeatured, sortOrder: s.sortOrder, upstreamCode: s.upstreamCode ?? "", mustReadAck: s.mustReadAck ?? 0, commissionStream: s.commissionStream ?? "goods", maxPerOrder: s.maxPerOrder ?? 10, allowCardAddOn: s.allowCardAddOn ?? 0 },
    paymentMethodIds: r.paymentMethodIds ?? [], fulfillmentMethodIds: r.fulfillmentMethodIds ?? [], automationFlowIds: r.automationFlowIds ?? [],
  };
}
const sameSet = (a: number[], b: number[]) => a.length === b.length && a.every((x) => b.includes(x));

// 轻量版能用的收款方式（和服务端 core/plan.ts LITE_PAYMENT_KEYS 一样；老的轻量版 BBpay 要买了加购）
const LITE_PAY = new Set(["usdt", "alipay", "wechat"]);

export function ProductsPage({ lite, bbpayOn, collectOn, onOpenLegacy, guided }: { guided?: boolean; lite: boolean; bbpayOn: boolean; collectOn: boolean; onOpenLegacy: () => void }) {
  const qc = useQueryClient();
  const cats = useQuery({ queryKey: ["admin-categories"], queryFn: () => api.adminListCategories({}) });
  const brands = useQuery({ queryKey: ["admin-brands"], queryFn: () => api.adminListBrands({}) });
  const specs = useQuery({ queryKey: ["admin-specs-all"], queryFn: () => api.adminListSpecs({}) });
  const store = useQuery({ enabled: !guided, queryKey: ["storefront-covers"], queryFn: () => api.getStorefront({}) });
  const fms = useQuery({ queryKey: ["admin-fulfillment-methods"], queryFn: () => api.adminListFulfillmentMethods({}) });
  const pms = useQuery({ queryKey: ["admin-payment-methods"], queryFn: () => api.adminListPaymentMethods({}) });
  const [tab, setTab] = useState(0);
  const [ed, setEd] = useState<Editor | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // the two folds of the editor: 「更多设置」 and 「卡密快没了自动进货」 (open when the product already uses a 货源平台 that way)
  const [moreOpen, setMoreOpen] = useState(false);
  const [restockOpen, setRestockOpen] = useState(false);
  // 货源平台: the started ones can feed a product (one platform per product; the 货源平台 page changes the same settings)
  const supply = useSupplyBindings(!guided);
  const platforms = supply.data?.ok ? supply.data.platforms : [];
  const readyPlatforms = platforms.filter((p) => p.ready);
  const usdtRate = supply.data?.usdtRate ?? 7;

  const autoId = fms.data?.methods?.find((m) => m.name === "自动发卡密")?.id ?? 0;
  const manualId = fms.data?.methods?.find((m) => m.name === "人工发货")?.id ?? 0;
  // 顾客填账号发货 (功能挂件 collect_fields): library methods the customer fills in. Without the widget such a product stays 「保持现在的设置」
  const collectMethods = useMemo(() => collectOn ? (fms.data?.methods ?? []).flatMap((m) => { const fields = collectFieldsOf(m); return fields ? [{ id: m.id, fields }] : []; }) : [], [fms.data, collectOn]);
  const collectIds = collectMethods.map((m) => m.id);
  // 每单从货源平台买: the 发货方式 of the specs bound that way (read from the bindings, so a method the 货源 page just made counts too)
  const supplyIdsOf = (bindings: Record<number, SupplyNow | null>, loaded: Record<number, LoadedSpec>) =>
    Object.entries(bindings).flatMap(([id, b]) => (b?.mode === "order" ? loaded[Number(id)]?.fulfillmentMethodIds ?? [] : []));
  const activePays = useMemo(() => (pms.data?.methods ?? []).filter((m) => m.isActive === 1 && (!guided || m.ready) && (!lite || LITE_PAY.has(m.methodKey) || (m.methodKey === "bbpay" && bbpayOn))), [pms.data, lite, bbpayOn, guided]);
  const covers = useMemo(() => new Map((store.data?.brands ?? []).map((b) => [b.id, b.coverUrl || ""] as const)), [store.data]);
  const allSpecs = specs.data?.specs ?? [];
  const refresh = () => { for (const k of ["admin-categories", "admin-brands", "admin-specs-all", "storefront-covers", "storefront", "admin-brief"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const codeCalls: CodeCalls = { createPool: (a) => api.adminCreateVoucherPool(a), importCodes: (a) => api.adminImportVoucherCodes(a) };

  // 列表上的「在卖」开关：这个商品的每个规格一起上架 / 下架，别的设置原样保存
  const setOnSale = async (brandId: number, next: boolean) => {
    setBusy(next ? "正在上架…" : "正在下架…"); setMsg(null);
    try {
      for (const [i, s] of allSpecs.filter((x) => x.brandId === brandId).entries()) {
        const l = await loadSpec(s.id);
        if (!l) throw new Error(`规格「${s.name}」读不到`);
        const r = await api.adminSaveSpec(buildSpecSave({ id: s.id, name: l.spec.name, priceYuan: l.spec.priceYuan, isSellable: next }, keepForm(l), l, i));
        if (!r.ok) throw new Error(`规格「${s.name}」没改成：${plain(r.reason)}`);
      }
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      refresh(); setBusy("");
    }
  };

  const openNew = () => {
    setMsg(null); setMoreOpen(false); setRestockOpen(false);
    const category = guided ? cats.data?.categories?.find(c => c.isActive) : cats.data?.categories?.[0];
    setEd({ brandId: 0, name: "", subtitle: "", categoryId: category?.id ?? 0, newCategory: guided && !category ? "全部商品" : "", rows: [blankRow()], delivery: "codes", collect: [], newField: "", payMode: "shop", payIds: activePays.map((m) => m.id),
      mustRead: "", mustReadAck: false, maxPerOrder: 10, lowStock: 3, upstreamCode: "", loaded: {}, mixedPay: false, multi: false, supplyKey: "", supplyBelow: 10, supplyQty: 30, bindings: {} });
  };
  const openEdit = async (brandId: number) => {
    const b = brands.data?.brands?.find((x) => x.id === brandId);
    if (!b) return;
    setBusy("正在打开…"); setMsg(null);
    const mine = allSpecs.filter((s) => s.brandId === brandId);
    const loaded: Record<number, LoadedSpec> = {};
    for (const s of mine) { const l = await loadSpec(s.id); if (l) loaded[s.id] = l; }
    // read fresh: 保存 compares against it
    const bnd = await qc.fetchQuery({ queryKey: ["admin-supply-bindings"], queryFn: () => api.adminSupplyBindings({}), staleTime: 0 }).catch(() => null);
    const bindings: Record<number, SupplyNow | null> = {};
    for (const s of mine) bindings[s.id] = bnd?.ok ? bnd.specs.find((x) => x.specId === s.id)?.binding ?? null : null;
    const firstBound = mine.map((s) => bindings[s.id]).find((x) => !!x) ?? null;
    setMoreOpen(false); setRestockOpen(firstBound?.mode === "pool");
    const sIds = supplyIdsOf(bindings, loaded);
    const first = mine.length ? loaded[mine[0]!.id] ?? null : null;
    const deliveries = new Set(Object.values(loaded).map((l) => deliveryOf(l, autoId, manualId, collectIds, sIds)));
    const firstMethod = first?.fulfillmentMethodIds[0];
    const payments = Object.values(loaded).map((l) => l.paymentMethodIds);
    const activeIds = activePays.map((m) => m.id);
    const payMode: PayMode = !payments.length ? "shop" : payments.every((p) => sameSet(p, activeIds)) ? "shop" : payments.every((p) => sameSet(p, payments[0]!)) ? "custom" : "keep";
    setEd({
      brandId, name: b.name, subtitle: b.subtitle ?? "", categoryId: b.categoryId ?? (cats.data?.categories?.[0]?.id ?? 0), newCategory: "",
      rows: mine.map((s) => ({ id: s.id, name: s.name, priceYuan: s.priceYuan, isSellable: s.isSellable === 1, codes: "", showCodes: false, available: s.availableCodes, mode: s.inventoryMode, supplyProduct: bindings[s.id]?.productId ?? "" })),
      delivery: deliveries.size === 1 ? [...deliveries][0]! : "keep",
      collect: deliveries.size === 1 && deliveries.has("collect") ? collectMethods.find((m) => m.id === firstMethod)?.fields ?? [] : [], newField: "", payMode, payIds: payMode === "custom" ? payments[0]! : activeIds,
      mustRead: first?.spec.mustRead ?? "", mustReadAck: (first?.spec.mustReadAck ?? 0) === 1, maxPerOrder: first?.spec.maxPerOrder ?? 10,
      lowStock: first?.spec.lowStockThreshold ?? 3, upstreamCode: deliveries.has("supply") ? "" : first?.spec.upstreamCode ?? "", loaded, mixedPay: payMode === "keep",
      // a product whose only spec still has the default name keeps the one-name-one-price form; any other opens with its 规格 table
      multi: !(mine.length === 1 && mine[0]!.name.trim() === DEFAULT_SPEC_NAME),
      supplyKey: firstBound?.instanceKey ?? "", supplyBelow: firstBound?.lowStockThreshold ?? 10, supplyQty: firstBound?.restockQuantity ?? 30, bindings,
    });
    setBusy("");
  };

  const save = async () => {
    if (!ed) return;
    if (!ed.name.trim()) { setMsg({ ok: false, text: "先写商品名" }); return; }
    const ready = rowsToSave(ed.rows, !ed.multi);
    if (ready.problem) { setMsg({ ok: false, text: ready.problem }); return; }
    const rows = ready.rows;
    if (ed.payMode === "custom" && !ed.payIds.length) { setMsg({ ok: false, text: "至少选一种收款方式" }); return; }
    if (ed.delivery === "collect" && !ed.collect.length) { setMsg({ ok: false, text: "至少选一项要顾客填的账号" }); return; }
    if (ed.delivery === "supply") {
      if (!ed.supplyKey) { setMsg({ ok: false, text: "选一个货源平台" }); return; }
      const miss = rows.find((r) => !r.supplyProduct.trim());
      if (miss) { setMsg({ ok: false, text: `规格「${miss.name}」还没选对方的哪个商品` }); return; }
      const left = rows.find((r) => r.id && r.mode === "pool" && r.available > 0);
      if (left) { setMsg({ ok: false, text: `规格「${left.name}」的卡密库存里还有 ${left.available} 张：先卖完再改成每单从平台买；或者选「自动发卡密」，打开「卡密快没了自动进货」` }); return; }
    }
    // 货源平台 per spec: undefined = leave it as it is (保持现在的设置); null = no platform
    const wantOf = (r: Row): { key: string; mode: "pool" | "order"; productId: string } | null | undefined =>
      ed.delivery === "keep" ? undefined
      : ed.delivery === "supply" ? { key: ed.supplyKey, mode: "order", productId: r.supplyProduct.trim() }
      : ed.delivery === "codes" && ed.supplyKey && r.supplyProduct.trim() ? { key: ed.supplyKey, mode: "pool", productId: r.supplyProduct.trim() }
      : null;
    setBusy("正在保存…"); setMsg(null);
    // what is already saved stays known even when a later step fails, so pressing 保存 again makes no second 商品 or 分类
    let categoryId = ed.categoryId, newCategory = ed.newCategory.trim(), brandId = ed.brandId;
    const saved: Row[] = [];
    const loaded = { ...ed.loaded };
    const bindings = { ...ed.bindings };
    let imported = 0, skipped = 0, buying = 0;
    try {
      if (newCategory) {
        const c = await api.adminUpsertCategory({ name: newCategory, icon: "", description: "", sortOrder: 0, isActive: 1, showEmpty: 0 });
        if (!c.ok) throw new Error(`分类没建成：${plain(c.reason)}`);
        categoryId = c.categoryId; newCategory = "";
      }
      if (!categoryId) throw new Error("先选一个分类");
      const old = brands.data?.brands?.find((x) => x.id === brandId);
      const b = await api.adminUpsertBrand({ ...(brandId ? { id: brandId } : {}), name: ed.name.trim(), subtitle: ed.subtitle.trim(), description: old?.description ?? "", accent: old?.accent ?? "gold", isFeatured: old?.isFeatured ?? 0, sortOrder: old?.sortOrder ?? 0, categoryId });
      if (!b.ok) throw new Error(`商品没保存：${plain(b.reason)}`);
      brandId = b.brandId || brandId;
      let collectMethodId = 0;
      if (ed.delivery === "collect") {
        const c = await api.adminSaveCollectMethod({ fields: ed.collect });
        if (!c.ok) throw new Error(`要顾客填的账号没保存：${plain(c.reason)}`);
        collectMethodId = c.methodId;
      }
      const form = { brandId, delivery: ed.delivery, autoMethodId: autoId, manualMethodId: manualId, collectMethodId, paymentMethodIds: ed.payMode === "keep" ? null : ed.payMode === "shop" ? activePays.map((m) => m.id) : ed.payIds,
        mustRead: ed.mustRead, mustReadAck: ed.mustReadAck, maxPerOrder: ed.maxPerOrder, lowStockThreshold: ed.lowStock, upstreamCode: ed.upstreamCode.trim() };
      for (const [i, row] of rows.entries()) {
        // an existing spec is saved only with what it has now (the fields this page does not show go back unchanged)
        if (row.id && !loaded[row.id]) throw new Error(`规格「${row.name}」现在的设置没读到，刷新页面再试`);
        const want = wantOf(row);
        const cur = row.id ? bindings[row.id] ?? null : null;
        // a platform it stops using (or uses another way) lets go first; the spec is then saved the way this page shows it
        if (want !== undefined && cur && row.id && (!want || want.key !== cur.instanceKey || want.mode !== cur.mode)) {
          const off = await api.adminSupplyBind({ key: cur.instanceKey, specId: row.id, mode: "off" });
          if (!off.ok) throw new Error(`规格「${row.name}」没能停掉从货源平台进货：${plain(off.reason)}`);
          bindings[row.id] = null;
          const fresh = await loadSpec(row.id);
          if (fresh) loaded[row.id] = fresh;
        }
        const r = await api.adminSaveSpec(buildSpecSave(row, form, row.id ? loaded[row.id]! : null, i));
        if (!r.ok) throw new Error(`规格「${row.name}」没保存：${plain(r.reason)}`);
        const specId = r.specId || row.id!;
        const willPool = ed.delivery === "codes" || (ed.delivery === "keep" && row.mode === "pool");
        saved.push({ ...row, id: specId, mode: willPool ? "pool" : row.mode });
        const fresh = await loadSpec(specId);
        if (fresh) loaded[specId] = fresh;
        if (willPool) {
          const list = pastedCodes(row.codes);
          // 只卖一种的商品：卡密库存就叫商品名（不带「标准款」）
          const imp = await putCodes(codeCalls, specId, row.name.trim() === DEFAULT_SPEC_NAME ? ed.name.trim() : `${ed.name.trim()} · ${row.name.trim()}`, ed.lowStock, list.codes);
          saved[saved.length - 1] = { ...saved[saved.length - 1]!, available: row.available + imp.imported, ...(imp.ok ? { codes: "", showCodes: false } : {}) };
          if (!imp.ok) throw new Error(`规格「${row.name}」的卡密没放进去${imp.imported ? `（已放 ${imp.imported} 张）` : ""}：${plain(imp.reason)}`);
          imported += imp.imported; skipped += imp.skipped + list.duplicates;
        }
        const now = bindings[specId] ?? null;
        if (want && (!now || now.productId !== want.productId || (want.mode === "pool" && (!now.autoRestock || now.lowStockThreshold !== ed.supplyBelow || now.restockQuantity !== ed.supplyQty)))) {
          const bound = await api.adminSupplyBind({ key: want.key, specId, mode: want.mode, productId: want.productId, lowStockThreshold: ed.supplyBelow, restockQuantity: ed.supplyQty });
          if (!bound.ok) throw new Error(`规格「${row.name}」没接上货源平台：${plain(bound.reason)}`);
          bindings[specId] = { instanceKey: want.key, mode: want.mode, productId: want.productId, autoRestock: want.mode === "pool", lowStockThreshold: ed.supplyBelow, restockQuantity: ed.supplyQty };
          if (bound.queued) buying++;
          const fresh = await loadSpec(specId);
          if (fresh) loaded[specId] = fresh;
          saved[saved.length - 1] = { ...saved[saved.length - 1]!, mode: want.mode === "pool" ? "pool" : "unlimited" };
        }
      }
      void qc.invalidateQueries({ queryKey: ["admin-supply-bindings"] });
      void qc.invalidateQueries({ queryKey: ["admin-voucher-pools"] });
      void qc.invalidateQueries({ queryKey: ["admin-fulfillment-methods"] });
      setMsg({ ok: true, text: `已保存${imported ? `，放进卡密 ${imported} 张` : ""}${skipped ? `（${skipped} 张重复的没放）` : ""}${buying ? `。卡密不够的 ${buying} 个规格几分钟内会自动从货源平台进一批` : ""}。顾客马上就能在店里看到。` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      refresh();
      setEd({ ...ed, brandId, categoryId, newCategory, loaded, bindings, rows: [...saved, ...rows.slice(saved.length)] });
      setBusy("");
    }
  };

  // 首页路线图、进货指南的「去上架」：一进来就是「上架新商品」（等分类和收款方式读到，默认值才对）
  const loadedAll = !cats.isPending && !brands.isPending && !specs.isPending && !pms.isPending;
  useEffect(() => {
    if (!loadedAll) return;
    if (guided) { openNew(); return; }
    let want = false;
    try { want = window.sessionStorage.getItem(NEW_PRODUCT_INTENT) === "1"; if (want) window.sessionStorage.removeItem(NEW_PRODUCT_INTENT); } catch { /* private window */ }
    if (want) openNew();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedAll]);

  if (cats.isPending || brands.isPending || specs.isPending) return <Panel><Skeleton lines={5} tall /></Panel>;

  if (guided && (!loadedAll || fms.isPending)) return <Skeleton lines={3} />;
  if (guided && (!cats.data?.ok || !pms.data?.ok || !fms.data?.ok || !brands.data?.ok || !specs.data?.ok)) return <p role="alert">商品资料没读到，请刷新后再试。</p>;
  if (guided && !ed) return <Skeleton lines={3} />;

  // ---- 编辑一个商品 ----
  if (ed) {
    const setRow = (i: number, patch: Partial<Row>) => setEd({ ...ed, rows: ed.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
    const pooled = (r: Row) => ed.delivery === "codes" || (ed.delivery === "keep" && r.mode === "pool");
    const supplyIds = supplyIdsOf(ed.bindings, ed.loaded);
    const hasKeep = Object.values(ed.loaded).some((l) => deliveryOf(l, autoId, manualId, collectIds, supplyIds) === "keep");
    // the platform picked here, or the one the product uses now (it may have been stopped since)
    const supplyChoices = [...readyPlatforms, ...platforms.filter((p) => !p.ready && p.key === ed.supplyKey)];
    const supplyOn = !!ed.supplyKey && (ed.delivery === "supply" || ed.delivery === "codes");
    const supplyPlatform = platforms.find((p) => p.key === ed.supplyKey);
    const hasField = (label: string) => ed.collect.some((f) => f.label === label);
    const setField = (i: number, patch: Partial<CollectField>) => setEd({ ...ed, collect: ed.collect.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
    const addCustom = () => {
      const label = ed.newField.trim();
      if (!label) return;
      setEd({ ...ed, newField: "", collect: hasField(label) ? ed.collect : [...ed.collect, { label, required: true, placeholder: "", secret: false }] });
    };
    const back = () => { setEd(null); setMsg(null); };
    // 只卖一种：一个商品名、一个价格。几种：规格表
    const simple = !ed.multi && ed.rows.length === 1;
    // 发货或收款是单独配的：新规格只能在旧版编辑器里加
    const locked = ed.delivery === "keep" || ed.payMode === "keep";
    const rowName = (r: Row, i: number) => r.name.trim() || `第 ${i + 1} 种`;
    const named = (r: Row) => simple || !!r.name.trim();
    const pooledRows = ed.rows.map((r, i) => ({ r, i })).filter((x) => pooled(x.r));
    const pastedOf = (r: Row) => (r.codes.trim() ? pastedCodes(r.codes).codes.length : 0);
    const codesTotal = pooledRows.reduce((a, x) => a + x.r.available + pastedOf(x.r), 0);
    const catList = cats.data?.categories ?? [];
    const first = ed.rows[0]!;
    const uneven = (n: number) => Number.isFinite(n) && n > 0 && Math.round(n) !== n;

    // 页顶四步：现在在哪一步
    const s1 = !!ed.name.trim() && ed.rows.some((r) => Math.round(r.priceYuan) > 0 && named(r));
    const s3 = ed.delivery === "codes" ? codesTotal > 0
      : ed.delivery === "collect" ? ed.collect.length > 0
      : ed.delivery === "supply" ? !!ed.supplyKey && ed.rows.filter(named).every((r) => !!r.supplyProduct.trim())
      : true;
    const savedNow = !!ed.brandId && msg?.ok === true;
    const third: FlowStep = ed.delivery === "codes" ? { label: "放卡密", hint: "一行一张" }
      : ed.delivery === "manual" ? { label: "不用放卡密", hint: "付款后你来发" }
      : ed.delivery === "collect" ? { label: "选顾客要填什么", hint: "比如账号、邮箱" }
      : ed.delivery === "supply" ? { label: "选对方的商品", hint: "付款后自动去买" }
      : { label: "发货保持原样" };
    const steps: FlowStep[] = [
      { label: "写名字和价格", state: s1 ? "done" : "on" },
      { label: "选怎么发货", hint: "不会选就用「自动发卡密」", state: s1 ? "done" : undefined },
      { ...third, state: !s1 ? undefined : s3 ? "done" : "on" },
      { label: ed.brandId ? "保存" : "保存并上架", hint: "顾客马上能买", state: savedNow ? "done" : s1 && s3 ? "on" : undefined },
    ];

    const categoryField = (
      <label className="adm-field"><span>分类</span>
        <select className="adm-input" value={ed.newCategory ? "new" : String(ed.categoryId)} onChange={(e) => setEd({ ...ed, categoryId: e.target.value === "new" ? ed.categoryId : Number(e.target.value), newCategory: e.target.value === "new" ? "新分类" : "" })}>
          {catList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          <option value="new">＋ 新建分类…</option>
        </select>
        {ed.newCategory ? <input className="adm-input" value={ed.newCategory} onChange={(e) => setEd({ ...ed, newCategory: e.target.value })} placeholder="新分类的名字" /> : null}
      </label>
    );
    const codeArea = (r: Row, i: number) => (
      <div className="adm-prod-codes">
        <textarea className="adm-input" rows={simple ? 6 : 4} aria-label={`${simple ? "这个商品" : rowName(r, i)}的卡密`} value={r.codes} onChange={(e) => setRow(i, { codes: e.target.value })} placeholder={"一行一张，直接粘贴\n例如：\nABCD-1234-EFGH\nWXYZ-5678-IJKL"} />
        {r.codes.trim() ? (() => { const p = pastedCodes(r.codes); return <p className="adm-prod-hint">{p.longText ? "这是一整段文字，算 1 张，会原样发给顾客。一行一张的话，每行只放一个卡密（或「账号 密码」）。" : `识别到 ${p.codes.length} 张${p.duplicates ? `，有 ${p.duplicates} 张重复，只放一次` : "，没有重复"}。保存时放进库存，卖一张少一张。`}</p>; })() : null}
      </div>
    );
    // 每个规格对着货源平台的哪个商品（每单现买，或者卡密快没了自动进货）
    const supplyRows = supplyOn ? (
      <div className="adm-prod-supplyrows">
        {ed.rows.map((r, i) => (named(r) ? (
          <div key={r.id ?? `new-${i}`} className="adm-supply-line">
            <span>{simple ? (ed.delivery === "supply" ? "从平台买：" : "缺货时进：") : `${rowName(r, i)}：`}</span>
            <SupplyProductSelect instanceKey={ed.supplyKey} value={r.supplyProduct} onChange={(v) => setRow(i, { supplyProduct: v })} label={`规格 ${r.name || i + 1} 对方的商品`} priceYuan={r.priceYuan} usdtRate={usdtRate} />
            {ed.delivery === "codes" && !r.supplyProduct ? <span className="adm-prod-muted">不选就不自动进货</span> : null}
          </div>
        ) : null))}
      </div>
    ) : null;
    if (guided) {
      const issue = !ed.name.trim() ? "先写商品名" : !Number.isSafeInteger(first.priceYuan) || first.priceYuan < 1 ? "请填整数价格，至少 1 元"
        : !activePays.length ? "还没有可以用的收款方式"
        : !(ed.delivery === "codes" ? autoId : manualId) ? "没有找到对应的发货方式，请到商品页设置"
        : !s3 ? "粘贴至少一张可用的兑换码" : "";
      return <div className="adm-start-form">
        <div className="adm-prod-simple">
          <label className="adm-field"><span>卖什么？</span><input className="adm-input" value={ed.name} onChange={e => setEd({ ...ed, name: e.target.value })} placeholder="例如 影音会员月卡" /></label>
          <label className="adm-field"><span>每份多少钱？</span>
            <span className="adm-prod-yuan"><input className="adm-input" aria-label="价格（元）" type="number" inputMode="numeric" min={1} step={1} value={first.priceYuan || ""} onChange={e => setRow(0, { priceYuan: Number(e.target.value) })} placeholder="整数" /><em>元</em></span>
          </label>
        </div>
        {!lite && <RadioCards name="顾客付款后怎么发货" value={ed.delivery} options={[
          { value: "codes", label: "自动发兑换码", hint: "确认收款后，每份发一张。" },
          { value: "manual", label: "我自己发货", hint: "收款后去「订单」处理，不限库存。", disabled: !!first.codes.trim() },
        ]} onChange={v => setEd({ ...ed, delivery: v })} />}
        {ed.delivery === "codes" && <div><b>把要发给顾客的兑换码贴在这里，一行一张</b>{codeArea(first, 0)}
          {!lite && first.codes.trim() && <small>要改为自己发货，请先清空兑换码。</small>}</div>}
        {catList.length > 1 || ed.newCategory ? <details><summary>商品分类 · {ed.newCategory || catList.find(c => c.id === ed.categoryId)?.name}</summary>{categoryField}</details> : null}
        {msg && <p role={msg.ok ? "status" : "alert"} className="adm-prod-msg" data-ok={msg.ok}>{msg.ok ? "已保存，正在检查商品和库存…" : msg.text}</p>}
        <div className="adm-start-actions">
          <Button kind="primary" disabled={!!busy || !!issue} onClick={() => void save()}>{busy || "保存并上架"}</Button>
          <span>{issue || ("将以 " + first.priceYuan + " 元公开出售")}</span>
        </div>
      </div>;
    }

    const platformDown = supplyPlatform && !supplyPlatform.ready ? <p className="adm-prod-warn">「{supplyPlatform.name}」现在不能用：{supplyPlatform.why || "已停用"}。到「进货 › 货源平台」点「开始用」，或者换一种发货方式。</p> : null;

    return (
      <div className="adm-prod adm-prod-edit">
        <PageLead title={ed.brandId ? ed.name || "编辑商品" : "上架新商品"} aside={<Button kind="text" onClick={back}>‹ 全部商品</Button>}>
          {ed.brandId ? "改完点最下面的「保存」，顾客马上看到新的。" : "从上往下填，填完点最下面的「保存并上架」，顾客马上就能买。"}
        </PageLead>
        <FlowSteps name="四步" steps={steps} />

        <div className="adm-prod-cols">
          <div className="adm-prod-main">
            <NumSection n={1} title="卖什么、卖多少钱" note="必填">
              {simple ? (
                <>
                  <div className="adm-prod-simple">
                    <label className="adm-field"><span>商品名 <small>顾客在店里看到的名字</small></span><input className="adm-input" value={ed.name} onChange={(e) => setEd({ ...ed, name: e.target.value })} placeholder="例如 ChatGPT Plus 月卡" /></label>
                    <label className="adm-field"><span>价格</span>
                      <span className="adm-prod-yuan"><input className="adm-input adm-fig" aria-label="价格（元）" type="number" inputMode="numeric" min={1} step={1} value={first.priceYuan || ""} onChange={(e) => setRow(0, { priceYuan: Number(e.target.value) })} placeholder="0" /><em>元</em></span>
                    </label>
                  </div>
                  {uneven(first.priceYuan) ? <p className="adm-prod-warn">价格只能是整数，保存时会算成 {Math.round(first.priceYuan)} 元。</p> : null}
                  {catList.length > 1 || ed.newCategory ? <div className="adm-prod-grid adm-prod-cat">{categoryField}</div> : null}
                  {locked
                    ? <p className="adm-prod-muted">这个商品的发货或收款是单独配的，想再加一种请到<Button kind="text" size="sm" onClick={onOpenLegacy}>旧版编辑器</Button>。</p>
                    : <p className="adm-prod-muted adm-prod-more-kinds">同一个商品想卖几种（比如 1 个月、12 个月）？<Button kind="text" size="sm" onClick={() => setEd({ ...ed, multi: true, rows: [...ed.rows, blankRow()] })}>＋ 再加一种</Button></p>}
                </>
              ) : (
                <>
                  <div className="adm-prod-grid">
                    <label className="adm-field"><span>商品名 <small>顾客在店里看到的名字</small></span><input className="adm-input" value={ed.name} onChange={(e) => setEd({ ...ed, name: e.target.value })} placeholder="例如 ChatGPT Plus 会员" /></label>
                    {catList.length > 1 || ed.newCategory ? categoryField : null}
                  </div>
                  <div className="adm-prod-rows">
                    <div className="adm-prod-row adm-prod-row-head"><span>规格（这个商品的每一种）</span><span>价格（元）</span><span>库存</span><span>在卖</span></div>
                    {ed.rows.map((r, i) => (
                      <div key={r.id ?? `new-${i}`} className="adm-prod-rowwrap">
                        <div className="adm-prod-row">
                          <input className="adm-input" aria-label="规格名称" value={r.name} onChange={(e) => setRow(i, { name: e.target.value })} placeholder="例如 1 个月" />
                          <input className="adm-input adm-fig" aria-label="价格" type="number" inputMode="numeric" min={0} step={1} value={r.priceYuan || ""} onChange={(e) => setRow(i, { priceYuan: Number(e.target.value) })} placeholder="0" />
                          <span className="adm-prod-stock">{pooled(r) ? (r.id ? `${r.available} 张` : "还没放") : ed.delivery === "collect" ? "顾客填账号" : ed.delivery === "supply" ? "每单现买" : "你来发货"}</span>
                          <Toggle checked={r.isSellable} onChange={(v) => setRow(i, { isSellable: v })} label={`规格 ${r.name || i + 1} 在卖`} />
                        </div>
                        {uneven(r.priceYuan) ? <p className="adm-prod-warn">价格只能是整数，保存时会算成 {Math.round(r.priceYuan)} 元。</p> : null}
                      </div>
                    ))}
                    {locked
                      ? <p className="adm-prod-muted">这个商品的发货或收款是单独配的，新规格请在<Button kind="text" size="sm" onClick={onOpenLegacy}>旧版编辑器</Button>里加。</p>
                      : <Button kind="text" onClick={() => setEd({ ...ed, rows: [...ed.rows, blankRow()] })}>＋ 再加一种</Button>}
                    {lite ? <p className="adm-prod-muted">轻量版最多 50 个规格。</p> : null}
                  </div>
                </>
              )}
            </NumSection>

            <NumSection n={2} title="顾客付完钱，东西怎么给他" note="选一种">
              <ChoiceCards name="怎么发货" value={ed.delivery} onChange={(v) => setEd({ ...ed, delivery: v })} options={[
                { value: "codes", label: "自动发卡密", tag: "最省事", hint: "你先把卡密放进来，顾客一付款，系统马上自动发给他。", flow: [{ text: "付款" }, { text: "自动发卡密", state: "auto" }] },
                { value: "manual", label: "我自己发货", hint: lite ? "轻量版只卖卡密，升级后可用。" : "订单会进「要处理」，你把东西发给顾客以后点「完成」。", disabled: lite, flow: [{ text: "付款" }, { text: "你来发", state: "you" }] },
                ...(collectOn && !lite ? [{ value: "collect" as Delivery, label: "顾客填账号，我来充值", hint: "卖会员、充值用：顾客下单时填账号，你充好点「完成」。", flow: [{ text: "顾客填账号" }, { text: "你来充", state: "you" as const }] }] : []),
                ...((readyPlatforms.length || ed.delivery === "supply") && !lite ? [{ value: "supply" as Delivery, label: "每单从货源平台买", hint: "不囤货：顾客付款后，才向你接的平台买一张发给他。", flow: [{ text: "付款" }, { text: "自动去买一张", state: "auto" as const }, { text: "自动发", state: "auto" as const }] }] : []),
                ...(hasKeep ? [{ value: "keep" as Delivery, label: "保持现在的设置", hint: "这个商品用了发货流程或接口，在旧版编辑器里改。" }] : []),
              ]} />
              <FlowLegend />
            </NumSection>

            {ed.delivery === "codes" || (ed.delivery === "keep" && pooledRows.length > 0) ? (
              <NumSection n={3} title="放卡密" note="现在没有也能先保存，回头再放">
                {simple ? (
                  <>
                    {first.id ? <p className="adm-prod-muted adm-prod-left">现在还有 <b className="adm-fig">{first.available}</b> 张没卖。要再放一些，贴在下面：</p> : null}
                    {codeArea(first, 0)}
                  </>
                ) : (
                  <div className="adm-prod-coderows">
                    {pooledRows.map(({ r, i }) => (
                      <div key={r.id ?? `new-${i}`} className="adm-prod-coderow">
                        <div className="adm-prod-coderow-head">
                          <b>{rowName(r, i)}</b>
                          <span className="adm-prod-muted">{r.id ? `现在有 ${r.available} 张` : "还没保存"}</span>
                          <Button kind="text" size="sm" onClick={() => setRow(i, { showCodes: !r.showCodes })}>{r.showCodes ? "收起" : "放卡密"}</Button>
                        </div>
                        {r.showCodes ? codeArea(r, i) : null}
                      </div>
                    ))}
                  </div>
                )}
                {ed.delivery === "codes" ? (
                  <details className="adm-moreset adm-prod-restock" open={restockOpen} onToggle={(e) => setRestockOpen(e.currentTarget.open)}>
                    <summary>{ed.supplyKey ? `卡密快没了自动进货：开着（${supplyPlatform?.name ?? "货源平台"}）` : "卡密快没了自动进货（接了货源平台才用得上，可以不设）"}</summary>
                    <div className="adm-moreset-body adm-supply-form">
                      {supplyChoices.length ? (
                        <label className="adm-field"><span>从哪个货源平台进</span>
                          <select className="adm-input" aria-label="货源平台" value={ed.supplyKey} onChange={(e) => setEd({ ...ed, supplyKey: e.target.value })}>
                            <option value="">不自动进货，我自己放卡密</option>
                            {supplyChoices.map((p) => <option key={p.key} value={p.key}>{p.name}{p.ready ? "" : `（${p.why || "停用了"}）`}</option>)}
                          </select>
                        </label>
                      ) : <p className="adm-prod-muted">想卡密快没了自动从别的平台进货：先到「进货 › 货源平台」接一个平台，点「开始用」。</p>}
                      {platformDown}
                      {ed.supplyKey ? (
                        <p className="adm-supply-line">
                          每个规格少于 <input className="adm-input adm-fig" aria-label="少于几张时进货" type="number" min={1} value={ed.supplyBelow} onChange={(e) => setEd({ ...ed, supplyBelow: Math.max(1, Math.floor(Number(e.target.value)) || 1) })} /> 张时，
                          自动进 <input className="adm-input adm-fig" aria-label="每次进几张" type="number" min={1} max={1000} value={ed.supplyQty} onChange={(e) => setEd({ ...ed, supplyQty: Math.min(1000, Math.max(1, Math.floor(Number(e.target.value)) || 1)) })} /> 张。在下面选对方的商品，保存后花的是你在对方平台的余额，每个规格每天最多自动进 3 次。
                        </p>
                      ) : null}
                      {supplyRows}
                    </div>
                  </details>
                ) : null}
              </NumSection>
            ) : ed.delivery === "manual" ? (
              <NumSection n={3} title="付款以后，你要做的事" note="不用放卡密">
                <MiniFlow steps={[{ text: "顾客付款" }, { text: "订单进「要处理」", state: "auto" }, { text: "你把东西发给顾客", state: "you" }, { text: "你点「完成」", state: "you" }]} />
                <p className="adm-prod-muted adm-prod-after">有新订单要你发货时，后台首页和「订单 › 要处理」会标出来；绑了 Telegram 提醒的话，手机上马上知道。</p>
              </NumSection>
            ) : ed.delivery === "collect" ? (
              <NumSection n={3} title="顾客下单时要填什么" note="至少选一项">
                <div className="adm-prod-collect">
                  <div className="adm-prod-checks">
                    {COLLECT_PRESETS.map((p) => (
                      <label key={p.key}><input type="checkbox" checked={hasField(p.label)} onChange={(e) => setEd({ ...ed, collect: e.target.checked ? [...ed.collect, { key: p.key, label: p.label, required: true, placeholder: p.placeholder, secret: false }] : ed.collect.filter((f) => f.label !== p.label) })} />{p.label}</label>
                    ))}
                  </div>
                  <div className="adm-prod-collect-add">
                    <input className="adm-input" aria-label="自己加一项" maxLength={30} value={ed.newField} onChange={(e) => setEd({ ...ed, newField: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustom(); } }} placeholder="还要别的，比如「游戏区服」" />
                    <Button kind="outline" size="sm" onClick={addCustom}>加一项</Button>
                  </div>
                  {ed.collect.length ? (
                    <div className="adm-prod-collect-list">
                      {ed.collect.map((f, i) => {
                        const preset = COLLECT_PRESETS.some((p) => p.label === f.label);
                        return (
                          <div key={f.label} className="adm-prod-collect-row">
                            <b>{f.label}</b>
                            <input className="adm-input" aria-label={`${f.label}的提示`} maxLength={60} value={f.placeholder} onChange={(e) => setField(i, { placeholder: e.target.value })} placeholder="输入框里的提示（可不填）" />
                            <label className="adm-prod-check"><input type="checkbox" checked={f.required} onChange={(e) => setField(i, { required: e.target.checked })} />必填</label>
                            {preset ? null : <label className="adm-prod-check" data-tip="密码这类资料勾上：加密保存，你点「查看」才显示，发货后自动清除"><input type="checkbox" checked={f.secret} onChange={(e) => setField(i, { secret: e.target.checked })} />加密</label>}
                            <Button kind="text" size="sm" onClick={() => setEd({ ...ed, collect: ed.collect.filter((_, j) => j !== i) })}>删除</Button>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                  <MiniFlow steps={[{ text: "顾客填账号、付款" }, { text: "订单进「要处理」", state: "auto" }, { text: "你按账号充好", state: "you" }, { text: "你点「完成」", state: "you" }]} />
                </div>
              </NumSection>
            ) : ed.delivery === "supply" ? (
              <NumSection n={3} title="从哪个货源平台买" note="每一种选对方的一个商品">
                <div className="adm-supply-form">
                  {supplyChoices.length ? (
                    <label className="adm-field"><span>货源平台</span>
                      <select className="adm-input" aria-label="货源平台" value={ed.supplyKey} onChange={(e) => setEd({ ...ed, supplyKey: e.target.value })}>
                        <option value="">选一个货源平台</option>
                        {supplyChoices.map((p) => <option key={p.key} value={p.key}>{p.name}{p.ready ? "" : `（${p.why || "停用了"}）`}</option>)}
                      </select>
                    </label>
                  ) : null}
                  {platformDown}
                  {supplyRows}
                  <p className="adm-prod-muted">对方没货、或者你在对方的余额不够时，这一单进「要处理」，你来处理。</p>
                </div>
              </NumSection>
            ) : (
              <NumSection n={3} title="发货保持原样" dim>
                <p className="adm-prod-muted">这个商品用了发货流程或接口，在<Button kind="text" size="sm" onClick={onOpenLegacy}>旧版编辑器</Button>里改。</p>
              </NumSection>
            )}

            <Panel>
              <details className="adm-moreset adm-prod-moreset" open={moreOpen} onToggle={(e) => setMoreOpen(e.currentTarget.open)}>
                <summary>更多设置：图片、{catList.length > 1 || ed.newCategory ? "" : "分类、"}顾客怎么付、购买须知、限购 <small>都可以以后再弄</small></summary>
                <div className="adm-moreset-body">
                  <div className="adm-prod-sub">
                    <h3>商品图片</h3>
                    {ed.brandId ? <BrandCoverUpload brandId={ed.brandId} /> : <p className="adm-prod-muted">保存以后就能上传商品图片。</p>}
                  </div>
                  {catList.length > 1 || ed.newCategory ? null : <div className="adm-prod-grid">{categoryField}</div>}
                  <div className="adm-prod-sub">
                    <h3>顾客怎么付</h3>
                    <RadioCards name="顾客怎么付" value={ed.payMode} onChange={(v) => setEd({ ...ed, payMode: v })} options={[
                      { value: "shop", label: "跟店铺一样", hint: activePays.length ? activePays.map((m) => m.name).join("、") : "店铺还没开收款方式" },
                      { value: "custom", label: "单独设置", hint: "只给这个商品用某几种" },
                      ...(ed.mixedPay ? [{ value: "keep" as PayMode, label: "保持现在的设置", hint: "各个规格的收款方式不一样，保持原样" }] : []),
                    ]} />
                    {ed.payMode === "custom" ? (
                      <div className="adm-prod-checks">
                        {activePays.map((m) => (
                          <label key={m.id}><input type="checkbox" checked={ed.payIds.includes(m.id)} onChange={(e) => setEd({ ...ed, payIds: e.target.checked ? [...ed.payIds, m.id] : ed.payIds.filter((x) => x !== m.id) })} />{m.name}</label>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <div className="adm-prod-sub">
                    <h3>购买须知 <small>可不填</small></h3>
                    <textarea className="adm-input w-full" rows={3} value={ed.mustRead} onChange={(e) => setEd({ ...ed, mustRead: e.target.value })} placeholder="顾客下单前要知道的事，例如「仅限新账号」「到账后 7 天内有效」" />
                    <label className="adm-prod-check"><input type="checkbox" checked={ed.mustReadAck} onChange={(e) => setEd({ ...ed, mustReadAck: e.target.checked })} />顾客下单前必须勾选「已阅读」</label>
                  </div>
                  <div className="adm-prod-grid">
                    <label className="adm-field"><span>一句话介绍（商品名下面那行小字）</span><input className="adm-input" value={ed.subtitle} onChange={(e) => setEd({ ...ed, subtitle: e.target.value })} /></label>
                    <label className="adm-field"><span>每单最多买几件</span><input className="adm-input adm-fig" type="number" min={1} max={100} value={ed.maxPerOrder} onChange={(e) => setEd({ ...ed, maxPerOrder: Number(e.target.value) })} /></label>
                    <label className="adm-field"><span>卡密少于几张时提醒我</span><input className="adm-input adm-fig" type="number" min={0} value={ed.lowStock} onChange={(e) => setEd({ ...ed, lowStock: Number(e.target.value) })} /></label>
                    {supplyOn ? null : <label className="adm-field"><span>上游商品编码（旧版接口发货时才填）</span><input className="adm-input" value={ed.upstreamCode} onChange={(e) => setEd({ ...ed, upstreamCode: e.target.value })} /></label>}
                  </div>
                  <p className="adm-prod-muted">图文详情在「商品 › 商品详情」，英文在「商品 › 商品英文」。USDT 单独定价、发货流程这些复杂设置，用<Button kind="text" size="sm" onClick={onOpenLegacy}>旧版编辑器</Button>。</p>
                </div>
              </details>
            </Panel>
          </div>

          <div className="adm-prod-side">
            <WordList words={[
              ["卡密", "你要发给顾客的东西：兑换码、账号和密码，或者一个链接。一行算一张。"],
              ["库存", "还剩多少张卡密没卖。卖完了商品会自动显示「缺货」，快卖完时会提醒你。"],
              ["上架 / 下架", "上架 = 顾客能看到、能买；下架 = 先藏起来，设置都还在。"],
              ...(simple ? [] : [["规格", "同一个商品的每一种，比如「1 个月」「12 个月」，各有各的价格和卡密。"] as [string, string]]),
            ]} />
            <Panel className="adm-prod-preview">
              <p className="adm-prod-preview-cap">顾客在店里看到的大概样子</p>
              <div className="adm-prod-preview-card">
                <b>{ed.name.trim() || "商品名"}</b>
                {simple ? null : <span className="adm-prod-preview-kinds">{ed.rows.filter((r) => r.name.trim()).slice(0, 4).map((r, i) => <i key={i}>{r.name.trim()}</i>)}</span>}
                <span className="adm-prod-preview-price"><strong className="adm-fig">¥{Math.max(0, Math.round((ed.rows.find((r) => named(r) && r.priceYuan > 0) ?? first).priceYuan || 0))}</strong>
                  <small>{pooledRows.length ? (codesTotal > 0 ? `有货 ${codesTotal} 张` : "暂时缺货（还没放卡密）") : "有货"}</small></span>
                <span className="adm-prod-preview-btn" aria-hidden="true">立即购买</span>
              </div>
            </Panel>
          </div>
        </div>

        {!activePays.length ? <p className="adm-prod-warn">店铺还没有打开的收款方式：商品可以先保存，但顾客现在还付不了钱。保存后到「收款」开一种。</p> : null}
        {msg ? <p role={msg.ok ? "status" : "alert"} className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null}
        {savedNow ? (
          <div className="adm-prod-next">
            <Button kind="outline" size="sm" onClick={() => goAdmin("dashboard")}>回首页，看下一步</Button>
            <Button kind="text" size="sm" onClick={() => { if (!moreOpen) setMoreOpen(true); }}>加一张商品图片</Button>
            <Button kind="text" size="sm" onClick={openNew}>再上架一个</Button>
          </div>
        ) : null}
        <div className="adm-prod-actions">
          <span className="adm-prod-actions-note">{!ed.name.trim() ? "还差：商品名" : !s1 ? (simple || ed.rows.some(named) ? "还差：价格" : "还差：给每一种起个名字（比如 1 个月）") : !s3 && ed.delivery === "codes" ? "还没放卡密：可以先保存，放了卡密顾客才买得到" : !s3 ? "第 3 步还没填完" : savedNow ? "" : `都填好了，点「${ed.brandId ? "保存" : "保存并上架"}」`}</span>
          <Button kind="outline" onClick={back}>返回</Button>
          <Button kind="primary" disabled={!!busy} onClick={() => void save()}>{busy || (ed.brandId ? "保存" : "保存并上架")}</Button>
        </div>
      </div>
    );
  }

  // ---- 商品列表 ----
  const allBrands = brands.data?.brands ?? [];
  const list = allBrands.filter((b) => !tab || b.categoryId === tab);
  const supplyBound = new Set((supply.data?.ok ? supply.data.specs : []).filter((x) => x.binding?.mode === "order").map((x) => x.specId));
  return (
    <div className="adm-prod">
      <PageLead title="商品" aside={<Button kind="primary" onClick={openNew} disabled={!!busy}>上架新商品</Button>}>
        你卖的东西都在这里。点一个商品，能改名字、价格、放卡密；右边的开关是上架和下架。
      </PageLead>
      {!allBrands.length ? <FlowSteps name="上架四步" steps={[{ label: "写名字和价格", state: "on" }, { label: "选怎么发货", hint: "不会选就用「自动发卡密」" }, { label: "放卡密", hint: "一行一张" }, { label: "保存并上架", hint: "顾客马上能买" }]} /> : null}
      {(cats.data?.categories ?? []).length > 1 ? (
        <div className="adm-prod-tabs" role="tablist" aria-label="分类">
          <button type="button" role="tab" aria-selected={tab === 0} data-on={tab === 0 ? "true" : "false"} onClick={() => setTab(0)}>全部</button>
          {(cats.data?.categories ?? []).map((c) => <button key={c.id} type="button" role="tab" aria-selected={tab === c.id} data-on={tab === c.id ? "true" : "false"} onClick={() => setTab(c.id)}>{c.name}</button>)}
        </div>
      ) : null}
      {busy ? <p className="adm-prod-muted">{busy}</p> : null}
      {msg && !msg.ok ? <p role="alert" className="adm-prod-msg">{msg.text}</p> : null}
      {list.length ? (
        <div className="adm-prod-cards">
          {list.map((b) => {
            const mine = allSpecs.filter((s) => s.brandId === b.id);
            const prices = mine.map((s) => s.priceYuan);
            const onSale = mine.filter((s) => s.isSellable === 1);
            const pool = mine.filter((s) => s.inventoryMode === "pool");
            const codes = pool.reduce((a, s) => a + s.availableCodes, 0);
            const low = pool.some((s) => s.isSellable === 1 && s.availableCodes <= s.lowStockThreshold);
            const cover = covers.get(b.id) || b.logoUrl;
            return (
              <div key={b.id} className="adm-prod-card">
                <button type="button" className="adm-prod-open jelly-press" onClick={() => void openEdit(b.id)} disabled={!!busy} data-tip="打开编辑：名称、规格、价格、卡密">
                <span className="adm-prod-img">{cover ? <img src={cover} alt="" /> : <span>{b.name.trim()[0] ?? "?"}</span>}</span>
                <span className="adm-prod-info">
                  <b>{b.name}</b>
                  <span className="adm-fig">{prices.length ? (Math.min(...prices) === Math.max(...prices) ? yuan(prices[0]!) : `${yuan(Math.min(...prices))} – ${yuan(Math.max(...prices))}`) : "还没有规格"}</span>
                  <span className="adm-prod-tags">
                    {onSale.length ? <Badge tone="ok">在卖 {onSale.length}/{mine.length}</Badge> : <Badge>没上架</Badge>}
                    {pool.length ? <Badge tone={low ? "warn" : "plain"}>卡密 {codes} 张</Badge> : mine.length ? <Badge>{supplyBound.has(mine[0]!.id) ? "每单从平台买" : "人工发货"}</Badge> : null}
                  </span>
                </span>
                </button>
                {mine.length ? <Toggle checked={onSale.length > 0} disabled={!!busy} onChange={(v) => void setOnSale(b.id, v)} label={`${b.name} 在卖`} /> : null}
              </div>
            );
          })}
        </div>
      ) : (
        <Panel>
          <div className="adm-empty adm-prod-empty">
            <b>{tab ? "这个分类下还没有商品" : "还没有商品"}</b>
            <p>上架一个只要填商品名和价格，再放上卡密，大约 3 分钟。</p>
            <div>
              <Button kind="primary" onClick={openNew} disabled={!!busy}>{allBrands.length ? "上架新商品" : "上架第一个商品"}</Button>
              {isHostedShop() ? <Button kind="text" onClick={() => goAdmin("supplyguide")}>还没有货？看进货指南</Button> : null}
            </div>
          </div>
        </Panel>
      )}
      <p className="adm-prod-foot"><Button kind="text" size="sm" onClick={onOpenLegacy}>用旧版编辑器</Button></p>
    </div>
  );
}
