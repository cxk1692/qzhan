// 地基 B · 两本账 (统一规范 第 5 条).
//
// Both books are append-only integer ledgers. Amounts carry their unit in the
// column name: CNY in fen (cny_fen), USDT in millionths (usdt_micro).
//
// 1. 余额账 balance_ledger — money a partner has WITH us:
//      wholesaler   批发余额 (USDT)
//      agent_prepay 合作伙伴预存 (later lines)
//      agent_deposit 合作保证金 (later lines; L5 self-collection, L2 tiers)
//    Each account has buckets: available / locked (deposit) / frozen (held for
//    an order). A move between buckets is two rows written together; no bucket
//    may go below zero (checked inside the INSERT, so two processes cannot
//    overdraw it).
//
// 2. 应付账 payables — money WE owe a partner:
//      agent commission (and a parent's cut), promoter referral commission,
//      lottery cash, clawbacks and debts.
//    States: pending (paid, not delivered) → cooling_off (delivered, waiting
//    out the cooling-off days) → settleable → in_settlement → paid.
//    Amounts never change; a refund adds a reverse row. One weekly settlement
//    (buildSettlement) and one payout list (payoutList). Clawback order:
//    unsettled payables → deposit (agents only) → debt. A payee with an open
//    debt is left out of the payout list (and, for later lines, the lottery).
//
// The old tables (wholesaler_ledger, agent_commissions, agent_settlements)
// stay authoritative for now: this ledger is written in parallel and any
// difference is logged (统一规范 第 16 条: a week of logs, then switch).
import type { Ctx } from "../space-sdk";
import { auditRow, now, settingRaw, sq, tx } from "./db";
import { emitEvent } from "./events";

// ---- 余额账 ------------------------------------------------------------------------------------

export type BalanceAccountKind = "wholesaler" | "agent_prepay" | "agent_deposit";
export type Bucket = "available" | "locked" | "frozen";
export type Money = { cnyFen?: number; usdtMicro?: number };
export type BalanceAccount = { kind: BalanceAccountKind; id: string | number };

export function balanceOf(ctx: Ctx, acc: BalanceAccount, bucket: Bucket = "available"): { cnyFen: number; usdtMicro: number } {
  const r = sq(ctx).query("SELECT COALESCE(SUM(cny_fen),0) AS f, COALESCE(SUM(usdt_micro),0) AS u FROM balance_ledger WHERE account_kind = ? AND account_id = ? AND bucket = ?")
    .get(acc.kind, String(acc.id), bucket) as { f: number; u: number };
  return { cnyFen: Number(r.f), usdtMicro: Number(r.u) };
}

/** Append one row to one bucket; refuses (false) when it would take the bucket below zero. */
function appendRow(ctx: Ctx, acc: BalanceAccount, bucket: Bucket, m: Required<Money>, kind: string, ref: string, note: string, by: string): boolean {
  const r = sq(ctx).query(`INSERT INTO balance_ledger (account_kind, account_id, bucket, cny_fen, usdt_micro, kind, ref, note, created_by, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE (SELECT COALESCE(SUM(cny_fen),0) FROM balance_ledger WHERE account_kind = ? AND account_id = ? AND bucket = ?) + ? >= 0
      AND (SELECT COALESCE(SUM(usdt_micro),0) FROM balance_ledger WHERE account_kind = ? AND account_id = ? AND bucket = ?) + ? >= 0`)
    .run(acc.kind, String(acc.id), bucket, m.cnyFen, m.usdtMicro, kind, ref, note.slice(0, 300), by, now(),
      acc.kind, String(acc.id), bucket, m.cnyFen, acc.kind, String(acc.id), bucket, m.usdtMicro);
  return r.changes === 1;
}
const neg = (m: Money): Required<Money> => ({ cnyFen: -(m.cnyFen ?? 0), usdtMicro: -(m.usdtMicro ?? 0) });
const pos = (m: Money): Required<Money> => ({ cnyFen: m.cnyFen ?? 0, usdtMicro: m.usdtMicro ?? 0 });

