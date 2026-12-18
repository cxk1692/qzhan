// L3 账号安全 (2026-10-22): one auth module for the owner (后台), agents and
// wholesalers — password + TOTP login, HttpOnly session cookie, step-up and
// forced TOTP binding (统一规范 rule 11: session / TOTP / step-up in one place).
//
// How it plugs in:
//   - server.ts reads the `sa_session` cookie, loads the session and injects
//     the token "sess:<id>" into apiKey / secretKey / wholesalerKey, so every
//     existing action keeps its signature. Explicit keys in the body still
//     work (jobs, AI keys, tests) when there is no cookie.
//   - actions.ts resolveCaller / findAgentBySecret / wholesalerByKey call
//     sessionOwnerCaller / sessionAgent / sessionWholesaler for such tokens.
//   - sessionGate() (called by server.ts before the handler) refuses actions
//     while the account is still setting up (password / TOTP) and asks for a
//     fresh TOTP (step-up) on money / key actions. Explicit API keys are not
//     gated: they are server-side credentials (jobs, AI), not a browser.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import * as schema from "./schema";
import { ALL_SCOPES, audit, checkScope, ownerReauth, secretHash, verifySecretHash, wholesalerByKey, type Caller } from "./actions";
import { isHostedShop } from "./core/hosted";
import { openSecret, sealSecret } from "./plugins/secrets";
import { newTotpSecret, otpauthUrl, totpMatchStep } from "./totp";
import { stepUpSettingKeys } from "./core/settings_registry";
import { DEFAULT_SITE_NAME, siteHost } from "./core/brand";

export type IdentityKind = "owner" | "agent" | "wholesaler" | "promoter"; // promoter: 推广员 (L6, modules/referral.ts)
export type SetupState = "" | "password" | "totp";
export type SessionInfo = {
  idHash: string;
  kind: IdentityKind;
  identityId: string;
  scopes: string[];
  setupState: SetupState;
  totpVerifiedAt: number | null;
  expiresAt: number;
};
export type RequestAuth = {
  ip: string; ua: string; cookieToken: string; session: SessionInfo | null; setCookie?: string;
  // AI 运营密钥 (ai_operator.ts): the action being run, the operator key already counted in this request, and why a matched key was refused
  action?: string; operatorOnly?: boolean; operatorKeyId?: number; keyRefusal?: string;
  // 防猜密码 (core/guess_guard.ts): a 查单密码 / lookup secret was checked against a real order and was wrong
  wrongSecret?: number;
  // Telegram 管店 (modules/tg_manage.ts): the bound Telegram account a signed 总控台 message speaks for, set only by tgOpPull after
  // the signature, the shop and the account's 「可以操作」 switch were checked; resolveCaller gives it to TG_OP_KEY in this request alone
  tgCaller?: Caller;
};

export const SESSION_COOKIE = "sa_session";
const TOKEN_PREFIX = "sess:";
// the name the authenticator app shows: the shop's name (店铺资料 › 站名)
async function issuer(db: any): Promise<string> {
  const row = (await db.select().from(schema.settings).where(eq(schema.settings.key, "site_name")))[0];
  return String(row?.value ?? "").trim() || DEFAULT_SITE_NAME;
}
const DEFAULT_SESSION_HOURS = 12;
const DEFAULT_STEP_UP_MINUTES = 10;
const LAST_SEEN_WRITE_MS = 60_000;

const store = new AsyncLocalStorage<RequestAuth>();
const dbOf = (ctx: Ctx) => ctx.db<typeof schema>();
const now = () => Date.now();

// ---------------------------------------------------------------------------
// Session tokens and cookies
// ---------------------------------------------------------------------------
export function isSessionToken(v: unknown): boolean {
  return typeof v === "string" && v.startsWith(TOKEN_PREFIX);
}
const rawIdOf = (token: string) => token.slice(TOKEN_PREFIX.length);
const hashId = (rawId: string) => createHash("sha256").update(rawId).digest("hex");

export function cookieToken(cookieHeader: string | null): string {
  if (!cookieHeader) return "";
  for (const part of cookieHeader.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === SESSION_COOKIE) {
      const v = part.slice(i + 1).trim();
      return /^[A-Za-z0-9_-]{20,128}$/.test(v) ? v : "";
    }
  }
  return "";
}

export function cookieSecure(): boolean {
  const o = (process.env.SA_COOKIE_SECURE ?? "").trim();
  if (o === "1") return true;
  if (o === "0") return false;
  return process.env.SA_FAIL_CLOSED === "1" || process.env.NODE_ENV === "production";
}
function cookieHeader(rawId: string, maxAgeSec: number): string {
  return `${SESSION_COOKIE}=${rawId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${cookieSecure() ? "; Secure" : ""}`;
}
const clearCookieHeader = () => cookieHeader("", 0);

