// 货源平台 › 用在哪些商品.
// docs/refactor/supply-bind-2026-11-10.md.
//
// in 总控台 「货源审核」) is used by a product in one of two ways, and by one platform at a time:
//   pool  — 自动发卡密 from the product's own 卡密库存; when it runs low the platform sells it a batch (restock_tasks, jobs restock-run)
//   order — every paid order buys one code from the platform (a 发货方式 bound to the instance; the step buys spec.upstream_code)
// Nothing is stored about the binding itself: it is read back from the pool and the product's 发货方式, so the other pages that change
// those (商品, 卡密库存) never disagree with this one.
//
// Money: a binding only sets things up. Buying goes through the paths that were there (restock tasks with their daily cap and their
// 「结果不明 → 不再买」 rule; the order step with its idempotency key), and a supplier that isn't passed is never called.
import { and, asc, eq, inArray } from "drizzle-orm";
import { audit, availableCodesForSpec, checkScope, maybeQueueRestockTask, resolveSpecOptions, restockDoubtOut, restockDoubts, snapshot } from "../actions";
import { now, settingRaw } from "../core/db";
import { HOSTED_DELIVERY_METHODS } from "../core/hosted";
import { instanceUpstreamProblem, OWNER_SUPPLY_TYPES, supplyUpstreamReview } from "../core/upstream_hosts";
import { instanceInfo, SUPPLY_ADAPTERS } from "../plugins/registry";
import { supplierFailNote, supplyBannedWords } from "../plugins/adapters/supplier_dialects";
import { currentPlan } from "../core/plan";
import type { SupplyProduct } from "../plugins/types";
import * as schema from "../schema";
import { defineAction, z, type Ctx } from "../space-sdk";

type InstanceRow = typeof schema.apiInstances.$inferSelect;
type SpecRow = typeof schema.specs.$inferSelect;

const AUTO_METHOD = HOSTED_DELIVERY_METHODS[0].name; // 自动发卡密
const MANUAL_METHOD = HOSTED_DELIVERY_METHODS[1].name; // 人工发货
/** a purchase on its way, or one whose outcome is unknown (it may have been charged): it stays with the platform it went to */
const SENT_TASK = ["running", "unknown"];

const isSupplyRow = (r: InstanceRow | undefined | null): r is InstanceRow => !!r && !!SUPPLY_ADAPTERS[r.type];
export function supplyNotReady(ctx: Ctx, r: InstanceRow): string {
  if (!SUPPLY_ADAPTERS[r.type]) return "not_supply: 这不是货源平台";
  const refused = instanceUpstreamProblem(r.type, r.baseUrl ?? "", ctx);
  if (refused) return refused;
  if (r.enabled !== 1 || r.mode !== "live") return "not_started: 这个平台还没开始用：先点它的「开始用」";
  return "";
}
const plain = (reason: string) => reason.replace(/^[a-z_]+:\s*/, "");

/** Where an owner's platform stands, in the words of the 货源 page. */
function reviewOf(ctx: Ctx, r: InstanceRow): string {
  return OWNER_SUPPLY_TYPES.has(r.type) ? supplyUpstreamReview(ctx, r.baseUrl ?? "") : "";
}

export type SupplyBinding = { instanceKey: string; instanceName: string; mode: "pool" | "order"; productId: string; autoRestock: boolean; lowStockThreshold: number; restockQuantity: number };

