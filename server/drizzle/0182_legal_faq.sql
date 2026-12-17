-- 2026-10-23 法律文书第二步（清单第 7 项）：AI 客服问答库加三条、两条跟着政策改。
-- 单独一个文件、号排在 0180 后面：问答表 ai_faq 是 0180 建的，新库上 0100 先跑时还没有这张表。
-- AI 客服问答库（清单第 7 项）：退款规则、交付时间、公司信息，数字照《退款与交付政策》v1 第 2、3 条
INSERT INTO ai_faq (question, answer, question_en, answer_en, enabled, sort_order, created_at, updated_at)
SELECT q, a, qe, ae, 1, (SELECT coalesce(max(sort_order), 0) FROM ai_faq) + o, strftime('%s','now') * 1000, strftime('%s','now') * 1000 FROM (
  SELECT 1 AS o, '退款规则' AS q, '数字商品一经交付（卡密已显示或已发送、代充已到账、虚拟卡已开出），原则上不支持无理由退款。可以退款或补发的情况：付款后超过最长交付时间仍未交付；卡密 / 兑换码无效或已被他人使用（交付后 24 小时内申请）；代充未到账或充错账号（72 小时内）；虚拟卡开出后无法使用（24 小时内）；商品与描述明显不符（72 小时内）。申请请发邮件到 support@aiqq.io，标题写「退款 + 订单号」，由人工客服核实，一般 1-3 个工作日。完整规则见《退款与交付政策》：/legal/refund。AI 不能承诺退款。' AS a,
    'Refund rules' AS qe, 'Digital goods are generally not refundable once delivered (code shown or sent, top-up credited, card issued). You can get a refund or replacement if: it is not delivered within the longest delivery time; a code is invalid or was used by someone else (ask within 24 hours of delivery); a top-up did not arrive or went to the wrong account (within 72 hours); a virtual card does not work (within 24 hours); the product is clearly not as described (within 72 hours). Email support@aiqq.io with "Refund + order number" in the subject; a human agent checks it, usually within 1-3 working days. Full rules: Refund & Delivery Policy, /legal/refund. The AI cannot promise refunds.' AS ae
  UNION ALL SELECT 2, '交付时间', '有库存的卡密 / 兑换码：付款确认后即时，通常 1 分钟内；需要补货的：72 小时内；GPT 等 AI 工具代充、虚拟卡开卡：通常 30 分钟内，最长 24 小时；风控审核的订单：审核后交付，通常 24 小时内。账户充值以商品页为准。详见《退款与交付政策》第 2 条：/legal/refund。',
    'Delivery times', 'Codes in stock: right after the payment is confirmed, usually within 1 minute. Codes that need restocking: within 72 hours. GPT and other AI top-ups, virtual cards: usually within 30 minutes, at most 24 hours. Orders under risk review: after the review, usually within 24 hours. Account top-ups: as shown on the product page. See section 2 of the Refund & Delivery Policy: /legal/refund.'
  UNION ALL SELECT 3, '公司信息', 'aiqq.io 由 STARRY AI AGENT LLC（美国怀俄明州有限责任公司）运营，地址 5830 E 2nd St, Ste 7000, Casper, Wyoming 82609, USA。客服邮箱 support@aiqq.io（北京时间 14:00-02:00），隐私问题 privacy@aiqq.io。服务条款 /legal/terms，隐私政策 /legal/privacy，退款与交付政策 /legal/refund。',
    'Company information', 'aiqq.io is operated by STARRY AI AGENT LLC, a Wyoming (USA) limited liability company, 5830 E 2nd St, Ste 7000, Casper, Wyoming 82609, USA. Support: support@aiqq.io (14:00-02:00 Beijing time); privacy questions: privacy@aiqq.io. Terms of Service /legal/terms, Privacy Policy /legal/privacy, Refund & Delivery Policy /legal/refund.'
) WHERE NOT EXISTS (SELECT 1 FROM ai_faq WHERE question = q);
--> statement-breakpoint
-- 原来两条和政策说法不一致（「一般 3 小时内」「酌情处理」）：没被改过的跟着政策改
UPDATE ai_faq SET answer = '有库存的卡密付款确认后即时发货，通常 1 分钟内；需要补货的 72 小时内；代充和开卡通常 30 分钟内、最长 24 小时。交付内容会发到收货邮箱，也能在「查订单」页看到。详见 /legal/refund。',
  answer_en = 'Codes in stock are delivered right after the payment is confirmed, usually within 1 minute; codes that need restocking within 72 hours; top-ups and cards usually within 30 minutes, at most 24 hours. The delivery goes to your email and is also shown on the "Orders" page. See /legal/refund.',
  updated_at = strftime('%s','now') * 1000
WHERE question = '付款后多久发货？' AND answer = '确认收款后系统自动办理，一般 3 小时内发货。交付内容会发到收货邮箱，也能在「查订单」页看到。';
--> statement-breakpoint
UPDATE ai_faq SET answer = '数字商品交付后原则上不支持无理由退款；没按时交付、卡密无效、代充没到账等情况可以退款或补发，有申请时限。规则见《退款与交付政策》：/legal/refund。具体由人工客服核实处理，AI 不能承诺退款。',
  answer_en = 'Digital goods are generally not refundable once delivered. Late delivery, invalid codes, top-ups that did not arrive and similar cases can be refunded or replaced within set time limits; see the Refund & Delivery Policy, /legal/refund. A human agent checks each case; the AI cannot promise refunds.',
  updated_at = strftime('%s','now') * 1000
WHERE question = '能退款吗？' AND answer = '虚拟商品发出后原则上概不退换。具体由人工客服处理，我们会根据情况酌情处理。';
