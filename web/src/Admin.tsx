import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, financeDashboardApi, gptAdminApi, settlementRefineAdminApi, wholesalerAdminApi, type FinanceDashboardOrder, type GptFulfillmentAnalysisResult, type SettlementMethod, type Wholesaler, type WholesalerLedgerEntry } from "./api";
import { RichContent, coverSrc, safeHref } from "./rich";
import { VoucherPoolsAdmin } from "./VoucherPoolsAdmin";
import { CouponsAdmin } from "./CouponsAdmin";
import { GptAutoAdmin, openGptCaptcha } from "./GptAutoAdmin";
import { AgentDomainsAdmin, CfSaasKeysCard } from "./AgentDomainsAdmin";
import { AlipayAccountsAdmin } from "./AlipayAccountsAdmin";
import { EmailTemplateEditor, EmailUsageCard } from "./EmailTemplateEditor";
import { VoucherImportAdmin } from "./VoucherImportAdmin";
import { RestockProvidersAdmin } from "./RestockProvidersAdmin";
import { JobsAdmin } from "./JobsAdmin";
import { BreakerAdmin, BreakerHomeButton } from "./BreakerAdmin"; // 紧急熔断 (phase5-breaker.md)
import { AiSupportAdmin } from "./AiSupportAdmin";
import { FlowsAdmin } from "./FlowsAdmin";
import { SourcedProductsAdmin } from "./SourcedProductsAdmin";
import { ProductEnglishAdmin } from "./ProductEnglishAdmin";
import { LegalAdmin } from "./LegalAdmin";
import { RichContentAdmin } from "./RichContentAdmin"; // 商品详情 (phase5-rich-content.md)
import { UsdtAdmin } from "./UsdtAdmin"; // 钱 › USDT 收款 (phase5-usdt.md)
import { SelfCollectAdmin } from "./SelfCollectAdmin"; // 合作伙伴和批发 › 合作伙伴自有收款 (phase5-self-collect.md)
import { BannersAdmin } from "./BannersAdmin"; // 横幅和公告 (phase5-rich-content.md)
import { AgentPermAdmin } from "./AgentPermAdmin"; // 合作权限和分级 (phase5-agent-perm.md)
import { ReferralAdmin } from "./ReferralAdmin"; // 推广员 (phase5-referral.md)
import { LotteryAdmin } from "./LotteryAdmin"; // 抽奖转盘 (phase5-lottery.md)
import { ShareAdmin } from "./ShareAdmin"; // 商品分享 (phase5-share.md)
import { UpstreamPage } from "./admin/UpstreamPage"; // 店主之间批发
import { SupplyGuidePage } from "./admin/SupplyGuide"; // 进货指南 (2026-12-09)
import { OrderFlows } from "./admin/OrderFlows"; // 订单页顶上的「一张订单怎么走」 (2026-12-09)
import { MorePage } from "./admin/MorePage"; // 更多功能 (2026-12-09)
import { TelegramPage } from "./admin/TelegramPage"; // Telegram 提醒
import { TgGroupPage } from "./admin/TgGroupPage"; // Telegram 群机器人
import { AgentManagement } from "./AgentManagement";
import { WholesalerPricesAdmin } from "./WholesalerPricesAdmin";
import { AdminShell, isAdminPage, type AdminBadges, type AdminPage } from "./AdminShell";
import { PENDING_PAYOUTS_KEY, PendingPayouts } from "./PendingPayouts";
import { isKeyLoginRoute, KeyOnlyLoginPage, OwnerLoginPage } from "./AdminLogin";
import { AiOperatorKeysCard } from "./AiOperatorKeys";
import { formInstanceType, nextPlan, visiblePages } from "./adminPages"; // 页面登记表 (后台重整第 1 步)
import { authLogout, authMe } from "./auth";
import { KeyLoginSunsetCard, LoginSecurityCard } from "./AdminAuthTools";
import { isHostedShop, isSelfHosted, siteName, siteWord } from "./brand";
import { SelfRulesCard } from "./admin/SelfRulesCard"; // 单店版: 禁售词 and 防代付 are the owner's own (2026-12-17)
import { PlanBar, UpgradePage } from "./PlanBar"; // 套餐开关 (B 端清单第 3 步)
import { HomeBrief } from "./admin/HomeBrief"; // 首页经营简报 (后台重整第 3 步)
import { ProductsPage } from "./admin/ProductsPage"; // 一页上架商品 (后台重整第 4 步)
import { PayCardsPage } from "./admin/PayCardsPage"; // 收款卡片 (后台重整第 5 步)
import { ProfilePage } from "./admin/ProfilePage"; // 店铺资料 (后台重整第 6 步)
import { EmailStatus } from "./admin/EmailStatus"; // 邮件页顶上的发信状态 (后台重整第 6 步)
import { Badge, Button, EmptyState, Field, FlowSteps, Money, MoreSettings, PageLead, Panel, PanelHead, Skeleton, Toggle } from "./admin/ui"; // 订单详情；订单列表 (第 7 步)
import { OrderCard, type OrderCardActions } from "./admin/OrderCard"; // 订单列表一单一张卡片 (后台重整第 7 步)
import { orderTime } from "./admin/orderWords";
import { auditLine, OPERATOR_WORD, snapshotLabel } from "./admin/auditWords"; // 操作记录的中文 (后台重整第 7 步)
import { BigOrderCard } from "./admin/BigOrderCard"; // 大单先放行
import { StopCard } from "./admin/StopCard"; // 风控页最上面的紧急停止 (后台重整第 7 步)
import { IncomeSummary } from "./admin/IncomeSummary"; // 收入页最上面 (后台重整第 7 步)
import { isDujiaoNextUrl, isYiciyuanUrl, SupplyBindPanel, SupplyProtocolNote } from "./admin/SupplyBind"; // 货源平台 › 开始用、用在哪些商品 (2026-11-10)
import { ShopLookPage } from "./admin/ShopLookPage"; // 外观：先选店铺样式（单页版 / 商城版），再选配色 (2026-11-09)
import { ShopExport } from "./ShopExport"; // 导出全部数据 (B 端清单第 2b 步)
import { FakaImport, ShopImport } from "./ShopImport"; // 单店版搬家
import { RetailCloseCard } from "./RetailClose"; // 停止零售 (B 端清单第 0 步)
import { BrandCoverUpload } from "./BrandCover"; // 商品主图

// 后台重整第 2 步: the champagne gold of the look in use (theme.css --adm-gold), not a fixed colour
const GOLD = "var(--adm-gold)";
// api_instances.type values from before the plug-in registry: no adapter calls them.
const GATEWAY_METHODS: Record<string, { type: string; label: string }> = {
  xunhu: { type: "xunhu", label: "微信支付（虎皮椒，自动确认）" },
  alipay_wap: { type: "alipay_wap", label: "支付宝官方（手机网站，自动确认）" },
  zpay: { type: "zpay", label: "ZPay 易支付（自动确认）" },
  bbpay: { type: "bbpay", label: "BBpay（2027-01-18 停止服务）" },
};
type FieldRow = { key: string; label: string; placeholder: string; required: boolean; secret: boolean; multiline: boolean };
function parseFieldRows(json: string): FieldRow[] {
  try {
    const arr = JSON.parse(json || "[]") as Partial<FieldRow>[];
    return Array.isArray(arr) ? arr.map((f) => ({ key: String(f.key ?? ""), label: String(f.label ?? ""), placeholder: String(f.placeholder ?? ""), required: !!f.required, secret: !!f.secret, multiline: !!f.multiline })) : [];
  } catch { return []; }
}
const BLANK_FULFILLMENT_FORM = { id: 0, name: "", description: "", priceDeltaYuan: 0, boundInstanceKey: "", flowId: null as number | null, fields: [] as FieldRow[], requiredCapability: "", isActive: 1, sortOrder: 0 };
const LEGACY_INSTANCE_TYPES: Record<string, string> = { card_issue: "发卡（旧）", session_pay: "Session代付（旧）", payment_verify: "支付查验（旧）", digital_goods: "数字货源（旧）", email: "邮箱（旧）" };
const INSTANCE_CONFIG_HINT: Record<string, string> = {
  orbitcard: "高级设置可填：card_ids（GPT 代充卡池，逗号分隔）、max_usd（自动代充成本上限）、card_product_code（开卡产品）、auto_card_product_code / auto_card_initial_usd（卡池不够时自动开卡）。",
  prodseller: "服务地址留空用 https://prodseller.com/v1。卡密库存的「采购方」可以直接选这个实例。",
  zpay: "API Key 填商户 PID，Secret 填商户密钥，服务地址留空用 https://zpayz.cn/。高级设置可填 fee_rate（如 0.02）。",
  xunhu: "API Key 填 AppID，Secret 填 AppSecret。高级设置可填 fee_rate（如 0.03）。回调地址自动是 /pay/notify/<编号>。",
  alipay_wap: "支付宝密钥文件放在服务器上（ALIPAY_*）。高级设置可填 fee_rate、app_id。",
  bbpay: "API Key 填 BBpay 后台建的密钥（bbp_live_ 开头是真收钱，bbp_test_ 开头是测试），Secret 填 BBpay「Webhook」页的 whsec_ 签名密钥，服务地址留空用 https://bbpay.uk。回调地址自动是 /pay/notify/<编号>，钱直接进你自己的支付宝。",
};
const GOLD_HI = "var(--adm-gold-text)";
const SCOPES_ALL = ["dashboard:read","orders:read","orders:confirm_paid","orders:refund","products:read","products:write","terms:write","settings:write","kyc:read","export:sensitive","keys:manage","content:write","content:publish","vouchers:import","turnstile:write"];
const HIGH_RISK = ["orders:refund","keys:manage","export:sensitive"];
const SCOPE_LABEL: Record<string, string> = {
  "dashboard:read": "查看后台",
  "orders:read": "查看订单",
  "orders:confirm_paid": "确认收款",
  "orders:refund": "办理退款",
  "products:read": "查看商品",
  "products:write": "修改商品",
  "terms:write": "修改页面文案",
  "settings:write": "修改系统设置",
  "kyc:read": "查看实名资料",
  "export:sensitive": "导出敏感信息",
  "keys:manage": "管理密钥",
  "content:write": "编辑活动内容",
  "content:publish": "发布活动",
  "vouchers:import": "放卡密",
  "turnstile:write": "人机验证钥匙（平台用）",
};
const INTERVENTION_LABEL = { payment: "记一笔：付款", fulfillment: "记一笔：发货", email: "记一笔：邮件", order: "记一笔：订单" } as const;
const CAPS = ["card_issue","card_fund","query_original","idempotent","query_result","manual_execute","session_pay","email_send"];
// 货源页（后台重整第 7 步）：aiqq.io 种进每家店的示例接口，托管店的货源页不显示
const HOSTED_HIDDEN_INSTANCES = new Set(["digital-goods-mock", "card-issue-stub", "payment-verify-mock", "mock-login-pay", "manual-main", "email-demo"]);
const CAP_LABEL: Record<string,string> = { card_issue:"自动开卡", card_fund:"自动充值", query_original:"查询原交易", idempotent:"幂等请求", query_result:"查询结果", manual_execute:"人工执行", session_pay:"登录信息代付", email_send:"发送邮件" };

/** where an uploaded 收款码 is served from: a hosted shop's own address (a relative path), aiqq.io's image host otherwise */
const QR_PUBLIC_BASE = () => isHostedShop() ? "" : "https://ai.stargpt.org";
const PAYMENT_SETTING_FIELDS = [
  ["usdt_address", "USDT 收款地址"],
  ["usdt_network", "USDT 网络名"],
  ["alipay_receiver", "支付宝收款人"],
  ["alipay_payment_url", "支付宝付款链接"],
  ["alipay_note", "支付宝付款说明"],
  ["wechat_receiver", "微信收款人"],
  ["wechat_note", "微信付款说明"],
  ["contact_email", "联系邮箱"],
  ["contact_intro", "联系说明"],
  ["email_footer_text", "邮件页脚（请勿回复口径）"],
] as const;

type PaymentSettingKey = (typeof PAYMENT_SETTING_FIELDS)[number][0];
const OPTIONAL_PAYMENT_SETTINGS = new Set<string>(["alipay_payment_url", "alipay_note", "wechat_note"]);

const WHOLESALER_SETTING_FIELDS = [
  ["wholesaler_contact_twitter", "批发合作推特号"],
  ["wholesaler_usdt_address", "批发商 USDT 收款地址"],
  ["wholesaler_usdt_network", "批发商 USDT 网络"],
  ["wholesaler_min_recharge_usdt", "批发商起充金额 U"],
] as const;

const GPT_AUTO_SETTING_FIELDS = [
  ["gpt_auto_max_usd", "单笔自动上限 USD"],
  ["gpt_auto_balance_alert_usd", "余额提醒阈值 USD"],
  ["gpt_auto_card_product_code", "自动开卡产品代码"],
  ["gpt_auto_card_initial_usd", "自动开卡初始金额 USD"],
] as const;

function settingFailureMessage(reason: string): string {
  if (reason.includes("missing or invalid API key") || reason.includes("invalid API key")) return "登录已过期，请重新登录";
  if (reason.includes("requires scope settings:write")) return "当前登录密钥没有修改系统设置的权限";
  const separator = reason.indexOf(": ");
  return separator >= 0 ? reason.slice(separator + 2) : (reason || "保存失败，请稍后重试");
}

// These keys were kept by old migrations for rollback compatibility, but the
// current storefront no longer renders them. Hiding them prevents the editor
// from promising a visible change for copy that has no live UI target.
const RETIRED_TERM_KEYS = new Set([
  "admin.demo_banner",
  "shop.brands_title",
  "detail.submit",
  "card.my_cards",
  "card.balance",
  "articles.title",
  "articles.latest",
  "articles.back",
  "nav.articles",
  "agent.apply_name_placeholder",
  "agent.days_suffix",
  "agent.permanent",
  "agent.portal_col_type",
  "agent.portal_commission",
  "agent.portal_orders_empty",
  "agent.portal_orders_title",
  "orders.email_change_btn",
  "orders.email_change_invalid",
  "orders.email_change_label",
  "orders.email_change_placeholder",
  "orders.email_change_success",
  "orders.processing_reminder_hint",
]);

type TermRow = { key: string; groupName: string; value: string; defaultValue: string; valueEn: string };
// AdminPage lives in AdminShell.tsx (9 groups)
// type AdminPage = "dashboard" | "products" | "voucherpools" | "voucherimport" | "restockproviders" | "paylib" | "fulllib" | "terms" | "system" | "contacts" | "audit" | "instances" | "providerdash" | "cardcenter" | "coupons" | "agents" | "settlements" | "settlementmethods" | "wholesalers" | "sourcedproducts" | "email" | "finance" | "financedash" | "trade" | "verify" | "blacklist" | "drills" | "deploy" | "activities" | "gpt" | "jobs" | "flows";
type BlacklistType = "email" | "ip" | "device" | "txid";
type BlacklistItem = { id: number; type: BlacklistType; value: string; reason: string; createdAt: number };
type AlipayBatchLineResult = {
  lineNumber: number;
  input: string;
  proof: string;
  amountYuan: number | null;
  orderId: string;
  status: "success" | "not_found" | "amount_mismatch" | "failed";
  message: string;
};

const BLACKLIST_TYPE_LABEL: Record<BlacklistType, string> = { email: "邮箱", ip: "IP", device: "设备", txid: "交易单号" };
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// GPT 代充订单状态：使用后端中文状态（fulfillmentStatus/paymentStatus）直接显示

function formatUsdAmount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `$${value.toFixed(2)}`;
}

function gptRegionLabel(region: string | null | undefined): string {
  if (!region) return "";
  const normalized = region.trim().toLowerCase();
  if (normalized === "philippines" || normalized === "ph" || region.includes("菲律宾")) return "菲律宾";
  if (normalized === "chile" || normalized === "cl" || region.includes("智利")) return "智利";
  return region;
}

function gptRegionKey(region: string | null | undefined): string {
  if (!region) return "";
  const normalized = region.trim().toLowerCase();
  if (normalized === "philippines" || normalized === "ph" || region.includes("菲律宾")) return "philippines";
  if (normalized === "chile" || normalized === "cl" || region.includes("智利")) return "chile";
  return normalized;
}

function blacklistFailureMessage(reason: string): string {
  const detail = reason.trim();
  if (detail.toLowerCase().startsWith("forbidden:")) return "登录已过期，请重新登录";
  return detail;
}

function blacklistRequestFailure(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error ?? "");
  return blacklistFailureMessage(detail) || "请求未完成，后端未返回具体原因";
}

type ContactMethod = { id: number; name: string; content: string; link: string; sortOrder: number; isEnabled: number };
interface ProductUsdtTierDraft { id?: number; label: string; minCny: string; maxCny: string; rateFixed: string; rateMin: string; rateMax: string }
interface ProductUsdtTier { id: number; label: string; minCny: number; maxCny: number | null; rateFixed: string | null; rateMin: string | null; rateMax: string | null; sortOrder: number }
interface PaymentMethod { id: number; name: string; methodKey: string; description: string; configJson: string; boundInstanceKey: string; isActive: number; sortOrder: number }
interface PaymentOption { id: number; specId: number; name: string; description: string; methodKey: "alipay" | "wechat" | "usdt"; sortOrder: number; boundInstanceKey: string }
interface FulfillmentMethod { id: number; name: string; description: string; priceDeltaYuan: number; boundInstanceKey: string; flowId?: number | null; requiredFieldsJson: string; requiredCapability: string; isActive: number; sortOrder: number }

type AdminSaveSpecArgs = NonNullable<Parameters<typeof api.adminSaveSpec>[0]>;
type AdminGetSpecResult = Awaited<ReturnType<typeof api.adminGetSpec>>;
const productAdminApi = api as unknown as Omit<typeof api, "adminGetSpec" | "adminSaveSpec"> & {
  adminGetSpec: (args: { specId: number }) => Promise<AdminGetSpecResult & { paymentMethodIds: number[]; fulfillmentMethodIds: number[] }>;
  adminSaveSpec: (args: Omit<AdminSaveSpecArgs, "spec" | "fulfillment" | "payments"> & { spec: AdminSaveSpecArgs["spec"] & { allowCardAddOn: number }; fulfillment: []; payments: []; paymentMethodIds: number[]; fulfillmentMethodIds: number[] }) => ReturnType<typeof api.adminSaveSpec>;
};
type AdminVerifyQueueResult = Awaited<ReturnType<typeof api.adminListVerifyQueue>>;
type AdminVerifyProofResult = Awaited<ReturnType<typeof api.adminVerifyProof>>;
type CardQuickCheckResult = Awaited<ReturnType<typeof api.adminQuickVerifyCardProof>>;
type CardApplicationRow = Awaited<ReturnType<typeof api.adminCardCenterOverview>>["applications"][number];
type VerifyQueueKind = "order" | "card_apply" | "card_recharge" | "gpt_topup";
type VerifyQueueItemWithHold = Omit<AdminVerifyQueueResult["items"][number], "kind"> & { kind: VerifyQueueKind; holdUntil?: number | null };
type VerificationInputs = { network: string; address: string; amount: string; conf: string };
type TradeOrderRow = {
  id: string;
  kind: VerifyQueueKind;
  email: string;
  brandName: string;
  specName: string;
  payableYuan: number;
  status: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  emailStatus: string;
  refundedYuan: number;
  processingRefundYuan: number;
  partialBadge: string;
  createdAt: number;
  emailAnomaly: boolean;
  couponHold: boolean;
  holdStatus: string;
  holdReason: string;
  customerNudged: boolean;
  lastNudgeAt: number | null;
  /** 订单页「要处理」：店主要做的那件事（server modules/order_todo.ts），"" = 没有 */
  todo: string;
};
const securityAdminApi = api as unknown as Omit<typeof api, "adminListVerifyQueue" | "adminVerifyProof"> & {
  adminListBlacklist: (args: Record<string, never>) => Promise<{ ok: boolean; reason?: string; items: BlacklistItem[] }>;
  adminAddBlacklist: (args: { type: BlacklistType; value: string; reason: string }) => Promise<{ ok: boolean; reason: string }>;
  adminRemoveBlacklist: (args: { id: number }) => Promise<{ ok: boolean; reason: string }>;
  adminListVerifyQueue: (args: Record<string, never>) => Promise<Omit<AdminVerifyQueueResult, "items"> & { items: VerifyQueueItemWithHold[] }>;
  adminVerifyProof: (args: Omit<NonNullable<Parameters<typeof api.adminVerifyProof>[0]>, "kind"> & { kind: VerifyQueueKind; cardId?: string }) => Promise<AdminVerifyProofResult>;
};

const blockchainAdminApi = api as typeof api & {
  adminGetBlockchainMode: (args: Record<string, never>) => Promise<{ ok: boolean; reason: string; enabled: boolean }>;
  adminSetBlockchainMode: (args: { enabled: boolean }) => Promise<{ ok: boolean; reason: string; enabled: boolean }>;
};

type SettlementStatus = "open" | "pending_review" | "closed" | string;

const settlementAdminApi = api;

const paymentAdminApi = api as typeof api & {
  paymentUploadAlipayQr: (args: { mime: string; dataBase64: string; publicBaseUrl: string; which?: "alipay" | "wechat" }) => Promise<{ ok: boolean; reason: string; url: string }>;
  adminUploadAgentPoster: (args: { mime: string; dataBase64: string; publicBaseUrl: string }) => Promise<{ ok: boolean; reason: string; url: string }>;
  adminListProductUsdtTiers: (args: Record<string, never>) => Promise<{ ok: boolean; reason: string; tiers: ProductUsdtTier[] }>;
  adminSetAlipayWapFeeRate: (args: { feeRate: number }) => Promise<{ ok: boolean; reason: string; feeRate: number }>;
  adminSetXunhuFeeRate: (args: { feeRate: number }) => Promise<{ ok: boolean; reason: string; feeRate: number }>;
  adminUpdateProductUsdtTiers: (args: { tiers: Array<{ id?: number; label: string; minCny: number; maxCny: number | null; rateFixed: string | null; rateMin: string | null; rateMax: string | null; sortOrder: number }> }) => Promise<{ ok: boolean; reason: string }>;
  adminListPaymentMethods: (args: Record<string, never>) => Promise<{ ok: boolean; reason: string; methods: PaymentMethod[] }>;
  adminSavePaymentMethod: (args: { method: { id?: number; name: string; methodKey: string; description: string; configJson: string; boundInstanceKey: string; isActive: number; sortOrder: number } }) => Promise<{ ok: boolean; reason: string; id: number }>;
  adminDeletePaymentMethod: (args: { id: number }) => Promise<{ ok: boolean; reason: string }>;
  adminListFulfillmentMethods: (args: Record<string, never>) => Promise<{ ok: boolean; reason: string; methods: FulfillmentMethod[] }>;
  adminSaveFulfillmentMethod: (args: { method: { id?: number; name: string; description: string; priceDeltaYuan: number; boundInstanceKey: string; flowId?: number | null; requiredFieldsJson: string; requiredCapability: string; isActive: number; sortOrder: number } }) => Promise<{ ok: boolean; reason: string; id: number }>;
  adminDeleteFulfillmentMethod: (args: { id: number }) => Promise<{ ok: boolean; reason: string }>;
};

const BLANK_SPEC_FORM = { name: "", description: "", intro: "", mustRead: "", logoUrl: "", priceYuan: 0, inventoryMode: "unlimited", inventoryQty: 0, lowStockThreshold: 3, usdtRule: "global", fixedRate: "", isSellable: 1, isFeatured: 0, allowCardAddOn: 0, sortOrder: 0, upstreamCode: "", mustReadAck: 0, commissionStream: "goods", maxPerOrder: 10 };
const BLANK_PAYMENT_OPTION_FORM = { id: 0, name: "", methodKey: "alipay" as "alipay" | "wechat" | "usdt", description: "", sortOrder: 0, boundInstanceKey: "" };
const PAYMENT_TYPE_LABEL: Record<string, string> = { alipay: "支付宝", wechat: "微信", usdt: "USDT", alipay_wap: "支付宝官方", xunhu: "虎皮椒", zpay: "ZPay", bbpay: "BBpay", thirdparty: "第三方接口" };

function paymentOptionFailureMessage(reason: string): string {
  const detail = reason.trim();
  if (!detail) return "操作失败，后端未返回具体原因";
  if (detail.includes("missing or invalid API key") || detail.includes("invalid API key")) return "登录已过期，请重新登录";
  if (detail.includes("requires scope products:write")) return "当前登录密钥没有修改商品的权限";
  if (detail.includes("requires scope products:read")) return "当前登录密钥没有查看商品的权限";
  if (detail === "not_found") return "支付方式不存在或已被删除";
  const separator = detail.indexOf(": ");
  return separator >= 0 ? detail.slice(separator + 2) : detail;
}
const NETWORK_OPTIONS = ["TRC20", "ERC20", "Plasma", "BEP20", "Solana"];
function parseMethodConfig(value: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(value || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

function orderActionError(reason: string): string {
  if (reason.includes("requires scope orders:refund")) return "当前密钥没有办理退款权限，需要 orders:refund 权限。";
  if (reason.includes("requires scope orders:confirm_paid")) return "当前密钥没有取消订单权限，需要确认收款权限。";
  if (reason.includes("missing or invalid API key") || reason.includes("invalid API key")) return "登录已过期，请重新登录后再操作。";
  if (reason === "only_unpaid_submitted_orders_can_be_cancelled") return "只有状态为已提交且尚未确认收款的订单可以取消。";
  if (reason === "only_paid_or_delivered_orders_can_be_refunded") return "只有已支付或已交付的订单可以办理退款。";
  if (reason.startsWith("second_confirm_required")) return "请完成二次确认后再操作。";
  if (reason.startsWith("reason_required")) return "请填写操作原因。";
  if (reason === "already_fully_refunded_via_records" || reason === "already_refunded") return "这笔订单已经全额退款，不能重复办理。";
  if (reason === "not_found") return "没有找到这笔订单。";
  const separator = reason.indexOf(": ");
  if (separator >= 0 && reason.slice(separator + 2).trim()) return reason.slice(separator + 2).trim();
  return reason ? `操作失败，服务端原因：${reason}` : "操作失败，服务端没有返回原因。";
}

function orderActionRequestError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error ?? "");
  if (/network|fetch|连接|timeout|超时/i.test(detail)) return `操作失败：网络连接异常，请检查网络后重试。${detail ? `（${detail}）` : ""}`;
  return detail ? `操作失败：${detail}` : "操作失败：请求没有完成，请稍后重试。";
}

function formatOrderCreatedAt(createdAt: number): string {
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime()) ? "时间异常" : date.toLocaleString();
}

function formatCents(cents: number): string {
  return `¥${(Number.isFinite(cents) ? cents / 100 : 0).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatSettlementDate(timestamp: number): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString("zh-CN");
}

function settlementStatusMeta(status: SettlementStatus): { label: string; className: string } {
  if (status === "pending_review") return { label: "待审核", className: "border-amber-300/40 bg-amber-400/10 text-amber-200" };
  if (status === "closed") return { label: "已关闭", className: "border-emerald-300/40 bg-emerald-400/10 text-emerald-200" };
  if (status === "open") return { label: "草稿", className: "border-sky-300/40 bg-sky-400/10 text-sky-200" };
  return { label: status || "未知", className: "border-white/20 bg-white/10 text-white/70" };
}

// 2026-10-21: official Alipay's default daily limit (an account can have its own, see
// AlipayAccountsAdmin), and the Turnstile keys (the secret is write-only:
// the server only says whether it is set). The live server takes no orders without Turnstile.
function AlipayDailyLimit({ settings, onMsg, onSaved }: { settings: Record<string, string>; onMsg: (m: string) => void; onSaved: () => void }) {
  const [limit, setLimit] = useState("");
  const saveLimit = async () => {
    const n = Number(limit);
    if (!(n >= 0)) { onMsg("支付宝每日额度必须是不小于 0 的数字"); return; }
    const r = await api.adminUpdateSetting({ key: "alipay_daily_limit", value: String(n) });
    onMsg(r.ok ? `支付宝默认每日额度已改为 ¥${n}` : r.reason); if (r.ok) { setLimit(""); onSaved(); }
  };
  const field = "mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white";
  return (
    <div className="mt-3 flex w-full flex-wrap items-end gap-2">
      <label className="block w-[260px]"><span className="text-[11px] font-bold text-white/55">支付宝默认每日额度（元，每个账号单独算）</span><input aria-label="支付宝每日额度" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder={`现在 ${settings["alipay_daily_limit"] || "20000"}`} className={field} /></label>
      <button type="button" onClick={() => void saveLimit()} className="rounded-full border border-white/25 px-5 py-2.5 text-[12.5px] font-bold text-white/85">保存额度</button>
    </div>
  );
}

function TurnstileKeys({ settings, onMsg, onSaved }: { settings: Record<string, string>; onMsg: (m: string) => void; onSaved: () => void }) {
  const [site, setSite] = useState("");
  const [secret, setSecret] = useState("");
  const secretSet = settings["turnstile_secret_key_set"] === "1";
  const saveTurnstile = async () => {
    const r = await api.adminSetTurnstileKeys({ siteKey: site.trim() || undefined, secretKey: secret.trim() || undefined });
    onMsg(r.ok ? "人机验证密钥已保存" : r.reason); if (r.ok) { setSite(""); setSecret(""); onSaved(); }
  };
  const field = "mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white";
  return (
    <div className="mt-3 w-full space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="block w-[260px]"><span className="text-[11px] font-bold text-white/55">人机验证 Site Key</span><input aria-label="人机验证 Site Key" value={site} onChange={(e) => setSite(e.target.value)} placeholder={settings["turnstile_site_key"] ? `现在 ${settings["turnstile_site_key"]}` : "未设置"} className={field} /></label>
        <label className="block w-[260px]"><span className="text-[11px] font-bold text-white/55">人机验证 Secret Key（只写不读）</span><input aria-label="人机验证 Secret Key" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={secretSet ? "已设置（填新的会替换）" : "未设置"} className={field} /></label>
        <button type="button" onClick={() => void saveTurnstile()} className="rounded-full border border-white/25 px-5 py-2.5 text-[12.5px] font-bold text-white/85">保存人机验证</button>
      </div>
      <p className="text-[11.5px] text-white/50">当前状态：{settings["turnstile_site_key"] && secretSet ? "已启用，下单会做人机验证" : "还没填完：正式站没填好之前不收新订单"}</p>
    </div>
  );
}

export function AdminApp() {
  const qc = useQueryClient();
  const [apiKey, setApiKey] = useState(() => window.sessionStorage.getItem("sa-admin-key") ?? "");
  const loginInputRef = useRef<HTMLInputElement>(null);
  const claimInputRef = useRef<HTMLInputElement>(null);
  const claimConfirmRef = useRef<HTMLInputElement>(null);
  const [loginMsg, setLoginMsg] = useState("");
  const [page, setPageState] = useState<AdminPage>(() => { const saved = window.sessionStorage.getItem("sa-admin-page"); return isAdminPage(saved) ? saved : "dashboard"; });
  const setPage = (next: AdminPage) => { setPageState(next); try { window.sessionStorage.setItem("sa-admin-page", next); } catch { /* 隐私模式 */ } };
  // other pages can open a page by name (合作档案里「自定义域名」→ 合作伙伴域名)
  useEffect(() => { const go = (e: Event) => { const next = (e as CustomEvent<string>).detail; if (isAdminPage(next)) setPage(next); }; window.addEventListener("sa-admin-goto", go); return () => window.removeEventListener("sa-admin-goto", go); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const loginMut = useMutation({
    mutationFn: (credential: string) => api.adminLogin({ apiKey: credential }),
    onSuccess: (r, credential) => {
      if (r.ok) {
        window.sessionStorage.setItem("sa-admin-key", credential);
        setApiKey(credential);
        if (loginInputRef.current) loginInputRef.current.value = "";
        setLoginMsg("");
        qc.invalidateQueries();
      } else if (r.reason.startsWith("ai_operator")) setLoginMsg(r.reason.slice(r.reason.indexOf(":") + 1).trim());
      // 第 6 次核对 B: the emailed owner key, 72 hours on and the owner never set a password
      else if (r.reason.startsWith("owner_key_setup_required")) setLoginMsg("开店邮件里的钥匙超过 72 小时了，现在只能用来设密码：请到「店主用密码登录」，账号填 owner、密码填这串钥匙，按提示设新密码、绑验证器。");
      else setLoginMsg(bootstrap.data?.claimAvailable ? "密钥无效：新后台没有沿用旧系统的密钥。所有者密钥尚未设置，请用下方「首次设置」接管后再登录。" : "密钥无效，请确认输入无误。");
    },
    onError: () => setLoginMsg("登录失败，请检查密钥"),
  });

  const me = useQuery({ queryKey: ["admin-me", apiKey], queryFn: () => api.adminLogin({ apiKey }), enabled: apiKey.length >= 4, retry: false });
  // 会话登录（密码 + 验证器，L3 的接口）优先；旧的密钥登录作为备用。
  const sessionQ = useQuery({ queryKey: ["admin-session"], queryFn: () => authMe(), retry: false, staleTime: 60_000 });
  const sessionOk = sessionQ.data?.ok === true && sessionQ.data.identity === "owner" && !sessionQ.data.setup;
  const sessionSetup = sessionQ.data?.ok === true && sessionQ.data.identity === "owner" ? sessionQ.data.setup : "";
  // 服务端回 not_logged_in（会话过期或密钥失效）：清掉旧密钥，回登录页
  useEffect(() => {
    const onLoggedOut = () => { window.sessionStorage.removeItem("sa-admin-key"); setApiKey(""); void qc.invalidateQueries({ queryKey: ["admin-session"] }); };
    window.addEventListener("sa-not-logged-in", onLoggedOut);
    return () => window.removeEventListener("sa-not-logged-in", onLoggedOut);
  }, [qc]);
  // AI 运营密钥（2026-10-24）：#/admin/key 是只有密钥框的登录页；用这种密钥登录后只显示它能用的菜单
  const [keyRoute, setKeyRoute] = useState(isKeyLoginRoute);
  useEffect(() => {
    const onHash = () => setKeyRoute(isKeyLoginRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const keyOk = !!apiKey && me.data?.ok === true;
  const isOperatorKey = keyOk && me.data?.keyType === "ai_operator";
  // 密钥登录页只认密钥：同一个浏览器里没设完的店主会话不会把 AI 拉去设密码
  const loggedIn = keyRoute ? keyOk : sessionOk || keyOk;
  const useKeyIdentity = keyOk && (isOperatorKey || keyRoute || !sessionOk);
  const whoami = !useKeyIdentity && sessionOk && sessionQ.data ? { name: sessionQ.data.name, isOwner: true, scopes: sessionQ.data.scopes } : { name: me.data?.name ?? "", isOwner: me.data?.isOwner ?? false, scopes: me.data?.scopes ?? [] };
  // 页面登记表 (后台重整第 1 步, adminPages.ts): a hosted shop's menu has its plan's pages only, 轻量版 the simple
  // admin, an AI operator key its few pages; aiqq.io everything. Showing only: the server refuses the rest by plan anyway.
  const planQ = useQuery({ queryKey: ["admin-plan"], queryFn: () => api.adminPlanStatus({}), enabled: loggedIn && isHostedShop(), staleTime: 60_000 });
  const shopPlan = planQ.data?.ok && planQ.data.hosted ? planQ.data : null;
  // the plan could not be read (a key without 查看后台, the network): as before, only aiqq.io's own pages are hidden
  const planUnknown = isHostedShop() && !shopPlan && (planQ.isError || (!!planQ.data && !planQ.data.ok));
  const menuReady = !isHostedShop() || isOperatorKey || !!shopPlan || planUnknown;
  const featureOn = (f: string) => !isHostedShop() || planUnknown || !!shopPlan?.features.find((x) => x.key === f)?.allowed;
  // promoters' payouts still to make after the shop left 旗舰版 (agents' settlements: pendingPayoutsQ below)
  const promoterOwedQ = useQuery({ queryKey: ["admin-payout-list"], queryFn: () => api.adminPayoutList({}), enabled: loggedIn && !!shopPlan && !featureOn("referral"), retry: false, staleTime: 5 * 60_000 });

  const bootstrap = useQuery({ queryKey: ["admin-bootstrap"], queryFn: () => api.adminBootstrapStatus({}), enabled: !loggedIn, retry: false });
  const [claimMsg, setClaimMsg] = useState("");
  const claimMut = useMutation({
    mutationFn: (credential: string) => api.adminClaimOwnerKey({ newKey: credential }),
    onSuccess: (r, credential) => {
      if (r.ok) {
        window.sessionStorage.setItem("sa-admin-key", credential);
        setApiKey(credential);
        if (claimInputRef.current) claimInputRef.current.value = "";
        if (claimConfirmRef.current) claimConfirmRef.current.value = "";
        setClaimMsg(""); setLoginMsg("");
        qc.invalidateQueries();
      } else {
        setClaimMsg(r.reason);
        qc.invalidateQueries({ queryKey: ["admin-bootstrap"] });
      }
    },
    onError: () => setClaimMsg("设置失败，请稍后重试"),
  });

  const [tradeFilter, setTradeFilter] = useState("");
  const [payFilter, setPayFilter] = useState("");
  const [fulFilter, setFulFilter] = useState("");
  const [emailFilter, setEmailFilter] = useState("");
  const [emailAnomalyOnly, setEmailAnomalyOnly] = useState(false);
  const [couponHoldOnly, setCouponHoldOnly] = useState(false);
  const [automationSettings, setAutomationSettings] = useState<Record<string, string>>({});
  const [automationMsg, setAutomationMsg] = useState("");
  const [tradeDetailId, setTradeDetailId] = useState("");
  const [adminNewEmail, setAdminNewEmail] = useState("");
  // 补归属：没带上合作伙伴编号的已付款订单，补给对应合作伙伴
  const [assignRef, setAssignRef] = useState("");
  const [assignReason, setAssignReason] = useState("");
  const [assignMsg, setAssignMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [assignBusy, setAssignBusy] = useState(false);
  const [tradeMsg, setTradeMsg] = useState("");
  const [tradeSearch, setTradeSearch] = useState("");
  const [tradeKeyword, setTradeKeyword] = useState("");
  const [tradeDatePreset, setTradeDatePreset] = useState<"all" | "today" | "7d" | "30d" | "custom">("all");
  const [tradeDateFrom, setTradeDateFrom] = useState("");
  const [tradeDateTo, setTradeDateTo] = useState("");
  const [selectedVerifyIds, setSelectedVerifyIds] = useState<string[]>([]);
  const [riskExpanded, setRiskExpanded] = useState(false);
  const [riskMessage, setRiskMessage] = useState("");
  const [blockchainModeMessage, setBlockchainModeMessage] = useState("");
  const [orderActionMsg, setOrderActionMsg] = useState("");
  const [alipayBatchInput, setAlipayBatchInput] = useState("");
  const [alipayBatchRunning, setAlipayBatchRunning] = useState(false);
  const [alipayBatchLineErrors, setAlipayBatchLineErrors] = useState<string[]>([]);
  const [alipayBatchResults, setAlipayBatchResults] = useState<AlipayBatchLineResult[]>([]);
  const [blacklistType, setBlacklistType] = useState<BlacklistType>("email");
  const [blacklistValue, setBlacklistValue] = useState("");
  const [blacklistReason, setBlacklistReason] = useState("");
  const [blacklistMsg, setBlacklistMsg] = useState("");
  const [blacklistSubmitting, setBlacklistSubmitting] = useState(false);
  const [blacklistRemovingId, setBlacklistRemovingId] = useState<number | null>(null);
  const [drillMsg, setDrillMsg] = useState("");
  const [confirmBox, setConfirmBox] = useState<{ title: string; detail: string; actionLabel: string; requireReason: boolean; proofOrderId?: string; run: (reason: string, proof?: VerificationInputs) => Promise<void> } | null>(null);
  const [confirmReason, setConfirmReason] = useState("");
  const [confirmErr, setConfirmErr] = useState("");
  const [proofInputs, setProofInputs] = useState<Record<string, VerificationInputs>>({});
  const openConfirm = (opts: { title: string; detail: string; actionLabel?: string; requireReason?: boolean; initialReason?: string; proofOrderId?: string; run: (reason: string, proof?: VerificationInputs) => Promise<void> }) => { setConfirmReason(opts.initialReason ?? ""); setConfirmErr(""); setConfirmBox({ title: opts.title, detail: opts.detail, actionLabel: opts.actionLabel ?? "确认执行", requireReason: opts.requireReason ?? true, proofOrderId: opts.proofOrderId, run: opts.run }); };
  useEffect(() => {
    const timer = window.setTimeout(() => setTradeKeyword(tradeSearch.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [tradeSearch]);
  const tradeTodoOnly = page === "trade_review";
  const tradeQ = useQuery({ queryKey: ["admin-trade", tradeKeyword, tradeFilter, payFilter, fulFilter, emailFilter, emailAnomalyOnly, couponHoldOnly, tradeTodoOnly], queryFn: () => api.adminListOrders({ keyword: tradeKeyword || undefined, status: tradeFilter || undefined, paymentStatus: payFilter || undefined, fulfillmentStatus: fulFilter || undefined, emailStatus: emailFilter || undefined, emailAnomalyOnly: emailAnomalyOnly || undefined, couponHoldOnly: couponHoldOnly || undefined, todoOnly: tradeTodoOnly || undefined }), enabled: loggedIn && (page === "trade" || page === "trade_review") });
  const [revealedFields, setRevealedFields] = useState<{ id: string; fields: Record<string, string>; purged: boolean } | null>(null);
  const tradeDetailQ = useQuery({ queryKey: ["admin-detail", tradeDetailId], queryFn: () => api.adminGetOrderDetail({ orderId: tradeDetailId }), enabled: loggedIn && !!tradeDetailId });
  const refreshOrderViews = async (orderId: string) => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["admin-trade"] }),
      qc.invalidateQueries({ queryKey: ["admin-detail", orderId] }),
      qc.invalidateQueries({ queryKey: ["admin-orders"] }),
      qc.invalidateQueries({ queryKey: ["admin-finance"] }),
      qc.invalidateQueries({ queryKey: ["admin-dash"] }),
    ]);
  };
  const openCancelOrder = (order: { id: string; payableYuan: number; status: string; paymentStatus: string }) => {
    openConfirm({
      title: "确认取消订单",
      detail: `订单号：${order.id}\n订单金额：¥${order.payableYuan}\n当前状态：${order.status} / 支付 ${order.paymentStatus}\n确认后订单会标记为已取消，不能再确认收款。`,
      actionLabel: "确认取消订单",
      requireReason: true,
      run: async (reason) => {
        try {
          const result = await api.adminCancelOrder({ orderId: order.id, reason, secondConfirm: true });
          const message = result.ok ? `订单 ${order.id} 已取消` : orderActionError(result.reason);
          setOrderActionMsg(message);
          setTradeMsg(message);
          if (result.ok) await refreshOrderViews(order.id);
        } catch (error) {
          const message = orderActionRequestError(error);
          setOrderActionMsg(message);
          setTradeMsg(message);
        }
      },
    });
  };
  const openRefundOrder = (order: { id: string; payableYuan: number; status: string }) => {
    openConfirm({
      title: "确认办理全额退款",
      detail: `订单号：${order.id}\n退款金额：¥${order.payableYuan}\n当前状态：${order.status}\n确认后将调用退款接口，退款原因必填。`,
      actionLabel: "确认办理退款",
      requireReason: true,
      run: async (reason) => {
        try {
          const result = await api.refundOrder({ orderId: order.id, reason, secondConfirm: true });
          const message = result.ok ? `订单 ${order.id} 已退款` : orderActionError(result.reason);
          setOrderActionMsg(message);
          setTradeMsg(message);
          if (result.ok) await refreshOrderViews(order.id);
        } catch (error) {
          const message = orderActionRequestError(error);
          setOrderActionMsg(message);
          setTradeMsg(message);
        }
      },
    });
  };
  const verifyQ = useQuery({ queryKey: ["admin-verify"], queryFn: () => securityAdminApi.adminListVerifyQueue({}), enabled: loggedIn && (page === "trade" || page === "trade_review") });
  const blacklistQ = useQuery({ queryKey: ["admin-blacklist"], queryFn: () => securityAdminApi.adminListBlacklist({}), enabled: loggedIn && page === "blacklist", retry: false });
  const drillsQ = useQuery({ queryKey: ["admin-drills"], queryFn: () => api.adminListDrills({}), enabled: loggedIn && page === "drills" });
  const healthQ = useQuery({ queryKey: ["admin-health"], queryFn: () => api.adminGetHealth({}), enabled: loggedIn });
  const dashboard = useQuery({ queryKey: ["admin-dash"], queryFn: () => api.adminDashboard({}), enabled: loggedIn });
  // USDT 聚合收款 (phase5-usdt.md): 首页「待匹配 USDT」和菜单数字
  const usdtOv = useQuery({ queryKey: ["admin-usdt"], queryFn: () => api.adminUsdtOverview({}), enabled: loggedIn, refetchInterval: 60_000 });
  const usdtTodo = usdtOv.data?.ok ? usdtOv.data.counts.unmatched + usdtOv.data.counts.refundPending + usdtOv.data.counts.held : 0;
  const blockchainModeQ = useQuery({
    queryKey: ["admin-blockchain-mode"],
    queryFn: () => blockchainAdminApi.adminGetBlockchainMode({}),
    enabled: loggedIn && page === "paylib", // 区块链模式开关挪到「钱 › 收款通道」（后台改版）
    retry: false,
  });
  const blockchainModeMut = useMutation({
    mutationFn: (enabled: boolean) => blockchainAdminApi.adminSetBlockchainMode({ enabled }),
    onSuccess: async (result) => {
      if (!result.ok) {
        setBlockchainModeMessage(result.reason || "切换失败，请稍后重试");
        return;
      }
      setBlockchainModeMessage(result.enabled ? "区块链模式已开启" : "区块链模式已关闭");
      await blockchainModeQ.refetch();
    },
    onError: () => setBlockchainModeMessage("切换失败，请检查网络后重试"),
  });
  const [settlementPeriod, setSettlementPeriod] = useState({ start: "", end: "" });
  const [selectedSettlementId, setSelectedSettlementId] = useState("");
  // 2026-10-27：「待打款」是结算页默认打开的一栏
  const [settlementSection, setSettlementSection] = useState<"payouts" | "records" | "costs">("payouts");
  const [settlementMsg, setSettlementMsg] = useState("");
  const [settlementBusy, setSettlementBusy] = useState(false);
  const [costDrafts, setCostDrafts] = useState<Record<number, string>>({});
  const [costSavingId, setCostSavingId] = useState<number | null>(null);
  // 菜单「结算」上的数字 = 待打款笔数；结算页的「待打款」一栏用同一份数据
  const pendingPayoutsQ = useQuery({ queryKey: PENDING_PAYOUTS_KEY, queryFn: () => api.adminListPendingPayouts({}), enabled: loggedIn, retry: false, refetchInterval: 5 * 60_000 });
  const owedPages = useMemo(() => new Set([
    ...(pendingPayoutsQ.data?.ok && pendingPayoutsQ.data.count > 0 ? ["settlements"] : []),
    ...(promoterOwedQ.data?.ok && promoterOwedQ.data.lines.some((l) => l.status !== "paid" && l.cnyFen > 0) ? ["promoters"] : []),
  ]), [pendingPayoutsQ.data, promoterOwedQ.data]);
  const allowedPages = useMemo(() => visiblePages({
    hosted: isHostedShop(), plan: shopPlan?.plan, operator: isOperatorKey, has: featureOn, owed: (p) => owedPages.has(p),
  }), [shopPlan, planUnknown, isOperatorKey, owedPages]); // eslint-disable-line react-hooks/exhaustive-deps
  // a page this viewer does not have (an old link, a bookmark) goes back to 首页, once the plan is known
  useEffect(() => { if (menuReady && !allowedPages.has(page)) setPage("dashboard"); }, [menuReady, allowedPages, page]); // eslint-disable-line react-hooks/exhaustive-deps
  const settlementsQ = useQuery({ queryKey: ["admin-settlements"], queryFn: () => settlementAdminApi.adminListSettlements({}), enabled: loggedIn && page === "settlements", retry: false });
  const settlementDetailQ = useQuery({ queryKey: ["admin-settlement-detail", selectedSettlementId], queryFn: () => settlementAdminApi.adminGetSettlementDetail({ id: selectedSettlementId }), enabled: loggedIn && page === "settlements" && !!selectedSettlementId, retry: false });
  const specCostsQ = useQuery({ queryKey: ["admin-spec-costs"], queryFn: () => settlementAdminApi.adminListSpecCosts({}), enabled: loggedIn && page === "settlements" && settlementSection === "costs", retry: false });
  const [emailLogStatus, setEmailLogStatus] = useState("all");
  const emailQ = useQuery({ queryKey: ["admin-email", emailLogStatus], queryFn: () => api.adminEmailOverview({ logStatus: emailLogStatus }), enabled: loggedIn && page === "email" });
  const financeQ = useQuery({ queryKey: ["admin-finance"], queryFn: () => api.adminFinanceOverview({}), enabled: loggedIn && page === "finance" });
  // ---- 财务看盘 ----
  const [fdPreset, setFdPreset] = useState<"today" | "7d" | "30d" | "all" | "custom">("all");
  const [fdStart, setFdStart] = useState("");
  const [fdEnd, setFdEnd] = useState("");
  const [fdSpecs, setFdSpecs] = useState<string[]>([]);
  const [fdPayments, setFdPayments] = useState<string[]>([]);
  const [fdChannel, setFdChannel] = useState<"all" | "main" | "agent">("all");
  const [fdStatuses, setFdStatuses] = useState<string[]>([]);
  const [fdPage, setFdPage] = useState(1);
  const [fdSpecOptions, setFdSpecOptions] = useState<string[]>([]);
  const [fdExporting, setFdExporting] = useState(false);
  const fdRange = useMemo(() => {
    const now = new Date();
    const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (fdPreset === "today") return { startDate: dayStart(now) as number | undefined, endDate: undefined as number | undefined };
    if (fdPreset === "7d") return { startDate: dayStart(new Date(now.getTime() - 6 * 86400000)) as number | undefined, endDate: undefined as number | undefined };
    if (fdPreset === "30d") return { startDate: dayStart(new Date(now.getTime() - 29 * 86400000)) as number | undefined, endDate: undefined as number | undefined };
    if (fdPreset === "custom") return { startDate: fdStart ? new Date(fdStart).getTime() : undefined, endDate: fdEnd ? new Date(fdEnd).getTime() : undefined };
    return { startDate: undefined as number | undefined, endDate: undefined as number | undefined };
  }, [fdPreset, fdStart, fdEnd]);
  const fdArgs = useMemo(() => ({
    startDate: fdRange.startDate,
    endDate: fdRange.endDate,
    specNames: fdSpecs.length > 0 ? fdSpecs : undefined,
    paymentMethods: fdPayments.length > 0 ? fdPayments : undefined,
    channel: fdChannel,
    statuses: fdStatuses.length > 0 ? fdStatuses : undefined,
  }), [fdRange, fdSpecs, fdPayments, fdChannel, fdStatuses]);
  const financeDashQ = useQuery({
    queryKey: ["admin-finance-dashboard", fdArgs, fdPage],
    queryFn: () => financeDashboardApi.adminFinanceDashboard({ ...fdArgs, page: fdPage, pageSize: 50 }),
    enabled: loggedIn && page === "financedash",
  });
  // 商品选项取首次全量加载（无筛选）的结果，之后固定下来
  useEffect(() => {
    if (fdSpecOptions.length > 0) return;
    const breakdown = financeDashQ.data?.productBreakdown;
    if (!breakdown || breakdown.length === 0) return;
    const unfiltered = !fdArgs.startDate && !fdArgs.endDate && !fdArgs.specNames && !fdArgs.paymentMethods && fdArgs.channel === "all" && !fdArgs.statuses;
    if (unfiltered) setFdSpecOptions(breakdown.map((p) => p.specName));
  }, [financeDashQ.data, fdSpecOptions.length, fdArgs]);
  const fdChart = useMemo(() => {
    const trend = financeDashQ.data?.trend ?? [];
    const W = 720;
    const H = 190;
    const PADX = 10;
    const PADTOP = 12;
    const PADBOTTOM = 26;
    const maxV = Math.max(1, ...trend.map((t) => Math.max(Number(t.revenue) || 0, Number(t.refund) || 0)));
    const x = (i: number) => (trend.length <= 1 ? W / 2 : PADX + (i * (W - PADX * 2)) / (trend.length - 1));
    const y = (v: number) => PADTOP + (1 - v / maxV) * (H - PADTOP - PADBOTTOM);
    const line = (key: "revenue" | "refund") => trend.map((t, i) => `${x(i).toFixed(1)},${y(Number(t[key]) || 0).toFixed(1)}`).join(" ");
    const labelIdx = trend.map((_, i) => i).filter((i) => i === 0 || i === trend.length - 1 || i % Math.max(1, Math.ceil(trend.length / 6)) === 0);
    return { trend, W, H, revenueLine: line("revenue"), refundLine: line("refund"), x, labels: labelIdx.map((i) => ({ x: x(i), date: trend[i]?.date ?? "" })) };
  }, [financeDashQ.data]);
  const fdToggle = (list: string[], value: string, apply: (next: string[]) => void) => {
    apply(list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);
    setFdPage(1);
  };
  const fdExportCsv = async () => {
    setFdExporting(true);
    try {
      const rows: FinanceDashboardOrder[] = [];
      let current = 1;
      let totalPages = 1;
      while (current <= totalPages) {
        const r = await financeDashboardApi.adminFinanceDashboard({ ...fdArgs, page: current, pageSize: 200 });
        if (!r.ok) break;
        rows.push(...r.orders);
        totalPages = r.totalPages;
        current += 1;
      }
      // a cell starting with = + - @ would run as a formula in Excel (e.g. an email typed as =HYPERLINK(...))
      const esc = (raw: string) => { const v = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw; return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
      const lines = rows.map((o) => [o.id, new Date(o.createdAt).toLocaleString(), o.email, o.specName, String(o.payableYuan), o.paymentName, o.status, o.paymentStatus, o.agentName || siteWord()].map(esc).join(","));
      const csv = "﻿" + ["订单号,时间,邮箱,商品,金额,支付方式,订单状态,支付状态,渠道", ...lines].join("\n"); // ﻿ 为 UTF-8 BOM，保证 Excel 打开中文不乱码
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "finance-dashboard.csv";
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setFdExporting(false);
    }
  };
  const [ledgerType, setLedgerType] = useState<"all" | "开卡" | "充值">("all");
  const [ledgerPlatform, setLedgerPlatform] = useState("all");
  const [ledgerStatus, setLedgerStatus] = useState("all");
  const [ledgerSearch, setLedgerSearch] = useState("");
  const [ledgerDateFrom, setLedgerDateFrom] = useState("");
  const [ledgerDateTo, setLedgerDateTo] = useState("");
  const [selectedLedger, setSelectedLedger] = useState<{ id: string; type: "开卡" | "充值" } | null>(null);
  const [applicationFilter, setApplicationFilter] = useState<"待核验" | "已支付" | "已交付" | "全部">("待核验");
  const [rechargeFilter, setRechargeFilter] = useState<"待核验" | "已支付" | "已交付" | "全部">("待核验");
  const cardCenterQ = useQuery({ queryKey: ["admin-cardcenter"], queryFn: () => api.adminCardCenterOverview({}), enabled: loggedIn && page === "cardcenter" });
  const filteredCardApplications = useMemo(() => (cardCenterQ.data?.applications ?? []).filter((row) => applicationFilter === "全部" || (applicationFilter === "待核验" ? row.status === "已提交" && row.paymentStatus === "待核验" : row.status === applicationFilter)), [applicationFilter, cardCenterQ.data?.applications]);
  const filteredCardRecharges = useMemo(() => (cardCenterQ.data?.recharges ?? []).filter((row) => rechargeFilter === "全部" || (rechargeFilter === "待核验" ? row.status === "已提交" && row.paymentStatus === "待核验" : row.status === rechargeFilter)), [rechargeFilter, cardCenterQ.data?.recharges]);
  const ledgerDateFromTs = ledgerDateFrom ? new Date(ledgerDateFrom + "T00:00:00").getTime() : null;
  const ledgerDateToTs = ledgerDateTo ? new Date(ledgerDateTo + "T23:59:59").getTime() : null;
  const ledgerQ = useQuery({ queryKey: ["admin-card-ledger", ledgerType, ledgerPlatform, ledgerStatus, ledgerSearch, ledgerDateFromTs, ledgerDateToTs], queryFn: () => api.adminCardLedger({ type: ledgerType, platformKey: ledgerPlatform === "all" ? undefined : ledgerPlatform, status: ledgerStatus === "all" ? undefined : ledgerStatus, search: ledgerSearch || undefined, dateFrom: ledgerDateFromTs, dateTo: ledgerDateToTs, limit: 200 }), enabled: loggedIn && page === "cardcenter" });
  const ledgerDetailQ = useQuery({ queryKey: ["admin-card-ledger-detail", selectedLedger?.id, selectedLedger?.type], queryFn: () => api.adminCardLedgerDetail({ ledgerId: selectedLedger!.id, type: selectedLedger!.type }), enabled: loggedIn && !!selectedLedger });
  const [gptFilter, setGptFilter] = useState<string>("all");
  const [gptMsg, setGptMsg] = useState("");
  const [gptDetailId, setGptDetailId] = useState<string | null>(null);
  const [gptRetryingId, setGptRetryingId] = useState("");
  const [gptVerifyingId, setGptVerifyingId] = useState("");
  const [gptMarkingId, setGptMarkingId] = useState("");
  const [gptCancellingId, setGptCancellingId] = useState("");
  const [gptCopiedId, setGptCopiedId] = useState("");
  const [gptSearch, setGptSearch] = useState("");
  const [gptSelected, setGptSelected] = useState<Set<string>>(new Set());
  const [gptBatchVerifying, setGptBatchVerifying] = useState(false);
  const [gptAnalyzingId, setGptAnalyzingId] = useState("");
  const [gptAnalysisState, setGptAnalysisState] = useState<{ orderId: string; result: GptFulfillmentAnalysisResult | null; error: string } | null>(null);
  const gptQ = useQuery({ queryKey: ["admin-gpt", gptFilter], queryFn: async () => {
    const params: { status?: string; fulfillmentStatus?: string } = {};
    if (gptFilter !== "all") {
      if (gptFilter === "待核验") {
        // 待核验：paymentStatus=待核验，后端用 status 筛选已提交，前端再过滤
      } else {
        params.fulfillmentStatus = gptFilter;
      }
    }
    const res = await (gptAdminApi as any).adminListGptSubscriptions(params);
    return res;
  }, enabled: loggedIn && page === "gpt" });
  // 客户端搜索过滤（订单号、邮箱）
  const gptFilteredRows = (gptQ.data?.items ?? []).filter((row: any) => {
    if (gptFilter === "待核验" && row.paymentStatus !== "待核验") return false;
    if (gptFilter !== "all" && gptFilter !== "待核验" && row.fulfillmentStatus !== gptFilter) return false;
    if (gptSearch) {
      const s = gptSearch.toLowerCase();
      if (!row.id.toLowerCase().includes(s) && !row.email.toLowerCase().includes(s)) return false;
    }
    return true;
  });
  const gptDetailQ = useQuery({ queryKey: ["admin-gpt-detail", gptDetailId], queryFn: () => gptAdminApi.adminGetGptSubscription({ orderId: gptDetailId! }), enabled: loggedIn && !!gptDetailId });
  const verifyByOrderId = useMemo(() => new Map((verifyQ.data?.items ?? []).map((item) => [item.orderId, item])), [verifyQ.data?.items]);
  const tradeRows = useMemo<TradeOrderRow[]>(() => {
    const normalRows: TradeOrderRow[] = (tradeQ.data?.orders ?? []).map((order) => ({ ...order, kind: "order" }));
    const knownIds = new Set(normalRows.map((order) => order.id));
    const queueRows: TradeOrderRow[] = (verifyQ.data?.items ?? []).filter((item) => item.kind !== "order" && !knownIds.has(item.orderId)).map((item) => ({
      id: item.orderId,
      kind: item.kind,
      email: item.email,
      brandName: item.kind === "card_apply" ? "开卡" : item.kind === "card_recharge" ? "卡余额充值" : "GPT 代充",
      specName: item.specName,
      payableYuan: item.payableYuan,
      status: item.status,
      paymentStatus: item.paymentStatus,
      fulfillmentStatus: "排队",
      emailStatus: "待发",
      refundedYuan: 0,
      processingRefundYuan: 0,
      partialBadge: "",
      createdAt: item.createdAt,
      emailAnomaly: false,
      couponHold: false,
      holdStatus: "",
      holdReason: "",
      customerNudged: false,
      lastNudgeAt: null,
      todo: item.paymentStatus === "待核验" ? "pay" : "",
    }));
    queueRows.forEach((row) => knownIds.add(row.id));
    const gptRows: TradeOrderRow[] = (gptQ.data?.items ?? []).filter((row: any) => !knownIds.has(row.id)).map((row: any) => ({
      id: row.id,
      kind: "gpt_topup",
      email: row.email,
      brandName: "GPT 代充",
      specName: row.planName,
      payableYuan: Number(row.dueYuan || 0),
      status: row.paymentStatus === "已确认" ? "已支付" : "已提交",
      paymentStatus: row.paymentStatus,
      fulfillmentStatus: row.fulfillmentStatus,
      emailStatus: row.status === "success" ? "已发" : "待发",
      refundedYuan: 0,
      processingRefundYuan: 0,
      partialBadge: row.errorMessage ?? "",
      createdAt: row.createdAt,
      emailAnomaly: false,
      couponHold: false,
      holdStatus: "",
      holdReason: "",
      customerNudged: false,
      lastNudgeAt: null,
      todo: row.paymentStatus === "待核验" ? "pay" : "",
    }));
    const keyword = tradeSearch.trim().toLocaleLowerCase();
    const nowDate = new Date();
    const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
    let dateFrom: number | null = null;
    let dateTo: number | null = null;
    if (tradeDatePreset === "today") dateFrom = startOfToday;
    if (tradeDatePreset === "7d") dateFrom = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 6).getTime();
    if (tradeDatePreset === "30d") dateFrom = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 29).getTime();
    if (tradeDatePreset === "custom") {
      const from = tradeDateFrom ? new Date(`${tradeDateFrom}T00:00:00`).getTime() : Number.NaN;
      const to = tradeDateTo ? new Date(`${tradeDateTo}T23:59:59.999`).getTime() : Number.NaN;
      dateFrom = Number.isFinite(from) ? from : null;
      dateTo = Number.isFinite(to) ? to : null;
    }
    return [...normalRows, ...queueRows, ...gptRows]
      .filter((row) => !keyword || [row.id, row.email, row.specName, row.brandName].some((value) => value.toLocaleLowerCase().includes(keyword)))
      .filter((row) => dateFrom == null || row.createdAt >= dateFrom)
      .filter((row) => dateTo == null || row.createdAt <= dateTo)
      .filter((row) => !tradeFilter || row.status === tradeFilter)
      .filter((row) => !payFilter || row.paymentStatus === payFilter)
      .filter((row) => !fulFilter || row.fulfillmentStatus === fulFilter || (fulFilter === "无任务" && !row.fulfillmentStatus))
      .filter((row) => !emailFilter || row.emailStatus === emailFilter || (emailFilter === "无" && !row.emailStatus))
      .filter((row) => !emailAnomalyOnly || row.emailAnomaly)
      .filter((row) => !couponHoldOnly || (row.couponHold && row.holdStatus === "pending"))
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [couponHoldOnly, emailAnomalyOnly, emailFilter, fulFilter, gptQ.data?.items, payFilter, tradeDateFrom, tradeDatePreset, tradeDateTo, tradeFilter, tradeQ.data?.orders, tradeSearch, verifyQ.data?.items]);
  // 「要处理」（后台重整第 7 步）：原来的「待审核」（风控、优惠券）并进来，再加等你确认到账、手动发货、发货没成功
  const visibleTradeRows = useMemo(() => tradeTodoOnly ? tradeRows.filter((row) => row.todo) : tradeRows, [tradeRows, tradeTodoOnly]);
  // 能一起确认到账的：只算「等你确认到账」的单（优惠券扣住的先审核，不能顺手确认）
  const pendingTradeRows = useMemo(() => tradeRows.filter((row) => row.todo === "pay"), [tradeRows]);
  const tradeFiltered = !!(tradeSearch.trim() || tradeDatePreset !== "all" || tradeFilter || payFilter || fulFilter || emailFilter || emailAnomalyOnly || couponHoldOnly);
  const clearTradeFilters = () => { setTradeSearch(""); setTradeDatePreset("all"); setTradeFilter(""); setPayFilter(""); setFulFilter(""); setEmailFilter(""); setEmailAnomalyOnly(false); setCouponHoldOnly(false); };
  const tradeDetailRow = useMemo(() => tradeRows.find((row) => row.id === tradeDetailId) ?? null, [tradeDetailId, tradeRows]);
  const tradeDetailVerifyItem = tradeDetailId ? verifyByOrderId.get(tradeDetailId) : undefined;
  useEffect(() => {
    const visiblePending = new Set(pendingTradeRows.map((row) => row.id));
    setSelectedVerifyIds((current) => current.filter((id) => visiblePending.has(id)));
  }, [pendingTradeRows]);
  const confirmTradePayment = async (row: TradeOrderRow, reason: string, proof: VerificationInputs | undefined, batch = false) => {
    const verifyItem = verifyByOrderId.get(row.id);
    if (row.kind === "order") {
      const isUsdt = verifyItem?.paymentMethod.trim().toLowerCase() === "usdt";
      if (isUsdt && verifyItem?.proofId) {
        const result = await api.adminVerifyProof({ kind: "order", proofId: verifyItem.proofId, disposition: "confirm", secondConfirm: true, note: reason, actualNetwork: batch ? undefined : proof?.network, actualAddress: batch ? undefined : proof?.address, actualAmountUsdt: batch ? undefined : proof?.amount, actualConfirmations: batch || !proof?.conf ? undefined : Number(proof.conf) });
        if (!result.ok) throw new Error(result.reason);
        return;
      }
      const result = await api.confirmPaid({ orderId: row.id, source: "admin" });
      if (!result.ok) throw new Error(result.reason);
      return;
    }
    const result = await securityAdminApi.adminVerifyProof({ kind: row.kind, cardId: row.id, proofId: 0, disposition: "confirm", secondConfirm: true, note: reason });
    if (!result.ok) throw new Error(result.reason);
  };
  const openTradeConfirm = (row: TradeOrderRow) => {
    const verifyItem = verifyByOrderId.get(row.id);
    const isUsdt = row.kind === "order" && verifyItem?.paymentMethod.trim().toLowerCase() === "usdt";
    const usdtDue = isUsdt && verifyItem?.usdtAmount ? `\n应收 ${verifyItem.usdtAmount} USDT，金额对得上再确认` : "";
    // the four fields are checked only against a proof on record; with none (paid by hand to the owner's address) confirmTradePayment doesn't use them
    const askProof = isUsdt && !!verifyItem?.proofId;
    openConfirm({
      title: "确认到账",
      detail: `订单 ${row.id}\n${row.brandName} · ${row.specName}\n应付 ¥${row.payableYuan}${usdtDue}\n在收款记录里看到这笔钱再确认，确认后就发货。${askProof ? `\nUSDT 要填实际到账的四项` : ""}`,
      actionLabel: "确认到账",
      requireReason: false,
      proofOrderId: askProof ? row.id : undefined,
      run: async (reason, proof) => {
        try {
          await confirmTradePayment(row, reason, proof);
          setTradeMsg(`已确认到账 ${row.id}`);
          setSelectedVerifyIds((current) => current.filter((id) => id !== row.id));
          await Promise.all([qc.invalidateQueries({ queryKey: ["admin-trade"] }), qc.invalidateQueries({ queryKey: ["admin-verify"] }), qc.invalidateQueries({ queryKey: ["admin-gpt"] }), qc.invalidateQueries({ queryKey: ["admin-dash"] })]);
        } catch (error) {
          setTradeMsg(orderActionRequestError(error));
        }
      },
    });
  };
  const openTradeReject = (row: TradeOrderRow) => {
    const verifyItem = verifyByOrderId.get(row.id);
    openConfirm({
      title: "驳回这笔付款",
      detail: `订单 ${row.id}\n${row.brandName} · ${row.specName}\n没收到这笔钱时驳回：订单不会发货，顾客会看到付款没通过。要写理由。`,
      actionLabel: "确认驳回",
      requireReason: true,
      run: async (reason) => {
        try {
          const result = await securityAdminApi.adminVerifyProof({ kind: row.kind, cardId: row.kind === "order" ? undefined : row.id, proofId: verifyItem?.proofId ?? 0, disposition: "reject", secondConfirm: true, note: reason });
          setTradeMsg(result.ok ? `已驳回 ${row.id}` : result.reason);
          if (result.ok) {
            setSelectedVerifyIds((current) => current.filter((id) => id !== row.id));
            await Promise.all([qc.invalidateQueries({ queryKey: ["admin-trade"] }), qc.invalidateQueries({ queryKey: ["admin-verify"] }), qc.invalidateQueries({ queryKey: ["admin-gpt"] }), qc.invalidateQueries({ queryKey: ["admin-dash"] })]);
          }
        } catch (error) {
          setTradeMsg(orderActionRequestError(error));
        }
      },
    });
  };
  // 订单卡片上的按钮（后台重整第 7 步）：确认框和接口调用照旧，原来写在每一行里
  const orderCardActs = (o: TradeOrderRow): OrderCardActions => ({
    open: () => { if (o.kind === "gpt_topup") { setPage("gpt"); setGptDetailId(o.id); return; } setTradeDetailId(o.id); setAdminNewEmail(o.email); setOrderActionMsg(""); setAssignRef(""); setAssignReason(""); setAssignMsg(null); },
    confirm: () => openTradeConfirm(o),
    reject: () => openTradeReject(o),
    refund: () => openRefundOrder(o),
    release: () => openConfirm({ title: "放行并发货", detail: `订单 ${o.id}\n钱已经收到，被风控扣住没发货${o.holdReason ? `（${o.holdReason}）` : ""}。核对付款人和订单没问题再放行，放行后马上发货；不放心就退款。`, actionLabel: "放行并发货", run: async (reason) => { const r = await api.adminReleaseRiskHold({ orderId: o.id, note: reason, secondConfirm: true }); setTradeMsg(r.ok ? `已放行 ${o.id}${r.delivered ? "，已发货" : "，正在发货"}` : r.reason); qc.invalidateQueries(); } }),
    approveCoupon: () => openConfirm({ title: "放行这张优惠券订单", detail: `订单 ${o.id}\n放行后优惠券才算用掉，订单接着走（0 元单直接发货）。`, actionLabel: "放行", run: async (reason) => { const r = await api.adminApproveCouponHold({ orderId: o.id, reason, secondConfirm: true }); setTradeMsg(r.ok ? `已放行 ${o.id}，应付 ¥${r.payableYuan}` : r.reason); qc.invalidateQueries(); } }),
    recheck: () => { void api.adminGatewayRecheck({ orderId: o.id }).then((r) => { setTradeMsg(`订单 ${o.id}：${(r.reason.split(": ")[1] ?? r.reason) || "已经再查了一次"}`); qc.invalidateQueries(); }).catch((error) => setTradeMsg(orderActionRequestError(error))); },
    rejectCoupon: () => openConfirm({ title: "作废这张优惠券订单", detail: `订单 ${o.id}\n订单作废，不会发货；优惠券不算用掉，顾客还能再用。`, actionLabel: "作废", run: async (reason) => { const r = await api.adminRejectCouponHold({ orderId: o.id, reason, secondConfirm: true }); setTradeMsg(r.ok ? `已作废 ${o.id}（优惠券没用掉）` : r.reason); qc.invalidateQueries(); } }),
  });
  const openBatchTradeConfirm = () => {
    const selectedRows = pendingTradeRows.filter((row) => selectedVerifyIds.includes(row.id));
    if (!selectedRows.length) return;
    openConfirm({
      title: "批量确认收款",
      detail: selectedRows.map((row) => row.id).join("\n"),
      actionLabel: "确认批量收款",
      requireReason: false,
      run: async (reason) => {
        const failures: string[] = [];
        for (const row of selectedRows) {
          try {
            await confirmTradePayment(row, reason, undefined, true);
          } catch (error) {
            failures.push(`${row.id}: ${error instanceof Error ? error.message : "确认失败"}`);
          }
        }
        setTradeMsg(failures.length ? `批量处理完成，${selectedRows.length - failures.length} 单成功；失败 ${failures.join("；")}` : `已批量确认 ${selectedRows.length} 单`);
        setSelectedVerifyIds([]);
        await Promise.all([qc.invalidateQueries({ queryKey: ["admin-trade"] }), qc.invalidateQueries({ queryKey: ["admin-verify"] }), qc.invalidateQueries({ queryKey: ["admin-gpt"] }), qc.invalidateQueries({ queryKey: ["admin-dash"] })]);
      },
    });
  };
  const runAlipayBatchVerification = async () => {
    const rawLines = alipayBatchInput.split(/\r?\n/);
    setAlipayBatchLineErrors([]);
    setAlipayBatchResults([]);
    if (!rawLines.some((line) => line.trim())) {
      setAlipayBatchLineErrors(["请按“订单号 金额”的格式输入，每行一条"]);
      return;
    }

    const parsed: Array<{ lineNumber: number; input: string; proof: string; amountYuan: number }> = [];
    const invalid: AlipayBatchLineResult[] = [];
    rawLines.forEach((rawLine, index) => {
      const input = rawLine.trim();
      if (!input) return;
      const parts = input.split(/\s+/);
      const proof = parts[0] ?? "";
      const amountText = parts[1] ?? "";
      const amountYuan = Number(amountText);
      if (parts.length !== 2 || !proof || !amountText || !Number.isFinite(amountYuan) || amountYuan < 0) {
        invalid.push({ lineNumber: index + 1, input, proof, amountYuan: null, orderId: "", status: "failed", message: "格式错误，请输入：订单号 金额" });
        return;
      }
      parsed.push({ lineNumber: index + 1, input, proof, amountYuan });
    });

    if (parsed.length === 0) {
      setAlipayBatchResults(invalid);
      return;
    }

    setAlipayBatchRunning(true);
    try {
      const result = await api.adminBatchConfirmAlipay({ lines: parsed.map(({ proof, amountYuan }) => ({ proof, amountYuan })) });
      const verified = parsed.map((line, index): AlipayBatchLineResult => {
        const item = result.results[index];
        const reason = item?.reason || result.reason || "核验失败";
        const status: AlipayBatchLineResult["status"] = item?.ok
          ? "success"
          : reason.includes("金额不符")
            ? "amount_mismatch"
            : reason.includes("找不到")
              ? "not_found"
              : "failed";
        return { ...line, orderId: item?.orderId ?? "", status, message: reason };
      });
      setAlipayBatchResults([...invalid, ...verified].sort((a, b) => a.lineNumber - b.lineNumber));
      if (!result.ok) setAlipayBatchLineErrors([result.reason || "批量核验失败"]);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["admin-trade"] }),
        qc.invalidateQueries({ queryKey: ["admin-verify"] }),
        qc.invalidateQueries({ queryKey: ["admin-dash"] }),
        qc.invalidateQueries({ queryKey: ["admin-gpt"] }),
      ]);
    } catch (error) {
      const message = orderActionRequestError(error);
      setAlipayBatchLineErrors([message]);
      setAlipayBatchResults([
        ...invalid,
        ...parsed.map((line) => ({ ...line, orderId: "", status: "failed" as const, message })),
      ].sort((a, b) => a.lineNumber - b.lineNumber));
    } finally {
      setAlipayBatchRunning(false);
    }
  };
  const paySettingsQ = useQuery({ queryKey: ["admin-paysettings"], queryFn: () => api.adminGetPaymentSettings({}), enabled: loggedIn && (page === "finance" || page === "blacklist" || page === "email" || page === "system" || page === "dashboard" || page === "theme" || page === "agents" || page === "wholesalers" || page === "gpt") });
  const productUsdtTiersQ = useQuery({ queryKey: ["admin-product-usdt-tiers"], queryFn: () => paymentAdminApi.adminListProductUsdtTiers({}), enabled: loggedIn && page === "finance" });
  const [instForm, setInstForm] = useState({ id: 0, key: "", name: "", type: "manual", mode: "mock", baseUrl: "", authType: "none", envRef: "", timeoutSec: 10, retryCount: 0, configJson: "{}", notes: "", capabilities: {} as Record<string, boolean>, custom: false });
  // write-only credentials for the instance being edited (never loaded back from the server)
  const [instSecrets, setInstSecrets] = useState({ api_key: "", api_secret: "", set: { api_key: false, api_secret: false } });
  const [instMsg, setInstMsg] = useState("");
  const [activityMsg, setActivityMsg] = useState("");
  const [activityRejectReasons, setActivityRejectReasons] = useState<Record<number, string>>({});
  const activitiesQ = useQuery({ queryKey: ["admin-activities"], queryFn: () => api.adminListActivityQueue({}), enabled: loggedIn && page === "activities" });
  // per-application approve drafts
  const [emailMsg, setEmailMsg] = useState("");
  const [emailInstForm, setEmailInstForm] = useState({ id: 0, key: "", name: "", mode: "mock", providerType: "mock", fromName: "", fromAddress: "", envRef: "", dailyLimit: 500, smtpHost: "", smtpPort: 465, smtpSecurity: "ssl", smtpUser: "", replyToNote: "", apiProvider: "", apiBaseUrl: "", resendKey: "" });
  const [emailTestTo, setEmailTestTo] = useState("");
  const [emailTestTpl, setEmailTestTpl] = useState("");
  const [cardMsg, setCardMsg] = useState("");
  const [platForm, setPlatForm] = useState({ id: 0, key: "", name: "", issueChannel: "api", fundChannel: "api", mode: "mock", instanceKey: "", rechargeMinCny: 0, openFirstMinUsd: "5" });
  const [kycPlatKey, setKycPlatKey] = useState("platform-a");
  const [kycRows, setKycRows] = useState<{ key: string; label: string; type: string; required: boolean; validation: string; order: number; options: string }[]>([]);
  const [manualNote, setManualNote] = useState("");
  const [quickChecks, setQuickChecks] = useState<Record<string, CardQuickCheckResult>>({});
  const [quickCheckingId, setQuickCheckingId] = useState("");
  const [issueCardApplication, setIssueCardApplication] = useState<CardApplicationRow | null>(null);
  const [issueCardForm, setIssueCardForm] = useState({ cardNumber: "", expiry: "", cvv: "", note: "", providerCardId: "" });
  const [payRateDraft, setPayRateDraft] = useState("");
  const [alipayFeeRateDraft, setAlipayFeeRateDraft] = useState("");
  const [xunhuFeeRateDraft, setXunhuFeeRateDraft] = useState("");
  const [, setBlackGoldRatioDraft] = useState("");
  const [, setPromoCardDrafts] = useState<Record<string, string>>({});
  const [paymentSettingsDraft, setPaymentSettingsDraft] = useState<Partial<Record<PaymentSettingKey, string>>>({});
  const settingDirtyKeys = useRef(new Set<string>());
  const [paySetMsg, setPaySetMsg] = useState("");
  const alipayQrFileRef = useRef<HTMLInputElement>(null);
  const wechatQrFileRef = useRef<HTMLInputElement>(null);
  const [productTiersDraft, setProductTiersDraft] = useState<ProductUsdtTierDraft[]>([]);
  const [productTierMsg, setProductTierMsg] = useState("");
  const [tierMsg, setTierMsg] = useState("");
  const [financeMsg, setFinanceMsg] = useState("");
  const brandsQ = useQuery({ queryKey: ["admin-brands"], queryFn: () => api.adminListBrands({}), enabled: loggedIn && (page === "products") });
  const productHealthQ = useQuery({ queryKey: ["admin-product-health"], queryFn: () => api.adminProductHealth({}), enabled: loggedIn && page === "products" });
  const instancesQ = useQuery({ queryKey: ["admin-instances"], queryFn: () => api.adminListInstances({}), enabled: loggedIn });
  const adaptersQ = useQuery({ queryKey: ["admin-adapters"], queryFn: () => api.adminListAdapters({}), enabled: loggedIn });
  const adapterLabel = (type: string) => adaptersQ.data?.adapters.find((a) => a.type === type)?.label ?? LEGACY_INSTANCE_TYPES[type] ?? type;
  const paymentMethodsQ = useQuery({ queryKey: ["admin-payment-methods"], queryFn: () => paymentAdminApi.adminListPaymentMethods({}), enabled: loggedIn && (page === "paylib" || page === "products") });
  const fulfillmentMethodsQ = useQuery({ queryKey: ["admin-fulfillment-methods"], queryFn: () => paymentAdminApi.adminListFulfillmentMethods({}), enabled: loggedIn && (page === "fulllib" || page === "products") });
  const [paymentLibraryMsg, setPaymentLibraryMsg] = useState("");
  const [fulfillmentLibraryMsg, setFulfillmentLibraryMsg] = useState("");
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [fulfillmentModalOpen, setFulfillmentModalOpen] = useState(false);
  const [paymentForm, setPaymentForm] = useState({ id: 0, name: "", methodKey: "alipay", description: "", receiver: "", qrUrl: "", payUrl: "", address: "", networkChoice: "TRC20", customNetwork: "", boundInstanceKey: "", isActive: 1, sortOrder: 0 });
  const [fulfillmentForm, setFulfillmentForm] = useState(BLANK_FULFILLMENT_FORM);
  const [paymentQrFile, setPaymentQrFile] = useState<File | null>(null);
  const paymentQrFileRef = useRef<HTMLInputElement>(null);
  const resetPaymentForm = () => { setPaymentForm({ id: 0, name: "", methodKey: "alipay", description: "", receiver: "", qrUrl: "", payUrl: "", address: "", networkChoice: "TRC20", customNetwork: "", boundInstanceKey: "", isActive: 1, sortOrder: 0 }); setPaymentQrFile(null); if (paymentQrFileRef.current) paymentQrFileRef.current.value = ""; };
  const resetFulfillmentForm = () => setFulfillmentForm(BLANK_FULFILLMENT_FORM);
  // ---- 结算方式管理（合作结算细化）----
  const [settlementLibraryMsg, setSettlementLibraryMsg] = useState("");
  const [settlementMethodModalOpen, setSettlementMethodModalOpen] = useState(false);
  const [settlementMethodForm, setSettlementMethodForm] = useState({ id: 0, name: "", description: "", sortOrder: 0, isActive: 1 });
  const resetSettlementMethodForm = () => setSettlementMethodForm({ id: 0, name: "", description: "", sortOrder: 0, isActive: 1 });
  const settlementMethodsQ = useQuery({ queryKey: ["admin-settlement-methods"], queryFn: () => settlementRefineAdminApi.adminListSettlementMethods({}), enabled: loggedIn && page === "settlementmethods", retry: false });
  const editSettlementMethod = (method: SettlementMethod) => { setSettlementMethodForm({ id: method.id, name: method.name, description: method.description ?? "", sortOrder: method.sortOrder, isActive: method.isActive }); setSettlementLibraryMsg(""); setSettlementMethodModalOpen(true); };
  const saveSettlementMethodMut = useMutation({
    mutationFn: () => settlementRefineAdminApi.adminSaveSettlementMethod({ id: settlementMethodForm.id || undefined, name: settlementMethodForm.name.trim(), description: settlementMethodForm.description.trim(), sortOrder: Number(settlementMethodForm.sortOrder) || 0, isActive: settlementMethodForm.isActive }),
    onSuccess: (r) => {
      if (!r.ok) { setSettlementLibraryMsg(r.reason || "保存失败"); return; }
      setSettlementLibraryMsg(settlementMethodForm.id ? "结算方式已更新" : "结算方式已创建");
      setSettlementMethodModalOpen(false); resetSettlementMethodForm();
      qc.invalidateQueries({ queryKey: ["admin-settlement-methods"] });
    },
    onError: () => setSettlementLibraryMsg("保存失败，请稍后重试"),
  });
  // ---- 批发商管理（2026-10-18）----
  const [wholesalerMsg, setWholesalerMsg] = useState("");
  const [wholesalerModalOpen, setWholesalerModalOpen] = useState(false);
  const [wholesalerForm, setWholesalerForm] = useState({ id: 0, name: "", contact: "", discountPct: 98, rateLimitPerMin: 60, isActive: 1 });
  const resetWholesalerForm = () => setWholesalerForm({ id: 0, name: "", contact: "", discountPct: 98, rateLimitPerMin: 60, isActive: 1 });
  const wholesalersQ = useQuery({ queryKey: ["admin-wholesalers"], queryFn: () => wholesalerAdminApi.adminListWholesalers({}), enabled: loggedIn && page === "wholesalers", retry: false });
  const editWholesaler = (w: Wholesaler) => { setWholesalerForm({ id: w.id, name: w.name, contact: w.contact ?? "", discountPct: w.discountPct, rateLimitPerMin: w.rateLimitPerMin, isActive: w.isActive }); setWholesalerMsg(""); setWholesalerModalOpen(true); };
  const saveWholesalerMut = useMutation({
    mutationFn: async () => {
      if (wholesalerForm.id) {
        return wholesalerAdminApi.adminUpdateWholesaler({ id: wholesalerForm.id, name: wholesalerForm.name.trim(), contact: wholesalerForm.contact.trim(), discountPct: Number(wholesalerForm.discountPct), rateLimitPerMin: Number(wholesalerForm.rateLimitPerMin) || 60, isActive: wholesalerForm.isActive });
      }
      return wholesalerAdminApi.adminCreateWholesaler({ name: wholesalerForm.name.trim(), contact: wholesalerForm.contact.trim(), discountPct: Number(wholesalerForm.discountPct), rateLimitPerMin: Number(wholesalerForm.rateLimitPerMin) || 60 });
    },
    onSuccess: (r: any) => {
      if (!r.ok) { setWholesalerMsg(r.reason || "保存失败"); return; }
      if (r.apiKey) {
        setNewWholesalerKey(r.apiKey);
        setNewSupplyCode(r.supplyCode ?? "");
        setWholesalerMsg(`批发商已创建，API Key 已生成（只显示一次，请立即复制保存）`);
      } else {
        setWholesalerMsg(wholesalerForm.id ? "批发商已更新" : "批发商已创建");
      }
      setWholesalerModalOpen(false); resetWholesalerForm();
      qc.invalidateQueries({ queryKey: ["admin-wholesalers"] });
    },
    onError: () => setWholesalerMsg("保存失败，请稍后重试"),
  });
  // 新建/重生成后只显示一次的 Key
  const [newWholesalerKey, setNewWholesalerKey] = useState("");
  const [newWholesalerKeyFor, setNewWholesalerKeyFor] = useState("");
  const [newSupplyCode, setNewSupplyCode] = useState(""); // 店主之间批发: the key + this shop's address, for the other owner's 「拿货」 page
  // 充值
  const [rechargeModalOpen, setRechargeModalOpen] = useState(false);
  const [rechargeForm, setRechargeForm] = useState({ wholesalerId: 0, wholesalerName: "", amountUsdt: "", note: "" });
  const rechargeWholesalerMut = useMutation({
    mutationFn: () => wholesalerAdminApi.adminRechargeWholesaler({ id: rechargeForm.wholesalerId, amountUsdt: rechargeForm.amountUsdt.trim(), note: rechargeForm.note.trim() }),
    onSuccess: (r) => {
      if (!r.ok) { setWholesalerMsg(r.reason || "充值失败"); return; }
      setWholesalerMsg(`已为「${rechargeForm.wholesalerName}」充值 ${rechargeForm.amountUsdt} U，当前余额 ${r.balanceUsdt ?? "0"} U`);
      setRechargeModalOpen(false); setRechargeForm({ wholesalerId: 0, wholesalerName: "", amountUsdt: "", note: "" });
      qc.invalidateQueries({ queryKey: ["admin-wholesalers"] });
    },
    onError: () => setWholesalerMsg("充值失败，请稍后重试"),
  });
  // ---- 批发设置（合作联系方式和自助充值收款信息，走通用设置保存）----
  const [wsSettingsDraft, setWsSettingsDraft] = useState<Record<string, string>>({});
  const [wsSettingsMsg, setWsSettingsMsg] = useState("");
  useEffect(() => {
    const settings = paySettingsQ.data?.settings;
    if (!settings) return;
    setWsSettingsDraft((current) => {
      const next = { ...current };
      for (const [key] of WHOLESALER_SETTING_FIELDS) {
        if (!settingDirtyKeys.current.has(key)) next[key] = settings[key] ?? (key === "wholesaler_usdt_network" ? "plasma" : "");
      }
      return next;
    });
  }, [paySettingsQ.data?.settings]);
  const saveWsSetting = async (key: string, label: string) => {
    if (!loggedIn) { setWsSettingsMsg("登录已过期，请重新登录"); return; }
    try {
      const result = await api.adminUpdateSetting({ apiKey, key, value: (wsSettingsDraft[key] ?? "").trim() });
      if (!result.ok) { setWsSettingsMsg(settingFailureMessage(result.reason)); return; }
      settingDirtyKeys.current.delete(key);
      await paySettingsQ.refetch();
      setWsSettingsMsg(`${label}保存成功`);
    } catch {
      setWsSettingsMsg("保存失败，请稍后重试");
    }
  };
  // ---- GPT 自动发货设置（走通用设置保存，数值不写死在这里改）----
  const GPT_AUTO_SETTING_DEFAULTS: Record<string, string> = {
    gpt_auto_max_usd: "18",
    gpt_auto_balance_alert_usd: "50",
    gpt_auto_card_product_code: "",
    gpt_auto_card_initial_usd: "20",
  };
  const [gptAutoSettingsDraft, setGptAutoSettingsDraft] = useState<Record<string, string>>({});
  const [gptAutoSettingsMsg, setGptAutoSettingsMsg] = useState("");
  useEffect(() => {
    const settings = paySettingsQ.data?.settings;
    if (!settings) return;
    setGptAutoSettingsDraft((current) => {
      const next = { ...current };
      for (const [key] of GPT_AUTO_SETTING_FIELDS) {
        if (!settingDirtyKeys.current.has(key)) next[key] = settings[key] ?? GPT_AUTO_SETTING_DEFAULTS[key] ?? "";
      }
      return next;
    });
  }, [paySettingsQ.data?.settings]);
  const saveGptAutoSetting = async (key: string, label: string) => {
    if (!loggedIn) { setGptAutoSettingsMsg("登录已过期，请重新登录"); return; }
    try {
      const result = await api.adminUpdateSetting({ apiKey, key, value: (gptAutoSettingsDraft[key] ?? "").trim() });
      if (!result.ok) { setGptAutoSettingsMsg(settingFailureMessage(result.reason)); return; }
      settingDirtyKeys.current.delete(key);
      await paySettingsQ.refetch();
      setGptAutoSettingsMsg(`${label}保存成功`);
    } catch {
      setGptAutoSettingsMsg("保存失败，请稍后重试");
    }
  };
  // Turnstile keys: their own card, write-only secret (TurnstileKeys, 2026-10-21)
  const [tsSettingsMsg, setTsSettingsMsg] = useState("");
  // 商品定价（2026-10-23，批发商单品定价）
  const [pricesWholesaler, setPricesWholesaler] = useState<Wholesaler | null>(null);
  const wsPriceSwitchOn = (paySettingsQ.data?.settings?.["wholesale_spec_price_enabled"] ?? "0").trim() === "1";
  const toggleWsPriceSwitch = () => openConfirm({
    title: wsPriceSwitchOn ? "关闭批发单品定价" : "打开批发单品定价",
    detail: wsPriceSwitchOn ? "关闭后所有批发商的所有商品都回到按默认折扣卖，填好的专属价和「不卖」先保留，不生效。" : "打开后各批发商「商品定价」里填的专属价、「不卖」和没定价商品的规则马上生效。请先把价填好再打开。",
    actionLabel: wsPriceSwitchOn ? "确认关闭" : "确认打开",
    requireReason: false,
    run: async () => {
      const r = await api.adminUpdateSetting({ apiKey, key: "wholesale_spec_price_enabled", value: wsPriceSwitchOn ? "0" : "1" });
      setWsSettingsMsg(r.ok ? (wsPriceSwitchOn ? "批发单品定价已关闭" : "批发单品定价已打开") : settingFailureMessage(r.reason));
      await paySettingsQ.refetch();
      await qc.invalidateQueries({ queryKey: ["admin-wholesaler-prices"] });
    },
  });
  // 余额流水
  const [ledgerWholesaler, setLedgerWholesaler] = useState<Wholesaler | null>(null);
  const [wholesalerLedgerPage, setWholesalerLedgerPage] = useState(1);
  const wholesalerLedgerQ = useQuery({ queryKey: ["admin-wholesaler-ledger", ledgerWholesaler?.id, wholesalerLedgerPage], queryFn: () => wholesalerAdminApi.adminWholesalerLedger({ id: ledgerWholesaler!.id, page: wholesalerLedgerPage, pageSize: 20 }), enabled: loggedIn && page === "wholesalers" && !!ledgerWholesaler, retry: false });
  const ledgerKindLabel = (kind: string) => kind === "recharge" ? "充值" : kind === "purchase" ? "采购扣款" : kind === "refund" ? "退款" : kind === "adjust" ? "调整" : kind;
  const liveProviderKeys = (instancesQ.data?.instances ?? []).filter((instance) => instance.enabled === 1 && instance.mode === "live").map((instance) => instance.key);
  const providerDashboardQ = useQuery({
    queryKey: ["admin-provider-dashboard", liveProviderKeys.join("|")],
    queryFn: () => Promise.all(liveProviderKeys.map(async (key) => ({ key, data: await api.adminProviderDashboard({ key }) }))),
    enabled: loggedIn && (page === "providerdash" || page === "cardcenter") && instancesQ.isSuccess,
    refetchInterval: 60_000,
  });
  const flowsQ = useQuery({ queryKey: ["admin-flows"], queryFn: () => api.adminListFlows({}), enabled: loggedIn && (page === "products" || page === "fulllib" || page === "flows") });
  const keysQ = useQuery({ queryKey: ["admin-keys"], queryFn: () => api.adminListKeys({}), enabled: loggedIn && page === "system" });
  const contactsQ = useQuery({ queryKey: ["admin-contact-methods"], queryFn: () => api.adminListContactMethods({}), enabled: loggedIn && (page === "contacts" || page === "profile") });
  const [contactForm, setContactForm] = useState({ id: 0, name: "", content: "", link: "", sortOrder: 0, isEnabled: 1 });
  const [contactMsg, setContactMsg] = useState("");
  const resetContactForm = () => setContactForm({ id: 0, name: "", content: "", link: "", sortOrder: 0, isEnabled: 1 });
  // 新加的排在最后（不用店主填排第几的数字；要换位置点「上移」「下移」）
  const nextContactOrder = () => Math.max(-1, ...(contactsQ.data?.methods ?? []).map((m) => m.sortOrder)) + 1;
  const saveContactMut = useMutation({
    mutationFn: () => api.adminSaveContactMethod({ id: contactForm.id || undefined, name: contactForm.name, content: contactForm.content, link: contactForm.link, sortOrder: contactForm.id ? contactForm.sortOrder : nextContactOrder(), isEnabled: contactForm.isEnabled }),
    onSuccess: (result) => {
      setContactMsg(result.ok ? (contactForm.id ? "改好了" : "加好了，店里马上能看到") : result.reason);
      if (result.ok) { resetContactForm(); void qc.invalidateQueries({ queryKey: ["admin-contact-methods"] }); void qc.invalidateQueries({ queryKey: ["contact-methods"] }); }
    },
    onError: () => setContactMsg("没保存上，请稍后再试"),
  });
  const deleteContactMut = useMutation({
    mutationFn: (id: number) => api.adminDeleteContactMethod({ id }),
    onSuccess: (result) => { setContactMsg(result.ok ? "删掉了" : result.reason); if (result.ok) { resetContactForm(); void qc.invalidateQueries({ queryKey: ["admin-contact-methods"] }); void qc.invalidateQueries({ queryKey: ["contact-methods"] }); } },
    onError: () => setContactMsg("没删掉，请稍后再试"),
  });
  const moveContact = async (index: number, direction: -1 | 1) => {
    const methods = contactsQ.data?.methods ?? [];
    const current = methods[index];
    const adjacent = methods[index + direction];
    if (!current || !adjacent) return;
    // the list in its new order, numbered 0, 1, 2…: two that carry the same number (older rows) still change places
    const order = [...methods];
    order[index] = adjacent; order[index + direction] = current;
    const results = await Promise.all(order.map((m, i) => (m.sortOrder === i ? null : api.adminSaveContactMethod({ ...m, sortOrder: i }))));
    const failed = results.find((r) => r && !r.ok);
    setContactMsg(failed ? failed.reason : "位置换好了");
    void qc.invalidateQueries({ queryKey: ["admin-contact-methods"] });
    void qc.invalidateQueries({ queryKey: ["contact-methods"] });
  };
  const tiersQ = useQuery({ queryKey: ["admin-tiers"], queryFn: () => api.adminListUsdtTiers({}), enabled: loggedIn && page === "cardcenter" });
  const snapsQ = useQuery({ queryKey: ["admin-snaps"], queryFn: () => api.adminListSnapshots({}), enabled: loggedIn && page === "audit" });
  const [auditMsg, setAuditMsg] = useState("");

  const [termSearch, setTermSearch] = useState("");
  const termsQ = useQuery({ queryKey: ["admin-terms", termSearch], queryFn: () => api.adminListTerms({ search: termSearch || undefined }), enabled: loggedIn && page === "terms" });
  const [termDraft, setTermDraft] = useState<Record<string,string>>({});
  // English column (中英切换): what English-speaking customers see; empty = the built-in English
  const [termDraftEn, setTermDraftEn] = useState<Record<string, string>>({});
  const [termMsg, setTermMsg] = useState("");
  const [termSavingKey, setTermSavingKey] = useState("");
  const [termRowMsg, setTermRowMsg] = useState<Record<string, string>>({});
  // a hosted shop sells no cards (开卡 / 卡片充值): their words are not its business
  const editableTerms = useMemo(() => (termsQ.data?.terms ?? []).filter((term) => !RETIRED_TERM_KEYS.has(term.key) && !(isHostedShop() && (/card|recharge/i.test(term.key) || /开卡|虚拟卡|卡台|卡片/.test(term.groupName)))), [termsQ.data?.terms]);

  const saveTerm = async (term: TermRow) => {
    if (termSavingKey) return;
    const value = termDraft[term.key] ?? term.value;
    const valueEn = (termDraftEn[term.key] ?? term.valueEn).trim();
    setTermSavingKey(term.key);
    setTermMsg("");
    setTermRowMsg((current) => ({ ...current, [term.key]: "正在保存…" }));
    try {
      const result = await api.adminUpdateTerm({ key: term.key, value, valueEn });
      if (!result.ok) {
        setTermRowMsg((current) => ({ ...current, [term.key]: `保存失败：${result.reason}` }));
        return;
      }
      // Read the value back before claiming success. This catches a stale or
      // mismatched backend instead of leaving the button looking unresponsive.
      const confirmed = await api.adminListTerms({});
      const persisted = confirmed.ok ? confirmed.terms.find((row) => row.key === term.key) : undefined;
      if (persisted?.value !== value || (persisted.valueEn ?? "") !== valueEn) {
        setTermRowMsg((current) => ({ ...current, [term.key]: "保存结果未确认，请稍后重试" }));
        return;
      }
      setTermDraft((current) => {
        const next = { ...current };
        delete next[term.key];
        return next;
      });
      setTermDraftEn((current) => {
        const next = { ...current };
        delete next[term.key];
        return next;
      });
      setTermRowMsg((current) => ({ ...current, [term.key]: "已保存，前台已同步" }));
      setTermMsg(`已保存 ${term.key}`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["admin-terms"] }),
        qc.invalidateQueries({ queryKey: ["storefront"], refetchType: "all" }),
      ]);
    } catch {
      setTermRowMsg((current) => ({ ...current, [term.key]: "保存失败，请检查网络后重试" }));
    } finally {
      setTermSavingKey("");
    }
  };

  const restoreTerm = async (term: TermRow) => {
    if (termSavingKey) return;
    setTermSavingKey(term.key);
    setTermMsg("");
    setTermRowMsg((current) => ({ ...current, [term.key]: "正在恢复…" }));
    try {
      const result = await api.adminRestoreTerm({ key: term.key });
      if (!result.ok) {
        setTermRowMsg((current) => ({ ...current, [term.key]: `恢复失败：${result.reason}` }));
        return;
      }
      setTermDraft((current) => ({ ...current, [term.key]: result.value }));
      setTermRowMsg((current) => ({ ...current, [term.key]: "已恢复默认，前台已同步" }));
      setTermMsg(`已恢复默认 ${term.key}`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["admin-terms"] }),
        qc.invalidateQueries({ queryKey: ["storefront"], refetchType: "all" }),
      ]);
    } catch {
      setTermRowMsg((current) => ({ ...current, [term.key]: "恢复失败，请检查网络后重试" }));
    } finally {
      setTermSavingKey("");
    }
  };

  const [auditOp, setAuditOp] = useState("all");
  const [auditKw, setAuditKw] = useState("");
  const auditQ = useQuery({ queryKey: ["admin-audit", auditOp, auditKw], queryFn: () => api.adminListAudit({ operatorType: auditOp, keyword: auditKw || undefined, limit: 100 }), enabled: loggedIn && page === "audit" });
  const deployQ = useQuery({ queryKey: ["admin-deploy"], queryFn: () => api.adminGetDeployment({}), enabled: loggedIn && page === "deploy" });
  const purgePreviewQ = useQuery({ queryKey: ["admin-purge-preview"], queryFn: () => api.adminDeploymentPurgePreview({}), enabled: loggedIn && page === "deploy" });
  const [deployMsg, setDeployMsg] = useState("");
  const [checkNotes, setCheckNotes] = useState<Record<string, string>>({});
  const [profileDraft, setProfileDraft] = useState({ domain: "", productionDomain: "", isolationConfirmed: false });
  useEffect(() => { if (deployQ.data?.ok) setProfileDraft({ domain: deployQ.data.profile.domain, productionDomain: deployQ.data.profile.productionDomain, isolationConfirmed: deployQ.data.profile.isolationConfirmed }); }, [deployQ.data]);
  const ordersQ = useQuery({ queryKey: ["admin-orders"], queryFn: () => api.adminListOrders({}), enabled: loggedIn && page === "dashboard" });
  const handledRiskKeys = new Set(dashboard.data?.handledRiskKeys ?? []);
  const dashboardAnomalies = (dashboard.data?.anomalies ?? []).filter((anomaly) => !handledRiskKeys.has(`anomaly:${anomaly.id}`));
  const dashboardOrderRisks = (ordersQ.data?.orders ?? []).filter((order) => {
    if (order.paymentStatus !== "待核验" && order.fulfillmentStatus !== "待人工") return false;
    return !handledRiskKeys.has(`order:${order.id}:${order.paymentStatus}:${order.fulfillmentStatus}`);
  });
  const pendingRiskCount = dashboardAnomalies.length + dashboardOrderRisks.length;
  const handleRiskMut = useMutation({
    mutationFn: (risk: { riskKey: string; sourceType: "anomaly" | "order"; sourceId: string }) => api.adminHandleDashboardRisk(risk),
    onSuccess: async (result) => {
      if (!result.ok) {
        setRiskMessage(result.reason || "标记失败，请稍后重试");
        return;
      }
      setRiskMessage("");
      await qc.invalidateQueries({ queryKey: ["admin-dash"] });
    },
    onError: () => setRiskMessage("标记失败，请检查网络后重试"),
  });

  // category nav (pure storefront navigation; never affects checkout)
  const catsQ = useQuery({ queryKey: ["admin-categories"], queryFn: () => api.adminListCategories({}), enabled: loggedIn && page === "products" });
  const [catForm, setCatForm] = useState({ id: 0, name: "", icon: "", description: "", sortOrder: 0, isActive: 1, showEmpty: 0 });
  const [catMsg, setCatMsg] = useState("");
  const [catDeleteId, setCatDeleteId] = useState(0);
  const resetCatForm = () => setCatForm({ id: 0, name: "", icon: "", description: "", sortOrder: 0, isActive: 1, showEmpty: 0 });
  const catMut = useMutation({
    mutationFn: () => api.adminUpsertCategory({ id: catForm.id || undefined, name: catForm.name, icon: catForm.icon, description: catForm.description, sortOrder: catForm.sortOrder, isActive: catForm.isActive, showEmpty: catForm.showEmpty }),
    onSuccess: (r) => { setCatMsg(r.ok ? "分类已保存，前台分类栏已同步" : r.reason === "name_exists" ? "保存失败：已有同名分类，换个名字" : r.reason); setCatDeleteId(0); qc.invalidateQueries({ queryKey: ["admin-categories"] }); qc.invalidateQueries({ queryKey: ["admin-brands"] }); qc.invalidateQueries({ queryKey: ["storefront"] }); },
  });
  const catToggleMut = useMutation({
    mutationFn: (c: { id: number; name: string; icon: string; description: string; sortOrder: number; isActive: number; showEmpty: number }) => api.adminUpsertCategory({ id: c.id, name: c.name, icon: c.icon, description: c.description, sortOrder: c.sortOrder, isActive: c.isActive, showEmpty: c.showEmpty }),
    onSuccess: (r) => { if (!r.ok) setCatMsg(r.reason); qc.invalidateQueries({ queryKey: ["admin-categories"] }); qc.invalidateQueries({ queryKey: ["storefront"] }); },
  });
  const catMoveMut = useMutation({
    mutationFn: (v: { id: number; direction: "up" | "down" }) => api.adminMoveCategory({ id: v.id, direction: v.direction }),
    onSuccess: (r) => { if (!r.ok && r.reason !== "at_edge") setCatMsg(r.reason); qc.invalidateQueries({ queryKey: ["admin-categories"] }); qc.invalidateQueries({ queryKey: ["storefront"] }); },
  });
  const catDeleteMut = useMutation({
    mutationFn: (id: number) => api.adminDeleteCategory({ id }),
    onSuccess: (r, id) => {
      setCatDeleteId(0);
      if (r.ok) { setCatMsg("分类已删除"); if (catForm.id === id) resetCatForm(); }
      else if (r.reason === "in_use") setCatMsg(`删除被拦截：该分类下还绑定着品牌（${r.boundBrands.join("、")}），请先把这些品牌改绑到其他分类，再删除这个分类。`);
      else setCatMsg(r.reason);
      qc.invalidateQueries({ queryKey: ["admin-categories"] }); qc.invalidateQueries({ queryKey: ["storefront"] });
    },
  });

  // brand form
  const [brandForm, setBrandForm] = useState({ id: 0, name: "", subtitle: "", description: "", accent: "gold", logoUrl: "", isFeatured: 0, sortOrder: 0, categoryId: 0 });
  const [brandMsg, setBrandMsg] = useState("");
  const brandLogoInputRef = useRef<HTMLInputElement>(null);
  const specLogoInputRef = useRef<HTMLInputElement>(null);
  const [logoUploading, setLogoUploading] = useState<"brand" | "spec" | "">("");
  const brandMut = useMutation({
    mutationFn: () => api.adminUpsertBrand({ id: brandForm.id || undefined, name: brandForm.name, subtitle: brandForm.subtitle, description: brandForm.description, accent: brandForm.accent, isFeatured: brandForm.isFeatured, sortOrder: brandForm.sortOrder, categoryId: brandForm.categoryId }),
    onSuccess: (r) => { setBrandMsg(r.ok ? "品牌已保存" : r.reason === "category_required" ? "保存失败：每个品牌必须先绑定一个分类，请在上方选择所属分类。" : r.reason); qc.invalidateQueries({ queryKey: ["admin-brands"] }); qc.invalidateQueries({ queryKey: ["admin-categories"] }); qc.invalidateQueries({ queryKey: ["storefront"] }); },
    // a server error used to vanish silently ("点击没有反应")
    onError: (e) => setBrandMsg(`保存失败：${e instanceof Error ? e.message : String(e)}`),
  });
  const [brandDeleteConfirm, setBrandDeleteConfirm] = useState(false);
  const brandDeleteMut = useMutation({
    mutationFn: () => api.adminDeleteBrand({ id: brandForm.id }),
    onSuccess: (r) => {
      setBrandDeleteConfirm(false);
      if (r.ok) { setBrandMsg("品牌已删除"); setBrandForm({ id: 0, name: "", subtitle: "", description: "", accent: "gold", logoUrl: "", isFeatured: 0, sortOrder: 0, categoryId: 0 }); setSelBrandId(0); }
      else setBrandMsg(r.reason === "has_specs" ? "删除失败：该品牌下还有规格，请先处理规格再删除品牌。" : r.reason);
      qc.invalidateQueries({ queryKey: ["admin-brands"] }); qc.invalidateQueries({ queryKey: ["storefront"] });
    },
  });
  const [rotateConfirm, setRotateConfirm] = useState(false);
  const [rotatedKey, setRotatedKey] = useState("");
  const rotateMut = useMutation({
    mutationFn: () => api.adminRotateOwnerKey({}),
    onSuccess: (r) => { setRotateConfirm(false); if (r.ok) { setRotatedKey(r.plainKey); window.sessionStorage.setItem("sa-admin-key", r.plainKey); setApiKey(r.plainKey); qc.invalidateQueries(); } },
  });

  // spec editor
  const [selBrandId, setSelBrandId] = useState<number>(0);
  // 商品页：托管店默认用一页上架（ProductsPage），aiqq.io 默认还是旧版编辑器（发货流程、GPT 充值这些在旧版里配）；两边都能切换
  const [legacyProducts, setLegacyProducts] = useState(() => !isHostedShop());
  // 收款方式：托管店默认收款卡片（PayCardsPage），aiqq.io 默认还是收款方式库（多种网关、区块链模式）；两边都能切换
  const [legacyPay, setLegacyPay] = useState(() => !isHostedShop());
  const [selSpecId, setSelSpecId] = useState<number>(0);
  const storeQ = useQuery({ queryKey: ["storefront"], queryFn: () => api.getStorefront({}) });
  const brandSpecs = useMemo(() => {
    const brands = (storeQ.data?.brands ?? []) as { id: number; specs: { id: number; name: string; priceYuan: number }[] }[];
    const b = brands.find((x) => x.id === selBrandId);
    return b?.specs ?? [];
  }, [storeQ.data, selBrandId]);
  const specQ = useQuery({ queryKey: ["admin-spec", selSpecId], queryFn: () => productAdminApi.adminGetSpec({ specId: selSpecId }), enabled: loggedIn && selSpecId > 0 });
  const [specForm, setSpecForm] = useState(() => ({ ...BLANK_SPEC_FORM }));
  const [selectedFulfillmentMethodIds, setSelectedFulfillmentMethodIds] = useState<number[]>([]);
  const [selectedPaymentMethodIds, setSelectedPaymentMethodIds] = useState<number[]>([]);
  const [flowIds, setFlowIds] = useState<number[]>([]);
  const [specMsg, setSpecMsg] = useState("");
  const [capErr, setCapErr] = useState("");
  const [specEditorTab, setSpecEditorTab] = useState<"details" | "payments">("details");
  const [paymentOptionModalOpen, setPaymentOptionModalOpen] = useState(false);
  const [paymentOptionForm, setPaymentOptionForm] = useState(() => ({ ...BLANK_PAYMENT_OPTION_FORM }));
  const [paymentOptionMsg, setPaymentOptionMsg] = useState("");
  const paymentOptionsQ = useQuery({ queryKey: ["admin-payment-options", selSpecId], queryFn: () => api.adminListPaymentOptions({ specId: selSpecId }), enabled: loggedIn && page === "products" && selSpecId > 0 });
  const paymentOptions = (paymentOptionsQ.data?.items ?? []) as PaymentOption[];

  const resetSpecEditor = () => {
    setSpecForm({ ...BLANK_SPEC_FORM });
    setSelectedFulfillmentMethodIds([]);
    setSelectedPaymentMethodIds([]);
    setFlowIds([]);
    setSpecMsg("");
    setCapErr("");
    setSpecEditorTab("details");
    setPaymentOptionModalOpen(false);
    setPaymentOptionForm({ ...BLANK_PAYMENT_OPTION_FORM });
    setPaymentOptionMsg("");
  };

  // Create-new must never inherit the previously edited spec's values.
  useEffect(() => {
    if (selSpecId === 0) {
      setSpecForm({ ...BLANK_SPEC_FORM });
      setSelectedFulfillmentMethodIds([]);
      setSelectedPaymentMethodIds([]);
      setFlowIds([]);
      setSpecMsg("");
      setCapErr("");
      setSpecEditorTab("details");
      setPaymentOptionModalOpen(false);
      setPaymentOptionForm({ ...BLANK_PAYMENT_OPTION_FORM });
      setPaymentOptionMsg("");
    }
  }, [selSpecId]);

  useEffect(() => {
    if (selSpecId > 0 && specQ.data?.ok && specQ.data.spec && specQ.data.spec.id === selSpecId) {
      const s = specQ.data.spec as typeof specQ.data.spec & { allowCardAddOn?: number };
      setSpecForm({ name: s.name, description: s.description, intro: s.intro, mustRead: s.mustRead, logoUrl: s.logoUrl, priceYuan: s.priceYuan, inventoryMode: s.inventoryMode, inventoryQty: s.inventoryQty, lowStockThreshold: s.lowStockThreshold, usdtRule: s.usdtRule, fixedRate: s.fixedRate ?? "", isSellable: s.isSellable, isFeatured: s.isFeatured, allowCardAddOn: Number(s.allowCardAddOn ?? 0), sortOrder: s.sortOrder, upstreamCode: s.upstreamCode ?? "", mustReadAck: s.mustReadAck ?? 0, commissionStream: s.commissionStream ?? "goods", maxPerOrder: s.maxPerOrder ?? 10 });
      setSelectedFulfillmentMethodIds(specQ.data.fulfillmentMethodIds ?? []);
      setSelectedPaymentMethodIds(specQ.data.paymentMethodIds ?? []);
      setFlowIds(specQ.data.automationFlowIds);
      setCapErr(""); setSpecMsg("");
    }
  }, [specQ.data]);

  const saveSpecMut = useMutation({
    mutationFn: () => productAdminApi.adminSaveSpec({ spec: { id: selSpecId || undefined, brandId: selBrandId, name: specForm.name, description: specForm.description, intro: specForm.intro, mustRead: specForm.mustRead, priceYuan: Number(specForm.priceYuan), inventoryMode: specForm.inventoryMode, inventoryQty: Number(specForm.inventoryQty), lowStockThreshold: Number(specForm.lowStockThreshold), usdtRule: specForm.usdtRule, fixedRate: specForm.fixedRate || null, isSellable: specForm.isSellable, isFeatured: specForm.isFeatured, allowCardAddOn: Number(specForm.allowCardAddOn), sortOrder: Number(specForm.sortOrder), upstreamCode: specForm.upstreamCode.trim(), mustReadAck: specForm.mustReadAck, commissionStream: specForm.commissionStream === "gpt_topup" ? "gpt_topup" : "goods", maxPerOrder: Math.max(1, Math.floor(Number(specForm.maxPerOrder) || 10)) }, fulfillment: [], payments: [], paymentMethodIds: selectedPaymentMethodIds, fulfillmentMethodIds: selectedFulfillmentMethodIds, automationFlowIds: flowIds }),
    onSuccess: (r) => {
      if (r.ok) { setSpecMsg(`规格已保存 (#${r.specId})，前台已同步`); setCapErr(""); if (!selSpecId) setSelSpecId(r.specId); qc.invalidateQueries({ queryKey: ["storefront"] }); qc.invalidateQueries({ queryKey: ["admin-spec"] }); }
      else { setSpecMsg(""); setCapErr(r.reason); }
    },
    onError: (e) => setCapErr(String(e)),
  });

  const savePaymentOptionMut = useMutation({
    mutationFn: () => api.adminSavePaymentOption({
      id: paymentOptionForm.id || undefined,
      specId: selSpecId,
      name: paymentOptionForm.name.trim(),
      description: paymentOptionForm.description.trim(),
      methodKey: paymentOptionForm.methodKey,
      sortOrder: Number(paymentOptionForm.sortOrder),
      boundInstanceKey: paymentOptionForm.boundInstanceKey.trim(),
    }),
    onSuccess: async (result) => {
      if (!result.ok) { setPaymentOptionMsg(`保存失败：${paymentOptionFailureMessage(result.reason)}`); return; }
      setPaymentOptionMsg(paymentOptionForm.id ? "支付方式已更新" : "支付方式已新增");
      setPaymentOptionModalOpen(false);
      setPaymentOptionForm({ ...BLANK_PAYMENT_OPTION_FORM });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["admin-payment-options", selSpecId] }),
        qc.invalidateQueries({ queryKey: ["admin-spec", selSpecId] }),
        qc.invalidateQueries({ queryKey: ["storefront"] }),
      ]);
    },
    onError: (error) => setPaymentOptionMsg(`保存失败：${paymentOptionFailureMessage(error instanceof Error ? error.message : String(error))}`),
  });

  const editPaymentOption = (option: PaymentOption) => {
    setPaymentOptionForm({ id: option.id, name: option.name, methodKey: option.methodKey, description: option.description, sortOrder: option.sortOrder, boundInstanceKey: option.boundInstanceKey });
    setPaymentOptionMsg("");
    setPaymentOptionModalOpen(true);
  };

  const deletePaymentOption = (option: PaymentOption) => {
    openConfirm({
      title: "删除规格支付方式",
      detail: `规格：${specForm.name || `#${selSpecId}`}\n支付方式：${option.name}\n类型：${option.methodKey}（${PAYMENT_TYPE_LABEL[option.methodKey] ?? option.methodKey}）\n删除后前台将不再显示这个支付选项。`,
      actionLabel: "确认删除",
      requireReason: false,
      run: async () => {
        try {
          const result = await api.adminDeletePaymentOption({ id: option.id });
          setPaymentOptionMsg(result.ok ? "支付方式已删除" : `删除失败：${paymentOptionFailureMessage(result.reason)}`);
          if (result.ok) {
            await Promise.all([
              qc.invalidateQueries({ queryKey: ["admin-payment-options", selSpecId] }),
              qc.invalidateQueries({ queryKey: ["admin-spec", selSpecId] }),
              qc.invalidateQueries({ queryKey: ["storefront"] }),
            ]);
          }
        } catch (error) {
          setPaymentOptionMsg(`删除失败：${paymentOptionFailureMessage(error instanceof Error ? error.message : String(error))}`);
        }
      },
    });
  };

  const handleProductLogoUpload = async (entityType: "brand" | "spec", file?: File) => {
    const entityId = entityType === "brand" ? brandForm.id : selSpecId;
    const setMessage = entityType === "brand" ? setBrandMsg : setSpecMsg;
    if (!entityId) { setMessage(entityType === "brand" ? "请先保存品牌，再上传 Logo" : "请先保存规格，再上传 Logo"); return; }
    if (!file) return;
    if (file.type !== "image/jpeg" && file.type !== "image/png") { setMessage("仅支持 JPG 或 PNG 图片"); return; }
    if (file.size > 2 * 1024 * 1024) { setMessage("Logo 不能超过 2MB"); return; }
    setLogoUploading(entityType);
    setMessage("正在上传 Logo…");
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("图片读取失败"));
        reader.onerror = () => reject(reader.error ?? new Error("图片读取失败"));
        reader.readAsDataURL(file);
      });
      const separator = dataUrl.indexOf(",");
      const dataBase64 = separator >= 0 ? dataUrl.slice(separator + 1) : dataUrl;
      const result = await api.adminUploadProductLogo({ entityType, entityId, mime: file.type, dataBase64 });
      if (!result.ok) { setMessage(result.reason || "Logo 上传失败"); return; }
      if (entityType === "brand") setBrandForm((current) => ({ ...current, logoUrl: result.url }));
      else setSpecForm((current) => ({ ...current, logoUrl: result.url }));
      setMessage("Logo 已上传，前台已同步");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["admin-brands"] }),
        qc.invalidateQueries({ queryKey: ["admin-spec"] }),
        qc.invalidateQueries({ queryKey: ["storefront"] }),
      ]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Logo 上传失败");
    } finally {
      setLogoUploading("");
      const input = entityType === "brand" ? brandLogoInputRef.current : specLogoInputRef.current;
      if (input) input.value = "";
    }
  };

  const savePaymentMethodMut = useMutation({
    mutationFn: () => {
      const network = paymentForm.networkChoice === "custom" ? paymentForm.customNetwork.trim() : paymentForm.networkChoice;
      const configJson = paymentForm.methodKey === "alipay"
        ? JSON.stringify({ receiver: paymentForm.receiver.trim(), qrUrl: paymentForm.qrUrl.trim(), payUrl: paymentForm.payUrl.trim() })
        : paymentForm.methodKey === "wechat" ? JSON.stringify({ receiver: paymentForm.receiver.trim(), qrUrl: paymentForm.qrUrl.trim() })
        : paymentForm.methodKey === "usdt" ? JSON.stringify({ address: paymentForm.address.trim(), network }) : "{}";
      return paymentAdminApi.adminSavePaymentMethod({ method: { id: paymentForm.id || undefined, name: paymentForm.name.trim(), methodKey: paymentForm.methodKey, description: paymentForm.description.trim(), configJson, boundInstanceKey: paymentForm.methodKey === "thirdparty" || GATEWAY_METHODS[paymentForm.methodKey] ? paymentForm.boundInstanceKey : "", isActive: paymentForm.isActive, sortOrder: paymentForm.sortOrder } });
    },
    onSuccess: (r) => {
      if (!r.ok) { setPaymentLibraryMsg(r.reason); return; }
      setPaymentLibraryMsg(paymentForm.id ? "收款方式已更新" : "收款方式已创建");
      setPaymentModalOpen(false); resetPaymentForm();
      qc.invalidateQueries({ queryKey: ["admin-payment-methods"] });
    },
    onError: () => setPaymentLibraryMsg("保存失败，请稍后重试"),
  });
  const saveFulfillmentMethodMut = useMutation({
    mutationFn: () => paymentAdminApi.adminSaveFulfillmentMethod({ method: { id: fulfillmentForm.id || undefined, name: fulfillmentForm.name.trim(), description: fulfillmentForm.description.trim(), priceDeltaYuan: Number(fulfillmentForm.priceDeltaYuan), boundInstanceKey: fulfillmentForm.flowId ? "" : fulfillmentForm.boundInstanceKey, flowId: fulfillmentForm.flowId, requiredFieldsJson: JSON.stringify(fulfillmentForm.fields.filter((f) => f.key.trim()).map((f) => ({ key: f.key.trim(), label: f.label.trim() || f.key.trim(), required: f.required, secret: f.secret, multiline: f.multiline, placeholder: f.placeholder }))), requiredCapability: fulfillmentForm.requiredCapability, isActive: fulfillmentForm.isActive, sortOrder: fulfillmentForm.sortOrder } }),
    onSuccess: (r) => {
      if (!r.ok) { setFulfillmentLibraryMsg(r.reason); return; }
      setFulfillmentLibraryMsg(fulfillmentForm.id ? "发货方式已更新" : "发货方式已创建");
      setFulfillmentModalOpen(false); resetFulfillmentForm();
      qc.invalidateQueries({ queryKey: ["admin-fulfillment-methods"] });
    },
    onError: () => setFulfillmentLibraryMsg("保存失败，请稍后重试"),
  });
  const handleAlipayQrUpload = async (which: "alipay" | "wechat" = "alipay") => {
    const label = which === "wechat" ? "微信收款码" : "支付宝收款码";
    try {
      const fileInput = (which === "wechat" ? wechatQrFileRef : alipayQrFileRef).current;
      if (!fileInput) {
        setPaySetMsg(`上传失败：未找到${label}文件输入框`);
        return;
      }
      const file = fileInput.files?.[0];
      if (!file) {
        setPaySetMsg(`请先选择${label}图片`);
        return;
      }

      setPaySetMsg("正在读取图片…");
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("图片读取结果无效"));
        reader.onerror = () => reject(reader.error ?? new Error("图片读取失败"));
        reader.readAsDataURL(file);
      });
      const comma = dataUrl.indexOf(",");
      const dataBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;

      setPaySetMsg("正在上传…");
      const result = await paymentAdminApi.paymentUploadAlipayQr({ mime: file.type, dataBase64, publicBaseUrl: QR_PUBLIC_BASE(), which });
      if (!result.ok) {
        setPaySetMsg(result.reason || "上传失败：后端未返回失败原因");
        return;
      }

      setPaySetMsg(`${label}已更新`);
      fileInput.value = "";
      void qc.invalidateQueries({ queryKey: ["admin-paysettings"] });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setPaySetMsg("上传失败：" + message);
    }
  };
  const uploadPaymentQr = async () => {
    const file = paymentQrFile;
    if (!file) { setPaymentLibraryMsg("请先选择收款码图片"); return; }
    if (!file.type.startsWith("image/")) { setPaymentLibraryMsg("请选择图片文件"); return; }
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result ?? "")); reader.onerror = () => reject(new Error("read_failed")); reader.readAsDataURL(file); });
      const dataBase64 = dataUrl.split(",")[1] ?? "";
      const r = await paymentAdminApi.paymentUploadAlipayQr({ mime: file.type, dataBase64, publicBaseUrl: QR_PUBLIC_BASE(), which: paymentForm.methodKey === "wechat" ? "wechat" : "alipay" });
      if (!r.ok) { setPaymentLibraryMsg(r.reason); return; }
      setPaymentForm((current) => ({ ...current, qrUrl: r.url }));
      setPaymentLibraryMsg("收款码上传成功");
    } catch {
      setPaymentLibraryMsg("图片读取失败，请重新选择");
    }
  };
  const editPaymentMethod = (method: PaymentMethod) => {
    const config = parseMethodConfig(method.configJson);
    const network = config.network ?? "TRC20";
    setPaymentForm({ id: method.id, name: method.name, methodKey: method.methodKey, description: method.description, receiver: config.receiver ?? "", qrUrl: config.qrUrl ?? "", payUrl: config.payUrl ?? "", address: config.address ?? "", networkChoice: NETWORK_OPTIONS.includes(network) ? network : "custom", customNetwork: NETWORK_OPTIONS.includes(network) ? "" : network, boundInstanceKey: method.boundInstanceKey, isActive: method.isActive, sortOrder: method.sortOrder });
    setPaymentQrFile(null); setPaymentModalOpen(true); setPaymentLibraryMsg("");
  };
  const editFulfillmentMethod = (method: FulfillmentMethod) => { setFulfillmentForm({ id: method.id, name: method.name, description: method.description, priceDeltaYuan: method.priceDeltaYuan, boundInstanceKey: method.boundInstanceKey, flowId: method.flowId ?? null, fields: parseFieldRows(method.requiredFieldsJson), requiredCapability: method.requiredCapability, isActive: method.isActive, sortOrder: method.sortOrder }); setFulfillmentModalOpen(true); setFulfillmentLibraryMsg(""); };

  // keys
  const [newKeyName, setNewKeyName] = useState("");
  const [newScopes, setNewScopes] = useState<string[]>(["dashboard:read","orders:read","products:read"]);
  const [createdKey, setCreatedKey] = useState("");
  const createKeyMut = useMutation({
    mutationFn: () => api.adminCreateKey({ name: newKeyName || "AI 运维", scopes: newScopes }),
    onSuccess: (r) => { if (r.ok) { setCreatedKey(r.plainKey); qc.invalidateQueries({ queryKey: ["admin-keys"] }); } },
  });
  const revokeMut = useMutation({ mutationFn: (kid: number) => api.adminRevokeKey({ keyId: kid }), onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-keys"] }) });

  const [tiersDraft, setTiersDraft] = useState<{ label: string; minCny: number; maxCny: number | null; rateMin: string; rateMax: string; sortOrder: number }[]>([]);
  useEffect(() => { if (tiersQ.data?.tiers) setTiersDraft(tiersQ.data.tiers.map((t) => ({ label: t.label, minCny: t.minCny, maxCny: t.maxCny, rateMin: t.rateMin ?? "", rateMax: t.rateMax ?? "", sortOrder: t.sortOrder }))); }, [tiersQ.data]);
  useEffect(() => {
    const plat = (cardCenterQ.data?.platforms ?? []).find((p) => p.key === kycPlatKey);
    if (plat) setKycRows(plat.kycFields.map((f) => ({ key: f.key, label: f.label, type: f.type, required: f.required, validation: f.validation, order: f.order, options: f.options })));
  }, [cardCenterQ.data, kycPlatKey]);
  useEffect(() => {
    if (paySettingsQ.data?.productUsdtRate && !settingDirtyKeys.current.has("global_usdt_rate")) {
      setPayRateDraft(paySettingsQ.data.productUsdtRate);
    }
  }, [paySettingsQ.data?.productUsdtRate]);
  useEffect(() => {
    const raw = paySettingsQ.data?.settings?.["alipay_wap_fee_rate"] ?? "0.02";
    if (!settingDirtyKeys.current.has("alipay_wap_fee_rate")) {
      const n = Number(raw);
      if (Number.isFinite(n)) setAlipayFeeRateDraft(String(Math.round(n * 100 * 10000) / 10000));
    }
  }, [paySettingsQ.data?.settings]);
  useEffect(() => {
    const raw = paySettingsQ.data?.settings?.["xunhu_fee_rate"] ?? "0.03";
    if (!settingDirtyKeys.current.has("xunhu_fee_rate")) {
      const n = Number(raw);
      if (Number.isFinite(n)) setXunhuFeeRateDraft(String(Math.round(n * 100 * 10000) / 10000));
    }
  }, [paySettingsQ.data?.settings]);
  useEffect(() => {
    const ratio = paySettingsQ.data?.settings?.black_gold_price_ratio ?? "0.92";
    if (!settingDirtyKeys.current.has("black_gold_price_ratio")) setBlackGoldRatioDraft(ratio);
  }, [paySettingsQ.data?.settings]);
  useEffect(() => {
    const settings = paySettingsQ.data?.settings;
    if (!settings) return;
    const defaults: Record<string, string> = {
      promo_card_enabled: "1",
      promo_card_text: "我要合作",
      promo_card_subtext: "分享赚钱，轻松创业",
      promo_card_link: "#/agent",
    };
    setPromoCardDrafts((current) => {
      const next = { ...current };
      for (const [key, fallback] of Object.entries(defaults)) {
        if (!settingDirtyKeys.current.has(key)) next[key] = settings[key] ?? fallback;
      }
      return next;
    });
  }, [paySettingsQ.data?.settings]);
  useEffect(() => {
    const settings = paySettingsQ.data?.settings;
    if (!settings) return;
    setPaymentSettingsDraft((current) => {
      const next = { ...current };
      for (const [key] of PAYMENT_SETTING_FIELDS) {
        if (!settingDirtyKeys.current.has(key)) next[key] = settings[key] ?? "";
      }
      return next;
    });
  }, [paySettingsQ.data?.settings]);
  useEffect(() => {
    if (productUsdtTiersQ.data?.ok) {
      setProductTiersDraft(productUsdtTiersQ.data.tiers.map((t) => ({ id: t.id, label: t.label, minCny: String(t.minCny), maxCny: t.maxCny === null ? "" : String(t.maxCny), rateFixed: t.rateFixed ?? "", rateMin: t.rateMin ?? "", rateMax: t.rateMax ?? "" })));
    }
  }, [productUsdtTiersQ.data]);
  useEffect(() => {
    const settings = paySettingsQ.data?.settings;
    if (!settings) return;
    const defaults: Record<string, string> = { watchdog_threshold_min: "30", watchdog_email_cooldown_hours: "6", nudge_cooldown_hours: "2", coupon_device_daily_limit: "1", site_timezone: "Europe/London" };
    setAutomationSettings((current) => {
      const next = { ...current };
      for (const [key, fallback] of Object.entries(defaults)) {
        if (!settingDirtyKeys.current.has(key)) next[key] = settings[key] ?? fallback;
      }
      return next;
    });
  }, [paySettingsQ.data?.settings]);

  const saveSetting = async (key: string, label: string, value: string, showMessage: (message: string) => void) => {
    const normalizedValue = value.trim();
    // a payment link or a note may be cleared (2026-11-02: a hosted shop could not take away the seeded alipay.com link)
    if (!normalizedValue && !OPTIONAL_PAYMENT_SETTINGS.has(key)) {
      showMessage(key === "usdt_address" ? "USDT 收款地址不能为空" : `${label}不能为空`);
      return;
    }
    if (!loggedIn) {
      showMessage("登录已过期，请重新登录");
      return;
    }
    try {
      const result = await api.adminUpdateSetting({ apiKey, key, value: normalizedValue });
      if (!result.ok) {
        showMessage(settingFailureMessage(result.reason));
        return;
      }
      settingDirtyKeys.current.delete(key);
      const refreshed = await paySettingsQ.refetch();
      const savedValue = refreshed.data?.settings?.[key] ?? (key === "global_usdt_rate" ? refreshed.data?.productUsdtRate : undefined);
      if (typeof savedValue === "string") {
        if (key === "global_usdt_rate") setPayRateDraft(savedValue);
        else if (key === "black_gold_price_ratio") setBlackGoldRatioDraft(savedValue);
        else if (PAYMENT_SETTING_FIELDS.some(([fieldKey]) => fieldKey === key)) setPaymentSettingsDraft((current) => ({ ...current, [key]: savedValue }));
        else setAutomationSettings((current) => ({ ...current, [key]: savedValue }));
      }
      showMessage(`${label}保存成功`);
    } catch {
      showMessage("保存失败，请稍后重试");
    }
  };

  const saveAlipayFeeRate = async () => {
    const input = alipayFeeRateDraft.trim();
    const percent = Number(input);
    if (!input || !Number.isFinite(percent) || percent < 0 || percent > 100) {
      setPaySetMsg("支付宝手续费率必须是 0 到 100 之间的数字");
      return;
    }
    if (!loggedIn) {
      setPaySetMsg("登录已过期，请重新登录");
      return;
    }
    try {
      const result = await paymentAdminApi.adminSetAlipayWapFeeRate({ feeRate: percent / 100 });
      if (!result.ok) {
        setPaySetMsg(settingFailureMessage(result.reason));
        return;
      }
      settingDirtyKeys.current.delete("alipay_wap_fee_rate");
      const saved = Number(result.feeRate);
      if (Number.isFinite(saved)) setAlipayFeeRateDraft(String(Math.round(saved * 100 * 10000) / 10000));
      setPaySetMsg("支付宝手续费率保存成功");
    } catch {
      setPaySetMsg("保存失败，请稍后重试");
    }
  };

  const saveXunhuFeeRate = async () => {
    const input = xunhuFeeRateDraft.trim();
    const percent = Number(input);
    if (!input || !Number.isFinite(percent) || percent < 0 || percent > 100) {
      setPaySetMsg("微信支付手续费率必须是 0 到 100 之间的数字");
      return;
    }
    if (!loggedIn) {
      setPaySetMsg("登录已过期，请重新登录");
      return;
    }
    try {
      const result = await paymentAdminApi.adminSetXunhuFeeRate({ feeRate: percent / 100 });
      if (!result.ok) {
        setPaySetMsg(settingFailureMessage(result.reason));
        return;
      }
      settingDirtyKeys.current.delete("xunhu_fee_rate");
      const saved = Number(result.feeRate);
      if (Number.isFinite(saved)) setXunhuFeeRateDraft(String(Math.round(saved * 100 * 10000) / 10000));
      setPaySetMsg("微信支付手续费率保存成功");
    } catch {
      setPaySetMsg("保存失败，请稍后重试");
    }
  };

  // 还在确认会话或已保存的密钥时不闪登录页
  if (!loggedIn && ((!keyRoute && sessionQ.isPending) || (apiKey.length >= 4 && me.isPending))) return <div className="adm flex min-h-screen items-center justify-center text-[13px] text-[#a1a1a6]">正在登录…</div>;
  if (!loggedIn && keyRoute) {
    return <KeyOnlyLoginPage keyLogin={(credential) => { if (credential.length < 4) { setLoginMsg("请输入完整密钥"); return; } loginMut.mutate(credential); }} keyPending={loginMut.isPending} keyMsg={loginMsg || (!!apiKey && !!me.data && !me.data.ok ? "上次保存的密钥已经失效，请重新填。" : "")} />;
  }
  if (!loggedIn) {
    return (
      <OwnerLoginPage
        onSessionReady={() => { void qc.invalidateQueries({ queryKey: ["admin-session"] }); qc.invalidateQueries(); }}
        keyLogin={(credential) => { if (credential.length < 4) { setLoginMsg("请输入完整密钥"); return; } loginMut.mutate(credential); }}
        keyPending={loginMut.isPending}
        keyMsg={loginMsg}
        savedKeyInvalid={!!apiKey && !!me.data && !me.data.ok}
        claimAvailable={!!bootstrap.data?.claimAvailable}
        claim={(credential, confirmation) => { if (credential.length < 8) { setClaimMsg("所有者密钥至少 8 位"); return; } if (credential !== confirmation) { setClaimMsg("两次输入不一致"); return; } claimMut.mutate(credential); }}
        claimPending={claimMut.isPending}
        claimMsg={claimMsg}
        resumeSetup={sessionSetup}
      />
    );
  }

  // 后台改版（2026-10-22）：9 组菜单在 AdminShell 里；要处理的项目带橙色数字。
  const navBadge: AdminBadges = {
    dashboard: pendingRiskCount,
    // 订单 › 要处理：和那页列出来的是同一套（server modules/order_todo.ts）
    trade_review: dashboard.data?.todoOrders ?? 0,
    settlements: pendingPayoutsQ.data?.ok ? pendingPayoutsQ.data.count : 0,
    usdt: usdtTodo,
  };

  // 客服联系方式（Telegram、微信、QQ…）：「店铺资料」第 ② 节里的一块，老的单独一页（contacts）也用它
  const contactRows = contactsQ.data?.methods ?? [];
  const contactsBlock = page === "contacts" || page === "profile" ? (
    <div className="adm-ui adm-contacts">
      {page === "contacts" ? <PageLead title="客服联系方式">顾客在店里看到的联系方式，排第一的最显眼。</PageLead> : null}
      {contactRows.length ? (
        <ul className="adm-contacts-list">
          {contactRows.map((method: ContactMethod, index: number) => (
            <li key={method.id}>
              <div>
                <span className="adm-contacts-name"><b>{method.name}</b><Badge tone={method.isEnabled ? "ok" : "plain"}>{method.isEnabled ? "显示中" : "没显示"}</Badge></span>
                <p>{method.content}</p>
                {method.link ? <small>{method.link}</small> : null}
              </div>
              <div className="adm-contacts-acts">
                {contactRows.length > 1 ? <><Button kind="text" size="sm" aria-label={`上移 ${method.name}`} disabled={index === 0} onClick={() => void moveContact(index, -1)}>上移</Button>
                <Button kind="text" size="sm" aria-label={`下移 ${method.name}`} disabled={index === contactRows.length - 1} onClick={() => void moveContact(index, 1)}>下移</Button></> : null}
                <Button size="sm" aria-label={`改 ${method.name}`} onClick={() => { setContactForm({ ...method }); setContactMsg(""); }}>改</Button>
                <Button kind="text" size="sm" aria-label={`删掉 ${method.name}`} disabled={deleteContactMut.isPending} onClick={() => deleteContactMut.mutate(method.id)}>删掉</Button>
              </div>
            </li>
          ))}
        </ul>
      ) : contactsQ.isPending ? <p className="adm-prod-muted">正在读取…</p> : null}
      <div className="adm-contacts-form">
        <div className="adm-contacts-pick">
          <span>{contactForm.id ? "改这一条：" : "加一种："}</span>
          {contactForm.id ? null : ["Telegram", "微信", "QQ"].map((name) => <button key={name} type="button" className="adm-contacts-chip" data-on={contactForm.name === name ? "true" : "false"} onClick={() => setContactForm({ ...contactForm, name })}>{name}</button>)}
        </div>
        <div className="adm-prod-grid">
          <label className="adm-field"><span>叫什么</span><input className="adm-input" aria-label="联系方式叫什么" value={contactForm.name} onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })} placeholder="例如 Telegram" /></label>
          <label className="adm-field"><span>号码或账号</span><input className="adm-input" aria-label="号码或账号" value={contactForm.content} onChange={(e) => setContactForm({ ...contactForm, content: e.target.value })} placeholder="例如 @xiaozhou_kefu" /></label>
          <label className="adm-field"><span>点了打开的链接 <small>可以不填</small></span><input className="adm-input" aria-label="点了打开的链接" value={contactForm.link} onChange={(e) => setContactForm({ ...contactForm, link: e.target.value })} placeholder="例如 https://t.me/xiaozhou_kefu" /></label>
        </div>
        <div className="adm-contacts-foot">
          <label className="adm-contacts-show"><Toggle checked={contactForm.isEnabled === 1} onChange={(on) => setContactForm({ ...contactForm, isEnabled: on ? 1 : 0 })} label="显示在店里" /><span>显示在店里 <small>关掉以后顾客看不到，这一条还留着</small></span></label>
          {contactForm.id ? <Button onClick={() => { resetContactForm(); setContactMsg(""); }}>不改了</Button> : null}
          <Button kind={page === "contacts" ? "primary" : "outline"} disabled={saveContactMut.isPending || !contactForm.name.trim() || !contactForm.content.trim()} onClick={() => saveContactMut.mutate()}>{saveContactMut.isPending ? "正在保存…" : contactForm.id ? "保存这一条" : "加上"}</Button>
        </div>
        {contactMsg ? <p role="status" className="adm-prod-muted">{contactMsg}</p> : null}
      </div>
    </div>
  ) : null;

  return (
    <AdminShell
      page={page}
      onNavigate={setPage}
      badges={navBadge}
      user={{ name: whoami.name, role: whoami.isOwner ? "所有者" : isOperatorKey ? "AI 托管密钥" : "AI 密钥", scopeCount: whoami.scopes.length }}
      allowedPages={allowedPages}
      upgradeTo={shopPlan && !isOperatorKey ? nextPlan(shopPlan.plan)?.name : undefined}
      feeCard={shopPlan?.fee && (shopPlan.fee.on || shopPlan.fee.next) && !isOperatorKey ? `余额 ${shopPlan.fee.balanceFen < 0 ? "-" : ""}¥${(Math.abs(shopPlan.fee.balanceFen) / 100).toFixed(2)}` : undefined}
      planLine={shopPlan?.fee?.on ? `${shopPlan.planName} · 按单付费` : shopPlan ? `${shopPlan.planName}${shopPlan.expiresAt ? ` · 到期 ${new Date(shopPlan.expiresAt).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit" }).replace("/", "-")}` : ""}` : undefined}
      onLogout={() => { void authLogout(); window.sessionStorage.removeItem("sa-admin-key"); setApiKey(""); qc.clear(); }}
    >
          <PlanBar />
          {page === "upgrade" && <UpgradePage />}
          {page === "dashboard" && (
            <div>
              {/* 后台重整第 3 步: the 经营简报 first; aiqq.io keeps its operations below, a hosted shop does not see them */}
              <HomeBrief owner={whoami.isOwner} onGo={(p) => { if (p === "products") setLegacyProducts(false); if (p === "paylib") setLegacyPay(false); setPage(p); }} canOpen={(p) => allowedPages.has(p)} />
              {isHostedShop() ? null : (
              <div className="mt-10">
              <h2 className="font-display text-[18px] font-black">运行和技术</h2>
              <p className="mt-1 text-[12.5px] text-white/50">自动巡检、风险、服务连通。自动巡检没在跑时会标红，不会假装正常。</p>
              {whoami.isOwner ? <BreakerHomeButton onOpen={() => setPage("breaker")} /> : null}
              {/* 2026-11-02: a new hosted shop starts with its mail in 模拟 mode; customers then get no code by mail */}
              {isHostedShop() && healthQ.data && !(healthQ.data.instances ?? []).some((i) => i.kind === "email" && i.mode === "live") ? (
                <div role="alert" className="mt-4 rounded-2xl border border-amber-400/50 bg-amber-400/10 p-4 text-[13px] leading-relaxed text-amber-100">
                  <p className="font-bold">发信还是「模拟」：顾客收不到卡密和订单邮件</p>
                  <p className="mt-1 text-amber-100/80">订单页上照样能看到卡密，但邮件不会真的发出去。到「邮件通知」填好发信钥匙和发件人，再把发信切到「正式」。</p>
                  <button type="button" onClick={() => setPage("email")} className="mt-2 rounded-full border border-amber-300/60 px-4 py-1.5 text-[12px] font-bold text-amber-100">去设置发信</button>
                </div>
              ) : null}
              <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                {[
                  { label: "付款等核验", value: dashboard.data?.pendingPayments ?? 0, tone: "#f3d98a" },
                  { label: "发货要人工 / 失败", value: dashboard.data?.failedTasks ?? 0, tone: "#ff9d9d" },
                  { label: "结果不明的步骤", value: dashboard.data?.unknownResults ?? 0, tone: "#ff9d9d" },
                  { label: "库存少的面额", value: dashboard.data?.lowStock ?? 0, tone: "#8ecfff" },
                  ...(usdtOv.data?.ok && (usdtOv.data.engineOn || usdtOv.data.shadowOn) ? [{ label: "USDT 没对上订单", value: usdtTodo, tone: "#f3d98a" }] : []),
                ].map((c) => (
                  <div key={c.label} className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                    <p className="text-[11px] font-bold text-white/50">{c.label}</p>
                    <p className="font-display mt-1 text-[26px] font-black" style={{ color: c.tone }}>{c.value}</p>
                  </div>
                ))}
              </div>
              <div className="mt-4 grid gap-4 lg:grid-cols-2">
                <section aria-label="风险处理" className="overflow-hidden rounded-[20px] border border-white/10 bg-white/[0.04]">
                  <button type="button" aria-expanded={riskExpanded} aria-controls="dashboard-risk-list" onClick={() => setRiskExpanded((current) => !current)} className="flex w-full items-center justify-between gap-3 p-4 text-left">
                    <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>风险处理（{pendingRiskCount} 条待处理）</h2>
                    <svg aria-hidden="true" viewBox="0 0 20 20" className={`h-5 w-5 flex-none transition-transform ${riskExpanded ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" style={{ color: GOLD_HI }}><path d="m5 7.5 5 5 5-5" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  </button>
                  {riskExpanded ? (
                    <div id="dashboard-risk-list" className="space-y-2 border-t border-white/10 px-4 pb-4 pt-3">
                      {dashboardAnomalies.map((a) => {
                        const riskKey = `anomaly:${a.id}`;
                        const isHandling = handleRiskMut.isPending && handleRiskMut.variables?.riskKey === riskKey;
                        return (
                          <div key={riskKey} className="rounded-[14px] border p-3" style={a.pinned ? { borderColor: "rgba(255,120,120,0.6)", background: "rgba(255,80,80,0.08)" } : { borderColor: "rgba(255,255,255,0.08)", background: "rgba(0,0,0,0.3)" }}>
                            <div className="flex items-start gap-3">
                              <div className="min-w-0 flex-1">
                                <p className="text-[12.5px] font-bold">{a.pinned ? "📌 置顶 · " : ""}{a.title}{a.timeoutFlag ? " · ⏰超时标记" : ""}{a.customerNudged ? " · 顾客已催" : ""}{a.kind === "email_bounce" ? " · 邮件异常" : ""}{a.kind === "instance_unhealthy" ? " · 实例不健康" : ""}</p>
                                <p className="mt-0.5 text-[11.5px] text-white/55">{a.detail}{a.ageMinutes ? ` · 已卡 ${a.ageMinutes} 分钟` : ""} · {new Date(a.createdAt).toLocaleString()}</p>
                              </div>
                              <button type="button" disabled={isHandling} onClick={() => handleRiskMut.mutate({ riskKey, sourceType: "anomaly", sourceId: a.id })} className="flex-none rounded-full border border-emerald-400/45 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-black text-emerald-200 disabled:opacity-50">{isHandling ? "处理中…" : "已处理"}</button>
                            </div>
                          </div>
                        );
                      })}
                      {dashboardOrderRisks.map((o) => {
                        const riskKey = `order:${o.id}:${o.paymentStatus}:${o.fulfillmentStatus}`;
                        const isHandling = handleRiskMut.isPending && handleRiskMut.variables?.riskKey === riskKey;
                        return (
                          <div key={riskKey} className="rounded-[14px] border border-white/[0.08] bg-black/30 p-3">
                            <div className="flex items-start gap-3">
                              <div className="min-w-0 flex-1">
                                <p className="break-words text-[12.5px] font-bold">{o.id} · {o.specName}</p>
                                <p className="mt-0.5 text-[11.5px] text-white/55">支付 {o.paymentStatus} · 发货 {o.fulfillmentStatus} · 邮件 {o.emailStatus} {o.partialBadge ? `· ${o.partialBadge}` : ""}</p>
                                <p className="text-[11px] text-white/40">建议：先核验支付凭证，再处理发货步骤，涉钱结果未知禁止盲重试。</p>
                              </div>
                              <button type="button" disabled={isHandling} onClick={() => handleRiskMut.mutate({ riskKey, sourceType: "order", sourceId: o.id })} className="flex-none rounded-full border border-emerald-400/45 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-black text-emerald-200 disabled:opacity-50">{isHandling ? "处理中…" : "已处理"}</button>
                            </div>
                          </div>
                        );
                      })}
                      {pendingRiskCount === 0 ? <p className="py-2 text-[12.5px] text-white/50">暂无待处理风险。</p> : null}
                      {riskMessage ? <p aria-live="polite" className="text-[12px] text-red-200">{riskMessage}</p> : null}
                    </div>
                  ) : null}
                </section>
                <div className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                  <h2 className="font-display text-[15px] font-black text-[#8ecfff]">系统状态</h2>
                  <ul className="mt-3 space-y-2 text-[12.5px] text-white/70">
                    <li>订单按状态：{Object.entries(dashboard.data?.orderCounts ?? {}).map(([k, v]) => `${k} ${v}`).join(" · ") || "—"}</li>
                    <li>对接的外部服务分「测试」和「正式」两种模式；测试模式不会碰真实服务，切到正式要在「API 实例」页手动点，会记进操作记录。</li>
                    <li>每张订单分开记付款、发货、邮件三个状态，互不影响。</li>
                    <li>补漏巡检：{healthQ.data?.lastRun ? `上次 ${new Date(healthQ.data.lastRun.startedAt).toLocaleString()}，补了 ${healthQ.data.lastRun.createdTasks} 个任务、${healthQ.data.lastRun.fixedEmails} 封邮件，${healthQ.data.lastRun.markedUnknown} 步标为结果不明` : "还没跑过"} · 结果不明的步骤 {healthQ.data?.unknownSteps ?? 0} · 等核验 {healthQ.data?.pendingVerify ?? 0}</li>
                    <li>卡单提醒：{healthQ.data?.watchdog?.lastRun ? `上次 ${new Date(healthQ.data.watchdog.lastRun.startedAt).toLocaleString()}，查了 ${healthQ.data.watchdog.lastRun.scanned} 单，超时 ${healthQ.data.watchdog.lastRun.breached} 单，发了 ${healthQ.data.watchdog.lastRun.emailsSent} 封提醒（超过 ${healthQ.data.watchdog.thresholdMin} 分钟算超时）` : "还没跑过"} · 现在卡住 {healthQ.data?.watchdog?.stuckCount ?? 0} 单</li>
                    <li>外部服务连通：{(healthQ.data?.instances ?? []).length === 0 ? "还没有接入的服务" : (healthQ.data?.instances ?? []).map((i) => `${i.name}（${i.status === "fail" ? "🔴 连不上" : i.status === "ok" ? "✓ 正常" : "没检查过"}，成功 ${i.okCount} 次 / 失败 ${i.failCount} 次${i.lastHealthAt ? `，${new Date(i.lastHealthAt).toLocaleTimeString()}` : ""}）`).join(" · ")}</li>
                  </ul>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" onClick={async () => { const r = await api.adminRunCompensation({}); setTradeMsg(r.ok ? `补漏巡检跑完：补了 ${r.createdTasks} 个任务、${r.fixedEmails} 封邮件，${r.markedUnknown} 步标为结果不明（再点一次应该都是 0）` : r.reason); qc.invalidateQueries(); }} className="rounded-full px-4 py-2 text-[12px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>现在补漏巡检</button>
                    <button type="button" onClick={async () => { const r = await api.adminRunWatchdog({}); setTradeMsg(r.ok ? `卡单检查跑完：查了 ${r.scanned} 单，超时 ${r.breached} 单，发了 ${r.emailsSent} 封提醒，升级 ${r.escalated} 单（超过 ${r.thresholdMin} 分钟算超时；刚提醒过的不会重复发）` : r.reason); qc.invalidateQueries(); }} className="rounded-full border px-4 py-2 text-[12px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>现在查卡单</button>
                    <button type="button" onClick={async () => { const r = await api.adminRunInstanceHealth({}); setTradeMsg(r.ok ? `服务连通检查完：查了 ${r.checked} 个，正常 ${r.okCount}，连不上 ${r.failCount}（连不上只是提醒你，不会自动切换或停用）` : r.reason); qc.invalidateQueries(); }} className="rounded-full border border-white/25 px-4 py-2 text-[12px] font-bold text-white/80">现在检查服务连通</button>
                  </div>
                  {tradeMsg ? <p className="mt-2 text-[12px] text-white/70">{tradeMsg}</p> : null}
                  <h3 className="mt-4 text-[12px] font-black text-white/60">最近操作记录</h3>
                  <div className="mt-2 space-y-1.5">
                    {(dashboard.data?.recentAudit ?? []).map((a) => <p key={a.id} className="text-[11.5px] text-white/55">{new Date(a.createdAt).toLocaleString()} · {a.operatorType}/{a.actor} · {a.action} · {a.target}</p>)}
                  </div>
                </div>
              </div>
              </div>
              )}
            </div>
          )}

          {(page === "trade" || page === "trade_review") && (
            <div className="adm-orders">
              {/* 「全部订单 · 要处理」两个标签在外壳顶上（AdminShell），这里只放标题 */}
              <PageLead title={page === "trade_review" ? "要处理" : "全部订单"}>{page === "trade_review" ? "等你动手的订单都在这里：确认到账、手动发货。办完一张少一张，空了就是没事。" : "顾客下的每一单都在这里。找某一单：搜订单号、顾客邮箱或商品名。"}</PageLead>
              <OrderFlows key={page} startOpen={page === "trade_review"} />
              <div className="adm-orders-filters">
                <input className="adm-input" aria-label="搜索订单号邮箱商品名" value={tradeSearch} onChange={(e) => setTradeSearch(e.target.value)} placeholder="搜订单号、顾客邮箱、商品名" />
                <div className="adm-prod-tabs" aria-label="下单时间">{([["all", "全部时间"], ["today", "今天"], ["7d", "最近 7 天"], ["30d", "最近 30 天"], ["custom", "自己选"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={tradeDatePreset === value} data-on={tradeDatePreset === value ? "true" : "false"} onClick={() => setTradeDatePreset(value)}>{label}</button>)}</div>
                {tradeDatePreset === "custom" ? <div className="adm-orders-dates">
                  <Field label="从">{(id) => <input id={id} className="adm-input" aria-label="交易开始日期" type="date" value={tradeDateFrom} onChange={(e) => setTradeDateFrom(e.target.value)} />}</Field>
                  <Field label="到">{(id) => <input id={id} className="adm-input" aria-label="交易结束日期" type="date" value={tradeDateTo} onChange={(e) => setTradeDateTo(e.target.value)} />}</Field>
                </div> : null}
                {page === "trade" ? <div className="adm-prod-tabs" aria-label="订单状态">{([["", "全部"], ["已提交", "未付款"], ["已支付", "已付款"], ["已交付", "已发货"], ["已退款", "已退款"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={tradeFilter === value} data-on={tradeFilter === value ? "true" : "false"} onClick={() => setTradeFilter(value)}>{label}</button>)}</div> : null}
              </div>
              <MoreSettings title="更多筛选" defaultOpen={!!(payFilter || fulFilter || emailFilter || emailAnomalyOnly || couponHoldOnly)}>
                <div className="adm-orders-more">
                  <Field label="付款">{(id) => <select id={id} className="adm-input" aria-label="支付状态筛选" value={payFilter} onChange={(e) => setPayFilter(e.target.value)}><option value="">全部</option><option value="待核验">等你确认到账</option><option value="已确认">已确认到账</option><option value="核验异常">付款对不上</option></select>}</Field>
                  <Field label="发货">{(id) => <select id={id} className="adm-input" aria-label="发货状态筛选" value={fulFilter} onChange={(e) => setFulFilter(e.target.value)}><option value="">全部</option><option value="排队">排队</option><option value="执行中">发货中</option><option value="结果未知">不确定发出去没有</option><option value="待人工">等你手动发货</option><option value="失败">发货没成功</option><option value="成功">已发货</option><option value="无任务">没有发货任务</option></select>}</Field>
                  <Field label="邮件">{(id) => <select id={id} className="adm-input" aria-label="邮件状态筛选" value={emailFilter} onChange={(e) => setEmailFilter(e.target.value)}><option value="">全部</option><option value="待发">还没发</option><option value="已发">已发</option><option value="失败">没发出去</option><option value="无">不用发</option></select>}</Field>
                </div>
                <div className="adm-orders-toggles">
                  <label><Toggle checked={emailAnomalyOnly} onChange={setEmailAnomalyOnly} label="只看邮件有问题的" />只看邮件有问题的</label>
                  <label><Toggle checked={couponHoldOnly} onChange={setCouponHoldOnly} label="只看优惠券等审核的" />只看优惠券等审核的</label>
                </div>
              </MoreSettings>
              {page === "trade_review" && pendingTradeRows.length ? <div className="adm-orders-batch" aria-label="批量确认到账">
                <span>{pendingTradeRows.length} 笔付款等你确认到账{selectedVerifyIds.length ? `，选了 ${selectedVerifyIds.length} 笔` : ""}</span>
                <Button kind="outline" size="sm" onClick={() => setSelectedVerifyIds(selectedVerifyIds.length === pendingTradeRows.length ? [] : pendingTradeRows.map((row) => row.id))}>{selectedVerifyIds.length === pendingTradeRows.length ? "全不选" : "全选"}</Button>
                {selectedVerifyIds.length ? <Button kind="primary" size="sm" onClick={openBatchTradeConfirm}>一起确认到账（{selectedVerifyIds.length}）</Button> : null}
              </div> : null}
              {tradeMsg ? <p role="status" className="adm-prod-msg" data-ok="true">{tradeMsg}</p> : null}
              {tradeQ.isLoading ? <Skeleton lines={4} tall /> : visibleTradeRows.length ? <div className="adm-order-list">{visibleTradeRows.map((o) => (
                <OrderCard key={o.id} o={o} act={orderCardActs(o)} selected={selectedVerifyIds.includes(o.id)} onSelect={page === "trade_review" && o.todo === "pay" ? (on) => setSelectedVerifyIds((current) => on ? [...new Set([...current, o.id])] : current.filter((id) => id !== o.id)) : undefined} />
              ))}</div> : tradeFiltered ? <EmptyState text="没有符合筛选的订单。" action={{ label: "清空筛选", onClick: clearTradeFilters }} /> : <EmptyState text={page === "trade_review" ? "没有要处理的订单，一切正常。" : "还没有订单。顾客下单后会出现在这里。"} />}
              <MoreSettings title="一次确认很多笔支付宝到账">
                <p className="adm-orders-hint">从支付宝账单复制，每行一笔：支付宝订单号、空格、金额（元），比如「202610150001 66.00」。凭证和金额都对得上的单子直接确认到账。</p>
                <textarea className="adm-input adm-orders-alipay" aria-label="批量输入支付宝交易凭证" rows={6} value={alipayBatchInput} onChange={(event) => { setAlipayBatchInput(event.target.value); setAlipayBatchLineErrors([]); setAlipayBatchResults([]); }} placeholder={"202610150001 66.00\n202610150002 146"} />
                <div className="adm-pay-actions">
                  <Button kind="outline" size="sm" disabled={alipayBatchRunning || !alipayBatchInput.trim()} onClick={() => void runAlipayBatchVerification()}>{alipayBatchRunning ? "正在核对…" : "核对并确认到账"}</Button>
                  <Button kind="text" size="sm" disabled={alipayBatchRunning || (!alipayBatchInput && alipayBatchResults.length === 0)} onClick={() => { setAlipayBatchInput(""); setAlipayBatchResults([]); setAlipayBatchLineErrors([]); }}>清空</Button>
                </div>
                {alipayBatchLineErrors.length > 0 ? <div role="alert" className="adm-prod-msg" data-ok="false">{alipayBatchLineErrors.map((message) => <p key={message}>{message}</p>)}</div> : null}
                {alipayBatchResults.length > 0 ? <div aria-live="polite" className="adm-orders-alipay-res">
                  <p>确认了 {alipayBatchResults.filter((item) => item.status === "success").length} 笔 · 没找到订单 {alipayBatchResults.filter((item) => item.status === "not_found").length} 笔 · 金额不符 {alipayBatchResults.filter((item) => item.status === "amount_mismatch").length} 笔 · 没成功 {alipayBatchResults.filter((item) => item.status === "failed").length} 笔</p>
                  <ul>{alipayBatchResults.map((item) => <li key={`${item.lineNumber}-${item.input}`}>
                    <span className="adm-fig">第 {item.lineNumber} 行</span>
                    <Badge tone={item.status === "success" ? "ok" : item.status === "amount_mismatch" ? "warn" : "bad"}>{item.status === "success" ? "已确认" : item.status === "not_found" ? "没找到订单" : item.status === "amount_mismatch" ? "金额不符" : "没成功"}</Badge>
                    <span>{item.proof || item.input}{item.orderId ? ` · ${item.orderId}` : ""}{item.amountYuan === null ? "" : ` · ¥${item.amountYuan}`} · {item.message}</span>
                  </li>)}</ul>
                </div> : null}
              </MoreSettings>
              {tradeDetailId ? (<><div className="adm-drawer-back" aria-hidden="true" onClick={() => { setTradeDetailId(""); setOrderActionMsg(""); }} /><div role="dialog" aria-modal="true" aria-label="订单详情" className="adm-drawer"><div className="adm-drawer-head"><div className="min-w-0"><p className="adm-drawer-kicker">订单详情</p><h2 className="adm-fig">{tradeDetailId}</h2></div><Button kind="outline" size="sm" onClick={() => { setTradeDetailId(""); setOrderActionMsg(""); }}>关闭</Button></div>
              {tradeDetailQ.data?.order ? (<div className="mt-3 space-y-3 text-[12px] text-white/75">
                {(() => { const o = tradeDetailQ.data.order!; const tone = (x: string) => (/已交付|已发货|已确认|已完成|成功/.test(x) ? "ok" : /失败|拒绝|已取消|作废|退款/.test(x) ? "bad" : /待|中|未/.test(x) ? "warn" : "plain") as "ok" | "bad" | "warn" | "plain"; return (
                  <section aria-label="订单概要" className="adm-drawer-sum">
                    <div className="adm-drawer-sum-top"><div className="min-w-0"><b>{o.brandName} · {o.specName}</b><span>{o.email} · {new Date(o.createdAt).toLocaleString("zh-CN", { hour12: false })}</span></div><Money fen={Math.round(o.payableYuan * 100)} size="lg" /></div>
                    <div className="adm-drawer-tags"><Badge tone={tone(o.status)}>{o.status}</Badge><Badge tone={tone(o.paymentStatus)}>付款：{o.paymentStatus}</Badge>{o.fulfillmentStatus ? <Badge tone={tone(o.fulfillmentStatus)}>发货：{o.fulfillmentStatus}</Badge> : null}{o.holdStatus ? <Badge tone="warn">{o.holdStatus}</Badge> : null}{o.usdtAmount ? <Badge>≈ {o.usdtAmount} USDT</Badge> : null}{o.voided ? <Badge tone="bad">已作废</Badge> : null}</div>
                  </section>); })()}
                <section aria-label="顾客的付款凭证" className="rounded-[12px] border border-amber-300/25 bg-amber-400/[0.06] p-3">
                  <h3 className="font-black text-amber-100">顾客的付款凭证</h3>
                  <p className="mt-1 break-all font-mono text-[13px] text-white">{tradeDetailQ.data.order.paymentProof || tradeDetailVerifyItem?.paymentProof || "未提交"}</p>
                  <p className="mt-1 text-[10.5px] text-white/45">收款方式：{tradeDetailVerifyItem?.paymentMethod || "—"} · 提交时间：{new Date(tradeDetailQ.data.order.createdAt).toLocaleString()}</p>
                </section>
                <section aria-label="交付信息" className="rounded-[12px] border border-white/10 bg-black/30 p-3"><h3 className="font-black text-white">发给顾客的内容</h3><p className="mt-1 break-all text-white/60">卡密 / 发货内容：{tradeDetailQ.data.order.deliveryCredential ?? "—"}</p></section>
                <section aria-label="顾客填写的信息" className="rounded-[12px] border border-white/10 bg-black/30 p-3"><div className="flex flex-wrap items-center gap-2"><h3 className="font-black text-white">顾客填写的信息</h3><button type="button" onClick={() => openConfirm({ title: "查看顾客填写的敏感信息", detail: `订单 ${tradeDetailId}\n会显示加密保存的信息（如登录信息、Session），查看会写进审计日志。`, actionLabel: "查看", initialReason: "人工办理", run: async (reason) => { const r = await api.adminRevealOrderFields({ orderId: tradeDetailId, reason }); setRevealedFields(r.ok ? { id: tradeDetailId, fields: r.fields, purged: r.purged } : null); setTradeMsg(r.ok ? (r.purged ? "敏感信息已按规则清除（订单完成或超过 7 天）" : "已显示，已记入审计") : r.reason); } })} className="ml-auto rounded-full border px-3 py-1 text-[11px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>查看（会记进操作记录）</button><button type="button" onClick={async () => { const r = await api.adminPollFulfillment({}); setTradeMsg(r.ok ? `已回查上游：完成 ${r.done}，失败 ${r.failed}，等待 ${r.waiting}` : r.reason); qc.invalidateQueries(); }} className="rounded-full border border-white/25 px-3 py-1 text-[11px]">向货源再查一次</button></div>{tradeDetailQ.data.customerFields?.length ? <dl className="mt-2 space-y-1.5" aria-label="顾客填的账号">{tradeDetailQ.data.customerFields.map((f) => <div key={f.key} className="flex items-center gap-2"><dt className="flex-none text-[11px] text-white/50">{f.label}</dt><dd className="min-w-0 flex-1 break-all text-[13px] font-bold text-white">{f.value}</dd><button type="button" onClick={() => { void navigator.clipboard?.writeText(f.value); setTradeMsg(`已复制${f.label}`); }} className="flex-none rounded-full border border-white/25 px-2.5 py-0.5 text-[11px]">复制</button></div>)}</dl> : null}{revealedFields && revealedFields.id === tradeDetailId ? <div className="mt-2 space-y-1">{Object.entries(revealedFields.fields).map(([k, v]) => <div key={k}><p className="text-[10.5px] text-white/40">{k}</p><pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-[8px] bg-black/50 p-2 text-[11px] text-white/80">{v}</pre></div>)}<button type="button" onClick={() => setRevealedFields(null)} className="text-[11px] text-white/50 underline">隐藏</button></div> : <p className="mt-1 text-[11px] text-white/45">敏感信息加密保存，订单完成、退款、取消或超过 7 天后自动清除。</p>}</section>
                <section aria-label="订单操作" className="rounded-[12px] border border-white/10 bg-black/30 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-black text-white">订单操作</h3><p className="mt-1 text-[11px] text-white/45">取消只适用于未支付订单；退款只适用于已支付或已交付订单。</p></div><div className="flex flex-wrap gap-2">{tradeDetailQ.data.order.status === "已提交" && tradeDetailQ.data.order.paymentStatus === "待核验" ? <button type="button" onClick={() => openConfirm({ title: "确认取消订单", detail: `订单号：${tradeDetailId}\n订单金额：¥${tradeDetailQ.data!.order!.payableYuan}\n当前状态：${tradeDetailQ.data!.order!.status} / 支付 ${tradeDetailQ.data!.order!.paymentStatus}\n确认后订单会标记为已取消，不能再确认收款。`, actionLabel: "确认取消订单", requireReason: true, run: async (reason) => { const r = await api.adminCancelOrder({ orderId: tradeDetailId, reason, secondConfirm: true }); const message = r.ok ? `订单 ${tradeDetailId} 已取消` : orderActionError(r.reason); setOrderActionMsg(message); setTradeMsg(message); qc.invalidateQueries({ queryKey: ["admin-detail", tradeDetailId] }); qc.invalidateQueries({ queryKey: ["admin-trade"] }); } })} className="rounded-full border border-red-400/55 px-3 py-1.5 text-[11px] font-bold text-red-200">取消订单</button> : null}{tradeDetailQ.data.order.status === "已支付" || tradeDetailQ.data.order.status === "已交付" ? <button type="button" onClick={() => openConfirm({ title: "确认办理全额退款", detail: `订单 ${tradeDetailId}\n退款金额：¥${tradeDetailQ.data!.order!.payableYuan}\n当前状态：${tradeDetailQ.data!.order!.status}\n此操作将调用退款接口，退款原因必填。`, actionLabel: "确认办理退款", requireReason: true, run: async (reason) => { const r = await api.refundOrder({ orderId: tradeDetailId, reason, secondConfirm: true }); const message = r.ok ? `订单 ${tradeDetailId} 已退款` : orderActionError(r.reason); setOrderActionMsg(message); setTradeMsg(message); qc.invalidateQueries({ queryKey: ["admin-detail", tradeDetailId] }); qc.invalidateQueries({ queryKey: ["admin-trade"] }); qc.invalidateQueries({ queryKey: ["admin-finance"] }); } })} className="rounded-full border border-red-400/55 bg-red-500/10 px-3 py-1.5 text-[11px] font-black text-red-100">办理退款</button> : null}</div></div>{orderActionMsg ? <p aria-live="polite" className={`mt-2 rounded-[10px] px-3 py-2 text-[11.5px] font-semibold ${orderActionMsg.includes("没有") || orderActionMsg.includes("只有") || orderActionMsg.includes("不能") || orderActionMsg.includes("请") ? "bg-red-500/10 text-red-200" : "bg-emerald-500/10 text-emerald-200"}`}>{orderActionMsg}</p> : null}</section>
                {(() => { const od = tradeDetailQ.data.order!; const canAssign = od.agentId == null && !od.voided && (od.status === "已支付" || od.status === "已交付") && od.paymentStatus === "已确认"; const cn = (r: string) => (r.includes(": ") ? r.slice(r.indexOf(": ") + 2) : r); return !featureOn("agents") && od.agentId == null ? null : (<section aria-label="合作伙伴归属" className="rounded-[12px] border border-white/10 bg-black/30 p-3"><h3 className="font-black text-white">合作伙伴归属</h3>{od.agentId != null ? <p className="mt-1 text-white/60">归属合作伙伴：{od.agentName || `#${od.agentId}`}（{od.agentRef}）{od.attributionSource === "manual" ? " · 后台补归属" : od.attributionSource ? ` · 来源 ${od.attributionSource}` : ""}</p> : <p className="mt-1 text-white/60">没有归属合作伙伴（顾客下单时没带上合作伙伴编号）。</p>}
                  {canAssign ? (<div className="mt-2 rounded-[10px] border border-white/10 p-2"><h4 className="text-[12px] font-black text-white">补归属给合作伙伴</h4><p className="mt-1 text-[11px] text-white/45">只能补给已通过的合作伙伴；已经有归属的订单不能改。购物车订单整车一起补。佣金按正常带编号下单的规则算，补完不能撤回。</p>
                    <label className="mt-2 block"><span className="text-[11px] font-bold text-white/55">合作伙伴编号</span><input aria-label="补归属合作伙伴编号" value={assignRef} onChange={(e) => { setAssignRef(e.target.value); setAssignMsg(null); }} placeholder="3 位合作伙伴编号（或合作伙伴 ID）" className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-3 py-2 text-[12.5px] text-white" /></label>
                    <label className="mt-2 block"><span className="text-[11px] font-bold text-white/55">原因（必填）</span><textarea aria-label="补归属原因" value={assignReason} onChange={(e) => { setAssignReason(e.target.value); setAssignMsg(null); }} rows={2} placeholder="例如：顾客在别的浏览器打开合作链接后下单，合作伙伴发来截图核对过" className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-3 py-2 text-[12.5px] text-white" /></label>
                    <button type="button" disabled={assignBusy || !assignRef.trim() || !assignReason.trim()} onClick={async () => {
                      setAssignBusy(true);
                      const p = await api.adminAssignOrderAgent({ orderId: tradeDetailId, agentRef: assignRef.trim(), reason: assignReason.trim(), dryRun: true }).finally(() => setAssignBusy(false));
                      if (!p.ok || !p.agent) { setAssignMsg({ ok: false, text: cn(p.reason) }); return; }
                      const ag = p.agent;
                      const lines = [
                        `订单：${tradeDetailId}${od.cartId ? `（购物车 ${od.cartId}，整车 ${p.items.length} 张一起补）` : ""}`,
                        `订单金额：¥${p.items.reduce((sum, i) => sum + i.payableYuan, 0).toFixed(2)}`,
                        `合作伙伴：${ag.name}（${ag.refCode}）${ag.linkEnabled ? "" : "（这个合作伙伴的推广链接目前是关闭的）"}`,
                        ...p.items.map((i) => `${i.orderId} ${i.specName} ¥${i.payableYuan} → 合作佣金 ¥${i.commissionCny}${i.parentName ? `，上级「${i.parentName}」¥${i.parentCommissionCny}` : ""}${i.accruesNow ? "" : "（风控放行后才记佣金）"}`),
                        `合作佣金合计：¥${p.totalCommissionCny}`,
                        ...(p.skipped.length ? [`不补：${p.skipped.map((x) => `${x.orderId}（${cn(x.why)}）`).join("、")}`] : []),
                        "确认后不能改成别的合作伙伴。",
                      ];
                      openConfirm({ title: "确认补归属给合作伙伴", detail: lines.join("\n"), actionLabel: "确认补归属", requireReason: true, initialReason: assignReason.trim(), run: async (reason) => {
                        const r = await api.adminAssignOrderAgent({ orderId: tradeDetailId, agentRef: assignRef.trim(), reason, dryRun: false });
                        const text = r.ok ? `已补归属给合作伙伴「${r.agent?.name ?? ""}」（${r.agent?.refCode ?? ""}），共 ${r.items.length} 张订单，合作佣金合计 ¥${r.totalCommissionCny}` : cn(r.reason);
                        setAssignMsg({ ok: r.ok, text }); setTradeMsg(text);
                        if (r.ok) { setAssignRef(""); setAssignReason(""); }
                        qc.invalidateQueries({ queryKey: ["admin-detail", tradeDetailId] }); qc.invalidateQueries({ queryKey: ["admin-trade"] }); qc.invalidateQueries({ queryKey: ["admin-finance"] });
                      } });
                    }} className="mt-2 rounded-full px-3 py-1.5 text-[11px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{assignBusy ? "计算中…" : "补归属给合作伙伴"}</button></div>) : null}
                  {assignMsg ? <p aria-live="polite" className={`mt-2 rounded-[10px] px-3 py-2 text-[11.5px] font-semibold ${assignMsg.ok ? "bg-emerald-500/10 text-emerald-200" : "bg-red-500/10 text-red-200"}`}>{assignMsg.text}</p> : null}</section>); })()}
                <div className="rounded-[12px] border border-white/10 bg-black/30 p-3"><h3 className="font-black text-white">顾客的邮箱</h3><p className="mt-1 text-white/60">当前邮箱：{tradeDetailQ.data.order.email} · 邮件状态 {tradeDetailQ.data.order.emailStatus}</p><p className="mt-1 text-[11px] text-white/45">顾客写错邮箱时，核实后在这里改成新邮箱，再点「重发交付邮件」。两步都要写原因，会记进操作记录。</p><label className="mt-2 block"><span className="text-[11px] font-bold text-white/55">新邮箱</span><input aria-label="订单新邮箱" type="email" value={adminNewEmail} onChange={(e) => setAdminNewEmail(e.target.value)} placeholder="输入客服核实后的新邮箱" className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-3 py-2 text-[12.5px] text-white" /></label><div className="mt-2 flex flex-wrap gap-2"><button type="button" onClick={() => openConfirm({ title: "确认修改订单邮箱", detail: `订单 ${tradeDetailId}\n当前邮箱：${tradeDetailQ.data!.order!.email}\n新邮箱：${adminNewEmail.trim() || "（未填）"}\n动作：修改联系邮箱（原因必填，写审计）`, actionLabel: "修改邮箱", run: async (reason) => { const r = await api.adminUpdateOrderEmail({ orderId: tradeDetailId, newEmail: adminNewEmail.trim(), reason, secondConfirm: true }); setTradeMsg(r.ok ? `邮箱已修改 ${tradeDetailId} → ${r.email}` : r.reason); qc.invalidateQueries(); } })} className="rounded-full px-3 py-1.5 text-[11px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>修改邮箱</button><button type="button" onClick={() => openConfirm({ title: "确认手动重发交付邮件", detail: `订单 ${tradeDetailId}\n收件邮箱：${tradeDetailQ.data!.order!.email}\n动作：手动重发交付邮件到当前邮箱（原因必填，写审计）`, actionLabel: "重发交付邮件", run: async (reason) => { const r = await api.adminResendDeliveryEmail({ orderId: tradeDetailId, reason, secondConfirm: true }); setTradeMsg(r.ok ? `交付邮件已重发 ${tradeDetailId} → ${r.email}（日志 #${r.logId} ${r.status}）` : r.reason); qc.invalidateQueries(); } })} className="rounded-full border px-3 py-1.5 text-[11px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>重发交付邮件</button></div></div>
                {tradeDetailQ.data.steps.length ? (<div><h3 className="font-black text-white">自动处理的步骤</h3>{tradeDetailQ.data.steps.map((s) => (<div key={s.id} className="mt-1 rounded-[12px] bg-black/30 p-2 flex flex-wrap gap-2 items-center"><span>第 {s.stepOrder} 步 {s.actionName}</span><span className="px-2 py-0.5 rounded-full bg-white/10">{s.status}</span><span className="text-white/45">第 {s.attemptCount} 次尝试</span>{s.status === "结果未知" ? <span className="text-red-200">先查一下结果再重试</span> : null}{s.externalId ? <span className="w-full break-all text-[11px] text-white/45">上游单号：{s.externalId}</span> : null}{s.lastError ? <span className="w-full break-all text-[11px] text-amber-100/80">{s.lastError}</span> : null}{s.captchaWaiting ? <button type="button" onClick={() => void openGptCaptcha(tradeDetailQ.data!.order!.id)} className="text-[11px] font-black underline" style={{ color: GOLD_HI }}>完成人机验证（现查链接，新窗口打开）</button> : null}
                <button type="button" disabled={s.status === "结果未知"} onClick={() => openConfirm({ title: "重试这一步", detail: `订单 ${tradeDetailId}\n第 ${s.stepOrder} 步 ${s.actionName}\n当前状态：${s.status}\n第 ${s.attemptCount} 次尝试`, actionLabel: "重试这一步", run: async (reason) => { const r = await api.adminIntervene({ orderId: tradeDetailId, stepId: s.id, scope: "fulfillment", action: "retry_step", reason, secondConfirm: true }); setTradeMsg(r.reason); qc.invalidateQueries(); } })} className="rounded-full border px-2 py-1 text-[11px] disabled:opacity-40" style={{ borderColor: GOLD, color: GOLD_HI }}>重试这一步</button>
                <button type="button" onClick={() => openConfirm({ title: "确认查询原单", detail: `订单 ${tradeDetailId}\n第 ${s.stepOrder} 步 ${s.actionName}\n当前状态：${s.status}\n第 ${s.attemptCount} 次尝试`, actionLabel: "查询原单", run: async (reason) => { const r = await api.adminQueryOriginal({ stepId: s.id, reason, secondConfirm: true }); setTradeMsg(`${r.reason} → ${r.stepStatus}`); qc.invalidateQueries(); } })} className="rounded-full border border-white/25 px-2 py-1 text-[11px]">查一下这一步的结果</button>
                <button type="button" onClick={() => openConfirm({ title: "确认重新开始这一步", detail: `订单 ${tradeDetailId}\n第 ${s.stepOrder} 步 ${s.actionName}\n当前状态：${s.status}\n第 ${s.attemptCount} 次尝试`, actionLabel: "重新开始这一步", run: async (reason) => { const r = await api.adminNewOperation({ stepId: s.id, reason, secondConfirm: true }); setTradeMsg(r.reason); qc.invalidateQueries(); } })} className="rounded-full border border-white/25 px-2 py-1 text-[11px]">重新开始这一步</button>
                <button type="button" onClick={() => openConfirm({ title: "确认转人工完成", detail: `订单 ${tradeDetailId}\n第 ${s.stepOrder} 步 ${s.actionName}\n当前状态：${s.status}\n第 ${s.attemptCount} 次尝试`, actionLabel: "转人工完成", run: async (reason) => { const r = await api.adminManualCompleteStep({ stepId: s.id, reason, secondConfirm: true }); setTradeMsg(r.reason); qc.invalidateQueries(); } })} className="rounded-full border border-white/25 px-2 py-1 text-[11px]">我已手动处理好</button>
                </div>))}</div>) : null}
                <div><h3 className="font-black text-white">USDT 到账记录</h3>{tradeDetailQ.data.proofs.length === 0 ? <p className="mt-1 text-white/45">这笔订单没有 USDT 到账记录。</p> : tradeDetailQ.data.proofs.map((p) => <p key={p.id} className="mt-1 break-all">#{p.id} {p.network} {p.txid} · {p.amountUsdt} USDT · 确认 {p.confirmations} · {p.status} · 分项 网络{p.facetNetwork || "—"} 地址{p.facetAddress || "—"} 金额{p.facetAmount || "—"} 确认数{p.facetConfirmations || "—"}</p>)}</div>
                {tradeDetailQ.data.refunds.length ? (<div><h3 className="font-black text-white">退款记录</h3>{tradeDetailQ.data.refunds.map((r) => <p key={r.id} className="mt-1">{r.id} ¥{r.amountYuan} {r.status} {r.reason}</p>)}</div>) : null}
                {tradeDetailQ.data.inventory.length ? (<div><h3 className="font-black text-white">库存记录</h3>{tradeDetailQ.data.inventory.map((i) => <p key={i.id} className="mt-1">{i.kind} Δ{i.delta} {i.credentialRef} {i.note}</p>)}</div>) : null}
                <div><h3 className="font-black text-white">手动处理（要写原因，会记进操作记录）</h3><div className="mt-1 flex flex-wrap gap-2">{(["payment","fulfillment","email","order"] as const).map((sc)=><button key={sc} type="button" onClick={()=>openConfirm({ title: `确认${INTERVENTION_LABEL[sc]}`, detail: `订单 ${tradeDetailId}\n${INTERVENTION_LABEL[sc]}\n只是记一笔你手动做了什么，不会改订单`, actionLabel: INTERVENTION_LABEL[sc], run: async (reason)=>{ const r=await api.adminIntervene({orderId: tradeDetailId, scope: sc, action: "manual_note", reason, secondConfirm: true}); setTradeMsg(r.reason); qc.invalidateQueries(); } })} className="rounded-full border border-white/25 px-3 py-1 text-[11px]">{INTERVENTION_LABEL[sc]}</button>)}</div></div><div><h3 className="font-black text-white">订单经过（全部）</h3>{tradeDetailQ.data.timeline.map((t) => <p key={t.id} className="mt-1 text-white/55">{new Date(t.createdAt).toLocaleString()} · {t.action} · {t.actor}</p>)}</div>
              </div>) : tradeDetailRow && tradeDetailVerifyItem ? (<div className="mt-3 space-y-3 text-[12px] text-white/75">
                <div className="grid grid-cols-2 gap-2 rounded-[12px] border border-white/10 bg-black/30 p-3">
                  <div><p className="text-[10.5px] text-white/40">订单类型</p><p className="mt-0.5 font-black text-white">{tradeDetailRow.kind === "card_apply" ? "开卡" : "卡余额充值"}</p></div>
                  <div><p className="text-[10.5px] text-white/40">应付金额</p><p className="mt-0.5 font-black text-white">¥{tradeDetailRow.payableYuan}</p></div>
                  <div><p className="text-[10.5px] text-white/40">客户邮箱</p><p className="mt-0.5 break-all text-white/75">{tradeDetailRow.email || "—"}</p></div>
                  <div><p className="text-[10.5px] text-white/40">提交时间</p><p className="mt-0.5 text-white/75">{new Date(tradeDetailRow.createdAt).toLocaleString()}</p></div>
                </div>
                <section aria-label="顾客的付款凭证" className="rounded-[12px] border border-amber-300/25 bg-amber-400/[0.06] p-3">
                  <h3 className="font-black text-amber-100">顾客的付款凭证</h3>
                  <p className="mt-1 break-all font-mono text-[13px] text-white">{tradeDetailVerifyItem.paymentProof || tradeDetailVerifyItem.txid || "未提交"}</p>
                  <p className="mt-1 text-[10.5px] text-white/45">收款方式：{tradeDetailVerifyItem.paymentMethod || "—"}{tradeDetailVerifyItem.usdtAmount ? ` · 应付 ${tradeDetailVerifyItem.usdtAmount} USDT` : ""}</p>
                </section>
                {tradeDetailVerifyItem.proofId ? <section aria-label="链上核验记录" className="rounded-[12px] border border-white/10 bg-black/30 p-3"><h3 className="font-black text-white">USDT 到账记录</h3><p className="mt-1 break-all text-white/65">#{tradeDetailVerifyItem.proofId} · {tradeDetailVerifyItem.network || "网络未记录"} · {tradeDetailVerifyItem.txid || "交易号未记录"} · {tradeDetailVerifyItem.amountUsdt || "—"} USDT · {tradeDetailVerifyItem.confirmations} 确认 · {tradeDetailVerifyItem.proofStatus}</p></section> : null}
                <div className="flex flex-wrap gap-2">
                  {tradeDetailRow.paymentStatus === "待核验" ? <><button type="button" onClick={() => openTradeConfirm(tradeDetailRow)} className="rounded-full px-3 py-1.5 text-[11px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>确认收款</button><button type="button" onClick={() => openTradeReject(tradeDetailRow)} className="rounded-full border border-red-400/60 px-3 py-1.5 text-[11px] font-bold text-red-200">驳回凭证</button></> : null}
                </div>
              </div>) : tradeDetailQ.isPending ? <p className="mt-2 text-[12px] text-white/50">加载中…</p> : <p className="mt-2 rounded-[12px] border border-red-400/30 bg-red-500/10 p-3 text-[12px] text-red-200">订单详情加载失败，请刷新后重试。</p>}
              </div></>) : null}
            </div>
          )}

          {/* 风控（后台重整第 7 步，方案页：风控页最上面一个「紧急停止」按钮；人机验证、黑名单都在这页） */}
          {page === "blacklist" && (
            <div className="adm-orders">
              <div className="adm-prod-head"><h1>风控</h1></div>
              <StopCard onOpen={() => setPage("breaker")} />
              <BigOrderCard />
              {isSelfHosted() ? <SelfRulesCard /> : null}
              {isHostedShop() && !isSelfHosted() ? (
                <Panel aria-label="人机验证">
                  <div className="adm-pay-title"><b>人机验证</b>{paySettingsQ.isPending ? null : paySettingsQ.data?.settings?.turnstile_site_key && paySettingsQ.data.settings.turnstile_secret_key_set === "1" ? <Badge tone="ok">开着</Badge> : <Badge tone="warn">还没开</Badge>}</div>
                  <p className="adm-pay-about">{paySettingsQ.data?.settings?.turnstile_site_key && paySettingsQ.data.settings.turnstile_secret_key_set === "1" ? "平台统一管理：顾客下单时自动做一次看不见的验证，机器人下不了单。" : paySettingsQ.isPending ? "正在读取…" : "还没开：请联系平台。"}</p>
                </Panel>
              ) : (
                <Panel aria-label="人机验证">
                  <PanelHead title="人机验证（Turnstile）" />
                  <p className="adm-pay-about">去 Cloudflare 后台（dash.cloudflare.com → Turnstile）申请。两个 Key 都填上后，顾客下单时会自动做无感人机验证，验证不通过的订单会被直接拦下。Secret Key 保存后不再显示，只能替换。</p>
                  {tsSettingsMsg ? <p role="status" aria-live="polite" className="adm-prod-msg" data-ok="true">{tsSettingsMsg}</p> : null}
                  <TurnstileKeys settings={paySettingsQ.data?.settings ?? {}} onMsg={setTsSettingsMsg} onSaved={() => void qc.invalidateQueries({ queryKey: ["admin-paysettings"] })} />
                </Panel>
              )}
              <Panel aria-label="黑名单">
                <PanelHead title="黑名单" aside={`共 ${blacklistQ.data?.items.length ?? 0} 条`} />
                <p className="adm-pay-about">拉黑的邮箱、IP、设备和付款单号下不了单，加上马上生效。</p>
                <div className="adm-bl-add">
                  <Field label="拉黑什么">{(id) => <select id={id} className="adm-input" aria-label="黑名单类型" value={blacklistType} onChange={(e) => { setBlacklistType(e.target.value as BlacklistType); setBlacklistMsg(""); }}><option value="email">邮箱</option><option value="ip">IP</option><option value="device">设备</option><option value="txid">付款单号</option></select>}</Field>
                  <Field label={blacklistType === "email" ? "邮箱" : blacklistType === "ip" ? "IP" : blacklistType === "device" ? "设备码" : "付款单号"}>{(id) => <input id={id} className="adm-input" aria-label="黑名单值" type={blacklistType === "email" ? "email" : "text"} value={blacklistValue} onChange={(e) => { setBlacklistValue(e.target.value); setBlacklistMsg(""); }} placeholder={blacklistType === "email" ? "例如 bad@example.com" : blacklistType === "ip" ? "例如 192.0.2.4" : blacklistType === "device" ? "订单详情里能看到设备码" : "支付宝 / USDT 的单号"} />}</Field>
                  <Field label="原因（选填）">{(id) => <input id={id} className="adm-input" aria-label="黑名单原因" value={blacklistReason} onChange={(e) => setBlacklistReason(e.target.value)} placeholder="比如：刷单、拒付" />}</Field>
                  <Button kind="primary" disabled={blacklistSubmitting} onClick={async () => {
                    const value = blacklistValue.trim();
                    if (!value) { setBlacklistMsg("先填要拉黑的内容"); return; }
                    if (blacklistType === "email" && !EMAIL_PATTERN.test(value)) { setBlacklistMsg("邮箱格式不对"); return; }
                    setBlacklistSubmitting(true);
                    setBlacklistMsg("");
                    try {
                      const result = await securityAdminApi.adminAddBlacklist({ type: blacklistType, value, reason: blacklistReason.trim() });
                      if (!result.ok) { setBlacklistMsg(blacklistFailureMessage(result.reason)); return; }
                      setBlacklistValue("");
                      setBlacklistReason("");
                      setBlacklistMsg("已加入黑名单");
                      await qc.invalidateQueries({ queryKey: ["admin-blacklist"] });
                    } catch (error) {
                      setBlacklistMsg(blacklistRequestFailure(error));
                    } finally {
                      setBlacklistSubmitting(false);
                    }
                  }}>{blacklistSubmitting ? "正在加…" : "加入黑名单"}</Button>
                </div>
                {blacklistMsg ? <p aria-live="polite" className="adm-prod-msg" data-ok={blacklistMsg === "已加入黑名单" || blacklistMsg === "已从黑名单删除" ? "true" : "false"}>{blacklistMsg}</p> : null}
                {blacklistQ.isLoading ? <Skeleton lines={3} /> : null}
                {blacklistQ.isError ? <p role="alert" className="adm-prod-msg">黑名单读不出来，稍后再试。</p> : null}
                {blacklistQ.data && !blacklistQ.data.ok ? <p role="alert" className="adm-prod-msg">{blacklistQ.data.reason || "黑名单读不出来"}</p> : null}
                {(blacklistQ.data?.items ?? []).length ? <ul className="adm-audit-list">{(blacklistQ.data?.items ?? []).map((item) => (
                  <li key={item.id} className="adm-audit-row">
                    <div className="adm-audit-main"><b><Badge>{BLACKLIST_TYPE_LABEL[item.type as BlacklistType] ?? item.type}</Badge> <span className="adm-fig">{item.value}</span></b><span>{item.reason || "没写原因"} · {formatOrderCreatedAt(item.createdAt)} 加的</span></div>
                    <Button kind="danger" size="sm" disabled={blacklistRemovingId === item.id} onClick={() => openConfirm({ title: "移出黑名单", detail: `${BLACKLIST_TYPE_LABEL[item.type as BlacklistType] ?? item.type}：${item.value}\n移出后这个${BLACKLIST_TYPE_LABEL[item.type as BlacklistType] ?? ""}又能下单了。`, actionLabel: "移出", requireReason: false, run: async () => { setBlacklistRemovingId(item.id); setBlacklistMsg(""); try { const result = await securityAdminApi.adminRemoveBlacklist({ id: item.id }); setBlacklistMsg(result.ok ? "已从黑名单删除" : blacklistFailureMessage(result.reason)); if (result.ok) await qc.invalidateQueries({ queryKey: ["admin-blacklist"] }); } catch (error) { setBlacklistMsg(blacklistRequestFailure(error)); } finally { setBlacklistRemovingId(null); } } })}>{blacklistRemovingId === item.id ? "正在移出…" : "移出"}</Button>
                  </li>
                ))}</ul> : !blacklistQ.isLoading && blacklistQ.data?.ok ? <EmptyState text="黑名单是空的。看到有人刷单或拒付，可以在上面把他的邮箱、IP 或设备拉黑。" /> : null}
              </Panel>
            </div>
          )}

          {page === "drills" && (
            <div>
              <h1 className="font-display text-[26px] font-black">故障演练</h1>
              <p className="mt-1 text-[12.5px] text-white/50">一键跑五种故障：超时查原单、重复回调、进程中断补偿、结果未知禁重试、邮件失败重试。演练用 DEMO- 内部订单，不上前台商品。</p>
              {drillMsg ? <p className="mt-2 text-[12px]" style={{ color: GOLD_HI }}>{drillMsg}</p> : null}
              <button type="button" onClick={async () => { const r = await api.adminRunDrills({}); setDrillMsg(r.ok ? `演练完成：${r.results.filter((x) => x.passed).length}/${r.results.length} 通过 — ` + r.results.map((x) => `${x.name}:${x.passed ? "PASS" : "FAIL"}`).join(" · ") + (r.guard ? ` ｜ 库存守卫：可售规格数量${r.guard.sellableUnchanged ? "未变化" : "有变化！"}（演练规格 #${r.guard.drillSpecId} ${r.guard.drillQtyBefore}→${r.guard.drillQtyAfter}，已清理台账 ${r.guard.drillLedgerRowsRemoved} 行）` : "") : r.reason); qc.invalidateQueries({ queryKey: ["admin-drills"] }); }} className="mt-3 rounded-full px-5 py-2.5 text-[13px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>一键运行故障演练</button>
              <div className="mt-4 space-y-2">{(drillsQ.data?.reports ?? []).map((r) => (<div key={r.id} className="rounded-[14px] border border-white/10 bg-white/[0.04] p-3 text-[12px] text-white/75"><span className="font-black text-white">{r.name}</span> <span style={{ color: r.passed ? "#7ee2a0" : "#ff9d9d" }}>{r.passed ? "PASS" : "FAIL"}</span><p className="mt-1">期望：{r.expected}</p><p>实际：{r.actual}</p><p className="text-white/40">{new Date(r.createdAt).toLocaleString()} · {r.id}</p></div>))}</div>
            </div>
          )}

          {/* 全后台共用的确认框（第 7 步换成后台组件的样子，话说给店主听；退款、驳回这类按钮是红的） */}
          {confirmBox ? (
            <div className="adm-dialog-back" onClick={() => { setConfirmBox(null); setConfirmReason(""); setConfirmErr(""); }}>
              <div role="dialog" aria-modal="true" aria-label={confirmBox.title} className="adm-dialog adm-confirm" onClick={(e) => e.stopPropagation()}>
                <h2>{confirmBox.title}</h2>
                <div className="adm-dialog-body">{confirmBox.detail}</div>
                {confirmBox.proofOrderId ? <div className="adm-confirm-proof">{([["network", "实际网络"], ["address", "到账地址"], ["amount", "实收 USDT"], ["conf", "确认数"]] as const).map(([field, label]) => <Field key={field} label={label}>{(id) => <input id={id} className="adm-input" aria-label={label} inputMode={field === "amount" || field === "conf" ? "decimal" : undefined} value={proofInputs[confirmBox.proofOrderId!]?.[field] ?? ""} onChange={(e) => setProofInputs((current) => ({ ...current, [confirmBox.proofOrderId!]: { ...(current[confirmBox.proofOrderId!] ?? { network: "", address: "", amount: "", conf: "" }), [field]: e.target.value } }))} />}</Field>)}</div> : null}
                <Field label={confirmBox.requireReason ? "为什么这么做（必填，会记进操作记录）" : "备注（选填）"}>{(id) => <textarea id={id} className="adm-input" aria-label="确认原因" value={confirmReason} onChange={(e) => { setConfirmReason(e.target.value); setConfirmErr(""); }} rows={3} placeholder={confirmBox.requireReason ? "写一句就行，比如：核对过了，没问题" : ""} />}</Field>
                {confirmErr ? <p role="alert" className="adm-prod-msg">{confirmErr}</p> : null}
                <p className="adm-field-hint">点「取消」什么都不会改。</p>
                <div className="adm-dialog-actions">
                  <Button kind="outline" onClick={() => { setConfirmBox(null); setConfirmReason(""); setConfirmErr(""); }}>取消</Button>
                  <Button kind={/退款|驳回|作废|取消|删除|清空|清理|停止|拉黑/.test(confirmBox.actionLabel) ? "danger" : "primary"} disabled={confirmBox.requireReason && !confirmReason.trim()} onClick={async () => { if (confirmBox.requireReason && !confirmReason.trim()) { setConfirmErr("要写一句原因才能继续"); return; } const run = confirmBox.run; const reason = confirmReason.trim(); const proof = confirmBox.proofOrderId ? proofInputs[confirmBox.proofOrderId] : undefined; setConfirmBox(null); setConfirmReason(""); await run(reason, proof); }}>{confirmBox.actionLabel}</Button>
                </div>
              </div>
            </div>
          ) : null}
          {page === "paylib" && !legacyPay && <PayCardsPage onGo={(p) => setPage(p)} onOpenLegacy={() => setLegacyPay(true)} />}
          {page === "paylib" && legacyPay && (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div><h1 className="font-display text-[26px] font-black">全部收款方式</h1><p className="mt-1 text-[12.5px] text-white/50">常用收款渠道在这里设置一次，商品里直接打勾选用。<button type="button" onClick={() => setLegacyPay(false)} className="ml-2 underline" data-tip="每种收款方式一张卡片：开关和设置">回到收款卡片</button></p></div>
                <button type="button" onClick={() => { resetPaymentForm(); setPaymentLibraryMsg(""); setPaymentModalOpen(true); }} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>新建收款方式</button>
              </div>
              <section aria-labelledby="blockchain-mode-title" className={`mt-4 rounded-[20px] border p-4 transition-colors ${blockchainModeQ.data?.ok && blockchainModeQ.data.enabled ? "border-emerald-400/45 bg-emerald-500/10" : "border-white/10 bg-white/[0.04]"}`}>
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 id="blockchain-mode-title" className="font-display text-[15px] font-black text-white">区块链模式</h2>
                      {blockchainModeQ.data?.ok && blockchainModeQ.data.enabled ? <span className="rounded-full bg-emerald-400 px-2.5 py-1 text-[10.5px] font-black text-emerald-950">已开启</span> : null}
                    </div>
                    <p className="mt-1.5 max-w-2xl text-[12px] leading-relaxed text-white/60">开启后仅保留 USDT 支付，其他支付方式暂停；巡查加速到 10 分钟一次。适合夜间休息时使用。</p>
                    {blockchainModeQ.isPending ? <p className="mt-2 text-[11.5px] text-white/40">正在读取当前状态…</p> : null}
                    {blockchainModeQ.isError || blockchainModeQ.data?.ok === false ? <p className="mt-2 text-[11.5px] font-semibold text-red-200">{blockchainModeQ.data?.reason || "状态加载失败，请刷新后重试"}</p> : null}
                    {blockchainModeMessage ? <p aria-live="polite" className={`mt-2 text-[11.5px] font-semibold ${blockchainModeMessage.includes("失败") ? "text-red-200" : "text-emerald-200"}`}>{blockchainModeMessage}</p> : null}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={blockchainModeQ.data?.ok ? blockchainModeQ.data.enabled : false}
                    aria-label={`区块链模式，当前${blockchainModeQ.data?.enabled ? "已开启" : "已关闭"}`}
                    disabled={blockchainModeQ.isPending || blockchainModeMut.isPending || !blockchainModeQ.data?.ok}
                    onClick={() => {
                      const nextEnabled = !blockchainModeQ.data?.enabled;
                      setBlockchainModeMessage("");
                      openConfirm({
                        title: nextEnabled ? "确定开启区块链模式？将暂停除 USDT 外的所有支付方式。" : "确定关闭区块链模式？将恢复之前的支付方式配置。",
                        detail: nextEnabled ? "确认后平台只保留 USDT 支付，巡查频率调整为每 10 分钟一次。" : "确认后恢复开启区块链模式前的支付方式配置，巡查恢复原频率。",
                        actionLabel: nextEnabled ? "确认开启" : "确认关闭",
                        requireReason: false,
                        run: async () => { blockchainModeMut.mutate(nextEnabled); },
                      });
                    }}
                    className={`relative mt-0.5 h-8 w-14 flex-none rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${blockchainModeQ.data?.ok && blockchainModeQ.data.enabled ? "border-emerald-300 bg-emerald-500" : "border-white/20 bg-white/10"}`}
                  >
                    <span aria-hidden="true" className={`absolute top-[3px] h-6 w-6 rounded-full bg-white shadow-sm transition-transform ${blockchainModeQ.data?.ok && blockchainModeQ.data.enabled ? "translate-x-[26px]" : "translate-x-[3px]"}`} />
                  </button>
                </div>
              </section>
              {paymentLibraryMsg ? <p className="mt-3 rounded-[14px] border border-white/10 bg-white/[0.04] p-3 text-[12.5px] text-white/75">{paymentLibraryMsg}</p> : null}
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                {(paymentMethodsQ.data?.methods ?? []).map((method) => (
                  <div key={method.id} className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
                    <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><p className="font-display text-[15px] font-black">{method.name}</p><div className="mt-2 flex flex-wrap gap-2"><span className="rounded-full border px-2.5 py-1 text-[10.5px] font-black" style={{ borderColor: "rgba(201,162,39,0.45)", color: GOLD_HI }}>{PAYMENT_TYPE_LABEL[method.methodKey] ?? "其他"}</span><span className={`rounded-full px-2.5 py-1 text-[10.5px] font-black ${method.isActive ? "bg-emerald-500/15 text-emerald-200" : "bg-white/10 text-white/45"}`}>{method.isActive ? "启用中" : "已停用"}</span></div>{method.description ? <p className="mt-2 text-[12px] leading-relaxed text-white/55">{method.description}</p> : null}</div></div>
                    <div className="mt-4 flex gap-2"><button type="button" onClick={() => editPaymentMethod(method)} className="rounded-full border px-4 py-2 text-[12px] font-black" style={{ borderColor: GOLD, color: GOLD_HI }}>编辑</button><button type="button" onClick={() => openConfirm({ title: "删除收款方式", detail: `确认删除「${method.name}」？正在被商品使用时不会删除。`, actionLabel: "确认删除", requireReason: false, run: async () => { const r = await paymentAdminApi.adminDeletePaymentMethod({ id: method.id }); setPaymentLibraryMsg(r.ok ? "收款方式已删除" : r.reason); qc.invalidateQueries({ queryKey: ["admin-payment-methods"] }); } })} className="rounded-full border border-red-400/45 px-4 py-2 text-[12px] font-bold text-red-300">删除</button></div>
                  </div>
                ))}
              </div>
              {paymentMethodsQ.isLoading ? <p className="mt-4 text-[12px] text-white/45">正在读取收款方式…</p> : null}
              {!paymentMethodsQ.isLoading && (paymentMethodsQ.data?.methods ?? []).length === 0 ? <div className="mt-4 rounded-[18px] border border-dashed border-white/15 p-6 text-center"><p className="text-[13px] font-bold text-white/70">还没有收款方式</p><p className="mt-1 text-[12px] text-white/45">先创建一个，商品编辑时就能直接选择。</p></div> : null}
            </div>
          )}

          {page === "fulllib" && (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div><h1 className="font-display text-[26px] font-black">发货方式</h1><p className="mt-1 text-[12.5px] text-white/50">把人工发货和自动发货方案集中设置，商品里按需打勾。</p></div>
                <button type="button" onClick={() => { resetFulfillmentForm(); setFulfillmentLibraryMsg(""); setFulfillmentModalOpen(true); }} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>新建发货方式</button>
              </div>
              {fulfillmentLibraryMsg ? <p className="mt-3 rounded-[14px] border border-white/10 bg-white/[0.04] p-3 text-[12.5px] text-white/75">{fulfillmentLibraryMsg}</p> : null}
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                {(fulfillmentMethodsQ.data?.methods ?? []).map((method) => {
                  const serviceName = (instancesQ.data?.instances ?? []).find((item) => item.key === method.boundInstanceKey)?.name;
                  return <div key={method.id} className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4"><div className="flex items-start gap-3"><div className="min-w-0 flex-1"><p className="font-display text-[15px] font-black">{method.name}</p><div className="mt-2 flex flex-wrap gap-2"><span className="rounded-full border border-white/15 px-2.5 py-1 text-[10.5px] font-bold text-white/70">{method.priceDeltaYuan > 0 ? `加价 ¥${method.priceDeltaYuan}` : "不加价"}</span><span className={`rounded-full px-2.5 py-1 text-[10.5px] font-black ${method.isActive ? "bg-emerald-500/15 text-emerald-200" : "bg-white/10 text-white/45"}`}>{method.isActive ? "启用中" : "已停用"}</span></div><p className="mt-2 text-[12px] text-white/55">{method.boundInstanceKey ? `自动处理：${serviceName ?? "已选服务"}` : "人工处理"}</p>{method.description ? <p className="mt-1 text-[12px] leading-relaxed text-white/45">{method.description}</p> : null}</div></div><div className="mt-4 flex gap-2"><button type="button" onClick={() => editFulfillmentMethod(method)} className="rounded-full border px-4 py-2 text-[12px] font-black" style={{ borderColor: GOLD, color: GOLD_HI }}>编辑</button><button type="button" onClick={() => openConfirm({ title: "删除发货方式", detail: `确认删除「${method.name}」？正在被商品使用时不会删除。`, actionLabel: "确认删除", requireReason: false, run: async () => { const r = await paymentAdminApi.adminDeleteFulfillmentMethod({ id: method.id }); setFulfillmentLibraryMsg(r.ok ? "发货方式已删除" : r.reason); qc.invalidateQueries({ queryKey: ["admin-fulfillment-methods"] }); } })} className="rounded-full border border-red-400/45 px-4 py-2 text-[12px] font-bold text-red-300">删除</button></div></div>;
                })}
              </div>
              {fulfillmentMethodsQ.isLoading ? <p className="mt-4 text-[12px] text-white/45">正在读取发货方式…</p> : null}
              {!fulfillmentMethodsQ.isLoading && (fulfillmentMethodsQ.data?.methods ?? []).length === 0 ? <div className="mt-4 rounded-[18px] border border-dashed border-white/15 p-6 text-center"><p className="text-[13px] font-bold text-white/70">还没有发货方式</p><p className="mt-1 text-[12px] text-white/45">先创建一个，商品编辑时就能直接选择。</p></div> : null}
            </div>
          )}

          {paymentModalOpen ? (
            <div role="dialog" aria-modal="true" aria-label={paymentForm.id ? "编辑收款方式" : "新建收款方式"} className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"><div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[20px] border p-5" style={{ borderColor: "var(--adm-border-strong)", background: "var(--adm-card-solid)" }}><h2 className="font-display text-[18px] font-black">{paymentForm.id ? "编辑收款方式" : "新建收款方式"}</h2><div className="mt-4 space-y-3">
              <label className="block"><span className="text-[11px] font-bold text-white/55">名称</span><input aria-label="收款方式名称" value={paymentForm.name} onChange={(e) => setPaymentForm({ ...paymentForm, name: e.target.value })} placeholder="例如 支付宝收款" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
              <label className="block"><span className="text-[11px] font-bold text-white/55">类型</span><select aria-label="收款方式类型" value={paymentForm.methodKey} onChange={(e) => setPaymentForm({ ...paymentForm, methodKey: e.target.value, boundInstanceKey: "" })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="alipay">支付宝收款码（顾客上传凭证）</option><option value="wechat">微信收款码 / 经营码（顾客填交易单号，你核对后确认）</option><option value="usdt">USDT</option>{Object.entries(GATEWAY_METHODS).map(([k, g]) => <option key={k} value={k}>{g.label}</option>)}<option value="thirdparty">第三方接口（旧）</option></select></label>{GATEWAY_METHODS[paymentForm.methodKey] ? <label className="block"><span className="text-[11px] font-bold text-white/55">用哪个支付实例</span><select aria-label="支付网关实例" value={paymentForm.boundInstanceKey} onChange={(e) => setPaymentForm({ ...paymentForm, boundInstanceKey: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="">默认（第一个启用的同类实例，没有就用服务器环境变量）</option>{(instancesQ.data?.instances ?? []).filter((i) => i.type === GATEWAY_METHODS[paymentForm.methodKey]!.type).map((i) => <option key={i.key} value={i.key}>{i.name}{i.enabled && i.mode === "live" ? "" : "（未启用）"}</option>)}</select><span className="mt-1 block text-[11px] text-white/45">顾客付款后网关自动回调确认，不用上传凭证。手续费率在实例的高级设置里填 fee_rate。</span></label> : null}
              <label className="block"><span className="text-[11px] font-bold text-white/55">说明（可不填）</span><input aria-label="收款方式说明" value={paymentForm.description} onChange={(e) => setPaymentForm({ ...paymentForm, description: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
              {paymentForm.methodKey === "alipay" || paymentForm.methodKey === "wechat" ? <><label className="block"><span className="text-[11px] font-bold text-white/55">收款人</span><input aria-label={paymentForm.methodKey === "wechat" ? "微信收款人" : "支付宝收款人"} value={paymentForm.receiver} onChange={(e) => setPaymentForm({ ...paymentForm, receiver: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label><div><span className="text-[11px] font-bold text-white/55">收款码</span><div className="mt-1 flex flex-col gap-2 sm:flex-row"><input ref={paymentQrFileRef} aria-label={paymentForm.methodKey === "wechat" ? "选择微信收款码" : "选择支付宝收款码"} type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setPaymentQrFile(e.target.files?.[0] ?? null)} className="min-w-0 flex-1 rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[12px] text-white file:mr-3 file:rounded-full file:border-0 file:bg-white/10 file:px-3 file:py-1 file:text-white" /><button type="button" onClick={uploadPaymentQr} className="rounded-full border px-4 py-2 text-[12px] font-black" style={{ borderColor: GOLD, color: GOLD_HI }}>上传收款码</button></div>{paymentLibraryMsg ? <p className="mt-2 text-[12px] font-bold text-white/70">{paymentLibraryMsg}</p> : null}{paymentForm.qrUrl ? <img src={paymentForm.qrUrl} alt="收款码预览" className="mt-3 h-36 w-36 rounded-[12px] border border-white/10 bg-white object-contain p-2" /> : null}{paymentForm.methodKey === "wechat" ? <p className="mt-2 text-[11px] leading-relaxed text-white/50">用微信「收款码 › 经营码」保存的图片上传。顾客付款后要填微信账单里的「交易单号」，你在订单里核对到账再点确认收款。</p> : null}</div>{paymentForm.methodKey === "alipay" ? <label className="block"><span className="text-[11px] font-bold text-white/55">付款链接（可不填）</span><input aria-label="支付宝付款链接" value={paymentForm.payUrl} onChange={(e) => setPaymentForm({ ...paymentForm, payUrl: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label> : null}</> : null}
              {paymentForm.methodKey === "usdt" ? <><label className="block"><span className="text-[11px] font-bold text-white/55">收款地址</span><input aria-label="USDT收款地址" value={paymentForm.address} onChange={(e) => setPaymentForm({ ...paymentForm, address: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label><label className="block"><span className="text-[11px] font-bold text-white/55">网络</span><select aria-label="USDT网络" value={paymentForm.networkChoice} onChange={(e) => setPaymentForm({ ...paymentForm, networkChoice: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white">{NETWORK_OPTIONS.map((network) => <option key={network} value={network}>{network}</option>)}<option value="custom">自定义</option></select></label>{paymentForm.networkChoice === "custom" ? <label className="block"><span className="text-[11px] font-bold text-white/55">自定义网络</span><input aria-label="自定义USDT网络" value={paymentForm.customNetwork} onChange={(e) => setPaymentForm({ ...paymentForm, customNetwork: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label> : null}</> : null}
              {paymentForm.methodKey === "thirdparty" ? <><label className="block"><span className="text-[11px] font-bold text-white/55">自动处理</span><select aria-label="收款自动处理方式" value={paymentForm.boundInstanceKey ? "auto" : "manual"} onChange={(e) => setPaymentForm({ ...paymentForm, boundInstanceKey: e.target.value === "manual" ? "" : (instancesQ.data?.instances?.[0]?.key ?? "") })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="manual">人工处理</option><option value="auto">自动核销（选服务）</option></select></label>{paymentForm.boundInstanceKey ? <label className="block"><span className="text-[11px] font-bold text-white/55">选择服务</span><select aria-label="收款自动核销服务" value={paymentForm.boundInstanceKey} onChange={(e) => setPaymentForm({ ...paymentForm, boundInstanceKey: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white">{(instancesQ.data?.instances ?? []).map((service) => <option key={service.key} value={service.key}>{service.name}</option>)}</select></label> : null}</> : null}
              <label className="flex items-center gap-2 text-[12px] font-black text-white/75"><input type="checkbox" aria-label="启用收款方式" checked={paymentForm.isActive === 1} onChange={(e) => setPaymentForm({ ...paymentForm, isActive: e.target.checked ? 1 : 0 })} /> {paymentForm.isActive ? "启用中" : "已停用"}</label>
            </div><div className="mt-5 flex gap-2"><button type="button" disabled={!paymentForm.name.trim() || savePaymentMethodMut.isPending || (paymentForm.methodKey === "usdt" && paymentForm.networkChoice === "custom" && !paymentForm.customNetwork.trim())} onClick={() => savePaymentMethodMut.mutate()} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存</button><button type="button" onClick={() => { setPaymentModalOpen(false); resetPaymentForm(); }} className="rounded-full border border-white/25 px-5 py-2.5 text-[13px] font-bold text-white/70">取消</button></div></div></div>
          ) : null}

          {fulfillmentModalOpen ? (
            <div role="dialog" aria-modal="true" aria-label={fulfillmentForm.id ? "编辑发货方式" : "新建发货方式"} className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"><div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[20px] border p-5" style={{ borderColor: "var(--adm-border-strong)", background: "var(--adm-card-solid)" }}><h2 className="font-display text-[18px] font-black">{fulfillmentForm.id ? "编辑发货方式" : "新建发货方式"}</h2><div className="mt-4 space-y-3"><label className="block"><span className="text-[11px] font-bold text-white/55">名称</span><input aria-label="发货方式名称" value={fulfillmentForm.name} onChange={(e) => setFulfillmentForm({ ...fulfillmentForm, name: e.target.value })} placeholder="例如 自动发卡" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label><label className="block"><span className="text-[11px] font-bold text-white/55">说明（可不填）</span><input aria-label="发货方式说明" value={fulfillmentForm.description} onChange={(e) => setFulfillmentForm({ ...fulfillmentForm, description: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label><label className="block"><span className="text-[11px] font-bold text-white/55">加价（元）</span><input aria-label="发货方式加价" type="number" value={fulfillmentForm.priceDeltaYuan} onChange={(e) => setFulfillmentForm({ ...fulfillmentForm, priceDeltaYuan: Number(e.target.value) })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label><label className="block"><span className="text-[11px] font-bold text-white/55">付款后怎么发货</span><select aria-label="发货自动处理方式" value={fulfillmentForm.flowId ? "flow" : fulfillmentForm.boundInstanceKey ? "auto" : "manual"} onChange={(e) => { const v = e.target.value; setFulfillmentForm({ ...fulfillmentForm, boundInstanceKey: v === "auto" ? (instancesQ.data?.instances?.find((i) => adaptersQ.data?.adapters.some((a) => a.type === i.type && a.fulfillmentActions.length > 0))?.key ?? "") : "", flowId: v === "flow" ? (flowsQ.data?.flows?.[0]?.id ?? null) : null }); }} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="manual">进人工队列</option><option value="auto">调用一个接口实例</option><option value="flow">按流程（多步）</option></select></label>{!fulfillmentForm.flowId && fulfillmentForm.boundInstanceKey ? <label className="block"><span className="text-[11px] font-bold text-white/55">接口实例</span><select aria-label="发货自动处理服务" value={fulfillmentForm.boundInstanceKey} onChange={(e) => setFulfillmentForm({ ...fulfillmentForm, boundInstanceKey: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white">{(instancesQ.data?.instances ?? []).map((service) => <option key={service.key} value={service.key}>{service.name}（{adapterLabel(service.type)}{service.mode === "live" ? "" : "·模拟"}）</option>)}</select><span className="mt-1 block text-[11px] text-white/45">{(() => { const inst = instancesQ.data?.instances?.find((i) => i.key === fulfillmentForm.boundInstanceKey); const ad = adaptersQ.data?.adapters.find((a) => a.type === inst?.type); return ad?.fulfillmentActions[0] ? `动作：${ad.fulfillmentActions[0].label}。${ad.fulfillmentActions[0].description}` : "这个实例没有自动发货动作，付款后会进人工队列。"; })()}</span></label> : null}{fulfillmentForm.flowId ? <label className="block"><span className="text-[11px] font-bold text-white/55">流程</span><select aria-label="发货流程" value={fulfillmentForm.flowId} onChange={(e) => setFulfillmentForm({ ...fulfillmentForm, flowId: Number(e.target.value) })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white">{(flowsQ.data?.flows ?? []).map((f) => <option key={f.id} value={f.id}>{f.name}{f.enabled ? "" : "（已停用）"}</option>)}</select><span className="mt-1 block text-[11px] text-white/45">流程在「发货流程」页编辑。</span></label> : null}
<div className="rounded-[12px] border border-white/10 p-3"><div className="flex items-center justify-between"><span className="text-[11px] font-bold text-white/55">顾客下单时要填的信息</span><button type="button" onClick={() => setFulfillmentForm({ ...fulfillmentForm, fields: [...fulfillmentForm.fields, { key: "", label: "", placeholder: "", required: true, secret: false, multiline: false }] })} className="rounded-full border px-3 py-1 text-[11px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>+ 加一项</button></div>{fulfillmentForm.fields.length === 0 ? <p className="mt-2 text-[11px] text-white/40">不需要顾客填写。绑定接口时，保存后会自动带上接口需要的字段。</p> : null}{fulfillmentForm.fields.map((f, i) => { const upd = (patch: Partial<FieldRow>) => setFulfillmentForm({ ...fulfillmentForm, fields: fulfillmentForm.fields.map((x, j) => j === i ? { ...x, ...patch } : x) }); return <div key={i} className="mt-2 grid grid-cols-2 gap-2 border-t border-white/5 pt-2"><input aria-label={`字段${i + 1}编号`} value={f.key} onChange={(e) => upd({ key: e.target.value })} placeholder="编号，如 account" className="rounded-[10px] border border-white/15 bg-black/40 px-2 py-1.5 text-[12px] text-white" /><input aria-label={`字段${i + 1}名称`} value={f.label} onChange={(e) => upd({ label: e.target.value })} placeholder="顾客看到的名称" className="rounded-[10px] border border-white/15 bg-black/40 px-2 py-1.5 text-[12px] text-white" /><input aria-label={`字段${i + 1}提示`} value={f.placeholder} onChange={(e) => upd({ placeholder: e.target.value })} placeholder="填写提示（可不填）" className="col-span-2 rounded-[10px] border border-white/15 bg-black/40 px-2 py-1.5 text-[12px] text-white" /><div className="col-span-2 flex flex-wrap items-center gap-3 text-[11px] text-white/70"><label className="flex items-center gap-1"><input type="checkbox" checked={f.required} onChange={(e) => upd({ required: e.target.checked })} />必填</label><label className="flex items-center gap-1"><input type="checkbox" checked={f.secret} onChange={(e) => upd({ secret: e.target.checked })} />敏感（加密保存，发货后清除）</label><label className="flex items-center gap-1"><input type="checkbox" checked={f.multiline} onChange={(e) => upd({ multiline: e.target.checked })} />多行</label><button type="button" onClick={() => setFulfillmentForm({ ...fulfillmentForm, fields: fulfillmentForm.fields.filter((_, j) => j !== i) })} className="ml-auto text-red-300">删除</button></div></div>; })}</div><label className="block"><span className="text-[11px] font-bold text-white/55">需要的能力</span><select aria-label="发货需要的能力" value={fulfillmentForm.requiredCapability} onChange={(e) => setFulfillmentForm({ ...fulfillmentForm, requiredCapability: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="">没有特别要求</option>{CAPS.map((cap) => <option key={cap} value={cap}>{CAP_LABEL[cap]}</option>)}</select></label><label className="flex items-center gap-2 text-[12px] font-black text-white/75"><input type="checkbox" aria-label="启用发货方式" checked={fulfillmentForm.isActive === 1} onChange={(e) => setFulfillmentForm({ ...fulfillmentForm, isActive: e.target.checked ? 1 : 0 })} /> {fulfillmentForm.isActive ? "启用中" : "已停用"}</label></div><div className="mt-5 flex gap-2"><button type="button" disabled={!fulfillmentForm.name.trim() || saveFulfillmentMethodMut.isPending} onClick={() => saveFulfillmentMethodMut.mutate()} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存</button><button type="button" onClick={() => { setFulfillmentModalOpen(false); resetFulfillmentForm(); }} className="rounded-full border border-white/25 px-5 py-2.5 text-[13px] font-bold text-white/70">取消</button></div></div></div>
          ) : null}

          {settlementMethodModalOpen ? (
            <div role="dialog" aria-modal="true" aria-label={settlementMethodForm.id ? "编辑结算方式" : "新建结算方式"} className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"><div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[20px] border p-5" style={{ borderColor: "var(--adm-border-strong)", background: "var(--adm-card-solid)" }}><h2 className="font-display text-[18px] font-black">{settlementMethodForm.id ? "编辑结算方式" : "新建结算方式"}</h2><div className="mt-4 space-y-3">
              <label className="block"><span className="text-[11px] font-bold text-white/55">名称（必填）</span><input aria-label="结算方式名称" value={settlementMethodForm.name} onChange={(e) => setSettlementMethodForm({ ...settlementMethodForm, name: e.target.value })} placeholder="例如 银行卡转账" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
              <label className="block"><span className="text-[11px] font-bold text-white/55">说明（可不填）</span><input aria-label="结算方式说明" value={settlementMethodForm.description} onChange={(e) => setSettlementMethodForm({ ...settlementMethodForm, description: e.target.value })} placeholder="例如 每周二统一打款" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
              <label className="block"><span className="text-[11px] font-bold text-white/55">排序（数字，小在前）</span><input aria-label="结算方式排序" type="number" value={settlementMethodForm.sortOrder} onChange={(e) => setSettlementMethodForm({ ...settlementMethodForm, sortOrder: Number(e.target.value) })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
              <label className="flex items-center gap-2 text-[12px] font-black text-white/75"><input type="checkbox" aria-label="启用结算方式" checked={settlementMethodForm.isActive === 1} onChange={(e) => setSettlementMethodForm({ ...settlementMethodForm, isActive: e.target.checked ? 1 : 0 })} /> {settlementMethodForm.isActive ? "启用中" : "已停用"}</label>
            </div><div className="mt-5 flex gap-2"><button type="button" disabled={!settlementMethodForm.name.trim() || saveSettlementMethodMut.isPending} onClick={() => saveSettlementMethodMut.mutate()} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{saveSettlementMethodMut.isPending ? "保存中…" : "保存"}</button><button type="button" onClick={() => { setSettlementMethodModalOpen(false); resetSettlementMethodForm(); }} className="rounded-full border border-white/25 px-5 py-2.5 text-[13px] font-bold text-white/70">取消</button></div></div></div>
          ) : null}

          {wholesalerModalOpen ? (
            <div role="dialog" aria-modal="true" aria-label={wholesalerForm.id ? "编辑批发商" : "新建批发商"} className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"><div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[20px] border p-5" style={{ borderColor: "var(--adm-border-strong)", background: "var(--adm-card-solid)" }}><h2 className="font-display text-[18px] font-black">{wholesalerForm.id ? "编辑批发商" : "新建批发商"}</h2><div className="mt-4 space-y-3">
              <label className="block"><span className="text-[11px] font-bold text-white/55">名称（必填）</span><input aria-label="批发商名称" value={wholesalerForm.name} onChange={(e) => setWholesalerForm({ ...wholesalerForm, name: e.target.value })} placeholder="例如 某某科技" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
              <label className="block"><span className="text-[11px] font-bold text-white/55">联系方式</span><input aria-label="批发商联系方式" value={wholesalerForm.contact} onChange={(e) => setWholesalerForm({ ...wholesalerForm, contact: e.target.value })} placeholder="微信 / QQ / 邮箱" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
              <label className="block"><span className="text-[11px] font-bold text-white/55">折扣（%，如 98 表示 98 折）</span><input aria-label="批发商折扣" type="number" step="1" min="1" max="100" value={wholesalerForm.discountPct} onChange={(e) => setWholesalerForm({ ...wholesalerForm, discountPct: Number(e.target.value) })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
              <label className="block"><span className="text-[11px] font-bold text-white/55">限流（每分钟最多下单几次，查询不限）</span><input aria-label="批发商限流" type="number" value={wholesalerForm.rateLimitPerMin} onChange={(e) => setWholesalerForm({ ...wholesalerForm, rateLimitPerMin: Number(e.target.value) })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
            </div><div className="mt-5 flex gap-2"><button type="button" disabled={!wholesalerForm.name.trim() || saveWholesalerMut.isPending} onClick={() => saveWholesalerMut.mutate()} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{saveWholesalerMut.isPending ? "保存中…" : "保存"}</button><button type="button" onClick={() => { setWholesalerModalOpen(false); resetWholesalerForm(); }} className="rounded-full border border-white/25 px-5 py-2.5 text-[13px] font-bold text-white/70">取消</button></div></div></div>
          ) : null}

          {rechargeModalOpen ? (
            <div role="dialog" aria-modal="true" aria-label="批发商充值" className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"><div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[20px] border p-5" style={{ borderColor: "var(--adm-border-strong)", background: "var(--adm-card-solid)" }}><h2 className="font-display text-[18px] font-black">充值 · {rechargeForm.wholesalerName}</h2><div className="mt-4 space-y-3">
              <label className="block"><span className="text-[11px] font-bold text-white/55">充值金额（U）</span><input aria-label="充值金额" type="number" min="0" step="0.01" value={rechargeForm.amountUsdt} onChange={(e) => setRechargeForm({ ...rechargeForm, amountUsdt: e.target.value })} placeholder="例如 200" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
              <label className="block"><span className="text-[11px] font-bold text-white/55">备注</span><input aria-label="充值备注" value={rechargeForm.note} onChange={(e) => setRechargeForm({ ...rechargeForm, note: e.target.value })} placeholder="例如 USDT 到账" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
            </div><div className="mt-5 flex gap-2"><button type="button" disabled={!rechargeForm.amountUsdt || Number(rechargeForm.amountUsdt) <= 0 || rechargeWholesalerMut.isPending} onClick={() => rechargeWholesalerMut.mutate()} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{rechargeWholesalerMut.isPending ? "充值中…" : "确认充值"}</button><button type="button" onClick={() => setRechargeModalOpen(false)} className="rounded-full border border-white/25 px-5 py-2.5 text-[13px] font-bold text-white/70">取消</button></div></div></div>
          ) : null}

          {page === "voucherpools" && <VoucherPoolsAdmin />}
          {page === "voucherimport" && <VoucherImportAdmin />}
          {page === "restockproviders" && <RestockProvidersAdmin />}
          {page === "jobs" && <JobsAdmin />}
          {page === "breaker" && <BreakerAdmin isOwner={whoami.isOwner} onBack={() => setPage("blacklist")} />}
          {/* 数据导出（第 7 步从「登录和账号」里分出来，方案页安全组：风控 · 登录和账号 · 操作记录 · 数据导出） */}
          {page === "export" && (
            <div className="adm-orders">
              <div className="adm-prod-head"><h1>数据导出</h1></div>
              <ShopExport />
              {isSelfHosted() ? <><ShopImport /><FakaImport /></> : null}
            </div>
          )}
          {page === "aisupport" && <AiSupportAdmin />}
          {page === "flows" && <FlowsAdmin />}

          {page === "products" && !legacyProducts && <ProductsPage lite={shopPlan?.plan === "lite"} bbpayOn={featureOn("bbpay")} collectOn={featureOn("collect_fields")} onOpenLegacy={() => setLegacyProducts(true)} />}
          {page === "products" && legacyProducts && (
            <div>
              <div className="flex flex-wrap items-center gap-3"><h1 className="font-display text-[26px] font-black">商品（旧版编辑器）</h1><button type="button" onClick={() => setLegacyProducts(false)} className="ml-auto rounded-full border border-white/20 px-3 py-1 text-[12px] text-white/70" data-tip="一页上架：名称、规格、价格、卡密都在一页">回到新版</button></div>
              <p className="mt-1 text-[12.5px] text-white/50">分类只管前台导航（分类 → 品牌 → 规格），不影响价格、办理、库存和结账；品牌只管展示字段；规格是主体：价格 / 推荐 / 上下架 / 办理方式 / 支付 / USDT 汇率 / 库存 / 自动化挂载一页配完，保存即同步前台。</p>
              {(productHealthQ.data?.issues ?? []).length > 0 ? (
                <section aria-label="商品配置检查" className="mt-4 rounded-[18px] border border-amber-300/30 bg-amber-400/[0.06] p-4">
                  <div className="flex items-center gap-2"><h2 className="font-display text-[15px] font-black text-amber-100">商品配置检查</h2><span className="rounded-full bg-amber-400/15 px-2 py-0.5 text-[10.5px] font-black text-amber-100">{productHealthQ.data!.issues.length} 项</span><button type="button" onClick={() => productHealthQ.refetch()} className="ml-auto rounded-full border border-white/20 px-3 py-1 text-[11px] text-white/70">重新检查</button></div>
                  <ul className="mt-2 space-y-1 text-[12px]">{productHealthQ.data!.issues.map((it, k) => <li key={k} className="flex gap-2"><span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-black ${it.level === "error" ? "bg-red-500/20 text-red-200" : "bg-amber-400/15 text-amber-100"}`}>{it.level === "error" ? "要处理" : "注意"}</span><span className="text-white/80"><b>{it.specName}</b>：{it.message}</span></li>)}</ul>
                </section>
              ) : productHealthQ.data?.ok ? <p className="mt-3 text-[11.5px] text-emerald-200/80">商品配置检查：在售规格的付款、发货、库存都已接好。</p> : null}

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>分类（前台导航）</h2>
                <p className="mt-1 text-[11.5px] text-white/45">顾客在购物页点分类，只看该分类下的品牌和规格。分类纯导航：不改价格、办理方式、库存和结账。绑着品牌的分类删不掉，要先把品牌改绑到其他分类。</p>
                <div className="mt-3 space-y-2">
                  {(catsQ.data?.categories ?? []).map((c, i, arr) => (
                    <div key={c.id} className="rounded-[16px] border border-white/10 bg-black/25 p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-display text-[14px] font-black">{c.icon ? <span aria-hidden className="mr-1.5">{c.icon}</span> : null}{c.name}</span>
                        {c.isActive ? null : <span className="rounded-full border border-white/20 px-2 py-0.5 text-[10px] font-bold text-white/50">已停用</span>}
                        <span className="text-[11.5px] text-white/55">{c.brandCount} 个品牌 · {c.specCount} 个在售规格</span>
                        <span className="ml-auto flex items-center gap-1">
                          <button type="button" aria-label={`分类${c.name}上移`} disabled={i === 0 || catMoveMut.isPending} onClick={() => catMoveMut.mutate({ id: c.id, direction: "up" })} className="rounded-full border border-white/15 px-2.5 py-1 text-[12px] text-white/70 disabled:opacity-40">↑</button>
                          <button type="button" aria-label={`分类${c.name}下移`} disabled={i === arr.length - 1 || catMoveMut.isPending} onClick={() => catMoveMut.mutate({ id: c.id, direction: "down" })} className="rounded-full border border-white/15 px-2.5 py-1 text-[12px] text-white/70 disabled:opacity-40">↓</button>
                          <button type="button" onClick={() => { setCatForm({ id: c.id, name: c.name, icon: c.icon, description: c.description, sortOrder: c.sortOrder, isActive: c.isActive, showEmpty: c.showEmpty }); setCatDeleteId(0); }} className="rounded-full border px-3 py-1 text-[12px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>编辑</button>
                          {catDeleteId === c.id ? (
                            <span className="flex items-center gap-1.5"><span className="text-[11.5px] font-bold text-red-200">确认删除「{c.name}」？</span><button type="button" disabled={catDeleteMut.isPending} onClick={() => catDeleteMut.mutate(c.id)} className="rounded-full bg-red-500 px-3 py-1 text-[11.5px] font-black text-white disabled:opacity-50">确认删除</button><button type="button" onClick={() => setCatDeleteId(0)} className="rounded-full border border-white/20 px-3 py-1 text-[11.5px] font-bold text-white/70">取消</button></span>
                          ) : (
                            <button type="button" onClick={() => setCatDeleteId(c.id)} className="rounded-full border border-red-400/50 px-3 py-1 text-[12px] font-bold text-red-300">删除</button>
                          )}
                        </span>
                      </div>
                      {c.description ? <p className="mt-1 text-[11.5px] text-white/45">{c.description}</p> : null}
                      <div className="mt-2 flex flex-wrap gap-4">
                        <label className="flex items-center gap-2 text-[12px] font-bold text-white/70"><input type="checkbox" aria-label={`分类${c.name}启用`} checked={c.isActive === 1} onChange={(e) => catToggleMut.mutate({ id: c.id, name: c.name, icon: c.icon, description: c.description, sortOrder: c.sortOrder, isActive: e.target.checked ? 1 : 0, showEmpty: c.showEmpty })} /> 启用（前台分类栏显示）</label>
                        <label className="flex items-center gap-2 text-[12px] font-bold text-white/70"><input type="checkbox" aria-label={`分类${c.name}空分类也显示`} checked={c.showEmpty === 1} onChange={(e) => catToggleMut.mutate({ id: c.id, name: c.name, icon: c.icon, description: c.description, sortOrder: c.sortOrder, isActive: c.isActive, showEmpty: e.target.checked ? 1 : 0 })} /> 空分类（0 个在售规格）也在前显示</label>
                      </div>
                      {c.boundBrands.length > 0 ? <p className="mt-1.5 text-[11px] text-white/40">绑定品牌：{c.boundBrands.join("、")}</p> : null}
                    </div>
                  ))}
                  {(catsQ.data?.categories ?? []).length === 0 ? <p className="text-[12px] text-white/45">还没有分类，先在下面新建一个。</p> : null}
                </div>
                <div className="mt-4 grid gap-2 md:grid-cols-3">
                  <label className="block"><span className="text-[11px] font-bold text-white/55">分类名</span><input aria-label="分类名" value={catForm.name} onChange={(e) => setCatForm({ ...catForm, name: e.target.value })} placeholder="如：AI代付 / VPN服务" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  <label className="block"><span className="text-[11px] font-bold text-white/55">标记（emoji 或短文字，可选）</span><input aria-label="分类标记" value={catForm.icon} onChange={(e) => setCatForm({ ...catForm, icon: e.target.value })} placeholder="如：AI / 券 / 🌐" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  <label className="block"><span className="text-[11px] font-bold text-white/55">排序（小在前）</span><input aria-label="分类排序" type="number" value={catForm.sortOrder} onChange={(e) => setCatForm({ ...catForm, sortOrder: Number(e.target.value) })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  <label className="block md:col-span-2"><span className="text-[11px] font-bold text-white/55">描述（可选）</span><input aria-label="分类描述" value={catForm.description} onChange={(e) => setCatForm({ ...catForm, description: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  <div className="flex items-end gap-4 pb-1">
                    <label className="flex items-center gap-2 text-[12px] font-bold text-white/70"><input type="checkbox" aria-label="分类启用" checked={catForm.isActive === 1} onChange={(e) => setCatForm({ ...catForm, isActive: e.target.checked ? 1 : 0 })} /> 启用</label>
                    <label className="flex items-center gap-2 text-[12px] font-bold text-white/70"><input type="checkbox" aria-label="分类空分类也显示" checked={catForm.showEmpty === 1} onChange={(e) => setCatForm({ ...catForm, showEmpty: e.target.checked ? 1 : 0 })} /> 空分类也在前台显示</label>
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={() => catMut.mutate()} disabled={!catForm.name.trim() || catMut.isPending} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black disabled:opacity-50" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{catForm.id ? "保存分类" : "新建分类"}</button>
                  <button type="button" onClick={() => { resetCatForm(); setCatDeleteId(0); }} className="rounded-full border border-white/15 px-5 py-2.5 text-[13px] font-bold text-white/70">清空新建</button>
                  {catMsg ? <span className="self-center text-[12px] text-white/60">{catMsg}</span> : null}
                </div>
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>品牌（展示字段）</h2>
                <div className="mt-3 grid gap-2 md:grid-cols-2">
                  {(brandsQ.data?.brands ?? []).map((b) => (
                    <button key={b.id} type="button" onClick={() => { setSelBrandId(b.id); setSelSpecId(0); resetSpecEditor(); setBrandForm({ id: b.id, name: b.name, subtitle: b.subtitle, description: b.description, accent: b.accent, logoUrl: b.logoUrl, isFeatured: b.isFeatured, sortOrder: b.sortOrder, categoryId: b.categoryId ?? 0 }); }} className="rounded-[16px] border p-3 text-left" style={selBrandId === b.id ? { borderColor: GOLD, background: "rgba(201,162,39,0.12)" } : { borderColor: "rgba(255,255,255,0.1)", background: "rgba(0,0,0,0.25)" }}>
                      <p className="font-display text-[14px] font-black">{b.name} {b.isFeatured ? <span className="text-[10px]" style={{ color: GOLD_HI }}>推荐品牌</span> : null}</p>
                      <p className="text-[11.5px] text-white/55">{b.subtitle} · {b.specCount} 个规格 · 分类：{b.categoryName || "未分类"}</p>
                    </button>
                  ))}
                </div>
                <div className="mt-4 grid gap-2 md:grid-cols-3">
                  <label className="block md:col-span-1"><span className="text-[11px] font-bold text-white/55">品牌名</span><input aria-label="品牌名" value={brandForm.name} onChange={(e) => setBrandForm({ ...brandForm, name: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  <label className="block"><span className="text-[11px] font-bold text-white/55">副标题</span><input aria-label="品牌副标题" value={brandForm.subtitle} onChange={(e) => setBrandForm({ ...brandForm, subtitle: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  <label className="block"><span className="text-[11px] font-bold text-white/55">强调色 gold/blue</span><input aria-label="品牌强调色" value={brandForm.accent} onChange={(e) => setBrandForm({ ...brandForm, accent: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  <label className="block md:col-span-2"><span className="text-[11px] font-bold text-white/55">描述</span><input aria-label="品牌描述" value={brandForm.description} onChange={(e) => setBrandForm({ ...brandForm, description: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  <label className="block"><span className="text-[11px] font-bold text-white/55">所属分类（必选）</span><select aria-label="品牌所属分类" value={brandForm.categoryId} onChange={(e) => setBrandForm({ ...brandForm, categoryId: Number(e.target.value) })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value={0}>请选择分类…</option>{(catsQ.data?.categories ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}{c.isActive ? "" : "（已停用）"}</option>)}</select></label>
                  <label className="flex items-center gap-2 pt-5 text-[12px] font-bold text-white/70"><input type="checkbox" aria-label="品牌推荐" checked={brandForm.isFeatured === 1} onChange={(e) => setBrandForm({ ...brandForm, isFeatured: e.target.checked ? 1 : 0 })} /> 推荐品牌</label>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-3 rounded-[14px] border border-white/10 bg-black/25 p-3">
                  {brandForm.logoUrl ? <img src={brandForm.logoUrl} alt={`${brandForm.name || "品牌"} Logo 预览`} className="h-14 w-14 rounded-[14px] bg-white object-contain p-1" /> : <div className="flex h-14 w-14 items-center justify-center rounded-[14px] border border-dashed border-white/20 text-[10px] font-bold text-white/35">暂无 Logo</div>}
                  <div className="min-w-0 flex-1"><p className="text-[12.5px] font-black text-white">品牌 Logo</p><p className="mt-0.5 text-[11px] text-white/45">JPG 或 PNG，最多 2MB</p></div>
                  <input ref={brandLogoInputRef} aria-label="选择品牌 Logo" type="file" accept="image/jpeg,image/png" className="hidden" onChange={(e) => void handleProductLogoUpload("brand", e.target.files?.[0])} />
                  <button type="button" disabled={!brandForm.id || logoUploading === "brand"} onClick={() => brandLogoInputRef.current?.click()} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-black text-white disabled:opacity-40">{logoUploading === "brand" ? "上传中…" : "上传 Logo"}</button>
                  {!brandForm.id ? <p className="w-full text-[11px] text-white/45">先保存品牌，再上传 Logo</p> : null}
                </div>
                <BrandCoverUpload brandId={brandForm.id} />
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" onClick={() => brandMut.mutate()} disabled={!brandForm.name || brandForm.categoryId === 0} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black disabled:opacity-50" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{brandForm.id ? "保存品牌" : "新建品牌"}</button>
                  <button type="button" onClick={() => setBrandForm({ id: 0, name: "", subtitle: "", description: "", accent: "gold", logoUrl: "", isFeatured: 0, sortOrder: 0, categoryId: 0 })} className="rounded-full border border-white/15 px-5 py-2.5 text-[13px] font-bold text-white/70">清空新建</button>
                  {brandForm.id > 0 && !brandDeleteConfirm ? <button type="button" onClick={() => setBrandDeleteConfirm(true)} className="rounded-full border border-red-400/50 px-5 py-2.5 text-[13px] font-bold text-red-300">删除品牌</button> : null}
                  {brandForm.id > 0 && brandDeleteConfirm ? <span className="flex items-center gap-2"><span className="text-[12px] font-bold text-red-200">确认删除「{brandForm.name}」？</span><button type="button" disabled={brandDeleteMut.isPending} onClick={() => brandDeleteMut.mutate()} className="rounded-full bg-red-500 px-4 py-2 text-[12px] font-black text-white disabled:opacity-50">确认删除</button><button type="button" onClick={() => setBrandDeleteConfirm(false)} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-bold text-white/70">取消</button></span> : null}
                  {brandMsg ? <span className="self-center text-[12px] text-white/60">{brandMsg}</span> : null}
                </div>
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>规格编辑器</h2>
                <div className="mt-3 flex flex-wrap gap-2">
                  <label className="block"><span className="sr-only">选择品牌</span><select aria-label="选择品牌" value={selBrandId} onChange={(e) => { setSelBrandId(Number(e.target.value)); setSelSpecId(0); resetSpecEditor(); }} className="rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value={0}>选择品牌…</option>{(brandsQ.data?.brands ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
                  <label className="block"><span className="sr-only">选择规格</span><select aria-label="选择规格" value={selSpecId} onChange={(e) => { const v = Number(e.target.value); setSelSpecId(v); if (v === 0) resetSpecEditor(); }} className="rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value={0}>新建规格…</option>{brandSpecs.map((s) => <option key={s.id} value={s.id}>{s.name} · ¥{s.priceYuan}</option>)}</select></label>
                </div>

                {selBrandId > 0 ? (
                  <>
                    <div role="tablist" aria-label="规格详情" className="mt-4 flex gap-1 rounded-[14px] border border-white/10 bg-black/25 p-1">
                      <button type="button" role="tab" aria-selected={specEditorTab === "details"} onClick={() => setSpecEditorTab("details")} className={`flex-1 rounded-[10px] px-4 py-2.5 text-[12.5px] font-black ${specEditorTab === "details" ? "bg-white/10 text-white" : "text-white/50"}`}>基本信息</button>
                      <button type="button" role="tab" aria-selected={specEditorTab === "payments"} disabled={!selSpecId} onClick={() => setSpecEditorTab("payments")} className={`flex-1 rounded-[10px] px-4 py-2.5 text-[12.5px] font-black disabled:cursor-not-allowed disabled:opacity-35 ${specEditorTab === "payments" ? "bg-white/10 text-white" : "text-white/50"}`}>支付方式{selSpecId ? `（${paymentOptions.length}）` : ""}</button>
                    </div>
                    {!selSpecId ? <p className="mt-2 text-[11px] text-white/45">新规格需要先保存，才能单独管理支付方式。</p> : null}
                    {specEditorTab === "details" ? (
                  <div className="mt-4 space-y-4">
                    <div className="grid gap-3 md:grid-cols-3">
                      <label className="block"><span className="text-[11px] font-bold text-white/55">规格名</span><input aria-label="规格名" value={specForm.name} onChange={(e) => setSpecForm({ ...specForm, name: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      <label className="block"><span className="text-[11px] font-bold text-white/55">价格（¥）</span><input aria-label="规格价格" type="number" value={specForm.priceYuan} onChange={(e) => setSpecForm({ ...specForm, priceYuan: Number(e.target.value) })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      <label className="block"><span className="text-[11px] font-bold text-white/55">排序</span><input aria-label="规格排序" type="number" value={specForm.sortOrder} onChange={(e) => setSpecForm({ ...specForm, sortOrder: Number(e.target.value) })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      <label className="flex items-center gap-2 text-[12px] font-bold text-white/70"><input type="checkbox" aria-label="规格推荐" checked={specForm.isFeatured === 1} onChange={(e) => setSpecForm({ ...specForm, isFeatured: e.target.checked ? 1 : 0 })} /> 推荐（进首页推荐位）</label>
                      <label className="flex items-center gap-2 text-[12px] font-bold text-white/70"><input type="checkbox" aria-label="规格上架" checked={specForm.isSellable === 1} onChange={(e) => setSpecForm({ ...specForm, isSellable: e.target.checked ? 1 : 0 })} /> 上架可售</label>
                      <label className="flex items-center gap-2 text-[12px] font-bold text-white/70"><input type="checkbox" aria-label="允许加购开卡" checked={specForm.allowCardAddOn === 1} onChange={(e) => setSpecForm({ ...specForm, allowCardAddOn: e.target.checked ? 1 : 0 })} /> 允许加购开卡</label>
                      <label className="block"><span className="text-[11px] font-bold text-white/55">USDT 汇率</span><select aria-label="USDT汇率" value={specForm.usdtRule} onChange={(e) => setSpecForm({ ...specForm, usdtRule: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="global">跟随全局汇率</option><option value="fixed">固定汇率</option></select></label>
                      {specForm.usdtRule === "fixed" ? <label className="block"><span className="text-[11px] font-bold text-white/55">固定汇率</span><input aria-label="固定汇率" value={specForm.fixedRate} onChange={(e) => setSpecForm({ ...specForm, fixedRate: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label> : null}
                      <label className="block"><span className="text-[11px] font-bold text-white/55">库存</span><select aria-label="库存" value={specForm.inventoryMode} onChange={(e) => setSpecForm({ ...specForm, inventoryMode: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="unlimited">不限量</option><option value="manual">手动数量</option><option value="pool">卡密库存</option></select></label>
                      {specForm.inventoryMode === "pool" ? <div className="block"><span className="text-[11px] font-bold text-white/55">卡密库存可用</span><p className="mt-1 rounded-[12px] border border-white/10 bg-black/20 px-3 py-2.5 text-[13px] font-black text-white">{specQ.data?.poolAvailable ?? 0} 张<span className="ml-2 text-[11px] font-normal text-white/45">在「卡密库存 / 卡券导入」补充</span></p></div> : specForm.inventoryMode === "unlimited" ? null : <label className="block"><span className="text-[11px] font-bold text-white/55">库存数量</span><input aria-label="库存数量" type="number" value={specForm.inventoryQty} onChange={(e) => setSpecForm({ ...specForm, inventoryQty: Number(e.target.value) })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>}
                      <label className="block"><span className="text-[11px] font-bold text-white/55">低库存阈值</span><input aria-label="低库存阈值" type="number" value={specForm.lowStockThreshold} onChange={(e) => setSpecForm({ ...specForm, lowStockThreshold: Number(e.target.value) })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 rounded-[14px] border border-white/10 bg-black/25 p-3">
                      {specForm.logoUrl ? <img src={specForm.logoUrl} alt={`${specForm.name || "规格"} Logo 预览`} className="h-14 w-14 rounded-[14px] bg-white object-contain p-1" /> : <div className="flex h-14 w-14 items-center justify-center rounded-[14px] border border-dashed border-white/20 text-[10px] font-bold text-white/35">跟随品牌</div>}
                      <div className="min-w-0 flex-1"><p className="text-[12.5px] font-black text-white">规格 Logo</p><p className="mt-0.5 text-[11px] text-white/45">上传后优先显示。未上传时使用品牌 Logo</p></div>
                      <input ref={specLogoInputRef} aria-label="选择规格 Logo" type="file" accept="image/jpeg,image/png" className="hidden" onChange={(e) => void handleProductLogoUpload("spec", e.target.files?.[0])} />
                      <button type="button" disabled={!selSpecId || logoUploading === "spec"} onClick={() => specLogoInputRef.current?.click()} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-black text-white disabled:opacity-40">{logoUploading === "spec" ? "上传中…" : "上传 Logo"}</button>
                      {!selSpecId ? <p className="w-full text-[11px] text-white/45">先保存规格，再上传 Logo</p> : null}
                    </div>
                    <label className="block"><span className="text-[11px] font-bold text-white/55">简介 description</span><input aria-label="规格简介" value={specForm.description} onChange={(e) => setSpecForm({ ...specForm, description: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                    <label className="block"><span className="text-[11px] font-bold text-white/55">介绍 intro</span><textarea aria-label="规格介绍" value={specForm.intro} onChange={(e) => setSpecForm({ ...specForm, intro: e.target.value })} rows={2} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                    <label className="block"><span className="text-[11px] font-bold text-white/55">购买须知 mustRead</span><textarea aria-label="购买须知" value={specForm.mustRead} onChange={(e) => setSpecForm({ ...specForm, mustRead: e.target.value })} rows={2} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                    <label className="flex items-center gap-2 text-[12px] font-bold text-white/70"><input type="checkbox" aria-label="下单前必须勾选同意购买须知" checked={specForm.mustReadAck === 1} onChange={(e) => setSpecForm({ ...specForm, mustReadAck: e.target.checked ? 1 : 0 })} /> 下单前必须勾选「我已阅读并同意购买须知」</label>
                    <label className="block text-[12px] font-bold text-white/70">一笔最多买几件（购物车）<input aria-label="一笔最多买几件" type="number" min={1} max={100} value={specForm.maxPerOrder} onChange={(e) => setSpecForm({ ...specForm, maxPerOrder: Math.max(1, Number(e.target.value) || 1) })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/30 px-3 py-2 text-sm text-white" /><span className="mt-1 block text-[11px] font-normal text-white/40">顾客要填资料的办理方式（如代付）一次只能买 1 件，不受这里影响。</span></label>
                    <div className="grid gap-2 md:grid-cols-2">
                      <label className="block"><span className="text-[11px] font-bold text-white/55">上游商品编码（接口发货用，如 gpt-plus / ProdSeller 商品 ID）</span><input aria-label="上游商品编码" value={specForm.upstreamCode} onChange={(e) => setSpecForm({ ...specForm, upstreamCode: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      <label className="block"><span className="text-[11px] font-bold text-white/55">合作佣金按哪类比例</span><select aria-label="佣金类别" value={specForm.commissionStream} onChange={(e) => setSpecForm({ ...specForm, commissionStream: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="goods">商品</option><option value="gpt_topup">GPT 代充</option></select></label>
                    </div>

                    <div>
                      <h3 className="text-[13px] font-black text-white/80">勾选发货方式</h3>
                      <p className="mt-1 text-[11px] text-white/45">只显示已经启用的发货方式，可选一个或多个，也可以不选。</p>
                      <div className="mt-2 grid gap-2 md:grid-cols-2">
                        {(fulfillmentMethodsQ.data?.methods ?? []).filter((method) => method.isActive === 1).map((method) => {
                          const checked = selectedFulfillmentMethodIds.includes(method.id);
                          return <label key={method.id} className="flex cursor-pointer items-center gap-3 rounded-[14px] border p-3" style={checked ? { borderColor: GOLD, background: "rgba(201,162,39,0.12)" } : { borderColor: "rgba(255,255,255,0.1)", background: "rgba(0,0,0,0.25)" }}><input type="checkbox" aria-label={`选用发货方式${method.name}`} checked={checked} onChange={(e) => setSelectedFulfillmentMethodIds(e.target.checked ? [...selectedFulfillmentMethodIds, method.id] : selectedFulfillmentMethodIds.filter((id) => id !== method.id))} /><span className="min-w-0 flex-1"><span className="block text-[12.5px] font-black text-white">{method.name}</span><span className="block text-[11px] text-white/50">{method.priceDeltaYuan > 0 ? `加价 ¥${method.priceDeltaYuan}` : "不加价"}</span></span></label>;
                        })}
                      </div>
                      {(fulfillmentMethodsQ.data?.methods ?? []).filter((method) => method.isActive === 1).length === 0 ? <p className="mt-2 rounded-[12px] border border-dashed border-white/15 p-3 text-[11.5px] text-white/50">还没有启用的发货方式，请先到「发货方式」设置。</p> : null}
                    </div>

                    <div>
                      <h3 className="text-[13px] font-black text-white/80">勾选收款方式</h3>
                      <p className="mt-1 text-[11px] text-white/45">只显示已经启用的收款方式，可选一个或多个，也可以不选。</p>
                      <div className="mt-2 grid gap-2 md:grid-cols-2">
                        {(paymentMethodsQ.data?.methods ?? []).filter((method) => method.isActive === 1).map((method) => {
                          const checked = selectedPaymentMethodIds.includes(method.id);
                          return <label key={method.id} className="flex cursor-pointer items-center gap-3 rounded-[14px] border p-3" style={checked ? { borderColor: GOLD, background: "rgba(201,162,39,0.12)" } : { borderColor: "rgba(255,255,255,0.1)", background: "rgba(0,0,0,0.25)" }}><input type="checkbox" aria-label={`选用收款方式${method.name}`} checked={checked} onChange={(e) => setSelectedPaymentMethodIds(e.target.checked ? [...selectedPaymentMethodIds, method.id] : selectedPaymentMethodIds.filter((id) => id !== method.id))} /><span className="min-w-0 flex-1"><span className="block text-[12.5px] font-black text-white">{method.name}</span><span className="mt-0.5 inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold" style={{ borderColor: "rgba(201,162,39,0.4)", color: GOLD_HI }}>{PAYMENT_TYPE_LABEL[method.methodKey] ?? "其他"}</span></span></label>;
                        })}
                      </div>
                      {(paymentMethodsQ.data?.methods ?? []).filter((method) => method.isActive === 1).length === 0 ? <p className="mt-2 rounded-[12px] border border-dashed border-white/15 p-3 text-[11.5px] text-white/50">还没有启用的收款方式，请先到「收款方式」设置。</p> : null}
                    </div>

                    <div>
                      <h3 className="text-[13px] font-black text-white/80">备用发货流程（发货方式没绑接口或流程时才用）</h3>
                      <p className="mt-1 text-[11px] text-white/45">顾客选的发货方式如果已经绑定了接口实例或流程，就按发货方式走；否则按这里勾选的流程。流程在「发货流程」页编辑。</p>
                      <div className="mt-2 space-y-1.5">
                        {(flowsQ.data?.flows ?? []).map((fl) => {
                          const idx = flowIds.indexOf(fl.id);
                          const on = idx >= 0;
                          return (
                            <div key={fl.id} className="flex items-center gap-2 rounded-[12px] border border-white/10 bg-black/30 px-3 py-2">
                              <input type="checkbox" aria-label={`挂载流程${fl.name}`} checked={on} onChange={(e) => setFlowIds(e.target.checked ? [...flowIds, fl.id] : flowIds.filter((x) => x !== fl.id))} />
                              <span className="flex-1 text-[12.5px] font-bold">{fl.name} <span className="text-white/40">({fl.key})</span> {on ? <span style={{ color: GOLD_HI }}>第 {idx + 1} 位</span> : null}</span>
                              {on ? <><button type="button" aria-label="流程上移" onClick={() => { if (idx <= 0) return; const n = [...flowIds]; [n[idx-1], n[idx]] = [n[idx]!, n[idx-1]!]; setFlowIds(n); }} className="px-2 text-white/70">↑</button><button type="button" aria-label="流程下移" onClick={() => { if (idx >= flowIds.length - 1) return; const n = [...flowIds]; [n[idx+1], n[idx]] = [n[idx]!, n[idx+1]!]; setFlowIds(n); }} className="px-2 text-white/70">↓</button></> : null}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {capErr ? <p className="rounded-[14px] border border-red-400/40 bg-red-500/10 p-3 text-[12.5px] font-semibold text-red-200">{capErr}</p> : null}
                    {specMsg ? <p className="rounded-[14px] border border-emerald-400/30 bg-emerald-500/10 p-3 text-[12.5px] font-semibold text-emerald-200">{specMsg}</p> : null}
                    <div className="flex items-center gap-3">
                      <button type="button" disabled={saveSpecMut.isPending || !specForm.name || selBrandId === 0} onClick={() => saveSpecMut.mutate()} className="rounded-full px-6 py-3 text-[13.5px] font-black text-black disabled:opacity-50" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存规格（同步前台）</button>
                      <span className="text-[11.5px] text-white/45">前台预览：{specForm.name || "未命名"} · ¥{specForm.priceYuan} {specForm.isFeatured ? "· 推荐位" : ""} {specForm.isSellable ? "· 在售" : "· 已下架"}</span>
                    </div>
                  </div>
                    ) : (
                      <div className="mt-4">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div><h3 className="text-[14px] font-black text-white">{specForm.name || `规格 #${selSpecId}`}的支付方式</h3><p className="mt-1 text-[11.5px] text-white/45"><span className="font-mono">alipay</span> = 支付宝，<span className="font-mono">usdt</span> = USDT。前台按这个字段区分支付页。</p></div>
                          <button type="button" onClick={() => { setPaymentOptionForm({ ...BLANK_PAYMENT_OPTION_FORM, sortOrder: paymentOptions.length }); setPaymentOptionMsg(""); setPaymentOptionModalOpen(true); }} className="rounded-full px-5 py-2.5 text-[12.5px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>新增支付方式</button>
                        </div>
                        {paymentOptionMsg ? <p role="status" className={`mt-3 rounded-[12px] border p-3 text-[12px] font-semibold ${paymentOptionMsg.includes("失败") ? "border-red-400/35 bg-red-500/10 text-red-200" : "border-emerald-400/25 bg-emerald-500/10 text-emerald-200"}`}>{paymentOptionMsg}</p> : null}
                        <div className="mt-3 space-y-2">
                          {paymentOptions.map((option) => (
                            <div key={option.id} className="rounded-[15px] border border-white/10 bg-black/25 p-3">
                              <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><p className="text-[13px] font-black text-white">{option.name}</p><span className="rounded-full border border-white/15 px-2 py-0.5 font-mono text-[10.5px] font-bold text-white/70">{option.methodKey}</span><span className="text-[10.5px] font-bold" style={{ color: GOLD_HI }}>{PAYMENT_TYPE_LABEL[option.methodKey]}</span></div>{option.description ? <p className="mt-1.5 text-[11.5px] leading-relaxed text-white/55">{option.description}</p> : null}<p className="mt-1.5 text-[10.5px] text-white/40">排序 {option.sortOrder}{option.boundInstanceKey ? ` · 绑定实例 ${option.boundInstanceKey}` : " · 未绑定实例"}</p></div>
                                <div className="flex flex-none gap-2"><button type="button" onClick={() => editPaymentOption(option)} className="rounded-full border px-3 py-1.5 text-[11.5px] font-black" style={{ borderColor: GOLD, color: GOLD_HI }}>编辑</button><button type="button" onClick={() => deletePaymentOption(option)} className="rounded-full border border-red-400/45 px-3 py-1.5 text-[11.5px] font-bold text-red-300">删除</button></div>
                              </div>
                            </div>
                          ))}
                          {paymentOptionsQ.isPending ? <p className="rounded-[14px] border border-dashed border-white/15 p-4 text-[12px] text-white/50">正在加载支付方式…</p> : null}
                          {!paymentOptionsQ.isPending && paymentOptions.length === 0 ? <p className="rounded-[14px] border border-dashed border-white/15 p-4 text-[12px] text-white/50">这个规格还没有支付方式。点击「新增支付方式」添加支付宝或 USDT。</p> : null}
                        </div>
                      </div>
                    )}
                  </>
                ) : <p className="mt-3 text-[12.5px] text-white/50">先选择品牌，再编辑或新建规格。</p>}
              </div>

              {paymentOptionModalOpen ? (
                <div role="dialog" aria-modal="true" aria-label={paymentOptionForm.id ? "编辑规格支付方式" : "新增规格支付方式"} className="fixed inset-0 z-[70] flex items-end justify-center bg-black/70 p-3 md:items-center">
                  <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-[20px] border p-5" style={{ borderColor: "var(--adm-border-strong)", background: "var(--adm-card-solid)" }}>
                    <h2 className="font-display text-[18px] font-black">{paymentOptionForm.id ? "编辑支付方式" : "新增支付方式"}</h2>
                    <p className="mt-1 text-[11.5px] text-white/45">保存到当前规格「{specForm.name || `#${selSpecId}`}」</p>
                    <div className="mt-4 space-y-3">
                      <label className="block"><span className="text-[11px] font-bold text-white/55">名称</span><input aria-label="规格支付方式名称" value={paymentOptionForm.name} onChange={(event) => setPaymentOptionForm({ ...paymentOptionForm, name: event.target.value })} placeholder="如 支付宝" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      <label className="block"><span className="text-[11px] font-bold text-white/55">支付类型</span><select aria-label="规格支付方式类型" value={paymentOptionForm.methodKey} onChange={(event) => setPaymentOptionForm({ ...paymentOptionForm, methodKey: event.target.value as "alipay" | "wechat" | "usdt" })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="alipay">alipay（支付宝）</option><option value="wechat">wechat（微信收款码）</option><option value="usdt">usdt（USDT）</option></select></label>
                      <label className="block"><span className="text-[11px] font-bold text-white/55">描述</span><textarea aria-label="规格支付方式描述" value={paymentOptionForm.description} onChange={(event) => setPaymentOptionForm({ ...paymentOptionForm, description: event.target.value })} rows={3} placeholder="显示给用户的补充说明" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      <label className="block"><span className="text-[11px] font-bold text-white/55">排序（小在前）</span><input aria-label="规格支付方式排序" type="number" value={paymentOptionForm.sortOrder} onChange={(event) => setPaymentOptionForm({ ...paymentOptionForm, sortOrder: Number(event.target.value) })} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      <label className="block"><span className="text-[11px] font-bold text-white/55">绑定实例 key（可选）</span><input aria-label="规格支付方式绑定实例" list="payment-option-instances" value={paymentOptionForm.boundInstanceKey} onChange={(event) => setPaymentOptionForm({ ...paymentOptionForm, boundInstanceKey: event.target.value })} placeholder="留空表示不绑定" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /><datalist id="payment-option-instances">{(instancesQ.data?.instances ?? []).map((instance) => <option key={instance.key} value={instance.key}>{instance.name}</option>)}</datalist></label>
                    </div>
                    <div className="mt-5 flex flex-wrap gap-2"><button type="button" disabled={!paymentOptionForm.name.trim() || savePaymentOptionMut.isPending} onClick={() => savePaymentOptionMut.mutate()} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{savePaymentOptionMut.isPending ? "保存中…" : "保存"}</button><button type="button" onClick={() => { setPaymentOptionModalOpen(false); setPaymentOptionForm({ ...BLANK_PAYMENT_OPTION_FORM }); }} className="rounded-full border border-white/25 px-5 py-2.5 text-[13px] font-bold text-white/70">取消</button></div>
                  </div>
                </div>
              ) : null}
            </div>
          )}

          {page === "translations" && <ProductEnglishAdmin />}
          {page === "legal" && <LegalAdmin />}
          {page === "richcontent" && <RichContentAdmin />}
          {page === "usdt" && <UsdtAdmin />}
          {page === "selfcollect" && <SelfCollectAdmin />}
          {page === "banners" && <BannersAdmin />}
          {page === "agentperm" && <AgentPermAdmin />}
          {page === "promoters" && <ReferralAdmin />}
          {page === "lottery" && <LotteryAdmin />}
          {page === "share" && <ShareAdmin />}
          {page === "upstream" && <UpstreamPage />}
          {page === "supplyguide" && <SupplyGuidePage onGo={(p) => setPage(p)} canOpen={(p) => allowedPages.has(p)} />}
          {page === "more" && <MorePage allowed={allowedPages} badges={navBadge} onGo={(p) => setPage(p)} upgradeTo={shopPlan && !isOperatorKey ? nextPlan(shopPlan.plan)?.name : undefined} />}
          {page === "telegram" && <TelegramPage />}
          {page === "aihosting" && <AiOperatorKeysCard />}
          {page === "tggroup" && <TgGroupPage />}

          {page === "theme" && <ShopLookPage featureOn={featureOn} featurePlan={(f) => shopPlan?.features.find((x) => x.key === f)?.plan ?? ""} onUpgrade={shopPlan && !isOperatorKey ? () => setPage("upgrade") : undefined} />}

          {page === "terms" && (
            <div>
              <h1 className="font-display text-[26px] font-black">网站文字</h1>
              <p className="mt-1 text-[12.5px] text-white/50">这里只列前台正在使用的文字。保存后会核对结果，再同步前台。每条下面的英文框是顾客切到 English 时看到的；留空就用内置的英文。</p>
              <label className="mt-4 block max-w-md"><span className="sr-only">搜索词条</span><input aria-label="搜索词条" value={termSearch} onChange={(e) => setTermSearch(e.target.value)} placeholder="搜索页面文字或分组…" className="w-full rounded-[14px] border border-white/15 bg-black/40 px-4 py-3 text-[13px] text-white placeholder:text-white/30" /></label>
              {termMsg ? <p className="mt-3 text-[12.5px] font-semibold" style={{ color: GOLD_HI }}>{termMsg}</p> : null}
              <div className="mt-4 space-y-5">
                {Object.entries(editableTerms.reduce<Record<string, TermRow[]>>((acc, term) => { (acc[term.groupName] ??= []).push(term); return acc; }, {})).map(([group, list]) => (
                  <div key={group}>
                    <h2 className="font-display text-[14px] font-black" style={{ color: GOLD_HI }}>{group}</h2>
                    <div className="mt-2 space-y-2">
                      {list.map((term) => {
                        const isSaving = termSavingKey === term.key;
                        const rowMessage = termRowMsg[term.key] ?? "";
                        const rowFailed = rowMessage.includes("失败") || rowMessage.includes("未确认");
                        return (
                          <div key={term.key} className="rounded-[16px] border border-white/10 bg-white/[0.04] p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-[12px] font-black text-white/85">{term.key}</p>
                              <span className="text-[10.5px] text-white/40">默认：{term.defaultValue}</span>
                            </div>
                            <label className="mt-2 block"><span className="sr-only">{`词条 ${term.key} 当前值`}</span><input aria-label={`词条 ${term.key} 当前值`} value={termDraft[term.key] ?? term.value} onChange={(event) => { const value = event.target.value; setTermDraft((current) => ({ ...current, [term.key]: value })); setTermRowMsg((current) => ({ ...current, [term.key]: "" })); }} className="w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                            <label className="mt-1.5 block"><span className="sr-only">{`词条 ${term.key} 英文`}</span><input aria-label={`词条 ${term.key} 英文`} value={termDraftEn[term.key] ?? term.valueEn} onChange={(event) => { const value = event.target.value; setTermDraftEn((current) => ({ ...current, [term.key]: value })); setTermRowMsg((current) => ({ ...current, [term.key]: "" })); }} placeholder="English（留空用内置英文）" className="w-full rounded-[12px] border border-white/10 bg-black/30 px-3 py-2 text-[12.5px] text-white/85 placeholder:text-white/25" /></label>
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <button type="button" disabled={Boolean(termSavingKey)} onClick={() => void saveTerm(term)} className="min-w-24 flex-1 rounded-full px-4 py-2.5 text-[12px] font-black text-black disabled:cursor-wait disabled:opacity-50 sm:flex-none" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{isSaving ? "正在保存" : "保存并同步"}</button>
                              <button type="button" disabled={Boolean(termSavingKey)} onClick={() => void restoreTerm(term)} className="min-w-24 flex-1 rounded-full border border-white/20 px-4 py-2.5 text-[12px] font-bold text-white/75 disabled:cursor-wait disabled:opacity-50 sm:flex-none">恢复默认</button>
                              {rowMessage ? <span role="status" className={`w-full text-[11.5px] font-semibold sm:w-auto ${rowFailed ? "text-red-300" : "text-emerald-300"}`}>{rowMessage}</span> : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
                {editableTerms.length === 0 ? <p className="text-[12.5px] text-white/50">{termsQ.isPending ? "加载中…" : "没有匹配的词条。"}</p> : null}
              </div>
            </div>
          )}

          {page === "profile" && <ProfilePage onGo={(p) => setPage(p)} contacts={contactsBlock} />}
          {page === "contacts" && contactsBlock}

          {page === "system" && (
            <div>
              <h1 className="font-display text-[26px] font-black">登录和账号</h1>
              {isHostedShop() ? null : <RetailCloseCard />}
              <LoginSecurityCard sessionLogin={sessionOk ? (sessionQ.data?.login ?? "") : ""} sessionExpiresAt={sessionOk ? (sessionQ.data?.expiresAt ?? null) : null} />
              <KeyLoginSunsetCard />
              {featureOn("ai_operator") && !isHostedShop() ? <AiOperatorKeysCard /> : null}
              {isHostedShop() ? null : <CfSaasKeysCard />}
              <p className="mt-4 text-[12.5px] text-white/50">这里管登录密钥。所有者密钥权限最大，AI 密钥按需给权限，不用的别勾。</p>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>密钥列表</h2>
                {!keysQ.data?.ok ? <p className="mt-2 text-[12.5px] text-red-200">{keysQ.data?.reason ?? "需要管理密钥权限（所有者密钥登录后可见）"}</p> : (
                  <div className="mt-3 space-y-2">
                    {(keysQ.data?.keys ?? []).map((k) => (
                      <div key={k.id} className="flex flex-wrap items-center gap-2 rounded-[14px] border border-white/[0.08] bg-black/30 p-3">
                        <span className="font-display text-[13px] font-black">#{k.id} {k.name}</span>
                        <span className="rounded-full px-2 py-0.5 text-[10px] font-black" style={{ background: k.keyType === "owner" ? GOLD : "rgba(142,207,255,0.2)", color: k.keyType === "owner" ? "#000" : "#8ecfff" }}>{k.keyType}</span>
                        <span className="text-[11px] text-white/55">{k.prefix}… · {k.revoked ? "已吊销" : "有效"} · 权限：{k.scopes === "*" ? "全部（所有者）" : k.scopes ? k.scopes.split(",").map((scope) => SCOPE_LABEL[scope.trim()] ?? "其他权限").join("，") : "无"}</span>
                        {k.keyType !== "owner" && !k.revoked ? <button type="button" onClick={() => revokeMut.mutate(k.id)} className="ml-auto text-[11.5px] font-bold text-red-300">吊销</button> : null}
                      </div>
                    ))}
                  </div>
                )}
                {me.data?.isOwner ? (
                  <div className="mt-4 rounded-[14px] border border-white/[0.08] bg-black/30 p-3">
                    <h3 className="text-[13px] font-black text-white/80">所有者密钥轮换</h3>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-white/50">轮换后旧所有者密钥立即失效，新密钥只显示一次，请立即保存。建议首次登录后就轮换一次种子密钥。</p>
                    {!rotateConfirm ? <button type="button" onClick={() => setRotateConfirm(true)} className="mt-2 rounded-full border px-4 py-2 text-[12px] font-black" style={{ borderColor: GOLD, color: GOLD_HI }}>轮换所有者密钥</button> : (
                      <span className="mt-2 flex flex-wrap items-center gap-2"><span className="text-[12px] font-bold text-red-200">确认轮换？旧密钥将立即失效。</span><button type="button" disabled={rotateMut.isPending} onClick={() => rotateMut.mutate()} className="rounded-full bg-red-500 px-4 py-2 text-[12px] font-black text-white disabled:opacity-50">确认轮换</button><button type="button" onClick={() => setRotateConfirm(false)} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-bold text-white/70">取消</button></span>
                    )}
                    {rotatedKey ? <div className="mt-3 rounded-[14px] border p-3" style={{ borderColor: GOLD, background: "rgba(201,162,39,0.1)" }}><p className="text-[11px] font-black" style={{ color: GOLD_HI }}>新所有者密钥（只显示一次，请立即保存）</p><p className="mt-1 break-all text-[13px] font-bold text-white">{rotatedKey}</p><button type="button" onClick={() => void navigator.clipboard?.writeText(rotatedKey)} className="mt-2 rounded-full bg-white px-3 py-1.5 text-[11px] font-black text-black">复制新密钥</button></div> : null}
                  </div>
                ) : null}
                <div className="mt-4 border-t border-white/10 pt-4">
                  <h3 className="text-[13px] font-black text-white/80">新建 AI 密钥（明文只显示一次）</h3>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <label className="block flex-1 min-w-[180px]"><span className="sr-only">新密钥名称</span><input aria-label="新密钥名称" value={newKeyName} onChange={(e) => setNewKeyName(e.target.value)} placeholder="密钥名称，如 AI 运维" className="w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                    <button type="button" disabled={createKeyMut.isPending} onClick={() => createKeyMut.mutate()} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black disabled:opacity-50" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>创建密钥</button>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {SCOPES_ALL.map((s) => {
                      const on = newScopes.includes(s);
                      const risky = HIGH_RISK.includes(s);
                      return <button key={s} type="button" onClick={() => setNewScopes(on ? newScopes.filter((x) => x !== s) : [...newScopes, s])} className="rounded-full border px-3 py-1.5 text-[11px] font-bold" style={on ? { borderColor: risky ? "#ff6b6b" : GOLD, background: risky ? "rgba(255,80,80,0.15)" : "rgba(201,162,39,0.18)", color: risky ? "#ffb3b3" : GOLD_HI } : { borderColor: "rgba(255,255,255,0.15)", color: "rgba(255,255,255,0.55)" }}>{SCOPE_LABEL[s]}{risky ? " · 危险权限" : ""}</button>;
                    })}
                  </div>
                  <p className="mt-2 text-[11px] text-white/40">危险权限（退款，管密钥，导出敏感信息）默认不勾。</p>
                  {createdKey ? <div className="mt-3 rounded-[14px] border p-3" style={{ borderColor: GOLD, background: "rgba(201,162,39,0.1)" }}><p className="text-[11px] font-black" style={{ color: GOLD_HI }}>新密钥明文（只显示一次，请立即保存）</p><p className="mt-1 break-all text-[13px] font-bold text-white">{createdKey}</p><button type="button" onClick={() => void navigator.clipboard?.writeText(createdKey)} className="mt-2 rounded-full bg-white px-3 py-1.5 text-[11px] font-black text-black">复制</button></div> : null}
                </div>
              </div>

              {/* aiqq.io's own operations (the watchdog, nudges): not in a hosted shop (后台重整第 1 步) */}
              {isHostedShop() ? null : (
              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>自动化联动设置（改动写快照+审计）</h2>
                <p className="mt-1 text-[11px] text-white/45">看门狗阈值/冷却、催单冷却、同设备优惠券日限、站点时区。保存走系统设置接口，服务端逐次校验 settings:write。</p>
                {automationMsg ? <p className="mt-2 text-[12px] font-semibold" style={{ color: GOLD_HI }}>{automationMsg}</p> : null}
                <div className="mt-3 grid gap-2 md:grid-cols-2">
                  {([["watchdog_threshold_min", "看门狗阈值（分钟，默认 30）"], ["watchdog_email_cooldown_hours", "看门狗邮件冷却（小时，默认 6）"], ["nudge_cooldown_hours", "催一下冷却（小时，默认 2）"], ["coupon_device_daily_limit", "同设备每日优惠券单上限（默认 1）"], ["site_timezone", "站点时区（如 Europe/London / Asia/Shanghai）"]] as const).map(([k, label]) => (
                    <label key={k} className="block"><span className="text-[11px] font-bold text-white/55">{label}</span><span className="mt-1 flex gap-2"><input aria-label={label} value={automationSettings[k] ?? ""} onChange={(e) => { settingDirtyKeys.current.add(k); setAutomationSettings({ ...automationSettings, [k]: e.target.value }); }} className="flex-1 rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[12.5px] text-white" /><button type="button" onClick={() => void saveSetting(k, label, automationSettings[k] ?? "", setAutomationMsg)} className="flex-none rounded-full border px-3 py-1.5 text-[11px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>保存</button></span></label>
                  ))}
                </div>
              </div>
              )}

              {/* 「改坏了可以恢复」搬到操作记录页（后台重整第 7 步） */}
            </div>
          )}


          {/* 货源（后台重整第 7 步，原来收款组的「接口」）：收款的钥匙第 5 步起都在收款卡片上，这页只管进货的平台。
              托管店只看得到货源类的（aiqq.io 种下的开卡平台、支付查验、登录代付这些模拟接口不显示）；地址、验证方式、超时这些收进「技术设置」。 */}
          {page === "instances" && (() => {
            const hosted = isHostedShop();
            const adapterOf = (type: string) => adaptersQ.data?.adapters.find((a) => a.type === type);
            const rows = (instancesQ.data?.instances ?? []).filter((ins) => !hosted || (!!adapterOf(ins.type)?.supply && !HOSTED_HIDDEN_INSTANCES.has(ins.key)));
            const typeChoices = (adaptersQ.data?.adapters ?? []).filter((a) => !hosted || a.supply || a.cardPlatform); // 功能挂件: the server lists only what this shop has
            const formType = formInstanceType(instForm.type, typeChoices.map((a) => a.type), hosted);
            const hostedSupplyForm = hosted && !!adaptersQ.data?.adapters.find((a) => a.type === formType)?.supply;
            // 独角数卡 Next 站点对接: its address ends in /api/v1/upstream, and it signs with a Secret too (sealed, never shown again)
            // 异次元发卡 店铺对接 likewise: /shared, its 商户ID goes in API Key and its 密钥 in Secret
            const yiciyuan = hosted && formType === "prodseller" && instForm.custom && isYiciyuanUrl(instForm.baseUrl);
            const signedSupplier = yiciyuan || (hosted && formType === "prodseller" && instForm.custom && isDujiaoNextUrl(instForm.baseUrl));
            const blank = () => { setInstForm({ id: 0, key: "", name: "", type: hosted ? (typeChoices[0]?.type ?? "manual") : "manual", mode: "mock", baseUrl: "", authType: "none", envRef: "", timeoutSec: 10, retryCount: 0, configJson: "{}", notes: "", capabilities: {}, custom: false }); setInstSecrets({ api_key: "", api_secret: "", set: { api_key: false, api_secret: false } }); setInstMsg(""); };
            const refresh = () => qc.invalidateQueries({ queryKey: ["admin-instances"] });
            return (
            <div className="adm-orders">
              <div className="adm-prod-head"><h1>{hosted ? "货源平台" : "接口"}</h1></div>
              {hosted ? <>
                <p className="adm-orders-hint">从别的发卡平台进货，在这里接。只卖自己的卡密不用接；从别的 Q站 店主那里进货用「拿货」。{allowedPages.has("supplyguide") ? <Button kind="text" size="sm" onClick={() => setPage("supplyguide")}>接之前先看：进货要注意的 6 件事 ›</Button> : null}</p>
                <FlowSteps name="接货源平台" legend steps={(() => {
                  const any = rows.length > 0, ready = rows.some((ins) => !!ins.enabled && ins.mode === "live" && (ins.review === "" || ins.review === "approved"));
                  return [
                    { label: "填平台和 API 密钥", hint: "别家平台还要填网址，等我们审核", state: any ? "done" as const : "you" as const },
                    { label: "点「开始用」", hint: "用你的钥匙真的问一次对方", state: ready ? "done" as const : any ? "you" as const : undefined },
                    { label: "选用在哪些商品", hint: "你的商品对上对方的商品", state: ready ? "you" as const : undefined },
                    { label: "顾客付款后自动买、自动发", hint: "花你在对方平台的余额", state: "auto" as const },
                  ];
                })()} />
              </> : <p className="adm-orders-hint">{"这里接第三方服务，比如发卡平台、支付查验、货源。每个服务填一次地址和账号，商品里直接选。改之前先点测试，确认能连上再启用。"}</p>}
              {hosted && instancesQ.data?.exitIp ? <p className="adm-orders-hint" data-testid="supply-exit-ip">对方要 IP 白名单的话，填 <b>{instancesQ.data.exitIp}</b>。这是所有 Q站 店共用的进货出口；对方不要求就别设白名单（出口偶尔维护时会临时换路，设了白名单的那段时间会连不上）。</p> : null}
              {instMsg ? <p role="status" className="adm-prod-msg" data-ok={/失败|不|refused|_/.test(instMsg) ? "false" : "true"}>{instMsg}</p> : null}
              {instancesQ.isLoading ? <Skeleton lines={3} tall /> : rows.length ? <div className="adm-pay-cards">{rows.map((ins) => (
                <Panel key={ins.key} className="adm-pay-card" aria-label={ins.name}>{(() => {
                  // 托管店的货源平台 (2026-11-10): one 「开始用」 (a real look with the key, then 正式 and on) instead of 启用 + 测试/正式
                  const simple = hosted && !!adapterOf(ins.type)?.supply;
                  const ready = !!ins.enabled && ins.mode === "live" && (ins.review === "" || ins.review === "approved");
                  const waiting = ins.review === "pending" || ins.review === "denied";
                  return <>
                  <div className="adm-pay-top">
                    <div className="adm-pay-title"><b>{ins.name}</b><Badge>{ins.type === "prodseller" && ins.baseUrl ? "别家平台" : adapterLabel(ins.type)}</Badge></div>
                    {simple ? null : <Toggle checked={!!ins.enabled} label={`${ins.name} 启用`} onChange={async () => { const r = await api.adminSetInstanceLifecycle({ key: ins.key, action: ins.enabled ? "disable" : "enable" }); setInstMsg(r.ok ? `${ins.name}${ins.enabled ? "已停用" : "已启用"}` : r.reason); void refresh(); }} />}
                  </div>
                  <div className="adm-prod-tags">
                    {simple ? <Badge tone={ready ? "ok" : "warn"}>{ready ? "在用" : waiting ? "还不能用" : "还没开始用"}</Badge> : <Badge tone={ins.mode === "live" ? "ok" : "warn"}>{ins.mode === "live" ? "正式" : "测试"}</Badge>}
                    {ins.review === "pending" ? <Badge tone="warn">等平台审核</Badge> : ins.review === "denied" ? <Badge tone="warn">平台没通过</Badge> : ins.review === "approved" ? <Badge tone="ok">平台已通过</Badge> : null}
                    {simple ? null : <Badge tone={ins.lastTestOk ? "ok" : "plain"}>{ins.lastTestOk ? "测试通过" : "还没测通"}</Badge>}
                    {ins.secretsSet.api_key || ins.envRef ? <Badge>钥匙已填</Badge> : <Badge tone="warn">还没填钥匙</Badge>}
                    {ins.testKey ? <Badge tone="warn">测试钥匙：正式开张前换成正式钥匙</Badge> : null}
                  </div>
                  {simple && ins.baseUrl ? <p className="adm-prod-muted">网址 {ins.baseUrl}</p> : null}
                  <div className="adm-pay-actions">
                    {simple && !ready && !waiting ? <Button kind="primary" size="sm" onClick={async () => { setInstMsg(`正在用你的钥匙问「${ins.name}」…`); const r = await api.adminSupplyStart({ key: ins.key }); setInstMsg(r.ok ? `「${ins.name}」${r.reason}。在它下面的「用在哪些商品」选商品。` : r.reason.replace(/^[a-z_]+:\s*/, "")); void refresh(); void qc.invalidateQueries({ queryKey: ["admin-supply-bindings"] }); }}>开始用</Button> : null}
                    {simple && ready ? <Button kind="outline" size="sm" onClick={() => openConfirm({ title: "停用这个货源平台", detail: `${ins.name}\n停用后不再从它进货：每单直接买的商品付款后会进「要处理」，卡密库存不再自动补。随时可以再点「开始用」。`, actionLabel: "停用", requireReason: false, run: async () => { const r = await api.adminSetInstanceLifecycle({ key: ins.key, action: "disable" }); setInstMsg(r.ok ? `${ins.name} 已停用` : r.reason.replace(/^[a-z_]+:\s*/, "")); void refresh(); void qc.invalidateQueries({ queryKey: ["admin-supply-bindings"] }); } })}>停用</Button> : null}
                    <Button kind="outline" size="sm" onClick={() => { setInstForm({ id: ins.id, key: ins.key, name: ins.name, type: ins.type, mode: ins.mode, baseUrl: ins.baseUrl, authType: ins.authType, envRef: ins.envRef, timeoutSec: ins.timeoutSec, retryCount: ins.retryCount, configJson: ins.configJson, notes: ins.notes, capabilities: ins.capabilities, custom: ins.type === "prodseller" && !!ins.baseUrl }); setInstSecrets({ api_key: "", api_secret: "", set: ins.secretsSet }); setInstMsg(`正在改 ${ins.name}，在下面改完点保存`); document.getElementById("inst-form")?.scrollIntoView({ behavior: "smooth" }); }}>设置</Button>
                    {simple && !ready ? null : <Button kind="outline" size="sm" onClick={async () => { const r = await api.adminTestInstance({ key: ins.key }); setInstMsg(`测试 ${ins.name}：${r.ok ? "通过" : "没通过"} · ${r.reason.replace(/^[a-z_]+:\s*/, "")}`); void refresh(); }}>{simple ? "测试连接" : "测试"}</Button>}
                    {simple ? null : <Button kind="outline" size="sm" onClick={() => openConfirm({ title: ins.mode === "live" ? "换回测试" : "换成正式", detail: ins.mode === "live" ? `${ins.name}\n换回测试以后不再真的进货，用它发货的商品会走模拟。` : `${ins.name}\n换成正式以后会真的向这个平台进货、花钱。先确认「测试」通过、钥匙是正式的。`, actionLabel: ins.mode === "live" ? "换回测试" : "换成正式", requireReason: false, run: async () => { const r = await api.adminSetInstanceLifecycle({ key: ins.key, action: ins.mode === "live" ? "to_mock" : "to_live" }); setInstMsg(r.ok ? `${ins.name} 已换成${ins.mode === "live" ? "测试" : "正式"}` : r.reason.replace(/^[a-z_]+:\s*/, "")); void refresh(); } })}>{ins.mode === "live" ? "换回测试" : "换成正式"}</Button>}
                    {hosted ? null : <Button kind="text" size="sm" onClick={async () => { const r = await api.adminCopyInstance({ key: ins.key }); setInstMsg(r.ok ? "已复制为草稿" : r.reason); void refresh(); }}>复制</Button>}
                    <Button kind="danger" size="sm" onClick={() => openConfirm({ title: "删除这个货源平台", detail: `${ins.name}\n删除后用它发货的商品要改成别的发货方式；还有商品在用时删不掉，会告诉你是哪几个。`, actionLabel: "删除", requireReason: false, run: async () => { const r = await api.adminDeleteInstance({ key: ins.key }); setInstMsg(r.ok ? `已删除 ${ins.name}` : `没删掉：${r.reason.replace(/^[a-z_]+:\s*/, "")}${r.references.length ? `（在用：${r.references.join("；")}）` : ""}`); void refresh(); } })}>删除</Button>
                  </div>
                  {simple && ready ? <SupplyBindPanel instanceKey={ins.key} instanceName={ins.name} /> : simple && ins.review === "pending" ? <p className="adm-prod-muted">平台审核通过后会发邮件告诉你，再回来点「开始用」。</p> : simple && ins.review === "denied" ? <p className="adm-prod-muted">平台没有通过这个网址，原因在平台发给你的邮件里。如果是网址填错了：点「设置」，改成对方给的接口地址再保存，会重新交给平台审核。</p> : null}
                  </>; })()}
                </Panel>
              ))}</div> : <EmptyState text={hosted ? "还没接货源平台。只卖自己的卡密不用接；想从别的平台自动进货，在下面接一个。" : "还没有接口。"} />}
              <div id="inst-form" />
              <MoreSettings title={instForm.id ? `改「${instForm.name}」` : hosted ? "接一个货源平台" : "新建实例"} defaultOpen={instForm.id > 0 || rows.length === 0}>
                <div className="adm-inst-form">
                  <Field label="名字（自己认得出就行）">{(id) => <input id={id} className="adm-input" aria-label="实例显示名" value={instForm.name} onChange={(e) => setInstForm({ ...instForm, name: e.target.value })} placeholder="比如：XX 货源" />}</Field>
                  <Field label="哪个平台">{(id) => <select id={id} className="adm-input" aria-label="实例类型" value={hosted && formType === "prodseller" && instForm.custom ? "prodseller:custom" : formType} onChange={(e) => setInstForm(e.target.value === "prodseller:custom" ? { ...instForm, type: "prodseller", custom: true } : { ...instForm, type: e.target.value, custom: false, baseUrl: hosted ? "" : instForm.baseUrl })}>{hosted ? typeChoices.flatMap((a) => a.type === "prodseller" ? [<option key="prodseller" value="prodseller">ProdSeller</option>, <option key="prodseller:custom" value="prodseller:custom">其他平台（自己填网址）</option>] : [<option key={a.type} value={a.type}>{a.label}</option>]) : <><optgroup label="可自动调用的接口">{typeChoices.map((a) => <option key={a.type} value={a.type}>{a.label}{a.payment ? "（支付）" : a.cardPlatform ? "（卡台）" : a.supply ? "（货源）" : ""}</option>)}</optgroup><optgroup label="旧分类（只能人工或模拟）">{Object.entries(LEGACY_INSTANCE_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</optgroup></>}</select>}</Field>
                  {hosted && formType === "prodseller" && instForm.custom ? <Field label="平台网址（对方给的接口地址）">{(id) => <input id={id} className="adm-input" aria-label="平台接口地址" inputMode="url" value={instForm.baseUrl} onChange={(e) => setInstForm({ ...instForm, baseUrl: e.target.value.trim() })} placeholder="https://对方的域名/v1" />}</Field> : null}
                  <Field label={yiciyuan ? "商户 ID（对方店用户中心里的，只写不读，加密保存）" : hosted && formType === "prodseller" ? "API Key（对方给你的钥匙，只写不读，加密保存）" : "API Key / 商户号（只写不读，加密保存）"}>{(id) => <input id={id} className="adm-input" aria-label="实例API Key" type="password" autoComplete="new-password" value={instSecrets.api_key} placeholder={instSecrets.set.api_key ? "已填，留空不改" : "平台给你的 Key"} onChange={(e) => setInstSecrets({ ...instSecrets, api_key: e.target.value })} />}</Field>
                  {hosted && formType === "prodseller" && !signedSupplier ? null : <Field label={yiciyuan ? "商户密钥（和商户 ID 在同一页，只写不读，加密保存）" : signedSupplier ? "Secret（对方和 API Key 一起给你的，只写不读，加密保存）" : "Secret / 签名密钥（只写不读，加密保存）"}>{(id) => <input id={id} className="adm-input" aria-label="实例Secret" type="password" autoComplete="new-password" value={instSecrets.api_secret} placeholder={instSecrets.set.api_secret ? "已填，留空不改" : "没有就不填"} onChange={(e) => setInstSecrets({ ...instSecrets, api_secret: e.target.value })} />}</Field>}
                  {hostedSupplyForm ? null : <Field label="测试还是正式">{(id) => <select id={id} className="adm-input" aria-label="实例模式" value={instForm.mode} onChange={(e) => setInstForm({ ...instForm, mode: e.target.value })}><option value="mock">测试（不会真的进货、花钱）</option><option value="live">正式</option></select>}</Field>}
                </div>
                {hosted && formType === "prodseller" && instForm.custom ? <><p className="adm-field-hint">保存后网址会交给平台审核（只通过你认得、靠得住的平台），通过后会发邮件告诉你，再点「开始用」。你的钥匙只存在你的店里。</p>{yiciyuan ? <p className="adm-field-hint">这是异次元发卡的店铺对接：先在对方店里注册一个账号、充好余额，登录后在用户中心的个人资料里能看到「商户 ID」和「商户密钥」，两个都填上。网址写 https://对方域名/shared。进货花的是你在对方店里的余额。对方账号开了对接白名单的话，把你服务器的 IP 加进去。</p> : signedSupplier ? <p className="adm-field-hint">这是独角数卡 Next 的站点对接：在对方店里申请 API 对接，等对方站长审核通过，把对方给的 API Key 和 Secret 都填上（Secret 只显示一次，记得先存好）。不用给对方 IP。</p> : null}<SupplyProtocolNote /></> : null}
                {INSTANCE_CONFIG_HINT[instForm.type] && !(hosted && formType === "prodseller") ? <p className="adm-field-hint">{INSTANCE_CONFIG_HINT[instForm.type]}</p> : null}
                <MoreSettings title="技术设置（一般不用动）">
                  <div className="adm-inst-form">
                    {hosted ? null : <Field label="服务地址">{(id) => <input id={id} className="adm-input" aria-label="实例服务地址" value={instForm.baseUrl} onChange={(e) => setInstForm({ ...instForm, baseUrl: e.target.value })} placeholder="平台文档里的地址，不填用默认" />}</Field>}
                    <Field label="验证方式">{(id) => <select id={id} className="adm-input" aria-label="实例验证方式" value={instForm.authType} onChange={(e) => setInstForm({ ...instForm, authType: e.target.value })}><option value="none">无</option><option value="api_key">API Key</option><option value="hmac">HMAC</option><option value="bearer">Bearer</option></select>}</Field>
                    <Field label="超时（秒）">{(id) => <input id={id} className="adm-input" aria-label="实例超时" type="number" value={instForm.timeoutSec} onChange={(e) => setInstForm({ ...instForm, timeoutSec: Number(e.target.value) })} />}</Field>
                    <Field label="重试次数">{(id) => <input id={id} className="adm-input" aria-label="实例重试" type="number" value={instForm.retryCount} onChange={(e) => setInstForm({ ...instForm, retryCount: Number(e.target.value) })} />}</Field>
                    {hosted ? null : <Field label="编号（自动生成，不用填）">{(id) => <input id={id} className="adm-input" aria-label="实例key" value={instForm.key} disabled={instForm.id > 0} onChange={(e) => setInstForm({ ...instForm, key: e.target.value })} />}</Field>}
                    {hosted ? null : <Field label="或：服务器环境变量前缀">{(id) => <input id={id} className="adm-input" aria-label="实例env引用" value={instForm.envRef} placeholder="如 ORBITCARD → 读 ORBITCARD_API_KEY / _API_SECRET" onChange={(e) => setInstForm({ ...instForm, envRef: e.target.value })} />}</Field>}
                  </div>
                  <Field label="额外设置（JSON）">{(id) => <textarea id={id} className="adm-input adm-orders-alipay" aria-label="实例额外JSON" rows={3} value={instForm.configJson} onChange={(e) => setInstForm({ ...instForm, configJson: e.target.value })} />}</Field>
                  <Field label="备注">{(id) => <input id={id} className="adm-input" aria-label="实例备注" value={instForm.notes} onChange={(e) => setInstForm({ ...instForm, notes: e.target.value })} />}</Field>
                  <div className="adm-field"><span className="adm-field-hint">这个平台能做什么</span><div className="adm-prod-tabs adm-inst-caps">{CAPS.map((c) => { const on = !!instForm.capabilities[c]; return <button key={c} type="button" aria-pressed={on} data-on={on ? "true" : "false"} onClick={() => setInstForm({ ...instForm, capabilities: { ...instForm.capabilities, [c]: !on } })}>{CAP_LABEL[c]}</button>; })}</div></div>
                </MoreSettings>
                <div className="adm-pay-actions">
                  <Button kind="primary" disabled={!instForm.name.trim() || (hosted && !typeChoices.length) || (hostedSupplyForm && instForm.custom && !instForm.baseUrl)} onClick={async () => { const r = await api.adminUpsertInstance({ id: instForm.id || undefined, key: instForm.key, name: instForm.name, type: formType, mode: hostedSupplyForm && !instForm.id ? "mock" : instForm.mode, baseUrl: hostedSupplyForm && !instForm.custom ? "" : instForm.baseUrl, authType: instForm.authType, envRef: instForm.envRef, timeoutSec: instForm.timeoutSec, retryCount: instForm.retryCount, configJson: instForm.configJson, notes: instForm.notes, capabilities: instForm.capabilities, secrets: { api_key: instSecrets.api_key, api_secret: hosted && formType === "prodseller" && !signedSupplier ? "" : instSecrets.api_secret, clear: [] } }); setInstMsg(!r.ok ? r.reason.replace(/^[a-z_]+:\s*/, "") : hostedSupplyForm ? (r.reason.startsWith("pending_review") ? `已保存「${instForm.name}」。网址要等平台审核，通过后会发邮件告诉你，再回来点它的「开始用」。` : r.reason.startsWith("pending_") ? r.reason.replace(/^[a-z_]+:\s*/, "") : `已保存「${instForm.name}」，点下面它的「开始用」。`) : !r.reason.startsWith("pending_") ? `已保存「${instForm.name}」，点它的「测试」看看能不能连上` : r.reason.replace(/^[a-z_]+:\s*/, "")); if (r.ok) { setInstSecrets({ api_key: "", api_secret: "", set: { api_key: instSecrets.set.api_key || !!instSecrets.api_key, api_secret: instSecrets.set.api_secret || !!instSecrets.api_secret } }); void refresh(); } }}>保存</Button>
                  {instForm.id ? <Button kind="text" onClick={blank}>不改了，接一个新的</Button> : null}
                </div>
              </MoreSettings>
            </div>
            );
          })()}

          {page === "providerdash" && (
            <div>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h1 className="font-display text-[26px] font-black">货源数据</h1>
                  <p className="mt-1 text-[12.5px] text-white/50">只显示已启用的正式服务</p>
                </div>
                <button type="button" aria-label="刷新数据看盘" onClick={() => void providerDashboardQ.refetch()} disabled={providerDashboardQ.isFetching} className="rounded-full border px-4 py-2 text-[12px] font-black disabled:opacity-50" style={{ borderColor: GOLD, color: GOLD_HI }}>{providerDashboardQ.isFetching ? "刷新中…" : "刷新数据"}</button>
              </div>

              {liveProviderKeys.length === 0 ? (
                <div className="mt-5 rounded-[20px] border border-white/10 bg-white/[0.04] p-5">
                  <p className="text-[14px] font-black text-white/80">还没有接好的货源平台</p>
                  <p className="mt-1 text-[12px] leading-relaxed text-white/45">先到「收款 › 接口」里接好货源平台，并切到正式</p>
                </div>
              ) : null}

              {liveProviderKeys.length > 0 && providerDashboardQ.isPending ? <p className="mt-5 text-[12.5px] text-white/50">正在读取供应商数据…</p> : null}
              {providerDashboardQ.isError ? <p className="mt-5 rounded-[14px] border border-red-400/35 bg-red-500/10 p-3 text-[12.5px] font-semibold text-red-200">数据看盘加载失败，请稍后刷新。</p> : null}

              <div className="mt-5 grid gap-4 xl:grid-cols-2">
                {(providerDashboardQ.data ?? []).map(({ key, data }) => {
                  const instance = (instancesQ.data?.instances ?? []).find((item) => item.key === key);
                  if (!data.ok) return (
                    <div key={key} className="rounded-[20px] border border-red-400/30 bg-red-500/[0.06] p-4">
                      <div className="flex flex-wrap items-center gap-2"><h2 className="font-display text-[17px] font-black">{instance?.name ?? key}</h2><span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-black text-red-200">读取失败</span></div>
                      <p className="mt-2 text-[12px] text-white/50">{data.reason}</p>
                    </div>
                  );
                  const balance = data.cardBalance;
                  const currency = balance?.currency ?? "USD";
                  return (
                    <section key={key} aria-label={`${data.instanceName} 数据卡片`} className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                      <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] pb-3">
                        <h2 className="font-display text-[18px] font-black">{data.instanceName}</h2>
                        <span className="rounded-full px-2.5 py-1 text-[10px] font-black" style={{ background: "rgba(201,162,39,0.18)", color: GOLD_HI }}>{data.instanceType}</span>
                        <span className="rounded-full bg-emerald-400/15 px-2.5 py-1 text-[10px] font-black text-emerald-200">live · 已启用</span>
                        <span className="ml-auto text-[10.5px] text-white/35">{new Date(data.updatedAt).toLocaleString()}</span>
                      </div>

                      {data.bindingNames.length > 0 ? (
                        <div className="mt-3 inline-flex max-w-full rounded-full bg-emerald-400/15 px-3 py-1.5 text-[11px] font-black leading-relaxed text-emerald-200">
                          <span>已绑定 → {data.bindingNames.join("、")}</span>
                        </div>
                      ) : (
                        <div className="mt-3 inline-flex rounded-full bg-white/[0.08] px-3 py-1.5 text-[11px] font-black text-white/45">未绑定（备选）</div>
                      )}

                      <div className="mt-4">
                        <p className="text-[11px] font-black text-white/45">卡余额</p>
                        {balance ? (
                          <div className="mt-2 grid grid-cols-3 gap-2">
                            {[{ label: "可用", value: balance.available }, { label: "冻结", value: balance.frozen }, { label: "总额", value: balance.total }].map((metric) => (
                              <div key={metric.label} className="rounded-[14px] bg-black/30 p-3">
                                <p className="text-[10.5px] font-bold text-white/45">{metric.label}</p>
                                <p className="mt-1 text-[18px] font-black text-white">{metric.value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                                <p className="text-[10px] text-white/35">{currency}</p>
                              </div>
                            ))}
                          </div>
                        ) : <p className="mt-2 rounded-[14px] bg-black/30 p-3 text-[12px] text-white/45">供应商暂未返回余额明细。</p>}
                      </div>

                      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <div className="rounded-[14px] bg-black/30 p-3"><p className="text-[10.5px] font-bold text-white/45">已开卡数</p><p className="mt-1 text-[20px] font-black" style={{ color: GOLD_HI }}>{data.cardsIssued}</p></div>
                        <div className="rounded-[14px] bg-black/30 p-3"><p className="text-[10.5px] font-bold text-white/45">累计充值</p><p className="mt-1 text-[20px] font-black text-white">${data.totalTopupUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p></div>
                        <div className="rounded-[14px] bg-black/30 p-3"><p className="text-[10.5px] font-bold text-white/45">代充订单</p><p className="mt-1 text-[20px] font-black text-white">{data.subOrdersTotal}</p></div>
                        <div className="rounded-[14px] bg-black/30 p-3"><p className="text-[10.5px] font-bold text-white/45">通过率</p><p className="mt-1 text-[20px] font-black text-white">{data.subSuccessRate === null ? "—" : `${data.subSuccessRate.toFixed(1)}%`}</p></div>
                      </div>

                      <div className="mt-4">
                        <p className="text-[11px] font-black text-white/45">可用套餐</p>
                        {data.subPlans.length > 0 ? (
                          <div className="mt-2 divide-y divide-white/[0.07] rounded-[14px] bg-black/30 px-3">
                            {data.subPlans.map((plan, index) => <div key={`${plan.name}-${index}`} className="flex items-center justify-between gap-3 py-2.5"><span className="text-[12.5px] font-bold text-white/80">{plan.name}</span><span className="text-[12px] font-black" style={{ color: GOLD_HI }}>${plan.serviceFeeUsd.toFixed(2)} / 单</span></div>)}
                          </div>
                        ) : <p className="mt-2 rounded-[14px] bg-black/30 p-3 text-[12px] text-white/45">暂无可用套餐。</p>}
                      </div>
                    </section>
                  );
                })}
              </div>
            </div>
          )}

          {page === "cardcenter" && (
            <div>
              <h1 className="font-display text-[26px] font-black">开卡和充值</h1>
              <p className="mt-1 text-[12.5px] text-white/50">卡台的唯一归属页：平台档案、开卡/充值通道（API 或人工分开声明）、KYC 表单配置、起步金额、卡台充值汇率（阶梯区间）、台账与人工队列都在这里维护。商品付款汇率不在本页，在「财务 · 支付设置」。</p>
              {cardMsg ? <p aria-live="polite" className="mt-3 rounded-[14px] border border-white/15 bg-white/[0.05] p-3 text-[12.5px] font-semibold text-white/85">{cardMsg}</p> : null}

              <section aria-labelledby="card-applications-title" className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div><h2 id="card-applications-title" className="font-display text-[17px] font-black" style={{ color: GOLD_HI }}>开卡申请管理</h2><p className="mt-1 text-[11.5px] text-white/50">先快捷验收凭证。确认收款后可以手动录入卡片并发送交付邮件。</p></div>
                  <span className="rounded-full bg-black/35 px-3 py-1.5 text-[11px] font-black text-white/60">{filteredCardApplications.length} 笔</span>
                </div>
                <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="开卡申请状态筛选">
                  {(["待核验", "已支付", "已交付", "全部"] as const).map((status) => <button key={status} type="button" aria-pressed={applicationFilter === status} onClick={() => setApplicationFilter(status)} className={`rounded-full border px-3.5 py-1.5 text-[11.5px] font-black ${applicationFilter === status ? "border-[#c9a227] bg-[#c9a227] text-black" : "border-white/15 text-white/60"}`}>{status}</button>)}
                </div>
                <div className="mt-3 space-y-2">
                  {filteredCardApplications.map((row) => {
                    const checkKey = `card_apply:${row.id}`;
                    const result = quickChecks[checkKey];
                    return <article key={row.id} className="rounded-[16px] border border-white/[0.08] bg-black/30 p-3.5">
                      <div className="flex flex-wrap items-start gap-2">
                        <div className="min-w-0 flex-1"><p className="break-all text-[13px] font-black text-white">{row.id}</p><p className="mt-1 text-[12px] text-white/70">{row.holderName || "未填写申请人"} · <span className="break-all">{row.email}</span></p></div>
                        <span className={`rounded-full px-2.5 py-1 text-[10.5px] font-black ${row.status === "已交付" ? "bg-emerald-400/15 text-emerald-200" : row.status === "已支付" ? "bg-sky-400/15 text-sky-200" : "bg-amber-400/15 text-amber-200"}`}>{row.status}</span>
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-2 text-[11.5px] sm:grid-cols-4">
                        <div><p className="text-white/35">应付金额</p><p className="mt-0.5 font-black text-white">¥{row.dueYuan}</p></div><div><p className="text-white/35">支付状态</p><p className="mt-0.5 font-black text-white/80">{row.paymentStatus}</p></div><div><p className="text-white/35">卡台</p><p className="mt-0.5 font-black text-white/80">{row.platformKey}</p></div><div><p className="text-white/35">提交时间</p><p className="mt-0.5 font-bold text-white/65">{new Date(row.createdAt).toLocaleString()}</p></div>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {row.status === "已提交" && row.paymentStatus === "待核验" ? <button type="button" disabled={quickCheckingId === checkKey} onClick={async () => { setQuickCheckingId(checkKey); try { const response = await api.adminQuickVerifyCardProof({ kind: "card_apply", cardId: row.id }); setQuickChecks((current) => ({ ...current, [checkKey]: response })); } finally { setQuickCheckingId(""); } }} className="rounded-full border px-3.5 py-1.5 text-[11.5px] font-black disabled:opacity-40" style={{ borderColor: GOLD, color: GOLD_HI }}>{quickCheckingId === checkKey ? "验收中…" : "快捷验收"}</button> : null}
                        {row.status === "已支付" ? <button type="button" onClick={() => { setIssueCardApplication(row); setIssueCardForm({ cardNumber: "", expiry: "", cvv: "", note: "", providerCardId: "" }); }} className="rounded-full px-3.5 py-1.5 text-[11.5px] font-black text-black" style={{ background: GOLD }}>手动发卡</button> : null}
                        {row.status === "已支付" && row.fulfillmentStatus === "失败" ? <button type="button" onClick={async () => { const r = await api.adminRetryCardIssue({ applicationId: row.id }); setCardMsg(r.ok ? `已重试：${r.reason}` : r.reason); qc.invalidateQueries(); }} className="rounded-full border px-3.5 py-1.5 text-[11.5px] font-black" style={{ borderColor: GOLD, color: GOLD_HI }}>重新开卡（同一编号，不会开两张）</button> : null}
                        {row.status === "已支付" && row.fulfillmentStatus === "结果未知" ? <span className="rounded-full bg-red-400/15 px-3 py-1.5 text-[11px] font-bold text-red-200">上游结果不明：先到上游后台核对，再手动发卡</span> : null}
                        {row.status === "已支付" && row.fulfillmentStatus === "失败" ? <span className="text-[11px] text-amber-100/80">上游明确拒绝了开卡</span> : null}
                      </div>
                      {result ? <div className="mt-3 rounded-[13px] border border-white/10 bg-white/[0.035] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-[11.5px] font-black text-white">验收结果</p><span className={`rounded-full px-2.5 py-1 text-[10.5px] font-black ${result.verdict === "pass" ? "bg-emerald-400/15 text-emerald-200" : result.verdict === "fail" ? "bg-red-400/15 text-red-200" : "bg-amber-400/15 text-amber-200"}`}>{result.verdict === "pass" ? "建议确认收款" : result.verdict === "fail" ? "建议驳回" : "转人工核对"}</span></div><div className="mt-2 grid gap-2 sm:grid-cols-3">{result.checks.map((check) => <div key={check.key} className="rounded-[10px] bg-black/30 p-2.5"><p className={`text-[11px] font-black ${check.ok ? "text-emerald-200" : "text-red-200"}`}>{check.label} · {check.ok ? "通过" : "未通过"}</p><p className="mt-1 text-[10.5px] leading-relaxed text-white/45">{check.detail}</p></div>)}</div></div> : null}
                    </article>;
                  })}
                  {filteredCardApplications.length === 0 ? <p className="rounded-[14px] bg-black/25 p-4 text-[12px] text-white/45">{cardCenterQ.isPending ? "正在加载开卡申请…" : "当前筛选下没有开卡申请。"}</p> : null}
                </div>
              </section>

              <section aria-labelledby="card-recharges-title" className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div><h2 id="card-recharges-title" className="font-display text-[17px] font-black" style={{ color: GOLD_HI }}>充值申请管理</h2><p className="mt-1 text-[11.5px] text-white/50">核对付款凭证后确认收款。人工卡台到账后在这里完成充值。</p></div>
                  <span className="rounded-full bg-black/35 px-3 py-1.5 text-[11px] font-black text-white/60">{filteredCardRecharges.length} 笔</span>
                </div>
                <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="充值申请状态筛选">
                  {(["待核验", "已支付", "已交付", "全部"] as const).map((status) => <button key={status} type="button" aria-pressed={rechargeFilter === status} onClick={() => setRechargeFilter(status)} className={`rounded-full border px-3.5 py-1.5 text-[11.5px] font-black ${rechargeFilter === status ? "border-[#8ecfff] bg-[#8ecfff] text-black" : "border-white/15 text-white/60"}`}>{status}</button>)}
                </div>
                <div className="mt-3 space-y-2">
                  {filteredCardRecharges.map((row) => {
                    const checkKey = `card_recharge:${row.id}`;
                    const result = quickChecks[checkKey];
                    return <article key={row.id} className="rounded-[16px] border border-white/[0.08] bg-black/30 p-3.5">
                      <div className="flex flex-wrap items-start gap-2"><div className="min-w-0 flex-1"><p className="break-all text-[13px] font-black text-white">{row.id}</p><p className="mt-1 text-[12px] text-white/70">卡尾号 {row.cardLast4 || "—"} · <span className="break-all">{row.email || "未留邮箱"}</span></p></div><span className={`rounded-full px-2.5 py-1 text-[10.5px] font-black ${row.status === "已交付" ? "bg-emerald-400/15 text-emerald-200" : row.status === "已支付" ? "bg-sky-400/15 text-sky-200" : "bg-amber-400/15 text-amber-200"}`}>{row.status}</span></div>
                      <div className="mt-3 grid grid-cols-2 gap-2 text-[11.5px] sm:grid-cols-4"><div><p className="text-white/35">应付金额</p><p className="mt-0.5 font-black text-white">¥{row.dueYuan || row.amountCny}</p></div><div><p className="text-white/35">支付状态</p><p className="mt-0.5 font-black text-white/80">{row.paymentStatus}</p></div><div><p className="text-white/35">充值金额</p><p className="mt-0.5 font-black text-white/80">${row.amountUsd}</p></div><div><p className="text-white/35">提交时间</p><p className="mt-0.5 font-bold text-white/65">{new Date(row.createdAt).toLocaleString()}</p></div></div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {row.status === "已提交" && row.paymentStatus === "待核验" ? <button type="button" disabled={quickCheckingId === checkKey} onClick={async () => { setQuickCheckingId(checkKey); try { const response = await api.adminQuickVerifyCardProof({ kind: "card_recharge", cardId: row.id }); setQuickChecks((current) => ({ ...current, [checkKey]: response })); } finally { setQuickCheckingId(""); } }} className="rounded-full border border-[#8ecfff] px-3.5 py-1.5 text-[11.5px] font-black text-[#8ecfff] disabled:opacity-40">{quickCheckingId === checkKey ? "验收中…" : "快捷验收"}</button> : null}
                        {row.status === "已支付" ? <button type="button" onClick={() => openConfirm({ title: "确认充值到账", detail: `充值申请 ${row.id}\n卡尾号 ${row.cardLast4 || "—"}\n充值金额 $${row.amountUsd}\n客户邮箱 ${row.email || "未留邮箱"}`, actionLabel: "确认到账", requireReason: true, run: async (reason) => { const response = await api.adminManualCardComplete({ kind: "recharge", id: row.id, note: reason, secondConfirm: true }); setCardMsg(response.ok ? `充值 ${row.id} 已确认到账，卡尾号 ${response.cardLast4}` : response.reason); await qc.invalidateQueries({ queryKey: ["admin-cardcenter"] }); } })} className="rounded-full bg-[#8ecfff] px-3.5 py-1.5 text-[11.5px] font-black text-black">确认到账</button> : null}
                      </div>
                      {result ? <div className="mt-3 rounded-[13px] border border-white/10 bg-white/[0.035] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-[11.5px] font-black text-white">验收结果</p><span className={`rounded-full px-2.5 py-1 text-[10.5px] font-black ${result.verdict === "pass" ? "bg-emerald-400/15 text-emerald-200" : result.verdict === "fail" ? "bg-red-400/15 text-red-200" : "bg-amber-400/15 text-amber-200"}`}>{result.verdict === "pass" ? "建议确认收款" : result.verdict === "fail" ? "建议驳回" : "转人工核对"}</span></div><div className="mt-2 grid gap-2 sm:grid-cols-3">{result.checks.map((check) => <div key={check.key} className="rounded-[10px] bg-black/30 p-2.5"><p className={`text-[11px] font-black ${check.ok ? "text-emerald-200" : "text-red-200"}`}>{check.label} · {check.ok ? "通过" : "未通过"}</p><p className="mt-1 text-[10.5px] leading-relaxed text-white/45">{check.detail}</p></div>)}</div></div> : null}
                    </article>;
                  })}
                  {filteredCardRecharges.length === 0 ? <p className="rounded-[14px] bg-black/25 p-4 text-[12px] text-white/45">{cardCenterQ.isPending ? "正在加载充值申请…" : "当前筛选下没有充值申请。"}</p> : null}
                </div>
              </section>

              {issueCardApplication ? <div role="dialog" aria-modal="true" aria-label="手动发卡" className="fixed inset-0 z-[75] flex items-end justify-center bg-black/75 p-3 sm:items-center"><div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-[20px] border border-[#c9a227]/70 bg-[#17140d] p-5"><div className="flex items-start justify-between gap-3"><div><h2 className="font-display text-[18px] font-black" style={{ color: GOLD_HI }}>手动发卡</h2><p className="mt-1 text-[11.5px] text-white/50">{issueCardApplication.id} · {issueCardApplication.holderName} · {issueCardApplication.email}</p></div><button type="button" onClick={() => setIssueCardApplication(null)} className="rounded-full border border-white/20 px-3 py-1.5 text-[11px] font-bold text-white/65">关闭</button></div><div className="mt-4 grid gap-3 sm:grid-cols-2"><label className="block sm:col-span-2"><span className="text-[11px] font-bold text-white/60">卡号</span><input aria-label="手动发卡卡号" inputMode="numeric" autoComplete="off" value={issueCardForm.cardNumber} onChange={(event) => setIssueCardForm({ ...issueCardForm, cardNumber: event.target.value })} placeholder="输入 12 到 19 位卡号" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/45 px-3 py-2.5 text-[13px] text-white" /></label><label className="block"><span className="text-[11px] font-bold text-white/60">有效期 MM/YY</span><input aria-label="手动发卡有效期" autoComplete="off" value={issueCardForm.expiry} onChange={(event) => setIssueCardForm({ ...issueCardForm, expiry: event.target.value })} placeholder="09/29" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/45 px-3 py-2.5 text-[13px] text-white" /></label><label className="block"><span className="text-[11px] font-bold text-white/60">CVV</span><input aria-label="手动发卡CVV" inputMode="numeric" autoComplete="off" value={issueCardForm.cvv} onChange={(event) => setIssueCardForm({ ...issueCardForm, cvv: event.target.value })} placeholder="3 到 4 位" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/45 px-3 py-2.5 text-[13px] text-white" /></label><label className="block sm:col-span-2"><span className="text-[11px] font-bold text-white/60">上游卡片编号（选填）</span><input aria-label="上游卡片编号" value={issueCardForm.providerCardId} onChange={(event) => setIssueCardForm({ ...issueCardForm, providerCardId: event.target.value })} placeholder="在上游开的卡填它的 card_id，以后充值可以自动走上游" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/45 px-3 py-2.5 text-[13px] text-white" /></label><label className="block sm:col-span-2"><span className="text-[11px] font-bold text-white/60">备注</span><textarea aria-label="手动发卡备注" value={issueCardForm.note} onChange={(event) => setIssueCardForm({ ...issueCardForm, note: event.target.value })} rows={3} placeholder="可填写卡台记录或客户说明" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/45 px-3 py-2.5 text-[13px] text-white" /></label></div><p className="mt-3 text-[11px] leading-relaxed text-white/45">提交后会登记卡片，把申请标为已交付并向客户邮箱发送卡号信息。操作前还会再确认一次。</p><button type="button" onClick={() => { const application = issueCardApplication; const form = issueCardForm; openConfirm({ title: "确认手动发卡并发送邮件", detail: `开卡申请 ${application.id}\n持卡人 ${application.holderName}\n客户邮箱 ${application.email}\n卡尾号 ${form.cardNumber.replace(/[\s-]+/g, "").slice(-4) || "未填写"}\n有效期 ${form.expiry || "未填写"}`, actionLabel: "确认发卡", requireReason: false, run: async () => { const response = await api.adminManualIssueCard({ applicationId: application.id, cardNumber: form.cardNumber, expiry: form.expiry, cvv: form.cvv, note: form.note, providerCardId: form.providerCardId, secondConfirm: true }); setCardMsg(response.ok ? `开卡申请 ${application.id} 已交付，卡尾号 ${response.cardLast4}，邮件${response.emailSent ? "已发送" : "未发送"}` : response.reason); if (response.ok) setIssueCardApplication(null); await qc.invalidateQueries({ queryKey: ["admin-cardcenter"] }); } }); }} className="mt-4 w-full rounded-full px-5 py-2.5 text-[13px] font-black text-black" style={{ background: GOLD }}>进入二次确认</button></div></div> : null}

              <div className="mt-4 space-y-3">
                {(cardCenterQ.data?.platforms ?? []).map((p) => (
                  <div key={p.key} className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-display text-[15px] font-black">{p.name}</span>
                      <span className="text-[11px] text-white/45">系统码 {p.key}</span>
                      {cardCenterQ.data?.currentPlatformKey === p.key ? <span className="rounded-full px-2 py-0.5 text-[10px] font-black text-black" style={{ background: GOLD }}>当前在用</span> : null}
                      <span className="rounded-full px-2 py-0.5 text-[10px] font-black" style={{ background: "rgba(142,207,255,0.18)", color: "#8ecfff" }}>{p.status}</span>
                      <span className="text-[11px] text-white/55">测试 {p.testStatus}</span>
                    </div>
                    <p className="mt-1 text-[11.5px] text-white/60">开卡通道 {p.issueChannel === "api" ? "API 自动" : "人工"} · 充值通道 {p.fundChannel === "api" ? "API 自动" : "人工"} · 模式 {p.mode === "live" ? "正式模式" : "测试模式"} · 绑定实例 {p.instanceKey || "—"} · 充值起步 ¥{p.rechargeMinCny} · 开卡首充起步 ${p.openFirstMinUsd}</p>
                    <p className="mt-1 text-[11px] text-white/40">台账：申请 {p.stats.applications} · 已发卡 {p.stats.issued} · 充值 {p.stats.recharges}（到账 {p.stats.rechargeDelivered}）· KYC 字段 {p.kycFields.length} 个</p>
                    {p.instanceKey ? (() => { const instance = (instancesQ.data?.instances ?? []).find((row) => row.key === p.instanceKey); const providerData = providerDashboardQ.data?.find((row) => row.key === p.instanceKey)?.data; const isLiveOrbitcard = !!instance && instance.mode === "live" && `${instance.key} ${instance.name}`.toLowerCase().includes("orbitcard"); return <div className="mt-3 rounded-[14px] border border-white/[0.08] bg-black/30 p-3"><div className="flex flex-wrap items-center gap-2"><p className="text-[11.5px] font-black text-white">绑定接口：{instance?.name ?? p.instanceKey}</p><span className={`rounded-full px-2 py-0.5 text-[10px] font-black ${instance?.lastTestOk ? "bg-emerald-400/15 text-emerald-200" : "bg-amber-400/15 text-amber-200"}`}>{instance?.lastTestOk ? "连接正常" : instance?.testStatus || "未测试"}</span><span className="text-[10.5px] text-white/40">{instance?.mode === "live" ? "正式模式" : "测试模式"}</span></div>{isLiveOrbitcard ? <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-white/60"><span>Orbitcard 状态：{providerData?.ok ? "可用" : providerDashboardQ.isPending ? "读取中" : "暂不可用"}</span><span>可用余额：{providerData?.cardBalance ? `${providerData.cardBalance.available.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${providerData.cardBalance.currency}` : "暂未返回"}</span></div> : null}</div>; })() : <p className="mt-3 rounded-[12px] bg-black/25 px-3 py-2 text-[11px] font-bold text-white/40">当前未绑定接口，开卡和充值只能人工处理。</p>}
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button type="button" onClick={() => setPlatForm({ id: p.id, key: p.key, name: p.name, issueChannel: p.issueChannel, fundChannel: p.fundChannel, mode: p.mode, instanceKey: p.instanceKey, rechargeMinCny: p.rechargeMinCny, openFirstMinUsd: p.openFirstMinUsd })} className="rounded-full border px-3 py-1.5 text-[11.5px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>编辑平台</button>
                      <button type="button" onClick={() => setKycPlatKey(p.key)} className="rounded-full border border-white/20 px-3 py-1.5 text-[11.5px] font-bold text-white/75">配置 KYC</button>
                      {p.instanceKey ? <button type="button" onClick={async () => { const r = await api.adminTestInstance({ key: p.instanceKey }); setCardMsg(`接口测试 ${p.instanceKey}：${r.ok ? "通过" : "失败"} · ${r.reason}`); await Promise.all([qc.invalidateQueries({ queryKey: ["admin-instances"] }), qc.invalidateQueries({ queryKey: ["admin-provider-dashboard"] })]); }} className="rounded-full border border-[#8ecfff]/50 px-3 py-1.5 text-[11.5px] font-bold text-[#8ecfff]">测试连接</button> : null}
                      <button type="button" onClick={async () => { const r = await api.adminTestCardPlatform({ platformKey: p.key }); setCardMsg(`测试 ${p.name}：${r.reason}`); qc.invalidateQueries({ queryKey: ["admin-cardcenter"] }); }} className="rounded-full border border-white/20 px-3 py-1.5 text-[11.5px] font-bold text-white/75">测试卡台</button>
                      <button type="button" onClick={async () => { const r = await api.adminSetCardPlatformLifecycle({ platformKey: p.key, action: p.status === "enabled" ? "disable" : "enable" }); setCardMsg(r.ok ? `${p.name} 状态：${r.status}` : r.reason); qc.invalidateQueries({ queryKey: ["admin-cardcenter"] }); }} className="rounded-full border border-white/20 px-3 py-1.5 text-[11.5px] font-bold text-white/75">{p.status === "enabled" ? "停用" : "启用"}</button>
                      <button type="button" onClick={async () => { const r = await api.adminSetCardPlatformLifecycle({ platformKey: p.key, action: "set_current" }); setCardMsg(r.ok ? `已设为当前卡台：${p.name}（前台开卡/充值按此台的 KYC 与起步金额）` : r.reason); qc.invalidateQueries({ queryKey: ["admin-cardcenter"] }); }} className="rounded-full border border-white/20 px-3 py-1.5 text-[11.5px] font-bold text-white/75">设为当前台</button>
                    </div>
                  </div>
                ))}
                {(cardCenterQ.data?.platforms ?? []).length === 0 ? <p className="text-[12px] text-white/45">{cardCenterQ.isPending ? "加载中…" : "暂无卡台，请在下方新建。"}</p> : null}
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>{platForm.id ? `编辑卡台 ${platForm.key}` : "新建卡台"}</h2>
                <div className="mt-3 grid gap-2 md:grid-cols-3">
                  <label className="block"><span className="text-[11px] font-bold text-white/55">显示名（必填·唯一）</span><input aria-label="卡台显示名" value={platForm.name} onChange={(e)=>setPlatForm({...platForm, name: e.target.value})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  <label className="block"><span className="text-[11px] font-bold text-white/55">系统码（创建后不可改，留空自动生成）</span><input aria-label="卡台系统码" value={platForm.key} disabled={platForm.id > 0} onChange={(e)=>setPlatForm({...platForm, key: e.target.value})} placeholder="如 orbitcard-main" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white disabled:opacity-50" /></label>
                  <label className="block"><span className="text-[11px] font-bold text-white/55">绑定 API 实例</span><select aria-label="卡台绑定实例" value={platForm.instanceKey} onChange={(e)=>setPlatForm({...platForm, instanceKey: e.target.value})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="">不绑定（人工/未接）</option>{(instancesQ.data?.instances ?? []).map((ins) => <option key={ins.key} value={ins.key}>{ins.name} ({ins.key})</option>)}</select></label>
                  <label className="block"><span className="text-[11px] font-bold text-white/55">开卡通道</span><select aria-label="开卡通道" value={platForm.issueChannel} onChange={(e)=>setPlatForm({...platForm, issueChannel: e.target.value})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="api">API 自动开卡</option><option value="manual">人工开卡</option></select></label>
                  <label className="block"><span className="text-[11px] font-bold text-white/55">充值通道</span><select aria-label="充值通道" value={platForm.fundChannel} onChange={(e)=>setPlatForm({...platForm, fundChannel: e.target.value})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="api">API 自动充值</option><option value="manual">人工充值</option></select></label>
                  <label className="block"><span className="text-[11px] font-bold text-white/55">模式</span><select aria-label="卡台模式" value={platForm.mode} onChange={(e)=>setPlatForm({...platForm, mode: e.target.value})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="mock">测试模式</option><option value="live">正式模式</option></select></label>
                  <label className="block"><span className="text-[11px] font-bold text-white/55">充值起步（¥，低于直接拦截）</span><input aria-label="充值起步金额" type="number" value={platForm.rechargeMinCny} onChange={(e)=>setPlatForm({...platForm, rechargeMinCny: Number(e.target.value)})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  <label className="block"><span className="text-[11px] font-bold text-white/55">开卡首充起步（$，低于直接拦截）</span><input aria-label="开卡首充起步" value={platForm.openFirstMinUsd} onChange={(e)=>setPlatForm({...platForm, openFirstMinUsd: e.target.value})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                </div>
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={async () => { const r = await api.adminUpsertCardPlatform({ id: platForm.id || undefined, key: platForm.key || undefined, name: platForm.name, issueChannel: platForm.issueChannel as "api" | "manual", fundChannel: platForm.fundChannel as "api" | "manual", mode: platForm.mode, instanceKey: platForm.instanceKey, rechargeMinCny: Number(platForm.rechargeMinCny), openFirstMinUsd: platForm.openFirstMinUsd }); setCardMsg(r.ok ? `卡台已保存：${r.key}` : r.reason); if (r.ok) qc.invalidateQueries({ queryKey: ["admin-cardcenter"] }); }} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存卡台</button>
                  <button type="button" onClick={() => { setPlatForm({ id: 0, key: "", name: "", issueChannel: "api", fundChannel: "api", mode: "mock", instanceKey: "", rechargeMinCny: 0, openFirstMinUsd: "5" }); }} className="rounded-full border border-white/15 px-5 py-2.5 text-[13px] font-bold text-white/70">新建空白</button>
                </div>
                <p className="mt-2 text-[11px] text-white/40">起步金额会同步显示在前台虚拟卡页并在提交时由服务端拦截；切换当前台后，新申请按新台的 KYC 与起步金额走。</p>
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>KYC 表单配置</h2>
                <label className="mt-2 block max-w-xs"><span className="text-[11px] font-bold text-white/55">选择卡台</span><select aria-label="KYC选择卡台" value={kycPlatKey} onChange={(e)=>setKycPlatKey(e.target.value)} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white">{(cardCenterQ.data?.platforms ?? []).map((p) => <option key={p.key} value={p.key}>{p.name} ({p.key})</option>)}</select></label>
                <p className="mt-1 text-[11px] text-white/45">字段：key / 显示名 / 类型（text 文本 · date 日期 · select 下拉 · file 文件 · checkbox 勾选）/ 必填 / 校验（如 min:4、email）/ 排序 / 选项（select 用逗号分隔）。改配置只影响新申请，历史申请保留提交时的资料快照与当时的配置。</p>
                <div className="mt-3 space-y-2">
                  {kycRows.map((f, i) => (
                    <div key={i} className="flex flex-wrap items-end gap-2 rounded-[12px] border border-white/[0.08] bg-black/30 p-2.5">
                      <label className="block w-[130px]"><span className="text-[10px] font-bold text-white/50">字段 key</span><input aria-label={`KYC字段${i+1}key`} value={f.key} onChange={(e)=>{ const n=[...kycRows]; n[i]={...f,key:e.target.value}; setKycRows(n); }} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-2.5 py-2 text-[12px] text-white" /></label>
                      <label className="block w-[130px]"><span className="text-[10px] font-bold text-white/50">显示名</span><input aria-label={`KYC字段${i+1}显示名`} value={f.label} onChange={(e)=>{ const n=[...kycRows]; n[i]={...f,label:e.target.value}; setKycRows(n); }} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-2.5 py-2 text-[12px] text-white" /></label>
                      <label className="block w-[110px]"><span className="text-[10px] font-bold text-white/50">类型</span><select aria-label={`KYC字段${i+1}类型`} value={f.type} onChange={(e)=>{ const n=[...kycRows]; n[i]={...f,type:e.target.value}; setKycRows(n); }} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/70 px-2.5 py-2 text-[12px] text-white"><option value="text">text 文本</option><option value="date">date 日期</option><option value="select">select 下拉</option><option value="file">file 文件</option><option value="checkbox">checkbox 勾选</option></select></label>
                      <label className="flex items-center gap-1.5 pb-2 text-[11.5px] font-bold text-white/70"><input type="checkbox" aria-label={`KYC字段${i+1}必填`} checked={f.required} onChange={(e)=>{ const n=[...kycRows]; n[i]={...f,required:e.target.checked}; setKycRows(n); }} /> 必填</label>
                      <label className="block w-[110px]"><span className="text-[10px] font-bold text-white/50">校验</span><input aria-label={`KYC字段${i+1}校验`} value={f.validation} placeholder="min:4 / email" onChange={(e)=>{ const n=[...kycRows]; n[i]={...f,validation:e.target.value}; setKycRows(n); }} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-2.5 py-2 text-[12px] text-white" /></label>
                      <label className="block w-[70px]"><span className="text-[10px] font-bold text-white/50">排序</span><input aria-label={`KYC字段${i+1}排序`} type="number" value={f.order} onChange={(e)=>{ const n=[...kycRows]; n[i]={...f,order:Number(e.target.value)}; setKycRows(n); }} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-2.5 py-2 text-[12px] text-white" /></label>
                      <label className="block flex-1 min-w-[140px]"><span className="text-[10px] font-bold text-white/50">选项（select 用逗号分隔）</span><input aria-label={`KYC字段${i+1}选项`} value={f.options} onChange={(e)=>{ const n=[...kycRows]; n[i]={...f,options:e.target.value}; setKycRows(n); }} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-2.5 py-2 text-[12px] text-white" /></label>
                      <button type="button" onClick={()=>setKycRows(kycRows.filter((_,x)=>x!==i))} className="px-2 py-2 text-[11.5px] font-bold text-red-300">删字段</button>
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" onClick={()=>setKycRows([...kycRows, { key: "", label: "", type: "text", required: false, validation: "", order: kycRows.length + 1, options: "" }])} className="rounded-full border px-4 py-2 text-[12px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>+ 加字段</button>
                  <button type="button" onClick={async () => { const r = await api.adminSavePlatformKyc({ platformKey: kycPlatKey, fields: kycRows }); setCardMsg(r.ok ? `KYC 已保存（${r.fieldCount} 个字段），只影响新申请` : r.reason); if (r.ok) qc.invalidateQueries({ queryKey: ["admin-cardcenter"] }); }} className="rounded-full px-5 py-2 text-[12.5px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存 KYC（存快照）</button>
                </div>
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>卡台充值汇率（阶梯区间）</h2>
                <p className="mt-1 text-[11.5px] text-white/50">只用于卡充值/开卡首充：人民币金额落档（下含上不含）后，在该档汇率区间内锁定一个 4 位小数，应付 USDT = 人民币 ÷ 锁定汇率（4 位小数）。商品订单付款用的是财务页的「商品付款汇率」，两套互不读取。</p>
                {tierMsg ? <p className="mt-2 text-[12.5px] font-semibold" style={{ color: GOLD_HI }}>{tierMsg}</p> : null}
                <div className="mt-3 space-y-2">
                  {tiersDraft.map((t,i)=>(
                    <div key={i} className="flex flex-wrap items-end gap-2 rounded-[14px] border border-white/10 bg-black/30 p-3">
                      <label className="block flex-1 min-w-[120px]"><span className="text-[10px] font-bold text-white/50">档名</span><input aria-label={`汇率档${i+1}名`} value={t.label} onChange={(e)=>{ const n=[...tiersDraft]; n[i]={...t,label:e.target.value}; setTiersDraft(n); }} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/40 px-2.5 py-2 text-[12px] text-white" /></label>
                      <label className="block w-[100px]"><span className="text-[10px] font-bold text-white/50">下限 ¥（含）</span><input aria-label={`汇率档${i+1}下限`} type="number" value={t.minCny} onChange={(e)=>{ const n=[...tiersDraft]; n[i]={...t,minCny:Number(e.target.value)}; setTiersDraft(n); }} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/40 px-2.5 py-2 text-[12px] text-white" /></label>
                      <label className="block w-[100px]"><span className="text-[10px] font-bold text-white/50">上限 ¥（不含）</span><input aria-label={`汇率档${i+1}上限`} type="number" value={t.maxCny ?? ""} placeholder="∞" onChange={(e)=>{ const n=[...tiersDraft]; n[i]={...t,maxCny:e.target.value===""?null:Number(e.target.value)}; setTiersDraft(n); }} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/40 px-2.5 py-2 text-[12px] text-white" /></label>
                      <label className="block w-[110px]"><span className="text-[10px] font-bold text-white/50">汇率下限 4dp</span><input aria-label={`汇率档${i+1}汇率下限`} value={t.rateMin} placeholder="7.0901" onChange={(e)=>{ const n=[...tiersDraft]; n[i]={...t,rateMin:e.target.value}; setTiersDraft(n); }} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/40 px-2.5 py-2 text-[12px] text-white" /></label>
                      <label className="block w-[110px]"><span className="text-[10px] font-bold text-white/50">汇率上限 4dp</span><input aria-label={`汇率档${i+1}汇率上限`} value={t.rateMax} placeholder="7.1099" onChange={(e)=>{ const n=[...tiersDraft]; n[i]={...t,rateMax:e.target.value}; setTiersDraft(n); }} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/40 px-2.5 py-2 text-[12px] text-white" /></label>
                      <button type="button" aria-label={`上移汇率档${i+1}`} onClick={()=>{ if(i===0) return; const n=[...tiersDraft]; const a=n[i-1]!; n[i-1]=n[i]!; n[i]=a; setTiersDraft(n); }} className="px-2 py-2 text-white/70">↑</button>
                      <button type="button" aria-label={`下移汇率档${i+1}`} onClick={()=>{ if(i>=tiersDraft.length-1) return; const n=[...tiersDraft]; const a=n[i+1]!; n[i+1]=n[i]!; n[i]=a; setTiersDraft(n); }} className="px-2 py-2 text-white/70">↓</button>
                      <button type="button" onClick={()=>setTiersDraft(tiersDraft.filter((_,x)=>x!==i))} className="px-2 py-2 text-[11.5px] font-bold text-red-300">删档</button>
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" onClick={()=>setTiersDraft([...tiersDraft, { label: "新档", minCny: 0, maxCny: null, rateMin: "7.0001", rateMax: "7.0099", sortOrder: tiersDraft.length+1 }])} className="rounded-full border px-4 py-2 text-[12px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>+ 加一档</button>
                  <button type="button" onClick={async ()=>{ const r = await api.adminUpdateUsdtTiers({ tiers: tiersDraft.map((t, i) => ({ label: t.label, minCny: Number(t.minCny), maxCny: t.maxCny, rateFixed: null, rateMin: t.rateMin || null, rateMax: t.rateMax || null, sortOrder: i + 1 })) }); setTierMsg(r.ok ? "卡台充值汇率已保存（快照已存，只影响新单）" : r.reason); qc.invalidateQueries({ queryKey: ["admin-tiers"] }); }} className="rounded-full px-5 py-2 text-[12.5px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存阶梯（校验+快照）</button>
                  <button type="button" onClick={async ()=>{ const r = await api.adminPreviewTierRate({ cny: 5000 }); setTierMsg(r.ok ? `¥5000 试算：档「${r.tierLabel}」区间 [${r.rateMin}–${r.rateMax}]，锁定 ${r.rate}，应付 ${r.usdtAmount} USDT（=5000÷${r.rate}，4dp）` : r.reason); }} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-bold text-white/75">试算 ¥5000 锁价</button>
                </div>
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>人工队列（人工通道卡台）</h2>
                <p className="mt-1 text-[11px] text-white/45">开卡/充值通道为人工的卡台，付款确认后会进这里等待人工办结；办结需填备注 + 二次确认，办结后自动登记发卡/到账并发邮件。</p>
                <label className="mt-2 block max-w-md"><span className="text-[11px] font-bold text-white/55">办结备注（必填）</span><input aria-label="人工办结备注" value={manualNote} onChange={(e)=>setManualNote(e.target.value)} placeholder="如：已在卡台后台发卡 / 已充值" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[12px] text-white" /></label>
                <div className="mt-3 space-y-2">
                  {(cardCenterQ.data?.manualQueue ?? []).map((q) => (
                    <div key={`${q.kind}-${q.id}`} className="flex flex-wrap items-center gap-2 rounded-[12px] border border-white/[0.08] bg-black/30 p-3 text-[12px] text-white/75">
                      <span className="rounded-full px-2 py-0.5 text-[10px] font-black" style={{ background: "rgba(201,162,39,0.2)", color: GOLD_HI }}>{q.kind === "application" ? "开卡申请" : "充值"}</span>
                      <span className="flex-1">{q.id} · {q.label} · {q.platformKey} · 订单 {q.status} / 发货 {q.fulfillmentStatus}</span>
                      {q.kind === "application" ? <button type="button" disabled={q.status !== "已支付"} onClick={() => { const row = (cardCenterQ.data?.applications ?? []).find((a) => a.id === q.id); if (row) { setIssueCardApplication(row); setIssueCardForm({ cardNumber: "", expiry: "", cvv: "", note: "", providerCardId: "" }); } else setCardMsg(`在开卡申请列表里找不到 ${q.id}，请刷新后在列表里点「手动发卡」`); }} className="rounded-full border border-white/20 px-3 py-1.5 text-[11.5px] font-bold text-white/85 disabled:opacity-40">手动发卡（录入真实卡号）</button> : <button type="button" disabled={q.status !== "已支付"} onClick={() => openConfirm({ title: "确认人工办结", detail: `${q.kind === "application" ? "开卡申请" : "充值"} ${q.id}\n${q.label} · 卡台 ${q.platformKey}\n订单状态 ${q.status} / 发货 ${q.fulfillmentStatus}\n动作：人工办结`, actionLabel: "人工办结", initialReason: manualNote, run: async (reason) => { const r = await api.adminManualCardComplete({ kind: q.kind as "application" | "recharge", id: q.id, note: reason, secondConfirm: true }); setCardMsg(r.ok ? `已办结 ${q.id} → ${r.status}${r.cardLast4 ? ` · 卡尾号 ${r.cardLast4}` : ""}` : r.reason); qc.invalidateQueries({ queryKey: ["admin-cardcenter"] }); } })} className="rounded-full px-3 py-1.5 text-[11px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{q.status === "已支付" ? "人工办结" : "待付款确认"}</button>}
                    </div>
                  ))}
                  {(cardCenterQ.data?.manualQueue ?? []).length === 0 ? <p className="text-[12px] text-white/45">人工队列为空。</p> : null}
                </div>
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>统一台账（开卡 + 充值）</h2>
                  <span className="text-[11px] text-white/45">共 {ledgerQ.data?.total ?? 0} 条 · 点击任意行查看详情</span>
                </div>
                <p className="mt-1 text-[11px] text-white/45">三张原表已合并为一张：类型列区分开卡 / 充值，金额同时显示 CNY、USDT 与锁定汇率，外部凭证可搜。筛选在服务端组合生效（类型/卡台/状态/日期/搜索可叠加），顶部汇总按当前筛选集按卡台聚合。</p>
                <div className="mt-3 grid gap-2 md:grid-cols-6">
                  <label className="block"><span className="text-[10px] font-bold text-white/50">类型</span><select aria-label="台账类型筛选" value={ledgerType} onChange={(e)=>setLedgerType(e.target.value as "all"|"开卡"|"充值")} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/60 px-2.5 py-2 text-[12px] text-white"><option value="all">全部</option><option value="开卡">开卡</option><option value="充值">充值</option></select></label>
                  <label className="block"><span className="text-[10px] font-bold text-white/50">卡台</span><select aria-label="台账卡台筛选" value={ledgerPlatform} onChange={(e)=>setLedgerPlatform(e.target.value)} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/60 px-2.5 py-2 text-[12px] text-white"><option value="all">全部卡台</option>{(cardCenterQ.data?.platforms ?? []).map((p)=>(<option key={p.key} value={p.key}>{p.name} ({p.key})</option>))}</select></label>
                  <label className="block"><span className="text-[10px] font-bold text-white/50">状态</span><select aria-label="台账状态筛选" value={ledgerStatus} onChange={(e)=>setLedgerStatus(e.target.value)} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/60 px-2.5 py-2 text-[12px] text-white"><option value="all">全部状态</option><option value="已提交">已提交</option><option value="已支付">已支付</option><option value="已交付">已交付</option><option value="已退款">已退款</option></select></label>
                  <label className="block"><span className="text-[10px] font-bold text-white/50">起始日期</span><input aria-label="台账起始日期" type="date" value={ledgerDateFrom} onChange={(e)=>setLedgerDateFrom(e.target.value)} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/40 px-2.5 py-2 text-[12px] text-white" /></label>
                  <label className="block"><span className="text-[10px] font-bold text-white/50">结束日期</span><input aria-label="台账结束日期" type="date" value={ledgerDateTo} onChange={(e)=>setLedgerDateTo(e.target.value)} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/40 px-2.5 py-2 text-[12px] text-white" /></label>
                  <label className="block"><span className="text-[10px] font-bold text-white/50">搜索（邮箱/尾号/单号/凭证）</span><input aria-label="台账搜索" value={ledgerSearch} onChange={(e)=>setLedgerSearch(e.target.value)} placeholder="输入邮箱、尾号、单号或外部凭证" className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/40 px-2.5 py-2 text-[12px] text-white" /></label>
                </div>
                {(ledgerQ.data?.summary ?? []).length > 0 ? (
                  <div className="mt-3 grid gap-2 md:grid-cols-3">
                    {(ledgerQ.data?.summary ?? []).map((s)=>(
                      <div key={s.platformKey} className="rounded-[14px] border border-white/[0.08] bg-black/30 p-3">
                        <p className="text-[12px] font-black text-white/90">{s.platformName} <span className="text-white/40">({s.platformKey})</span></p>
                        <p className="mt-1 text-[11px] text-white/60">共 {s.total} 条 · 开卡 {s.opens} · 充值 {s.recharges} · 已交付 {s.delivered} · 合计 ¥{s.totalCny} / ${s.totalUsd}</p>
                      </div>
                    ))}
                  </div>
                ) : null}
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full min-w-[980px] text-left text-[12px] text-white/75">
                    <thead><tr className="text-white/40"><th className="py-2">类型</th><th>单号</th><th>卡台</th><th>申请人</th><th>卡尾号</th><th>金额</th><th>锁定汇率</th><th>状态</th><th>时间</th><th>外部凭证</th></tr></thead>
                    <tbody>
                      {(ledgerQ.data?.rows ?? []).map((r)=>(
                        <tr key={`${r.type}-${r.id}`} onClick={()=>setSelectedLedger({ id: r.id, type: r.type })} className="cursor-pointer border-t border-white/[0.06] hover:bg-white/[0.04]">
                          <td className="py-2"><span className="rounded-full px-2 py-0.5 text-[10px] font-black" style={{ background: r.type === "开卡" ? "rgba(201,162,39,0.2)" : "rgba(142,207,255,0.18)", color: r.type === "开卡" ? GOLD_HI : "#8ecfff" }}>{r.type}</span></td>
                          <td className="font-bold text-white/90">{r.id}</td>
                          <td>{r.platformName}<br/><span className="text-white/35">{r.platformKey}</span></td>
                          <td>{r.holderName || "—"}<br/><span className="text-white/40">{r.email || "—"}</span></td>
                          <td>{r.cardLast4 ? `•••• ${r.cardLast4}` : "—"}</td>
                          <td>¥{r.amountCny}<br/><span className="text-white/40">{r.amountUsdt ? `${r.amountUsdt} USDT` : `$${r.amountUsd}`}</span></td>
                          <td>{r.lockedRate ?? "—"}</td>
                          <td>{r.status}<br/><span className="text-white/35">{r.paymentStatus} / {r.fulfillmentStatus}</span></td>
                          <td>{new Date(r.createdAt).toLocaleString()}<br/><span className="text-white/35">{new Date(r.updatedAt).toLocaleString()}</span></td>
                          <td className="max-w-[160px] truncate">{r.externalRef || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {(ledgerQ.data?.rows ?? []).length === 0 ? <p className="mt-3 text-[12px] text-white/45">{ledgerQ.isPending ? "加载中…" : "当前筛选下暂无台账记录，调整类型/卡台/日期或清空搜索试试。"}</p> : null}
                </div>
              </div>
              {selectedLedger ? (
                <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-3 md:items-center" role="dialog" aria-label="台账详情">
                  <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-[20px] border border-white/15 bg-[#12100c] p-4">
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="font-display text-[16px] font-black" style={{ color: GOLD_HI }}>台账详情 · {selectedLedger.type} {selectedLedger.id}</h3>
                      <button type="button" onClick={()=>setSelectedLedger(null)} className="rounded-full border border-white/20 px-3 py-1.5 text-[12px] font-bold text-white/70">关闭</button>
                    </div>
                    {ledgerDetailQ.isPending ? <p className="mt-3 text-[12px] text-white/50">加载详情中…</p> : null}
                    {ledgerDetailQ.data?.row ? (
                      <div className="mt-3 space-y-3 text-[12px] text-white/75">
                        <div className="grid gap-2 md:grid-cols-3">
                          <p>类型：{ledgerDetailQ.data.row.type}</p><p>卡台：{ledgerDetailQ.data.row.platformName} ({ledgerDetailQ.data.row.platformKey})</p><p>申请人：{ledgerDetailQ.data.row.holderName} · {ledgerDetailQ.data.row.email}</p>
                          <p>卡尾号：{ledgerDetailQ.data.row.cardLast4 ? `•••• ${ledgerDetailQ.data.row.cardLast4}` : "—"}</p><p>金额：¥{ledgerDetailQ.data.row.amountCny} · {ledgerDetailQ.data.row.amountUsdt ? `${ledgerDetailQ.data.row.amountUsdt} USDT` : `$${ledgerDetailQ.data.row.amountUsd}`} · 汇率 {ledgerDetailQ.data.row.lockedRate ?? "—"}</p><p>状态：{ledgerDetailQ.data.row.status} / {ledgerDetailQ.data.row.paymentStatus} / {ledgerDetailQ.data.row.fulfillmentStatus} / 邮件 {ledgerDetailQ.data.row.emailStatus}</p>
                          <p>创建时间：{new Date(ledgerDetailQ.data.row.createdAt).toLocaleString()}</p><p>更新时间：{new Date(ledgerDetailQ.data.row.updatedAt).toLocaleString()}</p><p>外部凭证：{ledgerDetailQ.data.row.externalRef || "—"}</p>
                        </div>
                        <div className="rounded-[14px] border border-white/[0.08] bg-black/30 p-3">
                          <p className="font-black text-white/90">KYC 快照 {ledgerDetailQ.data.kycAllowed ? "" : "（无 kyc:read 权限，已隐藏）"}</p>
                          {ledgerDetailQ.data.kycAllowed ? <pre className="mt-2 max-h-[180px] overflow-auto whitespace-pre-wrap break-all text-[11px] text-white/60">{ledgerDetailQ.data.kycSnapshot || "{}"}</pre> : <p className="mt-1 text-white/45">当前密钥没有 kyc:read，无法查看 KYC 快照。需要所有者或带 kyc:read 的密钥。</p>}
                          {ledgerDetailQ.data.kycAllowed && ledgerDetailQ.data.kycConfig ? <p className="mt-2 text-[11px] text-white/40">当时配置：{ledgerDetailQ.data.kycConfig}</p> : null}
                        </div>
                        <div className="rounded-[14px] border border-white/[0.08] bg-black/30 p-3">
                          <p className="font-black text-white/90">支付凭证</p>
                          <p className="mt-1 text-white/60">凭证字段：{ledgerDetailQ.data.paymentProofField || "—"}</p>
                          {(ledgerDetailQ.data.paymentProofs ?? []).length === 0 ? <p className="mt-1 text-white/45">暂无支付核验凭证记录。</p> : (ledgerDetailQ.data.paymentProofs.map((p)=>(<p key={p.id} className="mt-1 text-white/60">#{p.id} {p.network} · {p.txid} · {p.amountUsdt} USDT · {p.confirmations} 确认 · {p.status}</p>)))}
                        </div>
                        <div className="rounded-[14px] border border-white/[0.08] bg-black/30 p-3">
                          <p className="font-black text-white/90">发卡 / 到账结果</p>
                          {ledgerDetailQ.data.card ? <p className="mt-1 text-white/60">卡尾号 •••• {ledgerDetailQ.data.card.last4} · 持卡人 {ledgerDetailQ.data.card.holderName} · 余额 ${ledgerDetailQ.data.card.balanceUsd} · 卡台 {ledgerDetailQ.data.card.platformKey} · 状态 {ledgerDetailQ.data.card.status}</p> : <p className="mt-1 text-white/45">暂无关联发卡记录（可能待人工或未交付）。</p>}
                        </div>
                        <div className="grid gap-3 md:grid-cols-2">
                          <div className="rounded-[14px] border border-white/[0.08] bg-black/30 p-3">
                            <p className="font-black text-white/90">相关邮件</p>
                            {(ledgerDetailQ.data.emailLogs ?? []).length === 0 ? <p className="mt-1 text-white/45">暂无关联邮件日志。</p> : (ledgerDetailQ.data.emailLogs.map((l)=>(<p key={l.id} className="mt-1 text-white/60">#{l.id} {l.templateKey} · {l.subject} · {l.status} · {new Date(l.createdAt).toLocaleString()}</p>)))}
                          </div>
                          <div className="rounded-[14px] border border-white/[0.08] bg-black/30 p-3">
                            <p className="font-black text-white/90">审计轨迹</p>
                            {(ledgerDetailQ.data.auditTrail ?? []).length === 0 ? <p className="mt-1 text-white/45">暂无审计记录。</p> : (ledgerDetailQ.data.auditTrail.map((a)=>(<p key={a.id} className="mt-1 text-white/60">#{a.id} {a.action} · {a.actor} · {new Date(a.createdAt).toLocaleString()}</p>)))}
                          </div>
                        </div>
                      </div>
                    ) : null}
                    {ledgerDetailQ.data && !ledgerDetailQ.data.ok ? <p className="mt-3 text-[12px] text-red-300">{ledgerDetailQ.data.reason}</p> : null}
                  </div>
                </div>
              ) : null}
            </div>
          )}

          {page === "gpt" && (
            <div>
              <h1 className="font-display text-[26px] font-black">旧版 GPT 订单</h1>
              <p className="mt-1 text-[12.5px] text-white/50">ChatGPT 和 Claude 订阅代充订单在这里跟进：查看执行进度，失败的单可以重新执行，需要人工的单点开核对登录信息再处理。</p>
              {gptMsg ? <p aria-live="polite" className="mt-3 rounded-[14px] border border-white/15 bg-white/[0.05] p-3 text-[12.5px] font-semibold text-white/85">{gptMsg}</p> : null}

              <section className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>GPT 代充已并入商品</h2>
                <p className="mt-1 text-[12px] leading-relaxed text-white/60">新的 GPT 代充是普通商品（品牌 ChatGPT），订单在「交易中心」处理，和其他商品一样。自动代充用的卡池、单笔上限、自动开卡参数，在「API 实例」里 Orbitcard 实例的高级设置中修改（card_ids、max_usd、auto_card_product_code、auto_card_initial_usd）。这里只保留合并之前的旧代充订单。</p>
              </section>

              <section aria-labelledby="gpt-orders-title" className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div><h2 id="gpt-orders-title" className="font-display text-[17px] font-black" style={{ color: GOLD_HI }}>代充订单</h2><p className="mt-1 text-[11.5px] text-white/50">按执行状态筛选，点击订单可查看详情与登录信息。</p></div>
                  <span className="rounded-full bg-black/35 px-3 py-1.5 text-[11px] font-black text-white/60">{(gptQ.data?.items ?? []).length} 笔</span>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <div className="flex flex-wrap gap-2" role="group" aria-label="代充订单状态筛选">
                    {["all", "待核验", "排队", "执行中", "成功", "失败", "需人工"].map((status) => <button key={status} type="button" aria-pressed={gptFilter === status} onClick={() => { setGptFilter(status); setGptSelected(new Set()); }} className={`rounded-full border px-3.5 py-1.5 text-[11.5px] font-black ${gptFilter === status ? "border-[#c9a227] bg-[#c9a227] text-black" : "border-white/15 text-white/60"}`}>{status === "all" ? "全部" : status}</button>)}
                  </div>
                  <input type="text" aria-label="搜索订单号、邮箱" value={gptSearch} onChange={(e) => setGptSearch(e.target.value)} placeholder="搜索订单号、邮箱" className="min-w-[180px] flex-1 rounded-full border border-white/15 bg-black/30 px-4 py-1.5 text-[12px] text-white placeholder-white/30 outline-none focus:border-[#c9a227]/60" />
                </div>
                {(() => {
                  const pendingAlipay = gptFilteredRows.filter((r: any) => r.paymentStatus === "待核验" && (r.paymentMethod || "").toLowerCase().includes("alipay"));
                  const selectedCount = gptSelected.size;
                  if (pendingAlipay.length === 0) return null;
                  return <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[14px] border border-white/10 bg-black/25 px-3 py-2">
                    <button type="button" onClick={() => { if (selectedCount === pendingAlipay.length) setGptSelected(new Set()); else setGptSelected(new Set(pendingAlipay.map((r: any) => r.id))); }} className="rounded-full border border-white/20 px-3 py-1 text-[11px] font-bold text-white/70">{selectedCount === pendingAlipay.length ? "取消全选" : `全选待核验 (${pendingAlipay.length})`}</button>
                    <button type="button" disabled={selectedCount === 0 || gptBatchVerifying} onClick={() => openConfirm({ title: `批量确认收款 (${selectedCount} 单)`, detail: `将批量确认以下 ${selectedCount} 笔支付宝订单已收款，确认后进入代充流程。`, actionLabel: "确认批量收款", requireReason: false, run: async () => { setGptBatchVerifying(true); try { let okCount = 0; for (const oid of gptSelected) { try { const resp = await (securityAdminApi as any).adminVerifyProof({ kind: "gpt_topup", cardId: oid, proofId: 0, disposition: "confirm", secondConfirm: true, note: "批量确认" }); if (resp.ok) okCount++; } catch {} } setGptMsg(`批量确认完成：${okCount}/${selectedCount} 成功`); setGptSelected(new Set()); await qc.invalidateQueries({ queryKey: ["admin-gpt"] }); } finally { setGptBatchVerifying(false); } } })} className="rounded-full px-4 py-1.5 text-[11px] font-black text-black disabled:opacity-40" style={{ background: GOLD }}>{gptBatchVerifying ? "处理中…" : `批量确认收款 (${selectedCount})`}</button>
                  </div>;
                })()}
                <div className="mt-3 space-y-2">
                  {gptFilteredRows.map((row: any) => {
                    const ful = row.fulfillmentStatus || "";
                    const pay = row.paymentStatus || "";
                    const tone = ful === "成功" ? "bg-emerald-400/15 text-emerald-200" : ful === "失败" ? "bg-red-400/15 text-red-200" : ful === "执行中" ? "bg-violet-400/15 text-violet-200" : ful === "需人工" ? "bg-rose-400/15 text-rose-200" : pay === "待核验" ? "bg-amber-400/15 text-amber-200" : ful === "排队" ? "bg-sky-400/15 text-sky-200" : "bg-white/10 text-white/60";
                    const label = pay === "待核验" ? "待核验" : ful || row.status;
                    const isPendingAlipay = pay === "待核验" && (row.paymentMethod || "").toLowerCase().includes("alipay");
                    const isFailed = ful === "失败";
                    const canAnalyzeGpt = (row.status === "已支付" || pay === "已确认" || pay === "已支付") && ful === "排队";
                    return (
                    <article key={row.id} className="rounded-[16px] border border-white/[0.08] bg-black/30 p-3.5">
                      <div className="flex flex-wrap items-start gap-2">
                        {isPendingAlipay ? <input type="checkbox" aria-label={`选择订单 ${row.id} 批量核验`} checked={gptSelected.has(row.id)} onChange={(e) => { const s = new Set(gptSelected); if (e.target.checked) s.add(row.id); else s.delete(row.id); setGptSelected(s); }} className="mt-1 h-4 w-4 accent-[#c9a227]" /> : null}
                        <div className="min-w-0 flex-1"><button type="button" onClick={() => { setGptDetailId(row.id); }} className="break-all text-left text-[13px] font-black text-white underline decoration-[#c9a227]/40 underline-offset-2">{row.id}</button><p className="mt-1 text-[12px] text-white/70"><span className="break-all">{row.email}</span> · {row.planName || row.planType}</p></div>
                        <span className={`rounded-full px-2.5 py-1 text-[10.5px] font-black ${tone}`}>{label}</span>
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-2 text-[11.5px] sm:grid-cols-4">
                        <div><p className="text-white/35">支付状态</p><p className="mt-0.5 font-black text-white/80">{row.paymentStatus}</p></div>
                        <div><p className="text-white/35">发货状态</p><p className="mt-0.5 font-black text-white/80">{row.fulfillmentStatus}</p></div>
                        <div><p className="text-white/35">应付金额</p><p className="mt-0.5 font-black text-white">¥{row.dueYuan}</p></div>
                        <div><p className="text-white/35">提交时间</p><p className="mt-0.5 font-bold text-white/65">{new Date(row.createdAt).toLocaleString()}</p></div>
                      </div>
                      {ful === "需人工" ? <p className="mt-3 rounded-[12px] border border-rose-400/30 bg-rose-400/10 px-3 py-2 text-[11.5px] font-bold text-rose-200">这一单需要人工看一眼，请点订单号查看详情核对登录信息，确认没问题再决定怎么处理。</p> : null}
                      {isFailed && row.errorMessage ? <p className="mt-3 text-[11.5px] text-red-300/90">失败原因：{row.errorMessage}</p> : null}
                      <div className="mt-3 rounded-[12px] border border-[#c9a227]/35 bg-black/25 px-3 py-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-[10.5px] font-black text-white/45">付款凭证{row.paymentMethod ? ` · ${row.paymentMethod}` : ""}</p>
                          {row.paymentProof ? <button type="button" aria-label={`复制订单 ${row.id} 的付款凭证`} onClick={async () => { try { await navigator.clipboard.writeText(row.paymentProof); setGptCopiedId(row.id); setTimeout(() => setGptCopiedId((cur) => (cur === row.id ? "" : cur)), 1600); } catch {} }} className="shrink-0 rounded-full border border-[#c9a227]/50 px-2.5 py-0.5 text-[10.5px] font-bold text-[#f2cf57]">{gptCopiedId === row.id ? "已复制 ✓" : "一键复制"}</button> : null}
                        </div>
                        {row.paymentProof ? <p className="mt-1.5 break-all font-mono text-[12.5px] font-bold leading-relaxed text-white">{row.paymentProof}</p> : <p className="mt-1.5 text-[12px] font-bold text-amber-200/80">未提交付款凭证</p>}
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button type="button" onClick={() => { setGptDetailId(row.id); }} className="rounded-full border px-3.5 py-1.5 text-[11.5px] font-black" style={{ borderColor: GOLD, color: GOLD_HI }}>查看详情</button>
                        {canAnalyzeGpt ? <button type="button" disabled={gptAnalyzingId === row.id} onClick={async () => { setGptAnalyzingId(row.id); try { const response = await gptAdminApi.adminAnalyzeGptFulfillment({ orderId: row.id }); setGptAnalysisState({ orderId: row.id, result: response, error: response.ok ? "" : (response.reason || "分析失败") }); } catch (error) { setGptAnalysisState({ orderId: row.id, result: null, error: orderActionRequestError(error) }); } finally { setGptAnalyzingId(""); } }} className="rounded-full bg-sky-500 px-3.5 py-1.5 text-[11.5px] font-black text-white disabled:opacity-40">{gptAnalyzingId === row.id ? "分析中…" : "优化分析"}</button> : null}
                        {pay === "待核验" ? <button type="button" disabled={gptVerifyingId === row.id} onClick={() => openConfirm({ title: "确认收款", detail: `订单 ${row.id}\n套餐 ${row.planName || row.planType}\n客户邮箱 ${row.email}\n应付 ¥${row.dueYuan}\n确认后这一单按已收款处理，进入代充流程。`, actionLabel: "确认收款", requireReason: false, run: async () => { setGptVerifyingId(row.id); try { const resp = await (securityAdminApi as any).adminVerifyProof({ kind: "gpt_topup", cardId: row.id, proofId: 0, disposition: "confirm", secondConfirm: true, note: "" }); setGptMsg(resp.ok ? `订单 ${row.id} 已确认收款` : resp.reason); if (resp.ok) await qc.invalidateQueries({ queryKey: ["admin-gpt"] }); } finally { setGptVerifyingId(""); } } })} className="rounded-full px-3.5 py-1.5 text-[11.5px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{gptVerifyingId === row.id ? "确认中…" : "验收确认"}</button> : null}
                        {isFailed ? <button type="button" disabled={gptRetryingId === row.id} onClick={() => openConfirm({ title: "重新执行这一单", detail: `订单 ${row.id}\n套餐 ${row.planName || row.planType}\n客户邮箱 ${row.email}\n失败原因 ${row.errorMessage || "未记录"}`, actionLabel: "确认重试", requireReason: false, run: async () => { setGptRetryingId(row.id); try { const response = await gptAdminApi.adminRetryGptSubscription({ orderId: row.id }); setGptMsg(response.ok ? `订单 ${row.id} 已重新排队，稍后可回来查看执行状态` : response.reason); await qc.invalidateQueries({ queryKey: ["admin-gpt"] }); } finally { setGptRetryingId(""); } } })} className="rounded-full px-3.5 py-1.5 text-[11.5px] font-black text-black disabled:opacity-40" style={{ background: GOLD }}>{gptRetryingId === row.id ? "重试中…" : "重新执行"}</button> : null}
                        {pay === "已确认" && ful !== "成功" && ful !== "已取消" ? <button type="button" disabled={gptMarkingId === row.id} onClick={() => openConfirm({ title: "标记这一单已完成", detail: `订单 ${row.id}\n套餐 ${row.planName || row.planType}\n客户邮箱 ${row.email}\n\n注意：这只是把系统状态标为已完成，不会触发 Orbit 充值。请确认你已在 Orbit 后台手动充好。`, actionLabel: "确认标记完成", requireReason: true, initialReason: "已在 Orbit 后台手动充好", run: async (reason) => { setGptMarkingId(row.id); try { const response = await gptAdminApi.adminMarkGptSubscriptionComplete({ orderId: row.id, note: reason }); setGptMsg(response.ok ? `订单 ${row.id} 已标记完成` : response.reason); if (response.ok) await qc.invalidateQueries({ queryKey: ["admin-gpt"] }); } finally { setGptMarkingId(""); } } })} className="rounded-full px-3.5 py-1.5 text-[11.5px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, #34d399, #10b981)` }}>{gptMarkingId === row.id ? "标记中…" : "标记完成"}</button> : null}
                        {ful !== "成功" && ful !== "已取消" && pay !== "已取消" ? <button type="button" disabled={gptCancellingId === row.id} onClick={() => openConfirm({ title: "取消这一单", detail: `订单 ${row.id}\n套餐 ${row.planName || row.planType}\n客户邮箱 ${row.email}\n应付 ¥${row.dueYuan}\n\n取消后这一单不再处理。如客户已付款，请先线下退款再取消。`, actionLabel: "确认取消订单", requireReason: false, run: async () => { setGptCancellingId(row.id); try { const response = await gptAdminApi.adminCancelGptSubscription({ orderId: row.id }); setGptMsg(response.ok ? `订单 ${row.id} 已取消` : response.reason); if (response.ok) await qc.invalidateQueries({ queryKey: ["admin-gpt"] }); } finally { setGptCancellingId(""); } } })} className="rounded-full border border-red-400/55 px-3.5 py-1.5 text-[11.5px] font-black text-red-200 disabled:opacity-40">{gptCancellingId === row.id ? "取消中…" : "取消订单"}</button> : null}
                      </div>
                    </article>
                    );
                  })}
                  {gptFilteredRows.length === 0 ? <p className="rounded-[14px] bg-black/25 p-4 text-[12px] text-white/45">{gptQ.isPending ? "正在加载代充订单…" : "当前筛选下没有代充订单。"}</p> : null}
                </div>
              </section>

              {gptDetailId ? <div role="dialog" aria-modal="true" aria-label="代充订单详情" className="fixed inset-0 z-[75] flex items-end justify-center bg-black/75 p-3 sm:items-center"><div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-[20px] border border-[#c9a227]/70 bg-[#17140d] p-5">
                <div className="flex items-start justify-between gap-3">
                  <div><h2 className="font-display text-[18px] font-black" style={{ color: GOLD_HI }}>订单详情</h2><p className="mt-1 break-all text-[11.5px] text-white/50">{gptDetailId}</p></div>
                  <button type="button" onClick={() => setGptDetailId(null)} className="rounded-full border border-white/20 px-3 py-1.5 text-[11px] font-bold text-white/65">关闭</button>
                </div>
                {gptDetailQ.isPending ? <p className="mt-4 text-[12px] text-white/50">加载详情中…</p> : null}
                {gptDetailQ.data && !gptDetailQ.data.ok ? <p className="mt-4 text-[12px] text-red-300">{gptDetailQ.data.reason}</p> : null}
                {gptDetailQ.data?.order ? (() => {
                  const detail = gptDetailQ.data.order;
                  const sessionPresent = gptDetailQ.data.sessionPresent;
                  const captchaUrl = gptDetailQ.data.captchaUrl;
                  return <div className="mt-4 space-y-3">
                    <div className="grid grid-cols-2 gap-2 text-[11.5px] sm:grid-cols-3">
                      <div><p className="text-white/35">客户邮箱</p><p className="mt-0.5 break-all font-black text-white/85">{detail.email}</p></div>
                      <div><p className="text-white/35">套餐</p><p className="mt-0.5 font-black text-white/85">{detail.planName}</p></div>
                      <div><p className="text-white/35">订单状态</p><p className="mt-0.5"><span className="rounded-full px-2 py-0.5 text-[10.5px] font-black bg-white/10 text-white/60">{detail.paymentStatus === "待核验" ? "待核验" : detail.fulfillmentStatus || detail.status}</span></p></div>
                      <div><p className="text-white/35">支付状态</p><p className="mt-0.5 font-black text-white/80">{detail.paymentStatus}</p></div>
                      <div><p className="text-white/35">发货状态</p><p className="mt-0.5 font-black text-white/80">{detail.fulfillmentStatus}</p></div>
                      <div><p className="text-white/35">应付金额</p><p className="mt-0.5 font-black text-white/80">¥{detail.dueYuan}{detail.usdtAmount ? ` · ${detail.usdtAmount} USDT` : ""}</p></div>
                      <div><p className="text-white/35">代付任务号</p><p className="mt-0.5 break-all font-bold text-white/65">{detail.taskNo || "—"}</p></div>
                      <div><p className="text-white/35">代付渠道</p><p className="mt-0.5 font-bold text-white/65">Orbitcard</p></div>
                      <div><p className="text-white/35">最后更新</p><p className="mt-0.5 font-bold text-white/65">{detail.updatedAt ? new Date(detail.updatedAt).toLocaleString() : "—"}</p></div>
                      {detail.paymentProof ? <div className="col-span-2 sm:col-span-3"><p className="text-white/35">付款凭证</p><p className="mt-0.5 break-all font-bold text-white/80" title={detail.paymentProof}>{detail.paymentProof} <button type="button" onClick={() => { try { navigator.clipboard.writeText(detail.paymentProof || ""); } catch {} }} className="ml-1 rounded-full border border-white/20 px-2 py-0.5 text-[10px] text-white/60">复制</button></p></div> : null}
                      {captchaUrl ? <div className="col-span-2 sm:col-span-3"><p className="text-white/35">人机验证链接</p><a href={safeHref(captchaUrl)} target="_blank" rel="noopener noreferrer" className="mt-0.5 block break-all font-bold underline decoration-[#f2cf57]/50 underline-offset-2" style={{ color: GOLD_HI }}>打开验证页面</a></div> : null}
                    </div>
                    {detail.errorMessage ? <p className="text-[11.5px] text-red-300/90">失败原因：{detail.errorMessage}</p> : null}
                    <div className="rounded-[14px] border border-white/[0.08] bg-black/30 p-3">
                      <p className="text-[12px] font-black text-white">客户登录信息</p>
                      <p className="mt-1 text-[11.5px] text-white/60">{sessionPresent ? "已提交，仅用于本单代付，后台不显示内容，发货结束后删除。" : "未提交或已删除。"}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {detail.paymentStatus === "待核验" ? <button type="button" disabled={gptVerifyingId === detail.id} onClick={() => { setGptDetailId(null); openConfirm({ title: "确认收款", detail: `订单 ${detail.id}\n套餐 ${detail.planName}\n客户邮箱 ${detail.email}\n应付 ¥${detail.dueYuan}\n确认后这一单按已收款处理，进入后续代充流程。`, actionLabel: "确认收款", requireReason: false, run: async (reason) => { setGptVerifyingId(detail.id); try { const response = await securityAdminApi.adminVerifyProof({ kind: "gpt_topup", cardId: detail.id, proofId: 0, disposition: "confirm", secondConfirm: true, note: reason }); setGptMsg(response.ok ? `订单 ${detail.id} 已确认收款` : response.reason); if (response.ok) await Promise.all([qc.invalidateQueries({ queryKey: ["admin-gpt"] }), qc.invalidateQueries({ queryKey: ["admin-gpt-detail"] }), qc.invalidateQueries({ queryKey: ["admin-verify"] }), qc.invalidateQueries({ queryKey: ["admin-trade"] })]); } catch (error) { setGptMsg(orderActionRequestError(error)); } finally { setGptVerifyingId(""); } } }); }} className="rounded-full px-4 py-2 text-[12px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{gptVerifyingId === detail.id ? "确认中…" : "确认收款"}</button> : null}
                      {detail.status === "failed" ? <button type="button" disabled={gptRetryingId === detail.id} onClick={() => { setGptDetailId(null); openConfirm({ title: "重新执行这一单", detail: `订单 ${detail.id}\n套餐 ${detail.planName}\n客户邮箱 ${detail.email}\n失败原因 ${detail.errorMessage || "未记录"}`, actionLabel: "确认重试", requireReason: false, run: async () => { setGptRetryingId(detail.id); try { const response = await gptAdminApi.adminRetryGptSubscription({ orderId: detail.id }); setGptMsg(response.ok ? `订单 ${detail.id} 已重新排队，稍后可回来查看执行状态` : response.reason); await qc.invalidateQueries({ queryKey: ["admin-gpt"] }); } finally { setGptRetryingId(""); } } }); }} className="rounded-full px-4 py-2 text-[12px] font-black text-black disabled:opacity-40" style={{ background: GOLD }}>{gptRetryingId === detail.id ? "重试中…" : "重新执行这一单"}</button> : null}
                      {detail.paymentStatus === "已确认" && detail.fulfillmentStatus !== "成功" && detail.fulfillmentStatus !== "已取消" ? <button type="button" disabled={gptMarkingId === detail.id} onClick={() => { setGptDetailId(null); openConfirm({ title: "标记这一单已完成", detail: `订单 ${detail.id}\n套餐 ${detail.planName}\n客户邮箱 ${detail.email}\n\n注意：这只是把系统状态标为已完成，不会触发 Orbit 充值。请确认你已在 Orbit 后台手动充好。`, actionLabel: "确认标记完成", requireReason: true, initialReason: "已在 Orbit 后台手动充好", run: async (reason) => { setGptMarkingId(detail.id); try { const response = await gptAdminApi.adminMarkGptSubscriptionComplete({ orderId: detail.id, note: reason }); setGptMsg(response.ok ? `订单 ${detail.id} 已标记完成` : response.reason); if (response.ok) await Promise.all([qc.invalidateQueries({ queryKey: ["admin-gpt"] }), qc.invalidateQueries({ queryKey: ["admin-gpt-detail"] })]); } finally { setGptMarkingId(""); } } }); }} className="rounded-full px-4 py-2 text-[12px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, #34d399, #10b981)` }}>{gptMarkingId === detail.id ? "标记中…" : "标记完成"}</button> : null}
                    </div>
                  </div>;
                })() : null}
              </div></div> : null}

              {gptAnalysisState ? <div role="dialog" aria-modal="true" aria-label="发货优化分析" className="fixed inset-0 z-[75] flex items-end justify-center bg-black/75 p-3 sm:items-center"><div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-[20px] border border-[#c9a227]/70 bg-[#17140d] p-5">
                <div><h2 className="font-display text-[18px] font-black" style={{ color: GOLD_HI }}>发货优化分析</h2><p className="mt-1 break-all text-[11.5px] text-white/50">{gptAnalysisState.orderId}</p></div>
                {(() => {
                  const analysisError = gptAnalysisState.error || (gptAnalysisState.result && !gptAnalysisState.result.ok ? gptAnalysisState.result.reason : "");
                  const analysis = gptAnalysisState.result?.analysis ?? null;
                  const recommendedKey = analysis ? gptRegionKey(analysis.recommendedRegion) : "";
                  const recommendedLabel = analysis ? gptRegionLabel(analysis.recommendedRegion) : "";
                  const suggestedCard = analysis && analysis.suggestedCardId !== null ? analysis.sufficientCards.find((card) => card.cardId === analysis.suggestedCardId) : undefined;
                  const regionRows = analysis ? [{ key: "philippines", label: "菲律宾", price: analysis.regionPrices.philippines }, { key: "chile", label: "智利", price: analysis.regionPrices.chile }] : [];
                  return <div className="mt-4 space-y-4">
                    {analysisError ? <p className="rounded-[12px] border border-red-400/40 bg-red-500/10 px-3 py-2.5 text-[12.5px] font-bold text-red-300">{analysisError}</p> : null}
                    {analysis ? <>
                      <div>
                        <p className="text-[12px] font-black text-white">推荐地区和价格</p>
                        <div className="mt-2 space-y-2">
                          {regionRows.map((regionRow) => {
                            const isRecommended = recommendedKey === regionRow.key;
                            return <div key={regionRow.key} className={`flex items-center justify-between gap-3 rounded-[12px] border px-3 py-2.5 ${isRecommended ? "border-[#c9a227] bg-[#c9a227]/15" : "border-white/10 bg-black/30"}`}>
                              <span className="flex items-center gap-2 text-[12.5px] font-black text-white/85">{regionRow.label}{isRecommended ? <span className="rounded-full bg-[#c9a227] px-2 py-0.5 text-[10px] font-black text-black">推荐</span> : null}</span>
                              <span className="text-[12.5px] font-black text-white">{regionRow.price === null ? "—" : formatUsdAmount(regionRow.price)}</span>
                            </div>;
                          })}
                        </div>
                        {analysis.recommendedRegion ? <p className="mt-2 text-[12.5px] font-bold text-white/80">推荐：{recommendedLabel}，约 {analysis.recommendedPrice === null ? "—" : formatUsdAmount(analysis.recommendedPrice)}</p> : null}
                      </div>
                      <div>
                        <p className="text-[12px] font-black text-white">推荐用卡</p>
                        {analysis.suggestedCardId !== null ? <p className="mt-1.5 text-[12.5px] font-bold text-white/80">卡 ID {analysis.suggestedCardId}，余额 {suggestedCard ? formatUsdAmount(suggestedCard.balance) : "—"}</p> : <p className="mt-1.5 text-[12.5px] text-white/60">暂无余额足够的卡。</p>}
                      </div>
                      <div>
                        <p className="text-[12px] font-black text-white">余额足够的卡</p>
                        {analysis.sufficientCards.length > 0 ? <div className="mt-2 space-y-1.5">{analysis.sufficientCards.map((card) => <p key={card.cardId} className="rounded-[10px] bg-black/40 px-3 py-2 text-[12px] font-bold text-white/80">卡 ID {card.cardId} · {formatUsdAmount(card.balance)}</p>)}</div> : <p className="mt-1.5 text-[12.5px] text-white/60">暂无。</p>}
                      </div>
                      {analysis.rechargeNeeded !== null && analysis.rechargeNeeded > 0 ? <p className="rounded-[12px] border border-amber-400/40 bg-amber-400/10 px-3 py-2.5 text-[12.5px] font-bold text-amber-200">需从账户划转 {formatUsdAmount(analysis.rechargeNeeded)} 充卡</p> : null}
                      <div>
                        <p className="text-[12px] font-black text-white">Orbit 账户余额</p>
                        <p className="mt-1.5 text-[12.5px] font-bold text-white/80">{analysis.accountBalance === null ? "—" : formatUsdAmount(analysis.accountBalance)}</p>
                        {analysis.lowBalanceWarning ? <p className="mt-1.5 text-[12.5px] font-black text-red-300">账户余额不足 $50，请及时充值</p> : null}
                      </div>
                      {analysis.exceedsAutoLimit ? <p className="rounded-[12px] border border-amber-400/40 bg-amber-400/10 px-3 py-2.5 text-[12.5px] font-bold text-amber-200">单笔花费超过 $18 自动上限，需要人工确认后再执行</p> : null}
                      {analysis.warnings.length > 0 ? <div><p className="text-[12px] font-black text-white">提醒</p><ul className="mt-2 list-disc space-y-1 pl-5 text-[12.5px] text-white/75">{analysis.warnings.map((warning, warningIndex) => <li key={`${warning}-${warningIndex}`}>{warning}</li>)}</ul></div> : null}
                    </> : null}
                    <div className="flex justify-end pt-1"><button type="button" onClick={() => setGptAnalysisState(null)} className="rounded-full px-4 py-2 text-[12px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>知道了</button></div>
                  </div>;
                })()}
              </div></div> : null}
            </div>
          )}

          {page === "coupons" && <CouponsAdmin />}
          {page === "gptauto" && <GptAutoAdmin />}

          {page === "settlements" && (
            <div>
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="font-display text-[26px] font-black">结算</h1>
                  <p className="mt-1 text-[12.5px] leading-relaxed text-white/50">结算单按版本审核。通过或驳回时会校验当前版本，避免重复处理。</p>
                </div>
                <div className="flex rounded-full border border-white/10 bg-white/[0.04] p-1">
                  <button type="button" onClick={() => setSettlementSection("payouts")} className={`rounded-full px-4 py-2 text-[12px] font-black ${settlementSection === "payouts" ? "bg-[#c9a227] text-black" : "text-white/65"}`}>待打款{pendingPayoutsQ.data?.count ? ` ${pendingPayoutsQ.data.count}` : ""}</button>
                  <button type="button" onClick={() => setSettlementSection("records")} className={`rounded-full px-4 py-2 text-[12px] font-black ${settlementSection === "records" ? "bg-[#c9a227] text-black" : "text-white/65"}`}>结算单</button>
                  <button type="button" onClick={() => setSettlementSection("costs")} className={`rounded-full px-4 py-2 text-[12px] font-black ${settlementSection === "costs" ? "bg-[#c9a227] text-black" : "text-white/65"}`}>成本管理</button>
                </div>
              </div>

              {settlementMsg ? <p role="status" aria-live="polite" className={`mt-3 rounded-[14px] border px-3.5 py-3 text-[12.5px] font-semibold ${settlementMsg.includes("失败") || settlementMsg.includes("请") || settlementMsg.includes("变化") ? "border-red-400/30 bg-red-500/10 text-red-200" : "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"}`}>{settlementMsg}</p> : null}

              {settlementSection === "payouts" ? <PendingPayouts /> : null}

              {settlementSection === "records" ? (
                <div>
                  <section aria-labelledby="manual-settlement-title" className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div><h2 id="manual-settlement-title" className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>手动发起</h2><p className="mt-1 text-[11.5px] text-white/50">选择起止日期后生成一张待审核结算单。</p></div>
                      <span className="rounded-full border border-amber-300/30 bg-amber-400/10 px-2.5 py-1 text-[10.5px] font-bold text-amber-200">人工审核</span>
                    </div>
                    <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                      <label className="block"><span className="text-[11px] font-bold text-white/55">周期开始</span><input aria-label="结算周期开始日期" type="date" value={settlementPeriod.start} onChange={(e) => setSettlementPeriod((current) => ({ ...current, start: e.target.value }))} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      <label className="block"><span className="text-[11px] font-bold text-white/55">周期结束</span><input aria-label="结算周期结束日期" type="date" value={settlementPeriod.end} onChange={(e) => setSettlementPeriod((current) => ({ ...current, end: e.target.value }))} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      <button type="button" disabled={settlementBusy} onClick={() => void (async () => {
                        if (!settlementPeriod.start || !settlementPeriod.end) { setSettlementMsg("请选择完整的结算周期"); return; }
                        const periodStart = new Date(`${settlementPeriod.start}T00:00:00`).getTime();
                        const periodEnd = new Date(`${settlementPeriod.end}T23:59:59.999`).getTime();
                        if (!Number.isFinite(periodStart) || !Number.isFinite(periodEnd) || periodEnd < periodStart) { setSettlementMsg("请检查结算周期，结束日期不能早于开始日期"); return; }
                        setSettlementBusy(true); setSettlementMsg("");
                        try {
                          const result = await settlementAdminApi.adminOpenSettlement({ periodStart, periodEnd });
                          if (!result.ok) { setSettlementMsg("发起结算失败，请稍后重试"); return; }
                          setSettlementMsg(`结算单已生成，共 ${result.itemCount} 笔明细`);
                          setSelectedSettlementId(result.id);
                          await qc.invalidateQueries({ queryKey: ["admin-settlements"] });
                        } catch { setSettlementMsg("发起结算失败，请检查网络后重试"); }
                        finally { setSettlementBusy(false); }
                      })()} className="w-full rounded-full px-5 py-2.5 text-[13px] font-black text-black disabled:opacity-50 sm:w-auto" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{settlementBusy ? "正在生成…" : "发起结算"}</button>
                    </div>
                  </section>

                  <section aria-labelledby="settlement-list-title" className="mt-4">
                    <div className="flex items-center justify-between gap-3"><h2 id="settlement-list-title" className="font-display text-[16px] font-black" style={{ color: GOLD_HI }}>结算单列表</h2><button type="button" onClick={() => void settlementsQ.refetch()} disabled={settlementsQ.isFetching} className="rounded-full border border-white/20 px-3.5 py-2 text-[11.5px] font-bold text-white/70 disabled:opacity-50">{settlementsQ.isFetching ? "刷新中…" : "刷新"}</button></div>
                    {settlementsQ.isPending ? <p className="mt-3 text-[12px] text-white/45">正在加载结算单…</p> : null}
                    {settlementsQ.isError ? <p className="mt-3 rounded-[14px] border border-red-400/30 bg-red-500/10 p-3 text-[12px] text-red-200">结算单加载失败，请刷新后重试。</p> : null}
                    <div className="mt-3 space-y-2.5">
                      {(settlementsQ.data?.settlements ?? []).map((settlement) => {
                        const status = settlementStatusMeta(settlement.status);
                        return <article key={settlement.id} className={`rounded-[18px] border p-4 ${selectedSettlementId === settlement.id ? "border-[#c9a227]/65 bg-[#c9a227]/[0.08]" : "border-white/10 bg-white/[0.04]"}`}>
                          <div className="flex flex-wrap items-start gap-2"><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><h3 className="break-all text-[13px] font-black text-white">{settlement.id}</h3><span className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-black ${status.className}`}>{status.label}</span></div><p className="mt-1 text-[11.5px] text-white/50">{formatSettlementDate(settlement.periodStart)} 至 {formatSettlementDate(settlement.periodEnd)} · 创建于 {formatOrderCreatedAt(settlement.createdAt)}</p></div><div className="flex flex-none gap-2"><button type="button" onClick={() => setSelectedSettlementId(settlement.id)} className="rounded-full border border-white/20 px-3 py-1.5 text-[11px] font-bold text-white/75">查看详情</button>{settlement.status === "pending_review" ? <button type="button" onClick={() => setSelectedSettlementId(settlement.id)} className="rounded-full px-3.5 py-1.5 text-[11px] font-black text-black" style={{ background: GOLD_HI }}>审核</button> : null}</div></div>
                          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4"><div className="rounded-[12px] bg-black/25 px-3 py-2"><p className="text-[10.5px] text-white/40">明细</p><p className="mt-0.5 text-[13px] font-black">{settlement.itemCount} 笔</p></div><div className="rounded-[12px] bg-black/25 px-3 py-2"><p className="text-[10.5px] text-white/40">总佣金</p><p className="mt-0.5 text-[13px] font-black text-amber-200">{formatCents(settlement.totalCommissionCents)}</p></div><div className="rounded-[12px] bg-black/25 px-3 py-2"><p className="text-[10.5px] text-white/40">总利润</p><p className={`mt-0.5 text-[13px] font-black ${settlement.totalProfitCents < 0 ? "text-red-200" : "text-emerald-200"}`}>{formatCents(settlement.totalProfitCents)}</p></div><div className="rounded-[12px] bg-black/25 px-3 py-2"><p className="text-[10.5px] text-white/40">审核</p><p className="mt-0.5 truncate text-[12px] font-bold">{settlement.reviewedBy || "—"}</p></div></div>
                        </article>;
                      })}
                      {!settlementsQ.isPending && !settlementsQ.isError && (settlementsQ.data?.settlements ?? []).length === 0 ? <p className="rounded-[16px] border border-dashed border-white/15 bg-black/20 px-4 py-7 text-center text-[12px] text-white/45">暂无结算单。选择周期后可手动发起。</p> : null}
                    </div>
                  </section>

                  {selectedSettlementId ? (
                    <section aria-labelledby="settlement-detail-title" className="mt-5 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                      <div className="flex items-center justify-between gap-3"><h2 id="settlement-detail-title" className="font-display break-all text-[16px] font-black" style={{ color: GOLD_HI }}>结算单详情 · {selectedSettlementId}</h2><button type="button" onClick={() => setSelectedSettlementId("")} className="flex-none text-[12px] font-bold text-white/50">关闭</button></div>
                      {settlementDetailQ.isPending ? <p className="mt-3 text-[12px] text-white/45">正在加载详情…</p> : null}
                      {settlementDetailQ.isError ? <p className="mt-3 rounded-[14px] border border-red-400/30 bg-red-500/10 p-3 text-[12px] text-red-200">详情加载失败，请刷新结算单后重试。</p> : null}
                      {settlementDetailQ.data ? (() => {
                        const detail = settlementDetailQ.data;
                        if (!detail.settlement) return <p className="mt-3 rounded-[14px] border border-red-400/30 bg-red-500/10 p-3 text-[12px] text-red-200">{detail.reason || "结算单不存在"}</p>;
                        const settlement = detail.settlement;
                        const status = settlementStatusMeta(settlement.status);
                        return <div className="mt-3">
                          <div className="flex flex-wrap items-center gap-2"><span className={`rounded-full border px-2.5 py-1 text-[11px] font-black ${status.className}`}>{status.label}</span><span className="text-[12px] text-white/60">周期 {formatSettlementDate(settlement.periodStart)} 至 {formatSettlementDate(settlement.periodEnd)}</span></div>
                          <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4"><div className="rounded-[14px] border border-white/[0.08] bg-black/25 p-3"><p className="text-[10.5px] text-white/40">总销售额</p><p className="mt-1 text-[16px] font-black">{formatCents(settlement.totalSalesCents)}</p></div><div className="rounded-[14px] border border-white/[0.08] bg-black/25 p-3"><p className="text-[10.5px] text-white/40">总成本</p><p className="mt-1 text-[16px] font-black">{formatCents(settlement.totalCostCents)}</p></div><div className="rounded-[14px] border border-white/[0.08] bg-black/25 p-3"><p className="text-[10.5px] text-white/40">总佣金</p><p className="mt-1 text-[16px] font-black text-amber-200">{formatCents(settlement.totalCommissionCents)}</p></div><div className="rounded-[14px] border border-white/[0.08] bg-black/25 p-3"><p className="text-[10.5px] text-white/40">总利润</p><p className={`mt-1 text-[16px] font-black ${settlement.totalProfitCents < 0 ? "text-red-200" : "text-emerald-200"}`}>{formatCents(settlement.totalProfitCents)}</p></div></div>
                          {settlement.status === "pending_review" ? <div className="mt-3 flex flex-wrap gap-2 rounded-[14px] border border-amber-300/20 bg-amber-400/[0.06] p-3"><button type="button" disabled={settlementBusy} onClick={() => openConfirm({ title: "审核通过这张结算单", detail: `结算单：${settlement.id}\n周期：${formatSettlementDate(settlement.periodStart)} 至 ${formatSettlementDate(settlement.periodEnd)}\n佣金：${formatCents(settlement.totalCommissionCents)}\n利润：${formatCents(settlement.totalProfitCents)}\n确认后将按当前版本关闭结算单。`, actionLabel: "确认审核通过", requireReason: false, run: async () => { setSettlementBusy(true); try { const result = await settlementAdminApi.adminCloseSettlement({ id: settlement.id, version: settlement.version }); setSettlementMsg(result.ok ? "结算单已审核通过并关闭" : "审核失败，版本可能已经变化，请刷新后重试"); if (result.ok) await Promise.all([qc.invalidateQueries({ queryKey: ["admin-settlements"] }), qc.invalidateQueries({ queryKey: ["admin-settlement-detail", settlement.id] })]); } catch { setSettlementMsg("审核失败，请检查网络后重试"); } finally { setSettlementBusy(false); } } })} className="rounded-full px-4 py-2 text-[12px] font-black text-black disabled:opacity-50" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>审核通过并推送给合作伙伴</button><button type="button" disabled={settlementBusy} onClick={() => openConfirm({ title: "驳回这张结算单", detail: `结算单：${settlement.id}\n周期：${formatSettlementDate(settlement.periodStart)} 至 ${formatSettlementDate(settlement.periodEnd)}\n请填写驳回原因，确认后将按当前版本提交。`, actionLabel: "确认驳回", requireReason: true, run: async (reason) => { setSettlementBusy(true); try { const result = await settlementAdminApi.adminRejectSettlement({ id: settlement.id, version: settlement.version, reason }); setSettlementMsg(result.ok ? "结算单已驳回" : "驳回失败，版本可能已经变化，请刷新后重试"); if (result.ok) await Promise.all([qc.invalidateQueries({ queryKey: ["admin-settlements"] }), qc.invalidateQueries({ queryKey: ["admin-settlement-detail", settlement.id] })]); } catch { setSettlementMsg("驳回失败，请检查网络后重试"); } finally { setSettlementBusy(false); } } })} className="rounded-full border border-red-400/50 bg-red-500/10 px-4 py-2 text-[12px] font-bold text-red-200 disabled:opacity-50">驳回</button></div> : null}

                          <div className="mt-5"><h3 className="text-[13px] font-black text-white">按合作伙伴汇总</h3><div className="mt-2 space-y-2">{detail.agents.map((agent) => <div key={agent.agentId} className="grid gap-1 rounded-[13px] border border-white/[0.08] bg-black/25 px-3 py-2.5 text-[12px] sm:grid-cols-[minmax(0,1fr)_100px_140px] sm:items-center"><p className="font-bold text-white">{agent.agentName}</p><p className="text-white/55"><span className="sm:hidden">笔数：</span>{agent.itemCount} 笔</p><p className="font-bold text-amber-200"><span className="sm:hidden">佣金小计：</span>{formatCents(agent.commissionCents)}</p></div>)}{detail.agents.length === 0 ? <p className="text-[12px] text-white/45">暂无合作伙伴汇总。</p> : null}</div></div>

                          <div className="mt-5"><h3 className="text-[13px] font-black text-white">结算明细</h3><div className="mt-2 space-y-2">{detail.items.map((item) => <div key={item.id} className="rounded-[14px] border border-white/[0.08] bg-black/25 p-3"><div className="flex flex-wrap items-start gap-2"><div className="min-w-0 flex-1"><p className="break-all text-[12.5px] font-black text-white">{item.orderId}</p><p className="mt-0.5 text-[11.5px] text-white/50">{item.agentName} · {item.specName || "未标规格"}</p></div><span className={`rounded-full px-2.5 py-1 text-[10.5px] font-black ${item.type === "refund" ? "bg-red-500/15 text-red-200" : "bg-emerald-500/15 text-emerald-200"}`}>{item.type === "refund" ? "退款" : "订单"}</span></div><div className="mt-2 grid grid-cols-3 gap-2 text-[11.5px]"><div><p className="text-white/35">销售额</p><p className="mt-0.5 font-bold text-white/80">{formatCents(item.saleCents)}</p></div><div><p className="text-white/35">成本</p><p className="mt-0.5 font-bold text-white/80">{formatCents(item.costCents)}</p></div><div><p className="text-white/35">佣金</p><p className="mt-0.5 font-bold text-amber-200">{formatCents(item.commissionCents)}</p></div></div></div>)}{detail.items.length === 0 ? <p className="text-[12px] text-white/45">暂无结算明细。</p> : null}</div></div>
                        </div>;
                      })() : null}
                    </section>
                  ) : null}
                </div>
              ) : settlementSection === "costs" ? (
                <section aria-labelledby="spec-costs-title" className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                  <div className="flex items-start justify-between gap-3"><div><h2 id="spec-costs-title" className="font-display text-[16px] font-black" style={{ color: GOLD_HI }}>规格成本</h2><p className="mt-1 text-[11.5px] leading-relaxed text-white/50">成本按规格保存，后续结算会据此计算利润。</p></div><button type="button" onClick={() => void specCostsQ.refetch()} disabled={specCostsQ.isFetching} className="flex-none rounded-full border border-white/20 px-3.5 py-2 text-[11.5px] font-bold text-white/70 disabled:opacity-50">{specCostsQ.isFetching ? "刷新中…" : "刷新"}</button></div>
                  {specCostsQ.isPending ? <p className="mt-3 text-[12px] text-white/45">正在加载规格成本…</p> : null}
                  {specCostsQ.isError ? <p className="mt-3 rounded-[14px] border border-red-400/30 bg-red-500/10 p-3 text-[12px] text-red-200">成本列表加载失败，请刷新后重试。</p> : null}
                  <div className="mt-3 space-y-2.5">{(specCostsQ.data?.costs ?? []).map((cost) => <div key={cost.specId} className="grid gap-3 rounded-[16px] border border-white/[0.08] bg-black/25 p-3 sm:grid-cols-[minmax(0,1fr)_160px_auto] sm:items-end"><div><p className="text-[13px] font-black text-white">{cost.specName}</p><p className="mt-0.5 text-[11.5px] text-white/45">{cost.brandName} · 规格 #{cost.specId}{cost.updatedAt ? ` · 更新于 ${formatOrderCreatedAt(cost.updatedAt)}` : ""}</p></div><label className="block"><span className="text-[11px] font-bold text-white/50">当前成本</span><div className="mt-1 flex items-center rounded-[11px] border border-white/15 bg-black/40 px-3"><span className="text-[12px] text-white/45">¥</span><input aria-label={`${cost.specName}成本`} type="number" min="0" step="0.01" value={costDrafts[cost.specId] ?? (cost.costCents / 100).toFixed(2)} onChange={(e) => setCostDrafts((current) => ({ ...current, [cost.specId]: e.target.value }))} className="min-w-0 flex-1 bg-transparent px-1 py-2.5 text-[13px] text-white outline-none" /></div></label><button type="button" disabled={costSavingId === cost.specId} onClick={() => void (async () => { const raw = costDrafts[cost.specId] ?? (cost.costCents / 100).toFixed(2); const yuan = Number(raw); if (!Number.isFinite(yuan) || yuan < 0) { setSettlementMsg(`请检查 ${cost.specName} 的成本金额`); return; } setCostSavingId(cost.specId); setSettlementMsg(""); try { const result = await settlementAdminApi.adminSetSpecCost({ specId: cost.specId, costCents: Math.round(yuan * 100) }); if (!result.ok) { setSettlementMsg(`${cost.specName} 成本保存失败`); return; } setCostDrafts((current) => { const next = { ...current }; delete next[cost.specId]; return next; }); setSettlementMsg(`${cost.specName} 成本已保存`); await qc.invalidateQueries({ queryKey: ["admin-spec-costs"] }); } catch { setSettlementMsg(`${cost.specName} 成本保存失败，请检查网络后重试`); } finally { setCostSavingId(null); } })()} className="w-full rounded-full px-4 py-2.5 text-[12px] font-black text-black disabled:opacity-50 sm:w-auto" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{costSavingId === cost.specId ? "保存中…" : "保存"}</button></div>)}{!specCostsQ.isPending && !specCostsQ.isError && (specCostsQ.data?.costs ?? []).length === 0 ? <p className="rounded-[16px] border border-dashed border-white/15 bg-black/20 px-4 py-7 text-center text-[12px] text-white/45">暂无可管理的规格成本。</p> : null}</div>
                </section>
              ) : null}
            </div>
          )}

          {page === "settlementmethods" && (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div><h1 className="font-display text-[26px] font-black">结算方式</h1><p className="mt-1 text-[12.5px] text-white/50">合作伙伴在结算确认时可选的打款方式在这里维护，启用的才会出现在合作伙伴的下拉选择里。</p></div>
                <button type="button" onClick={() => { resetSettlementMethodForm(); setSettlementLibraryMsg(""); setSettlementMethodModalOpen(true); }} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>新建结算方式</button>
              </div>
              {settlementLibraryMsg ? <p className="mt-3 rounded-[14px] border border-white/10 bg-white/[0.04] p-3 text-[12.5px] text-white/75">{settlementLibraryMsg}</p> : null}
              {settlementMethodsQ.isPending ? <p className="mt-4 text-[12px] text-white/45">正在读取结算方式…</p> : null}
              {settlementMethodsQ.isError ? <p className="mt-4 rounded-[14px] border border-red-400/30 bg-red-500/10 p-3 text-[12px] text-red-200">结算方式加载失败，请刷新后重试。</p> : null}
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                {(settlementMethodsQ.data?.methods ?? []).map((method) => (
                  <div key={method.id} className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
                    <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><p className="font-display text-[15px] font-black">{method.name}</p><div className="mt-2 flex flex-wrap gap-2"><span className="rounded-full border border-white/15 px-2.5 py-1 text-[10.5px] font-bold text-white/60">排序 {method.sortOrder}</span><span className={`rounded-full px-2.5 py-1 text-[10.5px] font-black ${method.isActive ? "bg-emerald-500/15 text-emerald-200" : "bg-white/10 text-white/45"}`}>{method.isActive ? "启用中" : "已停用"}</span></div>{method.description ? <p className="mt-2 text-[12px] leading-relaxed text-white/55">{method.description}</p> : null}</div></div>
                    <div className="mt-4 flex flex-wrap gap-2"><button type="button" onClick={() => editSettlementMethod(method)} className="rounded-full border px-4 py-2 text-[12px] font-black" style={{ borderColor: GOLD, color: GOLD_HI }}>编辑</button><button type="button" onClick={() => void (async () => { const r = await settlementRefineAdminApi.adminSaveSettlementMethod({ id: method.id, name: method.name, description: method.description ?? "", sortOrder: method.sortOrder, isActive: method.isActive ? 0 : 1 }); setSettlementLibraryMsg(r.ok ? (method.isActive ? "已停用" : "已启用") : (r.reason || "操作失败")); if (r.ok) await qc.invalidateQueries({ queryKey: ["admin-settlement-methods"] }); })()} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-bold text-white/75">{method.isActive ? "停用" : "启用"}</button><button type="button" onClick={() => openConfirm({ title: "删除结算方式", detail: `确认删除「${method.name}」？`, actionLabel: "确认删除", requireReason: false, run: async () => { const r = await settlementRefineAdminApi.adminDeleteSettlementMethod({ id: method.id }); setSettlementLibraryMsg(r.ok ? "结算方式已删除" : (r.reason || "删除失败")); if (r.ok) await qc.invalidateQueries({ queryKey: ["admin-settlement-methods"] }); } })} className="rounded-full border border-red-400/45 px-4 py-2 text-[12px] font-bold text-red-300">删除</button></div>
                  </div>
                ))}
              </div>
              {!settlementMethodsQ.isPending && !settlementMethodsQ.isError && (settlementMethodsQ.data?.methods ?? []).length === 0 ? <div className="mt-4 rounded-[18px] border border-dashed border-white/15 p-6 text-center"><p className="text-[13px] font-bold text-white/70">还没有结算方式</p><p className="mt-1 text-[12px] text-white/45">先创建一个，合作伙伴确认结算单时就能选择。</p></div> : null}
            </div>
          )}

          {page === "wholesalers" && (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div><h1 className="font-display text-[26px] font-black">批发商</h1><p className="mt-1 text-[12.5px] text-white/50">卡券批发账户：USDT 预付款模式。批发商用 API Key 按批发价自动采购扣款（默认折扣价；总开关打开后可以按商品定专属价或不卖）。</p></div>
                <button type="button" onClick={() => { resetWholesalerForm(); setWholesalerMsg(""); setNewWholesalerKey(""); setWholesalerModalOpen(true); }} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>新建批发商</button>
              </div>
              {wholesalerMsg ? <p className="mt-3 rounded-[14px] border border-white/10 bg-white/[0.04] p-3 text-[12.5px] text-white/75">{wholesalerMsg}</p> : null}
              {newWholesalerKey ? (
                <div className="mt-3 rounded-[18px] border p-4" style={{ borderColor: "rgba(201,162,39,0.55)", background: "rgba(201,162,39,0.07)" }}>
                  <p className="text-[13px] font-black" style={{ color: GOLD_HI }}>API Key（只显示一次，请立即复制保存）</p>
                  <p className="mt-1 text-[12px] text-white/55">{newWholesalerKeyFor ? `批发商：${newWholesalerKeyFor}` : ""} 重新生成后旧 Key 立刻失效。</p>
                  <div className="mt-2 flex items-center gap-2">
                    <code className="flex-1 break-all rounded-[10px] bg-black/50 px-3 py-2 text-[13px] font-mono text-white">{newWholesalerKey}</code>
                    <button type="button" onClick={() => { void navigator.clipboard.writeText(newWholesalerKey); }} className="flex-none rounded-full border px-4 py-2 text-[12px] font-black" style={{ borderColor: GOLD, color: GOLD_HI }}>复制</button>
                    <button type="button" onClick={() => { setNewWholesalerKey(""); setNewSupplyCode(""); setNewWholesalerKeyFor(""); }} className="flex-none text-[12px] font-bold text-white/50">我已保存</button>
                  </div>
                  {newSupplyCode ? <>
                    <p className="mt-3 text-[13px] font-black" style={{ color: GOLD_HI }}>供货码（对方也是 Q站 店主时，把这串发给他）</p>
                    <p className="mt-1 text-[12px] text-white/55">对方贴到后台「进货 › 拿货」，就能看到你的商品、一键上架。对方转 U 到你自己的地址，你在这里给他加余额；钱不经过平台。同样只显示一次。</p>
                    <div className="mt-2 flex items-center gap-2">
                      <code className="flex-1 break-all rounded-[10px] bg-black/50 px-3 py-2 text-[13px] font-mono text-white">{newSupplyCode}</code>
                      <button type="button" onClick={() => { void navigator.clipboard.writeText(newSupplyCode); }} className="flex-none rounded-full border px-4 py-2 text-[12px] font-black" style={{ borderColor: GOLD, color: GOLD_HI }}>复制</button>
                    </div>
                  </> : null}
                </div>
              ) : null}
              <section className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>批发设置</h2>
                <p className="mt-1 text-[11.5px] leading-relaxed text-white/45">批发合作联系方式和批发商自助充值用的收款信息。保存后前台合作中心的批发合作页和批发商后台会实时读取，推特号留空时前台显示暂未设置。</p>
                {wsSettingsMsg ? <p role="status" aria-live="polite" className="mt-2 text-[12px] font-semibold" style={{ color: GOLD_HI }}>{wsSettingsMsg}</p> : null}
                <div className="mt-3 grid gap-2 md:grid-cols-2">
                  {WHOLESALER_SETTING_FIELDS.map(([k, label]) => (
                    <label key={k} className="block"><span className="text-[11px] font-bold text-white/55">{label}</span><span className="mt-1 flex gap-2"><input aria-label={label} value={wsSettingsDraft[k] ?? ""} onChange={(event) => { settingDirtyKeys.current.add(k); setWsSettingsDraft((current) => ({ ...current, [k]: event.target.value })); }} placeholder={k === "wholesaler_contact_twitter" ? "例如 yourname" : k === "wholesaler_usdt_network" ? "plasma" : k === "wholesaler_min_recharge_usdt" ? "例如 10" : ""} className="flex-1 rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[12.5px] text-white" /><button type="button" onClick={() => void saveWsSetting(k, label)} className="flex-none rounded-full border px-3 py-1.5 text-[11px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>保存</button></span></label>
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-white/10 bg-black/30 p-3">
                  <div className="min-w-0"><p className="text-[12.5px] font-black text-white/85">批发单品定价总开关：<span className={wsPriceSwitchOn ? "text-emerald-300" : "text-white/55"}>{wsPriceSwitchOn ? "开" : "关"}</span></p><p className="mt-0.5 text-[11px] text-white/45">关着时所有商品按默认折扣卖（和以前一样）；打开后各批发商「商品定价」里的设置生效。</p></div>
                  <button type="button" onClick={toggleWsPriceSwitch} className="flex-none rounded-full border px-4 py-2 text-[12px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>{wsPriceSwitchOn ? "关闭" : "打开"}</button>
                </div>
              </section>
              {wholesalersQ.isPending ? <p className="mt-4 text-[12px] text-white/45">正在读取批发商…</p> : null}
              {wholesalersQ.isError ? <p className="mt-4 rounded-[14px] border border-red-400/30 bg-red-500/10 p-3 text-[12px] text-red-200">批发商加载失败，请刷新后重试。</p> : null}
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                {(wholesalersQ.data?.wholesalers ?? []).map((w) => (
                  <div key={w.id} className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
                    {w.boundShop ? <p className="mb-1 text-[11.5px] font-bold text-white/55">接在店铺：{w.boundShopName || w.boundShop}（{w.boundShop}）。换 Key 以后可以接到别的店。</p> : null}
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="font-display text-[15px] font-black">{w.name}</p>
                        {w.contact ? <p className="mt-1 text-[12px] text-white/55">{w.contact}</p> : null}
                        <div className="mt-2 flex flex-wrap gap-2">
                          <span className="rounded-full border border-white/15 px-2.5 py-1 text-[10.5px] font-bold text-white/60">默认折扣 {w.discountPct}%</span>
                          <span className="rounded-full border border-white/15 px-2.5 py-1 text-[10.5px] font-bold text-white/60">下单限流 {w.rateLimitPerMin}/分钟</span>
                          <span className={`rounded-full px-2.5 py-1 text-[10.5px] font-black ${w.isActive ? "bg-emerald-500/15 text-emerald-200" : "bg-white/10 text-white/45"}`}>{w.isActive ? "启用中" : "已停用"}</span>
                        </div>
                        <p className="mt-2 text-[14px] font-black" style={{ color: GOLD_HI }}>余额 {w.balanceUsdt} U</p>
                      </div>
                    </div>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button type="button" onClick={() => editWholesaler(w)} className="rounded-full border px-4 py-2 text-[12px] font-black" style={{ borderColor: GOLD, color: GOLD_HI }}>编辑</button>
                      <button type="button" onClick={() => { setRechargeForm({ wholesalerId: w.id, wholesalerName: w.name, amountUsdt: "", note: "" }); setWholesalerMsg(""); setRechargeModalOpen(true); }} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-bold text-white/75">充值</button>
                      <button type="button" onClick={() => { setLedgerWholesaler(w); setWholesalerLedgerPage(1); }} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-bold text-white/75">流水</button>
                      <button type="button" onClick={() => setPricesWholesaler(w)} className="rounded-full border px-4 py-2 text-[12px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>商品定价</button>
                      <button type="button" onClick={() => void (async () => { const r = await wholesalerAdminApi.adminUpdateWholesaler({ id: w.id, isActive: w.isActive ? 0 : 1 }); setWholesalerMsg(r.ok ? (w.isActive ? "已停用" : "已启用") : (r.reason || "操作失败")); if (r.ok) await qc.invalidateQueries({ queryKey: ["admin-wholesalers"] }); })()} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-bold text-white/75">{w.isActive ? "停用" : "启用"}</button>
                      <button type="button" onClick={() => openConfirm({ title: "重新生成 API Key", detail: `批发商「${w.name}」的新 Key 生成后，旧 Key 立刻失效。请确保对方已准备好更新。`, actionLabel: "确认生成", requireReason: false, run: async () => { const r = await wholesalerAdminApi.adminRegenerateWholesalerKey({ id: w.id }); if (r.ok && r.apiKey) { setNewWholesalerKey(r.apiKey); setNewSupplyCode(r.supplyCode ?? ""); setNewWholesalerKeyFor(w.name); setWholesalerMsg("新 API Key 已生成（只显示一次）"); } else { setWholesalerMsg(r.reason || "生成失败"); } } })} className="rounded-full border border-red-400/45 px-4 py-2 text-[12px] font-bold text-red-300">换 Key</button>
                    </div>
                  </div>
                ))}
              </div>
              {pricesWholesaler ? <WholesalerPricesAdmin key={pricesWholesaler.id} wholesaler={pricesWholesaler} others={wholesalersQ.data?.wholesalers ?? []} onClose={() => setPricesWholesaler(null)} /> : null}
              {!wholesalersQ.isPending && !wholesalersQ.isError && (wholesalersQ.data?.wholesalers ?? []).length === 0 ? <div className="mt-4 rounded-[18px] border border-dashed border-white/15 p-6 text-center"><p className="text-[13px] font-bold text-white/70">还没有批发商</p><p className="mt-1 text-[12px] text-white/45">创建一个批发商账户，生成 API Key 后对方即可接入采购。</p></div> : null}

              {ledgerWholesaler ? (
                <section className="mt-5 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="font-display text-[16px] font-black" style={{ color: GOLD_HI }}>余额流水 · {ledgerWholesaler.name}</h2>
                    <button type="button" onClick={() => setLedgerWholesaler(null)} className="flex-none text-[12px] font-bold text-white/50">关闭</button>
                  </div>
                  {wholesalerLedgerQ.isPending ? <p className="mt-3 text-[12px] text-white/45">读取中…</p> : null}
                  <div className="mt-3 space-y-2">
                    {(wholesalerLedgerQ.data?.entries ?? []).map((e: WholesalerLedgerEntry) => (
                      <div key={e.id} className="flex items-center justify-between gap-3 rounded-[12px] border border-white/10 bg-black/30 px-3 py-2">
                        <div className="min-w-0">
                          <p className="text-[12.5px] font-bold text-white/85">{ledgerKindLabel(e.kind)}{e.note ? ` · ${e.note}` : ""}</p>
                          <p className="mt-0.5 text-[11px] text-white/45">{new Date(e.createdAt).toLocaleString()}{e.refId ? ` · ${e.refId}` : ""}</p>
                        </div>
                        <div className="flex-none text-right">
                          <p className={`text-[13px] font-black ${Number(e.amountUsdt) >= 0 ? "text-emerald-300" : "text-red-300"}`}>{Number(e.amountUsdt) >= 0 ? "+" : ""}{e.amountUsdt} U</p>
                          <p className="text-[11px] text-white/45">余额 {e.balanceAfterUsdt} U</p>
                        </div>
                      </div>
                    ))}
                  </div>
                  {(wholesalerLedgerQ.data?.total ?? 0) > 20 ? (
                    <div className="mt-3 flex items-center justify-center gap-3">
                      <button type="button" disabled={wholesalerLedgerPage <= 1} onClick={() => setWholesalerLedgerPage((p) => p - 1)} className="rounded-full border border-white/20 px-4 py-1.5 text-[12px] font-bold text-white/70 disabled:opacity-40">上一页</button>
                      <span className="text-[12px] text-white/55">第 {wholesalerLedgerPage} 页 / 共 {wholesalerLedgerQ.data?.total ?? 0} 条</span>
                      <button type="button" disabled={(wholesalerLedgerQ.data?.entries ?? []).length < 20} onClick={() => setWholesalerLedgerPage((p) => p + 1)} className="rounded-full border border-white/20 px-4 py-1.5 text-[12px] font-bold text-white/70 disabled:opacity-40">下一页</button>
                    </div>
                  ) : null}
                </section>
              ) : null}
            </div>
          )}

          {page === "agents" && <AgentManagement />}
          {page === "agentdomains" && <AgentDomainsAdmin />}

          {page === "sourcedproducts" && <SourcedProductsAdmin />}

          {page === "activities" && (
            <div>
              <h1 className="font-display text-[26px] font-black">活动审核</h1>
              <p className="mt-1 text-[12.5px] text-white/50">外部写作密钥（content:write）只能写活动草稿并提交审核；发布、下线、删除只能在这里由人工完成。前台活动页只展示「已发布」，草稿和待审核不会被顾客看到。审核队列待审核优先，下面就是顾客打开这篇文章会看到的样子。</p>
              {activityMsg ? <p className="mt-3 rounded-[14px] border border-white/15 bg-white/[0.05] p-3 text-[12.5px] font-semibold text-white/85">{activityMsg}</p> : null}
              <div className="mt-4 space-y-4">
                {(activitiesQ.data?.activities ?? []).map((a) => {
                  const stateLabel = a.publishState === "pending_review" ? "待审核" : a.publishState === "draft" ? "草稿" : a.publishState === "published" ? "已发布" : "已下线";
                  const cover = coverSrc(a);
                  const reason = activityRejectReasons[a.id] ?? "";
                  return (
                    <div key={a.id} className="rounded-[20px] border p-4" style={a.publishState === "pending_review" ? { borderColor: "rgba(201,162,39,0.55)", background: "rgba(201,162,39,0.05)" } : { borderColor: "rgba(255,255,255,0.10)", background: "rgba(255,255,255,0.03)" }}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-display text-[15px] font-black">{a.title || "（无标题）"}</span>
                        <span className="rounded-full px-2.5 py-0.5 text-[11px] font-black" style={a.publishState === "pending_review" ? { background: GOLD, color: "#000" } : a.publishState === "published" ? { background: "rgba(52,211,153,0.2)", color: "#a7f3d0" } : { background: "rgba(255,255,255,0.10)", color: "rgba(255,255,255,0.7)" }}>{stateLabel}</span>
                        <span className="text-[11px] text-white/45">#{a.id}{a.category ? ` · ${a.category}` : ""} · 更新 {new Date(a.updatedAt).toLocaleString()}</span>
                      </div>
                      <div className="mt-2 grid gap-1 text-[12px] leading-relaxed text-white/70 md:grid-cols-2">
                        <p>撰写密钥：{a.authorKeyName || "—"}{a.authorKeyId ? `（#${a.authorKeyId}）` : ""}</p>
                        <p>来源备注：{a.sourceNote ? (<a href={a.sourceNote.startsWith("http") ? a.sourceNote : undefined} target="_blank" rel="noreferrer" className="underline" style={{ color: GOLD_HI }}>{a.sourceNote}</a>) : "—"}</p>
                        <p>提交审核：{a.submittedAt ? new Date(a.submittedAt).toLocaleString() : "—"}</p>
                        <p>最近审核：{a.reviewedAt ? `${a.reviewedBy || "—"} · ${new Date(a.reviewedAt).toLocaleString()}` : "—"}</p>
                        {a.reviewReason ? <p className="md:col-span-2 text-red-200">上次驳回原因：{a.reviewReason}</p> : null}
                      </div>
                      <div className="mt-3 grid gap-3 md:grid-cols-2">
                        <div className="rounded-[16px] bg-white p-4 text-[#222]">
                          {cover ? <img src={cover} alt={a.title} className="w-full rounded-[14px] border-2 border-[#dde4ef] object-cover" /> : null}
                          <h3 className="font-display mt-2 text-[18px] font-black leading-tight text-black">{a.title}</h3>
                          {a.excerpt ? <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{a.excerpt}</p> : null}
                          <div className="my-3 border-t-2 border-[#eef1f6]" />
                          <RichContent html={a.content} />
                        </div>
                        <div>
                          <p className="text-[11px] font-bold text-white/45">发布动作</p>
                          <div className="mt-2 flex flex-wrap gap-2">
                            {(a.publishState === "pending_review" || a.publishState === "draft") ? <button type="button" onClick={() => openConfirm({ title: "确认发布这篇活动", detail: `标题：${a.title}\n撰写密钥：${a.authorKeyName || "—"}\n来源备注：${a.sourceNote || "—"}\n动作：发布后立即出现在前台活动页（原因必填，写审计）`, actionLabel: "发布", run: async () => { const r = await api.adminReviewActivity({ id: a.id, decision: "approve", reason: "", secondConfirm: false }); setActivityMsg(r.ok ? `已发布 #${a.id}「${a.title}」` : r.reason); qc.invalidateQueries({ queryKey: ["admin-activities"] }); } })} className="rounded-full px-4 py-2 text-[12px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>发布</button> : null}
                            {a.publishState === "published" ? <button type="button" onClick={async () => { const r = await api.adminReviewActivity({ id: a.id, decision: "offline", reason: "", secondConfirm: false }); setActivityMsg(r.ok ? `已下线 #${a.id}` : r.reason); qc.invalidateQueries({ queryKey: ["admin-activities"] }); }} className="rounded-full border border-white/25 px-4 py-2 text-[12px] font-bold text-white/80">下线</button> : null}
                            {a.publishState !== "published" ? <button type="button" onClick={() => openConfirm({ title: "确认删除这篇活动", detail: `标题：${a.title}\n当前状态：${stateLabel}\n动作：删除（不可恢复；已发布的活动要先下线才能删除；原因必填，写审计）`, actionLabel: "删除", run: async () => { const r = await api.adminReviewActivity({ id: a.id, decision: "delete", reason: "", secondConfirm: true }); setActivityMsg(r.ok ? `已删除 #${a.id}` : r.reason); qc.invalidateQueries({ queryKey: ["admin-activities"] }); } })} className="rounded-full border border-red-400/50 px-4 py-2 text-[12px] font-bold text-red-200">删除</button> : null}
                          </div>
                          {(a.publishState === "pending_review" || a.publishState === "draft") ? (
                            <div className="mt-3">
                              <label className="block"><span className="text-[11px] font-bold text-white/55">驳回原因（必填，写作者之后读得到）</span><input aria-label={`活动 ${a.id} 驳回原因`} value={reason} onChange={(e) => setActivityRejectReasons((prev) => ({ ...prev, [a.id]: e.target.value }))} placeholder="例如：数据出处需补充、标题夸大" className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/40 px-3 py-2 text-[12.5px] text-white" /></label>
                              <button type="button" disabled={!reason.trim()} onClick={async () => { const r = await api.adminReviewActivity({ id: a.id, decision: "reject", reason: reason.trim(), secondConfirm: false }); setActivityMsg(r.ok ? `已驳回 #${a.id} 并退回草稿` : r.reason); qc.invalidateQueries({ queryKey: ["admin-activities"] }); }} className="mt-2 rounded-full border border-red-400/50 px-4 py-2 text-[12px] font-bold text-red-200 disabled:opacity-40">驳回退回草稿</button>
                            </div>
                          ) : null}
                          <p className="mt-3 text-[11px] leading-relaxed text-white/40">左侧是顾客视角预览（封面 + 标题 + 摘要 + 正文渲染）。发布走人工：机器人密钥无发布权限，违规尝试会被服务端拒绝并记审计。</p>
                        </div>
                      </div>
                    </div>
                  );
                })}
                {(activitiesQ.data?.activities ?? []).length === 0 ? <p className="text-[12px] text-white/45">{activitiesQ.data && !activitiesQ.data.ok ? activitiesQ.data.reason : "暂无活动文章。写作密钥提交审核后会出现在这里待审。"}</p> : null}
              </div>
            </div>
          )}

          {page === "email" && (
            <div>
              <h1 className="font-display text-[26px] font-black">邮件</h1>
              <p className="mt-1 text-[12.5px] text-white/50">顾客收到的卡密、付款确认、退款邮件从这里发。平常只要看一眼发信状态。</p>
              <div className="adm-prod mt-4"><EmailStatus instances={emailQ.data?.instances ?? []} usage={emailQ.data?.usage} defaultTo={paySettingsQ.data?.settings?.alert_email ?? ""} /></div>
              <details className="adm-moreset mt-4"><summary>更多设置：模板、哪些情况发邮件、发送记录、换成自己的邮箱服务</summary>
              {emailMsg ? <p className="mt-3 rounded-[14px] border border-white/15 bg-white/[0.05] p-3 text-[12.5px] font-semibold text-white/85">{emailMsg}</p> : null}

              {/* 发信额度: a hosted shop's allowance is set by the platform (EmailStatus shows it); the monthly quota card is aiqq.io's */}
              {emailQ.data?.usage && !emailQ.data.usage.dailyCap ? <EmailUsageCard usage={emailQ.data.usage} onMsg={setEmailMsg} onSaved={() => void qc.invalidateQueries({ queryKey: ["admin-email"] })} /> : null}

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>事件覆盖清单</h2>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(emailQ.data?.events ?? []).map((ev) => (
                    <span key={ev.eventKey} className="rounded-full border px-3 py-1.5 text-[11.5px] font-bold" style={ev.covered ? { borderColor: GOLD, color: GOLD_HI, background: "rgba(201,162,39,0.12)" } : { borderColor: "rgba(255,120,120,0.5)", color: "#ffb3b3" }}>{ev.label}{ev.covered ? " ✓ 已绑" : " · 未绑场景"}</span>
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-white/40">订单、卡、验证码、合作伙伴周结算与合作申请通过/未通过等事件都在这里绑定；未绑场景的事件在下方「场景绑定」补齐。</p>
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>发信实例</h2>
                <div className="mt-3 space-y-2">{(emailQ.data?.instances ?? []).map((ei)=>{
                  let cfg: Record<string, unknown> = {}; try { cfg = JSON.parse(ei.configJson || "{}") as Record<string, unknown>; } catch { cfg = {}; }
                  return (<div key={ei.key} className="rounded-[14px] border border-white/[0.08] bg-black/30 p-3">
                    <div className="flex flex-wrap items-center gap-2"><p className="text-[13px] font-black">{ei.name}</p><span className={`rounded-full px-2 py-0.5 text-[10px] font-black ${ei.lastTestOk ? "bg-emerald-500/15 text-emerald-200" : "bg-white/10 text-white/45"}`}>{ei.lastTestOk ? "测试通过" : "未通过"}</span><span className={`rounded-full px-2 py-0.5 text-[10px] font-black ${ei.status === "enabled" ? "bg-emerald-500/15 text-emerald-200" : "bg-white/10 text-white/45"}`}>{ei.status === "enabled" ? "启用中" : "已停用"}</span></div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <button type="button" onClick={() => { const c = cfg; setEmailInstForm({ id: ei.id, key: ei.key, name: ei.name, mode: ei.mode, providerType: ei.providerType, fromName: ei.fromName, fromAddress: ei.fromAddress, envRef: ei.envRef, dailyLimit: ei.dailyLimit, smtpHost: String(c["smtpHost"] ?? ""), smtpPort: Number(c["smtpPort"] ?? 465) || 465, smtpSecurity: String(c["smtpSecurity"] ?? "ssl"), smtpUser: String(c["smtpUser"] ?? ""), replyToNote: String(c["replyToNote"] ?? ""), apiProvider: String(c["apiProvider"] ?? ""), apiBaseUrl: String(c["apiBaseUrl"] ?? ""), resendKey: "" }); }} className="rounded-full border px-3 py-1.5 text-[11.5px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>编辑</button>
                      <label className="flex items-center gap-1"><span className="sr-only">测试收件地址</span><input aria-label={`测试收件地址-${ei.key}`} value={emailTestTo} onChange={(e)=>setEmailTestTo(e.target.value)} placeholder="任意收件邮箱" className="w-[170px] rounded-[10px] border border-white/15 bg-black/40 px-2.5 py-1.5 text-[12px] text-white" /></label>
                      <label className="flex items-center gap-1"><span className="sr-only">测试模板</span><select aria-label={`测试模板-${ei.key}`} value={emailTestTpl} onChange={(e)=>setEmailTestTpl(e.target.value)} className="rounded-[10px] border border-white/15 bg-black/60 px-2 py-1.5 text-[12px] text-white"><option value="">通用测试信</option>{(emailQ.data?.templates ?? []).map((tp)=>(<option key={tp.key} value={tp.key}>{tp.name}</option>))}</select></label>
                      <button type="button" onClick={async ()=>{ const to = emailTestTo.trim(); if (!to) { setEmailMsg("请先填测试收件地址（任意邮箱）"); return; } const r = await api.adminTestEmailInstance({ key: ei.key, to, templateKey: emailTestTpl || undefined }); setEmailMsg(r.ok ? `测试发送成功（日志 #${r.logId}，主题「${r.subject}」，已写入发送日志）` : r.reason); qc.invalidateQueries({ queryKey: ["admin-email"] }); }} className="rounded-full border px-3 py-1.5 text-[11.5px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>测试发送到该地址</button>
                      <button type="button" onClick={async ()=>{ const r = await api.adminUpsertEmailInstance({ id: ei.id, key: ei.key, name: ei.name, mode: ei.mode, providerType: ei.providerType, configJson: ei.configJson, fromName: ei.fromName, fromAddress: ei.fromAddress, envRef: ei.envRef, dailyLimit: ei.dailyLimit, status: "enabled" }); setEmailMsg(r.ok ? `实例 ${ei.name} 已启用` : r.reason); qc.invalidateQueries({ queryKey: ["admin-email"] }); }} className="rounded-full border border-white/20 px-3 py-1.5 text-[11.5px] font-bold text-white/75">{ei.status === "enabled" ? "重新启用（校验测试）" : "启用（需测试通过）"}</button>
                    </div>
                  </div>);
                })}</div>
                {(emailQ.data?.instances ?? []).length === 0 ? <p className="mt-2 text-[12px] text-white/45">暂无发信实例，在下方新建。</p> : null}

                <div className="mt-4 rounded-[16px] border border-white/[0.08] bg-black/20 p-3">
                  <h3 className="text-[13px] font-black text-white/85">{emailInstForm.id ? "编辑邮箱实例" : "新建邮箱实例"}</h3>
                  <div className="mt-3 grid gap-2 md:grid-cols-3">
                    <label className="block"><span className="text-[11px] font-bold text-white/55">显示名（必填·与所有 API/邮箱实例全局不重名）</span><input aria-label="邮箱实例显示名" value={emailInstForm.name} onChange={(e)=>setEmailInstForm({...emailInstForm, name: e.target.value})} placeholder="先起名再保存，重名会被拦截" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                    <label className="block"><span className="text-[11px] font-bold text-white/55">编号（自动生成，不用填）</span><input aria-label="邮箱实例系统码" value={emailInstForm.key} disabled={emailInstForm.id > 0} onChange={(e)=>setEmailInstForm({...emailInstForm, key: e.target.value})} placeholder="如 smtp-main" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white disabled:opacity-50" /></label>
                    <label className="block"><span className="text-[11px] font-bold text-white/55">服务类型</span><select aria-label="邮箱服务类型" value={emailInstForm.providerType} onChange={(e)=>setEmailInstForm({...emailInstForm, providerType: e.target.value})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="mock">模拟测试（只记日志）</option><option value="smtp">SMTP 直连</option><option value="api">API 发信服务</option></select></label>
                    <label className="block"><span className="text-[11px] font-bold text-white/55">模式</span><select aria-label="邮箱实例模式" value={emailInstForm.mode} onChange={(e)=>setEmailInstForm({...emailInstForm, mode: e.target.value})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="mock">模拟测试</option><option value="live">正式启用</option></select></label>
                    <label className="block"><span className="text-[11px] font-bold text-white/55">发件人名称</span><input aria-label="邮箱发件人名称" value={emailInstForm.fromName} onChange={(e)=>setEmailInstForm({...emailInstForm, fromName: e.target.value})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                    {(() => {
                      // 第 9 次核对 H: the platform's mail (set up by the platform) keeps the address it was given while its key is in use
                      const platformInst = (emailQ.data?.instances ?? []).some((x) => { if (x.id !== emailInstForm.id) return false; try { return (JSON.parse(x.configJson || "{}") as Record<string, unknown>).platform === true; } catch { return false; } });
                      const fixed = platformInst && !emailInstForm.resendKey.trim();
                      return <label className="block"><span className="text-[11px] font-bold text-white/55">发件邮箱{fixed ? "（平台发信，地址固定；填了自己的 Resend 钥匙才能改）" : ""}</span><input aria-label="邮箱发件邮箱" value={emailInstForm.fromAddress} disabled={fixed} onChange={(e)=>setEmailInstForm({...emailInstForm, fromAddress: e.target.value})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white disabled:opacity-60" /></label>;
                    })()}
                    <label className="block"><span className="text-[11px] font-bold text-white/55">密钥名称（去服务器环境变量里填真密钥，这里只写名字）</span><input aria-label="邮箱密钥名称" value={emailInstForm.envRef} onChange={(e)=>setEmailInstForm({...emailInstForm, envRef: e.target.value})} placeholder="如 SMTP_MAIN_PASSWORD" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                    <label className="block"><span className="text-[11px] font-bold text-white/55">每日发送上限</span><input aria-label="邮箱每日上限" type="number" value={emailInstForm.dailyLimit} onChange={(e)=>setEmailInstForm({...emailInstForm, dailyLimit: Number(e.target.value)})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  </div>
                  {emailInstForm.providerType === "smtp" ? (
                    <div className="mt-3 grid gap-2 md:grid-cols-4">
                      <label className="block"><span className="text-[11px] font-bold text-white/55">SMTP 主机</span><input aria-label="SMTP主机" value={emailInstForm.smtpHost} onChange={(e)=>setEmailInstForm({...emailInstForm, smtpHost: e.target.value})} placeholder="smtp.example.com" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      <label className="block"><span className="text-[11px] font-bold text-white/55">端口</span><input aria-label="SMTP端口" type="number" value={emailInstForm.smtpPort} onChange={(e)=>setEmailInstForm({...emailInstForm, smtpPort: Number(e.target.value)})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      <label className="block"><span className="text-[11px] font-bold text-white/55">加密</span><select aria-label="SMTP加密" value={emailInstForm.smtpSecurity} onChange={(e)=>setEmailInstForm({...emailInstForm, smtpSecurity: e.target.value})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/60 px-3 py-2.5 text-[13px] text-white"><option value="ssl">SSL/TLS</option><option value="starttls">STARTTLS</option><option value="none">无加密</option></select></label>
                      <label className="block"><span className="text-[11px] font-bold text-white/55">登录账号</span><input aria-label="SMTP账号" value={emailInstForm.smtpUser} onChange={(e)=>setEmailInstForm({...emailInstForm, smtpUser: e.target.value})} className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      <label className="block md:col-span-4"><span className="text-[11px] font-bold text-white/55">回复说明（仅后台备注；对顾客统一口径是请勿回复、回网站处理）</span><input aria-label="SMTP回复说明" value={emailInstForm.replyToNote} onChange={(e)=>setEmailInstForm({...emailInstForm, replyToNote: e.target.value})} placeholder="如：发件箱不收回复，顾客走网站查订单/客服" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                    </div>
                  ) : null}
                  {emailInstForm.providerType === "api" ? (
                    <div className="mt-3 grid gap-2 md:grid-cols-2">
                      <label className="block"><span className="text-[11px] font-bold text-white/55">API 服务商名称</span><input aria-label="API服务商" value={emailInstForm.apiProvider} onChange={(e)=>setEmailInstForm({...emailInstForm, apiProvider: e.target.value})} placeholder="如 Resend / SendGrid" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      <label className="block"><span className="text-[11px] font-bold text-white/55">API Base URL</span><input aria-label="API发信地址" value={emailInstForm.apiBaseUrl} onChange={(e)=>setEmailInstForm({...emailInstForm, apiBaseUrl: e.target.value})} placeholder="https://api.example.com/v1/send" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                      {/* 后台重整第 6 步: the Resend key goes in here (sealed on the server, never shown again; empty = keep it) */}
                      <label className="block md:col-span-2"><span className="text-[11px] font-bold text-white/55">Resend 钥匙（保存后不再显示，留空 = 不换）</span><input aria-label="Resend钥匙" type="password" autoComplete="off" value={emailInstForm.resendKey} onChange={(e)=>setEmailInstForm({...emailInstForm, resendKey: e.target.value})} placeholder="re_ 开头" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                    </div>
                  ) : null}
                  <div className="mt-3 flex gap-2">
                    <button type="button" onClick={async () => { const configJson = emailInstForm.providerType === "smtp" ? JSON.stringify({ smtpHost: emailInstForm.smtpHost, smtpPort: emailInstForm.smtpPort, smtpSecurity: emailInstForm.smtpSecurity, smtpUser: emailInstForm.smtpUser, replyToNote: emailInstForm.replyToNote || "请勿回复本邮件，请回到网站处理" }) : emailInstForm.providerType === "api" ? JSON.stringify({ apiProvider: emailInstForm.apiProvider, apiBaseUrl: emailInstForm.apiBaseUrl, ...(emailInstForm.resendKey.trim() ? { resend_api_key: emailInstForm.resendKey.trim() } : {}) }) : "{}"; const r = await api.adminUpsertEmailInstance({ id: emailInstForm.id || undefined, key: emailInstForm.key || undefined, name: emailInstForm.name, mode: emailInstForm.mode, providerType: emailInstForm.providerType, configJson, fromName: emailInstForm.fromName, fromAddress: emailInstForm.fromAddress, envRef: emailInstForm.envRef, dailyLimit: Number(emailInstForm.dailyLimit), status: "draft" }); setEmailMsg(r.ok ? `邮箱实例已保存：${r.key}（新实例为草稿，测试通过后再启用）` : r.reason); if (r.ok) qc.invalidateQueries({ queryKey: ["admin-email"] }); }} className="rounded-full px-5 py-2.5 text-[13px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存邮箱实例</button>
                    <button type="button" onClick={() => { setEmailInstForm({ id: 0, key: "", name: "", mode: "mock", providerType: "mock", fromName: "", fromAddress: "", envRef: "", dailyLimit: 500, smtpHost: "", smtpPort: 465, smtpSecurity: "ssl", smtpUser: "", replyToNote: "", apiProvider: "", apiBaseUrl: "", resendKey: "" }); }} className="rounded-full border border-white/15 px-5 py-2.5 text-[13px] font-bold text-white/70">新建空白</button>
                  </div>
                </div>
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>场景绑定（事件 → 模板 + 实例）</h2>
                <div className="mt-3 space-y-2">
                  {(emailQ.data?.scenarios ?? []).map((sc)=>(
                    <div key={sc.eventKey} className="flex flex-wrap items-center gap-2 rounded-[12px] border border-white/[0.08] bg-black/30 p-2.5 text-[12px] text-white/75">
                      <span className="font-bold">{sc.eventLabel}</span><span className="text-white/45">{sc.eventKey}</span>
                      <label className="flex items-center gap-1"><span className="sr-only">场景模板</span><select aria-label={`场景模板-${sc.eventKey}`} value={sc.templateKey} onChange={async (e)=>{ const r = await api.adminBindEmailScenario({ eventKey: sc.eventKey, templateKey: e.target.value, instanceKey: sc.instanceKey, enabled: sc.enabled }); setEmailMsg(r.ok ? `场景 ${sc.eventLabel} 模板已切换` : r.reason); qc.invalidateQueries({ queryKey: ["admin-email"] }); }} className="rounded-[10px] border border-white/15 bg-black/60 px-2 py-1.5 text-[12px] text-white">{(emailQ.data?.templates ?? []).map((tp)=>(<option key={tp.key} value={tp.key}>{tp.name} ({tp.key})</option>))}</select></label>
                      <label className="flex items-center gap-1"><span className="sr-only">场景实例</span><select aria-label={`场景实例-${sc.eventKey}`} value={sc.instanceKey} onChange={async (e)=>{ const r = await api.adminBindEmailScenario({ eventKey: sc.eventKey, templateKey: sc.templateKey, instanceKey: e.target.value, enabled: sc.enabled }); setEmailMsg(r.ok ? `场景 ${sc.eventLabel} 发信实例已切换` : r.reason); qc.invalidateQueries({ queryKey: ["admin-email"] }); }} className="rounded-[10px] border border-white/15 bg-black/60 px-2 py-1.5 text-[12px] text-white">{(emailQ.data?.instances ?? []).map((ei)=>(<option key={ei.key} value={ei.key}>{ei.name} ({ei.key})</option>))}</select></label>
                      <button type="button" onClick={async ()=>{ const r = await api.adminBindEmailScenario({ eventKey: sc.eventKey, templateKey: sc.templateKey, instanceKey: sc.instanceKey, enabled: sc.enabled ? 0 : 1 }); setEmailMsg(r.ok ? `场景 ${sc.eventLabel} 已${sc.enabled ? "关闭" : "开启"}` : r.reason); qc.invalidateQueries({ queryKey: ["admin-email"] }); }} className="rounded-full border px-3 py-1.5 text-[11px] font-bold" style={sc.enabled ? { borderColor: GOLD, color: GOLD_HI } : { borderColor: "rgba(255,255,255,0.18)", color: "rgba(255,255,255,0.55)" }}>{sc.enabled ? "已开启 · 点击关" : "已关闭 · 点击开"}</button>
                    </div>
                  ))}
                  {(emailQ.data?.scenarios ?? []).length === 0 ? <p className="text-[12px] text-white/45">暂无场景绑定记录。</p> : null}
                </div>
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>模板编辑（黑金版式，保存版本+1，可恢复上一版）</h2>
                <EmailTemplateEditor templates={emailQ.data?.templates ?? []} instances={emailQ.data?.instances ?? []} footerText={emailQ.data?.footerText ?? ""} onMsg={setEmailMsg} onSaved={() => void qc.invalidateQueries({ queryKey: ["admin-email"] })} />
              </div>
              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>发送日志</h2>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-bold text-white/55">按状态筛选</span>
                  <label className="block"><span className="sr-only">日志状态筛选</span><select aria-label="日志状态筛选" value={emailLogStatus} onChange={(e)=>setEmailLogStatus(e.target.value)} className="rounded-[10px] border border-white/15 bg-black/60 px-2.5 py-1.5 text-[12px] text-white"><option value="all">全部状态</option><option value="已发">已发</option><option value="待发">待发</option><option value="失败">失败</option><option value="跳过">跳过</option></select></label>
                </div>
                <div className="mt-3 space-y-2">{(emailQ.data?.logs ?? []).map((l)=>(<div key={l.id} className="rounded-[12px] border border-white/[0.08] bg-black/30 p-2.5 text-[11.5px] text-white/70"><div className="flex flex-wrap items-center gap-2"><span className="flex-1">#{l.id} {l.recipient || "—"} · {l.templateKey} · {l.subject} · {l.status}{l.error ? ` · ${l.error}` : ""} · {l.orderRef}</span>{l.status === "失败" ? <button type="button" onClick={async ()=>{ const r = await api.adminRetryEmailLog({ logId: l.id }); setEmailMsg(r.ok ? `日志 #${l.id} 已重试 → ${r.status}` : r.reason); qc.invalidateQueries({ queryKey: ["admin-email"] }); }} className="rounded-full border px-3 py-1 text-[11px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>重试</button> : null}</div>{l.body ? <p className="mt-1 whitespace-pre-wrap text-white/45">{l.body}</p> : null}</div>))}{(emailQ.data?.logs ?? []).length===0 ? <p className="text-[12px] text-white/45">暂无日志（当前筛选下），交付订单或点测试发送后会出现。</p> : null}</div>
              </div>
              </details>
            </div>
          )}

          {page === "finance" && (
            <div className="adm-orders">
              {/* 收入（后台重整第 7 步）：最上面选时间看收了多少、退了多少、按收款方式分；汇率、每一单的钱、USDT 到账记录收进下面 */}
              <div className="adm-prod-head"><h1>收入</h1></div>
              <p className="adm-orders-hint">{isHostedShop() ? "收入按已付款（含已发货）的订单算；退款以「已到账」的退款为准。" : "已支付口径 = 已支付+已交付订单 payable 合计；退款以退款记录「已到账」为准。退款状态流转需 orders:refund scope，无权调用会被拒并审计。"}</p>{financeMsg ? <p className="mt-3 rounded-[14px] border border-red-400/40 bg-red-500/10 p-3 text-[12.5px] font-semibold text-red-200">{financeMsg}</p> : null}
              <IncomeSummary onReport={() => setPage("financedash")} />
              <div className="adm-pay-actions"><Button kind="outline" size="sm" onClick={()=>{ const csv = financeQ.data?.csv ?? ""; const blob = new Blob([csv], { type: "text/csv;charset=utf-8" }); const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = "orders-finance.csv"; a.click(); URL.revokeObjectURL(url); }}>导出订单表格（CSV，Excel 能打开）</Button></div>
                <Panel aria-label="退款记录">
                  <PanelHead title="退款记录" aside="退款「已到账」才从收入里扣" />
                  <div className="mt-3 space-y-2">{(financeQ.data?.refunds ?? []).map((r)=>(<div key={r.id} className="rounded-[12px] border border-white/[0.08] bg-black/30 p-3 text-[12px] text-white/75"><p className="font-bold text-white/90">{r.id} · {r.orderId} · ¥{r.amountYuan} · {r.status}</p><p className="text-white/45">{r.method} {r.reason}</p><div className="mt-2 flex flex-wrap gap-1.5">{(["待处理","已提交","已到账","失败"] as const).map((s)=>(<button key={s} type="button" disabled={r.status===s} onClick={()=>openConfirm({ title: "确认退款状态流转", detail: `退款 ${r.id}\n订单 ${r.orderId} · ¥${r.amountYuan}\n动作：${r.status} → ${s}`, actionLabel: `改为${s}`, run: async (reason)=>{ const res = await api.adminUpdateRefundStatus({ refundId: r.id, status: s, reason, secondConfirm: true }); if (!res.ok) setFinanceMsg(res.reason); else setFinanceMsg(`退款 ${r.id} 已流转到 ${s}（订单 ${res.orderStatus}）`); qc.invalidateQueries({ queryKey: ["admin-finance"] }); } })} className="rounded-full border px-2.5 py-1 text-[11px] font-bold disabled:opacity-40" style={r.status===s ? { borderColor: GOLD, color: GOLD_HI } : { borderColor: "rgba(255,255,255,0.18)", color: "rgba(255,255,255,0.6)" }}>{s}</button>))}</div></div>))}{(financeQ.data?.refunds ?? []).length===0 ? <p className="text-[12px] text-white/45">暂无退款记录。</p> : null}</div>
                </Panel>
              <MoreSettings title={isHostedShop() ? "USDT 汇率和支付宝限额" : "USDT 汇率和手续费"}>
              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>支付设置 · 商品付款汇率</h2>
                <p className="mt-1 text-[11.5px] text-white/50">{isHostedShop() ? "顾客用 USDT 付款时，按这里的汇率把人民币价格换成 USDT。" : "这里的汇率只用于商品订单的 USDT 付款换算，页面上标注为「商品付款汇率」。虚拟卡开卡/充值的 USDT 换算走「卡台中心 · 卡台充值汇率（阶梯区间）」，两套汇率互不读取、互不影响。"}</p>
                {paySetMsg ? <p role="status" aria-live="polite" className="mt-2 text-[12px] font-semibold" style={{ color: GOLD_HI }}>{paySetMsg}</p> : null}
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  {isHostedShop() ? <p className="text-[11.5px] text-white/50">手续费在「收款方式」的卡片上设。</p> : <><label className="block w-[220px]"><span className="text-[11px] font-bold text-white/55">支付宝手续费率（%）</span><input aria-label="支付宝手续费率" inputMode="decimal" value={alipayFeeRateDraft} onChange={(e)=>{ settingDirtyKeys.current.add("alipay_wap_fee_rate"); setAlipayFeeRateDraft(e.target.value); }} placeholder="如 2" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  <button type="button" onClick={() => void saveAlipayFeeRate()} className="rounded-full px-5 py-2.5 text-[12.5px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存手续费率</button></>}
                  <AlipayDailyLimit settings={paySettingsQ.data?.settings ?? {}} onMsg={setPaySetMsg} onSaved={() => void qc.invalidateQueries({ queryKey: ["admin-paysettings"] })} />
                </div>
                {isHostedShop() ? null : <><div className="mt-3 flex flex-wrap items-end gap-2">
                  <label className="block w-[220px]"><span className="text-[11px] font-bold text-white/55">微信支付手续费率（%）</span><input aria-label="微信支付手续费率" inputMode="decimal" value={xunhuFeeRateDraft} onChange={(e)=>{ settingDirtyKeys.current.add("xunhu_fee_rate"); setXunhuFeeRateDraft(e.target.value); }} placeholder="如 3" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  <button type="button" onClick={() => void saveXunhuFeeRate()} className="rounded-full px-5 py-2.5 text-[12.5px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存手续费率</button>
                </div>
                <p className="mt-1 text-[11.5px] text-white/50">下单实付 = 订单金额 × (1 + 费率)。用户用支付宝 / 微信支付下单时，手续费实时计入实付金额。</p></>}
                <div className="mt-3 grid gap-2 md:grid-cols-2">
                  {PAYMENT_SETTING_FIELDS.map(([k, label]) => (
                    <label key={k} className="block"><span className="text-[11px] font-bold text-white/55">{label}</span><span className="mt-1 flex gap-2"><input aria-label={label} value={paymentSettingsDraft[k] ?? ""} onChange={(event) => { settingDirtyKeys.current.add(k); setPaymentSettingsDraft((current) => ({ ...current, [k]: event.target.value })); }} className="flex-1 rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[12.5px] text-white" /><button type="button" onClick={() => void saveSetting(k, label, paymentSettingsDraft[k] ?? "", setPaySetMsg)} className="flex-none rounded-full border px-3 py-1.5 text-[11px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>保存</button></span></label>
                  ))}
                </div>
                {isHostedShop() ? <p className="mt-4 border-t border-white/10 pt-4 text-[12px] text-white/60">收款码在「收款 › 收款方式」的卡片里上传。</p> : <>
                <div className="mt-4 border-t border-white/10 pt-4">
                  <p className="text-[12px] font-black text-white/80">支付宝收款码</p>
                  <div className="mt-2 flex flex-wrap items-end gap-3">
                    <div className="flex h-32 w-32 items-center justify-center rounded-[12px] border border-white/15 bg-black/40 text-[12px] text-white/45">
                      {paySettingsQ.data?.settings?.alipay_qr_url ? <img src={paySettingsQ.data.settings.alipay_qr_url} alt="当前支付宝收款码" className="h-32 w-32 rounded-[12px] border border-white/15 object-contain bg-white" /> : <span>未上传</span>}
                    </div>
                    <div className="min-w-[220px] flex-1">
                      <label className="block"><span className="text-[11px] font-bold text-white/55">选择收款码图片</span><input ref={alipayQrFileRef} aria-label="选择支付宝收款码图片" type="file" accept="image/png,image/jpeg,image/webp" className="mt-1 block w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[12px] text-white file:mr-3 file:rounded-full file:border-0 file:bg-white/10 file:px-3 file:py-1 file:font-bold file:text-white" /></label>
                      <button type="button" onClick={() => void handleAlipayQrUpload("alipay")} className="mt-2 rounded-full px-5 py-2.5 text-[12.5px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>上传收款码</button>
                    </div>
                  </div>
                </div>
                <div className="mt-4 border-t border-white/10 pt-4">
                  <p className="text-[12px] font-black text-white/80">微信收款码（经营码）</p>
                  <p className="mt-1 text-[11.5px] text-white/50">商品的收款方式选「微信收款码」时，顾客扫这张码付款，再填微信账单里的「交易单号」，你核对到账后在订单里确认收款。</p>
                  <div className="mt-2 flex flex-wrap items-end gap-3">
                    <div className="flex h-32 w-32 items-center justify-center rounded-[12px] border border-white/15 bg-black/40 text-[12px] text-white/45">
                      {paySettingsQ.data?.settings?.wechat_qr_url ? <img src={paySettingsQ.data.settings.wechat_qr_url} alt="当前微信收款码" className="h-32 w-32 rounded-[12px] border border-white/15 object-contain bg-white" /> : <span>未上传</span>}
                    </div>
                    <div className="min-w-[220px] flex-1">
                      <label className="block"><span className="text-[11px] font-bold text-white/55">选择收款码图片</span><input ref={wechatQrFileRef} aria-label="选择微信收款码图片" type="file" accept="image/png,image/jpeg,image/webp" className="mt-1 block w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[12px] text-white file:mr-3 file:rounded-full file:border-0 file:bg-white/10 file:px-3 file:py-1 file:font-bold file:text-white" /></label>
                      <button type="button" onClick={() => void handleAlipayQrUpload("wechat")} className="mt-2 rounded-full px-5 py-2.5 text-[12.5px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>上传收款码</button>
                    </div>
                  </div>
                </div>
                </>}
              </div>
              {/* Turnstile 搬到「安全 › 风控和黑名单」（后台重整第 5 步）；托管店的官方支付宝在收款卡片里 */}
              {!isHostedShop() ? <AlipayAccountsAdmin /> : null}
              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>商品 USDT 阶梯汇率</h2>
                <p className="mt-1 text-[11.5px] leading-relaxed text-white/50">买得越多汇率越划算。没有阶梯匹配时使用下面的默认汇率。</p>
                {productTierMsg ? <p role="status" aria-live="polite" className="mt-2 text-[12px] font-semibold" style={{ color: GOLD_HI }}>{productTierMsg}</p> : null}
                {!productUsdtTiersQ.isLoading && !productUsdtTiersQ.data?.ok ? <p className="mt-2 text-[12px] text-red-200">{productUsdtTiersQ.data?.reason ?? "阶梯汇率加载失败"}</p> : null}
                <div className="mt-3 flex flex-wrap items-end gap-2 rounded-[14px] border border-white/10 bg-black/30 p-3">
                  <label className="block w-[280px]"><span className="text-[11px] font-bold text-white/55">默认汇率（¥ / USDT，无阶梯匹配时使用）</span><input aria-label="默认汇率" value={payRateDraft} onChange={(e)=>{ settingDirtyKeys.current.add("global_usdt_rate"); setPayRateDraft(e.target.value); }} placeholder="如 7" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white" /></label>
                  <button type="button" onClick={() => void saveSetting("global_usdt_rate", "默认汇率", payRateDraft, setProductTierMsg)} className="rounded-full px-5 py-2.5 text-[12.5px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存默认汇率</button>
                </div>
                <div className="mt-3 space-y-2">
                  {productTiersDraft.map((t, i) => (
                    <div key={t.id ?? `new-${i}`} className="rounded-[14px] border border-white/10 bg-black/30 p-3">
                      <p className="text-[11.5px] font-semibold text-white/55">{t.label || `档位 ${i + 1}`}，¥{t.minCny || "0"} - {t.maxCny || "无上限"}，{t.rateFixed ? `固定 ${t.rateFixed}` : `${t.rateMin || "—"} - ${t.rateMax || "—"}`}</p>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
                        <label className="block"><span className="text-[10px] font-bold text-white/50">标签</span><input aria-label={`阶梯${i+1}标签`} value={t.label} onChange={(e)=>{ const n = [...productTiersDraft]; n[i] = { ...t, label: e.target.value }; setProductTiersDraft(n); }} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-2.5 py-2 text-[12.5px] text-white" /></label>
                        <label className="block"><span className="text-[10px] font-bold text-white/50">起始金额</span><input aria-label={`阶梯${i+1}起始金额`} type="number" min="0" value={t.minCny} onChange={(e)=>{ const n = [...productTiersDraft]; n[i] = { ...t, minCny: e.target.value }; setProductTiersDraft(n); }} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-2.5 py-2 text-[12.5px] text-white" /></label>
                        <label className="block"><span className="text-[10px] font-bold text-white/50">结束金额</span><input aria-label={`阶梯${i+1}结束金额`} type="number" min="0" value={t.maxCny} onChange={(e)=>{ const n = [...productTiersDraft]; n[i] = { ...t, maxCny: e.target.value }; setProductTiersDraft(n); }} placeholder="无上限" className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-2.5 py-2 text-[12.5px] text-white" /></label>
                        <label className="block"><span className="text-[10px] font-bold text-white/50">固定汇率</span><input aria-label={`阶梯${i+1}固定汇率`} inputMode="decimal" value={t.rateFixed} onChange={(e)=>{ const n = [...productTiersDraft]; n[i] = { ...t, rateFixed: e.target.value }; setProductTiersDraft(n); }} placeholder="如 7.2000" className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-2.5 py-2 text-[12.5px] text-white" /></label>
                        <label className="block"><span className="text-[10px] font-bold text-white/50">区间最小</span><input aria-label={`阶梯${i+1}区间最小`} inputMode="decimal" value={t.rateMin} onChange={(e)=>{ const n = [...productTiersDraft]; n[i] = { ...t, rateMin: e.target.value }; setProductTiersDraft(n); }} placeholder="如 7.1901" className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-2.5 py-2 text-[12.5px] text-white" /></label>
                        <label className="block"><span className="text-[10px] font-bold text-white/50">区间最大</span><input aria-label={`阶梯${i+1}区间最大`} inputMode="decimal" value={t.rateMax} onChange={(e)=>{ const n = [...productTiersDraft]; n[i] = { ...t, rateMax: e.target.value }; setProductTiersDraft(n); }} placeholder="如 7.2099" className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-2.5 py-2 text-[12.5px] text-white" /></label>
                      </div>
                      <button type="button" onClick={()=>setProductTiersDraft(productTiersDraft.filter((_, x)=>x !== i))} className="mt-2 text-[11.5px] font-bold text-red-300">删除此档</button>
                    </div>
                  ))}
                  {productTiersDraft.length === 0 ? <p className="text-[12px] text-white/45">暂无阶梯，商品订单会使用上面的默认汇率。</p> : null}
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" onClick={()=>setProductTiersDraft([...productTiersDraft, { label: "", minCny: productTiersDraft.length === 0 ? "0" : (productTiersDraft[productTiersDraft.length - 1]?.maxCny ?? ""), maxCny: "", rateFixed: "", rateMin: "", rateMax: "" }])} className="rounded-full border px-4 py-2 text-[12px] font-bold" style={{ borderColor: GOLD, color: GOLD_HI }}>+ 添加档位</button>
                  <button type="button" onClick={async ()=>{ const r = await paymentAdminApi.adminUpdateProductUsdtTiers({ tiers: productTiersDraft.map((t, i)=>({ id: t.id, label: t.label, minCny: Number(t.minCny), maxCny: t.maxCny === "" ? null : Number(t.maxCny), rateFixed: t.rateFixed || null, rateMin: t.rateMin || null, rateMax: t.rateMax || null, sortOrder: i + 1 })) }); setProductTierMsg(r.ok ? "阶梯汇率已保存" : r.reason); if (r.ok) qc.invalidateQueries({ queryKey: ["admin-product-usdt-tiers"] }); }} className="rounded-full px-5 py-2 text-[12.5px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存阶梯汇率</button>
                </div>
              </div>
              </MoreSettings>
              <MoreSettings title="每一单的钱（订单财务）"><div className="overflow-x-auto">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>订单财务</h2>
                <table className="mt-3 w-full min-w-[760px] text-left text-[12px] text-white/75"><thead><tr className="text-white/40"><th className="py-2">订单号</th><th>金额 ¥</th><th>USDT</th><th>支付状态</th><th>订单状态</th><th>合作伙伴归因</th></tr></thead><tbody>{(financeQ.data?.orders ?? []).map((o)=>(<tr key={o.id} className="border-t border-white/[0.06]"><td className="py-2 font-bold text-white/90">{o.id}<br/><span className="text-white/40">{o.specName}</span></td><td>¥{o.payableYuan}</td><td>{o.usdtAmount ? `${o.usdtAmount} @${o.usdtRate ?? ""}` : "—"}</td><td>{o.paymentStatus}</td><td>{o.status}</td><td>{o.agentRef ?? "—"}</td></tr>))}</tbody></table>
              </div></MoreSettings>
                <MoreSettings title="USDT 到账记录"><div>
                  <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>USDT 到账记录（链上查到的付款）</h2>
                  <div className="mt-3 space-y-2">{(financeQ.data?.proofs ?? []).map((pr)=>(<div key={pr.id} className="rounded-[12px] border border-white/[0.08] bg-black/30 p-3 text-[12px] text-white/75"><p className="font-bold text-white/90">#{pr.id} {pr.network} · {pr.amountUsdt} USDT · {pr.confirmations} 确认 · {pr.status}</p><p className="break-all text-white/45">{pr.txid} · 认领 {pr.orderId}</p></div>))}{(financeQ.data?.proofs ?? []).length===0 ? <p className="text-[12px] text-white/45">暂无凭证记录。</p> : null}</div>
                </div></MoreSettings>
            </div>
          )}

          {page === "financedash" && (
            <div>
              <h1 className="font-display text-[26px] font-black">收入报表</h1>
              <p className="mt-1 text-[12.5px] text-white/50">按下单时间统计订单流水，筛选条件变化后自动重新查询。</p>
              {financeDashQ.data && !financeDashQ.data.ok ? <p className="mt-3 rounded-[14px] border border-red-400/40 bg-red-500/10 p-3 text-[12.5px] font-semibold text-red-200">{financeDashQ.data.reason || "财务看盘加载失败"}</p> : null}
              <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
                {[
                  { label: "实收总额", value: `¥${Number(financeDashQ.data?.summary.totalRevenue ?? 0).toFixed(2)}` },
                  { label: "净收入", value: `¥${Number(financeDashQ.data?.summary.netRevenue ?? 0).toFixed(2)}` },
                  { label: "已退款", value: `¥${Number(financeDashQ.data?.summary.refundTotal ?? 0).toFixed(2)}` },
                  { label: "待核验金额", value: `¥${Number(financeDashQ.data?.summary.pendingAmount ?? 0).toFixed(2)}` },
                  { label: "订单数", value: String(financeDashQ.data?.summary.orderCount ?? 0) },
                  { label: "退款单数", value: String(financeDashQ.data?.summary.refundCount ?? 0) },
                ].map((c) => (<div key={c.label} className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4"><p className="text-[11px] font-bold text-white/50">{c.label}</p><p className="font-display mt-1 text-[22px] font-black" style={{ color: GOLD_HI }}>{c.value}</p></div>))}
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>筛选</h2>
                <div className="mt-3">
                  <p className="text-[11px] font-bold text-white/55">时间范围</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {([["today", "今天"], ["7d", "近7天"], ["30d", "近30天"], ["all", "全部"]] as const).map(([key, label]) => (
                      <button key={key} type="button" onClick={() => { setFdPreset(key); setFdPage(1); }} className="rounded-full border px-3.5 py-1.5 text-[12px] font-bold" style={fdPreset === key ? { borderColor: GOLD, color: GOLD_HI, background: "rgba(201,162,39,0.12)" } : { borderColor: "rgba(255,255,255,0.18)", color: "rgba(255,255,255,0.65)" }}>{label}</button>
                    ))}
                    <label className="block"><span className="sr-only">开始时间</span><input aria-label="开始时间" type="datetime-local" value={fdStart} onChange={(e) => { setFdStart(e.target.value); setFdPreset("custom"); setFdPage(1); }} className="rounded-[10px] border border-white/15 bg-black/60 px-2.5 py-1.5 text-[12px] text-white" /></label>
                    <span className="text-[12px] text-white/40">至</span>
                    <label className="block"><span className="sr-only">结束时间</span><input aria-label="结束时间" type="datetime-local" value={fdEnd} onChange={(e) => { setFdEnd(e.target.value); setFdPreset("custom"); setFdPage(1); }} className="rounded-[10px] border border-white/15 bg-black/60 px-2.5 py-1.5 text-[12px] text-white" /></label>
                  </div>
                </div>
                <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                  <div>
                    <p className="text-[11px] font-bold text-white/55">商品</p>
                    <div className="mt-2 space-y-1.5">
                      {fdSpecOptions.map((name) => (
                        <label key={name} className="flex cursor-pointer items-center gap-2 text-[12.5px] text-white/75"><input type="checkbox" aria-label={`商品 ${name}`} checked={fdSpecs.includes(name)} onChange={() => fdToggle(fdSpecs, name, setFdSpecs)} className="h-4 w-4 accent-[#c9a227]" />{name}</label>
                      ))}
                      {fdSpecOptions.length === 0 ? <p className="text-[12px] text-white/45">暂无商品数据</p> : null}
                    </div>
                  </div>
                  <div>
                    <p className="text-[11px] font-bold text-white/55">支付方式</p>
                    <div className="mt-2 space-y-1.5">
                      {([["usdt", "USDT"], ["alipay", "支付宝"], ["zpay_alipay", "支付宝聚合"]] as const).map(([value, label]) => (
                        <label key={value} className="flex cursor-pointer items-center gap-2 text-[12.5px] text-white/75"><input type="checkbox" aria-label={`支付方式 ${label}`} checked={fdPayments.includes(value)} onChange={() => fdToggle(fdPayments, value, setFdPayments)} className="h-4 w-4 accent-[#c9a227]" />{label}</label>
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="text-[11px] font-bold text-white/55">渠道</p>
                    <div className="mt-2 space-y-1.5">
                      {([["all", "全部"], ["main", siteWord()], ["agent", "合作伙伴"]] as const).map(([value, label]) => (
                        <label key={value} className="flex cursor-pointer items-center gap-2 text-[12.5px] text-white/75"><input type="radio" name="fd-channel" aria-label={`渠道 ${label}`} checked={fdChannel === value} onChange={() => { setFdChannel(value); setFdPage(1); }} className="h-4 w-4 accent-[#c9a227]" />{label}</label>
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="text-[11px] font-bold text-white/55">订单状态</p>
                    <div className="mt-2 space-y-1.5">
                      {["已交付", "已提交", "已退款", "已取消"].map((s) => (
                        <label key={s} className="flex cursor-pointer items-center gap-2 text-[12.5px] text-white/75"><input type="checkbox" aria-label={`订单状态 ${s}`} checked={fdStatuses.includes(s)} onChange={() => fdToggle(fdStatuses, s, setFdStatuses)} className="h-4 w-4 accent-[#c9a227]" />{s}</label>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>商品占比</h2>
                <div className="mt-3 space-y-3">
                  {[...(financeDashQ.data?.productBreakdown ?? [])].sort((a, b) => b.revenue - a.revenue).map((p) => (
                    <div key={p.specName}>
                      <div className="flex items-baseline justify-between gap-3 text-[12.5px]"><span className="min-w-0 truncate font-bold text-white/85">{p.specName}</span><span className="flex-none text-white/55">¥{Number(p.revenue).toFixed(2)} · {Number(p.share).toFixed(1)}% · {p.orderCount} 单</span></div>
                      <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-white/[0.07]"><div className="h-full rounded-full" style={{ width: `${Math.min(100, Math.max(0, Number(p.share) || 0))}%`, background: `linear-gradient(90deg, ${GOLD}, ${GOLD_HI})` }} /></div>
                    </div>
                  ))}
                  {(financeDashQ.data?.productBreakdown ?? []).length === 0 ? <p className="text-[12px] text-white/45">暂无数据</p> : null}
                </div>
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>销售趋势</h2>
                  <div className="flex items-center gap-4 text-[11.5px] font-bold text-white/60">
                    <span className="flex items-center gap-1.5"><span className="inline-block h-[3px] w-5 rounded-full" style={{ background: GOLD }} />销售额</span>
                    <span className="flex items-center gap-1.5"><span className="inline-block h-[3px] w-5 rounded-full bg-red-400" />退款</span>
                  </div>
                </div>
                {fdChart.trend.length === 0 ? <p className="mt-3 text-[12px] text-white/45">暂无数据</p> : (
                  <svg viewBox={`0 0 ${fdChart.W} ${fdChart.H}`} className="mt-3 w-full" role="img" aria-label="销售额与退款趋势图">
                    <polyline points={fdChart.revenueLine} fill="none" stroke={GOLD} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
                    <polyline points={fdChart.refundLine} fill="none" stroke="#f87171" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                    {fdChart.labels.map((l) => (<text key={l.date} x={l.x} y={fdChart.H - 6} textAnchor="middle" fontSize="10" fill="rgba(255,255,255,0.45)">{l.date}</text>))}
                  </svg>
                )}
              </div>

              <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4 overflow-x-auto">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>订单明细</h2>
                  <button type="button" disabled={fdExporting} onClick={() => void fdExportCsv()} className="rounded-full px-5 py-2 text-[12.5px] font-black text-black disabled:opacity-50" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{fdExporting ? "正在导出…" : "导出 CSV"}</button>
                </div>
                {financeDashQ.isPending ? <p className="mt-3 text-[12px] text-white/45">正在加载…</p> : (
                  <table className="mt-3 w-full min-w-[860px] text-left text-[12px] text-white/75">
                    <thead><tr className="text-white/40"><th className="py-2">订单号</th><th>时间</th><th>商品</th><th>金额 ¥</th><th>支付方式</th><th>订单状态</th><th>渠道</th><th>邮箱</th></tr></thead>
                    <tbody>{(financeDashQ.data?.orders ?? []).map((o) => (<tr key={o.id} className="border-t border-white/[0.06]"><td className="py-2 font-bold text-white/90">{o.id}</td><td>{new Date(o.createdAt).toLocaleString()}</td><td>{o.specName}</td><td>¥{Number(o.payableYuan).toFixed(2)}</td><td>{o.paymentName || o.paymentMethod}</td><td>{o.status}</td><td>{o.agentName || siteWord()}</td><td className="break-all">{o.email}</td></tr>))}</tbody>
                  </table>
                )}
                {(financeDashQ.data?.orders ?? []).length === 0 && !financeDashQ.isPending ? <p className="mt-3 text-[12px] text-white/45">暂无订单记录。</p> : null}
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button type="button" disabled={fdPage <= 1} onClick={() => setFdPage((p) => Math.max(1, p - 1))} className="rounded-full border border-white/18 px-4 py-2 text-[12px] font-bold text-white/70 disabled:opacity-40" style={{ borderColor: "rgba(255,255,255,0.18)" }}>上一页</button>
                  <span className="text-[12px] text-white/55">第 {financeDashQ.data?.page ?? fdPage} 页 / 共 {financeDashQ.data?.totalPages ?? 1} 页（共 {financeDashQ.data?.total ?? 0} 单）</span>
                  <button type="button" disabled={fdPage >= (financeDashQ.data?.totalPages ?? 1)} onClick={() => setFdPage((p) => p + 1)} className="rounded-full border px-4 py-2 text-[12px] font-bold text-white/70 disabled:opacity-40" style={{ borderColor: "rgba(255,255,255,0.18)" }}>下一页</button>
                </div>
              </div>
            </div>
          )}

          {page === "deploy" && (
            <div>
              <h1 className="font-display text-[26px] font-black">上线和自检</h1>
              <p className="mt-1 text-[12.5px] text-white/50">预发布先行：v2.stargpt.org 与生产 ai.stargpt.org 完全隔离（独立目录、独立数据库、独立服务）。终验在本页逐项打勾，全绿后才允许推进阶段；正式切换删除 ai 老数据前必须先备份，且切到 ai 时只迁移所有者最初那把密钥的 sha256 校验记录，不重新生成、不经第三手。</p>
              {deployMsg ? <p className="mt-2 text-[12.5px]" style={{ color: GOLD_HI }}>{deployMsg}</p> : null}
              {deployQ.data?.ok ? (
                <div className="mt-4 space-y-4">
                  <div className="grid gap-4 lg:grid-cols-2">
                    <div className="rounded-[20px] border p-4" style={{ borderColor: "rgba(201,162,39,0.45)", background: "rgba(201,162,39,0.06)" }}>
                      <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>环境与隔离</h2>
                      <div className="mt-3 space-y-2 text-[12.5px] text-white/75">
                        <p>当前环境：<b className="text-white">{deployQ.data.profile.env === "prerelease" ? "预发布" : deployQ.data.profile.env}</b> · 阶段：<b className="text-white">{deployQ.data.profile.phase}</b></p>
                        <label className="block"><span className="text-[11px] font-bold text-white/55">预发布域名</span><input aria-label="预发布域名" value={profileDraft.domain} onChange={(e) => setProfileDraft({ ...profileDraft, domain: e.target.value })} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-3 py-2 text-[12.5px] text-white" /></label>
                        <label className="block"><span className="text-[11px] font-bold text-white/55">生产域名（切换目标）</span><input aria-label="生产域名" value={profileDraft.productionDomain} onChange={(e) => setProfileDraft({ ...profileDraft, productionDomain: e.target.value })} className="mt-1 w-full rounded-[10px] border border-white/15 bg-black/50 px-3 py-2 text-[12.5px] text-white" /></label>
                        <label className="flex items-center gap-2"><input type="checkbox" aria-label="确认隔离" checked={profileDraft.isolationConfirmed} onChange={(e) => setProfileDraft({ ...profileDraft, isolationConfirmed: e.target.checked })} /><span>已确认预发布与生产物理隔离（目录/数据库/服务互不影响，老系统不碰不停）</span></label>
                        <button type="button" onClick={() => openConfirm({ title: "确认更新部署环境", detail: `预发布域名：${profileDraft.domain}\n生产域名：${profileDraft.productionDomain}\n隔离已确认：${profileDraft.isolationConfirmed ? "是" : "否"}`, actionLabel: "保存环境", run: async (reason) => { const r = await api.adminUpdateDeploymentProfile({ domain: profileDraft.domain, productionDomain: profileDraft.productionDomain, isolationConfirmed: profileDraft.isolationConfirmed, reason, secondConfirm: true }); setDeployMsg(r.ok ? "部署环境已保存并写审计" : r.reason); qc.invalidateQueries({ queryKey: ["admin-deploy"] }); } })} className="rounded-full px-4 py-2 text-[12px] font-black text-black" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>保存环境</button>
                        <p className="text-[11.5px] text-white/45">绑定域名与签证书在服务器侧完成，本页只登记与留痕；部署顺序：打包 → 子域名独立目录 → 独立库 → 绑域名证书 → 你照下方清单终验。</p>
                      </div>
                    </div>
                    <div className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                      <h2 className="font-display text-[15px] font-black text-[#8ecfff]">密钥保留（切换硬约束）</h2>
                      <div className="mt-3 space-y-2 text-[12.5px] text-white/75">
                        <p>所有者密钥记录：{deployQ.data.owner.present ? "在" : "缺失"} · {deployQ.data.owner.claimed ? "已接管（非出厂默认）" : "仍为出厂默认，未接管"} · 指纹 <span className="font-mono text-white">{deployQ.data.owner.fingerprint || "—"}</span></p>
                        <p className="text-[11.5px] leading-relaxed text-white/50">正式切到 {deployQ.data.profile.productionDomain} 时，直接迁移这条 sha256 校验记录（指纹不变即证明是最初那把），不重新生成、不经过聊天或第三手。AI 运维密钥在新库按原 scope 重签。清场、轮换、阶段推进都不会动这条记录。</p>
                        <p>所有者密钥创建时间：{deployQ.data.owner.createdAt ? new Date(deployQ.data.owner.createdAt).toLocaleString() : "—"} · 最近使用：{deployQ.data.owner.lastUsedAt ? new Date(deployQ.data.owner.lastUsedAt).toLocaleString() : "—"}</p>
                      </div>
                      <h2 className="font-display mt-4 text-[15px] font-black text-[#8ecfff]">就绪探针（自动）</h2>
                      <ul className="mt-2 space-y-1.5 text-[12.5px] text-white/70">
                        <li>{deployQ.data.readiness.realEmailChannel ? "✓" : "✗"} 真发信通道：{deployQ.data.readiness.realEmailChannel ? "已启用真实通道" : "仍是 mock（开门前刚需，先配真通道）"}</li>
                        <li>API 实例：live {deployQ.data.readiness.liveApiInstances} · mock {deployQ.data.readiness.mockApiInstances}（USDT 与卡台可先人工/半自动，支持热切换）</li>
                        <li>货架：在售规格 {deployQ.data.readiness.sellableSpecs}/{deployQ.data.readiness.totalSpecs} · 分类 {deployQ.data.readiness.categories} · 品牌 {deployQ.data.readiness.brands}</li>
                        <li>数据：总订单 {deployQ.data.readiness.totalOrders} · 演示/演练订单 {deployQ.data.readiness.demoOrders} · 演练规格 {deployQ.data.readiness.drillSpecPresent ? "在（清场时移除）" : "无"}</li>
                        <li>数据库：{deployQ.data.database.file}（{deployQ.data.database.kind} 单文件{deployQ.data.database.portable ? "，可移植" : ""}）· 迁移头 <span className="font-mono text-white">{deployQ.data.database.migrationHead}</span> · 共 {deployQ.data.database.migrationCount} 个迁移</li>
                        <li>清场将删除（演示/种子）：订单 {deployQ.data.cleanup.demoOrders} 单 · 关联行 {deployQ.data.cleanup.relatedRows} · 演练报告 {deployQ.data.cleanup.drillReports} 份 · 演练规格 {deployQ.data.cleanup.drillSpecs} 个 · 合计 {deployQ.data.cleanup.totalClearable} 条</li>
                        <li>所有者密钥认领记录：{deployQ.data.ownerClaim.exists ? "存在" : "不存在"} · {deployQ.data.ownerClaim.claimed ? "已接管（非出厂默认）" : "未接管 / 仍为出厂默认"} · 指纹 <span className="font-mono text-white">{deployQ.data.ownerClaim.fingerprint || "—"}</span>（仅指纹，不显示密钥）</li>
                      </ul>
                    </div>
                  </div>

                  <div className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>终验清单（逐项亲手点）</h2>
                      <span className="text-[12px] text-white/60">{deployQ.data.progress.done}/{deployQ.data.progress.total} 完成 · {deployQ.data.progress.percent}%{deployQ.data.progress.blocked ? ` · 受阻 ${deployQ.data.progress.blocked}` : ""}</span>
                      <span className="rounded-full px-3 py-1 text-[11px] font-black" style={deployQ.data.progress.gateReady ? { background: "#14532d", color: "#bbf7d0" } : { background: "rgba(255,255,255,0.08)", color: "#f3d98a" }}>{deployQ.data.progress.gateReady ? "门禁已绿：可推进阶段" : "门禁未绿：未完成项不能推进"}</span>
                    </div>
                    <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full" style={{ width: `${deployQ.data.progress.percent}%`, background: `linear-gradient(90deg, ${GOLD}, ${GOLD_HI})` }} /></div>
                    {(["A", "B", "C", "D", "E", "F", "G"] as const).map((g) => (
                      <div key={g} className="mt-4">
                        <h3 className="text-[12px] font-black text-white/60">{g}. {g === "A" ? "入口与身份" : g === "B" ? "商品与货架" : g === "C" ? "下单与支付人工链" : g === "D" ? "卡台" : g === "E" ? "合作伙伴" : g === "F" ? "邮箱与联动" : "上线前清场（切换日）"}</h3>
                        <div className="mt-2 space-y-2">
                          {deployQ.data.checks.filter((c) => c.groupKey === g).map((c) => (
                            <div key={c.checkKey} className="rounded-[14px] border border-white/[0.08] bg-black/30 p-3">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[12.5px] font-bold">{c.label}</span>
                                <span className="rounded-full px-2 py-0.5 text-[10.5px] font-black" style={c.status === "done" ? { background: "#14532d", color: "#bbf7d0" } : c.status === "blocked" ? { background: "#7f1d1d", color: "#fecaca" } : c.status === "na" ? { background: "rgba(255,255,255,0.12)", color: "#fff" } : { background: "rgba(255,255,255,0.06)", color: "#f3d98a" }}>{c.status === "done" ? "已完成" : c.status === "blocked" ? "受阻" : c.status === "na" ? "不适用" : "待验"}</span>
                                {c.checkedAt ? <span className="text-[11px] text-white/40">{c.checkedBy} · {new Date(c.checkedAt).toLocaleString()}</span> : null}
                              </div>
                              <p className="mt-1 text-[11.5px] leading-relaxed text-white/50">{c.hint}</p>
                              <div className="mt-2 flex flex-wrap items-center gap-2">
                                <label className="min-w-[200px] flex-1"><span className="sr-only">终验备注</span><input aria-label={`备注 ${c.label}`} value={checkNotes[c.checkKey] ?? c.note} onChange={(e) => setCheckNotes({ ...checkNotes, [c.checkKey]: e.target.value })} placeholder="备注（可选，如截图位置/单号）" className="w-full rounded-[10px] border border-white/15 bg-black/40 px-3 py-1.5 text-[12px] text-white" /></label>
                                {(["done", "blocked", "na", "todo"] as const).map((s) => (
                                  <button key={s} type="button" onClick={async () => { const r = await api.adminSetDeploymentCheck({ checkKey: c.checkKey, status: s, note: checkNotes[c.checkKey] ?? c.note }); setDeployMsg(r.ok ? `「${c.label}」已标记` : r.reason); qc.invalidateQueries({ queryKey: ["admin-deploy"] }); }} className="rounded-full px-3 py-1.5 text-[11px] font-bold" style={c.status === s ? { background: GOLD, color: "#000" } : { border: "1px solid rgba(255,255,255,0.2)", color: "#fff" }}>{s === "done" ? "完成" : s === "blocked" ? "受阻" : s === "na" ? "不适用" : "待验"}</button>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="grid gap-4 lg:grid-cols-2">
                    <div className="rounded-[20px] border border-red-400/30 bg-red-500/[0.05] p-4">
                      <h2 className="font-display text-[15px] font-black text-red-200">演示数据清场（仅所有者）</h2>
                      <p className="mt-2 text-[12.5px] leading-relaxed text-white/65">{purgePreviewQ.data?.preservedNote ?? "保留配置与所有者密钥校验记录，只删演示/演练订单及其关联与演练规格。"}</p>
                      <ul className="mt-2 space-y-1 text-[12.5px] text-white/70">
                        <li>演示/演练订单：{purgePreviewQ.data?.demoOrders ?? "—"} 单 · 关联行：{purgePreviewQ.data?.relatedRows ?? "—"}</li>
                        <li>演练报告：{purgePreviewQ.data?.drillReports ?? "—"} 份 · 演练规格：{purgePreviewQ.data?.drillSpecs ?? (purgePreviewQ.data?.drillSpecPresent ? 1 : 0)} 个 · 合计将清：{purgePreviewQ.data?.totalClearable ?? "—"} 条</li>
                        <li>数据库：{purgePreviewQ.data?.databaseFile ?? "app.db"} · 迁移头 {purgePreviewQ.data?.migrationHead ?? "—"}（共 {purgePreviewQ.data?.migrationCount ?? "—"} 个）</li>
                        <li>所有者密钥认领记录：{purgePreviewQ.data?.ownerClaimExists ? "存在" : "不存在"} · 指纹 <span className="font-mono text-white">{purgePreviewQ.data?.ownerFingerprint || "—"}</span>（仅指纹）</li>
                      </ul>
                      <button type="button" onClick={() => openConfirm({ title: "确认清理演示数据", detail: `将删除演示/演练订单 ${purgePreviewQ.data?.demoOrders ?? 0} 单及其关联、演练报告 ${purgePreviewQ.data?.drillReports ?? 0} 份、演练规格。\n保留：真实货架配置、词条、汇率、实例、模板、审计历史、所有者密钥 sha256 校验记录。`, actionLabel: "执行清场", run: async (reason) => { const r = await api.adminPurgeDemoData({ reason, secondConfirm: true }); setDeployMsg(r.ok ? `清场完成：订单 ${r.removedOrders} · 关联 ${r.removedRelated} · 报告 ${r.removedDrillReports} · 所有者密钥保留 ${r.ownerKeyPreserved ? "✓" : "✗"} 指纹 ${r.ownerFingerprint}` : r.reason); qc.invalidateQueries(); } })} className="mt-3 rounded-full border border-red-400/60 px-4 py-2 text-[12px] font-black text-red-200">执行清场</button>
                    </div>
                    <div className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
                      <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>阶段推进与正式切换</h2>
                      <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-[12.5px] leading-relaxed text-white/70">
                        <li>预发布终验全绿后，推进到「预发布就绪」。</li>
                        <li>正式切换日：先全量备份老系统（ai）并下载留档，验证可恢复。</li>
                        <li>删除 ai 老数据/老应用（备份在手才执行）。</li>
                        <li>V2 切到 ai.stargpt.org：同代码同配置，迁移所有者密钥 sha256 记录（指纹不变）。</li>
                        <li>Cloudflare 将 ai 指向 V2；v2 保留为回滚/预发布入口至少一个观察期。</li>
                        <li>切换后 24h 观察订单/支付/邮件/巡检；回滚 = DNS 指回老服务 + 恢复备份。</li>
                      </ol>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button type="button" disabled={!deployQ.data.progress.gateReady} onClick={() => openConfirm({ title: "确认推进到预发布就绪", detail: "终验清单已全绿，推进阶段为 prerelease_ready。此动作只改阶段标记并写审计，不动生产。", actionLabel: "推进阶段", run: async (reason) => { const r = await api.adminPromoteDeployment({ targetPhase: "prerelease_ready", reason, secondConfirm: true }); setDeployMsg(r.ok ? `阶段已推进：${r.phase}` : `${r.reason}${r.missing?.length ? " · 未完成：" + r.missing.join("；") : ""}`); qc.invalidateQueries({ queryKey: ["admin-deploy"] }); } })} className="rounded-full px-4 py-2 text-[12px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>推进：预发布就绪</button>
                        <button type="button" disabled={!deployQ.data.progress.gateReady} onClick={() => openConfirm({ title: "确认推进到可正式切换", detail: "终验与清场均已完成，推进阶段为 cutover_ready。真正删除 ai 老数据仍需另行批准并先完成备份，本按钮不执行删除。", actionLabel: "推进阶段", run: async (reason) => { const r = await api.adminPromoteDeployment({ targetPhase: "cutover_ready", reason, secondConfirm: true }); setDeployMsg(r.ok ? `阶段已推进：${r.phase}` : `${r.reason}${r.missing?.length ? " · 未完成：" + r.missing.join("；") : ""}`); qc.invalidateQueries({ queryKey: ["admin-deploy"] }); } })} className="rounded-full border px-4 py-2 text-[12px] font-bold disabled:opacity-40" style={{ borderColor: GOLD, color: GOLD_HI }}>推进：可正式切换</button>
                      </div>
                      {!deployQ.data.progress.gateReady ? <p className="mt-2 text-[11.5px] text-white/45">门禁未绿时按钮禁用：逐项完成上方清单（受阻项需改完成或不适用并写清备注）。</p> : null}
                    </div>
                  </div>
                </div>
              ) : <p className="mt-4 text-[12.5px] text-white/50">{deployQ.isPending ? "正在加载部署状态…" : deployQ.data?.reason ?? "加载失败，请确认密钥权限（需要工作台读取）。"}</p>}
            </div>
          )}

          {/* 操作记录（后台重整第 7 步）：动作代码换成一句中文（admin/auditWords.ts），「改坏了可以恢复」从登录和账号页搬来，恢复前先确认 */}
          {page === "audit" && (
            <div className="adm-orders">
              <div className="adm-prod-head"><h1>操作记录</h1></div>
              <p className="adm-orders-hint">谁在什么时候做了什么。被拦下或没成功的是红色的。</p>
              <Panel>
                <PanelHead title="改坏了可以恢复" aside="改设置之前系统自动存一版" />
                {(snapsQ.data?.snapshots ?? []).length ? <ul className="adm-audit-list">{(snapsQ.data?.snapshots ?? []).slice(0, 30).map((sn) => (
                  <li key={sn.id} className="adm-audit-row">
                    <div className="adm-audit-main"><b>{snapshotLabel(sn.entityType, sn.entityKey, sn.snapshotJson)}</b><span>{orderTime(sn.createdAt)} 存的 · 第 {sn.version} 版 · {OPERATOR_WORD[sn.createdBy] ?? sn.createdBy}改之前</span></div>
                    <Button kind="outline" size="sm" onClick={() => openConfirm({ title: "恢复成这一版", detail: `${snapshotLabel(sn.entityType, sn.entityKey, sn.snapshotJson)}\n${orderTime(sn.createdAt)} 存的这一版会盖掉现在的设置。`, actionLabel: "恢复", requireReason: false, run: async () => { const r = await api.adminRestoreSnapshot({ snapshotId: sn.id }); setAuditMsg(r.ok ? "已恢复。" : `没恢复成：${r.reason}`); void qc.invalidateQueries(); } })}>恢复</Button>
                  </li>
                ))}</ul> : <EmptyState text="还没有存过的版本。改一次商品、模板或设置就会有。" />}
                {auditMsg ? <p role="status" className="adm-prod-msg" data-ok={auditMsg.startsWith("已") ? "true" : "false"}>{auditMsg}</p> : null}
              </Panel>
              <div className="adm-orders-more">
                <Field label="谁做的">{(id) => <select id={id} className="adm-input" aria-label="操作者类型" value={auditOp} onChange={(e) => setAuditOp(e.target.value)}><option value="all">全部</option><option value="owner">店主</option><option value="admin">后台账号</option><option value="ai">AI 助手</option><option value="system">系统</option><option value="customer">顾客</option></select>}</Field>
                <Field label="搜索">{(id) => <input id={id} className="adm-input" aria-label="审计关键词" value={auditKw} onChange={(e) => setAuditKw(e.target.value)} placeholder="订单号、邮箱、商品名…" />}</Field>
              </div>
              {auditQ.isLoading ? <Skeleton lines={5} /> : (auditQ.data?.logs ?? []).length ? <ul className="adm-audit-list">{(auditQ.data?.logs ?? []).map((l) => { const line = auditLine(l.action); return (
                <li key={l.id} className="adm-audit-row" data-bad={line.bad ? "true" : undefined}>
                  <div className="adm-audit-main">
                    <b>{line.text}</b>
                    <span>{orderTime(l.createdAt)} · {OPERATOR_WORD[l.operatorType] ?? l.operatorType}{l.target ? ` · ${l.target}` : ""}</span>
                    {l.detailJson && l.detailJson !== "{}" || l.beforeJson || l.afterJson ? <details className="adm-audit-more"><summary>细节</summary><code>{l.action}</code>{l.detailJson && l.detailJson !== "{}" ? <pre>{l.detailJson}</pre> : null}{l.beforeJson || l.afterJson ? <pre>改之前：{l.beforeJson || "—"}{"\n"}改之后：{l.afterJson || "—"}</pre> : null}</details> : null}
                  </div>
                </li>
              ); })}</ul> : <EmptyState text={auditQ.data && !auditQ.data.ok ? auditQ.data.reason : "还没有记录。"} />}
            </div>
          )}
    </AdminShell>
  );
}
