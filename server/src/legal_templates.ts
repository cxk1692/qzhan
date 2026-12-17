// 法律文书模板 (B 端: 托管店的「法律页面模板」, 2026-10-31). A hosted shop starts with these five documents as
// version 1; the shop owner edits them in 后台 › 法律与公司信息 and publishes their own versions. {{…}} are filled in
// from 店铺资料 when a page shows them (renderLegalPlaceholders), so the owner only has to fill in the company card.
// Written as a general starting point for a shop selling digital goods; the owner is responsible for the final text.
export const LEGAL_PLACEHOLDERS = ["company", "address", "site", "support_email", "privacy_email", "support_hours", "tech_provider"] as const;
export type LegalPlaceholder = (typeof LEGAL_PLACEHOLDERS)[number];

/** Fill {{company}} etc.; an unknown or empty one stays visible as 「（未填写）」 so the owner notices. */
export function renderLegalPlaceholders(text: string, values: Partial<Record<LegalPlaceholder, string>>, en = false): string {
  return text.replace(/\{\{(company|address|site|support_email|privacy_email|support_hours|tech_provider)\}\}/g, (_m, k: LegalPlaceholder) => (values[k] ?? "").trim() || (en ? "(not filled in)" : "（未填写）"));
}

const TERMS_ZH = `- 经营者：{{company}}，{{address}}
- 联系邮箱：{{support_email}}
- 技术服务：本站使用 {{tech_provider}} 提供的建站系统。{{tech_provider}} 只提供技术服务，不参与本站经营，不经手货款，也不对本站商品负责。

---

### 1. 适用范围
1.1 本服务条款（「本条款」）适用于您访问和使用 {{site}}（「本站」）以及购买本站商品或服务的全部行为。本站由 {{company}}（「我们」）经营。
1.2 您提交订单、付款或勾选「我已阅读并同意」，即表示您已阅读、理解并同意本条款、《隐私政策》和《退款与交付政策》。如不同意，请勿使用本站。

### 2. 资格
您须年满 18 周岁并具有完全民事行为能力。您保证下单信息真实，并遵守您所在地的法律。

### 3. 商品和服务
3.1 本站销售的商品以商品页面的说明为准，包括内容、有效期、使用限制和交付方式。
3.2 第三方品牌名称仅用于说明商品用途，本站与相关品牌方无隶属关系，商标归其权利人所有。
3.3 本站的 AI 客服（如有）由程序自动回答，内容仅供参考，以商品页面和人工客服的答复为准。

### 4. 下单、付款与价格
4.1 价格以下单时页面显示为准。付款前请核对商品、数量和金额。
4.2 付款由您选择的支付方式处理，款项直接付给本站经营者。请按页面提示付款，付错金额、网络或地址造成的损失由付款人承担，我们会尽力协助。
4.3 我们可以拒绝或取消明显异常的订单（例如价格显示错误、涉嫌欺诈），已付款的按原路退回。

### 5. 交付
交付方式和时间以商品页面和《退款与交付政策》为准。卡密、账号等数字商品一经显示或发送即视为交付。请妥善保管交付内容，不要转发给他人。

### 6. 风控与安全
为防止盗刷、欺诈和滥用，我们会进行风险检查，可能暂缓交付、要求补充验证或拒绝订单。

### 7. 禁止行为
您不得：使用他人支付工具或盗取的信息付款；恶意下单、刷单或攻击本站；转售、滥用商品违反法律或商品规则；以任何方式干扰本站正常运行。

### 8. 知识产权
本站的页面、文字、图片和标识归我们或相应权利人所有，未经许可不得复制或使用。

### 9. 免责与责任限制
9.1 本站按「现状」提供服务。因第三方平台规则变化、不可抗力或您自身原因造成的损失，我们在法律允许的范围内不承担责任。
9.2 在法律允许的最大范围内，我们对任一订单承担的责任以该订单实付金额为限。

### 10. 条款变更
我们可能更新本条款，更新后在本站公布并注明生效日期。生效后您继续使用本站，即视为接受更新后的条款。

### 11. 争议解决与适用法律
如有争议，请先发邮件至 {{support_email}}，写明订单号和诉求，双方友好协商。协商不成的，适用本站经营者注册地的法律，由经营者注册地有管辖权的法院管辖，但您所在地法律另有强制规定的除外。

### 12. 联系我们
{{company}}，{{address}}；{{support_email}}；客服时间：{{support_hours}}。
`;

