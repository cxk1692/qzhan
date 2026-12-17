// 抽奖转盘（L7，2026-10-28，docs/refactor/phase5-lottery.md）：前台。
//   1. 抽奖页 #/lottery（我的订单 / 付款成功后进来，用邮箱 + 查单密码）和 #/lottery/<签名链接>（邮件里的链接，
//      只能抽奖和看本次奖品，不显示订单内容）：转盘、我的奖品（领现金 / 换券）、活动规则（从设置自动生成）。
//   2. 我的订单顶部的提示和每个订单上的小标签（LotteryOrdersHint / LotteryOrderTag）。
// 配色只在抽奖页面用暗紫金（颜色来自后台设置），网站其余部分仍是黑金。
// 开关 lottery_enabled 关着时：什么都不显示，抽奖页只说「活动还没开放」。
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { api } from "./api";
import { currentLang, detectLang, saveLang, setCurrentLang, type Lang } from "./i18n";
import { siteName } from "./brand";

type Prize = { id: number; cell: number; name: string; nameEn: string; kind: string; faceFen: number; minSpendFen: number; couponDays: number; oddsPct: number; quotaDay: number; quotaWeek: number; quotaMonth: number; needsApproval: boolean; grand: boolean; exhausted: boolean };
type Info = { ok: boolean; enabled: boolean; campaign: { id: number; name: string; title: string; titleEn: string; note: string; noteEn: string; startsAt: number | null; endsAt: number | null; oddsVersion: string } | null; prizes: Prize[]; rules: { minPaidYuan: number; countKinds: string[]; chanceDays: number; dailyDraws: number; claimDays: number; coolingDays: number; approvalMinYuan: number; cashBudgetDayYuan: number; cashBudgetMonthYuan: number; couponBudgetMonthYuan: number; personCashDays: number; personCashMaxYuan: number; swapRatio: number; maxPrizeYuan: number }; colors: Record<string, string> };
type Reward = { id: number; chanceId: string; kind: string; name: string; nameEn: string; faceFen: number; minSpendFen: number; swappedFromFen: number | null; status: string; statusText: string; statusTextEn: string; couponCode: string; couponValidTo: number | null; claimDeadline: number | null; swapValueFen: number; needsApproval: boolean; createdAt: number };
type Chance = { id: string; amountFen: number; status: string; expiresAt: number; delivered: boolean; refs: string[]; rewardId: number | null; cell: number };
type Mine = { ok: boolean; reason: string; viaLink: boolean; email: string; chances: Chance[]; rewards: Reward[] };
type Identity = { token?: string; email?: string; lookupPassword?: string; orderId?: string };

