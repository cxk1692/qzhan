// GPT 自动代充 · OrbitCard (2026-10-28, docs/plans/orbitcard/笔记本开发清单.md 「测试」). A fake OrbitCard
// answers in the documented shapes (docs/plans/orbitcard/docs); nothing here talks to the real one.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

type Call = { path: string; body: any; idem: string };
const calls: Call[] = [];
const up = {
  available: "500.00",
  plansEnabled: true,
  regions: [{ code: "PH", default: true }, { code: "US", default: false }] as { code: string; default: boolean }[],
  cards: new Map<number, { status: string; balance: string }>(),
  nextCardId: 100,
  /** createSubscription answers, used in order; empty = accept */
  create: [] as ((body: any) => Response | Promise<Response>)[],
  results: new Map<string, any>(), // task_no / client_order_no → getSubscription data
  declined: new Set<number>(), // cards with a declined authorization
  deleteFails: false,
};
const json = (data: unknown, status = 200) => Response.json(data, { status });
const ok = (data: unknown) => json({ code: 0, msg: "ok", data });
const upstream = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname.replace("/api/open/v1/", "");
    const body: any = await req.json().catch(() => ({}));
    calls.push({ path, body, idem: req.headers.get("idempotency-key") ?? "" });
    switch (path) {
      case "getAccountBalance": return ok({ available_balance: up.available, frozen_balance: "0.00", total_balance: up.available, pending_deposit_amount: "0.00", estimated_card_balance: "0.00", updated_at: new Date().toISOString() });
      case "getSubscriptionPlans": return ok({ enabled: up.plansEnabled, tier_id: 1, tier_name: "VIP1", plans: up.plansEnabled ? [{ type: "gpt-plus", name: "ChatGPT Plus", service_fee: "0.15" }] : [] });
      case "getSubscriptionPaymentRegions": return ok({ plan_type: body.plan_type, payment_regions: up.regions });
      case "getProductCode": return ok({ list: [{ product_code: "YK537SAVE", bin: "53211359", network: "MASTERCARD", issuing_area: "Hong Kong SAR", min_initial_amount: "10.00", min_retained_balance: "1.00", remaining_open_card_num: 50 }] });
      case "getCardList": return ok({ list: [...up.cards.entries()].map(([id, c]) => ({ card_id: id, status: c.status, balance: c.balance, masked_card_number: `5123********${String(id).padStart(4, "0")}` })), page: 1, page_size: 100, total: up.cards.size });
      case "createCard": {
        const id = up.nextCardId++;
        up.cards.set(id, { status: "ACTIVE", balance: body.amount });
        return ok({ order_no: `OC-${id}`, card_id: id, initial_amount: body.amount, fee_amount: "1.00", total_debit_amount: (Number(body.amount) + 1).toFixed(2), status: "success" });
      }
      case "rechargeCard": {
        const c = up.cards.get(body.card_id);
        if (c) c.balance = (Number(c.balance) + Number(body.amount)).toFixed(2);
        return ok({ order_no: `RC-${calls.length}`, amount: body.amount, fee_amount: "0.50", total_debit_amount: (Number(body.amount) + 0.5).toFixed(2), status: "success" });
      }
      case "freezeCard": { const c = up.cards.get(body.card_id); if (c) c.status = body.status; return ok({ card_id: body.card_id, status: body.status }); }
      case "deleteCard": {
        if (up.deleteFails) return json({ code: 11000, msg: "open authorization", data: null }, 400);
        const c = up.cards.get(body.card_id);
        up.cards.delete(body.card_id);
        return ok({ card_id: body.card_id, status: "DELETED", refunded_amount: c?.balance ?? "0.00" });
      }
      case "cardTransaction":
        return ok({ list: up.declined.has(body.card_id) && body.transaction_type === "Authorization" ? [{ transaction_id: "T1", card_id: body.card_id, transaction_type: "Authorization", status: "DECLINED", auth_amount: "20.00", currency: "USD" }] : body.transaction_type === "Settlement" ? [{ transaction_id: "S1", card_id: body.card_id, transaction_type: "Settlement", status: "SETTLED", settle_amount: "19.99", settle_currency: "USD" }] : [], page: 1, page_size: 100, total: 0 });
      case "getCardFlow": return ok({ card_id: body.card_id, type: body.type, list: [], page: 1, page_size: 100, total: 0 });
      case "createSubscription": {
        const next = up.create.shift();
        if (next) return next(body);
        const task = `SUB-${calls.length}`;
        return json({ code: 0, msg: "ok", data: { task_no: task, client_order_no: body.client_order_no, plan_type: body.plan_type, payment_region: body.payment_region ?? "", service_fee: "0.15", currency: "USDT", fee_status: "none", billing_policy: "success_debit_v1", upstream_status: "pending", status: "running", subscription_succeeded: null, subscriptionCancelled: null } }, 201);
      }
      case "getSubscription": {
        const key = body.task_no ?? body.client_order_no;
        const r = up.results.get(key);
        if (!r && body.client_order_no) return json({ code: 59009, msg: "not found", data: null });
        return ok({ orderId: key, task_no: key, status: "processing", task_status: "running", subscription_succeeded: null, ...r });
      }
    }
    return json({ code: 404 }, 404);
  },
});

