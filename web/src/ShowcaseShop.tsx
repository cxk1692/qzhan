// mockups (「都要」). Our own drawing after looking at the ~60 卡网 比个价 reads (ideas only: a best-seller list, sold counts,
// categories + search, a one-line notice instead of the pop-up most of them open with); no code, picture or words of theirs.
//   橱窗版 (shop_template show-*): products as cards. 白瓷 / 黑瓷 draw a tinted picture area with the product's mark or picture;
//   彩签 / 彩签·夜 draw each card in the product's own colour.
//   价目单版 (menu-*): every spec and price listed under its product, like a price sheet; a date line and a stamp.
// Every plan has both: there is no 购物车. A product opens in a sheet (a drawer on a computer), the customer picks a spec and
// buys it in the single page's own checkout (LiteCheckout: same server rules); a payment it does not take goes on to the classic
// checkout (#/buy/<id>), and 查询订单 is the 商城's page in these colours (App.tsx StorefrontApp, theme.css show-* / menu-*).
// Only what is true is said: 「卡密自动发货」 only when a product sells codes, sold counts only when there are any.
import "./showcase.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { reportUrl, siteName } from "./brand";
import { BuiltWith } from "./BuiltWith";
import { HomeScreenLink, HomeScreenTip } from "./HomeScreen";
import { LiteCheckout } from "./LiteCheckout";
import { track, useStoreBanners, type StoreBanner } from "./RichStore";
import { SHOWCASE_COLOURS, SHOWCASE_PALETTES, inkOn, productMark, showcaseColour } from "./themes";

type Store = Awaited<ReturnType<typeof api.getStorefront>>;
type Brand = Store["brands"][number];
type Spec = Brand["specs"][number];
type Stock = "ok" | "low" | "out";
type Card = { b: Brand; specs: Spec[]; min: number; from: boolean; sold: number; stock: Stock; mark: { colour: string; letters: string }; order: number };
type Sort = "default" | "sold" | "price";

const soldOut = (s: Spec) => s.stockLevel === "out" || s.stockLevel === "sold_out" || (s.inventoryMode !== "unlimited" && s.inventoryQty <= 0);
const money = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
const count = (n: number) => n.toLocaleString("en-US");
const STOCK_WORD: Record<Stock, string> = { ok: "现货", low: "少量", out: "暂时缺货" };
const DEFAULT_INTRO = "挑好商品、选好规格就能付款；付款后在「查询订单」里看进度和卡密。";

function toCard(b: Brand, order: number): Card | null {
  const specs = b.specs.filter((s) => s.isSellable === 1);
  if (!specs.length) return null;
  const open = specs.filter((s) => !soldOut(s));
  const prices = (open.length ? open : specs).map((s) => s.priceYuan);
  const min = Math.min(...prices);
  const stock: Stock = !open.length ? "out" : open.every((s) => s.stockLevel === "low") ? "low" : "ok";
  return { b, specs, min, from: new Set(prices).size > 1, sold: specs.reduce((a, s) => a + (s.soldCount || 0), 0), stock, mark: productMark(b.name, b.accent), order };
}
/** the lines of a product's notes (购买须知 first), like the single page */
const notesOf = (s: Spec | undefined) => [s?.mustRead, s?.description, s?.intro].map((x) => (x ?? "").trim()).filter(Boolean).join("\n").split(/\n+/).map((l) => l.replace(/^[-*•]\s*/, "").trim()).filter(Boolean);

function Mark({ card, size }: { card: Card; size: number }) {
  return <span className="sc-mark" style={{ width: size, height: size, fontSize: Math.round(size * 0.36), background: card.mark.colour, color: inkOn(card.mark.colour) }}>{card.mark.letters}</span>;
}
function Price({ n, from }: { n: number; from?: boolean }) {
  return <span className="sc-price"><s>¥</s>{money(n)}{from ? <i>起</i> : null}</span>;
}

