// 照别家被盗案例. Another card shop lost ~¥2 万 in a day: a 合作伙伴's sub-site sent forged
// 「paid」 notices on an old unsigned protocol for days. Q站 signs and 查单s every gateway notice, so that door is shut; these are the three
// gaps the audit found next to it (docs/refactor/partner-fake-notify-2026-11-14.md):
//   1. old USDT path: a real customer's transfer, seen on-chain, pasted on the attacker's own order of the same amount
//   2. a hosted shop left on a BBpay test key (bbp_test_): Alipay sandbox money, which anyone can make, paid out real goods
//   3. a 合作伙伴 probing slowly with refused notices for days never tripped the 10-minute rules
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Actions } from "../src/actions";
import { ALERT_EVENTS } from "../src/core/alerts";
import { evaluateRules, loadRule, RULE_DEFS } from "../src/core/breaker_rules";
import { bbpaySign } from "../src/plugins/adapters/payments";
import type { Ctx } from "../src/space-sdk";
import { PLASMA_CONFIG, STANDARD_ERC20_TRANSFER_TOPIC } from "../src/usdt_realtime";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const PASSWORD = "lookup-pass-123";
const ADDR = "0x7a16ff8270133f063aab6c9977183d9e72835428";
const WHSEC = "whsec_test_fake_notify";
const SCRATCH = () => join(process.env.TMPDIR || "/tmp", `aiqq-fake-notify-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);

/** a BBpay that opens payment pages (the notices are what the tests send) */
const fakeBb = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method === "POST" && url.pathname === "/api/vibe/orders") {
      const body = (await req.json()) as Record<string, string>;
      return Response.json({ out_trade_no: body.out_trade_no, pay_url: `https://bbpay.example/pay/${body.out_trade_no}`, livemode: (req.headers.get("authorization") ?? "").includes("bbp_live_") });
    }
    return new Response("{}", { status: 404 });
  },
});

