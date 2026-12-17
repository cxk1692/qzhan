// 合作伙伴自有域名：自助绑定 (2026-10-29, docs/plans/agent-domains.md §8). A fake Cloudflare (custom hostnames,
// fallback origin, Turnstile widgets) and a fake DNS-over-HTTPS resolver run in this process; the server is
// pointed at them with SA_CF_API_BASE / SA_DOH_URL. Nothing here reaches the real Cloudflare.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cfCall, CfError, createCustomHostname } from "../src/providers/cloudflare_saas";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

// ------------------------------------------------------------------ fake Cloudflare + DoH

type FakeHost = { id: string; hostname: string; status: string; ssl: string; sslErrors: string[] };
const cf = {
  hosts: new Map<string, FakeHost>(),
  widgets: new Map<string, { name: string; mode: string; domains: string[]; secret: string }>(),
  dns: new Map<string, { CNAME?: string[]; A?: string[]; CAA?: string[]; NS?: string[] }>(),
  calls: [] as { method: string; path: string; body: any }[],
  fail429Once: false,
  widgetsDown: false,
  fallback: { origin: "edge.aiqq.io", status: "active" },
  seq: 0,
};
const hostJson = (h: FakeHost) => ({
  id: h.id, hostname: h.hostname, status: h.status,
  ssl: { status: h.ssl, method: "http", type: "dv", validation_records: [{ http_url: `http://${h.hostname}/.well-known/pki-validation/${h.id}.txt`, http_body: `dcv-${h.id}` }], validation_errors: h.sslErrors.map((message) => ({ message })) },
  ownership_verification: { type: "txt", name: `_cf-custom-hostname.${h.hostname}`, value: `own-txt-${h.id}` },
  ownership_verification_http: { http_url: `http://${h.hostname}/.well-known/cf-custom-hostname-challenge/${h.id}`, http_body: `own-http-${h.id}` },
});
const ok = (result: unknown, extra: Record<string, unknown> = {}) => Response.json({ success: true, errors: [], result, ...extra });
const err = (status: number, code: number, message: string) => Response.json({ success: false, errors: [{ code, message }], result: null }, { status });
const DNS_TYPE: Record<string, number> = { A: 1, NS: 2, CNAME: 5, CAA: 257 };
const fake = Bun.serve({
  port: 0,
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === "/dns-query") {
      const name = (u.searchParams.get("name") ?? "").toLowerCase(), type = u.searchParams.get("type") ?? "A";
      const rec = cf.dns.get(name) ?? {};
      const ans = ((rec as any)[type] ?? []) as string[];
      return Response.json({ Status: 0, Answer: ans.map((data) => ({ name, type: DNS_TYPE[type], data })) });
    }
    const path = u.pathname.replace(/^\/client\/v4/, "");
    const body = req.method === "GET" || req.method === "DELETE" ? null : await req.json().catch(() => null);
    cf.calls.push({ method: req.method, path: path + u.search, body });
    if (req.headers.get("authorization") !== "Bearer test-cf-token-abcdefghijklmnop") return err(403, 10000, "Authentication error");
    if (cf.fail429Once) { cf.fail429Once = false; return new Response(JSON.stringify({ success: false, errors: [{ code: 971, message: "rate limited" }] }), { status: 429, headers: { "retry-after": "1", "content-type": "application/json" } }); }
    let m: RegExpMatchArray | null;
    if ((m = path.match(/^\/zones\/[^/]+\/custom_hostnames$/))) {
      if (req.method === "POST") {
        const hostname = String(body?.hostname);
        if ([...cf.hosts.values()].some((h) => h.hostname === hostname)) return err(409, 1406, "Duplicate custom hostname found.");
        const h: FakeHost = { id: `ch-${++cf.seq}`, hostname, status: "pending", ssl: "pending_validation", sslErrors: [] };
        cf.hosts.set(h.id, h);
        return ok(hostJson(h));
      }
      const want = u.searchParams.get("hostname");
      const list = [...cf.hosts.values()].filter((h) => !want || h.hostname === want).map(hostJson);
      return ok(u.searchParams.get("per_page") === "1" ? list.slice(0, 1) : list, { result_info: { total_count: cf.hosts.size } });
    }
    if (path.match(/^\/zones\/[^/]+\/custom_hostnames\/fallback_origin$/)) return ok(cf.fallback);
    if ((m = path.match(/^\/zones\/[^/]+\/custom_hostnames\/([^/]+)$/))) {
      const h = cf.hosts.get(decodeURIComponent(m[1]!));
      if (!h) return err(404, 1436, "custom hostname not found");
      if (req.method === "DELETE") { cf.hosts.delete(h.id); return ok({ id: h.id }); }
      return ok(hostJson(h));
    }
    if ((m = path.match(/^\/accounts\/[^/]+\/challenges\/widgets(?:\/([^/?]+))?$/))) {
      if (cf.widgetsDown) return err(500, 1000, "internal error");
      const key = m[1] ? decodeURIComponent(m[1]) : "";
      if (!key && req.method === "GET") return ok([...cf.widgets.entries()].map(([sitekey, w]) => ({ sitekey, name: w.name, mode: w.mode, domains: w.domains })));
      if (!key && req.method === "POST") {
        const sitekey = `0x4NEW${cf.widgets.size + 1}`;
        cf.widgets.set(sitekey, { name: body.name, mode: body.mode, domains: body.domains, secret: `secret-of-${sitekey}` });
        return ok({ sitekey, secret: `secret-of-${sitekey}`, name: body.name, mode: body.mode, domains: body.domains });
      }
      const w = cf.widgets.get(key);
      if (!w) return err(404, 10404, "widget not found");
      if (req.method === "PUT") {
        if (!body?.name || !body?.mode || !Array.isArray(body?.domains)) return err(400, 10001, "name, mode and domains are required");
        if (body.domains.length > 10) return err(400, 10002, "too many domains");
        w.domains = body.domains; w.name = body.name; w.mode = body.mode;
      }
      return ok({ sitekey: key, name: w.name, mode: w.mode, domains: w.domains });
    }
    return err(404, 7003, "no route");
  },
});
const BASE = `http://127.0.0.1:${fake.port}`;

