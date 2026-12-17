-- 文书版本表 legal_documents 和同意记录表 legal_consents，都只追加（触发器拦住改和删）。
-- 五份文书以 2026-10-24 上线的文本导入为 v1（起草时的 v0.x 编号都并入 v1，不产生同意记录）；
-- 前台显示「已发布且生效时间已到」的最高版本，后台发布新版本可以定在以后某天生效，到点自动切换。
CREATE TABLE IF NOT EXISTS legal_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_type TEXT NOT NULL,
  version INTEGER NOT NULL,
  effective_at INTEGER NOT NULL,
  body_zh_md TEXT NOT NULL,
  body_en_md TEXT NOT NULL,
  change_note TEXT NOT NULL DEFAULT '',
  is_major INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  published_at INTEGER
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS legal_documents_doc_version ON legal_documents (doc_type, version);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS legal_consents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  doc_type TEXT NOT NULL,
  version INTEGER NOT NULL,
  agreed_at INTEGER NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  site_id TEXT NOT NULL DEFAULT '',
  user_agent_hash TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS legal_consents_subject ON legal_consents (subject_type, subject_id);
--> statement-breakpoint
-- append-only: a published version and a consent are never changed or removed
CREATE TRIGGER IF NOT EXISTS legal_documents_no_update BEFORE UPDATE ON legal_documents
BEGIN SELECT RAISE(ABORT, 'legal_documents is append-only'); END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS legal_documents_no_delete BEFORE DELETE ON legal_documents
BEGIN SELECT RAISE(ABORT, 'legal_documents is append-only'); END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS legal_consents_no_update BEFORE UPDATE ON legal_consents
BEGIN SELECT RAISE(ABORT, 'legal_consents is append-only'); END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS legal_consents_no_delete BEFORE DELETE ON legal_consents
BEGIN SELECT RAISE(ABORT, 'legal_consents is append-only'); END;
--> statement-breakpoint
INSERT INTO legal_documents (doc_type, version, effective_at, body_zh_md, body_en_md, change_note, is_major, created_by, created_at, published_at)
SELECT 'terms', 1, 1792771200000, '- 运营者 / Operator：STARRY AI AGENT LLC，5830 E 2nd St, Ste 7000, Casper, Wyoming 82609, USA
- 联系邮箱 / Contact：support@aiqq.io

---

### 1. 适用范围
1.1 本服务条款（下称「本条款」）适用于您访问和使用 aiqq.io 及其代理分站（下称「本站」）、购买本站商品或服务的全部行为。本站由 STARRY AI AGENT LLC（一家依美国怀俄明州法律设立的有限责任公司，下称「我们」）运营。
1.2 您点击「我已阅读并同意」、提交订单、付款或申请成为代理 / 推广员，即表示您已阅读、理解并同意本条款、《隐私政策》和《退款与交付政策》。如不同意，请勿使用本站。
1.3 代理和推广员另须遵守各自的协议；该协议与本条款冲突时，就该特定事项以该协议为准。

### 2. 资格与未成年人
2.1 您须年满 18 周岁，或已达您所在地的法定成年年龄（以较高者为准），并具备完全民事行为能力，方可下单。
2.2 本站不面向未成年人。如我们发现订单由未成年人提交，可取消订单并按原路退款（已交付且已使用的除外）。监护人发现未成年人使用本站的，请联系我们。
2.3 您承诺您所在地的法律允许您购买和使用所购商品，并且您不是美国或联合国制裁名单上的人员，也不位于受全面制裁的国家或地区。我们可以拒绝向受制裁地区或人员提供服务。

### 3. 我们提供的商品和服务
3.1 本站销售数字商品和数字服务，包括但不限于：兑换码 / 卡密、AI 工具会员代充值（如 GPT 代充）、虚拟卡开卡、账户充值及其他在商品页列明的服务（统称「商品」）。
3.2 **独立性声明**：本站与 OpenAI、Anthropic、Google、Apple 及商品页提及的任何第三方品牌**无隶属、授权或合作关系**。第三方名称和商标仅用于说明商品的用途，归其各自权利人所有。
3.3 第三方服务（例如 AI 工具本身、发卡机构、充值平台）由第三方依其自身条款提供。您使用第三方服务须遵守其条款；第三方因其自身原因（包括封号、停服、改价、地区限制）导致的问题，我们仅在《退款与交付政策》列明的范围内负责。
3.4 商品详情、价格、库存、交付方式和售后规则以下单时商品页显示的为准。我们会尽力保持信息准确，但如出现明显的标价错误（例如价格远低于成本），我们可取消相关订单并全额退款。

### 4. 下单、付款与价格
4.1 价格以人民币（CNY）或页面显示的货币计价。使用 USDT 付款时，应付 USDT 数量以下单时页面显示的金额为准，须在页面显示的时限内**一次足额**转入页面显示的地址和网络。
4.2 支持的付款方式以页面显示为准，可能包括：支付宝、第三方聚合支付（如 ZPay、虎皮椒）、USDT（BSC、Plasma、Polygon、Arbitrum 等网络，**暂不支持 TRC20**）。
4.3 我们可以对某些订单限定付款方式（例如超过一定金额的订单须使用 USDT），具体规则以下单页面为准。
4.4 **加密货币风险**：区块链转账一经确认即不可撤回。因您选错网络、转错地址、少转、多转、超时转账或通过交易所转账导致的资金损失或延迟，由您自行承担；我们会在能核实的情况下尽力协助，但不保证能找回。加密货币价格波动以及您所在地对加密货币的监管限制，由您自行判断并承担风险。
4.5 付款完成后，订单在系统确认收款后才视为成立。超时未付款的订单会自动取消。
4.6 第三方支付机构可能向您收取手续费，以页面显示为准。

### 5. 交付
5.1 数字商品通常通过页面、「查看订单」/「查看我的卡」页面及您留下的电子邮箱交付。请确保邮箱填写正确；因邮箱填写错误、被拦截或进入垃圾箱导致未收到的，可在订单查询页面查看。
5.2 部分商品需人工处理、补货或风控审核，交付时间以商品页说明和《退款与交付政策》为准。
5.3 交付完成后，商品的保管责任即转移给您。请勿向他人泄露卡密、卡号、CVV、订单查询密码或验证码。

### 6. 风控与安全审核
6.1 为防止盗刷、欺诈、洗钱和滥用，我们会对每笔订单进行自动及人工风险评估，评估依据可能包括付款信息、IP 地址、设备信息、下单频率、邮箱等（详见《隐私政策》）。
6.2 根据风险评估结果，我们可以：要求补充验证、暂停交付（「风控暂缓」）、人工审核、拒绝订单、取消订单并原路退款、限制某些付款方式，或拒绝今后向您提供服务。我们无需披露具体的风控规则。
6.3 被风控暂缓的订单在审核通过后继续交付；审核未通过的，我们会原路退回您实际支付的金额（加密货币付款的退款方式见《退款与交付政策》）。
6.4 如有合理理由怀疑订单涉及盗用的支付账户、银行卡或其他违法行为，我们可以保留相关记录，并在法律要求时配合执法或支付机构调查。
6.5 在出现系统故障、价格错误、大规模攻击等紧急情况时，我们可以临时暂停下单或交付，已付款订单会在恢复后继续处理或退款。

### 7. 您的账户与安全
7.1 普通顾客无需注册账户，凭邮箱和订单查询密码查看订单。代理、批发商和推广员须注册合作伙伴账户，并按要求开启两步验证（TOTP）。
7.2 您应妥善保管您的密码、订单查询密码、两步验证设备和邮箱。通过您的凭据进行的操作视为您本人的操作。
7.3 我们**绝不会**通过邮件、聊天或电话向您索要密码、两步验证码或完整卡号。发现账户异常请立即联系我们。
7.4 我们可以因安全原因要求您重设密码、重新验证身份，或临时冻结账户。

