import { integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const categories = sqliteTable("categories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  icon: text("icon").notNull().default(""),
  description: text("description").notNull().default(""),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: integer("is_active").notNull().default(1),
  showEmpty: integer("show_empty").notNull().default(0),
});

export const brands = sqliteTable("brands", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  subtitle: text("subtitle").notNull().default(""),
  description: text("description").notNull().default(""),
  accent: text("accent").notNull().default("gold"),
  isFeatured: integer("is_featured").notNull().default(0),
  sortOrder: integer("sort_order").notNull().default(0),
  categoryId: integer("category_id"),
  logoUrl: text("logo_url").notNull().default(""), // the column is NOT NULL DEFAULT '' (server.ts); without the default here drizzle inserted NULL and 新建品牌 failed
  coverUrl: text("cover_url").notNull().default(""), // 0208 商品主图 (picture or GIF)
});

export const specs = sqliteTable("specs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  brandId: integer("brand_id").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  intro: text("intro").notNull().default(""),
  mustRead: text("must_read").notNull().default(""),
  priceYuan: integer("price_yuan").notNull(),
  inventoryMode: text("inventory_mode").notNull().default("unlimited"),
  upstreamCode: text("upstream_code").notNull().default(""), // 0075 上游商品编码（如 gpt-plus）
  mustReadAck: integer("must_read_ack").notNull().default(0), // 0076 下单前必须同意购买须知
  commissionStream: text("commission_stream").notNull().default("goods"), // 0076 goods | gpt_topup
  maxPerOrder: integer("max_per_order").notNull().default(10), // 0080 购物车：一笔最多买几件（要顾客填资料的规格只能 1 件）
  inventoryQty: integer("inventory_qty").notNull().default(0),
  lowStockThreshold: integer("low_stock_threshold").notNull().default(3),
  usdtRule: text("usdt_rule").notNull().default("global"),
  fixedRate: text("fixed_rate"),
  isSellable: integer("is_sellable").notNull().default(1),
  isFeatured: integer("is_featured").notNull().default(0),
  sortOrder: integer("sort_order").notNull().default(0),
  allowCardAddOn: integer("allow_card_add_on").notNull().default(0),
  // 合作选品池：isSourced=1 的规格不上主站前台，只供绑定的合作伙伴在自己店里卖
  isSourced: integer("is_sourced").notNull().default(0),
  sourcedCommissionRate: text("sourced_commission_rate").notNull().default("0"),
  logoUrl: text("logo_url").notNull().default(""),
  // 0193 选品池规格属于哪个选品池商品（sourced_products.id）；主站规格为 NULL
  sourcedProductId: integer("sourced_product_id"),
  // 0194 GPT 自动代充：这个套餐的预计扣款和价格上限（美元，空 = 用默认）
  gptExpectUsd: text("gpt_expect_usd").notNull().default(""),
  gptMaxUsd: text("gpt_max_usd").notNull().default(""),
});

// 0193 选品池商品：一个商品下多个规格（规格各自的售价 / 成本 / 库存在 specs、spec_costs 上）。
// deliveryMode: voucher = 卡券自动发货，manual = 手动发货（顾客填 fieldsJson 里的资料，合作伙伴或店主交付）。
export const sourcedProducts = sqliteTable("sourced_products", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  deliveryMode: text("delivery_mode").notNull().default("voucher"),
  fieldsJson: text("fields_json").notNull().default("[]"),
  platformCommissionRate: text("platform_commission_rate").notNull().default("0"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at").notNull().default(0),
  updatedAt: integer("updated_at").notNull().default(0),
});

export const fulfillmentOptions = sqliteTable("fulfillment_options", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  specId: integer("spec_id").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  priceDeltaYuan: integer("price_delta_yuan").notNull().default(0),
  boundInstanceKey: text("bound_instance_key").notNull().default(""),
  requiredFieldsJson: text("required_fields_json").notNull().default("[]"),
  requiredCapability: text("required_capability").notNull().default(""),
  flowId: integer("flow_id"), // 0075 绑定的自动化流程（优先于 boundInstanceKey）
  sortOrder: integer("sort_order").notNull().default(0),
});

export const paymentOptions = sqliteTable("payment_options", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  specId: integer("spec_id").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  methodKey: text("method_key").notNull(),
  boundInstanceKey: text("bound_instance_key").notNull().default(""),
  sortOrder: integer("sort_order").notNull().default(0),
});

// Global payment method library: 创建一次，全商品勾选复用。
export const paymentMethods = sqliteTable("payment_methods", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  methodKey: text("method_key").notNull(),
  description: text("description").notNull().default(""),
  configJson: text("config_json").notNull().default("{}"),
  boundInstanceKey: text("bound_instance_key").notNull().default(""),
  isActive: integer("is_active").notNull().default(1),
  sortOrder: integer("sort_order").notNull().default(0),
});

// Spec ↔ PaymentMethod 关联：商品勾选哪些支付方式。
export const specPaymentMethods = sqliteTable("spec_payment_methods", {
  specId: integer("spec_id").notNull(),
  paymentMethodId: integer("payment_method_id").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
});

// Global fulfillment method library: 创建一次，全商品勾选复用。
export const fulfillmentMethods = sqliteTable("fulfillment_methods", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  priceDeltaYuan: integer("price_delta_yuan").notNull().default(0),
  boundInstanceKey: text("bound_instance_key").notNull().default(""),
  requiredFieldsJson: text("required_fields_json").notNull().default("[]"),
  requiredCapability: text("required_capability").notNull().default(""),
  flowId: integer("flow_id"), // 0075
  isActive: integer("is_active").notNull().default(1),
  sortOrder: integer("sort_order").notNull().default(0),
});

// Spec ↔ FulfillmentMethod 关联：商品勾选哪些办理方式。
export const specFulfillmentMethods = sqliteTable("spec_fulfillment_methods", {
  specId: integer("spec_id").notNull(),
  fulfillmentMethodId: integer("fulfillment_method_id").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const apiInstances = sqliteTable("api_instances", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  type: text("type").notNull(),
  enabled: integer("enabled").notNull().default(1),
  envRef: text("env_ref").notNull().default(""),
  configJson: text("config_json").notNull().default("{}"),
  mode: text("mode").notNull().default("mock"),
  capabilitiesJson: text("capabilities_json").notNull().default("{}"),
  testStatus: text("test_status").notNull().default("untested"),
  baseUrl: text("base_url").notNull().default(""),
  authType: text("auth_type").notNull().default("none"),
  timeoutSec: integer("timeout_sec").notNull().default(10),
  retryCount: integer("retry_count").notNull().default(0),
  notes: text("notes").notNull().default(""),
  status: text("status").notNull().default("draft"),
  lastTestAt: integer("last_test_at"),
  lastTestOk: integer("last_test_ok").notNull().default(0),
  lastHealthAt: integer("last_health_at"),
  healthOkCount: integer("health_ok_count").notNull().default(0),
  healthFailCount: integer("health_fail_count").notNull().default(0),
  healthStatus: text("health_status").notNull().default("unknown"),
  // 合作伙伴自有收款 (0340): the agent this payment instance belongs to; 0 = the platform's own
  ownerAgentId: integer("owner_agent_id").notNull().default(0),
});

export const paymentGateways = sqliteTable("payment_gateways", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  enabled: integer("enabled").notNull().default(1),
  configJson: text("config_json").notNull().default("{}"),
});

export const automationFlows = sqliteTable("automation_flows", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  enabled: integer("enabled").notNull().default(1),
  failurePolicy: text("failure_policy").notNull().default("manual"),
});

export const automationSteps = sqliteTable("automation_steps", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  flowId: integer("flow_id").notNull(),
  stepOrder: integer("step_order").notNull(),
  instanceKey: text("instance_key").notNull(),
  actionName: text("action_name").notNull(),
  fieldMappingJson: text("field_mapping_json").notNull().default("{}"),
});

export const specAutomations = sqliteTable("spec_automations", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  specId: integer("spec_id").notNull(),
  flowId: integer("flow_id").notNull(),
  attachOrder: integer("attach_order").notNull().default(0),
  failurePolicy: text("failure_policy").notNull().default("manual"),
});

export const coupons = sqliteTable("coupons", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  discountYuan: integer("discount_yuan").notNull(),
  minSpendYuan: integer("min_spend_yuan").notNull().default(0),
  specId: integer("spec_id"),
  usedCount: integer("used_count").notNull().default(0),
  maxUses: integer("max_uses").notNull().default(9999),
  enabled: integer("enabled").notNull().default(1),
  couponType: text("coupon_type").notNull().default("threshold_off"),
  validFrom: integer("valid_from"),
  validTo: integer("valid_to"),
  perEmailMax: integer("per_email_max").notNull().default(0),
  boundEmailsJson: text("bound_emails_json").notNull().default("[]"),
});

export const couponRedemptions = sqliteTable("coupon_redemptions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  couponId: integer("coupon_id").notNull(),
  orderId: text("order_id").notNull(),
  email: text("email").notNull().default(""),
  discountYuan: integer("discount_yuan").notNull().default(0),
  createdAt: integer("created_at").notNull(),
});

