ALTER TABLE card_recharges ADD COLUMN amount_cny TEXT NOT NULL DEFAULT '0';
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('alipay_payment_url', 'https://www.alipay.com');
--> statement-breakpoint
UPDATE terms SET value = '充值金额（人民币 ¥）', default_value = '充值金额（人民币 ¥）' WHERE key = 'card.amount_label';
--> statement-breakpoint
UPDATE terms SET value = '填完整卡号和要充的人民币金额，选付款方式后去支付。应付 USDT 会按本单汇率换算成 4 位小数，方便核对。付款确认后金额会到账。', default_value = '填完整卡号和要充的人民币金额，选付款方式后去支付。应付 USDT 会按本单汇率换算成 4 位小数，方便核对。付款确认后金额会到账。' WHERE key = 'card.recharge_desc';
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.alipay_link_label', '付款', '点击链接去支付宝支付', '点击链接去支付宝支付');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.network_label', '付款', '转账网络', '转账网络');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.network_select_hint', '付款', '请务必选对这个网络再转账', '请务必选对这个网络再转账');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('pay.recharge_amount_label', '付款', '充值金额', '充值金额');
--> statement-breakpoint
INSERT OR IGNORE INTO terms (key, group_name, value, default_value) VALUES ('card.recharge_cny_hint', '虚拟卡', '按人民币填写要充的金额，应付 USDT 会按本单汇率自动换算。', '按人民币填写要充的金额，应付 USDT 会按本单汇率自动换算。');
