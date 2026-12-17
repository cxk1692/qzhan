ALTER TABLE api_instances ADD COLUMN mode TEXT NOT NULL DEFAULT 'mock';
--> statement-breakpoint
ALTER TABLE api_instances ADD COLUMN capabilities_json TEXT NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE api_instances ADD COLUMN test_status TEXT NOT NULL DEFAULT 'untested';
--> statement-breakpoint
ALTER TABLE fulfillment_options ADD COLUMN required_capability TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE orders ADD COLUMN payment_status TEXT NOT NULL DEFAULT '待核验';
--> statement-breakpoint
ALTER TABLE orders ADD COLUMN fulfillment_status TEXT NOT NULL DEFAULT '排队';
--> statement-breakpoint
ALTER TABLE orders ADD COLUMN email_status TEXT NOT NULL DEFAULT '待发';
--> statement-breakpoint
ALTER TABLE card_applications ADD COLUMN payment_status TEXT NOT NULL DEFAULT '待核验';
--> statement-breakpoint
ALTER TABLE card_applications ADD COLUMN fulfillment_status TEXT NOT NULL DEFAULT '排队';
--> statement-breakpoint
ALTER TABLE card_applications ADD COLUMN email_status TEXT NOT NULL DEFAULT '待发';
--> statement-breakpoint
ALTER TABLE card_recharges ADD COLUMN payment_status TEXT NOT NULL DEFAULT '待核验';
--> statement-breakpoint
ALTER TABLE card_recharges ADD COLUMN fulfillment_status TEXT NOT NULL DEFAULT '排队';
--> statement-breakpoint
ALTER TABLE card_recharges ADD COLUMN email_status TEXT NOT NULL DEFAULT '待发';
--> statement-breakpoint
ALTER TABLE fulfillment_tasks ADD COLUMN email_status TEXT NOT NULL DEFAULT '待发';
--> statement-breakpoint
ALTER TABLE fulfillment_steps ADD COLUMN operation_id TEXT;
--> statement-breakpoint
ALTER TABLE fulfillment_steps ADD COLUMN attempt_id TEXT;
--> statement-breakpoint
ALTER TABLE fulfillment_steps ADD COLUMN external_id TEXT;
--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN operator_type TEXT NOT NULL DEFAULT 'system';
--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN operator_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN before_json TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN after_json TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE api_keys ADD COLUMN key_type TEXT NOT NULL DEFAULT 'ai';
--> statement-breakpoint
ALTER TABLE api_keys ADD COLUMN prefix TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE api_keys ADD COLUMN last_used_at INTEGER;
--> statement-breakpoint
CREATE TABLE payment_proofs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  network TEXT NOT NULL,
  txid TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  amount_usdt TEXT NOT NULL DEFAULT '',
  confirmations INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '待核验',
  claimed_at INTEGER NOT NULL,
  verified_at INTEGER,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX payment_proofs_network_txid_unique ON payment_proofs (network, txid);
--> statement-breakpoint
CREATE TABLE refund_records (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  amount_yuan INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'CNY',
  method TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '待处理',
  tx_ref TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  operator_type TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE config_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  snapshot_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE usdt_tiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL DEFAULT '',
  min_cny INTEGER NOT NULL DEFAULT 0,
  max_cny INTEGER,
  rate_fixed TEXT,
  rate_min TEXT,
  rate_max TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT INTO usdt_tiers (label, min_cny, max_cny, rate_fixed, rate_min, rate_max, sort_order) VALUES ('500元以下', 0, 500, '7.2', NULL, NULL, 1);
--> statement-breakpoint
INSERT INTO usdt_tiers (label, min_cny, max_cny, rate_fixed, rate_min, rate_max, sort_order) VALUES ('500-3000元', 500, 3000, '7.15', NULL, NULL, 2);
--> statement-breakpoint
INSERT INTO usdt_tiers (label, min_cny, max_cny, rate_fixed, rate_min, rate_max, sort_order) VALUES ('3000-10000元', 3000, 10000, '7.1', NULL, NULL, 3);
--> statement-breakpoint
INSERT INTO usdt_tiers (label, min_cny, max_cny, rate_fixed, rate_min, rate_max, sort_order) VALUES ('10000-30000元', 10000, 30000, '7.05', NULL, NULL, 4);
--> statement-breakpoint
INSERT INTO usdt_tiers (label, min_cny, max_cny, rate_fixed, rate_min, rate_max, sort_order) VALUES ('30000元以上', 30000, NULL, '7.0', NULL, NULL, 5);
--> statement-breakpoint
UPDATE api_instances SET mode = 'mock', capabilities_json = '{"manual_execute":true}', test_status = 'passed' WHERE key = 'manual-main';
--> statement-breakpoint
UPDATE api_instances SET mode = 'mock', capabilities_json = '{"session_pay":true,"idempotent":true,"query_original":true,"query_result":true}', test_status = 'passed' WHERE key = 'mock-login-pay';
--> statement-breakpoint
UPDATE api_instances SET mode = 'mock', capabilities_json = '{"email_send":true,"idempotent":true}', test_status = 'passed' WHERE key = 'email-demo';
--> statement-breakpoint
INSERT INTO api_instances (key, name, type, enabled, env_ref, config_json, mode, capabilities_json, test_status) VALUES ('card-issue-stub', '开卡平台（模拟）', 'card_issue', 0, '', '{}', 'mock', '{"card_issue":false,"card_fund":false,"query_original":true,"idempotent":false,"query_result":true,"manual_execute":true}', 'untested') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
UPDATE fulfillment_options SET required_capability = 'session_pay' WHERE id = 1;
--> statement-breakpoint
UPDATE fulfillment_options SET required_capability = 'manual_execute' WHERE id = 2;
--> statement-breakpoint
UPDATE fulfillment_options SET required_capability = 'session_pay' WHERE id = 3;
--> statement-breakpoint
UPDATE orders SET payment_status = CASE WHEN status = '已提交' THEN '待核验' WHEN status IN ('已支付','已交付') THEN '已确认' WHEN status = '已退款' THEN '已确认' ELSE '待核验' END, fulfillment_status = CASE WHEN status = '已交付' THEN '成功' WHEN status = '已支付' THEN '执行中' ELSE '排队' END, email_status = CASE WHEN status = '已交付' THEN '已发' ELSE '待发' END;
--> statement-breakpoint
INSERT INTO api_keys (name, key_hash, scopes, revoked, created_at, key_type, prefix) VALUES ('Owner', 'f14985d5a39e1f0e031a977207e5f2e75c44548c9f64a1d8075c636fff8fb168', '*', 0, 1791600000000, 'owner', 'owner-') ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('admin.demo_banner', '后台演示', '后台演示词条-初始', '后台演示词条-初始') ON CONFLICT(key) DO NOTHING;
