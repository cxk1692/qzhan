-- 采购方管理：restock_providers / restock_provider_products 表（从 artifact 0026 移植）
-- 老模型 voucher_pools.restock_provider 字符串列保留，新表只做可配置的采购方注册；
-- 已有池子的 restock_provider='prodseller' 在此播种一条 prodseller 记录做衔接。
CREATE TABLE IF NOT EXISTS restock_providers (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  provider_type TEXT NOT NULL DEFAULT 'api',
  base_url TEXT NOT NULL DEFAULT '',
  credential_ref TEXT NOT NULL DEFAULT '',
  auth_header TEXT NOT NULL DEFAULT 'X-API-Key',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS restock_provider_products (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  provider_key TEXT NOT NULL,
  label TEXT NOT NULL,
  external_product_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS restock_provider_products_provider_external_unique ON restock_provider_products(provider_key, external_product_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS restock_provider_products_provider_idx ON restock_provider_products(provider_key);
--> statement-breakpoint
INSERT OR IGNORE INTO restock_providers (key, name, provider_type, base_url, credential_ref, auth_header, enabled, created_at, updated_at)
VALUES ('prodseller', 'ProdSeller', 'api', 'https://prodseller.com/v1', 'PRODSELLER_API_KEY', 'X-API-Key', 1, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000);
--> statement-breakpoint
INSERT OR IGNORE INTO restock_provider_products (provider_key, label, external_product_id, enabled, created_at, updated_at)
SELECT 'prodseller', MIN(name) || ' 采购商品', restock_product_id, 1, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000
FROM voucher_pools
WHERE restock_provider = 'prodseller' AND restock_product_id <> ''
GROUP BY restock_product_id;