const CRED_KEY = "sa-lottery-cred";
let infoPromise: Promise<Info | null> | null = null;
export function lotteryInfo(): Promise<Info | null> {
  if (!infoPromise) infoPromise = api.lotteryPublicInfo({}).then((r) => (r?.ok ? (r as Info) : null)).catch(() => null);
  return infoPromise;
}
const minePromises = new Map<string, Promise<Mine | null>>();
function mineOnce(id: Identity, fresh = false): Promise<Mine | null> {
  const key = JSON.stringify(id);
  if (fresh || !minePromises.has(key)) minePromises.set(key, api.lotteryMine(id).then((r) => r as Mine).catch(() => null));
  return minePromises.get(key)!;
}
const yuan = (fen: number) => `¥${(fen / 100).toFixed(fen % 100 === 0 ? 0 : fen % 10 === 0 ? 1 : 2)}`;
const date = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString(currentLang() === "en" ? "en-GB" : "zh-CN") : "");
const L = (zh: string, en: string) => (currentLang() === "en" ? en : zh);
function reasonText(reason: string): string {
  const code = reason.split(":")[0]?.trim() ?? "";
  const map: Record<string, [string, string]> = {
    not_enabled: ["抽奖活动还没开放。", "The lucky draw is not open yet."],
    not_found: ["没找到抽奖机会，请检查邮箱和查单密码。", "No spin found. Please check your email and lookup password."],
    daily_limit: ["今天抽奖次数已满，明天再来（机会保留）。", "You have used today's spins. Come back tomorrow (your spin is kept)."],
    debt: ["你有一笔奖品需要退回，请先联系客服。", "A prize needs to be returned first. Please contact support."],
    expired: ["抽奖机会已过期。", "This spin has expired."],
    void: ["订单已退款，抽奖机会已作废。", "The order was refunded, so this spin was cancelled."],
    no_campaign: ["现在没有进行中的抽奖活动。", "There is no lucky draw running right now."],
    not_claimable: ["这个奖品现在不能领取。", "This prize cannot be claimed right now."],
    bad_code: ["验证码不对或已过期，请重新获取。", "The code is wrong or expired. Please get a new one."],
    too_soon: ["验证码刚发过，请 1 分钟后再试。", "A code was just sent. Please wait a minute."],
    account_not_allowed: ["这个收款账号不能用来领奖，请换一个或联系客服。", "This payout account cannot be used. Please use another or contact support."],
    person_once: ["同一人 30 天内只能领一次现金。", "One cash prize per person every 30 days."],
    not_swappable: ["只有可领取的现金奖可以换券。", "Only a claimable cash prize can be swapped."],
  };
  const m = map[code];
  if (m) return L(m[0], m[1]);
  if (code === "bad_account" || code === "name_required") return reason.split(":").slice(1).join(":").trim();
  return L("出了点问题，请稍后再试。", "Something went wrong. Please try again.");
}
function readCred(): Identity | null {
  try { const raw = sessionStorage.getItem(CRED_KEY); return raw ? (JSON.parse(raw) as Identity) : null; } catch { return null; }
}
function saveCred(c: Identity): void {
  try { sessionStorage.setItem(CRED_KEY, JSON.stringify(c)); } catch { /* storage blocked: the form asks again */ }
}
function deviceCode(): string {
  try { return localStorage.getItem("sa-device-code") ?? ""; } catch { return ""; }
}