// ------------------------------------------------------------------ unit: the Cloudflare client

test("client: 429 waits Retry-After and retries; the token never shows up in an error", async () => {
  const waits: number[] = [];
  let n = 0;
  const f = async () => (++n === 1 ? new Response("{}", { status: 429, headers: { "retry-after": "2" } }) : Response.json({ success: true, result: { id: "x" } }));
  const r = await cfCall({ token: "super-secret-token", zoneId: "z", accountId: "a", base: "http://cf", fetch: f, sleep: async (ms) => { waits.push(ms); } }, "GET", "/zones/z");
  expect(r).toEqual({ id: "x" });
  expect(waits).toEqual([2000]);
  const bad = async () => Response.json({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }, { status: 403 });
  const e = await cfCall({ token: "super-secret-token", zoneId: "z", accountId: "a", base: "http://cf", fetch: bad, sleep: async () => {} }, "GET", "/x").catch((x) => x);
  expect(e).toBeInstanceOf(CfError);
  expect(e.status).toBe(403);
  expect(String(e.message)).not.toContain("super-secret-token");
});

test("client: timeouts and 5xx are retried 3 times, then a plain error", async () => {
  let n = 0;
  const slow = async () => { n++; throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); };
  const e = await cfCall({ token: "t", zoneId: "z", accountId: "a", base: "http://cf", fetch: slow, sleep: async () => {} }, "GET", "/x").catch((x) => x);
  expect(n).toBe(4);
  expect(e.message).toContain("超时");
  let m = 0;
  const flaky = async () => (++m < 3 ? new Response("oops", { status: 502 }) : Response.json({ success: true, result: { id: "ch-1", hostname: "a.test", status: "pending", ssl: { status: "pending_validation" } } }));
  const h = await createCustomHostname({ token: "t", zoneId: "z", accountId: "a", base: "http://cf", fetch: flaky, sleep: async () => {} }, "a.test");
  expect(h).toMatchObject({ id: "ch-1", status: "pending", sslStatus: "pending_validation" });
});

// ------------------------------------------------------------------ the real server on a throw-away DB