/** How a product uses a 货源平台 now, or why it can't be bound here (other). */
async function bindingOf(ctx: Ctx, spec: SpecRow, insts: Map<string, InstanceRow>): Promise<{ binding: SupplyBinding | null; other: string; poolId: number; available: number }> {
  const db = ctx.db<typeof schema>();
  const pool = (await db.select().from(schema.voucherPools).where(eq(schema.voucherPools.specId, spec.id)).orderBy(asc(schema.voucherPools.id)))[0];
  const available = spec.inventoryMode === "pool" ? (await availableCodesForSpec(ctx, spec.id)).length : 0;
  const base = { poolId: pool?.id ?? 0, available };
  if (spec.isSourced === 1) return { binding: null, other: "选品池的商品由合作的店发货，不能接货源平台", ...base };
  const { fulfillment } = await resolveSpecOptions(ctx, spec);
  const automations = await db.select().from(schema.specAutomations).where(eq(schema.specAutomations.specId, spec.id));
  if (spec.inventoryMode === "pool" && pool && isSupplyRow(insts.get(pool.providerKey ?? ""))) {
    const inst = insts.get(pool.providerKey)!;
    return { binding: { instanceKey: inst.key, instanceName: inst.name, mode: "pool", productId: pool.providerProductId ?? "", autoRestock: pool.autoRestock === 1, lowStockThreshold: pool.lowStockThreshold, restockQuantity: pool.restockQuantity }, other: "", ...base };
  }
  if (spec.inventoryMode !== "pool" && fulfillment.length === 1 && !fulfillment[0]!.flowId && isSupplyRow(insts.get(fulfillment[0]!.boundInstanceKey))) {
    const inst = insts.get(fulfillment[0]!.boundInstanceKey)!;
    return { binding: { instanceKey: inst.key, instanceName: inst.name, mode: "order", productId: spec.upstreamCode ?? "", autoRestock: false, lowStockThreshold: pool?.lowStockThreshold ?? 10, restockQuantity: pool?.restockQuantity ?? 30 }, other: "", ...base };
  }
  if (automations.length || fulfillment.some((f) => f.flowId)) return { binding: null, other: "这个商品用了发货流程，在「货源平台」那一页顶上的「发货流程」里改（标签里没有就点最后的「更多」）", ...base };
  const bound = fulfillment.map((f) => insts.get(f.boundInstanceKey)).find((i) => i && i.type !== "manual");
  if (bound) return { binding: null, other: `这个商品用「${bound.name}」发货，不能再接货源平台`, ...base };
  if (fulfillment.length > 1) return { binding: null, other: "这个商品有几种发货方式让顾客选，先在商品页改成一种", ...base };
  return { binding: null, other: "", ...base };
}

/** The library's method of this name with no instance (ensureHostedDefaults makes both in a hosted shop; aiqq.io may lack them). */
async function plainMethodId(ctx: Ctx, name: string, description: string): Promise<number> {
  const db = ctx.db<typeof schema>();
  const found = (await db.select().from(schema.fulfillmentMethods).where(eq(schema.fulfillmentMethods.name, name))).find((m) => !m.boundInstanceKey && !m.flowId);
  if (found) return found.id;
  return (await db.insert(schema.fulfillmentMethods).values({ name, description, priceDeltaYuan: 0, boundInstanceKey: "", requiredFieldsJson: "[]", requiredCapability: "", isActive: 1, sortOrder: 0 }).returning({ id: schema.fulfillmentMethods.id }))[0]!.id;
}
/** The platform's own 发货方式: every paid order buys one code from it. */
async function platformMethodId(ctx: Ctx, inst: InstanceRow): Promise<number> {
  const db = ctx.db<typeof schema>();
  const found = (await db.select().from(schema.fulfillmentMethods).where(eq(schema.fulfillmentMethods.boundInstanceKey, inst.key))).find((m) => !m.flowId);
  if (found) {
    if (found.isActive !== 1) await db.update(schema.fulfillmentMethods).set({ isActive: 1 }).where(eq(schema.fulfillmentMethods.id, found.id));
    return found.id;
  }
  return (await db.insert(schema.fulfillmentMethods).values({ name: "自动发货", description: "付款后自动发到邮箱", priceDeltaYuan: 0, boundInstanceKey: inst.key, requiredFieldsJson: "[]", requiredCapability: "", isActive: 1, sortOrder: 80 }).returning({ id: schema.fulfillmentMethods.id }))[0]!.id;
}
async function setSpecMethod(ctx: Ctx, specId: number, methodId: number) {
  const db = ctx.db<typeof schema>();
  await db.delete(schema.specFulfillmentMethods).where(eq(schema.specFulfillmentMethods.specId, specId));
  await db.insert(schema.specFulfillmentMethods).values({ specId, fulfillmentMethodId: methodId, sortOrder: 0 });
}

