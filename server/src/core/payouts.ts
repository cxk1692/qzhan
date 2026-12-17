// 地基 B 补充 · 每周一张打款清单 (统一规范 第 5 条「一个周结、一张打款清单」; 推广员 L6, 2026-10-27).
//
// The payables ledger (ledgers.ts) knows WHAT we owe; this module turns the
// then marks paid. Every line that pays partners by hand registers a payout
// kind here instead of building its own list:
//   promoter  推广员提成 (modules/referral.ts)
//   lottery   抽奖现金 (later line: registerPayoutKind({ payeeKind: "lottery", … }))
// Agents still settle through the old agent_settlements tables (rule 16: the
// switch-over comes later); they are not a payout kind yet, so their rows are
// never touched here.
//
// Rules per kind (read live from settings through the kind's functions):
//   minFen        a payee whose settleable net is below it is skipped this week (it rolls over)
//   weeklyCapFen  at most this much per payee per week; rows that do not fit stay
//   blocked       "" = may be paid; else why not (a frozen promoter …): left out, money stays
// A payee whose net is ≤ 0 (an open debt after a clawback) is never listed.
// A payee who has never been paid before is flagged "first".
//
// The receiving account shown is the payee's active account for `accountPurpose`
// (delayed_change.ts: changes wait 24 h); it is copied (sealed) onto the line
// when listed and again when marked paid.
import type { Ctx } from "../space-sdk";
import { openSecret, sealSecret } from "../plugins/secrets";
import { auditRow, now, sq, tx } from "./db";
import { activeAccount } from "./delayed_change";
import { markPayoutPaid, type PayeeKind } from "./ledgers";

export type PayoutKindDef = {
  payeeKind: PayeeKind;
  /** shown on the list, e.g. 推广员 */
  label: string;
  minFen: (ctx: Ctx) => number;
  /** 0 = no weekly cap */
  weeklyCapFen: (ctx: Ctx) => number;
  /** "" when this payee may be paid; else the reason it is left out this week */
  blocked?: (ctx: Ctx, payeeId: string) => string;
  /** name and email for the list (never shown to anybody but the owner) */
  describe: (ctx: Ctx, payeeId: string) => { name: string; email: string };
  /** receiving_accounts.purpose of this kind's payout account */
  accountPurpose: string;
  onPaid?: (ctx: Ctx, line: PayoutLine) => Promise<void> | void;
};
const kinds = new Map<string, PayoutKindDef>();
export function registerPayoutKind(def: PayoutKindDef): void {
  kinds.set(def.payeeKind, def);
}

/** ISO week of a moment in Beijing time (the shop's week), e.g. "2026-W43". */
export function payoutWeekKey(t = now()): string {
  const d = new Date(t + 8 * 3600_000);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  const thursday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 3));
  const firstThursday = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((thursday.getTime() - firstThursday.getTime()) / 86400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}
export const payoutSettlementId = (weekKey: string) => `PO-${weekKey}`;

export type PayoutLine = {
  settlementId: string; weekKey: string; payeeKind: string; payeeId: string; label: string; name: string; email: string;
  cnyFen: number; heldFen: number; first: boolean; accountKind: string; account: string; accountLabel: string;
  status: "listed" | "paid"; overCapConfirmedBy: string; paidBy: string; paidAt: number | null; note: string; createdAt: number;
};
type LineRow = { settlement_id: string; week_key: string; payee_kind: string; payee_id: string; cny_fen: number; held_fen: number; first: number; account_kind: string; account_enc: string; account_label: string; status: "listed" | "paid"; over_cap_confirmed_by: string; paid_by: string; paid_at: number | null; note: string; created_at: number };

