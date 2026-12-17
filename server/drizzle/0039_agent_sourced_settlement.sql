-- 代理选品库 + 版本化结算
CREATE TABLE IF NOT EXISTS agent_sourced_products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL,
  spec_id INTEGER NOT NULL,
  commission_rate TEXT NOT NULL DEFAULT '0',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sourced_agent ON agent_sourced_products(agent_id);
CREATE INDEX IF NOT EXISTS idx_sourced_spec ON agent_sourced_products(spec_id);

CREATE TABLE IF NOT EXISTS settlements (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  period_start INTEGER NOT NULL,
  period_end INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  total_commission_cents INTEGER NOT NULL DEFAULT 0,
  total_profit_cents INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  closed_at INTEGER
);

CREATE TABLE IF NOT EXISTS settlement_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  settlement_id TEXT NOT NULL,
  agent_id INTEGER NOT NULL,
  order_id TEXT NOT NULL,
  commission_cents INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT 'order',
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_settle_items_settlement ON settlement_items(settlement_id);
CREATE INDEX IF NOT EXISTS idx_settle_items_agent ON settlement_items(agent_id);

CREATE TABLE IF NOT EXISTS spec_costs (
  spec_id INTEGER PRIMARY KEY,
  cost_cents INTEGER,
  updated_at INTEGER NOT NULL DEFAULT 0
);
