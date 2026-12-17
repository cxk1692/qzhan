// 卖满 N 单再实名: one way of saying when the 实名 comes, for the 官网, the
// 店主手册 and the shop's admin. The 总控台 sends both numbers; 0 orders = 先实名 (the old way).
export const yuanWords = (y: number) => (y >= 10_000 && y % 10_000 === 0 ? `${y / 10_000} 万元` : `${y} 元`);
/** 「卖满 100 单或累计收款满 1 万元」 (no amount from an older 官网 → orders only) */
export const kycWhen = (orders: number, yuan = 0) => (yuan > 0 ? `卖满 ${orders} 单或累计收款满 ${yuanWords(yuan)}` : `卖满 ${orders} 单`);