let s: TestServer;
let optionId = 0;
beforeAll(async () => {
  // the general timeout is short; createSubscription keeps its own long one (default 90 s)
  s = await startServer({ ORBITCARD_TIMEOUT_MS: "800" });
  s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('orbit-gpt', 'Orbitcard GPT', 'orbitcard', 'live', 1, ?, ?)")
    .run(`http://127.0.0.1:${upstream.port}`, JSON.stringify({ api_key: "k", api_secret: "s" }));
  s.db.exec("UPDATE specs SET upstream_code = 'gpt-plus', inventory_mode = 'unlimited' WHERE id = 2");
  const lib = await s.call("adminSaveFulfillmentMethod", { apiKey: OWNER_KEY, method: { name: "GPT 会员代充", boundInstanceKey: "orbit-gpt" } });
  optionId = lib.id;
  s.db.query("INSERT INTO spec_fulfillment_methods (spec_id, fulfillment_method_id, sort_order) VALUES (2, ?, 0)").run(optionId);
}, 60_000);
afterAll(async () => {
  await s?.stop();
  upstream.stop(true);
});

const setting = (k: string, v: string) => s.db.query("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(k, v);
const addCard = (id: number, balance = "100.00", extra: Record<string, unknown> = {}) => {
  up.cards.set(id, { status: "ACTIVE", balance });
  s.db.query("INSERT INTO gpt_card_pool (provider_card_id, last4, status, consecutive_declines, created_at, updated_at) VALUES (?, ?, 'active', ?, 0, 0)").run(id, String(id).padStart(4, "0"), Number(extra.declines ?? 0));
};
beforeEach(() => {
  calls.length = 0;
  Object.assign(up, { available: "500.00", plansEnabled: true, regions: [{ code: "PH", default: true }, { code: "US", default: false }], create: [], deleteFails: false, nextCardId: 100 });
  up.cards.clear(); up.results.clear(); up.declined.clear();
  for (const t of ["gpt_auto_orders", "gpt_card_pool", "gpt_card_declines", "gpt_region_results", "gpt_upstream_ledger", "alert_throttle", "anomalies"]) s.db.exec(`DELETE FROM ${t}`);
  s.db.exec("DELETE FROM job_state WHERE key LIKE 'gpt_%'");
  s.db.query("INSERT INTO job_state (key, value) VALUES ('gpt_pool_seeded', '{\"at\":1}')").run();
  // older tests' orders are out of the way (not polled, not counted today)
  s.db.exec("UPDATE fulfillment_steps SET status = 'failed' WHERE status IN ('处理中', '排队', '待人工', '结果未知')");
  s.db.exec("UPDATE orders SET paid_at = 0 WHERE paid_at IS NOT NULL");
  setting("gpt_auto_enabled", "1");
  setting("gpt_region_allowlist", "");
  setting("gpt_daily_cap", "0");
  setting("gpt_max_cards_per_order", "2");
  setting("gpt_pool_target", "0");
  setting("gpt_auto_card_product_code", "YK537SAVE");
});

const place = () => s.call("createOrder", { specId: 2, fulfillmentOptionId: optionId, paymentOptionId: 1, email: uniqueEmail(), lookupPassword: "lookup-1234", fields: { session_json: JSON.stringify({ accessToken: "secret-token-xyz", user: { id: "u" } }) } });
async function paidOrder(): Promise<string> {
  const r = await place();
  expect(r.ok).toBe(true);
  await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
  return r.order.id;
}
const step = (id: string) => s.db.query("SELECT id, status, external_id, last_error FROM fulfillment_steps WHERE order_id = ?").get(id) as any;
const row = (id: string) => s.db.query("SELECT * FROM gpt_auto_orders WHERE order_id = ?").get(id) as any;
const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
const pool = (cardId: number) => s.db.query("SELECT * FROM gpt_card_pool WHERE provider_card_id = ?").get(cardId) as any;
const paths = () => calls.map((c) => c.path);
const creates = () => calls.filter((c) => c.path === "createSubscription");
const MONEY = ["rechargeCard", "createCard", "createSubscription", "deleteCard", "refundCard"];
const paused = () => { const v = s.db.query("SELECT value FROM job_state WHERE key = 'gpt_auto_paused'").get() as any; return v ? JSON.parse(v.value).reason ?? null : null; };
const storefrontSpec = async () => {
  const sf = await s.call("getStorefront", {});
  for (const b of sf.brands) for (const sp of b.specs) if (sp.id === 2) return sp;
  return null;
};
const poll = () => s.call("adminPollFulfillment", { apiKey: OWNER_KEY });
const tick = () => s.call("adminGptAutoTick", { apiKey: OWNER_KEY });

describe("先修的 4 个问题", () => {
  test("the regions answer has only payment_regions [{code, default}]: the order is submitted, not sent to manual", async () => {
    addCard(11);
    const id = await paidOrder();
    expect(creates().length).toBe(1);
    expect(step(id).status).toBe("处理中");
    const b = creates()[0]!.body;
    expect(b.payment_region).toBeUndefined(); // empty allowlist = OrbitCard's default region
    expect(b.max_service_fee).toBe("0.15");
    expect(b.card_id).toBe(11);
    expect(b.client_order_no).toBe(id);
  });

  test("59016 (5 already processing) queues the order: same identity later, no other card, no new card", async () => {
    addCard(11); addCard(22);
    up.create.push(() => json({ code: 59016, msg: "busy", data: null }));
    const id = await paidOrder();
    expect(step(id).status).toBe("排队");
    expect(order(id).fulfillment_status).toBe("排队中");
    expect(creates().length).toBe(1);
    expect(paths()).not.toContain("createCard");
    expect(pool(11).consecutive_declines + pool(22).consecutive_declines).toBe(0);
    const first = creates()[0]!;
    await tick();
    expect(creates().length).toBe(2);
    const second = creates()[1]!;
    expect(second.idem).toBe(first.idem);
    expect(second.body.client_order_no).toBe(first.body.client_order_no);
    expect(second.body.card_id).toBe(first.body.card_id);
    expect(step(id).status).toBe("处理中");
  });

  test("59018 with submission_outcome unknown is unclear: no resubmit, only the original is queried", async () => {
    addCard(11); addCard(22);
    up.create.push(() => json({ code: 59018, msg: "request failed", request_error: { code: "relay_timeout", submission_outcome: "unknown" }, data: null }, 502));
    const id = await paidOrder();
    expect(step(id).status).toBe("结果未知");
    expect((s.db.query("SELECT COUNT(*) n FROM anomalies WHERE kind = 'gpt_submit_unknown' AND order_id = ?").get(id) as any).n).toBe(1);
    await tick();
    await poll();
    expect(creates().length).toBe(1);
    up.results.set(id, { task_no: "SUB-LATE", status: "processing" }); // found by client_order_no
    const q = await s.call("adminQueryOriginal", { apiKey: OWNER_KEY, stepId: step(id).id, reason: "核对", secondConfirm: true });
    expect(q.ok).toBe(true);
    const asked = calls.filter((c) => c.path === "getSubscription").at(-1)!;
    expect(asked.body).toEqual({ client_order_no: id });
    expect(creates().length).toBe(1);
    expect(step(id)).toMatchObject({ status: "处理中", external_id: "SUB-LATE" });
  });

  test("59018 rejected allows a new identity: new client_order_no and Idempotency-Key", async () => {
    addCard(11); addCard(22);
    up.create.push(() => json({ code: 59018, msg: "rejected", request_error: { code: "upstream_rejected", submission_outcome: "rejected" }, data: null }, 400));
    const id = await paidOrder();
    expect(creates().length).toBe(2);
    const [a, b] = creates();
    expect(a!.body.client_order_no).toBe(id);
    expect(b!.body.client_order_no).toBe(`${id}-r2`);
    expect(a!.idem).not.toBe(b!.idem);
    expect(b!.body.card_id).not.toBe(a!.body.card_id);
    expect(step(id).status).toBe("处理中");
  });

  test("createSubscription answering slower than the general timeout is still accepted (its own long timeout)", async () => {
    addCard(11);
    up.create.push(async (body) => { await Bun.sleep(2000); return json({ code: 0, msg: "ok", data: { task_no: "SUB-SLOW", client_order_no: body.client_order_no, status: "running" } }, 201); });
    const id = await paidOrder();
    expect(step(id)).toMatchObject({ status: "处理中", external_id: "SUB-SLOW" });
    expect(creates().length).toBe(1);
  });

  test("the captcha link and the session sent back by getSubscription are stored nowhere", async () => {
    addCard(11);
    const id = await paidOrder();
    const task = step(id).external_id;
    const LINK = "https://verify.example.com/api/v1/captcha/verify/cap_1#access=TICKET-SECRET-1";
    up.results.set(task, { status: "processing", stage: "awaiting_captcha", captcha: { id: "cap_1", status: "pending", url: LINK, expires_at: new Date(Date.now() + 600_000).toISOString() }, session: { accessToken: "LATEST-SESSION-SECRET" } });
    await poll();
    expect(step(id).status).toBe("待人工");
    const looked = await s.call("lookupOrders", { email: order(id).email, lookupPassword: "lookup-1234" });
    expect(looked.orders.find((o: any) => o.id === id).gptAction).toBe("captcha");
    // the order page asks for the link: answered live, not kept
    const c = await s.call("customerGptCaptcha", { orderId: id, email: order(id).email, lookupPassword: "lookup-1234" });
    expect(c).toMatchObject({ ok: true, url: LINK, captchaId: "cap_1" });
    const admin = await s.call("adminGptCaptchaLink", { apiKey: OWNER_KEY, orderId: id });
    expect(admin.url).toBe(LINK);
    up.results.set(task, { status: "succeeded", subscription_succeeded: true, subscriptionCancelled: true, session: { accessToken: "LATEST-SESSION-SECRET" }, payment: { amount: 19.99, currency: "USD" } });
    await poll();
    expect(order(id).status).toBe("已交付");
    // every table, every column
    const tables = (s.db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as any[]).map((t) => t.name);
    for (const t of tables) {
      const dump = JSON.stringify(s.db.query(`SELECT * FROM "${t}"`).all());
      expect(dump.includes("TICKET-SECRET-1"), `captcha link in ${t}`).toBe(false);
      expect(dump.includes("verify.example.com"), `captcha host in ${t}`).toBe(false);
      expect(dump.includes("LATEST-SESSION-SECRET"), `returned session in ${t}`).toBe(false);
    }
  });
});

describe("余额、暂停、恢复", () => {
  test("merchant balance short: no money call, orders queue, alert, storefront 暂时补货中; back → resumes first come first served", async () => {
    addCard(11, "0.00"); addCard(22, "0.00");
    up.available = "5.00";
    // both placed before the pause (afterwards new orders are refused), paid one after the other
    const pa = await place(), pb = await place();
    const a = pa.order.id as string, b = pb.order.id as string;
    await s.call("confirmPaid", { orderId: a, source: "admin", apiKey: OWNER_KEY });
    await s.call("confirmPaid", { orderId: b, source: "admin", apiKey: OWNER_KEY });
    expect(paths().filter((p) => MONEY.includes(p))).toEqual([]);
    expect(step(a).status).toBe("排队");
    expect(step(b).status).toBe("排队");
    expect(paused()).toBe("merchant_balance");
    expect((s.db.query("SELECT COUNT(*) n FROM alert_throttle WHERE kind = 'gpt_paused_merchant_balance'").get() as any).n).toBe(1);
    expect((await storefrontSpec()).saleNotice).toBe("暂时补货中");
    const refused = await place();
    expect(refused).toMatchObject({ ok: false, reason: "sold_out: 暂时补货中" });
    const looked = await s.call("lookupOrders", { email: order(a).email, lookupPassword: "lookup-1234" });
    expect(looked.orders[0].gptAction).toBe("queued");

    await tick(); // still short: nothing moves
    expect(paths().filter((p) => MONEY.includes(p))).toEqual([]);
    up.available = "500.00";
    await tick();
    expect(paused()).toBeNull();
    expect(creates().map((c) => c.body.client_order_no)).toEqual([a, b]);
    expect(paths().filter((p) => p === "rechargeCard").length).toBe(2); // each card topped up by the shortfall only
    const fund = calls.find((c) => c.path === "rechargeCard")!;
    expect(fund.body.amount).toBe("21.00"); // Plus default 21, card balance 0
    expect(step(a).status).toBe("处理中");
    expect((await storefrontSpec()).saleNotice).toBe("");
    expect((s.db.query("SELECT COUNT(*) n FROM gpt_upstream_ledger WHERE kind = 'card_fund' AND amount_micros = -21500000 AND fee_micros = 500000").get() as any).n).toBe(2);
  });

  test("HTTP 401 pauses the whole line; the card is not blamed; 恢复 lifts it", async () => {
    addCard(11);
    up.create.push(() => json({ code: 401, msg: "unauthorized", data: null }, 401));
    const id = await paidOrder();
    expect(paused()).toBe("auth");
    expect(step(id).status).toBe("排队");
    expect(pool(11).consecutive_declines).toBe(0);
    expect(s.db.query("SELECT COUNT(*) n FROM gpt_card_declines").get()).toEqual({ n: 0 });
    await tick(); // auth needs a person
    expect(paused()).toBe("auth");
    expect(creates().length).toBe(1);
    const r = await s.call("adminGptAutoResume", { apiKey: OWNER_KEY, note: "IP 加好了" });
    expect(r.ok).toBe(true);
    await tick();
    expect(creates().length).toBe(2);
    expect(step(id).status).toBe("处理中");
  });

  test("OrbitCard enabled=false pauses the line; it comes back by itself", async () => {
    addCard(11);
    up.plansEnabled = false;
    const id = await paidOrder();
    expect(paused()).toBe("orbit_paused");
    expect(creates().length).toBe(0);
    up.plansEnabled = true;
    await tick();
    expect(paused()).toBeNull();
    expect(step(id).status).toBe("处理中");
  });

  test("5 orders in flight: the 6th waits in line", async () => {
    addCard(11);
    for (let i = 0; i < 5; i++) s.db.query("INSERT INTO gpt_auto_orders (order_id, step_id, state, created_at, updated_at) VALUES (?, 'x', 'submitted', 0, 0)").run(`FAKE-${i}`);
    const id = await paidOrder();
    expect(step(id).status).toBe("排队");
    expect(row(id).queue_reason).toContain("已满");
    expect(creates().length).toBe(0);
  });

  test("master switch off: no call to OrbitCard at all, the order goes to 待人工", async () => {
    setting("gpt_auto_enabled", "0");
    addCard(11);
    const id = await paidOrder();
    await tick();
    await s.call("adminGptCardHealth", { apiKey: OWNER_KEY });
    await s.call("adminGptReconcile", { apiKey: OWNER_KEY, force: true });
    expect(calls).toEqual([]);
    expect(step(id).status).toBe("待人工");
    expect((await storefrontSpec()).saleNotice).toBe("");
  });

  test("daily cap reached: the storefront shows 今日已售完 and new orders are refused", async () => {
    addCard(11);
    setting("gpt_daily_cap", "1");
    expect((await storefrontSpec()).saleNotice).toBe("");
    await paidOrder();
    const sp = await storefrontSpec();
    expect(sp).toMatchObject({ saleNotice: "今日已售完", stockLevel: "sold_out" });
    expect(await place()).toMatchObject({ ok: false, reason: "sold_out: 今日已售完" });
  });
});

describe("卡被拒和卡池", () => {
  test("a card declined twice (declined authorization in cardTransaction) is deleted with refund and replaced; retries do not delete or open twice", async () => {
    addCard(11, "100.00", { declines: 1 });
    setting("gpt_max_cards_per_order", "1");
    const id = await paidOrder();
    const task = step(id).external_id;
    up.declined.add(11);
    up.results.set(task, { status: "failed", subscription_succeeded: false });
    await poll();
    expect(pool(11)).toMatchObject({ status: "retiring", consecutive_declines: 2 });
    expect(step(id).status).toBe("待人工"); // one card per order here: to a person + refund to-do
    expect((s.db.query("SELECT COUNT(*) n FROM anomalies WHERE kind = 'gpt_refund_todo' AND order_id = ?").get(id) as any).n).toBe(1);
    setting("gpt_pool_target", "1");
    await s.call("adminGptCardHealth", { apiKey: OWNER_KEY });
    expect(calls.filter((c) => c.path === "deleteCard").map((c) => c.idem)).toEqual(["gpt-retire-11"]);
    expect(pool(11)).toMatchObject({ status: "retired", refunded_micros: 100_000_000 });
    const opened = calls.filter((c) => c.path === "createCard");
    expect(opened.length).toBe(1);
    expect(opened[0]!.idem).toMatch(/^gpt-open-\d{8}-1$/);
    expect(pool(100)).toMatchObject({ status: "active" });
    expect((s.db.query("SELECT amount_micros a FROM gpt_upstream_ledger WHERE kind = 'card_delete_refund'").get() as any).a).toBe(100_000_000);
    await s.call("adminGptCardHealth", { apiKey: OWNER_KEY });
    expect(calls.filter((c) => c.path === "deleteCard").length).toBe(1);
    expect(calls.filter((c) => c.path === "createCard").length).toBe(1);
  });

  test("a declined card on one order: next card with a new identity", async () => {
    addCard(11); addCard(22);
    const id = await paidOrder();
    const first = creates()[0]!;
    up.declined.add(first.body.card_id);
    up.results.set(step(id).external_id, { status: "failed", subscription_succeeded: false });
    await poll();
    expect(creates().length).toBe(2);
    const second = creates()[1]!;
    expect(second.body.card_id).not.toBe(first.body.card_id);
    expect(second.body.client_order_no).toBe(`${id}-r2`);
    expect(second.idem).not.toBe(first.idem);
    expect(pool(first.body.card_id).consecutive_declines).toBe(1);
  });

  test("a failed order without a declined authorization does not blame the card", async () => {
    addCard(11);
    const id = await paidOrder();
    up.results.set(step(id).external_id, { status: "failed", subscription_succeeded: false });
    await poll();
    expect(step(id).status).toBe("failed");
    expect(pool(11).consecutive_declines).toBe(0);
    expect(creates().length).toBe(1);
  });

  test("3 different cards declined within an hour pause everything; no more cards are opened", async () => {
    addCard(11);
    const t = Date.now();
    s.db.query("INSERT INTO gpt_card_declines (provider_card_id, order_id, source, created_at) VALUES (41, 'X1', 't', ?), (42, 'X2', 't', ?)").run(t - 10 * 60_000, t - 5 * 60_000);
    setting("gpt_max_cards_per_order", "1");
    const id = await paidOrder();
    up.declined.add(11);
    up.results.set(step(id).external_id, { status: "failed", subscription_succeeded: false });
    await poll();
    expect(paused()).toBe("declines");
    setting("gpt_pool_target", "3");
    await s.call("adminGptCardHealth", { apiKey: OWNER_KEY });
    expect(paths()).not.toContain("createCard");
    const next = await place();
    expect(next).toMatchObject({ ok: false, reason: "sold_out: 暂时补货中" });
  });

  test("card pool task: a frozen card is unfrozen and deleted, the pool is topped up to 3", async () => {
    addCard(51);
    up.cards.get(51)!.status = "CANCELLED";
    setting("gpt_pool_target", "3");
    const r = await s.call("adminGptCardHealth", { apiKey: OWNER_KEY });
    expect(r.ok).toBe(true);
    expect(calls.filter((c) => c.path === "freezeCard").map((c) => c.body)).toEqual([{ card_id: 51, status: "ACTIVE" }]);
    expect(calls.filter((c) => c.path === "deleteCard").map((c) => c.body.card_id)).toEqual([51]);
    expect(calls.filter((c) => c.path === "createCard").length).toBe(3);
    expect((s.db.query("SELECT COUNT(*) n FROM gpt_card_pool WHERE status = 'active'").get() as any).n).toBe(3);
    // a delete refused (open authorization) is tried again next hour, not given up
    up.deleteFails = true;
    s.db.exec("UPDATE gpt_card_pool SET status = 'retiring', retired_reason = 'test' WHERE provider_card_id = 100");
    await s.call("adminGptCardHealth", { apiKey: OWNER_KEY });
    expect(pool(100).status).toBe("retiring");
  });
});

describe("地区和结果", () => {
  test("allowlist + measured prices + success rate: the cheapest healthy region; a region gone upstream is not used", async () => {
    addCard(11);
    setting("gpt_region_allowlist", "US,PH,JP");
    const t = Date.now();
    const ins = s.db.query("INSERT INTO gpt_region_results (order_id, attempt, plan_type, region, outcome, settled_micros, created_at) VALUES (?, 1, 'gpt-plus', ?, ?, ?, ?)");
    for (let i = 0; i < 6; i++) ins.run(`US-${i}`, "US", "succeeded", 22_000_000, t - i);
    for (let i = 0; i < 4; i++) ins.run(`PH-${i}`, "PH", "succeeded", 15_000_000, t - i);
    for (let i = 0; i < 4; i++) ins.run(`PHf-${i}`, "PH", "failed", null, t - 100 - i); // PH 4/8 = 50% < 90%: skipped
    for (let i = 0; i < 3; i++) ins.run(`JP-${i}`, "JP", "succeeded", 12_000_000, t - i); // JP cheapest, but not offered upstream now
    up.regions = [{ code: "PH", default: true }, { code: "US", default: false }];
    await paidOrder();
    expect(creates()[0]!.body.payment_region).toBe("US");
    expect((s.db.query("SELECT COUNT(*) n FROM alert_throttle WHERE kind = 'gpt_region_skipped_gpt-plus'").get() as any).n).toBe(1);
    // PH healthy again → cheaper → chosen
    s.db.exec("DELETE FROM gpt_region_results WHERE order_id LIKE 'PHf-%'");
    s.db.exec("UPDATE gpt_auto_orders SET state = 'success'");
    await paidOrder();
    expect(creates()[1]!.body.payment_region).toBe("PH");
  });

  test("success with subscriptionCancelled false or null: the owner is told; the customer is told to log in again", async () => {
    addCard(11);
    const a = await paidOrder();
    up.results.set(step(a).external_id, { status: "succeeded", subscription_succeeded: true, subscriptionCancelled: false, payment: { amount: 19.99, currency: "USD" }, fee_status: "settled", service_fee: "0.15" });
    await poll();
    expect(order(a).status).toBe("已交付");
    expect(order(a).delivery_credential).toContain("退出 ChatGPT 再重新登录");
    expect((s.db.query("SELECT COUNT(*) n FROM anomalies WHERE kind = 'gpt_renewal_check' AND order_id = ?").get(a) as any).n).toBe(1);
    expect((s.db.query("SELECT settled_micros s FROM gpt_region_results WHERE order_id = ?").get(a) as any).s).toBe(19_990_000);
    expect((s.db.query("SELECT amount_micros a FROM gpt_upstream_ledger WHERE kind = 'service_fee'").get() as any).a).toBe(-150_000);
    const b = await paidOrder();
    up.results.set(step(b).external_id, { status: "succeeded", subscription_succeeded: true });
    await poll();
    expect((s.db.query("SELECT COUNT(*) n FROM anomalies WHERE kind = 'gpt_renewal_check' AND order_id = ?").get(b) as any).n).toBe(1);
  });

  test("59004 invalid session: the customer gets an email and resubmits; a new identity is used", async () => {
    addCard(11);
    up.create.push(() => json({ code: 59004, msg: "invalid session", data: null }));
    const id = await paidOrder();
    expect(step(id).status).toBe("待人工");
    expect(row(id).state).toBe("session");
    expect((s.db.query("SELECT COUNT(*) n FROM email_logs WHERE template_key = 'gpt_session_invalid' AND order_ref = ?").get(id) as any).n).toBe(1);
    expect(pool(11).consecutive_declines).toBe(0);
    const email = order(id).email;
    const bad = await s.call("customerGptResubmitSession", { orderId: id, email, lookupPassword: "wrong", sessionJson: "{\"accessToken\":\"x\"}" });
    expect(bad.ok).toBe(false);
    const r = await s.call("customerGptResubmitSession", { orderId: id, email, lookupPassword: "lookup-1234", sessionJson: JSON.stringify({ accessToken: "fresh-token" }) });
    expect(r.ok).toBe(true);
    expect(creates().length).toBe(2);
    expect(creates()[1]!.body.client_order_no).toBe(`${id}-r2`);
    expect(creates()[1]!.body.session_json.accessToken).toBe("fresh-token");
    expect(step(id).status).toBe("处理中");
  });

  test("the admin page overview: card numbers only as last 4, settings, queue", async () => {
    addCard(11);
    const o = await s.call("adminGptAutoOverview", { apiKey: OWNER_KEY });
    expect(o.ok).toBe(true);
    expect(o.settings.gpt_auto_enabled).toBe("1");
    expect(o.pool).toEqual([expect.objectContaining({ last4: "0011", status: "active" })]);
    expect(JSON.stringify(o)).not.toMatch(/5123/);
    expect(o.specs.map((x: any) => x.planType)).toContain("gpt-plus");
    const bad = await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "gpt_region_allowlist", value: "philippines" });
    expect(bad.ok).toBe(false);
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "gpt_region_allowlist", value: "PH,US" })).ok).toBe(true);
    expect(calls).toEqual([]); // opening the page asks OrbitCard nothing
  });
});

