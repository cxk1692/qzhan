-- 链上核验的金额容差改成后台设置，默认 0.01 USDT（以前是 max(0.02, 0.5%)，1000U 的单少付 5U 也算对）。
INSERT OR IGNORE INTO settings (key, value) VALUES ('usdt_amount_tolerance', '0.01');
--> statement-breakpoint
-- 付款凭证加索引（lower(trim)），查重不再全表扫。唯一约束等线上核对过没有重复数据再加。
CREATE INDEX IF NOT EXISTS idx_orders_payment_proof_norm ON orders (lower(trim(payment_proof))) WHERE payment_proof IS NOT NULL AND trim(payment_proof) <> '';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_card_applications_payment_proof_norm ON card_applications (lower(trim(payment_proof))) WHERE payment_proof IS NOT NULL AND trim(payment_proof) <> '';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_card_recharges_payment_proof_norm ON card_recharges (lower(trim(payment_proof))) WHERE payment_proof IS NOT NULL AND trim(payment_proof) <> '';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_gpt_subscriptions_payment_proof_norm ON gpt_subscriptions (lower(trim(payment_proof))) WHERE payment_proof IS NOT NULL AND trim(payment_proof) <> '';