### 8. 禁止行为
您不得：
(a) 使用盗取的、未经授权的支付账户、银行卡或加密货币下单；
(b) 恶意拒付、虚假投诉，或在已收到商品后发起退单（chargeback）；
(c) 利用系统漏洞、价格错误、优惠券或抽奖规则漏洞获利，或使用多个账户、设备、邮箱刷单、刷奖、刷佣金；
(d) 用自动化工具大量抓取、攻击、压测本站，或绕过人机验证；
(e) 将所购商品用于洗钱、诈骗、违反第三方服务条款或任何违法用途；
(f) 冒充我们、我们的员工或代理。
违反上述规定的，我们可以取消订单、冻结未交付商品和未结算款项、追回已发放的优惠或佣金，并保留追究法律责任的权利。

### 9. 优惠、抽奖与活动
优惠券、抽奖、推广活动等以活动页面公布的规则（包括奖品、中奖概率、有效期、上限）为准。活动奖品在订单交付后生效；订单退款的，相关奖品作废或从退款中扣回。我们可以对异常参与行为取消资格。

### 10. 代理分站
10.1 部分店面由独立代理以其自己的名称和域名经营（「代理分站」）。代理是独立经营者，不是我们的员工或法定代表人。
10.2 订单所属站点在下单时确定。除非该代理分站页面明确说明由代理自行收款，订单的商品供应和交付由我们负责，本条款同样适用。
10.3 由代理自行收款的订单，代理负责收款确认；退款由我们与代理按《退款与交付政策》处理。代理在本条款之外向您作出的任何额外承诺，由代理自行负责。

### 11. 知识产权
本站的页面设计、文字、标识、程序和数据库归我们或相应权利人所有。未经书面许可，不得复制、镜像或用于商业用途。

### 12. 免责声明
12.1 本站及商品按「现状」和「现有」提供。在法律允许的最大范围内，我们不就第三方服务的持续可用性、适用于您特定目的或不被第三方封禁作出保证。
12.2 我们不对因不可抗力、第三方服务变更、支付机构或区块链网络故障、政府行为、网络攻击等我们无法合理控制的原因造成的延迟或失败承担责任，但会尽力协助处理。

### 13. 责任限制
在法律允许的最大范围内，我们就任一订单承担的全部责任以您就该订单实际支付的金额为限；我们不对任何间接、附带、特殊或后果性损失（包括利润损失、数据丢失、账号被第三方封禁造成的损失）承担责任。本条不排除依法不能排除的责任。

### 14. 赔偿
如因您违反本条款或违法使用商品导致我们遭受第三方索赔、罚款或损失，您应赔偿我们由此产生的合理损失和费用（包括合理律师费）。

### 15. 服务变更与终止
我们可以随时修改、暂停或停止任何商品或服务。我们可以因您违反本条款而暂停或终止向您提供服务。已付款但未交付的订单，我们会交付或退款。

### 16. 争议解决与适用法律
16.1 **先协商**：如有任何争议，请先发邮件至 support@aiqq.io，写明订单号和诉求。双方应在 30 天内友好协商解决。
16.2 **适用法律**：本条款受美国怀俄明州法律管辖（不适用其冲突法规则）。
16.3 **管辖法院**：协商不成的，由美国怀俄明州纳特罗纳县（Natrona County）的州法院或怀俄明州联邦地区法院专属管辖。小额争议可向有管辖权的小额法庭起诉。
16.4 **放弃集体诉讼**：在法律允许的范围内，您只能以个人名义提出主张，不得参与集体诉讼或代表诉讼。
16.5 如您所在地法律赋予消费者不可放弃的权利（例如在居住地法院起诉的权利），本条不影响该等权利。
16.6 **退单**：在向银行或支付机构发起退单前，请先联系我们处理，多数问题可在 1-3 个工作日内解决。

### 17. 其他
17.1 本条款可能不时更新。更新后的版本在本站公布并注明生效日期；重大变更会在首页或邮件中提示。更新生效后继续使用本站即视为接受。下单时适用当时有效的版本。
17.2 本条款中英文版本具有同等效力；如不一致，以英文版本为准。
17.3 本条款任何条款被认定无效的，不影响其他条款的效力。
17.4 我们未行使某项权利，不构成放弃该权利。', '- 运营者 / Operator：STARRY AI AGENT LLC，5830 E 2nd St, Ste 7000, Casper, Wyoming 82609, USA
- 联系邮箱 / Contact：support@aiqq.io

---

### 1. Scope
1.1 These Terms of Service ("Terms") govern your access to and use of aiqq.io and its agent sub-sites (the "Site"), and any purchase of products or services on the Site. The Site is operated by STARRY AI AGENT LLC, a limited liability company organized under the laws of the State of Wyoming, USA ("we", "us").
1.2 By ticking "I have read and agree", placing an order, making a payment, or applying to become an agent or referrer, you confirm that you have read, understood and agree to these Terms, our Privacy Policy and our Refund & Delivery Policy. If you do not agree, do not use the Site.
1.3 Agents and referrers are also bound by their own agreements, which prevail over these Terms on the matters they cover.

### 2. Eligibility and Minors
2.1 You must be at least 18 years old, or the age of majority where you live if higher, and have full legal capacity to place an order.
2.2 The Site is not directed at minors. If we learn an order was placed by a minor, we may cancel it and refund it to the original payment method (except for products already delivered and used). Parents or guardians who become aware of such use should contact us.
2.3 You confirm that the laws where you live allow you to buy and use the products you order, that you are not on any U.S. or UN sanctions list, and that you are not located in a comprehensively sanctioned country or region. We may refuse service to sanctioned persons or regions.

### 3. Our Products and Services
3.1 The Site sells digital goods and digital services, including redemption codes / card keys, top-up services for AI tool subscriptions (such as GPT top-up), virtual card issuance, account top-ups, and other services listed on product pages ("Products").
3.2 **Independence.** We are **not affiliated with, authorized by, or partnered with** OpenAI, Anthropic, Google, Apple or any third-party brand mentioned on the Site. Third-party names and trademarks are used only to describe what a Product is for and belong to their owners.
3.3 Third-party services (the AI tools themselves, card issuers, top-up platforms) are provided by those third parties under their own terms, which you must follow. For problems caused by a third party (including account bans, service shutdowns, price changes or regional restrictions), our responsibility is limited to what our Refund & Delivery Policy states.
3.4 Product details, prices, stock, delivery method and after-sales rules are as shown on the product page when you order. If a Product is obviously mispriced (for example far below cost), we may cancel the order and refund it in full.

### 4. Orders, Payment and Prices
4.1 Prices are in Chinese yuan (CNY) or the currency shown. For USDT payments, the amount of USDT due is the amount shown at checkout and must be sent **in a single, exact transfer** to the address and network shown, within the time limit shown.
4.2 Available payment methods are shown at checkout and may include Alipay, third-party payment aggregators (such as ZPay and Xunhupay), and USDT on networks such as BSC, Plasma, Polygon and Arbitrum (**TRC20 is not currently supported**).
4.3 We may restrict which payment methods are available for certain orders (for example, orders above a certain amount may require USDT), as shown at checkout.
4.4 **Crypto risks.** Blockchain transfers are irreversible once confirmed. You bear any loss or delay caused by choosing the wrong network, sending to the wrong address, sending too little or too much, paying late, or paying from an exchange. We will help where we can verify the transfer but cannot guarantee recovery. You are responsible for assessing price volatility and any restrictions on cryptocurrency where you live.
4.5 An order is formed only once our system confirms payment. Unpaid orders are cancelled automatically when the payment window expires.
4.6 Payment providers may charge you fees, as shown at checkout.

