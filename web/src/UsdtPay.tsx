// USDT 聚合收款 · 付款弹层 (phase5-usdt.md; 清单第 3 节). Black-gold glass, phone bottom sheet / centred
// dialog from 1024 px. Step 1 pick a network (the admin's order; the first is 推荐 + 手续费最低; the last one
// used on this device comes first; three shown, the rest under 更多网络). Step 2 QR, address (first / last 4
// in bold), the exact amount (the order's own tail highlighted), copy buttons, countdown. The status is polled
// every 5 s while the page is visible. 「我已付款但没变化」: an optional hash (only a hint) and the AI support entry.
// Words come from terms (中 | EN, editable in 店铺设置 › 网站文字): t("usdt.*", 中文).
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "./api";
import { encodeQr, qrSvgPath } from "./qr";
import { EN_TEXT } from "./i18n-en";

// built-in English for the t("usdt.*", 中文) words (terms.value_en set in the admin wins), keyed by the Chinese;
// a Chinese text that already has English elsewhere keeps it
const USDT_EN: Record<string, string> = {
  "用 USDT 付款": "Pay with USDT", "第 1 步：选网络": "Step 1: pick a network", "第 2 步：按精确金额转账": "Step 2: send the exact amount",
  "推荐": "Recommended", "手续费最低": "Lowest fee", "更多网络": "More networks",
  "暂不支持 TRC20（波场），请在交易所提币时选 BSC（BEP20）。": "TRC20 (Tron) is not supported yet. When withdrawing from an exchange, choose BSC (BEP20).",
  "精确金额（转账时一位都不能差）": "Exact amount (must match to the last digit)",
  "最后两位小数是这笔订单专用的，用来自动认出你的付款。": "The last two decimals are unique to this order; that is how we recognise your payment.",
  "收款地址（请核对开头和结尾）": "Receiving address (check the start and the end)",
  "从交易所提币时，「到账数量」要等于这个金额（手续费另算）。": "When withdrawing from an exchange, the amount that ARRIVES must equal this amount (the fee comes on top).",
  "网络手续费由你自己承担；选错网络可能丢失。": "You pay the network fee; the wrong network may lose the funds.",
  "复制": "Copy", "已复制": "Copied", "关闭": "Close", "请在 {0} 内转账": "Please send within {0}",
  "等待付款": "Waiting for your payment", "已看到你的转账，确认中 {0}/{1}": "Transfer seen, confirming {0}/{1}", "已到账": "Received",
  "正在发货": "Being delivered", "已发货，请查收邮件": "Delivered. Please check your email",
  "已收到 {0} USDT，还差 {1} USDT": "Received {0} USDT, {1} USDT still due", "补付差额": "Pay the difference",
  "金额锁定时间已过": "The amount lock has run out",
  "如果你已经按这个金额转了，2 小时内到账仍会自动确认，不用再付。还没转的话，点下面重新获取金额。": "If you already sent this amount, it is still confirmed automatically if it arrives within 2 hours. Do not pay again. If you have not sent it yet, get a new amount below.",
  "重新获取金额": "Get a new amount", "已收到，正在人工核对": "Received, being checked by a person",
  "不用再付款，核对后会继续办理并邮件通知你。": "No need to pay again. We continue after the check and email you.",
  "这笔订单已关闭": "This order is closed",
  "多付了 {0} USDT。多出 1 USDT 及以上的部分会人工退回付款地址，不到 1 USDT 不退。": "You paid {0} USDT extra. 1 USDT or more is returned to the sending address by a person; less than 1 USDT is not returned.",
  "我已付款但没变化": "I paid but nothing changed",
  "转账后一般几分钟内自动确认（Arbitrum 约 15-20 分钟）。可以填交易哈希帮我们更快找到（只是提示，照样走全部检查）；不填也可以。": "It is usually confirmed within minutes (Arbitrum about 15-20 minutes). You may enter the transaction hash to help us find it sooner (only a hint; every check still applies). It is optional.",
  "交易哈希（0x 开头，可不填）": "Transaction hash (starts with 0x, optional)", "帮我查一下": "Look it up",
  "已找到你的转账，正在确认。": "Found your transfer; confirming now.",
  "暂时没在链上找到，可能还没上链，稍后会自动再查。": "Not found on chain yet; it may not be mined. We keep looking automatically.",
  "联系客服": "Contact support", "不会用？看 3 步教程": "New to USDT? 3-step guide",
  "在交易所（如币安、OKX）用人民币买 USDT。": "Buy USDT on an exchange (for example Binance or OKX).",
  "提币到页面上的地址：网络选页面上选的那个（推荐 BSC / BEP20），到账数量等于页面金额。": "Withdraw to the address on this page: pick the same network (BSC / BEP20 recommended) and make the amount that arrives equal the amount shown.",
  "等页面自动变成「已到账」，不用截图、不用填哈希。": "Wait for the page to show \"Received\" by itself. No screenshot or hash needed.",
  "打开 USDT 付款": "Open USDT payment", "订单已创建，请用 USDT 付款": "Order created. Please pay with USDT",
  "在付款弹窗里选网络，按精确金额转账，到账后自动办理。关掉弹窗也可以在「查订单」里重新打开。": "Pick a network in the payment window and send the exact amount; the order continues once it arrives. If you close the window, reopen it from \"Orders\".",
  "下单后在付款弹窗里选网络，按页面显示的精确金额转账（每笔订单金额都不一样），转完自动确认，不用填哈希。": "After ordering, pick a network in the payment window and send the exact amount shown (every order has its own amount). It is confirmed automatically; no hash needed.",
  "满 ¥{0} 的订单只支持 USDT 付款": "Orders of ¥{0} or more can only be paid with USDT",
  "为了防止盗刷，一次付款满 ¥{0}，或 24 小时内同一邮箱 / 设备用支付宝、微信累计满 ¥{0}，只能用 USDT。": "To prevent fraud, a payment of ¥{0} or more, or ¥{0} in total by Alipay or WeChat from the same email or device within 24 hours, can only be paid with USDT.",
  "满 ¥200 为什么只能 USDT？": "Why only USDT for ¥200 and above?",
};
for (const [zh, en] of Object.entries(USDT_EN)) if (!(zh in EN_TEXT)) EN_TEXT[zh] = en;

