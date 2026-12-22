// 后台页面登记表（后台重整第 1 步，2026-11-02，交接清单 admin-rework/交接清单.md）: every admin page in one table —
// which group, what it is for, and who sees it. The menu, the menu search, the phone bar, the 「更多」 grid, the AI
// operator key's pages and 轻量版 all come from here plus the shop's plan (adminPlanStatus). Showing is only the
// look: the server still refuses what a plan does not have (core/plan.ts). Plain data, no React: the server tests
// import it too (tests/admin-pages.test.ts).

export type PageRow = {
  key: string;
  label: string;
  desc: string;
  /** a PLAN_FEATURES key (core/plan.ts): the page is in the menu only when the plan has it */
  feature?: string;
  /** aiqq.io's own pages (the main site's operations, paused features): never in a hosted shop */
  aiqqOnly?: boolean;
  /** only in a hosted shop (the plan pages) */
  hostedOnly?: boolean;
  /** in 轻量版 */
  lite?: boolean;
  /** an AI operator key (2026-10-24) sees it */
  operator?: boolean;
  /** shown in 轻量版 when this feature is on (a 轻量版 shop that bought BBpay sets up its instance) */
  liteWith?: string;
  /** money still owed through this page (a shop moved to a plan without the feature): it stays until paid out */
  keepWhenOwed?: boolean;
  /** open to this viewer but not a tab of the menu (reached from a card or a button) */
  navHidden?: boolean;
  /** 后台重整第 7 步「合并」：a tab inside another page (合作伙伴 › 权限和分级). Not in the menu (set navHidden too); the parent's menu tab
   * stays lit and the parent and its children show as tabs at the top of the page. */
  parent?: string;
  /** the parent's own name among those tabs (合作伙伴 → 「名单」) */
  subLabel?: string;
  /** 更多功能: not in a hosted shop's short menu. It opens from the 「更多功能」 page,
 * from 「更多」 at the end of its group's tabs, from the menu search and from every button that led to it before. */
  more?: boolean;
};
export type GroupRow = {
  key: string; title: string; icon: string;
  /** 更多功能: the whole group is outside a hosted shop's short menu (营销、合作伙伴和批发、安全) */
  more?: boolean;
  pages: readonly PageRow[];
};

