// 后台 › 外观 › 手机主屏幕. docs/refactor/home-screen-2026-12-01.md.
//   - 「在店里提示顾客」: the strip and the footer link in the shop (setting home_screen_tip, on unless turned off)
//   - 手机桌面图标: Chrome offers 「安装应用」 only with a 192 px and a 512 px icon, so this page makes them in the owner's browser (a canvas:
//     the server has no image library) from the shop's logo or a picture the owner picks, and adminSaveHomeIcons keeps them. A logo on
//     another website can only be read when that website allows it; otherwise the owner picks the picture from the phone or computer.
//   - the words to send customers, with this shop's address
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { siteName } from "../brand";
import { Button, Toggle } from "./ui";

type Draft = { from: "logo" | "upload"; img: HTMLImageElement; alpha: boolean; bg: string; small: boolean; preview: string };
const SIZES = [180, 192, 512] as const;
const BGS = [{ v: "#ffffff", name: "白底" }, { v: "#111111", name: "黑底" }];

const plain = (reason: string) => {
  if (reason.includes("invalid API key")) return "登录已过期，请重新登录";
  if (reason.includes("requires scope settings:write")) return "当前登录密钥没有修改设置的权限";
  return reason.replace(/^[a-z_]+:\s*/, "") || "没有保存，请稍后再试";
};

function loadImage(src: string, cors: boolean): Promise<HTMLImageElement> {
  return new Promise((ok, no) => {
    const i = new Image();
    if (cors) i.crossOrigin = "anonymous";
    i.onload = () => (i.naturalWidth > 0 ? ok(i) : no(new Error("empty")));
    i.onerror = () => no(new Error("load"));
    i.src = src;
  });
}
/** a picture with see-through parts gets a background the owner picks; a square one without fills the whole icon */
function seeThrough(img: HTMLImageElement): boolean {
  const c = document.createElement("canvas");
  c.width = c.height = 32;
  const g = c.getContext("2d");
  if (!g) return false;
  g.drawImage(img, 0, 0, 32, 32);
  const d = g.getImageData(0, 0, 32, 32).data; // throws when another website did not allow reading it
  for (let i = 3; i < d.length; i += 4) if (d[i]! < 250) return true;
  return false;
}
/** one icon, n × n, as base64 PNG */
function draw(img: HTMLImageElement, n: number, bg: string, alpha: boolean): string {
  const c = document.createElement("canvas");
  c.width = c.height = n;
  const g = c.getContext("2d")!;
  g.fillStyle = bg;
  g.fillRect(0, 0, n, n);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  const w = img.naturalWidth, h = img.naturalHeight;
  const fill = !alpha && Math.abs(w / h - 1) < 0.06;
  const s = fill ? Math.max(n / w, n / h) : Math.min((n * 0.84) / w, (n * 0.84) / h);
  g.drawImage(img, (n - w * s) / 2, (n - h * s) / 2, w * s, h * s);
  return c.toDataURL("image/png").split(",")[1] ?? "";
}

