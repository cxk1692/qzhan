-- 2026-10-20 支付渠道挂件化。
-- payment_instance_key：下单时这个付款方式绑定的支付实例（后台「API 实例」里的一条），回调按它验签。
ALTER TABLE `orders` ADD COLUMN `payment_instance_key` text NOT NULL DEFAULT '';
--> statement-breakpoint
-- gateway_payable：发起网关支付时算好的实付金额（含手续费）。回调按它对账，之后改费率不会让已发起的付款对不上。
ALTER TABLE `orders` ADD COLUMN `gateway_payable` text NOT NULL DEFAULT '';
