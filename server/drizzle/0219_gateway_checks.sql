-- 第 9 次核对 G (2026-11-09): payments we could not check with the gateway yet (ZPay / 虎皮椒 / BBpay).
-- A 「paid」 notice with a good signature whose 查单 failed (why = confirm_failed) or that the gateway did not call paid yet (says_unpaid), and an
-- unpaid order the timeout could not ask about (cancel_check). The jobs process asks again every few minutes for an hour; while a row is open the
-- order is never cancelled for time. state: open → done (paid, or the gateway says unpaid) / forged (still denied 10 minutes on) / gave_up (an hour
-- without an answer: the owner's 「要处理」, with 「再查一次」).
CREATE TABLE IF NOT EXISTS gateway_checks (
  order_id TEXT PRIMARY KEY NOT NULL,
  gateway TEXT NOT NULL,
  instance_key TEXT NOT NULL DEFAULT '',
  why TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open',
  notice_amount TEXT NOT NULL DEFAULT '',
  notice_trade_no TEXT NOT NULL DEFAULT '',
  tries INTEGER NOT NULL DEFAULT 0,
  last_reason TEXT NOT NULL DEFAULT '',
  first_at INTEGER NOT NULL,
  next_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS gateway_checks_due ON gateway_checks (state, next_at);
