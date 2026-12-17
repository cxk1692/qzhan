-- 2026-10-20 二级成交时一级拿差价：同一笔订单会有两条有效佣金（二级一条、一级一条）。
-- 防重复计提的唯一约束从"每单一条"改为"每单每个代理一条"。
DROP INDEX IF EXISTS `agent_commissions_live_source`;
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_commissions_live_source_agent` ON `agent_commissions` (`source_kind`, `source_id`, `agent_id`) WHERE `status` = 'accrued';
--> statement-breakpoint
-- 2026-10-20 二级代理推广码改为 3 位数字（与一级相同，规格 agent1.com/r/888）。
-- 以前二级码生成成 "C…" 长串，而下单归属、前端识别、点击记录、结算单生成都只认 3 位数字，
-- 所以二级链接从来没能归属过订单。这里给现有二级换成未占用、不在冷却/禁用中的 3 位码。
WITH RECURSIVE nums(n) AS (SELECT 100 UNION ALL SELECT n + 1 FROM nums WHERE n < 999),
free AS (
  SELECT CAST(n AS TEXT) AS code, ROW_NUMBER() OVER (ORDER BY (n * 7919) % 900, n) AS rn
    FROM nums
   WHERE CAST(n AS TEXT) NOT IN (SELECT `ref_code` FROM `agents`)
     AND CAST(n AS TEXT) NOT IN (
       SELECT `code` FROM `agent_code_history`
        WHERE `status` = 'disabled'
           OR (`status` = 'cooldown' AND `cooldown_until` > CAST(strftime('%s', 'now') AS INTEGER) * 1000)
     )
),
kids AS (
  SELECT a.`id`, ROW_NUMBER() OVER (ORDER BY a.`id`) AS rn
    FROM `agents` a JOIN `agent_children` c ON c.`child_agent_id` = a.`id`
   WHERE a.`ref_code` NOT GLOB '[0-9][0-9][0-9]'
)
UPDATE `agents`
   SET `ref_code` = (SELECT f.code FROM free f JOIN kids k ON k.rn = f.rn WHERE k.`id` = `agents`.`id`)
 WHERE `id` IN (SELECT `id` FROM kids);
