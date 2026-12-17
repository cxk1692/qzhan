// 2026-10-23: wholesalerCreateOrder and adminRechargeWholesaler computed the new balance from a
// value read before several awaits, so two concurrent orders for different products charged only
// once, and an order racing a recharge wiped the recharge. The balance is now re-read in the
// same synchronous transaction that writes it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

// real AES codes: decrypting them awaits WebCrypto, which is where two orders interleave on the live server
const VOUCHER_KEY = randomBytes(32).toString("base64");
process.env.VOUCHER_ENCRYPTION_KEY = VOUCHER_KEY;
const { encryptVoucherCode } = await import("../src/voucher_crypto");

let s: TestServer;
const KEY = "ws-race-key-0001";
let wsId = 0;
let n = 0;

beforeAll(async () => {
  s = await startServer({ VOUCHER_ENCRYPTION_KEY: VOUCHER_KEY });
  const t = Date.now();
  wsId = Number(s.db.query("INSERT INTO wholesalers (name, contact, api_key, discount_rate, balance_cents, rate_limit_per_min, is_active, created_at, updated_at) VALUES ('WS-RACE', '', ?, 0.9, 0, 600, 1, ?, ?)").run(KEY, t, t).lastInsertRowid);
  s.db.exec("UPDATE specs SET inventory_mode = 'pool', is_sellable = 1 WHERE id IN (1, 2)");
}, 30_000);
afterAll(async () => {
  await s?.stop();
});

const balance = () => (s.db.query("SELECT balance_cents AS b FROM wholesalers WHERE id = ?").get(wsId) as any).b as number;
const setBalance = (micro: number) => s.db.query("UPDATE wholesalers SET balance_cents = ? WHERE id = ?").run(micro, wsId);
async function stock(specId: number, count: number) {
  const t = Date.now();
  for (let i = 0; i < count; i++) {
    const c = `RACE-${specId}-${++n}`;
    s.db.query("INSERT INTO voucher_codes (pool_name, spec_id, code, code_hash, status, created_at) VALUES ('race', ?, ?, ?, 'available', ?)").run(specId, await encryptVoucherCode(c), c, t);
  }
}
const order = (specId: number, no: string) => s.call("wholesalerCreateOrder", { wholesalerKey: KEY, specId, quantity: 1, wholesalerOrderNo: no });
const ledger = () => s.db.query("SELECT kind, amount_cents AS amount, balance_after_cents AS after FROM wholesaler_ledger WHERE wholesaler_id = ? ORDER BY id").all(wsId) as { kind: string; amount: number; after: number }[];
function ledgerChains(rows: { amount: number; after: number }[], start: number) {
  let prev = start;
  for (const r of rows) {
    expect(r.after).toBe(prev + r.amount);
    prev = r.after;
  }
}

test("two concurrent orders for different products are both charged", async () => {
  s.db.exec(`DELETE FROM wholesaler_ledger WHERE wholesaler_id = ${wsId}`);
  setBalance(1_000_000_000);
  await stock(1, 1); await stock(2, 1);
  const [a, b] = await Promise.all([order(1, "R-1a"), order(2, "R-1b")]);
  expect(a.ok && b.ok).toBe(true);
  const rows = ledger();
  expect(rows.length).toBe(2);
  expect(balance()).toBe(1_000_000_000 + rows[0]!.amount + rows[1]!.amount);
  ledgerChains(rows, 1_000_000_000);
});

test("when the balance covers one order, only one of two concurrent orders goes through", async () => {
  s.db.exec(`DELETE FROM wholesaler_ledger WHERE wholesaler_id = ${wsId}`);
  await stock(1, 1); await stock(2, 1);
  // price of one unit of each spec, from the previous test's ledger-free probe
  const unit = (specId: number) => {
    const spec = s.db.query("SELECT price_yuan AS p FROM specs WHERE id = ?").get(specId) as any;
    return spec.p as number;
  };
  // enough for the dearer of the two plus the 5 U floor, not for both
  const rate = 7;
  const micro = (yuan: number) => Math.round((yuan / rate) * 0.9 * 1_000_000);
  const one = Math.max(micro(unit(1)), micro(unit(2)));
  const both = micro(unit(1)) + micro(unit(2));
  const start = Math.max(one + 5_000_001, both - 1);
  if (start >= both) return; // prices too close to the floor to build this case
  setBalance(start);
  const results = await Promise.all([order(1, "R-2a"), order(2, "R-2b")]);
  const ok = results.filter((r) => r.ok);
  expect(ok.length).toBe(1);
  expect(results.find((r) => !r.ok)!.reason).toBe("insufficient_balance");
  expect(balance()).toBeGreaterThanOrEqual(0);
  ledgerChains(ledger(), start);
  // the refused order sold nothing
  const made = s.db.query("SELECT id FROM wholesaler_orders WHERE wholesaler_order_no IN ('R-2a', 'R-2b')").all() as { id: string }[];
  expect(made.length).toBe(1);
  expect((s.db.query("SELECT COUNT(*) AS n FROM voucher_codes WHERE status = 'sold' AND order_id = ?").get(made[0]!.id) as any).n).toBe(1);
});

test("an owner recharge racing an order is not lost", async () => {
  s.db.exec(`DELETE FROM wholesaler_ledger WHERE wholesaler_id = ${wsId}`);
  setBalance(500_000_000);
  await stock(2, 1);
  const [o, r] = await Promise.all([
    order(2, "R-3"),
    s.call("adminRechargeWholesaler", { apiKey: OWNER_KEY, id: wsId, amountUsdt: "200" }),
  ]);
  expect(o.ok && r.ok).toBe(true);
  const rows = ledger();
  const purchase = rows.find((x) => x.kind === "purchase")!;
  expect(balance()).toBe(500_000_000 + 200_000_000 + purchase.amount);
  ledgerChains(rows, 500_000_000);
});

test("many concurrent orders across two products: every order that goes through is charged", async () => {
  s.db.exec(`DELETE FROM wholesaler_ledger WHERE wholesaler_id = ${wsId}`);
  setBalance(5_000_000_000);
  await stock(1, 5); await stock(2, 5);
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => order(i % 2 === 0 ? 1 : 2, `R-4-${i}`)));
  // same-product orders started together can pick the same codes; the later one is refused (no charge)
  expect(results.every((r) => r.ok || r.reason === "insufficient_stock")).toBe(true);
  const rows = ledger();
  expect(rows.length).toBe(results.filter((r) => r.ok).length);
  expect(rows.length).toBeGreaterThanOrEqual(2);
  expect(balance()).toBe(5_000_000_000 + rows.reduce((t, x) => t + x.amount, 0));
  ledgerChains(rows, 5_000_000_000);
});
