-- Product USDT tiers for Proposal B payment management
CREATE TABLE product_usdt_tiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL DEFAULT '',
  min_cny INTEGER NOT NULL DEFAULT 0,
  max_cny INTEGER,
  rate_fixed TEXT,
  rate_min TEXT,
  rate_max TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);
