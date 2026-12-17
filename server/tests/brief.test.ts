// 首页经营简报 + 开店清单 + 经营日报 (后台重整第 3 步, 2026-11-02). The money is 收入报表's (paid orders less refunds that
// arrived), counted in the shop's day; a milestone shows only once reached; the owner's daily email carries no codes and no
// customer emails, and stops when the owner switches it off.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => {
  s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "brief" });
  s.db.query("INSERT INTO settings (key, value) VALUES ('alert_email', 'owner@shop.example') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
}, 60_000);
afterAll(async () => { await s?.stop(); });

let n = 0;
/** a paid order straight in the table (the brief only reads) */
function paidOrder(opts: { yuan: number; email: string; at?: number; status?: string; cart?: string }): string {
  const id = `SA-BRIEF-${++n}`;
  const at = opts.at ?? Date.now();
  s.db.query(`INSERT INTO orders (id, email, lookup_secret_hash, spec_id, brand_name, spec_name, fulfillment_name, fulfillment_option_id, payment_name, payment_method,
      base_yuan, payable_yuan, status, payment_status, paid_at, cart_id, created_at, updated_at)
    VALUES (?, ?, 'x', 1, '品牌', '规格', '自动发货', 1, '支付宝', 'alipay', ?, ?, ?, '已确认', ?, ?, ?, ?)`)
    .run(id, opts.email, opts.yuan, opts.yuan, opts.status ?? "已交付", at, opts.cart ?? null, at, at);
  return id;
}
const brief = () => s.call("adminBrief", { apiKey: OWNER_KEY });

describe("首页经营简报", () => {
  test("a new shop: no made-up numbers, no milestone yet, the next one is the first order; the 开店清单 shows", async () => {
    const b = await brief();
    expect(b.ok).toBe(true);
    expect(b).toMatchObject({ totalOrders: 0, windowFen: 0, deltaPct: null, milestone: null, next: { title: "第一单" } });
    expect(b.setup.show).toBe(true);
    expect(b.setup.items.map((i: { key: string }) => i.key)).toEqual(["profile", "pay", "product", "codes", "legal", "order"]);
    expect(b.setup.items.find((i: { key: string }) => i.key === "order").done).toBe(false);
    expect(b.todos.some((t: { key: string }) => t.key === "mail")).toBe(true); // a new hosted shop's mail is still 测试
    expect(b.status.tone).not.toBe("ok");
  });

  test("the money matches 收入报表 (paid orders less refunds that arrived); a cart is one order; a refund takes money off", async () => {
    paidOrder({ yuan: 75, email: "a@x.com" });
    paidOrder({ yuan: 128, email: "B@x.com " });
    paidOrder({ yuan: 45, email: "b@x.com", cart: "CART-1" });
    paidOrder({ yuan: 45, email: "b@x.com", cart: "CART-1" });
    s.db.query("INSERT INTO orders (id, email, lookup_secret_hash, spec_id, brand_name, spec_name, fulfillment_name, fulfillment_option_id, payment_name, payment_method, base_yuan, payable_yuan, status, payment_status, created_at, updated_at) VALUES ('SA-UNPAID', 'c@x.com', 'x', 1, '品牌', '规格', '自动发货', 1, '支付宝', 'alipay', 99, 99, '已提交', '待核验', ?, ?)").run(Date.now(), Date.now());
    let b = await brief();
    expect(b.windowFen).toBe((75 + 128 + 45 + 45) * 100);
    expect(b.totalOrders).toBe(3); // the two cart rows are one purchase
    expect(b.customers).toBe(2); // emails compared without case and spaces
    expect(b.repeatCustomers).toBe(1);
    expect(b.todayFen).toBe(b.windowFen);
    expect(b.series.at(-1)).toBe(b.windowFen);
    expect(b.todos.find((t: { key: string }) => t.key === "pay").text).toBe("1 笔付款等你确认到账");
    const fin = await s.call("adminFinanceDashboard", { apiKey: OWNER_KEY });
    expect(b.windowFen).toBe(Math.round(fin.summary.netRevenue * 100));
    s.db.query("INSERT INTO refund_records (id, order_id, amount_yuan, status, created_at, updated_at) VALUES ('RF-1', 'SA-BRIEF-1', 75, '已到账', ?, ?)").run(Date.now(), Date.now());
    b = await brief();
    expect(b.windowFen).toBe((128 + 45 + 45) * 100);
    expect(b.windowFen).toBe(Math.round((await s.call("adminFinanceDashboard", { apiKey: OWNER_KEY })).summary.netRevenue * 100));
    expect(b.series.at(-1)).toBe((75 + 128 + 45 + 45) * 100); // the line is money received: it never goes down
  });

  test("milestones only once reached: 第一单 and 第一位回头客 now; 第 10 单 and ¥1,000 not yet; the next stop is ¥1,000", async () => {
    const b = await brief();
    expect(["第一单", "第一位回头客"]).toContain(b.milestone.title);
    expect(b.next.title).toBe("累计收款 ¥1,000");
    expect(b.next.remainingFen).toBe(100000 - (75 + 128 + 90) * 100);
    for (let i = 0; i < 8; i++) paidOrder({ yuan: 100, email: `m${i}@x.com` }); // ¥293 + ¥800: past ¥1,000, 11 orders
    const after = await brief();
    expect(after.totalOrders).toBe(11);
    expect(["第 10 单", "累计收款满 ¥1,000"]).toContain(after.milestone.title);
    expect(after.next.title).toBe("累计收款 ¥5,000");
  });

  test("开店清单: checked from the real state; 收起 keeps it folded away", async () => {
    let b = await brief();
    expect(b.setup.items.find((i: { key: string }) => i.key === "order").done).toBe(true);
    // a hosted shop's owner changes nothing before accepting the 禁售清单 (core/platform.ts), this switch included
    expect((await s.call("adminDismissSetupChecklist", { apiKey: OWNER_KEY })).reason).toStartWith("aup_required");
    const plan = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
    expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: plan.aupVersion })).ok).toBe(true);
    expect((await s.call("adminDismissSetupChecklist", { apiKey: OWNER_KEY })).ok).toBe(true);
    b = await brief();
    expect(b.setup.show).toBe(false);
  });
});

