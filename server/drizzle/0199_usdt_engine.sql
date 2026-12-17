-- USDT 聚合收款 (2026-10-27, docs/refactor/phase5-usdt.md; 清单 docs/plans/USDT聚合收款-开发清单.md 第 1-6 节).
-- 付款单 payments 就是方案里的 payment_intents（地基 B）：这里只给它加 USDT 的列，不另建 intent 表。
-- 全部功能在总开关 usdt_engine_enabled = 1 之前不生效（默认 0）；旧的凭证流程照旧。

-- 每条链的后台设置（开关、排序、推荐、文案、最少确认数）。官方合约地址不在这里：写死在代码 server/src/chain/constants.ts。
CREATE TABLE IF NOT EXISTS usdt_chains (
  chain TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  recommended INTEGER NOT NULL DEFAULT 0,
  more INTEGER NOT NULL DEFAULT 0,
  fee_text TEXT NOT NULL DEFAULT '',
  fee_text_en TEXT NOT NULL DEFAULT '',
  eta_text TEXT NOT NULL DEFAULT '',
  eta_text_en TEXT NOT NULL DEFAULT '',
  min_confirmations INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT OR IGNORE INTO usdt_chains (chain, enabled, sort, recommended, more, fee_text, fee_text_en, eta_text, eta_text_en, min_confirmations, updated_at) VALUES
  ('bsc', 1, 1, 1, 0, '手续费约 0.1 USDT 以内', 'Fee about 0.1 USDT or less', '约 1 分钟到账', 'About 1 minute', 15, 0),
  ('plasma', 1, 2, 0, 0, '手续费几乎为 0', 'Almost no fee', '约 1 分钟到账', 'About 1 minute', 5, 0),
  ('polygon', 1, 3, 0, 0, '手续费约 0.01 USDT', 'Fee about 0.01 USDT', '约 1-2 分钟到账', 'About 1-2 minutes', 32, 0),
  ('arbitrum', 1, 4, 0, 1, '手续费约 0.1 USDT', 'Fee about 0.1 USDT', '约 15-20 分钟到账', 'About 15-20 minutes', 20, 0),
  ('ethereum', 0, 5, 0, 1, '手续费较高（约 1-5 USDT）', 'High fee (about 1-5 USDT)', '约 15 分钟到账', 'About 15 minutes', 12, 0);
--> statement-breakpoint
-- 收款地址池：每个收钱方（platform 或 agent:<id>）每条链 1-3 个。改动只经过 24 小时延迟生效模块（core/delayed_change.ts）。
-- 停用的地址再扫 30 天（scan_until），到账进待匹配（代替旧代码里写死的 RETIRED_ADDRS）。
CREATE TABLE IF NOT EXISTS usdt_addresses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL DEFAULT 'platform',
  chain TEXT NOT NULL,
  address TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  sort INTEGER NOT NULL DEFAULT 0,
  change_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  activated_at INTEGER,
  retired_at INTEGER,
  scan_until INTEGER
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS ux_usdt_addresses_active ON usdt_addresses (chain, address) WHERE status = 'active';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ix_usdt_addresses_owner ON usdt_addresses (owner, chain, status);
--> statement-breakpoint
-- 现有的收款地址搬进地址池（Plasma = usdt_address，BSC = usdt_bsc_address），引擎打开时直接能用。
INSERT INTO usdt_addresses (owner, chain, address, status, sort, created_at, activated_at)
  SELECT 'platform', 'plasma', lower(trim(value)), 'active', 0, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000
  FROM settings WHERE key = 'usdt_address' AND lower(trim(value)) GLOB '0x[0-9a-f]*' AND length(trim(value)) = 42
  AND NOT EXISTS (SELECT 1 FROM usdt_addresses WHERE chain = 'plasma' AND owner = 'platform');
--> statement-breakpoint
INSERT INTO usdt_addresses (owner, chain, address, status, sort, created_at, activated_at)
  SELECT 'platform', 'bsc', lower(trim(value)), 'active', 0, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000
  FROM settings WHERE key = 'usdt_bsc_address' AND lower(trim(value)) GLOB '0x[0-9a-f]*' AND length(trim(value)) = 42
  AND NOT EXISTS (SELECT 1 FROM usdt_addresses WHERE chain = 'bsc' AND owner = 'platform');
--> statement-breakpoint
-- 旧代码 jobs/usdt.ts 里写死的两个停用地址（Plasma）：再扫 30 天，到账只进待匹配。
INSERT INTO usdt_addresses (owner, chain, address, status, sort, created_at, retired_at, scan_until)
  SELECT 'platform', 'plasma', a, 'retired', 9, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000 + 30 * 86400000
  FROM (SELECT '0x1d659c8dc2dcf75098fe82e7110a23b0d71e15e6' AS a UNION ALL SELECT '0x8db4e536a75c4ce6652ad8315e2dd9059f8de242')
  WHERE NOT EXISTS (SELECT 1 FROM usdt_addresses u WHERE u.chain = 'plasma' AND u.address = a);
--> statement-breakpoint
-- 付款单上的 USDT 列（payment_intents 的字段）。expires_at 不动：那是订单超时取消用的（取消管道）。
ALTER TABLE payments ADD COLUMN usdt_rate TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN usdt_base_micro INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN usdt_chain TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN usdt_address TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN usdt_due_micro INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN usdt_target_micro INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN usdt_received_micro INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN usdt_state TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN usdt_grace_until INTEGER;
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN usdt_hint_txid TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN usdt_hints INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
-- 金额尾数占位：同链同地址同金额在有效期 + 宽限期内只给一个付款单（部分唯一索引，分配时撞了就换下一个尾数）。
-- 一个付款单可以有几行：换了网络、过期后重开、少付后的补差（kind = topup）。
CREATE TABLE IF NOT EXISTS usdt_slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'main',
  owner TEXT NOT NULL DEFAULT 'platform',
  chain TEXT NOT NULL,
  address TEXT NOT NULL,
  due_micro INTEGER NOT NULL,
  tail_micro INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  grace_until INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  deposit_id INTEGER,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS ux_usdt_slots_live ON usdt_slots (chain, address, due_micro) WHERE active = 1;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ix_usdt_slots_payment ON usdt_slots (payment_id);
--> statement-breakpoint
-- 链上入账：每笔一行，(链, 交易哈希, 日志序号) 全站唯一；金额用最小单位整数（字符串存大整数），不用浮点。
CREATE TABLE IF NOT EXISTS chain_deposits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain TEXT NOT NULL,
  txid TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  to_address TEXT NOT NULL,
  from_address TEXT NOT NULL DEFAULT '',
  token_contract TEXT NOT NULL,
  amount_atomic TEXT NOT NULL,
  amount_micro INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  block_hash TEXT NOT NULL DEFAULT '',
  block_time INTEGER NOT NULL DEFAULT 0,
  owner TEXT NOT NULL DEFAULT 'platform',
  finalized INTEGER NOT NULL DEFAULT 0,
  source_a_ok INTEGER NOT NULL DEFAULT 0,
  source_b_ok INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'seen',
  matched_kind TEXT NOT NULL DEFAULT '',
  matched_id TEXT NOT NULL DEFAULT '',
  payment_id TEXT NOT NULL DEFAULT '',
  slot_id INTEGER,
  overpaid_micro INTEGER NOT NULL DEFAULT 0,
  refund_status TEXT NOT NULL DEFAULT '',
  refund_txid TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  hint_payment_id TEXT NOT NULL DEFAULT '',
  confirmed_at INTEGER,
  recheck_at INTEGER,
  rechecked_at INTEGER,
  shadow_json TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (chain, txid, log_index)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ix_chain_deposits_status ON chain_deposits (status, chain);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ix_chain_deposits_payment ON chain_deposits (payment_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ix_chain_deposits_txid ON chain_deposits (lower(txid));
--> statement-breakpoint
-- 设置（登记在 core/settings_registry.ts；碰钱的开关全部默认关）
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('usdt_engine_enabled', '0'),
  ('usdt_engine_shadow', '0'),
  ('usdt_lock_minutes', '30'),
  ('usdt_grace_minutes', '120'),
  ('usdt_tail_step', '0.01'),
  ('usdt_tail_max', '0.30'),
  ('usdt_underpay_tolerance', '0'),
  ('usdt_overpay_refund_min', '1'),
  ('usdt_overpay_accept_pct', '20'),
  ('usdt_dual_source_min_cny', '1000'),
  ('usdt_rate_guard_pct', '2'),
  ('usdt_seen_email_enabled', '0'),
  ('usdt_only_threshold_enabled', '0'),
  ('usdt_only_threshold_cny', '200'),
  ('usdt_only_whitelist', '');
--> statement-breakpoint
-- 邮件（黑金模板 + 英文）：少付请补差、多付退款已处理；「已到账正在确认」默认不发（场景关着）。
INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at, preheader, chip, title, button_label, notice, subject_en, preheader_en, chip_en, title_en, body_en, button_label_en, notice_en) VALUES
  ('usdt_underpaid', 'USDT 少付请补差', '【{{brand}}】订单 {{order_id}} 还差 {{remaining}} USDT', '我们收到了你的 USDT 转账 {{received}} USDT，这笔订单应付 {{due}} USDT，还差 {{remaining}} USDT。请回到订单页点「补付差额」，按页面上的精确金额再转一笔；两笔都到账后订单会自动继续。', 1, 1793000000000,
   '还差 {{remaining}} USDT', '待补差', '还差 {{remaining}} USDT', '去补付差额', '补差请按页面显示的精确金额转账，选同一个网络。不想补差可以联系客服退回已付的部分。',
   '[{{brand}}] Order {{order_id}}: {{remaining}} USDT still due', '{{remaining}} USDT still due', 'Top-up needed', '{{remaining}} USDT still due', 'We received your USDT transfer of {{received}} USDT. This order is {{due}} USDT, so {{remaining}} USDT is still due. Go back to the order page, tap "Pay the difference" and send the exact amount shown there; once both transfers arrive the order continues automatically.', 'Pay the difference', 'Send the exact amount shown on the page, on the same network. If you would rather not top up, contact support to get back what you paid.'),
  ('usdt_overpay_refunded', 'USDT 多付退款已处理', '【{{brand}}】多付的 {{amount}} USDT 已退回', '订单 {{order_id}} 多付的 {{amount}} USDT 已经退回到付款地址。', 1, 1793000000000,
   '多付的 {{amount}} USDT 已退回', '已退回', '多付的 USDT 已退回', '', '退款交易哈希：{{refund_txid}}',
   '[{{brand}}] Your extra {{amount}} USDT was returned', 'Your extra {{amount}} USDT was returned', 'Returned', 'Extra USDT returned', 'The extra {{amount}} USDT you paid for order {{order_id}} was sent back to the address it came from.', '', 'Refund transaction: {{refund_txid}}'),
  ('usdt_seen', 'USDT 已到账正在确认', '【{{brand}}】已看到你的 USDT 转账，正在确认', '订单 {{order_id}}：已看到你的 {{amount}} USDT 转账，正在等区块确认，确认后自动继续，不用再操作。', 1, 1793000000000,
   '正在确认你的 USDT 转账', '确认中', '已看到你的转账', '', '',
   '[{{brand}}] We see your USDT transfer', 'Confirming your USDT transfer', 'Confirming', 'We see your transfer', 'Order {{order_id}}: we see your {{amount}} USDT transfer and are waiting for block confirmations. It continues automatically; nothing else to do.', '', '')
  ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) SELECT 'usdt_underpaid', 'USDT 少付请补差', 'usdt_underpaid', instance_key, 1 FROM email_scenarios WHERE event_key = 'order_delivered';
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) SELECT 'usdt_overpay_refunded', 'USDT 多付退款已处理', 'usdt_overpay_refunded', instance_key, 1 FROM email_scenarios WHERE event_key = 'order_delivered';
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) SELECT 'usdt_seen', 'USDT 已到账正在确认（默认不发）', 'usdt_seen', instance_key, 0 FROM email_scenarios WHERE event_key = 'order_delivered';
--> statement-breakpoint
-- AI 客服问答库：加「依赖规则」列。新答案只在对应开关打开后生效，旧答案在开关打开后自动不用。
ALTER TABLE ai_faq ADD COLUMN depends_on TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE ai_faq SET depends_on = 'usdt_engine_enabled=0' WHERE question IN ('支持哪些付款方式？', 'USDT 怎么付？', '付了钱状态还是待支付') AND depends_on = '';
--> statement-breakpoint
INSERT INTO ai_faq (question, answer, question_en, answer_en, enabled, sort_order, depends_on, created_at, updated_at)
SELECT q, a, qe, ae, 1, o, d, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000 FROM (
  SELECT 22 AS o, 'usdt_engine_enabled=1' AS d, '支持哪些付款方式？' AS q, '微信、支付宝和 USDT。USDT 支持 BSC（BEP20）、Plasma、Polygon、Arbitrum 几个网络，暂不支持 TRC20（波场）。每个商品能用哪几种以下单页显示为准。' AS a, 'Which payment methods are supported?' AS qe, 'WeChat Pay, Alipay and USDT. USDT works on BSC (BEP20), Plasma, Polygon and Arbitrum; TRC20 (Tron) is not supported yet. Which ones a product accepts is shown on its order page.' AS ae
  UNION ALL SELECT 23, 'usdt_engine_enabled=1', 'USDT 怎么付？', '下单后在付款弹窗里先选网络（推荐 BSC），再按页面上的地址和精确金额转账。从交易所提币时，「到账数量」要等于页面上的金额（金额最后两位是这笔订单专用的尾数）。转完不用填哈希，页面会自动变成已到账。网络费自己承担。', 'How do I pay with USDT?', 'After ordering, pick a network in the payment window (BSC is recommended), then send the exact amount shown to the address shown. When withdrawing from an exchange, the amount that ARRIVES must equal the amount on the page (its last digits are unique to your order). You do not need to enter a hash: the page turns to "received" by itself. You pay the network fee.'
  UNION ALL SELECT 24, 'usdt_engine_enabled=1', '付了钱状态还是待支付', 'USDT 一般几分钟内自动确认（Arbitrum 约 15-20 分钟）。付款页会显示「已看到转账，确认中」。超过 30 分钟还没变化，在付款页点「我已付款但没变化」填交易哈希帮我们加快查找，或联系人工客服。', 'I paid but the status is still "awaiting payment"', 'USDT is usually confirmed within a few minutes (Arbitrum about 15-20 minutes). The payment page shows "transfer seen, confirming". If nothing changes after 30 minutes, tap "I paid but nothing changed" on the payment page and enter the transaction hash to help us find it, or contact a human agent.'
  UNION ALL SELECT 25, 'usdt_only_threshold_enabled=1', '满 ¥200 为什么只能 USDT？', '为了防止盗刷和恶意退款，一次付款满 ¥200（或 24 小时内同一邮箱或设备用支付宝、微信累计满 ¥200）只能用 USDT 付款。不会用 USDT 可以看付款页的「3 步教程」，或联系客服。', 'Why only USDT for ¥200 and above?', 'To prevent fraud and chargebacks, a payment of ¥200 or more (or ¥200 in total by Alipay or WeChat from the same email or device within 24 hours) can only be paid in USDT. If you are new to USDT, see the "3 steps" guide on the payment page or contact support.'
  UNION ALL SELECT 26, 'usdt_engine_enabled=1', 'USDT 转错网络怎么办？', '如果转到了我们支持的其他网络（BSC、Plasma、Polygon、Arbitrum）的同一个地址，钱还在，系统会放进待匹配，联系人工客服核对后处理。转到 TRC20（波场）或其他不支持的网络，可能无法找回。转账前请看清付款页选的网络。', 'I sent USDT on the wrong network', 'If it went to the same address on another network we support (BSC, Plasma, Polygon, Arbitrum), the money is safe: it waits for a manual match; contact a human agent. On TRC20 (Tron) or an unsupported network it may not be recoverable. Please check the network on the payment page before sending.'
  UNION ALL SELECT 27, 'usdt_engine_enabled=1', 'USDT 多付或少付怎么办？', '少付：订单不会继续，付款页会显示「已收到多少、还差多少」，点「补付差额」按新金额再转一笔，两笔都到账后自动继续。多付：多出 1 USDT 及以上的部分会退回付款地址（人工处理）；多出不到 1 USDT 的不退。', 'I paid too much or too little USDT', 'Too little: the order waits; the payment page shows what arrived and what is still due. Tap "Pay the difference" and send the new amount; once both arrive it continues. Too much: an extra 1 USDT or more is returned to the sending address (handled by a person); less than 1 USDT is not returned.'
) WHERE EXISTS (SELECT 1 FROM ai_faq) AND NOT EXISTS (SELECT 1 FROM ai_faq f WHERE f.question = q AND f.depends_on = d);
