-- Agent customizable contact info: Twitter, QQ, Email (default empty, agents fill their own)
ALTER TABLE agents ADD COLUMN brand_twitter TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE agents ADD COLUMN brand_qq TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE agents ADD COLUMN brand_email TEXT NOT NULL DEFAULT '';
