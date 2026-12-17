-- 2026-10-28 抽奖转盘（docs/plans/抽奖转盘-开发清单.md，改动说明 docs/refactor/phase5-lottery.md）。
-- 总开关 lottery_enabled 默认 0：关着时前台、后台入口之外什么都不变，付款也不生成机会。
-- 1. 每一期活动（进行中锁定奖品和概率；改奖品 = 结束本期、开新一期；每期存概率版本和规则快照）
CREATE TABLE IF NOT EXISTS lottery_campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',      -- draft 草稿 / active 进行中 / ended 已结束
  starts_at INTEGER,                         -- 空 = 开始后马上生效
  ends_at INTEGER,                           -- 空 = 不设结束时间
  title_zh TEXT NOT NULL DEFAULT '',
  title_en TEXT NOT NULL DEFAULT '',
  note_zh TEXT NOT NULL DEFAULT '',          -- 规则页补充说明
  note_en TEXT NOT NULL DEFAULT '',
  odds_version TEXT NOT NULL DEFAULT '',     -- 开始时按奖品表算出的版本号
  rules_snapshot_json TEXT NOT NULL DEFAULT '{}',
  activated_at INTEGER,
  ended_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
-- 2. 每期 8 格奖品（概率万分比，合计 10000）
CREATE TABLE IF NOT EXISTS lottery_prizes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL,
  cell INTEGER NOT NULL,                     -- 转盘上的格子 0–7
  name_zh TEXT NOT NULL,
  name_en TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,                        -- none 谢谢参与 / coupon 购物券 / cash 现金
  face_fen INTEGER NOT NULL DEFAULT 0,       -- 券面额或现金，分
  min_spend_fen INTEGER NOT NULL DEFAULT 0,  -- 券的门槛（满多少可用），分
  coupon_days INTEGER NOT NULL DEFAULT 30,   -- 券有效天数（生效起）
  odds_bp INTEGER NOT NULL DEFAULT 0,        -- 概率，万分之几
  quota_day INTEGER NOT NULL DEFAULT 0,      -- 每天份数（0 = 不限）
  quota_week INTEGER NOT NULL DEFAULT 0,
  quota_month INTEGER NOT NULL DEFAULT 0,
  needs_approval INTEGER NOT NULL DEFAULT 0,
  grand INTEGER NOT NULL DEFAULT 0,          -- 大奖：不受单人 30 天现金限制
  UNIQUE (campaign_id, cell)
);
--> statement-breakpoint
-- 3. 抽奖的人（按邮箱；现金打款的收款人 payee_kind = lottery，payee_id = 这里的 id）
CREATE TABLE IF NOT EXISTS lottery_players (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_norm TEXT NOT NULL UNIQUE,
  lang TEXT NOT NULL DEFAULT 'zh',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
-- 4. 抽奖机会：一次付款最多一次（payment_id 唯一）
CREATE TABLE IF NOT EXISTS lottery_chances (
  id TEXT PRIMARY KEY,                       -- LC-xxxxxxxxxx（邮件里的签名链接 = id + HMAC，不存明文）
  payment_id TEXT NOT NULL UNIQUE,
  player_id INTEGER NOT NULL,
  email_norm TEXT NOT NULL,
  device TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  site_id TEXT NOT NULL DEFAULT 'main',
  lang TEXT NOT NULL DEFAULT 'zh',
  amount_fen INTEGER NOT NULL DEFAULT 0,     -- 计入的实付合计（券后、不含通道手续费）
  refunded_fen INTEGER NOT NULL DEFAULT 0,
  risk_max INTEGER NOT NULL DEFAULT 0,       -- 这次付款各子订单的最高风险分
  status TEXT NOT NULL DEFAULT 'available',  -- available 可抽 / held 风控中 / drawn 已抽 / expired 过期 / void 作废 / excluded 不能抽
  reason TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  delivered_at INTEGER,                      -- 这次付款全部交付的时间
  drawn_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS lottery_chances_email ON lottery_chances (email_norm, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS lottery_chances_status ON lottery_chances (status, expires_at);
--> statement-breakpoint
-- 5. 每次抽奖（服务器随机数、格子、概率版本；先写记录再返回格子）
CREATE TABLE IF NOT EXISTS lottery_draws (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chance_id TEXT NOT NULL UNIQUE,
  campaign_id INTEGER NOT NULL,
  odds_version TEXT NOT NULL DEFAULT '',
  roll INTEGER NOT NULL,                     -- 0–9999
  rolled_prize_id INTEGER,                   -- 随机数落到的格
  prize_id INTEGER,                          -- 最后给的格（份数 / 预算 / 单人上限到顶 → 谢谢参与）
  cell INTEGER NOT NULL,
  outcome TEXT NOT NULL,                     -- won / none / downgraded
  downgrade_reason TEXT NOT NULL DEFAULT '',
  email_norm TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS lottery_draws_time ON lottery_draws (created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS lottery_draws_email ON lottery_draws (email_norm, created_at);
--> statement-breakpoint
-- 6. 奖品（状态机：pending 待生效 / available 券可用 / awaiting_approval 待确认 / claimable 可领取 /
--    awaiting_payout 待打款 / paid 已打款 / void 已作废 / clawed_back 已扣回 / expired 已过期）
CREATE TABLE IF NOT EXISTS lottery_rewards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  draw_id INTEGER NOT NULL UNIQUE,
  chance_id TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  campaign_id INTEGER NOT NULL,
  prize_id INTEGER NOT NULL,
  player_id INTEGER NOT NULL,
  email_norm TEXT NOT NULL,
  kind TEXT NOT NULL,                        -- coupon / cash
  name_zh TEXT NOT NULL DEFAULT '',
  name_en TEXT NOT NULL DEFAULT '',
  face_fen INTEGER NOT NULL DEFAULT 0,
  min_spend_fen INTEGER NOT NULL DEFAULT 0,
  coupon_days INTEGER NOT NULL DEFAULT 30,
  coupon_id INTEGER,
  swapped_from_fen INTEGER,                  -- 现金换成券时原来的现金面额
  status TEXT NOT NULL DEFAULT 'pending',
  needs_approval INTEGER NOT NULL DEFAULT 0,
  approval_reason TEXT NOT NULL DEFAULT '',
  approved_by TEXT NOT NULL DEFAULT '',
  approved_at INTEGER,
  payable_id INTEGER,
  claim_deadline INTEGER,
  reminded_at INTEGER,
  effective_at INTEGER,
  debt_fen INTEGER NOT NULL DEFAULT 0,       -- 退款时已用 / 已打的，要从退款里扣的钱
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS lottery_rewards_status ON lottery_rewards (status, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS lottery_rewards_player ON lottery_rewards (player_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS lottery_rewards_email ON lottery_rewards (email_norm, created_at);
--> statement-breakpoint
-- 7. 领现金的邮箱验证码（只存哈希）
CREATE TABLE IF NOT EXISTS lottery_claim_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reward_id INTEGER NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS lottery_claim_codes_reward ON lottery_claim_codes (reward_id, created_at);
--> statement-breakpoint
INSERT INTO lottery_campaigns (id, name, status, starts_at, ends_at, title_zh, title_en, note_zh, note_en, odds_version, rules_snapshot_json, created_at, updated_at)
  SELECT 1, '第 1 期', 'draft', NULL, NULL, '付款抽好礼', 'Spin to win', '', '', '', '{}', 1792900000000, 1792900000000
  WHERE NOT EXISTS (SELECT 1 FROM lottery_campaigns);
--> statement-breakpoint
INSERT OR IGNORE INTO lottery_prizes (campaign_id, cell, name_zh, name_en, kind, face_fen, min_spend_fen, coupon_days, odds_bp, quota_day, quota_week, quota_month, needs_approval, grand) VALUES
  (1, 0, '谢谢参与', 'Better luck next time', 'none', 0, 0, 0, 5500, 0, 0, 0, 0, 0),
  (1, 1, '满20减2', '¥2 off ¥20', 'coupon', 200, 2000, 30, 2500, 0, 0, 0, 0, 0),
  (1, 2, '现金 ¥5', '¥5 cash', 'cash', 500, 0, 0, 240, 5, 0, 0, 0, 0),
  (1, 3, '满50减5', '¥5 off ¥50', 'coupon', 500, 5000, 30, 1200, 0, 0, 0, 0, 0),
  (1, 4, '现金 ¥18.8', '¥18.8 cash', 'cash', 1880, 0, 0, 50, 2, 0, 0, 0, 0),
  (1, 5, '满100减10', '¥10 off ¥100', 'coupon', 1000, 10000, 30, 500, 0, 0, 0, 0, 0),
  (1, 6, '现金 ¥88', '¥88 cash', 'cash', 8800, 0, 0, 9, 0, 1, 0, 1, 0),
  (1, 7, '现金 ¥888', '¥888 cash', 'cash', 88800, 0, 0, 1, 0, 0, 1, 1, 1);
--> statement-breakpoint
-- 9. 设置（后台「商品 › 抽奖转盘」可改；颜色只用在抽奖页面，网站其余部分仍是黑金）
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('lottery_enabled', '0'),
  ('lottery_min_paid_yuan', '10'),
  ('lottery_count_kinds', 'goods,gpt'),
  ('lottery_agent_sites', '0'),
  ('lottery_daily_draws_per_person', '3'),
  ('lottery_chance_days', '30'),
  ('lottery_approval_min_yuan', '50'),
  ('lottery_cooling_days', '7'),
  ('lottery_cash_budget_day_yuan', '150'),
  ('lottery_cash_budget_month_yuan', '1500'),
  ('lottery_coupon_budget_month_yuan', '3000'),
  ('lottery_person_cash_days', '30'),
  ('lottery_person_cash_max_yuan', '100'),
  ('lottery_claim_days', '30'),
  ('lottery_swap_ratio', '1.5'),
  ('lottery_cash_paused', '0'),
  ('lottery_rate_guard_multiple', '2'),
  ('lottery_color_bg_from', '#3a1d5c'),
  ('lottery_color_bg_mid', '#1a0d2b'),
  ('lottery_color_bg_to', '#0b0612'),
  ('lottery_color_cell', '#3b1f62'),
  ('lottery_color_cell_alt', '#4b2a7a'),
  ('lottery_color_none', '#1d1529'),
  ('lottery_color_gold', '#C9A24D'),
  ('lottery_color_gold_light', '#F0D58C');
--> statement-breakpoint
-- 10. 邮件（黑金样式 A，中英两套字，跟订单语言；后台「邮件通知」可改）
INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at, preheader, chip, title, button_label, notice, subject_en, preheader_en, chip_en, title_en, body_en, button_label_en, notice_en) VALUES
  ('lottery_chance', '获得一次抽奖机会', '【{{brand}}】你获得一次抽奖机会', '感谢你的订单！这次付款可以抽奖一次，{{days}} 天内有效。点下面的按钮去抽奖。', 1, 1792900000000, '这次付款可以抽奖一次', '抽奖', '你有一次抽奖机会', '去抽奖', '这个链接只能抽奖和查看本次奖品，不会显示订单内容。请不要转发给别人。',
   '[{{brand}}] You have a free spin', 'This payment comes with one spin', 'Lucky draw', 'You have a free spin', 'Thanks for your order! This payment comes with one spin, valid for {{days}} days. Tap the button below to spin.', 'Spin now', 'This link only lets you spin and see this prize; it never shows your order. Please do not forward it.'),
  ('lottery_won', '抽奖中奖', '【{{brand}}】恭喜抽中 {{prize}}', '恭喜你抽中「{{prize}}」！{{how}}', 1, 1792900000000, '恭喜抽中 {{prize}}', '中奖', '恭喜你中奖了', '查看我的奖品', '购物券只能用于单件购买，购物车暂不能用券。订单退款时奖品会作废或扣回。',
   '[{{brand}}] You won {{prize_en}}', 'You won {{prize_en}}', 'Winner', 'Congratulations!', 'You won "{{prize_en}}"! {{how_en}}', 'View my prizes', 'Coupons work on single-item purchases only (not in the cart). If the order is refunded the prize is cancelled or taken back.'),
  ('lottery_cash_claim_reminder', '抽奖现金领取提醒', '【{{brand}}】你的抽奖现金 ¥{{amount}} 还没领取', '你抽中的现金 ¥{{amount}} 还没领取，{{deadline}} 前在「我的奖品」填写收款账号即可领取，过期作废。也可以换成购物券。', 1, 1792900000000, '还有 3 天到期', '抽奖', '别忘了领取现金', '去领取', '',
   '[{{brand}}] Your ¥{{amount}} cash prize is waiting', '3 days left', 'Lucky draw', 'Claim your cash', 'Your ¥{{amount}} cash prize has not been claimed yet. Add a payout account under My prizes before {{deadline}}, or it expires. You can also swap it for a coupon.', 'Claim now', ''),
  ('lottery_cash_paid', '抽奖现金已打款', '【{{brand}}】抽奖现金已打款 ¥{{amount}}', '你的抽奖现金 ¥{{amount}} 已转到收款账号 {{account}}，请留意查收。', 1, 1792900000000, '¥{{amount}} 已转出', '抽奖', '现金已打款', '查看我的奖品', '没收到？请先核对收款账号，再联系客服。',
   '[{{brand}}] Cash prize paid ¥{{amount}}', '¥{{amount}} sent', 'Lucky draw', 'Cash prize paid', 'Your ¥{{amount}} cash prize has been sent to your payout account {{account}}.', 'View my prizes', 'Not received? Check your payout account first, then contact support.'),
  ('lottery_claim_code', '领取抽奖现金验证码', '【{{brand}}】领取现金验证码 {{code}}', '你正在领取抽奖现金，验证码是 {{code}}，10 分钟内有效。', 1, 1792900000000, '验证码 {{code}}', '抽奖', '领取现金验证码', '', '不是你本人操作？忽略这封邮件即可。',
   '[{{brand}}] Cash prize code {{code}}', 'Code {{code}}', 'Lucky draw', 'Your code', 'You are claiming a cash prize. Your code is {{code}}, valid for 10 minutes.', '', 'Not you? Just ignore this email.')
ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
  SELECT k, l, k, COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-smtp-main-2'), 1 FROM (
    SELECT 'lottery_chance' AS k, '获得一次抽奖机会（风控放行后）' AS l
    UNION ALL SELECT 'lottery_won', '抽奖中奖'
    UNION ALL SELECT 'lottery_cash_claim_reminder', '抽奖现金领取提醒'
    UNION ALL SELECT 'lottery_cash_paid', '抽奖现金已打款'
    UNION ALL SELECT 'lottery_claim_code', '领取抽奖现金验证码'
  );
