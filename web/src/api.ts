// Typed RPC client. Types come straight from `server/src/actions.ts` — no
// codegen. `createActionClient` returns a proxy that POSTs `{action, args}`
// to `./actions` and returns the typed response.
//
// `import type { Actions }` is type-only by design: the client bundle never
// pulls in any server runtime (bun:sqlite, file APIs, etc.). With
// `verbatimModuleSyntax: true`, dropping `type` is a compile error.

import type { Actions } from "@server/actions";
import type { JobsAdminActions } from "@server/jobs/admin_actions";
import type { RestoredAdminActions } from "@server/modules/restored_admin";
import type { FulfillmentAdminActions } from "@server/modules/fulfillment_admin";
import type { GptAutoActions } from "@server/modules/gpt_auto";
import type { AgentDomainActions } from "@server/modules/agent_domains";
import type { AiSupportActions } from "@server/ai_support";
import type { LegalActions } from "@server/modules/legal";
import type { AiOperatorActions } from "@server/ai_operator";
import type { RichContentActions } from "@server/modules/rich_content";
import type { BreakerActions } from "@server/modules/breaker_admin"; // L3 熔断
import type { UsdtActions } from "@server/modules/usdt"; // USDT 聚合收款 (phase5-usdt.md)
import type { SelfCollectActions } from "@server/modules/self_collect_actions"; // 合作伙伴自有收款 (phase5-self-collect.md)
import type { AgentPermActions } from "@server/modules/agent_perm";
import type { ReferralActions } from "@server/modules/referral"; // 推广员 L6
import type { LotteryActions } from "@server/modules/lottery"; // 抽奖转盘 L7
import type { ShareActions } from "@server/modules/share"; // 商品分享
import type { ShopSupplyActions } from "@server/modules/shop_supply"; // 店主之间批发
import type { SupplyBindActions } from "@server/modules/supply_bind"; // 货源平台 › 开始用、用在哪些商品 (2026-11-10)
import type { PlanActions } from "@server/modules/plan_actions"; // 套餐开关 (B 端清单第 3 步)
import type { ShopExportActions } from "@server/modules/shop_export"; // 导出全部数据 (B 端清单第 2b 步)
import type { ShopImportActions } from "@server/modules/shop_import"; // 单店版搬家
import type { BriefActions } from "@server/modules/brief"; // 首页经营简报 (后台重整第 3 步)
import type { PayCardActions } from "@server/modules/pay_cards"; // 收款卡片 (后台重整第 5 步)
import type { CollectFieldActions } from "@server/modules/collect_fields"; // 顾客填账号发货 (功能挂件 collect_fields)
import type { AiHostingActions } from "@server/modules/ai_hosting"; // AI 托管: 手册、待办、笔记
import type { SiteAddressActions } from "@server/modules/site_address"; // 店主自己换网址前缀 (2026-11-03)
import type { HomeScreenActions } from "@server/modules/home_screen"; // 添加到手机主屏幕 (2026-12-01)
import type { HmdListingActions } from "@server/modules/hmd_listing"; // 让货名单收录
import type { TgAlertActions } from "@server/modules/tg_alerts"; // Telegram 提醒
import type { TgGroupAdminActions } from "@server/modules/tg_group_admin"; // Telegram 群机器人
import { createActionClient } from "./sdk";

const actionClient = createActionClient<typeof Actions & typeof HmdListingActions & typeof CollectFieldActions & typeof AiHostingActions & typeof ShopSupplyActions & typeof SupplyBindActions & typeof TgAlertActions & typeof TgGroupAdminActions & typeof PlanActions & typeof ShopExportActions & typeof ShopImportActions & typeof BriefActions & typeof PayCardActions & typeof SiteAddressActions & typeof HomeScreenActions & typeof JobsAdminActions & typeof RestoredAdminActions & typeof FulfillmentAdminActions & typeof GptAutoActions & typeof AgentDomainActions & typeof AiSupportActions & typeof LegalActions & typeof AiOperatorActions & typeof RichContentActions & typeof BreakerActions & typeof UsdtActions & typeof SelfCollectActions & typeof AgentPermActions & typeof ReferralActions & typeof LotteryActions & typeof ShareActions>();
// admin actions whose names do not start with "admin" (2026-11-02: the receiving-QR upload went without the key after a key
// login, the server answered not_logged_in and the page logged the owner out; tests/admin-keyed-actions.test.ts keeps this complete)
const KEYED_ACTIONS = new Set(["confirmPaid", "confirmCardApplicationPaid", "confirmCardRechargePaid", "refundOrder", "paymentUploadAlipayQr", "editTerm"]);

