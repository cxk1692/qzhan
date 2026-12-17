-- GPT 代充邮件：0051 建了模板但没有场景，emitEmail 找不到场景就不发。线上是后台手动加的，
-- 这里只在缺的时候补（不覆盖线上已有的行）。gpt_order_created 不补：没付款的单不发邮件。
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
SELECT 'gpt_subscription_succeeded', 'GPT 代充成功', 'gpt_subscription_succeeded', COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-smtp-main-2'), 1
WHERE EXISTS (SELECT 1 FROM email_templates WHERE key = 'gpt_subscription_succeeded');
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
SELECT 'gpt_subscription_failed', 'GPT 代充失败', 'gpt_subscription_failed', COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-smtp-main-2'), 1
WHERE EXISTS (SELECT 1 FROM email_templates WHERE key = 'gpt_subscription_failed');
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
SELECT 'gpt_captcha_required', 'GPT 代充需要验证', 'gpt_captcha_required', COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-smtp-main-2'), 1
WHERE EXISTS (SELECT 1 FROM email_templates WHERE key = 'gpt_captcha_required');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `alert_throttle` (
  `kind` text PRIMARY KEY NOT NULL,
  `last_sent_at` integer NOT NULL DEFAULT 0,
  `suppressed` integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
-- 开卡方案 A：完整卡信息不进邮件，顾客在网站「查看我的卡」看。手动开卡录入的 CVV 加密保存，
-- 看过一次或 7 天后删除（cvv_expires_at）。
ALTER TABLE `card_registry` ADD COLUMN `cvv_enc` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `card_registry` ADD COLUMN `cvv_expires_at` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
-- 线上的开卡邮件模板写了完整卡号、有效期和 CVV；默认模板说「完整卡信息请查收后续通知」，那封通知从来没有。
-- 两种都换成只写尾号、指向「查看我的卡」的版本（旧版留在「恢复上一版」里）。
UPDATE email_templates
SET prev_subject = subject, prev_body = body, version = version + 1, updated_at = strftime('%s', 'now') * 1000,
    subject = '你的卡已开通（尾号 {{card_last4}}）',
    body = '你好 {{holder_name}}，

你的卡已经开通，尾号 {{card_last4}}。

为了安全，完整卡号、有效期和 CVV 不写在邮件里。请到网站「开卡 → 查看我的卡」，用持卡人姓名和开卡时填的证件号查看：
{{card_link}}

CVV 只能查看一次，开卡 7 天后也会自动删除，看到后请马上妥善保存。卡信息等同现金，请勿转发或截图给他人。'
WHERE key = 'card_delivered'
  AND (instr(subject || body, 'card_number') > 0 OR instr(subject || body, 'cvv') > 0 OR instr(subject || body, 'expiry') > 0
       OR instr(body, '完整卡信息请查收本邮件后续通知') > 0);
