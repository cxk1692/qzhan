-- 商品主图 (B 端, 2026-10-31): one large picture or GIF per product (brand), shown at the top of the product in the
-- single-page shop and the classic shop. Every plan has it; '' = none.
ALTER TABLE brands ADD COLUMN cover_url TEXT NOT NULL DEFAULT '';
