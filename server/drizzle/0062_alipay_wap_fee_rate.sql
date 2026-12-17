INSERT INTO settings (key, value)
SELECT 'alipay_wap_fee_rate', '0.02'
WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'alipay_wap_fee_rate');
