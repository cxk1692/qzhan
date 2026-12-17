// 合作伙伴的门（#/partner）：合作伙伴和批发商共用一个登录页，账号 + 密码 + 验证码，登录后按身份进各自界面。
// 后端接口由 L3 做（见 auth.ts 顶部的约定）：合作伙伴用邮箱、批发商用申请时的联系方式登录。
// 第一次：用旧密钥当密码登录 → 设新密码 → 绑验证器，走完才进去（SetupFlow，店主的门也用它）。
// 旧的密钥登录（合作密钥 / 批发商 API Key）仍在「合作中心」里，这里留一个入口作为过渡；
// 到了停用日（后台设置 partner_key_login_until，北京时间）入口就不显示，之前显示一行提醒。
import { useEffect, useMemo, useRef, useState } from "react";
import { encodeQr, qrSvgPath } from "./qr";
import { authConfirmTotp, authKeyLoginInfo, authLogin, authMe, authReasonText, authSetPassword, authSetupTotp, loginFieldMeta, SERVER_MISSING, totpSecretFromUrl, type AuthIdentity, type AuthLoginResult, type AuthSetup, type KeyLoginInfo } from "./auth";
import { referralOpen } from "./Referral";
import { siteName } from "./brand";

type PartnerIdentity = Exclude<AuthIdentity, "owner">;
type Stage = { kind: "form" } | { kind: "totp" } | { kind: "setup"; setup: Exclude<AuthSetup, "">; otpauthUrl: string } | { kind: "done" };

const PARTNER_OPEN_KEY = "sa-partner-open";

// 登录成功后回前台的「合作中心」，App.tsx 读这个标记打开对应的那一栏。推广员（L6）去自己的页面 #/promoter。
function enterPortal(identity: PartnerIdentity) {
  if (identity === "promoter") { window.location.hash = "#/promoter"; return; }
  try { window.sessionStorage.setItem(PARTNER_OPEN_KEY, identity === "agent" ? "agent" : "wholesale"); } catch { /* 隐私模式下没有 sessionStorage 也能继续 */ }
  window.location.hash = "#/";
}

// 登录结果 → 下一步：要设置就进设置，要验证码就问验证码，否则算登录成功
export function nextStageAfterLogin(r: AuthLoginResult): "setup-password" | "setup-totp" | "totp" | "done" | "fail" {
  if (r.ok || r.setup) {
    if (r.setup === "password") return "setup-password";
    if (r.setup === "totp") return "setup-totp";
    if (r.ok) return "done";
  }
  return r.needsTotp ? "totp" : "fail";
}

