-- 2026-10-26 L3 熔断（docs/plans/熔断-开发清单.md, change log docs/refactor/phase5-breaker.md）.
-- The site-wide level lives in the BREAKER file (地基 A, core/site_gate.ts); these tables hold the rest.
--
-- 1. local breakers: one row per tripped scope (a spec, a payment instance, a coupon, an agent, a
--    wholesaler, a feature, a person, a login, an admin key). Open while released_at IS NULL (and,
--    for the few time-boxed locks, before expires_at). Released only by the owner.
CREATE TABLE IF NOT EXISTS circuit_breakers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope_type TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT 'stop',
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  rule_key TEXT NOT NULL DEFAULT '',
  tripped_at INTEGER NOT NULL,
  tripped_by TEXT NOT NULL DEFAULT '',
  expires_at INTEGER,
  released_at INTEGER,
  released_by TEXT NOT NULL DEFAULT '',
  release_note TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_circuit_breakers_open ON circuit_breakers (released_at, scope_type, scope_id);
--> statement-breakpoint
-- 2. one row per site-wide breaker episode (level 0 → ≥1 → back to 0): what the recovery report covers
CREATE TABLE IF NOT EXISTS breaker_episodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  start_level INTEGER NOT NULL,
  max_level INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  started_by TEXT NOT NULL DEFAULT '',
  via TEXT NOT NULL DEFAULT '',
  ended_at INTEGER,
  ended_by TEXT NOT NULL DEFAULT '',
  recon_json TEXT NOT NULL DEFAULT '',
  recon_at INTEGER,
  checklist_json TEXT NOT NULL DEFAULT '[]'
);
--> statement-breakpoint
-- 3. the rule engine (风控第 3 阶段 + 自动熔断 B1/B2): one row per rule, thresholds editable in the admin.
--    Rows are created by the code (core/breaker_rules.ts RULE_DEFS, INSERT OR IGNORE): a new line adds a rule there.
CREATE TABLE IF NOT EXISTS breaker_rules (
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'breaker',
  title TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  mode TEXT NOT NULL DEFAULT 'log',
  alert_threshold REAL NOT NULL DEFAULT 0,
  action_threshold REAL NOT NULL DEFAULT 0,
  window_sec INTEGER NOT NULL DEFAULT 3600,
  action TEXT NOT NULL DEFAULT 'alert',
  cancel_window_sec INTEGER NOT NULL DEFAULT 0,
  floor REAL NOT NULL DEFAULT 0,
  multiplier REAL NOT NULL DEFAULT 0,
  min_count INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
-- every time a rule reached a threshold: logged (log mode), alerted, pending (cancel window), executed, cancelled
CREATE TABLE IF NOT EXISTS breaker_rule_hits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_key TEXT NOT NULL,
  mode TEXT NOT NULL,
  stage TEXT NOT NULL,
  scope_type TEXT NOT NULL DEFAULT '',
  scope_id TEXT NOT NULL DEFAULT '',
  value REAL NOT NULL DEFAULT 0,
  threshold REAL NOT NULL DEFAULT 0,
  detail_json TEXT NOT NULL DEFAULT '{}',
  outcome TEXT NOT NULL DEFAULT 'logged',
  execute_at INTEGER,
  decided_at INTEGER,
  decided_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_breaker_rule_hits_rule ON breaker_rule_hits (rule_key, scope_type, scope_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_breaker_rule_hits_pending ON breaker_rule_hits (outcome, execute_at);
--> statement-breakpoint
-- the highest value a rule measured each day (门槛 = max(固定下限, 过去 7 天同类最高值 × 倍数))
CREATE TABLE IF NOT EXISTS breaker_rule_stats (
  rule_key TEXT NOT NULL,
  day TEXT NOT NULL,
  max_value REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (rule_key, day)
);
--> statement-breakpoint
-- small counters the rules read that no other table keeps (bad callbacks, 5xx answers, failed logins, admin money actions)
CREATE TABLE IF NOT EXISTS breaker_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  scope_id TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  value REAL NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_breaker_signals_kind ON breaker_signals (kind, created_at);
--> statement-breakpoint
-- 4. switches (all off) and the release pace of the paused-delivery queue
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('breaker_manual_enabled', '0'),
  ('breaker_auto_enabled', '0'),
  ('breaker_release_per_min', '10');
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES
  ('breaker.notice', '熔断', '系统临时维护，暂停下单。已付款的订单不受影响，恢复后自动发货并邮件通知。', '系统临时维护，暂停下单。已付款的订单不受影响，恢复后自动发货并邮件通知。'),
  ('breaker.agent_notice', '熔断', '平台临时维护', '平台临时维护')
ON CONFLICT(key) DO NOTHING;
