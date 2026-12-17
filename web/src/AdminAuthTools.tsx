// 安全和系统 › 账号和密钥 最上面的「登录安全」卡（后台改版 L2，接 L3 的接口）。
// 店主：设登录密码（用所有者密钥）、重绑自己的验证器；管理：重置某个合作伙伴 / 批发商的验证器（可连密码一起重置）、
// 让所有人重新登录。危险操作都先问一句，写清后果。
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { authAdminLogoutAll, authAdminResetTotp, authLogoutAll, authReasonText, authResetOwnerTotp, authSetOwnerPassword } from "./auth";
import { confirmBox } from "./admin/dialogs"; // 后台自己的确认框（第 7 步收尾）

// 2026-10-23 伙伴密钥登录停用日（设置 partner_key_login_until，北京时间）：到这天起合作密钥 / 批发商 API Key
// 不能再登录网页（合作中心），只能用账号 + 密码 + 验证器。第一次登录用旧密钥当密码、批发商接口调用不受影响。
// 没设过就是默认 2026-11-06；留空保存 = 一直可以用密钥登录。
const KEY_LOGIN_UNTIL_DEFAULT = "2026-11-06";
export function KeyLoginSunsetCard() {
  const qc = useQueryClient();
  const settingsQ = useQuery({ queryKey: ["admin-paysettings"], queryFn: () => api.adminGetPaymentSettings({}) });
  const stored = settingsQ.data?.settings?.partner_key_login_until;
  const current = stored === undefined ? KEY_LOGIN_UNTIL_DEFAULT : stored.trim();
  const [draft, setDraft] = useState(current);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDraft(current); }, [current]);
  const save = async () => {
    const value = draft.trim();
    if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) { setMsg({ ok: false, text: "日期要写成 2026-11-06 这样；留空表示一直可以用密钥登录。" }); return; }
    setBusy(true); setMsg(null);
    try {
      const r = await api.adminUpdateSetting({ key: "partner_key_login_until", value });
      if (!r.ok) { setMsg({ ok: false, text: r.reason.includes(": ") ? r.reason.slice(r.reason.indexOf(": ") + 2) : r.reason }); return; }
      await qc.invalidateQueries({ queryKey: ["admin-paysettings"] });
      setMsg({ ok: true, text: value ? `已保存：${value} 起（北京时间）不能再用密钥登录网页。` : "已保存：不设停用日，一直可以用密钥登录。" });
    } catch { setMsg({ ok: false, text: "保存失败，请稍后再试。" }); } finally { setBusy(false); }
  };
  return (
    <section aria-labelledby="key-login-sunset-title" className="adm-card mt-4 p-4">
      <h2 id="key-login-sunset-title" className="font-display text-[15px] font-black">伙伴密钥登录停用日</h2>
      <p className="mt-1 text-[12px] leading-relaxed text-[#aeaeb2]">从这天起（北京时间 0 点），合作伙伴和批发商不能再用密钥登录网页，只能用账号 + 密码 + 验证器。还没设密码的人，第一次登录时仍可以用旧密钥当密码；批发商的接口调用不受影响。留空 = 不停用。</p>
      <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="block"><span className="adm-label">停用日期</span><input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="2026-11-06" inputMode="numeric" aria-label="伙伴密钥登录停用日期" className="adm-input mt-1.5 w-[160px]" /></label>
        <button type="submit" disabled={busy || settingsQ.isPending || draft.trim() === current} className="adm-btn-primary jelly-press">保存</button>
      </form>
      {msg ? <p role="status" className={msg.ok ? "mt-3 text-[12.5px] font-semibold text-[#86efac]" : "adm-alert mt-3"}>{msg.text}</p> : null}
    </section>
  );
}

type Panel = "" | "password" | "owner-totp" | "partner-totp";

