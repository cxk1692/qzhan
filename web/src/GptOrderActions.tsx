// 顾客查订单页上 GPT 自动代充订单的三种提示（2026-10-28，docs/plans/orbitcard）：
// - queued：排队中，余额补足后自动处理；
// - captcha：订单页打开时向服务端现查链接，只放在内存里（不进浏览器存储、不打日志），点「完成人机验证」时
//   window.open(url, "_blank", "noopener,noreferrer") 打开（保留 # 后的票据）；不自动弹窗；过期或换了新一轮就重新查；
// - session：session 失效，重新粘贴（服务端用新的身份重新提交，不用重新付款）。
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { tz } from "./i18n";

const gptApi = api as unknown as {
  customerGptCaptcha: (args: { orderId: string; email: string; lookupPassword: string }) => Promise<{ ok: boolean; reason: string; url: string; captchaId: string; expiresAt: string }>;
  customerGptResubmitSession: (args: { orderId: string; email: string; lookupPassword: string; sessionJson: string }) => Promise<{ ok: boolean; reason: string }>;
};
const plain = (reason: string) => { const i = reason.indexOf(": "); return i > 0 ? reason.slice(i + 2) : reason || tz("请稍后再试"); };

export function GptOrderActions({ order, email, lookupPassword, onChanged }: { order: { id: string; gptAction?: string }; email: string; lookupPassword: string; onChanged: () => void }) {
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState("");
  const action = order.gptAction ?? "";
  // the link lives only in this ref (memory) for as long as the page is open
  const link = useRef<{ url: string; id: string; expiresAt: string } | null>(null);
  const fetchLink = async (again: boolean) => {
    setBusy(true);
    try {
      const r = await gptApi.customerGptCaptcha({ orderId: order.id, email, lookupPassword });
      if (r.ok && r.url.startsWith("https://")) {
        const isNew = link.current?.id !== r.captchaId;
        link.current = { url: r.url, id: r.captchaId, expiresAt: r.expiresAt };
        setMsg(again ? (isNew ? tz("验证入口已更新，请再点一次「完成人机验证」。") : tz("请再点一次「完成人机验证」。")) : "");
      } else { link.current = null; setMsg(plain(r.reason)); }
    } catch { setMsg(tz("网络错误，请稍后再试")); }
    finally { setBusy(false); }
  };
  useEffect(() => { if (action === "captcha") void fetchLink(false); }, [action, order.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!action) return null;

  if (action === "queued") {
    return <p className="mt-2 rounded-[14px] border-2 border-sky-200 bg-sky-50 p-3 text-[12.5px] font-semibold leading-relaxed text-sky-900">{tz("排队中：余额补足后会自动处理，不需要你做什么。")}</p>;
  }
  if (action === "captcha") {
    const open = () => {
      const l = link.current;
      if (l && Date.parse(l.expiresAt || "") > Date.now() + 5000) {
        window.open(l.url, "_blank", "noopener,noreferrer");
        setMsg(tz("验证页面已打开。完成后我们会继续办理，这里不用刷新。"));
      } else { void fetchLink(true); }
    };
    return (
      <div className="mt-2 rounded-[14px] border-2 border-amber-300 bg-amber-50 p-3">
        <p className="text-[12.5px] font-semibold leading-relaxed text-amber-900">{tz("办理需要一次人机验证，请点下面的按钮完成。不要重新下单。")}</p>
        <button type="button" disabled={busy} onClick={open} className="jelly-press mt-2 w-full rounded-full border-2 border-black bg-black py-2.5 text-[13px] font-black text-white disabled:opacity-50">{busy ? tz("正在准备验证入口…") : tz("完成人机验证")}</button>
        {msg ? <p role="status" className="mt-2 text-[12px] font-bold text-amber-900">{msg}</p> : null}
      </div>
    );
  }
  if (action === "session") {
    const submit = async () => {
      if (!session.trim()) { setMsg(tz("请先粘贴 session")); return; }
      setBusy(true); setMsg("");
      try {
        const r = await gptApi.customerGptResubmitSession({ orderId: order.id, email, lookupPassword, sessionJson: session.trim() });
        if (r.ok) { setSession(""); setMsg(tz("已重新提交，我们会继续办理。")); onChanged(); }
        else setMsg(plain(r.reason));
      } catch { setMsg(tz("网络错误，请稍后再试")); }
      finally { setBusy(false); }
    };
    return (
      <div className="mt-2 rounded-[14px] border-2 border-red-200 bg-red-50 p-3">
        <p className="text-[12.5px] font-semibold leading-relaxed text-red-900">{tz("你的 ChatGPT session 已经失效。请重新登录 chatgpt.com，打开 chatgpt.com/api/auth/session，把页面上的全部内容复制粘贴到下面。不用重新付款。")}</p>
        <textarea aria-label={tz("重新粘贴 session")} value={session} onChange={(e) => setSession(e.target.value)} rows={4} className="mt-2 w-full rounded-[12px] border-2 border-[#dde4ef] bg-white p-2 text-[12px]" placeholder="{&quot;accessToken&quot;: …}" />
        <button type="button" disabled={busy} onClick={() => void submit()} className="jelly-press mt-2 w-full rounded-full border-2 border-black bg-black py-2.5 text-[13px] font-black text-white disabled:opacity-50">{busy ? tz("提交中…") : tz("重新贴 session")}</button>
        {msg ? <p role="status" className="mt-2 text-[12px] font-bold text-red-900">{msg}</p> : null}
      </div>
    );
  }
  return null;
}
