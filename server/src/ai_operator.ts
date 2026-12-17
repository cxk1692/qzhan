// AI 运营密钥: keys for AI assistants (Muse, Grok …) that run day-to-day
// operations through a browser or the API. A row in api_keys with key_type 'ai_operator':
//   - login with the key alone (no password, no authenticator, no step-up: it is an explicit key)
//   - a fixed list of actions (AI_OPERATOR_ACTIONS): products, brands, specs, prices, logos,
//     voucher import, voucher pool viewing, dashboard / orders read-only. Everything else —
//     money, keys / accounts, settings, exports, legal, breaker — is refused with a Chinese reason.
//   - optional expiry date, IP allowlist, a daily action cap (default 500), one-click disable
//   - every call is written to the audit log with the key name
// The gate runs inside resolveCaller (actions.ts), so every action that checks a key goes through it.
import { and, desc, eq, sql } from "drizzle-orm";
import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import * as schema from "./schema";
import { audit, availableCodeCounts, checkScope, randSuffix, secretHash } from "./actions";
import { featureAllowed, featuresOfAction, planRefusal } from "./core/plan";
import { currentRequest } from "./auth";
import { stateGet, stateSet } from "./core/job_state";

export const AI_OPERATOR_KEY_TYPE = "ai_operator";
/** Every AI operator key starts with this, so server.ts can tell one apart without checking the hash. */
export const AI_OPERATOR_KEY_PREFIX = "sk-op-";
// The list below is the real gate (operatorGate). The scopes only answer each action's own check: settings:write is here because
// 问答库, 优惠券 and 翻译 ask for it; adminUpdateSetting and the like are still refused, they are not on the list.
export const AI_READ_SCOPES = ["dashboard:read", "orders:read", "products:read"] as const;
export const AI_OPERATOR_SCOPES = [...AI_READ_SCOPES, "products:write", "vouchers:import", "settings:write"] as const;
export const AI_OPERATOR_DEFAULT_DAILY_CAP = 500;

/**
 * What an AI 托管 key may run, with what each one is for: the 手册 (modules/ai_hosting.ts) lists exactly these, so what the AI is told
 * and what the server allows can't drift apart. Who may do what is by risk: reads and daily work here; money, keys,
 * settings, exports, legal, the breaker and deleting stay with the owner. A feature the shop doesn't have is refused by its plan as usual.
 */
