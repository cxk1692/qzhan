-- 地基 A (2026-10-25, docs/refactor/phase5-foundation.md)
-- 1. runtime state is not a setting: copy it to job_state (the settings rows stay, read-only legacy)
INSERT OR IGNORE INTO job_state (key, value)
  SELECT key, value FROM settings WHERE key IN ('superwatchdog_breaker_tripped', 'superwatchdog_breaker_reason', 'superwatchdog_consecutive_anomalies', 'superwatchdog_retried', 'gpt_plans_migrated');
--> statement-breakpoint
-- 2. domain events (paid / deliverable / delivered / refunded / cancelled / cooling_off_ended), append-only
CREATE TABLE IF NOT EXISTS domain_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event TEXT NOT NULL,
  ref_kind TEXT NOT NULL DEFAULT '',
  ref_id TEXT NOT NULL DEFAULT '',
  payment_id TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS domain_events_ref ON domain_events (ref_kind, ref_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS domain_events_event ON domain_events (event, created_at);
--> statement-breakpoint
-- 3. accounts and identities: one person, one account, several identities (agent / wholesaler / promoter)
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_norm TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS accounts_email ON accounts (email_norm) WHERE email_norm != '';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS account_identities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  kind TEXT NOT NULL,            -- agent / wholesaler / promoter
  ref_id TEXT NOT NULL,          -- agents.id / wholesalers.id / promoters.id
  status TEXT NOT NULL DEFAULT 'active',  -- active / ended
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS account_identities_ref ON account_identities (kind, ref_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS account_identities_account ON account_identities (account_id);
--> statement-breakpoint
-- backfill: every agent and wholesaler gets an account; the same email = the same account
INSERT OR IGNORE INTO accounts (email_norm, created_at)
  SELECT DISTINCT lower(trim(email)), strftime('%s','now') * 1000 FROM agents WHERE trim(email) != '';
--> statement-breakpoint
INSERT OR IGNORE INTO accounts (email_norm, created_at)
  SELECT DISTINCT lower(trim(contact)), strftime('%s','now') * 1000 FROM wholesalers WHERE trim(contact) LIKE '%@%';
--> statement-breakpoint
INSERT OR IGNORE INTO account_identities (account_id, kind, ref_id, status, created_at)
  SELECT a.id, 'agent', CAST(g.id AS TEXT), 'active', strftime('%s','now') * 1000 FROM agents g JOIN accounts a ON a.email_norm = lower(trim(g.email)) WHERE trim(g.email) != '';
--> statement-breakpoint
INSERT OR IGNORE INTO account_identities (account_id, kind, ref_id, status, created_at)
  SELECT a.id, 'wholesaler', CAST(w.id AS TEXT), 'active', strftime('%s','now') * 1000 FROM wholesalers w JOIN accounts a ON a.email_norm = lower(trim(w.contact)) WHERE trim(w.contact) LIKE '%@%';
--> statement-breakpoint
-- 4. the breaker's own TOTP (separate seed, sealed) + 10 one-time backup codes (sha256)
CREATE TABLE IF NOT EXISTS breaker_totp (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  secret_enc TEXT NOT NULL DEFAULT '',
  pending_enc TEXT NOT NULL DEFAULT '',
  bound_at INTEGER,
  last_step INTEGER NOT NULL DEFAULT 0,
  backup_hashes TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
-- 5. site ownership: the site a sub-order was placed on and who collects its money, written once at creation
ALTER TABLE orders ADD COLUMN site_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE orders ADD COLUMN collector TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE card_applications ADD COLUMN site_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE card_applications ADD COLUMN collector TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE card_recharges ADD COLUMN site_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE card_recharges ADD COLUMN collector TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE gpt_subscriptions ADD COLUMN site_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE gpt_subscriptions ADD COLUMN collector TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
-- backfill: an order with an agent was sold on that agent's site (link or domain); the platform collected every payment so far
UPDATE orders SET site_id = CASE WHEN agent_id IS NOT NULL THEN 'agent:' || agent_id ELSE 'main' END, collector = 'platform' WHERE site_id = '';
--> statement-breakpoint
UPDATE card_applications SET site_id = CASE WHEN agent_id IS NOT NULL THEN 'agent:' || agent_id ELSE 'main' END, collector = 'platform' WHERE site_id = '';
--> statement-breakpoint
UPDATE card_recharges SET site_id = CASE WHEN agent_id IS NOT NULL THEN 'agent:' || agent_id ELSE 'main' END, collector = 'platform' WHERE site_id = '';
--> statement-breakpoint
UPDATE gpt_subscriptions SET site_id = CASE WHEN agent_id IS NOT NULL THEN 'agent:' || agent_id ELSE 'main' END, collector = 'platform' WHERE site_id = '';
