// 「一看到我们这么多功能，他们就懒得搞，也不懂，把那个店开着浪费了」). What must stay true:
//  · a hosted shop's menu is the short one (首页 · 商品 · 进货 · 收款 · 订单 · 店铺) and nothing is taken away: every other page opens from 「更多功能」;
//  · the home road map goes by the shop's real state: 「打开一种收款方式」 is done only when a customer can really pay;
//  · a one-kind product needs a name and a price, nothing else; a row is never dropped without a word;
//  · 进货的 6 件事 say who answers for a purchase (the owner and the seller), and never that Q站 supplies or vouches;
//  · a message that sends the owner to a page names it the way their own menu shows it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADMIN_GROUPS, hiddenInGroup, isMorePage, moreSections, shortGroups, subTabsOf, visibleGroups, visiblePages, type GroupRow, type MenuViewer } from "../../web/src/adminPages";
import { NEW_PRODUCT_INTENT, ROAD_KEYS, homeMode, roadOf, type SetupItem } from "../../web/src/admin/road";
import { DEFAULT_SPEC_NAME, buildSpecSave, pastedCodes, plainSpecLabel, putCodes, rowsToSave, type CodeCalls } from "../../web/src/admin/productPayload";
import { HMD_URL, SUPPLY_FINE, SUPPLY_LEAD, SUPPLY_RULES, TRACE_URL } from "../../web/src/admin/supplyRules";
import { moreMenu, moreTab } from "../src/core/menu_path";
import { PAY_CARD_TITLE } from "../src/modules/pay_cards";
import { PLAN_FEATURES, PLANS, type Plan } from "../src/core/plan";
import { OWNER_KEY, PRIVATE_TREE, startServer, type TestServer } from "./helpers";

const shop = (plan: Plan, addons: string[] = []): MenuViewer => ({
  hosted: true, plan,
  has: (f) => {
    const def = PLAN_FEATURES[f];
    if (!def) return false;
    if (def.addon && addons.includes(def.addon)) return true;
    return !!def.plan && PLANS.indexOf(plan) >= PLANS.indexOf(def.plan);
  },
});
const web = (f: string) => readFileSync(join(import.meta.dir, "../../web/src", f), "utf8");
const titles = (gs: { title: string }[]) => gs.map((g) => g.title);
const labels = (g: { pages: readonly { label: string }[] } | undefined) => (g?.pages ?? []).map((p) => p.label);