### 5. Delivery
5.1 Digital Products are normally delivered on the order page, the "View order" / "View my card" page, and to the email address you provide. Please enter your email correctly; if an email is mistyped, blocked or filtered as spam, you can still view your order on the order lookup page.
5.2 Some Products require manual processing, restocking or a risk review. Delivery times are stated on the product page and in our Refund & Delivery Policy.
5.3 Once delivered, you are responsible for keeping the Product safe. Never share card keys, card numbers, CVV, order lookup passwords or verification codes.

### 6. Risk Control and Security Review
6.1 To prevent card fraud, account theft, money laundering and abuse, we assess every order automatically and, where needed, manually, using information such as payment details, IP address, device information, order frequency and email (see our Privacy Policy).
6.2 Based on that assessment we may: ask for extra verification, hold delivery ("risk hold"), review the order manually, decline or cancel the order with a refund to the original payment method, restrict payment methods, or refuse future service. We do not have to disclose our risk rules.
6.3 Held orders are delivered once cleared. If an order does not pass review, we refund the amount you actually paid (see our Refund & Delivery Policy for crypto refunds).
6.4 Where we reasonably suspect stolen payment credentials or other unlawful activity, we may keep records and cooperate with law enforcement or payment providers where the law requires.
6.5 In emergencies such as system failures, pricing errors or large-scale attacks, we may temporarily pause ordering or delivery. Paid orders will be processed or refunded once service resumes.

### 7. Accounts and Security
7.1 Ordinary customers do not need an account; orders are viewed with an email address and order lookup password. Agents, wholesalers and referrers must register a partner account and turn on two-step verification (TOTP) as required.
7.2 Keep your passwords, order lookup password, two-step device and email secure. Actions taken with your credentials are treated as yours.
7.3 We will **never** ask for your password, two-step code or full card number by email, chat or phone. Contact us immediately if you notice unusual activity.
7.4 We may require a password reset or identity re-verification, or temporarily freeze an account, for security reasons.

### 8. Prohibited Conduct
You must not:
(a) pay with stolen or unauthorized payment accounts, cards or cryptocurrency;
(b) file bad-faith disputes or false complaints, or charge back an order after receiving the Product;
(c) exploit bugs, pricing errors, coupon or lottery rules, or use multiple accounts, devices or emails to farm orders, prizes or commissions;
(d) scrape, attack or load-test the Site with automated tools, or bypass human verification;
(e) use Products for money laundering, fraud, violating third-party terms, or any unlawful purpose;
(f) impersonate us, our staff or our agents.
If you do, we may cancel orders, withhold undelivered Products and unsettled amounts, claw back coupons, prizes or commissions, and pursue legal remedies.

### 9. Promotions, Lottery and Campaigns
Coupons, lottery draws and promotions follow the rules published on the campaign page (including prizes, odds, validity and caps). Prizes take effect after the related order is delivered; if the order is refunded, the prize is voided or deducted from the refund. We may disqualify abnormal participation.

### 10. Agent Sub-sites
10.1 Some storefronts are run by independent agents under their own name and domain ("agent sub-sites"). Agents are independent businesses, not our employees or legal representatives.
10.2 The site an order belongs to is fixed when the order is placed. Unless the agent sub-site clearly states that the agent collects payment directly, we supply and deliver the Products and these Terms apply.
10.3 For orders where the agent collects payment, the agent confirms the payment, and refunds are handled by us and the agent under our Refund & Delivery Policy. Any extra promise an agent makes to you beyond these Terms is the agent''s own responsibility.

### 11. Intellectual Property
The Site''s design, text, logos, software and databases belong to us or their respective owners. You may not copy, mirror or commercially use them without our written permission.

### 12. Disclaimers
12.1 The Site and Products are provided "as is" and "as available". To the fullest extent permitted by law, we make no warranty that third-party services will remain available, fit your particular purpose, or not be restricted by the third party.
12.2 We are not liable for delays or failures caused by events beyond our reasonable control, including force majeure, third-party service changes, payment-provider or blockchain network failures, government action and cyberattacks, but we will help where we can.

### 13. Limitation of Liability
To the fullest extent permitted by law, our total liability for any order is limited to the amount you actually paid for that order, and we are not liable for any indirect, incidental, special or consequential loss (including lost profits, lost data, or losses from a third party suspending your account). Nothing in these Terms excludes liability that cannot be excluded by law.

### 14. Indemnity
You will indemnify us against reasonable losses and costs (including reasonable legal fees) arising from third-party claims, fines or losses caused by your breach of these Terms or unlawful use of Products.

### 15. Changes and Termination
We may change, suspend or discontinue any Product or service at any time, and may suspend or end your access if you breach these Terms. Paid but undelivered orders will be delivered or refunded.

### 16. Disputes and Governing Law
16.1 **Talk to us first.** Email support@aiqq.io with your order number and what you want. Both sides will try in good faith to resolve the dispute within 30 days.
16.2 **Governing law.** These Terms are governed by the laws of the State of Wyoming, USA, without regard to conflict-of-law rules.
16.3 **Courts.** If the dispute is not resolved, the state courts located in Natrona County, Wyoming, or the United States District Court for the District of Wyoming, have exclusive jurisdiction. Either party may bring an eligible claim in small-claims court instead.
16.4 **No class actions.** To the extent permitted by law, claims may be brought only individually, not as a plaintiff or class member in any class or representative action.
16.5 Nothing in this section removes mandatory consumer rights you have under the law where you live (such as a right to sue in your local courts).
16.6 **Chargebacks.** Please contact us before opening a dispute with your bank or payment provider; most issues are resolved within 1-3 business days.

### 17. General
17.1 We may update these Terms. The updated version will be posted on the Site with its effective date, and material changes will be highlighted on the Site or by email. Continuing to use the Site after the effective date means you accept the update. Each order is governed by the version in force when it was placed.
17.2 The Chinese and English versions have equal force; if they differ, the English version prevails.
17.3 If any provision is found invalid, the rest remain in effect.
17.4 Our failure to enforce a right is not a waiver of it.', '首版：2026-10-24 上线的文本（起草时的 v0.x 都并入 v1）', 0, 'import', strftime('%s','now') * 1000, strftime('%s','now') * 1000
WHERE NOT EXISTS (SELECT 1 FROM legal_documents WHERE doc_type = 'terms');
--> statement-breakpoint
INSERT INTO legal_documents (doc_type, version, effective_at, body_zh_md, body_en_md, change_note, is_major, created_by, created_at, published_at)
SELECT 'privacy', 1, 1792771200000, '- 数据控制者 / Controller：STARRY AI AGENT LLC，5830 E 2nd St, Ste 7000, Casper, Wyoming 82609, USA
- 隐私联系邮箱 / Privacy contact：privacy@aiqq.io（可转发到 support@aiqq.io）

---

### 1. 我们是谁
aiqq.io 及其代理分站（「本站」）由 STARRY AI AGENT LLC（「我们」）运营。本政策说明我们收集哪些个人信息、为什么收集、怎样使用和保护，以及您有哪些权利。

### 2. 我们收集的信息
| 类别 | 具体内容 | 来源 |
|---|---|---|
| 联系信息 | 电子邮箱 | 您下单时填写 |
| 订单信息 | 商品、金额、订单号、下单时间、订单查询密码（加密保存）、交付记录 | 下单和交付过程 |
| 付款信息 | 付款方式、支付机构交易号、付款状态；USDT 付款的付款地址、交易哈希和网络 | 支付机构 / 区块链公开数据 |
| 设备和网络信息 | IP 地址、大致地区、浏览器类型、设备标识、访问时间 | 自动收集 |
| 风控信息 | 风险评分、触发的风控规则、人机验证结果 | 我们的系统和 Cloudflare Turnstile |
| 客服信息 | 您发给我们的邮件、聊天记录（包括 AI 客服对话） | 您主动提供 |
| 合作伙伴信息（仅代理 / 推广员） | 姓名或昵称、登录邮箱、密码（加密散列）、两步验证密钥（加密）、收款账户、实名或营业执照资料（如适用）、佣金和结算记录 | 您申请和使用时提供 |
| 虚拟卡信息（仅开卡商品） | 卡号、有效期、CVV 等，**加密保存**；邮件中只显示末四位 | 发卡过程 |

