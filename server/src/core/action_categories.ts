// 地基 A · 每个 action 的类别 (统一规范 第 8 条, 熔断清单 A 第 3 条).
//
// Every RPC action is listed here with ONE category. The site gate (维护 /
// 熔断) decides by category, never by name prefix. tests/site-gate.test.ts
// fails when an action exists that is not listed here: a new action must be
// added by the line that adds it.
//
// Categories:
//   public_read        storefront reads anyone may call
//   customer           a customer's own order lookups and self-service
//   order_create       creates an order / card application / recharge / GPT order
//   payment_create     opens a payment or submits a payment proof
//   delivery           releases goods (customer confirm link, direct deliver)
//   card_reveal        shows card numbers / codes
//   agent              agent portal and agent applications
//   wholesaler         wholesaler API
//   referral           promoters (推广员, later line)
//   payout             a partner confirms or asks for a payout
//   admin_payout       the admin marks payouts paid
//   admin_read         admin pages that only read
//   admin_write        admin changes
//   owner_only         keys, receiving accounts, deployment (owner only)
//   auth               login / session / TOTP
//   callback_internal  jobs ticks and payment callbacks
export const ACTION_CATEGORY_NAMES = [
  "public_read", "customer", "order_create", "payment_create", "delivery", "card_reveal", "agent", "wholesaler", "referral",
  "payout", "admin_payout", "admin_read", "admin_write", "owner_only", "auth", "callback_internal",
] as const;
export type ActionCategory = (typeof ACTION_CATEGORY_NAMES)[number];

