-- 只有 aiqq.io 用（modules/qzhan_sales.ts）。一行是一笔官网订单：开新店（kind = open）或给一家店续费（kind = renew）。
-- 付款事实在 payments（payment_items.ref_kind = 'qzhan_order'），USDT 由零售那套引擎认金额、等确认；
-- 状态：已提交（等付款）→ 已付款（等总控台来取）→ 已开通（总控台开好店 / 续好费并回报）；已取消。
-- 总控台每隔一会儿用自己的签名来取「已付款」的单（qzhanControlPull），开好以后回报（qzhanControlReport）。
CREATE TABLE IF NOT EXISTS qzhan_orders (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'open',
  email TEXT NOT NULL,
  lookup_secret_hash TEXT NOT NULL DEFAULT '',
  shop_name TEXT NOT NULL DEFAULT '',
  prefix TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  shop TEXT NOT NULL DEFAULT '',
  domain TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL,
  cycle TEXT NOT NULL DEFAULT 'month',
  months INTEGER NOT NULL DEFAULT 1,
  addons TEXT NOT NULL DEFAULT '[]',
  coupon TEXT NOT NULL DEFAULT '',
  list_yuan TEXT NOT NULL DEFAULT '0',
  discount_yuan TEXT NOT NULL DEFAULT '0',
  due_yuan TEXT NOT NULL DEFAULT '0',
  usdt_amount TEXT,
  usdt_rate TEXT,
  payment_method TEXT NOT NULL DEFAULT '',
  payment_proof TEXT,
  status TEXT NOT NULL DEFAULT '已提交',
  voided INTEGER NOT NULL DEFAULT 0,
  accepted_json TEXT NOT NULL DEFAULT '{}',
  client_ip TEXT NOT NULL DEFAULT '',
  control_note TEXT NOT NULL DEFAULT '',
  control_tries INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  lang TEXT NOT NULL DEFAULT 'zh',
  agent_id INTEGER,
  site_id TEXT NOT NULL DEFAULT 'main',
  collector TEXT NOT NULL DEFAULT 'platform',
  paid_at INTEGER,
  done_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ix_qzhan_orders_status ON qzhan_orders (status, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ix_qzhan_orders_email ON qzhan_orders (email);
--> statement-breakpoint
-- 优惠码（老代理：基础版永久免费 lifetime_basic；升级半价 percent 50）。email 空 = 谁都能用；max_uses 0 = 不限次数。
CREATE TABLE IF NOT EXISTS qzhan_coupons (
  code TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'percent',
  percent INTEGER NOT NULL DEFAULT 0,
  plans TEXT NOT NULL DEFAULT '[]',
  email TEXT NOT NULL DEFAULT '',
  max_uses INTEGER NOT NULL DEFAULT 1,
  used INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
-- 总控台每次来取单时带来的店铺名单（续费页用）：店主邮箱只存散列。
CREATE TABLE IF NOT EXISTS qzhan_shops (
  shop TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  domain TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL DEFAULT '',
  addons TEXT NOT NULL DEFAULT '[]',
  expires_at INTEGER NOT NULL DEFAULT 0,
  email_hash TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  synced_at INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT OR IGNORE INTO email_templates (key, name, subject, body, preheader, chip, title, button_label, notice, updated_at)
VALUES ('qzhan_order_paid', 'Q站 官网订单已付款（只有 aiqq.io）',
  '【Q站】收到你的付款，{{what}}',
  '你好，

收到你的付款了，谢谢。

订单：{{order_id}}
内容：{{what}}
金额：{{amount}}

{{next}}

有问题到项目主页提问

Q站',
  '收到你的付款：{{what}}', 'Q站', '收到你的付款', '查看订单', '', 0);
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
SELECT 'qzhan_order_paid', 'Q站 官网订单付款成功（只有 aiqq.io）', 'qzhan_order_paid', COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-mock-main'), 1;
--> statement-breakpoint
INSERT OR IGNORE INTO email_templates (key, name, subject, body, preheader, chip, title, button_label, notice, updated_at)
VALUES ('qzhan_renewed', 'Q站 续费成功（只有 aiqq.io）',
  '【Q站】{{shop_name}} 已续费到 {{expires}}',
  '你好，

{{shop_name}}（{{domain}}）续费成功，套餐用到 {{expires}}。

订单：{{order_id}}
金额：{{amount}}

有问题到项目主页提问

Q站',
  '{{shop_name}} 已续费到 {{expires}}', 'Q站', '续费成功', '', '', 0);
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
SELECT 'qzhan_renewed', 'Q站 续费成功（只有 aiqq.io）', 'qzhan_renewed', COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-mock-main'), 1;