type Status = Awaited<ReturnType<typeof api.usdtIntentStatus>>["status"];
type Chain = Awaited<ReturnType<typeof api.usdtChains>>["chains"][number];
type T = (key: string, fallback: string) => string;

const GOLD = "var(--xp-gold, #d4af37)";
const LAST_CHAIN = "sa-usdt-chain";
const fill = (s: string, ...a: (string | number)[]) => s.replace(/\{(\d+)\}/g, (_m, i: string) => String(a[Number(i)] ?? ""));
const remember = (c: string) => { try { window.localStorage.setItem(LAST_CHAIN, c); } catch { /* private mode */ } };
const lastUsed = () => { try { return window.localStorage.getItem(LAST_CHAIN) ?? ""; } catch { return ""; } };
const mmss = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const PAY_IP_EN = "To stop scammers getting someone else to pay, an order has to be paid from the same network it was placed on. Your network has changed since you ordered (for example from Wi-Fi to mobile data). Please place the order again from here, then pay.";
const reasonText = (reason: string, lang: "zh" | "en") => {
  const i = reason.indexOf(":");
  // 下单和付款同一个网络 (core/pay_ip.ts): the one refusal that needs the buyer to do something else
  if (lang === "en") return reason.startsWith("pay_ip_mismatch") ? PAY_IP_EN : "Something went wrong. Please try again, pick another network, or contact support.";
  return i >= 0 ? reason.slice(i + 1).trim() : reason === "order_not_found" ? "找不到这笔订单，请到「查订单」重新打开" : "出了点问题，请稍后再试或联系客服";
};

function Copy({ text, t }: { text: string; t: T }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" onClick={() => { void navigator.clipboard?.writeText(text); setDone(true); window.setTimeout(() => setDone(false), 1500); }}
      className="jelly-press flex-none rounded-full px-3 py-1.5 text-[12px] font-black" style={{ background: GOLD, color: "#111" }}>
      {done ? t("usdt.copied", "已复制") : t("usdt.copy", "复制")}
    </button>
  );
}

