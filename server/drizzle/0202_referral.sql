-- 2026-10-27 推广员（L6，docs/plans/推广员-开发清单.md，改动说明 docs/refactor/phase5-referral.md）。
-- 总开关 referral_enabled 默认 0：关着时前台、后台、下单都和以前一样。
-- 1. 推广员（一级，没有下级；登录用 auth_credentials，身份 promoter；账号/身份互斥见 core/identity.ts）
CREATE TABLE IF NOT EXISTS promoters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,                       -- 5 位字母数字，和代理 3 位数字编号分开
  email TEXT NOT NULL,
  email_norm TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',    -- active / frozen
  lang TEXT NOT NULL DEFAULT 'zh',
  created_via TEXT NOT NULL DEFAULT 'self', -- self 自助开通 / admin 管理员手动开通
  signup_ip TEXT NOT NULL DEFAULT '',
  signup_device TEXT NOT NULL DEFAULT '',
  consent_json TEXT NOT NULL DEFAULT '{}',  -- 18 岁 + 推广员协议 / 服务条款 / 隐私政策 的版本
  consent_at INTEGER,
  consent_ip TEXT NOT NULL DEFAULT '',
  clicks INTEGER NOT NULL DEFAULT 0,
  frozen_reason TEXT NOT NULL DEFAULT '',
  frozen_at INTEGER,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS promoters_code ON promoters (code);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS promoters_email ON promoters (email_norm);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS promoters_signup_ip ON promoters (signup_ip);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS promoters_signup_device ON promoters (signup_device);
