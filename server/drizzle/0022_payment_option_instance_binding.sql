-- Payment method instance binding
ALTER TABLE payment_options ADD COLUMN bound_instance_key TEXT NOT NULL DEFAULT '';
