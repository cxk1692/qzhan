-- 2026-10-22 风险分 30–49「发货前确认链接」（风控方案的「加验」档）。
-- 风险分在 risk_confirm_min..risk_confirm_max（默认 30..49）、付款是系统自动确认（不是管理员手动确认）时，
-- 先不发货，给顾客发一封带一次性链接的邮件；顾客点「确认」后照管理员放行的路径发货。
-- 风险分 ≥ risk_score_threshold（默认 50）仍是管理员审核，不变。
INSERT OR IGNORE INTO settings (key, value) VALUES ('risk_confirm_min', '30');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('risk_confirm_max', '49');
--> statement-breakpoint
-- 链接只存哈希（sha256），24 小时有效，用一次作废。ref = 订单号（购物车 = 购物车号，一封邮件确认整车）。
CREATE TABLE IF NOT EXISTS `order_delivery_confirms` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `ref` text NOT NULL,
  `order_id` text NOT NULL,
  `token_hash` text NOT NULL,
  `expires_at` integer NOT NULL,
  `used_at` integer,
  `reminded_at` integer,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `order_delivery_confirms_token` ON `order_delivery_confirms` (`token_hash`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_order_delivery_confirms_ref` ON `order_delivery_confirms` (`ref`);
--> statement-breakpoint
INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at) VALUES
('order_confirm_delivery', '发货前请顾客确认（风险分 30–49）', '', '', 1, strftime('%s', 'now') * 1000);
--> statement-breakpoint
UPDATE email_templates SET
  subject = '请确认你的订单后发货 · 订单 {{order_id}}',
  preheader = '点一下确认，马上发货',
  chip = '等你确认',
  title = '已收到付款，请确认后发货',
  body = '为了你的付款安全，这笔订单（{{spec_name}}）发货前需要你确认是本人下的单。点下面的按钮确认后马上发货。',
  button_label = '确认发货',
  notice = '链接 24 小时内有效，只能用一次。如果不是你下的单，请不要点，回到网站联系客服。',
  subject_en = 'Please confirm your order so we can deliver it · Order {{order_id}}',
  preheader_en = 'One click to confirm and we deliver right away',
  chip_en = 'Waiting for you',
  title_en = 'Payment received: please confirm to deliver',
  body_en = 'To keep your payment safe, please confirm that you placed this order ({{spec_name}}). Press the button below and we will deliver it right away.',
  button_label_en = 'Confirm delivery',
  notice_en = 'The link works once and for 24 hours. If you did not place this order, do not press it; contact support on the website.'
WHERE key = 'order_confirm_delivery' AND subject = '';
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
SELECT 'order_confirm_delivery', '发货前请顾客确认（风险分 30–49）', 'order_confirm_delivery', COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-smtp-main-2'), 1;
