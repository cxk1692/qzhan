// Regression tests for the bugs found when ctx.db() got real types (2026-10-20).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
}, 30_000);
afterAll(async () => {
  await s?.stop();
});

describe("wholesaler orders", () => {
  const KEY = "ws-test-key-0001";
  let poolId = 0;
  beforeAll(() => {
    const t = Date.now();
    s.db.query("INSERT INTO wholesalers (name, contact, api_key, discount_rate, balance_cents, rate_limit_per_min, is_active, created_at, updated_at) VALUES ('WS', '', ?, 0.9, 1000000000, 60, 1, ?, ?)").run(KEY, t, t);
    s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 2"); // wholesale sells card-pool specs
    poolId = Number(s.db.query("INSERT INTO voucher_pools (name, spec_id) VALUES ('Pro 池', 2)").run().lastInsertRowid);
    for (const c of ["CODE-AAA", "CODE-BBB", "CODE-CCC"]) {
      s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('Pro 池', ?, 2, ?, ?, 'available', ?)").run(poolId, "plain:" + c, c, t);
    }
  });
  const balance = () => (s.db.query("SELECT balance_cents FROM wholesalers WHERE name = ?").get("WS") as any).balance_cents as number;

  test("returns the real codes and charges once", async () => {
    const before = balance();
    const r = await s.call("wholesalerCreateOrder", { wholesalerKey: KEY, specId: 2, quantity: 2, wholesalerOrderNo: "W-1" });
    expect(r.ok).toBe(true);
    expect(r.codes).toEqual(["CODE-AAA", "CODE-BBB"]);
    const charged = before - balance();
    expect(charged).toBeGreaterThan(0);

    // same order number: same codes, no second charge
    const again = await s.call("wholesalerCreateOrder", { wholesalerKey: KEY, specId: 2, quantity: 2, wholesalerOrderNo: "W-1" });
    expect(again.codes.sort()).toEqual(["CODE-AAA", "CODE-BBB"]);
    expect(before - balance()).toBe(charged);

    const got = await s.call("wholesalerGetOrder", { wholesalerKey: KEY, orderId: r.orderId });
    expect(got.codes.sort()).toEqual(["CODE-AAA", "CODE-BBB"]);
  });

  test("does not charge when stock is short", async () => {
    const before = balance();
    const r = await s.call("wholesalerCreateOrder", { wholesalerKey: KEY, specId: 2, quantity: 5, wholesalerOrderNo: "W-2" });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("insufficient_stock");
    expect(balance()).toBe(before);
    const left = s.db.query("SELECT COUNT(*) AS n FROM voucher_codes WHERE pool_id = ? AND status = 'available'").get(poolId) as any;
    expect(left.n).toBe(1);
  });
});

describe("category reorder", () => {
  test("swaps two categories instead of throwing", async () => {
    const cats = s.db.query("SELECT id, sort_order FROM categories ORDER BY sort_order, id").all() as any[];
    if (cats.length < 2) {
      s.db.exec("INSERT INTO categories (name, sort_order) VALUES ('测试分类', 999)");
    }
    const list = s.db.query("SELECT id, sort_order FROM categories ORDER BY sort_order, id").all() as any[];
    const [a, b] = [list[0], list[1]];
    const r = await s.call("adminMoveCategory", { apiKey: OWNER_KEY, id: b.id, direction: "up" });
    expect(r.ok).toBe(true);
    const after = (id: number) => (s.db.query("SELECT sort_order FROM categories WHERE id = ?").get(id) as any).sort_order;
    expect(after(b.id)).toBe(a.sort_order);
    expect(after(a.id)).toBe(b.sort_order);
  });
});

