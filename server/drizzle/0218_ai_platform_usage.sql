-- Counted before the model is called, in one statement, so parallel requests can't slip past it; no action writes or deletes it,
-- so an owner can't reset it (ai_messages can be emptied by the 30-day purge and only counts what finished).
CREATE TABLE IF NOT EXISTS ai_platform_usage (
  day TEXT PRIMARY KEY NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0,
  flagged INTEGER NOT NULL DEFAULT 0
);