export const cardPlatforms = sqliteTable("card_platforms", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  issueChannel: text("issue_channel").notNull().default("api"),
  fundChannel: text("fund_channel").notNull().default("api"),
  mode: text("mode").notNull().default("mock"),
  status: text("status").notNull().default("draft"),
  instanceKey: text("instance_key").notNull().default(""),
  kycFieldsJson: text("kyc_fields_json").notNull().default("[]"),
  rechargeMinCny: integer("recharge_min_cny").notNull().default(0),
  openFirstMinUsd: text("open_first_min_usd").notNull().default("5"),
  testStatus: text("test_status").notNull().default("untested"),
  lastTestAt: integer("last_test_at"),
  lastTestOk: integer("last_test_ok").notNull().default(0),
  createdAt: integer("created_at").notNull().default(0),
  updatedAt: integer("updated_at").notNull().default(0),
});

export const orders = sqliteTable("orders", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  lookupSecretHash: text("lookup_secret_hash").notNull(),
  specId: integer("spec_id").notNull(),
  brandName: text("brand_name").notNull(),
  specName: text("spec_name").notNull(),
  fulfillmentName: text("fulfillment_name").notNull(),
  fulfillmentOptionId: integer("fulfillment_option_id").notNull(),
  paymentName: text("payment_name").notNull(),
  paymentMethod: text("payment_method").notNull(),
  baseYuan: integer("base_yuan").notNull(),
  deltaYuan: integer("delta_yuan").notNull().default(0),
  discountYuan: integer("discount_yuan").notNull().default(0),
  payableYuan: integer("payable_yuan").notNull(),
  agentMarkupYuan: integer("agent_markup_yuan").notNull().default(0),
  // 二级合作伙伴的单：标准价到一级价之间的加价（归一级），下单时快照。0073
  parentMarkupYuan: integer("parent_markup_yuan").notNull().default(0),
  fulfillmentFlowId: integer("fulfillment_flow_id"), // 0075 下单快照
  fulfillmentInstanceKey: text("fulfillment_instance_key").notNull().default(""), // 0075
  secretFieldsEnc: text("secret_fields_enc").notNull().default(""), // 0075 加密的敏感资料，交付后清除
  usdtAmount: text("usdt_amount"),
  usdtRate: text("usdt_rate"),
  status: text("status", { enum: ["待支付", "已提交", "已支付", "已交付", "已退款"] }).notNull(),
  paymentStatus: text("payment_status").notNull().default("待核验"),
  fulfillmentStatus: text("fulfillment_status").notNull().default("排队"),
  emailStatus: text("email_status").notNull().default("待发"),
  paidSource: text("paid_source"),
  couponCode: text("coupon_code"),
  paymentProof: text("payment_proof"),
  paymentInstanceKey: text("payment_instance_key").notNull().default(""), // 0077
  gatewayPayable: text("gateway_payable").notNull().default(""), // 0077
  // 合作伙伴修改凭证次数（agentUpdateProof 用，每单限改 1 次）
  proofEditCount: integer("proof_edit_count").notNull().default(0),
  fieldsJson: text("fields_json").notNull().default("{}"),
  agentRef: text("agent_ref"),
  agentId: integer("agent_id"),
  attributionSource: text("attribution_source").notNull().default(""),
  // 选品池订单标记：1 = 该订单买的是选品池商品（合作伙伴给平台抽成模式），0 = 主站商品订单
  isSourcedOrder: integer("is_sourced_order").notNull().default(0),
  deliveryCredential: text("delivery_credential"),
  // when this order's delivery went out in an email (single, cart, bundle or backfill). 0082
  deliveryMailedAt: integer("delivery_mailed_at"),
  // the language the customer ordered in (zh / en); emails follow it. 0083
  lang: text("lang").notNull().default("zh"),
  // 交付凭证类型：code 纯卡密 / account 帐密 / link 链接 / text 长文本（pool 发货时写入）
  deliveryCredentialType: text("delivery_credential_type").notNull().default(""),
  snapshotJson: text("snapshot_json").notNull().default("{}"),
  deviceCode: text("device_code").notNull().default(""),
  // 下单时的客户端 IP（防滥用：同 IP/设备最多 5 笔未完成订单）
  ip: text("ip").notNull().default(""),
  emailAnomaly: integer("email_anomaly").notNull().default(0),
  emailAnomalyAt: integer("email_anomaly_at"),
  lastNudgeAt: integer("last_nudge_at"),
  nudgeCount: integer("nudge_count").notNull().default(0),
  couponHold: integer("coupon_hold").notNull().default(0),
  holdStatus: text("hold_status").notNull().default(""),
  holdReason: text("hold_reason").notNull().default(""),
  voided: integer("voided").notNull().default(0),
  bundleId: text("bundle_id"),
  // 0080 购物车：同一次付款的子订单共用一个 cart_id（一件一单）；付款走主单（carts.lead_order_id）
  cartId: text("cart_id"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  paidAt: integer("paid_at"),
  deliveredAt: integer("delivered_at"),
  // 履约开始时间：fulfillmentStatus 变为"执行中"时写入，用于查订单页时间线
  fulfillmentStartedAt: integer("fulfillment_started_at"),
  // 新客首单延迟发货：hold_until 时间戳（毫秒），到期前不自动发货
  holdUntil: integer("hold_until"),
  // 风控风险评分（2026-10-19）：下单时计算，>=阈值则延迟验收
  riskScore: integer("risk_score").notNull().default(0),
  riskReasons: text("risk_reasons").notNull().default("[]"),
  // the customer ticked 我已阅读并同意 at checkout (0087): when, which document versions, from which IP
  legalAgreedAt: integer("legal_agreed_at"),
  legalVersions: text("legal_versions").notNull().default(""),
  legalIp: text("legal_ip").notNull().default(""),
  // 0200 地基 A: the site the order was placed on ("main" / "agent:<id>") and who collects the money ("platform" / "agent:<id>"); written once
  siteId: text("site_id").notNull().default(""),
  collector: text("collector").notNull().default(""),
});

// 黑名单：防洗钱/骗单
export const blacklist = sqliteTable("blacklist", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  type: text("type").notNull(), // email / ip / device / txid
  value: text("value").notNull(),
  reason: text("reason").notNull().default(""),
  createdBy: text("created_by").notNull().default("admin"),
  createdAt: integer("created_at").notNull(),
});

export const fulfillmentTasks = sqliteTable("fulfillment_tasks", {
  id: text("id").primaryKey(),
  orderId: text("order_id").notNull(),
  status: text("status").notNull().default("pending"),
  emailStatus: text("email_status").notNull().default("待发"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const fulfillmentSteps = sqliteTable("fulfillment_steps", {
  id: text("id").primaryKey(),
  taskId: text("task_id").notNull(),
  orderId: text("order_id").notNull(),
  stepOrder: integer("step_order").notNull(),
  flowName: text("flow_name").notNull(),
  instanceKey: text("instance_key").notNull(),
  actionName: text("action_name").notNull(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  operationId: text("operation_id"),
  attemptId: text("attempt_id"),
  externalId: text("external_id"),
  status: text("status").notNull().default("pending"),
  resultJson: text("result_json").notNull().default("{}"),
  attemptCount: integer("attempt_count").notNull().default(0),
  lastError: text("last_error").notNull().default(""),
  successCriteria: text("success_criteria").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});

export const fulfillmentAttempts = sqliteTable("fulfillment_attempts", {
  id: text("id").primaryKey(),
  stepId: text("step_id").notNull(),
  taskId: text("task_id").notNull(),
  orderId: text("order_id").notNull(),
  operationId: text("operation_id").notNull(),
  attemptId: text("attempt_id").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  externalId: text("external_id"),
  trigger: text("trigger").notNull().default("execute"),
  outcome: text("outcome").notNull().default("pending"),
  detailJson: text("detail_json").notNull().default("{}"),
  createdAt: integer("created_at").notNull(),
});

export const inventoryLedger = sqliteTable("inventory_ledger", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  specId: integer("spec_id").notNull(),
  orderId: text("order_id").notNull().default(""),
  kind: text("kind").notNull().default(""),
  delta: integer("delta").notNull().default(0),
  beforeQty: integer("before_qty"),
  afterQty: integer("after_qty"),
  credentialRef: text("credential_ref").notNull().default(""),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});

export const voucherCodes = sqliteTable("voucher_codes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  poolName: text("pool_name").notNull().default(""),
  poolId: integer("pool_id"),
  specId: integer("spec_id"),
  code: text("code").notNull(),
  // 券码 SHA-256 hex（明文哈希，用于去重；code 列存 enc:v1: 加密值）
  codeHash: text("code_hash").notNull().default(""),
  // 券码类型：code 纯卡密 / account 帐密 / link 链接 / text 长文本（前台按类型展示）
  codeType: text("code_type").notNull().default("code"),
  contentType: text("content_type").notNull().default("code"),
  secondaryContent: text("secondary_content").notNull().default(""),
  contentHash: text("content_hash").notNull().default(""),
  status: text("status").notNull().default("available"),
  orderId: text("order_id").notNull().default(""),
  usedAt: integer("used_at"),
  createdAt: integer("created_at").notNull(),
});

export const compensationRuns = sqliteTable("compensation_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  startedAt: integer("started_at").notNull(),
  finishedAt: integer("finished_at").notNull(),
  createdTasks: integer("created_tasks").notNull().default(0),
  fixedEmails: integer("fixed_emails").notNull().default(0),
  markedUnknown: integer("marked_unknown").notNull().default(0),
  scannedPaid: integer("scanned_paid").notNull().default(0),
  scannedDelivered: integer("scanned_delivered").notNull().default(0),
  note: text("note").notNull().default(""),
});

export const drillReports = sqliteTable("drill_reports", {
  id: text("id").primaryKey(),
  scenarioKey: text("scenario_key").notNull(),
  name: text("name").notNull(),
  expected: text("expected").notNull().default(""),
  actual: text("actual").notNull().default(""),
  passed: integer("passed").notNull().default(0),
  detailJson: text("detail_json").notNull().default("{}"),
  createdAt: integer("created_at").notNull(),
});

export const voucherPools = sqliteTable("voucher_pools", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  specId: integer("spec_id"),
  availableCount: integer("available_count").notNull().default(0),
  // 自动补货配置：可用余量低于 threshold 且 autoRestock=1 时登记补货任务，
  // 单次补货量 restockQty，经 restockProvider/restockProductId 指定的采购方商品采购
  threshold: integer("threshold").notNull().default(10),
  restockQty: integer("restock_qty").notNull().default(30),
  autoRestock: integer("auto_restock").notNull().default(0),
  prodsellerProductId: text("prodseller_product_id").notNull().default(""),
  // 补货采购方可插拔：provider 名（后台 API 实例的 key，或适配器类型如 prodseller；见 plugins/registry.ts）+ 对应商品 ID。
  // 新建/改配置统一用这两列；prodsellerProductId 仅历史兼容保留。
  restockProvider: text("restock_provider").notNull().default("prodseller"),
  restockProductId: text("restock_product_id").notNull().default(""),
  // 新契约字段（0048）：前端 VoucherPoolsAdmin 按新契约读写，老列保留做历史兼容
  lowStockThreshold: integer("low_stock_threshold").notNull().default(10),
  restockQuantity: integer("restock_quantity").notNull().default(30),
  providerKey: text("provider_key").notNull().default("prodseller"),
  providerProductId: text("provider_product_id").notNull().default(""),
  updatedAt: integer("updated_at").notNull().default(0),
});

