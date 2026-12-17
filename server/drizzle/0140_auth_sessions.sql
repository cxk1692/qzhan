-- 2026-10-22 L3 账号安全：密码 + 动态码登录，HttpOnly 会话（浏览器不再存密钥）。
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  identity_kind TEXT NOT NULL,
  identity_id TEXT NOT NULL,
  scopes TEXT NOT NULL DEFAULT '',
  setup_state TEXT NOT NULL DEFAULT '',
  totp_verified_at INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  ua_summary TEXT NOT NULL DEFAULT '',
  ip_summary TEXT NOT NULL DEFAULT '',
  revoked INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sessions_identity ON sessions (identity_kind, identity_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS auth_credentials (
  identity_kind TEXT NOT NULL,
  identity_id TEXT NOT NULL,
  password_hash TEXT NOT NULL DEFAULT '',
  password_set_at INTEGER,
  totp_secret_enc TEXT NOT NULL DEFAULT '',
  totp_bound_at INTEGER,
  totp_pending_enc TEXT NOT NULL DEFAULT '',
  totp_pending_at INTEGER,
  totp_last_step INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (identity_kind, identity_id)
);
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('auth_session_hours', '12');
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('auth_step_up_minutes', '10');
