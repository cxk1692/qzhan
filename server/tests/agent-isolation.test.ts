// Agent data isolation (2026-10-22, 合作后台权限清单 step 1): an agent sees only
// rows whose agent_id is its own. A 3-digit code reused after its cooldown must
// not hand the previous holder's orders to the new agent, and the 0160 backfill
// sets agent_id on old rows from the code's assignment history.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startServer, type TestServer, uniqueEmail } from "./helpers";

let s: TestServer;
const DAY = 86400_000;
const T0 = Date.now() - 120 * DAY;
let OLD = 0, NEW = 0;
const OLD_SECRET = "old-holder-secret-01";
const NEW_SECRET = "new-holder-secret-01";

const addAgent = async (name: string, code: string, secret: string, createdAt: number) =>
  Number(s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, link_enabled, secret_hash) VALUES (?, '', ?, 'approved', ?, 1, ?)").run(name, code, createdAt, await Bun.password.hash(secret)).lastInsertRowid);
const assigned = (agentId: number, code: string, at: number) =>
  s.db.query("INSERT INTO audit_log (actor, action, target, detail_json, operator_type, operator_id, created_at) VALUES ('owner', 'agent.code_assigned', ?, ?, 'owner', '1', ?)").run(`agent:${agentId}`, JSON.stringify({ code, mode: "random" }), at);
let seq = 0;
const oldOrder = (ref: string, createdAt: number, agentId: number | null = null) => {
  const id = `ORD-ISO-${createdAt}-${seq++}`;
  s.db.query("INSERT INTO orders (id, email, lookup_secret_hash, spec_id, brand_name, spec_name, fulfillment_name, fulfillment_option_id, payment_name, payment_method, base_yuan, delta_yuan, discount_yuan, payable_yuan, status, payment_status, fulfillment_status, email_status, fields_json, agent_ref, agent_id, snapshot_json, created_at, updated_at) VALUES (?, ?, 'x', 1, 'b', 's', 'f', 1, 'USDT', 'usdt', 10, 0, 0, 10, '已提交', '待核验', '排队', '待发', '{}', ?, ?, '{}', ?, ?)")
    .run(id, uniqueEmail(), ref, agentId, createdAt, createdAt);
  return id;
};
const agentOf = (id: string) => (s.db.query("SELECT agent_id a FROM orders WHERE id = ?").get(id) as any).a as number | null;

beforeAll(async () => {
  s = await startServer();
  // OLD held 555 from T0, gave it up for 666 at T0+10d; NEW received 555 at T0+45d (after the 30-day cooldown).
  OLD = await addAgent("旧持有人", "666", OLD_SECRET, T0);
  NEW = await addAgent("新持有人", "555", NEW_SECRET, T0 + 40 * DAY);
  assigned(OLD, "555", T0);
  assigned(OLD, "666", T0 + 10 * DAY);
  s.db.query("INSERT INTO agent_code_history (code, agent_id, status, cooldown_until, created_at) VALUES ('555', ?, 'cooldown', ?, ?)").run(OLD, T0 + 40 * DAY, T0 + 10 * DAY);
  assigned(NEW, "555", T0 + 45 * DAY);
}, 120_000);
afterAll(async () => { await s?.stop(); });

test("0160 backfills agent_id from who held the code when the row was created", async () => {
  const whileOld = oldOrder("555", T0 + 1 * DAY);
  const inGap = oldOrder("555", T0 + 20 * DAY);
  const whileNew = oldOrder("555", T0 + 50 * DAY);
  const untouched = oldOrder("555", T0 + 50 * DAY, OLD);
  const unknownCode = oldOrder("999", T0 + 50 * DAY);
  const sql = readFileSync(join(import.meta.dir, "../drizzle/0160_agent_id_backfill.sql"), "utf8");
  for (const stmt of sql.split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean)) s.db.exec(stmt);
  expect(agentOf(whileOld)).toBe(OLD);
  expect(agentOf(whileNew)).toBe(NEW);
  expect(agentOf(inGap)).toBeNull();
  expect(agentOf(untouched)).toBe(OLD);
  expect(agentOf(unknownCode)).toBeNull();
});

test("a reused ref code does not leak the previous holder's orders to the new partner", async () => {
  const oldOwned = oldOrder("555", T0 + 2 * DAY, OLD);
  const orphan = oldOrder("555", T0 + 3 * DAY, null);
  const newOwned = oldOrder("555", T0 + 50 * DAY, NEW);
  s.db.query("UPDATE orders SET created_at = ? WHERE id IN (?, ?, ?)").run(Date.now() - 2 * 3600_000, oldOwned, orphan, newOwned);
  const owned = (id: number) => (s.db.query("SELECT COUNT(*) n FROM orders WHERE agent_id = ? AND voided = 0").get(id) as any).n as number;
  // rows still carrying code 555 with no owner (orphan + the backfill gap) must not show up anywhere
  expect((s.db.query("SELECT COUNT(*) n FROM orders WHERE agent_ref = '555' AND agent_id IS NULL").get() as any).n).toBeGreaterThanOrEqual(2);
  const asNew = (await s.call("agentPortalLogin", { secretKey: NEW_SECRET })).agent;
  expect(asNew.stats.totalOrders).toBe(owned(NEW));
  expect(asNew.orders).toHaveLength(owned(NEW));
  const asOld = (await s.call("agentPortalLogin", { secretKey: OLD_SECRET })).agent;
  expect(asOld.stats.totalOrders).toBe(owned(OLD));
  // the new holder cannot act on the old holder's order or on an orphan carrying its code
  expect((await s.call("agentCancelOrder", { secretKey: NEW_SECRET, orderId: oldOwned })).reason).toBe("not_yours");
  expect((await s.call("agentCancelOrder", { secretKey: NEW_SECRET, orderId: orphan })).reason).toBe("not_yours");
  expect((await s.call("agentUpdateProof", { secretKey: NEW_SECRET, orderId: oldOwned, proof: "X-1" })).reason).toBe("not_yours");
  expect((await s.call("agentCancelOrder", { secretKey: NEW_SECRET, orderId: newOwned })).ok).toBe(true);
});
