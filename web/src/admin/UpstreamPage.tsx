// 拿货: paste the 供货码 another shop's owner sent, list their goods with one click, top up the balance there.
// The U goes straight to the supplier's own address; the balance is a number their shop keeps. Server: modules/shop_supply.ts.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { Badge, Button, EmptyState, FlowSteps, Panel, Skeleton } from "./ui";

const plain = (reason: string) => reason.replace(/^[a-z_]+:\s*/, "");
type Upstream = { key: string; name: string; reachable: boolean; problem: string; balanceUsdt: string; recharge: { address: string; network: string; minRechargeUsdt: string; engineOn: boolean; chains: { chain: string; label: string }[] }; listed: number; paused: number };
type Product = { specId: number; brandName: string; specName: string; retailYuan: number; wholesalePriceUsdt: string; stockLevel: string; listedSpecId: number; listedName: string; listedPriceYuan: number; onSale: boolean; pauseReason: string };

function Catalog({ up, onDone }: { up: Upstream; onDone: () => void }) {
  const q = useQuery({ queryKey: ["admin-upstream-catalog", up.key], queryFn: () => api.adminUpstreamCatalog({ instanceKey: up.key }) });
  const [picked, setPicked] = useState<Record<number, number>>({}); // upstream spec id → the price here
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (q.isPending) return <Skeleton lines={3} />;
  if (!q.data?.ok) return <p className="adm-prod-muted">读不到对方的商品：{plain(q.data?.reason ?? "请刷新")}</p>;
  const rows = q.data.products as Product[];
  if (!rows.length) return <p className="adm-prod-muted">对方还没有能批发给你的商品（只有放卡密的商品能批发）。</p>;
  const ids = Object.keys(picked).map(Number);
  const list = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.adminUpstreamImport({ instanceKey: up.key, items: ids.map((specId) => ({ specId, priceYuan: Math.max(1, Math.round(picked[specId]!)) })) });
      setMsg(r.ok ? { ok: true, text: `上架了 ${r.created} 个，名称、图片、介绍和价格都能到「商品」里改。` } : { ok: false, text: plain(r.reason) });
      if (r.ok) { setPicked({}); onDone(); await q.refetch(); }
    } finally { setBusy(false); }
  };
  return (
    <div className="adm-pay-form">
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13.5 }} className="adm-up-table">
          <thead><tr><th style={{ width: 40 }} /><th style={{ textAlign: "left" }}>商品</th><th style={{ textAlign: "left" }}>批发价</th><th style={{ textAlign: "left" }}>对方有货吗</th><th style={{ textAlign: "left" }}>你卖多少钱（元）</th></tr></thead>
          <tbody>
            {rows.map((p) => {
              const on = picked[p.specId] !== undefined;
              return (
                <tr key={p.specId}>
                  <td>{p.listedSpecId ? null : <input type="checkbox" aria-label={`选 ${p.specName}`} checked={on} onChange={(e) => { const next = { ...picked }; if (e.target.checked) next[p.specId] = p.retailYuan; else delete next[p.specId]; setPicked(next); }} />}</td>
                  <td>{p.brandName} · {p.specName}</td>
                  <td className="adm-fig">{Number(p.wholesalePriceUsdt)} U</td>
                  <td>{p.stockLevel === "没货" ? <Badge tone="warn">没货</Badge> : p.stockLevel === "少量" ? <Badge tone="gold">少量</Badge> : <Badge tone="ok">有货</Badge>}</td>
                  <td>{p.listedSpecId
                    ? <>{p.onSale ? <Badge tone="ok">在卖</Badge> : <Badge tone="warn">已下架</Badge>} <span className="adm-fig">¥{p.listedPriceYuan}</span>{p.pauseReason ? <span className="adm-prod-muted"> {p.pauseReason}</span> : null}</>
                    : on ? <input className="adm-input" style={{ width: 110 }} type="number" min={1} aria-label={`${p.specName} 售价`} value={picked[p.specId]} onChange={(e) => setPicked({ ...picked, [p.specId]: Number(e.target.value) })} /> : <span className="adm-prod-muted">对方卖 ¥{p.retailYuan}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div><Button kind="primary" size="sm" disabled={busy || !ids.length} onClick={() => void list()}>{busy ? "正在上架…" : `上架选中的 ${ids.length} 个`}</Button></div>
      {msg ? <p role="status" className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null}
    </div>
  );
}

function Recharge({ up, onDone }: { up: Upstream; onDone: () => void }) {
  const r = up.recharge;
  const [amount, setAmount] = useState(r.minRechargeUsdt);
  const [chain, setChain] = useState(r.chains[0]?.chain ?? "");
  const [txid, setTxid] = useState("");
  const [to, setTo] = useState<{ address: string; amount: string; network: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const open = async () => {
    setMsg(null); setTo(null);
    const a = await api.adminUpstreamOpenRecharge({ instanceKey: up.key, amountUsdt: amount, chain });
    if (a.ok) setTo({ address: a.address, amount: a.amount, network: a.network }); else setMsg({ ok: false, text: plain(a.reason) });
  };
  const submit = async () => {
    setMsg(null);
    const a = await api.adminUpstreamSubmitTx({ instanceKey: up.key, txid: txid.trim(), amountUsdt: amount });
    setMsg(a.ok ? { ok: true, text: `到账了，余额 ${a.balanceUsdt} U。` } : { ok: false, text: plain(a.reason) });
    if (a.ok) { setTxid(""); onDone(); }
  };
  return (
    <div className="adm-pay-form">
      <p className="adm-prod-muted">U 直接转到对方自己的地址，平台不经手，也不担保这笔余额。余额和售后由你们两家自己负责。</p>
      {r.engineOn ? (
        <>
          <div className="adm-inst-form">
            <label className="adm-field"><span>充多少 U（最少 {r.minRechargeUsdt}）</span><input className="adm-input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
            <label className="adm-field"><span>哪条链</span><select className="adm-input" value={chain} onChange={(e) => setChain(e.target.value)}>{r.chains.map((c) => <option key={c.chain} value={c.chain}>{c.label}</option>)}</select></label>
          </div>
          <div><Button kind="outline" size="sm" onClick={() => void open()}>要转账地址</Button></div>
          {to ? <p className="adm-fig">转 <b>{to.amount} U</b>（{to.network}）到 <code style={{ wordBreak: "break-all" }}>{to.address}</code>。金额要一模一样，到账后余额自动加上。</p> : null}
        </>
      ) : r.address ? (
        <>
          <p>转到 <code style={{ wordBreak: "break-all" }}>{r.address}</code>（{r.network}），最少 {r.minRechargeUsdt} U。转完把交易哈希填在这里：</p>
          <div className="adm-inst-form">
            <label className="adm-field"><span>转了多少 U</span><input className="adm-input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
            <label className="adm-field"><span>交易哈希</span><input className="adm-input" value={txid} onChange={(e) => setTxid(e.target.value)} /></label>
          </div>
          <div><Button kind="outline" size="sm" disabled={!txid.trim()} onClick={() => void submit()}>提交</Button></div>
        </>
      ) : <p className="adm-prod-muted">对方还没设收款地址。私下转账以后，让对方在「批发商」里给你加余额。</p>}
      {msg ? <p role="status" className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null}
    </div>
  );
}

const TABLE_CSS = ".adm-up-table th,.adm-up-table td{padding:8px 10px;border-bottom:1px solid var(--adm-line,rgba(127,127,127,.2));text-align:left;white-space:nowrap}.adm-up-table th{font-weight:600;opacity:.65;font-size:12.5px}.adm-up-table td:nth-child(2){white-space:normal}";
export function UpstreamPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-upstreams"], queryFn: () => api.adminUpstreamList({}) });
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState<{ key: string; what: "goods" | "pay" } | null>(null);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["admin-upstreams"] }); };
  const connect = async () => {
    setBusy("connect"); setMsg(null);
    try {
      const r = await api.adminUpstreamConnect({ code: code.trim() });
      setMsg(r.ok ? { ok: true, text: `接好了「${r.shopName}」。在下面看对方的商品，选好就能上架。` } : { ok: false, text: plain(r.reason) });
      if (r.ok) { setCode(""); setOpen({ key: r.instanceKey, what: "goods" }); refresh(); }
    } finally { setBusy(""); }
  };
  const sync = async () => {
    setBusy("sync"); setMsg(null);
    try { const r = await api.adminUpstreamSync({}); setMsg({ ok: r.ok, text: r.ok ? `同步好了：${r.summary}` : plain(r.reason) }); refresh(); } finally { setBusy(""); }
  };
  const leave = async (u: Upstream) => {
    if (!window.confirm(`断开「${u.name}」？从它拿货的 ${u.listed} 个商品会下架，商品和订单都不会删。`)) return;
    const r = await api.adminUpstreamDisconnect({ instanceKey: u.key });
    setMsg(r.ok ? { ok: true, text: `已断开，下架了 ${r.offSale} 个商品。` } : { ok: false, text: plain(r.reason) });
    refresh();
  };
  const list = (q.data?.upstreams ?? []) as Upstream[];
  return (
    <div className="adm-prod">
      <style>{TABLE_CSS}</style>
      <div className="adm-prod-head"><div>
        <h1>拿货</h1>
        <p className="adm-prod-muted">从别的 Q站 店主那里拿货来卖，你不用自己放卡密：顾客付款后，系统用你在对方那里的余额买一张，自动发给顾客。照下面五步走。</p>
      </div></div>
      <FlowSteps name="拿货" legend steps={[
        { label: "对方给你供货码", hint: "QZS1- 开头的一串", state: list.length ? "done" : "on" },
        { label: "贴进来，点「接入」", state: list.length ? "done" : "you" },
        { label: "选商品，一键上架", hint: "改成你的名字和价格", state: "you" },
        { label: "顾客付款" },
        { label: "自动买一张发给顾客", hint: "用你在对方那里的余额", state: "auto" },
      ]} />
      <Panel>
        <div className="adm-pay-form">
          <label className="adm-field"><span>供货码（QZS1- 开头，对方在「批发商」里新建账户时会看到）</span><input className="adm-input" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} placeholder="QZS1-…" /></label>
          <div><Button kind="primary" size="sm" disabled={busy === "connect" || code.trim().length < 8} onClick={() => void connect()}>{busy === "connect" ? "正在接…" : "接入"}</Button></div>
        </div>
      </Panel>
      {msg ? <p role="status" className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null}
      {q.isPending ? <Panel><Skeleton lines={4} tall /></Panel> : !list.length ? <EmptyState text="还没有接别的店主。先找一位愿意给你供货的 Q站 店主，请他在自己后台的「批发商」里给你建个账户，把供货码发给你，再贴到上面。" /> : (
        <div style={{ display: "grid", gap: 14 }}>
          {list.map((u) => (
            <Panel key={u.key} className="adm-pay-card" aria-label={u.name}>
              <div className="adm-pay-top"><div className="adm-pay-title"><b>{u.name}</b>{u.reachable ? <Badge tone="ok">连得上</Badge> : <Badge tone="warn">{u.problem || "连不上"}</Badge>}</div></div>
              <p className="adm-fig">余额 <b>{u.balanceUsdt} U</b> · 上架 {u.listed} 个{u.paused ? <span className="adm-prod-muted">（{u.paused} 个因为没货或余额不够自动下架了）</span> : null}</p>
              <div className="adm-pay-actions">
                <Button kind="outline" size="sm" aria-expanded={open?.key === u.key && open.what === "goods"} onClick={() => setOpen(open?.key === u.key && open.what === "goods" ? null : { key: u.key, what: "goods" })}>看对方的商品</Button>
                <Button kind="outline" size="sm" aria-expanded={open?.key === u.key && open.what === "pay"} onClick={() => setOpen(open?.key === u.key && open.what === "pay" ? null : { key: u.key, what: "pay" })}>充值</Button>
                <Button kind="text" size="sm" disabled={busy === "sync"} onClick={() => void sync()}>{busy === "sync" ? "正在同步…" : "立刻同步"}</Button>
                <Button kind="text" size="sm" onClick={() => void leave(u)}>断开</Button>
              </div>
              {open?.key === u.key && open.what === "goods" ? <Catalog up={u} onDone={refresh} /> : null}
              {open?.key === u.key && open.what === "pay" ? <Recharge up={u} onDone={refresh} /> : null}
            </Panel>
          ))}
        </div>
      )}
    </div>
  );
}
