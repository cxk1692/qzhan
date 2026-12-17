-- 最多让一张 Q站 订单变成已付款，不能开两次店或续两次费。代码先查一遍（qzhan_sales.ts stripeSessionPaid），这个索引兜底。
-- 只管 Stripe 付的单：别的付款方式的凭证以前没有这个限制，不动。
CREATE UNIQUE INDEX IF NOT EXISTS ux_qzhan_orders_stripe_proof ON qzhan_orders (payment_proof) WHERE payment_method = 'stripe';
