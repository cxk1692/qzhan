-- 补货任务：执行次数与最后一次失败原因（processRestockTasks 回写）
ALTER TABLE restock_tasks ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE restock_tasks ADD COLUMN last_error TEXT NOT NULL DEFAULT '';
