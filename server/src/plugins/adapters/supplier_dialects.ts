// 「货源审核」; the address's host says which way of talking we use. Every call still leaves through the 中转 like any owner supplier.
//
// Money: a purchase is "not charged" only where the supplier's own documentation says so for that answer. Anything else (a timeout, a 5xx,
// an answer we can't read, "still in flight") is 结果未知: the owner checks the supplier's back office, nothing asks again by itself.
import { createHash, createHmac } from "node:crypto";
import { isSelfHosted } from "../../core/hosted";
import { installTag } from "../secrets";
import type { SupplyProduct } from "../types";

export type DialectFetch = (url: string, init: RequestInit & { timeoutMs?: number }) => Promise<Response>;
export type DialectConn = { apiKey: string; baseUrl: string; fetch: DialectFetch; /** the 总控台's word list (signed state), on top of SUPPLY_NEVER */ banned?: string[];
  /** the owner's second key, for a supplier that signs its calls (独角数卡 Next): sealed in the shop's config, used only in the shop to sign, never sent */
  secret?: string };
export interface SupplierDialect {
  /** shown to the owner */
  name: string;
  /** the line 「接法：…」 in the 总控台's 货源审核 (default: name) */
  how?: string;
  list(c: DialectConn): Promise<SupplyProduct[]>;
  stock(c: DialectConn, productId: string): Promise<number | null>;
  /** the codes bought; throws an error with a code (see prodseller.ts NOT_CHARGED for the ones that mean nothing was charged) */
  buy(c: DialectConn, a: { productId: string; quantity: number; idempotencyKey: string }): Promise<string[]>;
}

/** what the owner is told 「另外能接的」 */
export const DIALECT_NAMES = "eklas、CupponHub、VenteBot（batman.sarl）、独角数卡 Next 站点对接（网址是 https://对方域名/api/v1/upstream）、异次元发卡店铺对接（网址是 https://对方域名/shared）";

/**
 * these, or of the 总控台's word list, is never offered to the owner and never bought: 接码 / 短信验证码 (禁售清单 10), 实名 / KYC / 证件
 * (8, 11), VPN / 机场 (17), AI 反代 / 破甲 (v0.4). Only what the 禁售清单 itself forbids, so the supplier filter and the shop's own review
 * keep one standard: an overseas account with no real name on it is allowed by item 8, so 成品号 is not a word here.
 */
export const SUPPLY_NEVER = ["接码", "接马", "接短信", "代收短信", "短信验证", "验证码", "sms", "verification code", "phone number", "实名", "kyc", "人脸", "身份证", "护照", "passport",
  "vpn", "机场", "梯子", "翻墙", "proxy", "反代", "逆向", "破甲", "破限", "jailbreak"];
const normWord = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
/** the words of SUPPLY_NEVER and the platform's list that this text has (case and width don't matter, spaces are ignored) */
export function supplyBannedWords(text: string, extra: string[] = []): string[] {
  const t = normWord(text);
  return [...new Set([...SUPPLY_NEVER, ...extra].map((w) => w.trim()).filter(Boolean).filter((w) => t.includes(normWord(w))))];
}
const bannedRefusal = (hit: string[]) => new SupplierError("REFUSED", `这个商品碰到了禁售清单（${hit.join("、")}），不能进货`);

export class SupplierError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SupplierError";
    this.code = code;
  }
}
/** a purchase whose outcome we can't tell */
const UNCLEAR = "UNCLEAR";

const GET_MS = 30_000;
const BUY_MS = 50_000; // an instant order waits while the supplier delivers
async function ask(c: DialectConn, url: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string }): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const ms = init.method === "POST" ? BUY_MS : GET_MS;
  const res = await c.fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(ms), ...(init.method === "POST" ? { timeoutMs: ms - 5_000 } : {}) });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try { const v = JSON.parse(text); json = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null; } catch { json = null; }
  return { status: res.status, json };
}
const num = (v: unknown): number | null => { const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };
const str = (v: unknown, max = 120) => String(v ?? "").trim().slice(0, max);
const codes = (v: unknown): string[] => (Array.isArray(v) ? v : []).filter((k): k is string => typeof k === "string" && !!k.trim()).map((k) => k.trim());
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
function hostOf(url: string): string {
  try { return new URL(url.trim()).hostname.toLowerCase(); } catch { return ""; }
}

