ALTER TABLE `agents` ADD COLUMN `email` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `agents` ADD COLUMN `secret_hash` text;
--> statement-breakpoint
ALTER TABLE `agents` ADD COLUMN `secret_set_at` integer;
--> statement-breakpoint
CREATE TABLE `agent_applications` (
  `id` text PRIMARY KEY NOT NULL,
  `applicant_name` text NOT NULL,
  `email` text NOT NULL,
  `contact` text DEFAULT '' NOT NULL,
  `channel_text` text DEFAULT '' NOT NULL,
  `agreement_accepted` integer DEFAULT 0 NOT NULL,
  `status` text DEFAULT 'pending' NOT NULL,
  `reject_reason` text DEFAULT '' NOT NULL,
  `approved_agent_id` integer,
  `reviewed_by` text DEFAULT '' NOT NULL,
  `reviewed_at` integer,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `agent_login_attempts` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `attempt_key` text NOT NULL,
  `success` integer DEFAULT 0 NOT NULL,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.title', '代理中心', '代理中心', '代理中心') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.subtitle', '代理中心', '分享你的专属链接，有订单就会有分成，每周结算一次。', '分享你的专属链接，有订单就会有分成，每周结算一次。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.back', '代理中心', '返回我的', '返回我的') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.entry_apply', '代理中心', '申请代理', '申请代理') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.entry_apply_desc', '代理中心', '填写申请表，审核通过后会发邮件通知你，并给你专属链接和代理密钥。', '填写申请表，审核通过后会发邮件通知你，并给你专属链接和代理密钥。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.entry_portal', '代理中心', '代理后台', '代理后台') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.entry_portal_desc', '代理中心', '输入你的代理密钥，查看专属链接、订单和每周结算。', '输入你的代理密钥，查看专属链接、订单和每周结算。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_title', '代理中心', '申请成为代理', '申请成为代理') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_desc', '代理中心', '填好下面这份表，我们会认真看。审核需要一些时间，通过后会发邮件通知你。', '填好下面这份表，我们会认真看。审核需要一些时间，通过后会发邮件通知你。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_name_label', '代理中心', '你的姓名 / 称呼', '你的姓名 / 称呼') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_name_placeholder', '代理中心', '怎么称呼你比较方便', '怎么称呼你比较方便') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_email_label', '代理中心', '联系邮箱', '联系邮箱') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_contact_label', '代理中心', '其他联系方式（选填）', '其他联系方式（选填）') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_contact_placeholder', '代理中心', '微信 / QQ 等，方便我们联系你', '微信 / QQ 等，方便我们联系你') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_channel_label', '代理中心', '推广渠道 / 说明', '推广渠道 / 说明') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_channel_placeholder', '代理中心', '简单说说你打算在哪里、怎么推广，例如社群、朋友圈、短视频等', '简单说说你打算在哪里、怎么推广，例如社群、朋友圈、短视频等') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_agreement', '代理中心', '我已了解：审核通过后会获得专属链接和代理密钥；分成按已支付订单计算，每周结算一次；链接关闭后不再产生新的归因订单。', '我已了解：审核通过后会获得专属链接和代理密钥；分成按已支付订单计算，每周结算一次；链接关闭后不再产生新的归因订单。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_agreement_required', '代理中心', '请先看完上面的说明，勾选后再提交申请。', '请先看完上面的说明，勾选后再提交申请。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_submit', '代理中心', '提交申请', '提交申请') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_success', '代理中心', '申请已提交，我们会认真审核。审核需要一些时间，通过后会发邮件通知你，请留意邮箱，不用重复提交。', '申请已提交，我们会认真审核。审核需要一些时间，通过后会发邮件通知你，请留意邮箱，不用重复提交。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_duplicate', '代理中心', '这个邮箱已经有一份正在审核的申请了，请先等审核结果，不用重复提交。审核结果会发邮件通知你。', '这个邮箱已经有一份正在审核的申请了，请先等审核结果，不用重复提交。审核结果会发邮件通知你。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.apply_failed', '代理中心', '提交没有成功，请把必填的内容填完整后再试一次。', '提交没有成功，请把必填的内容填完整后再试一次。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_title', '代理中心', '代理后台', '代理后台') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_desc', '代理中心', '输入你的代理密钥，就能看到只属于你的链接、订单和结算。密钥只在你拿到的时候出现一次，请自己保存好。', '输入你的代理密钥，就能看到只属于你的链接、订单和结算。密钥只在你拿到的时候出现一次，请自己保存好。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_key_label', '代理中心', '代理密钥', '代理密钥') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_key_placeholder', '代理中心', '输入你的代理密钥', '输入你的代理密钥') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_login', '代理中心', '进入代理后台', '进入代理后台') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_error', '代理中心', '密钥不正确，请核对后再试。', '密钥不正确，请核对后再试。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_rate_limited', '代理中心', '尝试次数有点多，请稍等一会儿再试。', '尝试次数有点多，请稍等一会儿再试。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_logout', '代理中心', '退出代理后台', '退出代理后台') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_link_label', '代理中心', '你的专属链接', '你的专属链接') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_copy', '代理中心', '复制链接', '复制链接') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_copied', '代理中心', '已复制', '已复制') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_link_open', '代理中心', '链接已开启', '链接已开启') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_link_closed', '代理中心', '链接已关闭（暂停新的归因）', '链接已关闭（暂停新的归因）') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_attribution', '代理中心', '归因时长', '归因时长') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_commission', '代理中心', '分成比例', '分成比例') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_clicks', '代理中心', '链接点击', '链接点击') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_stats_total', '代理中心', '累计订单', '累计订单') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_stats_paid', '代理中心', '已支付订单', '已支付订单') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_stats_commission', '代理中心', '佣金累计', '佣金累计') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_stats_pending', '代理中心', '待结算', '待结算') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_orders_title', '代理中心', '归因订单', '归因订单') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_orders_empty', '代理中心', '暂时还没有归因订单。把专属链接分享出去，有人通过你的链接下单，这里就会出现。', '暂时还没有归因订单。把专属链接分享出去，有人通过你的链接下单，这里就会出现。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_settlements_title', '代理中心', '每周结算', '每周结算') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.portal_settlements_empty', '代理中心', '暂时还没有结算记录。每周结算后会出现在这里。', '暂时还没有结算记录。每周结算后会出现在这里。') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.permanent', '代理中心', '永久', '永久') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('agent.days_suffix', '代理中心', '天', '天') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `email_templates` (`key`, `name`, `subject`, `body`, `version`, `updated_at`) VALUES ('agent_application_approved', '代理申请通过通知', '你的代理申请已通过', '你好 {{agent_name}}，你的代理申请已通过。你的专属链接是 {{link}}（归因码 {{ref_code}}），分成比例 {{commission_percent}}，归因时长 {{attribution_label}}。你的代理密钥会由我们单独交给你，请保存好，不要发给别人。之后你可以在网站「我的 → 代理中心 → 代理后台」输入密钥查看订单和结算。', 1, 1791600000000) ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `email_templates` (`key`, `name`, `subject`, `body`, `version`, `updated_at`) VALUES ('agent_application_rejected', '代理申请未通过通知', '关于你的代理申请', '你好 {{agent_name}}，很抱歉，你的代理申请这次没有通过。原因：{{reason}}。如果你想补充说明，可以回复本邮件以外的联系方式与我们沟通。本邮件由系统自动发送，请勿直接回复。', 1, 1791600000000) ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `email_scenarios` (`event_key`, `event_label`, `template_key`, `instance_key`, `enabled`) VALUES ('agent_application_approved', '代理申请通过', 'agent_application_approved', 'email-mock-main', 1) ON CONFLICT(`event_key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `email_scenarios` (`event_key`, `event_label`, `template_key`, `instance_key`, `enabled`) VALUES ('agent_application_rejected', '代理申请未通过', 'agent_application_rejected', 'email-mock-main', 1) ON CONFLICT(`event_key`) DO NOTHING;