我们**不收集**您的银行卡号或支付宝密码：这些由支付机构直接处理。

### 3. 我们为什么使用这些信息
- **履行订单**：处理付款、交付商品、发送订单邮件、提供售后（合同履行所必需）。
- **风控和安全**：识别和阻止盗刷、欺诈、刷单、攻击（合法利益 / 法律义务）。
- **客服**：回复您的问题，包括由 AI 客服协助回答（合法利益）。
- **合作伙伴管理**：计算和结算佣金、防止自我推荐和作弊（合同履行）。
- **法律与财务**：记账、税务、配合合法的调查请求（法律义务）。
- **改进服务**：统计分析访问和下单情况，仅使用汇总数据（合法利益）。
我们**不出售**您的个人信息，**不**将其用于第三方广告。

### 4. 自动化决策（风控评分）
我们的系统会根据第 2 条中的信息自动为订单打分，分数较高的订单可能被暂缓交付、人工审核或拒绝。如您认为结果有误，可发邮件至 support@aiqq.io 要求人工复核并说明理由。

### 5. 我们与谁共享信息
我们只在必要范围内与以下服务商共享信息，并要求其保密：
- **云服务和网络**：Amazon Web Services（服务器和备份，新加坡区域）、Cloudflare（网络加速、安全防护、Turnstile 人机验证）；
- **支付**：支付宝、ZPay、虎皮椒等支付机构；USDT 付款的数据本身记录在公开区块链上；
- **邮件**：Resend（发送订单邮件）；
- **AI 客服**：Cloudflare Workers AI、Anthropic（只处理您在客服对话中输入的内容，不接触订单和付款数据）；
- **商品履约方**：为完成代充、开卡等服务所必需的第三方平台；
- **代理分站**：在代理分站下的订单，该代理可看到订单号、金额、状态和您的邮箱以便售后，但**看不到卡密或完整卡号**；
- **法律要求**：依法应执法机关、法院或监管机构的合法要求，或为保护我们、用户或公众的权利和安全。
公司被合并、收购时，信息可能随业务转移，并继续受本政策约束。

### 6. 跨境传输
我们是美国公司，服务器位于新加坡，服务商可能位于美国或其他国家。您使用本站即理解您的信息会被传输到您所在国家或地区以外处理。我们采取加密、访问控制和合同约束等措施保护跨境传输的信息。如您位于中国大陆，您同意为完成订单将您的个人信息传输至境外处理。

### 7. 保存期限
| 信息 | 保存期限（建议） |
|---|---|
| 订单和付款记录 | 订单完成后 5 年（财务和税务需要） |
| 风控记录 | 2 年 |
| 访问日志、IP | 180 天 |
| 客服对话 | 1 年 |
| 虚拟卡完整卡号和 CVV | CVV 仅首次展示，不长期保存；卡号在卡片注销后 180 天内删除 |
| 合作伙伴资料 | 合作结束后 5 年 |
| 加密备份 | 按备份轮换周期自动删除 |
期限届满后，我们会删除或匿名化处理。

### 8. 安全措施
我们使用 HTTPS 加密传输；对卡密、卡号、密码、两步验证密钥等敏感信息加密或散列保存；限制员工和代理访问权限；合作伙伴登录须使用两步验证；每日进行加密备份。但任何系统都无法保证绝对安全。如发生可能影响您权益的数据安全事件，我们会依法及时通知您。

### 9. 您的权利
视您所在地的法律（例如中国《个人信息保护法》、欧盟 GDPR、美国各州隐私法），您可以：查阅、复制、更正、删除您的个人信息；撤回同意；反对或限制某些处理；要求解释自动化决策；向当地监管机构投诉。请发邮件至 privacy@aiqq.io，写明订单邮箱和请求，我们会在核实身份后 15 个工作日内答复（法律另有规定的从其规定）。为履行法律义务或处理争议所需的信息，可能无法立即删除。

### 10. Cookie 和类似技术
本站只使用**必要的** Cookie 和本地存储，用于：保持登录状态（合作伙伴后台）、购物车、语言和主题偏好、防止跨站攻击，以及 Cloudflare 的安全防护和人机验证。我们**不使用**广告 Cookie 或第三方跟踪 Cookie。您可以在浏览器中清除或禁止 Cookie，但部分功能（如购物车、登录）可能无法使用。如今后增加分析类 Cookie，我们会先更新本政策，并在需要时征得您的同意。

### 11. 未成年人
本站不面向 18 周岁以下人士，我们不会有意收集未成年人的信息。如您发现未成年人向我们提供了信息，请联系我们删除。

### 12. 政策更新
我们可能更新本政策，更新后会在本站公布并注明生效日期；重大变更会在首页或邮件中提示。

### 13. 联系我们
STARRY AI AGENT LLC，5830 E 2nd St, Ste 7000, Casper, Wyoming 82609, USA；privacy@aiqq.io。', '- 数据控制者 / Controller：STARRY AI AGENT LLC，5830 E 2nd St, Ste 7000, Casper, Wyoming 82609, USA
- 隐私联系邮箱 / Privacy contact：privacy@aiqq.io（可转发到 support@aiqq.io）

---

### 1. Who We Are
aiqq.io and its agent sub-sites (the "Site") are operated by STARRY AI AGENT LLC ("we", "us"). This policy explains what personal information we collect, why, how we use and protect it, and your rights.

### 2. Information We Collect
| Category | Details | Source |
|---|---|---|
| Contact | Email address | You, at checkout |
| Order | Products, amount, order number, time, order lookup password (stored encrypted), delivery records | Ordering and delivery |
| Payment | Payment method, provider transaction ID, status; for USDT, the sending address, transaction hash and network | Payment providers / public blockchain |
| Device and network | IP address, approximate location, browser type, device identifier, access times | Collected automatically |
| Risk control | Risk score, triggered rules, human-verification result | Our systems and Cloudflare Turnstile |
| Support | Emails and chat messages you send us (including AI support chats) | You |
| Partners only (agents / referrers) | Name or nickname, login email, password (hashed), two-step secret (encrypted), payout account, ID or business licence where required, commission and settlement records | You, when applying and using the partner area |
| Virtual cards only | Card number, expiry, CVV, **stored encrypted**; emails show only the last four digits | Card issuance |

We **do not collect** your bank card number or Alipay password; payment providers handle those directly.

### 3. How We Use Information
- **Fulfil orders**: process payment, deliver Products, send order emails, provide after-sales support (necessary for the contract).
- **Risk control and security**: detect and stop fraud, stolen payments, abuse and attacks (legitimate interests / legal obligation).
- **Support**: answer your questions, including with help from an AI assistant (legitimate interests).
- **Partner management**: calculate and settle commissions, prevent self-referral and cheating (contract).
- **Legal and accounting**: bookkeeping, tax, and responding to lawful requests (legal obligation).
- **Improve the service**: aggregated statistics on visits and orders (legitimate interests).
We **do not sell** your personal information and **do not** use it for third-party advertising.

### 4. Automated Decisions (Risk Scoring)
Our system automatically scores orders using the information in section 2. Higher-scoring orders may be held, reviewed manually or declined. If you think a decision is wrong, email support@aiqq.io to ask for a human review and explain why.

