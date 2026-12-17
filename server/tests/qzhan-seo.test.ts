// 官网让人找得到 (2026-11-05): the Q站 官网 (aiqq.io after retail stopped) tells search engines and link previews what it is —
// title, description, a share card image — and has robots.txt and a sitemap; a hosted shop keeps its own name and no sitemap.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startServer, type TestServer } from "./helpers";

let s: TestServer;
let shop: TestServer;
const set = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
beforeAll(async () => {
  s = await startServer();
  shop = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "xing" });
  for (const t of [s, shop]) writeFileSync(join(t.dir, "index.html"), "<html><head><title>AI基地</title></head><body></body></html>");
}, 60_000);
afterAll(async () => { await s?.stop(); await shop?.stop(); });

describe("Q站 官网 for search engines and link previews", () => {
  test("retail stopped: the Q站 title, description and share card are in the page itself", async () => {
    set("retail_closed", "1");
    const html = await (await fetch(`${s.url}/`)).text();
    expect(html).toContain("<title>Q站 · 开一家自己的发卡店</title>");
    expect(html).toContain('<meta name="description" content="Q站帮你开一家自己的发卡网店');
    expect(html).toContain('<meta property="og:image" content="https://aiqq.io/og-qzhan-3.png" />');
    expect(html).toContain('<meta name="twitter:image" content="https://aiqq.io/og-qzhan-3.png" />');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(html).not.toContain("AI基地");
    const robots = await (await fetch(`${s.url}/robots.txt`)).text();
    expect(robots).toContain("Disallow: /admin");
    expect(robots).toContain("Sitemap: https://aiqq.io/sitemap.xml");
    const map = await fetch(`${s.url}/sitemap.xml`);
    expect(map.headers.get("content-type")).toContain("xml");
    const xml = await map.text();
    for (const u of ["https://aiqq.io/", "https://aiqq.io/legal/terms", "https://aiqq.io/legal/privacy"]) expect(xml).toContain(`<loc>${u}</loc>`);
  });
  // source (web/og-src/) gives the price the way the terms do: 首月 ¥9.9 起, never ¥9.9 a month, never the old ¥79/月起.
  // The older names hold the same picture, so a preview that still asks for them gets the new price too.
  // The price sits under the headline, not bottom-left: X lays the page title over the card's bottom-left corner.
  test("the share card picture exists, is 1200 × 630, and shows 首月 ¥9.9 where X does not cover it", () => {
    const web = join(import.meta.dir, "..", "..", "web");
    const now = readFileSync(join(web, "public", "og-qzhan-3.png"));
    for (const f of ["og-qzhan-3.png", "og-qzhan-2.png", "og-qzhan.png"]) {
      const png = readFileSync(join(web, "public", f));
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
      expect(png.length).toBeLessThan(300_000); // some chat apps skip a bigger preview picture
      expect(png.equals(now)).toBe(true);
    }
    const src = readFileSync(join(web, "og-src", "og-qzhan-3.html"), "utf8");
    // the price is inside the left column right after the headline, not a box pinned to the bottom
    expect(src).toMatch(/<\/h1>\s*<div class="price">/);
    expect(src).not.toMatch(/\.price\{[^}]*bottom:/);
    const shown = src.replace(/<!--[\s\S]*?-->/g, "").replace(/<(style|script)[\s\S]*?<\/\1>/g, "").replace(/<[^>]+>/g, "");
    expect(shown).toContain("首月¥9.9起");
    expect(shown).not.toMatch(/¥\s*9\.9\s*\/\s*月/);
    expect(shown).not.toContain("¥79");
  });
  test("a hosted shop: its own name, no Q站 card, robots without a sitemap", async () => {
    const html = await (await fetch(`${shop.url}/`)).text();
    expect(html).not.toContain("og:image");
    expect(html).not.toContain("Q站 · 开一家自己的发卡店");
    expect(await (await fetch(`${shop.url}/robots.txt`)).text()).not.toContain("Sitemap");
    expect((await fetch(`${shop.url}/sitemap.xml`)).status).toBe(404);
  });
});
