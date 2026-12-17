// 单页版和商城版两个分类，也许以后还会有别的分类，颜色主题都在分类里；跨分类是硬切换，分类里是软切换)。
//   第 1 步「店铺样式」：单页版 / 商城版（themes.tsx 的 SHOP_STYLES）。换样式会先问一句，因为顾客看到的首页布局会变。
//   第 2 步「配色」：只列当前样式自己的配色，点一下就保存，马上生效。
// 存法不变：单页版的配色就是 shop_template（lite-blue / lite-orange / lite-dark），商城版是 shop_template 为空 + site_theme。
// 2026-12-03 橱窗版 / 价目单版（ShowcaseShop.tsx）：配色也存在 shop_template 里（show-* / menu-*），每个套餐都有；
// 这两种样式首页店名下面那句话是「店铺简介」（设置 shop_intro），在第 2 步下面改。
// 套餐不够的样式和配色会标「X 版起」；服务器也会按套餐拒绝（core/plan.ts switchRefusal）。
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { isHostedShop, siteName } from "../brand";
import { LITE_COLOURS, LiteMiniPreview, MallMiniPreview, SHOP_STYLES, SHOWCASE_COLOURS, ShowcaseMiniPreview, THEMES, ThemeMiniPreview, normalizeThemeId, shopStyleOf, type LiteColourMeta, type ShopStyleId, type ShopStyleMeta, type ShowcaseColourMeta, type ThemeId } from "../themes";
import { HomeScreenCard } from "./HomeScreenCard";
import { Button, ConfirmDialog } from "./ui";

const plain = (reason: string) => {
  if (reason.includes("invalid API key")) return "登录已过期，请重新登录";
  if (reason.includes("requires scope settings:write")) return "当前登录密钥没有修改设置的权限";
  return reason.replace(/^[a-z_]+:\s*/, "") || "保存失败，请稍后重试";
};

