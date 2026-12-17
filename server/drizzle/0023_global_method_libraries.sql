-- Global method libraries: payment_methods, fulfillment_methods + junctions
-- 商品勾选复用，不再每商品现造。

CREATE TABLE payment_methods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  method_key TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  config_json TEXT NOT NULL DEFAULT '{}',
  bound_instance_key TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE spec_payment_methods (
  spec_id INTEGER NOT NULL,
  payment_method_id INTEGER NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE fulfillment_methods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_delta_yuan INTEGER NOT NULL DEFAULT 0,
  bound_instance_key TEXT NOT NULL DEFAULT '',
  required_fields_json TEXT NOT NULL DEFAULT '[]',
  required_capability TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE spec_fulfillment_methods (
  spec_id INTEGER NOT NULL,
  fulfillment_method_id INTEGER NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- 迁移现有 payment_options 到全局库（按 name+method_key 去重）
INSERT INTO payment_methods (name, method_key, description, bound_instance_key, is_active, sort_order)
SELECT DISTINCT name, method_key, description, bound_instance_key, 1, MIN(sort_order)
FROM payment_options
GROUP BY name, method_key;

-- 建立 spec ↔ payment_method 关联
INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order)
SELECT po.spec_id, pm.id, po.sort_order
FROM payment_options po
JOIN payment_methods pm ON pm.name = po.name AND pm.method_key = po.method_key;

-- 迁移现有 fulfillment_options 到全局库（按 name 去重）
INSERT INTO fulfillment_methods (name, description, price_delta_yuan, bound_instance_key, required_fields_json, required_capability, is_active, sort_order)
SELECT DISTINCT name, description, price_delta_yuan, bound_instance_key, required_fields_json, required_capability, 1, MIN(sort_order)
FROM fulfillment_options
GROUP BY name;

-- 建立 spec ↔ fulfillment_method 关联
INSERT INTO spec_fulfillment_methods (spec_id, fulfillment_method_id, sort_order)
SELECT fo.spec_id, fm.id, fo.sort_order
FROM fulfillment_options fo
JOIN fulfillment_methods fm ON fm.name = fo.name;
