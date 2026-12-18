// 货源平台 › 用在哪些商品.
// The owner picks one of the supplier's goods for each of their products, and how it comes in: into the product's 卡密库存 with
// 快没了自动补 (the customer gets a code at once), or bought for every paid order. The same choice is on the 商品 page (怎么发货);
// both call adminSupplyBind (server/src/modules/supply_bind.ts), and what is set is read back from the pool and the 发货方式.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { confirmBox } from "./dialogs";
import { Badge, Button, Field, Panel, PanelHead, RadioCards } from "./ui";

const plain = (reason: string) => reason.replace(/^[a-z_]+:\s*/, "");
export type SupplyProduct = { id: string; name: string; price: number | null; currency: string; stock: number | null; auto: boolean };
export type SupplyMode = "pool" | "order";

export function useSupplyBindings(enabled = true) {
  return useQuery({ queryKey: ["admin-supply-bindings"], queryFn: () => api.adminSupplyBindings({}), enabled });
}
export function useSupplyCatalog(key: string) {
  return useQuery({ queryKey: ["admin-supply-catalog", key], queryFn: () => api.adminSupplyCatalog({ key, refresh: false }), enabled: !!key, staleTime: 60_000 });
}
/** what the supplier's price is in 元: a price in 元 as it is, anything else (U, USD, no currency) at the shop's own USDT rate */
export function costYuan(p: SupplyProduct | undefined, usdtRate: number): number | null {
  if (!p || p.price == null) return null;
  return /cny|rmb|元/i.test(p.currency) ? p.price : p.price * (usdtRate || 7);
}
const priceText = (p: SupplyProduct) => (p.price == null ? "" : `${p.price}${p.currency ? ` ${p.currency}` : ""}`);
export function productLabel(p: SupplyProduct): string {
  return [p.name === p.id ? p.id : `${p.name}（${p.id}）`, p.price != null ? `对方价 ${priceText(p)}` : "", p.stock != null ? `库存 ${p.stock}` : "", p.auto ? "" : "要邮箱激活，不能自动进货"].filter(Boolean).join(" · ");
}

/** One of the supplier's goods: picked from their list, or typed when the list can't be had. */
export function SupplyProductSelect({ instanceKey, value, onChange, label, priceYuan, usdtRate }: { instanceKey: string; value: string; onChange: (id: string) => void; label: string; priceYuan?: number; usdtRate: number }) {
  const cat = useSupplyCatalog(instanceKey);
  const list = cat.data?.ok ? cat.data.products : [];
  const picked = list.find((p) => p.id === value);
  const cost = costYuan(picked, usdtRate);
  const warn = picked && !picked.auto ? "这个商品要邮箱激活，平台不会自动发，选别的" : cost != null && priceYuan != null && priceYuan > 0 && cost >= priceYuan ? `对方价约 ¥${cost.toFixed(2)}，不比你的售价 ¥${priceYuan} 便宜，卖一单亏一单` : picked?.stock === 0 ? "对方这个商品现在没货" : "";
  return (
    <span className="adm-supply-pick">
      {cat.isPending ? <select className="adm-input" aria-label={label} disabled><option>正在问对方有哪些商品…</option></select>
        : list.length ? (
          <select className="adm-input" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="">选对方的商品</option>
            {value && !picked ? <option value={value}>{value}（对方列表里没有了）</option> : null}
            {list.map((p) => <option key={p.id} value={p.id} disabled={!p.auto}>{productLabel(p)}</option>)}
          </select>
        ) : <input className="adm-input" aria-label={label} value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder="对方的商品编号" />}
      {cat.data && !cat.data.ok ? <span className="adm-prod-muted">{plain(cat.data.reason)}，商品编号可以自己填</span> : null}
      {warn ? <span className="adm-prod-warn">{warn}</span> : null}
    </span>
  );
}

type Binding = { instanceKey: string; instanceName: string; mode: SupplyMode; productId: string; autoRestock: boolean; lowStockThreshold: number; restockQuantity: number };
/** a batch whose outcome is unclear (第 10 次核对 J): again = the system asks the supplier again by itself (ProdSeller's own address) */
export type RestockDoubt = { taskId: number; qty: number; at: number; why: string; again: boolean };
type SpecInfo = { specId: number; brandName: string; specName: string; priceYuan: number; sellable: boolean; inventoryMode: string; poolId: number; available: number; other: string; binding: Binding | null; doubt: RestockDoubt | null };

