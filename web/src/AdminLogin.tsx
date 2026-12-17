// 店主的门（#/admin）：密码 + 验证器登录（L3 的会话接口），旧的密钥登录保留在第二个标签作为备用。
// 首次接管所有者密钥的流程原样保留。
// 第一次：账号 owner、密码填现在的所有者密钥 → 设新密码 → 绑验证器（SetupFlow，和合作伙伴的门共用）。
import { useRef, useState } from "react";
import { authLogin, authReasonText, authSetOwnerPassword, SERVER_MISSING, type AuthSetup } from "./auth";
import { nextStageAfterLogin, SetupFlow } from "./PartnerLogin";
import { siteName } from "./brand";

// AI 运营密钥（2026-10-24）：给 AI 助手的直达登录页，只有一个密钥框。路径用 /admin，维护期间也能打开。
export const KEY_LOGIN_LINK = "/admin#/admin/key";
export function isKeyLoginRoute(): boolean {
  return window.location.hash.startsWith("#/admin/key");
}

export function KeyOnlyLoginPage({ keyLogin, keyPending, keyMsg }: { keyLogin: (credential: string) => void; keyPending: boolean; keyMsg: string }) {
  const keyInputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="adm adm-login min-h-screen">
      <div className="mx-auto flex min-h-screen w-full max-w-[420px] flex-col justify-center px-5 py-10">
        <p className="adm-brand">{siteName()}</p>
        <h1 className="font-display mt-1 text-[30px] font-black leading-tight">密钥登录</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-[#aeaeb2]">给 AI 助手用：填店主发给你的密钥就能进后台，不用设密码，也不用验证器。能看到的菜单按密钥的权限来。</p>
        <form className="adm-card mt-6 p-5" onSubmit={(e) => { e.preventDefault(); keyLogin(keyInputRef.current?.value.trim() ?? ""); }}>
          <label className="block">
            <span className="adm-label">密钥</span>
            <input ref={keyInputRef} aria-label="密钥" type="password" autoComplete="off" autoFocus placeholder="sk-op-…" className="adm-input mt-1.5 w-full" />
          </label>
          {keyMsg ? <p role="alert" className="adm-alert mt-3">{keyMsg}</p> : null}
          <button type="submit" disabled={keyPending} className="adm-btn-primary jelly-press mt-4 w-full">{keyPending ? "正在验证…" : "用密钥登录"}</button>
          <p className="mt-3 text-[11.5px] leading-relaxed text-[#a1a1a6]">密钥只保存在这个浏览器标签页里，关掉标签页就要重新填。每次操作都会记录在操作记录里。</p>
        </form>
        <p className="mt-5 text-center text-[12.5px] text-[#a1a1a6]"><a href="#/admin" className="underline">店主用密码登录</a> · <a href="#/" className="underline">回到商城</a></p>
      </div>
    </div>
  );
}

