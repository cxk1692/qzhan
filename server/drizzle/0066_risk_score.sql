-- 0066: 风控风险评分（2026-10-19）
-- 订单风险分和原因，用于延迟验收和高风险拦截
ALTER TABLE orders ADD COLUMN risk_score INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN risk_reasons TEXT NOT NULL DEFAULT '[]';

INSERT INTO settings (key, value)
SELECT 'risk_score_threshold', '50'
WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'risk_score_threshold');
