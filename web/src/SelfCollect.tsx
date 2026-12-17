// 合作分站自有收款 · 前台和合作后台 (L5, docs/refactor/phase5-self-collect.md)。
// - SelfCollectChooser：下单页「店主收款」的付款方式（只在合作伙伴自己的网站上、总开关打开、店主余额够时出现）
// - SelfCollectPayPanel：下单后的付款页（收款码 / USDT / 支付宝 / 聚合收款）
// - SelfCollectOrderExtras：查订单里的收款码和「投诉店主」
// - AgentSelfCollectTab + useAgentSelfCollectVisible：合作后台「自有收款」一页（收款设置、待确认收款、余额和流水、对账单、投诉）
// 总开关关着时这些组件什么都不显示。
import { useEffect, useState } from "react";
import { api, alipayCreatePayment, xunhuCreatePayment, zpayCreatePayment } from "./api";
import { tz } from "./i18n";

const GOLD = "var(--xp-gold)";
const yuan = (fen: number) => `¥${(fen / 100).toFixed(2)}`;
const msgOf = (reason: string) => reason.replace(/^[a-z_]+: /, "");
const when = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false }) : "—");
const card = "rounded-[22px] border-2 border-[#dde4ef] bg-white p-4";
const input = "mt-1 w-full rounded-[14px] border-2 border-[#dde4ef] bg-white px-3 py-2 text-[13px] font-semibold";
const darkBtn = "jelly-press rounded-full border-[2.5px] border-black bg-black px-4 py-2 text-[13px] font-black text-white disabled:opacity-50";
const lightBtn = "jelly-press rounded-full border-2 border-[#dde4ef] bg-white px-4 py-2 text-[12.5px] font-black text-[#43536e] disabled:opacity-50";
const goldBtnStyle = { background: "var(--xp-btn-bg)", color: "var(--xp-btn-text)", borderColor: "var(--xp-btn-border)", boxShadow: "var(--xp-btn-shadow)" };
const agentKey = () => (typeof window === "undefined" ? "" : window.sessionStorage.getItem("sa-agent-key") ?? "");

// ---- storefront ------------------------------------------------------------------------------------

