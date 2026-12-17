CREATE TABLE brands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  accent TEXT NOT NULL DEFAULT 'gold',
  is_featured INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE specs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brand_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  intro TEXT NOT NULL DEFAULT '',
  must_read TEXT NOT NULL DEFAULT '',
  price_yuan INTEGER NOT NULL,
  inventory_mode TEXT NOT NULL DEFAULT 'unlimited',
  inventory_qty INTEGER NOT NULL DEFAULT 0,
  low_stock_threshold INTEGER NOT NULL DEFAULT 3,
  usdt_rule TEXT NOT NULL DEFAULT 'global',
  fixed_rate TEXT,
  is_sellable INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE fulfillment_options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spec_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_delta_yuan INTEGER NOT NULL DEFAULT 0,
  bound_instance_key TEXT NOT NULL DEFAULT '',
  required_fields_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE payment_options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spec_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  method_key TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE api_instances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  env_ref TEXT NOT NULL DEFAULT '',
  config_json TEXT NOT NULL DEFAULT '{}'
);
--> statement-breakpoint
CREATE TABLE payment_gateways (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL DEFAULT '{}'
);
--> statement-breakpoint
CREATE TABLE automation_flows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  failure_policy TEXT NOT NULL DEFAULT 'manual'
);
--> statement-breakpoint
CREATE TABLE automation_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  flow_id INTEGER NOT NULL,
  step_order INTEGER NOT NULL,
  instance_key TEXT NOT NULL,
  action_name TEXT NOT NULL,
  field_mapping_json TEXT NOT NULL DEFAULT '{}'
);
--> statement-breakpoint
CREATE TABLE spec_automations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spec_id INTEGER NOT NULL,
  flow_id INTEGER NOT NULL,
  attach_order INTEGER NOT NULL DEFAULT 0,
  failure_policy TEXT NOT NULL DEFAULT 'manual'
);
--> statement-breakpoint
CREATE TABLE coupons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  discount_yuan INTEGER NOT NULL,
  min_spend_yuan INTEGER NOT NULL DEFAULT 0,
  spec_id INTEGER,
  used_count INTEGER NOT NULL DEFAULT 0,
  max_uses INTEGER NOT NULL DEFAULT 9999,
  enabled INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE TABLE coupon_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  coupon_id INTEGER NOT NULL,
  order_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  lookup_secret_hash TEXT NOT NULL,
  spec_id INTEGER NOT NULL,
  brand_name TEXT NOT NULL,
  spec_name TEXT NOT NULL,
  fulfillment_name TEXT NOT NULL,
  fulfillment_option_id INTEGER NOT NULL,
  payment_name TEXT NOT NULL,
  payment_method TEXT NOT NULL,
  base_yuan INTEGER NOT NULL,
  delta_yuan INTEGER NOT NULL DEFAULT 0,
  discount_yuan INTEGER NOT NULL DEFAULT 0,
  payable_yuan INTEGER NOT NULL,
  usdt_amount TEXT,
  usdt_rate TEXT,
  status TEXT NOT NULL,
  paid_source TEXT,
  coupon_code TEXT,
  fields_json TEXT NOT NULL DEFAULT '{}',
  agent_ref TEXT,
  delivery_credential TEXT,
  snapshot_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE fulfillment_tasks (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE fulfillment_steps (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  step_order INTEGER NOT NULL,
  flow_name TEXT NOT NULL,
  instance_key TEXT NOT NULL,
  action_name TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  result_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE voucher_pools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  spec_id INTEGER,
  available_count INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE card_registry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_number TEXT NOT NULL UNIQUE,
  last4 TEXT NOT NULL,
  holder_name TEXT NOT NULL,
  balance_usd TEXT NOT NULL DEFAULT '0',
  platform_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  ref_code TEXT NOT NULL UNIQUE,
  commission_ratio TEXT NOT NULL DEFAULT '0.10',
  status TEXT NOT NULL DEFAULT 'approved',
  link TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  excerpt TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  is_pinned INTEGER NOT NULL DEFAULT 0,
  read_minutes INTEGER NOT NULL DEFAULT 3,
  published_label TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE terms (
  key TEXT PRIMARY KEY,
  group_name TEXT NOT NULL,
  value TEXT NOT NULL,
  default_value TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  scopes TEXT NOT NULL DEFAULT '',
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO brands (id, name, subtitle, description, accent, is_featured, sort_order) VALUES
(1, 'TEST-ChatGPT 代充', 'Plus / Pro 全规格', '充到你自己的账号，付款确认后自动办理。', 'gold', 1, 1),
(2, 'TEST-Claude 代充', 'Pro 全规格', '充到你自己的账号，付款确认后自动办理。', 'blue', 1, 2);
--> statement-breakpoint
INSERT INTO specs (id, brand_id, name, description, intro, must_read, price_yuan, inventory_mode, inventory_qty, low_stock_threshold, usdt_rule, is_sellable, sort_order) VALUES
(1, 1, 'TEST-Plus', '一个月会员，充到你的账号', '选择下面的办理方式，填好资料后提交。付款确认后会自动办理，结果会发到你的邮箱，也可以随时回来查订单。', '提交前请确认账号能正常登录、能打开对话页面；地区打不开时先切换网络再下单。', 146, 'manual', 20, 3, 'global', 1, 1),
(2, 2, 'TEST-Pro', '一个月会员，充到你的账号', '选择办理方式并填写资料，付款确认后自动办理。', '提交前请确认账号能正常登录。', 146, 'unlimited', 0, 3, 'global', 1, 1);
--> statement-breakpoint
INSERT INTO fulfillment_options (id, spec_id, name, description, price_delta_yuan, bound_instance_key, required_fields_json, sort_order) VALUES
(1, 1, '登录信息代付', '付款后按提示填登录信息，我们帮你完成付款，你不用自己付外币。', 0, 'mock-login-pay', '[{"key":"login_info","label":"登录信息","placeholder":"按页面提示填写","required":true,"secret":true}]', 1),
(2, 1, '开卡自付', '为你准备一张用于付款的卡，你自己在官网完成付款。', 30, 'manual-main', '[]', 2),
(3, 2, '登录信息代付', '付款后按提示填登录信息，我们帮你完成付款。', 0, 'mock-login-pay', '[{"key":"login_info","label":"登录信息","placeholder":"按页面提示填写","required":true,"secret":true}]', 1);
--> statement-breakpoint
INSERT INTO payment_options (id, spec_id, name, description, method_key, sort_order) VALUES
(1, 1, 'USDT', '提交后按页面金额转账，确认到账后自动办理。', 'usdt', 1),
(2, 1, '支付宝', '提交后按订单信息付款，确认后办理。', 'alipay', 2),
(3, 2, 'USDT', '提交后按页面金额转账，确认到账后自动办理。', 'usdt', 1),
(4, 2, '支付宝', '提交后按订单信息付款，确认后办理。', 'alipay', 2);
--> statement-breakpoint
INSERT INTO api_instances (key, name, type, enabled, env_ref, config_json) VALUES
('manual-main', '人工办理', 'manual', 1, '', '{"mode":"manual"}'),
('mock-login-pay', '登录信息代付（演示）', 'session_pay', 1, 'MOCK_LOGIN_PAY_ENV', '{"mode":"mock","outcome":"success"}'),
('email-demo', '邮件通知（演示）', 'email', 1, 'EMAIL_ENV_REF', '{"mode":"mock"}');
--> statement-breakpoint
INSERT INTO payment_gateways (key, name, enabled, config_json) VALUES
('usdt-manual', 'USDT 收款', 1, '{"networkNote":"转账时请选对网络，自行承担网络费用"}'),
('alipay-manual', '支付宝收款', 1, '{}');
--> statement-breakpoint
INSERT INTO automation_flows (id, key, name, enabled, failure_policy) VALUES
(1, 'flow-main', '自动办理流程', 1, 'manual');
--> statement-breakpoint
INSERT INTO automation_steps (flow_id, step_order, instance_key, action_name, field_mapping_json) VALUES
(1, 1, 'mock-login-pay', 'pay_with_login_info', '{"login_info":"fields.login_info","email":"email"}'),
(1, 2, 'email-demo', 'send_delivery_note', '{"to":"email","order":"id"}');
--> statement-breakpoint
INSERT INTO spec_automations (spec_id, flow_id, attach_order, failure_policy) VALUES
(1, 1, 1, 'manual'),
(2, 1, 1, 'manual');
--> statement-breakpoint
INSERT INTO coupons (code, name, discount_yuan, min_spend_yuan, spec_id, max_uses, enabled) VALUES
('TEST146', '满146减146', 146, 146, 1, 9999, 1);
--> statement-breakpoint
INSERT INTO voucher_pools (name, spec_id, available_count) VALUES ('TEST-卡券池', 1, 0);
--> statement-breakpoint
INSERT INTO agents (name, ref_code, commission_ratio, status, link) VALUES ('TEST-代理', 'TESTAGENT', '0.10', 'approved', '?ref=TESTAGENT');
--> statement-breakpoint
INSERT INTO card_registry (card_number, last4, holder_name, balance_usd, platform_key, status, created_at) VALUES
('4242424242424242', '4242', 'TEST USER', '32.50', 'platform-a', 'active', 1791591872000);
--> statement-breakpoint
INSERT INTO articles (title, category, excerpt, content, is_pinned, read_minutes, published_label, sort_order) VALUES
('TEST-从下单到收到：完整指南', '使用教程', '选规格、选办理方式、付款后怎么查进度，一篇讲清。', '先在购物页选好品牌和规格，再选一种办理方式。需要填的资料会按你选的方式出现。付款确认后会自动办理，你可以在查订单页用邮箱和查单密码看进度。办理完成后，交付内容会显示在查订单页。', 1, 4, '10月10日', 1),
('TEST-登录信息是什么', '知识科普', '为什么办理时要填登录信息，以及我们怎么使用它。', '有些办理方式需要你提供登录信息才能帮你完成付款。登录信息只用于本次办理，办理完成后不保留。你不需要提供账号密码。', 0, 3, '10月9日', 2),
('TEST-付款前自查清单', '避坑指南', '账号能不能登录、地区能不能打开，先自查再下单。', '下单前确认账号能正常登录、能打开对话页；如果地区打不开，先切换网络。资料填错会导致办理失败，提交前再核对一遍邮箱。', 0, 5, '10月8日', 3);
--> statement-breakpoint
INSERT INTO settings (key, value) VALUES
('global_usdt_rate', '7'),
('card_usdt_rate', '7.2'),
('current_card_platform', 'platform-a'),
('contact_email', 'support@example.com'),
('contact_intro', '有问题随时联系我们，工作时间内回复。'),
('breaker_threshold', '2'),
('app_version', 'V2 演示版');
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES
('shop.title', '购物', '购物', '购物'),
('shop.search_placeholder', '购物', '搜索品牌、规格…', '搜索品牌、规格…'),
('shop.featured_kicker', '购物', '精选推荐', '精选推荐'),
('shop.brands_title', '购物', '品牌', '品牌'),
('shop.view_all', '购物', '查看全部', '查看全部'),
('shop.from_price', '购物', '起', '起'),
('shop.go_select', '购物', '去选规格', '去选规格'),
('shop.in_stock', '购物', '有货', '有货'),
('shop.low_stock', '购物', '仅剩少量', '仅剩少量'),
('shop.sold_out', '购物', '已售完', '已售完'),
('shop.auto_delivery', '购物', '自动办理', '自动办理'),
('detail.back', '详情', '返回购物', '返回购物'),
('detail.choose_spec', '详情', '选择规格', '选择规格'),
('detail.choose_way', '详情', '选择办理方式', '选择办理方式'),
('detail.fill_info', '详情', '填写资料', '填写资料'),
('detail.email_label', '详情', '收货邮箱', '收货邮箱'),
('detail.password_label', '详情', '查单密码', '查单密码'),
('detail.password_hint', '详情', '自设密码，查订单时要用，请记好', '自设密码，查订单时要用，请记好'),
('detail.coupon_title', '详情', '优惠券', '优惠券'),
('detail.coupon_placeholder', '详情', '输入优惠券码，没有可不填', '输入优惠券码，没有可不填'),
('detail.coupon_apply', '详情', '使用', '使用'),
('detail.pay_title', '详情', '选择付款方式', '选择付款方式'),
('detail.total_label', '详情', '应付', '应付'),
('detail.submit', '详情', '提交订单', '提交订单'),
('detail.intro_title', '详情', '商品介绍', '商品介绍'),
('detail.must_read_title', '详情', '购买前必读', '购买前必读'),
('detail.zero_title', '详情', '您使用了大额优惠券，本单支付金额为0，是否直接提交支付？', '您使用了大额优惠券，本单支付金额为0，是否直接提交支付？'),
('detail.zero_desc', '详情', '直接提交后，优惠券会立即使用，订单会直接进入办理。「我再想想」会返回修改，不使用优惠券、不生成订单。', '直接提交后，优惠券会立即使用，订单会直接进入办理。「我再想想」会返回修改，不使用优惠券、不生成订单。'),
('detail.zero_confirm', '详情', '直接提交', '直接提交'),
('detail.zero_cancel', '详情', '我再想想', '我再想想'),
('detail.order_created', '详情', '订单已提交，请按付款方式完成付款，确认后会自动办理。', '订单已提交，请按付款方式完成付款，确认后会自动办理。'),
('detail.zero_created', '详情', '订单已提交并开始自动办理，去查订单页看进度吧。', '订单已提交并开始自动办理，去查订单页看进度吧。'),
('orders.title', '查订单', '查订单', '查订单'),
('orders.email', '查订单', '邮箱', '邮箱'),
('orders.password', '查订单', '查单密码', '查单密码'),
('orders.search_btn', '查订单', '查询订单', '查询订单'),
('orders.empty', '查订单', '没有查到订单，请核对邮箱和查单密码。', '没有查到订单，请核对邮箱和查单密码。'),
('orders.status_submitted', '查订单', '已提交', '已提交'),
('orders.status_paid', '查订单', '已支付', '已支付'),
('orders.status_delivered', '查订单', '已交付', '已交付'),
('orders.status_refunded', '查订单', '已退款', '已退款'),
('orders.step_submitted', '查订单', '订单已提交，等待付款确认', '订单已提交，等待付款确认'),
('orders.step_paid', '查订单', '付款已确认，正在自动办理', '付款已确认，正在自动办理'),
('orders.step_delivered', '查订单', '办理完成，交付内容在下方', '办理完成，交付内容在下方'),
('orders.step_refunded', '查订单', '订单已退款', '订单已退款'),
('orders.delivery_title', '查订单', '交付内容', '交付内容'),
('orders.copy', '查订单', '复制', '复制'),
('orders.copied', '查订单', '已复制', '已复制'),
('orders.pay_hint_usdt', '查订单', '请按订单金额完成 USDT 转账：选对网络，网络费用需要你自己承担，选错网络可能会丢失。', '请按订单金额完成 USDT 转账：选对网络，网络费用需要你自己承担，选错网络可能会丢失。'),
('orders.pay_hint_alipay', '查订单', '请按订单金额完成支付宝付款，付款后等待确认。', '请按订单金额完成支付宝付款，付款后等待确认。'),
('card.title', '虚拟卡', '虚拟卡', '虚拟卡'),
('card.apply_tab', '虚拟卡', '申请开卡', '申请开卡'),
('card.recharge_tab', '虚拟卡', '余额充值', '余额充值'),
('card.apply_title', '虚拟卡', '申请开卡', '申请开卡'),
('card.apply_desc', '虚拟卡', '开卡费 ¥30，第一次开通至少充 $5。填好资料提交后，卡会出现在下方「我的卡」。', '开卡费 ¥30，第一次开通至少充 $5。填好资料提交后，卡会出现在下方「我的卡」。'),
('card.holder_label', '虚拟卡', '持卡人姓名', '持卡人姓名'),
('card.id_label', '虚拟卡', '证件号码', '证件号码'),
('card.phone_label', '虚拟卡', '手机号', '手机号'),
('card.topup_label', '虚拟卡', '第一次充值（美元）', '第一次充值（美元）'),
('card.apply_btn', '虚拟卡', '申请开卡 ¥30', '申请开卡 ¥30'),
('card.my_cards', '虚拟卡', '我的卡', '我的卡'),
('card.balance', '虚拟卡', '余额', '余额'),
('card.card_no_label', '虚拟卡', '输入完整卡号', '输入完整卡号'),
('card.amount_label', '虚拟卡', '充值金额（美元）', '充值金额（美元）'),
('card.recharge_btn', '虚拟卡', '充值', '充值'),
('card.mismatch', '虚拟卡', '卡组织已更换，请联系客服更换新卡', '卡组织已更换，请联系客服更换新卡'),
('card.recharge_ok', '虚拟卡', '充值成功，余额已更新。', '充值成功，余额已更新。'),
('card.apply_ok', '虚拟卡', '开卡成功，卡已出现在「我的卡」。', '开卡成功，卡已出现在「我的卡」。'),
('articles.title', '文章', '文章', '文章'),
('articles.pinned', '文章', '置顶', '置顶'),
('articles.latest', '文章', '最新发布', '最新发布'),
('articles.read', '文章', '阅读', '阅读'),
('articles.minutes', '文章', '分钟', '分钟'),
('articles.back', '文章', '返回文章', '返回文章'),
('me.title', '我的', '我的', '我的'),
('me.agent', '我的', '代理中心', '代理中心'),
('me.agent_desc', '我的', '专属链接 · 分成 · 每周结算', '专属链接 · 分成 · 每周结算'),
('me.tools', '我的', '自助工具', '自助工具'),
('me.tools_desc', '我的', '交付后常用的小工具', '交付后常用的小工具'),
('me.contact', '我的', '联系我们', '联系我们'),
('me.version', '我的', '显示版本', '显示版本'),
('me.version_auto', '我的', '自动（推荐）', '自动（推荐）'),
('me.version_mobile', '我的', '手机版', '手机版'),
('me.version_desktop', '我的', '电脑版', '电脑版'),
('nav.shop', '导航', '购物', '购物'),
('nav.orders', '导航', '查订单', '查订单'),
('nav.card', '导航', '虚拟卡', '虚拟卡'),
('nav.articles', '导航', '文章', '文章'),
('nav.me', '导航', '我的', '我的');
