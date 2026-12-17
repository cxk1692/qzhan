// 商品分享（2026-10-28，docs/refactor/phase5-share.md，清单 docs/plans/商品分享-开发清单.md）。
//   1. 商品页标题旁的「分享」按钮（白色毛玻璃）。手机：先用系统分享（navigator.share），不支持就弹面板；
//      电脑：弹面板（复制「商品名 + 价格 + 链接」、生成海报、Telegram）。
//   2. 链接由服务器决定带谁（shareLink）：合作伙伴站 → 那个合作伙伴；主站正在看合作伙伴店 → 那个合作伙伴；
//      已登录的推广员在主站 → 他的 /r/<编号>/p/<id>，面板上方一行「已带你的推广编号」；其他人 → /p/<id>。
//   3. 海报：浏览器里用 canvas 画 750×1200 的 PNG（不经服务器）：商品图、名称、「¥xx 起」、站名和 Logo、
//      二维码（扫出来就是上面的链接）、「长按识别二维码」、底部一句话。只放公开信息。
// 开关 share_enabled 关着时：按钮不出现，什么都不变。
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { encodeQr } from "./qr";
import type { Lang } from "./i18n";

type ShareData = { url: string; text: string; withPromoter: boolean; footer: string; card: { title: string; priceYuan: number; priceLabel: string; siteName: string; image: string; logo: string } };

const L = (lang: Lang, zh: string, en: string) => (lang === "en" ? en : zh);

async function fetchShare(specId: number, agentRef: string, lang: Lang): Promise<ShareData | string> {
  try {
    const r = await api.shareLink({ specId, lang, ...(agentRef ? { agentRef } : {}) });
    if (!r.ok) return r.reason;
    const url = `${window.location.origin}${r.path}`;
    return { url, text: `${r.card.title} ${r.card.priceLabel} ${url}`, withPromoter: r.withPromoter, footer: r.footer, card: r.card };
  } catch {
    return "network";
  }
}

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* old browsers below */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

