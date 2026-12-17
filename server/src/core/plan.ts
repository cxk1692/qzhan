import { bbpayOff } from "./bbpay_stop";
import { readDirectory, type Provider } from "./pay_directory";
// 套餐开关 (B 端清单第 3 步, 2026-10-31).
//
// A hosted shop (SA_HOSTED_SHOP=1, core/hosted.ts) runs on the state our 总控台 hands it: plan, paid-until date,
// suspended or not, the new features released to it, the add-ons it bought. The state is signed with our private
// key (Ed25519); the shop only takes a state whose signature checks against SA_CONTROL_PUBLIC_KEY, that names this
// shop (SA_SHOP_ID) and that is not older than the one it has. The jobs process fetches it every 10 minutes
// (syncPlanState); the owner may also paste one in (adminApplyPlanState). The shop owner can read it, never change it.
//
// What the state decides (planRefusal, asked by server.ts for every action; switchRefusal, asked when a setting
// changes):
//   - a feature outside the plan (or a new feature not released to the shop): its changes and its partners'
//     actions answer plan_locked, and its switches cannot be turned on (they are turned off when a state arrives);
//   - paid-until: 7 days' grace as normal, then 30 days with no new orders and a read-only admin, then the shop is
//     closed (the storefront shows a closed page); suspended (违规 / 欠费) closes it at once.
// The security features (人机验证、风险评分、限流、黑名单、卡密加密、防重复发货、熔断) are in every plan and never gated.
// aiqq.io itself has no plan: nothing here applies to it.
import { createPublicKey, verify, type KeyObject } from "node:crypto";
import type { Ctx } from "../space-sdk";
import { ACTION_CATEGORIES } from "./action_categories";
import { auditRow, now, sq } from "./db";
import { QZHAN_PROJECT_URL } from "./brand";
import { GPT_PLATFORMS } from "./gpt_platforms";
import { isHostedShop, isSelfHosted } from "./hosted";
import { stateGet, stateSet } from "./job_state";

export const PLANS = ["lite", "basic", "pro", "flagship"] as const;
export type Plan = (typeof PLANS)[number];
export const PLAN_NAMES: Record<Plan, string> = { lite: "轻量版", basic: "基础版", pro: "专业版", flagship: "旗舰版" };
const atLeast = (p: Plan, min: Plan) => PLANS.indexOf(p) >= PLANS.indexOf(min);

export type PlanState = {
  shop: string; plan: Plan; expiresAt: number; suspended: boolean; released: string[]; addons: string[]; issuedAt: number;
  /** 合规 (core/platform.ts): products taken down, products the platform approved after review, the word list */
  takedown?: number[]; approved?: number[]; blockedWords?: string[];
  /** Stripe 人工复核: products the 总控台 passed for the shop's own Stripe although a Stripe rule matched (core/stripe_rules.ts) */
  payGateways?: Provider[];
  stripeOk?: number[];
  upstreamHosts?: string[]; upstreamDenied?: string[];
  upstreamMoves?: { from: string; to: string }[];
  /** 货源固定出口: the one public IPv4 address the shops' 货源 calls leave from, for a supplier's IP 白名单 (absent = none) */
  supplyExitIp?: string;
  /** 发信额度 (后台重整第 6 步): how many emails this shop may send a day, set per shop in the 总控台 (default 300) */
  mailDaily?: number;
  /** 官网自助开店 (2026-11-04): opened on aiqq.io before 实名 was checked — the storefront shows 「即将开业」 and takes no orders; */
  kycPending?: boolean;
  /** 卖满 N 单再实名: the shop opened without 实名 and has sold this many orders — its owner is asked to get in
 * touch for the 实名 (the admin says so; the shop keeps selling). Absent = nothing due. */
  kycDue?: number;
  /** …or took this much in payments (yuan), whichever came first; sent with kycDue */
  kycDueYuan?: number;
  /** 卖满 N 单再实名: the shop is open to customers but its 实名 is not done yet. Absent = 实名 done, or a shop from before. */
  kycLater?: boolean;
  /** the line about Q站 at the foot of the shop's customer emails, as the 总控台 sets it */
  promo?: { text: string; textEn: string; url: string };
  /** 功能挂件: the widgets this shop has, as the 总控台 worked them out (tier, add-ons, this shop's
 * own 加减), and which tiers have each. A state without them (from before) goes by the plan, below. */
  features?: string[]; tiers?: Record<string, string[]>;
  gptPlatforms?: string[];
  /** 预存 + 按单手续费: the shop pays a share of each paid order from a balance kept by the 总控台 —
 * the rate, the balance and what its orders came to (fen, as of this state), when it ran out (0 = it has money). Absent = 月费. */
  fee?: { rateBp: number; balanceFen: number; cumFen: number; aiFen: number; lowFen: number; emptyAt: number };
  /** a 月费 shop that asked to move to fees when its paid time ends, with the deposit it already put in */
  feeNext?: { balanceFen: number };
  /** 下单和付款同一个网络: the 总控台 switch is on — a buyer pays an order only from the network it was
 * made from. Absent = off. */
  payIpCheck?: boolean;
  /** Cloudflare 发信 全开: the shop's platform mail goes to the 总控台, which sends it through Cloudflare;
 * Resend only when that does not work. Absent = Resend only (a state from before, or the switch is not on 全开). */
  cfMail?: boolean;
};

