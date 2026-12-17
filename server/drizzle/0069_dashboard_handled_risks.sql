-- 首页风险提醒"已处理"记录（前端 adminHandleDashboardRisk，2026-10-20 补回）
CREATE TABLE IF NOT EXISTS `dashboard_handled_risks` (
	`risk_key` text PRIMARY KEY NOT NULL,
	`source_type` text DEFAULT '' NOT NULL,
	`source_id` text DEFAULT '' NOT NULL,
	`handled_at` integer NOT NULL,
	`handled_by` text DEFAULT '' NOT NULL
);
