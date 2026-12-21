// 后台「GPT 自动代充」页（2026-10-28，docs/plans/orbitcard/笔记本开发清单.md 第 10 条）。
// 2026-11-09 代充平台：页面改成 3 步引导。
// 第 1 步接代充平台；
// 第 2 步每个商品选平台和套餐（套餐是测试连接时从平台读到的）；第 3 步总开关、每个平台各自的暂停和恢复（恢复要动态码）。
// 下面是排队和处理中的单；接了 OrbitCard 才显示它自己的部分：商户余额、卡池（只显示卡号后 4 位）、地区、预计扣款、对账和流水。
// 打开这页不调平台；「测试连接」「刷新余额」「查可开的卡」是店主手动点的只读查询。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { confirmBox } from "./admin/dialogs"; // 后台自己的确认框（第 7 步收尾）

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";

const gptApi = api as unknown as {
  adminGptCaptchaLink: (args: { orderId: string }) => Promise<{ ok: boolean; reason: string; url: string }>;
};
/** 订单详情里的「完成人机验证」：现查链接，只用这一次，新窗口打开（不存）。 */
export async function openGptCaptcha(orderId: string): Promise<void> {
  const w = window.open("about:blank", "_blank");
  try {
    const r = await gptApi.adminGptCaptchaLink({ orderId });
    if (r.ok && r.url.startsWith("https://") && w) { w.opener = null; w.location.replace(r.url); return; }
    w?.close();
    window.alert(plainReason(r.reason));
  } catch { w?.close(); window.alert("网络错误，请稍后再试"); }
}

function plainReason(reason: string): string {
  if (reason.startsWith("step_up_required")) return "这个操作要再输入一次动态验证码。";
  if (reason.includes("requires scope")) return "当前登录没有这个权限。";
  if (reason.includes("invalid API key") || reason.startsWith("not_logged_in")) return "登录已过期，请重新登录。";
  const i = reason.indexOf(": ");
  return i >= 0 ? reason.slice(i + 2) : reason || "没有成功，服务端没说原因。";
}
const when = (t: number | null | undefined) => (t ? new Date(t).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "—");
const STATE: Record<string, string> = { queued: "排队", submitting: "提交中", submitted: "处理中", captcha: "等人机验证", session: "等顾客重贴登录信息", failed: "失败", manual: "待人工" };
const CARD: Record<string, string> = { opening: "开卡中", active: "在用", retiring: "等删卡", retired: "已退出" };
const KIND: Record<string, string> = { card_open: "开卡", card_fund: "划款到卡", card_delete_refund: "删卡退回", subscription_settle: "订阅卡上清算", service_fee: "服务费" };
/** 每个平台都用的设置（第 3 步） */
const COMMON_ROWS: [string, string, string][] = [
  ["gpt_daily_cap", "每天最多卖几单", "当天已付款单数到了，前台显示「今日已售完」；0 = 不限"],
  ["gpt_max_inflight", "同时处理上限", "每个平台各算各的，最多 5；满了的排队"],
];
/** 只和 OrbitCard 有关的设置 */
const ORBIT_ROWS: [string, string, string][] = [
  ["gpt_fee_buffer_usd", "每单余量（美元）", "余额闸门：本单预计扣款 + 这个余量（+ 要开新卡时的首充）"],
  ["gpt_balance_alert_usd", "商户余额提醒线（美元）", "可用余额低于这个数发重要提醒"],
  ["gpt_pool_target", "卡池好卡数量", "好卡少于这个数，每小时自动补开"],
  ["gpt_auto_card_product_code", "自动开卡产品码", "OrbitCard 的储值卡产品码；空 = 不自动开卡"],
  ["gpt_auto_card_initial_usd", "开卡首充（美元）", "实际取它和产品最低首充里大的那个"],
  ["gpt_max_cards_per_order", "每单最多用几张卡", "卡被拒才换卡；用完转人工并进退款待办"],
  ["gpt_card_max_success", "每张卡最多成功几次", "满了这张卡自动退出卡池，下次每小时检查时删卡，余额退回账户"],
  ["gpt_region_min_success_pct", "地区最低成功率 %", "最近 20 单成功率低于它就跳过（少于 5 单不判断）"],
];

// 卡池筛选：默认只看在线的卡，退出的收起来。
const POOL_VIEWS: ["online" | "retiring" | "retired" | "all", string][] = [["online", "在线"], ["retiring", "退出中"], ["retired", "已退出"], ["all", "全部"]];
const inView = (status: string, v: string) => v === "all" || (v === "online" ? status === "active" || status === "opening" : status === v);

type Overview = Awaited<ReturnType<typeof api.adminGptAutoOverview>>;
type Platform = Overview["platforms"][number];
type Product = Overview["products"][number];

