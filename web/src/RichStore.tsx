// 商品富文本 + 横幅和公告 on the storefront (2026-10-25, phase5-rich-content.md).
// Everything here renders nothing unless its switch is on (getStorefront settings
// rich_content_enabled / banners_enabled); the server checks the same switches again.
// Style rules (前端改版方案): no extra glass layers, gold only where the page already uses it,
// no automatic motion with prefers-reduced-motion.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { tf, tz, type Lang } from "./i18n";
import { ProductRichContent } from "./rich";

export type StoreBanner = {
  id: number; slot: string; slotRef: number;
  imageDesktop: string; imageMobile: string; imageEnDesktop: string; imageEnMobile: string;
  textZh: string; textEn: string; subtextZh: string; subtextEn: string;
  linkType: string; linkValue: string;
};

export function useStoreBanners(enabled: boolean, agentRef: string) {
  const q = useQuery({
    queryKey: ["store-banners", agentRef],
    queryFn: () => api.getStoreBanners({ agentRef: agentRef || undefined }),
    enabled,
    staleTime: 60_000,
  });
  return enabled && q.data?.enabled ? (q.data.banners as StoreBanner[]) : [];
}

export function useProductRich(enabled: boolean, specId: number | null) {
  const q = useQuery({
    queryKey: ["product-rich", specId],
    queryFn: () => api.getProductRichContent({ specId: specId ?? 0 }),
    enabled: enabled && !!specId,
    staleTime: 60_000,
  });
  return enabled && q.data?.enabled ? q.data : null;
}

