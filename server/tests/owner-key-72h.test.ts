// 第 6 次核对 B (2026-11-05): a hosted shop's owner key comes by email. If the owner never sets a password and an authenticator, it
// must not stay an everything-key: 72 hours after it was issued it only sets those up (the first-login path keeps working).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "lan" }); }, 60_000);
afterAll(async () => { await s?.stop(); });
const put = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
const del = (k: string) => s.db.query("DELETE FROM settings WHERE key = ?").run(k);

test("within 72 h the emailed key opens the shop; after, only the password set-up; once set up and replaced the rule is off", async () => {
  // a shop from before the rule: the clock starts at the first use
  del("owner_key_issued_at");
  expect((await s.call("adminLogin", { apiKey: OWNER_KEY })).ok).toBe(true);
  expect(Number((s.db.query("SELECT value FROM settings WHERE key = 'owner_key_issued_at'").get() as any).value)).toBeGreaterThan(Date.now() - 60_000);
  put("owner_key_issued_at", String(Date.now() - 71 * 3600_000));
  expect((await s.call("adminLogin", { apiKey: OWNER_KEY })).ok).toBe(true);
  put("owner_key_issued_at", String(Date.now() - 73 * 3600_000));
  const refused = await s.call("adminLogin", { apiKey: OWNER_KEY });
  expect(refused.ok).toBe(false);
  expect(refused.reason).toStartWith("owner_key_setup_required");
  expect((await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).ok).not.toBe(true);
  // the way in still works: the key sets the password
  expect((await s.call("authSetOwnerPassword", { apiKey: OWNER_KEY, password: "owner-password-123" })).ok).toBe(true);
  // set up and the key replaced (authConfirmTotp): no limit on the new key
  put("owner_key_replaced_at", String(Date.now()));
  expect((await s.call("adminLogin", { apiKey: OWNER_KEY })).ok).toBe(true);
});
