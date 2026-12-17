// Coupon fixes: a coupon made with the obvious inputs works at
// once (Beijing dates, last day included, empty limits = no limit, any case), saving
// never fails silently, a refusal says which condition failed, and the cart takes one
// coupon whose limits are shared with the product page.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { beijingDate, beijingDayMs, looksLikeSeveralCodes, normCouponCode, parseCouponDate } from "../src/coupon_rules";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
let unit = 0; // spec 1 + fulfillment option 1, before any coupon
beforeAll(async () => {
  s = await startServer();
  s.db.exec("UPDATE specs SET price_yuan = 100, inventory_mode = 'unlimited', max_per_order = 10 WHERE id = 1");
  s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('coupon_device_daily_limit', '1')");
  const r = await place();
  unit = r.order.payableYuan;
}, 60_000);
afterAll(async () => { await s?.stop(); });

const PASSWORD = "lookup-1234";
const DAY = 24 * 60 * 60 * 1000;
const today = () => beijingDate(Date.now());
const place = (extra: Record<string, unknown> = {}) =>
  s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: PASSWORD, ...extra });
const cart = (quantity: number, extra: Record<string, unknown> = {}) =>
  s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity }], paymentOptionId: 3, email: uniqueEmail(), lookupPassword: PASSWORD, ...extra });
const save = (args: Record<string, unknown>) => s.call("adminUpsertCoupon", { apiKey: OWNER_KEY, couponType: "amount_off", discountYuan: 10, ...args });
const preview = (code: string, extra: Record<string, unknown> = {}) => s.call("previewCoupon", { specId: 1, code, subtotalYuan: unit, ...extra });
const used = (code: string) => (s.db.query("SELECT used_count n FROM coupons WHERE code = ?").get(code) as any).n as number;

describe("coupon dates are Beijing dates", () => {
  test("a date is the whole Beijing day: from = 00:00, to = 23:59:59.999 (UTC+8)", () => {
    expect(beijingDayMs("2026-10-27", false)).toBe(Date.UTC(2026, 9, 26, 16, 0, 0));
    expect(beijingDayMs("2026-10-27", true)).toBe(Date.UTC(2026, 9, 27, 16, 0, 0) - 1);
    expect(beijingDayMs("2026-02-30", false)).toBeNull();
    expect(parseCouponDate("2026-10-27T09:30", "from")).toBe(Date.UTC(2026, 9, 27, 1, 30));
    expect(parseCouponDate("", "to")).toBeNull();
    expect(parseCouponDate(1_800_000_000_000, "to")).toBe(1_800_000_000_000);
    expect(parseCouponDate("27/10/2026", "to")).toBeUndefined();
  });

  test("made today with from = to = today (Beijing): usable right away, on its last day", async () => {
    const r = await save({ code: "TODAY1", validFrom: today(), validTo: today() });
    expect(r.ok).toBe(true);
    expect(r.warning).toBe("");
    const row = s.db.query("SELECT valid_from f, valid_to t FROM coupons WHERE code = 'TODAY1'").get() as any;
    expect(row.t - row.f).toBe(DAY - 1);
    expect(row.t).toBeGreaterThan(Date.now());
    const o = await place({ couponCode: "TODAY1" });
    expect(o.ok).toBe(true);
    expect(o.order.discountYuan).toBe(10);
  });

  test("an end date already over is refused when saving, with the reason", async () => {
    const r = await save({ code: "PAST1", validTo: beijingDate(Date.now() - 2 * DAY) });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("coupon_already_expired");
    expect(r.reason).toContain("北京时间");
  });

  test("a start date in the future saves with a warning, and checkout says it has not started", async () => {
    const r = await save({ code: "SOON1", validFrom: beijingDate(Date.now() + 3 * DAY) });
    expect(r.ok).toBe(true);
    expect(r.warning).toContain("起才能用");
    const p = await preview("SOON1");
    expect(p.reason).toBe("not_started");
    expect(p.validFrom).toMatch(/^\d{4}-\d{2}-\d{2} 00:00$/);
    expect((await place({ couponCode: "SOON1" })).reason).toBe("coupon_not_started");
    // the admin list shows each coupon's state, Beijing dates for the edit form, and every product to pick from
    const list = await s.call("adminListCoupons", { apiKey: OWNER_KEY });
    const soon = list.coupons.find((c: any) => c.code === "SOON1");
    expect([soon.state, soon.validFromDate]).toEqual(["not_started", beijingDate(Date.now() + 3 * DAY)]);
    expect(list.coupons.find((c: any) => c.code === "TODAY1").state).toBe("usable");
    expect(list.specs.some((sp: any) => sp.id === 1)).toBe(true);
  });
});

