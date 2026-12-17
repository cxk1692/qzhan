// Two-level agents: a parent gives part of its own rate
// to a child; on the child's sales the child earns its share and the parent
// keeps the difference (parent 8%, child 5% → parent 3%).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
const PARENT_KEY = "parent-secret-0001";
let parentId = 0;

beforeAll(async () => {
  s = await startServer();
  parentId = Number(
    s.db
      .query("INSERT INTO agents (name, contact, ref_code, status, secret_hash, goods_rate_pct, custom_domain, created_at) VALUES ('一级', '', '881', 'approved', ?, '8', 'shop.example.com', ?)")
      .run(await Bun.password.hash(PARENT_KEY), Date.now()).lastInsertRowid,
  );
}, 30_000);
afterAll(async () => {
  await s?.stop();
});

const comms = (orderId: string) =>
  s.db.query("SELECT agent_id, commission_cny, rate_pct, status FROM agent_commissions WHERE source_id = ? ORDER BY agent_id").all(orderId) as any[];

async function childOrder(refCode: string) {
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", agentRef: refCode });
  expect(r.ok).toBe(true);
  await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
  return r.order.id as string;
}

describe("sub-agents", () => {
  let child: { refCode: string; childId: number; link: string };

  test("a child gets a 3-digit code and a link on the parent's domain", async () => {
    child = await s.call("agentCreateChild", { secretKey: PARENT_KEY, name: "二级", email: "child-a@example.com" });
    expect(child.ok).toBe(true);
    expect(child.refCode).toMatch(/^\d{3}$/);
    expect(child.link).toBe(`https://shop.example.com/r/${child.refCode}`);
  });

  test("the share cannot exceed the parent's own rate", async () => {
    const bad = await s.call("agentSetChildShare", { secretKey: PARENT_KEY, childId: child.childId, sharePct: 9 });
    expect(bad.ok).toBe(false);
    const ok = await s.call("agentSetChildShare", { secretKey: PARENT_KEY, childId: child.childId, sharePct: 5 });
    expect(ok.ok).toBe(true);
  });

  test("a child's sale pays the child 5% and the parent 3%", async () => {
    const id = await childOrder(child.refCode);
    // order 176 = 146 + 30
    expect(comms(id)).toEqual([
      { agent_id: parentId, commission_cny: "5.28", rate_pct: "3", status: "accrued" },
      { agent_id: child.childId, commission_cny: "8.80", rate_pct: "5", status: "accrued" },
    ]);
    const list = await s.call("agentListChildren", { secretKey: PARENT_KEY });
    const row = list.children.find((c: any) => c.id === child.childId);
    expect(row.orderCount).toBe(1);
    expect(row.commissionTotal).toBe("8.80");
  });

  test("a refund voids both", async () => {
    const id = await childOrder(child.refCode);
    await s.call("refundOrder", { orderId: id, apiKey: OWNER_KEY, reason: "test", secondConfirm: true });
    expect(comms(id).map((c) => c.status)).toEqual(["voided", "voided"]);
  });

  test("if the parent's rate drops below the child's, the child is capped and the parent gets nothing extra", async () => {
    s.db.query("UPDATE agents SET goods_rate_pct = '4' WHERE id = ?").run(parentId);
    const id = await childOrder(child.refCode);
    expect(comms(id)).toEqual([{ agent_id: child.childId, commission_cny: "7.04", rate_pct: "4", status: "accrued" }]);
    s.db.query("UPDATE agents SET goods_rate_pct = '8' WHERE id = ?").run(parentId);
  });

  test("a direct sale by the parent is unchanged", async () => {
    const id = await childOrder("881");
    expect(comms(id)).toEqual([{ agent_id: parentId, commission_cny: "14.08", rate_pct: "8", status: "accrued" }]);
  });

  test("a parent on the legacy rate field cannot hand out more than it has", async () => {
    const key = "legacy-parent-0001";
    s.db.query("INSERT INTO agents (name, contact, ref_code, status, secret_hash, goods_rate_pct, commission_ratio, created_at) VALUES ('旧一级', '', '882', 'approved', ?, '', '0.03', ?)").run(await Bun.password.hash(key), Date.now());
    const c = await s.call("agentCreateChild", { secretKey: key, name: "旧二级", email: "child-legacy@example.com" });
    const r = await s.call("agentSetChildShare", { secretKey: key, childId: c.childId, sharePct: 50 });
    expect(r.ok).toBe(false);
  });

  test("migration 0072 gives old C-codes a free 3-digit code", async () => {
    const id = Number(s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at) VALUES ('老二级', '', 'CMGXYZ12', 'approved', ?)").run(Date.now()).lastInsertRowid);
    s.db.query("INSERT INTO agent_children (parent_agent_id, child_agent_id, share_percent, created_at) VALUES (?, ?, '5', ?)").run(parentId, id, Date.now());
    // the server already applied 0072 at start; re-run only its code update
    const sqlText = await Bun.file(new URL("../drizzle/0072_child_agent_codes.sql", import.meta.url)).text();
    s.db.exec(sqlText.split("--> statement-breakpoint").pop()!);
    const code = (s.db.query("SELECT ref_code FROM agents WHERE id = ?").get(id) as any).ref_code;
    expect(code).toMatch(/^\d{3}$/);
    const clash = s.db.query("SELECT COUNT(*) n FROM agents WHERE ref_code = ?").get(code) as any;
    expect(clash.n).toBe(1);
  });
});

