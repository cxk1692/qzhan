// 登录会话客户端（后台改版 L2，2026-10-22；按 L3 实际上线的接口）。
//
//   authLogin({ identity, login, password, totp? }) → { ok, reason, needsTotp, setup: ""|"password"|"totp", setupTotp?: { otpauthUrl } }
//     login：店主填 "owner"，合作伙伴填邮箱，批发商填申请时的联系方式（contact）；不分大小写。
//     成功后服务端种 HttpOnly cookie `sa_session`（12 小时），之后的调用不再需要 apiKey。
//     第一次：用旧密钥当密码登录 → setup:"password" → authSetPassword → setup:"totp" + 二维码链接 → authConfirmTotp。
//     没走完之前，其他接口都回 `setup_required: …`。
//   authMe({}) → { ok, identity, name, login, scopes, totpBound, setup, stepUpUntil, expiresAt }
//   authLogout / authLogoutAll / authSetupTotp / authConfirmTotp({ code })
//   authSetPassword({ password, currentPassword? })
//   authStepUp({ code })：退款、确认付款、支付宝账号保存/切换、结算打款、收款地址设置、密钥管理会先回
//     `step_up_required: …`，输一次验证码再重试（api.ts 里统一处理，见 setStepUpHandler）。
//   店主工具：authSetOwnerPassword({ apiKey, password })、authResetOwnerTotp({ apiKey, confirmKey })、
//     authAdminResetTotp({ apiKey, identity, id, resetPassword?, reason? })、authAdminLogoutAll({ apiKey })。
//   只缺密钥的请求现在回 { ok:false, reason:"not_logged_in: …" }：当成「回登录页」。
//
// 服务端没有这些 action 时（老版本），调用抛 unknown_action；这里统一返回 reason "server_missing"，页面退回旧的密钥登录。

import { api } from "./api";
import { ActionError } from "./sdk";

export type AuthIdentity = "owner" | "agent" | "wholesaler" | "promoter"; // promoter: 推广员 (L6)
export type AuthSetup = "" | "password" | "totp";

export type AuthLoginResult = {
  ok: boolean;
  reason: string;
  needsTotp: boolean;
  setup: AuthSetup;
  setupTotp?: { otpauthUrl: string };
};
export type AuthMeResult = {
  ok: boolean;
  identity: AuthIdentity | "";
  name: string;
  login: string;
  scopes: string[];
  totpBound: boolean;
  setup: AuthSetup;
  stepUpUntil: number | null;
  expiresAt: number | null;
};
type OkReason = { ok: boolean; reason: string };
export type AuthSetPasswordResult = OkReason & { setup?: AuthSetup; setupTotp?: { otpauthUrl: string } };

type AuthActions = {
  authLogin: (args: { identity: AuthIdentity; login: string; password: string; totp?: string }) => Promise<AuthLoginResult>;
  authMe: (args: Record<string, never>) => Promise<AuthMeResult>;
  authLogout: (args: Record<string, never>) => Promise<{ ok: boolean }>;
  authSetupTotp: (args: Record<string, never>) => Promise<{ ok: boolean; reason?: string; otpauthUrl: string }>;
  authConfirmTotp: (args: { code: string }) => Promise<OkReason & { newOwnerKey?: string }>;
  authLogoutAll: (args: Record<string, never>) => Promise<{ ok: boolean }>;
  authSetPassword: (args: { password: string; currentPassword?: string }) => Promise<AuthSetPasswordResult>;
  authStepUp: (args: { code: string }) => Promise<OkReason>;
  authSetOwnerPassword: (args: { apiKey: string; password: string }) => Promise<OkReason>;
  authResetOwnerTotp: (args: { apiKey: string; confirmKey: string }) => Promise<OkReason>;
  authAdminResetTotp: (args: { apiKey?: string; identity: "agent" | "wholesaler"; id: number; resetPassword?: boolean; reason?: string }) => Promise<OkReason>;
  authAdminLogoutAll: (args: { apiKey?: string }) => Promise<OkReason>;
  authKeyLoginInfo: (args: Record<string, never>) => Promise<OkReason & { until: string; open: boolean }>;
};

