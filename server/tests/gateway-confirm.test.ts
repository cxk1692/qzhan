// 回调二次核验 (2026-11-07). A top-up shop lost 513 codes in 3 minutes: its merchant key leaked, the attacker forged 「paid」 callbacks with a correct
// signature, and the signature was all anyone looked at. Here a signature only gets a notice as far as asking the gateway itself.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { evaluateRules, RULE_DEFS } from "../src/core/breaker_rules";
import { alertControl } from "../src/core/control_alert";
import { bbpaySign } from "../src/plugins/adapters/payments";
import type { Ctx } from "../src/space-sdk";
import { signParams } from "../src/zpay";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const WHSEC = "whsec_test_0123456789";
const ZP_KEY = "zpay-key-for-tests";
const PASSWORD = "lookup-pass-123";
/** what the gateway's own records say: bbpay by trade number, zpay by order id */
const records = new Map<string, { trade_status: string; amount: string; trade_no: string }>();
const zpay = new Map<string, { status: number; money: string; trade_no: string }>();
let down = false;
let asks = 0;
let flip: (() => void) | null = null;
const fake = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method === "POST" && url.pathname === "/api/vibe/orders") {
      const body = (await req.json()) as Record<string, string>;
      records.set(body.out_trade_no!, { trade_status: "WAIT_BUYER_PAY", amount: body.amount!, trade_no: "" });
      return Response.json({ out_trade_no: body.out_trade_no, pay_url: `https://bbpay.example/pay/${body.out_trade_no}`, livemode: false });
    }
    if (url.pathname.endsWith("/api.php")) {
      const z = zpay.get(url.searchParams.get("out_trade_no") ?? "");
      return Response.json(z ? { code: 1, out_trade_no: url.searchParams.get("out_trade_no"), ...z } : { code: -1, msg: "订单号不存在" });
    }
    const m = /^\/api\/vibe\/orders\/(.+)$/.exec(url.pathname);
    if (req.method === "GET" && m) {
      asks++;
      if (down) return new Response("oops", { status: 500 });
      const r = records.get(decodeURIComponent(m[1]!));
      // as https://bbpay.uk/llms.txt shows it: the order query says total_amount, only the notice says amount
      const answer = r ? Response.json({ out_trade_no: m[1], livemode: false, trade_status: r.trade_status, total_amount: r.amount, trade_no: r.trade_no }) : Response.json({ error: "not found" }, { status: 404 });
      flip?.(); flip = null;
      return answer;
    }
    return new Response("{}", { status: 404 });
  },
});

let s: TestServer;
let bbMethod = 0, zpMethod = 0;
beforeAll(async () => {
  s = await startServer({ SA_TEST_SKIP_GATEWAY_CONFIRM: "0", PAY_NOTIFY_BASE: "https://shop.example", ZPAY_PID: "1001", ZPAY_KEY: ZP_KEY, ZPAY_GATEWAY: `http://127.0.0.1:${fake.port}/` });
  s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('bb-1', 'BBpay 测试', 'bbpay', 'live', 1, ?, ?)").run(`http://127.0.0.1:${fake.port}`, JSON.stringify({ api_key: "bbp_test_abcdef", api_secret: WHSEC }));
  bbMethod = Number(s.db.query("INSERT INTO payment_methods (name, method_key, description, bound_instance_key, is_active, sort_order) VALUES ('支付宝（BBpay）', 'bbpay', '', 'bb-1', 1, 9)").run().lastInsertRowid);
  zpMethod = Number(s.db.query("INSERT INTO payment_methods (name, method_key, description, bound_instance_key, is_active, sort_order) VALUES ('ZPay', 'zpay', '', '', 1, 10)").run().lastInsertRowid);
  for (const id of [bbMethod, zpMethod]) s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (1, ?, 9)").run(id);
}, 60_000);
afterAll(async () => { await s?.stop(); fake.stop(true); });

