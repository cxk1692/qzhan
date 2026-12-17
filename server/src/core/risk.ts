// 地基 B · 风险档位 riskBand(分数) (统一规范 第 9 条; consolidates L4's riskBand from actions.ts).
//
// One place maps a risk score to what happens after payment. Thresholds live
// in the settings registry only:
//   score < risk_confirm_min                    pass    deliver
//   risk_confirm_min .. risk_confirm_max        verify  hold; the customer confirms by an emailed link
//   score >= risk_score_threshold               hold    the owner reviews (release or refund)
//   (refusing at order time: risk_refuse_enabled + risk_refuse_score, in createOrder)
// apart) passes.
//
// Which score counts: the SUB-ORDER's own score (RISK_SCOPE). A cart's items
// are scored and held one by one (USDT plan §6: 确认后各子订单分别过风控); the
// payment's highest score is only used for display (paymentRiskMax).
import type { Ctx } from "../space-sdk";
import { settingRaw, sq } from "./db";

export type RiskBand = "pass" | "verify" | "hold";
export const RISK_SCOPE = "sub_order" as const;

export function riskThreshold(ctx: Ctx): number {
  return Number(settingRaw(ctx, "risk_score_threshold", "50").trim()) || 50;
}
export function riskConfirmRange(ctx: Ctx): { min: number; max: number } {
  const min = Number(settingRaw(ctx, "risk_confirm_min", "30").trim());
  const max = Number(settingRaw(ctx, "risk_confirm_max", "49").trim());
  return { min: Number.isFinite(min) ? min : 30, max: Number.isFinite(max) ? max : 49 };
}
export function riskBand(ctx: Ctx, score: number): RiskBand {
  if (score >= riskThreshold(ctx)) return "hold";
  const { min, max } = riskConfirmRange(ctx);
  return score >= min && score <= max && min <= max ? "verify" : "pass";
}
/** The highest sub-order score of a payment (for display; decisions use each sub-order's own). */
export function paymentRiskMax(ctx: Ctx, paymentId: string): number {
  const r = sq(ctx).query("SELECT MAX(o.risk_score) AS m FROM payment_items i JOIN orders o ON o.id = i.ref_id WHERE i.payment_id = ? AND i.ref_kind = 'order'").get(paymentId) as { m: number | null } | null;
  return Number(r?.m ?? 0);
}