// ---------------------------------------------------------------- eklas (https://docs.eklas.dev, Eklas Buyer API v1)
// A Telegram shop. Key in a header, JSON {success, data | error{code}}. POST /orders {product_id, quantity, client_order_id}: the same
// client_order_id gives back the same order; an instant product comes back delivered; delivery_failed = the wallet was refunded.
// Their docs say Bearer; they read X-API-Key too, and the 中转 passes only that one (relay_worker.ts ALLOWED_HEADERS).
const EKLAS_BASE = "https://api.eklas.dev/v1";
type EklasProduct = { id?: unknown; name?: unknown; description?: unknown; price?: unknown; currency?: unknown; in_stock?: unknown; stock?: unknown; unlimited_stock?: unknown; delivery?: unknown; max_quantity?: unknown; requires?: unknown };
/** it can be bought and delivered with nothing more from us: instant, and no 资料 to fill in (a Telegram username, an email) */
const eklasAuto = (p: EklasProduct) => p.delivery === "instant" && (!Array.isArray(p.requires) || p.requires.length === 0);
const eklasStock = (p: EklasProduct): number | null => (p.in_stock === false ? 0 : p.unlimited_stock === true ? null : num(p.stock));
function eklasRefusal(status: number, json: Record<string, unknown> | null): SupplierError {
  const e = obj(json?.error);
  const code = str(e.code, 60), msg = str(e.message, 160) || `HTTP ${status}`;
  if (status === 401) return new SupplierError("BAD_API_KEY", `钥匙不对 (${code || status})`);
  if (status === 402) return new SupplierError("INSUFFICIENT_BALANCE", "eklas 余额不够，先去对方机器人里充值");
  if (status === 404) return new SupplierError("PRODUCT_NOT_FOUND", `eklas 没有这个商品 (${msg})`);
  if (status === 409) return new SupplierError("OUT_OF_STOCK", "eklas 这个商品没货了");
  if (status === 400 || status === 403 || status === 422) return new SupplierError("REFUSED", `eklas 不接这一单：${code || msg}`);
  if (status === 502 && code === "delivery_failed") return new SupplierError("REFUNDED", "eklas 发不出货，已经退回余额");
  if (status === 503 && code === "api_disabled") return new SupplierError("REFUSED", "eklas 关了接口");
  // 429 can mean "an order with this id is still in flight"; 5xx, anything else: it may have been charged
  return new SupplierError(UNCLEAR, `eklas 答 ${status}${code ? ` ${code}` : ""}：${msg}`);
}
export const eklas: SupplierDialect = {
  name: "eklas",
  async list(c) {
    const out: SupplyProduct[] = [];
    for (let page = 1; page <= 10; page++) {
      const r = await ask(c, `${EKLAS_BASE}/products?page=${page}&limit=100`, { method: "GET", headers: { "x-api-key": c.apiKey } });
      if (r.status === 401) throw new SupplierError("BAD_API_KEY", "钥匙不对");
      if (r.status !== 200 || r.json?.success !== true || !Array.isArray(r.json.data)) throw new SupplierError("LIST_FAILED", `eklas 商品列表答 HTTP ${r.status}`);
      for (const p of r.json.data as EklasProduct[]) {
        const id = str(p.id, 40);
        if (!/^\d+$/.test(id)) continue;
        out.push({ id, name: str(p.name) || id, price: num(p.price), currency: str(p.currency, 10) || "USDT", stock: eklasStock(p), auto: eklasAuto(p), about: str(p.description, 1000) });
      }
      const total = num(obj(r.json.meta).total) ?? 0;
      if ((r.json.data as unknown[]).length === 0 || out.length >= total || out.length >= 1000) break;
    }
    return out.slice(0, 1000);
  },
  async stock(c, productId) {
    if (!/^\d+$/.test(productId)) return null;
    const r = await ask(c, `${EKLAS_BASE}/products/${productId}`, { method: "GET", headers: { "x-api-key": c.apiKey } });
    return r.status === 200 && r.json?.success === true ? eklasStock(obj(r.json.data) as EklasProduct) : null;
  },
  async buy(c, a) {
    if (!/^\d+$/.test(a.productId)) throw new SupplierError("PRODUCT_NOT_FOUND", "eklas 的商品编号是数字");
    // first what it is: one that needs 资料 or a person to deliver it can't be bought by itself (nothing is charged yet)
    let g: Awaited<ReturnType<typeof ask>>;
    try { g = await ask(c, `${EKLAS_BASE}/products/${a.productId}`, { method: "GET", headers: { "x-api-key": c.apiKey } }); }
    catch (e) { throw (e as { code?: string }).code === "RELAY_NOT_SENT" ? e : new SupplierError("GET_PRODUCT_FAILED", `eklas 连不上：${e instanceof Error ? e.message : String(e)}`.slice(0, 160)); }
    if (g.status !== 200 || g.json?.success !== true) {
      const e = eklasRefusal(g.status, g.json);
      throw e.code === UNCLEAR ? new SupplierError("GET_PRODUCT_FAILED", e.message) : e; // only a look so far: nothing was bought
    }
    const p = obj(g.json.data) as EklasProduct;
    const hit = supplyBannedWords(`${str(p.name, 300)} ${str(p.description, 1000)}`, c.banned);
    if (hit.length) throw bannedRefusal(hit);
    if (!eklasAuto(p)) throw new SupplierError("NEEDS_EMAIL_ACTIVATION", "eklas 这个商品要填资料或人工发货，不能自动进货");
    if (eklasStock(p) === 0) throw new SupplierError("OUT_OF_STOCK", "eklas 这个商品没货了");
    const max = num(p.max_quantity);
    if (max !== null && max > 0 && a.quantity > max) throw new SupplierError("REFUSED", `eklas 一次最多卖 ${max} 个：把「每次进几张」改到 ${max} 以内`);
    const r = await ask(c, `${EKLAS_BASE}/orders`, { method: "POST", headers: { "x-api-key": c.apiKey, "content-type": "application/json" }, body: JSON.stringify({ product_id: Number(a.productId), quantity: a.quantity, client_order_id: a.idempotencyKey }) });
    if ((r.status === 200 || r.status === 201) && r.json?.success === true) {
      const d = obj(r.json.data);
      if (d.status === "completed") return codes(d.items);
      throw new SupplierError(UNCLEAR, `eklas 收了这一单但还没发货（${str(d.status, 30) || "没说状态"}）：去对方机器人里看订单 ${str(d.id, 30)}`);
    }
    throw eklasRefusal(r.status, r.json);
  },
};

// ---------------------------------------------------------------- CupponHub (https://cupponhub.shop/reseller/api/docs/, Reseller API v1)
// A Telegram shop (@Cupponbot). One address, ?action=…; X-API-Key, and an Idempotency-Key on every purchase (the same key gives back the
// first result). A purchase is one database transaction on their side: a refusal means nothing was taken. Errors {ok:false, error:"code"}.
// Owners tend to copy the 「Reseller Panel」 page; the API is always at /reseller/api/ on the same host.
type CupponProduct = { key?: unknown; name?: unknown; stock?: unknown; price_usdt_from?: unknown; max_quantity?: unknown };
const cupponBase = (c: DialectConn) => `https://${hostOf(c.baseUrl) || "cupponhub.shop"}/reseller/api/`;
async function cupponProducts(c: DialectConn): Promise<CupponProduct[]> {
  const r = await ask(c, `${cupponBase(c)}?action=products`, { method: "GET", headers: { "x-api-key": c.apiKey } });
  if (r.status === 401) throw new SupplierError("BAD_API_KEY", "钥匙不对");
  if (r.status !== 200 || r.json?.ok !== true || !Array.isArray(r.json.products)) throw new SupplierError("LIST_FAILED", `CupponHub 商品列表答 HTTP ${r.status}`);
  return r.json.products as CupponProduct[];
}
export const cupponhub: SupplierDialect = {
  name: "CupponHub",
  async list(c) {
    return (await cupponProducts(c)).map((p) => {
      const id = str(p.key, 120);
      return id ? { id, name: str(p.name) || id, price: num(p.price_usdt_from), currency: "USDT", stock: num(p.stock), auto: true } : null;
    }).filter((p): p is SupplyProduct => !!p).slice(0, 1000);
  },
  async stock(c, productId) {
    try { const p = (await cupponProducts(c)).find((x) => str(x.key, 120) === productId); return p ? num(p.stock) : null; } catch { return null; }
  },
  async buy(c, a) {
    let p: CupponProduct | undefined;
    try { p = (await cupponProducts(c)).find((x) => str(x.key, 120) === a.productId); }
    catch (e) { throw e instanceof SupplierError && e.code === "BAD_API_KEY" ? e : new SupplierError("GET_PRODUCT_FAILED", `CupponHub 连不上：${e instanceof Error ? e.message : String(e)}`.slice(0, 160)); }
    if (!p) throw new SupplierError("PRODUCT_NOT_FOUND", `CupponHub 没有这个商品：${a.productId}`);
    const hit = supplyBannedWords(`${a.productId} ${str(p.name, 300)}`, c.banned);
    if (hit.length) throw bannedRefusal(hit);
    if (num(p.stock) === 0) throw new SupplierError("OUT_OF_STOCK", "CupponHub 这个商品没货了");
    const max = num(p.max_quantity);
    if (max !== null && max > 0 && a.quantity > max) throw new SupplierError("REFUSED", `CupponHub 一次最多卖 ${max} 个：把「每次进几张」改到 ${max} 以内`);
    const r = await ask(c, `${cupponBase(c)}?action=purchase`, { method: "POST", headers: { "x-api-key": c.apiKey, "idempotency-key": a.idempotencyKey, "content-type": "application/json" }, body: JSON.stringify({ product: a.productId, quantity: a.quantity }) });
    if ((r.status === 200 || r.status === 201) && r.json?.ok === true) {
      const o = obj(r.json.order);
      if (o.status === "completed") return codes(o.items);
      throw new SupplierError(UNCLEAR, `CupponHub 收了这一单但没说发货了（${str(o.status, 30) || "没说状态"}）：去对方机器人里看订单 ${str(o.order_id, 60)}`);
    }
    const err = str(r.json?.error, 60);
    if (r.status === 401) throw new SupplierError("BAD_API_KEY", `钥匙不对 (${err || 401})`);
    if (r.status === 402) throw new SupplierError("INSUFFICIENT_BALANCE", "CupponHub 余额不够，先去对方机器人里充值");
    if (r.status === 404) throw new SupplierError("PRODUCT_NOT_FOUND", `CupponHub 没有这个商品 (${err})`);
    // 409 is stock, price, or "this Idempotency-Key was used for something else" (that one may have been charged)
    if (r.status === 409 && /stock/i.test(err)) throw new SupplierError("OUT_OF_STOCK", "CupponHub 这个商品没货了");
    if (r.status === 409 && /price/i.test(err)) throw new SupplierError("REFUSED", "CupponHub 这个商品现在没有价格，不卖");
    if (r.status === 400 || r.status === 413 || r.status === 422 || r.status === 429) throw new SupplierError("REFUSED", `CupponHub 不接这一单：${err || r.status}`);
    throw new SupplierError(UNCLEAR, `CupponHub 答 ${r.status}${err ? ` ${err}` : ""}`);
  },
};