### 5. Who We Share Information With
Only as needed, with providers bound to confidentiality:
- **Cloud and network**: Amazon Web Services (servers and backups, Singapore region), Cloudflare (network, security, Turnstile verification);
- **Payments**: Alipay, ZPay, Xunhupay and similar providers; USDT payment data is recorded on public blockchains;
- **Email**: Resend (order emails);
- **AI support**: Cloudflare Workers AI and Anthropic (only the text you type into the support chat; no order or payment data);
- **Fulfilment partners**: third-party platforms needed to complete top-ups, card issuance and similar services;
- **Agent sub-sites**: for orders on an agent''s site, that agent can see the order number, amount, status and your email for after-sales support, but **never card keys or full card numbers**;
- **Legal requirements**: in response to lawful requests from law enforcement, courts or regulators, or to protect the rights and safety of us, users or the public.
If our business is merged or acquired, information may transfer with it and remain covered by this policy.

### 6. International Transfers
We are a U.S. company, our servers are in Singapore, and our providers may be in the U.S. or elsewhere. By using the Site you understand your information will be processed outside your country or region. We protect transferred information with encryption, access controls and contractual safeguards. If you are in mainland China, you consent to your personal information being transferred abroad to fulfil your order.

### 7. Retention
| Information | Retention (proposed) |
|---|---|
| Order and payment records | 5 years after the order (accounting and tax) |
| Risk records | 2 years |
| Access logs and IP | 180 days |
| Support chats | 1 year |
| Full virtual card number and CVV | CVV shown once only, not kept long-term; card number deleted within 180 days after the card is closed |
| Partner records | 5 years after the partnership ends |
| Encrypted backups | Deleted automatically on the backup rotation schedule |
After that, we delete or anonymize the information.

### 8. Security
We use HTTPS; encrypt or hash sensitive data such as card keys, card numbers, passwords and two-step secrets; limit staff and agent access; require two-step verification for partner logins; and make encrypted daily backups. No system is perfectly secure. If a security incident may affect you, we will notify you as the law requires.

### 9. Your Rights
Depending on where you live (for example China''s Personal Information Protection Law, the EU GDPR or U.S. state privacy laws), you may access, copy, correct or delete your personal information; withdraw consent; object to or restrict certain processing; ask for an explanation of automated decisions; and complain to your local regulator. Email privacy@aiqq.io with your order email and request. We will reply within 15 business days after verifying your identity, unless the law sets another period. Information we must keep for legal obligations or disputes may not be deleted immediately.

### 10. Cookies and Similar Technologies
We use only **strictly necessary** cookies and local storage: keeping partners signed in, the shopping cart, language and theme preferences, protection against cross-site attacks, and Cloudflare security and human verification. We **do not use** advertising or third-party tracking cookies. You can clear or block cookies in your browser, but some features (cart, sign-in) may stop working. If we add analytics cookies later, we will update this policy first and ask for consent where required.

### 11. Children
The Site is not directed at anyone under 18 and we do not knowingly collect their information. Contact us if you believe a minor has given us information, and we will delete it.

### 12. Changes
We may update this policy. Updates will be posted on the Site with their effective date, and material changes will be highlighted on the Site or by email.

### 13. Contact
STARRY AI AGENT LLC, 5830 E 2nd St, Ste 7000, Casper, Wyoming 82609, USA; privacy@aiqq.io.', '首版：2026-10-24 上线的文本（起草时的 v0.x 都并入 v1）', 0, 'import', strftime('%s','now') * 1000, strftime('%s','now') * 1000
WHERE NOT EXISTS (SELECT 1 FROM legal_documents WHERE doc_type = 'privacy');
--> statement-breakpoint
INSERT INTO legal_documents (doc_type, version, effective_at, body_zh_md, body_en_md, change_note, is_major, created_by, created_at, published_at)
SELECT 'refund', 1, 1792771200000, '- 售后邮箱 / Support：support@aiqq.io

---

### 1. 数字商品的特性
本站出售的是数字商品和数字服务。卡密、兑换码、卡号一旦显示或发送，就可以被复制和使用，无法「退货」。因此：**商品一经交付（卡密已显示或已发送、代充已到账、虚拟卡已开出），原则上不支持无理由退款**，下文列明的情况除外。您在下单前勾选「我已阅读并同意」，即表示您同意在交付后放弃无理由退款的权利（在您所在地法律允许的范围内）。

### 2. 交付时间
| 商品类型 | 正常交付时间 | 说明 |
|---|---|---|
| 卡密 / 兑换码（有库存） | 付款确认后即时，通常 1 分钟内 | 页面显示，同时发邮件 |
| 卡密（需补货） | 72 小时内 | 补货后自动发货并邮件通知 |
| GPT 等 AI 工具代充 | 通常 30 分钟内，最长 24 小时 | 以商品页为准 |
| 虚拟卡开卡 | 通常 30 分钟内，最长 24 小时 | 完整卡号在「查看我的卡」页面查看 |
| 账户充值 | 以商品页为准 | — |
| 风控暂缓的订单 | 审核后交付，通常 24 小时内 | 见第 5 条 |
购物车订单中的每件商品分别交付；部分商品先到、部分商品等补货属于正常情况。

### 3. 可以退款或补发的情况
| 情况 | 处理方式 | 申请时限（建议） |
|---|---|---|
| 付款成功但超过上表最长时间仍未交付 | 您可选择继续等待或全额退款 | 随时 |
| 购物车中某件商品 72 小时内补不上货 | 您可选择继续等待或退该件商品 | 随时 |
| 卡密 / 兑换码无效、已被使用（非您本人使用） | 核实后补发或退款 | 交付后 **24 小时内** |
| 代充未到账或充错账号（非您填错） | 重新处理或退款 | 交付后 **72 小时内** |
| 虚拟卡开出后无法使用（非您操作导致） | 换卡或退款（扣除已产生的第三方费用） | 交付后 **24 小时内** |
| 商品与页面描述明显不符 | 补发、换货或退款 | 交付后 **72 小时内** |
| 重复付款、多付款 | 退还多付部分 | 30 天内 |
| 风控审核未通过、我们取消订单 | 全额退款 | 自动处理 |
| 明显标价错误被我们取消 | 全额退款 | 自动处理 |
申请时请提供订单号、问题截图或录屏（例如兑换失败的提示页面），以便我们与供货方核实。核实一般在 1-3 个工作日内完成。

### 4. 不予退款的情况
- 商品已正常交付且有效，您改变主意、买错、不会用或不再需要；
- 您填错邮箱、账号、地区等信息导致无法使用；
- 卡密或卡号在交付后被您泄露给他人或被他人使用；
- 第三方服务在交付后封禁、限制您的账号，或因您违反其条款导致无法使用；
- 超过上表的申请时限；
- 违反《服务条款》第 8 条的订单。

### 5. 风控暂缓与审核
被风控系统暂缓的订单不会交付，直到审核完成。审核期间我们可能请您补充信息。审核通过即交付；审核未通过的，订单取消并全额原路退款。您可以随时申请取消处于暂缓状态的订单并获得全额退款。

### 6. 退款方式与到账时间
| 付款方式 | 退款方式 | 到账时间 |
|---|---|---|
| 支付宝 / ZPay / 虎皮椒 | 原路退回 | 处理后 1-7 个工作日，视支付机构而定 |
| USDT | 退回 USDT，见下文 | 处理后 1-3 个工作日 |
| 代理自收款订单 | 由代理或我们原路退回 | 处理后 1-7 个工作日 |
**USDT 退款规则：**
- 退款以您**实际到账的 USDT 数量**计算，不按人民币重新换算；
- 默认退回同一网络上的付款地址；如付款来自交易所，请提供您本人在同一网络上的收款地址；
- 退款金额扣除该网络当时的转账手续费（gas）；
- 少付：可在订单时限内补足，或申请退回已付部分（扣除手续费）；
- 多付：多付部分扣除手续费后退回；
- 转错网络或地址的资金，如我们无法控制，则无法退回。

**部分退款**：购物车订单可以按单件商品退款。使用优惠券或参与抽奖的订单，退款按实付金额计算，相关优惠券、奖品作废或从退款中扣回。