describe("request hardening", () => {
  const post = (action: string, args: Record<string, unknown>, headers: Record<string, string> = {}) =>
    fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ action, args }) });

  test("the client cannot choose its own IP", async () => {
    const email = `ip${Date.now()}@example.com`;
    const res = await post(
      "createOrder",
      { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, lookupPassword: "lookup-1234", clientIp: "9.9.9.9" },
      { "x-real-ip": "203.0.113.7" },
    );
    const body: any = await res.json();
    expect(body.data.ok).toBe(true);
    const row = s.db.query("SELECT ip FROM orders WHERE id = ?").get(body.data.order.id) as any;
    expect(row.ip).toBe("203.0.113.7");
  });

  test("internal actions are not reachable from outside", async () => {
    for (const name of ["zpayProcessNotify", "alipayProcessNotify", "xunhuProcessNotify", "getProofState"]) {
      expect((await post(name, { params: {} })).status).toBe(404);
    }
  });

  test("password guessing is rate limited per IP", async () => {
    const ip = { "x-real-ip": "198.51.100.23" };
    let limited = 0;
    for (let i = 0; i < 35; i++) {
      const r = await post("adminLogin", { apiKey: `guess-${i}-xxxx` }, ip);
      if (r.status === 429) limited++;
    }
    expect(limited).toBe(5);
    // the right key still works from a fresh IP, and successes never count
    for (let i = 0; i < 40; i++) {
      expect((await post("adminLogin", { apiKey: OWNER_KEY }, { "x-real-ip": "198.51.100.50" })).status).toBe(200);
    }
    // another IP is unaffected
    expect((await post("adminLogin", { apiKey: "guess-other" }, { "x-real-ip": "198.51.100.99" })).status).toBe(200);
  }, 300_000); // 76 key checks; argon2 takes ~1.3 s each on some Windows machines
});

describe("key guessing through other actions", () => {
  test("invalid keys share one per-IP budget; valid keys never count", async () => {
    const post = (action: string, args: Record<string, unknown>, ip: string) =>
      fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", "x-real-ip": ip }, body: JSON.stringify({ action, args }) });
    const ip = "192.0.2.44";
    const statuses: number[] = [];
    for (let i = 0; i < 16; i++) statuses.push((await post("agentListSourcedProducts", { secretKey: `bad-${i}-key` }, ip)).status);
    for (let i = 0; i < 16; i++) statuses.push((await post("wholesalerGetBalance", { wholesalerKey: `bad-${i}-key` }, ip)).status);
    expect(statuses.filter((x) => x === 429).length).toBe(2);
    for (let i = 0; i < 40; i++) {
      expect((await post("adminListJobs", { apiKey: OWNER_KEY }, "192.0.2.45")).status).toBe(200);
    }
  }, 600_000); // 72 key checks, slow with argon2 on some Windows machines
});

describe("api keys", () => {
  test("a key manager cannot mint or revoke keys with more power than it has", async () => {
    const mgr = await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "mgr", scopes: ["keys:manage", "orders:read"] });
    expect(mgr.ok).toBe(true);
    const up = await s.call("adminCreateKey", { apiKey: mgr.plainKey, name: "escalate", scopes: ["orders:refund", "settings:write"] });
    expect(up.ok).toBe(false);
    const same = await s.call("adminCreateKey", { apiKey: mgr.plainKey, name: "reader", scopes: ["orders:read"] });
    expect(same.ok).toBe(true);
    const strong = await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "strong", scopes: ["orders:refund"] });
    expect((await s.call("adminRevokeKey", { apiKey: mgr.plainKey, keyId: strong.keyId })).ok).toBe(false);
    expect((await s.call("adminRevokeKey", { apiKey: mgr.plainKey, keyId: same.keyId })).ok).toBe(true);
  });
});

describe("wholesaler keys", () => {
  test("only a hash is stored; the key still works; old plain keys are converted on use", async () => {
    const c = await s.call("adminCreateWholesaler", { apiKey: OWNER_KEY, name: "WH2", contact: "" });
    expect(c.ok).toBe(true);
    const row = s.db.query("SELECT api_key, api_key_hash FROM wholesalers WHERE id = ?").get(c.id) as any;
    expect(row.api_key).not.toBe(c.apiKey);
    expect(row.api_key_hash).toHaveLength(64);
    expect((await s.call("wholesalerGetBalance", { wholesalerKey: c.apiKey })).ok).toBe(true);
    // the legacy plain key inserted by the first test still works and is now hashed
    expect((await s.call("wholesalerGetBalance", { wholesalerKey: "ws-test-key-0001" })).ok).toBe(true);
    expect((s.db.query("SELECT api_key FROM wholesalers WHERE name = 'WS'").get() as any).api_key).toStartWith("hashed:");
  });
});