export const AI_OPERATOR_TOOLS: readonly { group: string; actions: Record<string, string> }[] = [
  { group: "手册、待办和笔记", actions: {
    adminLogin: "我是谁、这把密钥能做什么",
    adminAiManual: "这本手册，和这把密钥能调用的全部操作及参数",
    adminAiTodo: "今天该做什么：要处理的事、快缺货的商品、店铺状态、最近的笔记",
    adminAiNotes: "读运营笔记",
    adminAiNoteAdd: "记一条运营笔记，下次还能看到，店主也看得到",
    adminAiRequest: "申请你不能直接做的事（退款、确认收款、大幅改价、大额优惠券，换规格的上游、流程或发货加价），店主同意才发生",
    adminAiRequests: "看申请：还在等的和最近处理的",
  } },
  { group: "看经营（只看，顾客资料打码）", actions: {
    adminBrief: "首页简报：营收、订单数、复购、要处理的事",
    adminDashboard: "订单数量和待办概况",
    adminGetHealth: "系统健康状况",
    adminFinanceOverview: "今天、本周、本月收了多少，最近的订单",
    adminListOrders: "查订单",
    adminGetOrderDetail: "看一个订单的详情",
    adminListVerifyQueue: "等确认收款的订单",
  } },
  { group: "商品", actions: {
    adminListCategories: "分类列表", adminUpsertCategory: "新建或修改分类", adminMoveCategory: "调整分类顺序",
    adminListBrands: "商品列表", adminUpsertBrand: "新建或修改商品（名称、介绍、分类）",
    adminListSpecs: "所有规格，带价格和库存", adminGetSpec: "看一个规格的全部设置", adminSaveSpec: "新建或修改规格（价格、发货方式、上下架）",
    adminProductHealth: "商品有没有配置问题", adminUploadProductLogo: "传商品图片",
    adminListPaymentMethods: "收款方式（只看）", adminListFulfillmentMethods: "发货方式（只看）", adminSaveCollectMethod: "设置「顾客填账号发货」要填哪些账号",
    adminListInstances: "接好的货源和接口（只看）", adminListAdapters: "支持的接口类型（只看）", adminListFlows: "发货流程（只看）", adminListPaymentOptions: "规格自己的收款选项（只看）",
  } },
  { group: "卡密", actions: {
    adminListVoucherPools: "卡密库存", adminListPoolSpecs: "库存对应的规格", adminCreateVoucherPool: "给规格建卡密库存", adminListSupplySources: "卡密来源",
    adminListVoucherCodes: "看卡密（打码）", adminImportVoucherCodes: "放卡密",
  } },
  { group: "营销", actions: {
    adminListCoupons: "优惠券列表",
    adminUpsertCoupon: "新建或修改优惠券。免单券、满减超过门槛一半、无门槛超过 20 元或不限量的，要店主来做",
  } },
  { group: "图文和轮播", actions: {
    adminListBanners: "首页轮播和公告", adminSaveBanner: "新建或修改轮播和公告", adminReorderBanners: "调整轮播顺序",
    adminRichContentOverview: "哪些商品有图文详情", adminGetRichDoc: "读一篇图文", adminSaveRichDoc: "写或改图文详情", adminUploadContentImage: "传图文里的图片",
    adminListContentTranslations: "商品和页面的英文", adminSaveContentTranslation: "改英文", adminTranslateContent: "自动翻译商品和页面", adminTranslateRichContent: "自动翻译图文",
  } },
  { group: "客服问答库", actions: {
    adminAiFaqList: "问答库", adminAiFaqSave: "新增或修改一条问答", adminAiFaqReorder: "调整问答顺序", adminAiSupportUnanswered: "AI 客服答不了的问题，整理后加进问答库",
  } },
  { group: "货源", actions: {
    adminUpstreamList: "接好的上游店", adminUpstreamCatalog: "上游有哪些货", adminUpstreamImport: "把上游的货上架到本店", adminUpstreamSync: "同步上游的库存和价格",
  } },
];
/** The only actions an AI operator key may run. */
export const AI_OPERATOR_ACTIONS = new Set(AI_OPERATOR_TOOLS.flatMap((g) => Object.keys(g.actions)));

// Explicit reads only: adding a tool never implicitly gives it to a read-only key.
// Older operator keys all have products:write, including the ones issued before settings:write.
export const operatorReadOnly = (row: { scopes: string }) => !row.scopes.split(",").includes("products:write");
export const AI_READ_ACTIONS = new Set([
  "adminLogin", "adminAiManual", "adminAiTodo", "adminAiNotes", "adminAiRequests",
  "adminBrief", "adminDashboard", "adminGetHealth", "adminFinanceOverview", "adminListOrders", "adminGetOrderDetail", "adminListVerifyQueue",
  "adminListCategories", "adminListBrands", "adminListSpecs", "adminGetSpec", "adminProductHealth",
  "adminListPaymentMethods", "adminListFulfillmentMethods", "adminListInstances", "adminListAdapters", "adminListFlows", "adminListPaymentOptions",
  "adminListVoucherPools", "adminListPoolSpecs", "adminListSupplySources", "adminListVoucherCodes", "adminListCoupons",
  "adminListBanners", "adminRichContentOverview", "adminGetRichDoc", "adminListContentTranslations", "adminAiFaqList", "adminAiSupportUnanswered",
  "adminUpstreamList", "adminUpstreamCatalog",
]);
/** Reads of an unavailable feature are hidden from AI, too. Argument-dependent limits still run in dispatchAction. */
export function operatorHasFeature(ctx: Ctx, action: string) {
  return featuresOfAction(action, "").every(key => featureAllowed(ctx, key));
}

