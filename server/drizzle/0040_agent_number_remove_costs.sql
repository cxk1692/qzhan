-- 代理4位数ID + 移除规格成本表（改手动选品库）
ALTER TABLE agents ADD COLUMN agent_number TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_number ON agents(agent_number);
-- 给现有代理分配4位数ID，从1001开始
UPDATE agents SET agent_number = CAST(1000 + id AS TEXT) WHERE agent_number IS NULL;
DROP TABLE IF EXISTS spec_costs;