export type BalanceMove = "credit" | "debit" | "lock" | "unlock" | "freeze" | "release" | "deduct" | "adjust";
const MOVES: Record<BalanceMove, { from: Bucket | null; to: Bucket | null }> = {
  credit: { from: null, to: "available" }, // money in (recharge, refund back to balance)
  debit: { from: "available", to: null }, // money spent (a wholesale order)
  lock: { from: "available", to: "locked" }, // deposit locked
  unlock: { from: "locked", to: "available" },
  freeze: { from: "available", to: "frozen" }, // held for an order (agent self-collection)
  release: { from: "frozen", to: "available" }, // the order was cancelled: put it back
  deduct: { from: "frozen", to: null }, // the order went through: the frozen money is used
  adjust: { from: null, to: "available" }, // admin correction (amount may be negative)
};

/**
 * Move money in a partner's balance. All rows of one move are written together
 * or not at all; `ok:false` when a bucket would go below zero.
 */
export function balanceMove(ctx: Ctx, acc: BalanceAccount, move: BalanceMove, m: Money, opts: { ref?: string; note?: string; by?: string } = {}): { ok: boolean; reason: string } {
  const { from, to } = MOVES[move];
  const ref = opts.ref ?? "", note = opts.note ?? "", by = opts.by ?? "system";
  try {
    return tx(ctx, () => {
      if (move === "adjust") {
        if (!appendRow(ctx, acc, "available", pos(m), move, ref, note, by)) throw new Error("negative");
        return { ok: true, reason: "ok" };
      }
      if (from && !appendRow(ctx, acc, from, neg(m), move, ref, note, by)) throw new Error("negative");
      if (to && !appendRow(ctx, acc, to, pos(m), move, ref, note, by)) throw new Error("negative");
      return { ok: true, reason: "ok" };
    });
  } catch (e) {
    if (e instanceof Error && e.message === "negative") return { ok: false, reason: "balance_insufficient: 余额不足" };
    throw e;
  }
}

/** Parallel run (rule 16): the wholesaler's old balance column vs. this ledger; a difference is logged once an hour. */
export function checkWholesalerBalance(ctx: Ctx, wholesalerId: number): { ok: boolean; oldMicro: number; newMicro: number } {
  const old = sq(ctx).query("SELECT balance_cents FROM wholesalers WHERE id = ?").get(wholesalerId) as { balance_cents: number } | null;
  const neu = balanceOf(ctx, { kind: "wholesaler", id: wholesalerId }).usdtMicro;
  const oldMicro = Number(old?.balance_cents ?? 0);
  const ok = oldMicro === neu;
  if (!ok) auditRow(ctx, "system", "ledger.mismatch", `wholesaler:${wholesalerId}`, { oldMicro, newMicro: neu }, { operatorType: "system" });
  return { ok, oldMicro, newMicro: neu };
}

// ---- 应付账 --------------------------------------------------------------------------------------

export type PayeeKind = "agent" | "promoter" | "lottery";
export type PayableKind = "commission" | "parent_override" | "referral" | "lottery_cash" | "clawback" | "debt" | "reversal" | "deposit_offset";
export type PayableState = "pending" | "cooling_off" | "settleable" | "in_settlement" | "paid";
export type PayableRow = { id: number; payee_kind: PayeeKind; payee_id: string; kind: PayableKind; source_kind: string; source_id: string; cny_fen: number; usdt_micro: number; state: PayableState; cooling_until: number | null; settlement_id: string | null; reverses_id: number | null; legacy_commission_id: string | null; note: string; created_at: number; state_at: number };

/** Book something we owe. Starts pending (the sub-order is paid but not delivered) unless told otherwise. */
export function payableAdd(ctx: Ctx, p: { payeeKind: PayeeKind; payeeId: string | number; kind: PayableKind; sourceKind?: string; sourceId?: string; cnyFen?: number; usdtMicro?: number; state?: PayableState; note?: string; legacyCommissionId?: string; reversesId?: number }): number {
  const row = sq(ctx).query(`INSERT INTO payables (payee_kind, payee_id, kind, source_kind, source_id, cny_fen, usdt_micro, state, cooling_until, settlement_id, reverses_id, legacy_commission_id, note, created_at, state_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?) RETURNING id`)
    .get(p.payeeKind, String(p.payeeId), p.kind, p.sourceKind ?? "", p.sourceId ?? "", p.cnyFen ?? 0, p.usdtMicro ?? 0, p.state ?? "pending", p.reversesId ?? null, p.legacyCommissionId ?? null, (p.note ?? "").slice(0, 300), now(), now()) as { id: number };
  return row.id;
}

