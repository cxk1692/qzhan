-- Agent custom domain for white-label
ALTER TABLE agents ADD COLUMN custom_domain TEXT NOT NULL DEFAULT '';
