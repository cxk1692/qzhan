-- 店主在「代理 › 招募设置」点「结束代理计划」时，给代理和等审核的申请人各发一封（modules/agent_program.ts）。
-- 字在「邮件通知」页的模板里可以改。{{offer}} 是优惠那一句（在用的代理：基础版永久免费、升级半价（11-04 起，原来写轻量版）；其他人：Q站 半价）；
-- 下面的灰框（notice）是 {{settle_note}}：代理和老代理各一句怎么结清佣金，申请人没有。
INSERT OR IGNORE INTO email_templates (key, name, subject, body, preheader, chip, title, button_label, notice, updated_at)
VALUES ('agent_program_notice', '代理计划结束通知（只有 aiqq.io）',
  'AI基地代理计划结束，现在可以开你自己的 Q站',
  '你好 {{agent_name}}，

谢谢你一直以来对 AI基地 的支持。AI基地 的代理计划从今天起结束：不再接新的代理申请，代理链接也不再计算新的佣金。以后我们换成一种新的合作方式，叫 Q站。

Q站 是什么
平台帮你开一家你自己的网店，店名、网址、商品和价格都由你定。网站、证书和国内访问这些技术上的事都由平台来做，你只管卖。

和以前做代理有什么不一样
· 以前：顾客在 AI基地 下单，你拿佣金，每周等结算。
· 现在：店是你自己的牌子，顾客在你的店里下单，用你自己的收款方式收钱，不用等平台结算。
· 价格你自己定，商品你自己选。发货可以手动，也可以接货源自动发。
· 网址可以用平台送的（比如 你的名字.qqai.app，国内能直接打开），也可以用你自己的域名。

{{offer}}

想开店或者有问题，到项目主页提问

AI基地',
  '代理计划结束，换成 Q站：开一家你自己的网店', 'Q站', '代理计划结束，现在可以开你自己的 Q站', '到项目主页提问', '{{settle_note}}', 0);
--> statement-breakpoint
INSERT OR IGNORE INTO email_scenarios (event_key, event_label, template_key, instance_key, enabled)
SELECT 'agent_program_notice', '代理计划结束通知（只有 aiqq.io，店主点「结束代理计划」时发）', 'agent_program_notice', COALESCE((SELECT instance_key FROM email_scenarios WHERE event_key = 'agent_application_rejected'), (SELECT instance_key FROM email_scenarios WHERE event_key = 'order_delivered'), 'email-mock-main'), 1;