// The current admin login contract keeps the API key in this tab's
// sessionStorage. Inject it into authenticated admin calls without forcing
// every screen to duplicate the credential plumbing.
//
// 后台改版 L2（会话登录，L3 的接口）：
// - 用会话登录时没有密钥：空的 apiKey 不发，服务端认 HttpOnly cookie `sa_session`。
// - 回答 `step_up_required: …`（退款、确认付款等）：弹一个输验证码的小框（setStepUpHandler 注册），
//   验证通过后同一个请求重试一次；取消就把原来的回答交回页面。
// - 回答 `not_logged_in: …`：发 window 事件 "sa-not-logged-in"，后台据此回登录页。
type StepUpHandler = (reason: string) => Promise<boolean>;
let stepUpHandler: StepUpHandler | null = null;
export function setStepUpHandler(handler: StepUpHandler | null) { stepUpHandler = handler; }
const reasonOf = (result: unknown): string => (result && typeof result === "object" && "reason" in result && typeof (result as { reason: unknown }).reason === "string" ? (result as { reason: string }).reason : "");

/** Stands in for an agent's or wholesaler's key after a password + authenticator login (the cookie does the work). */
export const PARTNER_SESSION = "__session__";

export const api = new Proxy(actionClient, {
  get(target, property, receiver) {
    const value = Reflect.get(target, property, receiver) as unknown;
    if (typeof value !== "function" || typeof property !== "string") return value;
    return async (args: Record<string, unknown> = {}) => {
      const isKeyedAction = property.startsWith("admin") || KEYED_ACTIONS.has(property);
      const savedKey = typeof window === "undefined" ? "" : (window.sessionStorage.getItem("sa-admin-key") ?? "");
      let nextArgs = isKeyedAction && savedKey && !("apiKey" in args) ? { ...args, apiKey: savedKey } : args;
      if ("apiKey" in nextArgs && !nextArgs.apiKey) { const { apiKey: _drop, ...rest } = nextArgs; nextArgs = rest; }
      // a partner logged in with password + authenticator has no key: the pages keep the marker PARTNER_SESSION
      // where the key used to be, and the server takes the HttpOnly session cookie instead
      for (const k of ["secretKey", "agentKey", "wholesalerKey", "promoterKey"]) if (nextArgs[k] === PARTNER_SESSION) { const { [k]: _drop, ...rest } = nextArgs; nextArgs = rest; }
      const call = () => (value as (request: Record<string, unknown>) => Promise<unknown>)(nextArgs);
      let result = await call();
      const reason = reasonOf(result);
      if (reason.startsWith("step_up_required") && stepUpHandler && property !== "authStepUp") {
        if (await stepUpHandler(reason)) result = await call();
      } else if (reason.startsWith("not_logged_in") && property !== "authMe" && typeof window !== "undefined") {
        // authMe answering "not logged in" only means "no session cookie" (normal after a key login and on the
        // login page); treating it as a logout cleared the key right after a key login and looped forever
        window.dispatchEvent(new CustomEvent("sa-not-logged-in", { detail: { action: property } }));
      }
      return result;
    };
  },
}) as typeof actionClient;

// Re-exported for convenience so client code can do
//
//     import { api, type ApiResponse } from "./api";
//     type Article = ApiResponse<typeof api, "listArticles">["articles"][number];
//
// They are defined in ./sdk.ts.
export type { ApiRequest, ApiResponse } from "./sdk";

// ---- GPT 代充后台管理 ----
// 契约以后端（线上真相源）为准：列表返回 items，详情/重试入参为 orderId、
// 详情返回 order，行字段为 planName / dueYuan / errorMessage。底层
// actionClient 是 Proxy，对任意 action 名都可直接透传。
export type GptSubscriptionStatus = "queued" | "running" | "success" | "failed" | "needs_manual";

