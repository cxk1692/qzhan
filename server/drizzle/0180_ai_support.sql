-- 2026-10-22 AI 客服（方案：docs/plans/AI客服方案-要点.md，L5）。
-- 问答库、对话、消息三张表；默认设置；问答库第一版 21 条（docs/plans/AI客服-问答库.md）。
CREATE TABLE IF NOT EXISTS ai_faq (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  question_en TEXT NOT NULL DEFAULT '',
  answer_en TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ai_conversations (
  id TEXT PRIMARY KEY,
  ip_hash TEXT NOT NULL DEFAULT '',
  site TEXT NOT NULL DEFAULT 'main',
  lang TEXT NOT NULL DEFAULT 'zh',
  status TEXT NOT NULL DEFAULT 'open',
  turns INTEGER NOT NULL DEFAULT 0,
  flagged INTEGER NOT NULL DEFAULT 0,
  handoff_email TEXT NOT NULL DEFAULT '',
  handoff_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_ai_conversations_last_at ON ai_conversations (last_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ai_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'answer',
  ip_hash TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation ON ai_messages (conversation_id, id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_ai_messages_ip_time ON ai_messages (ip_hash, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_ai_messages_kind_time ON ai_messages (kind, created_at);
--> statement-breakpoint
-- 设置默认值：总开关默认关；用哪家 AI；全站每日上限；按 IP 限速；知识来源。密钥不在这里（后台只写字段）。
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('ai_support_enabled', '0'),
  ('ai_support_provider', 'cf'),
  ('ai_support_daily_max', '200'),
  ('ai_support_ip_per_10min', '20'),
  ('ai_support_ip_per_day', '100'),
  ('ai_support_max_chars', '500'),
  ('ai_support_max_turns', '20'),
  ('ai_support_use_articles', '1'),
  ('ai_support_use_products', '1'),
  ('ai_cf_model', '@cf/qwen/qwen3-30b-a3b-fp8'),
  ('ai_anthropic_model', 'claude-haiku-5-5');
--> statement-breakpoint
-- 问答库第一版（starry 2026-10-21 改定；第 16 条按选项 B：加密保存、只用于本次代充）。
INSERT INTO ai_faq (question, answer, question_en, answer_en, enabled, sort_order, created_at, updated_at)
SELECT q, a, qe, ae, 1, o, strftime('%s','now') * 1000, strftime('%s','now') * 1000 FROM (
  SELECT 1 AS o, '怎么查我的订单？' AS q, '在「查订单」页填下单时的收货邮箱和自己设的查单密码，就能看到进度和交付内容。' AS a, 'How do I check my order?' AS qe, 'On the "Orders" page, enter the email you ordered with and the lookup password you set. You will see the progress and what was delivered.' AS ae
  UNION ALL SELECT 2, '查不到订单怎么办？', '先核对邮箱有没有打错、查单密码是不是下单时设的那个。还是查不到请联系人工客服。', 'I cannot find my order', 'First check that the email is spelled right and the lookup password is the one you set when ordering. If you still cannot find it, contact a human agent.'
  UNION ALL SELECT 3, '查单密码忘了', '请联系人工客服，并提供付款记录。', 'I forgot my lookup password', 'Please contact a human agent and provide your payment record.'
  UNION ALL SELECT 4, '付款后多久发货？', '确认收款后系统自动办理，一般 3 小时内发货。交付内容会发到收货邮箱，也能在「查订单」页看到。', 'How long after payment is it delivered?', 'Once the payment is confirmed the system handles it automatically, usually within 3 hours. The delivery goes to your email and is also shown on the "Orders" page.'
  UNION ALL SELECT 5, '等了很久还没好', '在「查订单」页点「催一下」会加急处理，催过一次后要等一会儿才能再催。', 'I have waited a long time', 'On the "Orders" page tap "Nudge" to speed it up. After one nudge you need to wait a while before nudging again.'
  UNION ALL SELECT 6, '没收到交付邮件', '先看一下垃圾邮件箱；交付内容在「查订单」页也能看到。如果页面提示邮件没送到，请联系人工客服核对邮箱并重发。', 'I did not get the delivery email', 'Check your spam folder first; the delivery is also shown on the "Orders" page. If the page says the email could not be delivered, contact a human agent to check the address and resend.'
  UNION ALL SELECT 7, '支持哪些付款方式？', '微信、支付宝和 USDT，每个商品能用哪几种以下单页显示为准。', 'Which payment methods are supported?', 'WeChat Pay, Alipay and USDT. Which ones a product accepts is shown on its order page.'
  UNION ALL SELECT 8, 'USDT 怎么付？', '按页面显示的网络和地址转账，金额要完整填（小数点后 6 位都要填），否则系统没法自动确认。网络费自己承担，选错网络可能会丢失。', 'How do I pay with USDT?', 'Transfer to the network and address shown on the page. Enter the full amount (all 6 decimals), otherwise the system cannot confirm it automatically. You pay the network fee; the wrong network may lose the funds.'
  UNION ALL SELECT 9, '付了钱状态还是待支付', '一般 2 小时内确认。超过 2 小时请找人工客服，联系时请带上收货邮箱和付款截图。', 'I paid but the status is still "awaiting payment"', 'It is usually confirmed within 2 hours. After 2 hours, contact a human agent with your email and a payment screenshot.'
  UNION ALL SELECT 10, '预订单是什么？', '预订单要在 30 分钟内付款，付款成功后自动发货。', 'What is a pre-order?', 'A pre-order must be paid within 30 minutes. Once paid it is delivered automatically.'
  UNION ALL SELECT 11, '优惠券用不了', '核对券码、有效期和使用条件。有些券绑定了邮箱，要用绑定的邮箱下单。', 'My coupon does not work', 'Check the code, its expiry date and conditions. Some coupons are tied to an email and only work when ordering with that email.'
  UNION ALL SELECT 12, '订单显示优惠审核中', '本单优惠需要人工审核，审核通过后会继续办理，请稍等。', 'My order says the discount is under review', 'The discount on this order needs a manual check. Processing continues once it is approved. Please wait a little.'
  UNION ALL SELECT 13, '办理失败了怎么办？', '订单页会写失败原因。需要重办或退款请联系人工客服，AI 不能承诺退款。', 'The order failed, what now?', 'The order page shows the reason. For a retry or refund, contact a human agent. The AI cannot promise refunds.'
  UNION ALL SELECT 14, '能退款吗？', '虚拟商品发出后原则上概不退换。具体由人工客服处理，我们会根据情况酌情处理。', 'Can I get a refund?', 'Digital goods are generally not refundable once delivered. A human agent handles each case on its merits.'
  UNION ALL SELECT 15, '卡组织换了、卡不能用', '卡组织更换要联系人工客服换新卡。', 'The card network changed and my card does not work', 'When the card network changes, contact a human agent to get a new card.'
  UNION ALL SELECT 16, 'GPT 代充支持什么？', 'ChatGPT 订阅代付，Plus 和 Go 都有，在「我的 → GPT 代充」下单，只需要在下单页提供 session。session 加密保存，只用于本次代充。请不要把 session 发在聊天里。', 'What does the GPT top-up cover?', 'We pay for ChatGPT subscriptions, Plus and Go. Order under "Me → GPT top-up" and provide your session on the order page only. The session is stored encrypted and used only for this top-up. Please never paste a session into the chat.'
  UNION ALL SELECT 17, '一次能下几单？', '同一台设备最多同时有 10 笔没完成的订单（待支付也算）。', 'How many orders can I have at once?', 'One device can have at most 10 unfinished orders at the same time (unpaid ones count).'
  UNION ALL SELECT 18, '怎么做代理？', '在「我的 → 合作中心 → 代理合作」提交申请，3 个工作日内审核，结果发邮件。', 'How do I become an agent?', 'Apply under "Me → Partners → Agent program". Applications are reviewed within 3 working days and the result is emailed.'
  UNION ALL SELECT 19, '怎么做批发？', '在「合作中心 → 批发合作」看联系方式。批发只做卡券。', 'How does wholesale work?', 'See the contact details under "Partners → Wholesale". Wholesale covers vouchers only.'
  UNION ALL SELECT 20, '你们的工作时间？', '北京时间下午 2 点到凌晨 2 点。', 'What are your working hours?', '2 pm to 2 am Beijing time.'
  UNION ALL SELECT 21, '价格是多少？', '以商品页显示的价格为准。', 'How much does it cost?', 'The price shown on the product page is the one that applies.'
) WHERE NOT EXISTS (SELECT 1 FROM ai_faq);