/** Restock tasks not sent yet, when the pool stops buying: they never went out, so nothing was charged */
async function dropPending(ctx: Ctx, specId: number) {
  const db = ctx.db<typeof schema>();
  await db.update(schema.restockTasks).set({ status: "failed", lastError: "cancelled: 不再从货源平台补货" }).where(and(eq(schema.restockTasks.specId, specId), eq(schema.restockTasks.status, "pending")));
}

// the supplier's goods, kept a few minutes: the page asks again as the owner picks, and every call goes through the 中转
const catalogCache = new Map<string, { at: number; products: SupplyProduct[]; banned: Map<string, string[]> }>();
const CATALOG_TTL = 5 * 60_000;
/**
 * list, and binding one is refused. The adapter checks again before it buys (an id can also be typed on the 卡密库存 page).
 */
function screened(ctx: Ctx, all: SupplyProduct[]): { at: number; products: SupplyProduct[]; banned: Map<string, string[]> } {
  const words = currentPlan(ctx).state?.blockedWords ?? [];
  const banned = new Map<string, string[]>();
  const products = all.filter((p) => { const hit = supplyBannedWords(`${p.id} ${p.name} ${p.about ?? ""}`, words); if (hit.length) banned.set(p.id, hit); return !hit.length; })
    .map(({ about: _about, ...p }) => p);
  return { at: now(), products, banned };
}