/** The seller's own methods, as extra choices under the product's payment options. */
export function SelfCollectChooser(props: { enabled: boolean; items: { specId: number; quantity: number }[]; amountFen: number; agentRef?: string; email?: string; value: string | null; onChange: (m: string | null) => void }) {
  const [methods, setMethods] = useState<{ method: string; label: string }[]>([]);
  const key = JSON.stringify([props.items, props.amountFen, props.agentRef, props.enabled]);
  useEffect(() => {
    if (!props.enabled) { setMethods([]); return; }
    let off = false;
    api.scCheckoutMethods({ items: props.items, amountFen: Math.round(props.amountFen), agentRef: props.agentRef, email: props.email })
      .then((r) => { if (!off) setMethods(r.ok ? r.methods : []); })
      .catch(() => { if (!off) setMethods([]); });
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => { if (props.value && !methods.some((m) => m.method === props.value)) props.onChange(null); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [methods]);
  if (methods.length === 0) return null;
  return (
    <div className="mt-2.5 space-y-2.5">
      <p className="text-[12px] font-bold text-[#6b7690]">{tz("店主收款（钱直接付给本店店主）")}</p>
      {methods.map((m) => {
        const on = props.value === m.method;
        return (
          <button key={m.method} type="button" aria-label={m.label} onClick={() => props.onChange(m.method)}
            className="jelly-press xp-opt w-full rounded-[22px] border-[2.5px] p-4 text-left" data-on={on}
            style={on ? { borderColor: GOLD, background: "var(--xp-selected-bg)" } : { borderColor: "#dbe3ef", background: "var(--xp-surface)" }}>
            <span className="flex items-center justify-between"><span className="font-display text-[15px] font-black">{tz(m.label)}</span>
              <span className="text-[12px] font-bold text-[#6b7690]">{m.method.startsWith("qr_") ? tz("扫码付款 · 店主确认") : m.method === "usdt" ? tz("转账后自动确认") : tz("跳转付款 · 自动确认")}</span></span>
          </button>
        );
      })}
    </div>
  );
}

type PayInfo = Awaited<ReturnType<typeof api.scOrderPayInfo>>;

/** After a self-collected order is created: how to pay the seller. */
export function SelfCollectPayPanel(props: { orderId: string; email: string; password: string; onOpenUsdt: () => void; onViewOrder: () => void }) {
  const [info, setInfo] = useState<PayInfo | null>(null);
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => api.scOrderPayInfo({ orderId: props.orderId, email: props.email, lookupPassword: props.password }).then(setInfo).catch(() => setMsg(tz("网络错误，请检查网络后重试")));
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [props.orderId]);
  const goPay = async () => {
    if (!info) return;
    setBusy(true); setMsg("");
    try {
      const base = { orderId: props.orderId, email: props.email, lookupPassword: props.password };
      const method = info.paymentMethod;
      const r = method === "alipay_wap" ? await alipayCreatePayment(base) : method === "zpay" ? await zpayCreatePayment({ ...base, payType: "alipay" }) : await xunhuCreatePayment(base);
      if (r.ok && r.payUrl) window.location.href = r.payUrl;
      else setMsg(msgOf(r.reason ?? "") || tz("暂时不能付款，请稍后再试"));
    } catch { setMsg(tz("网络错误，请检查网络后重试")); }
    setBusy(false);
  };
  const saveNote = async () => {
    if (!note.trim()) return;
    const r = await api.scSubmitPayerNote({ orderId: props.orderId, email: props.email, lookupPassword: props.password, note: note.trim() });
    setMsg(r.ok ? tz("已告诉店主，店主核对后就会发货") : msgOf(r.reason));
  };
  if (!info) return <div className={`mt-5 ${card}`}><p className="text-[13px] text-[#6b7690]">{msg || tz("正在加载付款信息…")}</p></div>;
  const qr = info.method.startsWith("qr_");
  return (
    <div className={`mt-5 ${card} space-y-3`}>
      <h2 className="font-display text-[18px] font-black">{tz("订单已创建，请付款给店主")}{info.storeName ? ` · ${info.storeName}` : ""}</h2>
      <p className="font-display text-[22px] font-black">¥{info.amountYuan}</p>
      {qr ? (
        info.waiting ? (
          <>
            <p className="text-[13px] leading-relaxed text-[#43536e]">{tz("用")}{info.method === "qr_wechat" ? tz("微信") : tz("支付宝")}{tz("扫下面的收款码，付上面的金额。店主确认收到后自动发货（24 小时内不确认会自动取消）。")}</p>
            {info.imageUrl ? <img src={info.imageUrl} alt={tz("店主收款码")} className="mx-auto max-h-[320px] w-auto rounded-[16px] border-2 border-[#dde4ef]" /> : null}
            <p className="text-[13px] font-bold">{tz("收款人")}：{info.payeeName}</p>
            <label className="block text-[12.5px] font-bold text-[#43536e]">{tz("付款后填你的付款人名字或付款单号后 4 位（方便店主核对）")}
              <input className={input} value={note} onChange={(e) => setNote(e.target.value)} placeholder={info.payerNote || tz("例如：张*三 或 尾号 1234")} maxLength={100} />
            </label>
            <button type="button" className={darkBtn} onClick={() => void saveNote()}>{tz("我已付款")}</button>
          </>
        ) : <p className="text-[13px] text-[#43536e]">{tz("店主已处理这笔付款，可以去查订单看进度。")}</p>
      ) : info.method === "usdt" ? (
        <button type="button" onClick={props.onOpenUsdt} className="jelly-press w-full rounded-full border-[2.5px] py-3 text-[14.5px] font-black" style={goldBtnStyle}>{tz("打开 USDT 付款")}</button>
      ) : (
        <button type="button" disabled={busy} onClick={() => void goPay()} className="jelly-press w-full rounded-full border-[2.5px] py-3 text-[14.5px] font-black disabled:opacity-50" style={goldBtnStyle}>{busy ? tz("正在跳转…") : tz("去支付")}</button>
      )}
      {msg ? <p role="status" className="text-[12.5px] font-semibold text-[#43536e]">{msg}</p> : null}
      <p className="text-[11.5px] leading-relaxed text-[#6b7690]">{tz("这笔订单由店主收款、平台发货。收到的货有问题、店主不处理，可以在「查订单」里投诉，平台会从店铺保证金里赔付。")}</p>
      <button type="button" onClick={props.onViewOrder} className="jelly-press w-full rounded-full border-[2.5px] border-black bg-black py-3 text-[14px] font-black text-white">{tz("去查订单")}</button>
    </div>
  );
}

/** In the order lookup: the QR code of a waiting order, and the complaint form. Nothing for other orders. */
export function SelfCollectOrderExtras(props: { enabled: boolean; orderId: string; email: string; password: string }) {
  const [info, setInfo] = useState<PayInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => {
    if (!props.enabled || !props.email || !props.password) return;
    let off = false;
    api.scOrderPayInfo({ orderId: props.orderId, email: props.email, lookupPassword: props.password }).then((r) => { if (!off) setInfo(r); }).catch(() => undefined);
    return () => { off = true; };
  }, [props.enabled, props.orderId, props.email, props.password]);
  if (!info?.ok || !info.selfCollect) return null;
  const file = async () => {
    const r = await api.scFileComplaint({ orderId: props.orderId, email: props.email, lookupPassword: props.password, reason: reason.trim() });
    setMsg(r.ok ? tz("投诉已提交：店主要在 48 小时内处理，不处理的话平台会联系你赔付。") : msgOf(r.reason));
    if (r.ok) setOpen(false);
  };
  return (
    <div className="mt-2 space-y-2 rounded-[14px] bg-[#f7f9fc] p-3 text-[12.5px] text-[#43536e]">
      <p className="font-bold">{tz("店主收款")}{info.storeName ? ` · ${info.storeName}` : ""}（{tz(info.label)}）</p>
      {info.waiting && info.imageUrl ? (<><img src={info.imageUrl} alt={tz("店主收款码")} className="max-h-[220px] w-auto rounded-[12px] border border-[#dde4ef]" /><p>{tz("收款人")}：{info.payeeName} · ¥{info.amountYuan}</p></>) : null}
      {open ? (
        <div className="space-y-2">
          <textarea className={input} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tz("说说哪里有问题（至少 4 个字）")} />
          <div className="flex gap-2"><button type="button" className={darkBtn} disabled={reason.trim().length < 4} onClick={() => void file()}>{tz("提交投诉")}</button><button type="button" className={lightBtn} onClick={() => setOpen(false)}>{tz("取消")}</button></div>
        </div>
      ) : <button type="button" className={lightBtn} onClick={() => setOpen(true)}>{tz("投诉店主")}</button>}
      {msg ? <p role="status" className="font-semibold">{msg}</p> : null}
    </div>
  );
}

