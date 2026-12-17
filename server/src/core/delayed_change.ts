// 地基 B · 延迟生效 + 收款账号表 (统一规范 第 10 条).
//
// Every change of an account money goes OUT to (a payout / receiving account:
// agent settlement account, promoter / lottery payout account, USDT receiving
// address, agent self-collection details) goes through one flow:
//   1. the requester has just passed a fresh TOTP (the caller checks it: auth.ts
//      stepUp for browser sessions, or ownerReauth);
//   2. an email goes to BOTH the old and the new address (or the owner) and an
//      alert to the owner (never throttled);
//   3. it takes effect 24 h later (delayed_changes.effective_at); until then
//      the old account stays in use;
//   4. the owner can release it early, anyone allowed can revoke it;
//   5. every step is audited.
// The applier for each kind is registered by the line that owns it
// (registerDelayedApplier); the jobs tick applies what is due (applyDueChanges).
//
// receiving_accounts keeps every account ever used, as a keyed hash, so
// "is this account already used by somebody else?" is answered here only
// (accountUsedByOthers).
import { createHmac } from "node:crypto";
import type { Ctx } from "../space-sdk";
import { openSecret, sealSecret } from "../plugins/secrets";
import { auditRow, now, randomId, settingRaw, sq, tx } from "./db";
import { emit as emitAlert, mainSilenced } from "./alerts";

export const DELAY_MS = 24 * 3600_000;

export type ReceivingKind = "alipay" | "wechat" | "bank" | "usdt_evm" | "other"; // no TRC20 (owner, 2026-10-30)
export type OwnerRef = { kind: "agent" | "promoter" | "platform" | "lottery" | "wholesaler"; id: string | number };

/** Normalise and hash an account number for duplicate checks (never stored in clear here). */
export function accountHash(kind: ReceivingKind, account: string): string {
  const norm = kind.startsWith("usdt") ? account.trim().toLowerCase() : account.replace(/[\s-]/g, "").toLowerCase();
  const key = process.env.SA_ENCRYPTION_KEY || process.env.SA_PEPPER_SECRET || "aiqq-receiving-accounts";
  return `ra1:${createHmac("sha256", key).update(`${kind}|${norm}`).digest("hex")}`;
}
const mask = (s: string) => (s.length > 10 ? `${s.slice(0, 4)}…${s.slice(-4)}` : s.replace(/.(?=.{2})/g, "•"));

/** Other owners that use (or used, within 30 days) the same account. */
export function accountUsedByOthers(ctx: Ctx, kind: ReceivingKind, account: string, owner: OwnerRef): { ownerKind: string; ownerId: string; status: string }[] {
  return sq(ctx).query("SELECT owner_kind AS ownerKind, owner_id AS ownerId, status FROM receiving_accounts WHERE account_hash = ? AND NOT (owner_kind = ? AND owner_id = ?) AND (status IN ('active','pending') OR retired_at > ?)")
    .all(accountHash(kind, account), owner.kind, String(owner.id), now() - 30 * 86400_000) as { ownerKind: string; ownerId: string; status: string }[];
}
export function activeAccount(ctx: Ctx, owner: OwnerRef, purpose: string): { id: number; kind: ReceivingKind; account: string; label: string } | null {
  const r = sq(ctx).query("SELECT id, kind, account_enc, label FROM receiving_accounts WHERE owner_kind = ? AND owner_id = ? AND purpose = ? AND status = 'active' ORDER BY id DESC LIMIT 1")
    .get(owner.kind, String(owner.id), purpose) as { id: number; kind: ReceivingKind; account_enc: string; label: string } | null;
  return r ? { id: r.id, kind: r.kind, account: openSecret(r.account_enc), label: r.label } : null;
}

// ---- delayed changes ---------------------------------------------------------------------------

export type DelayedRow = { id: string; kind: string; owner_kind: string; owner_id: string; payload_enc: string; summary: string; requested_by: string; requested_at: number; effective_at: number; status: "pending" | "applied" | "revoked" | "failed"; applied_at: number | null; released_early_by: string; revoked_by: string; revoke_reason: string };
type Applier = (ctx: Ctx, payload: Record<string, unknown>, row: DelayedRow) => Promise<void> | void;
const appliers = new Map<string, Applier>();
/** The line that owns a kind of change says how to apply it when it becomes due. */
export function registerDelayedApplier(kind: string, fn: Applier): void {
  appliers.set(kind, fn);
}

