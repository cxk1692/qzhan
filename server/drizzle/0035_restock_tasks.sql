-- 自动补货任务队列表：pool 扣码后余量低于阈值时登记一条 pending 记录，
-- 后续 ProdSeller 采购模块轮询消费（调真 API 下单后回写状态），本表只负责登记。
CREATE TABLE IF NOT EXISTS restock_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spec_id INTEGER NOT NULL,
  pool_id INTEGER NOT NULL,
  product_id TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL DEFAULT 30,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL
);
