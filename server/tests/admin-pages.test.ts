// 后台重整第 1 步 (2026-11-02): the page registry (web/src/adminPages.ts) decides the menu. A hosted shop sees its
// plan's pages and none of aiqq.io's own; 轻量版 the simple admin; an AI operator key its few pages; aiqq.io all of them.
import { describe, expect, test } from "bun:test";
import { ADMIN_GROUPS, hostedPausedFeatures, nextPlan, pageVisible, shortGroups, visibleGroups, visiblePages, type MenuViewer } from "../../web/src/adminPages";
import { PLAN_FEATURES, PLANS, type Plan } from "../src/core/plan";

const allKeys = ADMIN_GROUPS.flatMap((g) => g.pages.map((p) => p.key as string));
// what featureAllowed says for a plan with no add-ons (core/plan.ts)
const shop = (plan: Plan, addons: string[] = []): MenuViewer => ({
  hosted: true, plan,
  has: (f) => {
    const def = PLAN_FEATURES[f];
    if (!def) return false;
    if (def.addon && addons.includes(def.addon)) return true;
    return !!def.plan && PLANS.indexOf(plan) >= PLANS.indexOf(def.plan);
  },
});
const AIQQ_ONLY = ["gpt", "cardcenter", "drills", "deploy", "jobs", "selfcollect", "lottery"];