describe("sub-partner prices (standard 146, parent sells at 160)", () => {
  let kid: { refCode: string; childId: number; plainKey: string };
  const storefrontPrice = async (ref: string) => {
    const sf = await s.call("getStorefront", { agentRef: ref });
    const all = JSON.stringify(sf);
    const m = all.match(/"id":1,[^}]*?"priceYuan":(\d+)/);
    return m ? Number(m[1]) : NaN;
  };
  beforeAll(async () => {
    s.db.exec("DELETE FROM agent_children WHERE parent_agent_id != 0");
    kid = await s.call("agentCreateChild", { secretKey: PARENT_KEY, name: "二级B", email: "child-b@example.com" });
    s.db.query("UPDATE agent_children SET share_percent = '5', last_share_change_at = 0 WHERE child_agent_id = ?").run(kid.childId);
    s.db.query("UPDATE agents SET goods_rate_pct = '5' WHERE id = ?").run(kid.childId);
    const r = await s.call("agentSaveMyPrice", { secretKey: PARENT_KEY, specId: 1, customPriceYuan: 160 });
    expect(r.ok).toBe(true);
  });

  test("a child without its own price sells at the parent's price; that markup is the parent's", async () => {
    expect(await storefrontPrice(kid.refCode)).toBe(160);
    const id = await childOrder(kid.refCode);
    expect(s.db.query("SELECT payable_yuan p, agent_markup_yuan m, parent_markup_yuan pm FROM orders WHERE id = ?").get(id)).toEqual({ p: 190, m: 14, pm: 14 });
    // rates apply to the standard price 146: child 5% = 7.30; parent 3% = 4.38 + markup 14
    expect(comms(id).map((c) => [c.agent_id, c.commission_cny])).toEqual([[parentId, "18.38"], [kid.childId, "7.30"]]);
  });

  test("a child's own markup above the parent's price is the child's", async () => {
    const r = await s.call("agentSaveMyPrice", { secretKey: kid.plainKey, specId: 1, customPriceYuan: 170 });
    expect(r.ok).toBe(true);
    expect(await storefrontPrice(kid.refCode)).toBe(170);
    const id = await childOrder(kid.refCode);
    expect(comms(id).map((c) => [c.agent_id, c.commission_cny])).toEqual([[parentId, "18.38"], [kid.childId, "17.30"]]);
  });

  test("a child priced below the parent (parent raised later) is charged the parent's price", async () => {
    s.db.query("UPDATE agent_spec_prices SET custom_price_yuan = 150 WHERE agent_id = ? AND spec_id = 1").run(kid.childId);
    expect(await storefrontPrice(kid.refCode)).toBe(160);
    const id = await childOrder(kid.refCode);
    expect(order(id).payable_yuan).toBe(190);
  });
});

const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;

describe("partner order actions", () => {
  const mine = async (extra: Record<string, unknown> = {}) => {
    const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", agentRef: "881", ...extra });
    s.db.query("UPDATE orders SET created_at = ? WHERE id = ?").run(Date.now() - 2 * 3600_000, r.order.id);
    return r.order.id as string;
  };
  test("a partner cannot cancel an order whose customer already sent a payment proof", async () => {
    const id = await mine({ paymentProof: `ALIPAY-${Math.random()}` });
    const r = await s.call("agentCancelOrder", { secretKey: PARENT_KEY, orderId: id });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("has_payment_proof");
    const clean = await mine();
    expect((await s.call("agentCancelOrder", { secretKey: PARENT_KEY, orderId: clean })).ok).toBe(true);
  });
  test("a partner can fix a proof only while payment is being checked, and not with a used one", async () => {
    const paid = await mine();
    await s.call("confirmPaid", { orderId: paid, source: "admin", apiKey: OWNER_KEY });
    expect((await s.call("agentUpdateProof", { secretKey: PARENT_KEY, orderId: paid, proof: "NEW-1" })).ok).toBe(false);
    const used = `USED-${Math.random()}`;
    await mine({ paymentProof: used });
    const open = await mine();
    expect((await s.call("agentUpdateProof", { secretKey: PARENT_KEY, orderId: open, proof: used })).reason).toStartWith("proof_already_used");
    expect((await s.call("agentUpdateProof", { secretKey: PARENT_KEY, orderId: open, proof: `FRESH-${Math.random()}` })).ok).toBe(true);
  });
});