type FeatureDef = {
  label: string;
  /** the lowest plan that has it */
  plan?: Plan;
  /** bought separately (the state's addons) instead of by plan */
  addon?: string;
  /** the lowest plan that may buy the add-on */
  addonFrom?: Plan;
  /** shipped after the shop opened: off until the 总控台 releases it to this shop (state.released) */
  isNew?: boolean;
  /** every action of these categories belongs to the feature */
  categories?: string[];
  /** actions (names or patterns) that change something of the feature; reads stay open */
  actions?: (string | RegExp)[];
  /** its on / off settings */
  switches?: string[];
};
// 评估文档「功能怎么分档」(2026-10-30). Lite's own limits (50 products, codes only) come with the lite template.
export const PLAN_FEATURES: Record<string, FeatureDef> = {
  coupons: { label: "优惠券", plan: "basic", actions: [/Coupon/] },
  cart: { label: "购物车", plan: "pro", actions: ["createCart"] },
  agents: {
    label: "合作模式", plan: "pro", categories: ["agent"], actions: [/Agent/, /^adminSc/],
    switches: ["agent_self_collect_enabled"],
  },
  agent_perm: { label: "合作伙伴权限和分级", plan: "pro", actions: [/AgentPerm|AgentTier/], switches: ["agent_perm_enabled", "agent_tiers_enabled"] },
  agent_domains: { label: "合作伙伴自己绑域名", plan: "pro", actions: [/AgentDomain/], switches: ["agent_domain_selfserve_enabled"] },
  wholesalers: { label: "批发商模式", plan: "pro", categories: ["wholesaler"], actions: [/Wholesaler/] },
  wholesale_prices: { label: "批发商单独定价", plan: "pro", actions: [/WholesalerPrice/], switches: ["wholesale_spec_price_enabled"] },
  rich_content: { label: "商品富文本和横幅", plan: "pro", actions: [/RichDoc|RichContent|ContentImage|Snippet|Banner/], switches: ["rich_content_enabled", "banners_enabled"] },
  i18n: { label: "中英双语", plan: "pro", actions: [/Translat/], switches: ["translate_enabled"] },
  usdt_auto: { label: "USDT 自动到账", plan: "pro", switches: ["usdt_engine_enabled"] },
  alipay_official: { label: "官方支付宝", plan: "pro", actions: ["adminSaveAlipayAccount", "adminSwitchAlipayAccount", "adminSetAlipayWapFeeRate", "adminAlipaySelfTest"], switches: ["alipay_page_pay_enabled"] },
  child_agents: { label: "二级合作伙伴", plan: "flagship", actions: ["agentCreateChild", "agentSetChildShare", "adminSetChildShare"] },
  gpt_auto: { label: "GPT 自动代充", plan: "flagship", actions: [/^adminGptAuto/], switches: ["gpt_auto_enabled"] },
  sourced: { label: "选品池和手动发货", plan: "flagship", actions: [/Sourced/], switches: ["sourced_manual_delivery_enabled"] },
  // 2026-12-12 店主自带 AI，功能按本店的套餐和每把密钥的权限开放。
  ai_operator: { label: "AI 托管", plan: "lite", actions: [/AiOperator/, /^adminAi(Manual|Todo|Note|Request)/] },
  referral: { label: "推广员", plan: "flagship", categories: ["referral"], actions: [/Promoter|Referral|^referral/], switches: ["referral_enabled"] },
  lottery: { label: "抽奖", plan: "flagship", actions: [/Lottery|^lottery/], switches: ["lottery_enabled"] },
  // AI 客服 (Claude): 旗舰版自带; 专业版 too since 2026-12-05 (「专业版直接带 AI 客服」; it bought
  // it as an add-on, ¥88/月, before). The add-on stays so an old state that names it still opens it; it is no longer sold (addonFrom = plan).
  ai_support: { label: "AI 客服", plan: "pro", addon: "ai_support", addonFrom: "pro", actions: [/^adminAiSupport|^adminAiFaq/], switches: ["ai_support_enabled"] },
  // BBpay (清单 2d): from 基础版 again;
  // the old 轻量版 still takes it as an add-on
  bbpay: { label: "BBpay 收款", plan: "basic", addon: "bbpay", actions: ["bbpayCreatePayment"] },
  // 微信支付（虎皮椒）: 旗舰版; the owner's own 虎皮椒 account on the 收款 card (modules/pay_cards.ts). Ships 未发布.
  pay_xunhu: { label: "微信支付（虎皮椒）", plan: "flagship", isNew: true, actions: ["xunhuCreatePayment"] },
  // Stripe: the owner's own Stripe account on the 收款 card (plugins/adapters/stripe_shop.ts). Ships 未发布.
  pay_stripe: { label: "Stripe 收款", plan: "pro", isNew: true, actions: ["stripeCreatePayment"] },
  // 功能挂件 (core/widgets.ts): what used to be fixed for every shop of a plan
  // 外观 = 店铺样式（单页版 / 商城版）+ 这个样式里的配色
  theme_blackgold: { label: "商城版配色：默认黑金", plan: "lite" },
  theme_starry: { label: "商城版配色：蓝紫星空", plan: "pro" },
  theme_jelly: { label: "商城版配色：彩虹果冻", plan: "pro" },
  theme_mono: { label: "商城版配色：黑白灰简约", plan: "pro" },
  theme_macaron: { label: "商城版配色：马卡龙撞色", plan: "pro" },
  tpl_classic: { label: "商城版", plan: "pro" },
  tpl_lite: { label: "单页版", plan: "lite" },
  // 橱窗版 / 价目单版: every plan; no 购物车, a product is bought on its own like the single page
  tpl_show: { label: "橱窗版", plan: "lite" },
  tpl_menu: { label: "价目单版", plan: "lite" },
  // 添加到手机主屏幕: the shop's tip and its own phone icon. Not a switch here on purpose: the
  // owner's 「店里提示」 (home_screen_tip) is kept when the widget goes away and comes back; the page hides the tip by shop_off.
  // Going back to the automatic icon (adminResetHomeIcons) stays open: it only removes.
  home_screen: { label: "添加到手机主屏幕", plan: "lite", actions: ["adminSaveHomeIcons"] },
  pay_qr_alipay: { label: "支付宝收款码", plan: "lite", actions: [] },
  pay_qr_wechat: { label: "微信收款码", plan: "lite", actions: [] },
  pay_usdt: { label: "USDT 收款", plan: "lite", actions: [] },
  // 货源平台 › 开始用、用在哪些商品 (modules/supply_bind.ts, 2026-11-10)
  inst_prodseller: { label: "数字货源平台", plan: "basic", actions: [/^adminSupply(Start|Catalog|Bindings|Bind)$/] },
  // 店主之间批发 (modules/shop_supply.ts): taking goods from another shop; supplying is the 批发商 feature
  supply_buy: { label: "从别的店拿货", plan: "basic", actions: [/^adminUpstream/] },
  owner_telegram: { label: "Telegram 订单提醒", plan: "pro", isNew: true, actions: ["adminTgBind", "adminTgTest"] },
  // it on every press (tgOpPull). Turning an account's 「可以操作」 off stays open: it only takes a right away.
  owner_tg_manage: { label: "Telegram 管店", plan: "pro", isNew: true, actions: [] },
  // (the action names say Draw, not Lottery: /Lottery/ above belongs to the 抽奖转盘, which is paused for shops)
  owner_tg_group: { label: "Telegram 群机器人", plan: "pro", isNew: true, actions: ["adminTgGroupBind", "adminTgGroupSave", "adminTgGroupUndo", "adminTgDrawCreate", "adminTgDrawAgain"] },
  collect_fields: { label: "顾客填账号发货", plan: "basic", isNew: true, actions: ["adminSaveCollectMethod"] },
  peer_feed: { label: "同行动态", plan: "basic", isNew: true, actions: ["adminPeerJoin"] },
  price_board: { label: "全网比价", plan: "basic", isNew: true, actions: ["adminPriceAgree", "adminPriceQuery"] },
  // not released to any shop yet: until the 总控台 ticks it
  inst_orbitcard: { label: "开卡卡台（OrbitCard）", isNew: true },
};
/** 功能挂件: which widget a 收款方式 belongs to */
export const PAY_WIDGETS: Record<string, string> = { alipay: "pay_qr_alipay", wechat: "pay_qr_wechat", usdt: "pay_usdt", bbpay: "bbpay", alipay_wap: "alipay_official", xunhu: "pay_xunhu", xunhu_wechat: "pay_xunhu", stripe: "pay_stripe" };
/** 功能挂件: a 收款 gateway's api_instances type that belongs to a widget (a 货源平台's is inst_<type>) */
const INSTANCE_WIDGETS: Record<string, string> = { xunhu: "pay_xunhu", stripe_shop: "pay_stripe" };
/** 功能挂件: a theme's or a template's widget */
const themeWidget = (id: string) => `theme_${id.trim() || "blackgold"}`;
const templateWidget = (v: string) => {
  const t = v.trim();
  return t.startsWith("lite-") ? "tpl_lite" : t.startsWith("show-") ? "tpl_show" : t.startsWith("menu-") ? "tpl_menu" : "tpl_classic";
};
// 轻量版 (B 端清单第 2c 步): a single-page shop of up to 50 products, codes only (库存方式「卡券池」), paid by
// the owner's own QR code (支付宝 or 微信经营码, 2d) or USDT checked by hand; no cart (no other feature of basic and up either).
export const LITE_SPEC_LIMIT = 50;
export const BASIC_SPEC_LIMIT = 50;
export const LITE_PAYMENT_KEYS = new Set(["usdt", "alipay", "wechat"]);
const LITE_CODES_ONLY = "plan_locked: 轻量版只卖卡密（库存方式选「卡券池」），升级后可以卖别的";
const LITE_PAY_ONLY = "plan_locked: 轻量版只能用收款码和 USDT 收款，升级后可以用别的收款方式";
/** the 收款方式 an order asks for (the option id means what createOrder takes it for, resolveSpecOptions: a 收款方式库 method when the
 *  spec links any or is sourced, else the spec's own payment_options row) */
