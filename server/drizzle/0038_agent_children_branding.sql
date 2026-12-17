-- 二级代理 + 代理自定义品牌
CREATE TABLE IF NOT EXISTS agent_children (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_agent_id INTEGER NOT NULL,
  child_agent_id INTEGER NOT NULL UNIQUE,
  share_percent TEXT NOT NULL DEFAULT '5',
  last_share_change_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_agent_children_parent ON agent_children(parent_agent_id);

CREATE TABLE IF NOT EXISTS agent_branding (
  agent_id INTEGER PRIMARY KEY,
  logo_url TEXT NOT NULL DEFAULT '',
  shop_name TEXT NOT NULL DEFAULT '',
  contact_info TEXT NOT NULL DEFAULT '',
  primary_color TEXT NOT NULL DEFAULT '#C9A86A',
  updated_at INTEGER NOT NULL DEFAULT 0
);
