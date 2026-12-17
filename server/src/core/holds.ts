// 地基 B · 扣住表 order_holds (统一规范 第 3 条).
//
// A sub-order can be held for several reasons at once; each is one row with
// its source, reason and who may release it. Deliverable = no unreleased hold.
// Holds never rewrite the payment: a held order stays 已支付 (the money is in)
// and simply does not go out until every hold is released (or it is refunded).
//
// Sources (HOLD_SOURCES): who may release, whether the customer sees it.
// The legacy columns orders.hold_status / hold_reason / coupon_hold are still
// written by the old call sites for the pages that read them (read-only legacy,
// to be dropped in a later cleanup); the gate reads only this table.
import type { Ctx } from "../space-sdk";
import { auditRow, now, sq } from "./db";
import type { SubOrderRef } from "./events";

export type HoldSource = "risk" | "confirm" | "coupon" | "floor" | "breaker" | "manual" | "payment_check";
export type ReleaseBy = "admin" | "owner" | "customer" | "system";
export const HOLD_SOURCES: Record<HoldSource, { label: string; releaseBy: ReleaseBy[]; customerSees: string }> = {
  risk: { label: "风控审核（高风险分）", releaseBy: ["admin", "owner"], customerSees: "审核中" },
  confirm: { label: "等顾客确认（风险分加验档）", releaseBy: ["customer", "admin", "owner"], customerSees: "请查收邮件确认" },
  coupon: { label: "优惠券超限待审核", releaseBy: ["admin", "owner"], customerSees: "审核中" },
  floor: { label: "实付低于成本 / 标价一半", releaseBy: ["admin", "owner"], customerSees: "审核中" },
  breaker: { label: "熔断暂停发货", releaseBy: ["owner"], customerSees: "系统临时维护，恢复后自动发货" },
  manual: { label: "人工扣住", releaseBy: ["admin", "owner"], customerSees: "审核中" },
  payment_check: { label: "付款待复查", releaseBy: ["admin", "owner", "system"], customerSees: "确认中" },
};

export type HoldRow = { id: number; ref_kind: string; ref_id: string; source: HoldSource; reason: string; release_by: string; created_by: string; created_at: number; released_at: number | null; released_by: string; release_note: string; outcome: string };

/** Hold a sub-order (idempotent: one open hold per source). Returns the hold id. */
export function addHold(ctx: Ctx, ref: SubOrderRef, opts: { source: HoldSource; reason: string; by?: string }): number {
  const db = sq(ctx);
  const open = db.query("SELECT id FROM order_holds WHERE ref_kind = ? AND ref_id = ? AND source = ? AND released_at IS NULL").get(ref.kind, ref.id, opts.source) as { id: number } | null;
  if (open) return open.id;
  const row = db.query("INSERT INTO order_holds (ref_kind, ref_id, source, reason, release_by, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id")
    .get(ref.kind, ref.id, opts.source, opts.reason.slice(0, 500), HOLD_SOURCES[opts.source].releaseBy.join(","), opts.by ?? "system", now()) as { id: number };
  auditRow(ctx, opts.by ?? "system", "hold.added", `${ref.kind}:${ref.id}`, { source: opts.source, reason: opts.reason }, { operatorType: opts.by === "customer" ? "customer" : "system" });
  return row.id;
}

export function openHolds(ctx: Ctx, ref: SubOrderRef): HoldRow[] {
  return sq(ctx).query("SELECT * FROM order_holds WHERE ref_kind = ? AND ref_id = ? AND released_at IS NULL ORDER BY id").all(ref.kind, ref.id) as HoldRow[];
}
export function isHeld(ctx: Ctx, ref: SubOrderRef): boolean {
  return !!sq(ctx).query("SELECT 1 FROM order_holds WHERE ref_kind = ? AND ref_id = ? AND released_at IS NULL LIMIT 1").get(ref.kind, ref.id);
}

/**
 * Release the open holds of the given sources that `by` may release.
 * `outcome`: released (goes on to delivery) or rejected (refunded / voided).
 * Returns how many were released by this call.
 */
export function releaseHolds(ctx: Ctx, ref: SubOrderRef, opts: { sources: HoldSource[] | "all"; by: ReleaseBy; who?: string; note?: string; outcome?: "released" | "rejected" }): number {
  let n = 0;
  for (const h of openHolds(ctx, ref)) {
    if (opts.sources !== "all" && !opts.sources.includes(h.source)) continue;
    if (!h.release_by.split(",").includes(opts.by)) continue;
    const r = sq(ctx).query("UPDATE order_holds SET released_at = ?, released_by = ?, release_note = ?, outcome = ? WHERE id = ? AND released_at IS NULL")
      .run(now(), opts.who ?? opts.by, (opts.note ?? "").slice(0, 500), opts.outcome ?? "released", h.id);
    if (r.changes === 1) {
      n++;
      auditRow(ctx, opts.who ?? opts.by, opts.outcome === "rejected" ? "hold.rejected" : "hold.released", `${ref.kind}:${ref.id}`, { source: h.source, holdId: h.id, note: opts.note ?? "" }, { operatorType: opts.by === "customer" ? "customer" : opts.by });
    }
  }
  return n;
}

/** Was this sub-order ever held for `source` and released (e.g. an approved coupon hold)? */
export function wasReleased(ctx: Ctx, ref: SubOrderRef, source: HoldSource): boolean {
  return !!sq(ctx).query("SELECT 1 FROM order_holds WHERE ref_kind = ? AND ref_id = ? AND source = ? AND released_at IS NOT NULL AND outcome = 'released' LIMIT 1").get(ref.kind, ref.id, source);
}
