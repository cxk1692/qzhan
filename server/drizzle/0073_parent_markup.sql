-- 标准价到一级价之间的加价归一级，一级价到二级价之间归二级。下单时把一级那部分快照下来。
ALTER TABLE `orders` ADD COLUMN `parent_markup_yuan` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE `gpt_subscriptions` ADD COLUMN `parent_markup_yuan` text NOT NULL DEFAULT '0';
