// 把 og-src/<名字>.html 截成 public/<名字>.png（1200 × 630，分享图）。
// 要 Playwright 和 Chromium；在 app/web 下运行：node og-src/render.mjs og-qzhan-3
// 没有 Playwright 也行：用 Chrome 打开这页，窗口内容区调成 1200 × 630，截图存成同名 PNG。
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
// require, not import: it also finds a Playwright installed globally (NODE_PATH)
const { chromium } = createRequire(import.meta.url)("playwright");
const name = process.argv[2] ?? "og-qzhan-3";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(join(here, `${name}.html`)).href);
await page.evaluate(() => document.fonts.ready);
await page.waitForFunction(() => document.body.dataset.drawn === "1");
const out = join(here, "..", "public", `${name}.png`);
await page.screenshot({ path: out, clip: { x: 0, y: 0, width: 1200, height: 630 } });
await browser.close();
// 截出来约 450 KB；有的聊天软件（WhatsApp 等）嫌大不显示，压成 256 色（八叉树，颜色不跑）约 60 KB。要 python3 + Pillow，没有就留原图。
try {
  execFileSync("python3", ["-I", "-c", "import sys;from PIL import Image as I;p=sys.argv[1];I.open(p).convert('RGB').quantize(colors=256,method=I.Quantize.FASTOCTREE,dither=I.Dither.FLOYDSTEINBERG).save(p,optimize=True)", out]);
} catch { console.log("没有 python3 + Pillow，图没压缩"); }
console.log(out, `${Math.round(statSync(out).size / 1024)} KB`);