/** Called by server.ts at the start of every /actions request. */
export async function beginRequest(db: any, req: Request, ip: string): Promise<RequestAuth> {
  const rawId = cookieToken(req.headers.get("cookie"));
  const ua = (req.headers.get("user-agent") || "").slice(0, 120);
  const session = rawId ? await loadSession(db, rawId) : null;
  return { ip, ua, cookieToken: rawId, session };
}
/** Maintenance preview: true when the request carries a finished (password + authenticator) owner session. */
export async function ownerSessionOf(db: any, req: Request): Promise<boolean> {
  const rawId = cookieToken(req.headers.get("cookie"));
  if (!rawId) return false;
  const s = await loadSession(db, rawId);
  return !!s && s.kind === "owner" && !s.setupState;
}
export function runWithRequest<T>(auth: RequestAuth, fn: () => T): T {
  return store.run(auth, fn);
}
export function currentRequest(): RequestAuth | undefined {
  return store.getStore();
}
/** 防猜密码: a lookup secret was wrong for an order / subscription that exists (server.ts counts it per email, order and site) */
export function noteWrongSecret(): void {
  const r = store.getStore();
  if (r) r.wrongSecret = (r.wrongSecret ?? 0) + 1;
}
/** The token server.ts injects into the key argument of the matching identity. */
export function sessionTokenOf(auth: RequestAuth): string {
  return auth.session ? TOKEN_PREFIX + auth.cookieToken : "";
}
export const SESSION_ARG_BY_KIND: Record<IdentityKind, string> = { owner: "apiKey", agent: "secretKey", wholesaler: "wholesalerKey", promoter: "promoterKey" };

async function loadSession(db: any, rawId: string): Promise<SessionInfo | null> {
  const idHash = hashId(rawId);
  const row = (await db.select().from(schema.sessions).where(eq(schema.sessions.idHash, idHash)))[0] as typeof schema.sessions.$inferSelect | undefined;
  if (!row || row.revoked === 1 || row.expiresAt <= now()) return null;
  if (now() - row.lastSeenAt > LAST_SEEN_WRITE_MS) await db.update(schema.sessions).set({ lastSeenAt: now() }).where(eq(schema.sessions.idHash, idHash));
  return { idHash, kind: row.identityKind as IdentityKind, identityId: row.identityId, scopes: row.scopes === "*" ? [...ALL_SCOPES] : row.scopes.split(",").filter(Boolean), setupState: row.setupState as SetupState, totpVerifiedAt: row.totpVerifiedAt ?? null, expiresAt: row.expiresAt };
}

async function sessionFromToken(db: any, token: string): Promise<SessionInfo | null> {
  const rawId = rawIdOf(token);
  const cur = store.getStore();
  if (cur && cur.cookieToken === rawId) return cur.session;
  return loadSession(db, rawId);
}

// Used by actions.ts so checkScope and the agent / wholesaler key checks accept a session.
export async function sessionOwnerCaller(db: any, token: string): Promise<Caller | null> {
  const s = await sessionFromToken(db, token);
  if (!s || s.kind !== "owner") return null;
  // the owner is one identity whatever key row is current (ownerIdentity); a session made before that
  // change carries the key row id instead
  const row = (s.identityId === OWNER_IDENTITY_ID ? (await ownerIdentity(db))?.row
    : (await db.select().from(schema.apiKeys).where(and(eq(schema.apiKeys.id, Number(s.identityId)), eq(schema.apiKeys.revoked, 0))))[0]) as typeof schema.apiKeys.$inferSelect | undefined;
  if (!row || row.keyType !== "owner") return null;
  return { row, scopes: new Set(ALL_SCOPES as unknown as string[]), isOwner: true, operatorType: "owner", operatorId: String(row.id) };
}
export async function sessionAgent(db: any, token: string): Promise<any | null> {
  const s = await sessionFromToken(db, token);
  if (!s || s.kind !== "agent") return null;
  const a = (await db.select().from(schema.agents).where(eq(schema.agents.id, Number(s.identityId))))[0];
  return a && a.status === "approved" ? a : null;
}
export async function sessionWholesaler(db: any, token: string): Promise<typeof schema.wholesalers.$inferSelect | undefined> {
  const s = await sessionFromToken(db, token);
  if (!s || s.kind !== "wholesaler") return undefined;
  const w = (await db.select().from(schema.wholesalers).where(eq(schema.wholesalers.id, Number(s.identityId))))[0];
  return w && w.isActive === 1 ? w : undefined;
}
/** 推广员 (L6): the promoter id behind a session token, or null. A frozen promoter can still log in to look. */
export async function sessionPromoterId(db: any, token: string): Promise<number | null> {
  const s = await sessionFromToken(db, token);
  if (!s || s.kind !== "promoter") return null;
  return promoterRow(db, "id = ?", Number(s.identityId)) ? Number(s.identityId) : null;
}
type PromoterLoginRow = { id: number; name: string; email: string; email_norm: string; status: string };
function promoterRow(db: any, where: string, value: string | number): PromoterLoginRow | null {
  try {
    return (db.$client.query(`SELECT id, name, email, email_norm, status FROM promoters WHERE ${where}`).get(value) as PromoterLoginRow | null) ?? null;
  } catch { return null; } // table missing on a bare DB
}

// ---------------------------------------------------------------------------
// Settings (registered in adminUpdateSetting's ALLOWED list with validation)
// ---------------------------------------------------------------------------
async function settingNum(db: any, key: string, fallback: number, min: number, max: number): Promise<number> {
  const row = (await db.select().from(schema.settings).where(eq(schema.settings.key, key)))[0];
  const v = Number(row?.value);
  return Number.isFinite(v) && v >= min && v <= max ? v : fallback;
}
const sessionHours = (db: any) => settingNum(db, "auth_session_hours", DEFAULT_SESSION_HOURS, 1, 168);
const stepUpMinutes = (db: any) => settingNum(db, "auth_step_up_minutes", DEFAULT_STEP_UP_MINUTES, 1, 60);