describe("卡池自动读 OrbitCard 上的卡（2026-10-29）", () => {
  test("新的 ACTIVE 卡自动加进卡池；退出过的卡和卖给顾客的卡不加；余额读 available_amount", async () => {
    up.cards.set(555, { status: "ACTIVE", balance: "19.65" });
    up.cards.set(556, { status: "ACTIVE", balance: "50.00" });
    up.cards.set(557, { status: "ACTIVE", balance: "5.00" });
    s.db.query("INSERT INTO card_registry (card_number, last4, holder_name, platform_key, balance_usd, provider_card_id, created_at) VALUES ('cn-test-556', '0556', 'CUSTOMER', 'orbitcard-main', '50.00', '556', 0)").run();
    s.db.query("INSERT INTO gpt_card_pool (provider_card_id, last4, status, retired_reason, consecutive_declines, created_at, updated_at) VALUES (557, '0557', 'retired', 'test', 0, 0, 0)").run();
    await s.call("adminGptCardHealth", { apiKey: OWNER_KEY });
    expect(pool(555)?.status).toBe("active");
    expect(pool(556)).toBeNull();
    expect(pool(557)?.status).toBe("retired");
    s.db.exec("DELETE FROM card_registry WHERE provider_card_id = '556'");
    setting("gpt_pool_auto_adopt", "0");
    up.cards.set(558, { status: "ACTIVE", balance: "1.00" });
    await s.call("adminGptCardHealth", { apiKey: OWNER_KEY });
    expect(pool(558)).toBeNull();
    setting("gpt_pool_auto_adopt", "1");
  });
});

