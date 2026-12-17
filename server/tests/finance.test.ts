// Finance numbers (2026-10-20): a refunded order counts once as money in and
// once as money out; refunds follow the filters; CSV cells cannot run formulas.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer(); s.db.exec("UPDATE specs SET inventory_mode = 'manual', inventory_qty = 50 WHERE id = 1"); }, 30_000);
afterAll(async () => { await s?.stop(); });

test("net = received − refunded, with a full refund counted once", async () => {
  const base = (await s.call("adminFinanceDashboard", { apiKey: OWNER_KEY })).summary;
  const place = (email: string) => s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` });
  const a = await place(uniqueEmail());
  const b = await place(uniqueEmail());
  for (const o of [a, b]) await s.call("confirmPaid", { orderId: o.order.id, source: "admin", apiKey: OWNER_KEY });
  await s.call("refundOrder", { orderId: a.order.id, apiKey: OWNER_KEY, reason: "t", secondConfirm: true });
  const after = (await s.call("adminFinanceDashboard", { apiKey: OWNER_KEY })).summary;
  const each = a.order.payableYuan;
  expect(after.totalRevenue - base.totalRevenue).toBe(2 * each);
  expect(after.refundTotal - base.refundTotal).toBe(each);
  expect(after.netRevenue - base.netRevenue).toBe(each);
  // a filter on another product hides this refund too
  const other = (await s.call("adminFinanceDashboard", { apiKey: OWNER_KEY, specNames: ["不存在的商品"] })).summary;
  expect(other.refundTotal).toBe(0);
});

test("CSV cells that look like formulas are neutralised", async () => {
  s.db.query("UPDATE orders SET spec_name = '=cmd|calc' WHERE id = (SELECT id FROM orders ORDER BY created_at DESC LIMIT 1)").run();
  const csv = (await s.call("adminFinanceOverview", { apiKey: OWNER_KEY })).csv as string;
  expect(csv).toContain(`"'=cmd|calc"`);
  expect(csv).not.toContain(`"=cmd|calc"`);
});

// 收入页「按收款方式」（后台重整第 7 步）：同一批实收订单按收款方式分，加起来就是实收；没付的单不算
test("收入 by payment method adds up to the money received; unpaid orders are not in it", async () => {
  const now = Date.now();
  const ins = s.db.query(`INSERT INTO orders (id, email, lookup_secret_hash, spec_id, brand_name, spec_name, fulfillment_name, fulfillment_option_id, payment_name, payment_method,
      base_yuan, payable_yuan, status, payment_status, created_at, updated_at) VALUES (?, 'm@x.com', 'x', 1, '品牌', '规格', '自动发货', 1, ?, ?, ?, ?, ?, ?, ?, ?)`);
  ins.run("SA-METHOD-1", "USDT", "usdt", 30, 30, "已交付", "已确认", now, now);
  ins.run("SA-METHOD-2", "USDT", "usdt", 20, 20, "已支付", "已确认", now, now);
  ins.run("SA-METHOD-3", "USDT", "usdt", 99, 99, "已提交", "待核验", now, now);
  const r = await s.call("adminFinanceDashboard", { apiKey: OWNER_KEY, startDate: now - 1000 });
  const usdt = r.methodBreakdown.find((m: { method: string }) => m.method === "usdt");
  expect(usdt).toMatchObject({ name: "USDT", revenue: 50, orderCount: 2 });
  expect(r.methodBreakdown.reduce((a: number, m: { revenue: number }) => a + m.revenue, 0)).toBe(r.summary.totalRevenue);
});