export const ADMIN_GROUPS = [
  // 后台重整第 2 步 (交接清单「新外壳和菜单」): 8 groups in the owner's words; aiqq.io adds 开卡充值 and 高级.
  // The page keys are the old ones (the pages themselves are rebuilt one by one in later steps).
  // 2026-12-09: in the order a new owner works (上架 → 进货 → 收款 → 订单 → 店铺); a hosted shop's menu
  // shows 首页 · 商品 · 进货 · 收款 · 订单 · 店铺 and one 「更多功能」 for the rest (`more`, shortGroups / moreSections below).
  { key: "home", title: "首页", icon: "home", pages: [
    { key: "dashboard", label: "首页", desc: "今天的钱、要处理的事、店铺状态", lite: true, operator: true },
    // reached from 「升级到 X 版」 at the foot of the menu, not a tab of its own
    { key: "upgrade", label: "升级套餐", desc: "现在的套餐、到期日、升级后多出来的功能；按单付费的余额和流水", hostedOnly: true, lite: true, navHidden: true },
    // 更多功能 (2026-12-09): everything outside the short menu on one page, each with one line that says what it is for
    { key: "more", label: "更多功能", desc: "短菜单以外的功能都在这里：营销、提醒、AI、安全……每个一句话说明", hostedOnly: true, lite: true, navHidden: true },
  ] },
  // 后台重整第 7 步「合并」：菜单只剩方案页的 商品 · 卡密库存 / 收款方式 · 收入；别的页成了这几页顶上的分页（parent）
  { key: "products", title: "商品", icon: "box", pages: [
    { key: "products", label: "商品", subLabel: "商品", desc: "一页上架：名称、图片、规格和价格、怎么发货、放卡密", lite: true, operator: true },
    { key: "richcontent", label: "商品详情", desc: "图文版商品介绍、购买须知、公共片段", feature: "rich_content", navHidden: true, parent: "products" },
    { key: "translations", label: "商品英文", desc: "商品名称、介绍的英文，自动翻译后可以手改", feature: "i18n", navHidden: true, parent: "products" },
    { key: "fulllib", label: "发货方式", desc: "顾客能选的发货方式：自动发卡密、人工发货……", navHidden: true, parent: "products", more: true },
    { key: "voucherpools", label: "卡密库存", subLabel: "卡密库存", desc: "每个商品还剩多少张卡密、放卡密（粘贴或上传）、低库存提醒", lite: true, operator: true },
    // 后台重整第 4 步：导入并进「卡密库存」（那页能粘贴、上传）
    // 2026-12-09: 平时放卡密在卡密库存那一格里（「放卡密、看卡密」）；这一页是一次放很多时用的，收进「更多」
    { key: "voucherimport", label: "批量放卡密", desc: "一次放很多卡密：粘贴或传文本文件，一行一张，重复的自动去掉", lite: true, operator: true, navHidden: true, parent: "voucherpools", more: true },
  ] },
  // 进货: 货从哪里来 has its own group, and its first page is the guide (which road fits you,
  // and what to check before buying from a seller found in 全网比价). 拿货、全网比价、货源平台 moved here from 商品.
  { key: "supply", title: "进货", icon: "truck", pages: [
    { key: "supplyguide", label: "进货指南", desc: "货从哪里来：按你的情况选一条路，还有进货前要看的 6 件事", hostedOnly: true, lite: true },
    // 店主之间批发 (2026-11-05): from another shop, by its 供货码
    { key: "upstream", label: "拿货", desc: "从别的店拿货：粘贴供货码、一键上架、看余额和充值", feature: "supply_buy", hostedOnly: true },
    // 第 5 步以后收款的钥匙都在收款卡片上，这一页只管进货的平台
    { key: "instances", label: "货源平台", subLabel: "货源平台", desc: "进货要接的平台（数字货源、GPT 代充）：接平台、开始用、用在哪些商品", liteWith: "bbpay" },
    { key: "restockproviders", label: "自动补货", desc: "卡密不够时自动从哪里进货", navHidden: true, parent: "instances", aiqqOnly: true },
    { key: "providerdash", label: "货源数据", desc: "接的货源平台成功了多少、用了多少", navHidden: true, parent: "instances", more: true },
    { key: "gptauto", label: "GPT 自动代充", desc: "接代充平台（贴钥匙、测试连接）、商品选套餐、总开关、暂停和恢复", feature: "gpt_auto", navHidden: true, parent: "instances" },
    { key: "flows", label: "发货流程", desc: "要分几步发货的商品：每一步做什么", navHidden: true, parent: "instances", more: true },
  ] },
  { key: "pay", title: "收款", icon: "pay", pages: [
    { key: "paylib", label: "收款方式", subLabel: "收款方式", desc: "支付宝、微信收款码、USDT：顾客怎么付钱", lite: true },
    { key: "usdt", label: "USDT 收款", desc: "USDT 的汇率、收款地址和网络，没对上订单的转账、多付少付", lite: true, navHidden: true, parent: "paylib" },
    { key: "finance", label: "收入", subLabel: "收入和退款", desc: "收了多少钱、退款记录、手续费", lite: true },
    { key: "financedash", label: "收入报表", desc: "按天、按商品、按收款方式看收入", lite: true, navHidden: true, parent: "finance" },
  ] },
  { key: "orders", title: "订单", icon: "order", pages: [
    { key: "trade", label: "全部订单", desc: "查订单、确认到账、退款、看发货到哪一步", lite: true, operator: true },
    // 后台重整第 7 步：原来的「待审核」并进「要处理」（订单页上的第二个标签）
    { key: "trade_review", label: "要处理", desc: "等你确认到账、要手动发货、风控扣住、发货没成功的订单：点一下就处理", lite: true },
  ] },
  // 2026-12-09: 店铺资料 · 外观 · 法律文书 · Telegram 提醒 are what a new shop needs; the rest sit behind 「更多」 at the end of the tabs
  { key: "store", title: "店铺", icon: "shop", pages: [
    { key: "profile", label: "店铺资料", desc: "店名、顾客怎么找你（邮箱、Telegram、微信）、网址、比价网站收录；店铺图标、公司信息、时区在更多设置里", lite: true },
    // 后台重整第 6 步：客服联系方式并进「店铺资料」，菜单里不再单列；直接打开还能用
    { key: "contacts", label: "客服联系方式", desc: "顾客能看到的联系方式", lite: true, navHidden: true },
    { key: "theme", label: "外观", desc: "店铺样式（单页版 / 商城版 / 橱窗版 / 价目单版）和配色；手机主屏幕（顾客把店放到手机桌面）", lite: true },
    { key: "legal", label: "法律文书", desc: "服务条款、隐私和退款政策", lite: true },
    // 总控台的「Q站提醒」机器人: 新付款、待核对收款、待人工发货和异常推到店主的 Telegram (modules/tg_alerts.ts)
    { key: "telegram", label: "Telegram 提醒", desc: "绑定 Telegram，收新付款、待核对收款、待人工发货和异常提醒", feature: "owner_telegram", hostedOnly: true },
    { key: "email", label: "邮件", desc: "发信状态、邮件模板、发送记录", lite: true, more: true },
    // 总控台的群机器人: 店主自己的 Telegram 群 (modules/tg_group_admin.ts)
    { key: "tggroup", label: "Telegram 群", desc: "绑定自己的 Telegram 群：进群验证、防广告、管理、免费抽奖", feature: "owner_tg_group", hostedOnly: true, more: true },
    { key: "terms", label: "网站文字", desc: "店铺页面上的各种文字，中英两列", more: true },
    { key: "aisupport", label: "AI 客服", desc: "自动回答顾客问题、问答库、开关", feature: "ai_support", liteWith: "ai_support", more: true },
    { key: "aihosting", label: "AI 托管", desc: "连接自己的 AI，查看待办或管理商品、库存和订单。支持 MCP 和 API", lite: true, feature: "ai_operator", hostedOnly: true, more: true },
  ] },
  { key: "marketing", title: "营销", icon: "mega", more: true, pages: [
    { key: "coupons", label: "优惠券", desc: "满减、折扣、限量券和使用限制", feature: "coupons" },
    { key: "banners", label: "横幅和公告", desc: "首页轮播、公告条、商品页顶部图，按时间投放", feature: "rich_content" },
    { key: "share", label: "商品分享", desc: "分享按钮、链接卡片和海报" },
    { key: "promoters", label: "推广员", desc: "顾客分享带来订单就有奖励：比例、每周打款清单", feature: "referral", keepWhenOwed: true },
  ] },
  { key: "partners", title: "合作伙伴和批发", icon: "people", more: true, pages: [
    // 后台重整第 7 步：方案页「合作伙伴页里分标签：名单、申请审核、权限和分级、合作伙伴域名、活动」；结算方式并进结算
    { key: "agents", label: "合作伙伴", subLabel: "名单和申请", desc: "合作名单、分成、申请审核", feature: "agents" },
    { key: "agentperm", label: "权限和分级", desc: "合作伙伴能做什么、级别、保证金", feature: "agent_perm", navHidden: true, parent: "agents" },
    { key: "agentdomains", label: "合作伙伴域名", desc: "合作伙伴自己绑定的域名、停用", feature: "agent_domains", navHidden: true, parent: "agents" },
    { key: "activities", label: "活动审核", desc: "合作伙伴提交的活动文章", feature: "agents", navHidden: true, parent: "agents" },
    { key: "settlements", label: "结算", subLabel: "结算单", desc: "每周结算单、待打款、成本", feature: "agents", keepWhenOwed: true },
    { key: "settlementmethods", label: "结算方式", desc: "合作伙伴用什么方式收结算款", feature: "agents", navHidden: true, parent: "settlements" },
    { key: "wholesalers", label: "批发商", desc: "批发商账户、余额、折扣", feature: "wholesalers" },
    { key: "sourcedproducts", label: "选品池", desc: "给合作伙伴挑的平台商品", feature: "sourced" },
  ] },
  { key: "security", title: "安全", icon: "shield", more: true, pages: [
    // 风控 is on in every plan (B 端清单): 轻量版 keeps the stop button and the blacklist.
    // 后台重整第 7 步：「风控」一页 = 最上面的紧急停止 + 人机验证 + 黑名单；紧急停止的详细页从那张卡进，菜单里不再单列
    { key: "blacklist", label: "风控", desc: "紧急停止、人机验证、黑名单", lite: true },
    { key: "breaker", label: "紧急停止", desc: "出事时一键停下自动发货，查清后恢复", lite: true, navHidden: true },
    { key: "system", label: "登录和账号", desc: "密码、两步验证、钥匙", lite: true },
    { key: "audit", label: "操作记录", desc: "谁在什么时候做了什么，改坏的设置能恢复", lite: true },
    { key: "export", label: "数据导出", desc: "订单、商品、顾客、卡密全部导出来，随时带走", lite: true, hostedOnly: true },
  ] },
  // aiqq.io only
  { key: "cards", title: "开卡充值", icon: "card", pages: [
    { key: "cardcenter", label: "开卡和充值", desc: "待处理申请、手动发卡、记录、表单和汇率", aiqqOnly: true },
  ] },
  { key: "advanced", title: "高级", icon: "bolt", pages: [
    { key: "jobs", label: "自动任务", desc: "定时跑的任务和它们的状态", aiqqOnly: true },
    { key: "drills", label: "故障演练", desc: "模拟出错，看系统会不会处理", aiqqOnly: true },
    { key: "deploy", label: "上线和自检", desc: "发布前的检查清单", aiqqOnly: true },
    { key: "gpt", label: "旧版 GPT 订单", desc: "合并之前的旧代充订单", aiqqOnly: true },
    // paused for hosted shops; back under 营销 once they are finished
    { key: "selfcollect", label: "合作伙伴自有收款", desc: "合作伙伴自己收款：开关、充值、冻结、投诉赔付", feature: "agents", aiqqOnly: true },
    { key: "lottery", label: "抽奖转盘", desc: "抽奖开关、奖品和概率、预算、待确认大奖", feature: "lottery", aiqqOnly: true },
  ] },
] as const satisfies readonly GroupRow[];