describe("开卡渠道和每张卡的成功次数（2026-10-29）", () => {
  test("一张卡成功满 gpt_card_max_success 次就退出卡池", async () => {
    setting("gpt_card_max_success", "2");
    addCard(21);
    for (let i = 0; i < 2; i++) {
      const id = await paidOrder();
      up.results.set(step(id).external_id, { status: "succeeded", subscription_succeeded: true, payment: { amount: 19.99, currency: "USD" } });
      await poll();
      expect(order(id).status).toBe("已交付");
      expect(pool(21).status).toBe(i === 0 ? "active" : "retiring");
    }
    expect(pool(21).retired_reason).toBe("成功满 2 次");
    setting("gpt_card_max_success", "5");
  });

  test("「查可开的卡」列出产品码、卡 BIN、发卡地，只读", async () => {
    const r = await s.call("adminGptAutoProducts", { apiKey: OWNER_KEY });
    expect(r.ok).toBe(true);
    expect(r.products[0]).toMatchObject({ productCode: "YK537SAVE", bin: "53211359", network: "MASTERCARD", area: "Hong Kong SAR", minInitialUsd: "10.00", remaining: 50 });
    expect(r.current).toBe("YK537SAVE");
    expect(calls.filter((c) => MONEY.includes(c.path))).toEqual([]);
  });
});

