// AI 托管第二步: what an AI may not do itself it asks for, and it happens only when the owner says yes. The owner reads what the
// server wrote from the shop's data; the AI can't approve; approving a refund needs what refunding by hand needs.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { AI_OPERATOR_ACTIONS } from "../src/ai_operator";
import { stepUpNeeded } from "../src/auth";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
let key = "";
let specId = 0;
async function ai(action: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ action, args }) });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
const owner = (action: string, args: Record<string, unknown> = {}) => s.call(action, { apiKey: OWNER_KEY, ...args });
const price = () => (s.db.query("SELECT price_yuan p FROM specs WHERE id = ?").get(specId) as { p: number }).p;
const order = (id: string) => s.db.query("SELECT status, payment_status ps FROM orders WHERE id = ?").get(id) as { status: string; ps: string };
async function placeOrder(): Promise<{ id: string; email: string }> {
  const opts = s.db.query("SELECT sf.fulfillment_method_id f, sp.payment_method_id p FROM spec_fulfillment_methods sf JOIN spec_payment_methods sp ON sp.spec_id = sf.spec_id JOIN payment_methods pm ON pm.id = sp.payment_method_id WHERE sf.spec_id = ? AND pm.method_key = 'alipay' LIMIT 1").get(specId) as { f: number; p: number };
  const email = uniqueEmail();
  const r = await s.call("createOrder", { specId, fulfillmentOptionId: opts.f, paymentOptionId: opts.p, email, emailConfirm: email, lookupPassword: "lookup-1234", paymentProof: `2026110722${Date.now()}${Math.floor(Math.random() * 1000)}`, fields: {} });
  expect(r.ok).toBe(true);
  return { id: r.order.id, email };
}

beforeAll(async () => {
  s = await startServer({});
  key = (await owner("adminCreateAiOperatorKey", { name: "Muse" })).plainKey;
  specId = (s.db.query("SELECT sf.spec_id id FROM spec_fulfillment_methods sf JOIN spec_payment_methods sp ON sp.spec_id = sf.spec_id JOIN payment_methods pm ON pm.id = sp.payment_method_id WHERE pm.method_key = 'alipay' LIMIT 1").get() as { id: number }).id;
  s.db.query("UPDATE specs SET price_yuan = 100, inventory_mode = 'unlimited' WHERE id = ?").run(specId);
}, 60_000);
afterAll(async () => { await s?.stop(); });

