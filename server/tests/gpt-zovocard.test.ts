// GPT 自动代充 · ZovoCard in a 单店版 shop: connect, bind a product, pay, and what happens on every kind of answer. A fake ZovoCard answers
// (fake-zovocard.ts); nothing here talks to the real one (the server's own way out is a closed port).
// The rules this file holds the engine to: one order is one number there and is sent once; no clear answer = a person, never a second try;
// nothing is bought above ZovoCard's own price range or for an account that already pays; the session and full card numbers are stored nowhere.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";
import { fakeZovoCard, no, ok, PLANS } from "./fake-zovocard";

const KEY = "sk_demo-test-key";
const SESSION = "the-customers-chatgpt-session";
const fake = fakeZovoCard();
const { up, calls } = fake;
let s: TestServer;
let specId = 0, brandId = 0, payId = 0;

const call = (action: string, args: Record<string, unknown> = {}) => s.call(action, { apiKey: OWNER_KEY, ...args });
const one = (sql: string, ...args: (string | number)[]) => s.db.query(sql).get(...args) as any;
const setting = (k: string, v: string) => s.db.query("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(k, v);
const card = (id: number, more: Partial<(typeof up.cards)[number]> = {}) => up.cards.push({ id, number: `411111111111${String(id).padStart(4, "0")}`, amount: "20.00", status: "ACTIVE", remaining: 5, ...more });

async function product(name: string): Promise<number> {
  const manual = (await call("adminListFulfillmentMethods")).methods[0].id;
  const r = await call("adminSaveSpec", { spec: { brandId, name, priceYuan: 150, inventoryMode: "unlimited", isSellable: 1 }, fulfillment: [], payments: [], paymentMethodIds: [payId], fulfillmentMethodIds: [manual], automationFlowIds: [] });
  expect(r.ok).toBe(true);
  return r.specId;
}

beforeAll(async () => {
  // HTTPS_PROXY: every https call of this server ends at a closed port, so connecting (which tests the real address first) stays on this machine
  s = await startServer({
    SA_HOSTED_SHOP: "1", SA_SELF_HOSTED: "1", SA_SHOP_ID: "self", PAY_RETURN_BASE: "https://shop.example", SA_UPSTREAM_ALLOW_LOCAL: "1", SA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    ZOVOCARD_TIMEOUT_MS: "5000", ZOVOCARD_SUBMIT_TIMEOUT_MS: "1200", HTTPS_PROXY: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9",
  });
  const cat = (await call("adminListCategories")).categories[0];
  brandId = (await call("adminUpsertBrand", { name: "ChatGPT", categoryId: cat.id })).brandId;
  const pay = (await call("adminListPaymentMethods")).methods;
  payId = (pay.find((m: any) => m.isActive === 1) ?? pay[0]).id;
  s.db.query("UPDATE payment_methods SET is_active = 1 WHERE id = ?").run(payId);
}, 60_000);
afterAll(async () => { await s?.stop(); fake.stop(); });

const place = (spec = specId) => {
  const f = one("SELECT fulfillment_method_id f FROM spec_fulfillment_methods WHERE spec_id = ?", spec).f;
  const email = uniqueEmail();
  return s.call("createOrder", { specId: spec, fulfillmentOptionId: f, paymentOptionId: payId, email, emailConfirm: email, lookupPassword: "lookup-1234", mustReadAck: true, fields: { session_json: JSON.stringify({ accessToken: "a.b.c", sessionToken: SESSION, user: { email: "chatgpt.buyer@example.com" } }) } });
};
const pay = async (id: string) => { expect((await call("confirmPaid", { orderId: id, source: "admin" })).ok).toBe(true); return id; };
async function paid(spec = specId): Promise<string> {
  const r = await place(spec);
  expect([r.ok, r.reason]).toEqual([true, "created"]);
  return pay(r.order.id);
}
const step = (id: string) => one("SELECT id, status, external_id, last_error, instance_key FROM fulfillment_steps WHERE order_id = ?", id);
const row = (id: string) => one("SELECT * FROM gpt_auto_orders WHERE order_id = ?", id);
const order = (id: string) => one("SELECT * FROM orders WHERE id = ?", id);
const sent = () => calls.filter((c) => c.method === "POST" && c.path === "/gpt-direct/orders");
const tick = () => call("adminGptAutoTick");
const poll = () => call("adminPollFulfillment");
const paused = () => JSON.parse(one("SELECT value v FROM job_state WHERE key = 'gpt_auto_paused:zovocard'")?.v ?? "{}").reason ?? null;
const ago = (id: string, minutes: number, col = "submitted_at") => s.db.query(`UPDATE gpt_auto_orders SET ${col} = ?, updated_at = ? WHERE order_id = ?`).run(Date.now() - minutes * 60_000, Date.now() - minutes * 60_000, id);
const count = (sql: string, ...args: (string | number)[]) => one(`SELECT COUNT(*) n FROM ${sql}`, ...args).n as number;
const there = (id: string) => up.orders.find((o) => o.client_request_id === id)!;
const onSale = async (spec = specId) => { for (const b of (await s.call("getStorefront", {})).brands) for (const x of b.specs) if (x.id === spec) return x.saleNotice as string; return null; };
const ask = (id: string) => call("adminQueryOriginal", { stepId: step(id).id, reason: "核对", secondConfirm: true });

beforeEach(() => {
  fake.reset();
  if (!specId) return;
  for (const t of ["gpt_auto_orders", "alert_throttle", "anomalies"]) s.db.exec(`DELETE FROM ${t}`);
  s.db.exec("DELETE FROM job_state WHERE key LIKE 'gpt_%'");
  s.db.exec("UPDATE fulfillment_steps SET status = 'failed' WHERE status IN ('处理中', '排队', '待人工', '结果未知')");
  s.db.exec("UPDATE orders SET paid_at = 0 WHERE paid_at IS NOT NULL");
  for (const [k, v] of [["gpt_auto_enabled", "1"], ["gpt_daily_cap", "0"], ["gpt_max_cards_per_order", "2"], ["gpt_max_inflight", "5"]] as const) setting(k, v);
  card(7);
});

describe("第 1、2 步：接 ZovoCard、给商品选套餐", () => {
  test("the key is sealed, never shown again; without a way out the test says so; the App ID instead of the Secret is explained", async () => {
    expect((await call("adminGptAutoConnect", { platform: "zovocard" })).reason).toBe("missing: 请把 App Secret（sk_ 开头）贴上");
    const wrong = await call("adminGptAutoConnect", { platform: "zovocard", key: "ak_demo-test-key" });
    expect(wrong).toMatchObject({ ok: true, instanceKey: "gpt-zovocard", test: { ok: false } });
    expect(wrong.reason).toContain("贴的是 App ID");
    const r = await call("adminGptAutoConnect", { platform: "zovocard", key: KEY });
    expect(r.ok).toBe(true);
    expect(r.reason).toBe("saved_test_failed: 钥匙已保存，但测试没通过：连不上 ZovoCard（ECONNREFUSED），过一会儿再试");
    expect(calls).toEqual([]);
    const inst = one("SELECT * FROM api_instances WHERE key = 'gpt-zovocard'");
    expect(inst).toMatchObject({ type: "zovocard", enabled: 1, mode: "live", base_url: "https://zovocard.com/openapi/v1" });
    expect(inst.config_json).not.toContain(KEY);
    expect(JSON.stringify(await call("adminGptAutoOverview"))).not.toContain(KEY);
    s.db.query("UPDATE api_instances SET base_url = ? WHERE key = 'gpt-zovocard'").run(fake.url); // from here: the fake one
  });

  const test_ = () => call("adminGptAutoTest", { platform: "zovocard" });
  test("测试连接 only reads: the balance, the cards that work, the plans on sale", async () => {
    card(7); card(8, { status: "FROZEN" });
    const r = await test_();
    expect(r).toMatchObject({ ok: true, test: { ok: true, balanceUsd: "100.00", plans: [{ code: "zovo-go", name: "ChatGPT Go" }, { code: "zovo-plus", name: "ChatGPT Plus" }, { code: "zovo-pro_50x", name: "ChatGPT Pro 50x" }] } });
    expect(r.test.note).toBe("连上了：可用余额 $100.00，能用的卡 1 张，能开通 ChatGPT Go、ChatGPT Plus、ChatGPT Pro 50x");
    expect(calls.map((c) => `${c.method} ${c.path.split("?")[0]}`)).toEqual(["GET /balance", "POST /gpt-direct/preflight", "GET /gpt-direct/plans", "GET /cards"]);
    expect(calls.every((c) => c.key === KEY)).toBe(true);
    const p = (await call("adminGptAutoOverview")).platforms.find((x: any) => x.key === "zovocard");
    expect(p.connected).toMatchObject({ testOk: true, keySet: true, balanceUsd: "100.00" });
  });

  test("what is missing is said in the owner's words, and what to do", async () => {
    card(7);
    const say = async (path: string, answer: () => Response) => { up.next[path] = [answer]; const r = await test_(); expect(r.ok).toBe(false); return r.test.note as string; };
    expect(await say("GET /balance", () => no(401, "", "API Key 無效或已禁用"))).toContain("不认这把钥匙");
    expect(await say("GET /balance", () => no(403, "", "當前 IP 不在白名單內"))).toContain("「IP 白名单」填上这台服务器的公网 IP");
    expect(await say("GET /balance", () => new Response("<html>", { status: 403 }))).toContain("网站防护挡住了");
    // the usual thing on a new account: the key works, the 直充 permission is still missing
    const gate = await say("POST /gpt-direct/preflight", () => no(403, "GPT_DIRECT_ACCESS_DENIED", "無權限"));
    expect(gate).toStartWith("钥匙是对的。");
    expect(gate).toContain("在 ZovoCard 提交「工单」申请");
    expect(await say("POST /gpt-direct/preflight", () => no(403, "RECHARGE_REQUIRED", "x"))).toContain("还没有到账的充值");
    expect(await say("GET /gpt-direct/plans", () => ok({ registry: [], plans: {} }))).toContain("没有在卖的 ChatGPT 套餐");
    expect(await say("GET /cards", () => ok({ total: 0, list: [] }))).toContain("还没有能用的卡：先在 ZovoCard 开一张");
    up.balance = "0.00";
    expect((await test_()).test).toMatchObject({ ok: true, note: expect.stringContaining("余额是 0") });
    // a failed test keeps the plans, so products bound before stay as they are
    expect((await call("adminGptAutoOverview")).platforms.find((x: any) => x.key === "zovocard").connected.plans.length).toBe(3);
  });

  test("a product takes one of the plans on offer, asks for the session and shows the risk notice", async () => {
    specId = await product("ChatGPT Plus 一个月");
    const bind = (planCode: string) => call("adminGptAutoBindSpec", { specId, platform: "zovocard", planCode });
    expect((await bind("gpt-plus")).reason).toStartWith("bad_plan"); // OrbitCard's
    expect((await bind("zovo-pro_5x")).reason).toStartWith("not_offered");
    expect(await bind("zovo-plus")).toEqual({ ok: true, reason: "bound" });
    expect(one("SELECT upstream_code u, inventory_mode m, must_read_ack a, must_read r FROM specs WHERE id = ?", specId)).toMatchObject({ u: "zovo-plus", m: "unlimited", a: 1, r: expect.stringContaining("第三方渠道") });
    expect((await call("adminGptAutoOverview")).products.find((p: any) => p.specId === specId)).toMatchObject({ platform: "zovocard", planCode: "zovo-plus" });
  });
});

describe("办一单", () => {
  test("paid → sent once with the order's own number → done → delivered; the session, the address and the card number are stored nowhere", async () => {
    const id = await paid();
    expect(sent()).toEqual([{ method: "POST", path: "/gpt-direct/orders", key: KEY, idem: expect.stringMatching(/^[A-Za-z0-9._:-]{8,80}$/), body: { product: "gpt", plan: "plus", card_id: 7, credential: { mode: "session", session: expect.stringContaining(SESSION) }, client_request_id: id, preflight_token: expect.stringMatching(/^one-time-ticket-/), pricing_version: 2 } }]);
    expect(step(id)).toMatchObject({ status: "处理中", external_id: String(there(id).id), instance_key: "gpt-zovocard" });
    const shown = (await call("adminGptAutoOverview")).orders.find((o: any) => o.orderId === id);
    expect(shown).toMatchObject({ state: "submitted", cardLast4: "0007", account: "ch***@example.com" });

    there(id).status = "processing";
    await poll();
    expect(step(id).status).toBe("处理中");
    Object.assign(there(id), { status: "completed", renewal_status: "success", card_last_four: "0007", service_fee_status: "settled" });
    await poll();
    expect(order(id).status).toBe("已交付"); // (the sealed session goes with the clean-up task, like every order's)
    expect(order(id).delivery_credential).toContain("退出 ChatGPT 再重新登录");
    expect(row(id)).toMatchObject({ state: "success", subscription_cancelled: "true" });
    expect(count("anomalies")).toBe(0);
    await tick(); await poll();
    expect(sent().length).toBe(1);
    for (const { name } of s.db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) {
      const dump = JSON.stringify(s.db.query(`SELECT * FROM "${name}"`).all());
      for (const w of [KEY, SESSION, "chatgpt.buyer@", "411111", "one-time-ticket"]) expect([name, w, dump.includes(w)]).toEqual([name, w, false]);
    }
  });

  test("the renewal isn't off yet: asked for once more; still not → the owner is told", async () => {
    const id = await paid();
    Object.assign(there(id), { status: "completed", renewal_status: "pending" });
    await poll();
    expect(calls.filter((c) => c.path.endsWith("/cancel-renewal")).length).toBe(1);
    expect(row(id).subscription_cancelled).toBe("true");
    expect(count("anomalies WHERE kind = 'gpt_renewal_check'")).toBe(0);
    up.renewal = "warning";
    const b = await paid();
    Object.assign(there(b), { status: "completed", renewal_status: "pending" });
    await poll();
    expect(order(b).status).toBe("已交付"); // the plan is on the account either way
    expect(count("anomalies WHERE kind = 'gpt_renewal_check' AND order_id = ?", b)).toBe(1);
  });

  test("declined: ZovoCard's reason is shown, nothing is sent again by itself; 「重新办理」 goes with a new number", async () => {
    const id = await paid();
    Object.assign(there(id), { status: "declined", stage: "payment", message: "银行拒绝付款 buyer@example.com", events: [{ public_code: "card_declined", public_message: "x" }] });
    await poll(); await tick();
    expect(step(id)).toMatchObject({ status: "failed", last_error: "ZovoCard 没办成（付款被拒）：card_declined 银行拒绝付款 [邮箱]" });
    expect((await call("adminGptAutoOverview")).orders.find((o: any) => o.orderId === id).upstreamReason).toBe("card_declined 银行拒绝付款 [邮箱]");
    expect(sent().length).toBe(1);
    expect((await call("adminGptAutoRequeue", { orderId: id })).ok).toBe(true);
    await tick();
    expect(sent().map((c) => c.body.client_request_id)).toEqual([id, `${id}-r2`]);
    expect(sent()[1]!.idem).not.toBe(sent()[0]!.idem);
  });

  test("3 orders in a row not done within the hour: the line stops for the owner, and starts counting again after 「恢复」", async () => {
    for (let i = 0; i < 3; i++) {
      expect(paused()).toBeNull();
      const id = await paid();
      there(id).status = "failed_precharge";
      await poll();
    }
    expect(paused()).toBe("declines");
    expect(await onSale()).toBe("暂时补货中");
    await tick();
    expect(paused()).toBe("declines"); // not by itself
    expect((await call("adminGptAutoResume", { platform: "zovocard" })).ok).toBe(true);
    const id = await paid();
    there(id).status = "declined";
    await poll();
    expect(paused()).toBeNull();
  });

  test("an order with a good one in between doesn't stop the line", async () => {
    for (const status of ["declined", "declined", "completed", "declined", "declined"]) { const id = await paid(); Object.assign(there(id), { status, renewal_status: "success" }); await poll(); }
    expect(paused()).toBeNull();
  });
});

describe("没有明确结果的单", () => {
  const lost = (keep: boolean) => { up.next["POST /gpt-direct/orders"] = [async (b) => { if (keep) fake.accept(b); await Bun.sleep(1800); return ok({}); }]; };
  test("no answer and not in ZovoCard's list: a person looks; the tasks never send it again; it is found once it shows up there", async () => {
    lost(false);
    const id = await paid();
    expect(step(id).status).toBe("结果未知");
    expect(count("anomalies WHERE kind = 'gpt_submit_unknown' AND order_id = ?", id)).toBe(1);
    await tick(); await poll(); await tick();
    expect((await call("adminGptAutoRequeue", { orderId: id })).reason).toStartWith("not_retryable");
    expect((await call("adminGptAutoCancel", { orderId: id })).reason).toStartWith("not_cancellable");
    expect(sent().length).toBe(1);
    fake.accept(sent()[0]!.body); // it had arrived after all
    expect(await ask(id)).toMatchObject({ ok: true, queriedOutcome: "pending" });
    expect(step(id)).toMatchObject({ status: "处理中", external_id: String(there(id).id) });
    Object.assign(there(id), { status: "completed", renewal_status: "success" });
    await poll();
    expect(order(id).status).toBe("已交付");
    expect(sent().length).toBe(1);
  });

  test("no answer, but the list has it: it is simply on its way", async () => {
    lost(true);
    const id = await paid();
    expect(step(id)).toMatchObject({ status: "处理中", external_id: String(there(id).id) });
    expect(count("anomalies")).toBe(0);
    expect(sent().length).toBe(1);
  });

  test("a server error is no answer either", async () => {
    up.next["POST /gpt-direct/orders"] = [() => no(500, "internal_error", "x")];
    const id = await paid();
    expect(step(id).status).toBe("结果未知");
    expect(sent().length).toBe(1);
  });

  test("ten minutes later still not in the whole list, read with the same key: it never arrived, and the owner may send it again", async () => {
    up.next["POST /gpt-direct/orders"] = [() => no(502, "", "bad gateway")];
    const id = await paid();
    expect((await ask(id)).queriedOutcome).toBe("unknown"); // too early to say
    ago(id, 11);
    const other = one("SELECT config_json c FROM api_instances WHERE key = 'gpt-zovocard'").c as string;
    s.db.query("UPDATE api_instances SET config_json = ? WHERE key = 'gpt-zovocard'").run(JSON.stringify({ ...JSON.parse(other), api_key_enc: undefined, api_key: "sk_demo-test-other" }));
    expect((await ask(id)).queriedOutcome).toBe("unknown"); // another key sees another list
    s.db.query("UPDATE api_instances SET config_json = ? WHERE key = 'gpt-zovocard'").run(other);
    up.next["GET /gpt-direct/orders"] = [() => no(500, "internal_error", "x")];
    expect((await ask(id)).queriedOutcome).toBe("unknown"); // the list couldn't be read
    expect((await ask(id)).queriedOutcome).toBe("failed");
    expect(sent().length).toBe(1);
    expect((await call("adminGptAutoRequeue", { orderId: id })).ok).toBe(true);
    await tick();
    expect(sent().map((c) => c.body.client_request_id)).toEqual([id, `${id}-r2`]);
  });

  test("the server stopped in the middle of a submit: it counts as sent", async () => {
    up.next["POST /gpt-direct/preflight"] = [() => no(429, "GPT_PREFLIGHT_RATE_LIMITED", "x")];
    const id = await paid();
    expect(step(id).status).toBe("排队");
    s.db.query("UPDATE gpt_auto_orders SET state = 'submitting', client_order_no = ?, idem_key = 'k-a1' WHERE order_id = ?").run(id, id);
    ago(id, 11, "created_at");
    await tick();
    expect(step(id).status).toBe("结果未知");
    expect(sent()).toEqual([]);
  });

  test("an order that already has its number is looked for before it is sent again", async () => {
    up.next["POST /gpt-direct/orders"] = [() => no(400, "INSUFFICIENT_BALANCE", "餘額不足")];
    const id = await paid();
    expect(step(id).status).toBe("排队");
    fake.accept(sent()[0]!.body); // e.g. the first one went through and only the answer was wrong
    up.balance = "200.00";
    await tick();
    expect(step(id)).toMatchObject({ status: "处理中", external_id: String(there(id).id) });
    expect(sent().length).toBe(1);
  });

  test("ZovoCard doesn't know an order it had: not failed, a person looks", async () => {
    const id = await paid();
    up.orders.length = 0;
    await poll();
    expect(step(id).status).toBe("处理中"); // it may just be slow
    ago(id, 11);
    await poll();
    expect(step(id).status).toBe("结果未知");
    expect(sent().length).toBe(1);
  });
});

describe("停下来和自己恢复", () => {
  test("no money there: the line stops, later orders wait without a call, and go on by themselves with the same number", async () => {
    const [a, b] = [(await place()).order.id, (await place()).order.id];
    up.next["POST /gpt-direct/orders"] = [() => no(400, "INSUFFICIENT_BALANCE", "餘額不足")];
    await pay(a);
    expect([step(a).status, paused()]).toEqual(["排队", "merchant_balance"]);
    const before = calls.length;
    await pay(b);
    expect(step(b).status).toBe("排队");
    expect(calls.length).toBe(before);
    expect(await onSale()).toBe("暂时补货中");
    await tick(); // the balance is what it was
    expect([paused(), sent().length]).toEqual(["merchant_balance", 1]);
    up.balance = "150.00";
    card(8);
    await tick();
    expect(paused()).toBeNull();
    expect(sent().map((c) => c.body.client_request_id)).toEqual([a, a, b]);
    expect(sent()[1]!.idem).toBe(sent()[0]!.idem);
    expect([step(a).status, step(b).status, await onSale()]).toEqual(["处理中", "处理中", ""]);
  });

  test("the key or the permission: waits for the owner's 「恢复」", async () => {
    up.next["POST /gpt-direct/preflight"] = [() => no(403, "GPT_DIRECT_ACCESS_DENIED", "無權限")];
    const id = await paid();
    expect([step(id).status, paused(), sent().length]).toEqual(["排队", "auth", 0]);
    await tick();
    expect(paused()).toBe("auth");
    const p = (await call("adminGptAutoOverview")).pauses[0];
    expect(p).toMatchObject({ platform: "zovocard", name: "ZovoCard", label: "ZovoCard 没让办（钥匙、IP 白名单或 GPT 直充权限）" });
    expect(p.detail).toContain("工单");
    expect((await call("adminGptAutoResume", { platform: "zovocard" })).ok).toBe(true);
    await tick();
    expect(step(id).status).toBe("处理中");
  });

  test("no card that works: nothing is opened from here; goes on when the owner has opened one", async () => {
    up.cards = [];
    card(5, { status: "FROZEN" }); card(6, { remaining: 0 });
    const id = await paid();
    expect([step(id).status, paused(), sent().length]).toEqual(["排队", "no_card", 0]);
    await tick();
    expect(paused()).toBe("no_card");
    card(9);
    await tick();
    expect([paused(), sent()[0]!.body.card_id, step(id).status]).toEqual([null, 9, "处理中"]);
    expect(calls.filter((c) => c.method === "POST").every((c) => c.path.startsWith("/gpt-direct/"))).toBe(true);
  });

  test("ZovoCard takes no orders now: looked at again after half an hour", async () => {
    up.next["POST /gpt-direct/preflight"] = [() => no(503, "GPT_DIRECT_PAUSED", "維護中")];
    const id = await paid();
    expect([step(id).status, paused()]).toEqual(["排队", "orbit_paused"]);
    await tick();
    expect(paused()).toBe("orbit_paused");
    s.db.query("UPDATE job_state SET value = ? WHERE key = 'gpt_auto_paused:zovocard'").run(JSON.stringify({ reason: "orbit_paused", since: Date.now() - 31 * 60_000, detail: "" }));
    await tick();
    expect([paused(), step(id).status]).toEqual([null, "处理中"]);
  });

  test("can't be reached before the order is sent: it waits, nothing is stopped or marked unclear", async () => {
    up.next["GET /gpt-direct/plans"] = [() => no(500, "internal_error", "x")];
    const id = await paid();
    expect([step(id).status, paused(), sent().length]).toEqual(["排队", null, 0]);
    expect(row(id).queue_reason).toContain("暂时连不上 ZovoCard");
    await tick();
    expect(step(id).status).toBe("处理中");
  });

  test("the other platform isn't touched by ZovoCard's pause", async () => {
    s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('gpt-orbitcard', 'OrbitCard', 'orbitcard', 'live', 1, 'http://127.0.0.1:9', ?)")
      .run(JSON.stringify({ api_key: "k", api_secret: "s", gpt_test: { ok: true, at: 1, note: "", balanceUsd: "1.00", plans: [{ code: "gpt-plus", name: "ChatGPT Plus" }] } }));
    try {
      const orbit = await product("ChatGPT Plus（OrbitCard）");
      expect((await call("adminGptAutoBindSpec", { specId: orbit, platform: "orbitcard", planCode: "gpt-plus" })).ok).toBe(true);
      up.next["POST /gpt-direct/orders"] = [() => no(400, "INSUFFICIENT_BALANCE", "餘額不足")];
      await paid();
      expect([await onSale(), await onSale(orbit)]).toEqual(["暂时补货中", ""]);
      expect(count("job_state WHERE key = 'gpt_auto_paused'")).toBe(0);
    } finally { s.db.exec("DELETE FROM api_instances WHERE key = 'gpt-orbitcard'"); }
  });

  test("the master switch off: ZovoCard isn't called at all", async () => {
    setting("gpt_auto_enabled", "0");
    const id = await paid();
    await tick();
    expect([step(id).status, calls]).toEqual(["待人工", []]);
  });
});

describe("卡", () => {
  test("one card, one order at a time: the next waits until it is free", async () => {
    const a = await paid(), b = await paid();
    expect([step(a).status, step(b).status, row(b).queue_reason]).toEqual(["处理中", "排队", "卡都在用，等空出来再办"]);
    expect(paused()).toBeNull();
    Object.assign(there(a), { status: "completed", renewal_status: "success" });
    await poll(); await tick();
    expect(step(b).status).toBe("处理中");
  });

  test("the fullest card that still has uses goes first", async () => {
    card(8, { amount: "90.00", remaining: 0 }); card(9, { amount: "50.00", remaining: -1 }); card(10, { amount: "99.00", status: "CANCELLED" });
    await paid();
    expect(sent()[0]!.body.card_id).toBe(9);
  });

  test("a card can't pay: the next one, with the same number, so it can't become two orders", async () => {
    card(8, { amount: "10.00" });
    up.next["POST /gpt-direct/orders"] = [() => no(400, "CARD_NOT_PAYABLE", "卡不可用")];
    const id = await paid();
    expect(sent().map((c) => [c.body.card_id, c.body.client_request_id])).toEqual([[7, id], [8, id]]);
    expect(sent()[1]!.idem).toBe(sent()[0]!.idem);
    expect(step(id).status).toBe("处理中");
    expect((await call("adminGptAutoOverview")).orders[0].cardLast4).toBe("0008");
  });

  test("no more cards than allowed per order; then a person, who sees which card said what", async () => {
    card(8); card(9);
    up.next["POST /gpt-direct/orders"] = Array.from({ length: 5 }, () => () => no(400, "CARD_EXPIRED", "x"));
    const id = await paid();
    expect(sent().length).toBe(2);
    expect(step(id)).toMatchObject({ status: "待人工", last_error: expect.stringContaining("尾号 0007：CARD_EXPIRED") });
  });

  test("a card that is only busy: the order waits", async () => {
    up.next["POST /gpt-direct/orders"] = [() => no(400, "CARD_COOLING_DOWN", "x")];
    const id = await paid();
    expect([step(id).status, row(id).queue_reason]).toEqual(["排队", "卡都在用，等空出来再办"]);
    await tick();
    expect(step(id).status).toBe("处理中");
    expect(sent().map((c) => c.body.client_request_id)).toEqual([id, id]);
  });

  test("as many at once as the owner allows, no more", async () => {
    setting("gpt_max_inflight", "1");
    card(8);
    const a = await paid(), b = await paid();
    expect([step(a).status, row(b).queue_reason]).toEqual(["处理中", "处理中已满 1 单，排队"]);
  });
});

describe("不该买的不买", () => {
  const manual = async (word: string) => { const id = await paid(); expect(step(id)).toMatchObject({ status: "待人工", last_error: expect.stringContaining(word) }); expect(sent()).toEqual([]); return id; };
  test("an account that already pays", async () => { up.account.plan = "plus"; await manual("已经有会员"); });
  test("a price above ZovoCard's own range", async () => { up.quotes = { plus: { currency: "PHP", amountMinor: 110001, minorUnitExponent: 2 } }; await manual("PHP 1100.01"); });
  test("a price in another currency", async () => { up.quotes = { plus: { currency: "USD", amountMinor: 2000, minorUnitExponent: 2 } }; await manual("没有同币种的参考价"); });
  test("a plan that is no longer sold", async () => { up.plans = { ...PLANS, registry: PLANS.registry.filter((p) => p.key !== "plus") }; await manual("不卖这个套餐"); });
  test("a plan without an upper limit is held to a quarter above the usual price", async () => {
    up.plans = { ...PLANS, plans: { ...PLANS.plans, plus: { ...PLANS.plans.plus, maxAmountMinor: undefined } } };
    up.quotes = { plus: { currency: "PHP", amountMinor: 122769, minorUnitExponent: 2 } };
    await manual("超过它自己的参考价");
  });
  test("refused in ZovoCard's own words: shown cleaned, not sent again", async () => {
    up.next["POST /gpt-direct/orders"] = [() => no(400, "GPT_PLAN_ALREADY_ACTIVE", "已是會員")];
    const a = await paid();
    expect(step(a)).toMatchObject({ status: "待人工", last_error: expect.stringContaining("会员还没到期") });
    up.next["POST /gpt-direct/orders"] = [() => no(400, "GPT_DIRECT_ORDER_REJECTED", "风控拒绝 4111 1111 1111 1111")];
    const b = await paid();
    expect(step(b)).toMatchObject({ status: "待人工", last_error: expect.stringContaining("GPT_DIRECT_ORDER_REJECTED：风控拒绝 [略]") });
    await tick(); await poll();
    expect(sent().length).toBe(2);
  });
  test("no quote yet: waits, and after half an hour a person", async () => {
    up.quoteError = "quote timeout";
    const id = await paid();
    expect([step(id).status, sent().length]).toEqual(["排队", 0]);
    s.db.query("UPDATE gpt_auto_orders SET queued_at = ? WHERE order_id = ?").run(Date.now() - 31 * 60_000, id);
    await tick();
    expect(step(id)).toMatchObject({ status: "待人工", last_error: expect.stringContaining("等了半小时") });
    expect(sent()).toEqual([]);
  });
  test("the price moved between the quote and the order: one new quote, then a person", async () => {
    up.next["POST /gpt-direct/orders"] = [() => no(400, "GPT_PRICE_UNCONFIRMED", "x")];
    const id = await paid();
    expect([step(id).status, sent().length]).toEqual(["处理中", 2]);
    expect(sent()[1]!.body.preflight_token).not.toBe(sent()[0]!.body.preflight_token);
    card(8);
    up.next["POST /gpt-direct/orders"] = Array.from({ length: 5 }, () => () => no(400, "GPT_PRICE_UNCONFIRMED", "x"));
    const b = await paid();
    expect([step(b).status, sent().length]).toEqual(["待人工", 4]);
  });
});

describe("顾客那边", () => {
  test("a dead session: the customer gets a mail and pastes a new one, which goes with a new number", async () => {
    up.next["POST /gpt-direct/preflight"] = [() => no(400, "GPT_SESSION_INVALID", "會話失效")];
    const id = await paid();
    expect([step(id).status, row(id).state, sent().length]).toEqual(["待人工", "session", 0]);
    expect(count("email_logs WHERE template_key = 'gpt_session_invalid' AND order_ref = ?", id)).toBe(1);
    const who = { orderId: id, email: order(id).email, lookupPassword: "lookup-1234" };
    const look = async () => (await s.call("lookupOrders", { email: who.email, lookupPassword: who.lookupPassword })).orders[0];
    expect((await look()).gptAction).toBe("session");
    expect((await s.call("customerGptResubmitSession", { ...who, sessionJson: JSON.stringify({ accessToken: "fresh.access.token" }) })).ok).toBe(true);
    expect(sent().map((c) => [c.body.client_request_id, c.body.credential])).toEqual([[`${id}-r2`, { mode: "access_token", accessToken: "fresh.access.token" }]]);
    expect((await s.call("customerGptCaptcha", who)).reason).toStartWith("not_waiting"); // ZovoCard has no captcha for the customer
  });

  test("what went wrong at ZovoCard is the owner's to read: the customer's page doesn't show it", async () => {
    up.next["POST /gpt-direct/orders"] = [() => no(400, "GPT_DIRECT_ORDER_REJECTED", "内部说明甲乙丙")];
    const id = await paid();
    expect(step(id).last_error).toContain("内部说明甲乙丙");
    const seen = JSON.stringify(await s.call("lookupOrders", { email: order(id).email, lookupPassword: "lookup-1234" }));
    for (const w of ["内部说明甲乙丙", "没有接这一单", "REJECTED"]) expect([w, seen.includes(w)]).toEqual([w, false]);
  });
});

describe("随时能换、能断开", () => {
  test("the product can go back to 人工办理 and the platform be removed, key and all; an order under way keeps it", async () => {
    const id = await paid();
    const off = () => call("adminGptAutoDisconnect", { platform: "zovocard" });
    expect((await off()).reason).toStartWith("in_use: 这些商品还在用它");
    expect(await call("adminGptAutoBindSpec", { specId, platform: "" })).toEqual({ ok: true, reason: "manual" });
    expect((await off()).reason).toStartWith("busy: 还有 1 单在 ZovoCard 办理中");
    Object.assign(there(id), { status: "completed", renewal_status: "success" });
    await poll(); // moved away, but the order it already has is still followed to its end
    expect(order(id).status).toBe("已交付");
    expect((await off()).ok).toBe(true);
    const inst = one("SELECT enabled e, config_json c FROM api_instances WHERE key = 'gpt-zovocard'");
    expect(inst.e).toBe(0);
    expect(inst.c).not.toContain("api_key");
    expect((await call("adminGptAutoOverview")).platforms.find((p: any) => p.key === "zovocard").connected).toBeNull();
    const n = calls.length;
    await tick();
    expect(calls.length).toBe(n);
  });
});