export function HomeScreenCard({ featureOn, featurePlan, onUpgrade }: { featureOn: (key: string) => boolean; featurePlan: (key: string) => string; onUpgrade?: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-paysettings"], queryFn: () => api.adminGetPaymentSettings({}) });
  const settings = q.data?.ok ? q.data.settings : {};
  const tipOn = (settings["home_screen_tip"] ?? "1") !== "0";
  const logo = (settings["site_logo_url"] ?? "").trim();
  const stamp = (settings["home_icon_stamp"] ?? "").trim();
  const from = (settings["home_icon_from"] ?? "").trim();
  const own = !!stamp && (from === "upload" || (!!logo && from === logo));
  const current = own ? `/logos/home-${stamp}-512.png` : logo || "/assets/home-icon-512.png";
  const locked = !featureOn("home_screen");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const name = siteName();
  const url = `${window.location.origin}/`;
  const words = `把「${name}」放到手机桌面，下次点一下就打开：\niPhone：用 Safari 打开 ${url} ，点底部的分享按钮，选「添加到主屏幕」，再点「添加」\n安卓：用 Chrome 打开 ${url} ，弹出「安装应用」直接点「安装」；没弹就点右上角菜单，选「添加到主屏幕」`;

  const refresh = async () => { await q.refetch(); void qc.invalidateQueries({ queryKey: ["storefront"] }); };
  const saveTip = async (on: boolean) => {
    setBusy("tip"); setMsg(null);
    try {
      const r = await api.adminUpdateSetting({ key: "home_screen_tip", value: on ? "1" : "0" });
      if (!r.ok) { setMsg({ ok: false, text: `没有保存：${plain(r.reason)}` }); return; }
      await refresh();
      setMsg({ ok: true, text: on ? "已打开：顾客用手机打开本店会看到提示。" : "已关掉：店里不再提示，顾客自己还是可以添加。" });
    } catch { setMsg({ ok: false, text: "没有保存：网络不通，请稍后再试" }); } finally { setBusy(""); }
  };
  const start = (img: HTMLImageElement, kind: "logo" | "upload") => {
    let alpha: boolean;
    try { alpha = seeThrough(img); } catch { setMsg({ ok: false, text: "这个 Logo 放在别的网站上，那个网站不让读取，做不了图标。请点「从手机或电脑选一张图」。" }); return; }
    const bg = alpha ? BGS[0]!.v : "#ffffff";
    try {
      setDraft({ from: kind, img, alpha, bg, small: Math.min(img.naturalWidth, img.naturalHeight) < 192, preview: `data:image/png;base64,${draw(img, 192, bg, alpha)}` });
      setMsg(null);
    } catch { setMsg({ ok: false, text: "这张图读不出来，换一张试试。" }); }
  };
  const fromLogo = async () => {
    if (!logo) return;
    setBusy("logo"); setMsg(null);
    try {
      const abs = new URL(logo, window.location.href);
      start(await loadImage(abs.href, abs.origin !== window.location.origin), "logo");
    } catch {
      setMsg({ ok: false, text: "读不到店铺 Logo（地址打不开，或者那个网站不让别的网站读取）。请点「从手机或电脑选一张图」。" });
    } finally { setBusy(""); }
  };
  const fromFile = async (f: File | undefined) => {
    if (!f) return;
    if (!/^image\//.test(f.type)) { setMsg({ ok: false, text: "请选一张图片（PNG、JPG、WebP）。" }); return; }
    const u = URL.createObjectURL(f);
    try { start(await loadImage(u, false), "upload"); } catch { setMsg({ ok: false, text: "这张图打不开，换一张试试。" }); } finally { URL.revokeObjectURL(u); }
  };
  const pickBg = (bg: string) => { if (draft) setDraft({ ...draft, bg, preview: `data:image/png;base64,${draw(draft.img, 192, bg, draft.alpha)}` }); };
  const save = async () => {
    if (!draft) return;
    setBusy("save"); setMsg(null);
    try {
      const [s180, s192, s512] = SIZES.map((n) => draw(draft.img, n, draft.bg, draft.alpha));
      const r = await api.adminSaveHomeIcons({ from: draft.from, s180: s180!, s192: s192!, s512: s512! });
      if (!r.ok) { setMsg({ ok: false, text: `没有保存：${plain(r.reason)}` }); return; }
      setDraft(null);
      await refresh();
      setMsg({ ok: true, text: "手机桌面图标换好了。已经添加过的顾客要删掉再添加一次才会变。" });
    } catch { setMsg({ ok: false, text: "没有保存：网络不通，或者图片太大，请稍后再试" }); } finally { setBusy(""); }
  };
  const reset = async () => {
    setBusy("reset"); setMsg(null);
    try {
      const r = await api.adminResetHomeIcons({});
      if (!r.ok) { setMsg({ ok: false, text: `没有改：${plain(r.reason)}` }); return; }
      await refresh();
      setMsg({ ok: true, text: logo ? "已改回直接用店铺 Logo。" : "已改回默认图标。" });
    } catch { setMsg({ ok: false, text: "没有改：网络不通，请稍后再试" }); } finally { setBusy(""); }
  };
  const copy = () => { void navigator.clipboard?.writeText(words).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }).catch(() => undefined); };

  const iconNote = own
    ? from === "upload" ? "现在用的是你选的图。" : "现在用的是你的 Logo 做的图标。"
    : logo ? "现在直接用店铺 Logo 原图。安卓手机要尺寸合适的图标才会弹「安装应用」，点「用店铺 Logo 做图标」做一个就好。"
    : "现在用的是默认图标。可以选一张图换成你自己的。";
  const plan = featurePlan("home_screen");

  return (
    <section aria-labelledby="home-screen-title" className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 id="home-screen-title" className="font-display text-[15px] font-black text-white">手机主屏幕</h2>
        <span className="text-[12px] text-white/50">顾客把本店像 App 一样放到手机桌面，点一下就打开</span>
      </div>
      {locked ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <p className="text-[12.5px] font-semibold text-white/70">{plan ? `「添加到手机主屏幕」是${plan}起才有的，升级后可用` : "「添加到手机主屏幕」还没有对本店开放"}</p>
          {plan && onUpgrade ? <Button size="sm" kind="primary" onClick={onUpgrade}>看看怎么升级</Button> : null}
        </div>
      ) : (
        <>
          <div className="mt-3 flex items-center justify-between gap-3 rounded-[14px] bg-black/20 px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-[13.5px] font-bold text-white">在店里提示顾客</p>
              <p className="mt-0.5 text-[11.5px] leading-snug text-white/50">顾客用手机打开本店，上面有一条「把本店放到手机桌面」，点开就是 iPhone 和安卓的步骤；页脚也有「添加到手机桌面」。顾客点 × 就 30 天不再出现。</p>
            </div>
            <Toggle checked={tipOn} disabled={!!busy || !q.data?.ok} onChange={(v) => void saveTip(v)} label="在店里提示顾客添加到手机桌面" />
          </div>

          <div className="mt-3 rounded-[14px] bg-black/20 px-3 py-3">
            <p className="text-[13.5px] font-bold text-white">手机桌面图标</p>
            <div className="mt-2 flex items-center gap-3">
              <figure className="flex flex-none flex-col items-center gap-1">
                <img src={draft ? draft.preview : current} alt="手机桌面图标" className="h-16 w-16 rounded-[16px] bg-white/10 object-cover" />
                <figcaption className="max-w-[72px] truncate text-[10.5px] text-white/70">{[...name].slice(0, 12).join("")}</figcaption>
              </figure>
              <p className="text-[12px] leading-snug text-white/70">{draft ? "这是新图标的样子，满意就点「保存这个图标」。" : iconNote}</p>
            </div>
            {draft ? (
              <div className="mt-3">
                {draft.alpha ? (
                  <div className="mb-2 flex flex-wrap items-center gap-2" role="radiogroup" aria-label="图标底色">
                    <span className="text-[12px] text-white/60">底色</span>
                    {BGS.map((b) => (
                      <button key={b.v} type="button" role="radio" aria-checked={draft.bg === b.v} onClick={() => pickBg(b.v)}
                        className={`rounded-full border px-3 py-1 text-[12px] font-bold ${draft.bg === b.v ? "border-[#e3c766] text-[#e3c766]" : "border-white/20 text-white/70"}`}>{b.name}</button>
                    ))}
                  </div>
                ) : null}
                {draft.small ? <p className="mb-2 text-[11.5px] text-amber-200">这张图有点小（{draft.img.naturalWidth}×{draft.img.naturalHeight}），手机上可能会糊，最好用 512×512 以上的图。</p> : null}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" kind="primary" disabled={!!busy} onClick={() => void save()}>{busy === "save" ? "正在保存…" : "保存这个图标"}</Button>
                  <Button size="sm" disabled={!!busy} onClick={() => setDraft(null)}>不换了</Button>
                </div>
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap gap-2">
                {logo ? <Button size="sm" kind={own ? "outline" : "primary"} disabled={!!busy} onClick={() => void fromLogo()}>{busy === "logo" ? "正在读取…" : own && from !== "upload" ? "用店铺 Logo 重新做" : "用店铺 Logo 做图标"}</Button> : null}
                <Button size="sm" disabled={!!busy} onClick={() => fileRef.current?.click()}>从手机或电脑选一张图</Button>
                {own ? <Button size="sm" kind="text" disabled={!!busy} onClick={() => void reset()}>{logo ? "改回直接用 Logo" : "改回默认图标"}</Button> : null}
                <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(e) => { void fromFile(e.target.files?.[0]); e.target.value = ""; }} />
              </div>
            )}
          </div>

          <div className="mt-3 rounded-[14px] bg-black/20 px-3 py-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[13.5px] font-bold text-white">发给顾客的说明</p>
              <Button size="sm" onClick={copy}>{copied ? "已复制" : "复制"}</Button>
            </div>
            <p className="mt-1.5 whitespace-pre-line text-[12px] leading-relaxed text-white/70">{words}</p>
          </div>
        </>
      )}
      {msg ? <p aria-live="polite" className={`mt-3 text-[12.5px] font-semibold ${msg.ok ? "text-emerald-200" : "text-red-200"}`}>{msg.text}</p> : null}
    </section>
  );
}