// 采购方管理（可配置）：restock_providers / restock_provider_products（从 artifact 0026 移植）。
// voucher_pools.restock_provider 字符串列保留做历史兼容，新表只做可配置的采购方注册。
export const restockProviders = sqliteTable("restock_providers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  providerType: text("provider_type").notNull().default("api"),
  baseUrl: text("base_url").notNull().default(""),
  credentialRef: text("credential_ref").notNull().default(""),
  authHeader: text("auth_header").notNull().default("X-API-Key"),
  enabled: integer("enabled").notNull().default(1),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const restockProviderProducts = sqliteTable("restock_provider_products", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  providerKey: text("provider_key").notNull(),
  label: text("label").notNull(),
  externalProductId: text("external_product_id").notNull(),
  enabled: integer("enabled").notNull().default(1),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

// 自动补货任务队列表：pool 扣码后余量低于阈值时登记 pending 记录。
// 真正的采购动作由后续 ProdSeller 模块轮询消费（调真 API 下单 → 回写状态），本表只负责登记。
export const restockTasks = sqliteTable("restock_tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  specId: integer("spec_id").notNull(),
  poolId: integer("pool_id").notNull(),
  productId: text("product_id").notNull().default(""),
  qty: integer("qty").notNull().default(30),
  status: text("status").notNull().default("pending"),
  // 执行次数与最后一次失败原因（processRestockTasks 回写）
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});

// 购物车：一次付款，一件一张子订单。付款、凭证、网关都挂在主单上，
// 这里存整车的应付总额；主单确认收款时整车子订单一起确认。0080
export const carts = sqliteTable("carts", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  leadOrderId: text("lead_order_id").notNull().default(""),
  itemCount: integer("item_count").notNull().default(0),
  payableYuan: real("payable_yuan").notNull().default(0),
  usdtAmount: text("usdt_amount"),
  usdtRate: text("usdt_rate"),
  paymentMethod: text("payment_method").notNull().default(""),
  // set once the cart's combined email went out; later deliveries mail on their own
  mailSentAt: integer("mail_sent_at"),
  createdAt: integer("created_at").notNull(),
});

export const cardRegistry = sqliteTable("card_registry", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // keyed lookup hash "cn1:…" (plain only without SA_ENCRYPTION_KEY); the number is in cardNumberEnc. 0078
  cardNumber: text("card_number").notNull().unique(),
  cardNumberEnc: text("card_number_enc").notNull().default(""),
  last4: text("last4").notNull(),
  holderName: text("holder_name").notNull(),
  lookupSecretHash: text("lookup_secret_hash").notNull().default(""),
  balanceUsd: text("balance_usd").notNull().default("0"),
  platformKey: text("platform_key").notNull(),
  status: text("status").notNull().default("active"),
  expiry: text("expiry").notNull().default(""),
  // 上游（如 Orbitcard）的卡片编号；有它才能通过接口给这张卡充值。0074
  providerCardId: text("provider_card_id").notNull().default(""),
  // CVV typed in at manual issue, sealed; wiped after the customer viewed it once or at cvvExpiresAt. 0081
  cvvEnc: text("cvv_enc").notNull().default(""),
  cvvExpiresAt: integer("cvv_expires_at").notNull().default(0),
  createdAt: integer("created_at").notNull(),
});

// Admin alerts: one email per kind per window; the ones held back are counted into the next. 0081
export const alertThrottle = sqliteTable("alert_throttle", {
  kind: text("kind").primaryKey(),
  lastSentAt: integer("last_sent_at").notNull().default(0),
  suppressed: integer("suppressed").notNull().default(0),
  everyMin: integer("every_min").notNull().default(10), // 0082
});

