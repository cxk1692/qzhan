CREATE TABLE `deployment_checks` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `check_key` text NOT NULL,
  `group_key` text NOT NULL DEFAULT '',
  `status` text NOT NULL DEFAULT 'todo',
  `note` text NOT NULL DEFAULT '',
  `checked_by` text NOT NULL DEFAULT '',
  `checked_at` integer,
  `created_at` integer NOT NULL DEFAULT 0,
  `updated_at` integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE UNIQUE INDEX `deployment_checks_key` ON `deployment_checks` (`check_key`);
--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`) VALUES ('deployment_env', 'prerelease') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`) VALUES ('deployment_domain', 'v2.stargpt.org') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`) VALUES ('production_domain', 'ai.stargpt.org') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`) VALUES ('deployment_phase', 'prerelease_verification') ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`) VALUES ('deployment_isolation_confirmed', '0') ON CONFLICT(`key`) DO NOTHING;
