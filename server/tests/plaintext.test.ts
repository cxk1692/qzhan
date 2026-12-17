// No delivered code or mail key in plain text at rest (2026-10-20).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer({ SA_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64") }); }, 30_000);
afterAll(async () => { await s?.stop(); });

test("a delivered code is not copied into the ledger or the email log", async () => {
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, 'plain:SECRET-CODE-77', 'h77', 'available', ?)").run(Date.now());
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` });
  await s.call("confirmPaid", { orderId: r.order.id, source: "admin", apiKey: OWNER_KEY });
  expect((s.db.query("SELECT delivery_credential c FROM orders WHERE id = ?").get(r.order.id) as any).c).toBe("SECRET-CODE-77");
  const ledger = JSON.stringify(s.db.query("SELECT * FROM inventory_ledger WHERE order_id = ?").all(r.order.id));
  expect(ledger).not.toContain("SECRET-CODE-77");
  expect(ledger).toContain("code#");
  const logs = JSON.stringify(s.db.query("SELECT body FROM email_logs WHERE order_ref = ?").all(r.order.id));
  expect(logs).not.toContain("SECRET-CODE-77");
  // the admin reads the mail as sent, codes masked (email plan, 2026-10-21)
  const ov = await s.call("adminEmailOverview", { apiKey: OWNER_KEY });
  const mine = ov.logs.find((l: any) => l.orderRef === r.order.id);
  expect(String(mine.body)).toContain("SECR••••");
  expect(String(mine.body)).not.toContain("SECRET-CODE-77");
});

test("the Resend key is write-only", async () => {
  const ov = await s.call("adminEmailOverview", { apiKey: OWNER_KEY });
  const inst = ov.instances[0];
  const up = await s.call("adminUpsertEmailInstance", { apiKey: OWNER_KEY, id: inst.id, name: inst.name, mode: inst.mode, providerType: inst.providerType, configJson: JSON.stringify({ resend_api_key: "re_TOPSECRET" }), fromName: inst.fromName, fromAddress: inst.fromAddress });
  expect(up.ok).toBe(true);
  const raw = (s.db.query("SELECT config_json c FROM email_instances WHERE id = ?").get(inst.id) as any).c;
  expect(raw).not.toContain("re_TOPSECRET");
  const again = (await s.call("adminEmailOverview", { apiKey: OWNER_KEY })).instances.find((i: any) => i.id === inst.id);
  expect(again.configJson).not.toContain("resend_api_key");
  // saving without the key keeps it
  await s.call("adminUpsertEmailInstance", { apiKey: OWNER_KEY, id: inst.id, name: inst.name, mode: inst.mode, providerType: inst.providerType, configJson: "{}", fromName: inst.fromName, fromAddress: inst.fromAddress });
  expect((s.db.query("SELECT config_json c FROM email_instances WHERE id = ?").get(inst.id) as any).c).toContain("resend_api_key_enc");
});
