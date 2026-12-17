-- 删掉没付款的单的邮件、代理站订单写代理店名、每天 9 点日报）。版式在程序里，模板只存分格文字。
ALTER TABLE `email_templates` ADD COLUMN `preheader` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `email_templates` ADD COLUMN `chip` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `email_templates` ADD COLUMN `title` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `email_templates` ADD COLUMN `button_label` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `email_templates` ADD COLUMN `notice` text NOT NULL DEFAULT '';
--> statement-breakpoint
-- 一张订单的卡密已经在哪封邮件里发出去过（购物车、组合单、补发、补偿巡检都按它判断，不重复发）
ALTER TABLE `orders` ADD COLUMN `delivery_mailed_at` integer;
--> statement-breakpoint
UPDATE `orders` SET `delivery_mailed_at` = COALESCE(`delivered_at`, `updated_at`) WHERE `status` IN ('已交付', '已退款') AND `delivery_mailed_at` IS NULL;
--> statement-breakpoint
-- 告警合并窗口（分钟），整点汇总被合并的条数时用
ALTER TABLE `alert_throttle` ADD COLUMN `every_min` integer NOT NULL DEFAULT 10;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_email_logs_created_at` ON `email_logs` (`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_email_logs_recipient_created` ON `email_logs` (`recipient`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_email_logs_order_ref` ON `email_logs` (`order_ref`);
--> statement-breakpoint
-- 新模板：审核中、补货补发、结算已打款、订单邮箱被修改、日报
INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at) VALUES
('order_in_review', '订单审核中', '', '', 1, strftime('%s', 'now') * 1000),
('order_backfill', '补货补发', '', '', 1, strftime('%s', 'now') * 1000),
('agent_settlement_paid', '代理结算已打款', '', '', 1, strftime('%s', 'now') * 1000),
('order_email_changed', '订单邮箱被修改（发给旧邮箱）', '', '', 1, strftime('%s', 'now') * 1000),
('daily_summary', '每日汇总（给店主）', '', '', 1, strftime('%s', 'now') * 1000);
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
SELECT k, l, k, COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-smtp-main-2'), 1
FROM (SELECT 'order_in_review' k, '订单审核中' l UNION ALL SELECT 'order_backfill', '补货补发' UNION ALL SELECT 'agent_settlement_paid', '代理结算已打款'
      UNION ALL SELECT 'order_email_changed', '订单邮箱被修改' UNION ALL SELECT 'daily_summary', '每日汇总');
