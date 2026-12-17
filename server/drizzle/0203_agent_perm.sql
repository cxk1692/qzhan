-- 代理后台权限和分级 (L2 第二段, docs/refactor/phase5-agent-perm.md).
-- Two switches, both off: agent_perm_enabled (the permission framework) and agent_tiers_enabled (tiers).
-- While off nothing an agent does today changes. Deposits live in the foundation's balance_ledger
-- (account_kind 'agent_deposit', bucket 'locked'): one deposit account, shared with agent self-collect.

-- each agent's tier and suspension (no row = basic, not suspended)
CREATE TABLE IF NOT EXISTS agent_perm_state (
  agent_id INTEGER PRIMARY KEY,
  tier TEXT NOT NULL DEFAULT 'basic',
  suspended INTEGER NOT NULL DEFAULT 0,
  suspend_reason TEXT NOT NULL DEFAULT '',
  suspended_at INTEGER,
  suspended_by TEXT NOT NULL DEFAULT '',
  handoff_opt_in INTEGER NOT NULL DEFAULT 0,
  deposit_short_since INTEGER,
  tier_changed_at INTEGER,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS agent_tier_permissions (
  tier TEXT NOT NULL,
  perm TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  daily_cap INTEGER NOT NULL DEFAULT 0,
  per_order_daily_cap INTEGER NOT NULL DEFAULT 0,
  amount_cap_fen INTEGER NOT NULL DEFAULT 0,
  daily_amount_cap_fen INTEGER NOT NULL DEFAULT 0,
  needs_approval INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tier, perm)
);
--> statement-breakpoint
-- one agent's exceptions (1 = allow, 0 = deny)
CREATE TABLE IF NOT EXISTS agent_perm_overrides (
  agent_id INTEGER NOT NULL,
  perm TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, perm)
);
--> statement-breakpoint
-- every agent action (append only): ok / denied / failed / violation
CREATE TABLE IF NOT EXISTS agent_op_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  perm TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  amount_fen INTEGER NOT NULL DEFAULT 0,
  detail_json TEXT NOT NULL DEFAULT '{}',
  ip TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_op_log_agent ON agent_op_log (agent_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_op_log_perm ON agent_op_log (agent_id, perm, result, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_op_log_result ON agent_op_log (result, id);
--> statement-breakpoint
-- the record keeps the check result and the last 4 of the ID number
CREATE TABLE IF NOT EXISTS agent_tier_applications (
  id TEXT PRIMARY KEY,
  agent_id INTEGER NOT NULL,
  to_tier TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  real_name TEXT NOT NULL DEFAULT '',
  id_last4 TEXT NOT NULL DEFAULT '',
  license_name TEXT NOT NULL DEFAULT '',
  license_no TEXT NOT NULL DEFAULT '',
  doc_files_json TEXT NOT NULL DEFAULT '[]',
  docs_deleted INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  reviewed_by TEXT NOT NULL DEFAULT '',
  reviewed_at INTEGER,
  review_note TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_tier_applications_agent ON agent_tier_applications (agent_id, status);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS agent_requests (
  id TEXT PRIMARY KEY,
  agent_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  order_kind TEXT NOT NULL DEFAULT 'order',
  order_id TEXT NOT NULL,
  amount_fen INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  decided_by TEXT NOT NULL DEFAULT '',
  decided_at INTEGER,
  decision_note TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_requests_status ON agent_requests (status, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_requests_agent ON agent_requests (agent_id, created_at);
--> statement-breakpoint
-- partner-tier direct re-sends: the cost is moved out of the locked deposit at once (to 'frozen'),
CREATE TABLE IF NOT EXISTS agent_resends (
  id TEXT PRIMARY KEY,
  agent_id INTEGER NOT NULL,
  order_id TEXT NOT NULL,
  amount_fen INTEGER NOT NULL,
  old_code_id INTEGER,
  new_code_id INTEGER,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_review',
  review_due_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  reviewed_by TEXT NOT NULL DEFAULT '',
  reviewed_at INTEGER,
  review_note TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_resends_status ON agent_resends (status, review_due_at);
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('agent_perm_enabled', '0');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('agent_tiers_enabled', '0');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('agent_tier_certified_deposit_fen', '100000');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('agent_tier_partner_deposit_fen', '500000');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('agent_perm_suspend_on_violation', '1');
--> statement-breakpoint
-- one email for agents about permissions (tier decisions, deposit reminders, re-send reviews, AI handoff)
INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at) VALUES ('agent_perm_notice', '代理权限和级别通知', '【{{brand}}】{{title}}', '{{summary}}', 1, 1792800000000) ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) SELECT 'agent_perm_notice', '代理权限和级别通知（级别审核、保证金、补发复核、AI 客服转人工）', 'agent_perm_notice', instance_key, 1 FROM email_scenarios WHERE event_key = 'order_delivered';
