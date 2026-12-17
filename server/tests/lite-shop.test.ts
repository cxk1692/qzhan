// 基础版 is the single page now, so what a shop's customers see is this page: coupons work here, and the server's
// rounded-down stock figure (publicStock hides the real count) is not shown as if it were the count: with 5 codes it said 「库存 1」.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const page = (name: string) => readFileSync(join(import.meta.dir, "../../web/src", name), "utf8");

describe("the single page", () => {
  test("shows a word for the stock, never the rounded figure", () => {
    expect(page("LiteShop.tsx")).not.toContain("库存 ${spec.inventoryQty}");
    expect(page("LiteShop.tsx")).toContain('spec.stockLevel === "low" ? "少量" : "现货"');
  });
  test("the checkout checks a coupon with the same action as the full shop and sends it with the order", () => {
    const c = page("LiteCheckout.tsx");
    expect(c).toContain("api.previewCoupon(");
    expect(c).toContain("couponCode: couponNow?.code");
    expect(c).toContain('pinnedRate: pay.methodKey === "usdt" ? quote?.rate : undefined'); // USDT at the owner's rate, not the old fixed 6.64
    expect(c).toContain("couponRefusal(");
  });
});