--> statement-breakpoint
-- 交付邮件只用一个模板（单件、购物车、组合单）
UPDATE email_scenarios SET template_key = 'order_delivered' WHERE event_key IN ('cart_delivered', 'bundle_delivered');
--> statement-breakpoint
-- 按新结构重写的模板：旧的标题和正文留在「恢复上一版」里。
UPDATE email_templates SET prev_subject = subject, prev_body = body, version = version + 1, updated_at = strftime('%s', 'now') * 1000,
  subject = CASE key
    WHEN 'order_delivered' THEN '付款成功，已发货 · 订单 {{order_id}}'
    WHEN 'order_backfill' THEN '你等的商品到货了 · 订单 {{order_id}}'
    WHEN 'order_paid' THEN '已收到付款，正在为你办理 · 订单 {{order_id}}'
    WHEN 'order_in_review' THEN '已收到付款，订单审核中 · 订单 {{order_id}}'
    WHEN 'order_processing_reminder' THEN '订单还在办理中 · 订单 {{order_id}}'
    WHEN 'refund_arrived' THEN '退款 ¥{{amount}} 已到账 · 订单 {{order_id}}'
    WHEN 'card_delivered' THEN '你的卡已开通，尾号 {{card_last4}}'
    WHEN 'recharge_done' THEN '卡充值已到账 · 尾号 {{card_last4}}'
    WHEN 'gpt_subscription_succeeded' THEN 'ChatGPT 代充成功 · 订单 {{order_id}}'
    WHEN 'gpt_subscription_failed' THEN 'ChatGPT 代充没有成功 · 订单 {{order_id}}'
    WHEN 'gpt_captcha_required' THEN '需要你配合完成验证 · 订单 {{order_id}}'
    WHEN 'agent_settlement' THEN '本期结算单已出：¥{{commission}}'
    WHEN 'agent_settlement_paid' THEN '结算已打款：¥{{commission}}'
    WHEN 'order_email_changed' THEN '你的订单邮箱被修改了 · 订单 {{order_id}}'
    WHEN 'daily_summary' THEN 'AI基地日报 {{day}}：营收 ¥{{revenue}} · 待办 {{todo_count}} 件'
  END,
  preheader = CASE key
    WHEN 'order_delivered' THEN '{{summary}}'
    WHEN 'order_backfill' THEN '之前缺货的商品已补发'
    WHEN 'order_paid' THEN '{{spec_name}}，办好后会再发邮件给你'
    WHEN 'order_in_review' THEN '一般几小时内处理完'
    WHEN 'order_processing_reminder' THEN '我们没有忘记你的订单'
    WHEN 'refund_arrived' THEN '已退回：{{method}}'
    WHEN 'card_delivered' THEN '完整卡信息请在网站查看'
    WHEN 'recharge_done' THEN '充值 ${{amount}}，当前余额 ${{balance}}'
    WHEN 'gpt_subscription_succeeded' THEN '{{plan_name}} 已开通'
    WHEN 'gpt_subscription_failed' THEN '我们会尽快联系你处理'
    WHEN 'gpt_captcha_required' THEN '完成验证后我们继续为你办理'
    WHEN 'agent_settlement' THEN '{{period}}，请在 48 小时内确认收款方式'
    WHEN 'agent_settlement_paid' THEN '{{period}} 的佣金已打款'
    WHEN 'order_email_changed' THEN '订单邮箱改成了 {{new_email_masked}}'
    WHEN 'daily_summary' THEN '付款订单 {{paid_count}} 笔 · 本月邮件额度已用 {{quota_pct}}%'
  END,
  chip = CASE key
    WHEN 'order_delivered' THEN '{{progress}}'
    WHEN 'order_backfill' THEN '{{progress}}'
    WHEN 'order_paid' THEN '办理中'
    WHEN 'order_in_review' THEN '审核中'
    WHEN 'order_processing_reminder' THEN '办理中'
    WHEN 'refund_arrived' THEN '已退款'
    WHEN 'card_delivered' THEN '已开通'
    WHEN 'recharge_done' THEN '已到账'
    WHEN 'gpt_subscription_succeeded' THEN '已完成'
    WHEN 'gpt_subscription_failed' THEN '未成功'
    WHEN 'gpt_captcha_required' THEN '需要你配合'
    WHEN 'agent_settlement' THEN '待你确认'
    WHEN 'agent_settlement_paid' THEN '已打款'
    WHEN 'order_email_changed' THEN '安全提醒'
    WHEN 'daily_summary' THEN '日报'
  END,
  title = CASE key
    WHEN 'order_delivered' THEN '付款成功，已发货'
    WHEN 'order_backfill' THEN '补货到了，已为你补发'
    WHEN 'order_paid' THEN '已收到付款，正在为你办理'
    WHEN 'order_in_review' THEN '已收到付款，订单审核中'
    WHEN 'order_processing_reminder' THEN '订单还在办理中'
    WHEN 'refund_arrived' THEN '退款已到账'
    WHEN 'card_delivered' THEN '你的卡已开通'
    WHEN 'recharge_done' THEN '充值已到账'
    WHEN 'gpt_subscription_succeeded' THEN '代充成功'
    WHEN 'gpt_subscription_failed' THEN '这次代充没有成功'
    WHEN 'gpt_captcha_required' THEN '需要你配合完成验证'
    WHEN 'agent_settlement' THEN '本期结算单已出'
    WHEN 'agent_settlement_paid' THEN '结算已打款'
    WHEN 'order_email_changed' THEN '你的订单邮箱被修改了'
    WHEN 'daily_summary' THEN '昨天（{{day}}）'
  END,
  body = CASE key
    WHEN 'order_delivered' THEN '谢谢你的购买。下面是这次付款里已经发出的内容，请尽快使用或妥善保存。'
    WHEN 'order_backfill' THEN '订单 {{order_id}} 里之前缺货的商品已经补发。'
    WHEN 'order_paid' THEN '这类商品需要一点时间办理，办好后会再发一封邮件给你。不用重复下单。'
    WHEN 'order_in_review' THEN '为了你的付款安全，这笔订单需要人工审核一下，一般几小时内处理完，处理好会发邮件给你。不用重复下单。'
    WHEN 'order_processing_reminder' THEN '{{spec_name}} 的办理比平时慢一些，我们正在跟进，办好会马上发邮件给你。不用重复下单。'
    WHEN 'refund_arrived' THEN '这笔退款已经退回。一般即时到账，个别银行可能要 1 到 3 个工作日显示。'
    WHEN 'card_delivered' THEN '卡号、有效期和 CVV 不会出现在任何邮件里。请点下面的按钮，用持卡人姓名和开卡时填的证件号查看。CVV 只显示一次，开卡 7 天后也会自动删除。'
    WHEN 'recharge_done' THEN '你的卡充值已经到账。'
    WHEN 'gpt_subscription_succeeded' THEN '{{plan_name}} 已经为账号 {{account}} 开通，重新登录 ChatGPT 就能看到。'
    WHEN 'gpt_subscription_failed' THEN '{{plan_name}} 这次没有办成。我们会尽快处理（重新办理或退款），也可以在网站联系客服。'
    WHEN 'gpt_captcha_required' THEN '为 {{account}} 办理 {{plan_name}} 时需要一次人工验证。请回到网站「查订单」按提示完成，完成后我们会继续办理。'
    WHEN 'agent_settlement' THEN '{{agent_name}}，你好。{{period}} 的佣金已经审核完成，请到代理后台确认收款方式，48 小时内不确认会自动确认。'
    WHEN 'agent_settlement_paid' THEN '{{agent_name}}，你好。{{period}} 的佣金已经打款，请留意查收。'
    WHEN 'order_email_changed' THEN '订单 {{order_id}} 的收件邮箱刚刚被改成了 {{new_email_masked}}，之后的邮件会发到新邮箱。如果不是你本人要求修改的，请立即到网站联系客服。'
    WHEN 'daily_summary' THEN '每天早上 9 点（北京时间）发一封。'
  END,
  button_label = CASE key
    WHEN 'order_delivered' THEN '在网站查看订单'
    WHEN 'order_backfill' THEN '在网站查看订单'
    WHEN 'order_paid' THEN '查看进度'
    WHEN 'order_in_review' THEN '查看订单'
    WHEN 'order_processing_reminder' THEN '查看进度'
    WHEN 'refund_arrived' THEN '查看订单'
    WHEN 'card_delivered' THEN '查看完整卡信息'
    WHEN 'gpt_subscription_succeeded' THEN '查看订单'
    WHEN 'gpt_subscription_failed' THEN '查看订单'
    WHEN 'gpt_captcha_required' THEN '去完成验证'
    WHEN 'agent_settlement' THEN '去代理后台确认'
    WHEN 'agent_settlement_paid' THEN '打开代理后台'
    WHEN 'daily_summary' THEN '打开后台'
    ELSE ''
  END,
  notice = CASE key
    WHEN 'order_delivered' THEN '卡密等同现金，请勿转发或截图给他人。我们不会主动向你索要卡密。'
    WHEN 'order_backfill' THEN '卡密等同现金，请勿转发或截图给他人。'
    WHEN 'card_delivered' THEN '我们不会通过邮件、电话或聊天向你索要卡号和 CVV。卡信息等同现金，请勿转发或截图给他人。'
    WHEN 'order_email_changed' THEN '订单的卡密和资料只发到订单邮箱。'
    ELSE ''
  END
