// BBpay 停服
// BBpay stops on 2027-01-18. Q站 turns its own BBpay off a week before, on 2027-01-11 at 10:00 Beijing, by itself:
// - the 总控台 leaves the widget 「bbpay」 out of every shop's features (all three tiers), so a shop's 「支付宝自动到账（BBpay）」
//   card locks and its buyers no longer see BBpay; the shop checks the date itself too, in case its state is old;
// - the 官网 no longer offers 「用支付宝付（BBpay）」 for Q站's own fees (Stripe and USDT stay).
// Payments started before that still settle: BBpay's callbacks and 查单 are not gated, only new payments.
export const BBPAY_STOP_DAY = "2027-01-18";
/** 2027-01-11 10:00 Beijing = 02:00 UTC (a test shop started with SA_TEST_BBPAY_OFF_AT is already past it) */
export const BBPAY_OFF_AT = Number(process.env.SA_TEST_BBPAY_OFF_AT) || Date.UTC(2027, 0, 11, 2, 0, 0);
export const bbpayOff = (at: number = Date.now()): boolean => at >= BBPAY_OFF_AT;
