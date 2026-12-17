// (a clean light page): category pills, a product switch, the product card with its notes folded, the list of
// specs, and a bar fixed at the bottom with the price and the button. Three colours: 清爽蓝 / 暖阳橙 / 夜幕黑.
// 「去支付」 opens the single page's own checkout sheet (LiteCheckout: the same server rules, the shop's colours);
// a payment it does not take itself (a gateway, the USDT engine) goes on to the classic checkout (#/buy/<id>).
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { reportUrl, siteName } from "./brand";
import { BuiltWith } from "./BuiltWith";
import { HomeScreenLink, HomeScreenTip } from "./HomeScreen";
import { LiteCheckout } from "./LiteCheckout";
import { LITE_PALETTES } from "./themes";

type Store = Awaited<ReturnType<typeof api.getStorefront>>;
type Brand = Store["brands"][number];
type Spec = Brand["specs"][number];

const yuan = (n: number) => `¥${n.toFixed(2)}`;
const soldOut = (s: Spec) => s.stockLevel === "out" || (s.inventoryMode !== "unlimited" && s.inventoryQty <= 0);

export function LiteShop({ template, onBuy, onOrders }: { template: string; onBuy: (specId: number) => void; onOrders: () => void }) {
  const store = useQuery({ queryKey: ["lite-store"], queryFn: () => api.getStorefront({ requestHost: window.location.host }) });
  const data = store.data;
  const settings: Record<string, string> = data?.settings ?? {};
  const brands = useMemo(() => (data?.brands ?? []).filter((b) => b.specs.some((s) => s.isSellable === 1)), [data]);
  const categories = useMemo(() => (data?.categories ?? []).filter((c) => brands.some((b) => b.categoryId === c.id)), [data, brands]);
  const [cat, setCat] = useState<number | null>(null);
  const [brandId, setBrandId] = useState<number | null>(null);
  const [specId, setSpecId] = useState<number | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const [buying, setBuying] = useState(false);
  const inCat = useMemo(() => brands.filter((b) => cat == null || categories.length < 2 || b.categoryId === cat), [brands, cat, categories]);
  const brand = inCat.find((b) => b.id === brandId) ?? inCat[0] ?? null;
  const specs = (brand?.specs ?? []).filter((s) => s.isSellable === 1);
  const spec = specs.find((s) => s.id === specId) ?? specs.find((s) => !soldOut(s)) ?? specs[0] ?? null;
  useEffect(() => { if (cat == null && categories[0]) setCat(categories[0].id); }, [categories, cat]);
  useEffect(() => { document.title = siteName(); }, []);
  const name = siteName();
  const logo = (settings.site_logo_url ?? "").trim() || "./assets/logo.webp";
  const contact = (settings.contact_email ?? settings.support_email ?? "").trim();
  const notes = [spec?.mustRead, spec?.description, spec?.intro].map((x) => (x ?? "").trim()).filter(Boolean).join("\n").split(/\n+/).map((l) => l.replace(/^[-*•]\s*/, "").trim()).filter(Boolean);
  const vars = LITE_PALETTES[template] ?? LITE_PALETTES["lite-blue"]!;

  return (
    <div style={{ ...vars, background: "var(--bg)", color: "var(--ink)", minHeight: "100vh" } as React.CSSProperties}>
      <div className="mx-auto w-full max-w-[560px] px-4 pb-36">
        <header className="flex items-center justify-between gap-3 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <img src={logo} alt="" className="h-9 w-9 flex-none rounded-full object-cover" />
            <div className="min-w-0">
              <p className="truncate text-[17px] font-black leading-tight">{name}</p>
              {settings.contact_intro ? <p className="truncate text-[11px]" style={{ color: "var(--muted)" }}>{settings.contact_intro}</p> : null}
            </div>
          </div>
          <div className="flex flex-none items-center gap-2">
            {contact ? <a href={`mailto:${contact}`} className="rounded-full px-3 py-1.5 text-[12.5px] font-bold" style={{ border: "1px solid var(--line)", background: "var(--card)" }}>客服</a> : null}
            <button type="button" onClick={onOrders} className="rounded-full px-3 py-1.5 text-[12.5px] font-bold" style={{ background: "var(--ink)", color: "var(--bg)" }}>查询订单</button>
          </div>
        </header>
        {/* 添加到手机主屏幕 (HomeScreen.tsx, 2026-12-01): phones only, × hides it for 30 days */}
        <HomeScreenTip settings={settings} className="mb-2" style={{ background: "var(--card)", border: "1px solid var(--line)" }} />

        {store.isPending ? <p className="mt-6 text-[13px]" style={{ color: "var(--muted)" }}>正在加载商品…</p> : null}
        {store.isError || (data && !brands.length) ? <p className="mt-6 text-[13px]" style={{ color: "var(--muted)" }}>{store.isError ? "加载失败，请刷新重试" : "店主还没有上架商品"}</p> : null}

        {categories.length > 1 ? (
          <nav aria-label="分类" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
            {categories.map((c) => (
              <button key={c.id} type="button" onClick={() => { setCat(c.id); setBrandId(null); setSpecId(null); }} className="flex-none rounded-full px-4 py-2 text-[13px] font-bold" style={cat === c.id ? { background: "var(--accent)", color: "var(--accent-ink)" } : { background: "var(--card)", border: "1px solid var(--line)" }}>{c.name}</button>
            ))}
          </nav>
        ) : null}

        {inCat.length > 1 ? (
          <div role="tablist" aria-label="商品" className="mt-3 flex gap-1 overflow-x-auto rounded-[14px] p-1" style={{ background: "var(--soft)" }}>
            {inCat.map((b) => (
              <button key={b.id} role="tab" aria-selected={brand?.id === b.id} type="button" onClick={() => { setBrandId(b.id); setSpecId(null); setNotesOpen(false); }} className="flex-1 whitespace-nowrap rounded-[10px] px-3 py-2 text-[13px] font-bold" style={brand?.id === b.id ? { background: "var(--card)", boxShadow: "0 1px 3px rgba(0,0,0,.08)" } : { color: "var(--muted)" }}>{b.name}</button>
            ))}
          </div>
        ) : null}

        {brand && spec ? (
          <>
            <section className="mt-6">
              {brand.subtitle ? <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{brand.subtitle}</p> : null}
              <h1 className="mt-1 text-[26px] font-black leading-tight">{brand.name}</h1>
            </section>

            <section className="mt-4 overflow-hidden rounded-[20px]" style={{ background: "var(--card)", border: "1px solid var(--line)" }}>
              {brand.coverUrl ? <img src={brand.coverUrl} alt={brand.name} className="block max-h-[320px] w-full object-cover" /> : null}
              <div className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[11.5px]" style={{ color: "var(--muted)" }}>{categories.find((c) => c.id === brand.categoryId)?.name ?? "商品"}</p>
                  <p className="mt-0.5 text-[19px] font-black">{spec.name}</p>
                </div>
                <div className="text-right">
                  <p className="text-[11px]" style={{ color: "var(--muted)" }}>{soldOut(spec) ? "暂时缺货" : spec.stockLevel === "low" ? "少量" : "现货"}</p>
                  <p className="text-[20px] font-black" style={{ color: "var(--accent)" }}>{yuan(spec.priceYuan)}</p>
                </div>
              </div>
              {notes.length ? (
                <div className="mt-3 border-t pt-3" style={{ borderColor: "var(--line)" }}>
                  <button type="button" onClick={() => setNotesOpen((v) => !v)} className="flex w-full items-center justify-between text-[13px] font-bold" aria-expanded={notesOpen}>
                    <span>购买须知与使用说明</span><span style={{ color: "var(--muted)" }}>{notesOpen ? "收起" : "展开"}</span>
                  </button>
                  {notesOpen ? (
                    <ul className="mt-2 space-y-2 text-[12.5px] leading-relaxed">
                      {notes.map((l, i) => <li key={i} className="flex gap-2"><span aria-hidden style={{ color: "var(--accent)" }}>✓</span><span>{l}</span></li>)}
                    </ul>
                  ) : null}
                </div>
              ) : null}
              </div>
            </section>

            <section className="mt-4">
              <p className="mb-2 text-[13px] font-bold">选择规格</p>
              <div role="radiogroup" aria-label="规格" className="space-y-2">
                {specs.map((s) => {
                  const off = soldOut(s);
                  const on = s.id === spec.id;
                  return (
                    <button key={s.id} type="button" role="radio" aria-checked={on} disabled={off} onClick={() => setSpecId(s.id)} className="flex w-full items-center justify-between rounded-[16px] px-4 py-3 text-left disabled:opacity-50" style={{ background: "var(--card)", border: `1.5px solid ${on ? "var(--accent)" : "var(--line)"}` }}>
                      <span className="text-[14px] font-bold">{s.name}{off ? <span className="ml-2 text-[11.5px] font-semibold" style={{ color: "var(--muted)" }}>暂时缺货</span> : null}</span>
                      <span className="text-[15px] font-black" style={{ color: on ? "var(--accent)" : "var(--ink)" }}>{yuan(s.priceYuan)}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          </>
        ) : null}

        <footer className="mt-10 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[11.5px]" style={{ color: "var(--muted)" }}>
          <a href="#/legal/terms" className="underline">服务条款</a>
          <a href="#/legal/privacy" className="underline">隐私政策</a>
          <a href="#/legal/refund" className="underline">退款政策</a>
          <HomeScreenLink settings={settings} />
          {reportUrl() ? <a href={reportUrl()} target="_blank" rel="noreferrer" className="underline">举报</a> : null}
          <BuiltWith className="w-full text-center" />
        </footer>
      </div>

      {spec ? (
        <div className="fixed inset-x-0 bottom-0 z-40 px-4 pb-[max(env(safe-area-inset-bottom),12px)] pt-3" style={{ background: "var(--card)", borderTop: "1px solid var(--line)" }}>
          <div className="mx-auto flex w-full max-w-[560px] items-center justify-between gap-3">
            <div>
              <p className="text-[11px]" style={{ color: "var(--muted)" }}>实付金额</p>
              <p className="text-[22px] font-black leading-tight">{yuan(spec.priceYuan)}</p>
            </div>
            <button type="button" disabled={soldOut(spec)} onClick={() => setBuying(true)} className="rounded-[14px] px-6 py-3 text-[15px] font-black disabled:opacity-50" style={{ background: "var(--accent)", color: "var(--accent-ink)" }}>{soldOut(spec) ? "暂时缺货" : `去支付 ${yuan(spec.priceYuan)}`}</button>
          </div>
        </div>
      ) : null}

      {buying && spec && brand ? (
        <LiteCheckout key={spec.id} spec={spec} brandName={brand.name} settings={settings} terms={data?.terms ?? {}}
          onClose={() => setBuying(false)} onClassic={() => { setBuying(false); onBuy(spec.id); }} onOrders={() => { setBuying(false); onOrders(); }} />
      ) : null}
    </div>
  );
}