export function LoginSecurityCard({ sessionLogin, sessionExpiresAt }: { sessionLogin: string; sessionExpiresAt: number | null }) {
  const [panel, setPanel] = useState<Panel>("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // 设密码 / 重绑验证器
  const [ownerKey, setOwnerKey] = useState("");
  const [ownerKey2, setOwnerKey2] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  // 重置伙伴验证器
  const [who, setWho] = useState<"agent" | "wholesaler">("agent");
  const [whoId, setWhoId] = useState("");
  const [alsoPassword, setAlsoPassword] = useState(false);
  const [resetReason, setResetReason] = useState("");

  const run = async (fn: () => Promise<{ ok: boolean; reason: string }>, okText: string) => {
    if (busy) return;
    setBusy(true); setMsg(null);
    try {
      const r = await fn();
      setMsg(r.ok ? { ok: true, text: okText } : { ok: false, text: authReasonText(r.reason) });
      if (r.ok) { setPanel(""); setOwnerKey(""); setOwnerKey2(""); setPw(""); setPw2(""); setWhoId(""); setResetReason(""); setAlsoPassword(false); }
    } finally { setBusy(false); }
  };
  const toggle = (p: Panel) => { setPanel((cur) => (cur === p ? "" : p)); setMsg(null); };

  return (
    <section aria-labelledby="login-security-title" className="adm-card mt-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="login-security-title" className="font-display text-[15px] font-black">登录安全</h2>
          <p className="mt-1 text-[12px] leading-relaxed text-[#aeaeb2]">
            {sessionLogin ? `你现在用密码 + 验证器登录（账号 ${sessionLogin}）${sessionExpiresAt ? `，${new Date(sessionExpiresAt).toLocaleString()} 自动退出` : ""}。` : "你现在用密钥登录。设好登录密码后，以后用「账号 owner + 密码 + 验证器」登录更安全。"}
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => toggle("password")} data-on={panel === "password"} className="adm-btn-ghost jelly-press">设登录密码</button>
        <button type="button" onClick={() => toggle("owner-totp")} className="adm-btn-ghost jelly-press">换手机，重绑我的验证器</button>
        <button type="button" onClick={() => toggle("partner-totp")} className="adm-btn-ghost jelly-press">重置合作伙伴 / 批发商的验证器</button>
        <button type="button" disabled={busy} onClick={async () => { if (await confirmBox("所有人（包括你自己、合作伙伴、批发商）都会被退出，要重新登录。确定吗？")) void run(authAdminLogoutAll, "已让所有人退出登录。你也要重新登录一次。"); }} className="adm-btn-ghost jelly-press">让所有人重新登录</button>
        {sessionLogin ? <button type="button" disabled={busy} onClick={async () => { if (await confirmBox("你在其他电脑、手机上的登录都会被退出。确定吗？")) void run(async () => ({ ok: await authLogoutAll(), reason: "" }), "你在其他设备上的登录都已退出。"); }} className="adm-btn-ghost jelly-press">退出我在其他设备的登录</button> : null}
      </div>

      {panel === "password" ? (
        <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (pw.length < 10) { setMsg({ ok: false, text: "新密码至少 10 位。" }); return; } if (pw !== pw2) { setMsg({ ok: false, text: "两次输入的密码不一样。" }); return; } void run(() => authSetOwnerPassword(ownerKey.trim(), pw), "登录密码已设好。下次用账号 owner + 这个密码登录，第一次会让你绑验证器。"); }}>
          <label className="block sm:col-span-2"><span className="adm-label">所有者密钥（证明是你）</span><input value={ownerKey} onChange={(e) => setOwnerKey(e.target.value)} type="password" autoComplete="off" className="adm-input mt-1.5 w-full" /></label>
          <label className="block"><span className="adm-label">新登录密码（至少 10 位）</span><input value={pw} onChange={(e) => setPw(e.target.value)} type="password" autoComplete="new-password" className="adm-input mt-1.5 w-full" /></label>
          <label className="block"><span className="adm-label">再输一次</span><input value={pw2} onChange={(e) => setPw2(e.target.value)} type="password" autoComplete="new-password" className="adm-input mt-1.5 w-full" /></label>
          <button type="submit" disabled={busy || !ownerKey.trim()} className="adm-btn-primary jelly-press sm:col-span-2">保存登录密码</button>
        </form>
      ) : null}

      {panel === "owner-totp" ? (
        <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); if (ownerKey.trim() !== ownerKey2.trim()) { setMsg({ ok: false, text: "两次输入的密钥不一样。" }); return; } if (!await confirmBox("旧手机上的验证器会马上失效，下次登录要重新绑。确定吗？")) return; void run(() => authResetOwnerTotp(ownerKey.trim(), ownerKey2.trim()), "旧验证器已作废。下次登录时会让你用新手机重新绑。"); }}>
          <p className="text-[12px] leading-relaxed text-[#aeaeb2] sm:col-span-2">手机丢了或换了：用所有者密钥证明是你，旧验证器作废，下次登录重新绑。</p>
          <label className="block"><span className="adm-label">所有者密钥</span><input value={ownerKey} onChange={(e) => setOwnerKey(e.target.value)} type="password" autoComplete="off" className="adm-input mt-1.5 w-full" /></label>
          <label className="block"><span className="adm-label">再输一次</span><input value={ownerKey2} onChange={(e) => setOwnerKey2(e.target.value)} type="password" autoComplete="off" className="adm-input mt-1.5 w-full" /></label>
          <button type="submit" disabled={busy || !ownerKey.trim()} className="adm-btn-primary jelly-press sm:col-span-2">作废旧验证器</button>
        </form>
      ) : null}

      {panel === "partner-totp" ? (
        <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); const id = Number(whoId); if (!Number.isInteger(id) || id <= 0) { setMsg({ ok: false, text: "编号要填数字（合作伙伴或批发商列表里的 #编号）。" }); return; } const label = `${who === "agent" ? "合作伙伴" : "批发商"} #${id}`; if (!await confirmBox(`${label} 的验证器${alsoPassword ? "和密码" : ""}会被重置，TA 现在的登录会被退出，下次登录要重新设置。确定吗？`)) return; void run(() => authAdminResetTotp({ identity: who, id, resetPassword: alsoPassword, reason: resetReason.trim() || undefined }), `${label} 已重置，下次登录会让 TA 重新${alsoPassword ? "设密码、" : ""}绑验证器。`); }}>
          <p className="text-[12px] leading-relaxed text-[#aeaeb2] sm:col-span-2">伙伴换了手机、忘了密码时用。重置后 TA 用旧密钥当密码登录，按提示重新设置。</p>
          <div role="tablist" aria-label="重置谁" className="adm-seg sm:col-span-2">
            <button type="button" role="tab" aria-selected={who === "agent"} data-on={who === "agent" ? "true" : "false"} onClick={() => setWho("agent")} className="adm-seg-btn jelly-press">合作伙伴</button>
            <button type="button" role="tab" aria-selected={who === "wholesaler"} data-on={who === "wholesaler" ? "true" : "false"} onClick={() => setWho("wholesaler")} className="adm-seg-btn jelly-press">批发商</button>
          </div>
          <label className="block"><span className="adm-label">编号（列表里的 #数字）</span><input value={whoId} onChange={(e) => setWhoId(e.target.value.replace(/\D/g, ""))} inputMode="numeric" className="adm-input mt-1.5 w-full" /></label>
          <label className="block"><span className="adm-label">原因（会记进操作记录）</span><input value={resetReason} onChange={(e) => setResetReason(e.target.value)} placeholder="例：换了手机" className="adm-input mt-1.5 w-full" /></label>
          <label className="flex items-center gap-2 text-[12.5px] sm:col-span-2"><input type="checkbox" checked={alsoPassword} onChange={(e) => setAlsoPassword(e.target.checked)} className="h-4 w-4" />连密码一起重置（TA 忘了密码时勾上）</label>
          <button type="submit" disabled={busy || !whoId} className="adm-btn-primary jelly-press sm:col-span-2">重置{who === "agent" ? "合作伙伴" : "批发商"}的验证器</button>
        </form>
      ) : null}

      {msg ? <p role="status" className={msg.ok ? "mt-3 text-[12.5px] font-semibold text-[#86efac]" : "adm-alert mt-3"}>{msg.text}</p> : null}
    </section>
  );
}
