// Partner login work:
//   1. a sub-agent needs a login email (created with one, added later by the parent or the owner)
//   2. leaving the partner center ends the session (authLogout)
//   3. web key login ends on partner_key_login_until (Beijing date); first password set-up with the
//      old key and the wholesaler API keep working
//   4. an agent status the code does not know ('frozen') counts as disabled and can be unfrozen
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";
import { totpCode } from "../src/totp";
import { keyLoginClosedAt, validKeyLoginUntil } from "../src/auth";

let s: TestServer;
const PARENT_KEY = "partner-parent-key-0001";
const PARENT_EMAIL = "parent-p@example.com";
const OTHER_PARENT_KEY = "partner-other-parent-0001";
const WH_KEY = "wh_partner_login_test_key_0001";
const WH_CONTACT = "wholesaler-p@example.com";
let parentId = 0;

type Jar = { cookie: string };
const newJar = (): Jar => ({ cookie: "" });
async function rawH(action: string, args: Record<string, unknown> = {}, opts: { jar?: Jar; headers?: Record<string, string> } = {}): Promise<Response> {
  const jar = opts.jar;
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", ...(jar?.cookie ? { cookie: `sa_session=${jar.cookie}` } : {}), ...(opts.headers ?? {}) }, body: JSON.stringify({ action, args }) });
  const set = res.headers.get("set-cookie") || "";
  const m = /sa_session=([^;]*);/.exec(set);
  if (jar && m) jar.cookie = /Max-Age=0/.test(set) ? "" : m[1];
  return res;
}
async function callH(action: string, args: Record<string, unknown> = {}, opts: { jar?: Jar; headers?: Record<string, string> } = {}): Promise<any> {
  const res = await rawH(action, args, opts);
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
// a web page (what a browser sends on a POST from our own pages)
const BROWSER = { origin: "https://aiqq.io", "sec-fetch-site": "same-origin" };
const secretOf = (otpauthUrl: string) => new URL(otpauthUrl).searchParams.get("secret") || "";
function freshCode(secret: string): string {
  s.db.query("UPDATE auth_credentials SET totp_last_step = 0").run();
  return totpCode(secret);
}
const setUntil = (value: string) => s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "partner_key_login_until", value });
const insertAgent = async (name: string, key: string, email: string, status = "approved") =>
  Number(s.db.query("INSERT INTO agents (name, contact, email, ref_code, status, secret_hash, created_at) VALUES (?, '', ?, ?, ?, ?, ?)").run(name, email, `T${Math.random().toString(36).slice(2, 8)}`, status, await Bun.password.hash(key), Date.now()).lastInsertRowid);

/** First login with the old key as the password → new password → bind the authenticator. Returns the TOTP secret. */
async function firstLogin(jar: Jar, identity: "agent" | "wholesaler", login: string, oldKey: string, newPassword: string, headers: Record<string, string> = {}): Promise<string> {
  const first = await callH("authLogin", { identity, login, password: oldKey }, { jar, headers });
  expect(first.ok).toBe(true);
  expect(first.setup).toBe("password");
  const pw = await callH("authSetPassword", { password: newPassword }, { jar, headers });
  expect(pw.ok).toBe(true);
  expect(pw.setup).toBe("totp");
  const secret = secretOf(pw.setupTotp.otpauthUrl);
  expect((await callH("authConfirmTotp", { code: freshCode(secret) }, { jar, headers })).ok).toBe(true);
  return secret;
}

beforeAll(async () => {
  s = await startServer({ SA_RATE_LIMIT_MAX: "200" });
  parentId = await insertAgent("一级P", PARENT_KEY, PARENT_EMAIL);
  await insertAgent("另一个一级", OTHER_PARENT_KEY, "other-parent@example.com");
  s.db.query("INSERT INTO wholesalers (name, contact, api_key, api_key_hash, created_at, updated_at) VALUES ('批发P', ?, ?, '', ?, ?)").run(WH_CONTACT, WH_KEY, Date.now(), Date.now());
}, 30_000);
afterAll(async () => {
  await s?.stop();
});

