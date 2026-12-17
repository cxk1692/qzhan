-- 0059: 代理结算细化 - 结算方式配置 + 代理确认字段
CREATE TABLE IF NOT EXISTS settlement_methods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
-- 预置四种方式
INSERT INTO settlement_methods (name, description, sort_order, is_active, created_at) VALUES
  ('USDT（Plasma 链）', '请提供 Plasma 链 USDT 收款地址', 1, 1, 1720000000000),
  ('支付宝人民币', '请提供支付宝账号（手机号或邮箱）+ 实名', 2, 1, 1720000000000),
  ('港币', '请提供银行账户信息（银行名、账户名、账号）', 3, 1, 1720000000000),
  ('英镑', '请提供银行账户信息（Sort Code、Account Number、账户名）', 4, 1, 1720000000000);

-- agent_settlements 加确认相关字段
ALTER TABLE agent_settlements ADD COLUMN confirmed_at INTEGER;
ALTER TABLE agent_settlements ADD COLUMN payout_method TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_settlements ADD COLUMN payout_account TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_settlements ADD COLUMN auto_confirmed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_settlements ADD COLUMN notified_at INTEGER;
