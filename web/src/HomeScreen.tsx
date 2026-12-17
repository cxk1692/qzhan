// 弹出「安装应用」直接点安装；没弹就点右上角菜单，选「添加到主屏幕」」). docs/refactor/home-screen-2026-12-01.md.
//
// The shop is already its own home-screen app (server.ts shopManifest, modules/home_screen.ts icons). This is what the customer sees:
//   HomeScreenTip   a small strip near the top on a phone: 「把本店放到手机桌面」 → the steps; × hides it for 30 days
//   HomeScreenLink  the same steps from the footer, any time
//   the guide       the steps for this phone (iPhone Safari / Android Chrome), a note for the WeChat / QQ browser (no 添加 there), both
//                   sets on a computer; on Android Chrome, once Chrome says the shop can be installed, one 「安装到手机」 button.
// Shown only in a hosted shop whose plan has the widget home_screen (getStorefront shop_off) and whose owner has not turned
// 「店里提示」 off (home_screen_tip = 0); never inside the installed app itself, never on a partner's (合作伙伴) shop page.
import { useEffect, useState } from "react";
import { isHostedShop, siteName } from "./brand";

type Lang = "zh" | "en";
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice?: Promise<{ outcome: string }> };

const HIDE_KEY = "hs_tip_hide_until";
const DAY = 86_400_000;

// describes; the guide's button uses the same event when the customer taps it later.
let installEvent: InstallEvent | null = null;
const listeners = new Set<() => void>();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => { installEvent = e as InstallEvent; listeners.forEach((f) => f()); });
  window.addEventListener("appinstalled", () => { installEvent = null; try { localStorage.setItem(HIDE_KEY, String(Date.now() + 365 * DAY)); } catch { /* private mode */ } listeners.forEach((f) => f()); });
}

/** the shop has the tip: a hosted shop, the plan has it, the owner has not turned it off */
export function homeScreenOn(settings: Record<string, string>): boolean {
  if (!isHostedShop()) return false;
  if ((settings["shop_off"] ?? "").split(",").includes("home_screen")) return false;
  return (settings["home_screen_tip"] ?? "1") !== "0";
}
/** opened from the home-screen icon (no browser bar): nothing to add */
export function runningAsApp(): boolean {
  try { return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true; } catch { return false; }
}

