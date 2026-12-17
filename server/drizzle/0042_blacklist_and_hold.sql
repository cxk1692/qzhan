-- 黑名单表：防洗钱/骗单
CREATE TABLE IF NOT EXISTS blacklist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL, -- email / ip / device / txid
  value TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'admin',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_blacklist_type_value ON blacklist(type, value);

-- 订单表加 hold_until：新客首单延迟发货
ALTER TABLE orders ADD COLUMN hold_until INTEGER;
