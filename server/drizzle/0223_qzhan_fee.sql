-- Stripe 卡的指纹（不是卡号；退预存「每人一次」用）。余额和流水在总控台（control/fee.ts），这里只存总控台每次来带的数。
ALTER TABLE qzhan_orders ADD COLUMN billing TEXT NOT NULL DEFAULT 'month';
--> statement-breakpoint
ALTER TABLE qzhan_orders ADD COLUMN fee_use_fen INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE qzhan_orders ADD COLUMN card_fp TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE qzhan_shops ADD COLUMN billing TEXT NOT NULL DEFAULT 'month';
--> statement-breakpoint
ALTER TABLE qzhan_shops ADD COLUMN balance_fen INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE qzhan_shops ADD COLUMN fee_next TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE qzhan_shops ADD COLUMN switch_at INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE qzhan_shops ADD COLUMN upgrading INTEGER NOT NULL DEFAULT 0;
