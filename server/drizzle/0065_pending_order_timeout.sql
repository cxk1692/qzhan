INSERT INTO settings (key, value)
SELECT 'pending_order_timeout_min', '30'
WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'pending_order_timeout_min');
