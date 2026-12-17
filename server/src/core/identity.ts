// 地基 A · 账号和身份 (统一规范 第 11 条).
//
// One person = one account (by email); an account can hold several identities
// (agent / wholesaler / promoter). Which identities may NOT be held together is
// written here and nowhere else (EXCLUSIVE). samePerson() is the one test
// "are these two the same person" (email / account, device, IP, payout account)
// that features use for self-dealing checks (a promoter buying through their
// own link, an agent paying commission to themselves, …).
//
// Sessions, the login TOTP and step-up stay in auth.ts (L3); this module adds
// only the breaker's own TOTP (熔断专用, separate seed, 10 backup codes) and
// uses the same TOTP primitive (totp.ts) and the same sealing (plugins/secrets).
import { createHash, randomBytes } from "node:crypto";
import type { Ctx } from "../space-sdk";
import { openSecret, sealSecret } from "../plugins/secrets";
import { newTotpSecret, otpauthUrl, totpMatchStep } from "../totp";
import { siteName } from "./brand";
import { auditRow, now, sq, tx } from "./db";

export const IDENTITY_KINDS = ["agent", "wholesaler", "promoter"] as const;
export type IdentityKindX = (typeof IDENTITY_KINDS)[number];

/** Pairs that one account can never hold at the same time. */
export const EXCLUSIVE: readonly (readonly [IdentityKindX, IdentityKindX])[] = [["agent", "promoter"]];
const EXCLUSIVE_REASON: Record<string, string> = {
  "agent|promoter": "identity_conflict: 合作伙伴不能同时当推广员",
  "promoter|agent": "identity_conflict: 推广员不能同时当合作伙伴",
};

export const normEmail = (e: string | null | undefined) => (e ?? "").trim().toLowerCase();

export function accountIdFor(ctx: Ctx, email: string, create = true): number | null {
  const em = normEmail(email);
  if (!em) return null;
  const db = sq(ctx);
  const row = db.query("SELECT id FROM accounts WHERE email_norm = ?").get(em) as { id: number } | null;
  if (row) return row.id;
  if (!create) return null;
  db.query("INSERT OR IGNORE INTO accounts (email_norm, created_at) VALUES (?, ?)").run(em, now());
  return (db.query("SELECT id FROM accounts WHERE email_norm = ?").get(em) as { id: number }).id;
}

export type IdentityRow = { id: number; account_id: number; kind: IdentityKindX; ref_id: string; status: string };
export function identitiesOf(ctx: Ctx, accountId: number): IdentityRow[] {
  return sq(ctx).query("SELECT id, account_id, kind, ref_id, status FROM account_identities WHERE account_id = ? AND status = 'active'").all(accountId) as IdentityRow[];
}
export function accountOfIdentity(ctx: Ctx, kind: IdentityKindX, refId: string | number): number | null {
  const row = sq(ctx).query("SELECT account_id FROM account_identities WHERE kind = ? AND ref_id = ?").get(kind, String(refId)) as { account_id: number } | null;
  return row?.account_id ?? null;
}

/** "" when the account may take this identity, else the refusal. */
export function identityConflict(ctx: Ctx, accountId: number, kind: IdentityKindX): string {
  for (const held of identitiesOf(ctx, accountId)) {
    for (const [a, b] of EXCLUSIVE) {
      if ((held.kind === a && kind === b) || (held.kind === b && kind === a)) return EXCLUSIVE_REASON[`${kind}|${held.kind}`] ?? `identity_conflict: ${held.kind} 和 ${kind} 不能同时持有`;
    }
  }
  return "";
}

/** Attach an identity to the account of `email` (creating the account). Refuses a forbidden combination. */
export function attachIdentity(ctx: Ctx, opts: { email: string; kind: IdentityKindX; refId: string | number }): { ok: true; accountId: number } | { ok: false; reason: string } {
  return tx(ctx, () => {
    const accountId = accountIdFor(ctx, opts.email);
    if (accountId === null) return { ok: false as const, reason: "email_required: 需要邮箱才能建账号" };
    const existing = accountOfIdentity(ctx, opts.kind, opts.refId);
    if (existing !== null) return { ok: true as const, accountId: existing };
    const why = identityConflict(ctx, accountId, opts.kind);
    if (why) return { ok: false as const, reason: why };
    sq(ctx).query("INSERT INTO account_identities (account_id, kind, ref_id, status, created_at) VALUES (?, ?, ?, 'active', ?)").run(accountId, opts.kind, String(opts.refId), now());
    return { ok: true as const, accountId };
  });
}
/** Boot-time catch-up: every agent / wholesaler with an email has its identity row (idempotent). */
export function syncIdentities(ctx: Ctx): { attached: number; conflicts: number } {
  let attached = 0, conflicts = 0;
  const db = sq(ctx);
  const rows = [
    ...(db.query("SELECT CAST(id AS TEXT) AS id, email FROM agents WHERE trim(email) != ''").all() as { id: string; email: string }[]).map((r) => ({ ...r, kind: "agent" as const })),
    ...(db.query("SELECT CAST(id AS TEXT) AS id, contact AS email FROM wholesalers WHERE contact LIKE '%@%'").all() as { id: string; email: string }[]).map((r) => ({ ...r, kind: "wholesaler" as const })),
  ];
  for (const r of rows) {
    if (accountOfIdentity(ctx, r.kind, r.id) !== null) continue;
    const res = attachIdentity(ctx, { email: r.email, kind: r.kind, refId: r.id });
    if (res.ok) attached++; else conflicts++;
  }
  return { attached, conflicts };
}

