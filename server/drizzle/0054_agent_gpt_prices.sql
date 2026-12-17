-- 代理 GPT 代充套餐自主定价（幂等）
CREATE TABLE IF NOT EXISTS agent_gpt_prices (
  agent_id INTEGER NOT NULL,
  plan_id TEXT NOT NULL,
  custom_price_yuan INTEGER NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (agent_id, plan_id)
);
--> statement-breakpoint
-- gpt_subscriptions 加 base_yuan / agent_markup_yuan（代理加价拆分用）
ALTER TABLE gpt_subscriptions ADD COLUMN base_yuan TEXT NOT NULL DEFAULT '0';
--> statement-breakpoint
ALTER TABLE gpt_subscriptions ADD COLUMN agent_markup_yuan TEXT NOT NULL DEFAULT '0';
