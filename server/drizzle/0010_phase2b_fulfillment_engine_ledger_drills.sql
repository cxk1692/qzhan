CREATE TABLE fulfillment_attempts (
  id TEXT PRIMARY KEY,
  step_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  external_id TEXT,
  trigger TEXT NOT NULL DEFAULT 'execute',
  outcome TEXT NOT NULL DEFAULT 'pending',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE inventory_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spec_id INTEGER NOT NULL,
  order_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '',
  delta INTEGER NOT NULL DEFAULT 0,
  before_qty INTEGER,
  after_qty INTEGER,
  credential_ref TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE voucher_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pool_name TEXT NOT NULL DEFAULT '',
  spec_id INTEGER,
  code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'available',
  order_id TEXT NOT NULL DEFAULT '',
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX voucher_codes_code_unique ON voucher_codes (code);
--> statement-breakpoint
CREATE TABLE compensation_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  created_tasks INTEGER NOT NULL DEFAULT 0,
  fixed_emails INTEGER NOT NULL DEFAULT 0,
  marked_unknown INTEGER NOT NULL DEFAULT 0,
  scanned_paid INTEGER NOT NULL DEFAULT 0,
  scanned_delivered INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE drill_reports (
  id TEXT PRIMARY KEY,
  scenario_key TEXT NOT NULL,
  name TEXT NOT NULL,
  expected TEXT NOT NULL DEFAULT '',
  actual TEXT NOT NULL DEFAULT '',
  passed INTEGER NOT NULL DEFAULT 0,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
ALTER TABLE fulfillment_steps ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE fulfillment_steps ADD COLUMN last_error TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE fulfillment_steps ADD COLUMN success_criteria TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payment_proofs ADD COLUMN facet_network TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payment_proofs ADD COLUMN facet_address TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payment_proofs ADD COLUMN facet_amount TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payment_proofs ADD COLUMN facet_confirmations TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payment_proofs ADD COLUMN verify_note TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
INSERT INTO voucher_codes (pool_name, spec_id, code, status, created_at) VALUES ('demo-pool', 1, 'VC-DEMO-1001', 'available', 1791600000000);
--> statement-breakpoint
INSERT INTO voucher_codes (pool_name, spec_id, code, status, created_at) VALUES ('demo-pool', 1, 'VC-DEMO-1002', 'available', 1791600000000);
--> statement-breakpoint
INSERT INTO voucher_codes (pool_name, spec_id, code, status, created_at) VALUES ('demo-pool', 1, 'VC-DEMO-1003', 'available', 1791600000000);
--> statement-breakpoint
INSERT INTO voucher_codes (pool_name, spec_id, code, status, created_at) VALUES ('demo-pool', 1, 'VC-DEMO-1004', 'available', 1791600000000);
--> statement-breakpoint
INSERT INTO voucher_codes (pool_name, spec_id, code, status, created_at) VALUES ('demo-pool', 1, 'VC-DEMO-1005', 'available', 1791600000000);