const box = "mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4";
const h2 = "font-display text-[15px] font-black";
const input = "mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[13px] text-white";
const label = "text-[11px] font-bold text-white/55";
const th = "px-2 py-1.5 text-left text-[11px] font-bold text-white/50";
const td = "px-2 py-1.5 text-[12.5px] text-white/85";
const goldBtn = "rounded-full px-4 py-2 text-[12.5px] font-black text-black disabled:opacity-50";
const gold = { background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` };
const lineBtn = "rounded-full border border-white/20 px-3 py-1.5 text-[12px] font-bold text-white/80 disabled:opacity-40";

type Run = (key: string, fn: () => Promise<{ ok: boolean; reason: string }>, okText: string) => Promise<void>;

export function GptAutoAdmin() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-gpt-auto"], queryFn: () => api.adminGptAutoOverview({}) });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [limits, setLimits] = useState<Record<number, { expectUsd: string; maxUsd: string }>>({});
  const [busy, setBusy] = useState("");
  const [sessionFor, setSessionFor] = useState("");
  const [sessionDraft, setSessionDraft] = useState("");
  const [poolView, setPoolView] = useState<"online" | "retiring" | "retired" | "all">("online");
  const [products, setProducts] = useState<{ productCode: string; bin: string; network: string; area: string; minInitialUsd: string; remaining: number | null }[] | null>(null);
  const d = q.data;
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-gpt-auto"] });
  const run: Run = async (key, fn, okText) => {
    setBusy(key); setMsg(null);
    try {
      const r = await fn();
      setMsg(r.ok ? { ok: true, text: okText } : { ok: false, text: plainReason(r.reason) });
      if (r.ok) await refresh();
    } catch (e) { setMsg({ ok: false, text: `网络错误：${e instanceof Error ? e.message : String(e)}` }); }
    finally { setBusy(""); }
  };
  const saveSetting = (key: string, value: string, okText: string) => run(`set:${key}`, () => api.adminUpdateSetting({ key, value } as { apiKey: string; key: string; value: string }), okText);

  if (q.isError) return <p className="text-[13px] text-red-300">没加载出来：{q.error instanceof Error ? q.error.message : "未知原因"}</p>;
  if (!d) return <p className="text-[13px] text-white/60">加载中…</p>;
  if (!d.ok) return <p className="text-[13px] text-red-300">{plainReason(d.reason)}</p>;
  const on = d.settings.gpt_auto_enabled === "1";
  const ready = d.platforms.filter((p) => p.listed && p.connected?.testOk);
  const bound = d.products.filter((p) => p.platform);
  const orbit = d.platforms.find((p) => p.key === "orbitcard" && p.connected);
  const shownPool = (d.pool ?? []).filter((c) => inView(c.status, poolView));
  const allow = (d.settings.gpt_region_allowlist ?? "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const toggleRegion = (code: string) => {
    const next = allow.includes(code) ? allow.filter((x) => x !== code) : [...allow, code];
    void saveSetting("gpt_region_allowlist", next.join(","), `白名单已改成：${next.join(",") || "空（用 OrbitCard 默认地区）"}`);
  };
  const settingRows = (rows: [string, string, string][]) => (
    <div className="mt-2 grid gap-2 md:grid-cols-3">
      {rows.map(([key, name, hint]) => (
        <label key={key} className="block">
          <span className={label}>{name}</span>
          <div className="flex gap-2">
            <input aria-label={name} value={drafts[key] ?? d.settings[key] ?? ""} onChange={(e) => setDrafts({ ...drafts, [key]: e.target.value })} className={input} />
            <button type="button" disabled={busy !== "" || (drafts[key] ?? d.settings[key]) === d.settings[key]} onClick={() => void saveSetting(key, (drafts[key] ?? "").trim(), `${name} 已保存`)} className="mt-1 shrink-0 rounded-full border border-white/20 px-3 text-[12px] font-bold text-white/80 disabled:opacity-40">保存</button>
          </div>
          <span className="text-[10.5px] text-white/40">{hint}</span>
        </label>
      ))}
    </div>
  );

  return (
    <div>
      <h1 className="font-display text-[26px] font-black">GPT 自动代充</h1>
      <p className="mt-1 text-[12.5px] leading-relaxed text-white/50">顾客付款后，系统用你在代充平台的账户，自动给顾客的 ChatGPT 账号开通会员。平台由我们接好，你按下面 3 步做：接平台、给商品选套餐、打开总开关。结果不明的单会停下来转人工，不会重复提交。打开这页不会调用平台。</p>
      {msg ? <p role={msg.ok ? "status" : "alert"} className={`mt-3 rounded-[12px] px-3 py-2 text-[12.5px] font-semibold ${msg.ok ? "bg-emerald-500/10 text-emerald-200" : "bg-red-500/15 text-red-200"}`}>{msg.text}</p> : null}

      <div className={box}>
        <h2 className={h2} style={{ color: GOLD_HI }}>第 1 步 · 接代充平台</h2>
        <p className="mt-1 text-[12px] text-white/55">选一个平台，贴上你在那个平台自己申请的钥匙，点「保存并测试连接」。可以接好几家，不同商品走不同平台，随时能换、能断开。标着「默认」的那家，第 2 步给商品选平台时先帮你选上；接好别家以后，点它的「设为默认」就能改。钥匙保存后只能换、不能看。</p>
        {d.platforms.length === 0 ? <p className="mt-2 text-[12.5px] text-white/60">现在还没有可以接的代充平台，平台开放后会出现在这里。</p> : null}
        <div className="mt-2 space-y-2">
          {d.platforms.map((p) => <PlatformCard key={p.key} p={p} startOpen={p.isDefault && !d.platforms.some((x) => x.connected)} busy={busy} run={run} makeDefault={() => void saveSetting("gpt_default_platform", p.key, `默认平台已改成 ${p.name}，已经选好平台的商品不变`)} />)}
        </div>
      </div>

      <div className={box}>
        <h2 className={h2} style={{ color: GOLD_HI }}>第 2 步 · 给商品选平台和套餐</h2>
        <p className="mt-1 text-[12px] text-white/55">每个要自动代充的商品，选一个平台和一个套餐（套餐是第 1 步测试连接时从平台读到的）。选好后，顾客下单要贴 ChatGPT 登录信息、勾选风险须知；这个商品不用放库存，每天卖几单在第 3 步设。选「人工办理」就是付款后进「待人工」，由你自己办。</p>
        <ProductBindings products={d.products} bound={bound} platforms={ready} all={d.platforms} busy={busy} run={run} />
      </div>

      <div className={box}>
        <h2 className={h2} style={{ color: GOLD_HI }}>第 3 步 · 打开总开关</h2>
        <ul className="mt-1 space-y-0.5 text-[12px]">
          <li className={ready.length ? "text-emerald-200" : "text-amber-200"}>{ready.length ? `✓ 第 1 步：已接好 ${ready.map((p) => p.name).join("、")}` : "○ 第 1 步：还没有测试通过的平台"}</li>
          <li className={bound.length ? "text-emerald-200" : "text-amber-200"}>{bound.length ? `✓ 第 2 步：${bound.length} 个商品选好了套餐` : "○ 第 2 步：还没有商品选套餐"}</li>
        </ul>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <p className="text-[12.5px] text-white/70">{on ? "开着：付款后自动办理。" : "关着：不调用任何平台，GPT 单付款后进「待人工」。"}</p>
          <button type="button" disabled={busy !== ""} onClick={async () => { if (await confirmBox(on ? "确定关掉 GPT 自动代充？关掉后新付款的 GPT 单进「待人工」。" : `确定打开 GPT 自动代充？打开后付款的 GPT 单会自动用你在平台的余额办理。${ready.length && bound.length ? "" : "（前两步还没做完，打开了也不会自动办理。）"}`)) void saveSetting("gpt_auto_enabled", on ? "0" : "1", on ? "总开关已关" : "总开关已打开"); }} className={goldBtn} style={on ? { background: "#f87171" } : gold}>{on ? "关掉" : "打开"}</button>
        </div>
        <div className="mt-3 rounded-[14px] border border-white/10 bg-black/30 p-3">
          {d.pauses.length === 0 ? <p className="text-[13px] font-bold text-emerald-200">没有暂停</p> : null}
          {d.pauses.map((x) => (
            <div key={x.platform} className="mb-2">
              <p className="text-[13px] font-black text-red-200">{x.name} 已暂停：{x.label}</p>
              <p className="mt-1 text-[12px] text-white/70">从 {when(x.since)} 开始。{x.detail}</p>
              <button type="button" disabled={busy !== ""} onClick={() => void run(`resume:${x.platform}`, () => api.adminGptAutoResume({ note: "", platform: x.platform }), `${x.name} 已恢复，排队的单会按先来先办继续`)} className={`${goldBtn} mt-2`} style={gold}>恢复 {x.name}</button>
            </div>
          ))}
          {d.pauses.length ? <p className="mt-1 text-[11.5px] text-white/50">每个平台单独暂停，不影响别的平台。余额不够、没有能用的卡、平台停接单会自动恢复；钥匙出错和连续没办成要你处理好后点「恢复」（要动态码）。</p> : null}
          <p className="mt-2 text-[12px] text-white/70">前台 GPT 商品：{d.saleNotice ? `有的显示「${d.saleNotice}」` : "正常售卖"} · 今天已付款 {d.today.paid} 单 / 上限 {d.today.cap || "不限"}</p>
        </div>
        {settingRows(COMMON_ROWS)}
      </div>

      <div className={box}>
        <h2 className={h2} style={{ color: GOLD_HI }}>排队、处理中和失败的单</h2>
        <p className="mt-1 text-[12px] text-white/55">每单显示顾客的 ChatGPT 账号（打码）和平台拒绝的原因。先看原因再操作：账号没资格、登录信息过期的，点「重贴登录信息」换一个再办；只是偶发失败的点「重新办理」；办不了的点「取消」（订单留在已支付，退款去交易中心）。提交中、处理中、结果不明的单不能操作。</p>
        {d.orders.length === 0 ? <p className="mt-2 text-[12.5px] text-white/60">没有。</p> : null}
        <div className="mt-2 space-y-2">
          {d.orders.map((o) => {
            const actionable = ["queued", "failed", "manual", "session"].includes(o.state);
            const why = o.upstreamReason || ((o.state === "failed" || o.state === "manual" || o.state === "session") ? o.lastError : "");
            return (
              <div key={o.orderId} className="rounded-[12px] bg-black/30 px-3 py-2 text-[12.5px] text-white/85">
                <p><b className="font-mono">{o.orderId}</b> · {o.specName} · <b>{STATE[o.state] ?? o.state}</b>{o.queueReason ? `：${o.queueReason}` : ""}</p>
                <p className="mt-0.5 text-white/60">账号 <b className="text-white/85">{o.account || "未知"}</b> · 第 {o.attempt} 次{o.region ? ` · 地区 ${o.region}` : ""}{o.cardLast4 ? ` · 卡 ${o.cardLast4}` : ""} · {when(o.since)}{o.hasSession ? "" : " · 登录信息已清除"}</p>
                {why ? <p className="mt-0.5 text-red-200">原因：{why}</p> : null}
                {actionable ? (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {o.state === "failed" || o.state === "manual" ? <button type="button" disabled={busy !== ""} onClick={async () => { if (await confirmBox(`重新办理 ${o.orderId}？用同一个登录信息、新的提交身份重新排队。上次是账号或登录信息的问题的话，请先「重贴登录信息」。`)) void run(`requeue:${o.orderId}`, () => api.adminGptAutoRequeue({ orderId: o.orderId }), `${o.orderId} 已重新排队，5 分钟内自动办`); }} className="rounded-full border border-white/25 px-3 py-0.5 text-[11.5px] font-bold text-white/85">重新办理</button> : null}
                    <button type="button" disabled={busy !== ""} onClick={() => setSessionFor(sessionFor === o.orderId ? "" : o.orderId)} className="rounded-full border border-white/25 px-3 py-0.5 text-[11.5px] font-bold text-white/85">重贴登录信息</button>
                    <button type="button" disabled={busy !== ""} onClick={async () => { if (await confirmBox(`取消 ${o.orderId} 的自动代充？会从队列拿掉、清掉顾客的登录信息，并开一条「待退款」（钱不会自动退，原路退款后到交易中心标「已到账」）。`)) void run(`cancel:${o.orderId}`, () => api.adminGptAutoCancel({ orderId: o.orderId }), `${o.orderId} 已取消自动代充，已开待退款`); }} className="rounded-full border border-red-300/40 px-3 py-0.5 text-[11.5px] font-bold text-red-200">取消</button>
                  </div>
                ) : null}
                {sessionFor === o.orderId ? (
                  <div className="mt-2">
                    <textarea aria-label="新的登录信息" value={sessionDraft} onChange={(e) => setSessionDraft(e.target.value)} rows={4} placeholder="让顾客登录 chatgpt.com，打开 chatgpt.com/api/auth/session，全选复制整段发给你，贴在这里" className="w-full rounded-[10px] border border-white/15 bg-black/40 px-3 py-2 font-mono text-[11.5px] text-white" />
                    <button type="button" disabled={busy !== "" || sessionDraft.trim().length < 10} onClick={() => void run(`session:${o.orderId}`, async () => { const r = await api.adminGptSetSession({ orderId: o.orderId, sessionJson: sessionDraft.trim() }); if (r.ok) { setSessionDraft(""); setSessionFor(""); } return { ok: r.ok, reason: r.reason }; }, `${o.orderId} 已换登录信息并重新排队，5 分钟内自动办`)} className={`${goldBtn} mt-1.5`} style={gold}>保存并重新办理</button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      {orbit ? (
        <>
          <h2 className="mt-6 font-display text-[18px] font-black" style={{ color: GOLD_HI }}>OrbitCard 专用</h2>
          <p className="mt-1 text-[12px] text-white/55">下面这些只和 OrbitCard 有关：它用你 OrbitCard 账户里的钱开卡、给卡充值来付款。</p>

          <div className={box}>
            <h2 className={h2} style={{ color: GOLD_HI }}>商户余额</h2>
            <p className="mt-1 text-[13px] text-white/85">可用余额：<b>{d.balance ? `$${d.balance.availableUsd}` : "还没查过"}</b>{d.balance ? <span className="text-white/50">（{when(d.balance.at)}）</span> : null}</p>
            <p className="mt-1 text-[12px] text-white/60">提醒线 ${d.settings.gpt_balance_alert_usd}（低于发重要提醒） · 每单余量 ${d.settings.gpt_fee_buffer_usd}（不够本单就暂停并排队）</p>
            <button type="button" disabled={busy !== ""} onClick={() => void run("balance", async () => { const r = await api.adminGptAutoBalance({}); return { ok: r.ok, reason: r.reason }; }, "余额已刷新")} className="mt-2 rounded-full border border-white/20 px-4 py-2 text-[12.5px] font-bold text-white/80 disabled:opacity-50">刷新余额（只读查一次）</button>
          </div>

          <div className={box}>
            <h2 className={h2} style={{ color: GOLD_HI }}>OrbitCard 设置</h2>
            {settingRows(ORBIT_ROWS)}
          </div>

          <div className={box}>
            <h2 className={h2} style={{ color: GOLD_HI }}>每个套餐的预计扣款和上限</h2>
            <p className="mt-1 text-[12px] text-white/55">卡只补到预计扣款（多扣会被卡拒付）。有成交记录后改用最近成功单的最高实际扣款 × 1.05。超过上限的地区不选；空着 = 用默认。</p>
            {d.specs.length === 0 ? <p className="mt-2 text-[12.5px] text-white/60">还没有走 OrbitCard 的商品（第 2 步选）。</p> : null}
            <div className="mt-2 space-y-2">
              {d.specs.map((s) => {
                const cur = limits[s.specId] ?? { expectUsd: s.expectUsd, maxUsd: s.maxUsd };
                return (
                  <div key={s.specId} className="flex flex-wrap items-end gap-2 rounded-[14px] bg-black/30 p-2.5">
                    <p className="min-w-[160px] text-[12.5px] font-bold text-white">{s.name} <span className="text-white/45">{s.planType}</span></p>
                    <label className="block w-36"><span className={label}>预计扣款 $（默认 {s.defaultExpectUsd || "无"}）</span><input aria-label={`${s.name} 预计扣款`} value={cur.expectUsd} onChange={(e) => setLimits({ ...limits, [s.specId]: { ...cur, expectUsd: e.target.value } })} className={input} /></label>
                    <label className="block w-36"><span className={label}>上限 $（默认 {s.defaultMaxUsd || "无"}）</span><input aria-label={`${s.name} 上限`} value={cur.maxUsd} onChange={(e) => setLimits({ ...limits, [s.specId]: { ...cur, maxUsd: e.target.value } })} className={input} /></label>
                    <button type="button" disabled={busy !== ""} onClick={() => void run(`lim:${s.specId}`, () => api.adminGptAutoSaveSpecLimits({ specId: s.specId, expectUsd: cur.expectUsd, maxUsd: cur.maxUsd }), `${s.name} 已保存`)} className="rounded-full border border-white/20 px-3 py-2 text-[12px] font-bold text-white/80 disabled:opacity-40">保存</button>
                    {!s.expectUsd && !s.defaultExpectUsd ? <span className="text-[11px] font-bold text-amber-200">没填，这个套餐的单会转人工</span> : null}
                  </div>
                );
              })}
            </div>
          </div>

          <div className={box}>
            <h2 className={h2} style={{ color: GOLD_HI }}>开卡渠道</h2>
            <p className="mt-1 text-[12px] text-white/55">卡池不够时自动开哪种卡。现在用：<b className="text-white/85">{d.settings.gpt_auto_card_product_code || "没选（不自动开卡）"}</b>。点「查可开的卡」会问一次 OrbitCard（只读），然后选一个。</p>
            <button type="button" disabled={busy !== ""} onClick={() => void run("products", async () => { const r = await api.adminGptAutoProducts({}); if (r.ok) setProducts(r.products); return { ok: r.ok, reason: r.reason }; }, "已查到 OrbitCard 现在能开的卡")} className={`${goldBtn} mt-2`} style={gold}>查可开的卡</button>
            {products ? (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full min-w-[620px] text-left text-[12px]">
                  <thead><tr className="text-white/45"><th className={td}>产品码</th><th className={td}>卡 BIN</th><th className={td}>卡组织</th><th className={td}>发卡地</th><th className={td}>最低首充</th><th className={td}>还能开</th><th className={td}></th></tr></thead>
                  <tbody>
                    {products.length === 0 ? <tr><td className={td} colSpan={7}>OrbitCard 现在没有可开的卡。</td></tr> : null}
                    {products.map((p) => (
                      <tr key={p.productCode} className="border-t border-white/10">
                        <td className={td}>{p.productCode}</td><td className={td}>{p.bin || "-"}</td><td className={td}>{p.network || "-"}</td><td className={td}>{p.area || "-"}</td><td className={td}>${p.minInitialUsd}</td><td className={td}>{p.remaining ?? "-"}</td>
                        <td className={td}>{d.settings.gpt_auto_card_product_code === p.productCode ? <span className="text-white/60">正在用</span> : <button type="button" disabled={busy !== ""} onClick={async () => { if (await confirmBox(`以后自动开卡用 ${p.productCode}（BIN ${p.bin || "?"}，${p.area || "?"}）？已经开好的卡不变。`)) void saveSetting("gpt_auto_card_product_code", p.productCode, `开卡渠道已改成 ${p.productCode}`); }} className="rounded-full border border-white/25 px-3 py-1 text-[11.5px] font-bold text-white/85">选这个</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>

          <div className={box}>
            <h2 className={h2} style={{ color: GOLD_HI }}>卡池</h2>
            <p className="mt-1 text-[12px] text-white/55">只显示卡号后 4 位，永远不读完整卡号。连续被拒 2 次、不是 ACTIVE 或 30 天内过期的卡，每小时检查时删卡（删卡会退回余额）并补开新卡。</p>
            <div className="mt-2 flex flex-wrap gap-1.5">{POOL_VIEWS.map(([k, name]) => <button key={k} type="button" onClick={() => setPoolView(k)} className={`rounded-full border px-3 py-1 text-[11.5px] font-bold ${poolView === k ? "border-white/60 bg-white/15 text-white" : "border-white/15 text-white/60"}`}>{name}（{d.pool.filter((c) => inView(c.status, k)).length}）</button>)}</div>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[640px]">
                <thead><tr><th className={th}>卡尾号</th><th className={th}>状态</th><th className={th}>余额</th><th className={th}>连续被拒 / 共被拒</th><th className={th}>成功</th><th className={th}>最后使用</th><th className={th}>说明</th><th className={th}></th></tr></thead>
                <tbody>
                  {shownPool.length === 0 ? <tr><td className={td} colSpan={8}>{d.pool.length === 0 ? "卡池是空的。" : "这个筛选下没有卡。"}</td></tr> : null}
                  {shownPool.map((c) => (
                    <tr key={c.id} className="border-t border-white/5">
                      <td className={`${td} font-mono`}>•••• {c.last4}</td>
                      <td className={td}>{CARD[c.status] ?? c.status}</td>
                      <td className={td}>{c.balanceUsd ? `$${c.balanceUsd}` : "—"}</td>
                      <td className={td}>{c.consecutiveDeclines} / {c.declineCount}</td>
                      <td className={td}>{c.successCount}</td>
                      <td className={td}>{when(c.lastUsedAt)}</td>
                      <td className={`${td} text-white/55`}>{c.retiredReason}{c.refundedUsd !== "0.00" ? `（退回 $${c.refundedUsd}）` : ""}</td>
                      <td className={td}>{c.status === "active" ? <button type="button" disabled={busy !== ""} onClick={async () => { if (await confirmBox(`卡尾号 ${c.last4} 退出卡池？下一次卡池检查时会删卡，余额退回商户账户。`)) void run(`retire:${c.id}`, () => api.adminGptAutoRetireCard({ id: c.id }), `卡尾号 ${c.last4} 会在下一次检查时删卡`); }} className="rounded-full border border-red-400/50 px-3 py-1 text-[11.5px] font-bold text-red-200 disabled:opacity-40">退出卡池</button> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className={box}>
            <h2 className={h2} style={{ color: GOLD_HI }}>地区</h2>
            <p className="mt-1 text-[12px] text-white/55">白名单空着 = 不指定地区（OrbitCard 默认）。有白名单时，在白名单和 OrbitCard 当前可用地区里，按最近 10 笔成功单的实际扣款中位数从低到高选；最近 20 单成功率低于 {d.settings.gpt_region_min_success_pct}% 的跳过。现在白名单：<b className="text-white/85">{allow.join(",") || "空"}</b></p>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[520px]">
                <thead><tr><th className={th}>套餐</th><th className={th}>地区</th><th className={th}>实测价格（中位）</th><th className={th}>最近成功率</th><th className={th}>白名单</th></tr></thead>
                <tbody>
                  {d.regions.length === 0 ? <tr><td className={td} colSpan={5}>还没有成交记录。先按上线步骤用小号试一单。</td></tr> : null}
                  {d.regions.map((r) => (
                    <tr key={`${r.planType}|${r.region}`} className="border-t border-white/5">
                      <td className={td}>{r.planType}</td>
                      <td className={td}>{r.region || "默认"}</td>
                      <td className={td}>{r.medianUsd ? `$${r.medianUsd}` : "—"}</td>
                      <td className={td}>{r.successPct == null ? "—" : `${r.successPct}%（${r.recent} 单）`}</td>
                      <td className={td}>{r.region ? <button type="button" disabled={busy !== ""} onClick={() => toggleRegion(r.region)} className="rounded-full border border-white/20 px-3 py-1 text-[11.5px] font-bold text-white/80 disabled:opacity-40">{r.inAllowlist ? "移出白名单" : "加入白名单"}</button> : <span className="text-white/40">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <AddRegion onAdd={(code) => { if (!allow.includes(code)) toggleRegion(code); }} disabled={busy !== ""} />
          </div>

          <div className={box}>
            <h2 className={h2} style={{ color: GOLD_HI }}>最近对账</h2>
            {d.recon ? <p className={`mt-1 text-[12.5px] ${d.recon.ok ? "text-emerald-200" : "text-red-200"}`}>{when(d.recon.at)}：{d.recon.ok ? "对得上" : "有对不上的"}{d.recon.notes.length ? ` — ${d.recon.notes.join("；")}` : ""}</p> : <p className="mt-1 text-[12.5px] text-white/60">还没对过账（每天 9 点后自动对一次）。</p>}
            <h3 className="mt-3 text-[12px] font-black text-white/70">最近的平台流水（OrbitCard 返回的金额，含手续费）</h3>
            <div className="mt-1 space-y-1">
              {d.ledger.length === 0 ? <p className="text-[12px] text-white/50">还没有。</p> : null}
              {d.ledger.map((l, i) => (
                <p key={i} className="text-[12px] text-white/75">{when(l.createdAt)} · {KIND[l.kind] ?? l.kind} · ${l.amountUsd}{l.feeUsd !== "0.00" ? `（手续费 $${l.feeUsd}）` : ""}{l.cardLast4 ? ` · 卡 ${l.cardLast4}` : ""}{l.orderId ? ` · ${l.orderId}` : ""}</p>
              ))}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

/** 还没有账户的店主从这里注册：带邀请码的注册链接，邀请码单独写出来、能复制（注册页没自动填上时照着填）。 */
function SignupBox({ p }: { p: Platform }) {
  const [copied, setCopied] = useState(false);
  const copy = () => { void navigator.clipboard?.writeText(p.inviteCode).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }).catch(() => undefined); };
  return (
    <div className="mt-2 rounded-[12px] border border-white/10 bg-white/[0.04] p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <a href={p.signup} target="_blank" rel="noopener noreferrer" className={`${goldBtn} inline-block`} style={gold}>注册 {p.name} ↗</a>
        {p.inviteCode ? <span className="text-[12px] text-white/75">邀请码 <b className="font-mono text-[13px] text-white">{p.inviteCode}</b></span> : null}
        {p.inviteCode ? <button type="button" onClick={copy} className={lineBtn}>{copied ? "已复制" : "复制邀请码"}</button> : null}
      </div>
      {p.inviteCode ? <p className="mt-1.5 text-[11px] leading-relaxed text-white/50">这是本项目作者的邀请码。注册页上没自动填好，就复制了填进去。用它注册，{p.name} 会给作者一点返利，这钱是 {p.name} 出的，不加在你身上。</p> : null}
    </div>
  );
}

/** 第 1 步的一个平台：怎么拿钥匙、贴钥匙（只能写）、保存并测试连接、测试连接、设为默认、断开。一家都没接时，默认那家的步骤直接展开。 */
function PlatformCard({ p, startOpen, busy, run, makeDefault }: { p: Platform; startOpen: boolean; busy: string; run: Run; makeDefault: () => void }) {
  const c = p.connected;
  const [open, setOpen] = useState(startOpen && p.listed);
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  const chip = !c ? { text: "没接", cls: "bg-white/10 text-white/60" } : c.testOk ? { text: "已接好", cls: "bg-emerald-500/15 text-emerald-200" } : { text: "已保存，测试没通过", cls: "bg-amber-500/15 text-amber-200" };
  const typed = key.trim() !== "" || secret.trim() !== "";
  const save = () => run(`connect:${p.key}`, async () => {
    const r = await api.adminGptAutoConnect({ platform: p.key, key: key.trim(), secret: secret.trim() });
    if (r.ok) { setKey(""); setSecret(""); if (r.test?.ok) setOpen(false); }
    // saved but the test failed: the words say why (wrong key, IP 白名单, missing permissions …)
    return r.ok && r.test && !r.test.ok ? { ok: false, reason: r.reason } : { ok: r.ok, reason: r.reason };
  }, `${p.name} 接好了，测试连接通过`);
  return (
    <div className="rounded-[14px] bg-black/30 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-[14px] font-black text-white">{p.name}</p>
        {p.isDefault ? <span className="rounded-full border border-white/30 px-2 py-0.5 text-[11px] font-bold text-white/85">默认</span> : null}
        {p.unproven ? <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-200">{p.unproven}</span> : null}
        {p.tags.map((x) => <span key={x} className="rounded-full px-2 py-0.5 text-[11px] font-black text-black" style={gold}>{x}</span>)}
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${chip.cls}`}>{chip.text}</span>
        <span className="text-[11px] text-white/45">{p.kind === "own_cards" ? "用你账户的余额开卡付款" : "从你账户的余额扣款"}</span>
      </div>
      <p className="mt-1 text-[12px] text-white/60">{p.desc}</p>
      {!p.listed ? <p className="mt-1 text-[12px] font-bold text-amber-200">这个平台暂时停用了：已经提交的单会继续办完，新单不再自动办理（进「待人工」）。</p> : null}
      {c ? <p className="mt-1 text-[12px] text-white/70">上次测试：{when(c.testAt)}{c.testNote ? ` — ${c.testNote}` : ""}{c.balanceUsd && !c.testNote.includes(c.balanceUsd) ? ` · 平台余额 $${c.balanceUsd}` : ""}</p> : null}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {p.listed ? <button type="button" disabled={busy !== ""} onClick={() => setOpen(!open)} className={lineBtn}>{open ? "收起" : c ? "换钥匙" : "接这个平台"}</button> : null}
        {c ? <button type="button" disabled={busy !== ""} onClick={() => void run(`test:${p.key}`, async () => { const r = await api.adminGptAutoTest({ platform: p.key }); return { ok: r.ok, reason: r.reason }; }, `${p.name} 测试连接通过`)} className={lineBtn}>测试连接</button> : null}
        {c && p.listed && !p.isDefault ? <button type="button" disabled={busy !== ""} onClick={makeDefault} className={lineBtn}>设为默认</button> : null}
        {c ? <button type="button" disabled={busy !== ""} onClick={async () => { if (await confirmBox(`断开 ${p.name}？钥匙会从店里删掉，自动代充不再用这个平台。还在用它的商品要先在第 2 步改掉；还没办完的单要先办完。`)) void run(`disconnect:${p.key}`, () => api.adminGptAutoDisconnect({ platform: p.key }), `${p.name} 已断开，钥匙已删除`); }} className="rounded-full border border-red-300/40 px-3 py-1.5 text-[12px] font-bold text-red-200 disabled:opacity-40">断开</button> : null}
      </div>
      {open && p.listed ? (
        <div className="mt-3 rounded-[12px] border border-white/10 p-3">
          <p className="text-[12px] font-black text-white/80">怎么拿钥匙</p>
          <ol className="mt-1 list-decimal space-y-1 pl-5 text-[12px] leading-relaxed text-white/70">
            {p.howTo.map((s, i) => <li key={i}>{s}</li>)}
          </ol>
          {p.signup ? <SignupBox p={p} /> : null}
          {p.site ? <a href={p.site} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-[12px] font-bold underline" style={{ color: GOLD_HI }}>{p.signup ? `已经有账户：打开 ${p.name} 官网 ↗` : `打开 ${p.name} 官网 ↗`}</a> : null}
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            <label className="block"><span className={label}>{p.keyLabel}</span><input type="password" autoComplete="new-password" aria-label={`${p.name} ${p.keyLabel}`} value={key} onChange={(e) => setKey(e.target.value)} placeholder={c?.keySet ? "已保存（不显示）；要换就贴新的" : "贴在这里"} className={input} /></label>
            {p.secretLabel ? <label className="block"><span className={label}>{p.secretLabel}</span><input type="password" autoComplete="new-password" aria-label={`${p.name} ${p.secretLabel}`} value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={c?.secretSet ? "已保存（不显示）；要换就贴新的" : "贴在这里"} className={input} /></label> : null}
          </div>
          <button type="button" disabled={busy !== "" || (!typed && !c?.keySet)} onClick={() => void save()} className={`${goldBtn} mt-2`} style={gold}>保存并测试连接</button>
          <p className="mt-1 text-[11px] text-white/45">钥匙加密保存在你的店里，保存后谁都看不到原文（包括你自己），只能换新的。</p>
        </div>
      ) : null}
    </div>
  );
}