export function ShowcaseShop({ template, onBuy, onOrders }: { template: string; onBuy: (specId: number) => void; onOrders: () => void }) {
  const meta = showcaseColour(template) ?? SHOWCASE_COLOURS[0]!;
  const look = meta.look;
  const store = useQuery({ queryKey: ["showcase-store"], queryFn: () => api.getStorefront({ requestHost: window.location.host }) });
  const data = store.data;
  const settings: Record<string, string> = data?.settings ?? {};
  const banners = useStoreBanners(settings.banners_enabled === "1", "");
  const notice = banners.find((x) => x.slot === "home_notice");

  const cards = useMemo(() => (data?.brands ?? []).map((b, i) => toCard(b, i)).filter((c): c is Card => !!c), [data]);
  const categories = useMemo(() => (data?.categories ?? []).filter((c) => cards.some((x) => x.b.categoryId === c.id)), [data, cards]);
  const [cat, setCat] = useState(0);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("default");
  const [openId, setOpenId] = useState<number | null>(null);
  const [specId, setSpecId] = useState<number | null>(null);
  const [notesOpen, setNotesOpen] = useState(true);
  const [buying, setBuying] = useState(false);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const goods = useRef<HTMLDivElement>(null);
  useEffect(() => { document.title = siteName(); }, []);
  useEffect(() => { if (notice) track(notice.id, "view"); }, [notice?.id]);
  // the sheet is a dialog: Esc closes it, the page under it doesn't scroll
  useEffect(() => {
    if (openId == null) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !buying) setOpenId(null); };
    const html = document.documentElement;
    const before = html.style.overflow;
    html.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => { html.style.overflow = before; window.removeEventListener("keydown", onKey); };
  }, [openId, buying]);

  const q = query.trim().toLowerCase();
  const shown = useMemo(() => {
    const list = cards.filter((c) => (!cat || c.b.categoryId === cat) && (!q || [c.b.name, c.b.subtitle, ...c.specs.map((s) => s.name)].some((t) => t.toLowerCase().includes(q))));
    if (sort === "sold") return [...list].sort((a, b) => b.sold - a.sold || a.order - b.order);
    if (sort === "price") return [...list].sort((a, b) => a.min - b.min || a.order - b.order);
    return list;
  }, [cards, cat, q, sort]);
  const ranked = useMemo(() => cards.filter((c) => c.sold > 0 && c.stock !== "out").sort((a, b) => b.sold - a.sold || a.order - b.order), [cards]);
  const totalSold = cards.reduce((a, c) => a + c.sold, 0);
  const codes = cards.some((c) => c.specs.some((s) => s.inventoryMode === "pool"));
  const name = siteName();
  const logo = (settings.site_logo_url ?? "").trim();
  const contact = (settings.contact_email ?? settings.support_email ?? "").trim();
  const intro = (settings.shop_intro ?? "").trim() || DEFAULT_INTRO;
  const vars = SHOWCASE_PALETTES[meta.id]!;

  const open = cards.find((c) => c.b.id === openId) ?? null;
  const spec = open ? open.specs.find((s) => s.id === specId) ?? open.specs.find((s) => !soldOut(s)) ?? open.specs[0]! : null;
  const openCard = (c: Card, sid: number | null = null) => { setOpenId(c.b.id); setSpecId(sid); setNotesOpen(true); };
  const openNotice = (n: StoreBanner) => {
    track(n.id, "click");
    const id = Number(n.linkValue);
    if (n.linkType === "external" && /^https:\/\//i.test(n.linkValue)) { window.open(n.linkValue, "_blank", "noopener,noreferrer"); return; }
    if (n.linkType === "page" && (n.linkValue.startsWith("#/") || (n.linkValue.startsWith("/") && !n.linkValue.startsWith("//")))) { window.location.href = n.linkValue; return; }
    if (n.linkType === "spec" && id) { const c = cards.find((x) => x.specs.some((s) => s.id === id)); if (c) { openCard(c, id); return; } }
    if (n.linkType === "brand" && id) { const c = cards.find((x) => x.b.id === id); if (c) { openCard(c); return; } }
    if (n.linkType === "category" && id && categories.some((c) => c.id === id)) { setCat(id); goods.current?.scrollIntoView({ behavior: "smooth" }); return; }
    if (n.linkType === "search" && n.linkValue) { setQuery(n.linkValue); goods.current?.scrollIntoView({ behavior: "smooth" }); return; }
    setNoticeOpen((v) => !v);
  };
  const noticeText = notice ? (notice.textZh || notice.textEn).trim() : "";
  const noticeMore = notice ? (notice.subtextZh || notice.subtextEn).trim() : "";
  const now = new Date();
  const today = `${now.getMonth() + 1}月${now.getDate()}日 · 星期${"日一二三四五六"[now.getDay()]}`;

  const searchBox = (cls: string) => (
    <label className={`sc-search ${cls}`}>
      <span aria-hidden>⌕</span>
      <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索商品" aria-label="搜索商品" enterKeyHint="search" />
      {query ? <button type="button" onClick={() => setQuery("")} aria-label="清空搜索">✕</button> : null}
    </label>
  );
  const kefu = contact ? <a className="sc-btn ghost sc-kf" href={`mailto:${contact}`}>客服</a> : null;
  const noticeBar = notice && noticeText ? (
    <div className="sc-notice">
      <button type="button" onClick={() => openNotice(notice)} aria-expanded={notice.linkType === "none" || !notice.linkType ? noticeOpen : undefined}>
        <span className="sc-noticetag">公告</span><span className={`sc-noticetext${noticeOpen ? " open" : ""}`}>{noticeText}</span><span className="sc-noticego">{noticeOpen ? "收起" : "查看"}</span>
      </button>
      {noticeOpen && noticeMore ? <p className="sc-noticemore">{noticeMore}</p> : null}
    </div>
  ) : null;
  const catBar = categories.length > 1 ? (
    <nav className="sc-cats" aria-label="分类">
      {[{ id: 0, name: "全部" }, ...categories].map((c) => (
        <button key={c.id} type="button" className={cat === c.id ? "on" : ""} aria-pressed={cat === c.id} onClick={() => setCat(c.id)}>
          {c.name}{look !== "menu" ? <em>{c.id ? cards.filter((x) => x.b.categoryId === c.id).length : cards.length}</em> : null}
        </button>
      ))}
    </nav>
  ) : <span />;
  const sortBar = (
    <div className="sc-sort" role="group" aria-label="排序">
      {([["default", "综合"], ["sold", "销量"], ["price", "价格"]] as [Sort, string][]).map(([k, w]) => <button key={k} type="button" className={sort === k ? "on" : ""} aria-pressed={sort === k} onClick={() => setSort(k)}>{w}</button>)}
    </div>
  );
  const empty = store.isPending ? "正在加载商品…" : store.isError ? "加载失败，请刷新重试" : !cards.length ? "店主还没有上架商品" : !shown.length ? "没有找到这样的商品，换个词试试" : "";
  const stats = (
    <div className="sc-stats">
      <div><b>{cards.length}</b><span>款商品在售</span></div>
      {totalSold > 0 ? <div><b>{count(totalSold)}</b><span>单已售出</span></div> : null}
    </div>
  );
  const openLine = <span className="sc-open"><i />营业中{codes ? " · 卡密自动发货" : ""}</span>;

  // ---------- the three looks ----------
  let page: React.ReactNode;
  if (look === "menu") {
    const groups = cat ? [{ id: cat, name: categories.find((c) => c.id === cat)?.name ?? "", items: shown }]
      : [...categories.map((c) => ({ id: c.id, name: c.name, items: shown.filter((x) => x.b.categoryId === c.id) })),
         { id: -1, name: categories.length ? "其他商品" : "全部商品", items: shown.filter((x) => !categories.some((c) => c.id === x.b.categoryId)) }].filter((g) => g.items.length);
    page = (
      <>
        <header className="sc-top"><div className="sc-wrap">
          <span className="sc-topl">{codes ? "卡密自动发货" : name}</span>
          <span className="sc-topr">{contact ? <a href={`mailto:${contact}`}>客服</a> : null}<button type="button" onClick={onOrders}><b>查询订单 →</b></button></span>
        </div></header>
        <main className="sc-wrap">
          <section className="sc-mast">
            {logo ? <img src={logo} alt="" className="sc-mastlogo" /> : null}
            <div className="sc-date">今日价目 · {today}</div>
            <h1>{name}</h1>
            <p className="sc-intro">{intro}</p>
            {codes ? <div className="sc-stamp" aria-label="卡密自动发货"><div>自动<br />发货<small>AUTO</small></div></div> : null}
          </section>
          <div className="sc-rules" />
          <div className="sc-nav">{catBar}{searchBox("")}</div>
          {noticeBar}
          <HomeScreenTip settings={settings} className="sc-hstip" />
          <div ref={goods}>
            {empty ? <p className="sc-empty">{empty}</p> : groups.map((g) => (
              <section key={g.id} className="sc-sec">
                <h2>{g.name}<em>{g.items.length} 款</em></h2>
                <div className="sc-list">
                  {g.items.map((c) => (
                    <div key={c.b.id} className={`sc-item${c.stock === "out" ? " isout" : ""}`}>
                      <button type="button" className="sc-itemhd" onClick={() => openCard(c)}>
                        {c.b.coverUrl ? <img src={c.b.coverUrl} alt="" className="sc-thumb" /> : <Mark card={c} size={38} />}
                        <span className="sc-itemname"><b>{c.b.name}</b>{c.b.subtitle ? <small>{c.b.subtitle}</small> : null}</span>
                        <span className="sc-itemst"><em className={c.stock}>{STOCK_WORD[c.stock]}</em>{c.sold > 0 ? `已售 ${count(c.sold)}` : ""}</span>
                      </button>
                      <div className="sc-lines">
                        {c.specs.map((s) => (
                          <button key={s.id} type="button" className="sc-line" disabled={soldOut(s)} onClick={() => openCard(c, s.id)}>
                            <span>{s.name}</span><span className="sc-dots" /><span className="sc-lp"><s>¥</s>{money(s.priceYuan)}</span><span className="sc-buy">{soldOut(s) ? "缺货" : "买"}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </main>
      </>
    );
  } else {
    const head = (
      <header className="sc-top"><div className="sc-wrap">
        {logo ? <img src={logo} alt="" className="sc-logo img" /> : <span className="sc-logo">{[...name][0] ?? "店"}</span>}
        <span className="sc-name">{name}</span>
        {searchBox("desk")}
        {kefu}
        <button type="button" className="sc-btn solid" onClick={onOrders}>查询订单</button>
      </div></header>
    );
    const best = look === "porcelain" && ranked.length >= 2 ? (
      <div className="sc-best">
        <h3>卖得最好<small>按已售单数</small></h3>
        <ol>{ranked.slice(0, 3).map((c, i) => (
          <li key={c.b.id}><button type="button" onClick={() => openCard(c)}>
            <span className="sc-rk">0{i + 1}</span><Mark card={c} size={44} />
            <span className="sc-bn"><b>{c.b.name}</b><small>已售 {count(c.sold)}</small></span>
            <Price n={c.min} />
          </button></li>
        ))}</ol>
      </div>
    ) : null;
    const tiles = look === "tag" && cards.length >= 2 ? (() => {
      const pick = [...ranked, ...cards.filter((c) => !ranked.includes(c) && c.stock !== "out")].slice(0, 4);
      return (
        <div className="sc-mosaic">{pick.map((c) => {
          const rank = ranked.indexOf(c);
          return (
            <button key={c.b.id} type="button" className="sc-tile" style={{ background: c.mark.colour, color: inkOn(c.mark.colour) }} onClick={() => openCard(c)}>
              <span className="sc-wm" aria-hidden>{c.mark.letters}</span>
              <span className="sc-rank">{rank >= 0 ? `卖得最好 No.${rank + 1}` : c.b.isFeatured ? "店主推荐" : "在售"}</span>
              <span><b>{c.b.name}</b><span className="sc-tp"><Price n={c.min} from={c.from} /></span></span>
            </button>
          );
        })}</div>
      );
    })() : null;
    page = (
      <>
        {head}
        <main className="sc-wrap">
          <section className={`sc-hero${best || tiles ? "" : " solo"}`}>
            <div>
              {openLine}
              {look === "tag" ? <h1><small>欢迎光临</small><span>{name}</span></h1> : <h1>{name}</h1>}
              <p className="sc-intro">{intro}</p>
              {look === "porcelain" ? <div className="sc-cta"><button type="button" className="sc-btn solid" onClick={() => goods.current?.scrollIntoView({ behavior: "smooth" })}>浏览全部商品</button><button type="button" className="sc-btn ghost" onClick={onOrders}>查询订单</button></div> : null}
              {cards.length ? stats : null}
            </div>
            {best}{tiles}
          </section>
          {noticeBar}
          <HomeScreenTip settings={settings} className="sc-hstip" />
          {searchBox("phone")}
          <div className="sc-bar" ref={goods}>{catBar}{sortBar}</div>
          {empty ? <p className="sc-empty">{empty}</p> : (
            <div className="sc-grid">
              {shown.map((c) => look === "tag" ? (
                <button key={c.b.id} type="button" className={`sc-card${c.stock === "out" ? " isout" : ""}`} style={{ background: c.mark.colour, color: inkOn(c.mark.colour) }} onClick={() => openCard(c)}>
                  {c.b.coverUrl ? <img src={c.b.coverUrl} alt="" className="sc-cover" /> : <span className="sc-wm" aria-hidden>{c.mark.letters}</span>}
                  <span className="sc-stock">{STOCK_WORD[c.stock]}</span>
                  <span className="sc-cn">{c.b.name}</span>
                  {c.b.subtitle ? <small>{c.b.subtitle}</small> : null}
                  <span className="sc-row"><Price n={c.min} from={c.from} />{c.sold > 0 ? <span className="sc-sold">已售 {count(c.sold)}</span> : <span />}<span className="sc-go" aria-hidden>→</span></span>
                </button>
              ) : (
                <button key={c.b.id} type="button" className={`sc-card${c.stock === "out" ? " isout" : ""}`} onClick={() => openCard(c)}>
                  <span className="sc-art" style={{ background: `color-mix(in srgb, ${c.mark.colour} 11%, var(--card))` }}>
                    {c.b.coverUrl ? <img src={c.b.coverUrl} alt="" /> : <Mark card={c} size={64} />}
                    <span className={`sc-stock ${c.stock}`}>{STOCK_WORD[c.stock]}</span>
                    {ranked[0] === c && cards.length > 3 ? <span className="sc-hot">卖得最好</span> : null}
                  </span>
                  <span className="sc-body">
                    <b>{c.b.name}</b>{c.b.subtitle ? <small>{c.b.subtitle}</small> : null}
                    <span className="sc-row"><Price n={c.min} from={c.from} />{c.sold > 0 ? <span className="sc-sold">已售 {count(c.sold)}</span> : null}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </main>
      </>
    );
  }

  const notes = notesOf(spec ?? undefined);
  return (
    <div className="sc" data-look={look} data-dark={meta.dark ? "1" : "0"} style={{ ...vars, colorScheme: meta.dark ? "dark" : "light" } as React.CSSProperties}>
      {page}
      <footer className="sc-foot sc-wrap">
        <a href="#/legal/terms">服务条款</a>
        <a href="#/legal/privacy">隐私政策</a>
        <a href="#/legal/refund">退款政策</a>
        <HomeScreenLink settings={settings} className="" />
        {reportUrl() ? <a href={reportUrl()} target="_blank" rel="noreferrer">举报</a> : null}
        <BuiltWith className="sc-tech" />
      </footer>

      {open && spec ? (
        <>
          <div className="sc-scrim" onClick={() => setOpenId(null)} />
          <aside className="sc-sheet" role="dialog" aria-modal="true" aria-label={open.b.name} style={{ "--pc": open.mark.colour, "--pc-ink": inkOn(open.mark.colour) } as React.CSSProperties}>
            <div className="sc-grab" aria-hidden />
            <button type="button" className="sc-x" onClick={() => setOpenId(null)} aria-label="关闭">✕</button>
            <div className="sc-in">
              <div className="sc-head">
                {open.b.coverUrl ? <img src={open.b.coverUrl} alt="" className="sc-headimg" /> : <Mark card={open} size={58} />}
                <div><b>{open.b.name}</b>{open.b.subtitle ? <small>{open.b.subtitle}</small> : null}</div>
              </div>
              <div className="sc-meta">
                <span className={open.stock === "out" ? "" : "g"}>{STOCK_WORD[soldOut(spec) ? "out" : spec.stockLevel === "low" ? "low" : "ok"]}</span>
                {spec.soldCount > 0 ? <span>已售 {count(spec.soldCount)}</span> : null}
                {spec.saleNotice ? <span className="w">{spec.saleNotice}</span> : null}
              </div>
              <h4>选择规格</h4>
              <div className="sc-specs" role="radiogroup" aria-label="规格">
                {open.specs.map((s) => (
                  <button key={s.id} type="button" role="radio" aria-checked={s.id === spec.id} disabled={soldOut(s)} className={`sc-spec${s.id === spec.id ? " on" : ""}`} onClick={() => setSpecId(s.id)}>
                    <span>{s.name}{soldOut(s) ? <em>暂时缺货</em> : null}</span><span className="sc-sp"><s>¥</s>{money(s.priceYuan)}</span>
                  </button>
                ))}
              </div>
              {notes.length ? (
                <div className="sc-notes">
                  <button type="button" onClick={() => setNotesOpen((v) => !v)} aria-expanded={notesOpen}><span>购买须知与使用说明</span><span>{notesOpen ? "收起" : "展开"}</span></button>
                  {notesOpen ? <ul>{notes.map((l, i) => <li key={i}>{l}</li>)}</ul> : null}
                </div>
              ) : null}
            </div>
            <div className="sc-pay">
              <div><small>实付金额</small><b>¥{spec.priceYuan.toFixed(2)}</b></div>
              <button type="button" disabled={soldOut(spec)} onClick={() => setBuying(true)}>{soldOut(spec) ? "暂时缺货" : "立即购买"}</button>
            </div>
          </aside>
        </>
      ) : null}

      {buying && open && spec ? (
        <LiteCheckout key={spec.id} spec={spec} brandName={open.b.name} settings={settings} terms={data?.terms ?? {}}
          onClose={() => setBuying(false)} onClassic={() => { setBuying(false); onBuy(spec.id); }} onOrders={() => { setBuying(false); onOrders(); }} />
      ) : null}
    </div>
  );
}