describe("sub-partner login email", () => {
  const childJar = newJar();
  let child: { childId: number; plainKey: string };
  const CHILD_EMAIL = "child-p@example.com";
  const CHILD_PW = "child-password-123";

  test("creating a sub-partner needs a valid email no other partner has", async () => {
    const none = await s.call("agentCreateChild", { secretKey: PARENT_KEY, name: "二级P" });
    expect(none.ok).toBe(false);
    expect(none.reason).toStartWith("email_required");
    const bad = await s.call("agentCreateChild", { secretKey: PARENT_KEY, name: "二级P", email: "not-an-email" });
    expect(bad.reason).toStartWith("email_invalid");
    const taken = await s.call("agentCreateChild", { secretKey: PARENT_KEY, name: "二级P", email: PARENT_EMAIL.toUpperCase() });
    expect(taken.reason).toStartWith("email_taken");
    expect((s.db.query("SELECT COUNT(*) n FROM agent_children WHERE parent_agent_id = ?").get(parentId) as any).n).toBe(0);
  });

  test("with an email the sub-partner is created, and the email is stored and audited", async () => {
    child = await s.call("agentCreateChild", { secretKey: PARENT_KEY, name: "二级P", contact: "tg @kid", email: ` ${CHILD_EMAIL} ` });
    expect(child.ok).toBe(true);
    expect(child.plainKey.length).toBeGreaterThan(8);
    expect((s.db.query("SELECT email FROM agents WHERE id = ?").get(child.childId) as any).email).toBe(CHILD_EMAIL);
    const audit = s.db.query("SELECT detail_json FROM audit_log WHERE action = 'agent_child.created' AND target = ?").get(`agent:${child.childId}`) as any;
    expect(JSON.parse(audit.detail_json).email).toBe(CHILD_EMAIL);
    const list = await s.call("agentListChildren", { secretKey: PARENT_KEY });
    expect(list.children.find((c: any) => c.id === child.childId)).toMatchObject({ email: CHILD_EMAIL, emailLocked: false });
  });

  test("the sub-partner logs in on the partner page: old key once, then password + authenticator", async () => {
    const secret = await firstLogin(childJar, "agent", CHILD_EMAIL, child.plainKey, CHILD_PW);
    expect((await callH("authLogout", {}, { jar: childJar })).ok).toBe(true);
    const step1 = await callH("authLogin", { identity: "agent", login: CHILD_EMAIL, password: CHILD_PW }, { jar: childJar });
    expect(step1.needsTotp).toBe(true);
    const ok = await callH("authLogin", { identity: "agent", login: CHILD_EMAIL, password: CHILD_PW, totp: freshCode(secret) }, { jar: childJar });
    expect(ok.ok).toBe(true);
    const portal = await callH("agentPortalLogin", {}, { jar: childJar });
    expect(portal.ok).toBe(true);
    expect(portal.agent.name).toBe("二级P");
  });

  test("once the sub-partner has a password, the parent can no longer change its email", async () => {
    const list = await s.call("agentListChildren", { secretKey: PARENT_KEY });
    expect(list.children.find((c: any) => c.id === child.childId).emailLocked).toBe(true);
    const r = await s.call("agentSetChildEmail", { secretKey: PARENT_KEY, childId: child.childId, email: "new-child@example.com" });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("email_locked");
  });

  test("leaving the partner center ends the session: the cookie no longer opens the partner portal", async () => {
    expect((await callH("agentPortalLogin", {}, { jar: childJar })).ok).toBe(true);
    const cookie = childJar.cookie;
    const out = await rawH("authLogout", {}, { jar: childJar });
    expect(out.headers.get("set-cookie") || "").toMatch(/Max-Age=0/);
    expect(childJar.cookie).toBe("");
    // the old cookie (e.g. copied before) is dead on the server, not only in the browser
    const replay = await callH("agentPortalLogin", {}, { jar: { cookie } });
    expect(replay.ok).toBe(false);
    expect(replay.reason).toStartWith("not_logged_in");
    expect((await callH("authMe", {}, { jar: { cookie } })).ok).toBe(false);
  });

  test("an old sub-partner without an email: the parent adds one (audited), may fix it before the first login, others cannot", async () => {
    const legacyKey = "legacy-child-key-0001";
    const legacyId = await insertAgent("老二级", legacyKey, "");
    s.db.query("INSERT INTO agent_children (parent_agent_id, child_agent_id, share_percent, created_at) VALUES (?, ?, '5', ?)").run(parentId, legacyId, Date.now());
    expect((await s.call("agentListChildren", { secretKey: PARENT_KEY })).children.find((c: any) => c.id === legacyId).email).toBe("");
    // without an email there is no password login
    expect((await callH("authLogin", { identity: "agent", login: "legacy-child@example.com", password: legacyKey })).ok).toBe(false);
    expect((await s.call("agentSetChildEmail", { secretKey: OTHER_PARENT_KEY, childId: legacyId, email: "legacy-child@example.com" })).reason).toBe("not_your_child");
    expect((await s.call("agentSetChildEmail", { secretKey: PARENT_KEY, childId: legacyId, email: CHILD_EMAIL })).reason).toStartWith("email_taken");
    expect((await s.call("agentSetChildEmail", { secretKey: PARENT_KEY, childId: legacyId, email: "oops@" })).reason).toStartWith("email_invalid");
    expect(await s.call("agentSetChildEmail", { secretKey: PARENT_KEY, childId: legacyId, email: "legacy-typo@example.com" })).toEqual({ ok: true, reason: "saved" });
    expect(await s.call("agentSetChildEmail", { secretKey: PARENT_KEY, childId: legacyId, email: "legacy-child@example.com" })).toEqual({ ok: true, reason: "saved" });
    const audit = s.db.query("SELECT operator_id, before_json, after_json FROM audit_log WHERE action = 'agent_child.email_set' AND target = ? ORDER BY id DESC").get(`agent:${legacyId}`) as any;
    expect(audit.operator_id).toBe(String(parentId));
    expect(JSON.parse(audit.before_json).email).toBe("legacy-typo@example.com");
    expect(JSON.parse(audit.after_json).email).toBe("legacy-child@example.com");
    // now the old key works once as the first password
    const first = await callH("authLogin", { identity: "agent", login: "legacy-child@example.com", password: legacyKey }, { jar: newJar() });
    expect(first.setup).toBe("password");
  });

  test("the owner sets a partner's login email in the partner profile; invalid and taken ones are refused", async () => {
    const id = await insertAgent("没邮箱的合作伙伴", "no-email-agent-key-01", "");
    s.db.query("UPDATE agents SET contact = 'qq 123', notes = '老客户' WHERE id = ?").run(id);
    const base = { apiKey: OWNER_KEY, id, name: "没邮箱的合作伙伴", contact: "qq 123", notes: "老客户" };
    expect((await s.call("adminUpsertAgent", { ...base, email: "bad@" })).reason).toStartWith("email_invalid");
    expect((await s.call("adminUpsertAgent", { ...base, email: PARENT_EMAIL })).reason).toStartWith("email_taken");
    const ok = await s.call("adminUpsertAgent", { ...base, email: "owner-set@example.com" });
    expect(ok.ok).toBe(true);
    const row = s.db.query("SELECT email, contact, notes, status FROM agents WHERE id = ?").get(id) as any;
    expect(row).toEqual({ email: "owner-set@example.com", contact: "qq 123", notes: "老客户", status: "approved" });
    const audit = s.db.query("SELECT detail_json, after_json FROM audit_log WHERE action = 'agent.updated' AND target = ? ORDER BY id DESC").get(`agent:${id}`) as any;
    expect(JSON.parse(audit.detail_json).email).toBe("owner-set@example.com");
    expect(audit.after_json).not.toContain(OWNER_KEY); // the key is never copied into the audit row
    // leaving the email out keeps it
    expect((await s.call("adminUpsertAgent", base)).ok).toBe(true);
    expect((s.db.query("SELECT email FROM agents WHERE id = ?").get(id) as any).email).toBe("owner-set@example.com");
  });
});

