-- GPT 代充接入代理结算：加 agent 归因字段 + 费率列 + 结算汇总列（幂等）
ALTER TABLE gpt_subscriptions ADD COLUMN agent_id INTEGER;
ALTER TABLE gpt_subscriptions ADD COLUMN agent_ref TEXT;
ALTER TABLE gpt_subscriptions ADD COLUMN attribution_source TEXT NOT NULL DEFAULT '';
ALTER TABLE agents ADD COLUMN gpt_topup_rate_pct TEXT NOT NULL DEFAULT '5';
ALTER TABLE agent_settlements ADD COLUMN gpt_topup_total TEXT NOT NULL DEFAULT '0';
