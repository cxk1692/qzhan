-- 订单表加 ip 字段：记录下单时的客户端 IP，用于防滥用（同 IP/设备最多 5 笔未完成订单）
ALTER TABLE orders ADD COLUMN ip TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_orders_ip ON orders(ip);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_orders_device_code ON orders(device_code);
