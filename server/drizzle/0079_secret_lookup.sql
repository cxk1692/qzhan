-- 2026-10-21 密钥快速索引：后台密钥和代理密钥各加一个用服务器密钥算出的索引，
-- 验证时先按索引找到那一条，只做一次慢哈希；以前要和每一条逐个比对。
-- 第一次成功登录时写入索引。密钥哈希一变（换密钥、直接改库）索引自动清空，不会把人锁在外面。
ALTER TABLE `api_keys` ADD COLUMN `key_lookup` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `agents` ADD COLUMN `secret_lookup` text NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE INDEX `idx_api_keys_key_lookup` ON `api_keys` (`key_lookup`);
--> statement-breakpoint
CREATE INDEX `idx_agents_secret_lookup` ON `agents` (`secret_lookup`);
--> statement-breakpoint
CREATE TRIGGER `api_keys_key_lookup_reset` AFTER UPDATE OF `key_hash` ON `api_keys`
WHEN NEW.`key_lookup` = OLD.`key_lookup` AND NEW.`key_lookup` != ''
BEGIN UPDATE `api_keys` SET `key_lookup` = '' WHERE `id` = NEW.`id`; END;
--> statement-breakpoint
CREATE TRIGGER `agents_secret_lookup_reset` AFTER UPDATE OF `secret_hash` ON `agents`
WHEN NEW.`secret_lookup` = OLD.`secret_lookup` AND NEW.`secret_lookup` != ''
BEGIN UPDATE `agents` SET `secret_lookup` = '' WHERE `id` = NEW.`id`; END;
