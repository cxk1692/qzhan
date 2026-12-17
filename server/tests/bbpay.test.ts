// BBpay (2026-11-02): the shop owner's own BBpay merchant (money straight to the owner's Alipay). The order id goes to
// BBpay with the shop's prefix (BBpay's out_trade_no is unique across all of BBpay); the per-order notify is a signed
// form (HMAC-SHA256 with the owner's whsec_ key); a test key's sandbox payments and a live key's real ones never mix.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { bbpayPayment, bbpaySign, bbpayTradeNo } from "../src/plugins/adapters/payments";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const WHSEC = "whsec_test_0123456789";
const created: { auth: string; body: Record<string, string> }[] = [];
const paid = new Set<string>();
const closed = new Set<string>(); // BBpay closes a number after 15 minutes unpaid; it never opens again
const open = new Map<string, string>(); // number -> amount
const fake = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method === "POST" && url.pathname === "/api/vibe/orders") {
      const body = (await req.json()) as Record<string, string>;
      created.push({ auth: req.headers.get("authorization") ?? "", body });
      // 免费体验 (2026-11-20): a trial account's live orders are refused until the first month is paid
      if (req.headers.get("authorization") === "Bearer bbp_live_trial01") return Response.json({ error: "先付第一个月" }, { status: 402 });
      const no = body.out_trade_no ?? "";
      if (no.startsWith("SUB")) return Response.json({ error: "bad out_trade_no" }, { status: 400 });
      if (paid.has(no) || closed.has(no) || (open.has(no) && open.get(no) !== body.amount)) return Response.json({ error: "out_trade_no exists" }, { status: 409 });
      open.set(no, body.amount ?? "");
      return Response.json({ out_trade_no: no, pay_url: `https://bbpay.example/pay/${no}`, livemode: false });
    }
    if (req.method === "GET" && url.pathname === "/api/vibe/account") {
      // 免费体验: BBpay sets its paid-until before the grace period (a past day)
      const auth = req.headers.get("authorization");
      if (auth === "Bearer bbp_test_trial01" || auth === "Bearer bbp_live_trial01") return Response.json({ name: "体验店", plan: "basic", expires_at: "2026-11-01", grace_until: "2026-11-04", status: "trial", livemode: auth === "Bearer bbp_live_trial01" });
      return auth === "Bearer bbp_test_abcdef" ? Response.json({ name: "测试店", plan: "basic", expires_at: "2027-03-01", grace_until: "2027-03-04", status: "active", livemode: false }) : Response.json({ error: "bad key" }, { status: 401 });
    }
    const m = /^\/api\/vibe\/orders\/(.+)$/.exec(url.pathname);
    if (req.method === "GET" && m) {
      const no = decodeURIComponent(m[1]!);
      const st = paid.has(no) ? "TRADE_SUCCESS" : closed.has(no) ? "TRADE_CLOSED" : open.has(no) ? "WAIT_BUYER_PAY" : "";
      return st ? Response.json({ out_trade_no: no, trade_status: st, total_amount: open.get(no) ?? "75.00", trade_no: `t-${no}`, livemode: false }) : Response.json({ error: "not found" }, { status: 404 });
    }
    return new Response("{}", { status: 404 });
  },
});

let s: TestServer;
let methodId = 0;
beforeAll(async () => {
  s = await startServer({ PAY_NOTIFY_BASE: "https://shop.example" });
  s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('bb-1', 'BBpay 测试', 'bbpay', 'live', 1, ?, ?)")
    .run(`http://127.0.0.1:${fake.port}`, JSON.stringify({ api_key: "bbp_test_abcdef", api_secret: WHSEC }));
  methodId = Number(s.db.query("INSERT INTO payment_methods (name, method_key, description, bound_instance_key, is_active, sort_order) VALUES ('支付宝（BBpay）', 'bbpay', '', 'bb-1', 1, 9)").run().lastInsertRowid);
  s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (1, ?, 9)").run(methodId);
}, 30_000);
afterAll(async () => {
  await s?.stop();
  fake.stop(true);
});

