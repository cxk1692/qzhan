-- 2026-10-20 GPT 代充并入普通商品。
-- must_read_ack：下单前必须勾选同意「购买须知」（服务端也校验）。
ALTER TABLE `specs` ADD COLUMN `must_read_ack` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
-- commission_stream：这个规格按哪类佣金比例计（goods 商品 / gpt_topup GPT 代充）
ALTER TABLE `specs` ADD COLUMN `commission_stream` text NOT NULL DEFAULT 'goods';
