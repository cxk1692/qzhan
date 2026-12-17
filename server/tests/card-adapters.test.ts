// Card platform as a plug-in (2026-10-20): the platform's bound instance
// decides who opens the card. A clear refusal can be retried with the same
// idempotency key; an unclear answer is never retried automatically.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let mode: "ok" | "refuse" | "hang" = "ok";
const creates: string[] = [];
const upstream = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    const ok = (data: unknown) => Response.json({ code: 0, data });
    if (path.endsWith("/getProductCode")) return ok({ list: [{ product_code: "VISA-1" }] });
    if (path.endsWith("/createCard")) {
      creates.push(req.headers.get("idempotency-key") ?? "");
      if (mode === "refuse") return Response.json({ code: 4001, msg: "余额不足" });
      if (mode === "hang") { await Bun.sleep(1500); return ok({ card_id: 1 }); }
      return ok({ card_id: 4320 + creates.length, order_no: "C-1" });
    }
    if (path.endsWith("/cardDetail")) { const b: any = await req.json(); return ok({ card_number: `411111111111${b.card_id}`, expiry: "12/29" }); }
    return Response.json({ code: 404 }, { status: 404 });
  },
});

let s: TestServer;
let plat = "";
beforeAll(async () => {
  s = await startServer({ ORBITCARD_TIMEOUT_MS: "400" });
  s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('cards-1', 'Orbitcard 卡台', 'orbitcard', 'live', 1, ?, ?)")
    .run(`http://127.0.0.1:${upstream.port}`, JSON.stringify({ api_key: "k", api_secret: "s" }));
  plat = (s.db.query("SELECT key FROM card_platforms LIMIT 1").get() as any).key;
  s.db.query("UPDATE card_platforms SET issue_channel = 'api', instance_key = 'cards-1' WHERE key = ?").run(plat);
}, 30_000);
afterAll(async () => {
  await s?.stop();
  upstream.stop(true);
});

const app = (id: string) => s.db.query("SELECT status, fulfillment_status f, card_last4 l FROM card_applications WHERE id = ?").get(id) as any;
const insertApp = (id: string) =>
  s.db.query("INSERT INTO card_applications (id, holder_name, email, lookup_secret_hash, first_topup_usd, status, payment_status, fulfillment_status, platform_key, created_at, updated_at) VALUES (?, 'T', 'a@example.com', 'x', '10', '已提交', '待核验', '排队', ?, ?, ?)")
    .run(id, plat, Date.now(), Date.now());
const anomaly = (id: string, kind: string) => (s.db.query("SELECT COUNT(*) n FROM anomalies WHERE order_id = ? AND kind = ? AND resolved_at IS NULL").get(id, kind) as any).n as number;

test("the bound instance opens the card", async () => {
  mode = "ok";
  insertApp("CA-OK");
  const r = await s.call("confirmCardApplicationPaid", { applicationId: "CA-OK", source: "admin", apiKey: OWNER_KEY });
  expect(r).toMatchObject({ ok: true, reason: "delivered", cardLast4: "4321" });
  expect(s.db.query("SELECT provider_card_id p, expiry e FROM card_registry WHERE last4 = '4321'").get()).toEqual({ p: "4321", e: "12/29" });
});

test("a clear refusal is 失败 and can be retried with the same key", async () => {
  mode = "refuse";
  creates.length = 0;
  insertApp("CA-NO");
  const r = await s.call("confirmCardApplicationPaid", { applicationId: "CA-NO", source: "admin", apiKey: OWNER_KEY });
  expect(r.ok).toBe(false);
  expect(app("CA-NO")).toMatchObject({ status: "已支付", f: "失败" });
  expect(anomaly("CA-NO", "card_issue_failed")).toBe(1);
  mode = "ok";
  const again = await s.call("adminRetryCardIssue", { applicationId: "CA-NO", apiKey: OWNER_KEY });
  expect(again).toMatchObject({ ok: true, reason: "delivered" });
  expect(creates).toEqual(["card-CA-NO", "card-CA-NO"]);
  expect(anomaly("CA-NO", "card_issue_failed")).toBe(0);
});

test("an unclear answer stops: 结果未知, a to-do, and no retry", async () => {
  mode = "hang";
  insertApp("CA-UNK");
  const r = await s.call("confirmCardApplicationPaid", { applicationId: "CA-UNK", source: "admin", apiKey: OWNER_KEY });
  expect(r.reason).toBe("unknown_needs_check");
  expect(app("CA-UNK")).toMatchObject({ status: "已支付", f: "结果未知" });
  expect(anomaly("CA-UNK", "card_issue_unknown")).toBe(1);
  expect((await s.call("adminRetryCardIssue", { applicationId: "CA-UNK", apiKey: OWNER_KEY })).ok).toBe(false);
  mode = "ok";
});