// ---- agent portal --------------------------------------------------------------------------------

/** Whether the agent portal shows the 自有收款 tab. */
export function useAgentSelfCollectVisible(loggedIn: boolean): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!loggedIn) { setVisible(false); return; }
    let off = false;
    api.agentScOverview({ secretKey: agentKey() }).then((r) => { if (!off) setVisible(r.ok && r.visible); }).catch(() => { if (!off) setVisible(false); });
    return () => { off = true; };
  }, [loggedIn]);
  return visible;
}

type Overview = Awaited<ReturnType<typeof api.agentScOverview>>;
type Sub = "orders" | "setup" | "balance" | "statement" | "complaints";

const readFile = (f: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(f);
});

export function AgentSelfCollectTab() {
  const [ov, setOv] = useState<Overview | null>(null);
  const [sub, setSub] = useState<Sub>("orders");
  const [msg, setMsg] = useState("");
  const reload = () => api.agentScOverview({ secretKey: agentKey() }).then(setOv).catch(() => setMsg(tz("网络错误，请检查网络后重试")));
  useEffect(() => { void reload(); }, []);
  if (!ov) return <div className={card}><p className="text-[13px] text-[#6b7690]">{msg || tz("加载中…")}</p></div>;
  if (!ov.visible || !ov.readiness) return null;
  const r = ov.readiness;
  return (
    <div className="space-y-3">
      {!ov.sessionLogin ? <div className="rounded-[18px] border-2 border-amber-300 bg-amber-50 p-3 text-[12.5px] font-semibold text-amber-900">{tz("你现在是用密钥登录的。确认收款、改收款资料要用「邮箱 + 密码 + 动态验证码」登录（合作伙伴登录页）。")}</div> : null}
      <div className="grid grid-cols-2 gap-2.5">
        {[{ l: tz("可用余额"), v: yuan(r.availableFen) }, { l: tz("冻结中"), v: yuan(r.frozenFen) }, { l: tz("保证金"), v: `${yuan(r.depositHeldFen)} / ${yuan(r.depositRequiredFen)}` }, { l: tz("待你确认"), v: String(ov.waitingCount) }].map((c) => (
          <div key={c.l} className="rounded-[22px] border-2 border-[#dde4ef] bg-white p-4"><p className="text-[11px] font-bold text-[#6b7690]">{c.l}</p><p className="font-display mt-1 text-[18px] font-black">{c.v}</p></div>
        ))}
      </div>
      {r.why ? <p className="rounded-[14px] bg-[#fdf0f0] p-3 text-[12.5px] font-semibold text-[#b91c1c]">{tz("顾客现在看不到你的收款方式")}：{r.why}</p> : null}
      <div role="tablist" className="grid grid-cols-5 gap-1 rounded-[18px] border-2 border-[#dde4ef] bg-white p-1">
        {([["orders", "待确认"], ["setup", "收款设置"], ["balance", "余额流水"], ["statement", "对账单"], ["complaints", `投诉${ov.openComplaints ? `(${ov.openComplaints})` : ""}`]] as [Sub, string][]).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={sub === k} onClick={() => setSub(k)} className={`jelly-press rounded-[12px] px-1 py-2 text-[12px] font-black ${sub === k ? "bg-black text-[#e3c766]" : "text-[#43536e]"}`}>{tz(l)}</button>
        ))}
      </div>
      {sub === "orders" && <AgentScOrders limits={ov.limits} used={ov.used} onChange={reload} />}
      {sub === "setup" && <AgentScSetup ov={ov} onChange={reload} />}
      {sub === "balance" && <AgentScBalance />}
      {sub === "statement" && <AgentScStatement />}
      {sub === "complaints" && <AgentScComplaints />}
    </div>
  );
}