/**
 * Reverse ONE payable row (idempotent: a row is reversed once). The reverse row
 * takes the original's state and cooling-off end, so an unearned row and its
 * reverse move on together and net to zero; a row already in a settlement or
 * paid gets a settleable reverse row (taken back from the next payout).
 * Returns the reverse row id, or 0 when there was nothing (left) to reverse.
 */
export function payableReverseOne(ctx: Ctx, id: number, reason: string): number {
  return tx(ctx, () => {
    const r = sq(ctx).query("SELECT * FROM payables WHERE id = ?").get(id) as PayableRow | null;
    if (!r || r.kind === "reversal") return 0;
    if (sq(ctx).query("SELECT 1 FROM payables WHERE reverses_id = ?").get(r.id)) return 0;
    const state: PayableState = r.state === "pending" || r.state === "cooling_off" || r.state === "settleable" ? r.state : "settleable";
    const revId = payableAdd(ctx, { payeeKind: r.payee_kind, payeeId: r.payee_id, kind: "reversal", sourceKind: r.source_kind, sourceId: r.source_id, cnyFen: -r.cny_fen, usdtMicro: -r.usdt_micro, state, note: reason, reversesId: r.id, legacyCommissionId: r.legacy_commission_id ?? undefined });
    // 2026-10-27 (推广员): a cooling-off reverse row leaves cooling-off together with its original
    // (it used to get no end date and stay behind, so the original alone became settleable and was paid)
    if (state === "cooling_off") sq(ctx).query("UPDATE payables SET cooling_until = ? WHERE id = ?").run(r.cooling_until ?? now(), revId);
    return revId;
  });
}

/** A refund / void: one reverse row per live row of this source (idempotent). Returns how many were reversed. */
export function payableReverseSource(ctx: Ctx, sourceKind: string, sourceId: string, reason: string, opts: { legacyCommissionId?: string } = {}): number {
  return tx(ctx, () => {
    const rows = (opts.legacyCommissionId
      ? sq(ctx).query("SELECT id FROM payables WHERE legacy_commission_id = ? AND kind != 'reversal'").all(opts.legacyCommissionId)
      : sq(ctx).query("SELECT id FROM payables WHERE source_kind = ? AND source_id = ? AND kind != 'reversal'").all(sourceKind, sourceId)) as { id: number }[];
    let n = 0;
    for (const r of rows) if (payableReverseOne(ctx, r.id, reason)) n++;
    return n;
  });
}

/**
 * Cooling-off days per payee kind. Agents use payable_cooling_days (default 0).
 * A line that needs its own registers its setting here (promoters:
 * referral_cooling_days, default 7; the lottery later).
 */