function orderPayKey(ctx: Ctx, args: Record<string, unknown>): string {
  const db = sq(ctx);
  const spec = db.query("SELECT is_sourced src FROM specs WHERE id = ?").get(Number(args.specId)) as { src: number } | null;
  const lib = spec?.src === 1 || (db.query("SELECT COUNT(*) n FROM spec_payment_methods WHERE spec_id = ?").get(Number(args.specId)) as { n: number }).n > 0;
  const pay = (lib
    ? db.query("SELECT method_key k FROM payment_methods WHERE id = ?").get(Number(args.paymentOptionId))
    : db.query("SELECT method_key k FROM payment_options WHERE id = ? AND spec_id = ?").get(Number(args.paymentOptionId), Number(args.specId))) as { k: string } | null;
  return pay?.k ?? "";
}
/** 基础版 is the single page: 50 products at most, counted like 轻量版's, by 规格; 专业版 up has no limit. Goods taken from another shop count. */
function basicSpecRefusal(ctx: Ctx, action: string, args: Record<string, unknown>): string {
  const adding = action === "adminUpstreamImport" ? ((args.items ?? []) as unknown[]).length : ((args.spec ?? {}) as { id?: number }).id == null ? 1 : 0;
  if (!adding) return "";
  const left = BASIC_SPEC_LIMIT - (sq(ctx).query("SELECT COUNT(*) n FROM specs WHERE is_sourced = 0").get() as { n: number }).n;
  if (adding <= left) return "";
  return `plan_limit: 基础版最多 ${BASIC_SPEC_LIMIT} 个商品${left > 0 ? `，还能上架 ${left} 个` : ""}，升级专业版不限`;
}
function liteRefusal(ctx: Ctx, action: string, args: Record<string, unknown>): string {
  const db = sq(ctx);
  if (action === "adminSaveSpec") {
    const spec = (args.spec ?? {}) as { id?: number; inventoryMode?: string };
    if ((spec.inventoryMode ?? "") !== "pool") return LITE_CODES_ONLY;
    if (spec.id == null && (db.query("SELECT COUNT(*) n FROM specs WHERE is_sourced = 0").get() as { n: number }).n >= LITE_SPEC_LIMIT) return `plan_limit: 轻量版最多 ${LITE_SPEC_LIMIT} 个商品规格，升级后不限`;
    const keys = [
      ...((args.payments ?? []) as { methodKey?: string }[]).map((x) => x.methodKey ?? ""),
      ...((args.paymentMethodIds ?? []) as number[]).map((id) => (db.query("SELECT method_key k FROM payment_methods WHERE id = ?").get(id) as { k: string } | null)?.k ?? ""),
    ];
    if (keys.some((k) => !LITE_PAYMENT_KEYS.has(k) && !(k === "bbpay" && featureAllowed(ctx, "bbpay")))) return LITE_PAY_ONLY;
  }
  if (action === "createOrder") {
    const spec = db.query("SELECT inventory_mode m, is_sourced src FROM specs WHERE id = ?").get(Number(args.specId)) as { m: string; src: number } | null;
    if (spec && spec.m !== "pool") return LITE_CODES_ONLY;
    const pay = orderPayKey(ctx, args);
    if (pay && !LITE_PAYMENT_KEYS.has(pay) && !(pay === "bbpay" && featureAllowed(ctx, "bbpay"))) return LITE_PAY_ONLY;
  }
  return "";
}
/** 专业版 has up to 50 agents; 旗舰版 has no limit */
export const PRO_AGENT_LIMIT = 50;
const AGENT_CREATING = new Set(["adminUpsertAgent", "adminApproveAgentApplication"]);
/** always open, whatever the state: reading and applying the state itself */
const PLAN_OPEN = new Set(["adminPlanStatus", "adminApplyPlanState", "planStatePush", "bbpayRedeemPush"]);
/** categories that only read or finish what was already paid: never gated by a feature */
const NEVER_FEATURE = new Set(["public_read", "customer", "callback_internal", "auth", "admin_read", "delivery", "card_reveal"]);

const DAY = 86_400_000;
export const GRACE_MS = 7 * DAY;
export const FROZEN_MS = 30 * DAY;
/** the 总控台 not reached for this long: the admin says so (the shop keeps running on the last state) */
export const STALE_MS = 72 * 3600_000;
export type Stage = "active" | "grace" | "frozen" | "closed" | "suspended";

const STATE_KEY = "plan_state";
type Stored = { signed: string; state: PlanState; fetchedAt: number };

// ---- signature ---------------------------------------------------------------------------------

let keyCache: { raw: string; key: KeyObject | null } = { raw: "", key: null };
function publicKey(): KeyObject | null {
  const raw = (process.env.SA_CONTROL_PUBLIC_KEY ?? "").trim();
  if (raw !== keyCache.raw) {
    let key: KeyObject | null = null;
    try {
      key = raw.includes("BEGIN") ? createPublicKey(raw) : raw ? createPublicKey({ key: Buffer.from(raw, "base64"), format: "der", type: "spki" }) : null;
    } catch {
      key = null;
    }
    keyCache = { raw, key };
  }
  return keyCache.key;
}
const b64u = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