/** An existing spec's price moving more than this in a day is the owner's to do. */
export const AI_OPERATOR_PRICE_STEP = 0.3;
const PRICE_BASE_KEY = "ai_price_base";
/**
 * Measured from the price the spec had before the first AI change of the Beijing day, so 45 → 32 → 23 is stopped like 45 → 20 (found on
 * Muse's first try: it said it wouldn't, and nothing stopped it). If the price is not what the AI last set, the owner has changed it: that
 * price is the new start. The save that follows a yes here is what changes the price; a yes it then loses to another check only costs a day's base.
 */
export function operatorPriceRefusal(ctx: Ctx, specId: number | string, was: number, to: number): string {
  if (was === to) return "";
  const day = beijingDay();
  let all: Record<string, { day: string; price: number; last: number }> = {};
  try { all = JSON.parse(stateGet(ctx, PRICE_BASE_KEY, "{}")) as typeof all; } catch { all = {}; }
  const kept = all[specId];
  const base = kept?.day === day && kept.last === was ? kept.price : was;
  if (base > 0 && Math.abs(to - base) / base > AI_OPERATOR_PRICE_STEP) return `ai_operator_forbidden: 今天的改价超过了 ${AI_OPERATOR_PRICE_STEP * 100}%（今天开始时 ¥${base} → ¥${to}），要店主来改，可以用 adminAiRequest 申请`;
  const fresh = Object.fromEntries(Object.entries(all).filter(([, v]) => v.day === day));
  stateSet(ctx, PRICE_BASE_KEY, JSON.stringify({ ...fresh, [specId]: { day, price: base, last: to } }));
  return "";
}
/** Coupons an AI may make without the owner (the rest are money given away, not marketing). */
export function operatorCouponRefusal(c: { couponType: string; discountYuan: number; minSpendYuan: number; maxUses: number }): string {
  const no = (why: string) => `ai_operator_forbidden: ${why}，这种优惠券要店主来做，可以用 adminAiRequest 申请`;
  if (c.couponType === "full_free") return no("免单");
  if (c.couponType === "threshold_off" && c.discountYuan * 2 > c.minSpendYuan) return no("减的钱超过了门槛的一半");
  if (c.couponType === "amount_off" && c.discountYuan > 20) return no("无门槛减超过 20 元");
  if (c.couponType === "amount_off" && !(c.maxUses >= 1 && c.maxUses <= 100)) return no("无门槛券要限量，最多 100 张");
  return "";
}

const maskText = (s: string) => (s.length <= 4 ? "•".repeat(s.length) : `${s.slice(0, 2)}${"•".repeat(Math.min(6, s.length - 4))}${s.slice(-2)}`);
function maskEmail(s: string): string {
  const at = s.lastIndexOf("@");
  return at > 0 ? `${s[0]}•••${s.slice(at)}` : maskText(s);
}
const EMAIL_IN_TEXT = /[^\s@"'<>，。：；、]+@[^\s@"'<>，。：；、]+\.[A-Za-z]{2,}/g;
const MASKED_KEYS = new Set(["contact", "phone", "qq", "wechat", "telegram", "twitter", "deliveryCredential", "paymentProof", "txid", "clientIp", "ip", "deviceCode", "secondaryContent", "lookupPassword"]);
/**
 * What an AI 托管 key gets back: customers' details masked, whatever the action. Applied once where every action's answer leaves the
 * server, so a field added to some list later is masked by its name without anyone remembering. Delivered codes never go out in full.
 */
export function maskForOperator(v: unknown, key = ""): unknown {
  if (typeof v === "string") {
    if (!v) return v;
    // Provider configuration may contain arbitrary nested secrets. AI only needs the method id and readiness.
    if (key === "configJson" || key === "paramsJson") return "{}";
    if (["envRef", "apiKey", "secretKey", "password", "accessToken", "baseUrl"].includes(key)) return "";
    if (MASKED_KEYS.has(key)) return maskText(v);
    return v.replace(EMAIL_IN_TEXT, maskEmail); // an address anywhere: a field with another name, a note, a line of text
  }
  if (Array.isArray(v)) return v.map((x) => maskForOperator(x, key === "customerFields" || key === "timeline" ? key : ""));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      // the order's history can quote anything; what happened and when is enough
      if (key === "timeline" && k === "detail") { out[k] = ""; continue; }
      out[k] = key === "customerFields" && k === "value" && typeof x === "string" ? maskText(x) : maskForOperator(x, k);
    }
    return out;
  }
  return v;
}

