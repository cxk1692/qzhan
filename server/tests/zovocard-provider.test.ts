// ZovoCard's calls (src/providers/zovocard.ts): what an answer means, which of its words may be shown, which plans are offered, and that a
// full card number, the customer's address and the session never leave that file.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { fakeZovoCard, no, ok, PLANS } from "./fake-zovocard";
import { classifyZovo, cleanText, zovo, zovoCredential, zovoPlans, ZOVOCARD_SUBMIT_TIMEOUT_MS, type ZovoErrorKind, type ZovoResult } from "../src/providers/zovocard";

const fake = fakeZovoCard();
const elsewhere: string[] = [];
const other = Bun.serve({ port: 0, fetch(req) { elsewhere.push(`${req.headers.get("x-api-key")}`); return ok({ spendable_balance: "9.00" }); } });
const saved = { a: process.env.ZOVOCARD_TIMEOUT_MS, b: process.env.ZOVOCARD_SUBMIT_TIMEOUT_MS };
afterAll(() => {
  fake.stop(); other.stop(true);
  for (const [k, v] of [["ZOVOCARD_TIMEOUT_MS", saved.a], ["ZOVOCARD_SUBMIT_TIMEOUT_MS", saved.b]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});
beforeEach(() => { fake.reset(); elsewhere.length = 0; delete process.env.ZOVOCARD_TIMEOUT_MS; delete process.env.ZOVOCARD_SUBMIT_TIMEOUT_MS; });
const c = { apiKey: "sk_demo-test-key", baseUrl: fake.url };
const order = { cardId: 7, plan: "plus", credential: { mode: "session" as const, session: "the-customers-session" }, preflightToken: "one-time-ticket", clientRequestId: "ORD-1", pricingVersion: 2, idem: "ORD-1:step:1-a1" };

describe("what an answer means", () => {
  const cases: [string, Partial<ZovoResult>, ZovoErrorKind][] = [
    ["ok", { ok: true, status: 200 }, "ok"],
    ["too many", { status: 429, errorCode: "GPT_PREFLIGHT_RATE_LIMITED" }, "rate"],
    ["nothing went out", { notSent: true }, "rate"],
    ["wrong key", { status: 401 }, "auth"],
    ["the key's IP list", { status: 403 }, "auth"],
    ["a sub-account", { status: 401, errorCode: "ACCOUNT_UNAVAILABLE" }, "auth"],
    ["no 直充 permission", { status: 403, errorCode: "GPT_DIRECT_ACCESS_DENIED" }, "access"],
    ["never topped up", { status: 403, errorCode: "RECHARGE_REQUIRED" }, "balance"],
    ["no money", { status: 400, errorCode: "INSUFFICIENT_BALANCE" }, "balance"],
    ["no money, the general spelling", { status: 400, errorCode: "insufficient_balance" }, "balance"],
    ["直充 paused", { status: 503, errorCode: "GPT_DIRECT_PAUSED" }, "paused"],
    ["GPT switched off", { status: 400, errorCode: "DIRECT_PRODUCT_DISABLED" }, "paused"],
    ["a dead session", { status: 400, errorCode: "GPT_SESSION_INVALID" }, "session"],
    ["already a member", { status: 400, errorCode: "GPT_PLAN_ALREADY_ACTIVE" }, "account"],
    ["the price moved", { status: 400, errorCode: "GPT_PRICE_UNCONFIRMED" }, "price"],
    ["a card", { status: 400, errorCode: "CARD_NOT_PAYABLE" }, "card"],
    ["no such order", { status: 404 }, "not_found"],
    ["any other clear no", { status: 400, errorCode: "GPT_DIRECT_ORDER_REJECTED" }, "refused"],
    // these may have reached the order book
    ["a timeout", { error: "network: timeout" }, "unknown"],
    ["a server error", { status: 500, errorCode: "internal_error" }, "unknown"],
    ["a gateway error", { status: 502 }, "unknown"],
    ["the same number is still being handled", { status: 409 }, "unknown"],
    ["a request timeout", { status: 408 }, "unknown"],
    ["a redirect", { status: 302 }, "unknown"],
    ["a 200 that can't be read", { status: 200 }, "unknown"],
  ];
  test.each(cases)("%s", (_name, r, kind) => expect(classifyZovo({ ok: false, ...r })).toBe(kind));

  test("read off the wire: an error with a 200, a 403 that isn't ZovoCard's, a page instead of an answer", async () => {
    expect((await zovo.getOrder(c, "404040")).kind).toBe("not_found"); // {code: 404} with HTTP 200
    fake.up.next["GET /balance"] = [
      () => new Response("<html>Just a moment...</html>", { status: 403, headers: { "content-type": "text/html" } }),
      () => no(403, "", "当前 IP 不在白名单内"),
      () => new Response("<html>ok</html>"),
      () => new Response("", { status: 302, headers: { location: `http://127.0.0.1:${other.port}/` } }),
    ];
    const kinds: string[] = [];
    for (let i = 0; i < 4; i++) kinds.push(classifyZovo((await zovo.balance(c)).r));
    expect(kinds).toEqual(["blocked", "auth", "unknown", "unknown"]);
    expect(elsewhere).toEqual([]); // the key never follows a redirect to another address
  });

  test("a submit without an answer is unclear, never a no", async () => {
    expect(ZOVOCARD_SUBMIT_TIMEOUT_MS).toBeGreaterThanOrEqual(90_000);
    process.env.ZOVOCARD_SUBMIT_TIMEOUT_MS = "200";
    fake.up.next["POST /gpt-direct/orders"] = [async () => { await Bun.sleep(600); return ok({}); }];
    const x = await zovo.createOrder(c, order);
    expect([x.kind, x.order, x.r.error]).toEqual(["unknown", null, "network: timeout"]);
    const gone = await zovo.createOrder({ ...c, baseUrl: "http://127.0.0.1:9/openapi/v1" }, order);
    expect([gone.kind, gone.order]).toEqual(["unknown", null]);
  });
});

describe("ZovoCard's words, fit to show", () => {
  test("no address, key, token, link or card number gets through; ordinary words do", () => {
    expect(cleanText("  卡片余额不足，\n 请先 充值 ")).toBe("卡片余额不足， 请先 充值");
    const hostile = [
      "账号 some.body+tag@example.com 不可用", "key sk_demo-test-key and ak_demo-test-key", "卡 4111 1111 1111 1111 被拒", "卡 4111-1111-1111-1111", "4111111111111111",
      `token ${"x".repeat(40)}`, "看 https://zovocard.example/redeem?ticket=1234", "短 sk_ab",
    ].map((x) => cleanText(x)).join(" | ");
    for (const w of ["some.body", "example.com", "sk_demo", "ak_demo", "test-key", "4111", "xxxxxxxxxx", "ticket=1234", "sk_ab"]) expect(hostile).not.toContain(w);
    expect(cleanText("长".repeat(500)).length).toBe(160);
    for (const v of [null, undefined, 5, {}, ["a"]]) expect(cleanText(v)).toBe("");
  });
  test("an error keeps the status and error_code; an error_code that isn't one is dropped", async () => {
    fake.up.next["GET /balance"] = [() => no(400, "INSUFFICIENT_BALANCE", "餘額不足 buyer@example.com"), () => Response.json({ code: 400, msg: "x", error_code: "sk_live-looking value" }, { status: 400 })];
    expect((await zovo.balance(c)).r).toMatchObject({ ok: false, status: 400, errorCode: "INSUFFICIENT_BALANCE", error: "http 400 INSUFFICIENT_BALANCE", detail: "餘額不足 [邮箱]" });
    expect((await zovo.balance(c)).r).toMatchObject({ error: "http 400", errorCode: undefined });
  });
});

describe("what is read", () => {
  test("the plans on sale: no 点数, no renewal, nothing switched off, no other product; the price range comes along", async () => {
    const { plans, version } = await zovo.plans(c);
    expect(version).toBe(2);
    expect(plans.map((p) => [p.key, p.name])).toEqual([["go", "ChatGPT Go"], ["plus", "ChatGPT Plus"], ["pro_50x", "ChatGPT Pro 50x"]]);
    expect(plans[1]).toEqual({ key: "plus", name: "ChatGPT Plus", currency: "PHP", expectedMinor: 98214, maxMinor: 110000 });
    expect(plans[2]!.maxMinor).toBeNull();
    expect(fake.calls[0]!.path).toBe("/gpt-direct/plans?product=gpt");
    // an older answer without `purchasable` still counts; an answer that isn't one has no plans
    expect(zovoPlans({ registry: [{ key: "plus", label: "Plus" }], plans: {} }).map((p) => p.key)).toEqual(["plus"]);
    for (const x of [null, [], "x", { registry: "x" }, { registry: [{ key: "../../orders" }, null, 4] }]) expect(zovoPlans(x)).toEqual([]);
    expect(zovoPlans({ ...PLANS, registry: [] })).toEqual([]);
  });

  test("the cards: only the last four digits leave, whatever the page count", async () => {
    fake.up.cards = Array.from({ length: 130 }, (_, i) => ({ id: i + 1, number: `411111111111${String(1000 + i)}`, amount: "12.50", status: i === 0 ? "FROZEN" : "active", remaining: 5 }));
    const { r, cards } = await zovo.cards(c);
    expect(r.ok).toBe(true);
    expect(cards.length).toBe(130);
    expect(cards[1]).toEqual({ id: 2, last4: "1001", status: "ACTIVE", availableMicros: 12_500_000 });
    expect(JSON.stringify({ r, cards })).not.toContain("411111");
  });

  test("the pre-check: the account's plan and the quote; the raw answer isn't handed on", async () => {
    const p = await zovo.preflight(c, order.credential);
    expect([p.currentPlan, p.email, p.quoteError]).toEqual(["free", "chatgpt.buyer@example.com", ""]);
    expect(p.quote("plus")).toEqual({ currency: "PHP", amountMinor: 98214, exponent: 2 });
    expect(p.quote("go")).toBeNull();
    expect(p.r.data).toBeUndefined();
    expect(fake.calls[0]!.body).toEqual({ product: "gpt", credential: { mode: "session", session: "the-customers-session" } });
  });

  test("the credential: the whole session when it has a sessionToken, else the access token, else none", () => {
    expect(zovoCredential({ sessionToken: "s", accessToken: "a" })).toEqual({ mode: "session", session: '{"sessionToken":"s","accessToken":"a"}' });
    expect(zovoCredential({ accessToken: " a " })).toEqual({ mode: "access_token", accessToken: "a" });
    for (const x of [{}, { accessToken: "" }, { accessToken: 5 }, { sessionToken: " " }]) expect(zovoCredential(x)).toBeNull();
  });
});

describe("the order", () => {
  test("sent once with both numbers and the product spelled out; a 202 is an order taken", async () => {
    const x = await zovo.createOrder(c, order);
    expect(x).toMatchObject({ kind: "ok", order: { id: "981", status: "queued", plan: "plus", clientRequestId: "ORD-1" } });
    expect(x.r.data).toBeUndefined();
    expect(fake.calls).toEqual([{ method: "POST", path: "/gpt-direct/orders", key: "sk_demo-test-key", idem: "ORD-1:step:1-a1", body: { product: "gpt", plan: "plus", card_id: 7, credential: order.credential, client_request_id: "ORD-1", preflight_token: "one-time-ticket", pricing_version: 2 } }]);
    // the same number again is the same order there
    expect((await zovo.createOrder(c, order)).order!.id).toBe("981");
    expect(fake.up.orders.length).toBe(1);
  });

  test("found by our number, page after page; 'not there' only counts when the whole list was read", async () => {
    for (let i = 0; i < 250; i++) fake.accept({ plan: "plus", card_id: 7, client_request_id: `ORD-${i}` });
    expect((await zovo.findOrder(c, "ORD-0")).order).toMatchObject({ clientRequestId: "ORD-0" }); // the oldest, on the last page
    expect(fake.calls.map((x) => x.path)).toEqual([1, 2, 3].map((p) => `/gpt-direct/orders?page=${p}&page_size=100`));
    expect(await zovo.findOrder(c, "ORD-X")).toMatchObject({ order: null, complete: true });
    fake.up.next["GET /gpt-direct/orders"] = [() => ok({ total: 5000, list: fake.up.orders.slice(0, 100) }), () => no(500, "internal_error", "x")];
    expect(await zovo.findOrder(c, "ORD-X")).toMatchObject({ order: null, complete: false, r: { ok: false } });
    fake.up.next["GET /gpt-direct/orders"] = Array.from({ length: 10 }, () => () => ok({ total: 5000, list: fake.up.orders.slice(0, 100) }));
    expect(await zovo.findOrder(c, "ORD-X")).toMatchObject({ order: null, complete: false });
    // an order in the list that doesn't say its number could be ours: "not there" is no answer then
    fake.up.next["GET /gpt-direct/orders"] = [() => ok({ total: 2, list: [fake.up.orders[0], { id: 9001, plan: "plus", status: "completed" }] })];
    expect(await zovo.findOrder(c, "ORD-X")).toMatchObject({ order: null, complete: false, r: { ok: true } });
  });

  test("how it went: the status, the card's last four, ZovoCard's reason; nothing of the customer's", async () => {
    const o = fake.accept({ plan: "plus", card_id: 7, client_request_id: "ORD-1" });
    Object.assign(o, { status: "DECLINED", stage: "payment", message: "银行拒绝 buyer@example.com", card_last_four: "4111111111110007", account_email: "buyer@example.com", events: [{ public_code: "queued", public_message: "已进入队列" }, { public_code: "card_declined", public_message: "卡被拒" }, {}] });
    const x = await zovo.getOrder(c, "981".replace("981", String(o.id)));
    expect(x.order).toMatchObject({ status: "declined", stage: "payment", message: "银行拒绝 [邮箱]", last4: "0007", cardId: 7 });
    expect(x.event).toEqual({ code: "card_declined", message: "卡被拒" });
    expect(JSON.stringify(x)).not.toMatch(/buyer|411111/);
  });

  test("the renewal: asked for by the order's id; a no leaves it open", async () => {
    const o = fake.accept({ plan: "plus", card_id: 7, client_request_id: "ORD-1" });
    expect((await zovo.cancelRenewal(c, String(o.id))).renewalStatus).toBe(""); // 409: not completed yet
    o.status = "completed";
    expect((await zovo.cancelRenewal(c, String(o.id))).renewalStatus).toBe("success");
  });
});
