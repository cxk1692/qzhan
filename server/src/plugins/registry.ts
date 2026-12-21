import { connectedPay } from "./adapters/connected_pay";
import { managed } from "../core/pay_directory";
// Adapter registry: api_instances.type → adapter. Add a vendor = write an
// adapter and add one line here; then create an instance of that type in the
// admin. Nothing else in the order code changes.
import { eq } from "drizzle-orm";
import { instanceUpstreamProblem, OWNER_SUPPLY_TYPES, upstreamProblem } from "../core/upstream_hosts";
import { currentPlan, kycUnverified } from "../core/plan";
import * as schema from "../schema";
import type { Ctx } from "../space-sdk";
import { configSecret } from "./secrets";
import { manualFulfillment, mockFulfillment } from "./adapters/basic";
import { orbitcardCards, orbitcardFulfillment } from "./adapters/orbitcard";
import { alipayWapPayment, xunhuPayment, zpayPayment, bbpayPayment } from "./adapters/payments";
import { keepsIdempotencyKey, prodsellerFulfillment, prodsellerSupply } from "./adapters/prodseller";
import { zovocardFulfillment } from "./adapters/zovocard";
import { stripeShopPayment } from "./adapters/stripe_shop"; // 2026-11-27: the shop owner's own Stripe account
import { qzhanShopFulfillment } from "./adapters/qzhan_shop"; // 店主之间批发
import type { CardAdapter, FulfillmentAdapter, InstanceInfo, PaymentAdapter, SupplyAdapter } from "./types";

export const FULFILLMENT_ADAPTERS: Record<string, FulfillmentAdapter> = {
  manual: manualFulfillment,
  orbitcard: orbitcardFulfillment,
  zovocard: zovocardFulfillment,
  prodseller: prodsellerFulfillment,
  qzhan_shop: qzhanShopFulfillment,
};
export const CARD_ADAPTERS: Record<string, CardAdapter> = {
  orbitcard: orbitcardCards,
};
export const SUPPLY_ADAPTERS: Record<string, SupplyAdapter> = {
  prodseller: prodsellerSupply,
};
export const PAYMENT_ADAPTERS: Record<string, PaymentAdapter> = {
  epay_alipay: connectedPay("alipay"), epay_wxpay: connectedPay("wxpay"),
  zpay: zpayPayment,
  xunhu: xunhuPayment,
  alipay_wap: alipayWapPayment,
  bbpay: bbpayPayment, // 2026-11-02: the shop owner's own BBpay merchant
  stripe_shop: stripeShopPayment, // 2026-11-27: the shop owner's own Stripe account (never Q站's, which is type "stripe")
};

/**
 * account (their own merchant / Stripe / BBpay), never through Q站. A shop open without its 实名 may only use those; a type that
 * would take the money into Q站 first and settle it later ("qzhan", none today) waits for the 实名. A new type must be listed here
 * (tests/kyc-money.test.ts); one that is not listed counts as "qzhan". */
export const PAYMENT_MONEY_TO: Record<string, "owner" | "qzhan"> = {
  epay_alipay: "owner", epay_wxpay: "owner", zpay: "owner", xunhu: "owner", alipay_wap: "owner", bbpay: "owner", stripe_shop: "owner",
};
export const KYC_PAYMENT_REASON = "kyc_first: 店铺完成实名认证以后才能用这种收款方式";
/** "" = this payment type may be used now; else why not (a shop without its 实名, money that would go through Q站) */
export function paymentKycRefusal(ctx: Ctx, adapterType: string): string {
  return PAYMENT_MONEY_TO[adapterType] === "owner" || !kycUnverified(ctx) ? "" : KYC_PAYMENT_REASON;
}

/** Which gateway handles an order's payment_method ("xunhu_wechat" → xunhu). */
export function paymentAdapterForMethod(methodKey: string): PaymentAdapter | null {
  return Object.values(PAYMENT_ADAPTERS).find((a) => a.methodKeys.includes(methodKey)) ?? null;
}

type InstanceRow = typeof schema.apiInstances.$inferSelect;

