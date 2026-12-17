-- 代理分站自有收款 (L5, docs/refactor/phase5-self-collect.md; 清单 docs/plans/代理自有收款-开发清单.md).
-- 钱的账全部记在地基 B 的两本账里（balance_ledger / payables），这里只放自有收款自己的资料。
--   代理预存：balance_ledger account_kind = 'agent_prepay'（available 可用 / frozen 冻结）
--   保证金：  balance_ledger account_kind = 'agent_deposit'（locked）。认证级代理的 ¥1,000 就是这一个账户（L2 共用）。

-- 官方支付宝 / 虎皮椒 / ZPay 实例的「归属代理」：0 = 平台自己的。代理的实例不参与「一次只激活一个」，
-- 平台的付款永远不会落到代理的实例上（plugins/registry.ts paymentInstanceFor）。
ALTER TABLE api_instances ADD COLUMN owner_agent_id INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS agent_sc_profiles (
  agent_id INTEGER PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  methods TEXT NOT NULL DEFAULT '',
  deposit_required_fen INTEGER,
  usdt_only_threshold_fen INTEGER,
  tier INTEGER NOT NULL DEFAULT 0,
  tier_since INTEGER NOT NULL DEFAULT 0,
  limit_orders_day INTEGER,
  limit_fen_day INTEGER,
  limit_qty_spec_day INTEGER,
  frozen INTEGER NOT NULL DEFAULT 0,
  frozen_reason TEXT NOT NULL DEFAULT '',
  frozen_at INTEGER,
  manual_paused INTEGER NOT NULL DEFAULT 0,
  manual_paused_reason TEXT NOT NULL DEFAULT '',
  low_balance_alert_at INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
-- 个人收款码（微信 / 支付宝）：图片放网站目录（随机文件名），收款人名。新增或更换 24 小时后生效（延迟生效模块）。
CREATE TABLE IF NOT EXISTS agent_sc_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  payee_name TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  change_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0,
  activated_at INTEGER,
  retired_at INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_sc_accounts_agent ON agent_sc_accounts (agent_id, kind, status);
--> statement-breakpoint
-- 每张自收款子单一行：下单时写死收钱方、方式、平台应得（冻结金额）、代理分成；之后只改 state。
-- state: frozen 已冻结 / released 已放回（取消）/ deducted 已扣款 / returned 已退回余额 / unfunded 钱到了但冻不上（扣住待处理）/ clawed 放行后从应付或保证金扣回
CREATE TABLE IF NOT EXISTS agent_sc_orders (
  order_id TEXT PRIMARY KEY,
  agent_id INTEGER NOT NULL,
  method TEXT NOT NULL,
  spec_id INTEGER NOT NULL DEFAULT 0,
  cart_id TEXT,
  payable_fen INTEGER NOT NULL,
  platform_share_fen INTEGER NOT NULL,
  agent_share_fen INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'frozen',
  payer_note TEXT NOT NULL DEFAULT '',
  confirmed_by TEXT NOT NULL DEFAULT '',
  confirm_note TEXT NOT NULL DEFAULT '',
  confirmed_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_sc_orders_agent ON agent_sc_orders (agent_id, state, created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS agent_sc_complaints (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  agent_id INTEGER NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  due_at INTEGER NOT NULL,
  escalated_at INTEGER,
  agent_reply TEXT NOT NULL DEFAULT '',
  agent_replied_at INTEGER,
  compensation_fen INTEGER NOT NULL DEFAULT 0,
  resolved_by TEXT NOT NULL DEFAULT '',
  resolve_note TEXT NOT NULL DEFAULT '',
  resolved_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_sc_complaints_agent ON agent_sc_complaints (agent_id, status);
--> statement-breakpoint
-- 接口类（虎皮椒 / ZPay）的自检付款：代理付一笔 ¥0.10 给自己，回调用这个实例的密钥验签通过 = 自检通过。
CREATE TABLE IF NOT EXISTS agent_sc_gateway_tests (
  test_id TEXT PRIMARY KEY,
  instance_key TEXT NOT NULL,
  agent_id INTEGER NOT NULL,
  amount_yuan TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT 0,
  passed_at INTEGER
);
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('agent_self_collect_enabled', '0'),
  ('agent_sc_deposit_cny', '1000'),
  ('agent_sc_stock_share_pct', '20'),
  ('agent_sc_manual_timeout_hours', '24'),
  ('agent_sc_complaint_hours', '48'),
  ('agent_sc_low_balance_cny', '500'),
  ('agent_sc_manual_tiers', '20,2000,10;50,5000,20;100,10000,50'),
  ('agent_sc_tier_upgrade_days', '30'),
  ('agent_sc_fast_confirm_seconds', '30');
--> statement-breakpoint
INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at, preheader, chip, title, button_label, notice, subject_en, preheader_en, chip_en, title_en, body_en, button_label_en, notice_en) VALUES
  ('agent_sc_notice', '代理自有收款通知', '【{{brand}}】{{title}}', '{{message}}', 1, 1793000000000,
   '{{title}}', '自有收款', '{{title}}', '', '有疑问请在代理后台联系平台。',
   '[{{brand}}] {{title}}', '{{title}}', 'Own payments', '{{title}}', '{{message}}', '', 'Questions? Contact the platform from your agent portal.'),
  ('agent_sc_compensated', '投诉赔付已处理', '【{{brand}}】订单 {{order_id}} 的投诉已处理', '你对订单 {{order_id}} 的投诉已经处理：平台从店铺保证金里赔付 ¥{{amount}}，会按你留下的方式退给你。', 1, 1793000000000,
   '投诉已处理，赔付 ¥{{amount}}', '已赔付', '投诉已处理', '', '赔付由平台负责，到账前如有疑问请回复客服。',
   '[{{brand}}] Your complaint about order {{order_id}} was settled', 'Settled: ¥{{amount}}', 'Settled', 'Complaint settled', 'Your complaint about order {{order_id}} was settled: the platform pays you ¥{{amount}} from the shop''s deposit, the way you asked.', '', 'The platform handles this payment. Contact support if anything is unclear.');
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) SELECT 'agent_sc_notice', '代理自有收款通知（余额偏低、暂停、投诉、充值）', 'agent_sc_notice', instance_key, 1 FROM email_scenarios WHERE event_key = 'order_delivered';
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) SELECT 'agent_sc_compensated', '代理店投诉赔付已处理（给顾客）', 'agent_sc_compensated', instance_key, 1 FROM email_scenarios WHERE event_key = 'order_delivered';