function lineRow(ctx: Ctx, settlementId: string, payeeKind: string, payeeId: string): LineRow | null {
  return sq(ctx).query("SELECT * FROM payout_lines WHERE settlement_id = ? AND payee_kind = ? AND payee_id = ?").get(settlementId, payeeKind, payeeId) as LineRow | null;
}
function toLine(ctx: Ctx, r: LineRow): PayoutLine {
  const def = kinds.get(r.payee_kind);
  const who = def ? def.describe(ctx, r.payee_id) : { name: r.payee_id, email: "" };
  return {
    settlementId: r.settlement_id, weekKey: r.week_key, payeeKind: r.payee_kind, payeeId: r.payee_id, label: def?.label ?? r.payee_kind, name: who.name, email: who.email,
    cnyFen: r.cny_fen, heldFen: r.held_fen, first: r.first === 1, accountKind: r.account_kind, account: openSecret(r.account_enc) || "", accountLabel: r.account_label,
    status: r.status, overCapConfirmedBy: r.over_cap_confirmed_by, paidBy: r.paid_by, paidAt: r.paid_at, note: r.note, createdAt: r.created_at,
  };
}
function accountSnapshot(ctx: Ctx, def: PayoutKindDef, payeeId: string): { kind: string; enc: string; label: string } {
  try {
    const a = activeAccount(ctx, { kind: def.payeeKind as "promoter" | "lottery", id: payeeId }, def.accountPurpose);
    return a ? { kind: a.kind, enc: sealSecret(a.account), label: a.label } : { kind: "", enc: "", label: "" };
  } catch { return { kind: "", enc: "", label: "" }; }
}
/** Never paid before (no paid payable row and no paid payout line). */
function isFirstPayout(ctx: Ctx, payeeKind: string, payeeId: string): boolean {
  if (sq(ctx).query("SELECT 1 FROM payables WHERE payee_kind = ? AND payee_id = ? AND state = 'paid' LIMIT 1").get(payeeKind, payeeId)) return false;
  return !sq(ctx).query("SELECT 1 FROM payout_lines WHERE payee_kind = ? AND payee_id = ? AND status = 'paid' LIMIT 1").get(payeeKind, payeeId);
}

export type PayoutSkip = { payeeKind: string; payeeId: string; cnyFen: number; reason: string };

/**
 * Build (or top up) this week's list: every registered kind's settleable rows,
 * under the kind's minimum and weekly cap. Calling it again in the same week
 * adds rows that became settleable since (the cap counts what is already listed).
 */
export function buildWeeklyPayout(ctx: Ctx, opts: { by: string; at?: number }): { settlementId: string; weekKey: string; lines: PayoutLine[]; skipped: PayoutSkip[] } {
  const weekKey = payoutWeekKey(opts.at ?? now());
  const settlementId = payoutSettlementId(weekKey);
  const skipped: PayoutSkip[] = [];
  tx(ctx, () => {
    for (const def of kinds.values()) {
      const min = Math.max(0, def.minFen(ctx));
      const cap = Math.max(0, def.weeklyCapFen(ctx));
      const payees = sq(ctx).query("SELECT payee_id, SUM(cny_fen) AS f FROM payables WHERE payee_kind = ? AND state = 'settleable' GROUP BY payee_id").all(def.payeeKind) as { payee_id: string; f: number }[];
      for (const p of payees) {
        const net = Number(p.f);
        const skip = (reason: string) => skipped.push({ payeeKind: def.payeeKind, payeeId: p.payee_id, cnyFen: net, reason });
        if (net <= 0) { if (net < 0) skip("debt: 有欠款（退款扣回），清掉之前不打款"); continue; }
        const why = def.blocked?.(ctx, p.payee_id) ?? "";
        if (why) { skip(why); continue; }
        const existing = lineRow(ctx, settlementId, def.payeeKind, p.payee_id);
        if (existing?.status === "paid") { skip("paid_this_week: 本周已打款，新的提成下周再结"); continue; }
        if (!existing && net < min) { skip(`below_min: 可结算不满 ¥${(min / 100).toFixed(2)}，滚到下周`); continue; }
        const listed = existing?.cny_fen ?? 0;
        const room = cap > 0 ? cap - listed : Number.POSITIVE_INFINITY;
        const rows = sq(ctx).query("SELECT id, cny_fen FROM payables WHERE payee_kind = ? AND payee_id = ? AND state = 'settleable' ORDER BY id").all(def.payeeKind, p.payee_id) as { id: number; cny_fen: number }[];
        const take: number[] = [];
        let sum = 0;
        for (const r of rows) if (r.cny_fen <= 0) { take.push(r.id); sum += r.cny_fen; }
        for (const r of rows) if (r.cny_fen > 0 && sum + r.cny_fen <= room) { take.push(r.id); sum += r.cny_fen; }
        if (sum <= 0) { take.length = 0; sum = 0; }
        const held = net - sum;
        for (const id of take) sq(ctx).query("UPDATE payables SET state = 'in_settlement', settlement_id = ?, state_at = ? WHERE id = ? AND state = 'settleable'").run(settlementId, now(), id);
        if (!existing && sum === 0 && held <= 0) continue;
        const acc = accountSnapshot(ctx, def, p.payee_id);
        if (existing) {
          sq(ctx).query("UPDATE payout_lines SET cny_fen = ?, held_fen = ?, account_kind = ?, account_enc = ?, account_label = ?, updated_at = ? WHERE settlement_id = ? AND payee_kind = ? AND payee_id = ?")
            .run(listed + sum, held, acc.kind, acc.enc, acc.label, now(), settlementId, def.payeeKind, p.payee_id);
        } else {
          sq(ctx).query("INSERT INTO payout_lines (settlement_id, week_key, payee_kind, payee_id, cny_fen, held_fen, first, account_kind, account_enc, account_label, status, over_cap_confirmed_by, paid_by, paid_at, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'listed', '', '', NULL, '', ?, ?)")
            .run(settlementId, weekKey, def.payeeKind, p.payee_id, sum, held, isFirstPayout(ctx, def.payeeKind, p.payee_id) ? 1 : 0, acc.kind, acc.enc, acc.label, now(), now());
        }
      }
    }
    auditRow(ctx, opts.by, "payout.list_built", settlementId, { skipped: skipped.length }, { operatorType: opts.by === "system" ? "system" : "owner", operatorId: opts.by });
  });
  return { settlementId, weekKey, lines: payoutLines(ctx, settlementId), skipped };
}

