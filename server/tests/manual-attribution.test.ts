// 补归属: a paid order that reached no agent (the customer's
// browser sent no agent code) is credited to an agent by the owner. Commission
// must come out exactly as for an order attributed at checkout.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";
import { totpCode } from "../src/totp";

let s: TestServer;
const PARENT_KEY = "manual-parent-secret-01";
let parentId = 0;
let child = { refCode: "", childId: 0 };
let pendingRef = "";

beforeAll(async () => {
  s = await startServer();
  // codes in stock, so a paid order is delivered at once
  s.db.exec("UPDATE specs SET inventory_mode = 'pool', max_per_order = 10 WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.exec("DELETE FROM voucher_pools");
  for (let i = 0; i < 60; i++) s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, ?, ?, 'available', ?)").run(`plain:MA-${i}`, `MA-${i}`, Date.now());
  parentId = Number(
    s.db.query("INSERT INTO agents (name, contact, ref_code, status, secret_hash, goods_rate_pct, created_at) VALUES ('补归属一级', '', '731', 'approved', ?, '8', ?)")
      .run(await Bun.password.hash(PARENT_KEY), Date.now()).lastInsertRowid,
  );
  s.db.query("INSERT INTO agents (name, contact, ref_code, status, secret_hash, created_at) VALUES ('待审合作伙伴', '', '732', 'pending', 'x', ?)").run(Date.now());
  pendingRef = "732";
  // a child agent (5% of the parent's 8%), so the parent's cut is checked too
  const c = await s.call("agentCreateChild", { secretKey: PARENT_KEY, name: "补归属二级", email: "manual-child@example.com" });
  expect(c.ok).toBe(true);
  child = { refCode: c.refCode, childId: c.childId };
  expect((await s.call("agentSetChildShare", { secretKey: PARENT_KEY, childId: child.childId, sharePct: 5 })).ok).toBe(true);
}, 60_000);
afterAll(async () => {
  await s?.stop();
});

const comms = (orderId: string) =>
  s.db.query("SELECT agent_id, agent_ref, stream, source_kind, base_cny, rate_pct, commission_cny, status FROM agent_commissions WHERE source_id = ? ORDER BY agent_id").all(orderId) as any[];