const TERMS_EN = `- Operator: {{company}}, {{address}}
- Contact: {{support_email}}
- Technology: this shop runs on a shop system provided by {{tech_provider}}. {{tech_provider}} only provides the technology; it does not run this shop, does not handle payments and is not responsible for the products sold here.

---

### 1. Scope
1.1 These Terms of Service ("Terms") govern your use of {{site}} (the "Site") and any purchase on it. The Site is operated by {{company}} ("we", "us").
1.2 By placing an order, paying, or ticking "I have read and agree", you accept these Terms, our Privacy Policy and our Refund & Delivery Policy. If you do not agree, do not use the Site.

### 2. Eligibility
You must be at least 18 years old and have full legal capacity. The information you give us must be true, and you must follow the laws that apply to you.

### 3. Products
3.1 Each product's page describes what it is, how long it lasts, how it may be used and how it is delivered.
3.2 Third-party brand names only describe what a product is for. The Site is not affiliated with those brands; trademarks belong to their owners.
3.3 If the Site offers an AI support assistant, its answers are generated automatically and are for reference only; the product page and our human support prevail.

### 4. Orders, payment and prices
4.1 The price is the one shown when you place the order. Check the product, quantity and amount before you pay.
4.2 Payment is handled by the payment method you choose and goes directly to the operator of the Site. Follow the instructions on the page; losses caused by a wrong amount, network or address are borne by the payer, though we will try to help.
4.3 We may refuse or cancel orders that are clearly irregular (for example a wrong displayed price or suspected fraud); anything already paid is refunded to the original method.

### 5. Delivery
Delivery method and timing are set out on the product page and in the Refund & Delivery Policy. Digital goods such as codes or accounts are delivered once they are shown or sent. Keep what you receive safe and do not pass it on.

### 6. Risk checks
To prevent fraud and abuse we run risk checks and may hold delivery, ask for extra verification or decline an order.

### 7. Prohibited conduct
You must not pay with someone else's payment method or stolen details, place malicious or fake orders, attack the Site, resell or misuse products in breach of law or product rules, or interfere with the Site in any way.

### 8. Intellectual property
The Site's pages, text, images and marks belong to us or their owners and may not be copied or used without permission.

### 9. Disclaimer and limitation of liability
9.1 The Site is provided "as is". To the extent the law allows, we are not liable for losses caused by changes in third-party platforms' rules, force majeure or your own actions.
9.2 To the fullest extent the law allows, our liability for any order is limited to the amount actually paid for it.

### 10. Changes
We may update these Terms; updates are published on the Site with their effective date. Using the Site after that date means you accept the updated Terms.

### 11. Disputes and governing law
Please email {{support_email}} first with your order number and request, and we will try to settle it in good faith. Failing that, the laws of the place where the operator is registered apply and its competent courts have jurisdiction, unless mandatory law where you live says otherwise.

### 12. Contact
{{company}}, {{address}}; {{support_email}}; support hours: {{support_hours}}.
`;

const PRIVACY_ZH = `- 数据控制者：{{company}}，{{address}}
- 隐私联系邮箱：{{privacy_email}}

---

### 1. 我们是谁
{{site}}（「本站」）由 {{company}}（「我们」）经营。本政策说明我们收集哪些个人信息、为什么收集、怎样使用和保护，以及您有哪些权利。本站使用 {{tech_provider}} 提供的建站系统；{{tech_provider}} 作为技术服务方，按我们的指示托管和处理数据，不把数据用于自己的目的。

### 2. 我们收集的信息
- 联系信息：电子邮箱（下单时填写）；
- 办理信息：部分商品（如会员、充值）需要您下单时填写的账号，例如手机号、QQ 号、微信号、Telegram 或推特账号，只用于办理该订单；
- 订单信息：商品、金额、订单号、下单时间、订单查询密码（加密保存）、交付记录；
- 付款信息：付款方式、支付机构交易号、付款状态；USDT 付款的付款地址、交易哈希和网络；
- 设备和网络信息：IP 地址、大致地区、浏览器类型、访问时间；
- 风控信息：风险评分、人机验证结果；
- 客服信息：您发给我们的邮件和对话，包括发给 AI 客服的内容（如本站开启）；
- 推广员和合作伙伴信息（如本站开放这些计划）：邮箱、收款账户、推广和结算记录。
我们不收集您的银行卡密码或支付账户密码，这些由支付机构直接处理。

### 3. 我们为什么使用这些信息
履行订单（付款、交付、订单邮件、售后）；风控和安全；客服；记账和法律义务；用汇总数据改进服务。我们不出售您的个人信息，不用于第三方广告。

### 4. 自动化决策
系统会根据订单信息自动评估风险，较高风险的订单可能被暂缓或人工审核。如您认为结果有误，可发邮件至 {{support_email}} 要求人工复核。

### 5. 我们与谁共享信息
只在必要范围内与以下服务方共享，并要求其保密：建站和托管技术服务方（{{tech_provider}}）及其云服务和网络服务商；您选择的支付机构（USDT 付款记录在公开区块链上）；邮件发送服务商；本站开启 AI 客服时，您发给 AI 客服的内容会交给 AI 模型服务商，用于生成回答；为完成订单所必需的第三方平台；以及法律要求的情形。

### 6. 跨境传输
本站的服务器和服务商可能位于您所在国家或地区以外。我们通过加密、访问控制和合同约束保护传输的信息。您使用本站即理解您的信息会在境外处理。

### 7. 保存期限
订单和付款记录：订单完成后 5 年；风控记录：2 年；访问日志：180 天；客服对话：1 年。期限届满后删除或匿名化。

### 8. 安全措施
我们使用 HTTPS 加密传输，对卡密、密码等敏感信息加密或散列保存，限制访问权限，并定期加密备份。任何系统都无法保证绝对安全；如发生影响您权益的数据安全事件，我们会依法及时通知。

### 9. 您的权利
视您所在地的法律，您可以查阅、复制、更正、删除您的个人信息，撤回同意，反对或限制某些处理，或向监管机构投诉。请发邮件至 {{privacy_email}}，写明订单邮箱和请求，我们会在核实身份后 15 个工作日内答复。

### 10. Cookie
本站只使用必要的 Cookie 和本地存储（购物车、语言偏好、安全防护和人机验证），不使用广告或第三方跟踪 Cookie。

### 11. 未成年人
本站不面向 18 周岁以下人士。

### 12. 政策更新与联系我们
我们可能更新本政策，更新后在本站公布并注明生效日期。联系：{{company}}，{{address}}；{{privacy_email}}。
`;

