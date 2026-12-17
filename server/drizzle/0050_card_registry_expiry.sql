-- 0050: card_registry 加 expiry（人工发卡录入有效期；CVV 仅用于邮件、不入库）
ALTER TABLE card_registry ADD COLUMN expiry TEXT NOT NULL DEFAULT '';
