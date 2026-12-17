-- 0063: 虎皮椒（Xunhu Pay）微信支付
INSERT INTO payment_methods (name, method_key, description, bound_instance_key, is_active, sort_order)
SELECT '微信支付', 'xunhu', '微信支付（虎皮椒通道）', '', 0, 50
WHERE NOT EXISTS (SELECT 1 FROM payment_methods WHERE method_key = 'xunhu');