const orderRow = (id: string) => s.db.query("SELECT agent_id, agent_ref, attribution_source, status FROM orders WHERE id = ?").get(id) as any;
const counts = () => ({
  comms: (s.db.query("SELECT COUNT(*) n FROM agent_commissions").get() as any).n,
  audit: (s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'order.agent_assigned_manually'").get() as any).n,
  attributed: (s.db.query("SELECT COUNT(*) n FROM orders WHERE agent_id IS NOT NULL").get() as any).n,
});

async function paidOrder(agentRef?: string): Promise<string> {
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", ...(agentRef ? { agentRef } : {}) });
  expect(r.ok).toBe(true);
  const p = await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
  expect(p.ok).toBe(true);
  return r.order.id as string;
}
const assign = (args: Record<string, unknown>) => s.call("adminAssignOrderAgent", { apiKey: OWNER_KEY, reason: "顾客换了浏览器下单", ...args });
// what is compared between a manually attributed order and a reference one
const shape = (rows: any[]) => rows.map(({ agent_id, agent_ref, stream, source_kind, base_cny, rate_pct, commission_cny, status }) => ({ agent_id, agent_ref, stream, source_kind, base_cny, rate_pct, commission_cny, status }));

describe("补归属", () => {
  let target = "";

  test("a delivered order without a partner: preview, then assign; commission equals an order attributed at checkout", async () => {
    const reference = await paidOrder(child.refCode);
    expect(orderRow(reference).status).toBe("已交付");
    target = await paidOrder();
    expect(orderRow(target)).toEqual({ agent_id: null, agent_ref: null, attribution_source: "", status: "已交付" });
    expect(comms(target)).toEqual([]);

    // dryRun writes nothing and shows what it will get
    const before = counts();
    const preview = await assign({ orderId: target, agentRef: child.refCode, dryRun: true });
    expect(preview.ok).toBe(true);
    expect(preview.dryRun).toBe(true);
    expect(preview.agent).toMatchObject({ id: child.childId, refCode: child.refCode, name: "补归属二级", linkEnabled: true });
    expect(preview.items).toEqual([{ orderId: target, specName: expect.any(String), status: "已交付", payableYuan: expect.any(Number), commissionCny: comms(reference).find((c) => c.agent_id === child.childId).commission_cny, parentName: "补归属一级", parentCommissionCny: comms(reference).find((c) => c.agent_id === parentId).commission_cny, accruesNow: true }]);
    expect(counts()).toEqual(before);
    expect(orderRow(target).agent_id).toBe(null);

    const r = await assign({ orderId: target, agentRef: child.refCode });
    expect(r.ok).toBe(true);
    expect(r.reason).toBe("assigned");
    expect(r.totalCommissionCny).toBe(preview.totalCommissionCny);
    expect(orderRow(target)).toEqual({ agent_id: child.childId, agent_ref: child.refCode, attribution_source: "manual", status: "已交付" });
    const got = comms(target);
    expect(got.length).toBe(2); // the child and the parent's cut
    expect(shape(got)).toEqual(shape(comms(reference)));

    // audit: before / after, reason, operator
    const a = s.db.query("SELECT detail_json d, before_json b, after_json af, operator_type op FROM audit_log WHERE action = 'order.agent_assigned_manually' AND target = ?").get(target) as any;
    expect(a.op).toBe("owner");
    expect(JSON.parse(a.d).reason).toBe("顾客换了浏览器下单");
    expect(JSON.parse(a.b)).toEqual({ agentId: null, agentRef: "", attributionSource: "" });
    expect(JSON.parse(a.af)).toEqual({ agentId: child.childId, agentRef: child.refCode, attributionSource: "manual" });
  });

  test("a second call refuses with already_attributed and changes nothing", async () => {
    const before = counts();
    const again = await assign({ orderId: target, agentRef: child.refCode });
    expect(again.ok).toBe(false);
    expect(again.reason).toStartWith("already_attributed");
    // nor can it be moved to another agent
    expect((await assign({ orderId: target, agentRef: "731" })).reason).toStartWith("already_attributed");
    expect(counts()).toEqual(before);
  });

  test("an order attributed at checkout is refused too", async () => {
    const ref = await paidOrder("731");
    expect((await assign({ orderId: ref, agentRef: child.refCode })).reason).toStartWith("already_attributed");
  });

  test("the partner must be approved; the code must exist; the partner id works as well", async () => {
    const id = await paidOrder();
    expect((await assign({ orderId: id, agentRef: pendingRef })).reason).toStartWith("agent_not_approved");
    expect((await assign({ orderId: id, agentRef: "999" })).reason).toStartWith("agent_not_found");
    expect(orderRow(id).agent_id).toBe(null);
    const byId = await assign({ orderId: id, agentRef: String(parentId), dryRun: true });
    expect(byId.ok).toBe(true);
    expect(byId.agent.id).toBe(parentId);
  });

  test("refunded or voided orders, and unpaid ones, are refused", async () => {
    const refunded = await paidOrder();
    const rf = await s.call("refundOrder", { orderId: refunded, apiKey: OWNER_KEY, reason: "t", secondConfirm: true });
    expect(rf.ok).toBe(true);
    expect((await assign({ orderId: refunded, agentRef: "731" })).reason).toStartWith("refunded");
    const voided = await paidOrder();
    s.db.query("UPDATE orders SET voided = 1 WHERE id = ?").run(voided);
    expect((await assign({ orderId: voided, agentRef: "731" })).reason).toStartWith("voided");
    const unpaid = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234" });
    expect((await assign({ orderId: unpaid.order.id, agentRef: "731" })).reason).toStartWith("not_paid");
    for (const id of [refunded, voided, unpaid.order.id]) {
      expect(orderRow(id).agent_id).toBe(null);
      expect(comms(id)).toEqual([]);
    }
  });

  test("a reason is required", async () => {
    const id = await paidOrder();
    expect((await assign({ orderId: id, agentRef: "731", reason: "  " })).reason).toStartWith("reason_required");
    expect((await assign({ orderId: id, agentRef: "731", reason: "  ", dryRun: true })).reason).toStartWith("reason_required");
    expect(orderRow(id).agent_id).toBe(null);
  });

  test("a non-owner key is refused, even with settings:write", async () => {
    const id = await paidOrder();
    const k = await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "helper", scopes: ["settings:write", "orders:read"] });
    expect((await assign({ apiKey: k.plainKey, orderId: id, agentRef: "731" })).reason).toStartWith("owner_only");
    expect((await assign({ apiKey: k.plainKey, orderId: id, agentRef: "731", dryRun: true })).reason).toStartWith("owner_only");
    expect((await assign({ apiKey: "wrong-key-0000000", orderId: id, agentRef: "731" })).ok).toBe(false);
    expect(orderRow(id).agent_id).toBe(null);
  });

  test("a paid order still held by risk control: credited now, commissioned when released (like any order)", async () => {
    const o = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234" });
    s.db.query("UPDATE orders SET status = '已支付', payment_status = '已确认', fulfillment_status = '风控审核', hold_status = 'risk_pending', paid_at = ? WHERE id = ?").run(Date.now(), o.order.id);
    const r = await assign({ orderId: o.order.id, agentRef: "731" });
    expect(r.ok).toBe(true);
    expect(r.items[0].accruesNow).toBe(false);
    expect(comms(o.order.id)).toEqual([]);
    expect((await s.call("adminReleaseRiskHold", { apiKey: OWNER_KEY, orderId: o.order.id, note: "ok", secondConfirm: true })).ok).toBe(true);
    expect(comms(o.order.id).map((c) => [c.agent_id, c.commission_cny])).toEqual([[parentId, r.items[0].commissionCny]]);
  });

  test("a cart: every item is credited, each commissioned like an item bought through the partner", async () => {
    const refCart = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 2 }], paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", agentRef: "731" });
    expect(refCart.reason).toBe("created");
    expect((await s.call("confirmPaid", { orderId: refCart.leadOrderId, source: "admin", apiKey: OWNER_KEY })).ok).toBe(true);
    const cart = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 3 }], paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234" });
    expect(cart.reason).toBe("created");
    expect((await s.call("confirmPaid", { orderId: cart.leadOrderId, source: "admin", apiKey: OWNER_KEY })).ok).toBe(true);
    const ids = (s.db.query("SELECT id FROM orders WHERE cart_id = ? ORDER BY id").all(cart.cartId) as any[]).map((r) => r.id as string);
    expect(ids.length).toBe(3);
    const follower = ids.find((id) => id !== cart.leadOrderId)!;
    const r = await assign({ orderId: follower, agentRef: "731" });
    expect(r.ok).toBe(true);
    expect(r.items.map((i: any) => i.orderId).sort()).toEqual(ids);
    const refItem = (s.db.query("SELECT id FROM orders WHERE cart_id = ? ORDER BY id").get(refCart.cartId) as any).id;
    for (const id of ids) {
      expect(orderRow(id)).toMatchObject({ agent_id: parentId, agent_ref: "731", attribution_source: "manual" });
      expect(shape(comms(id))).toEqual(shape(comms(refItem)));
    }
    expect(Number(r.totalCommissionCny)).toBeCloseTo(3 * Number(comms(refItem)[0].commission_cny), 2);
    expect((await assign({ orderId: cart.leadOrderId, agentRef: "731" })).reason).toStartWith("already_attributed");
  });
});

