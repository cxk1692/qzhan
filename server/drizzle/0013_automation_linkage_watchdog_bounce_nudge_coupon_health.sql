ALTER TABLE `orders` ADD COLUMN `device_code` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `email_anomaly` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `email_anomaly_at` integer;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `last_nudge_at` integer;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `nudge_count` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `coupon_hold` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `hold_status` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `hold_reason` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `voided` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `api_instances` ADD COLUMN `last_health_at` integer;
--> statement-breakpoint
ALTER TABLE `api_instances` ADD COLUMN `health_ok_count` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `api_instances` ADD COLUMN `health_fail_count` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `api_instances` ADD COLUMN `health_status` text DEFAULT 'unknown' NOT NULL;
--> statement-breakpoint
ALTER TABLE `email_instances` ADD COLUMN `last_health_at` integer;
--> statement-breakpoint
ALTER TABLE `email_instances` ADD COLUMN `health_ok_count` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `email_instances` ADD COLUMN `health_fail_count` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `email_instances` ADD COLUMN `health_status` text DEFAULT 'unknown' NOT NULL;
--> statement-breakpoint
CREATE TABLE `anomalies` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text,
	`kind` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`detail` text DEFAULT '' NOT NULL,
	`pinned` integer DEFAULT 0 NOT NULL,
	`escalated` integer DEFAULT 0 NOT NULL,
	`timeout_flag` integer DEFAULT 0 NOT NULL,
	`age_minutes` integer DEFAULT 0 NOT NULL,
	`customer_nudged` integer DEFAULT 0 NOT NULL,
	`instance_key` text,
	`resolved_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `watchdog_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer NOT NULL,
	`scanned` integer DEFAULT 0 NOT NULL,
	`breached` integer DEFAULT 0 NOT NULL,
	`emails_sent` integer DEFAULT 0 NOT NULL,
	`escalated` integer DEFAULT 0 NOT NULL,
	`threshold_min` integer DEFAULT 30 NOT NULL,
	`note` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `instance_health_checks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`instance_key` text NOT NULL,
	`instance_kind` text DEFAULT 'api' NOT NULL,
	`ok` integer DEFAULT 0 NOT NULL,
	`detail` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`) VALUES ('watchdog_threshold_min', '30') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`) VALUES ('watchdog_email_cooldown_hours', '6') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`) VALUES ('nudge_cooldown_hours', '2') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`) VALUES ('coupon_device_daily_limit', '1') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`) VALUES ('site_timezone', 'Europe/London') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `email_templates` (`key`, `name`, `subject`, `body`, `version`, `updated_at`) VALUES ('order_processing_reminder', '订单处理中提醒', '订单 {{order_id}} 正在处理中', '你好，订单 {{order_id}} 正在处理中，我们正在为你办理，请稍等。你可以回到网站使用查订单查看最新进度，无需重复下单。如需帮助，请回到网站使用查订单或联系客服。', 1, 1791600000000) ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `email_scenarios` (`event_key`, `event_label`, `template_key`, `instance_key`, `enabled`) VALUES ('order_processing_reminder', '订单处理中提醒', 'order_processing_reminder', 'email-mock-main', 1) ON CONFLICT(`event_key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('orders.email_anomaly_notice', '查订单', '交付邮件发送失败，可能是邮箱无法接收。请更换一个可以正常收信的邮箱，我们会重新发送交付邮件。', '交付邮件发送失败，可能是邮箱无法接收。请更换一个可以正常收信的邮箱，我们会重新发送交付邮件。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('orders.email_change_label', '查订单', '更换邮箱', '更换邮箱') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('orders.email_change_placeholder', '查订单', '输入新的收信邮箱', '输入新的收信邮箱') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('orders.email_change_btn', '查订单', '更换邮箱并重发', '更换邮箱并重发') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('orders.email_change_success', '查订单', '邮箱已更新，交付邮件已重新发送到新邮箱，请查收。', '邮箱已更新，交付邮件已重新发送到新邮箱，请查收。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('orders.email_change_invalid', '查订单', '邮箱格式不对，请检查后重试。', '邮箱格式不对，请检查后重试。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('orders.nudge_btn', '查订单', '催一下', '催一下') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('orders.nudge_done', '查订单', '已帮你催了，正在加急处理中。', '已帮你催了，正在加急处理中。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('orders.nudge_cooldown', '查订单', '刚刚已经催过了，请 {remain} 后再试。', '刚刚已经催过了，请 {remain} 后再试。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('orders.coupon_hold_notice', '查订单', '本单优惠需要人工审核，正在审核中，审核通过后会继续办理，请稍等。', '本单优惠需要人工审核，正在审核中，审核通过后会继续办理，请稍等。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('orders.processing_reminder_hint', '查订单', '订单正在处理中，可以在查订单页查看进度。', '订单正在处理中，可以在查订单页查看进度。') ON CONFLICT(`key`) DO NOTHING;
