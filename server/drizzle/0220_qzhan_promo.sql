-- 活动本身是设置 qzhan_promo（JSON），总控台「优惠码」页的「限时活动」改；这里放上线时就开始的黑五八折（北京时间 12 月 1 日 23:59:59 结束）。
-- 一笔订单用上的活动记在 promo（例：黑色星期五 八折）和 promo_yuan（活动便宜了多少元）；优惠码那部分照旧在 coupon / discount_yuan 里。
ALTER TABLE qzhan_orders ADD COLUMN promo TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE qzhan_orders ADD COLUMN promo_yuan TEXT NOT NULL DEFAULT '0';
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('qzhan_promo', '{"on":true,"name":"黑色星期五","percent":20,"startAt":0,"endAt":1796140799000,"kinds":["open","renew","change"],"plans":[],"stack":true}');
