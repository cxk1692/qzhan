-- 2026-10-29 代理自有域名自助绑定（Cloudflare for SaaS，清单 docs/plans/agent-domains.md，starry「开发吧」）。
-- agent_domains：每个代理域名一行。hostname 精确、小写，不去 www（www.x.com 和 x.com 是两行，查找时仍当同一家店）。
--   status：pending_dns（等代理加 DNS）/ verifying（Cloudflare 在验证、出证书）/ active / failed / disabled / removed
--   mode：saas（CNAME 到 edge，经 Cloudflare）/ legacy_a（旧方式：A 记录直连服务器）
--   source：agent / admin / migrated
--   ownership_json / validation_json：Cloudflare 原样返回的验证记录（预验证路由按它回答）
--   last_error：给人看的中文原因
--   migrate_notified_at：老代理迁移时「请把 A 记录改成 CNAME」的邮件发出时间
-- 一个 hostname 在 removed 以外的所有行里唯一。
CREATE TABLE IF NOT EXISTS `agent_domains` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `agent_id` integer NOT NULL,
  `hostname` text NOT NULL,
  `status` text NOT NULL DEFAULT 'pending_dns',
  `mode` text NOT NULL DEFAULT 'saas',
  `cf_hostname_id` text NOT NULL DEFAULT '',
  `cf_status` text NOT NULL DEFAULT '',
  `ssl_status` text NOT NULL DEFAULT '',
  `ownership_json` text NOT NULL DEFAULT '',
  `validation_json` text NOT NULL DEFAULT '',
  `turnstile_sitekey` text NOT NULL DEFAULT '',
  `last_check_at` integer,
  `last_error` text NOT NULL DEFAULT '',
  `source` text NOT NULL DEFAULT 'agent',
  `created_at` integer NOT NULL DEFAULT 0,
  `activated_at` integer,
  `disabled_at` integer,
  `disabled_by` text NOT NULL DEFAULT '',
  `migrate_notified_at` integer,
  `alerted_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `agent_domains_host_live` ON `agent_domains` (`hostname`) WHERE `status` != 'removed';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `agent_domains_agent` ON `agent_domains` (`agent_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `agent_domains_status` ON `agent_domains` (`status`);
--> statement-breakpoint
-- 现有 agents.custom_domain（逗号分隔，已是小写、不带 www）拆进来：active / legacy_a / migrated。
INSERT OR IGNORE INTO `agent_domains` (`agent_id`, `hostname`, `status`, `mode`, `source`, `created_at`, `activated_at`)
WITH RECURSIVE parts(agent_id, item, rest) AS (
  SELECT id, '', lower(trim(custom_domain)) || ',' FROM agents WHERE trim(custom_domain) != ''
  UNION ALL
  SELECT agent_id, trim(substr(rest, 1, instr(rest, ',') - 1)), substr(rest, instr(rest, ',') + 1) FROM parts WHERE rest != ''
)
SELECT agent_id, item, 'active', 'legacy_a', 'migrated', strftime('%s', 'now') * 1000, strftime('%s', 'now') * 1000
FROM parts WHERE item != '';
--> statement-breakpoint
-- 设置默认值（代码里 getSetting 也用同样的默认）。总开关默认关；钥匙类不在这里。
INSERT OR IGNORE INTO settings (key, value) VALUES ('agent_domain_selfserve_enabled', '0');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('agent_domain_max_per_agent', '3');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('cf_saas_cname_target', 'edge.aiqq.io');
--> statement-breakpoint
-- 代理邮件（黑金模板 A）：域名生效、没成功、被停用、老域名请改 CNAME。
INSERT OR IGNORE INTO email_templates (key, name, subject, body, preheader, chip, title, button_label, notice, updated_at)
VALUES ('agent_domain_active', '代理域名已生效',
  '你的域名 {{hostname}} 已生效',
  '{{agent_name}}，你好。你绑定的域名 {{hostname}} 已经通过验证，证书也已签好，现在顾客打开它就是你的店铺。',
  '域名已生效，顾客可以直接打开', '已生效', '域名已生效', '打开代理后台', '', 0),
('agent_domain_failed', '代理域名没有生效',
  '你的域名 {{hostname}} 没有生效',
  '{{agent_name}}，你好。你绑定的域名 {{hostname}} 72 小时内没有通过验证，已停止检查。原因：{{reason}}。请按代理后台「品牌设置 › 我的域名」里的记录改好 DNS，再点「重新检查」。',
  '域名没有通过验证', '需要你处理', '域名没有生效', '打开代理后台', '', 0),
('agent_domain_disabled', '代理域名已停用',
  '你的域名 {{hostname}} 已停用',
  '{{agent_name}}，你好。你的域名 {{hostname}} 已被平台停用，顾客暂时打不开。原因：{{reason}}。有疑问请联系平台运营。',
  '域名已停用', '提醒', '域名已停用', '打开代理后台', '', 0),
('agent_domain_migrate', '代理域名：请改成 CNAME',
  '请把 {{hostname}} 的 DNS 改成 CNAME',
  '{{agent_name}}，你好。为了让你的店更稳定、更安全，我们已经为 {{hostname}} 在新线路上准备好了证书。请在 {{deadline}} 前到你的 DNS 服务商，把 {{hostname}} 现在的 A 记录（192.0.2.10）删掉，改成一条 CNAME 记录，内容填 {{target}}，代理状态选「仅 DNS」（灰色云朵）。改之前和改的过程中店铺都能正常打开。',
  '把 A 记录改成 CNAME，几分钟就好', '需要你处理', '请把域名改成 CNAME', '打开代理后台', '', 0);
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
SELECT k, l, k, COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-smtp-main-2'), 1
FROM (SELECT 'agent_domain_active' k, '代理域名已生效' l UNION ALL SELECT 'agent_domain_failed', '代理域名没有生效'
      UNION ALL SELECT 'agent_domain_disabled', '代理域名已停用' UNION ALL SELECT 'agent_domain_migrate', '代理域名：请改成 CNAME');
