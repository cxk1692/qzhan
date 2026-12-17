ALTER TABLE articles ADD COLUMN kind TEXT NOT NULL DEFAULT 'help';
--> statement-breakpoint
ALTER TABLE articles ADD COLUMN cover_key TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE articles SET kind = 'help' WHERE kind IS NULL OR kind = '';
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('nav.activities', '导航', '活动', '活动') ON CONFLICT(key) DO UPDATE SET value = '活动', default_value = '活动';
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('activities.title', '活动', '活动', '活动') ON CONFLICT(key) DO UPDATE SET value = '活动', default_value = '活动';
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('activities.subtitle', '活动', '不定期更新：薅羊毛、经验分享和实用知识', '不定期更新：薅羊毛、经验分享和实用知识') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('activities.empty', '活动', '暂时还没有活动，之后会不定期更新。', '暂时还没有活动，之后会不定期更新。') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('activities.back', '活动', '返回活动', '返回活动') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('activities.read', '活动', '看全文', '看全文') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('help.title', '帮助教程', '帮助教程', '帮助教程') ON CONFLICT(key) DO UPDATE SET value = '帮助教程', default_value = '帮助教程';
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('help.subtitle', '帮助教程', '下单、付款和交付常见问题都在这里', '下单、付款和交付常见问题都在这里') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('help.back', '帮助教程', '返回帮助教程', '返回帮助教程') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('help.empty', '帮助教程', '这个分类下还没有内容。', '这个分类下还没有内容。') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('me.help', '我的', '帮助教程', '帮助教程') ON CONFLICT(key) DO UPDATE SET value = '帮助教程', default_value = '帮助教程';
--> statement-breakpoint
INSERT INTO terms (key, group_name, value, default_value) VALUES ('me.help_desc', '我的', '使用教程 · 知识科普 · 避坑指南', '使用教程 · 知识科普 · 避坑指南') ON CONFLICT(key) DO NOTHING;
--> statement-breakpoint
UPDATE terms SET value = '帮助教程', default_value = '帮助教程' WHERE key = 'articles.title';
--> statement-breakpoint
INSERT INTO articles (title, category, excerpt, content, is_pinned, read_minutes, published_label, sort_order, kind, cover_key) VALUES ('手把手开一张 Bybit 卡：从注册到能刷卡', '薅羊毛', '不用复杂操作，跟着走一遍，把注册、身份验证、申请和激活一次做完，日常消费和会员订阅都能用。', '<p>很多人第一次开这类卡，卡住的不是某一步特别难，而是顺序反了：先到处点申请，之后才发现身份验证还没做完，又要从头等。</p><h2>先把顺序理顺</h2><p>先完成账户注册和身份验证，再去申请卡。申请通过后，虚拟卡会先出来，可以先拿来付线上订阅；需要实体卡时，再按页面提示单独申请。</p><img src="asset:bybit-cover" alt="黑色虚拟卡从手机上方浮起，旁边有浅蓝色圆形图标和上升箭头" /><h2>申请时注意这几处</h2><ul><li>姓名和证件信息要和身份验证时填的一致，不要用简称。</li><li>收货信息和账单信息分开看，页面让填哪一栏就填哪一栏，不要互相复制。</li><li>提交前再看一眼邮箱，后续的开通通知和卡详情都会往这里发。</li></ul><p>官方的申请说明会按地区显示你能申请的类型，照着你自己页面的提示走最稳妥：<a href="https://www.bybit.com/en/help-center/article/How-to-Apply-for-a-Bybit-Card-Brazil">查看 Bybit 卡申请说明</a>。</p><p>开好之后，建议先拿一笔小额消费试一下，确认能正常扣款，再拿去付重要的订阅，这样心里最有底。</p>', 0, 5, '10月10日', 101, 'activity', 'bybit');
--> statement-breakpoint
INSERT INTO articles (title, category, excerpt, content, is_pinned, read_minutes, published_label, sort_order, kind, cover_key) VALUES ('各大 AI 哪个更好用？写代码这件事我们实测了一轮', '知识分享', '聊天、写作、写代码不是同一把尺子。这篇把日常在用的几个 AI 按场景拆开，省得你来回切换还选不准。', '<p>问“哪个 AI 更好”，其实很难直接答，因为聊天顺手的不一定写代码稳，写文案漂亮的也不一定能把一个项目改完。先按你要做的事来选，会清楚很多。</p><h2>写代码先看这三点</h2><p>第一是能不能看懂你现有的项目，而不是只会从零写一段示例。第二是改完之后会不会顺手把别的地方改坏。第三是遇到报错时，能不能沿着报错一步步往下查。</p><img src="asset:ai-body" alt="笔记本电脑上方有放大镜，左右是金色和浅蓝色对话气泡，正在对比不同回答" /><h2>我们日常怎么分工</h2><ul><li>写长文和整理资料：优先选表达稳、能一次给完整结构的。</li><li>写代码和改项目：优先选能读完整段上下文、改动范围克制的。</li><li>临时查一个小问题：哪个顺手开哪个，不用纠结，问完就走。</li></ul><p>一个很实用的办法是：拿你手头一个真实的小任务，分别丢给两个 AI，看谁先把问题说清楚、谁的改法更少绕路。跑一轮，你心里就有答案了，比看十篇对比都管用。</p><p>如果你还在为订阅付款发愁，可以先去虚拟卡页开一张自己的卡，之后各个 AI 的订阅都能自己付，不用每次都找人代付。</p>', 0, 6, '10月9日', 102, 'activity', 'ai');