function Qr({ text }: { text: string }) {
  const p = useMemo(() => { try { return qrSvgPath(encodeQr(text)); } catch { return null; } }, [text]);
  if (!p) return null;
  return (
    <svg viewBox={`0 0 ${p.size} ${p.size}`} width={168} height={168} role="img" aria-label="QR" className="rounded-[14px]" style={{ background: "#fff", shapeRendering: "crispEdges" }}>
      <path d={p.d} fill="#111" />
    </svg>
  );
}

export function UsdtPaySheet({ open, onClose, kind = "order", id, email, secret, t, lang, onSupport, onPaid }: {
  open: boolean; onClose: () => void; kind?: "order" | "card_application" | "card_recharge" | "gpt"; id: string; email: string; secret: string;
  t: T; lang: "zh" | "en"; onSupport?: () => void; onPaid?: () => void;
}) {
  const [chains, setChains] = useState<Chain[]>([]);
  const [showMore, setShowMore] = useState(false);
  const [chain, setChain] = useState("");
  const [token, setToken] = useState("");
  const [st, setSt] = useState<Status | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [hintOpen, setHintOpen] = useState(false);
  const [hint, setHint] = useState("");
  const [hintMsg, setHintMsg] = useState("");
  const [guide, setGuide] = useState(false);
  const paidOnce = useRef(false);
  const en = lang === "en";

  useEffect(() => {
    if (!open) return;
    let off = false;
    void api.usdtChains({}).then((r) => {
      if (off) return;
      const list = [...r.chains];
      const last = lastUsed();
      list.sort((a, b) => (a.chain === last ? -1 : b.chain === last ? 1 : 0));
      setChains(list);
    });
    return () => { off = true; };
  }, [open]);

  const pick = async (c: string) => {
    setChain(c); setErr(""); setBusy(true);
    try {
      const r = await api.usdtOpenIntent({ kind, id, email, secret, chain: c });
      if (!r.ok) { setErr(reasonText(r.reason, lang)); return; }
      remember(c); setToken(r.token); setSt(r.status);
    } catch { setErr(reasonText("", lang)); } finally { setBusy(false); }
  };

  // poll every 5 s while the page is in front
  useEffect(() => {
    if (!open || !token) return;
    let stop = false;
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      try { const r = await api.usdtIntentStatus({ token }); if (!stop && r.ok) setSt(r.status); } catch { /* next round */ }
    };
    const h = window.setInterval(() => { void tick(); setNow(Date.now()); }, 5000);
    const c = window.setInterval(() => setNow(Date.now()), 1000);
    const vis = () => { if (document.visibilityState === "visible") void tick(); };
    document.addEventListener("visibilitychange", vis);
    return () => { stop = true; window.clearInterval(h); window.clearInterval(c); document.removeEventListener("visibilitychange", vis); };
  }, [open, token]);
  useEffect(() => { if (st?.state === "paid" && !paidOnce.current) { paidOnce.current = true; onPaid?.(); } }, [st?.state]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);

  if (!open) return null;
  const visible = showMore ? chains : chains.filter((c) => !c.more).slice(0, 3);
  const hidden = chains.length - visible.length;
  const label = (c: Chain) => (en ? (c.feeTextEn || c.feeText) : c.feeText);
  const eta = (c: Chain) => (en ? (c.etaTextEn || c.etaText) : c.etaText);
  const amount = st?.amount ?? "";
  const tailLen = st?.tail ? 2 : 0;
  const addr = st?.address ?? "";

  const topup = async () => {
    setBusy(true);
    try { const r = await api.usdtRequestTopup({ token }); if (r.ok) setSt(r.status); else setErr(reasonText(r.reason, lang)); } finally { setBusy(false); }
  };
  const sendHint = async () => {
    setBusy(true); setHintMsg("");
    try {
      const r = await api.usdtSubmitHint({ token, txid: hint.trim() });
      setSt(r.status);
      setHintMsg(!r.ok ? reasonText(r.reason, lang) : r.found > 0 ? t("usdt.hint_found", "已找到你的转账，正在确认。") : t("usdt.hint_not_found", "暂时没在链上找到，可能还没上链，稍后会自动再查。"));
    } finally { setBusy(false); }
  };

  const stateCard = (() => {
    if (!st) return null;
    const box = (tone: "gold" | "green" | "red" | "blue", title: string, body?: ReactNode) => (
      <div className="mt-4 rounded-[18px] border-2 p-3.5" style={{ borderColor: tone === "green" ? "#3f9d5a" : tone === "red" ? "#c0504d" : tone === "blue" ? "#4b7bd0" : GOLD, background: "var(--xp-surface, rgba(255,255,255,0.06))" }}>
        <p className="font-display text-[15px] font-black">{title}</p>
        {body ? <div className="mt-1 text-[12.5px] leading-relaxed opacity-85">{body}</div> : null}
      </div>
    );
    switch (st.state) {
      case "seen": return box("blue", fill(t("usdt.state_seen", "已看到你的转账，确认中 {0}/{1}"), st.confirmations, st.required));
      case "paid": return box("green", t("usdt.state_paid", "已到账"), st.delivery === "已交付" ? t("usdt.state_delivered", "已发货，请查收邮件") : t("usdt.state_delivering", "正在发货"));
      case "underpaid": return box("red", fill(t("usdt.state_underpaid", "已收到 {0} USDT，还差 {1} USDT"), st.received, st.remaining), (
        <button type="button" disabled={busy} onClick={() => void topup()} className="jelly-press mt-2 rounded-full px-4 py-2 text-[13px] font-black" style={{ background: GOLD, color: "#111" }}>{t("usdt.topup", "补付差额")}</button>
      ));
      case "expired": return box("red", t("usdt.state_expired", "金额锁定时间已过"), (
        <>
          <p>{t("usdt.expired_desc", "如果你已经按这个金额转了，2 小时内到账仍会自动确认，不用再付。还没转的话，点下面重新获取金额。")}</p>
          <button type="button" disabled={busy} onClick={() => void pick(st.chain || chain)} className="jelly-press mt-2 rounded-full px-4 py-2 text-[13px] font-black" style={{ background: GOLD, color: "#111" }}>{t("usdt.renew", "重新获取金额")}</button>
        </>
      ));
      case "manual": return box("gold", t("usdt.state_manual", "已收到，正在人工核对"), t("usdt.manual_desc", "不用再付款，核对后会继续办理并邮件通知你。"));
      case "closed": return box("red", t("usdt.state_closed", "这笔订单已关闭"));
      default: return box("gold", t("usdt.state_awaiting", "等待付款"), st.expiresAt ? fill(t("usdt.countdown", "请在 {0} 内转账"), mmss(st.expiresAt - now)) : undefined);
    }
  })();

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center lg:items-center" role="dialog" aria-modal="true" aria-label={t("usdt.sheet_title", "用 USDT 付款")}>
      <button type="button" aria-label={t("usdt.close", "关闭")} onClick={onClose} className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
      <div className="relative max-h-[92vh] w-full overflow-y-auto rounded-t-[28px] border p-5 pb-8 lg:max-w-[520px] lg:rounded-[28px]"
        style={{ background: "var(--xp-glass-bg, rgba(20,20,22,0.92))", borderColor: "var(--xp-glass-border, rgba(212,175,55,0.35))", color: "var(--xp-text, #f5f1e6)", backdropFilter: "blur(18px)" }}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-[20px] font-black" style={{ color: GOLD }}>{t("usdt.sheet_title", "用 USDT 付款")}</h2>
          <button type="button" onClick={onClose} className="jelly-press rounded-full px-3 py-1 text-[13px] font-bold opacity-80">✕</button>
        </div>

        <p className="mt-4 text-[12.5px] font-black opacity-80">{t("usdt.step1", "第 1 步：选网络")}</p>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
          {visible.map((c, i) => {
            const on = (st?.chain || chain) === c.chain;
            return (
              <button key={c.chain} type="button" disabled={busy} onClick={() => void pick(c.chain)} aria-pressed={on}
                className="jelly-press rounded-[16px] border-2 p-2.5 text-left" style={{ borderColor: on ? GOLD : "var(--xp-border, rgba(255,255,255,0.15))", background: on ? "var(--xp-selected-bg, rgba(212,175,55,0.12))" : "transparent" }}>
                <span className="font-display block text-[14px] font-black">{c.label}</span>
                {c.recommended || i === 0 ? (
                  <span className="mt-1 flex flex-wrap gap-1">
                    {c.recommended ? <span className="rounded-full px-1.5 py-0.5 text-[10px] font-extrabold" style={{ background: GOLD, color: "#111" }}>{t("usdt.recommended", "推荐")}</span> : null}
                    {c.recommended ? <span className="rounded-full border px-1.5 py-0.5 text-[10px] font-bold" style={{ borderColor: GOLD }}>{t("usdt.lowest_fee", "手续费最低")}</span> : null}
                  </span>
                ) : null}
                <span className="mt-1 block text-[11px] leading-snug opacity-75">{label(c)}{eta(c) ? ` · ${eta(c)}` : ""}</span>
              </button>
            );
          })}
        </div>
        {hidden > 0 && !showMore ? <button type="button" onClick={() => setShowMore(true)} className="mt-2 text-[12.5px] font-bold underline opacity-80">{t("usdt.more_networks", "更多网络")}（{hidden}）</button> : null}
        <p className="mt-2 text-[11.5px] leading-relaxed opacity-75">{t("usdt.no_trc20", "暂不支持 TRC20（波场），请在交易所提币时选 BSC（BEP20）。")}</p>
        {err ? <p role="alert" className="mt-3 rounded-[14px] border-2 p-3 text-[12.5px] font-semibold" style={{ borderColor: "#c0504d", color: "var(--xp-danger-text, #ff9b9b)" }}>{err}</p> : null}

        {st && amount ? (
          <>
            <p className="mt-5 text-[12.5px] font-black opacity-80">{t("usdt.step2", "第 2 步：按精确金额转账")}</p>
            <div className="mt-2 flex flex-col items-center gap-3 sm:flex-row sm:items-start">
              {addr ? <Qr text={addr} /> : null}
              <div className="w-full min-w-0">
                <p className="text-[12px] font-bold opacity-75">{t("usdt.amount_label", "精确金额（转账时一位都不能差）")}</p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <p className="font-display text-[30px] font-black leading-none tabular-nums">
                    {amount.slice(0, amount.length - tailLen)}<span style={{ color: GOLD, textDecoration: "underline" }}>{amount.slice(amount.length - tailLen)}</span>
                    <span className="ml-1 text-[14px]">USDT</span>
                  </p>
                  <Copy text={amount} t={t} />
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed opacity-75">{t("usdt.tail_tip", "最后两位小数是这笔订单专用的，用来自动认出你的付款。")}</p>
                <p className="mt-3 text-[12px] font-bold opacity-75">{t("usdt.address_label", "收款地址（请核对开头和结尾）")} · {st.network}</p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <p className="min-w-0 break-all font-mono text-[12.5px]"><b style={{ color: GOLD }}>{addr.slice(0, 6)}</b>{addr.slice(6, -4)}<b style={{ color: GOLD }}>{addr.slice(-4)}</b></p>
                  <Copy text={addr} t={t} />
                </div>
              </div>
            </div>
            <p className="mt-3 rounded-[14px] p-3 text-[12px] font-semibold leading-relaxed" style={{ background: "var(--xp-tint-gold-bg, rgba(212,175,55,0.12))", color: "var(--xp-tint-gold-text, inherit)" }}>{t("usdt.exchange_tip", "从交易所提币时，「到账数量」要等于这个金额（手续费另算）。")} {t("usdt.fee_note", "网络手续费由你自己承担；选错网络可能丢失。")}</p>
            {stateCard}
            {st.overpaidRefund || Number(st.overpaid) > 0 ? <p className="mt-2 text-[12px] leading-relaxed opacity-80">{fill(t("usdt.overpaid", "多付了 {0} USDT。多出 1 USDT 及以上的部分会人工退回付款地址，不到 1 USDT 不退。"), st.overpaid)}</p> : null}
            {st.state !== "paid" ? (
              <div className="mt-4 rounded-[16px] border p-3" style={{ borderColor: "var(--xp-border, rgba(255,255,255,0.15))" }}>
                <button type="button" onClick={() => setHintOpen(!hintOpen)} className="flex w-full items-center justify-between text-[13px] font-black">
                  <span>{t("usdt.paid_nochange", "我已付款但没变化")}</span><span>{hintOpen ? "−" : "+"}</span>
                </button>
                {hintOpen ? (
                  <div className="mt-2">
                    <p className="text-[12px] leading-relaxed opacity-80">{t("usdt.hint_desc", "转账后一般几分钟内自动确认（Arbitrum 约 15-20 分钟）。可以填交易哈希帮我们更快找到（只是提示，照样走全部检查）；不填也可以。")}</p>
                    <div className="mt-2 flex gap-2">
                      <input value={hint} onChange={(e) => setHint(e.target.value)} placeholder={t("usdt.hint_placeholder", "交易哈希（0x 开头，可不填）")} className="min-w-0 flex-1 rounded-[12px] border bg-transparent px-3 py-2 font-mono text-[12px]" style={{ borderColor: "var(--xp-border, rgba(255,255,255,0.2))" }} />
                      <button type="button" disabled={busy || !hint.trim()} onClick={() => void sendHint()} className="jelly-press flex-none rounded-full px-3 text-[12.5px] font-black disabled:opacity-50" style={{ background: GOLD, color: "#111" }}>{t("usdt.hint_submit", "帮我查一下")}</button>
                    </div>
                    {hintMsg ? <p className="mt-2 text-[12px] font-semibold">{hintMsg}</p> : null}
                    {onSupport ? <button type="button" onClick={onSupport} className="mt-2 text-[12.5px] font-bold underline">{t("usdt.support", "联系客服")}</button> : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        ) : busy ? <p className="mt-4 text-[13px] opacity-75">…</p> : null}

        <button type="button" onClick={() => setGuide(!guide)} className="mt-4 text-[12.5px] font-bold underline opacity-85">{t("usdt.tutorial", "不会用？看 3 步教程")}</button>
        {guide ? (
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-[12.5px] leading-relaxed opacity-85">
            <li>{t("usdt.tutorial_1", "在交易所（如币安、OKX）用人民币买 USDT。")}</li>
            <li>{t("usdt.tutorial_2", "提币到页面上的地址：网络选页面上选的那个（推荐 BSC / BEP20），到账数量等于页面金额。")}</li>
            <li>{t("usdt.tutorial_3", "等页面自动变成「已到账」，不用截图、不用填哈希。")}</li>
          </ol>
        ) : null}
      </div>
    </div>
  );
}

/** ≥ ¥200 → USDT only: the notice the cart bar and checkout show before the customer picks a method. */
export function UsdtOnlyNotice({ thresholdYuan, t, onSupport, onGuide }: { thresholdYuan: number; t: T; onSupport?: () => void; onGuide?: () => void }) {
  return (
    <div className="rounded-[18px] border-2 p-3 text-[12.5px] leading-relaxed" style={{ borderColor: GOLD, background: "var(--xp-tint-gold-bg, rgba(212,175,55,0.12))" }}>
      <p className="font-black">{fill(t("usdt.only_notice", "满 ¥{0} 的订单只支持 USDT 付款"), thresholdYuan)}</p>
      <p className="mt-1 opacity-85">{fill(t("usdt.only_rule", "为了防止盗刷，一次付款满 ¥{0}，或 24 小时内同一邮箱 / 设备用支付宝、微信累计满 ¥{0}，只能用 USDT。"), thresholdYuan)}</p>
      <span className="mt-1 flex gap-3">
        {onGuide ? <button type="button" onClick={onGuide} className="font-bold underline">{t("usdt.tutorial", "不会用？看 3 步教程")}</button> : null}
        {onSupport ? <button type="button" onClick={onSupport} className="font-bold underline">{t("usdt.support", "联系客服")}</button> : null}
      </span>
    </div>
  );
}
