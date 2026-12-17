// Telegram 群 (功能挂件 owner_tg_group, 2026-11-06): 店主把机器人拉进自己的 Telegram 群：进群人机验证、防广告、防冒充、管理指令、免费抽奖。
// 这家店没有机器人的钥匙，绑定、设置、抽奖和记录都在总控台 (control/tg_group.ts)，店里只问它 (server/src/modules/tg_group_admin.ts)。
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { encodeQr, qrSvgPath } from "../qr";
import { orderTime } from "./orderWords";
import { Badge, Button, ConfirmDialog, EmptyState, Panel, Skeleton, Toggle } from "./ui";

const plain = (reason: string) => reason.replace(/^[a-z_]+:\s*/, "");
const ACTIONS: Record<string, string> = { captcha_sent: "发了进群验证", captcha_passed: "通过验证", captcha_failed: "验证没过，移出", captcha_timeout: "验证超时，移出", captcha_skipped: "没法验证", bot_removed: "移出机器人", impersonation: "冒充，禁言", muted: "禁言", unmuted: "解除禁言", banned: "封禁", unbanned: "解封", kicked: "移出", warned: "警告", deleted: "删除消息", pinned: "置顶" };
const UNDOABLE = new Set(["captcha_failed", "captcha_timeout", "bot_removed", "impersonation", "muted", "banned", "kicked"]);
const STATUS: Record<string, string> = { open: "进行中", drawn: "已开奖", cancelled: "已取消" };
/** under the name: which account it really is (a name can be copied, the username and the number cannot) */
function Account({ id, username }: { id: string; username?: string }) {
  const u = /^@?([A-Za-z][A-Za-z0-9_]{3,31})$/.exec((username ?? "").trim())?.[1] ?? "";
  const n = /^[1-9]\d{2,19}$/.test(id) ? id : "";
  const parts = [
    u ? <a key="u" href={`https://t.me/${u}`} target="_blank" rel="noopener noreferrer">@{u}</a> : n ? <span key="u">没有用户名</span> : null,
    n ? <span key="n">ID <a href={`tg://user?id=${n}`} title="在 Telegram 里打开">{n}</a></span> : id ? <span key="n">ID {id}</span> : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return <><br /><span className="adm-prod-muted">{parts.flatMap((p, i) => (i ? [" · ", p] : [p]))}</span></>;
}
type Status = Awaited<ReturnType<typeof api.adminTgGroupStatus>>;
type Group = Status["groups"][number];
type Msg = { ok: boolean; text: string } | null;

function LinkQr({ link }: { link: string }) {
  const p = useMemo(() => { try { return qrSvgPath(encodeQr(link)); } catch { return null; } }, [link]);
  if (!p) return null;
  return <svg viewBox={`0 0 ${p.size} ${p.size}`} width={168} height={168} role="img" aria-label="绑定用的二维码" style={{ background: "#fff", borderRadius: 12, padding: 8 }}><path d={p.d} fill="#000" /></svg>;
}
const Note = ({ msg }: { msg: Msg }) => (msg ? <p role={msg.ok ? "status" : "alert"} className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null);

function GroupSettings({ g, onDone }: { g: Group; onDone: () => void }) {
  const s = g.settings;
  const [captcha, setCaptcha] = useState(s.captcha);
  const [f, setF] = useState({ captchaSeconds: String(s.captchaSeconds), linkBlockHours: String(s.linkBlockHours), bannedWords: s.bannedWords.join("\n"), protectedNames: s.protectedNames.join("\n"), allowDomains: s.allowDomains.join("\n"), welcome: s.welcome, rules: s.rules });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.adminTgGroupSave({ chat: g.chatId, captcha, ...f, captchaSeconds: Number(f.captchaSeconds), linkBlockHours: Number(f.linkBlockHours) });
      setMsg(r.ok ? { ok: true, text: "保存了。" } : { ok: false, text: plain(r.reason) });
      if (r.ok) onDone();
    } finally { setBusy(false); }
  };
  return (
    <div className="adm-pay-form">
      <div className="adm-pay-top"><div className="adm-pay-title"><b>进群人机验证</b></div><Toggle checked={captcha} label="进群人机验证" onChange={setCaptcha} /></div>
      <label className="adm-field"><span>验证时间（秒）</span><input className="adm-input" inputMode="numeric" value={f.captchaSeconds} onChange={set("captchaSeconds")} /></label>
      <label className="adm-field"><span>新人多久内不能发链接和转发（小时，0 = 不限）</span><input className="adm-input" inputMode="numeric" value={f.linkBlockHours} onChange={set("linkBlockHours")} /></label>
      <label className="adm-field"><span>违禁词（一行一个，谁发都删，管理员除外）</span><textarea className="adm-input" rows={4} value={f.bannedWords} onChange={set("bannedWords")} /></label>
      <label className="adm-field"><span>不许冒充的名字（一行一个，新人名字里有就禁言并提醒你）</span><textarea className="adm-input" rows={4} value={f.protectedNames} onChange={set("protectedNames")} /></label>
      <label className="adm-field"><span>新人也能发的网址（一行一个）</span><textarea className="adm-input" rows={2} value={f.allowDomains} onChange={set("allowDomains")} /></label>
      <label className="adm-field"><span>欢迎语（通过验证后发，60 秒后自动删）</span><textarea className="adm-input" rows={2} value={f.welcome} onChange={set("welcome")} /></label>
      <label className="adm-field"><span>群规（有人发 /rules 时显示）</span><textarea className="adm-input" rows={4} value={f.rules} onChange={set("rules")} /></label>
      <Note msg={msg} />
      <Button kind="primary" disabled={busy} onClick={() => void save()}>保存</Button>
    </div>
  );
}