// ---------------------------------------------------------------------------
// Partner web key login sunset: from the Beijing date in
// `partner_key_login_until` on, agents and wholesalers can no longer open the
// web portal with their old key — only password + authenticator. Kept: the
// first login where the old key is the password (authLogin), and the
// wholesaler API (wholesalerKey from a machine, not from a browser page).
// No row → the default date; an empty value → never closes.
// ---------------------------------------------------------------------------
export const KEY_LOGIN_UNTIL_KEY = "partner_key_login_until";
export const KEY_LOGIN_UNTIL_DEFAULT = "2026-11-06";
/** "" or a real calendar date written YYYY-MM-DD. */
export function validKeyLoginUntil(v: string): boolean {
  if (v === "") return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
export async function keyLoginUntil(db: any): Promise<string> {
  const row = (await db.select().from(schema.settings).where(eq(schema.settings.key, KEY_LOGIN_UNTIL_KEY)))[0];
  if (!row) return KEY_LOGIN_UNTIL_DEFAULT;
  const v = String(row.value ?? "").trim();
  return validKeyLoginUntil(v) ? v : KEY_LOGIN_UNTIL_DEFAULT;
}
/** True from 00:00 Beijing time (UTC+8) of `until` on. */
export function keyLoginClosedAt(until: string, t = now()): boolean {
  return !!until && t >= Date.parse(`${until}T00:00:00+08:00`);
}
/** The refusal reason once web key login is closed, else "". */
export async function keyLoginClosedReason(db: any): Promise<string> {
  const until = await keyLoginUntil(db);
  return keyLoginClosedAt(until) ? `key_login_closed: 从 ${until} 起不能再用密钥登录网页。请到合作伙伴登录页（${siteHost()}/#/partner）用账号 + 密码 + 验证器登录；还没设过密码的，第一次登录时密码填旧密钥` : "";
}
/** A request made by a web page (browsers send Origin on POST, and Sec-Fetch-Site); API clients send neither. */
export function fromBrowserPage(req: Request): boolean {
  return !!req.headers.get("sec-fetch-site") || /^https?:\/\//i.test(req.headers.get("origin") || "");
}

// ---------------------------------------------------------------------------
// Gate: setup state and step-up (server.ts calls this before every handler)
// ---------------------------------------------------------------------------
/** Actions a half-set-up account may still call. */
const SETUP_ALLOWED = new Set(["authLogin", "authMe", "authLogout", "authLogoutAll", "authSetupTotp", "authConfirmTotp", "authSetPassword", "authStepUp", "authKeyLoginInfo"]);
/** Money / key actions that need a TOTP within auth_step_up_minutes when done from a browser session. */
export const STEP_UP_ACTIONS = new Set([
  // refunds
  "refundOrder", "adminCreateRefund", "adminUpdateRefundStatus", "adminRefundCardRecord", "adminRefundGptSubscription",
  // 确认付款
  "confirmPaid", "confirmCardApplicationPaid", "confirmCardRechargePaid",
  // payouts and receiving accounts; a shop's own receiving set-up (全局核对第 3 条: 收款码、BBpay 和收款卡片、外部服务的钥匙)
  "paymentUploadAlipayQr", "adminPayCardSave", "adminPayConnect", "adminUpsertInstance",
  "adminSaveAlipayAccount", "adminSwitchAlipayAccount", "adminMarkSettlementPaid", "adminBatchMarkSettled", "agentConfirmSettlement",
  // key management
  "adminCreateKey", "adminRotateOwnerKey", "adminRevokeKey", "adminRegenerateWholesalerKey", "adminResetAgentKey", "adminSetTurnstileKeys",
  "adminCreateAiOperatorKey",
  // GPT 自动代充 (2026-10-28): lifting a pause lets money move again
  "adminGptAutoResume",
  // 合作伙伴自有域名 (2026-10-29): the Cloudflare key; an agent unbinding its domain
  "adminSetCfSaasKeys", "agentRemoveDomain",
  // (authSetPassword checks step-up itself: only when changing an existing password, never at first setup)
  "authSetOwnerPassword", "authResetOwnerTotp", "authAdminResetTotp", "authAdminLogoutAll",
  // legal documents (0100): publishing a new version of the terms, privacy or agent agreement
  "adminPublishLegalDocument",
  // 补归属: crediting an order to an agent creates commission (its dryRun preview does not need a code)
  "adminAssignOrderAgent",
  // 合作伙伴彻底删除 (2026-10-27): only for an agent with no history; its dryRun check does not need a code
  "adminDeleteAgent",
  // 推广员 (L6): money adjustments and the weekly payout list; a promoter's own payout account
  "adminAdjustPromoter", "adminForfeitPromoterCommission", "adminConfirmPayoutOverCap", "adminMarkPayoutLinePaid", "referralSetPayoutAccount",
  // 抽奖转盘 (L7): approving / voiding a prize, clearing a refund debt
  "adminLotteryDecide", "adminLotterySettleDebt",
  // 导出全部数据 (B 端清单第 2b 步): the whole shop with its 卡密 in clear
  "adminExportShopData",
]);
/** Settings that move money: changing them from a session is a step-up action too. */
// 地基 A: the settings that need a fresh TOTP come from the settings registry (stepUp: true)
const STEP_UP_SETTINGS = stepUpSettingKeys();

export function stepUpNeeded(actionName: string, args: Record<string, unknown>): boolean {
  if (actionName === "adminAssignOrderAgent" && args.dryRun === true) return false;
  if (actionName === "adminDeleteAgent" && args.dryRun === true) return false;
  if (STEP_UP_ACTIONS.has(actionName)) return true;
  // 单店版搬家: looking at what a file holds needs nothing, writing it into the shop needs a fresh code
  if (actionName === "adminImportShopPack" || actionName === "adminImportFakaBackup") return args.dryRun !== true;
  // AI 托管: saying yes to an AI's request is a refund or a confirmed payment by another door; saying no needs nothing
  if (actionName === "adminAiRequestDecide") return args.approve === true;
  // AI 运营密钥: stopping a key is one click; enabling it or widening it (expiry, IP, cap) needs a fresh code
  if (actionName === "adminUpdateAiOperatorKey") return !(args.disabled === true && args.expiresOn === undefined && args.ipAllowlist === undefined && args.dailyCap === undefined);
  return actionName === "adminUpdateSetting" && typeof args.key === "string" && STEP_UP_SETTINGS.has(args.key);
}
const STEP_UP_REASON = "step_up_required: 这个操作需要再输入一次动态验证码（authStepUp）";

function totpFresh(s: SessionInfo, minutes: number): boolean {
  return !!s.totpVerifiedAt && now() - s.totpVerifiedAt <= minutes * 60_000;
}

/**
 * Reusable step-up check for handlers: an explicit key (jobs, AI, tests) passes;
 * a session must have verified a TOTP within auth_step_up_minutes.
 */
export async function stepUp(ctx: Ctx, keyLike: string | undefined): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!keyLike || !isSessionToken(keyLike)) return { ok: true };
  const s = await sessionFromToken(dbOf(ctx), keyLike);
  if (!s) return { ok: false, reason: "not_logged_in: 登录已失效，请重新登录" };
  return totpFresh(s, await stepUpMinutes(dbOf(ctx))) ? { ok: true } : { ok: false, reason: STEP_UP_REASON };
}

