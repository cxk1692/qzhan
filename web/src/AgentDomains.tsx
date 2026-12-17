// 合作后台「品牌设置 › 我的域名」(2026-10-29, docs/plans/agent-domains.md 第 5 节)。
// 填域名 → 服务器在 Cloudflare 登记 → 这里显示要加的记录（CNAME 到平台的边缘主机名，仅 DNS；TXT 验证）→ 加好后几分钟自动生效。
// 列表：域名、状态、最后检查、原因；「重新检查」「解绑」（解绑用密码登录时要再输一次动态码，api.ts 会弹框）。
// 按 NS 猜 DNS 服务商，默认展开那一家的步骤。总开关没开时只显示现有域名。
import { useEffect, useState } from "react";
import { api } from "./api";
import { tf, tz } from "./i18n";

type DnsRecord = { type: string; name: string; content: string; proxy: string; note: string };
type DomainRow = { id: number; hostname: string; status: string; statusText: string; mode: string; lastCheckAt: number | null; lastError: string; isRoot: boolean; dnsProvider: string; records: DnsRecord[]; migrating: boolean; free: boolean };
type ListOut = { ok: boolean; reason: string; enabled: boolean; canBind: boolean; max: number; target: string; freeSuffixes: string[]; rows: DomainRow[] };
const domainApi = api as unknown as {
  agentListDomains: (args: { secretKey: string }) => Promise<ListOut>;
  agentAddDomain: (args: { secretKey: string; hostname: string; withWww: boolean }) => Promise<{ ok: boolean; reason: string; free: boolean }>;
  agentRecheckDomain: (args: { secretKey: string; id: number }) => Promise<{ ok: boolean; reason: string; status: string }>;
  agentRemoveDomain: (args: { secretKey: string; id: number }) => Promise<{ ok: boolean; reason: string }>;
};
const reasonText = (reason: string) => {
  if (reason === "invalid_key") return tz("登录已过期，请重新登录。");
  if (reason.startsWith("step_up_required")) return tz("解绑要再输入一次动态验证码。");
  const i = reason.indexOf(": ");
  return i > 0 ? tz(reason.slice(i + 2)) : reason || tz("后端没有返回具体原因");
};
const when = (t: number | null) => (t ? new Date(t).toLocaleString() : tz("还没检查"));
const STATUS_COLOR: Record<string, string> = { active: "bg-[#ecfdf3] text-[#16794b]", pending_dns: "bg-[#fff7e6] text-[#9a6a00]", verifying: "bg-[#eef4ff] text-[#2a55b8]", failed: "bg-[#fef2f2] text-[#991b1b]", disabled: "bg-[#eef1f6] text-[#43536e]" };

const PROVIDERS: { id: string; name: string; steps: string }[] = [
  { id: "cloudflare", name: "Cloudflare", steps: "登录 dash.cloudflare.com → 点你的域名 → 左边「DNS」→「记录」→「添加记录」→ 类型选 CNAME，名称填上面「名称」那格，目标填「内容」那格 → 合作伙伴状态点成灰色云朵（仅 DNS）→ 保存。根域名用 @ 也可以（Cloudflare 会自动处理）。" },
  { id: "aliyun", name: "阿里云", steps: "阿里云控制台 → 云解析 DNS → 域名解析 → 你的域名后面点「解析设置」→「添加记录」→ 记录类型选 CNAME，主机记录填「名称」，记录值填「内容」→ 确定。" },
  { id: "dnspod", name: "腾讯云 DNSPod", steps: "DNSPod 控制台 → 我的域名 → 点你的域名 →「添加记录」→ 主机记录填「名称」，记录类型选 CNAME，记录值填「内容」→ 保存。" },
  { id: "godaddy", name: "GoDaddy", steps: "My Products → 域名旁边点 DNS →「Add New Record」→ Type 选 CNAME，Name 填「名称」，Value 填「内容」→ Save。" },
  { id: "namesilo", name: "Namesilo", steps: "Domain Manager → 域名后面的蓝色地球（Manage DNS）→ 上面点 CNAME → Hostname 填「名称」，Target 填「内容」→ Submit。" },
  { id: "namecheap", name: "Namecheap", steps: "Domain List → 域名后面「Manage」→「Advanced DNS」→「Add New Record」→ 选 CNAME Record，Host 填「名称」，Value 填「内容」→ 点绿色对勾保存。" },
];

function CopyCell({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <code className="min-w-0 flex-1 break-all rounded-[8px] bg-[#f7f9fc] px-2 py-1 text-[12px] font-bold text-black">{value}</code>
      <button type="button" onClick={() => { void navigator.clipboard?.writeText(value); setDone(true); setTimeout(() => setDone(false), 1200); }} className="flex-none rounded-full border border-[#ccd5e2] px-2 py-0.5 text-[11px] font-black text-[#43536e]">{done ? tz("已复制") : tz("复制")}</button>
    </span>
  );
}