const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as { status: string; payment_proof: string; paid_at: number | null };
const logged = (action: string, id: string) => (s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = ? AND target = ?").get(action, id) as { n: number }).n;
const place = async (method: number) => {
  const email = uniqueEmail();
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: method, email, emailConfirm: email, lookupPassword: PASSWORD });
  expect(r.ok).toBe(true);
  return { id: r.order.id as string, email };
};
/** the attacker's move: an order, a payment page, and a 「paid」 notice with the right signature */
const bbOrder = async () => {
  const o = await place(bbMethod);
  const c = await s.call("bbpayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
  expect(c.ok).toBe(true);
  return { ...o, no: `aiqq-${o.id}`, amount: c.payableYuan as string };
};
const signed = (no: string, amount: string, trade_no = "2026110700001") => {
  const p: Record<string, string> = { event: "payment.succeeded", trade_status: "TRADE_SUCCESS", trade_no, livemode: "false", paid_at: "2026-11-07T19:23:00+08:00", timestamp: String(Math.floor(Date.now() / 1000)), out_trade_no: no, amount };
  p.sign = bbpaySign(p, WHSEC);
  return fetch(`${s.url}/pay/notify/bb-1`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(p) });
};
const unpaid = (id: string) => { const o = order(id); expect(o.paid_at ?? 0).toBeFalsy(); expect(o.payment_proof ?? "").toBe(""); };
type Check = { why: string; state: string; tries: number; first_at: number; next_at: number; updated_at: number };
const check = (id: string) => s.db.query("SELECT * FROM gateway_checks WHERE order_id = ?").get(id) as Check | null;
const tick = () => s.call("gatewayCheckTick", { apiKey: OWNER_KEY }) as Promise<{ ok: boolean; asked: number; confirmed: number; gaveUp: number; forged: number }>;
const todo = (id: string) => s.db.query("SELECT title, resolved_at FROM anomalies WHERE kind = 'gateway_unchecked' AND order_id = ? ORDER BY created_at DESC").get(id) as { title: string; resolved_at: number | null } | null;
const listed = async (id: string) => ((await s.call("adminListOrders", { apiKey: OWNER_KEY, todoOnly: true })).orders as { id: string; todo: string }[]).find((x) => x.id === id)?.todo ?? "";

