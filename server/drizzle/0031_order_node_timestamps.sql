-- Order node timestamps for the customer-facing status timeline
ALTER TABLE orders ADD COLUMN paid_at INTEGER;
ALTER TABLE orders ADD COLUMN delivered_at INTEGER;
