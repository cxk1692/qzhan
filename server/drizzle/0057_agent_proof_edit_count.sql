-- 代理修改支付凭证次数：每单限改 1 次（orders / card_applications / card_recharges）
ALTER TABLE orders ADD COLUMN proof_edit_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE card_applications ADD COLUMN proof_edit_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE card_recharges ADD COLUMN proof_edit_count INTEGER NOT NULL DEFAULT 0;