// The server actions are not in this branch's types; cast through the proxy like bundleApi does in App.tsx.
const authApi = api as unknown as AuthActions;

export const SERVER_MISSING = "server_missing";

function missing(error: unknown): boolean {
  return error instanceof ActionError && (error.status === 404 || /unknown_action/.test(error.message));
}
function failReason(error: unknown): string {
  // 2026-11-09: the per-address limit answers 429 rate_limited; it used to read as 「连不上服务器」
  if (error instanceof ActionError && error.status === 429) return "rate_limited";
  return missing(error) ? SERVER_MISSING : "network";
}
// 旧密钥登录时，店主工具要带上这个标签页里保存的密钥；会话登录时不带，服务端认 cookie。
function savedKey(): string | undefined {
  try { return window.sessionStorage.getItem("sa-admin-key") || undefined; } catch { return undefined; }
}

export async function authLogin(args: { identity: AuthIdentity; login: string; password: string; totp?: string }): Promise<AuthLoginResult> {
  try {
    const r = await authApi.authLogin(args);
    return { ...r, setup: r.setup ?? "" };
  } catch (error) {
    return { ok: false, reason: failReason(error), needsTotp: false, setup: "" };
  }
}

const NO_SESSION: AuthMeResult = { ok: false, identity: "", name: "", login: "", scopes: [], totpBound: false, setup: "", stepUpUntil: null, expiresAt: null };

// 5 秒没回答就当没登录，登录页不会一直卡在「正在确认」
export async function authMe(): Promise<AuthMeResult> {
  try {
    const timeout = new Promise<AuthMeResult>((resolve) => window.setTimeout(() => resolve(NO_SESSION), 5000));
    const r = await Promise.race([authApi.authMe({}), timeout]);
    return { ...NO_SESSION, ...r };
  } catch {
    return NO_SESSION;
  }
}

export async function authLogout(): Promise<void> {
  try { await authApi.authLogout({}); } catch { /* 没有会话也算退出 */ }
}

// 2026-10-23 密钥登录停用日：until 是北京时间的日期（"" = 不停用），open = 现在还能用密钥进合作中心。
// 问不到（老服务端、断网）就当还开着，服务端到期后自己会拒绝。
export type KeyLoginInfo = { until: string; open: boolean };
export async function authKeyLoginInfo(): Promise<KeyLoginInfo> {
  try {
    const r = await authApi.authKeyLoginInfo({});
    return r.ok ? { until: r.until ?? "", open: r.open !== false } : { until: "", open: true };
  } catch {
    return { until: "", open: true };
  }
}

export async function authLogoutAll(): Promise<boolean> {
  try { return (await authApi.authLogoutAll({})).ok; } catch { return false; }
}

export async function authSetupTotp(): Promise<{ ok: boolean; otpauthUrl: string; reason: string }> {
  try {
    const r = await authApi.authSetupTotp({});
    return { ok: r.ok, otpauthUrl: r.otpauthUrl ?? "", reason: r.ok ? "" : (r.reason ?? "setup_failed") };
  } catch (error) {
    return { ok: false, otpauthUrl: "", reason: failReason(error) };
  }
}

export async function authConfirmTotp(code: string): Promise<OkReason & { newOwnerKey?: string }> {
  try { return await authApi.authConfirmTotp({ code: code.trim() }); } catch (error) { return { ok: false, reason: failReason(error) }; }
}

export async function authSetPassword(password: string, currentPassword?: string): Promise<AuthSetPasswordResult> {
  try { return await authApi.authSetPassword({ password, ...(currentPassword ? { currentPassword } : {}) }); } catch (error) { return { ok: false, reason: failReason(error) }; }
}

