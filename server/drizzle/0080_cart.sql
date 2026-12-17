CREATE TABLE IF NOT EXISTS `carts` (
  `id` text PRIMARY KEY NOT NULL,
  `email` text NOT NULL,
  `lead_order_id` text NOT NULL DEFAULT '',
  `item_count` integer NOT NULL DEFAULT 0,
  `payable_yuan` real NOT NULL DEFAULT 0,
  `usdt_amount` text,
  `usdt_rate` text,
  `payment_method` text NOT NULL DEFAULT '',
  `mail_sent_at` integer,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `cart_id` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orders_cart_id` ON `orders` (`cart_id`);
--> statement-breakpoint
-- 每个规格一笔最多买几件，默认 10
ALTER TABLE `specs` ADD COLUMN `max_per_order` integer NOT NULL DEFAULT 10;
--> statement-breakpoint
-- 整车一封邮件：付款确认时列出已发出的卡密，没货的写明到货后自动补发
INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at)
VALUES (
'cart_delivered',
'购物车订单已付款',
'您的订单 {{cart_id}} 已付款（共 {{item_count}} 件）',
'您好，

您的订单 {{cart_id}} 已确认付款，共 {{item_count}} 件。

已发货：
{{delivered_list}}
{{pending_note}}

查订单时用下单邮箱和查询密码即可看到每一件的详情。',
1,
strftime('%s', 'now') * 1000
);
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
SELECT 'cart_delivered', '购物车订单已付款', 'cart_delivered', COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-smtp-main-2'), 1;
