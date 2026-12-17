ALTER TABLE `agents` ADD COLUMN `goods_rate_pct` text DEFAULT '10' NOT NULL;
--> statement-breakpoint
ALTER TABLE `agents` ADD COLUMN `open_card_rate_pct` text DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE `agents` ADD COLUMN `recharge_rate_pct` text DEFAULT '0' NOT NULL;
--> statement-breakpoint
UPDATE `agents` SET `goods_rate_pct` = printf('%g', CAST(`commission_ratio` AS REAL) * 100) WHERE `commission_ratio` IS NOT NULL AND `commission_ratio` != '';
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `agent_id` integer;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `attribution_source` text DEFAULT '' NOT NULL;
--> statement-breakpoint
UPDATE `orders` SET `agent_id` = (SELECT `id` FROM `agents` WHERE `agents`.`ref_code` = `orders`.`agent_ref`) WHERE `agent_ref` IS NOT NULL AND `agent_ref` != '';
--> statement-breakpoint
ALTER TABLE `card_applications` ADD COLUMN `agent_id` integer;
--> statement-breakpoint
ALTER TABLE `card_applications` ADD COLUMN `agent_ref` text;
--> statement-breakpoint
ALTER TABLE `card_applications` ADD COLUMN `attribution_source` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `card_applications` ADD COLUMN `open_fee_cny` text DEFAULT '30.00' NOT NULL;
--> statement-breakpoint
ALTER TABLE `card_recharges` ADD COLUMN `agent_id` integer;
--> statement-breakpoint
ALTER TABLE `card_recharges` ADD COLUMN `agent_ref` text;
--> statement-breakpoint
ALTER TABLE `card_recharges` ADD COLUMN `attribution_source` text DEFAULT '' NOT NULL;
--> statement-breakpoint
CREATE TABLE `agent_commissions` (
  `id` text PRIMARY KEY NOT NULL,
  `agent_id` integer NOT NULL,
  `agent_ref` text NOT NULL DEFAULT '',
  `stream` text NOT NULL DEFAULT 'goods',
  `source_kind` text NOT NULL DEFAULT 'order',
  `source_id` text NOT NULL DEFAULT '',
  `base_cny` text NOT NULL DEFAULT '0',
  `rate_pct` text NOT NULL DEFAULT '0',
  `commission_cny` text NOT NULL DEFAULT '0.00',
  `status` text NOT NULL DEFAULT 'accrued',
  `settlement_id` text,
  `reversal_included_in` text,
  `display_ref` text NOT NULL DEFAULT '',
  `created_at` integer NOT NULL,
  `voided_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_commissions_live_source` ON `agent_commissions` (`source_kind`, `source_id`) WHERE `status` = 'accrued';
--> statement-breakpoint
CREATE TABLE `agent_click_events` (
  `id` text PRIMARY KEY NOT NULL,
  `agent_id` integer NOT NULL,
  `ref_code` text NOT NULL DEFAULT '',
  `token_hash` text NOT NULL,
  `created_at` integer NOT NULL,
  `expires_at` integer
);
--> statement-breakpoint
ALTER TABLE `agent_settlements` ADD COLUMN `goods_total` text DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE `agent_settlements` ADD COLUMN `open_card_total` text DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE `agent_settlements` ADD COLUMN `recharge_total` text DEFAULT '0' NOT NULL;
--> statement-breakpoint
UPDATE `agent_settlements` SET `goods_total` = `total_commission`;
--> statement-breakpoint
INSERT INTO `agent_commissions` (`id`, `agent_id`, `agent_ref`, `stream`, `source_kind`, `source_id`, `base_cny`, `rate_pct`, `commission_cny`, `status`, `settlement_id`, `display_ref`, `created_at`)
SELECT 'COM-MIG-' || `orders`.`id`, `agents`.`id`, `orders`.`agent_ref`, 'goods', 'order', `orders`.`id`, CAST(`orders`.`payable_yuan` AS TEXT), printf('%g', CAST(`agents`.`commission_ratio` AS REAL) * 100), printf('%.2f', `orders`.`payable_yuan` * CAST(`agents`.`commission_ratio` AS REAL)), 'accrued', NULL, '', `orders`.`created_at`
FROM `orders` JOIN `agents` ON `agents`.`ref_code` = `orders`.`agent_ref`
WHERE `orders`.`agent_ref` IS NOT NULL AND `orders`.`agent_ref` != '' AND `orders`.`status` IN ('已支付', '已交付') AND (`orders`.`voided` IS NULL OR `orders`.`voided` != 1);
--> statement-breakpoint
ALTER TABLE `articles` ADD COLUMN `publish_state` text DEFAULT 'published' NOT NULL;
--> statement-breakpoint
ALTER TABLE `articles` ADD COLUMN `source_note` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `articles` ADD COLUMN `author_key_id` integer;
--> statement-breakpoint
ALTER TABLE `articles` ADD COLUMN `author_key_name` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `articles` ADD COLUMN `review_reason` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `articles` ADD COLUMN `reviewed_by` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `articles` ADD COLUMN `reviewed_at` integer;
--> statement-breakpoint
ALTER TABLE `articles` ADD COLUMN `submitted_at` integer;
--> statement-breakpoint
ALTER TABLE `articles` ADD COLUMN `updated_at` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_rates_goods', '代理中心', '商品分成', '商品分成') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_rates_open', '代理中心', '开卡分成', '开卡分成') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_rates_recharge', '代理中心', '充值分成', '充值分成') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_stream_goods', '代理中心', '商品', '商品') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_stream_open', '代理中心', '开卡', '开卡') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_stream_recharge', '代理中心', '充值', '充值') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_stream_count', '代理中心', '归因 {count} 笔', '归因 {count} 笔') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_col_type', '代理中心', '类型', '类型') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_streams_title', '代理中心', '分项佣金', '分项佣金') ON CONFLICT(`key`) DO NOTHING;
