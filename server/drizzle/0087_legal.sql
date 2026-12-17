-- 文书正文随代码发布（web/public/legal/*.md），后台先只读；第二步再做可编辑和版本表。
ALTER TABLE `orders` ADD COLUMN `legal_agreed_at` integer;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `legal_versions` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `legal_ip` text NOT NULL DEFAULT '';
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('company_legal_name', 'STARRY AI AGENT LLC'),
  ('company_address', '5830 E 2nd St, Ste 7000, Casper, Wyoming 82609, USA'),
  ('support_email', 'support@aiqq.io'),
  ('privacy_email', 'support@aiqq.io'),
  ('support_hours', '北京时间 14:00-02:00'),
  ('copyright_year', '2026'),
  ('legal_effective_date', '2026-10-24'),
  ('legal_consent_required', '1');
