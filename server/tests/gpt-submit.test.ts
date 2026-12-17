// GPT top-up submit (2026-10-20): a submit without a clear answer (timeout)
// stops — no second card with a new idempotency key — and is never resent
// automatically. Two confirmations submit once.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const submits: { card: number; key: string }[] = [];
let hang = true;
let upstreamResult: boolean | null = null;
const upstream = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    const ok = (data: unknown) => Response.json({ code: 0, data });
    if (path.endsWith("/getAccountBalance")) return ok({ available_balance: 500 });
    if (path.endsWith("/getCardList")) return ok({ items: [{ card_id: 11, balance: 100 }, { card_id: 22, balance: 100 }] });
    if (path.endsWith("/getSubscriptionPaymentRegions")) return ok({ regions: [{ region_code: "PH", price: 10 }] });
    if (path.endsWith("/getSubscription")) return ok({ status: upstreamResult === false ? "failed" : "processing", subscription_succeeded: upstreamResult });
    if (path.endsWith("/createSubscription")) {
      const body: any = await req.json();
      submits.push({ card: Number(body.card_id), key: req.headers.get("idempotency-key") ?? "" });
      if (hang) {
        await Bun.sleep(1500);
        return ok({ task_no: "late" });
      }
      return ok({ task_no: `T-${submits.length}`, status: "processing" });
    }
    return Response.json({ code: 404 }, { status: 404 });
  },
});

let s: TestServer;
beforeAll(async () => {
  // createSubscription has its own longer timeout since 2026-10-28; shortened here to test the unclear case
  s = await startServer({ ORBITCARD_TIMEOUT_MS: "400", ORBITCARD_SUBSCRIBE_TIMEOUT_MS: "400" });
  s.db
    .query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('orbit-live', 'Orbitcard', 'orbitcard', 'live', 1, ?, ?)")
    .run(`http://127.0.0.1:${upstream.port}`, JSON.stringify({ api_key: "k", api_secret: "s" }));
  s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('gpt_subscription_card_ids', '11,22')");
}, 30_000);
afterAll(async () => {
  await s?.stop();
  upstream.stop(true);
});

const sub = (id: string) => s.db.query("SELECT status, fulfillment_status f, error_code e, task_no t FROM gpt_subscriptions WHERE id = ?").get(id) as any;
function insertSub(id: string) {
  const t = Date.now();
  s.db
    .query(
      `INSERT INTO gpt_subscriptions (id, email, lookup_secret_hash, plan_type, plan_name, session_json_enc, status, payment_status, fulfillment_status, email_status, idempotency_key, client_order_no, due_yuan, created_at, updated_at)
       VALUES (?, 'a@example.com', 'x', 'gpt-plus', 'Plus', 'plain:{"accessToken":"t"}', '已提交', '待核验', '排队', '待发', ?, ?, '150', ?, ?)`,
    )
    .run(id, `gpt-${id}`, id, t, t);
}
const confirm = (id: string) =>
  s.call("adminVerifyProof", { apiKey: OWNER_KEY, proofId: 0, kind: "gpt_topup", cardId: id, disposition: "confirm", note: "ok", secondConfirm: true });

test("a timed-out submit stops: no second card, marked for a manual check", async () => {
  insertSub("GPT-1");
  await confirm("GPT-1");
  expect(submits.map((x) => x.card)).toEqual([11]); // card 22 was NOT tried
  expect(sub("GPT-1")).toMatchObject({ status: "已支付", f: "需人工", e: "submit_unknown" });
});

test("two confirmations at once submit once; a normal submit gets its task number", async () => {
  hang = false;
  submits.length = 0;
  insertSub("GPT-2");
  await Promise.all([confirm("GPT-2"), confirm("GPT-2")]);
  expect(submits.length).toBe(1);
  expect(sub("GPT-2")).toMatchObject({ f: "执行中", t: "T-1" });
});

test("an upstream failure voids the partner commission and raises a to-do for the admin", async () => {
  const t = Date.now();
  s.db.query("INSERT INTO agents (name, contact, ref_code, status, gpt_topup_rate_pct, created_at) VALUES ('GPT合作伙伴', '', '991', 'approved', '5', ?)").run(t);
  const agentId = (s.db.query("SELECT id FROM agents WHERE ref_code = '991'").get() as any).id;
  hang = false;
  insertSub("GPT-3");
  s.db.query("UPDATE gpt_subscriptions SET agent_id = ?, agent_ref = '991' WHERE id = 'GPT-3'").run(agentId);
  await confirm("GPT-3");
  const live = () => (s.db.query("SELECT status FROM agent_commissions WHERE source_id = 'GPT-3'").get() as any)?.status;
  expect(live()).toBe("accrued");
  upstreamResult = false;
  const r = await s.call("adminPollGptSubscriptions", { apiKey: OWNER_KEY });
  expect(r.failed).toBeGreaterThanOrEqual(1);
  expect(sub("GPT-3").status).toBe("失败");
  expect(live()).toBe("voided");
  expect((s.db.query("SELECT COUNT(*) n FROM anomalies WHERE kind = 'gpt_upstream_failed'").get() as any).n).toBe(1);
});