export const ACTION_CATEGORIES: Record<string, ActionCategory> = {
  // 商品富文本 + 横幅 (modules/rich_content.ts)
  getProductRichContent: "public_read", getStoreBanners: "public_read", trackBanner: "public_read",
  adminRichContentOverview: "admin_read", adminGetRichDoc: "admin_read", adminGetRichDocVersion: "admin_read", adminListBanners: "admin_read",
  adminSaveRichDoc: "admin_write", adminRestoreRichDocVersion: "admin_write", adminRetranslateRichDoc: "admin_write", adminDeleteSnippet: "admin_write",
  adminTranslateRichContent: "admin_write", adminUploadContentImage: "admin_write", adminSaveBanner: "admin_write", adminDeleteBanner: "admin_write", adminReorderBanners: "admin_write",
  // L3 熔断 (modules/breaker_admin.ts): changes are the owner's (owner_only), reads are admin_read
  getSiteNotice: "public_read",
  // 套餐开关 (modules/plan_actions.ts, B 端清单第 3 步)
  // 导出全部数据 (modules/shop_export.ts): a read, so a frozen or closed shop's owner can still take the data away;
  // the handler itself allows the owner only, and auth.ts asks for a fresh code
  adminExportShopData: "admin_read",
  // 单店版搬家 (modules/shop_import.ts): writes a whole shop in, owner only
  adminImportShopPack: "owner_only",
  adminImportFakaBackup: "owner_only",
  adminBrief: "admin_read", adminDismissSetupChecklist: "admin_write",
  adminHmdListing: "admin_read", adminHmdListingSet: "admin_write", adminHmdListingCode: "admin_write", // 让货名单收录 (modules/hmd_listing.ts)
  adminPaymentDirectory: "admin_read", adminPayConnect: "admin_write",
  adminPayCards: "admin_read", adminPayCardSave: "admin_write", adminPayCardSwitch: "admin_write", // 收款卡片 (后台重整第 5 步)
  adminSiteAddress: "admin_read", adminSiteAddressChange: "owner_only", adminSiteAddressOwn: "owner_only", // 店主自己换网址前缀 / 用自己的域名 (2026-11-03)
  adminSaveHomeIcons: "admin_write", adminResetHomeIcons: "admin_write", // 添加到手机主屏幕 (modules/home_screen.ts, 2026-12-01): the shop's phone icon
  adminTgStatus: "admin_read", adminTgBind: "owner_only", adminTgUnbind: "owner_only", adminTgTest: "admin_write", adminTgSilent: "admin_write", tgStatusPull: "callback_internal", // Telegram 提醒 (modules/tg_alerts.ts)
  adminTgOpsSave: "owner_only", tgOpPull: "callback_internal", // Telegram 管店 (modules/tg_manage.ts): the shop runs each press through the gates of the action it stands for
  adminTgGroupStatus: "admin_read", adminTgGroupBind: "owner_only", adminTgGroupSave: "admin_write", adminTgGroupUnbind: "owner_only", adminTgGroupUndo: "admin_write", adminTgDrawCreate: "admin_write", adminTgDrawAgain: "admin_write", adminTgDrawCancel: "admin_write", // Telegram 群机器人 (modules/tg_group_admin.ts)
  adminPlanStatus: "admin_read", adminApplyPlanState: "owner_only", planStatePush: "callback_internal", bbpayRedeemPush: "callback_internal", platformMailPush: "callback_internal", platformAiPush: "callback_internal", adminAcceptAup: "owner_only",
  adminUploadBrandCover: "admin_write", // 商品主图
  adminBreakerOverview: "admin_read", adminBreakerQueue: "admin_read", adminBreakerGetRecon: "admin_read", adminBreakerRules: "admin_read", adminBreakerHits: "admin_read",
  adminBreakerRaise: "owner_only", adminBreakerLower: "owner_only", adminBreakerTotpSetup: "owner_only", adminBreakerTotpConfirm: "owner_only",
  adminBreakerSetPassphrase: "owner_only", adminBreakerTripLocal: "owner_only", adminBreakerReleaseLocal: "owner_only", adminBreakerReleaseHold: "owner_only",
  adminBreakerReleaseAll: "owner_only", adminBreakerRunRecon: "owner_only", adminBreakerUpdateRule: "owner_only", adminBreakerCancelHit: "owner_only",
  // USDT 聚合收款 (modules/usdt.ts, phase5-usdt.md)
  usdtChains: "public_read", getAllowedMethods: "public_read", usdtIntentStatus: "customer",
  usdtOpenIntent: "payment_create", usdtSubmitHint: "payment_create", usdtRequestTopup: "payment_create",
  adminUsdtOverview: "admin_read", adminUsdtListDeposits: "admin_read",
  adminUsdtAutoDisclaimer: "admin_read", adminAcceptUsdtAutoDisclaimer: "admin_write", // USDT 自动收款免责 (2026-11-04)
  adminUsdtSaveChain: "admin_write", adminUsdtMatchDeposit: "admin_write", adminUsdtMarkRefunded: "admin_write", adminUsdtIgnoreDeposit: "admin_write",
  adminUsdtReleaseHeld: "admin_write", adminUsdtReleaseUnderpaid: "admin_write", adminUsdtResetBreaker: "admin_write", adminUsdtScanNow: "admin_write",
  adminUsdtRequestAddress: "owner_only",
  wholesalerOpenRecharge: "wholesaler", wholesalerRechargeStatus: "wholesaler",
  // 合作伙伴自有收款 (modules/self_collect_actions.ts, phase5-self-collect.md)
  agentScOverview: "agent", agentScLedger: "agent", agentScOrders: "agent", agentScStatement: "agent", agentScComplaints: "agent", agentScReplyComplaint: "agent",
  agentScConfirm: "delivery", agentScCancel: "agent", agentScUploadQr: "agent", agentScRequestUsdtAddress: "agent", agentScSaveGateway: "agent", agentScSelfTest: "agent",
  agentScTransferCommission: "payout",
  scCheckoutMethods: "public_read", scOrderPayInfo: "customer", scSubmitPayerNote: "customer", scFileComplaint: "customer",
  adminScOverview: "admin_read", adminScOrders: "admin_read", adminScComplaints: "admin_read",
  adminScSaveAgent: "admin_write", adminScRecordTopup: "admin_write", adminScFreeze: "admin_write", adminScUnfreeze: "admin_write", adminScConfirmManual: "admin_write",
  adminScRetryFunding: "admin_write", adminScReturnShare: "admin_write", adminScCloseComplaint: "admin_write", adminScTick: "admin_write",
  adminScAdjust: "owner_only", adminScCompensate: "owner_only", adminScSetInstanceOwner: "owner_only", adminScSaveReceiving: "owner_only",
  // 合作后台权限和分级 (modules/agent_perm.ts)
  agentMyPermissions: "agent", agentOpLog: "agent", agentApplyTier: "agent", agentSetHandoff: "agent", agentRequestAction: "agent",
  agentListMyRequests: "agent", agentResendDeliveryEmail: "agent", agentRevealEmail: "agent", agentDirectResend: "delivery",
  adminAgentPermOverview: "admin_read", adminAgentPermDetail: "admin_read", adminListAgentTierApplications: "admin_read", adminListAgentRequests: "admin_read",
  adminListAgentResends: "admin_read", adminAgentOpLog: "admin_read", adminGetAgentTierDoc: "admin_read",
  adminSetAgentTierRule: "admin_write", adminSetAgentPermOverride: "admin_write", adminSetAgentTier: "admin_write", adminSetAgentSuspended: "admin_write",
  adminDecideAgentTierApplication: "admin_write", adminDecideAgentRequest: "admin_write", adminReviewAgentResend: "admin_write",
  adminRecordAgentDeposit: "admin_payout", adminRefundAgentDeposit: "admin_payout",
  // 推广员 L6 (modules/referral.ts) + the weekly payout list (core/payouts.ts)
  referralPublicInfo: "public_read", recordPromoterClick: "public_read",
  referralSendSignupCode: "referral", referralSignup: "referral", referralMe: "referral",
  referralSetPayoutAccount: "payout",
  adminReferralOverview: "admin_read", adminPromoterDetail: "admin_read", adminPayoutList: "admin_read",
  adminCreatePromoter: "admin_write", adminSetPromoterStatus: "admin_write", adminReferralAddFaq: "admin_write",
  adminAdjustPromoter: "admin_payout", adminForfeitPromoterCommission: "admin_payout", adminBuildPayoutList: "admin_payout",
  adminConfirmPayoutOverCap: "admin_payout", adminMarkPayoutLinePaid: "admin_payout",
  // 抽奖转盘 L7 (modules/lottery.ts)
  lotteryPublicInfo: "public_read", lotteryMine: "customer", lotteryDraw: "customer", lotterySwapToCoupon: "customer",
  lotterySendClaimCode: "payout", lotteryClaimCash: "payout",
  adminLotteryOverview: "admin_read", adminLotterySimulate: "admin_read", adminLotteryDraws: "admin_read", adminLotteryRewards: "admin_read",
  adminLotterySaveCampaign: "admin_write", adminLotterySavePrizes: "admin_write", adminLotteryStartCampaign: "admin_write", adminLotteryEndCampaign: "admin_write",
  adminLotteryNewCampaign: "admin_write", adminLotteryAddFaq: "admin_write",
  adminLotteryDecide: "admin_payout", adminLotterySettleDebt: "admin_payout",
  // 商品分享 (modules/share.ts)
  shareLink: "public_read", adminShareSettings: "admin_read",
  // 地基 A + B owner handles (modules/foundation_admin.ts)
  adminSiteGateStatus: "admin_read", adminListDelayedChanges: "admin_read", adminListHolds: "admin_read",
  adminReleaseDelayedChange: "owner_only", adminRevokeDelayedChange: "admin_write",
  // admin_payout
  adminBatchMarkSettled: "admin_payout", adminMarkSettlementPaid: "admin_payout",
  // admin_read
  adminAgentV2Overview: "admin_read", adminAiFaqList: "admin_read", adminAiSupportUnanswered: "admin_read", adminAnalyzeGptFulfillment: "admin_read",
  adminCardCenterOverview: "admin_read", adminCardLedger: "admin_read", adminCardLedgerDetail: "admin_read", adminCheckPoolSupplier: "admin_read",
  adminDashboard: "admin_read", adminDeploymentPurgePreview: "admin_read", adminEmailOverview: "admin_read", adminFinanceDashboard: "admin_read",
  adminFinanceOverview: "admin_read", adminGetBlockchainMode: "admin_read", adminGetDeployment: "admin_read", adminGetFlowDetail: "admin_read",
  adminGetGptSubscription: "admin_read", adminGetHealth: "admin_read", adminGetOrderDetail: "admin_read", adminGetPaymentSettings: "admin_read",
  adminGetSettlementDetail: "admin_read", adminGetSpec: "admin_read", adminListActivityQueue: "admin_read", adminListAdapters: "admin_read",
  adminListAgentApplications: "admin_read", adminListAgentGptPrices: "admin_read", adminListAgentPrices: "admin_read", adminListAgents: "admin_read",
  adminListAlipayAccounts: "admin_read", adminListAudit: "admin_read", adminListBlacklist: "admin_read", adminListBrands: "admin_read",
  adminListCategories: "admin_read", adminListContactMethods: "admin_read", adminListContentTranslations: "admin_read", adminListCoupons: "admin_read",
  adminListDrills: "admin_read", adminListFlows: "admin_read", adminListFulfillmentMethods: "admin_read", adminListGptSubscriptions: "admin_read",
  adminListInstances: "admin_read", adminListJobs: "admin_read", adminListKeys: "admin_read", adminListOrders: "admin_read",
  adminListPaymentMethods: "admin_read", adminListPaymentOptions: "admin_read", adminListPaymentProofs: "admin_read", adminListPoolSpecs: "admin_read",
  adminListProductUsdtTiers: "admin_read", adminListRefunds: "admin_read", adminListRestockProviders: "admin_read", adminListSettlementMethods: "admin_read",
  adminListSettlements: "admin_read", adminListSnapshots: "admin_read", adminListSourcedProducts: "admin_read", adminListSpecCosts: "admin_read",
  adminListSupplySources: "admin_read", adminListTerms: "admin_read", adminListUsdtTiers: "admin_read", adminListVerifyQueue: "admin_read",
  adminListVoucherCodes: "admin_read", adminListVoucherPools: "admin_read", adminListWholesalers: "admin_read", adminPreviewEmailTemplate: "admin_read",
  adminPreviewTierRate: "admin_read", adminProductHealth: "admin_read", adminProviderDashboard: "admin_read", adminQueryOriginal: "admin_read",
  adminRevealOrderFields: "admin_read", adminWholesalerLedger: "admin_read",
  // admin_write
  adminAddBlacklist: "admin_write", adminAiFaqDelete: "admin_write", adminAiFaqReorder: "admin_write", adminAiFaqSave: "admin_write",
  adminAiSupportSettings: "admin_write", adminAiSupportTry: "admin_write", adminAlipayReconcile: "admin_write", adminAlipaySelfTest: "admin_write", adminGatewayRecheck: "admin_write",
  adminApproveAgentApplication: "admin_write", adminApproveCouponHold: "admin_write", adminAssignAgentCode: "admin_write", adminBatchConfirmAlipay: "admin_write",
  adminBindAgentProduct: "admin_write", adminBindEmailScenario: "admin_write", adminBindSourcedProduct: "admin_write", adminCancelGptSubscription: "admin_write",
  adminCancelOrder: "admin_write", adminClaimPaymentProof: "admin_write", adminCloseSettlement: "admin_write", adminCopyInstance: "admin_write",
  adminCreateRefund: "admin_write", adminCreateSourcedProduct: "admin_write", adminCreateVoucherPool: "admin_write", adminCreateWholesaler: "admin_write",
  adminDeleteBrand: "admin_write", adminDeleteCategory: "admin_write", adminDeleteContactMethod: "admin_write", adminDeleteCoupon: "admin_write",
  adminDeleteFlow: "admin_write", adminDeleteFulfillmentMethod: "admin_write", adminDeleteInstance: "admin_write", adminDeletePaymentMethod: "admin_write",
  adminDeletePaymentOption: "admin_write", adminDeleteRestockProvider: "admin_write", adminDeleteSettlementMethod: "admin_write", adminDeleteVoucherCode: "admin_write",
  adminGenerateSettlement: "admin_write", adminGptPlansToSpecs: "admin_write", adminHandleDashboardRisk: "admin_write", adminImportVoucherCodes: "admin_write",
  adminIntervene: "admin_write", adminManualCardComplete: "admin_write", adminManualCompleteStep: "admin_write", adminManualIssueCard: "admin_write",
  adminMarkGptSubscriptionComplete: "admin_write", adminMoveCategory: "admin_write", adminNewOperation: "admin_write", adminOpenSettlement: "admin_write",
  adminPollFulfillment: "admin_write", adminPollGptSubscriptions: "admin_write", adminProcessRestockTasks: "admin_write", adminSettleRestockTask: "admin_write", adminQuickVerifyCardProof: "admin_write",
  adminRechargeWholesaler: "admin_write", adminRefundCardRecord: "admin_write", adminRefundGptSubscription: "admin_write", adminRejectAgentApplication: "admin_write",
  adminRejectCouponHold: "admin_write", adminRejectSettlement: "admin_write", adminReleaseRiskHold: "admin_write", adminRemoveBlacklist: "admin_write",
  adminRepairDrillLeak: "admin_write", adminResendDeliveryEmail: "admin_write", adminResetSuperWatchdogBreaker: "admin_write", adminResetUsdtPatrolBreaker: "admin_write",
  adminRestoreEmailTemplate: "admin_write", adminRestoreSnapshot: "admin_write", adminRestoreTerm: "admin_write", adminRestoreVoucherCode: "admin_write",
  adminRetryCardIssue: "admin_write", adminRetryEmailLog: "admin_write", adminRetryGptSubscription: "admin_write", adminRetryOutOfStock: "admin_write",
  adminReviewActivity: "admin_write", adminRunCompensation: "admin_write", adminRunDrills: "admin_write", adminRunInstanceHealth: "admin_write",
  adminRunJobNow: "admin_write", adminRunWatchdog: "admin_write", adminSaveAgentBranding: "admin_write", adminSaveAgentPrice: "admin_write",
  adminSaveContactMethod: "admin_write", adminSaveContentTranslation: "admin_write", adminSaveEmailTemplate: "admin_write", adminSaveFulfillmentMethod: "admin_write",
  adminSavePaymentMethod: "admin_write", adminSavePaymentOption: "admin_write", adminSavePlatformKyc: "admin_write", adminSaveSettlementMethod: "admin_write",
  adminSaveSpec: "admin_write", adminSeedAgentDemoOrder: "admin_write", adminSendAlert: "admin_write", adminSetAgentGptPrice: "admin_write",
  adminSetAgentNumber: "admin_write", adminSetAgentStatus: "admin_write", adminSetAlipayWapFeeRate: "admin_write", adminSetBlockchainMode: "admin_write",
  adminSetCardPlatformLifecycle: "admin_write", adminSetChildShare: "admin_write", adminSetDeploymentCheck: "admin_write", adminSetInstanceLifecycle: "admin_write",
  adminSetSpecCost: "admin_write", adminSetXunhuFeeRate: "admin_write", adminTestCardPlatform: "admin_write", adminTestEmailInstance: "admin_write",
  adminTestInstance: "admin_write", adminToggleAgentLink: "admin_write", adminTranslateContent: "admin_write", adminTriggerRestock: "admin_write",
  adminUnbindAgentProduct: "admin_write", adminUnbindSourcedProduct: "admin_write", adminUpdateInstance: "admin_write", adminUpdateJob: "admin_write",
  adminUpdateOrderEmail: "admin_write", adminUpdateProductUsdtTiers: "admin_write", adminUpdateRefundStatus: "admin_write", adminUpdateSetting: "admin_write",
  adminUpdateTerm: "admin_write", adminUpdateUsdtTiers: "admin_write", adminUpdateVoucherPool: "admin_write", adminUpdateWholesaler: "admin_write",
  adminUploadAgentPoster: "admin_write", adminUploadProductLogo: "admin_write", adminUpsertAgent: "admin_write", adminUpsertBrand: "admin_write",
  adminUpsertCardPlatform: "admin_write", adminUpsertCategory: "admin_write", adminUpsertCoupon: "admin_write", adminUpsertEmailInstance: "admin_write",
  adminUpsertFlow: "admin_write", adminUpsertInstance: "admin_write", adminUpsertRestockProvider: "admin_write", adminVerifyProof: "admin_write",
  confirmCardApplicationPaid: "admin_write", confirmCardRechargePaid: "admin_write", confirmPaid: "admin_write", editTerm: "admin_write",
  refundOrder: "admin_write",
  // agent
  agentCancelOrder: "agent", agentCreateChild: "agent", agentGetBranding: "agent", agentListChildren: "agent",
  agentListMyGptPrices: "agent", agentListMyPrices: "agent", agentListMyProducts: "agent", agentListMySettlements: "agent",
  agentListSourcedProducts: "agent", agentPortalLogin: "agent", agentSaveBranding: "agent", agentSaveMyGptPrice: "agent",
  agentSaveMyPrice: "agent", agentSetChildShare: "agent", agentUpdateBranding: "agent", agentUpdateProof: "agent",
  agentUploadLogo: "agent", contentListMyActivities: "agent", contentSaveActivityDraft: "agent", contentSubmitActivityReview: "agent",
  contentUploadActivityImage: "agent", submitAgentApplication: "agent",
  // the owner's own 收款码 upload (settings:write): an admin change, not an agent's (was "agent", which put it behind
  // the 合作模式 plan feature, so 轻量版 / 基础版 shops could not upload their 支付宝 / 微信 code)
  paymentUploadAlipayQr: "admin_write",
  // auth
  adminBootstrapStatus: "auth", adminLogin: "auth", authAdminLogoutAll: "auth", authAdminResetTotp: "auth",
  authConfirmTotp: "auth", authLogin: "auth", authLogout: "auth", authLogoutAll: "auth",
  authMe: "auth", authResetOwnerTotp: "auth", authSetOwnerPassword: "auth", authSetPassword: "auth",
  authSetupTotp: "auth", authStepUp: "auth",
  // callback_internal
  alipayProcessNotify: "callback_internal", autoConfirmSettlements: "callback_internal", cancelStaleUnpaidOrder: "callback_internal", cleanupExpiredPendingOrders: "callback_internal", gatewayCheckTick: "callback_internal",
  emailTick: "callback_internal", getProofState: "callback_internal", xunhuProcessNotify: "callback_internal", zpayProcessNotify: "callback_internal",
  // card_reveal
  listCards: "card_reveal", viewCard: "card_reveal",
  // customer
  aiSupportAsk: "customer", aiSupportHandoff: "customer", customerChangeOrderEmail: "customer", customerNudgeOrder: "customer",
  getBundleDetail: "customer", lookupGptSubscriptions: "customer", lookupOrders: "customer",
  // delivery
  attemptDirectDeliver: "delivery", customerConfirmDelivery: "delivery",
  // order_create
  applyForCard: "order_create", createCart: "order_create", createGptSubscriptionOrder: "order_create", createOrder: "order_create",
  rechargeCard: "order_create",
  // owner_only
  adminClaimOwnerKey: "owner_only", adminCreateKey: "owner_only", adminPromoteDeployment: "owner_only", adminPurgeDemoData: "owner_only",
  adminRegenerateWholesalerKey: "owner_only", adminResetAgentKey: "owner_only", adminRevokeKey: "owner_only", adminRotateOwnerKey: "owner_only",
  adminSaveAlipayAccount: "owner_only", adminSetAiKeys: "owner_only", adminSetTurnstileKeys: "owner_only", adminSwitchAlipayAccount: "owner_only",
  adminUpdateDeploymentProfile: "owner_only",
  // payment_create
  alipayCreatePayment: "payment_create", customerCheckPayment: "payment_create", submitGptPaymentProof: "payment_create", submitPaymentProof: "payment_create",
  xunhuCreatePayment: "payment_create", zpayCreatePayment: "payment_create", bbpayCreatePayment: "payment_create", stripeCreatePayment: "payment_create",
  // payout
  agentConfirmSettlement: "payout",
  // public_read
  aiSupportStatus: "public_read", getContactMethods: "public_read", getPaymentInfo: "public_read", getStorefront: "public_read",
  getSubscriptionPlans: "public_read", previewCoupon: "public_read", recordAgentClick: "public_read", resolveAgentByHost: "public_read",
  resolveAgentByPath: "public_read",
  // wholesaler
  wholesalerGetCatalog: "wholesaler", wholesalerBindShop: "wholesaler",
  adminUpstreamConnect: "admin_write", adminUpstreamImport: "admin_write", adminUpstreamOpenRecharge: "admin_write", adminUpstreamDisconnect: "admin_write", adminUpstreamSync: "admin_write", adminUpstreamSubmitTx: "admin_write", adminUpstreamList: "admin_read", adminUpstreamCatalog: "admin_read",
  // 货源平台 › 用在哪些商品 (modules/supply_bind.ts, 2026-11-10)
  adminSupplyStart: "admin_write", adminSupplyCatalog: "admin_read", adminSupplyBindings: "admin_read", adminSupplyBind: "admin_write",
  wholesalerCreateOrder: "wholesaler", wholesalerGetBalance: "wholesaler", wholesalerGetContact: "wholesaler", wholesalerGetLedger: "wholesaler",
  wholesalerGetOrder: "wholesaler", wholesalerGetProducts: "wholesaler", wholesalerGetRechargeInfo: "wholesaler", wholesalerListOrders: "wholesaler",
  wholesalerSubmitRechargeTx: "wholesaler",
  // ---- main's batches since 10-22, added by the foundation merge (2026-10-30) ----
  // storefront / customer
  reportTurnstileError: "public_read", previewCartCoupon: "public_read", getLegalDocument: "public_read", getLegalVersions: "public_read",
  getPayHandoff: "customer", payHandoffAlipay: "payment_create", customerGptCaptcha: "customer", customerGptResubmitSession: "customer",
  authKeyLoginInfo: "auth",
  // agents (legal acceptance is also used by wholesalers)
  agentListSourcedManualOrders: "agent", agentRevealSourcedOrderFields: "agent", agentDeliverSourcedOrder: "delivery", agentSetChildEmail: "agent",
  partnerLegalStatus: "agent", partnerAcceptLegal: "agent",
  // admin reads
  adminListSourcedManualOrders: "admin_read", adminListPendingPayouts: "admin_read", adminListWholesalerPrices: "admin_read", adminListSpecs: "admin_read",
  adminGptAutoOverview: "admin_read", adminGptAutoBalance: "admin_read", adminGptAutoProducts: "admin_read", adminGptCardHealth: "admin_read",
  adminLegalOverview: "admin_read", adminLegalVersion: "admin_read", adminLegalConsents: "admin_read", adminListAiOperatorKeys: "admin_read",
  // admin changes
  adminAssignOrderAgent: "admin_write", adminSaveSourcedProduct: "admin_write", adminDeliverSourcedOrder: "admin_write",
  adminArchiveAgents: "admin_write", adminRestoreAgent: "admin_write", adminDeleteAgent: "admin_write",
  adminSaveWholesalerPrice: "admin_write", adminCopyWholesalerPrices: "admin_write", adminSetWholesalerUnpricedMode: "admin_write",
  adminGptAutoRequeue: "admin_write", adminGptAutoCancel: "admin_write", adminGptSetSession: "admin_write", adminGptAutoResume: "admin_write",
  adminGptAutoRetireCard: "admin_write", adminGptAutoSaveSpecLimits: "admin_write", adminGptCaptchaLink: "admin_write", adminGptAutoTick: "admin_write",
  adminGptAutoConnect: "admin_write", adminGptAutoTest: "admin_write", adminGptAutoDisconnect: "admin_write", adminGptAutoBindSpec: "admin_write", // 代充平台 (2026-11-09)
  adminGptReconcile: "admin_write", adminPublishLegalDocument: "admin_write", adminSaveCompanyInfo: "admin_write",
  // AI operator keys are the owner's
  // AI 托管 is a plan feature, so its reads are admin_write too: admin_read is never gated by a feature (NEVER_FEATURE in core/plan.ts)
  adminAiManual: "admin_write", adminAiTodo: "admin_write", adminAiNotes: "admin_write", adminAiNoteAdd: "admin_write", adminAiRequests: "admin_write",
  adminAiRequest: "admin_write", adminAiRequestDecide: "owner_only", adminCreateAiOperatorKey: "owner_only", adminUpdateAiOperatorKey: "owner_only",
  // 合作伙伴自有域名 (modules/agent_domains.ts, 0207): Cloudflare keys are the owner's; the ticks are the jobs'
  agentListDomains: "agent", agentAddDomain: "agent", agentRecheckDomain: "agent", agentRemoveDomain: "agent",
  adminAgentDomainsOverview: "admin_read", adminTestCfSaas: "admin_read",
  adminAddAgentDomain: "admin_write", adminDisableAgentDomain: "admin_write", adminRestoreAgentDomain: "admin_write", adminRecheckAgentDomain: "admin_write",
  adminStartDomainMigration: "admin_write", adminAgentDomainsTick: "admin_write", adminAgentDomainsDaily: "admin_write",
  adminSetCfSaasKeys: "owner_only",
};