// ---------------------------------------------------------------- VenteBot (batman.sarl, https://batman.sarl/api/swagger/, Reseller API 1.2.0)
// A Telegram shop. X-API-Key (their compatibility header; the 中转 passes only that one), errors
// {success:false, code, message}. POST /orders {product_id, quantity, idempotency_key}: the same key gives back the same order; only
// COMPLETED delivers order.items; PAID_PENDING_DELIVERY is paid and still coming (they say poll every 5–10 s). When a purchase answer is
// unclear, their read-only GET /orders/lookup?idempotency_key= says which: failed_no_charge = nothing was taken, completed = an order
// exists, in_progress / uncertain = 结果未知 (a 404 there doesn't prove no charge). Their 「Muse AI」 top-ups (services[], /muse-buff)
// farm Meta Muse invite rewards: never read, never bought.
const VENTE_BASE = "https://batman.sarl/api/reseller";
type VenteProduct = { id?: unknown; name?: unknown; description?: unknown; price_usd?: unknown; delivery_type?: unknown; stock?: unknown; api_test?: unknown };
type VenteOrder = { id?: unknown; status?: unknown; items?: unknown };
/** delivered with nothing more from us: from their stock or their own supplier; an 「activation」 needs the customer's Telegram ID / email */
const venteAuto = (p: VenteProduct) => p.delivery_type === "stock" || p.delivery_type === "supplier_api";
const venteItems = (o: VenteOrder): string[] => (Array.isArray(o.items) ? o.items : []).map((x) => str(obj(x).account_data, 2000)).filter(Boolean);
const VENTE_POLLS = 4;
const ventePollMs = () => Number(process.env.SA_TEST_SUPPLIER_POLL_MS) || 6_000; // tests only shorten the wait
async function venteProducts(c: DialectConn): Promise<VenteProduct[]> {
  const r = await ask(c, `${VENTE_BASE}/products?lang=zh`, { method: "GET", headers: { "x-api-key": c.apiKey } });
  if (r.status === 401) throw new SupplierError("BAD_API_KEY", `钥匙不对 (${str(r.json?.code, 60) || 401})`);
  if (r.status === 403) throw new SupplierError("BAD_API_KEY", "VenteBot 不让我们用这把钥匙：去对方机器人里把这把钥匙的「IP 白名单」关掉");
  if (r.status !== 200 || r.json?.success !== true || !Array.isArray(r.json.products)) throw new SupplierError("LIST_FAILED", `VenteBot 商品列表答 HTTP ${r.status}`);
  return (r.json.products as VenteProduct[]).filter((p) => p && p.api_test !== true); // their synthetic API test product isn't goods
}
/** an order they took: its codes once COMPLETED; while still coming, look again a few times; anything else is 结果未知 */
async function venteDelivered(c: DialectConn, first: VenteOrder): Promise<string[]> {
  let o = first;
  for (let i = 0; o.status === "PAID_PENDING_DELIVERY" && i < VENTE_POLLS; i++) {
    await Bun.sleep(ventePollMs());
    const id = str(o.id, 30);
    if (!/^\d+$/.test(id)) break;
    try {
      const r = await ask(c, `${VENTE_BASE}/orders/${id}`, { method: "GET", headers: { "x-api-key": c.apiKey } });
      if (r.status === 200 && r.json) o = obj(r.json.order ?? r.json) as VenteOrder;
    } catch { /* a look that failed: look again, or say 结果未知 */ }
  }
  if (o.status === "COMPLETED") return venteItems(o);
  const why = o.status === "PAID_PENDING_DELIVERY" ? "已经付了钱，对方还在发货" : `状态 ${str(o.status, 40) || "没说"}`;
  throw new SupplierError(UNCLEAR, `VenteBot 收了这一单（${why}）：去对方机器人里看订单 ${str(o.id, 30)}`);
}
/** a purchase answer we couldn't read: ask their read-only lookup (it can't buy), and only its failed_no_charge counts as nothing taken */
async function venteLookup(c: DialectConn, idempotencyKey: string, what: string): Promise<string[]> {
  let r: Awaited<ReturnType<typeof ask>>;
  try { r = await ask(c, `${VENTE_BASE}/orders/lookup?idempotency_key=${encodeURIComponent(idempotencyKey)}`, { method: "GET", headers: { "x-api-key": c.apiKey } }); }
  catch { throw new SupplierError(UNCLEAR, `VenteBot ${what}，也查不到这一单（编号 ${idempotencyKey}）`); }
  const res = r.status === 200 && Array.isArray(r.json?.results) ? (r.json.results as unknown[]).map(obj) : [];
  const hit = res.find((x) => x.idempotency_key === idempotencyKey) ?? (res.length === 1 ? res[0] : undefined);
  if (hit?.request_status === "failed_no_charge") throw new SupplierError("REFUSED", `VenteBot 没接这一单，没扣钱（${str(hit.failure_code, 60) || what}）`);
  if (hit?.request_status === "completed" && hit.order) return venteDelivered(c, obj(hit.order) as VenteOrder);
  throw new SupplierError(UNCLEAR, `VenteBot ${what}；查这一单（编号 ${idempotencyKey}）${hit ? `说 ${str(hit.request_status, 30)}` : "没查到"}`);
}
export const ventebot: SupplierDialect = {
  name: "VenteBot",
  async list(c) {
    return (await venteProducts(c)).map((p) => {
      const id = str(p.id, 40);
      return /^\d+$/.test(id) ? { id, name: str(p.name) || id, price: num(p.price_usd), currency: "USD", stock: num(p.stock), auto: venteAuto(p), about: str(p.description, 1000) } : null;
    }).filter((p): p is NonNullable<typeof p> => !!p).slice(0, 1000);
  },
  async stock(c, productId) {
    try { const p = (await venteProducts(c)).find((x) => str(x.id, 40) === productId); return p ? num(p.stock) : null; } catch { return null; }
  },
  async buy(c, a) {
    if (!/^\d+$/.test(a.productId)) throw new SupplierError("PRODUCT_NOT_FOUND", "VenteBot 的商品编号是数字");
    // first what it is (nothing is charged by a look)
    let p: VenteProduct | undefined;
    try { p = (await venteProducts(c)).find((x) => str(x.id, 40) === a.productId); }
    catch (e) { throw (e as { code?: string }).code === "RELAY_NOT_SENT" || (e instanceof SupplierError && e.code === "BAD_API_KEY") ? e : new SupplierError("GET_PRODUCT_FAILED", `VenteBot 连不上：${e instanceof Error ? e.message : String(e)}`.slice(0, 160)); }
    if (!p) throw new SupplierError("PRODUCT_NOT_FOUND", `VenteBot 没有这个商品：${a.productId}`);
    const hit = supplyBannedWords(`${str(p.name, 300)} ${str(p.description, 1000)}`, c.banned);
    if (hit.length) throw bannedRefusal(hit);
    if (!venteAuto(p)) throw new SupplierError("NEEDS_EMAIL_ACTIVATION", "VenteBot 这个商品要填客户的 Telegram ID 或邮箱才能开通，不能自动进货");
    if (num(p.stock) === 0) throw new SupplierError("OUT_OF_STOCK", "VenteBot 这个商品没货了");
    let r: Awaited<ReturnType<typeof ask>>;
    try { r = await ask(c, `${VENTE_BASE}/orders`, { method: "POST", headers: { "x-api-key": c.apiKey, "content-type": "application/json" }, body: JSON.stringify({ product_id: Number(a.productId), quantity: a.quantity, idempotency_key: a.idempotencyKey }) }); }
    catch (e) {
      if ((e as { code?: string }).code === "RELAY_NOT_SENT") throw e; // it never left: nothing was charged
      return venteLookup(c, a.idempotencyKey, `下单没有回音（${e instanceof Error ? e.message.slice(0, 60) : "超时"}）`);
    }
    const code = str(r.json?.code, 60), msg = str(r.json?.message, 160);
    if (r.status === 200 && r.json?.success === true) return venteDelivered(c, obj(r.json.order) as VenteOrder);
    if (r.status === 401) throw new SupplierError("BAD_API_KEY", `钥匙不对 (${code || 401})`);
    if (r.status === 403) throw new SupplierError("BAD_API_KEY", "VenteBot 不让我们用这把钥匙：去对方机器人里把这把钥匙的「IP 白名单」关掉");
    if (r.status === 402) throw new SupplierError("INSUFFICIENT_BALANCE", "VenteBot 余额不够，先去对方机器人里充值");
    if (r.status === 400 || r.status === 422) throw new SupplierError("REFUSED", `VenteBot 不接这一单：${code || msg || r.status}`);
    // 409 (same key still in flight, uncertain, or used for another body), 429, 5xx, an answer we can't read: ask their lookup
    return venteLookup(c, a.idempotencyKey, `答 ${r.status}${code ? ` ${code}` : ""}`);
  },
};

