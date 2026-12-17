-- Proposal B: 组合下单 (bundle)
-- Add bundleId to orders and card_applications, allowCardAddOn to specs
ALTER TABLE orders ADD COLUMN bundle_id TEXT;
ALTER TABLE card_applications ADD COLUMN bundle_id TEXT;
ALTER TABLE specs ADD COLUMN allow_card_add_on INTEGER NOT NULL DEFAULT 0;
