// 批发商单品定价（2026-10-23，docs/plans/批发商单品定价-开发清单.md §5）：后台「批发商」卡片上的「商品定价」。
// 每个卡券商品一行：按折扣（不填）/ 专属价（固定 USDT）/ 不卖。价格只由服务器的 wholesaleUnitPrice 算，
// 这里显示的「按折扣算」「现在」都是服务器给的。总开关关着时填的价先存着，不生效。
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { wholesalerAdminApi, type Wholesaler, type WholesalerPriceChange, type WholesalerPriceItem, type WholesalerPriceMode } from "./api";
import { confirmBox } from "./admin/dialogs"; // 后台自己的确认框（第 7 步收尾）

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";
const msgOf = (reason: string) => reason.replace(/^[a-z_]+: /, "");
const modeLabel: Record<string, string> = { discount: "按折扣", fixed: "专属价", hidden: "不卖" };
const yuan = (cents: number | null) => (cents == null ? "—" : `¥${(cents / 100).toFixed(2)}`);

type Draft = { mode: WholesalerPriceMode; priceUsdt: string; allowBelowCost: boolean };
const draftOf = (it: WholesalerPriceItem): Draft => ({ mode: it.mode, priceUsdt: it.priceUsdt ?? "", allowBelowCost: it.allowBelowCost });
const sameDraft = (a: Draft, b: Draft) => a.mode === b.mode && a.allowBelowCost === b.allowBelowCost && (a.mode !== "fixed" || Number(a.priceUsdt) === Number(b.priceUsdt));
const changeText = (c: WholesalerPriceChange["before"]) => (c.mode === "fixed" ? `专属价 ${c.priceUsdt} U${c.allowBelowCost ? "（允许低于成本）" : ""}` : modeLabel[c.mode] ?? c.mode);

