-- 数据库里的文案：页面文案（terms）、邮件模板、邮件场景名、AI 客服问答、设置里的文字。和代码里的换法一样：
-- 指人的换成「合作伙伴」，后面跟后台 / 价 / 计划 / 申请 / 佣金等的换成「合作」。已发布的法律文书是历史版本，不改。
-- 按顺序分几步替换（一次嵌套太多 SQLite 会报 parser stack overflow）。
UPDATE terms SET group_name = replace(replace(replace(replace(replace(replace(replace(replace(group_name, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE group_name LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET group_name = replace(replace(replace(replace(replace(replace(replace(replace(group_name, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE group_name LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET group_name = replace(replace(replace(replace(replace(replace(replace(replace(group_name, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE group_name LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET group_name = replace(replace(replace(replace(replace(replace(replace(replace(group_name, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE group_name LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET group_name = replace(replace(replace(replace(replace(replace(replace(replace(group_name, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE group_name LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET group_name = replace(replace(replace(replace(replace(replace(replace(replace(group_name, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE group_name LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET group_name = replace(group_name, '代理', '合作伙伴') WHERE group_name LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET value = replace(replace(replace(replace(replace(replace(replace(replace(value, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE value LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET value = replace(replace(replace(replace(replace(replace(replace(replace(value, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE value LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET value = replace(replace(replace(replace(replace(replace(replace(replace(value, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE value LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET value = replace(replace(replace(replace(replace(replace(replace(replace(value, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE value LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET value = replace(replace(replace(replace(replace(replace(replace(replace(value, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE value LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET value = replace(replace(replace(replace(replace(replace(replace(replace(value, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE value LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET value = replace(value, '代理', '合作伙伴') WHERE value LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET default_value = replace(replace(replace(replace(replace(replace(replace(replace(default_value, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE default_value LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET default_value = replace(replace(replace(replace(replace(replace(replace(replace(default_value, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE default_value LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET default_value = replace(replace(replace(replace(replace(replace(replace(replace(default_value, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE default_value LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET default_value = replace(replace(replace(replace(replace(replace(replace(replace(default_value, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE default_value LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET default_value = replace(replace(replace(replace(replace(replace(replace(replace(default_value, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE default_value LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET default_value = replace(replace(replace(replace(replace(replace(replace(replace(default_value, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE default_value LIKE '%代理%';
--> statement-breakpoint
UPDATE terms SET default_value = replace(default_value, '代理', '合作伙伴') WHERE default_value LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET name = replace(replace(replace(replace(replace(replace(replace(replace(name, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE name LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET name = replace(replace(replace(replace(replace(replace(replace(replace(name, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE name LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET name = replace(replace(replace(replace(replace(replace(replace(replace(name, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE name LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET name = replace(replace(replace(replace(replace(replace(replace(replace(name, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE name LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET name = replace(replace(replace(replace(replace(replace(replace(replace(name, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE name LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET name = replace(replace(replace(replace(replace(replace(replace(replace(name, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE name LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET name = replace(name, '代理', '合作伙伴') WHERE name LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET subject = replace(replace(replace(replace(replace(replace(replace(replace(subject, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE subject LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET subject = replace(replace(replace(replace(replace(replace(replace(replace(subject, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE subject LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET subject = replace(replace(replace(replace(replace(replace(replace(replace(subject, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE subject LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET subject = replace(replace(replace(replace(replace(replace(replace(replace(subject, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE subject LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET subject = replace(replace(replace(replace(replace(replace(replace(replace(subject, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE subject LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET subject = replace(replace(replace(replace(replace(replace(replace(replace(subject, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE subject LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET subject = replace(subject, '代理', '合作伙伴') WHERE subject LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET body = replace(replace(replace(replace(replace(replace(replace(replace(body, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET body = replace(replace(replace(replace(replace(replace(replace(replace(body, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET body = replace(replace(replace(replace(replace(replace(replace(replace(body, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET body = replace(replace(replace(replace(replace(replace(replace(replace(body, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET body = replace(replace(replace(replace(replace(replace(replace(replace(body, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET body = replace(replace(replace(replace(replace(replace(replace(replace(body, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET body = replace(body, '代理', '合作伙伴') WHERE body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET prev_body = replace(replace(replace(replace(replace(replace(replace(replace(prev_body, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE prev_body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET prev_body = replace(replace(replace(replace(replace(replace(replace(replace(prev_body, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE prev_body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET prev_body = replace(replace(replace(replace(replace(replace(replace(replace(prev_body, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE prev_body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET prev_body = replace(replace(replace(replace(replace(replace(replace(replace(prev_body, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE prev_body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET prev_body = replace(replace(replace(replace(replace(replace(replace(replace(prev_body, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE prev_body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET prev_body = replace(replace(replace(replace(replace(replace(replace(replace(prev_body, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE prev_body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET prev_body = replace(prev_body, '代理', '合作伙伴') WHERE prev_body LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET preheader = replace(replace(replace(replace(replace(replace(replace(replace(preheader, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE preheader LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET preheader = replace(replace(replace(replace(replace(replace(replace(replace(preheader, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE preheader LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET preheader = replace(replace(replace(replace(replace(replace(replace(replace(preheader, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE preheader LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET preheader = replace(replace(replace(replace(replace(replace(replace(replace(preheader, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE preheader LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET preheader = replace(replace(replace(replace(replace(replace(replace(replace(preheader, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE preheader LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET preheader = replace(replace(replace(replace(replace(replace(replace(replace(preheader, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE preheader LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET preheader = replace(preheader, '代理', '合作伙伴') WHERE preheader LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET title = replace(replace(replace(replace(replace(replace(replace(replace(title, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE title LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET title = replace(replace(replace(replace(replace(replace(replace(replace(title, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE title LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET title = replace(replace(replace(replace(replace(replace(replace(replace(title, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE title LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET title = replace(replace(replace(replace(replace(replace(replace(replace(title, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE title LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET title = replace(replace(replace(replace(replace(replace(replace(replace(title, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE title LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET title = replace(replace(replace(replace(replace(replace(replace(replace(title, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE title LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET title = replace(title, '代理', '合作伙伴') WHERE title LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET button_label = replace(replace(replace(replace(replace(replace(replace(replace(button_label, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE button_label LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET button_label = replace(replace(replace(replace(replace(replace(replace(replace(button_label, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE button_label LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET button_label = replace(replace(replace(replace(replace(replace(replace(replace(button_label, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE button_label LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET button_label = replace(replace(replace(replace(replace(replace(replace(replace(button_label, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE button_label LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET button_label = replace(replace(replace(replace(replace(replace(replace(replace(button_label, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE button_label LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET button_label = replace(replace(replace(replace(replace(replace(replace(replace(button_label, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE button_label LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET button_label = replace(button_label, '代理', '合作伙伴') WHERE button_label LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET notice = replace(replace(replace(replace(replace(replace(replace(replace(notice, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE notice LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET notice = replace(replace(replace(replace(replace(replace(replace(replace(notice, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE notice LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET notice = replace(replace(replace(replace(replace(replace(replace(replace(notice, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE notice LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET notice = replace(replace(replace(replace(replace(replace(replace(replace(notice, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE notice LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET notice = replace(replace(replace(replace(replace(replace(replace(replace(notice, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE notice LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET notice = replace(replace(replace(replace(replace(replace(replace(replace(notice, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE notice LIKE '%代理%';
--> statement-breakpoint
UPDATE email_templates SET notice = replace(notice, '代理', '合作伙伴') WHERE notice LIKE '%代理%';
--> statement-breakpoint
UPDATE email_scenarios SET event_label = replace(replace(replace(replace(replace(replace(replace(replace(event_label, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE event_label LIKE '%代理%';
--> statement-breakpoint
UPDATE email_scenarios SET event_label = replace(replace(replace(replace(replace(replace(replace(replace(event_label, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE event_label LIKE '%代理%';
--> statement-breakpoint
UPDATE email_scenarios SET event_label = replace(replace(replace(replace(replace(replace(replace(replace(event_label, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE event_label LIKE '%代理%';
--> statement-breakpoint
UPDATE email_scenarios SET event_label = replace(replace(replace(replace(replace(replace(replace(replace(event_label, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE event_label LIKE '%代理%';
--> statement-breakpoint
UPDATE email_scenarios SET event_label = replace(replace(replace(replace(replace(replace(replace(replace(event_label, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE event_label LIKE '%代理%';
--> statement-breakpoint
UPDATE email_scenarios SET event_label = replace(replace(replace(replace(replace(replace(replace(replace(event_label, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE event_label LIKE '%代理%';
--> statement-breakpoint
UPDATE email_scenarios SET event_label = replace(event_label, '代理', '合作伙伴') WHERE event_label LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET question = replace(replace(replace(replace(replace(replace(replace(replace(question, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE question LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET question = replace(replace(replace(replace(replace(replace(replace(replace(question, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE question LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET question = replace(replace(replace(replace(replace(replace(replace(replace(question, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE question LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET question = replace(replace(replace(replace(replace(replace(replace(replace(question, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE question LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET question = replace(replace(replace(replace(replace(replace(replace(replace(question, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE question LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET question = replace(replace(replace(replace(replace(replace(replace(replace(question, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE question LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET question = replace(question, '代理', '合作伙伴') WHERE question LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET answer = replace(replace(replace(replace(replace(replace(replace(replace(answer, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE answer LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET answer = replace(replace(replace(replace(replace(replace(replace(replace(answer, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE answer LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET answer = replace(replace(replace(replace(replace(replace(replace(replace(answer, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE answer LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET answer = replace(replace(replace(replace(replace(replace(replace(replace(answer, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE answer LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET answer = replace(replace(replace(replace(replace(replace(replace(replace(answer, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE answer LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET answer = replace(replace(replace(replace(replace(replace(replace(replace(answer, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE answer LIKE '%代理%';
--> statement-breakpoint
UPDATE ai_faq SET answer = replace(answer, '代理', '合作伙伴') WHERE answer LIKE '%代理%';
--> statement-breakpoint
UPDATE settings SET value = replace(replace(replace(replace(replace(replace(replace(replace(value, '代理合作', '合作'), '代理商', '合作商'), '我要做代理', '我要合作'), '做代理', '做合作伙伴'), '代理后台', '合作后台'), '代理中心', '合作中心'), '代理计划', '合作计划'), '代理申请', '合作申请') WHERE value LIKE '%代理%';
--> statement-breakpoint
UPDATE settings SET value = replace(replace(replace(replace(replace(replace(replace(replace(value, '代理佣金', '合作佣金'), '代理结算', '合作结算'), '代理分站', '合作分站'), '代理招募', '合作招募'), '代理价', '合作价'), '代理密钥', '合作密钥'), '代理权限', '合作权限'), '代理门槛', '合作门槛') WHERE value LIKE '%代理%';
--> statement-breakpoint
UPDATE settings SET value = replace(replace(replace(replace(replace(replace(replace(replace(value, '代理保证金', '合作保证金'), '代理门户', '合作门户'), '代理链接', '合作链接'), '代理专属', '合作专属'), '代理选品', '合作选品'), '代理政策', '合作政策'), '代理协议', '合作协议'), '代理规则', '合作规则') WHERE value LIKE '%代理%';
--> statement-breakpoint
UPDATE settings SET value = replace(replace(replace(replace(replace(replace(replace(replace(value, '代理模式', '合作模式'), '代理关系', '合作关系'), '代理总览', '合作总览'), '代理管理', '合作管理'), '代理档案', '合作档案'), '代理名单', '合作名单'), '代理海报', '合作海报'), '代理入口', '合作入口') WHERE value LIKE '%代理%';
--> statement-breakpoint
UPDATE settings SET value = replace(replace(replace(replace(replace(replace(replace(replace(value, '代理等级', '合作等级'), '代理层级', '合作层级'), '代理体系', '合作体系'), '代理业务', '合作业务'), '代理费', '合作费'), '代理收益', '合作收益'), '代理分成', '合作分成'), '代理返佣', '合作返佣') WHERE value LIKE '%代理%';
--> statement-breakpoint
UPDATE settings SET value = replace(replace(replace(replace(replace(replace(replace(replace(value, '代理设置', '合作设置'), '代理系统', '合作系统'), '代理功能', '合作功能'), '代理通知', '合作通知'), '代理邮件', '合作邮件'), '代理模板', '合作模板'), '代理分享', '合作分享'), '代理推广', '合作推广') WHERE value LIKE '%代理%';
--> statement-breakpoint
UPDATE settings SET value = replace(value, '代理', '合作伙伴') WHERE value LIKE '%代理%';
