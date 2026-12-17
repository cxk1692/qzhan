// 大单先放行: above these numbers an order waits in 「要处理」 even when the payment looks fine. A shop elsewhere lost 513 codes
// in 3 minutes to forged payment notices; this is the second lock, after asking the gateway itself.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api";
import { Button, Panel } from "./ui";

export function BigOrderCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-paysettings"], queryFn: () => api.adminGetPaymentSettings({}) });
  const s = q.data?.ok ? q.data.settings : null;
  const [yuan, setYuan] = useState("");
  const [qty, setQty] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (s) { setYuan((v) => v || (s.big_order_hold_yuan ?? "2000")); setQty((v) => v || (s.big_order_hold_qty ?? "20")); } }, [s]);
  const save = async () => {
    if (!/^\d+$/.test(yuan.trim()) || !/^\d+$/.test(qty.trim())) { setMsg({ ok: false, text: "要填 0 或正整数" }); return; }
    setBusy(true); setMsg(null);
    try {
      for (const [key, value] of [["big_order_hold_yuan", yuan.trim()], ["big_order_hold_qty", qty.trim()]] as const) {
        const r = await api.adminUpdateSetting({ key, value });
        if (!r.ok) { setMsg({ ok: false, text: r.reason.replace(/^[a-z_]+:\s*/, "") }); return; }
      }
      setMsg({ ok: true, text: "已保存。" });
      void qc.invalidateQueries({ queryKey: ["admin-paysettings"] });
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); } finally { setBusy(false); }
  };
  return (
    <Panel aria-label="大单先放行">
      <div className="adm-pay-title"><b>大单先放行</b></div>
      <p className="adm-pay-about">自动确认到账的订单，超过下面任一个数就先扣住，不发货，等你到「要处理」核对后放行。同一个邮箱 24 小时内的付款会合起来算。填 0 就是不限。你手动确认的订单不受影响。</p>
      <div className="adm-pay-form">
        <label className="adm-field"><span>金额超过（元）</span><input className="adm-input" inputMode="numeric" aria-label="大单金额上限" value={yuan} onChange={(e) => setYuan(e.target.value)} /></label>
        <label className="adm-field"><span>件数超过</span><input className="adm-input" inputMode="numeric" aria-label="大单件数上限" value={qty} onChange={(e) => setQty(e.target.value)} /></label>
        <div><Button kind="primary" size="sm" disabled={busy || !s} onClick={() => void save()}>{busy ? "正在保存…" : "保存"}</Button></div>
        {msg ? <p role={msg.ok ? "status" : "alert"} className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null}
      </div>
    </Panel>
  );
}
