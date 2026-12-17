-- 0048: voucher_pools 对齐新契约：加 low_stock_threshold / restock_quantity / provider_key / provider_product_id / updated_at，
-- 从老列迁移数据。老列保留做历史兼容。
ALTER TABLE voucher_pools ADD COLUMN low_stock_threshold INTEGER NOT NULL DEFAULT 10;
ALTER TABLE voucher_pools ADD COLUMN restock_quantity INTEGER NOT NULL DEFAULT 30;
ALTER TABLE voucher_pools ADD COLUMN provider_key TEXT NOT NULL DEFAULT 'prodseller';
ALTER TABLE voucher_pools ADD COLUMN provider_product_id TEXT NOT NULL DEFAULT '';
ALTER TABLE voucher_pools ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
UPDATE voucher_pools SET low_stock_threshold = threshold WHERE threshold IS NOT NULL;
UPDATE voucher_pools SET restock_quantity = restock_qty WHERE restock_qty IS NOT NULL;
UPDATE voucher_pools SET provider_key = restock_provider WHERE restock_provider IS NOT NULL AND restock_provider != '';
UPDATE voucher_pools SET provider_product_id = restock_product_id WHERE restock_product_id IS NOT NULL;
