export const THEME_IDS = ["blackgold", "starry", "jelly", "mono", "macaron"] as const;
export type ThemeId = (typeof THEME_IDS)[number];
export function normalizeThemeId(value: string | null | undefined): ThemeId {
  return (THEME_IDS as readonly string[]).includes(value ?? "") ? (value as ThemeId) : "blackgold";
}
export interface ThemeMeta { id: ThemeId; name: string; desc: string; swatches: string[] }
export const THEMES: ThemeMeta[] = [
  { id: "blackgold", name: "默认黑金", desc: "深黑底 + 金色强调", swatches: ["#050506", "#17171a", "#e3c766", "#5fb2ff"] },
  { id: "starry", name: "蓝紫星空", desc: "深蓝紫底 + 星空 + 紫蓝强调", swatches: ["#07051a", "#2a2160", "#a78bfa", "#60a5fa"] },
  { id: "jelly", name: "彩虹果冻", desc: "高饱和糖果色 · 2.5D 立体果冻卡", swatches: ["#ff2e93", "#ffc400", "#00a9ff", "#00c853"] },
  { id: "mono", name: "黑白灰简约", desc: "纯黑白灰 · 极简高级", swatches: ["#f5f5f5", "#ffffff", "#111111", "#9a9a9a"] },
  { id: "macaron", name: "马卡龙撞色", desc: "柔和马卡龙 · 实色块拼接撞色", swatches: ["#ffb7c5", "#a5d8ff", "#ffeead", "#bae6be"] },
];

// 分类里是软切换）。样式换的是布局：单页版是一个页面卖完（LiteShop.tsx，存在设置 shop_template 里：lite-blue / lite-orange /
// lite-dark），商城版是多页商城（App.tsx 的 StorefrontApp，shop_template 为空，配色存在 site_theme 里）。以后加新样式：
// 在 SHOP_STYLES 里多加一项，带上它自己的配色表和存法。
// 2026-12-03: two more styles, both
// ShowcaseShop.tsx, every plan (no 购物车: a product opens and is bought on its own, like the single page). 橱窗版 = products as cards
// (配色 白瓷 / 黑瓷 / 彩签 / 彩签·夜, shop_template show-*); 价目单版 = every price listed like a price sheet (米黄纸 / 夜读, menu-*).
export type ShopStyleId = "single" | "mall" | "show" | "menu";
export interface ShopStyleMeta { id: ShopStyleId; name: string; desc: string; layout: string; widget: string }
export const SHOP_STYLES: ShopStyleMeta[] = [
  { id: "single", name: "单页版", desc: "一个页面卖完：顾客选好规格就付款", layout: "适合商品不多的店，手机上最顺手", widget: "tpl_lite" },
  { id: "mall", name: "商城版", desc: "分类、商品页、购物车齐全的多页商城", layout: "适合商品多、要分类展示的店", widget: "tpl_classic" },
  { id: "show", name: "橱窗版", desc: "商品像橱窗一样排成卡片，有搜索、分类和「卖得最好」", layout: "顾客点开商品就能直接买，没有购物车", widget: "tpl_show" },
  { id: "menu", name: "价目单版", desc: "像一张价目表：每个商品的规格和价格一眼列全", layout: "适合规格多、顾客爱比价的店", widget: "tpl_menu" },
];
/** which style a shop_template value is ("" and anything else: the 商城) */
export function shopStyleOf(template: string | null | undefined): ShopStyleId {
  const t = (template ?? "").trim();
  if (/^lite-(blue|orange|dark)$/.test(t)) return "single";
  if (SHOWCASE_COLOURS.some((c) => c.id === t)) return t.startsWith("menu-") ? "menu" : "show";
  return "mall";
}
/** 单页版的三套配色（LiteShop 和借用的商城页面都按这套，theme.css 的 lite-* 是同样的颜色） */
export const LITE_PALETTES: Record<string, Record<string, string>> = {
  "lite-blue": { "--bg": "#f4f5f8", "--card": "#ffffff", "--ink": "#16181d", "--muted": "#6b7280", "--line": "#e6e8ee", "--accent": "#2f6bff", "--accent-ink": "#ffffff", "--soft": "#eef3ff" },
  "lite-orange": { "--bg": "#fbf6f1", "--card": "#ffffff", "--ink": "#1f1a16", "--muted": "#7a6f66", "--line": "#efe5db", "--accent": "#f26b1d", "--accent-ink": "#ffffff", "--soft": "#fff1e6" },
  "lite-dark": { "--bg": "#0f1115", "--card": "#171a21", "--ink": "#eef0f4", "--muted": "#9aa1ad", "--line": "#262b35", "--accent": "#e3c766", "--accent-ink": "#14120a", "--soft": "#1f232c" },
};
export type LiteColourId = "lite-blue" | "lite-orange" | "lite-dark";
export interface LiteColourMeta { id: LiteColourId; name: string; desc: string; swatches: string[] }
export const LITE_COLOURS: LiteColourMeta[] = [
  { id: "lite-blue", name: "清爽蓝", desc: "浅灰底 · 蓝色按钮", swatches: ["#f4f5f8", "#ffffff", "#2f6bff", "#16181d"] },
  { id: "lite-orange", name: "暖阳橙", desc: "米白底 · 橙色按钮", swatches: ["#fbf6f1", "#ffffff", "#f26b1d", "#1f1a16"] },
  { id: "lite-dark", name: "夜幕黑", desc: "深色底 · 金色按钮", swatches: ["#0f1115", "#171a21", "#e3c766", "#eef0f4"] },
];

