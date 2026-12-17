-- 经营日报（后台重整第 3 步，2026-11-02）：托管店每天早上 9 点（店铺时区）发给店主，像私人银行对账单：
-- 昨天的营收、单数、顾客、要处理的事、里程碑。不写卡密、顾客邮箱和订单细节。店主可以在「店铺 › 邮件」关掉。
INSERT OR IGNORE INTO email_templates (key, name, subject, body, preheader, chip, title, button_label, notice, updated_at)
VALUES ('owner_daily_brief', '经营日报（发给店主）',
  '{{brand}} 经营日报 {{day}}：营收 ¥{{revenue}}',
  '早上好。这是你的店铺昨天（{{day}}）的经营情况。',
  '{{orders}} 笔订单 · {{customers}} 位顾客 · {{todo_count}} 件事要处理', '经营日报', '昨天（{{day}}）', '打开后台', '', 0);
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
SELECT 'owner_daily_brief', '经营日报（发给店主）', 'owner_daily_brief', COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-smtp-main-2'), 1;
