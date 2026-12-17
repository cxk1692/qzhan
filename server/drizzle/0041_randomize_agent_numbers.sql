-- 现有代理ID随机化（1001-9999），不让看出数量
-- 注意：SQLite 没有好的随机不重复方案，这里用 id 哈希打散
UPDATE agents SET agent_number = CAST(1001 + ((id * 7919) % 8999) AS TEXT) WHERE agent_number IS NOT NULL;