const COOLING_DAYS_KEY: Partial<Record<PayeeKind, { key: string; fallback: string }>> = {};
export function registerCoolingDays(payeeKind: PayeeKind, key: string, fallback: string): void {
  COOLING_DAYS_KEY[payeeKind] = { key, fallback };
}
export function coolingDaysFor(ctx: Ctx, payeeKind: string): number {
  const own = COOLING_DAYS_KEY[payeeKind as PayeeKind];
  const raw = (own ? settingRaw(ctx, own.key, own.fallback) : settingRaw(ctx, "payable_cooling_days", "0")).trim();
  const n = Number(raw === "" && own ? own.fallback : raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** The sub-order was delivered: its payables start their cooling-off (or become settleable at once), per payee kind. */
export function payablesDelivered(ctx: Ctx, sourceKind: string, sourceId: string): number {
  const kinds = sq(ctx).query("SELECT DISTINCT payee_kind FROM payables WHERE source_kind = ? AND source_id = ? AND state = 'pending'").all(sourceKind, sourceId) as { payee_kind: string }[];
  let n = 0;
  for (const { payee_kind } of kinds) {
    const days = coolingDaysFor(ctx, payee_kind);
    n += days <= 0
      ? sq(ctx).query("UPDATE payables SET state = 'settleable', state_at = ? WHERE source_kind = ? AND source_id = ? AND payee_kind = ? AND state = 'pending'").run(now(), sourceKind, sourceId, payee_kind).changes
      : sq(ctx).query("UPDATE payables SET state = 'cooling_off', cooling_until = ?, state_at = ? WHERE source_kind = ? AND source_id = ? AND payee_kind = ? AND state = 'pending'").run(now() + days * 86400_000, now(), sourceKind, sourceId, payee_kind).changes;
  }
  return n;
}

/** Jobs tick: cooling-off over → settleable, and the "cooling_off_ended" event per row. */
export async function advanceCooling(ctx: Ctx): Promise<number> {
  const due = sq(ctx).query("SELECT id, source_kind, source_id, payee_kind, payee_id FROM payables WHERE state = 'cooling_off' AND cooling_until <= ?").all(now()) as { id: number; source_kind: string; source_id: string; payee_kind: string; payee_id: string }[];
  let n = 0;
  for (const r of due) {
    if (sq(ctx).query("UPDATE payables SET state = 'settleable', state_at = ? WHERE id = ? AND state = 'cooling_off'").run(now(), r.id).changes !== 1) continue;
    n++;
    await emitEvent(ctx, "cooling_off_ended", { payableId: r.id, sourceKind: r.source_kind, sourceId: r.source_id, payeeKind: r.payee_kind, payeeId: r.payee_id });
  }
  return n;
}

/** Net still owed to a payee and not yet in a settlement (negative = the payee owes us: a debt). */
export function unsettledNet(ctx: Ctx, payeeKind: PayeeKind, payeeId: string | number): { cnyFen: number; usdtMicro: number } {
  const r = sq(ctx).query("SELECT COALESCE(SUM(cny_fen),0) AS f, COALESCE(SUM(usdt_micro),0) AS u FROM payables WHERE payee_kind = ? AND payee_id = ? AND state IN ('pending','cooling_off','settleable')")
    .get(payeeKind, String(payeeId)) as { f: number; u: number };
  return { cnyFen: Number(r.f), usdtMicro: Number(r.u) };
}
export function hasOpenDebt(ctx: Ctx, payeeKind: PayeeKind, payeeId: string | number): boolean {
  const r = sq(ctx).query("SELECT COALESCE(SUM(cny_fen),0) AS f FROM payables WHERE payee_kind = ? AND payee_id = ? AND state IN ('settleable')").get(payeeKind, String(payeeId)) as { f: number };
  return Number(r.f) < 0;
}

/**
 * Take money back from a payee (a refund after the payee was already paid, a
 * chargeback …), in the fixed order: unsettled payables → deposit (agents
 * only) → debt. Returns how much came from where.
 */
export function clawback(ctx: Ctx, p: { payeeKind: PayeeKind; payeeId: string | number; cnyFen: number; sourceKind: string; sourceId: string; reason: string }): { fromPayables: number; fromDeposit: number; debt: number } {
  return tx(ctx, () => {
    const amt = Math.max(0, Math.round(p.cnyFen));
    const positive = Math.max(0, (sq(ctx).query("SELECT COALESCE(SUM(cny_fen),0) AS f FROM payables WHERE payee_kind = ? AND payee_id = ? AND state IN ('pending','cooling_off','settleable')").get(p.payeeKind, String(p.payeeId)) as { f: number }).f);
    const fromPayables = Math.min(amt, positive);
    if (fromPayables > 0) payableAdd(ctx, { payeeKind: p.payeeKind, payeeId: p.payeeId, kind: "clawback", sourceKind: p.sourceKind, sourceId: p.sourceId, cnyFen: -fromPayables, state: "settleable", note: p.reason });
    let rest = amt - fromPayables;
    let fromDeposit = 0;
    if (rest > 0 && p.payeeKind === "agent") {
      const dep = balanceOf(ctx, { kind: "agent_deposit", id: p.payeeId }, "locked").cnyFen;
      fromDeposit = Math.min(rest, Math.max(0, dep));
      if (fromDeposit > 0) {
        // the locked deposit pays it: out of "locked" (two rows: unlock + debit, written together)
        const ok = balanceMove(ctx, { kind: "agent_deposit", id: p.payeeId }, "unlock", { cnyFen: fromDeposit }, { ref: p.sourceId, note: `扣回：${p.reason}` }).ok
          && balanceMove(ctx, { kind: "agent_deposit", id: p.payeeId }, "debit", { cnyFen: fromDeposit }, { ref: p.sourceId, note: `扣回：${p.reason}` }).ok;
        if (!ok) throw new Error("deposit_move_failed");
        rest -= fromDeposit;
      }
    }
    if (rest > 0) payableAdd(ctx, { payeeKind: p.payeeKind, payeeId: p.payeeId, kind: "debt", sourceKind: p.sourceKind, sourceId: p.sourceId, cnyFen: -rest, state: "settleable", note: p.reason });
    auditRow(ctx, "system", "payables.clawback", `${p.payeeKind}:${p.payeeId}`, { amountFen: amt, fromPayables, fromDeposit, debt: rest, source: `${p.sourceKind}:${p.sourceId}`, reason: p.reason }, { operatorType: "system" });
    return { fromPayables, fromDeposit, debt: rest };
  });
}

/**
 * The one weekly settlement: every settleable row goes into settlement `id`
 * (rows of payees whose net is negative stay out: that is their open debt).
 * Returns per payee totals.
 */
export function buildSettlement(ctx: Ctx, settlementId: string): { payeeKind: string; payeeId: string; cnyFen: number; usdtMicro: number; rows: number }[] {
  return tx(ctx, () => {
    const groups = sq(ctx).query("SELECT payee_kind, payee_id, SUM(cny_fen) AS f, SUM(usdt_micro) AS u, COUNT(*) AS n FROM payables WHERE state = 'settleable' GROUP BY payee_kind, payee_id").all() as { payee_kind: string; payee_id: string; f: number; u: number; n: number }[];
    const out: { payeeKind: string; payeeId: string; cnyFen: number; usdtMicro: number; rows: number }[] = [];
    for (const g of groups) {
      if (Number(g.f) <= 0 && Number(g.u) <= 0) continue; // nothing to pay (or a debt): carried forward
      sq(ctx).query("UPDATE payables SET state = 'in_settlement', settlement_id = ?, state_at = ? WHERE payee_kind = ? AND payee_id = ? AND state = 'settleable'").run(settlementId, now(), g.payee_kind, g.payee_id);
      out.push({ payeeKind: g.payee_kind, payeeId: g.payee_id, cnyFen: Number(g.f), usdtMicro: Number(g.u), rows: Number(g.n) });
    }
    auditRow(ctx, "system", "payables.settlement_built", settlementId, { payees: out.length }, { operatorType: "system" });
    return out;
  });
}
/** The payout list of a settlement (what to transfer to whom). */
export function payoutList(ctx: Ctx, settlementId: string): { payeeKind: string; payeeId: string; cnyFen: number; usdtMicro: number }[] {
  return (sq(ctx).query("SELECT payee_kind, payee_id, SUM(cny_fen) AS f, SUM(usdt_micro) AS u FROM payables WHERE settlement_id = ? AND state = 'in_settlement' GROUP BY payee_kind, payee_id").all(settlementId) as { payee_kind: string; payee_id: string; f: number; u: number }[])
    .map((r) => ({ payeeKind: r.payee_kind, payeeId: r.payee_id, cnyFen: Number(r.f), usdtMicro: Number(r.u) }));
}
/** Mark one payee's part of a settlement paid. */
export function markPayoutPaid(ctx: Ctx, settlementId: string, payeeKind: string, payeeId: string, by: string): number {
  const n = sq(ctx).query("UPDATE payables SET state = 'paid', state_at = ? WHERE settlement_id = ? AND payee_kind = ? AND payee_id = ? AND state = 'in_settlement'").run(now(), settlementId, payeeKind, payeeId).changes;
  auditRow(ctx, by, "payables.paid", settlementId, { payeeKind, payeeId, rows: n }, { operatorType: "owner", operatorId: by });
  return n;
}