// ---------------------------------------------------------------------------
// The wheel (8 cells, the pointer on top, about 4 s to stop; reduced motion → straight to the result)
// ---------------------------------------------------------------------------
function Wheel({ prizes, colors, rotation, spinning }: { prizes: Prize[]; colors: Record<string, string>; rotation: number; spinning: boolean }) {
  const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const gold = colors.gold || "#C9A24D", goldLight = colors.gold_light || "#F0D58C";
  const r = 150, cx = 160, cy = 160;
  const sector = (i: number) => {
    const a0 = ((i * 45 - 22.5 - 90) * Math.PI) / 180, a1 = ((i * 45 + 22.5 - 90) * Math.PI) / 180;
    return `M ${cx} ${cy} L ${cx + r * Math.cos(a0)} ${cy + r * Math.sin(a0)} A ${r} ${r} 0 0 1 ${cx + r * Math.cos(a1)} ${cy + r * Math.sin(a1)} Z`;
  };
  const sorted = [...prizes].sort((a, b) => a.cell - b.cell);
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[360px]">
      <svg viewBox="0 0 320 320" className="h-full w-full drop-shadow-[0_0_30px_rgba(201,162,77,0.25)]" role="img" aria-label={L("抽奖转盘", "Prize wheel")}>
        <circle cx={cx} cy={cy} r={r + 8} fill="none" stroke={gold} strokeWidth={6} />
        <g style={{ transform: `rotate(${rotation}deg)`, transformOrigin: "160px 160px", transition: spinning && !reduce ? "transform 4s cubic-bezier(.12,.67,.18,1)" : "none" }}>
          {sorted.map((p, i) => {
            const fill = p.exhausted ? "#2a2533" : p.grand ? gold : p.kind === "none" ? colors.none || "#1d1529" : i % 2 ? colors.cell_alt || "#4b2a7a" : colors.cell || "#3b1f62";
            const text = p.grand && !p.exhausted ? "#1a0d2b" : p.kind === "none" ? "#b9a8d6" : goldLight;
            const name = currentLang() === "en" ? p.nameEn || p.name : p.name;
            return (
              <g key={p.id}>
                <path d={sector(i)} fill={fill} stroke={gold} strokeOpacity={0.55} strokeWidth={1.2} />
                <g transform={`rotate(${i * 45} ${cx} ${cy})`}>
                  <text x={cx} y={cy - r + 34} textAnchor="middle" fill={text} fontSize={name.length > 7 ? 11 : 13} fontWeight={800}>{name}</text>
                  {p.exhausted ? <text x={cx} y={cy - r + 52} textAnchor="middle" fill="#8e86a0" fontSize={10}>{L("已抽完", "Gone")}</text> : null}
                </g>
              </g>
            );
          })}
        </g>
        <circle cx={cx} cy={cy} r={26} fill="#0b0612" stroke={gold} strokeWidth={4} />
        <text x={cx} y={cy + 5} textAnchor="middle" fill={goldLight} fontSize={13} fontWeight={900}>{L("抽奖", "SPIN")}</text>
        <path d={`M ${cx - 12} 4 L ${cx + 12} 4 L ${cx} 30 Z`} fill={gold} stroke="#0b0612" strokeWidth={1.5} />
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Rules (generated from the settings and the current campaign)
// ---------------------------------------------------------------------------
const KIND_TEXT: Record<string, [string, string]> = { goods: ["商品 / 卡密", "products / codes"], gpt: ["GPT 代充", "GPT top-ups"], open_card: ["开卡", "card opening"], recharge: ["卡充值", "card top-ups"] };
function Rules({ info }: { info: Info }) {
  const r = info.rules, c = info.campaign;
  const kinds = r.countKinds.map((k) => L(KIND_TEXT[k]?.[0] ?? k, KIND_TEXT[k]?.[1] ?? k)).join(L("、", ", "));
  const quota = (p: Prize) => [p.quotaDay ? L(`每天 ${p.quotaDay} 份`, `${p.quotaDay}/day`) : "", p.quotaWeek ? L(`每周 ${p.quotaWeek} 份`, `${p.quotaWeek}/week`) : "", p.quotaMonth ? L(`每月 ${p.quotaMonth} 份`, `${p.quotaMonth}/month`) : ""].filter(Boolean).join(" · ") || L("不限", "No limit");
  return (
    <section className="rounded-[22px] border border-[#C9A24D]/30 bg-black/30 p-5 text-[13px] leading-relaxed text-[#d9cdea]">
      <h2 className="text-[16px] font-black text-[#F0D58C]">{L("活动规则", "Rules")}</h2>
      {c ? <p className="mt-1 text-[12px] text-[#a89bbf]">{c.name} · {c.startsAt ? date(c.startsAt) : L("即日起", "From now")} – {c.endsAt ? date(c.endsAt) : L("另行通知", "until further notice")} · {L("概率版本", "Odds version")} {c.oddsVersion}</p> : null}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[320px] text-left text-[12.5px]">
          <thead className="text-[#a89bbf]"><tr><th className="py-1.5">{L("奖品", "Prize")}</th><th>{L("概率", "Odds")}</th><th>{L("份数", "Shares")}</th></tr></thead>
          <tbody>
            {[...info.prizes].sort((a, b) => a.cell - b.cell).map((p) => (
              <tr key={p.id} className="border-t border-white/10">
                <td className="py-1.5 font-bold text-[#f1e9ff]">{currentLang() === "en" ? p.nameEn || p.name : p.name}{p.kind === "coupon" ? L(`（${p.couponDays} 天内有效）`, ` (valid ${p.couponDays} days)`) : ""}</td>
                <td>{p.oddsPct}%</td>
                <td>{p.kind === "none" ? "—" : quota(p)}{p.exhausted ? L("（已抽完）", " (gone)") : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="mt-4 list-disc space-y-1.5 pl-5">
        <li>{L(`一次付款（${kinds}）实付超过 ¥${r.minPaidYuan}（券后，不含手续费）可以抽奖 1 次；开卡、卡充值不算。付款确认后马上能抽，${r.chanceDays} 天内有效。`, `A payment for ${kinds} of more than ¥${r.minPaidYuan} (after coupons, fees excluded) comes with 1 spin; card opening and top-ups do not count. You can spin as soon as the payment is confirmed; the spin is valid for ${r.chanceDays} days.`)}</li>
        <li>{L(`同一邮箱、设备或网络每天最多抽 ${r.dailyDraws} 次，超过的明天再抽。合作伙伴、推广员、批发商本人的订单不能抽奖；合作分站上的订单暂不参加。`, `At most ${r.dailyDraws} spins a day per email, device or network. Orders by partners, referrers and wholesalers themselves do not qualify; orders on partner sites are not included for now.`)}</li>
        <li>{L("结果由服务器随机决定。奖品在订单全部交付后生效：购物券绑定你的邮箱、只能用一次、只能用于单件购买（购物车暂不能用券）。", "The server decides at random. Prizes take effect once the order is delivered: coupons are tied to your email, single-use, and work on single-item purchases only (not in the cart).")}</li>
        <li>{L(`现金奖在「我的奖品」填写支付宝（账号 + 实名）或 USDT 收款地址（BSC 网络，0x 开头）并用邮箱验证码确认后领取，${r.claimDays} 天内有效，到期前 3 天提醒一次；订单交付 ${r.coolingDays} 天后进入每周打款。¥${r.approvalMinYuan} 及以上的现金需要人工确认。也可以换成约 ${r.swapRatio} 倍的无门槛购物券。`, `Claim cash under My prizes with an Alipay account (plus real name) or a USDT address on BSC (0x…), confirmed by an email code, within ${r.claimDays} days (one reminder 3 days before). It is paid in the weekly payout ${r.coolingDays} days after delivery. Cash of ¥${r.approvalMinYuan} or more is reviewed by staff first. You can swap cash for a coupon worth about ${r.swapRatio}× with no minimum spend.`)}</li>
        <li>{L(`份数和预算（现金每天 ¥${r.cashBudgetDayYuan}、每月 ¥${r.cashBudgetMonthYuan}；购物券每月 ¥${r.couponBudgetMonthYuan}）用完后该格显示「已抽完」，抽中会落到「谢谢参与」。同一人（邮箱、设备、网络或收款账号相同）${r.personCashDays} 天内只能中一次现金、合计不超过 ¥${r.personCashMaxYuan}（大奖除外）。`, `When a prize's shares or the budget (cash ¥${r.cashBudgetDayYuan} a day and ¥${r.cashBudgetMonthYuan} a month; coupons ¥${r.couponBudgetMonthYuan} a month) run out, the cell shows "Gone" and a hit lands on "Better luck next time". One person (same email, device, network or payout account) wins cash at most once every ${r.personCashDays} days, up to ¥${r.personCashMaxYuan} (grand prize excepted).`)}</li>
        <li>{L("订单退款时：没抽的机会作废（部分退款后剩余实付仍超过门槛的保留）；没生效或没用的奖品作废；已用的券或已打的现金从退款里扣回，扣回前不能再抽奖。", "If the order is refunded: an unused spin is cancelled (kept if what remains still qualifies); prizes not yet used are cancelled; a used coupon or paid cash is taken out of the refund, and you cannot spin again until it is settled.")}</li>
        <li>{L(`最高奖不超过 ¥${r.maxPrizeYuan.toLocaleString()}。活动进行中不改奖品和概率。主办方：${siteName()}，有疑问请联系在线客服。`, `The top prize never exceeds ¥${r.maxPrizeYuan.toLocaleString()}. Prizes and odds do not change while a campaign runs. Organiser: ${siteName()}; for questions, contact support.`)}</li>
      </ul>
      {c && (currentLang() === "en" ? c.noteEn || c.note : c.note) ? <p className="mt-3 whitespace-pre-wrap text-[12.5px] text-[#c7b9de]">{currentLang() === "en" ? c.noteEn || c.note : c.note}</p> : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// One prize: status, coupon code, claim cash, swap
// ---------------------------------------------------------------------------
function RewardCard({ rw, identity, onChanged }: { rw: Reward; identity: Identity; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<"alipay" | "usdt_evm">("alipay");
  const [account, setAccount] = useState("");
  const [label, setLabel] = useState("");
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const name = currentLang() === "en" ? rw.nameEn || rw.name : rw.name;
  const run = async (fn: () => Promise<{ ok: boolean; reason: string }>, done: string) => {
    if (busy) return;
    setBusy(true); setMsg("");
    try { const r = await fn(); setMsg(r.ok ? done : reasonText(r.reason)); if (r.ok) onChanged(); } catch { setMsg(reasonText("")); } finally { setBusy(false); }
  };
  return (
    <div className="rounded-[18px] border border-[#C9A24D]/35 bg-[#1a0d2b]/80 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[15px] font-black text-[#F0D58C]">{name}{rw.swappedFromFen ? L(`（由现金 ${yuan(rw.swappedFromFen)} 换来）`, ` (from ${yuan(rw.swappedFromFen)} cash)`) : ""}</p>
          <p className="mt-0.5 text-[12px] text-[#b9a8d6]">{currentLang() === "en" ? rw.statusTextEn : rw.statusText}{rw.needsApproval ? L(" · 等待人工确认", " · being reviewed") : ""}</p>
        </div>
        <span className="flex-none rounded-full border border-[#C9A24D] px-2.5 py-0.5 text-[11px] font-black text-[#F0D58C]">{rw.kind === "cash" ? L("现金", "Cash") : L("购物券", "Coupon")}</span>
      </div>
      {rw.couponCode ? (
        <p className="mt-3 rounded-[12px] bg-black/40 px-3 py-2 font-mono text-[14px] tracking-wider text-[#F0D58C]">
          {rw.couponCode}
          <span className="ml-2 font-sans text-[11px] tracking-normal text-[#b9a8d6]">{rw.status === "available" ? L(`单件购买可用，${date(rw.couponValidTo)} 前有效`, `Single-item purchases, valid until ${date(rw.couponValidTo)}`) : L("订单交付后可用", "Usable after delivery")}</span>
        </p>
      ) : null}
      {rw.kind === "cash" && rw.status === "claimable" ? (
        <div className="mt-3 space-y-2">
          <p className="text-[12px] text-[#c7b9de]">{L(`${date(rw.claimDeadline)} 前领取，过期作废。`, `Claim before ${date(rw.claimDeadline)} or it expires.`)}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setOpen(!open)} className="rounded-full bg-gradient-to-b from-[#F0D58C] to-[#C9A24D] px-4 py-2 text-[13px] font-black text-[#1a0d2b]">{L("领取现金", "Claim cash")}</button>
            <button type="button" disabled={busy} onClick={() => void run(() => api.lotterySwapToCoupon({ ...identity, rewardId: rw.id }), L("已换成购物券。", "Swapped for a coupon."))} className="rounded-full border border-[#C9A24D] px-4 py-2 text-[13px] font-black text-[#F0D58C]">{L(`换成 ${yuan(rw.swapValueFen)} 购物券`, `Swap for a ${yuan(rw.swapValueFen)} coupon`)}</button>
          </div>
          {open ? (
            <div className="space-y-2 rounded-[14px] bg-black/30 p-3">
              <div className="flex gap-2">
                {(["alipay", "usdt_evm"] as const).map((k) => <button key={k} type="button" onClick={() => setKind(k)} className={`rounded-full px-3 py-1.5 text-[12px] font-black ${kind === k ? "bg-[#C9A24D] text-[#1a0d2b]" : "border border-[#C9A24D]/60 text-[#F0D58C]"}`}>{k === "alipay" ? L("支付宝", "Alipay") : "USDT (BSC)"}</button>)}
              </div>
              <input value={account} onChange={(e) => setAccount(e.target.value)} placeholder={kind === "alipay" ? L("支付宝账号（手机号或邮箱）", "Alipay account (phone or email)") : L("USDT 收款地址（BSC 网络，0x 开头）", "USDT address on BSC (starts with 0x)")} className="w-full rounded-[10px] border border-white/15 bg-black/40 px-3 py-2 text-[13px] text-white" />
              {kind === "alipay" ? <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={L("实名（收款人姓名）", "Real name of the account holder")} className="w-full rounded-[10px] border border-white/15 bg-black/40 px-3 py-2 text-[13px] text-white" /> : null}
              <div className="flex gap-2">
                <input value={code} onChange={(e) => setCode(e.target.value)} placeholder={L("邮箱验证码", "Email code")} inputMode="numeric" className="min-w-0 flex-1 rounded-[10px] border border-white/15 bg-black/40 px-3 py-2 text-[13px] text-white" />
                <button type="button" disabled={busy} onClick={() => void run(() => api.lotterySendClaimCode({ ...identity, rewardId: rw.id, lang: currentLang() }), L("验证码已发到中奖邮箱。", "A code was sent to the winning email."))} className="flex-none rounded-full border border-[#C9A24D] px-3 py-2 text-[12px] font-black text-[#F0D58C]">{L("发验证码", "Send code")}</button>
              </div>
              <button type="button" disabled={busy || !account.trim() || !code.trim()} onClick={() => void run(() => api.lotteryClaimCash({ ...identity, rewardId: rw.id, code: code.trim(), kind, account: account.trim(), label: label.trim() }), L("已领取：收款账号 24 小时后生效，冷静期后每周打款，打款后发邮件通知。", "Claimed: the payout account takes effect in 24 hours; you are paid in the weekly payout after the cooling-off and get an email."))} className="w-full rounded-full bg-gradient-to-b from-[#F0D58C] to-[#C9A24D] py-2.5 text-[13px] font-black text-[#1a0d2b] disabled:opacity-40">{L("确认领取", "Confirm")}</button>
            </div>
          ) : null}
        </div>
      ) : null}
      {msg ? <p role="status" className="mt-2 text-[12.5px] font-bold text-[#F0D58C]">{msg}</p> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The page #/lottery and #/lottery/<token>
// ---------------------------------------------------------------------------
function LotteryShell({ bg, lang, onLang, children }: { bg: CSSProperties; lang: Lang; onLang: (l: Lang) => void; children: ReactNode }) {
  return (
    <div className="min-h-screen text-white" style={bg}>
      <div className="mx-auto w-full max-w-[1120px] px-4 py-6">
        <div className="flex items-center justify-between">
          <a href="#/" className="text-[18px] font-black tracking-wider text-[#F0D58C]">{siteName()}</a>
          <button type="button" onClick={() => onLang(lang === "en" ? "zh" : "en")} className="rounded-full border border-[#C9A24D]/60 px-3 py-1 text-[12px] font-bold text-[#F0D58C]">{lang === "en" ? "中文" : "EN"}</button>
        </div>
        {children}
      </div>
    </div>
  );
}
export function lotteryRoute(): { token: string } | null {
  const m = window.location.hash.match(/^#\/lottery(?:\/([^?]+))?/);
  return m ? { token: m[1] ? decodeURIComponent(m[1]) : "" } : null;
}
export function LotteryPage({ token }: { token: string }) {
  const [lang, setLangState] = useState<Lang>(detectLang);
  setCurrentLang(lang);
  const [info, setInfo] = useState<Info | null | undefined>(undefined);
  const [identity, setIdentity] = useState<Identity | null>(() => (token ? { token } : readCred()));
  const [mine, setMine] = useState<Mine | null>(null);
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [msg, setMsg] = useState("");
  const [rotation, setRotation] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState<string>("");
  useEffect(() => { void lotteryInfo().then(setInfo); }, []);
  const load = (id: Identity | null, fresh = true) => {
    if (!id) return;
    void mineOnce(id, fresh).then((m) => {
      if (m?.ok) { setMine(m); setMsg(""); } else { setMine(null); setMsg(reasonText(m?.reason ?? "")); if (!token) setIdentity(null); }
    });
  };
  useEffect(() => { load(identity, false); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const colors = info?.colors ?? {};
  const bg: CSSProperties = { background: `linear-gradient(180deg, ${colors.bg_from || "#3a1d5c"} 0%, ${colors.bg_mid || "#1a0d2b"} 45%, ${colors.bg_to || "#0b0612"} 100%)` };
  const available = useMemo(() => (mine?.chances ?? []).filter((c) => c.status === "available"), [mine]);
  const spin = async () => {
    const ch = available[0];
    if (!ch || !identity || spinning || !info) return;
    setSpinning(true); setResult(""); setMsg("");
    try {
      const r = await api.lotteryDraw({ ...identity, chanceId: ch.id, deviceCode: deviceCode() });
      if (!r.ok) { setMsg(reasonText(r.reason)); setSpinning(false); return; }
      const target = 360 * 6 + (360 - r.cell * 45);
      setRotation((cur) => cur - (cur % 360) + target);
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      window.setTimeout(() => {
        setSpinning(false);
        const name = r.prize ? (currentLang() === "en" ? r.prize.nameEn || r.prize.name : r.prize.name) : "";
        setResult(r.outcome === "won" ? L(`恭喜抽中「${name}」！`, `You won "${name}"!`) : r.outcome === "downgraded" ? L("这一格已抽完，谢谢参与。", "That prize is gone. Better luck next time.") : L("谢谢参与，下次好运！", "Better luck next time!"));
        load(identity);
      }, reduce ? 0 : 4100);
    } catch { setMsg(reasonText("")); setSpinning(false); }
  };
  const login = async () => {
    if (!email.trim() || !pw) return;
    const id = { email: email.trim(), lookupPassword: pw };
    const m = await mineOnce(id, true);
    if (m?.ok) { saveCred(id); setIdentity(id); setMine(m); setMsg(""); } else setMsg(reasonText(m?.reason ?? ""));
  };
  const shell = (children: ReactNode) => <LotteryShell bg={bg} lang={lang} onLang={(l) => { setLangState(l); saveLang(l); }}>{children}</LotteryShell>;
  if (info === undefined) return shell(<p className="mt-20 text-center text-[#c7b9de]">{L("加载中…", "Loading…")}</p>);
  if (!info || !info.enabled) return shell(<p className="mt-20 text-center text-[16px] font-bold text-[#F0D58C]">{L("抽奖活动还没开放。", "The lucky draw is not open yet.")}</p>);
  const title = info.campaign ? (lang === "en" ? info.campaign.titleEn || info.campaign.title : info.campaign.title) : L("抽奖转盘", "Lucky draw");
  return (
    shell(<>
      <h1 className="mt-6 text-center text-[26px] font-black text-[#F0D58C] lg:text-left">{title}</h1>
      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div>
          {info.prizes.length ? <Wheel prizes={info.prizes} colors={colors} rotation={rotation} spinning={spinning} /> : <p className="text-center text-[#c7b9de]">{L("现在没有进行中的抽奖活动。", "There is no lucky draw running right now.")}</p>}
          <div className="mt-5 text-center">
            {identity && mine ? (
              <>
                <button type="button" disabled={!available.length || spinning || !info.prizes.length} onClick={() => void spin()} className="rounded-full bg-gradient-to-b from-[#F0D58C] to-[#C9A24D] px-10 py-3.5 text-[17px] font-black text-[#1a0d2b] shadow-[0_6px_0_#7a5c1a] disabled:opacity-40">{spinning ? L("转动中…", "Spinning…") : available.length ? L(`抽奖（剩 ${available.length} 次）`, `Spin (${available.length} left)`) : L("没有可用的抽奖机会", "No spins left")}</button>
                {result ? <p role="status" className="mt-4 text-[18px] font-black text-[#F0D58C]">{result}</p> : null}
              </>
            ) : null}
            {msg ? <p role="status" className="mt-3 text-[13px] font-bold text-[#f3b0b0]">{msg}</p> : null}
          </div>
        </div>
        <div className="space-y-5">
          {!identity || !mine ? (
            <div className="rounded-[22px] border border-[#C9A24D]/30 bg-black/30 p-5">
              <p className="text-[15px] font-black text-[#F0D58C]">{L("用下单邮箱和查单密码进入", "Enter with your order email and lookup password")}</p>
              <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder={L("邮箱", "Email")} className="mt-3 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[14px] text-white" />
              <input value={pw} onChange={(e) => setPw(e.target.value)} type="password" placeholder={L("查单密码", "Lookup password")} className="mt-2 w-full rounded-[12px] border border-white/15 bg-black/40 px-3 py-2.5 text-[14px] text-white" />
              <button type="button" onClick={() => void login()} className="mt-3 w-full rounded-full bg-gradient-to-b from-[#F0D58C] to-[#C9A24D] py-3 text-[14px] font-black text-[#1a0d2b]">{L("进入", "Continue")}</button>
            </div>
          ) : (
            <div className="space-y-3">
              <h2 className="text-[16px] font-black text-[#F0D58C]">{L("我的奖品", "My prizes")} <span className="text-[12px] font-normal text-[#b9a8d6]">{mine.email}</span></h2>
              {mine.rewards.length === 0 ? <p className="text-[13px] text-[#c7b9de]">{L("还没有奖品。", "No prizes yet.")}</p> : mine.rewards.map((rw) => <RewardCard key={rw.id} rw={rw} identity={identity} onChanged={() => load(identity)} />)}
            </div>
          )}
          <Rules info={info} />
        </div>
      </div>
    </>)
  );
}

// ---------------------------------------------------------------------------
// 我的订单: the hint on top and the tag on each order
// ---------------------------------------------------------------------------
function useMine(email: string, lookupPassword: string, orderId?: string): Mine | null {
  const [mine, setMine] = useState<Mine | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { void lotteryInfo().then((i) => setOpen(!!i?.enabled)); }, []);
  useEffect(() => {
    if (!open || !email || !lookupPassword) { setMine(null); return; }
    let live = true;
    void mineOnce({ email, lookupPassword, orderId }).then((m) => { if (live) setMine(m?.ok ? m : null); });
    return () => { live = false; };
  }, [open, email, lookupPassword, orderId]);
  return mine;
}
const goLottery = (email: string, lookupPassword: string) => { saveCred({ email, lookupPassword }); window.location.hash = "#/lottery"; };
export function LotteryOrdersHint({ email, lookupPassword, orderId }: { email: string; lookupPassword: string; orderId?: string }) {
  const mine = useMine(email, lookupPassword, orderId);
  if (!mine) return null;
  const n = mine.chances.filter((c) => c.status === "available").length;
  const waiting = mine.rewards.filter((r) => ["available", "claimable", "pending", "awaiting_approval", "awaiting_payout"].includes(r.status)).length;
  if (!n && !waiting) return null;
  return (
    <button type="button" onClick={() => goLottery(email, lookupPassword)} className="mt-4 flex w-full items-center justify-between gap-3 rounded-[18px] border-2 border-[#C9A24D] bg-gradient-to-r from-[#3a1d5c] to-[#1a0d2b] px-4 py-3 text-left text-white">
      <span className="text-[13.5px] font-black text-[#F0D58C]">{n ? L(`你有 ${n} 次抽奖机会`, `You have ${n} spin${n > 1 ? "s" : ""}`) : L(`你有 ${waiting} 个奖品`, `You have ${waiting} prize${waiting > 1 ? "s" : ""}`)}</span>
      <span className="text-[12.5px] font-bold text-[#e9dcff]">{n ? L("去抽奖 →", "Spin now →") : L("我的奖品 →", "My prizes →")}</span>
    </button>
  );
}
export function LotteryOrderTag({ orderId, email, lookupPassword }: { orderId: string; email: string; lookupPassword: string }) {
  const mine = useMine(email, lookupPassword);
  const ch = mine?.chances.find((c) => c.refs.includes(orderId));
  if (!ch) return null;
  const rw = ch.rewardId ? mine?.rewards.find((r) => r.id === ch.rewardId) : null;
  const text = ch.status === "available" ? L("可抽奖", "Spin available") : ch.status === "drawn" ? (rw ? L(`已抽中 ${rw.name}`, `Won ${rw.nameEn || rw.name}`) : L("已抽奖", "Spun")) : ch.status === "expired" ? L("抽奖已过期", "Spin expired") : L("抽奖已作废", "Spin cancelled");
  return (
    <button type="button" onClick={() => goLottery(email, lookupPassword)} className="mt-2 inline-flex rounded-full border-[1.5px] border-[#C9A24D] bg-[#1a0d2b] px-2.5 py-1 text-[11px] font-black text-[#F0D58C]">{text}</button>
  );
}
