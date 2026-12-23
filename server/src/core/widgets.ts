// 功能挂件.
//
// Every optional thing a hosted shop can have is one row here. The 总控台 decides from this list: which tiers have a widget (its page
// 「功能挂件」 can change that for everyone) and whether one shop has it anyway or not at all; it signs the result into the shop's
// state (features). What each widget means inside a shop (which actions and switches it opens) is core/plan.ts PLAN_FEATURES, under
// the same key. Plain data, no imports: the 总控台 and the tests read it too.
//
// A new feature: add it to PLAN_FEATURES and here with tiers: [] — it ships switched off everywhere and shows as 「未发布」 in the
export type WidgetPlan = "lite" | "basic" | "pro" | "flagship";
export type WidgetDef = {
  key: string;
  name: string;
  /** one line for the 总控台 */
  desc: string;
  group: string;
  /** the tiers that have it unless the 总控台 says otherwise; lite is the old plan (no longer sold), not a column on the page */
  tiers: WidgetPlan[];
  /** can also be bought on its own (the state's addons), from this tier up */
  addon?: string;
  addonFrom?: WidgetPlan;
  /** nothing without this other widget */
  needs?: string;
};
const ALL: WidgetPlan[] = ["lite", "basic", "pro", "flagship"];
const BASIC: WidgetPlan[] = ["basic", "pro", "flagship"];
const PRO: WidgetPlan[] = ["pro", "flagship"];
const FLAG: WidgetPlan[] = ["flagship"];

export const WIDGET_TIERS = ["basic", "pro", "flagship"] as const;
export const WIDGET_GROUPS = ["外观", "收款", "货源和卡台", "商品", "合作伙伴", "批发商", "营销", "提醒", "AI"] as const;

