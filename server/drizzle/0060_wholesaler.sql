-- 0060: 批发商体系（卡券批发）
CREATE TABLE IF NOT EXISTS wholesalers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  contact TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL UNIQUE,
  api_key_hash TEXT NOT NULL DEFAULT '',
  discount_rate REAL NOT NULL DEFAULT 0.9,
  balance_cents INTEGER NOT NULL DEFAULT 0,
  rate_limit_per_min INTEGER NOT NULL DEFAULT 60,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS wholesaler_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wholesaler_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  balance_after_cents INTEGER NOT NULL,
  ref_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wholesaler_ledger_wid ON wholesaler_ledger(wholesaler_id);

CREATE TABLE IF NOT EXISTS wholesaler_orders (
  id TEXT PRIMARY KEY,
  wholesaler_id INTEGER NOT NULL,
  wholesaler_order_no TEXT NOT NULL,
  spec_id INTEGER NOT NULL,
  spec_name TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT '已交付',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wholesaler_orders_wid ON wholesaler_orders(wholesaler_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wholesaler_orders_no ON wholesaler_orders(wholesaler_id, wholesaler_order_no);
