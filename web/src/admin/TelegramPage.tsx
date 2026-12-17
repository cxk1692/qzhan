// Telegram 提醒 (2026-11-06): 店主绑定自己的 Telegram，收新付款、待核对收款、待人工发货和异常提醒，只写笔数。绑定、谁绑了都在总控台
// (control/telegram.ts)，店里只问它 (server/src/modules/tg_alerts.ts)。一家店最多绑 3 个账号。
// Telegram 管店 (2026-11-12, server/src/modules/tg_manage.ts): 店主本人给每个账号打开「可以在 Telegram 里操作」，再定确认到账的上限。
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { encodeQr, qrSvgPath } from "../qr";
import { orderTime } from "./orderWords";
import { Badge, Button, ConfirmDialog, Panel, PanelHead, Skeleton, Toggle } from "./ui";

const plain = (reason: string) => reason.replace(/^[a-z_]+:\s*/, "");

function LinkQr({ link }: { link: string }) {
  const p = useMemo(() => { try { return qrSvgPath(encodeQr(link)); } catch { return null; } }, [link]);
  if (!p) return null;
  // always dark on white: a phone must be able to read it in any theme
  return <svg viewBox={`0 0 ${p.size} ${p.size}`} width={168} height={168} role="img" aria-label="绑定用的二维码" style={{ background: "#fff", borderRadius: 12, padding: 8 }}><path d={p.d} fill="#000" /></svg>;
}

