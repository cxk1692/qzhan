// 安卓用 Chrome 打开小店，弹出「安装应用」直接点安装；没弹就点右上角菜单，选「添加到主屏幕」」). docs/refactor/home-screen-2026-12-01.md.
//
// A hosted shop has been its own home-screen app since B 端清单第 2d 步 (server.ts shopManifest: its name, its logo, its colour). What
// this adds:
//   - the phone icon. Chrome only offers 「安装应用」 when the manifest names a 192 px and a 512 px icon, and an owner's logo is a link of
//     unknown size. The owner's browser makes the three PNGs (180 for iPhones, 192, 512) from the logo or a picture the owner picks
//     (web/src/admin/HomeScreenCard.tsx: a canvas, no image library here), and this file checks and keeps them in <public>/logos (kept
//     across releases and in the backup like every upload there). Without them: the logo as it is (as before), or our own icons.
//   - the tip in the shop and its guide (web/src/HomeScreen.tsx), shown while the widget home_screen is on and the owner has not
//     turned 「店里提示」 off (home_screen_tip).
// No service worker: Chrome has not needed one to install since version 108, and a cache in front of a shop that changes prices and
// takes payments would only show customers old pages.
import { statSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { audit, checkScope } from "../actions";
import { settingRaw, sq } from "../core/db";
import { isHostedShop } from "../core/hosted";
import { sniffImage, stripImageMetadata } from "../image_clean";
import { defineAction, z, type Ctx } from "../space-sdk";
import { saveUpload } from "./restored_admin";

/** the three icons the owner's browser makes: an iPhone's (apple-touch-icon) and the two Chrome asks for */
export const HOME_ICON_SIZES = [180, 192, 512] as const;
const MAX_ICON_BYTES = 600 * 1024;
const STAMP_RE = /^\d{10,16}$/;
/** our own icons (web/public/assets, the default logo on a dark square) for a shop without a logo */
export const DEFAULT_HOME_ICONS = { 180: "/assets/home-icon-180.png", 192: "/assets/home-icon-192.png", 512: "/assets/home-icon-512.png" } as const;

export const homeIconPath = (stamp: string, size: number) => `/logos/home-${stamp}-${size}.png`;

/** A PNG's width and height (its IHDR block), or null when it is not a PNG. */
export function pngSize(b: Uint8Array): { w: number; h: number } | null {
  if (sniffImage(b) !== "png" || b.length < 24) return null;
  if (String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!) !== "IHDR") return null;
  const u32 = (i: number) => ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!;
  return { w: u32(16), h: u32(20) };
}

type Icon = { src: string; sizes: string; type?: string; purpose: string };
export type HomeIcons = { kind: "own" | "logo" | "default"; apple: string; icons: Icon[] };

const logoOf = (ctx: Ctx) => { try { return settingRaw(ctx, "site_logo_url", "").trim(); } catch { return ""; } };
const read = (ctx: Ctx, k: string) => { try { return settingRaw(ctx, k, "").trim(); } catch { return ""; } };

/** The icons a phone gets. The owner's own (from a picture, or from the logo the shop still has), else the logo as it is (its size is not
 *  known, so it is named as 「any」), else ours. publicDir: where /logos/ lives, so a missing file never ends up in the manifest. */
export function homeIcons(ctx: Ctx, publicDir: string): HomeIcons {
  const logo = logoOf(ctx);
  const okLogo = /^(https:\/\/|\/)[^\s"<>]+$/.test(logo) ? logo : "";
  const stamp = read(ctx, "home_icon_stamp");
  const from = read(ctx, "home_icon_from");
  const own = STAMP_RE.test(stamp) && (from === "upload" || (!!okLogo && from === okLogo)) && HOME_ICON_SIZES.every((n) => {
    try { return statSync(join(publicDir, homeIconPath(stamp, n))).isFile(); } catch { return false; }
  });
  if (own) return { kind: "own", apple: homeIconPath(stamp, 180), icons: [192, 512].map((n) => ({ src: homeIconPath(stamp, n), sizes: `${n}x${n}`, type: "image/png", purpose: "any" })) };
  if (okLogo) {
    const type = /\.png(\?|$)/i.test(okLogo) ? "image/png" : /\.jpe?g(\?|$)/i.test(okLogo) ? "image/jpeg" : /\.webp(\?|$)/i.test(okLogo) ? "image/webp" : undefined;
    return { kind: "logo", apple: okLogo, icons: [{ src: okLogo, sizes: "any", ...(type ? { type } : {}), purpose: "any" }] };
  }
  return { kind: "default", apple: DEFAULT_HOME_ICONS[180], icons: [192, 512].map((n) => ({ src: DEFAULT_HOME_ICONS[n as 192 | 512], sizes: `${n}x${n}`, type: "image/png", purpose: "any" })) };
}

function publicDir(): string {
  return process.env.SA_PUBLIC_DIR ?? join(import.meta.dir, "..", "public");
}
function setSetting(ctx: Ctx, key: string, value: string) {
  sq(ctx).query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}
/** the files of an older set (best effort: a file left behind is only a few kilobytes) */
async function dropIcons(stamp: string) {
  if (!STAMP_RE.test(stamp)) return;
  for (const n of HOME_ICON_SIZES) await unlink(join(publicDir(), homeIconPath(stamp, n))).catch(() => undefined);
}
/** one icon from the owner's browser: a real PNG of exactly n × n, metadata removed; or why not */
function checkIcon(b64: string, n: number): { ok: true; buf: Uint8Array } | { ok: false; reason: string } {
  const clean64 = b64.replace(/^data:image\/png;base64,/, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean64)) return { ok: false, reason: "bad_data: 图标数据不对，请重新选一张图" };
  const buf = new Uint8Array(Buffer.from(clean64, "base64"));
  if (buf.length === 0 || buf.length > MAX_ICON_BYTES) return { ok: false, reason: "too_big: 图标太大了，换一张简单点的图试试" };
  const size = pngSize(buf);
  if (!size || size.w !== n || size.h !== n) return { ok: false, reason: `bad_size: 图标要是 ${n}×${n} 的 PNG` };
  const clean = stripImageMetadata("png", buf);
  if (!clean) return { ok: false, reason: "broken_image: 图标文件坏了，请重新选一张图" };
  return { ok: true, buf: clean };
}

