-- 2026-10-20 卡充值要真正调用上游：卡库记下上游卡片编号。
-- 以前开卡时拿不到卡号的卡存成 "orbitcard:<id>"，这里把编号补出来。
ALTER TABLE `card_registry` ADD COLUMN `provider_card_id` text NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE `card_registry` SET `provider_card_id` = substr(`card_number`, 11) WHERE `card_number` LIKE 'orbitcard:%';