export type AdminGroupKey = (typeof ADMIN_GROUPS)[number]["key"];
export type AdminPage = (typeof ADMIN_GROUPS)[number]["pages"][number]["key"];

/** What decides the menu: a hosted shop or aiqq.io, its plan, the features it has, an AI operator key. */
export type MenuViewer = {
  hosted: boolean;
  /** the shop's plan ("lite" | "basic" | "pro" | "flagship"); aiqq.io has none */
  plan?: string;
  /** whether the plan has a PLAN_FEATURES key (adminPlanStatus.features); aiqq.io has every feature */
  has: (feature: string) => boolean;
  operator?: boolean;
  /** pages that still have money to pay out (agents' settlements, promoters' payouts) */
  owed?: (page: string) => boolean;
};

/** 货源 in a hosted shop: what the form really saves. Its state starts as "manual", which isn't among a shop's choices, so the select showed the
 *  first choice while the form kept "manual": an owner who saved 「ProdSeller」 got a row that the list hides (found 2026-11-07). */
export function formInstanceType(current: string, choices: string[], hosted: boolean): string {
  return hosted && !choices.includes(current) ? (choices[0] ?? current) : current;
}

export function pageVisible(page: PageRow, v: MenuViewer): boolean {
  if (v.operator) return !!page.operator;
  if (!v.hosted) return !page.hostedOnly;
  if (page.aiqqOnly) return false;
  // a shop moved to a smaller plan still pays out what its agents and promoters earned before
  if (page.keepWhenOwed && v.owed?.(page.key)) return true;
  if (v.plan === "lite" && !page.lite && !(page.liteWith && v.has(page.liteWith))) return false;
  return !page.feature || v.has(page.feature);
}

