-- 2026-10-25 商品富文本 + 图片上传 + 横幅和公告（L1 第二段；docs/plans/商品富文本和横幅-开发清单.md）。
-- 三个开关默认关：rich_content_enabled / banners_enabled / uploads_enabled。
-- 旧的 specs.intro / must_read 列不动；没有富文本的商品照旧显示纯文字。
CREATE TABLE IF NOT EXISTS content_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_type TEXT NOT NULL,              -- brand | spec | snippet
  owner_id INTEGER NOT NULL DEFAULT 0,   -- brand / spec id; 0 for a snippet
  field TEXT NOT NULL,                   -- intro | must_read | body (snippet)
  title TEXT NOT NULL DEFAULT '',        -- snippet name (admin only)
  html_zh TEXT NOT NULL DEFAULT '',
  html_en TEXT NOT NULL DEFAULT '',
  text_zh TEXT NOT NULL DEFAULT '',      -- plain text for AI 客服 / search
  text_en TEXT NOT NULL DEFAULT '',
  en_source TEXT NOT NULL DEFAULT 'auto', -- auto | manual
  en_stale INTEGER NOT NULL DEFAULT 0,   -- Chinese changed after the English was made
  zh_hash TEXT NOT NULL DEFAULT '',      -- hash of the Chinese the English was made from
  updated_at INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_content_docs_owner ON content_docs (owner_type, owner_id, field) WHERE owner_type != 'snippet';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS content_doc_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL,
  html_zh TEXT NOT NULL DEFAULT '',
  html_en TEXT NOT NULL DEFAULT '',
  en_source TEXT NOT NULL DEFAULT 'auto',
  saved_at INTEGER NOT NULL,
  saved_by TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_content_doc_versions_doc ON content_doc_versions (doc_id, id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS banners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slot TEXT NOT NULL,                    -- home_carousel | home_notice | category_top | product_top
  slot_ref INTEGER NOT NULL DEFAULT 0,   -- category id / brand id for category_top / product_top; 0 = all
  image_desktop TEXT NOT NULL DEFAULT '',
  image_mobile TEXT NOT NULL DEFAULT '',
  image_en_desktop TEXT NOT NULL DEFAULT '',
  image_en_mobile TEXT NOT NULL DEFAULT '',
  text_zh TEXT NOT NULL DEFAULT '',      -- title / the notice line; also the image's alt text
  text_en TEXT NOT NULL DEFAULT '',
  subtext_zh TEXT NOT NULL DEFAULT '',   -- second line of a text-only carousel card
  subtext_en TEXT NOT NULL DEFAULT '',
  en_source TEXT NOT NULL DEFAULT 'auto',
  link_type TEXT NOT NULL DEFAULT 'none', -- none | spec | brand | category | search | page | external
  link_value TEXT NOT NULL DEFAULT '',
  starts_at INTEGER,                     -- null = no start limit
  ends_at INTEGER,                       -- null = no end
  sites TEXT NOT NULL DEFAULT '["main"]', -- JSON: "main" | "all_agents" | "agent:<id>"
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_banners_slot ON banners (slot, sort_order, id);
--> statement-breakpoint
-- one view / click per device per banner per day
CREATE TABLE IF NOT EXISTS banner_hits (
  day TEXT NOT NULL,
  banner_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  who TEXT NOT NULL,
  PRIMARY KEY (day, banner_id, kind, who)
);
--> statement-breakpoint
-- the GPT card that is written into the home page today becomes the first carousel entry
-- (shown only once banners_enabled = 1; until then the page keeps its built-in card)
INSERT INTO banners (slot, text_zh, text_en, subtext_zh, subtext_en, en_source, link_type, link_value, sites, is_active, sort_order, created_at, updated_at)
SELECT 'home_carousel', 'GPT 代充', 'ChatGPT top-up', 'ChatGPT 订阅代付 · Plus 和 Go 都有', 'ChatGPT subscriptions paid for you · Plus and Go', 'manual', 'search', 'ChatGPT', '["main","all_agents"]', 1, 0, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM banners);
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('rich_content_enabled', '0'),
  ('banners_enabled', '0'),
  ('uploads_enabled', '0');