// ---------------------------------------------------------------- 独角数卡 Next 站点对接 (https://dujiao-next-docs.pages.dev/api/integration-open-api)
// An open-source 发卡 shop that each 站长 runs on their own domain, so it is known
// by its address, not by a host: exactly https://<domain>/api/v1/upstream (a trailing slash is fine), on a host 货源审核 passed like any other.
// The owner applies there for an API 凭证, the 站长 approves it, and the owner gets an API Key and a Secret (shown once), both sealed here.
// Every call is signed in the shop: Dujiao-Next-Timestamp (Unix seconds, ±60 s) and Dujiao-Next-Signature = lowercase hex
// HMAC-SHA256(Secret, METHOD\nPATH\nTIMESTAMP\nmd5(body)), PATH from the root and without the query. Only those three headers leave (the
// 中转 and the 出口机 pass them); the Secret itself never leaves the shop and never goes into a log or an error.
// Goods are products with SKUs: we offer each SKU, as 「商品id:规格id」. Money: POST /orders takes it from our balance there at once
// (status paid) and gives no codes; GET /orders/:id has them (fulfillment.payload, text) once delivered. The same downstream_order_no gives
// back the order already made. payment_failed (HTTP 200, ok:false) = the order was cancelled, nothing taken.
const DJ_PATH = "/api/v1/upstream";
const DJ_POLLS = 4;
const djPollMs = () => Number(process.env.SA_TEST_SUPPLIER_POLL_MS) || 6_000; // tests only shorten the wait
/** a 独角数卡 Next 站点对接 address: https and the path exactly /api/v1/upstream, no "contains" */
function isDujiaoNext(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return u.protocol === "https:" && !u.search && !u.hash && !u.username && !u.password && u.pathname.replace(/\/+$/, "") === DJ_PATH;
  } catch { return false; }
}
/** the three headers of a signed call; the Secret is only the HMAC key */
export function dujiaoNextHeaders(apiKey: string, secret: string, method: "GET" | "POST", url: string, body: string, nowMs = Date.now()): Record<string, string> {
  const ts = String(Math.floor(nowMs / 1000));
  const md5 = createHash("md5").update(body, "utf8").digest("hex");
  const signature = createHmac("sha256", secret).update(`${method}\n${new URL(url).pathname}\n${ts}\n${md5}`, "utf8").digest("hex");
  return { "dujiao-next-api-key": apiKey, "dujiao-next-timestamp": ts, "dujiao-next-signature": signature };
}
const djBase = (c: DialectConn) => `${new URL(c.baseUrl.trim()).origin}${DJ_PATH}`;
async function djAsk(c: DialectConn, method: "GET" | "POST", path: string, body?: Record<string, unknown>): Promise<Awaited<ReturnType<typeof ask>>> {
  const url = `${djBase(c)}${path}`;
  const text = body ? JSON.stringify(body) : "";
  const headers = { ...dujiaoNextHeaders(c.apiKey, c.secret ?? "", method, url, text), ...(body ? { "content-type": "application/json" } : {}) };
  return ask(c, url, { method, headers, ...(body ? { body: text } : {}) });
}
const djNeedSecret = (c: DialectConn) => { if (!c.secret) throw new SupplierError("MISSING_API_KEY", "独角数卡 Next 要填 API Key 和 Secret 两个：点「设置」把 Secret 填上"); };
const DJ_AUTH: Record<string, string> = {
  missing_auth_headers: "对方没收到签名",
  invalid_timestamp: "对方说时间格式不对",
  timestamp_expired: "对方说时间差太多（超过 60 秒），请联系平台",
  invalid_signature: "Secret 不对（签名对不上）：在对方店里重新生成一对，API Key 和 Secret 一起换上",
  invalid_api_key: "API Key 不对，或者对方站长还没审核通过你的 API 凭证",
  user_disabled: "对方把你的账号停用了",
};
/** what a refusal means; UNCLEAR when their documentation doesn't say nothing was taken */
function djError(status: number, json: Record<string, unknown> | null): SupplierError {
  const code = str(json?.error_code, 60), msg = str(json?.error_message, 160);
  if (Object.hasOwn(DJ_AUTH, code)) return new SupplierError("BAD_API_KEY", DJ_AUTH[code]!);
  if (status === 401 || status === 403) return new SupplierError("BAD_API_KEY", `对方不认这把钥匙（${code || status}）：API Key、Secret 填对没有，对方站长审核通过没有`);
  if (code === "insufficient_balance") return new SupplierError("INSUFFICIENT_BALANCE", "独角数卡 Next 那边余额不够，先去对方店里充值");
  if (code === "insufficient_stock") return new SupplierError("OUT_OF_STOCK", "独角数卡 Next 这个商品没货了");
  if (code === "product_not_found" || code === "product_unavailable" || code === "sku_unavailable") return new SupplierError("PRODUCT_NOT_FOUND", `独角数卡 Next 没有这个商品或规格，或者下架了（${code}）`);
  if (code === "payment_failed") return new SupplierError("REFUSED", "独角数卡 Next 扣款没成功，对方已经取消这一单，没扣钱");
  if (code === "bad_request" || code === "invalid_callback_url") return new SupplierError("REFUSED", `独角数卡 Next 不接这一单：${msg || code}`);
  return new SupplierError(UNCLEAR, `独角数卡 Next 答 ${status}${code ? ` ${code}` : ""}${msg ? `：${msg}` : ""}`);
}
type DjSku = { id?: unknown; spec_values?: unknown; price_amount?: unknown; member_price?: unknown; stock_status?: unknown; stock_quantity?: unknown; is_active?: unknown };
type DjProduct = { id?: unknown; title?: unknown; description?: unknown; price_amount?: unknown; member_price?: unknown; fulfillment_type?: unknown; manual_form_schema?: unknown; is_active?: unknown; skus?: unknown };
/** their texts can be one string or one per language */
function djText(v: unknown, max = 120): string {
  if (typeof v === "string") return str(v, max);
  const o = obj(v);
  return str(o["zh-CN"] ?? o["zh-cn"] ?? o.zh ?? o["zh-TW"] ?? o["zh-tw"] ?? Object.values(o).find((x) => typeof x === "string"), max);
}
const djSpec = (k: DjSku) => Object.values(obj(k.spec_values)).map((v) => djText(v, 60)).filter(Boolean).join(" ");
const djSkus = (p: DjProduct): DjSku[] => (Array.isArray(p.skus) ? p.skus : []).map((k) => obj(k) as DjSku);
const DJ_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** delivered by itself: auto, and no form for the buyer to fill in */
function djAuto(p: DjProduct): boolean {
  const f = p.manual_form_schema;
  const form = Array.isArray(f) ? f.length > 0 : Array.isArray(obj(f).fields) ? (obj(f).fields as unknown[]).length > 0 : false;
  return p.fulfillment_type === "auto" && !form;
}
const djStock = (k: DjSku): number | null => { if (k.stock_status === "out_of_stock") return 0; const n = num(k.stock_quantity); return n === null || n < 0 ? null : n; };
const djPrice = (p: DjProduct, k: DjSku) => num(k.member_price) ?? num(k.price_amount) ?? num(p.member_price) ?? num(p.price_amount);
function djName(p: DjProduct, k: DjSku): string {
  const title = djText(p.title) || str(p.id, 40), spec = djSpec(k);
  return (spec && spec !== title ? `${title}（${spec}）` : title).slice(0, 120);
}
const djAbout = (p: DjProduct, k: DjSku) => `${djText(p.description, 1000)} ${djSpec(k)}`.trim();
/** 「商品id:规格id」 */
function djId(id: string): { pid: string; sku: string } | null {
  const [pid = "", sku = "", ...rest] = id.split(":");
  return !rest.length && DJ_ID.test(pid) && DJ_ID.test(sku) ? { pid, sku } : null;
}
/** our order number there: the shop's own id first, so two shops of one owner with one key never get each other's order back */
/** the shop part of an order number we send a supplier: the hosted shop's own id; in the open-source version (every shop is "self") this install's tag */
function shopTag(): string {
  const id = (process.env.SA_SHOP_ID ?? "").trim().replace(/[^a-z0-9-]/gi, "").slice(0, 30) || "shop";
  return isSelfHosted() ? `${id}${installTag()}`.slice(0, 30) : id;
}
const djOrderNo = (key: string) => `qz-${shopTag()}-${key}`.slice(0, 64);
async function djProduct(c: DialectConn, pid: string): Promise<DjProduct> {
  let g: Awaited<ReturnType<typeof ask>>;
  try { g = await djAsk(c, "GET", `/products/${encodeURIComponent(pid)}`); }
  catch (e) { throw (e as { code?: string }).code === "RELAY_NOT_SENT" ? e : new SupplierError("GET_PRODUCT_FAILED", `独角数卡 Next 连不上：${e instanceof Error ? e.message : String(e)}`.slice(0, 160)); }
  if (g.status === 200 && g.json?.ok === true) return obj(g.json.product) as DjProduct;
  const e = djError(g.status, g.json);
  throw e.code === UNCLEAR ? new SupplierError("GET_PRODUCT_FAILED", e.message) : e; // only a look so far: nothing was bought
}
/** an order they took: its codes once delivered; while paid / being delivered, look again a few times; anything else is 结果未知 */
async function djDelivered(c: DialectConn, orderId: string, orderNo: string, quantity: number): Promise<string[]> {
  let status = "paid";
  for (let i = 0; i < DJ_POLLS; i++) {
    await Bun.sleep(djPollMs());
    let r: Awaited<ReturnType<typeof ask>>;
    try { r = await djAsk(c, "GET", `/orders/${encodeURIComponent(orderId)}`); } catch { continue; } // a look that failed: look again, or say 结果未知
    if (r.status !== 200 || r.json?.ok !== true) continue;
    status = str(r.json.status, 30);
    if (status === "delivered" || status === "completed") {
      const f = obj(r.json.fulfillment);
      const payload = typeof f.payload === "string" ? f.payload.trim() : "";
      if (!payload) throw new SupplierError(UNCLEAR, `独角数卡 Next 说发货了，但没有给卡密内容：去对方店里看订单 ${orderNo}`);
      if (quantity === 1) return [payload.slice(0, 2000)];
      const lines = payload.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      if (lines.length === quantity) return lines.map((x) => x.slice(0, 2000));
      throw new SupplierError(UNCLEAR, `独角数卡 Next 发来 ${lines.length} 行，买的是 ${quantity} 个，对不上：去对方店里看订单 ${orderNo}`);
    }
    if (status !== "paid" && status !== "fulfilling" && status !== "pending_payment") break; // partially_delivered, canceled, …: a person looks
  }
  const why = status === "paid" || status === "fulfilling" ? "已经扣了钱，对方还在发货" : status === "canceled" ? "对方把它取消了，钱退没退要去对方店里看" : `状态 ${status || "没说"}`;
  throw new SupplierError(UNCLEAR, `独角数卡 Next 收了这一单（${why}）：去对方店里看订单 ${orderNo}`);
}
export const dujiaoNext: SupplierDialect = {
  name: "独角数卡 Next",
  how: "独角数卡 Next 站点对接",
  async list(c) {
    djNeedSecret(c);
    const ping = await djAsk(c, "POST", "/ping");
    if (ping.status !== 200 || ping.json?.ok !== true) {
      const e = djError(ping.status, ping.json);
      throw e.code === "BAD_API_KEY" ? e : new SupplierError("LIST_FAILED", `独角数卡 Next 连不上（${e.message}）`);
    }
    const currency = str(ping.json.currency, 10) || "CNY";
    const out: SupplyProduct[] = [];
    for (let page = 1; page <= 20 && out.length < 1000; page++) {
      const r = await djAsk(c, "GET", `/products?page=${page}&page_size=100`);
      if (r.status !== 200 || r.json?.ok !== true || !Array.isArray(r.json.items)) {
        const e = djError(r.status, r.json);
        throw e.code === "BAD_API_KEY" ? e : new SupplierError("LIST_FAILED", `独角数卡 Next 商品列表答 HTTP ${r.status}`);
      }
      const items = (r.json.items as unknown[]).map((p) => obj(p) as DjProduct);
      for (const p of items) {
        const pid = str(p.id, 40);
        if (!DJ_ID.test(pid) || p.is_active === false) continue;
        for (const k of djSkus(p)) {
          const sku = str(k.id, 40);
          if (!DJ_ID.test(sku) || k.is_active === false) continue;
          out.push({ id: `${pid}:${sku}`, name: djName(p, k), price: djPrice(p, k), currency, stock: djStock(k), auto: djAuto(p), about: djAbout(p, k) });
        }
      }
      const total = num(r.json.total) ?? 0;
      if (items.length < 100 || page * 100 >= total) break;
    }
    return out.slice(0, 1000);
  },
  async stock(c, productId) {
    const id = djId(productId);
    if (!id || !c.secret) return null;
    try { const k = djSkus(await djProduct(c, id.pid)).find((x) => str(x.id, 40) === id.sku); return k ? djStock(k) : null; } catch { return null; }
  },
  async buy(c, a) {
    djNeedSecret(c);
    const id = djId(a.productId);
    if (!id) throw new SupplierError("PRODUCT_NOT_FOUND", "独角数卡 Next 的商品编号是「商品:规格」，在「用在哪些商品」里从列表选");
    // first what it is (nothing is charged by a look)
    const p = await djProduct(c, id.pid);
    const k = djSkus(p).find((x) => str(x.id, 40) === id.sku);
    if (!k || p.is_active === false || k.is_active === false) throw new SupplierError("PRODUCT_NOT_FOUND", `独角数卡 Next 没有这个规格，或者下架了：${a.productId}`);
    const hit = supplyBannedWords(`${djText(p.title, 300)} ${djAbout(p, k)}`, c.banned);
    if (hit.length) throw bannedRefusal(hit);
    if (!djAuto(p)) throw new SupplierError("NEEDS_EMAIL_ACTIVATION", "独角数卡 Next 这个商品是人工发货或要填资料，不能自动进货");
    const left = djStock(k);
    if (left !== null && left < a.quantity) throw new SupplierError("OUT_OF_STOCK", left === 0 ? "独角数卡 Next 这个商品没货了" : `独角数卡 Next 这个商品只剩 ${left} 个：把「每次进几张」改到 ${left} 以内`);
    const orderNo = djOrderNo(a.idempotencyKey);
    let r: Awaited<ReturnType<typeof ask>>;
    try { r = await djAsk(c, "POST", "/orders", { sku_id: /^\d+$/.test(id.sku) ? Number(id.sku) : id.sku, quantity: a.quantity, downstream_order_no: orderNo }); }
    catch (e) {
      if ((e as { code?: string }).code === "RELAY_NOT_SENT") throw e; // it never left: nothing was charged
      throw new SupplierError(UNCLEAR, `独角数卡 Next 下单没有回音（${e instanceof Error ? e.message.slice(0, 60) : "超时"}）：去对方店里看有没有订单 ${orderNo}`);
    }
    if (r.status === 200 && r.json?.ok === true) {
      const orderId = str(r.json.order_id, 40);
      if (!DJ_ID.test(orderId)) throw new SupplierError(UNCLEAR, `独角数卡 Next 收了这一单，但没说订单编号：去对方店里看订单 ${orderNo}`);
      return djDelivered(c, orderId, str(r.json.order_no, 60) || orderNo, a.quantity);
    }
    throw djError(r.status, r.json);
  },
};