export function ShopLookPage({ featureOn, featurePlan, onUpgrade }: { featureOn: (key: string) => boolean; featurePlan: (key: string) => string; onUpgrade?: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-paysettings"], queryFn: () => api.adminGetPaymentSettings({}) });
  const settings = q.data?.ok ? q.data.settings : {};
  const template = (settings["shop_template"] ?? "").trim();
  const style: ShopStyleId = shopStyleOf(template);
  const mallTheme: ThemeId = normalizeThemeId(settings["site_theme"]);
  const liteColour = LITE_COLOURS.find((c) => c.id === template) ?? LITE_COLOURS[0]!;
  // 橱窗版 / 价目单版: the colour in use, else the style's first
  const showcaseOf = (id: ShopStyleId): ShowcaseColourMeta => SHOWCASE_COLOURS.find((c) => c.id === template && shopStyleOf(c.id) === id) ?? SHOWCASE_COLOURS.find((c) => shopStyleOf(c.id) === id)!;
  const savedIntro = settings["shop_intro"] ?? "";
  const [intro, setIntro] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [ask, setAsk] = useState<ShopStyleMeta | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; at: "style" | "colour" } | null>(null);
  const shopWord = isHostedShop() ? "店铺" : "主站";
  const name = siteName();

  const save = async (key: "shop_template" | "site_theme" | "shop_intro", value: string, done: string, at: "style" | "colour"): Promise<boolean> => {
    setBusy(`${key}:${value}`);
    setMsg(null);
    try {
      const r = await api.adminUpdateSetting({ key, value });
      if (!r.ok) { setMsg({ ok: false, text: `没有保存：${plain(r.reason)}`, at }); return false; }
      await q.refetch();
      void qc.invalidateQueries({ queryKey: ["storefront"] });
      setMsg({ ok: true, text: done, at });
      return true;
    } catch {
      setMsg({ ok: false, text: "没有保存：网络不通，请稍后再试", at });
      return false;
    } finally {
      setBusy("");
    }
  };
  const lockedText = (widget: string, what: string) => {
    const plan = featurePlan(widget);
    return plan ? `「${what}」是${plan}起才有的，升级后可用` : `「${what}」还没有对本店开放`;
  };

  // 跨样式：先问一句（硬切换）
  const pickStyle = (s: ShopStyleMeta) => {
    if (s.id === style || busy) return;
    if (!featureOn(s.widget)) { setMsg({ ok: false, text: lockedText(s.widget, s.name), at: "style" }); return; }
    setAsk(s);
  };
  const confirmStyle = async () => {
    const s = ask;
    if (!s) return;
    const colour = colourName(s);
    await save("shop_template", s.id === "single" ? liteColour.id : s.id === "mall" ? "" : showcaseOf(s.id).id, `已换成${s.name}（${colour}）。顾客刷新${shopWord}就能看到。`, "style");
    setAsk(null); // the answer (done, or why not) is said under the styles
  };
  const colourName = (s: ShopStyleMeta) => s.id === "single" ? liteColour.name : s.id === "mall" ? THEMES.find((t) => t.id === mallTheme)?.name ?? "默认黑金" : showcaseOf(s.id).name;
  // 样式里换配色：点了就保存（软切换）
  const pickLite = (c: LiteColourMeta) => {
    if (c.id === template || busy) return;
    void save("shop_template", c.id, `配色已换成「${c.name}」，顾客刷新${shopWord}就能看到。`, "colour");
  };
  const pickShowcase = (c: ShowcaseColourMeta) => {
    if (c.id === template || busy) return;
    void save("shop_template", c.id, `配色已换成「${c.name}」，顾客刷新${shopWord}就能看到。`, "colour");
  };
  const pickMall = (id: ThemeId) => {
    if (id === mallTheme || busy) return;
    const meta = THEMES.find((t) => t.id === id);
    if (!featureOn(`theme_${id}`)) { setMsg({ ok: false, text: lockedText(`theme_${id}`, meta?.name ?? id), at: "colour" }); return; }
    void save("site_theme", id, `配色已换成「${meta?.name ?? id}」，顾客刷新${shopWord}就能看到。`, "colour");
  };

  const current = SHOP_STYLES.find((s) => s.id === style)!;
  // the answer under the step it belongs to (a locked 商城版 is said under the styles, not under the colours)
  const note = (at: "style" | "colour") => (
    <>
      {busy && at === "colour" && !ask ? <p className="mt-3 text-[12px] font-semibold text-white/50">正在保存…</p> : null}
      {msg && msg.at === at ? (
        <div aria-live="polite" className="mt-3 flex flex-wrap items-center gap-2">
          <p className={`text-[12.5px] font-semibold ${msg.ok ? "text-emerald-200" : "text-red-200"}`}>{msg.text}</p>
          {msg.ok ? <a href="/" target="_blank" rel="noreferrer" className="text-[12.5px] font-bold underline" style={{ color: "#e3c766" }}>打开{shopWord}看看 ↗</a> : null}
          {!msg.ok && msg.text.includes("升级") && onUpgrade ? <Button size="sm" kind="primary" onClick={onUpgrade}>看看怎么升级</Button> : null}
        </div>
      ) : null}
    </>
  );
  return (
    <div>
      <h1 className="font-display text-[26px] font-black">外观</h1>
      <p className="mt-1 text-[12.5px] text-white/50">先选{shopWord}的样式，再选这个样式里的配色。商品、订单、收款都不受影响。</p>

      <section aria-labelledby="shop-style-title" className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 id="shop-style-title" className="font-display text-[15px] font-black text-white">第 1 步 · {shopWord}样式</h2>
          <span className="text-[12px] text-white/50">换样式，顾客看到的首页布局会变，会先问你一句</span>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4" role="radiogroup" aria-label={`${shopWord}样式`}>
          {SHOP_STYLES.map((s) => {
            const on = s.id === style;
            const locked = !featureOn(s.widget);
            const plan = featurePlan(s.widget);
            return (
              <button key={s.id} type="button" role="radio" aria-checked={on} onClick={() => pickStyle(s)} disabled={!!busy}
                className={`rounded-[18px] border-2 p-2.5 text-left transition-colors sm:p-3 ${on ? "border-[#e3c766] bg-[#e3c766]/10" : "border-white/10 bg-black/20"}${locked && !on ? " opacity-60" : ""}`}>
                <div className="mx-auto max-w-[220px]">{s.id === "single" ? <LiteMiniPreview template={liteColour.id} storeName={name} /> : s.id === "mall" ? <MallMiniPreview themeId={mallTheme} storeName={name} /> : <ShowcaseMiniPreview template={showcaseOf(s.id).id} storeName={name} />}</div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="font-display text-[15px] font-black text-white sm:text-[16px]">{s.name}</span>
                  {on ? <span className="rounded-full bg-[#e3c766] px-2 py-0.5 text-[10.5px] font-black text-black">使用中</span>
                    : locked ? <span className="rounded-full border border-white/25 px-2 py-0.5 text-[10.5px] font-black text-white/70">{plan ? `${plan}起` : "未开放"}</span>
                    : <span className="rounded-full border border-white/25 px-2 py-0.5 text-[10.5px] font-bold text-white/70">换成{s.name}</span>}
                </div>
                <p className="mt-1 text-[12px] font-semibold leading-snug text-white/80 sm:text-[12.5px]">{s.desc}</p>
                <p className="mt-0.5 text-[11px] leading-snug text-white/50 sm:text-[11.5px]">{s.layout}</p>
              </button>
            );
          })}
        </div>
        {note("style")}
      </section>

      <section aria-labelledby="shop-colour-title" className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 id="shop-colour-title" className="font-display text-[15px] font-black text-white">第 2 步 · {current.name}的配色</h2>
          <span className="text-[12px] text-white/50">点一下就换好，马上生效</span>
        </div>
        {q.isPending ? <p className="mt-2 text-[12px] text-white/40">正在读取…</p> : null}
        {q.data && !q.data.ok ? <p className="mt-2 text-[12px] font-semibold text-red-200">{plain(q.data.reason)}</p> : null}
        {style === "single" ? (
          <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3" role="radiogroup" aria-label="单页版的配色" aria-busy={!!busy}>
            {LITE_COLOURS.map((c) => (
              <ColourCard key={c.id} name={c.name} desc={c.desc} swatches={c.swatches} on={c.id === template} disabled={!!busy} onPick={() => pickLite(c)}>
                <LiteMiniPreview template={c.id} storeName={name} />
              </ColourCard>
            ))}
          </div>
        ) : style === "show" || style === "menu" ? (
          <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4" role="radiogroup" aria-label={`${current.name}的配色`} aria-busy={!!busy}>
            {SHOWCASE_COLOURS.filter((c) => shopStyleOf(c.id) === style).map((c) => (
              <ColourCard key={c.id} name={c.name} desc={c.desc} swatches={c.swatches} on={c.id === template} disabled={!!busy} onPick={() => pickShowcase(c)}>
                <ShowcaseMiniPreview template={c.id} storeName={name} />
              </ColourCard>
            ))}
          </div>
        ) : (
          <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5" role="radiogroup" aria-label="商城版的配色" aria-busy={!!busy}>
            {THEMES.map((meta) => (
              <ColourCard key={meta.id} name={meta.name} desc={meta.desc} swatches={meta.swatches} on={mallTheme === meta.id} disabled={!!busy}
                lockedNote={featureOn(`theme_${meta.id}`) ? "" : featurePlan(`theme_${meta.id}`) ? `${featurePlan(`theme_${meta.id}`)}起` : "未开放"} onPick={() => pickMall(meta.id)}>
                <ThemeMiniPreview themeId={meta.id} storeName={name} />
              </ColourCard>
            ))}
          </div>
        )}
        {note("colour")}
        {style === "show" || style === "menu" ? (
          <div className="mt-4 border-t border-white/10 pt-4">
            <label htmlFor="shop-intro" className="font-display block text-[14px] font-black text-white">店铺简介</label>
            <p className="mt-0.5 text-[12px] text-white/50">首页店名下面的一两句话，比如卖什么、多久发货。不填就用「{"挑好商品、选好规格就能付款；付款后在「查询订单」里看进度和卡密。"}」</p>
            <textarea id="shop-intro" rows={2} maxLength={120} value={intro ?? savedIntro} onChange={(e) => setIntro(e.target.value)} placeholder="例如：AI 会员、影音会员一站买齐，卡密付款后自动发货。"
              className="mt-2 w-full rounded-[12px] border border-white/15 bg-black/30 px-3 py-2.5 text-[13.5px] text-white outline-none placeholder:text-white/30 focus:border-[#e3c766]" />
            <div className="mt-2 flex items-center gap-3">
              <Button size="sm" kind="primary" disabled={!!busy || intro === null || intro.trim() === savedIntro.trim()} onClick={() => { void save("shop_intro", (intro ?? "").trim(), "店铺简介已保存，顾客刷新店铺就能看到。", "colour").then((ok) => { if (ok) setIntro(null); }); }}>保存简介</Button>
              <span className="text-[11.5px] text-white/40">{[...(intro ?? savedIntro)].length} / 120</span>
            </div>
          </div>
        ) : null}
      </section>

      {/* 添加到手机主屏幕 (2026-12-01): only a hosted shop has the manifest and the tip */}
      {isHostedShop() ? <HomeScreenCard featureOn={featureOn} featurePlan={featurePlan} onUpgrade={onUpgrade} /> : null}

      <ConfirmDialog
        open={!!ask}
        title={`换成${ask?.name ?? ""}？`}
        busy={!!busy}
        reversible
        confirmLabel={`换成${ask?.name ?? ""}`}
        onCancel={() => { if (!busy) setAsk(null); }}
        onConfirm={() => void confirmStyle()}
        consequence={ask ? (
          <ul className="list-disc space-y-1 pl-5">
            <li>顾客打开{shopWord}，首页会变成{ask.name}的样子：{ask.desc}。</li>
            <li>配色先用「{colourName(ask)}」，换好后可以在第 2 步再挑。</li>
            {ask.id === "show" || ask.id === "menu" ? <li>{ask.name}没有购物车：顾客点开一个商品就直接买，一次买一样。</li> : null}
            {ask.id !== "mall" && featureOn("ai_support") ? <li>AI 客服的对话框只在商城版里显示：换成{ask.name}后店里不显示，AI 客服的设置不变，换回商城版就回来。</li> : null}
            <li>商品、订单、收款设置、顾客查单都不受影响。</li>
          </ul>
        ) : null}
      />
    </div>
  );
}

