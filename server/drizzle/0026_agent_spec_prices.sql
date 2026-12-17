-- Agent custom prices for independent pricing
CREATE TABLE agent_spec_prices (
  agent_id INTEGER NOT NULL,
  spec_id INTEGER NOT NULL,
  custom_price_yuan INTEGER NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (agent_id, spec_id)
);