describe("saving a coupon never fails silently", () => {
  test("only code + amount: no name, empty limits = no limit; usable many times", async () => {
    const r = await save({ code: "PLAIN1", name: "", maxUses: "", perEmailMax: "", minSpendYuan: "", specId: "" });
    expect(r.ok).toBe(true);
    const row = s.db.query("SELECT name, max_uses m, per_email_max p, enabled e FROM coupons WHERE code = 'PLAIN1'").get() as any;
    expect(row).toEqual({ name: "PLAIN1", m: 0, p: 0, e: 1 });
    for (let i = 0; i < 3; i++) expect((await place({ couponCode: "PLAIN1" })).ok).toBe(true);
    expect(used("PLAIN1")).toBe(3);
  });

  test("numbers typed as text are read; a wrong field comes back as a sentence, not an HTTP error", async () => {
    expect((await save({ code: "TEXT1", discountYuan: "15", maxUses: "5" })).ok).toBe(true);
    const bad = await s.raw("adminUpsertCoupon", { apiKey: OWNER_KEY, code: "DEC1", couponType: "amount_off", discountYuan: 9.9 });
    expect(bad.status).toBe(200);
    expect(((await bad.json()) as any).data.reason).toContain("整数");
    expect((await save({ code: "ZERO1", discountYuan: 0 })).reason).toContain("优惠金额要大于 0");
    expect((await save({ code: "SPEC404", specId: 99999 })).reason).toStartWith("coupon_spec_not_found");
    expect((await save({ code: "SPECX", specId: "abc" })).reason).toStartWith("coupon_spec_invalid");
    expect((await save({ code: "HAS SPACE" })).reason).toStartWith("coupon_code_space");
    expect((await save({ code: "" })).reason).toStartWith("coupon_code_required");
    expect((await save({ code: "BADDATE", validTo: "next week" })).reason).toStartWith("coupon_date_invalid");
  });

  test("codes are not case sensitive: a customer's lower case and spaces work; the same code in other case is a duplicate", async () => {
    expect((await save({ code: "Vip20", discountYuan: 20 })).ok).toBe(true);
    expect((await save({ code: "VIP20" })).reason).toStartWith("coupon_code_exists");
    const o = await place({ couponCode: "  vip 20 " });
    expect(o.ok).toBe(true);
    expect(o.order.couponCode).toBe("Vip20");
    expect(normCouponCode("ｖｉｐ２０")).toBe("vip20"); // full-width input
  });
});

describe("a refused coupon says why", () => {
  test("expired / used up / below minimum / other product / disabled / unknown", async () => {
    await save({ code: "OLD1" });
    s.db.exec(`UPDATE coupons SET valid_to = ${Date.now() - 1000} WHERE code = 'OLD1'`);
    expect((await place({ couponCode: "OLD1" })).reason).toBe("coupon_expired");

    await save({ code: "ONCE1", maxUses: 1 });
    expect((await place({ couponCode: "ONCE1" })).ok).toBe(true);
    expect((await place({ couponCode: "ONCE1" })).reason).toBe("coupon_used_up");

    await save({ code: "MIN1", couponType: "threshold_off", minSpendYuan: unit + 1 });
    const m = await preview("MIN1");
    expect([m.reason, m.minSpendYuan]).toEqual(["min_spend", unit + 1]);
    expect((await place({ couponCode: "MIN1" })).reason).toBe("coupon_min_spend");

    await save({ code: "SPEC2", specId: 2 });
    expect((await place({ couponCode: "SPEC2" })).reason).toBe("coupon_wrong_spec");

    await save({ code: "OFF1", enabled: 0 });
    expect((await place({ couponCode: "OFF1" })).reason).toBe("coupon_disabled");
    expect((await place({ couponCode: "NOSUCH" })).reason).toBe("coupon_not_found");
  });

  test("used today on this device: the coupon box says so before ordering (limit 1 per day)", async () => {
    await save({ code: "DEV1" });
    const device = `dev-${Date.now()}`;
    expect((await preview("DEV1", { deviceCode: device })).ok).toBe(true);
    expect((await place({ couponCode: "DEV1", deviceCode: device })).ok).toBe(true);
    expect((await preview("DEV1", { deviceCode: device })).reason).toBe("device_daily_used");
    expect((await preview("DEV1", { deviceCode: `${device}-other` })).ok).toBe(true);
  });
});

