// 合作伙伴站的支付宝付款页. 公司支付宝签约的是主站 aiqq.io，
// 所以合作伙伴站上选支付宝付款时，顾客先到主站的这个页面：https://aiqq.io/pay/<订单号>?t=<短时签名>。
// 页面只显示商品名、数量、下单价、支付宝手续费和合计，加一个「用支付宝付款」按钮；
// 没有商店导航、商品列表、主站价格或链接。付完款支付宝把顾客送回合作伙伴站的订单页。
import { useEffect, useState, type ReactNode } from "react";
import { api } from "./api";
import { detectLang, setCurrentLang, tf, tz } from "./i18n";

type Info = Awaited<ReturnType<typeof api.getPayHandoff>>;

/** /pay/<order id>?t=<token> → the order id and token, or null. */
export function payHandoffRoute(): { orderId: string; token: string } | null {
  const m = window.location.pathname.match(/^\/pay\/([A-Za-z0-9_-]{1,80})\/?$/);
  const token = new URLSearchParams(window.location.search).get("t") ?? "";
  return m && token ? { orderId: m[1]!, token } : null;
}

const REASON_TEXT: Record<string, string> = {
  handoff_expired: "这个付款链接已经过期（30 分钟内有效）。请回到下单的网站，在订单里重新点「去支付」。",
  handoff_invalid: "这个付款链接无效。请回到下单的网站，在订单里重新点「去支付」。",
};
const payFailText = (reason: string): string => {
  if (REASON_TEXT[reason]) return tz(REASON_TEXT[reason]!);
  if (reason.startsWith("alipay_daily_limit")) return tz("支付宝今天的收款额度快用完了，请回到下单的网站换一种付款方式");
  if (reason.startsWith("alipay_not_configured")) return tz("支付宝暂时不能用，请回到下单的网站换一种付款方式");
  if (reason === "order_voided" || reason.startsWith("illegal_from_")) return tz("这张订单现在不能付款了，请回到下单的网站查看订单");
  return tz("创建支付失败，请稍后重试");
};

export function PayHandoffPage({ orderId, token }: { orderId: string; token: string }) {
  setCurrentLang(detectLang());
  const [info, setInfo] = useState<Info | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    document.title = tz("安全支付");
    let alive = true;
    api.getPayHandoff({ orderId, token })
      .then((r) => { if (alive) setInfo(r); })
      .catch(() => { if (alive) setLoadError(true); });
    return () => { alive = false; };
  }, [orderId, token]);

  const pay = async () => {
    if (pending) return;
    setPending(true);
    setMessage("");
    try {
      const r = await api.payHandoffAlipay({ orderId, token });
      if (r.ok && r.payUrl) {
        window.location.href = r.payUrl;
        return;
      }
      setMessage(payFailText(r.reason));
    } catch {
      setMessage(tz("网络错误，请检查网络后重试"));
    }
    setPending(false);
  };

  const back = info?.backUrl ? (
    <a href={info.backUrl} className="mt-5 inline-block text-[13px] font-bold text-[#1677ff] underline">{tz("回到订单")}</a>
  ) : null;

  let body: ReactNode;
  if (loadError) {
    body = <p role="alert" className="mt-4 text-[14px] font-bold leading-relaxed text-[#c0392b]">{tz("网络错误，请检查网络后刷新页面")}</p>;
  } else if (!info) {
    body = <p role="status" className="mt-4 text-[14px] text-[#6b7280]">{tz("正在读取订单…")}</p>;
  } else if (!info.ok) {
    body = <><p role="alert" className="mt-4 text-[14px] font-bold leading-relaxed text-[#374151]">{tz(REASON_TEXT[info.reason] ?? REASON_TEXT.handoff_invalid!)}</p>{back}</>;
  } else {
    body = (
      <>
        <ul className="mt-5 space-y-2 text-left">
          {info.items.map((it) => (
            <li key={it.name} className="flex items-start justify-between gap-3 text-[14px] text-[#111827]">
              <span className="min-w-0 break-words font-bold">{it.name}</span>
              <span className="flex-none text-[#6b7280]">× {it.quantity}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-4 space-y-1.5 border-t border-[#e5e7eb] pt-4 text-[14px]">
          <div className="flex justify-between text-[#4b5563]"><dt>{tz("商品金额")}</dt><dd>¥{info.orderAmountYuan}</dd></div>
          <div className="flex justify-between text-[#4b5563]"><dt>{tz("支付宝手续费")}</dt><dd>¥{info.feeYuan}</dd></div>
          <div className="flex justify-between pt-1 text-[16px] font-black text-[#111827]"><dt>{tz("合计")}</dt><dd>¥{info.payableYuan}</dd></div>
        </dl>
        {info.state === "paid" ? (
          <><p role="status" className="mt-5 text-[14px] font-bold text-[#15803d]">{tz("这张订单已经付过款了。")}</p>{back}</>
        ) : info.state === "closed" ? (
          <><p role="status" className="mt-5 text-[14px] font-bold text-[#374151]">{tz("这张订单现在不能付款了，请回到下单的网站查看订单")}</p>{back}</>
        ) : (
          <>
            {message ? <p role="alert" className="mt-4 text-[13px] font-bold leading-relaxed text-[#c0392b]">{message}</p> : null}
            <button type="button" disabled={pending} onClick={() => void pay()} className="mt-6 w-full rounded-full bg-[#1677ff] px-6 py-3.5 text-[16px] font-black text-white disabled:opacity-60">
              {pending ? tz("正在打开支付宝…") : tz("用支付宝付款")}
            </button>
            <p className="mt-3 text-[12px] leading-relaxed text-[#6b7280]">{tf("付款后会自动回到订单页。这个页面 {0} 分钟内有效。", 30)}</p>
          </>
        )}
      </>
    );
  }

  return (
    <main className="flex min-h-screen items-start justify-center bg-[#f3f4f6] px-4 py-10 sm:items-center" style={{ colorScheme: "light" }}>
      <div className="w-full max-w-[420px] rounded-[20px] bg-white p-6 text-center shadow-sm">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[#e8f1ff]" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#1677ff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg></div>
        <h1 className="mt-3 text-[22px] font-black text-[#111827]">{tz("安全支付")}</h1>
        {info?.ok ? <p className="mt-1 text-[12px] text-[#6b7280]">{tf("订单号 {0}", orderId)}</p> : null}
        {body}
      </div>
    </main>
  );
}