export const cardApplications = sqliteTable("card_applications", {
  id: text("id").primaryKey(),
  holderName: text("holder_name").notNull(),
  idNumberHash: text("id_number_hash").notNull().default(""),
  idNumberEnc: text("id_number_enc").notNull().default(""),
  phone: text("phone").notNull().default(""),
  email: text("email").notNull(),
  lookupSecretHash: text("lookup_secret_hash").notNull().default(""),
  firstTopupUsd: text("first_topup_usd").notNull().default("5"),
  dueYuan: text("due_yuan").notNull().default("0"),
  usdtAmount: text("usdt_amount"),
  usdtRate: text("usdt_rate"),
  paymentMethod: text("payment_method").notNull().default(""),
  paymentName: text("payment_name").notNull().default(""),
  paymentProof: text("payment_proof"),
  proofEditCount: integer("proof_edit_count").notNull().default(0),
  status: text("status", { enum: ["已提交", "已支付", "已交付", "已退款"] }).notNull(),
  paymentStatus: text("payment_status").notNull().default("待核验"),
  fulfillmentStatus: text("fulfillment_status").notNull().default("排队"),
  emailStatus: text("email_status").notNull().default("待发"),
  cardLast4: text("card_last4"),
  agentId: integer("agent_id"),
  agentRef: text("agent_ref"),
  attributionSource: text("attribution_source").notNull().default(""),
  openFeeCny: text("open_fee_cny").notNull().default("30.00"),
  platformKey: text("platform_key").notNull().default("platform-a"),
  kycSnapshotJson: text("kyc_snapshot_json").notNull().default("{}"),
  kycConfigJson: text("kyc_config_json").notNull().default("[]"),
  bundleId: text("bundle_id"),
  lang: text("lang").notNull().default("zh"), // 0083
  siteId: text("site_id").notNull().default(""), // 0200 地基 A: written once at creation
  collector: text("collector").notNull().default(""), // 0200
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const cardRecharges = sqliteTable("card_recharges", {
  id: text("id").primaryKey(),
  cardNumber: text("card_number").notNull(),
  cardLast4: text("card_last4").notNull().default(""),
  email: text("email").notNull().default(""),
  amountUsd: text("amount_usd").notNull(),
  amountCny: text("amount_cny").notNull().default("0"),
  dueYuan: text("due_yuan").notNull().default("0"),
  usdtAmount: text("usdt_amount"),
  usdtRate: text("usdt_rate"),
  paymentMethod: text("payment_method").notNull().default(""),
  paymentName: text("payment_name").notNull().default(""),
  paymentProof: text("payment_proof"),
  proofEditCount: integer("proof_edit_count").notNull().default(0),
  status: text("status", { enum: ["已提交", "已支付", "已交付", "已退款"] }).notNull(),
  paymentStatus: text("payment_status").notNull().default("待核验"),
  fulfillmentStatus: text("fulfillment_status").notNull().default("排队"),
  emailStatus: text("email_status").notNull().default("待发"),
  agentId: integer("agent_id"),
  agentRef: text("agent_ref"),
  attributionSource: text("attribution_source").notNull().default(""),
  platformKey: text("platform_key").notNull().default("platform-a"),
  lang: text("lang").notNull().default("zh"), // 0083
  siteId: text("site_id").notNull().default(""), // 0200 地基 A: written once at creation
  collector: text("collector").notNull().default(""), // 0200
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});


// GPT 代充订单 (2026-10-15)。session_json 经 AES-256-GCM 加密存 session_json_enc，明文永不入库。
export const gptSubscriptions = sqliteTable("gpt_subscriptions", {
  id: text("id").primaryKey(), // GPT-20261015-XXXXXX
  email: text("email").notNull(),
  lookupSecretHash: text("lookup_secret_hash").notNull().default(""),
  planType: text("plan_type").notNull(), // gpt-plus / gpt-pro-5x / gpt-go ...
  planName: text("plan_name").notNull().default(""),
  paymentRegion: text("payment_region"),
  sessionJsonEnc: text("session_json_enc").notNull().default(""),
  status: text("status").notNull().default("已提交"), // 已提交/已支付/已交付/已退款/失败
  paymentStatus: text("payment_status").notNull().default("待核验"), // 待核验/已确认
  fulfillmentStatus: text("fulfillment_status").notNull().default("排队"), // 排队/执行中/成功/失败/需人工
  taskNo: text("task_no"), // Orbitcard 订阅 task_no
  clientOrderNo: text("client_order_no").unique(),
  cardIdUsed: integer("card_id_used"), // 履约用的平台卡 ID
  upstreamStatus: text("upstream_status"), // 上游 task 状态原文
  subscriptionSucceeded: integer("subscription_succeeded"), // 0/1/null
  captchaStage: text("captcha_stage"), // 验证码阶段原文（如 awaiting_captcha）
  captchaUrlEnc: text("captcha_url_enc"), // 人机验证链接（AES 加密，仅 kyc:read 可见）
  errorCode: text("error_code"),
  errorMessage: text("error_message"),
  serviceFee: text("service_fee").notNull().default("0"), // 手续费（USDT）
  idempotencyKey: text("idempotency_key").notNull().unique(), // 固定 gpt-{orderId}
  agentId: integer("agent_id"),
  agentRef: text("agent_ref"),
  attributionSource: text("attribution_source").notNull().default(""),
  dueYuan: text("due_yuan").notNull().default("0"),
  baseYuan: text("base_yuan").notNull().default("0"),
  agentMarkupYuan: text("agent_markup_yuan").notNull().default("0"), // 合作伙伴加价金额（customPrice - basePrice）
  parentMarkupYuan: text("parent_markup_yuan").notNull().default("0"), // 其中归一级的部分（二级合作伙伴的单）0073
  usdtAmount: text("usdt_amount"),
  paymentMethod: text("payment_method").notNull().default(""),
  paymentName: text("payment_name").notNull().default(""),
  paymentProof: text("payment_proof"),
  emailStatus: text("email_status").notNull().default("待发"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  paidAt: integer("paid_at"),
  deliveredAt: integer("delivered_at"),
  siteId: text("site_id").notNull().default(""), // 0200 地基 A: written once at creation
  collector: text("collector").notNull().default(""), // 0200
});

export const agents = sqliteTable("agents", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  refCode: text("ref_code").notNull().unique(),
  agentNumber: text("agent_number").unique(),
  commissionRatio: text("commission_ratio").notNull().default("0.10"),
  goodsRatePct: text("goods_rate_pct").notNull().default("10"),
  openCardRatePct: text("open_card_rate_pct").notNull().default("0"),
  rechargeRatePct: text("recharge_rate_pct").notNull().default("0"),
  gptTopupRatePct: text("gpt_topup_rate_pct").notNull().default("5"),
  status: text("status").notNull().default("approved"),
  link: text("link").notNull().default(""),
  contact: text("contact").notNull().default(""),
  email: text("email").notNull().default(""),
  secretHash: text("secret_hash"),
  // keyed index of the secret, so a login checks one hash, not every agent's; '' until first use. 0079
  secretLookup: text("secret_lookup").notNull().default(""),
  secretSetAt: integer("secret_set_at"),
  attributionDays: integer("attribution_days").notNull().default(30),
  linkEnabled: integer("link_enabled").notNull().default(1),
  customDomain: text("custom_domain").notNull().default(""),
  notes: text("notes").notNull().default(""),
  clicks: integer("clicks").notNull().default(0),
  attributedOrders: integer("attributed_orders").notNull().default(0),
  commissionAccrued: text("commission_accrued").notNull().default("0"),
  createdAt: integer("created_at").notNull().default(0),
  brandStoreName: text("brand_store_name").notNull().default(""),
  brandContact: text("brand_contact").notNull().default(""),
  brandColor: text("brand_color").notNull().default("#c9a227"),
  brandLogoKey: text("brand_logo_key").notNull().default(""),
  brandTwitter: text("brand_twitter").notNull().default(""),
  brandQq: text("brand_qq").notNull().default(""),
  brandEmail: text("brand_email").notNull().default(""),
  brandTheme: text("brand_theme").notNull().default("blackgold"),
  // 2026-10-27 合作伙伴归档（0192）：NULL = 没归档；归档前的状态存在 archivedPrevStatus，恢复时改回去
  archivedAt: integer("archived_at"),
  archivedPrevStatus: text("archived_prev_status").notNull().default(""),
});

// Agent custom prices: 合作伙伴自主定价（不低于标准价），差价单独结算。
export const agentSpecPrices = sqliteTable("agent_spec_prices", {
  agentId: integer("agent_id").notNull(),
  specId: integer("spec_id").notNull(),
  customPriceYuan: integer("custom_price_yuan").notNull(),
  updatedAt: integer("updated_at").notNull().default(0),
});

// Agent GPT prices: 合作伙伴对 GPT 代充套餐的自主定价，加价部分单独结算。
export const agentGptPrices = sqliteTable("agent_gpt_prices", {
  agentId: integer("agent_id").notNull(),
  planId: text("plan_id").notNull(), // gpt-plus / gpt-pro-5x / ...
  customPriceYuan: integer("custom_price_yuan").notNull(),
  updatedAt: integer("updated_at").notNull().default(0),
});

// Agent children: 二级合作伙伴。一级建二级，二级用一级域名下的路径（如 agent1.com/r/888）。
// sharePercent: 一级给二级的分成比例（0-100），不能超过一级自己的 goodsRatePct。
// lastShareChangeAt: 上次修改时间，一级每周只能改一次；管理员不受限。
export const agentChildren = sqliteTable("agent_children", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  parentAgentId: integer("parent_agent_id").notNull(),
  childAgentId: integer("child_agent_id").notNull().unique(),
  sharePercent: text("share_percent").notNull().default("5"),
  lastShareChangeAt: integer("last_share_change_at").notNull().default(0),
  createdAt: integer("created_at").notNull().default(0),
});

// Agent branding: 合作伙伴自定义品牌（logo、店名、联系方式、主色）。
export const agentBranding = sqliteTable("agent_branding", {
  agentId: integer("agent_id").primaryKey(),
  logoUrl: text("logo_url").notNull().default(""),
  shopName: text("shop_name").notNull().default(""),
  contactInfo: text("contact_info").notNull().default(""),
  primaryColor: text("primary_color").notNull().default("#C9A86A"),
  updatedAt: integer("updated_at").notNull().default(0),
});

// commissionRate: 平台抽佣比例（我们拿的），合作伙伴实得 = 100% - commissionRate。
// 只有绑定的合作伙伴能在自己后台上架卖。
export const agentSourcedProducts = sqliteTable("agent_sourced_products", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  agentId: integer("agent_id").notNull(),
  specId: integer("spec_id").notNull(),
  commissionRate: text("commission_rate").notNull().default("0"),
  status: text("status").notNull().default("active"),
  createdAt: integer("created_at").notNull().default(0),
});

// Settlements: 版本化结算单。版本号防重复关闭。
export const settlements = sqliteTable("settlements", {
  id: text("id").primaryKey(),
  version: text("version").notNull(),
  periodStart: integer("period_start").notNull(),
  periodEnd: integer("period_end").notNull(),
  status: text("status").notNull().default("open"),
  totalCommissionCents: integer("total_commission_cents").notNull().default(0),
  totalProfitCents: integer("total_profit_cents").notNull().default(0),
  createdAt: integer("created_at").notNull().default(0),
  closedAt: integer("closed_at"),
  reviewedBy: text("reviewed_by").notNull().default(""),
  reviewedAt: integer("reviewed_at"),
});

// Settlement items: 结算明细，每笔佣金锁定。
export const settlementItems = sqliteTable("settlement_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  settlementId: text("settlement_id").notNull(),
  agentId: integer("agent_id").notNull(),
  orderId: text("order_id").notNull(),
  commissionCents: integer("commission_cents").notNull(),
  type: text("type").notNull().default("order"),
  createdAt: integer("created_at").notNull().default(0),
});

// Spec costs: 每个规格的采购成本（分），用于结算利润计算：利润 = 销售额 - 采购成本 - 退款。
export const specCosts = sqliteTable("spec_costs", {
  specId: integer("spec_id").primaryKey(),
  costCents: integer("cost_cents").notNull().default(0),
  updatedAt: integer("updated_at").notNull().default(0),
});

// Contact methods: 联系我们配置（后台可增删改，前台动态渲染）
export const contactMethods = sqliteTable("contact_methods", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  content: text("content").notNull().default(""),
  link: text("link").notNull().default(""),
  sortOrder: integer("sort_order").notNull().default(0),
  isEnabled: integer("is_enabled").notNull().default(1),
  updatedAt: integer("updated_at").notNull().default(0),
});

