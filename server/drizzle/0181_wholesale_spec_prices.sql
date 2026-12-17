-- 2026-10-23 批发商单品定价（docs/plans/批发商单品定价-开发清单.md §1）。
-- 每个批发商每个卡券商品可以有一行：fixed = 固定 USDT 专属价，hidden = 不卖给这个批发商；没有行 = 按折扣算。
-- 金额整数，列名带单位：price_usdt_micro 是 USDT 的百万分之一。
CREATE TABLE IF NOT EXISTS wholesaler_spec_prices (
  wholesaler_id INTEGER NOT NULL,
  spec_id INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('fixed', 'hidden')),
  price_usdt_micro INTEGER NULL,
  allow_below_cost INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (wholesaler_id, spec_id),
  CHECK (mode <> 'fixed' OR (price_usdt_micro IS NOT NULL AND price_usdt_micro > 0))
);
--> statement-breakpoint
-- 没定价的商品：discount = 照旧按折扣卖，hidden = 不卖
ALTER TABLE wholesalers ADD COLUMN unpriced_mode TEXT NOT NULL DEFAULT 'discount';
--> statement-breakpoint
-- 这一单用的价：fixed = 专属价，discount = 按折扣算（旧单都是按折扣算的，默认值就对）
ALTER TABLE wholesaler_orders ADD COLUMN price_source TEXT NOT NULL DEFAULT 'discount';
--> statement-breakpoint
-- 总开关，默认关：关着时价格和改动前逐位一致
INSERT OR IGNORE INTO settings (key, value) VALUES ('wholesale_spec_price_enabled', '0');