/** A message as the 总控台 signs it: base64url(JSON) + "." + base64url(Ed25519 signature of the first part). */
function readSigned(signed: string): { ok: true; obj: Record<string, unknown> } | { ok: false; reason: string } {
  const key = publicKey();
  if (!key) return { ok: false, reason: "no_public_key: 服务器没有设 SA_CONTROL_PUBLIC_KEY" };
  const [body, sig, extra] = String(signed ?? "").trim().split(".");
  if (!body || !sig || extra !== undefined) return { ok: false, reason: "bad_format: 授权状态格式不对" };
  let good = false;
  try {
    good = verify(null, Buffer.from(body), key, b64u(sig));
  } catch {
    good = false;
  }
  if (!good) return { ok: false, reason: "bad_signature: 授权状态的签名不对" };
  try {
    const obj = JSON.parse(b64u(body).toString("utf8")) as unknown;
    return obj && typeof obj === "object" ? { ok: true, obj: obj as Record<string, unknown> } : { ok: false, reason: "bad_format: 授权状态读不出" };
  } catch {
    return { ok: false, reason: "bad_format: 授权状态读不出" };
  }
}

const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && Math.abs(v) <= 1e13 ? v : 0);
export function readSignedState(signed: string): { ok: true; state: PlanState } | { ok: false; reason: string } {
  const v = readSigned(signed);
  if (!v.ok) return v;
  // the fee fields come flat (billing: "fee", feeRateBp, feeBalanceFen, …: control/app.ts signedState) and are kept as PlanState.fee
  const s = v.obj as Omit<Partial<PlanState>, "fee" | "feeNext"> & { kind?: unknown; billing?: unknown; feeNext?: unknown; feeRateBp?: unknown; feeBalanceFen?: unknown; feeCumFen?: unknown; feeAiFen?: unknown; feeLowFen?: unknown; feeEmptyAt?: unknown };
  if (s.kind !== undefined || !PLANS.includes(s.plan as Plan) || typeof s.shop !== "string" || typeof s.expiresAt !== "number" || typeof s.issuedAt !== "number") return { ok: false, reason: "bad_format: 授权状态缺字段" };
  const shop = (process.env.SA_SHOP_ID ?? "").trim();
  if (!shop || s.shop !== shop) return { ok: false, reason: "wrong_shop: 这份授权状态不是给这家店的" };
  return {
    ok: true,
    state: {
      shop: s.shop, plan: s.plan as Plan, expiresAt: s.expiresAt, suspended: s.suspended === true, issuedAt: s.issuedAt,
      released: Array.isArray(s.released) ? s.released.map(String) : [], addons: Array.isArray(s.addons) ? s.addons.map(String) : [],
      takedown: Array.isArray(s.takedown) ? s.takedown.map(Number).filter(Number.isInteger) : [],
      approved: Array.isArray(s.approved) ? s.approved.map(Number).filter(Number.isInteger) : [],
      blockedWords: Array.isArray(s.blockedWords) ? s.blockedWords.map(String).filter(Boolean).slice(0, 2000) : [],
      payGateways: readDirectory(s.payGateways),
      ...(Array.isArray(s.stripeOk) ? { stripeOk: s.stripeOk.map(Number).filter(Number.isInteger).slice(0, 2000) } : {}),
      upstreamHosts: Array.isArray(s.upstreamHosts) ? s.upstreamHosts.map(String).filter(Boolean).slice(0, 200) : [],
      upstreamDenied: Array.isArray(s.upstreamDenied) ? s.upstreamDenied.map(String).filter(Boolean).slice(0, 200) : [],
      ...(Array.isArray(s.upstreamMoves) ? { upstreamMoves: s.upstreamMoves.filter((m): m is { from: string; to: string } => !!m && typeof m === "object" && typeof (m as { from?: unknown }).from === "string" && typeof (m as { to?: unknown }).to === "string").map((m) => ({ from: m.from.slice(0, 300), to: m.to.slice(0, 300) })).slice(0, 200) } : {}),
      ...(typeof s.supplyExitIp === "string" && /^\d{1,3}(\.\d{1,3}){3}$/.test(s.supplyExitIp) ? { supplyExitIp: s.supplyExitIp } : {}),
      ...(Array.isArray(s.gptPlatforms) ? { gptPlatforms: s.gptPlatforms.map(String).filter(Boolean).slice(0, 50) } : {}),
      ...(Number.isInteger(s.mailDaily) && (s.mailDaily as number) > 0 ? { mailDaily: s.mailDaily } : {}),
      ...(s.kycPending === true ? { kycPending: true } : {}),
      ...(Number.isInteger(s.kycDue) && (s.kycDue as number) > 0 ? { kycDue: s.kycDue as number } : {}),
      ...(Number.isInteger(s.kycDueYuan) && (s.kycDueYuan as number) > 0 ? { kycDueYuan: s.kycDueYuan as number } : {}),
      ...(s.kycLater === true ? { kycLater: true } : {}),
      ...(s.payIpCheck === true ? { payIpCheck: true } : {}),
      ...(s.cfMail === true ? { cfMail: true } : {}),
      ...(s.billing === "fee" ? { fee: { rateBp: int(s.feeRateBp), balanceFen: int(s.feeBalanceFen), cumFen: int(s.feeCumFen), aiFen: int(s.feeAiFen), lowFen: int(s.feeLowFen), emptyAt: int(s.feeEmptyAt) } } : {}),
      ...(s.billing !== "fee" && s.feeNext === "fee" ? { feeNext: { balanceFen: int(s.feeBalanceFen) } } : {}),
      ...(Array.isArray(s.features) ? { features: s.features.map(String) } : {}),
      ...(s.tiers && typeof s.tiers === "object" ? { tiers: Object.fromEntries(Object.entries(s.tiers).filter(([, t]) => Array.isArray(t)).map(([k, t]) => [k, (t as unknown[]).map(String)])) } : {}),
      ...(s.promo && typeof s.promo === "object" ? { promo: { text: String((s.promo as { text?: unknown }).text ?? "").slice(0, 200), textEn: String((s.promo as { textEn?: unknown }).textEn ?? "").slice(0, 200), url: /^https:\/\//.test(String((s.promo as { url?: unknown }).url ?? "")) ? String((s.promo as { url?: unknown }).url).slice(0, 300) : "" } } : {}),
    },
  };
}

/** 发信自动配好 (后台重整第 6 步): the 总控台 hands this shop its sending address and a key that can only send from it, and/or
 *  pauses or resumes its mail (paused: the reason, "" = resume). Signed like the plan state; an hour old at most. */
export function readPlatformMail(signed: string): { ok: true; from: string; key: string; dailyLimit: number; paused?: string; relay?: boolean } | { ok: false; reason: string } {
  const v = readSigned(signed);
  if (!v.ok) return v;
  const m = v.obj;
  if (m.kind !== "platform_mail" || typeof m.issuedAt !== "number") return { ok: false, reason: "bad_format: 不是发信设置消息" };
  const shop = (process.env.SA_SHOP_ID ?? "").trim();
  if (!shop || m.shop !== shop) return { ok: false, reason: "wrong_shop: 这条发信设置不是给这家店的" };
  if (Math.abs(now() - m.issuedAt) > 60 * 60_000) return { ok: false, reason: "stale: 发信设置消息过期了" };
  const from = typeof m.from === "string" && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(m.from) ? m.from : "";
  const key = typeof m.key === "string" && /^re_[A-Za-z0-9_]{10,200}$/.test(m.key) ? m.key : "";
  // relay: the address alone, no Resend key — the shop's mail goes through the 总控台 (core/cf_mail.ts)
  return { ok: true, from, key, dailyLimit: Number.isInteger(m.dailyLimit) ? (m.dailyLimit as number) : 0, ...(typeof m.paused === "string" ? { paused: m.paused.slice(0, 300) } : {}), ...(m.relay === true ? { relay: true } : {}) };
}

/** AI 客服由平台提供: the platform's Anthropic key and model for a shop with the AI 客服 add-on;
 * an empty key takes it back. An hour old at most, for this shop only. */
export function readPlatformAi(signed: string): { ok: true; key: string; model: string } | { ok: false; reason: string } {
  const v = readSigned(signed);
  if (!v.ok) return v;
  const m = v.obj;
  if (m.kind !== "platform_ai" || typeof m.issuedAt !== "number") return { ok: false, reason: "bad_format: 不是 AI 客服设置消息" };
  const shop = (process.env.SA_SHOP_ID ?? "").trim();
  if (!shop || m.shop !== shop) return { ok: false, reason: "wrong_shop: 这条 AI 客服设置不是给这家店的" };
  if (Math.abs(now() - m.issuedAt) > 60 * 60_000) return { ok: false, reason: "stale: AI 客服设置消息过期了" };
  const key = typeof m.key === "string" ? m.key.trim() : "";
  if (key && !/^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(key)) return { ok: false, reason: "bad_key: 钥匙格式不对" };
  const model = typeof m.model === "string" && /^claude-[a-z0-9.-]{3,60}$/.test(m.model) ? m.model : "";
  return { ok: true, key, model };
}

/** Telegram 「/status」: the 总控台 asks this shop for today's counts. A minute old at most, for this shop only. */
export function readTgStatusAsk(signed: string): { ok: true } | { ok: false; reason: string } {
  const v = readSigned(signed);
  if (!v.ok) return v;
  const m = v.obj;
  if (m.kind !== "tg_status" || typeof m.issuedAt !== "number") return { ok: false, reason: "bad_format: 不是 Telegram 查询" };
  const shop = (process.env.SA_SHOP_ID ?? "").trim();
  if (!shop || m.shop !== shop) return { ok: false, reason: "wrong_shop: 这条查询不是给这家店的" };
  if (Math.abs(now() - m.issuedAt) > 60_000) return { ok: false, reason: "stale: 查询过期了" };
  return { ok: true };
}

/** Telegram 管店 (modules/tg_manage.ts): one press or command of a bound Telegram account, signed by the 总控台. A minute old at most;
 *  the nonce makes it good once (the shop keeps the ones it saw). */
/** text: what the owner typed for this press (补卡密 pastes the codes here; nothing else uses it) */
export type TgOp = { ref: string; name: string; op: string; arg: string; text: string; nonce: string; issuedAt: number };
export function readTgOp(signed: string): ({ ok: true } & TgOp) | { ok: false; reason: string } {
  const v = readSigned(signed);
  if (!v.ok) return v;
  const m = v.obj;
  if (m.kind !== "tg_op" || typeof m.ref !== "string" || typeof m.op !== "string" || typeof m.nonce !== "string" || typeof m.issuedAt !== "number") return { ok: false, reason: "bad_format: 不是 Telegram 操作" };
  const shop = (process.env.SA_SHOP_ID ?? "").trim();
  if (!shop || m.shop !== shop) return { ok: false, reason: "wrong_shop: 这条操作不是给这家店的" };
  if (Math.abs(now() - m.issuedAt) > 60_000) return { ok: false, reason: "stale: 操作过期了" };
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(m.nonce) || !/^[a-f0-9]{16}$/.test(m.ref)) return { ok: false, reason: "bad_format: 不是 Telegram 操作" };
  return { ok: true, ref: m.ref, name: String(m.name ?? "").slice(0, 60), op: m.op.slice(0, 20), arg: String(m.arg ?? "").slice(0, 80), text: typeof m.text === "string" ? m.text.slice(0, 5000) : "", nonce: m.nonce, issuedAt: m.issuedAt };
}

/** BBpay 续期 (2026-11-02): a code the 总控台 got for this shop, to redeem with the owner's own BBpay key. An hour old at most. */
export function readBbpayRedeem(signed: string): { ok: true; code: string; idem: string; months: number } | { ok: false; reason: string } {
  const v = readSigned(signed);
  if (!v.ok) return v;
  const m = v.obj;
  if (m.kind !== "bbpay_redeem" || typeof m.code !== "string" || typeof m.idem !== "string" || typeof m.issuedAt !== "number") return { ok: false, reason: "bad_format: 不是兑换码消息" };
  const shop = (process.env.SA_SHOP_ID ?? "").trim();
  if (!shop || m.shop !== shop) return { ok: false, reason: "wrong_shop: 这个兑换码不是给这家店的" };
  if (Math.abs(now() - m.issuedAt) > 60 * 60_000) return { ok: false, reason: "stale: 兑换码消息过期了" };
  return { ok: true, code: m.code, idem: m.idem, months: Number(m.months ?? 0) };
}

// ---- the current state -------------------------------------------------------------------------

let readCache: { raw: string; stored: Stored | null } = { raw: "", stored: null };
function stored(ctx: Ctx): Stored | null {
  let raw = "";
  try {
    raw = stateGet(ctx, STATE_KEY);
  } catch {
    return null; // no job_state table (a bare test DB)
  }
  if (raw !== readCache.raw) {
    let parsed: Stored | null = null;
    try {
      parsed = raw ? (JSON.parse(raw) as Stored) : null;
    } catch {
      parsed = null;
    }
    readCache = { raw, stored: parsed };
  }
  return readCache.stored;
}

/**
 * 单店版 : the owner's own server has no 总控台 and no plan. The shop runs as if it held a state with every feature, that never
 * runs out and takes nothing down. What the 总控台 decides for a hosted shop is the owner's own setting here: the 禁售词 (「风控 › 禁售词」, `shop_blocked_words`, one per line; never saved = this
 * default list, saved empty = no check) and 防代付 (`pay_ip_check`, on until the owner turns it off).
 */
export const SELF_HOSTED_WORDS = ["反代", "破甲", "破限", "reverse proxy", "接码", "代收短信", "社工库", "跑分"];
function ownSetting(ctx: Ctx, key: string): string | null {
  try {
    const row = sq(ctx).query("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | null;
    return row ? row.value : null;
  } catch {
    return null; // a bare test DB, or no settings table yet
  }
}
/** 单店版: the owner's word list (「风控 › 禁售词」). */
export function selfBlockedWords(ctx: Ctx): string[] {
  const raw = ownSetting(ctx, "shop_blocked_words");
  if (raw === null) return SELF_HOSTED_WORDS;
  return [...new Set(raw.split(/[\n,，、]/).map((w) => w.trim()).filter(Boolean))].slice(0, 500);
}
/** 单店版: 防代付 (下单和付款要同一个网络), on until the owner turns it off. */
export function selfPayIpCheck(ctx: Ctx): boolean {
  return (ownSetting(ctx, "pay_ip_check") ?? "1").trim() !== "0";
}
/** 单店版: what only works through Q站's own 总控台 and its bots (Telegram 提醒 / 管店 / 群机器人 are the 总控台's bots, 同行动态 and
 *  全网比价 are its data, 从别的店拿货 goes shop to shop through it); 开卡卡台 is not a shop feature; BBpay stops on 2027-01-18,
 *  so 单店版 never offers it. Off, so out of the menu and the 收款方式 cards, and refused. */
export const SELF_HOSTED_OFF = ["owner_telegram", "owner_tg_manage", "owner_tg_group", "peer_feed", "price_board", "supply_buy", "inst_orbitcard", "bbpay"];
let selfState: PlanState | null = null;
export function selfHostedState(): PlanState {
  const features = Object.keys(PLAN_FEATURES).filter((k) => !SELF_HOSTED_OFF.includes(k));
  selfState ??= {
    shop: (process.env.SA_SHOP_ID ?? "").trim() || "self", plan: "flagship", expiresAt: Number.MAX_SAFE_INTEGER, suspended: false,
    released: features, addons: [...new Set(Object.values(PLAN_FEATURES).map((f) => f.addon).filter((a): a is string => !!a))],
    issuedAt: 0, features, blockedWords: SELF_HOSTED_WORDS, payIpCheck: true,
    // GPT 代充: every platform we have code for can be connected; the master switch gpt_auto_enabled stays off until the owner turns it on
    gptPlatforms: GPT_PLATFORMS.map((p) => p.key),
  };
  return selfState;
}

export type PlanView = { hosted: boolean; state: PlanState | null; plan: Plan; stage: Stage; stale: boolean; fetchedAt: number };
/** The shop's plan now. A hosted shop that has no state yet runs as 基础版 until the first one arrives (全局核对第 11 条, 2026-11-05:
 * 轻量版 is no longer sold, so falling back to it shut features every paying shop has), and that is logged once a day. */
export function currentPlan(ctx: Ctx, at = now()): PlanView {
  if (!isHostedShop()) return { hosted: false, state: null, plan: "flagship", stage: "active", stale: false, fetchedAt: 0 };
  if (isSelfHosted()) return { hosted: true, state: { ...selfHostedState(), blockedWords: selfBlockedWords(ctx), payIpCheck: selfPayIpCheck(ctx) }, plan: "flagship", stage: "active", stale: false, fetchedAt: at };
  const st = stored(ctx);
  const s = st?.state ?? null;
  const fetchedAt = st?.fetchedAt ?? 0;
  if (!s) {
    try {
      const day = new Date(at).toISOString().slice(0, 10);
      if (stateGet(ctx, "plan_missing_day") !== day) { stateSet(ctx, "plan_missing_day", day); auditRow(ctx, "system", "plan.state_missing", "plan", { fetchedAt, fallback: "basic" }, { operatorType: "system" }); }
    } catch { /* a bare test DB */ }
    return { hosted: true, state: null, plan: "basic", stage: "active", stale: true, fetchedAt };
  }
  const stage: Stage = s.suspended ? "suspended" : at < s.expiresAt ? "active" : at < s.expiresAt + GRACE_MS ? "grace" : at < s.expiresAt + GRACE_MS + FROZEN_MS ? "frozen" : "closed";
  return { hosted: true, state: s, plan: s.plan, stage, stale: at - fetchedAt > STALE_MS, fetchedAt };
}

/** Does the shop have this feature? (aiqq.io: always.) */
export function featureAllowed(ctx: Ctx, key: string): boolean {
  const v = currentPlan(ctx);
  if (!v.hosted) return true;
  const f = PLAN_FEATURES[key];
  if (!f) return true;
  // BBpay 停服: from 2027-01-11 no shop takes BBpay, whatever an older state says (core/bbpay_stop.ts)
  if (key === "bbpay" && bbpayOff()) return false;
  // 功能挂件: what the 总控台 worked out for this shop decides (a state from before it has none: by the plan, as below)
  if (Array.isArray(v.state?.features)) return v.state.features.includes(key);
  if (f.isNew && !(v.state?.released ?? []).includes(key)) return false;
  if (f.addon && (v.state?.addons ?? []).includes(f.addon) && (!f.addonFrom || atLeast(v.plan, f.addonFrom))) return true;
  if (f.addon && !f.plan) return false;
  return f.plan ? atLeast(v.plan, f.plan) : true;
}
/** 店面跟着套餐走: the features a customer can see on the shop
 * itself. getStorefront tells the page which of them this shop does not have (settings.shop_off) and the page hides them:
 * agents = 黑金合作价, 「我要合作」, 合作中心 › 合作; wholesalers = 合作中心 › 批发合作; referral = the 推广员协议 link;
 * home_screen = the 「添加到手机主屏幕」 tip and footer link (web/src/HomeScreen.tsx).
 * (购物车 and 中英切换 are 商城版 only: the single page 基础版 has shows neither.) */
export const STOREFRONT_FEATURES = ["agents", "wholesalers", "referral", "home_screen"] as const;
export function storefrontOff(ctx: Ctx): string[] {
  return STOREFRONT_FEATURES.filter((k) => !featureAllowed(ctx, k));
}
/** 合作伙伴 work here: a partner's link, prices and orders count only then (aiqq.io: always). Without it a ref code is a plain visit. */
export function partnersOpen(ctx: Ctx): boolean {
  return featureAllowed(ctx, "agents");
}
/** what a locked feature says to the owner, without the plan_locked: prefix (the 收款 cards show it) */
export function featureLockedText(ctx: Ctx, key: string): string {
  return PLAN_FEATURES[key] ? lockedReason(key, ctx).replace(/^plan_locked:\s*/, "") : "";
}
function lockedReason(key: string, ctx?: Ctx): string {
  const f = PLAN_FEATURES[key]!;
  const view = ctx ? currentPlan(ctx) : undefined;
  const tiers = view?.state?.tiers?.[key];
  // an add-on sold below the plan that has it; AI 客服 is not any more (addonFrom = plan, 2026-12-05), so it reads like any other feature
  const sold = !!f.addon && f.addonFrom !== f.plan;
  if (tiers && !sold) {
    const low = PLANS.find((p) => tiers.includes(p) && (p !== "lite" || view?.plan === "lite"));
    return low ? `plan_locked: 「${f.label}」是${PLAN_NAMES[low]}起的功能，升级后可用` : `plan_locked: 「${f.label}」还没有对本店开放`;
  }
  if (sold && f.plan && f.addonFrom) return `plan_locked: 「${f.label}」是${PLAN_NAMES[f.plan]}起的功能，${PLAN_NAMES[f.addonFrom]}也可以单独开通`;
  if (sold && f.plan) return `plan_locked: 「${f.label}」是${PLAN_NAMES[f.plan]}起的功能，低一些的套餐可以单独开通`;
  if (sold && f.addonFrom) return `plan_locked: 「${f.label}」要单独开通（${PLAN_NAMES[f.addonFrom]}起可以加）`;
  if (sold) return `plan_locked: 「${f.label}」要单独开通`;
  if (f.isNew) return `plan_locked: 「${f.label}」还没有对本店开放`;
  return `plan_locked: 「${f.label}」是${PLAN_NAMES[f.plan ?? "basic"]}的功能，升级后可用`;
}
export function featuresOfAction(action: string, category: string): string[] {
  const out: string[] = [];
  for (const [key, f] of Object.entries(PLAN_FEATURES)) {
    if (f.categories?.includes(category) || f.actions?.some((a) => (typeof a === "string" ? a === action : a.test(action)))) out.push(key);
  }
  return out;
}

const STAGE_REASON: Record<Exclude<Stage, "active" | "grace">, string> = {
  frozen: "plan_expired: 套餐已到期，续费后恢复（现在只能查看）",
  closed: "shop_closed: 本店已停用",
  suspended: "shop_suspended: 本店已被平台停用",
};
/** 预存 + 按单手续费: a shop on fees is frozen only because its balance ran out (7 days after), so it says so */
export const FEE_EMPTY_REASON = "plan_expired: 按单付费的余额用完了，充值后马上恢复（现在只能查看）";
export const KYC_PENDING_REASON = "shop_prelaunch: 本店正在准备开业，暂时还不能下单";
/** 官网自助开店: 实名 not yet approved (the storefront shows 「即将开业」) */
export function kycPending(ctx: Ctx): boolean {
  const v = currentPlan(ctx);
  return v.hosted && v.state?.kycPending === true;
}
export function kycUnverified(ctx: Ctx): boolean {
  const v = currentPlan(ctx);
  return v.hosted && (v.state?.kycLater === true || v.state?.kycPending === true);
}
const FROZEN_OPEN = new Set(["public_read", "customer", "delivery", "card_reveal", "admin_read", "auth", "callback_internal"]);
const CLOSED_OPEN = new Set(["admin_read", "auth", "callback_internal"]);

/** The answer for an action the shop's plan does not allow now, or "" to go on. server.ts asks before anything else. */
export function planRefusal(ctx: Ctx, action: string, args: Record<string, unknown> = {}): string {
  if (!isHostedShop() || PLAN_OPEN.has(action)) return "";
  const v = currentPlan(ctx);
  const category = ACTION_CATEGORIES[action] ?? "admin_write";
  if (v.stage === "frozen" && !FROZEN_OPEN.has(category)) return v.state?.fee ? FEE_EMPTY_REASON : STAGE_REASON.frozen;
  if ((v.stage === "closed" || v.stage === "suspended") && !CLOSED_OPEN.has(category)) return STAGE_REASON[v.stage];
  if (v.state?.kycPending && (category === "order_create" || category === "payment_create")) return KYC_PENDING_REASON;
  if (v.plan === "lite" && (action === "adminSaveSpec" || action === "createOrder")) {
    const lite = liteRefusal(ctx, action, args);
    if (lite) return lite;
  }
  if (v.plan === "basic" && (action === "adminSaveSpec" || action === "adminUpstreamImport")) {
    const basic = basicSpecRefusal(ctx, action, args);
    if (basic) return basic;
  }
  if (NEVER_FEATURE.has(category)) return "";
  for (const key of featuresOfAction(action, category)) if (!featureAllowed(ctx, key)) return lockedReason(key, ctx);
  // 功能挂件: a 收款方式 or a 货源平台 this shop's widgets do not include (only by the new state: before it nothing was gated here)
  if (Array.isArray(v.state?.features)) {
    if (action === "createOrder") {
      const w = PAY_WIDGETS[orderPayKey(ctx, args)];
      if (w && !featureAllowed(ctx, w)) return lockedReason(w, ctx);
    }
  }
  if (action === "adminUpsertInstance") {
    const w = INSTANCE_WIDGETS[String(args.type ?? "")] ?? `inst_${String(args.type ?? "")}`;
    if (PLAN_FEATURES[w] && !featureAllowed(ctx, w)) return lockedReason(w, ctx);
  }
  if (AGENT_CREATING.has(action) && v.plan === "pro" && !(action === "adminUpsertAgent" && args.id != null)) {
    const n = (sq(ctx).query("SELECT COUNT(*) n FROM agents WHERE archived_at IS NULL").get() as { n: number }).n;
    if (n >= PRO_AGENT_LIMIT) return `plan_limit: 专业版最多 ${PRO_AGENT_LIMIT} 个合作伙伴，升级旗舰版不限`;
  }
  return "";
}

/** A setting change the plan does not allow (a feature's switch turned on, a theme outside 基础版), or "". */
export function switchRefusal(ctx: Ctx, key: string, value: string): string {
  if (!isHostedShop()) return "";
  if (key === "email_monthly_quota") return "platform_owned: 发信额度由平台统一设置";
  const widgetState = Array.isArray(currentPlan(ctx).state?.features);
  if (key === "site_theme" && PLAN_FEATURES[themeWidget(value)] && !featureAllowed(ctx, themeWidget(value))) return widgetState ? lockedReason(themeWidget(value), ctx) : `plan_locked: 商城版的这套配色是${PLAN_NAMES.pro}的功能，升级后可用`;
  if (key === "shop_template" && !featureAllowed(ctx, templateWidget(value))) return widgetState ? lockedReason(templateWidget(value), ctx) : "plan_locked: 商城版是专业版的功能，升级后可用";
  if (value.trim() !== "1") return "";
  for (const [fk, f] of Object.entries(PLAN_FEATURES)) if (f.switches?.includes(key) && !featureAllowed(ctx, fk)) return lockedReason(fk, ctx);
  return "";
}

/** 发信额度: emails a hosted shop
 * may send a day (the 总控台 sets it per shop; 300 until it says otherwise). aiqq.io has no such cap (0). */
export const MAIL_DAILY_DEFAULT = 300;
export function mailDailyCap(ctx: Ctx): number {
  if (!isHostedShop() || isSelfHosted()) return 0; // 单店版: the owner's own mail account, no allowance from us
  const n = Number(currentPlan(ctx).state?.mailDaily);
  return Number.isInteger(n) && n > 0 ? n : MAIL_DAILY_DEFAULT;
}

/** Q站: the line at the foot of a hosted
 * shop's customer emails — the 总控台's words and link, or ours until it sends them. aiqq.io's own emails have none. */
export const MAIL_PROMO_DEFAULT = { text: "本店由 Q站 提供开店服务：几分钟开一家自己的数字商品店，收款、发货、发信都帮你配好", textEn: "This shop runs on Q站: open your own digital goods shop in minutes — payments, delivery and email all set up for you", url: "https://aiqq.io" };
export function mailPromo(ctx: Ctx, lang: "zh" | "en" = "zh"): { text: string; url: string } | undefined {
  if (!isHostedShop()) return undefined;
  // 单店版: the attribution, always (ADDITIONAL-TERMS.md 1); there is no 总控台 to send other words
  if (isSelfHosted()) return { text: lang === "en" ? "Built with Q站" : "由 Q站 搭建", url: QZHAN_PROJECT_URL };
  const p = currentPlan(ctx).state?.promo;
  const text = (lang === "en" ? p?.textEn || MAIL_PROMO_DEFAULT.textEn : p?.text || MAIL_PROMO_DEFAULT.text).trim();
  return text ? { text, url: p?.url || MAIL_PROMO_DEFAULT.url } : undefined;
}

/** The template the page uses: a lite shop that has not chosen one (the 商城, which it doesn't have) gets the single page in blue. */
export function effectiveShopTemplate(ctx: Ctx, chosen: string): string {
  return templateWidget(chosen) === "tpl_classic" && currentPlan(ctx).plan === "lite" && isHostedShop() ? "lite-blue" : chosen;
}
/** Turn off what the plan no longer has (after a new state): switches of locked features, a theme outside the plan. */
function enforce(ctx: Ctx): string[] {
  const off: string[] = [];
  const db = sq(ctx);
  for (const [fk, f] of Object.entries(PLAN_FEATURES)) {
    if (featureAllowed(ctx, fk)) continue;
    for (const k of f.switches ?? []) if (db.query("UPDATE settings SET value = '0' WHERE key = ? AND value = '1'").run(k).changes) off.push(k);
  }
  // a theme this shop no longer has goes back to the first it has
  const theme = (db.query("SELECT value FROM settings WHERE key = 'site_theme'").get() as { value: string } | null)?.value ?? "";
  if (theme && PLAN_FEATURES[themeWidget(theme)] && !featureAllowed(ctx, themeWidget(theme))) {
    const next = ["blackgold", "starry", "jelly", "mono", "macaron"].find((id) => featureAllowed(ctx, themeWidget(id))) ?? "blackgold";
    if (db.query("UPDATE settings SET value = ? WHERE key = 'site_theme' AND value != ?").run(next, next).changes) off.push("site_theme");
  }
  // 功能挂件 (only by the new state): a template or a 收款方式 taken away stops showing; the owner turns a 收款方式 back on when it returns
  if (Array.isArray(currentPlan(ctx).state?.features)) {
    const tpl = (db.query("SELECT value FROM settings WHERE key = 'shop_template'").get() as { value: string } | null)?.value ?? "";
    if (!featureAllowed(ctx, templateWidget(tpl))) {
      // the first style it still has: 单页版 (blue), else the 商城, else 橱窗版 (白瓷); none at all: left as it is
      const next = featureAllowed(ctx, "tpl_lite") && !tpl.trim().startsWith("lite-") ? "lite-blue"
        : featureAllowed(ctx, "tpl_classic") ? ""
        : featureAllowed(ctx, "tpl_show") && !tpl.trim().startsWith("show-") ? "show-white"
        : tpl;
      if (next !== tpl) { db.query("INSERT INTO settings (key, value) VALUES ('shop_template', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(next); off.push("shop_template"); }
    }
    for (const [method, w] of Object.entries(PAY_WIDGETS)) if (!featureAllowed(ctx, w) && db.query("UPDATE payment_methods SET is_active = 0 WHERE method_key = ? AND is_active = 1").run(method).changes) off.push(`pay:${method}`);
  }
  return off;
}

// what else a new state sets in motion (core/platform.ts registers the takedown / review enforcement)
const appliedHooks: ((ctx: Ctx) => void)[] = [];
export function onPlanApplied(fn: (ctx: Ctx) => void): void {
  appliedHooks.push(fn);
}
/** Take a signed state (from the 总控台, or pasted by the owner). An older one than the shop has is refused. */
export function applyPlanState(ctx: Ctx, signed: string, source: string): { ok: boolean; reason: string; turnedOff: string[] } {
  if (!isHostedShop()) return { ok: false, reason: "not_hosted: 这不是托管店", turnedOff: [] };
  if (isSelfHosted()) return { ok: false, reason: "self_hosted: 单店版没有套餐，所有功能都开着", turnedOff: [] };
  const r = readSignedState(signed);
  if (!r.ok) return { ok: false, reason: r.reason, turnedOff: [] };
  const before = stored(ctx);
  if (before && r.state.issuedAt < before.state.issuedAt) return { ok: false, reason: "stale_state: 这份授权状态比现在的旧", turnedOff: [] };
  const same = before && r.state.issuedAt === before.state.issuedAt;
  stateSet(ctx, STATE_KEY, JSON.stringify({ signed: signed.trim(), state: r.state, fetchedAt: now() } satisfies Stored));
  const turnedOff = enforce(ctx);
  for (const fn of appliedHooks) {
    try { fn(ctx); } catch (e) { console.error("[plan] hook failed:", e); }
  }
  if (!same) {
    auditRow(ctx, "system", "plan.state_applied", r.state.shop, { source, plan: r.state.plan, expiresAt: r.state.expiresAt, suspended: r.state.suspended, released: r.state.released, addons: r.state.addons, turnedOff }, { operatorType: "system", before: before?.state ?? null, after: r.state });
  }
  return { ok: true, reason: same ? "unchanged" : "applied", turnedOff };
}

/** jobs: fetch this shop's state from the 总控台 (SA_CONTROL_URL) and take it. */
export async function syncPlanState(ctx: Ctx): Promise<{ status: "ok" | "noop" | "error"; summary: string }> {
  if (!isHostedShop()) return { status: "noop", summary: "不是托管店" };
  if (isSelfHosted()) return { status: "noop", summary: "单店版没有总控台" };
  const base = (process.env.SA_CONTROL_URL ?? "").trim().replace(/\/+$/, "");
  const shop = (process.env.SA_SHOP_ID ?? "").trim();
  if (!base || !shop) return { status: "noop", summary: "没有设总控台地址或店铺编号" };
  let text = "";
  try {
    const token = (process.env.SA_CONTROL_TOKEN ?? "").trim();
    // 发信额度: the shop tells the 总控台 how many emails it sent today and whether it hit its allowance
    const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const dayStart = Date.parse(`${day}T00:00:00+08:00`);
    const sent = (sq(ctx).query("SELECT COUNT(*) n FROM email_logs WHERE created_at >= ? AND status != '跳过'").get(dayStart) as { n: number }).n;
    const capHit = stateGet(ctx, "mail_cap_hit_day") === day ? 1 : 0;
    const res = await fetch(`${base}/plan-state/${encodeURIComponent(shop)}?mailSent=${sent}&mailCapHit=${capHit}&day=${day}`, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return { status: "error", summary: `总控台回答 HTTP ${res.status}` };
    text = (await res.text()).trim();
  } catch (e) {
    return { status: "error", summary: `连不上总控台：${e instanceof Error ? e.message : String(e)}`.slice(0, 200) };
  }
  const r = applyPlanState(ctx, text, "control");
  if (!r.ok) return { status: "error", summary: r.reason };
  const v = currentPlan(ctx);
  return { status: r.reason === "applied" ? "ok" : "noop", summary: `${PLAN_NAMES[v.plan]}，${v.stage}${r.turnedOff.length ? `，关掉 ${r.turnedOff.join("、")}` : ""}` };
}