// ---- samePerson --------------------------------------------------------------------------------

export type PersonClues = { email?: string | null; device?: string | null; ip?: string | null; payoutAccountHash?: string | null; accountId?: number | null };
/** Two sets of clues: the same person when any one strong clue matches. `by` says which. */
export function samePerson(ctx: Ctx, a: PersonClues, b: PersonClues): { same: boolean; by: string[] } {
  const by: string[] = [];
  const ea = normEmail(a.email), eb = normEmail(b.email);
  if (ea && eb && ea === eb) by.push("email");
  const accA = a.accountId ?? (ea ? accountIdFor(ctx, ea, false) : null);
  const accB = b.accountId ?? (eb ? accountIdFor(ctx, eb, false) : null);
  if (accA !== null && accB !== null && accA === accB && !by.includes("email")) by.push("account");
  if (a.device && b.device && a.device.trim() && a.device.trim() === b.device.trim()) by.push("device");
  if (a.ip && b.ip && a.ip.trim() && a.ip.trim() === b.ip.trim()) by.push("ip");
  if (a.payoutAccountHash && b.payoutAccountHash && a.payoutAccountHash === b.payoutAccountHash) by.push("payout_account");
  return { same: by.length > 0, by };
}

// ---- 熔断专用 TOTP (breaker TOTP) ----------------------------------------------------------------

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
type BreakerTotpRow = { secret_enc: string; pending_enc: string; bound_at: number | null; last_step: number; backup_hashes: string };
function row(ctx: Ctx): BreakerTotpRow | null {
  return sq(ctx).query("SELECT secret_enc, pending_enc, bound_at, last_step, backup_hashes FROM breaker_totp WHERE id = 1").get() as BreakerTotpRow | null;
}
export function breakerTotpBound(ctx: Ctx): boolean {
  return !!row(ctx)?.bound_at;
}
/**
 * Start (or restart) the breaker TOTP: a new pending seed and 10 backup codes.
 * The caller (owner entrance, after its own step-up) shows the QR and the codes once.
 */
export function breakerTotpSetup(ctx: Ctx): { otpauthUrl: string; backupCodes: string[] } {
  const secret = newTotpSecret();
  const codes = Array.from({ length: 10 }, () => randomBytes(5).toString("hex"));
  sq(ctx).query("INSERT INTO breaker_totp (id, pending_enc, backup_hashes, updated_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET pending_enc = excluded.pending_enc, backup_hashes = excluded.backup_hashes, updated_at = excluded.updated_at")
    .run(sealSecret(secret), JSON.stringify(codes.map(sha)), now());
  auditRow(ctx, "owner", "breaker.totp_setup_started", "breaker_totp", {}, { operatorType: "owner" });
  // 后台重整第 7 步：店主手机验证器里这一条叫「店名 紧急停止」（以前绑的叫「店名 熔断」，照样能用）
  return { otpauthUrl: otpauthUrl(`${siteName(ctx)} 紧急停止`, "owner", secret), backupCodes: codes };
}
/** Confirm the pending seed with a code from the phone: it becomes the breaker TOTP. */
export function breakerTotpConfirm(ctx: Ctx, code: string): boolean {
  const r = row(ctx);
  const pending = r ? openSecret(r.pending_enc) : "";
  if (!pending) return false;
  const step = totpMatchStep(pending, code.trim());
  if (step === null) return false;
  sq(ctx).query("UPDATE breaker_totp SET secret_enc = pending_enc, pending_enc = '', bound_at = ?, last_step = ?, updated_at = ? WHERE id = 1").run(now(), step, now());
  auditRow(ctx, "owner", "breaker.totp_bound", "breaker_totp", {}, { operatorType: "owner" });
  return true;
}
/** A breaker TOTP code (each 30 s step works once) or a backup code (works once). */
export function verifyBreakerTotp(ctx: Ctx, code: string): boolean {
  const c = code.trim();
  return tx(ctx, () => {
    const r = row(ctx);
    if (!r?.bound_at) return false;
    const secret = openSecret(r.secret_enc);
    if (/^\d{6}$/.test(c) && secret) {
      const step = totpMatchStep(secret, c);
      if (step !== null && step > r.last_step) {
        sq(ctx).query("UPDATE breaker_totp SET last_step = ?, updated_at = ? WHERE id = 1").run(step, now());
        return true;
      }
      return false;
    }
    let hashes: string[] = [];
    try { hashes = JSON.parse(r.backup_hashes) as string[]; } catch { hashes = []; }
    const h = sha(c.toLowerCase());
    if (!hashes.includes(h)) return false;
    sq(ctx).query("UPDATE breaker_totp SET backup_hashes = ?, updated_at = ? WHERE id = 1").run(JSON.stringify(hashes.filter((x) => x !== h)), now());
    auditRow(ctx, "owner", "breaker.backup_code_used", "breaker_totp", { left: hashes.length - 1 }, { operatorType: "owner" });
    return true;
  });
}
