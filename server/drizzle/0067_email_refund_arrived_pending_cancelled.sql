-- 2026-10-19: 新增退款到账和待支付超时取消邮件模板
INSERT INTO email_templates (key, name, subject, body, version, updated_at) VALUES
('refund_arrived', '退款到账通知', '订单 {{order_id}} 退款已到账', '你好，订单 {{order_id}} 的退款 {{amount}} 元已到账，退款已原路返回，请查收。', 1, 1791600000000),
('pending_order_cancelled', '待支付订单超时取消', '订单 {{order_id}} 已超时取消', '你好，订单 {{order_id}} 因超时未支付已自动取消。24 小时内你可以在查单页点击去支付重新激活订单。', 1, 1791600000000)
ON CONFLICT(key) DO NOTHING;

INSERT INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled) VALUES
('refund_arrived', '退款已到账', 'refund_arrived', 'email-mock-main', 1),
('pending_order_cancelled', '待支付订单超时取消', 'pending_order_cancelled', 'email-mock-main', 1)
ON CONFLICT(event_key) DO NOTHING;