export type Phone = { os: "ios" | "android" | "other"; inApp: string; iosNotSafari: boolean };
/** which phone and browser, from the user agent (only to pick the right steps) */
export function whichPhone(ua = navigator.userAgent, touchMac = false): Phone {
  const ios = /iPhone|iPad|iPod/i.test(ua) || touchMac;
  const android = /Android/i.test(ua);
  const inApp = /MicroMessenger/i.test(ua) ? "微信" : /\bQQ\//i.test(ua) ? "QQ" : /Weibo/i.test(ua) ? "微博" : /AlipayClient/i.test(ua) ? "支付宝"
    : /DingTalk/i.test(ua) ? "钉钉" : /aweme|BytedanceWebview|musical_ly/i.test(ua) ? "抖音" : /\bLine\//i.test(ua) ? "LINE" : /FBAN|FBAV|Instagram/i.test(ua) ? "Facebook" : "";
  return { os: ios ? "ios" : android ? "android" : "other", inApp, iosNotSafari: ios && !inApp && /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//i.test(ua) };
}
const touchMac = () => { try { return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1; } catch { return false; } };

const W = {
  zh: {
    tip: (n: string) => `把「${n}」放到手机桌面，下次点一下就打开`, how: "怎么放", hide: "不再提示", link: "添加到手机桌面",
    title: "添加到手机桌面", sub: "像 App 一样，点一下就打开本店，不用再找网址", install: "安装到手机", installing: "请在弹出的窗口里点「安装」",
    iphone: "iPhone", android: "安卓手机",
    ios: ["用 Safari 打开本店", "点屏幕底部的分享按钮", "往下滑，选「添加到主屏幕」", "点右上角「添加」"],
    and: ["用 Chrome 打开本店", "弹出「安装应用」，直接点「安装」", "没弹出来：点右上角 ⋮ 菜单，选「添加到主屏幕」（有的手机写「安装应用」），再点「添加」"],
    inApp: (a: string) => `你现在是在${a}里打开的，${a}里不能添加。先点右上角「···」，选「在浏览器打开」（iPhone 选「在 Safari 中打开」），再按下面做。`,
    iosOther: "iPhone 上请用 Safari 打开本店（把网址复制到 Safari），再按下面做。",
    desk: "用手机打开本店，再按下面的步骤做：", copy: "复制本店网址", copied: "已复制", close: "知道了",
  },
  en: {
    tip: (n: string) => `Add ${n} to your home screen and open it with one tap`, how: "How", hide: "Hide", link: "Add to home screen",
    title: "Add to home screen", sub: "Open this shop like an app, with one tap", install: "Install on this phone", installing: "Tap “Install” in the window that opens",
    iphone: "iPhone", android: "Android",
    ios: ["Open this shop in Safari", "Tap the Share button at the bottom", "Scroll down and choose “Add to Home Screen”", "Tap “Add” at the top right"],
    and: ["Open this shop in Chrome", "When “Install app” pops up, tap “Install”", "If nothing pops up: tap the ⋮ menu at the top right, choose “Add to Home screen” (or “Install app”), then “Add”"],
    inApp: (a: string) => `You opened this page inside ${a}, which cannot add it. Tap “···” at the top right, choose “Open in browser” (“Open in Safari” on iPhone), then follow the steps below.`,
    iosOther: "On iPhone, open this shop in Safari (copy the address into Safari), then follow the steps below.",
    desk: "Open this shop on your phone, then:", copy: "Copy the shop address", copied: "Copied", close: "Got it",
  },
} as const;

/** iOS's share button: a box with an arrow going up */
function ShareGlyph() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" width="16" height="16" className="inline-block align-[-3px]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3v12" /><path d="M8 7l4-4 4 4" /><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" />
    </svg>
  );
}