export async function authStepUp(code: string): Promise<OkReason> {
  try { return await authApi.authStepUp({ code: code.trim() }); } catch (error) { return { ok: false, reason: failReason(error) }; }
}

export async function authSetOwnerPassword(apiKey: string, password: string): Promise<OkReason> {
  try { return await authApi.authSetOwnerPassword({ apiKey, password }); } catch (error) { return { ok: false, reason: failReason(error) }; }
}

export async function authResetOwnerTotp(apiKey: string, confirmKey: string): Promise<OkReason> {
  try { return await authApi.authResetOwnerTotp({ apiKey, confirmKey }); } catch (error) { return { ok: false, reason: failReason(error) }; }
}

export async function authAdminResetTotp(args: { identity: "agent" | "wholesaler"; id: number; resetPassword?: boolean; reason?: string }): Promise<OkReason> {
  try { return await authApi.authAdminResetTotp({ ...args, apiKey: savedKey() }); } catch (error) { return { ok: false, reason: failReason(error) }; }
}

export async function authAdminLogoutAll(): Promise<OkReason> {
  try { return await authApi.authAdminLogoutAll({ apiKey: savedKey() }); } catch (error) { return { ok: false, reason: failReason(error) }; }
}

// otpauth://totp/AI基地:xxx?secret=ABC&issuer=... → "ABC"（手动输入验证器时用）
export function totpSecretFromUrl(otpauthUrl: string): string {
  const match = otpauthUrl.match(/[?&]secret=([^&]+)/i);
  const raw = match?.[1];
  return raw ? decodeURIComponent(raw).replace(/(.{4})/g, "$1 ").trim() : "";
}

// 服务端原因（"code: 说明" 或 "code"）→ 白话
export function authReasonText(reason: string): string {
  const code = reason.split(":")[0]?.trim() ?? "";
  switch (code) {
    case SERVER_MISSING: return "密码登录还没开通，请先用密钥登录。";
    case "network": return "连不上服务器，请稍后再试。";
    case "bad_credentials":
    case "invalid_credentials":
    case "forbidden": return "账号或密码不对。";
    case "bad_totp":
    case "invalid_totp": return "验证码不对或已过期，看一眼验证器里最新的 6 位数字。";
    case "locked":
    case "rate_limited": return "试错次数太多，请 15 分钟后再试。";
    // 防猜密码 (2026-11-09): one account locked, or new logins paused site-wide; the server's sentence says how long
    case "account_locked":
    case "login_paused": return reason.slice(reason.indexOf(":") + 1).trim() || "试错次数太多，请稍后再试。";
    case "disabled": return "这个账号已停用，请联系管理员。";
    case "weak_password":
    case "password_too_short": return "密码太简单了：至少 10 位，字母和数字都要有。";
    case "setup_required": return "还没设好密码和验证器，请先完成设置。";
    case "not_logged_in": return "登录已过期，请重新登录。";
    case "step_up_required": return "这一步要再输一次验证码。";
    case "key_login_closed": return reason.slice(reason.indexOf(":") + 1).trim() || "密钥登录已经停用，请用账号 + 密码 + 验证器登录。";
    case "password_not_set": return "还没设密码：请到推广员注册页，用这个邮箱收验证码设置密码。";
    case "too_frequent": return "操作频繁，请稍后再试。";
    default: return reason ? `没成功：${reason}` : "没成功，请再试一次。";
  }
}

// 每种身份的「账号」填什么
export function loginFieldMeta(identity: AuthIdentity): { label: string; placeholder: string; type: "text" | "email" } {
  if (identity === "owner") return { label: "账号", placeholder: "owner", type: "text" };
  if (identity === "wholesaler") return { label: "联系方式", placeholder: "申请批发时留的联系方式", type: "text" };
  if (identity === "promoter") return { label: "邮箱", placeholder: "注册推广员时填的邮箱", type: "email" };
  return { label: "邮箱", placeholder: "申请合作伙伴时填的邮箱", type: "email" };
}
