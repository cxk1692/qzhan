ALTER TABLE qzhan_orders ADD COLUMN from_plan TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE qzhan_orders ADD COLUMN from_addons TEXT NOT NULL DEFAULT '[]';