/** 橱窗版 / 价目单版的配色（ShowcaseShop.tsx 用它们；借用的商城页面在 theme.css 里有同样颜色的 show-* / menu-* 块）。
 *  --bg 页面底 --card 卡片 --ink 字 --muted 灰字 --line 线 --soft 浅底 --accent 主按钮 --accent-ink 按钮上的字 --hot 提醒色 --ok 有货 */
export const SHOWCASE_PALETTES: Record<string, Record<string, string>> = {
  "show-white": { "--bg": "#f4f5f7", "--card": "#ffffff", "--ink": "#14161b", "--muted": "#6a7180", "--line": "#e6e8ec", "--soft": "#eef0f3", "--accent": "#14161b", "--accent-ink": "#ffffff", "--hot": "#f0502a", "--ok": "#14996b" },
  "show-black": { "--bg": "#0d0e11", "--card": "#17191e", "--ink": "#f1f2f4", "--muted": "#9097a3", "--line": "#252830", "--soft": "#1e2127", "--accent": "#f1f2f4", "--accent-ink": "#0d0e11", "--hot": "#ff6a3d", "--ok": "#3cc48e" },
  "show-color": { "--bg": "#f6f5f1", "--card": "#ffffff", "--ink": "#111111", "--muted": "#6e6e6a", "--line": "#e4e2dc", "--soft": "#eceae4", "--accent": "#111111", "--accent-ink": "#ffffff", "--hot": "#ff4d2e", "--ok": "#1e9e62" },
  "show-night": { "--bg": "#0b0b0c", "--card": "#161618", "--ink": "#f5f5f3", "--muted": "#96968f", "--line": "#26262a", "--soft": "#1d1d20", "--accent": "#f5f5f3", "--accent-ink": "#0b0b0c", "--hot": "#ff6b4a", "--ok": "#45c98a" },
  "menu-paper": { "--bg": "#f3eee4", "--card": "#faf7f0", "--ink": "#1e1b16", "--muted": "#7c7366", "--line": "#d8cebd", "--soft": "#eae3d5", "--accent": "#b8321f", "--accent-ink": "#ffffff", "--hot": "#b8321f", "--ok": "#3f7d4e" },
  "menu-night": { "--bg": "#15130f", "--card": "#1d1a15", "--ink": "#efe8da", "--muted": "#a3998a", "--line": "#3a3429", "--soft": "#25211b", "--accent": "#e2583e", "--accent-ink": "#ffffff", "--hot": "#e2583e", "--ok": "#7dbb86" },
};
export type ShowcaseColourId = "show-white" | "show-black" | "show-color" | "show-night" | "menu-paper" | "menu-night";
/** look = how the cards are drawn: porcelain (白瓷 / 黑瓷), tag (彩签), menu (价目单) */
export interface ShowcaseColourMeta { id: ShowcaseColourId; name: string; desc: string; swatches: string[]; look: "porcelain" | "tag" | "menu"; dark: boolean }
export const SHOWCASE_COLOURS: ShowcaseColourMeta[] = [
  { id: "show-white", name: "白瓷", desc: "白底大卡片 · 黑色按钮", swatches: ["#f4f5f7", "#ffffff", "#14161b", "#f0502a"], look: "porcelain", dark: false },
  { id: "show-black", name: "黑瓷", desc: "深色底 · 白瓷的暗色版", swatches: ["#0d0e11", "#17191e", "#f1f2f4", "#ff6a3d"], look: "porcelain", dark: true },
  { id: "show-color", name: "彩签", desc: "每个商品一整块彩色卡片", swatches: ["#f6f5f1", "#10a37f", "#3d7bf2", "#ff4d2e"], look: "tag", dark: false },
  { id: "show-night", name: "彩签·夜", desc: "黑底 · 彩签的暗色版", swatches: ["#0b0b0c", "#10a37f", "#3d7bf2", "#ff6b4a"], look: "tag", dark: true },
  { id: "menu-paper", name: "米黄纸", desc: "米黄纸张 · 红色印章", swatches: ["#f3eee4", "#faf7f0", "#b8321f", "#1e1b16"], look: "menu", dark: false },
  { id: "menu-night", name: "夜读", desc: "深色底 · 米黄纸的暗色版", swatches: ["#15130f", "#1d1a15", "#e2583e", "#efe8da"], look: "menu", dark: true },
];
export const showcaseColour = (template: string | null | undefined): ShowcaseColourMeta | null => SHOWCASE_COLOURS.find((c) => c.id === (template ?? "").trim()) ?? null;

