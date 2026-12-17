// 后台「合作伙伴和批发 › 合作伙伴域名」(2026-10-29, docs/plans/agent-domains.md 第 6、7 节) 和「账号和密钥」里的
// 「Cloudflare 合作伙伴域名钥匙」卡（第 2.1 节）。
// 合作伙伴域名：全部域名（合作伙伴、状态、新方式 / 旧 A 记录、来源、生效时间、证书、所在 Turnstile widget），按状态筛选；
// 替合作伙伴添加、停用、恢复、重新检查、「开始迁移老合作伙伴」；顶部用量（custom hostname N / 100 免费，widget M / 20）。
// 钥匙卡：令牌、Account ID、Zone ID 只写不读（只显示有没有填）；「测试连接」只读三项，逐项显示结果。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { isHostedShop } from "./brand";
import { Badge, Panel } from "./admin/ui";
import { confirmBox, promptBox } from "./admin/dialogs"; // 后台自己的确认框（第 7 步收尾）

const GOLD_HI = "#e3c766";

type Overview = {
  ok: boolean; reason: string; enabled: boolean;
  config: { token: boolean; accountId: boolean; zoneId: string; target: string; maxPerAgent: number; freeSuffixes: string };
  usage: { customHostnames: number; freeHostnames: number; widgets: number; maxWidgets: number };
  migrateDeadline: number | null; legacyLeft: number;
  rows: { id: number; agentId: number; agentName: string; refCode: string; hostname: string; status: string; statusText: string; mode: string; source: string; activatedAt: number | null; createdAt: number; sslStatus: string; cfStatus: string; widget: string; lastError: string; lastCheckAt: number | null; migrateNotifiedAt: number | null }[];
  agents: { id: number; name: string; refCode: string }[];
};
type Res = { ok: boolean; reason: string };
const domainAdminApi = api as unknown as {
  adminAgentDomainsOverview: (args: { status?: string }) => Promise<Overview>;
  adminAddAgentDomain: (args: { agentId: number; hostname: string; withWww: boolean }) => Promise<Res & { free: boolean }>;
  adminDisableAgentDomain: (args: { id: number; reason: string }) => Promise<Res>;
  adminRestoreAgentDomain: (args: { id: number }) => Promise<Res>;
  adminRecheckAgentDomain: (args: { id: number }) => Promise<Res & { status: string }>;
  adminStartDomainMigration: (args: Record<string, never>) => Promise<Res & { registered: number; failed: string[]; deadline: number }>;
  adminSetCfSaasKeys: (args: { token?: string; accountId?: string; zoneId?: string; cnameTarget?: string }) => Promise<Res>;
  adminTestCfSaas: (args: Record<string, never>) => Promise<Res & { items: { label: string; ok: boolean; detail: string }[] }>;
  adminUpdateSetting: (args: { key: string; value: string }) => Promise<Res>;
};

function plainReason(reason: string): string {
  if (reason.startsWith("step_up_required")) return "这个操作要再输入一次动态验证码。";
  if (reason.includes("requires scope")) return "当前登录没有这个权限。";
  if (reason.includes("invalid API key") || reason.startsWith("not_logged_in")) return "登录已过期，请重新登录。";
  const i = reason.indexOf(": ");
  return i >= 0 ? reason.slice(i + 2) : reason || "没有成功，服务端没说原因。";
}
const when = (t: number | null | undefined) => (t ? new Date(t).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "—");
const STATUS_TONE: Record<string, string> = { active: "#7ee2a8", pending_dns: GOLD_HI, verifying: "#8ecfff", failed: "#ff9b9b", disabled: "rgba(255,255,255,0.5)" };
const FILTERS: [string, string][] = [["", "全部"], ["active", "已生效"], ["pending_dns", "等 DNS"], ["verifying", "验证中"], ["failed", "没有生效"], ["disabled", "已停用"]];
const SOURCE: Record<string, string> = { agent: "合作伙伴自己加", admin: "后台添加", migrated: "旧数据迁入" };
const inputCls = "w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[13px] text-white placeholder:text-white/30";
const goldBtn = "rounded-full px-4 py-2 text-[12px] font-black text-black disabled:opacity-40";
const lineBtn = "rounded-full border border-white/20 px-3 py-1.5 text-[11.5px] font-bold text-white/80 disabled:opacity-40";