// ---------------------------------------------------------------------------
// the poster
// ---------------------------------------------------------------------------
function loadImage(src: string): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    // same-origin paths draw freely; an outside image only with CORS, otherwise we fall back to the logo
    if (!src.startsWith("/")) img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function drawContain(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number) {
  const s = Math.min(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}
function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const ch of Array.from(text)) {
    if (ctx.measureText(cur + ch).width > maxW && cur) {
      lines.push(cur);
      cur = ch.trimStart();
      if (lines.length === maxLines) break;
    } else cur += ch;
  }
  if (lines.length < maxLines && cur) lines.push(cur);
  if (lines.length === maxLines && lines.join("").length < Array.from(text).length) {
    let last = lines[maxLines - 1]!;
    while (last && ctx.measureText(`${last}…`).width > maxW) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last}…`;
  }
  return lines;
}

const W = 750, H = 1200;
const GOLD = "#e3c766", GOLD_DIM = "#b8942f";
const FONT = `-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif`;

export async function drawPoster(d: ShareData, lang: Lang): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no_canvas");
  const fallbackLogo = "/assets/logo.webp";
  const [logo, product] = await Promise.all([loadImage(d.card.logo || fallbackLogo), loadImage(d.card.image)]);
  // background + gold frame
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#1a1608"); bg.addColorStop(0.45, "#0b0b0c"); bg.addColorStop(1, "#050506");
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W * 0.8, 0, 10, W * 0.8, 0, 520);
  glow.addColorStop(0, "rgba(227,199,102,0.35)"); glow.addColorStop(1, "rgba(227,199,102,0)");
  ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "rgba(227,199,102,0.55)"; ctx.lineWidth = 3;
  roundRect(ctx, 24, 24, W - 48, H - 48, 36); ctx.stroke();
  // site name + logo
  if (logo) {
    ctx.save(); ctx.beginPath(); ctx.arc(92, 104, 34, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = "#fff"; ctx.fillRect(58, 70, 68, 68);
    drawContain(ctx, logo, 58, 70, 68, 68); ctx.restore();
  }
  ctx.fillStyle = "#f5f5f4"; ctx.font = `800 34px ${FONT}`; ctx.textBaseline = "middle";
  ctx.fillText(d.card.siteName.slice(0, 20), logo ? 142 : 60, 104);
  // product image on a white card
  const box = { x: 175, y: 180, w: 400, h: 400 };
  ctx.fillStyle = "#ffffff"; roundRect(ctx, box.x, box.y, box.w, box.h, 40); ctx.fill();
  const pic = product ?? logo;
  if (pic) drawContain(ctx, pic, box.x + 40, box.y + 40, box.w - 80, box.h - 80);
  // name + price
  ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#ffffff"; ctx.font = `900 46px ${FONT}`;
  const lines = wrapLines(ctx, d.card.title, W - 140, 2);
  lines.forEach((ln, i) => ctx.fillText(ln, W / 2, 670 + i * 60));
  const priceY = 670 + lines.length * 60 + 34;
  ctx.fillStyle = GOLD; ctx.font = `900 70px ${FONT}`;
  ctx.fillText(d.card.priceLabel, W / 2, priceY);
  // QR + hint
  const qr = encodeQr(d.url);
  const qy = 870, qs = 250, qx = 70;
  ctx.fillStyle = "#ffffff"; roundRect(ctx, qx, qy, qs, qs, 22); ctx.fill();
  const n = qr.length, quiet = 2, cell = (qs - 24) / (n + quiet * 2);
  ctx.fillStyle = "#000000";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr[y]![x]) ctx.fillRect(qx + 12 + (x + quiet) * cell, qy + 12 + (y + quiet) * cell, Math.ceil(cell), Math.ceil(cell));
  ctx.textAlign = "left";
  ctx.fillStyle = "#f5f5f4"; ctx.font = `800 36px ${FONT}`;
  ctx.fillText(L(lang, "长按识别二维码", "Scan the QR code"), qx + qs + 40, qy + 90);
  ctx.fillStyle = "rgba(245,245,244,0.6)"; ctx.font = `600 26px ${FONT}`;
  ctx.fillText(L(lang, "打开商品页面", "to open this product"), qx + qs + 40, qy + 136);
  ctx.fillStyle = GOLD_DIM; ctx.font = `700 26px ${FONT}`;
  for (const [i, ln] of wrapLines(ctx, d.footer, W - (qx + qs + 40) - 60, 2).entries()) ctx.fillText(ln, qx + qs + 40, qy + 200 + i * 34);
  return canvas.toDataURL("image/png");
}

// ---------------------------------------------------------------------------
// the button + the panel
// ---------------------------------------------------------------------------
export function ShareButton({ specId, agentRef, lang, desktop }: { specId: number; agentRef: string; lang: Lang; desktop: boolean }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ShareData | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [poster, setPoster] = useState("");
  const key = `${specId}|${agentRef}|${lang}`;
  const loadedFor = useRef("");
  useEffect(() => { setData(null); setPoster(""); setMsg(""); loadedFor.current = ""; }, [key]);

  const ensure = async (): Promise<ShareData | null> => {
    if (data && loadedFor.current === key) return data;
    const r = await fetchShare(specId, agentRef, lang);
    if (typeof r === "string") {
      setMsg(r.startsWith("not_found") ? L(lang, "这个商品现在不能分享。", "This product cannot be shared right now.") : L(lang, "分享链接没拿到，请稍后再试。", "Could not get the share link. Please try again."));
      return null;
    }
    loadedFor.current = key;
    setData(r);
    return r;
  };
  const onShare = async () => {
    setBusy(true); setMsg("");
    try {
      const d = await ensure();
      if (!desktop && d && typeof navigator.share === "function") {
        try { await navigator.share({ title: d.card.title, text: `${d.card.title} ${d.card.priceLabel}`, url: d.url }); return; }
        catch (e) { if ((e as { name?: string })?.name === "AbortError") return; /* not allowed here: the panel */ }
      }
      setOpen(true);
    } finally { setBusy(false); }
  };
  const makePoster = async () => {
    if (!data) return;
    setBusy(true); setMsg("");
    try { setPoster(await drawPoster(data, lang)); }
    catch { setMsg(L(lang, "海报没生成出来，请复制链接分享。", "The poster could not be made. Please copy the link instead.")); }
    finally { setBusy(false); }
  };

  return (
    <>
      <button type="button" onClick={() => void onShare()} disabled={busy} aria-haspopup="dialog"
        className="jelly-press inline-flex items-center gap-1.5 rounded-full border border-white/30 bg-white/15 px-3.5 py-1.5 text-[12.5px] font-black text-white backdrop-blur-md disabled:opacity-60"
        style={{ boxShadow: "0 6px 18px rgba(0,0,0,0.25), inset 0 1px 0 rgba(255,255,255,0.25)" }}>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7" /><path d="M12 3v12" /><path d="m7 8 5-5 5 5" /></svg>
        {L(lang, "分享", "Share")}
      </button>
      {msg && !open ? <span role="status" className="ml-2 text-[11.5px] font-semibold text-white/80">{msg}</span> : null}
      {open && data ? (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/60 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label={L(lang, "分享商品", "Share this product")} onClick={(e) => { if (e.target === e.currentTarget) { setOpen(false); setPoster(""); } }}>
          <div className="max-h-[92vh] w-full max-w-[420px] overflow-y-auto rounded-[26px] border border-white/15 bg-[#121214]/95 p-5 text-white shadow-2xl backdrop-blur-xl">
            <div className="flex items-center justify-between gap-3">
              <p className="font-display text-[17px] font-black">{L(lang, "分享商品", "Share this product")}</p>
              <button type="button" onClick={() => { setOpen(false); setPoster(""); }} className="rounded-full px-2 text-[20px] leading-none text-white/60" aria-label={L(lang, "关闭", "Close")}>×</button>
            </div>
            {data.withPromoter ? <p className="mt-1 text-[11.5px] font-semibold" style={{ color: GOLD }}>{L(lang, "已带你的推广编号", "Your referral code is included")}</p> : null}
            <p className="mt-3 break-all rounded-[14px] border border-white/10 bg-white/[0.05] p-3 text-[12px] text-white/75">{data.text}</p>
            <div className="mt-3 grid gap-2">
              <button type="button" onClick={() => void copyText(data.text).then((ok) => setMsg(ok ? L(lang, "已复制，去粘贴给朋友吧。", "Copied. Paste it to a friend.") : L(lang, "复制失败，请长按上面的文字手动复制。", "Copy failed. Please select the text above.")))}
                className="jelly-press rounded-full bg-white px-4 py-2.5 text-[13.5px] font-black text-black">{L(lang, "复制链接", "Copy link")}</button>
              <button type="button" disabled={busy} onClick={() => void makePoster()} className="jelly-press rounded-full border border-white/25 bg-white/10 px-4 py-2.5 text-[13.5px] font-black disabled:opacity-60">{busy ? L(lang, "正在生成…", "Making…") : L(lang, "生成海报", "Make a poster")}</button>
              {desktop ? (
                <a href={`https://t.me/share/url?url=${encodeURIComponent(data.url)}&text=${encodeURIComponent(`${data.card.title} ${data.card.priceLabel}`)}`} target="_blank" rel="noopener noreferrer"
                  className="jelly-press rounded-full border border-white/25 bg-white/10 px-4 py-2.5 text-center text-[13.5px] font-black">{L(lang, "分享到 Telegram", "Share on Telegram")}</a>
              ) : null}
            </div>
            {msg ? <p role="status" className="mt-2 text-[12px] font-semibold text-white/80">{msg}</p> : null}
            {poster ? (
              <div className="mt-4">
                <img src={poster} alt={L(lang, "分享海报", "Share poster")} className="w-full rounded-[18px] border border-white/10" />
                {desktop ? (
                  <a href={poster} download={`share-${specId}.png`} className="jelly-press mt-2 block rounded-full px-4 py-2.5 text-center text-[13.5px] font-black text-black" style={{ background: `linear-gradient(180deg, #f3dc8a, ${GOLD_DIM})` }}>{L(lang, "下载海报", "Download poster")}</a>
                ) : <p className="mt-2 text-center text-[12px] font-semibold text-white/70">{L(lang, "长按图片保存到相册", "Long-press the image to save it")}</p>}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

/** A QR code as an inline SVG (the promoter page: their link). */
export function QrImage({ text, size = 168, label }: { text: string; size?: number; label: string }) {
  let m: boolean[][] = [];
  try { m = encodeQr(text); } catch { return null; }
  const n = m.length, q = 3;
  let d = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m[y]![x]) d += `M${x + q},${y + q}h1v1h-1z`;
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${n + q * 2} ${n + q * 2}`} shapeRendering="crispEdges" style={{ background: "#fff", borderRadius: 12 }}>
      <path d={d} fill="#000" />
    </svg>
  );
}