describe("被拒的单可以重新办理（2026-10-29）", () => {
  test("失败的单「重新办理」：新的提交身份重新排队并再提交一次；处理中的单不能重办", async () => {
    addCard(31);
    const id = await paidOrder();
    const first = step(id).external_id;
    expect((await s.call("adminGptAutoRequeue", { apiKey: OWNER_KEY, orderId: id })).reason).toStartWith("not_retryable");
    up.results.set(first, { status: "failed", subscription_succeeded: false });
    await poll();
    expect(row(id).state).toBe("failed");
    const firstClient = row(id).client_order_no;
    const r = await s.call("adminGptAutoRequeue", { apiKey: OWNER_KEY, orderId: id });
    expect(r.ok).toBe(true);
    expect(row(id)).toMatchObject({ state: "queued", attempt: 2, idem_key: "", client_order_no: "" });
    await tick();
    expect(creates().length).toBe(2);
    expect(row(id).client_order_no).not.toBe(firstClient);
    expect(step(id).status).toBe("处理中");
  });
});

describe("取消自动代充（2026-10-30）", () => {
  test("排队 / 失败的单能取消：离开队列、清掉 session、不再提交；处理中的不能取消", async () => {
    addCard(41);
    const busy = await paidOrder();
    expect(row(busy).state).toBe("submitted");
    expect((await s.call("adminGptAutoCancel", { apiKey: OWNER_KEY, orderId: busy })).reason).toStartWith("not_cancellable");
    up.results.set(step(busy).external_id, { status: "failed", subscription_succeeded: false });
    await poll();
    expect(row(busy).state).toBe("failed");
    const r = await s.call("adminGptAutoCancel", { apiKey: OWNER_KEY, orderId: busy });
    expect(r.ok).toBe(true);
    expect(row(busy).state).toBe("cancelled");
    expect(order(busy).secret_fields_enc).toBe("");
    expect(order(busy).status).toBe("已支付");
    expect((await s.call("adminGptAutoRequeue", { apiKey: OWNER_KEY, orderId: busy })).ok).toBe(false);
    const before = creates().length;
    await tick();
    expect(creates().length).toBe(before);
  });
});

