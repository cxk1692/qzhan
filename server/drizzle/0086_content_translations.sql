CREATE TABLE IF NOT EXISTS `content_translations` (
  `kind` text NOT NULL,
  `ref_id` integer NOT NULL,
  `field` text NOT NULL,
  `source_hash` text NOT NULL DEFAULT '',
  `text_en` text NOT NULL DEFAULT '',
  `manual` integer NOT NULL DEFAULT 0,
  `updated_at` integer NOT NULL DEFAULT 0,
  PRIMARY KEY (`kind`, `ref_id`, `field`)
);
--> statement-breakpoint
INSERT OR IGNORE INTO settings (key, value) VALUES ('translate_enabled', '1');