const PRIVACY_EN = `- Data controller: {{company}}, {{address}}
- Privacy contact: {{privacy_email}}

---

### 1. Who we are
{{site}} (the "Site") is operated by {{company}} ("we", "us"). This policy explains what personal information we collect, why, how we use and protect it, and your rights. The Site runs on a shop system provided by {{tech_provider}}, which hosts and processes data on our instructions as a technology provider and does not use it for its own purposes.

### 2. What we collect
- Contact details: your email address (entered when you order);
- Details for your order: some products, such as memberships and top-ups, ask for an account when you order, for example a phone number, QQ, WeChat, Telegram or X account. It is used only to fulfil that order;
- Order details: products, amounts, order number, time, order lookup password (stored encrypted), delivery records;
- Payment details: payment method, the payment provider's transaction number and status; for USDT, the sending address, transaction hash and network;
- Device and network details: IP address, approximate region, browser type, time of visit;
- Risk details: risk score, human-verification result;
- Support details: emails and chats you send us, including messages to the AI support assistant (if the Site has one);
- Referrers and partners (if the Site runs these programs): email, payout account, referral and settlement records.
We never collect your card PIN or payment account password; payment providers handle those directly.

### 3. Why we use it
To fulfil orders (payment, delivery, order emails, after-sales), for security and fraud prevention, for customer support, for accounting and legal duties, and in aggregate form to improve the Site. We do not sell your personal information or use it for third-party advertising.

### 4. Automated decisions
Orders are scored for risk automatically; higher-risk orders may be held or reviewed by a person. If you think a decision is wrong, email {{support_email}} to ask for a human review.

### 5. Who we share it with
Only as far as needed, under confidentiality: the shop-system and hosting provider ({{tech_provider}}) and its cloud and network providers; the payment provider you choose (USDT payments are recorded on a public blockchain); our email delivery provider; an AI model provider, which receives what you send to the AI support assistant in order to generate answers (if the Site has one); third-party platforms needed to complete an order; and where the law requires.

### 6. International transfers
The Site's servers and providers may be outside your country or region. We protect transferred information with encryption, access controls and contractual safeguards. By using the Site you understand your information may be processed abroad.

### 7. Retention
Order and payment records: 5 years after the order is completed; risk records: 2 years; access logs: 180 days; support conversations: 1 year. After that, data is deleted or anonymised.

### 8. Security
We use HTTPS, encrypt or hash sensitive data such as codes and passwords, limit access and keep encrypted backups. No system is perfectly secure; if an incident affects your rights we will notify you as the law requires.

### 9. Your rights
Depending on where you live, you may access, copy, correct or delete your personal information, withdraw consent, object to or restrict some processing, or complain to a regulator. Email {{privacy_email}} with your order email and request; we will reply within 15 working days after verifying your identity.

### 10. Cookies
The Site only uses necessary cookies and local storage (cart, language, security and human verification). We use no advertising or third-party tracking cookies.

### 11. Children
The Site is not intended for anyone under 18.

### 12. Changes and contact
We may update this policy and will publish updates on the Site with their effective date. Contact: {{company}}, {{address}}; {{privacy_email}}.
`;

