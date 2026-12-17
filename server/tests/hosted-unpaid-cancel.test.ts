// 2026-11-14: in no hosted shop had the unpaid-order timeouts ever run. pending-orders-cleanup and stale-unpaid-cancel had no startEnabled,
// so their rows began switched off, and a shop owner has no 定时任务 page to switch them on: 耄耋 had 64 unpaid BBpay orders, 60 of them
// over a day old, each holding one of its customer's 10 unfinished-order places. Both now start on in every hosted shop (hostedOn);
// aiqq.io keeps what it has. order-watchdog stays off there for now (definitions.ts says why).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer(); }, 60_000);
afterAll(async () => { await s?.stop(); });

const SRC = join(import.meta.dir, "../src");
const mod = (p: string) => JSON.stringify(join(SRC, p));

/** A few lines in a jobs process of their own, on the given database; the last line they print is JSON. */
async function inJobs(dbPath: string, code: string, env: Record<string, string> = {}): Promise<any> {
  const p = Bun.spawn(["bun", "-e", code], { cwd: join(import.meta.dir, ".."), env: { ...process.env, SA_DB_PATH: dbPath, JOBS_START_ENABLED: "", SA_HOSTED_SHOP: "", ...env }, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  await p.exited;
  const line = out.trim().split("\n").at(-1) ?? "";
  if (!/^[[{]/.test(line)) throw new Error(`jobs process: ${err.slice(-800) || out.slice(-800)}`);
  return JSON.parse(line);
}

test("a hosted shop's jobs switch both unpaid-order timeouts on at every start, rows made off before included; aiqq.io keeps what it has", async () => {
  const copy = () => { const path = join(mkdtempSync(join(tmpdir(), "jobs-rows-")), "app.db"); s.db.exec(`VACUUM INTO '${path}'`); return path; };
  const start = `const { ensureJobRows } = await import(${mod("jobs/rows.ts")}); const { sqlite } = await import(${mod("jobs/runtime.ts")}); ensureJobRows();
    console.log(JSON.stringify(Object.fromEntries((sqlite.query("SELECT key, enabled FROM jobs").all() as any[]).map((r) => [r.key, r.enabled])))); process.exit(0);`;
  const keys = ["pending-orders-cleanup", "stale-unpaid-cancel", "order-watchdog"] as const;
  const pick = (rows: Record<string, number>) => Object.fromEntries(keys.map((k) => [k, rows[k]]));

  // aiqq.io (and every shop until now): the rows begin switched off
  const db = copy();
  expect(pick(await inJobs(db, start))).toEqual({ "pending-orders-cleanup": 0, "stale-unpaid-cancel": 0, "order-watchdog": 0 });
  // the same rows, the next start in a hosted shop: the 8 shops that are open now
  expect(pick(await inJobs(db, start, { SA_HOSTED_SHOP: "1" }))).toEqual({ "pending-orders-cleanup": 1, "stale-unpaid-cancel": 1, "order-watchdog": 0 });
  // a new shop
  expect(pick(await inJobs(copy(), start, { SA_HOSTED_SHOP: "1" }))).toEqual({ "pending-orders-cleanup": 1, "stale-unpaid-cancel": 1, "order-watchdog": 0 });
}, 120_000);

test("old unpaid orders hold a customer's 10 places until the timeout cancels them (after asking the gateway, which this harness skips)", async () => {
  const device = `dev-unpaid-${Date.now()}`;
  const order = () => s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", deviceCode: device });
  const ids: string[] = [];
  for (let i = 0; i < 10; i++) {
    const o = await order();
    expect(o.ok).toBe(true);
    ids.push(o.order.id);
  }
  // what a BBpay order whose pay page was left open looks like a day later
  s.db.query(`UPDATE orders SET status = '待支付', payment_status = '待支付', fulfillment_status = '待支付', created_at = ? WHERE id IN (${ids.map(() => "?").join(", ")})`).run(Date.now() - 25 * 3600_000, ...ids);
  expect((await order()).reason).toStartWith("too_many_unfinished_orders");
  const r = await s.call("cleanupExpiredPendingOrders", { apiKey: OWNER_KEY });
  expect(r.ok).toBe(true);
  expect(r.cancelled).toBeGreaterThanOrEqual(10);
  expect((await order()).ok).toBe(true);
}, 120_000);

test("the 24-hour cancel in a shop with no Plasma address: the chain is never asked, the old unpaid order is cancelled, a USDT one is kept", async () => {
  const set = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
  set("usdt_address", ""); set("usdt_engine_enabled", "0");
  const place = async () => (await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234" })).order.id as string;
  const plain = await place();
  const usdt = await place();
  const old = Date.now() - 30 * 3600_000;
  s.db.query("UPDATE orders SET created_at = ? WHERE id IN (?, ?)").run(old, plain, usdt);
  s.db.query("UPDATE orders SET payment_method = 'usdt', usdt_amount = '9.99' WHERE id = ?").run(usdt);
  const state = (id: string) => s.db.query("SELECT status, payment_status ps, voided FROM orders WHERE id = ?").get(id);
  expect(state(plain)).toEqual({ status: "已提交", ps: "待核验", voided: 0 });

  // no network at all: before, the run asked a Plasma node first, failed, and cancelled nothing
  const out = await inJobs(join(s.dir, "app.db"), `let asked = 0; globalThis.fetch = (async () => { asked++; throw new Error("no network in this test"); }) as any;
    const { cancelStaleUnpaid } = await import(${mod("jobs/stale_unpaid.ts")}); const r = await cancelStaleUnpaid();
    console.log(JSON.stringify({ asked, status: r.status, detail: r.detail })); process.exit(0);`, { JOBS_API_KEY: OWNER_KEY });
  expect(out.asked).toBe(0);
  expect(out.detail).toMatchObject({ chunks: 0, keptPaidLike: 0 });
  expect(out.detail.cancelled).toBeGreaterThanOrEqual(1);
  expect(out.detail.keptUncovered).toBeGreaterThanOrEqual(1);
  expect(state(plain)).toEqual({ status: "已提交", ps: "已取消", voided: 1 });
  expect(state(usdt)).toEqual({ status: "已提交", ps: "待核验", voided: 0 });
}, 120_000);

// 第 14 次核对 M (2026-11-19): the scan reads only the Plasma usdt_address, but the checkout may have shown the customer a BSC address (the
// USDT method's networks, usdt_bsc_address) or a 「USDT 收款」 one. "No deposit on Plasma" is no check of those: the order must stay.
test("the 24-hour cancel keeps an old USDT order when the customer may have been shown an address the scan doesn't read", async () => {
  const set = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
  set("usdt_engine_enabled", "0");
  set("usdt_address", `0x${"1a".repeat(20)}`);
  const place = async () => (await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234" })).order.id as string;
  const state = (id: string) => s.db.query("SELECT payment_status ps, voided FROM orders WHERE id = ?").get(id);
  const oldUsdt = async () => {
    const id = await place();
    s.db.query("UPDATE orders SET created_at = ?, payment_method = 'usdt', usdt_amount = '12.34' WHERE id = ?").run(Date.now() - 30 * 3600_000, id);
    return id;
  };
  // a chain one block a second up to now, with no transfers at all: every Plasma check says "not paid"
  const run = () => {
    s.db.exec("DELETE FROM job_state WHERE key = 'usdt_deposit_index'");
    return inJobs(join(s.dir, "app.db"), `const HEAD = 10000000, NOW = Math.floor(Date.now() / 1000);
      globalThis.fetch = (async (_u: any, init: any) => { const b = JSON.parse(init.body); const hex = (n: number) => "0x" + n.toString(16);
        const result = b.method === "eth_blockNumber" ? hex(HEAD) : b.method === "eth_getBlockByNumber" ? { timestamp: hex(NOW - (HEAD - parseInt(b.params[0], 16))) } : [];
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: b.id, result })); }) as any;
      const { cancelStaleUnpaid } = await import(${mod("jobs/stale_unpaid.ts")}); const r = await cancelStaleUnpaid();
      console.log(JSON.stringify({ status: r.status, detail: r.detail })); process.exit(0);`, { JOBS_API_KEY: OWNER_KEY });
  };

  set("usdt_bsc_address", `0x${"2b".repeat(20)}`);
  const shownBsc = await oldUsdt();
  expect((await run()).detail.keptUncovered).toBeGreaterThanOrEqual(1);
  expect(state(shownBsc)).toEqual({ ps: "待核验", voided: 0 });

  set("usdt_bsc_address", "");
  s.db.query("UPDATE payment_methods SET config_json = ? WHERE method_key = 'usdt'").run(JSON.stringify({ networks: { bsc: { address: `0x${"3c".repeat(20)}`, label: "BSC" } } }));
  await run();
  expect(state(shownBsc)).toEqual({ ps: "待核验", voided: 0 });

  // only the scanned address could have been shown: the Plasma check is the whole check, and the order goes
  s.db.query("UPDATE payment_methods SET config_json = '{}' WHERE method_key = 'usdt'").run();
  s.db.exec("UPDATE usdt_addresses SET status = 'retired'");
  await run();
  expect(state(shownBsc)).toEqual({ ps: "已取消", voided: 1 });
}, 180_000);
