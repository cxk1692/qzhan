-- 表上问的是：「成为代理有门槛金额（不是免费的），具体金额审核时会告诉你。你是否接受？」（不写具体金额）
-- threshold_answer：'accept' = 接受，'decline' = 暂不接受，NULL = 旧申请（加这个问题之前提交的，没有填）
ALTER TABLE `agent_applications` ADD COLUMN `threshold_answer` text;
