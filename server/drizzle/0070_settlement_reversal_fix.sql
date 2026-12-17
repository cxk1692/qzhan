-- 2026-10-20 代理结算扣回修正的数据补丁。
-- 旧版 adminOpenSettlement 把"同周期内计提又作废"的佣金当成退款扣减，并在佣金上
-- 记了 versioned_settlement_id。新版规则下"进过结算单 + 已作废 + 未扣回"会再扣一次，
-- 所以把这些已经按退款处理过的记录标记为已扣回，避免重复扣减。
UPDATE `agent_commissions`
   SET `reversal_included_in` = `versioned_settlement_id`
 WHERE `status` = 'voided'
   AND `versioned_settlement_id` IS NOT NULL
   AND `reversal_included_in` IS NULL
   AND EXISTS (
     SELECT 1 FROM `settlement_items` i
      WHERE i.`settlement_id` = `agent_commissions`.`versioned_settlement_id`
        AND i.`agent_id` = `agent_commissions`.`agent_id`
        AND i.`order_id` = `agent_commissions`.`source_id`
        AND i.`type` = 'refund'
   );
