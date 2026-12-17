// Card opening (2026-10-20): no card number is ever invented. Without a live
// provider the application waits in the manual queue; an operator records
// the real card with 手动发卡.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const topups: { card: number; amount: string; key: string }[] = [];
const upstream = Bun.serve({
  port: 0,
  async fetch(req) {
    if (new URL(req.url).pathname.endsWith("/rechargeCard")) {
      const b: any = await req.json();
      topups.push({ card: Number(b.card_id), amount: String(b.amount), key: req.headers.get("idempotency-key") ?? "" });
      return Response.json({ code: 0, data: { order_no: `R-${topups.length}` } });
    }
    return Response.json({ code: 404 }, { status: 404 });
  },
});

let s: TestServer;
let plat = "";
beforeAll(async () => {
  s = await startServer();
  plat = (s.db.query("SELECT key FROM card_platforms LIMIT 1").get() as any).key;
  s.db.query("UPDATE card_platforms SET issue_channel = 'api', instance_key = '' WHERE key = ?").run(plat);
}, 30_000);
afterAll(async () => {
  await s?.stop();
  upstream.stop(true);
});

const app = (id: string) => s.db.query("SELECT status, fulfillment_status f, card_last4 l FROM card_applications WHERE id = ?").get(id) as any;
const insertApp = (id: string) =>
  s.db
    .query("INSERT INTO card_applications (id, holder_name, email, lookup_secret_hash, first_topup_usd, status, payment_status, fulfillment_status, platform_key, created_at, updated_at) VALUES (?, 'T', 'a@example.com', 'x', '10', '已提交', '待核验', '排队', ?, ?, ?)")
    .run(id, plat, Date.now(), Date.now());

test("without a live provider, a paid application goes to the manual queue (no invented card)", async () => {
  insertApp("CA-1");
  const before = (s.db.query("SELECT COUNT(*) n FROM card_registry").get() as any).n;
  const r = await s.call("confirmCardApplicationPaid", { applicationId: "CA-1", source: "admin", apiKey: OWNER_KEY });
  expect(r.ok).toBe(true);
  expect(app("CA-1")).toEqual({ status: "已支付", f: "待人工", l: null });
  expect((s.db.query("SELECT COUNT(*) n FROM card_registry").get() as any).n).toBe(before);
});

test("'人工办结' refuses applications; 手动发卡 records the real card", async () => {
  const refused = await s.call("adminManualCardComplete", { apiKey: OWNER_KEY, kind: "application", id: "CA-1", note: "x", secondConfirm: true });
  expect(refused.ok).toBe(false);
  expect(refused.reason).toStartWith("use_manual_issue");
  const ok = await s.call("adminManualIssueCard", { apiKey: OWNER_KEY, applicationId: "CA-1", cardNumber: "4111 1111 1111 1111", expiry: "12/29", cvv: "123", secondConfirm: true });
  expect(ok.ok).toBe(true);
  expect(app("CA-1").status).toBe("已交付");
  expect((s.db.query("SELECT last4 FROM card_registry WHERE card_number = '4111111111111111'").get() as any).last4).toBe("1111");
});

test("a recharge on a provider card really tops it up upstream, then credits", async () => {
  s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('orbit-live', 'Orbitcard', 'orbitcard', 'live', 1, ?, ?)")
    .run(`http://127.0.0.1:${upstream.port}`, JSON.stringify({ api_key: "k", api_secret: "s" }));
  s.db.query("UPDATE card_platforms SET fund_channel = 'api', instance_key = 'orbit-live' WHERE key = ?").run(plat);
  const t = Date.now();
  s.db.query("INSERT INTO card_registry (card_number, last4, holder_name, platform_key, balance_usd, provider_card_id, created_at) VALUES ('5100000000009999', '9999', 'T', ?, '1.00', '777', ?)").run(plat, t);
  s.db.query("INSERT INTO card_recharges (id, card_number, card_last4, email, amount_usd, status, payment_status, platform_key, created_at, updated_at) VALUES ('RC-P', '5100000000009999', '9999', 'a@example.com', '10', '已提交', '待核验', ?, ?, ?)").run(plat, t, t);
  const r = await s.call("confirmCardRechargePaid", { rechargeId: "RC-P", source: "admin", apiKey: OWNER_KEY });
  expect(r.ok).toBe(true);
  expect(topups).toEqual([{ card: 777, amount: "10.00", key: "card-recharge-RC-P" }]);
  expect((s.db.query("SELECT balance_usd b FROM card_registry WHERE card_number = '5100000000009999'").get() as any).b).toBe("11.00");
  expect((s.db.query("SELECT status FROM card_recharges WHERE id = 'RC-P'").get() as any).status).toBe("已交付");
});
