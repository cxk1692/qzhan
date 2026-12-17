-- session 只在"等待交给上游"期间保留；已完成 / 已退款 / 已取消 / 被拒 / 超过 7 天的订单一律清空。
-- 之后由定时任务 gpt-session-purge 每小时按同样规则清理。
UPDATE `gpt_subscriptions`
   SET `session_json_enc` = ''
 WHERE `session_json_enc` != ''
   AND (
        `status` IN ('已交付', '已退款', '已取消')
     OR `payment_status` IN ('已拒绝', '已取消')
     OR `fulfillment_status` = '成功'
     OR `created_at` < (CAST(strftime('%s', 'now') AS INTEGER) - 7 * 86400) * 1000
   );
