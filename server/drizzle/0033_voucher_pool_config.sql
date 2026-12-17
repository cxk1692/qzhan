-- 卡券池自动补货配置：余量阈值、单次补货量、自动补货开关、ProdSeller 商品 ID
ALTER TABLE voucher_pools ADD COLUMN threshold INTEGER NOT NULL DEFAULT 10;
--> statement-breakpoint
ALTER TABLE voucher_pools ADD COLUMN restock_qty INTEGER NOT NULL DEFAULT 30;
--> statement-breakpoint
ALTER TABLE voucher_pools ADD COLUMN auto_restock INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE voucher_pools ADD COLUMN prodseller_product_id TEXT NOT NULL DEFAULT '';
