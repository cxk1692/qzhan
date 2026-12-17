ALTER TABLE api_instances ADD COLUMN base_url TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE api_instances ADD COLUMN auth_type TEXT NOT NULL DEFAULT 'none';
--> statement-breakpoint
ALTER TABLE api_instances ADD COLUMN timeout_sec INTEGER NOT NULL DEFAULT 10;
--> statement-breakpoint
ALTER TABLE api_instances ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE api_instances ADD COLUMN notes TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE api_instances ADD COLUMN status TEXT NOT NULL DEFAULT 'draft';
--> statement-breakpoint
ALTER TABLE api_instances ADD COLUMN last_test_at INTEGER;
--> statement-breakpoint
ALTER TABLE api_instances ADD COLUMN last_test_ok INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE api_instances SET status = CASE WHEN enabled = 1 AND test_status = 'passed' THEN 'enabled' WHEN test_status = 'passed' THEN 'tested' ELSE 'draft' END, base_url = CASE key WHEN 'manual-main' THEN '' WHEN 'mock-login-pay' THEN 'https://mock.session-pay.local' WHEN 'email-demo' THEN 'https://mock.email.local' WHEN 'card-issue-stub' THEN 'https://mock.card-issue.local' ELSE '' END, auth_type = CASE WHEN env_ref <> '' THEN 'api_key' ELSE 'none' END, timeout_sec = 10, retry_count = 1, notes = 'Phase2A 迁移种子：既有 mock/manual 实例';
--> statement-breakpoint
INSERT INTO api_instances (key, name, type, enabled, env_ref, config_json, mode, capabilities_json, test_status, base_url, auth_type, timeout_sec, retry_count, notes, status, last_test_ok) VALUES ('payment-verify-mock', '支付查验（模拟）', 'payment_verify', 1, 'PAYMENT_VERIFY_ENV', '{}', 'mock', '{"query_original":true,"query_result":true,"idempotent":true}', 'passed', 'https://mock.payment-verify.local', 'bearer', 8, 1, 'Phase2A 种子', 'enabled', 1) ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO api_instances (key, name, type, enabled, env_ref, config_json, mode, capabilities_json, test_status, base_url, auth_type, timeout_sec, retry_count, notes, status, last_test_ok) VALUES ('digital-goods-mock', '数字货源（模拟）', 'digital_goods', 0, 'DIGITAL_GOODS_ENV', '{}', 'mock', '{"query_result":true,"idempotent":true}', 'untested', 'https://mock.goods.local', 'api_key', 10, 0, 'Phase2A 种子', 'draft', 0) ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
UPDATE usdt_tiers SET rate_fixed = NULL, rate_min = '7.1901', rate_max = '7.2099' WHERE min_cny = 0;
--> statement-breakpoint
UPDATE usdt_tiers SET rate_fixed = NULL, rate_min = '7.1401', rate_max = '7.1599' WHERE min_cny = 500;
--> statement-breakpoint
UPDATE usdt_tiers SET rate_fixed = NULL, rate_min = '7.0901', rate_max = '7.1099' WHERE min_cny = 3000;
--> statement-breakpoint
UPDATE usdt_tiers SET rate_fixed = NULL, rate_min = '7.0401', rate_max = '7.0599' WHERE min_cny = 10000;
--> statement-breakpoint
UPDATE usdt_tiers SET rate_fixed = NULL, rate_min = '6.9901', rate_max = '7.0099' WHERE min_cny = 30000;
--> statement-breakpoint
ALTER TABLE agents ADD COLUMN contact TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE agents ADD COLUMN attribution_days INTEGER NOT NULL DEFAULT 30;
--> statement-breakpoint
ALTER TABLE agents ADD COLUMN link_enabled INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE agents ADD COLUMN clicks INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE agents ADD COLUMN attributed_orders INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE agents ADD COLUMN commission_accrued TEXT NOT NULL DEFAULT '0';
--> statement-breakpoint
ALTER TABLE agents ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE agent_code_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  agent_id INTEGER,
  status TEXT NOT NULL DEFAULT 'cooldown',
  cooldown_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX agent_code_history_code_unique ON agent_code_history (code);