describe("地区成功率和开卡数量（2026-10-30）", () => {
  test("白名单里只剩一个地区且成功率低：不再全部转人工，照样用这个地区", async () => {
    addCard(51);
    setting("gpt_region_allowlist", "EG,PH");
    setting("gpt_region_min_success_pct", "50");
    const ins = s.db.query("INSERT INTO gpt_region_results (order_id, attempt, plan_type, region, outcome, settled_micros, created_at) VALUES (?, 1, 'gpt-plus', 'PH', 'failed', NULL, ?)");
    for (let i = 0; i < 7; i++) ins.run(`PHx-${i}`, Date.now() - i);
    up.regions = [{ code: "PH", default: true }];
    const id = await paidOrder();
    expect(step(id).status).toBe("处理中");
    expect(creates()[0]!.body.payment_region).toBe("PH");
    setting("gpt_region_allowlist", "");
  });

  test("卡都在用时排队等，不再每单开一张新卡（好卡数 < gpt_pool_target 才开）", async () => {
    setting("gpt_pool_target", "1");
    addCard(61, "20.00");
    const a = await paidOrder();
    expect(row(a).card_id).toBe(61);
    const b = await paidOrder();
    expect(row(b)).toMatchObject({ state: "queued", queue_reason: "卡都在用，等空出来再办" });
    expect(paths().filter((p) => p === "createCard")).toEqual([]);
    // the first order ends → the card is free → the queued one goes on the same card
    up.results.set(step(a).external_id, { status: "succeeded", subscription_succeeded: true, payment: { amount: 19.99, currency: "USD" } });
    await poll();
    await tick();
    expect(row(b).state).toBe("submitted");
    expect(row(b).card_id).toBe(61);
    setting("gpt_pool_target", "0");
  });
});

