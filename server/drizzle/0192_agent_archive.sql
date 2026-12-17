-- 归档 = 状态改成 disabled（和冻结一样：不能登录，专属链接不认），订单、佣金、结算单、链接记录一条都不删。
-- archived_at：归档时间（NULL = 没归档）；archived_prev_status：归档前的状态，恢复时改回去。
ALTER TABLE `agents` ADD COLUMN `archived_at` integer;
--> statement-breakpoint
ALTER TABLE `agents` ADD COLUMN `archived_prev_status` text NOT NULL DEFAULT '';