describe("短菜单和「更多功能」", () => {
  test("every plan's menu is 首页 · 商品 · 进货 · 收款 · 订单 · 店铺, in the order a new owner works", () => {
    for (const plan of PLANS) {
      const short = shortGroups(visiblePages(shop(plan)));
      expect([plan, titles(short)]).toEqual([plan, ["首页", "商品", "进货", "收款", "订单", "店铺"]]);
      // a dozen everyday pages at most, whatever the plan (旗舰版 has 49 pages in all)
      expect(short.flatMap((g) => g.pages).length).toBeLessThanOrEqual(15);
      for (const g of short) for (const p of g.pages) expect([p.label, !!p.more, !!p.navHidden]).toEqual([p.label, false, false]);
    }
    const basic = shortGroups(visiblePages(shop("basic")));
    expect(labels(basic.find((g) => g.key === "products"))).toEqual(["商品", "卡密库存"]);
    expect(labels(basic.find((g) => g.key === "supply"))).toEqual(["进货指南", "拿货", "货源平台"]);
    expect(labels(basic.find((g) => g.key === "pay"))).toEqual(["收款方式", "收入"]);
    expect(labels(basic.find((g) => g.key === "orders"))).toEqual(["全部订单", "要处理"]);
    expect(labels(basic.find((g) => g.key === "store"))).toEqual(["店铺资料", "外观", "法律文书"]);
  });

  test("nothing is taken away: every menu page outside the short menu is on the 「更多功能」 page, once, with a line that says what it is for", () => {
    for (const plan of PLANS) {
      const allowed = visiblePages(shop(plan, ["ai_support", "bbpay"]));
      const full = visibleGroups(shop(plan, ["ai_support", "bbpay"])).flatMap((g) => g.pages.map((p) => p.key));
      const short = shortGroups(allowed).flatMap((g) => g.pages.map((p) => p.key));
      const more = moreSections(allowed).flatMap((s) => s.pages);
      expect(new Set(more.map((p) => p.key)).size).toBe(more.length);
      expect([...short, ...more.filter((p) => !p.navHidden).map((p) => p.key)].sort()).toEqual([...full].sort());
      for (const p of more) { expect(allowed.has(p.key as never)).toBe(true); expect(isMorePage(p.key)).toBe(true); expect(p.desc.length).toBeGreaterThan(5); }
      // a tab that left the short menu with its page still open (商品 › 发货方式) is listed too, under its group
      for (const p of more.filter((x) => x.navHidden)) expect(p.parent && allowed.has(p.parent as never)).toBe(true);
    }
    const flag = moreSections(visiblePages(shop("flagship")));
    expect(flag.map((s) => [s.title, s.whole])).toEqual([["营销", true], ["店铺 · 更多", false], ["合作伙伴和批发", true], ["安全", true], ["商品 · 更多", false], ["进货 · 更多", false]]);
    expect(labels(flag[1])).toEqual(["邮件", "Telegram 群", "网站文字", "AI 客服", "AI 托管"]);
    expect(labels(flag[4])).toEqual(["发货方式", "批量放卡密"]);
    // 轻量版: only what it has
    expect(moreSections(visiblePages(shop("lite"))).map((s) => [s.title, labels(s)])).toEqual([["店铺 · 更多", ["邮件", "AI 托管"]], ["安全", ["风控", "登录和账号", "操作记录", "数据导出"]], ["商品 · 更多", ["批量放卡密"]]]);
  });

  test("a group's extra pages: behind 「更多 N」 at the end of its tabs, shown while one of them is open or once the owner opened them", () => {
    const allowed = visiblePages(shop("flagship"));
    expect(hiddenInGroup(allowed, "store")).toBe(5);
    expect(hiddenInGroup(allowed, "products")).toBe(0); // its extra is a tab of 商品, not a menu page
    expect(hiddenInGroup(allowed, "marketing")).toBe(0); // a 更多功能 group shows all of itself
    const store = (open?: string, expanded?: string[]) => labels(shortGroups(allowed, open, expanded ? new Set(expanded) : undefined).find((g) => g.key === "store"));
    expect(store()).toEqual(["店铺资料", "外观", "法律文书", "Telegram 提醒"]);
    expect(store("email")).toEqual(["店铺资料", "外观", "法律文书", "Telegram 提醒", "邮件", "Telegram 群", "网站文字", "AI 客服", "AI 托管"]);
    expect(store("profile", ["store"])).toHaveLength(9);
    expect(store("coupons")).toHaveLength(4);
    // the tabs on top of 商品: 发货方式 only while it is the open page, or with the group opened; aiqq.io's own admin always
    const tabs = (open: string, short: boolean, expanded?: string[]) => subTabsOf(allowed, "products", open, short, expanded ? new Set(expanded) : undefined).map((p) => p.label);
    expect(tabs("products", true)).toEqual(["商品", "商品详情", "商品英文"]);
    expect(tabs("fulllib", true)).toEqual(["商品", "商品详情", "商品英文", "发货方式"]);
    expect(tabs("products", true, ["products"])).toEqual(["商品", "商品详情", "商品英文", "发货方式"]);
    expect(tabs("products", false)).toEqual(["商品", "商品详情", "商品英文", "发货方式"]);
    const stock = (open: string, short: boolean) => subTabsOf(allowed, "voucherpools", open, short).map((p) => p.label);
    expect([stock("voucherpools", true), stock("voucherimport", true), stock("voucherpools", false)]).toEqual([["卡密库存"], ["卡密库存", "批量放卡密"], ["卡密库存", "批量放卡密"]]);
    for (const k of ["coupons", "blacklist", "email", "fulllib", "agents"]) expect([k, isMorePage(k)]).toEqual([k, true]);
    for (const k of ["dashboard", "products", "voucherpools", "supplyguide", "paylib", "trade_review", "profile", "more", "nope"]) expect([k, isMorePage(k)]).toEqual([k, false]);
  });

  test("「更多功能」 and 「进货指南」 are a hosted shop's pages (every plan, 轻量版 too); aiqq.io's own admin keeps its full menu", () => {
    for (const plan of PLANS) for (const k of ["more", "supplyguide"]) expect([plan, k, visiblePages(shop(plan)).has(k as never)]).toEqual([plan, k, true]);
    const own = visiblePages({ hosted: false, has: () => true });
    expect([own.has("more" as never), own.has("supplyguide" as never)]).toEqual([false, false]);
    // 「更多功能」 opens from the foot of the menu, never as a tab
    expect(visibleGroups(shop("flagship")).flatMap((g) => g.pages.map((p) => p.key))).not.toContain("more");
    // the shell: short for a hosted shop, and the search still finds a 更多功能 page with its crumb
    const shell = web("AdminShell.tsx");
    expect(shell).toContain("shortGroups(allowedPages, page, expanded)");
    expect(shell).toContain('{short && m.group.more ? "更多功能 › " : ""}');
    // the phone bar: 首页、商品、收款、订单 and 「我的」
    expect(shell).toMatch(/首页[\s\S]{0,400}商品[\s\S]{0,400}收款[\s\S]{0,400}订单/);
  });
});

