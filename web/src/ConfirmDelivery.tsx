// 风险分 30–49 发货前确认链接 (2026-10-22). The customer's email links to
// /#/confirm/<token>; one 确认 button releases the order (same path as an admin
// release). An unknown, used or expired link shows a plain message.
import { useState } from "react";
import { api } from "./api";
import { detectLang, setCurrentLang, tz } from "./i18n";

type Stage = "ready" | "working" | "done" | "error";

const REASON_TEXT: Record<string, string> = {
  invalid: "这个确认链接无效。请检查邮件里的链接，或回到网站联系客服。",
  used: "这个确认链接已经用过了。订单的最新进度请在网站「查订单」里查看。",
  expired: "这个确认链接已经过期（24 小时内有效）。请回到网站联系客服处理。",
  not_waiting: "这张订单已经不需要确认了。订单的最新进度请在网站「查订单」里查看。",
};

export function ConfirmDeliveryPage({ token }: { token: string }) {
  setCurrentLang(detectLang());
  const [stage, setStage] = useState<Stage>("ready");
  const [message, setMessage] = useState("");
  const confirm = async () => {
    setStage("working");
    try {
      const r = await api.customerConfirmDelivery({ token });
      if (r.ok) {
        setStage("done");
        setMessage(r.delivered ? tz("已确认，订单已经发货，交付邮件马上就到。") : tz("已确认，订单正在发货，完成后会发邮件给你。"));
      } else {
        setStage("error");
        setMessage(tz(REASON_TEXT[r.reason] ?? REASON_TEXT.invalid!));
      }
    } catch {
      setStage("ready");
      setMessage(tz("网络出错了，请稍后再点一次。"));
    }
  };
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#0b0d12] px-4 text-white">
      <div className="w-full max-w-[400px] rounded-[20px] border border-[#c9a227]/40 bg-[#12151c] p-6 text-center">
        <h1 className="font-display text-[24px] font-black">{tz("确认发货")}</h1>
        {stage === "ready" || stage === "working" ? (
          <>
            <p className="mt-3 text-[14px] leading-relaxed text-white/80">{tz("为了你的付款安全，请确认这笔订单是你本人下的。确认后马上发货。")}</p>
            {message ? <p role="alert" className="mt-3 text-[13px] font-bold text-red-300">{message}</p> : null}
            <button type="button" disabled={stage === "working"} onClick={() => void confirm()} className="jelly-press mt-6 w-full rounded-full border-2 border-[#c9a227] bg-[#c9a227] px-6 py-3 text-[15px] font-black text-black disabled:opacity-60">
              {stage === "working" ? tz("正在确认…") : tz("确认")}
            </button>
            <p className="mt-4 text-[12px] leading-relaxed text-white/50">{tz("不是你下的单？请不要点，回到网站联系客服。")}</p>
          </>
        ) : (
          <p role="status" className={`mt-4 text-[14px] font-bold leading-relaxed ${stage === "done" ? "text-[#e6c766]" : "text-white/80"}`}>{message}</p>
        )}
        <button type="button" onClick={() => { window.location.replace(`${window.location.pathname}${window.location.search}`); }} className="mt-6 text-[13px] font-bold text-white/60 underline">
          {tz("回到首页")}
        </button>
      </div>
    </main>
  );
}
