// ProdSeller: supply adapter (buy voucher codes in bulk for a pool, or one
// per order as a fulfilment step "buy_code").
import * as ps from "../../../../card-providers/prodseller/prodseller";
import { upstreamFetch } from "../../core/upstream_hosts";
import type { FulfillmentAdapter, InstanceInfo, SupplyAdapter, SupplyProduct } from "../types";
import { dialectFor, type DialectConn } from "./supplier_dialects";

const creds = (i: InstanceInfo | null | undefined): ps.ProdsellerCreds => ({ apiKey: i?.apiKey || undefined, baseUrl: i?.baseUrl || undefined, fetch: upstreamFetch(i?.baseUrl ?? "") });

/**
 * An owner's supplier that doesn't speak ProdSeller but one we wrote the talking for (supplier_dialects.ts, 2026-11-26): its host says which
 * (独角数卡 Next: its path). The key (and a Secret, for one that signs) is the owner's; the call goes the same way (the 中转 from a hosted shop).
 */
function dialectOf(i: InstanceInfo | null | undefined): { d: NonNullable<ReturnType<typeof dialectFor>>; c: DialectConn } | null {
  const d = dialectFor(i?.baseUrl);
  if (!d || !i) return null;
  if (!i.apiKey) throw Object.assign(new Error(`${d.name} 的 API Key 没填`), { code: "MISSING_API_KEY" });
  return { d, c: { apiKey: i.apiKey, secret: i.secret || undefined, baseUrl: i.baseUrl, banned: i.bannedWords ?? [], fetch: upstreamFetch(i.baseUrl) ?? ((url, init) => fetch(url, init)) } };
}
/** the codes bought, either way of talking */
async function order(i: InstanceInfo | null | undefined, productId: string, quantity: number, idempotencyKey: string): Promise<string[]> {
  const x = dialectOf(i);
  return x ? x.d.buy(x.c, { productId, quantity, idempotencyKey }) : ps.createOrder({ productId, quantity, idempotencyKey }, creds(i));
}

/** An address an owner brought that isn't passed. Nothing is sent, so nothing is charged. */
const stopped = (i: InstanceInfo | null | undefined): string => i?.blocked ?? "";

/**
 * 第 10 次核对 J (2026-11-11): does asking again with the same Idempotency-Key come back as the same order? ProdSeller's own address does (its
 * API says so). A supplier an owner brought only "speaks the ProdSeller protocol", and one from 采购方管理 likewise: whether it honours the key
 * we don't know, so a second try could be a second purchase. No address = the adapter's own (PRODSELLER_BASE_URL in tests).
 */
export function keepsIdempotencyKey(i: InstanceInfo | null | undefined): boolean {
  const u = (i?.baseUrl ?? "").trim();
  if (!u) return true;
  try {
    const h = new URL(u).hostname.toLowerCase();
    return h === "prodseller.com" || h.endsWith(".prodseller.com");
  } catch {
    return false;
  }
}

// REFUSED / REFUNDED: a supplier that doesn't speak ProdSeller (supplier_dialects.ts) said no, or gave the money back, in so many words
const NOT_CHARGED = new Set(["RELAY_NOT_SENT", "MISSING_API_KEY", "BAD_API_KEY", "PRODUCT_NOT_FOUND", "GET_PRODUCT_FAILED", "NEEDS_EMAIL_ACTIVATION", "INSUFFICIENT_BALANCE", "OUT_OF_STOCK", "REFUSED", "REFUNDED"]);
function classify(e: unknown): { outcome: "failed" | "unknown"; error: string } {
  const code = e instanceof Error ? String((e as { code?: unknown }).code ?? "") : "";
  const msg = e instanceof Error ? e.message : String(e);
  if (code && NOT_CHARGED.has(code)) return { outcome: "failed", error: `${code}: ${msg}`.slice(0, 200) };
  // anything else (timeout, network, 5xx, unexpected reply) may have been charged
  return { outcome: "unknown", error: `${code || "error"}: ${msg}`.slice(0, 200) };
}

const num = (v: unknown): number | null => { const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };
/** a product as the supplier sent it → what the owner picks from (the protocol fixes only id; the rest is read where it usually is) */
export function readSupplyProduct(p: Record<string, unknown>): SupplyProduct | null {
  const id = String(p.id ?? p.productId ?? p.product_id ?? "").trim();
  if (!id || id.length > 240) return null;
  const name = String(p.name ?? p.title ?? p.productName ?? p.product_name ?? id).trim().slice(0, 120) || id;
  return {
    id, name,
    price: num(p.price ?? p.unitPrice ?? p.unit_price ?? p.priceUsd ?? p.price_usd ?? p.priceUsdt),
    currency: String(p.currency ?? "").trim().slice(0, 10),
    stock: num(p.stock ?? p.available ?? p.quantity),
    auto: p.requiresEmailActivation !== true,
  };
}

export const prodsellerSupply: SupplyAdapter = {
  type: "prodseller",
  label: "ProdSeller",
  async buy({ instance, productId, quantity, idempotencyKey }) {
    const no = stopped(instance);
    if (no) return { outcome: "failed", error: no };
    try {
      const keys = await order(instance, productId, quantity, idempotencyKey);
      return keys.length > 0 ? { outcome: "success", keys } : { outcome: "unknown", error: "empty_delivery" };
    } catch (e) {
      return classify(e);
    }
  },
  async list({ instance }) {
    const no = stopped(instance);
    if (no) throw new Error(no);
    const x = dialectOf(instance);
    if (x) return x.d.list(x.c);
    const rows = await ps.listProducts(creds(instance));
    return rows.slice(0, 1000).map((p) => readSupplyProduct(p as Record<string, unknown>)).filter((p): p is SupplyProduct => !!p);
  },
  async stock({ instance, productId }) {
    if (stopped(instance)) return null;
    try {
      const x = dialectOf(instance);
      if (x) return await x.d.stock(x.c, productId);
      const p = await ps.getProduct(productId, creds(instance));
      const n = Number(p.stock ?? p.available ?? p.quantity ?? NaN);
      return Number.isFinite(n) ? n : null;
    } catch {
      return null;
    }
  },
};

export const prodsellerFulfillment: FulfillmentAdapter = {
  type: "prodseller",
  label: "ProdSeller",
  actions: [{ key: "buy_code", label: "下单即采购一个卡密", description: "付款后向 ProdSeller 买一个卡密直接发给顾客。规格的「上游商品编码」填 ProdSeller 商品 ID。" }],
  async execute(input) {
    const productId = input.upstreamCode || String(input.params.product_id ?? "");
    if (!productId) return { outcome: "manual", reason: "规格没有填写上游商品编码（ProdSeller 商品 ID）" };
    const no = stopped(input.instance);
    if (no) return { outcome: "manual", reason: no };
    try {
      const keys = await order(input.instance, productId, 1, input.idempotencyKey);
      if (keys.length === 0) return { outcome: "unknown", error: "采购成功但没有返回卡密" };
      return { outcome: "success", credential: keys[0]!, externalId: input.idempotencyKey };
    } catch (e) {
      const c = classify(e);
      return c.outcome === "failed" ? { outcome: "failed", error: c.error } : { outcome: "unknown", error: c.error };
    }
  },
};
