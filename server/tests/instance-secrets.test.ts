// Instance credentials (2026-10-20): typed in the admin, stored encrypted,
// never sent back to the browser or written to the audit log.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer({ SA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") }); }, 30_000);
afterAll(async () => { await s?.stop(); });

test("write-only, encrypted, kept on edit, not in the audit log", async () => {
  const r = await s.call("adminUpsertInstance", { apiKey: OWNER_KEY, name: "虎皮椒测试", type: "xunhu", configJson: '{"fee_rate":0.03}', secrets: { api_key: "APPID-123", api_secret: "TOPSECRET-456", clear: [] } });
  expect(r.ok).toBe(true);
  const raw = (s.db.query("SELECT config_json c FROM api_instances WHERE key = ?").get(r.key) as any).c as string;
  expect(raw).not.toContain("TOPSECRET");
  expect(raw).toContain("api_secret_enc");
  const list = await s.call("adminListInstances", { apiKey: OWNER_KEY });
  const row = list.instances.find((i: any) => i.key === r.key);
  expect(row.secretsSet).toEqual({ api_key: true, api_secret: true });
  expect(row.configJson).toBe('{"fee_rate":0.03}');
  // editing other fields keeps the stored credentials
  const e = await s.call("adminUpsertInstance", { apiKey: OWNER_KEY, id: row.id, name: "虎皮椒测试", type: "xunhu", configJson: '{"fee_rate":0.02}' });
  expect(e.ok).toBe(true);
  const after = (await s.call("adminListInstances", { apiKey: OWNER_KEY })).instances.find((i: any) => i.key === r.key);
  expect(after.secretsSet).toEqual({ api_key: true, api_secret: true });
  const audit = JSON.stringify(s.db.query("SELECT * FROM audit_log WHERE target = ?").all(`instance:${r.key}`));
  expect(audit).toContain("instance.updated");
  expect(audit).not.toContain("TOPSECRET");
  expect(audit).not.toContain("api_secret_enc");
});

test("credentials typed into the JSON box are sealed too", async () => {
  const r = await s.call("adminUpsertInstance", { apiKey: OWNER_KEY, name: "ZPay 测试", type: "zpay", configJson: '{"api_key":"1001","api_secret":"PLAIN-KEY"}' });
  const raw = (s.db.query("SELECT config_json c FROM api_instances WHERE key = ?").get(r.key) as any).c as string;
  expect(raw).not.toContain("PLAIN-KEY");
});