/** Plain-Chinese reason for a refused action, grouped by what it touches. */
export function operatorForbiddenReason(action: string): string {
  const a = action.toLowerCase();
  const family =
    /legal/.test(a) ? "发布法律文书" :
    /export|reveal|backup/.test(a) ? "导出或查看敏感数据" :
    /refund|paid|settle|recharge|wholesal|payout|alipay|usdt|xunhu|zpay|payment|finance|coupon|cost|balance|tier|feerate|blockchain/.test(a) ? "涉及钱（确认收款、退款、结算、充值、批发余额、收款方式等）" :
    /key|auth|totp|password|agent|session/.test(a) ? "密钥和账号" :
    /breaker|drill|deploy|purge|promote|watchdog|compensation|restock/.test(a) ? "熔断、演练、补货采购或上线" :
    /setting|turnstile|theme|instance|snapshot|email|contact|term|flow|blacklist/.test(a) ? "系统设置" :
    /delete/.test(a) ? "删除（只有店主能删）" :
    "不在运营范围里";
  return `ai_operator_forbidden: AI 运营密钥不能做这个操作：${family}。需要的话请店主自己来做，退款和确认收款可以用 adminAiRequest 申请。（${action}）`;
}

/** Beijing calendar day (UTC+8) of t, as YYYY-MM-DD. */
export function beijingDay(t = Date.now()): string {
  return new Date(t + 8 * 3600_000).toISOString().slice(0, 10);
}
/** End of a Beijing calendar day (YYYY-MM-DD) in ms, or null for "" / a bad date. */
export function endOfBeijingDay(day: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const t = Date.parse(`${day}T23:59:59.999+08:00`);
  return Number.isFinite(t) && new Date(t + 8 * 3600_000).toISOString().slice(0, 10) === day ? t : null;
}

function v4(ip: string): number | null {
  const p = ip.split(".");
  if (p.length !== 4 || p.some((s) => !/^\d{1,3}$/.test(s) || Number(s) > 255)) return null;
  return p.reduce((n, s) => n * 256 + Number(s), 0);
}
/** One allowlist entry: an exact IP, or an IPv4 range written 192.0.2.0/24. */
function ipMatches(ip: string, entry: string): boolean {
  const clean = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  if (!entry.includes("/")) return entry.toLowerCase() === clean.toLowerCase();
  const [base, bitsRaw] = entry.split("/");
  const bits = Number(bitsRaw);
  const a = v4(clean), b = v4(base ?? "");
  if (a === null || b === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}
export function parseIpAllowlist(raw: string): string[] {
  return raw.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean);
}
export function validIpEntry(entry: string): boolean {
  if (entry.includes("/")) { const [b, n] = entry.split("/"); return v4(b ?? "") !== null && /^\d{1,2}$/.test(n ?? "") && Number(n) <= 32; }
  return v4(entry) !== null || /^[0-9a-f:]+$/i.test(entry);
}
export function ipAllowed(ip: string, raw: string): boolean {
  const list = parseIpAllowlist(raw);
  return list.length === 0 || (!!ip && list.some((e) => ipMatches(ip, e)));
}

type KeyRow = typeof schema.apiKeys.$inferSelect;

/**
 * Called by resolveCaller for an ai_operator row whose key matched. Returns "" when the call may go on,
 * else the refusal reason. Counts the call against the daily cap and writes the audit line once per request.
 */