describe("页面登记表", () => {
  test("every page once; every feature it names is a real plan feature", () => {
    expect(new Set(allKeys).size).toBe(allKeys.length);
    for (const g of ADMIN_GROUPS) for (const p of g.pages as readonly { feature?: string; liteWith?: string }[]) {
      if (p.feature) expect(PLAN_FEATURES[p.feature]).toBeDefined();
      if (p.liteWith) expect(PLAN_FEATURES[p.liteWith]).toBeDefined();
    }
  });

  test("aiqq.io keeps every page it had (only the hosted shops' 升级套餐, 更多功能, 进货指南, 数据导出, 拿货, 全网比价, Telegram 提醒, Telegram 群 and AI 托管 are not there; aiqq.io has its AI keys under 账号和密钥)", () => {
    const pages = visiblePages({ hosted: false, has: () => true });
    const HOSTED_ONLY = ["upgrade", "more", "supplyguide", "export", "upstream", "telegram", "tggroup", "aihosting"];
    expect([...pages].sort()).toEqual(allKeys.filter((k) => !HOSTED_ONLY.includes(k)).sort());
    // 2026-12-09: in the order a new owner works (上架 → 进货 → 收款 → 订单 → 店铺); aiqq.io's own admin shows all of them (no short menu)
    expect(visibleGroups({ hosted: false, has: () => true }).map((g) => g.key)).toEqual(["home", "products", "supply", "pay", "orders", "store", "marketing", "partners", "security", "cards", "advanced"]);
  });

  test("a hosted shop never sees aiqq.io's own pages, whatever its plan", () => {
    for (const plan of PLANS) {
      const pages = visiblePages(shop(plan, ["ai_support", "bbpay"]));
      for (const k of AIQQ_ONLY) expect(pages.has(k as never)).toBe(false);
      expect(pages.has("upgrade")).toBe(true);
    }
    // the 8 groups of 2026-11 and 进货 (2026-12-09); a hosted shop's menu shows the first six, the last three open from 「更多功能」 (tests/owner-admin-easy.test.ts)
    expect(visibleGroups(shop("flagship")).map((g) => g.key)).toEqual(["home", "products", "supply", "pay", "orders", "store", "marketing", "partners", "security"]);
    expect(ADMIN_GROUPS.filter((g) => "more" in g && g.more).map((g) => g.key)).toEqual(["marketing", "partners", "security"]);
  });

  test("基础版: no 合作伙伴、批发、推广员、GPT 自动代充、选品池; 优惠券 yes", () => {
    const pages = visiblePages(shop("basic"));
    for (const k of ["agents", "agentdomains", "settlements", "wholesalers", "promoters", "gptauto", "sourcedproducts", "richcontent", "banners", "translations", "aisupport"]) expect(pages.has(k as never)).toBe(false);
    for (const k of ["dashboard", "trade", "products", "coupons", "voucherpools", "paylib", "instances", "email", "legal", "breaker", "audit"]) expect(pages.has(k as never)).toBe(true);
    expect(visibleGroups(shop("basic")).map((g) => g.key)).not.toContain("partners");
    expect(pages.has("aihosting")).toBe(true);
    expect(pages.size).toBeLessThanOrEqual(33); // 46 pages before (交接清单: 「从 46 页变成二十几页」); 进货指南 and 更多功能 came 2026-12-09
    // and the menu a 基础版 owner sees is 13 of them: the rest are tabs, or one click away on 「更多功能」
    expect(shortGroups(pages).flatMap((g) => g.pages).length).toBe(13);
  });

  test("专业版 has 合作伙伴, 批发 and AI 客服; 旗舰版 also 推广员、GPT 自动代充、选品池; 基础版 AI 客服 only with an old add-on", () => {
    const pro = visiblePages(shop("pro"));
    for (const k of ["agents", "wholesalers", "richcontent", "translations"]) expect(pro.has(k as never)).toBe(true);
    for (const k of ["promoters", "gptauto", "sourcedproducts"]) expect(pro.has(k as never)).toBe(false);
    const flag = visiblePages(shop("flagship"));
    for (const k of ["promoters", "gptauto", "sourcedproducts"]) expect(flag.has(k as never)).toBe(true);
    expect(flag.has("aisupport")).toBe(true);
    expect(pro.has("aisupport")).toBe(true);
    expect(visiblePages(shop("basic")).has("aisupport")).toBe(false);
    expect(visiblePages(shop("pro", ["ai_support"])).has("aisupport")).toBe(true);
    expect(visiblePages(shop("basic", ["ai_support"])).has("aisupport")).toBe(true);
  });

  test("轻量版: the simple admin; 供货平台 only with the BBpay add-on", () => {
    const lite = visiblePages(shop("lite"));
    expect([...lite].sort()).toEqual(["aihosting", "audit", "blacklist", "breaker", "contacts", "dashboard", "email", "export", "finance", "financedash", "legal", "more", "paylib", "products", "profile", "supplyguide", "system", "theme", "trade", "trade_review", "upgrade", "usdt", "voucherimport", "voucherpools"].sort());
    expect(visibleGroups(shop("lite")).map((g) => g.key)).toEqual(["home", "products", "supply", "pay", "orders", "store", "security"]); // 6 groups and 进货 (its 进货指南)
    expect(lite.has("coupons")).toBe(false);
    expect(visiblePages(shop("lite", ["bbpay"])).has("instances")).toBe(true);
    expect(visiblePages(shop("lite", ["ai_support"])).has("aisupport")).toBe(true); // an add-on bought for 轻量版 has its page
  });

  test("a shop moved to a smaller plan still pays out: 结算 and 推广员 stay while money is owed", () => {
    const owedAll: MenuViewer = { ...shop("basic"), owed: (p) => p === "settlements" || p === "promoters" };
    const pages = visiblePages(owedAll);
    expect(pages.has("settlements")).toBe(true);
    expect(pages.has("promoters")).toBe(true);
    expect(pages.has("agents")).toBe(false); // only the pay-out pages, not the feature
    expect(visiblePages({ ...shop("lite"), owed: (p) => p === "settlements" }).has("settlements")).toBe(true);
    expect(visiblePages(shop("basic")).has("settlements")).toBe(false);
  });

  test("升级套餐 never sells what no hosted shop can open (抽奖 while paused); every feature it sells has a page or lives inside one", () => {
    const paused = hostedPausedFeatures();
    expect([...paused]).toEqual(["lottery"]);
    // a feature with pages: once the shop has it, at least one of them is in its menu
    for (const f of Object.keys(PLAN_FEATURES)) {
      if (paused.has(f)) continue;
      const pagesWithF = ADMIN_GROUPS.flatMap((g) => g.pages).filter((p) => (p as { feature?: string }).feature === f);
      if (!pagesWithF.length) continue;
      const flagship = visiblePages(shop("flagship", ["ai_support", "bbpay"]));
      expect(pagesWithF.some((p) => flagship.has(p.key as never))).toBe(true);
    }
  });

  test("an AI operator key: 首页、订单、商品、卡密 only, on aiqq.io and in a shop", () => {
    const want = ["dashboard", "products", "trade", "voucherimport", "voucherpools"];
    expect([...visiblePages({ hosted: false, has: () => true, operator: true })].sort()).toEqual(want);
    expect([...visiblePages({ ...shop("flagship"), operator: true })].sort()).toEqual(want);
  });

  test("升级套餐 opens from the card at the foot of the menu, not as a tab", () => {
    expect(visiblePages(shop("basic")).has("upgrade")).toBe(true);
    expect(visibleGroups(shop("basic")).flatMap((g) => g.pages.map((p) => p.key))).not.toContain("upgrade");
  });

  test("「升级到 X 版」: the next plan; none after 旗舰版", () => {
    expect(nextPlan("lite")?.name).toBe("基础版");
    expect(nextPlan("pro")?.name).toBe("旗舰版");
    expect(nextPlan("flagship")).toBeNull();
    expect(nextPlan(undefined)).toBeNull();
  });

  test("第 7 步合并: the menu is the plan's (商品 · 卡密库存 / 进货指南 · 拿货 · 货源平台 / 收款方式 · 收入 / 合作伙伴 · 结算 …); the rest are tabs on top of their page", () => {
    const rows = ADMIN_GROUPS.flatMap((g) => g.pages.map((p) => ({ ...p, group: g.key })));
    for (const r of rows.filter((x) => "parent" in x && x.parent)) {
      const parent = rows.find((x) => x.key === (r as { parent: string }).parent)!;
      expect(parent).toBeDefined();
      expect(parent.group).toBe(r.group); // same group
      expect("parent" in parent && parent.parent).toBeFalsy(); // one level only
      expect("navHidden" in r && r.navHidden).toBe(true); // a tab on the page, not in the menu
    }
    const menu = (g: string) => visibleGroups(shop("flagship", ["ai_support", "bbpay"])).find((x) => x.key === g)!.pages.map((p) => p.label);
    expect(menu("products")).toEqual(["商品", "卡密库存"]);
    // 2026-12-09 进货: 拿货 and 货源 (now 「货源平台」) moved here from 商品, with the new 进货指南
    expect(menu("supply")).toEqual(["进货指南", "拿货", "货源平台"]);
    expect(menu("pay")).toEqual(["收款方式", "收入"]);
    expect(menu("partners")).toEqual(["合作伙伴", "结算", "批发商", "选品池"]);
    // 采购方 can't work in a shop (its key is a server variable): shops connect a supplier in 货源
    expect(pageVisible(ADMIN_GROUPS.flatMap((g) => g.pages).find((p) => p.key === "restockproviders")!, shop("flagship", []))).toBe(false);
    // every page still opens (from its parent's tabs)
    for (const k of ["richcontent", "translations", "voucherimport", "gptauto", "usdt", "financedash", "agentperm", "agentdomains", "activities", "settlementmethods"]) expect(visiblePages(shop("flagship", ["ai_support", "bbpay"])).has(k as never)).toBe(true);
  });
});
