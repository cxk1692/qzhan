CREATE TABLE `categories` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `name` text NOT NULL,
  `icon` text DEFAULT '' NOT NULL,
  `description` text DEFAULT '' NOT NULL,
  `sort_order` integer DEFAULT 0 NOT NULL,
  `is_active` integer DEFAULT 1 NOT NULL,
  `show_empty` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE `brands` ADD COLUMN `category_id` integer;
--> statement-breakpoint
INSERT INTO `categories` (`name`, `icon`, `description`, `sort_order`, `is_active`, `show_empty`) VALUES ('AI代付', 'AI', 'AI 会员代充与订阅代付', 1, 1, 0);
--> statement-breakpoint
INSERT INTO `categories` (`name`, `icon`, `description`, `sort_order`, `is_active`, `show_empty`) VALUES ('卡券', '券', '卡券与兑换码类商品', 2, 1, 0);
--> statement-breakpoint
UPDATE `brands` SET `category_id` = (SELECT `id` FROM `categories` WHERE `name` = 'AI代付') WHERE `name` LIKE '%ChatGPT%' OR `name` LIKE '%Claude%' OR `name` LIKE '%Grok%';
--> statement-breakpoint
UPDATE `brands` SET `category_id` = (SELECT `id` FROM `categories` WHERE `name` = '卡券') WHERE `category_id` IS NULL AND (`name` LIKE '%Google%' OR `name` LIKE '%Gmail%' OR `name` LIKE '%邮箱%');
--> statement-breakpoint
UPDATE `brands` SET `category_id` = (SELECT `id` FROM `categories` WHERE `name` = 'AI代付') WHERE `category_id` IS NULL;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('shop.category_all', '购物', '全部', '全部') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('shop.category_empty', '购物', '该分类下暂时没有在售商品', '该分类下暂时没有在售商品') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('shop.search_empty', '购物', '没有找到匹配的商品，换个关键词试试', '没有找到匹配的商品，换个关键词试试') ON CONFLICT(`key`) DO NOTHING;