--> statement-breakpoint
CREATE TABLE agent_settlements (
  id TEXT PRIMARY KEY,
  agent_id INTEGER NOT NULL,
  agent_name TEXT NOT NULL DEFAULT '',
  week_key TEXT NOT NULL,
  total_commission TEXT NOT NULL DEFAULT '0',
  orders_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '待确认',
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);
--> statement-breakpoint
CREATE TABLE email_instances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'mock',
  from_name TEXT NOT NULL DEFAULT '',
  from_address TEXT NOT NULL DEFAULT '',
  env_ref TEXT NOT NULL DEFAULT '',
  daily_limit INTEGER NOT NULL DEFAULT 500,
  status TEXT NOT NULL DEFAULT 'draft',
  last_test_at INTEGER,
  last_test_ok INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE email_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  prev_subject TEXT NOT NULL DEFAULT '',
  prev_body TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE email_scenarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL UNIQUE,
  event_label TEXT NOT NULL DEFAULT '',
  template_key TEXT NOT NULL DEFAULT '',
  instance_key TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE TABLE email_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient TEXT NOT NULL DEFAULT '',
  template_key TEXT NOT NULL DEFAULT '',
  instance_key TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '待发',
  error TEXT NOT NULL DEFAULT '',
  order_ref TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);
--> statement-breakpoint
INSERT INTO email_instances (key, name, mode, from_name, from_address, env_ref, daily_limit, status, last_test_ok, created_at) VALUES ('email-mock-main', '主发信（模拟）', 'mock', 'starry ai', 'no-reply@stargpt.org', 'EMAIL_MAIN_ENV', 500, 'enabled', 1, 1791600000000) ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_templates (key, name, subject, body, version, updated_at) VALUES ('order_delivered', '订单已交付通知', '你的订单 {{order_id}} 已交付', '你好，订单 {{order_id}}（{{spec_name}}）已交付完成。交付内容：{{delivery_credential}}。如有问题请联系客服。', 1, 1791600000000) ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_templates (key, name, subject, body, version, updated_at) VALUES ('card_delivered', '开卡交付通知', '你的卡已开通（尾号 {{card_last4}}）', '你好，你的卡已开通，尾号 {{card_last4}}，完整卡信息请查收本邮件后续通知。', 1, 1791600000000) ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_templates (key, name, subject, body, version, updated_at) VALUES ('recharge_done', '充值到账通知', '充值已到账', '你好，充值 {{amount}} 已到账，当前余额 {{balance}}。', 1, 1791600000000) ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_templates (key, name, subject, body, version, updated_at) VALUES ('refund_done', '退款完成通知', '退款已完成', '你好，订单 {{order_id}} 的退款 {{amount}} 已完成。', 1, 1791600000000) ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_templates (key, name, subject, body, version, updated_at) VALUES ('verify_assist', '验证码协助', '验证码协助', '你好，这是你的验证码协助邮件：{{code}}。', 1, 1791600000000) ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) VALUES ('order_delivered', '订单已交付', 'order_delivered', 'email-mock-main', 1) ON CONFLICT(event_key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) VALUES ('card_delivered', '开卡交付', 'card_delivered', 'email-mock-main', 1) ON CONFLICT(event_key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) VALUES ('recharge_done', '充值到账', 'recharge_done', 'email-mock-main', 1) ON CONFLICT(event_key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) VALUES ('refund_done', '退款完成', 'refund_done', 'email-mock-main', 1) ON CONFLICT(event_key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) VALUES ('verify_assist', '验证码协助', 'verify_assist', 'email-mock-main', 1) ON CONFLICT(event_key) DO NOTHING;