/** Returns a refusal reason, or "" when the session may run this action. */
export async function sessionGate(db: any, auth: RequestAuth, actionName: string, args: Record<string, unknown>): Promise<string> {
  const s = auth.session;
  if (!s) return "";
  if (s.setupState && !SETUP_ALLOWED.has(actionName)) {
    return s.setupState === "password" ? "setup_required: 请先设置登录密码（authSetPassword），再绑定动态验证器" : "setup_required: 请先绑定动态验证器（authSetupTotp / authConfirmTotp），才能做其它操作";
  }
  if (stepUpNeeded(actionName, args) && !totpFresh(s, await stepUpMinutes(db))) return STEP_UP_REASON;
  return "";
}

// ---------------------------------------------------------------------------
// Identities and credentials
// ---------------------------------------------------------------------------
type Identity = { kind: IdentityKind; id: string; name: string; label: string; row: any };

const OWNER_IDENTITY_ID = "owner";
async function ownerIdentity(db: any): Promise<Identity | null> {
  const rows = (await db.select().from(schema.apiKeys).where(eq(schema.apiKeys.keyType, "owner"))) as (typeof schema.apiKeys.$inferSelect)[];
  const row = rows.find((r) => r.revoked !== 1);
  // one owner identity, whichever owner key row is current (keys get rotated, and more than one can exist)
  return row ? { kind: "owner", id: OWNER_IDENTITY_ID, name: row.name || "所有者", label: "owner", row } : null;
}
async function findIdentity(db: any, kind: IdentityKind, login: string): Promise<Identity | null> {
  const l = login.trim().toLowerCase();
  if (!l) return null;
  if (kind === "owner") return l === "owner" ? ownerIdentity(db) : null;
  if (kind === "agent") {
    const rows = (await db.select().from(schema.agents)) as (typeof schema.agents.$inferSelect)[];
    const a = rows.find((r) => r.status === "approved" && r.email.trim().toLowerCase() === l);
    return a ? { kind, id: String(a.id), name: a.name, label: a.email.trim(), row: a } : null;
  }
  if (kind === "promoter") {
    const p = promoterRow(db, "email_norm = ?", l);
    return p ? { kind, id: String(p.id), name: p.name || p.email, label: p.email, row: p } : null;
  }
  const rows = (await db.select().from(schema.wholesalers)) as (typeof schema.wholesalers.$inferSelect)[];
  const w = rows.find((r) => r.isActive === 1 && r.contact.trim().toLowerCase() === l);
  return w ? { kind, id: String(w.id), name: w.name, label: w.contact.trim(), row: w } : null;
}
async function identityById(db: any, kind: IdentityKind, id: string): Promise<Identity | null> {
  if (kind === "owner") { const o = await ownerIdentity(db); return o && o.id === id ? o : null; }
  if (kind === "agent") {
    const a = (await db.select().from(schema.agents).where(eq(schema.agents.id, Number(id))))[0];
    return a ? { kind, id, name: a.name, label: a.email.trim(), row: a } : null;
  }
  if (kind === "promoter") {
    const p = promoterRow(db, "id = ?", Number(id));
    return p ? { kind, id, name: p.name || p.email, label: p.email, row: p } : null;
  }
  const w = (await db.select().from(schema.wholesalers).where(eq(schema.wholesalers.id, Number(id))))[0];
  return w ? { kind, id, name: w.name, label: w.contact.trim(), row: w } : null;
}
const scopesOf = (kind: IdentityKind): string[] => (kind === "owner" ? [...ALL_SCOPES] : [kind]);

type Cred = typeof schema.authCredentials.$inferSelect;
async function getCred(db: any, kind: IdentityKind, id: string): Promise<Cred | undefined> {
  return (await db.select().from(schema.authCredentials).where(and(eq(schema.authCredentials.identityKind, kind), eq(schema.authCredentials.identityId, id))))[0];
}
async function setCred(db: any, kind: IdentityKind, id: string, patch: Partial<Cred>): Promise<void> {
  const existing = await getCred(db, kind, id);
  if (existing) await db.update(schema.authCredentials).set({ ...patch, updatedAt: now() }).where(and(eq(schema.authCredentials.identityKind, kind), eq(schema.authCredentials.identityId, id)));
  else await db.insert(schema.authCredentials).values({ identityKind: kind, identityId: id, ...patch, updatedAt: now() });
}