export function AgentDomainsAdmin() {
  const qc = useQueryClient();
  const [filter, setFilter] = useState("");
  const q = useQuery({ queryKey: ["admin-agent-domains", filter], queryFn: () => domainAdminApi.adminAgentDomainsOverview({ status: filter }) });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState("");
  const [add, setAdd] = useState({ agentId: 0, hostname: "", withWww: false });
  const d = q.data;
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-agent-domains"] });
  const run = async (key: string, fn: () => Promise<Res>, okText: (r: Res) => string) => {
    setBusy(key); setMsg(null);
    try {
      const r = await fn();
      setMsg(r.ok ? { ok: true, text: okText(r) } : { ok: false, text: plainReason(r.reason) });
      await refresh();
      return r.ok;
    } catch { setMsg({ ok: false, text: "网络错误，请稍后再试" }); return false; }
    finally { setBusy(""); }
  };
  if (!d) return <div><h1 className="font-display text-[26px] font-black">合作伙伴域名</h1><p className="mt-3 text-[12.5px] text-white/50">{q.isError ? "读取失败" : "正在读取…"}</p></div>;
  if (!d.ok) return <div><h1 className="font-display text-[26px] font-black">合作伙伴域名</h1><p className="mt-3 text-[12.5px] text-red-200">{plainReason(d.reason)}</p></div>;
  const configured = d.config.token && d.config.accountId;
  // 后台重整第 7 步：托管店没有平台的 Cloudflare 钥匙，这页的 CNAME / nginx / 证书说法对店主没用；先说清楚现在怎么办
  if (isHostedShop() && !configured && d.rows.length === 0) return (
    <div className="adm-orders">
      <div className="adm-prod-head"><h1>合作伙伴域名</h1></div>
      <Panel aria-label="合作伙伴域名">
        <div className="adm-pay-title"><b>合作伙伴自己绑域名</b><Badge>暂时没有</Badge></div>
        <p className="adm-pay-about">现在托管的店还不能让合作伙伴绑自己的域名。合作伙伴用你店里的推广链接卖货（链接里带合作伙伴编号），订单照样记到合作伙伴名下、照样分成。</p>
      </Panel>
    </div>
  );
  return (
    <div>
      <h1 className="font-display text-[26px] font-black">合作伙伴域名</h1>
      <p className="mt-1 text-[12.5px] text-white/50">合作伙伴在合作中心自己绑定域名，加一条 CNAME 到 {d.config.target}（仅 DNS）后自动生效，不用再手工改 nginx、跑证书、加 Turnstile。生效后会邮件通知你，可以随时停用。</p>

      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
          <p className="text-[11px] font-bold text-white/45">总开关</p>
          <p className="mt-1 font-display text-[18px] font-black" style={{ color: d.enabled ? "#7ee2a8" : "rgba(255,255,255,0.6)" }}>{d.enabled ? "已打开" : "关着"}</p>
          <button type="button" disabled={!!busy || (!d.enabled && !configured)} onClick={async () => { if (!d.enabled && !await confirmBox("打开后合作伙伴可以自己绑定域名，系统会调用 Cloudflare 登记域名、签证书。确定打开吗？")) return; void run("switch", () => domainAdminApi.adminUpdateSetting({ key: "agent_domain_selfserve_enabled", value: d.enabled ? "0" : "1" }), () => (d.enabled ? "已关闭。已生效的域名照常能用。" : "已打开。")); }} className={`mt-2 ${d.enabled ? lineBtn : goldBtn}`} style={d.enabled ? undefined : { background: GOLD_HI }}>{d.enabled ? "关闭" : "打开"}</button>
          {!configured ? <p className="mt-2 text-[11px] text-amber-200">先到「安全和系统 › 账号和密钥」填 Cloudflare 钥匙并测试连接。</p> : null}
        </div>
        <div className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
          <p className="text-[11px] font-bold text-white/45">Cloudflare custom hostname</p>
          <p className="mt-1 font-display text-[18px] font-black">{d.usage.customHostnames} / {d.usage.freeHostnames} 免费</p>
          <p className="mt-1 text-[11px] text-white/45">超出后每个每月 $0.10</p>
        </div>
        <div className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
          <p className="text-[11px] font-bold text-white/45">Turnstile widget</p>
          <p className="mt-1 font-display text-[18px] font-black">{d.usage.widgets} / {d.usage.maxWidgets}</p>
          <p className="mt-1 text-[11px] text-white/45">每个 widget 最多 10 个域名，满了自动新建</p>
        </div>
      </div>

      <div className="mt-4 rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
        <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>老合作伙伴迁移</h2>
        <p className="mt-1 text-[12px] leading-relaxed text-white/55">还在用旧方式（A 记录直连服务器）的域名：{d.legacyLeft} 个。点「开始迁移」后，系统给每个老域名在 Cloudflare 登记并自动预验证，证书好了就发邮件请合作伙伴把 A 记录改成 CNAME，有 14 天时间；期间老域名照常能用。到期没改的会列名单给你，不会自动停。</p>
        {d.migrateDeadline ? <p className="mt-2 text-[12px] font-bold text-white/80">迁移截止：{when(d.migrateDeadline)}</p> : null}
        <button type="button" disabled={!!busy || !d.enabled || !configured || d.legacyLeft === 0} onClick={async () => { if (!await confirmBox(`给 ${d.legacyLeft} 个老域名在 Cloudflare 登记，并开始 14 天迁移期？`)) return; void run("migrate", () => domainAdminApi.adminStartDomainMigration({}), (r) => { const x = r as Res & { registered: number; failed: string[] }; return `已登记 ${x.registered} 个${x.failed.length ? `，${x.failed.length} 个没登记上：${x.failed.join("；")}` : ""}。`; }); }} className={`mt-3 ${goldBtn}`} style={{ background: GOLD_HI }}>开始迁移</button>
      </div>

      <div className="mt-4 rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
        <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>替合作伙伴添加</h2>
        <p className="mt-1 text-[11.5px] text-white/45">{d.enabled ? "和合作伙伴自己加一样：登记后等合作伙伴加好 CNAME 自动生效。" : "总开关关着：按旧方式添加（A 记录指向服务器，还要手工改 nginx 和证书）。"}</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          <select aria-label="选择合作伙伴" value={add.agentId} onChange={(e) => setAdd((c) => ({ ...c, agentId: Number(e.target.value) }))} className={inputCls}>
            <option value={0}>选择合作伙伴（一级）</option>
            {d.agents.map((a) => <option key={a.id} value={a.id}>{a.name}（{a.refCode}）</option>)}
          </select>
          <input aria-label="合作伙伴域名" value={add.hostname} onChange={(e) => setAdd((c) => ({ ...c, hostname: e.target.value }))} placeholder="shop.example.com" className={inputCls} />
          <button type="button" disabled={!!busy || !add.agentId || !add.hostname.trim()} onClick={() => void run("add", () => domainAdminApi.adminAddAgentDomain(add), () => "已添加。").then((done) => { if (done) setAdd({ agentId: 0, hostname: "", withWww: false }); })} className={goldBtn} style={{ background: GOLD_HI }}>添加</button>
        </div>
        <label className="mt-2 flex items-center gap-2 text-[12px] text-white/70"><input type="checkbox" checked={add.withWww} onChange={(e) => setAdd((c) => ({ ...c, withWww: e.target.checked }))} />同时添加 www</label>
      </div>

      {msg ? <p role="status" className={`mt-3 rounded-[14px] p-3 text-[12.5px] font-bold ${msg.ok ? "bg-emerald-500/15 text-emerald-200" : "bg-red-500/15 text-red-200"}`}>{msg.text}</p> : null}

      <div className="mt-4 flex flex-wrap gap-1.5">
        {FILTERS.map(([k, label]) => <button key={k || "all"} type="button" onClick={() => setFilter(k)} className="rounded-full px-3 py-1.5 text-[12px] font-black" style={filter === k ? { background: GOLD_HI, color: "#000" } : { border: "1px solid rgba(255,255,255,0.2)", color: "rgba(255,255,255,0.75)" }}>{label}</button>)}
      </div>
      <div className="mt-3 space-y-2">
        {d.rows.length === 0 ? <p className="rounded-[16px] border border-dashed border-white/15 p-5 text-center text-[12.5px] text-white/45">没有域名</p> : d.rows.map((r) => (
          <div key={r.id} className="rounded-[16px] border border-white/[0.08] bg-black/30 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="break-all font-display text-[14px] font-black">{r.hostname}</span>
              <span className="rounded-full px-2 py-0.5 text-[10.5px] font-black" style={{ background: "rgba(255,255,255,0.08)", color: STATUS_TONE[r.status] ?? "#fff" }}>{r.statusText}</span>
              <span className="rounded-full px-2 py-0.5 text-[10.5px] font-bold text-white/60" style={{ background: "rgba(255,255,255,0.06)" }}>{r.mode === "saas" ? "新方式" : "旧 A 记录"}</span>
              <span className="ml-auto text-[11.5px] text-white/60">{r.agentName}（{r.refCode}）</span>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-white/45">来源：{SOURCE[r.source] ?? r.source} · 生效：{when(r.activatedAt)} · 证书：{r.sslStatus || "—"} · Cloudflare：{r.cfStatus || "—"} · Turnstile：{r.widget || "—"} · 最后检查：{when(r.lastCheckAt)}{r.migrateNotifiedAt ? ` · 已发改 CNAME 邮件 ${when(r.migrateNotifiedAt)}` : ""}</p>
            {r.lastError ? <p className="mt-1.5 text-[11.5px] text-amber-200">{r.lastError}</p> : null}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {d.enabled && r.status !== "disabled" ? <button type="button" disabled={!!busy} onClick={() => void run(`ck-${r.id}`, () => domainAdminApi.adminRecheckAgentDomain({ id: r.id }), () => "已重新检查。")} className={lineBtn}>重新检查</button> : null}
              {r.status !== "disabled" ? <button type="button" disabled={!!busy} onClick={async () => { const why = await promptBox(`停用「${r.hostname}」：顾客会马上打不开，Cloudflare 登记和 Turnstile 名单也会删掉。停用原因（会发给合作伙伴）：`, "平台停用"); if (why == null) return; void run(`off-${r.id}`, () => domainAdminApi.adminDisableAgentDomain({ id: r.id, reason: why }), () => "已停用。"); }} className={lineBtn} style={{ color: "#ff9b9b" }}>停用</button> : null}
              {["disabled", "failed"].includes(r.status) ? <button type="button" disabled={!!busy} onClick={() => void run(`on-${r.id}`, () => domainAdminApi.adminRestoreAgentDomain({ id: r.id }), () => "已恢复。")} className={lineBtn}>恢复</button> : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 「账号和密钥」里的 Cloudflare 合作伙伴域名钥匙卡。 */
export function CfSaasKeysCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-agent-domains", ""], queryFn: () => domainAdminApi.adminAgentDomainsOverview({ status: "" }) });
  const [form, setForm] = useState({ token: "", accountId: "", zoneId: "", cnameTarget: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [items, setItems] = useState<{ label: string; ok: boolean; detail: string }[]>([]);
  const [busy, setBusy] = useState("");
  const c = q.data?.ok ? q.data.config : null;
  const save = async () => {
    setBusy("save"); setMsg(null);
    try {
      const r = await domainAdminApi.adminSetCfSaasKeys(Object.fromEntries(Object.entries(form).filter(([, v]) => v.trim())) as typeof form);
      setMsg(r.ok ? { ok: true, text: "已保存。钥匙只写不读，页面上不会再显示。" } : { ok: false, text: plainReason(r.reason) });
      if (r.ok) { setForm({ token: "", accountId: "", zoneId: "", cnameTarget: "" }); await qc.invalidateQueries({ queryKey: ["admin-agent-domains"] }); }
    } catch { setMsg({ ok: false, text: "网络错误，请稍后再试" }); } finally { setBusy(""); }
  };
  const test = async () => {
    setBusy("test"); setMsg(null); setItems([]);
    try {
      const r = await domainAdminApi.adminTestCfSaas({});
      if (r.ok) setItems(r.items); else setMsg({ ok: false, text: plainReason(r.reason) });
    } catch { setMsg({ ok: false, text: "网络错误，请稍后再试" }); } finally { setBusy(""); }
  };
  return (
    <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
      <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>Cloudflare 合作伙伴域名钥匙</h2>
      <p className="mt-1 text-[11.5px] leading-relaxed text-white/50">给「合作伙伴域名」用：在 Cloudflare 登记合作伙伴的域名、签证书、把域名加进 Turnstile。令牌只要两项权限：Zone · SSL and Certificates · Edit（只限 aiqq.io）和 Account · Turnstile · Edit。只写不读，填了就不再显示。</p>
      <p className="mt-2 text-[12px] text-white/70">现在：令牌 {c?.token ? "已填" : "没填"} · Account ID {c?.accountId ? "已填" : "没填"} · Zone ID {c?.zoneId ?? "—"} · CNAME 指向 {c?.target ?? "—"}</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <input aria-label="Cloudflare API 令牌" type="password" autoComplete="off" value={form.token} onChange={(e) => setForm((f) => ({ ...f, token: e.target.value }))} placeholder="API 令牌（留空 = 不改）" className={inputCls} />
        <input aria-label="Cloudflare Account ID" autoComplete="off" value={form.accountId} onChange={(e) => setForm((f) => ({ ...f, accountId: e.target.value }))} placeholder="Account ID（32 位，留空 = 不改）" className={inputCls} />
        <input aria-label="Cloudflare Zone ID" autoComplete="off" value={form.zoneId} onChange={(e) => setForm((f) => ({ ...f, zoneId: e.target.value }))} placeholder="Zone ID（留空 = 用 aiqq.io 默认的）" className={inputCls} />
        <input aria-label="CNAME 指向" autoComplete="off" value={form.cnameTarget} onChange={(e) => setForm((f) => ({ ...f, cnameTarget: e.target.value }))} placeholder="CNAME 指向（默认 edge.aiqq.io）" className={inputCls} />
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={!!busy} onClick={() => void save()} className={goldBtn} style={{ background: GOLD_HI }}>{busy === "save" ? "保存中…" : "保存"}</button>
        <button type="button" disabled={!!busy || !c?.token} onClick={() => void test()} className={lineBtn}>{busy === "test" ? "测试中…" : "测试连接"}</button>
      </div>
      {items.length ? <ul className="mt-3 space-y-1.5">{items.map((i) => <li key={i.label} className="text-[12px]"><span className="font-black" style={{ color: i.ok ? "#7ee2a8" : "#ff9b9b" }}>{i.ok ? "✓" : "✗"} {i.label}</span><span className="text-white/60">：{i.detail}</span></li>)}</ul> : null}
      {msg ? <p role="status" className={`mt-3 text-[12px] font-bold ${msg.ok ? "text-emerald-200" : "text-red-200"}`}>{msg.text}</p> : null}
    </div>
  );
}
