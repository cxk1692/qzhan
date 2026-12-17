ALTER TABLE specs ADD COLUMN is_featured INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE orders ADD COLUMN payment_proof TEXT;
--> statement-breakpoint
CREATE TABLE card_applications (
  id TEXT PRIMARY KEY,
  holder_name TEXT NOT NULL,
  id_number_hash TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  lookup_secret_hash TEXT NOT NULL DEFAULT '',
  first_topup_usd TEXT NOT NULL DEFAULT '5',
  due_yuan TEXT NOT NULL DEFAULT '0',
  usdt_amount TEXT,
  usdt_rate TEXT,
  payment_method TEXT NOT NULL DEFAULT '',
  payment_name TEXT NOT NULL DEFAULT '',
  payment_proof TEXT,
  status TEXT NOT NULL,
  card_last4 TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE card_recharges (
  id TEXT PRIMARY KEY,
  card_number TEXT NOT NULL,
  card_last4 TEXT NOT NULL DEFAULT '',
  amount_usd TEXT NOT NULL,
  due_yuan TEXT NOT NULL DEFAULT '0',
  usdt_amount TEXT,
  usdt_rate TEXT,
  payment_method TEXT NOT NULL DEFAULT '',
  payment_name TEXT NOT NULL DEFAULT '',
  payment_proof TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
UPDATE specs SET is_featured = 1 WHERE id = 1;
--> statement-breakpoint
UPDATE brands SET is_featured = 1 WHERE id = 1;
--> statement-breakpoint
UPDATE brands SET is_featured = 0 WHERE id = 2;
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('usdt_address', '0x1d659c8dc2dcf75098fe82e7110a23b0d71e15e6');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('usdt_network', 'Plasma 网络');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('alipay_receiver', '支付宝收款');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('alipay_note', '付款时请备注你的收货邮箱，方便我们对上这一单。');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('detail.go_pay', '详情', '去支付', '去支付');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.title', '付款', '付款', '付款');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.back', '付款', '返回修改', '返回修改');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.summary_title', '付款', '订单内容', '订单内容');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.usdt_address_label', '付款', '收款地址', '收款地址');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.usdt_amount_label', '付款', '应付 USDT', '应付 USDT');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.copy', '付款', '复制', '复制');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.copied', '付款', '已复制', '已复制');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.network_warn_title', '付款', '转账前请确认', '转账前请确认');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.network_warn', '付款', '请选对网络；网络费用需要你自己承担；选错网络或填错地址，可能会丢失这笔 USDT。', '请选对网络；网络费用需要你自己承担；选错网络或填错地址，可能会丢失这笔 USDT。');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.proof_usdt_label', '付款', '交易哈希 / 付款凭证', '交易哈希 / 付款凭证');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.proof_usdt_placeholder', '付款', '转账完成后，把交易哈希粘贴到这里', '转账完成后，把交易哈希粘贴到这里');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.proof_alipay_label', '付款', '支付宝订单号 / 付款凭证', '支付宝订单号 / 付款凭证');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.proof_alipay_placeholder', '付款', '付款完成后，把支付宝订单号填到这里', '付款完成后，把支付宝订单号填到这里');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.alipay_receiver_label', '付款', '收款信息', '收款信息');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.qr_placeholder', '付款', '收款码会在这里显示，付款时请备注收货邮箱。', '收款码会在这里显示，付款时请备注收货邮箱。');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.submit_order', '付款', '提交订单', '提交订单');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.proof_required', '付款', '请先填写付款凭证，再提交订单。', '请先填写付款凭证，再提交订单。');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.submitted_title', '付款', '订单已提交', '订单已提交');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.submitted_desc', '付款', '我们收到付款凭证后会确认收款，确认后会自动办理。你可以去查订单页看进度。', '我们收到付款凭证后会确认收款，确认后会自动办理。你可以去查订单页看进度。');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.view_order', '付款', '去查订单', '去查订单');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.rate_label', '付款', '本单汇率', '本单汇率');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('card.email_label', '虚拟卡', '收货邮箱', '收货邮箱');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('card.after_pay_note', '虚拟卡', '付款确认后，我们会自动为你开卡，并把完整卡号和卡详情发到你的邮箱。请确认邮箱填对。', '付款确认后，我们会自动为你开卡，并把完整卡号和卡详情发到你的邮箱。请确认邮箱填对。');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('card.apply_desc', '虚拟卡', '开卡费 ¥30，第一次开通至少充 $5。填好资料、完成付款并提交后，付款确认通过会自动开卡，完整卡号会发到你的邮箱。', '开卡费 ¥30，第一次开通至少充 $5。填好资料、完成付款并提交后，付款确认通过会自动开卡，完整卡号会发到你的邮箱。');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('card.apply_btn', '虚拟卡', '去支付', '去支付');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('card.apply_ok', '虚拟卡', '申请已提交，付款确认后会自动开卡，卡详情会发到你的邮箱。', '申请已提交，付款确认后会自动开卡，卡详情会发到你的邮箱。');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('card.recharge_desc', '虚拟卡', '填完整卡号和要充的金额，选付款方式后去支付。付款确认后金额会到账。', '填完整卡号和要充的金额，选付款方式后去支付。付款确认后金额会到账。');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('card.recharge_btn', '虚拟卡', '去支付', '去支付');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('card.recharge_ok', '虚拟卡', '充值申请已提交，付款确认后会到账。', '充值申请已提交，付款确认后会到账。');
--> statement-breakpoint
UPDATE terms SET value = '开卡费 ¥30，第一次开通至少充 $5。填好资料、完成付款并提交后，付款确认通过会自动开卡，完整卡号会发到你的邮箱。', default_value = '开卡费 ¥30，第一次开通至少充 $5。填好资料、完成付款并提交后，付款确认通过会自动开卡，完整卡号会发到你的邮箱。' WHERE key = 'card.apply_desc';
--> statement-breakpoint
UPDATE terms SET value = '去支付', default_value = '去支付' WHERE key = 'card.apply_btn';
--> statement-breakpoint
UPDATE terms SET value = '申请已提交，付款确认后会自动开卡，卡详情会发到你的邮箱。', default_value = '申请已提交，付款确认后会自动开卡，卡详情会发到你的邮箱。' WHERE key = 'card.apply_ok';
--> statement-breakpoint
UPDATE terms SET value = '充值申请已提交，付款确认后会到账。', default_value = '充值申请已提交，付款确认后会到账。' WHERE key = 'card.recharge_ok';
--> statement-breakpoint
UPDATE terms SET value = '去支付', default_value = '去支付' WHERE key = 'card.recharge_btn';