/** Checks a bound TOTP code and burns its step (no replay). */
async function useTotp(db: any, cred: Cred, code: string): Promise<boolean> {
  const secret = openSecret(cred.totpSecretEnc);
  if (!secret) return false;
  const step = totpMatchStep(secret, code);
  if (step === null || step <= cred.totpLastStep) return false;
  // claimed with a conditional update: two requests carrying the same code at the same moment cannot both pass
  const r = (await db.update(schema.authCredentials).set({ totpLastStep: step, updatedAt: now() })
    .where(and(eq(schema.authCredentials.identityKind, cred.identityKind), eq(schema.authCredentials.identityId, cred.identityId), lt(schema.authCredentials.totpLastStep, step))).run()) as { changes?: number } | undefined;
  return (r?.changes ?? 0) === 1;
}
async function startTotpSetup(db: any, ident: Identity): Promise<string> {
  const secret = newTotpSecret();
  await setCred(db, ident.kind, ident.id, { totpPendingEnc: sealSecret(secret), totpPendingAt: now() });
  return otpauthUrl(await issuer(db), ident.label, secret);
}

// ---------------------------------------------------------------------------
// Session rows
// ---------------------------------------------------------------------------
async function createSession(db: any, auth: RequestAuth, ident: Identity, setupState: SetupState, totpVerified: boolean): Promise<void> {
  if (auth.session) await db.update(schema.sessions).set({ revoked: 1 }).where(eq(schema.sessions.idHash, auth.session.idHash));
  const rawId = randomBytes(32).toString("base64url");
  const hours = await sessionHours(db);
  const t = now();
  await db.insert(schema.sessions).values({ idHash: hashId(rawId), identityKind: ident.kind, identityId: ident.id, scopes: ident.kind === "owner" ? "*" : scopesOf(ident.kind).join(","), setupState, totpVerifiedAt: totpVerified ? t : null, createdAt: t, expiresAt: t + hours * 3600_000, lastSeenAt: t, uaSummary: auth.ua, ipSummary: auth.ip.slice(0, 64), revoked: 0 });
  auth.setCookie = cookieHeader(rawId, hours * 3600);
  auth.cookieToken = rawId;
  auth.session = { idHash: hashId(rawId), kind: ident.kind, identityId: ident.id, scopes: scopesOf(ident.kind), setupState, totpVerifiedAt: totpVerified ? t : null, expiresAt: t + hours * 3600_000 };
}
async function revokeAll(db: any, kind: IdentityKind, id: string): Promise<number> {
  const r = (await db.update(schema.sessions).set({ revoked: 1 }).where(and(eq(schema.sessions.identityKind, kind), eq(schema.sessions.identityId, id), eq(schema.sessions.revoked, 0)))) as unknown as { changes?: number } | undefined;
  return r?.changes ?? 0;
}
async function patchSession(db: any, s: SessionInfo, patch: Partial<typeof schema.sessions.$inferInsert>): Promise<void> {
  await db.update(schema.sessions).set(patch).where(eq(schema.sessions.idHash, s.idHash));
  Object.assign(s, patch);
}
function logoutHere(auth: RequestAuth): void {
  auth.session = null;
  auth.setCookie = clearCookieHeader();
}

const NOT_LOGGED_IN = "not_logged_in: 还没登录或登录已失效";
function sessionOrNull(): { auth: RequestAuth; s: SessionInfo } | null {
  const auth = store.getStore();
  return auth && auth.session ? { auth, s: auth.session } : null;
}

// ---------------------------------------------------------------------------
// Actions (contract agreed with L2 on 2026-10-22)
// ---------------------------------------------------------------------------
const identityKind = z.enum(["owner", "agent", "wholesaler", "promoter"]);
const password = z.string().min(8, "密码至少 8 位").max(200);
const totpInput = z.string().min(6).max(8);