const REFUND_ZH = `- 售后邮箱：{{support_email}}
- 客服时间：{{support_hours}}

---

### 1. 交付方式和时间
- 自动发货的商品（如卡密）：付款确认后通常几分钟内在订单页显示，并发送到您的邮箱。
- 需要人工处理的商品：按商品页面写明的时间处理。
- 订单状态可随时在本站「查订单」里查看。

### 2. 什么时候可以退款或补发
数字商品一经交付（卡密已显示或发送、服务已完成），原则上不支持无理由退款。以下情况可以退款或补发：
- 付款后超过商品页面写明的最长交付时间仍未交付；
- 交付的商品无法使用，且不是您自身原因造成（请在收到后 24 小时内联系我们并提供截图）；
- 重复付款或多付的金额；
- 订单被我们取消。

### 3. 不能退款的情况
商品已正常交付并可使用；因您提供的信息错误、违反商品使用规则或第三方平台规则导致无法使用；已超过联系时限。

### 4. 怎样申请
发邮件至 {{support_email}}，标题写「退款 + 订单号」，说明原因并附截图。我们会在客服时间内尽快答复。

### 5. 退款方式
退款原路退回到您付款的账户；USDT 付款按付款当时的数量退回到您提供的地址（网络手续费可能从中扣除）。到账时间取决于支付机构。

### 6. 联系我们
{{company}}；{{support_email}}。
`;

const REFUND_EN = `- Support email: {{support_email}}
- Support hours: {{support_hours}}

---

### 1. How and when we deliver
- Automatically delivered products (such as codes): usually shown on the order page within minutes of payment being confirmed, and sent to your email.
- Products handled by hand: within the time stated on the product page.
- You can check any order at any time under "Look up order".

### 2. When you can get a refund or replacement
Digital goods are generally not refundable once delivered (a code shown or sent, a service completed). You can get a refund or replacement if:
- the order is not delivered within the longest delivery time stated on the product page;
- what you received does not work through no fault of yours (contact us within 24 hours of receiving it, with screenshots);
- you paid twice or paid too much;
- we cancelled the order.

### 3. When we cannot refund
The product was delivered and works; it cannot be used because of wrong information you gave, or a breach of the product's or a third-party platform's rules; or the time limit for contacting us has passed.

### 4. How to ask
Email {{support_email}} with the subject "Refund + order number", the reason and screenshots. We reply as soon as we can during support hours.

### 5. How refunds are paid
Refunds go back to the account you paid from; USDT payments are returned in the amount paid to an address you give us (network fees may be deducted). How long it takes depends on the payment provider.

### 6. Contact
{{company}}; {{support_email}}.
`;

const REFERRAL_ZH = `- 经营者：{{company}}，{{address}}
- 联系邮箱：{{support_email}}
- 技术服务：本站使用 {{tech_provider}} 提供的建站系统。{{tech_provider}} 只提供技术服务，不是推广员计划的一方，不计算、不经手、也不支付提成。

---

### 1. 是什么
推广员计划由 {{company}}（「我们」）为 {{site}}（「本站」）举办。您分享专属链接，顾客通过链接在本站付款，您可以获得提成。任何年满 18 周岁的人都可以自助注册。推广员是独立参与者，不是我们的员工或代表。

### 2. 注册和账户
2.1 通过邮箱验证码注册，每台设备或每个网络只能注册一个推广员账户。登录须使用邮箱、密码和两步验证。

2.2 您须提供真实信息，妥善保管账户，不得转让或共享。

2.3 本站的合作伙伴不能同时成为推广员。

### 3. 怎样算提成
3.1 顾客点击您的专属链接后，在注册页公布的天数内在本站付款的订单，计入您的推广；顾客点过多位推广员的链接的，算**最后一次点击**的那位。合作分站上的订单不计入。

3.2 各类商品的提成比例在注册页和推广员后台公开显示，下单时的比例锁定到该订单。购物车订单按单件商品分别计算，基数为该商品的实付金额。

3.3 以下订单**没有提成**：自己给自己下单（同一邮箱、IP 或设备等）；风险评分较高或被风控暂缓的订单（放行前）；退款、退单或被认定为欺诈的订单。

### 4. 结算
4.1 提成由我们结算和支付。订单交付后，过了注册页公布的冷静期，提成才变为可结算。

4.2 起付金额和每人每周上限，以注册页和推广员后台显示的为准；超出上限的部分顺延到下周。

4.3 我们每周人工结算一次，支付到您在后台填写的收款账户。修改收款账户 24 小时后生效，并会邮件通知您。

4.4 已结算的提成如对应订单之后退款或退单，从下次结算中扣回。

4.5 您自行申报和缴纳与提成有关的税费。

### 5. 推广规则
您**不得**：
- 发送垃圾邮件、短信或群发信息；
- 虚假宣传，或承诺本站没有承诺的效果；
- 暗示自己是本站或 {{tech_provider}} 的员工，或暗示本站与第三方品牌有合作；
- 购买包含本站名称或网址的搜索广告关键词，或仿冒本站；
- 以拉人头、发展下线等多级方式推广（本计划只有一级）；
- 刷单、刷点击、使用作弊工具或多个账户。

违反的，我们可以取消相关提成、冻结账户并终止本协议。

### 6. 变更和终止
6.1 我们可以调整提成比例和规则，并在注册页或推广员后台公布；调整前已下单的订单按原比例计算。

6.2 您可以随时注销。正常注销的，已满足条件的提成照常结算。

6.3 因违规被终止的，未结算的提成可以被取消。

### 7. 其他
7.1 我们对推广员的全部责任，以过去 3 个月实际支付的提成为限。

7.2 如有争议，请先发邮件至 {{support_email}} 友好协商。协商不成的，适用本站经营者注册地的法律，由经营者注册地有管辖权的法院管辖，但您所在地法律另有强制规定的除外。
`;