// ---- counting: one view / click per device per banner per day (the server dedupes too) ----
function deviceId(): string {
  try {
    let id = window.localStorage.getItem("sa-device-id") ?? "";
    if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) {
      id = `d-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
      window.localStorage.setItem("sa-device-id", id);
    }
    return id;
  } catch {
    return "d-no-storage-0000";
  }
}
export function track(id: number, kind: "view" | "click") {
  const day = new Date().toISOString().slice(0, 10);
  const key = `sa-bn-${kind}-${id}-${day}`;
  try {
    if (window.localStorage.getItem(key)) return;
    window.localStorage.setItem(key, "1");
  } catch { /* no storage: the server still counts once */ }
  void api.trackBanner({ id, kind, device: deviceId() }).catch(() => undefined);
}

const pick = (zh: string, en: string, lang: Lang) => (lang === "en" && en ? en : zh);
function bannerImage(b: StoreBanner, lang: Lang, desktop: boolean): string {
  const en = lang === "en";
  const order = desktop ? [en ? b.imageEnDesktop : "", b.imageDesktop, en ? b.imageEnMobile : "", b.imageMobile] : [en ? b.imageEnMobile : "", b.imageMobile, en ? b.imageEnDesktop : "", b.imageDesktop];
  return order.find((x) => !!x) ?? "";
}
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const m = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!m) return;
    const on = () => setReduced(m.matches);
    m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

/** A banner's target: external / page links are real links; the rest are handled by the shop. */
function BannerLink({ b, onOpen, className, style, label, children }: { b: StoreBanner; onOpen: (b: StoreBanner) => void; className: string; style?: CSSProperties; label: string; children: ReactNode }) {
  const click = () => track(b.id, "click");
  if (b.linkType === "external" && /^https:\/\//i.test(b.linkValue)) {
    return <a href={b.linkValue} target="_blank" rel="noopener noreferrer nofollow" onClick={click} aria-label={label} className={className} style={style}>{children}</a>;
  }
  if (b.linkType === "page" && (b.linkValue.startsWith("#/") || (b.linkValue.startsWith("/") && !b.linkValue.startsWith("//")))) {
    return <a href={b.linkValue} onClick={click} aria-label={label} className={className} style={style}>{children}</a>;
  }
  if (b.linkType === "none") return <div aria-label={label} className={className} style={style}>{children}</div>;
  return <button type="button" onClick={() => { click(); onOpen(b); }} aria-label={label} className={`${className} text-left`} style={style}>{children}</button>;
}

function Seen({ id, children }: { id: number; children: ReactNode }) {
  useEffect(() => { track(id, "view"); }, [id]);
  return <>{children}</>;
}

/** One slide: the uploaded picture, or (no picture) a dark card like the built-in GPT one. */
function Slide({ b, lang, desktop, onOpen }: { b: StoreBanner; lang: Lang; desktop: boolean; onOpen: (b: StoreBanner) => void }) {
  const img = bannerImage(b, lang, desktop);
  const title = pick(b.textZh, b.textEn, lang), sub = pick(b.subtextZh, b.subtextEn, lang);
  if (img) {
    return (
      <BannerLink b={b} onOpen={onOpen} label={title || tz("横幅")} className="jelly-press block w-full overflow-hidden rounded-[22px] border" style={{ borderColor: "var(--xp-border)" }}>
        <img src={img} alt={title} width={desktop ? 1600 : 800} height={desktop ? 500 : 400} loading="lazy" decoding="async" className="block h-auto w-full object-cover" style={{ aspectRatio: desktop ? "16 / 5" : "2 / 1" }} />
      </BannerLink>
    );
  }
  return (
    <BannerLink b={b} onOpen={onOpen} label={title} className="jelly-press xp-sheen flex w-full items-center gap-3 overflow-hidden rounded-[22px] border border-[rgba(227,199,102,0.35)] p-4 shadow-[0_10px_20px_rgba(0,0,0,0.22)]" style={{ background: "radial-gradient(220px 110px at 85% -10%, rgba(178,138,46,0.65), transparent 60%), linear-gradient(140deg, #000, #1a1a1a 55%, #3a2f12)", color: "#fff" }}>
      <span aria-hidden className="flex h-11 w-11 flex-none items-center justify-center rounded-[14px] border-2 border-[#d4af37] bg-[#d4af37] text-[20px] font-black text-black">✦</span>
      <span className="min-w-0 flex-1"><span className="font-display block text-[16px] font-black leading-tight">{title}</span>{sub ? <span className="mt-0.5 block text-[12px] font-semibold leading-snug text-white/80">{sub}</span> : null}</span>
      {b.linkType !== "none" ? <span className="flex-none text-[13px] font-black text-[#d4af37]">{tz("去看看 →")}</span> : null}
    </BannerLink>
  );
}

/** 首页轮播: at most 5, 5 seconds each, swipe on phones, no auto-advance with reduced motion. */
export function HomeCarousel({ banners, lang, desktop, onOpen }: { banners: StoreBanner[]; lang: Lang; desktop: boolean; onOpen: (b: StoreBanner) => void }) {
  const list = banners.slice(0, 5);
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const reduced = useReducedMotion();
  const touchX = useRef<number | null>(null);
  const n = list.length;
  useEffect(() => { if (i >= n) setI(0); }, [i, n]);
  useEffect(() => {
    if (n < 2 || reduced || paused) return;
    const t = window.setInterval(() => setI((x) => (x + 1) % n), 5000);
    return () => window.clearInterval(t);
  }, [n, reduced, paused]);
  if (n === 0) return null;
  const cur = list[Math.min(i, n - 1)]!;
  const go = (d: number) => setI((x) => (x + d + n) % n);
  return (
    <section aria-roledescription="carousel" aria-label={tz("横幅")} className="relative mt-4"
      onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}
      onTouchStart={(e) => { touchX.current = e.touches[0]?.clientX ?? null; setPaused(true); }}
      onTouchEnd={(e) => { const s = touchX.current; const x = e.changedTouches[0]?.clientX; touchX.current = null; setPaused(false); if (s != null && x != null && Math.abs(x - s) > 40) go(x < s ? 1 : -1); }}>
      <Seen key={cur.id} id={cur.id}><Slide b={cur} lang={lang} desktop={desktop} onOpen={onOpen} /></Seen>
      {n > 1 ? (
        <div className="mt-2 flex items-center justify-center gap-1.5">
          {desktop ? <button type="button" onClick={() => go(-1)} aria-label={tz("上一张")} className="jelly-press px-2 text-[13px] font-black" style={{ color: "var(--xp-dim)" }}>‹</button> : null}
          {list.map((b, k) => (
            <button key={b.id} type="button" onClick={() => setI(k)} aria-label={tf("第 {0} 张", k + 1)} aria-current={k === i} className="h-1.5 rounded-full" style={{ width: k === i ? 18 : 6, background: k === i ? "var(--xp-text)" : "var(--xp-border-strong)", transition: reduced ? "none" : "width .2s" }} />
          ))}
          {desktop ? <button type="button" onClick={() => go(1)} aria-label={tz("下一张")} className="jelly-press px-2 text-[13px] font-black" style={{ color: "var(--xp-dim)" }}>›</button> : null}
        </div>
      ) : null}
    </section>
  );
}

/** 公告条: one line. */
export function NoticeBar({ banner, lang, onOpen }: { banner: StoreBanner | undefined; lang: Lang; onOpen: (b: StoreBanner) => void }) {
  if (!banner) return null;
  const text = pick(banner.textZh, banner.textEn, lang);
  return (
    <Seen id={banner.id}>
      <BannerLink b={banner} onOpen={onOpen} label={`${tz("公告")}：${text}`} className="jelly-press mb-3 flex w-full items-center gap-2 rounded-full border px-3.5 py-2 text-[12.5px] font-bold" style={{ background: "var(--xp-surface)", borderColor: "var(--xp-border)", color: "var(--xp-text)" }}>
        <span aria-hidden className="flex-none" style={{ color: "var(--xp-dim)" }}>📣</span>
        <span className="min-w-0 flex-1 truncate">{text}</span>
        {banner.linkType !== "none" ? <span aria-hidden className="flex-none" style={{ color: "var(--xp-dim)" }}>→</span> : null}
      </BannerLink>
    </Seen>
  );
}

/** 分类页 / 商品页 top image (slotRef 0 = every category / every product). */
export function TopBanner({ banners, slot, refId, lang, desktop, onOpen }: { banners: StoreBanner[]; slot: "category_top" | "product_top"; refId: number; lang: Lang; desktop: boolean; onOpen: (b: StoreBanner) => void }) {
  const b = banners.find((x) => x.slot === slot && (x.slotRef === 0 || x.slotRef === refId));
  if (!b || !bannerImage(b, lang, desktop)) return null;
  return <div className="mt-3"><Seen key={b.id} id={b.id}><Slide b={b} lang={lang} desktop={desktop} onOpen={onOpen} /></Seen></div>;
}

/** 商品介绍 under the denominations (left column on desktop). */
export function ProductIntro({ html }: { html: string }) {
  if (!html) return null;
  return (
    <section aria-label={tz("商品介绍")} className="mt-6 rounded-[22px] border p-4" style={{ background: "var(--xp-surface)", borderColor: "var(--xp-border)" }}>
      <h3 className="font-display mb-2 text-[15px] font-black" style={{ color: "var(--xp-text)" }}>{tz("商品介绍")}</h3>
      <ProductRichContent html={html} />
    </section>
  );
}
