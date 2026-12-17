-- sourced_products：一个选品池商品（名称、描述、发货方式、顾客要填的资料、默认平台抽成）。
--   delivery_mode：'voucher' = 卡券自动发货（以前只有这一种），'manual' = 手动发货（代理或店主手动交付）。
--   fields_json：手动发货时顾客下单要填的资料，[{key,label,type,required,placeholder,secret}]，type = text / account / link / contact。
-- specs.sourced_product_id：规格属于哪个选品池商品（每个规格各自的售价、成本、库存还在 specs / spec_costs 上）。
-- 代理绑定、平台抽成、结算都还是按规格（agent_sourced_products），和以前完全一样。
-- 以前的选品池商品（一个规格就是一个商品）在启动时补成「只有一个规格的商品」（server.ts 里做：
-- specs.is_sourced 这一列是启动时补的，全新的数据库跑到这里时还没有这一列）。
CREATE TABLE IF NOT EXISTS `sourced_products` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `name` text NOT NULL,
  `description` text NOT NULL DEFAULT '',
  `delivery_mode` text NOT NULL DEFAULT 'voucher',
  `fields_json` text NOT NULL DEFAULT '[]',
  `platform_commission_rate` text NOT NULL DEFAULT '0',
  `sort_order` integer NOT NULL DEFAULT 0,
  `created_at` integer NOT NULL DEFAULT 0,
  `updated_at` integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
ALTER TABLE `specs` ADD COLUMN `sourced_product_id` integer;
--> statement-breakpoint
-- 「手动发货」总开关，默认关：关着时后台不能选手动发货，手动发货的商品不在代理店里显示、不能下单。
INSERT OR IGNORE INTO settings (key, value) VALUES ('sourced_manual_delivery_enabled', '0');