describe("上游拒绝原因、账号、店主重贴 session（2026-10-30）", () => {
  test("失败的单显示打码账号和上游原因；店主重贴 session 后用新账号重新排队，session 不出现在任何返回里", async () => {
    addCard(71);
    const id = await paidOrder();
    up.results.set(step(id).external_id, { status: "failed", subscription_succeeded: false, failureCode: "plan_not_eligible", failureMessage: "该账户没有半价优惠资格", targetEmail: "buyer@example.com" });
    await poll();
    const ov = await s.call("adminGptAutoOverview", { apiKey: OWNER_KEY });
    const r = ov.orders.find((o: any) => o.orderId === id);
    expect(r).toMatchObject({ state: "failed", account: "bu***@example.com", upstreamReason: "plan_not_eligible 该账户没有半价优惠资格", hasSession: true });
    expect(step(id).last_error).toContain("该账户没有半价优惠资格");
    const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
    const token = `${header}.${Buffer.from("{}").toString("base64url")}.sig`;
    const bad = await s.call("adminGptSetSession", { apiKey: OWNER_KEY, orderId: id, sessionJson: "{\"foo\":1}" });
    expect(bad.reason).toStartWith("bad_session");
    const set = await s.call("adminGptSetSession", { apiKey: OWNER_KEY, orderId: id, sessionJson: JSON.stringify({ accessToken: token, user: { id: "u2", email: "other@example.com" }, expires: new Date(Date.now() + 86400_000).toISOString() }) });
    expect(set).toEqual({ ok: true, reason: "ok", account: "ot***@example.com" });
    expect(row(id)).toMatchObject({ state: "queued", attempt: 2 });
    await tick();
    expect(row(id).state).toBe("submitted");
    expect(creates().at(-1)!.body.session_json ?? creates().at(-1)!.body.session).toBeTruthy();
    const after = (await s.call("adminGptAutoOverview", { apiKey: OWNER_KEY })).orders.find((o: any) => o.orderId === id);
    expect(after.account).toBe("ot***@example.com");
    expect(JSON.stringify(after)).not.toContain(token);
  });
});