/** a product's colour and two letters (no picture of its own): a hex accent if the owner ever sets one, else a colour for the
 *  names shops sell most, else one from a fixed list by the name, so the same product always gets the same colour */
const MARK_COLOURS: [RegExp, string][] = [
  [/chatgpt|openai|\bgpt/i, "#10a37f"], [/claude|anthropic/i, "#c96a48"], [/gemini|google/i, "#3d7bf2"], [/grok|\bx\b|twitter/i, "#24262b"],
  [/netflix|youtube/i, "#d7262e"], [/spotify/i, "#1c9e4f"], [/midjourney/i, "#6a55e8"], [/perplexity/i, "#1f7f8c"], [/telegram/i, "#2a9fd8"],
  [/cursor|notion|apple|github/i, "#2b2d33"], [/disney/i, "#1d3c8f"], [/suno|muse/i, "#d9467a"],
];
const MARK_FALLBACK = ["#3d7bf2", "#10a37f", "#c96a48", "#6a55e8", "#d7262e", "#1f7f8c", "#d98a1c", "#d9467a", "#2b2d33"];
export function productMark(name: string, accent = ""): { colour: string; letters: string } {
  const colour = /^#[0-9a-f]{6}$/i.test(accent.trim()) ? accent.trim()
    : MARK_COLOURS.find(([re]) => re.test(name))?.[1] ?? MARK_FALLBACK[[...name].reduce((a, ch) => (a * 31 + ch.codePointAt(0)!) >>> 0, 7) % MARK_FALLBACK.length]!;
  const acronym = name.match(/[A-Z]{2,4}(?![a-z])/)?.[0];
  const word = name.match(/[A-Za-z][A-Za-z0-9]*/)?.[0];
  const letters = acronym ?? (word ? word[0]!.toUpperCase() + (word[1] ?? "").toLowerCase() : [...name.trim()][0] ?? "?");
  return { colour, letters };
}
/** white or black words on a coloured card */
export const inkOn = (hex: string): string => {
  const n = parseInt(hex.slice(1), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 170 ? "#111111" : "#ffffff";
};

/** 单页版的小样：顶栏、商品切换、商品卡、规格、底部付款条 */
export function LiteMiniPreview({ template, storeName }: { template: string; storeName?: string }) {
  const v = LITE_PALETTES[template] ?? LITE_PALETTES["lite-blue"]!;
  return (
    <div className="overflow-hidden rounded-[16px] border" style={{ background: v["--bg"], color: v["--ink"], borderColor: v["--line"] }} aria-hidden>
      <div className="flex items-center justify-between gap-2 px-3 pt-3">
        <span className="flex min-w-0 items-center gap-1.5"><span className="h-3.5 w-3.5 flex-none rounded-full" style={{ background: v["--ink"] }} /><span className="truncate text-[11px] font-black">{storeName?.trim() || "我的店铺"}</span></span>
        <span className="flex-none rounded-full px-1.5 py-0.5 text-[8px] font-bold" style={{ background: v["--ink"], color: v["--bg"] }}>查询订单</span>
      </div>
      <div className="mx-3 mt-2 flex gap-1 rounded-[8px] p-0.5" style={{ background: v["--soft"] }}>
        <span className="flex-1 rounded-[6px] py-0.5 text-center text-[8px] font-bold" style={{ background: v["--card"] }}>商品 A</span>
        <span className="flex-1 py-0.5 text-center text-[8px] font-bold" style={{ color: v["--muted"] }}>商品 B</span>
      </div>
      <div className="mx-3 mt-2 space-y-1">
        {["1 个月", "3 个月"].map((n, i) => (
          <div key={n} className="flex items-center justify-between rounded-[8px] px-2 py-1" style={{ background: v["--card"], border: `1px solid ${i === 0 ? v["--accent"] : v["--line"]}` }}>
            <span className="text-[9px] font-bold">{n}</span><span className="text-[9px] font-black" style={{ color: i === 0 ? v["--accent"] : v["--ink"] }}>{i === 0 ? "¥115" : "¥329"}</span>
          </div>
        ))}
      </div>
      <div className="mt-2.5 flex items-center justify-between gap-2 px-3 py-2" style={{ background: v["--card"], borderTop: `1px solid ${v["--line"]}` }}>
        <span className="text-[11px] font-black">¥115</span>
        <span className="rounded-[7px] px-2.5 py-1 text-[9px] font-black" style={{ background: v["--accent"], color: v["--accent-ink"] }}>去支付</span>
      </div>
    </div>
  );
}

/** 商城版的小样：标题、搜索、两列商品卡、底部导航（用商城配色自己的变量） */
export function MallMiniPreview({ themeId, storeName }: { themeId: ThemeId; storeName?: string }) {
  return (
    <div className="xp-theme-scope overflow-hidden rounded-[16px] border" data-theme={themeId} style={{ borderColor: "var(--xp-border)", background: "var(--xp-bg, #050506)", color: "var(--xp-text, #fff)" }} aria-hidden>
      <div className="px-3 pt-3">
        <span className="block truncate text-[8px] font-bold" style={{ color: "var(--xp-dim)" }}>{storeName?.trim() || "我的店铺"}</span>
        <span className="font-display block text-[14px] font-black leading-tight">购物</span>
        <div className="mt-1.5 h-3.5 rounded-full" style={{ background: "var(--xp-surface-2)", border: "1px solid var(--xp-border)" }} />
      </div>
      <div className="mx-3 mt-2 grid grid-cols-2 gap-1.5">
        {["¥115", "¥139", "¥59", "¥329"].map((p) => (
          <div key={p} className="rounded-[8px] p-1.5" style={{ background: "var(--xp-matte-bg, var(--xp-surface))", border: "1px solid var(--xp-border)" }}>
            <div className="h-3 w-3 rounded-[4px]" style={{ background: "var(--xp-surface-3)" }} />
            <div className="mt-1 h-1 w-3/4 rounded-full" style={{ background: "var(--xp-text)", opacity: 0.7 }} />
            <span className="mt-1 block text-[8.5px] font-black" style={{ color: "var(--xp-gold)" }}>{p}</span>
          </div>
        ))}
      </div>
      <div className="mx-2 mb-2 mt-2 flex items-center justify-around rounded-[10px] py-1" style={{ background: "var(--xp-nav-bg)", border: "1px solid var(--xp-border)" }}>
        {[0, 1, 2, 3].map((i) => <span key={i} className="h-1.5 w-1.5 rounded-full" style={{ background: i === 0 ? "var(--xp-accent-active)" : "var(--xp-dim)" }} />)}
      </div>
    </div>
  );
}

/** 橱窗版 / 价目单版的小样（后台 › 外观）：店名、搜索、四张商品卡（橱窗版）或两行价目（价目单版），用这套配色自己的颜色 */
export function ShowcaseMiniPreview({ template, storeName }: { template: string; storeName?: string }) {
  const meta = showcaseColour(template) ?? SHOWCASE_COLOURS[0]!;
  const v = SHOWCASE_PALETTES[meta.id]!;
  const name = storeName?.trim() || "我的店铺";
  const items: [string, string, string][] = [["GPT", "#10a37f", "¥118"], ["Cl", "#c96a48", "¥135"], ["Ge", "#3d7bf2", "¥89"], ["Gr", "#24262b", "¥99"]];
  if (meta.look === "menu") {
    return (
      <div className="overflow-hidden rounded-[16px] border px-3 pb-3 pt-2.5" style={{ background: v["--bg"], color: v["--ink"], borderColor: v["--line"] }} aria-hidden>
        <p className="text-center text-[7px] tracking-[0.3em]" style={{ color: v["--muted"] }}>今 日 价 目</p>
        <p className="truncate text-center text-[14px] font-black tracking-[0.06em]">{name}</p>
        <div className="mt-1 h-[5px]" style={{ borderTop: `2px double ${v["--ink"]}`, borderBottom: `1px solid ${v["--ink"]}` }} />
        {items.slice(0, 2).map(([l, c, p]) => (
          <div key={l} className="mt-2 border-b border-dashed pb-1.5" style={{ borderColor: v["--line"] }}>
            <div className="flex items-center gap-1.5"><span className="grid h-3.5 w-3.5 place-items-center rounded-[3px] text-[6px] font-black text-white" style={{ background: c }}>{l}</span><span className="h-1.5 w-12 rounded-full" style={{ background: v["--ink"], opacity: 0.75 }} /></div>
            <div className="ml-5 mt-1 flex items-center gap-1 text-[8px]"><span>1 个月</span><span className="flex-1 border-b-2 border-dotted" style={{ borderColor: v["--line"] }} /><span className="font-black" style={{ fontFamily: "Georgia, serif" }}>{p}</span><span className="text-[7px] font-bold" style={{ color: v["--hot"] }}>买</span></div>
          </div>
        ))}
      </div>
    );
  }
  const tag = meta.look === "tag";
  return (
    <div className="overflow-hidden rounded-[16px] border p-3" style={{ background: v["--bg"], color: v["--ink"], borderColor: v["--line"] }} aria-hidden>
      <div className="flex items-center gap-1.5">
        <span className={`h-3.5 w-3.5 flex-none ${tag ? "rounded-full" : "rounded-[4px]"}`} style={{ background: tag ? v["--hot"] : v["--ink"] }} />
        <span className="truncate text-[11px] font-black">{name}</span>
      </div>
      <div className="mt-1.5 h-3 rounded-full" style={{ background: tag ? v["--card"] : v["--soft"], border: tag ? `1px solid ${v["--ink"]}` : "none" }} />
      <div className="mt-2 grid grid-cols-2 gap-1.5">
        {items.map(([l, c, p]) => tag ? (
          <div key={l} className="relative overflow-hidden rounded-[8px] p-1.5" style={{ background: c, color: "#fff" }}>
            <div className="h-1 w-3/4 rounded-full bg-white/80" />
            <div className="mt-2 flex items-center justify-between rounded-[5px] px-1 py-0.5" style={{ background: v["--card"], color: v["--ink"] }}><span className="text-[8px] font-black">{p}</span><span className="h-2 w-2 rounded-full" style={{ background: v["--ink"] }} /></div>
          </div>
        ) : (
          <div key={l} className="overflow-hidden rounded-[8px]" style={{ background: v["--card"], border: `1px solid ${v["--line"]}` }}>
            <div className="grid h-5 place-items-center" style={{ background: `color-mix(in srgb, ${c} 12%, ${v["--card"]})` }}><span className="grid h-3 w-3 place-items-center rounded-[3px] text-[5px] font-black text-white" style={{ background: c }}>{l}</span></div>
            <div className="px-1.5 pb-1 pt-0.5"><div className="h-1 w-3/4 rounded-full" style={{ background: v["--ink"], opacity: 0.7 }} /><span className="block text-[8px] font-black">{p}</span></div>
          </div>
        ))}
      </div>
    </div>
  );
}

// 主题迷你预览：用主题自己的变量画一台小店面（导航点 / 商品卡 / 价格 / 主按钮），
// 在管理后台主站主题切换器和合作后台品牌设置的主题切换器中共用，点选即预览。
export function ThemeMiniPreview({ themeId, storeName }: { themeId: ThemeId; storeName?: string }) {
  return (
    <div className="xp-theme-scope overflow-hidden rounded-[16px] border p-3" data-theme={themeId} style={{ borderColor: "var(--xp-border)", background: "var(--xp-bg, #050506)", color: "var(--xp-text, #fff)", boxShadow: "var(--xp-card-shadow)" }} aria-hidden>
      <div className="flex items-center justify-between gap-2">
        <span className="font-display truncate text-[12px] font-black">{storeName?.trim() || "我的店铺"}</span>
        <span className="h-2 w-2 flex-none rounded-full" style={{ background: "var(--xp-accent-active)" }} />
      </div>
      <div className="mt-2.5 rounded-[12px] border p-2.5" style={{ background: "var(--xp-surface)", borderColor: "var(--xp-border)" }}>
        <div className="h-6 w-6 rounded-[8px]" style={{ background: "var(--xp-surface-3)" }} />
        <div className="mt-2 h-2 w-3/4 rounded-full" style={{ background: "var(--xp-text)", opacity: 0.85 }} />
        <div className="mt-1.5 h-2 w-1/2 rounded-full" style={{ background: "var(--xp-dim)", opacity: 0.7 }} />
        <div className="mt-2.5 flex items-center justify-between border-t pt-2" style={{ borderColor: "var(--xp-border)" }}>
          <span className="font-display text-[13px] font-black" style={{ color: "var(--xp-gold)" }}>¥115</span>
          <span className="rounded-full px-2 py-0.5 text-[9px] font-black" style={{ background: "var(--xp-tint-gold-bg)", color: "var(--xp-tint-gold-text)" }}>有货</span>
        </div>
      </div>
      <div className="mt-2.5 flex items-center gap-2">
        <span className="flex-1 rounded-full py-1.5 text-center text-[10px] font-black" style={{ background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", border: "1.5px solid var(--xp-btn-border)" }}>去购买</span>
        <span className="flex gap-1">{["var(--xp-gold)", "var(--xp-blue)", "var(--xp-surface-3)"].map((c) => (<span key={c} className="h-3.5 w-3.5 rounded-full border" style={{ background: c, borderColor: "var(--xp-border)" }} />))}</span>
      </div>
    </div>
  );
}

export function ThemeOptionButton({ meta, selected, onSelect, storeName, locked }: { meta: ThemeMeta; selected: boolean; onSelect: () => void; storeName?: string; /** 功能挂件: this shop does not have this theme */ locked?: boolean }) {
  return (
    <button type="button" aria-pressed={selected} aria-label={`主题 ${meta.name}：${meta.desc}${locked ? "（升级后可用）" : ""}`} onClick={onSelect} className={`jelly-press w-full rounded-[20px] border-2 p-2 text-left${locked ? " opacity-55" : ""}`} style={selected ? { borderColor: "var(--xp-gold, #c9a227)", background: "var(--xp-selected-bg, rgba(201,162,39,0.12))", boxShadow: "0 6px 16px rgba(0,0,0,0.18)" } : { borderColor: "var(--xp-border, rgba(255,255,255,0.14))", background: "var(--xp-surface, rgba(255,255,255,0.04))", color: "var(--xp-text, inherit)" }}>
      <ThemeMiniPreview themeId={meta.id} storeName={storeName} />
      <span className="mt-2 flex items-center justify-between gap-2 px-1 pb-1">
        <span className="min-w-0">
          <span className="font-display block truncate text-[13.5px] font-black">{meta.name}</span>
          <span className="block truncate text-[11px] font-semibold" style={{ color: "var(--xp-dim, rgba(255,255,255,0.55))" }}>{meta.desc}</span>
        </span>
        <span className="flex flex-none gap-1">{meta.swatches.map((c) => (<span key={c} className="h-3.5 w-3.5 rounded-full border border-black/15" style={{ background: c }} />))}</span>
      </span>
      {selected ? <span className="mx-1 mb-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-black" style={{ background: "var(--xp-gold, #c9a227)", color: "var(--xp-on-accent, #000)" }}>使用中</span> : null}
      {locked && !selected ? <span className="mx-1 mb-1 inline-block rounded-full border border-white/20 px-2 py-0.5 text-[10px] font-black">升级后可用</span> : null}
    </button>
  );
}