/**
 * 第 10 次核对 J (2026-11-11): a restock batch that may have been charged. The system doesn't buy again by itself (a platform an owner brought may
 * not know the order number and sell a second batch); the owner looks in the supplier's back office and says what happened. Used here and on
 * the 卡密库存 page (adminSettleRestockTask).
 */
export function RestockDoubtNote({ doubt, platform, onDone, className = "adm-prod-warn" }: { doubt: RestockDoubt; platform: string; onDone: (msg: { ok: boolean; text: string }) => void; className?: string }) {
  const [busy, setBusy] = useState(false);
  const settle = async (outcome: "not_charged" | "charged") => {
    const ok = await confirmBox(outcome === "not_charged"
      ? `确定「${platform}」后台没有这一单、也没扣钱吗？点了以后，库存少了会照常自动进货。`
      : `确定「${platform}」扣了这一单的钱吗？点了以后这次算进过货。对方后台给的卡密，请在「卡密库存」里导入。`);
    if (!ok) return;
    setBusy(true);
    const r = await api.adminSettleRestockTask({ taskId: doubt.taskId, outcome });
    setBusy(false);
    onDone({ ok: r.ok, text: plain(r.reason) });
  };
  return (
    <div className={className} role="note">
      <b>上一次进货（#{doubt.taskId}，{doubt.qty} 张）结果不明</b>：{doubt.why}。对方可能已经扣了钱。
      {doubt.again ? "系统会用同一个单号再问对方，不会多扣；" : "系统不会自己再买，免得扣两次钱；"}请到「{platform}」后台查一下有没有这一单，然后选：
      <span className="adm-supply-actions">
        <Button kind="outline" size="sm" disabled={busy} onClick={() => void settle("not_charged")}>对方没扣钱</Button>
        <Button kind="outline" size="sm" disabled={busy} onClick={() => void settle("charged")}>对方扣了钱</Button>
      </span>
    </div>
  );
}
const specLabel = (s: SpecInfo) => [s.brandName, s.specName].filter(Boolean).join(" · ");
const MODE_OPTIONS: { value: SupplyMode; label: string; hint: string }[] = [
  { value: "pool", label: "放进我的卡密库存，快没了自动补", hint: "推荐：先进一批，顾客付款马上发；剩的少了自动再进" },
  { value: "order", label: "每单直接从平台买", hint: "不囤货：顾客付款后才向平台买一张发给顾客；平台没货或没钱时这一单要你处理" },
];