### 7. 退单（chargeback）
如您有问题，请先联系我们。对于商品已正常交付的订单发起退单的，我们会向支付机构提交交付记录申诉，并可拒绝今后向您提供服务。

### 8. 联系我们
发邮件至 support@aiqq.io，标题写「退款 + 订单号」。我们的客服时间为北京时间 14:00-02:00，其他时间的邮件会在下一个客服时段处理。', '- 售后邮箱 / Support：support@aiqq.io

---

### 1. Nature of Digital Products
We sell digital goods and digital services. Once a card key, redemption code or card number is displayed or sent, it can be copied and used, so it cannot be "returned". Therefore, **once a Product has been delivered (the code is displayed or sent, the top-up has arrived, or the virtual card has been issued), it is generally not refundable for change of mind**, except as set out below. By ticking "I have read and agree" before ordering, you agree to give up any right to a no-reason refund after delivery, to the extent the law where you live allows.

### 2. Delivery Times
| Product type | Normal delivery | Notes |
|---|---|---|
| Card keys / codes (in stock) | Instantly after payment is confirmed, usually within 1 minute | Shown on the page and emailed |
| Card keys (restocking) | Within 72 hours | Sent automatically after restocking, with an email |
| AI tool top-ups (e.g. GPT) | Usually within 30 minutes, at most 24 hours | See product page |
| Virtual card issuance | Usually within 30 minutes, at most 24 hours | Full card number on the "View my card" page |
| Account top-ups | As stated on the product page | — |
| Orders on risk hold | After review, usually within 24 hours | See section 5 |
Items in a cart order are delivered separately; some items arriving first while others wait for restocking is normal.

### 3. When We Refund or Replace
| Situation | What we do | Time limit to report (proposed) |
|---|---|---|
| Paid, but not delivered within the maximum time above | You choose to keep waiting or get a full refund | Any time |
| A cart item cannot be restocked within 72 hours | You choose to keep waiting or get that item refunded | Any time |
| Card key / code is invalid or already used (not by you) | Replacement or refund after verification | **Within 24 hours** of delivery |
| Top-up not received or sent to the wrong account (not your typo) | Redo or refund | **Within 72 hours** of delivery |
| Virtual card does not work after issuance (not caused by you) | Replacement or refund, less third-party fees already incurred | **Within 24 hours** of delivery |
| Product clearly differs from its description | Replacement or refund | **Within 72 hours** of delivery |
| Duplicate payment or overpayment | Excess refunded | Within 30 days |
| Order fails risk review or is cancelled by us | Full refund | Automatic |
| Order cancelled by us for an obvious pricing error | Full refund | Automatic |
Please include your order number and a screenshot or screen recording (for example the failed redemption page) so we can verify with the supplier. Verification usually takes 1-3 business days.

### 4. When We Do Not Refund
- The Product was delivered and works, and you changed your mind, bought the wrong item, cannot use it, or no longer need it;
- You entered the wrong email, account, region or other details;
- You shared the code or card number with others, or someone else used it, after delivery;
- A third-party service restricted or banned your account after delivery, or you broke its terms;
- You reported after the time limit above;
- The order breaches section 8 of our Terms of Service.

### 5. Risk Holds and Review
Orders held by our risk system are not delivered until review is complete. We may ask you for more information. If the order passes, it is delivered; if not, it is cancelled and fully refunded to the original payment method. You may ask to cancel a held order at any time for a full refund.

### 6. Refund Methods and Timing
| Payment method | Refund method | Timing |
|---|---|---|
| Alipay / ZPay / Xunhupay | Back to the original method | 1-7 business days after processing, depending on the provider |
| USDT | In USDT, see below | 1-3 business days after processing |
| Agent-collected orders | Back to the original method, by the agent or us | 1-7 business days after processing |
**USDT refunds:**
- Refunds are based on the **amount of USDT we actually received**, not re-converted from CNY;
- By default we refund to the sending address on the same network. If you paid from an exchange, give us an address you own on the same network;
- The network transfer fee (gas) at the time is deducted;
- Underpayment: top up within the order window, or ask for a refund of what you paid (less fees);
- Overpayment: the excess is refunded, less fees;
- Funds sent to the wrong network or address cannot be returned if we do not control them.

**Partial refunds.** Cart orders can be refunded item by item. For orders that used a coupon or won a lottery prize, refunds are based on the amount actually paid, and the related coupon or prize is voided or deducted.

### 7. Chargebacks
Please contact us first. If you charge back an order that was delivered correctly, we will submit the delivery records to the payment provider and may refuse future service.

### 8. Contact
Email support@aiqq.io with the subject "Refund + order number". Support hours are 14:00-02:00 Beijing time (UTC+8); emails outside those hours are handled in the next support window.', '首版：2026-10-24 上线的文本（起草时的 v0.x 都并入 v1）', 0, 'import', strftime('%s','now') * 1000, strftime('%s','now') * 1000
WHERE NOT EXISTS (SELECT 1 FROM legal_documents WHERE doc_type = 'refund');
--> statement-breakpoint
INSERT INTO legal_documents (doc_type, version, effective_at, body_zh_md, body_en_md, change_note, is_major, created_by, created_at, published_at)
SELECT 'agent', 1, 1792771200000, '- 平台方 / Platform：STARRY AI AGENT LLC，5830 E 2nd St, Ste 7000, Casper, Wyoming 82609, USA（「平台」）
- 代理 / Agent：在平台后台注册并通过审核的个人或企业（「代理」）

---

### 1. 合作关系
1.1 平台向代理提供带代理自有名称和域名的分站、商品目录、自动发货和后台。代理负责推广自己的分站并为顾客提供售前和售后沟通。
1.2 代理是**独立经营者**。双方不构成雇佣、合伙、合资或代理人关系。代理无权以平台名义签约或作出承诺，自行承担其经营成本、税费和所在地的合规义务（包括必要的营业执照和备案）。
1.3 本协议是《服务条款》的补充；分站上的顾客订单同样适用《服务条款》《隐私政策》和《退款与交付政策》，代理不得向顾客提供与之相冲突的承诺。

### 2. 代理等级
| 等级 | 条件 | 主要权限 |
|---|---|---|
| 基础 | 注册 + 两步验证 | 分站、查看本站订单、佣金 |
| 认证 | 实名认证 + 缴纳 ¥1,000 保证金 | 以上 + 可申请自有收款等功能 |
| 合作 | 营业执照 + 缴纳 ¥5,000 保证金 | 以上 + 可为顾客补发单笔 ≤¥100、每日合计 ≤¥300 |
平台可根据经营情况调整等级条件和权限，并提前 7 天在后台通知。认证、合作两个等级和第 5 条自有收款的开放时间以后台通知为准；开放之前，所有代理均按基础等级合作。

### 3. 代理不能做的事
3.1 代理**永远看不到**卡密、完整卡号或 CVV，不得以任何方式试图获取。
3.2 代理不能放行被风控暂缓的订单；退款须由平台确认。
3.3 代理不得：虚假宣传；承诺「永久有效」「绝不封号」等平台未承诺的效果；暗示与 OpenAI、Anthropic 等第三方品牌存在合作；发送垃圾信息；以多级拉人头方式招募下线；为自己或关联人刷单获取佣金；同时以推广员身份获取同一订单的佣金。
3.4 代理只能为售后目的使用顾客信息（订单号、邮箱等），不得另作营销、出售或泄露，并须遵守《隐私政策》。

### 4. 佣金与结算
4.1 佣金比例在后台显示，下单时的比例锁定到该订单。佣金在订单**交付完成后**才可结算。
4.2 订单退款、退单或被认定为欺诈的，对应佣金作废；已结算的，在下一结算周期扣回，余额不足的从保证金中扣除。
4.3 结算周期、最低结算金额和收款方式以后台为准。代理变更收款账户的，**24 小时后生效**，并会向新旧邮箱发送通知。
4.4 代理自行申报和缴纳与佣金有关的税费。平台可要求代理提供税务资料（例如美国 W-8BEN / W-9 表）。