export const agentApplications = sqliteTable("agent_applications", {
  id: text("id").primaryKey(),
  applicantName: text("applicant_name").notNull(),
  email: text("email").notNull(),
  contact: text("contact").notNull().default(""),
  contactType: text("contact_type").notNull().default(""),
  channelText: text("channel_text").notNull().default(""),
  agreementAccepted: integer("agreement_accepted").notNull().default(0),
  // 0191: 是否接受合作门槛金额 — "accept" 接受 / "decline" 暂不接受 / null 旧申请未填
  thresholdAnswer: text("threshold_answer"),
  status: text("status").notNull().default("pending"),
  rejectReason: text("reject_reason").notNull().default(""),
  approvedAgentId: integer("approved_agent_id"),
  reviewedBy: text("reviewed_by").notNull().default(""),
  reviewedAt: integer("reviewed_at"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const agentLoginAttempts = sqliteTable("agent_login_attempts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  attemptKey: text("attempt_key").notNull(),
  success: integer("success").notNull().default(0),
  createdAt: integer("created_at").notNull(),
});

export const agentCodeHistory = sqliteTable("agent_code_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  code: text("code").notNull().unique(),
  agentId: integer("agent_id"),
  status: text("status").notNull().default("cooldown"),
  cooldownUntil: integer("cooldown_until").notNull().default(0),
  createdAt: integer("created_at").notNull(),
});

export const agentSettlements = sqliteTable("agent_settlements", {
  id: text("id").primaryKey(),
  agentId: integer("agent_id").notNull(),
  agentName: text("agent_name").notNull().default(""),
  weekKey: text("week_key").notNull(),
  totalCommission: text("total_commission").notNull().default("0"),
  goodsTotal: text("goods_total").notNull().default("0"),
  openCardTotal: text("open_card_total").notNull().default("0"),
  rechargeTotal: text("recharge_total").notNull().default("0"),
  // 选品池：合作伙伴应得（订单金额 ×（1 - 平台抽成率））的汇总
  sourcedTotal: text("sourced_total").notNull().default("0"),
  gptTopupTotal: text("gpt_topup_total").notNull().default("0"),
  ordersCount: integer("orders_count").notNull().default(0),
  status: text("status").notNull().default("待确认"),
  createdAt: integer("created_at").notNull(),
  paidAt: integer("paid_at"),
  // 2026-10-18 结算细化：合作伙伴确认相关
  confirmedAt: integer("confirmed_at"),
  payoutMethod: text("payout_method").notNull().default(""),
  payoutAccount: text("payout_account").notNull().default(""),
  autoConfirmed: integer("auto_confirmed").notNull().default(0),
  notifiedAt: integer("notified_at"),
});

// 结算方式配置
export const settlementMethods = sqliteTable("settlement_methods", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: integer("is_active").notNull().default(1),
  createdAt: integer("created_at").notNull(),
});

// 批发商（2026-10-18）：独立账户体系，只做卡券批发
// 2026-10-19：金额单位改为 USDT。balanceCents 实际存微 USDT（×10^6），不再是 CNY 分。
export const wholesalers = sqliteTable("wholesalers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  contact: text("contact").notNull().default(""),
  apiKey: text("api_key").notNull().unique(),
  apiKeyHash: text("api_key_hash").notNull().default(""),
  discountRate: real("discount_rate").notNull().default(0.9),
  balanceCents: integer("balance_cents").notNull().default(0),
  rateLimitPerMin: integer("rate_limit_per_min").notNull().default(60),
  isActive: integer("is_active").notNull().default(1),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  // 2026-10-23 单品定价（0181）：没定价的商品 discount = 按折扣卖，hidden = 不卖
  unpricedMode: text("unpriced_mode").notNull().default("discount"),
  // 0216 店主之间批发：这个账户接在哪家店上（一个供货码只给一家店）
  boundShop: text("bound_shop").notNull().default(""),
  boundShopName: text("bound_shop_name").notNull().default(""),
});

// 2026-10-23 批发商单品定价（0181）：没有行 = 按折扣算；fixed = 固定 USDT 专属价；hidden = 不卖给这个批发商。
export const wholesalerSpecPrices = sqliteTable("wholesaler_spec_prices", {
  wholesalerId: integer("wholesaler_id").notNull(),
  specId: integer("spec_id").notNull(),
  mode: text("mode").notNull(), // 'fixed' | 'hidden'
  priceUsdtMicro: integer("price_usdt_micro"), // USDT 的百万分之一；fixed 时必填且 > 0
  allowBelowCost: integer("allow_below_cost").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
  updatedBy: text("updated_by").notNull().default(""),
}, (t) => [primaryKey({ columns: [t.wholesalerId, t.specId] })]);

export const wholesalerLedger = sqliteTable("wholesaler_ledger", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  wholesalerId: integer("wholesaler_id").notNull(),
  kind: text("kind").notNull(), // recharge 充值 / purchase 采购扣款 / refund 退款 / adjust 调整
  amountCents: integer("amount_cents").notNull(), // 2026-10-19 起：微 USDT（×10^6）
  balanceAfterCents: integer("balance_after_cents").notNull(), // 2026-10-19 起：微 USDT（×10^6）
  refId: text("ref_id").notNull().default(""),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});

export const wholesalerOrders = sqliteTable("wholesaler_orders", {
  id: text("id").primaryKey(),
  wholesalerId: integer("wholesaler_id").notNull(),
  wholesalerOrderNo: text("wholesaler_order_no").notNull(),
  specId: integer("spec_id").notNull(),
  specName: text("spec_name").notNull().default(""),
  quantity: integer("quantity").notNull(),
  unitPriceCents: integer("unit_price_cents").notNull(), // 2026-10-19 起：微 USDT（×10^6）
  totalCents: integer("total_cents").notNull(), // 2026-10-19 起：微 USDT（×10^6）
  status: text("status").notNull().default("已交付"),
  createdAt: integer("created_at").notNull(),
  // 2026-10-23（0181）：这一单用的价，'fixed' 专属价 | 'discount' 按折扣算
  priceSource: text("price_source").notNull().default("discount"),
});

// One row per accrued commission. The rate is SNAPSHOTTED at accrual time
// (rate_pct), so later agent-rate edits never rewrite history. A refund /
// rejection sets status='voided' (row kept for audit) and reverses the
// amount out of the same settlement when still unpaid, otherwise out of
// the next generated settlement (reversal_included_in marks it consumed).
export const agentCommissions = sqliteTable("agent_commissions", {
  id: text("id").primaryKey(),
  agentId: integer("agent_id").notNull(),
  agentRef: text("agent_ref").notNull().default(""),
  stream: text("stream").notNull().default("goods"),
  sourceKind: text("source_kind").notNull().default("order"),
  sourceId: text("source_id").notNull().default(""),
  baseCny: text("base_cny").notNull().default("0"),
  ratePct: text("rate_pct").notNull().default("0"),
  commissionCny: text("commission_cny").notNull().default("0.00"),
  status: text("status").notNull().default("accrued"),
  settlementId: text("settlement_id"),
  reversalIncludedIn: text("reversal_included_in"),
  versionedSettlementId: text("versioned_settlement_id"),
  displayRef: text("display_ref").notNull().default(""),
  createdAt: integer("created_at").notNull(),
  voidedAt: integer("voided_at"),
});

// A link click through /r/<code>. The client receives an opaque token and
// returns it with the next order / card submission; the server verifies
// the token + the agent's attribution window before stamping attribution.
export const agentClickEvents = sqliteTable("agent_click_events", {
  id: text("id").primaryKey(),
  agentId: integer("agent_id").notNull(),
  refCode: text("ref_code").notNull().default(""),
  tokenHash: text("token_hash").notNull(),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at"),
});

export const emailInstances = sqliteTable("email_instances", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  mode: text("mode").notNull().default("mock"),
  fromName: text("from_name").notNull().default(""),
  fromAddress: text("from_address").notNull().default(""),
  envRef: text("env_ref").notNull().default(""),
  dailyLimit: integer("daily_limit").notNull().default(500),
  status: text("status").notNull().default("draft"),
  lastTestAt: integer("last_test_at"),
  lastTestOk: integer("last_test_ok").notNull().default(0),
  providerType: text("provider_type").notNull().default("mock"),
  configJson: text("config_json").notNull().default("{}"),
  createdAt: integer("created_at").notNull().default(0),
  lastHealthAt: integer("last_health_at"),
  healthOkCount: integer("health_ok_count").notNull().default(0),
  healthFailCount: integer("health_fail_count").notNull().default(0),
  healthStatus: text("health_status").notNull().default("unknown"),
});

export const emailTemplates = sqliteTable("email_templates", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  subject: text("subject").notNull().default(""),
  body: text("body").notNull().default(""),
  version: integer("version").notNull().default(1),
  prevSubject: text("prev_subject").notNull().default(""),
  prevBody: text("prev_body").notNull().default(""),
  updatedAt: integer("updated_at").notNull().default(0),
  // the words of the black-gold layout (email_layout.ts); body is the intro. 0082
  preheader: text("preheader").notNull().default(""),
  chip: text("chip").notNull().default(""),
  title: text("title").notNull().default(""),
  buttonLabel: text("button_label").notNull().default(""),
  notice: text("notice").notNull().default(""),
  // the same words in English, for customers who ordered in English (0084); empty = Chinese
  subjectEn: text("subject_en").notNull().default(""),
  preheaderEn: text("preheader_en").notNull().default(""),
  chipEn: text("chip_en").notNull().default(""),
  titleEn: text("title_en").notNull().default(""),
  bodyEn: text("body_en").notNull().default(""),
  buttonLabelEn: text("button_label_en").notNull().default(""),
  noticeEn: text("notice_en").notNull().default(""),
});