// ---------------------------------------------------------------- 异次元发卡 (acg-faka) 店铺对接, the 「对接」 one 异次元 shop uses to buy from another
// The owner opens an account in the other shop and finds its 「商户 ID」 and 「商户密钥」 on the account page (用户中心 › 个人资料). Every call is a form POST to
// https://对方域名/shared/…, with app_id = 商户ID and sign = md5 of the sorted non-empty fields "k=v&…" + "&key=" + 密钥; the 密钥 itself is
// never sent. Answers are {code: 200, msg, data}. A trade is paid from our balance there; the cards come back in data.secret, one per line.
// Money: only the refusals their code makes before it takes the balance (no balance, no stock, 停售, 最少 / 最多, a wrong key) are "not
// charged"; any other answer to a trade is 结果未知. Their trade takes our request_no and refuses a second one with it, and newer versions
// (3.8.6+) find that order again by it (/shared/commodity/queryByRequest).
const YC_PATH = "/shared";
/** a 异次元 店铺对接 address: https and the path exactly /shared */
function isYiciyuan(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return u.protocol === "https:" && !u.search && !u.hash && !u.username && !u.password && u.pathname.replace(/\/+$/, "") === YC_PATH;
  } catch { return false; }
}
/** PHP's urldecode: "+" is a space and %XX a byte; anything else as it is */
function phpUrldecode(s: string): string {
  const bytes: number[] = [];
  const raw = Buffer.from(s, "utf8");
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i]!;
    const hex = b === 0x25 && i + 2 < raw.length ? raw.subarray(i + 1, i + 3).toString("latin1") : "";
    if (b === 0x2b) bytes.push(0x20);
    else if (/^[0-9a-fA-F]{2}$/.test(hex)) { bytes.push(parseInt(hex, 16)); i += 2; }
    else bytes.push(b);
  }
  return Buffer.from(bytes).toString("utf8");
}
/**
 * their signature: fields sorted by name, empty ones left out, "k=v" joined by "&", then "&key=密钥", md5 hex. They urldecode that whole
 * line after encoding the fields, so the fields come out as they are and only the 密钥 part is decoded (a "+" in it counts as a space).
 */
