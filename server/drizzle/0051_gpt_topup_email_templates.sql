-- GPT 代充业务邮件模板（下单确认 / 代充成功 / 代充失败 / 需人工验证）
-- 模板 key 固定，幂等：已存在则跳过，不覆盖线上已改版本。

INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at)
VALUES (
'gpt_order_created',
'GPT 代充下单确认',
'订单 {{order_id}} 已提交，就差付款了',
'你好，你的 GPT 代充订单已经收到了，先跟你对一下信息。

订单号：{{order_id}}
套餐：{{plan_name}}
代充账号：{{email}}
应付金额：¥{{due_yuan}}

这单现在是待支付状态，付完款我们这边就会开始帮你代充。付款的时候记得核对好金额，USDT 的话网络也要选对，转错了可就找不回来了。

付款成功后一般几分钟内就开工，要是碰到排队或者需要你配合的地方，客服会主动来找你，你不用盯着。',
1,
strftime('%s', 'now') * 1000
);
--> statement-breakpoint
INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at)
VALUES (
'gpt_subscription_succeeded',
'GPT 代充成功通知',
'你的 {{plan_name}} 已经开通好啦',
'好消息，你的 GPT 订阅已经成功开通，现在就能用了。

订单号：{{order_id}}
套餐：{{plan_name}}
账号：{{target_email}}

直接用这个账号登录 ChatGPT 就能看到会员权益。顺带跟你说一声，自动续费我们已经帮你关掉了，到期之前不会再扣你一分钱，想续的时候再来找我们就行。

要是登录之后发现会员没生效，先退出重新登录一次试试，大部分情况这样就好了。还不行的话直接找客服，我们来处理。',
1,
strftime('%s', 'now') * 1000
);
--> statement-breakpoint
INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at)
VALUES (
'gpt_subscription_failed',
'GPT 代充失败通知',
'很抱歉，订单 {{order_id}} 这次没能代充成功',
'抱歉，要跟你说个坏消息，你的 GPT 代充这次没能成功。

订单号：{{order_id}}
套餐：{{plan_name}}
失败原因：{{error_message}}

钱的事你放心，这单我们会给你全额退款，退款走原路返回，一般 1 到 3 个工作日到账。要是你还想继续代充，直接找客服说一声，我们帮你重新下一单再试一次。

给你添麻烦了，实在不好意思。',
1,
strftime('%s', 'now') * 1000
);
--> statement-breakpoint
INSERT OR IGNORE INTO email_templates (key, name, subject, body, version, updated_at)
VALUES (
'gpt_captcha_required',
'GPT 代充人工验证提醒',
'订单 {{order_id}} 需要你配合完成一下验证',
'跟你同步个情况，你的 GPT 代充订单卡在验证这一步了。

订单号：{{order_id}}
套餐：{{plan_name}}

代充的时候 OpenAI 那边弹出了人工验证，机器过不去，得真人手动点一下。别担心，订单还在，不会丢。

客服看到后会主动联系你，带你一步步完成验证。你也可以直接找客服，越早配合好，代充就能越早继续。',
1,
strftime('%s', 'now') * 1000
);
