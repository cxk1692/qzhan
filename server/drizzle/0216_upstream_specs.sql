-- 上游没货、余额不够时自动下架（paused = 1），好了自动恢复；店主自己下架的 paused = 0，不会被自动上架。
CREATE TABLE IF NOT EXISTS upstream_specs (
  spec_id INTEGER PRIMARY KEY,
  instance_key TEXT NOT NULL,
  upstream_spec_id INTEGER NOT NULL,
  upstream_brand TEXT NOT NULL DEFAULT '',
  unit_usdt TEXT NOT NULL DEFAULT '',
  stock INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0,
  pause_reason TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
-- 供货方这边：一个批发商账户接在哪家店上，一个供货码只给一家店用，不然两家店共用余额和订单。
ALTER TABLE wholesalers ADD COLUMN bound_shop TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE wholesalers ADD COLUMN bound_shop_name TEXT NOT NULL DEFAULT '';
