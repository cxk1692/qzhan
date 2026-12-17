-- Bundle delivered email template and scenario
-- 组合单（商品+加购开卡）合成一封邮件

INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at)
VALUES (
'bundle_delivered',
'组合单已交付',
'您的订单 {{order_id}} 已交付（含开卡）',
'您好，\n\n您的订单 {{order_id}}（{{spec_name}}）已交付。\n\n\n{{delivery_credential}}\n\n\n{{card_info}}\n\n组合单号：{{bundle_id}}\n\n如有问题请联系客服。',
1,
strftime('%s', 'now') * 1000
);

INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
VALUES (
'bundle_delivered',
'组合单已交付',
'bundle_delivered',
'email-smtp-main-2',
1
);
