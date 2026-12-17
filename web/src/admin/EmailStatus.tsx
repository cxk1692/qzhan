// 邮件页顶上（后台重整第 6 步，2026-11-02）：只有「发信状态」和「发一封给自己试试」。模板、哪些情况发邮件、发送记录、
// 换成自己的邮箱服务都收进下面的「更多设置」（Admin.tsx 原来的邮件页）。试发走 adminTestEmailInstance（写进发送记录）。
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { Badge, Button, Panel } from "./ui";

type Inst = { key: string; name: string; mode: string; providerType: string; fromName: string; fromAddress: string; status: string; lastTestOk: number };
type Usage = { monthUsed: number; monthQuota: number; todayUsed: number; dailyCap?: number; paused?: string };

export function EmailStatus({ instances, usage, defaultTo }: { instances: Inst[]; usage: Usage | undefined; defaultTo: string }) {
  const qc = useQueryClient();
  const live = instances.find((i) => i.mode === "live" && i.providerType !== "mock");
  const target = live ?? instances[0];
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // a hosted shop has its own daily allowance (set by the platform); aiqq.io sees the account's monthly quota
  const cap = usage?.dailyCap ?? 0;
  const full = !!usage && cap > 0 && usage.todayUsed >= cap;
  const near = !!usage && (cap > 0 ? usage.todayUsed >= cap * 0.9 : usage.monthQuota > 0 && usage.monthUsed >= usage.monthQuota * 0.9);
  const addr = (to || defaultTo).trim();

  const test = async () => {
    if (!target) return;
    setBusy(true); setMsg(null);
    try {
      const r = await api.adminTestEmailInstance({ key: target.key, to: addr });
      setMsg(r.ok ? { ok: true, text: live ? `已发到 ${addr}，几分钟内没收到就看看垃圾邮件。` : "发信还是测试：这封只记在发送记录里，不会真的发出去。" } : { ok: false, text: r.reason.replace(/^[a-z_]+:\s*/, "") });
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ["admin-email"] });
    }
  };

  return (
    <Panel className="adm-mail-status">
      <div className="adm-pay-top">
        <div className="adm-pay-title"><b>发信状态</b>{usage?.paused ? <Badge tone="bad">已暂停</Badge> : live ? (full ? <Badge tone="bad">今天的额度用完了</Badge> : near ? <Badge tone="warn">{cap ? "正常，今天的额度快用完" : "正常，本月额度快用完"}</Badge> : <Badge tone="ok">正常</Badge>) : <Badge tone="warn">测试</Badge>}</div>
      </div>
      <p className="adm-pay-about">
        {usage?.paused ? `平台暂停了本店的发信：${usage.paused}。暂停期间邮件不发出（顾客在订单页还能看到卡密），请联系平台。` : ""}
        {live
          ? `顾客的卡密、付款确认、退款这些邮件从「${live.fromName || "店名"} <${live.fromAddress || "noreply"}>」发出。`
          : "现在是测试：邮件只记在发送记录里，顾客收不到。平台给你配好发信以后，这里会变成「正常」。"}
        {usage ? (cap ? ` 今天发了 ${usage.todayUsed} / ${cap} 封（每天的发信额度，北京时间零点重新算${full ? "；今天后面的邮件不再发出，顾客在订单页还能看到卡密" : ""}）。` : ` 今天发了 ${usage.todayUsed} 封，本月 ${usage.monthUsed}${usage.monthQuota ? ` / ${usage.monthQuota}` : ""} 封。`) : ""}
      </p>
      <div className="adm-mail-test">
        <input className="adm-input" type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder={defaultTo || "你的邮箱"} aria-label="试发到这个邮箱" />
        <Button kind="outline" size="sm" disabled={busy || !target || !addr} onClick={() => void test()}>{busy ? "正在发…" : "发一封给自己试试"}</Button>
      </div>
      {msg ? <p role={msg.ok ? "status" : "alert"} className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null}
    </Panel>
  );
}
