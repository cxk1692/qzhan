-- Agent application contact platform (twitter/qq/telegram)
ALTER TABLE agent_applications ADD COLUMN contact_type TEXT NOT NULL DEFAULT '';