describe("补归属 from a browser session needs a fresh authenticator code", () => {
  const OWNER_PW = "owner-password-123";
  let cookie = "";
  let secret = "";
  async function callC(action: string, args: Record<string, unknown> = {}): Promise<any> {
    const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie: `sa_session=${cookie}` } : {}), "user-agent": "test-browser/1.0" }, body: JSON.stringify({ action, args }) });
    const m = /sa_session=([^;]*);/.exec(res.headers.get("set-cookie") || "");
    if (m) cookie = m[1]!;
    const body: any = await res.json();
    if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
    return body.data;
  }
  const freshCode = () => { s.db.query("UPDATE auth_credentials SET totp_last_step = 0").run(); return totpCode(secret); };

  test("no step-up: refused (the preview is allowed); after authStepUp it goes through", async () => {
    expect((await s.call("authSetOwnerPassword", { apiKey: OWNER_KEY, password: OWNER_PW })).ok).toBe(true);
    const login = await callC("authLogin", { identity: "owner", login: "owner", password: OWNER_PW });
    expect(login.ok).toBe(true);
    secret = new URL(login.setupTotp.otpauthUrl).searchParams.get("secret") || "";
    expect((await callC("authConfirmTotp", { code: freshCode() })).ok).toBe(true);
    // the last code is older than the step-up window
    s.db.query("UPDATE sessions SET totp_verified_at = ? WHERE revoked = 0").run(Date.now() - 11 * 60_000);

    const id = await paidOrder();
    const args = { orderId: id, agentRef: "731", reason: "换浏览器下单" };
    const refused = await callC("adminAssignOrderAgent", args);
    expect(refused.ok).toBe(false);
    expect(refused.reason).toStartWith("step_up_required");
    expect(orderRow(id).agent_id).toBe(null);
    const preview = await callC("adminAssignOrderAgent", { ...args, dryRun: true });
    expect(preview.ok).toBe(true);
    expect(orderRow(id).agent_id).toBe(null);

    expect((await callC("authStepUp", { code: freshCode() })).ok).toBe(true);
    const ok = await callC("adminAssignOrderAgent", args);
    expect(ok.ok).toBe(true);
    expect(orderRow(id)).toMatchObject({ agent_id: parentId, attribution_source: "manual" });
    expect(comms(id).length).toBe(1);
  });
});