/** 第 2 步：已经选了平台的商品（可以改套餐、换平台、改回人工），和「加一个商品」。 */
function ProductBindings({ products, bound, platforms, all, busy, run }: { products: Product[]; bound: Product[]; platforms: Platform[]; all: Platform[]; busy: string; run: Run }) {
  const [edit, setEdit] = useState<Record<number, { platform: string; planCode: string }>>({});
  const [pick, setPick] = useState(0);
  const nameOf = (key: string) => all.find((p) => p.key === key)?.name ?? key;
  const planName = (key: string, code: string) => all.find((p) => p.key === key)?.connected?.plans.find((x) => x.code === code)?.name ?? code;
  const plansOf = (key: string) => platforms.find((p) => p.key === key)?.connected?.plans ?? [];
  const bind = async (s: Product, platform: string, planCode: string) => {
    const text = platform
      ? `「${s.name}」改成用 ${nameOf(platform)} 自动开通「${planName(platform, planCode)}」？这个商品的发货方式会换成「ChatGPT 自动代充」这一种：顾客下单要贴 ChatGPT 登录信息、勾选风险须知；库存改成不限（每天上限在第 3 步）。`
      : `「${s.name}」改成人工办理？顾客还是要贴 ChatGPT 登录信息，付款后进「待人工」，由你自己办。`;
    if (!(await confirmBox(text))) return;
    await run(`bind:${s.specId}`, async () => {
      const r = await api.adminGptAutoBindSpec({ specId: s.specId, platform, planCode });
      if (r.ok) { setEdit((e) => { const n = { ...e }; delete n[s.specId]; return n; }); setPick(0); }
      return r;
    }, platform ? `「${s.name}」以后付款后用 ${nameOf(platform)} 自动开通` : `「${s.name}」已改成人工办理`);
  };
  const free = products.filter((p) => !p.platform);
  // a product without a platform starts on the default one, or on the one that is connected when the default isn't
  const first = (platforms.find((p) => p.isDefault) ?? platforms[0])?.key ?? "";
  const picked = free.find((p) => p.specId === pick);
  const row = (s: Product) => {
    const cur = edit[s.specId] ?? { platform: s.platform || first, planCode: s.planCode };
    const plans = plansOf(cur.platform);
    const changed = cur.platform !== s.platform || cur.planCode !== s.planCode;
    return (
      <div key={s.specId} className="flex flex-wrap items-end gap-2 rounded-[14px] bg-black/30 p-2.5">
        <div className="min-w-[180px]">
          <p className="text-[12.5px] font-bold text-white">{s.name} <span className="text-white/45">¥{s.priceYuan}</span>{s.sellable ? "" : <span className="ml-1 text-[11px] text-amber-200">（没上架）</span>}</p>
          <p className="text-[11.5px] text-white/55">{s.platform ? `现在：${nameOf(s.platform)} · ${planName(s.platform, s.planCode)}` : "现在：没选"}</p>
        </div>
        <label className="block w-40"><span className={label}>平台</span>
          <select aria-label={`${s.name} 平台`} value={cur.platform} onChange={(e) => setEdit({ ...edit, [s.specId]: { platform: e.target.value, planCode: "" } })} className={input}>
            {s.platform ? <option value="">人工办理</option> : <option value="">选一个平台</option>}
            {platforms.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
            {s.platform && !platforms.some((p) => p.key === s.platform) ? <option value={s.platform}>{nameOf(s.platform)}（现在用的）</option> : null}
          </select>
        </label>
        {cur.platform ? (
          <label className="block w-52"><span className={label}>套餐</span>
            <select aria-label={`${s.name} 套餐`} value={cur.planCode} onChange={(e) => setEdit({ ...edit, [s.specId]: { ...cur, planCode: e.target.value } })} className={input}>
              <option value="">选一个套餐</option>
              {plans.map((x) => <option key={x.code} value={x.code}>{x.name}{x.name !== x.code ? `（${x.code}）` : ""}</option>)}
              {cur.planCode && !plans.some((x) => x.code === cur.planCode) ? <option value={cur.planCode}>{cur.planCode}（现在用的）</option> : null}
            </select>
          </label>
        ) : null}
        <button type="button" disabled={busy !== "" || !changed || (cur.platform !== "" && !cur.planCode)} onClick={() => void bind(s, cur.platform, cur.planCode)} className={lineBtn}>保存</button>
      </div>
    );
  };
  return (
    <div className="mt-2 space-y-2">
      {platforms.length === 0 ? <p className="text-[12.5px] text-amber-200">先做完第 1 步：有测试通过的平台，这里才有套餐可选。</p> : null}
      {bound.length === 0 ? <p className="text-[12.5px] text-white/60">还没有商品选平台。</p> : null}
      {bound.map(row)}
      {platforms.length && free.length ? (
        <div className="rounded-[14px] border border-dashed border-white/15 p-2.5">
          <label className="block max-w-md"><span className={label}>加一个商品（先在「商品」页建好，比如「ChatGPT Plus 一个月」）</span>
            <select aria-label="选一个商品" value={pick} onChange={(e) => setPick(Number(e.target.value))} className={input}>
              <option value={0}>选一个商品</option>
              {free.map((p) => <option key={p.specId} value={p.specId}>{p.name}（¥{p.priceYuan}）{p.sellable ? "" : " · 没上架"}</option>)}
            </select>
          </label>
          {picked ? <div className="mt-2">{row(picked)}</div> : null}
        </div>
      ) : null}
      {platforms.length && free.length === 0 && products.length === 0 ? <p className="text-[12.5px] text-white/60">店里还没有商品：先到「商品」页建一个，比如「ChatGPT Plus 一个月」。</p> : null}
    </div>
  );
}

function AddRegion({ onAdd, disabled }: { onAdd: (code: string) => void; disabled: boolean }) {
  const [code, setCode] = useState("");
  const ok = /^[A-Za-z]{2}$/.test(code.trim());
  return (
    <div className="mt-3 flex items-end gap-2">
      <label className="block w-40"><span className="text-[11px] font-bold text-white/55">加一个地区到白名单（两位代码）</span><input aria-label="新地区代码" value={code} onChange={(e) => setCode(e.target.value)} placeholder="如 PH" className="mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[13px] text-white" /></label>
      <button type="button" disabled={disabled || !ok} onClick={() => { onAdd(code.trim().toUpperCase()); setCode(""); }} className="rounded-full border border-white/20 px-3 py-2 text-[12px] font-bold text-white/80 disabled:opacity-40">加入</button>
    </div>
  );
}
