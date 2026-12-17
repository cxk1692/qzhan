// 订单页「要处理」（后台重整第 7 步，2026-11-03）：原来的「待审核」（风控、优惠券）并进来，再加等你确认到账、手动发货、
// 发货没成功、不确定发出去没有。服务端先挑出要处理的单再取最新 100 单（老的待办不会被新订单挤掉），菜单上的数字和那页一样，
// 首页「要处理」的按钮也去这一页。列表上的字按改名词表（web/src/admin/orderWords.ts）。
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { orderTodo } from "../src/modules/order_todo";
import { orderBadges, orderTime, orderTodoLine } from "../../web/src/admin/orderWords";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "todo" }); }, 60_000);
afterAll(async () => { await s?.stop(); });

const DAY = 86_400_000;
function order(id: string, o: { status: string; pay: string; ful: string; hold?: string; holdReason?: string; coupon?: boolean; voided?: boolean; at?: number }) {
  const at = o.at ?? Date.now();
  s.db.query(`INSERT INTO orders (id, email, lookup_secret_hash, spec_id, brand_name, spec_name, fulfillment_name, fulfillment_option_id, payment_name, payment_method,
      base_yuan, payable_yuan, status, payment_status, fulfillment_status, hold_status, hold_reason, coupon_hold, voided, created_at, updated_at)
    VALUES (?, 'c@x.com', 'x', 1, '品牌', '规格', '自动发货', 1, '支付宝', 'alipay', 66, 66, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, o.status, o.pay, o.ful, o.hold ?? "", o.holdReason ?? "", o.coupon ? 1 : 0, o.voided ? 1 : 0, at, at);
}

describe("订单页「要处理」", () => {
  test("one thing per order, the most pressing; finished, refunded and voided orders have none", () => {
    const none = new Set<string>();
    const row = (x: Partial<{ status: string; paymentStatus: string; fulfillmentStatus: string; holdStatus: string; couponHold: number; voided: number }>) =>
      ({ id: "A", status: "已支付", paymentStatus: "已确认", fulfillmentStatus: "成功", holdStatus: "", couponHold: 0, voided: 0, ...x });
    expect(orderTodo(row({ status: "已提交", paymentStatus: "待核验", fulfillmentStatus: "排队" }), none)).toBe("pay");
    expect(orderTodo(row({ status: "已提交", paymentStatus: "核验异常" }), none)).toBe("paycheck");
    expect(orderTodo(row({ holdStatus: "risk_pending", fulfillmentStatus: "风控审核" }), none)).toBe("risk");
    expect(orderTodo(row({ holdStatus: "confirm_pending", fulfillmentStatus: "等顾客确认" }), none)).toBe("confirm");
    expect(orderTodo(row({ status: "已提交", paymentStatus: "待核验", holdStatus: "pending", couponHold: 1 }), none)).toBe("coupon");
    expect(orderTodo(row({ fulfillmentStatus: "待人工" }), none)).toBe("manual");
    expect(orderTodo(row({ fulfillmentStatus: "需人工" }), none)).toBe("manual"); // the old word
    expect(orderTodo(row({ fulfillmentStatus: "结果未知" }), none)).toBe("unknown");
    expect(orderTodo(row({ fulfillmentStatus: "失败" }), none)).toBe("failed");
    expect(orderTodo(row({ fulfillmentStatus: "执行中" }), new Set(["A"]))).toBe("failed"); // its delivery task failed
    expect(orderTodo(row({ status: "已交付" }), none)).toBe("");
    expect(orderTodo(row({ status: "已退款", fulfillmentStatus: "失败" }), none)).toBe("");
    expect(orderTodo(row({ status: "已取消", paymentStatus: "待核验" }), none)).toBe("");
    expect(orderTodo(row({ status: "已提交", paymentStatus: "待核验", voided: 1 }), none)).toBe("");
    // 第 9 次核对 G: the gateway said paid and 查单 didn't answer — also on an order the timeout had cancelled; gone once it is paid
    const unchecked = new Set(["A"]);
    expect(orderTodo(row({ status: "待支付", paymentStatus: "待支付", fulfillmentStatus: "待支付" }), none, unchecked)).toBe("gwcheck");
    expect(orderTodo(row({ status: "待支付", paymentStatus: "已取消", fulfillmentStatus: "已取消", voided: 1 }), none, unchecked)).toBe("gwcheck");
    expect(orderTodo(row({ status: "已支付" }), none, unchecked)).toBe("");
    expect(orderTodoLine({ todo: "gwcheck" } as never)?.button).toBe("再查一次");
  });

  test("要处理 lists every order waiting for the owner, even behind 100 newer ones; the menu number and the home page agree", async () => {
    const old = Date.now() - 10 * DAY;
    order("SA-T-PAY", { status: "已提交", pay: "待核验", ful: "排队", at: old });
    order("SA-T-RISK", { status: "已支付", pay: "已确认", ful: "风控审核", hold: "risk_pending", holdReason: "风险分 72（阈值 60）", at: old });
    order("SA-T-COUPON", { status: "已提交", pay: "待核验", ful: "排队", hold: "pending", coupon: true, at: old });
    order("SA-T-MANUAL", { status: "已支付", pay: "已确认", ful: "待人工", at: old });
    order("SA-T-UNKNOWN", { status: "已支付", pay: "已确认", ful: "结果未知", at: old });
    order("SA-T-FAILED", { status: "已支付", pay: "已确认", ful: "执行中", at: old });
    s.db.query("INSERT INTO fulfillment_tasks (id, order_id, status, created_at, updated_at) VALUES ('FT-T-1', 'SA-T-FAILED', 'failed', ?, ?)").run(old, old);
    order("SA-T-DONE", { status: "已交付", pay: "已确认", ful: "成功", at: old });
    order("SA-T-REFUNDED", { status: "已退款", pay: "已确认", ful: "失败", at: old });
    order("SA-T-VOID", { status: "已提交", pay: "待核验", ful: "排队", voided: true, at: old });
    for (let i = 0; i < 110; i++) order(`SA-T-NEW-${i}`, { status: "已交付", pay: "已确认", ful: "成功" });

    const all = await s.call("adminListOrders", { apiKey: OWNER_KEY });
    expect(all.orders.length).toBe(100);
    expect(all.orders.some((o: { id: string }) => o.id === "SA-T-PAY")).toBe(false); // the newest 100 alone would hide it

    const todo = await s.call("adminListOrders", { apiKey: OWNER_KEY, todoOnly: true });
    const got = Object.fromEntries(todo.orders.map((o: { id: string; todo: string }) => [o.id, o.todo]));
    expect(got).toEqual({ "SA-T-PAY": "pay", "SA-T-RISK": "risk", "SA-T-COUPON": "coupon", "SA-T-MANUAL": "manual", "SA-T-UNKNOWN": "unknown", "SA-T-FAILED": "failed" });
    expect(todo.orders.find((o: { id: string }) => o.id === "SA-T-RISK").holdReason).toBe("风险分 72（阈值 60）");
    expect(all.orders.every((o: { todo: string }) => o.todo === "")).toBe(true);

    const dash = await s.call("adminDashboard", { apiKey: OWNER_KEY });
    expect(dash.todoOrders).toBe(6);

    const brief = await s.call("adminBrief", { apiKey: OWNER_KEY });
    const pages = Object.fromEntries(brief.todos.filter((t: { key: string }) => ["pay", "hold", "manual", "failed"].includes(t.key)).map((t: { key: string; page: string }) => [t.key, t.page]));
    expect(Object.keys(pages).length).toBeGreaterThanOrEqual(3);
    expect(Object.values(pages).every((p) => p === "trade_review")).toBe(true);
  });

  test("the words on a card: the owner's terms, no 「未付款 · 等你确认到账」 at once, one line and one button for what to do", () => {
    const base = { kind: "order", emailStatus: "待发", emailAnomaly: false, partialBadge: "", customerNudged: false };
    const texts = (o: Parameters<typeof orderBadges>[0]) => orderBadges(o).map((b) => b.text);
    const waiting = { ...base, status: "已提交", paymentStatus: "待核验", fulfillmentStatus: "排队", todo: "pay" };
    expect(texts(waiting)).toEqual(["等你确认到账"]);
    expect(orderTodoLine(waiting)?.button).toBe("确认到账");
    expect(texts({ ...waiting, todo: "coupon" })).toEqual(["优惠券待审核"]); // held for the coupon: not 「等你确认到账」 yet
    expect(texts({ ...base, status: "已交付", paymentStatus: "已确认", fulfillmentStatus: "成功", emailStatus: "已发" })).toEqual(["已发货", "邮件已发"]);
    expect(texts({ ...base, status: "已交付", paymentStatus: "已确认", fulfillmentStatus: "排队" })).toEqual(["已发货"]); // never 「已发货 · 发货中」
    expect(texts({ ...base, status: "已支付", paymentStatus: "已确认", fulfillmentStatus: "执行中" })).toEqual(["已付款", "发货中"]);
    expect(texts({ ...base, status: "已支付", paymentStatus: "已确认", fulfillmentStatus: "结果未知", emailAnomaly: true })).toEqual(["已付款", "不确定发出去没有", "邮件没发出去"]);
    const risk = { ...base, status: "已支付", paymentStatus: "已确认", fulfillmentStatus: "风控审核", todo: "risk", holdReason: "风险分 72（阈值 60）" };
    expect(orderTodoLine(risk)).toMatchObject({ button: "放行发货", tone: "bad" });
    expect(orderTodoLine(risk)?.text).toContain("风险分 72（阈值 60）");
    expect(orderTodoLine({ ...base, status: "已交付", paymentStatus: "已确认", fulfillmentStatus: "成功", todo: "" })).toBeNull();
    // no admin words on a card
    for (const t of ["pay", "paycheck", "risk", "confirm", "coupon", "manual", "unknown", "failed"]) expect(orderTodoLine({ ...waiting, todo: t })?.text).not.toMatch(/核验|审计|干预|上游|实例/);
    const now = new Date(2026, 10, 3, 18, 0).getTime();
    expect(orderTime(new Date(2026, 10, 3, 14, 32).getTime(), now)).toBe("今天 14:32");
    expect(orderTime(new Date(2026, 10, 1, 9, 5).getTime(), now)).toBe("11-01 09:05");
    expect(orderTime(new Date(2025, 11, 30, 9, 5).getTime(), now)).toBe("2025-12-30");
  });
});