export function yiciyuanSign(fields: Record<string, string>, secret: string): string {
  const line = Object.keys(fields).filter((k) => k !== "sign" && fields[k] !== "").sort().map((k) => `${k}=${fields[k]}`).join("&");
  return createHash("md5").update(`${line}&key=${phpUrldecode(secret)}`, "utf8").digest("hex");
}
const YC_MS = 30_000;
const YC_ITEMS_MS = 90_000; // the whole goods tree of a big shop: several MB
const ycNeedSecret = (c: DialectConn) => { if (!c.secret) throw new SupplierError("MISSING_API_KEY", "异次元要填商户 ID 和商户密钥两个：点「设置」把商户密钥填上"); };
type YcAnswer = { status: number; code: number | null; msg: string; data: unknown };
async function ycAsk(c: DialectConn, path: string, data: Record<string, string>, ms = YC_MS): Promise<YcAnswer> {
  const fields: Record<string, string> = { ...data, app_id: c.apiKey };
  fields.sign = yiciyuanSign(fields, c.secret ?? "");
  const res = await c.fetch(`${new URL(c.baseUrl.trim()).origin}${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(fields).toString(), redirect: "error", signal: AbortSignal.timeout(ms), timeoutMs: ms - 5_000 });
  const text = await res.text();
  let j: Record<string, unknown> = {};
  try { j = obj(JSON.parse(text)); } catch { j = {}; }
  return { status: res.status, code: num(j.code), msg: str(String(j.msg ?? "").replace(/<[^>]*>/g, ""), 200), data: j.data };
}
const YC_KEY_WORDS = ["商户ID不存在", "密钥错误"];
const ycKeyRefusal = (a: YcAnswer) => a.code !== 200 && YC_KEY_WORDS.some((w) => a.msg.includes(w)) ? new SupplierError("BAD_API_KEY", a.msg.includes("密钥") ? "商户密钥不对：到对方店的用户中心看「商户密钥」，重置过的话要换上新的" : "商户 ID 不对：填对方店用户中心里的「商户 ID」") : null;
/** a refusal of a trade that their code makes before our balance is touched; null = we can't tell */
function ycTradeRefusal(a: YcAnswer): SupplierError | null {
  const m = a.msg;
  const key = ycKeyRefusal(a);
  if (key) return key;
  if (m.includes("余额不足")) return new SupplierError("INSUFFICIENT_BALANCE", "异次元那边余额不够，先去对方店里充值");
  if (m.includes("库存不足")) return new SupplierError("OUT_OF_STOCK", "异次元这个商品没货了");
  if (/商品不存在|未开放对接|已停售|此商品类型不存在|SKU不存在/.test(m)) return new SupplierError("PRODUCT_NOT_FOUND", `异次元没有这个商品，或者不卖了：${m}`);
  if (/最少购买|最多购买/.test(m)) return new SupplierError("REFUSED", `异次元说：${m}。把「每次进几张」改一下`);
  if (m.includes("对接白名单")) return new SupplierError("REFUSED", "对方账号开了对接白名单：去对方会员中心把你服务器的 IP 加进白名单");
  return null;
}
type YcItem = { code?: unknown; name?: unknown; description?: unknown; price?: unknown; user_price?: unknown; status?: unknown; delivery_way?: unknown; stock?: unknown; config?: unknown; widget?: unknown; minimum?: unknown; maximum?: unknown };
const YC_CODE = /^[A-Za-z0-9]{1,40}$/;
/** their config is ini text ("[category]" then "名字=价格" lines) or, from newer answers, already an object */
function ycConfig(v: unknown): Record<string, Record<string, string>> {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const out: Record<string, Record<string, string>> = {};
    for (const [sec, body] of Object.entries(v as Record<string, unknown>)) {
      out[sec] = {};
      for (const [k, x] of Object.entries(obj(body))) out[sec]![k] = typeof x === "object" ? JSON.stringify(x) : String(x ?? "");
    }
    return out;
  }
  const out: Record<string, Record<string, string>> = {};
  let sec = "";
  for (const line of String(v ?? "").split(/[\r\n]+/)) {
    if (!line.trim()) continue;
    const head = /\[(.*?)\]$/.exec(line);
    if (head) { sec = head[1]!; out[sec] ??= {}; continue; }
    const at = line.indexOf("=");
    if (sec && at > 0) out[sec]![line.slice(0, at)] = line.slice(at + 1);
  }
  return out;
}
/** 种类 (their 「race」): name → price; {} = a plain item */
const ycRaces = (p: YcItem): Record<string, string> => ycConfig(p.config).category ?? {};
/** what the buyer would have to fill in: their widget list, less the "custom" ones they don't ask for */
function ycAsks(p: YcItem): boolean {
  let w: unknown = p.widget;
  if (typeof w === "string") { try { w = w.trim() ? JSON.parse(w) : []; } catch { return true; } }
  return (Array.isArray(w) ? w : Object.values(obj(w))).some((x) => obj(x).type !== "custom");
}
/** delivered by itself: from its own cards, nothing to fill in, no 多规格 to choose */
const ycAuto = (p: YcItem) => num(p.delivery_way) === 0 && !ycAsks(p) && !ycConfig(p.config).sku;
const ycText = (v: unknown, max: number) => str(String(v ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " "), max);
const ycName = (p: YcItem, race: string) => { const n = ycText(p.name, 120) || str(p.code, 40); return (race ? `${n}（${race.slice(0, 60)}）` : n).slice(0, 120); };
/** the price an account pays from the list: the 种类's own, else 会员价, else the price (their group prices can make it lower) */
const ycPrice = (p: YcItem, race: string): number | null => (race ? num(ycRaces(p)[race]) : (num(p.user_price) ?? 0) > 0 ? num(p.user_price) : num(p.price));
/** 「商品code」 or 「商品code:种类」 */
function ycId(id: string): { code: string; race: string } | null {
  const at = id.indexOf(":");
  const code = at < 0 ? id : id.slice(0, at), race = at < 0 ? "" : id.slice(at + 1);
  return YC_CODE.test(code) && race.length <= 60 ? { code, race } : null;
}
/** their item answer: one item (3.1.2+), or a tree of categories (3.1.1 and older), from which the one with our code */
function ycUnwrap(data: unknown, code: string): YcItem | null {
  const d = obj(data);
  if ("name" in d || "price" in d) return d as YcItem;
  for (const g of Array.isArray(data) ? data : Object.values(d)) for (const x of Array.isArray(obj(g).children) ? (obj(g).children as unknown[]) : []) if (str(obj(x).code, 40) === code) return obj(x) as YcItem;
  return null;
}
async function ycItem(c: DialectConn, code: string): Promise<YcItem> {
  let a: YcAnswer;
  try { a = await ycAsk(c, "/shared/commodity/item", { code, sharedCode: code }); }
  catch (e) { throw new SupplierError("GET_PRODUCT_FAILED", `异次元连不上：${e instanceof Error ? e.message : String(e)}`.slice(0, 160)); }
  const key = ycKeyRefusal(a);
  if (key) throw key;
  if (a.code !== 200) throw new SupplierError(/商品不存在|未开放对接/.test(a.msg) ? "PRODUCT_NOT_FOUND" : "GET_PRODUCT_FAILED", `异次元答${a.msg ? `：${a.msg}` : ` HTTP ${a.status}`}`);
  const p = ycUnwrap(a.data, code);
  if (!p) throw new SupplierError("PRODUCT_NOT_FOUND", `异次元没有这个商品：${code}`);
  return p;
}
async function ycStock(c: DialectConn, code: string, race: string): Promise<number | null> {
  const a = await ycAsk(c, "/shared/commodity/stock", { code, race });
  if (a.code === 200) { const n = num(obj(a.data).stock); return n === null || n < 0 ? null : n; }
  if (a.status !== 404 && a.status !== 405) return null;
  // older versions: no stock call; their inventory answers the cards left
  const b = await ycAsk(c, "/shared/commodity/inventory", { sharedCode: code, race });
  const n = b.code === 200 ? num(obj(b.data).count) : null;
  return n === null || n < 0 ? null : n;
}
/** our request number there: letters and digits only, at most 32; this install and this order, so asking again finds the same order */
const ycRequestNo = (key: string) => createHash("md5").update(`qz-${shopTag()}-${key}`, "utf8").digest("hex");
/** the cards of an answer we take as delivered, or 结果未知 */
function ycCards(d: Record<string, unknown>, quantity: number, requestNo: string): string[] {
  const where = `去对方店里「购买记录」看这一单（请求号 ${requestNo}）`;
  if ("delivery_status" in d && num(d.delivery_status) !== 1) throw new SupplierError(UNCLEAR, `异次元收了这一单，还没发货：${where}`);
  const secret = typeof d.secret === "string" ? d.secret.trim() : "";
  if (!secret) throw new SupplierError(UNCLEAR, `异次元说成交了，但没有给卡密：${where}`);
  if (quantity === 1) return [secret.slice(0, 2000)];
  const lines = secret.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (lines.length === quantity) return lines.map((x) => x.slice(0, 2000));
  throw new SupplierError(UNCLEAR, `异次元发来 ${lines.length} 行，买的是 ${quantity} 个，对不上：${where}`);
}
export const yiciyuan: SupplierDialect = {
  name: "异次元发卡",
  how: "异次元发卡店铺对接",
  async list(c) {
    ycNeedSecret(c);
    let hello: YcAnswer;
    try { hello = await ycAsk(c, "/shared/authentication/connect", {}); }
    catch (e) { throw new SupplierError("LIST_FAILED", `异次元连不上：${e instanceof Error ? e.message : String(e)}`.slice(0, 160)); }
    const key = ycKeyRefusal(hello);
    if (key) throw key;
    if (hello.code !== 200) throw new SupplierError("LIST_FAILED", hello.code === null ? `异次元没有正常回答（HTTP ${hello.status}）：网址是不是 https://对方域名/shared，对方有没有防火墙挡住` : `异次元答：${hello.msg}`);
    const r = await ycAsk(c, "/shared/commodity/items", {}, YC_ITEMS_MS);
    if (r.code !== 200) throw new SupplierError("LIST_FAILED", `异次元商品列表答${r.msg ? `：${r.msg}` : ` HTTP ${r.status}`}`);
    const out: SupplyProduct[] = [];
    for (const g of Array.isArray(r.data) ? r.data : Object.values(obj(r.data))) {
      for (const x of Array.isArray(obj(g).children) ? (obj(g).children as unknown[]) : []) {
        const p = obj(x) as YcItem, code = str(p.code, 40);
        if (!YC_CODE.test(code) || (p.status !== undefined && num(p.status) !== 1)) continue;
        const races = Object.keys(ycRaces(p)).filter((k) => k.length <= 60);
        const about = ycText(p.description, 1000), auto = ycAuto(p);
        if (!races.length) out.push({ id: code, name: ycName(p, ""), price: ycPrice(p, ""), currency: "CNY", stock: num(p.stock), auto, about });
        // the stock in the list is all 种类 together: unknown for one
        else for (const race of races) out.push({ id: `${code}:${race}`, name: ycName(p, race), price: ycPrice(p, race), currency: "CNY", stock: num(p.stock) === 0 ? 0 : null, auto, about });
        if (out.length >= 1000) return out.slice(0, 1000);
      }
    }
    return out;
  },
  async stock(c, productId) {
    const id = ycId(productId);
    if (!id || !c.secret) return null;
    try { return await ycStock(c, id.code, id.race); } catch { return null; }
  },
  async buy(c, a) {
    ycNeedSecret(c);
    const id = ycId(a.productId);
    if (!id) throw new SupplierError("PRODUCT_NOT_FOUND", "异次元的商品编号是商品的对接 CODE（有种类的是「CODE:种类」），在「用在哪些商品」里从列表选");
    // first what it is (nothing is charged by a look)
    const p = await ycItem(c, id.code);
    if (p.status !== undefined && num(p.status) !== 1) throw new SupplierError("PRODUCT_NOT_FOUND", `异次元这个商品停售了：${id.code}`);
    const races = ycRaces(p);
    if (Object.keys(races).length ? !Object.hasOwn(races, id.race) : id.race !== "") throw new SupplierError("PRODUCT_NOT_FOUND", `异次元这个商品没有这个种类：${a.productId}`);
    const hit = supplyBannedWords(`${ycText(p.name, 300)} ${ycText(p.description, 1000)} ${id.race}`, c.banned);
    if (hit.length) throw bannedRefusal(hit);
    if (!ycAuto(p)) throw new SupplierError("NEEDS_EMAIL_ACTIVATION", "异次元这个商品是人工发货、要填资料或者要选规格，不能自动进货");
    const min = num(p.minimum) ?? 0, max = num(p.maximum) ?? 0;
    if (min > 0 && a.quantity < min) throw new SupplierError("REFUSED", `异次元这个商品最少买 ${min} 个：把「每次进几张」改到 ${min} 以上`);
    if (max > 0 && a.quantity > max) throw new SupplierError("REFUSED", `异次元这个商品一次最多买 ${max} 个：把「每次进几张」改到 ${max} 以内`);
    let left: number | null = null;
    try { left = await ycStock(c, id.code, id.race); } catch { left = null; }
    if (left !== null && left < a.quantity) throw new SupplierError("OUT_OF_STOCK", left === 0 ? "异次元这个商品没货了" : `异次元这个商品只剩 ${left} 个：把「每次进几张」改到 ${left} 以内`);
    const requestNo = ycRequestNo(a.idempotencyKey);
    let r: YcAnswer;
    try {
      r = await ycAsk(c, "/shared/commodity/trade", { shared_code: id.code, race: id.race, num: String(a.quantity), card_id: "0", device: "0", password: "", contact: `qz${requestNo.slice(0, 16)}`, request_no: requestNo }, 50_000);
    } catch (e) {
      throw new SupplierError(UNCLEAR, `异次元下单没有回音（${e instanceof Error ? e.message.slice(0, 60) : "超时"}）：去对方店里「购买记录」看有没有这一单（请求号 ${requestNo}）`);
    }
    if (r.code === 200) return ycCards(obj(r.data), a.quantity, requestNo);
    if (/request ID already exists/i.test(r.msg)) {
      // asked before and taken there: get that order back, never buy again
      const q = await ycAsk(c, "/shared/commodity/queryByRequest", { request_no: requestNo }).catch(() => null);
      const d = obj(q?.data);
      if (q?.code === 200 && d.found === true && num(d.status) === 1) return ycCards(d, a.quantity, requestNo);
      throw new SupplierError(UNCLEAR, `异次元说这一单以前已经下过了，但拿不回卡密：去对方店里「购买记录」看（请求号 ${requestNo}）`);
    }
    if (r.code !== null) { const no = ycTradeRefusal(r); if (no) throw no; }
    throw new SupplierError(UNCLEAR, `异次元答${r.msg ? `：${r.msg}` : ` HTTP ${r.status}`}，扣没扣钱说不清：去对方店里「购买记录」看（请求号 ${requestNo}）`);
  },
};