describe("cart: one coupon per payment, limits shared with the product page", () => {
  test("a cart with a coupon gets the discount; the lead order carries the code and the use", async () => {
    await save({ code: "CART10", discountYuan: 10 });
    const p = await s.call("previewCartCoupon", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 3 }], code: "cart10" });
    expect([p.ok, p.discountYuan, p.payableYuan]).toEqual([true, 10, 3 * unit - 10]);
    const r = await cart(3, { couponCode: "cart10" });
    expect(r.ok).toBe(true);
    expect(r.payableYuan).toBe(3 * unit - 10);
    const lead = s.db.query("SELECT coupon_code c, discount_yuan d, payable_yuan p FROM orders WHERE id = ?").get(r.leadOrderId) as any;
    expect(lead).toEqual({ c: "CART10", d: 10, p: unit - 10 });
    expect((s.db.query("SELECT payable_yuan p FROM carts WHERE id = ?").get(r.cartId) as any).p).toBe(3 * unit - 10);
    expect(used("CART10")).toBe(1);
    expect((s.db.query("SELECT COUNT(*) n FROM coupon_redemptions WHERE order_id = ?").get(r.leadOrderId) as any).n).toBe(1);
  });

  test("a discount larger than one item is spread over the items; the total is right", async () => {
    await save({ code: "BIG", discountYuan: unit + 30 });
    const r = await cart(3, { couponCode: "BIG" });
    expect(r.payableYuan).toBe(3 * unit - (unit + 30));
    const rows = s.db.query("SELECT discount_yuan d, payable_yuan p FROM orders WHERE cart_id = ?").all(r.cartId) as any[];
    expect(rows.reduce((n, o) => n + o.d, 0)).toBe(unit + 30);
    expect(rows.every((o) => o.p >= 0)).toBe(true);
  });

  test("used once on a product page (limit 1): the cart refuses it", async () => {
    await save({ code: "SHARE1", maxUses: 1 });
    expect((await place({ couponCode: "SHARE1" })).ok).toBe(true);
    const r = await cart(2, { couponCode: "SHARE1" });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("coupon_used_up");
  });

  test("used in a cart: it counts against the same limit (product page refused), and the email limit is shared too", async () => {
    await save({ code: "SHARE2", maxUses: 1 });
    expect((await cart(2, { couponCode: "SHARE2" })).ok).toBe(true);
    expect(used("SHARE2")).toBe(1);
    expect((await place({ couponCode: "SHARE2" })).reason).toBe("coupon_used_up");

    await save({ code: "MAIL1", perEmailMax: 1 });
    const email = uniqueEmail();
    expect((await cart(2, { couponCode: "MAIL1", email })).ok).toBe(true);
    expect((await place({ couponCode: "MAIL1", email })).reason).toBe("coupon_per_email_used_up");
  });

  test("a cart's coupon counts once against the per-device daily limit", async () => {
    await save({ code: "DEV2" });
    const device = `cart-dev-${Date.now()}`;
    expect((await cart(2, { couponCode: "DEV2", deviceCode: device })).ok).toBe(true);
    expect((await preview("DEV2", { deviceCode: device })).reason).toBe("device_daily_used");
    expect((await cart(2, { couponCode: "DEV2", deviceCode: device })).reason).toBe("coupon_device_daily_used");
  });

  test("one coupon per cart: several codes in one payment are refused", async () => {
    await save({ code: "ONEA" });
    await save({ code: "ONEB" });
    expect(looksLikeSeveralCodes("ONEA,ONEB")).toBe(true);
    const r = await cart(2, { couponCode: "ONEA,ONEB" });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("coupon_one_coupon_only");
    expect((await place({ couponCode: "ONEA；ONEB" })).reason).toBe("coupon_one_coupon_only");
    expect(used("ONEA") + used("ONEB")).toBe(0);
  });

  test("cancelling the cart's lead order gives the coupon use back", async () => {
    await save({ code: "BACK2", maxUses: 1 });
    const r = await cart(2, { couponCode: "BACK2" });
    expect(used("BACK2")).toBe(1);
    const c = await s.call("adminCancelOrder", { apiKey: OWNER_KEY, orderId: r.leadOrderId, reason: "test", secondConfirm: true });
    expect(c.ok).toBe(true);
    expect(used("BACK2")).toBe(0);
    expect((await place({ couponCode: "BACK2" })).ok).toBe(true);
  });

  test("a coupon covering the whole cart: nothing to pay, the cart is paid at once", async () => {
    await save({ code: "FREECART", couponType: "full_free", discountYuan: 0 });
    const r = await cart(2, { couponCode: "FREECART" });
    expect(r.ok).toBe(true);
    expect(r.payableYuan).toBe(0);
    const rows = s.db.query("SELECT status, payment_status ps FROM orders WHERE cart_id = ?").all(r.cartId) as any[];
    expect(rows.every((o) => o.ps === "已确认")).toBe(true);
  });
});