export function WholesalerPricesAdmin({ wholesaler, others, onClose }: { wholesaler: Wholesaler; others: Wholesaler[]; onClose: () => void }) {
  const qc = useQueryClient();
  const queryKey = ["admin-wholesaler-prices", wholesaler.id];
  const listQ = useQuery({ queryKey, queryFn: () => wholesalerAdminApi.adminListWholesalerPrices({ id: wholesaler.id }), retry: false });
  const data = listQ.data?.ok ? listQ.data : null;
  const items = data?.items ?? [];
  const rate = Number(data?.rate ?? 0) || 0;
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState("");
  const [copyFrom, setCopyFrom] = useState(0);
  const [copyPreview, setCopyPreview] = useState<WholesalerPriceChange[] | null>(null);

  // fresh server rows replace drafts the admin has not touched
  useEffect(() => {
    if (!data) return;
    setDrafts((cur) => {
      const next: Record<number, Draft> = {};
      for (const it of data.items) {
        const d = cur[it.specId];
        next[it.specId] = d && !sameDraft(d, draftOf(it)) ? d : draftOf(it);
      }
      return next;
    });
  }, [listQ.data]);
  const refresh = async () => { await qc.invalidateQueries({ queryKey }); };
  const dirty = items.filter((it) => drafts[it.specId] && !sameDraft(drafts[it.specId]!, draftOf(it)));
  const setDraft = (specId: number, patch: Partial<Draft>) => setDrafts((cur) => ({ ...cur, [specId]: { ...(cur[specId] ?? { mode: "discount", priceUsdt: "", allowBelowCost: false }), ...patch } }));

  /** One row to the server; asks before an outlier price. Returns false when it stopped. */
  const saveRow = async (it: WholesalerPriceItem): Promise<boolean> => {
    const d = drafts[it.specId] ?? draftOf(it);
    const args = { id: wholesaler.id, specId: it.specId, mode: d.mode, ...(d.mode === "fixed" ? { priceUsdt: d.priceUsdt.trim() } : {}), allowBelowCost: d.allowBelowCost };
    let r = await wholesalerAdminApi.adminSaveWholesalerPrice(args);
    if (!r.ok && r.reason === "needs_confirm") {
      if (!await confirmBox(`「${it.specName}」专属价 ${d.priceUsdt} U，按折扣算是 ${r.discountUsdt ?? it.discountUsdt} U，差得很多（低 30% 以上或高 3 倍以上）。确定这样定价吗？`)) { setMsg(`「${it.specName}」没保存`); return false; }
      r = await wholesalerAdminApi.adminSaveWholesalerPrice({ ...args, confirmOutlier: true });
    }
    if (!r.ok) {
      setMsg(r.reason === "below_cost"
        ? `「${it.specName}」专属价低于成本（${yuan(r.costCents)}），没保存。确实要这样卖，就勾这一行的「允许低于成本」再保存。`
        : `「${it.specName}」：${msgOf(r.reason)}`);
      return false;
    }
    return true;
  };
  const run = async (tag: string, job: () => Promise<void>) => {
    setBusy(tag); setMsg("");
    try { await job(); } catch { setMsg("网络错误，请稍后重试"); }
    setBusy(""); await refresh();
  };
  const saveOne = (it: WholesalerPriceItem) => run(`row:${it.specId}`, async () => { if (await saveRow(it)) setMsg(`「${it.specName}」已保存`); });
  const saveAll = () => run("all", async () => {
    let done = 0;
    for (const it of dirty) { if (!(await saveRow(it))) return; done++; }
    setMsg(done ? `已保存 ${done} 行` : "没有改动");
  });
  const fillDiscount = () => {
    let n = 0;
    for (const it of items) if ((drafts[it.specId]?.mode ?? it.mode) === "discount") { setDraft(it.specId, { mode: "fixed", priceUsdt: it.discountUsdt }); n++; }
    setMsg(n ? `已把 ${n} 个按折扣的商品填成当前折扣价（还没保存）。检查后点「保存全部改动」。` : "没有按折扣的商品可以填");
  };
  const clearAll = async () => {
    const priced = items.filter((it) => it.mode !== "discount");
    if (priced.length === 0) { setMsg("这个批发商没有专属价或不卖的商品"); return; }
    if (!await confirmBox(`清除「${wholesaler.name}」的 ${priced.length} 个商品定价，全部回到按默认折扣？`)) return;
    void run("clear", async () => {
      for (const it of priced) {
        const r = await wholesalerAdminApi.adminSaveWholesalerPrice({ id: wholesaler.id, specId: it.specId, mode: "discount" });
        if (!r.ok) { setMsg(`「${it.specName}」：${msgOf(r.reason)}`); return; }
      }
      setDrafts({});
      setMsg(`已清除 ${priced.length} 个商品定价`);
    });
  };
  const previewCopy = () => run("copy-preview", async () => {
    if (!copyFrom) { setMsg("先选要从哪个批发商复制"); return; }
    const r = await wholesalerAdminApi.adminCopyWholesalerPrices({ fromId: copyFrom, toId: wholesaler.id, dryRun: true });
    if (!r.ok) { setMsg(msgOf(r.reason)); return; }
    setCopyPreview(r.changes);
    if (r.changes.length === 0) setMsg("两边的定价已经一样，没有要改的");
  });
  const doCopy = () => run("copy", async () => {
    const r = await wholesalerAdminApi.adminCopyWholesalerPrices({ fromId: copyFrom, toId: wholesaler.id, dryRun: false });
    if (!r.ok) { setMsg(msgOf(r.reason)); return; }
    setCopyPreview(null); setDrafts({});
    setMsg(`已复制，改了 ${r.changes.length} 行`);
  });
  const setUnpriced = (mode: "discount" | "hidden") => run("unpriced", async () => {
    const r = await wholesalerAdminApi.adminSetWholesalerUnpricedMode({ id: wholesaler.id, mode });
    setMsg(r.ok ? "已保存没定价商品的规则" : msgOf(r.reason));
  });

  /** What the row sells at once the switch is on, from the draft the admin is looking at. */
  const preview = (it: WholesalerPriceItem): { usdt: number | null; note: string } => {
    const d = drafts[it.specId] ?? draftOf(it);
    if (d.mode === "hidden") return { usdt: null, note: "不卖" };
    if (d.mode === "discount") return data?.unpricedMode === "hidden" ? { usdt: null, note: "不卖（没定价的商品不卖）" } : { usdt: Number(it.discountUsdt), note: "" };
    const v = Number(d.priceUsdt);
    return Number.isFinite(v) && v > 0 ? { usdt: v, note: "" } : { usdt: null, note: "填专属价" };
  };

  const cell = "md:px-2";
  const small = "text-[10.5px] font-bold text-white/40 md:hidden";
  return (
    <section className="mt-5 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-[16px] font-black" style={{ color: GOLD_HI }}>商品定价 · {wholesaler.name}</h2>
        <button type="button" onClick={onClose} className="flex-none text-[12px] font-bold text-white/50">关闭</button>
      </div>
      <p className="mt-1 text-[11.5px] leading-relaxed text-white/50">每个商品可以：按默认折扣 {wholesaler.discountPct}% 算（不填）、定一个固定的 USDT 专属价（不跟汇率变）、或者不卖给这个批发商。改了马上生效；批发商下单时带了旧价格会被拒单，不会按新价扣钱。专属价低于成本存不了，除非勾「允许低于成本」。</p>
      {listQ.isPending ? <p className="mt-3 text-[12px] text-white/45">读取中…</p> : null}
      {listQ.isError || (listQ.data && !listQ.data.ok) ? <p className="mt-3 rounded-[14px] border border-red-400/30 bg-red-500/10 p-3 text-[12px] text-red-200">商品定价加载失败：{listQ.data ? msgOf(listQ.data.reason) : "请刷新后重试"}</p> : null}
      {data && !data.enabled ? <p className="mt-3 rounded-[14px] border border-amber-300/40 bg-amber-400/10 p-3 text-[12px] font-bold text-amber-100">总开关关着，填的价暂不生效：现在所有商品都按默认折扣卖。总开关在上面「批发设置」里。</p> : null}
      {msg ? <p role="status" aria-live="polite" className="mt-3 text-[12px] font-semibold" style={{ color: GOLD_HI }}>{msg}</p> : null}
      {data ? (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-white/70">
            <label className="flex items-center gap-2"><span className="font-bold text-white/55">没定价的商品：</span>
              <select aria-label="没定价的商品怎么卖" disabled={!!busy} value={data.unpricedMode} onChange={(e) => void setUnpriced(e.target.value === "hidden" ? "hidden" : "discount")} className="rounded-[10px] border border-white/15 bg-black/40 px-2 py-1.5 text-[12px] text-white">
                <option value="discount">按默认折扣 {data.discountPct}% 卖</option>
                <option value="hidden">不卖</option>
              </select>
            </label>
            <span className="text-white/40">汇率 {data.rate}（约合人民币按这个算）</span>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={!!busy} onClick={fillDiscount} className="rounded-full border border-white/20 px-4 py-2 text-[12px] font-bold text-white/75 disabled:opacity-40">按当前折扣价填入</button>
            <button type="button" disabled={!!busy || dirty.length === 0} onClick={() => void saveAll()} className="rounded-full px-4 py-2 text-[12px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{busy === "all" ? "保存中…" : `保存全部改动${dirty.length ? `（${dirty.length}）` : ""}`}</button>
            <button type="button" disabled={!!busy} onClick={clearAll} className="rounded-full border border-red-400/45 px-4 py-2 text-[12px] font-bold text-red-300 disabled:opacity-40">清除</button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
            <span className="font-bold text-white/55">从另一个批发商复制：</span>
            <select aria-label="从哪个批发商复制定价" value={copyFrom} onChange={(e) => { setCopyFrom(Number(e.target.value)); setCopyPreview(null); }} className="rounded-[10px] border border-white/15 bg-black/40 px-2 py-1.5 text-[12px] text-white">
              <option value={0}>选择批发商</option>
              {others.filter((o) => o.id !== wholesaler.id).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            <button type="button" disabled={!!busy || !copyFrom} onClick={() => void previewCopy()} className="rounded-full border px-3.5 py-1.5 text-[11.5px] font-bold disabled:opacity-40" style={{ borderColor: GOLD, color: GOLD_HI }}>先看会改哪些</button>
          </div>
          {copyPreview && copyPreview.length > 0 ? (
            <div className="mt-2 rounded-[14px] border border-white/15 bg-black/30 p-3 text-[12px] text-white/75">
              <p className="font-bold text-white/85">复制后会改这 {copyPreview.length} 行（这个批发商的定价会变得和来源一样）：</p>
              <ul className="mt-1.5 space-y-1">
                {copyPreview.map((c) => <li key={c.specId}>{c.specName}：{changeText(c.before)} → <b className="text-white">{changeText(c.after)}</b></li>)}
              </ul>
              <div className="mt-2 flex gap-2">
                <button type="button" disabled={!!busy} onClick={() => void doCopy()} className="rounded-full px-4 py-1.5 text-[12px] font-black text-black disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>确认复制</button>
                <button type="button" onClick={() => setCopyPreview(null)} className="rounded-full border border-white/20 px-4 py-1.5 text-[12px] font-bold text-white/70">取消</button>
              </div>
            </div>
          ) : null}

          <div className="mt-4 hidden gap-2 border-b border-white/10 pb-2 text-[11px] font-bold text-white/45 md:grid md:grid-cols-[minmax(0,1.5fr)_minmax(0,0.7fr)_minmax(0,0.8fr)_minmax(0,0.7fr)_minmax(0,1.5fr)_minmax(0,0.9fr)_minmax(0,1.1fr)_auto]">
            <span className={cell}>商品</span><span className={cell}>零售价¥</span><span className={cell}>按折扣算 U</span><span className={cell}>成本¥</span><span className={cell}>专属价 U</span><span className={cell}>状态</span><span className={cell}>约合¥ / 毛利</span><span />
          </div>
          <div className="mt-2 space-y-2 md:space-y-0">
            {items.map((it) => {
              const d = drafts[it.specId] ?? draftOf(it);
              const changed = !sameDraft(d, draftOf(it));
              const p = preview(it);
              const cny = p.usdt != null && rate > 0 ? p.usdt * rate : null;
              const margin = cny != null && it.costCents != null ? cny - it.costCents / 100 : null;
              return (
                <div key={it.specId} className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-[14px] border border-white/10 bg-black/30 p-3 text-[12px] text-white/80 md:grid-cols-[minmax(0,1.5fr)_minmax(0,0.7fr)_minmax(0,0.8fr)_minmax(0,0.7fr)_minmax(0,1.5fr)_minmax(0,0.9fr)_minmax(0,1.1fr)_auto] md:items-center md:gap-2 md:rounded-none md:border-0 md:border-b md:bg-transparent md:px-0 md:py-2.5">
                  <div className={`col-span-2 md:col-span-1 ${cell}`}>
                    <p className="font-bold text-white">{it.specName}</p>
                    <p className="text-[10.5px] text-white/40">{it.updatedAt ? `改于 ${new Date(it.updatedAt).toLocaleString()}` : ""}{it.liveKind === "below_cost" ? <span className="ml-1 text-red-300">低于成本，暂停卖</span> : null}{data.enabled ? null : it.mode !== "discount" ? <span className="ml-1 text-amber-200">开关关着，现在按折扣</span> : null}</p>
                  </div>
                  <div className={cell}><span className={small}>零售价 </span>¥{it.priceYuan}</div>
                  <div className={cell}><span className={small}>按折扣算 </span>{it.discountUsdt} U</div>
                  <div className={cell}><span className={small}>成本 </span>{yuan(it.costCents)}</div>
                  <div className={`col-span-2 md:col-span-1 ${cell}`}>
                    <input aria-label={`${it.specName} 专属价 USDT`} inputMode="decimal" value={d.mode === "fixed" ? d.priceUsdt : ""} placeholder={d.mode === "hidden" ? "不卖" : "不填 = 按折扣"} disabled={d.mode === "hidden"} onChange={(e) => setDraft(it.specId, { mode: e.target.value.trim() ? "fixed" : "discount", priceUsdt: e.target.value })} className="w-full rounded-[10px] border border-white/15 bg-black/40 px-2.5 py-1.5 text-[12.5px] text-white disabled:opacity-40" />
                    {d.mode === "fixed" ? <label className="mt-1 flex items-center gap-1.5 text-[10.5px] text-white/55"><input type="checkbox" checked={d.allowBelowCost} onChange={(e) => setDraft(it.specId, { allowBelowCost: e.target.checked })} />允许低于成本</label> : null}
                  </div>
                  <div className={cell}>
                    <select aria-label={`${it.specName} 定价状态`} value={d.mode} onChange={(e) => { const mode = e.target.value as WholesalerPriceMode; setDraft(it.specId, mode === "fixed" ? { mode, priceUsdt: d.priceUsdt || it.discountUsdt } : { mode }); }} className="w-full rounded-[10px] border border-white/15 bg-black/40 px-2 py-1.5 text-[12px] text-white">
                      <option value="discount">按折扣</option>
                      <option value="fixed">专属价</option>
                      <option value="hidden">不卖</option>
                    </select>
                  </div>
                  <div className={cell}>
                    <span className={small}>约合 / 毛利 </span>
                    {cny != null ? <span>¥{cny.toFixed(2)}{margin != null ? <span className={margin < 0 ? "ml-1 font-bold text-red-300" : "ml-1 text-emerald-300"}>{margin < 0 ? "亏" : "赚"} ¥{Math.abs(margin).toFixed(2)}</span> : null}</span> : <span className="text-white/45">{p.note}</span>}
                  </div>
                  <div className={`col-span-2 md:col-span-1 ${cell}`}>
                    <button type="button" disabled={!!busy || !changed} onClick={() => void saveOne(it)} className="w-full rounded-full border px-3.5 py-1.5 text-[11.5px] font-bold disabled:opacity-30 md:w-auto" style={{ borderColor: GOLD, color: GOLD_HI }}>{busy === `row:${it.specId}` ? "保存中…" : "保存"}</button>
                  </div>
                </div>
              );
            })}
            {items.length === 0 ? <p className="text-[12px] text-white/45">还没有卡券商品（只有卡密库存发货的商品能批发）。</p> : null}
          </div>
        </>
      ) : null}
    </section>
  );
}
