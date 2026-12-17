// 一页上架商品（后台重整第 4 步）：把页面上的一行「规格」变成 adminSaveSpec 的参数。纯函数，没有 React：服务端测试也直接用它
// （tests/product-editor.test.ts）。改已有的规格时，页面上没出现的字段原样带回去（adminSaveSpec 不传就会被默认值盖掉）。
import { parseBatch } from "../voucherParsing";

/** what adminGetSpec returns for an existing spec (the fields this page keeps) */
export type LoadedSpec = {
  spec: {
    id: number; brandId: number; name: string; description: string; intro: string; mustRead: string; priceYuan: number;
    inventoryMode: string; inventoryQty: number; lowStockThreshold: number; usdtRule: string; fixedRate: string | null;
    isSellable: number; isFeatured: number; sortOrder: number; upstreamCode: string; mustReadAck: number; commissionStream: string; maxPerOrder: number;
    allowCardAddOn: number;
  };
  paymentMethodIds: number[];
  fulfillmentMethodIds: number[];
  automationFlowIds: number[];
};

/** 怎么发货: 自动发卡密 = 卡密库存 (inventory mode pool); 人工发货 = 待人工; collect = 人工发货, and the customer types an account first;
 *  supply = 每单从货源平台买 (the spec's one 发货方式 is bound to a started 货源平台; adminSupplyBind sets it up); keep = the spec's own setting stays as it is */
export type Delivery = "codes" | "manual" | "collect" | "supply" | "keep";

/** 顾客填账号发货 (功能挂件 collect_fields): what the customer types at checkout */
export type CollectField = { key?: string; label: string; required: boolean; placeholder: string; secret: boolean };
/** the ones an owner picks with one click; a shop can add its own */
export const COLLECT_PRESETS: readonly (Pick<CollectField, "label" | "placeholder"> & { key: string })[] = [
  { key: "phone", label: "手机号", placeholder: "要充值的手机号" },
  { key: "qq", label: "QQ 号", placeholder: "要充值的 QQ 号" },
  { key: "wechat", label: "微信号", placeholder: "要充值的微信号" },
  { key: "telegram", label: "Telegram", placeholder: "@用户名，或绑定的手机号" },
  { key: "twitter", label: "推特（X）", placeholder: "@用户名" },
  { key: "account_email", label: "邮箱账号", placeholder: "要充值的邮箱账号" },
];
/** a library method's fields, when it is one the customer fills in and the owner then does by hand; else null */
export function collectFieldsOf(m: { boundInstanceKey: string; flowId?: number | null; requiredFieldsJson: string }): CollectField[] | null {
  if (m.boundInstanceKey || m.flowId) return null;
  try {
    const raw = JSON.parse(m.requiredFieldsJson) as { key?: string; label?: string; required?: boolean; placeholder?: string; secret?: boolean }[];
    if (!Array.isArray(raw) || !raw.length) return null;
    return raw.map((f) => ({ key: f.key, label: String(f.label ?? f.key ?? ""), required: f.required === true, placeholder: String(f.placeholder ?? ""), secret: f.secret === true }));
  } catch { return null; }
}

export type SpecRow = { id?: number; name: string; priceYuan: number; isSellable: boolean };

/** 只卖一种的商品不用起规格名：保存时用这个名字，顾客在商品名下面看到它 */
export const DEFAULT_SPEC_NAME = "标准款";
/** how a product's kind is named to the owner: a one-kind product is just its product name (「ChatGPT Plus 月卡 · 标准款」 → 「ChatGPT Plus 月卡」) */
export function plainSpecLabel(label: string): string {
  for (const sep of [" · ", " - ", " / "]) if (label.endsWith(`${sep}${DEFAULT_SPEC_NAME}`)) return label.slice(0, -(sep.length + DEFAULT_SPEC_NAME.length));
  return label;
}
/** The rows 保存 sends. `simple` = the page shows one name and one price and no 规格 table: its single row is named DEFAULT_SPEC_NAME.
 *  An empty line (no name, no price, no 卡密) is left out. A line with a price or 卡密 but no name, or a new line with no price, is a `problem`
 *  the owner is told about, never dropped silently (prices are whole yuan: specs.price_yuan is an integer). */
