-- 总邀请次数和总上限是不封顶的」；「邀请人暂时不限制」；「保底40就不用了，按实际的一半就好了」；「直接说不封顶」）。谁都能用邮箱在官网参加，拿到邀请链接；被邀请的人在官网开店付款后，
-- 按他前几个月实际付的月费算奖励。账在 aiqq.io 这边（钱和订单都在这里），总控台「拉新返佣」页通过签名消息来看和打款。
-- 说明：docs/refactor/invite-2026-11-09.md；代码：server/src/modules/qzhan_invite.ts。

-- 开店单带的邀请码（下单时有效才记），和这笔钱里月费的部分（实付减开通费，奖励按它算）
ALTER TABLE qzhan_orders ADD COLUMN ref_code TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE qzhan_orders ADD COLUMN fee_yuan TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
-- 总控台每次来取单时带来：这家店的实名（pending / ok / rejected）和实名主体的指纹（总控台的密钥算的，这边反推不出证件号）
ALTER TABLE qzhan_shops ADD COLUMN kyc TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE qzhan_shops ADD COLUMN owner_keys TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE qzhan_outbox ADD COLUMN to_email TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
-- 邀请人：邮箱、邀请码、本人的密钥（只存哈希）、一次性登录链接、同意的规则版本、USDT 收款地址
CREATE TABLE IF NOT EXISTS qzhan_inviters (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,
  secret_hash TEXT NOT NULL,
  login_hash TEXT NOT NULL DEFAULT '',
  login_exp INTEGER NOT NULL DEFAULT 0,
  login_mailed_at INTEGER NOT NULL DEFAULT 0,
  agreed_version INTEGER NOT NULL DEFAULT 0,
  agreed_at INTEGER NOT NULL DEFAULT 0,
  network TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  address_at INTEGER NOT NULL DEFAULT 0,
  blocked TEXT NOT NULL DEFAULT '',
  client_ip TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
-- 一家被邀请的店一行：邀请时的规则（比例、月数、保底、封顶，按分存），已经算了几个月、算进去的月费、奖励合计
CREATE TABLE IF NOT EXISTS qzhan_invites (
  invitee TEXT PRIMARY KEY,
  inviter_id TEXT NOT NULL,
  code TEXT NOT NULL,
  order_id TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  shop_name TEXT NOT NULL DEFAULT '',
  rate_pct INTEGER NOT NULL,
  months_cap INTEGER NOT NULL,
  min_fen INTEGER NOT NULL,
  max_fen INTEGER NOT NULL,
  months REAL NOT NULL DEFAULT 0,
  base_fen INTEGER NOT NULL DEFAULT 0,
  reward_fen INTEGER NOT NULL DEFAULT 0,
  win_end INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'counting',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS qzhan_invites_inviter ON qzhan_invites (inviter_id);
--> statement-breakpoint
-- 每笔算了奖励的官网订单一行：pending 待确认 → ready 可提现 → requested 提现中 → paid 已打款；void 作废
CREATE TABLE IF NOT EXISTS qzhan_invite_rewards (
  order_id TEXT PRIMARY KEY,
  inviter_id TEXT NOT NULL,
  invitee TEXT NOT NULL,
  kind TEXT NOT NULL,
  paid_fen INTEGER NOT NULL,
  base_fen INTEGER NOT NULL,
  reward_fen INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT NOT NULL DEFAULT '',
  payout_id INTEGER,
  created_at INTEGER NOT NULL,
  ready_at INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS qzhan_invite_rewards_inviter ON qzhan_invite_rewards (inviter_id, status);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS qzhan_invite_payouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inviter_id TEXT NOT NULL,
  amount_fen INTEGER NOT NULL,
  network TEXT NOT NULL,
  address TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested',
  usdt TEXT NOT NULL DEFAULT '',
  txid TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  done_at INTEGER
);