// 风险分 30–49 发货前确认链接（0161）: one row per emailed link; only the sha256 of the token is kept.
// ref = the order id, or the cart id for a cart (one email confirms the whole cart).
export const orderDeliveryConfirms = sqliteTable("order_delivery_confirms", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ref: text("ref").notNull(),
  orderId: text("order_id").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: integer("expires_at").notNull(),
  usedAt: integer("used_at"),
  remindedAt: integer("reminded_at"),
  createdAt: integer("created_at").notNull(),
});

export const emailScenarios = sqliteTable("email_scenarios", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  eventKey: text("event_key").notNull().unique(),
  eventLabel: text("event_label").notNull().default(""),
  templateKey: text("template_key").notNull().default(""),
  instanceKey: text("instance_key").notNull().default(""),
  enabled: integer("enabled").notNull().default(1),
});

export const emailLogs = sqliteTable("email_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  recipient: text("recipient").notNull().default(""),
  templateKey: text("template_key").notNull().default(""),
  instanceKey: text("instance_key").notNull().default(""),
  subject: text("subject").notNull().default(""),
  body: text("body").notNull().default(""),
  status: text("status").notNull().default("待发"),
  error: text("error").notNull().default(""),
  orderRef: text("order_ref").notNull().default(""),
  createdAt: integer("created_at").notNull(),
  sentAt: integer("sent_at"),
});

export const articles = sqliteTable("articles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  category: text("category").notNull(),
  excerpt: text("excerpt").notNull().default(""),
  content: text("content").notNull().default(""),
  isPinned: integer("is_pinned").notNull().default(0),
  readMinutes: integer("read_minutes").notNull().default(3),
  publishedLabel: text("published_label").notNull().default(""),
  sortOrder: integer("sort_order").notNull().default(0),
  kind: text("kind").notNull().default("help"),
  coverKey: text("cover_key").notNull().default(""),
  // Activity publish pipeline: draft / pending_review / published / offline.
  // Storefront only ever shows 'published'. Existing rows migrate to
  // 'published'; writer (content:write) drafts start as 'draft'.
  publishState: text("publish_state").notNull().default("published"),
  sourceNote: text("source_note").notNull().default(""),
  authorKeyId: integer("author_key_id"),
  authorKeyName: text("author_key_name").notNull().default(""),
  reviewReason: text("review_reason").notNull().default(""),
  reviewedBy: text("reviewed_by").notNull().default(""),
  reviewedAt: integer("reviewed_at"),
  submittedAt: integer("submitted_at"),
  updatedAt: integer("updated_at").notNull().default(0),
});

export const terms = sqliteTable("terms", {
  key: text("key").primaryKey(),
  groupName: text("group_name").notNull(),
  value: text("value").notNull(),
  defaultValue: text("default_value").notNull(),
  // English entered in the admin (0083, 中英切换); "" means the code's built-in English
  valueEn: text("value_en").notNull().default(""),
});

// English for product content (0086, 中英切换): one row per Chinese field of a spec / brand / category.
export const contentTranslations = sqliteTable("content_translations", {
  kind: text("kind").notNull(),
  refId: integer("ref_id").notNull(),
  field: text("field").notNull(),
  sourceHash: text("source_hash").notNull().default(""),
  textEn: text("text_en").notNull().default(""),
  manual: integer("manual").notNull().default(0),
  updatedAt: integer("updated_at").notNull().default(0),
}, (t) => [primaryKey({ columns: [t.kind, t.refId, t.field] })]);

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  actor: text("actor").notNull(),
  action: text("action").notNull(),
  target: text("target").notNull(),
  detailJson: text("detail_json").notNull().default("{}"),
  operatorType: text("operator_type").notNull().default("system"),
  operatorId: text("operator_id").notNull().default(""),
  beforeJson: text("before_json").notNull().default(""),
  afterJson: text("after_json").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});

export const apiKeys = sqliteTable("api_keys", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  keyHash: text("key_hash").notNull(),
  // keyed index of the key, so a call checks one hash, not every key's; '' until first use. 0079
  keyLookup: text("key_lookup").notNull().default(""),
  scopes: text("scopes").notNull().default(""),
  revoked: integer("revoked").notNull().default(0),
  keyType: text("key_type").notNull().default("ai"),
  prefix: text("prefix").notNull().default(""),
  lastUsedAt: integer("last_used_at"),
  createdAt: integer("created_at").notNull(),
  // AI 运营密钥 (0190): expiry, IP allowlist, daily cap and one-click disable; defaults = no limit
  expiresAt: integer("expires_at"),
  ipAllowlist: text("ip_allowlist").notNull().default(""),
  dailyCap: integer("daily_cap").notNull().default(0),
  dailyDay: text("daily_day").notNull().default(""),
  dailyCount: integer("daily_count").notNull().default(0),
  disabled: integer("disabled").notNull().default(0),
});

export const paymentProofs = sqliteTable("payment_proofs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  orderId: text("order_id").notNull(),
  network: text("network").notNull(),
  txid: text("txid").notNull(),
  address: text("address").notNull().default(""),
  amountUsdt: text("amount_usdt").notNull().default(""),
  confirmations: integer("confirmations").notNull().default(0),
  status: text("status").notNull().default("待核验"),
  facetNetwork: text("facet_network").notNull().default(""),
  facetAddress: text("facet_address").notNull().default(""),
  facetAmount: text("facet_amount").notNull().default(""),
  facetConfirmations: text("facet_confirmations").notNull().default(""),
  verifyNote: text("verify_note").notNull().default(""),
  claimedAt: integer("claimed_at").notNull(),
  verifiedAt: integer("verified_at"),
  createdAt: integer("created_at").notNull(),
});

export const refundRecords = sqliteTable("refund_records", {
  id: text("id").primaryKey(),
  orderId: text("order_id").notNull(),
  amountYuan: integer("amount_yuan").notNull(),
  currency: text("currency").notNull().default("CNY"),
  method: text("method").notNull().default(""),
  status: text("status").notNull().default("待处理"),
  txRef: text("tx_ref").notNull().default(""),
  reason: text("reason").notNull().default(""),
  operatorType: text("operator_type").notNull().default(""),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const configSnapshots = sqliteTable("config_snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  entityType: text("entity_type").notNull(),
  entityKey: text("entity_key").notNull(),
  version: integer("version").notNull().default(1),
  snapshotJson: text("snapshot_json").notNull().default("{}"),
  createdBy: text("created_by").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});

export const anomalies = sqliteTable("anomalies", {
  id: text("id").primaryKey(),
  orderId: text("order_id"),
  kind: text("kind").notNull(),
  title: text("title").notNull().default(""),
  detail: text("detail").notNull().default(""),
  pinned: integer("pinned").notNull().default(0),
  escalated: integer("escalated").notNull().default(0),
  timeoutFlag: integer("timeout_flag").notNull().default(0),
  ageMinutes: integer("age_minutes").notNull().default(0),
  customerNudged: integer("customer_nudged").notNull().default(0),
  instanceKey: text("instance_key"),
  resolvedAt: integer("resolved_at"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const watchdogRuns = sqliteTable("watchdog_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  startedAt: integer("started_at").notNull(),
  finishedAt: integer("finished_at").notNull(),
  scanned: integer("scanned").notNull().default(0),
  breached: integer("breached").notNull().default(0),
  emailsSent: integer("emails_sent").notNull().default(0),
  escalated: integer("escalated").notNull().default(0),
  thresholdMin: integer("threshold_min").notNull().default(30),
  note: text("note").notNull().default(""),
});

export const instanceHealthChecks = sqliteTable("instance_health_checks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  instanceKey: text("instance_key").notNull(),
  instanceKind: text("instance_kind").notNull().default("api"),
  ok: integer("ok").notNull().default(0),
  detail: text("detail").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});

export const deploymentChecks = sqliteTable("deployment_checks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  checkKey: text("check_key").notNull().unique(),
  groupKey: text("group_key").notNull().default(""),
  status: text("status").notNull().default("todo"),
  note: text("note").notNull().default(""),
  checkedBy: text("checked_by").notNull().default(""),
  checkedAt: integer("checked_at"),
  createdAt: integer("created_at").notNull().default(0),
  updatedAt: integer("updated_at").notNull().default(0),
});

export const usdtTiers = sqliteTable("usdt_tiers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  label: text("label").notNull().default(""),
  minCny: integer("min_cny").notNull().default(0),
  maxCny: integer("max_cny"),
  rateFixed: text("rate_fixed"),
  rateMin: text("rate_min"),
  rateMax: text("rate_max"),
  sortOrder: integer("sort_order").notNull().default(0),
});

