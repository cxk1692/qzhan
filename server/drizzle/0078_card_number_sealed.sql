-- 2026-10-21 卡号不再明文保存：card_number 改存查询用的哈希（cn1:），卡号本身加密存在这里。
-- 已有的卡由启动时的 migrateCardNumbers 转换（需要 SA_ENCRYPTION_KEY）。
ALTER TABLE `card_registry` ADD COLUMN `card_number_enc` text NOT NULL DEFAULT '';
