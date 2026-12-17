-- 0049: voucher_codes 补齐 poolId / contentType / secondaryContent / contentHash（对齐 artifact 新契约）
ALTER TABLE voucher_codes ADD COLUMN pool_id INTEGER;
ALTER TABLE voucher_codes ADD COLUMN content_type TEXT NOT NULL DEFAULT 'code';
ALTER TABLE voucher_codes ADD COLUMN secondary_content TEXT NOT NULL DEFAULT '';
ALTER TABLE voucher_codes ADD COLUMN content_hash TEXT NOT NULL DEFAULT '';
-- 回填 poolId：按 spec_id 匹配到对应的池子
UPDATE voucher_codes SET pool_id = (SELECT id FROM voucher_pools WHERE voucher_pools.spec_id = voucher_codes.spec_id LIMIT 1) WHERE spec_id IS NOT NULL;
-- 回填 content_type：从 code_type 映射（code_type 是旧列名）
UPDATE voucher_codes SET content_type = code_type WHERE code_type IS NOT NULL AND code_type != '';