let s: TestServer;
let A = 0, B = 0, C = 0, L = 0;
const KEY_A = "agent-a-domains-01", KEY_C = "agent-c-domains-01", KEY_B = "agent-b-domains-01";
const ENC = Buffer.alloc(32, 7).toString("base64");
const callOn = async (host: string, action: string, args: Record<string, unknown> = {}) => {
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", host }, body: JSON.stringify({ action, args }) });
  return ((await res.json()) as any).data;
};
const row = (host: string) => s.db.query("SELECT * FROM agent_domains WHERE hostname = ? AND status != 'removed'").get(host) as any;
const tick = async () => { s.db.exec("UPDATE agent_domains SET last_check_at = NULL"); return s.call("adminAgentDomainsTick", { apiKey: OWNER_KEY }); };
const fakeHostOf = (host: string) => [...cf.hosts.values()].find((h) => h.hostname === host)!;
const mails = (tpl: string) => (s.db.query("SELECT COUNT(*) n FROM email_logs WHERE template_key = ?").get(tpl) as any).n as number;

beforeAll(async () => {
  s = await startServer({ SA_CF_API_BASE: `${BASE}/client/v4`, SA_DOH_URL: `${BASE}/dns-query`, SA_ENCRYPTION_KEY: ENC });
  const t = Date.now();
  const add = async (name: string, code: string, secret: string, domain = "") => Number(s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, custom_domain, link_enabled, secret_hash, email) VALUES (?, '', ?, 'approved', ?, ?, 1, ?, ?)").run(name, code, t, domain, await Bun.password.hash(secret), `${code}@example.com`).lastInsertRowid);
  A = await add("域名A", "871", KEY_A);
  B = await add("二级B", "872", KEY_B);
  C = await add("域名C", "873", KEY_C);
  L = await add("老合作伙伴L", "874", "agent-l-domains-01", "legacy-shop.test");
  s.db.query("INSERT INTO agent_children (parent_agent_id, child_agent_id, share_percent, last_share_change_at, created_at) VALUES (?, ?, '5', 0, ?)").run(A, B, t);
  cf.widgets.set("0x4AAAAAAFhmZxIbQLCYxB1G", { name: "aiqq.io orders", mode: "invisible", domains: ["aiqq.io", "starry-hand-added.com"], secret: "main-secret" });
}, 60_000);
afterAll(async () => { await s?.stop(); fake.stop(true); });

test("the migration copies agents.custom_domain into agent_domains (active, old way)", async () => {
  // a database from before 0207: the table is made and filled on the next boot
  s.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const dir = mkdtempSync(join(tmpdir(), "aiqq-0207-"));
  const old = join(dir, "old.db");
  copyFileSync(join(s.dir, "app.db"), old);
  const { Database } = await import("bun:sqlite");
  const d = new Database(old);
  d.exec("DROP TABLE agent_domains; DELETE FROM __standalone_migrations WHERE name = '0207_agent_domains.sql'; UPDATE agents SET custom_domain = 'old-one.test,www2.old-two.test' WHERE ref_code = '871'");
  d.close();
  const s2 = await startServer({}, old);
  try {
    const rows = s2.db.query("SELECT a.ref_code r, d.hostname h, d.status, d.mode, d.source FROM agent_domains d JOIN agents a ON a.id = d.agent_id ORDER BY d.hostname").all();
    expect(rows).toEqual([
      { r: "874", h: "legacy-shop.test", status: "active", mode: "legacy_a", source: "migrated" },
      { r: "871", h: "old-one.test", status: "active", mode: "legacy_a", source: "migrated" },
      { r: "871", h: "www2.old-two.test", status: "active", mode: "legacy_a", source: "migrated" },
    ]);
    expect((await s2.call("resolveAgentByHost", { hostname: "www.old-one.test" })).refCode).toBe("871");
  } finally { await s2.stop(); }
}, 90_000);

test("switch off: partners cannot add, nothing calls Cloudflare, old domains still open the shop", async () => {
  expect((await s.call("agentAddDomain", { secretKey: KEY_A, hostname: "shop.agent-a.test" })).reason).toStartWith("not_enabled");
  expect((await s.call("resolveAgentByHost", { hostname: "www.legacy-shop.test" })).refCode).toBe("874");
  expect((await s.call("adminAgentDomainsTick", { apiKey: OWNER_KEY })).summary).toBe("总开关没开");
  const list = await s.call("agentListDomains", { secretKey: "agent-l-domains-01" });
  expect(list.enabled).toBe(false);
  expect(list.rows.map((r: any) => [r.hostname, r.statusText])).toEqual([["legacy-shop.test", "已生效（旧方式）"]]);
  expect(cf.calls.length).toBe(0);
});