export function TelegramPage() {
  const qc = useQueryClient();
  const [link, setLink] = useState<{ url: string; expiresAt: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [drop, setDrop] = useState<{ ref: string; name: string } | null>(null);
  const [caps, setCaps] = useState<{ pay: string; day: string } | null>(null);
  // while a link is open, watch for the bot to report the binding
  const q = useQuery({ queryKey: ["admin-telegram"], queryFn: () => api.adminTgStatus({}), refetchInterval: link ? 4000 : false });
  const d = q.data;
  const count = d?.chats.length ?? 0;
  const [seen, setSeen] = useState(-1);
  useEffect(() => {
    if (!d?.ok) return;
    if (link && seen >= 0 && count > seen) { setLink(null); setMsg({ ok: true, text: "绑好了。发一条测试看看能不能收到。" }); }
    setSeen(count);
  }, [count, d?.ok]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isPending) return <Skeleton lines={4} />;
  if (!d?.ok) return <Panel><PanelHead title="Telegram 提醒" /><p className="adm-pay-about">{plain(d?.reason ?? "读不出来，请刷新")}</p></Panel>;
  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin-telegram"] });
  const run = async (fn: () => Promise<{ ok: boolean; reason: string }>, okText: string) => {
    setBusy(true); setMsg(null);
    try {
      const r = await fn();
      setMsg(r.ok ? { ok: true, text: okText } : { ok: false, text: plain(r.reason) });
    } finally { setBusy(false); refresh(); }
  };
  const bind = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.adminTgBind({});
      if (r.ok) setLink({ url: r.link, expiresAt: r.expiresAt });
      else setMsg({ ok: false, text: plain(r.reason) });
    } finally { setBusy(false); }
  };
  const full = count >= d.max;
  return (
    <div>
      <Panel>
        <div className="adm-pay-top">
          <div className="adm-pay-title"><b>绑定的账号</b>{count ? <Badge tone="ok">已绑定 {count} 个</Badge> : <Badge>还没绑定</Badge>}</div>
        </div>
        <p className="adm-pay-about">新付款、待核对收款、待人工发货每分钟最多一条；收款设置被改、缺货这些异常马上发。只写笔数，不写卡密和顾客资料。Telegram 在中国大陆要翻墙才能用。</p>
        {!d.available ? <p className="adm-prod-msg" role="status">这家店现在的套餐没有 Telegram 提醒，提醒是停着的。升级或续费后自动恢复。</p> : null}
        {d.available && !d.botReady ? <p className="adm-prod-msg" role="status">平台的提醒机器人还没准备好，过一阵再来。</p> : null}
        {msg ? <p role={msg.ok ? "status" : "alert"} className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null}
        {d.chats.map((c) => (
          <div key={c.ref} className="adm-pay-top" style={{ marginTop: 10 }}>
            <div><b>{c.name || "（没有名字）"}</b>{c.username ? <span className="adm-prod-muted"> @{c.username}</span> : null}<br /><span className="adm-prod-muted">{orderTime(c.boundAt)} 绑定{c.lastOkAt ? `，最近一条 ${orderTime(c.lastOkAt)}` : ""}</span></div>
            <Button kind="text" size="sm" onClick={() => setDrop({ ref: c.ref, name: c.name || c.username || "这个账号" })}>解绑</Button>
          </div>
        ))}
        {d.available && d.botReady ? (
          <div className="adm-pay-form" style={{ marginTop: 14 }}>
            {link ? (
              <div>
                <p className="adm-pay-about">点下面的按钮打开 Telegram，再点「开始」就绑好了。手机没打开这个页面的话，用手机扫二维码。10 分钟内有效，只能用一次。</p>
                <p style={{ margin: "10px 0" }}><a className="adm-b" data-kind="primary" data-size="md" href={link.url} target="_blank" rel="noreferrer">打开 Telegram 绑定 ↗</a></p>
                <LinkQr link={link.url} />
                <p className="adm-prod-muted" style={{ marginTop: 8 }}>等你点「开始」……这一页会自动更新。</p>
              </div>
            ) : (
              <div className="actions" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <Button kind="primary" disabled={busy || full} onClick={() => void bind()}>{count ? "再绑一个账号" : "绑定 Telegram"}</Button>
                {count ? <Button disabled={busy} onClick={() => void run(() => api.adminTgTest({}), "测试消息发了，看一下 Telegram。")}>发一条测试</Button> : null}
              </div>
            )}
            {full ? <p className="adm-prod-muted" style={{ marginTop: 8 }}>一家店最多绑 {d.max} 个账号，要换人先解绑一个。</p> : null}
          </div>
        ) : null}
      </Panel>
      {count ? (
        <Panel className="mt-4">
          <div className="adm-pay-top">
            <div className="adm-pay-title"><b>订单提醒不响铃</b></div>
            <Toggle checked={d.silent} label="订单提醒不响铃" disabled={busy} onChange={(next) => void run(() => api.adminTgSilent({ silent: next }), next ? "订单提醒改成不响铃了。" : "订单提醒会响铃了。")} />
          </div>
          <p className="adm-pay-about">单子多的时候可以打开。收款设置被改这类要紧的提醒还是会响。</p>
        </Panel>
      ) : null}
      {count && d.manage ? (
        <Panel className="mt-4">
          <div className="adm-pay-top">
            <div className="adm-pay-title"><b>在 Telegram 里管店</b>{d.ops.length ? <Badge tone="ok">{d.ops.length} 个账号能操作</Badge> : <Badge>都只收提醒</Badge>}</div>
          </div>
          <p className="adm-pay-about">打开以后，这个账号在机器人里发 /menu 就能看今天、确认到账、放行、重试发货、查单、补发邮件、上下架、改价、复制上架、补卡密、处理合作申请、紧急停止和开关 AI 客服。卡密在 Telegram 里只能放进去，看不到；收款账号、退款、合作密钥和密码还是只在这里。只给你自己的账号打开，并给 Telegram 开两步验证。</p>
          {d.chats.map((c) => (
            <div key={c.ref} className="adm-pay-top" style={{ marginTop: 10 }}>
              <div><b>{c.name || "（没有名字）"}</b>{c.username ? <span className="adm-prod-muted"> @{c.username}</span> : null}<br /><span className="adm-prod-muted">{d.ops.includes(c.ref) ? "可以在 Telegram 里操作" : "只收提醒"}</span></div>
              <Toggle checked={d.ops.includes(c.ref)} label={`${c.name || "这个账号"} 可以在 Telegram 里操作`} disabled={busy} onChange={(next) => void run(() => api.adminTgOpsSave({ ref: c.ref, on: next }), next ? "打开了：这个账号发 /menu 就能管店。" : "关了：这个账号只收提醒。")} />
            </div>
          ))}
          <div className="adm-pay-form" style={{ marginTop: 14 }}>
            <p className="adm-pay-about">在 Telegram 里确认到账、放行的上限：超过的单子要到这里处理。今天已经用了 ¥{d.spentTodayYuan}。</p>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
              <label><span className="adm-prod-muted">单笔最多（元）</span><br /><input className="adm-input" inputMode="numeric" aria-label="单笔上限" value={caps?.pay ?? String(d.payCapYuan)} onChange={(e) => setCaps({ pay: e.target.value, day: caps?.day ?? String(d.dayCapYuan) })} /></label>
              <label><span className="adm-prod-muted">每天合计最多（元）</span><br /><input className="adm-input" inputMode="numeric" aria-label="每天上限" value={caps?.day ?? String(d.dayCapYuan)} onChange={(e) => setCaps({ pay: caps?.pay ?? String(d.payCapYuan), day: e.target.value })} /></label>
              <Button disabled={busy || !caps} onClick={() => {
                const c = caps;
                if (!c) return;
                const pay = Number(c.pay), day = Number(c.day);
                if (!Number.isInteger(pay) || !Number.isInteger(day) || pay < 0 || day < 0 || pay > 2000 || day > 20000) { setMsg({ ok: false, text: "上限要填整数：单笔 0–2000 元，每天 0–20000 元。" }); return; }
                void run(() => api.adminTgOpsSave({ payCapYuan: pay, dayCapYuan: day }), "上限保存了。").then(() => setCaps(null));
              }}>保存上限</Button>
            </div>
          </div>
        </Panel>
      ) : null}
      <ConfirmDialog
        open={!!drop} title={`解绑 ${drop?.name ?? ""}？`} consequence="这个 Telegram 账号不再收到这家店的提醒，平台也不再保存它的账号编号。" reversible
        confirmLabel="解绑" danger busy={busy}
        onConfirm={() => { const r = drop; setDrop(null); if (r) void run(() => api.adminTgUnbind({ ref: r.ref, secondConfirm: true }), "已解绑。"); }}
        onCancel={() => setDrop(null)}
      />
    </div>
  );
}
