// Card numbers (2026-10-21): with SA_ENCRYPTION_KEY set, card_registry and
// card_recharges keep only a lookup hash of the number and the card keeps it
// sealed; cards and recharges stored in plain text before are still found,
// and are converted when the server starts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rmSync } from "node:fs";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

import { openSecret as openWithEnvKey } from "../src/plugins/secrets";

const KEY = Buffer.alloc(32, 7).toString("base64");
// set only while opening: other test files' servers inherit this process's env
const openSecret = (v: string) => {
  process.env.SA_ENCRYPTION_KEY = KEY;
  try { return openWithEnvKey(v); } finally { delete process.env.SA_ENCRYPTION_KEY; }
};

const OLD = "4000000000001234";
const NEW = "4111222233334444";
let s: TestServer;
let s2: TestServer | undefined;
let plat = "";
const copy = join(tmpdir(), `aiqq-cards-${Date.now()}.db`);

beforeAll(async () => {
  s = await startServer({ SA_ENCRYPTION_KEY: KEY });
  plat = (s.db.query("SELECT value FROM settings WHERE key = 'current_card_platform'").get() as any)?.value ?? "platform-a";
  s.db.query("UPDATE card_platforms SET recharge_min_cny = 0, issue_channel = 'api', fund_channel = 'api', instance_key = '' WHERE key = ?").run(plat);
  const t = Date.now();
  // a card and a recharge written in plain text before this change
  s.db.query("INSERT INTO card_registry (card_number, last4, holder_name, platform_key, balance_usd, created_at) VALUES (?, '1234', 'OLD', ?, '1.00', ?)").run(OLD, plat, t);
  s.db.query("INSERT INTO card_recharges (id, card_number, card_last4, email, amount_usd, status, payment_status, platform_key, created_at, updated_at) VALUES ('RC-OLD', ?, '1234', 'a@example.com', '10', '已提交', '待核验', ?, ?, ?)").run(OLD, plat, t, t);
  for (const id of ["CN-1", "CN-2"]) {
    s.db.query("INSERT INTO card_applications (id, holder_name, email, lookup_secret_hash, first_topup_usd, status, payment_status, fulfillment_status, platform_key, created_at, updated_at) VALUES (?, 'NEW', 'b@example.com', 'x', '10', '已支付', '已确认', '待人工', ?, ?, ?)").run(id, plat, t, t);
  }
}, 60_000);
afterAll(async () => {
  await s?.stop();
  await s2?.stop();
  rmSync(copy, { force: true });
});

const plainRows = (db: TestServer["db"], n: string) =>
  (db.query("SELECT COUNT(*) c FROM card_registry WHERE card_number LIKE ? OR card_number_enc LIKE ?").get(`%${n}%`, `%${n}%`) as any).c +
  (db.query("SELECT COUNT(*) c FROM card_recharges WHERE card_number LIKE ?").get(`%${n}%`) as any).c;

test("手动发卡 stores a lookup hash and the sealed number, never the number", async () => {
  const r = await s.call("adminManualIssueCard", { apiKey: OWNER_KEY, applicationId: "CN-1", cardNumber: "4111 2222 3333 4444", expiry: "12/29", cvv: "123", secondConfirm: true });
  expect(r.ok).toBe(true);
  const row = s.db.query("SELECT card_number n, card_number_enc e, last4 FROM card_registry WHERE holder_name = 'NEW'").get() as any;
  expect(row.n).toStartWith("cn1:");
  expect(row.e).toStartWith("enc:v1:");
  expect(openSecret(row.e)).toBe(NEW);
  expect(row.last4).toBe("4444");
  expect(plainRows(s.db, NEW)).toBe(0);
});

test("the same number cannot be issued twice, whether stored hashed or in plain text", async () => {
  const again = await s.call("adminManualIssueCard", { apiKey: OWNER_KEY, applicationId: "CN-2", cardNumber: NEW, expiry: "12/29", cvv: "123", secondConfirm: true });
  expect(again.reason).toStartWith("card_duplicate");
  const old = await s.call("adminManualIssueCard", { apiKey: OWNER_KEY, applicationId: "CN-2", cardNumber: OLD, expiry: "12/29", cvv: "123", secondConfirm: true });
  expect(old.reason).toStartWith("card_duplicate");
});

test("a customer recharges by typing the number; the recharge keeps only the hash", async () => {
  const sub = (cardNumber: string) => s.call("rechargeCard", { cardNumber, email: "c@example.com", amountCny: 100, paymentMethod: "alipay", paymentName: "支付宝", paymentProof: `P-${Math.random()}` });
  const a = await sub("4111-2222-3333-4444");
  expect(a.ok).toBe(true);
  const b = await sub(OLD); // a card still stored in plain text
  expect(b.ok).toBe(true);
  for (const id of [a.rechargeId, b.rechargeId]) {
    expect((s.db.query("SELECT card_number n FROM card_recharges WHERE id = ?").get(id) as any).n).toStartWith("cn1:");
  }
  // the old plain recharge still finds its card
  const c = await s.call("confirmCardRechargePaid", { rechargeId: "RC-OLD", source: "admin", apiKey: OWNER_KEY });
  expect(c.reason).toBe("manual_queued");
});

test("on start, cards and recharges stored in plain text are converted", async () => {
  s.db.query("INSERT INTO card_recharges (id, card_number, card_last4, email, amount_usd, status, payment_status, platform_key, created_at, updated_at) VALUES ('RC-OLD2', ?, '1234', 'a@example.com', '5', '已提交', '待核验', ?, ?, ?)").run(OLD, plat, Date.now(), Date.now());
  expect(plainRows(s.db, OLD)).toBeGreaterThan(0);
  s.db.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
  s2 = await startServer({ SA_ENCRYPTION_KEY: KEY }, copy);
  for (let i = 0; i < 50 && plainRows(s2.db, OLD) > 0; i++) await Bun.sleep(100);
  expect(plainRows(s2.db, OLD)).toBe(0);
  const old = s2.db.query("SELECT card_number n, card_number_enc e FROM card_registry WHERE holder_name = 'OLD'").get() as any;
  expect(old.n).toStartWith("cn1:");
  expect(openSecret(old.e)).toBe(OLD);
  const r = await s2.call("confirmCardRechargePaid", { rechargeId: "RC-OLD2", source: "admin", apiKey: OWNER_KEY });
  expect(r.reason).toBe("manual_queued");
});