function AgentScOrders(props: { limits: Overview["limits"]; used: Overview["used"]; onChange: () => void }) {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.agentScOrders>>["orders"]>([]);
  const [filter, setFilter] = useState<"waiting" | "all">("waiting");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const load = () => api.agentScOrders({ secretKey: agentKey(), filter }).then((r) => setRows(r.ok ? r.orders : [])).catch(() => undefined);
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [filter]);
  const confirm = async (id: string) => {
    const r = await api.agentScConfirm({ secretKey: agentKey(), orderId: id, payerNote: notes[id] ?? "" });
    setMsg(r.ok ? `${id}：${tz("已确认收款")}${r.delivered ? tz("，已发货") : ""}` : `${id}：${msgOf(r.reason)}`);
    void load(); props.onChange();
  };
  const cancel = async (id: string) => {
    if (!window.confirm(tz("确定没收到这笔钱、取消订单吗？"))) return;
    const r = await api.agentScCancel({ secretKey: agentKey(), orderId: id, reason: "没收到款" });
    setMsg(r.ok ? `${id}：${tz("已取消")}` : msgOf(r.reason));
    void load(); props.onChange();
  };
  return (
    <div className={`${card} space-y-3`}>
      {props.limits && props.used ? <p className="text-[12px] text-[#6b7690]">{tz("今天已确认")} {props.used.orders}/{props.limits.ordersDay} {tz("单")}，{yuan(props.used.fen)}/{yuan(props.limits.fenDay)}；{tz("每个商品每天最多")} {props.limits.qtySpecDay} {tz("件")}（{tz("档位")} {props.limits.tier + 1}）。{tz("每天第一次确认要输动态验证码。")}</p> : null}
      <div className="flex gap-2"><button type="button" className={filter === "waiting" ? darkBtn : lightBtn} onClick={() => setFilter("waiting")}>{tz("待确认")}</button><button type="button" className={filter === "all" ? darkBtn : lightBtn} onClick={() => setFilter("all")}>{tz("全部自收款单")}</button></div>
      {msg ? <p role="status" className="text-[12.5px] font-semibold">{msg}</p> : null}
      {rows.length === 0 ? <p className="text-[13px] text-[#6b7690]">{tz("没有订单")}</p> : rows.map((o) => (
        <div key={o.orderId} className="rounded-[16px] border border-[#eef1f6] p-3 text-[12.5px]">
          <p className="font-black">{o.orderId} · {o.specName} · {yuan(o.payableFen)}</p>
          <p className="text-[#6b7690]">{tz(o.methodLabel)} · {when(o.createdAt)} · {tz("平台应得")} {yuan(o.platformShareFen)} · {tz("你的分成")} {yuan(o.agentShareFen)} · {o.orderStatus}/{o.state}</p>
          {o.payerNote ? <p>{tz("顾客留言")}：{o.payerNote}</p> : null}
          {o.waiting ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input className={`${input} mt-0 flex-1`} placeholder={tz("付款人名字或单号后几位")} value={notes[o.orderId] ?? ""} onChange={(e) => setNotes({ ...notes, [o.orderId]: e.target.value })} />
              <button type="button" className={darkBtn} onClick={() => void confirm(o.orderId)}>{tz("确认收到")}</button>
              <button type="button" className={lightBtn} onClick={() => void cancel(o.orderId)}>{tz("没收到")}</button>
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function AgentScSetup(props: { ov: Overview; onChange: () => void }) {
  const { ov } = props;
  const [msg, setMsg] = useState("");
  const [qrKind, setQrKind] = useState<"qr_alipay" | "qr_wechat">("qr_alipay");
  const [payee, setPayee] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [addr, setAddr] = useState("");
  const [chains, setChains] = useState<string[]>(["bsc", "plasma", "polygon", "arbitrum"]);
  const [gw, setGw] = useState({ type: "alipay_wap" as "alipay_wap" | "xunhu" | "zpay", appId: "", alipayPublicKey: "", privateKey: "", apiKey: "", apiSecret: "" });
  const done = (r: { ok: boolean; reason: string; effectiveAt?: number }) => {
    setMsg(r.ok ? `${tz("已提交，24 小时后生效（")}${when(r.effectiveAt)}${tz("），你和平台都会收到邮件。")}` : msgOf(r.reason));
    props.onChange();
  };
  const uploadQr = async () => {
    if (!file) return;
    const mime = (file.type || "image/png") as "image/png" | "image/jpeg" | "image/webp";
    done(await api.agentScUploadQr({ secretKey: agentKey(), kind: qrKind, payeeName: payee, mime, dataBase64: await readFile(file) }));
  };
  const usable = new Set(ov.readiness?.usable ?? []);
  return (
    <div className="space-y-3">
      <div className={card}>
        <h3 className="font-display text-[15px] font-black">{tz("收款方式")}</h3>
        {ov.readiness?.methods.filter((m) => m.ticked).map((m) => (
          <p key={m.method} className="mt-1 text-[12.5px]"><b>{tz(m.label)}</b>：{usable.has(m.method) ? tz("顾客能看到") : m.why}</p>
        ))}
        {ov.pendingChanges.length ? <div className="mt-2 text-[12px] text-[#6b7690]">{tz("等待生效")}：{ov.pendingChanges.map((c) => <p key={c.id}>{c.summary}（{when(c.effectiveAt)}）</p>)}</div> : null}
        {msg ? <p role="status" className="mt-2 text-[12.5px] font-semibold">{msg}</p> : null}
      </div>
      <div className={card}>
        <h3 className="font-display text-[15px] font-black">{tz("个人收款码")}</h3>
        {ov.qr.map((q) => <p key={q.kind} className="mt-1 text-[12.5px]">{q.kind === "qr_wechat" ? tz("微信") : tz("支付宝")}：{q.payeeName}（{when(q.activatedAt)} {tz("生效")}）</p>)}
        <div className="mt-2 grid gap-2">
          <select className={input} value={qrKind} onChange={(e) => setQrKind(e.target.value as "qr_alipay" | "qr_wechat")}><option value="qr_alipay">{tz("支付宝收款码")}</option><option value="qr_wechat">{tz("微信收款码")}</option></select>
          <input className={input} placeholder={tz("收款人名字（顾客付款时看到的）")} value={payee} onChange={(e) => setPayee(e.target.value)} />
          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-[12px]" />
          <button type="button" className={darkBtn} disabled={!file || !payee.trim()} onClick={() => void uploadQr()}>{tz("上传（要动态码，24 小时后生效）")}</button>
        </div>
      </div>
      <div className={card}>
        <h3 className="font-display text-[15px] font-black">{tz("USDT 收款地址（EVM 0x，BSC / Plasma / Polygon / Arbitrum 共用）")}</h3>
        {ov.usdt.map((a) => <p key={`${a.chain}${a.address}`} className="mt-1 break-all text-[12px]">{a.network}：{a.address}</p>)}
        <p className="mt-1 text-[11.5px] text-[#6b7690]">{tz("用自己掌控私钥的钱包地址，不要用交易所充值地址。不支持 TRC20。")}</p>
        <input className={input} placeholder="0x…" value={addr} onChange={(e) => setAddr(e.target.value.trim())} />
        <div className="mt-2 flex flex-wrap gap-2 text-[12px]">{ov.usdtChains.map((c) => <label key={c.key} className="flex items-center gap-1"><input type="checkbox" checked={chains.includes(c.key)} onChange={(e) => setChains(e.target.checked ? [...chains, c.key] : chains.filter((x) => x !== c.key))} />{c.label}</label>)}</div>
        <button type="button" className={`${darkBtn} mt-2`} disabled={!/^0x[0-9a-fA-F]{40}$/.test(addr) || chains.length === 0} onClick={async () => done(await api.agentScRequestUsdtAddress({ secretKey: agentKey(), action: ov.usdt.length ? "replace" : "add", chains, address: addr, replaceAddress: ov.usdt[0]?.address }))}>{ov.usdt.length ? tz("替换地址") : tz("添加地址")}</button>
      </div>
      <div className={card}>
        <h3 className="font-display text-[15px] font-black">{tz("支付宝官方 / 聚合收款账号")}</h3>
        {ov.instances.map((i) => (
          <div key={i.key} className="mt-1 flex flex-wrap items-center gap-2 text-[12.5px]"><span>{i.name}（{i.type}）：{i.selfTestOk ? tz("自检通过") : tz("还没自检")}</span>
            <button type="button" className={lightBtn} onClick={async () => { const r = await api.agentScSelfTest({ secretKey: agentKey(), instanceKey: i.key }); if (r.payUrl) window.open(r.payUrl, "_blank"); setMsg(msgOf(r.reason)); props.onChange(); }}>{tz("自检")}</button></div>
        ))}
        <div className="mt-2 grid gap-2">
          <select className={input} value={gw.type} onChange={(e) => setGw({ ...gw, type: e.target.value as typeof gw.type })}><option value="alipay_wap">{tz("支付宝（官方）")}</option><option value="xunhu">{tz("虎皮椒")}</option><option value="zpay">ZPay</option></select>
          {gw.type === "alipay_wap" ? (<>
            <input className={input} placeholder="APPID" value={gw.appId} onChange={(e) => setGw({ ...gw, appId: e.target.value })} />
            <textarea className={input} rows={2} placeholder={tz("支付宝公钥")} value={gw.alipayPublicKey} onChange={(e) => setGw({ ...gw, alipayPublicKey: e.target.value })} />
            <textarea className={input} rows={2} placeholder={tz("应用私钥（只写不读）")} value={gw.privateKey} onChange={(e) => setGw({ ...gw, privateKey: e.target.value })} />
          </>) : (<>
            <input className={input} placeholder={tz("商户号 / APPID")} value={gw.apiKey} onChange={(e) => setGw({ ...gw, apiKey: e.target.value })} />
            <input className={input} type="password" placeholder={tz("密钥（只写不读）")} value={gw.apiSecret} onChange={(e) => setGw({ ...gw, apiSecret: e.target.value })} />
          </>)}
          <button type="button" className={darkBtn} onClick={async () => done(await api.agentScSaveGateway({ secretKey: agentKey(), ...gw }))}>{tz("提交（要动态码，24 小时后生效，生效后先自检）")}</button>
        </div>
      </div>
    </div>
  );
}

function AgentScBalance() {
  const [d, setD] = useState<Awaited<ReturnType<typeof api.agentScLedger>> | null>(null);
  const [msg, setMsg] = useState("");
  const load = () => api.agentScLedger({ secretKey: agentKey() }).then(setD).catch(() => undefined);
  useEffect(() => { void load(); }, []);
  if (!d) return null;
  return (
    <div className={`${card} space-y-2`}>
      <p className="text-[12.5px]">{tz("可用")} {yuan(d.availableFen)} · {tz("冻结")} {yuan(d.frozenFen)} · {tz("保证金")} {yuan(d.depositFen)}/{yuan(d.depositRequiredFen)}</p>
      <p className="text-[11.5px] text-[#6b7690]">{tz("充值请联系平台转账，平台记账后到这里。保证金只用于赔付顾客投诉，不能用来进货。")}</p>
      <button type="button" className={lightBtn} onClick={async () => { const r = await api.agentScTransferCommission({ secretKey: agentKey() }); setMsg(r.ok ? `${tz("转入")} ${yuan(r.movedFen)}（${r.rows} ${tz("笔")}）` : msgOf(r.reason)); void load(); }}>{tz("把可结算的分成转进余额")}</button>
      {msg ? <p role="status" className="text-[12.5px] font-semibold">{msg}</p> : null}
      <div className="max-h-[360px] overflow-auto text-[12px]">
        {d.rows.map((r) => <p key={r.id} className="border-b border-[#eef1f6] py-1">{when(r.at)} · {r.account}/{r.bucket} · <b>{r.fen >= 0 ? "+" : ""}{(r.fen / 100).toFixed(2)}</b> · {r.kind} · {r.note} {r.ref}</p>)}
      </div>
    </div>
  );
}

function AgentScStatement() {
  const [d, setD] = useState<Awaited<ReturnType<typeof api.agentScStatement>> | null>(null);
  useEffect(() => { void api.agentScStatement({ secretKey: agentKey() }).then(setD).catch(() => undefined); }, []);
  if (!d) return null;
  return (
    <div className={`${card} text-[12px]`}>
      <p className="mb-2 text-[#6b7690]">{tz("左栏：平台收款的单，你的分成走每周结算打款。右栏：你自己收款的单，钱已在你手里，平台应得从余额扣。")}</p>
      <div className="grid grid-cols-3 gap-1 font-bold"><span>{tz("周")}</span><span>{tz("平台收款 · 分成")}</span><span>{tz("自收款 · 单数 / 实收 / 平台应得 / 你的分成")}</span></div>
      {d.weeks.map((w) => <div key={w.weekStart} className="grid grid-cols-3 gap-1 border-t border-[#eef1f6] py-1"><span>{new Date(w.weekStart + 8 * 3600_000).toISOString().slice(5, 10)}</span><span>{yuan(w.platformCollectedCommissionFen)}</span><span>{w.selfOrders} / {yuan(w.selfPayableFen)} / {yuan(w.selfPlatformShareFen)} / {yuan(w.selfAgentShareFen)}</span></div>)}
    </div>
  );
}

function AgentScComplaints() {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.agentScComplaints>>["complaints"]>([]);
  const [reply, setReply] = useState<Record<string, string>>({});
  const load = () => api.agentScComplaints({ secretKey: agentKey() }).then((r) => setRows(r.ok ? r.complaints : [])).catch(() => undefined);
  useEffect(() => { void load(); }, []);
  return (
    <div className={`${card} space-y-2 text-[12.5px]`}>
      <p className="text-[11.5px] text-[#6b7690]">{tz("顾客投诉要在 48 小时内处理（补发、退款或说明）。超时不处理，平台从保证金赔付顾客并暂停你的自有收款。")}</p>
      {rows.length === 0 ? <p className="text-[#6b7690]">{tz("没有投诉")}</p> : rows.map((c) => (
        <div key={c.id} className="rounded-[14px] border border-[#eef1f6] p-3">
          <p className="font-black">{c.orderId} · {c.status} · {tz("期限")} {when(c.dueAt)}</p>
          <p>{c.email}：{c.reason}</p>
          {c.agentReply ? <p className="text-[#6b7690]">{tz("你的处理")}：{c.agentReply}</p> : null}
          {c.status === "open" || c.status === "escalated" ? (
            <div className="mt-2 flex gap-2"><input className={`${input} mt-0 flex-1`} placeholder={tz("怎么处理的（已补发 / 已退款 …）")} value={reply[c.id] ?? ""} onChange={(e) => setReply({ ...reply, [c.id]: e.target.value })} />
              <button type="button" className={darkBtn} onClick={async () => { await api.agentScReplyComplaint({ secretKey: agentKey(), id: c.id, reply: reply[c.id] ?? "" }); void load(); }}>{tz("提交")}</button></div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