/** the line 「接法：…」 for an address in the 总控台's 货源审核 */
export function supplierHow(baseUrl: string | null | undefined): string {
  const d = dialectFor(baseUrl);
  return d ? d.how ?? d.name : "ProdSeller 协议";
}
/** why 开始用 / 测试 didn't work, for the owner */
export function supplierFailNote(e: unknown, baseUrl: string | null | undefined): string {
  const code = (e as { code?: string } | null)?.code ?? "", msg = e instanceof Error ? e.message : String(e);
  if (code === "BAD_API_KEY") return `钥匙不对，对方拒绝了${e instanceof SupplierError && !msg.startsWith("钥匙不对") ? `：${msg.slice(0, 120)}` : ""}`;
  if (code === "MISSING_API_KEY" && e instanceof SupplierError) return msg.slice(0, 160);
  return `连不上${baseUrl ? `，或者对方的接口和 ProdSeller 不一样（另外已经能接：${DIALECT_NAMES}）` : ""}：${msg.slice(0, 120)}`;
}

/**
 * The way of talking for an owner's supplier address; null = the ProdSeller protocol. The host has to be exactly theirs: no
 * "contains" or "ends with", so api.eklas.dev.example.com or www.cupponhub.shop are not them (and were passed, if at all, as other hosts).
 * 独角数卡 Next (any host) is known by the exact path /api/v1/upstream, 异次元发卡 by /shared.
 */
export function dialectFor(baseUrl: string | null | undefined): SupplierDialect | null {
  const h = hostOf(baseUrl ?? "");
  if (h === "api.eklas.dev") return eklas;
  if (h === "cupponhub.shop") return cupponhub;
  if (h === "batman.sarl") return ventebot;
  // 独角数卡 Next runs on each 站长's own domain: its whole path says so; the host is still passed in 货源审核 like any other
  if (h && isDujiaoNext(baseUrl ?? "")) return dujiaoNext;
  // 异次元发卡 likewise: on the 站长's own domain, known by the path /shared
  if (h && isYiciyuan(baseUrl ?? "")) return yiciyuan;
  return null;
}