const b64Icon = z.string().min(1).max(Math.ceil(MAX_ICON_BYTES / 3) * 4 + 40);
const out = z.object({ ok: z.boolean(), reason: z.string(), stamp: z.string() });

export const HomeScreenActions = {
  /** 后台 › 外观 › 手机主屏幕: keep the phone icons the owner's browser made (from the shop's logo, or a picture the owner picked). */
  adminSaveHomeIcons: defineAction({
    request: z.object({ apiKey: z.string().optional(), from: z.enum(["logo", "upload"]), s180: b64Icon, s192: b64Icon, s512: b64Icon }),
    response: out,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminSaveHomeIcons", "setting:home_icon");
      if (!auth.ok) return { ok: false, reason: auth.reason, stamp: "" };
      if (!isHostedShop()) return { ok: false, reason: "not_hosted: 只有在 Q站 开的店有手机桌面图标", stamp: "" };
      const logo = logoOf(ctx);
      if (args.from === "logo" && !logo) return { ok: false, reason: "no_logo: 店铺还没有 Logo，先在「店铺资料」填 Logo，或者选一张图", stamp: "" };
      const bufs: Uint8Array[] = [];
      for (const [n, b64] of [[180, args.s180], [192, args.s192], [512, args.s512]] as const) {
        const r = checkIcon(b64, n);
        if (!r.ok) return { ok: false, reason: r.reason, stamp: "" };
        bufs.push(r.buf);
      }
      const before = { stamp: read(ctx, "home_icon_stamp"), from: read(ctx, "home_icon_from") };
      let stamp = String(Date.now());
      if (STAMP_RE.test(before.stamp) && Number(before.stamp) >= Number(stamp)) stamp = String(Number(before.stamp) + 1);
      try {
        for (const [i, n] of HOME_ICON_SIZES.entries()) await saveUpload("logos", homeIconPath(stamp, n).slice("/logos/".length), Buffer.from(bufs[i]!));
      } catch {
        await dropIcons(stamp);
        return { ok: false, reason: "write_failed: 图标没存上，请稍后再试", stamp: "" };
      }
      const from = args.from === "logo" ? logo : "upload";
      setSetting(ctx, "home_icon_stamp", stamp);
      setSetting(ctx, "home_icon_from", from);
      if (before.stamp !== stamp) await dropIcons(before.stamp);
      await audit(ctx, auth.caller.operatorType, "shop.home_icon_saved", "setting:home_icon", { from: args.from, bytes: bufs.reduce((a, b) => a + b.length, 0) }, {
        operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before, after: { stamp, from },
      });
      return { ok: true, reason: "saved", stamp };
    },
  }),

  /** back to the automatic icon (the logo as it is, or ours). Open whatever the plan: it only removes. */
  adminResetHomeIcons: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: out,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminResetHomeIcons", "setting:home_icon");
      if (!auth.ok) return { ok: false, reason: auth.reason, stamp: "" };
      const before = { stamp: read(ctx, "home_icon_stamp"), from: read(ctx, "home_icon_from") };
      if (!before.stamp && !before.from) return { ok: true, reason: "nothing", stamp: "" };
      sq(ctx).query("DELETE FROM settings WHERE key IN ('home_icon_stamp', 'home_icon_from')").run();
      await dropIcons(before.stamp);
      await audit(ctx, auth.caller.operatorType, "shop.home_icon_reset", "setting:home_icon", {}, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before });
      return { ok: true, reason: "reset", stamp: "" };
    },
  }),
};
