// 推广员（L6，2026-10-27，docs/refactor/phase5-referral.md）：前台的三样东西。
//   1. 点击凭证：主站 /r/<5 位编号>（或 #/r/…、?r=…）记一次点击，浏览器只留最后一次点击
//      （推广员和合作伙伴之间也是：点了合作链接就忘掉推广员的，反过来也一样）；下单时带上 promoterToken。
//   2. 注册页 #/promoter/join：公开比例和规则，邮箱验证码 + 密码 + 同意（18 岁、推广员协议、服务条款、隐私政策）。
//   3. 推广员页面 #/promoter：专属链接、数字、订单（只显示打码单号、金额、状态、提成）、打款记录、收款账号（24 小时生效）。
// 推广员开关 referral_enabled 关着时：不记点击、页脚没有入口，这两个页面只说「还没开放」。
import { useEffect, useState, type ReactNode } from "react";
import { api, PARTNER_SESSION } from "./api";
import { authLogin, authLogout, authMe, authReasonText, authStepUp, type AuthSetup } from "./auth";
import { detectLang, saveLang, type Lang } from "./i18n";
import { LEGAL_VERSION } from "./Legal";
import { SetupFlow } from "./PartnerLogin";
import { QrImage } from "./Share"; // 商品分享: the promoter link as a QR code (only while share_enabled is on)
import { siteName } from "./brand";

type PublicInfo = { enabled: boolean; rates: { card_code: number; gpt: number; open_card: number; recharge: number }; rules: { coolingDays: number; attributionDays: number; payoutMinYuan: number; weeklyCapYuan: number }; turnstileSiteKey: string };

let infoPromise: Promise<PublicInfo | null> | null = null;
/** The public rates and rules (asked once per page load). */
export function referralInfo(): Promise<PublicInfo | null> {
  if (!infoPromise) infoPromise = api.referralPublicInfo({}).then((r) => (r?.ok ? r : null)).catch(() => null);
  return infoPromise;
}
export async function referralOpen(): Promise<boolean> {
  return !!(await referralInfo())?.enabled;
}

// ---------------------------------------------------------------------------
// 1. click capture
// ---------------------------------------------------------------------------
const PROMOTER_KEY = "sa-promoter-attribution";
const AGENT_KEY = "sa-agent-attribution";
const PROMOTER_CODE = /^(?=.*[A-Za-z])[A-Za-z0-9]{5}$/;

