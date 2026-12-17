-- 有什么异常」）。aiqq.io 停止零售以后自己不再给店主发任何提醒邮件或 Telegram；跟 Q站 有关的（USDT 收款、收款地址、Q站 订单、
CREATE TABLE IF NOT EXISTS qzhan_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