/** features a hosted shop cannot use yet (every page of theirs is aiqq.io's only, e.g. 抽奖 while it is paused): 升级套餐 leaves them out */
export function hostedPausedFeatures(): Set<string> {
  const rows = (ADMIN_GROUPS as readonly GroupRow[]).flatMap((g) => g.pages).filter((p) => p.feature);
  const features = new Set(rows.map((p) => p.feature as string));
  return new Set([...features].filter((f) => rows.filter((p) => p.feature === f).every((p) => p.aiqqOnly)));
}

/** the menu for this viewer: groups with their visible pages (not the ones reached from a card), empty groups left out */
export function visibleGroups(v: MenuViewer): GroupRow[] {
  return (ADMIN_GROUPS as readonly GroupRow[]).map((g) => ({ ...g, pages: g.pages.filter((p) => !p.navHidden && pageVisible(p, v)) })).filter((g) => g.pages.length > 0);
}

/** every page this viewer may open (the menu's and the ones reached from a card) */
export function visiblePages(v: MenuViewer): Set<AdminPage> {
  return new Set((ADMIN_GROUPS as readonly GroupRow[]).flatMap((g) => g.pages.filter((p) => pageVisible(p, v)).map((p) => p.key as AdminPage)));
}

/** the plan after this one, for 「升级到 X 版」 (none after 旗舰版) */
export function nextPlan(plan: string | undefined): { key: string; name: string } | null {
  const order = [["lite", "轻量版"], ["basic", "基础版"], ["pro", "专业版"], ["flagship", "旗舰版"]] as const;
  const i = order.findIndex(([k]) => k === plan);
  const next = i >= 0 ? order[i + 1] : undefined;
  return next ? { key: next[0], name: next[1] } : null;
}

