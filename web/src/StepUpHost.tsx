// 「再输一次验证码」小框（后台改版 L2）。服务端对退款、确认付款、支付宝账号、结算打款、收款地址、密钥管理
// 回 `step_up_required: …` 时，api.ts 调这里注册的处理函数：弹框 → authStepUp → 成功就让原请求重试一次。
// 挂在 main.tsx 最外层，店主后台和合作中心共用。样式用后台的 .adm-* 零件。
import { useEffect, useRef, useState } from "react";
import { setStepUpHandler } from "./api";
import { authReasonText, authStepUp } from "./auth";

type Pending = { reason: string; resolve: (ok: boolean) => void };

export function StepUpHost() {
  const [pending, setPending] = useState<Pending | null>(null);
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const queue = useRef<Promise<boolean> | null>(null);

  useEffect(() => {
    setStepUpHandler((reason) => {
      // 同时有几个请求被要求验证时只弹一次框，大家等同一个结果
      if (queue.current) return queue.current;
      const p = new Promise<boolean>((resolve) => { setCode(""); setMsg(""); setPending({ reason, resolve }); });
      queue.current = p;
      void p.finally(() => { queue.current = null; });
      return p;
    });
    return () => setStepUpHandler(null);
  }, []);
  useEffect(() => { if (pending) window.setTimeout(() => inputRef.current?.focus(), 50); }, [pending]);

  if (!pending) return null;
  const close = (ok: boolean) => { pending.resolve(ok); setPending(null); };
  const detail = pending.reason.includes(":") ? pending.reason.slice(pending.reason.indexOf(":") + 1).trim() : "";
  const submit = async () => {
    if (busy) return;
    if (code.length < 6) { setMsg("输入验证器里的 6 位数字。"); return; }
    setBusy(true); setMsg("");
    try {
      const r = await authStepUp(code);
      if (r.ok) { close(true); return; }
      setMsg(authReasonText(r.reason === "forbidden" ? "bad_totp" : r.reason));
      setCode("");
    } finally { setBusy(false); }
  };

  return (
    <div className="adm fixed inset-0 z-[200] flex items-end justify-center bg-black/60 p-3 sm:items-center" style={{ background: "rgba(0,0,0,0.6)" }} role="dialog" aria-modal="true" aria-labelledby="step-up-title" onKeyDown={(e) => { if (e.key === "Escape") close(false); }}>
      <form className="adm-card w-full max-w-[380px] p-5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <h2 id="step-up-title" className="font-display text-[18px] font-black">再输一次验证码</h2>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#aeaeb2]">这一步涉及钱或密钥，要确认是你本人。输入验证器里现在的 6 位数字，确认后这一步会自动继续。{detail ? `（${detail}）` : ""}</p>
        <input ref={inputRef} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" aria-label="验证器里的 6 位数字" className="adm-input adm-input-code mt-4 w-full" />
        {msg ? <p role="alert" className="adm-alert mt-3">{msg}</p> : null}
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={() => close(false)} className="adm-btn-ghost jelly-press flex-1">先不做了</button>
          <button type="submit" disabled={busy} className="adm-btn-primary jelly-press flex-[2]">{busy ? "正在确认…" : "确认并继续"}</button>
        </div>
      </form>
    </div>
  );
}
