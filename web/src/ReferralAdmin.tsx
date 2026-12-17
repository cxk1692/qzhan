// 合作伙伴和批发 › 推广员（L6，2026-10-27，docs/refactor/phase5-referral.md）。
// 一页：总开关和比例 → 每周打款清单（首次标记、超上限确认、点「已打款」）→ 推广员列表（停用 / 恢复、
// 手动调整、不发放、看订单）→ 手动开通（共用 IP 的人）。改钱的按钮会先要一次动态码（api.ts 统一弹框）。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { AskDialog, type Ask } from "./admin/ui";
import { isHostedShop } from "./brand";

const yuan = (fen: number) => `¥${(Math.round(fen) / 100).toFixed(2)}`;
const day = (ms: number | null) => (ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const input = "mt-1 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2 text-[13px] text-white";
const btn = "rounded-full border border-white/20 px-3 py-1 text-[12px] font-bold text-white/85 disabled:opacity-40";
const goldBtn = "rounded-full px-3 py-1 text-[12px] font-bold text-black disabled:opacity-40";
const gold = { background: "linear-gradient(180deg, #e3c766, #c9a227)" };
const ACCOUNT_KIND: Record<string, string> = { alipay: "支付宝", usdt_evm: "USDT BSC/ERC20" };

const SETTING_ROWS: { key: string; label: string; unit: string }[] = [
  { key: "referral_rate_card_code", label: "卡密提成", unit: "%" },
  { key: "referral_rate_gpt", label: "GPT 代充提成", unit: "%" },
  { key: "referral_rate_open_card", label: "开卡提成", unit: "%" },
  { key: "referral_rate_recharge", label: "充值提成", unit: "%" },
  { key: "referral_cooling_days", label: "交付后冷静期", unit: "天" },
  { key: "referral_attribution_days", label: "链接有效（最后一次点击起）", unit: "天" },
  { key: "referral_payout_min_yuan", label: "满多少才打款", unit: "元" },
  { key: "referral_weekly_cap_yuan", label: "每人每周最多打", unit: "元" },
];

export function ReferralAdmin() {
  const qc = useQueryClient();
  const ov = useQuery({ queryKey: ["admin-referral"], queryFn: () => api.adminReferralOverview({}) });
  const pl = useQuery({ queryKey: ["admin-payout-list"], queryFn: () => api.adminPayoutList({}) });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<number | null>(null);
  // 第 7 步收尾：确认和要写原因的地方用后台自己的对话框，不再是浏览器弹窗
  const [ask, setAsk] = useState<Ask | null>(null);
  const [skipped, setSkipped] = useState<{ payeeKind: string; payeeId: string; cnyFen: number; reason: string }[]>([]);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["admin-referral"] }); void qc.invalidateQueries({ queryKey: ["admin-payout-list"] }); void qc.invalidateQueries({ queryKey: ["admin-promoter"] }); };
  const run = async (fn: () => Promise<{ ok: boolean; reason: string }>, okText = "好了") => {
    if (busy) return;
    setBusy(true); setMsg("");
    try { const r = await fn(); setMsg(r.ok ? okText : r.reason); } finally { setBusy(false); refresh(); }
  };
  const data = ov.data?.ok ? ov.data : null;
  const list = pl.data?.ok ? pl.data : null;

  return (
    <div className="space-y-5 text-white">
      <section className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-[15px] font-black">推广员（总开关）：{data?.enabled ? <span className="text-emerald-300">已打开</span> : <span className="text-white/60">关着</span>}</p>
            <p className="mt-1 text-[12px] text-white/55">关着时前台没有入口、不记点击、不算提成，和以前完全一样。</p>
            {data && data.faqMissing > 0 ? (
              <p className="mt-1 text-[12px] text-amber-200">AI 客服还不会回答推广员的问题（{data.faqMissing} 条问答没加）。打开推广员那天点这里：
                <button type="button" disabled={busy} className={`${btn} ml-1`} onClick={() => void run(() => api.adminReferralAddFaq({}).then((r) => ({ ok: r.ok, reason: r.reason })), "推广员问答已加进 AI 客服")}>加进 AI 客服问答</button>
              </p>
            ) : null}
          </div>
          <button type="button" disabled={busy || !data} className={data?.enabled ? btn : goldBtn} style={data?.enabled ? undefined : gold} onClick={() => setAsk({ title: data?.enabled ? "关掉推广员" : "打开推广员", consequence: data?.enabled ? "前台的「成为推广员」马上消失；已经记下的提成照常结算。" : "打开后前台马上能看到「成为推广员」。", confirmLabel: data?.enabled ? "关掉" : "打开", reversible: true,
            run: () => void run(() => api.adminUpdateSetting({ key: "referral_enabled", value: data?.enabled ? "0" : "1" }), "开关已改") })}>{data?.enabled ? "关掉" : "打开"}</button>
        </div>
        <SettingsGrid onSaved={refresh} />
      </section>

      {msg ? <p role="alert" className="rounded-[12px] bg-amber-500/15 px-3 py-2 text-[12.5px] text-amber-100">{msg}</p> : null}

      <section className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-[15px] font-black">每周打款清单 {list ? `· ${list.weekKey}` : ""}</p>
            <p className="mt-1 text-[12px] text-white/55">点「生成 / 更新」把可结算的钱放进本周清单（不满最低额的滚到下周，超过每周上限的要你确认）。你自己用支付宝或 USDT 转账后，点那一行的「已打款」，推广员会收到邮件。抽奖现金以后也进这张清单。</p>
          </div>
          <button type="button" disabled={busy} className={goldBtn} style={gold} onClick={() => void run(async () => { const r = await api.adminBuildPayoutList({}); setSkipped(r.skipped ?? []); return r; }, "清单已更新")}>生成 / 更新本周清单</button>
        </div>
        {list && list.lines.length === 0 ? <p className="mt-3 text-[12.5px] text-white/55">本周清单是空的。</p> : null}
        <div className="mt-3 space-y-2">
          {(list?.lines ?? []).map((l) => (
            <div key={`${l.payeeKind}-${l.payeeId}`} className="rounded-[14px] border border-white/10 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[13px] font-bold">{l.label} · {l.name} {l.first ? <span className="ml-1 rounded-full bg-amber-400/20 px-2 py-0.5 text-[11px] text-amber-200">首次打款，请核对账号</span> : null}</p>
                <p className="text-[15px] font-black">{yuan(l.cnyFen)}</p>
              </div>
              <p className="mt-1 text-[12px] text-white/70">{l.account ? `${ACCOUNT_KIND[l.accountKind] ?? l.accountKind}：${l.account}${l.accountLabel ? `（${l.accountLabel}）` : ""}` : <span className="text-red-300">还没有收款账号（让推广员先在自己的页面填好，24 小时后生效）</span>}</p>
              {l.heldFen > 0 ? (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-amber-200">
                  超过每周上限，另有 {yuan(l.heldFen)} 等你确认（不确认就顺延到下周）
                  <button type="button" disabled={busy || l.status === "paid"} className={btn} onClick={() => setAsk({ title: "这周多打一些", consequence: `这周多打 ${yuan(l.heldFen)} 给 ${l.name}（超过每周上限的部分）。`, confirmLabel: "一起打", reversible: false,
                    run: () => void run(() => api.adminConfirmPayoutOverCap({ settlementId: l.settlementId, payeeKind: l.payeeKind, payeeId: l.payeeId }).then((r) => ({ ok: r.ok, reason: r.reason })), "已加入本周") })}>确认这周一起打</button>
                </div>
              ) : null}
              <div className="mt-2 flex items-center justify-between gap-2 text-[12px]">
                <span className="text-white/55">{l.status === "paid" ? `已打款 ${day(l.paidAt)}` : "待打款"}</span>
                {l.status !== "paid" ? <button type="button" disabled={busy || l.cnyFen <= 0} className={goldBtn} style={gold} onClick={() => setAsk({ title: "记为已打款", consequence: `确认已经把 ${yuan(l.cnyFen)} 转给 ${l.name} 了？点了就记为已打款，并发邮件通知他。`, confirmLabel: "已打款", reversible: false,
                  run: () => void run(() => api.adminMarkPayoutLinePaid({ settlementId: l.settlementId, payeeKind: l.payeeKind, payeeId: l.payeeId, note: "" }), "已记为打款") })}>已打款</button> : null}
              </div>
            </div>
          ))}
        </div>
        {skipped.length ? (
          <details className="mt-3 text-[12px] text-white/60">
            <summary>这次没进清单的 {skipped.length} 个（看原因）</summary>
            <ul className="mt-1 space-y-0.5">{skipped.map((k) => <li key={`${k.payeeKind}-${k.payeeId}`}>{k.payeeKind} #{k.payeeId} · {yuan(k.cnyFen)} · {k.reason.split(":").slice(1).join(":").trim() || k.reason}</li>)}</ul>
          </details>
        ) : null}
        {list && list.runs.length > 1 ? <p className="mt-3 text-[11.5px] text-white/45">以前的清单：{list.runs.filter((r) => r.settlementId !== list.settlementId).map((r) => `${r.weekKey}（${r.paidLines}/${r.lines} 已打，${yuan(r.listedFen)}）`).join("，")}</p> : null}
      </section>

      <section className="rounded-[18px] border border-white/10 bg-white/[0.04] p-4">
        <p className="text-[15px] font-black">推广员 {data ? `· ${data.promoters.length} 人` : ""}</p>
        {data ? <p className="mt-1 text-[12px] text-white/55">合计：待生效 {yuan(data.totals.pendingFen)} · 冷静期 {yuan(data.totals.coolingFen)} · 可结算 {yuan(data.totals.settleableFen)} · 打款中 {yuan(data.totals.inPayoutFen)} · 已打款 {yuan(data.totals.paidFen)}</p> : null}
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-[12px]">
            <thead className="text-white/50"><tr><th className="py-1 pr-2">编号</th><th className="pr-2">推广员</th><th className="pr-2">状态</th><th className="pr-2">点击/订单</th><th className="pr-2">待生效</th><th className="pr-2">冷静期</th><th className="pr-2">可结算</th><th className="pr-2">已打款</th><th className="pr-2">收款</th><th>操作</th></tr></thead>
            <tbody>
              {(data?.promoters ?? []).map((p) => (
                <tr key={p.id} className="border-t border-white/10 align-top">
                  <td className="py-1.5 pr-2 font-mono">{p.code}</td>
                  <td className="pr-2">{p.name || "—"}<br /><span className="text-white/50">{p.email}</span>{p.isAgent ? <><br /><span className="text-red-300">这个邮箱也是合作伙伴</span></> : null}{p.createdVia === "admin" && !p.hasPassword ? <><br /><span className="text-amber-200">手动开通，还没设密码</span></> : null}</td>
                  <td className="pr-2">{p.status === "frozen" ? <span className="text-red-300">已停用<br />{p.frozenReason}</span> : "正常"}</td>
                  <td className="pr-2">{p.clicks} / {p.orders}</td>
                  <td className="pr-2">{yuan(p.money.pendingFen)}</td>
                  <td className="pr-2">{yuan(p.money.coolingFen)}</td>
                  <td className="pr-2">{yuan(p.money.settleableFen + p.money.inPayoutFen)}</td>
                  <td className="pr-2">{yuan(p.money.paidFen)}</td>
                  <td className="pr-2">{p.hasAccount ? "已填" : "未填"}{p.accountChangePending ? <><br /><span className="text-amber-200">修改中</span></> : null}</td>
                  <td className="space-x-1 whitespace-nowrap">
                    <button type="button" className={btn} onClick={() => setDetail(detail === p.id ? null : p.id)}>{detail === p.id ? "收起" : "订单"}</button>
                    {p.status === "frozen"
                      ? <button type="button" disabled={busy} className={btn} onClick={() => void run(() => api.adminSetPromoterStatus({ id: p.id, status: "active", reason: "" }), "已恢复")}>恢复</button>
                      : <button type="button" disabled={busy} className={btn} onClick={() => setAsk({ title: `停用推广员 ${p.name || p.id}`, consequence: "他的推广链接马上失效，没打款的提成先冻结；会发邮件告诉他原因。", confirmLabel: "停用", danger: true, reversible: true, fields: [{ key: "why", label: "停用原因（会写进邮件）" }],
                        run: (v) => void run(() => api.adminSetPromoterStatus({ id: p.id, status: "frozen", reason: v.why!.trim() }), "已停用") })}>停用</button>}
                    <button type="button" disabled={busy} className={btn} onClick={() => setAsk({ title: `调整 ${p.name || p.id} 的提成`, consequence: "加钱写正数，扣钱写负数（例如 -20）。会记进操作记录。", confirmLabel: "调整", reversible: true, fields: [{ key: "amount", label: "金额（元）", placeholder: "例如 -20", numeric: true }, { key: "note", label: "原因" }],
                      run: (v) => { const n = Number(v.amount); const note = (v.note ?? "").trim(); if (Number.isFinite(n) && n !== 0 && note.length >= 2) void run(() => api.adminAdjustPromoter({ id: p.id, amountYuan: n, note }), "已调整"); else setMsg("金额或原因不对，没有调整"); } })}>调整</button>
                    {p.status === "frozen" ? <button type="button" disabled={busy} className={btn} onClick={() => setAsk({ title: "不发放没打款的提成", consequence: `${p.name || p.id} 还没打款的提成作废，不再发放。`, confirmLabel: "不发放", danger: true, reversible: false, fields: [{ key: "note", label: "原因（至少两个字）" }],
                      run: (v) => { const note = (v.note ?? "").trim(); if (note.length >= 2) void run(() => api.adminForfeitPromoterCommission({ id: p.id, note }).then((r) => ({ ok: r.ok, reason: r.reason })), "已作废未打款提成"); else setMsg("原因太短，没有作废"); } })}>不发放</button> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {detail ? <PromoterDetail id={detail} /> : null}
        <CreatePromoter onDone={refresh} />
      </section>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}

function SettingsGrid({ onSaved }: { onSaved: () => void }) {
  const pub = useQuery({ queryKey: ["admin-referral-settings"], queryFn: () => api.referralPublicInfo({}) });
  const [vals, setVals] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const current: Record<string, number> = pub.data ? {
    referral_rate_card_code: pub.data.rates.card_code, referral_rate_gpt: pub.data.rates.gpt, referral_rate_open_card: pub.data.rates.open_card, referral_rate_recharge: pub.data.rates.recharge,
    referral_cooling_days: pub.data.rules.coolingDays, referral_attribution_days: pub.data.rules.attributionDays, referral_payout_min_yuan: pub.data.rules.payoutMinYuan, referral_weekly_cap_yuan: pub.data.rules.weeklyCapYuan,
  } : {};
  const save = async (key: string) => {
    const v = (vals[key] ?? "").trim();
    if (!v) return;
    const r = await api.adminUpdateSetting({ key, value: v });
    setMsg(r.ok ? "已保存（新下的单按新比例）" : r.reason);
    if (r.ok) { setVals((x) => ({ ...x, [key]: "" })); void pub.refetch(); onSaved(); }
  };
  return (
    <div className="mt-4">
      <p className="text-[12px] text-white/55">比例在注册页公开；每单按下单那一刻的比例算。</p>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {SETTING_ROWS.filter((r) => !isHostedShop() || !["referral_rate_open_card", "referral_rate_recharge"].includes(r.key)).map((r) => ( // a hosted shop has no 开卡 / 充值
          <label key={r.key} className="block rounded-[12px] border border-white/10 p-2 text-[12px]">
            <span className="text-white/60">{r.label}（现在 {current[r.key] ?? "…"}{r.unit}）</span>
            <div className="flex gap-1">
              <input value={vals[r.key] ?? ""} onChange={(e) => setVals((x) => ({ ...x, [r.key]: e.target.value }))} inputMode="decimal" className={input} placeholder={String(current[r.key] ?? "")} />
              <button type="button" className={`${btn} mt-1`} onClick={() => void save(r.key)}>存</button>
            </div>
          </label>
        ))}
      </div>
      {msg ? <p className="mt-2 text-[12px] text-amber-200">{msg}</p> : null}
    </div>
  );
}

function PromoterDetail({ id }: { id: number }) {
  const q = useQuery({ queryKey: ["admin-promoter", id], queryFn: () => api.adminPromoterDetail({ id }) });
  const d = q.data?.ok ? q.data : null;
  if (!d?.promoter) return <p className="mt-3 text-[12px] text-white/55">{q.data?.reason ?? "正在加载…"}</p>;
  const p = d.promoter;
  return (
    <div className="mt-3 rounded-[14px] border border-white/10 p-3 text-[12px]">
      <p className="font-bold">{p.name || p.email}（{p.code}） · <a href={p.link} target="_blank" rel="noopener" className="underline">{p.link}</a></p>
      <p className="mt-1 text-white/55">开通：{p.createdVia === "admin" ? "管理员手动" : "自助"} · {day(p.createdAt)} · 注册 IP {p.signupIp || "—"} · 同意 {p.consentAt ? day(p.consentAt) : "—"}</p>
      <p className="mt-1 text-white/55">收款账号：{p.account ? `${ACCOUNT_KIND[p.account.kind] ?? p.account.kind} ${p.account.account}${p.account.label ? `（${p.account.label}）` : ""}` : "未填"}</p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[640px] text-left">
          <thead className="text-white/50"><tr><th className="py-1 pr-2">子订单</th><th className="pr-2">类型</th><th className="pr-2">比例</th><th className="pr-2">实付</th><th className="pr-2">提成</th><th className="pr-2">状态</th><th className="pr-2">IP</th><th>时间</th></tr></thead>
          <tbody>{d.orders.map((o) => (
            <tr key={`${o.refKind}-${o.refId}`} className="border-t border-white/10"><td className="py-1 pr-2 font-mono">{o.refId}</td><td className="pr-2">{o.category}</td><td className="pr-2">{o.rateBp / 100}%</td><td className="pr-2">{yuan(o.amountFen)}</td><td className="pr-2">{yuan(o.commissionFen)}</td><td className="pr-2">{o.state}{o.reason ? `（${o.reason}）` : ""}</td><td className="pr-2">{o.ip || "—"}</td><td>{day(o.createdAt)}</td></tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}

function CreatePromoter({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState("");
  const create = async () => {
    const r = await api.adminCreatePromoter({ email: email.trim(), name: name.trim(), note: note.trim() });
    setMsg(r.ok ? `已开通，编号 ${r.code}。请让对方打开「成为推广员」页面，用这个邮箱收验证码设密码。` : r.reason);
    if (r.ok) { setEmail(""); setName(""); setNote(""); onDone(); }
  };
  return (
    <details className="mt-4 rounded-[14px] border border-white/10 p-3 text-[12.5px]">
      <summary className="cursor-pointer font-bold">手动开通（和别人共用网络、自助开通被拦住的人）</summary>
      <div className="mt-2 grid gap-2 sm:grid-cols-3">
        <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="邮箱" className={input} />
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="称呼（可不填）" className={input} />
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="备注（为什么手动开）" className={input} />
      </div>
      <button type="button" disabled={!email.trim()} className={`${goldBtn} mt-2`} style={gold} onClick={() => void create()}>开通</button>
      {msg ? <p className="mt-2 text-amber-200">{msg}</p> : null}
    </details>
  );
}
