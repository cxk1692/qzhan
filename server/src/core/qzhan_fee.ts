// 预存 + 按单手续费: the numbers both sides use — the 官网 (modules/qzhan_sales.ts: the
// checkout, the top-up and renewal pages) and the 总控台 (control/fee.ts: the balance and its book). One place, so the page never
// promises what the book does not do.

/** each paid order's share, in basis points (1 % = 100) */
export const FEE_RATE_BP: Record<string, number> = { basic: 100, pro: 200, flagship: 300 };
export const feeRateText = (plan: string) => `${(FEE_RATE_BP[plan] ?? 0) / 100}%`;
/** what opening a shop this way puts in */
export const FEE_DEPOSIT_FEN = 10_000;
export const FEE_TOPUP_MIN_FEN = 2_000;
export const FEE_TOPUP_MAX_FEN = 200_000;
export const FEE_BALANCE_MAX_FEN = 500_000;
/** under this the owner is told to top up */
export const FEE_LOW_FEN = 2_000;
/** AI 客服 opens free on 专业版 / 旗舰版 once the shop's paid orders (less refunds) came to this much */
export const FEE_AI_FREE_FEN = 1_000_000;
export const FEE_AI_PLANS = ["pro", "flagship"];
export const FEE_REFUND_DAYS = 30;
export const FEE_AUTO_REFUNDS_A_DAY = 5;
/** 退开店预存扣的手续费: Q站 keeps it, the rest
 * goes back. Only for a shop whose buyer accepted the 服务条款 that says so (FEE_REFUND_KEEP_MARKER): one opened under v11 gets it all back. */
export const FEE_REFUND_KEEP_FEN = 1_000;
export const FEE_REFUND_KEEP_MARKER = "退还时扣除手续费";
/** 银行卡指纹保留多久: a deposit that went back keeps it in its refund line this long (「每人只能退一次」);
 * otherwise only while the deposit can still be refunded (FEE_REFUND_DAYS), or until the shop is deleted */
export const FEE_FP_KEEP_DAYS = 730;
/** 每月可换一次 (月费 ↔ 按单付费) */
export const FEE_SWITCH_GAP_MS = 30 * 86_400_000;
/** a sentence only the 服务条款 with the two ways to pay has: the 官网 offers fees once its published terms say so */
export const FEE_TERMS_MARKER = "按成交额收取软件服务费";
export const fenText = (fen: number) => `${fen < 0 ? "-" : ""}¥${(Math.abs(fen) / 100).toFixed(2)}`;