export function rowsToSave<T extends SpecRow & { codes?: string }>(rows: readonly T[], simple: boolean): { rows: T[]; problem: string } {
  const one = simple && rows.length === 1;
  const out: T[] = [];
  for (const [i, r] of rows.entries()) {
    const name = r.name.trim() || (one ? DEFAULT_SPEC_NAME : "");
    const priced = Number.isFinite(r.priceYuan) && Math.round(r.priceYuan) > 0;
    if (!name) {
      if (r.id || priced || (r.codes ?? "").trim()) return { rows: [], problem: `第 ${i + 1} 种还没写名字（比如「1 个月」）` };
      continue;
    }
    if (!r.id && !priced) return { rows: [], problem: one ? "先写价格（整数，比如 128）" : `「${name}」还没写价格（整数，比如 128）` };
    out.push({ ...r, name });
  }
  return { rows: out, problem: out.length ? "" : "至少要有一种（比如「1 个月」）和它的价格" };
}

export type ProductForm = {
  brandId: number;
  delivery: Delivery;
  /** the library's 「自动发卡密」 / 「人工发货」 methods (ensureHostedDefaults); 0 when the shop has none */
  autoMethodId: number;
  manualMethodId: number;
  /** the library method with this product's fields (adminSaveCollectMethod), for delivery collect */
  collectMethodId?: number;
  /** null = keep each spec's payment methods as they are */
  paymentMethodIds: number[] | null;
  mustRead: string;
  mustReadAck: boolean;
  maxPerOrder: number;
  lowStockThreshold: number;
  upstreamCode?: string;
};

export type SaveSpecArgs = {
  spec: {
    id?: number; brandId: number; name: string; description: string; intro: string; mustRead: string; priceYuan: number;
    inventoryMode: string; inventoryQty: number; lowStockThreshold: number; usdtRule: string; fixedRate: string | null;
    isSellable: number; isFeatured: number; sortOrder: number; upstreamCode: string; mustReadAck: number; commissionStream: "goods" | "gpt_topup"; maxPerOrder: number;
    allowCardAddOn: number;
  };
  fulfillment: never[];
  payments: never[];
  paymentMethodIds: number[];
  fulfillmentMethodIds: number[];
  automationFlowIds: number[];
};

/** the delivery a spec has now, as this page shows it */
export function deliveryOf(loaded: LoadedSpec | null, autoMethodId: number, manualMethodId: number, collectMethodIds: number[] = [], supplyMethodIds: number[] = []): Delivery {
  if (!loaded) return "codes";
  const ids = loaded.fulfillmentMethodIds;
  if (loaded.spec.inventoryMode !== "pool" && loaded.automationFlowIds.length === 0 && ids.length === 1 && collectMethodIds.includes(ids[0]!)) return "collect";
  if (loaded.spec.inventoryMode !== "pool" && loaded.automationFlowIds.length === 0 && ids.length === 1 && supplyMethodIds.includes(ids[0]!)) return "supply";
  if (loaded.spec.inventoryMode === "pool" && (ids.length === 0 || (ids.length === 1 && ids[0] === autoMethodId))) return "codes";
  if (loaded.spec.inventoryMode !== "pool" && loaded.automationFlowIds.length === 0 && (ids.length === 0 || (ids.length === 1 && ids[0] === manualMethodId))) return "manual";
  return "keep";
}