export interface GptSubscriptionRow {
  id: string;
  email: string;
  planName: string;
  status: GptSubscriptionStatus;
  paymentStatus: string;
  fulfillmentStatus: string;
  dueYuan: string;
  taskNo: string | null;
  errorMessage: string | null;
  paymentMethod: string;
  paymentProof: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface GptSubscriptionDetail {
  id: string;
  email: string;
  planName: string;
  status: GptSubscriptionStatus;
  paymentStatus: string;
  fulfillmentStatus: string;
  dueYuan: string;
  amountUsdt: string | null;
  taskNo: string | null;
  provider: string | null;
  captchaUrl: string | null;
  sessionJson: Record<string, unknown> | null;
  errorMessage: string | null;
  paymentMethod: string;
  paymentProof: string | null;
  lastCheckedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface GptFulfillmentSufficientCard {
  cardId: number;
  balance: number;
}

export interface GptFulfillmentAnalysis {
  orderId: string;
  planType: string;
  regionPrices: { philippines: number | null; chile: number | null };
  recommendedRegion: string | null;
  recommendedPrice: number | null;
  sufficientCards: GptFulfillmentSufficientCard[];
  suggestedCardId: number | null;
  rechargeNeeded: number | null;
  accountBalance: number | null;
  lowBalanceWarning: boolean;
  exceedsAutoLimit: boolean;
  warnings: string[];
}

export interface GptFulfillmentAnalysisResult {
  ok: boolean;
  reason: string;
  analysis: GptFulfillmentAnalysis | null;
}

export const gptAdminApi = api as typeof api & {
  adminListGptSubscriptions: (args: { status?: GptSubscriptionStatus }) => Promise<{ ok: boolean; reason: string; items: GptSubscriptionRow[] }>;
  adminGetGptSubscription: (args: { orderId: string }) => Promise<{ ok: boolean; reason: string; order: GptSubscriptionDetail | null }>;
  adminRetryGptSubscription: (args: { orderId: string }) => Promise<{ ok: boolean; reason: string; status: string }>;
  adminCancelGptSubscription: (args: { orderId: string; reason?: string }) => Promise<{ ok: boolean; reason: string }>;
  adminMarkGptSubscriptionComplete: (args: { orderId: string; note?: string }) => Promise<{ ok: boolean; reason: string }>;
  adminAnalyzeGptFulfillment: (args: { orderId: string }) => Promise<{ ok: boolean; reason: string; analysis: { orderId: string; planType: string; regionPrices: { philippines: number | null; chile: number | null }; recommendedRegion: string | null; recommendedPrice: number | null; sufficientCards: { cardId: number; balance: number }[]; suggestedCardId: number | null; rechargeNeeded: number | null; accountBalance: number | null; lowBalanceWarning: boolean; exceedsAutoLimit: boolean; warnings: string[] } | null }>;
};

// ---- GPT 代充（Orbitcard 订阅代付）----
// 后端 getSubscriptionPlans / createGptSubscriptionOrder 上线前，前端先保留
// 类型完备的封装：走同一套 ./actions 协议（见上方的 createActionClient），
// 后端补上对应 action 后无需再改客户端代码。

export interface GptSubscriptionPlan {
  id: string;
  name: string;
  description: string;
  /** 人民币售价；null 表示价格待定（后端未配置） */
  priceYuan: number | null;
  tag?: string | null;
}

export interface GptSubscriptionPlansResult {
  ok: boolean;
  reason: string;
  plans: GptSubscriptionPlan[];
}

export interface CreateGptSubscriptionOrderArgs {
  planType: string;
  email: string;
  emailConfirm: string;
  lookupPassword: string;
  /** 用户粘贴的 Session JSON 原文（后端负责解析校验） */
  sessionJson: string;
  paymentProof?: string;
  pinnedRate?: string;
  deviceCode?: string;
  agentRef?: string;
  attributionToken?: string;
}

export interface CreateGptSubscriptionOrderResult {
  ok: boolean;
  reason: string;
  orderId: string | null;
  status: string;
  dueYuan: string | null;
}

export type GptPaymentMethod = "alipay" | "usdt";

export interface GptPaymentInfo {
  rate: string;
  dueYuan: number;
  usdtAmount: string | null;
  usdtAddress: string;
  usdtNetwork: string;
  networks: Array<{ key: string; name: string; address: string; hint: string }>;
  alipayReceiver: string;
  alipayNote: string;
  alipayUrl: string;
  alipayQrUrl: string;
}

export interface SubmitGptPaymentProofArgs {
  orderId: string;
  email: string;
  lookupPassword: string;
  paymentMethod: GptPaymentMethod;
  paymentProof: string;
  usdtAmount?: string;
  network?: string;
}

export interface SubmitGptPaymentProofResult {
  ok: boolean;
  reason: string;
}

export interface GptSubscriptionLookupRow {
  id: string;
  email: string;
  planType: string;
  planName: string;
  paymentRegion: string | null;
  status: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  taskNo: string | null;
  clientOrderNo: string | null;
  cardIdUsed: number | null;
  upstreamStatus: string | null;
  subscriptionSucceeded: number | null;
  captchaStage: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  serviceFee: string;
  idempotencyKey: string;
  dueYuan: string;
  usdtAmount: string | null;
  paymentMethod: string;
  paymentProof?: string | null;
  emailStatus: string;
  createdAt: number;
  updatedAt: number;
  paidAt: number | null;
  deliveredAt: number | null;
}

export interface LookupGptSubscriptionsResult {
  orders: GptSubscriptionLookupRow[];
}

// GPT 代充接口由独立业务模块提供。这里把前端使用到的请求与返回契约集中声明，
// 所有调用仍走同一套 ./actions 协议。
const gptActionClient = api as unknown as {
  getSubscriptionPlans: (args: Record<string, unknown>) => Promise<GptSubscriptionPlansResult>;
  createGptSubscriptionOrder: (args: CreateGptSubscriptionOrderArgs) => Promise<CreateGptSubscriptionOrderResult>;
  getPaymentInfo: (args: { kind: "gpt_topup"; methodKey: GptPaymentMethod; payableYuan: number }) => Promise<GptPaymentInfo>;
  submitGptPaymentProof: (args: SubmitGptPaymentProofArgs) => Promise<SubmitGptPaymentProofResult>;
  lookupGptSubscriptions: (args: { email: string; lookupPassword: string }) => Promise<LookupGptSubscriptionsResult>;
};

export function getSubscriptionPlans(args: { agentRef?: string; hostname?: string } = {}): Promise<GptSubscriptionPlansResult> {
  return gptActionClient.getSubscriptionPlans(args);
}

export function createGptSubscriptionOrder(args: CreateGptSubscriptionOrderArgs): Promise<CreateGptSubscriptionOrderResult> {
  return gptActionClient.createGptSubscriptionOrder(args);
}

export function submitGptPaymentProof(args: SubmitGptPaymentProofArgs): Promise<SubmitGptPaymentProofResult> {
  return gptActionClient.submitGptPaymentProof(args);
}

export function lookupGptSubscriptions(args: { email: string; lookupPassword: string }): Promise<LookupGptSubscriptionsResult> {
  return gptActionClient.lookupGptSubscriptions(args);
}

// ---- 支付宝跳转支付 ----
// 后端 zpayCreatePayment 由独立支付模块提供：按订单金额加收 2% 手续费后
// 返回收银台跳转地址，前端拿到 payUrl 直接跳转，付款成功后由后端回调
// 自动确认并发货。这里只走支付宝，payType 固定传 "alipay"。

export type ZpayPayType = "alipay" | "wxpay";

export interface ZpayCreatePaymentArgs {
  orderId: string;
  email: string;
  lookupPassword: string;
  payType: ZpayPayType;
  managed?: boolean;
  origin?: string;
}

export interface ZpayCreatePaymentResult {
  ok?: boolean;
  reason?: string;
  payUrl: string;
  payableYuan: number;
  feeYuan: number;
  orderAmountYuan: number;
}

const zpayActionClient = api as unknown as {
  zpayCreatePayment: (args: ZpayCreatePaymentArgs) => Promise<ZpayCreatePaymentResult>;
};

export function zpayCreatePayment(args: ZpayCreatePaymentArgs): Promise<ZpayCreatePaymentResult> {
  return zpayActionClient.zpayCreatePayment({ ...args, origin: window.location.origin });
}

// ---- 支付宝官方手机网页支付（alipay_wap）----
// 后端 alipayCreatePayment 由官方支付宝模块提供：methodKey 为
// "alipay_wap"，显示名"支付宝"。与人工支付宝（methodKey "alipay"，
// 收款码 + 提交凭证）完全独立，互不影响。后端按订单金额加收 2%
// 手续费并计算实付金额，返回 payUrl 后前端直接跳转到支付宝收银台，
// 付款成功后由后端回调自动确认并发货，不用再提交凭证。
// 入参的查单凭证字段名为 lookupPassword，与人工/ZPay 流程一致，
// 前端下单时保存的查单密码映射到这个字段。

export interface AlipayCreatePaymentArgs {
  orderId: string;
  email: string;
  lookupPassword: string;
  origin?: string;
}

export interface AlipayCreatePaymentResult {
  ok: boolean;
  reason?: string;
  payUrl: string;
  /** 后端计算的实付金额（已含 2% 手续费）；后端未返回时为 undefined */
  payableYuan?: number;
  /** 后端计算的手续费金额 */
  feeYuan?: number;
  /** 订单商品金额（未含手续费） */
  orderAmountYuan?: number;
  /** 兼容后端可能使用的实付金额字段名 */
  totalAmountYuan?: number;
  amountYuan?: number;
}

/** 从后端返回里取实付金额，兼容几种字段命名；没有返回时为 null。 */
export function alipayWapReturnedPayableYuan(result: AlipayCreatePaymentResult | null | undefined): number | null {
  if (!result) return null;
  const value = result.payableYuan ?? result.totalAmountYuan ?? result.amountYuan;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const alipayWapActionClient = api as unknown as {
  alipayCreatePayment: (args: AlipayCreatePaymentArgs) => Promise<AlipayCreatePaymentResult>;
};

export function alipayCreatePayment(args: AlipayCreatePaymentArgs): Promise<AlipayCreatePaymentResult> {
  // a computer gets Alipay's desktop cashier when the admin turned it on (the server decides)
  const device = window.matchMedia?.("(pointer: fine) and (min-width: 1024px)").matches && !/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? "pc" : "mobile";
  return alipayWapActionClient.alipayCreatePayment({ ...args, origin: window.location.origin, device } as AlipayCreatePaymentArgs);
}

// ---- BBpay（支付宝直连，每家店自己的 BBpay 商户）----
// 和 alipay_wap 一样：后端返回 payUrl，前端直接跳转，付款后 BBpay 回调自动确认发货。
// 电脑上用支付宝电脑收银台（channel page），手机用手机网页（wap）。

const bbpayActionClient = api as unknown as {
  bbpayCreatePayment: (args: AlipayCreatePaymentArgs & { device?: "pc" | "mobile" }) => Promise<AlipayCreatePaymentResult>;
};

export function bbpayCreatePayment(args: AlipayCreatePaymentArgs): Promise<AlipayCreatePaymentResult> {
  const device = window.matchMedia?.("(pointer: fine) and (min-width: 1024px)").matches && !/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? "pc" : "mobile";
  return bbpayActionClient.bbpayCreatePayment({ ...args, origin: window.location.origin, device });
}

// ---- Stripe（店主自己的 Stripe 账号，2026-11-27）----
// 和 BBpay 一样：后端返回 Stripe 付款页的 payUrl，前端直接跳转；付完 Stripe 通知店铺，店铺再向 Stripe 查一次才发货。
const stripeActionClient = api as unknown as {
  stripeCreatePayment: (args: AlipayCreatePaymentArgs) => Promise<AlipayCreatePaymentResult>;
};
export function stripeCreatePayment(args: AlipayCreatePaymentArgs): Promise<AlipayCreatePaymentResult> {
  return stripeActionClient.stripeCreatePayment({ ...args, origin: window.location.origin } as AlipayCreatePaymentArgs);
}

// ---- 虎皮椒微信支付（xunhu）----
// 后端 xunhuCreatePayment 由虎皮椒微信支付模块提供：methodKey 为
// "xunhu"，显示名"微信支付"。不走凭证，付款页点按钮调后端拿 payUrl
// 直接跳转。注意：虎皮椒的微信唤醒跳转已关闭，用户跳转后看到的是
// 付款码页面，需要截图保存付款码再用微信扫码支付。
// 入参的查单凭证字段名为 lookupPassword，与其他流程一致，
// 前端下单时保存的查单密码映射到这个字段。

export interface XunhuCreatePaymentArgs {
  orderId: string;
  email: string;
  lookupPassword: string;
  origin?: string;
}

export interface XunhuCreatePaymentResult {
  ok: boolean;
  reason?: string;
  payUrl: string;
  /** 后端计算的实付金额；后端未返回时为 undefined */
  payableYuan?: number;
  /** 兼容后端可能使用的实付金额字段名 */
  totalAmountYuan?: number;
  amountYuan?: number;
  /** 后端计算的手续费金额（后端返回字符串两位小数）；后端未返回时为 undefined */
  feeYuan?: number | string;
  /** 订单商品金额，未含手续费；后端未返回时为 undefined */
  orderAmountYuan?: number;
}

/** 从后端返回里取实付金额，兼容几种字段命名；没有返回时为 null。 */
export function xunhuReturnedPayableYuan(result: XunhuCreatePaymentResult | null | undefined): number | null {
  if (!result) return null;
  const value = result.payableYuan ?? result.totalAmountYuan ?? result.amountYuan;
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** 从后端返回里取手续费金额，兼容字符串/数字；没有返回时为 null。 */
export function xunhuReturnedFeeYuan(result: XunhuCreatePaymentResult | null | undefined): number | null {
  if (!result) return null;
  const n = typeof result.feeYuan === "string" ? Number(result.feeYuan) : result.feeYuan;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

const xunhuActionClient = api as unknown as {
  xunhuCreatePayment: (args: XunhuCreatePaymentArgs) => Promise<XunhuCreatePaymentResult>;
};

export function xunhuCreatePayment(args: XunhuCreatePaymentArgs): Promise<XunhuCreatePaymentResult> {
  return xunhuActionClient.xunhuCreatePayment({ ...args, origin: window.location.origin });
}

// ---- 财务看盘 ----
// 后端 adminFinanceDashboard 已上线生产，这里只声明前端使用的契约。
// apiKey 由 api 合作伙伴对 admin* 开头 action 自动注入。

export interface FinanceDashboardSummary {
  totalRevenue: number;
  refundTotal: number;
  netRevenue: number;
  pendingAmount: number;
  orderCount: number;
  refundCount: number;
}

export interface FinanceDashboardProduct {
  specName: string;
  revenue: number;
  orderCount: number;
  share: number;
}

/** 收入页「按收款方式」（后台重整第 7 步） */
export interface FinanceDashboardMethod {
  method: string;
  name: string;
  revenue: number;
  orderCount: number;
  share: number;
}
export interface FinanceDashboardTrendPoint {
  date: string;
  revenue: number;
  refund: number;
  orderCount: number;
}

export interface FinanceDashboardOrder {
  id: string;
  email: string;
  specName: string;
  payableYuan: number;
  paymentMethod: string;
  paymentName: string;
  status: string;
  paymentStatus: string;
  agentRef: string | null;
  agentName: string | null;
  createdAt: number;
}

export interface FinanceDashboardResult {
  ok: boolean;
  reason: string;
  summary: FinanceDashboardSummary;
  productBreakdown: FinanceDashboardProduct[];
  methodBreakdown?: FinanceDashboardMethod[];
  trend: FinanceDashboardTrendPoint[];
  orders: FinanceDashboardOrder[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface FinanceDashboardArgs {
  startDate?: number;
  endDate?: number;
  specNames?: string[];
  paymentMethods?: string[];
  channel?: "all" | "main" | "agent";
  agentId?: number;
  statuses?: string[];
  page?: number;
  pageSize?: number;
}

export const financeDashboardApi = api as typeof api & {
  adminFinanceDashboard: (args: FinanceDashboardArgs) => Promise<FinanceDashboardResult>;
};

// ---- 合作结算细化（结算方式管理 / 结算单确认）----
// 以下 6 个 action 已在生产后端上线，本地 server/src/actions.ts 的 Actions
// 类型尚未声明。按本文件既有模式（gptAdminApi / financeDashboardApi /
// agentPricingApi）以显式类型断言封装，避免直接调用触发严格 TS 报错。
// admin* 开头 action 的 apiKey 由上方的 api 合作伙伴自动注入。
export interface SettlementMethod {
  id: number;
  name: string;
  description: string;
  sortOrder: number;
  isActive: number;
}

export interface AgentSettlementConfirmRow {
  id: string;
  weekKey: string;
  totalCommission: string;
  goodsTotal: string;
  openCardTotal: string;
  rechargeTotal: string;
  sourcedTotal: string;
  gptTopupTotal: string;
  ordersCount: number;
  status: string;
  createdAt: number;
  paidAt: number | null;
  confirmedAt: number | null;
  payoutMethod: string | null;
  payoutAccount: string | null;
  autoConfirmed: number;
}

export const settlementRefineAdminApi = api as typeof api & {
  adminListSettlementMethods: (args: Record<string, never>) => Promise<{ ok: boolean; reason: string; methods: SettlementMethod[] }>;
  adminSaveSettlementMethod: (args: { id?: number; name: string; description: string; sortOrder: number; isActive: number }) => Promise<{ ok: boolean; reason: string; id: number; name: string; description: string; sortOrder: number; isActive: number }>;
  adminDeleteSettlementMethod: (args: { id: number }) => Promise<{ ok: boolean; reason: string; id: number }>;
  adminBatchMarkSettled: (args: { settlementIds: string[] }) => Promise<{ ok: boolean; reason: string; settled: number }>;
};

// 合作伙伴端接口沿用合作中心既有模式：secretKey 从 sessionStorage("sa-agent-key")
// 读取后随参数显式传递，后端据此识别合作伙伴身份。agentId 为生产接口声明的
// 参数，前端登录态中没有合作伙伴数字 ID，这里传 secretKey 的同时可选携带。
export const agentSettlementApi = api as unknown as {
  agentListMySettlements: (args: { agentId?: number; secretKey: string }) => Promise<{ ok: boolean; reason: string; settlements: AgentSettlementConfirmRow[]; methods: SettlementMethod[] }>;
  agentConfirmSettlement: (args: { agentId?: number; secretKey: string; settlementId: string; payoutMethod: string; payoutAccount: string }) => Promise<{ ok: boolean; reason: string }>;
};

// 批发商管理（2026-10-18；2026-10-19 改 USDT 口径）
// 金额统一 USDT：余额和流水金额都是字符串（避免浮点误差），折扣用百分比
// 数字（discountPct，98 表示按平台 USDT 价的 98% 扣款）。
export type Wholesaler = {
  id: number;
  name: string;
  contact: string;
  discountPct: number;
  balanceUsdt: string;
  rateLimitPerMin: number;
  isActive: number;
  createdAt: number;
};

export type WholesalerLedgerEntry = {
  id: number;
  kind: string;
  amountUsdt: string;
  balanceAfterUsdt: string;
  refId: string;
  note: string;
  createdAt: number;
};

export const wholesalerAdminApi = api as typeof api & {
  adminListWholesalers: (args: Record<string, never>) => Promise<{ ok: boolean; reason: string; wholesalers: Wholesaler[] }>;
  adminCreateWholesaler: (args: { name: string; contact: string; discountPct: number; rateLimitPerMin: number }) => Promise<{ ok: boolean; reason: string; id: number | null; apiKey: string | null }>;
  adminUpdateWholesaler: (args: { id: number; name?: string; contact?: string; discountPct?: number; rateLimitPerMin?: number; isActive?: number }) => Promise<{ ok: boolean; reason: string }>;
  adminRechargeWholesaler: (args: { id: number; amountUsdt: string; note: string }) => Promise<{ ok: boolean; reason: string; balanceUsdt: string | null }>;
  adminRegenerateWholesalerKey: (args: { id: number }) => Promise<{ ok: boolean; reason: string; apiKey: string | null }>;
  adminWholesalerLedger: (args: { id: number; page: number; pageSize: number }) => Promise<{ ok: boolean; reason: string; entries: WholesalerLedgerEntry[]; total: number }>;
  // 单品定价（2026-10-23）
  adminListWholesalerPrices: (args: { id: number }) => Promise<{ ok: boolean; reason: string; enabled: boolean; rate: string; unpricedMode: string; discountPct: number; items: WholesalerPriceItem[] }>;
  adminSaveWholesalerPrice: (args: { id: number; specId: number; mode: WholesalerPriceMode; priceUsdt?: string; allowBelowCost?: boolean; confirmOutlier?: boolean }) => Promise<{ ok: boolean; reason: string; discountUsdt: string | null; costCents: number | null }>;
  adminCopyWholesalerPrices: (args: { fromId: number; toId: number; dryRun: boolean }) => Promise<{ ok: boolean; reason: string; changes: WholesalerPriceChange[] }>;
  adminSetWholesalerUnpricedMode: (args: { id: number; mode: "discount" | "hidden" }) => Promise<{ ok: boolean; reason: string }>;
};

// 批发商单品定价（2026-10-23）：mode 'discount' = 没有专属价（按折扣算），'fixed' = 专属价（USDT），'hidden' = 不卖。
// live* = 现在实际的价（总开关关着时一律按折扣），on* = 总开关打开后的价；kind 'below_cost' = 专属价低于成本，暂停卖。
export type WholesalerPriceMode = "discount" | "fixed" | "hidden";
export type WholesalerPriceItem = {
  specId: number;
  specName: string;
  priceYuan: number;
  discountUsdt: string;
  costCents: number | null;
  mode: WholesalerPriceMode;
  priceUsdt: string | null;
  allowBelowCost: boolean;
  updatedAt: number;
  liveKind: "price" | "hidden" | "below_cost";
  liveUsdt: string | null;
  liveSource: string;
  onKind: "price" | "hidden" | "below_cost";
  onUsdt: string | null;
  onSource: string;
};
export type WholesalerPriceChange = {
  specId: number;
  specName: string;
  before: { mode: string; priceUsdt: string | null; allowBelowCost: boolean };
  after: { mode: string; priceUsdt: string | null; allowBelowCost: boolean };
};

// ---- 批发商前台接口（wholesalerKey 鉴权）----
// 批发商在合作中心用管理员发给他的 API Key（wh_ 开头）登录后调用。
// 商品只返回折扣后的批发价，不返回零售价。下单成功直接返回卡密数组，
// 不走邮箱。wholesalerGetContact 公开无鉴权，只读批发合作推特号。
export interface WholesalerProduct {
  specId: number;
  specName: string;
  wholesalePriceUsdt: string;
  stock: number;
  /** 2026-10-23: 'fixed' = 专属价（固定 USDT，不跟汇率变），'discount' = 按默认折扣算 */
  priceType?: "fixed" | "discount";
  /** 专属价最后修改时间（毫秒）；折扣价为 0 */
  priceUpdatedAt?: number;
}

export interface WholesalerOrder {
  id: string;
  orderId?: string;
  specId?: number;
  specName: string;
  quantity: number;
  totalUsdt: string;
  status?: string;
  createdAt: number;
  codes?: string[];
}

export const wholesalerApi = api as unknown as {
  wholesalerGetBalance: (args: { wholesalerKey: string }) => Promise<{ ok: boolean; reason: string; balanceUsdt: string; discountPct: number; name: string }>;
  wholesalerGetProducts: (args: { wholesalerKey: string }) => Promise<{ ok: boolean; reason: string; products: WholesalerProduct[] }>;
  wholesalerCreateOrder: (args: { wholesalerKey: string; specId: number; quantity: number; wholesalerOrderNo: string; expectedUnitPriceUsdt?: string }) => Promise<{ ok: boolean; reason: string; orderId: string; totalUsdt: string; codes: string[] }>;
  wholesalerGetOrder: (args: { wholesalerKey: string; orderId: string }) => Promise<{ ok: boolean; reason: string; order: WholesalerOrder | null; codes: string[] }>;
  wholesalerListOrders: (args: { wholesalerKey: string; page: number; pageSize: number }) => Promise<{ ok: boolean; reason: string; orders: WholesalerOrder[]; total: number }>;
  wholesalerGetLedger: (args: { wholesalerKey: string; page: number; pageSize: number }) => Promise<{ ok: boolean; reason: string; entries: WholesalerLedgerEntry[]; total: number }>;
  wholesalerGetRechargeInfo: (args: { wholesalerKey: string }) => Promise<{ ok: boolean; reason: string; address: string; network: string; minRechargeUsdt: string }>;
  wholesalerSubmitRechargeTx: (args: { wholesalerKey: string; txid: string; amountUsdt: string }) => Promise<{ ok: boolean; reason: string; creditedUsdt: string; balanceUsdt: string }>;
  wholesalerGetContact: (args: Record<string, never>) => Promise<{ ok: boolean; reason: string; twitter: string }>;
};