describe("web key login end date (partner_key_login_until)", () => {
  test("Beijing midnight is the cut-off; only real dates or empty are accepted", () => {
    expect(keyLoginClosedAt("2026-11-06", Date.parse("2026-11-05T15:59:59Z"))).toBe(false);
    expect(keyLoginClosedAt("2026-11-06", Date.parse("2026-11-05T16:00:00Z"))).toBe(true);
    expect(keyLoginClosedAt("", Date.parse("2099-01-01T00:00:00Z"))).toBe(false);
    expect(validKeyLoginUntil("2026-11-06")).toBe(true);
    expect(validKeyLoginUntil("")).toBe(true);
    for (const bad of ["2026-02-30", "2026-13-01", "11/06/2026", "2026-1-6", "soon"]) expect(validKeyLoginUntil(bad)).toBe(false);
  });

  test("the owner edits the date; bad values are refused; no row means 2026-11-06", async () => {
    for (const bad of ["2026-02-30", "11/06/2026", "tomorrow"]) {
      const r = await setUntil(bad);
      expect(r.ok).toBe(false);
      expect(r.reason).toStartWith("setting_invalid");
    }
    expect((await setUntil(" 2099-01-01 ")).ok).toBe(true);
    expect((s.db.query("SELECT value FROM settings WHERE key = 'partner_key_login_until'").get() as any).value).toBe("2099-01-01");
    expect(await s.call("authKeyLoginInfo", {})).toEqual({ ok: true, reason: "ok", until: "2099-01-01", open: true });
    s.db.query("DELETE FROM settings WHERE key = 'partner_key_login_until'").run();
    const def = await s.call("authKeyLoginInfo", {});
    expect(def.until).toBe("2026-11-06");
    expect(def.open).toBe(Date.now() < Date.parse("2026-11-06T00:00:00+08:00"));
    expect((await setUntil("")).ok).toBe(true);
    expect(await s.call("authKeyLoginInfo", {})).toEqual({ ok: true, reason: "ok", until: "", open: true });
  });

  test("before the date: the partner key and the wholesaler key still open the web portal", async () => {
    expect((await setUntil("2099-01-01")).ok).toBe(true);
    expect((await callH("agentPortalLogin", { secretKey: PARENT_KEY }, { headers: BROWSER })).ok).toBe(true);
    expect((await callH("wholesalerGetBalance", { wholesalerKey: WH_KEY }, { headers: BROWSER })).ok).toBe(true);
  });

  test("from the date on: web key logins are refused with the reason", async () => {
    expect((await setUntil("2026-01-01")).ok).toBe(true);
    expect((await s.call("authKeyLoginInfo", {})).open).toBe(false);
    const agent = await callH("agentPortalLogin", { secretKey: PARENT_KEY }, { headers: BROWSER });
    expect(agent.ok).toBe(false);
    expect(agent.reason).toStartWith("key_login_closed: 从 2026-01-01 起不能再用密钥登录网页");
    // every agent action, not only the login (agents have no machine API)
    expect((await s.call("agentListChildren", { secretKey: PARENT_KEY })).reason).toStartWith("key_login_closed");
    expect((await s.call("agentCreateChild", { secretKey: PARENT_KEY, name: "x", email: "x-closed@example.com" })).reason).toStartWith("key_login_closed");
    // the wholesaler key from a web page (Origin, or Sec-Fetch-Site alone)
    expect((await callH("wholesalerGetBalance", { wholesalerKey: WH_KEY }, { headers: BROWSER })).reason).toStartWith("key_login_closed");
    expect((await callH("wholesalerGetBalance", { wholesalerKey: WH_KEY }, { headers: { "sec-fetch-site": "same-origin" } })).reason).toStartWith("key_login_closed");
    expect((await callH("wholesalerGetProducts", { wholesalerKey: WH_KEY }, { headers: { origin: "https://aiqq.io" } })).reason).toStartWith("key_login_closed");
  });

  test("from the date on: the wholesaler API (machine calls) keeps working", async () => {
    const bal = await s.call("wholesalerGetBalance", { wholesalerKey: WH_KEY });
    expect(bal.ok).toBe(true);
    expect(bal.name).toBe("批发P");
    expect((await s.call("wholesalerGetProducts", { wholesalerKey: WH_KEY })).ok).toBe(true);
    expect((await s.call("wholesalerListOrders", { wholesalerKey: WH_KEY })).ok).toBe(true);
  });

  test("from the date on: a partner without a password still sets one up with the old key, then uses the portal", async () => {
    const key = "late-agent-key-0001";
    const email = "late-agent@example.com";
    await insertAgent("晚来的合作伙伴", key, email);
    const jar = newJar();
    await firstLogin(jar, "agent", email, key, "late-agent-password-1", BROWSER);
    const portal = await callH("agentPortalLogin", {}, { jar, headers: BROWSER });
    expect(portal.ok).toBe(true);
    expect(portal.agent.name).toBe("晚来的合作伙伴");
    // the wholesaler too: its API key is the first password, from the browser
    const wjar = newJar();
    await firstLogin(wjar, "wholesaler", WH_CONTACT, WH_KEY, "wholesaler-password-1", BROWSER);
    const bal = await callH("wholesalerGetBalance", {}, { jar: wjar, headers: BROWSER });
    expect(bal.ok).toBe(true);
    expect(bal.name).toBe("批发P");
  });

  test("an empty value means key login never ends", async () => {
    expect((await setUntil("")).ok).toBe(true);
    expect((await callH("agentPortalLogin", { secretKey: PARENT_KEY }, { headers: BROWSER })).ok).toBe(true);
  });
});

