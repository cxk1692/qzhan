-- 订单交付凭证类型（pool 发货时写入所发券码的类型，前台按类型展示）
ALTER TABLE orders ADD COLUMN delivery_credential_type TEXT NOT NULL DEFAULT '';