/** 用在哪些商品, under one started platform on the 货源 page */
export function SupplyBindPanel({ instanceKey, instanceName }: { instanceKey: string; instanceName: string }) {
  const qc = useQueryClient();
  const b = useSupplyBindings();
  const [form, setForm] = useState<{ specId: number; productId: string; mode: SupplyMode; below: number; qty: number } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; specId?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const specs: SpecInfo[] = b.data?.ok ? b.data.specs : [];
  const usdtRate = b.data?.usdtRate ?? 7;
  const mine = specs.filter((s) => s.binding?.instanceKey === instanceKey);
  const refresh = () => { for (const k of ["admin-supply-bindings", "admin-voucher-pools", "admin-specs-all", "admin-supply-sources", "admin-fulfillment-methods"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const chosen = form ? specs.find((s) => s.specId === form.specId) : undefined;

  const save = async () => {
    if (!form || !form.specId || !form.productId) return;
    setBusy(true); setMsg(null);
    const r = await api.adminSupplyBind({ key: instanceKey, specId: form.specId, mode: form.mode, productId: form.productId, lowStockThreshold: form.below, restockQuantity: form.qty });
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: plain(r.reason) }); return; }
    setMsg({ ok: true, specId: form.mode === "pool" ? form.specId : undefined, text: form.mode === "pool" ? `已接好「${chosen ? specLabel(chosen) : ""}」。${r.queued ? `库存少于 ${form.below} 张，15 分钟内会自动进 ${form.qty} 张；想马上进，点下面的「现在进一批」。` : "库存少了会自动补。"}` : `已接好「${chosen ? specLabel(chosen) : ""}」：以后每单付款后自动从「${instanceName}」买一张发给顾客。` });
    setForm(null); refresh();
  };
  const stop = async (s: SpecInfo) => {
    setBusy(true); setMsg(null);
    const r = await api.adminSupplyBind({ key: instanceKey, specId: s.specId, mode: "off" });
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: r.reason === "off_manual" ? `「${specLabel(s)}」不再从这个平台买，改成人工发货了` : `「${specLabel(s)}」不再自动补货，库存里已有的卡密照常卖` } : { ok: false, text: plain(r.reason) });
    refresh();
  };
  const buyNow = async (specId: number) => {
    setBusy(true);
    const r = await api.adminTriggerRestock({ specId, runNow: true });
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: r.bought ? "进货成功，卡密已经放进库存" : plain(r.reason) === "already_pending" ? "已经在补货了，稍等一下" : plain(r.reason) } : { ok: false, text: plain(r.reason) });
    refresh();
  };

  return (
    <div className="adm-supply" aria-label={`${instanceName} 用在哪些商品`}>
      <div className="adm-supply-head"><b>用在哪些商品</b><span className="adm-prod-muted">选你的商品，再选对方的哪个商品</span></div>
      {msg ? <p role="status" className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}{msg.specId ? <> <Button kind="outline" size="sm" disabled={busy} onClick={() => void buyNow(msg.specId!)}>现在进一批</Button></> : null}</p> : null}
      {mine.length ? (
        <div className="adm-supply-list">
          {mine.map((s) => (
            <div key={s.specId} className="adm-supply-row">
              <span className="adm-supply-name"><b>{specLabel(s)}</b><span className="adm-prod-muted">售价 ¥{s.priceYuan} · 对方商品 {s.binding!.productId}</span></span>
              <span>{s.binding!.mode === "pool" ? <Badge tone={s.doubt ? "warn" : "ok"}>卡密库存 {s.available} 张 · 少于 {s.binding!.lowStockThreshold} 张补 {s.binding!.restockQuantity} 张</Badge> : <Badge>每单直接买</Badge>}</span>
              {s.doubt ? <RestockDoubtNote doubt={s.doubt} platform={instanceName} onDone={(m) => { setMsg(m); refresh(); }} /> : null}
              <span className="adm-supply-actions">
                {s.binding!.mode === "pool" && !s.doubt ? <Button kind="text" size="sm" disabled={busy} onClick={() => void buyNow(s.specId)}>现在进一批</Button> : null}
                <Button kind="text" size="sm" disabled={busy} onClick={() => setForm({ specId: s.specId, productId: s.binding!.productId, mode: s.binding!.mode, below: s.binding!.lowStockThreshold, qty: s.binding!.restockQuantity })}>改</Button>
                <Button kind="text" size="sm" disabled={busy} onClick={() => void stop(s)}>不用了</Button>
              </span>
            </div>
          ))}
        </div>
      ) : !form ? <p className="adm-prod-muted">还没有商品用它。点下面的「接一个商品」。</p> : null}
      {form ? (
        <Panel className="adm-supply-form">
          <PanelHead title={form.specId && mine.some((s) => s.specId === form.specId) ? "改这个商品" : "接一个商品"} />
          <div className="adm-prod-grid">
            <Field label="我的商品">{(id) => (
              <select id={id} className="adm-input" value={form.specId || ""} onChange={(e) => { const sid = Number(e.target.value); const sp = specs.find((x) => x.specId === sid); setForm({ ...form, specId: sid, productId: sp?.binding?.instanceKey === instanceKey ? sp.binding.productId : form.productId }); }}>
                <option value="">选一个商品规格</option>
                {specs.map((s) => <option key={s.specId} value={s.specId} disabled={!!s.other}>{specLabel(s)} · ¥{s.priceYuan}{s.other ? `（${s.other}）` : s.binding && s.binding.instanceKey !== instanceKey ? `（现在接的是「${s.binding.instanceName}」，保存后换成这个）` : ""}</option>)}
              </select>
            )}</Field>
            <Field label="对方的哪个商品">{() => <SupplyProductSelect instanceKey={instanceKey} value={form.productId} onChange={(v) => setForm({ ...form, productId: v })} label="对方的商品" priceYuan={chosen?.priceYuan} usdtRate={usdtRate} />}</Field>
          </div>
          <RadioCards name="怎么进货" value={form.mode} onChange={(v) => setForm({ ...form, mode: v })} options={MODE_OPTIONS} />
          {form.mode === "pool" ? (
            <p className="adm-supply-line">库存少于 <input className="adm-input adm-fig" aria-label="少于几张时补货" type="number" min={1} value={form.below} onChange={(e) => setForm({ ...form, below: Math.max(1, Math.floor(Number(e.target.value)) || 1) })} /> 张时，自动进 <input className="adm-input adm-fig" aria-label="每次进几张" type="number" min={1} max={1000} value={form.qty} onChange={(e) => setForm({ ...form, qty: Math.min(1000, Math.max(1, Math.floor(Number(e.target.value)) || 1)) })} /> 张。<span className="adm-prod-muted">每个商品一天最多自动进 3 次；有一次结果不明就先停下等你核对。</span></p>
          ) : chosen && chosen.available > 0 ? <p className="adm-prod-warn">这个商品的卡密库存里还有 {chosen.available} 张：先卖完，或者选「放进我的卡密库存」。</p> : null}
          {chosen?.inventoryMode !== "pool" && form.mode === "pool" && chosen ? <p className="adm-prod-muted">这个商品现在是「{chosen.inventoryMode === "unlimited" ? "人工发货" : "不限库存"}」，保存后改成「自动发卡密」。</p> : null}
          <div className="adm-pay-actions">
            <Button kind="primary" disabled={busy || !form.specId || !form.productId} onClick={() => void save()}>{busy ? "保存中…" : "保存"}</Button>
            <Button kind="text" onClick={() => setForm(null)}>不改了</Button>
          </div>
        </Panel>
      ) : <Button kind="outline" size="sm" onClick={() => { setMsg(null); setForm({ specId: 0, productId: "", mode: "pool", below: 10, qty: 30 }); }}>＋ 接一个商品</Button>}
    </div>
  );
}