function RecordTable({ records }: { records: DnsRecord[] }) {
  return (
    <div className="mt-3 space-y-2">
      {records.map((r, i) => (
        <div key={`${r.type}-${i}`} className="rounded-[14px] border border-[#eef1f6] p-3">
          <div className="flex items-center justify-between gap-2"><span className="rounded-full bg-black px-2 py-0.5 text-[11px] font-black text-[#e3c766]">{r.type}</span><span className="text-[11px] font-bold text-[#6b7690]">{tz(r.note)}</span></div>
          <div className="mt-2 grid grid-cols-[52px_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 text-[11.5px] font-bold text-[#43536e]">
            <span>{tz("名称")}</span><CopyCell value={r.name} />
            <span>{tz("内容")}</span><CopyCell value={r.content} />
            {r.type === "CNAME" ? <><span>{tz("橙云")}</span><span className="text-[12px] text-black">{tz(r.proxy)}</span></> : null}
          </div>
        </div>
      ))}
    </div>
  );
}

function ProviderSteps({ guess, isRoot }: { guess: string; isRoot: boolean }) {
  return (
    <div className="mt-3 space-y-1.5">
      <p className="text-[11.5px] font-bold text-[#6b7690]">{guess ? tf("看起来你的 DNS 在 {0}，已展开它的步骤：", PROVIDERS.find((p) => p.id === guess)?.name ?? guess) : tz("在你的 DNS 服务商那里加上面的记录：")}</p>
      {isRoot && guess !== "cloudflare" ? <p className="rounded-[12px] bg-[#fff7e6] p-2.5 text-[11.5px] leading-relaxed text-[#9a6a00]">{tz("根域名（@）在大多数服务商那里不能加 CNAME。建议改绑 www 或 shop 这样的子域名；或者把域名的 DNS 免费搬到 Cloudflare：注册 Cloudflare → 添加站点 → 选 Free → 到域名注册商把 NS 改成 Cloudflare 给的两个 → 生效后在 Cloudflare 加上面的记录。")}</p> : null}
      {PROVIDERS.map((p) => (
        <details key={p.id} open={p.id === guess} className="rounded-[12px] border border-[#eef1f6] px-3 py-2">
          <summary className="cursor-pointer text-[12.5px] font-black text-black">{p.name}</summary>
          <p className="mt-1.5 text-[12px] leading-relaxed text-[#43536e]">{tz(p.steps)}</p>
        </details>
      ))}
    </div>
  );
}

