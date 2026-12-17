-- 货名单广告。官网代发，复用已配置的订单邮件通道。支付链接仅由主站核实后填入按钮。
INSERT OR IGNORE INTO email_templates (key,name,subject,preheader,chip,title,body,button_label,notice,updated_at) VALUES
('hmd_ad_received','货名单 · 广告申请回执','【货名单】已收到广告申请','请保存申请页的查询码','广告申请','已收到你的广告申请','我们会人工审核广告内容和网址，审核结果将发到本邮箱。请保存申请页面上的查询码，用它查看最新进度。','查看申请进度','提交申请不收取费用。若非本人操作，请忽略本邮件。',strftime('%s','now')*1000),
('hmd_ad_approved','货名单 · 审核通过','【货名单】广告审核通过，请在 {{deadline}} 前付款','付款截止时间按北京时间计算','审核通过','请在截止前完成付款','已为你保留档期至北京时间 {{deadline}}。点击下方按钮可使用 Q站的 Stripe 收款页一次性付款。逾期未付将释放档期。','去 Stripe 付款','如已付款，请勿重复支付。付款后系统会自动核对并安排投放。',strftime('%s','now')*1000),
('hmd_ad_rejected','货名单 · 审核未通过','【货名单】广告申请未通过','请查看审核原因，修改后可重新申请','审核结果','本次广告申请未通过','审核原因：{{reason}}。你可以根据原因调整内容后重新提交申请。','重新申请','本次申请未收取费用。',strftime('%s','now')*1000),
('hmd_ad_paid','货名单 · 广告收款确认','【货名单】广告费已收到，已安排投放','请核对广告预览和投放日期','收款确认','已收到广告费 {{amount}}','我们已安排按下方档期展示广告。以下是你提交并通过审核的广告内容。','查看投放进度','到期自动下线，不会自动扣款。',strftime('%s','now')*1000),
('hmd_ad_ending','货名单 · 广告即将到期','【货名单】广告即将于 {{end}} 到期','如需继续投放，请提前选择新档期','到期提醒','广告即将到期','本期广告会在北京时间 {{end}} 自动停止展示。如需继续投放，可查看空档并重新申请。','查看可选档期','这是本期唯一一次到期提醒，不会自动续费。',strftime('%s','now')*1000);
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios(event_key,event_label,template_key,instance_key,enabled)
SELECT t.key,t.name,t.key,s.instance_key,1 FROM email_templates t CROSS JOIN email_scenarios s
WHERE s.event_key='order_delivered' AND t.key IN ('hmd_ad_received','hmd_ad_approved','hmd_ad_rejected','hmd_ad_paid','hmd_ad_ending');
