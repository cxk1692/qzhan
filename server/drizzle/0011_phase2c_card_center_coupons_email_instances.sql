CREATE TABLE card_platforms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  issue_channel TEXT NOT NULL DEFAULT 'api',
  fund_channel TEXT NOT NULL DEFAULT 'api',
  mode TEXT NOT NULL DEFAULT 'mock',
  status TEXT NOT NULL DEFAULT 'draft',
  instance_key TEXT NOT NULL DEFAULT '',
  kyc_fields_json TEXT NOT NULL DEFAULT '[]',
  recharge_min_cny INTEGER NOT NULL DEFAULT 0,
  open_first_min_usd TEXT NOT NULL DEFAULT '5',
  test_status TEXT NOT NULL DEFAULT 'untested',
  last_test_at INTEGER,
  last_test_ok INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE UNIQUE INDEX card_platforms_name_unique ON card_platforms (name);
--> statement-breakpoint
INSERT INTO card_platforms (key, name, issue_channel, fund_channel, mode, status, instance_key, kyc_fields_json, recharge_min_cny, open_first_min_usd, test_status, last_test_ok, created_at, updated_at) VALUES ('platform-a', '默认卡台（自动）', 'api', 'api', 'mock', 'enabled', 'card-issue-stub', '[{"key":"holder_name","label":"持卡人姓名","type":"text","required":true,"validation":"min:1","order":1},{"key":"id_number","label":"证件号码","type":"text","required":true,"validation":"min:4","order":2},{"key":"phone","label":"手机号","type":"text","required":true,"validation":"min:5","order":3},{"key":"email","label":"收货邮箱","type":"text","required":true,"validation":"email","order":4}]', 100, '5', 'passed', 1, 1791600000000, 1791600000000);
--> statement-breakpoint
INSERT INTO card_platforms (key, name, issue_channel, fund_channel, mode, status, instance_key, kyc_fields_json, recharge_min_cny, open_first_min_usd, test_status, last_test_ok, created_at, updated_at) VALUES ('platform-manual', '人工卡台（模拟）', 'manual', 'manual', 'mock', 'draft', '', '[{"key":"holder_name","label":"持卡人姓名","type":"text","required":true,"validation":"min:1","order":1},{"key":"id_type","label":"证件类型","type":"select","required":true,"validation":"","order":2,"options":"身份证,护照"},{"key":"id_number","label":"证件号码","type":"text","required":true,"validation":"min:4","order":3},{"key":"birth_date","label":"出生日期","type":"date","required":false,"validation":"","order":4},{"key":"phone","label":"手机号","type":"text","required":true,"validation":"min:5","order":5},{"key":"email","label":"收货邮箱","type":"text","required":true,"validation":"email","order":6},{"key":"agree","label":"同意开卡条款","type":"checkbox","required":true,"validation":"","order":7}]', 200, '10', 'untested', 0, 1791600000000, 1791600000000);
--> statement-breakpoint
ALTER TABLE card_applications ADD COLUMN platform_key TEXT NOT NULL DEFAULT 'platform-a';
--> statement-breakpoint
ALTER TABLE card_applications ADD COLUMN kyc_snapshot_json TEXT NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE card_applications ADD COLUMN kyc_config_json TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE card_recharges ADD COLUMN platform_key TEXT NOT NULL DEFAULT 'platform-a';
--> statement-breakpoint
ALTER TABLE coupons ADD COLUMN coupon_type TEXT NOT NULL DEFAULT 'threshold_off';
--> statement-breakpoint
ALTER TABLE coupons ADD COLUMN valid_from INTEGER;
--> statement-breakpoint
ALTER TABLE coupons ADD COLUMN valid_to INTEGER;
--> statement-breakpoint
ALTER TABLE coupons ADD COLUMN per_email_max INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE coupons ADD COLUMN bound_emails_json TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE coupon_redemptions ADD COLUMN email TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE coupon_redemptions ADD COLUMN discount_yuan INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE email_instances ADD COLUMN provider_type TEXT NOT NULL DEFAULT 'mock';
--> statement-breakpoint
ALTER TABLE email_instances ADD COLUMN config_json TEXT NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE email_logs ADD COLUMN body TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE email_instances SET provider_type = 'mock', config_json = '{"mockNote":"mock 模式只写发送日志，不调用真实发信服务"}' WHERE key = 'email-mock-main';
--> statement-breakpoint
INSERT INTO email_instances (key, name, mode, provider_type, from_name, from_address, env_ref, daily_limit, status, last_test_ok, created_at, config_json) VALUES ('email-smtp-main', '主发信 SMTP', 'mock', 'smtp', 'starry ai', 'no-reply@stargpt.org', 'SMTP_MAIN_CREDENTIAL', 500, 'draft', 0, 1791600000000, '{"smtp_host":"smtp.example.com","smtp_port":465,"smtp_security":"ssl","smtp_user":"no-reply@stargpt.org","reply_to_note":"本站邮件不接受直接回复，请回到网站处理"}') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_templates (key, name, subject, body, version, updated_at) VALUES ('order_submitted', '订单已提交通知', '订单 {{order_id}} 已提交', '你好，你的订单 {{order_id}}（{{spec_name}}）已提交，应付 ¥{{payable}}。付款确认后我们会自动办理，进度可以在网站查订单页查看。', 1, 1791600000000) ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_templates (key, name, subject, body, version, updated_at) VALUES ('order_paid', '订单已支付通知', '订单 {{order_id}} 已支付', '你好，订单 {{order_id}}（{{spec_name}}）的付款已确认，正在自动办理中。办理结果会再发邮件通知你。', 1, 1791600000000) ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_templates (key, name, subject, body, version, updated_at) VALUES ('agent_settlement', '代理周结算单', '本周结算单 {{week_key}}', '你好，这是 {{week_key}} 的代理结算单：佣金合计 ¥{{commission}}，共 {{orders}} 单。确认后我们会安排打款。', 1, 1791600000000) ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) VALUES ('order_submitted', '订单已提交', 'order_submitted', 'email-mock-main', 1) ON CONFLICT(event_key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) VALUES ('order_paid', '订单已支付', 'order_paid', 'email-mock-main', 1) ON CONFLICT(event_key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) VALUES ('order_refunded', '订单已退款', 'refund_done', 'email-mock-main', 1) ON CONFLICT(event_key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) VALUES ('card_opened', '卡已开卡', 'card_delivered', 'email-mock-main', 1) ON CONFLICT(event_key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) VALUES ('card_recharged', '卡充值到账', 'recharge_done', 'email-mock-main', 1) ON CONFLICT(event_key) DO NOTHING;
--> statement-breakpoint
INSERT INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) VALUES ('agent_weekly_settlement', '代理周结算', 'agent_settlement', 'email-mock-main', 1) ON CONFLICT(event_key) DO NOTHING;
--> statement-breakpoint
INSERT INTO settings (key, value) VALUES ('email_footer_text', '本邮件由系统自动发送，请勿直接回复本邮件。如需帮助，请回到网站使用查订单或联系客服。') ON CONFLICT(key) DO UPDATE SET value = value;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('card.below_min_recharge', '虚拟卡', '充值金额低于本卡台起步金额 ¥{min}，请提高金额后再提交。', '充值金额低于本卡台起步金额 ¥{min}，请提高金额后再提交。') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('card.below_min_open', '虚拟卡', '第一次充值低于起步金额 ${min}，请提高金额后再提交。', '第一次充值低于起步金额 ${min}，请提高金额后再提交。') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('card.recharge_min_hint', '虚拟卡', '本卡台充值起步 ¥{min}', '本卡台充值起步 ¥{min}') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('card.open_min_hint', '虚拟卡', '第一次充值至少 ${min}', '第一次充值至少 ${min}') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('detail.coupon_email_mismatch', '详情', '这张优惠券已绑定其他邮箱，请使用绑定邮箱下单。', '这张优惠券已绑定其他邮箱，请使用绑定邮箱下单。') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('detail.coupon_email_required', '详情', '这张优惠券已绑定邮箱，请先填写收货邮箱再使用。', '这张优惠券已绑定邮箱，请先填写收货邮箱再使用。') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('detail.coupon_invalid', '详情', '这张优惠券现在不能使用，请核对券码、有效期和使用条件。', '这张优惠券现在不能使用，请核对券码、有效期和使用条件。') ON CONFLICT(key) DO NOTHING;
