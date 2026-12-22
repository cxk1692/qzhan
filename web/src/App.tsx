import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, PARTNER_SESSION, agentSettlementApi, alipayCreatePayment, alipayWapReturnedPayableYuan, bbpayCreatePayment, stripeCreatePayment, lookupGptSubscriptions, submitGptPaymentProof, wholesalerApi, xunhuCreatePayment, xunhuReturnedPayableYuan, xunhuReturnedFeeYuan, zpayCreatePayment, type AgentSettlementConfirmRow, type GptPaymentMethod, type GptSubscriptionLookupRow, type WholesalerLedgerEntry, type WholesalerOrder, type WholesalerProduct } from "./api";
import { CardViewPanel } from "./CardView";
import { LegalConsent, LegalFooter, LegalPage, legalRoute, PartnerLegalPrompt, useConsentVersions } from "./Legal";
import { PayHandoffPage, payHandoffRoute } from "./PayHandoff";
import { ConfirmDeliveryPage } from "./ConfirmDelivery";
import { DeliveryCard, DeliveryDoneNote, parseDelivery } from "./DeliveryContent";
import { detectLang, localizeStorefront, saveLang, setCurrentLang, termText, tf, tz, type Lang } from "./i18n";
import { RichContent, ProductRichContent, coverSrc, safeHref } from "./rich";
import { HomeCarousel, NoticeBar, ProductIntro, TopBanner, useProductRich, useStoreBanners, type StoreBanner } from "./RichStore";
import { AiSupportButton, AiSupportChat } from "./AiSupport";
import { UsdtOnlyNotice, UsdtPaySheet } from "./UsdtPay"; // USDT 聚合收款 (phase5-usdt.md)
type UsdtSheetRef = { kind: "order" | "card_application" | "card_recharge"; id: string; email: string; secret: string };
import { AgentSelfCollectTab, SelfCollectChooser, SelfCollectOrderExtras, SelfCollectPayPanel, useAgentSelfCollectVisible } from "./SelfCollect"; // 合作伙伴自有收款 (phase5-self-collect.md)
import { PartnerLoginPage } from "./PartnerLogin";
import { authKeyLoginInfo, authLogout, type KeyLoginInfo } from "./auth";
import { SiteNotice } from "./SiteNotice"; // 熔断时的中性提示条 (phase5-breaker.md)
import { RetailBanner } from "./RetailClose"; // 停止零售 (B 端清单第 0 步)
import { capturePromoterClick, forgetPromoterAttribution, promoterAttribution, PromoterJoinPage, PromoterPortalPage } from "./Referral"; // 推广员 L6
import { ShareButton } from "./Share"; // 商品分享 (phase5-share.md)
import { LotteryOrdersHint, LotteryOrderTag, LotteryPage, lotteryRoute } from "./Lottery"; // 抽奖转盘 L7
import { THEMES, ThemeOptionButton, normalizeThemeId, type ThemeId } from "./themes";
import { GptOrderActions } from "./GptOrderActions";
import { apiDoc, isHostedShop, isPageTemplate, shopTemplate, siteHost, siteName, siteOrigin } from "./brand"; // 去品牌化 (B 端清单第 1 步)
import { lazyPage } from "./lazyPage";
import { LiteShop } from "./LiteShop"; // 轻量版单页小店 (B 端清单第 2c 步)
import { HomeScreenTip } from "./HomeScreen"; // 添加到手机主屏幕 (2026-12-01)
export { THEME_IDS, THEMES, ThemeMiniPreview, ThemeOptionButton, normalizeThemeId } from "./themes";
export type { ThemeId, ThemeMeta } from "./themes";

// the 后台 and the Q站 官网 (2026-11-03, 自助开店 2026-11-04) load when opened: a shop's customers do not download them (瘦身 2026-11-13)
const AdminApp = lazyPage(() => import("./Admin").then((m) => m.AdminApp));
// 橱窗版 / 价目单版 (2026-12-03): only the shops that use them download them (ShowcaseShop.tsx + showcase.css)
const ShowcaseShop = lazyPage(() => import("./ShowcaseShop").then((m) => m.ShowcaseShop));
// pages only a 合作伙伴 opens in their portal: 合作权限和级别 (phase5-agent-perm.md), 自有域名, 选品池手动发货
const AgentPermPortal = lazyPage(() => import("./AgentPermPortal").then((m) => m.AgentPermPortal));
const AgentDomains = lazyPage(() => import("./AgentDomains").then((m) => m.AgentDomains));
const AgentSourcedManualOrders = lazyPage(() => import("./SourcedManualOrders").then((m) => m.AgentSourcedManualOrders));

type Section = "shop" | "orders" | "card" | "activities" | "me" | "gpt";
type VersionPref = "auto" | "mobile" | "desktop";

// type: 选品池手动发货的资料类型 text / account / link / contact (0193); other products leave it out
interface FieldDef { key: string; label: string; placeholder: string; required: boolean; secret: boolean; multiline?: boolean; type?: string }
interface FulOpt { id: number; name: string; description: string; priceDeltaYuan: number; requiredFields: FieldDef[] }

function isValidFulfillmentOption(option: FulOpt | null | undefined): option is FulOpt {
  return option != null
    && Number.isInteger(option.id)
    && option.id > 0
    && typeof option.name === "string"
    && option.name.trim().length > 0;
}

export function createOrderErrorMessage(reason: string, fulfillment: FulOpt | null): string {
  if (reason === "turnstile_failed") return tz("人机验证失败，请重试");
  if (reason === "payment_proof_required") return tz("请先填写付款凭证，再提交订单。");
  if (reason === "email_confirm_mismatch") return tz("两次输入的邮箱不一致");
  if (reason === "bad_option") return tz("购买选项无效，请刷新页面重试");
  if (reason.startsWith("missing_")) {
    const key = reason.slice("missing_".length).trim();
    const label = fulfillment?.requiredFields.find((field) => field.key === key)?.label.trim();
    return tf("请填写 {0}", label || key);
  }
  if (reason.startsWith("price_too_low")) {
    const detail = reason.slice("price_too_low".length).replace(/^\s*[:：_=-]\s*/, "").trim();
    if (!detail) return reason;
    if (/^\d+(?:\.\d+)?$/.test(detail)) return tf("价格不能低于 ¥{0}", detail);
    return detail;
  }
  return serverReasonText(reason);
}
// 2026-10-27: a refused coupon says which condition failed (was one line for every case).
// `reason` is the server's reason, with or without the "coupon_" prefix; `info` comes from the coupon preview.
type CouponInfo = { minSpendYuan?: number; validFrom?: string; validTo?: string };
export function couponRefusal(reason: string, info: CouponInfo = {}): string {
  const r = reason.startsWith("coupon_") ? reason.slice("coupon_".length) : reason;
  switch (r) {
    case "not_found": return tz("没有这张优惠券，请核对券码。");
    case "disabled": return tz("这张优惠券已停用。");
    case "not_started": return info.validFrom ? tf("这张优惠券还没开始，北京时间 {0} 起才能用。", info.validFrom) : tz("这张优惠券还没到开始使用的时间。");
    case "expired": return info.validTo ? tf("这张优惠券已过期（北京时间 {0} 截止）。", info.validTo) : tz("这张优惠券已过期。");
    case "used_up": return tz("这张优惠券已经被用完了。");
    case "min_spend": return info.minSpendYuan ? tf("还没到这张优惠券的最低金额：满 ¥{0} 才能用。", info.minSpendYuan) : tz("还没到这张优惠券的最低金额。");
    case "wrong_spec": return tz("这张优惠券不适用这个商品。");
    case "per_email_used_up": return tz("这个邮箱已经用过这张优惠券了。");
    case "device_daily_used": return tz("这张优惠券今天在这台设备上已用过，请明天再用。");
    case "one_coupon_only": return tz("一次付款只能用一张优惠券，请只填一个券码。");
    case "email_mismatch": return tz("这张优惠券已绑定其他邮箱，请使用绑定邮箱下单。");
    case "email_required": return tz("这张优惠券已绑定邮箱，请先填写收货邮箱再使用。");
    default: return tz("这张优惠券现在不能使用，请核对券码、有效期和使用条件。");
  }
}

// "code: 中文说明" from the server → the explanation, in the customer's language
function serverReasonText(reason: string): string {
  const explained = reason.match(/^[a-z_]+:\s*(.+)$/);
  return tz(explained ? explained[1]! : reason);
}

// a 去支付 refusal the customer can act on ("bbpay_page_open: …请 15 分钟后再试"); null = the generic message
function gatewayReasonText(reason: string | undefined): string | null {
  if (!reason || reason.startsWith("bbpay_error") || !/^(bbpay_|stripe_(amount_too_small|already_paid|busy|not_configured)|coupon_used_up|pay_ip_mismatch)/.test(reason)) return null;
  const explained = reason.match(/^[a-z_]+:\s*(.+)$/);
  return explained ? tz(explained[1]!) : null;
}

// 2026-10-23: refusals of 开卡 / 卡充值 / 合作申请 (field checks, limits, human check) → the
// customer's language; null for reasons the form handles itself.
const TURNSTILE_CLIENT_FAILED = "turnstile_failed: 人机验证失败，请重试";
function applicationRefusalText(reason: string): string | null {
  const code = reason.split(":")[0]!.trim();
  const detail = reason.slice(code.length + 1).trim();
  const label = /「([^」]+)」/.exec(detail)?.[1] ?? "";
  switch (code) {
    case "field_required": return tf("请填写「{0}」", tz(label));
    case "field_too_long": return tf("「{0}」太长了，最多 {1} 个字", tz(label), /最多 (\d+)/.exec(detail)?.[1] ?? "");
    case "field_invalid": return label ? tf("「{0}」里有不支持的特殊字符，请删掉后再提交", tz(label)) : tz("资料里有不支持的内容，请检查后再提交");
    case "email_invalid": return tz("邮箱格式不对，请检查后再提交");
    case "proof_required": return tz("请填写付款凭证");
    case "proof_too_short": return tz("付款凭证太短了，请填完整的交易号、交易哈希或链接");
    case "proof_too_long": return tf("付款凭证太长了，最多 {0} 个字", /最多 (\d+)/.exec(detail)?.[1] ?? "500");
    case "proof_invalid": return tz("付款凭证里有不支持的特殊字符，请只填交易号、交易哈希或链接");
    case "proof_already_used": return tz("这个付款凭证已经用过了，不能重复使用");
    case "rate_limited": return tz("提交太频繁了，请一小时后再试");
    case "busy": return tz("现在提交的人太多了，请过一会儿再试，或联系客服");
    case "threshold_required": return tz("请选择是否接受合作门槛金额");
    case "turnstile_failed": resetTurnstile(); return serverReasonText(reason);
    case "turnstile_not_configured": return serverReasonText(reason);
    default: return null;
  }
}

function paymentProofErrorMessage(reason: string): string {
  if (reason === "order_not_found") return tz("订单不存在，请检查邮箱和查询密码");
  if (reason === "order_voided") return tz("订单已作废");
  return serverReasonText(reason);
}

function orderCredentialStorageKeys(orderId: string): { email: string; lookup: string } {
  return {
    email: `sa-order-${orderId}-email`,
    lookup: `sa-order-${orderId}-lookup`,
  };
}

export function storeOrderCredentials(orderId: string, email: string, lookupPassword: string): void {
  const keys = orderCredentialStorageKeys(orderId);
  try {
    sessionStorage.setItem(keys.email, email);
    sessionStorage.setItem(keys.lookup, lookupPassword);
    // 查订单 opens with the last order of this visit filled in (the single page's checkout ends there)
    sessionStorage.setItem("sa-last-order", orderId);
  } catch {
    // Component state remains the fallback when browser storage is unavailable.
  }
}

function readOrderCredentials(orderId: string): { email: string; lookupPassword: string } | null {
  const keys = orderCredentialStorageKeys(orderId);
  try {
    const email = sessionStorage.getItem(keys.email)?.trim() ?? "";
    const lookupPassword = sessionStorage.getItem(keys.lookup) ?? "";
    return email && lookupPassword ? { email, lookupPassword } : null;
  } catch {
    return null;
  }
}

function clearOrderCredentials(orderId: string): void {
  const keys = orderCredentialStorageKeys(orderId);
  try {
    sessionStorage.removeItem(keys.email);
    sessionStorage.removeItem(keys.lookup);
  } catch {
    // Nothing else to clear when browser storage is unavailable.
  }
}

interface PayOpt { id: number; name: string; description: string; methodKey: string }
interface SpecT { id: number; name: string; description: string; intro: string; mustRead: string; mustReadAck?: number; logoUrl: string; priceYuan: number; basePriceYuan?: number; inventoryMode: string; inventoryQty: number; lowStockThreshold: number; stockLevel?: string; soldCount?: number; saleNotice?: string; maxPerOrder?: number; isGpt?: boolean; isSellable: number; isSourced?: number; isFeatured: number; allowCardAddOn: boolean; fulfillment: FulOpt[]; payments: PayOpt[]; sourcedProductId?: number | null; sourcedProductName?: string; sourcedProductDescription?: string; sourcedDelivery?: string }

// 2026-10-21: customers see a stock level and how many sold, never the
// stock count. 大量 100+ / 有货 20–99 / 少量 1–19 / 告罄 0 (levels come from the server).
const STOCK_RANK: Record<string, number> = { sold_out: 0, low: 1, in_stock: 2, plenty: 3, unlimited: 4 };
const levelOf = (s: { stockLevel?: string; inventoryMode: string; inventoryQty: number }) => s.stockLevel ?? (s.inventoryMode === "unlimited" ? "unlimited" : s.inventoryQty <= 0 ? "sold_out" : "in_stock");
function stockText(level: string, t: (k: string, fallback: string) => string): string {
  if (level === "sold_out") return t("shop.stock_sold_out", "告罄");
  if (level === "low") return t("shop.stock_low", "少量");
  if (level === "plenty") return t("shop.stock_plenty", "大量");
  return t("shop.stock_in", "有货");
}
// real numbers; under 10 sold reads 「新品」
const soldText = (n: number | undefined) => ((n ?? 0) < 10 ? tz("新品") : tf("已售 {0}", n));
function StockBadge({ level, t }: { level: string; t: (k: string, fallback: string) => string }) {
  const cls = level === "sold_out" ? "border-[#cfcfcf] bg-[#e8e8e8] text-[#444]" : level === "low" ? "border-[#bcdcff] bg-[#e8f3ff]" : "border-[#ecd28a] bg-[#fdf3d7] text-[#7a5c10]";
  return <span className={`rounded-full border-[1.5px] px-2 py-0.5 text-[10px] font-extrabold ${cls}`} style={level === "low" ? { color: "var(--xp-blue-text)" } : undefined}>{stockText(level, t)}</span>;
}
interface PaymentNetwork { key: string; name: string; address: string; hint: string }
interface PayQuote { rate: string; dueYuan: number; usdtAmount: string | null; usdtAddress: string; usdtNetwork: string; networks: PaymentNetwork[]; alipayReceiver: string; alipayNote: string; alipayUrl: string; alipayQrUrl: string; wechatReceiver?: string; wechatNote?: string; wechatQrUrl?: string }
/** 收款码付款: the customer scans the owner's own code (支付宝, or 微信经营码 since B 端第 2d 步) and fills in the proof */
const isQrPayKey = (k: string | null | undefined) => k === "alipay" || k === "wechat";
interface BrandT { id: number; name: string; subtitle: string; accent: string; logoUrl: string; isFeatured: number; categoryId: number | null; specs: SpecT[] }
interface CategoryT { id: number; name: string; icon: string; description: string; specCount: number }
interface ArticleT { id: number; title: string; category: string; excerpt: string; content: string; isPinned: number; readMinutes: number; publishedLabel: string; kind: string; coverKey: string }
interface OrderT { id: string; gptAction?: string; email?: string; brandName: string; specName: string; fulfillmentName: string; paymentName: string; paymentMethod: string; paymentProof?: string | null; payableYuan: number; discountYuan: number; usdtAmount: string | null; status: string; agentRef?: string | null; deliveryCredential: string | null; deliveryCredentialType?: string; createdAt: number; paidAt: number | null; fulfillmentStartedAt: number | null; deliveredAt: number | null; updatedAt: number | null; couponCode: string | null; paymentStatus?: string; fulfillmentStatus?: string; emailStatus?: string; emailAnomaly?: boolean; couponHold?: boolean; holdStatus?: string; canNudge?: boolean; nudgeCooldownRemainingMin?: number; lastNudgeAt?: number | null; bundleId: string | null; cartId?: string | null }
interface CardOpenAddOn { holderName: string; idNumber: string; phone: string; firstTopupUsd: number; kycValues: Record<string, string> }
interface BundleCardApplication { id: string; holderName: string; firstTopupUsd: number; dueYuan: number; status: string; paymentStatus: string; fulfillmentStatus: string; cardLast4: string | null; createdAt: number }
interface BundleDetailT { ok: boolean; reason: string; order: { status: string; paymentStatus: string; fulfillmentStatus: string }; cardApplications: BundleCardApplication[] }

type GptCustomerStatus = "待付款" | "待核验" | "已支付" | "办理中" | "成功" | "失败" | "需人工";

function gptCustomerStatus(order: GptSubscriptionLookupRow): GptCustomerStatus {
  if (order.fulfillmentStatus === "需人工" || order.captchaStage) return "需人工";
  if (order.status === "失败" || order.fulfillmentStatus === "失败") return "失败";
  if (order.status === "已交付" || order.fulfillmentStatus === "成功" || order.subscriptionSucceeded === 1) return "成功";
  if (order.fulfillmentStatus === "执行中") return "办理中";
  if (order.status === "已支付" || order.paymentStatus === "已确认") return "已支付";
  if (!order.paymentMethod) return "待付款";
  return "待核验";
}

function gptProgressDescription(order: GptSubscriptionLookupRow): string {
  const status = gptCustomerStatus(order);
  if (status === "待付款") return tz("订单已经创建。完成付款并提交凭证后才会进入核验。");
  if (status === "待核验") return tz("付款凭证已提交，正在等待核验。核验通过后会开始办理。");
  if (status === "已支付") return tz("付款已经确认，订单正在等待办理。");
  if (status === "办理中") return tz("订单正在办理中，通常约 10 分钟内完成。");
  if (status === "成功") return tz("代充已经完成。建议重新登录 ChatGPT 刷新凭证。");
  if (status === "失败") return order.errorMessage ? tf("办理失败：{0}", order.errorMessage) : tz("办理没有成功，请联系客服处理。");
  return order.captchaStage ? tz("办理需要人工验证。我们会按订单信息继续处理。") : tz("订单需要人工处理，我们会继续跟进。");
}

const bundleApi = api as typeof api & {
  createOrder: (args: NonNullable<Parameters<typeof api.createOrder>[0]> & { addOns?: { cardOpen?: CardOpenAddOn } }) => ReturnType<typeof api.createOrder>;
  getBundleDetail: (args: { bundleId: string; email: string; lookupPassword: string }) => Promise<BundleDetailT>;
};
const attributionApi = api as typeof api & {
  resolveAgentByHost: (args: { hostname: string }) => Promise<{ ok: boolean; refCode: string; agentName: string }>;
  resolveAgentByPath: (args: { hostname: string; path: string }) => Promise<{ ok: boolean; reason: string; refCode: string; parentRefCode: string; branding: { storeName: string; contact: string; color: string; logoUrl: string; twitter: string; qq: string; email: string; theme: string } | null }>;
};
type AgentContactType = "twitter" | "qq" | "telegram";
const agentApplicationApi = api as unknown as Omit<typeof api, "submitAgentApplication"> & {
  submitAgentApplication: (args: NonNullable<Parameters<typeof api.submitAgentApplication>[0]> & { contactType: AgentContactType }) => ReturnType<typeof api.submitAgentApplication>;
};
type AgentPriceRow = { specId: number; specName: string; basePriceYuan: number; minPriceYuan: number; customPriceYuan: number | null };
type AgentGptPriceRow = { planId: string; planName: string; basePriceYuan: number; minPriceYuan: number; customPriceYuan: number | null };
const agentPriceFloor = (row: { basePriceYuan: number; minPriceYuan: number }) => Number.isFinite(row.minPriceYuan) ? row.minPriceYuan : row.basePriceYuan;
const agentChildStoreLink = (child: { refCode: string; link?: string | null }) => {
  const supplied = (child.link ?? "").trim();
  const onMain = `${siteOrigin()}/#/r/${encodeURIComponent(child.refCode)}`;
  if (!supplied) return onMain;
  try {
    const parsed = new URL(supplied);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (host === siteHost()) return onMain;
    return supplied;
  } catch {
    return onMain;
  }
};
const AGENT_GPT_PLAN_ORDER = ["gpt-plus", "gpt-pro-5x", "gpt-pro-20x", "gpt-pro-25x"] as const;
const visibleAgentGptPrices = (prices: AgentGptPriceRow[]) => prices
  .filter((row) => AGENT_GPT_PLAN_ORDER.includes(row.planId as (typeof AGENT_GPT_PLAN_ORDER)[number]))
  .sort((a, b) => AGENT_GPT_PLAN_ORDER.indexOf(a.planId as (typeof AGENT_GPT_PLAN_ORDER)[number]) - AGENT_GPT_PLAN_ORDER.indexOf(b.planId as (typeof AGENT_GPT_PLAN_ORDER)[number]));
type ContactMethod = { id: number; name: string; content: string; link: string };
type AgentStorefront = Awaited<ReturnType<typeof api.getStorefront>> & { agent: { id: number; refCode: string; name: string; level: number } | null; branding: { storeName: string; contact: string; color: string; logoUrl: string; twitter: string; qq: string; email: string; theme: string } | null; sourcedSpecs: SpecT[] };
type AgentChild = { id: number; agentNumber: number; name: string; contact: string; email: string; emailLocked: boolean; refCode: string; sharePct: number; orderCount: number; commissionTotal: string; status: string; nextChangeAt: number | null; link: string };
type AgentSourcedProduct = { specId: number; name: string; description: string; priceYuan: number; platformCommissionRate: number; productId?: number | null; productName?: string; deliveryMode?: string };
const agentPricingApi = api as unknown as Omit<typeof api, "agentListMyPrices"> & {
  getStorefront: (args: { categoryId?: number; search?: string; agentRef?: string }) => Promise<AgentStorefront>;
  agentListMyPrices: (args: { secretKey: string }) => Promise<{ ok: boolean; reason: string; prices: AgentPriceRow[] }>;
  agentSaveMyPrice: (args: { secretKey: string; specId: number; customPriceYuan: number | null }) => Promise<{ ok: boolean; reason: string }>;
  agentListMyGptPrices: (args: { secretKey: string }) => Promise<{ ok: boolean; reason: string; prices: AgentGptPriceRow[] }>;
  agentSaveMyGptPrice: (args: { secretKey: string; planId: string; customPriceYuan: number | null }) => Promise<{ ok: boolean; reason: string }>;
  agentListChildren: (args: { secretKey: string }) => Promise<{ ok: boolean; reason: string; parentMaxSharePct: number; children: AgentChild[] }>;
  agentCreateChild: (args: { secretKey: string; name: string; contact: string; email: string }) => Promise<{ ok: boolean; reason: string; childId: number; refCode: string; link: string; plainKey: string }>;
  agentSetChildEmail: (args: { secretKey: string; childId: number; email: string }) => Promise<{ ok: boolean; reason: string }>;
  agentSetChildShare: (args: { secretKey: string; childId: number; sharePct: number }) => Promise<{ ok: boolean; reason: string; nextChangeAt: number | null }>;
  agentGetBranding: (args: { secretKey: string }) => Promise<{ ok: boolean; reason: string; canEdit: boolean; branding: { storeName: string; contact: string; color: string; logoUrl: string; twitter: string; qq: string; email: string; theme: string } | null }>;
  agentUploadLogo: (args: { secretKey: string; mime: "image/png" | "image/jpeg" | "image/webp"; dataBase64: string }) => Promise<{ ok: boolean; reason: string; logoUrl: string }>;
  agentSaveBranding: (args: { secretKey: string; storeName: string; contact: string; color: string; twitter: string; qq: string; email: string; theme: string }) => Promise<{ ok: boolean; reason: string; logoUrl: string }>;
  agentListSourcedProducts: (args: { secretKey: string }) => Promise<{ ok: boolean; reason: string; items: AgentSourcedProduct[] }>;
};

// 主域名上的店面品牌只认 URL 里显式的 /r/xxx，不认 localStorage 里存的归因。
// localStorage 的 sa-agent-attribution 只用于下单时的佣金归因（agentAttribution /
// ensureAttribution），不决定品牌显示。合作伙伴独立域名走 resolveAgentByHost 判定，不受影响。
function initialBrandRef(): string {
  try {
    const hashCode = window.location.hash.match(/^#\/r\/(\d{3})\b/)?.[1] ?? "";
    const pathCode = window.location.pathname.match(/\/r\/(\d{3})\b/)?.[1] ?? "";
    const queryCode = new URLSearchParams(window.location.search).get("r") ?? "";
    if (/^\d{3}$/.test(pathCode)) return pathCode;
    if (/^\d{3}$/.test(hashCode)) return hashCode;
    if (/^\d{3}$/.test(queryCode)) return queryCode;
    return "";
  } catch { return ""; }
}

export function deviceCode(): string {
  try {
    let c = localStorage.getItem("sa-device-code") ?? "";
    if (!c) { c = `dev-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`; localStorage.setItem("sa-device-code", c); }
    return c;
  } catch { return ""; }
}

// Stored agent attribution (from a /r/<code> link click) carried into the
// next order / card application / recharge submission.
function agentAttribution(): { agentRef?: string; attributionToken?: string } {
  try {
    const s = localStorage.getItem("sa-agent-attribution");
    if (!s) return {};
    const j = JSON.parse(s) as { refCode?: string; token?: string; expiresAt?: number | null };
    if (!j.refCode || !j.token) return {};
    if (j.expiresAt != null && Date.now() > j.expiresAt) return {};
    return { agentRef: j.refCode, attributionToken: j.token };
  } catch { return {}; }
}

// The /r/<code> a visitor came in on: in the path (agent1.com/r/888, a second-level
// agent on its parent's domain), the hash (#/r/888) or ?r=888.
function linkRefCode(): string {
  try {
    const p = window.location.pathname.match(/\/r\/(\d{3})\b/)?.[1] ?? "";
    const h = window.location.hash.match(/^#\/r\/(\d{3})\b/)?.[1] ?? "";
    const q = new URLSearchParams(window.location.search).get("r") ?? "";
    return p || h || (/^\d{3}$/.test(q) ? q : "");
  } catch { return ""; }
}
// On an agent's own domain a /r/<code> link only counts for that agent's own second-level agents.
async function validLinkRef(code: string): Promise<string> {
  if (!code) return "";
  const host = window.location.hostname;
  const hostAgent = host.endsWith(".invalid") ? null : await attributionApi.resolveAgentByHost({ hostname: host }).catch(() => null);
  if (!hostAgent?.ok) return code; // main site: any agent's link
  if (hostAgent.refCode === code) return code;
  const child = await attributionApi.resolveAgentByPath({ hostname: host, path: `/r/${code}` }).catch(() => null);
  return child?.ok ? child.refCode : "";
}

// 下单时确保归因：如果本地无有效归因且当前是合作伙伴自定义域名，重新记录点击
// 避免静默无归因下单（2026-10-14 归因修复）
// 推广员 L6: an order without an agent also carries the latest promoter click (the server re-checks: main site only, agent wins)
async function ensureAttribution(): Promise<{ agentRef?: string; attributionToken?: string; promoterToken?: string }> {
  const agent = await ensureAgentAttribution();
  return agent.agentRef ? agent : { ...agent, ...promoterAttribution() };
}
async function ensureAgentAttribution(): Promise<{ agentRef?: string; attributionToken?: string }> {
  const existing = agentAttribution();
  if (existing.agentRef) return existing;
  try {
    if (window.location.hostname.endsWith(".invalid")) return {};
    // a second-level agent's link (parent-domain/r/888) wins over the domain owner
    const fromLink = await validLinkRef(linkRefCode());
    const resolved = fromLink ? { ok: true, refCode: fromLink } : await attributionApi.resolveAgentByHost({ hostname: window.location.hostname });
    if (!resolved.ok || !resolved.refCode) return {};
    const recorded = await api.recordAgentClick({ refCode: resolved.refCode });
    if (recorded.ok && recorded.token) {
      try {
        localStorage.setItem("sa-agent-attribution", JSON.stringify({ refCode: recorded.refCode, token: recorded.token, expiresAt: recorded.expiresAt }));
      } catch { /* the current order can still carry the freshly issued token */ }
      return { agentRef: recorded.refCode, attributionToken: recorded.token };
    }
  } catch { /* best-effort */ }
  return {};
}

// ---- Cloudflare Turnstile 人机验证（无感模式）----
// Site Key 从店铺公开设置 turnstile_site_key 读；为空就不加载脚本不验证，
// 直接走原有下单流程。启用时点提交先 execute 拿到 token 再传给后端核验，
// 后端返回 turnstile_failed 时提示用户并重置验证后重试。
type TurnstileApi = {
  render: (container: HTMLElement, options: Record<string, unknown>) => string;
  execute: (widgetId?: string) => void;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
};

function turnstileApi(): TurnstileApi | null {
  const w = window as unknown as { turnstile?: TurnstileApi };
  return w.turnstile ?? null;
}

let turnstileScriptPromise: Promise<boolean> | null = null;
export function loadTurnstileScript(): Promise<boolean> {
  if (turnstileApi()) return Promise.resolve(true);
  if (turnstileScriptPromise) return turnstileScriptPromise;
  turnstileScriptPromise = new Promise<boolean>((resolve) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(!!turnstileApi());
    script.onerror = () => { turnstileScriptPromise = null; resolve(false); };
    // a network that never answers (no load, no error) must not hang the order button
    window.setTimeout(() => { if (!turnstileApi()) { turnstileScriptPromise = null; resolve(false); } }, 20000);
    document.head.appendChild(script);
  });
  return turnstileScriptPromise;
}

let turnstileWidgetId: string | null = null;
let turnstileContainer: HTMLDivElement | null = null;

export function resetTurnstile(): void {
  const api = turnstileApi();
  if (api && turnstileWidgetId) {
    try { api.reset(turnstileWidgetId); } catch { /* widget 可能已经被移除 */ }
    try { api.remove(turnstileWidgetId); } catch { /* 忽略重复移除 */ }
  }
  turnstileWidgetId = null;
}

// 2026-10-23 (first day live): many customers failed here while the owner passed. The widget was
// rendered "invisible", so when Cloudflare wanted a click (new IP, proxy) there was nothing to click.
// Now it renders a normal widget that stays hidden unless Cloudflare asks for an interaction; then it
// shows as a small card at the bottom of the screen. A failure carries Cloudflare's error code.
const TS_BASE = "position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:2147483000";
const TS_CARD = "padding:10px;border-radius:14px;background:#fff;box-shadow:0 12px 32px rgba(0,0,0,.35)";
export async function executeTurnstile(siteKey: string): Promise<string> {
  const loaded = await loadTurnstileScript();
  const api = turnstileApi();
  if (!loaded || !api) throw new Error("turnstile_failed:script");
  if (!turnstileContainer) {
    turnstileContainer = document.createElement("div");
    turnstileContainer.setAttribute("role", "dialog");
    turnstileContainer.setAttribute("aria-label", "人机验证");
    // it must stay display:block (a hidden container never runs the check); with appearance
    // "interaction-only" the widget takes no space until Cloudflare asks for a click
    turnstileContainer.style.cssText = TS_BASE;
    document.body.appendChild(turnstileContainer);
  }
  resetTurnstile();
  const container = turnstileContainer;
  const hide = () => { container.style.cssText = TS_BASE; };
  // 2026-11-02: once there is an answer the widget goes away; it used to stay on the page (「成功」) until a reload
  const done = () => { hide(); window.setTimeout(resetTurnstile, 0); };
  return new Promise<string>((resolve, reject) => {
    let timer = window.setTimeout(() => { done(); reject(new Error("turnstile_failed:timeout")); }, 30000);
    const fail = (code: string) => { window.clearTimeout(timer); done(); reject(new Error(`turnstile_failed:${code}`)); };
    try {
      turnstileWidgetId = api.render(container, {
        sitekey: siteKey,
        size: "normal",
        execution: "execute",
        appearance: "interaction-only",
        "before-interactive-callback": () => {
          container.style.cssText = `${TS_BASE};${TS_CARD}`;
          // the customer needs time to click
          window.clearTimeout(timer);
          timer = window.setTimeout(() => { done(); reject(new Error("turnstile_failed:no_click")); }, 120000);
        },
        "after-interactive-callback": hide,
        callback: (token: string) => { window.clearTimeout(timer); done(); resolve(token); },
        "error-callback": (code?: string) => { fail(String(code ?? "error")); return true; },
        "expired-callback": () => fail("expired"),
        "timeout-callback": () => fail("challenge_timeout"),
        "unsupported-callback": () => fail("unsupported_browser"),
      });
      api.execute(turnstileWidgetId);
    } catch {
      fail("render");
    }
  });
}

const GOLD = "var(--xp-gold)";
const GOLD_DEEP = "var(--xp-gold-deep)";

function ProductLogo({ logoUrl, name, sizeClass = "h-14 w-14" }: { logoUrl: string; name: string; sizeClass?: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [logoUrl]);
  if (logoUrl && !failed) {
    return <img src={logoUrl} alt={`${name} Logo`} onError={() => setFailed(true)} className={`${sizeClass} flex-none rounded-[16px] bg-white object-contain p-1.5 shadow-[0_8px_20px_rgba(0,0,0,0.26)]`} />;
  }
  return (
    <div aria-hidden className={`${sizeClass} flex flex-none items-center justify-center rounded-[16px] bg-gradient-to-br from-[#f2d169] to-[#8f6c12] shadow-[0_8px_20px_rgba(0,0,0,0.26)]`}>
      <svg width="27" height="27" viewBox="0 0 24 24" fill="none"><path d="m12 2 2.5 6.8L22 12l-7.5 3.2L12 22l-2.5-6.8L2 12l7.5-3.2L12 2Z" fill="#17130b" /></svg>
    </div>
  );
}

// Rich-content rendering + cover art live in ./rich, shared with the admin
// activity review queue so reviewers preview exactly the customer view.

function preferredNetworkKey(networks: PaymentNetwork[]): string {
  const plasma = networks.find((network) => network.key.toLowerCase().includes("plasma") || network.name.toLowerCase().includes("plasma"));
  return plasma?.key ?? networks[0]?.key ?? "";
}

function quoteNetworks(quote: PayQuote | null): PaymentNetwork[] {
  if (!quote) return [];
  if (Array.isArray(quote.networks) && quote.networks.length > 0) return quote.networks;
  return quote.usdtNetwork && quote.usdtAddress
    ? [{ key: quote.usdtNetwork, name: quote.usdtNetwork, address: quote.usdtAddress, hint: "" }]
    : [];
}

function NetworkSelector({ networks, selectedKey, onChange, label, hint }: { networks: PaymentNetwork[]; selectedKey: string; onChange: (key: string) => void; label: string; hint: string }) {
  return (
    <div className="mt-1">
      <p className="text-[11px] font-black uppercase tracking-[0.16em] text-[#f3d98a]">{label}</p>
      <div className="mt-2 grid grid-cols-2 gap-2" role="radiogroup" aria-label={label}>
        {networks.map((network) => {
          const active = network.key === selectedKey;
          return (
            <button key={network.key} type="button" role="radio" aria-checked={active} onClick={() => onChange(network.key)} className="jelly-press flex min-w-0 items-center gap-2 rounded-[16px] border-[3px] px-3 py-3 text-left" style={active ? { borderColor: "var(--xp-gold-hi)", background: "var(--xp-gold)", color: "var(--xp-on-accent)", boxShadow: "0 5px 0 rgba(0,0,0,0.5)" } : { borderColor: "rgba(255,255,255,0.28)", background: "rgba(255,255,255,0.08)", color: "#fff" }}>
              <span className="flex h-4 w-4 flex-none items-center justify-center rounded-full border-2" style={{ borderColor: active ? "#000" : "rgba(255,255,255,0.7)" }} aria-hidden>{active ? <span className="h-2 w-2 rounded-full" style={{ background: "var(--xp-on-accent)" }} /> : null}</span>
              <span className="font-display min-w-0 truncate text-[17px] font-black leading-none">{network.name}</span>
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-[12px] font-bold leading-relaxed text-[#f3d98a]">{hint}</p>
    </div>
  );
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 中 | EN (redesign plan): phone shop header, desktop top bar and the Me page. */
function LangToggle({ lang, onChange, compact }: { lang: Lang; onChange: (l: Lang) => void; compact?: boolean }) {
  return (
    <span className={`xp-lang-toggle inline-flex flex-none items-center rounded-full p-0.5 ${compact ? "text-[11px]" : "text-[12px]"}`} role="group" aria-label="语言 / Language">
      {(["zh", "en"] as const).map((l) => (
        <button key={l} type="button" aria-pressed={lang === l} data-on={lang === l} onClick={() => onChange(l)} className={`rounded-full font-black ${compact ? "px-2 py-0.5" : "px-2.5 py-1"}`}>{l === "zh" ? "中" : "EN"}</button>
      ))}
    </span>
  );
}

function hasAdminSession(): boolean {
  try { return !!window.sessionStorage.getItem("sa-admin-key"); } catch { return false; }
}

// Desktop (1024 px and up, redesign plan 2026-10-21): one glass bar across the top with
// the store, the sections, search and the cart, instead of the phone's bottom navigation.
type DesktopNavKey = Section | "help";
function DesktopTopNav({ storeName, logoUrl, section, helpOpen, t, search, cartCount, onSearch, onNavigate, onCart, lang, onLang }: {
  storeName: string; logoUrl: string; section: Section; helpOpen: boolean; t: (k: string, fallback: string) => string;
  search: string; cartCount: number; onSearch: (q: string) => void; onNavigate: (key: DesktopNavKey) => void; onCart: () => void;
  lang: Lang; onLang: (l: Lang) => void;
}) {
  const items = ([
    { key: "shop", label: t("nav.shop", "购物") },
    { key: "orders", label: t("nav.orders", "查订单") },
    { key: "card", label: t("nav.card", "虚拟卡") },
    { key: "activities", label: t("nav.activities", "活动") },
    { key: "help", label: t("me.help", "帮助教程") },
    { key: "me", label: t("nav.me", "我的") },
  ] as { key: DesktopNavKey; label: string }[]).filter((i) => !(isHostedShop() && i.key === "card")); // 托管店: no 虚拟卡
  const activeKey: DesktopNavKey = helpOpen ? "help" : section;
  return (
    <header className="xp-topnav fixed inset-x-0 top-0 z-40" aria-label={tz("主导航")}>
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-6 px-8">
        <button type="button" onClick={() => onNavigate("shop")} className="flex flex-none items-center gap-2.5" aria-label={storeName}>
          <img src={logoUrl} alt="" className="h-8 w-8 rounded-full object-cover" />
          <span className="font-display text-[16px] font-black tracking-[0.04em]" style={{ color: "var(--xp-text)" }}>{storeName}</span>
        </button>
        <nav className="xp-topnav-links flex items-center gap-1">
          {items.map((it) => {
            const on = it.key === activeKey;
            return (
              <button key={it.key} type="button" aria-current={on ? "page" : undefined} onClick={() => onNavigate(it.key)} data-on={on}
                className="xp-topnav-link rounded-full px-3.5 py-1.5 text-[13.5px] font-semibold">{it.label}</button>
            );
          })}
        </nav>
        <span className="flex-1" />
        <label className="xp-topnav-search flex w-[240px] items-center gap-2 rounded-full px-3.5 py-2">
          <span aria-hidden className="text-[13px]" style={{ color: "var(--xp-faint)" }}>⌕</span>
          <input aria-label={t("shop.search_placeholder", "搜索品牌、规格…")} value={search} onChange={(e) => onSearch(e.target.value)} placeholder={t("shop.search_placeholder", "搜索品牌、规格…")} className="w-full bg-transparent text-[13px] font-medium outline-none" style={{ color: "var(--xp-text)" }} />
        </label>
        <LangToggle lang={lang} onChange={onLang} />
        <button type="button" onClick={onCart} aria-label={`${t("cart.title", "购物车")} ${cartCount}`} className="xp-topnav-cart relative flex h-10 w-10 flex-none items-center justify-center rounded-full">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 7h14l-1.2 11.2a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8z" /><path d="M9 7V6a3 3 0 0 1 6 0v1" /></svg>
          {cartCount > 0 ? <span key={cartCount} className="xp-count-pop absolute -right-0.5 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[11px] font-black" style={{ background: "var(--xp-gold)", color: "var(--xp-on-accent)" }}>{cartCount}</span> : null}
        </button>
      </div>
    </header>
  );
}

// 2026-10-21 (redesign plan): one quiet line under the email box, not a big red box above it
function EmailCaution({ text }: { text: string }) {
  return (
    <p className="xp-email-hint flex items-start gap-1.5 px-1 text-[12px] font-semibold leading-relaxed" style={{ color: "var(--xp-tint-gold-text)" }}>
      <span aria-hidden>⚠</span><span>{text}</span>
    </p>
  );
}

const AGENT_PROGRAM_CONTACT = "https://github.com/sanqian30006688/qzhan/issues";
function AgentProgramClosedCard({ onBack }: { onBack: () => void }) {
  return (
    <div className="mt-5 rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
      <button type="button" onClick={onBack} className="jelly-press text-[13px] font-semibold" style={{ color: "var(--xp-blue-text)" }}>‹ {tz("合作中心")}</button>
      <h2 className="font-display mt-3 text-[20px] font-black">{tz("合作计划已经结束")}</h2>
      <p className="mt-1.5 text-[13px] leading-relaxed text-[#43536e]">{tz("现在换成 Q站：平台帮你开一家你自己的网店，店名、网址、商品和价格都由你定。网站、证书和国内访问由平台来做，你只管卖。")}</p>
      <p className="mt-4 text-[13px] font-black">{tz("和以前做合作伙伴有什么不一样")}</p>
      <ul className="mt-1.5 space-y-1.5 text-[12.5px] leading-relaxed text-[#43536e]">
        <li>· {tz("以前：顾客在这里下单，你拿佣金，每周等结算。")}</li>
        <li>· {tz("现在：店是你自己的牌子，顾客在你的店里下单，用你自己的收款方式收钱，不用等平台结算。")}</li>
        <li>· {tz("价格你自己定，商品你自己选；网址可以用平台送的，也可以用你自己的域名。")}</li>
      </ul>
      <a href={AGENT_PROGRAM_CONTACT} target="_blank" rel="noreferrer" className="jelly-press font-display mt-5 flex w-full items-center justify-center gap-2 rounded-full border-[3px] border-black bg-black px-5 py-3.5 text-[15px] font-black text-[#e3c766]">
        <span>{tz("想开店，到项目主页提问")}</span><span aria-hidden>→</span>
      </a>
    </div>
  );
}

function AlipayLinkButton({ url, label }: { url: string; label: string }) {
  if (!url) return null;
  return (
    <a href={safeHref(url)} target="_blank" rel="noreferrer" className="jelly-press font-display mt-3 flex w-full items-center justify-center gap-2 rounded-full border-[3px] border-black bg-[#8ecfff] px-5 py-3.5 text-[16px] font-black text-black shadow-[0_6px_0_#06263f]">
      <span>{label}</span><span aria-hidden>→</span>
    </a>
  );
}

function formatOrderTime(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const part = (n: number) => String(n).padStart(2, "0");
  return `${part(date.getMonth() + 1)}-${part(date.getDate())} ${part(date.getHours())}:${part(date.getMinutes())}`;
}

// 查单页的交付内容 (2026-10-25)：每单在顶部显示完整的交付内容卡；同一次付款（购物车）的
// 几件合在第一件里一起显示，带「全部复制」，后面几件只提示去上面看，免得重复。
function OrderDelivery({ order, all }: { order: OrderT; all: OrderT[] }) {
  const cartOrders = order.cartId ? all.filter((x) => x.cartId === order.cartId) : [];
  const ownItems = parseDelivery(order.deliveryCredential, order.deliveryCredentialType ?? "");
  const doneNote = order.deliveryCredential && ownItems.length === 0 ? <DeliveryDoneNote /> : null;
  if (cartOrders.length > 1) {
    if (cartOrders[0]?.id !== order.id) {
      return ownItems.length > 0 ? (
        <p className="mt-3 rounded-[14px] px-3 py-2.5 text-[12.5px] font-bold leading-relaxed" style={{ background: "var(--xp-tint-gold-bg)", color: "var(--xp-tint-gold-text)", border: "1.5px solid var(--xp-gold)" }}>{tz("这件的交付内容和同一次付款的其他件一起，显示在上面第一张订单的「本次付款的交付内容」里。")}</p>
      ) : doneNote;
    }
    const groups = cartOrders.map((x) => ({ key: x.id, title: `${x.specName} · ${x.id}`, items: parseDelivery(x.deliveryCredential, x.deliveryCredentialType ?? "") }));
    const pendingCount = cartOrders.filter((x) => x.status === "已支付").length;
    return groups.some((g) => g.items.length > 0) ? <><DeliveryCard groups={groups} pendingCount={pendingCount} cart />{doneNote}</> : doneNote;
  }
  return ownItems.length > 0 ? <DeliveryCard groups={[{ key: order.id, items: ownItems }]} /> : doneNote;
}

type TimelineState = "done" | "current" | "pending" | "error";

function OrderTimeline({ order }: { order: OrderT }) {
  const refunded = order.status === "已退款";
  const delivered = order.status === "已交付";
  const paid = order.status === "已支付" || delivered;
  const steps: { label: string; time: string; state: TimelineState }[] = [
    { label: tz("订单已提交"), time: formatOrderTime(order.createdAt), state: refunded ? "error" : "done" },
    { label: tz("支付已确认"), time: paid ? formatOrderTime(order.paidAt) : "", state: refunded ? "error" : paid ? "done" : "pending" },
    { label: tz("履约处理中"), time: formatOrderTime(order.fulfillmentStartedAt), state: refunded ? "error" : delivered ? "done" : (order.fulfillmentStartedAt || order.status === "已支付") ? "current" : "pending" },
    { label: tz("已交付"), time: delivered ? formatOrderTime(order.deliveredAt) : "", state: refunded ? "error" : delivered ? "done" : "pending" },
  ];
  const palette: Record<TimelineState, { dot: string; text: string; line: string }> = {
    done: { dot: "border-black bg-black text-[#d4af37]", text: "text-black", line: "bg-black" },
    current: { dot: "border-[#8a6d1f] bg-[#fff8df] text-[#8a6d1f]", text: "text-[#6d5510]", line: "bg-[#d9c58a]" },
    pending: { dot: "border-[#cfd8e6] bg-white text-transparent", text: "text-[#8995aa]", line: "bg-[#dfe6ef]" },
    error: { dot: "border-[#b42318] bg-[#fff1f0] text-[#b42318]", text: "text-[#a61b12]", line: "bg-[#e6a19b]" },
  };

  return (
    <div className={refunded ? "mb-4 rounded-[18px] border-2 border-[#efb1ac] bg-[#fff5f4] px-2.5 pb-3 pt-3.5" : "mb-4 px-0.5 pb-1 pt-0.5"} aria-label={tf("订单状态时间线，当前状态{0}", order.status)}>
      {refunded ? <p className="mb-3 text-center text-[11.5px] font-black text-[#a61b12]">{tz("订单已退款，流程已结束")}</p> : null}
      <ol className="grid grid-cols-4" aria-label={tz("订单进度")}>
        {steps.map((step, index) => {
          const colors = palette[step.state];
          return (
            <li key={step.label} className="relative min-w-0 px-0.5 text-center">
              {index < steps.length - 1 ? <span aria-hidden className={`absolute left-1/2 right-[-50%] top-[10px] h-[2px] ${colors.line}`} /> : null}
              <span className={`relative z-[1] mx-auto flex h-[22px] w-[22px] items-center justify-center rounded-full border-2 text-[11px] font-black ${colors.dot}`} aria-hidden>
                {step.state === "done" ? "✓" : step.state === "current" ? "•" : step.state === "error" ? "!" : ""}
              </span>
              <span className={`font-display mt-1.5 block text-[10.5px] font-black leading-[1.2] ${colors.text}`}>{step.label}</span>
              {step.time ? <time className={`mt-1 block text-[9.5px] font-semibold tabular-nums leading-none ${colors.text}`} dateTime={new Date([order.createdAt, order.paidAt ?? 0, order.fulfillmentStartedAt ?? 0, order.deliveredAt ?? 0][index] ?? 0).toISOString()}>{step.time}</time> : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function WsDocCode({ code }: { code: string }) {
  return (
    <pre className="max-w-full overflow-x-auto rounded-[14px] bg-[#f1f4f8] p-3.5 text-left">
      <code className="font-mono text-[12px] leading-relaxed text-black">{code}</code>
    </pre>
  );
}

function WsDocFieldList({ items }: { items: { name: string; desc: string }[] }) {
  return (
    <div className="space-y-2">
      {items.map((item) => (
        <div key={item.name} className="flex gap-2.5 text-[12.5px] leading-relaxed">
          <code className="h-fit flex-none rounded-[8px] bg-[#f1f4f8] px-2 py-0.5 font-mono text-[12px] font-bold text-black">{item.name}</code>
          <span className="min-w-0 text-[#43536e]">{item.desc}</span>
        </div>
      ))}
    </div>
  );
}

function WsApiDocSection({ title, purpose, params, returns, curlCode, responseCode, extra }: { title: string; purpose: string; params: { name: string; desc: string }[]; returns: { name: string; desc: string }[]; curlCode: string; responseCode: string; extra?: string }) {
  return (
    <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
      <h3 className="font-display break-all text-[16px] font-black text-black">{title}</h3>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{purpose}</p>
      <p className="mt-4 text-[12px] font-black text-black">{tz("请求参数")}</p>
      <div className="mt-2">
        <WsDocFieldList items={params} />
      </div>
      <p className="mt-4 text-[12px] font-black text-black">{tz("返回字段")}</p>
      <div className="mt-2">
        <WsDocFieldList items={returns} />
      </div>
      {extra ? <p className="mt-3 rounded-[14px] bg-[#fdf8ea] p-3 text-[12.5px] leading-relaxed font-semibold text-[#6b5518]">{extra}</p> : null}
      <p className="mt-4 text-[12px] font-black text-black">{tz("请求示例")}</p>
      <div className="mt-2">
        <WsDocCode code={curlCode} />
      </div>
      <p className="mt-4 text-[12px] font-black text-black">{tz("返回示例")}</p>
      <div className="mt-2">
        <WsDocCode code={responseCode} />
      </div>
    </div>
  );
}

// Agent order rows carry a commission stream; the agent APIs want the record kind.
function agentKindOf(stream: string | undefined): "order" | "card_application" | "card_recharge" {
  return stream === "open_card" ? "card_application" : stream === "recharge" ? "card_recharge" : "order";
}

export function App() {
  const [isAdmin, setIsAdmin] = useState<boolean>(() => window.location.hash.startsWith("#/admin") || window.location.hash === "#admin" || window.location.pathname.endsWith("/admin"));
  // 后台改版 L2：合作伙伴的门 #/partner（合作伙伴 + 批发商登录页，见 PartnerLogin.tsx）
  const [isPartner, setIsPartner] = useState<boolean>(() => window.location.hash.startsWith("#/partner"));
  // 推广员 L6: #/promoter/join (sign-up) and #/promoter (the promoter's page)
  const promoterRoute = () => (window.location.hash.startsWith("#/promoter/join") ? "join" : window.location.hash.startsWith("#/promoter") ? "portal" : "");
  const [promoterPage, setPromoterPage] = useState<string>(promoterRoute);
  const [, setLotteryHash] = useState(""); // 抽奖 L7: re-render when #/lottery opens or closes
  // 轻量版单页小店: the shop's home is the single page; buying and order lookup use the classic pages
  const liteTemplate = shopTemplate();
  const isHomeHash = () => ["", "#", "#/"].includes(window.location.hash);
  const [liteHome, setLiteHome] = useState(() => !!liteTemplate && isHomeHash());
  useEffect(() => {
    if (!liteTemplate) return;
    // by the hash the event went to, not the one there now (2026-12-03): 「查询订单」 sets #/orders, the borrowed page reads it and
    // clears it with replaceState before this event arrives, so the address already looked like home and the button did nothing
    // (huangshan, live: the click stayed on the single page)
    const onHash = (e: HashChangeEvent) => { if (["", "#", "#/"].includes(new URL(e.newURL).hash)) setLiteHome(true); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [liteTemplate]);
  useEffect(() => {
    const onHash = () => { setIsAdmin(window.location.hash.startsWith("#/admin") || window.location.hash === "#admin"); setIsPartner(window.location.hash.startsWith("#/partner")); setPromoterPage(promoterRoute()); setLotteryHash(window.location.hash.startsWith("#/lottery") ? window.location.hash : ""); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  // legal pages (/legal/terms or #/legal/terms): plain pages, no shop chrome, reachable from every site
  const [legal, setLegal] = useState(legalRoute);
  const [payHandoff] = useState(payHandoffRoute);
  const [legalLang, setLegalLang] = useState<Lang>(detectLang);
  useEffect(() => {
    const onRoute = () => setLegal(legalRoute());
    window.addEventListener("hashchange", onRoute);
    window.addEventListener("popstate", onRoute);
    return () => { window.removeEventListener("hashchange", onRoute); window.removeEventListener("popstate", onRoute); };
  }, []);
  // the admin is Chinese only: a browser in English must not take it for an English page and machine-translate it
  // (the translation rewrites text React owns, and the admin goes blank on the next update, 2026-11-02)
  useEffect(() => {
    if (!isAdmin) return;
    const html = document.documentElement;
    html.lang = "zh-CN";
    html.setAttribute("translate", "no");
    return () => html.removeAttribute("translate");
  }, [isAdmin]);
  // 合作伙伴站订单的支付宝付款页 (2026-10-25): /pay/<订单号>?t=<签名>，只有付款，没有商店
  if (payHandoff) return <PayHandoffPage orderId={payHandoff.orderId} token={payHandoff.token} />;
  if (isAdmin) return <AdminGate />;
  if (legal) {
    const page = <LegalPage doc={legal} lang={legalLang} onLang={(l) => { setLegalLang(l); saveLang(l); }} onBack={() => { if (window.location.pathname.startsWith("/legal/")) window.location.href = "/"; else window.location.hash = "#/"; }} />;
    // 单页版: the single page's footer links here, so the legal pages wear its colours too (theme.css lite-*)
    return liteTemplate ? <div className="ui-shell min-h-screen" data-theme={liteTemplate}>{page}</div> : page;
  }
  // 风险分 30–49 发货前确认链接 (2026-10-22): /#/confirm/<token> from the customer's email
  const confirmToken = window.location.hash.match(/^#\/confirm\/([A-Za-z0-9_-]{20,100})/)?.[1];
  if (confirmToken) return <ConfirmDeliveryPage token={confirmToken} />;
  if (isPartner) return <PartnerLoginPage />;
  if (promoterPage === "join") return <PromoterJoinPage />;
  if (promoterPage === "portal") return <PromoterPortalPage />;
  // 抽奖转盘 L7: #/lottery (my orders / after payment) and #/lottery/<signed link> (the email)
  const lottery = lotteryRoute();
  if (lottery) return <LotteryPage token={lottery.token} />;
  if (liteHome) {
    const onBuy = (id: number) => { setLiteHome(false); window.location.hash = `#/buy/${id}`; };
    const onOrders = () => { setLiteHome(false); window.location.hash = "#/orders"; };
    // 单页版 (lite-*) or 橱窗版 / 价目单版 (show-* / menu-*): each its own home page; the pages they borrow are below
    return liteTemplate.startsWith("lite-") ? <LiteShop template={liteTemplate} onBuy={onBuy} onOrders={onOrders} /> : <ShowcaseShop template={liteTemplate} onBuy={onBuy} onOrders={onOrders} />;
  }
  return <StorefrontApp liteTemplate={liteTemplate} onLiteHome={liteTemplate ? () => { window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`); setLiteHome(true); } : undefined} />;
}

function AdminGate() {
  const [gateRef, setGateRef] = useState("");
  const [resolvingHost, setResolvingHost] = useState(() => !window.location.hostname.endsWith(".invalid"));

  useEffect(() => {
    if (window.location.hostname.endsWith(".invalid")) return;
    attributionApi.resolveAgentByHost({ hostname: window.location.hostname })
      .then((resolved) => {
        if (resolved.ok && resolved.refCode) setGateRef(resolved.refCode);
        else setGateRef("");
      })
      .catch(() => { /* domain lookup is best-effort */ })
      .finally(() => setResolvingHost(false));
  }, []);

  const gate = useQuery({
    queryKey: ["storefront-agent-gate", gateRef],
    queryFn: () => agentPricingApi.getStorefront({ agentRef: gateRef || undefined }),
    enabled: !resolvingHost,
    retry: false,
  });

  if (resolvingHost || gate.isPending) return null;
  if (gate.isError) return <AdminApp />;
  if (gate.data?.agent != null) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#0b0d12] px-6 text-white">
        <div className="w-full max-w-[360px] text-center">
          <h1 className="font-display text-[28px] font-black">{tz("无权访问")}</h1>
          <button type="button" onClick={() => { window.location.hash = "#/"; }} className="jelly-press mt-6 rounded-full border-2 border-white bg-white px-6 py-3 text-[15px] font-black text-black">
            
            {tz("回到首页")}
          </button>
        </div>
      </main>
    );
  }
  return <AdminApp />;
}

// 单页版 (liteTemplate "lite-blue" | "lite-orange" | "lite-dark"; 橱窗版 show-* and 价目单版 menu-* the same way): the pages the single page borrows from here (查订单, the order a payment
// comes back to, 「去下单页付款」) keep the single page's look: its colours, its header (logo, name, 返回店铺), Chinese, one narrow
function StorefrontApp({ onLiteHome, liteTemplate = "" }: { onLiteHome?: () => void; liteTemplate?: string } = {}) {
  const lite = !!onLiteHome && isPageTemplate(liteTemplate); // 单页版, 橱窗版 and 价目单版 (brand.ts PAGE_TEMPLATES)
  const queryClient = useQueryClient();
  const [shopCategory, setShopCategory] = useState(0);
  const [shopSearch, setShopSearch] = useState("");
  const [agentRef, setAgentRef] = useState(initialBrandRef);
  const [isAgentRoute] = useState(() => initialBrandRef() !== "");
  const [agentHostResolved, setAgentHostResolved] = useState(() => window.location.hostname.endsWith(".invalid"));
  const [lang, setLang] = useState<Lang>(() => (lite ? "zh" : detectLang())); // the single page is in Chinese only
  const switchLang = (next: Lang) => { setLang(next); saveLang(next); };
  useEffect(() => { document.documentElement.lang = lang === "en" ? "en" : "zh-CN"; }, [lang]);
  const store = useQuery({
    queryKey: ["storefront", shopCategory, shopSearch.trim(), agentRef],
    queryFn: () => agentPricingApi.getStorefront({ categoryId: shopCategory > 0 ? shopCategory : undefined, search: shopSearch.trim() || undefined, agentRef: agentRef || undefined }),
  });
  // product names, descriptions and 购买必读 in English when the customer chose English (server-made or hand-edited)
  const storeData = useMemo(() => localizeStorefront(store.data, lang), [store.data, lang]);
  const contactMethodsQ = useQuery({
    queryKey: ["contact-methods"],
    queryFn: () => api.getContactMethods({}),
  });
  const contactMethods: ContactMethod[] = (contactMethodsQ.data?.methods ?? []) as ContactMethod[];
  const terms: Record<string, string> = storeData?.terms ?? {};
  const settings: Record<string, string> = storeData?.settings ?? {};
  // USDT 聚合收款 (phase5-usdt.md): the new engine, and ≥ ¥200 → USDT only (both switches off by default)
  const usdtEngine = settings["usdt_engine_enabled"] === "1";
  const usdtOnlyFrom = settings["usdt_only_threshold_enabled"] === "1" ? Number(settings["usdt_only_threshold_cny"]) || 200 : 0;
  const configuredBlackGoldRatio = Number(settings["black_gold_price_ratio"] ?? "0.92");
  const blackGoldRatio = Number.isFinite(configuredBlackGoldRatio) && configuredBlackGoldRatio > 0 && configuredBlackGoldRatio <= 1 ? configuredBlackGoldRatio : 0.92;
  // GPT 商品单独一个比例
  const configuredGptRatio = Number(settings["black_gold_price_ratio_gpt"] ?? "0.97");
  const gptBlackGoldRatio = Number.isFinite(configuredGptRatio) && configuredGptRatio > 0 && configuredGptRatio <= 1 ? configuredGptRatio : 0.97;
  const blackGoldPrice = (priceYuan: number, isGpt?: boolean) => (Math.round((priceYuan * (isGpt ? gptBlackGoldRatio : blackGoldRatio) + Number.EPSILON) * 100) / 100).toLocaleString("zh-CN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const agentBranding = (storeData as AgentStorefront | undefined)?.branding ?? null;
  // 主题：主站用管理后台主页保存的主站主题（默认黑金）；合作伙伴店铺用合作伙伴在
  // 合作中心品牌设置里保存的主题（只影响自己的店铺，覆盖主站主题）。
  // 用户端（顾客）没有主题切换入口，不能自行切换，只能看。
  const siteTheme: ThemeId = normalizeThemeId(settings["site_theme"]);

  const agentContactMethods: ContactMethod[] = agentBranding ? [
    ...(agentBranding.twitter.trim() ? [{ id: -1, name: tz("推特"), content: agentBranding.twitter.trim(), link: /^https?:\/\//i.test(agentBranding.twitter.trim()) ? agentBranding.twitter.trim() : "" }] : []),
    ...(agentBranding.qq.trim() ? [{ id: -2, name: "QQ", content: agentBranding.qq.trim(), link: "" }] : []),
    ...(agentBranding.email.trim() ? [{ id: -3, name: tz("邮箱"), content: agentBranding.email.trim(), link: `mailto:${agentBranding.email.trim()}` }] : []),
  ] : [];
  const shownContactMethods: ContactMethod[] = agentBranding ? agentContactMethods : contactMethods;
  // 店面跟着套餐走: what this shop's plan does not have
  // (getStorefront settings.shop_off) is not shown: agents = 黑金合作价, 「我要合作」, 合作中心 › 合作; wholesalers = 批发合作
  const shopOff = new Set((settings["shop_off"] ?? "").split(",").filter(Boolean));
  const partnersOn = !shopOff.has("agents");
  const wholesaleOn = !shopOff.has("wholesalers");
  const showBlackGoldPrice = partnersOn && !(storeData as AgentStorefront | undefined)?.agent;
  const brands: BrandT[] = (storeData?.brands ?? []) as unknown as BrandT[];
  const sourcedSpecs: SpecT[] = (storeData as AgentStorefront | undefined)?.sourcedSpecs ?? [];
  const shopCategories: CategoryT[] = (storeData?.categories ?? []) as CategoryT[];
  const shopTotalCount = storeData?.totalSpecCount ?? 0;
  const recommended: { brand: BrandT; spec: SpecT }[] = (storeData?.recommended ?? []) as unknown as { brand: BrandT; spec: SpecT }[];
  const selCategory = shopCategories.find((c) => c.id === shopCategory) ?? null;
  const articles: ArticleT[] = (storeData?.articles ?? []) as ArticleT[];
  // 中英切换: the language is set before anything renders, so tz()/tf() everywhere follow it
  const termsEn: Record<string, string> = (storeData as { termsEn?: Record<string, string> } | undefined)?.termsEn ?? {};
  setCurrentLang(lang);
  const t = (k: string, fallback: string) => termText(lang, k, fallback, terms, termsEn);
  // 自动确认到账 off and no old address: nothing watches the chain, the owner confirms by hand, so don't promise otherwise (耄耋 2026-11-07)
  const usdtByHand = settings["usdt_by_hand"] === "1";
  const usdtPickLabel = usdtByHand ? tz("转账后由店主确认") : tz("转账后自动确认");
  const usdtPayHint = usdtByHand ? tz("按下面金额转账就行，店主确认到账后发货") : tz("按下面金额转账就行，系统会自动确认到账");
  const usdtExactWarn = usdtByHand ? tz("必须按显示的完整金额转账，小数点后 6 位都要填，否则店主对不上这笔付款") : t("pay.full_amount_warn", "必须按显示的完整金额转账，小数点后 6 位都要填，否则系统无法自动确认，可能丢失 USDT");
  const usdtAfterPay = usdtByHand ? tz("按上面金额转账后，等店主确认到账就会发货。你可以去查订单页看进度。") : tz("按上面金额转账后，系统会自动检测到账，大约 20 分钟内确认并发货。你可以去查订单页看进度。");
  // A secondary path resolves the child for attribution while keeping the
  // parent agent's brand identity on the storefront.
  useEffect(() => {
    const routePath = window.location.pathname.includes("/r/") ? window.location.pathname : window.location.hash.replace(/^#/, "");
    if (!/\/r\/\d{3}\b/.test(routePath)) return;
    attributionApi.resolveAgentByPath({ hostname: window.location.hostname, path: routePath })
      .then((resolved) => { if (resolved.ok) setAgentRef(resolved.refCode); })
      .catch(() => { /* invalid paths stay on the default storefront */ });
  }, []);
  // Agent link-click capture: arriving via #/r/<code> (or ?r=<code>) registers
  // the click once and stores the attribution token for checkout.
  useEffect(() => {
    try {
      const linked = linkRefCode();
      if (!linked) return;
      void validLinkRef(linked).then((code) => {
      if (!code) return;
      const raw = localStorage.getItem("sa-agent-attribution");
      if (raw) { try { const j = JSON.parse(raw) as { refCode?: string }; if (j.refCode === code) return; } catch { /* re-capture below */ } }
      api.recordAgentClick({ refCode: code }).then((r) => {
        if (r.ok && r.token) {
          localStorage.setItem("sa-agent-attribution", JSON.stringify({ refCode: r.refCode, token: r.token, expiresAt: r.expiresAt }));
          forgetPromoterAttribution(); // 推广员 L6: the last click wins between agents and promoters
          setAgentRef(r.refCode);
          if (window.location.hash.startsWith("#/r/")) window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
        }
      }).catch(() => { /* attribution is best-effort */ });
      });
    } catch { /* attribution is best-effort */ }
  }, []);
  // 推广员 L6: /r/<5 位编号> on the main site records one click (the server refuses it on agent domains and while the switch is off)
  useEffect(() => { void capturePromoterClick(deviceCode()); }, []);

  useEffect(() => {
    void (async () => {
      try {
        if (window.location.hostname.endsWith(".invalid")) return;
        const resolved = await attributionApi.resolveAgentByHost({ hostname: window.location.hostname });
        if (!resolved.ok || !resolved.refCode) return;
        // a valid /r/<code> link (path, hash or ?r=) belongs to that agent, not to the domain owner;
        // a code that is not this domain's own second-level agent is ignored (domain owner's shop)
        const linked = linkRefCode();
        if (linked && (await validLinkRef(linked))) return;
        setAgentRef(resolved.refCode);
        const raw = localStorage.getItem("sa-agent-attribution");
        if (raw) {
          try {
            const saved = JSON.parse(raw) as { refCode?: string; expiresAt?: number | null };
            if (saved.refCode === resolved.refCode && (saved.expiresAt == null || Date.now() <= saved.expiresAt)) return;
          } catch { /* replace invalid saved attribution below */ }
        }
        const recorded = await attributionApi.recordAgentClick({ refCode: resolved.refCode });
        if (recorded.ok && recorded.token) {
          localStorage.setItem("sa-agent-attribution", JSON.stringify({ refCode: recorded.refCode, token: recorded.token, expiresAt: recorded.expiresAt }));
          setAgentRef(recorded.refCode);
        }
      } catch { /* domain attribution is best-effort */ }
      finally { setAgentHostResolved(true); }
    })();
  }, []);

  const cardPlatform = storeData?.cardPlatform ?? null;
  const kycFields = cardPlatform?.kycFields ?? [];
  const rechargeMinCny = cardPlatform?.rechargeMinCny ?? 0;
  const openMinUsd = Number(cardPlatform?.openFirstMinUsd ?? "5") || 5;

  const [section, setSection] = useState<Section>("shop");
  // 托管店 (B 端清单第 5 步): there is no 虚拟卡 section; a link to it opens the shop
  useEffect(() => { if (section === "card" && isHostedShop()) setSection("shop"); }, [section]);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const y = window.scrollY || 0;
        shellRef.current?.style.setProperty("--page-scroll", String(Math.min(y, 900)));
        navRef.current?.classList.toggle("glass-nav-compact", y > 56);
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => { window.removeEventListener("scroll", onScroll); if (raf) cancelAnimationFrame(raf); };
  }, []);
  const [detailSpecId, setDetailSpecId] = useState<number | null>(null);
  const [openArticle, setOpenArticle] = useState<ArticleT | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [helpCat, setHelpCat] = useState<string>("全部");
  const [openHelpArticle, setOpenHelpArticle] = useState<ArticleT | null>(null);
  const [versionPref, setVersionPref] = useState<VersionPref>(() => (localStorage.getItem("sa-version") as VersionPref) || "auto");
  // the desktop layout from 1024 px (redesign plan, 2026-10-21); below it the phone layout as before
  const [isWide, setIsWide] = useState<boolean>(() => window.innerWidth >= 1024);
  useEffect(() => {
    const onR = () => setIsWide(window.innerWidth >= 1024);
    window.addEventListener("resize", onR);
    return () => window.removeEventListener("resize", onR);
  }, []);
  const desktop = !lite && (versionPref === "desktop" || (versionPref === "auto" && isWide));
  const setPref = (p: VersionPref) => { setVersionPref(p); localStorage.setItem("sa-version", p); };

  // checkout state
  const [selFul, setSelFul] = useState<number | null>(null);
  const [selPay, setSelPay] = useState<number | null>(null);
  const [email, setEmail] = useState("");
  const [emailConfirm, setEmailConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [fieldVals, setFieldVals] = useState<Record<string, string>>({});
  // 2026-10-20: "我已阅读并同意购买须知" (required when the spec says so, e.g. GPT top-up)
  const [mustAck, setMustAck] = useState(false);
  // 我已阅读并同意 (legal step 1, 2026-10-22): off by default, checked once per visit for both checkout paths
  const [legalAck, setLegalAck] = useState(false);
  const consentVersions = useConsentVersions();
  const legalArgs = { legal: { agreed: legalAck, versions: consentVersions } };
  const [mustReadOpen, setMustReadOpen] = useState(false);
  const [couponInput, setCouponInput] = useState("");
  const [couponApplied, setCouponApplied] = useState<{ code: string; name: string; discount: number } | null>(null);
  const [couponMsg, setCouponMsg] = useState("");
  const [couponInfo, setCouponInfo] = useState<CouponInfo>({}); // minimum / dates of the last coupon looked up, for the refusal text
  const [showZero, setShowZero] = useState(false);
  const [notice, setNotice] = useState("");
  const [checkoutStage, setCheckoutStage] = useState<"configure" | "payment">("configure");
  // 凭证前置（预览不建单）：下单页就地展示付款信息 + 凭证输入，填了凭证才建单
  const [detailQuote, setDetailQuote] = useState<PayQuote | null>(null);
  const [detailNetwork, setDetailNetwork] = useState("");
  const [detailProof, setDetailProof] = useState("");
  const [detailProofMsg, setDetailProofMsg] = useState("");
  const [detailCopied, setDetailCopied] = useState(false);
  const [detailAmountCopied, setDetailAmountCopied] = useState(false);
  const [payQuote, setPayQuote] = useState<PayQuote | null>(null);
  const [payNetwork, setPayNetwork] = useState("");
  const [payProof, setPayProof] = useState("");
  const [payMsg, setPayMsg] = useState("");
  const [pendingPaymentOrder, setPendingPaymentOrder] = useState<OrderT | null>(null);
  const [paymentCredentials, setPaymentCredentials] = useState<{ orderId: string; email: string; lookupPassword: string } | null>(null);
  const [zpayMsg, setZpayMsg] = useState("");
  const [zpayPending, setZpayPending] = useState(false);
  const [alipayWapMsg, setAlipayWapMsg] = useState("");
  const [alipayWapPending, setAlipayWapPending] = useState(false);
  // 虎皮椒微信支付（xunhu）：不走凭证，付款页点按钮调后端拿 payUrl 直接跳转
  const [xunhuMsg, setXunhuMsg] = useState("");
  // 下单和付款同一个网络: 去支付 was refused because the network changed since the order; the pay step offers
  // 「在这个网络下重新下单」, the same product, quantity and details again
  const [payIpRetry, setPayIpRetry] = useState(false);
  const [xunhuPending, setXunhuPending] = useState(false);
  const [xunhuQuote, setXunhuQuote] = useState<{ payableYuan: number; feeYuan: number | null; orderAmountYuan: number | null } | null>(null);
  // 后端 alipayCreatePayment 返回的金额（实付含 2% 手续费），拿到后优先展示
  const [alipayWapQuote, setAlipayWapQuote] = useState<{ payableYuan: number; feeYuan: number | null; orderAmountYuan: number | null } | null>(null);
  const [submittedOrder, setSubmittedOrder] = useState<OrderT | null>(null);
  const [payCopied, setPayCopied] = useState(false);
  const [payAmountCopied, setPayAmountCopied] = useState(false);
  const [cardAddOn, setCardAddOn] = useState(false);
  const [qty, setQty] = useState(1);
  const [addOnHolder, setAddOnHolder] = useState("");
  const [addOnIdNumber, setAddOnIdNumber] = useState("");
  const [addOnPhone, setAddOnPhone] = useState("");
  const [addOnTopup, setAddOnTopup] = useState("5");

  // orders lookup
  const lastOrder = useMemo(() => { try { const id = sessionStorage.getItem("sa-last-order"); return id ? readOrderCredentials(id) : null; } catch { return null; } }, []);
  const [lkEmail, setLkEmail] = useState(lastOrder?.email ?? "");
  const [lkPass, setLkPass] = useState(lastOrder?.lookupPassword ?? "");
  const [usdtSheet, setUsdtSheet] = useState<UsdtSheetRef | null>(null);
  // 合作伙伴自有收款 (phase5-self-collect.md): the seller's own method picked at checkout, and the order paid that way
  const [scChoice, setScChoice] = useState<string | null>(null);
  const [scPay, setScPay] = useState<{ orderId: string; email: string; password: string } | null>(null);
  const scOn = (storeData?.settings ?? {})["agent_self_collect_enabled"] === "1";
  const [found, setFound] = useState<OrderT[] | null>(null);
  // 防猜密码 (2026-11-09): the server paused lookups for this email / order / network (HTTP 429)
  const [lkLimited, setLkLimited] = useState(false);
  const [foundGpt, setFoundGpt] = useState<GptSubscriptionLookupRow[] | null>(null);
  const [expandedGptId, setExpandedGptId] = useState<string | null>(null);
  const [bundleDetails, setBundleDetails] = useState<Record<string, BundleDetailT>>({});
  const [copied, setCopied] = useState(false);
  const [nudgeMsg, setNudgeMsg] = useState<Record<string, string>>({});
  const [proofEditor, setProofEditor] = useState<{ kind: "standard" | "gpt"; id: string } | null>(null);
  const [lookupProofInputs, setLookupProofInputs] = useState<Record<string, string>>({});
  const [lookupProofMessages, setLookupProofMessages] = useState<Record<string, string>>({});
  const [lookupProofSubmittingId, setLookupProofSubmittingId] = useState<string | null>(null);
  const [lookupPayPendingId, setLookupPayPendingId] = useState<string | null>(null);
  const [lookupPayMessages, setLookupPayMessages] = useState<Record<string, string>>({});
  const [gptLookupMethods, setGptLookupMethods] = useState<Record<string, GptPaymentMethod>>({});

  // card state
  const [cardTab, setCardTab] = useState<"apply" | "recharge" | "view">("apply");
  const [holder, setHolder] = useState("");
  const [idNum, setIdNum] = useState("");
  const [phone, setPhone] = useState("");
  const [cardEmail, setCardEmail] = useState("");
  const [cardEmailConfirm, setCardEmailConfirm] = useState("");
  const [rechargeEmail, setRechargeEmail] = useState("");
  const [rechargeEmailConfirm, setRechargeEmailConfirm] = useState("");
  const [kycVals, setKycVals] = useState<Record<string, string>>({});
  const [topup, setTopup] = useState("5");
  const [cardMsg, setCardMsg] = useState("");
  const [reNum, setReNum] = useState("");
  // 卡充值 (2026-10-22): customers only see the last 4, so by default the card is found by
  // holder name + ID number + last 4 (like 查看我的卡); the full number stays as a fallback.
  const [reByNumber, setReByNumber] = useState(false);
  const [reHolder, setReHolder] = useState("");
  const [reIdNum, setReIdNum] = useState("");
  const [reLast4, setReLast4] = useState("");
  const [reAmt, setReAmt] = useState("500");
  const [reMsg, setReMsg] = useState("");
  const [cardPayMethod, setCardPayMethod] = useState<"usdt" | "alipay">("usdt");
  const [cardStage, setCardStage] = useState<"form" | "payment">("form");
  const [cardQuote, setCardQuote] = useState<PayQuote | null>(null);
  const [cardNetwork, setCardNetwork] = useState("");
  const [cardProof, setCardProof] = useState("");
  const [cardPayMsg, setCardPayMsg] = useState("");
  const [cardSubmitted, setCardSubmitted] = useState<{ id: string; kind: string; usdt?: UsdtSheetRef } | null>(null);
  const [cardCopied, setCardCopied] = useState(false);

  // agent center state
  type AgentPortalData = { name: string; refCode: string; link: string; linkEnabled: number; attributionDays: number; attributionLabel: string; commissionPercent: number; rates: { goodsRatePct: number; openCardRatePct: number; rechargeRatePct: number }; clicks: number; stats: { totalOrders: number; paidOrders: number; commissionAccrued: string; pendingSettlement: string }; streams: { goods: { count: number; commission: string }; openCard: { count: number; commission: string }; recharge: { count: number; commission: string }; sourced: { count: number; commission: string; platformCut: string }; gpt: { count: number; commission: string } }; orders: { id: string; idMasked: string; displayRef: string; stream: string; productName?: string; specName?: string; payableYuan: number; hasProof?: boolean; emailMasked?: string; status: string; paymentStatus: string; commission: string; markup?: string | number | null; platformRatePct?: string; platformCutYuan?: string; proofEditCount: number; canCancel: boolean; canEditProof: boolean; createdAt: number }[]; settlements: { id: string; weekKey: string; ordersCount: number; totalCommission: string; goodsTotal: string; openCardTotal: string; rechargeTotal: string; sourcedTotal: string; gptTopupTotal: string; status: string; createdAt: number }[] };
  const [showAgent, setShowAgent] = useState(false);
  const [agentView, setAgentView] = useState<"home" | "apply" | "portal">("home");
  const [agName, setAgName] = useState("");
  const [agEmail, setAgEmail] = useState("");
  const [agEmailConfirm, setAgEmailConfirm] = useState("");
  const [agContact, setAgContact] = useState("");
  const [agChannel, setAgChannel] = useState("");
  const [agAgree, setAgAgree] = useState(false);
  // 2026-10-25: 是否接受合作门槛金额 (required: "accept" 接受 / "decline" 暂不接受)
  const [agThreshold, setAgThreshold] = useState<"" | "accept" | "decline">("");
  const [agMsg, setAgMsg] = useState("");
  const [agKeyInput, setAgKeyInput] = useState("");
  const [agPortal, setAgPortal] = useState<AgentPortalData | null>(null);
  const [agPortalMsg, setAgPortalMsg] = useState("");
  const [agCancelConfirmKey, setAgCancelConfirmKey] = useState<string | null>(null);
  const [agProofEditKey, setAgProofEditKey] = useState<string | null>(null);
  const [agProofInput, setAgProofInput] = useState("");
  const [agOrderBusyKey, setAgOrderBusyKey] = useState<string | null>(null);
  const [agOrderMsg, setAgOrderMsg] = useState<Record<string, { text: string; ok: boolean }>>({});
  const [agCopied, setAgCopied] = useState(false);
  const [agentTab, setAgentTab] = useState<"report" | "income" | "settlements" | "pricing" | "children" | "branding" | "sourcing" | "selfcollect" | "perm">("report");
  const agScVisible = useAgentSelfCollectVisible(!!agPortal); // 合作伙伴自有收款: the tab exists only when switched on for this agent
  const [agPrices, setAgPrices] = useState<AgentPriceRow[]>([]);
  const [agGptPrices, setAgGptPrices] = useState<AgentGptPriceRow[]>([]);
  const [agChildren, setAgChildren] = useState<AgentChild[]>([]);
  const [agChildMax, setAgChildMax] = useState(0);
  const [agChildName, setAgChildName] = useState("");
  const [agChildContact, setAgChildContact] = useState("");
  const [agChildEmail, setAgChildEmail] = useState("");
  const [agChildEmailDrafts, setAgChildEmailDrafts] = useState<Record<number, string>>({});
  const [agSavingChildEmailId, setAgSavingChildEmailId] = useState<number | null>(null);
  // 2026-10-23: web key login ends on the day the owner set (partner_key_login_until)
  const [keyLogin, setKeyLogin] = useState<KeyLoginInfo>({ until: "", open: true });
  const [agChildMsg, setAgChildMsg] = useState("");
  const [agChildMessageTone, setAgChildMessageTone] = useState<"success" | "error" | null>(null);
  const [agCreatingChild, setAgCreatingChild] = useState(false);
  const agCreatingChildLock = useRef(false);
  const [agChildSecret, setAgChildSecret] = useState("");
  const [agSavingChildId, setAgSavingChildId] = useState<number | null>(null);
  const [agCopiedChildId, setAgCopiedChildId] = useState<number | null>(null);
  const [agBrand, setAgBrand] = useState({ storeName: "", contact: "", color: "#c9a227", logoUrl: "", twitter: "", qq: "", email: "", theme: "blackgold" as ThemeId });
  const [agLogoUploading, setAgLogoUploading] = useState(false);
  const [agLogoMsg, setAgLogoMsg] = useState("");
  const [agBrandMsg, setAgBrandMsg] = useState("");
  const [agProducts, setAgProducts] = useState<AgentSourcedProduct[]>([]);
  const [agProductsMsg, setAgProductsMsg] = useState("");
  // 选品池 products as the agent sees them: one card per product, its specs listed (0193)
  const agProductGroups = useMemo(() => {
    const groups = new Map<string, { key: string; name: string; manual: boolean; items: AgentSourcedProduct[] }>();
    for (const item of agProducts) {
      const key = item.productId != null ? `p${item.productId}` : `s${item.specId}`;
      const g = groups.get(key) ?? { key, name: item.productName || item.name, manual: item.deliveryMode === "manual", items: [] };
      g.items.push(item);
      groups.set(key, g);
    }
    return [...groups.values()];
  }, [agProducts]);
  // ---- 合作结算确认 ----
  const [agSettlements, setAgSettlements] = useState<{ settlements: AgentSettlementConfirmRow[]; methods: { id: number; name: string; description: string; sortOrder: number; isActive: number }[] } | null>(null);
  const [agSettlementLoading, setAgSettlementLoading] = useState(false);
  const [agSettlementMsg, setAgSettlementMsg] = useState("");
  const [selectedAgSettlementId, setSelectedAgSettlementId] = useState<string | null>(null);
  const [agPayoutMethod, setAgPayoutMethod] = useState("");
  const [agPayoutAccount, setAgPayoutAccount] = useState("");
  const [agConfirming, setAgConfirming] = useState(false);
  const [agPriceInputs, setAgPriceInputs] = useState<Record<number, string>>({});
  const [agPriceMsg, setAgPriceMsg] = useState<Record<number, string>>({});
  const [agPricesLoading, setAgPricesLoading] = useState(false);
  const [agSavingSpec, setAgSavingSpec] = useState<number | null>(null);
  const [agGptPriceInputs, setAgGptPriceInputs] = useState<Record<string, string>>({});
  const [agGptPriceMsg, setAgGptPriceMsg] = useState<Record<string, string>>({});
  const [agGptPricesLoading, setAgGptPricesLoading] = useState(false);
  const [agSavingGptPlan, setAgSavingGptPlan] = useState<string | null>(null);
  const agSavingGptPlanLock = useRef<string | null>(null);

  // ---- 合作中心：批发合作（批发商密钥登录）----
  const [coopTabPicked, setCoopTab] = useState<"agent" | "wholesale">("agent");
  // a shop that has only one of the two (店面跟着套餐走) shows only that one
  const coopTab: "agent" | "wholesale" = !partnersOn ? "wholesale" : !wholesaleOn ? "agent" : coopTabPicked;
  const [wsKey, setWsKey] = useState<string>(() => { try { return window.localStorage.getItem("wholesaler-key") ?? ""; } catch { return ""; } });
  const [wsKeyInput, setWsKeyInput] = useState("");
  const [wsLoginMsg, setWsLoginMsg] = useState("");
  const [wsLoggingIn, setWsLoggingIn] = useState(false);
  const [wsInfo, setWsInfo] = useState<{ balanceUsdt: string; discountPct: number; name: string } | null>(null);
  const [wsContact, setWsContact] = useState<string | null>(null);
  const [wsTab, setWsTab] = useState<"balance" | "products" | "orders" | "ledger" | "recharge" | "api">("balance");
  const [wsProducts, setWsProducts] = useState<WholesalerProduct[]>([]);
  const [wsProductsLoaded, setWsProductsLoaded] = useState(false);
  const [wsQty, setWsQty] = useState<Record<number, number>>({});
  const [wsOrderResult, setWsOrderResult] = useState<{ orderId: string; totalUsdt: string; codes: string[] } | null>(null);
  const [wsOrderMsg, setWsOrderMsg] = useState("");
  const [wsOrderingId, setWsOrderingId] = useState<number | null>(null);
  const [wsOrders, setWsOrders] = useState<WholesalerOrder[]>([]);
  const [wsOrdersTotal, setWsOrdersTotal] = useState(0);
  const [wsOrdersPage, setWsOrdersPage] = useState(1);
  const [wsOrdersMsg, setWsOrdersMsg] = useState("");
  const [wsSelectedOrder, setWsSelectedOrder] = useState<{ order: WholesalerOrder; codes: string[] } | null>(null);
  const [wsLedger, setWsLedger] = useState<WholesalerLedgerEntry[]>([]);
  const [wsLedgerTotal, setWsLedgerTotal] = useState(0);
  const [wsLedgerPage, setWsLedgerPage] = useState(1);
  const [wsRechargeInfo, setWsRechargeInfo] = useState<{ address: string; network: string; minRechargeUsdt: string } | null>(null);
  const [wsTxid, setWsTxid] = useState("");
  const [wsTxAmount, setWsTxAmount] = useState("");
  const [wsRechargeMsg, setWsRechargeMsg] = useState("");
  const [wsRecharging, setWsRecharging] = useState(false);
  const [wsCopiedTag, setWsCopiedTag] = useState("");

  const copyWsText = async (text: string, tag: string) => {
    try { await navigator.clipboard.writeText(text); } catch { /* 剪贴板不可用时静默 */ }
    setWsCopiedTag(tag);
    window.setTimeout(() => setWsCopiedTag(""), 1500);
  };
  const loadWsContact = async () => {
    try {
      const r = await wholesalerApi.wholesalerGetContact({});
      setWsContact(r.ok ? (r.twitter ?? "").replace(/^@/, "") : "");
    } catch { setWsContact(""); }
  };
  const loadWsProducts = async (key: string) => {
    try {
      const r = await wholesalerApi.wholesalerGetProducts({ wholesalerKey: key });
      if (r.ok) { setWsProducts(r.products ?? []); setWsProductsLoaded(true); }
    } catch { /* 保留旧列表 */ }
  };
  const loadWsOrders = async (key: string, page: number) => {
    try {
      const r = await wholesalerApi.wholesalerListOrders({ wholesalerKey: key, page, pageSize: 10 });
      if (r.ok) { setWsOrders(r.orders ?? []); setWsOrdersTotal(r.total ?? 0); setWsOrdersPage(page); }
    } catch { /* 保留旧列表 */ }
  };
  const loadWsLedger = async (key: string, page: number) => {
    try {
      const r = await wholesalerApi.wholesalerGetLedger({ wholesalerKey: key, page, pageSize: 10 });
      if (r.ok) { setWsLedger(r.entries ?? []); setWsLedgerTotal(r.total ?? 0); setWsLedgerPage(page); }
    } catch { /* 保留旧列表 */ }
  };
  const loadWsRechargeInfo = async (key: string) => {
    try {
      const r = await wholesalerApi.wholesalerGetRechargeInfo({ wholesalerKey: key });
      if (r.ok) setWsRechargeInfo({ address: r.address, network: r.network, minRechargeUsdt: r.minRechargeUsdt });
    } catch { /* 保留旧信息 */ }
  };
  const refreshWsBalance = async (key: string) => {
    try {
      const r = await wholesalerApi.wholesalerGetBalance({ wholesalerKey: key });
      if (r.ok) setWsInfo({ balanceUsdt: r.balanceUsdt, discountPct: r.discountPct, name: r.name });
    } catch { /* 保留旧余额 */ }
  };
  const wsLoginWithKey = async (rawKey: string) => {
    const key = rawKey.trim();
    if (!key) { setWsLoginMsg(tz("请先输入 API Key")); return; }
    setWsLoggingIn(true);
    setWsLoginMsg("");
    try {
      const r = await wholesalerApi.wholesalerGetBalance({ wholesalerKey: key });
      if (!r.ok && (r.reason ?? "").startsWith("key_login_closed")) {
        // the key saved on this device no longer opens the web portal: forget it, point to the partner login page
        try { window.localStorage.removeItem("wholesaler-key"); } catch { /* 忽略 */ }
        setWsKey("");
        setKeyLogin((current) => ({ ...current, open: false }));
        setWsLoginMsg(tz("密钥登录已经停用，请到合作伙伴登录页用账号 + 密码 + 验证器登录。"));
        return;
      }
      if (!r.ok) { setWsLoginMsg(r.reason || tz("登录失败，请核对 API Key 后重试")); return; }
      try { window.localStorage.setItem("wholesaler-key", key); } catch { /* 本地存储不可用时仅本次会话有效 */ }
      setWsKey(key);
      setWsKeyInput("");
      setWsInfo({ balanceUsdt: r.balanceUsdt, discountPct: r.discountPct, name: r.name });
      setWsTab("balance");
      void loadWsProducts(key);
      void loadWsOrders(key, 1);
      void loadWsLedger(key, 1);
      void loadWsRechargeInfo(key);
    } catch {
      setWsLoginMsg(tz("网络错误，请稍后重试"));
    } finally {
      setWsLoggingIn(false);
    }
  };
  const openWholesaleTab = () => {
    setCoopTab("wholesale");
    if (wsContact === null) void loadWsContact();
    if (wsKey && !wsInfo) void wsLoginWithKey(wsKey);
  };
  const wsLogout = () => {
    // logged in with password + authenticator: end the 12-hour session cookie too, not only this page's marker
    if (wsKey === PARTNER_SESSION) void authLogout();
    try { window.localStorage.removeItem("wholesaler-key"); } catch { /* 忽略 */ }
    setWsKey("");
    setWsInfo(null);
    setWsProducts([]);
    setWsProductsLoaded(false);
    setWsOrders([]);
    setWsOrdersTotal(0);
    setWsLedger([]);
    setWsLedgerTotal(0);
    setWsRechargeInfo(null);
    setWsSelectedOrder(null);
    setWsOrderResult(null);
    setWsOrderMsg("");
    setWsLoginMsg("");
    setWsTab("balance");
  };
  const wsCreateOrder = async (product: WholesalerProduct) => {
    if (!wsKey || wsOrderingId != null) return;
    const balance = Number(wsInfo?.balanceUsdt ?? "0");
    if (!Number.isFinite(balance) || balance <= 5) { setWsOrderMsg(tz("余额低于 5U 无法下单，请充值")); return; }
    const quantity = Math.min(100, Math.max(1, wsQty[product.specId] ?? 1));
    setWsOrderingId(product.specId);
    setWsOrderMsg("");
    setWsOrderResult(null);
    try {
      // 2026-10-23: the server needs an order number (one per click); the price shown is sent back so a price
      // changed in the meantime is refused instead of charged
      const wholesalerOrderNo = `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const r = await wholesalerApi.wholesalerCreateOrder({ wholesalerKey: wsKey, specId: product.specId, quantity, wholesalerOrderNo, expectedUnitPriceUsdt: product.wholesalePriceUsdt });
      if (!r.ok) {
        const reasonText: Record<string, string> = {
          price_changed: tz("价格刚更新，请刷新后再下单"),
          not_for_sale: tz("这个商品现在不能采购，请刷新商品列表"),
          price_pending: tz("这个商品的价格正在调整，暂时不能下单，请稍后再试"),
          rate_limited: tz("下单太频繁，请等一分钟再试"),
        };
        setWsOrderMsg(reasonText[r.reason] ?? (r.reason || tz("下单失败，请稍后重试")));
        if (r.reason === "price_changed" || r.reason === "not_for_sale" || r.reason === "price_pending") void loadWsProducts(wsKey);
        return;
      }
      setWsOrderResult({ orderId: r.orderId, totalUsdt: r.totalUsdt, codes: r.codes ?? [] });
      void refreshWsBalance(wsKey);
      void loadWsOrders(wsKey, 1);
      void loadWsLedger(wsKey, 1);
      void loadWsProducts(wsKey);
    } catch {
      setWsOrderMsg(tz("网络错误，请稍后重试"));
    } finally {
      setWsOrderingId(null);
    }
  };
  const openWsOrder = async (order: WholesalerOrder) => {
    const orderId = order.id || order.orderId || "";
    if (order.codes && order.codes.length > 0) { setWsSelectedOrder({ order, codes: order.codes }); return; }
    setWsOrdersMsg("");
    try {
      const r = await wholesalerApi.wholesalerGetOrder({ wholesalerKey: wsKey, orderId });
      if (!r.ok) { setWsOrdersMsg(r.reason || tz("订单详情加载失败，请稍后重试")); return; }
      setWsSelectedOrder({ order: r.order ?? order, codes: r.codes ?? [] });
    } catch {
      setWsOrdersMsg(tz("网络错误，请稍后重试"));
    }
  };
  const wsSubmitRecharge = async () => {
    if (!wsKey || wsRecharging) return;
    if (!wsTxid.trim() || !wsTxAmount.trim()) { setWsRechargeMsg(tz("请填写交易哈希和实际到账金额")); return; }
    setWsRecharging(true);
    setWsRechargeMsg("");
    try {
      const r = await wholesalerApi.wholesalerSubmitRechargeTx({ wholesalerKey: wsKey, txid: wsTxid.trim(), amountUsdt: wsTxAmount.trim() });
      if (!r.ok) { setWsRechargeMsg(r.reason || tz("提交失败，请稍后重试")); return; }
      setWsRechargeMsg(tf("充值成功，已到账 {0} U，当前余额 {1} U", r.creditedUsdt, r.balanceUsdt));
      setWsTxid("");
      setWsTxAmount("");
      setWsInfo((current) => current ? { ...current, balanceUsdt: r.balanceUsdt } : current);
      void loadWsLedger(wsKey, 1);
    } catch {
      setWsRechargeMsg(tz("网络错误，请稍后重试"));
    } finally {
      setWsRecharging(false);
    }
  };
  const wsLedgerKindLabel = (kind: string) => kind === "recharge" ? tz("充值") : kind === "purchase" ? tz("采购扣款") : kind === "refund" ? tz("退款") : kind === "adjust" ? tz("调整") : kind;

  // 选品池 (0193): one card per product, its specs in the detail page's spec selector (negative ids never clash with brands)
  const sourcedBrands = useMemo<BrandT[]>(() => {
    const groups = new Map<string, SpecT[]>();
    for (const sp of sourcedSpecs) {
      const k = sp.sourcedProductId != null ? `p${sp.sourcedProductId}` : `s${sp.id}`;
      groups.set(k, [...(groups.get(k) ?? []), sp]);
    }
    return [...groups.values()].map((specs) => {
      const first = specs[0]!;
      return { id: -(first.sourcedProductId ?? first.id) - 1_000_000, name: first.sourcedProductName || first.name, subtitle: first.sourcedProductDescription || tz("合作专属选品"), accent: "gold", logoUrl: "", isFeatured: 0, categoryId: null, specs };
    });
  }, [sourcedSpecs]);
  const allSpecs = useMemo(() => [...brands, ...sourcedBrands].flatMap((b) => b.specs.map((s) => ({ brand: b, spec: s }))), [brands, sourcedBrands]);
  const detail = useMemo(() => allSpecs.find((x) => x.spec.id === detailSpecId) ?? null, [allSpecs, detailSpecId]);
  const validFulfillment = useMemo(() => {
    const options = detail?.spec.fulfillment;
    return Array.isArray(options) ? options.filter(isValidFulfillmentOption) : [];
  }, [detail]);

  useEffect(() => {
    if (detail) {
      setSelFul(validFulfillment[0]?.id ?? null);
      setSelPay(detail.spec.payments[0]?.id ?? null);
      setScChoice(null); setScPay(null); // 合作伙伴自有收款
      setFieldVals({}); setMustAck(false); setCouponApplied(null); setCouponInput(""); setCouponMsg(""); setNotice("");
      setCardAddOn(false); setAddOnHolder(""); setAddOnIdNumber(""); setAddOnPhone(""); setAddOnTopup("5"); setQty(1);
      setCheckoutStage("configure"); setPayQuote(null); setPayNetwork(""); setPayProof(""); setPayMsg(""); setPendingPaymentOrder(null); setPaymentCredentials(null); setSubmittedOrder(null);
      setDetailQuote(null); setDetailNetwork(""); setDetailProof(""); setDetailProofMsg("");
      setZpayMsg(""); setZpayPending(false);
      setAlipayWapMsg(""); setAlipayWapPending(false); setAlipayWapQuote(null); setXunhuQuote(null);
    }
  }, [detailSpecId]); // eslint-disable-line react-hooks/exhaustive-deps

  const ful = validFulfillment.find((f) => f.id === selFul) ?? null;
  const subtotal = detail ? detail.spec.priceYuan + (ful?.priceDeltaYuan ?? 0) : 0;
  // 2026-10-21 cart: several of one item in one payment (one sub-order each). Specs that
  // need customer details, and card add-ons, are one at a time. 2026-10-27: a coupon works for several too
  // (one coupon for the whole payment, checked by the server on the real total).
  const maxQty = !detail || cardAddOn || (ful?.requiredFields.length ?? 0) > 0 ? 1 : Math.max(1, detail.spec.maxPerOrder ?? 10);
  const qtyEff = Math.min(Math.max(1, qty), maxQty);
  const payable = Math.max(0, subtotal * qtyEff - (couponApplied?.discount ?? 0));
  // the discount was worked out for the old quantity: look it up again
  const couponQty = useRef(qtyEff);
  useEffect(() => {
    if (couponQty.current === qtyEff) return;
    couponQty.current = qtyEff;
    if (couponApplied) { setCouponApplied(null); setCouponMsg(tz("数量变了，请再点一次「使用」核对优惠券。")); }
  }, [qtyEff]); // eslint-disable-line react-hooks/exhaustive-deps
  const addOnTopupUsd = Number(addOnTopup);
  const addOnTopupYuan = Number.isFinite(addOnTopupUsd) ? addOnTopupUsd * 7.2 : 0;
  const addOnEstimatedYuan = cardAddOn ? 30 + addOnTopupYuan : 0;
  const bundleEstimatedTotal = payable + addOnEstimatedYuan;
  // GPT 自动代充 (2026-10-28): the server says 暂时补货中 / 今日已售完 on GPT specs
  const saleNotice = detail?.spec.saleNotice ?? "";
  // ≥ ¥200 → USDT only: the other methods are hidden (the server refuses them too, also on the 24 h total)
  const usdtOnlyHere = usdtOnlyFrom > 0 && bundleEstimatedTotal >= usdtOnlyFrom;
  const soldOut = detail ? (detail.spec.inventoryMode !== "unlimited" && detail.spec.inventoryQty <= 0) || (detail.spec.isSellable !== 1 && detail.spec.isSourced !== 1) || !!saleNotice : false;
  const lowStock = detail ? levelOf(detail.spec) === "low" : false;

  // ---- Cart (2026-10-21): items from several products, paid once ----------
  // Kept in this browser only. Checkout creates one sub-order per item; the
  // payment step then runs exactly as for a single order, on the lead order.
  type CartLine = { specId: number; fulfillmentOptionId: number; quantity: number };
  const [cartLines, setCartLines] = useState<CartLine[]>(() => {
    try { const v = JSON.parse(window.localStorage.getItem("aiqq-cart") || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
  });
  useEffect(() => { try { window.localStorage.setItem("aiqq-cart", JSON.stringify(cartLines)); } catch { /* private mode */ } }, [cartLines]);
  const [cartOpen, setCartOpen] = useState(false);
  const [cartPay, setCartPay] = useState<number | null>(null);
  const [cartProof, setCartProof] = useState("");
  const [cartMsg, setCartMsg] = useState("");
  const cartItems = cartLines.flatMap((l) => {
    const hit = allSpecs.find((x) => x.spec.id === l.specId);
    const fo = hit?.spec.fulfillment.find((f) => f.id === l.fulfillmentOptionId);
    return hit && fo ? [{ ...l, brand: hit.brand, spec: hit.spec, ful: fo, unit: hit.spec.priceYuan + (fo.priceDeltaYuan ?? 0), max: Math.max(1, hit.spec.maxPerOrder ?? 10) }] : [];
  });
  const cartCount = cartItems.reduce((n, l) => n + l.quantity, 0);
  const cartListTotal = cartItems.reduce((n, l) => n + l.unit * l.quantity, 0);
  // 2026-10-27: one coupon for the whole cart payment (the server checks it again on the real prices)
  const [cartCouponInput, setCartCouponInput] = useState("");
  const [cartCoupon, setCartCoupon] = useState<{ code: string; name: string; discount: number; key: string } | null>(null);
  const [cartCouponMsg, setCartCouponMsg] = useState("");
  const [cartCouponInfo, setCartCouponInfo] = useState<CouponInfo>({});
  const cartKey = cartItems.map((l) => `${l.specId}:${l.fulfillmentOptionId}:${l.quantity}`).join("|");
  const cartCouponLive = cartCoupon && cartCoupon.key === cartKey ? cartCoupon : null; // the cart changed: look it up again
  const cartTotal = Math.max(0, cartListTotal - (cartCouponLive?.discount ?? 0));
  const cartCouponMut = useMutation({
    mutationFn: () => api.previewCartCoupon({ items: cartItems.map((l) => ({ specId: l.specId, fulfillmentOptionId: l.fulfillmentOptionId, quantity: l.quantity })), code: cartCouponInput.trim(), email: email.trim() || undefined, deviceCode: deviceCode() }),
    onSuccess: (r) => {
      setCartCouponInfo({ minSpendYuan: r.minSpendYuan, validFrom: r.validFrom, validTo: r.validTo });
      if (r.ok) { setCartCoupon({ code: r.code || cartCouponInput.trim(), name: r.couponName, discount: r.discountYuan, key: cartKey }); setCartCouponMsg(""); }
      else { setCartCoupon(null); setCartCouponMsg(couponRefusal(r.reason, r)); }
    },
    onError: () => setCartCouponMsg(tz("网络错误，请检查网络后重试")),
  });
  // payment options every product in the cart accepts
  const cartPaymentsAll = cartItems.length === 0 ? [] : cartItems[0]!.spec.payments.filter((p) => cartItems.every((l) => l.spec.payments.some((q) => q.id === p.id)));
  // ≥ ¥200 → USDT only (USDT 聚合收款 清单第 3、5 节): the cart says so before checkout
  const cartUsdtOnly = usdtOnlyFrom > 0 && cartTotal >= usdtOnlyFrom;
  const cartPayments = cartUsdtOnly ? cartPaymentsAll.filter((p) => p.methodKey === "usdt") : cartPaymentsAll;
  const cartSelectedPay = cartPayments.find((p) => p.id === cartPay) ?? cartPayments[0] ?? null;
  const setLineQty = (specId: number, quantity: number) => setCartLines((ls) => ls.map((l) => (l.specId === specId ? { ...l, quantity } : l)).filter((l) => l.quantity > 0));
  const addToCart = () => {
    if (!detail || !ful || maxQty <= 1) return;
    setCartLines((ls) => {
      const same = ls.find((l) => l.specId === detail.spec.id);
      if (same) return ls.map((l) => (l.specId === detail.spec.id ? { ...l, fulfillmentOptionId: ful.id, quantity: Math.min(maxQty, l.quantity + qtyEff) } : l));
      return [...ls, { specId: detail.spec.id, fulfillmentOptionId: ful.id, quantity: qtyEff }];
    });
    setNotice(t("cart.added", "已加入购物车，可以继续挑选，最后一起付款。"));
  };
  // after checkout the payment step opens on the first product's page (its payment options include the chosen one)
  const cartHandoff = useRef<null | { specId: number; payId: number; order: OrderT; quote: PayQuote; manualPay: boolean }>(null);
  useEffect(() => {
    const h = cartHandoff.current;
    if (!h || !detail || detail.spec.id !== h.specId) return;
    cartHandoff.current = null;
    setSelPay(h.payId);
    enterPayment(h.order, h.quote, h.manualPay);
  }, [detailSpecId, detail]); // eslint-disable-line react-hooks/exhaustive-deps
  const cartCheckoutMut = useMutation({
    mutationFn: async () => {
      const pay = cartSelectedPay;
      if (!pay || cartItems.length === 0) throw new Error("cart_not_ready");
      const first = cartItems[0]!;
      const quote = await api.getPaymentInfo({ kind: "membership", methodKey: pay.methodKey, specId: first.spec.id, payableYuan: cartTotal }) as PayQuote;
      const ts = await getTurnstileToken();
      if (ts.failed) return { pay, first, quote, r: null as null | Awaited<ReturnType<typeof api.createCart>>, failed: "turnstile_failed" };
      const r = await api.createCart({
        items: cartItems.map((l) => ({ specId: l.specId, fulfillmentOptionId: l.fulfillmentOptionId, quantity: l.quantity, fields: {} })),
        paymentOptionId: pay.id, email, emailConfirm, lookupPassword: password, lang, ...legalArgs,
        paymentProof: isQrPayKey(pay.methodKey) ? cartProof.trim() : undefined, pinnedRate: quote.rate, deviceCode: deviceCode(),
        mustReadAckSpecIds: cartItems.filter((l) => l.spec.mustReadAck === 1).map((l) => l.specId),
        couponCode: cartCouponLive?.code,
        ...(ts.token ? { turnstileToken: ts.token } : {}),
        ...(await ensureAttribution()),
      });
      return { pay, first, quote, r, failed: "" };
    },
    onSuccess: ({ pay, first, quote, r, failed }) => {
      if (failed || !r) { resetTurnstile(); setCartMsg(createOrderErrorMessage(failed || "turnstile_failed", null)); return; }
      const lead = r.orders.find((o) => o.id === r.leadOrderId);
      if (!r.ok && r.reason.startsWith("coupon_")) { const m = couponRefusal(r.reason, cartCouponInfo); setCartCoupon(null); setCartCouponMsg(m); setCartMsg(m); return; }
      if (!r.ok || !lead) { setCartMsg(createOrderErrorMessage(r.reason, null)); return; }
      setCartLines([]); setCartOpen(false); setCartMsg(""); setCartProof(""); setCartCoupon(null); setCartCouponInput(""); setCartCouponMsg("");
      if (r.payableYuan === 0) {
        // the coupon covered the whole cart: nothing to pay, it is already being handled
        setNotice(t("detail.zero_created", "订单已提交并开始自动办理，去查订单页看进度吧。"));
        setLkEmail(email); setLkPass(password);
        queryClient.invalidateQueries({ queryKey: ["storefront"] });
        return;
      }
      cartHandoff.current = { specId: first.spec.id, payId: pay.id, order: { ...(lead as unknown as OrderT), payableYuan: r.payableYuan, usdtAmount: r.usdtAmount }, quote, manualPay: isQrPayKey(pay.methodKey) || pay.methodKey === "usdt" };
      setSection("shop");
      setDetailSpecId(first.spec.id);
    },
    onError: () => setCartMsg(tz("网络错误，请检查网络后重试")),
  });
  const checkoutCart = () => {
    if (!EMAIL_RE.test(email.trim())) { setCartMsg(t("email.format_invalid", "邮箱格式不对，请检查后重试。")); return; }
    if (email.trim() !== emailConfirm.trim()) { setCartMsg(t("email.mismatch", "两次输入的邮箱不一致，请仔细核对后再提交。")); return; }
    if (password.length < 6) { setCartMsg(tz("请设置至少 6 位的查单密码。")); return; }
    if (!cartSelectedPay) { setCartMsg(tz("购物车里的商品没有共同的付款方式，请分开购买。")); return; }
    if (cartCoupon && !cartCouponLive) { setCartMsg(tz("购物车变了，请再点一次「使用」核对优惠券，或把券码清空。")); return; }
    if (isQrPayKey(cartSelectedPay.methodKey) && !cartProof.trim() && cartTotal > 0) { setCartMsg(t("pay.proof_required", "请先填写付款凭证，再提交订单。")); return; }
    if (!legalAck && settings["legal_consent_required"] !== "0") { setCartMsg(tz("请先阅读并勾选同意服务条款、退款与交付政策和隐私政策")); return; }
    setCartMsg("");
    cartCheckoutMut.mutate();
  };

  const previewMut = useMutation({
    mutationFn: () => api.previewCoupon({ specId: detail!.spec.id, code: couponInput.trim(), subtotalYuan: subtotal * qtyEff, email: email.trim() || undefined, deviceCode: deviceCode() }),
    onSuccess: (r) => {
      setCouponInfo({ minSpendYuan: r.minSpendYuan, validFrom: r.validFrom, validTo: r.validTo });
      if (r.ok) { setCouponApplied({ code: r.code || couponInput.trim(), name: r.couponName, discount: r.discountYuan }); setCouponMsg(""); }
      else setCouponMsg(couponRefusal(r.reason, r));
    },
    onError: () => setCouponMsg(tz("网络错误，请检查网络后重试")),
  });

  // Turnstile：Site Key 为空时整段跳过，下单走原有流程。
  const turnstileSiteKey = (settings["turnstile_site_key"] ?? "").trim();
  useEffect(() => {
    if (turnstileSiteKey) void loadTurnstileScript();
  }, [turnstileSiteKey]);
  const getTurnstileToken = async (): Promise<{ token?: string; failed: boolean }> => {
    if (!turnstileSiteKey) return { failed: false };
    try {
      const token = await executeTurnstile(turnstileSiteKey);
      return { token, failed: false };
    } catch (e) {
      resetTurnstile();
      // tell the server why (it never sees these failures otherwise); fire and forget
      const code = e instanceof Error ? e.message.replace(/^turnstile_failed:?/, "") : "";
      void api.reportTurnstileError({ code: code.slice(0, 40) || "unknown" }).catch(() => undefined);
      return { failed: true };
    }
  };

  // AI 客服 (2026-10-22, L5): entries show only while the feature is on (aiSupportStatus.enabled);
  // over the daily cap the panel shows the human contacts instead. openAi(question) sends a first question.
  const aiStatus = useQuery({
    queryKey: ["ai-support-status", lang, agentRef],
    queryFn: () => api.aiSupportStatus({ lang, agentRef: agentRef || undefined }),
    staleTime: 60_000,
  });
  const aiOn = aiStatus.data?.enabled === true;
  // 商品富文本 + 横幅 (phase5-rich-content.md): nothing here shows, or is even fetched, while the switches are off
  const storeBanners = useStoreBanners(settings["banners_enabled"] === "1", agentRef);
  const productRich = useProductRich(settings["rich_content_enabled"] === "1", detail?.spec.id ?? null);
  // #/p/<id> opens that product once, in every 店铺样式: a share link lands there (the server sent the person here), and so does every price on
  // 货名单 (modules/hmd_listing.ts), whether 商品分享 is on or not.
  // 轻量版单页小店: #/buy/<id> opens that product's checkout, #/orders the order lookup; leaving them goes back.
  // 查订单 needs no products: a single-page shop with none yet opened its 商城 shop page instead (2026-11-09). A product
  // that isn't there (taken down, or none yet) goes back to the single page, never to the 商城's shop page.
  const storeLoaded = !!store.data;
  useEffect(() => {
    if (!onLiteHome) return;
    const fromHash = () => {
      const hash = window.location.hash;
      const clearHash = () => window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
      if (hash === "#/orders") { clearHash(); setSection("orders"); return; }
      const id = Number(hash.match(/^#\/(?:buy|p)\/(\d{1,9})$/)?.[1] ?? 0);
      if (!id || !storeLoaded) return; // the products aren't here yet: this runs again when they are
      clearHash();
      if (allSpecs.some((x) => x.spec.id === id)) { setSection("shop"); setDetailSpecId(id); }
      else onLiteHome();
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, [onLiteHome, allSpecs, storeLoaded]); // eslint-disable-line react-hooks/exhaustive-deps
  // back on the shop's home with no product open (closed the product, or tapped 购物): the single page again
  const liteAway = useRef(false);
  useEffect(() => {
    if (!onLiteHome) return;
    if (section !== "shop" || detailSpecId != null) { liteAway.current = true; return; }
    if (liteAway.current) onLiteHome();
  }, [onLiteHome, section, detailSpecId]);
  const shareOn = settings["share_enabled"] === "1";
  useEffect(() => {
    if (allSpecs.length === 0) return;
    const openFromHash = () => {
      const id = Number(window.location.hash.match(/^#\/p\/(\d{1,9})$/)?.[1] ?? 0);
      if (!id) return;
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
      if (allSpecs.some((x) => x.spec.id === id)) { setSection("shop"); setDetailSpecId(id); }
    };
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, [allSpecs]);
  const richMustRead = productRich ? (lang === "en" ? productRich.mustReadEn : productRich.mustReadZh) : "";
  const richMustText = productRich ? (lang === "en" ? productRich.mustReadTextEn : productRich.mustReadTextZh) : "";
  const richIntro = productRich ? (lang === "en" ? productRich.introEn : productRich.introZh) : "";
  const homeCarousel = storeBanners.filter((b) => b.slot === "home_carousel");
  const openBanner = (b: StoreBanner) => {
    const id = Number(b.linkValue);
    if (b.linkType === "spec" && id) { setSection("shop"); setDetailSpecId(id); }
    else if (b.linkType === "brand" && id) { const first = brands.find((x) => x.id === id)?.specs[0]?.id; if (first) { setSection("shop"); setDetailSpecId(first); } }
    else if (b.linkType === "category" && id) { setSection("shop"); setDetailSpecId(null); setShopCategory(id); }
    else if (b.linkType === "search" && b.linkValue) { setSection("shop"); setDetailSpecId(null); setShopSearch(b.linkValue); window.scrollTo({ top: 0, behavior: "smooth" }); }
  };
  const [aiOpen, setAiOpen] = useState(false);
  const [aiSeed, setAiSeed] = useState("");
  const openAi = (question = "") => { setAiSeed(question); setAiOpen(true); };
  const aiTurnstileToken = async (): Promise<string> => { const r = await getTurnstileToken(); return r.token ?? ""; };

  const createMut = useMutation({
    mutationFn: async (opts: { confirmZeroPay: boolean; paymentProof?: string; pinnedRate?: string }) => {
      const ts = await getTurnstileToken();
      if (ts.failed) return { ok: false, reason: "turnstile_failed", order: null, delivered: false } as Awaited<ReturnType<typeof api.createOrder>>;
      return bundleApi.createOrder({
        specId: detail!.spec.id, fulfillmentOptionId: selFul!, paymentOptionId: selPay!,
        email, emailConfirm, lookupPassword: password, fields: fieldVals, mustReadAck: mustAck, lang, ...legalArgs,
        couponCode: couponApplied?.code, confirmZeroPay: opts.confirmZeroPay,
        paymentProof: opts.paymentProof, pinnedRate: opts.pinnedRate, deviceCode: deviceCode(),
        ...(ts.token ? { turnstileToken: ts.token } : {}),
        ...(cardAddOn ? { addOns: { cardOpen: { holderName: addOnHolder.trim(), idNumber: addOnIdNumber.trim(), phone: addOnPhone.trim(), firstTopupUsd: addOnTopupUsd, kycValues: {} } } } : {}),
        ...(await ensureAttribution()),
      });
    },
    onSuccess: (r) => {
      setShowZero(false);
      if (!r.ok && r.reason === "needs_zero_confirm") { setShowZero(true); return; }
      if (!r.ok && r.reason.startsWith("coupon_")) {
        const msg = couponRefusal(r.reason, couponInfo);
        setPayMsg(msg); setNotice(msg); setCouponMsg(msg); setCouponApplied(null); return;
      }
      if (!r.ok) {
        if (r.reason === "turnstile_failed") resetTurnstile();
        const message = createOrderErrorMessage(r.reason, ful);
        setPayMsg(message);
        setNotice(message);
        return;
      }
      const ord = r.order as unknown as OrderT;
      setSubmittedOrder(ord);
      setNotice(r.reason === "coupon_hold_review" ? t("orders.coupon_hold_notice", "本单优惠需要人工审核，正在审核中，审核通过后会继续办理，请稍等。") : r.reason === "zero_paid" ? t("detail.zero_created", "订单已提交并开始自动办理，去查订单页看进度吧。") : ["xunhu", "alipay_wap", "zpay", "zpay_alipay", "zpay_wxpay", "epay_alipay", "epay_wxpay", "bbpay", "stripe"].includes(ord.paymentMethod) ? t("detail.preorder_created", "预订单已创建，请在30分钟内完成支付，支付成功后自动发货。") : t("detail.order_created", "订单已提交，请按付款方式完成付款，确认后会自动办理。"));
      setLkEmail(email); setLkPass(password);
      queryClient.invalidateQueries({ queryKey: ["storefront"] });
    },
    onError: () => {
      const message = tz("网络错误，请检查网络后重试");
      setPayMsg(message);
      setNotice(message);
    },
  });

  const selectedPay = detail?.spec.payments.find((p) => p.id === selPay) ?? null;
  // ≥ ¥200 → USDT only: a hidden method cannot stay selected
  useEffect(() => {
    if (!usdtOnlyHere || !selectedPay || selectedPay.methodKey === "usdt") return;
    setSelPay(detail?.spec.payments.find((p) => p.methodKey === "usdt")?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usdtOnlyHere, selectedPay?.id]);
  // 只有人工支付宝还要填凭证；USDT 改成转账后系统自动检测到账，不用填交易哈希。
  const detailNeedsProof = isQrPayKey(selectedPay?.methodKey) && !scChoice;
  // 付款信息展示（地址、金额、网络）对人工支付宝和 USDT 都要拉报价并展示。
  const detailShowPayInfo = (isQrPayKey(selectedPay?.methodKey) || selectedPay?.methodKey === "usdt") && !scChoice;
  // the 收款码 block shows the WeChat code, receiver and proof wording when the 微信收款码 is chosen
  const qrWechat = selectedPay?.methodKey === "wechat";
  const qrOf = (q: PayQuote | null | undefined) => qrWechat
    ? { receiver: q?.wechatReceiver ?? "", note: q?.wechatNote ?? "", qrUrl: q?.wechatQrUrl ?? "", url: "" }
    : { receiver: q?.alipayReceiver ?? "", note: q?.alipayNote ?? "", qrUrl: q?.alipayQrUrl ?? "", url: q?.alipayUrl ?? "" };
  const qrAlt = qrWechat ? tz("微信收款码") : tz("支付宝收款码");
  const qrProofLabel = qrWechat ? tz("微信交易单号") : t("pay.proof_alipay_label", "商户订单号（JYM_B_开头）");
  const qrProofPlaceholder = qrWechat ? tz("粘贴交易单号") : t("pay.proof_alipay_placeholder", "付款完成后，把 JYM_B_ 开头的商户订单号填到这里，注意不是支付宝交易号");
  const qrProofHint = qrWechat ? tz("付款后在微信「我 › 服务 › 钱包 › 账单」点开这笔付款，复制「交易单号」填到这里") : t("pay.proof_alipay_placeholder", "付款完成后，把 JYM_B_ 开头的商户订单号填到这里，注意不是支付宝交易号");
  const detailNetworks = quoteNetworks(detailQuote);
  const selectedDetailNetwork = detailNetworks.find((network) => network.key === detailNetwork) ?? detailNetworks[0] ?? null;
  const gatewayMethod = pendingPaymentOrder?.paymentMethod ?? selectedPay?.methodKey ?? "";
  const hasZpayPayment = isEpayMethod(gatewayMethod);
  const payNetworks = quoteNetworks(payQuote);
  const selectedPayNetwork = payNetworks.find((network) => network.key === payNetwork) ?? payNetworks[0] ?? null;
  const cardNetworks = quoteNetworks(cardQuote);
  const selectedCardNetwork = cardNetworks.find((network) => network.key === cardNetwork) ?? cardNetworks[0] ?? null;
  const zpayOrderAmount = pendingPaymentOrder?.payableYuan ?? 0;
  // each gateway's fee comes from the shop settings (the rate createGatewayPayment charges); the numbers are only a fallback
  const feeRateOf = (method: string, fallback: number) => { const v = Number(settings[`fee_rate_${method}`]); return settings[`fee_rate_${method}`] !== undefined && Number.isFinite(v) && v >= 0 && v < 1 ? v : fallback; };
  const feePctText = (rate: number) => `${Math.round(rate * 10000) / 100}%`;
  const zpayFeeRate = gatewayMethod.startsWith("epay_") ? 0 : feeRateOf("zpay", 0.02);
  const xunhuFeeRate = feeRateOf("xunhu", 0.03);
  // BBpay（店主自己的 BBpay 商户，钱直接进店主的支付宝）在顾客这边就是支付宝跳转付款，和官方支付宝同一块界面
  const isBbpaySelected = selectedPay?.methodKey === "bbpay" && !scChoice;
  // Stripe（店主自己的 Stripe 账号）：和 BBpay 一样跳转付款、自动确认，用同一块界面，换标题和说明
  const isStripeSelected = selectedPay?.methodKey === "stripe" && !scChoice;
  const alipayWapFeeRate = isBbpaySelected ? feeRateOf("bbpay", 0) : isStripeSelected ? feeRateOf("stripe", 0) : feeRateOf("alipay_wap", 0.02);
  const zpayFeeYuan = Math.round(zpayOrderAmount * zpayFeeRate * 100) / 100;
  const zpayPayableYuan = Math.round(zpayOrderAmount * (1 + zpayFeeRate) * 100) / 100;
  // 官方支付宝（alipay_wap）：不走凭证，付款页点按钮调后端拿 payUrl 直接跳转
  const isAlipayWapSelected = (selectedPay?.methodKey === "alipay_wap" || isBbpaySelected || isStripeSelected) && !scChoice;
  // 虎皮椒微信支付（xunhu）：不走凭证，付款页点按钮调后端拿 payUrl 直接跳转
  const isXunhuSelected = selectedPay?.methodKey === "xunhu" && !scChoice;
  const isZpaySelected = isEpayMethod(selectedPay?.methodKey) && !scChoice;
  const isApiPaymentSelected = isAlipayWapSelected || isXunhuSelected || isZpaySelected;
  // 待支付订单是 API 自动支付的预订单：付款页只保留去支付按钮和超时提示，
  // 不显示手动提交凭证的表单，避免用户把凭证交到错误的订单上。
  const isPendingPayment = pendingPaymentOrder?.status === "待支付";
  const hideProofForm = isApiPaymentSelected || isPendingPayment;
  const xunhuOrderAmount = pendingPaymentOrder?.payableYuan ?? bundleEstimatedTotal;
  // 实付金额以后端返回为准；还没调后端时按后台设置的费率做同口径预览
  const xunhuFeePreviewYuan = Math.round(xunhuOrderAmount * xunhuFeeRate * 100) / 100;
  const xunhuPayablePreviewYuan = Math.round(xunhuOrderAmount * (1 + xunhuFeeRate) * 100) / 100;
  const xunhuPayableYuan = xunhuQuote?.payableYuan ?? xunhuPayablePreviewYuan;
  const xunhuFeeYuan = xunhuQuote?.feeYuan ?? xunhuFeePreviewYuan;
  const xunhuFeeRatePct = (() => {
    const base = xunhuQuote?.orderAmountYuan ?? xunhuOrderAmount;
    if (base > 0) return Math.round((xunhuFeeYuan / base) * 10000) / 100;
    return Math.round(xunhuFeeRate * 10000) / 100;
  })();
  const alipayWapOrderAmount = pendingPaymentOrder?.payableYuan ?? bundleEstimatedTotal;
  // 实付金额以后端返回为准；还没调后端时按后台设置的费率做同口径预览
  const alipayWapFeePreviewYuan = Math.round(alipayWapOrderAmount * alipayWapFeeRate * 100) / 100;
  const alipayWapPayablePreviewYuan = Math.round(alipayWapOrderAmount * (1 + alipayWapFeeRate) * 100) / 100;
  const alipayWapPayableYuan = alipayWapQuote?.payableYuan ?? alipayWapPayablePreviewYuan;
  const alipayWapFeeYuan = alipayWapQuote?.feeYuan ?? alipayWapFeePreviewYuan;

  // 下单页预览报价：选了人工支付宝 / USDT 就先拉付款信息展示，不建单
  useEffect(() => {
    if (checkoutStage !== "configure" || !detail || !selectedPay || !detailShowPayInfo) return;
    let cancelled = false;
    api.getPaymentInfo({ kind: "membership", methodKey: selectedPay.methodKey, specId: detail.spec.id, payableYuan: bundleEstimatedTotal })
      .then((q) => {
        if (cancelled) return;
        const quote = q as PayQuote;
        setDetailQuote(quote);
        setDetailNetwork((current) => {
          const nets = quoteNetworks(quote);
          return nets.some((n) => n.key === current) ? current : preferredNetworkKey(nets);
        });
      })
      .catch(() => { /* 预览报价失败不挡下单，提交时还会再拉一次 */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkoutStage, detailSpecId, selPay, bundleEstimatedTotal, detailShowPayInfo]);

  // 开卡/充值表单页预览报价：填表阶段就展示付款信息 + 凭证框，不建单
  useEffect(() => {
    if (section !== "card" || cardStage !== "form" || cardTab === "view") return;
    let cancelled = false;
    const request = cardTab === "apply"
      ? api.getPaymentInfo({ kind: "card_apply", methodKey: cardPayMethod, topupUsd: Number(topup) || 0 })
      : api.getPaymentInfo({ kind: "card_recharge", methodKey: cardPayMethod, rechargeCny: Number(reAmt) || 0 });
    request
      .then((q) => {
        if (cancelled) return;
        const quote = q as PayQuote;
        setCardQuote(quote);
        setCardNetwork((current) => {
          const nets = quoteNetworks(quote);
          return nets.some((n) => n.key === current) ? current : preferredNetworkKey(nets);
        });
      })
      .catch(() => { /* 预览报价失败不挡提交，提交时还会再拉一次 */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, cardStage, cardTab, cardPayMethod, topup, reAmt]);

  const prepareOrderMut = useMutation({
    mutationFn: async () => {
      if (!detail || !selectedPay || !ful || selFul == null || selPay == null) throw new Error("checkout_not_ready");
      const needsProof = isQrPayKey(selectedPay.methodKey);
      const manualPay = isQrPayKey(selectedPay.methodKey) || selectedPay.methodKey === "usdt";
      const proof = needsProof ? detailProof.trim() : "";
      const network = manualPay ? (selectedDetailNetwork?.key ?? detailNetwork) : "";
      const quote = detailQuote ?? (await api.getPaymentInfo({ kind: "membership", methodKey: selectedPay.methodKey, specId: detail.spec.id, payableYuan: bundleEstimatedTotal }) as PayQuote);
      const ts = await getTurnstileToken();
      if (ts.failed) {
        return { quote: quote as PayQuote, result: { ok: false, reason: "turnstile_failed", order: null, delivered: false } as Awaited<ReturnType<typeof api.createOrder>>, needsProof, manualPay };
      }
      if (qtyEff > 1) {
        // several of one item: a cart, paid once through its lead order for the whole amount
        const cart = await api.createCart({
          items: [{ specId: detail.spec.id, fulfillmentOptionId: selFul, quantity: qtyEff, fields: fieldVals }],
          paymentOptionId: selPay, email, emailConfirm, lookupPassword: password, lang, ...legalArgs,
          paymentProof: proof || undefined, pinnedRate: quote.rate, deviceCode: deviceCode(),
          mustReadAckSpecIds: mustAck ? [detail.spec.id] : [], couponCode: couponApplied?.code,
          ...(ts.token ? { turnstileToken: ts.token } : {}),
          ...(scChoice ? { selfCollect: scChoice } : {}),
          ...(await ensureAttribution()),
        });
        const lead = cart.orders.find((o) => o.id === cart.leadOrderId) ?? null;
        const result = { ok: cart.ok && !!lead, reason: cart.reason, order: lead ? { ...lead, payableYuan: cart.payableYuan, usdtAmount: cart.usdtAmount } : null, delivered: false } as Awaited<ReturnType<typeof api.createOrder>>;
        return { quote: quote as PayQuote, result, needsProof, manualPay };
      }
      const result = await bundleApi.createOrder({
        specId: detail.spec.id, fulfillmentOptionId: selFul, paymentOptionId: selPay,
        email, emailConfirm, lookupPassword: password, fields: fieldVals, mustReadAck: mustAck, lang, ...legalArgs,
        couponCode: couponApplied?.code, confirmZeroPay: false,
        paymentProof: proof || undefined,
        pinnedRate: quote.rate, deviceCode: deviceCode(),
        ...(ts.token ? { turnstileToken: ts.token } : {}),
        ...(cardAddOn ? { addOns: { cardOpen: { holderName: addOnHolder.trim(), idNumber: addOnIdNumber.trim(), phone: addOnPhone.trim(), firstTopupUsd: addOnTopupUsd, kycValues: {} } } } : {}),
        ...(scChoice ? { selfCollect: scChoice } : {}),
        ...(await ensureAttribution()),
      });
      return { quote: quote as PayQuote, result, needsProof, manualPay };
    },
    onSuccess: ({ quote, result, manualPay }) => {
      // 合作伙伴自有收款: the order is paid to the seller (QR code / USDT / the seller's own gateway)
      if (scChoice && result.ok && result.order) {
        storeOrderCredentials(result.order.id, email.trim(), password);
        setLkEmail(email.trim()); setLkPass(password);
        setScPay({ orderId: result.order.id, email: email.trim(), password });
        setCheckoutStage("payment");
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      if (!result.ok && result.reason === "needs_zero_confirm") { setShowZero(true); return; }
      if (!result.ok && result.reason === "payment_proof_required") {
        const message = t("pay.proof_required", "请先填写付款凭证，再提交订单。");
        setDetailProofMsg(message); setNotice(message); return;
      }
      if (!result.ok && result.reason.startsWith("coupon_")) {
        const message = couponRefusal(result.reason, couponInfo);
        setNotice(message); setCouponMsg(message); setCouponApplied(null); return;
      }
      if (!result.ok || !result.order) {
        if (result.reason === "turnstile_failed") resetTurnstile();
        setNotice(createOrderErrorMessage(result.reason, ful));
        return;
      }
      if (qtyEff > 1 && Number(result.order.payableYuan) === 0) {
        // the coupon covered several items in full: nothing to pay, already being handled
        setSubmittedOrder(result.order as unknown as OrderT);
        setNotice(t("detail.zero_created", "订单已提交并开始自动办理，去查订单页看进度吧。"));
        setLkEmail(email); setLkPass(password);
        queryClient.invalidateQueries({ queryKey: ["storefront"] });
        return;
      }
      enterPayment(result.order as unknown as OrderT, quote, manualPay);
    },
    onError: () => setNotice(tz("网络错误，请检查网络后重试")),
  });

  // 下单和付款同一个网络: the same checkout again from where the buyer is now (the old unpaid order is cancelled for time as usual)
  const reorderHere = () => {
    setPayIpRetry(false); setZpayMsg(""); setAlipayWapMsg(""); setXunhuMsg("");
    prepareOrderMut.mutate();
  };
  // The payment step for a just-created order (or a cart's lead order, carrying the cart total).
  const enterPayment = (order: OrderT, quote: PayQuote, manualPay: boolean) => {
      if (["xunhu", "alipay_wap", "zpay", "zpay_alipay", "zpay_wxpay", "epay_alipay", "epay_wxpay", "bbpay", "stripe"].includes(order.paymentMethod)) {
        setNotice(t("detail.preorder_created", "预订单已创建，请在30分钟内完成支付，支付成功后自动发货。"));
      }
      const credentials = { orderId: order.id, email: email.trim(), lookupPassword: password };
      storeOrderCredentials(credentials.orderId, credentials.email, credentials.lookupPassword);
      setPendingPaymentOrder(order);
      setXunhuQuote(null);
      setPaymentCredentials(credentials);
      setLkEmail(credentials.email); setLkPass(credentials.lookupPassword);
      setPayQuote(quote);
      if (manualPay) {
        // 人工支付宝的凭证已随建单提交；USDT 订单已建好，转账后系统自动检测到账。
        // 两种都直接进已提交状态，不用再到付款页传一次。
        setPayMsg(""); setSubmittedOrder(order); setCheckoutStage("payment");
        // USDT 聚合收款: the payment sheet opens right away (pick a network, the order's exact amount)
        if (usdtEngine && order.paymentMethod === "usdt") setUsdtSheet({ kind: "order", id: order.id, email: credentials.email, secret: credentials.lookupPassword });
      } else {
        // ZPay 等 API 支付：保持原流程，去付款页跳转收银台
        setPayNetwork(preferredNetworkKey(quoteNetworks(quote))); setPayProof(""); setPayMsg(""); setSubmittedOrder(null); setCheckoutStage("payment");
      }
      setPayIpRetry(false);
      setZpayMsg(""); setZpayPending(false);
      setAlipayWapMsg(""); setAlipayWapPending(false); setAlipayWapQuote(null);
      queryClient.invalidateQueries({ queryKey: ["storefront"] });
      window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const submitPaymentProofMut = useMutation({
    mutationFn: (credentials: { orderId: string; email: string; lookupPassword: string }) => api.submitPaymentProof({
      orderId: credentials.orderId,
      email: credentials.email,
      lookupPassword: credentials.lookupPassword,
      paymentProof: payProof.trim(),
      network: selectedPayNetwork?.key ?? payNetwork,
    }),
    onSuccess: (result, credentials) => {
      if (!result.ok) {
        setPayMsg(paymentProofErrorMessage(result.reason));
        return;
      }
      clearOrderCredentials(credentials.orderId);
      setPayMsg(tz("提交成功，等待核验"));
      setSubmittedOrder(pendingPaymentOrder);
      queryClient.invalidateQueries();
    },
    onError: () => setPayMsg(tz("网络错误，请检查网络后重试")),
  });

  const goToPay = async () => {
    if (!detail || !ful || selPay == null || !selectedPay) return;
    if (!EMAIL_RE.test(email.trim())) { setNotice(t("email.format_invalid", "邮箱格式不对，请检查后重试。")); return; }
    if (email.trim() !== emailConfirm.trim()) { setNotice(t("email.mismatch", "两次输入的邮箱不一致，请仔细核对后再提交。")); return; }
    if (password.length < 6) { setNotice(tz("请设置至少 6 位的查单密码。")); return; }
    for (const f of ful.requiredFields) if (f.required && !fieldVals[f.key]) { setNotice(tf("请填写「{0}」", f.label)); return; }
    if (detail?.spec.mustReadAck === 1 && !mustAck) { setNotice(tz("请先阅读购买须知，并勾选「我已阅读并同意」")); return; }
    if (!legalAck && settings["legal_consent_required"] !== "0") { setNotice(tz("请先阅读并勾选同意服务条款、退款与交付政策和隐私政策")); return; }
    if (cardAddOn) {
      if (!addOnHolder.trim()) { setNotice(tz("请填写持卡人姓名。")); return; }
      if (addOnIdNumber.trim().length < 4) { setNotice(tz("请填写至少 4 位证件号。")); return; }
      if (addOnPhone.trim().length < 5) { setNotice(tz("请填写至少 5 位手机号。")); return; }
      if (!Number.isFinite(addOnTopupUsd) || addOnTopupUsd < 5) { setNotice(tz("首充金额最低为 5 美元。")); return; }
    }
    if (bundleEstimatedTotal === 0 && couponApplied && qtyEff === 1) { setShowZero(true); return; }
    // 凭证前置：人工支付宝 / USDT 没填凭证就不建单，停在预览状态（优惠券抵满、0 元的多件单不用付款，也就不用凭证）
    if (detailNeedsProof && !detailProof.trim() && bundleEstimatedTotal > 0) {
      const message = t("pay.proof_required", "请先填写付款凭证，再提交订单。");
      setDetailProofMsg(message); setNotice(message); return;
    }
    setDetailProofMsg("");
    setNotice("");
    prepareOrderMut.mutate();
  };

  const submitFromPay = () => {
    const needsProof = isQrPayKey(selectedPay?.methodKey);
    if (needsProof && !payProof.trim()) { setPayMsg(t("pay.proof_required", "请先填写付款凭证，再提交订单。")); return; }
    const orderId = pendingPaymentOrder?.id ?? paymentCredentials?.orderId ?? "";
    if (!orderId) { setPayMsg(tz("下单信息已过期，请重新下单")); return; }
    const storedCredentials = readOrderCredentials(orderId);
    const fallbackCredentials = paymentCredentials?.orderId === orderId
      ? { email: paymentCredentials.email.trim(), lookupPassword: paymentCredentials.lookupPassword }
      : { email: email.trim(), lookupPassword: password };
    const credentials = storedCredentials ?? fallbackCredentials;
    if (!credentials.email || !credentials.lookupPassword) { setPayMsg(tz("下单信息已过期，请重新下单")); return; }
    submitPaymentProofMut.mutate({ orderId, ...credentials });
  };

  const startZpayPayment = async () => {
    const orderId = pendingPaymentOrder?.id ?? paymentCredentials?.orderId ?? "";
    if (!orderId) { setZpayMsg(tz("下单信息已过期，请重新下单")); return; }
    const storedCredentials = readOrderCredentials(orderId);
    const fallbackCredentials = paymentCredentials?.orderId === orderId
      ? { email: paymentCredentials.email.trim(), lookupPassword: paymentCredentials.lookupPassword }
      : { email: email.trim(), lookupPassword: password };
    const credentials = storedCredentials ?? fallbackCredentials;
    if (!credentials.email || !credentials.lookupPassword) { setZpayMsg(tz("下单信息已过期，请重新下单")); return; }
    setZpayPending(true);
    setZpayMsg("");
    try {
      const result = await zpayCreatePayment({ orderId, email: credentials.email, lookupPassword: credentials.lookupPassword, ...epayArgs(gatewayMethod) });
      if (result?.payUrl) {
        window.location.href = result.payUrl;
        return;
      }
      setPayIpRetry(!!result?.reason?.startsWith("pay_ip_mismatch"));
      setZpayMsg(result?.reason === "order_not_found" ? tz("订单不存在，请检查邮箱和查询密码") : gatewayReasonText(result?.reason) ?? tz("创建支付失败，请稍后重试"));
    } catch {
      setZpayMsg(tz("网络错误，请检查网络后重试"));
    }
    setZpayPending(false);
  };

  const startAlipayWapPayment = async () => {
    const orderId = pendingPaymentOrder?.id ?? paymentCredentials?.orderId ?? "";
    if (!orderId) { setAlipayWapMsg(tz("下单信息已过期，请重新下单")); return; }
    const storedCredentials = readOrderCredentials(orderId);
    const fallbackCredentials = paymentCredentials?.orderId === orderId
      ? { email: paymentCredentials.email.trim(), lookupPassword: paymentCredentials.lookupPassword }
      : { email: email.trim(), lookupPassword: password };
    const credentials = storedCredentials ?? fallbackCredentials;
    if (!credentials.email || !credentials.lookupPassword) { setAlipayWapMsg(tz("下单信息已过期，请重新下单")); return; }
    setAlipayWapPending(true);
    setAlipayWapMsg("");
    try {
      // 后端入参字段为 lookupPassword，前端保存的查单密码映射过去
      const result = await (isBbpaySelected ? bbpayCreatePayment : isStripeSelected ? stripeCreatePayment : alipayCreatePayment)({ orderId, email: credentials.email, lookupPassword: credentials.lookupPassword });
      const returnedPayable = alipayWapReturnedPayableYuan(result);
      if (returnedPayable != null) {
        setAlipayWapQuote({
          payableYuan: returnedPayable,
          feeYuan: typeof result.feeYuan === "number" && Number.isFinite(result.feeYuan) ? result.feeYuan : null,
          orderAmountYuan: typeof result.orderAmountYuan === "number" && Number.isFinite(result.orderAmountYuan) ? result.orderAmountYuan : null,
        });
      }
      if (result?.ok !== false && result?.payUrl) {
        window.location.href = result.payUrl;
        return;
      }
      setPayIpRetry(!!result?.reason?.startsWith("pay_ip_mismatch"));
      setAlipayWapMsg(result?.reason === "order_not_found" ? tz("订单不存在，请检查邮箱和查询密码") : gatewayReasonText(result?.reason) ?? tz("创建支付失败，请稍后重试"));
    } catch {
      setAlipayWapMsg(tz("网络错误，请检查网络后重试"));
    }
    setAlipayWapPending(false);
  };

  // 虎皮椒微信支付：调后端拿 payUrl 后直接跳转；虎皮椒的微信唤醒已关闭，
  // 跳转后看到的是付款码，需要截图保存再用微信扫码支付。
  const startXunhuPayment = async () => {
    const orderId = pendingPaymentOrder?.id ?? paymentCredentials?.orderId ?? "";
    if (!orderId) { setXunhuMsg(tz("下单信息已过期，请重新下单")); return; }
    const storedCredentials = readOrderCredentials(orderId);
    const fallbackCredentials = paymentCredentials?.orderId === orderId
      ? { email: paymentCredentials.email.trim(), lookupPassword: paymentCredentials.lookupPassword }
      : { email: email.trim(), lookupPassword: password };
    const credentials = storedCredentials ?? fallbackCredentials;
    if (!credentials.email || !credentials.lookupPassword) { setXunhuMsg(tz("下单信息已过期，请重新下单")); return; }
    setXunhuPending(true);
    setXunhuMsg("");
    try {
      // 后端入参字段为 lookupPassword，前端保存的查单密码映射过去
      const result = await xunhuCreatePayment({ orderId, email: credentials.email, lookupPassword: credentials.lookupPassword });
      const returnedPayable = xunhuReturnedPayableYuan(result);
      const returnedFee = xunhuReturnedFeeYuan(result);
      if (returnedPayable != null) {
        setXunhuQuote({
          payableYuan: returnedPayable,
          feeYuan: returnedFee,
          orderAmountYuan: typeof result.orderAmountYuan === "number" && Number.isFinite(result.orderAmountYuan) ? result.orderAmountYuan : null,
        });
      }
      if (result?.ok !== false && result?.payUrl) {
        window.location.href = result.payUrl;
        return;
      }
      setPayIpRetry(!!result?.reason?.startsWith("pay_ip_mismatch"));
      setXunhuMsg(result?.reason === "order_not_found" ? tz("订单不存在，请检查邮箱和查询密码") : gatewayReasonText(result?.reason) ?? tz("创建支付失败，请稍后重试"));
    } catch {
      setXunhuMsg(tz("网络错误，请检查网络后重试"));
    }
    setXunhuPending(false);
  };

  const lookupMut = useMutation({
    mutationFn: async () => {
      const [standardResult, gptResult] = await Promise.allSettled([
        api.lookupOrders({ email: lkEmail, lookupPassword: lkPass }),
        lookupGptSubscriptions({ email: lkEmail, lookupPassword: lkPass }),
      ]);
      const limited = [standardResult, gptResult].some((x) => x.status === "rejected" && (x.reason as { status?: number } | null)?.status === 429);
      return {
        standardOrders: standardResult.status === "fulfilled" ? standardResult.value.orders as unknown as OrderT[] : [],
        gptOrders: gptResult.status === "fulfilled" ? gptResult.value.orders : [],
        limited,
      };
    },
    onSuccess: (r) => {
      setLkLimited(r.limited);
      const orders = r.standardOrders;
      setFound(orders);
      setFoundGpt(r.gptOrders);
      setExpandedGptId(null);
      setBundleDetails({});
      void Promise.all(orders.filter((order) => !!order.bundleId).map(async (order) => {
        const bundleId = order.bundleId;
        if (!bundleId) return null;
        try {
          const bundle = await bundleApi.getBundleDetail({ bundleId, email: lkEmail, lookupPassword: lkPass });
          return bundle.ok && bundle.order ? { orderId: order.id, bundle: bundle as unknown as BundleDetailT } : null;
        } catch {
          return null;
        }
      })).then((rows) => {
        const next: Record<string, BundleDetailT> = {};
        for (const row of rows) if (row) next[row.orderId] = row.bundle;
        setBundleDetails(next);
      });
    },
  });

  // Back from a payment page (#/order/<id>): if the gateway's notice has not arrived yet,
  // ask once (official Alipay), then show the order. 2026-10-21.
  useEffect(() => {
    const id = window.location.hash.match(/^#\/order\/([A-Za-z0-9-]+)/)?.[1];
    if (!id) return;
    const cred = readOrderCredentials(id);
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    setSection("orders");
    if (!cred) return;
    setLkEmail(cred.email); setLkPass(cred.lookupPassword);
    void api.customerCheckPayment({ orderId: id, email: cred.email, lookupPassword: cred.lookupPassword })
      .catch(() => null)
      .finally(() => lookupMut.mutate());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // #/orders opens 查订单 (the Q站 page's 老顾客 button, 2026-11-03; the single-page shop has its own handler above)
  useEffect(() => {
    if (onLiteHome || window.location.hash !== "#/orders") return;
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    setSection("orders");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The card email's link (#/card/view) opens 查看我的卡. 2026-10-21.
  useEffect(() => {
    if (window.location.hash !== "#/card/view") return;
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    setSection("card"); setCardStage("form"); setCardTab("view");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submitLookupProof = async (kind: "standard" | "gpt", order: OrderT | GptSubscriptionLookupRow) => {
    const proof = (lookupProofInputs[order.id] ?? "").trim();
    if (!proof) {
      setLookupProofMessages((current) => ({ ...current, [order.id]: tz("请填写凭证") }));
      return;
    }
    setLookupProofSubmittingId(order.id);
    setLookupProofMessages((current) => ({ ...current, [order.id]: "" }));
    try {
      const result = kind === "standard"
        ? await api.submitPaymentProof({
            orderId: order.id,
            email: lkEmail,
            lookupPassword: lkPass,
            paymentProof: proof,
            network: order.paymentMethod === "usdt" ? "" : "",
          })
        : await submitGptPaymentProof({
            orderId: order.id,
            email: lkEmail,
            lookupPassword: lkPass,
            paymentMethod: gptLookupMethods[order.id] ?? (order.paymentMethod === "usdt" ? "usdt" : "alipay"),
            paymentProof: proof,
          });
      if (!result.ok) {
        setLookupProofMessages((current) => ({ ...current, [order.id]: paymentProofErrorMessage(result.reason) }));
        return;
      }
      setLookupProofMessages((current) => ({ ...current, [order.id]: tz("提交成功") }));
      await lookupMut.mutateAsync();
    } catch {
      setLookupProofMessages((current) => ({ ...current, [order.id]: tz("提交失败，请稍后重试") }));
    } finally {
      setLookupProofSubmittingId(null);
    }
  };

  // 查单页对待支付的 API 支付订单重新发起支付：调对应支付模块拿新的 payUrl 后跳转，
  // 支持用户关掉付款页后回来继续付。
  const startLookupPayment = async (order: OrderT) => {
    if (lookupPayPendingId) return;
    setLookupPayPendingId(order.id);
    setLookupPayMessages((current) => ({ ...current, [order.id]: "" }));
    try {
      const base = { orderId: order.id, email: lkEmail, lookupPassword: lkPass };
      const result = order.paymentMethod === "xunhu"
        ? await xunhuCreatePayment(base)
        : order.paymentMethod === "alipay_wap"
          ? await alipayCreatePayment(base)
          : order.paymentMethod === "bbpay"
            ? await bbpayCreatePayment(base)
            : order.paymentMethod === "stripe"
            ? await stripeCreatePayment(base)
            : await zpayCreatePayment({ ...base, ...epayArgs(order.paymentMethod) });
      if (result?.ok !== false && result?.payUrl) {
        window.location.href = result.payUrl;
        return;
      }
      setLookupPayMessages((current) => ({ ...current, [order.id]: result?.reason === "order_not_found" ? tz("订单不存在，请检查邮箱和查询密码") : gatewayReasonText(result?.reason) ?? tz("创建支付失败，请稍后重试") }));
    } catch {
      setLookupPayMessages((current) => ({ ...current, [order.id]: tz("网络错误，请检查网络后重试") }));
    }
    setLookupPayPendingId(null);
  };

  useEffect(() => {
    const hasActiveOrder = (found ?? []).some((order) => order.status === "已提交" || order.status === "已支付" || order.status === "待支付")
      || (foundGpt ?? []).some((order) => !["成功", "失败"].includes(gptCustomerStatus(order)));
    if (section !== "orders" || !hasActiveOrder || !lkEmail || !lkPass) return;
    const timer = window.setInterval(() => {
      if (!lookupMut.isPending) lookupMut.mutate();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [found, foundGpt, lkEmail, lkPass, lookupMut.isPending, section]);

  const applyCardMut = useMutation({
    mutationFn: async () => {
      // 2026-10-23: the same human check as orders (the server asks for it when a secret is set)
      const ts = await getTurnstileToken();
      if (ts.failed) return { ok: false, reason: TURNSTILE_CLIENT_FAILED, applicationId: null, dueYuan: 0, usdtAmount: null, status: "", minTopupUsd: "", platformKey: "" } as Awaited<ReturnType<typeof api.applyForCard>>;
      return api.applyForCard({
        holderName: holder, idNumber: idNum, phone, email: cardEmail, emailConfirm: cardEmailConfirm, firstTopupUsd: Number(topup), lang,
        paymentMethod: cardPayMethod, paymentName: cardPayMethod === "usdt" ? "USDT" : "支付宝",
        paymentProof: cardProof.trim(), pinnedRate: cardQuote?.rate, kycValues: kycVals,
        ...(ts.token ? { turnstileToken: ts.token } : {}),
        ...(await ensureAttribution()),
      });
    },
    onSuccess: (r) => {
      const refusal = r.ok ? null : applicationRefusalText(r.reason);
      if (r.ok && r.applicationId) {
        // USDT 聚合收款: with the new engine the payment sheet opens (the application's secret is the ID number)
        const usdt: UsdtSheetRef | undefined = usdtEngine && cardPayMethod === "usdt" ? { kind: "card_application", id: r.applicationId, email: cardEmail.trim(), secret: idNum.trim() } : undefined;
        if (usdt) setUsdtSheet(usdt);
        setCardSubmitted({ id: r.applicationId, kind: "apply", usdt }); setCardStage("payment"); setCardMsg(t("card.apply_ok", "申请已提交，付款确认后会自动开卡。开卡成功会发邮件通知你，完整卡信息在「查看我的卡」里看。")); window.scrollTo({ top: 0, behavior: "smooth" }); }
      else if (refusal) setCardPayMsg(refusal);
      else if (r.reason === "email_confirm_mismatch") setCardPayMsg(t("email.mismatch", "两次输入的邮箱不一致，请仔细核对后再提交。"));
      else if (r.reason.startsWith("below_min_open")) setCardPayMsg(t("card.below_min_open", "第一次充值低于起步金额 ${min}，请提高金额后再提交。").replace("{min}", r.minTopupUsd || String(openMinUsd)));
      else if (r.reason.startsWith("kyc_missing_") || r.reason.startsWith("kyc_invalid_")) setCardPayMsg(r.reason.replace(/^kyc_(missing|invalid)_[^:]+:\s*/, ""));
      else setCardPayMsg(tz("提交失败，请检查资料。"));
      queryClient.invalidateQueries({ queryKey: ["storefront"] });
    },
    onError: () => setCardPayMsg(tz("提交失败，请检查资料。")),
  });

  const rechargeMut = useMutation({
    mutationFn: async () => {
      const ts = await getTurnstileToken();
      if (ts.failed) return { ok: false, reason: TURNSTILE_CLIENT_FAILED, rechargeId: null, balanceUsd: "", dueYuan: 0, usdtAmount: null, status: "", minCny: 0, platformKey: "", tierLabel: "" } as Awaited<ReturnType<typeof api.rechargeCard>>;
      return api.rechargeCard({
        ...(reByNumber ? { cardNumber: reNum.trim() } : { holderName: reHolder.trim(), idNumber: reIdNum.trim(), last4: reLast4.trim() }),
        email: rechargeEmail, emailConfirm: rechargeEmailConfirm, amountCny: Number(reAmt), lang,
        paymentMethod: cardPayMethod, paymentName: cardPayMethod === "usdt" ? "USDT" : "支付宝",
        paymentProof: cardProof.trim(), pinnedRate: cardQuote?.rate,
        ...(ts.token ? { turnstileToken: ts.token } : {}),
        ...(await ensureAttribution()),
      });
    },
    onSuccess: (r) => {
      const refusal = r.ok ? null : applicationRefusalText(r.reason);
      if (r.ok && r.rechargeId) {
        // a recharge has no lookup secret: its unguessable number + email open the sheet (the server checks the email)
        const usdt: UsdtSheetRef | undefined = usdtEngine && cardPayMethod === "usdt" ? { kind: "card_recharge", id: r.rechargeId, email: rechargeEmail.trim(), secret: r.rechargeId } : undefined;
        if (usdt) setUsdtSheet(usdt);
        setCardSubmitted({ id: r.rechargeId, kind: "recharge", usdt }); setCardStage("payment"); setReMsg(t("card.recharge_ok", "充值申请已提交，付款确认后会到账。")); window.scrollTo({ top: 0, behavior: "smooth" }); }
      else if (refusal) setCardPayMsg(refusal);
      else if (r.reason === "email_confirm_mismatch") setCardPayMsg(t("email.mismatch", "两次输入的邮箱不一致，请仔细核对后再提交。"));
      else if (r.reason.startsWith("below_min_recharge")) setCardPayMsg(t("card.below_min_recharge", "充值金额低于本卡台起步金额 ¥{min}，请提高金额后再提交。").replace("{min}", String(r.minCny ?? rechargeMinCny)));
      else if (r.reason === "card_org_changed") { setCardPayMsg(t("card.mismatch", "卡组织已更换，请联系客服更换新卡")); setReMsg(t("card.mismatch", "卡组织已更换，请联系客服更换新卡")); }
      else if (r.reason.startsWith("not_found")) setCardPayMsg(tz("没找到这张卡，请核对持卡人姓名、证件号和卡号后四位。"));
      else if (r.reason.startsWith("too_many_attempts")) setCardPayMsg(tz("输错次数太多，请一小时后再试。"));
      else setCardPayMsg(tz("提交失败，请检查卡号和金额。"));
    },
    onError: () => setCardPayMsg(tz("提交失败，请检查卡号和金额。")),
  });

  const agentApplyMut = useMutation({
    mutationFn: async () => {
      const ts = await getTurnstileToken();
      if (ts.failed) return { ok: false, reason: TURNSTILE_CLIENT_FAILED, applicationId: "" };
      return agentApplicationApi.submitAgentApplication({ applicantName: agName.trim(), email: agEmail.trim(), emailConfirm: agEmailConfirm.trim(), contactType: "twitter", contact: agContact.trim(), channelText: agChannel.trim(), agreementAccepted: agAgree, thresholdAnswer: agThreshold, ...(ts.token ? { turnstileToken: ts.token } : {}) });
    },
    onSuccess: (r) => {
      const refusal = r.ok ? null : applicationRefusalText(r.reason);
      if (refusal) setAgMsg(refusal);
      else if (r.ok) { setAgMsg(t("agent.apply_success", "申请已提交，我们会认真审核。审核需要一些时间，通过后会发邮件通知你，请留意邮箱，不用重复提交。")); setAgName(""); setAgEmail(""); setAgEmailConfirm(""); setAgContact(""); setAgChannel(""); setAgAgree(false); setAgThreshold(""); }
      else if (r.reason === "duplicate_pending") setAgMsg(t("agent.apply_duplicate", "这个邮箱已经有一份正在审核的申请了，请先等审核结果，不用重复提交。审核结果会发邮件通知你。"));
      else if (r.reason === "email_confirm_mismatch") setAgMsg(t("email.mismatch", "两次输入的邮箱不一致，请仔细核对后再提交。"));
      else if (r.reason === "agreement_required") setAgMsg(t("agent.apply_agreement_required", "请先看完上面的说明，勾选后再提交申请。"));
      else setAgMsg(t("agent.apply_failed", "提交没有成功，请把必填的内容填完整后再试一次。"));
    },
    onError: () => setAgMsg(t("agent.apply_failed", "提交没有成功，请把必填的内容填完整后再试一次。")),
  });

  const agentLoginMut = useMutation({
    mutationFn: (key: string) => api.agentPortalLogin({ secretKey: key.trim() }),
    onSuccess: (r, key) => {
      if (r.ok && r.agent) { sessionStorage.setItem("sa-agent-key", key.trim()); setAgPortal(r.agent as AgentPortalData); setAgPortalMsg(""); setAgentTab("report"); setAgPrices([]); setAgGptPrices([]); setAgPriceInputs({}); setAgGptPriceInputs({}); setAgPriceMsg({}); setAgGptPriceMsg({}); setAgSettlements(null); setAgSettlementMsg(""); setSelectedAgSettlementId(null); setAgPayoutMethod(""); setAgPayoutAccount(""); }
      else if (r.reason === "rate_limited") { sessionStorage.removeItem("sa-agent-key"); setAgPortal(null); setAgPortalMsg(t("agent.portal_rate_limited", "尝试次数有点多，请稍等一会儿再试。")); }
      else if ((r.reason ?? "").startsWith("key_login_closed")) { sessionStorage.removeItem("sa-agent-key"); setAgPortal(null); setKeyLogin((current) => ({ ...current, open: false })); setAgPortalMsg(tz("密钥登录已经停用，请到合作伙伴登录页用邮箱 + 密码 + 验证器登录。")); }
      else { sessionStorage.removeItem("sa-agent-key"); setAgPortal(null); setAgPortalMsg(t("agent.portal_error", "密钥不正确，请核对后再试。")); }
    },
    onError: () => setAgPortalMsg(t("agent.portal_error", "密钥不正确，请核对后再试。")),
  });

  useEffect(() => {
    if (section === "me" && showAgent && agentView === "portal" && !agPortal) {
      const saved = sessionStorage.getItem("sa-agent-key") ?? "";
      if (saved && saved.length >= 4 && !agentLoginMut.isPending) agentLoginMut.mutate(saved);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, showAgent, agentView]);
  // 2026-10-23: ask once the partner center is open whether web key login still works (and until when)
  useEffect(() => {
    if (section !== "me" || !showAgent) return;
    let alive = true;
    void authKeyLoginInfo().then((info) => { if (alive) setKeyLogin(info); });
    return () => { alive = false; };
  }, [section, showAgent]);
  // 后台改版 L2：从合作伙伴登录页（#/partner）回来时直接打开「合作中心」对应的那一栏
  useEffect(() => {
    let open = "";
    try { open = window.sessionStorage.getItem("sa-partner-open") ?? ""; window.sessionStorage.removeItem("sa-partner-open"); } catch { /* 隐私模式 */ }
    if (open !== "agent" && open !== "wholesale") return;
    setSection("me"); setShowAgent(true);
    // logged in with password + authenticator: no key, the session cookie stands in for it
    if (open === "wholesale") { if (!wsKey) { try { window.localStorage.setItem("wholesaler-key", PARTNER_SESSION); } catch { /* 隐私模式 */ } setWsKey(PARTNER_SESSION); void wsLoginWithKey(PARTNER_SESSION); } setCoopTab("wholesale"); if (wsContact === null) void loadWsContact(); }
    else { setCoopTab("agent"); setAgentView("portal"); if (!sessionStorage.getItem("sa-agent-key")) agentLoginMut.mutate(PARTNER_SESSION); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const agentIncomeTotals = useMemo(() => {
    const orders = agPortal?.orders ?? [];
    const commission = orders.reduce((sum, order) => sum + (Number(order.commission) || 0), 0);
    const markup = orders.reduce((sum, order) => sum + (order.markup == null ? 0 : (Number(order.markup) || 0)), 0);
    return { commission, markup, total: commission + markup };
  }, [agPortal]);

  const reloadAgentPortal = async () => {
    const key = sessionStorage.getItem("sa-agent-key")?.trim() ?? "";
    if (!key) return;
    try {
      const r = await api.agentPortalLogin({ secretKey: key });
      if (r.ok && r.agent) setAgPortal(r.agent as AgentPortalData);
    } catch { /* 刷新失败时保留当前数据 */ }
  };

  const agentOrderReasonText = (reason: string) => {
    if (reason === "too_recent") return tz("订单还不满 1 小时，暂时不能取消");
    if (reason === "not_cancellable") return tz("这笔订单现在不能取消");
    if (reason === "already_modified") return tz("凭证已经改过一次了，不能再改");
    if (reason === "already_delivered") return tz("订单已交付，凭证不能再改");
    if (reason === "not_editable") return tz("这笔订单的凭证不能再改");
    if (reason === "invalid_key") return tz("登录已过期，请重新登录");
    if (reason === "not_found" || reason === "not_owner") return tz("找不到这笔订单");
    return tz("操作没有成功，请稍后再试");
  };

  const handleAgentCancelOrder = async (order: AgentPortalData["orders"][number]) => {
    const okey = `${order.stream}:${order.id}`;
    const secretKey = sessionStorage.getItem("sa-agent-key")?.trim() ?? "";
    if (!secretKey || agOrderBusyKey) return;
    setAgOrderBusyKey(okey);
    try {
      const r = await api.agentCancelOrder({ secretKey, orderId: order.id, kind: agentKindOf(order.stream) });
      if (r.ok) {
        setAgCancelConfirmKey(null);
        setAgOrderMsg((current) => ({ ...current, [okey]: { text: tz("订单已取消"), ok: true } }));
        await reloadAgentPortal();
      } else {
        setAgCancelConfirmKey(null);
        setAgOrderMsg((current) => ({ ...current, [okey]: { text: agentOrderReasonText(r.reason), ok: false } }));
      }
    } catch {
      setAgOrderMsg((current) => ({ ...current, [okey]: { text: tz("操作没有成功，请稍后再试"), ok: false } }));
    } finally {
      setAgOrderBusyKey(null);
    }
  };

  const handleAgentSaveProof = async (order: AgentPortalData["orders"][number]) => {
    const okey = `${order.stream}:${order.id}`;
    const secretKey = sessionStorage.getItem("sa-agent-key")?.trim() ?? "";
    if (!secretKey || agOrderBusyKey) return;
    const proof = agProofInput.trim();
    if (!proof) {
      setAgOrderMsg((current) => ({ ...current, [okey]: { text: tz("先填上新的凭证内容"), ok: false } }));
      return;
    }
    setAgOrderBusyKey(okey);
    try {
      const r = await api.agentUpdateProof({ secretKey, orderId: order.id, kind: agentKindOf(order.stream), proof });
      if (r.ok) {
        setAgProofEditKey(null);
        setAgProofInput("");
        setAgOrderMsg((current) => ({ ...current, [okey]: { text: tz("凭证已更新"), ok: true } }));
        await reloadAgentPortal();
      } else {
        setAgOrderMsg((current) => ({ ...current, [okey]: { text: agentOrderReasonText(r.reason), ok: false } }));
        if (r.reason === "already_modified") await reloadAgentPortal();
      }
    } catch {
      setAgOrderMsg((current) => ({ ...current, [okey]: { text: tz("操作没有成功，请稍后再试"), ok: false } }));
    } finally {
      setAgOrderBusyKey(null);
    }
  };

  const loadAgentPrices = async () => {
    const secretKey = sessionStorage.getItem("sa-agent-key")?.trim() ?? "";
    if (agPricesLoading) return;
    if (!secretKey) {
      setAgPriceMsg({ 0: tz("登录已过期，请重新登录") });
      return;
    }
    setAgPricesLoading(true);
    setAgPriceMsg({});
    try {
      const result = await agentPricingApi.agentListMyPrices({ secretKey });
      if (!result.ok) {
        setAgPriceMsg({ 0: result.reason === "invalid_key" ? tz("登录已过期，请重新登录") : result.reason });
        return;
      }
      setAgPrices(result.prices);
      setAgPriceInputs(Object.fromEntries(result.prices.map((row) => [row.specId, row.customPriceYuan == null ? "" : String(row.customPriceYuan)])));
    } catch {
      setAgPriceMsg({ 0: tz("商品定价加载失败，请稍后再试。") });
    } finally {
      setAgPricesLoading(false);
    }
  };

  // 合作结算确认：结算单列表 + 结算方式由 agentListMySettlements 一次取回。
  const agSettlementPhase = (s: AgentSettlementConfirmRow): "pending" | "confirmed" | "paid" => {
    if (s.status === "paid" || s.paidAt != null) return "paid";
    if (s.status === "confirmed" || s.confirmedAt != null) return "confirmed";
    return "pending";
  };
  const agSettlementPhaseLabel = (phase: "pending" | "confirmed" | "paid"): string => phase === "paid" ? tz("已结算") : phase === "confirmed" ? tz("已确认") : tz("待确认");

  const loadAgentSettlements = async () => {
    const secretKey = sessionStorage.getItem("sa-agent-key")?.trim() ?? "";
    if (agSettlementLoading) return;
    if (!secretKey) {
      setAgSettlementMsg(tz("登录已过期，请重新登录"));
      return;
    }
    setAgSettlementLoading(true);
    setAgSettlementMsg("");
    try {
      const result = await agentSettlementApi.agentListMySettlements({ secretKey });
      if (!result.ok) {
        setAgSettlementMsg(result.reason === "invalid_key" ? tz("登录已过期，请重新登录") : (result.reason || tz("结算单加载失败，请稍后再试。")));
        return;
      }
      setAgSettlements({ settlements: result.settlements ?? [], methods: result.methods ?? [] });
    } catch {
      setAgSettlementMsg(tz("结算单加载失败，请稍后再试。"));
    } finally {
      setAgSettlementLoading(false);
    }
  };

  const openAgentSettlement = (s: AgentSettlementConfirmRow) => {
    setSelectedAgSettlementId(s.id);
    setAgPayoutMethod("");
    setAgPayoutAccount("");
    setAgSettlementMsg("");
  };

  const confirmAgentSettlement = async (s: AgentSettlementConfirmRow) => {
    const secretKey = sessionStorage.getItem("sa-agent-key")?.trim() ?? "";
    if (!secretKey) { setAgSettlementMsg(tz("登录已过期，请重新登录")); return; }
    if (!agPayoutMethod.trim()) { setAgSettlementMsg(tz("请先选择结算方式")); return; }
    if (!agPayoutAccount.trim()) { setAgSettlementMsg(tz("请填写收款账户")); return; }
    if (agConfirming) return;
    setAgConfirming(true);
    setAgSettlementMsg("");
    try {
      const result = await agentSettlementApi.agentConfirmSettlement({ secretKey, settlementId: s.id, payoutMethod: agPayoutMethod.trim(), payoutAccount: agPayoutAccount.trim() });
      if (!result.ok) {
        setAgSettlementMsg(result.reason === "invalid_key" ? tz("登录已过期，请重新登录") : (result.reason || tz("确认失败，请稍后再试。")));
        return;
      }
      setAgSettlementMsg(tz("结算单已确认"));
      setSelectedAgSettlementId(null);
      setAgPayoutMethod("");
      setAgPayoutAccount("");
      await loadAgentSettlements();
    } catch {
      setAgSettlementMsg(tz("确认失败，请稍后再试。"));
    } finally {
      setAgConfirming(false);
    }
  };

  const saveAgentPrice = async (row: AgentPriceRow, restore = false) => {
    const secretKey = sessionStorage.getItem("sa-agent-key") ?? "";
    if (!secretKey || agSavingSpec != null) return;
    const raw = restore ? "" : (agPriceInputs[row.specId] ?? "").trim();
    const customPriceYuan = raw === "" ? null : Number(raw);
    const minPriceYuan = agentPriceFloor(row);
    if (customPriceYuan != null && (!Number.isFinite(customPriceYuan) || customPriceYuan < minPriceYuan)) {
      setAgPriceMsg((current) => ({ ...current, [row.specId]: tf("合作价不能低于最低售价 ¥{0}", minPriceYuan) }));
      return;
    }
    setAgSavingSpec(row.specId);
    setAgPriceMsg((current) => ({ ...current, [row.specId]: "" }));
    try {
      const result = await agentPricingApi.agentSaveMyPrice({ secretKey, specId: row.specId, customPriceYuan });
      if (!result.ok) {
        const message = result.reason === "invalid_key" ? tz("登录已过期，请重新登录") : result.reason.startsWith("price_too_low") || result.reason.startsWith("price_below_parent") ? tf("合作价不能低于最低售价 ¥{0}", minPriceYuan) : result.reason;
        setAgPriceMsg((current) => ({ ...current, [row.specId]: message }));
        return;
      }
      await loadAgentPrices();
      setAgPriceMsg((current) => ({ ...current, [row.specId]: customPriceYuan == null ? tz("保存成功，已恢复默认价格") : tz("保存成功，新价格已生效") }));
      void queryClient.invalidateQueries({ queryKey: ["storefront"] });
    } catch {
      setAgPriceMsg((current) => ({ ...current, [row.specId]: tz("保存失败，请稍后再试。") }));
    } finally {
      setAgSavingSpec(null);
    }
  };

  const loadAgentGptPrices = async () => {
    const secretKey = sessionStorage.getItem("sa-agent-key")?.trim() ?? "";
    if (agGptPricesLoading) return;
    if (!secretKey) {
      setAgGptPriceMsg({ form: tz("登录已过期，请重新登录") });
      return;
    }
    setAgGptPricesLoading(true);
    setAgGptPriceMsg({});
    try {
      const result = await agentPricingApi.agentListMyGptPrices({ secretKey });
      if (!result.ok) {
        setAgGptPriceMsg({ form: result.reason === "invalid_key" ? tz("登录已过期，请重新登录") : result.reason });
        return;
      }
      if (result.reason === "gpt_moved_to_shop") setAgGptPriceMsg({ moved: "1" });
      const prices = visibleAgentGptPrices(result.prices);
      setAgGptPrices(prices);
      setAgGptPriceInputs(Object.fromEntries(prices.map((row) => [row.planId, row.customPriceYuan == null ? "" : String(row.customPriceYuan)])));
    } catch {
      setAgGptPriceMsg({ form: tz("GPT 定价加载失败，请稍后再试。") });
    } finally {
      setAgGptPricesLoading(false);
    }
  };

  const saveAgentGptPrice = async (row: AgentGptPriceRow, restore = false) => {
    const secretKey = sessionStorage.getItem("sa-agent-key")?.trim() ?? "";
    if (agSavingGptPlanLock.current != null) return;
    if (!secretKey) {
      setAgGptPriceMsg((current) => ({ ...current, [row.planId]: tz("保存失败：登录已过期，请重新登录。") }));
      return;
    }
    const raw = restore ? "" : (agGptPriceInputs[row.planId] ?? "").trim();
    const customPriceYuan = raw === "" ? null : Number(raw);
    const minPriceYuan = agentPriceFloor(row);
    if (customPriceYuan != null && (!Number.isFinite(customPriceYuan) || customPriceYuan < minPriceYuan)) {
      setAgGptPriceMsg((current) => ({ ...current, [row.planId]: tf("保存失败：合作价不能低于最低售价 ¥{0}", minPriceYuan) }));
      return;
    }
    agSavingGptPlanLock.current = row.planId;
    setAgSavingGptPlan(row.planId);
    setAgGptPriceMsg((current) => ({ ...current, [row.planId]: "" }));
    try {
      const result = await agentPricingApi.agentSaveMyGptPrice({ secretKey, planId: row.planId, customPriceYuan });
      if (!result.ok) {
        const reason = result.reason === "invalid_key"
          ? tz("登录已过期，请重新登录。")
          : result.reason.startsWith("price_too_low") || result.reason.startsWith("price_below_parent")
            ? tf("合作价不能低于最低售价 ¥{0}。", minPriceYuan)
            : result.reason || tz("后端没有返回具体原因。");
        setAgGptPriceMsg((current) => ({ ...current, [row.planId]: tf("保存失败：{0}", reason) }));
        return;
      }
      await loadAgentGptPrices();
      setAgGptPriceMsg((current) => ({ ...current, [row.planId]: customPriceYuan == null ? tz("保存成功，已恢复默认价格。") : tz("保存成功，新价格已生效。") }));
      void queryClient.invalidateQueries({ queryKey: ["storefront"] });
    } catch {
      setAgGptPriceMsg((current) => ({ ...current, [row.planId]: tz("保存失败：网络连接或服务暂时不可用，请稍后再试。") }));
    } finally {
      agSavingGptPlanLock.current = null;
      setAgSavingGptPlan(null);
    }
  };

  const loadAgentChildren = async (): Promise<boolean> => {
    const secretKey = sessionStorage.getItem("sa-agent-key")?.trim() ?? "";
    if (!secretKey) {
      setAgChildMessageTone("error");
      setAgChildMsg(tz("登录已过期，请重新登录。"));
      return false;
    }
    try {
      const result = await agentPricingApi.agentListChildren({ secretKey });
      if (result.ok) {
        setAgChildren(result.children);
        setAgChildMax(result.parentMaxSharePct);
        setAgChildMsg("");
        setAgChildMessageTone(null);
        return true;
      }
      setAgChildMessageTone("error");
      setAgChildMsg(result.reason === "secondary_has_no_children" ? tz("二级合作伙伴没有下级管理权限。") : result.reason === "invalid_key" ? tz("登录已过期，请重新登录。") : tf("下级列表加载失败：{0}", result.reason || tz("后端没有返回具体原因。")));
      return false;
    } catch {
      setAgChildMessageTone("error");
      setAgChildMsg(tz("下级列表加载失败：网络连接或服务暂时不可用。"));
      return false;
    }
  };

  const childShareFailureMessage = (reason: string, fallbackMax: number) => {
    if (reason === "weekly_limit") return tz("设置失败：本周已经修改过一次，下周才能再改。");
    if (reason === "invalid_key") return tz("设置失败：登录已过期，请重新登录。");
    if (reason === "child_not_found") return tz("设置失败：没有找到这个二级合作伙伴，请刷新列表后再试。");
    if (reason.startsWith("share_exceeds_parent:")) {
      const parsedMax = Number(reason.split(":")[1]);
      const max = Number.isFinite(parsedMax) ? parsedMax : fallbackMax;
      return tf("设置失败：二级合作伙伴的分成不能超过你自己的分成比例 {0}%。", max);
    }
    return tf("设置失败：{0}", reason || tz("后端没有返回具体原因。"));
  };

  const saveAgentChildShare = async (child: AgentChild) => {
    if (agSavingChildId != null) return;
    const input = document.getElementById(`share-${child.id}`) as HTMLInputElement | null;
    const sharePct = Number(input?.value ?? "");
    if (!Number.isFinite(sharePct) || sharePct < 0) {
      setAgChildMessageTone("error");
      setAgChildMsg(tz("设置失败：请输入不小于 0 的分成比例。"));
      return;
    }
    const secretKey = sessionStorage.getItem("sa-agent-key")?.trim() ?? "";
    if (!secretKey) {
      setAgChildMessageTone("error");
      setAgChildMsg(tz("设置失败：登录已过期，请重新登录。"));
      return;
    }
    setAgSavingChildId(child.id);
    setAgChildMsg("");
    setAgChildMessageTone(null);
    try {
      const result = await agentPricingApi.agentSetChildShare({ secretKey, childId: child.id, sharePct });
      if (!result.ok) {
        setAgChildMessageTone("error");
        setAgChildMsg(tf("{0}：{1}", child.name, childShareFailureMessage(result.reason, agChildMax)));
        return;
      }
      await loadAgentChildren();
      setAgChildMessageTone("success");
      setAgChildMsg(tf("{0}：分成保存成功，本周不能再次修改。", child.name));
    } catch {
      setAgChildMessageTone("error");
      setAgChildMsg(tf("{0}：设置失败，网络连接或服务暂时不可用。", child.name));
    } finally {
      setAgSavingChildId(null);
    }
  };

  const copyAgentChildLink = async (child: AgentChild) => {
    const link = agentChildStoreLink(child);
    try {
      await navigator.clipboard.writeText(link);
      setAgCopiedChildId(child.id);
    } catch {
      setAgChildMessageTone("error");
      setAgChildMsg(tz("复制失败，请长按店铺链接手动复制。"));
    }
  };

  // 二级的登录邮箱（2026-10-23）：二级用它在合作伙伴登录页登录
  const childEmailFailureMessage = (reason: string) => {
    if (reason.startsWith("email_required")) return tz("请填写登录邮箱。");
    if (reason.startsWith("email_invalid")) return tz("登录邮箱格式不对，请检查一下。");
    if (reason.startsWith("email_taken")) return tz("这个邮箱已经被别的合作伙伴用了，请换一个。");
    if (reason.startsWith("email_locked")) return tz("这个下级已经设好登录密码，邮箱不能再由你改；要改请联系平台运营。");
    if (reason === "not_your_child") return tz("没有找到这个二级合作伙伴，请刷新列表后再试。");
    if (reason === "invalid_key") return tz("登录已过期，请重新登录。");
    return reason || tz("后端没有返回具体原因。");
  };

  const saveAgentChildEmail = async (child: AgentChild) => {
    if (agSavingChildEmailId != null) return;
    const email = (agChildEmailDrafts[child.id] ?? child.email).trim();
    const secretKey = sessionStorage.getItem("sa-agent-key")?.trim() ?? "";
    if (!secretKey) {
      setAgChildMessageTone("error");
      setAgChildMsg(tz("保存失败：登录已过期，请重新登录。"));
      return;
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      setAgChildMessageTone("error");
      setAgChildMsg(tf("{0}：{1}", child.name, tz("登录邮箱格式不对，请检查一下。")));
      return;
    }
    setAgSavingChildEmailId(child.id);
    setAgChildMsg("");
    setAgChildMessageTone(null);
    try {
      const result = await agentPricingApi.agentSetChildEmail({ secretKey, childId: child.id, email });
      if (!result.ok) {
        setAgChildMessageTone("error");
        setAgChildMsg(tf("{0}：{1}", child.name, childEmailFailureMessage(result.reason)));
        return;
      }
      setAgChildEmailDrafts((current) => { const next = { ...current }; delete next[child.id]; return next; });
      await loadAgentChildren();
      setAgChildMessageTone("success");
      setAgChildMsg(tf("{0}：登录邮箱已保存。TA 第一次登录时密码填你给的密钥，再按提示设新密码。", child.name));
    } catch {
      setAgChildMessageTone("error");
      setAgChildMsg(tf("{0}：保存失败，网络连接或服务暂时不可用。", child.name));
    } finally {
      setAgSavingChildEmailId(null);
    }
  };

  const createAgentChild = async () => {
    if (agCreatingChildLock.current) return;
    const secretKey = sessionStorage.getItem("sa-agent-key")?.trim() ?? "";
    const name = agChildName.trim();
    const contact = agChildContact.trim();
    const email = agChildEmail.trim();
    setAgChildSecret("");
    if (!secretKey) {
      setAgChildMessageTone("error");
      setAgChildMsg(tz("创建失败：登录已过期，请重新登录。"));
      return;
    }
    if (!name || !contact || !email) {
      setAgChildMessageTone("error");
      setAgChildMsg(tz("创建失败：请填写名字、联系方式和登录邮箱。"));
      return;
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      setAgChildMessageTone("error");
      setAgChildMsg(tz("创建失败：登录邮箱格式不对，请检查一下。"));
      return;
    }
    agCreatingChildLock.current = true;
    setAgCreatingChild(true);
    setAgChildMsg("");
    setAgChildMessageTone(null);
    try {
      const result = await agentPricingApi.agentCreateChild({ secretKey, name, contact, email });
      if (!result.ok) {
        const reason = result.reason === "secondary_cannot_create_child"
          ? tz("二级合作伙伴不能创建下级。")
          : result.reason === "invalid_key"
            ? tz("登录已过期，请重新登录。")
            : result.reason === "no_code_available"
              ? tz("暂时没有可用的合作伙伴编号，请联系管理员。")
              : childEmailFailureMessage(result.reason);
        setAgChildMessageTone("error");
        setAgChildMsg(tf("创建失败：{0}", reason));
        return;
      }
      const oneTimeKey = result.plainKey?.trim() || result.reason.trim();
      setAgChildSecret(oneTimeKey);
      setAgChildName("");
      setAgChildContact("");
      setAgChildEmail("");
      const refreshed = await loadAgentChildren();
      if (refreshed) {
        setAgChildMessageTone("success");
        setAgChildMsg(tz("二级合作伙伴已创建，列表已刷新。请立即保存下面的密钥。"));
      } else {
        setAgChildMessageTone("error");
        setAgChildMsg(tz("二级合作伙伴已创建，但列表刷新失败。请保存密钥后重新打开此页面。"));
      }
    } catch {
      setAgChildMessageTone("error");
      setAgChildMsg(tz("创建失败：网络连接或服务暂时不可用，请稍后再试。"));
    } finally {
      agCreatingChildLock.current = false;
      setAgCreatingChild(false);
    }
  };

  const loadAgentBranding = async () => {
    const secretKey = sessionStorage.getItem("sa-agent-key") ?? "";
    if (!secretKey) return;
    const result = await agentPricingApi.agentGetBranding({ secretKey });
    if (result.ok && result.branding) { setAgBrand({ ...result.branding, theme: normalizeThemeId(result.branding.theme) }); setAgBrandMsg(result.canEdit ? "" : tz("品牌由你的一级合作伙伴统一管理。")); }
    else setAgBrandMsg(tz("品牌设置加载失败。"));
  };

  const loadAgentProducts = async () => {
    const secretKey = sessionStorage.getItem("sa-agent-key") ?? "";
    if (!secretKey) return;
    try {
      const result = await agentPricingApi.agentListSourcedProducts({ secretKey });
      if (result.ok) { setAgProducts(result.items.map((item) => ({ ...item, platformCommissionRate: Number(item.platformCommissionRate) || 0 }))); setAgProductsMsg(""); }
      else setAgProductsMsg(result.reason === "invalid_key" ? tz("登录已过期，请重新登录。") : tf("选品池商品加载失败：{0}", result.reason || tz("后端没有返回具体原因")));
    } catch {
      setAgProductsMsg(tz("选品池商品加载失败，请稍后再试。"));
    }
  };

  const readLogoBase64 = async (file: File): Promise<string> => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? "").split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("read_failed"));
    reader.readAsDataURL(file);
  });

  const uploadAgentLogo = async (file: File) => {
    const secretKey = sessionStorage.getItem("sa-agent-key") ?? "";
    if (!secretKey || agLogoUploading) return;
    setAgLogoMsg("");
    if (file.size > 2 * 1024 * 1024) { setAgLogoMsg(tz("图片不能超过 2MB")); return; }
    const allowedMimes = ["image/jpeg", "image/png", "image/webp"] as const;
    if (!allowedMimes.includes(file.type as (typeof allowedMimes)[number])) { setAgLogoMsg(tz("只支持 JPG / PNG / WebP 图片")); return; }
    setAgLogoUploading(true);
    try {
      const dataBase64 = await readLogoBase64(file);
      const mime = file.type as (typeof allowedMimes)[number];
      const result = await agentPricingApi.agentUploadLogo({ secretKey, mime, dataBase64 });
      if (!result.ok) { setAgLogoMsg(tf("上传失败：{0}", result.reason)); return; }
      setAgBrand((current) => ({ ...current, logoUrl: result.logoUrl }));
      setAgLogoMsg(tz("Logo 上传成功"));
      void queryClient.invalidateQueries({ queryKey: ["storefront"] });
    } catch {
      setAgLogoMsg(tz("上传失败：图片读取失败，请重新选择"));
    } finally {
      setAgLogoUploading(false);
    }
  };

  const saveAgentBranding = async () => {
    const secretKey = sessionStorage.getItem("sa-agent-key") ?? "";
    if (!secretKey) return;
    if (!agBrand.storeName.trim() || !agBrand.contact.trim()) { setAgBrandMsg(tz("请填写店名和联系方式。")); return; }
    try {
      const result = await agentPricingApi.agentSaveBranding({ secretKey, storeName: agBrand.storeName, contact: agBrand.contact, color: agBrand.color, twitter: agBrand.twitter, qq: agBrand.qq, email: agBrand.email, theme: agBrand.theme });
      if (result.ok) { setAgBrand((current) => ({ ...current, logoUrl: result.logoUrl })); setAgBrandMsg(tz("品牌已保存，前台会立即使用新设置。")); void queryClient.invalidateQueries({ queryKey: ["storefront"] }); }
      else setAgBrandMsg(result.reason === "secondary_cannot_edit_branding" ? tz("二级合作伙伴不能修改品牌。") : tf("保存失败：{0}", result.reason));
    } catch { setAgBrandMsg(tz("保存失败，请稍后再试。")); }
  };

  const goCardPay = async () => {
    setCardMsg(""); setReMsg(""); setCardPayMsg("");
    if (cardTab === "apply") {
      if (!holder || !idNum || !phone || !cardEmail) { setCardMsg(tz("请把姓名、证件号码、手机号和邮箱填完整。")); return; }
      if (!EMAIL_RE.test(cardEmail.trim())) { setCardMsg(t("email.format_invalid", "邮箱格式不对，请检查后重试。")); return; }
      if (cardEmail.trim() !== cardEmailConfirm.trim()) { setCardMsg(t("email.mismatch", "两次输入的邮箱不一致，请仔细核对后再提交。")); return; }
      for (const f of kycFields) {
        if (["holder_name", "id_number", "phone", "email"].includes(f.key)) continue;
        const v = (kycVals[f.key] ?? "").trim();
        if (f.required && !v) { setCardMsg(tf("请填写「{0}」", f.label)); return; }
        if (v && f.validation.startsWith("min:") && v.length < Number(f.validation.slice(4))) { setCardMsg(tf("「{0}」长度不足", f.label)); return; }
        if (v && f.validation === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { setCardMsg(tf("「{0}」格式不对", f.label)); return; }
      }
      if (Number(topup) < openMinUsd) { setCardMsg(t("card.below_min_open", "第一次充值低于起步金额 ${min}，请提高金额后再提交。").replace("{min}", String(openMinUsd))); return; }
    } else {
      if (reByNumber ? !reNum.trim() || Number(reAmt) <= 0 : Number(reAmt) <= 0) { setReMsg(tz("请填完整卡号和充值金额。")); return; }
      if (!reByNumber && (!reHolder.trim() || !reIdNum.trim() || !/^\d{4}$/.test(reLast4.trim()))) { setReMsg(tz("请填持卡人姓名、证件号和卡号后四位。")); return; }
      if (!EMAIL_RE.test(rechargeEmail.trim())) { setReMsg(t("email.format_invalid", "邮箱格式不对，请检查后重试。")); return; }
      if (rechargeEmail.trim() !== rechargeEmailConfirm.trim()) { setReMsg(t("email.mismatch", "两次输入的邮箱不一致，请仔细核对后再提交。")); return; }
      if (rechargeMinCny > 0 && Number(reAmt) < rechargeMinCny) { setReMsg(t("card.below_min_recharge", "充值金额低于本卡台起步金额 ¥{min}，请提高金额后再提交。").replace("{min}", String(rechargeMinCny))); return; }
    }
    // 凭证前置：只有人工支付宝没填凭证就不建单；USDT 转账后系统自动检测到账，不用填凭证
    if (cardPayMethod === "alipay" && !cardProof.trim()) {
      const message = t("pay.proof_required", "请先填写付款凭证，再提交订单。");
      setCardPayMsg(message);
      if (cardTab === "apply") setCardMsg(message); else setReMsg(message);
      return;
    }
    if (applyCardMut.isPending || rechargeMut.isPending) return;
    try {
      // 提交前刷新一次报价锁定本单汇率，网络沿用用户在表单上选的那个
      const q = cardTab === "apply"
        ? await api.getPaymentInfo({ kind: "card_apply", methodKey: cardPayMethod, topupUsd: Number(topup) })
        : await api.getPaymentInfo({ kind: "card_recharge", methodKey: cardPayMethod, rechargeCny: Number(reAmt) });
      const quote = q as PayQuote;
      setCardQuote(quote);
      setCardSubmitted(null);
    } catch { /* 报价刷新失败时沿用预览报价继续提交 */ }
    if (cardTab === "apply") applyCardMut.mutate(); else rechargeMut.mutate();
  };

  const submitCardPay = () => {
    const needsProof = cardPayMethod === "alipay";
    if (needsProof && !cardProof.trim()) { setCardPayMsg(t("pay.proof_required", "请先填写付款凭证，再提交订单。")); return; }
    if (cardTab === "apply") applyCardMut.mutate(); else rechargeMut.mutate();
  };

  const helpArticles = useMemo(() => articles.filter((a) => a.kind !== "activity"), [articles]);
  const activityArticles = useMemo(() => articles.filter((a) => a.kind === "activity"), [articles]);
  const helpCategories = useMemo(() => ["全部", "使用教程", "知识科普", "避坑指南"].filter((c, i) => i === 0 || helpArticles.some((a) => a.category === c)), [helpArticles]);
  const shownHelp = useMemo(() => {
    const list = helpCat === "全部" ? helpArticles : helpArticles.filter((a) => a.category === helpCat);
    return [...list].sort((a, b) => (b.isPinned - a.isPinned) || (a.id - b.id));
  }, [helpArticles, helpCat]);
  const pinnedHelp = useMemo(() => helpArticles.find((a) => a.isPinned === 1) ?? null, [helpArticles]);

  // 开卡/充值表单页就地的付款信息 + 凭证框（与付款页同一套），填了凭证才建单
  const cardProofBlock = (
    <div className="mt-4">
      <p className="mb-2 text-[13px] font-bold text-[#43536e]">{cardPayMethod === "usdt" ? tz("付款") : tz("付款并填写凭证")}<span className="ml-2 text-[12px] font-medium text-[#6b7690]">{cardPayMethod === "usdt" ? usdtPayHint : tz("先付款，再把凭证填在这里，填好才能提交")}</span></p>
      {cardPayMethod === "usdt" && usdtEngine ? (
        <div className="rounded-[24px] border-2 border-black bg-black p-4 text-[13px] font-semibold leading-relaxed text-white">
          {t("usdt.after_order", "下单后在付款弹窗里选网络，按页面显示的精确金额转账（每笔订单金额都不一样），转完自动确认，不用填哈希。")}
        </div>
      ) : cardPayMethod === "usdt" ? (
        <div className="rounded-[24px] border-2 border-black bg-black p-4 text-white">
          <NetworkSelector networks={cardNetworks} selectedKey={selectedCardNetwork?.key ?? ""} onChange={setCardNetwork} label={t("pay.network_label", "转账网络")} hint={selectedCardNetwork?.hint || t("pay.network_select_hint", "请务必选对这个网络再转账")} />
          <p className="mt-4 text-[12px] font-bold opacity-80">{t("pay.card_usdt_amount_label", "应付与到账金额")}</p>
          <p className="font-display text-[26px] font-black leading-tight">{cardQuote?.usdtAmount ?? ""} USDT</p>
          {cardQuote ? <p className="mt-1 text-[12px] opacity-75">{t("pay.rate_label", "本单汇率")} 1 USDT ≈ ¥{cardQuote.rate} {" "}{tz("· 应付 ¥")}{cardQuote.dueYuan}</p> : null}
          <p className="mt-3 text-[12px] font-bold opacity-80">{t("pay.usdt_address_label", "收款地址")}</p>
          <div className="mt-1 flex items-center gap-2 rounded-[14px] bg-white/10 p-3">
            <span className="min-w-0 flex-1 break-all text-[12px] font-semibold">{selectedCardNetwork?.address ?? ""}</span>
            <button type="button" onClick={() => { void navigator.clipboard?.writeText(selectedCardNetwork?.address ?? ""); setCardCopied(true); setTimeout(() => setCardCopied(false), 1500); }} className="jelly-press flex-none rounded-full bg-white px-3 py-1.5 text-[12px] font-black text-black">{cardCopied ? t("pay.copied", "已复制") : t("pay.copy", "复制")}</button>
          </div>
          <div className="mt-3 rounded-[14px] border border-[#ecd28a] bg-[#2a2108] p-3 text-[12.5px] font-semibold leading-relaxed text-[#f3d98a]">
            <p className="font-display font-black">{t("pay.network_warn_title", "转账前请确认")}</p>
            <p className="mt-1">{t("pay.network_warn", "请选对网络；网络费用需要你自己承担；选错网络或填错地址，可能会丢失这笔 USDT。")}</p>
          </div>
          <div className="mt-4 rounded-[14px] border border-[#ecd28a] bg-[#2a2108] p-3 text-[12.5px] font-semibold leading-relaxed text-[#f3d98a]">
            <p className="font-display font-black">{tz("不用填交易哈希")}</p>
            <p className="mt-1">{usdtAfterPay}</p>
          </div>
        </div>
      ) : (
        <div className="rounded-[24px] border-2 border-[#dde4ef] bg-white p-4">
          <p className="text-[12px] font-bold text-[#6b7690]">{t("pay.alipay_receiver_label", "收款信息")}</p>
          <p className="font-display mt-1 text-[16px] font-black">{cardQuote?.alipayReceiver ?? ""}</p>
          <p className="mt-1 text-[12.5px] leading-relaxed text-[#6b7690]">{cardQuote?.alipayNote ?? ""}</p>
          {cardQuote?.alipayQrUrl ? (
            <div className="mt-3 flex h-[150px] items-center justify-center rounded-[18px] bg-white p-[3px]">
              <img src={cardQuote.alipayQrUrl} alt={tz("支付宝收款码")} className="h-36 w-36 rounded-[14px] bg-white object-contain" />
            </div>
          ) : cardQuote ? (
            <div className="mt-3 flex h-[150px] items-center justify-center rounded-[18px] border-[2.5px] border-dashed border-[#bcdcff] bg-[#e8f3ff] p-4 text-center text-[12.5px] font-semibold leading-relaxed" style={{ color: "var(--xp-blue-text)" }}>{t("pay.qr_placeholder", "收款码会在这里显示，付款时请备注收货邮箱。")}</div>
          ) : null}
          <AlipayLinkButton url={cardQuote?.alipayUrl ?? ""} label={t("pay.alipay_link_label", "点击链接去支付宝支付")} />
          <p className="font-display mt-3 text-[18px] font-black">{tz("应付 ¥")}{cardQuote?.dueYuan ?? 0}</p>
          <label className="mt-3 block">
            <span className="text-[12px] font-bold text-[#43536e]">{t("pay.proof_alipay_label", "商户订单号（JYM_B_开头）")}</span>
            <input aria-label={t("pay.proof_alipay_label", "商户订单号（JYM_B_开头）")} value={cardProof} onChange={(e) => { setCardProof(e.target.value); if (e.target.value.trim()) setCardPayMsg(""); }} placeholder={t("pay.proof_alipay_placeholder", "付款完成后，把 JYM_B_ 开头的商户订单号填到这里，注意不是支付宝交易号")} className="mt-2 w-full rounded-[16px] border-2 border-[#dde4ef] bg-white px-4 py-3 text-sm font-semibold text-black placeholder:text-[#98a2b8]" />
          </label>
        </div>
      )}
      {cardPayMsg ? <p role="alert" className="mt-3 rounded-[16px] border-2 border-[#f3c2c2] bg-[#fdf0f0] p-3 text-[13px] font-semibold text-[#b91c1c]">{cardPayMsg}</p> : null}
    </div>
  );

  const inAgentPortal = showAgent && agentView === "portal";
  const effectiveTheme: ThemeId = inAgentPortal ? agBrand.theme : agentBranding ? normalizeThemeId(agentBranding.theme) : siteTheme;
  const shellTheme: string = lite ? liteTemplate : effectiveTheme;

  const wrapCls = desktop ? "xp-desktop mx-auto w-full max-w-6xl px-8" : lite ? "mx-auto w-full max-w-[560px] px-4" : "mx-auto w-full max-w-[430px] px-4";
  // a product page on a phone shows only its own bar at the bottom, not the main navigation too
  const productPageOpen = section === "shop" && !!detail && checkoutStage === "configure";

  if (store.isPending) return <div className="ui-shell flex min-h-screen items-center justify-center text-sm" data-theme={shellTheme} style={{ color: "var(--xp-dim)" }}>{tz("正在打开…")}</div>;
  if (store.error) return <div className="ui-shell flex min-h-screen items-center justify-center text-sm">{tz("打开失败，请稍后重试。")}</div>;

  return (
    <div ref={shellRef} className="ui-shell min-h-screen" data-theme={shellTheme} style={agentBranding?.color && !lite ? { backgroundImage: `radial-gradient(900px 420px at 15% -5%, ${agentBranding.color}26, transparent), radial-gradient(800px 420px at 95% 0, ${agentBranding.color}1f, transparent), var(--xp-bg-image)` } : undefined}>
      <SiteNotice t={t} partner={!!agPortal} />
      <RetailBanner settings={settings} desktop={desktop} />
      {desktop ? (
        <DesktopTopNav
          storeName={agentBranding?.storeName || siteName()} logoUrl={agentBranding?.logoUrl || settings.site_logo_url || "./assets/logo.webp"}
          section={section} t={t} search={shopSearch} cartCount={cartCount}
          onSearch={(q) => { setShopSearch(q); if (section !== "shop" || detailSpecId != null) { setSection("shop"); setDetailSpecId(null); } }}
          onNavigate={(key) => {
            if (key === "help") { setSection("me"); setShowHelp(true); setOpenHelpArticle(null); setShowAgent(false); return; }
            setSection(key);
            if (key === "shop") setDetailSpecId(null);
            if (key === "activities") setOpenArticle(null);
            if (key === "me") { setShowHelp(false); setOpenHelpArticle(null); setShowAgent(false); setAgentView("home"); }
          }}
          helpOpen={section === "me" && showHelp}
          onCart={() => { setCartMsg(""); setCartOpen(true); }}
          lang={lang} onLang={switchLang}
        />
      ) : null}
      {/* straight back to the single page, whatever page this is (a page opened from a link never set liteAway) */}
      {lite ? (
        <header className="mx-auto flex w-full max-w-[560px] items-center justify-between gap-3 px-4 pt-4" aria-label="店铺">
          <button type="button" onClick={onLiteHome} className="flex min-w-0 items-center gap-2.5 text-left">
            <img src={settings.site_logo_url || "./assets/logo.webp"} alt="" className="h-9 w-9 flex-none rounded-full object-cover" />
            <span className="truncate text-[17px] font-black leading-tight" style={{ color: "var(--xp-text)" }}>{siteName()}</span>
          </button>
          <button type="button" onClick={onLiteHome} className="flex-none rounded-full px-3 py-1.5 text-[12.5px] font-bold" style={{ border: "1px solid var(--xp-border)", background: "var(--xp-surface)", color: "var(--xp-text)" }}>← 返回店铺</button>
        </header>
      ) : null}
      <div className={`xp-page ${wrapCls} ${desktop ? "pb-20 pt-24" : productPageOpen ? "pb-28 pt-5" : lite ? "pb-16 pt-5" : "pb-36 pt-5"}`} key={`${section}-${detailSpecId ?? ""}-${checkoutStage}`}>
        {section === "shop" && !detail && (
          <div>
            <NoticeBar banner={storeBanners.find((b) => b.slot === "home_notice")} lang={lang} onOpen={openBanner} />
            {/* 添加到手机主屏幕 (HomeScreen.tsx, 2026-12-01): phones only, not on a partner's page (the app opens the shop itself) */}
            {storeData?.agent ? null : <HomeScreenTip settings={settings} lang={lang} className="mb-3" style={{ background: "var(--xp-surface)", border: "1px solid var(--xp-border)", color: "var(--xp-text)" }} />}
            <div className="flex min-h-7 items-start justify-between gap-3">
              <p className="pt-1 text-[11px] font-bold tracking-[0.08em] text-[#6b7690]">{agentBranding?.storeName || siteName()}</p>
              {settings["promo_card_enabled"] === "1" && partnersOn ? (
                <button
                  type="button"
                  onClick={() => { setSection("me"); setShowAgent(true); setAgentView("apply"); }}
                  aria-label={settings["agent_program_closed"] === "1" ? tz("开你自己的 Q站") : settings["promo_card_text"] || tz("我要合作")}
                  className="jelly-press inline-flex max-w-[58%] flex-none items-center gap-1.5 rounded-full border border-[#cbd5e3] bg-white/80 px-2.5 py-1 text-[11px] font-bold leading-4 text-[#43536e] shadow-sm"
                >
                  <span className="truncate">{settings["agent_program_closed"] === "1" ? tz("开你自己的 Q站") : settings["promo_card_text"] || tz("我要合作")}</span>
                  <span aria-hidden className="flex-none text-[#708097]">→</span>
                </button>
              ) : null}
            </div>
            <div className="mt-1 flex items-center justify-between gap-3">
              <div><h1 className="font-display metal-title text-[38px] font-black leading-none tracking-[0.02em]">{t("shop.title", "购物")}</h1>{agentBranding?.contact ? <p className="mt-1.5 text-[12px] font-bold text-[#52617a]">{tz("联系：")}{agentBranding.contact}</p> : null}</div>
              <span className="flex flex-none items-center gap-2.5">
                {desktop ? null : <LangToggle lang={lang} onChange={switchLang} compact />}
                <img src={agentBranding?.logoUrl || settings.site_logo_url || "./assets/logo.webp"} alt={agentBranding?.storeName ? `${agentBranding.storeName} Logo` : `${siteName()} Logo`} className="h-10 w-10 rounded-full shadow-lg object-cover" />
              </span>
            </div>
            {desktop ? null : (
            <label className="mt-4 flex items-center gap-2 rounded-2xl border-[1.5px] border-[#d3dce9] bg-[#e3e9f2] px-4 py-3">
              <span aria-hidden className="text-sm font-semibold text-[#8a94a9]">⌕</span>
              <input aria-label={t("shop.search_placeholder", "搜索品牌、规格…")} value={shopSearch} onChange={(e) => setShopSearch(e.target.value)} placeholder={t("shop.search_placeholder", "搜索品牌、规格…")} className="w-full bg-transparent text-sm font-semibold text-black outline-none placeholder:text-[#8a94a9]" />
              {shopSearch ? <button type="button" aria-label={tz("清空搜索")} onClick={() => setShopSearch("")} className="flex-none rounded-full bg-white px-2 py-0.5 text-[12px] font-black text-[#43536e]">✕</button> : null}
            </label>
            )}
            {/* 横幅 on: the carousel (its first entry is this GPT card as data) takes the built-in card's place */}
            {/* a hosted shop has no built-in GPT 代充 card: it is aiqq.io's own (2026-11-02: the demo shop showed it with nothing behind) */}
            {homeCarousel.length > 0 ? <HomeCarousel banners={homeCarousel} lang={lang} desktop={desktop} onOpen={openBanner} /> : isHostedShop() ? null : (
            <button type="button" onClick={() => { setShopSearch("ChatGPT"); window.scrollTo({ top: 0, behavior: "smooth" }); }} aria-label={tz("GPT 代充")} className="jelly-press xp-sheen mt-4 flex w-full items-center gap-3 overflow-hidden rounded-[22px] border border-[rgba(227,199,102,0.35)] p-4 text-left shadow-[0_10px_20px_rgba(0,0,0,0.22)]" style={{ background: "radial-gradient(220px 110px at 85% -10%, rgba(178,138,46,0.65), transparent 60%), linear-gradient(140deg, #000, #1a1a1a 55%, #3a2f12)", color: "#fff" }}>
              <span aria-hidden className="flex h-11 w-11 flex-none items-center justify-center rounded-[14px] border-2 border-[#d4af37] bg-[#d4af37] text-[20px] font-black text-black">✦</span>
              <span className="min-w-0 flex-1"><span className="font-display block text-[16px] font-black leading-tight">{tz("GPT 代充")}</span><span className="mt-0.5 block text-[12px] font-semibold leading-snug text-white/80">{tz("ChatGPT 订阅代付 · Plus 和 Go 都有")}</span></span>
              <span className="flex-none text-[13px] font-black text-[#d4af37]">{tz("去下单 →")}</span>
            </button>
            )}


            {recommended.length > 0 ? (
            <div className="xp-rec-stack mt-5 space-y-4" aria-label={tz("推荐")}>
              <div className="flex items-baseline justify-between px-0.5">
                <h2 className="font-display text-[21px] font-black">{tz("精选推荐")}</h2>
                <span className="text-[12px] font-bold" style={{ color: "var(--xp-dim)" }}>{tz("为你挑选")}</span>
              </div>
              {recommended.map(({ brand: b, spec: s }, idx) => {
                const isGold = b.accent !== "blue";
                return (
                  <button key={s.id} type="button" aria-label={`${b.name} ${s.name}`} onClick={() => setDetailSpecId(s.id)}
                    className="jelly-press press-rebound xp-rec-card xp-stagger-item-slow relative flex min-h-[228px] w-full flex-col overflow-hidden p-5 text-left sm:min-h-[248px] sm:p-6"
                    style={{ "--stagger-i": idx, background: isGold ? "linear-gradient(165deg, #0a0a0b 0%, #161410 52%, #211a0c 100%)" : "linear-gradient(165deg, #060b12 0%, #0c1a29 52%, #102a42 100%)", color: "#fff", border: "1px solid rgba(255,255,255,0.10)" } as CSSProperties}>
                    <div className="xp-rec-parallax-slow pointer-events-none absolute -right-10 -top-10 opacity-[0.10]" aria-hidden>
                      <svg width="180" height="180" viewBox="0 0 24 24" fill="none"><path d="m12 2 2.5 6.8L22 12l-7.5 3.2L12 22l-2.5-6.8L2 12l7.5-3.2L12 2Z" fill="#ffffff" /></svg>
                    </div>
                    <div className="relative flex items-center gap-3">
                      <span className="xp-rec-parallax inline-flex"><ProductLogo logoUrl={s.logoUrl || b.logoUrl} name={`${b.name} ${s.name}`} sizeClass="h-12 w-12" /></span>
                      <p className="text-[10.5px] font-black uppercase tracking-[0.18em]" style={{ color: isGold ? "#e3c766" : "#7cc0ff" }}>{t("shop.featured_kicker", "精选推荐")} · {t("shop.auto_delivery", "自动办理")}</p>
                    </div>
                    <p className="font-display relative mt-5 text-[26px] font-black leading-[1.12] sm:text-[30px]">{b.name}</p>
                    <p className="font-display relative mt-1 text-[17px] font-bold leading-snug text-white/85">{s.name}</p>
                    <p className="relative mt-2.5 line-clamp-2 max-w-[92%] text-[13px] leading-relaxed text-white/65">{s.description}</p>
                    <div className="relative mt-auto flex items-end justify-between gap-3 pt-5">
                      <span className="flex flex-col items-start gap-1.5"><span className="font-display text-[28px] font-black leading-none" style={{ color: "#e3c766" }}>¥{s.priceYuan}<span className="ml-1.5 text-[12px] font-bold text-white/55">{t("shop.from_price", "起")}</span></span>{showBlackGoldPrice && s.priceYuan > 0 ? <span className="rounded-full bg-[#d4af37] px-2.5 py-1 text-[10.5px] font-extrabold text-black">{tz("黑金合作价 ¥")}{blackGoldPrice(s.priceYuan, s.isGpt)}</span> : null}</span>
                      <span className="flex-none rounded-full bg-white px-4 py-2.5 text-[13px] font-black text-black shadow-[0_10px_22px_rgba(0,0,0,0.4)]">{t("shop.go_select", "去选面额")} →</span>
                    </div>
                  </button>
                );
              })}
            </div>
            ) : null}

            <div className="mt-5 flex items-baseline justify-between">
              <h2 className="font-display text-[21px] font-black">{selCategory ? selCategory.name : t("shop.categories_title", "商品分类")}</h2>
              {(shopCategory > 0 || shopSearch.trim()) ? <button type="button" onClick={() => { setShopCategory(0); setShopSearch(""); }} className="jelly-press text-sm font-semibold" style={{ color: "var(--xp-blue-text)" }}>{t("shop.view_all", "查看全部")}</button> : <span className="text-sm font-semibold" style={{ color: "var(--xp-blue-text)" }}>{t("shop.view_all", "查看全部")}</span>}
            </div>
            <div className="no-scrollbar -mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1" role="group" aria-label={t("shop.categories_title", "商品分类")}>
              <button type="button" aria-pressed={shopCategory === 0} aria-label={`${t("shop.category_all", "全部")} ${shopTotalCount}`} onClick={() => setShopCategory(0)} className="jelly-press flex flex-none items-center gap-1.5 rounded-full border-2 px-4 py-2 text-[13.5px] font-extrabold" style={shopCategory === 0 ? { background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: "var(--xp-btn-border)", boxShadow: "0 5px 0 rgba(0,0,0,0.28)" } : { background: "var(--xp-surface)", color: "var(--xp-text)", borderColor: "var(--xp-border)" }}>
                {t("shop.category_all", "全部")}<span className="rounded-full px-1.5 py-0.5 text-[11px] font-black" style={shopCategory === 0 ? { background: "var(--xp-gold)", color: "var(--xp-on-accent)" } : { background: "#eef1f6", color: "#43536e" }}>{shopTotalCount}</span>
              </button>
              {shopCategories.map((c) => (
                <button key={c.id} type="button" aria-pressed={shopCategory === c.id} aria-label={`${c.name} ${c.specCount}`} onClick={() => setShopCategory(c.id)} className="jelly-press flex flex-none items-center gap-1.5 rounded-full border-2 px-4 py-2 text-[13.5px] font-extrabold" style={shopCategory === c.id ? { background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: "var(--xp-btn-border)", boxShadow: "0 5px 0 rgba(0,0,0,0.28)" } : { background: "var(--xp-surface)", color: "var(--xp-text)", borderColor: "var(--xp-border)" }}>
                  {c.icon ? <span aria-hidden>{c.icon}</span> : null}{c.name}<span className="rounded-full px-1.5 py-0.5 text-[11px] font-black" style={shopCategory === c.id ? { background: "var(--xp-gold)", color: "var(--xp-on-accent)" } : { background: "#eef1f6", color: "#43536e" }}>{c.specCount}</span>
                </button>
              ))}
            </div>
            {shopCategory > 0 ? <TopBanner banners={storeBanners} slot="category_top" refId={shopCategory} lang={lang} desktop={desktop} onOpen={openBanner} /> : null}

            {sourcedSpecs.length > 0 ? (
              <section className="mt-5" aria-labelledby="sourced-products-title">
                <div>
                  <h2 id="sourced-products-title" className="font-display text-[21px] font-black">{tz("选品池专区")}</h2>
                  <p className="mt-1 text-[12.5px] font-semibold text-[#6b7690]">{tz("合作专属选品")}</p>
                </div>
                <div className="xp-product-grid mt-3">
                  {sourcedBrands.map((b, idx) => {
                    const spec = b.specs.reduce((low, x) => (x.priceYuan < low.priceYuan ? x : low), b.specs[0]!);
                    const level = b.specs.map(levelOf).reduce((best, l) => ((STOCK_RANK[l] ?? 0) > (STOCK_RANK[best] ?? 0) ? l : best), "sold_out");
                    const sold = b.specs.reduce((n, x) => n + (x.soldCount ?? 0), 0);
                    const manual = spec.sourcedDelivery === "manual";
                    return (
                      <button key={b.id} type="button" aria-label={b.name} onClick={() => setDetailSpecId(b.specs[0]!.id)}
                        className="jelly-press press-rebound xp-matte-card xp-stagger-item"
                        style={{ "--stagger-i": idx } as CSSProperties}>
                        <span className="xp-matte-logo inline-flex"><ProductLogo logoUrl={spec.logoUrl} name={b.name} sizeClass="h-[52px] w-[52px]" /></span>
                        <span className="relative z-[1] mt-3 min-w-0">
                          <span className="font-display block text-[15px] font-black leading-snug">{b.name}</span>
                          <span className="xp-matte-sub mt-1 text-[11.5px] leading-relaxed text-[#6b7690]">{b.specs.length > 1 ? `${b.subtitle} · ${b.specs.length} ${tz("个规格可选")}` : (b.specs[0]!.description || b.subtitle)}</span>
                          <span className="mt-2 flex flex-wrap gap-1.5">
                            <span className="rounded-full border-[1.5px] border-[#ecd28a] bg-[#fdf3d7] px-2 py-0.5 text-[10px] font-extrabold text-[#7a5c10]">{manual ? tz("人工办理") : t("shop.auto_delivery", "自动办理")}</span>
                            <StockBadge level={level} t={t} />
                            {soldText(sold) ? <span className="px-1 py-0.5 text-[10px] font-bold text-[#6b7690]">{soldText(sold)}</span> : null}
                          </span>
                        </span>
                        <span className="xp-price-bar relative z-[1] flex items-baseline justify-between gap-2"><span className="xp-price font-display">¥{spec.priceYuan}<small>{t("shop.from_price", "起")}</small></span>{showBlackGoldPrice && spec.priceYuan > 0 ? <span className="rounded-full bg-[#d4af37] px-2 py-0.5 text-[9.5px] font-extrabold text-black">{tz("黑金 ¥")}{blackGoldPrice(spec.priceYuan, spec.isGpt)}</span> : null}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : null}

            <div className="xp-product-grid mt-4">
              {brands.map((b, idx) => {
                const first = b.specs[0];
                // a brand shows its best-stocked spec's level and the total sold
                const brandLevel = b.specs.map(levelOf).reduce((best, l) => ((STOCK_RANK[l] ?? 0) > (STOCK_RANK[best] ?? 0) ? l : best), "sold_out");
                const brandSold = b.specs.reduce((n, s) => n + (s.soldCount ?? 0), 0);
                return (
                  <button key={b.id} type="button" aria-label={b.name} onClick={() => first && setDetailSpecId(first.id)}
                    className="jelly-press press-rebound xp-matte-card xp-stagger-item"
                    style={{ "--stagger-i": idx } as CSSProperties}>
                    <span className="xp-matte-logo inline-flex"><ProductLogo logoUrl={first?.logoUrl || b.logoUrl} name={first ? `${b.name} ${first.name}` : b.name} sizeClass="h-[52px] w-[52px]" /></span>
                    <span className="relative z-[1] mt-3 min-w-0">
                      <span className="font-display block text-[15.5px] font-black leading-snug">{b.name}</span>
                      <span className="xp-matte-sub mt-1 text-[11.5px] leading-relaxed text-[#6b7690]">{b.subtitle} · {b.specs.length} {" "}{tz("个规格可选")}</span>
                      <span className="mt-2 flex flex-wrap gap-1.5">
                        <span className="rounded-full border-[1.5px] border-[#ecd28a] bg-[#fdf3d7] px-2 py-0.5 text-[10px] font-extrabold text-[#7a5c10]">{t("shop.auto_delivery", "自动办理")}</span>
                        <StockBadge level={brandLevel} t={t} />
                        {soldText(brandSold) ? <span className="px-1 py-0.5 text-[10px] font-bold text-[#6b7690]">{soldText(brandSold)}</span> : null}
                      </span>
                    </span>
                    <span className="xp-price-bar relative z-[1] flex items-baseline justify-between gap-2"><span className="xp-price font-display">¥{first?.priceYuan ?? 0}<small>{t("shop.from_price", "起")}</small></span>{showBlackGoldPrice && first && first.priceYuan > 0 ? <span className="rounded-full bg-[#d4af37] px-2 py-0.5 text-[9.5px] font-extrabold text-black">{tz("黑金 ¥")}{blackGoldPrice(first.priceYuan, first.isGpt)}</span> : null}</span>
                  </button>
                );
              })}
            </div>
            {brands.length === 0 && sourcedSpecs.length === 0 ? (
              <p className="mt-4 rounded-[20px] border-2 border-dashed border-[#cfd8e6] bg-white/70 p-5 text-center text-[13.5px] font-semibold text-[#6b7690]">{shopSearch.trim() ? t("shop.search_empty", "没有找到匹配的商品，换个关键词试试") : t("shop.category_empty", "该分类下暂时没有在售商品")}</p>
            ) : null}
          </div>
        )}

        {section === "shop" && detail && checkoutStage === "payment" && (
          <div>
            <button type="button" onClick={() => { setCheckoutStage("configure"); setSubmittedOrder(null); setScPay(null); }} className="jelly-press text-sm font-semibold" style={{ color: "var(--xp-blue-text)" }}>‹ {t("pay.back", "返回修改")}</button>
            <h1 className="font-display mt-3 text-[28px] font-black leading-none">{t("pay.title", "付款")}</h1>
            {notice ? <div className="mt-4 rounded-[18px] border-2 border-[#bcdcff] bg-[#e8f3ff] p-3.5 text-[13px] font-semibold leading-relaxed" style={{ color: "var(--xp-blue-text)" }}>{notice}</div> : null}
            {scPay ? (
              <SelfCollectPayPanel orderId={scPay.orderId} email={scPay.email} password={scPay.password}
                onOpenUsdt={() => setUsdtSheet({ kind: "order", id: scPay.orderId, email: scPay.email, secret: scPay.password })}
                onViewOrder={() => { setScPay(null); setSection("orders"); setDetailSpecId(null); }} />
            ) : submittedOrder ? (
              <div className="mt-5 rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                <div className="jelly mb-3 flex h-[54px] w-[54px] items-center justify-center rounded-[18px] border-[2.5px] text-[22px]" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: GOLD_DEEP }}>✓</div>
                {usdtEngine && submittedOrder.paymentMethod === "usdt" && paymentCredentials ? (
                  <>
                    <h2 className="font-display text-[18px] font-black">{t("usdt.order_created", "订单已创建，请用 USDT 付款")}</h2>
                    <p className="mt-2 text-[13px] leading-relaxed text-[#6b7690]">{t("usdt.order_created_desc", "在付款弹窗里选网络，按精确金额转账，到账后自动办理。关掉弹窗也可以在「查订单」里重新打开。")}</p>
                    <button type="button" onClick={() => setUsdtSheet({ kind: "order", id: submittedOrder.id, email: paymentCredentials.email, secret: paymentCredentials.lookupPassword })} className="jelly-press mt-3 w-full rounded-full border-[2.5px] py-3 text-[14.5px] font-black" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: "var(--xp-btn-border)", boxShadow: "var(--xp-btn-shadow)" }}>{t("usdt.open_sheet", "打开 USDT 付款")}</button>
                  </>
                ) : (
                  <>
                    <h2 className="font-display text-[18px] font-black">{tz("提交成功，等待核验")}</h2>
                    <p className="mt-2 text-[13px] leading-relaxed text-[#6b7690]">{t("pay.submitted_desc", "我们收到付款凭证后会确认收款，确认后会自动办理。你可以去查订单页看进度。")}</p>
                  </>
                )}
                <p className="font-display mt-3 text-[14px] font-black">{submittedOrder.id} · {submittedOrder.status}</p>
                <button type="button" onClick={() => { setSection("orders"); setDetailSpecId(null); }} className="jelly-press mt-4 w-full rounded-full border-[2.5px] border-black bg-black py-3.5 text-[15px] font-black text-white shadow-[0_7px_0_#3d3d3d]">{t("pay.view_order", "去查订单")}</button>
              </div>
            ) : (
              <div className="mt-5 space-y-4">
                <div className="rounded-[24px] border-2 border-[#dde4ef] bg-white p-4">
                  <h2 className="font-display text-[15px] font-black">{t("pay.summary_title", "订单内容")}</h2>
                  <p className="mt-2 text-[13px] leading-relaxed text-[#43536e]">{detail.brand.name} · {detail.spec.name} · {ful?.name} · {selectedPay?.name}</p>
                  {cardAddOn ? <p className="mt-2 text-[12px] leading-relaxed text-[#6b7690]">{tz("商品价 ¥")}{payable.toFixed(2)}{tz("，加开卡费 ¥30，加首充 $")}{addOnTopupUsd}{tz("约¥")}{addOnTopupYuan.toFixed(2)}</p> : null}
                  <p className="font-display mt-2 text-[18px] font-black">¥{bundleEstimatedTotal.toFixed(2)}</p>
                  {payQuote && !isAlipayWapSelected && !isXunhuSelected ? <p className="mt-1 text-[12px] text-[#6b7690]">{t("pay.rate_label", "本单汇率")} 1 USDT ≈ ¥{payQuote.rate}</p> : null}
                </div>
                {isPendingPayment ? (
                  <div className="rounded-[24px] border-2 border-[#e6d29a] bg-[#fffaf0] p-4">
                    <p className="text-[13px] font-semibold leading-relaxed text-[#6b5518]">{tz("请在30分钟内完成支付，超时订单自动取消。付款成功后自动确认并发货，不用再提交凭证。")}</p>
                  </div>
                ) : null}
                {(pendingPaymentOrder?.status === "已提交" || pendingPaymentOrder?.status === "待支付") && hasZpayPayment ? (
                  <div className="rounded-[24px] border-2 border-[#dde4ef] bg-white p-4">
                    <div className="flex items-center justify-between gap-3">
                      <h2 className="font-display text-[15px] font-black">{epayArgs(gatewayMethod).payType === "wxpay" ? tz("微信支付") : tz("支付宝")}</h2>
                      <span className="flex-none rounded-full bg-[#e8f4e8] px-2.5 py-1 text-[11px] font-bold text-[#2d7a2d]">{tz("自动确认")}</span>
                    </div>
                    <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{tz("跳转到收银台完成付款，到账后自动确认，无需提交凭证。")}</p>
                    <div className="mt-3 space-y-1.5 rounded-[16px] bg-[#f2f6fc] p-3.5 text-[13px] font-semibold text-[#43536e]">
                      <p className="flex items-center justify-between"><span>{tz("商品金额")}</span><span className="font-display font-black text-black">¥{zpayOrderAmount.toFixed(2)}</span></p>
                      <p className="flex items-center justify-between"><span>{tz("支付手续费")}{" "}{feePctText(zpayFeeRate)}</span><span className="font-display font-black text-black">¥{zpayFeeYuan.toFixed(2)}</span></p>
                      <p className="flex items-center justify-between border-t border-[#dde4ef] pt-1.5"><span>{tz("实付金额")}</span><span className="font-display text-[16px] font-black text-black">¥{zpayPayableYuan.toFixed(2)}</span></p>
                    </div>
                    {zpayMsg ? <p role="alert" className="mt-3 rounded-[14px] border-2 border-[#f3c2c2] bg-[#fdf0f0] p-3 text-[12.5px] font-semibold text-[#b91c1c]">{zpayMsg}</p> : null}
                    {payIpRetry && zpayMsg ? <button type="button" disabled={prepareOrderMut.isPending} onClick={reorderHere} className="jelly-press mt-2 w-full rounded-full border-[2.5px] border-black bg-white px-6 py-3 text-[14px] font-black text-black disabled:opacity-50">{prepareOrderMut.isPending ? tz("正在重新下单…") : tz("在这个网络下重新下单")}</button> : null}
                    <button type="button" disabled={zpayPending} onClick={() => void startZpayPayment()} className="jelly-press mt-3 w-full rounded-full border-[2.5px] px-6 py-3 text-[14.5px] font-black disabled:opacity-50" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: "var(--xp-btn-border)", boxShadow: "var(--xp-btn-shadow)" }}>{zpayPending ? tz("正在跳转…") : tz("去支付")}</button>
                  </div>
                ) : null}
                {(pendingPaymentOrder?.status === "已提交" || pendingPaymentOrder?.status === "待支付") && isAlipayWapSelected ? (
                  <div className="rounded-[24px] border-2 border-[#dde4ef] bg-white p-4">
                    <div className="flex items-center justify-between gap-3">
                      <h2 className="font-display text-[15px] font-black">{isStripeSelected ? tz("银行卡 / Apple Pay") : tz("支付宝")}</h2>
                      <span className="flex-none rounded-full bg-[#e8f4e8] px-2.5 py-1 text-[11px] font-bold text-[#2d7a2d]">{tz("自动确认")}</span>
                    </div>
                    <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{isStripeSelected ? tz("点下方按钮会跳到 Stripe 的付款页，用银行卡、Apple Pay 或 Google Pay 付（页面上有什么就能用什么），按人民币收款。付款成功后自动确认并发货，不用再提交凭证。") : tz("点下方按钮会直接跳到支付宝付款，付款成功后自动确认并发货，不用再提交凭证。")}</p>
                    <div className="mt-3 space-y-1.5 rounded-[16px] bg-[#f2f6fc] p-3.5 text-[13px] font-semibold text-[#43536e]">
                      <p className="flex items-center justify-between"><span>{tz("商品金额")}</span><span className="font-display font-black text-black">¥{(alipayWapQuote?.orderAmountYuan ?? alipayWapOrderAmount).toFixed(2)}</span></p>
                      <p className="flex items-center justify-between"><span>{tz("支付手续费")}{" "}{feePctText(alipayWapFeeRate)}</span><span className="font-display font-black text-black">¥{alipayWapFeeYuan.toFixed(2)}</span></p>
                      <p className="flex items-center justify-between border-t border-[#dde4ef] pt-1.5"><span>{tz("实付金额")}</span><span className="font-display text-[16px] font-black text-black">¥{alipayWapPayableYuan.toFixed(2)}</span></p>
                    </div>
                    {alipayWapQuote ? <p className="mt-2 text-[11.5px] font-semibold text-[#6b7690]">{isStripeSelected ? tz("实付金额以后端计算为准，跳转后请以 Stripe 付款页显示的金额核对。外币卡可能被发卡银行收换汇费。") : tz("实付金额以后端计算为准，跳转后请以支付宝收银台显示金额核对。")}</p> : null}
                    {alipayWapMsg ? <p role="alert" className="mt-3 rounded-[14px] border-2 border-[#f3c2c2] bg-[#fdf0f0] p-3 text-[12.5px] font-semibold text-[#b91c1c]">{alipayWapMsg}</p> : null}
                    {payIpRetry && alipayWapMsg ? <button type="button" disabled={prepareOrderMut.isPending} onClick={reorderHere} className="jelly-press mt-2 w-full rounded-full border-[2.5px] border-black bg-white px-6 py-3 text-[14px] font-black text-black disabled:opacity-50">{prepareOrderMut.isPending ? tz("正在重新下单…") : tz("在这个网络下重新下单")}</button> : null}
                    <button type="button" aria-label={isStripeSelected ? tz("用银行卡付款") : tz("用支付宝付款")} disabled={alipayWapPending} onClick={() => void startAlipayWapPayment()} className="jelly-press mt-3 w-full rounded-full border-[2.5px] px-6 py-3.5 text-[15px] font-black disabled:opacity-50" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: "var(--xp-btn-border)", boxShadow: "var(--xp-btn-shadow)" }}>{alipayWapPending ? tz("正在跳转…") : tz("去支付")}</button>
                  </div>
                ) : null}
                {(pendingPaymentOrder?.status === "已提交" || pendingPaymentOrder?.status === "待支付") && isXunhuSelected ? (
                  <div className="rounded-[24px] border-2 border-[#dde4ef] bg-white p-4">
                    <div className="flex items-center justify-between gap-3">
                      <h2 className="font-display text-[15px] font-black">{tz("微信支付")}</h2>
                      <span className="flex-none rounded-full bg-[#e8f4e8] px-2.5 py-1 text-[11px] font-bold text-[#2d7a2d]">{tz("自动确认")}</span>
                    </div>
                    <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{tz("点下方按钮会跳转到付款码页面，跳转后请截图保存付款码，用微信扫码支付。付款成功后自动确认并发货，不用再提交凭证。")}</p>
                    <div className="mt-3 space-y-1.5 rounded-[16px] bg-[#f2f6fc] p-3.5 text-[13px] font-semibold text-[#43536e]">
                      <p className="flex items-center justify-between"><span>{tz("商品金额")}</span><span className="font-display font-black text-black">¥{(xunhuQuote?.orderAmountYuan ?? xunhuOrderAmount).toFixed(2)}</span></p>
                      <p className="flex items-center justify-between"><span>{tz("支付手续费")}{" "}{xunhuFeeRatePct}%</span><span className="font-display font-black text-black">¥{xunhuFeeYuan.toFixed(2)}</span></p>
                      <p className="flex items-center justify-between border-t border-[#dde4ef] pt-1.5"><span>{tz("实付金额")}</span><span className="font-display text-[16px] font-black text-black">¥{xunhuPayableYuan.toFixed(2)}</span></p>
                    </div>
                    {xunhuMsg ? <p role="alert" className="mt-3 rounded-[14px] border-2 border-[#f3c2c2] bg-[#fdf0f0] p-3 text-[12.5px] font-semibold text-[#b91c1c]">{xunhuMsg}</p> : null}
                    {payIpRetry && xunhuMsg ? <button type="button" disabled={prepareOrderMut.isPending} onClick={reorderHere} className="jelly-press mt-2 w-full rounded-full border-[2.5px] border-black bg-white px-6 py-3 text-[14px] font-black text-black disabled:opacity-50">{prepareOrderMut.isPending ? tz("正在重新下单…") : tz("在这个网络下重新下单")}</button> : null}
                    <button type="button" aria-label={tz("用微信支付付款")} disabled={xunhuPending} onClick={() => void startXunhuPayment()} className="jelly-press mt-3 w-full rounded-full border-[2.5px] px-6 py-3.5 text-[15px] font-black disabled:opacity-50" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: "var(--xp-btn-border)", boxShadow: "var(--xp-btn-shadow)" }}>{xunhuPending ? tz("正在跳转…") : tz("去支付")}</button>
                  </div>
                ) : null}
                {hideProofForm ? null : selectedPay?.methodKey === "usdt" ? (
                  <div className="rounded-[24px] border-2 border-black bg-black p-4 text-white">
                    <NetworkSelector networks={payNetworks} selectedKey={selectedPayNetwork?.key ?? ""} onChange={setPayNetwork} label={t("pay.network_label", "转账网络")} hint={selectedPayNetwork?.hint || t("pay.network_select_hint", "请务必选对这个网络再转账")} />
                    <p className="mt-4 text-[12px] font-bold opacity-80">{t("pay.usdt_amount_label", "应付 USDT")}</p>
                    <div className="flex items-center gap-2">
                      <p className="font-display text-[26px] font-black leading-tight">{payQuote?.usdtAmount ?? ""} USDT</p>
                      <button type="button" aria-label={t("pay.copy_amount", "复制金额")} onClick={() => { void navigator.clipboard?.writeText(payQuote?.usdtAmount ?? ""); setPayAmountCopied(true); setTimeout(() => setPayAmountCopied(false), 1500); }} className="jelly-press flex-none rounded-full bg-white px-3 py-1.5 text-[12px] font-black text-black">{payAmountCopied ? t("pay.copied", "已复制") : t("pay.copy", "复制")}</button>
                    </div>
                    <div className="mt-3 rounded-[14px] border border-[#ecd28a] bg-[#2a2108] p-3 text-[12.5px] font-semibold leading-relaxed text-[#f3d98a]">
                      <p>{usdtExactWarn}</p>
                    </div>
                    <p className="mt-3 text-[12px] font-bold opacity-80">{t("pay.usdt_address_label", "收款地址")}</p>
                    <div className="mt-1 flex items-center gap-2 rounded-[14px] bg-white/10 p-3">
                      <span className="min-w-0 flex-1 break-all text-[12px] font-semibold">{selectedPayNetwork?.address ?? ""}</span>
                      <button type="button" onClick={() => { void navigator.clipboard?.writeText(selectedPayNetwork?.address ?? ""); setPayCopied(true); setTimeout(() => setPayCopied(false), 1500); }} className="jelly-press flex-none rounded-full bg-white px-3 py-1.5 text-[12px] font-black text-black">{payCopied ? t("pay.copied", "已复制") : t("pay.copy", "复制")}</button>
                    </div>
                    <div className="mt-3 rounded-[14px] border border-[#ecd28a] bg-[#2a2108] p-3 text-[12.5px] font-semibold leading-relaxed text-[#f3d98a]">
                      <p className="font-display font-black">{t("pay.network_warn_title", "转账前请确认")}</p>
                      <p className="mt-1">{t("pay.network_warn", "请选对网络；网络费用需要你自己承担；选错网络或填错地址，可能会丢失这笔 USDT。")}</p>
                    </div>
                    <div className="mt-4 rounded-[14px] border border-[#ecd28a] bg-[#2a2108] p-3 text-[12.5px] font-semibold leading-relaxed text-[#f3d98a]">
                      <p className="font-display font-black">{tz("不用填交易哈希")}</p>
                      <p className="mt-1">{usdtAfterPay}</p>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-[24px] border-2 border-[#dde4ef] bg-white p-4">
                    <p className="text-[12px] font-bold text-[#6b7690]">{t("pay.alipay_receiver_label", "收款信息")}</p>
                    <p className="font-display mt-1 text-[16px] font-black">{qrOf(payQuote).receiver}</p>
                    <p className="mt-1 text-[12.5px] leading-relaxed text-[#6b7690]">{qrOf(payQuote).note}</p>
                    {qrOf(payQuote).qrUrl ? (
                      <div className="mt-3 flex h-[150px] items-center justify-center rounded-[18px] bg-white p-[3px]">
                        <img src={qrOf(payQuote).qrUrl} alt={qrAlt} className="h-36 w-36 rounded-[14px] bg-white object-contain" />
                      </div>
                    ) : (
                      <div className="mt-3 flex h-[150px] items-center justify-center rounded-[18px] border-[2.5px] border-dashed border-[#bcdcff] bg-[#e8f3ff] p-4 text-center text-[12.5px] font-semibold leading-relaxed" style={{ color: "var(--xp-blue-text)" }}>{t("pay.qr_placeholder", "收款码会在这里显示，付款时请备注收货邮箱。")}</div>
                    )}
                    <AlipayLinkButton url={qrOf(payQuote).url} label={t("pay.alipay_link_label", "点击链接去支付宝支付")} />
                    <p className="font-display mt-3 text-[18px] font-black">{tz("应付 ¥")}{bundleEstimatedTotal.toFixed(2)}</p>
                    <label className="mt-3 block">
                      <span className="text-[12px] font-bold text-[#43536e]">{qrProofLabel}</span>
                      {qrWechat ? <span className="mt-1 block text-[11.5px] font-semibold leading-relaxed text-[#6b7690]">{qrProofHint}</span> : null}
                      <input aria-label={qrProofLabel} value={payProof} onChange={(e) => setPayProof(e.target.value)} placeholder={qrProofPlaceholder} className="mt-2 w-full rounded-[16px] border-2 border-[#dde4ef] bg-white px-4 py-3 text-sm font-semibold text-black placeholder:text-[#98a2b8]" />
                    </label>
                  </div>
                )}
                {payMsg ? <p className="rounded-[16px] border-2 border-[#bcdcff] bg-[#e8f3ff] p-3 text-[13px] font-semibold" style={{ color: "var(--xp-blue-text)" }}>{payMsg}</p> : null}
                {hideProofForm ? null : (
                  <button type="button" disabled={submitPaymentProofMut.isPending} onClick={submitFromPay} className="jelly-press w-full rounded-full border-[2.5px] px-6 py-3.5 text-[15px] font-black disabled:opacity-50" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: "var(--xp-btn-border)", boxShadow: "var(--xp-btn-shadow)" }}>{submitPaymentProofMut.isPending ? tz("正在提交…") : t("pay.submit_order", "提交订单")}</button>
                )}
              </div>
            )}
          </div>
        )}

        {section === "shop" && detail && checkoutStage === "configure" && (
          <div className={desktop ? "xp-detail-grid" : undefined}>
          <div className="min-w-0">
            <button type="button" onClick={() => setDetailSpecId(null)} className="jelly-press text-sm font-semibold" style={{ color: "var(--xp-blue-text)" }}>‹ {t("detail.back", "返回购物")}</button>
            <TopBanner banners={storeBanners} slot="product_top" refId={detail.brand.id} lang={lang} desktop={desktop} onOpen={openBanner} />
            <div className="xp-hero xp-sheen relative mt-3 overflow-hidden rounded-[26px] border p-6 text-white" style={{ borderColor: "rgba(227,199,102,0.32)", boxShadow: "0 24px 46px rgba(0,0,0,0.45)", background: "radial-gradient(340px 170px at 82% -10%, rgba(178,138,46,.55), transparent 60%), radial-gradient(420px 220px at 8% 115%, rgba(142,207,255,.45), transparent 60%), linear-gradient(140deg,#000,#191919 55%,#2e2e2e)" }}>
              {shareOn ? <div className="absolute right-4 top-4 z-[2]"><ShareButton specId={detail.spec.id} agentRef={agentRef} lang={lang} desktop={desktop} /></div> : null}
              <p className={`text-[11px] font-bold uppercase tracking-[0.16em] opacity-85${shareOn ? " pr-24" : ""}`}>{detail.brand.name}</p>
              <h2 className="font-display metal-title mt-2 text-[30px] font-black leading-tight">{detail.brand.subtitle}</h2>
              <p className="mt-2 text-[13px] leading-relaxed opacity-90">{detail.spec.intro}</p>
              <div className="mt-4 flex items-center gap-3 rounded-[20px] border border-white/20 bg-white/10 p-3">
                <ProductLogo logoUrl={detail.spec.logoUrl || detail.brand.logoUrl} name={`${detail.brand.name} ${detail.spec.name}`} sizeClass="h-11 w-11" />
                <span className="flex-1"><span className="font-display block text-[15px] font-black">{detail.brand.name}</span><span className="text-[12px] opacity-85">{t("shop.auto_delivery", "自动办理")} {" "}{tz("· 付款确认后开始")}</span></span>
                <span className="rounded-full border-2 border-black bg-white px-3 py-1.5 text-[13px] font-black text-black">¥{detail.spec.priceYuan} {t("shop.from_price", "起")}</span>
              </div>
            </div>

            {/* 购买必读 first (redesign plan): a customer reads the limits before filling anything in */}
            {/* 商品富文本 on and written: the summary stays a two-line text, 展开 shows the rich version */}
            {(typeof detail.spec.mustRead === "string" && detail.spec.mustRead.trim().length > 0) || richMustRead ? (
              <div className="xp-must-read mt-4 rounded-[18px] border-2 border-[#e6d29a] bg-[#fdf8ea] p-3.5 text-[12.5px] font-semibold leading-relaxed text-[#6b5518]">
                <p className="font-display text-[13.5px] font-black" style={{ color: "var(--xp-gold-hi)" }}>{t("detail.must_read_title", "购买前必读")}</p>
                {richMustRead && mustReadOpen ? <ProductRichContent html={richMustRead} className="mt-1" />
                  : <p className={`mt-1 whitespace-pre-line ${mustReadOpen ? "" : "line-clamp-2"}`}>{richMustRead ? richMustText : detail.spec.mustRead}</p>}
                {richMustRead || detail.spec.mustRead.length > 60 || detail.spec.mustRead.includes("\n") ? (
                  <button type="button" onClick={() => setMustReadOpen(!mustReadOpen)} className="mt-1 text-[12px] font-black underline" aria-expanded={mustReadOpen}>{mustReadOpen ? t("detail.collapse", "收起") : t("detail.expand", "展开全部")}</button>
                ) : null}
                {detail.spec.mustReadAck === 1 ? (
                  <label className="mt-3 flex items-start gap-2 text-[13px] font-black" style={{ color: "var(--xp-gold-hi)" }}>
                    <input type="checkbox" checked={mustAck} onChange={(e) => setMustAck(e.target.checked)} className="mt-0.5 h-4 w-4 flex-none accent-[#b8860b]" />
                    <span>{t("detail.must_read_ack", "我已阅读并同意以上购买须知")}</span>
                  </label>
                ) : null}
                {aiOn ? <button type="button" onClick={() => openAi()} className="mt-2 block text-[12px] font-bold underline" style={{ color: "var(--xp-dim)" }}>{tz("还有疑问？问问 AI 客服")}</button> : null}
              </div>
            ) : null}

            <p className="mb-2 mt-6 flex items-center justify-between text-[13px] font-bold text-[#43536e]">{t("detail.choose_spec", "选择面额")}<span className="text-[12px] font-medium text-[#6b7690]">{t("detail.pick_one", "选一个")}</span></p>
            <div className={desktop ? "grid grid-cols-2 gap-3" : "space-y-2.5"}>
              {detail.brand.specs.map((s) => {
                const on = s.id === detail.spec.id;
                const sOut = s.inventoryMode !== "unlimited" && s.inventoryQty <= 0;
                return (
                  <button key={s.id} type="button" aria-label={s.name} disabled={sOut} onClick={() => setDetailSpecId(s.id)}
                    className="jelly-press xp-opt w-full rounded-[22px] border-[2.5px] p-4 text-left" data-on={on}
                    style={on ? { borderColor: GOLD, background: "var(--xp-selected-bg)", boxShadow: "0 6px 0 rgba(138,109,31,.25), inset 0 1px 0 rgba(255,255,255,0.12)" } : { borderColor: "#dbe3ef", background: "var(--xp-surface)", boxShadow: "inset 0 1px 0 rgba(255,255,255,0.06)" }}>
                    <span className="flex items-start justify-between gap-3"><span className="font-display flex min-w-0 items-center text-[15px] font-black"><span className="mr-2 inline-flex h-5 w-5 flex-none items-center justify-center rounded-full border-[2.5px]" style={{ borderColor: on ? GOLD : "#c9d4e6" }}>{on ? <span className="h-2.5 w-2.5 rounded-full" style={{ background: "var(--xp-gold)" }} /> : null}</span><span className="truncate">{s.name}</span></span><span className="flex flex-none flex-col items-end gap-1"><span className="font-display text-[15px] font-black">¥{s.priceYuan}.00</span>{showBlackGoldPrice && s.priceYuan > 0 ? <span className="rounded-full bg-[#d4af37] px-2 py-0.5 text-[10px] font-extrabold text-black">{tz("黑金合作价 ¥")}{blackGoldPrice(s.priceYuan, s.isGpt)}</span> : null}</span></span>
                    <span className="mt-1 block text-[12px] text-[#6b7690]">{stockText(levelOf(s), t)}{soldText(s.soldCount) ? ` · ${soldText(s.soldCount)}` : ""} · {s.description}</span>
                  </button>
                );
              })}
            </div>

            <ProductIntro html={richIntro} />

            {/* only one way to get it: nothing to choose, so nothing shown (redesign plan) */}
            <fieldset className={validFulfillment.length === 1 ? "hidden" : "mt-6"}>
              <legend className="mb-2 flex w-full items-center justify-between text-[13px] font-bold text-[#43536e]">
                <span>{t("detail.choose_way", "选择办理方式")}</span>
                <span className="text-[12px] font-medium text-[#6b7690]">{tz("单选一个")}</span>
              </legend>
              <div className="space-y-2.5">
                {validFulfillment.map((f) => {
                  const on = f.id === selFul;
                  return (
                    <label key={f.id}
                      className="jelly-press xp-opt flex w-full cursor-pointer items-start gap-3 rounded-[22px] border-[2.5px] p-4 text-left" data-on={on}
                      style={on ? { borderColor: GOLD, background: "var(--xp-selected-bg)", boxShadow: "0 6px 0 rgba(138,109,31,.25), inset 0 1px 0 rgba(255,255,255,0.12)" } : { borderColor: "#dbe3ef", background: "var(--xp-surface)" }}>
                      <input type="radio" name="fulfillmentOption" aria-label={f.name} value={f.id} checked={on} onChange={() => setSelFul(f.id)} className="mt-0.5 h-5 w-5 flex-none accent-[#b28a2e]" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-3"><span className="font-display text-[15px] font-black">{f.name}</span><span className="font-display flex-none text-[15px] font-black">{f.priceDeltaYuan > 0 ? `+¥${f.priceDeltaYuan}` : "+¥0"}</span></span>
                        <span className="mt-1 block text-[12px] leading-relaxed text-[#6b7690]">{f.description}</span>
                      </span>
                    </label>
                  );
                })}
                {validFulfillment.length === 0 ? <p className="rounded-[16px] border border-dashed border-[#cbd6e6] bg-white p-4 text-[12.5px] text-[#6b7690]">{tz("暂无可用办理方式，请联系客服后再下单。")}{aiOn ? <button type="button" onClick={() => openAi()} className="ml-1 font-black underline">{tz("联系客服")}</button> : null}</p> : null}
              </div>
            </fieldset>

            {detail.spec.allowCardAddOn ? (
              <section className="mt-7 border-t-[3px] border-dashed border-[#cbd6e6] pt-5" aria-labelledby="card-add-on-title">
                <div className="mb-2 flex items-start justify-between gap-3">
                  <div>
                    <h3 id="card-add-on-title" className="font-display text-[15px] font-black text-black">{tz("加购虚拟卡（可选）")}</h3>
                    <p className="mt-1 text-[12px] font-medium leading-relaxed text-[#6b7690]">{tz("这是订单之外的额外加购，不属于办理方式。")}</p>
                  </div>
                  <span className="flex-none rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11px] font-bold text-[#0b5fa5]">{tz("额外加购")}</span>
                </div>
                <div className="rounded-[22px] border-[2.5px] p-4" style={cardAddOn ? { borderColor: GOLD, background: "var(--xp-selected-bg)", boxShadow: "0 6px 0 rgba(138,109,31,.2)" } : { borderColor: "#dbe3ef", background: "var(--xp-surface)" }}>
                  <label className="flex cursor-pointer items-start gap-3 text-[14px] font-black text-black">
                    <input type="checkbox" aria-label={tz("加购虚拟卡")} checked={cardAddOn} onChange={(e) => setCardAddOn(e.target.checked)} className="mt-0.5 h-5 w-5 flex-none accent-[#b28a2e]" />
                    <span>{tz("加购虚拟卡开卡（¥30 开卡费加首充）")}</span>
                  </label>
                  {cardAddOn ? (
                    <div className="mt-4 space-y-2.5">
                      <label className="block"><span className="sr-only">{tz("持卡人姓名")}</span><input aria-label={tz("持卡人姓名")} value={addOnHolder} onChange={(e) => setAddOnHolder(e.target.value)} placeholder={tz("持卡人姓名 *")} className="w-full rounded-[18px] border-2 border-[#d8c37c] bg-white px-4 py-3 text-sm font-semibold text-black placeholder:text-[#98a2b8]" /></label>
                      <label className="block"><span className="sr-only">{tz("证件号")}</span><input aria-label={tz("证件号")} value={addOnIdNumber} onChange={(e) => setAddOnIdNumber(e.target.value)} placeholder={tz("证件号 *（至少 4 位）")} className="w-full rounded-[18px] border-2 border-[#d8c37c] bg-white px-4 py-3 text-sm font-semibold text-black placeholder:text-[#98a2b8]" /></label>
                      <label className="block"><span className="sr-only">{tz("手机号")}</span><input aria-label={tz("手机号")} type="tel" value={addOnPhone} onChange={(e) => setAddOnPhone(e.target.value)} placeholder={tz("手机号 *（至少 5 位）")} className="w-full rounded-[18px] border-2 border-[#d8c37c] bg-white px-4 py-3 text-sm font-semibold text-black placeholder:text-[#98a2b8]" /></label>
                      <label className="block"><span className="sr-only">{tz("首充金额美元")}</span><input aria-label={tz("首充金额美元")} type="number" min={5} step="0.01" value={addOnTopup} onChange={(e) => setAddOnTopup(e.target.value)} placeholder={tz("首充金额美元 *（最低 5）")} className="w-full rounded-[18px] border-2 border-[#d8c37c] bg-white px-4 py-3 text-sm font-semibold text-black placeholder:text-[#98a2b8]" /></label>
                      {addOnTopup.trim() ? <p className="rounded-[18px] bg-white/75 p-3 text-[12.5px] font-semibold leading-relaxed text-[#6b5518]">{tz("预估加购费用：¥30开卡费加首充 $")}{Number.isFinite(addOnTopupUsd) ? addOnTopupUsd : 0} {" "}{tz("按7.2估算约 ¥")}{addOnTopupYuan.toFixed(2)}{tz("，实际应付以后端计算为准")}</p> : null}
                    </div>
                  ) : null}
                </div>
              </section>
            ) : null}

            <p className="mb-2 mt-6 text-[13px] font-bold text-[#43536e]">{t("detail.fill_info", "填写资料")}</p>
            <div className="space-y-2.5">
              <label className="block">
                <span className="sr-only">{t("detail.email_label", "收货邮箱")}</span>
                <input aria-label={t("detail.email_label", "收货邮箱")} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("detail.email_label", "收货邮箱") + " *"} className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold text-black placeholder:text-[#98a2b8]" />
              </label>
              <label className="block">
                <span className="sr-only">{t("email.confirm_label", "再次输入邮箱")}</span>
                <input aria-label={t("email.confirm_label", "再次输入邮箱")} type="email" value={emailConfirm} onChange={(e) => setEmailConfirm(e.target.value)} placeholder={t("email.confirm_placeholder", "再输一次邮箱，必须完全一致") + " *"} className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold text-black placeholder:text-[#98a2b8]" />
              </label>
              {emailConfirm.length > 0 && email.trim() !== emailConfirm.trim() ? <p className="text-[12.5px] font-bold text-[#b91c1c]">{t("email.mismatch", "两次输入的邮箱不一致，请仔细核对后再提交。")}</p> : <EmailCaution text={t("email.warning_line", "卡密和交付内容只发到这个邮箱，填错无法补发，请仔细核对。")} />}
              <label className="block">
                <span className="sr-only">{t("detail.password_label", "查单密码")}</span>
                <input aria-label={t("detail.password_label", "查单密码")} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={tf("{0} *（{1}）", t("detail.password_label", "查单密码"), t("detail.password_hint", "自设密码，查订单时要用，请记好"))} className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold text-black placeholder:text-[#98a2b8]" />
              </label>
              <LegalConsent checked={legalAck} onChange={setLegalAck} lang={lang} usdt={selectedPay?.methodKey === "usdt"} />
              {(ful?.requiredFields ?? []).map((f) => (
                <label key={f.key} className="block">
                  <span className="sr-only">{f.label}</span>
                  {f.multiline ? (
                    <textarea aria-label={f.label} rows={5} value={fieldVals[f.key] ?? ""} onChange={(e) => setFieldVals({ ...fieldVals, [f.key]: e.target.value })} placeholder={`${f.label}${f.required ? " *" : ""}${f.placeholder ? tf("（{0}）", f.placeholder) : ""}`} spellCheck={false} autoComplete="off" className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3 font-mono text-[12.5px] leading-relaxed outline-none focus:border-black" />
                  ) : null}
                  {f.multiline ? null : <input aria-label={f.label} type={f.secret ? "password" : f.type === "link" ? "url" : "text"} inputMode={f.type === "link" ? "url" : undefined} autoComplete={f.type ? "off" : undefined} value={fieldVals[f.key] ?? ""} onChange={(e) => setFieldVals({ ...fieldVals, [f.key]: e.target.value })} placeholder={`${f.label}${f.required ? " *" : ""}${f.placeholder ? tf("（{0}）", f.placeholder) : ""}`} className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold text-black placeholder:text-[#98a2b8]" />}
                </label>
              ))}
            </div>

            <p className="mb-2 mt-6 flex items-center justify-between text-[13px] font-bold text-[#43536e]">{t("detail.coupon_title", "优惠券")}<span className="text-[12px] font-medium text-[#6b7690]">{tz("可选")}</span></p>
            {couponApplied ? (
              <div className="flex items-center justify-between rounded-[18px] border-[2.5px] border-dashed px-4 py-3 text-[13.5px] font-bold" style={{ borderColor: GOLD, background: "var(--xp-selected-bg)" }}>
                <span>🎟 {couponApplied.name}</span><span style={{ color: "#8a6d1f" }}>-¥{couponApplied.discount} · {payable === 0 ? tz("本单 0 元") : tf("还需付 ¥{0}", payable)}</span>
              </div>
            ) : (
              <div className="flex gap-2">
                <label className="flex-1"><span className="sr-only">{t("detail.coupon_title", "优惠券")}</span><input aria-label={t("detail.coupon_title", "优惠券")} value={couponInput} onChange={(e) => setCouponInput(e.target.value)} placeholder={t("detail.coupon_placeholder", "输入优惠券码，没有可不填")} className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                <button type="button" onClick={() => couponInput.trim() && previewMut.mutate()} className="jelly-press flex-none rounded-full border-[2.5px] border-[#bcdcff] bg-[#e8f3ff] px-5 text-sm font-black shadow-[0_5px_0_#c8def5]" style={{ color: "var(--xp-blue-text)" }}>{t("detail.coupon_apply", "使用")}</button>
              </div>
            )}
            {couponMsg ? <p className="mt-2 text-[12.5px] font-semibold text-[#333]">{couponMsg}</p> : null}

            <p className="mb-2 mt-6 flex items-center justify-between text-[13px] font-bold text-[#43536e]">{t("detail.pay_title", "选择付款方式")}<span className="text-[12px] font-medium text-[#6b7690]">{tz("选一个")}</span></p>
            {/* 预存 + 按单手续费: every shop tells its customers to pay here, never by a private transfer */}
            <p className="mb-2 rounded-[14px] bg-[#fff7e0] px-3 py-2 text-[12px] font-semibold leading-relaxed text-[#7a5b12]">{tz("请在本页下单付款。私下转账出了问题，平台查不到，也帮不了你。")}</p>
            {usdtOnlyHere ? <div className="mb-2.5"><UsdtOnlyNotice thresholdYuan={usdtOnlyFrom} t={t} onSupport={aiOn ? () => openAi(tz("满 ¥200 为什么只能 USDT？")) : undefined} /></div> : null}
            <div className="space-y-2.5">
              {detail.spec.payments.filter((p) => !usdtOnlyHere || p.methodKey === "usdt").map((p) => {
                const on = p.id === selPay && !scChoice;
                return (
                  <button key={p.id} type="button" aria-label={p.name} onClick={() => { setSelPay(p.id); setScChoice(null); setDetailProofMsg(""); }}
                    className="jelly-press xp-opt w-full rounded-[22px] border-[2.5px] p-4 text-left" data-on={on}
                    style={on ? { borderColor: GOLD, background: "var(--xp-selected-bg)", boxShadow: "0 6px 0 rgba(138,109,31,.25)" } : { borderColor: "#dbe3ef", background: "var(--xp-surface)" }}>
                    <span className="flex items-center justify-between"><span className="font-display flex items-center text-[15px] font-black"><span className="mr-2 inline-flex h-5 w-5 items-center justify-center rounded-full border-[2.5px]" style={{ borderColor: on ? GOLD : "#c9d4e6" }}>{on ? <span className="h-2.5 w-2.5 rounded-full" style={{ background: "var(--xp-gold)" }} /> : null}</span>{p.name}</span><span className="text-[12px] font-bold text-[#6b7690]">{p.methodKey === "usdt" ? usdtPickLabel : p.methodKey === "alipay_wap" || p.methodKey === "bbpay" ? tz("跳转支付宝 · 自动确认") : p.methodKey === "stripe" ? tz("银行卡 · Apple Pay · 自动确认") : p.methodKey === "xunhu" ? tz("跳转付款码 · 截图扫码") : isEpayMethod(p.methodKey) ? tz("跳转收银台 · 自动确认") : tz("付款后等待确认")}</span></span>
                    <span className="mt-1 block text-[12px] text-[#6b7690]">{p.description}</span>
                  </button>
                );
              })}
            </div>
            {/* 合作伙伴自有收款: the seller's own methods (only on its own site, switch on, enough balance) */}
            <SelfCollectChooser enabled={scOn && !cardAddOn} items={[{ specId: detail.spec.id, quantity: qtyEff }]} amountFen={Math.round(bundleEstimatedTotal * 100)} agentRef={agentAttribution().agentRef} email={email.trim() || undefined} value={scChoice} onChange={setScChoice} />

            {isAlipayWapSelected ? (
              <div className="mt-4 rounded-[24px] border-2 border-[#dde4ef] bg-white p-4">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-display text-[15px] font-black">{isStripeSelected ? tz("银行卡 / Apple Pay 付款") : tz("支付宝付款")}</p>
                  <span className="flex-none rounded-full bg-[#e8f4e8] px-2.5 py-1 text-[11px] font-bold text-[#2d7a2d]">{tz("自动确认")}</span>
                </div>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{isStripeSelected ? tz("提交订单后会跳到 Stripe 的付款页，用银行卡、Apple Pay 或 Google Pay 付，不用填凭证。") : tz("提交订单后会直接跳到支付宝付款，不用填凭证。")}</p>
                <div className="mt-3 space-y-1.5 rounded-[16px] bg-[#f2f6fc] p-3.5 text-[13px] font-semibold text-[#43536e]">
                  <p className="flex items-center justify-between"><span>{tz("商品金额")}</span><span className="font-display font-black text-black">¥{bundleEstimatedTotal.toFixed(2)}</span></p>
                  <p className="flex items-center justify-between"><span>{tz("支付手续费")}{" "}{feePctText(alipayWapFeeRate)}</span><span className="font-display font-black text-black">¥{alipayWapFeePreviewYuan.toFixed(2)}</span></p>
                  <p className="flex items-center justify-between border-t border-[#dde4ef] pt-1.5"><span>{tz("实付金额")}</span><span className="font-display text-[16px] font-black text-black">¥{alipayWapPayablePreviewYuan.toFixed(2)}</span></p>
                </div>
              </div>
            ) : null}
            {isXunhuSelected ? (
              <div className="mt-4 rounded-[24px] border-2 border-[#dde4ef] bg-white p-4">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-display text-[15px] font-black">{tz("微信支付")}</p>
                  <span className="flex-none rounded-full bg-[#e8f4e8] px-2.5 py-1 text-[11px] font-bold text-[#2d7a2d]">{tz("自动确认")}</span>
                </div>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{tz("提交订单后会跳转到付款码页面，跳转后请截图保存付款码，用微信扫码支付，不用填凭证。")}</p>
                <div className="mt-3 space-y-1.5 rounded-[16px] bg-[#f2f6fc] p-3.5 text-[13px] font-semibold text-[#43536e]">
                  <p className="flex items-center justify-between"><span>{tz("商品金额")}</span><span className="font-display font-black text-black">¥{bundleEstimatedTotal.toFixed(2)}</span></p>
                  <p className="flex items-center justify-between"><span>{tz("支付手续费")}{" "}{xunhuFeeRatePct}%</span><span className="font-display font-black text-black">¥{xunhuFeeYuan.toFixed(2)}</span></p>
                  <p className="flex items-center justify-between border-t border-[#dde4ef] pt-1.5"><span>{tz("实付金额")}</span><span className="font-display text-[16px] font-black text-black">¥{xunhuPayableYuan.toFixed(2)}</span></p>
                </div>
              </div>
            ) : null}

            {detailShowPayInfo ? (
              <div className="mt-4">
                <p className="mb-2 text-[13px] font-bold text-[#43536e]">{selectedPay?.methodKey === "usdt" ? tz("付款") : tz("付款并填写凭证")}<span className="ml-2 text-[12px] font-medium text-[#6b7690]">{selectedPay?.methodKey === "usdt" ? usdtPayHint : tz("先付款，再把凭证填在这里，填好才能提交订单")}</span></p>
                {selectedPay?.methodKey === "usdt" && usdtEngine ? (
                  <div className="rounded-[24px] border-2 border-black bg-black p-4 text-[13px] font-semibold leading-relaxed text-white">
                    {t("usdt.after_order", "下单后在付款弹窗里选网络，按页面显示的精确金额转账（每笔订单金额都不一样），转完自动确认，不用填哈希。")}
                  </div>
                ) : selectedPay?.methodKey === "usdt" ? (
                  <div className="rounded-[24px] border-2 border-black bg-black p-4 text-white">
                    <NetworkSelector networks={detailNetworks} selectedKey={selectedDetailNetwork?.key ?? ""} onChange={setDetailNetwork} label={t("pay.network_label", "转账网络")} hint={selectedDetailNetwork?.hint || t("pay.network_select_hint", "请务必选对这个网络再转账")} />
                    <p className="mt-4 text-[12px] font-bold opacity-80">{t("pay.usdt_amount_label", "应付 USDT")}</p>
                    <div className="flex items-center gap-2">
                      <p className="font-display text-[26px] font-black leading-tight">{detailQuote?.usdtAmount ?? ""} USDT</p>
                      <button type="button" aria-label={t("pay.copy_amount", "复制金额")} onClick={() => { void navigator.clipboard?.writeText(detailQuote?.usdtAmount ?? ""); setDetailAmountCopied(true); setTimeout(() => setDetailAmountCopied(false), 1500); }} className="jelly-press flex-none rounded-full bg-white px-3 py-1.5 text-[12px] font-black text-black">{detailAmountCopied ? t("pay.copied", "已复制") : t("pay.copy", "复制")}</button>
                    </div>
                    <div className="mt-3 rounded-[14px] border border-[#ecd28a] bg-[#2a2108] p-3 text-[12.5px] font-semibold leading-relaxed text-[#f3d98a]">
                      <p>{usdtExactWarn}</p>
                    </div>
                    {detailQuote ? <p className="mt-2 text-[12px] opacity-75">{t("pay.rate_label", "本单汇率")} 1 USDT ≈ ¥{detailQuote.rate} {" "}{tz("· 应付 ¥")}{bundleEstimatedTotal.toFixed(2)}</p> : null}
                    <p className="mt-3 text-[12px] font-bold opacity-80">{t("pay.usdt_address_label", "收款地址")}</p>
                    <div className="mt-1 flex items-center gap-2 rounded-[14px] bg-white/10 p-3">
                      <span className="min-w-0 flex-1 break-all text-[12px] font-semibold">{selectedDetailNetwork?.address ?? ""}</span>
                      <button type="button" onClick={() => { void navigator.clipboard?.writeText(selectedDetailNetwork?.address ?? ""); setDetailCopied(true); setTimeout(() => setDetailCopied(false), 1500); }} className="jelly-press flex-none rounded-full bg-white px-3 py-1.5 text-[12px] font-black text-black">{detailCopied ? t("pay.copied", "已复制") : t("pay.copy", "复制")}</button>
                    </div>
                    <div className="mt-3 rounded-[14px] border border-[#ecd28a] bg-[#2a2108] p-3 text-[12.5px] font-semibold leading-relaxed text-[#f3d98a]">
                      <p className="font-display font-black">{t("pay.network_warn_title", "转账前请确认")}</p>
                      <p className="mt-1">{t("pay.network_warn", "请选对网络；网络费用需要你自己承担；选错网络或填错地址，可能会丢失这笔 USDT。")}</p>
                    </div>
                    <div className="mt-4 rounded-[14px] border border-[#ecd28a] bg-[#2a2108] p-3 text-[12.5px] font-semibold leading-relaxed text-[#f3d98a]">
                      <p className="font-display font-black">{tz("不用填交易哈希")}</p>
                      <p className="mt-1">{usdtAfterPay}</p>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-[24px] border-2 border-[#dde4ef] bg-white p-4">
                    <p className="text-[12px] font-bold text-[#6b7690]">{t("pay.alipay_receiver_label", "收款信息")}</p>
                    <p className="font-display mt-1 text-[16px] font-black">{qrOf(detailQuote).receiver}</p>
                    <p className="mt-1 text-[12.5px] leading-relaxed text-[#6b7690]">{qrOf(detailQuote).note}</p>
                    {qrOf(detailQuote).qrUrl ? (
                      <div className="mt-3 flex h-[150px] items-center justify-center rounded-[18px] bg-white p-[3px]">
                        <img src={qrOf(detailQuote).qrUrl} alt={qrAlt} className="h-36 w-36 rounded-[14px] bg-white object-contain" />
                      </div>
                    ) : detailQuote ? (
                      <div className="mt-3 flex h-[150px] items-center justify-center rounded-[18px] border-[2.5px] border-dashed border-[#bcdcff] bg-[#e8f3ff] p-4 text-center text-[12.5px] font-semibold leading-relaxed" style={{ color: "var(--xp-blue-text)" }}>{t("pay.qr_placeholder", "收款码会在这里显示，付款时请备注收货邮箱。")}</div>
                    ) : null}
                    <AlipayLinkButton url={qrOf(detailQuote).url} label={t("pay.alipay_link_label", "点击链接去支付宝支付")} />
                    <p className="font-display mt-3 text-[18px] font-black">{tz("应付 ¥")}{bundleEstimatedTotal.toFixed(2)}</p>
                    <label className="mt-3 block">
                      <span className="text-[12px] font-bold text-[#43536e]">{qrProofLabel}</span>
                      {qrWechat ? <span className="mt-1 block text-[11.5px] font-semibold leading-relaxed text-[#6b7690]">{qrProofHint}</span> : null}
                      <input aria-label={qrProofLabel} value={detailProof} onChange={(e) => { setDetailProof(e.target.value); if (e.target.value.trim()) setDetailProofMsg(""); }} placeholder={qrProofPlaceholder} className="mt-2 w-full rounded-[16px] border-2 border-[#dde4ef] bg-white px-4 py-3 text-sm font-semibold text-black placeholder:text-[#98a2b8]" />
                    </label>
                  </div>
                )}
                {detailProofMsg ? <p role="alert" className="mt-3 rounded-[16px] border-2 border-[#f3c2c2] bg-[#fdf0f0] p-3 text-[13px] font-semibold text-[#b91c1c]">{detailProofMsg}</p> : null}
              </div>
            ) : null}

            {notice ? <div className="mt-4 rounded-[18px] border-2 border-[#bcdcff] bg-[#e8f3ff] p-3.5 text-[13px] font-semibold leading-relaxed" style={{ color: "var(--xp-blue-text)" }}>{notice}</div> : null}
          </div>

          {/* desktop: the order box stays in view on the right; phones: quantity and the bar at the bottom as before */}
          <aside className={desktop ? "xp-detail-aside" : undefined}>
            {desktop ? (
              <div className="xp-glass-card rounded-[22px] p-4">
                <p className="text-[11px] font-bold uppercase tracking-[0.14em]" style={{ color: "var(--xp-faint)" }}>{t("detail.selected", "已选")}</p>
                <p className="font-display mt-1 text-[17px] font-black leading-snug">{detail.brand.name} · {detail.spec.name}</p>
                <p className="mt-1 text-[12px] font-semibold" style={{ color: "var(--xp-dim)" }}>{stockText(levelOf(detail.spec), t)} · {soldText(detail.spec.soldCount)}{ful && validFulfillment.length > 1 ? ` · ${ful.name}` : ""}</p>
              </div>
            ) : null}
            {maxQty > 1 ? (
              <div className={desktop ? "xp-glass-card mt-3 rounded-[22px] p-4" : "mt-5 rounded-[22px] border-2 border-[#dde4ef] bg-white p-4"}>
                <div className="flex items-center justify-between gap-3">
                  <div><p className="font-display text-[15px] font-black">{t("detail.quantity", "购买数量")}</p><p className="mt-0.5 text-[11.5px] text-[#6b7690]">{t("detail.quantity_max", "一笔最多")} {maxQty} {t("detail.quantity_unit", "件")}</p></div>
                  <div className="flex items-center gap-2">
                    <button type="button" aria-label={tz("减少数量")} disabled={qtyEff <= 1} onClick={() => setQty(Math.max(1, qtyEff - 1))} className="jelly-press h-9 w-9 rounded-full border-2 border-[#dde4ef] text-[18px] font-black disabled:opacity-40">−</button>
                    <span aria-label={tz("购买数量")} className="font-display w-8 text-center text-[17px] font-black">{qtyEff}</span>
                    <button type="button" aria-label={tz("增加数量")} disabled={qtyEff >= maxQty} onClick={() => setQty(Math.min(maxQty, qtyEff + 1))} className="jelly-press h-9 w-9 rounded-full border-2 border-[#dde4ef] text-[18px] font-black disabled:opacity-40">+</button>
                  </div>
                </div>
                {qtyEff > 1 ? <p className="mt-3 rounded-[14px] bg-[#e8f3ff] px-3 py-2 text-[12px] font-semibold leading-relaxed" style={{ color: "var(--xp-blue-text)" }}>{t("detail.partial_notice", "一次付款，每件单独发货。库存不够时先发有货的，其余到货后自动补发，并邮件通知你。")}</p> : null}
              </div>
            ) : null}

            <div className={desktop
              ? "xp-order-box mt-3 flex flex-wrap items-center gap-3 rounded-[22px] p-4"
              : "xp-order-bar sticky bottom-3 z-10 mt-5 flex items-center gap-3 rounded-[22px] border-2 border-[#333] bg-black p-3.5 text-white shadow-[0_10px_0_rgba(0,0,0,0.18),0_22px_40px_rgba(0,0,0,0.4)]"}>
              {cardAddOn ? (
                <div className="min-w-0 flex-1">
                  <p className="text-[10.5px] leading-relaxed text-white/70">{tz("商品价 ¥")}{payable.toFixed(2)}{tz("，加开卡费 ¥30，加首充 $")}{Number.isFinite(addOnTopupUsd) ? addOnTopupUsd : 0}{tz("约¥")}{addOnTopupYuan.toFixed(2)}{isXunhuSelected ? tf("，含微信手续费 ¥{0}", xunhuFeeYuan.toFixed(2)) : isAlipayWapSelected ? tf(isStripeSelected ? "，含手续费 ¥{0}" : "，含支付宝手续费 ¥{0}", alipayWapFeeYuan.toFixed(2)) : ""}</p>
                  <p className="font-display mt-1 text-[18px] font-black leading-none">{tz("总计 ¥")}{(isXunhuSelected ? xunhuPayableYuan : isAlipayWapSelected ? alipayWapPayableYuan : bundleEstimatedTotal).toFixed(2)}</p>
                </div>
              ) : isXunhuSelected || isAlipayWapSelected ? (
                <div><p className="text-[11px] opacity-75">{t("detail.total_label", "应付")}</p><p className="font-display text-[19px] font-black leading-none">¥{(isXunhuSelected ? xunhuPayableYuan : alipayWapPayableYuan).toFixed(2)}</p><p className="mt-1 text-[10.5px] leading-none text-white/70">{tz("含手续费 ¥")}{(isXunhuSelected ? xunhuFeeYuan : alipayWapFeeYuan).toFixed(2)}</p></div>
              ) : (
                <div><p className="text-[11px] opacity-75">{t("detail.total_label", "应付")}{qtyEff > 1 ? ` · ${qtyEff} ${t("detail.quantity_unit", "件")}` : ""}</p><p className="font-display text-[19px] font-black leading-none">¥{payable}.00{couponApplied && payable > 0 ? <span className="ml-1 text-[12px] font-semibold text-white/60 line-through">¥{subtotal * qtyEff}.00</span> : null}</p></div>
              )}
              <div className={cardAddOn ? "hidden" : "flex-1"} />
              {maxQty > 1 && !lite ? <button type="button" disabled={soldOut} onClick={addToCart} className="jelly-press flex-none rounded-full border-[2px] border-white/40 px-3.5 py-3 text-[13px] font-black text-white disabled:opacity-50">{t("cart.add", "加入购物车")}</button> : null}
              <button type="button" disabled={soldOut || prepareOrderMut.isPending} onClick={goToPay} aria-disabled={!legalAck && settings["legal_consent_required"] !== "0"} className={`jelly-press font-display flex-none rounded-full border-[2.5px] px-5 py-3 text-[15px] font-black disabled:opacity-50 ${!legalAck && settings["legal_consent_required"] !== "0" ? "opacity-50" : ""}`} style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: "var(--xp-btn-border)", boxShadow: "var(--xp-btn-shadow)" }}>{soldOut ? (saleNotice ? tz(saleNotice) : t("shop.sold_out", "已售完")) : prepareOrderMut.isPending ? tz("正在创建订单…") : t("detail.go_pay", "去支付")}</button>
            </div>
            {lowStock && !soldOut ? <p className="mt-2 text-center text-[12px] font-bold" style={{ color: "var(--xp-blue-text)" }}>{t("shop.low_stock", "仅剩少量")}{tz("，想要就尽快下单。")}</p> : null}
          </aside>
          </div>
        )}

        {section === "orders" && (
          <div>
            {lite ? null : <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#6b7690]">{agentBranding?.storeName || siteName()}</p>}
            <h1 className="font-display metal-title mt-1 text-[36px] font-black leading-none">{t("orders.title", "查订单")}</h1>
            <div className="mt-5 rounded-[28px] border-2 border-[#dde4ef] bg-white p-5 shadow-[0_8px_22px_rgba(10,20,50,0.05)]">
              <div className="space-y-2.5">
                <label className="block"><span className="sr-only">{t("orders.email", "邮箱")}</span><input aria-label={t("orders.email", "邮箱")} value={lkEmail} onChange={(e) => setLkEmail(e.target.value)} placeholder={t("orders.email", "邮箱")} className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                <label className="block"><span className="sr-only">{t("orders.password", "查单密码")}</span><input aria-label={t("orders.password", "查单密码")} type="password" value={lkPass} onChange={(e) => setLkPass(e.target.value)} placeholder={t("orders.password", "查单密码")} className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
              </div>
              <button type="button" onClick={() => lkEmail && lkPass && lookupMut.mutate()} className="jelly-press mt-3 w-full rounded-full border-[2.5px] border-black bg-black py-3.5 text-[15px] font-black text-white shadow-[0_7px_0_#3d3d3d]">{t("orders.search_btn", "查询订单")}</button>
            </div>
            {found != null && foundGpt != null && found.length === 0 && foundGpt.length === 0 ? <p className="mt-4 rounded-[18px] border-2 border-[#dde4ef] bg-white p-4 text-[13px] font-semibold text-[#43536e]">{lkLimited ? tz("查单密码错太多次，请 1 小时后再试。订单信息在下单时收到的邮件里也有。") : t("orders.empty", "没有查到订单，请核对邮箱和查单密码。")}</p> : null}
            {found != null && (found.length > 0 || (foundGpt ?? []).length > 0) ? <LotteryOrdersHint email={lkEmail} lookupPassword={lkPass} /> : null}
            <div className="mt-4 space-y-4">
              {(foundGpt ?? []).map((order) => {
                const status = gptCustomerStatus(order);
                const expanded = expandedGptId === order.id;
                const proofOpen = proofEditor?.kind === "gpt" && proofEditor.id === order.id;
                const hasProof = Boolean(order.paymentProof?.trim() || order.paymentMethod);
                const selectedMethod = gptLookupMethods[order.id] ?? (order.paymentMethod === "usdt" ? "usdt" : "alipay");
                const proofValue = lookupProofInputs[order.id] ?? "";
                const paymentName = order.paymentMethod === "usdt" ? "USDT" : order.paymentMethod === "alipay" ? tz("支付宝") : tz("未选择");
                return (
                  <div key={order.id} className="w-full rounded-[28px] border-2 border-[#dde4ef] bg-white p-5 text-left">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <span className="inline-flex rounded-full border-[1.5px] border-[#d8c37c] bg-[#fff7dc] px-2.5 py-1 text-[10.5px] font-black text-[#6d5510]">{tz("GPT 代充")}</span>
                        <p className="font-display mt-2 break-all text-[14px] font-black">{order.id}</p>
                      </div>
                      <span className="flex-none rounded-full border-[1.5px] border-black bg-black px-3 py-1 text-[11px] font-extrabold text-[#d4af37]">{tz(status)}</span>
                    </div>
                    <p className="mt-2 text-[13px] font-black text-black">{order.planName || order.planType}</p>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-[11.5px] font-semibold text-[#43536e]">
                      <span className="rounded-[12px] bg-[#f2f6fc] px-3 py-2">{tz("应付")}<br /><b className="text-[13px] text-black">¥{Number(order.dueYuan || 0).toFixed(2)}</b></span>
                      <span className="rounded-[12px] bg-[#f2f6fc] px-3 py-2">{tz("付款方式")}<br /><b className="text-[13px] text-black">{paymentName}</b></span>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[14px] bg-[#f2f6fc] px-3 py-2.5">
                      <p className="text-[12px] font-bold text-[#43536e]">{tz("凭证状态：")}<span className={hasProof ? "text-[#166534]" : "text-[#9a6a00]"}>{hasProof ? tz("已提交") : tz("未提交")}</span></p>
                      <button type="button" onClick={() => { setProofEditor(proofOpen ? null : { kind: "gpt", id: order.id }); setLookupProofMessages((current) => ({ ...current, [order.id]: "" })); }} className="jelly-press rounded-full border-2 border-black bg-white px-3 py-1.5 text-[11.5px] font-black">{hasProof ? tz("修改凭证") : tz("补交凭证")}</button>
                    </div>
                    {proofOpen ? (
                      <div className="mt-3 rounded-[18px] border-2 border-[#d8c37c] bg-[#fffaf0] p-3.5">
                        {!order.paymentMethod ? (
                          <div className="mb-3 grid grid-cols-2 gap-2" role="radiogroup" aria-label={tz("GPT 付款方式")}>
                            {(["alipay", "usdt"] as const).map((method) => <button key={method} type="button" role="radio" aria-checked={selectedMethod === method} onClick={() => setGptLookupMethods((current) => ({ ...current, [order.id]: method }))} className={`rounded-[12px] border-2 px-3 py-2 text-[12px] font-black ${selectedMethod === method ? "border-black bg-black text-white" : "border-[#d8c37c] bg-white text-black"}`}>{method === "usdt" ? "USDT" : tz("支付宝")}</button>)}
                          </div>
                        ) : null}
                        <label className="block"><span className="mb-1.5 block text-[12px] font-black text-[#43536e]">{selectedMethod === "usdt" ? tz("USDT 交易哈希") : tz("支付宝订单号")}</span><input aria-label={tf("订单 {0} 付款凭证", order.id)} value={proofValue} onChange={(event) => { const value = event.target.value; setLookupProofInputs((current) => ({ ...current, [order.id]: value })); setLookupProofMessages((current) => ({ ...current, [order.id]: value.trim() ? "" : tz("请填写凭证") })); }} placeholder={selectedMethod === "usdt" ? tz("填写 USDT 交易哈希") : tz("填写支付宝订单号")} className="w-full rounded-[14px] border-2 border-[#d8c37c] bg-white px-3 py-2.5 text-[13px] font-semibold" /></label>
                        {!proofValue.trim() ? <p className="mt-2 text-[12px] font-bold text-[#9a3412]">{tz("请填写凭证")}</p> : null}
                        <button type="button" disabled={!proofValue.trim() || lookupProofSubmittingId === order.id} onClick={() => void submitLookupProof("gpt", order)} className="jelly-press mt-3 w-full rounded-full border-2 border-black bg-black py-2.5 text-[12.5px] font-black text-white disabled:opacity-40">{lookupProofSubmittingId === order.id ? tz("正在提交…") : tz("提交凭证")}</button>
                        {lookupProofMessages[order.id] ? <p role="status" className={`mt-2 text-[12.5px] font-black ${lookupProofMessages[order.id] === tz("提交成功") ? "text-[#166534]" : "text-[#991b1b]"}`}>{lookupProofMessages[order.id]}</p> : null}
                      </div>
                    ) : null}
                    <button type="button" aria-expanded={expanded} onClick={() => setExpandedGptId(expanded ? null : order.id)} className="jelly-press mt-3 text-[11.5px] font-bold text-[#0b5fa5]">{expanded ? tz("收起进度") : tz("查看进度说明")}</button>
                    {expanded ? (
                      <div className="mt-2 rounded-[16px] border-2 border-[#bcdcff] bg-[#e8f3ff] p-3 text-[12.5px] font-semibold leading-relaxed text-[#0b5fa5]">
                        <p>{gptProgressDescription(order)}</p>
                        <p className="mt-2 text-[11px] text-[#43536e]">{tz("支付：")}{order.paymentStatus || tz("待付款")} {" "}{tz("· 办理：")}{order.fulfillmentStatus || tz("未开始")}</p>
                      </div>
                    ) : null}
                  </div>
                );
              })}
              {(found ?? []).map((o) => {
                return (
                  <div key={o.id} className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                    <OrderTimeline order={o} />
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-[14px] font-black">{o.id}</span>
                      {o.status === "待支付" ? (
                        <span className="flex-none rounded-full border-[1.5px] border-[#b98a1c] bg-[#fdf3d7] px-3 py-1 text-[11px] font-extrabold text-[#7a5c10]">{tz("等待支付")}</span>
                      ) : (
                        <span className="flex-none rounded-full border-[1.5px] border-black bg-black px-3 py-1 text-[11px] font-extrabold" style={{ color: "#d4af37" }}>{o.status === "已退款" ? t("orders.status_refunded", "已退款") : tz(o.status)}</span>
                      )}
                    </div>
                    <LotteryOrderTag orderId={o.id} email={lkEmail} lookupPassword={lkPass} />
                    <p className="mt-1.5 text-[12.5px] text-[#6b7690]">{o.brandName} · {o.specName} · {o.fulfillmentName} · {tz(o.paymentName)}{o.usdtAmount ? tf(" · 应付 {0} USDT{1}", o.usdtAmount, o.cartId ? tz("（整单合计）") : "") : ""} · ¥{o.payableYuan}.00</p>
                    {o.cartId ? <p className="mt-1 text-[11.5px] font-semibold" style={{ color: "var(--xp-blue-text)" }}>{tz("同一次付款")}{" "}{o.cartId}{tz("（共")}{" "}{(found ?? []).filter((x) => x.cartId === o.cartId).length} {" "}{tz("件）")}{o.status === "已支付" ? tz(" · 暂时缺货或在办理，到货后自动补发") : ""}</p> : null}
                    <OrderDelivery order={o} all={found ?? []} />
                    {o.status !== "待支付" ? (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[14px] bg-[#f2f6fc] px-3 py-2.5">
                      <p className="text-[12px] font-bold text-[#43536e]">{tz("凭证状态：")}<span className={o.paymentProof?.trim() ? "text-[#166534]" : "text-[#9a6a00]"}>{o.paymentProof?.trim() ? tz("已提交") : tz("未提交")}</span></p>
                      <button type="button" onClick={() => { const isOpen = proofEditor?.kind === "standard" && proofEditor.id === o.id; setProofEditor(isOpen ? null : { kind: "standard", id: o.id }); setLookupProofMessages((current) => ({ ...current, [o.id]: "" })); }} className="jelly-press rounded-full border-2 border-black bg-white px-3 py-1.5 text-[11.5px] font-black">{o.paymentProof?.trim() ? tz("修改凭证") : tz("补交凭证")}</button>
                    </div>
                    ) : null}
                    {o.status !== "待支付" && proofEditor?.kind === "standard" && proofEditor.id === o.id ? (
                      <div className="mt-3 rounded-[18px] border-2 border-[#d8c37c] bg-[#fffaf0] p-3.5">
                        <label className="block"><span className="mb-1.5 block text-[12px] font-black text-[#43536e]">{o.paymentMethod === "usdt" ? tz("USDT 交易哈希") : tz("支付宝订单号")}</span><input aria-label={tf("订单 {0} 付款凭证", o.id)} value={lookupProofInputs[o.id] ?? ""} onChange={(event) => { const value = event.target.value; setLookupProofInputs((current) => ({ ...current, [o.id]: value })); setLookupProofMessages((current) => ({ ...current, [o.id]: value.trim() ? "" : tz("请填写凭证") })); }} placeholder={o.paymentMethod === "usdt" ? tz("填写 USDT 交易哈希") : tz("填写支付宝订单号")} className="w-full rounded-[14px] border-2 border-[#d8c37c] bg-white px-3 py-2.5 text-[13px] font-semibold" /></label>
                        {!(lookupProofInputs[o.id] ?? "").trim() ? <p className="mt-2 text-[12px] font-bold text-[#9a3412]">{tz("请填写凭证")}</p> : null}
                        <button type="button" disabled={!(lookupProofInputs[o.id] ?? "").trim() || lookupProofSubmittingId === o.id} onClick={() => void submitLookupProof("standard", o)} className="jelly-press mt-3 w-full rounded-full border-2 border-black bg-black py-2.5 text-[12.5px] font-black text-white disabled:opacity-40">{lookupProofSubmittingId === o.id ? tz("正在提交…") : tz("提交凭证")}</button>
                        {lookupProofMessages[o.id] ? <p role="status" className={`mt-2 text-[12.5px] font-black ${lookupProofMessages[o.id] === tz("提交成功") ? "text-[#166534]" : "text-[#991b1b]"}`}>{lookupProofMessages[o.id]}</p> : null}
                      </div>
                    ) : null}
                    {bundleDetails[o.id] ? (
                      <div className="mt-4 rounded-[20px] border-2 border-[#e6d29a] bg-[#fffaf0] p-3.5">
                        <h3 className="font-display text-[14px] font-black text-[#5f4910]">{tz("组合订单")}</h3>
                        <div className="mt-2 space-y-2.5">
                          <div className="rounded-[18px] border-2 border-[#e8dcc0] bg-white p-3">
                            <p className="text-[12.5px] font-black text-black">{tz("商品订单")}</p>
                            <div className="mt-2 grid grid-cols-3 gap-1.5 text-[10.5px] font-bold text-[#43536e]">
                              <span className="rounded-[10px] bg-[#f2f6fc] px-2 py-1.5">{tz("状态")}<br /><b className="text-black">{bundleDetails[o.id]?.order.status}</b></span>
                              <span className="rounded-[10px] bg-[#f2f6fc] px-2 py-1.5">{tz("支付")}<br /><b className="text-black">{bundleDetails[o.id]?.order.paymentStatus}</b></span>
                              <span className="rounded-[10px] bg-[#f2f6fc] px-2 py-1.5">{tz("履约")}<br /><b className="text-black">{bundleDetails[o.id]?.order.fulfillmentStatus}</b></span>
                            </div>
                          </div>
                          {(bundleDetails[o.id]?.cardApplications ?? []).map((card) => (
                            <div key={card.id} className="rounded-[18px] border-2 border-[#d8c37c] bg-white p-3">
                              <div className="flex items-start justify-between gap-3">
                                <div><p className="text-[12.5px] font-black text-black">{tz("开卡申请")}</p><p className="mt-1 text-[11.5px] font-semibold text-[#6b7690]">{card.holderName}{tz("，首充 $")}{card.firstTopupUsd}{tz("，应付 ¥")}{card.dueYuan}</p></div>
                                {card.cardLast4 ? <span className="flex-none rounded-full bg-black px-2.5 py-1 text-[10.5px] font-black text-[#d4af37]">{tz("卡尾号 ••••")}{" "}{card.cardLast4}</span> : null}
                              </div>
                              <div className="mt-2 grid grid-cols-3 gap-1.5 text-[10.5px] font-bold text-[#43536e]">
                                <span className="rounded-[10px] bg-[#f2f6fc] px-2 py-1.5">{tz("状态")}<br /><b className="text-black">{card.status}</b></span>
                                <span className="rounded-[10px] bg-[#f2f6fc] px-2 py-1.5">{tz("支付")}<br /><b className="text-black">{card.paymentStatus}</b></span>
                                <span className="rounded-[10px] bg-[#f2f6fc] px-2 py-1.5">{tz("履约")}<br /><b className="text-black">{card.fulfillmentStatus}</b></span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    {o.status === "待支付" ? (
                      <div className="mt-3 rounded-[16px] border-2 border-[#e6d29a] bg-[#fffaf0] p-3.5">
                        <p className="text-[12.5px] font-semibold leading-relaxed text-[#6b5518]">{tz("请在30分钟内完成支付，超时订单自动取消")}</p>
                        {["xunhu", "alipay_wap", "zpay", "zpay_alipay", "zpay_wxpay", "epay_alipay", "epay_wxpay", "bbpay", "stripe"].includes(o.paymentMethod) ? (
                          <>
                            {lookupPayMessages[o.id] ? <p role="alert" className="mt-2 text-[12.5px] font-bold text-[#b91c1c]">{lookupPayMessages[o.id]}</p> : null}
                            <button type="button" aria-label={tf("订单 {0} 去支付", o.id)} disabled={lookupPayPendingId === o.id} onClick={() => void startLookupPayment(o)} className="jelly-press mt-3 w-full rounded-full border-[2.5px] border-black bg-black py-2.5 text-[13px] font-black text-white disabled:opacity-50">{lookupPayPendingId === o.id ? tz("正在跳转…") : tz("去支付")}</button>
                          </>
                        ) : null}
                      </div>
                    ) : null}
                    {o.status === "已提交" && usdtEngine && o.paymentMethod === "usdt" ? (
                      <button type="button" onClick={() => setUsdtSheet({ kind: "order", id: o.id, email: lkEmail.trim(), secret: lkPass })} className="jelly-press mt-2 w-full rounded-full border-[2.5px] border-black bg-black py-2.5 text-[13px] font-black text-white">{t("usdt.open_sheet", "打开 USDT 付款")}</button>
                    ) : o.status === "已提交" && !o.paymentMethod.startsWith("agent_qr") ? <p className="mt-2 rounded-[14px] bg-[#f2f6fc] p-3 text-[12.5px] leading-relaxed text-[#43536e]">{o.paymentMethod === "usdt" ? t("orders.pay_hint_usdt", "请按订单金额完成 USDT 转账：选对网络，网络费用需要你自己承担，选错网络可能会丢失。") : t("orders.pay_hint_alipay", "请按订单金额完成支付宝付款，付款后等待确认。")}</p> : null}
                    <SelfCollectOrderExtras enabled={scOn} orderId={o.id} email={lkEmail.trim()} password={lkPass} />
                    <GptOrderActions order={o} email={lkEmail} lookupPassword={lkPass} onChanged={() => lookupMut.mutate()} />
                    {o.couponHold ? <p className="mt-2 rounded-[14px] border-2 border-amber-300 bg-amber-50 p-3 text-[12.5px] font-semibold leading-relaxed text-amber-900">{t("orders.coupon_hold_notice", "本单优惠需要人工审核，正在审核中，审核通过后会继续办理，请稍等。")}</p> : null}
                    {o.holdStatus === "confirm_pending" || o.fulfillmentStatus === "等顾客确认" ? <p className="mt-2 rounded-[14px] border-2 border-amber-300 bg-amber-50 p-3 text-[12.5px] font-semibold leading-relaxed text-amber-900">{tz("等顾客确认：我们给你的邮箱发了一封确认邮件，点邮件里的「确认发货」后马上发货（链接 24 小时内有效）。")}</p> : null}
                    {o.emailAnomaly ? (
                      <div className="mt-3 rounded-[14px] border-2 border-red-200 bg-red-50 p-3">
                        <p className="text-[12.5px] font-semibold leading-relaxed text-red-900">{t("orders.email_anomaly_notice", "交付邮件没能送到这个邮箱。请联系客服处理，客服会帮你核对邮箱并重新发送。")}</p>
                        {aiOn ? <button type="button" onClick={() => openAi(tz("没收到交付邮件"))} className="jelly-press mt-2 text-[12.5px] font-black text-red-900 underline">{tz("联系客服")} →</button> : null}
                      </div>
                    ) : null}
                    {o.canNudge && o.status !== "已交付" && o.status !== "已退款" ? (
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button type="button" onClick={async () => { const r = await api.customerNudgeOrder({ orderId: o.id, email: lkEmail, lookupPassword: lkPass }); if (r.ok) setNudgeMsg({ ...nudgeMsg, [o.id]: t("orders.nudge_done", "已帮你催了，正在加急处理中。") }); else if (r.reason === "cooldown") { const tpl = t("orders.nudge_cooldown", "刚刚已经催过了，请 {remain} 后再试。"); const remain = r.remainingMin >= 60 ? tf("{0} 小时 {1}", Math.floor(r.remainingMin / 60), r.remainingMin % 60 ? tf("{0} 分钟", r.remainingMin % 60) : "").trim() : tf("{0} 分钟", r.remainingMin); setNudgeMsg({ ...nudgeMsg, [o.id]: tpl.replace("{remain}", remain) }); } else setNudgeMsg({ ...nudgeMsg, [o.id]: tz("暂时不能催，请稍后再试。") }); lookupMut.mutate(); }} className="jelly-press rounded-full border-2 border-black bg-white px-4 py-2 text-[12.5px] font-black">{t("orders.nudge_btn", "催一下")}</button>
                        {o.nudgeCooldownRemainingMin && o.nudgeCooldownRemainingMin > 0 ? <span className="text-[11.5px] font-semibold text-[#6b7690]">{t("orders.nudge_cooldown", "刚刚已经催过了，请 {remain} 后再试。").replace("{remain}", o.nudgeCooldownRemainingMin >= 60 ? tf("{0} 小时", Math.floor(o.nudgeCooldownRemainingMin / 60)) : tf("{0} 分钟", o.nudgeCooldownRemainingMin))}</span> : null}
                        {nudgeMsg[o.id] ? <span className="text-[12px] font-semibold text-[#43536e]">{nudgeMsg[o.id]}</span> : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {section === "card" && cardStage === "payment" && (
          <div>
            <button type="button" onClick={() => { setCardStage("form"); setCardSubmitted(null); }} className="jelly-press text-sm font-semibold" style={{ color: "var(--xp-blue-text)" }}>‹ {t("pay.back", "返回修改")}</button>
            <h1 className="font-display mt-3 text-[28px] font-black leading-none">{t("pay.title", "付款")}</h1>
            {cardSubmitted ? (
              <div className="mt-5 rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                <div className="jelly mb-3 flex h-[54px] w-[54px] items-center justify-center rounded-[18px] border-[2.5px] text-[22px]" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: GOLD_DEEP }}>✓</div>
                <h2 className="font-display text-[18px] font-black">{t("pay.submitted_title", "订单已提交")}</h2>
                <p className="mt-2 text-[13px] leading-relaxed text-[#6b7690]">{cardSubmitted.kind === "apply" ? t("card.apply_ok", "申请已提交，付款确认后会自动开卡。开卡成功会发邮件通知你，完整卡信息在「查看我的卡」里看。") : t("card.recharge_ok", "充值申请已提交，付款确认后会到账。")}</p>
                <p className="font-display mt-3 text-[14px] font-black">{cardSubmitted.id} {" "}{tz("· 已提交")}</p>
                {cardSubmitted.usdt ? <button type="button" onClick={() => setUsdtSheet(cardSubmitted.usdt!)} className="jelly-press mt-3 w-full rounded-full border-[2.5px] py-3 text-[14.5px] font-black" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: "var(--xp-btn-border)", boxShadow: "var(--xp-btn-shadow)" }}>{t("usdt.open_sheet", "打开 USDT 付款")}</button> : null}
                <button type="button" onClick={() => { setCardStage("form"); setCardSubmitted(null); }} className="jelly-press mt-4 w-full rounded-full border-[2.5px] border-black bg-black py-3.5 text-[15px] font-black text-white shadow-[0_7px_0_#3d3d3d]">{tz("完成")}</button>
              </div>
            ) : (
              <div className="mt-5 space-y-4">
                <div className="rounded-[24px] border-2 border-[#dde4ef] bg-white p-4">
                  <h2 className="font-display text-[15px] font-black">{t("pay.summary_title", "订单内容")}</h2>
                  {cardTab === "apply" ? (
                    <>
                      <p className="mt-2 text-[13px] leading-relaxed text-[#43536e]">{t("card.apply_title", "申请开卡")} · {holder} {" "}{tz("· 第一次充值 $")}{topup}</p>
                      <p className="font-display mt-2 text-[18px] font-black">¥{cardQuote?.dueYuan ?? 0}</p>
                      {cardQuote ? <p className="mt-1 text-[12px] text-[#6b7690]">{t("pay.rate_label", "本单汇率")} 1 USDT ≈ ¥{cardQuote.rate}</p> : null}
                    </>
                  ) : (
                    <div className="mt-3 space-y-2">
                      <div className="flex items-baseline justify-between gap-3"><span className="text-[12px] font-bold text-[#6b7690]">{t("pay.recharge_amount_label", "充值金额")}</span><span className="font-display text-[18px] font-black">¥{reAmt}</span></div>
                      {cardQuote ? <div className="flex items-baseline justify-between gap-3"><span className="text-[12px] font-bold text-[#6b7690]">{t("pay.rate_label", "本单汇率")}</span><span className="text-[13px] font-black">1 USDT ≈ ¥{cardQuote.rate}</span></div> : null}
                      {cardPayMethod === "usdt" && cardQuote?.usdtAmount ? <div className="flex items-baseline justify-between gap-3 rounded-[14px] border-2 border-black bg-black px-3 py-2.5"><span className="text-[12px] font-bold text-white/80">{t("pay.card_usdt_amount_label", "应付与到账金额")}</span><span className="font-display text-[16px] font-black text-[#e3c766]">{cardQuote.usdtAmount} USDT</span></div> : null}
                      {cardPayMethod !== "usdt" ? <div className="flex items-baseline justify-between gap-3"><span className="text-[12px] font-bold text-[#6b7690]">{t("pay.card_recharge_due_label", "应付")}</span><span className="font-display text-[16px] font-black">¥{cardQuote?.dueYuan ?? reAmt}</span></div> : null}
                      {cardPayMethod !== "usdt" && cardQuote?.rate && Number(cardQuote.rate) > 0 ? <div className="flex items-baseline justify-between gap-3"><span className="text-[12px] font-bold text-[#6b7690]">{t("pay.card_recharge_arrival_label", "到账")}</span><span className="font-display text-[16px] font-black">${(Number(reAmt) / Number(cardQuote.rate)).toFixed(2)}</span></div> : null}
                      <p className="text-[11.5px] leading-relaxed text-[#6b7690]">{cardPayMethod === "usdt" ? t("card.recharge_cny_hint", "按人民币填写要充的金额，应付 USDT 会按本单汇率自动换算。") : t("card.recharge_alipay_hint", "按人民币付款，到账美元会按本单汇率自动换算。")}</p>
                    </div>
                  )}
                </div>
                {cardPayMethod === "usdt" && usdtEngine ? (
                  <div className="rounded-[24px] border-2 border-black bg-black p-4 text-[13px] font-semibold leading-relaxed text-white">
                    {t("usdt.after_order", "下单后在付款弹窗里选网络，按页面显示的精确金额转账（每笔订单金额都不一样），转完自动确认，不用填哈希。")}
                  </div>
                ) : cardPayMethod === "usdt" ? (
                  <div className="rounded-[24px] border-2 border-black bg-black p-4 text-white">
                    <NetworkSelector networks={cardNetworks} selectedKey={selectedCardNetwork?.key ?? ""} onChange={setCardNetwork} label={t("pay.network_label", "转账网络")} hint={selectedCardNetwork?.hint || t("pay.network_select_hint", "请务必选对这个网络再转账")} />
                    <p className="mt-4 text-[12px] font-bold opacity-80">{t("pay.card_usdt_amount_label", "应付与到账金额")}</p>
                    <p className="font-display text-[26px] font-black leading-tight">{cardQuote?.usdtAmount ?? ""} USDT</p>
                    <p className="mt-3 text-[12px] font-bold opacity-80">{t("pay.usdt_address_label", "收款地址")}</p>
                    <div className="mt-1 flex items-center gap-2 rounded-[14px] bg-white/10 p-3">
                      <span className="min-w-0 flex-1 break-all text-[12px] font-semibold">{selectedCardNetwork?.address ?? ""}</span>
                      <button type="button" onClick={() => { void navigator.clipboard?.writeText(selectedCardNetwork?.address ?? ""); setCardCopied(true); setTimeout(() => setCardCopied(false), 1500); }} className="jelly-press flex-none rounded-full bg-white px-3 py-1.5 text-[12px] font-black text-black">{cardCopied ? t("pay.copied", "已复制") : t("pay.copy", "复制")}</button>
                    </div>
                    <div className="mt-3 rounded-[14px] border border-[#ecd28a] bg-[#2a2108] p-3 text-[12.5px] font-semibold leading-relaxed text-[#f3d98a]">
                      <p className="font-display font-black">{t("pay.network_warn_title", "转账前请确认")}</p>
                      <p className="mt-1">{t("pay.network_warn", "请选对网络；网络费用需要你自己承担；选错网络或填错地址，可能会丢失这笔 USDT。")}</p>
                    </div>
                    <div className="mt-4 rounded-[14px] border border-[#ecd28a] bg-[#2a2108] p-3 text-[12.5px] font-semibold leading-relaxed text-[#f3d98a]">
                      <p className="font-display font-black">{tz("不用填交易哈希")}</p>
                      <p className="mt-1">{usdtAfterPay}</p>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-[24px] border-2 border-[#dde4ef] bg-white p-4">
                    <p className="text-[12px] font-bold text-[#6b7690]">{t("pay.alipay_receiver_label", "收款信息")}</p>
                    <p className="font-display mt-1 text-[16px] font-black">{cardQuote?.alipayReceiver ?? ""}</p>
                    <p className="mt-1 text-[12.5px] leading-relaxed text-[#6b7690]">{cardQuote?.alipayNote ?? ""}</p>
                    {cardQuote?.alipayQrUrl ? (
                      <div className="mt-3 flex h-[150px] items-center justify-center rounded-[18px] bg-white p-[3px]">
                        <img src={cardQuote.alipayQrUrl} alt={tz("支付宝收款码")} className="h-36 w-36 rounded-[14px] bg-white object-contain" />
                      </div>
                    ) : (
                      <div className="mt-3 flex h-[150px] items-center justify-center rounded-[18px] border-[2.5px] border-dashed border-[#bcdcff] bg-[#e8f3ff] p-4 text-center text-[12.5px] font-semibold leading-relaxed" style={{ color: "var(--xp-blue-text)" }}>{t("pay.qr_placeholder", "收款码会在这里显示，付款时请备注收货邮箱。")}</div>
                    )}
                    <AlipayLinkButton url={cardQuote?.alipayUrl ?? ""} label={t("pay.alipay_link_label", "点击链接去支付宝支付")} />
                    <p className="font-display mt-3 text-[18px] font-black">{tz("应付 ¥")}{cardQuote?.dueYuan ?? 0}</p>
                    <label className="mt-3 block">
                      <span className="text-[12px] font-bold text-[#43536e]">{t("pay.proof_alipay_label", "商户订单号（JYM_B_开头）")}</span>
                      <input aria-label={t("pay.proof_alipay_label", "商户订单号（JYM_B_开头）")} value={cardProof} onChange={(e) => setCardProof(e.target.value)} placeholder={t("pay.proof_alipay_placeholder", "付款完成后，把 JYM_B_ 开头的商户订单号填到这里，注意不是支付宝交易号")} className="mt-2 w-full rounded-[16px] border-2 border-[#dde4ef] bg-white px-4 py-3 text-sm font-semibold text-black placeholder:text-[#98a2b8]" />
                    </label>
                  </div>
                )}
                {cardPayMsg ? <p className="rounded-[16px] border-2 border-[#bcdcff] bg-[#e8f3ff] p-3 text-[13px] font-semibold" style={{ color: "var(--xp-blue-text)" }}>{cardPayMsg}</p> : null}
                <button type="button" disabled={applyCardMut.isPending || rechargeMut.isPending} onClick={submitCardPay} className="jelly-press w-full rounded-full border-[2.5px] px-6 py-3.5 text-[15px] font-black disabled:opacity-50" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: "var(--xp-btn-border)", boxShadow: "var(--xp-btn-shadow)" }}>{t("pay.submit_order", "提交订单")}</button>
              </div>
            )}
          </div>
        )}

        {section === "card" && cardStage === "form" && (
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#6b7690]">{agentBranding?.storeName || siteName()}</p>
            <h1 className="font-display metal-title mt-1 text-[36px] font-black leading-none">{t("card.title", "虚拟卡")}</h1>
            <div className="mt-4 flex rounded-full border-2 border-[#d3dce9] bg-[#e9eef6] p-1">
              {(["apply", "recharge", "view"] as const).map((k) => (
                <button key={k} type="button" onClick={() => { setCardTab(k); setCardMsg(""); setReMsg(""); }} className="jelly-press flex-1 rounded-full py-2.5 text-sm font-bold" style={cardTab === k ? { background: "var(--xp-surface-3)", color: "var(--xp-text)", boxShadow: "0 5px 14px rgba(0,0,0,0.45)" } : { color: "#6b7690" }}>{k === "apply" ? t("card.apply_tab", "申请开卡") : k === "recharge" ? t("card.recharge_tab", "余额充值") : t("card.view_tab", "查看我的卡")}</button>
              ))}
            </div>

            <div className="relative mt-5 overflow-hidden rounded-[26px] text-white" style={{ background: "linear-gradient(135deg,#18181b 0%,#0a0a0c 55%,#141417 100%)", border: "1px solid rgba(255,255,255,0.14)", boxShadow: "0 22px 44px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.08)" }}>
              {/* 右侧几何线条装饰 */}
              <svg className="pointer-events-none absolute right-0 top-0 h-full w-[130px]" viewBox="0 0 130 230" preserveAspectRatio="xMaxYMid slice" fill="none" stroke="rgba(255,255,255,0.13)" strokeWidth="1" aria-hidden="true">
                <path d="M130 34 L72 88 L130 142" />
                <path d="M130 58 L94 88 L130 118" />
                <path d="M130 156 L84 200" opacity="0.7" />
                <path d="M102 230 L130 202" opacity="0.7" />
                <path d="M46 230 L130 146" opacity="0.4" />
              </svg>
              <div className="relative px-5 pb-5 pt-5">
                <div className="flex items-start justify-between">
                  <span className="text-[26px] font-black uppercase leading-none" style={{ letterSpacing: "0.16em", background: "linear-gradient(180deg,#f8fafc 0%,#c9cfd9 45%,#969eae 52%,#e4e8ee 100%)", WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent" }}>AI BASE</span>
                  <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#c9ced8" strokeWidth="2" strokeLinecap="round" className="mt-1 opacity-90" aria-hidden="true">
                    <path d="M6.5 9.5a5.5 5.5 0 0 1 0 5" />
                    <path d="M9.8 7a9.5 9.5 0 0 1 0 10" />
                    <path d="M13 4.6a13.5 13.5 0 0 1 0 14.8" />
                    <path d="M16.2 2.4a17.5 17.5 0 0 1 0 19.2" />
                  </svg>
                </div>
                <div className="mt-5">
                  <svg width="48" height="38" viewBox="0 0 48 38" aria-hidden="true">
                    <defs>
                      <linearGradient id="emvChipGrad" x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0" stopColor="#eef1f5" />
                        <stop offset="0.45" stopColor="#b4bac4" />
                        <stop offset="0.55" stopColor="#ccd2da" />
                        <stop offset="1" stopColor="#e7ebf0" />
                      </linearGradient>
                    </defs>
                    <rect x="1.5" y="1.5" width="45" height="35" rx="7" fill="url(#emvChipGrad)" stroke="#848b97" strokeWidth="1.2" />
                    <path d="M1.5 13 H46.5 M1.5 25 H46.5 M17 1.5 V13 M17 25 V36.5 M31 1.5 V13 M31 25 V36.5" stroke="#848b97" strokeWidth="1.1" fill="none" />
                    <rect x="17" y="13" width="14" height="12" rx="2.5" fill="none" stroke="#848b97" strokeWidth="1.1" />
                  </svg>
                </div>
                <p className="font-display mt-4 text-[20px] font-bold" style={{ letterSpacing: "0.14em" }}>
                  <span className="text-[#cfd5dd]">••••&nbsp;&nbsp;••••&nbsp;&nbsp;••••&nbsp;&nbsp;</span><span className="text-white">4821</span>
                </p>
                <div className="mt-4 flex items-end justify-between">
                  <div>
                    <p className="text-[9px] font-semibold uppercase text-[#8b91a0]" style={{ letterSpacing: "0.22em" }}>Expiry</p>
                    <p className="mt-1 text-[15px] font-bold text-[#eef1f5]" style={{ letterSpacing: "0.08em" }}>12/28</p>
                  </div>
                  <div className="text-right">
                    <p className="text-[9px] font-semibold uppercase text-[#8b91a0]" style={{ letterSpacing: "0.22em" }}>Cardholder</p>
                    <p className="mt-1 text-[15px] font-bold uppercase text-[#eef1f5]" style={{ letterSpacing: "0.08em" }}>Alex R.</p>
                  </div>
                </div>
              </div>
            </div>

            {cardTab === "view" ? <CardViewPanel t={t} /> : cardTab === "apply" ? (
              <div className="mt-4 rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                <h2 className="font-display text-[15px] font-black">{t("card.apply_title", "申请开卡")}</h2>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{t("card.apply_desc", "开卡费 ¥30。填好资料、完成付款并提交后，付款确认通过会自动开卡，开卡成功会发邮件通知你，完整卡号在「查看我的卡」里看。").replace("$5", `$${openMinUsd}`)}</p>
                <div className="mt-3 rounded-[16px] border-2 border-[#e6d29a] bg-[#fdf8ea] p-3 text-[12.5px] font-semibold leading-relaxed text-[#6b5518]">{t("card.after_pay_note", "付款确认后，我们会自动为你开卡并发邮件通知你。为了安全，完整卡号、有效期和 CVV 不写在邮件里，请用持卡人姓名和证件号在「查看我的卡」里看。请记住你填的证件号。")}</div>
                <div className="mt-3 space-y-2.5">
                  <label className="block"><span className="sr-only">{t("card.holder_label", "持卡人姓名")}</span><input aria-label={t("card.holder_label", "持卡人姓名")} value={holder} onChange={(e) => setHolder(e.target.value)} placeholder={t("card.holder_label", "持卡人姓名")} className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                  <label className="block"><span className="sr-only">{t("card.id_label", "证件号码")}</span><input aria-label={t("card.id_label", "证件号码")} value={idNum} onChange={(e) => setIdNum(e.target.value)} placeholder={t("card.id_label", "证件号码")} className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                  <label className="block"><span className="sr-only">{t("card.phone_label", "手机号")}</span><input aria-label={t("card.phone_label", "手机号")} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t("card.phone_label", "手机号")} className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                  <EmailCaution text={t("email.warning_line", "卡密和交付内容只发到这个邮箱，填错无法补发，请仔细核对。")} />
                  <label className="block"><span className="sr-only">{t("card.email_label", "收货邮箱")}</span><input aria-label={t("card.email_label", "收货邮箱")} type="email" value={cardEmail} onChange={(e) => setCardEmail(e.target.value)} placeholder={t("card.email_label", "收货邮箱")} className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                  <label className="block"><span className="sr-only">{t("email.confirm_label", "再次输入邮箱")}</span><input aria-label={t("email.confirm_label", "再次输入邮箱")} type="email" value={cardEmailConfirm} onChange={(e) => setCardEmailConfirm(e.target.value)} placeholder={t("email.confirm_placeholder", "再输一次邮箱，必须完全一致")} className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                  {cardEmailConfirm.length > 0 && cardEmail.trim() !== cardEmailConfirm.trim() ? <p className="text-[12.5px] font-bold text-[#b91c1c]">{t("email.mismatch", "两次输入的邮箱不一致，请仔细核对后再提交。")}</p> : null}
                  <label className="block"><span className="sr-only">{t("card.topup_label", "第一次充值（美元）")}</span><input aria-label={t("card.topup_label", "第一次充值（美元）")} type="number" min={openMinUsd} value={topup} onChange={(e) => setTopup(e.target.value)} placeholder={t("card.topup_label", "第一次充值（美元）")} className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                  <p className="text-[12px] leading-relaxed text-[#6b7690]">{t("card.open_min_hint", "第一次充值至少 ${min}").replace("{min}", String(openMinUsd))}</p>
                  {kycFields.filter((f) => !["holder_name", "id_number", "phone", "email"].includes(f.key)).map((f) => (
                    f.type === "select" ? (
                      <label key={f.key} className="block"><span className="sr-only">{f.label}</span><select aria-label={f.label} value={kycVals[f.key] ?? ""} onChange={(e) => setKycVals({ ...kycVals, [f.key]: e.target.value })} className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3 text-sm font-semibold text-black"><option value="">{f.label}{f.required ? " *" : ""}</option>{(f.options ? f.options.split(",") : []).map((o) => o.trim()).filter(Boolean).map((o) => <option key={o} value={o}>{o}</option>)}</select></label>
                    ) : f.type === "checkbox" ? (
                      <label key={f.key} className="flex items-center gap-2 rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold text-black"><input type="checkbox" aria-label={f.label} checked={kycVals[f.key] === "1"} onChange={(e) => setKycVals({ ...kycVals, [f.key]: e.target.checked ? "1" : "" })} /><span>{f.label}{f.required ? " *" : ""}</span></label>
                    ) : (
                      <label key={f.key} className="block"><span className="sr-only">{f.label}</span><input aria-label={f.label} type={f.type === "date" ? "date" : "text"} value={kycVals[f.key] ?? ""} onChange={(e) => setKycVals({ ...kycVals, [f.key]: e.target.value })} placeholder={`${f.label}${f.required ? " *" : ""}`} className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                    )
                  ))}
                </div>
                <p className="mb-2 mt-5 text-[13px] font-bold text-[#43536e]">{t("detail.pay_title", "选择付款方式")}</p>
                <div className="grid grid-cols-2 gap-2.5">
                  {(["usdt", "alipay"] as const).map((m) => (
                    <button key={m} type="button" aria-label={m === "usdt" ? "USDT" : tz("支付宝")} onClick={() => setCardPayMethod(m)} className="jelly-press rounded-[20px] border-[2.5px] p-3.5 text-left" style={cardPayMethod === m ? { borderColor: GOLD, background: "var(--xp-selected-bg)" } : { borderColor: "#dbe3ef", background: "var(--xp-surface)" }}>
                      <span className="font-display block text-[14px] font-black">{m === "usdt" ? "USDT" : tz("支付宝")}</span><span className="mt-0.5 block text-[11.5px] text-[#6b7690]">{m === "usdt" ? usdtPickLabel : tz("付款后填写订单号")}</span>
                    </button>
                  ))}
                </div>
                {cardProofBlock}
                <button type="button" disabled={applyCardMut.isPending} onClick={goCardPay} className="jelly-press font-display mt-4 w-full rounded-full border-[2.5px] border-black bg-black py-3.5 text-[15px] font-black text-white shadow-[0_7px_0_#3d3d3d] disabled:opacity-50">{applyCardMut.isPending ? tz("正在提交…") : t("card.apply_btn", "去支付")}</button>
                {cardMsg ? <p className="mt-3 text-[13px] font-semibold" style={{ color: "var(--xp-blue-text)" }}>{cardMsg}</p> : null}
              </div>
            ) : (
              <div className="mt-4 rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                <h2 className="font-display text-[15px] font-black">{t("card.recharge_tab", "余额充值")}</h2>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{t("card.recharge_desc", "填持卡人姓名、证件号和卡号后四位（或完整卡号）和要充的人民币金额，选付款方式后去支付。应付 USDT 会按本单汇率换算成 4 位小数，方便核对。付款确认后金额会到账。")}</p>
                <div className="mt-3 space-y-2.5">
                  <EmailCaution text={t("email.warning_line", "卡密和交付内容只发到这个邮箱，填错无法补发，请仔细核对。")} />
                  <label className="block"><span className="sr-only">{t("card.email_label", "收货邮箱")}</span><input aria-label={t("card.email_label", "收货邮箱")} type="email" value={rechargeEmail} onChange={(e) => setRechargeEmail(e.target.value)} placeholder={t("card.email_label", "收货邮箱")} className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                  <label className="block"><span className="sr-only">{t("email.confirm_label", "再次输入邮箱")}</span><input aria-label={t("email.confirm_label", "再次输入邮箱")} type="email" value={rechargeEmailConfirm} onChange={(e) => setRechargeEmailConfirm(e.target.value)} placeholder={t("email.confirm_placeholder", "再输一次邮箱，必须完全一致")} className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                  {rechargeEmailConfirm.length > 0 && rechargeEmail.trim() !== rechargeEmailConfirm.trim() ? <p className="text-[12.5px] font-bold text-[#b91c1c]">{t("email.mismatch", "两次输入的邮箱不一致，请仔细核对后再提交。")}</p> : null}
                  {reByNumber ? (
                    <label className="block"><span className="sr-only">{t("card.card_no_label", "输入完整卡号")}</span><input aria-label={t("card.card_no_label", "输入完整卡号")} value={reNum} onChange={(e) => setReNum(e.target.value)} placeholder={t("card.card_no_label", "输入完整卡号")} className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                  ) : (
                    <>
                      <p className="text-[12px] leading-relaxed text-[#6b7690]">{tz("填开卡时的持卡人姓名、证件号和卡号后四位，用来找到你的卡。")}</p>
                      <label className="block"><span className="sr-only">{tz("持卡人姓名")}</span><input aria-label={tz("持卡人姓名")} value={reHolder} onChange={(e) => setReHolder(e.target.value)} placeholder={tz("持卡人姓名")} autoComplete="off" className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                      <label className="block"><span className="sr-only">{tz("开卡时填的证件号")}</span><input aria-label={tz("开卡时填的证件号")} value={reIdNum} onChange={(e) => setReIdNum(e.target.value)} placeholder={tz("开卡时填的证件号")} autoComplete="off" className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                      <label className="block"><span className="sr-only">{tz("卡号后四位")}</span><input aria-label={tz("卡号后四位")} inputMode="numeric" maxLength={4} value={reLast4} onChange={(e) => setReLast4(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder={tz("卡号后四位")} autoComplete="off" className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                    </>
                  )}
                  <button type="button" onClick={() => setReByNumber((v) => !v)} className="text-[12.5px] font-bold text-[#43536e] underline">{reByNumber ? tz("不知道完整卡号？用姓名、证件号和后四位") : tz("我有完整卡号")}</button>
                  <label className="block"><span className="sr-only">{t("card.amount_label", "充值金额（人民币 ¥）")}</span><input aria-label={t("card.amount_label", "充值金额（人民币 ¥）")} type="number" min={1} value={reAmt} onChange={(e) => setReAmt(e.target.value)} placeholder={t("card.amount_label", "充值金额（人民币 ¥）")} className="w-full rounded-[18px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold placeholder:text-[#98a2b8]" /></label>
                  <p className="text-[12px] leading-relaxed text-[#6b7690]">{t("card.recharge_cny_hint", "按人民币填写要充的金额，应付 USDT 会按本单汇率自动换算。")}{rechargeMinCny > 0 ? tf(" {0}。", t("card.recharge_min_hint", "本卡台充值起步 ¥{min}").replace("{min}", String(rechargeMinCny))) : ""}</p>
                </div>
                <p className="mb-2 mt-5 text-[13px] font-bold text-[#43536e]">{t("detail.pay_title", "选择付款方式")}</p>
                <div className="grid grid-cols-2 gap-2.5">
                  {(["usdt", "alipay"] as const).map((m) => (
                    <button key={m} type="button" aria-label={m === "usdt" ? "USDT" : tz("支付宝")} onClick={() => setCardPayMethod(m)} className="jelly-press rounded-[20px] border-[2.5px] p-3.5 text-left" style={cardPayMethod === m ? { borderColor: GOLD, background: "var(--xp-selected-bg)" } : { borderColor: "#dbe3ef", background: "var(--xp-surface)" }}>
                      <span className="font-display block text-[14px] font-black">{m === "usdt" ? "USDT" : tz("支付宝")}</span><span className="mt-0.5 block text-[11.5px] text-[#6b7690]">{m === "usdt" ? usdtPickLabel : tz("付款后填写订单号")}</span>
                    </button>
                  ))}
                </div>
                {cardProofBlock}
                <button type="button" disabled={rechargeMut.isPending} onClick={goCardPay} className="jelly-press font-display mt-4 w-full rounded-full border-[2.5px] border-black bg-black py-3.5 text-[15px] font-black text-white shadow-[0_7px_0_#3d3d3d] disabled:opacity-50">{rechargeMut.isPending ? tz("正在提交…") : t("card.recharge_btn", "去支付")}</button>
                {reMsg ? <div className="mt-3 rounded-[18px] border-2 border-[#d9d9d9] bg-[#f4f4f4] p-3.5 text-[12.5px] font-semibold leading-relaxed text-[#333]">{reMsg}</div> : null}
              </div>
            )}
          </div>
        )}

        {section === "activities" && !openArticle && (
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#6b7690]">{agentBranding?.storeName || siteName()}</p>
            <h1 className="font-display metal-title mt-1 text-[36px] font-black leading-none">{t("activities.title", "活动")}</h1>
            <p className="mt-2 text-[13px] leading-relaxed text-[#6b7690]">{t("activities.subtitle", "不定期更新：薅羊毛、经验分享和实用知识")}</p>
            <div className="mt-5 space-y-4">
              {activityArticles.map((a) => {
                const src = coverSrc(a);
                return (
                  <button key={a.id} type="button" aria-label={a.title} onClick={() => setOpenArticle(a)} className="jelly-press block w-full overflow-hidden rounded-[26px] border-2 border-[#dde4ef] bg-white text-left shadow-[0_8px_0_rgba(16,24,40,0.05),0_14px_26px_rgba(10,20,50,0.07)]">
                    {src ? <img src={src} alt={a.title} className="h-[168px] w-full object-cover" /> : <span className="block h-[168px] w-full" style={{ background: a.id % 2 ? "linear-gradient(140deg,#000,#3a2f12)" : "linear-gradient(140deg,#8ecfff,#cfe9ff)" }} />}
                    <span className="block p-4">
                      <span className="flex items-center gap-2">
                        <span className="rounded-full border-[1.5px] border-[#ecd28a] bg-[#fdf3d7] px-2 py-0.5 text-[10.5px] font-extrabold text-[#7a5c10]">{a.category}</span>
                        {a.publishedLabel ? <span className="text-[11.5px] font-semibold text-[#98a2b8]">{a.publishedLabel}</span> : null}
                        <span className="text-[11.5px] font-semibold text-[#98a2b8]">{tz("约")}{" "}{a.readMinutes} {t("articles.minutes", "分钟")}</span>
                      </span>
                      <span className="font-display mt-2 block text-[17px] font-black leading-snug">{a.title}</span>
                      {a.excerpt ? <span className="mt-1.5 block text-[12.5px] leading-relaxed text-[#6b7690]">{a.excerpt}</span> : null}
                      <span className="mt-3 inline-flex rounded-full border-2 border-[#bcdcff] bg-[#e8f3ff] px-3 py-1.5 text-[12px] font-black" style={{ color: "var(--xp-blue-text)" }}>{t("activities.read", "看全文")} →</span>
                    </span>
                  </button>
                );
              })}
              {activityArticles.length === 0 ? <p className="rounded-[22px] border-2 border-[#dde4ef] bg-white p-5 text-[13px] font-semibold text-[#43536e]">{t("activities.empty", "暂时还没有活动，之后会不定期更新。")}</p> : null}
            </div>
          </div>
        )}

        {section === "activities" && openArticle && (
          <div>
            <button type="button" onClick={() => setOpenArticle(null)} className="jelly-press text-sm font-semibold" style={{ color: "var(--xp-blue-text)" }}>‹ {t("activities.back", "返回活动")}</button>
            <div className="mt-4 overflow-hidden rounded-[28px] border-2 border-[#dde4ef] bg-white">
              {coverSrc(openArticle) ? <img src={coverSrc(openArticle)!} alt={openArticle.title} className="h-[190px] w-full object-cover" /> : null}
              <div className="p-6">
                <p className="text-[11px] font-bold uppercase tracking-[0.14em]" style={{ color: "var(--xp-blue-text)" }}>{openArticle.category} · {openArticle.publishedLabel} {" "}{tz("· 约")}{" "}{openArticle.readMinutes} {t("articles.minutes", "分钟")}</p>
                <h2 className="font-display mt-2 text-[24px] font-black leading-tight">{openArticle.title}</h2>
                {openArticle.excerpt ? <p className="mt-3 text-[13px] leading-relaxed text-[#6b7690]">{openArticle.excerpt}</p> : null}
                <div className="my-4 border-t-2 border-[#eef1f6]" />
                <RichContent html={openArticle.content} />
              </div>
            </div>
          </div>
        )}

        {section === "me" && showAgent && (
          <div className="adm-partner">{/* 后台改版 L2：合作中心、批发商后台同用风格 B（theme.css .adm-partner，只换颜色变量） */}
            <button type="button" onClick={() => { setShowAgent(false); setAgentView("home"); }} className="jelly-press text-sm font-semibold" style={{ color: "var(--xp-blue-text)" }}>‹ {t("agent.back", "返回我的")}</button>
            <h1 className="font-display mt-3 text-[32px] font-black leading-none">{tz("合作中心")}</h1>
            <p className="mt-2 text-[13px] leading-relaxed text-[#6b7690]">{coopTab === "agent" ? (settings["agent_program_closed"] === "1" ? tz("合作计划已经结束，现在可以开你自己的 Q站。老合作伙伴还能登录合作后台，确认最后的结算。") : t("agent.subtitle", "分享你的专属链接，有订单就会有分成，每周结算一次。")) : tz("用管理员发给你的 API Key 登录，按批发价采购卡券，卡密直接在这里取走。")}</p>
            {partnersOn && wholesaleOn ? (
              <div role="tablist" aria-label={tz("合作中心")} className="mt-4 grid grid-cols-2 gap-1.5 rounded-[20px] border-2 border-[#dde4ef] bg-white p-1.5">
                <button type="button" role="tab" aria-selected={coopTab === "agent"} onClick={() => setCoopTab("agent")} className={`jelly-press rounded-[14px] px-3 py-2.5 text-[14px] font-black ${coopTab === "agent" ? "bg-black text-[#e3c766]" : "text-[#43536e]"}`}>{tz("合作")}</button>
                <button type="button" role="tab" aria-selected={coopTab === "wholesale"} onClick={() => openWholesaleTab()} className={`jelly-press rounded-[14px] px-3 py-2.5 text-[14px] font-black ${coopTab === "wholesale" ? "bg-black text-[#e3c766]" : "text-[#43536e]"}`}>{tz("批发合作")}</button>
              </div>
            ) : null}

            {coopTab === "agent" && agentView === "home" && (
              <div className="mt-5 space-y-3">
                {settings["agent_poster_url"] && settings["agent_program_closed"] !== "1" ? (
                  <img src={settings["agent_poster_url"]} alt={tz("合作招募海报")} className="block h-auto w-full rounded-[26px]" />
                ) : null}
                <button type="button" onClick={() => { setAgentView("apply"); setAgMsg(""); }} className="jelly-press flex w-full items-center justify-between rounded-[26px] border-2 border-[#dde4ef] bg-white p-5 text-left shadow-[0_8px_0_rgba(16,24,40,0.05)]">
                  <span><span className="font-display block text-[17px] font-black">{settings["agent_program_closed"] === "1" ? tz("开你自己的 Q站") : t("agent.entry_apply", "申请合作伙伴")}</span><span className="mt-1 block text-[12.5px] leading-relaxed text-[#6b7690]">{settings["agent_program_closed"] === "1" ? tz("合作计划已经结束。看看 Q站 是什么，和以前做合作伙伴有什么不一样。") : t("agent.entry_apply_desc", "填写申请表，审核通过后会发邮件通知你，并给你专属链接和合作密钥。")}</span></span><span className="font-display text-[20px] font-black text-[#98a2b8]">›</span>
                </button>
                <button type="button" onClick={() => { setAgentView("portal"); setAgPortalMsg(""); }} className="jelly-press flex w-full items-center justify-between rounded-[26px] border-2 border-black bg-black p-5 text-left text-white shadow-[0_8px_0_rgba(0,0,0,0.25)]">
                  <span><span className="font-display block text-[17px] font-black">{t("agent.entry_portal", "合作后台")}</span><span className="mt-1 block text-[12.5px] leading-relaxed text-white/70">{t("agent.entry_portal_desc", "输入你的合作密钥，查看专属链接、订单和每周结算。")}</span></span><span className="font-display text-[20px] font-black text-white/60">›</span>
                </button>
              </div>
            )}

            {coopTab === "agent" && agentView === "apply" && settings["agent_program_closed"] === "1" ? <AgentProgramClosedCard onBack={() => setAgentView("home")} /> : null}
            {coopTab === "agent" && agentView === "apply" && settings["agent_program_closed"] !== "1" && (
              <div className="mt-5 rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                <button type="button" onClick={() => setAgentView("home")} className="jelly-press text-[13px] font-semibold" style={{ color: "var(--xp-blue-text)" }}>‹ {t("agent.title", "合作中心")}</button>
                <h2 className="font-display mt-3 text-[20px] font-black">{t("agent.apply_title", "申请成为合作伙伴")}</h2>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{t("agent.apply_desc", "填好下面这份表，我们会认真看。审核需要一些时间，通过后会发邮件通知你。")}</p>
                <div className="mt-4 space-y-2.5">
                  <EmailCaution text={t("email.warning_line", "卡密和交付内容只发到这个邮箱，填错无法补发，请仔细核对。")} />
                  <label className="block"><span className="sr-only">{t("agent.apply_name_label", "你的姓名 / 称呼")}</span><input aria-label={t("agent.apply_name_label", "你的姓名 / 称呼")} value={agName} onChange={(e) => setAgName(e.target.value)} placeholder={`${t("agent.apply_name_label", "你的姓名 / 称呼")} *`} className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold text-black placeholder:text-[#98a2b8]" /></label>
                  <label className="block"><span className="sr-only">{t("agent.apply_email_label", "联系邮箱")}</span><input aria-label={t("agent.apply_email_label", "联系邮箱")} type="email" value={agEmail} onChange={(e) => setAgEmail(e.target.value)} placeholder={`${t("agent.apply_email_label", "联系邮箱")} *`} className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold text-black placeholder:text-[#98a2b8]" /></label>
                  <label className="block"><span className="sr-only">{t("email.confirm_label", "再次输入邮箱")}</span><input aria-label={t("email.confirm_label", "再次输入邮箱")} type="email" value={agEmailConfirm} onChange={(e) => setAgEmailConfirm(e.target.value)} placeholder={t("email.confirm_placeholder", "再输一次邮箱，必须完全一致") + " *"} className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold text-black placeholder:text-[#98a2b8]" /></label>
                  {agEmailConfirm.length > 0 && agEmail.trim().toLowerCase() !== agEmailConfirm.trim().toLowerCase() ? <p className="text-[12.5px] font-bold text-[#b91c1c]">{t("email.mismatch", "两次输入的邮箱不一致，请仔细核对后再提交。")}</p> : null}
                  <div>
                    <label className="block"><span className="sr-only">{tz("推特 X 用户名")}</span><input aria-label={tz("推特 X 用户名")} required value={agContact} onChange={(e) => setAgContact(e.target.value)} placeholder={tz("@后的账号名，如 yourname *")} className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold text-black placeholder:text-[#98a2b8]" /></label>
                    <p className="mt-1.5 px-1 text-[12px] font-semibold leading-relaxed text-[#6b7690]">{tz("请填写 @ 后的推特账号名（例如 @yourname），不要填昵称")}</p>
                  </div>
                  <label className="block"><span className="sr-only">{t("agent.apply_channel_label", "推广渠道 / 说明")}</span><textarea aria-label={t("agent.apply_channel_label", "推广渠道 / 说明")} value={agChannel} onChange={(e) => setAgChannel(e.target.value)} placeholder={`${t("agent.apply_channel_placeholder", "简单说说你打算在哪里、怎么推广，例如社群、朋友圈、短视频等")} *`} rows={4} className="w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold text-black placeholder:text-[#98a2b8]" /></label>
                  <fieldset className="rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5">
                    <legend className="sr-only">{tz("成为合作伙伴有门槛金额（不是免费的），具体金额审核时会告诉你。你是否接受？")}</legend>
                    <p className="text-sm font-black leading-relaxed text-black">{tz("成为合作伙伴有门槛金额（不是免费的），具体金额审核时会告诉你。你是否接受？")} *</p>
                    <div className="mt-2.5 flex flex-wrap gap-4 text-sm font-semibold text-black">
                      <label className="flex items-center gap-2"><input type="radio" name="ag-threshold" value="accept" checked={agThreshold === "accept"} onChange={() => setAgThreshold("accept")} className="h-4 w-4" />{tz("接受")}</label>
                      <label className="flex items-center gap-2"><input type="radio" name="ag-threshold" value="decline" checked={agThreshold === "decline"} onChange={() => setAgThreshold("decline")} className="h-4 w-4" />{tz("暂不接受")}</label>
                    </div>
                  </fieldset>
                  <label className="flex items-start gap-2.5 rounded-[18px] border-2 border-[#e6d29a] bg-[#fdf8ea] p-3.5 text-[12.5px] font-semibold leading-relaxed text-[#6b5518]"><input type="checkbox" aria-label={t("agent.apply_agreement", "我已了解合作说明")} checked={agAgree} onChange={(e) => setAgAgree(e.target.checked)} className="mt-0.5 h-4 w-4 flex-none" /><span>{t("agent.apply_agreement", "我已了解：审核通过后会获得专属链接和合作密钥；分成按已支付订单计算，每周结算一次；链接关闭后不再产生新的归因订单。")}{lang === "en" ? <> I have read and agree to the <a href="#/legal/agent" target="_blank" rel="noopener" className="underline" onClick={(e) => e.stopPropagation()}>Partner Sub-site Agreement</a>.</> : <>我已阅读并同意<a href="#/legal/agent" target="_blank" rel="noopener" className="underline" onClick={(e) => e.stopPropagation()}>《合作分站协议》</a>。</>}</span></label>
                </div>
                {agMsg ? <p className="mt-3 rounded-[16px] border-2 border-[#bcdcff] bg-[#e8f3ff] p-3 text-[13px] font-semibold leading-relaxed" style={{ color: "var(--xp-blue-text)" }}>{agMsg}</p> : null}
                <p className="mt-3 rounded-[16px] border-2 border-[#eef1f6] bg-[#f7f9fc] p-3 text-[12.5px] font-semibold leading-relaxed text-[#43536e]">{tz("我们会在 3 个工作日内审核你的申请。如果超过 3 个工作日没有收到反馈，请通过到项目主页提问 查询进度。发送前请确保你的推特账号可以接收陌生人私信。")}</p>
                <button type="button" disabled={agentApplyMut.isPending} onClick={() => {
                  if (!agName.trim()) { setAgMsg(t("agent.apply_failed", "提交没有成功，请把必填的内容填完整后再试一次。")); return; }
                  if (!EMAIL_RE.test(agEmail.trim())) { setAgMsg(t("email.format_invalid", "邮箱格式不对，请检查后重试。")); return; }
                  if (agEmail.trim().toLowerCase() !== agEmailConfirm.trim().toLowerCase()) { setAgMsg(t("email.mismatch", "两次输入的邮箱不一致，请仔细核对后再提交。")); return; }
                  if (!agContact.trim()) { setAgMsg(tz("请填写推特 X 用户名。")); return; }
                  if (!agChannel.trim()) { setAgMsg(t("agent.apply_failed", "提交没有成功，请把必填的内容填完整后再试一次。")); return; }
                  if (!agThreshold) { setAgMsg(tz("请选择是否接受合作门槛金额")); return; }
                  if (!agAgree) { setAgMsg(t("agent.apply_agreement_required", "请先看完上面的说明，勾选后再提交申请。")); return; }
                  agentApplyMut.mutate();
                }} className="jelly-press mt-4 w-full rounded-full border-[2.5px] px-6 py-3.5 text-[15px] font-black disabled:opacity-50" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: "var(--xp-btn-border)", boxShadow: "var(--xp-btn-shadow)" }}>{t("agent.apply_submit", "提交申请")}</button>
              </div>
            )}

            {coopTab === "agent" && agentView === "portal" && (
              <div className="mt-5">
                <button type="button" onClick={() => setAgentView("home")} className="jelly-press text-[13px] font-semibold" style={{ color: "var(--xp-blue-text)" }}>‹ {t("agent.title", "合作中心")}</button>
                {!agPortal ? (
                  <div className="mt-3 rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                    <h2 className="font-display text-[20px] font-black">{t("agent.portal_title", "合作后台")}</h2>
                    {keyLogin.open ? (
                      <>
                        <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{t("agent.portal_desc", "输入你的合作密钥，就能看到只属于你的链接、订单和结算。密钥只在你拿到的时候出现一次，请自己保存好。")}</p>
                        {keyLogin.until ? <p className="mt-2 rounded-[14px] border border-[#e6d29a] bg-[#fdf8ea] p-3 text-[12px] font-semibold leading-relaxed text-[#6b5518]">{tf("{0} 起（北京时间）不能再用密钥登录。请趁现在到合作伙伴登录页设好密码和验证器。", keyLogin.until)}{" "}<a href="#/partner" className="font-black underline">{tz("去设密码")}</a></p> : null}
                        <label className="mt-4 block"><span className="text-[12px] font-bold text-[#43536e]">{t("agent.portal_key_label", "合作密钥")}</span><input aria-label={t("agent.portal_key_label", "合作密钥")} type="password" value={agKeyInput} onChange={(e) => setAgKeyInput(e.target.value)} placeholder={t("agent.portal_key_placeholder", "输入你的合作密钥")} className="mt-2 w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold text-black placeholder:text-[#98a2b8]" /></label>
                        {agPortalMsg ? <p className="mt-3 rounded-[16px] border-2 border-[#fecaca] bg-[#fef2f2] p-3 text-[13px] font-semibold text-[#7f1d1d]">{agPortalMsg}</p> : null}
                        <button type="button" disabled={agentLoginMut.isPending || agKeyInput.trim().length < 4} onClick={() => agentLoginMut.mutate(agKeyInput)} className="jelly-press mt-4 w-full rounded-full border-[2.5px] border-black bg-black py-3.5 text-[15px] font-black text-white shadow-[0_7px_0_#3d3d3d] disabled:opacity-50">{t("agent.portal_login", "进入合作后台")}</button>
                      </>
                    ) : (
                      <>
                        <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{tz("合作密钥已经不能用来登录网页了。请用申请合作伙伴时的邮箱 + 密码 + 验证器登录。还没设过密码的，第一次登录时密码填旧密钥，按提示设新密码。")}</p>
                        <a href="#/partner" className="jelly-press mt-4 block w-full rounded-full border-[2.5px] border-black bg-black py-3.5 text-center text-[15px] font-black text-white shadow-[0_7px_0_#3d3d3d]">{tz("去合作伙伴登录页")}</a>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="mt-3 space-y-3">
                    <PartnerLegalPrompt keyArgs={{ secretKey: sessionStorage.getItem("sa-agent-key")?.trim() ?? "" }} lang={lang} />
                    <div className="rounded-[28px] border-2 border-black bg-black p-5 text-white">
                      <div className="flex items-start justify-between gap-3"><div><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-white/60">{agPortal.name}</p><h2 className="font-display mt-1 text-[20px] font-black">{t("agent.portal_link_label", "你的专属链接")}</h2></div><span className="flex-none rounded-full px-3 py-1 text-[11px] font-black" style={agPortal.linkEnabled ? { background: "#e3c766", color: "#000" } : { background: "#3f3f46", color: "#fff" }}>{agPortal.linkEnabled ? t("agent.portal_link_open", "链接已开启") : t("agent.portal_link_closed", "链接已关闭（暂停新的归因）")}</span></div>
                      <div className="mt-3 flex items-center gap-2 rounded-[16px] bg-white/10 p-3"><span className="min-w-0 flex-1 break-all text-[12.5px] font-semibold">{agPortal.link}</span><button type="button" onClick={() => { void navigator.clipboard?.writeText(agPortal.link); setAgCopied(true); setTimeout(() => setAgCopied(false), 1500); }} className="jelly-press flex-none rounded-full bg-white px-3 py-1.5 text-[12px] font-black text-black">{agCopied ? t("agent.portal_copied", "已复制") : t("agent.portal_copy", "复制链接")}</button></div>
                      <div className="mt-3 flex flex-wrap gap-2 text-[12px] font-bold text-white/80"><span className="rounded-full bg-white/10 px-3 py-1.5">{t("agent.portal_attribution", "归因时长")}{tz("：")}{agPortal.attributionLabel}</span><span className="rounded-full bg-white/10 px-3 py-1.5">{t("agent.portal_rates_goods", "商品分成")}{tz("：")}{agPortal.rates.goodsRatePct}%</span><span className="rounded-full bg-white/10 px-3 py-1.5">{t("agent.portal_rates_open", "开卡分成")}{tz("：")}{agPortal.rates.openCardRatePct}%</span><span className="rounded-full bg-white/10 px-3 py-1.5">{t("agent.portal_rates_recharge", "充值分成")}{tz("：")}{agPortal.rates.rechargeRatePct}%</span><span className="rounded-full bg-white/10 px-3 py-1.5">{t("agent.portal_clicks", "链接点击")}{tz("：")}{agPortal.clicks}</span></div>
                    </div>
                    <div role="tablist" aria-label={tz("合作后台")} className="grid grid-cols-3 gap-1.5 rounded-[20px] border-2 border-[#dde4ef] bg-white p-1.5">
                      {([
                        { id: "report" as const, label: tz("数据报表") },
                        { id: "income" as const, label: tz("收入明细") },
                        { id: "settlements" as const, label: tz("结算确认") },
                        { id: "pricing" as const, label: tz("商品定价") },
                        { id: "children" as const, label: tz("我的下级") },
                        { id: "branding" as const, label: tz("品牌设置") },
                        { id: "sourcing" as const, label: tz("选品池商品") },
                        ...(agScVisible ? [{ id: "selfcollect" as const, label: tz("自有收款") }] : []),
                        { id: "perm" as const, label: tz("权限和级别") },
                      ]).map((tab) => (
                        <button key={tab.id} type="button" role="tab" aria-selected={agentTab === tab.id} onClick={() => { setAgentTab(tab.id); if (tab.id === "settlements") { if (!agSettlements && !agSettlementLoading) void loadAgentSettlements(); } if (tab.id === "pricing") { if (agPrices.length === 0) void loadAgentPrices(); if (agGptPrices.length === 0) void loadAgentGptPrices(); } if (tab.id === "children") void loadAgentChildren(); if (tab.id === "branding") void loadAgentBranding(); if (tab.id === "sourcing") void loadAgentProducts(); }} className={`jelly-press rounded-[14px] px-2 py-2.5 text-[13px] font-black ${agentTab === tab.id ? "bg-black text-[#e3c766]" : "text-[#43536e]"}`}>{tab.label}</button>
                      ))}
                    </div>

                    {agentTab === "report" && (
                      <div className="space-y-3">
                        <div className="grid grid-cols-2 gap-2.5">
                          {[{ label: t("agent.portal_stats_total", "累计订单"), value: String(agPortal.stats.totalOrders) }, { label: t("agent.portal_stats_paid", "已支付订单"), value: String(agPortal.stats.paidOrders) }, { label: t("agent.portal_stats_commission", "佣金累计"), value: `¥${agPortal.stats.commissionAccrued}` }, { label: t("agent.portal_stats_pending", "待结算"), value: `¥${agPortal.stats.pendingSettlement}` }].map((c) => (<div key={c.label} className="rounded-[22px] border-2 border-[#dde4ef] bg-white p-4"><p className="text-[11px] font-bold text-[#6b7690]">{c.label}</p><p className="font-display mt-1 text-[22px] font-black">{c.value}</p></div>))}
                        </div>
                        <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                          <h3 className="font-display text-[16px] font-black">{t("agent.portal_streams_title", "分项佣金")}</h3>
                          <div className="mt-3 grid grid-cols-2 gap-2">
                            {[{ label: t("agent.portal_stream_goods", "商品"), s: agPortal.streams.goods }, { label: t("agent.portal_stream_open", "开卡"), s: agPortal.streams.openCard }, { label: t("agent.portal_stream_recharge", "充值"), s: agPortal.streams.recharge }, { label: tz("选品池"), s: agPortal.streams.sourced }, { label: tz("GPT 代充"), s: agPortal.streams.gpt }].map((x) => (<div key={x.label} className="rounded-[18px] border border-[#eef1f6] bg-[#f7f9fc] p-3"><p className="text-[12px] font-black">{x.label}</p><p className="mt-1 text-[11px] font-semibold text-[#6b7690]">{t("agent.portal_stream_count", "归因 {count} 笔").replace("{count}", String(x.s.count))}</p><p className="font-display mt-1 text-[16px] font-black">¥{x.s.commission}</p></div>))}
                          </div>
                          <p className="mt-3 text-[12.5px] font-semibold text-[#43536e]">{t("agent.portal_stats_pending", "待结算")} <span className="font-display text-[15px] font-black text-black">¥{agPortal.stats.pendingSettlement}</span></p>
                        </div>
                      </div>
                    )}

                    {agentTab === "income" && (
                      <div className="space-y-3">
                        <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                          <h3 className="font-display text-[17px] font-black">{tz("每单收入")}</h3>
                          {agPortal.orders.length === 0 ? <p className="mt-2 text-[12.5px] leading-relaxed text-[#6b7690]">{tz("暂时还没有订单收入。")}</p> : (
                            <div className="mt-3 space-y-2.5">
                              {agPortal.orders.map((order, index) => {
                                const product = order.productName ?? order.specName ?? (order.stream === "goods" ? tz("商品订单") : order.stream === "open_card" ? tz("开卡") : order.stream === "sourced" ? tz("选品池商品") : order.stream === "gpt_topup" ? tz("GPT 代充") : tz("充值"));
                                const okey = `${order.stream}:${order.id}`;
                                const orderMsg = agOrderMsg[okey];
                                const isBusy = agOrderBusyKey === okey;
                                return (
                                  <div key={`${order.idMasked}-${index}`} className="rounded-[18px] border border-[#e4e9f1] bg-[#f7f9fc] p-3.5">
                                    <div className="flex items-start justify-between gap-3">
                                      <div className="min-w-0"><p className="font-display break-all text-[13px] font-black">{order.displayRef || order.idMasked}</p><p className="mt-1 text-[12px] font-semibold text-[#43536e]">{product}</p></div>
                                      <span className="flex-none rounded-full bg-white px-2.5 py-1 text-[11px] font-black text-[#43536e]">{tz(order.status)}</span>
                                    </div>
                                    <p className="mt-1.5 text-[11.5px] text-[#6b7690]">{new Date(order.createdAt).toLocaleString()}</p>
                                    {(order.emailMasked || order.hasProof != null) && (
                                      <p className="mt-1 text-[11.5px] text-[#6b7690]">
                                        {order.emailMasked ? <span>{order.emailMasked}</span> : null}
                                        {order.emailMasked && order.hasProof != null ? <span> · </span> : null}
                                        {order.hasProof != null ? <span>{order.hasProof ? tz("有支付凭证") : tz("无支付凭证")}</span> : null}
                                      </p>
                                    )}
                                    <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[#dde4ef] pt-3 text-center">
                                      <div><p className="text-[10.5px] font-bold text-[#6b7690]">{tz("实付金额")}</p><p className="font-display mt-1 text-[14px] font-black">¥{Number(order.payableYuan).toFixed(2)}</p></div>
                                      {order.stream === "sourced" ? (
                                        <>
                                          <div><p className="text-[10.5px] font-bold text-[#6b7690]">{tz("平台抽成")}{" "}{order.platformRatePct ?? "0"}%</p><p className="font-display mt-1 text-[14px] font-black">{tz("（¥")}{order.platformCutYuan ?? "0"}{tz("）")}</p></div>
                                          <div><p className="text-[10.5px] font-bold text-[#6b7690]">{tz("合作伙伴应得")}</p><p className="font-display mt-1 text-[14px] font-black">{tz("（¥")}{order.commission}{tz("）")}</p></div>
                                        </>
                                      ) : (
                                        <>
                                          <div><p className="text-[10.5px] font-bold text-[#6b7690]">{tz("分成金额")}</p><p className="font-display mt-1 text-[14px] font-black">¥{Number(order.commission || 0).toFixed(2)}</p></div>
                                          <div><p className="text-[10.5px] font-bold text-[#6b7690]">{tz("差价金额")}</p><p className="font-display mt-1 text-[14px] font-black">{order.markup == null || Number(order.markup) === 0 ? "—" : `¥${Number(order.markup).toFixed(2)}`}</p></div>
                                        </>
                                      )}
                                    </div>
                                    {(order.canCancel || order.canEditProof) && agCancelConfirmKey !== okey && agProofEditKey !== okey ? (
                                      <div className="mt-3 flex flex-wrap gap-2">
                                        {order.canEditProof ? <button type="button" disabled={isBusy} onClick={() => { setAgProofEditKey(okey); setAgProofInput(""); setAgCancelConfirmKey(null); setAgOrderMsg((current) => ({ ...current, [okey]: { text: "", ok: true } })); }} className="jelly-press rounded-full border-2 border-black bg-white px-3.5 py-1.5 text-[12px] font-black disabled:opacity-50">{tz("修改凭证")}</button> : null}
                                        {order.canCancel ? <button type="button" disabled={isBusy} onClick={() => { setAgCancelConfirmKey(okey); setAgProofEditKey(null); setAgOrderMsg((current) => ({ ...current, [okey]: { text: "", ok: true } })); }} className="jelly-press rounded-full border-2 border-[#dc2626] bg-white px-3.5 py-1.5 text-[12px] font-black text-[#b91c1c] disabled:opacity-50">{tz("取消订单")}</button> : null}
                                      </div>
                                    ) : null}
                                    {agCancelConfirmKey === okey ? (
                                      <div className="mt-3 rounded-[14px] border border-[#fecaca] bg-[#fef2f2] p-3">
                                        <p className="text-[12.5px] font-bold leading-relaxed text-[#991b1b]">{tz("确认取消这笔订单吗？取消后客户就不能再付款了，这个操作不能撤销。")}</p>
                                        <div className="mt-2.5 flex flex-wrap gap-2">
                                          <button type="button" disabled={isBusy} onClick={() => void handleAgentCancelOrder(order)} className="jelly-press rounded-full bg-[#dc2626] px-4 py-2 text-[12.5px] font-black text-white disabled:opacity-50">{isBusy ? tz("取消中") : tz("确认取消")}</button>
                                          <button type="button" disabled={isBusy} onClick={() => setAgCancelConfirmKey(null)} className="jelly-press rounded-full border-2 border-[#dde4ef] bg-white px-4 py-2 text-[12.5px] font-black disabled:opacity-50">{tz("再想想")}</button>
                                        </div>
                                      </div>
                                    ) : null}
                                    {agProofEditKey === okey ? (
                                      <div className="mt-3 rounded-[14px] border border-[#dde4ef] bg-white p-3">
                                        <label className="block text-[12px] font-black text-[#43536e]">{tz("新的支付凭证")}
                                          <textarea aria-label={tz("新的支付凭证")} value={agProofInput} onChange={(event) => setAgProofInput(event.target.value)} rows={2} placeholder={tz("填付款交易号或链上交易哈希")} className="mt-2 w-full rounded-[12px] border-2 border-[#ccd5e2] bg-white px-3 py-2.5 text-[13px] font-bold text-black placeholder:text-[#98a2b8]" />
                                        </label>
                                        <p className="mt-1.5 text-[11.5px] font-semibold text-[#6b7690]">{tz("每笔订单只能改一次凭证，提交前核对好再保存。")}</p>
                                        <div className="mt-2.5 flex flex-wrap gap-2">
                                          <button type="button" disabled={isBusy} onClick={() => void handleAgentSaveProof(order)} className="jelly-press rounded-full bg-black px-4 py-2 text-[12.5px] font-black text-white disabled:opacity-50">{isBusy ? tz("保存中") : tz("保存凭证")}</button>
                                          <button type="button" disabled={isBusy} onClick={() => { setAgProofEditKey(null); setAgProofInput(""); }} className="jelly-press rounded-full border-2 border-[#dde4ef] bg-white px-4 py-2 text-[12.5px] font-black disabled:opacity-50">{tz("不改了")}</button>
                                        </div>
                                      </div>
                                    ) : null}
                                    {orderMsg && orderMsg.text ? <p role="status" className={`mt-2.5 text-[12px] font-bold ${orderMsg.ok ? "text-[#16794b]" : "text-[#b91c1c]"}`}>{orderMsg.text}</p> : null}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          <div className="mt-4 rounded-[18px] bg-black p-4 text-white">
                            <div className="grid grid-cols-3 gap-2 text-center">
                              <div><p className="text-[10.5px] font-bold text-white/60">{tz("分成合计")}</p><p className="font-display mt-1 text-[15px] font-black">¥{agentIncomeTotals.commission.toFixed(2)}</p></div>
                              <div><p className="text-[10.5px] font-bold text-white/60">{tz("差价合计")}</p><p className="font-display mt-1 text-[15px] font-black">¥{agentIncomeTotals.markup.toFixed(2)}</p></div>
                              <div><p className="text-[10.5px] font-bold text-[#e3c766]">{tz("总收入合计")}</p><p className="font-display mt-1 text-[15px] font-black text-[#e3c766]">¥{agentIncomeTotals.total.toFixed(2)}</p></div>
                            </div>
                          </div>
                        </div>
                        <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                          <h3 className="font-display text-[16px] font-black">{t("agent.portal_settlements_title", "每周结算")}</h3>
                          {agPortal.settlements.length === 0 ? <p className="mt-2 text-[12.5px] leading-relaxed text-[#6b7690]">{t("agent.portal_settlements_empty", "暂时还没有结算记录。每周结算后会出现在这里。")}</p> : (<div className="mt-3 space-y-2">{agPortal.settlements.map((s) => (<div key={s.id} className="flex items-center justify-between gap-3 rounded-[16px] border border-[#eef1f6] bg-[#f7f9fc] p-3 text-[12.5px]"><span><span className="font-display block font-black">{s.weekKey}</span><span className="text-[#6b7690]">{s.ordersCount} {" "}{tz("单 ·")}{" "}{tz(s.status)}<br />{t("agent.portal_stream_goods", "商品")} ¥{s.goodsTotal} · {t("agent.portal_stream_open", "开卡")} ¥{s.openCardTotal} · {t("agent.portal_stream_recharge", "充值")} ¥{s.rechargeTotal} {" "}{tz("· 选品池 ¥")}{s.sourcedTotal} {" "}{tz("· GPT 代充 ¥")}{s.gptTopupTotal}</span></span><span className="font-display font-black">¥{s.totalCommission}</span></div>))}</div>)}
                        </div>
                      </div>
                    )}

                    {agentTab === "settlements" && (
                      <div className="space-y-3">
                        <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                          <div className="flex items-start justify-between gap-3">
                            <div><h3 className="font-display text-[17px] font-black">{tz("结算确认")}</h3><p className="mt-1 text-[12.5px] leading-relaxed text-[#6b7690]">{tz("每周生成的结算单需要你确认后才会打款：选择结算方式，填写收款账户，点确认即可。")}</p></div>
                            <button type="button" onClick={() => void loadAgentSettlements()} disabled={agSettlementLoading} className="jelly-press flex-none rounded-full border-2 border-[#dde4ef] px-4 py-2 text-[12.5px] font-black disabled:opacity-50">{agSettlementLoading ? tz("加载中…") : tz("刷新")}</button>
                          </div>
                          {agSettlementMsg ? <p role="alert" className={`mt-3 rounded-[14px] p-3 text-[12.5px] font-bold ${agSettlementMsg === tz("结算单已确认") ? "bg-[#ecfdf5] text-[#065f46]" : "bg-[#fef2f2] text-[#991b1b]"}`}>{agSettlementMsg}</p> : null}
                          {agSettlementLoading && !agSettlements ? <p className="mt-4 text-[13px] font-semibold text-[#6b7690]">{tz("正在加载结算单…")}</p> : null}
                          {agSettlements && agSettlements.settlements.length === 0 ? <p className="mt-4 rounded-[16px] border-2 border-dashed border-[#dde4ef] p-6 text-center text-[12.5px] font-semibold text-[#6b7690]">{tz("暂时还没有结算单。每周结算后会出现在这里。")}</p> : null}
                          {selectedAgSettlementId == null ? (
                            <div className="mt-4 space-y-2.5">
                              {(agSettlements?.settlements ?? []).map((s) => {
                                const phase = agSettlementPhase(s);
                                return (
                                  <button key={s.id} type="button" onClick={() => openAgentSettlement(s)} className="jelly-press w-full rounded-[18px] border border-[#e4e9f1] bg-[#f7f9fc] p-4 text-left">
                                    <div className="flex items-center justify-between gap-3"><p className="font-display text-[13.5px] font-black">{s.weekKey}</p><span className={`flex-none rounded-full px-2.5 py-1 text-[10.5px] font-black ${phase === "paid" ? "bg-[#dcfce7] text-[#166534]" : phase === "confirmed" ? "bg-[#dbeafe] text-[#1e40af]" : "bg-[#fef3c7] text-[#92400e]"}`}>{agSettlementPhaseLabel(phase)}</span></div>
                                    <p className="mt-1.5 text-[12px] font-semibold leading-relaxed text-[#6b7690]">{s.ordersCount} {" "}{tz("单 · 商品 ¥")}{s.goodsTotal} {" "}{tz("· 开卡 ¥")}{s.openCardTotal} {" "}{tz("· 充值 ¥")}{s.rechargeTotal} {" "}{tz("· 选品池 ¥")}{s.sourcedTotal} {" "}{tz("· GPT 代充 ¥")}{s.gptTopupTotal}</p>
                                    <p className="font-display mt-2 text-[16px] font-black">{tz("佣金 ¥")}{s.totalCommission}</p>
                                  </button>
                                );
                              })}
                            </div>
                          ) : (() => {
                            const s = (agSettlements?.settlements ?? []).find((row) => row.id === selectedAgSettlementId);
                            if (!s) return <p className="mt-4 text-[13px] font-semibold text-[#6b7690]">{tz("结算单不存在，请返回后重新加载。")}</p>;
                            const phase = agSettlementPhase(s);
                            const activeMethods = (agSettlements?.methods ?? []).filter((m) => m.isActive === 1).sort((a, b) => a.sortOrder - b.sortOrder);
                            return (
                              <div className="mt-4 rounded-[20px] border border-[#e4e9f1] bg-[#f7f9fc] p-4">
                                <button type="button" onClick={() => { setSelectedAgSettlementId(null); setAgSettlementMsg(""); }} className="jelly-press text-[13px] font-bold" style={{ color: "var(--xp-blue-text)" }}>{tz("‹ 返回结算单列表")}</button>
                                <div className="mt-3 flex items-center justify-between gap-3"><h4 className="font-display text-[15px] font-black">{s.weekKey}</h4><span className={`flex-none rounded-full px-2.5 py-1 text-[10.5px] font-black ${phase === "paid" ? "bg-[#dcfce7] text-[#166534]" : phase === "confirmed" ? "bg-[#dbeafe] text-[#1e40af]" : "bg-[#fef3c7] text-[#92400e]"}`}>{agSettlementPhaseLabel(phase)}</span></div>
                                <div className="mt-3 grid grid-cols-2 gap-2">
                                  {[["商品佣金", s.goodsTotal], ["开卡佣金", s.openCardTotal], ["充值佣金", s.rechargeTotal], ["选品池佣金", s.sourcedTotal], ["GPT 代充佣金", s.gptTopupTotal], ["归因订单", tf("{0} 单", s.ordersCount)]].map(([label, value]) => (<div key={label} className="rounded-[14px] border border-[#eef1f6] bg-white p-3"><p className="text-[11px] font-bold text-[#6b7690]">{tz(String(label))}</p><p className="font-display mt-1 text-[14px] font-black">{label === "归因订单" ? value : `¥${value}`}</p></div>))}
                                </div>
                                <div className="mt-3 rounded-[14px] border border-[#eef1f6] bg-white p-3"><p className="text-[11px] font-bold text-[#6b7690]">{tz("佣金总额")}</p><p className="font-display mt-1 text-[20px] font-black">¥{s.totalCommission}</p></div>
                                {phase === "pending" ? (
                                  <div className="mt-4">
                                    <label className="block"><span className="text-[12px] font-bold text-[#43536e]">{tz("结算方式（必选）")}</span><select aria-label={tz("选择结算方式")} value={agPayoutMethod} onChange={(e) => setAgPayoutMethod(e.target.value)} className="mt-2 w-full rounded-[16px] border-2 border-[#dde4ef] bg-white px-4 py-3 text-sm font-semibold text-black"><option value="">{tz("请选择结算方式")}</option>{activeMethods.map((m) => <option key={m.id} value={m.name}>{m.name}{m.description ? tf("（{0}）", m.description) : ""}</option>)}</select></label>
                                    <label className="mt-3 block"><span className="text-[12px] font-bold text-[#43536e]">{tz("收款账户（必填）")}</span><textarea aria-label={tz("收款账户")} rows={3} value={agPayoutAccount} onChange={(e) => setAgPayoutAccount(e.target.value)} placeholder={tz("填写收款账号或地址，比如银行卡号或支付宝账号")} className="mt-2 w-full rounded-[16px] border-2 border-[#dde4ef] bg-white px-4 py-3 text-sm font-semibold text-black placeholder:text-[#98a2b8]" /></label>
                                    <button type="button" disabled={agConfirming} onClick={() => void confirmAgentSettlement(s)} className="jelly-press mt-4 w-full rounded-full border-[2.5px] border-black bg-black py-3.5 text-[15px] font-black text-white shadow-[0_7px_0_#3d3d3d] disabled:opacity-50">{agConfirming ? tz("确认中…") : tz("确认结算单")}</button>
                                    <p className="mt-2 text-[11.5px] leading-relaxed text-[#6b7690]">{tz("确认后平台会按你选择的结算方式和填写的账户打款，请仔细核对。")}</p>
                                  </div>
                                ) : (
                                  <div className="mt-4 space-y-2.5 rounded-[16px] border border-[#e4e9f1] bg-white p-4 text-[12.5px]">
                                    <p><span className="font-bold text-[#6b7690]">{tz("结算方式：")}</span><span className="font-black">{s.payoutMethod || "—"}</span></p>
                                    <p><span className="font-bold text-[#6b7690]">{tz("收款账户：")}</span><span className="break-all font-black">{s.payoutAccount || "—"}</span></p>
                                    <p><span className="font-bold text-[#6b7690]">{tz("确认时间：")}</span><span className="font-black">{s.confirmedAt ? new Date(s.confirmedAt).toLocaleString() : "—"}</span></p>
                                    <p><span className="font-bold text-[#6b7690]">{tz("自动确认：")}</span><span className="font-black">{s.autoConfirmed ? tz("是") : tz("否")}</span></p>
                                    {s.paidAt ? <p><span className="font-bold text-[#6b7690]">{tz("打款时间：")}</span><span className="font-black">{new Date(s.paidAt).toLocaleString()}</span></p> : null}
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    )}

                    {agentTab === "pricing" && (
                      <div className="space-y-3">
                        <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                          <h3 className="font-display text-[17px] font-black">{tz("商品定价")}</h3>
                          <p className="mt-2 rounded-[16px] border border-[#e6d29a] bg-[#fdf8ea] p-3 text-[12.5px] font-semibold leading-relaxed text-[#6b5518]">{tz("只能加价不能降价，不填就按页面标出的最低售价卖，开卡和充值不参与定价。")}</p>
                          {agPriceMsg[0] ? <p role="alert" className="mt-3 rounded-[14px] bg-[#fef2f2] p-3 text-[12.5px] font-bold text-[#991b1b]">{agPriceMsg[0]}</p> : null}
                          {agPricesLoading ? <p className="mt-4 text-[13px] font-semibold text-[#6b7690]">{tz("正在加载商品选项…")}</p> : agPrices.length === 0 ? <div className="mt-4"><p className="text-[13px] font-semibold text-[#6b7690]">{tz("暂时没有可定价的商品选项。")}</p><button type="button" onClick={() => void loadAgentPrices()} className="jelly-press mt-3 rounded-full border-2 border-[#dde4ef] px-4 py-2 text-[12.5px] font-black">{tz("重新加载")}</button></div> : (
                            <div className="mt-4 space-y-3">
                              {agPrices.map((row) => (
                                <div key={row.specId} className="rounded-[18px] border border-[#e4e9f1] bg-[#f7f9fc] p-3.5">
                                  <div className="flex items-start justify-between gap-3"><p className="font-display min-w-0 text-[14px] font-black">{row.specName}</p><div className="flex-none text-right"><p className="text-[12px] font-black text-[#6b7690]">{tz("最低售价 ¥")}{agentPriceFloor(row)}</p>{agentPriceFloor(row) !== row.basePriceYuan ? <p className="mt-0.5 text-[10.5px] font-semibold text-[#98a2b8]">{tz("主站价 ¥")}{row.basePriceYuan}</p> : null}</div></div>
                                  <div className="mt-3 flex items-center gap-2">
                                    <label className="min-w-0 flex-1"><span className="sr-only">{row.specName}{tz("合作价")}</span><input aria-label={tf("{0}合作价", row.specName)} inputMode="decimal" type="number" min={agentPriceFloor(row)} step="0.01" value={agPriceInputs[row.specId] ?? ""} onChange={(event) => { setAgPriceInputs((current) => ({ ...current, [row.specId]: event.target.value })); setAgPriceMsg((current) => ({ ...current, [row.specId]: "" })); }} placeholder={tz("不填=按最低售价")} className="w-full rounded-[14px] border-2 border-[#ccd5e2] bg-white px-3 py-2.5 text-[13px] font-bold text-black placeholder:text-[#98a2b8]" /></label>
                                    <button type="button" disabled={agSavingSpec != null} onClick={() => void saveAgentPrice(row)} className="jelly-press flex-none rounded-full border-2 border-black bg-black px-4 py-2.5 text-[12.5px] font-black text-white disabled:opacity-50">{agSavingSpec === row.specId ? tz("保存中") : tz("保存")}</button>
                                  </div>
                                  {row.customPriceYuan != null ? <button type="button" disabled={agSavingSpec != null} onClick={() => void saveAgentPrice(row, true)} className="jelly-press mt-2 text-[12px] font-black text-[#0b5fa5] disabled:opacity-50">{tz("恢复默认价")}</button> : null}
                                  {agPriceMsg[row.specId] ? <p role="status" className={`mt-2 text-[12px] font-bold ${agPriceMsg[row.specId]?.includes("已") ? "text-[#16794b]" : "text-[#b91c1c]"}`}>{agPriceMsg[row.specId]}</p> : null}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="rounded-[28px] border-2 border-black bg-white p-5 shadow-[0_7px_0_rgba(0,0,0,0.08)]">
                          <div className="flex items-start justify-between gap-3">
                            <div><h3 className="font-display text-[17px] font-black">{tz("GPT 定价")}</h3><p className="mt-1 text-[12px] font-semibold text-[#6b7690]">{tz("Plus 和 Pro 四个档位")}</p></div>
                            <span className="rounded-full bg-black px-3 py-1 text-[11px] font-black text-[#e3c766]">{tz("基础佣金另算")}</span>
                          </div>
                          <p className="mt-3 rounded-[16px] border border-[#bcdcff] bg-[#e8f3ff] p-3 text-[12.5px] font-semibold leading-relaxed text-[#0b5fa5]">{tz("售价不能低于页面标出的最低售价。二级合作伙伴的最低售价按上级实际售价计算。你的 GPT 基础佣金比例不受加价影响。")}</p>
                          {agGptPriceMsg.form ? <p role="alert" className="mt-3 rounded-[14px] bg-[#fef2f2] p-3 text-[12.5px] font-bold text-[#991b1b]">{agGptPriceMsg.form}</p> : null}
                          {agGptPriceMsg.moved ? <p className="mt-4 rounded-[16px] border border-[#bcdcff] bg-[#e8f3ff] p-3 text-[12.5px] font-semibold text-[#0b5fa5]">{tz("GPT 代充已经并入商品。请在上面的商品定价里，给 ChatGPT 品牌下的规格定价。")}</p> : agGptPricesLoading ? <p className="mt-4 text-[13px] font-semibold text-[#6b7690]">{tz("正在加载 GPT 档位…")}</p> : agGptPrices.length === 0 ? (
                            <div className="mt-4"><p className="text-[13px] font-semibold text-[#6b7690]">{tz("暂时没有可定价的 GPT 档位。")}</p><button type="button" onClick={() => void loadAgentGptPrices()} className="jelly-press mt-3 rounded-full border-2 border-[#dde4ef] px-4 py-2 text-[12.5px] font-black">{tz("重新加载")}</button></div>
                          ) : (
                            <div className="mt-4 space-y-3">
                              {agGptPrices.map((row) => (
                                <div key={row.planId} className="rounded-[18px] border border-[#e4e9f1] bg-[#f7f9fc] p-3.5">
                                  <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="font-display text-[14px] font-black">{row.planName}</p></div><div className="flex-none text-right"><p className="text-[12px] font-black text-[#6b7690]">{tz("最低售价 ¥")}{agentPriceFloor(row)}</p>{agentPriceFloor(row) !== row.basePriceYuan ? <p className="mt-0.5 text-[10.5px] font-semibold text-[#98a2b8]">{tz("主站价 ¥")}{row.basePriceYuan}</p> : null}</div></div>
                                  <div className="mt-3 flex items-center gap-2">
                                    <label className="min-w-0 flex-1"><span className="sr-only">{row.planName}{tz("合作伙伴售价")}</span><input aria-label={tf("{0}合作伙伴售价", row.planName)} inputMode="numeric" type="number" min={agentPriceFloor(row)} step="1" value={agGptPriceInputs[row.planId] ?? ""} onChange={(event) => { setAgGptPriceInputs((current) => ({ ...current, [row.planId]: event.target.value })); setAgGptPriceMsg((current) => ({ ...current, [row.planId]: "" })); }} placeholder={tz("不填=按最低售价")} className="w-full rounded-[14px] border-2 border-[#ccd5e2] bg-white px-3 py-2.5 text-[13px] font-bold text-black placeholder:text-[#98a2b8]" /></label>
                                    <button type="button" aria-label={agSavingGptPlan === row.planId ? tf("{0}正在保存", row.planName) : tf("保存{0}售价", row.planName)} aria-busy={agSavingGptPlan === row.planId} disabled={agSavingGptPlan != null} onClick={() => void saveAgentGptPrice(row)} className="jelly-press inline-flex min-w-[86px] flex-none items-center justify-center gap-2 rounded-full border-2 border-black bg-black px-4 py-2.5 text-[12.5px] font-black text-white disabled:cursor-wait disabled:opacity-65">{agSavingGptPlan === row.planId ? <><span aria-hidden="true" className="h-3.5 w-3.5 rounded-full border-2 border-white/35 border-t-white motion-safe:animate-spin" /><span>{tz("保存中…")}</span></> : tz("保存")}</button>
                                  </div>
                                  {row.customPriceYuan != null ? <button type="button" disabled={agSavingGptPlan != null} onClick={() => void saveAgentGptPrice(row, true)} className="jelly-press mt-2 text-[12px] font-black text-[#0b5fa5] disabled:opacity-50">{tz("恢复默认价")}</button> : null}
                                  {agGptPriceMsg[row.planId] ? <p role={agGptPriceMsg[row.planId]?.startsWith("保存失败") ? "alert" : "status"} aria-live="polite" className={`mt-3 rounded-[14px] border-2 p-3 text-[13px] font-black leading-relaxed ${agGptPriceMsg[row.planId]?.startsWith("保存失败") ? "border-[#fecaca] bg-[#fef2f2] text-[#991b1b]" : "border-[#bbf7d0] bg-[#ecfdf3] text-[#166534]"}`}>{agGptPriceMsg[row.planId]}</p> : null}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                    {agentTab === "children" && (
                      <div className="space-y-3">
                        <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                          <h3 className="font-display text-[17px] font-black">{tz("新建二级合作伙伴")}</h3>
                          <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{tz("创建后密钥只显示一次。二级合作伙伴使用你的域名路径，不能继续创建下级。")}</p>
                          <p className="mt-1 text-[12px] leading-relaxed text-[#6b7690]">{tz("登录邮箱必填：二级用它在合作伙伴登录页登录，第一次登录时密码填下面显示的密钥，再按提示设新密码。")}</p>
                          <div className="mt-3 space-y-2"><input aria-label={tz("二级合作伙伴名字")} value={agChildName} disabled={agCreatingChild} onChange={(e) => { setAgChildName(e.target.value); setAgChildMsg(""); setAgChildMessageTone(null); }} placeholder={tz("名字")} className="w-full rounded-[16px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold disabled:bg-[#eef1f6]" /><input aria-label={tz("二级合作伙伴联系方式")} value={agChildContact} disabled={agCreatingChild} onChange={(e) => { setAgChildContact(e.target.value); setAgChildMsg(""); setAgChildMessageTone(null); }} placeholder={tz("联系方式")} className="w-full rounded-[16px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold disabled:bg-[#eef1f6]" /><input aria-label={tz("二级合作伙伴登录邮箱")} type="email" autoComplete="off" value={agChildEmail} disabled={agCreatingChild} onChange={(e) => { setAgChildEmail(e.target.value); setAgChildMsg(""); setAgChildMessageTone(null); }} placeholder={tz("登录邮箱")} className="w-full rounded-[16px] border-2 border-[#dde4ef] px-4 py-3 text-sm font-semibold disabled:bg-[#eef1f6]" /></div>
                          <button type="button" aria-busy={agCreatingChild} disabled={agCreatingChild} onClick={() => void createAgentChild()} className="jelly-press mt-3 inline-flex w-full items-center justify-center gap-2 rounded-full border-2 border-black bg-black py-3 text-[13px] font-black text-white disabled:cursor-wait disabled:opacity-65">{agCreatingChild ? <><span aria-hidden="true" className="h-4 w-4 rounded-full border-2 border-white/35 border-t-white motion-safe:animate-spin" /><span>{tz("正在创建…")}</span></> : tz("创建二级")}</button>
                          {agChildSecret ? <div role="status" aria-live="assertive" className="mt-3 rounded-[18px] border-[3px] border-[#8a6d1f] bg-[#fff3bf] p-4 shadow-[0_6px_0_rgba(109,85,16,.2)]"><p className="text-[13px] font-black text-[#6b5518]">{tz("请立即保存，只显示一次")}</p><p className="mt-2 break-all rounded-[12px] bg-white px-3 py-2.5 font-mono text-[13px] font-black text-black">{agChildSecret}</p><button type="button" onClick={() => void navigator.clipboard?.writeText(agChildSecret)} className="jelly-press mt-3 rounded-full border-2 border-black bg-black px-4 py-2 text-[12px] font-black text-white">{tz("复制密钥")}</button></div> : null}
                          {agChildMsg ? <p role={agChildMessageTone === "error" ? "alert" : "status"} aria-live="polite" className={`mt-3 rounded-[14px] border-2 p-3.5 text-[13px] font-black leading-relaxed ${agChildMessageTone === "success" ? "border-[#bbf7d0] bg-[#ecfdf3] text-[#166534]" : agChildMessageTone === "error" ? "border-[#fecaca] bg-[#fef2f2] text-[#991b1b]" : "border-[#dbe5f2] bg-[#f4f7fb] text-[#43536e]"}`}>{agChildMsg}</p> : null}
                        </div>
                        {agChildren.length === 0 ? <div className="rounded-[22px] border-2 border-[#dde4ef] bg-white p-5 text-[13px] font-semibold text-[#6b7690]">{tz("暂时没有下级合作伙伴。")}</div> : agChildren.map((child) => {
                          const storeLink = agentChildStoreLink(child);
                          return (
                            <div key={child.id} className="rounded-[22px] border-2 border-[#dde4ef] bg-white p-4">
                              <div className="flex items-start justify-between gap-3"><div><p className="font-display text-[15px] font-black">{child.name}</p><p className="mt-1 text-[11.5px] font-semibold text-[#6b7690]">{tz("4 位数 ID")}{" "}{child.agentNumber} {" "}{tz("· 推荐码")}{" "}{child.refCode} · {child.status}</p></div><span className="rounded-full bg-[#f1f4f8] px-2.5 py-1 text-[11px] font-black">{child.orderCount} {" "}{tz("单")}</span></div>
                              <div className="mt-3 rounded-[14px] bg-[#f4f7fb] p-3">
                                <p className="text-[11px] font-black text-[#6b7690]">{tz("完整店铺链接")}</p>
                                <p className="mt-1 break-all text-[12px] font-semibold text-[#0b5fa5]">{storeLink}</p>
                                <button type="button" onClick={() => void copyAgentChildLink(child)} className="jelly-press mt-2 rounded-full border-2 border-[#ccd5e2] bg-white px-3 py-1.5 text-[11.5px] font-black text-black">{agCopiedChildId === child.id ? tz("已复制") : tz("复制链接")}</button>
                              </div>
                              <div className="mt-3 rounded-[14px] bg-[#f4f7fb] p-3">
                                <p className="text-[11px] font-black text-[#6b7690]">{tz("登录邮箱")}</p>
                                {child.emailLocked ? (
                                  <p className="mt-1 break-all text-[12px] font-semibold text-black">{child.email || tz("未填写")}<span className="ml-1 text-[11px] font-semibold text-[#6b7690]">{tz("（TA 已设好密码，要改邮箱请联系平台运营）")}</span></p>
                                ) : (
                                  <>
                                    {!child.email ? <p className="mt-1 text-[11.5px] font-semibold text-[#9a6a00]">{tz("还没有登录邮箱，TA 现在不能用密码登录。请补上。")}</p> : null}
                                    <div className="mt-2 flex gap-2"><input aria-label={tf("{0}登录邮箱", child.name)} type="email" autoComplete="off" value={agChildEmailDrafts[child.id] ?? child.email} disabled={agSavingChildEmailId != null} onChange={(e) => { const v = e.target.value; setAgChildEmailDrafts((current) => ({ ...current, [child.id]: v })); }} placeholder={tz("登录邮箱")} className="min-w-0 flex-1 rounded-[14px] border-2 border-[#dde4ef] bg-white px-3 py-2 text-sm disabled:bg-[#eef1f6]" /><button type="button" aria-busy={agSavingChildEmailId === child.id} disabled={agSavingChildEmailId != null || (agChildEmailDrafts[child.id] ?? child.email).trim() === child.email} onClick={() => void saveAgentChildEmail(child)} className="min-w-[72px] rounded-full border-2 border-black bg-black px-4 text-[12px] font-black text-white disabled:opacity-40">{agSavingChildEmailId === child.id ? tz("保存中") : tz("保存")}</button></div>
                                  </>
                                )}
                              </div>
                              <div className="mt-3 grid grid-cols-2 gap-2 text-[12px]"><p>{tz("累计佣金")}{" "}<b>¥{child.commissionTotal}</b></p><p>{tz("当前分成")}{" "}<b>{child.sharePct}%</b></p></div>
                              <div className="mt-3 flex gap-2"><input aria-label={tf("{0}分成比例", child.name)} id={`share-${child.id}`} type="number" min="0" max={agChildMax} step="0.1" defaultValue={child.sharePct} disabled={child.nextChangeAt != null || agSavingChildId != null} className="min-w-0 flex-1 rounded-[14px] border-2 border-[#dde4ef] px-3 py-2 text-sm disabled:bg-[#eef1f6]" /><button type="button" aria-busy={agSavingChildId === child.id} disabled={child.nextChangeAt != null || agSavingChildId != null} onClick={() => void saveAgentChildShare(child)} className="min-w-[72px] rounded-full border-2 border-black bg-black px-4 text-[12px] font-black text-white disabled:opacity-40">{agSavingChildId === child.id ? tz("保存中") : tz("保存")}</button></div>
                              {child.nextChangeAt ? <p className="mt-2 text-[11.5px] font-semibold text-[#9a6a00]">{tz("下次可改：")}{new Date(child.nextChangeAt).toLocaleString()}</p> : <p className="mt-2 text-[11.5px] text-[#6b7690]">{tz("可设置范围 0–")}{agChildMax}%</p>}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {agentTab === "branding" && (
                      <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                        <h3 className="font-display text-[17px] font-black">{tz("品牌设置")}</h3>
                        <p className="mt-1.5 text-[12.5px] text-[#6b7690]">{tz("保存后会实时用于你的店铺和下级路径。")}</p>
                        <div className="mt-4 space-y-3"><label className="block text-[12px] font-bold text-[#43536e]">{tz("店名")}<input aria-label={tz("品牌店名")} value={agBrand.storeName} onChange={(e) => setAgBrand((current) => ({ ...current, storeName: e.target.value }))} className="mt-1.5 w-full rounded-[16px] border-2 border-[#dde4ef] px-4 py-3 text-sm text-black" /></label><label className="block text-[12px] font-bold text-[#43536e]">{tz("联系方式（微信 / QQ / TG）")}<input aria-label={tz("品牌联系方式")} value={agBrand.contact} onChange={(e) => setAgBrand((current) => ({ ...current, contact: e.target.value }))} className="mt-1.5 w-full rounded-[16px] border-2 border-[#dde4ef] px-4 py-3 text-sm text-black" /></label><label className="flex items-center justify-between gap-3 text-[12px] font-bold text-[#43536e]">{tz("主色")}<input aria-label={tz("品牌主色")} type="color" value={agBrand.color} onChange={(e) => setAgBrand((current) => ({ ...current, color: e.target.value }))} className="h-11 w-20 rounded border-0 bg-transparent" /></label><div><p className="text-[12px] font-bold text-[#43536e]">{tz("Logo（JPG / PNG / WebP，2MB 内）")}</p><input id="agent-logo-file" aria-label={tz("选择品牌 Logo 图片")} type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" disabled={agLogoUploading} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void uploadAgentLogo(file); }} className="sr-only" /><button type="button" disabled={agLogoUploading} onClick={() => document.getElementById("agent-logo-file")?.click()} className="jelly-press mt-2 rounded-full border-2 border-[#ccd5e2] bg-white px-4 py-2.5 text-[12.5px] font-black text-black disabled:cursor-wait disabled:opacity-55">{agLogoUploading ? tz("上传中…") : tz("上传图片")}</button></div>{agBrand.logoUrl ? <img src={agBrand.logoUrl} alt={tz("当前品牌 Logo")} className="h-16 w-16 rounded-[16px] border object-cover" /> : null}{agLogoMsg ? <p role="alert" className={`rounded-[14px] p-3 text-[12.5px] font-bold ${agLogoMsg.includes("成功") ? "bg-[#ecfdf3] text-[#16794b]" : "bg-[#fef2f2] text-[#991b1b]"}`}>{agLogoMsg}</p> : null}<label className="block text-[12px] font-bold text-[#43536e]">{tz("推特（Twitter）")}<input aria-label={tz("品牌推特")} value={agBrand.twitter} onChange={(e) => setAgBrand((current) => ({ ...current, twitter: e.target.value }))} placeholder={tz("选填，例如 @yourname 或主页链接")} className="mt-1.5 w-full rounded-[16px] border-2 border-[#dde4ef] px-4 py-3 text-sm text-black placeholder:text-[#98a2b8]" /></label><label className="block text-[12px] font-bold text-[#43536e]">QQ<input aria-label={tz("品牌QQ")} value={agBrand.qq} onChange={(e) => setAgBrand((current) => ({ ...current, qq: e.target.value }))} placeholder={tz("选填，填写你的 QQ 号")} className="mt-1.5 w-full rounded-[16px] border-2 border-[#dde4ef] px-4 py-3 text-sm text-black placeholder:text-[#98a2b8]" /></label><label className="block text-[12px] font-bold text-[#43536e]">{tz("邮箱（Email）")}<input aria-label={tz("品牌邮箱")} type="email" value={agBrand.email} onChange={(e) => setAgBrand((current) => ({ ...current, email: e.target.value }))} placeholder={tz("选填，填写你的联系邮箱")} className="mt-1.5 w-full rounded-[16px] border-2 border-[#dde4ef] px-4 py-3 text-sm text-black placeholder:text-[#98a2b8]" /></label><p className="text-[11.5px] leading-relaxed text-[#6b7690]">{tz("这三项会显示在你店铺的联系我们里。留空就不显示，不会显示主站的联系方式。")}</p></div>
                        <div className="mt-5 border-t-2 pt-4" style={{ borderColor: "var(--xp-border)" }}><p className="text-[12px] font-bold text-[#43536e]">{tz("店铺主题")}</p><p className="mt-1 text-[11.5px] leading-relaxed text-[#6b7690]">{tz("选一个主题，整页会立刻按这套配色预览。点保存后只对你的店铺生效，主站和其他合作伙伴不受影响。")}</p><div className="mt-3 grid grid-cols-2 gap-2.5" role="radiogroup" aria-label={tz("店铺主题")}>{THEMES.map((meta) => (<ThemeOptionButton key={meta.id} meta={meta} selected={agBrand.theme === meta.id} storeName={agBrand.storeName} onSelect={() => setAgBrand((current) => ({ ...current, theme: meta.id }))} />))}</div></div><button type="button" onClick={() => void saveAgentBranding()} className="jelly-press mt-4 w-full rounded-full border-2 border-black bg-black py-3 text-[13px] font-black text-white">{tz("保存品牌")}</button>{agBrandMsg ? <p className="mt-3 text-[12.5px] font-bold text-[#43536e]">{agBrandMsg}</p> : null}
                      </div>
                    )}

                    {agentTab === "selfcollect" && agScVisible && <AgentSelfCollectTab />}
                    {agentTab === "perm" && <AgentPermPortal secretKey={sessionStorage.getItem("sa-agent-key")?.trim() ?? ""} />}

                    {agentTab === "branding" && <AgentDomains secretKey={sessionStorage.getItem("sa-agent-key") ?? ""} />}

                    {agentTab === "sourcing" && (
                      <div className="space-y-3">
                        <div className="rounded-[24px] border-2 border-[#e6d29a] bg-[#fdf8ea] p-5">
                          <h3 className="font-display text-[17px] font-black text-black">{tz("选品池商品")}</h3>
                          <p className="mt-1.5 text-[12.5px] font-semibold leading-relaxed text-[#6b5518]">{tz("以下为平台运营为你绑定的选品池商品，上架后每单平台抽成对应比例，剩余归你。")}</p>
                        </div>
                        {agProductsMsg ? <p role="alert" className="rounded-[18px] border-2 border-[#fecaca] bg-[#fef2f2] p-4 text-[12.5px] font-bold text-[#991b1b]">{agProductsMsg}</p> : null}
                        {agProducts.length === 0 && !agProductsMsg ? <div className="rounded-[22px] border-2 border-[#dde4ef] bg-white p-5 text-[13px] font-semibold text-[#6b7690]">{tz("暂无绑定的选品池商品，有选品需求请私聊平台运营。")}</div> : null}
                        {agProductGroups.map((g) => (
                          <article key={g.key} className="rounded-[22px] border-2 border-[#dde4ef] bg-white p-4">
                            <div className="flex flex-wrap items-center gap-2"><h4 className="font-display text-[15px] font-black">{g.name}</h4><span className="rounded-full bg-[#eef1f6] px-2.5 py-0.5 text-[11px] font-black text-[#43536e]">{g.manual ? tz("手动发货") : tz("卡券自动发货")}</span></div>
                            <div className="mt-2 space-y-1.5">
                              {g.items.map((item) => (
                                <div key={item.specId} className="flex items-start justify-between gap-3 rounded-[14px] bg-[#f7f9fc] px-3 py-2">
                                  <div className="min-w-0 flex-1"><p className="text-[13px] font-black">{item.name}</p>{item.description ? <p className="mt-0.5 whitespace-pre-wrap text-[12px] leading-relaxed text-[#6b7690]">{item.description}</p> : null}</div>
                                  <div className="flex-none text-right"><p className="font-display text-[15px] font-black">¥{item.priceYuan}</p><p className="text-[10.5px] font-black text-[#6b5518]">{tz("平台抽成")}{" "}{item.platformCommissionRate}%</p></div>
                                </div>
                              ))}
                            </div>
                          </article>
                        ))}
                        {agProducts.some((x) => x.deliveryMode === "manual") ? <AgentSourcedManualOrders secretKey={sessionStorage.getItem("sa-agent-key") ?? ""} /> : null}
                      </div>
                    )}

                    <button type="button" onClick={() => { if (sessionStorage.getItem("sa-agent-key") === PARTNER_SESSION) void authLogout(); sessionStorage.removeItem("sa-agent-key"); setAgPortal(null); setAgKeyInput(""); setAgPortalMsg(""); setAgentTab("report"); setAgPrices([]); setAgGptPrices([]); setAgPriceInputs({}); setAgGptPriceInputs({}); setAgPriceMsg({}); setAgGptPriceMsg({}); setAgChildren([]); setAgProducts([]); setAgProductsMsg(""); setAgChildSecret(""); setAgChildEmail(""); setAgChildEmailDrafts({}); }} className="jelly-press w-full rounded-full border-2 border-[#dde4ef] bg-white py-3 text-[13px] font-black text-[#43536e]">{t("agent.portal_logout", "退出合作后台")}</button>
                  </div>
                )}
              </div>
            )}

            {coopTab === "wholesale" && (
              <div className="mt-5 space-y-3">
                {!wsInfo ? (
                  <>
                    <div className="rounded-[26px] border-2 border-[#dde4ef] bg-white p-5">
                      <h2 className="font-display text-[17px] font-black">{tz("批发合作")}</h2>
                      <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{wsContact ? <>{tz("批发合作请联系推特")}{" "}<span className="font-black text-black">@{wsContact}</span></> : tz("批发合作请联系推特 暂未设置")}</p>
                      {wsContact ? <a href={`https://x.com/${wsContact}`} target="_blank" rel="noreferrer" className="jelly-press mt-3 inline-flex rounded-full border-2 border-[#bcdcff] bg-[#e8f3ff] px-4 py-2 text-[12.5px] font-black" style={{ color: "var(--xp-blue-text)" }}>{tz("去推特联系")}</a> : null}
                    </div>
                    <div className="rounded-[26px] border-2 border-black bg-black p-5 text-white">
                      <h2 className="font-display text-[17px] font-black">{tz("批发商登录")}</h2>
                      {keyLogin.open ? (
                        <>
                          <p className="mt-1.5 text-[12.5px] leading-relaxed text-white/70">{tz("输入管理员发给你的 API Key，进入批发商后台查看余额和采购卡券。登录状态会保存在这台设备上。")}</p>
                          {keyLogin.until ? <p className="mt-2 rounded-[14px] border border-[#e3c766]/50 bg-[#e3c766]/10 p-3 text-[12px] font-semibold leading-relaxed text-[#f5d76e]">{tf("{0} 起（北京时间）网页不能再用 API Key 登录（接口调用不受影响）。请趁现在到合作伙伴登录页设好密码和验证器。", keyLogin.until)}{" "}<a href="#/partner" className="font-black underline">{tz("去设密码")}</a></p> : null}
                          <label className="mt-4 block"><span className="text-[12px] font-bold text-white/70">API Key</span><input aria-label={tz("批发商 API Key")} type="password" value={wsKeyInput} onChange={(e) => setWsKeyInput(e.target.value)} placeholder={tz("输入 wh_ 开头的 API Key")} className="mt-2 w-full rounded-[18px] border-2 border-white/25 bg-white/10 px-4 py-3.5 text-sm font-semibold text-white placeholder:text-white/40" /></label>
                          {wsLoginMsg ? <p role="alert" className="mt-3 rounded-[16px] border-2 border-[#fecaca] bg-[#fef2f2] p-3 text-[13px] font-semibold text-[#7f1d1d]">{wsLoginMsg}</p> : null}
                          <button type="button" disabled={wsLoggingIn || !wsKeyInput.trim()} onClick={() => void wsLoginWithKey(wsKeyInput)} className="jelly-press mt-4 w-full rounded-full border-[2.5px] border-[#e3c766] bg-[#e3c766] py-3.5 text-[15px] font-black text-black disabled:opacity-50">{wsLoggingIn ? tz("登录中…") : tz("登录")}</button>
                        </>
                      ) : (
                        <>
                          <p className="mt-1.5 text-[12.5px] leading-relaxed text-white/70">{tz("网页已经不能用 API Key 登录了（接口调用照常）。请用申请批发时留的联系方式 + 密码 + 验证器登录。还没设过密码的，第一次登录时密码填 API Key，按提示设新密码。")}</p>
                          <a href="#/partner" className="jelly-press mt-4 block w-full rounded-full border-[2.5px] border-[#e3c766] bg-[#e3c766] py-3.5 text-center text-[15px] font-black text-black">{tz("去合作伙伴登录页")}</a>
                        </>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    {wsKey ? <PartnerLegalPrompt keyArgs={{ wholesalerKey: wsKey }} lang={lang} /> : null}
                    <div className="flex items-center justify-between gap-3">
                      <p className="min-w-0 truncate text-[13px] font-black text-[#43536e]">{wsInfo.name}</p>
                      <button type="button" onClick={() => wsLogout()} className="jelly-press flex-none rounded-full border-2 border-[#dde4ef] bg-white px-4 py-2 text-[12.5px] font-black text-[#43536e]">{tz("退出登录")}</button>
                    </div>
                    <div role="tablist" aria-label={tz("批发商后台")} className="grid grid-cols-6 gap-1 rounded-[20px] border-2 border-[#dde4ef] bg-white p-1.5">
                      {([
                        { id: "balance" as const, label: "余额" },
                        { id: "products" as const, label: "商品" },
                        { id: "orders" as const, label: "订单" },
                        { id: "ledger" as const, label: "账单" },
                        { id: "recharge" as const, label: "充值" },
                        { id: "api" as const, label: "API 文档" },
                      ]).map((tab) => (
                        <button key={tab.id} type="button" role="tab" aria-selected={wsTab === tab.id} onClick={() => { setWsTab(tab.id); if (tab.id === "products") void loadWsProducts(wsKey); if (tab.id === "orders" && !wsSelectedOrder) void loadWsOrders(wsKey, wsOrdersPage); if (tab.id === "ledger") void loadWsLedger(wsKey, wsLedgerPage); if (tab.id === "recharge") void loadWsRechargeInfo(wsKey); }} className={`jelly-press whitespace-nowrap rounded-[14px] px-0.5 py-2.5 text-[12px] font-black ${wsTab === tab.id ? "bg-black text-[#e3c766]" : "text-[#43536e]"}`}>{tab.label}</button>
                      ))}
                    </div>

                    {wsTab === "balance" && (
                      <div className="rounded-[28px] border-2 border-black bg-black p-5 text-white">
                        <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-white/60">{tz("当前余额")}</p>
                        <p className="font-display mt-1 text-[36px] font-black leading-none">{wsInfo.balanceUsdt} <span className="text-[18px]">U</span></p>
                        <div className="mt-3 flex flex-wrap gap-2 text-[12px] font-bold text-white/80">
                          <span className="rounded-full bg-white/10 px-3 py-1.5">{tz("默认折扣")}{" "}{wsInfo.discountPct}%</span>
                          {wsProducts.some((p) => p.priceType === "fixed") ? <span className="rounded-full bg-[#e3c766]/20 px-3 py-1.5 text-[#e3c766]">{tz("部分商品是专属价")}</span> : null}
                          <span className="rounded-full bg-white/10 px-3 py-1.5">{tz("商品价格已按你的价格算好")}</span>
                        </div>
                        {Number(wsInfo.balanceUsdt) <= 5 ? <p role="alert" className="mt-3 rounded-[16px] border-2 border-[#fecaca] bg-[#fef2f2] p-3 text-[13px] font-bold text-[#7f1d1d]">{tz("余额低于 5U 无法下单，请充值")}</p> : null}
                        <div className="mt-4 flex gap-2">
                          <button type="button" onClick={() => { setWsTab("recharge"); void loadWsRechargeInfo(wsKey); }} className="jelly-press flex-1 rounded-full border-[2.5px] border-[#e3c766] bg-[#e3c766] py-3 text-[14px] font-black text-black">{tz("去充值")}</button>
                          <button type="button" onClick={() => void refreshWsBalance(wsKey)} className="jelly-press rounded-full border-2 border-white/30 px-5 py-3 text-[14px] font-black text-white">{tz("刷新余额")}</button>
                        </div>
                      </div>
                    )}

                    {wsTab === "products" && (
                      <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                        <div className="flex items-start justify-between gap-3">
                          <div><h3 className="font-display text-[17px] font-black">{tz("卡券商品")}</h3><p className="mt-1 text-[12px] leading-relaxed text-[#6b7690]">{tz("价格是按你的价格算好的批发价，下单后卡密直接显示在这里。")}</p></div>
                          <button type="button" onClick={() => void loadWsProducts(wsKey)} className="jelly-press flex-none rounded-full border-2 border-[#dde4ef] px-4 py-2 text-[12.5px] font-black">{tz("刷新")}</button>
                        </div>
                        {wsOrderMsg ? <p role="alert" className="mt-3 rounded-[14px] bg-[#fef2f2] p-3 text-[12.5px] font-bold text-[#991b1b]">{wsOrderMsg}</p> : null}
                        {wsOrderResult ? (
                          <div className="mt-3 rounded-[18px] border-2 border-[#bbf7d0] bg-[#ecfdf3] p-4">
                            <p className="text-[13.5px] font-black text-[#166534]">{tz("下单成功")}</p>
                            <p className="mt-1 text-[12.5px] font-semibold text-[#166534]">{tz("订单号")}{" "}{wsOrderResult.orderId}{tz("，合计")}{" "}{wsOrderResult.totalUsdt} U</p>
                            <div className="mt-3 space-y-2">
                              {wsOrderResult.codes.map((code, index) => (
                                <div key={`${code}-${index}`} className="flex items-center gap-2 rounded-[12px] bg-white p-2.5">
                                  <code className="min-w-0 flex-1 break-all text-[12.5px] font-bold text-black">{code}</code>
                                  <button type="button" aria-label={tf("复制卡密 {0}", index + 1)} onClick={() => void copyWsText(code, `buy-${index}`)} className="jelly-press flex-none rounded-full border-2 border-[#dde4ef] px-3 py-1.5 text-[11.5px] font-black">{wsCopiedTag === `buy-${index}` ? tz("已复制") : tz("复制")}</button>
                                </div>
                              ))}
                            </div>
                            {wsOrderResult.codes.length > 1 ? <button type="button" onClick={() => void copyWsText(wsOrderResult.codes.join("\n"), "buy-all")} className="jelly-press mt-3 rounded-full bg-black px-4 py-2 text-[12.5px] font-black text-white">{wsCopiedTag === "buy-all" ? tz("已复制全部") : tz("一键复制全部")}</button> : null}
                            <button type="button" onClick={() => setWsOrderResult(null)} className="jelly-press mt-3 ml-2 rounded-full border-2 border-[#dde4ef] bg-white px-4 py-2 text-[12.5px] font-black">{tz("关闭")}</button>
                          </div>
                        ) : null}
                        <div className="mt-4 space-y-2.5">
                          {wsProducts.map((product) => {
                            const qty = wsQty[product.specId] ?? 1;
                            return (
                              <div key={product.specId} className="rounded-[18px] border border-[#e4e9f1] bg-[#f7f9fc] p-3.5">
                                <div className="flex items-start justify-between gap-3">
                                  <p className="font-display min-w-0 text-[14px] font-black">{product.specName}</p>
                                  <p className="font-display flex flex-none items-center gap-1.5 text-[15px] font-black">{product.priceType === "fixed" ? <span className="rounded-full bg-black px-2 py-0.5 text-[10.5px] font-black text-[#e3c766]">{tz("专属价")}</span> : null}{product.wholesalePriceUsdt} U</p>
                                </div>
                                <p className="mt-1 text-[11.5px] font-semibold text-[#6b7690]">{tz("库存")}{" "}{product.stock}</p>
                                <div className="mt-3 flex items-center gap-2">
                                  <div className="flex items-center gap-1">
                                    <button type="button" aria-label={tf("减少{0}数量", product.specName)} onClick={() => setWsQty((current) => ({ ...current, [product.specId]: Math.max(1, (current[product.specId] ?? 1) - 1) }))} className="jelly-press flex h-9 w-9 items-center justify-center rounded-full border-2 border-[#ccd5e2] bg-white text-[15px] font-black">−</button>
                                    <input aria-label={tf("{0}数量", product.specName)} type="number" min={1} max={100} value={qty} onChange={(e) => { const value = Number(e.target.value); setWsQty((current) => ({ ...current, [product.specId]: Number.isFinite(value) ? Math.min(100, Math.max(1, Math.floor(value))) : 1 })); }} className="w-14 rounded-[12px] border-2 border-[#ccd5e2] bg-white px-2 py-2 text-center text-[13px] font-bold text-black" />
                                    <button type="button" aria-label={tf("增加{0}数量", product.specName)} onClick={() => setWsQty((current) => ({ ...current, [product.specId]: Math.min(100, (current[product.specId] ?? 1) + 1) }))} className="jelly-press flex h-9 w-9 items-center justify-center rounded-full border-2 border-[#ccd5e2] bg-white text-[15px] font-black">+</button>
                                  </div>
                                  <button type="button" disabled={wsOrderingId != null || product.stock <= 0} onClick={() => void wsCreateOrder(product)} className="jelly-press flex-1 rounded-full border-2 border-black bg-black py-2.5 text-[13px] font-black text-white disabled:opacity-50">{wsOrderingId === product.specId ? tz("下单中…") : product.stock <= 0 ? tz("暂时缺货") : tz("下单")}</button>
                                </div>
                              </div>
                            );
                          })}
                          {wsProductsLoaded && wsProducts.length === 0 ? <p className="rounded-[16px] border-2 border-dashed border-[#dde4ef] p-5 text-center text-[12.5px] font-semibold text-[#6b7690]">{tz("暂时没有可采购的商品")}</p> : null}
                          {!wsProductsLoaded ? <p className="text-[12.5px] font-semibold text-[#6b7690]">{tz("正在读取商品…")}</p> : null}
                        </div>
                      </div>
                    )}

                    {wsTab === "orders" && (
                      <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                        {!wsSelectedOrder ? (
                          <>
                            <div className="flex items-start justify-between gap-3">
                              <h3 className="font-display text-[17px] font-black">{tz("我的订单")}</h3>
                              <button type="button" onClick={() => void loadWsOrders(wsKey, wsOrdersPage)} className="jelly-press flex-none rounded-full border-2 border-[#dde4ef] px-4 py-2 text-[12.5px] font-black">{tz("刷新")}</button>
                            </div>
                            {wsOrdersMsg ? <p role="alert" className="mt-3 rounded-[14px] bg-[#fef2f2] p-3 text-[12.5px] font-bold text-[#991b1b]">{wsOrdersMsg}</p> : null}
                            <div className="mt-3 space-y-2.5">
                              {wsOrders.map((order) => (
                                <button key={order.id || order.orderId} type="button" onClick={() => void openWsOrder(order)} className="jelly-press w-full rounded-[18px] border border-[#e4e9f1] bg-[#f7f9fc] p-3.5 text-left">
                                  <div className="flex items-start justify-between gap-3">
                                    <p className="font-display min-w-0 break-all text-[13px] font-black">{order.id || order.orderId}</p>
                                    <p className="font-display flex-none text-[14px] font-black">{order.totalUsdt} U</p>
                                  </div>
                                  <p className="mt-1 text-[12px] font-semibold text-[#43536e]">{order.specName} × {order.quantity}</p>
                                  <p className="mt-0.5 text-[11.5px] text-[#6b7690]">{new Date(order.createdAt).toLocaleString()}</p>
                                </button>
                              ))}
                              {wsOrders.length === 0 ? <p className="rounded-[16px] border-2 border-dashed border-[#dde4ef] p-5 text-center text-[12.5px] font-semibold text-[#6b7690]">{tz("暂时还没有订单")}</p> : null}
                            </div>
                            {wsOrdersTotal > 10 ? (
                              <div className="mt-3 flex items-center justify-center gap-3">
                                <button type="button" disabled={wsOrdersPage <= 1} onClick={() => void loadWsOrders(wsKey, wsOrdersPage - 1)} className="jelly-press rounded-full border-2 border-[#dde4ef] px-4 py-1.5 text-[12px] font-black disabled:opacity-40">{tz("上一页")}</button>
                                <span className="text-[12px] font-semibold text-[#6b7690]">{tz("第")}{" "}{wsOrdersPage} {" "}{tz("页，共")}{" "}{wsOrdersTotal} {" "}{tz("条")}</span>
                                <button type="button" disabled={wsOrders.length < 10} onClick={() => void loadWsOrders(wsKey, wsOrdersPage + 1)} className="jelly-press rounded-full border-2 border-[#dde4ef] px-4 py-1.5 text-[12px] font-black disabled:opacity-40">{tz("下一页")}</button>
                              </div>
                            ) : null}
                          </>
                        ) : (
                          <div>
                            <button type="button" onClick={() => setWsSelectedOrder(null)} className="jelly-press text-[13px] font-semibold" style={{ color: "var(--xp-blue-text)" }}>{tz("‹ 返回订单列表")}</button>
                            <h3 className="font-display mt-3 break-all text-[16px] font-black">{wsSelectedOrder.order.id || wsSelectedOrder.order.orderId}</h3>
                            <p className="mt-1 text-[12.5px] font-semibold text-[#43536e]">{wsSelectedOrder.order.specName} × {wsSelectedOrder.order.quantity}{tz("，合计")}{" "}{wsSelectedOrder.order.totalUsdt} U</p>
                            <p className="mt-0.5 text-[11.5px] text-[#6b7690]">{new Date(wsSelectedOrder.order.createdAt).toLocaleString()}</p>
                            <div className="mt-3 space-y-2">
                              {wsSelectedOrder.codes.map((code, index) => (
                                <div key={`${code}-${index}`} className="flex items-center gap-2 rounded-[12px] border border-[#e4e9f1] bg-[#f7f9fc] p-2.5">
                                  <code className="min-w-0 flex-1 break-all text-[12.5px] font-bold text-black">{code}</code>
                                  <button type="button" aria-label={tf("复制订单卡密 {0}", index + 1)} onClick={() => void copyWsText(code, `ord-${index}`)} className="jelly-press flex-none rounded-full border-2 border-[#dde4ef] bg-white px-3 py-1.5 text-[11.5px] font-black">{wsCopiedTag === `ord-${index}` ? tz("已复制") : tz("复制")}</button>
                                </div>
                              ))}
                              {wsSelectedOrder.codes.length === 0 ? <p className="text-[12.5px] font-semibold text-[#6b7690]">{tz("这个订单暂时没有可显示的卡密")}</p> : null}
                            </div>
                            {wsSelectedOrder.codes.length > 1 ? <button type="button" onClick={() => void copyWsText(wsSelectedOrder.codes.join("\n"), "ord-all")} className="jelly-press mt-3 rounded-full bg-black px-4 py-2 text-[12.5px] font-black text-white">{wsCopiedTag === "ord-all" ? tz("已复制全部") : tz("一键复制全部")}</button> : null}
                          </div>
                        )}
                      </div>
                    )}

                    {wsTab === "ledger" && (
                      <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                        <div className="flex items-start justify-between gap-3">
                          <h3 className="font-display text-[17px] font-black">{tz("账单明细")}</h3>
                          <button type="button" onClick={() => void loadWsLedger(wsKey, wsLedgerPage)} className="jelly-press flex-none rounded-full border-2 border-[#dde4ef] px-4 py-2 text-[12.5px] font-black">{tz("刷新")}</button>
                        </div>
                        <div className="mt-3 space-y-2">
                          {wsLedger.map((entry) => (
                            <div key={entry.id} className="flex items-center justify-between gap-3 rounded-[14px] border border-[#e4e9f1] bg-[#f7f9fc] px-3.5 py-3">
                              <div className="min-w-0">
                                <p className="text-[12.5px] font-bold text-black">{wsLedgerKindLabel(entry.kind)}{entry.note ? ` · ${entry.note}` : ""}</p>
                                <p className="mt-0.5 text-[11px] text-[#6b7690]">{new Date(entry.createdAt).toLocaleString()}{entry.refId ? ` · ${entry.refId}` : ""}</p>
                              </div>
                              <div className="flex-none text-right">
                                <p className={`text-[13px] font-black ${Number(entry.amountUsdt) >= 0 ? "text-[#16794b]" : "text-[#b91c1c]"}`}>{Number(entry.amountUsdt) >= 0 ? "+" : ""}{entry.amountUsdt} U</p>
                                <p className="text-[11px] text-[#6b7690]">{tz("余额")}{" "}{entry.balanceAfterUsdt} U</p>
                              </div>
                            </div>
                          ))}
                          {wsLedger.length === 0 ? <p className="rounded-[16px] border-2 border-dashed border-[#dde4ef] p-5 text-center text-[12.5px] font-semibold text-[#6b7690]">{tz("暂时还没有账单记录")}</p> : null}
                        </div>
                        {wsLedgerTotal > 10 ? (
                          <div className="mt-3 flex items-center justify-center gap-3">
                            <button type="button" disabled={wsLedgerPage <= 1} onClick={() => void loadWsLedger(wsKey, wsLedgerPage - 1)} className="jelly-press rounded-full border-2 border-[#dde4ef] px-4 py-1.5 text-[12px] font-black disabled:opacity-40">{tz("上一页")}</button>
                            <span className="text-[12px] font-semibold text-[#6b7690]">{tz("第")}{" "}{wsLedgerPage} {" "}{tz("页，共")}{" "}{wsLedgerTotal} {" "}{tz("条")}</span>
                            <button type="button" disabled={wsLedger.length < 10} onClick={() => void loadWsLedger(wsKey, wsLedgerPage + 1)} className="jelly-press rounded-full border-2 border-[#dde4ef] px-4 py-1.5 text-[12px] font-black disabled:opacity-40">{tz("下一页")}</button>
                          </div>
                        ) : null}
                      </div>
                    )}

                    {wsTab === "recharge" && (
                      <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                        <h3 className="font-display text-[17px] font-black">{tz("USDT 充值")}</h3>
                        {wsRechargeInfo ? (
                          <div className="mt-3 space-y-2.5">
                            <div>
                              <p className="text-[12px] font-bold text-[#43536e]">{tz("收款地址")}</p>
                              <div className="mt-1.5 flex items-center gap-2 rounded-[14px] border border-[#e4e9f1] bg-[#f7f9fc] p-2.5">
                                <code className="min-w-0 flex-1 break-all text-[12.5px] font-bold text-black">{wsRechargeInfo.address || tz("暂未设置")}</code>
                                {wsRechargeInfo.address ? <button type="button" aria-label={tz("复制收款地址")} onClick={() => void copyWsText(wsRechargeInfo.address, "addr")} className="jelly-press flex-none rounded-full border-2 border-[#dde4ef] bg-white px-3 py-1.5 text-[11.5px] font-black">{wsCopiedTag === "addr" ? tz("已复制") : tz("复制")}</button> : null}
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-2 text-[12px] font-bold text-[#43536e]">
                              <span className="rounded-full bg-[#f1f4f8] px-3 py-1.5">{tz("网络")}{" "}{wsRechargeInfo.network || "plasma"}</span>
                              <span className="rounded-full bg-[#f1f4f8] px-3 py-1.5">{tz("起充金额")}{" "}{wsRechargeInfo.minRechargeUsdt} U</span>
                            </div>
                            <p className="text-[12px] leading-relaxed text-[#6b7690]">{tz("转账时请选对网络，转错网络可能找不回来。转账完成后把交易哈希和实际到账金额填到下面提交，系统核对链上记录后自动入账。")}</p>
                          </div>
                        ) : (
                          <div className="mt-3">
                            <p className="text-[12.5px] font-semibold text-[#6b7690]">{tz("正在读取充值信息…")}</p>
                            <button type="button" onClick={() => void loadWsRechargeInfo(wsKey)} className="jelly-press mt-2 rounded-full border-2 border-[#dde4ef] px-4 py-2 text-[12.5px] font-black">{tz("重新加载")}</button>
                          </div>
                        )}
                        <label className="mt-4 block"><span className="text-[12px] font-bold text-[#43536e]">{tz("交易哈希")}</span><input aria-label={tz("充值交易哈希")} value={wsTxid} onChange={(e) => setWsTxid(e.target.value)} placeholder={tz("粘贴链上交易哈希")} className="mt-2 w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold text-black placeholder:text-[#98a2b8]" /></label>
                        <label className="mt-3 block"><span className="text-[12px] font-bold text-[#43536e]">{tz("实际到账金额（U）")}</span><input aria-label={tz("实际到账金额")} type="number" min="0" step="0.01" inputMode="decimal" value={wsTxAmount} onChange={(e) => setWsTxAmount(e.target.value)} placeholder={tz("例如 200")} className="mt-2 w-full rounded-[18px] border-2 border-[#dde4ef] bg-white px-4 py-3.5 text-sm font-semibold text-black placeholder:text-[#98a2b8]" /></label>
                        {wsRechargeMsg ? <p role="status" className={`mt-3 rounded-[14px] p-3 text-[12.5px] font-bold ${wsRechargeMsg.startsWith("充值成功") ? "bg-[#ecfdf3] text-[#166534]" : "bg-[#fef2f2] text-[#991b1b]"}`}>{wsRechargeMsg}</p> : null}
                        <button type="button" disabled={wsRecharging || !wsTxid.trim() || !wsTxAmount.trim()} onClick={() => void wsSubmitRecharge()} className="jelly-press mt-4 w-full rounded-full border-[2.5px] border-black bg-black py-3.5 text-[15px] font-black text-white disabled:opacity-50">{wsRecharging ? tz("提交中…") : tz("提交充值")}</button>
                      </div>
                    )}

                    {wsTab === "api" && (
                      <div className="space-y-3">
                        <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                          <h3 className="font-display text-[17px] font-black">{tz("API 文档")}</h3>
                          <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{tz("把这份文档发给你的技术人员就能完成对接。所有接口都不需要再单独登录。每次调用带上你的密钥即可。")}</p>
                        </div>

                        <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                          <h3 className="font-display text-[17px] font-black">{tz("认证方式")}</h3>
                          <p className="mt-2 text-[12.5px] leading-relaxed text-[#43536e]">{apiDoc(tz("所有批发商接口都用同一个地址。请求方式固定是 POST。请求地址是 https://aiqq.io/actions。"))}</p>
                          <p className="mt-2 text-[12.5px] leading-relaxed text-[#43536e]">{tz("请求体是 JSON。外层固定有两个字段。action 是接口名。args 是这个接口的参数对象。")}</p>
                          <p className="mt-2 text-[12.5px] leading-relaxed text-[#43536e]">{tz("每次调用都要在 args 里面带上 wholesalerKey。wholesalerKey 是管理员发给你的密钥。密钥以 wh_ 开头。请把密钥保存在你自己服务器的环境变量里面。不要把密钥写进前端代码。不要把密钥发给无关人员。")}</p>
                          <p className="mt-2 text-[12.5px] leading-relaxed text-[#43536e]">{tz("密钥失效或者密钥填错时接口会返回失败。返回里面的 reason 是 invalid_key。看到这个结果请先核对密钥。核对无误后仍然失败请联系管理员重新确认密钥状态。")}</p>
                          <p className="mt-4 text-[12px] font-black text-black">{tz("通用请求格式")}</p>
                          <div className="mt-2">
                            <WsDocCode code={apiDoc(tz("curl -X POST https://aiqq.io/actions -H \"Content-Type: application/json\" -d '{\"action\":\"接口名\",\"args\":{\"wholesalerKey\":\"wh_你的密钥\"}}'"))} />
                          </div>
                          <p className="mt-3 text-[12.5px] leading-relaxed text-[#43536e]">{tz("成功时返回里面的 ok 是 true。失败时 ok 是 false。失败原因看 reason 字段。")}</p>
                        </div>

                        <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                          <h3 className="font-display text-[17px] font-black">{tz("调用规则")}</h3>
                          <div className="mt-3 space-y-3">
                            <div className="rounded-[16px] border border-[#e4e9f1] bg-[#f7f9fc] p-3.5">
                              <p className="text-[13px] font-black text-black">{tz("金额口径")}</p>
                              <p className="mt-1 text-[12.5px] leading-relaxed text-[#43536e]">{tz("所有金额都是 USDT 字符串。例如 &quot;9.8000&quot;。不要把金额当成普通数字直接拼接展示。建议你在自己系统里面按字符串或者按高精度小数处理金额。")}</p>
                              <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#43536e]">{tz("大部分商品的批发价等于商品人民币价除以平台 USDT 汇率再乘以你的默认折扣。平台调整 USDT 汇率时这些商品的批发价会自动跟着变。部分商品可能是平台给你定的固定专属价。专属价直接用 USDT 定，不跟汇率变。商品列表里 priceType 是 fixed 的就是专属价。每次下单前重新查一次商品列表就能拿到最新批发价。下单时可以把看到的单价放进 expectedUnitPriceUsdt。价格变了系统会拒单，不会按新价扣款。")}</p>
                            </div>
                            <div className="rounded-[16px] border border-[#e4e9f1] bg-[#f7f9fc] p-3.5">
                              <p className="text-[13px] font-black text-black">{tz("限流")}</p>
                              <p className="mt-1 text-[12.5px] leading-relaxed text-[#43536e]">{tz("下单接口每家批发商默认每分钟最多调用 60 次。超过这个次数后下单会返回 rate_limited。下一分钟自动恢复。请在本地做好节流。查询类接口不按这个次数限制，但也不要用高频轮询反复查余额或者反复查订单。需要刷新状态时请拉开调用间隔。")}</p>
                            </div>
                            <div className="rounded-[16px] border border-[#e4e9f1] bg-[#f7f9fc] p-3.5">
                              <p className="text-[13px] font-black text-black">{tz("5U 门槛")}</p>
                              <p className="mt-1 text-[12.5px] leading-relaxed text-[#43536e]">{tz("下单前账户余额必须大于 5U。余额不大于 5U 时下单接口会返回 balance_below_minimum。这个结果表示当前余额没有达到下单门槛。请先充值。充值到账后再重新下单。")}</p>
                            </div>
                            <div className="rounded-[16px] border border-[#e4e9f1] bg-[#f7f9fc] p-3.5">
                              <p className="text-[13px] font-black text-black">{tz("下单幂等")}</p>
                              <p className="mt-1 text-[12.5px] leading-relaxed text-[#43536e]">{tz("下单时请传入你自己平台的订单号 wholesalerOrderNo。同一个订单号重复提交时系统会返回同一单。系统不会重复扣款。网络超时后请用同一个订单号重试。不要每次重试都换一个新订单号。")}</p>
                            </div>
                          </div>
                        </div>

                        <WsApiDocSection
                          title={tz("wholesalerGetBalance 查余额")}
                          purpose={tz("查询当前账户余额和你的默认折扣。建议在下单前先调用一次确认余额是否大于 5U。")}
                          params={[
                            { name: "wholesalerKey", desc: tz("必填。管理员发给你的密钥。以 wh_ 开头。") },
                          ]}
                          returns={[
                            { name: "balanceUsdt", desc: tz("当前余额。单位是 USDT。格式是字符串。例如 \"200.0000\"。") },
                            { name: "discountPct", desc: tz("你的默认折扣百分比。例如 98 表示按原价的 98% 结算。有专属价的商品按专属价结算，不用这个折扣。") },
                            { name: "name", desc: tz("你的批发商名称。") },
                          ]}
                          curlCode={apiDoc(tz("curl -X POST https://aiqq.io/actions -H \"Content-Type: application/json\" -d '{\"action\":\"wholesalerGetBalance\",\"args\":{\"wholesalerKey\":\"wh_你的密钥\"}}'"))}
                          responseCode={tz("{\n  \"ok\": true,\n  \"balanceUsdt\": \"200.0000\",\n  \"discountPct\": 98,\n  \"name\": \"示例批发商\"\n}")}
                        />

                        <WsApiDocSection
                          title={tz("wholesalerGetProducts 商品列表")}
                          purpose={tz("获取当前可以采购的卡券商品。返回的批发价已经按你的价格算好。按折扣算的商品在平台改汇率后会自动更新。专属价的商品是固定 USDT 价，不跟汇率变。")}
                          params={[
                            { name: "wholesalerKey", desc: tz("必填。管理员发给你的密钥。以 wh_ 开头。") },
                          ]}
                          returns={[
                            { name: "products", desc: tz("商品数组。数组里面每一项是一个可以采购的商品规格。") },
                            { name: "products.specId", desc: tz("商品规格编号。下单时把这个值传给 specId。") },
                            { name: "products.specName", desc: tz("商品规格名称。直接展示给你的运营人员核对即可。") },
                            { name: "products.wholesalePriceUsdt", desc: tz("批发价。单位是 USDT。已经按你的价格算好。格式是 4 位小数的字符串。例如 \"9.8000\"。") },
                            { name: "products.stock", desc: tz("当前可用库存数量。库存是 0 时暂时不能下单。") },
                            { name: "products.priceType", desc: tz("价格类型。fixed 表示专属价，固定 USDT，不跟汇率变。discount 表示按默认折扣算。老的接入可以不管这个字段。") },
                            { name: "products.priceUpdatedAt", desc: tz("专属价最后修改的时间。单位是毫秒时间戳。按折扣算的商品是 0。") },
                          ]}
                          curlCode={apiDoc(tz("curl -X POST https://aiqq.io/actions -H \"Content-Type: application/json\" -d '{\"action\":\"wholesalerGetProducts\",\"args\":{\"wholesalerKey\":\"wh_你的密钥\"}}'"))}
                          responseCode={tz("{\n  \"ok\": true,\n  \"products\": [\n    {\n      \"specId\": 123,\n      \"specName\": \"示例商品规格\",\n      \"wholesalePriceUsdt\": \"9.8000\",\n      \"stock\": 50,\n      \"priceType\": \"discount\",\n      \"priceUpdatedAt\": 0\n    }\n  ]\n}")}
                        />

                        <WsApiDocSection
                          title={tz("wholesalerCreateOrder 下单")}
                          purpose={tz("按批发价采购卡券。成功后接口会直接返回卡密数组。你可以把卡密直接展示在你自己平台的订单详情里面。")}
                          params={[
                            { name: "wholesalerKey", desc: tz("必填。管理员发给你的密钥。以 wh_ 开头。") },
                            { name: "specId", desc: tz("必填。商品规格编号。从商品列表接口的 specId 里面取。") },
                            { name: "quantity", desc: tz("必填。购买数量。取值范围是 1 到 100。") },
                            { name: "wholesalerOrderNo", desc: tz("必填。你自己平台的订单号。用于幂等。同一个订单号重复提交只会返回同一单。系统不会重复扣款。") },
                            { name: "expectedUnitPriceUsdt", desc: tz("选填。你看到的单价，直接填商品列表里的 wholesalePriceUsdt。和当前单价对不上时返回 price_changed，不扣钱。不填就按当前价下单。") },
                          ]}
                          returns={[
                            { name: "orderId", desc: tz("平台生成的订单编号。后续查单时使用这个值。") },
                            { name: "totalUsdt", desc: tz("这一单实际扣除的总金额。单位是 USDT。格式是字符串。") },
                            { name: "codes", desc: tz("卡密数组。数组长度和购买数量一致。直接在你自己平台展示即可。") },
                          ]}
                          extra={tz("失败时看 reason。balance_below_minimum 表示下单前余额不足 5U。insufficient_balance 表示余额不够支付这一单。insufficient_stock 表示库存不足。invalid_spec 表示商品不存在或者已经不能采购。invalid_key 表示密钥无效。price_changed 表示价格刚更新，请重新查商品列表后再下单。not_for_sale 表示这个商品现在不卖给你。price_pending 表示这个商品的价格正在调整，请稍后再试。rate_limited 表示一分钟内下单次数太多，请等一分钟再试。这些情况都不会扣钱。")}
                          curlCode={apiDoc(tz("curl -X POST https://aiqq.io/actions -H \"Content-Type: application/json\" -d '{\"action\":\"wholesalerCreateOrder\",\"args\":{\"wholesalerKey\":\"wh_你的密钥\",\"specId\":123,\"quantity\":2,\"wholesalerOrderNo\":\"your-order-20261019-001\"}}'"))}
                          responseCode={`{
  "ok": true,
  "orderId": "WS202610190001",
  "totalUsdt": "19.6000",
  "codes": [
    "CARD-EXAMPLE-001",
    "CARD-EXAMPLE-002"
  ]
}`}
                        />

                        <WsApiDocSection
                          title={tz("wholesalerGetOrder 查单")}
                          purpose={tz("按平台订单编号查询单个订单。返回订单信息和这一单的全部卡密。")}
                          params={[
                            { name: "wholesalerKey", desc: tz("必填。管理员发给你的密钥。以 wh_ 开头。") },
                            { name: "orderId", desc: tz("必填。平台返回的订单编号。从下单接口的 orderId 里面取。") },
                          ]}
                          returns={[
                            { name: "order", desc: tz("订单对象。") },
                            { name: "order.id", desc: tz("订单编号。") },
                            { name: "order.specName", desc: tz("商品规格名称。") },
                            { name: "order.quantity", desc: tz("购买数量。") },
                            { name: "order.totalUsdt", desc: tz("订单总金额。单位是 USDT。格式是字符串。") },
                            { name: "order.status", desc: tz("订单状态。") },
                            { name: "order.createdAt", desc: tz("订单创建时间。") },
                            { name: "codes", desc: tz("卡密数组。内容和下单成功时返回的卡密一致。") },
                          ]}
                          curlCode={apiDoc(tz("curl -X POST https://aiqq.io/actions -H \"Content-Type: application/json\" -d '{\"action\":\"wholesalerGetOrder\",\"args\":{\"wholesalerKey\":\"wh_你的密钥\",\"orderId\":\"WS202610190001\"}}'"))}
                          responseCode={tz("{\n  \"ok\": true,\n  \"order\": {\n    \"id\": \"WS202610190001\",\n    \"specName\": \"示例商品规格\",\n    \"quantity\": 2,\n    \"totalUsdt\": \"19.6000\",\n    \"status\": \"completed\",\n    \"createdAt\": \"2026-10-19T00:00:00.000Z\"\n  },\n  \"codes\": [\n    \"CARD-EXAMPLE-001\",\n    \"CARD-EXAMPLE-002\"\n  ]\n}")}
                        />

                        <WsApiDocSection
                          title={tz("wholesalerListOrders 订单列表")}
                          purpose={tz("分页查询你的全部订单。适合在你自己后台做订单同步或者做对账。")}
                          params={[
                            { name: "wholesalerKey", desc: tz("必填。管理员发给你的密钥。以 wh_ 开头。") },
                            { name: "page", desc: tz("必填。页码。从 1 开始。") },
                            { name: "pageSize", desc: tz("必填。每页条数。最多 100。") },
                          ]}
                          returns={[
                            { name: "orders", desc: tz("订单数组。每一项的字段结构和查单接口里面的 order 一致。") },
                            { name: "total", desc: tz("订单总条数。用这个值计算总页数。") },
                          ]}
                          curlCode={apiDoc(tz("curl -X POST https://aiqq.io/actions -H \"Content-Type: application/json\" -d '{\"action\":\"wholesalerListOrders\",\"args\":{\"wholesalerKey\":\"wh_你的密钥\",\"page\":1,\"pageSize\":20}}'"))}
                          responseCode={tz("{\n  \"ok\": true,\n  \"orders\": [\n    {\n      \"id\": \"WS202610190001\",\n      \"specName\": \"示例商品规格\",\n      \"quantity\": 2,\n      \"totalUsdt\": \"19.6000\",\n      \"status\": \"completed\",\n      \"createdAt\": \"2026-10-19T00:00:00.000Z\"\n    }\n  ],\n  \"total\": 1\n}")}
                        />

                        <WsApiDocSection
                          title={tz("wholesalerGetLedger 账单明细")}
                          purpose={tz("分页查询账户账单。充值记录和采购扣款记录都在这里。适合做财务对账。")}
                          params={[
                            { name: "wholesalerKey", desc: tz("必填。管理员发给你的密钥。以 wh_ 开头。") },
                            { name: "page", desc: tz("必填。页码。从 1 开始。") },
                            { name: "pageSize", desc: tz("必填。每页条数。最多 100。") },
                          ]}
                          returns={[
                            { name: "entries", desc: tz("账单数组。每一项是一条资金记录。") },
                            { name: "entries.id", desc: tz("账单记录编号。") },
                            { name: "entries.kind", desc: tz("账单类型。recharge 表示充值入账。purchase 表示采购扣款。") },
                            { name: "entries.amountUsdt", desc: tz("这一条记录的金额变化。单位是 USDT。格式是字符串。") },
                            { name: "entries.balanceAfterUsdt", desc: tz("这一条记录完成后的账户余额。单位是 USDT。格式是字符串。") },
                            { name: "entries.refId", desc: tz("关联编号。采购记录会关联订单。充值记录会关联充值提交。") },
                            { name: "entries.note", desc: tz("备注说明。没有备注时可能是空值。") },
                            { name: "entries.createdAt", desc: tz("记录创建时间。") },
                            { name: "total", desc: tz("账单总条数。用这个值计算总页数。") },
                          ]}
                          curlCode={apiDoc(tz("curl -X POST https://aiqq.io/actions -H \"Content-Type: application/json\" -d '{\"action\":\"wholesalerGetLedger\",\"args\":{\"wholesalerKey\":\"wh_你的密钥\",\"page\":1,\"pageSize\":20}}'"))}
                          responseCode={`{
  "ok": true,
  "entries": [
    {
      "id": 1001,
      "kind": "purchase",
      "amountUsdt": "-19.6000",
      "balanceAfterUsdt": "180.4000",
      "refId": "WS202610190001",
      "note": "",
      "createdAt": "2026-10-19T00:00:00.000Z"
    }
  ],
  "total": 1
}`}
                        />

                        <WsApiDocSection
                          title={tz("wholesalerGetRechargeInfo 充值信息")}
                          purpose={tz("获取 USDT 充值信息。转账前先调用一次确认收款地址和起充金额。不要使用历史保存的地址直接转账。")}
                          params={[
                            { name: "wholesalerKey", desc: tz("必填。管理员发给你的密钥。以 wh_ 开头。") },
                          ]}
                          returns={[
                            { name: "address", desc: tz("收款地址。充值时把 USDT 转到这个地址。") },
                            { name: "network", desc: tz("收款网络。转账时必须选择同一个网络。选错网络可能导致资金无法找回。") },
                            { name: "minRechargeUsdt", desc: tz("起充金额。单位是 USDT。格式是字符串。低于这个金额的转账可能无法自动入账。") },
                          ]}
                          curlCode={apiDoc(tz("curl -X POST https://aiqq.io/actions -H \"Content-Type: application/json\" -d '{\"action\":\"wholesalerGetRechargeInfo\",\"args\":{\"wholesalerKey\":\"wh_你的密钥\"}}'"))}
                          responseCode={tz("{\n  \"ok\": true,\n  \"address\": \"0x示例收款地址\",\n  \"network\": \"plasma\",\n  \"minRechargeUsdt\": \"10.0000\"\n}")}
                        />

                        <WsApiDocSection
                          title={tz("wholesalerSubmitRechargeTx 提交充值")}
                          purpose={tz("转账完成后提交交易哈希和实际到账金额。系统会做链上核验。核验通过后自动入账。")}
                          params={[
                            { name: "wholesalerKey", desc: tz("必填。管理员发给你的密钥。以 wh_ 开头。") },
                            { name: "txid", desc: tz("必填。链上交易哈希。填写你在钱包或者交易所看到的完整哈希。") },
                            { name: "amountUsdt", desc: tz("必填。实际到账金额。单位是 USDT。请按收款地址实际收到的金额填写。格式是字符串。例如 \"200.0000\"。") },
                          ]}
                          returns={[
                            { name: "creditedUsdt", desc: tz("本次实际入账金额。单位是 USDT。格式是字符串。") },
                            { name: "balanceUsdt", desc: tz("入账完成后的账户余额。单位是 USDT。格式是字符串。") },
                          ]}
                          extra={tz("同一个交易哈希只能用一次。重复提交同一个哈希会返回 duplicate_txid。提交前请确认哈希没有填错。提交前请确认金额和链上实际到账金额一致。")}
                          curlCode={apiDoc(tz("curl -X POST https://aiqq.io/actions -H \"Content-Type: application/json\" -d '{\"action\":\"wholesalerSubmitRechargeTx\",\"args\":{\"wholesalerKey\":\"wh_你的密钥\",\"txid\":\"0x你的交易哈希\",\"amountUsdt\":\"200.0000\"}}'"))}
                          responseCode={`{
  "ok": true,
  "creditedUsdt": "200.0000",
  "balanceUsdt": "400.0000"
}`}
                        />

                        <div className="rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
                          <h3 className="font-display text-[17px] font-black">{tz("常见失败原因")}</h3>
                          <div className="mt-3">
                            <WsDocFieldList items={[
                              { name: "invalid_key", desc: tz("密钥无效。请核对密钥是否完整。请核对密钥是否已经失效。") },
                              { name: "balance_below_minimum", desc: tz("下单前余额不足 5U。请先充值再下单。") },
                              { name: "insufficient_balance", desc: tz("余额不够支付这一单。请充值或者减少购买数量。") },
                              { name: "insufficient_stock", desc: tz("库存不足。请减少购买数量或者稍后再试。") },
                              { name: "invalid_spec", desc: tz("商品不存在或者已经不能采购。请重新调用商品列表接口确认 specId。") },
                              { name: "duplicate_txid", desc: tz("这个交易哈希已经提交过。同一个哈希只能入账一次。") },
                            ]} />
                          </div>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {section === "me" && !showAgent && showHelp && openHelpArticle && (
          <div>
            <button type="button" onClick={() => setOpenHelpArticle(null)} className="jelly-press text-sm font-semibold" style={{ color: "var(--xp-blue-text)" }}>‹ {t("help.back", "返回帮助教程")}</button>
            <div className="mt-4 rounded-[28px] border-2 border-[#dde4ef] bg-white p-6">
              <p className="text-[11px] font-bold uppercase tracking-[0.14em]" style={{ color: "var(--xp-blue-text)" }}>{openHelpArticle.category} · {openHelpArticle.publishedLabel} {" "}{tz("· 约")}{" "}{openHelpArticle.readMinutes} {t("articles.minutes", "分钟")}</p>
              <h2 className="font-display mt-2 text-[24px] font-black leading-tight">{openHelpArticle.title}</h2>
              {openHelpArticle.excerpt ? <p className="mt-3 text-[13px] leading-relaxed text-[#6b7690]">{openHelpArticle.excerpt}</p> : null}
              <div className="my-4 border-t-2 border-[#eef1f6]" />
              <RichContent html={openHelpArticle.content} />
            </div>
          </div>
        )}

        {section === "me" && !showAgent && showHelp && !openHelpArticle && (
          <div>
            <button type="button" onClick={() => setShowHelp(false)} className="jelly-press text-sm font-semibold" style={{ color: "var(--xp-blue-text)" }}>‹ {t("me.title", "我的")}</button>
            <h1 className="font-display metal-title mt-3 text-[36px] font-black leading-none">{t("help.title", "帮助教程")}</h1>
            <p className="mt-2 text-[13px] leading-relaxed text-[#6b7690]">{t("help.subtitle", "下单、付款和交付常见问题都在这里")}</p>
            <div className="no-scrollbar -mx-4 mt-4 flex gap-2 overflow-x-auto px-4 pb-1">
              {helpCategories.map((c) => (
                <button key={c} type="button" onClick={() => setHelpCat(c)} className="jelly-press flex-none rounded-full border-2 px-4 py-2 text-[13.5px] font-extrabold" style={helpCat === c ? { background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: "var(--xp-btn-border)", boxShadow: "0 5px 0 rgba(0,0,0,0.28)" } : { background: "var(--xp-surface)", color: "var(--xp-text)", borderColor: "var(--xp-border)" }}>{tz(c)}</button>
              ))}
            </div>
            {pinnedHelp && helpCat === "全部" ? (
              <button type="button" aria-label={pinnedHelp.title} onClick={() => setOpenHelpArticle(pinnedHelp)} className="jelly-press mt-4 w-full rounded-[30px] border-2 border-black p-5 text-left shadow-[0_20px_40px_rgba(0,0,0,0.25)]" style={{ background: "radial-gradient(300px 160px at 85% -10%, rgba(255,255,255,.8), transparent 60%), linear-gradient(140deg,#8ecfff,#cfe9ff 70%,#fff)", color: "#06263f" }}>
                <p className="text-[11px] font-bold uppercase tracking-[0.14em]" style={{ color: "var(--xp-blue-text)" }}>{t("articles.pinned", "置顶")} · {pinnedHelp.category}</p>
                <p className="font-display mt-2 text-[22px] font-black leading-tight">{pinnedHelp.title}</p>
                <p className="mt-2 text-[13px] leading-relaxed" style={{ color: "#33566e" }}>{pinnedHelp.excerpt}</p>
                <div className="mt-4 flex items-center justify-between"><span className="rounded-full border-2 border-[#06263f] bg-white px-3.5 py-2 text-[13px] font-black text-black shadow-[0_4px_0_#06263f]">{t("articles.read", "阅读")} →</span><span className="text-[12px] font-bold">{tz("约")}{" "}{pinnedHelp.readMinutes} {t("articles.minutes", "分钟")}</span></div>
              </button>
            ) : null}
            <div className="mt-4 space-y-3">
              {shownHelp.map((a) => (
                <button key={a.id} type="button" aria-label={a.title} onClick={() => setOpenHelpArticle(a)} className="jelly-press flex w-full items-center gap-3 rounded-[26px] border-2 border-[#dde4ef] bg-white p-4 text-left shadow-[0_8px_0_rgba(16,24,40,0.05)]">
                  <span className="flex h-12 w-12 flex-none items-center justify-center rounded-[16px] border-2 border-black/40 text-white" style={{ background: a.isPinned ? "linear-gradient(140deg,#0d1520,#5f87a8)" : "linear-gradient(140deg,#000,#3a2f12)" }}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.7A1.7 1.7 0 0 0 5 19.7z" /><path d="M5 16.5V4.5M19 18H6.7M9 7.5h6" /></svg>
                  </span>
                  <span className="min-w-0 flex-1"><span className="font-display block text-[15px] font-black leading-snug">{a.title}</span><span className="mt-0.5 block text-[12px] text-[#6b7690]">{a.category} · {a.publishedLabel} {" "}{tz("· 约")}{" "}{a.readMinutes} {t("articles.minutes", "分钟")}</span>{a.isPinned ? <span className="mt-1 inline-block rounded-full border-[1.5px] border-[#bcdcff] bg-[#e8f3ff] px-2 py-0.5 text-[10.5px] font-extrabold" style={{ color: "var(--xp-blue-text)" }}>{t("articles.pinned", "置顶")}</span> : null}</span>
                  <span className="flex-none rounded-full border-2 border-[#bcdcff] bg-[#e8f3ff] px-3 py-2 text-[12px] font-black" style={{ color: "var(--xp-blue-text)" }}>{t("articles.read", "阅读")}</span>
                </button>
              ))}
              {shownHelp.length === 0 ? <p className="text-[13px] text-[#6b7690]">{t("help.empty", "这个分类下还没有内容。")}</p> : null}
            </div>
          </div>
        )}

        {section === "me" && !showAgent && !showHelp && (
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#6b7690]">{agentBranding?.storeName || siteName()}</p>
            <h1 className="font-display metal-title mt-1 text-[36px] font-black leading-none">{t("me.title", "我的")}</h1>
            <div className="xp-sheen mt-5 flex items-center gap-4 overflow-hidden rounded-[24px] border p-5" style={{ background: "var(--xp-hero-bg)", borderColor: "rgba(227,199,102,0.32)", boxShadow: "var(--xp-card-shadow)" }}>
              <img src={agentBranding?.logoUrl || settings.site_logo_url || "./assets/logo.webp"} alt={agentBranding?.storeName ? `${agentBranding.storeName} Logo` : `${siteName()} Logo`} className="h-16 w-16 flex-none rounded-full object-cover" style={{ boxShadow: "0 0 0 2px rgba(227,199,102,0.55), 0 10px 24px rgba(0,0,0,0.5)" }} />
              <div className="min-w-0">
                <p className="font-display metal-title truncate text-[23px] font-black leading-tight">{agentBranding?.storeName || siteName()}</p>
                {/* a hosted shop sells no 虚拟卡 and is the owner's own, not 「平台运营」 */}
                <p className="mt-1 text-[12px] font-semibold" style={{ color: "var(--xp-dim)" }}>{isHostedShop() ? tz("自动发货 · 订单随时可查") : tz("AI 会员代充 · 虚拟卡 · 自动交付")}</p>
                {isHostedShop() ? null : <span className="mt-2 inline-flex rounded-full px-2.5 py-0.5 text-[10.5px] font-black tracking-[0.16em]" style={{ background: "rgba(227,199,102,0.1)", color: "#f3d98a", border: "1px solid rgba(227,199,102,0.4)" }}>{tz("平台运营")}</span>}
              </div>
            </div>
            <div className="mt-4 space-y-3">
              {[
                ...(partnersOn || wholesaleOn ? [{ title: t("me.agent", "合作中心"), desc: partnersOn && wholesaleOn ? t("me.agent_desc", "合作 · 批发合作") : partnersOn ? tz("合作") : tz("批发合作"), action: () => { setNotice(""); setShowAgent(true); setAgentView("home"); if (partnersOn) setCoopTab("agent"); else openWholesaleTab(); } }] : []),
                { title: t("me.help", "帮助教程"), desc: t("me.help_desc", "使用教程 · 知识科普 · 避坑指南"), action: () => { setNotice(""); setShowHelp(true); setHelpCat("全部"); setOpenHelpArticle(null); } },
                // 自助工具 (never had anything) and GPT 代充 (the same as the shop's own product) are gone
              ].map((row) => (
                <button key={row.title} type="button" onClick={row.action} className="jelly-press flex w-full items-center justify-between rounded-[22px] border border-[#dbe3ef] bg-white p-4.5 text-left">
                  <span><span className="font-display block text-[15px] font-black">{row.title}</span><span className="mt-0.5 block text-[12px] text-[#6b7690]">{row.desc}</span></span><span className="font-display text-[18px] font-black text-[#98a2b8]">›</span>
                </button>
              ))}
              <div className="rounded-[22px] border border-[#dbe3ef] bg-white p-4">
                <span className="font-display block text-[15px] font-black">{t("me.contact", "联系我们")}</span>
                <p className="mt-1 text-[12.5px] leading-relaxed text-[#6b7690]">{settings["contact_intro"] ?? tz("有问题随时联系我们，工作时间内回复。")}</p>
                {aiOn ? (
                  <button type="button" onClick={() => openAi()} className="jelly-press mt-3 flex w-full items-center justify-between rounded-[16px] border border-[#dbe3ef] px-3.5 py-3 text-left">
                    <span><span className="block text-[13.5px] font-black">{tz("AI 客服（24 小时）")}</span><span className="block text-[11.5px] text-[#6b7690]">{tz("购买、付款、发货的问题可以先问 AI")}</span></span>
                    <span className="font-display text-[18px] font-black text-[#98a2b8]">›</span>
                  </button>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  {shownContactMethods.map((method, index) => {
                    const className = `rounded-full border-2 px-4 py-2 text-[12.5px] ${index === 0 ? "border-[#bcdcff] bg-[#e8f3ff] font-black text-[#0b5fa5]" : "border-[#dde4ef] bg-[#f7f9fc] font-bold text-[#43536e]"}`;
                    const label = `${method.name} ${method.content}`;
                    return method.link ? (
                      <a key={method.id} href={safeHref(method.link)} target={method.link.startsWith("mailto:") ? undefined : "_blank"} rel={method.link.startsWith("mailto:") ? undefined : "noreferrer"} className={`jelly-press ${className}`}>{label}</a>
                    ) : (
                      <span key={method.id} className={className}>{label}</span>
                    );
                  })}
                  {shownContactMethods.length === 0 && (agentBranding != null || !contactMethodsQ.isPending) ? <span className="text-[12.5px] font-semibold text-[#6b7690]">{tz("暂未设置联系方式")}</span> : null}
                </div>
              </div>
              <div className="rounded-[22px] border border-[#dbe3ef] bg-white p-4">
                <span className="font-display block text-[15px] font-black">{t("me.version", "显示版本")}</span>
                <span className="mt-0.5 block text-[12px] text-[#6b7690]">{tz("当前：")}{desktop ? t("me.version_desktop", "电脑版") : t("me.version_mobile", "手机版")} · {settings["app_version"] ?? ""}</span>
                <div className="mt-3 flex rounded-full border-2 border-[#d3dce9] bg-[#e9eef6] p-1">
                  {([["auto", t("me.version_auto", "自动（推荐）")], ["mobile", t("me.version_mobile", "手机版")], ["desktop", t("me.version_desktop", "电脑版")]] as [VersionPref, string][]).map(([k, label]) => (
                    <button key={k} type="button" onClick={() => setPref(k)} className="jelly-press flex-1 rounded-full py-2 text-[12.5px] font-bold" style={versionPref === k ? { background: "var(--xp-surface-3)", color: "var(--xp-text)", boxShadow: "0 4px 12px rgba(0,0,0,0.45)" } : { color: "#6b7690" }}>{label}</button>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between rounded-[22px] border border-[#dbe3ef] bg-white p-4">
                <span className="font-display block text-[15px] font-black">语言 / Language</span>
                <LangToggle lang={lang} onChange={switchLang} />
              </div>
              {notice ? <p className="mt-3 rounded-[18px] border-2 border-[#bcdcff] bg-[#e8f3ff] p-3.5 text-[13px] font-semibold" style={{ color: "var(--xp-blue-text)" }}>{notice}</p> : null}
              {/* only on a browser already signed in to the admin (redesign plan: customers never see it) */}
              {storeData?.agent == null && hasAdminSession() ? <a href="#/admin" className="mt-3 block text-center text-[11px] font-semibold text-[#98a2b8] underline">{tz("管理后台")}</a> : null}
              <LegalFooter settings={settings} lang={lang} agentName={storeData?.agent ? (agentBranding?.storeName || storeData.agent.name) : null} agentContact={agentBranding?.contact || null} />
            </div>
          </div>
        )}
      </div>


      {showZero && detail ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6" style={{ backdropFilter: "blur(3px)" }}>
          <div className="pop-in w-full max-w-[380px] rounded-[34px] border-[3px] border-black bg-white p-6 shadow-[0_12px_0_rgba(0,0,0,0.35),0_34px_64px_rgba(0,0,0,0.4)]">
            <div className="jelly mb-3 flex h-[54px] w-[54px] items-center justify-center rounded-[18px] border-[2.5px] text-[26px]" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: GOLD_DEEP, boxShadow: "var(--xp-btn-shadow)" }}>🎟</div>
            <h3 className="font-display text-[17px] font-black leading-relaxed">{t("detail.zero_title", "你用了大额优惠券，这单要付 0 元，直接提交吗？")}</h3>
            <p className="mt-2 text-[13px] leading-relaxed text-[#6b7690]">{t("detail.zero_desc", "直接提交后，优惠券会立即使用，订单会直接进入办理。「我再想想」会返回修改，不使用优惠券、不生成订单。")}</p>
            <div className="mt-4 flex gap-2.5">
              <button type="button" onClick={() => setShowZero(false)} className="jelly-press flex-1 rounded-full border-[2.5px] border-[#bcdcff] bg-[#e8f3ff] py-3 text-[15px] font-black shadow-[0_7px_0_#c8def5]" style={{ color: "var(--xp-blue-text)" }}>{t("detail.zero_cancel", "我再想想")}</button>
              <button type="button" disabled={createMut.isPending} onClick={() => createMut.mutate({ confirmZeroPay: true })} className="jelly-press flex-1 rounded-full border-[2.5px] border-black bg-black py-3 text-[15px] font-black text-white shadow-[0_7px_0_#3d3d3d] disabled:opacity-50">{t("detail.zero_confirm", "直接提交")}</button>
            </div>
          </div>
        </div>
      ) : null}

      {/* company footer with the legal links (legal step 1) at the bottom of the shop home; the Me page has its own */}
      {section === "shop" && !productPageOpen && !cartOpen ? <div className={desktop ? "mx-auto w-full max-w-6xl px-8 pb-28" : "px-4 pb-32"}><LegalFooter settings={settings} lang={lang} agentName={storeData?.agent ? (agentBranding?.storeName || storeData.agent.name) : null} agentContact={agentBranding?.contact || null} /></div> : null}

      {/* AI 客服 (L5): desktop button bottom-right (not while the cart or payment overlay is up); the panel on every size */}
      {aiOn && desktop && !aiOpen && !cartOpen && checkoutStage !== "payment" ? <AiSupportButton onClick={() => openAi()} /> : null}
      {usdtSheet ? <UsdtPaySheet open onClose={() => setUsdtSheet(null)} kind={usdtSheet.kind} id={usdtSheet.id} email={usdtSheet.email} secret={usdtSheet.secret} t={t} lang={lang} onSupport={aiOn ? () => { setUsdtSheet(null); openAi(tz("我已付款但没变化")); } : undefined} onPaid={() => { void queryClient.invalidateQueries(); }} /> : null}
      <AiSupportChat open={aiOpen} onClose={() => setAiOpen(false)} lang={lang} agentRef={agentRef} desktop={desktop} getTurnstileToken={aiTurnstileToken} seedQuestion={aiSeed} fallbackContacts={shownContactMethods.map((m) => ({ name: m.name, content: m.content, link: m.link }))} />
      {/* phones: a gold bar above the navigation while the cart has something (redesign plan); desktop: the cart is in the top bar */}
      {cartCount > 0 && section === "shop" && !cartOpen && checkoutStage !== "payment" && !desktop && !productPageOpen ? (
        <button type="button" aria-label={tf("购物车 {0} 件", cartCount)} onClick={() => { setCartMsg(""); setCartOpen(true); }}
          className="jelly-press xp-cart-bar fixed inset-x-3 bottom-[86px] z-40 mx-auto flex max-w-[420px] items-center justify-between gap-3 rounded-full px-5 py-3 text-[14px] font-black"
          style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", boxShadow: "0 10px 26px rgba(0,0,0,0.45)" }}>
          <span>{t("cart.title", "购物车")} {cartCount} {t("detail.quantity_unit", "件")} · ¥{cartTotal.toFixed(2)}</span>
          <span>{t("cart.go_checkout", "去结算")} →</span>
        </button>
      ) : null}
      {cartOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-3 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="cart-title">
          <div className="max-h-[88vh] w-full max-w-[430px] overflow-y-auto rounded-[28px] border-2 border-[#dde4ef] p-5" style={{ background: "var(--xp-surface)" }}>
            <div className="flex items-center justify-between"><h2 id="cart-title" className="font-display text-[20px] font-black">{t("cart.title", "购物车")}</h2><button type="button" onClick={() => setCartOpen(false)} className="text-[13px] font-bold" style={{ color: "var(--xp-blue-text)" }}>{t("cart.close", "继续购物")}</button></div>
            {cartItems.length === 0 ? <p className="mt-4 text-[13px] text-[#6b7690]">{t("cart.empty", "购物车是空的。")}</p> : (
              <div className="mt-4 space-y-2.5">
                {cartItems.map((l) => (
                  <div key={l.specId} className="rounded-[18px] border-2 border-[#dde4ef] p-3">
                    <div className="flex items-start justify-between gap-2"><p className="font-display min-w-0 text-[14px] font-black">{l.brand.name} · {l.spec.name}</p><button type="button" onClick={() => setLineQty(l.specId, 0)} className="flex-none text-[12px] font-bold text-red-500">{t("cart.remove", "删除")}</button></div>
                    <div className="mt-2 flex items-center justify-between">
                      <span className="text-[12.5px] text-[#6b7690]">¥{l.unit} × {l.quantity} · {stockText(levelOf(l.spec), t)}</span>
                      <span className="flex items-center gap-2">
                        <button type="button" aria-label={tz("减少")} disabled={l.quantity <= 1} onClick={() => setLineQty(l.specId, l.quantity - 1)} className="h-8 w-8 rounded-full border-2 border-[#dde4ef] font-black disabled:opacity-40">−</button>
                        <span className="w-6 text-center font-black">{l.quantity}</span>
                        <button type="button" aria-label={tz("增加")} disabled={l.quantity >= l.max} onClick={() => setLineQty(l.specId, l.quantity + 1)} className="h-8 w-8 rounded-full border-2 border-[#dde4ef] font-black disabled:opacity-40">+</button>
                      </span>
                    </div>
                  </div>
                ))}
                <div className="pt-1">
                  <p className="mb-1.5 text-[13px] font-bold text-[#43536e]">{t("detail.coupon_title", "优惠券")} <span className="text-[12px] font-medium text-[#6b7690]">{tz("可选，一次付款只能用一张")}</span></p>
                  {cartCouponLive ? (
                    <div className="flex items-center justify-between gap-2 rounded-[16px] border-2 border-[#f3dd9a] bg-[#fff8e1] px-3.5 py-2.5 text-[13px] font-bold">
                      <span>🎟 {cartCouponLive.name} <span style={{ color: "#8a6d1f" }}>-¥{cartCouponLive.discount}</span></span>
                      <button type="button" onClick={() => { setCartCoupon(null); setCartCouponMsg(""); }} className="text-[12px] font-bold text-red-500">{tz("不用了")}</button>
                    </div>
                  ) : (
                    <div className="flex gap-2">
                      <input aria-label={tz("购物车优惠券")} value={cartCouponInput} onChange={(e) => { setCartCouponInput(e.target.value); setCartCouponMsg(""); }} placeholder={t("detail.coupon_placeholder", "输入优惠券码，没有可不填")} className="min-w-0 flex-1 rounded-[16px] border-2 border-[#dde4ef] bg-white px-3.5 py-2.5 text-sm font-semibold" />
                      <button type="button" disabled={cartCouponMut.isPending} onClick={() => cartCouponInput.trim() && cartCouponMut.mutate()} className="flex-none rounded-full border-[2.5px] border-[#bcdcff] bg-[#e8f3ff] px-4 text-sm font-black" style={{ color: "var(--xp-blue-text)" }}>{t("detail.coupon_apply", "使用")}</button>
                    </div>
                  )}
                  {cartCoupon && !cartCouponLive ? <p className="mt-1.5 text-[12.5px] font-semibold text-[#8a6d1f]">{tz("购物车变了，请再点一次「使用」核对优惠券。")}</p> : null}
                  {cartCouponMsg ? <p className="mt-1.5 text-[12.5px] font-semibold text-red-500">{cartCouponMsg}</p> : null}
                </div>
                <p className="pt-1 text-right font-display text-[17px] font-black">{t("detail.total_label", "应付")} ¥{cartTotal.toFixed(2)}{cartCouponLive ? <span className="ml-1 text-[12px] font-semibold text-[#98a2b8] line-through">¥{cartListTotal.toFixed(2)}</span> : null} · {cartCount} {t("detail.quantity_unit", "件")}</p>
                {cartUsdtOnly ? <UsdtOnlyNotice thresholdYuan={usdtOnlyFrom} t={t} onSupport={aiOn ? () => openAi(tz("满 ¥200 为什么只能 USDT？")) : undefined} /> : null}
                <p className="rounded-[14px] bg-[#e8f3ff] px-3 py-2 text-[12px] font-semibold leading-relaxed" style={{ color: "var(--xp-blue-text)" }}>{t("detail.partial_notice", "一次付款，每件单独发货。库存不够时先发有货的，其余到货后自动补发，并邮件通知你。")}</p>
                <div className="space-y-2 pt-1">
                  <input aria-label={t("orders.email", "邮箱")} value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("detail.email", "收货邮箱")} className="w-full rounded-[16px] border-2 border-[#dde4ef] bg-white px-3.5 py-3 text-sm font-semibold" />
                  <input aria-label={tz("再次输入邮箱")} value={emailConfirm} onChange={(e) => setEmailConfirm(e.target.value)} placeholder={t("detail.email_confirm", "再输一次邮箱")} className="w-full rounded-[16px] border-2 border-[#dde4ef] bg-white px-3.5 py-3 text-sm font-semibold" />
                  <input aria-label={t("orders.password", "查单密码")} type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t("detail.password", "查单密码（至少 6 位）")} className="w-full rounded-[16px] border-2 border-[#dde4ef] bg-white px-3.5 py-3 text-sm font-semibold" />
                  {cartPayments.length === 0 ? <p className="text-[12px] font-semibold text-red-500">{tz("购物车里的商品没有共同的付款方式，请分开购买。")}</p> : (
                    <select aria-label={tz("付款方式")} value={cartSelectedPay?.id ?? ""} onChange={(e) => setCartPay(Number(e.target.value))} className="w-full rounded-[16px] border-2 border-[#dde4ef] bg-white px-3.5 py-3 text-sm font-semibold">
                      {cartPayments.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  )}
                  {isQrPayKey(cartSelectedPay?.methodKey) && cartTotal > 0 ? <input aria-label={tz("付款凭证")} value={cartProof} onChange={(e) => setCartProof(e.target.value)} placeholder={tf("付款凭证（转账 ¥{0} 后填写）", cartTotal.toFixed(2))} className="w-full rounded-[16px] border-2 border-[#dde4ef] bg-white px-3.5 py-3 text-sm font-semibold" /> : null}
                </div>
                <LegalConsent checked={legalAck} onChange={setLegalAck} lang={lang} usdt={cartSelectedPay?.methodKey === "usdt"} />
                {cartMsg ? <p role="alert" className="text-[12.5px] font-semibold text-red-500">{cartMsg}</p> : null}
                <p className="rounded-[14px] bg-[#fff7e0] px-3 py-2 text-[12px] font-semibold leading-relaxed text-[#7a5b12]">{tz("请在本页下单付款。私下转账出了问题，平台查不到，也帮不了你。")}</p>
                <button type="button" disabled={cartCheckoutMut.isPending || cartPayments.length === 0} onClick={checkoutCart} aria-disabled={!legalAck && settings["legal_consent_required"] !== "0"} className={`jelly-press mt-1 w-full rounded-full border-[2.5px] border-black bg-black py-3.5 text-[15px] font-black text-white shadow-[0_7px_0_#3d3d3d] disabled:opacity-50 ${!legalAck && settings["legal_consent_required"] !== "0" ? "opacity-50" : ""}`}>{cartCheckoutMut.isPending ? tz("正在创建订单…") : t("cart.checkout", "去付款")}</button>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {desktop || productPageOpen || lite ? null : <nav
        ref={navRef}
        aria-label={tz("主导航")}
        className="glass-nav fixed bottom-2 left-1/2 z-40 flex w-[calc(100%-16px)] max-w-[430px] items-end px-1.5 pb-1.5 pt-1"
        style={{ backdropFilter: "blur(26px) saturate(1.9)" }}
      >
        {([
          { key: "shop" as Section, label: t("nav.shop", "购物"), icon: <svg width="23" height="23" viewBox="0 0 24 24" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M4 9.5L12 4l8 5.5V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z" /><path d="M9.5 20v-6h5v6" /></svg> },
          { key: "orders" as Section, label: t("nav.orders", "查订单"), icon: <svg width="23" height="23" viewBox="0 0 24 24" fill="none" strokeWidth="1.8" strokeLinecap="round" aria-hidden><rect x="5" y="4" width="14" height="17" rx="2.5" /><path d="M9 4.5V3h6v1.5M9 10h6M9 14h6" /></svg> },
          { key: "card" as Section, label: t("nav.card", "虚拟卡"), center: true, icon: <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" aria-hidden><rect x="3" y="6" width="18" height="13" rx="3" /><path d="M3 10.5h18M7 15.5h4" /></svg> },
          { key: "activities" as Section, label: t("nav.activities", "活动"), icon: <svg width="23" height="23" viewBox="0 0 24 24" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 3l1.8 4.2L18.5 9l-4.7 1.8L12 15l-1.8-4.2L5.5 9l4.7-1.8z" /><path d="M18.5 15.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" /></svg> },
          { key: "me" as Section, label: t("nav.me", "我的"), icon: <svg width="23" height="23" viewBox="0 0 24 24" fill="none" strokeWidth="1.8" strokeLinecap="round" aria-hidden><circle cx="12" cy="8" r="3.6" /><path d="M5 20c1.4-3.2 4-4.6 7-4.6s5.6 1.4 7 4.6" /></svg> },
        ]).filter((item) => !(isHostedShop() && item.key === "card")).map((item) => {
          const active = section === item.key;
          if (item.center) {
            return (
              <button
                key={item.key}
                type="button"
                aria-label={item.label}
                aria-current={active ? "page" : undefined}
                onClick={() => setSection(item.key)}
                className={`mobile-nav-item relative flex flex-1 flex-col items-center justify-end px-1 pb-0 pt-[30px] text-[9.5px] leading-none${active ? " mobile-nav-item-active" : ""}`}
                style={{ color: active ? "var(--xp-accent-active)" : "var(--xp-dim)", fontWeight: active ? 700 : 500 }}
              >
                <span
                  className="glass-nav-center-btn absolute left-1/2 top-0 flex h-[38px] w-[38px] items-center justify-center rounded-[15px] border-2"
                  style={{ background: "var(--xp-btn-bg)", borderColor: "var(--xp-btn-border)", boxShadow: "var(--xp-btn-shadow), 0 14px 26px rgba(0,0,0,0.35)", marginLeft: -21, marginTop: -14 }}
                ><span className="jelly flex items-center justify-center">{item.icon}</span></span>
                <span className="glass-nav-label block whitespace-nowrap leading-[12px]">{item.label}</span>
              </button>
            );
          }
          return (
            <button
              key={item.key}
              type="button"
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              onClick={() => { setSection(item.key); if (item.key === "shop") setDetailSpecId(null); if (item.key === "activities") setOpenArticle(null); if (item.key === "me") { setShowHelp(false); setOpenHelpArticle(null); setShowAgent(false); setAgentView("home"); } }}
              className={`mobile-nav-item flex flex-1 flex-col items-center gap-0 rounded-[15px] px-1 py-1 text-[9.5px]${active ? " mobile-nav-item-active" : ""}`}
              style={{ color: active ? "var(--xp-accent-active)" : "var(--xp-dim)", fontWeight: active ? 700 : 400, stroke: active ? "var(--xp-accent-active)" : "var(--xp-dim)" }}
            >
              <span className="mobile-nav-glyph" style={{ stroke: active ? "var(--xp-accent-active)" : "var(--xp-dim)", color: active ? "var(--xp-accent-active)" : "var(--xp-dim)" }}>{item.icon}</span>
              <span className="glass-nav-label">{item.label}</span>
              {active ? <span aria-hidden className="nav-active-dot block h-[5px] w-[5px] rounded-full" style={{ background: "var(--xp-accent-active)", boxShadow: "0 0 8px rgba(227,199,102,0.9)" }} /> : <span aria-hidden className="block h-[5px] w-[5px]" />}
            </button>
          );
        })}
      </nav>}
    </div>
  );
}

function isEpayMethod(key?: string) {
  return !!key && ["zpay", "zpay_alipay", "zpay_wxpay", "epay_alipay", "epay_wxpay"].includes(key);
}
function epayArgs(key:string) {
  return {managed:key.startsWith("epay_"),payType:key.endsWith("_wxpay") ? "wxpay" as const : "alipay" as const};
}
