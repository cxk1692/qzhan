// Key index (2026-10-21): with SA_ENCRYPTION_KEY set, an admin key or agent
// secret is found by a keyed index and only that row's slow hash is checked;
// rows get indexed on first use, and a changed hash clears the index so nobody
// is locked out.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const KEY = Buffer.alloc(32, 9).toString("base64");
const AGENT_KEY = "agent-secret-lookup-0001";
let s: TestServer;

beforeAll(async () => {
  s = await startServer({ SA_ENCRYPTION_KEY: KEY });
  s.db.query("INSERT INTO agents (name, contact, ref_code, status, secret_hash, created_at) VALUES ('索引合作伙伴', '', '991', 'approved', ?, ?)").run(await Bun.password.hash(AGENT_KEY), Date.now());
}, 60_000);
afterAll(async () => { await s?.stop(); });

const ownerLookup = () => (s.db.query("SELECT key_lookup k FROM api_keys WHERE key_type = 'owner'").get() as any).k as string;
const agentLookup = () => (s.db.query("SELECT secret_lookup k FROM agents WHERE ref_code = '991'").get() as any).k as string;
const agentCall = (secretKey: string) => s.raw("agentListChildren", { secretKey });

test("an admin key is indexed on first use and keeps working", async () => {
  expect(ownerLookup()).toBe("");
  expect((await s.call("adminListJobs", { apiKey: OWNER_KEY })).ok).toBe(true);
  expect(ownerLookup()).toMatch(/^[0-9a-f]{64}$/);
  expect((await s.raw("adminLogin", { apiKey: OWNER_KEY })).status).toBe(200);
  const wrong: any = await (await s.raw("adminListJobs", { apiKey: "wrong-key-1234" })).json();
  expect(JSON.stringify(wrong)).toContain("forbidden");
});

test("changing a key's hash clears its index, so the new key still works", async () => {
  const lookup = ownerLookup();
  expect(lookup).not.toBe("");
  const NEW = "rotated-owner-key-5678";
  s.db.query("UPDATE api_keys SET key_hash = ? WHERE key_type = 'owner'").run(await Bun.password.hash(NEW));
  expect(ownerLookup()).toBe("");
  expect((await s.call("adminListJobs", { apiKey: NEW })).ok).toBe(true);
  expect(ownerLookup()).not.toBe(lookup);
  const old: any = await (await s.raw("adminListJobs", { apiKey: OWNER_KEY })).json();
  expect(JSON.stringify(old)).toContain("forbidden");
  s.db.query("UPDATE api_keys SET key_hash = ? WHERE key_type = 'owner'").run(await Bun.password.hash(OWNER_KEY));
});

test("a partner secret is indexed on first use; a wrong one is refused", async () => {
  expect(agentLookup()).toBe("");
  const ok: any = await (await agentCall(AGENT_KEY)).json();
  expect(ok.data.ok).toBe(true);
  expect(agentLookup()).toMatch(/^[0-9a-f]{64}$/);
  const again: any = await (await agentCall(AGENT_KEY)).json();
  expect(again.data.ok).toBe(true);
  const bad: any = await (await agentCall("agent-secret-wrong-9999")).json();
  expect(bad.data?.ok).not.toBe(true);
});

test("rows indexed under another value are not slow-checked at all", async () => {
  // point the agent's index elsewhere without touching its hash: the right
  // secret now misses, which shows a login only checks matching or unindexed rows
  s.db.query("UPDATE agents SET secret_lookup = ? WHERE ref_code = '991'").run("0".repeat(64));
  const r: any = await (await agentCall(AGENT_KEY)).json();
  expect(r.data?.ok).not.toBe(true);
  s.db.query("UPDATE agents SET secret_lookup = '' WHERE ref_code = '991'").run();
  expect(((await (await agentCall(AGENT_KEY)).json()) as any).data.ok).toBe(true);
});