function Steps({ title, steps, share }: { title?: string; steps: readonly string[]; share?: boolean }) {
  return (
    <div className="mt-3">
      {title ? <p className="text-[13px] font-black">{title}</p> : null}
      <ol className="mt-1.5 space-y-2">
        {steps.map((s, i) => (
          <li key={i} className="flex gap-2.5 text-[13.5px] leading-snug">
            <span aria-hidden className="mt-px flex h-5 w-5 flex-none items-center justify-center rounded-full bg-[#111] text-[11px] font-black text-white">{i + 1}</span>
            <span>{s}{share && i === 1 ? <> <ShareGlyph /></> : null}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** the steps, for this phone */
export function HomeScreenGuide({ onClose, lang = "zh", phone }: { onClose: () => void; lang?: Lang; phone?: Phone }) {
  const w = W[lang];
  const p = phone ?? whichPhone(navigator.userAgent, touchMac());
  const [, redraw] = useState(0);
  const [copied, setCopied] = useState(false);
  const [asked, setAsked] = useState(false);
  useEffect(() => { const f = () => redraw((x) => x + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const icon = document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href") || "./assets/home-icon-180.png";
  const url = window.location.origin + "/";
  const copy = () => { void navigator.clipboard?.writeText(url).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }).catch(() => undefined); };
  const install = async () => {
    const e = installEvent;
    if (!e) return;
    setAsked(true);
    try { await e.prompt(); const r = await e.userChoice; if (r?.outcome === "accepted") onClose(); } catch { /* used already: the steps below still work */ }
    installEvent = null;
  };
  const canInstall = !!installEvent && p.os !== "ios" && !p.inApp;
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center" style={{ background: "rgba(0,0,0,.5)" }} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={w.title} onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-[480px] overflow-y-auto rounded-t-[22px] bg-white px-5 pb-[max(env(safe-area-inset-bottom),18px)] pt-5 text-[#111] shadow-2xl sm:rounded-[22px]">
        <div className="flex items-center gap-3">
          <img src={icon} alt="" className="h-14 w-14 flex-none rounded-[14px] object-cover shadow" />
          <div className="min-w-0">
            <p className="text-[17px] font-black leading-tight">{w.title}</p>
            <p className="mt-0.5 text-[12.5px] text-[#555]">{siteName()} · {w.sub}</p>
          </div>
        </div>
        {canInstall ? (
          <div className="mt-4">
            <button type="button" onClick={() => void install()} className="w-full rounded-[14px] bg-[#111] px-4 py-3 text-[15px] font-black text-white">{w.install}</button>
            {asked ? <p className="mt-1.5 text-center text-[12px] text-[#555]">{w.installing}</p> : null}
          </div>
        ) : null}
        {p.inApp ? <p className="mt-4 rounded-[12px] bg-[#fff6db] px-3 py-2.5 text-[13px] font-semibold leading-snug text-[#6b4e00]">{w.inApp(p.inApp)}</p> : null}
        {p.iosNotSafari ? <p className="mt-4 rounded-[12px] bg-[#fff6db] px-3 py-2.5 text-[13px] font-semibold leading-snug text-[#6b4e00]">{w.iosOther}</p> : null}
        {p.os === "other" ? <p className="mt-4 text-[13px] font-semibold text-[#333]">{w.desk}</p> : null}
        {p.os !== "android" ? <Steps title={p.os === "other" ? w.iphone : undefined} steps={w.ios} share /> : null}
        {p.os !== "ios" ? <Steps title={p.os === "other" ? w.android : undefined} steps={w.and} /> : null}
        <div className="mt-5 flex gap-2">
          {p.inApp || p.iosNotSafari || p.os === "other" ? (
            <button type="button" onClick={copy} className="flex-1 rounded-[14px] border border-[#ddd] px-4 py-3 text-[14px] font-bold">{copied ? w.copied : w.copy}</button>
          ) : null}
          <button type="button" onClick={onClose} className="flex-1 rounded-[14px] bg-[#f1f1f1] px-4 py-3 text-[14px] font-bold">{w.close}</button>
        </div>
      </div>
    </div>
  );
}

const hiddenNow = () => { try { return Number(localStorage.getItem(HIDE_KEY) ?? "0") > Date.now(); } catch { return false; } };

/** the strip near the top of the shop, on a phone only */
export function HomeScreenTip({ settings, lang = "zh", className = "", style }: { settings: Record<string, string>; lang?: Lang; className?: string; style?: React.CSSProperties }) {
  const [hidden, setHidden] = useState(hiddenNow);
  const [open, setOpen] = useState(false);
  const phone = whichPhone(navigator.userAgent, touchMac());
  if (!homeScreenOn(settings) || runningAsApp() || phone.os === "other") return null;
  const w = W[lang];
  const hide = () => { try { localStorage.setItem(HIDE_KEY, String(Date.now() + 30 * DAY)); } catch { /* private mode */ } setHidden(true); };
  return (
    <>
      {hidden ? null : (
        <div className={`flex items-center gap-2 rounded-[14px] px-3 py-2 text-[12.5px] ${className}`} style={style} data-home-screen-tip="">
          <span aria-hidden className="text-[15px]">📲</span>
          <span className="min-w-0 flex-1 font-semibold leading-snug">{w.tip(siteName())}</span>
          <button type="button" onClick={() => setOpen(true)} className="flex-none rounded-full bg-[#111] px-3 py-1 text-[12px] font-black text-white">{w.how}</button>
          <button type="button" onClick={hide} aria-label={w.hide} className="flex-none px-1 text-[15px] leading-none opacity-60">×</button>
        </div>
      )}
      {open ? <HomeScreenGuide onClose={() => setOpen(false)} lang={lang} phone={phone} /> : null}
    </>
  );
}

/** 「添加到手机桌面」 in the footer: the steps any time (also after × on the strip) */
export function HomeScreenLink({ settings, lang = "zh", className = "underline" }: { settings: Record<string, string>; lang?: Lang; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!homeScreenOn(settings) || runningAsApp()) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className}>{W[lang].link}</button>
      {open ? <HomeScreenGuide onClose={() => setOpen(false)} lang={lang} /> : null}
    </>
  );
}