describe("首页的开张路线图", () => {
  const item = (key: string, done: boolean, note = ""): SetupItem => ({ key, label: key, done, page: key === "order" ? "" : key, note });
  const list = (done: string[]): SetupItem[] => ["profile", "pay", "product", "codes", "legal", "order"].map((k) => item(k, done.includes(k)));

  test("five stops in the order a new owner does them; 「现在做这一步」 is the first one not done; 法律文书 is offered after opening", () => {
    expect([...ROAD_KEYS]).toEqual(["profile", "pay", "product", "codes", "order"]);
    const fresh = roadOf(list([]));
    expect(fresh.stops.map((s) => [s.n, s.key, s.done, s.now])).toEqual([[1, "profile", false, true], [2, "pay", false, false], [3, "product", false, false], [4, "codes", false, false], [5, "order", false, false]]);
    expect([fresh.left, fresh.opened, fresh.now?.key]).toEqual([5, false, "profile"]);
    // done out of order (the owner listed a product first): the next step is still the first gap
    const mid = roadOf(list(["profile", "product", "codes"]));
    expect([mid.left, mid.now?.key, mid.stops.filter((s) => s.now).length]).toEqual([2, "pay", 1]);
    expect(mid.stops.find((s) => s.key === "pay")!.page).toBe("pay");
    const open = roadOf(list(["profile", "pay", "product", "codes", "order"]));
    expect([open.left, open.opened, open.now, open.later.map((x) => x.key)]).toEqual([0, true, null, ["legal"]]);
    expect(roadOf(list(["profile", "pay", "product", "codes", "order", "legal"])).later).toEqual([]);
    // what the server found goes under the stop (which way to pay, how many codes)
    expect(roadOf([item("pay", true, "支付宝收款码")]).stops.find((s) => s.key === "pay")!.note).toBe("支付宝收款码");
    // an older server that sends fewer items: nothing breaks, the missing steps are simply not done
    expect(roadOf([]).left).toBe(5);
  });

  test("which home a viewer gets: the road until the first sale, then the numbers", () => {
    const v = (o: Partial<Parameters<typeof homeMode>[0]>) => homeMode({ hosted: true, show: true, items: list([]), totalOrders: 0, ...o });
    expect(v({})).toBe("road");
    expect(v({ items: list(["profile", "pay"]) })).toBe("road");
    // a shop that has sold and ran out of codes: its numbers, with one line on top
    expect(v({ items: list(["profile", "pay", "product", "order"]), totalOrders: 12 })).toBe("strip");
    expect(v({ items: list(["profile", "pay", "product", "codes", "order"]), totalOrders: 1 })).toBe("opened");
    expect(v({ items: list(["profile", "pay", "product", "codes", "order", "legal"]), totalOrders: 1 })).toBe("opened"); // the server stops showing it (show: false) when all is done
    expect(v({ show: false })).toBe("dash"); // 「不用带路，直接看数字」
    expect(v({ hosted: false })).toBe("strip"); // aiqq.io's own admin never gets the road
    expect(v({ hosted: false, items: list(["profile", "pay", "product", "codes", "order"]) })).toBe("strip");
  });

  test("the road's buttons lead to real pages; 「去上架商品」 opens the new-product form at once", () => {
    const road = web("admin/RoadMap.tsx");
    const keys = new Set(ADMIN_GROUPS.flatMap((g) => g.pages.map((p) => p.key as string)));
    const pages = new Set([...road.matchAll(/(?:page: |onGo\()"([a-z_]+)"/g)].map((m) => m[1]!));
    expect(pages.size).toBeGreaterThanOrEqual(5);
    for (const p of pages) expect([p, keys.has(p)]).toEqual([p, true]);
    expect(NEW_PRODUCT_INTENT).toBe("sa-admin-new-product");
    expect(road).toContain("NEW_PRODUCT_INTENT");
    expect(web("admin/ProductsPage.tsx")).toContain("window.sessionStorage.removeItem(NEW_PRODUCT_INTENT)");
    // the words under each stop are the ones on the page it leads to
    expect(road).toContain("<PayCardsPage guided");
    expect(road).toContain("<ProductsPage guided");
    expect(road).toContain("<StartStock");
    expect(road).not.toContain("改成 1 块钱");
    expect(web("admin/PayCardsPage.tsx")).toContain('bbpay: [{ text: "1 月 18 日停止服务"'); // BBpay 停服: no longer offered as the easy way
    expect(road).not.toContain("帮你选");
  });
});

describe("上架商品：只卖一种的只填商品名和价格", () => {
  const row = (name: string, priceYuan: number, o: { id?: number; codes?: string } = {}) => ({ name, priceYuan, isSellable: true, ...o });

  test("one kind with no name is saved as 「标准款」; a missing price is said in plain words", () => {
    expect(DEFAULT_SPEC_NAME).toBe("标准款");
    expect(rowsToSave([row("", 128)], true)).toEqual({ rows: [row("标准款", 128)], problem: "" });
    expect(rowsToSave([row("  1 个月 ", 128.4)], true).rows[0]).toMatchObject({ name: "1 个月", priceYuan: 128.4 });
    expect(rowsToSave([row("", 0)], true)).toEqual({ rows: [], problem: "先写价格（整数，比如 128）" });
    expect(rowsToSave([row("", Number.NaN)], true).problem).toBe("先写价格（整数，比如 128）");
    expect(rowsToSave([row("", 0.4)], true).problem).toBe("先写价格（整数，比如 128）"); // prices are whole yuan: 0.4 would be saved as 0
    // and the owner never has to read 「标准款」: 卡密库存 names such a product by its product name
    expect(plainSpecLabel("ChatGPT Plus 月卡 · 标准款")).toBe("ChatGPT Plus 月卡");
    expect(plainSpecLabel("ChatGPT Plus 月卡 - 标准款")).toBe("ChatGPT Plus 月卡");
    expect(plainSpecLabel("ChatGPT Plus · 12 个月")).toBe("ChatGPT Plus · 12 个月");
    expect(plainSpecLabel("标准款")).toBe("标准款");
  });

  test("several kinds: each needs a name; a row with a price or codes and no name is reported, never dropped; empty rows are skipped", () => {
    const ok = rowsToSave([row("1 个月", 128), row("", 0), row("12 个月", 999, { codes: "A-1" })], false);
    expect([ok.problem, ok.rows.map((r) => r.name)]).toEqual(["", ["1 个月", "12 个月"]]);
    expect(rowsToSave([row("1 个月", 128), row("", 299)], false)).toEqual({ rows: [], problem: "第 2 种还没写名字（比如「1 个月」）" });
    expect(rowsToSave([row("1 个月", 128), row("", 0, { codes: "A-1\nA-2" })], false).problem).toBe("第 2 种还没写名字（比如「1 个月」）");
    expect(rowsToSave([row("", 0, { id: 7 })], false).problem).toBe("第 1 种还没写名字（比如「1 个月」）"); // a saved kind whose name was wiped
    expect(rowsToSave([row("12 个月", 0)], false).problem).toBe("「12 个月」还没写价格（整数，比如 128）");
    // a kind already on sale may keep the price it has (the owner is switching it off, changing its name…)
    expect(rowsToSave([row("旧款", 0, { id: 3 })], false).problem).toBe("");
    expect(rowsToSave([row("", 0)], false).problem).toBe("至少要有一种（比如「1 个月」）和它的价格");
    expect(rowsToSave([], true).problem).toBe("至少要有一种（比如「1 个月」）和它的价格");
    // two rows are never 「只卖一种」, even if the page still thinks so
    expect(rowsToSave([row("", 128), row("", 299)], true).problem).toBe("第 1 种还没写名字（比如「1 个月」）");
  });

  test("the page: three numbered steps, plain words for the three ways to deliver, the rest folded into 「更多设置」", () => {
    const page = web("admin/ProductsPage.tsx");
    for (const w of ["卖什么、卖多少钱", "顾客付完钱，东西怎么给他", "自动发卡密", "我自己发货", "顾客填账号，我来充值", "更多设置", "保存并上架", "＋ 再加一种"]) expect([w, page.includes(w)]).toEqual([w, true]);
    expect(page).toContain("rowsToSave(ed.rows, !ed.multi)");
    // the words an owner does not know are explained beside the form
    for (const w of ["卡密", "库存", "上架 / 下架"]) expect([w, page.includes(`"${w}"`)]).toEqual([w, true]);
    // 卡密库存 no longer speaks of 池子 / 绑定 / 导入
    const pools = web("VoucherPoolsAdmin.tsx").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    const shown = [...pools.matchAll(/>([^<>{}]*[一-鿿][^<>{}]*)</g)].map((m) => m[1]!).join("\n");
    for (const w of ["池子", "卡密池", "绑定规格", "导入卡密"]) expect([w, shown.includes(w)]).toEqual([w, false]);
    expect(pools).toContain("放卡密、看卡密");
    // the old batch page: a tab of 卡密库存 behind 「更多」, in the same words
    const batch = ADMIN_GROUPS.flatMap((g) => g.pages as readonly { key: string; label: string; more?: boolean; parent?: string }[]).find((p) => p.key === "voucherimport")!;
    expect([batch.label, batch.more, batch.parent]).toEqual(["批量放卡密", true, "voucherpools"]);
    const batchPage = web("VoucherImportAdmin.tsx").replace(/\/\/.*$/gm, "");
    for (const w of ["导入", "券", "解析", "预览", "绑定", "池子"]) expect([w, batchPage.includes(w)]).toEqual([w, false]);
    // made for many at once: 「一次贴很多」 is the open tab, one by one is the last
    expect(batchPage).toContain('useState<InputMode>("batch")');
    expect(batchPage).toContain('(["batch", "file", "single"] as InputMode[])');
  });
});

describe("进货前要看的 6 件事", () => {
  test("six rules in plain words; Q站 does not sell, supply or vouch; never 「代理」", () => {
    expect(SUPPLY_RULES).toHaveLength(6);
    expect(SUPPLY_RULES.map((r) => r.title)).toEqual(["先查这家靠不靠谱", "第一次只买 1 张", "便宜得离谱的要小心", "先问清楚售后", "禁售的东西不要进", "价格以对方页面为准"]);
    expect(SUPPLY_RULES.filter((r) => r.never).map((r) => r.title)).toEqual(["禁售的东西不要进"]);
    // what the 禁售清单 itself forbids (core/platform.ts items 8 and 10): 接码, accounts with a real name on them, stolen or cracked accounts
    const never = SUPPLY_RULES.find((r) => r.never)!.text;
    for (const w of ["接码", "实名认证过的账号", "盗来或破解来的账号", "《禁售清单》"]) expect([w, never.includes(w)]).toEqual([w, true]);
    expect(TRACE_URL).toBe("https://hmd.ngo/trace");
    expect(HMD_URL).toBe("https://hmd.ngo/");
    expect(SUPPLY_RULES[0]!.text).toContain("hmd.ngo/trace");
    // a complaint is a reason to be careful, not a verdict of ours on a shop
    expect(SUPPLY_RULES[0]!.text).toContain("有投诉的要格外小心");
    expect(SUPPLY_RULES[0]!.text).not.toContain("别碰");
    expect(SUPPLY_LEAD).toStartWith("Q站 不卖货，也不供货");
    expect(SUPPLY_FINE).toContain("由你们双方负责");
    expect(SUPPLY_FINE).toContain("Q站 不经手货款，也不担保");
    const all = [SUPPLY_LEAD, SUPPLY_FINE, ...SUPPLY_RULES.flatMap((r) => [r.title, r.text])].join("\n");
    for (const w of ["代理", "保证", "包售后", "官方货源", "我们的货", "推荐这家"]) expect([w, all.includes(w)]).toEqual([w, false]);
  });

  test.skipIf(!PRIVATE_TREE)("the same words on 进货指南, on top of 全网比价 and in the 店主手册 (so 店主助手 answers the same)", () => {
    expect(web("admin/SupplyGuide.tsx")).toContain("SUPPLY_RULES.map(");
    expect(web("admin/PriceBoardPage.tsx")).toContain("<SupplyRules fold />");
    expect(web("QzhanGuide.tsx")).toContain("{SUPPLY_RULES.map((r, i) =>");
    const helper = readFileSync(join(import.meta.dir, "../../control/owner_helper_guide.ts"), "utf8");
    for (const r of SUPPLY_RULES) expect([r.title, helper.includes(`${r.title}：${r.text}`)]).toEqual([r.title, true]);
    expect(helper).toContain(SUPPLY_FINE);
    // the guide leads with the short menu and the road map
    for (const w of ["菜单只有六项：首页 · 商品 · 进货 · 收款 · 订单 · 店铺", "「更多功能」", "开张路线", "收款条件自查", "进货 › 进货指南", "今日行情"]) expect([w, helper.includes(w)]).toEqual([w, true]);
  });
});

describe("收款页和别的页：说人话，不夸口", () => {
  test("收款: no promise that the money lands in the owner's 支付宝 or that a new shop can take 支付宝 at once; every card says what to prepare", () => {
    const pay = web("admin/PayCardsPage.tsx");
    expect(pay).not.toContain("新店推荐");
    expect(pay.match(/<PayConnect /g)).toHaveLength(2);
    for (const w of ["钱直接进你的支付宝", "开店就能收支付宝", "代理"]) expect([w, pay.includes(w)]).toEqual([w, false]);
    for (const w of ["要准备", "适合", "要注意", "<PayConnect", "更多收款方式", "钱由顾客直接付给你，Q站 不经手"]) expect([w, pay.includes(w)]).toEqual([w, true]);
    for (const kind of ["qr_alipay", "qr_wechat", "bbpay", "usdt", "alipay_official", "xunhu", "stripe"]) expect([kind, new RegExp(`\\b${kind}: \\{[\\s\\S]{0,400}?need: "[^"]+", fits: "[^"]+", mind: "[^"]+"`).test(pay)]).toEqual([kind, true]);
    // the road map's note under 「打开一种收款方式」 calls a card what this page calls it
    for (const [kind, title] of Object.entries(PAY_CARD_TITLE)) expect([kind, pay.includes(`${kind}: { title: "${title}"`)]).toEqual([kind, true]);
    // a card that is on, set up or holds a key is never folded away
    expect(pay).toContain("!!ABOUT[c.kind]?.extra && !c.on && !c.ready && !c.detail.hasKey");
  });

  test("none of the new owner pages says 代理; each flow strip tells 要你动手 from 系统自动做", () => {
    const files = ["admin/RoadMap.tsx", "admin/road.ts", "admin/MorePage.tsx", "admin/SupplyGuide.tsx", "admin/supplyRules.ts", "admin/OrderFlows.tsx", "admin/PayCardsPage.tsx", "admin/ProductsPage.tsx", "admin/UpstreamPage.tsx", "admin/ui.tsx", "VoucherPoolsAdmin.tsx", "AdminShell.tsx", "adminPages.ts"];
    for (const f of files) expect([f, web(f).replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "").includes("代理")]).toEqual([f, false]);
    const ui = web("admin/ui.tsx");
    expect(ui).toContain("要你动手");
    expect(ui).toContain("系统自动做");
    const flows = web("admin/OrderFlows.tsx");
    for (const w of ["一张订单怎么走", "用收款码收钱", "自动到账的收款方式", "你自己发货的商品"]) expect([w, flows.includes(w)]).toEqual([w, true]);
  });
});