/** one colour of a style: its small preview, name, words and swatches; 「使用中」 or the plan it needs */
function ColourCard({ name, desc, swatches, on, disabled, lockedNote = "", onPick, children }: { name: string; desc: string; swatches: string[]; on: boolean; disabled: boolean; lockedNote?: string; onPick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="radio" aria-checked={on} aria-label={`配色 ${name}：${desc}${lockedNote ? `（${lockedNote}）` : ""}`} onClick={onPick} disabled={disabled}
      className={`rounded-[18px] border-2 p-2 text-left ${on ? "border-[#e3c766] bg-[#e3c766]/10" : "border-white/10 bg-black/20"}${lockedNote && !on ? " opacity-60" : ""}`}>
      {children}
      <span className="mt-2 flex items-center justify-between gap-2 px-1">
        <span className="font-display min-w-0 truncate text-[13.5px] font-black text-white">{name}</span>
        <span className="flex flex-none gap-1">{swatches.map((x) => <span key={x} className="h-3 w-3 rounded-full border border-black/15" style={{ background: x }} />)}</span>
      </span>
      <span className="mt-0.5 block px-1 text-[11px] leading-snug text-white/50">{desc}</span>
      {on ? <span className="mx-1 mt-1.5 inline-block rounded-full bg-[#e3c766] px-2 py-0.5 text-[10px] font-black text-black">使用中</span>
        : lockedNote ? <span className="mx-1 mt-1.5 inline-block rounded-full border border-white/25 px-2 py-0.5 text-[10px] font-black text-white/70">{lockedNote}</span> : null}
    </button>
  );
}
