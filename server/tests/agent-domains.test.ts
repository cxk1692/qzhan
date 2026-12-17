// Agent domains, second-level links, bindings and settlement (2026-10-20).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
const DAY = 86400_000;
let A = 0, B = 0, C = 0;
const SECRET_A = "agent-a-secret-01";
beforeAll(async () => {
  s = await startServer();
  const t = Date.now();
  const add = async (name: string, code: string, domain = "", secret = "") => Number(s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, custom_domain, link_enabled, secret_hash) VALUES (?, '', ?, 'approved', ?, ?, 1, ?)").run(name, code, t, domain, secret ? await Bun.password.hash(secret) : null).lastInsertRowid);
  A = await add("一级A", "811", "shop-a.com", SECRET_A);
  B = await add("二级B", "822");
  C = await add("一级C", "833", "shop-c.com");
  s.db.query("INSERT INTO agent_children (parent_agent_id, child_agent_id, share_percent, last_share_change_at, created_at) VALUES (?, ?, '5', 0, ?)").run(A, B, t);
}, 30_000);
afterAll(async () => { await s?.stop(); });

const save = (id: number, customDomain: string) => {
  const a = s.db.query("SELECT name FROM agents WHERE id = ?").get(id) as any;
  return s.call("adminUpsertAgent", { apiKey: OWNER_KEY, id, name: a.name, customDomain });
};

test("domains are normalised and checked when saved", async () => {
  expect((await save(A, "https://WWW.Shop-A.com/path, shop-a2.com")).ok).toBe(true);
  expect((s.db.query("SELECT custom_domain d FROM agents WHERE id = ?").get(A) as any).d).toBe("shop-a.com,shop-a2.com");
  expect((await save(C, "shop-a.com")).reason).toStartWith("domain_taken");
  expect((await save(C, "aiqq.io")).reason).toStartWith("domain_reserved");
  expect((await save(C, "not a domain")).reason).toStartWith("domain_invalid");
  expect((await save(B, "child-own.com")).reason).toStartWith("child_no_domain");
});

test("the shop is found with or without www; a child is found only under its own parent", async () => {
  expect((await s.call("resolveAgentByHost", { hostname: "www.shop-a.com" })).refCode).toBe("811");
  expect((await s.call("resolveAgentByPath", { hostname: "shop-a.com", path: "/r/822" })).refCode).toBe("822");
  expect((await s.call("resolveAgentByPath", { hostname: "shop-c.com", path: "/r/822" })).ok).toBe(false);
});

test("a child's link page loads its scripts (was a blank page)", async () => {
  const html = await (await fetch(`${s.url}/index.html`)).text();
  const asset = "app-test.js";
  await Bun.write(`${s.dir}/assets/${asset}`, "console.log(1)");
  const r = await fetch(`${s.url}/r/assets/${asset}`);
  expect(await r.text()).toBe("console.log(1)");
  expect(html).toContain("app");
});

test("a second-level partner's portal link is its path on the parent's domain", async () => {
  s.db.query("UPDATE agents SET secret_hash = ? WHERE id = ?").run(await Bun.password.hash("child-secret-01"), B);
  const r = await s.call("agentPortalLogin", { secretKey: "child-secret-01" });
  expect(r.agent.link).toBe("https://shop-a.com/r/822");
});

test("only 选品池 products can be bound to partners", async () => {
  expect((await s.call("adminBindAgentProduct", { apiKey: OWNER_KEY, agentIds: [A], specId: 1, commissionRate: "10" })).reason).toStartWith("not_sourced_product");
});

test("refunds bigger than the period's earnings roll over instead of a negative bill", async () => {
  const t = Date.now();
  // last period: +10 paid out; this period: that order refunded (−10) and a new +4
  s.db.query(`INSERT INTO agent_commissions (id, agent_id, agent_ref, stream, source_kind, source_id, base_cny, rate_pct, commission_cny, status, settlement_id, created_at, voided_at) VALUES ('K-old', ?, '811', 'goods', 'order', 'O-1', '100', '10', '10.00', 'voided', 'SET-OLD', ?, ?)`).run(A, t - 20 * DAY, t - DAY);
  s.db.query(`INSERT INTO agent_commissions (id, agent_id, agent_ref, stream, source_kind, source_id, base_cny, rate_pct, commission_cny, status, created_at) VALUES ('K-new', ?, '811', 'goods', 'order', 'O-2', '40', '10', '4.00', 'accrued', ?)`).run(A, t - DAY);
  const o = await s.call("adminOpenSettlement", { apiKey: OWNER_KEY, periodStart: t - 7 * DAY, periodEnd: t });
  expect((await s.call("adminCloseSettlement", { apiKey: OWNER_KEY, id: o.id, version: o.version })).ok).toBe(true);
  expect((s.db.query("SELECT COUNT(*) n FROM agent_settlements WHERE agent_id = ?").get(A) as any).n).toBe(0);
  // both sides wait for the next settlement
  expect(s.db.query("SELECT versioned_settlement_id v, reversal_included_in r FROM agent_commissions WHERE id IN ('K-old', 'K-new') ORDER BY id").all()).toEqual([{ v: null, r: null }, { v: null, r: null }]);
  // next period: +20 more → 4 + 20 − 10 = 14
  s.db.query(`INSERT INTO agent_commissions (id, agent_id, agent_ref, stream, source_kind, source_id, base_cny, rate_pct, commission_cny, status, created_at) VALUES ('K-next', ?, '811', 'goods', 'order', 'O-3', '200', '10', '20.00', 'accrued', ?)`).run(A, t);
  const o2 = await s.call("adminOpenSettlement", { apiKey: OWNER_KEY, periodStart: t, periodEnd: t + 1000 });
  await s.call("adminCloseSettlement", { apiKey: OWNER_KEY, id: o2.id, version: o2.version });
  const st = s.db.query("SELECT id, total_commission t, status FROM agent_settlements WHERE agent_id = ?").get(A) as any;
  expect(st).toMatchObject({ t: "14.00", status: "待确认" });
  // paying: one status, once
  expect((await s.call("adminMarkSettlementPaid", { apiKey: OWNER_KEY, settlementId: st.id })).ok).toBe(true);
  expect((s.db.query("SELECT status FROM agent_settlements WHERE id = ?").get(st.id) as any).status).toBe("已结算");
  expect((await s.call("adminMarkSettlementPaid", { apiKey: OWNER_KEY, settlementId: st.id })).ok).toBe(false);
});