describe("给店主的消息里的菜单路径", () => {
  const groups = ADMIN_GROUPS as readonly GroupRow[];
  const src = (dir: string): [string, string][] => readdirSync(join(import.meta.dir, dir)).filter((f) => f.endsWith(".ts")).map((f) => [`${dir}/${f}`, readFileSync(join(import.meta.dir, dir, f), "utf8")]);
  const files = [...src("../src/core"), ...src("../src/modules"), ...(PRIVATE_TREE ? src("../../control") : []), ["../src/actions.ts", readFileSync(join(import.meta.dir, "../src/actions.ts"), "utf8")] as [string, string]];

  test("in a hosted shop a page outside the short menu is written the way the menu shows it; aiqq.io's own admin keeps the old path", () => {
    const was = process.env.SA_HOSTED_SHOP;
    try {
      process.env.SA_HOSTED_SHOP = "1";
      expect(moreMenu("安全 › 风控")).toBe("更多功能 › 安全 › 风控");
      expect(moreTab("店铺", "邮件")).toBe("店铺 › 更多 › 邮件");
      delete process.env.SA_HOSTED_SHOP;
      expect(moreMenu("安全 › 风控")).toBe("安全 › 风控");
      expect(moreTab("店铺", "邮件")).toBe("店铺 › 邮件");
    } finally { if (was === undefined) delete process.env.SA_HOSTED_SHOP; else process.env.SA_HOSTED_SHOP = was; }
  });

  test("every moreMenu / moreTab in the code names a real page of that kind", () => {
    let seen = 0;
    for (const [f, text] of files) {
      for (const m of text.matchAll(/moreMenu\("([^"]+)"\)/g)) {
        seen++;
        const [group, page] = m[1]!.split(" › ");
        const g = groups.find((x) => x.title === group);
        expect([f, m[1], !!g?.more]).toEqual([f, m[1], true]);
        expect([f, m[1], !!g?.pages.some((p) => !p.navHidden && (p.label === page || p.subLabel === page))]).toEqual([f, m[1], true]);
      }
      for (const m of text.matchAll(/moreTab\("([^"]+)", "([^"]+)"\)/g)) {
        seen++;
        const g = groups.find((x) => x.title === m[1]);
        expect([f, m[0], !!g && !g.more, !!g?.pages.some((p) => p.more && !p.navHidden && p.label === m[2])]).toEqual([f, m[0], true, true]);
      }
    }
    expect(seen).toBeGreaterThanOrEqual(10);
  });

  test("no message still sends an owner to a menu that is gone (「商品 › 货源」「商品 › 拿货」) or straight to a folded group", () => {
    const stale = /「(?:商品 › (?:货源|拿货)|(?:营销|合作伙伴和批发|安全) › [^」]*|店铺 › (?:邮件|Telegram 群|网站文字|AI 客服|AI 托管))」/g;
    for (const [f, text] of files) {
      if (f.endsWith("owner_helper_guide.ts")) continue; // generated from the guide (tests/qzhan-guide.test.ts checks its paths)
      const code = text.replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect([f, code.match(stale) ?? []]).toEqual([f, []]);
    }
    for (const f of ["Admin.tsx", "admin/ProductsPage.tsx", "VoucherPoolsAdmin.tsx", "admin/UpstreamPage.tsx"]) {
      const code = web(f).replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/^\s*\/\/.*$/gm, "");
      expect([f, code.match(/「商品 › (?:货源|拿货)」/g) ?? []]).toEqual([f, []]);
    }
  });
});