test("the keys are write-only: sealed in settings, never in any answer", async () => {
  expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "cf_saas_api_token_enc", value: "x" })).reason).toStartWith("setting_not_editable");
  expect((await s.call("adminSetCfSaasKeys", { apiKey: OWNER_KEY, token: "test-cf-token-abcdefghijklmnop", accountId: "0123456789abcdef0123456789abcdef" })).ok).toBe(true);
  expect((await s.call("adminSetTurnstileKeys", { apiKey: OWNER_KEY, siteKey: "0x4AAAAAAFhmZxIbQLCYxB1G", secretKey: "main-secret" })).ok).toBe(true);
  const stored = (s.db.query("SELECT value FROM settings WHERE key = 'cf_saas_api_token_enc'").get() as any).value as string;
  expect(stored).toStartWith("enc:v1:");
  const pay = JSON.stringify(await s.call("adminGetPaymentSettings", { apiKey: OWNER_KEY }));
  const overview = JSON.stringify(await s.call("adminAgentDomainsOverview", { apiKey: OWNER_KEY }));
  const audits = JSON.stringify(s.db.query("SELECT * FROM audit_log").all());
  for (const text of [pay, overview, audits]) { expect(text).not.toContain("test-cf-token-abcdefghijklmnop"); expect(text).not.toContain(stored); }
  expect(JSON.parse(overview)).toMatchObject({ config: { token: true, accountId: true, target: "edge.aiqq.io" } });
  // 测试连接: read-only, item by item
  const t = await s.call("adminTestCfSaas", { apiKey: OWNER_KEY });
  expect(t.items.map((i: any) => i.ok)).toEqual([true, true, true]);
  cf.fallback = { origin: "aiqq.io", status: "active" };
  expect((await s.call("adminTestCfSaas", { apiKey: OWNER_KEY })).items[1]).toMatchObject({ ok: false });
  cf.fallback = { origin: "edge.aiqq.io", status: "active" };
  expect(cf.calls.every((c) => c.method === "GET")).toBe(true);
  expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "agent_domain_selfserve_enabled", value: "1" })).ok).toBe(true);
});

test("hostname rules: reserved, second-level partner, taken, limit (www counts)", async () => {
  const add = (key: string, hostname: string, withWww = false) => s.call("agentAddDomain", { secretKey: key, hostname, withWww });
  expect((await add(KEY_A, "shop.aiqq.io")).reason).toStartWith("domain_reserved");
  expect((await add(KEY_A, "edge.aiqq.io")).reason).toStartWith("domain_reserved");
  expect((await add(KEY_A, "not a domain")).reason).toStartWith("domain_invalid");
  expect((await add(KEY_B, "child-own.test")).reason).toStartWith("child_no_domain");
  expect((await add(KEY_C, "www.legacy-shop.test")).reason).toStartWith("domain_taken");
  await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "agent_domain_max_per_agent", value: "2" });
  expect((await add(KEY_C, "c-one.test", true)).ok).toBe(true);
  expect((await add(KEY_C, "c-two.test")).reason).toStartWith("domain_limit");
  expect((await add(KEY_C, "c-one.test")).reason).toStartWith("domain_exists");
  expect((await add(KEY_A, "www.c-one.test")).reason).toStartWith("domain_taken");
  await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "agent_domain_max_per_agent", value: "3" });
});