type Mailer = (ctx: Ctx, to: string, subject: string, body: string) => Promise<void>;
let mailer: Mailer | null = null;
/** actions.ts registers how these notices are emailed (emitEmail, a "must" tier). */
export function setDelayedChangeMailer(fn: Mailer): void {
  mailer = fn;
}

export type ChangeRequest = {
  /** e.g. "receiving_account", "usdt_address", "agent_self_collect" */
  kind: string;
  owner: OwnerRef;
  /** what to apply (sealed at rest) */
  payload: Record<string, unknown>;
  /** one plain line for emails and the admin list (no full account numbers) */
  summary: string;
  requestedBy: string;
  /** the caller has checked a fresh TOTP (step-up) for this request */
  totpVerified: boolean;
  /** addresses to notify: the old and the new contact email (the owner gets the alert anyway) */
  notify: string[];
  /** the owner alert's subject (default: a generic 「收款账号修改申请」), the request's id added: one alert per request, and the
 * 总控台 relay's 10-minute same-subject dedupe never swallows the alert of a second request */
  alertSubject?: string;
};

/** Ask for a change; it applies 24 h later unless revoked (or released early by the owner). */
export async function requestDelayedChange(ctx: Ctx, req: ChangeRequest): Promise<{ ok: true; id: string; effectiveAt: number } | { ok: false; reason: string }> {
  if (!req.totpVerified) return { ok: false, reason: "step_up_required: 改收款账号要先输入动态验证码" };
  const id = randomId("CHG", 10);
  const effectiveAt = now() + DELAY_MS;
  sq(ctx).query(`INSERT INTO delayed_changes (id, kind, owner_kind, owner_id, payload_enc, summary, requested_by, requested_at, effective_at, status, applied_at, released_early_by, revoked_by, revoke_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, '', '', '')`).run(id, req.kind, req.owner.kind, String(req.owner.id), sealSecret(JSON.stringify(req.payload)), req.summary.slice(0, 300), req.requestedBy, now(), effectiveAt);
  auditRow(ctx, req.requestedBy, "delayed_change.requested", id, { kind: req.kind, owner: req.owner, summary: req.summary, effectiveAt }, { operatorType: req.owner.kind, operatorId: req.requestedBy });
  const when = new Date(effectiveAt + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
  const body = `${req.summary}\n生效时间（北京时间）：${when}\n在此之前继续使用原来的账号。不是你本人操作请立刻联系客服撤销。`;
  // out from the old AI基地 sender as a third copy of one change.
  if (!mainSilenced(ctx)) {
    for (const to of new Set(req.notify.map((e) => e.trim().toLowerCase()).filter(Boolean))) {
      try { await mailer?.(ctx, to, "【AI基地】收款账号修改申请（24 小时后生效）", body); } catch (e) { console.error("[delayed] mail failed:", e); }
    }
  }
  await emitAlert(ctx, "receiving_account_change", { subject: req.alertSubject ? `${req.alertSubject} ${id}` : `【AI基地】收款账号修改申请 ${req.owner.kind}:${req.owner.id}`, body: `${body}\n申请编号：${id}。可在后台提前放行或撤销。不是你本人操作请立刻撤销。` });
  return { ok: true, id, effectiveAt };
}

export function delayedChange(ctx: Ctx, id: string): DelayedRow | null {
  return sq(ctx).query("SELECT * FROM delayed_changes WHERE id = ?").get(id) as DelayedRow | null;
}
export function pendingChanges(ctx: Ctx, owner?: OwnerRef): DelayedRow[] {
  return (owner
    ? sq(ctx).query("SELECT * FROM delayed_changes WHERE status = 'pending' AND owner_kind = ? AND owner_id = ? ORDER BY requested_at").all(owner.kind, String(owner.id))
    : sq(ctx).query("SELECT * FROM delayed_changes WHERE status = 'pending' ORDER BY requested_at").all()) as DelayedRow[];
}

async function applyOne(ctx: Ctx, row: DelayedRow): Promise<boolean> {
  const fn = appliers.get(row.kind);
  if (!fn) return false;
  // claim first: a change is applied once
  if (sq(ctx).query("UPDATE delayed_changes SET status = 'applied', applied_at = ? WHERE id = ? AND status = 'pending'").run(now(), row.id).changes !== 1) return false;
  try {
    let payload: Record<string, unknown> = {};
    try { payload = JSON.parse(openSecret(row.payload_enc) || "{}") as Record<string, unknown>; } catch { payload = {}; }
    await fn(ctx, payload, row);
    auditRow(ctx, "system", "delayed_change.applied", row.id, { kind: row.kind, owner: `${row.owner_kind}:${row.owner_id}` }, { operatorType: "system" });
    return true;
  } catch (e) {
    sq(ctx).query("UPDATE delayed_changes SET status = 'failed' WHERE id = ?").run(row.id);
    auditRow(ctx, "system", "delayed_change.failed", row.id, { error: e instanceof Error ? e.message : String(e) }, { operatorType: "system" });
    return false;
  }
}
/** Jobs tick: apply what is due. */
export async function applyDueChanges(ctx: Ctx): Promise<number> {
  const due = sq(ctx).query("SELECT * FROM delayed_changes WHERE status = 'pending' AND effective_at <= ?").all(now()) as DelayedRow[];
  let n = 0;
  for (const r of due) if (await applyOne(ctx, r)) n++;
  return n;
}
/** The owner lets it take effect now. */
export async function releaseEarly(ctx: Ctx, id: string, by: string): Promise<boolean> {
  const row = delayedChange(ctx, id);
  if (!row || row.status !== "pending") return false;
  sq(ctx).query("UPDATE delayed_changes SET released_early_by = ? WHERE id = ?").run(by, id);
  auditRow(ctx, by, "delayed_change.released_early", id, { kind: row.kind }, { operatorType: "owner", operatorId: by });
  return applyOne(ctx, { ...row, released_early_by: by });
}
/** Stop it before it takes effect. */
export function revokeChange(ctx: Ctx, id: string, by: string, reason: string): boolean {
  const ok = sq(ctx).query("UPDATE delayed_changes SET status = 'revoked', revoked_by = ?, revoke_reason = ? WHERE id = ? AND status = 'pending'").run(by, reason.slice(0, 300), id).changes === 1;
  if (ok) auditRow(ctx, by, "delayed_change.revoked", id, { reason }, { operatorType: by === "owner" ? "owner" : "system", operatorId: by });
  return ok;
}

// ---- the built-in applier: a receiving account ---------------------------------------------------

/** Ask to set the receiving account of an owner for a purpose (e.g. "settlement", "usdt_receive"). */
export async function requestReceivingAccount(ctx: Ctx, opts: { owner: OwnerRef; purpose: string; kind: ReceivingKind; account: string; label?: string; requestedBy: string; totpVerified: boolean; notify: string[] }): Promise<{ ok: true; id: string; effectiveAt: number; duplicates: number } | { ok: false; reason: string }> {
  const account = opts.account.trim();
  if (!account) return { ok: false, reason: "account_required: 请填写收款账号" };
  const dups = accountUsedByOthers(ctx, opts.kind, account, opts.owner);
  const prev = activeAccount(ctx, opts.owner, opts.purpose);
  const r = await requestDelayedChange(ctx, {
    kind: "receiving_account", owner: opts.owner, requestedBy: opts.requestedBy, totpVerified: opts.totpVerified, notify: opts.notify,
    payload: { purpose: opts.purpose, kind: opts.kind, account, label: opts.label ?? "" },
    summary: `${opts.purpose} 收款账号：${prev ? mask(prev.account) : "（无）"} → ${mask(account)}${dups.length ? `（注意：这个账号也被另外 ${dups.length} 个账户用过）` : ""}`,
  });
  return r.ok ? { ...r, duplicates: dups.length } : r;
}
registerDelayedApplier("receiving_account", (ctx, p, row) => {
  const purpose = String(p.purpose ?? ""), kind = String(p.kind ?? "other") as ReceivingKind, account = String(p.account ?? "");
  tx(ctx, () => {
    sq(ctx).query("UPDATE receiving_accounts SET status = 'retired', retired_at = ? WHERE owner_kind = ? AND owner_id = ? AND purpose = ? AND status = 'active'").run(now(), row.owner_kind, row.owner_id, purpose);
    sq(ctx).query("INSERT INTO receiving_accounts (owner_kind, owner_id, purpose, kind, account_hash, account_enc, label, status, change_id, created_at, activated_at, retired_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL)")
      .run(row.owner_kind, row.owner_id, purpose, kind, accountHash(kind, account), sealSecret(account), String(p.label ?? ""), row.id, row.requested_at, now());
  });
});

export function delayedSettingsOn(ctx: Ctx): boolean {
  return settingRaw(ctx, "receiving_change_delay_enabled", "0").trim() === "1";
}