export function payoutLines(ctx: Ctx, settlementId: string): PayoutLine[] {
  const rows = sq(ctx).query("SELECT * FROM payout_lines WHERE settlement_id = ? ORDER BY payee_kind, created_at").all(settlementId) as LineRow[];
  return rows.map((r) => toLine(ctx, r));
}
/** A payee's own lines (their portal), newest first. */
export function payoutLinesOf(ctx: Ctx, payeeKind: string, payeeId: string): PayoutLine[] {
  const rows = sq(ctx).query("SELECT * FROM payout_lines WHERE payee_kind = ? AND payee_id = ? ORDER BY created_at DESC LIMIT 100").all(payeeKind, payeeId) as LineRow[];
  return rows.map((r) => toLine(ctx, r));
}
export function payoutRuns(ctx: Ctx, limit = 26): { settlementId: string; weekKey: string; lines: number; listedFen: number; heldFen: number; paidLines: number }[] {
  return (sq(ctx).query("SELECT settlement_id, week_key, COUNT(*) AS n, SUM(cny_fen) AS f, SUM(held_fen) AS h, SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS p FROM payout_lines GROUP BY settlement_id, week_key ORDER BY week_key DESC LIMIT ?").all(limit) as { settlement_id: string; week_key: string; n: number; f: number; h: number; p: number }[])
    .map((r) => ({ settlementId: r.settlement_id, weekKey: r.week_key, lines: Number(r.n), listedFen: Number(r.f), heldFen: Number(r.h), paidLines: Number(r.p) }));
}

