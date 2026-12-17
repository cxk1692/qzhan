// Pluggable fulfilment (2026-10-20): the customer's 办理方式 decides delivery;
// it binds an API instance (Orbitcard here) or a flow. GPT top-up is a normal
// spec: upstream code "gpt-plus", option bound to an Orbitcard instance.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const submits: { card: number; key: string; plan: string }[] = [];
let mode: "ok" | "hang" = "ok";
let upstreamDone: boolean | null = null;
const upstream = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    const ok = (data: unknown) => Response.json({ code: 0, data });
    // answers in the documented shapes (docs/plans/orbitcard/docs, 2026-10-28)
    if (path.endsWith("/getAccountBalance")) return ok({ available_balance: "500.00", frozen_balance: "0.00", total_balance: "500.00" });
    if (path.endsWith("/getSubscriptionPlans")) return ok({ enabled: true, plans: [{ type: "gpt-plus", name: "ChatGPT Plus", service_fee: "0.15" }] });
    if (path.endsWith("/getCardList")) return ok({ list: [{ card_id: 11, status: "ACTIVE", balance: "100.00" }, { card_id: 22, status: "ACTIVE", balance: "100.00" }], total: 2 });
    if (path.endsWith("/getSubscriptionPaymentRegions")) return ok({ plan_type: "gpt-plus", payment_regions: [{ code: "PH", default: true }] });
    if (path.endsWith("/getSubscription")) return ok({ status: upstreamDone ? "succeeded" : "processing", subscription_succeeded: upstreamDone, subscriptionCancelled: true });
    if (path.endsWith("/createSubscription")) {
      const b: any = await req.json();
      submits.push({ card: Number(b.card_id), key: req.headers.get("idempotency-key") ?? "", plan: String(b.plan_type) });
      if (mode === "hang") { await Bun.sleep(1500); return ok({ task_no: "late" }); }
      return ok({ task_no: `T-${submits.length}` });
    }
    return Response.json({ code: 404 }, { status: 404 });
  },
});

let s: TestServer;
let optionId = 0;
beforeAll(async () => {
  s = await startServer({ ORBITCARD_TIMEOUT_MS: "400", ORBITCARD_SUBSCRIBE_TIMEOUT_MS: "400" });
  s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('gpt_auto_enabled', '1')");
  s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('orbit-gpt', 'Orbitcard GPT', 'orbitcard', 'live', 1, ?, ?)")
    .run(`http://127.0.0.1:${upstream.port}`, JSON.stringify({ api_key: "k", api_secret: "s", card_ids: "11,22" }));
  // GPT Plus as a normal spec: upstream code + an option bound to the instance
  s.db.exec("UPDATE specs SET upstream_code = 'gpt-plus', inventory_mode = 'unlimited' WHERE id = 2");
  const lib = await s.call("adminSaveFulfillmentMethod", { apiKey: OWNER_KEY, method: { name: "GPT 会员代充", boundInstanceKey: "orbit-gpt" } });
  expect(lib.ok).toBe(true);
  // spec 2 lists library 办理方式: tick the new one for it
  optionId = lib.id;
  s.db.query("INSERT INTO spec_fulfillment_methods (spec_id, fulfillment_method_id, sort_order) VALUES (2, ?, 0)").run(optionId);
}, 30_000);
afterAll(async () => {
  await s?.stop();
  upstream.stop(true);
});

const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
const steps = (id: string) => s.db.query("SELECT status, external_id, instance_key, action_name FROM fulfillment_steps WHERE order_id = ? ORDER BY step_order").all(id) as any[];
const place = () =>
  s.call("createOrder", { specId: 2, fulfillmentOptionId: optionId, paymentOptionId: 1, email: uniqueEmail(), lookupPassword: "lookup-1234", fields: { session_json: JSON.stringify({ accessToken: "secret-token" }) } });

