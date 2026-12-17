// 单页里直接下单 (B 端, 2026-10-31): the single page's own checkout, a sheet in the shop's colours instead of the
// classic product page. Same server rules (createOrder: email twice, 查单密码, 条款, 购买须知, 人机验证, one proof
// per order); only the look is new. 收款码 (支付宝 / 微信): pay first, fill in the proof, then submit — the owner
// confirms. USDT: submit, then the exact amount and the owner's address. Anything else (a payment gateway, the
// USDT engine) goes on to the classic checkout, which already handles it.
import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { couponRefusal, createOrderErrorMessage, deviceCode, executeTurnstile, resetTurnstile, storeOrderCredentials } from "./App";
import { currentLang } from "./i18n";
import { useConsentVersions } from "./Legal";

type Store = Awaited<ReturnType<typeof api.getStorefront>>;
type Spec = Store["brands"][number]["specs"][number];
type Pay = Spec["payments"][number];
type Order = NonNullable<Awaited<ReturnType<typeof api.createOrder>>["order"]>;
type Quote = { rate: string; receiver: string; note: string; qrUrl: string; networks: { key: string; name: string; address: string; hint: string }[] };

const QR_KEYS = new Set(["alipay", "wechat"]);
const yuan = (n: number) => `¥${n.toFixed(2)}`;
const field = "mt-1 w-full rounded-[12px] px-3.5 py-3 text-[14px] outline-none";
const fieldStyle = { background: "var(--bg)", border: "1px solid var(--line)", color: "var(--ink)" } as const;

/** which payments this sheet takes itself; the rest open the classic checkout */
export function liteHandles(p: Pay, settings: Record<string, string>): boolean {
  return QR_KEYS.has(p.methodKey) || (p.methodKey === "usdt" && settings.usdt_engine_enabled !== "1");
}

