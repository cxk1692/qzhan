-- 0061: 支付宝手机网站支付（Alipay WAP Pay，官方直连）
INSERT INTO payment_methods (name, method_key, description, bound_instance_key, is_active, sort_order)
SELECT '支付宝', 'alipay_wap', '支付宝手机网页支付（官方直连）', '', 0, 40
WHERE NOT EXISTS (SELECT 1 FROM payment_methods WHERE method_key = 'alipay_wap');
