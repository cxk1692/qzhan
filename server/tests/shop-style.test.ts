// 店铺外观 = 店铺样式（单页版 / 商城版）+ 这个样式里的配色:
// 「Q站基础版的界面，点击订单查询的话会跳到综合商店的黑金页面。没有做到单独的模板隔离。」
// 「应该做的分类再到具体……跨分类的是硬切换，分类里的就是软切换」
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LITE_COLOURS, LITE_PALETTES, SHOP_STYLES, shopStyleOf } from "../../web/src/themes";
import { PLAN_FEATURES } from "../src/core/plan";
import { WIDGETS } from "../src/core/widgets";

const web = (name: string) => readFileSync(join(import.meta.dir, "../../web/src", name), "utf8");
/** every declaration theme.css gives `.ui-shell[data-theme="…"]` itself (in its own rule or one it shares) */
function cssBlock(css: string, theme: string): string {
  const own = `.ui-shell[data-theme="${theme}"]`;
  return [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => m[1]!.split(",").some((sel) => sel.trim() === own))
    .map((m) => m[2]!)
    .join("\n");
}

describe("the single page's other pages keep its look", () => {
  test("查订单 and the rest of the borrowed pages wear the single page's colours, header and language, not the 商城's", () => {
    const app = web("App.tsx");
    expect(app).toContain("<StorefrontApp liteTemplate={liteTemplate}");
    expect(app).toContain("const shellTheme: string = lite ? liteTemplate : effectiveTheme;");
    expect(app).toContain('className="ui-shell min-h-screen" data-theme={shellTheme}');
    expect(app).not.toContain('className="ui-shell min-h-screen" data-theme={effectiveTheme}');
    expect(app).toContain("{desktop || productPageOpen || lite ? null : <nav"); // no 购物 / 活动 / 我的 bar
    expect(app).toContain("← 返回店铺");
    expect(app).toContain('useState<Lang>(() => (lite ? "zh" : detectLang()))');
    expect(app).toContain("const desktop = !lite && ");
    expect(app).toContain('data-theme={liteTemplate}>{page}</div>'); // 服务条款 / 隐私 / 退款 from the single page's footer
  });
  test("查订单 opens on a single-page shop with no products yet; a product that isn't there goes back to the single page", () => {
    const app = web("App.tsx");
    const start = app.indexOf("const storeLoaded = !!store.data;");
    const effect = app.slice(start, app.indexOf("}, [onLiteHome, allSpecs, storeLoaded]);", start));
    expect(start > 0 && effect.length > 0).toBe(true);
    expect(app).not.toContain("if (!onLiteHome || allSpecs.length === 0) return;");
    const orders = effect.indexOf('if (hash === "#/orders") { clearHash(); setSection("orders"); return; }');
    const waitForProducts = effect.indexOf("if (!id || !storeLoaded) return;");
    expect(orders).toBeGreaterThan(0);
    expect(waitForProducts).toBeGreaterThan(orders); // the lookup doesn't wait for products
    expect(effect).toContain("else onLiteHome();");
    // 「← 返回店铺」 goes straight back to the single page (it did nothing on a page opened from a link)
    expect(app.split("onClick={onLiteHome}").length - 1).toBe(2);
  });
  test("every single-page colour has its own set of the 商城's colour variables, the same colours as the single page", () => {
    const css = web("theme.css");
    for (const c of LITE_COLOURS) {
      const block = cssBlock(css, c.id);
      const p = LITE_PALETTES[c.id]!;
      expect(block ? c.id : `no theme.css block for ${c.id}`).toBe(c.id);
      expect(block).toContain(`--xp-bg: ${p["--bg"]};`);
      expect(block).toContain(`--xp-text: ${p["--ink"]};`);
      expect(block).toContain(`--xp-btn-bg: ${p["--accent"]};`);
    }
    // LiteShop draws with the same table
    expect(web("LiteShop.tsx")).toContain('LITE_PALETTES[template] ?? LITE_PALETTES["lite-blue"]');
  });
});

describe("外观: first the style, then its colours", () => {
  test("four styles today (橱窗版 and 价目单版 since 2026-12-03), each tied to its widget; a shop_template value names its style", () => {
    expect(SHOP_STYLES.map((s) => [s.id, s.name, s.widget])).toEqual([["single", "单页版", "tpl_lite"], ["mall", "商城版", "tpl_classic"], ["show", "橱窗版", "tpl_show"], ["menu", "价目单版", "tpl_menu"]]);
    for (const s of SHOP_STYLES) {
      expect(PLAN_FEATURES[s.widget]?.label).toBe(s.name);
      expect(WIDGETS.find((w) => w.key === s.widget)?.name).toBe(`店铺样式：${s.name}`);
    }
    expect(LITE_COLOURS.map((c) => c.name)).toEqual(["清爽蓝", "暖阳橙", "夜幕黑"]);
    expect(LITE_COLOURS.map((c) => shopStyleOf(c.id))).toEqual(["single", "single", "single"]);
    expect(["", "blackgold", "lite-pink", undefined].map((v) => shopStyleOf(v))).toEqual(["mall", "mall", "mall", "mall"]);
    for (const id of ["blackgold", "starry", "jelly", "mono", "macaron"]) expect(PLAN_FEATURES[`theme_${id}`]?.label).toStartWith("商城版配色：");
  });
  test("changing the style asks first (hard switch); a colour inside it is saved on the click (soft switch)", () => {
    const page = web("admin/ShopLookPage.tsx");
    expect(page).toContain("第 1 步 · {shopWord}样式");
    expect(page).toContain("第 2 步 · {current.name}的配色");
    // a style: only through the dialog
    expect(page).toContain("setAsk(s);");
    expect(page).toContain("<ConfirmDialog");
    expect(page).toContain("onConfirm={() => void confirmStyle()}");
    // a colour: straight to the setting it lives in
    expect(page).toContain('void save("shop_template", c.id,');
    expect(page).toContain('void save("site_theme", id,');
    // a style or colour the plan lacks says which plan has it, before asking the server
    expect(page).toContain("if (!featureOn(s.widget))");
    expect(page).toContain("if (!featureOn(`theme_${id}`))");
    // the admin uses it, and the old picker (both lists side by side) is gone
    const admin = web("Admin.tsx");
    expect(admin).toContain('{page === "theme" && <ShopLookPage');
    expect(admin).not.toContain("ShopTemplatePicker");
    expect(web("LiteShop.tsx")).not.toContain("ShopTemplatePicker");
  });
});