describe("BBpay", () => {
  test("the attack: right signature, nothing paid. No delivery; still denied 10 minutes on, it is written down as forged", async () => {
    const o = await bbOrder();
    const bad = () => (s.db.query("SELECT COUNT(*) n FROM breaker_signals WHERE kind = 'callback_bad' AND scope_id = 'bb-1'").get() as { n: number }).n;
    const before = bad();
    expect(await (await signed(o.no, o.amount)).text()).toBe("fail");
    unpaid(o.id);
    // 第 9 次核对 G: 「not paid」 1.5 s on can still be a real notice ahead of the gateway's record: refused quietly and asked again
    expect(logged("order.gateway_forged_notify", o.id)).toBe(0);
    expect(logged("order.gateway_confirm_wait", o.id)).toBe(1);
    expect(check(o.id)).toMatchObject({ why: "says_unpaid", state: "open" });
    s.db.query("UPDATE gateway_checks SET first_at = ?, next_at = 0 WHERE order_id = ?").run(Date.now() - 11 * 60_000, o.id);
    expect((await tick()).forged).toBe(1);
    unpaid(o.id);
    expect(logged("order.gateway_forged_notify", o.id)).toBe(1);
    expect(check(o.id)!.state).toBe("forged");
    // it counts toward hiding the channel (breaker-live-shops.test.ts); only someone holding the key can send one of these
    expect(bad()).toBe(before + 1);
  }, 30_000);
  test("paid at the gateway, but not this amount: refused", async () => {
    const a = await bbOrder();
    records.set(a.no, { trade_status: "TRADE_SUCCESS", amount: "1.00", trade_no: "2026110700002" });
    expect(await (await signed(a.no, a.amount, "2026110700002")).text()).toBe("fail");
    unpaid(a.id);
    expect(logged("order.gateway_forged_notify", a.id)).toBe(1);
  }, 30_000);
  test("paid, same amount, the number written differently: it's real, and it is noted for us to look at", async () => {
    const b = await bbOrder();
    records.set(b.no, { trade_status: "TRADE_SUCCESS", amount: b.amount, trade_no: "as-the-record-writes-it" });
    expect(await (await signed(b.no, b.amount, "as-the-notice-writes-it")).text()).toBe("success");
    expect(order(b.id).paid_at).toBeGreaterThan(0);
    expect(logged("order.gateway_forged_notify", b.id)).toBe(0);
    expect(logged("order.gateway_trade_no_differs", b.id)).toBe(1);
  }, 30_000);
  test("a real payment goes through", async () => {
    const o = await bbOrder();
    records.set(o.no, { trade_status: "TRADE_SUCCESS", amount: o.amount, trade_no: "2026110700003" });
    expect(await (await signed(o.no, o.amount, "2026110700003")).text()).toBe("success");
    expect(order(o.id).payment_proof).toBe("bbpay:2026110700003");
    expect(order(o.id).paid_at).toBeGreaterThan(0);
  }, 30_000);
  test("a real notice just ahead of the gateway's record passes on the second ask, with no false alarm", async () => {
    const o = await bbOrder();
    flip = () => records.set(o.no, { trade_status: "TRADE_SUCCESS", amount: o.amount, trade_no: "2026110700004" });
    expect(await (await signed(o.no, o.amount, "2026110700004")).text()).toBe("success");
    expect(logged("order.gateway_forged_notify", o.id)).toBe(0);
  }, 30_000);
  test("the gateway can't answer: no delivery and no alarm; when it resends later the payment goes through", async () => {
    const o = await bbOrder();
    down = true;
    expect(await (await signed(o.no, o.amount, "2026110700005")).text()).toBe("fail");
    down = false;
    unpaid(o.id);
    expect(logged("order.gateway_confirm_failed", o.id)).toBe(1);
    expect(logged("order.gateway_forged_notify", o.id)).toBe(0);
    records.set(o.no, { trade_status: "TRADE_SUCCESS", amount: o.amount, trade_no: "2026110700005" });
    expect(await (await signed(o.no, o.amount, "2026110700005")).text()).toBe("success");
  }, 30_000);
  test("the gateway says paid but gives no amount we can read: no delivery, and not reported as forged (2026-11-08: three real payments were)", async () => {
    const o = await bbOrder();
    records.set(o.no, { trade_status: "TRADE_SUCCESS", amount: "", trade_no: "2026110700006" });
    expect(await (await signed(o.no, o.amount, "2026110700006")).text()).toBe("fail");
    unpaid(o.id);
    expect(logged("order.gateway_confirm_failed", o.id)).toBe(1);
    expect(logged("order.gateway_forged_notify", o.id)).toBe(0);
  }, 30_000);
  test("a notice that isn't 「paid」 doesn't ask at all, and a bad signature never gets that far", async () => {
    const o = await bbOrder();
    const n = asks;
    const p: Record<string, string> = { event: "payment.succeeded", trade_status: "TRADE_SUCCESS", trade_no: "x", livemode: "false", timestamp: String(Math.floor(Date.now() / 1000)), out_trade_no: o.no, amount: o.amount, sign: "0".repeat(64) };
    await fetch(`${s.url}/pay/notify/bb-1`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(p) });
    expect(asks).toBe(n);
  }, 30_000);
  test("the 官网's own orders are asked about too, before a shop could be opened", async () => {
    const id = "QZ-20261107-FORGED";
    expect(await (await signed(`aiqq-${id}`, "79.00")).text()).toBe("fail");
    expect(logged("order.gateway_forged_notify", id)).toBe(1);
  }, 30_000);
});