/** The /r/<5 位编号> the visitor came in on (path, #/r/… or ?r=…); agent codes are 3 digits and never match. */
export function linkPromoterCode(): string {
  try {
    const p = window.location.pathname.match(/\/r\/([A-Za-z0-9]{5})(?:[/?#]|$)/)?.[1] ?? "";
    const h = window.location.hash.match(/^#\/r\/([A-Za-z0-9]{5})(?:[/?]|$)/)?.[1] ?? "";
    const q = new URLSearchParams(window.location.search).get("r") ?? "";
    const code = p || h || q;
    return PROMOTER_CODE.test(code) ? code.toUpperCase() : "";
  } catch { return ""; }
}
/** What the next order carries: the latest promoter click, if still inside its window. */
export function promoterAttribution(): { promoterToken?: string } {
  try {
    const raw = localStorage.getItem(PROMOTER_KEY);
    if (!raw) return {};
    const j = JSON.parse(raw) as { token?: string; expiresAt?: number | null };
    if (!j.token || (j.expiresAt != null && Date.now() > j.expiresAt)) return {};
    return { promoterToken: j.token };
  } catch { return {}; }
}
/** An agent link was clicked after the promoter's: the last click wins. */
export function forgetPromoterAttribution(): void {
  try { localStorage.removeItem(PROMOTER_KEY); } catch { /* storage blocked */ }
}
/** Arriving on /r/<5 位编号>: record the click once and keep the token (only on the main site; the server checks again). */
export async function capturePromoterClick(deviceCode: string): Promise<boolean> {
  const code = linkPromoterCode();
  if (!code) return false;
  try {
    const raw = localStorage.getItem(PROMOTER_KEY);
    if (raw) {
      const j = JSON.parse(raw) as { code?: string; at?: number };
      if (j.code === code && j.at && Date.now() - j.at < 30 * 60_000) return true; // a reload, not a new click
    }
  } catch { /* re-record below */ }
  try {
    const r = await api.recordPromoterClick({ code, deviceCode });
    if (!r.ok || !r.token) return false;
    localStorage.setItem(PROMOTER_KEY, JSON.stringify({ code: r.code, token: r.token, expiresAt: r.expiresAt, at: Date.now() }));
    localStorage.removeItem(AGENT_KEY); // last click wins between promoters and agents
    if (window.location.hash.startsWith("#/r/")) window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    return true;
  } catch { return false; }
}

// ---------------------------------------------------------------------------
// small parts
// ---------------------------------------------------------------------------
const yuan = (fen: number) => `¥${(Math.round(fen) / 100).toFixed(2)}`;
const day = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }) : "");
function useLang(): [Lang, (l: Lang) => void, (zh: string, en: string) => string] {
  const [lang, setLang] = useState<Lang>(detectLang);
  return [lang, (l) => { setLang(l); saveLang(l); }, (zh, en) => (lang === "en" ? en : zh)];
}
function LangSwitch({ lang, onLang }: { lang: Lang; onLang: (l: Lang) => void }) {
  return <button type="button" onClick={() => onLang(lang === "en" ? "zh" : "en")} className="adm-btn-ghost jelly-press text-[12px]">{lang === "en" ? "中文" : "EN"}</button>;
}
function reasonText(reason: string, L: (zh: string, en: string) => string): string {
  const code = reason.split(":")[0]?.trim() ?? "";
  if (code === "too_frequent") return L("操作频繁，请稍后再试。", "Too many attempts. Please try again later.");
  if (code === "bad_code") return L("验证码不对或已过期，请重新获取。", "The code is wrong or expired. Please get a new one.");
  if (code === "consent_required") return L("请先勾选：已年满 18 周岁并同意协议。", "Please confirm you are 18+ and accept the agreements.");
  if (code === "turnstile_failed" || code === "turnstile_not_configured") return L("人机验证没通过，请再试一次。", "The human check failed. Please try again.");
  if (code === "not_enabled") return L("推广员功能还没开放。", "The referral program is not open yet.");
  if (code === "bad_account" || code === "name_required") return reason.split(":").slice(1).join(":").trim() || reason;
  return authReasonText(reason);
}

// Turnstile (invisible), the same way the checkout does it
type TurnstileApi = { render: (el: HTMLElement, o: Record<string, unknown>) => string; execute: (id?: string) => void; remove: (id?: string) => void };
const turnstile = () => (window as unknown as { turnstile?: TurnstileApi }).turnstile ?? null;
function loadTurnstile(): Promise<boolean> {
  if (turnstile()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => resolve(!!turnstile());
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
}
async function turnstileToken(siteKey: string): Promise<string> {
  if (!siteKey) return "";
  if (!(await loadTurnstile())) return "";
  const t = turnstile();
  if (!t) return "";
  const el = document.createElement("div");
  el.setAttribute("aria-hidden", "true");
  document.body.appendChild(el);
  return new Promise<string>((resolve) => {
    const done = (v: string) => { try { t.remove(id); } catch { /* gone */ } el.remove(); resolve(v); };
    const timer = window.setTimeout(() => done(""), 30_000);
    const id = t.render(el, { sitekey: siteKey, size: "invisible", execution: "execute", appearance: "interaction-only", callback: (tok: string) => { window.clearTimeout(timer); done(tok); }, "error-callback": () => { window.clearTimeout(timer); done(""); } });
    t.execute(id);
  });
}
function deviceCode(): string {
  try {
    let c = localStorage.getItem("sa-device-code") ?? "";
    if (!c) { c = `dev-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`; localStorage.setItem("sa-device-code", c); }
    return c;
  } catch { return ""; }
}

function Shell({ children, lang, onLang }: { children: ReactNode; lang: Lang; onLang: (l: Lang) => void }) {
  return (
    <div className="adm adm-login min-h-screen">
      <div className="mx-auto flex min-h-screen w-full max-w-[560px] flex-col px-5 py-10">
        <div className="flex items-center justify-between">
          <a href="#/" className="adm-brand">{siteName()}</a>
          <LangSwitch lang={lang} onLang={onLang} />
        </div>
        {children}
      </div>
    </div>
  );
}
function RatesCard({ info, L }: { info: PublicInfo; L: (zh: string, en: string) => string }) {
  const rows: [string, string, number][] = [["卡密", "Codes", info.rates.card_code], ["GPT 代充", "GPT top-ups", info.rates.gpt], ["开卡", "Card opening", info.rates.open_card], ["充值", "Card top-ups", info.rates.recharge]];
  const r = info.rules;
  return (
    <div className="adm-card mt-5 p-5">
      <p className="adm-eyebrow">{L("提成比例（公开）", "Commission rates (public)")}</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {rows.map(([zh, en, pct]) => (
          <div key={zh} className="rounded-[12px] border border-white/10 px-3 py-2">
            <p className="text-[12px] text-[#a1a1a6]">{L(zh, en)}</p>
            <p className="font-display text-[20px] font-black">{pct}%</p>
          </div>
        ))}
      </div>
      <ul className="mt-4 space-y-1.5 text-[12.5px] leading-relaxed text-[#c7c7cc]">
        <li>{L(`按顾客实付金额算；顾客点你的链接后 ${r.attributionDays} 天内在主站付款才算，点过多个链接算最后一次。`, `Paid on what the customer actually paid; only orders paid on the main site within ${r.attributionDays} days of clicking your link count, and the last click wins.`)}</li>
        <li>{L(`订单交付后再过 ${r.coolingDays} 天变成可结算；满 ¥${r.payoutMinYuan} 每周打款一次，每人每周最多 ¥${r.weeklyCapYuan.toLocaleString()}，超出的顺延。`, `Payable ${r.coolingDays} days after delivery; paid weekly once you reach ¥${r.payoutMinYuan}, up to ¥${r.weeklyCapYuan.toLocaleString()} a week (the rest rolls over).`)}</li>
        <li>{L("合作分站上的订单归合作伙伴；自己买、高风险和退款的订单没有提成。", "Orders on partner sites belong to the partner; your own, high-risk and refunded orders earn nothing.")}</li>
        <li>{L("每台设备、每个网络只能注册一次；合作伙伴不能同时当推广员。", "One sign-up per device and network; partners cannot also be referrers.")}</li>
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. sign-up page #/promoter/join
// ---------------------------------------------------------------------------
export function PromoterJoinPage() {
  const [lang, setLang, L] = useLang();
  const [info, setInfo] = useState<PublicInfo | null | undefined>(undefined);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [name, setName] = useState("");
  const [agree, setAgree] = useState(false);
  const [sentAt, setSentAt] = useState(0);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState<{ setup: Exclude<AuthSetup, "">; url: string } | null>(null);
  const [done, setDone] = useState("");
  useEffect(() => { void referralInfo().then(setInfo); }, []);

  const sendCode = async () => {
    if (busy || !info) return;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) { setMsg(L("请填正确的邮箱。", "Please enter a valid email.")); return; }
    setBusy(true); setMsg("");
    try {
      const token = await turnstileToken(info.turnstileSiteKey);
      const r = await api.referralSendSignupCode({ email: email.trim(), deviceCode: deviceCode(), turnstileToken: token || undefined, lang });
      if (r.ok) { setSentAt(Date.now()); setMsg(L("验证码已发到你的邮箱，10 分钟内有效。", "We emailed you a code. It is valid for 10 minutes.")); }
      else setMsg(reasonText(r.reason, L));
    } finally { setBusy(false); }
  };
  const submit = async () => {
    if (busy) return;
    if (pw.length < 10) { setMsg(L("密码至少 10 位。", "The password needs at least 10 characters.")); return; }
    if (pw !== pw2) { setMsg(L("两次输入的密码不一样。", "The two passwords do not match.")); return; }
    if (!agree) { setMsg(L("请先勾选：已年满 18 周岁并同意协议。", "Please confirm you are 18+ and accept the agreements.")); return; }
    setBusy(true); setMsg("");
    try {
      const r = await api.referralSignup({ email: email.trim(), code: code.trim(), password: pw, name: name.trim(), deviceCode: deviceCode(), lang, consent: { adult: true, agreed: true, versions: { referral: LEGAL_VERSION, terms: LEGAL_VERSION, privacy: LEGAL_VERSION } } });
      if (!r.ok) { setMsg(reasonText(r.reason, L)); return; }
      setDone(r.code);
      // log straight in; the first login binds the authenticator
      const login = await authLogin({ identity: "promoter", login: email.trim(), password: pw });
      if (login.setup === "totp" || login.setup === "password") setSetup({ setup: login.setup, url: login.setupTotp?.otpauthUrl ?? "" });
      else if (login.ok) window.location.hash = "#/promoter";
    } finally { setBusy(false); }
  };

  const legalLink = (doc: string, zh: string, en: string) => <a href={`#/legal/${doc}`} target="_blank" rel="noopener" className="underline">{L(`《${zh}》`, en)}</a>;
  return (
    <Shell lang={lang} onLang={setLang}>
      <h1 className="font-display mt-6 text-[30px] font-black leading-tight">{L("成为推广员", "Become a referrer")}</h1>
      <p className="mt-2 text-[13px] leading-relaxed text-[#aeaeb2]">{L("分享你的专属链接，朋友在主站买东西，你拿提成。不用审核，不收任何费用。", "Share your own link; when friends buy on the main site, you earn a commission. No review, no fees.")}</p>
      {info === undefined ? <p className="mt-6 text-[12.5px] text-[#a1a1a6]">{L("正在加载…", "Loading…")}</p> : null}
      {info === null || (info && !info.enabled) ? <div className="adm-card mt-6 p-5 text-[13px]">{L("推广员功能还没开放，敬请期待。", "The referral program is not open yet.")} <a href="#/" className="underline">{L("回到商城", "Back to the shop")}</a></div> : null}
      {info?.enabled ? <RatesCard info={info} L={L} /> : null}
      {info?.enabled && setup ? <SetupFlow setup={setup.setup} otpauthUrl={setup.url} onDone={() => { window.location.hash = "#/promoter"; }} /> : null}
      {info?.enabled && !setup ? (
        <form className="adm-card mt-5 p-5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          {done ? <p className="adm-alert mb-3">{L(`开通成功，你的推广编号是 ${done}。`, `Done! Your referral code is ${done}.`)}</p> : null}
          <label className="block">
            <span className="adm-label">{L("邮箱", "Email")}</span>
            <div className="mt-1.5 flex gap-2">
              <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoComplete="email" className="adm-input w-full" placeholder="you@example.com" />
              <button type="button" onClick={() => void sendCode()} disabled={busy || Date.now() - sentAt < 60_000} className="adm-btn-ghost jelly-press flex-none">{sentAt ? L("重新发送", "Resend") : L("发验证码", "Send code")}</button>
            </div>
          </label>
          <label className="mt-3 block">
            <span className="adm-label">{L("邮箱验证码", "Email code")}</span>
            <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" className="adm-input adm-input-code mt-1.5 w-full" placeholder="000000" />
          </label>
          <label className="mt-3 block">
            <span className="adm-label">{L("称呼（可不填）", "Name (optional)")}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className="adm-input mt-1.5 w-full" />
          </label>
          <label className="mt-3 block">
            <span className="adm-label">{L("登录密码（至少 10 位）", "Password (10+ characters)")}</span>
            <input value={pw} onChange={(e) => setPw(e.target.value)} type="password" autoComplete="new-password" className="adm-input mt-1.5 w-full" />
          </label>
          <label className="mt-3 block">
            <span className="adm-label">{L("再输一次", "Repeat it")}</span>
            <input value={pw2} onChange={(e) => setPw2(e.target.value)} type="password" autoComplete="new-password" className="adm-input mt-1.5 w-full" />
          </label>
          <label className="mt-4 flex items-start gap-2 text-[12.5px] font-semibold leading-relaxed">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5 h-4 w-4 flex-none accent-[#b8860b]" />
            <span>{L("我已年满 18 周岁，已阅读并同意", "I am 18 or older and I have read and agree to the ")}{legalLink("referral", "推广员协议", "Referral Agreement")}{L("", ", ")}{legalLink("terms", "服务条款", "Terms of Service")}{L("", " and ")}{legalLink("privacy", "隐私政策", "Privacy Policy")}{L("。", ".")}</span>
          </label>
          {msg ? <p role="alert" className="adm-alert mt-3">{msg}</p> : null}
          <button type="submit" disabled={busy} className="adm-btn-primary jelly-press mt-4 w-full">{busy ? L("请稍候…", "Please wait…") : L("开通推广员", "Open my referral account")}</button>
          <p className="mt-3 text-center text-[12px] text-[#a1a1a6]">{L("已经注册过？", "Already signed up? ")}<a href="#/partner/promoter" className="underline">{L("去登录", "Sign in")}</a></p>
        </form>
      ) : null}
    </Shell>
  );
}

// ---------------------------------------------------------------------------
// 3. the promoter's page #/promoter
// ---------------------------------------------------------------------------
type MeData = NonNullable<Awaited<ReturnType<typeof api.referralMe>>["me"]>;
export function PromoterPortalPage() {
  const [lang, setLang, L] = useLang();
  const [state, setState] = useState<"loading" | "login" | "setup" | "closed" | "ready">("loading");
  const [setup, setSetup] = useState<Exclude<AuthSetup, "">>("totp");
  const [me, setMe] = useState<MeData | null>(null);
  const [copied, setCopied] = useState("");
  const [shareOn, setShareOn] = useState(false);
  useEffect(() => { void api.getStorefront({}).then((sf) => setShareOn(sf?.settings?.["share_enabled"] === "1")).catch(() => {}); }, []);
  const load = async () => {
    const who = await authMe();
    if (!who.ok || who.identity !== "promoter") { setState("login"); return; }
    if (who.setup) { setSetup(who.setup); setState("setup"); return; }
    const r = await api.referralMe({ promoterKey: PARTNER_SESSION });
    if (r.ok && r.me) { setMe(r.me); setState("ready"); return; }
    setState(r.reason.startsWith("not_enabled") ? "closed" : "login");
  };
  useEffect(() => { void load(); }, []);
  const copy = async (text: string, what: string) => { try { await navigator.clipboard.writeText(text); setCopied(what); window.setTimeout(() => setCopied(""), 1500); } catch { /* no clipboard */ } };

  return (
    <Shell lang={lang} onLang={setLang}>
      <h1 className="font-display mt-6 text-[28px] font-black leading-tight">{L("我的推广", "My referrals")}</h1>
      {state === "loading" ? <p className="mt-6 text-[12.5px] text-[#a1a1a6]">{L("正在加载…", "Loading…")}</p> : null}
      {state === "closed" ? <div className="adm-card mt-6 p-5 text-[13px]">{L("推广员功能暂时关闭。", "The referral program is closed for now.")}</div> : null}
      {state === "login" ? <div className="adm-card mt-6 p-5 text-[13px]">{L("请先登录推广员账号。", "Please sign in to your referral account.")} <a href="#/partner/promoter" className="font-bold underline">{L("去登录", "Sign in")}</a> · <a href="#/promoter/join" className="underline">{L("注册", "Sign up")}</a></div> : null}
      {state === "setup" ? <SetupFlow setup={setup} otpauthUrl="" onDone={() => void load()} /> : null}
      {state === "ready" && me ? (
        <>
          {me.status === "frozen" ? <p role="alert" className="adm-alert mt-4">{L(`账号已停用：${me.frozenReason}。推广链接暂停生效，未打款的提成冻结。`, `Your account is paused: ${me.frozenReason}. Your link does not work and unpaid commission is on hold.`)}</p> : null}
          <div className="adm-card mt-5 p-5">
            <p className="adm-eyebrow">{L(`推广编号 ${me.code}`, `Referral code ${me.code}`)}</p>
            <div className="mt-2 flex items-center gap-2">
              <code className="adm-code flex-1 break-all">{me.link}</code>
              <button type="button" onClick={() => void copy(me.link, "link")} className="adm-btn-ghost jelly-press flex-none">{copied === "link" ? L("已复制", "Copied") : L("复制链接", "Copy link")}</button>
            </div>
            <button type="button" onClick={() => void copy(L(`AI 会员代充、卡密自动发货，我一直在用：${me.link}`, `AI memberships and gift codes, delivered automatically. I use it: ${me.link}`), "text")} className="adm-btn-ghost jelly-press mt-2 w-full">{copied === "text" ? L("已复制", "Copied") : L("一键复制推荐文案", "Copy a ready-made message")}</button>
            {shareOn ? (
              <div className="mt-3 flex items-center gap-3">
                <QrImage text={me.link} size={132} label={L("推广链接二维码", "QR code of your link")} />
                <p className="text-[11.5px] text-[#a1a1a6]">{L("顾客扫码等于点你的链接。可以截图发给朋友；商品页的「分享」按钮也会自动带上你的编号。", "Scanning it is the same as clicking your link. Screenshot it for friends; the Share button on product pages adds your code too.")}</p>
              </div>
            ) : null}
            <p className="mt-2 text-[11.5px] text-[#a1a1a6]">{L(`比例：卡密 ${me.rates.card_code}% · GPT 代充 ${me.rates.gpt}% · 开卡 ${me.rates.open_card}% · 充值 ${me.rates.recharge}%。只在主站有效，${me.rules.attributionDays} 天内最后一次点击为准。`, `Rates: codes ${me.rates.card_code}% · GPT ${me.rates.gpt}% · card opening ${me.rates.open_card}% · top-ups ${me.rates.recharge}%. Main site only; last click within ${me.rules.attributionDays} days.`)}</p>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {([[L("点击", "Clicks"), String(me.clicks)], [L("订单", "Orders"), String(me.orderCount)], [L("待生效", "Pending"), yuan(me.money.pendingFen)], [L("冷静期", "Cooling-off"), yuan(me.money.coolingFen)], [L("可结算", "Payable"), yuan(me.money.settleableFen)], [L("打款中", "Being paid"), yuan(me.money.inPayoutFen)], [L("已打款", "Paid"), yuan(me.money.paidFen)]] as [string, string][]).map(([k, v]) => (
              <div key={k} className="adm-card px-3 py-2.5"><p className="text-[11.5px] text-[#a1a1a6]">{k}</p><p className="font-display text-[18px] font-black">{v}</p></div>
            ))}
          </div>
          <p className="mt-2 text-[11.5px] text-[#a1a1a6]">{L(`待生效 = 已付款未交付；交付后 ${me.rules.coolingDays} 天冷静期；可结算满 ¥${me.rules.payoutMinYuan} 每周打款，每周最多 ¥${me.rules.weeklyCapYuan.toLocaleString()}。`, `Pending = paid, not delivered; then a ${me.rules.coolingDays}-day cooling-off; paid weekly from ¥${me.rules.payoutMinYuan}, up to ¥${me.rules.weeklyCapYuan.toLocaleString()} a week.`)}</p>

          <div className="adm-card mt-4 p-5">
            <p className="adm-eyebrow">{L("推广订单", "Referred orders")}</p>
            {me.orders.length === 0 ? <p className="mt-2 text-[12.5px] text-[#a1a1a6]">{L("还没有订单。把链接发给朋友吧。", "No orders yet. Share your link!")}</p> : (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-left text-[12px]">
                  <thead className="text-[#a1a1a6]"><tr><th className="py-1 pr-2">{L("单号", "Order")}</th><th className="pr-2">{L("类型", "Type")}</th><th className="pr-2">{L("金额", "Amount")}</th><th className="pr-2">{L("提成", "Commission")}</th><th className="pr-2">{L("状态", "Status")}</th><th>{L("日期", "Date")}</th></tr></thead>
                  <tbody>{me.orders.map((o, i) => (
                    <tr key={`${o.ref}-${i}`} className="border-t border-white/10"><td className="py-1 pr-2 font-mono">{o.ref}</td><td className="pr-2">{o.category}</td><td className="pr-2">{o.amountFen ? yuan(o.amountFen) : "—"}</td><td className="pr-2">{o.commissionFen ? yuan(o.commissionFen) : "—"}</td><td className="pr-2">{o.state}{o.note ? <span className="text-[#a1a1a6]">（{o.note}）</span> : null}</td><td>{day(o.createdAt)}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </div>

          <div className="adm-card mt-4 p-5">
            <p className="adm-eyebrow">{L("打款记录", "Payouts")}</p>
            {me.payouts.length === 0 ? <p className="mt-2 text-[12.5px] text-[#a1a1a6]">{L("还没有打款。", "No payouts yet.")}</p> : (
              <ul className="mt-2 space-y-1 text-[12.5px]">{me.payouts.map((p) => <li key={p.weekKey} className="flex justify-between"><span>{p.weekKey}</span><span>{yuan(p.cnyFen)} · {p.status === "paid" ? L(`已打款 ${day(p.paidAt)}`, `paid ${day(p.paidAt)}`) : L("待打款", "to be paid")}</span></li>)}</ul>
            )}
          </div>

          <PayoutAccountCard me={me} L={L} onSaved={() => void load()} />
          <div className="mt-5 flex justify-center gap-4 text-[12.5px] text-[#a1a1a6]">
            <button type="button" onClick={async () => { await authLogout(); window.location.hash = "#/partner/promoter"; }} className="underline">{L("退出登录", "Sign out")}</button>
            <a href="#/" className="underline">{L("回到商城", "Back to the shop")}</a>
          </div>
        </>
      ) : null}
    </Shell>
  );
}

function PayoutAccountCard({ me, L, onSaved }: { me: MeData; L: (zh: string, en: string) => string; onSaved: () => void }) {
  const [kind, setKind] = useState<"alipay" | "usdt_evm">("alipay");
  const [account, setAccount] = useState("");
  const [label, setLabel] = useState("");
  const [totp, setTotp] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const kindName = (k: string) => (k === "alipay" ? L("支付宝", "Alipay") : k === "usdt_evm" ? "USDT BSC / ERC20" : k);
  const save = async () => {
    if (busy) return;
    if (totp.length < 6) { setMsg(L("请输入验证器里的 6 位数字。", "Enter the 6 digits from your authenticator.")); return; }
    setBusy(true); setMsg("");
    try {
      const su = await authStepUp(totp);
      if (!su.ok) { setMsg(reasonText(su.reason, L)); return; }
      const r = await api.referralSetPayoutAccount({ promoterKey: PARTNER_SESSION, kind, account: account.trim(), label: label.trim() });
      if (!r.ok) { setMsg(reasonText(r.reason, L)); return; }
      setAccount(""); setTotp("");
      setMsg(L(`已提交，${new Date(r.effectiveAt).toLocaleString("zh-CN", { hour12: false })} 生效，确认邮件已发出。`, `Saved. It takes effect at ${new Date(r.effectiveAt).toLocaleString()}; we sent you an email.`));
      onSaved();
    } finally { setBusy(false); }
  };
  return (
    <div className="adm-card mt-4 p-5">
      <p className="adm-eyebrow">{L("收款账号", "Payout account")}</p>
      <p className="mt-2 text-[12.5px]">{me.account ? `${kindName(me.account.kind)} · ${me.account.masked}${me.account.label ? ` · ${me.account.label}` : ""}` : L("还没有收款账号，打款前请先填好。", "No payout account yet. Add one before your first payout.")}</p>
      {me.pendingAccount.map((c, i) => <p key={i} className="mt-1 text-[11.5px] text-[#e3c766]">{L(`修改中：${new Date(c.effectiveAt).toLocaleString("zh-CN", { hour12: false })} 生效`, `Change pending: takes effect ${new Date(c.effectiveAt).toLocaleString()}`)}</p>)}
      <div className="mt-3 grid gap-2">
        <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="adm-input w-full">
          <option value="alipay">{L("支付宝", "Alipay")}</option>
          <option value="usdt_evm">USDT BSC / ERC20</option>
        </select>
        <input value={account} onChange={(e) => setAccount(e.target.value)} placeholder={kind === "alipay" ? L("支付宝账号（手机号或邮箱）", "Alipay account (phone or email)") : L("USDT 地址", "USDT address")} className="adm-input w-full" />
        {kind === "alipay" ? <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={L("收款人实名", "Account holder's real name")} className="adm-input w-full" /> : null}
        <input value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder={L("验证器 6 位数字", "Authenticator code")} className="adm-input adm-input-code w-full" />
      </div>
      <p className="mt-2 text-[11.5px] text-[#a1a1a6]">{L("为了安全，修改 24 小时后才生效，期间仍用原来的账号，并会发邮件通知你。", "For safety, a change takes effect after 24 hours (the old account is used until then) and we email you.")}</p>
      {msg ? <p role="alert" className="adm-alert mt-3">{msg}</p> : null}
      <button type="button" onClick={() => void save()} disabled={busy || !account.trim()} className="adm-btn-primary jelly-press mt-3 w-full">{busy ? L("请稍候…", "Please wait…") : L("保存收款账号", "Save payout account")}</button>
    </div>
  );
}