export function LiteCheckout({ spec, brandName, settings, terms, onClose, onClassic, onOrders }: {
  spec: Spec; brandName: string; settings: Record<string, string>; terms: Record<string, string>;
  onClose: () => void; onClassic: () => void; onOrders: () => void;
}) {
  const term = (k: string, fallback: string) => (terms[k] ?? "").trim() || fallback;
  const [payId, setPayId] = useState<number | null>(spec.payments[0]?.id ?? null);
  const [fulId, setFulId] = useState<number | null>(spec.fulfillment[0]?.id ?? null);
  const pay = spec.payments.find((p) => p.id === payId) ?? null;
  const ful = spec.fulfillment.find((f) => f.id === fulId) ?? null;
  const [email, setEmail] = useState("");
  const [email2, setEmail2] = useState("");
  const [password, setPassword] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [mustAck, setMustAck] = useState(false);
  const [legalAck, setLegalAck] = useState(false);
  const [proof, setProof] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [order, setOrder] = useState<Order | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [net, setNet] = useState("");
  const [copied, setCopied] = useState("");
  const versions = useConsentVersions();
  // 优惠券: checked by the same previewCoupon as the full shop.
  // A coupon that covers everything goes on to the classic checkout, which already asks about a 0 元 order.
  const base = spec.priceYuan + (ful?.priceDeltaYuan ?? 0);
  const [couponOpen, setCouponOpen] = useState(false);
  const [couponInput, setCouponInput] = useState("");
  const [coupon, setCoupon] = useState<{ code: string; name: string; discount: number; for: number } | null>(null);
  const [couponMsg, setCouponMsg] = useState("");
  const [couponFree, setCouponFree] = useState(false);
  const couponNow = coupon && coupon.for === base ? coupon : null; // another 发货方式 changes the amount: the coupon is checked again
  const total = couponNow ? Math.round((base - couponNow.discount) * 100) / 100 : base;
  const qr = pay ? QR_KEYS.has(pay.methodKey) : false;
  const wechat = pay?.methodKey === "wechat";
  const handled = pay ? liteHandles(pay, settings) : false;

  // the owner's 收款码 / USDT addresses for the chosen method (the same answer the classic page gets)
  useEffect(() => {
    if (!pay || !handled) { setQuote(null); return; }
    let alive = true;
    api.getPaymentInfo({ kind: "membership", methodKey: pay.methodKey, specId: spec.id, payableYuan: total })
      .then((q) => {
        if (!alive) return;
        const r = q as unknown as Record<string, unknown>;
        const s = (k: string) => String(r[k] ?? "");
        setQuote({
          rate: s("rate"),
          receiver: wechat ? s("wechatReceiver") : s("alipayReceiver"),
          note: wechat ? s("wechatNote") : s("alipayNote"),
          qrUrl: wechat ? s("wechatQrUrl") : s("alipayQrUrl"),
          networks: (r.networks as Quote["networks"] | undefined)?.length ? (r.networks as Quote["networks"]) : s("usdtAddress") ? [{ key: "default", name: s("usdtNetwork"), address: s("usdtAddress"), hint: "" }] : [],
        });
      })
      .catch(() => { if (alive) setQuote(null); });
    return () => { alive = false; };
  }, [pay?.id, handled, spec.id, total, wechat]);
  useEffect(() => { if (quote?.networks.length && !quote.networks.some((n) => n.key === net)) setNet(quote.networks[0]!.key); }, [quote, net]);
  // the page under the sheet stays put
  useEffect(() => { const o = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = o; }; }, []);

  const required = useMemo(() => ful?.requiredFields ?? [], [ful]);
  const check = (): string => {
    if (!pay) return "请选择收款方式";
    if (!ful) return "这个商品暂时不能下单，请联系客服";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return "请填写正确的邮箱";
    if (email.trim().toLowerCase() !== email2.trim().toLowerCase()) return "两次输入的邮箱不一致";
    if (password.length < 6) return "查单密码至少 6 位";
    for (const f of required) if (f.required && !(fields[f.key] ?? "").trim()) return `请填写 ${f.label || f.key}`;
    if (spec.mustReadAck === 1 && !mustAck) return "请先阅读并勾选同意购买须知";
    if (!legalAck) return "请先阅读并勾选同意服务条款和退款政策";
    if (qr && !proof.trim()) return wechat ? "付款后请填写微信交易单号" : "付款后请填写付款凭证";
    return "";
  };

  const useCoupon = async () => {
    const code = couponInput.trim();
    if (!code) return;
    setCouponMsg(""); setCouponFree(false);
    try {
      const r = await api.previewCoupon({ specId: spec.id, code, subtotalYuan: base, email: email.trim() || undefined, deviceCode: deviceCode() });
      if (!r.ok) { setCoupon(null); setCouponMsg(couponRefusal(r.reason, r)); return; }
      if (r.payableYuan <= 0) { setCoupon(null); setCouponFree(true); return; }
      setCoupon({ code: r.code || code, name: r.couponName, discount: r.discountYuan, for: base });
    } catch { setCouponMsg("网络不太好，请稍后再试"); }
  };

  const submit = async () => {
    const why = check();
    if (why) { setMsg(why); return; }
    if (!pay || !ful) return;
    if (pay.methodKey === "usdt" && !quote) { setMsg("收款信息还没读到，请稍等一下再点"); return; }
    setBusy(true); setMsg("正在提交…");
    try {
      let turnstileToken: string | undefined;
      const siteKey = (settings.turnstile_site_key ?? "").trim();
      if (siteKey) {
        try { turnstileToken = await executeTurnstile(siteKey); } catch { resetTurnstile(); setMsg("人机验证失败，请重试"); return; }
      }
      const r = await api.createOrder({
        specId: spec.id, fulfillmentOptionId: ful.id, paymentOptionId: pay.id,
        email: email.trim(), emailConfirm: email2.trim(), lookupPassword: password, fields,
        mustReadAck: mustAck, lang: currentLang(), legal: { agreed: legalAck, versions },
        paymentProof: qr ? proof.trim() : undefined, deviceCode: deviceCode(), couponCode: couponNow?.code,
        // the owner's rate, as the classic checkout does; without it the server falls back to the old fixed 6.64 (耄耋 2026-11-07)
        pinnedRate: pay.methodKey === "usdt" ? quote?.rate : undefined,
        ...(turnstileToken ? { turnstileToken } : {}),
      });
      if (!r.ok || !r.order) {
        if (r.reason === "turnstile_failed") resetTurnstile();
        if (r.reason.startsWith("coupon_")) { const why = couponRefusal(r.reason); setCoupon(null); setCouponOpen(true); setCouponMsg(why); setMsg(why); return; }
        setMsg(createOrderErrorMessage(r.reason, ful));
        return;
      }
      storeOrderCredentials(r.order.id, email.trim(), password);
      setOrder(r.order); setMsg("");
    } catch {
      setMsg("网络不太好，请稍后再试");
    } finally {
      setBusy(false);
    }
  };

  const copy = (what: string, text: string) => { void navigator.clipboard?.writeText(text); setCopied(what); window.setTimeout(() => setCopied(""), 1500); };
  const network = quote?.networks.find((n) => n.key === net) ?? quote?.networks[0] ?? null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center" style={{ background: "rgba(0,0,0,.45)" }} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="下单" onClick={(e) => e.stopPropagation()} className="max-h-[92vh] w-full max-w-[560px] overflow-y-auto rounded-t-[22px] px-4 pb-[max(env(safe-area-inset-bottom),16px)] pt-4" style={{ background: "var(--card)", color: "var(--ink)" }}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-[12px]" style={{ color: "var(--muted)" }}>{brandName}</p>
            <p className="text-[17px] font-black">{spec.name}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭" className="flex-none rounded-full px-3 py-1 text-[13px] font-bold" style={{ background: "var(--soft)" }}>关闭</button>
        </div>

        {order ? (
          <div className="mt-4 space-y-3">
            {order.paymentMethod === "usdt" && order.status !== "已支付" ? (
              <div className="rounded-[16px] p-4" style={{ background: "var(--soft)" }}>
                <p className="text-[13px] font-black">订单已创建，请按下面的金额转账</p>
                {quote && quote.networks.length > 1 ? (
                  <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="转账网络">
                    {quote.networks.map((n) => <button key={n.key} type="button" role="radio" aria-checked={n.key === network?.key} onClick={() => setNet(n.key)} className="rounded-full px-3 py-1.5 text-[12.5px] font-bold" style={n.key === network?.key ? { background: "var(--accent)", color: "var(--accent-ink)" } : { background: "var(--card)", border: "1px solid var(--line)" }}>{n.name}</button>)}
                  </div>
                ) : null}
                <p className="mt-3 text-[12px]" style={{ color: "var(--muted)" }}>应付 USDT{network ? `（${network.name}）` : ""}</p>
                <div className="flex items-center gap-2">
                  <p className="text-[24px] font-black">{order.usdtAmount ?? ""} USDT</p>
                  <button type="button" onClick={() => copy("amount", order.usdtAmount ?? "")} className="rounded-full px-3 py-1 text-[12px] font-bold" style={{ background: "var(--card)", border: "1px solid var(--line)" }}>{copied === "amount" ? "已复制" : "复制"}</button>
                </div>
                <p className="mt-3 text-[12px]" style={{ color: "var(--muted)" }}>收款地址</p>
                <div className="mt-1 flex items-center gap-2 rounded-[12px] p-3" style={{ background: "var(--card)", border: "1px solid var(--line)" }}>
                  <span className="min-w-0 flex-1 break-all text-[12.5px] font-semibold">{network?.address || "店主还没有填收款地址，请联系客服"}</span>
                  {network?.address ? <button type="button" onClick={() => copy("address", network.address)} className="flex-none rounded-full px-3 py-1 text-[12px] font-bold" style={{ background: "var(--accent)", color: "var(--accent-ink)" }}>{copied === "address" ? "已复制" : "复制"}</button> : null}
                </div>
                {network?.hint ? <p className="mt-2 text-[12px]" style={{ color: "var(--muted)" }}>{network.hint}</p> : null}
                <p className="mt-3 text-[12px] font-semibold leading-relaxed" style={{ color: "var(--muted)" }}>请选对网络，按显示的完整金额转账（小数点后的位数都要一样）。到账确认后发货，进度在「查询订单」里看。</p>
              </div>
            ) : (
              <div className="rounded-[16px] p-4" style={{ background: "var(--soft)" }}>
                <p className="text-[15px] font-black">{order.status === "已支付" || order.deliveryCredential ? "已付款，正在发货" : "订单已提交"}</p>
                <p className="mt-1.5 text-[13px] leading-relaxed">{order.status === "已支付" || order.deliveryCredential ? `卡密会发到 ${order.email}，也可以在「查询订单」里看。` : `店主核对到账后发货，卡密会发到 ${order.email}。可以在「查询订单」里看进度。`}</p>
              </div>
            )}
            <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>订单号 {order.id}（查单时用邮箱和你设的查单密码）</p>
            <button type="button" onClick={onOrders} className="w-full rounded-[14px] px-6 py-3 text-[15px] font-black" style={{ background: "var(--accent)", color: "var(--accent-ink)" }}>查询订单</button>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {spec.fulfillment.length > 1 ? (
              <fieldset>
                <legend className="text-[13px] font-bold">办理方式</legend>
                <div className="mt-2 space-y-2">
                  {spec.fulfillment.map((f) => (
                    <button key={f.id} type="button" role="radio" aria-checked={f.id === fulId} onClick={() => setFulId(f.id)} className="flex w-full items-center justify-between rounded-[14px] px-4 py-3 text-left" style={{ background: "var(--card)", border: `1.5px solid ${f.id === fulId ? "var(--accent)" : "var(--line)"}` }}>
                      <span className="text-[14px] font-bold">{f.name}</span>
                      {f.priceDeltaYuan ? <span className="text-[13px] font-bold">+{yuan(f.priceDeltaYuan)}</span> : null}
                    </button>
                  ))}
                </div>
              </fieldset>
            ) : null}

            <fieldset>
              <legend className="text-[13px] font-bold">收款方式</legend>
              {spec.payments.length ? (
                <div className="mt-2 space-y-2" role="radiogroup" aria-label="收款方式">
                  {spec.payments.map((p) => (
                    <button key={p.id} type="button" role="radio" aria-checked={p.id === payId} onClick={() => { setPayId(p.id); setMsg(""); }} className="w-full rounded-[14px] px-4 py-3 text-left" style={{ background: "var(--card)", border: `1.5px solid ${p.id === payId ? "var(--accent)" : "var(--line)"}` }}>
                      <span className="block text-[14px] font-bold">{p.name}</span>
                      {p.description ? <span className="mt-0.5 block text-[12px]" style={{ color: "var(--muted)" }}>{p.description}</span> : null}
                    </button>
                  ))}
                </div>
              ) : <p className="mt-2 text-[13px]" style={{ color: "var(--muted)" }}>店主还没有设置收款方式，请联系客服。</p>}
            </fieldset>

            {pay && !handled ? (
              <div className="rounded-[16px] p-4" style={{ background: "var(--soft)" }}>
                <p className="text-[13px] leading-relaxed">这个收款方式在下单页付款。</p>
                <button type="button" onClick={onClassic} className="mt-3 w-full rounded-[14px] px-6 py-3 text-[15px] font-black" style={{ background: "var(--accent)", color: "var(--accent-ink)" }}>去下单页付款</button>
              </div>
            ) : (
              <>
                <div className="space-y-2.5">
                  <p className="text-[13px] font-bold">收货邮箱</p>
                  <p className="-mt-1.5 text-[12px]" style={{ color: "var(--muted)" }}>卡密只发到这个邮箱，填错无法补发，请仔细核对。</p>
                  <input aria-label="收货邮箱" type="email" inputMode="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" className={field} style={fieldStyle} />
                  <input aria-label="再输一次邮箱" type="email" inputMode="email" value={email2} onChange={(e) => setEmail2(e.target.value)} placeholder="再输一次邮箱" className={field} style={fieldStyle} />
                  <input aria-label="查单密码" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="查单密码（自己设，查订单时要用，至少 6 位）" className={field} style={fieldStyle} />
                  {required.map((f) => (
                    <label key={f.key} className="block">
                      <span className="text-[12.5px] font-bold">{f.label || f.key}{f.required ? "" : "（可不填）"}</span>
                      {f.multiline
                        ? <textarea aria-label={f.label || f.key} value={fields[f.key] ?? ""} onChange={(e) => setFields({ ...fields, [f.key]: e.target.value })} placeholder={f.placeholder} rows={3} className={field} style={fieldStyle} />
                        : <input aria-label={f.label || f.key} type={f.secret ? "password" : "text"} value={fields[f.key] ?? ""} onChange={(e) => setFields({ ...fields, [f.key]: e.target.value })} placeholder={f.placeholder} className={field} style={fieldStyle} />}
                    </label>
                  ))}
                </div>

                <div>
                  {couponNow ? (
                    <div className="flex items-center justify-between gap-2 rounded-[12px] px-3.5 py-3 text-[13px] font-bold" style={{ background: "var(--soft)" }}>
                      <span>{couponNow.name || "优惠券"} <span style={{ color: "var(--accent)" }}>-{yuan(couponNow.discount)}</span></span>
                      <button type="button" onClick={() => { setCoupon(null); setCouponInput(""); }} className="text-[12px] font-bold" style={{ color: "var(--muted)" }}>不用了</button>
                    </div>
                  ) : couponOpen ? (
                    <div className="flex gap-2">
                      <input aria-label="优惠券码" value={couponInput} onChange={(e) => setCouponInput(e.target.value)} placeholder="输入优惠券码" className={field + " !mt-0 flex-1"} style={fieldStyle} />
                      <button type="button" onClick={() => void useCoupon()} className="flex-none rounded-[12px] px-4 text-[13px] font-black" style={{ background: "var(--soft)", color: "var(--accent)" }}>使用</button>
                    </div>
                  ) : (
                    <button type="button" onClick={() => setCouponOpen(true)} className="text-[13px] font-bold" style={{ color: "var(--accent)" }}>有优惠券？</button>
                  )}
                  {couponMsg ? <p className="mt-2 text-[12.5px] font-semibold">{couponMsg}</p> : null}
                  {couponFree ? (
                    <p className="mt-2 text-[12.5px] font-semibold">这张券能抵全部金额，<button type="button" onClick={onClassic} className="font-black underline" style={{ color: "var(--accent)" }}>点这里去下单</button>（那边再填一次券码）。</p>
                  ) : null}
                </div>

                {qr ? (
                  <div className="rounded-[16px] p-4" style={{ background: "var(--soft)" }}>
                    <p className="text-[13px] font-black">先付款，再填{wechat ? "交易单号" : "付款凭证"}</p>
                    {quote?.receiver ? <p className="mt-2 text-[12px]" style={{ color: "var(--muted)" }}>收款人 <span className="font-bold" style={{ color: "var(--ink)" }}>{quote.receiver}</span></p> : null}
                    {quote?.qrUrl
                      ? <div className="mt-3 flex justify-center"><img src={quote.qrUrl} alt={wechat ? "微信收款码" : "支付宝收款码"} className="h-48 w-48 rounded-[14px] bg-white object-contain p-1.5" /></div>
                      : <p className="mt-3 text-[12.5px]" style={{ color: "var(--muted)" }}>店主还没有上传收款码，请联系客服。</p>}
                    <p className="mt-3 text-center text-[13px]">用{wechat ? "微信" : "支付宝"}扫码，付 <span className="text-[18px] font-black" style={{ color: "var(--accent)" }}>{yuan(total)}</span></p>
                    {quote?.note ? <p className="mt-1 text-center text-[12px]" style={{ color: "var(--muted)" }}>{quote.note}</p> : null}
                    <label className="mt-3 block">
                      <span className="text-[12.5px] font-bold">{wechat ? "微信交易单号" : term("pay.proof_alipay_label", "商户订单号（JYM_B_开头）")}</span>
                      <span className="mt-0.5 block text-[11.5px] leading-relaxed" style={{ color: "var(--muted)" }}>{wechat ? "付款后在微信「我 › 服务 › 钱包 › 账单」点开这笔付款，复制「交易单号」" : term("pay.proof_alipay_placeholder", "付款完成后，把 JYM_B_ 开头的商户订单号填到这里，注意不是支付宝交易号")}</span>
                      <input aria-label={wechat ? "微信交易单号" : "付款凭证"} value={proof} onChange={(e) => setProof(e.target.value)} placeholder={wechat ? "粘贴交易单号" : "粘贴单号"} className={field} style={fieldStyle} />
                    </label>
                  </div>
                ) : null}

                <div className="space-y-2 text-[12.5px] leading-relaxed">
                  {spec.mustReadAck === 1 ? (
                    <label className="flex items-start gap-2"><input type="checkbox" aria-label="同意购买须知" checked={mustAck} onChange={(e) => setMustAck(e.target.checked)} className="mt-0.5 h-4 w-4 flex-none" style={{ accentColor: "var(--accent)" }} /><span>我已阅读并同意购买须知</span></label>
                  ) : null}
                  <label className="flex items-start gap-2"><input type="checkbox" aria-label="同意服务条款、退款政策和隐私政策" checked={legalAck} onChange={(e) => setLegalAck(e.target.checked)} className="mt-0.5 h-4 w-4 flex-none" style={{ accentColor: "var(--accent)" }} /><span>我已阅读并同意<a href="#/legal/terms" target="_blank" rel="noreferrer" className="underline">《服务条款》</a><a href="#/legal/refund" target="_blank" rel="noreferrer" className="underline">《退款政策》</a><a href="#/legal/privacy" target="_blank" rel="noreferrer" className="underline">《隐私政策》</a>，并理解数字商品交付后不支持无理由退款。</span></label>
                </div>

                {/* */}
                <p className="text-[12px] leading-relaxed" style={{ color: "var(--muted, #6b7690)" }}>请在本页下单付款。私下转账出了问题，平台查不到，也帮不了你。</p>
                {msg ? <p role="alert" className="rounded-[12px] px-3 py-2.5 text-[13px] font-semibold" style={{ background: "var(--soft)" }}>{msg}</p> : null}
                <button type="button" disabled={busy || !pay} onClick={() => void submit()} className="w-full rounded-[14px] px-6 py-3.5 text-[15px] font-black disabled:opacity-50" style={{ background: "var(--accent)", color: "var(--accent-ink)" }}>
                  {busy ? "正在提交…" : qr ? `已付款，提交订单 ${yuan(total)}` : `下单，付 ${yuan(total)}`}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