// Product USDT tiers: 商品订单的阶梯汇率（按订单金额分档）。
// 为空时回退到 global_usdt_rate 设置。
export const productUsdtTiers = sqliteTable("product_usdt_tiers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  label: text("label").notNull().default(""),
  minCny: integer("min_cny").notNull().default(0),
  maxCny: integer("max_cny"),
  rateFixed: text("rate_fixed"),
  rateMin: text("rate_min"),
  rateMax: text("rate_max"),
  sortOrder: integer("sort_order").notNull().default(0),
});

// ---- 定时任务（0068_jobs.sql）：jobs 进程写入，管理后台读取/修改 ----
export const jobs = sqliteTable("jobs", {
  key: text("key").primaryKey(),
  title: text("title").notNull().default(""),
  enabled: integer("enabled").notNull().default(1),
  intervalSec: integer("interval_sec").notNull().default(600),
  schedule: text("schedule").notNull().default(""),
  runRequested: integer("run_requested").notNull().default(0),
  lastStartedAt: integer("last_started_at"),
  lastFinishedAt: integer("last_finished_at"),
  lastStatus: text("last_status").notNull().default(""),
  lastSummary: text("last_summary").notNull().default(""),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  updatedAt: integer("updated_at").notNull().default(0),
});

export const jobRuns = sqliteTable("job_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  jobKey: text("job_key").notNull(),
  startedAt: integer("started_at").notNull(),
  finishedAt: integer("finished_at"),
  status: text("status").notNull().default("running"),
  summary: text("summary").notNull().default(""),
  detailJson: text("detail_json").notNull().default("{}"),
});

export const jobState = sqliteTable("job_state", {
  key: text("key").primaryKey(),
  value: text("value").notNull().default("{}"),
});

// ---- 首页风险提醒已处理记录（0069_dashboard_handled_risks.sql）----
export const dashboardHandledRisks = sqliteTable("dashboard_handled_risks", {
  riskKey: text("risk_key").primaryKey(),
  sourceType: text("source_type").notNull().default(""),
  sourceId: text("source_id").notNull().default(""),
  handledAt: integer("handled_at").notNull(),
  handledBy: text("handled_by").notNull().default(""),
});

// ---- L3 账号安全 (2026-10-22, 0140_auth_sessions.sql) ----
// Browser sessions: the cookie carries a random id, only its sha256 is stored.
export const sessions = sqliteTable("sessions", {
  idHash: text("id_hash").primaryKey(),
  identityKind: text("identity_kind").notNull(), // owner | agent | wholesaler
  identityId: text("identity_id").notNull(),
  scopes: text("scopes").notNull().default(""),
  // "" = fully set up; "password" = must set a password; "totp" = must bind TOTP
  setupState: text("setup_state").notNull().default(""),
  totpVerifiedAt: integer("totp_verified_at"),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
  lastSeenAt: integer("last_seen_at").notNull(),
  uaSummary: text("ua_summary").notNull().default(""),
  ipSummary: text("ip_summary").notNull().default(""),
  revoked: integer("revoked").notNull().default(0),
});

// Password + TOTP per identity (one row per owner / agent / wholesaler).
export const authCredentials = sqliteTable("auth_credentials", {
  identityKind: text("identity_kind").notNull(),
  identityId: text("identity_id").notNull(),
  passwordHash: text("password_hash").notNull().default(""),
  passwordSetAt: integer("password_set_at"),
  totpSecretEnc: text("totp_secret_enc").notNull().default(""),
  totpBoundAt: integer("totp_bound_at"),
  totpPendingEnc: text("totp_pending_enc").notNull().default(""),
  totpPendingAt: integer("totp_pending_at"),
  totpLastStep: integer("totp_last_step").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
});

// ---- AI 客服（0180_ai_support.sql，2026-10-22 L5）----
// 问答库：后台维护，开聊时整份交给模型；中英文各一份（英文可空，空就用中文）。
export const aiFaq = sqliteTable("ai_faq", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  questionEn: text("question_en").notNull().default(""),
  answerEn: text("answer_en").notNull().default(""),
  enabled: integer("enabled").notNull().default(1),
  sortOrder: integer("sort_order").notNull().default(0),
  // 依赖规则 (0260, 统一规范 17): "setting_key=value" — the answer is used only while that setting has that value
  dependsOn: text("depends_on").notNull().default(""),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
// 对话：30 天后由定时任务删除；ip_hash 只用来限速，site 记主站或哪个分站。
export const aiConversations = sqliteTable("ai_conversations", {
  id: text("id").primaryKey(),
  ipHash: text("ip_hash").notNull().default(""),
  site: text("site").notNull().default("main"),
  lang: text("lang").notNull().default("zh"),
  status: text("status").notNull().default("open"), // open | handoff
  turns: integer("turns").notNull().default(0),
  flagged: integer("flagged").notNull().default(0), // 套话 / 出口拦截 / 敏感内容 的次数
  handoffEmail: text("handoff_email").notNull().default(""), // 打码保存
  handoffNote: text("handoff_note").notNull().default(""),
  createdAt: integer("created_at").notNull(),
  lastAt: integer("last_at").notNull(),
});
// 消息：内容已打码（邮箱、长数字）；kind 记这条回答是怎么来的。
export const aiMessages = sqliteTable("ai_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  conversationId: text("conversation_id").notNull(),
  role: text("role").notNull(), // user | assistant
  content: text("content").notNull().default(""),
  // answer（模型回答）| faq（问答库直答）| filtered（出口拦截改成人工）| blocked（顾客发了敏感内容，没发给模型）
  // | refused（套话被拒）| fallback（AI 不可用/到上限，给人工联系方式）| handoff（留言找人工）
  kind: text("kind").notNull().default("answer"),
  ipHash: text("ip_hash").notNull().default(""),
  provider: text("provider").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});
// 防破甲、防反代 (0218): model calls on the platform's Claude key per Beijing day: calls = customers, tries = the owner's 试一试,
// flagged = the model refused or wrote something a shop's support never writes. No action writes or deletes it.
export const aiPlatformUsage = sqliteTable("ai_platform_usage", {
  day: text("day").primaryKey(),
  calls: integer("calls").notNull().default(0),
  tries: integer("tries").notNull().default(0),
  flagged: integer("flagged").notNull().default(0),
});
// 法律文书第二步（0100，2026-10-23）：文书版本，只追加（数据库触发器拦住改和删）。
// doc_type ∈ terms | privacy | refund | agent | referral；前台显示「已发布且 effective_at ≤ 现在」的最高版本。
export const legalDocuments = sqliteTable("legal_documents", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  docType: text("doc_type").notNull(),
  version: integer("version").notNull(),
  effectiveAt: integer("effective_at").notNull(),
  bodyZhMd: text("body_zh_md").notNull(),
  bodyEnMd: text("body_en_md").notNull(),
  changeNote: text("change_note").notNull().default(""),
  isMajor: integer("is_major").notNull().default(0),
  createdBy: text("created_by").notNull().default(""),
  createdAt: integer("created_at").notNull(),
  publishedAt: integer("published_at"),
});
// 同意记录，只追加。subject_type ∈ order | cart | partner（agent:<id> / wholesaler:<id>）| application（合作申请单号）
export const legalConsents = sqliteTable("legal_consents", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  subjectType: text("subject_type").notNull(),
  subjectId: text("subject_id").notNull(),
  docType: text("doc_type").notNull(),
  version: integer("version").notNull(),
  agreedAt: integer("agreed_at").notNull(),
  ip: text("ip").notNull().default(""),
  siteId: text("site_id").notNull().default(""),
  userAgentHash: text("user_agent_hash").notNull().default(""),
});

// 0194 GPT 自动代充（OrbitCard）。只存平台卡 ID 和后 4 位；不存 session、验证链接。金额整数微美元。
export const gptCardPool = sqliteTable("gpt_card_pool", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  providerCardId: integer("provider_card_id"),
  last4: text("last4").notNull().default(""),
  status: text("status").notNull().default("active"), // opening | active | retiring | retired
  consecutiveDeclines: integer("consecutive_declines").notNull().default(0),
  successCount: integer("success_count").notNull().default(0),
  declineCount: integer("decline_count").notNull().default(0),
  lastUsedAt: integer("last_used_at"),
  retiredReason: text("retired_reason").notNull().default(""),
  openIdemKey: text("open_idem_key"),
  openOrderNo: text("open_order_no").notNull().default(""),
  openFeeMicros: integer("open_fee_micros").notNull().default(0),
  refundedMicros: integer("refunded_micros").notNull().default(0),
  balanceMicros: integer("balance_micros"),
  expiresOn: text("expires_on").notNull().default(""),
  retireStartedAt: integer("retire_started_at"),
  retiredAt: integer("retired_at"),
  createdAt: integer("created_at").notNull().default(0),
  updatedAt: integer("updated_at").notNull().default(0),
});
export const gptCardDeclines = sqliteTable("gpt_card_declines", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  providerCardId: integer("provider_card_id").notNull(),
  orderId: text("order_id").notNull().default(""),
  source: text("source").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});
