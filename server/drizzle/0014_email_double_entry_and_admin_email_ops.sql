ALTER TABLE `card_recharges` ADD COLUMN `email` text DEFAULT '' NOT NULL;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('email.warning_banner', '邮箱确认', '请仔细核对您的邮箱：卡券、卡片信息与交付内容只发送到这个邮箱。填写错误，可能导致您失去本商品，且无法补发。', '请仔细核对您的邮箱：卡券、卡片信息与交付内容只发送到这个邮箱。填写错误，可能导致您失去本商品，且无法补发。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('email.confirm_label', '邮箱确认', '再次输入邮箱', '再次输入邮箱') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('email.confirm_placeholder', '邮箱确认', '再输一次邮箱，必须完全一致', '再输一次邮箱，必须完全一致') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('email.mismatch', '邮箱确认', '两次输入的邮箱不一致，请仔细核对后再提交。', '两次输入的邮箱不一致，请仔细核对后再提交。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('email.format_invalid', '邮箱确认', '邮箱格式不对，请检查后重试。', '邮箱格式不对，请检查后重试。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
UPDATE `terms` SET `value` = '交付邮件没能送到这个邮箱。请联系客服处理，客服会帮你核对邮箱并重新发送。', `default_value` = '交付邮件没能送到这个邮箱。请联系客服处理，客服会帮你核对邮箱并重新发送。' WHERE `key` = 'orders.email_anomaly_notice' AND `value` = '交付邮件发送失败，可能是邮箱无法接收。请更换一个可以正常收信的邮箱，我们会重新发送交付邮件。';
