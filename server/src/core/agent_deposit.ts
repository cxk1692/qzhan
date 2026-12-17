// 合作保证金 (L2 第二段, docs/refactor/phase5-agent-perm.md).
//
// ONE deposit account per agent in the foundation's balance ledger (core/ledgers.ts):
//   account_kind 'agent_deposit', account_id = agent id, money in fen (cny_fen)
//     locked     the deposit itself (what a tier / self-collection requires)
//     available  money on the account that is not locked (after an unlock, before a refund)
// The certified tier's ¥1,000 IS the self-collect complaint deposit (合作伙伴自有收款-开发清单):
// the self-collect line (L5) uses this same account through the functions below — it must not
//
// Interface for other lines (self-collect):
//   depositLocked(ctx, agentId)                  fen locked now
//   depositRequired(ctx, agentId)                fen the agent must keep locked (max of its tier and
//                                                anything registered with registerDepositRequirement)
//   registerDepositRequirement(name, fn)         self-collect adds "¥1,000 while self-collect is on"
//   depositCompensate(ctx, agentId, fen, opts)   pay a customer complaint out of the deposit
//   depositHold / depositHoldReturn / depositHoldDeduct   set money aside, then give back or take
// depositRefund(ctx, agentId, fen, opts) exit: unlock and pay back
import type { Ctx } from "../space-sdk";
import { auditRow, sq, tx } from "./db";
import { balanceMove, balanceOf, type BalanceAccount } from "./ledgers";
import { effectiveTier, tierDepositFen } from "./agent_perm";

const acc = (agentId: number): BalanceAccount => ({ kind: "agent_deposit", id: agentId });

export function depositLocked(ctx: Ctx, agentId: number): number {
  return balanceOf(ctx, acc(agentId), "locked").cnyFen;
}
export function depositFrozen(ctx: Ctx, agentId: number): number {
  return balanceOf(ctx, acc(agentId), "frozen").cnyFen;
}

type Requirement = (ctx: Ctx, agentId: number) => number;
const requirements = new Map<string, Requirement>();
/** Another line says how much deposit it needs from an agent (fen); the largest one counts, never the sum. */
export function registerDepositRequirement(name: string, fn: Requirement): void {
  requirements.set(name, fn);
}
/** What the agent must keep locked: the largest of its tier's deposit and every registered requirement. */
export function depositRequired(ctx: Ctx, agentId: number, tierOverride?: Parameters<typeof tierDepositFen>[1]): number {
  let need = tierDepositFen(ctx, tierOverride ?? effectiveTier(ctx, agentId));
  for (const fn of requirements.values()) {
    try { need = Math.max(need, Math.round(fn(ctx, agentId)) || 0); } catch { /* a broken requirement never blocks */ }
  }
  return need;
}

type MoveOpts = { ref?: string; note?: string; by: string };
const fail = (reason: string) => ({ ok: false as const, reason });
const okRes = { ok: true as const, reason: "ok" };

export function depositRecord(ctx: Ctx, agentId: number, fen: number, o: MoveOpts): { ok: boolean; reason: string } {
  const amt = Math.round(fen);
  if (!(amt > 0)) return fail("amount_invalid: 金额要大于 0");
  return tx(ctx, () => {
    const a = balanceMove(ctx, acc(agentId), "credit", { cnyFen: amt }, { ref: o.ref, note: o.note ?? "保证金到账", by: o.by });
    if (!a.ok) throw new Error("deposit_move_failed");
    const b = balanceMove(ctx, acc(agentId), "lock", { cnyFen: amt }, { ref: o.ref, note: o.note ?? "保证金到账", by: o.by });
    if (!b.ok) throw new Error("deposit_move_failed");
    auditRow(ctx, o.by, "agent_deposit.recorded", `agent:${agentId}`, { fen: amt, ref: o.ref ?? "", note: o.note ?? "" }, { operatorType: "owner", operatorId: o.by });
    return okRes;
  });
}