/** one row of the page → adminSaveSpec, keeping every field the page does not show */
export function buildSpecSave(row: SpecRow, form: ProductForm, loaded: LoadedSpec | null, sortOrder: number): SaveSpecArgs {
  const base = loaded?.spec;
  // 每单从货源平台买: the binding (adminSupplyBind, called after this save) sets the spec's stock mode, 发货方式 and 对方商品编号, so a spec
  // that exists keeps what it has here and a new one starts as 人工发货 until it is bound
  const keep = (form.delivery === "keep" || form.delivery === "supply") && !!loaded;
  const inventoryMode = keep ? base!.inventoryMode : form.delivery === "codes" ? "pool" : base && base.inventoryMode !== "pool" ? base.inventoryMode : "unlimited";
  const fulfillmentMethodIds = keep ? loaded!.fulfillmentMethodIds
    : form.delivery === "codes" ? (form.autoMethodId ? [form.autoMethodId] : loaded?.fulfillmentMethodIds ?? [])
    : form.delivery === "collect" ? (form.collectMethodId ? [form.collectMethodId] : loaded?.fulfillmentMethodIds ?? [])
    : (form.manualMethodId ? [form.manualMethodId] : loaded?.fulfillmentMethodIds ?? []);
  return {
    spec: {
      ...(row.id ? { id: row.id } : {}),
      brandId: form.brandId,
      name: row.name.trim(),
      description: base?.description ?? "",
      intro: base?.intro ?? "",
      mustRead: form.mustRead,
      priceYuan: Math.max(0, Math.round(row.priceYuan)),
      inventoryMode,
      inventoryQty: base?.inventoryQty ?? 0,
      lowStockThreshold: form.lowStockThreshold,
      usdtRule: base?.usdtRule ?? "global",
      fixedRate: base?.fixedRate ?? null,
      isSellable: row.isSellable ? 1 : 0,
      isFeatured: base?.isFeatured ?? 0,
      sortOrder: base?.sortOrder ?? sortOrder,
      upstreamCode: form.delivery === "supply" ? base?.upstreamCode ?? "" : form.upstreamCode ?? base?.upstreamCode ?? "",
      mustReadAck: form.mustReadAck ? 1 : 0,
      commissionStream: base?.commissionStream === "gpt_topup" ? "gpt_topup" : "goods",
      maxPerOrder: Math.min(100, Math.max(1, Math.floor(form.maxPerOrder) || 10)),
      allowCardAddOn: base?.allowCardAddOn ?? 0,
    },
    fulfillment: [],
    payments: [],
    paymentMethodIds: form.paymentMethodIds ?? loaded?.paymentMethodIds ?? [],
    fulfillmentMethodIds,
    automationFlowIds: loaded?.automationFlowIds ?? [],
  };
}

/** a spec saved as it is, with only what the caller changes (the list's 上架 switch) */
export function keepForm(loaded: LoadedSpec): ProductForm {
  const s = loaded.spec;
  return { brandId: s.brandId, delivery: "keep", autoMethodId: 0, manualMethodId: 0, paymentMethodIds: null, mustRead: s.mustRead, mustReadAck: s.mustReadAck === 1, maxPerOrder: s.maxPerOrder, lowStockThreshold: s.lowStockThreshold, upstreamCode: s.upstreamCode };
}

export type PastedCode = { code: string; codeType: "code" | "account" | "link" | "text" };

/** pasted codes, read the way 卡密库存 reads them (voucherParsing: 「账号 密码」 is one account, a link is a link; a paste
 *  that is not one item per line is one long text); duplicates in the paste are dropped */
export function pastedCodes(text: string): { codes: PastedCode[]; duplicates: number; longText: boolean } {
  const items = parseBatch(text).map((i): PastedCode => ({
    code: i.contentType === "account" ? `${i.content}\t${i.secondaryContent}` : i.content,
    codeType: i.contentType === "long_text" ? "text" : i.contentType,
  }));
  const seen = new Set<string>();
  const codes = items.filter((c) => (seen.has(c.code) ? false : (seen.add(c.code), true)));
  return { codes, duplicates: items.length - codes.length, longText: items.some((c) => c.codeType === "text") };
}

/** the two calls putCodes makes (the page passes api, the tests their server) */
export type CodeCalls = {
  createPool: (args: { name: string; specId: number; lowStockThreshold: number }) => Promise<{ ok: boolean; reason: string; poolId: number }>;
  importCodes: (args: { specId: number; codes: PastedCode[] }) => Promise<{ ok: boolean; reason: string; imported: number; skipped: number }>;
};

/** a code spec gets its 卡密库存 (so the 卡密库存 page lists it and counts its codes), then the codes, 1,000 a call */
export async function putCodes(calls: CodeCalls, specId: number, poolName: string, lowStockThreshold: number, codes: PastedCode[]): Promise<{ ok: boolean; reason: string; imported: number; skipped: number }> {
  const pool = await calls.createPool({ name: poolName, specId, lowStockThreshold });
  if (!pool.ok && !pool.poolId) return { ok: false, reason: pool.reason, imported: 0, skipped: 0 };
  let imported = 0, skipped = 0;
  for (let i = 0; i < codes.length; i += 1000) {
    const r = await calls.importCodes({ specId, codes: codes.slice(i, i + 1000) });
    if (!r.ok) return { ok: false, reason: r.reason, imported, skipped };
    imported += r.imported; skipped += r.skipped;
  }
  return { ok: true, reason: "ok", imported, skipped };
}