const REFERRAL_EN = `- Operator: {{company}}, {{address}}
- Contact: {{support_email}}
- Technical service: this Site runs on a shop system provided by {{tech_provider}}. {{tech_provider}} provides the technology only. It is not a party to the referral program and does not calculate, handle or pay commission.

---

### 1. What it is
The referral program is run by {{company}} ("we", "us") for {{site}} (the "Site"). You share your personal link, and when customers pay on the Site through it, you can earn commission. Anyone aged 18 or over can sign up. Referrers are independent participants, not our employees or representatives.

### 2. Sign-up and account
2.1 Sign up with an email verification code. Only one referrer account is allowed per device or network. Sign-in requires email, password and two-step verification.

2.2 You must give accurate information, keep your account secure, and not transfer or share it.

2.3 Partners of the Site cannot also be referrers.

### 3. How commission works
3.1 Orders paid on the Site within the number of days shown on the sign-up page after a customer clicks your link count as your referrals. If a customer clicked links from several referrers, the **last click** wins. Orders on partner sub-sites do not count.

3.2 Commission rates by product category are shown on the sign-up page and in your referrer dashboard; the rate at the time of the order is locked to that order. Cart orders are counted item by item, based on the amount actually paid for each item.

3.3 There is **no commission** on: orders you place for yourself (same email, IP, device and similar); orders with a high risk score or on risk hold (until released); and orders that are refunded, charged back or found fraudulent.

### 4. Payout
4.1 Commission is settled and paid by us. It becomes payable once the cool-off period shown on the sign-up page has passed after the order is delivered.

4.2 The minimum payout and the weekly limit per person are those shown on the sign-up page and in your dashboard; any excess rolls over to the next week.

4.3 We pay out manually once a week to the payout account in your dashboard. A change of payout account takes effect after 24 hours, with an email notice.

4.4 If an order is refunded or charged back after its commission was paid, that commission is deducted from your next payout.

4.5 You are responsible for declaring and paying taxes on your commission.

### 5. Promotion rules
You **must not**:
- send spam emails, text messages or mass messages;
- advertise falsely or promise results the Site does not promise;
- suggest you are staff of the Site or of {{tech_provider}}, or that the Site is affiliated with third-party brands;
- bid on search ads containing the Site's name or address, or imitate the Site;
- promote through recruiting downlines or any multi-level scheme (this program has one level only);
- fake orders or clicks, use cheating tools, or use multiple accounts.

If you do, we may cancel the related commission, freeze your account and end this agreement.

### 6. Changes and termination
6.1 We may change rates and rules and publish the change on the sign-up page or in your dashboard; orders placed before the change keep the old rate.

6.2 You may close your account at any time; eligible commission is still paid.

6.3 If your account is terminated for breaking the rules, unpaid commission may be cancelled.

### 7. General
7.1 Our total liability to a referrer is limited to the commission actually paid in the previous 3 months.

7.2 Please email {{support_email}} first and we will try to settle any dispute in good faith. Failing that, the laws of the place where the operator is registered apply and its competent courts have jurisdiction, unless mandatory law where you live says otherwise.
`;

