-- 券码类型：code 纯卡密 / account 帐密 / link 链接 / text 长文本
ALTER TABLE voucher_codes ADD COLUMN code_type TEXT NOT NULL DEFAULT 'code';
