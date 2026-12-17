-- 0050: card_applications 加身份证号 AES 加密列（可取回，用于人工开卡）
-- 现有数据该列为空（完整号码已永久丢失，只对新订单生效）
ALTER TABLE card_applications ADD COLUMN id_number_enc TEXT NOT NULL DEFAULT '';