const notice = (s: TestServer, inst: string, whsec: string, no: string, amount: string, trade_no: string, sign?: string) => {
  const p: Record<string, string> = { event: "payment.succeeded", trade_status: "TRADE_SUCCESS", trade_no, livemode: "false", paid_at: "2026-11-14T12:00:00+08:00", timestamp: String(Math.floor(Date.now() / 1000)), out_trade_no: no, amount };
  p.sign = sign ?? bbpaySign(p, whsec);
  return fetch(`${s.url}/pay/notify/${inst}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(p) }).then((r) => r.text());
};
const bbSetup = (s: TestServer, key: string, apiKey: string, owner = 0) => {
  s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json, owner_agent_id) VALUES (?, 'BBpay', 'bbpay', 'live', 1, ?, ?, ?)").run(key, `http://127.0.0.1:${fakeBb.port}`, JSON.stringify({ api_key: apiKey, api_secret: WHSEC }), owner);
};
const bbMethod = (s: TestServer, instKey: string) => {
  const id = Number(s.db.query("INSERT INTO payment_methods (name, method_key, description, bound_instance_key, is_active, sort_order) VALUES ('支付宝（BBpay）', 'bbpay', '', ?, 1, 9)").run(instKey).lastInsertRowid);
  s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (1, ?, 9)").run(id);
  return id;
};
const bbOrder = async (s: TestServer, method: number, shop = "aiqq") => {
  const email = uniqueEmail();
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: method, email, emailConfirm: email, lookupPassword: PASSWORD });
  expect(r.ok).toBe(true);
  const c = await s.call("bbpayCreatePayment", { orderId: r.order.id, email, lookupPassword: PASSWORD });
  expect([c.ok, c.reason]).toEqual([true, expect.any(String)]);
  return { id: r.order.id as string, email, no: `${shop}-${r.order.id}`, amount: c.payableYuan as string }; // the trade number starts with the shop id
};
const row = (s: TestServer, id: string) => s.db.query("SELECT status, hold_status, hold_reason, fulfillment_status, delivery_credential FROM orders WHERE id = ?").get(id) as { status: string; hold_status: string | null; hold_reason: string | null; fulfillment_status: string; delivery_credential: string | null };
const logged = (s: TestServer, action: string, id: string) => (s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = ? AND target = ?").get(action, id) as { n: number }).n;

// ---------------------------------------------------------------------------------------------------

describe("2. a hosted shop on a BBpay test key", () => {
  let s: TestServer;
  let method = 0;
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const plan = (name: string) => {
    const body = Buffer.from(JSON.stringify({ shop: "sandbox", plan: name, expiresAt: Date.now() + 30 * 86_400_000, suspended: false, released: [], addons: [], issuedAt: Date.now() })).toString("base64url");
    return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`;
  };
  beforeAll(async () => {
    // a hosted shop that already has its products (its first-start clean-up done)
    const plain = await startServer();
    plain.db.query("INSERT INTO job_state (key, value) VALUES ('hosted_shop_initialized_at', ?)").run(String(Date.now()));
    const copy = SCRATCH();
    plain.db.exec(`VACUUM INTO '${copy}'`);
    await plain.stop();
    s = await startServer({ SA_HOSTED_SHOP: "1", SA_UPSTREAM_ALLOW_LOCAL: "1", SA_SHOP_ID: "sandbox", SA_CONTROL_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString(), PAY_NOTIFY_BASE: "https://shop.example", PAY_RETURN_BASE: "https://shop.example" }, copy);
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: plan("pro") })).reason).toBe("applied");
    expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: (await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).aupVersion })).ok).toBe(true);
    bbSetup(s, "bb-test", "bbp_test_abcdef");
    method = bbMethod(s, "bb-test");
  }, 90_000);
  afterAll(async () => { await s?.stop(); });

  test("sandbox money is held, not delivered: the owner is told and releases it only if she was testing", async () => {
    const o = await bbOrder(s, method, "sandbox");
    expect(await notice(s, "bb-test", WHSEC, o.no, o.amount, "2026111400001")).toBe("success");
    const r = row(s, o.id);
    expect(r.status).toBe("已支付");
    expect(r.hold_status).toBe("risk_pending");
    expect(r.hold_reason).toStartWith("测试付款：");
    expect(r.delivery_credential ?? "").toBe("");
    expect(logged(s, "order.sandbox_payment_held", o.id)).toBe(1);
    expect(s.db.query("SELECT title FROM anomalies WHERE kind = 'risk_hold' AND order_id = ?").get(o.id)).toMatchObject({ title: `测试付款等你放行 ${o.id}` });
    // the owner testing her own shop lets it go
    expect((await s.call("adminReleaseRiskHold", { apiKey: OWNER_KEY, orderId: o.id, note: "我自己在测试", secondConfirm: true })).ok).toBe(true);
    expect(row(s, o.id).hold_status).toBe("risk_released");
  }, 30_000);

  test("a live key (bbp_live_) is real money and goes straight on", async () => {
    s.db.query("UPDATE api_instances SET config_json = ? WHERE key = 'bb-test'").run(JSON.stringify({ api_key: "bbp_live_abcdef", api_secret: WHSEC }));
    try {
      const o = await bbOrder(s, method, "sandbox");
      // a live key only takes livemode=true notices
      const p: Record<string, string> = { event: "payment.succeeded", trade_status: "TRADE_SUCCESS", trade_no: "2026111400002", livemode: "true", paid_at: "x", timestamp: String(Math.floor(Date.now() / 1000)), out_trade_no: o.no, amount: o.amount };
      p.sign = bbpaySign(p, WHSEC);
      expect(await (await fetch(`${s.url}/pay/notify/bb-test`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(p) })).text()).toBe("success");
      expect(row(s, o.id).hold_status ?? "").not.toBe("risk_pending");
      expect(logged(s, "order.sandbox_payment_held", o.id)).toBe(0);
    } finally {
      s.db.query("UPDATE api_instances SET config_json = ? WHERE key = 'bb-test'").run(JSON.stringify({ api_key: "bbp_test_abcdef", api_secret: WHSEC }));
    }
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------------

describe("on aiqq.io's own server", () => {
  let s: TestServer;
  let ctx: Ctx;
  let bb = 0;
  beforeAll(async () => {
    s = await startServer({ PAY_NOTIFY_BASE: "https://aiqq.io" });
    const d = drizzle(s.db);
    ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
    bbSetup(s, "bb-main", "bbp_test_main01");
    bb = bbMethod(s, "bb-main");
  }, 60_000);
  afterAll(async () => { await s?.stop(); fakeBb.stop(true); });

  test("2. not a hosted shop: aiqq.io's own test key is left as it was (its tests pay on one)", async () => {
    const o = await bbOrder(s, bb);
    expect(await notice(s, "bb-main", WHSEC, o.no, o.amount, "2026111400010")).toBe("success");
    expect(row(s, o.id).hold_status ?? "").not.toBe("risk_pending");
  }, 30_000);

  // ---- 1. USDT, the old path (自动收款 off) ----
  describe("1. a USDT hash snatched from the chain", () => {
    const transfers = new Map<string, number>(); // txid → USDT that reached ADDR
    const real = globalThis.fetch;
    const hex = (n: bigint | number) => `0x${n.toString(16)}`;
    beforeAll(() => {
      const set = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
      set("usdt_address", ADDR); set("usdt_engine_enabled", "0"); set("usdt_network", "Plasma");
      s.db.query("UPDATE payment_methods SET is_active = 1 WHERE method_key = 'usdt'").run();
      // the Plasma nodes the server asks, answering as a real node does
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        if (!PLASMA_CONFIG.rpcs.includes(u)) return real(url as string, init);
        const body = JSON.parse(String(init?.body ?? "{}"));
        const tx = transfers.get(String(body.params?.[0] ?? ""));
        const result = body.method === "eth_blockNumber" ? "0x200"
          : body.method === "eth_getBlockByNumber" ? { number: "0x100", timestamp: hex(Math.floor(Date.now() / 1000)) }
          : body.method === "eth_getTransactionReceipt" ? (tx === undefined ? null : { status: "0x1", blockNumber: "0x100", logs: [{ address: PLASMA_CONFIG.contract, topics: [STANDARD_ERC20_TRANSFER_TOPIC, `0x${"0".repeat(24)}${"11".repeat(20)}`, `0x${"0".repeat(24)}${ADDR.slice(2)}`], data: hex(BigInt(Math.round(tx * 1e6))) }] })
          : null;
        return Response.json({ jsonrpc: "2.0", id: body.id, result });
      }) as typeof fetch;
    });
    afterAll(() => { globalThis.fetch = real; });

    const usdtOrder = async (amount: string) => {
      const sf = await s.call("getStorefront", {});
      const opt = (sf.brands.flatMap((b: any) => b.specs).find((x: any) => x.id === 1).payments as { id: number; methodKey: string }[]).find((p) => p.methodKey === "usdt")!;
      const email = uniqueEmail();
      const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: opt.id, email, emailConfirm: email, lookupPassword: PASSWORD });
      expect(r.ok).toBe(true);
      s.db.query("UPDATE orders SET usdt_amount = ?, created_at = ? WHERE id = ?").run(amount, Date.now() - 60_000, r.order.id);
      return { id: r.order.id as string, email };
    };
    const paste = (o: { id: string; email: string }, txid: string) =>
      (Actions.submitPaymentProof as any).handler(ctx, { orderId: o.id, email: o.email, lookupPassword: PASSWORD, paymentProof: txid, network: "plasma" }) as Promise<{ ok: boolean; reason: string; autoConfirmed: boolean }>;
    const tx = (n: number) => `0x${n.toString(16).padStart(64, "a")}`;
    const tidy = () => s.db.query("UPDATE orders SET voided = 1 WHERE lower(payment_method) LIKE '%usdt%' AND status IN ('已提交', '待支付')").run();

    test("the attack: a customer pays 15.045; the attacker, with an open order for about the same, pastes that hash first. Nothing is confirmed; the owner is told", async () => {
      tidy();
      const victim = await usdtOrder("15.045000");
      const attacker = await usdtOrder("15.040001");
      transfers.set(tx(1), 15.045);
      const r = await paste(attacker, tx(1));
      expect(r).toMatchObject({ ok: true, autoConfirmed: false });
      expect(row(s, attacker.id).status).toBe("已提交");
      expect(logged(s, "order.usdt_same_amount_held", attacker.id)).toBe(1);
      expect(s.db.query("SELECT title FROM anomalies WHERE kind = 'usdt_same_amount' AND order_id = ?").get(attacker.id)).toBeTruthy();
      // the real customer's own paste is refused as a reused hash, so the owner sees both orders and asks who paid
      expect((await paste(victim, tx(1))).ok).toBe(false);
    }, 30_000);

    test("one order for that amount: confirmed at once, as before", async () => {
      tidy();
      const o = await usdtOrder("15.045000");
      await usdtOrder("16.200000"); // a different amount doesn't count
      transfers.set(tx(2), 15.045);
      expect(await paste(o, tx(2))).toMatchObject({ ok: true, autoConfirmed: true });
      expect(row(s, o.id).status).not.toBe("已提交");
    }, 30_000);

    test("the 巡查 / 扫链 jobs (auto) leave it to a person too; the owner confirming by hand is not stopped", async () => {
      tidy();
      const a = await usdtOrder("15.045000");
      await usdtOrder("15.046000");
      const proof = Number(s.db.query("INSERT INTO payment_proofs (order_id, network, txid, status, claimed_at, created_at) VALUES (?, 'Plasma', ?, '待核验', ?, ?)").run(a.id, tx(3), Date.now(), Date.now()).lastInsertRowid);
      const verify = (auto: boolean) => s.call("adminVerifyProof", { apiKey: OWNER_KEY, proofId: proof, actualNetwork: "Plasma", actualAddress: ADDR, actualAmountUsdt: "15.045000", actualConfirmations: 30, disposition: "confirm", note: "auto-verified on-chain", secondConfirm: true, auto });
      const jobs = await verify(true);
      expect(jobs.ok).toBe(false);
      expect(jobs.reason).toStartWith("ambiguous_amount");
      expect(row(s, a.id).status).toBe("已提交");
      // out of the jobs' 待核验 list, so the next 巡查 run doesn't ask (and alert) again
      expect(s.db.query("SELECT status FROM payment_proofs WHERE id = ?").get(proof)).toMatchObject({ status: "转人工" });
      const owner = await verify(false);
      expect(owner.ok).toBe(true);
    }, 30_000);

    test("the jobs send auto: true", async () => {
      const src = await Bun.file(join(import.meta.dir, "../src/jobs/usdt.ts")).text();
      expect(src).toMatch(/"adminVerifyProof", \{[\s\S]*?auto: true/);
      expect(ALERT_EVENTS.find((e) => e.key === "usdt_same_amount")).toMatchObject({ destinations: ["todo", "telegram", "email"] });
    });
  });

  // ---- 3. slow probing from one 合作伙伴's sub-site ----
  describe("3. refused notices counted per 合作伙伴, over 7 days", () => {
    const signals = (scope: string) => Number((s.db.query("SELECT COALESCE(SUM(value), 0) n FROM breaker_signals WHERE kind = 'fake_notify' AND scope_id = ?").get(scope) as { n: number }).n);
    const rule = () => RULE_DEFS.find((r) => r.key === "partner_fake_notify")!;

    test("a bad signature on a 合作伙伴's order counts against her; on nobody's order, against the site; on no real order, not at all", async () => {
      const o = await bbOrder(s, bb);
      s.db.query("UPDATE orders SET agent_id = 41 WHERE id = ?").run(o.id);
      const before = signals("agent:41");
      expect(await notice(s, "bb-main", WHSEC, o.no, o.amount, "F1", "0".repeat(64))).toBe("fail");
      expect(signals("agent:41")).toBe(before + 1);
      const site = await bbOrder(s, bb);
      const siteBefore = signals("site");
      expect(await notice(s, "bb-main", WHSEC, site.no, site.amount, "F2", "0".repeat(64))).toBe("fail");
      expect(signals("site")).toBe(siteBefore + 1);
      const all = Number((s.db.query("SELECT COUNT(*) n FROM breaker_signals WHERE kind = 'fake_notify'").get() as { n: number }).n);
      expect(await notice(s, "bb-main", WHSEC, "aiqq-SA-NOT-A-REAL-ORDER", "1.00", "F3", "0".repeat(64))).toBe("fail");
      expect(Number((s.db.query("SELECT COUNT(*) n FROM breaker_signals WHERE kind = 'fake_notify'").get() as { n: number }).n)).toBe(all);
    }, 30_000);

    test("a 合作伙伴's own channel, correctly signed, paying an order that isn't hers: refused, and counts three times", async () => {
      bbSetup(s, "bb-agent-42", "bbp_test_agent42", 42);
      const o = await bbOrder(s, bb);
      const before = signals("agent:42");
      expect(await notice(s, "bb-agent-42", WHSEC, o.no, o.amount, "F4")).toBe("fail");
      expect(row(s, o.id).status).not.toBe("已支付");
      expect(signals("agent:42")).toBe(before + 3);
    }, 30_000);

    test("the rule: 3 in 7 days tells the owner, even with every rule on log and the master switch off; it stops nothing", async () => {
      expect(rule()).toMatchObject({ alwaysTells: true, defaults: { alert: 3, action: 3, windowSec: 7 * 86400, do: "alert" } });
      expect(loadRule(ctx, "partner_fake_notify")?.mode).toBe("log");
      // probing spread over days: two notices 5 days ago and one now
      s.db.query("INSERT INTO breaker_signals (kind, scope_id, detail, value, created_at) VALUES ('fake_notify', 'agent:43', 'x', 1, ?), ('fake_notify', 'agent:43', 'x', 1, ?)").run(Date.now() - 5 * 86400_000, Date.now() - 5 * 86400_000 + 1);
      expect(rule().measure!(ctx, loadRule(ctx, "partner_fake_notify")!, Date.now() - 7 * 86400_000).find((m) => m.scopeId === "43")?.value).toBe(2);
      s.db.query("INSERT INTO breaker_signals (kind, scope_id, detail, value, created_at) VALUES ('fake_notify', 'agent:43', 'x', 1, ?)").run(Date.now());
      await evaluateRules(ctx, "monitor");
      const hit = s.db.query("SELECT stage, outcome, scope_type, value FROM breaker_rule_hits WHERE rule_key = 'partner_fake_notify' AND scope_id = '43'").get();
      expect(hit).toMatchObject({ outcome: "alerted", scope_type: "agent", value: 3 });
      // once a week per 合作伙伴, not on every monitor run
      await evaluateRules(ctx, "monitor");
      expect((s.db.query("SELECT COUNT(*) n FROM breaker_rule_hits WHERE rule_key = 'partner_fake_notify' AND scope_id = '43'").get() as { n: number }).n).toBe(1);
      // older than 7 days doesn't count
      s.db.query("INSERT INTO breaker_signals (kind, scope_id, detail, value, created_at) VALUES ('fake_notify', 'agent:44', 'x', 5, ?)").run(Date.now() - 8 * 86400_000);
      expect(rule().measure!(ctx, loadRule(ctx, "partner_fake_notify")!, Date.now() - 7 * 86400_000).find((m) => m.scopeId === "44")).toBeUndefined();
    }, 30_000);
  });
});
