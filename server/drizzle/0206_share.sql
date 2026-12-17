-- 商品分享 (docs/plans/商品分享-开发清单.md, docs/refactor/phase5-share.md).
-- Only settings: the switch (default off) and the poster's bottom line in both languages.
-- No new tables (no share statistics: the promoter page already shows clicks and orders).
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('share_enabled', '0'),
  ('share_poster_footer', '正品保障 · 自动发货'),
  ('share_poster_footer_en', 'Genuine products · Automatic delivery');