const AGENT_ZH = `- 经营者：{{company}}，{{address}}（「我们」）
- 合作伙伴：在 {{site}}（「本站」）申请并通过审核的个人或企业（「您」）
- 联系邮箱：{{support_email}}
- 技术服务：本站使用 {{tech_provider}} 提供的建站系统。{{tech_provider}} 只提供技术服务，不是本协议的一方，不经手货款和收益，也不对合作中的事项负责。

---

### 1. 合作关系
1.1 我们向您提供带您自己名称的分站、商品目录、自动发货和合作伙伴后台。您负责推广自己的分站，并为顾客提供售前和售后沟通。

1.2 您是**独立经营者**，双方不构成雇佣、合伙或合资关系。您无权以我们的名义签约或作出承诺，并自行承担经营成本、税费和所在地的合规义务。

1.3 本协议是《服务条款》的补充。分站上的顾客订单同样适用《服务条款》《隐私政策》和《退款与交付政策》，您不得向顾客作出与之冲突的承诺。

### 2. 合作等级和权限
您的合作等级、需要满足的条件和可用的权限，以合作伙伴后台显示的为准。我们可以根据经营情况调整，并在后台通知您。

### 3. 您不能做的事
3.1 您看不到卡密、完整卡号或 CVV，不得以任何方式试图获取。

3.2 您不能放行被风控暂缓的订单；退款须由我们确认。

3.3 您不得：虚假宣传；承诺我们没有承诺的效果；暗示本站与第三方品牌有合作；发送垃圾信息；以拉人头方式招募下线；为自己或关联人刷单；同时以推广员身份获取同一订单的提成。

3.4 您只能为售后目的使用顾客信息（订单号、邮箱等），不得另作营销、出售或泄露，并须遵守《隐私政策》。

### 4. 收益与结算
4.1 您的收益按后台显示的价格和比例计算，下单时的比例锁定到该订单。收益在订单**交付完成后**才可结算，结算单须由您在后台确认。

4.2 您开设二级合作伙伴的（如开通），二级的拿货价不能低于您的拿货价。

4.3 订单退款、退单或被认定为欺诈的，对应收益作废；已结算的，在下一结算周期扣回，余额不足的从保证金中扣除。

4.4 结算周期、最低结算金额和收款方式以后台显示的为准。变更收款账户 24 小时后生效，并会邮件通知您。

4.5 您自行申报和缴纳与收益有关的税费。

### 5. 自有收款（如开通）
5.1 符合条件的合作伙伴可以使用自己名下的收款方式。您须保证收款账户归您本人或您的企业所有、合法合规，并独自承担该收款渠道的风险、手续费和监管责任。

5.2 您须按后台要求预存货款。每笔订单下单时冻结我们应得的部分，付款确认后扣除，订单取消后释放。

5.3 您须如实、及时确认收款。虚假确认或收款后不确认的，我们可以冻结功能、扣除保证金并终止合作。

5.4 我们可以设定每日订单数和金额上限，并可以随时关闭您的自有收款。

### 6. 账户安全
您须使用密码和两步验证登录，妥善保管凭据，不得与他人共享账户。因您的凭据泄露造成的损失由您承担；发现异常须立即通知我们。

### 7. 品牌和内容
7.1 您可以在分站使用自己的名称和标识，须保证不侵犯他人权利，并授权我们在提供服务所需的范围内使用。

7.2 分站的商品详情和横幅由我们统一管理，您不得修改。

7.3 本站的名称和设计归我们或相应权利人所有，合作结束后您须停止使用。

### 8. 保证金（如有）
保证金用于赔付顾客投诉、扣回收益和弥补您违约造成的损失。金额以后台显示的为准。合作终止后 **60 天**（覆盖退款和退单期），我们扣除应扣款项，把余额退回您指定的账户。

### 9. 期限与终止
9.1 本协议自您同意之日起生效，长期有效。

9.2 任何一方都可以提前 7 天通过后台消息或邮件通知终止。

9.3 您违反本协议、涉嫌欺诈或给我们造成重大风险的，我们可以立即暂停或终止合作，冻结未结算收益和保证金用于核算损失。

9.4 终止后，已交付订单的合法收益照常结算，分站下线。

### 10. 责任限制
在法律允许的最大范围内，我们对您的全部责任，以终止前 3 个月内实际支付给您的收益总额为限，不承担间接损失。

### 11. 协议变更
我们可以修改本协议，在后台公布新版本和生效日期，并提前 7 天通知您。您继续使用后台即视为接受；不接受的，可以按第 9.2 条终止。

### 12. 争议解决与适用法律
如有争议，请先发邮件至 {{support_email}} 友好协商。协商不成的，适用本站经营者注册地的法律，由经营者注册地有管辖权的法院管辖。
`;

