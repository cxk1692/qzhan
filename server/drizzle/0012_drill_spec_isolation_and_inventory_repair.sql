INSERT INTO specs (brand_id, name, description, intro, must_read, price_yuan, inventory_mode, inventory_qty, low_stock_threshold, usdt_rule, fixed_rate, is_sellable, is_featured, sort_order)
SELECT (SELECT id FROM brands ORDER BY id LIMIT 1), '内部演练规格（不售卖）', '故障演练专用内部规格，永不上架', '', '', 10, 'manual', 100000, 0, 'global', NULL, 0, 0, 999
WHERE NOT EXISTS (SELECT 1 FROM specs WHERE name = '内部演练规格（不售卖）');
--> statement-breakpoint
INSERT INTO fulfillment_options (spec_id, name, description, price_delta_yuan, bound_instance_key, required_fields_json, sort_order)
SELECT s.id, '演练办理方式', '故障演练专用', 0, 'mock-login-pay', '[]', 1 FROM specs s
WHERE s.name = '内部演练规格（不售卖）'
AND NOT EXISTS (SELECT 1 FROM fulfillment_options f WHERE f.spec_id = s.id);
--> statement-breakpoint
INSERT INTO payment_options (spec_id, name, description, method_key, sort_order)
SELECT s.id, 'USDT（演练）', '故障演练专用', 'usdt', 1 FROM specs s
WHERE s.name = '内部演练规格（不售卖）'
AND NOT EXISTS (SELECT 1 FROM payment_options p WHERE p.spec_id = s.id);
--> statement-breakpoint
INSERT INTO spec_automations (spec_id, flow_id, attach_order, failure_policy)
SELECT s.id, f.id, 1, 'manual' FROM specs s, automation_flows f
WHERE s.name = '内部演练规格（不售卖）' AND f.key = 'flow-main'
AND NOT EXISTS (SELECT 1 FROM spec_automations a WHERE a.spec_id = s.id AND a.flow_id = f.id);