test("bind → exact records → DNS hints → Cloudflare active → live, mailed, found by host", async () => {
  cf.fail429Once = true; // Cloudflare's rate limit on the create is waited out
  const r = await s.call("agentAddDomain", { secretKey: KEY_A, hostname: "https://Shop.Agent-A.test/path" });
  expect(r).toMatchObject({ ok: true, free: false });
  const create = cf.calls.filter((c) => c.method === "POST" && c.path.endsWith("/custom_hostnames"));
  expect(create.at(-1)!.body).toEqual({ hostname: "shop.agent-a.test", ssl: { method: "http", type: "dv", settings: { min_tls_version: "1.2" } } });
  expect(row("shop.agent-a.test")).toMatchObject({ status: "pending_dns", mode: "saas", source: "agent", last_error: "没查到任何记录（刚加的话等几分钟）" });
  const list = await s.call("agentListDomains", { secretKey: KEY_A });
  const shown = list.rows.find((x: any) => x.hostname === "shop.agent-a.test");
  expect(shown.records[0]).toEqual({ type: "CNAME", name: "shop", content: "edge.aiqq.io", proxy: "仅 DNS（灰色云朵）", note: "必须加" });
  expect(shown.records[1]).toMatchObject({ type: "TXT", name: "_cf-custom-hostname.shop", content: expect.stringMatching(/^own-txt-/) });
  // wrong records give plain reasons
  cf.dns.set("shop.agent-a.test", { A: ["192.0.2.10"] });
  await s.call("agentRecheckDomain", { secretKey: KEY_A, id: shown.id });
  expect(row("shop.agent-a.test").last_error).toBe("查到 A 记录 192.0.2.10，应该是 CNAME edge.aiqq.io");
  cf.dns.set("shop.agent-a.test", { CNAME: ["other.example.com"] });
  await s.call("agentRecheckDomain", { secretKey: KEY_A, id: shown.id });
  expect(row("shop.agent-a.test").last_error).toBe("查到 CNAME 指向 other.example.com，应该是 edge.aiqq.io");
  cf.dns.set("shop.agent-a.test", { A: ["104.16.1.1"] });
  await s.call("agentRecheckDomain", { secretKey: KEY_A, id: shown.id });
  expect(row("shop.agent-a.test").last_error).toContain("橙色云朵");
  // right CNAME; hostname verified, certificate not yet → still not live
  cf.dns.set("shop.agent-a.test", { CNAME: ["edge.aiqq.io"] });
  fakeHostOf("shop.agent-a.test").status = "active";
  await tick();
  expect(row("shop.agent-a.test")).toMatchObject({ status: "verifying", cf_status: "active", ssl_status: "pending_validation" });
  expect((await s.call("resolveAgentByHost", { hostname: "shop.agent-a.test" })).ok).toBe(false);
  // certificate active → Turnstile gets the host (full list kept) → live
  fakeHostOf("shop.agent-a.test").ssl = "active";
  const t = await tick();
  expect(t.active).toBe(1);
  expect(row("shop.agent-a.test")).toMatchObject({ status: "active", turnstile_sitekey: "0x4AAAAAAFhmZxIbQLCYxB1G", last_error: "" });
  expect(cf.widgets.get("0x4AAAAAAFhmZxIbQLCYxB1G")!.domains).toEqual(["aiqq.io", "starry-hand-added.com", "shop.agent-a.test"]);
  const put = cf.calls.filter((c) => c.method === "PUT").at(-1)!;
  expect(put.body).toEqual({ name: "aiqq.io orders", mode: "invisible", domains: ["aiqq.io", "starry-hand-added.com", "shop.agent-a.test"] });
  expect(mails("agent_domain_active")).toBe(1);
  expect((await s.call("resolveAgentByHost", { hostname: "shop.agent-a.test" })).refCode).toBe("871");
  expect((await s.call("resolveAgentByHost", { hostname: "www.shop.agent-a.test" })).refCode).toBe("871");
  expect((s.db.query("SELECT custom_domain d FROM agents WHERE id = ?").get(A) as any).d).toBe("shop.agent-a.test");
  // the storefront on that host loads its widget's sitekey
  expect((await callOn("shop.agent-a.test", "getStorefront", {})).settings.turnstile_site_key).toBe("0x4AAAAAAFhmZxIbQLCYxB1G");
  expect(s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'agent_domain.active'").get()).toEqual({ n: 1 });
}, 60_000);

test("Turnstile: a full widget means a new one (secret sealed); a failure keeps the domain from going live", async () => {
  const w = cf.widgets.get("0x4AAAAAAFhmZxIbQLCYxB1G")!;
  w.domains = [...w.domains, ...Array.from({ length: 10 - w.domains.length }, (_, i) => `filler${i}.test`)];
  await s.call("adminAddAgentDomain", { apiKey: OWNER_KEY, agentId: A, hostname: "second-a.test" });
  cf.dns.set("second-a.test", { CNAME: ["edge.aiqq.io"] });
  cf.widgetsDown = true;
  Object.assign(fakeHostOf("second-a.test"), { status: "active", ssl: "active" });
  await tick();
  expect(row("second-a.test")).toMatchObject({ status: "verifying" });
  expect(row("second-a.test").last_error).toContain("人机验证名单没加上");
  cf.widgetsDown = false;
  await tick();
  expect(row("second-a.test")).toMatchObject({ status: "active", turnstile_sitekey: "0x4NEW2", source: "admin" });
  expect(cf.widgets.get("0x4NEW2")).toMatchObject({ mode: "invisible", domains: ["second-a.test"] });
  const pool = (s.db.query("SELECT value FROM settings WHERE key = 'turnstile_widgets_json'").get() as any).value as string;
  expect(pool).not.toContain("secret-of-0x4NEW2");
  expect(JSON.parse(pool).find((x: any) => x.sitekey === "0x4NEW2").secret_enc).toStartWith("enc:v1:");
  expect((await callOn("second-a.test", "getStorefront", {})).settings.turnstile_site_key).toBe("0x4NEW2");
}, 60_000);

test("a certificate blocked by CAA says so; 72 hours without success → failed and mailed", async () => {
  await s.call("agentAddDomain", { secretKey: KEY_C, hostname: "caa-shop.test" });
  // c-one.test + www.c-one.test + caa-shop.test = 3
  cf.dns.set("caa-shop.test", { CNAME: ["edge.aiqq.io"], CAA: ['0 issue "digicert-only.example"'] });
  await tick();
  expect(row("caa-shop.test").last_error).toContain("CAA");
  s.db.query("UPDATE agent_domains SET created_at = ? WHERE hostname = 'caa-shop.test'").run(Date.now() - 73 * 3600_000);
  await tick();
  expect(row("caa-shop.test").status).toBe("failed");
  expect(mails("agent_domain_failed")).toBe(1);
  // 重新检查 starts the window again
  const id = row("caa-shop.test").id;
  expect((await s.call("agentRecheckDomain", { secretKey: KEY_C, id })).status).toMatch(/pending_dns|verifying/);
}, 60_000);

test("unbinding deletes the custom hostname and takes the host off Turnstile; the shop is gone", async () => {
  const before = row("second-a.test");
  expect((await s.call("agentRemoveDomain", { secretKey: KEY_C, id: before.id })).reason).toStartWith("not_found"); // not C's
  expect((await s.call("agentRemoveDomain", { secretKey: KEY_A, id: before.id })).ok).toBe(true);
  expect(cf.hosts.has(before.cf_hostname_id)).toBe(false);
  expect(cf.widgets.get("0x4NEW2")!.domains).toEqual([]);
  expect(s.db.query("SELECT status, cf_hostname_id, turnstile_sitekey FROM agent_domains WHERE id = ?").get(before.id)).toEqual({ status: "removed", cf_hostname_id: "", turnstile_sitekey: "" });
  expect((await s.call("resolveAgentByHost", { hostname: "second-a.test" })).ok).toBe(false);
  // the hostname can be bound again (removed rows do not count as taken)
  expect((await s.call("agentAddDomain", { secretKey: KEY_A, hostname: "second-a.test" })).ok).toBe(true);
});

test("archiving a partner stops all its domains; restoring brings them back to be checked", async () => {
  expect((await s.call("adminArchiveAgents", { apiKey: OWNER_KEY, agentIds: [A] })).archived).toBe(1);
  const r = row("shop.agent-a.test");
  expect(r).toMatchObject({ status: "disabled", disabled_by: "system:agent", cf_hostname_id: "" });
  expect(cf.widgets.get("0x4AAAAAAFhmZxIbQLCYxB1G")!.domains).not.toContain("shop.agent-a.test");
  expect(cf.widgets.get("0x4AAAAAAFhmZxIbQLCYxB1G")!.domains).toContain("starry-hand-added.com");
  expect((await s.call("adminRestoreAgent", { apiKey: OWNER_KEY, agentId: A })).ok).toBe(true);
  expect(row("shop.agent-a.test").status).toBe("pending_dns");
  await tick(); // registered again; the fake answers pending
  expect(row("shop.agent-a.test").cf_hostname_id).not.toBe("");
  // owner stop / restore
  const id = row("shop.agent-a.test").id;
  expect((await s.call("adminDisableAgentDomain", { apiKey: OWNER_KEY, id, reason: "测试停用" })).ok).toBe(true);
  expect(mails("agent_domain_disabled")).toBe(1);
  expect((await s.call("agentRemoveDomain", { secretKey: KEY_A, id })).reason).toStartWith("disabled_by_admin");
  expect((await s.call("adminRestoreAgentDomain", { apiKey: OWNER_KEY, id })).ok).toBe(true);
}, 60_000);

test("migration: Cloudflare pre-validates the old domain through our route, then the partner switches to CNAME", async () => {
  const start = await s.call("adminStartDomainMigration", { apiKey: OWNER_KEY });
  expect(start).toMatchObject({ ok: true, registered: 1, failed: [] });
  expect(Number((s.db.query("SELECT value FROM settings WHERE key = 'agent_domain_migrate_deadline'").get() as any).value)).toBeGreaterThan(Date.now() + 13 * 86400_000);
  const r = row("legacy-shop.test");
  expect(r).toMatchObject({ status: "active", mode: "legacy_a" });
  // the old domain keeps working during the window
  expect((await s.call("resolveAgentByHost", { hostname: "legacy-shop.test" })).refCode).toBe("874");
  const get = (host: string, path: string) => fetch(`${s.url}${path}`, { headers: { host } });
  const own = await get("legacy-shop.test", `/.well-known/cf-custom-hostname-challenge/${r.cf_hostname_id}`);
  expect([own.status, await own.text()]).toEqual([200, `own-http-${r.cf_hostname_id}`]);
  const dcv = await get("legacy-shop.test", `/.well-known/pki-validation/${r.cf_hostname_id}.txt`);
  expect(await dcv.text()).toBe(`dcv-${r.cf_hostname_id}`);
  expect((await get("other.test", `/.well-known/cf-custom-hostname-challenge/${r.cf_hostname_id}`)).status).toBe(404);
  expect((await get("legacy-shop.test", "/.well-known/cf-custom-hostname-challenge/ch-999")).status).toBe(404);
  expect(await (await get("legacy-shop.test", "/.well-known/acme-challenge/abc")).text()).not.toContain("own-http");
  // pre-validated, certificate active → on Turnstile, agent asked to switch (once)
  cf.dns.set("legacy-shop.test", { A: ["192.0.2.10"] });
  Object.assign(fakeHostOf("legacy-shop.test"), { status: "active", ssl: "active" });
  await tick();
  await tick();
  expect(mails("agent_domain_migrate")).toBe(1);
  expect(row("legacy-shop.test")).toMatchObject({ mode: "legacy_a", turnstile_sitekey: expect.stringMatching(/^0x4/) });
  cf.dns.set("legacy-shop.test", { CNAME: ["edge.aiqq.io"] });
  await tick();
  expect(row("legacy-shop.test")).toMatchObject({ status: "active", mode: "saas" });
  expect((await s.call("resolveAgentByHost", { hostname: "legacy-shop.test" })).refCode).toBe("874");
}, 60_000);

test("the old profile field still works and stays in step with agent_domains", async () => {
  const save = (id: number, customDomain: string) => s.call("adminUpsertAgent", { apiKey: OWNER_KEY, id, name: "域名C", customDomain });
  expect((await save(C, "shop.agent-a.test")).reason).toStartWith("domain_taken");
  s.db.exec("UPDATE agent_domains SET status = 'removed' WHERE agent_id = " + C);
  expect((await save(C, "field-c.test")).ok).toBe(true);
  expect(row("field-c.test")).toMatchObject({ status: "active", mode: "legacy_a", source: "admin" });
  expect((await s.call("resolveAgentByHost", { hostname: "www.field-c.test" })).refCode).toBe("873");
  expect((await save(C, "")).ok).toBe(true);
  expect(row("field-c.test")).toBeNull();
  expect((await s.call("resolveAgentByHost", { hostname: "field-c.test" })).ok).toBe(false);
});

test("jobs: the daily check warns about a live domain that broke, never takes it down", async () => {
  const r = row("legacy-shop.test");
  fakeHostOf("legacy-shop.test").ssl = "expired";
  const d = await s.call("adminAgentDomainsDaily", { apiKey: OWNER_KEY });
  expect(d.problems).toBeGreaterThanOrEqual(1);
  expect(row("legacy-shop.test").status).toBe("active");
  expect(r.id).toBe(row("legacy-shop.test").id);
  // a read-only key cannot run the domain jobs
  const reader = (await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "reader", scopes: ["dashboard:read"] })).plainKey;
  expect((await s.call("adminAgentDomainsTick", { apiKey: reader })).reason).toStartWith("forbidden");
});