describe("partner status the code does not know ('frozen')", () => {
  const FROZEN_KEY = "frozen-agent-key-0001";
  const FROZEN_EMAIL = "frozen-agent@example.com";
  let frozenId = 0;

  test("a 'frozen' partner cannot log in with the key or by email", async () => {
    frozenId = await insertAgent("被冻结的合作伙伴", FROZEN_KEY, FROZEN_EMAIL, "frozen");
    expect((await s.call("agentPortalLogin", { secretKey: FROZEN_KEY })).ok).toBe(false);
    expect((await callH("authLogin", { identity: "agent", login: FROZEN_EMAIL, password: FROZEN_KEY })).ok).toBe(false);
    const listed = (await s.call("adminListAgents", { apiKey: OWNER_KEY })).agents.find((a: any) => a.id === frozenId);
    expect(listed.status).toBe("frozen");
  });

  test("saving the profile never writes an unknown status back", async () => {
    const base = { apiKey: OWNER_KEY, id: frozenId, name: "被冻结的合作伙伴" };
    expect((await s.call("adminUpsertAgent", { ...base, status: "frozen" })).ok).toBe(true);
    expect((s.db.query("SELECT status FROM agents WHERE id = ?").get(frozenId) as any).status).toBe("frozen");
    expect((await s.call("adminUpsertAgent", { ...base, status: "whatever" })).ok).toBe(true);
    expect((s.db.query("SELECT status FROM agents WHERE id = ?").get(frozenId) as any).status).toBe("frozen");
    const audit = s.db.query("SELECT detail_json FROM audit_log WHERE action = 'agent.updated' AND target = ? ORDER BY id DESC").get(`agent:${frozenId}`) as any;
    expect(JSON.parse(audit.detail_json).statusIgnored).toBe("whatever");
    // a new agent with an unknown status starts disabled
    const created = await s.call("adminUpsertAgent", { apiKey: OWNER_KEY, name: "新合作伙伴", status: "frozen" });
    expect(created.ok).toBe(true);
    expect((s.db.query("SELECT status FROM agents WHERE id = ?").get(created.agentId) as any).status).toBe("disabled");
  });

  test("解冻合作伙伴 (status approved) lets it log in again", async () => {
    expect((await s.call("adminSetAgentStatus", { apiKey: OWNER_KEY, agentId: frozenId, status: "approved" })).ok).toBe(true);
    const portal = await s.call("agentPortalLogin", { secretKey: FROZEN_KEY });
    expect(portal.ok).toBe(true);
    expect(portal.agent.name).toBe("被冻结的合作伙伴");
    const jar = newJar();
    await firstLogin(jar, "agent", FROZEN_EMAIL, FROZEN_KEY, "unfrozen-password-1");
    expect((await callH("agentPortalLogin", {}, { jar })).ok).toBe(true);
  });
});

describe("approving a partner application", () => {
  test("is refused when the email already belongs to another partner", async () => {
    const t = Date.now();
    const email = "dup-approve@example.test";
    s.db.query("INSERT INTO agents (name, contact, email, ref_code, status, secret_hash, created_at) VALUES ('已有合作伙伴', '', ?, '919', 'approved', '', ?)").run(email, t);
    s.db.query("INSERT INTO agent_applications (id, applicant_name, email, contact, status, created_at, updated_at) VALUES ('APP-DUP', '新申请人', ?, '', 'pending', ?, ?)").run(email.toUpperCase(), t, t);
    const r = await s.call("adminApproveAgentApplication", { apiKey: OWNER_KEY, applicationId: "APP-DUP", attributionDays: 30, mode: "random", reason: "测试" });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/^email_taken: /);
    expect((s.db.query("SELECT status FROM agent_applications WHERE id = 'APP-DUP'").get() as any).status).toBe("pending");
  });
});