/** Pay out of the locked deposit (a customer complaint, a clawback): unlock + debit together. */
export function depositCompensate(ctx: Ctx, agentId: number, fen: number, o: MoveOpts): { ok: boolean; reason: string } {
  const amt = Math.round(fen);
  if (!(amt > 0)) return fail("amount_invalid: 金额要大于 0");
  try {
    return tx(ctx, () => {
      if (!balanceMove(ctx, acc(agentId), "unlock", { cnyFen: amt }, o).ok) throw new Error("short");
      if (!balanceMove(ctx, acc(agentId), "debit", { cnyFen: amt }, o).ok) throw new Error("short");
      auditRow(ctx, o.by, "agent_deposit.compensated", `agent:${agentId}`, { fen: amt, ref: o.ref ?? "", note: o.note ?? "" }, { operatorType: o.by === "system" ? "system" : "owner", operatorId: o.by });
      return okRes;
    });
  } catch (e) {
    if (e instanceof Error && e.message === "short") return fail("deposit_insufficient: 保证金不够");
    throw e;
  }
}

export function depositHold(ctx: Ctx, agentId: number, fen: number, o: MoveOpts): { ok: boolean; reason: string } {
  const amt = Math.round(fen);
  if (!(amt > 0)) return fail("amount_invalid: 金额要大于 0");
  try {
    return tx(ctx, () => {
      if (!balanceMove(ctx, acc(agentId), "unlock", { cnyFen: amt }, o).ok) throw new Error("short");
      if (!balanceMove(ctx, acc(agentId), "freeze", { cnyFen: amt }, o).ok) throw new Error("short");
      return okRes;
    });
  } catch (e) {
    if (e instanceof Error && e.message === "short") return fail("deposit_insufficient: 保证金不够");
    throw e;
  }
}
export function depositHoldReturn(ctx: Ctx, agentId: number, fen: number, o: MoveOpts): { ok: boolean; reason: string } {
  const amt = Math.round(fen);
  try {
    return tx(ctx, () => {
      if (!balanceMove(ctx, acc(agentId), "release", { cnyFen: amt }, o).ok) throw new Error("short");
      if (!balanceMove(ctx, acc(agentId), "lock", { cnyFen: amt }, o).ok) throw new Error("short");
      return okRes;
    });
  } catch (e) {
    if (e instanceof Error && e.message === "short") return fail("frozen_insufficient: 冻结的钱不够");
    throw e;
  }
}
export function depositHoldDeduct(ctx: Ctx, agentId: number, fen: number, o: MoveOpts): { ok: boolean; reason: string } {
  const r = balanceMove(ctx, acc(agentId), "deduct", { cnyFen: Math.round(fen) }, o);
  return r.ok ? okRes : fail("frozen_insufficient: 冻结的钱不够");
}

/** Exit or lowering a tier: unlock and pay back. */
export function depositRefund(ctx: Ctx, agentId: number, fen: number, o: MoveOpts): { ok: boolean; reason: string } {
  const r = depositCompensate(ctx, agentId, fen, { ...o, note: o.note ?? "保证金退回" });
  if (r.ok) auditRow(ctx, o.by, "agent_deposit.refunded", `agent:${agentId}`, { fen: Math.round(fen), ref: o.ref ?? "" }, { operatorType: "owner", operatorId: o.by });
  return r;
}

export type DepositRow = { id: number; bucket: string; cny_fen: number; kind: string; ref: string; note: string; created_by: string; created_at: number };
/** The deposit account's movements, newest first. */
export function depositHistory(ctx: Ctx, agentId: number, limit = 50): DepositRow[] {
  return sq(ctx).query("SELECT id, bucket, cny_fen, kind, ref, note, created_by, created_at FROM balance_ledger WHERE account_kind = 'agent_deposit' AND account_id = ? ORDER BY id DESC LIMIT ?").all(String(agentId), Math.max(1, Math.min(200, limit))) as DepositRow[];
}
