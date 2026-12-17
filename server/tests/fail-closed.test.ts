// Fail closed (2026-10-21, risk plan phase 1): with SA_FAIL_CLOSED=1 (set on
// the live server by the deploy) the server will not start without both
// encryption keys, and orders need the Turnstile secret.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer, uniqueEmail, type TestServer } from "./helpers";

const KEY = Buffer.alloc(32, 3).toString("base64");
let s: TestServer;
beforeAll(async () => { s = await startServer({ SA_FAIL_CLOSED: "1", SA_ENCRYPTION_KEY: KEY, VOUCHER_ENCRYPTION_KEY: KEY }); }, 60_000);
afterAll(async () => { await s?.stop(); });

test("the server refuses to start without its encryption keys", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aiqq-fc-"));
  const proc = Bun.spawn(["bun", join(import.meta.dir, "../src/server.ts")], {
    env: { ...process.env, SA_FAIL_CLOSED: "1", SA_ENCRYPTION_KEY: KEY, VOUCHER_ENCRYPTION_KEY: "", SA_DB_PATH: join(dir, "app.db"), SA_PUBLIC_DIR: dir, PORT: "0" },
    stdout: "ignore", stderr: "pipe",
  });
  const code = await proc.exited;
  const err = await new Response(proc.stderr).text();
  rmSync(dir, { recursive: true, force: true });
  expect(code).toBe(1);
  expect(err).toContain("VOUCHER_ENCRYPTION_KEY");
});

test("without the Turnstile secret, orders are refused instead of skipping the check", async () => {
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` });
  expect(r.ok).toBe(false);
  expect(r.reason).toStartWith("turnstile_not_configured");
  const c = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 2 }], paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234" });
  expect(c.reason).toStartWith("turnstile_not_configured");
});
