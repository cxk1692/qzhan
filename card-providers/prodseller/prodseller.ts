// ProdSeller 数字商品批发 API 客户端（独立模块）。
// 独立性规矩（见 card-providers/README.md）：
// - 本文件不 import 任何业务代码，也不被其他 provider import；
// - 密钥只从环境变量 PRODSELLER_API_KEY 读，不在代码/聊天里出现；
// - 对外只暴露四个函数，由 server/src/plugins/adapters/prodseller.ts 包成挂件（类型 prodseller）。
// API: https://prodseller.com/v1，认证头 X-API-Key，余额扣款制，限流 300 请求/15 分钟/IP。

// PRODSELLER_BASE_URL / PRODSELLER_TIMEOUT_MS exist for tests (a local mock supplier).
const BASE = process.env.PRODSELLER_BASE_URL || "https://prodseller.com/v1";

export class ProdsellerError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ProdsellerError";
    this.code = code;
  }
}

/** Credentials from an admin instance; empty fields fall back to the environment. */
export interface ProdsellerCreds { apiKey?: string; baseUrl?: string; /** how to reach this address, when not directly (a supplier an owner brought goes through the 货源中转) */ fetch?: (url: string, init: RequestInit) => Promise<Response> }

function apiKey(c?: ProdsellerCreds): string {
  const k = (c?.apiKey || process.env.PRODSELLER_API_KEY || "").trim();
  if (!k) throw new ProdsellerError("MISSING_API_KEY", "PRODSELLER_API_KEY 未配置");
  return k;
}

async function req(path: string, init: RequestInit, idempotencyKey?: string, c?: ProdsellerCreds): Promise<Response> {
  const headers: Record<string, string> = {
    "X-API-Key": apiKey(c),
    "Content-Type": "application/json",
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  // 30 s timeout: a hung request is reported as an unknown outcome (retried with the same idempotency key)
  const res = await (c?.fetch ?? fetch)((c?.baseUrl || BASE).replace(/\/+$/, "") + path, { ...init, headers, redirect: c?.baseUrl ? "error" : "follow", signal: AbortSignal.timeout(Number(process.env.PRODSELLER_TIMEOUT_MS) || 30_000) }); // an address an owner brought can't send us somewhere else
  if (res.status === 401) throw new ProdsellerError("BAD_API_KEY", "ProdSeller API key 无效 (401)");
  return res;
}

export interface ProdsellerProduct {
  id: string;
  requiresEmailActivation: boolean;
  [k: string]: unknown;
}

/** 商品列表（只读探活/选品用）。 */
export async function listProducts(c?: ProdsellerCreds): Promise<ProdsellerProduct[]> {
  const res = await req("/products", { method: "GET" }, undefined, c);
  if (!res.ok) throw new ProdsellerError("LIST_FAILED", `listProducts 失败: HTTP ${res.status}`);
  const data: any = await res.json();
  const arr = Array.isArray(data) ? data : (data.products ?? data.items ?? []);
  return arr as ProdsellerProduct[];
}

/** 取单个商品。下单前必须确认 requiresEmailActivation 为 false。 */
export async function getProduct(id: string, c?: ProdsellerCreds): Promise<ProdsellerProduct> {
  const res = await req(`/products/${encodeURIComponent(id)}`, { method: "GET" }, undefined, c);
  if (res.status === 404) throw new ProdsellerError("PRODUCT_NOT_FOUND", `ProdSeller 商品不存在: ${id}`);
  if (!res.ok) throw new ProdsellerError("GET_PRODUCT_FAILED", `getProduct 失败: HTTP ${res.status}`);
  return (await res.json()) as ProdsellerProduct;
}

/** 账户余额（余额扣款制，下单前可自查）。 */
export async function getBalance(c?: ProdsellerCreds): Promise<number> {
  const res = await req("/balance", { method: "GET" }, undefined, c);
  if (!res.ok) throw new ProdsellerError("BALANCE_FAILED", `getBalance 失败: HTTP ${res.status}`);
  const data: any = await res.json();
  const b = data.balance ?? data.amount ?? data.available;
  const n = typeof b === "number" ? b : Number(b ?? NaN);
  if (!Number.isFinite(n)) throw new ProdsellerError("BALANCE_PARSE_FAILED", "余额字段无法解析");
  return n;
}

/**
 * 批量采购下单。幂等键由调用方传入（补货任务用 `restock-<taskId>`，防重复扣款）。
 * 下单前自动检查 requiresEmailActivation，为 true 直接抛 NEEDS_EMAIL_ACTIVATION，
 * 这种商品不可走自动采购（需人工介入）。
 * 即时发货：deliveredKey（单个）/ deliveredKeys（数组）归一化成 string[] 返回。
 */
export async function createOrder(args: { productId: string; quantity: number; idempotencyKey: string }, c?: ProdsellerCreds): Promise<string[]> {
  const product = await getProduct(args.productId, c);
  if (product.requiresEmailActivation) {
    throw new ProdsellerError("NEEDS_EMAIL_ACTIVATION", `商品 ${args.productId} 需要邮箱激活，不可自动采购`);
  }
  const res = await req(
    "/orders",
    { method: "POST", body: JSON.stringify({ productId: args.productId, quantity: args.quantity }) },
    args.idempotencyKey,
    c,
  );
  if (res.status === 402) throw new ProdsellerError("INSUFFICIENT_BALANCE", "ProdSeller 余额不足 (402)，请先充值 USDT");
  if (res.status === 409) throw new ProdsellerError("OUT_OF_STOCK", "ProdSeller 该商品缺货 (409)");
  if (!res.ok) throw new ProdsellerError("ORDER_FAILED", `createOrder 失败: HTTP ${res.status}`);
  const data: any = await res.json();
  const keys: string[] = [];
  if (typeof data.deliveredKey === "string" && data.deliveredKey.trim()) keys.push(data.deliveredKey.trim());
  if (Array.isArray(data.deliveredKeys)) {
    for (const k of data.deliveredKeys) {
      if (typeof k === "string" && k.trim()) keys.push(k.trim());
    }
  }
  return keys;
}