describe("经营日报", () => {
  const sent = () => s.db.query("SELECT subject, body FROM email_logs WHERE template_key = 'owner_daily_brief'").all() as { subject: string; body: string }[];

  test("once a day after 09:00 in the shop's time zone: yesterday's money, orders, customers — no codes, no customer emails", async () => {
    // a time zone where it is past 09:00 right now (the server's clock is the real one)
    const zones = ["Pacific/Kiritimati", "Pacific/Auckland", "Asia/Tokyo", "Asia/Shanghai", "Asia/Kolkata", "Europe/Moscow", "Europe/London", "America/Sao_Paulo", "America/New_York", "America/Chicago", "America/Los_Angeles", "Pacific/Honolulu", "Pacific/Pago_Pago"];
    const hourIn = (tz: string) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(new Date()));
    const tz = zones.find((z) => hourIn(z) >= 9 && hourIn(z) <= 22)!;
    expect(tz).toBeTruthy();
    s.db.query("INSERT INTO settings (key, value) VALUES ('site_timezone', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(tz);
    paidOrder({ yuan: 66, email: "secret.customer@x.com", at: Date.now() - 86_400_000 }); // yesterday in the shop's day
    const before = sent().length;
    await s.call("emailTick", { apiKey: OWNER_KEY });
    await s.call("emailTick", { apiKey: OWNER_KEY }); // the same day: no second email
    const mails = sent().slice(before);
    expect(mails.length).toBe(1);
    expect(mails[0]!.subject).toContain("经营日报");
    expect(mails[0]!.subject).toContain("¥66.00");
    expect(mails[0]!.body).not.toContain("secret.customer@x.com");
    expect(mails[0]!.body).not.toContain("SA-BRIEF");
    // a hosted shop no longer gets aiqq.io's operations summary
    expect((s.db.query("SELECT COUNT(*) n FROM email_logs WHERE template_key = 'daily_summary'").get() as { n: number }).n).toBe(0);
  });

  test("a day without an order still gets its 日报; a sleeping shop gets none, and gets it again once awake", async () => {
    const again = () => s.db.query("DELETE FROM alert_throttle WHERE kind LIKE 'daily_brief:%'").run();
    s.db.query("DELETE FROM orders").run();
    again();
    let before = sent().length;
    await s.call("emailTick", { apiKey: OWNER_KEY });
    expect(sent().length).toBe(before + 1);
    expect(sent().at(-1)!.subject).toContain("¥0.00");
    const flag = join(s.dir, "SLEEPING");
    writeFileSync(flag, "2026-11-06");
    again();
    before = sent().length;
    await s.call("emailTick", { apiKey: OWNER_KEY });
    expect(sent().length).toBe(before);
    rmSync(flag);
    await s.call("emailTick", { apiKey: OWNER_KEY });
    expect(sent().length).toBe(before + 1);
  });

  test("switched off in 店铺 › 邮件: nothing is sent", async () => {
    s.db.query("UPDATE email_scenarios SET enabled = 0 WHERE event_key = 'owner_daily_brief'").run();
    s.db.query("DELETE FROM alert_throttle WHERE kind LIKE 'daily_brief:%'").run();
    const before = sent().length;
    await s.call("emailTick", { apiKey: OWNER_KEY });
    expect(sent().length).toBe(before);
  });
});
