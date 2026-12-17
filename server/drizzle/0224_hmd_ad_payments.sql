-- 货名单广告单独入账。同一申请只创建一个 Checkout，付款不能用于开店、续费或分成。
CREATE TABLE IF NOT EXISTS hmd_ad_payments (
  id TEXT PRIMARY KEY NOT NULL,
  slot TEXT NOT NULL,
  days INTEGER NOT NULL,
  fen INTEGER NOT NULL,
  status TEXT NOT NULL,
  session TEXT UNIQUE,
  pi TEXT UNIQUE,
  checkout TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  checked_at INTEGER NOT NULL DEFAULT 0,
  paid_at INTEGER NOT NULL DEFAULT 0,
  refunded_fen INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