const AGENT_EN = `- Operator: {{company}}, {{address}} ("we", "us")
- Partner: the person or company that applied on {{site}} (the "Site") and was approved ("you")
- Contact: {{support_email}}
- Technical service: this Site runs on a shop system provided by {{tech_provider}}. {{tech_provider}} provides the technology only. It is not a party to this agreement, does not handle payments or earnings, and is not responsible for anything in this partnership.

---

### 1. The relationship
1.1 We provide a sub-site under your own name, a product catalog, automatic delivery and a partner dashboard. You promote your sub-site and handle pre-sale and after-sales communication with customers.

1.2 You are an **independent business**. Nothing here creates employment, a legal partnership or a joint venture. You may not sign or promise anything in our name, and you bear your own operating costs, taxes and local compliance duties.

1.3 This agreement adds to the Terms of Service. Customer orders on your sub-site are also governed by the Terms of Service, the Privacy Policy and the Refund & Delivery Policy, and you must not promise customers anything that conflicts with them.

### 2. Levels and permissions
Your partner level, what it requires and what you may do are as shown in your dashboard. We may change them as the business requires and will tell you in the dashboard.

### 3. What you must not do
3.1 You cannot see codes, full card numbers or CVVs, and must not try to obtain them in any way.

3.2 You cannot release orders on risk hold; refunds must be confirmed by us.

3.3 You must not: advertise falsely; promise results we do not promise; suggest the Site is affiliated with third-party brands; send spam; recruit downlines in a pyramid style; place fake orders for yourself or related people; or also earn referral commission on the same order.

3.4 You may use customer information (order numbers, emails and the like) for after-sales only. You must not market to, sell or disclose it, and you must follow the Privacy Policy.

### 4. Earnings and settlement
4.1 Your earnings follow the prices and rates shown in your dashboard; the rate at the time of the order is locked to that order. Earnings can be settled only **after the order is delivered**, and you confirm each settlement in your dashboard.

4.2 If you set up second-level partners (where offered), their purchase price cannot be below yours.

4.3 Earnings on orders that are refunded, charged back or found fraudulent are void. If already settled, they are deducted in the next settlement, and from your deposit if the balance is short.

4.4 Settlement periods, the minimum amount and payout methods are as shown in your dashboard. A change of payout account takes effect after 24 hours, with an email notice.

4.5 You are responsible for declaring and paying taxes on your earnings.

### 5. Your own payment collection (where offered)
5.1 Eligible partners may use payment methods in their own name. You guarantee the account belongs to you or your company and is lawful, and you alone bear that channel's risks, fees and regulatory duties.

5.2 You must prepay funds as the dashboard requires. Our share of each order is frozen when the order is placed, deducted when payment is confirmed, and released if the order is cancelled.

5.3 You must confirm payments truthfully and promptly. If you confirm falsely or fail to confirm money received, we may freeze the feature, deduct from your deposit and end the partnership.

5.4 We may set daily limits on orders and amounts, and may turn off your own payment collection at any time.

### 6. Account security
You must sign in with a password and two-step verification, keep your credentials safe and not share your account. Losses caused by leaked credentials are yours; tell us at once if anything looks wrong.

### 7. Brand and content
7.1 You may use your own name and logo on your sub-site, must make sure they infringe no one's rights, and allow us to use them as far as needed to provide the service.

7.2 Product details and banners on sub-sites are managed by us and you must not change them.

7.3 The Site's name and design belong to us or their owners, and you must stop using them when the partnership ends.

### 8. Deposit (if any)
A deposit covers customer complaints, deducted earnings and losses caused by your breach. The amount is as shown in your dashboard. **60 days** after the partnership ends (covering the refund and chargeback period), we deduct what is due and return the balance to the account you name.

### 9. Term and termination
9.1 This agreement starts when you accept it and has no fixed end.

9.2 Either side may end it with 7 days' notice by dashboard message or email.

9.3 If you breach this agreement, are suspected of fraud or put us at serious risk, we may suspend or end the partnership at once and freeze unsettled earnings and your deposit to work out losses.

9.4 After termination, lawful earnings on delivered orders are still settled, and your sub-site goes offline.

### 10. Limitation of liability
To the fullest extent the law allows, our total liability to you is limited to the earnings actually paid to you in the 3 months before termination, and we are not liable for indirect losses.

### 11. Changes
We may change this agreement by publishing a new version and its effective date in the dashboard, with 7 days' notice. Continuing to use the dashboard means you accept it; if you do not, you may end the agreement under section 9.2.

### 12. Disputes and governing law
Please email {{support_email}} first and we will try to settle any dispute in good faith. Failing that, the laws of the place where the operator is registered apply and its competent courts have jurisdiction.
`;

