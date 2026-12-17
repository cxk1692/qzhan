-- 2026-10-22 代理后台隔离（代理后台权限清单第 1 步）：
-- 代理「是不是我的单」以后只认 agent_id。以前 agent_id 为空时按 3 位推广码回退匹配，
-- 推广码 30 天冷却后可以给新代理，旧单就会漏给新代理。
-- 这里把 agent_id 为空、但 agent_ref 是 3 位码的旧行按「这条记录创建那一刻谁持有这个码」补上：
--   1. audit_log 里的 agent.code_assigned（谁、什么时候拿到哪个码；拿到新码即放弃旧码）；
--   2. 没有分配记录的现持有人：从上一位放弃（agent_code_history 冷却开始时间）起持有；
--   3. agent_code_history 里的上一位持有人（没有分配记录时）：放弃之前一直持有。
-- 补不上的（码从没登记过持有人、或创建时间落在两任持有人之间的空档）保持 NULL：
-- 这些单从此不在任何代理后台出现，后台（管理员）照常能看到，agent_ref 原样保留。
WITH assigned AS (
  SELECT CAST(substr(`target`, 7) AS INTEGER) AS agent_id,
         json_extract(`detail_json`, '$.code') AS code,
         `created_at` AS from_ts
    FROM `audit_log`
   WHERE `action` = 'agent.code_assigned'
     AND `target` GLOB 'agent:[0-9]*'
     AND json_extract(`detail_json`, '$.code') GLOB '[0-9][0-9][0-9]'
),
holds AS (
  SELECT agent_id, code, from_ts,
         COALESCE(LEAD(from_ts) OVER (PARTITION BY agent_id ORDER BY from_ts), 9223372036854775807) AS to_ts
    FROM assigned
  UNION ALL
  SELECT a.`id`, a.`ref_code`,
         COALESCE((SELECT CASE WHEN h.`agent_id` = a.`id` THEN 0
                               WHEN h.`status` = 'cooldown' THEN h.`cooldown_until` - 30 * 86400000
                               ELSE h.`created_at` END
                     FROM `agent_code_history` h WHERE h.`code` = a.`ref_code`), 0),
         9223372036854775807
    FROM `agents` a
   WHERE a.`ref_code` GLOB '[0-9][0-9][0-9]'
     AND NOT EXISTS (SELECT 1 FROM assigned s WHERE s.agent_id = a.`id` AND s.code = a.`ref_code`)
  UNION ALL
  SELECT h.`agent_id`, h.`code`, 0,
         CASE WHEN h.`status` = 'cooldown' THEN h.`cooldown_until` - 30 * 86400000 ELSE h.`created_at` END
    FROM `agent_code_history` h
   WHERE h.`agent_id` IS NOT NULL
     AND h.`code` GLOB '[0-9][0-9][0-9]'
     AND NOT EXISTS (SELECT 1 FROM assigned s WHERE s.agent_id = h.`agent_id` AND s.code = h.`code`)
     AND NOT EXISTS (SELECT 1 FROM `agents` a WHERE a.`id` = h.`agent_id` AND a.`ref_code` = h.`code`)
)
UPDATE `orders`
   SET `agent_id` = (SELECT x.agent_id FROM holds x WHERE x.code = `orders`.`agent_ref` AND `orders`.`created_at` >= x.from_ts AND `orders`.`created_at` < x.to_ts ORDER BY x.from_ts DESC LIMIT 1)
 WHERE `agent_id` IS NULL AND `agent_ref` GLOB '[0-9][0-9][0-9]';
--> statement-breakpoint
WITH assigned AS (
  SELECT CAST(substr(`target`, 7) AS INTEGER) AS agent_id,
         json_extract(`detail_json`, '$.code') AS code,
         `created_at` AS from_ts
    FROM `audit_log`
   WHERE `action` = 'agent.code_assigned'
     AND `target` GLOB 'agent:[0-9]*'
     AND json_extract(`detail_json`, '$.code') GLOB '[0-9][0-9][0-9]'
),
holds AS (
  SELECT agent_id, code, from_ts,
         COALESCE(LEAD(from_ts) OVER (PARTITION BY agent_id ORDER BY from_ts), 9223372036854775807) AS to_ts
    FROM assigned
  UNION ALL
  SELECT a.`id`, a.`ref_code`,
         COALESCE((SELECT CASE WHEN h.`agent_id` = a.`id` THEN 0
                               WHEN h.`status` = 'cooldown' THEN h.`cooldown_until` - 30 * 86400000
                               ELSE h.`created_at` END
                     FROM `agent_code_history` h WHERE h.`code` = a.`ref_code`), 0),
         9223372036854775807
    FROM `agents` a
   WHERE a.`ref_code` GLOB '[0-9][0-9][0-9]'
     AND NOT EXISTS (SELECT 1 FROM assigned s WHERE s.agent_id = a.`id` AND s.code = a.`ref_code`)
  UNION ALL
  SELECT h.`agent_id`, h.`code`, 0,
         CASE WHEN h.`status` = 'cooldown' THEN h.`cooldown_until` - 30 * 86400000 ELSE h.`created_at` END
    FROM `agent_code_history` h
   WHERE h.`agent_id` IS NOT NULL
     AND h.`code` GLOB '[0-9][0-9][0-9]'
     AND NOT EXISTS (SELECT 1 FROM assigned s WHERE s.agent_id = h.`agent_id` AND s.code = h.`code`)
     AND NOT EXISTS (SELECT 1 FROM `agents` a WHERE a.`id` = h.`agent_id` AND a.`ref_code` = h.`code`)
)
UPDATE `card_applications`
   SET `agent_id` = (SELECT x.agent_id FROM holds x WHERE x.code = `card_applications`.`agent_ref` AND `card_applications`.`created_at` >= x.from_ts AND `card_applications`.`created_at` < x.to_ts ORDER BY x.from_ts DESC LIMIT 1)
 WHERE `agent_id` IS NULL AND `agent_ref` GLOB '[0-9][0-9][0-9]';