describe("商户余额关卡算上卡里的钱（2026-10-30）", () => {
  test("卡里的钱够这一单时，账户只要留余量；不再显示「商户余额不够」", async () => {
    up.available = "3.00";
    addCard(81, "40.00");
    const id = await paidOrder();
    expect(paused()).toBeNull();
    expect(row(id).state).toBe("submitted");
    expect(paths().filter((p) => p === "rechargeCard")).toEqual([]);
  });

  test("卡里不够、账户也补不上差额时才暂停", async () => {
    up.available = "1.50";
    addCard(82, "2.00");
    const id = await paidOrder();
    expect(paused()).toBe("merchant_balance");
    expect(row(id).queue_reason).toBe("商户余额不够，等待补款");
  });
});

describe("巡检不自动重提 GPT 自动代充单（审计 A，2026-10-31）", () => {
  test("a session-invalid order stays waiting for the customer / owner across two patrol runs; one customer email", async () => {
    addCard(51);
    up.create.push(() => json({ code: 59004, msg: "invalid session", data: null }));
    const id = await paidOrder();
    expect(row(id).state).toBe("session");
    expect(step(id).status).toBe("待人工");
    const mails = () => (s.db.query("SELECT COUNT(*) n FROM email_logs WHERE template_key = 'gpt_session_invalid' AND order_ref = ?").get(id) as any).n as number;
    expect(mails()).toBe(1);
    for (let i = 0; i < 2; i++) {
      // as if 2 h had passed since the last automatic retry
      s.db.exec("DELETE FROM job_state WHERE key = 'superwatchdog_retried'");
      expect((await s.call("adminRunWatchdog", { apiKey: OWNER_KEY })).ok).toBe(true);
    }
    expect(row(id).state).toBe("session");
    expect(step(id).status).toBe("待人工");
    expect(creates().length).toBe(1); // never submitted again by the patrol
    expect(mails()).toBeLessThanOrEqual(1);
    // still on the dashboard for a person
    expect((s.db.query("SELECT COUNT(*) n FROM anomalies WHERE kind = 'patrol_fulfillment_failed' AND order_id = ?").get(id) as any).n).toBe(1);
    expect((s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'superwatchdog.auto_retry' AND target = ?").get(id) as any)?.n ?? 0).toBe(0);
  });
});

describe("取消自动代充会开一条待退款（审计 C，2026-10-31）", () => {
  test("cancel: a 待处理 refund for the paid amount and an owner to-do; no money moves; a second cancel does not add another", async () => {
    addCard(52);
    up.create.push(() => json({ code: 59004, msg: "invalid session", data: null }));
    const id = await paidOrder();
    expect(row(id).state).toBe("session");
    const moneyBefore = calls.filter((c) => MONEY.includes(c.path)).length;
    const r = await s.call("adminGptAutoCancel", { apiKey: OWNER_KEY, orderId: id });
    expect(r.ok).toBe(true);
    expect(r.refundId).toStartWith("RF-");
    const refunds = s.db.query("SELECT * FROM refund_records WHERE order_id = ?").all(id) as any[];
    expect(refunds.length).toBe(1);
    expect(refunds[0].status).toBe("待处理");
    expect(Number(refunds[0].amount_yuan)).toBe(Number(order(id).payable_yuan));
    expect(order(id).status).toBe("已支付"); // nothing refunded by itself: the owner pays back and marks 已到账
    expect((s.db.query("SELECT COUNT(*) n FROM anomalies WHERE kind = 'gpt_cancel_refund' AND order_id = ?").get(id) as any).n).toBe(1);
    expect(calls.filter((c) => MONEY.includes(c.path)).length).toBe(moneyBefore);
    expect((await s.call("adminGptAutoCancel", { apiKey: OWNER_KEY, orderId: id })).ok).toBe(false); // already cancelled
    expect((s.db.query("SELECT COUNT(*) n FROM refund_records WHERE order_id = ?").get(id) as any).n).toBe(1);
  });
});