export function AgentDomains({ secretKey }: { secretKey: string }) {
  const [data, setData] = useState<ListOut | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [host, setHost] = useState("");
  const [withWww, setWithWww] = useState(false);
  const [busy, setBusy] = useState("");

  const load = async () => {
    try {
      const r = await domainApi.agentListDomains({ secretKey });
      if (r.ok) setData(r); else setMsg({ ok: false, text: reasonText(r.reason) });
    } catch { setMsg({ ok: false, text: tz("我的域名加载失败，请稍后再试。") }); }
  };
  useEffect(() => { void load(); }, [secretKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const clean = host.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0] ?? "";
  const freeHit = !!clean && (data?.freeSuffixes ?? []).some((s) => clean.endsWith(`.${s}`));
  const run = async (key: string, fn: () => Promise<{ ok: boolean; reason: string }>, okText: string) => {
    setBusy(key); setMsg(null);
    try {
      const r = await fn();
      setMsg(r.ok ? { ok: true, text: okText } : { ok: false, text: reasonText(r.reason) });
      await load();
      return r.ok;
    } catch { setMsg({ ok: false, text: tz("网络错误，请稍后重试") }); return false; }
    finally { setBusy(""); }
  };
  const add = async () => {
    if (!clean) { setMsg({ ok: false, text: tz("先填域名，例如 shop.example.com") }); return; }
    if (await run("add", () => domainApi.agentAddDomain({ secretKey, hostname: clean, withWww }), tz("已登记。按下面的记录去 DNS 服务商那里加好，几分钟后会自动生效。"))) { setHost(""); setWithWww(false); }
  };
  const remove = (row: DomainRow) => {
    if (!window.confirm(tf("确定解绑「{0}」吗？解绑后顾客用这个域名打不开你的店。", row.hostname))) return;
    void run(`rm-${row.id}`, () => domainApi.agentRemoveDomain({ secretKey, id: row.id }), tz("已解绑。"));
  };

  if (!data) return <div className="mt-4 rounded-[28px] border-2 border-[#dde4ef] bg-white p-5 text-[12.5px] text-[#6b7690]">{msg ? msg.text : tz("正在读取我的域名…")}</div>;
  const rows = data.rows;
  const migrating = rows.filter((r) => r.migrating);
  return (
    <div className="mt-4 rounded-[28px] border-2 border-[#dde4ef] bg-white p-5">
      <h3 className="font-display text-[17px] font-black">{tz("我的域名")}</h3>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#6b7690]">{data.enabled ? tf("用你自己的域名开店：填域名，按提示加一条 CNAME 记录（指向 {0}，仅 DNS），几分钟后自动生效，证书由平台自动签。最多 {1} 个（www 也算一个）。", data.target, data.max) : tz("自助绑定域名还没开放。下面是平台为你设置好的域名，要改请联系平台运营。")}</p>

      {migrating.map((r) => (
        <div key={`mig-${r.id}`} role="alert" className="mt-3 rounded-[16px] border-2 border-[#e6d29a] bg-[#fdf8ea] p-3 text-[12.5px] leading-relaxed text-black">
          <p className="font-black">{tf("请把 {0} 改成 CNAME", r.hostname)}</p>
          <p className="mt-1">{tf("到你的 DNS 服务商，删掉 {0} 现在的 A 记录（192.0.2.10），改成下面这条 CNAME，合作伙伴状态选「仅 DNS」。改之前和改的过程中店铺都能正常打开。", r.hostname)}</p>
          <RecordTable records={r.records.filter((x) => x.type === "CNAME")} />
        </div>
      ))}

      {rows.length === 0 ? <p className="mt-4 rounded-[16px] border border-dashed border-[#dde4ef] p-4 text-center text-[12.5px] text-[#6b7690]">{tz("还没有绑定域名。")}</p> : (
        <div className="mt-4 space-y-3">
          {rows.map((r) => (
            <div key={r.id} className="rounded-[20px] border-2 border-[#eef1f6] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 break-all font-display text-[15px] font-black">{r.hostname}</span>
                <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-black ${STATUS_COLOR[r.status] ?? "bg-[#eef1f6] text-[#43536e]"}`}>{tz(r.statusText)}</span>
              </div>
              <p className="mt-1 text-[11.5px] text-[#6b7690]">{tz("最后检查：")}{when(r.lastCheckAt)}</p>
              {r.lastError && r.status !== "active" ? <p className="mt-2 rounded-[12px] bg-[#fef2f2] p-2.5 text-[12px] font-bold text-[#991b1b]">{tz(r.lastError)}</p> : null}
              {r.lastError && r.status === "active" && r.mode === "saas" ? <p className="mt-2 text-[11.5px] text-[#6b7690]">{tz(r.lastError)}</p> : null}
              {r.free ? <p className="mt-2 text-[11.5px] text-[#9a6a00]">{tz("这是免费二级域名：共用根域名、要定期续期，可能被回收或被封。换成自己买的域名更稳。")}</p> : null}
              {r.status !== "active" && r.mode === "saas" && r.records.length ? (<><RecordTable records={r.records} /><ProviderSteps guess={r.dnsProvider} isRoot={r.isRoot} /></>) : null}
              {data.enabled ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  {["pending_dns", "verifying", "failed"].includes(r.status) ? <button type="button" disabled={!!busy} onClick={() => void run(`ck-${r.id}`, () => domainApi.agentRecheckDomain({ secretKey, id: r.id }), tz("已重新检查。"))} className="jelly-press rounded-full border-2 border-black bg-black px-4 py-2 text-[12px] font-black text-white disabled:opacity-40">{busy === `ck-${r.id}` ? tz("检查中…") : tz("重新检查")}</button> : null}
                  <button type="button" disabled={!!busy} onClick={() => remove(r)} className="jelly-press rounded-full border-2 border-[#ccd5e2] bg-white px-4 py-2 text-[12px] font-black text-[#991b1b] disabled:opacity-40">{busy === `rm-${r.id}` ? tz("解绑中…") : tz("解绑")}</button>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}

      {data.canBind ? (
        <div className="mt-5 border-t-2 pt-4" style={{ borderColor: "var(--xp-border)" }}>
          <label className="block text-[12px] font-bold text-[#43536e]">{tz("绑定新域名")}<input aria-label={tz("要绑定的域名")} value={host} onChange={(e) => setHost(e.target.value)} placeholder="shop.example.com" className="mt-1.5 w-full rounded-[16px] border-2 border-[#dde4ef] px-4 py-3 text-sm text-black placeholder:text-[#98a2b8]" /></label>
          <label className="mt-2 flex items-center gap-2 text-[12px] font-bold text-[#43536e]"><input type="checkbox" checked={withWww} onChange={(e) => setWithWww(e.target.checked)} />{tz("同时绑定 www（多占一个名额，要加两条记录）")}</label>
          {freeHit ? <p className="mt-2 rounded-[12px] bg-[#fff7e6] p-2.5 text-[11.5px] leading-relaxed text-[#9a6a00]">{tz("这是免费二级域名：共用根域名、要定期续期，可能被回收或被封。可以绑定，但换成自己买的域名更稳。")}</p> : null}
          <button type="button" disabled={!!busy} onClick={() => void add()} className="jelly-press mt-3 w-full rounded-full border-2 border-black bg-black py-3 text-[13px] font-black text-white disabled:opacity-40">{busy === "add" ? tz("登记中…") : tz("绑定")}</button>
        </div>
      ) : data.enabled ? <p className="mt-4 text-[12px] text-[#6b7690]">{tz("二级合作伙伴使用上级合作伙伴的域名（/r/编号），不能单独绑定。")}</p> : null}
      {msg ? <p role="status" className={`mt-3 rounded-[14px] p-3 text-[12.5px] font-bold ${msg.ok ? "bg-[#ecfdf3] text-[#16794b]" : "bg-[#fef2f2] text-[#991b1b]"}`}>{msg.text}</p> : null}
    </div>
  );
}