--> statement-breakpoint
WITH assigned AS (
  SELECT CAST(substr(`target`, 7) AS INTEGER) AS agent_id,
         json_extract(`detail_json`, '$.code') AS code,
         `created_at` AS from_ts
    FROM `audit_log`
   WHERE `action` = 'agent.code_assigned'
     AND `target` GLOB 'agent:[0-9]*'
     AND json_extract(`detail_json`, '$.code') GLOB '[0-9][0-9][0-9]'
),
holds AS (
  SELECT agent_id, code, from_ts,
         COALESCE(LEAD(from_ts) OVER (PARTITION BY agent_id ORDER BY from_ts), 9223372036854775807) AS to_ts
    FROM assigned
  UNION ALL
  SELECT a.`id`, a.`ref_code`,
         COALESCE((SELECT CASE WHEN h.`agent_id` = a.`id` THEN 0
                               WHEN h.`status` = 'cooldown' THEN h.`cooldown_until` - 30 * 86400000
                               ELSE h.`created_at` END
                     FROM `agent_code_history` h WHERE h.`code` = a.`ref_code`), 0),
         9223372036854775807
    FROM `agents` a
   WHERE a.`ref_code` GLOB '[0-9][0-9][0-9]'
     AND NOT EXISTS (SELECT 1 FROM assigned s WHERE s.agent_id = a.`id` AND s.code = a.`ref_code`)
  UNION ALL
  SELECT h.`agent_id`, h.`code`, 0,
         CASE WHEN h.`status` = 'cooldown' THEN h.`cooldown_until` - 30 * 86400000 ELSE h.`created_at` END
    FROM `agent_code_history` h
   WHERE h.`agent_id` IS NOT NULL
     AND h.`code` GLOB '[0-9][0-9][0-9]'
     AND NOT EXISTS (SELECT 1 FROM assigned s WHERE s.agent_id = h.`agent_id` AND s.code = h.`code`)
     AND NOT EXISTS (SELECT 1 FROM `agents` a WHERE a.`id` = h.`agent_id` AND a.`ref_code` = h.`code`)
)
UPDATE `card_recharges`
   SET `agent_id` = (SELECT x.agent_id FROM holds x WHERE x.code = `card_recharges`.`agent_ref` AND `card_recharges`.`created_at` >= x.from_ts AND `card_recharges`.`created_at` < x.to_ts ORDER BY x.from_ts DESC LIMIT 1)
 WHERE `agent_id` IS NULL AND `agent_ref` GLOB '[0-9][0-9][0-9]';
--> statement-breakpoint
WITH assigned AS (
  SELECT CAST(substr(`target`, 7) AS INTEGER) AS agent_id,
         json_extract(`detail_json`, '$.code') AS code,
         `created_at` AS from_ts
    FROM `audit_log`
   WHERE `action` = 'agent.code_assigned'
     AND `target` GLOB 'agent:[0-9]*'
     AND json_extract(`detail_json`, '$.code') GLOB '[0-9][0-9][0-9]'
),
holds AS (
  SELECT agent_id, code, from_ts,
         COALESCE(LEAD(from_ts) OVER (PARTITION BY agent_id ORDER BY from_ts), 9223372036854775807) AS to_ts
    FROM assigned
  UNION ALL
  SELECT a.`id`, a.`ref_code`,
         COALESCE((SELECT CASE WHEN h.`agent_id` = a.`id` THEN 0
                               WHEN h.`status` = 'cooldown' THEN h.`cooldown_until` - 30 * 86400000
                               ELSE h.`created_at` END
                     FROM `agent_code_history` h WHERE h.`code` = a.`ref_code`), 0),
         9223372036854775807
    FROM `agents` a
   WHERE a.`ref_code` GLOB '[0-9][0-9][0-9]'
     AND NOT EXISTS (SELECT 1 FROM assigned s WHERE s.agent_id = a.`id` AND s.code = a.`ref_code`)
  UNION ALL
  SELECT h.`agent_id`, h.`code`, 0,
         CASE WHEN h.`status` = 'cooldown' THEN h.`cooldown_until` - 30 * 86400000 ELSE h.`created_at` END
    FROM `agent_code_history` h
   WHERE h.`agent_id` IS NOT NULL
     AND h.`code` GLOB '[0-9][0-9][0-9]'
     AND NOT EXISTS (SELECT 1 FROM assigned s WHERE s.agent_id = h.`agent_id` AND s.code = h.`code`)
     AND NOT EXISTS (SELECT 1 FROM `agents` a WHERE a.`id` = h.`agent_id` AND a.`ref_code` = h.`code`)
)
UPDATE `gpt_subscriptions`
   SET `agent_id` = (SELECT x.agent_id FROM holds x WHERE x.code = `gpt_subscriptions`.`agent_ref` AND `gpt_subscriptions`.`created_at` >= x.from_ts AND `gpt_subscriptions`.`created_at` < x.to_ts ORDER BY x.from_ts DESC LIMIT 1)
 WHERE `agent_id` IS NULL AND `agent_ref` GLOB '[0-9][0-9][0-9]';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_orders_agent_id ON `orders` (`agent_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_card_applications_agent_id ON `card_applications` (`agent_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_card_recharges_agent_id ON `card_recharges` (`agent_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_gpt_subscriptions_agent_id ON `gpt_subscriptions` (`agent_id`, `created_at`);
