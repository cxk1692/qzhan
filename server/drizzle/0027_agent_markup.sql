-- Agent markup tracking
ALTER TABLE orders ADD COLUMN agent_markup_yuan INTEGER NOT NULL DEFAULT 0;
