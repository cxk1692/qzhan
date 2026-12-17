-- USDT 聚合收款 · 批发商充值走新引擎 (phase5-usdt.md)。
-- 一次充值一行（相当于一个子单）；付款事实仍在付款单 payments（payment_items.ref_kind = 'wholesaler_recharge'），
-- 金额尾数、地址（平台的地址池，owner = platform）、确认都由引擎做。新引擎关着时不用这张表，旧的哈希充值照旧。
CREATE TABLE IF NOT EXISTS wholesaler_usdt_recharges (
  id TEXT PRIMARY KEY,
  wholesaler_id INTEGER NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  usdt_amount TEXT NOT NULL,
  usdt_rate TEXT NOT NULL DEFAULT '',
  due_yuan TEXT NOT NULL DEFAULT '0',
  payment_method TEXT NOT NULL DEFAULT 'usdt',
  payment_proof TEXT,
  status TEXT NOT NULL DEFAULT '已提交',
  credited_micro INTEGER NOT NULL DEFAULT 0,
  lang TEXT NOT NULL DEFAULT 'zh',
  agent_id INTEGER,
  site_id TEXT NOT NULL DEFAULT 'main',
  collector TEXT NOT NULL DEFAULT 'platform',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ix_wholesaler_usdt_recharges_w ON wholesaler_usdt_recharges (wholesaler_id, status);
