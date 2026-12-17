-- 代理品牌字段收敛到 agents 表（与前台新契约对齐），从 agent_branding 迁移存量
ALTER TABLE agents ADD COLUMN brand_store_name TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE agents ADD COLUMN brand_contact TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE agents ADD COLUMN brand_color TEXT NOT NULL DEFAULT '#c9a227';
--> statement-breakpoint
ALTER TABLE agents ADD COLUMN brand_logo_key TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE agents SET brand_store_name = (SELECT shop_name FROM agent_branding WHERE agent_branding.agent_id = agents.id), brand_contact = (SELECT contact_info FROM agent_branding WHERE agent_branding.agent_id = agents.id), brand_color = (SELECT primary_color FROM agent_branding WHERE agent_branding.agent_id = agents.id), brand_logo_key = (SELECT logo_url FROM agent_branding WHERE agent_branding.agent_id = agents.id) WHERE EXISTS (SELECT 1 FROM agent_branding WHERE agent_branding.agent_id = agents.id);