--> statement-breakpoint
-- 2. 开通用的邮箱验证码（只存哈希）和每次尝试（同 IP 每小时限次、「操作频繁」的依据）
CREATE TABLE IF NOT EXISTS promoter_signup_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_norm TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS promoter_signup_codes_email ON promoter_signup_codes (email_norm, created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS promoter_signup_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  email_norm TEXT NOT NULL DEFAULT '',
  step TEXT NOT NULL DEFAULT '',            -- code / signup
  outcome TEXT NOT NULL DEFAULT '',         -- ok / 拒绝原因（只给后台看）
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS promoter_signup_attempts_ip ON promoter_signup_attempts (ip, created_at);
--> statement-breakpoint
-- 3. 点击凭证（/r/<5 位编号>）：token 只存 sha256，30 天有效
CREATE TABLE IF NOT EXISTS promoter_clicks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  promoter_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS promoter_clicks_token ON promoter_clicks (token_hash);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS promoter_clicks_promoter ON promoter_clicks (promoter_id, created_at);
--> statement-breakpoint
-- 4. 每个子订单的推广归属（下单时写一次：哪个推广员、哪次点击、比例快照）
CREATE TABLE IF NOT EXISTS referral_attributions (
  ref_kind TEXT NOT NULL,                   -- order / card_application / card_recharge / gpt
  ref_id TEXT NOT NULL,
  promoter_id INTEGER NOT NULL,
  click_id INTEGER NOT NULL,
  category TEXT NOT NULL,                   -- card_code 卡密 / gpt GPT 代充 / open_card 开卡 / recharge 充值
  rate_bp INTEGER NOT NULL DEFAULT 0,       -- 下单时的比例，万分之几（500 = 5%）
  base_fen INTEGER,                         -- 实付（付款时写）
  commission_fen INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'attributed',-- attributed 未付款 / accrued 已记提成 / excluded 不计 / reversed 已退款
  reason TEXT NOT NULL DEFAULT '',          -- 不计的原因（自己买、风险分、扣住、比例 0 …）
  payable_id INTEGER,
  email_norm TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (ref_kind, ref_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS referral_attributions_promoter ON referral_attributions (promoter_id, created_at);
--> statement-breakpoint
-- 5. 每周一张打款清单（core/payouts.ts；推广员先用，抽奖现金以后也进这张清单）
CREATE TABLE IF NOT EXISTS payout_lines (
  settlement_id TEXT NOT NULL,              -- PO-2026-W43
  week_key TEXT NOT NULL,
  payee_kind TEXT NOT NULL,                 -- promoter / lottery
  payee_id TEXT NOT NULL,
  cny_fen INTEGER NOT NULL DEFAULT 0,       -- 这周要打的
  held_fen INTEGER NOT NULL DEFAULT 0,
  first INTEGER NOT NULL DEFAULT 0,         -- 第一次打款
  account_kind TEXT NOT NULL DEFAULT '',
  account_enc TEXT NOT NULL DEFAULT '',     -- 收款账号（加密）
  account_label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'listed',    -- listed / paid
  over_cap_confirmed_by TEXT NOT NULL DEFAULT '',
  paid_by TEXT NOT NULL DEFAULT '',
  paid_at INTEGER,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (settlement_id, payee_kind, payee_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS payout_lines_payee ON payout_lines (payee_kind, payee_id, status);
--> statement-breakpoint
-- 6. 设置（starry 2026-10-22 定的默认值；后台「代理和批发 › 推广员」可改）
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('referral_enabled', '0'),
  ('referral_rate_card_code', '5'),
  ('referral_rate_gpt', '3'),
  ('referral_rate_open_card', '0'),
  ('referral_rate_recharge', '0'),
  ('referral_cooling_days', '7'),
  ('referral_attribution_days', '30'),
  ('referral_payout_min_yuan', '50'),
  ('referral_weekly_cap_yuan', '2000'),
  ('referral_risk_block_score', '30'),
  ('referral_signup_ip_hourly', '5'),
  ('referral_alert_same_ip', '5');
--> statement-breakpoint
-- 7. 邮件（黑金样式，中英两套字；后台「邮件通知」可改）
INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at, preheader, chip, title, button_label, notice, subject_en, preheader_en, chip_en, title_en, body_en, button_label_en, notice_en) VALUES
  ('referral_signup_code', '推广员注册验证码', '【{{brand}}】推广员注册验证码 {{code}}', '你的验证码是 {{code}}，10 分钟内有效。在注册页输入它就能开通推广员。', 1, 1792800000000, '验证码 {{code}}，10 分钟内有效', '推广员', '你的验证码', '', '不是你本人操作？忽略这封邮件即可，没有人能用它开通账号。',
   '[{{brand}}] Referral sign-up code {{code}}', 'Code {{code}}, valid for 10 minutes', 'Referral', 'Your code', 'Your code is {{code}}. It is valid for 10 minutes. Enter it on the sign-up page to open your referral account.', '', 'Not you? Just ignore this email; nobody can open an account with it.'),
  ('referral_welcome', '推广员开通成功', '【{{brand}}】推广员已开通 · 编号 {{code}}', '你的推广编号是 {{code}}，专属链接：{{link}}。顾客点你的链接后 30 天内在主站付款的订单算你的推广。提成在订单交付 7 天后可结算，满 ¥50 每周打款一次。', 1, 1792800000000, '你的专属链接：{{link}}', '推广员', '欢迎成为推广员', '打开推广员后台', '第一次登录推广员后台要绑定手机验证器。请先在后台填好收款账号（修改 24 小时后生效）。',
   '[{{brand}}] Your referral account is open · code {{code}}', 'Your link: {{link}}', 'Referral', 'Welcome aboard', 'Your referral code is {{code}} and your link is {{link}}. Orders paid on the main site within 30 days after a customer clicks your link count as your referrals. Commission becomes payable 7 days after delivery; we pay weekly once you reach ¥50.', 'Open my referral page', 'The first time you sign in you will set up an authenticator app. Add your payout account first (changes take effect after 24 hours).'),
  ('referral_payout_paid', '推广提成已打款', '【{{brand}}】推广提成已打款 ¥{{amount}}', '{{week}} 的推广提成 ¥{{amount}} 已转到你的收款账号 {{account}}，请留意查收。', 1, 1792800000000, '¥{{amount}} 已转出', '推广员', '提成已打款', '查看打款记录', '没收到？请先核对收款账号，再联系客服。',
   '[{{brand}}] Referral commission paid ¥{{amount}}', '¥{{amount}} sent', 'Referral', 'Commission paid', 'Your referral commission for {{week}}, ¥{{amount}}, has been sent to your payout account {{account}}.', 'View payouts', 'Not received? Check your payout account first, then contact support.'),
  ('referral_frozen', '推广员账号已停用', '【{{brand}}】你的推广员账号已停用', '你的推广链接已停止生效，还没打款的提成暂时冻结，由管理员决定是否发放。原因：{{reason}}', 1, 1792800000000, '推广链接已停止生效', '推广员', '推广员账号已停用', '', '有疑问请联系客服。',
   '[{{brand}}] Your referral account has been paused', 'Your referral link no longer works', 'Referral', 'Referral account paused', 'Your referral link has stopped working and unpaid commission is on hold until we decide whether to pay it. Reason: {{reason}}', '', 'Questions? Contact support.')
ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
  SELECT k, l, k, COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-smtp-main-2'), 1 FROM (
    SELECT 'referral_signup_code' AS k, '推广员注册验证码' AS l
    UNION ALL SELECT 'referral_welcome', '推广员开通成功'
    UNION ALL SELECT 'referral_payout_paid', '推广提成已打款'
    UNION ALL SELECT 'referral_frozen', '推广员账号已停用'
  );