describe("ZPay (the kind of key that leaked)", () => {
  const notice = (id: string, money: string) => {
    const p: Record<string, string> = { pid: "1001", out_trade_no: id, trade_no: `Z-${id}`, money, trade_status: "TRADE_SUCCESS", type: "wxpay", name: "x" };
    p.sign = signParams(p, ZP_KEY);
    p.sign_type = "MD5";
    return fetch(`${s.url}/zpay/notify?${new URLSearchParams(p)}`);
  };
  test("a forged notice is refused; a real one passes", async () => {
    const o = await place(zpMethod);
    const c = await s.call("zpayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD, payType: "wxpay" });
    expect(c.ok).toBe(true);
    expect((await notice(o.id, c.payableYuan)).ok).toBe(false);
    unpaid(o.id);
    expect(logged("order.gateway_confirm_wait", o.id)).toBe(1); // forged only if ZPay still denies it 10 minutes on (第 9 次核对 G)
    zpay.set(o.id, { status: 1, money: c.payableYuan, trade_no: `Z-${o.id}` });
    expect(await (await notice(o.id, c.payableYuan)).text()).toBe("success");
    expect(order(o.id).payment_proof).toBe(`zpay:Z-${o.id}`);
    expect(check(o.id)!.state).toBe("done"); // the recheck has nothing left to do
    expect(logged("order.gateway_forged_notify", o.id)).toBe(0);
  }, 30_000);
});

// 第 9 次核对 G (2026-11-09): a 「paid」 notice whose 查单 failed used to be refused, written in the audit log and nothing else: only the gateway's
// resends could save it, and the 30-minute / 24-hour timeouts cancelled the order without asking (耄耋, 2026-11-08: 3 paid orders stuck).
describe("第 9 次核对 G: a payment we could not check", () => {
  const timedOut = (id: string, min = 31) => s.db.query("UPDATE orders SET created_at = ? WHERE id = ?").run(Date.now() - min * 60_000, id);
  const cleanup = () => s.call("cleanupExpiredPendingOrders", { apiKey: OWNER_KEY });
  const voided = (id: string) => (s.db.query("SELECT voided FROM orders WHERE id = ?").get(id) as { voided: number }).voided;
  test("查单 fails: in 要处理 at once, not cancelled at 30 minutes, asked again and delivered when the gateway answers", async () => {
    const o = await bbOrder();
    down = true;
    expect(await (await signed(o.no, o.amount, "2026110900001")).text()).toBe("fail");
    unpaid(o.id);
    expect(check(o.id)).toMatchObject({ why: "confirm_failed", state: "open" });
    expect(todo(o.id)).toMatchObject({ resolved_at: null });
    expect(await listed(o.id)).toBe("gwcheck"); // 订单 › 要处理, with 「再查一次」
    const brief = await s.call("adminBrief", { apiKey: OWNER_KEY });
    expect((brief.todos as { key: string }[]).some((t) => t.key === "gwcheck")).toBe(true);
    timedOut(o.id);
    await cleanup();
    expect(voided(o.id)).toBe(0); // never cancelled unchecked
    // the gateway is back and says paid: the next try confirms it, through the same rules as a notice
    down = false;
    records.set(o.no, { trade_status: "TRADE_SUCCESS", amount: o.amount, trade_no: "2026110900001" });
    s.db.query("UPDATE gateway_checks SET next_at = 0 WHERE order_id = ?").run(o.id);
    expect((await tick()).confirmed).toBe(1);
    expect(order(o.id).payment_proof).toBe("bbpay:2026110900001"); // the notice's number, so BBpay's next resend is 「already paid」, not a second payment
    expect(order(o.id).paid_at).toBeGreaterThan(0);
    expect(check(o.id)!.state).toBe("done");
    expect(todo(o.id)!.resolved_at).toBeGreaterThan(0);
    expect(await (await signed(o.no, o.amount, "2026110900001")).text()).toBe("success"); // the resend
    expect(logged("order.double_payment", o.id)).toBe(0);
  }, 60_000);
  test("an hour without an answer: the owner is told, and 「再查一次」 delivers once the gateway answers", async () => {
    const o = await bbOrder();
    down = true;
    expect(await (await signed(o.no, o.amount, "2026110900002")).text()).toBe("fail");
    s.db.query("UPDATE gateway_checks SET first_at = ?, next_at = 0 WHERE order_id = ?").run(Date.now() - 61 * 60_000, o.id);
    expect((await tick()).gaveUp).toBe(1);
    expect(check(o.id)!.state).toBe("gave_up");
    expect(todo(o.id)!.title).toContain("查不到付款状态");
    expect(await listed(o.id)).toBe("gwcheck");
    timedOut(o.id, 120);
    await cleanup();
    expect(voided(o.id)).toBe(0);
    down = false;
    records.set(o.no, { trade_status: "TRADE_SUCCESS", amount: o.amount, trade_no: "2026110900002" });
    s.db.query("UPDATE gateway_checks SET updated_at = 0 WHERE order_id = ?").run(o.id);
    const r = await s.call("adminGatewayRecheck", { apiKey: OWNER_KEY, orderId: o.id });
    expect(r.state).toBe("done");
    expect(r.reason).toStartWith("paid");
    expect(order(o.id).paid_at).toBeGreaterThan(0);
    expect(await listed(o.id)).not.toBe("gwcheck");
    // asked too soon again, or about an order with nothing to check
    expect((await s.call("adminGatewayRecheck", { apiKey: OWNER_KEY, orderId: o.id })).reason).toStartWith("nothing_to_check");
  }, 60_000);
  test("the 30-minute timeout asks first: paid at the gateway (the notice never came) → delivered, not cancelled", async () => {
    const o = await bbOrder();
    records.set(o.no, { trade_status: "TRADE_SUCCESS", amount: o.amount, trade_no: "2026110900003" });
    timedOut(o.id);
    await cleanup();
    expect(voided(o.id)).toBe(0);
    expect(order(o.id).payment_proof).toBe("bbpay:2026110900003");
    expect(logged("order.gateway_paid_at_timeout", o.id)).toBe(1);
  }, 60_000);
  test("the timeout can't ask: kept (not shown as a to-do yet), asked again; once the gateway says unpaid it is cancelled", async () => {
    const o = await bbOrder();
    timedOut(o.id);
    down = true;
    await cleanup();
    down = false;
    expect(voided(o.id)).toBe(0);
    expect(check(o.id)).toMatchObject({ why: "cancel_check", state: "open" });
    expect(await listed(o.id)).toBe(""); // an abandoned page during an outage is not the owner's job
    await cleanup();
    expect(voided(o.id)).toBe(0); // still open: the recheck owns it
    s.db.query("UPDATE gateway_checks SET next_at = 0 WHERE order_id = ?").run(o.id);
    await tick(); // WAIT_BUYER_PAY
    expect(check(o.id)!.state).toBe("done");
    await cleanup();
    expect(voided(o.id)).toBe(1);
  }, 60_000);
  test("the 24-hour timeout asks too (an 已提交 order that went to BBpay); no answer → not cancelled", async () => {
    const o = await bbOrder();
    s.db.query("UPDATE orders SET status = '已提交', payment_status = '待核验', created_at = ? WHERE id = ?").run(Date.now() - 25 * 3600_000, o.id);
    down = true;
    const r = await s.call("cancelStaleUnpaidOrder", { apiKey: OWNER_KEY, orderId: o.id, hours: 24 });
    down = false;
    expect(r).toMatchObject({ ok: false, reason: "gateway_unchecked" });
    expect(voided(o.id)).toBe(0);
    s.db.query("DELETE FROM gateway_checks WHERE order_id = ?").run(o.id);
    records.set(o.no, { trade_status: "TRADE_SUCCESS", amount: o.amount, trade_no: "2026110900005" });
    expect(await s.call("cancelStaleUnpaidOrder", { apiKey: OWNER_KEY, orderId: o.id, hours: 24 })).toMatchObject({ ok: false, reason: "paid_at_gateway" });
    expect(order(o.id).paid_at).toBeGreaterThan(0);
  }, 60_000);
  test("a real notice more than 1.5 s ahead of the gateway's record: no 「key leaked」 alarm, and delivered on the recheck", async () => {
    const o = await bbOrder();
    expect(await (await signed(o.no, o.amount, "2026110900006")).text()).toBe("fail");
    expect(logged("order.gateway_forged_notify", o.id)).toBe(0);
    expect(await listed(o.id)).toBe(""); // not shown: it is a moment early or forged, and the recheck tells which
    records.set(o.no, { trade_status: "TRADE_SUCCESS", amount: o.amount, trade_no: "2026110900006" });
    s.db.query("UPDATE gateway_checks SET next_at = 0 WHERE order_id = ?").run(o.id);
    expect((await tick()).confirmed).toBe(1);
    expect(order(o.id).payment_proof).toBe("bbpay:2026110900006");
    expect(logged("order.gateway_forged_notify", o.id)).toBe(0);
  }, 60_000);
});

describe("hearing about it", () => {
  test("a hosted shop tells the 总控台, with its token and nothing secret", () => {
    const real = globalThis.fetch;
    const saved = { h: process.env.SA_HOSTED_SHOP, u: process.env.SA_CONTROL_URL, s: process.env.SA_SHOP_ID, t: process.env.SA_CONTROL_TOKEN };
    const sent: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => { sent.push({ url, init }); return Response.json({ ok: true }); }) as unknown as typeof fetch;
    try {
      delete process.env.SA_HOSTED_SHOP;
      alertControl({ why: "forged", detail: "x" });
      expect(sent).toHaveLength(0); // aiqq.io has no 总控台 to tell
      Object.assign(process.env, { SA_HOSTED_SHOP: "1", SA_CONTROL_URL: "http://control.test", SA_SHOP_ID: "maodie", SA_CONTROL_TOKEN: "tok-0123" });
      alertControl({ why: "forged", detail: "BBpay SA-1 gateway_says_WAIT_BUYER_PAY" });
      expect(sent[0]!.url).toBe("http://control.test/ai-alert/maodie");
      expect((sent[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer tok-0123");
      expect(JSON.parse(String(sent[0]!.init.body))).toEqual({ why: "forged", detail: "BBpay SA-1 gateway_says_WAIT_BUYER_PAY" });
    } finally {
      globalThis.fetch = real;
      for (const [k, v] of [["SA_HOSTED_SHOP", saved.h], ["SA_CONTROL_URL", saved.u], ["SA_SHOP_ID", saved.s], ["SA_CONTROL_TOKEN", saved.t]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });
  test("付款金额暴涨 counts money, so 14 big orders trip it where the count of orders wouldn't", () => {
    const rule = RULE_DEFS.find((r) => r.key === "payment_amount_surge")!;
    const count = RULE_DEFS.find((r) => r.key === "payment_surge")!;
    expect(rule.defaults.do).toBe("alert"); // it only tells, it stops nothing
    expect(14).toBeLessThan(count.defaults.action);
    const d = drizzle(s.db);
    const ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} } as Ctx;
    const since = Date.now() + 86_400_000;
    const add = s.db.query("UPDATE orders SET paid_at = ?, payable_yuan = ? WHERE id = ?");
    const ids = (s.db.query("SELECT id FROM orders LIMIT 2").all() as { id: string }[]).map((r) => r.id);
    for (const id of ids) add.run(since + 1, "6200.00", id);
    expect(rule.measure!(ctx, null as never, since)[0]!.value).toBe(12400);
    expect(12400).toBeGreaterThan(rule.defaults.action);
  });
  test("it really tells the owner, with every rule in log mode and the master switch off, which is how the shops run", async () => {
    const d = drizzle(s.db);
    const ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} } as Ctx;
    s.db.exec("DELETE FROM breaker_rule_hits");
    s.db.query("UPDATE orders SET paid_at = ?, payable_yuan = 6200 WHERE id IN (SELECT id FROM orders LIMIT 2)").run(Date.now());
    await evaluateRules(ctx, "monitor");
    expect((s.db.query("SELECT mode FROM breaker_rules WHERE key = 'payment_amount_surge'").get() as { mode: string }).mode).toBe("log");
    expect((s.db.query("SELECT outcome FROM breaker_rule_hits WHERE rule_key = 'payment_amount_surge' ORDER BY id DESC").get() as { outcome: string }).outcome).toBe("alerted");
    // tells, 2026-11-14: the forged notices sent earlier in this file count toward it; fake-notify-guards.test.ts)
    const other = s.db.query("SELECT outcome FROM breaker_rule_hits WHERE rule_key NOT IN ('payment_amount_surge', 'partner_fake_notify')").all() as { outcome: string }[];
    expect(other.every((r) => r.outcome === "logged")).toBe(true);
  });
});
