// Card-centre refunds (2026-10-21): two refunds of one record at the same
// time refund once; the card balance is taken down once, in SQL. (Within one
// server process these handlers do not interleave today, so this also passed
// before the refunds were claimed; it guards the claim.)
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
let plat = "";
beforeAll(async () => {
  s = await startServer();
  plat = (s.db.query("SELECT key FROM card_platforms LIMIT 1").get() as any).key;
  const t = Date.now();
  s.db.query("INSERT INTO card_registry (card_number, last4, holder_name, platform_key, balance_usd, created_at) VALUES ('4000000000005555', '5555', 'R', ?, '20.00', ?)").run(plat, t);
  s.db.query("INSERT INTO card_recharges (id, card_number, card_last4, email, amount_usd, status, payment_status, platform_key, created_at, updated_at) VALUES ('RC-R', '4000000000005555', '5555', 'a@example.com', '10', '已交付', '已确认', ?, ?, ?)").run(plat, t, t);
  s.db.query("INSERT INTO card_applications (id, holder_name, email, lookup_secret_hash, first_topup_usd, status, payment_status, fulfillment_status, platform_key, created_at, updated_at) VALUES ('CA-R', 'R', 'a@example.com', 'x', '10', '已交付', '已确认', '成功', ?, ?, ?)").run(plat, t, t);
}, 60_000);
afterAll(async () => { await s?.stop(); });

const refund = (kind: string, id: string) => s.call("adminRefundCardRecord", { apiKey: OWNER_KEY, kind, id, reason: "t", secondConfirm: true });

test("a recharge refunded twice at once comes off the card once", async () => {
  const rs = await Promise.all([refund("recharge", "RC-R"), refund("recharge", "RC-R")]);
  expect(rs.filter((r) => r.ok).length).toBe(1);
  expect((s.db.query("SELECT balance_usd b FROM card_registry WHERE last4 = '5555'").get() as any).b).toBe("10.00");
  expect((s.db.query("SELECT status FROM card_recharges WHERE id = 'RC-R'").get() as any).status).toBe("已退款");
});

test("an application refunded twice at once is refunded once", async () => {
  const rs = await Promise.all([refund("application", "CA-R"), refund("application", "CA-R")]);
  expect(rs.filter((r) => r.ok).length).toBe(1);
  expect((s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'card.application_refunded' AND target = 'CA-R'").get() as any).n).toBe(1);
});