export async function operatorGate(ctx: Ctx, row: KeyRow): Promise<string> {
  const db = ctx.db<typeof schema>();
  const req = currentRequest();
  const action = req?.action ?? "";
  const ip = req?.ip ?? "";
  if (req && req.operatorKeyId === row.id) return "";
  const who = { keyId: row.id, keyName: row.name, action, ip };
  const refuse = async (reason: string) => {
    await audit(ctx, "ai", "ai_operator.denied", action || `key:${row.id}`, { ...who, reason }, { operatorType: "ai", operatorId: String(row.id) });
    return reason;
  };
  if (!req) return refuse("ai_operator_no_request: AI 运营密钥只能通过网页或接口调用");
  if (row.disabled === 1) return refuse("ai_operator_disabled: 这把 AI 运营密钥已被店主停用");
  if (row.expiresAt != null && Date.now() > row.expiresAt) return refuse("ai_operator_expired: 这把 AI 运营密钥已经过期，请店主重新发一把");
  if (!ipAllowed(ip, row.ipAllowlist)) return refuse(`ai_operator_ip: 这把 AI 运营密钥不允许从这个 IP 使用（${ip || "未知"}）`);
  if (!AI_OPERATOR_ACTIONS.has(action)) return refuse(operatorForbiddenReason(action || "unknown"));
  const locked = planRefusal(ctx, "adminAiManual");
  if (locked) return refuse(locked);
  if (operatorReadOnly(row) && !AI_READ_ACTIONS.has(action)) return refuse("ai_operator_read_only: 这把密钥只能查看。要改店铺内容，请店主创建运营密钥。");
  if (!operatorHasFeature(ctx, action)) return refuse("plan_locked: 这家店没有开通这个功能");
  if (row.dailyCap > 0) {
    const day = beijingDay();
    const r = (await db.update(schema.apiKeys)
      .set({ dailyCount: sql`CASE WHEN ${schema.apiKeys.dailyDay} = ${day} THEN ${schema.apiKeys.dailyCount} + 1 ELSE 1 END`, dailyDay: day })
      .where(and(eq(schema.apiKeys.id, row.id), sql`(${schema.apiKeys.dailyDay} <> ${day} OR ${schema.apiKeys.dailyCount} < ${schema.apiKeys.dailyCap})`))) as unknown as { changes?: number } | undefined;
    if ((r?.changes ?? 0) === 0) return refuse(`ai_operator_daily_cap: 今天的操作次数已经用完（每天 ${row.dailyCap} 次，北京时间 0 点重新计数）`);
  }
  req.operatorKeyId = row.id;
  await audit(ctx, "ai", "ai_operator.call", action, who, { operatorType: "ai", operatorId: String(row.id) });
  return "";
}

/** Voucher codes are stock worth money: an AI operator key sees them masked. */
export function maskCode(code: string): string {
  if (code.length <= 6) return "•".repeat(code.length);
  return `${code.slice(0, 3)}${"•".repeat(Math.min(8, code.length - 5))}${code.slice(-2)}`;
}

const keyView = (r: KeyRow) => ({
  id: r.id, name: r.name, readOnly: operatorReadOnly(r), prefix: r.prefix, revoked: r.revoked, disabled: r.disabled,
  expiresAt: r.expiresAt ?? null, ipAllowlist: r.ipAllowlist, dailyCap: r.dailyCap,
  usedToday: r.dailyDay === beijingDay() ? r.dailyCount : 0,
  createdAt: r.createdAt, lastUsedAt: r.lastUsedAt ?? null,
});
const keyViewSchema = z.object({ readOnly: z.boolean(), id: z.number(), name: z.string(), prefix: z.string(), revoked: z.number(), disabled: z.number(), expiresAt: z.number().nullable(), ipAllowlist: z.string(), dailyCap: z.number(), usedToday: z.number(), createdAt: z.number(), lastUsedAt: z.number().nullable() });