WHERE key IN ('order_delivered', 'order_backfill', 'order_paid', 'order_in_review', 'order_processing_reminder', 'refund_arrived', 'card_delivered', 'recharge_done',
  'gpt_subscription_succeeded', 'gpt_subscription_failed', 'gpt_captcha_required', 'agent_settlement', 'agent_settlement_paid', 'order_email_changed', 'daily_summary');

--> statement-breakpoint
-- 网站上「完整卡号会发到你的邮箱」的词条：开卡邮件只写尾号了（方案 A）。只改没被后台改过的。
UPDATE terms SET value = '付款确认后，我们会自动为你开卡并发邮件通知你。为了安全，完整卡号、有效期和 CVV 不写在邮件里，请用持卡人姓名和证件号在「查看我的卡」里看。请记住你填的证件号。',
  default_value = '付款确认后，我们会自动为你开卡并发邮件通知你。为了安全，完整卡号、有效期和 CVV 不写在邮件里，请用持卡人姓名和证件号在「查看我的卡」里看。请记住你填的证件号。'
WHERE key = 'card.after_pay_note' AND value = default_value;
--> statement-breakpoint
UPDATE terms SET value = '申请已提交，付款确认后会自动开卡。开卡成功会发邮件通知你，完整卡信息在「查看我的卡」里看。',
  default_value = '申请已提交，付款确认后会自动开卡。开卡成功会发邮件通知你，完整卡信息在「查看我的卡」里看。'
WHERE key = 'card.apply_ok' AND value = default_value;
--> statement-breakpoint
UPDATE terms SET value = replace(value, '完整卡号会发到你的邮箱', '开卡成功会发邮件通知你，完整卡号在「查看我的卡」里看'),
  default_value = replace(default_value, '完整卡号会发到你的邮箱', '开卡成功会发邮件通知你，完整卡号在「查看我的卡」里看')
WHERE key = 'card.apply_desc' AND value = default_value;