// ── the checklist behind the road map, on a real hosted shop ──
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const SHOP = "easy";
let issued = Date.now();
function signed(plan: string): string {
  const state = { shop: SHOP, plan, expiresAt: Date.now() + 30 * 86_400_000, suspended: false, released: [], addons: [], issuedAt: ++issued };
  const body = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`;
}

describe("开店清单按店里的真实状态打勾", () => {
  let s: TestServer;
  beforeAll(async () => {
    s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: SHOP, SA_CONTROL_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString() });
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("basic") })).reason).toBe("applied");
    const plan = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
    expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: plan.aupVersion })).ok).toBe(true);
  }, 60_000);
  afterAll(async () => { await s?.stop(); });

  type Item = { key: string; label: string; done: boolean; page: string; note: string };
  const setup = async () => (await s.call("adminBrief", { apiKey: OWNER_KEY })).setup as { show: boolean; items: Item[] };
  const step = async (key: string) => (await setup()).items.find((i) => i.key === key)!;
  // shop's database. It must say what this checklist says, so every state this file walks the shop through is compared (skipped where there is no python3).
  const PY = Bun.which("python3");
  const ROAD_PY = join(import.meta.dir, "../../deploy/ops/road_numbers.py");
  const ONE_SHOP = "import importlib.util, json, sys\nspec = importlib.util.spec_from_file_location('road_numbers', sys.argv[1])\nm = importlib.util.module_from_spec(spec)\nspec.loader.exec_module(m)\ndb = m.ro(sys.argv[2])\nr = m.road(db)\ndb.close()\nprint(json.dumps({k: bool(r[k]) for k in m.STEPS}))";
  const sameAsCount = async () => {
    if (!PY || !PRIVATE_TREE) return;
    const run = Bun.spawnSync([PY, "-I", "-B", "-c", ONE_SHOP, ROAD_PY, join(s.dir, "app.db")]); // -B: no __pycache__ left in the repo
    expect([run.exitCode, run.stderr.toString()]).toEqual([0, ""]);
    const items = (await setup()).items;
    expect(JSON.parse(run.stdout.toString())).toEqual(Object.fromEntries(ROAD_KEYS.map((k) => [k, items.find((i) => i.key === k)!.done])));
  };

  test("a new shop: nothing is done, in the road map's words; the seeded 支付宝收款码 and USDT are on but empty, so 「打开一种收款方式」 is not done", async () => {
    const st = await setup();
    expect(st.show).toBe(true);
    expect(st.items.map((i) => [i.key, i.label, i.done, i.page, i.note])).toEqual([
      ["profile", "起店名、留客服联系方式", false, "profile", ""],
      ["pay", "打开一种收款方式", false, "paylib", ""],
      ["product", "上架第一个商品", false, "products", ""],
      ["codes", "放进卡密", false, "voucherpools", ""],
      ["legal", "看过并发布服务条款和退款政策", false, "legal", ""],
      ["order", "收到第一笔付款", false, "", ""],
    ]);
    const cards = (await s.call("adminPayCards", { apiKey: OWNER_KEY })).cards as { kind: string; on: boolean; ready: boolean }[];
    expect(cards.filter((c) => c.on).map((c) => [c.kind, c.ready])).toEqual([["qr_alipay", false], ["usdt", false]]);
    expect(homeMode({ hosted: true, show: st.show, items: st.items, totalOrders: 0 })).toBe("road");
    expect(roadOf(st.items).now?.key).toBe("profile");
    await sameAsCount();
  });

  test("a product listed the page's way, every open way to pay ticked: still nobody can pay, so the pay step stays open (it was ticked before)", async () => {
    const cat = (await s.call("adminListCategories", { apiKey: OWNER_KEY })).categories[0];
    const brand = await s.call("adminUpsertBrand", { apiKey: OWNER_KEY, name: "ChatGPT Plus 月卡", subtitle: "", description: "", accent: "gold", isFeatured: 0, sortOrder: 0, categoryId: cat.id });
    expect(brand.ok).toBe(true);
    const methods = s.db.query("SELECT id, name FROM fulfillment_methods WHERE name IN ('自动发卡密', '人工发货') ORDER BY sort_order").all() as { id: number; name: string }[];
    const active = ((await s.call("adminListPaymentMethods", { apiKey: OWNER_KEY })).methods as { id: number; isActive: number }[]).filter((m) => m.isActive === 1).map((m) => m.id);
    expect(active.length).toBeGreaterThanOrEqual(2);
    // the one-kind product of the new page: its only row has no name, so it is saved as 「标准款」
    const ready = rowsToSave([{ name: "", priceYuan: 128, isSellable: true }], true);
    expect(ready.problem).toBe("");
    const save = await s.call("adminSaveSpec", { apiKey: OWNER_KEY, ...buildSpecSave(ready.rows[0]!, { brandId: brand.brandId, delivery: "codes", autoMethodId: methods[0]!.id, manualMethodId: methods[1]!.id, paymentMethodIds: active, mustRead: "", mustReadAck: false, maxPerOrder: 10, lowStockThreshold: 3 }, null, 0) });
    expect(save.ok).toBe(true);
    expect((s.db.query("SELECT name, price_yuan FROM specs WHERE id = ?").get(save.specId) as { name: string; price_yuan: number })).toEqual({ name: "标准款", price_yuan: 128 });
    expect(await step("product")).toMatchObject({ done: true, note: "1 个商品在卖" });
    // the old rule: 「an open method is on a product」 = done, although both are empty and no customer can pay
    expect((s.db.query("SELECT COUNT(*) n FROM payment_methods pm JOIN spec_payment_methods spm ON spm.payment_method_id = pm.id WHERE pm.is_active = 1 AND spm.spec_id = ?").get(save.specId) as { n: number }).n).toBeGreaterThan(0);
    expect(await step("pay")).toMatchObject({ done: false, note: "" });
    // and its codes: the product delivers codes and has none
    expect(await step("codes")).toMatchObject({ done: false, page: "voucherpools", note: "" });
    expect((await s.call("adminBrief", { apiKey: OWNER_KEY })).todos).toContainEqual(expect.objectContaining({ key: "stock", page: "voucherpools" }));
    expect((await s.call("adminListSpecs", { apiKey: OWNER_KEY })).specs.find((x: any) => x.id === save.specId).isSourced).toBe(0);
    expect(roadOf((await setup()).items).now?.key).toBe("profile");
    await sameAsCount();

    const calls: CodeCalls = { createPool: (a) => s.call("adminCreateVoucherPool", { apiKey: OWNER_KEY, ...a }), importCodes: (a) => s.call("adminImportVoucherCodes", { apiKey: OWNER_KEY, ...a }) };
    expect(await putCodes(calls, save.specId, "ChatGPT Plus 月卡", 3, pastedCodes("CODE-1\nCODE-2\nCODE-3").codes)).toMatchObject({ ok: true, imported: 3 });
    expect(await step("codes")).toMatchObject({ done: true, note: "还有 3 张" });
    await sameAsCount();
  });

  test("the 收款码 set up and on: now it is done, and the road says which way", async () => {
    expect((await s.call("adminPayCardSave", { apiKey: OWNER_KEY, kind: "qr_alipay", receiver: "张*" })).ok).toBe(true);
    expect(await step("pay")).toMatchObject({ done: false }); // the receiver alone is not a code to scan
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64").toString("base64");
    expect((await s.call("paymentUploadAlipayQr", { apiKey: OWNER_KEY, mime: "image/png", dataBase64: png, publicBaseUrl: "", which: "alipay" })).ok).toBe(true);
    expect(await step("pay")).toMatchObject({ done: true, note: "支付宝收款码" });
    const ready = (await s.call("adminListPaymentMethods", { apiKey: OWNER_KEY })).methods.filter((m: any) => m.ready);
    expect(ready.map((m: any) => m.methodKey)).toEqual(["alipay"]);
    await sameAsCount();
    // switched off again: the only ready way is gone, and USDT is still empty
    expect((await s.call("adminPayCardSwitch", { apiKey: OWNER_KEY, kind: "qr_alipay", on: false })).ok).toBe(true);
    expect(await step("pay")).toMatchObject({ done: false, note: "" });
    await sameAsCount();
    expect((await s.call("adminPayCardSwitch", { apiKey: OWNER_KEY, kind: "qr_alipay", on: true })).ok).toBe(true);
    const st = await setup();
    expect(st.items.filter((i) => i.done).map((i) => i.key)).toEqual(["pay", "product", "codes"]);
    const road = roadOf(st.items);
    expect([road.left, road.now?.key, road.opened]).toEqual([2, "profile", false]);
  });

  test("step 1 (起店名、留客服联系方式): a way to reach the owner that customers see is the 客服邮箱 or a contact shown in the shop (Telegram, 微信), as the card says", async () => {
    expect((await s.call("adminSaveCompanyInfo", { apiKey: OWNER_KEY, site_name: "小周的数字铺", site_logo_url: "" })).ok).toBe(true);
    expect((await step("profile")).done).toBe(false); // a name alone is not enough
    await sameAsCount();
    const tg = { name: "Telegram", content: "@xiaozhou_kefu", link: "https://t.me/xiaozhou_kefu", sortOrder: 0 };
    const added = await s.call("adminSaveContactMethod", { apiKey: OWNER_KEY, ...tg, isEnabled: 0 });
    expect(added.ok).toBe(true);
    expect((await step("profile")).done).toBe(false); // not shown in the shop: customers cannot see it
    await sameAsCount();
    expect((await s.call("adminSaveContactMethod", { apiKey: OWNER_KEY, id: added.id, ...tg, isEnabled: 1 })).ok).toBe(true);
    expect((await step("profile")).done).toBe(true); // it was open before: only the 客服邮箱 (or a company name) ticked it
    await sameAsCount();
    expect((await s.call("adminDeleteContactMethod", { apiKey: OWNER_KEY, id: added.id })).ok).toBe(true);
    expect((await step("profile")).done).toBe(false);
    expect((await s.call("adminSaveCompanyInfo", { apiKey: OWNER_KEY, support_email: "kefu@example.com" })).ok).toBe(true);
    expect((await step("profile")).done).toBe(true);
    await sameAsCount();
    // the page: two numbered sections and nothing else to fill; the rest is behind 「更多设置」; no 「站名」, no example with a real-looking address
    const page = web("admin/ProfilePage.tsx").replace(/\/\/.*$/gm, "");
    for (const w of ['title="你的店叫什么"', 'title="顾客有问题怎么找你"', "更多设置：店铺图标、客服时间、时区、公司信息", "{contacts}"]) expect([w, page.includes(w)]).toEqual([w, true]);
    expect(page.includes("站名")).toBe(false);
    const admin = web("Admin.tsx");
    expect(admin).toContain("contacts={contactsBlock}");
    // the list of contact methods inside section ②: plain words, no number to type for the order, no example that looks like somebody's address
    const block = admin.slice(admin.indexOf("const contactsBlock"), admin.indexOf("return (\n    <AdminShell"));
    expect(block.length).toBeGreaterThan(1500);
    for (const w of ["显示顺序", "跳转链接", "前台", "停用", "stargpt", "gmail", "sanqian"]) expect([w, block.includes(w)]).toEqual([w, false]);
    for (const w of ["叫什么", "号码或账号", "显示在店里", "上移", "下移"]) expect([w, block.includes(w)]).toEqual([w, true]);
    expect(admin).toContain("sortOrder: contactForm.id ? contactForm.sortOrder : nextContactOrder()");
  });

  test("「不用带路，直接看数字」 puts the road away; the numbers stay", async () => {
    expect((await s.call("adminDismissSetupChecklist", { apiKey: OWNER_KEY })).ok).toBe(true);
    const st = await setup();
    expect(st.show).toBe(false);
    expect(homeMode({ hosted: true, show: st.show, items: st.items, totalOrders: 0 })).toBe("dash");
  });

  test.skipIf(!PRIVATE_TREE)("the weekly count: totals only, the demo shop left out, the same paid-order rule as the checklist", async () => {
    const script = readFileSync(ROAD_PY, "utf8");
    // one rule for 「卖出过」 in both places
    const paidOf = (text: string) => /PAID = "([^"]+)"/.exec(text)?.[1];
    expect(paidOf(script)).toBe(paidOf(readFileSync(join(import.meta.dir, "../src/modules/brief.ts"), "utf8"))!);
    // read-only: every database is opened mode=ro + query_only, and the script has no statement that writes
    expect(script).toContain('sqlite3.connect(f"file:{path}?mode=ro", uri=True');
    expect(script).toContain("PRAGMA query_only = 1");
    expect(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|VACUUM|ATTACH)\b/.test(script)).toBe(false);
    if (!PY) return;
    const shops = mkdtempSync(join(tmpdir(), "road-numbers-"));
    try {
      for (const name of ["easy", "demo"]) {
        mkdirSync(join(shops, name));
        s.db.exec(`VACUUM INTO '${join(shops, name, "app.db")}'`);
      }
      const run = Bun.spawnSync([PY, "-I", "-B", ROAD_PY, shops]);
      expect([run.exitCode, run.stderr.toString()]).toEqual([0, ""]);
      const out = JSON.parse(run.stdout.toString());
      // this shop by now: everything but 「收到第一笔付款」
      expect(out).toEqual({
        shops_read: 1,
        step_done: { profile: 1, pay: 1, product: 1, codes: 1, order: 0 },
        steps_done_count: { "0": 0, "1": 0, "2": 0, "3": 0, "4": 1, "5": 0 },
        never_sold: 1,
        never_sold_next_step: { profile: 0, pay: 0, product: 0, codes: 0, order: 1 },
        first_order_last_7d: 0,
        errors: [],
      });
      // nothing that names a shop or a person
      expect(/easy|demo|kefu|example\.com|小周/.test(run.stdout.toString())).toBe(false);
      // a shop whose database cannot be read is not counted: `errors` has its folder and the kind of error, never the error's text
      mkdirSync(join(shops, "broken"));
      writeFileSync(join(shops, "broken", "app.db"), "");
      const again = Bun.spawnSync([PY, "-I", "-B", ROAD_PY, shops]);
      expect([again.exitCode, again.stderr.toString()]).toEqual([0, ""]);
      expect(JSON.parse(again.stdout.toString())).toEqual({ ...out, errors: ["broken: OperationalError"] });
    } finally { rmSync(shops, { recursive: true, force: true }); }
  });
});
