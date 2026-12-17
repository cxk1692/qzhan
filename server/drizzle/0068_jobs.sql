-- 定时任务（独立进程 jobs.ts）的配置与运行记录。
-- jobs：每个任务一行，管理后台可查看状态、开关、改频率、手动触发。
-- job_runs：每次运行一行，保留最近记录供后台查看。
CREATE TABLE IF NOT EXISTS `jobs` (
	`key` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL DEFAULT '',
	`enabled` integer NOT NULL DEFAULT 1,
	`interval_sec` integer NOT NULL DEFAULT 600,
	`schedule` text NOT NULL DEFAULT '',
	`run_requested` integer NOT NULL DEFAULT 0,
	`last_started_at` integer,
	`last_finished_at` integer,
	`last_status` text NOT NULL DEFAULT '',
	`last_summary` text NOT NULL DEFAULT '',
	`consecutive_failures` integer NOT NULL DEFAULT 0,
	`updated_at` integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `job_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_key` text NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`status` text NOT NULL DEFAULT 'running',
	`summary` text NOT NULL DEFAULT '',
	`detail_json` text NOT NULL DEFAULT '{}'
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `job_runs_key_started_idx` ON `job_runs` (`job_key`, `started_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `job_state` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL DEFAULT '{}'
);