function NewLottery({ groups, onDone }: { groups: Group[]; onDone: () => void }) {
  const [chat, setChat] = useState(groups[0]?.chatId ?? "");
  const [prize, setPrize] = useState("");
  const [winners, setWinners] = useState("1");
  const [when, setWhen] = useState("");
  const [maxEntries, setMax] = useState("");
  const [hours, setHours] = useState("0");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const send = async () => {
    setBusy(true); setMsg(null);
    try {
      const endsAt = when ? new Date(when).getTime() : 0; // the owner's own clock
      const r = await api.adminTgDrawCreate({ chat, prize, winners: Number(winners) || 0, endsAt, maxEntries: Number(maxEntries) || 0, minMemberHours: Number(hours) || 0 });
      setMsg(r.ok ? { ok: true, text: "抽奖发到群里了。" } : { ok: false, text: plain(r.reason) });
      if (r.ok) { setPrize(""); setWhen(""); setMax(""); onDone(); }
    } finally { setBusy(false); }
  };
  return (
    <Panel className="mt-4">
      <div className="adm-pay-top"><div className="adm-pay-title"><b>发起抽奖</b></div></div>
      <p className="adm-pay-about">群友点按钮参加，到时间或满人时机器人随机抽，在群里公布。必须免费参加，不要和付款挂钩。奖品由你自己发，机器人不发。管理员不能参加。</p>
      <div className="adm-pay-form">
        {groups.length > 1 ? <label className="adm-field"><span>发到哪个群</span><select className="adm-input" value={chat} onChange={(e) => setChat(e.target.value)}>{groups.map((g) => <option key={g.chatId} value={g.chatId}>{g.title || g.chatId}</option>)}</select></label> : null}
        <label className="adm-field"><span>奖品</span><input className="adm-input" maxLength={100} value={prize} onChange={(e) => setPrize(e.target.value)} /></label>
        <label className="adm-field"><span>中奖人数</span><input className="adm-input" inputMode="numeric" value={winners} onChange={(e) => setWinners(e.target.value)} /></label>
        <label className="adm-field"><span>开奖时间（可以不填）</span><input className="adm-input" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></label>
        <label className="adm-field"><span>满多少人开奖（可以不填）</span><input className="adm-input" inputMode="numeric" value={maxEntries} onChange={(e) => setMax(e.target.value)} /></label>
        <label className="adm-field"><span>进群满多少小时才能参加（0 = 不限）</span><input className="adm-input" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value)} /></label>
        <p className="adm-prod-muted">开奖时间和人数至少填一个，两个都填时先到的算。</p>
        <Note msg={msg} />
        <Button kind="primary" disabled={busy || !chat} onClick={() => void send()}>发到群里</Button>
      </div>
    </Panel>
  );
}

