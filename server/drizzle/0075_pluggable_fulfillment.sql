-- 办理方式可以绑定一个流程（flow_id）或直接绑定一个接口实例（bound_instance_key，原有）。
ALTER TABLE `fulfillment_options` ADD COLUMN `flow_id` integer;
--> statement-breakpoint
ALTER TABLE `fulfillment_methods` ADD COLUMN `flow_id` integer;
--> statement-breakpoint
-- 规格的上游商品编码（如 GPT 套餐 gpt-plus、货源商品 ID），由发货适配器读取
ALTER TABLE `specs` ADD COLUMN `upstream_code` text NOT NULL DEFAULT '';
--> statement-breakpoint
-- 下单快照：本单按哪个流程 / 实例发货
ALTER TABLE `orders` ADD COLUMN `fulfillment_flow_id` integer;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `fulfillment_instance_key` text NOT NULL DEFAULT '';
--> statement-breakpoint
-- 顾客填的敏感资料（session、登录信息）加密单独存，交付后清除
ALTER TABLE `orders` ADD COLUMN `secret_fields_enc` text NOT NULL DEFAULT '';
