-- 补货采购方可插拔：provider 名字 + 对应商品 ID（替代写死的 prodseller_product_id 用法；
-- 0033 的 prodseller_product_id 列保留不动，避免已跑过迁移的库报错）
ALTER TABLE voucher_pools ADD COLUMN restock_provider TEXT NOT NULL DEFAULT 'prodseller';
ALTER TABLE voucher_pools ADD COLUMN restock_product_id TEXT NOT NULL DEFAULT '';