### 5. 自有收款（如开通）
5.1 平台开通后，认证及以上代理可使用自有收款方式（个人收款码、代理自己的 USDT 地址、代理自己的官方支付宝、代理自己的聚合支付实例）。
5.2 代理须预存货款保证金。每笔订单下单时冻结平台应得部分，付款确认后扣除，订单取消后释放。其中 ¥1,000 为顾客投诉保证金。
5.3 代理须保证收款账户归其本人或其企业所有、合法合规，并独自承担该收款渠道的风险、手续费和监管责任。
5.4 代理须如实、及时确认收款。虚假确认或收款后不确认的，平台可冻结功能、扣除保证金并终止合作。
5.5 平台可设定每日订单数和金额上限，并可随时关闭某代理的自有收款。

### 6. 账户安全
代理须使用密码 + 两步验证登录，妥善保管凭据，不得与他人共享账户。因代理凭据泄露造成的损失由代理承担；发现异常须立即通知平台。

### 7. 品牌和内容
7.1 代理可在分站使用自己的名称和标识，须保证不侵犯他人权利。代理授权平台在提供服务所需范围内使用这些名称和标识。
7.2 分站商品详情和横幅由平台统一管理，代理不得修改。
7.3 平台的名称、程序和设计归平台所有，合作结束后代理须停止使用。

### 8. 保证金
保证金用于赔付顾客投诉、扣回佣金和弥补代理违约造成的损失。合作终止后，平台在 **60 天**（覆盖退款和退单期）后，扣除应扣款项，将余额退回代理指定账户。

### 9. 期限与终止
9.1 本协议自代理同意之日起生效，长期有效。
9.2 任一方可提前 7 天书面（含后台消息、邮件）通知终止。
9.3 代理违反本协议、涉嫌欺诈或给平台造成重大风险的，平台可立即暂停或终止合作，冻结未结算佣金和保证金用于核算损失。
9.4 终止后，已交付订单的合法佣金照常结算；分站下线。

### 10. 责任限制
在法律允许的最大范围内，平台对代理的全部责任以终止前 3 个月内平台实际支付给该代理的佣金总额为限，不承担间接损失。

### 11. 协议变更
平台可修改本协议，在后台公布新版本和生效日期，并提前 7 天通知。代理继续使用后台即视为接受；不接受的可按第 9.2 条终止。

### 12. 适用法律与争议
本协议受美国怀俄明州法律管辖。争议先协商 30 天；协商不成的，由怀俄明州纳特罗纳县州法院或怀俄明州联邦地区法院管辖。中英文版本如不一致，以英文为准。', '- 平台方 / Platform：STARRY AI AGENT LLC，5830 E 2nd St, Ste 7000, Casper, Wyoming 82609, USA（「平台」）
- 代理 / Agent：在平台后台注册并通过审核的个人或企业（「代理」）

---

### 1. Relationship
1.1 The Platform provides the Agent with a sub-site under the Agent''s own name and domain, a product catalogue, automatic delivery and a back office. The Agent promotes its sub-site and handles pre-sales and after-sales communication with customers.
1.2 The Agent is an **independent business**. Nothing here creates employment, partnership, joint venture or agency. The Agent may not sign contracts or make promises on the Platform''s behalf, and bears its own costs, taxes and local compliance obligations (including any business licences and registrations).
1.3 This Agreement supplements the Terms of Service. Customer orders on a sub-site are governed by the Terms of Service, Privacy Policy and Refund & Delivery Policy, and the Agent must not make conflicting promises to customers.

### 2. Agent Tiers
| Tier | Requirements | Main permissions |
|---|---|---|
| Basic | Registration + two-step verification | Sub-site, own orders, commission |
| Verified | Identity verification + ¥1,000 deposit | Above + may apply for self-collection and similar features |
| Partner | Business licence + ¥5,000 deposit | Above + may redeliver to customers up to ¥100 per order and ¥300 per day |
The Platform may adjust tier requirements and permissions with 7 days'' notice in the back office. The Verified and Partner tiers and self-collection (Section 5) open on dates announced in the back office; until then, all Agents operate at the Basic tier.

### 3. Restrictions
3.1 The Agent **never sees** card keys, full card numbers or CVV and must not try to obtain them.
3.2 The Agent cannot release orders on risk hold; refunds require the Platform''s confirmation.
3.3 The Agent must not: advertise falsely; promise results the Platform does not promise (such as "valid forever" or "never banned"); imply any affiliation with OpenAI, Anthropic or other third-party brands; send spam; recruit downlines in a multi-level scheme; place orders for itself or related persons to earn commission; or also earn referral commission on the same order.
3.4 The Agent may use customer information (order number, email) only for after-sales support, must not use it for other marketing, sell or disclose it, and must follow the Privacy Policy.

### 4. Commission and Settlement
4.1 Commission rates are shown in the back office; the rate at the time of the order is locked to that order. Commission becomes payable only **after the order is delivered**.
4.2 If an order is refunded, charged back or found fraudulent, its commission is voided; if already paid, it is deducted in the next settlement period, or from the deposit if the balance is insufficient.
4.3 Settlement periods, minimum payout and payout methods are shown in the back office. A change of payout account **takes effect after 24 hours**, with notices sent to both the old and new email.
4.4 The Agent is responsible for declaring and paying taxes on its commission. The Platform may ask for tax forms (for example U.S. Form W-8BEN or W-9).

### 5. Self-collection (if enabled)
5.1 Once the Platform enables it, Verified and Partner Agents may collect payments through their own channels (personal payment QR codes, the Agent''s own USDT address, the Agent''s own official Alipay, or the Agent''s own payment-aggregator instance).
5.2 The Agent must keep a prepaid guarantee balance. For each order, the Platform''s share is frozen when the order is placed, debited when payment is confirmed, and released if the order is cancelled. ¥1,000 of it is the customer-complaint deposit.
5.3 The Agent warrants that each collection account belongs to the Agent or its company and is lawful, and bears all risks, fees and regulatory duties of that channel.
5.4 The Agent must confirm payments truthfully and promptly. If the Agent falsely confirms, or receives money and does not confirm, the Platform may freeze the feature, deduct the deposit and end the Agreement.
5.5 The Platform may set daily order and amount limits and may turn off any Agent''s self-collection at any time.

### 6. Account Security
The Agent must sign in with a password and two-step verification, keep its credentials safe and not share its account. Losses caused by leaked Agent credentials are the Agent''s responsibility; the Agent must notify the Platform of any unusual activity immediately.

### 7. Brand and Content
7.1 The Agent may use its own name and logo on its sub-site and warrants that they do not infringe anyone''s rights. The Agent licenses the Platform to use them as needed to provide the service.
7.2 Product details and banners on sub-sites are managed by the Platform and cannot be edited by the Agent.
7.3 The Platform''s name, software and design belong to the Platform; the Agent must stop using them when the Agreement ends.

### 8. Deposit
The deposit covers customer complaints, commission clawbacks and losses caused by the Agent''s breach. After termination, the Platform returns the balance, less amounts owed, to the Agent''s designated account **60 days** later (to cover the refund and chargeback window).

### 9. Term and Termination
9.1 This Agreement starts when the Agent accepts it and continues until terminated.
9.2 Either party may terminate with 7 days'' written notice (including back-office message or email).
9.3 If the Agent breaches this Agreement, is suspected of fraud, or creates serious risk for the Platform, the Platform may suspend or terminate immediately and hold unsettled commission and the deposit to assess losses.
9.4 After termination, legitimate commission on delivered orders is still settled, and the sub-site goes offline.