export const AuthActions = {
  /** Login: sets the session cookie. Rate-limited per IP in server.ts. */
  authLogin: defineAction({
    request: z.object({ identity: identityKind, login: z.string().min(1).max(200), password: z.string().min(1).max(200), totp: z.string().max(8).optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), needsTotp: z.boolean(), setup: z.enum(["", "password", "totp"]), setupTotp: z.object({ otpauthUrl: z.string() }).optional() }),
    async handler(ctx, args) {
      const db = dbOf(ctx);
      const auth = store.getStore();
      const fail = (reason: string, needsTotp = false) => ({ ok: false, reason, needsTotp, setup: "" as const });
      if (!auth) return fail("no_request: 只能从浏览器请求登录");
      const ident = await findIdentity(db, args.identity, args.login);
      if (!ident) {
        await audit(ctx, args.identity, "auth.login_failed", `${args.identity}:${args.login.slice(0, 80)}`, { reason: "no_such_login", ip: auth.ip }, { operatorType: args.identity, operatorId: "" });
        return fail("bad_login: 账号或密码不对");
      }
      const cred = await getCred(db, ident.kind, ident.id);
      let setup: SetupState = "";
      let totpVerified = false;
      if (!cred?.passwordHash) {
        if (ident.kind === "owner") return fail("password_not_set: 所有者还没有设置登录密码，请先用所有者密钥调用 authSetOwnerPassword");
        // a promoter opened by the admin sets the password on the sign-up page (email code); there is no old key
        if (ident.kind === "promoter") return fail("password_not_set: 请先在推广员注册页用邮箱验证码设置密码");
        // first login of an existing agent / wholesaler: the password is their old key
        const keyOk = ident.kind === "agent" ? !!(await verifySecretHash(ident.row.secretHash, args.password)) : (await wholesalerByKey(ctx, args.password))?.id === ident.row.id;
        if (!keyOk) {
          await audit(ctx, ident.kind, "auth.login_failed", `${ident.kind}:${ident.id}`, { reason: "bad_key", ip: auth.ip }, { operatorType: ident.kind, operatorId: ident.id });
          return fail("bad_login: 账号或密码不对");
        }
        setup = "password";
      } else {
        if (!(await Bun.password.verify(args.password, cred.passwordHash))) {
          await audit(ctx, ident.kind, "auth.login_failed", `${ident.kind}:${ident.id}`, { reason: "bad_password", ip: auth.ip }, { operatorType: ident.kind, operatorId: ident.id });
          return fail("bad_login: 账号或密码不对");
        }
        if (cred.totpSecretEnc) {
          const code = (args.totp ?? "").trim();
          if (!code) return fail("totp_required: 请输入动态验证码", true);
          if (!(await useTotp(db, cred, code))) {
            await audit(ctx, ident.kind, "auth.login_failed", `${ident.kind}:${ident.id}`, { reason: "bad_totp", ip: auth.ip }, { operatorType: ident.kind, operatorId: ident.id });
            return fail("bad_totp: 动态验证码不对或已经用过", true);
          }
          totpVerified = true;
        } else {
          setup = "totp";
        }
      }
      await createSession(db, auth, ident, setup, totpVerified);
      const setupTotp = setup === "totp" ? { otpauthUrl: await startTotpSetup(db, ident) } : undefined;
      await audit(ctx, ident.kind, "auth.login", `${ident.kind}:${ident.id}`, { setup, ip: auth.ip, ua: auth.ua }, { operatorType: ident.kind, operatorId: ident.id });
      return { ok: true, reason: "ok", needsTotp: false, setup, setupTotp };
    },
  }),

  /** Public: until when partners may still open the web portal with their old key ("" = no end date). */
  authKeyLoginInfo: defineAction({
    request: z.object({}),
    response: z.object({ ok: z.boolean(), reason: z.string(), until: z.string(), open: z.boolean() }),
    async handler(ctx) {
      const until = await keyLoginUntil(dbOf(ctx));
      return { ok: true, reason: "ok", until, open: !keyLoginClosedAt(until) };
    },
  }),

  authMe: defineAction({
    request: z.object({}),
    response: z.object({ ok: z.boolean(), reason: z.string(), identity: z.string(), name: z.string(), login: z.string(), scopes: z.array(z.string()), totpBound: z.boolean(), setup: z.enum(["", "password", "totp"]), stepUpUntil: z.number().nullable(), expiresAt: z.number().nullable() }),
    async handler(ctx) {
      const cur = sessionOrNull();
      const empty = { ok: false, identity: "", name: "", login: "", scopes: [] as string[], totpBound: false, setup: "" as const, stepUpUntil: null, expiresAt: null };
      if (!cur) return { ...empty, reason: NOT_LOGGED_IN };
      const db = dbOf(ctx);
      const ident = await identityById(db, cur.s.kind, cur.s.identityId);
      if (!ident) return { ...empty, reason: NOT_LOGGED_IN };
      const cred = await getCred(db, cur.s.kind, cur.s.identityId);
      const minutes = await stepUpMinutes(db);
      return { ok: true, reason: "ok", identity: cur.s.kind, name: ident.name, login: ident.label, scopes: scopesOf(cur.s.kind), totpBound: !!cred?.totpSecretEnc, setup: cur.s.setupState, stepUpUntil: cur.s.totpVerifiedAt ? cur.s.totpVerifiedAt + minutes * 60_000 : null, expiresAt: cur.s.expiresAt };
    },
  }),

  authLogout: defineAction({
    request: z.object({}),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx) {
      const cur = sessionOrNull();
      if (cur) {
        await dbOf(ctx).update(schema.sessions).set({ revoked: 1 }).where(eq(schema.sessions.idHash, cur.s.idHash));
        await audit(ctx, cur.s.kind, "auth.logout", `${cur.s.kind}:${cur.s.identityId}`, {}, { operatorType: cur.s.kind, operatorId: cur.s.identityId });
        logoutHere(cur.auth);
      } else {
        const auth = store.getStore();
        if (auth) auth.setCookie = clearCookieHeader();
      }
      return { ok: true, reason: "ok" };
    },
  }),

  /** Kicks every logged-in device of this account (this one included). */
  authLogoutAll: defineAction({
    request: z.object({}),
    response: z.object({ ok: z.boolean(), reason: z.string(), revoked: z.number() }),
    async handler(ctx) {
      const cur = sessionOrNull();
      if (!cur) return { ok: false, reason: NOT_LOGGED_IN, revoked: 0 };
      const revoked = await revokeAll(dbOf(ctx), cur.s.kind, cur.s.identityId);
      await audit(ctx, cur.s.kind, "auth.logout_all", `${cur.s.kind}:${cur.s.identityId}`, { revoked }, { operatorType: cur.s.kind, operatorId: cur.s.identityId });
      logoutHere(cur.auth);
      return { ok: true, reason: "ok", revoked };
    },
  }),

  /** Starts (or restarts) TOTP binding; pending until authConfirmTotp. Re-binding an already bound TOTP needs a fresh code first. */
  authSetupTotp: defineAction({
    request: z.object({}),
    response: z.object({ ok: z.boolean(), reason: z.string(), otpauthUrl: z.string() }),
    async handler(ctx) {
      const cur = sessionOrNull();
      if (!cur) return { ok: false, reason: NOT_LOGGED_IN, otpauthUrl: "" };
      if (cur.s.setupState === "password") return { ok: false, reason: "setup_required: 请先设置登录密码", otpauthUrl: "" };
      const db = dbOf(ctx);
      const cred = await getCred(db, cur.s.kind, cur.s.identityId);
      if (cred?.totpSecretEnc && !totpFresh(cur.s, await stepUpMinutes(db))) return { ok: false, reason: STEP_UP_REASON, otpauthUrl: "" };
      const ident = await identityById(db, cur.s.kind, cur.s.identityId);
      if (!ident) return { ok: false, reason: NOT_LOGGED_IN, otpauthUrl: "" };
      return { ok: true, reason: "ok", otpauthUrl: await startTotpSetup(db, ident) };
    },
  }),

  authConfirmTotp: defineAction({
    request: z.object({ code: totpInput }),
    // newOwnerKey: a hosted shop's owner who has just finished setting up (password + authenticator) gets a new owner key, shown once
    response: z.object({ ok: z.boolean(), reason: z.string(), newOwnerKey: z.string().optional() }),
    async handler(ctx, args) {
      const cur = sessionOrNull();
      if (!cur) return { ok: false, reason: NOT_LOGGED_IN };
      const db = dbOf(ctx);
      const cred = await getCred(db, cur.s.kind, cur.s.identityId);
      const pending = openSecret(cred?.totpPendingEnc);
      if (!cred || !pending) return { ok: false, reason: "no_pending_totp: 请先调用 authSetupTotp 拿二维码" };
      const step = totpMatchStep(pending, args.code);
      if (step === null) return { ok: false, reason: "bad_totp: 动态验证码不对，请看验证器里最新的 6 位数字" };
      await setCred(db, cur.s.kind, cur.s.identityId, { totpSecretEnc: cred.totpPendingEnc, totpBoundAt: now(), totpPendingEnc: "", totpPendingAt: null, totpLastStep: step });
      await patchSession(db, cur.s, { setupState: "", totpVerifiedAt: now() });
      await audit(ctx, cur.s.kind, "auth.totp_bound", `${cur.s.kind}:${cur.s.identityId}`, { ip: cur.auth.ip }, { operatorType: cur.s.kind, operatorId: cur.s.identityId });
      // 全局核对第 3 条 (2026-11-05): the owner key in the set-up email opens everything without a password or a code. Once a
      // hosted shop's owner has a password and an authenticator, that key is replaced: the new one is shown here once (for a lost
      // phone or password), the emailed one stops working.
      const replacedBefore = !!(await db.select().from(schema.settings).where(eq(schema.settings.key, "owner_key_replaced_at")))[0]?.value;
      if (cur.s.kind === "owner" && isHostedShop() && !cred.totpSecretEnc && cred.passwordHash && !replacedBefore) {
        const rows = await db.select().from(schema.apiKeys).where(eq(schema.apiKeys.keyType, "owner"));
        const owner = rows.find((r) => r.revoked !== 1);
        if (owner) {
          const plain = `sk-owner-${randomBytes(18).toString("base64url")}`;
          await db.update(schema.apiKeys).set({ keyHash: await secretHash(plain) }).where(eq(schema.apiKeys.id, owner.id));
          // once only: after a lost authenticator is reset with this key, binding again must not take it away
          await db.insert(schema.settings).values({ key: "owner_key_replaced_at", value: String(now()) }).onConflictDoUpdate({ target: schema.settings.key, set: { value: String(now()) } });
          await audit(ctx, "owner", "auth.owner_key_replaced_after_setup", `key:${owner.id}`, { ip: cur.auth.ip }, { operatorType: "owner", operatorId: cur.s.identityId });
          return { ok: true, reason: "ok", newOwnerKey: plain };
        }
      }
      return { ok: true, reason: "ok" };
    },
  }),

  /** Fresh TOTP for a step-up action (refund, 确认付款, payout / receiving account, keys). */
  authStepUp: defineAction({
    request: z.object({ code: totpInput }),
    response: z.object({ ok: z.boolean(), reason: z.string(), validUntil: z.number() }),
    async handler(ctx, args) {
      const cur = sessionOrNull();
      if (!cur) return { ok: false, reason: NOT_LOGGED_IN, validUntil: 0 };
      const db = dbOf(ctx);
      const cred = await getCred(db, cur.s.kind, cur.s.identityId);
      if (!cred?.totpSecretEnc) return { ok: false, reason: "totp_not_bound: 还没绑定动态验证器", validUntil: 0 };
      if (!(await useTotp(db, cred, args.code))) {
        await audit(ctx, cur.s.kind, "auth.step_up_failed", `${cur.s.kind}:${cur.s.identityId}`, { ip: cur.auth.ip }, { operatorType: cur.s.kind, operatorId: cur.s.identityId });
        return { ok: false, reason: "bad_totp: 动态验证码不对或已经用过", validUntil: 0 };
      }
      const t = now();
      await patchSession(db, cur.s, { totpVerifiedAt: t });
      return { ok: true, reason: "ok", validUntil: t + (await stepUpMinutes(db)) * 60_000 };
    },
  }),

  /** Agent / wholesaler sets or changes their own password (first login: no current password yet). */
  authSetPassword: defineAction({
    request: z.object({ password, currentPassword: z.string().max(200).optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), setup: z.enum(["", "password", "totp"]), setupTotp: z.object({ otpauthUrl: z.string() }).optional() }),
    async handler(ctx, args) {
      const cur = sessionOrNull();
      if (!cur) return { ok: false, reason: NOT_LOGGED_IN, setup: "" as const };
      const db = dbOf(ctx);
      const cred = await getCred(db, cur.s.kind, cur.s.identityId);
      if (cred?.passwordHash) {
        if (!(await Bun.password.verify(args.currentPassword ?? "", cred.passwordHash))) return { ok: false, reason: "bad_password: 当前密码不对", setup: cur.s.setupState };
        if (!totpFresh(cur.s, await stepUpMinutes(db))) return { ok: false, reason: STEP_UP_REASON, setup: cur.s.setupState };
      }
      await setCred(db, cur.s.kind, cur.s.identityId, { passwordHash: await Bun.password.hash(args.password), passwordSetAt: now() });
      let setup: SetupState = cur.s.setupState;
      let setupTotp: { otpauthUrl: string } | undefined;
      if (setup === "password") {
        setup = cred?.totpSecretEnc ? "" : "totp";
        await patchSession(db, cur.s, { setupState: setup });
        if (setup === "totp") {
          const ident = await identityById(db, cur.s.kind, cur.s.identityId);
          if (ident) setupTotp = { otpauthUrl: await startTotpSetup(db, ident) };
        }
      }
      await audit(ctx, cur.s.kind, "auth.password_set", `${cur.s.kind}:${cur.s.identityId}`, { ip: cur.auth.ip }, { operatorType: cur.s.kind, operatorId: cur.s.identityId });
      return { ok: true, reason: "ok", setup, setupTotp };
    },
  }),

  /** Owner sets (first time) or resets the owner login password with the owner API key. */
  authSetOwnerPassword: defineAction({
    request: z.object({ apiKey: z.string().min(4), password }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "keys:manage", "authSetOwnerPassword", "owner_password");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有所有者密钥可以设置所有者密码" };
      const db = dbOf(ctx);
      const id = OWNER_IDENTITY_ID;
      const had = !!(await getCred(db, "owner", id))?.passwordHash;
      await setCred(db, "owner", id, { passwordHash: await Bun.password.hash(args.password), passwordSetAt: now() });
      if (had) await revokeAll(db, "owner", id);
      await audit(ctx, "owner", had ? "auth.owner_password_reset" : "auth.owner_password_set", `owner:${id}`, {}, { operatorType: "owner", operatorId: id });
      return { ok: true, reason: "ok" };
    },
  }),

  /** Owner lost the authenticator: owner key typed twice (ownerReauth) clears the TOTP; next login binds a new one. */
  authResetOwnerTotp: defineAction({
    request: z.object({ apiKey: z.string().min(4), confirmKey: z.string().default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await ownerReauth(ctx, args.apiKey, args.confirmKey, "authResetOwnerTotp", "owner_totp");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = dbOf(ctx);
      const id = OWNER_IDENTITY_ID;
      await setCred(db, "owner", id, { totpSecretEnc: "", totpBoundAt: null, totpPendingEnc: "", totpPendingAt: null, totpLastStep: 0 });
      const revoked = await revokeAll(db, "owner", id);
      await audit(ctx, "owner", "auth.owner_totp_reset", `owner:${id}`, { revoked }, { operatorType: "owner", operatorId: id });
      return { ok: true, reason: "ok" };
    },
  }),

  /** Admin resets an agent's / wholesaler's TOTP (and optionally password); their sessions are revoked; audited. */
  authAdminResetTotp: defineAction({
    request: z.object({ apiKey: z.string().min(4), identity: z.enum(["agent", "wholesaler", "promoter"]), id: z.number().int().positive(), resetPassword: z.boolean().default(false), reason: z.string().max(200).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "keys:manage", "authAdminResetTotp", `${args.identity}:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = dbOf(ctx);
      const ident = await identityById(db, args.identity, String(args.id));
      if (!ident) return { ok: false, reason: "not_found: 没有这个账号" };
      await setCred(db, ident.kind, ident.id, { totpSecretEnc: "", totpBoundAt: null, totpPendingEnc: "", totpPendingAt: null, totpLastStep: 0, ...(args.resetPassword ? { passwordHash: "", passwordSetAt: null } : {}) });
      const revoked = await revokeAll(db, ident.kind, ident.id);
      await audit(ctx, auth.caller.operatorType, "auth.totp_reset_by_admin", `${ident.kind}:${ident.id}`, { resetPassword: args.resetPassword, reason: args.reason, revoked, keyId: auth.caller.row.id }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok" };
    },
  }),

  /** Admin kicks every device of an agent / wholesaler. */
  authAdminLogoutAll: defineAction({
    request: z.object({ apiKey: z.string().min(4), identity: z.enum(["agent", "wholesaler", "promoter"]), id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), revoked: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "keys:manage", "authAdminLogoutAll", `${args.identity}:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, revoked: 0 };
      const revoked = await revokeAll(dbOf(ctx), args.identity, String(args.id));
      await audit(ctx, auth.caller.operatorType, "auth.logout_all_by_admin", `${args.identity}:${args.id}`, { revoked, keyId: auth.caller.row.id }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok", revoked };
    },
  }),
} satisfies ActionsModule;

export const AUTH_ACTION_NAMES = Object.keys(AuthActions);
