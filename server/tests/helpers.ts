// Test harness: boots the real server (src/server.ts) on a throw-away
// database, so migrations and seed data are exactly what production runs.
// Tests talk to it over HTTP like the browser and the jobs process do.
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";

export const OWNER_KEY = "test-owner-key-0123456789";
/** The open-source repo (deploy/oss/export.ts) has no 总控台, deploy scripts or docs: a test that reads those files runs only here. */
export const PRIVATE_TREE = existsSync(join(import.meta.dir, "..", "..", "control"));

export type TestServer = {
  url: string;
  dir: string;
  db: Database;
  call: (action: string, args?: Record<string, unknown>) => Promise<any>;
  raw: (action: string, args?: Record<string, unknown>) => Promise<Response>;
  stop: () => Promise<void>;
};

// fromDb: start on a copy of an existing database (to test what boot does to old rows).
export async function startServer(extraEnv: Record<string, string> = {}, fromDb?: string): Promise<TestServer> {
  const dir = mkdtempSync(join(tmpdir(), "aiqq-test-"));
  if (fromDb) copyFileSync(fromDb, join(dir, "app.db"));
  // 32768); the server then failed to start unseen, the wait ran out after 10 s and the test talked to that other process (a 401 under full
  // load, old-site-closed.test.ts). Now the system hands out a free port, a server that exits is started again on another, and one that never
  // answers fails here, saying so.
  let proc!: Subprocess;
  let url = "";
  for (let attempt = 1; ; attempt++) {
    const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
    const port = probe.port;
    probe.stop(true);
    proc = Bun.spawn(["bun", join(import.meta.dir, "../src/server.ts")], {
      env: { ...process.env, SA_DB_PATH: join(dir, "app.db"), SA_PUBLIC_DIR: dir, PORT: String(port), SA_STRICT_RESPONSES: "1", SA_TEST_SKIP_GATEWAY_CONFIRM: "1" /* no gateway to ask in most tests; gateway-confirm.test.ts and bbpay.test.ts set it to 0 */, ...extraEnv },
      stdout: "ignore",
      stderr: "ignore",
    });
    url = `http://127.0.0.1:${port}`;
    let up = false;
    for (let i = 0; i < 300 && proc.exitCode === null; i++) {
      try {
        if ((await fetch(`${url}/healthz`)).ok && proc.exitCode === null) { up = true; break; }
      } catch {}
      await Bun.sleep(100);
    }
    if (up) break;
    proc.kill();
    await proc.exited;
    if (attempt >= 3) throw new Error(`test server did not start (3 tries, last on port ${port})`);
  }
  await Bun.write(join(dir, "index.html"), "<html>app</html>");
  const db = new Database(join(dir, "app.db"));
  db.exec("PRAGMA busy_timeout=5000;");
  // Give the seeded owner row a key we know.
  db.query("UPDATE api_keys SET key_hash = ? WHERE key_type = 'owner'").run(await Bun.password.hash(OWNER_KEY));
  // No real email or alerts from tests.
  db.exec("UPDATE email_instances SET mode = 'mock'");
  // checkout consent (0087) is on in production; tests that check it turn it back on
  db.exec("UPDATE settings SET value = '0' WHERE key = 'legal_consent_required'");
  // web key login has an end date (partner_key_login_until, default 2026-11-06); tests that use agent /
  // wholesaler keys must not start failing on that day, so keep it open — partner-login.test.ts sets dates itself
  db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('partner_key_login_until', '')");
  // so is "agents accept the agent agreement before changing anything" (0100); legal-v1.test.ts turns it on
  db.exec("UPDATE settings SET value = '0' WHERE key = 'legal_partner_accept_required'");

  const raw = (action: string, args: Record<string, unknown> = {}) =>
    fetch(`${url}/actions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, args }) });
  const call = async (action: string, args: Record<string, unknown> = {}) => {
    const res = await raw(action, args);
    const body: any = await res.json();
    if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
    return body.data;
  };
  return {
    url,
    dir,
    db,
    call,
    raw,
    async stop() {
      proc.kill();
      await proc.exited;
      db.close();
      // Windows: a just-killed server can still hold the SQLite file for a moment (EBUSY). Retry, then leave the temp
      // dir behind with a warning instead of failing a test that already passed (2026-10-31, deploy refused on this).
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.warn("[test helpers] temp dir not removed:", e instanceof Error ? e.message : e); }
    },
  };
}

let seq = 0;
export const uniqueEmail = () => `buyer${Date.now().toString(36)}${seq++}@example.com`;