export function PartnerLoginPage() {
  // 推广员（L6）是第三种身份：只有推广员开关打开时才显示这个按钮；#/partner/promoter 直接选好
  const [identity, setIdentity] = useState<PartnerIdentity>(() => (window.location.hash.startsWith("#/partner/promoter") ? "promoter" : "agent"));
  const [promoterOn, setPromoterOn] = useState(false);
  useEffect(() => { void referralOpen().then(setPromoterOn); }, []);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [keyLogin, setKeyLogin] = useState<KeyLoginInfo>({ until: "", open: true });
  const field = loginFieldMeta(identity);

  useEffect(() => {
    let alive = true;
    authKeyLoginInfo().then((info) => { if (alive) setKeyLogin(info); });
    return () => { alive = false; };
  }, []);

  // 已经有会话就不用再登录；设置没走完就接着走
  useEffect(() => {
    let alive = true;
    authMe().then((me) => {
      if (!alive || !me.ok || (me.identity !== "agent" && me.identity !== "wholesaler" && me.identity !== "promoter")) return;
      setIdentity(me.identity);
      if (me.setup) { setStage({ kind: "setup", setup: me.setup, otpauthUrl: "" }); return; }
      setStage({ kind: "done" }); enterPortal(me.identity);
    }).finally(() => { if (alive) setChecking(false); });
    return () => { alive = false; };
  }, []);

  const submit = async () => {
    if (busy) return;
    const loginValue = login.trim();
    if (!loginValue || !password) { setMsg(`请填${field.label}和密码。`); return; }
    if (stage.kind === "totp" && totp.trim().length < 6) { setMsg("请输入验证器里的 6 位数字。"); return; }
    setBusy(true); setMsg("");
    try {
      const r = await authLogin({ identity, login: loginValue, password, totp: stage.kind === "totp" ? totp.trim() : undefined });
      const next = nextStageAfterLogin(r);
      if (next === "setup-password") { setStage({ kind: "setup", setup: "password", otpauthUrl: "" }); return; }
      if (next === "setup-totp") { setStage({ kind: "setup", setup: "totp", otpauthUrl: r.setupTotp?.otpauthUrl ?? "" }); return; }
      if (next === "done") { setStage({ kind: "done" }); enterPortal(identity); return; }
      if (next === "totp") { setStage({ kind: "totp" }); setMsg(r.reason && !r.reason.startsWith("needs_totp") ? authReasonText(r.reason) : "再输入验证器里的 6 位数字。"); return; }
      setMsg(r.reason === SERVER_MISSING ? "密码登录还没开通。先用下面的「密钥登录」进合作中心。" : authReasonText(r.reason));
    } finally { setBusy(false); }
  };

  return (
    <div className="adm adm-login min-h-screen">
      <div className="mx-auto flex min-h-screen w-full max-w-[420px] flex-col justify-center px-5 py-10">
        <p className="adm-brand">{siteName()}</p>
        <h1 className="font-display mt-1 text-[30px] font-black leading-tight">合作伙伴后台</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-[#aeaeb2]">合作伙伴和批发商从这里登录。第一次登录要设一个新密码、绑一次手机验证器，之后每次登录多输 6 位数字，账号就不怕被盗。</p>

        {checking ? <p className="mt-6 text-[12.5px] text-[#a1a1a6]">正在看你有没有登录过…</p> : null}

        {!checking && stage.kind === "setup" ? (
          <SetupFlow setup={stage.setup} otpauthUrl={stage.otpauthUrl} onDone={() => { setStage({ kind: "done" }); enterPortal(identity); }} />
        ) : null}

        {!checking && (stage.kind === "form" || stage.kind === "totp") ? (
          <form className="adm-card mt-6 p-5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <div role="tablist" aria-label="我是" className="adm-seg">
              <button type="button" role="tab" aria-selected={identity === "agent"} data-on={identity === "agent" ? "true" : "false"} onClick={() => setIdentity("agent")} className="adm-seg-btn jelly-press" disabled={stage.kind === "totp"}>我是合作伙伴</button>
              <button type="button" role="tab" aria-selected={identity === "wholesaler"} data-on={identity === "wholesaler" ? "true" : "false"} onClick={() => setIdentity("wholesaler")} className="adm-seg-btn jelly-press" disabled={stage.kind === "totp"}>我是批发商</button>
              {promoterOn || identity === "promoter" ? <button type="button" role="tab" aria-selected={identity === "promoter"} data-on={identity === "promoter" ? "true" : "false"} onClick={() => setIdentity("promoter")} className="adm-seg-btn jelly-press" disabled={stage.kind === "totp"}>我是推广员</button> : null}
            </div>
            <label className="mt-4 block">
              <span className="adm-label">{field.label}</span>
              <input value={login} onChange={(e) => setLogin(e.target.value)} type={field.type} autoComplete="username" placeholder={field.placeholder} className="adm-input mt-1.5 w-full" disabled={stage.kind === "totp"} />
            </label>
            <label className="mt-3 block">
              <span className="adm-label">密码</span>
              <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" autoComplete="current-password" placeholder="输入密码" className="adm-input mt-1.5 w-full" disabled={stage.kind === "totp"} />
            </label>
            {identity === "promoter"
              ? <p className="mt-2 text-[11.5px] leading-relaxed text-[#a1a1a6]">密码是注册推广员时设的。还没注册？<a href="#/promoter/join" className="font-bold text-[#f5f5f7] underline">去注册</a></p>
              : <p className="mt-2 text-[11.5px] leading-relaxed text-[#a1a1a6]">第一次用密码登录？密码填你现在的{identity === "agent" ? "合作密钥" : " API Key"}，登录后按提示设新密码。</p>}
            {stage.kind === "totp" ? (
              <label className="mt-3 block">
                <span className="adm-label">验证器里的 6 位数字</span>
                <input value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" autoFocus placeholder="000000" className="adm-input adm-input-code mt-1.5 w-full" />
              </label>
            ) : null}
            {msg ? <p role="alert" className="adm-alert mt-3">{msg}</p> : null}
            <button type="submit" disabled={busy} className="adm-btn-primary jelly-press mt-4 w-full">{busy ? "正在登录…" : stage.kind === "totp" ? "确认验证码并登录" : "登录"}</button>
            {stage.kind === "totp" ? <button type="button" onClick={() => { setStage({ kind: "form" }); setTotp(""); setMsg(""); }} className="adm-btn-ghost jelly-press mt-2 w-full">换个账号</button> : null}
          </form>
        ) : null}

        {!checking && stage.kind !== "setup" && identity !== "promoter" ? (
          <div className="mt-5 space-y-2 text-center text-[12.5px] text-[#a1a1a6]">
            {keyLogin.open ? <p>还在用密钥登录？<button type="button" onClick={() => enterPortal(identity)} className="font-bold text-[#f5f5f7] underline">用密钥进合作中心</button></p> : null}
            {keyLogin.open && keyLogin.until ? <p className="font-semibold text-[#f5d76e]">{keyLogin.until} 起（北京时间）不能再用密钥登录，请趁现在用上面的方式登录，设好密码和验证器。</p> : null}
            <p>忘了密码或换了手机？联系管理员重置验证器。</p>
            <p><a href="#/" className="underline">回到商城</a></p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// 第一次登录的设置：设新密码（setup:"password"）→ 绑验证器（setup:"totp"）→ onDone。两个门共用。
export function SetupFlow({ setup, otpauthUrl, onDone }: { setup: Exclude<AuthSetup, "">; otpauthUrl: string; onDone: () => void }) {
  const [step, setStep] = useState<Exclude<AuthSetup, "">>(setup);
  const [url, setUrl] = useState(otpauthUrl);
  const [urlMsg, setUrlMsg] = useState("");

  // 绑验证器这一步没拿到链接（比如刷新过页面）就再要一次
  useEffect(() => {
    if (step !== "totp" || url) return;
    let alive = true;
    authSetupTotp().then((r) => { if (!alive) return; if (r.ok && r.otpauthUrl) setUrl(r.otpauthUrl); else setUrlMsg(authReasonText(r.reason)); });
    return () => { alive = false; };
  }, [step, url]);

  if (step === "password") return <SetPasswordForm onDone={(next) => { if (next.otpauthUrl) setUrl(next.otpauthUrl); if (next.setup === "") onDone(); else setStep("totp"); }} />;
  if (!url) return <div className="adm-card mt-6 p-5 text-[13px] text-[#aeaeb2]">{urlMsg || "正在准备验证器…"}</div>;
  return <TotpSetup otpauthUrl={url} onConfirmed={onDone} />;
}

function SetPasswordForm({ onDone }: { onDone: (next: { setup: AuthSetup; otpauthUrl: string }) => void }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (busy) return;
    if (pw.length < 10) { setMsg("新密码至少 10 位。"); return; }
    if (pw !== pw2) { setMsg("两次输入不一样。"); return; }
    setBusy(true); setMsg("");
    try {
      const r = await authSetPassword(pw);
      if (r.ok) { onDone({ setup: r.setup ?? "totp", otpauthUrl: r.setupTotp?.otpauthUrl ?? "" }); return; }
      setMsg(authReasonText(r.reason));
    } finally { setBusy(false); }
  };
  return (
    <form className="adm-card mt-6 p-5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <p className="adm-eyebrow">第 1 步，共 2 步</p>
      <h2 className="font-display mt-1 text-[18px] font-black">设一个新密码</h2>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#aeaeb2]">以后用它登录，旧密钥不再用来登录网页。至少 10 位，别和别的网站一样。</p>
      <label className="mt-4 block">
        <span className="adm-label">新密码</span>
        <input value={pw} onChange={(e) => setPw(e.target.value)} type="password" autoComplete="new-password" className="adm-input mt-1.5 w-full" />
      </label>
      <label className="mt-3 block">
        <span className="adm-label">再输一次</span>
        <input value={pw2} onChange={(e) => setPw2(e.target.value)} type="password" autoComplete="new-password" className="adm-input mt-1.5 w-full" />
      </label>
      {msg ? <p role="alert" className="adm-alert mt-3">{msg}</p> : null}
      <button type="submit" disabled={busy} className="adm-btn-primary jelly-press mt-4 w-full">{busy ? "正在保存…" : "保存新密码，下一步"}</button>
    </form>
  );
}

// 绑定验证器：电脑上扫二维码（qr.ts，本地生成，密钥不出浏览器）；手机上点链接直接添加；扫不了就手动输入密钥。
export function TotpSetup({ otpauthUrl, onConfirmed, title }: { otpauthUrl: string; onConfirmed: () => void; title?: string }) {
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [newKey, setNewKey] = useState("");
  const [keyCopied, setKeyCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const secret = totpSecretFromUrl(otpauthUrl);
  const qr = useMemo(() => { try { return otpauthUrl ? qrSvgPath(encodeQr(otpauthUrl)) : null; } catch { return null; } }, [otpauthUrl]);

  const confirm = async () => {
    if (busy) return;
    if (code.length < 6) { setMsg("输入验证器里显示的 6 位数字。"); inputRef.current?.focus(); return; }
    setBusy(true); setMsg("");
    try {
      const r = await authConfirmTotp(code);
      // a hosted shop's owner: the key from the set-up email has just been replaced; the new one is shown once (全局核对第 3 条)
      if (r.ok && r.newOwnerKey) { setNewKey(r.newOwnerKey); return; }
      if (r.ok) { onConfirmed(); return; }
      setMsg(r.reason === SERVER_MISSING ? "服务端还没开通验证器绑定。" : authReasonText(r.reason === "forbidden" ? "bad_totp" : r.reason));
    } finally { setBusy(false); }
  };

  if (newKey) return (
    <div className="adm-card mt-6 p-5">
      <p className="adm-eyebrow">绑好了</p>
      <h2 className="font-display mt-1 text-[18px] font-black">抄下新的总钥匙</h2>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#aeaeb2]">为了安全，开店邮件里的那把总钥匙已经作废。下面是新的，<b className="text-white">只显示这一次</b>：存进密码管理器，或者抄在只有你能看到的地方。以后忘了密码、换了手机，要用它来重设。平时登录用密码加验证器就行。</p>
      <div className="mt-3 flex items-center gap-2">
        <code className="adm-code flex-1 break-all">{newKey}</code>
        <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(newKey); setKeyCopied(true); window.setTimeout(() => setKeyCopied(false), 1500); } catch { /* 剪贴板不可用 */ } }} className="adm-btn-ghost jelly-press flex-none">{keyCopied ? "已复制" : "复制"}</button>
      </div>
      <button type="button" onClick={() => { setNewKey(""); onConfirmed(); }} className="adm-btn-primary jelly-press mt-4 w-full">我已经存好了，进入后台</button>
    </div>
  );

  return (
    <form className="adm-card mt-6 p-5" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
      <p className="adm-eyebrow">最后一步</p>
      <h2 className="font-display mt-1 text-[18px] font-black">{title ?? "绑一次手机验证器"}</h2>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#aeaeb2]">用 Google Authenticator、Microsoft Authenticator 或 1Password 都可以。绑好以后每次登录多输 6 位数字，别人拿到密码也进不来。</p>
      <ol className="mt-4 space-y-3 text-[13px]">
        <li className="adm-step">
          <span className="adm-step-no">1</span>
          <div className="min-w-0 flex-1">
            <p className="font-bold">用验证器扫这个二维码</p>
            {qr ? (
              <svg role="img" aria-label="验证器二维码" viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" className="mt-2 h-48 w-48 rounded-[12px] bg-white">
                <path d={qr.d} fill="#000" />
              </svg>
            ) : null}
            <p className="mt-2 text-[12px] text-[#a1a1a6]">在验证器里点「+」→「扫描二维码」。正在用手机看这个页面？点下面的按钮直接添加：</p>
            <a href={otpauthUrl} className="adm-btn-ghost jelly-press mt-2 inline-block text-center">在这台手机上打开验证器</a>
            <p className="mt-2 text-[12px] text-[#a1a1a6]">扫不了？在验证器里选「手动输入」，把这串密钥抄进去：</p>
            <div className="mt-1.5 flex items-center gap-2">
              <code className="adm-code flex-1 break-all">{secret || "（密钥没取到，刷新再试）"}</code>
              <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(secret.replace(/\s/g, "")); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { /* 剪贴板不可用 */ } }} className="adm-btn-ghost jelly-press flex-none">{copied ? "已复制" : "复制"}</button>
            </div>
          </div>
        </li>
        <li className="adm-step">
          <span className="adm-step-no">2</span>
          <div className="min-w-0 flex-1">
            <p className="font-bold">输入验证器现在显示的 6 位数字</p>
            <input ref={inputRef} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" aria-label="验证器里的 6 位数字" className="adm-input adm-input-code mt-2 w-full" />
          </div>
        </li>
      </ol>
      {msg ? <p role="alert" className="adm-alert mt-3">{msg}</p> : null}
      <button type="submit" disabled={busy} className="adm-btn-primary jelly-press mt-4 w-full">{busy ? "正在确认…" : "确认绑定并进入后台"}</button>
    </form>
  );
}