export const gptAutoOrders = sqliteTable("gpt_auto_orders", {
  orderId: text("order_id").primaryKey(),
  stepId: text("step_id").notNull(),
  planType: text("plan_type").notNull().default(""),
  // new | queued | submitting | submitted | captcha | session | success | failed | manual | unknown
  state: text("state").notNull().default("new"),
  queueReason: text("queue_reason").notNull().default(""),
  queuedAt: integer("queued_at"),
  attempt: integer("attempt").notNull().default(1),
  clientOrderNo: text("client_order_no").notNull().default(""),
  idemKey: text("idem_key").notNull().default(""),
  cardId: integer("card_id"),
  region: text("region").notNull().default(""),
  regionSet: integer("region_set").notNull().default(0),
  expectedMicros: integer("expected_micros").notNull().default(0),
  cardsTried: text("cards_tried").notNull().default("[]"),
  taskNo: text("task_no").notNull().default(""),
  submittedAt: integer("submitted_at"),
  captchaId: text("captcha_id").notNull().default(""),
  result: text("result").notNull().default(""),
  subscriptionCancelled: text("subscription_cancelled").notNull().default(""),
  feeStatus: text("fee_status").notNull().default(""),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at").notNull().default(0),
  updatedAt: integer("updated_at").notNull().default(0),
});
export const gptRegionResults = sqliteTable("gpt_region_results", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  orderId: text("order_id").notNull(),
  attempt: integer("attempt").notNull().default(1),
  planType: text("plan_type").notNull(),
  region: text("region").notNull().default(""),
  outcome: text("outcome").notNull(), // succeeded | failed | declined
  paymentAmountMicros: integer("payment_amount_micros"),
  paymentCurrency: text("payment_currency").notNull().default(""),
  settledMicros: integer("settled_micros"),
  cardId: integer("card_id"),
  createdAt: integer("created_at").notNull(),
});
export const gptUpstreamLedger = sqliteTable("gpt_upstream_ledger", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind").notNull(), // card_open | card_fund | card_delete_refund | subscription_settle | service_fee
  amountMicros: integer("amount_micros").notNull(),
  feeMicros: integer("fee_micros").notNull().default(0),
  cardId: integer("card_id"),
  orderId: text("order_id").notNull().default(""),
  upstreamOrderNo: text("upstream_order_no").notNull().default(""),
  idemKey: text("idem_key").notNull(),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});

// ---- 地基 A + B (2026-10-25, 0196_foundation_a.sql / 0197_foundation_b.sql; 0200 / 0201 on the branch) ----
// The core modules (src/core/*) read and write these with SQL; the Drizzle
// definitions are here for pages and reports. Amount columns carry their unit.
export const domainEvents = sqliteTable("domain_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  event: text("event").notNull(),
  refKind: text("ref_kind").notNull().default(""),
  refId: text("ref_id").notNull().default(""),
  paymentId: text("payment_id").notNull().default(""),
  payloadJson: text("payload_json").notNull().default("{}"),
  createdAt: integer("created_at").notNull(),
});
export const accounts = sqliteTable("accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  emailNorm: text("email_norm").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});
export const accountIdentities = sqliteTable("account_identities", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountId: integer("account_id").notNull(),
  kind: text("kind").notNull(),
  refId: text("ref_id").notNull(),
  status: text("status").notNull().default("active"),
  createdAt: integer("created_at").notNull(),
  endedAt: integer("ended_at"),
});
export const breakerTotp = sqliteTable("breaker_totp", {
  id: integer("id").primaryKey(),
  secretEnc: text("secret_enc").notNull().default(""),
  pendingEnc: text("pending_enc").notNull().default(""),
  boundAt: integer("bound_at"),
  lastStep: integer("last_step").notNull().default(0),
  backupHashes: text("backup_hashes").notNull().default("[]"),
  updatedAt: integer("updated_at").notNull().default(0),
});
export const payments = sqliteTable("payments", {
  id: text("id").primaryKey(),
  siteId: text("site_id").notNull().default("main"),
  collector: text("collector").notNull().default("platform"),
  channel: text("channel").notNull().default(""),
  methodKey: text("method_key").notNull().default(""),
  instanceKey: text("instance_key").notNull().default(""),
  amountFen: integer("amount_fen").notNull().default(0),
  usdtMicro: integer("usdt_micro").notNull().default(0),
  paidFen: integer("paid_fen"),
  paidUsdtMicro: integer("paid_usdt_micro"),
  status: text("status").notNull().default("pending"),
  expiresAt: integer("expires_at"),
  proof: text("proof").notNull().default(""),
  paidSource: text("paid_source").notNull().default(""),
  paidAt: integer("paid_at"),
  cartId: text("cart_id"),
  legacyBundleId: text("legacy_bundle_id"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
export const paymentItems = sqliteTable("payment_items", {
  paymentId: text("payment_id").notNull(),
  refKind: text("ref_kind").notNull(),
  refId: text("ref_id").notNull(),
  role: text("role").notNull().default("item"),
  amountFen: integer("amount_fen").notNull().default(0),
  seq: integer("seq").notNull().default(0),
}, (t) => [primaryKey({ columns: [t.refKind, t.refId] })]);
export const orderHolds = sqliteTable("order_holds", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  refKind: text("ref_kind").notNull().default("order"),
  refId: text("ref_id").notNull(),
  source: text("source").notNull(),
  reason: text("reason").notNull().default(""),
  releaseBy: text("release_by").notNull().default("admin,owner"),
  createdBy: text("created_by").notNull().default("system"),
  createdAt: integer("created_at").notNull(),
  releasedAt: integer("released_at"),
  releasedBy: text("released_by").notNull().default(""),
  releaseNote: text("release_note").notNull().default(""),
  outcome: text("outcome").notNull().default(""),
});
export const balanceLedger = sqliteTable("balance_ledger", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountKind: text("account_kind").notNull(),
  accountId: text("account_id").notNull(),
  bucket: text("bucket").notNull().default("available"),
  cnyFen: integer("cny_fen").notNull().default(0),
  usdtMicro: integer("usdt_micro").notNull().default(0),
  kind: text("kind").notNull(),
  ref: text("ref").notNull().default(""),
  note: text("note").notNull().default(""),
  createdBy: text("created_by").notNull().default("system"),
  createdAt: integer("created_at").notNull(),
});
export const payables = sqliteTable("payables", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  payeeKind: text("payee_kind").notNull(),
  payeeId: text("payee_id").notNull(),
  kind: text("kind").notNull(),
  sourceKind: text("source_kind").notNull().default(""),
  sourceId: text("source_id").notNull().default(""),
  cnyFen: integer("cny_fen").notNull().default(0),
  usdtMicro: integer("usdt_micro").notNull().default(0),
  state: text("state").notNull().default("pending"),
  coolingUntil: integer("cooling_until"),
  settlementId: text("settlement_id"),
  reversesId: integer("reverses_id"),
  legacyCommissionId: text("legacy_commission_id"),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at").notNull(),
  stateAt: integer("state_at").notNull(),
});
export const delayedChanges = sqliteTable("delayed_changes", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  ownerKind: text("owner_kind").notNull(),
  ownerId: text("owner_id").notNull(),
  payloadEnc: text("payload_enc").notNull().default(""),
  summary: text("summary").notNull().default(""),
  requestedBy: text("requested_by").notNull().default(""),
  requestedAt: integer("requested_at").notNull(),
  effectiveAt: integer("effective_at").notNull(),
  status: text("status").notNull().default("pending"),
  appliedAt: integer("applied_at"),
  releasedEarlyBy: text("released_early_by").notNull().default(""),
  revokedBy: text("revoked_by").notNull().default(""),
  revokeReason: text("revoke_reason").notNull().default(""),
});
export const receivingAccounts = sqliteTable("receiving_accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerKind: text("owner_kind").notNull(),
  ownerId: text("owner_id").notNull(),
  purpose: text("purpose").notNull(),
  kind: text("kind").notNull(),
  accountHash: text("account_hash").notNull(),
  accountEnc: text("account_enc").notNull().default(""),
  label: text("label").notNull().default(""),
  status: text("status").notNull().default("active"),
  changeId: text("change_id").notNull().default(""),
  createdAt: integer("created_at").notNull(),
  activatedAt: integer("activated_at"),
  retiredAt: integer("retired_at"),
});

// 0207（分支上是 0195）合作伙伴自有域名（Cloudflare for SaaS）。hostname 精确小写、不去 www；removed 以外唯一。
export const agentDomains = sqliteTable("agent_domains", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  agentId: integer("agent_id").notNull(),
  hostname: text("hostname").notNull(),
  status: text("status").notNull().default("pending_dns"), // pending_dns | verifying | active | failed | disabled | removed
  mode: text("mode").notNull().default("saas"), // saas | legacy_a
  cfHostnameId: text("cf_hostname_id").notNull().default(""),
  cfStatus: text("cf_status").notNull().default(""),
  sslStatus: text("ssl_status").notNull().default(""),
  ownershipJson: text("ownership_json").notNull().default(""),
  validationJson: text("validation_json").notNull().default(""),
  turnstileSitekey: text("turnstile_sitekey").notNull().default(""),
  lastCheckAt: integer("last_check_at"),
  lastError: text("last_error").notNull().default(""),
  source: text("source").notNull().default("agent"), // agent | admin | migrated
  createdAt: integer("created_at").notNull().default(0),
  activatedAt: integer("activated_at"),
  disabledAt: integer("disabled_at"),
  disabledBy: text("disabled_by").notNull().default(""),
  migrateNotifiedAt: integer("migrate_notified_at"),
  alertedAt: integer("alerted_at"),
});
