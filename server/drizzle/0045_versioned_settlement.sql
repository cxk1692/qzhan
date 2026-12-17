-- 版本化结算：规格成本表 + 结算单审核字段 + 佣金版本化结算关联
CREATE TABLE IF NOT EXISTS spec_costs (
  spec_id INTEGER PRIMARY KEY,
  cost_cents INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
ALTER TABLE settlements ADD COLUMN reviewed_by TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE settlements ADD COLUMN reviewed_at INTEGER;
--> statement-breakpoint
ALTER TABLE agent_commissions ADD COLUMN versioned_settlement_id TEXT;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_agent_commissions_versioned ON agent_commissions(versioned_settlement_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_settlement_items_settlement ON settlement_items(settlement_id);
