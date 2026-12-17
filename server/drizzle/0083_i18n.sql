-- 2026-10-21 前端改版：中英切换。
-- 词条加英文列（后台「词条管理」可改；留空就用代码里的英文），顾客下单时记下用的语言，
-- 后面的邮件按这个语言发。
ALTER TABLE `terms` ADD COLUMN `value_en` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `lang` text NOT NULL DEFAULT 'zh';
--> statement-breakpoint
ALTER TABLE `card_applications` ADD COLUMN `lang` text NOT NULL DEFAULT 'zh';
--> statement-breakpoint
ALTER TABLE `card_recharges` ADD COLUMN `lang` text NOT NULL DEFAULT 'zh';
--> statement-breakpoint
UPDATE terms SET value = '去选面额', default_value = '去选面额' WHERE key = 'shop.go_select' AND value = default_value;
--> statement-breakpoint
UPDATE terms SET default_value = '去选面额' WHERE key = 'shop.go_select';
--> statement-breakpoint
UPDATE terms SET value = '选择面额', default_value = '选择面额' WHERE key = 'detail.choose_spec' AND value = default_value;
--> statement-breakpoint
UPDATE terms SET default_value = '选择面额' WHERE key = 'detail.choose_spec';
--> statement-breakpoint
UPDATE terms SET value = '你用了大额优惠券，这单要付 0 元，直接提交吗？', default_value = '你用了大额优惠券，这单要付 0 元，直接提交吗？'
WHERE key = 'detail.zero_title' AND value = default_value;
--> statement-breakpoint
UPDATE terms SET default_value = '你用了大额优惠券，这单要付 0 元，直接提交吗？' WHERE key = 'detail.zero_title';
--> statement-breakpoint
-- 统一用「你」：没改过的词条两列一起换，改过的只换默认值。
UPDATE terms SET value = replace(value, '您', '你'), default_value = replace(default_value, '您', '你')
WHERE value = default_value AND instr(default_value, '您') > 0;
--> statement-breakpoint
UPDATE terms SET default_value = replace(default_value, '您', '你') WHERE instr(default_value, '您') > 0;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('email.warning_line', '邮箱确认', '卡密和交付内容只发到这个邮箱，填错无法补发，请仔细核对。', '卡密和交付内容只发到这个邮箱，填错无法补发，请仔细核对。') ON CONFLICT(`key`) DO NOTHING;
