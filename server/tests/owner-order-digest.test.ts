// 新订单提醒 (全局核对第 2 条, 2026-11-05): a hosted shop's owner gets one mail at most every 5 minutes with how many orders were
// paid, how many payments wait for a check and how many wait for a manual delivery — counts and a link, never a code or an
// email address; the owner can turn it off; nothing new, no mail.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
const set = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
const order = (id: string, paidAt: number | null, pay: string, ful: string, status: string) => s.db.query("INSERT INTO orders (id, email, lookup_secret_hash, spec_id, brand_name, spec_name, fulfillment_name, fulfillment_option_id, payment_name, payment_method, base_yuan, delta_yuan, discount_yuan, payable_yuan, status, payment_status, fulfillment_status, email_status, fields_json, snapshot_json, delivery_credential, paid_at, created_at, updated_at) VALUES (?, 'buyer@x.example', 'x', 1, 'b', 's', 'f', 1, 'USDT', 'usdt', 10, 0, 0, 10, ?, ?, ?, '待发', '{}', '{}', 'CARD-SECRET-123', ?, ?, ?)").run(id, status, pay, ful, paidAt, Date.now(), Date.now());
const mails = () => s.db.query("SELECT recipient, subject, body FROM email_logs WHERE template_key = 'owner_order_digest' ORDER BY id").all() as { recipient: string; subject: string; body: string }[];
const tick = () => s.call("emailTick", { apiKey: OWNER_KEY });
const age = (ms: number) => s.db.query("UPDATE job_state SET value = ? WHERE key = 'owner_order_digest_at'").run(String(Date.now() - ms));

beforeAll(async () => {
  s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "xing" });
  set("alert_email", "owner@shop.example"); set("site_name", "小星商店");
}, 60_000);
afterAll(async () => { await s?.stop(); });

test("counts every 5 minutes, one mail, nothing secret; off when the owner says so", async () => {
  expect((await tick()).ok).toBe(true); // starts the clock
  expect(mails()).toHaveLength(0);
  const t = Date.now();
  order("SA-1", t, "已确认", "成功", "已交付");
  order("SA-2", null, "待核验", "待支付", "已提交");
  order("SA-3", t, "已确认", "待人工", "已支付");
  await tick();
  expect(mails()).toHaveLength(0); // not 5 minutes yet
  age(6 * 60_000);
  await tick();
  const m = mails();
  expect(m).toHaveLength(1);
  expect(m[0]!.recipient).toBe("owner@shop.example");
  expect(m[0]!.subject).toBe("【小星商店】新付款 2 笔，待核对收款 1 笔，待人工发货 1 笔");
  expect(m[0]!.body).not.toContain("buyer@x.example");
  expect(m[0]!.body).not.toContain("CARD-SECRET");
  // nothing new since that mail: no mail (the orders above are older than the last mail)
  s.db.query("UPDATE orders SET paid_at = CASE WHEN paid_at IS NULL THEN NULL ELSE ? END, updated_at = ?").run(Date.now() - 20 * 60_000, Date.now() - 20 * 60_000);
  age(6 * 60_000);
  await tick();
  expect(mails()).toHaveLength(1);
  // turned off
  set("owner_order_mail", "0");
  order("SA-4", Date.now(), "已确认", "成功", "已交付");
  age(6 * 60_000);
  await tick();
  expect(mails()).toHaveLength(1);
});