function parse(json: string | null | undefined): Record<string, unknown> {
  try {
    const v = JSON.parse(json || "{}");
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * An instance's key pair: the one typed in the admin first; the server's `<envRef>_API_KEY` / `_API_SECRET` only while
 * the admin pair is not complete (2026-11-02 code check 4: the server's used to win, so a key changed in the admin was
 * not used). A pair is taken whole, never one half from each.
 */
export function instanceCreds(config: Record<string, unknown>, envRef: string | null | undefined): { apiKey: string; secret: string; source: "admin" | "server" | "" } {
  const prefix = (envRef || "").trim();
  const admin = { apiKey: configSecret(config, "api_key"), secret: configSecret(config, "api_secret") };
  const server = { apiKey: prefix ? process.env[`${prefix}_API_KEY`] || "" : "", secret: prefix ? process.env[`${prefix}_API_SECRET`] || "" : "" };
  if (admin.apiKey && admin.secret) return { ...admin, source: "admin" };
  if (server.apiKey && server.secret) return { ...server, source: "server" };
  return { apiKey: admin.apiKey || server.apiKey, secret: admin.secret || server.secret, source: "" };
}

/** Keys: see instanceCreds. */
export function instanceInfo(ctx: Ctx, row: InstanceRow): InstanceInfo {
  const config = parse(row.configJson);
  const refused = instanceUpstreamProblem(row.type, row.baseUrl || "", ctx);
  const { apiKey, secret } = instanceCreds(config, row.envRef);
  return {
    key: row.key,
    type: row.type,
    name: row.name,
    mode: row.mode,
    // a hosted shop's old row with an address we do not call falls back to the adapter's own (core/upstream_hosts.ts)
    baseUrl: refused ? "" : row.baseUrl || "",
    // an owner's own supplier that isn't passed never falls back: their key would go to the adapter's own address
    ...(refused && OWNER_SUPPLY_TYPES.has(row.type) ? { blocked: refused.replace(/^[a-z_]+:\s*/, "") } : {}),
    ...(OWNER_SUPPLY_TYPES.has(row.type) ? { bannedWords: currentPlan(ctx).state?.blockedWords ?? [] } : {}),
    apiKey,
    secret,
    config,
    async saveConfig(patch) {
      const db = ctx.db<typeof schema>();
      const fresh = (await db.select().from(schema.apiInstances).where(eq(schema.apiInstances.key, row.key)))[0];
      const merged = { ...parse(fresh?.configJson), ...patch };
      await db.update(schema.apiInstances).set({ configJson: JSON.stringify(merged) }).where(eq(schema.apiInstances.key, row.key));
    },
  };
}

export async function loadInstance(ctx: Ctx, key: string): Promise<InstanceRow | null> {
  if (!key) return null;
  const db = ctx.db<typeof schema>();
  return (await db.select().from(schema.apiInstances).where(eq(schema.apiInstances.key, key)))[0] ?? null;
}

/** The fulfilment adapter for an instance: mock instances always use the drill-only mock. */
export function fulfillmentAdapterFor(row: InstanceRow): FulfillmentAdapter | null {
  if (row.mode !== "live") {
    if (row.type === "manual") return manualFulfillment;
    const cfg = parse(row.configJson);
    return mockFulfillment(String(cfg.mockBehavior ?? cfg.behavior ?? cfg.outcome ?? "success"));
  }
  return FULFILLMENT_ADAPTERS[row.type] ?? null;
}

/**
 * The instance a gateway payment uses: the one the order's payment option was
 * bound to (if it is a live, enabled instance of this gateway), otherwise the
 * first such instance, otherwise null (= the legacy environment variables).
 */
export async function paymentInstanceFor(ctx: Ctx, type: string, preferredKey: string): Promise<InstanceInfo | null> {
  const db = ctx.db<typeof schema>();
  const rows = (await db.select().from(schema.apiInstances).where(eq(schema.apiInstances.type, type)))
    .filter((r) => r.enabled === 1 && r.mode === "live");
  // official Alipay never falls back to another account: only the one chosen (2026-10-21);
  // the fallback never lands on an agent's own instance (合作伙伴自有收款, owner_agent_id > 0)
  const row = rows.find((r) => r.key === preferredKey) ?? (managed(type) || type === "alipay_wap" ? undefined : rows.find((r) => !((r.ownerAgentId ?? 0) > 0)));
  return row ? instanceInfo(ctx, row) : null;
}

/** The owner's own BBpay account (BBpay 续期): an enabled BBpay instance with both keys, a live key before a test one. */
export async function bbpayAccountInstance(ctx: Ctx): Promise<InstanceInfo | null> {
  const db = ctx.db<typeof schema>();
  const rows = (await db.select().from(schema.apiInstances).where(eq(schema.apiInstances.type, "bbpay")))
    .filter((r) => r.enabled === 1 && r.mode === "live" && !((r.ownerAgentId ?? 0) > 0)).map((r) => instanceInfo(ctx, r)).filter((i) => i.apiKey && i.secret);
  return rows.find((i) => i.apiKey.startsWith("bbp_live_")) ?? rows[0] ?? null;
}

/**
 * The supplier for a voucher pool. pool.provider_key is an instance key
 * (preferred: credentials set in the admin) or an adapter type name such as
 * "prodseller" (then its first live instance, else the env credentials).
 */
export async function supplyFor(ctx: Ctx, providerKey: string): Promise<{ adapter: SupplyAdapter; instance: InstanceInfo | null } | null> {
  const key = (providerKey || "").trim();
  const row = key ? await loadInstance(ctx, key) : null;
  if (row) {
    const adapter = SUPPLY_ADAPTERS[row.type];
    if (!adapter || row.enabled !== 1 || row.mode !== "live") return null;
    const instance = instanceInfo(ctx, row);
    return instance.blocked ? null : { adapter, instance };
  }
  const adapter = SUPPLY_ADAPTERS[key.toLowerCase()];
  const db = ctx.db<typeof schema>();
  if (!adapter) {
    // a supplier from 采购方管理 (restock_providers): it speaks the ProdSeller
    // protocol (X-API-Key, /products, /orders) at its own URL, key from the
    // environment variable it names.
    const rp = (await db.select().from(schema.restockProviders).where(eq(schema.restockProviders.key, key)))[0];
    if (!rp || rp.enabled !== 1 || upstreamProblem(rp.baseUrl)) return null;
    const ps = SUPPLY_ADAPTERS.prodseller!;
    const apiKey = (rp.credentialRef && process.env[rp.credentialRef]) || "";
    return {
      adapter: ps,
      instance: { key: rp.key, type: "prodseller", name: rp.name, mode: "live", baseUrl: rp.baseUrl, apiKey, secret: "", config: {}, saveConfig: async () => {} },
    };
  }
  const inst = (await db.select().from(schema.apiInstances).where(eq(schema.apiInstances.type, adapter.type))).find((r) => r.enabled === 1 && r.mode === "live");
  return { adapter, instance: inst ? instanceInfo(ctx, inst) : null };
}

/**
 * 第 10 次核对 J: a restock purchase whose outcome is unclear is asked again by itself only where the same order number comes back as the
 * same order: ProdSeller's own address. Anywhere else the owner checks the supplier's back office and says what happened.
 */
export function supplyKeepsIdempotency(s: { adapter: SupplyAdapter; instance: InstanceInfo | null }): boolean {
  return s.adapter.type === "prodseller" && keepsIdempotencyKey(s.instance);
}

/** Every adapter type and its actions, for the admin's instance / flow editors. */
export function adapterCatalog() {
  const types = new Set([...Object.keys(FULFILLMENT_ADAPTERS), ...Object.keys(CARD_ADAPTERS), ...Object.keys(SUPPLY_ADAPTERS), ...Object.keys(PAYMENT_ADAPTERS)]);
  return [...types].sort().map((type) => ({
    type,
    label: FULFILLMENT_ADAPTERS[type]?.label ?? CARD_ADAPTERS[type]?.label ?? SUPPLY_ADAPTERS[type]?.label ?? PAYMENT_ADAPTERS[type]?.label ?? type,
    fulfillmentActions: (FULFILLMENT_ADAPTERS[type]?.actions ?? []).map((a) => ({ key: a.key, label: a.label, description: a.description, requiredFields: a.requiredFields ?? [] })),
    cardPlatform: !!CARD_ADAPTERS[type],
    supply: !!SUPPLY_ADAPTERS[type],
    payment: PAYMENT_ADAPTERS[type] ? { methodKeys: PAYMENT_ADAPTERS[type]!.methodKeys, defaultFeeRate: PAYMENT_ADAPTERS[type]!.defaultFeeRate } : null,
  }));
}
