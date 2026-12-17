-- 2026-10-28 GPT 自动代充：OrbitCard 补全（清单 docs/plans/orbitcard/笔记本开发清单.md）。
-- gpt_card_pool：GPT 代充用的卡（替代 settings.gpt_subscription_card_ids，旧设置并行留一周不删）。
--   只存平台卡 ID 和后 4 位，永远不存完整卡号。status：opening（开卡中）/ active / retiring（等删卡）/ retired。
-- gpt_card_declines：卡被拒记录（60 分钟内 3 张不同的卡被拒 → 整条线暂停）。
-- gpt_auto_orders：每个 GPT 自动代充订单的提交身份（第几次、client_order_no、幂等键、卡、地区）和排队状态。
--   不存 session、不存验证链接（只存验证轮次 id，用来判断是不是新的一轮）。
-- gpt_region_results：每单结果（套餐、地区、支付金额快照、卡上真实清算金额），用来按实测价格选地区。
-- gpt_upstream_ledger：上游流水，整数微美元（1 美元 = 1000000），钱出商户账户为负，退回为正。
-- specs.gpt_expect_usd / gpt_max_usd：按套餐的预计扣款和价格上限（空 = 用代码里的默认）。
CREATE TABLE IF NOT EXISTS `gpt_card_pool` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `provider_card_id` integer,
  `last4` text NOT NULL DEFAULT '',
  `status` text NOT NULL DEFAULT 'active',
  `consecutive_declines` integer NOT NULL DEFAULT 0,
  `success_count` integer NOT NULL DEFAULT 0,
  `decline_count` integer NOT NULL DEFAULT 0,
  `last_used_at` integer,
  `retired_reason` text NOT NULL DEFAULT '',
  `open_idem_key` text,
  `open_order_no` text NOT NULL DEFAULT '',
  `open_fee_micros` integer NOT NULL DEFAULT 0,
  `refunded_micros` integer NOT NULL DEFAULT 0,
  `balance_micros` integer,
  `expires_on` text NOT NULL DEFAULT '',
  `retire_started_at` integer,
  `retired_at` integer,
  `created_at` integer NOT NULL DEFAULT 0,
  `updated_at` integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `gpt_card_pool_card` ON `gpt_card_pool` (`provider_card_id`) WHERE `provider_card_id` IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `gpt_card_pool_open_key` ON `gpt_card_pool` (`open_idem_key`) WHERE `open_idem_key` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `gpt_card_declines` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `provider_card_id` integer NOT NULL,
  `order_id` text NOT NULL DEFAULT '',
  `source` text NOT NULL DEFAULT '',
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `gpt_card_declines_once` ON `gpt_card_declines` (`provider_card_id`, `order_id`, `source`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `gpt_auto_orders` (
  `order_id` text PRIMARY KEY NOT NULL,
  `step_id` text NOT NULL,
  `plan_type` text NOT NULL DEFAULT '',
  `state` text NOT NULL DEFAULT 'new',
  `queue_reason` text NOT NULL DEFAULT '',
  `queued_at` integer,
  `attempt` integer NOT NULL DEFAULT 1,
  `client_order_no` text NOT NULL DEFAULT '',
  `idem_key` text NOT NULL DEFAULT '',
  `card_id` integer,
  `region` text NOT NULL DEFAULT '',
  `region_set` integer NOT NULL DEFAULT 0,
  `expected_micros` integer NOT NULL DEFAULT 0,
  `cards_tried` text NOT NULL DEFAULT '[]',
  `task_no` text NOT NULL DEFAULT '',
  `submitted_at` integer,
  `captcha_id` text NOT NULL DEFAULT '',
  `result` text NOT NULL DEFAULT '',
  `subscription_cancelled` text NOT NULL DEFAULT '',
  `fee_status` text NOT NULL DEFAULT '',
  `note` text NOT NULL DEFAULT '',
  `created_at` integer NOT NULL DEFAULT 0,
  `updated_at` integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `gpt_region_results` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `order_id` text NOT NULL,
  `attempt` integer NOT NULL DEFAULT 1,
  `plan_type` text NOT NULL,
  `region` text NOT NULL DEFAULT '',
  `outcome` text NOT NULL,
  `payment_amount_micros` integer,
  `payment_currency` text NOT NULL DEFAULT '',
  `settled_micros` integer,
  `card_id` integer,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `gpt_region_results_once` ON `gpt_region_results` (`order_id`, `attempt`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `gpt_upstream_ledger` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `kind` text NOT NULL,
  `amount_micros` integer NOT NULL,
  `fee_micros` integer NOT NULL DEFAULT 0,
  `card_id` integer,
  `order_id` text NOT NULL DEFAULT '',
  `upstream_order_no` text NOT NULL DEFAULT '',
  `idem_key` text NOT NULL,
  `note` text NOT NULL DEFAULT '',
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `gpt_upstream_ledger_once` ON `gpt_upstream_ledger` (`idem_key`);
--> statement-breakpoint
ALTER TABLE `specs` ADD COLUMN `gpt_expect_usd` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `specs` ADD COLUMN `gpt_max_usd` text NOT NULL DEFAULT '';
--> statement-breakpoint
-- 验证链接不落地（清单「先修的 4 个问题」第 4 条）：清掉以前存下的链接。
UPDATE `gpt_subscriptions` SET `captcha_url_enc` = NULL WHERE `captcha_url_enc` IS NOT NULL;
--> statement-breakpoint
UPDATE `fulfillment_steps` SET `result_json` = json_remove(`result_json`, '$.captchaUrl') WHERE json_valid(`result_json`) AND json_type(`result_json`, '$.captchaUrl') IS NOT NULL;
--> statement-breakpoint
UPDATE `fulfillment_attempts` SET `detail_json` = json_remove(`detail_json`, '$.captchaUrl') WHERE json_valid(`detail_json`) AND json_type(`detail_json`, '$.captchaUrl') IS NOT NULL;
--> statement-breakpoint
-- 设置（默认值；代码里 getSetting 也用同样的默认）。总开关默认关。
INSERT OR IGNORE INTO settings (key, value) VALUES ('gpt_auto_enabled', '0');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('gpt_daily_cap', '20');
--> statement-breakpoint
-- Session 失效（OrbitCard 59004 / 上游 40027）：请顾客重新登录 ChatGPT，把新的 session 贴到订单页。
INSERT OR IGNORE INTO email_templates (key, name, subject, body, preheader, chip, title, button_label, notice, subject_en, preheader_en, chip_en, title_en, body_en, button_label_en, notice_en, updated_at)
VALUES ('gpt_session_invalid', 'GPT 代充：请重新贴 session',
  '请重新提交 ChatGPT session · 订单 {{order_id}}',
  '为 {{account}} 办理 {{plan_name}} 时，你提交的 ChatGPT session 已经失效。请重新登录 chatgpt.com，打开 chatgpt.com/api/auth/session，把页面上的全部内容复制，回到网站「查订单」里重新粘贴。提交后我们会继续办理，不需要重新付款。',
  '重新登录 ChatGPT 后把新的 session 贴回订单页', '需要你配合', 'session 已失效，请重新提交', '去重新提交', '',
  'Please resubmit your ChatGPT session · Order {{order_id}}', 'Log in to ChatGPT again and paste the new session on the order page', 'Action needed', 'Your session has expired',
  'The ChatGPT session you gave for {{plan_name}} ({{account}}) has expired. Log in to chatgpt.com again, open chatgpt.com/api/auth/session, copy everything on the page and paste it on the order page (Track order). We will carry on; there is nothing more to pay.',
  'Resubmit session', '', 0);
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
SELECT 'gpt_session_invalid', 'GPT 代充：session 失效，请顾客重贴', 'gpt_session_invalid', COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-smtp-main-2'), 1;
