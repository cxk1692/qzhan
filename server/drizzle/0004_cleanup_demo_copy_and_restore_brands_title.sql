UPDATE brands SET name = REPLACE(name, 'TEST-', '') WHERE name LIKE 'TEST-%';
--> statement-breakpoint
UPDATE specs SET name = REPLACE(name, 'TEST-', '') WHERE name LIKE 'TEST-%';
--> statement-breakpoint
UPDATE articles SET title = REPLACE(title, 'TEST-', '') WHERE title LIKE 'TEST-%';
--> statement-breakpoint
UPDATE voucher_pools SET name = REPLACE(name, 'TEST-', '') WHERE name LIKE 'TEST-%';
--> statement-breakpoint
UPDATE agents SET name = '示例代理', ref_code = 'AGENT01', link = '?ref=AGENT01' WHERE ref_code = 'TESTAGENT';
--> statement-breakpoint
UPDATE coupons SET code = 'SAVE146' WHERE code = 'TEST146';
--> statement-breakpoint
UPDATE orders SET coupon_code = 'SAVE146' WHERE coupon_code = 'TEST146';
--> statement-breakpoint
UPDATE card_registry SET holder_name = '李小明' WHERE holder_name = 'TEST USER';
--> statement-breakpoint
UPDATE orders SET delivery_credential = REPLACE(delivery_credential, 'TEST-', '') WHERE delivery_credential LIKE 'TEST-%';
--> statement-breakpoint
UPDATE orders SET brand_name = REPLACE(brand_name, 'TEST-', ''), spec_name = REPLACE(spec_name, 'TEST-', ''), snapshot_json = REPLACE(snapshot_json, 'TEST-', '') WHERE brand_name LIKE 'TEST-%' OR spec_name LIKE 'TEST-%' OR snapshot_json LIKE '%TEST-%';
--> statement-breakpoint
UPDATE terms SET value = '全部品牌', default_value = '全部品牌' WHERE key = 'shop.brands_title';
--> statement-breakpoint
UPDATE settings SET value = 'V2' WHERE key = 'app_version' AND value = 'V2 演示版';
--> statement-breakpoint
UPDATE api_instances SET name = REPLACE(name, '（演示）', '') WHERE name LIKE '%演示%';
