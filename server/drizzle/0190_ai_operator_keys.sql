-- 还是 api_keys 表，key_type = 'ai_operator'。新加的列对别的密钥没有影响（默认值 = 不限）。
-- expires_at：到期时间（毫秒，北京时间那天结束），NULL = 不过期
-- ip_allowlist：允许的 IP，逗号分隔（可写 192.0.2.4 或 192.0.2.0/24），空 = 不限
-- daily_cap：每天最多操作几次（北京时间算一天），0 = 不限；daily_day / daily_count 是当天的计数
-- disabled：1 = 停用（一键停用，可以再启用；吊销 revoked 是永久的）
ALTER TABLE `api_keys` ADD COLUMN `expires_at` integer;
--> statement-breakpoint
ALTER TABLE `api_keys` ADD COLUMN `ip_allowlist` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `api_keys` ADD COLUMN `daily_cap` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE `api_keys` ADD COLUMN `daily_day` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `api_keys` ADD COLUMN `daily_count` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE `api_keys` ADD COLUMN `disabled` integer NOT NULL DEFAULT 0;