export const WIDGETS: readonly WidgetDef[] = [
  // 外观
  { key: "theme_blackgold", name: "商城版配色：默认黑金", desc: "深黑底加金色", group: "外观", tiers: ALL },
  { key: "theme_starry", name: "商城版配色：蓝紫星空", desc: "深蓝紫底加星空", group: "外观", tiers: PRO },
  { key: "theme_jelly", name: "商城版配色：彩虹果冻", desc: "高饱和糖果色", group: "外观", tiers: PRO },
  { key: "theme_mono", name: "商城版配色：黑白灰简约", desc: "纯黑白灰，极简", group: "外观", tiers: PRO },
  { key: "theme_macaron", name: "商城版配色：马卡龙撞色", desc: "柔和的色块拼接", group: "外观", tiers: PRO },
  { key: "tpl_classic", name: "店铺样式：商城版", desc: "分类、商品页、购物车齐全的多页商城；基础版只有单页版", group: "外观", tiers: PRO },
  { key: "tpl_lite", name: "店铺样式：单页版", desc: "一个页面卖完，选好规格就付款；清爽蓝、暖阳橙、夜幕黑三种配色；基础版最多 50 个商品", group: "外观", tiers: ALL },
  // 橱窗版 / 价目单版: every plan, no 购物车
  { key: "tpl_show", name: "店铺样式：橱窗版", desc: "商品排成卡片，有搜索、分类和「卖得最好」；白瓷、黑瓷、彩签、彩签·夜四种配色；点开商品直接买，没有购物车", group: "外观", tiers: ALL },
  { key: "tpl_menu", name: "店铺样式：价目单版", desc: "像一张价目表，每个商品的规格和价格一眼列全；米黄纸、夜读两种配色；点开商品直接买，没有购物车", group: "外观", tiers: ALL },
  // 添加到手机主屏幕: every plan; the owner can turn the tip off in 后台 › 外观
  { key: "home_screen", name: "添加到手机主屏幕", desc: "顾客把小店像 App 一样放到手机桌面（店名、店铺图标，点一下就打开）；店里有提示和 iPhone / 安卓的步骤，店主能关掉提示、换手机图标", group: "外观", tiers: ALL },
  // 收款
  { key: "pay_qr_alipay", name: "支付宝收款码", desc: "顾客扫码付款，店主核对到账", group: "收款", tiers: ALL },
  { key: "pay_qr_wechat", name: "微信收款码", desc: "顾客扫码付款，店主核对到账", group: "收款", tiers: ALL },
  { key: "pay_usdt", name: "USDT 收款", desc: "顾客转到店主地址，店主核对到账", group: "收款", tiers: ALL },
  { key: "usdt_auto", name: "USDT 自动到账", desc: "链上自动确认，打开前店主要签免责说明", group: "收款", tiers: PRO, needs: "pay_usdt" },
  // 2026-11-20: every plan has it; the add-on stays only for old 轻量版 shops
  // 2026-12-17: BBpay stops 2027-01-18; from 2027-01-11 the 总控台 leaves it out of every shop whatever is ticked here (core/bbpay_stop.ts)
  { key: "bbpay", name: "BBpay 支付宝自动收款", desc: "BBpay 2027-01-18 停止服务：2027-01-11 起三档都自动关，这里勾不勾都一样", group: "收款", tiers: BASIC, addon: "bbpay" },
  { key: "alipay_official", name: "官方支付宝", desc: "接店主自己在支付宝开放平台的应用", group: "收款", tiers: PRO },
  { key: "pay_xunhu", name: "微信支付（虎皮椒）", desc: "顾客用微信付款，到账自动确认、自动发货；店主自己在虎皮椒签约，钱由虎皮椒结给店主。虎皮椒的协议不许卖游戏卡密、虚拟发卡，店主打开前要先确认", group: "收款", tiers: [] },
  { key: "pay_stripe", name: "Stripe 收款（银行卡、Apple Pay）", desc: "顾客在 Stripe 的付款页用银行卡、Apple Pay、Google Pay 付（店主的 Stripe 开了支付宝、微信也能用），到账自动确认、自动发货；店主要有自己的 Stripe 账号（中国大陆开不了），钱进店主自己的 Stripe。Stripe 禁止转卖 AI 订阅和代充，店主打开前要先确认", group: "收款", tiers: [] },
  // 货源和卡台
  { key: "inst_prodseller", name: "数字货源平台", desc: "接货源平台进货、自动补货；别的平台店主自己填地址，你在「货源审核」通过", group: "货源和卡台", tiers: BASIC },
  { key: "supply_buy", name: "从别的店拿货", desc: "粘贴供货码接上游店铺，一键上架，顾客付款后自动从上游拿卡密", group: "货源和卡台", tiers: BASIC },
  { key: "inst_orbitcard", name: "开卡卡台（OrbitCard）", desc: "店主自己的卡台账户开卡发货。店铺这边还没整套测过，先测好再发布", group: "货源和卡台", tiers: [] },
  { key: "gpt_auto", name: "GPT 自动代充", desc: "接店主自己的上游", group: "货源和卡台", tiers: FLAG },
  { key: "sourced", name: "选品池和手动发货", desc: "给合作伙伴挑的平台商品", group: "货源和卡台", tiers: FLAG, needs: "agents" },
  // 商品
  { key: "rich_content", name: "商品图文和横幅", desc: "图文详情、公共片段、首页轮播和公告", group: "商品", tiers: PRO },
  { key: "i18n", name: "中英双语", desc: "商品和页面的英文，自动翻译后可改", group: "商品", tiers: PRO },
  { key: "collect_fields", name: "顾客填账号发货", desc: "卖会员、充值这类商品：顾客下单时填手机号、QQ、Telegram、推特等账号，付款后店主手动办理", group: "商品", tiers: [] },
  // 合作伙伴
  { key: "agents", name: "合作伙伴模式", desc: "名单、分成、结算；专业版最多 50 个", group: "合作伙伴", tiers: PRO },
  { key: "agent_perm", name: "合作伙伴权限和分级", desc: "能做什么、级别、保证金", group: "合作伙伴", tiers: PRO, needs: "agents" },
  { key: "agent_domains", name: "合作伙伴自己绑域名", desc: "合作伙伴用自己的域名开分站", group: "合作伙伴", tiers: PRO, needs: "agents" },
  { key: "child_agents", name: "二级合作伙伴", desc: "合作伙伴再发展下级", group: "合作伙伴", tiers: FLAG, needs: "agents" },
  // 批发商
  { key: "wholesalers", name: "批发商模式", desc: "批发商账户、余额、折扣；也是给别的店主供货的入口（发供货码）", group: "批发商", tiers: PRO },
  { key: "wholesale_prices", name: "批发商单独定价", desc: "按商品给每个批发商设价格", group: "批发商", tiers: PRO, needs: "wholesalers" },
  // 营销
  { key: "cart", name: "购物车", desc: "一次买多样，只有完整商城有", group: "营销", tiers: PRO },
  { key: "coupons", name: "优惠券", desc: "满减、折扣、限量券", group: "营销", tiers: BASIC },
  { key: "referral", name: "推广员", desc: "顾客分享带单有奖励", group: "营销", tiers: FLAG },
  // 同行动态: 店主自己打开才参加；不显示店名、域名、价格和顾客
  { key: "peer_feed", name: "同行动态", desc: "店主后台看别的店刚上架的商品名和昨天大家加起来的单量；店主自己打开才参加，不显示是哪家店", group: "营销", tiers: [] },
  // 全网比价: 第三方比价信息给店主参考，先同意免责
  { key: "price_board", name: "全网比价", desc: "店主后台看多个渠道汇总的公开报价（价格、库存、链接，不显示数据来源），自己决定参考或进货；要先同意免责，每小时能查询一次最新价", group: "营销", tiers: [] },
  // 总控台的群机器人 (control/tg_group.ts): 店主绑自己的 Telegram 群; 钥匙只在总控台
  { key: "owner_tg_group", name: "Telegram 群机器人", desc: "店主自己的 Telegram 群：进群人机验证、防广告、防冒充、管理指令、免费抽奖", group: "营销", tiers: [] },
  { key: "owner_telegram", name: "Telegram 订单提醒", desc: "店主后台点一下绑定，新付款、待核对收款、待人工发货和异常推到 Telegram，只写笔数", group: "提醒", tiers: [] },
  // Telegram 管店: 同一个机器人里点按钮处理常用的事；动钱的有上限，收款、退款、卡密、密码留在网页后台
  { key: "owner_tg_manage", name: "Telegram 管店", desc: "店主在「云兜提醒」机器人里点按钮：看今天、确认到账、放行、重试发货、查单、补发邮件、上下架、改价、复制上架、补卡密、合作申请通过或拒绝、紧急停止、开关 AI 客服。确认到账有金额上限，店主本人在后台给每个账号打开才能用", group: "提醒", tiers: [], needs: "owner_telegram" },
  // AI
  // AI 客服: 专业版、旗舰版自带,
  // no longer sold as an add-on (the add-on stays here so an old state that names it is still read)
  { key: "ai_support", name: "AI 客服", desc: "Claude 先回答顾客；专业版、旗舰版自带（按单付费的店累计流水满 ¥1 万后打开）", group: "AI", tiers: PRO, addon: "ai_support", addonFrom: "pro" },
  { key: "ai_operator", name: "AI 托管", desc: "店主通过 MCP 或 API 连接自己的 AI，可选只看或日常运营", group: "AI", tiers: ALL },
];

