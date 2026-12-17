-- 0051: gpt_subscriptions 表（GPT 代充订单）。
-- session_json 经 AES-256-GCM 加密存 session_json_enc，明文永不入库。
-- 幂等：CREATE TABLE / CREATE INDEX 均用 IF NOT EXISTS。
CREATE TABLE IF NOT EXISTS gpt_subscriptions (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  lookup_secret_hash TEXT NOT NULL DEFAULT '',
  plan_type TEXT NOT NULL,
  plan_name TEXT NOT NULL DEFAULT '',
  payment_region TEXT,
  session_json_enc TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '已提交',
  payment_status TEXT NOT NULL DEFAULT '待核验',
  fulfillment_status TEXT NOT NULL DEFAULT '排队',
  task_no TEXT,
  client_order_no TEXT UNIQUE,
  card_id_used INTEGER,
  upstream_status TEXT,
  subscription_succeeded INTEGER,
  captcha_stage TEXT,
  error_code TEXT,
  error_message TEXT,
  service_fee TEXT NOT NULL DEFAULT '0',
  idempotency_key TEXT NOT NULL UNIQUE,
  due_yuan TEXT NOT NULL DEFAULT '0',
  usdt_amount TEXT,
  payment_method TEXT NOT NULL DEFAULT '',
  payment_name TEXT NOT NULL DEFAULT '',
  payment_proof TEXT,
  email_status TEXT NOT NULL DEFAULT '待发',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  paid_at INTEGER,
  delivered_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_gpt_subscriptions_status ON gpt_subscriptions(status, fulfillment_status);
CREATE INDEX IF NOT EXISTS idx_gpt_subscriptions_task_no ON gpt_subscriptions(task_no);