export function TgGroupPage() {
  const qc = useQueryClient();
  const [link, setLink] = useState<{ url: string; code: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [drop, setDrop] = useState<Group | null>(null);
  const q = useQuery({ queryKey: ["admin-tg-group"], queryFn: () => api.adminTgGroupStatus({}), refetchInterval: link ? 4000 : false });
  const d = q.data;
  const count = d?.groups.length ?? 0;
  const [seen, setSeen] = useState(-1);
  useEffect(() => {
    if (!d?.ok) return;
    if (link && seen >= 0 && count > seen) { setLink(null); setMsg({ ok: true, text: "绑好了。用小号进群试一次验证看看。" }); }
    setSeen(count);
  }, [count, d?.ok]); // eslint-disable-line react-hooks/exhaustive-deps
  if (q.isPending) return <Skeleton lines={4} />;
  if (!d?.ok) return <Panel><p className="adm-pay-about">{plain(d?.reason ?? "读不出来，请刷新")}</p></Panel>;
  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin-tg-group"] });
  const run = async (fn: () => Promise<{ ok: boolean; reason: string }>) => {
    setBusy(true); setMsg(null);
    try {
      const r = await fn();
      setMsg({ ok: r.ok, text: plain(r.reason) });
    } finally { setBusy(false); refresh(); }
  };
  const bind = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.adminTgGroupBind({});
      if (r.ok) setLink({ url: r.link, code: r.code });
      else setMsg({ ok: false, text: plain(r.reason) });
    } finally { setBusy(false); }
  };
  const titleOf = (chat: string) => d.groups.find((g) => g.chatId === chat)?.title ?? "";
  return (
    <div>
      <Panel>
        <div className="adm-pay-top"><div className="adm-pay-title"><b>Telegram 群机器人</b>{count ? <Badge tone="ok">已绑定 {count} 个群</Badge> : <Badge>还没绑定</Badge>}</div></div>
        <p className="adm-pay-about">新人进群先做人机验证；挡广告和冒充的人；管理员在群里回复某条消息发 /ban、/kick、/mute、/warn、/del、/pin 就能处理，发 /help 看全部；还能发起免费抽奖。Telegram 在中国大陆要翻墙才能用。</p>
        {!d.available ? <p className="adm-prod-msg" role="status">这家店现在的套餐没有群机器人，机器人是停着的。升级或续费后自动恢复。</p> : null}
        {d.available && !d.botReady ? <p className="adm-prod-msg" role="status">平台的群机器人还没准备好，过一阵再来。</p> : null}
        <Note msg={msg} />
        {d.available && d.botReady ? (
          link ? (
            <div className="adm-pay-form" style={{ marginTop: 14 }}>
              <p className="adm-pay-about">点下面的按钮打开 Telegram，选你的群，确认把机器人设为管理员，就绑好了。手机没打开这个页面的话，用手机扫二维码。10 分钟内有效。</p>
              <p style={{ margin: "10px 0" }}><a className="adm-b" data-kind="primary" data-size="md" href={link.url} target="_blank" rel="noreferrer">打开 Telegram 绑定 ↗</a></p>
              <LinkQr link={link.url} />
              <p className="adm-prod-muted" style={{ marginTop: 8 }}>机器人已经在群里的话，请群主或管理员在群里发 <code>/bind {link.code}</code>。这一页会自动更新。</p>
            </div>
          ) : <div style={{ marginTop: 14 }}><Button kind="primary" disabled={busy || count >= d.max} onClick={() => void bind()}>{count ? "再绑一个群" : "绑定一个群"}</Button>{count >= d.max ? <p className="adm-prod-muted" style={{ marginTop: 8 }}>一家店最多绑 {d.max} 个群。</p> : null}</div>
        ) : null}
      </Panel>
      {d.groups.map((g) => (
        <Panel key={g.chatId} className="mt-4">
          <div className="adm-pay-top">
            <div className="adm-pay-title"><b>{g.title || g.chatId}</b>{g.paused ? <Badge tone="warn">暂停了</Badge> : g.missing ? <Badge tone="warn">缺：{g.missing}</Badge> : <Badge tone="ok">工作中</Badge>}</div>
            <Button kind="text" size="sm" onClick={() => setDrop(g)}>解绑</Button>
          </div>
          <p className="adm-pay-about">记录到 {g.members} 人，正在等验证 {g.waiting} 人。{g.missing ? "到群设置里把缺的权限给机器人打开。" : ""}</p>
          <GroupSettings g={g} onDone={refresh} />
        </Panel>
      ))}
      {count && d.available ? <NewLottery groups={d.groups} onDone={refresh} /> : null}
      {d.lotteries.length ? (
        <Panel className="mt-4">
          <div className="adm-pay-top"><div className="adm-pay-title"><b>抽奖记录</b></div></div>
          {d.lotteries.map((l) => (
            <div key={l.id} className="adm-pay-top" style={{ marginTop: 12 }}>
              <div><b>{l.prize}</b> <Badge tone={l.status === "open" ? "ok" : "plain"}>{STATUS[l.status] ?? l.status}</Badge><br /><span className="adm-prod-muted">{titleOf(l.chat_id)} · {l.entries} 人参加 · {l.winners} 人中奖{l.ends_at ? ` · ${orderTime(l.ends_at)} 开奖` : ""}{l.max_entries ? ` · 满 ${l.max_entries} 人开奖` : ""}</span>{l.won.length ? <><br /><span>中奖：{l.won.map((w) => `${w.name || "（没有名字）"}${w.username ? ` @${w.username}` : ""}${w.won > 1 ? "（补抽）" : ""}`).join("、")}</span></> : null}</div>
              {l.status === "open" ? <Button kind="text" size="sm" disabled={busy} onClick={() => void run(() => api.adminTgDrawCancel({ id: l.id }))}>取消</Button> : l.status === "drawn" && d.available ? <Button kind="text" size="sm" disabled={busy} onClick={() => void run(() => api.adminTgDrawAgain({ id: l.id }))}>补抽 1 人</Button> : null}
            </div>
          ))}
        </Panel>
      ) : null}
      <Panel className="mt-4">
        <div className="adm-pay-top"><div className="adm-pay-title"><b>最近的操作</b></div></div>
        {d.log.length ? d.log.map((r) => (
          <div key={r.id} className="adm-pay-top" style={{ marginTop: 10 }}>
            <div><b>{r.user_name || r.user_id}</b> {ACTIONS[r.action] ?? r.action}{r.detail ? <span className="adm-prod-muted">：{r.detail}</span> : null}<Account id={r.user_id} username={r.user_username} /><br /><span className="adm-prod-muted">{orderTime(r.at)} · {r.by_name}</span></div>
            {r.undone_at ? <span className="adm-prod-muted">已撤销</span> : UNDOABLE.has(r.action) && r.user_id && d.available ? <Button kind="text" size="sm" disabled={busy} onClick={() => void run(() => api.adminTgGroupUndo({ id: r.id }))}>撤销</Button> : null}
          </div>
        )) : <EmptyState text="还没有记录。" />}
      </Panel>
      <ConfirmDialog
        open={!!drop} title={`解绑「${drop?.title ?? ""}」？`} consequence="机器人会退出这个群，这个群的成员记录、操作记录和抽奖记录都会删除。" reversible={false}
        confirmLabel="解绑" danger busy={busy}
        onConfirm={() => { const g = drop; setDrop(null); if (g) void run(() => api.adminTgGroupUnbind({ chat: g.chatId, secondConfirm: true })); }}
        onCancel={() => setDrop(null)}
      />
    </div>
  );
}