const ORDER: WidgetPlan[] = ["lite", "basic", "pro", "flagship"];
const atLeast = (p: string, min: string) => ORDER.indexOf(p as WidgetPlan) >= ORDER.indexOf(min as WidgetPlan);

/** the tiers of a widget: what the 总控台 set, else the list above */
export function widgetTiers(w: WidgetDef, set: Record<string, string[]>): string[] {
  return set[w.key] ?? w.tiers;
}
/** Which widgets one shop has. A shop's own 加 / 减 first, then its tier, then an add-on it bought; a widget that needs another goes with it. */
export function resolveWidgets(plan: string, addons: string[], set: Record<string, string[]>, own: Record<string, boolean>): string[] {
  const on = new Set<string>();
  for (const w of WIDGETS) {
    if (own[w.key] === true) on.add(w.key);
    else if (own[w.key] === false) continue;
    else if (widgetTiers(w, set).includes(plan)) on.add(w.key);
    else if (w.addon && addons.includes(w.addon) && (!w.addonFrom || atLeast(plan, w.addonFrom))) on.add(w.key);
  }
  for (const w of WIDGETS) if (w.needs && !on.has(w.needs)) on.delete(w.key);
  return WIDGETS.filter((w) => on.has(w.key)).map((w) => w.key);
}
