// 收款 › 收款方式 › USDT 收款（USDT 聚合收款, phase5-usdt.md; 清单第 4 节, 后台改版风格 B）。店主看的文字是大白话：引擎叫「自动确认到账」，待匹配叫「没对上订单」。
// 总开关和并行期、链列表（开关、排序、推荐、文案、最少确认数）、地址池（加 / 换 / 停用都要动态码，24 小时后生效，
// 你可以在「延迟生效」里提前放行）、设置、待匹配、待退多付、少付单、扣住的入账、熔断、市场价护栏、并行期对比。
// 人工确认 USDT 只能在这里把链上入账「匹配到订单」（系统会再查一次链）；没有「看截图确认」的按钮。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { confirmBox } from "./admin/dialogs"; // 后台自己的确认框（第 7 步收尾）
import { MoreSettings } from "./admin/ui";
import { isHostedShop } from "./brand";

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";
const field = "mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[12.5px] text-white";
const btn = "rounded-full border border-white/25 px-3 py-1.5 text-[11.5px] font-bold text-white/85 disabled:opacity-50";
const goldBtn = { background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` };
const msgOf = (reason: string) => reason.replace(/^[a-z_]+: /, "");
const fmt = (ms: number) => (ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false }) : "—");
const short = (s: string) => (s.length > 14 ? `${s.slice(0, 8)}…${s.slice(-6)}` : s);

type Tab = "unmatched" | "refund" | "underpaid" | "held" | "recent" | "shadow";
const TABS: { key: Tab; label: string }[] = [
  { key: "unmatched", label: "没对上订单" }, { key: "refund", label: "多付待退" }, { key: "underpaid", label: "少付的订单" },
  { key: "held", label: "需要核对" }, { key: "recent", label: "全部到账" }, { key: "shadow", label: "并行期对比" },
];
const SETTING_ROWS: { key: string; label: string; hint: string }[] = [
  { key: "usdt_lock_minutes", label: "付款时限（分钟）", hint: "顾客看到金额后多久内要转账" },
  { key: "usdt_grace_minutes", label: "超时宽限（分钟）", hint: "过了付款时限，金额完全对得上也算" },
  { key: "usdt_tail_step", label: "金额尾数每次加多少", hint: "默认 0.01" },
  { key: "usdt_tail_max", label: "金额尾数最多加到", hint: "默认 0.30，也就是一个地址同时最多 30 单同样的金额" },
  { key: "usdt_underpay_tolerance", label: "少付多少也算付清（USDT）", hint: "默认 0：差一分也不算" },
  { key: "usdt_overpay_refund_min", label: "多付多少才退（USDT）", hint: "多出这么多才进「多付待退」" },
  { key: "usdt_overpay_accept_pct", label: "多付多少以内自动确认（%）", hint: "多付超过这个比例就要你来处理" },
  { key: "usdt_dual_source_min_cny", label: "大额复核金额（元）", hint: "到这个金额要两个数据来源都查到才确认" },
  { key: "usdt_rate_guard_pct", label: "汇率提醒（%）", hint: "你的汇率比市场价对你不利超过这个就提醒" },
  { key: "usdt_only_threshold_cny", label: "只能用 USDT 的金额（元）", hint: "订单满这个金额只能用 USDT 付" },
];

export function UsdtAdmin() {
  const qc = useQueryClient();
  const hosted = isHostedShop(); // the rollout's 只记日志 and 并行期对比, the contract and block numbers: aiqq.io's own, no shop owner needs them
  const ov = useQuery({ queryKey: ["admin-usdt"], queryFn: () => api.adminUsdtOverview({}), refetchInterval: 30_000 });
  const [tab, setTab] = useState<Tab>("unmatched");
  const list = useQuery({ queryKey: ["admin-usdt-deposits", tab], queryFn: () => api.adminUsdtListDeposits({ filter: tab, limit: 100 }), refetchInterval: 30_000 });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [addr, setAddr] = useState({ action: "add" as "add" | "replace" | "retire", chains: ["bsc"] as string[], address: "", replaceAddress: "" });
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [match, setMatch] = useState<Record<number, { kind: string; id: string; refund: string; reason: string }>>({});
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["admin-usdt"] }); void qc.invalidateQueries({ queryKey: ["admin-usdt-deposits"] }); };
  const run = async (label: string, fn: () => Promise<{ ok: boolean; reason: string }>) => {
    setBusy(true); setMsg(`${label}…`);
    try { const r = await fn(); setMsg(r.ok ? `${label}：完成` : `${label}：${msgOf(r.reason)}`); } catch { setMsg(`${label}：网络错误`); }
    setBusy(false); refresh();
  };
  const d = ov.data;
  if (!d) return <p className="mt-4 text-[13px] text-white/60">{ov.isLoading ? "加载中…" : "读不到 USDT 设置"}</p>;
  if (!d.ok) return <p className="mt-4 text-[13px] text-red-300">{msgOf(d.reason)}</p>;
  const s = d.settings;
  const setSetting = (key: string, value: string, label: string) => run(label, () => api.adminUpdateSetting({ key, value }));
  // USDT 自动收款免责 (2026-11-04): in a shop, the owner reads and accepts it before the engine is switched on
  const acceptDisclaimer = async (): Promise<boolean> => {
    const dis = await api.adminUsdtAutoDisclaimer({});
    if (!dis.ok || !dis.needed || dis.accepted) return true;
    if (!(await confirmBox(`${dis.title}\n${dis.text}\n\n点「确定」表示你已阅读并同意。`))) return false;
    const r = await api.adminAcceptUsdtAutoDisclaimer({ version: dis.version });
    if (!r.ok) { setMsg(msgOf(r.reason)); return false; }
    return true;
  };
  const cell = (k: string) => edit[k] ?? s[k] ?? "";
  // 汇率. A slip here changes what every customer pays, so a far-off number is asked about first.
  const saveRate = async () => {
    const v = cell("global_usdt_rate").trim();
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) { setMsg("汇率要填大于 0 的数字，比如 6.65"); return; }
    if ((n < 5 || n > 9) && !(await confirmBox(`汇率填的是 ${v}，也就是 1 USDT = ¥${v}，和市场价差得很多。确定要这样吗？`))) return;
    await setSetting("global_usdt_rate", v, "保存汇率");
  };
  const m = (id: number) => match[id] ?? { kind: "order", id: "", refund: "", reason: "" };
  const setM = (id: number, patch: Partial<{ kind: string; id: string; refund: string; reason: string }>) => setMatch({ ...match, [id]: { ...m(id), ...patch } });

  return (
    <div className="mt-4 space-y-4">
      <div className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
        <h1 className="font-display text-[22px] font-black" style={{ color: GOLD_HI }}>USDT 收款</h1>
        <p className="mt-1 text-[11.5px] leading-relaxed text-white/55">顾客选网络，按页面上的金额转到你的地址。每单金额的尾数都不一样，系统靠它认出是哪一单，所以顾客要转完整的金额。{d.engineOn ? "到账后系统自动确认、自动发货。" : "自动确认没打开时，顾客转完后你在订单里核对到账再确认。"}暂不支持 TRC20。</p>
        {msg ? <p role="status" className="mt-2 text-[12px] font-semibold" style={{ color: GOLD_HI }}>{msg}</p> : null}
        <div className="mt-3 rounded-[14px] border border-white/10 bg-black/30 p-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="block w-[220px]"><span className="text-[11px] font-bold text-white/55">汇率：1 USDT = 多少元</span><input aria-label="USDT 汇率" inputMode="decimal" value={cell("global_usdt_rate")} onChange={(e) => setEdit({ ...edit, global_usdt_rate: e.target.value })} className="mt-1 w-full rounded-[12px] border border-white/10 bg-black/30 px-3 py-2 text-[13px] text-white" placeholder="比如 6.65" /></label>
            <button type="button" disabled={busy} onClick={() => void saveRate()} className="rounded-full px-5 py-2.5 text-[12.5px] font-black text-black" style={goldBtn}>保存汇率</button>
          </div>
          <p className="mt-2 text-[11.5px] leading-relaxed text-white/50">顾客用 USDT 付款时，商品价格除以这个数就是要转的 USDT，数字越小顾客付得越多。{d.rate?.reference ? `现在市场价约 ¥${d.rate.reference}。` : ""}单个商品的固定汇率和「买得越多越优惠」的阶梯汇率另外设，设了就按那个算。</p>
        </div>
        <div className="mt-3 grid gap-2 md:grid-cols-3">
          <label className="flex items-center gap-2 text-[12.5px] text-white/80"><input type="checkbox" checked={d.engineOn} disabled={busy || (!d.autoAllowed && !d.engineOn)} onChange={async () => { if (!d.engineOn && !(await acceptDisclaimer())) return; if (await confirmBox(d.engineOn ? "关掉自动确认？之后顾客转账，要你自己在订单里核对到账再确认。" : "打开自动确认？顾客下单后按付款弹窗转账，到账自动确认、自动发货。打开后不能再手动确认 USDT 订单，对不上的转账在下面「没对上订单」里处理。")) void setSetting("usdt_engine_enabled", d.engineOn ? "0" : "1", "自动确认到账"); }} className="h-4 w-4" />{d.autoAllowed || d.engineOn ? "自动确认到账（要动态码）" : "自动确认到账（专业版起可用）"}</label>
          {hosted ? null : <label className="flex items-center gap-2 text-[12.5px] text-white/80"><input type="checkbox" checked={d.shadowOn} disabled={busy} onChange={() => void setSetting("usdt_engine_shadow", d.shadowOn ? "0" : "1", "只记日志")} className="h-4 w-4" />只记日志（并行期，不确认任何付款）</label>}
          <label className="flex items-center gap-2 text-[12.5px] text-white/80"><input type="checkbox" checked={s.usdt_only_threshold_enabled === "1"} disabled={busy} onChange={() => void setSetting("usdt_only_threshold_enabled", s.usdt_only_threshold_enabled === "1" ? "0" : "1", "满额只能 USDT")} className="h-4 w-4" />订单满 ¥{s.usdt_only_threshold_cny} 只能用 USDT 付</label>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4">
          {[["没对上订单", d.counts.unmatched], ["多付待退", d.counts.refundPending], ["少付的订单", d.counts.underpaid], ["需要核对", d.counts.held]].map(([label, n]) => (
            <div key={label as string} className="rounded-[14px] border border-white/10 bg-black/30 p-3"><p className="text-[11px] text-white/55">{label}</p><p className={`font-display text-[22px] font-black ${Number(n) > 0 ? "text-amber-500" : "text-white"}`}>{n}</p></div>
          ))}
        </div>
        {d.engineOn || d.shadowOn ? <div className="mt-3 flex flex-wrap items-center gap-3 text-[12px] text-white/70">
          <span>自动确认：{d.breaker.tripped ? <b className="text-red-300">已暂停（只查，不确认）· {d.breaker.reason} · {fmt(d.breaker.at)}</b> : <b className="text-emerald-300">正常</b>}（24 小时内异常 {d.breaker.recent24h} 次，到 3 次会自动暂停）</span>
          {d.breaker.tripped ? <button type="button" disabled={busy} onClick={() => void run("恢复自动确认", () => api.adminUsdtResetBreaker({}))} className="rounded-full px-3 py-1.5 text-[11.5px] font-black text-black" style={goldBtn}>恢复</button> : null}
          <button type="button" disabled={busy} onClick={() => void run("马上查一次到账", async () => { const r = await api.adminUsdtScanNow({}); return { ok: r.ok, reason: r.ok ? r.report.map((x) => `${x.chain}${x.ok ? "" : "（暂时读不了）"}：新到账 ${x.seen}，已确认 ${x.matched}`).join("；") || "自动确认没打开" : r.reason }; })} className={btn}>马上查一次到账</button>
        </div> : null}
        {d.rate ? <p className="mt-2 text-[12px] text-white/60">市场价对比：你的汇率 {d.rate.ours}，市场价 {d.rate.reference}（OKX {d.rate.okx || "取不到"} / 币安 {d.rate.binance || "取不到"}），差 <b className={d.rate.alerted ? "text-red-300" : "text-white/80"}>{d.rate.diffPct}%</b> · {fmt(d.rate.at)}（只提醒你，不会自动改价）</p> : <p className="mt-2 text-[12px] text-white/45">市场价对比：打开自动确认后，每 10 分钟查一次市场价。</p>}
      </div>

      <div className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
        <h2 className="font-display text-[15px] font-black" style={{ color: GOLD_HI }}>收款地址</h2>
        <p className="mt-1 text-[11.5px] leading-relaxed text-white/50">每条链 1-3 个，用你自己掌控私钥的钱包地址（不要用交易所充值地址）。BSC / Plasma / Polygon / Arbitrum 可以用同一个 0x 地址（多选网络）。加、换、停用都要输动态码，给你发邮件和 Telegram，24 小时后生效，之前继续用旧地址；你可以在「账号和密钥 › 延迟生效」里提前放行或撤销。停用的地址还会再查 30 天，到账会进下面的「没对上订单」。</p>
        <div className="mt-2 space-y-1 text-[12px]">
          {d.addresses.map((a) => (
            <p key={a.id} className={a.status === "active" ? "text-white/85" : "text-white/40"}>
              <b>{d.chains.find((c) => c.chain === a.chain)?.label ?? a.chain}</b> · <span className="font-mono">{a.address}</span> · {hosted ? null : <>{a.owner} · </>}{a.status === "active" ? "使用中" : a.status === "retired" ? `已停用，${fmt(a.scanUntil)} 前还会查到账` : a.status}
            </p>
          ))}
          {d.addresses.length === 0 ? <p className="text-white/45">还没有地址。</p> : null}
        </div>
        {d.pending.length ? (
          <div className="mt-2 rounded-[12px] border border-amber-300/30 bg-amber-300/5 p-2 text-[12px] text-amber-100">
            {d.pending.map((p) => <p key={p.id}>等待生效：{p.summary}（{fmt(p.effectiveAt)} 生效，编号 {p.id}）</p>)}
          </div>
        ) : null}
        <div className="mt-3 grid gap-2 md:grid-cols-4">
          <label className="text-[11.5px] text-white/60">操作<select value={addr.action} onChange={(e) => setAddr({ ...addr, action: e.target.value as "add" | "replace" | "retire" })} className={field}><option value="add">新增</option><option value="replace">替换</option><option value="retire">停用</option></select></label>
          <div className="text-[11.5px] text-white/60 md:col-span-3">网络
            <div className="mt-1 flex flex-wrap gap-3">{d.chains.map((c) => <label key={c.chain} className="flex items-center gap-1"><input type="checkbox" checked={addr.chains.includes(c.chain)} onChange={(e) => setAddr({ ...addr, chains: e.target.checked ? [...addr.chains, c.chain] : addr.chains.filter((x) => x !== c.chain) })} />{c.label}</label>)}</div>
          </div>
          {addr.action === "replace" ? <label className="text-[11.5px] text-white/60 md:col-span-2">换掉哪个地址<input value={addr.replaceAddress} onChange={(e) => setAddr({ ...addr, replaceAddress: e.target.value.trim() })} placeholder="0x…" className={field} /></label> : null}
          <label className="text-[11.5px] text-white/60 md:col-span-2">{addr.action === "retire" ? "要停用的地址" : "新地址"}<input value={addr.address} onChange={(e) => setAddr({ ...addr, address: e.target.value.trim() })} placeholder="0x…（42 位）" className={field} /></label>
        </div>
        <button type="button" disabled={busy || !addr.address || addr.chains.length === 0} onClick={async () => { if (await confirmBox("提交后 24 小时生效，会给你发邮件和 Telegram。确认地址无误？")) void run("提交地址修改", async () => { const r = await api.adminUsdtRequestAddress({ action: addr.action, chains: addr.chains, address: addr.address, replaceAddress: addr.replaceAddress || undefined }); return { ok: r.ok, reason: r.ok ? `已提交，${fmt(r.effectiveAt)} 生效` : r.reason }; }); }} className="mt-2 rounded-full px-4 py-2 text-[12px] font-black text-black disabled:opacity-50" style={goldBtn}>提交（24 小时后生效）</button>
      </div>

      <div className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
        <MoreSettings title="收款网络（开关、排序和说明，一般不用改）">
        <p className="mt-1 text-[11.5px] text-white/50">顾客看到的顺序按「排序」，只能有一个「推荐」。前 3 个直接显示，勾了「放进更多网络」的收在后面。</p>
        <div className="mt-2 space-y-2">
          {d.chains.map((c) => {
            const k = (f: string) => `${c.chain}.${f}`;
            const v = (f: string, dflt: string | number | boolean) => edit[k(f)] ?? String(dflt);
            return (
              <div key={c.chain} className="rounded-[14px] border border-white/[0.08] bg-black/30 p-3 text-[12px] text-white/75">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="text-[13px] text-white">{c.label}</b>
                  {hosted ? null : <span className="text-white/45">合约 {short(c.contract)}（{c.decimals} 位）{c.finalityTag ? "· 用链的最终确认标记" : "· 按确认数"}</span>}
                  {c.head ? <span className="text-white/45">{hosted ? `· 最后查到账：${fmt(c.head.at)}` : `· 最新块 ${c.head.latest}，可确认到 ${c.head.finalized}（${fmt(c.head.at)}）`}</span> : <span className="text-white/35">· 还没查过</span>}
                </div>
                <div className="mt-2 grid gap-2 md:grid-cols-4">
                  <label className="flex items-center gap-2"><input type="checkbox" checked={v("enabled", c.enabled) === "true"} onChange={(e) => setEdit({ ...edit, [k("enabled")]: String(e.target.checked) })} />启用</label>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={v("recommended", c.recommended) === "true"} onChange={(e) => setEdit({ ...edit, [k("recommended")]: String(e.target.checked) })} />推荐</label>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={v("more", c.more) === "true"} onChange={(e) => setEdit({ ...edit, [k("more")]: String(e.target.checked) })} />放进「更多网络」</label>
                  <label className="col-span-full flex flex-wrap items-center gap-2 whitespace-nowrap">排序<input inputMode="numeric" value={v("sort", c.sort)} onChange={(e) => setEdit({ ...edit, [k("sort")]: e.target.value })} className="w-14 rounded-[8px] border border-white/15 bg-black/40 px-2 py-1" />至少等几个确认<input inputMode="numeric" value={v("minConfirmations", c.minConfirmations)} onChange={(e) => setEdit({ ...edit, [k("minConfirmations")]: e.target.value })} className="w-16 rounded-[8px] border border-white/15 bg-black/40 px-2 py-1" /></label>
                  <label className="md:col-span-2">手续费说明<input value={v("feeText", c.feeText)} onChange={(e) => setEdit({ ...edit, [k("feeText")]: e.target.value })} className={field} /></label>
                  <label className="md:col-span-2">到账时间说明<input value={v("etaText", c.etaText)} onChange={(e) => setEdit({ ...edit, [k("etaText")]: e.target.value })} className={field} /></label>
                  <label className="md:col-span-2">手续费说明（英文）<input value={v("feeTextEn", c.feeTextEn)} onChange={(e) => setEdit({ ...edit, [k("feeTextEn")]: e.target.value })} className={field} /></label>
                  <label className="md:col-span-2">到账时间说明（英文）<input value={v("etaTextEn", c.etaTextEn)} onChange={(e) => setEdit({ ...edit, [k("etaTextEn")]: e.target.value })} className={field} /></label>
                </div>
                <button type="button" disabled={busy} onClick={() => void run(`保存 ${c.label}`, () => api.adminUsdtSaveChain({
                  chain: c.chain, enabled: v("enabled", c.enabled) === "true", recommended: v("recommended", c.recommended) === "true", more: v("more", c.more) === "true",
                  sort: Number(v("sort", c.sort)) || 0, minConfirmations: Number(v("minConfirmations", c.minConfirmations)) || 0,
                  feeText: v("feeText", c.feeText), feeTextEn: v("feeTextEn", c.feeTextEn), etaText: v("etaText", c.etaText), etaTextEn: v("etaTextEn", c.etaTextEn),
                }))} className="mt-2 rounded-full px-4 py-1.5 text-[11.5px] font-black text-black" style={goldBtn}>保存</button>
              </div>
            );
          })}
        </div>
        </MoreSettings>
      </div>

      <div className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
        <MoreSettings title="更多设置（一般不用改）">
        <div className="mt-2 grid gap-2 md:grid-cols-2">
          {SETTING_ROWS.map((r) => (
            <label key={r.key} className="text-[11.5px] text-white/60">{r.label} <span className="text-white/35">· {r.hint}</span>
              <span className="mt-1 flex gap-2"><input value={cell(r.key)} onChange={(e) => setEdit({ ...edit, [r.key]: e.target.value })} className={field} />
                <button type="button" disabled={busy || cell(r.key) === (s[r.key] ?? "")} onClick={() => void setSetting(r.key, cell(r.key).trim(), r.label)} className={`${btn} mt-1`}>保存</button></span>
            </label>
          ))}
          <label className="text-[11.5px] text-white/60 md:col-span-2">满额也能用支付宝 / 微信的邮箱（白名单，逗号或换行分隔）
            <span className="mt-1 flex gap-2"><textarea rows={2} value={cell("usdt_only_whitelist")} onChange={(e) => setEdit({ ...edit, usdt_only_whitelist: e.target.value })} className={field} />
              <button type="button" disabled={busy} onClick={() => void setSetting("usdt_only_whitelist", cell("usdt_only_whitelist"), "白名单")} className={`${btn} mt-1`}>保存</button></span>
          </label>
          <label className="flex items-center gap-2 text-[12px] text-white/75"><input type="checkbox" checked={s.usdt_seen_email_enabled === "1"} onChange={() => void setSetting("usdt_seen_email_enabled", s.usdt_seen_email_enabled === "1" ? "0" : "1", "「已到账，正在确认」邮件")} />发「已到账，正在确认」邮件（默认不发）</label>
        </div>
        </MoreSettings>
      </div>

      <div className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4">
        <div className="flex flex-wrap gap-2">
          {TABS.filter((t) => !hosted || t.key !== "shadow").map((t) => <button key={t.key} type="button" onClick={() => setTab(t.key)} className="rounded-full border px-3 py-1.5 text-[12px] font-bold" style={tab === t.key ? { borderColor: GOLD, color: GOLD_HI } : { borderColor: "rgba(255,255,255,0.15)", color: "rgba(255,255,255,0.7)" }}>{t.label}</button>)}
        </div>
        {tab === "shadow" ? (
          <div className="mt-3 text-[12px] text-white/75">
            <p>最近 {d.shadow.total} 笔入账里，新引擎和旧流程一致 <b style={{ color: GOLD_HI }}>{d.shadow.agree}</b> 笔。不一致的要逐笔看（旧流程可能还没确认，或者金额撞了）。</p>
            {d.shadow.rows.map((r) => <p key={r.depositId} className={r.agree ? "text-white/45" : "text-amber-200"}>{fmt(r.at)} · {r.chain} · {r.amount} USDT · {short(r.txid)} · 新引擎会匹配 {r.would.join("、") || "（无）"} · 旧流程 {r.oldFlow || "（没确认）"}{r.agree ? " ✓" : " ✗"}</p>)}
          </div>
        ) : tab === "underpaid" ? (
          <div className="mt-3 space-y-2 text-[12px] text-white/75">
            {(list.data?.underpaid ?? []).map((p) => (
              <div key={p.paymentId} className="rounded-[12px] border border-white/10 bg-black/30 p-2.5">
                <p>订单 <b>{p.orderId}</b> · {p.chain} · 已收 {p.received} / 应付 {p.target} · 还差 <b className="text-amber-200">{p.remaining}</b> USDT · {fmt(p.updatedAt)}</p>
                <span className="mt-1 flex gap-2"><input placeholder="放行原因（必填）" value={notes[p.paymentId] ?? ""} onChange={(e) => setNotes({ ...notes, [p.paymentId]: e.target.value })} className={field} />
                  <button type="button" disabled={busy || (notes[p.paymentId] ?? "").trim().length < 2} onClick={async () => { if (await confirmBox(`按实收 ${p.received} USDT 放行订单 ${p.orderId}？`)) void run("按实收放行", () => api.adminUsdtReleaseUnderpaid({ paymentId: p.paymentId, note: notes[p.paymentId] ?? "" })); }} className={`${btn} mt-1`}>按实收放行</button></span>
              </div>
            ))}
            {(list.data?.underpaid ?? []).length === 0 ? <p className="text-white/45">没有少付的单。</p> : null}
          </div>
        ) : (
          <div className="mt-3 space-y-2">
            {(list.data?.deposits ?? []).map((x) => (
              <div key={x.id} className="rounded-[12px] border border-white/10 bg-black/30 p-2.5 text-[12px] text-white/75">
                <p className="flex flex-wrap gap-x-2"><b className="text-white">{x.amount} USDT</b><span>{x.network}</span><a href={x.explorer} target="_blank" rel="noreferrer" className="font-mono underline">{short(x.txid)}</a><span>到 {short(x.to)}{hosted ? "" : `（${x.owner}）`}</span><span>{fmt(x.blockTime)}</span><span>{x.statusText}</span>{hosted ? null : <span>数据源 A {x.sourceA === 1 ? "✓" : "—"} / B {x.sourceB === 1 ? "✓" : x.sourceB === -1 ? "✗" : "—"}</span>}</p>
                {x.matchedId ? <p className="text-white/55">订单 {x.matchedId}</p> : null}
                {x.hintOrder ? <p className="text-white/55">顾客提示：订单 {x.hintOrder}</p> : null}
                {x.note ? <p className="text-white/55">{x.note}</p> : null}
                {x.refundStatus === "pending" ? <p className="text-amber-200">待退 {x.overpaid} USDT（退回付款地址 {short(x.from)}）</p> : x.refundStatus === "done" ? <p className="text-white/45">已退款 {short(x.refundTxid)}</p> : null}
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  {x.status === "unmatched" && x.refundStatus !== "pending" ? (
                    <>
                      <select value={m(x.id).kind} onChange={(e) => setM(x.id, { kind: e.target.value })} className="rounded-[8px] border border-white/15 bg-black/40 px-2 py-1"><option value="order">订单</option>{hosted ? null : <><option value="card_application">开卡</option><option value="card_recharge">充值</option></>}<option value="gpt">GPT</option></select>
                      <input placeholder="订单号" value={m(x.id).id} onChange={(e) => setM(x.id, { id: e.target.value.trim() })} className="rounded-[8px] border border-white/15 bg-black/40 px-2 py-1" />
                      <button type="button" disabled={busy || !m(x.id).id} onClick={() => void run("匹配到订单", () => api.adminUsdtMatchDeposit({ depositId: x.id, kind: m(x.id).kind as "order", id: m(x.id).id }))} className="rounded-full px-3 py-1 text-[11.5px] font-black text-black" style={goldBtn}>匹配到订单</button>
                    </>
                  ) : null}
                  {(x.status === "unmatched" || x.refundStatus === "pending") ? (
                    <>
                      <input placeholder="退款交易哈希" value={m(x.id).refund} onChange={(e) => setM(x.id, { refund: e.target.value.trim() })} className="rounded-[8px] border border-white/15 bg-black/40 px-2 py-1 font-mono" />
                      <button type="button" disabled={busy || !m(x.id).refund} onClick={() => void run("标记已退款", () => api.adminUsdtMarkRefunded({ depositId: x.id, refundTxid: m(x.id).refund }))} className={btn}>标记已退款</button>
                    </>
                  ) : null}
                  {x.status === "held" ? <button type="button" disabled={busy} onClick={async () => { if (await confirmBox("你在区块浏览器上核对过这笔转账了吗？确认后系统会重新对订单。")) void run("重新对订单", () => api.adminUsdtReleaseHeld({ depositId: x.id })); }} className={btn}>核对无误，重新对订单</button> : null}
                  {["unmatched", "held", "reorged"].includes(x.status) && x.refundStatus !== "pending" ? (
                    <>
                      <input placeholder="忽略原因" value={m(x.id).reason} onChange={(e) => setM(x.id, { reason: e.target.value })} className="rounded-[8px] border border-white/15 bg-black/40 px-2 py-1" />
                      <button type="button" disabled={busy || m(x.id).reason.trim().length < 2} onClick={() => void run("忽略", () => api.adminUsdtIgnoreDeposit({ depositId: x.id, reason: m(x.id).reason }))} className={btn}>忽略</button>
                    </>
                  ) : null}
                </div>
              </div>
            ))}
            {(list.data?.deposits ?? []).length === 0 ? <p className="text-[12px] text-white/45">{list.isLoading ? "加载中…" : "没有记录。"}</p> : null}
          </div>
        )}
      </div>
    </div>
  );
}