/** 独角数卡 Next 站点对接: https://对方域名/api/v1/upstream exactly (as supplier_dialects.ts dialectFor; a trailing slash is fine) */
export function isDujiaoNextUrl(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return u.protocol === "https:" && !u.search && !u.hash && u.pathname.replace(/\/+$/, "") === "/api/v1/upstream";
  } catch { return false; }
}

/** 异次元发卡 店铺对接: https://对方域名/shared exactly (as supplier_dialects.ts dialectFor) */
export function isYiciyuanUrl(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return u.protocol === "https:" && !u.search && !u.hash && u.pathname.replace(/\/+$/, "") === "/shared";
  } catch { return false; }
}

/** What another supplier's API has to look like to be connected by its address (the ProdSeller protocol), for the owner to send them. */
export function SupplyProtocolNote() {
  return (
    <details className="adm-supply-protocol">
      <summary>对方的接口要满足什么（可以发给对方看）</summary>
      <ul>
        <li>请求头 <code>X-API-Key: 你的钥匙</code>，地址是 https，比如 <code>https://对方域名/v1</code></li>
        <li><code>GET /products</code>：商品列表，每个商品有 <code>id</code>，最好也有 <code>name</code>、<code>price</code>、<code>stock</code></li>
        <li><code>GET /products/商品id</code>：一个商品</li>
        <li><code>POST /orders</code>，内容 <code>{"{"}"productId", "quantity"{"}"}</code>，带 <code>Idempotency-Key</code> 防重复；回答 <code>deliveredKeys</code>（卡密列表）。没钱回 402，没货回 409</li>
      </ul>
      <p>已经写好对接、直接填对方网址就能用的：eklas（<code>https://api.eklas.dev/v1</code>）、CupponHub（<code>https://cupponhub.shop/reseller/api/</code>）、VenteBot（<code>https://batman.sarl/api/reseller</code>），还有用独角数卡 Next 开的店（<code>https://对方域名/api/v1/upstream</code>，API Key 和 Secret 都要填）、用异次元发卡开的店（<code>https://对方域名/shared</code>，商户 ID 和商户密钥两个都填）。</p>
      <p>对方的接口不一样（比如要签名、地址不同）：把对方的接口文档发给平台，平台写好对接后就能接。</p>
    </details>
  );
}