export const SupplyBindActions = {
  /** 开始用: a real look at the supplier with the key (its goods), then 正式 and on, in one step (they were three: 测试, 换成正式, 启用). */
  adminSupplyStart: defineAction({
    request: z.object({ apiKey: z.string().optional(), key: z.string().min(1) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), products: z.number() }),
    async handler(ctx, args) {
      let auth = await checkScope(ctx, args.apiKey, "settings:write", "adminSupplyStart", `instance:${args.key}`);
      if (!auth.ok) { const alt = await checkScope(ctx, args.apiKey, "products:write", "adminSupplyStart", `instance:${args.key}`); if (!alt.ok) return { ok: false, reason: auth.reason, products: 0 }; auth = alt; }
      const db = ctx.db<typeof schema>();
      const row = (await db.select().from(schema.apiInstances).where(eq(schema.apiInstances.key, args.key)))[0];
      if (!isSupplyRow(row)) return { ok: false, reason: "not_found: 没有这个货源平台", products: 0 };
      const refused = instanceUpstreamProblem(row.type, row.baseUrl ?? "", ctx);
      if (refused) return { ok: false, reason: refused, products: 0 };
      const info = instanceInfo(ctx, row);
      if (!info.apiKey) return { ok: false, reason: "no_key: 还没填 API Key：点「设置」填上再开始用", products: 0 };
      const adapter = SUPPLY_ADAPTERS[row.type]!;
      let products: SupplyProduct[] = [];
      let fail = "";
      let banned = 0;
      try { const c = screened(ctx, adapter.list ? await adapter.list({ instance: info }) : []); products = c.products; banned = c.banned.size; catalogCache.set(row.key, c); }
      catch (e) { fail = supplierFailNote(e, row.baseUrl); }
      await snapshot(ctx, "instance", row.key, row, auth.caller.operatorType);
      if (fail) {
        await db.update(schema.apiInstances).set({ testStatus: "failed", lastTestAt: now(), lastTestOk: 0 }).where(eq(schema.apiInstances.key, row.key));
        await audit(ctx, auth.caller.operatorType, "instance.start_failed", `instance:${row.key}`, { note: fail }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
        ctx.invalidateQueries();
        return { ok: false, reason: `start_failed: 没开始用：${fail}`, products: 0 };
      }
      await db.update(schema.apiInstances).set({ mode: "live", enabled: 1, status: "enabled", testStatus: "passed", lastTestAt: now(), lastTestOk: 1 }).where(eq(schema.apiInstances.key, row.key));
      await audit(ctx, auth.caller.operatorType, "instance.started", `instance:${row.key}`, { products: products.length, banned }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before: { mode: row.mode, enabled: row.enabled }, after: { mode: "live", enabled: 1 } });
      ctx.invalidateQueries();
      const first = reviewOf(ctx, row) === "approved" ? "。第一次用：先在对方那里放少量余额，用「现在进一批」试一单，扣款、到货都和对方说的一样，再打开自动补货" : "";
      return { ok: true, reason: `已开始用：对方有 ${products.length} 个商品${banned ? `（另有 ${banned} 个碰到禁售清单，不显示、不能用）` : ""}${first}`, products: products.length };
    },
  }),

  /** The supplier's goods to pick from (reads only). */
  adminSupplyCatalog: defineAction({
    request: z.object({ apiKey: z.string().optional(), key: z.string().min(1), refresh: z.boolean().default(false) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), products: z.array(z.object({ id: z.string(), name: z.string(), price: z.number().nullable(), currency: z.string(), stock: z.number().nullable(), auto: z.boolean() })) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:read", "adminSupplyCatalog", `instance:${args.key}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, products: [] };
      const db = ctx.db<typeof schema>();
      const row = (await db.select().from(schema.apiInstances).where(eq(schema.apiInstances.key, args.key)))[0];
      if (!isSupplyRow(row)) return { ok: false, reason: "not_found: 没有这个货源平台", products: [] };
      const no = supplyNotReady(ctx, row);
      if (no) return { ok: false, reason: no, products: [] };
      const adapter = SUPPLY_ADAPTERS[row.type]!;
      if (!adapter.list) return { ok: true, reason: "no_list: 这个平台不给商品列表，对方的商品编号要自己填", products: [] };
      const hit = catalogCache.get(row.key);
      // 「刷新」 at most every 30 seconds
      if (hit && now() - hit.at < (args.refresh ? 30_000 : CATALOG_TTL)) return { ok: true, reason: "ok", products: hit.products };
      try {
        const c = screened(ctx, await adapter.list({ instance: instanceInfo(ctx, row) }));
        catalogCache.set(row.key, c);
        return { ok: true, reason: "ok", products: c.products };
      } catch (e) {
        const code = (e as { code?: string }).code ?? "";
        return { ok: false, reason: code === "BAD_API_KEY" ? `bad_key: ${supplierFailNote(e, row.baseUrl)}` : `unreachable: 现在问不到对方的商品：${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`, products: [] };
      }
    },
  }),

  /** Every 货源平台 and every product, with what each product uses now. */
  adminSupplyBindings: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), usdtRate: z.number(),
      platforms: z.array(z.object({ key: z.string(), name: z.string(), ready: z.boolean(), why: z.string(), review: z.string() })),
      specs: z.array(z.object({
        specId: z.number(), brandName: z.string(), specName: z.string(), priceYuan: z.number(), sellable: z.boolean(), inventoryMode: z.string(), poolId: z.number(), available: z.number(), other: z.string(),
        binding: z.object({ instanceKey: z.string(), instanceName: z.string(), mode: z.enum(["pool", "order"]), productId: z.string(), autoRestock: z.boolean(), lowStockThreshold: z.number(), restockQuantity: z.number() }).nullable(),
        // 第 10 次核对 J: a batch whose outcome is unclear waits for the owner to check the supplier (对方没扣钱 / 对方扣了钱)
        doubt: restockDoubtOut,
      })),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:read", "adminSupplyBindings");
      if (!auth.ok) return { ok: false, reason: auth.reason, usdtRate: 0, platforms: [], specs: [] };
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.apiInstances);
      const insts = new Map(rows.map((r) => [r.key, r] as const));
      const brands = new Map((await db.select().from(schema.brands)).map((b) => [b.id, b.name] as const));
      const specs = (await db.select().from(schema.specs).orderBy(asc(schema.specs.brandId), asc(schema.specs.sortOrder), asc(schema.specs.id))).filter((s) => s.isSourced !== 1);
      const doubts = await restockDoubts(ctx);
      const out = [];
      for (const s of specs) {
        const b = await bindingOf(ctx, s, insts);
        out.push({ specId: s.id, brandName: brands.get(s.brandId) ?? "", specName: s.name, priceYuan: s.priceYuan, sellable: s.isSellable === 1, inventoryMode: s.inventoryMode, ...b, doubt: doubts.get(s.id) ?? null });
      }
      return {
        ok: true, reason: "ok", usdtRate: Number(settingRaw(ctx, "global_usdt_rate", "7")) || 7,
        platforms: rows.filter(isSupplyRow).map((r) => { const why = supplyNotReady(ctx, r); return { key: r.key, name: r.name, ready: !why, why: plain(why), review: reviewOf(ctx, r) }; }),
        specs: out,
      };
    },
  }),

  /**
   * Use a platform for a product (pool: 卡密库存 + 快没了自动补; order: 每单直接买), or stop (off). One platform per product; a product
   * delivered some other way (发货流程, 拿货, GPT 代充, 选品池) is left alone.
   */
  adminSupplyBind: defineAction({
    request: z.object({
      apiKey: z.string().optional(), key: z.string().min(1), specId: z.number().int().positive(), mode: z.enum(["pool", "order", "off"]),
      productId: z.string().max(240).default(""), lowStockThreshold: z.number().int().min(1).max(10_000).default(10), restockQuantity: z.number().int().min(1).max(1000).default(30),
    }),
    response: z.object({ ok: z.boolean(), reason: z.string(), queued: z.boolean() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminSupplyBind", `spec:${args.specId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, queued: false };
      const fail = (reason: string) => ({ ok: false, reason, queued: false });
      const db = ctx.db<typeof schema>();
      const spec = (await db.select().from(schema.specs).where(eq(schema.specs.id, args.specId)))[0];
      if (!spec) return fail("not_found: 没有这个商品规格");
      const insts = new Map((await db.select().from(schema.apiInstances)).map((r) => [r.key, r] as const));
      const inst = insts.get(args.key);
      if (!isSupplyRow(inst)) return fail("not_found: 没有这个货源平台");
      const cur = await bindingOf(ctx, spec, insts);
      const productId = args.productId.trim();
      if (args.mode !== "off") {
        const no = supplyNotReady(ctx, inst);
        if (no) return fail(no);
        if (!productId) return fail("no_product: 先选对方的哪个商品");
        const hit = catalogCache.get(inst.key)?.banned.get(productId);
        if (hit) {
          await audit(ctx, auth.caller.operatorType, "supply.product_refused", `spec:${spec.id}`, { instance: inst.key, productId, words: hit }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
          return fail(`banned: 对方这个商品碰到了禁售清单（${hit.join("、")}），不能用`);
        }
      }
      if (cur.other) return fail(`not_here: ${cur.other}`);
      if (args.mode === "off" && cur.binding?.instanceKey !== args.key) return fail("not_bound: 这个商品没接这个平台");
      // a purchase on its way or in doubt stays with the platform it went to: changing the pool's platform now would ask the new one
      // with the same order number (or, turned off, stop asking about it). One not sent yet is simply dropped when the pool stops buying.
      const sent = (await db.select().from(schema.restockTasks).where(and(eq(schema.restockTasks.specId, spec.id), inArray(schema.restockTasks.status, SENT_TASK))))[0];
      const poolMoves = cur.binding?.mode === "pool" && (args.mode !== "pool" || cur.binding.instanceKey !== args.key || cur.binding.productId !== productId);
      if (sent && poolMoves) return fail(sent.status === "unknown" ? `restock_unknown: 上一次补货 #${sent.id} 结果不明，可能已经扣了钱。先到对方后台核对，点这个商品下面的「对方没扣钱」或「对方扣了钱」，再改` : `restock_running: 正在补货 #${sent.id}，等它做完再改`);
      if (args.mode === "order" && cur.available > 0) return fail(`codes_left: 这个商品的卡密库存里还有 ${cur.available} 张，先卖完；或者选「放进我的卡密库存，快没了自动补」`);
      await snapshot(ctx, "spec", String(spec.id), { spec, binding: cur.binding }, auth.caller.operatorType);
      const pool = (await db.select().from(schema.voucherPools).where(eq(schema.voucherPools.specId, spec.id)).orderBy(asc(schema.voucherPools.id)))[0];
      let queued = false;
      if (args.mode === "pool") {
        if (spec.inventoryMode !== "pool") {
          await db.update(schema.specs).set({ inventoryMode: "pool" }).where(eq(schema.specs.id, spec.id));
          await setSpecMethod(ctx, spec.id, await plainMethodId(ctx, AUTO_METHOD, HOSTED_DELIVERY_METHODS[0].description));
        }
        const set = { providerKey: inst.key, providerProductId: productId, autoRestock: 1, lowStockThreshold: args.lowStockThreshold, restockQuantity: args.restockQuantity, updatedAt: now() };
        if (pool) await db.update(schema.voucherPools).set(set).where(eq(schema.voucherPools.id, pool.id));
        else {
          const brand = (await db.select().from(schema.brands).where(eq(schema.brands.id, spec.brandId)))[0];
          await db.insert(schema.voucherPools).values({ name: [brand?.name, spec.name].filter(Boolean).join(" · ") || spec.name, specId: spec.id, availableCount: 0, ...set });
        }
        const before = (await db.select().from(schema.restockTasks).where(eq(schema.restockTasks.specId, spec.id))).length;
        await maybeQueueRestockTask(ctx, spec.id); // below the line now: the next restock run buys the first batch
        queued = (await db.select().from(schema.restockTasks).where(eq(schema.restockTasks.specId, spec.id))).length > before;
      } else if (args.mode === "order") {
        await dropPending(ctx, spec.id);
        if (pool && (pool.autoRestock === 1 || pool.providerKey)) await db.update(schema.voucherPools).set({ autoRestock: 0, providerKey: "", providerProductId: "", updatedAt: now() }).where(eq(schema.voucherPools.id, pool.id));
        await db.update(schema.specs).set({ inventoryMode: "unlimited", upstreamCode: productId }).where(eq(schema.specs.id, spec.id));
        await setSpecMethod(ctx, spec.id, await platformMethodId(ctx, inst));
      } else if (cur.binding?.mode === "pool") {
        // the codes already bought stay and keep selling; nothing more is bought
        await dropPending(ctx, spec.id);
        if (pool) await db.update(schema.voucherPools).set({ autoRestock: 0, providerKey: "", providerProductId: "", updatedAt: now() }).where(eq(schema.voucherPools.id, pool.id));
      } else {
        await db.update(schema.specs).set({ upstreamCode: "" }).where(eq(schema.specs.id, spec.id));
        await setSpecMethod(ctx, spec.id, await plainMethodId(ctx, MANUAL_METHOD, HOSTED_DELIVERY_METHODS[1].description));
      }
      await audit(ctx, auth.caller.operatorType, "supply.bound", `spec:${spec.id}`, { instance: inst.key, mode: args.mode, productId, lowStockThreshold: args.lowStockThreshold, restockQuantity: args.restockQuantity, queued },
        { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before: cur.binding });
      ctx.invalidateQueries();
      const reason = args.mode === "pool" ? (queued ? "bound_pool_queued" : "bound_pool") : args.mode === "order" ? "bound_order" : cur.binding?.mode === "order" ? "off_manual" : "off_pool";
      return { ok: true, reason, queued };
    },
  }),
};