describe("asking", () => {
  let id = 0;
  test("a big price change is refused, and says it can be asked for; asking changes nothing", async () => {
    const got = await ai("adminGetSpec", { specId });
    const r = await ai("adminSaveSpec", { spec: { ...got.spec, priceYuan: 20, id: specId }, fulfillment: [], payments: [], paymentMethodIds: got.paymentMethodIds, fulfillmentMethodIds: got.fulfillmentMethodIds, automationFlowIds: [] });
    expect(r.reason).toContain("adminAiRequest");
    const a = await ai("adminAiRequest", { kind: "price", specId, priceYuan: 20, reason: "清库存" });
    expect(a).toMatchObject({ ok: true, reason: "pending" });
    expect(a.summary).toContain("¥100 改成 ¥20");
    id = a.requestId;
    expect(price()).toBe(100);
  });
  test("the summary comes from the shop's data, not from what the AI wrote; the AI's words stay its reason", async () => {
    const l = await owner("adminAiRequests");
    const r = l.pending.find((x: any) => x.id === id);
    expect(r).toMatchObject({ by: "Muse", kindLabel: "改价", reason: "清库存", status: "pending" });
    expect(r.summary).not.toContain("清库存");
  });
  test("asking twice is one request; nonsense is refused", async () => {
    expect((await ai("adminAiRequest", { kind: "price", specId, priceYuan: 30, reason: "再问一次" }))).toMatchObject({ ok: true, reason: "already_pending", requestId: id });
    expect((await ai("adminAiRequest", { kind: "price", specId: 999999, priceYuan: 30, reason: "没有这个" })).reason).toStartWith("not_found");
    expect((await ai("adminAiRequest", { kind: "refund", orderId: "SA-NOPE", reason: "没有这个" })).reason).toStartWith("not_found");
    expect((await ai("adminAiRequest", { kind: "coupon", coupon: { code: " ", couponType: "full_free" }, reason: "没券码" })).reason).toStartWith("coupon_code_required");
    expect((await ai("adminAiRequest", { kind: "coupon", coupon: { code: "X1", couponType: "whatever" }, reason: "瞎写" })).reason).toStartWith("coupon_type_invalid");
  });
  test("the owner sees it on the home page; the AI sees it in its to-do", async () => {
    expect((await owner("adminBrief")).todos.find((t: any) => t.key === "ai_requests").text).toContain("AI 的申请等你点头");
    expect((await ai("adminAiTodo")).requests.pending.map((r: any) => r.id)).toContain(id);
  });
  test("the AI can't approve its own request, by any name", async () => {
    expect(AI_OPERATOR_ACTIONS.has("adminAiRequestDecide")).toBe(false);
    const r = await ai("adminAiRequestDecide", { id, approve: true });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("ai_operator_forbidden");
    expect(price()).toBe(100);
  });
  test("saying yes needs the authenticator code, like refunding by hand; saying no doesn't", () => {
    expect(stepUpNeeded("adminAiRequestDecide", { approve: true })).toBe(true);
    expect(stepUpNeeded("adminAiRequestDecide", { approve: false })).toBe(false);
    expect(stepUpNeeded("refundOrder", {})).toBe(true);
  });
  test("no: nothing happens, and the AI can read that", async () => {
    expect(await owner("adminAiRequestDecide", { id, approve: false, note: "不降" })).toMatchObject({ ok: true, status: "rejected" });
    expect(price()).toBe(100);
    expect((await ai("adminAiTodo")).requests.recent[0]).toMatchObject({ id, status: "rejected", result: "不降" });
    expect((await owner("adminBrief")).todos.find((t: any) => t.key === "ai_requests")).toBeUndefined();
    expect((await owner("adminAiRequestDecide", { id, approve: true })).reason).toStartWith("not_pending");
    expect(price()).toBe(100);
  });
});