### 10. Limitation of Liability
To the fullest extent permitted by law, the Platform''s total liability to the Agent is limited to the commission the Platform actually paid the Agent in the 3 months before termination, and excludes indirect loss.

### 11. Changes
The Platform may amend this Agreement by posting the new version and effective date in the back office with 7 days'' notice. Continuing to use the back office means acceptance; an Agent who does not accept may terminate under 9.2.

### 12. Governing Law and Disputes
This Agreement is governed by the laws of the State of Wyoming, USA. The parties will first negotiate for 30 days; failing that, the state courts in Natrona County, Wyoming, or the U.S. District Court for the District of Wyoming have jurisdiction. If the Chinese and English versions differ, the English version prevails.', '首版：2026-10-24 上线的文本（起草时的 v0.x 都并入 v1）', 0, 'import', strftime('%s','now') * 1000, strftime('%s','now') * 1000
WHERE NOT EXISTS (SELECT 1 FROM legal_documents WHERE doc_type = 'agent');
--> statement-breakpoint
INSERT INTO legal_documents (doc_type, version, effective_at, body_zh_md, body_en_md, change_note, is_major, created_by, created_at, published_at)
SELECT 'referral', 1, 1792771200000, '- 平台方 / Platform：STARRY AI AGENT LLC，5830 E 2nd St, Ste 7000, Casper, Wyoming 82609, USA

---

### 1. 是什么
推广员计划让您通过分享专属链接，为 aiqq.io 主站带来订单并获得提成。任何年满 18 周岁的人都可以自助注册。推广员是独立参与者，不是平台的员工或代理人。

### 2. 注册和账户
2.1 通过邮箱验证码注册，每台设备或每个 IP 只能注册一个推广员账户。登录须使用邮箱 + 密码 + 两步验证。
2.2 您须提供真实信息，妥善保管账户，不得转让或共享。
2.3 代理不能同时成为推广员。

### 3. 怎样算提成
3.1 顾客点击您的专属链接后 **30 天内**在主站付款的订单计入您的推广；如果顾客先后点过多个推广员的链接，算**最后一次点击**的那位。代理分站上的订单不计入。
3.2 各类商品的提成比例在注册页和推广员后台公开显示，下单时的比例锁定到该订单。购物车订单按单件商品分别计算，基数为该商品的实付金额。
3.3 以下订单**没有提成**：自己给自己下单（同一邮箱、IP 或设备等）；风险评分较高或被风控暂缓的订单（放行前）；退款、退单或被认定为欺诈的订单。

### 4. 结算
4.1 订单**交付后再过 7 天**（冷静期），提成才变为可结算。
4.2 可结算金额满 **¥50** 才会结算；每人每周最多结算 **¥2,000**，超出部分顺延到下周。
4.3 平台每周人工结算一次，支付到您在后台填写的收款账户。修改收款账户 24 小时后生效，并会邮件通知您。
4.4 已结算的提成如对应订单之后退款或退单，从下次结算中扣回。
4.5 您自行申报和缴纳与提成有关的税费。

### 5. 推广规则
您**不得**：
- 发送垃圾邮件、短信或群发信息；
- 虚假宣传，或承诺平台没有承诺的效果；
- 暗示自己是平台员工，或暗示平台与 OpenAI 等第三方品牌有合作；
- 购买包含「aiqq」字样的搜索广告关键词，或仿冒平台网站；
- 以拉人头、发展下线等多级方式推广（本计划只有一级）；
- 刷单、刷点击、使用作弊工具或多个账户。
违反的，平台可取消相关提成、冻结账户并终止协议。

### 6. 变更和终止
6.1 平台可调整提成比例和规则，提前 7 天在后台公布；调整前已下单的订单按原比例计算。
6.2 您可随时注销。正常注销的，已满足条件的提成照常结算。
6.3 因违规被终止的，未结算提成可被取消。

### 7. 其他
平台对推广员的全部责任以过去 3 个月实际支付的提成为限。本协议受美国怀俄明州法律管辖；争议先协商 30 天，协商不成由怀俄明州纳特罗纳县州法院或怀俄明州联邦地区法院管辖。中英文版本如不一致，以英文为准。', '- 平台方 / Platform：STARRY AI AGENT LLC，5830 E 2nd St, Ste 7000, Casper, Wyoming 82609, USA

---

### 1. What It Is
The referral program lets you earn commission by sharing your personal link and bringing orders to the aiqq.io main site. Anyone aged 18 or over can sign up. Referrers are independent participants, not employees or agents of the Platform.

### 2. Sign-up and Account
2.1 Sign up with an email verification code. Only one referrer account is allowed per device or IP address. Sign-in requires email, password and two-step verification.
2.2 You must give accurate information, keep your account secure, and not transfer or share it.
2.3 Agents cannot also be referrers.

### 3. How Commission Works
3.1 Orders paid on the main site **within 30 days** after a customer clicks your link count as your referrals. If a customer clicked links from several referrers, the **last click** wins. Orders on agent sub-sites do not count.
3.2 Commission rates by product category are shown on the sign-up page and in your referrer dashboard; the rate at the time of the order is locked to that order. Cart orders are counted item by item, based on the amount actually paid for each item.
3.3 There is **no commission** on: orders you place for yourself (same email, IP, device and similar); orders with a high risk score or on risk hold (until released); and orders that are refunded, charged back or found fraudulent.

### 4. Payout
4.1 Commission becomes payable **7 days after the order is delivered** (cool-off period).
4.2 Payouts are made once your payable balance reaches **¥50**, up to **¥2,000 per person per week**; any excess rolls over to the next week.
4.3 The Platform pays out manually once a week to the payout account in your dashboard. A change of payout account takes effect after 24 hours, with an email notice.
4.4 If an order is refunded or charged back after its commission was paid, that commission is deducted from your next payout.
4.5 You are responsible for declaring and paying taxes on your commission.

### 5. Promotion Rules
You **must not**:
- send spam emails, text messages or mass messages;
- advertise falsely or promise results the Platform does not promise;
- suggest you are Platform staff, or that the Platform is affiliated with OpenAI or other third-party brands;
- bid on search ads containing "aiqq" or imitate the Platform''s website;
- promote through recruiting downlines or any multi-level scheme (this program has one level only);
- fake orders or clicks, use cheating tools, or use multiple accounts.
If you do, the Platform may cancel the related commission, freeze your account and end this agreement.

### 6. Changes and Termination
6.1 The Platform may change rates and rules with 7 days'' notice in the dashboard; orders placed before the change keep the old rate.
6.2 You may close your account at any time; eligible commission is still paid.
6.3 If your account is terminated for breaking the rules, unpaid commission may be cancelled.

### 7. General
The Platform''s total liability to a referrer is limited to the commission actually paid in the previous 3 months. This agreement is governed by the laws of the State of Wyoming, USA. Disputes are first negotiated for 30 days; failing that, the state courts in Natrona County, Wyoming, or the U.S. District Court for the District of Wyoming have jurisdiction. If the Chinese and English versions differ, the English version prevails.', '首版：2026-10-24 上线的文本（起草时的 v0.x 都并入 v1）', 0, 'import', strftime('%s','now') * 1000, strftime('%s','now') * 1000
WHERE NOT EXISTS (SELECT 1 FROM legal_documents WHERE doc_type = 'referral');
--> statement-breakpoint
-- starry 2026-10-23「按推荐」：隐私邮箱 privacy@aiqq.io（0087 先填的是 support@aiqq.io；改过的不动）
UPDATE settings SET value = 'privacy@aiqq.io' WHERE key = 'privacy_email' AND value = 'support@aiqq.io';
--> statement-breakpoint
-- 文书有重大变更时，合作伙伴同意新版本之前后台只能查看（0 = 只弹提示、不限制）
INSERT OR IGNORE INTO settings (key, value) VALUES ('legal_partner_accept_required', '1');