export function confirmOverCap(ctx: Ctx, settlementId: string, payeeKind: string, payeeId: string, by: string): { ok: boolean; reason: string; addedFen: number } {
  return tx(ctx, () => {
    const line = lineRow(ctx, settlementId, payeeKind, payeeId);
    if (!line) return { ok: false, reason: "not_found: 清单里没有这一行", addedFen: 0 };
    if (line.status === "paid") return { ok: false, reason: "already_paid: 这一行已经打款", addedFen: 0 };
    const rows = sq(ctx).query("SELECT id, cny_fen FROM payables WHERE payee_kind = ? AND payee_id = ? AND state = 'settleable'").all(payeeKind, payeeId) as { id: number; cny_fen: number }[];
    const add = rows.reduce((s, r) => s + r.cny_fen, 0);
    if (add <= 0) return { ok: false, reason: "nothing_held: 没有超出上限等待确认的钱", addedFen: 0 };
    for (const r of rows) sq(ctx).query("UPDATE payables SET state = 'in_settlement', settlement_id = ?, state_at = ? WHERE id = ? AND state = 'settleable'").run(settlementId, now(), r.id);
    sq(ctx).query("UPDATE payout_lines SET cny_fen = cny_fen + ?, held_fen = 0, over_cap_confirmed_by = ?, updated_at = ? WHERE settlement_id = ? AND payee_kind = ? AND payee_id = ?").run(add, by, now(), settlementId, payeeKind, payeeId);
    auditRow(ctx, by, "payout.over_cap_confirmed", settlementId, { payeeKind, payeeId, addedFen: add }, { operatorType: "owner", operatorId: by });
    return { ok: true, reason: "ok", addedFen: add };
  });
}

export async function markLinePaid(ctx: Ctx, settlementId: string, payeeKind: string, payeeId: string, by: string, note = ""): Promise<{ ok: boolean; reason: string }> {
  const def = kinds.get(payeeKind);
  const claimed = tx(ctx, () => {
    const line = lineRow(ctx, settlementId, payeeKind, payeeId);
    if (!line) return "not_found: 清单里没有这一行";
    if (line.status === "paid") return "already_paid: 这一行已经打款";
    if (line.cny_fen <= 0) return "nothing_to_pay: 这一行没有要打的钱（超上限的部分要先确认）";
    const acc = def ? accountSnapshot(ctx, def, payeeId) : { kind: line.account_kind, enc: line.account_enc, label: line.account_label };
    if (sq(ctx).query("UPDATE payout_lines SET status = 'paid', paid_by = ?, paid_at = ?, note = ?, account_kind = ?, account_enc = ?, account_label = ?, updated_at = ? WHERE settlement_id = ? AND payee_kind = ? AND payee_id = ? AND status = 'listed'")
      .run(by, now(), note.slice(0, 300), acc.kind || line.account_kind, acc.enc || line.account_enc, acc.label || line.account_label, now(), settlementId, payeeKind, payeeId).changes !== 1) return "already_paid: 这一行已经打款";
    markPayoutPaid(ctx, settlementId, payeeKind, payeeId, by);
    return "";
  });
  if (claimed) return { ok: false, reason: claimed };
  const line = lineRow(ctx, settlementId, payeeKind, payeeId);
  if (line && def?.onPaid) {
    try { await def.onPaid(ctx, toLine(ctx, line)); } catch (e) { console.error("[payouts] onPaid failed:", e); }
  }
  return { ok: true, reason: "ok" };
}

/** Take a payee out of every unpaid list (frozen, …): their rows go back to settleable. Returns how many lines were withdrawn. */
export function withdrawFromPayout(ctx: Ctx, payeeKind: string, payeeId: string, by: string): number {
  return tx(ctx, () => {
    const lines = sq(ctx).query("SELECT settlement_id FROM payout_lines WHERE payee_kind = ? AND payee_id = ? AND status = 'listed'").all(payeeKind, payeeId) as { settlement_id: string }[];
    for (const l of lines) {
      sq(ctx).query("UPDATE payables SET state = 'settleable', settlement_id = NULL, state_at = ? WHERE settlement_id = ? AND payee_kind = ? AND payee_id = ? AND state = 'in_settlement'").run(now(), l.settlement_id, payeeKind, payeeId);
      sq(ctx).query("DELETE FROM payout_lines WHERE settlement_id = ? AND payee_kind = ? AND payee_id = ? AND status = 'listed'").run(l.settlement_id, payeeKind, payeeId);
    }
    if (lines.length) auditRow(ctx, by, "payout.withdrawn", `${payeeKind}:${payeeId}`, { lines: lines.map((l) => l.settlement_id) }, { operatorType: by === "system" ? "system" : "owner", operatorId: by });
    return lines.length;
  });
}