function checkIpList(raw: string): string {
  const bad = parseIpAllowlist(raw).filter((e) => !validIpEntry(e));
  return bad.length ? `bad_ip: 这些不是正确的 IP：${bad.join("、")}` : "";
}

/** Only the owner hands out or changes AI operator keys. */
async function ownerOnly(ctx: Ctx, apiKey: string, action: string, target: string) {
  const auth = await checkScope(ctx, apiKey, "keys:manage", action, target);
  if (!auth.ok) return auth;
  if (!auth.caller.isOwner) return { ok: false as const, reason: "owner_only: 只有店主可以管理 AI 运营密钥" };
  return auth;
}

export const AiOperatorActions = {
  /** Every spec (面额) with its brand, price and stock — one call instead of reading the storefront. */
  adminListSpecs: defineAction({
    request: z.object({ apiKey: z.string(), brandId: z.number().int().positive().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), specs: z.array(z.object({ id: z.number(), brandId: z.number(), brandName: z.string(), name: z.string(), priceYuan: z.number(), inventoryMode: z.string(), inventoryQty: z.number(), availableCodes: z.number(), isSourced: z.number(), lowStockThreshold: z.number(), isSellable: z.number(), sortOrder: z.number(), logoUrl: z.string() })) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:read", "adminListSpecs");
      if (!auth.ok) return { ok: false, reason: auth.reason, specs: [] };
      const db = ctx.db<typeof schema>();
      const [specs, brands, counts] = await Promise.all([db.select().from(schema.specs), db.select().from(schema.brands), availableCodeCounts(ctx)]);
      const brandName = new Map(brands.map((b) => [b.id, b.name] as const));
      return {
        ok: true, reason: "ok",
        specs: specs.filter((s) => !args.brandId || s.brandId === args.brandId).sort((a, b) => a.brandId - b.brandId || a.sortOrder - b.sortOrder || a.id - b.id)
          .map((s) => ({ id: s.id, brandId: s.brandId, brandName: brandName.get(s.brandId) ?? "", name: s.name, priceYuan: s.priceYuan, inventoryMode: s.inventoryMode, inventoryQty: s.inventoryQty, availableCodes: counts.get(s.id) ?? 0, isSourced: s.isSourced, lowStockThreshold: s.lowStockThreshold, isSellable: s.isSellable, sortOrder: s.sortOrder, logoUrl: s.logoUrl ?? "" })),
      };
    },
  }),

  adminListAiOperatorKeys: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), keys: z.array(keyViewSchema) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "keys:manage", "adminListAiOperatorKeys");
      if (!auth.ok) return { ok: false, reason: auth.reason, keys: [] };
      const rows = await ctx.db<typeof schema>().select().from(schema.apiKeys).where(eq(schema.apiKeys.keyType, AI_OPERATOR_KEY_TYPE)).orderBy(desc(schema.apiKeys.createdAt));
      return { ok: true, reason: "ok", keys: rows.map(keyView) };
    },
  }),

  /** New AI operator key; the key is shown once. expiresOn = Beijing date (YYYY-MM-DD) it still works on, "" = never. */
  adminCreateAiOperatorKey: defineAction({
    request: z.object({ apiKey: z.string(), readOnly: z.boolean().default(false), name: z.string().trim().min(1, "请填名字").max(60), expiresOn: z.string().max(10).default(""), ipAllowlist: z.string().max(1000).default(""), dailyCap: z.number().int().min(1).max(100000).default(AI_OPERATOR_DEFAULT_DAILY_CAP) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), keyId: z.number(), plainKey: z.string() }),
    async handler(ctx, args) {
      const auth = await ownerOnly(ctx, args.apiKey, "adminCreateAiOperatorKey", "ai_operator:new");
      if (!auth.ok) return { ok: false, reason: auth.reason, keyId: 0, plainKey: "" };
      const expiresAt = args.expiresOn.trim() ? endOfBeijingDay(args.expiresOn.trim()) : null;
      if (args.expiresOn.trim() && expiresAt === null) return { ok: false, reason: "bad_date: 到期日要写成 2026-12-31 这样", keyId: 0, plainKey: "" };
      if (expiresAt !== null && expiresAt < Date.now()) return { ok: false, reason: "bad_date: 到期日已经过了", keyId: 0, plainKey: "" };
      const ipErr = checkIpList(args.ipAllowlist);
      if (ipErr) return { ok: false, reason: ipErr, keyId: 0, plainKey: "" };
      const plain = `${AI_OPERATOR_KEY_PREFIX}${randSuffix(8)}-${randSuffix(16)}`.toLowerCase();
      const db = ctx.db<typeof schema>();
      const inserted = await db.insert(schema.apiKeys).values({ name: args.name, keyHash: await secretHash(plain), scopes: (args.readOnly ? AI_READ_SCOPES : AI_OPERATOR_SCOPES).join(","), revoked: 0, keyType: AI_OPERATOR_KEY_TYPE, prefix: plain.slice(0, 12), createdAt: Date.now(), expiresAt, ipAllowlist: parseIpAllowlist(args.ipAllowlist).join(","), dailyCap: args.dailyCap, disabled: 0 }).returning({ id: schema.apiKeys.id });
      const keyId = inserted[0]?.id ?? 0;
      await audit(ctx, auth.caller.operatorType, "ai_operator.key_created", `key:${keyId}`, { name: args.name, readOnly: args.readOnly, expiresOn: args.expiresOn, ipAllowlist: args.ipAllowlist, dailyCap: args.dailyCap }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return { ok: true, reason: "ok_show_once", keyId, plainKey: plain };
    },
  }),

  /** Disable / enable (one click), or change expiry, IP allowlist or daily cap. */
  adminUpdateAiOperatorKey: defineAction({
    request: z.object({ apiKey: z.string(), keyId: z.number().int().positive(), disabled: z.boolean().optional(), expiresOn: z.string().max(10).optional(), ipAllowlist: z.string().max(1000).optional(), dailyCap: z.number().int().min(1).max(100000).optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await ownerOnly(ctx, args.apiKey, "adminUpdateAiOperatorKey", `key:${args.keyId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = ctx.db<typeof schema>();
      const row = (await db.select().from(schema.apiKeys).where(eq(schema.apiKeys.id, args.keyId)))[0];
      if (!row || row.keyType !== AI_OPERATOR_KEY_TYPE) return { ok: false, reason: "not_found: 没有这把 AI 运营密钥" };
      const patch: Partial<KeyRow> = {};
      if (args.disabled !== undefined) patch.disabled = args.disabled ? 1 : 0;
      if (args.expiresOn !== undefined) {
        const v = args.expiresOn.trim();
        const t = v ? endOfBeijingDay(v) : null;
        if (v && t === null) return { ok: false, reason: "bad_date: 到期日要写成 2026-12-31 这样" };
        patch.expiresAt = t;
      }
      if (args.ipAllowlist !== undefined) {
        const ipErr = checkIpList(args.ipAllowlist);
        if (ipErr) return { ok: false, reason: ipErr };
        patch.ipAllowlist = parseIpAllowlist(args.ipAllowlist).join(",");
      }
      if (args.dailyCap !== undefined) patch.dailyCap = args.dailyCap;
      if (Object.keys(patch).length === 0) return { ok: false, reason: "nothing_to_change: 没有要改的" };
      await db.update(schema.apiKeys).set(patch).where(eq(schema.apiKeys.id, row.id));
      const before = { disabled: row.disabled, expiresAt: row.expiresAt, ipAllowlist: row.ipAllowlist, dailyCap: row.dailyCap };
      await audit(ctx, auth.caller.operatorType, args.disabled === true && Object.keys(patch).length === 1 ? "ai_operator.key_disabled" : "ai_operator.key_updated", `key:${row.id}`, { name: row.name }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before, after: patch });
      ctx.invalidateQueries();
      return { ok: true, reason: "ok" };
    },
  }),
} satisfies ActionsModule;