export function OwnerLoginPage({ onSessionReady, resumeSetup = "", keyLogin, keyPending, keyMsg, savedKeyInvalid, claimAvailable, claim, claimPending, claimMsg }: {
  onSessionReady: () => void;
  // 已登录但设置没走完（刷新过页面）时，从这一步接着走
  resumeSetup?: AuthSetup;
  keyLogin: (credential: string) => void;
  keyPending: boolean;
  keyMsg: string;
  savedKeyInvalid: boolean;
  claimAvailable: boolean;
  claim: (credential: string, confirmation: string) => void;
  claimPending: boolean;
  claimMsg: string;
}) {
  const [mode, setMode] = useState<"password" | "key">("password");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [needsTotp, setNeedsTotp] = useState(false);
  const [setup, setSetup] = useState<{ step: Exclude<AuthSetup, "">; otpauthUrl: string } | null>(resumeSetup ? { step: resumeSetup, otpauthUrl: "" } : null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  // 第一次（还没设密码）：账号 owner + 开店邮件里的钥匙 → 这里设新密码（authSetOwnerPassword 用那把钥匙），再进绑验证器
  const [firstKey, setFirstKey] = useState("");
  const [pw1, setPw1] = useState("");
  const [pw2, setPw2] = useState("");
  const keyInputRef = useRef<HTMLInputElement>(null);
  const submitFirstPassword = async () => {
    if (busy) return;
    if (pw1.length < 10) { setMsg("新密码至少 10 位。"); return; }
    if (pw1 !== pw2) { setMsg("两次输入的密码不一样。"); return; }
    setBusy(true); setMsg("");
    try {
      const set = await authSetOwnerPassword(firstKey, pw1);
      if (!set.ok) { setMsg(/forbidden|invalid/.test(set.reason) ? "钥匙不对：请填开店邮件里的那串钥匙。" : authReasonText(set.reason)); return; }
      const r = await authLogin({ identity: "owner", login: "owner", password: pw1 });
      const next = nextStageAfterLogin(r);
      setFirstKey(""); setPassword("");
      if (next === "setup-totp") { setSetup({ step: "totp", otpauthUrl: r.setupTotp?.otpauthUrl ?? "" }); return; }
      if (next === "done") { onSessionReady(); return; }
      setMsg("密码设好了，请用账号 owner 和新密码登录。");
    } finally { setBusy(false); }
  };
  const claimInputRef = useRef<HTMLInputElement>(null);
  const claimConfirmRef = useRef<HTMLInputElement>(null);

  const submitPassword = async () => {
    if (busy) return;
    if (!login.trim() || !password) { setMsg("请填账号和密码。"); return; }
    if (needsTotp && totp.length < 6) { setMsg("请输入验证器里的 6 位数字。"); return; }
    setBusy(true); setMsg("");
    try {
      const r = await authLogin({ identity: "owner", login: login.trim(), password, totp: needsTotp ? totp : undefined });
      const next = nextStageAfterLogin(r);
      if (next === "setup-password") { setSetup({ step: "password", otpauthUrl: "" }); return; }
      if (next === "setup-totp") { setSetup({ step: "totp", otpauthUrl: r.setupTotp?.otpauthUrl ?? "" }); return; }
      if (next === "done") { onSessionReady(); return; }
      if (next === "totp") { setNeedsTotp(true); setMsg(r.reason && !r.reason.startsWith("needs_totp") ? authReasonText(r.reason) : "再输入验证器里的 6 位数字。"); return; }
      if (r.reason === SERVER_MISSING) { setMode("key"); setMsg(""); return; }
      if (r.reason.startsWith("password_not_set") && login.trim() === "owner") { setFirstKey(password); setMsg(""); return; }
      setMsg(authReasonText(r.reason));
    } finally { setBusy(false); }
  };

  return (
    <div className="adm adm-login min-h-screen">
      <div className="mx-auto flex min-h-screen w-full max-w-[420px] flex-col justify-center px-5 py-10">
        <p className="adm-brand">{siteName()}</p>
        <h1 className="font-display mt-1 text-[30px] font-black leading-tight">店主后台</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-[#aeaeb2]">只有你能进。密码登录开通后，每次登录多输验证器里的 6 位数字；12 小时不动会自动退出。</p>

        {setup ? <SetupFlow setup={setup.step} otpauthUrl={setup.otpauthUrl} onDone={onSessionReady} /> : firstKey ? (
          <form className="adm-card mt-6 p-5" onSubmit={(e) => { e.preventDefault(); void submitFirstPassword(); }}>
            <h2 className="font-display text-[16px] font-black">设置你自己的登录密码</h2>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#aeaeb2]">第一次登录：设一个只有你知道的密码，下一步在手机验证器里绑定。设好以后开店邮件里的钥匙就作废了。</p>
            <label className="mt-4 block">
              <span className="adm-label">新密码（至少 10 位）</span>
              <input value={pw1} onChange={(e) => setPw1(e.target.value)} type="password" autoComplete="new-password" autoFocus className="adm-input mt-1.5 w-full" />
            </label>
            <label className="mt-3 block">
              <span className="adm-label">再输一次</span>
              <input value={pw2} onChange={(e) => setPw2(e.target.value)} type="password" autoComplete="new-password" className="adm-input mt-1.5 w-full" />
            </label>
            {msg ? <p role="alert" className="adm-alert mt-3">{msg}</p> : null}
            <button type="submit" disabled={busy} className="adm-btn-primary jelly-press mt-4 w-full">{busy ? "正在设置…" : "设好密码，下一步绑验证器"}</button>
            <button type="button" onClick={() => { setFirstKey(""); setMsg(""); }} className="adm-btn-ghost jelly-press mt-2 w-full">返回</button>
          </form>
        ) : (
          <div className="adm-card mt-6 p-5">
            <div role="tablist" aria-label="登录方式" className="adm-seg">
              <button type="button" role="tab" aria-selected={mode === "password"} data-on={mode === "password" ? "true" : "false"} onClick={() => setMode("password")} className="adm-seg-btn jelly-press">密码登录</button>
              <button type="button" role="tab" aria-selected={mode === "key"} data-on={mode === "key" ? "true" : "false"} onClick={() => setMode("key")} className="adm-seg-btn jelly-press">密钥登录</button>
            </div>

            {mode === "password" ? (
              <form onSubmit={(e) => { e.preventDefault(); void submitPassword(); }}>
                <label className="mt-4 block">
                  <span className="adm-label">账号</span>
                  <input value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" placeholder="owner" className="adm-input mt-1.5 w-full" disabled={needsTotp} />
                </label>
                <label className="mt-3 block">
                  <span className="adm-label">密码</span>
                  <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" autoComplete="current-password" placeholder="输入密码" className="adm-input mt-1.5 w-full" disabled={needsTotp} />
                </label>
                {needsTotp ? (
                  <label className="mt-3 block">
                    <span className="adm-label">验证器里的 6 位数字</span>
                    <input value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" autoFocus placeholder="000000" className="adm-input adm-input-code mt-1.5 w-full" />
                  </label>
                ) : null}
                {msg ? <p role="alert" className="adm-alert mt-3">{msg}</p> : null}
                <button type="submit" disabled={busy} className="adm-btn-primary jelly-press mt-4 w-full">{busy ? "正在登录…" : needsTotp ? "确认验证码并登录" : "登录"}</button>
                {needsTotp ? <button type="button" onClick={() => { setNeedsTotp(false); setTotp(""); setMsg(""); }} className="adm-btn-ghost jelly-press mt-2 w-full">换个账号</button> : null}
                <p className="mt-3 text-[11.5px] leading-relaxed text-[#a1a1a6]">密码登录只给店主本人用。第一次用密码登录：账号填 owner，密码填你现在的所有者密钥，然后按提示设新密码、绑验证器。密码登录还没开通时会自动切到「密钥登录」。</p>
                <p className="mt-2 text-[11.5px] leading-relaxed text-[#a1a1a6]">AI 助手（拿到 AI 托管密钥的）不用设密码和验证器：点上面「密钥登录」，或直接打开 <a href={KEY_LOGIN_LINK} className="underline">密钥登录页</a>。</p>
              </form>
            ) : (
              <form onSubmit={(e) => { e.preventDefault(); const credential = keyInputRef.current?.value.trim() ?? ""; if (credential.length < 4) { keyLogin(""); return; } keyLogin(credential); }}>
                <label className="mt-4 block">
                  <span className="adm-label">所有者密钥 / AI 密钥</span>
                  <input ref={keyInputRef} aria-label="所有者密钥" type="password" autoComplete="current-password" placeholder="输入密钥" className="adm-input mt-1.5 w-full" />
                </label>
                {keyMsg ? <p role="alert" className="adm-alert mt-3">{keyMsg}</p> : null}
                {savedKeyInvalid ? <p className="mt-3 text-[12px] text-[#a1a1a6]">上次保存的密钥已经失效，请重新登录。</p> : null}
                <button type="submit" disabled={keyPending} className="adm-btn-primary jelly-press mt-4 w-full">{keyPending ? "正在验证…" : "用密钥登录"}</button>
                <p className="mt-3 text-[11.5px] leading-relaxed text-[#a1a1a6]">AI 密钥每次操作都会验证权限，默认不含退款和密钥管理。密钥只在服务端用加密后的指纹验证，登录后可在「安全和系统 › 账号和密钥」轮换。</p>
              </form>
            )}
          </div>
        )}

        {!setup && claimAvailable ? (
          <form className="adm-card adm-card-gold mt-5 p-5" onSubmit={(e) => { e.preventDefault(); claim(claimInputRef.current?.value.trim() ?? "", claimConfirmRef.current?.value ?? ""); }}>
            <h2 className="font-display text-[16px] font-black">首次设置所有者密钥</h2>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#aeaeb2]">新后台没有沿用旧系统的密钥，所有者密钥还没设置过。在这里一次性设置你自己的所有者密钥（想继续用旧密钥，就把旧密钥填进来）。服务端只保存加密后的指纹。设置成功后立即登录，本入口随即永久关闭。</p>
            <label className="mt-4 block">
              <span className="adm-label">设置所有者密钥（至少 8 位）</span>
              <input ref={claimInputRef} aria-label="设置所有者密钥" type="password" autoComplete="new-password" placeholder="输入你想用的密钥" className="adm-input mt-1.5 w-full" />
            </label>
            <label className="mt-3 block">
              <span className="adm-label">再次输入</span>
              <input ref={claimConfirmRef} aria-label="再次输入所有者密钥" type="password" autoComplete="new-password" placeholder="再输入一次确认" className="adm-input mt-1.5 w-full" />
            </label>
            {claimMsg ? <p role="alert" className="adm-alert mt-3">{claimMsg}</p> : null}
            <button type="submit" disabled={claimPending} className="adm-btn-primary jelly-press mt-4 w-full">设置所有者密钥并登录</button>
          </form>
        ) : null}

        <p className="mt-5 text-center text-[12.5px] text-[#a1a1a6]"><a href="#/" className="underline">回到商城</a> · <a href="#/partner" className="underline">合作伙伴 / 批发商从这里登录</a></p>
      </div>
    </div>
  );
}
