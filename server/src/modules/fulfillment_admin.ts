// Admin for pluggable fulfilment (2026-10-20): which adapters exist, flows
// (create / edit / delete — the blueprint's 自动化中心), polling upstream, and
// revealing a customer's secret fields to the operator (audited).
import { and, asc, eq } from "drizzle-orm";
import { audit, availableCodeCounts, checkScope, decryptSecret, DRILL_SPEC_NAME, migrateGptPlansToSpecs, pollFulfillmentSteps, resolveSpecOptions, retryOutOfStockOrders } from "../actions";
import { featureAllowed, PLAN_FEATURES } from "../core/plan";
import { FULFILLMENT_ADAPTERS } from "../plugins/registry";
import { adapterCatalog, fulfillmentAdapterFor, loadInstance } from "../plugins/registry";
import * as schema from "../schema";
import { defineAction, z } from "../space-sdk";

const stepIn = z.object({ instanceKey: z.string().min(1), actionName: z.string().min(1), params: z.record(z.string(), z.unknown()).default({}) });

export const FulfillmentAdminActions = {
  // 从 GPT 套餐（settings.gpt_plan_prices）生成商品规格；已生成的套餐跳过
  adminGptPlansToSpecs: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), created: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminGptPlansToSpecs");
      if (!auth.ok) return { ok: false, reason: auth.reason, created: 0 };
      const r = await migrateGptPlansToSpecs(ctx, true);
      ctx.invalidateQueries();
      return { ok: true, reason: r.skipped || "ok", created: r.created };
    },
  }),
  adminListAdapters: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(),
      adapters: z.array(z.object({
        type: z.string(), label: z.string(), cardPlatform: z.boolean(), supply: z.boolean(),
        payment: z.object({ methodKeys: z.array(z.string()), defaultFeeRate: z.number() }).nullable(),
        fulfillmentActions: z.array(z.object({ key: z.string(), label: z.string(), description: z.string(), requiredFields: z.array(z.object({ key: z.string(), label: z.string(), secret: z.boolean().optional(), placeholder: z.string().optional(), multiline: z.boolean().optional() })) })),
      })),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminListAdapters");
      if (!auth.ok) return { ok: false, reason: auth.reason, adapters: [] };
      // 功能挂件: a platform this shop's widgets do not include is not offered (aiqq.io has them all)
      return { ok: true, reason: "ok", adapters: adapterCatalog().filter((x) => !PLAN_FEATURES[`inst_${x.type}`] || featureAllowed(ctx, `inst_${x.type}`)) };
    },
  }),

  adminGetFlowDetail: defineAction({
    request: z.object({ apiKey: z.string().optional(), id: z.number() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(),
      flow: z.object({ id: z.number(), key: z.string(), name: z.string(), enabled: z.number(), failurePolicy: z.string() }).nullable(),
      steps: z.array(z.object({ stepOrder: z.number(), instanceKey: z.string(), actionName: z.string(), params: z.record(z.string(), z.unknown()) })),
      usedBy: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminGetFlowDetail", `flow:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, flow: null, steps: [], usedBy: [] };
      const db = ctx.db<typeof schema>();
      const flow = (await db.select().from(schema.automationFlows).where(eq(schema.automationFlows.id, args.id)))[0];
      if (!flow) return { ok: false, reason: "not_found", flow: null, steps: [], usedBy: [] };
      const steps = await db.select().from(schema.automationSteps).where(eq(schema.automationSteps.flowId, flow.id)).orderBy(asc(schema.automationSteps.stepOrder));
      return {
        ok: true, reason: "ok",
        flow: { id: flow.id, key: flow.key, name: flow.name, enabled: flow.enabled, failurePolicy: flow.failurePolicy },
        steps: steps.map((st) => {
          let params: Record<string, unknown> = {};
          try { params = JSON.parse(st.fieldMappingJson || "{}") as Record<string, unknown>; } catch { params = {}; }
          return { stepOrder: st.stepOrder, instanceKey: st.instanceKey, actionName: st.actionName, params };
        }),
        usedBy: await flowUsers(ctx, flow.id),
      };
    },
  }),

  adminUpsertFlow: defineAction({
    request: z.object({
      apiKey: z.string().optional(), id: z.number().optional(), name: z.string().min(1).max(80),
      enabled: z.number().int().min(0).max(1).default(1), failurePolicy: z.enum(["manual", "stop"]).default("manual"),
      steps: z.array(stepIn).min(1).max(10),
    }),
    response: z.object({ ok: z.boolean(), reason: z.string(), id: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminUpsertFlow", args.id ? `flow:${args.id}` : "flow:new");
      if (!auth.ok) return { ok: false, reason: auth.reason, id: 0 };
      const db = ctx.db<typeof schema>();
      // every step must point at an existing instance whose adapter offers the action
      for (const [i, st] of args.steps.entries()) {
        const inst = await loadInstance(ctx, st.instanceKey);
        if (!inst) return { ok: false, reason: `step_${i + 1}_instance_not_found: ${st.instanceKey}`, id: 0 };
        const adapter = fulfillmentAdapterFor(inst);
        if (inst.mode === "live" && adapter && adapter.actions.length > 0 && !adapter.actions.some((a) => a.key === st.actionName)) {
          return { ok: false, reason: `step_${i + 1}_action_not_supported: ${inst.type} 没有动作 ${st.actionName}`, id: 0 };
        }
      }
      let id = args.id ?? 0;
      if (id) {
        const flow = (await db.select().from(schema.automationFlows).where(eq(schema.automationFlows.id, id)))[0];
        if (!flow) return { ok: false, reason: "not_found", id: 0 };
        await db.update(schema.automationFlows).set({ name: args.name.trim(), enabled: args.enabled, failurePolicy: args.failurePolicy }).where(eq(schema.automationFlows.id, id));
        await db.delete(schema.automationSteps).where(eq(schema.automationSteps.flowId, id));
      } else {
        const key = `flow-${Date.now().toString(36)}`;
        const ins = await db.insert(schema.automationFlows).values({ key, name: args.name.trim(), enabled: args.enabled, failurePolicy: args.failurePolicy }).returning({ id: schema.automationFlows.id });
        id = ins[0]!.id;
      }
      for (const [i, st] of args.steps.entries()) {
        await db.insert(schema.automationSteps).values({ flowId: id, stepOrder: i + 1, instanceKey: st.instanceKey, actionName: st.actionName, fieldMappingJson: JSON.stringify(st.params ?? {}) });
      }
      // orders already placed keep the steps they were given; this only affects new orders
      await audit(ctx, auth.caller.operatorType, args.id ? "flow.updated" : "flow.created", `flow:${id}`, { name: args.name, steps: args.steps.map((x) => `${x.instanceKey}/${x.actionName}`) }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return { ok: true, reason: "saved", id };
    },
  }),

  adminDeleteFlow: defineAction({
    request: z.object({ apiKey: z.string().optional(), id: z.number() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminDeleteFlow", `flow:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const users = await flowUsers(ctx, args.id);
      if (users.length > 0) return { ok: false, reason: `flow_in_use: 先解绑 ${users.join("、")}` };
      const db = ctx.db<typeof schema>();
      await db.delete(schema.automationSteps).where(eq(schema.automationSteps.flowId, args.id));
      await db.delete(schema.automationFlows).where(eq(schema.automationFlows.id, args.id));
      await audit(ctx, auth.caller.operatorType, "flow.deleted", `flow:${args.id}`, {}, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return { ok: true, reason: "deleted" };
    },
  }),

  adminPollFulfillment: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), polled: z.number(), done: z.number(), failed: z.number(), waiting: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:confirm_paid", "adminPollFulfillment");
      if (!auth.ok) return { ok: false, reason: auth.reason, polled: 0, done: 0, failed: 0, waiting: 0 };
      const r = await pollFulfillmentSteps(ctx);
      ctx.invalidateQueries();
      return { ok: true, reason: "ok", ...r };
    },
  }),

  // 商品配置检查 (2026-10-20): what a sellable spec is linked to, and where the link is broken.
  adminProductHealth: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(),
      issues: z.array(z.object({ specId: z.number(), specName: z.string(), level: z.enum(["error", "warn"]), message: z.string() })),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:read", "adminProductHealth");
      if (!auth.ok) return { ok: false, reason: auth.reason, issues: [] };
      const db = ctx.db<typeof schema>();
      const specs = (await db.select().from(schema.specs)).filter((x) => (x.isSellable === 1 || (x as { isSourced?: number }).isSourced === 1) && x.name !== DRILL_SPEC_NAME);
      const brands = new Map((await db.select().from(schema.brands)).map((b) => [b.id, b] as const));
      const cats = new Map((await db.select().from(schema.categories)).map((c) => [c.id, c] as const));
      const instances = new Map((await db.select().from(schema.apiInstances)).map((i) => [i.key, i] as const));
      const flows = new Map((await db.select().from(schema.automationFlows)).map((f) => [f.id, f] as const));
      const pools = await db.select().from(schema.voucherPools);
      const counts = await availableCodeCounts(ctx);
      const issues: { specId: number; specName: string; level: "error" | "warn"; message: string }[] = [];
      for (const sp of specs) {
        const name = `${brands.get(sp.brandId)?.name ?? ""} · ${sp.name}`;
        const add = (level: "error" | "warn", message: string) => issues.push({ specId: sp.id, specName: name, level, message });
        const brand = brands.get(sp.brandId);
        if (!brand) add("error", "品牌不存在，前台不会显示");
        else if ((sp as { isSourced?: number }).isSourced !== 1 && brand.categoryId != null && cats.get(brand.categoryId)?.isActive !== 1) add("warn", "所属分类已停用，前台不显示，也不能下单");
        const opts = await resolveSpecOptions(ctx, sp);
        if (opts.payments.length === 0) add("error", "没有可用的付款方式，顾客无法下单");
        if (opts.fulfillment.length === 0) add("error", "没有可用的发货方式，顾客无法下单");
        for (const f of opts.fulfillment) {
          if (f.flowId) {
            const fl = flows.get(f.flowId);
            if (!fl) add("error", `发货方式「${f.name}」绑定的流程不存在，付款后会进人工队列`);
            else if (fl.enabled !== 1) add("warn", `发货方式「${f.name}」绑定的流程已停用`);
            continue;
          }
          if (!f.boundInstanceKey) continue;
          const inst = instances.get(f.boundInstanceKey);
          if (!inst) add("error", `发货方式「${f.name}」绑定的实例 ${f.boundInstanceKey} 不存在，付款后会进人工队列`);
          else if (inst.enabled !== 1) add("warn", `发货方式「${f.name}」绑定的实例「${inst.name}」已停用，付款后会进人工队列`);
          else if (inst.mode !== "live" && inst.type !== "manual") add("warn", `发货方式「${f.name}」绑定的实例「${inst.name}」是模拟模式，真实订单会进人工队列`);
          else if (inst.type !== "manual" && !FULFILLMENT_ADAPTERS[inst.type]) add("warn", `发货方式「${f.name}」绑定的实例类型「${inst.type}」不能自动发货，付款后会进人工队列`);
          else if (inst.type !== "manual" && !sp.upstreamCode) add("warn", `发货方式「${f.name}」走接口发货，但规格没填上游商品编码`);
        }
        for (const p of opts.payments) {
          if (!p.boundInstanceKey) continue;
          const inst = instances.get(p.boundInstanceKey);
          if (!inst) add("error", `付款方式「${p.name}」绑定的支付实例不存在`);
          else if (inst.enabled !== 1 || inst.mode !== "live") add("warn", `付款方式「${p.name}」绑定的支付实例「${inst.name}」未启用，会改用同类的其他实例或服务器环境变量`);
        }
        if (sp.inventoryMode === "manual" && sp.inventoryQty <= 0) add("warn", "手动库存为 0，前台显示售罄");
        if (sp.inventoryMode === "pool") {
          const mine = pools.filter((p) => p.specId === sp.id);
          const n = counts.get(sp.id) ?? 0;
          if (mine.length === 0 && n === 0) add("error", "库存模式是卡券池，但没有绑定卡券池，也没有卡密");
          else if (n === 0) add("warn", "卡券池没有可用卡密，前台显示售罄");
          else if (n <= sp.lowStockThreshold) add("warn", `卡券池只剩 ${n} 张`);
        }
      }
      return { ok: true, reason: "ok", issues };
    },
  }),

  // Paid orders that were out of stock: deliver the ones whose stock has arrived.
  adminRetryOutOfStock: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), checked: z.number(), delivered: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:confirm_paid", "adminRetryOutOfStock");
      if (!auth.ok) return { ok: false, reason: auth.reason, checked: 0, delivered: 0 };
      const r = await retryOutOfStockOrders(ctx);
      return { ok: true, reason: "ok", ...r };
    },
  }),

  // The operator needs e.g. the customer's login info to do 登录信息代付 by hand.
  adminRevealOrderFields: defineAction({
    request: z.object({ apiKey: z.string().optional(), orderId: z.string(), reason: z.string().min(1).max(200) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), fields: z.record(z.string(), z.string()), purged: z.boolean() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:confirm_paid", "adminRevealOrderFields", args.orderId);
      if (!auth.ok) return { ok: false, reason: auth.reason, fields: {}, purged: false };
      const db = ctx.db<typeof schema>();
      const o = (await db.select().from(schema.orders).where(eq(schema.orders.id, args.orderId)))[0];
      if (!o) return { ok: false, reason: "not_found", fields: {}, purged: false };
      let pub: Record<string, string> = {};
      try { pub = JSON.parse(o.fieldsJson || "{}") as Record<string, string>; } catch { pub = {}; }
      let sec: Record<string, string> = {};
      if (o.secretFieldsEnc) {
        try { sec = JSON.parse((await decryptSecret(o.secretFieldsEnc)) ?? "{}") as Record<string, string>; } catch { sec = {}; }
      }
      const purged = !o.secretFieldsEnc && Object.values(pub).some((v) => v === "[已加密]");
      await audit(ctx, auth.caller.operatorType, "order.secret_fields_viewed", o.id, { reason: args.reason, keys: Object.keys(sec) }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok", fields: { ...pub, ...sec }, purged };
    },
  }),
};

async function flowUsers(ctx: Parameters<typeof checkScope>[0], flowId: number): Promise<string[]> {
  const db = ctx.db<typeof schema>();
  const out: string[] = [];
  for (const o of await db.select().from(schema.fulfillmentOptions).where(eq(schema.fulfillmentOptions.flowId, flowId))) out.push(`规格 ${o.specId} 的办理方式「${o.name}」`);
  for (const m of await db.select().from(schema.fulfillmentMethods).where(eq(schema.fulfillmentMethods.flowId, flowId))) out.push(`办理方式库「${m.name}」`);
  for (const a of await db.select().from(schema.specAutomations).where(and(eq(schema.specAutomations.flowId, flowId)))) out.push(`规格 ${a.specId} 的自动化挂载`);
  return out;
}