const PASSWORD = "lookup-1234";
const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
async function place() {
  const email = uniqueEmail();
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: methodId, email, emailConfirm: email, lookupPassword: PASSWORD });
  expect(r.ok).toBe(true);
  return { id: r.order.id as string, email };
}
const notify = (fields: Record<string, string>, secret = WHSEC) => {
  const p: Record<string, string> = { event: "payment.succeeded", trade_status: "TRADE_SUCCESS", trade_no: "2026110222001", livemode: "false", paid_at: "2026-11-02T15:00:00Z", notify_id: `n-${Math.random()}`, timestamp: String(Math.floor(Date.now() / 1000)), ...fields };
  p.sign = bbpaySign(p, secret);
  return fetch(`${s.url}/pay/notify/bb-1`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(p) });
};

describe("BBpay", () => {
  test("create: the owner's key, our order id with the shop's prefix, the per-order notify; phone wap, computer page", async () => {
    const o = await place();
    const r = await s.call("bbpayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    expect(r.ok).toBe(true);
    expect(r.payUrl).toBe(`https://bbpay.example/pay/aiqq-${o.id}`);
    const sent = created.at(-1)!;
    expect(sent.auth).toBe("Bearer bbp_test_abcdef");
    expect(sent.body).toMatchObject({ out_trade_no: `aiqq-${o.id}`, amount: r.payableYuan, channel: "wap", notify_url: "https://shop.example/pay/notify/bb-1" });
    expect(order(o.id).gateway_payable).toBe(r.payableYuan);
    expect((await s.call("bbpayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD, device: "pc" })).ok).toBe(true);
    expect(created.at(-1)!.body.channel).toBe("page");
  });

  test("手续费 set on the card: the shop shows it, BBpay is asked for the amount with it, and the order keeps that amount; 0 takes it off; the keys stay", async () => {
    expect((await s.call("adminPayCardSave", { apiKey: OWNER_KEY, kind: "bbpay", feePercent: 2 })).ok).toBe(true);
    expect((await s.call("getStorefront", {})).settings.fee_rate_bbpay).toBe("0.02");
    const o = await place();
    const r = await s.call("bbpayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    expect(r.ok).toBe(true);
    expect(Number(r.payableYuan)).toBeCloseTo(Math.round(Number(r.orderAmountYuan) * 102) / 100, 2);
    expect(Number(r.payableYuan)).toBeGreaterThan(Number(r.orderAmountYuan));
    expect(created.at(-1)!.body.amount).toBe(r.payableYuan);
    expect(order(o.id).gateway_payable).toBe(r.payableYuan);
    expect(created.at(-1)!.auth).toBe("Bearer bbp_test_abcdef");
    expect((await s.call("adminPayCardSave", { apiKey: OWNER_KEY, kind: "bbpay", feePercent: 0 })).ok).toBe(true);
    expect((await s.call("getStorefront", {})).settings.fee_rate_bbpay).toBe("0");
  });

  test("notify: a signed, fresh, sandbox-for-a-test-key notice pays the order once; bad sign, stale, foreign or live ones are refused", async () => {
    const o = await place();
    const c = await s.call("bbpayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    const base = { out_trade_no: `aiqq-${o.id}`, amount: c.payableYuan };
    expect(await (await notify(base, "whsec_wrong")).text()).toBe("fail");
    expect(await (await notify({ ...base, timestamp: String(Math.floor(Date.now() / 1000) - 600) })).text()).toBe("fail");
    expect(await (await notify({ ...base, livemode: "true" })).text()).toBe("fail"); // a test key's order is never paid by a live notice
    expect(await (await notify({ ...base, out_trade_no: `othershop-${o.id}` })).text()).toBe("fail");
    expect(await (await notify({ ...base, amount: "1.00" })).text()).toBe("fail");
    expect(order(o.id).status).toBe("待支付");
    expect(await (await notify(base)).text()).toBe("success");
    expect(order(o.id)).toMatchObject({ status: expect.stringMatching(/已支付|已交付/), payment_proof: "bbpay:2026110222001", paid_source: "bbpay" });
    expect(await (await notify(base)).text()).toBe("success"); // retried: nothing twice
  });

  test("code check 4 (M): a refund notice (event=refund.succeeded) is never read as a payment; the owner gets one to-do to mark it refunded", async () => {
    const o = await place();
    const c = await s.call("bbpayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    const base = { out_trade_no: `aiqq-${o.id}`, amount: c.payableYuan, trade_no: "2026110399001" }; // payment proofs are unique site-wide
    // a refund notice for an unpaid order (the trade status still says success): nothing is paid
    expect(await (await notify({ ...base, event: "refund.succeeded", refund_amount: c.payableYuan })).text()).toBe("success");
    expect(order(o.id).status).toBe("待支付");
    expect(await (await notify(base)).text()).toBe("success");
    expect(order(o.id).status).toMatch(/已支付|已交付/);
    // refunded at BBpay after it was paid: the order does not change by itself; one to-do for the owner, however often BBpay repeats it
    for (let i = 0; i < 2; i++) expect(await (await notify({ ...base, event: "refund.succeeded", refund_amount: c.payableYuan })).text()).toBe("success");
    expect(order(o.id).status).toMatch(/已支付|已交付/);
    expect((s.db.query("SELECT COUNT(*) n FROM anomalies WHERE order_id = ?").get(o.id) as { n: number }).n).toBe(1); // one to-do for this order
    expect((s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'order.bbpay_refunded_at_gateway' AND target = ?").get(o.id) as { n: number }).n).toBe(3);
  });

  test("back after BBpay's 15 minutes: the closed number is skipped, never a second open page; the callback on _1 pays the order", async () => {
    const o = await place();
    const pay = () => s.call("bbpayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    const first = await pay();
    expect(first.payUrl).toBe(`https://bbpay.example/pay/aiqq-${o.id}`);
    expect((await pay()).payUrl).toBe(`https://bbpay.example/pay/aiqq-${o.id}`); // still open: the same number again
    closed.add(`aiqq-${o.id}`);
    expect((await pay()).payUrl).toBe(`https://bbpay.example/pay/aiqq-${o.id}_1`);
    expect(await (await notify({ out_trade_no: `aiqq-${o.id}_1`, amount: first.payableYuan, trade_no: "2026110222002" })).text()).toBe("success");
    expect(order(o.id).status).toMatch(/已支付|已交付/);
  });

  test("a number still open for another amount, or already paid, does not open a new one", async () => {
    const o = await place();
    open.set(`aiqq-${o.id}`, "0.01");
    const r = await s.call("bbpayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("bbpay_page_open");
    open.delete(`aiqq-${o.id}`);
    paid.add(`aiqq-${o.id}`);
    expect((await s.call("bbpayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD })).reason).toStartWith("bbpay_already_paid");
  });

  test("query (reconciliation) looks at every number the order used: a paid later one counts", async () => {
    const inst = { key: "bb-q", type: "bbpay", name: "q", mode: "live", baseUrl: `http://127.0.0.1:${fake.port}`, apiKey: "bbp_test_abcdef", secret: WHSEC, config: {}, saveConfig: async () => {} };
    expect(await bbpayPayment.query!(inst, "SA-20261102-QQQQQ1")).toEqual({ ok: true, paid: false, status: "not_exist", amount: "", tradeNo: "" });
    closed.add("aiqq-SA-20261102-QQQQQ1");
    open.set("aiqq-SA-20261102-QQQQQ1_1", "75.00");
    expect(await bbpayPayment.query!(inst, "SA-20261102-QQQQQ1")).toMatchObject({ ok: true, paid: false, status: "WAIT_BUYER_PAY" });
    paid.add("aiqq-SA-20261102-QQQQQ1_1");
    expect(await bbpayPayment.query!(inst, "SA-20261102-QQQQQ1")).toMatchObject({ ok: true, paid: true, tradeNo: "bbpay:t-aiqq-SA-20261102-QQQQQ1_1" });
  });

  test("the owner's instance list marks a test key (never shows it)", async () => {
    const list = await s.call("adminListInstances", { apiKey: OWNER_KEY });
    const bb = list.instances.find((i: any) => i.key === "bb-1");
    expect(bb).toMatchObject({ testKey: true, secretsSet: { api_key: true, api_secret: true } });
    expect(JSON.stringify(list)).not.toContain("bbp_test_abcdef");
    expect(list.instances.filter((i: any) => i.key !== "bb-1").every((i: any) => i.testKey === false)).toBe(true);
  });

  test("测试连接 asks BBpay for the owner's account: plan, paid-until (a Beijing day, that day included), test key", async () => {
    const r = await s.call("adminTestInstance", { apiKey: OWNER_KEY, key: "bb-1" });
    expect(r.ok).toBe(true);
    expect(r.reason).toBe("BBpay 已连上：测试店，正常，有效期到 2027/3/1（测试密钥）");
    s.db.query("UPDATE api_instances SET config_json = ? WHERE key = 'bb-1'").run(JSON.stringify({ api_key: "bbp_test_wrongkey", api_secret: WHSEC }));
    try {
      const bad = await s.call("adminTestInstance", { apiKey: OWNER_KEY, key: "bb-1" });
      expect(bad.ok).toBe(false);
      expect(bad.reason).toContain("BBpay 密钥不对");
    } finally {
      s.db.query("UPDATE api_instances SET config_json = ? WHERE key = 'bb-1'").run(JSON.stringify({ api_key: "bbp_test_abcdef", api_secret: WHSEC }));
    }
  });

  test("测试连接 on a 免费体验 (trial) account: a live key does not pass (BBpay refuses its real orders), a test key still does", async () => {
    const keys = (api_key: string) => s.db.query("UPDATE api_instances SET config_json = ? WHERE key = 'bb-1'").run(JSON.stringify({ api_key, api_secret: WHSEC }));
    try {
      keys("bbp_live_trial01");
      const live = await s.call("adminTestInstance", { apiKey: OWNER_KEY, key: "bb-1" });
      expect(live).toMatchObject({ ok: false, status: "failed" });
      expect(live.reason).toStartWith("BBpay 免费体验：还没付第一个月，正式收款会被拒绝");
      expect((s.db.query("SELECT test_status, last_test_ok FROM api_instances WHERE key = 'bb-1'").get() as any)).toEqual({ test_status: "failed", last_test_ok: 0 });
      keys("bbp_test_trial01");
      const sandbox = await s.call("adminTestInstance", { apiKey: OWNER_KEY, key: "bb-1" });
      expect(sandbox).toMatchObject({ ok: true, status: "passed" });
      expect(sandbox.reason).toBe("BBpay 已连上：体验店，免费体验（测试密钥）。正式收款要先在 BBpay 付第一个月");
      expect(sandbox.reason).not.toContain("trial");
      expect(sandbox.reason).not.toContain("2026/11/1"); // the trial's paid-until is a past day, never shown
    } finally {
      keys("bbp_test_abcdef");
      await s.call("adminTestInstance", { apiKey: OWNER_KEY, key: "bb-1" });
    }
  });

  test("a 402 on a new order (first month not paid, or expired) says so", async () => {
    const inst = { key: "bb-trial", type: "bbpay", name: "BBpay 体验", mode: "live", baseUrl: `http://127.0.0.1:${fake.port}`, apiKey: "bbp_live_trial01", secret: WHSEC, config: {} };
    const r = await bbpayPayment.create({ inst, orderId: "SA-20261120-TRIAL1", subject: "测试", payable: "10.00", variant: "wap", notifyUrl: "https://shop.example/pay/notify/bb-trial", returnUrl: "https://shop.example/" } as any);
    expect(r.ok).toBe(false);
    expect((r as { reason: string }).reason).toStartWith("bbpay_error: 402 BBpay 还没付第一个月或已经到期");
  });

  test("a hosted shop puts its own id in front (two shops both have SA-20261102-…)", () => {
    const before = process.env.SA_SHOP_ID;
    process.env.SA_SHOP_ID = "demo";
    try { expect(bbpayTradeNo("SA-20261102-N7LFFJ")).toBe("demo-SA-20261102-N7LFFJ"); } finally { if (before === undefined) delete process.env.SA_SHOP_ID; else process.env.SA_SHOP_ID = before; }
    expect(bbpayTradeNo("SA-20261102-N7LFFJ")).toBe("aiqq-SA-20261102-N7LFFJ");
    expect(bbpayTradeNo("SA-20261102-N7LFFJ", 2)).toBe("aiqq-SA-20261102-N7LFFJ_2");
  });
});