describe("GPT top-up as a normal product", () => {
  test("binding the instance brings the adapter's fields; the session is stored encrypted", async () => {
    const f = JSON.parse((s.db.query("SELECT required_fields_json f FROM fulfillment_methods WHERE id = ?").get(optionId) as any).f);
    expect(f).toEqual([expect.objectContaining({ key: "session_json", secret: true, required: true })]);
    const r = await place();
    expect(r.ok).toBe(true);
    const o = order(r.order.id);
    expect(o.fields_json).not.toContain("secret-token");
    expect(JSON.parse(o.fields_json).session_json).toBe("[已加密]");
    expect(o.secret_fields_enc).not.toBe("");
    expect(o.fulfillment_instance_key).toBe("orbit-gpt");
  });

  test("paying submits upstream once; polling delivers it", async () => {
    submits.length = 0;
    const r = await place();
    await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
    expect(submits).toEqual([{ card: 11, key: expect.stringContaining(r.order.id), plan: "gpt-plus" }]);
    expect(steps(r.order.id)).toEqual([expect.objectContaining({ status: "处理中", external_id: "T-1", action_name: "gpt_subscription" })]);
    expect(order(r.order.id).status).toBe("已支付");

    upstreamDone = null;
    await s.call("adminPollFulfillment", { apiKey: OWNER_KEY });
    expect(order(r.order.id).status).toBe("已支付"); // still processing upstream
    upstreamDone = true;
    const p = await s.call("adminPollFulfillment", { apiKey: OWNER_KEY });
    expect(p.done).toBe(1);
    expect(order(r.order.id).status).toBe("已交付");
    upstreamDone = null;
  });

  test("a timeout stops: unknown, no second card, a to-do for the admin", async () => {
    submits.length = 0;
    mode = "hang";
    const r = await place();
    await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
    expect(submits.map((x) => x.card)).toEqual([11]);
    expect(steps(r.order.id)[0].status).toBe("结果未知");
    expect((s.db.query("SELECT COUNT(*) n FROM anomalies WHERE kind = 'fulfillment_unknown' AND order_id = ?").get(r.order.id) as any).n).toBe(1);
    mode = "ok";
  });

  test("查询原单 asks the real upstream and settles an unclear step", async () => {
    const r = await place();
    await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
    const st = s.db.query("SELECT id FROM fulfillment_steps WHERE order_id = ?").get(r.order.id) as any;
    // as if the submit had timed out after the upstream accepted it
    s.db.query("UPDATE fulfillment_steps SET status = '结果未知' WHERE id = ?").run(st.id);
    s.db.query("INSERT INTO anomalies (id, order_id, kind, title, detail, pinned, escalated, timeout_flag, age_minutes, customer_nudged, instance_key, created_at, updated_at) VALUES ('A-Q', ?, 'fulfillment_unknown', 't', '', 1, 1, 0, 0, 0, 'orbit-gpt', 0, 0)").run(r.order.id);
    upstreamDone = true;
    const q = await s.call("adminQueryOriginal", { apiKey: OWNER_KEY, stepId: st.id, reason: "核对", secondConfirm: true });
    upstreamDone = null;
    expect(q).toMatchObject({ ok: true, queriedOutcome: "success", stepStatus: "success" });
    expect(order(r.order.id).status).toBe("已交付");
    expect((s.db.query("SELECT resolved_at r FROM anomalies WHERE id = 'A-Q'").get() as any).r).not.toBeNull();
  });

  test("the operator can reveal the fields (audited)", async () => {
    const r = await place();
    const v = await s.call("adminRevealOrderFields", { apiKey: OWNER_KEY, orderId: r.order.id, reason: "人工办理" });
    expect(JSON.parse(v.fields.session_json).accessToken).toBe("secret-token");
    expect((s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'order.secret_fields_viewed' AND target = ?").get(r.order.id) as any).n).toBe(1);
  });
});

describe("flows", () => {
  test("create, bind, refuse delete while used", async () => {
    const f = await s.call("adminUpsertFlow", { apiKey: OWNER_KEY, name: "GPT + 人工复核", steps: [{ instanceKey: "orbit-gpt", actionName: "gpt_subscription" }, { instanceKey: "manual-main", actionName: "manual" }] });
    expect(f.ok).toBe(true);
    const bad = await s.call("adminUpsertFlow", { apiKey: OWNER_KEY, name: "x", steps: [{ instanceKey: "orbit-gpt", actionName: "no_such_action" }] });
    expect(bad.ok).toBe(false);
    s.db.query("UPDATE fulfillment_methods SET flow_id = ? WHERE id = ?").run(f.id, optionId);
    const del = await s.call("adminDeleteFlow", { apiKey: OWNER_KEY, id: f.id });
    expect(del.ok).toBe(false);
    expect(del.reason).toStartWith("flow_in_use");
    // a new order follows the flow: two steps
    const r = await place();
    await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
    expect(steps(r.order.id).map((x) => `${x.instance_key}/${x.action_name}`)).toEqual(["orbit-gpt/gpt_subscription", "manual-main/manual"]);
    s.db.query("UPDATE fulfillment_methods SET flow_id = NULL WHERE id = ?").run(optionId);
    expect((await s.call("adminDeleteFlow", { apiKey: OWNER_KEY, id: f.id })).ok).toBe(true);
  });
});

describe("GPT plans become specs", () => {
  test("each priced plan becomes a sellable spec with risk notice, GPT commission and the Orbitcard option", async () => {
    s.db.exec(`INSERT OR REPLACE INTO settings (key, value) VALUES ('gpt_plan_prices', '{"gpt-plus":120,"gpt-pro-5x":680}')`);
    s.db.exec(`INSERT OR REPLACE INTO settings (key, value) VALUES ('gpt_plan_disabled', '[]')`);
    s.db.exec(`INSERT OR REPLACE INTO settings (key, value) VALUES ('gpt_auto_max_usd', '25')`);
    s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at) VALUES ('GA', '', '771', 'approved', ?)").run(Date.now());
    const ag = (s.db.query("SELECT id FROM agents WHERE ref_code = '771'").get() as any).id;
    s.db.query("INSERT INTO agent_gpt_prices (agent_id, plan_id, custom_price_yuan, updated_at) VALUES (?, 'gpt-plus', 135, ?)").run(ag, Date.now());
    // spec 2 already carries gpt-plus from the tests above: only gpt-pro-5x is new
    const r = await s.call("adminGptPlansToSpecs", { apiKey: OWNER_KEY });
    expect(r.created).toBe(1);
    const spec = s.db.query("SELECT * FROM specs WHERE upstream_code = 'gpt-pro-5x'").get() as any;
    expect(spec).toMatchObject({ price_yuan: 680, is_sellable: 1, must_read_ack: 1, commission_stream: "gpt_topup" });
    expect(spec.must_read).toContain("OpenAI");
    const opt = s.db.query("SELECT m.id, m.bound_instance_key k, m.required_fields_json f FROM spec_fulfillment_methods l JOIN fulfillment_methods m ON m.id = l.fulfillment_method_id WHERE l.spec_id = ?").get(spec.id) as any;
    expect(opt.k).toBe("orbit-gpt");
    expect(JSON.parse(opt.f)[0]).toMatchObject({ key: "session_json", secret: true, multiline: true });
    expect((s.db.query("SELECT config_json c FROM api_instances WHERE key = 'orbit-gpt'").get() as any).c).toContain('"max_usd"');
    // ordering needs the notice accepted
    const pay = (s.db.query("SELECT id FROM payment_options WHERE spec_id = ? LIMIT 1").get(spec.id) as any)?.id
      ?? (s.db.query("SELECT payment_method_id id FROM spec_payment_methods WHERE spec_id = ? LIMIT 1").get(spec.id) as any)?.id;
    expect(pay).toBeDefined();
    const base = { specId: spec.id, fulfillmentOptionId: opt.id, paymentOptionId: pay, email: uniqueEmail(), lookupPassword: "lookup-1234", fields: { session_json: "{\"a\":1}" } };
    expect((await s.call("createOrder", base)).reason).toStartWith("must_read_ack_required");
    expect((await s.call("createOrder", { ...base, mustReadAck: true })).ok).toBe(true);
  });
});
