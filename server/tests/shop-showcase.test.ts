// (白瓷, 价目单, 彩签) 「都要」. Two new 店铺样式 beside 单页版 and 商城版, on every plan: web/src/ShowcaseShop.tsx.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PAGE_TEMPLATES } from "../../web/src/brand";
import { SHOP_STYLES, SHOWCASE_COLOURS, SHOWCASE_PALETTES, inkOn, productMark, shopStyleOf } from "../../web/src/themes";
import { PLAN_FEATURES } from "../src/core/plan";
import { SHOP_TEMPLATES, settingDef } from "../src/core/settings_registry";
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

describe("the two styles and their colours", () => {
  test("橱窗版: 白瓷 / 黑瓷 / 彩签 / 彩签·夜; 价目单版: 米黄纸 / 夜读; each value names its style", () => {
    expect(SHOWCASE_COLOURS.map((c) => [c.id, c.name, shopStyleOf(c.id)])).toEqual([
      ["show-white", "白瓷", "show"], ["show-black", "黑瓷", "show"], ["show-color", "彩签", "show"], ["show-night", "彩签·夜", "show"],
      ["menu-paper", "米黄纸", "menu"], ["menu-night", "夜读", "menu"],
    ]);
    expect(["show-pink", "menu-", "show"].map((v) => shopStyleOf(v))).toEqual(["mall", "mall", "mall"]);
    for (const c of SHOWCASE_COLOURS) expect(Object.keys(SHOWCASE_PALETTES[c.id] ?? {}).sort()).toEqual(["--accent", "--accent-ink", "--bg", "--card", "--hot", "--ink", "--line", "--muted", "--ok", "--soft"]);
  });
  test("every plan has both (发给所有店主); the 总控台 and the admin call them by the same names", () => {
    for (const s of SHOP_STYLES.filter((x) => x.id === "show" || x.id === "menu")) {
      expect(PLAN_FEATURES[s.widget]).toMatchObject({ label: s.name, plan: "lite" });
      expect(PLAN_FEATURES[s.widget]?.isNew).toBeUndefined();
      const w = WIDGETS.find((x) => x.key === s.widget)!;
      expect([w.name, w.group, w.tiers]).toEqual([`店铺样式：${s.name}`, "外观", ["lite", "basic", "pro", "flagship"]]);
    }
  });
  test("the server takes exactly the values the page knows", () => {
    expect([...SHOP_TEMPLATES].filter(Boolean).sort()).toEqual([...PAGE_TEMPLATES].sort());
    for (const c of SHOWCASE_COLOURS) expect(PAGE_TEMPLATES as readonly string[]).toContain(c.id);
  });
  test("查订单 and the other borrowed pages wear each colour (theme.css), and the single page's flat rules reach them too", () => {
    const css = web("theme.css");
    for (const c of SHOWCASE_COLOURS) {
      const block = cssBlock(css, c.id);
      const p = SHOWCASE_PALETTES[c.id]!;
      expect(block ? c.id : `no theme.css block for ${c.id}`).toBe(c.id);
      expect(block).toContain(`--xp-bg: ${p["--bg"]};`);
      expect(block).toContain(`--xp-text: ${p["--ink"]};`);
      expect(block).toContain(`--xp-btn-bg: ${p["--accent"]};`);
      expect(block).toContain(`color-scheme: ${c.dark ? "dark" : "light"};`);
    }
    expect(css).not.toContain('.ui-shell[data-theme^="lite-"] ');
    expect(css).toContain('.ui-shell:is([data-theme^="lite-"], [data-theme^="show-"], [data-theme^="menu-"]) .metal-title');
  });
  test("店铺简介: a short public line the owner sets in 外观", () => {
    const d = settingDef("shop_intro")!;
    expect([d.label, d.public, d.editable, d.type]).toEqual(["店铺简介", true, true, "text"]);
    expect(d.check!({} as never, "店".repeat(120))).toBe("");
    expect(d.check!({} as never, "店".repeat(121))).toContain("最多 120 个字");
    expect(web("admin/ShopLookPage.tsx")).toContain('save("shop_intro"');
    // plain text only: React text, never HTML or links
    const page = web("ShowcaseShop.tsx");
    expect(page).not.toContain("dangerouslySetInnerHTML");
    expect(page.match(/<p className="sc-intro">\{intro\}<\/p>/g)?.length).toBe(2);
    // the new styles have no AI 客服 bubble (nor has 单页版): an owner who has it is told before switching
    expect(web("admin/ShopLookPage.tsx")).toContain('{ask.id !== "mall" && featureOn("ai_support") ? <li>AI 客服的对话框只在商城版里显示');
  });
});