// ── 更多功能 (2026-12-09) ──
// shop needs (首页 · 商品 · 进货 · 收款 · 订单 · 店铺) with their everyday pages. Everything else is one click away on the 「更多功能」 page, and a
// group's own extra pages also open from 「更多」 at the end of its tabs. Nothing is taken away: the same pages, the same plan rules.
// aiqq.io's own admin keeps the full menu. Pure functions over the set of pages the viewer may open (visiblePages), so the tests read them too.

const ALL_GROUPS = ADMIN_GROUPS as readonly GroupRow[];
const groupOfPage = (key: string): GroupRow | undefined => ALL_GROUPS.find((g) => g.pages.some((p) => p.key === key));

/** outside the short menu: a page marked `more`, or any page of a `more` group */
export function isMorePage(key: string): boolean {
  const g = groupOfPage(key);
  const p = g?.pages.find((x) => x.key === key);
  return !!g && !!p && (!!g.more || !!p.more);
}

/** The short menu of a hosted shop: the groups that have an everyday page, with only those pages (menu pages: not the ones reached from a card
 *  or a tab). `open` = the page being looked at: an extra page of one of these groups shows all of its group while it is open. */
export function shortGroups(allowed: ReadonlySet<string>, open?: string, expanded?: ReadonlySet<string>): GroupRow[] {
  return ALL_GROUPS.filter((g) => !g.more).map((g) => {
    const menu = g.pages.filter((p) => !p.navHidden && allowed.has(p.key));
    const all = !!expanded?.has(g.key) || menu.some((p) => p.more && (p.key === open || g.pages.some((c) => c.key === open && c.parent === p.key)));
    return { ...g, pages: all ? menu : menu.filter((p) => !p.more) };
  }).filter((g) => g.pages.some((p) => !p.more));
}

