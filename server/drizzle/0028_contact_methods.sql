-- Contact methods for 联系我们 section (admin configurable)
CREATE TABLE contact_methods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- Seed with current hardcoded values
INSERT INTO contact_methods (name, content, link, sort_order, is_enabled, updated_at) VALUES
  ('邮箱', 'support@example.com', 'mailto:support@example.com', 0, 1, 0),
  ('X 官方账号', '见帮助教程置顶', '', 1, 1, 0),
  ('QQ 交流群', '见帮助教程置顶', '', 2, 1, 0);
