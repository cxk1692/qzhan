INSERT INTO settings (key, value)
SELECT 'xunhu_fee_rate', '0.03'
WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'xunhu_fee_rate');