describe("yes", () => {
  test("price: it happens, once", async () => {
    const { requestId } = await ai("adminAiRequest", { kind: "price", specId, priceYuan: 20, reason: "清库存" });
    expect(await owner("adminAiRequestDecide", { id: requestId, approve: true })).toMatchObject({ ok: true, status: "done" });
    expect(price()).toBe(20);
    expect((await owner("adminAiRequestDecide", { id: requestId, approve: true })).reason).toStartWith("not_pending");
    s.db.query("UPDATE specs SET price_yuan = 100 WHERE id = ?").run(specId);
  });
  test("price: if it moved since the AI asked, the request is void", async () => {
    const { requestId } = await ai("adminAiRequest", { kind: "price", specId, priceYuan: 20, reason: "清库存" });
    s.db.query("UPDATE specs SET price_yuan = 80 WHERE id = ?").run(specId);
    const r = await owner("adminAiRequestDecide", { id: requestId, approve: true });
    expect(r).toMatchObject({ ok: false, status: "failed" });
    expect(price()).toBe(80);
    expect((await owner("adminAiRequests")).recent.find((x: any) => x.id === requestId).result).toContain("价格已经变了");
    s.db.query("UPDATE specs SET price_yuan = 100 WHERE id = ?").run(specId);
  });
  test("coupon: a free-order coupon the AI can't make itself, made on the owner's yes", async () => {
    expect((await ai("adminUpsertCoupon", { code: "FREE1", couponType: "full_free", maxUses: 1 })).ok).toBe(false);
    const a = await ai("adminAiRequest", { kind: "coupon", coupon: { code: "FREE1", couponType: "full_free", maxUses: 1 }, reason: "补偿顾客" });
    expect(a.summary).toBe("建优惠券 FREE1：免单，限 1 张");
    expect((await owner("adminAiRequestDecide", { id: a.requestId, approve: true })).status).toBe("done");
    expect(s.db.query("SELECT coupon_type t, max_uses m FROM coupons WHERE code = 'FREE1'").get()).toEqual({ t: "full_free", m: 1 });
  });
  test("confirm a payment: the order goes through as if the owner clicked 确认到账", async () => {
    const o = await placeOrder();
    const a = await ai("adminAiRequest", { kind: "confirm_paid", orderId: o.id, reason: "链上看到了" });
    expect(a.summary).toContain(o.id);
    expect(order(o.id).status).toBe("已提交");
    expect(await owner("adminAiRequestDecide", { id: a.requestId, approve: true })).toMatchObject({ ok: true, status: "done" });
    expect(["已支付", "已交付"]).toContain(order(o.id).status);
    // an order that isn't waiting can't be asked about
    expect((await ai("adminAiRequest", { kind: "confirm_paid", orderId: o.id, reason: "再确认" })).reason).toStartWith("illegal_from_");
  });
  test("refund: the whole order, through the one refund pipeline", async () => {
    const o = await placeOrder();
    expect((await ai("adminAiRequest", { kind: "refund", orderId: o.id, reason: "顾客要退" })).reason).toStartWith("not_paid"); // not paid yet
    await owner("confirmPaid", { orderId: o.id, source: "admin" });
    const a = await ai("adminAiRequest", { kind: "refund", orderId: o.id, reason: "顾客要退" });
    expect(a.ok).toBe(true);
    expect(JSON.stringify(a)).not.toContain(o.email); // the summary has no customer details
    expect(await owner("adminAiRequestDecide", { id: a.requestId, approve: true })).toMatchObject({ ok: true, status: "done" });
    expect(order(o.id).status).toBe("已退款");
    expect((s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'ai_request.approved'").get() as { n: number }).n).toBeGreaterThanOrEqual(1);
  });
  test("what the action refuses is told back, and the request is marked failed", async () => {
    const o = await placeOrder();
    const a = await ai("adminAiRequest", { kind: "confirm_paid", orderId: o.id, reason: "到账了" });
    s.db.query("UPDATE orders SET status = '已取消' WHERE id = ?").run(o.id);
    expect(await owner("adminAiRequestDecide", { id: a.requestId, approve: true })).toMatchObject({ ok: false, status: "failed" });
  });
});

describe("limits", () => {
  test("a request not answered in 7 days lapses and can't be approved", async () => {
    const { requestId } = await ai("adminAiRequest", { kind: "price", specId, priceYuan: 50, reason: "晚点" });
    s.db.query("UPDATE ai_requests SET created_at = ? WHERE id = ?").run(Date.now() - 8 * 86_400_000, requestId);
    expect((await owner("adminAiRequestDecide", { id: requestId, approve: true })).reason).toStartWith("not_pending");
    expect((await owner("adminAiRequests")).recent.find((x: any) => x.id === requestId).status).toBe("expired");
    expect(price()).toBe(100);
  });
  test("at most 20 waiting: an AI can't bury the owner", async () => {
    for (let i = 0; i < 20; i++) expect((await ai("adminAiRequest", { kind: "coupon", coupon: { code: `Q${i}`, couponType: "full_free", maxUses: 1 }, reason: "第几张" })).ok).toBe(true);
    expect((await ai("adminAiRequest", { kind: "coupon", coupon: { code: "Q99", couponType: "full_free", maxUses: 1 }, reason: "再来" })).reason).toStartWith("too_many_pending");
  });
  test("the manual tells the AI how to ask", async () => {
    const m = await ai("adminAiManual");
    expect(m.sections.find((x: any) => x.title === "要店主点头的事").body).toContain("adminAiRequest");
    expect(m.tools.flatMap((g: any) => g.actions).find((a: any) => a.action === "adminAiRequest").args.properties.kind).toBeDefined();
  });
});