/** how many menu pages of a short-menu group sit behind 「更多」 */
export function hiddenInGroup(allowed: ReadonlySet<string>, groupKey: string): number {
  const g = ALL_GROUPS.find((x) => x.key === groupKey);
  return g && !g.more ? g.pages.filter((p) => p.more && !p.navHidden && allowed.has(p.key)).length : 0;
}

/** the order of the 「更多功能」 page: what owners ask for most comes first */
const MORE_ORDER = ["marketing", "store", "partners", "security", "products", "supply", "pay", "orders", "home"];

export type MoreSection = { key: string; title: string; icon: string; whole: boolean; pages: PageRow[] };
/** What the 「更多功能」 page lists: every page outside the short menu that this viewer may open. A `more` group shows its menu pages (their
 *  tabs open from them); a short-menu group shows its extra pages, and the extra tabs of its everyday pages (商品 › 发货方式). */
export function moreSections(allowed: ReadonlySet<string>): MoreSection[] {
  const out: MoreSection[] = [];
  for (const g of ALL_GROUPS) {
    const pages = g.pages.filter((p) => {
      if (!allowed.has(p.key)) return false;
      if (g.more) return !p.navHidden;
      if (!p.more) return false;
      if (!p.navHidden) return true;
      const parent = p.parent ? g.pages.find((x) => x.key === p.parent) : undefined;
      return !!parent && !parent.more && allowed.has(parent.key);
    });
    if (pages.length) out.push({ key: g.key, title: g.more ? g.title : `${g.title} · 更多`, icon: g.icon, whole: !!g.more, pages });
  }
  const rank = (k: string) => { const i = MORE_ORDER.indexOf(k); return i < 0 ? MORE_ORDER.length : i; };
  return out.sort((a, b) => rank(a.key) - rank(b.key));
}

/** the tabs of a page inside its parent (商品 · 商品详情 · 发货方式): in the short menu an extra tab shows only while it is the open page,
 *  or when its group is expanded */
export function subTabsOf(allowed: ReadonlySet<string>, tabKey: string, open: string, short: boolean, expanded?: ReadonlySet<string>): PageRow[] {
  const g = groupOfPage(tabKey);
  if (!g) return [];
  const all = !short || !!g.more || !!expanded?.has(g.key);
  return g.pages.filter((p) => allowed.has(p.key) && (p.key === tabKey || p.parent === tabKey) && (all || !p.more || p.key === open || p.key === tabKey));
}

// Search the same visible pages by what an owner is trying to do. No network requests.
const TASKS: Partial<Record<AdminPage, RegExp>> = {
  products: /上新|上架|我要卖|卖东西|添加商品|发布商品|改价|调价|下架|换图|怎么卖/,
  voucherpools: /补货|缺货|加库存|加卡|放卡|导入卡|卡密没了|兑换码/,
  trade_review: /没发货|未发货|手动发|人工发|已付款|付了钱|收到了钱|确认收款|确认到账|不到账|催单|待处理/,
  trade: /查单|查订单|找订单|退钱|退款|补发/,
  paylib: /支付宝|微信收款|收款码|二维码|钱怎么收|怎么收钱|绑定支付|开通支付|stripe|bbpay/i,
  finance: /钱去哪|赚了|卖了多少|收了多少|营业额|流水|对账/,
  profile: /店名|改名|客服邮箱|联系方式|换网址|域名|logo|时区|货名单|比价网站|收录/i,
  theme: /装修|换颜色|模板|改样式/,
  supplyguide: /哪里进货|怎么进货|没货|找货源|货从哪/,
  aihosting: /mcp|api|claude|gpt|gemini|接.{0,4}ai|ai.{0,4}(管店|看店|助手|连接|运营|密钥)/i,
  aisupport: /自动回复|自动客服/,
  system: /改密码|忘记密码|验证器|两步验证/,
};
export const taskMatches = (key: string, query: string) => TASKS[key as AdminPage]?.test(query.trim()) ?? false;
