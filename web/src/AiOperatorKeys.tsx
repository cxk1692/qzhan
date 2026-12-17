// 店主把密钥放进自己选的连接器，聊天指令里不带密钥。
import { Badge, Button, Panel, RadioCards, goAdmin } from "./admin/ui";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { KEY_LOGIN_LINK } from "./AdminLogin";
import { aiStarterPrompt } from "./admin/aiStarter";
import { confirmBox } from "./admin/dialogs";
// 用 AI 运营密钥登录后看得到的页面：页面登记表 adminPages.ts 里标了 operator 的那几页。

const reasonText = (reason: string) => (reason.includes(": ") ? reason.slice(reason.indexOf(": ") + 2) : reason);
const fmtDate = (t: number | null) => (t ? new Date(t + 8 * 3600_000).toISOString().slice(0, 10) : "不过期");
const fmtTime = (t: number) => new Date(t + 8 * 3600_000).toISOString().slice(5, 16).replace("T", " ");
const REQUEST_STATUS: Record<string, string> = { done: "已同意，已执行", failed: "同意了，但没执行成功", rejected: "已拒绝", expired: "过期作废", running: "正在执行" };

/** 等你点头 (AI 托管第二步): nothing an AI asks for happens until the owner says yes here; approving asks for the authenticator code (api.ts) */
function AiRequestsPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-ai-requests"], queryFn: () => api.adminAiRequests({ limit: 10 }), retry: false, refetchInterval: 60_000 });
  const [busy, setBusy] = useState(0);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const decide = async (id: number, approve: boolean, summary: string, kind: string) => {
    const money = kind === "refund" || kind === "confirm_paid";
    const ask = approve
      ? `同意这件事？\n\n${summary}\n\n${kind === "confirm_paid" ? "请先在你自己的收款记录里看到这笔钱。确认后就发货。" : kind === "refund" ? "和你在订单里点「办理退款」一样，钱要你自己退给顾客。" : "同意后马上生效。"}`
      : `拒绝这件事？\n\n${summary}`;
    if ((money || approve) && !(await confirmBox(ask))) return;
    setBusy(id); setMsg(null);
    try {
      const r = await api.adminAiRequestDecide({ id, approve });
      setMsg(r.ok ? { ok: true, text: approve ? "已同意，已执行。" : "已拒绝。" } : { ok: false, text: reasonText(r.reason) });
    } catch { setMsg({ ok: false, text: "没处理成，请稍后再试。" }); } finally {
      setBusy(0);
      void qc.invalidateQueries({ queryKey: ["admin-ai-requests"] });
      void qc.invalidateQueries({ queryKey: ["admin-brief"] });
    }
  };
  if (!q.data?.ok) return q.isPending ? null : <p role="alert">申请暂时读不到，请刷新重试。</p>;
  const { pending, recent } = q.data;
  if (!pending.length && !msg && !recent.length) return null;
  return (
    <div className="adm-connect-requests">
      <h3 className="text-[13px] font-black text-white/80">等你点头{pending.length ? `（${pending.length}）` : ""}</h3>
      <p className="mt-1 text-[12px] text-[#aeaeb2]">退款、确认到账、大幅改价、大额优惠和更换发货渠道，都要你同意。请核对系统列出的内容，单独判断 AI 的理由。</p>
      {msg ? <p role="status" className={msg.ok ? "mt-2 text-[12.5px] font-semibold text-[#86efac]" : "adm-alert mt-2"}>{msg.text}</p> : null}
      {pending.length === 0 ? <p className="mt-2 text-[12px] text-white/45">现在没有要你处理的。</p> : (
        <ul className="mt-2 space-y-2">
          {pending.map((r) => (
            <li key={r.id} className="rounded-[14px] border border-white/[0.08] bg-black/30 p-3">
              <p className="text-[13px] font-bold text-white">{r.summary}</p>
              <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-white/60">它说的理由：{r.reason}</p>
              <p className="mt-1 text-[11px] text-white/45">{r.by} · {fmtTime(r.createdAt)} · {r.kindLabel}</p>
              <div className="mt-2 flex gap-2">
                <button type="button" disabled={!!busy} onClick={() => void decide(r.id, true, r.summary, r.kind)} className="adm-btn-primary jelly-press">{busy === r.id ? "处理中…" : "同意"}</button>
                <button type="button" disabled={!!busy} onClick={() => void decide(r.id, false, r.summary, r.kind)} className="rounded-full border border-white/25 px-3 py-1.5 text-[11.5px] font-bold text-white/85">拒绝</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {recent.length ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-[12px] text-white/55">最近处理过的</summary>
          <ul className="mt-1.5 space-y-1">
            {recent.map((r) => <li key={r.id} className="text-[12px] leading-relaxed text-white/70">{fmtTime(r.decidedAt || r.createdAt)} · {r.summary} · <b>{REQUEST_STATUS[r.status] ?? r.status}</b>{r.result ? `（${r.result}）` : ""}</li>)}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function CopyField({ title, text, secret, long }: { title: string; text: string; secret?: boolean; long?: boolean }) {
  const [result, setResult] = useState("");
  const [show, setShow] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setResult("已复制"); }
    catch { setResult("请选中文字手动复制"); }
  };
  return (
    <div className="adm-copy-field">
      <span>{title}</span>
      <div>
        {long ? <textarea rows={3} aria-label={title} className="adm-input" value={text} readOnly onFocus={e => e.target.select()} />
          : <input aria-label={title} className="adm-input" type={secret && !show ? "password" : "text"} autoComplete="off" value={text} readOnly onFocus={e => e.target.select()} />}
        {secret && <Button size="sm" onClick={() => setShow(v => !v)}>{show ? "隐藏" : "显示"}</Button>}
        <Button size="sm" kind={secret ? "primary" : "outline"} onClick={() => void copy()}>复制{secret ? "密钥" : ""}</Button>
      </div>
      {result && <small role="status">{result}</small>}
    </div>
  );
}

function ConnectionHelp({ readOnly, secret }: { readOnly: boolean; secret?: string }) {
  const origin = window.location.origin;
  const [mode, setMode] = useState<"mcp" | "api">("mcp");
  return (
    <div className="adm-connect-help">
      <RadioCards name="连接方式" value={mode} onChange={setMode} options={[
        { value: "mcp", label: "AI 有「添加 MCP」", hint: "选远程连接 / Streamable HTTP" },
        { value: "api", label: "用 API 或脚本", hint: "适合自动化工具和开发者" },
      ]} />
      <CopyField key={mode} title={mode === "mcp" ? "MCP 服务器地址" : "接口地址（POST）"} text={origin + (mode === "mcp" ? "/api/mcp" : "/actions")} />
      <p>在工具的认证设置选 <b>Bearer Token</b>，填入密钥。只有「自定义请求头」时，名称填 Authorization，值填 Bearer、一个空格和密钥。</p>
      {secret && <CopyField title="专用密钥，离开本页后无法再查看" text={secret} secret />}
      {mode === "api" && <>
        <p>发送 JSON（Content-Type 为 application/json），先读手册，再把操作名换成 adminAiTodo 查看待办。返回的 data.ok 为 true 才算成功。</p>
        <CopyField title="读取手册的请求内容" text={JSON.stringify({ action: "adminAiManual", args: {} })} />
      </>}
      <p>接好后，把下面这句话发给 AI。只支持聊天、不能连接工具的 AI 无法直接操作店铺。</p>
      <CopyField title="第一次试用，先让 AI 查一遍" text="请调用 adminAiTodo 看看我的店，告诉我现在最该做的一件事和具体步骤。不要改动任何内容。如果没连上，请直接告诉我。" long />
      <details><summary>更多用法和浏览器登录</summary>
        <CopyField title="完整说明，不含密钥" text={aiStarterPrompt(origin, KEY_LOGIN_LINK, readOnly)} long />
      </details>
    </div>
  );
}

export function AiOperatorKeysCard() {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [access, setAccess] = useState<"read" | "write">("read");
  const [expiresOn, setExpiresOn] = useState("");
  const [ipAllowlist, setIpAllowlist] = useState("");
  const [dailyCap, setDailyCap] = useState("500");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [created, setCreated] = useState<{ name: string; key: string; id: number; readOnly: boolean } | null>(null);
  const keysQ = useQuery({ queryKey: ["admin-ai-operator-keys"], queryFn: () => api.adminListAiOperatorKeys({}), retry: false,
    refetchInterval: q => created && !q.state.data?.keys.find(k => k.id === created.id)?.lastUsedAt ? 10_000 : false });
  const notesQ = useQuery({ queryKey: ["admin-ai-notes"], queryFn: () => api.adminAiNotes({ limit: 20 }), retry: false });
  const keys = keysQ.data?.ok ? keysQ.data.keys : [];
  const notes = notesQ.data?.ok ? [...notesQ.data.notes].reverse() : [];
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["admin-ai-operator-keys"] });
    void qc.invalidateQueries({ queryKey: ["admin-keys"] });
  };
  const create = async () => {
    const cap = Number(dailyCap);
    if (!Number.isInteger(cap) || cap < 1 || cap > 100000) { setMsg("每天次数要填 1 到 100000 之间的整数。"); return; }
    const label = name.trim() || "我的 AI " + (keys.length + 1);
    const readOnly = access === "read";
    setBusy(true); setMsg("");
    try {
      const r = await api.adminCreateAiOperatorKey({ name: label, readOnly, expiresOn, ipAllowlist: ipAllowlist.trim(), dailyCap: cap });
      if (!r.ok) { setMsg(reasonText(r.reason)); return; }
      setCreated({ name: label, key: r.plainKey, id: r.keyId, readOnly });
      setName(""); setExpiresOn(""); setIpAllowlist(""); setDailyCap("500"); setAccess("read");
      refresh();
    } catch { setMsg("没收到创建结果，请刷新查看密钥列表。用不到的密钥可以停用。"); } finally { setBusy(false); }
  };
  const toggle = async (keyId: number, disabled: boolean) => {
    setBusy(true); setMsg("");
    try {
      const r = await api.adminUpdateAiOperatorKey({ keyId, disabled });
      if (!r.ok) { setMsg(reasonText(r.reason)); return; }
      if (disabled && created?.id === keyId) setCreated(null);
      refresh();
    } catch { setMsg("没收到结果，请刷新查看密钥状态。"); } finally { setBusy(false); }
  };
  const current = keys.find(k => k.id === created?.id);
  return (
    <section aria-labelledby="ai-operator-title" className="adm-connect adm-ui">
      <div><h2 id="ai-operator-title">连接自己的 AI</h2>
        <p>让 AI 查开店进度、找缺货商品、整理订单。需要支持 MCP 或 API、能单独保存密钥的工具。</p></div>
      <AiRequestsPanel />
      {msg && <p role="alert" className="adm-prod-warn">{msg}</p>}
      {!keysQ.data?.ok ? <Panel>{keysQ.data ? reasonText(keysQ.data.reason) : keysQ.isPending ? "正在读取…" : "读取失败，请刷新。"}</Panel> :
        <Panel>
          {created ? <>
            <h3>把「{created.name}」接到你的 AI</h3>
            <p>密钥只填在你信任的工具里。不要发到聊天、截图或网址里，也别给 AI 店主密码。</p>
            <ConnectionHelp readOnly={created.readOnly} secret={created.key} />
            <div className="adm-connect-line">
              <span role="status">{current?.disabled || current?.revoked ? "这把密钥已停用" : current?.lastUsedAt ? "已收到连接请求，去 AI 里查看待办结果。" : "还没收到连接请求，接好后这里会自动更新。"}</span>
              <Button onClick={refresh} size="sm">检查连接</Button>
              <Button kind="primary" onClick={() => setCreated(null)}>收起并隐藏密钥</Button>
            </div>
          </> : <form onSubmit={e => { e.preventDefault(); void create(); }}>
            <h3>你想让 AI 做什么？</h3>
            <RadioCards name="AI 权限" value={access} onChange={setAccess} options={[
              { value: "read", label: "只看，给我建议", hint: "第一次推荐。能看收入、订单和库存，不能改店。" },
              { value: "write", label: "帮我运营", hint: "可以直接上下架、改价、放卡密和发普通优惠券。" },
            ]} />
            {access === "write" && <p className="adm-prod-warn">这把密钥能直接修改在售商品。单日改价超过 30%、大额优惠、退款和确认到账需你同意。收款账号和后台设置仍由你管理。</p>}
            <label className="adm-field"><span>给这个 AI 起个名字（可选）</span><input aria-label="AI 托管密钥名字" className="adm-input" placeholder={"我的 AI " + (keys.length + 1)} value={name} maxLength={60} onChange={e => setName(e.target.value)} /></label>
            <details><summary>使用限制 · 每天 {dailyCap || "—"} 次 · {expiresOn || "长期有效"}</summary>
              <div className="adm-prod-grid">
                <label className="adm-field"><span>每天最多操作几次</span><input className="adm-input" type="number" min={1} max={100000} value={dailyCap} onChange={e => setDailyCap(e.target.value)} /></label>
                <label className="adm-field"><span>到期日（北京时间当天结束）</span><input type="date" className="adm-input" value={expiresOn} onChange={e => setExpiresOn(e.target.value)} /></label>
                <label className="adm-field"><span>只允许这些 IP（可选，逗号隔开）</span><input className="adm-input" maxLength={1000} value={ipAllowlist} onChange={e => setIpAllowlist(e.target.value)} /></label>
              </div>
            </details>
            <div><Button kind="primary" type="submit" disabled={busy}>{busy ? "处理中…" : access === "read" ? "创建只读密钥" : "创建运营密钥"}</Button></div>
          </form>}
        </Panel>}
      {keys.length > 0 && <Panel>
        <div className="adm-connect-line"><h3>已创建的密钥</h3><Button size="sm" kind="text" onClick={() => goAdmin("audit")}>查看操作记录 ›</Button></div>
        <p>顾客资料和卡密会打码。密钥丢了或不想再用，先停用。每个工具单独建一把。</p>
        {keys.map(k => {
          const expired = k.expiresAt !== null && k.expiresAt < Date.now();
          const state = k.revoked ? "已撤销" : k.disabled ? "已停用" : expired ? "已过期" : k.lastUsedAt ? "已使用" : "未使用";
          return <div className="adm-connect-key" key={k.id}>
            <div><b>{k.name}</b> <Badge tone={k.readOnly ? "plain" : "warn"}>{k.readOnly ? "只看" : "可运营"}</Badge> <Badge tone={state === "已使用" ? "ok" : "plain"}>{state}</Badge>
              <p>{k.prefix}… · 今天 {k.usedToday}/{k.dailyCap} 次 · {k.lastUsedAt ? "上次使用 " + fmtTime(k.lastUsedAt) + " · " : ""}{fmtDate(k.expiresAt)}{k.expiresAt ? " 到期" : ""}{k.ipAllowlist ? " · IP " + k.ipAllowlist : ""}</p>
            </div>
            {!k.revoked && !expired && <Button size="sm" disabled={busy} kind={k.disabled ? "outline" : "danger"} onClick={() => void toggle(k.id, !k.disabled)}>{k.disabled ? "重新启用" : "一键停用"}</Button>}
          </div>;
        })}
        {!created && <details><summary>已有密钥，查看连接方法和示例</summary><ConnectionHelp readOnly={keys.every(k => k.readOnly || k.disabled || k.revoked)} /></details>}
      </Panel>}
      {notes.length > 0 && <Panel><h3>AI 的运营笔记</h3>{notes.map(n => <p className="whitespace-pre-wrap" key={n.at + n.by}>{fmtTime(n.at)} · {n.by}　{n.text}</p>)}</Panel>}
    </section>
  );
}
