-- 地基 B (2026-10-25, docs/refactor/phase5-foundation.md)
-- 1. payments: one row per payment, every channel; its sub-orders in payment_items
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL DEFAULT 'main',
  collector TEXT NOT NULL DEFAULT 'platform',
  channel TEXT NOT NULL DEFAULT '',
  method_key TEXT NOT NULL DEFAULT '',
  instance_key TEXT NOT NULL DEFAULT '',
  amount_fen INTEGER NOT NULL DEFAULT 0,
  usdt_micro INTEGER NOT NULL DEFAULT 0,
  paid_fen INTEGER,
  paid_usdt_micro INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending / paid / expired / cancelled
  expires_at INTEGER,
  proof TEXT NOT NULL DEFAULT '',
  paid_source TEXT NOT NULL DEFAULT '',
  paid_at INTEGER,
  cart_id TEXT,
  legacy_bundle_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS payments_status ON payments (status, expires_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS payment_items (
  payment_id TEXT NOT NULL,
  ref_kind TEXT NOT NULL,     -- order / card_application / card_recharge / gpt / wholesaler_order
  ref_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'item',  -- item / follower (a bundle's card application follows its order)
  amount_fen INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ref_kind, ref_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS payment_items_payment ON payment_items (payment_id);
--> statement-breakpoint
-- backfill: one payment per cart, per bundle, else per sub-order (facts from the sub-order rows)
INSERT OR IGNORE INTO payments (id, site_id, collector, channel, method_key, instance_key, amount_fen, usdt_micro, status, expires_at, proof, paid_source, paid_at, cart_id, legacy_bundle_id, created_at, updated_at)
  SELECT 'PAY-C-' || c.id, COALESCE(o.site_id, 'main'), COALESCE(NULLIF(o.collector, ''), 'platform'), o.payment_method, o.payment_method, o.payment_instance_key,
    CAST(ROUND(c.payable_yuan * 100) AS INTEGER), 0,
    CASE WHEN o.status IN ('已支付','已交付','已退款') THEN 'paid' WHEN o.voided = 1 THEN 'cancelled' ELSE 'pending' END,
    NULL, COALESCE(o.payment_proof, ''), COALESCE(o.paid_source, ''), o.paid_at, c.id, NULL, c.created_at, c.created_at
  FROM carts c JOIN orders o ON o.id = c.lead_order_id;
--> statement-breakpoint
INSERT OR IGNORE INTO payment_items (payment_id, ref_kind, ref_id, role, amount_fen, seq)
  SELECT 'PAY-C-' || o.cart_id, 'order', o.id, 'item', o.payable_yuan * 100, CASE WHEN o.id = c.lead_order_id THEN 0 ELSE 1 END
  FROM orders o JOIN carts c ON c.id = o.cart_id WHERE o.cart_id IS NOT NULL;
--> statement-breakpoint
INSERT OR IGNORE INTO payments (id, site_id, collector, channel, method_key, instance_key, amount_fen, usdt_micro, status, expires_at, proof, paid_source, paid_at, cart_id, legacy_bundle_id, created_at, updated_at)
  SELECT 'PAY-O-' || o.id, COALESCE(NULLIF(o.site_id, ''), 'main'), COALESCE(NULLIF(o.collector, ''), 'platform'), o.payment_method, o.payment_method, o.payment_instance_key,
    o.payable_yuan * 100, 0,
    CASE WHEN o.status IN ('已支付','已交付','已退款') THEN 'paid' WHEN o.voided = 1 THEN 'cancelled' ELSE 'pending' END,
    NULL, COALESCE(o.payment_proof, ''), COALESCE(o.paid_source, ''), o.paid_at, NULL, o.bundle_id, o.created_at, o.updated_at
  FROM orders o WHERE o.cart_id IS NULL;
--> statement-breakpoint
INSERT OR IGNORE INTO payment_items (payment_id, ref_kind, ref_id, role, amount_fen, seq)
  SELECT 'PAY-O-' || o.id, 'order', o.id, 'item', o.payable_yuan * 100, 0 FROM orders o WHERE o.cart_id IS NULL;
--> statement-breakpoint
-- a bundle's card application follows its order's payment
INSERT OR IGNORE INTO payment_items (payment_id, ref_kind, ref_id, role, amount_fen, seq)
  SELECT 'PAY-O-' || o.id, 'card_application', a.id, 'follower', CAST(ROUND(CAST(a.due_yuan AS REAL) * 100) AS INTEGER), 1
  FROM card_applications a JOIN orders o ON o.bundle_id = a.bundle_id WHERE a.bundle_id IS NOT NULL AND o.cart_id IS NULL;
--> statement-breakpoint
INSERT OR IGNORE INTO payments (id, site_id, collector, channel, method_key, instance_key, amount_fen, usdt_micro, status, expires_at, proof, paid_source, paid_at, created_at, updated_at)
  SELECT 'PAY-A-' || a.id, COALESCE(NULLIF(a.site_id, ''), 'main'), 'platform', a.payment_method, a.payment_method, '', CAST(ROUND(CAST(a.due_yuan AS REAL) * 100) AS INTEGER), 0,
    CASE WHEN a.status IN ('已支付','已交付','已退款') THEN 'paid' ELSE 'pending' END, NULL, COALESCE(a.payment_proof, ''), '', NULL, a.created_at, a.updated_at
  FROM card_applications a WHERE NOT EXISTS (SELECT 1 FROM payment_items i WHERE i.ref_kind = 'card_application' AND i.ref_id = a.id);
--> statement-breakpoint
INSERT OR IGNORE INTO payment_items (payment_id, ref_kind, ref_id, role, amount_fen, seq)
  SELECT 'PAY-A-' || a.id, 'card_application', a.id, 'item', CAST(ROUND(CAST(a.due_yuan AS REAL) * 100) AS INTEGER), 0 FROM card_applications a;
--> statement-breakpoint
INSERT OR IGNORE INTO payments (id, site_id, collector, channel, method_key, instance_key, amount_fen, usdt_micro, status, expires_at, proof, paid_source, paid_at, created_at, updated_at)
  SELECT 'PAY-R-' || r.id, COALESCE(NULLIF(r.site_id, ''), 'main'), 'platform', r.payment_method, r.payment_method, '', CAST(ROUND(CAST(r.due_yuan AS REAL) * 100) AS INTEGER), 0,
    CASE WHEN r.status IN ('已支付','已交付','已退款') THEN 'paid' ELSE 'pending' END, NULL, COALESCE(r.payment_proof, ''), '', NULL, r.created_at, r.updated_at
  FROM card_recharges r;
--> statement-breakpoint
INSERT OR IGNORE INTO payment_items (payment_id, ref_kind, ref_id, role, amount_fen, seq)
  SELECT 'PAY-R-' || r.id, 'card_recharge', r.id, 'item', CAST(ROUND(CAST(r.due_yuan AS REAL) * 100) AS INTEGER), 0 FROM card_recharges r;
--> statement-breakpoint
INSERT OR IGNORE INTO payments (id, site_id, collector, channel, method_key, instance_key, amount_fen, usdt_micro, status, expires_at, proof, paid_source, paid_at, created_at, updated_at)
  SELECT 'PAY-G-' || g.id, COALESCE(NULLIF(g.site_id, ''), 'main'), 'platform', g.payment_method, g.payment_method, '', CAST(ROUND(CAST(g.due_yuan AS REAL) * 100) AS INTEGER), 0,
    CASE WHEN g.status IN ('已支付','已交付','已退款') THEN 'paid' ELSE 'pending' END, NULL, COALESCE(g.payment_proof, ''), '', g.paid_at, g.created_at, g.updated_at
  FROM gpt_subscriptions g;
--> statement-breakpoint
INSERT OR IGNORE INTO payment_items (payment_id, ref_kind, ref_id, role, amount_fen, seq)
  SELECT 'PAY-G-' || g.id, 'gpt', g.id, 'item', CAST(ROUND(CAST(g.due_yuan AS REAL) * 100) AS INTEGER), 0 FROM gpt_subscriptions g;
--> statement-breakpoint
-- 2. order_holds: several holds per sub-order; deliverable = none unreleased
CREATE TABLE IF NOT EXISTS order_holds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref_kind TEXT NOT NULL DEFAULT 'order',
  ref_id TEXT NOT NULL,
  source TEXT NOT NULL,          -- risk / confirm / coupon / floor / breaker / manual / payment_check
  reason TEXT NOT NULL DEFAULT '',
  release_by TEXT NOT NULL DEFAULT 'admin,owner',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at INTEGER NOT NULL,
  released_at INTEGER,
  released_by TEXT NOT NULL DEFAULT '',
  release_note TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL DEFAULT ''   -- released / rejected
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS order_holds_ref ON order_holds (ref_kind, ref_id);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS order_holds_open ON order_holds (ref_kind, ref_id, source) WHERE released_at IS NULL;
--> statement-breakpoint
-- backfill from the legacy columns (they stay, read-only legacy)
INSERT OR IGNORE INTO order_holds (ref_kind, ref_id, source, reason, release_by, created_by, created_at)
  SELECT 'order', id, 'risk', hold_reason, 'admin,owner', 'migration', updated_at FROM orders WHERE hold_status = 'risk_pending' AND status = '已支付';
--> statement-breakpoint
INSERT OR IGNORE INTO order_holds (ref_kind, ref_id, source, reason, release_by, created_by, created_at)
  SELECT 'order', id, 'confirm', hold_reason, 'customer,admin,owner', 'migration', updated_at FROM orders WHERE hold_status = 'confirm_pending' AND status = '已支付';
--> statement-breakpoint
INSERT OR IGNORE INTO order_holds (ref_kind, ref_id, source, reason, release_by, created_by, created_at)
  SELECT 'order', id, 'coupon', hold_reason, 'admin,owner', 'migration', created_at FROM orders WHERE coupon_hold = 1 AND hold_status = 'pending' AND voided = 0;
--> statement-breakpoint
INSERT INTO order_holds (ref_kind, ref_id, source, reason, release_by, created_by, created_at, released_at, released_by, release_note, outcome)
  SELECT 'order', id, 'risk', hold_reason, 'admin,owner', 'migration', updated_at, updated_at, 'migration', 'released before 0201', 'released' FROM orders WHERE hold_status = 'risk_released'
    AND NOT EXISTS (SELECT 1 FROM order_holds h WHERE h.ref_kind = 'order' AND h.ref_id = orders.id AND h.source = 'risk' AND h.created_by = 'migration');
--> statement-breakpoint
INSERT INTO order_holds (ref_kind, ref_id, source, reason, release_by, created_by, created_at, released_at, released_by, release_note, outcome)
  SELECT 'order', id, 'coupon', hold_reason, 'admin,owner', 'migration', created_at, updated_at, 'migration', 'approved before 0201', 'released' FROM orders WHERE hold_status = 'approved'
    AND NOT EXISTS (SELECT 1 FROM order_holds h WHERE h.ref_kind = 'order' AND h.ref_id = orders.id AND h.source = 'coupon' AND h.created_by = 'migration');
--> statement-breakpoint
-- 3. the balance ledger (partners' money with us), integer units in the column names
CREATE TABLE IF NOT EXISTS balance_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_kind TEXT NOT NULL,      -- wholesaler / agent_prepay / agent_deposit
  account_id TEXT NOT NULL,
  bucket TEXT NOT NULL DEFAULT 'available',  -- available / locked / frozen
  cny_fen INTEGER NOT NULL DEFAULT 0,
  usdt_micro INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL,              -- credit / debit / lock / unlock / freeze / release / deduct / adjust / migrated
  ref TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS balance_ledger_account ON balance_ledger (account_kind, account_id, bucket);
--> statement-breakpoint
-- backfill: each wholesaler's current balance (micro-USDT) as one opening row
INSERT INTO balance_ledger (account_kind, account_id, bucket, cny_fen, usdt_micro, kind, ref, note, created_by, created_at)
  SELECT 'wholesaler', CAST(id AS TEXT), 'available', 0, balance_cents, 'migrated', '0201', '迁移时的余额（wholesalers.balance_cents）', 'migration', strftime('%s','now') * 1000 FROM wholesalers WHERE balance_cents != 0
    AND NOT EXISTS (SELECT 1 FROM balance_ledger b WHERE b.account_kind = 'wholesaler' AND b.account_id = CAST(wholesalers.id AS TEXT) AND b.kind = 'migrated' AND b.ref = '0201');
--> statement-breakpoint
-- 4. the payables ledger (what we owe partners), append-only
CREATE TABLE IF NOT EXISTS payables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payee_kind TEXT NOT NULL,        -- agent / promoter / lottery
  payee_id TEXT NOT NULL,
  kind TEXT NOT NULL,              -- commission / parent_override / referral / lottery_cash / clawback / debt / reversal / deposit_offset
  source_kind TEXT NOT NULL DEFAULT '',
  source_id TEXT NOT NULL DEFAULT '',
  cny_fen INTEGER NOT NULL DEFAULT 0,
  usdt_micro INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'pending',  -- pending / cooling_off / settleable / in_settlement / paid
  cooling_until INTEGER,
  settlement_id TEXT,
  reverses_id INTEGER,
  legacy_commission_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  state_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS payables_payee ON payables (payee_kind, payee_id, state);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS payables_source ON payables (source_kind, source_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS payables_legacy ON payables (legacy_commission_id);
--> statement-breakpoint
-- backfill: every agent commission (text yuan) → fen; voided ones get their reverse row
INSERT INTO payables (payee_kind, payee_id, kind, source_kind, source_id, cny_fen, usdt_micro, state, cooling_until, settlement_id, reverses_id, legacy_commission_id, note, created_at, state_at)
  SELECT 'agent', CAST(c.agent_id AS TEXT), 'commission',
    CASE c.source_kind WHEN 'gpt_subscription' THEN (CASE WHEN c.source_id LIKE 'GPT-%' THEN 'gpt' ELSE 'order' END) ELSE c.source_kind END,
    c.source_id, CAST(ROUND(CAST(c.commission_cny AS REAL) * 100) AS INTEGER), 0,
    CASE WHEN c.settlement_id IS NULL THEN 'settleable'
         WHEN EXISTS (SELECT 1 FROM agent_settlements s WHERE s.id = c.settlement_id AND s.status IN ('已结算','已打款','paid','closed')) THEN 'paid'
         ELSE 'in_settlement' END,
    NULL, c.settlement_id, NULL, c.id, 'migrated 0201', c.created_at, c.created_at
  FROM agent_commissions c
  WHERE NOT EXISTS (SELECT 1 FROM payables x WHERE x.legacy_commission_id = c.id AND x.kind = 'commission');
--> statement-breakpoint
INSERT INTO payables (payee_kind, payee_id, kind, source_kind, source_id, cny_fen, usdt_micro, state, cooling_until, settlement_id, reverses_id, legacy_commission_id, note, created_at, state_at)
  SELECT p.payee_kind, p.payee_id, 'reversal', p.source_kind, p.source_id, -p.cny_fen, 0,
    -- unsettled: nets to zero now; paid before and not yet taken back: next settlement; already taken back: that settlement's state
    CASE WHEN p.state = 'settleable' THEN 'settleable'
         WHEN c.reversal_included_in IS NULL THEN 'settleable'
         WHEN EXISTS (SELECT 1 FROM agent_settlements s WHERE s.id = c.reversal_included_in AND s.status IN ('已结算','已打款','paid','closed')) THEN 'paid'
         ELSE 'in_settlement' END,
    NULL, CASE WHEN p.state = 'settleable' OR c.reversal_included_in IS NULL THEN NULL ELSE c.reversal_included_in END, p.id, c.id, 'migrated 0201 (voided)', COALESCE(c.voided_at, c.created_at), COALESCE(c.voided_at, c.created_at)
  FROM payables p JOIN agent_commissions c ON c.id = p.legacy_commission_id WHERE c.status = 'voided' AND p.kind = 'commission'
    AND NOT EXISTS (SELECT 1 FROM payables r WHERE r.reverses_id = p.id);
--> statement-breakpoint
-- 5. delayed changes (24 h) and the receiving accounts ever used
CREATE TABLE IF NOT EXISTS delayed_changes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  owner_kind TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  payload_enc TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  requested_by TEXT NOT NULL DEFAULT '',
  requested_at INTEGER NOT NULL,
  effective_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending / applied / revoked / failed
  applied_at INTEGER,
  released_early_by TEXT NOT NULL DEFAULT '',
  revoked_by TEXT NOT NULL DEFAULT '',
  revoke_reason TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS delayed_changes_due ON delayed_changes (status, effective_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS receiving_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_kind TEXT NOT NULL,        -- agent / promoter / platform / lottery / wholesaler
  owner_id TEXT NOT NULL,
  purpose TEXT NOT NULL,           -- settlement / usdt_receive / self_collect / …
  kind TEXT NOT NULL,              -- alipay / wechat / bank / usdt_evm / other
  account_hash TEXT NOT NULL,
  account_enc TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',  -- active / retired
  change_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  activated_at INTEGER,
  retired_at INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS receiving_accounts_hash ON receiving_accounts (account_hash);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS receiving_accounts_owner ON receiving_accounts (owner_kind, owner_id, purpose, status);
--> statement-breakpoint
-- 6. new settings (registry): the floor rule is on from launch day; the 24 h delay for receiving settings starts off
INSERT OR IGNORE INTO settings (key, value) VALUES ('delivery_floor_enabled', '0');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('delivery_floor_list_pct', '50');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('payable_cooling_days', '0');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('receiving_change_delay_enabled', '0');
--> statement-breakpoint
-- 7. the email both the old and the new address get when a receiving account is changed (a "must" email)
INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at) VALUES ('receiving_account_change', '收款账号修改申请', '【{{brand}}】收款账号修改申请（24 小时后生效）', '{{summary}}', 1, 1792800000000) ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) SELECT 'receiving_account_change', '收款账号修改申请（新旧邮箱各一封）', 'receiving_account_change', instance_key, 1 FROM email_scenarios WHERE event_key = 'order_delivered';