describe("the page", () => {
  test("its own home, loaded only by the shops that use it; the borrowed pages keep its look and its way back", () => {
    const app = web("App.tsx");
    expect(app).toContain('const ShowcaseShop = lazyPage(() => import("./ShowcaseShop").then((m) => m.ShowcaseShop));');
    expect(app).not.toContain('from "./ShowcaseShop"');
    expect(app).toContain('return liteTemplate.startsWith("lite-") ? <LiteShop template={liteTemplate} onBuy={onBuy} onOrders={onOrders} /> : <ShowcaseShop template={liteTemplate} onBuy={onBuy} onOrders={onOrders} />;');
    expect(app).toContain("const lite = !!onLiteHome && isPageTemplate(liteTemplate);");
    expect(web("brand.ts")).toContain("return isPageTemplate(t) ? t : \"\";");
  });
  test("「查询订单」 opens the lookup (it bounced back home on every single-page shop: huangshan, 2026-12-03)", () => {
    // the borrowed page clears #/orders with replaceState before the hashchange arrives: home is judged by where the event went
    const app = web("App.tsx");
    expect(app).toContain('const onHash = (e: HashChangeEvent) => { if (["", "#", "#/"].includes(new URL(e.newURL).hash)) setLiteHome(true); };');
    expect(app).not.toContain("const onHash = () => { if (isHomeHash()) setLiteHome(true); };");
  });
  test("no 购物车: a product is bought on its own in the single page's checkout, by the same server rules", () => {
    const page = web("ShowcaseShop.tsx");
    expect(page).toContain("<LiteCheckout key={spec.id} spec={spec}");
    expect(page).toContain("onClassic={() => { setBuying(false); onBuy(spec.id); }}");
    expect(page).not.toMatch(/addToCart|createCart|cartAdd/);
  });
  test("only true words: 「卡密自动发货」 only with a product sold as codes, sold counts only when there are any, 「卖得最好」 only from sales", () => {
    const page = web("ShowcaseShop.tsx");
    expect(page).toContain('const codes = cards.some((c) => c.specs.some((s) => s.inventoryMode === "pool"));');
    // the open line, the 价目单 top line, the stamp's label (each behind `codes`), and the comment saying so
    expect(page.match(/卡密自动发货/g)?.length).toBe(4);
    expect(page).toContain('营业中{codes ? " · 卡密自动发货" : ""}');
    expect(page).toContain('{codes ? "卡密自动发货" : name}');
    expect(page).toContain('{codes ? <div className="sc-stamp" aria-label="卡密自动发货">');
    expect(page).toContain("{totalSold > 0 ? <div><b>{count(totalSold)}</b><span>单已售出</span></div> : null}");
    expect(page).toContain("const ranked = useMemo(() => cards.filter((c) => c.sold > 0 && c.stock !== \"out\")");
    expect(page).toContain('rank >= 0 ? `卖得最好 No.${rank + 1}` : c.b.isFeatured ? "店主推荐" : "在售"');
    // the stock as a word, never the server's rounded figure (publicStock hides the real count)
    expect(page).not.toMatch(/库存 \$\{|\{[a-z.]*inventoryQty\}/);
    // our own drawing: no other shop's name, address or pictures in it
    expect(page).not.toMatch(/https?:\/\/(?!\/)/);
  });
  test("a product's mark: the same colour and letters every time, readable words on it", () => {
    expect(productMark("ChatGPT Plus 代充")).toEqual({ colour: "#10a37f", letters: "GPT" });
    expect(productMark("Claude Pro 月卡")).toEqual({ colour: "#c96a48", letters: "Cl" });
    expect(productMark("奈飞会员")).toEqual(productMark("奈飞会员"));
    expect(productMark("奈飞会员").letters).toBe("奈");
    expect(productMark("x", "#123456").colour).toBe("#123456");
    expect(productMark("x", "gold").colour).toMatch(/^#[0-9a-f]{6}$/);
    expect([inkOn("#ffffff"), inkOn("#111111"), inkOn("#10a37f")]).toEqual(["#111111", "#ffffff", "#ffffff"]);
  });
});
