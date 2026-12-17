# 隐私政策 / Privacy Policy

---

## 中文版

- 数据控制者：示例经营者（英国个人经营者，以「Q站」名义经营），1 Example Street, Example Town EX1 1AA, United Kingdom
- 隐私联系：推特 [项目主页](https://github.com/sanqian30006688/qzhan/issues)（私信）

---

### 1. 适用范围

本政策说明 示例经营者 以「Q站」名义经营的英国个人业务（「我们」）提供 Q站 服务时怎样处理个人信息，涉及三类人：访问 Q站 官网的访客；申请开店、使用 Q站 的店主和员工；在 Q站 上的店铺里购物的顾客（见第 5 条）。aiqq.io 此前零售业务的订单信息，按当时的政策处理。

### 2. 我们收集的信息

| 类别 | 内容 | 来源 |
| --- | --- | --- |
| 店主账号 | 姓名或昵称、邮箱、联系方式、登录记录、密码（只存散列）、验证器密钥（加密） | 你开店和使用时 |
| 实名认证资料 | 主体名称、证件信息（加密保存）、联系人、电话、核对日期 | 店铺卖满一定单数或累计收款达到一定金额后（目前是 100 单或 1 万元，哪个先到算哪个）或有需要时，我们联系你完成实名认证，由你提供 |
| 计费和付款 | 套餐、加购、到期日；官网订单的金额、付款方式和交易号（USDT 付款还有链上交易哈希）、用过的优惠码；按单付费开店用银行卡付款的，Stripe 给的银行卡指纹（一串不能还原成卡号的编码） | 开店、续费和升级；银行卡指纹只用来认定「每人只能退一次开店预存」 |
| 按单付费的流水 | 余额、充值和扣费记录；店铺每一笔已付款订单的订单号、实付金额和付款时间，退款或撤销的订单号；每周核对用的几个数字（删掉和卖出的卡密数、数据导出次数、退款和撤销的订单数），不含顾客资料和卡密内容 | 你选按单付费时，从你的店铺系统自动读取 |
| 邀请有奖 | 参加时的邮箱、邀请码、USDT 收款网络和地址、同意规则的时间；通过你的链接开的店、奖励和提现记录（实付 USDT、交易哈希）；朋友打开你的邀请链接后，邀请码在他的浏览器里存 30 天，开店时随订单提交 | 你参加邀请有奖、朋友开店时 |
| 店铺数据 | 商品、订单、顾客邮箱等（见第 5 条） | 你和你的顾客 |
| 设备和网络 | IP 地址、浏览器、访问时间、人机验证结果 | 自动收集 |
| Telegram 提醒 | 你的 Telegram 账号编号、名字和用户名 | 你绑定 Telegram 时 |
| Telegram 群 | 你在 Q站 Telegram 群里的账号编号、名字和用户名，进群和验证时间，警告和处理记录，抽奖参加和中奖记录；被机器人删除的消息留 80 字以内的打码样本，7 天后删除 | 你进群和在群里活动时 |
| 沟通和举报 | 你发给我们的消息、举报内容 | 你提供 |

我们不收集你的银行卡号和支付密码；官网的银行卡、支付宝和微信支付付款由 Stripe 处理（Stripe 会按它自己的隐私政策处理你在付款页填的信息），店铺的收款由支付机构直接处理。

### 3. 我们怎样使用

- 开通和运行你的店铺、计费、技术支持（履行服务合同）。
- 实名核验、禁售审查、处理举报、防欺诈和攻击（法律义务和合法利益）。
- 发送服务通知：开通、到期提醒、停用、安全提醒和公告。
- 按单付费的店：用每一笔已付款订单的订单号和实付金额计算软件服务费、出月度账单；每周用几个汇总数字核对有没有绕开店铺私下收款（履行服务合同和合法利益）。
- 改进服务：只用汇总数字（例如订单数、磁盘用量），不看订单内容。

我们不出售个人信息，也不拿来做与服务无关的广告。

### 4. 和谁共享

只在提供服务需要时，交给下面这些服务商，它们只能按我们的要求处理：

- 云服务器：Oracle Cloud（英国伦敦）；数据备份：Amazon Web Services。
- 防攻击、人机验证、网址：Cloudflare。
- 邮件发送：Resend。
- 官网收款：Stripe（银行卡、支付宝、微信支付），我们把订单号、金额和你的邮箱交给它；USDT 付款在公开的区块链上确认。
- 你自己接入的支付机构和 BBpay。
- AI 客服（你开通时）：顾客的提问交给 Anthropic 的 Claude 处理。
- Telegram 提醒（你绑定时）：提醒经 Telegram 发送，只写店名、笔数和提醒的种类，不写卡密和顾客资料；你解绑后我们删掉你的账号编号。

邀请有奖：邀请人在自己的「邀请有奖」页只看到被邀请的店的部分店名（例如「小***店」）、开店日期和奖励金额，看不到被邀请人的邮箱、付款方式和实名资料。为了防止自己邀请自己，我们用加密的指纹比对邀请人自己的店和被邀请的店是不是同一个实名主体，证件信息不会给邀请人。

法律要求时，我们会向主管机关提供必要的信息。

### 5. 店铺顾客的信息

在 Q站 上开的店铺，店主是顾客个人信息的控制者；我们作为技术服务方，按店主的指示代为存储和处理。每家店的数据库彼此独立。我们不把店铺的顾客数据用于自己的目的。顾客想查询、更正或删除自己的信息，请联系所购店铺；店主可以在后台处理或导出。

### 6. 保存多久

- 店铺数据：服务停止后 90 天删除（见《服务条款》第 7 条）。
- 店主账号、实名和计费记录：服务期内，以及结束后法律和会计要求的期限。
- 按单付费开店时的银行卡指纹：只在开店预存还能退的 30 天里保留，过了 30 天或店铺删除就删掉；退过预存的，退款记录里的指纹保留 2 年（用来认定每人只能退一次），到期自动删除。
- 访问日志和安全记录：为安全所需的期限，到期删除。

### 7. 安全

全程加密传输（HTTPS）；证件号、验证器密钥、卡密和各类密钥加密保存；每天加密备份；后台两步验证；重要操作留操作记录。没有绝对安全的系统；发生影响你的安全事件，我们会及时通知你。

### 8. 你的权利

你可以查询、更正、导出或删除你的个人信息，撤回同意，或向你所在地的数据保护机构投诉。私信推特 [项目主页](https://github.com/sanqian30006688/qzhan/issues) 即可，我们在 30 天内答复。

### 9. Cookie 和本地存储

只用登录、语言和安全必需的 Cookie 和本地存储（保持登录、记住语言、人机验证），以及你打开的邀请链接（存 30 天，见第 2 条），不用第三方广告追踪。

### 10. 跨境处理

我们在英国经营，服务器在英国，部分服务商在美国等地。你的信息会在这些地方处理，我们按本政策和英国数据保护法保护。在官网用银行卡、支付宝或微信支付付款时，付款由 Stripe 处理：Stripe 是付款处理方，你的付款信息会传到中国境外（例如英国、爱尔兰和美国）；你在 Stripe 付款页填的卡号等信息由 Stripe 保存，我们只收到付款是否成功、金额和订单号（按单付费开店时还有银行卡指纹，不能还原成卡号），不保存卡号。

### 11. 未成年人

Q站 服务只面向成年人。

### 12. 政策变更

重大变更会提前在官网公布，并发邮件通知店主；本页注明生效日期，历史版本可以查看。

---

## English Version

- Data controller: 示例经营者, a sole trader in the United Kingdom trading as "Q站", 1 Example Street, Example Town EX1 1AA, United Kingdom
- Privacy contact: [项目主页](https://github.com/sanqian30006688/qzhan/issues) on Twitter / X (direct message)

---

### 1. Scope

This policy explains how 示例经营者, a UK sole trader trading as "Q站" ("we", "us"), handles personal information when providing the Q站 Services. It covers three groups of people: visitors to the Q站 website; shop owners and their staff who apply for or use Q站; and customers who buy from shops hosted on Q站 (see section 5). Order information from aiqq.io's earlier retail business is handled under the policy that applied at the time.

### 2. Information we collect

| Category | What | Source |
| --- | --- | --- |
| Shop owner account | Name or nickname, email, contact details, sign-in records, password (stored only as a hash), authenticator secret (encrypted) | When you open and use your shop |
| Identity verification | Name of the person or business, identity document details (stored encrypted), contact person, phone, date checked | Provided by you when we contact you to complete verification (once your shop has sold a set number of orders or taken a set amount in payments, currently 100 orders or ¥10,000, whichever comes first, or where needed) |
| Billing and payment | Plan, add-ons, expiry date; for orders on our website, the amount, payment method and transaction number (and the on-chain transaction hash for USDT), and any coupon code used; when a pay-per-order shop is opened by card, the card fingerprint Stripe provides (a code that cannot be turned back into the card number) | Opening, renewals and upgrades; the card fingerprint is used only to apply "one deposit refund per person" |
| Pay-per-order ledger | Balance, top-ups and fee lines; for each paid order in your shop, its order number, the amount paid and when it was paid, and the order numbers of refunded or cancelled orders; a few figures for the weekly check (card codes deleted and sold, data exports, refunded and cancelled orders), never customer details or card-code contents | Read automatically from your shop's system when you choose pay per order |
| Invite rewards | The email you join with, your invite code, USDT network and address, when you accepted the rules; shops opened through your link, rewards and withdrawals (USDT paid, transaction hash); when a friend opens your invite link, the code is kept in their browser for 30 days and sent with their opening order | When you join Invite rewards and when a friend opens a shop |
| Shop data | Products, orders, customer emails, etc. (see section 5) | You and your customers |
| Device and network | IP address, browser, time of access, human-verification result | Collected automatically |
| Telegram alerts | Your Telegram account number, name and username | When you link Telegram |
| Telegram group | Your Telegram account number, name and username in the Q站 Telegram group, when you joined and passed the check, warnings and moderation records, lottery entries and wins; for a message the bot deleted, a masked sample of up to 80 characters, removed after 7 days | When you join and take part in the group |
| Messages and reports | Messages you send us, report contents | Provided by you |

We do not collect your bank card numbers or payment passwords. Card, Alipay and WeChat Pay payments on our website are processed by Stripe (which handles what you enter on its payment page under its own privacy policy), and payments to your shop are processed directly by payment institutions.

### 3. How we use it

- To open and run your shop, bill you, and provide technical support (performance of our service contract).
- For identity verification, prohibited-items review, handling reports, and preventing fraud and attacks (legal obligations and legitimate interests).
- To send service notices: activation, expiry reminders, suspension, security alerts and announcements.
- For pay-per-order shops: to calculate the software service fee and the monthly statement from each paid order's number and amount, and to check once a week, from a few aggregate figures, whether sales are being taken outside the shop (performance of our service contract and legitimate interests).
- To improve the service, using only aggregate figures (for example order counts or disk usage), never the contents of orders.

We do not sell personal information, and we do not use it for advertising unrelated to the service.

### 4. Who we share it with

Only where needed to provide the service, with the following providers, who may process it only on our instructions:

- Cloud servers: Oracle Cloud (London, UK); backups: Amazon Web Services.
- Attack protection, human verification and web addresses: Cloudflare.
- Email delivery: Resend.
- Payments on our website: Stripe (cards, Alipay, WeChat Pay), which receives the order number, the amount and your email; USDT payments are confirmed on public blockchains.
- The payment institutions and BBpay you connect yourself.
- AI customer service (when you turn it on): customers' questions are processed by Anthropic's Claude.
- Telegram alerts (when you link Telegram): alerts are sent through Telegram and carry only the shop name, counts and the kind of alert, never codes or customer details; when you unlink, we delete your account number.

Invite rewards: an inviter's own page shows only part of an invited shop's name (for example 「小***店」), its opening date and the reward amounts, never the invited person's email, payment method or identity details. To stop self-referral, we compare encrypted fingerprints of the identity details behind the inviter's own shops and the invited shop; the identity details themselves are never given to the inviter.

Where the law requires, we provide the necessary information to the competent authorities.

### 5. Information about shop customers

For a shop hosted on Q站, the shop owner is the controller of its customers' personal information; we store and process it on the owner's instructions as the technical service provider. Each shop has its own separate database. We do not use shop customers' data for our own purposes. Customers who want to see, correct or delete their information should contact the shop they bought from; shop owners can handle or export it in their admin.

### 6. How long we keep it

- Shop data: deleted 90 days after the service stops (see section 7 of the Terms of Service).
- Shop owner accounts, identity verification and billing records: for the service period, and afterwards for as long as the law and accounting rules require.
- The card fingerprint from a pay-per-order opening: kept only during the 30 days in which the opening deposit can be refunded, and deleted after that or when the shop is deleted; if the deposit was refunded, the refund record keeps it for 2 years (so that each person gets that refund only once), then it is deleted automatically.
- Access logs and security records: for as long as security requires, then deleted.

### 7. Security

All traffic is encrypted (HTTPS); document numbers, authenticator secrets, card codes and keys are stored encrypted; backups are encrypted and made daily; the admin uses two-step verification; and important actions are logged. No system is perfectly secure; if a security incident affects you, we will tell you promptly.

### 8. Your rights

You can access, correct, export or delete your personal information, withdraw your consent, or complain to the data protection authority where you live. Send a direct message to [项目主页](https://github.com/sanqian30006688/qzhan/issues) on Twitter / X; we reply within 30 days.

### 9. Cookies and local storage

We use only the cookies and local storage needed for sign-in, language and security (keeping you signed in, remembering your language, human verification), plus an invite link you open (kept for 30 days, see section 2). We do not use third-party advertising trackers.

### 10. International processing

We operate in the United Kingdom, our servers are in the United Kingdom, and some of our providers are in the United States and elsewhere. Your information is processed in these places and protected under this policy and UK data protection law. When you pay on our website by card, Alipay or WeChat Pay, the payment is processed by Stripe: Stripe is the payment processor, and your payment information is transferred outside mainland China (for example to the United Kingdom, Ireland and the United States). Card numbers and other details you enter on Stripe's payment page are kept by Stripe; we only receive whether the payment succeeded, the amount and the order number (and, when a pay-per-order shop is opened, the card fingerprint, which cannot be turned back into the card number), and we do not store card numbers.

### 11. Minors

The Q站 Services are intended for adults only.

### 12. Changes to this policy

Material changes are announced on our website in advance and emailed to shop owners. This page shows the effective date, and earlier versions remain available.