export const LEGAL_TEMPLATES: Record<"terms" | "privacy" | "refund" | "referral" | "agent", { zh: string; en: string }> = {
  terms: { zh: TERMS_ZH, en: TERMS_EN },
  privacy: { zh: PRIVACY_ZH, en: PRIVACY_EN },
  refund: { zh: REFUND_ZH, en: REFUND_EN },
  // 2026-11-08: a shop had none, so its page read aiqq.io's own agreement. The shop runs the programme and pays; the
  // numbers the owner can change in 后台 › 推广员 stay on the sign-up page instead of being repeated here
  referral: { zh: REFERRAL_ZH, en: REFERRAL_EN },
  agent: { zh: AGENT_ZH, en: AGENT_EN },
};
/**
 * 单店版 (the open-source shop on the owner's own server): nobody provides a technical service in between, so the same documents say
 * that the shop runs the open-source Q站 software itself and that its developers neither run the shop nor see its data, instead of
 * naming a technical provider. Every {{tech_provider}} line has its 单店版 words here.
 */
const SELF_HOSTED_LINES: [string, string][] = [
  ["- 技术服务：本站使用 {{tech_provider}} 提供的建站系统。{{tech_provider}} 只提供技术服务，不参与本站经营，不经手货款，也不对本站商品负责。",
    "- 建站软件：本站用开源软件 Q站 自己搭建、自己运行。Q站 的开发者不参与本站经营，不经手货款，也不对本站商品负责。"],
  ["- Technology: this shop runs on a shop system provided by {{tech_provider}}. {{tech_provider}} only provides the technology; it does not run this shop, does not handle payments and is not responsible for the products sold here.",
    "- Software: this shop runs the open-source Q站 software on its own server. The Q站 developers do not run this shop, do not handle payments and are not responsible for the products sold here."],
  ["本站使用 {{tech_provider}} 提供的建站系统；{{tech_provider}} 作为技术服务方，按我们的指示托管和处理数据，不把数据用于自己的目的。",
    "本站用开源软件 Q站 在我们自己的服务器上运行，数据由我们自己保存和处理，Q站 的开发者收不到本站的数据。"],
  ["建站和托管技术服务方（{{tech_provider}}）及其云服务和网络服务商", "本站的服务器、云服务和网络服务商"],
  ["The Site runs on a shop system provided by {{tech_provider}}, which hosts and processes data on our instructions as a technology provider and does not use it for its own purposes.",
    "The Site runs the open-source Q站 software on our own server; we keep and process the data ourselves, and the Q站 developers do not receive it."],
  ["the shop-system and hosting provider ({{tech_provider}}) and its cloud and network providers", "our server, cloud and network providers"],
  ["- 技术服务：本站使用 {{tech_provider}} 提供的建站系统。{{tech_provider}} 只提供技术服务，不是推广员计划的一方，不计算、不经手、也不支付提成。",
    "- 建站软件：本站用开源软件 Q站 自己搭建。Q站 的开发者不是推广员计划的一方，不计算、不经手、也不支付提成。"],
  ["- 暗示自己是本站或 {{tech_provider}} 的员工，", "- 暗示自己是本站或 Q站 开发者的员工，"],
  ["- Technical service: this Site runs on a shop system provided by {{tech_provider}}. {{tech_provider}} provides the technology only. It is not a party to the referral program and does not calculate, handle or pay commission.",
    "- Software: this Site runs the open-source Q站 software. The Q站 developers are not a party to the referral program and do not calculate, handle or pay commission."],
  ["- suggest you are staff of the Site or of {{tech_provider}},", "- suggest you are staff of the Site or of the Q站 developers,"],
  ["- 技术服务：本站使用 {{tech_provider}} 提供的建站系统。{{tech_provider}} 只提供技术服务，不是本协议的一方，不经手货款和收益，也不对合作中的事项负责。",
    "- 建站软件：本站用开源软件 Q站 自己搭建。Q站 的开发者不是本协议的一方，不经手货款和收益，也不对合作中的事项负责。"],
  ["- Technical service: this Site runs on a shop system provided by {{tech_provider}}. {{tech_provider}} provides the technology only. It is not a party to this agreement, does not handle payments or earnings, and is not responsible for anything in this partnership.",
    "- Software: this Site runs the open-source Q站 software. The Q站 developers are not a party to this agreement, do not handle payments or earnings, and are not responsible for anything in this partnership."],
];
export function selfHostedLegalText(text: string): string {
  let t = text;
  for (const [hosted, own] of SELF_HOSTED_LINES) t = t.split(hosted).join(own);
  return t;
}
export const SELF_HOSTED_LEGAL_TEMPLATES = Object.fromEntries(
  Object.entries(LEGAL_TEMPLATES).map(([doc, t]) => [doc, { zh: selfHostedLegalText(t.zh), en: selfHostedLegalText(t.en) }]),
) as typeof LEGAL_TEMPLATES;
export const TEMPLATE_NOTE = "Q站模板：请在「法律与公司信息」里填好公司信息，并按你的实际情况修改后发布新版本";
export const TEMPLATE_UPDATE_NOTE = "Q站模板更新：你还没有改过这份文书，所以换成了新模板。要用自己的文字，修改后发布新版本即可";
