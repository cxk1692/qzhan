// L3 账号安全 (2026-10-22): password + TOTP login for the owner, agents and
// wholesalers; HttpOnly session cookie instead of a key in the browser;
// step-up on money / key actions; forced TOTP binding for existing agents.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";
import { totpCode } from "../src/totp";

let s: TestServer;
const OWNER_PW = "owner-password-123";
const AGENT_KEY = "agent-old-secret-0001";
const AGENT_EMAIL = "agent-l3@example.com";
const AGENT_PW = "agent-new-password-1";
const WH_KEY = "wh_plain_key_for_tests_0001";
const WH_CONTACT = "wholesaler-l3@example.com";
let agentId = 0;
let wholesalerId = 0;

// A browser: keeps the sa_session cookie between calls.
type Jar = { cookie: string };
const newJar = (): Jar => ({ cookie: "" });
async function rawC(jar: Jar, action: string, args: Record<string, unknown> = {}): Promise<Response> {
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", ...(jar.cookie ? { cookie: `sa_session=${jar.cookie}` } : {}), "user-agent": "test-browser/1.0" }, body: JSON.stringify({ action, args }) });
  const set = res.headers.get("set-cookie") || "";
  const m = /sa_session=([^;]*);/.exec(set);
  if (m) jar.cookie = /Max-Age=0/.test(set) ? "" : m[1];
  return res;
}
async function callC(jar: Jar, action: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await rawC(jar, action, args);
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
const secretOf = (otpauthUrl: string) => new URL(otpauthUrl).searchParams.get("secret") || "";
// The server burns each used TOTP step (no replay); tests run inside one
// 30 s step, so they reset the burn mark before the next code.
function freshCode(secret: string): string {
  s.db.query("UPDATE auth_credentials SET totp_last_step = 0").run();
  return totpCode(secret);
}
const staleStepUp = (jar: Jar) => {
  // make the session's last TOTP older than the step-up window
  s.db.query("UPDATE sessions SET totp_verified_at = ? WHERE revoked = 0").run(Date.now() - 11 * 60_000);
};

beforeAll(async () => {
  s = await startServer({ SA_RATE_LIMIT_MAX: "12" });
  agentId = Number(s.db.query("INSERT INTO agents (name, contact, email, ref_code, status, secret_hash, created_at) VALUES ('L3 合作伙伴', '', ?, 'L3A', 'approved', ?, ?)").run(AGENT_EMAIL, await Bun.password.hash(AGENT_KEY), Date.now()).lastInsertRowid);
  wholesalerId = Number(s.db.query("INSERT INTO wholesalers (name, contact, api_key, api_key_hash, created_at, updated_at) VALUES ('L3 批发', ?, ?, '', ?, ?)").run(WH_CONTACT, WH_KEY, Date.now(), Date.now()).lastInsertRowid);
}, 30_000);
afterAll(async () => {
  await s?.stop();
});

describe("owner: password + TOTP login, cookie session", () => {
  const jar = newJar();
  let secret = "";

  test("the owner password is set with the owner key only", async () => {
    expect((await s.call("authSetOwnerPassword", { apiKey: "not-the-owner-key", password: OWNER_PW })).ok).toBe(false);
    expect((await s.call("authSetOwnerPassword", { apiKey: OWNER_KEY, password: "short" }).catch((e: Error) => ({ ok: false, reason: e.message }))).ok).toBe(false);
    const r = await s.call("authSetOwnerPassword", { apiKey: OWNER_KEY, password: OWNER_PW });
    expect(r).toEqual({ ok: true, reason: "ok" });
  });

  test("wrong password fails and sets no cookie", async () => {
    const r = await callC(jar, "authLogin", { identity: "owner", login: "owner", password: "wrong-password-1" });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/^bad_login: /);
    expect(jar.cookie).toBe("");
  });

  test("first login sets a cookie and asks to bind TOTP; nothing else is allowed yet", async () => {
    const res = await rawC(jar, "authLogin", { identity: "owner", login: "owner", password: OWNER_PW });
    const set = res.headers.get("set-cookie") || "";
    expect(set).toMatch(/^sa_session=[A-Za-z0-9_-]{40,}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=43200$/);
    const r = (await res.json()).data;
    expect(r.ok).toBe(true);
    expect(r.setup).toBe("totp");
    expect(r.setupTotp.otpauthUrl).toMatch(/^otpauth:\/\/totp\/.*secret=[A-Z2-7]+/);
    secret = secretOf(r.setupTotp.otpauthUrl);
    const me = await callC(jar, "authMe", {});
    expect(me.ok).toBe(true);
    expect(me.identity).toBe("owner");
    expect(me.totpBound).toBe(false);
    expect(me.setup).toBe("totp");
    const blocked = await callC(jar, "adminDashboard", {});
    expect(blocked.ok).toBe(false);
    expect(blocked.reason).toMatch(/^setup_required: /);
    // only the sha256 of the cookie is stored
    expect(s.db.query("SELECT count(*) AS n FROM sessions WHERE id_hash = ?").get(jar.cookie)).toEqual({ n: 0 });
    expect(s.db.query("SELECT ua_summary AS ua FROM sessions WHERE revoked = 0").get()).toEqual({ ua: "test-browser/1.0" });
  });

  test("a wrong code does not bind; the right one does, then the cookie alone drives admin actions", async () => {
    expect((await callC(jar, "authConfirmTotp", { code: "000000" })).ok).toBe(false);
    const ok = await callC(jar, "authConfirmTotp", { code: totpCode(secret) });
    expect(ok).toEqual({ ok: true, reason: "ok" });
    const me = await callC(jar, "authMe", {});
    expect(me.totpBound).toBe(true);
    expect(me.setup).toBe("");
    expect(me.scopes).toContain("orders:refund");
    // no apiKey in the body: the session is the key
    const dash = await callC(jar, "adminDashboard", {});
    expect(dash.ok).toBe(true);
    const keys = await callC(jar, "adminListKeys", {});
    expect(keys.ok).toBe(true);
    expect(keys.keys.some((k: any) => k.keyType === "owner")).toBe(true);
  });

  test("a client cannot forge a sess: token in the body", async () => {
    // the server drops a body-supplied sess: value; without a cookie the key is simply missing
    const res = await s.raw("adminDashboard", { apiKey: `sess:${jar.cookie}` });
    const body: any = await res.json();
    expect(res.status === 400 || body?.data?.ok === false).toBe(true);
  });

  test("maintenance: the logged-in owner previews the real shop, everyone else gets the notice", async () => {
    const { join } = await import("node:path");
    const { rmSync, writeFileSync } = await import("node:fs");
    const flag = join(s.dir, "MAINTENANCE");
    writeFileSync(flag, "");
    await Bun.sleep(3200); // flag is re-read every 3 s
    try {
      expect((await fetch(`${s.url}/`)).status).toBe(503);
      expect((await s.raw("createOrder", {})).status).toBe(503);
      const page = await fetch(`${s.url}/`, { headers: { cookie: `sa_session=${jar.cookie}` } });
      expect(page.status).toBe(200);
      expect(page.headers.get("cache-control")).toBe("private, no-store");
      expect((await rawC(jar, "createOrder", {})).status).not.toBe(503); // reaches the handler (400: empty order)
      // a forged or half-set-up cookie does not open the shop
      expect((await fetch(`${s.url}/`, { headers: { cookie: "sa_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } })).status).toBe(503);
    } finally {
      rmSync(flag);
    }
    await Bun.sleep(3200);
  }, 15_000);

  test("logout clears the cookie and the session", async () => {
    const res = await rawC(jar, "authLogout", {});
    expect(res.headers.get("set-cookie")).toMatch(/Max-Age=0/);
    expect(jar.cookie).toBe("");
    expect((await callC(jar, "authMe", {})).ok).toBe(false);
  });

  test("after binding, login needs the TOTP: missing, wrong, replayed, then right", async () => {
    const noCode = await callC(jar, "authLogin", { identity: "owner", login: "owner", password: OWNER_PW });
    expect(noCode.ok).toBe(false);
    expect(noCode.needsTotp).toBe(true);
    expect(noCode.reason).toMatch(/^totp_required: /);
    const bad = await callC(jar, "authLogin", { identity: "owner", login: "owner", password: OWNER_PW, totp: "123456" });
    expect(bad.ok).toBe(false);
    expect(bad.reason).toMatch(/^bad_totp: /);
    expect(jar.cookie).toBe("");
    const code = freshCode(secret);
    const good = await callC(jar, "authLogin", { identity: "owner", login: "owner", password: OWNER_PW, totp: code });
    expect(good.ok).toBe(true);
    expect(good.setup).toBe("");
    expect(jar.cookie).not.toBe("");
    const other = newJar();
    const replay = await callC(other, "authLogin", { identity: "owner", login: "owner", password: OWNER_PW, totp: code });
    expect(replay.ok).toBe(false);
    expect(replay.reason).toMatch(/^bad_totp: /);
    // the same fresh code sent twice at once: only one of the two logs in
    const next = freshCode(secret);
    const [a, b] = [newJar(), newJar()];
    const both = await Promise.all([a, b].map((j) => callC(j, "authLogin", { identity: "owner", login: "owner", password: OWNER_PW, totp: next })));
    expect(both.filter((r) => r.ok).length).toBeLessThanOrEqual(1);
    for (const j of [a, b]) if (j.cookie) await callC(j, "authLogout", {});
  });

  test("step-up: a refund / 确认付款 from the browser needs a TOTP within 10 minutes", async () => {
    const o = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234" });
    expect(o.ok).toBe(true);
    staleStepUp(jar);
    const refused = await callC(jar, "confirmPaid", { orderId: o.order.id, source: "admin" });
    expect(refused.ok).toBe(false);
    expect(refused.reason).toMatch(/^step_up_required: /);
    expect((await callC(jar, "refundOrder", { orderId: o.order.id, secondConfirm: true })).reason).toMatch(/^step_up_required: /);
    // a receiving-address setting is a step-up action too; an ordinary one is not
    expect((await callC(jar, "adminUpdateSetting", { key: "usdt_address", value: "TXabc" })).reason).toMatch(/^step_up_required: /);
    expect((await callC(jar, "adminUpdateSetting", { key: "nudge_cooldown_hours", value: "2" })).ok).toBe(true);
    expect((await callC(jar, "authStepUp", { code: "000000" })).ok).toBe(false);
    const up = await callC(jar, "authStepUp", { code: freshCode(secret) });
    expect(up.ok).toBe(true);
    expect(up.validUntil).toBeGreaterThan(Date.now());
    const confirmed = await callC(jar, "confirmPaid", { orderId: o.order.id, source: "admin" });
    expect(confirmed.ok).toBe(true);
    // the explicit owner key (jobs, AI keys) is not a browser: no step-up
    const o2 = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234" });
    expect((await s.call("confirmPaid", { orderId: o2.order.id, source: "admin", apiKey: OWNER_KEY })).ok).toBe(true);
  });

  test("logout-all revokes every device", async () => {
    const second = newJar();
    const r = await callC(second, "authLogin", { identity: "owner", login: "owner", password: OWNER_PW, totp: freshCode(secret) });
    expect(r.ok).toBe(true);
    expect((await callC(second, "authMe", {})).ok).toBe(true);
    const all = await callC(jar, "authLogoutAll", {});
    expect(all.ok).toBe(true);
    expect(all.revoked).toBe(2);
    expect((await callC(second, "authMe", {})).ok).toBe(false);
    expect((await callC(second, "adminDashboard", {})).ok).toBe(false);
    expect(jar.cookie).toBe("");
  });

  test("the owner resets their own TOTP with the owner key typed twice", async () => {
    expect((await s.call("authResetOwnerTotp", { apiKey: OWNER_KEY, confirmKey: "" })).ok).toBe(false);
    expect((await s.call("authResetOwnerTotp", { apiKey: OWNER_KEY, confirmKey: OWNER_KEY })).ok).toBe(true);
    const r = await callC(jar, "authLogin", { identity: "owner", login: "owner", password: OWNER_PW });
    expect(r.ok).toBe(true);
    expect(r.setup).toBe("totp");
    secret = secretOf(r.setupTotp.otpauthUrl);
    expect((await callC(jar, "authConfirmTotp", { code: totpCode(secret) })).ok).toBe(true);
    const audit = s.db.query("SELECT count(*) AS n FROM audit_log WHERE action = 'auth.owner_totp_reset'").get() as { n: number };
    expect(audit.n).toBe(1);
  });

  test("session settings are registered and validated", async () => {
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "auth_session_hours", value: "0" })).ok).toBe(false);
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "auth_step_up_minutes", value: "90" })).ok).toBe(false);
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "auth_session_hours", value: "2" })).ok).toBe(true);
    const fresh = newJar();
    const res = await rawC(fresh, "authLogin", { identity: "owner", login: "owner", password: OWNER_PW, totp: freshCode(secret) });
    expect(res.headers.get("set-cookie")).toMatch(/Max-Age=7200/);
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "auth_session_hours", value: "12" })).ok).toBe(true);
  });
});

describe("partners and wholesalers: forced password + TOTP at first login", () => {
  const jar = newJar();
  let secret = "";

  test("an existing partner logs in once with the old key, then must set a password and bind TOTP", async () => {
    expect((await callC(jar, "authLogin", { identity: "agent", login: AGENT_EMAIL, password: "not-the-key" })).ok).toBe(false);
    const r = await callC(jar, "authLogin", { identity: "agent", login: AGENT_EMAIL, password: AGENT_KEY });
    expect(r.ok).toBe(true);
    expect(r.setup).toBe("password");
    expect(jar.cookie).not.toBe("");
    const blocked = await callC(jar, "agentListChildren", {});
    expect(blocked.ok).toBe(false);
    expect(blocked.reason).toMatch(/^setup_required: /);
    expect((await callC(jar, "authSetupTotp", {})).ok).toBe(false);
    const pw = await callC(jar, "authSetPassword", { password: AGENT_PW });
    expect(pw.ok).toBe(true);
    expect(pw.setup).toBe("totp");
    secret = secretOf(pw.setupTotp.otpauthUrl);
    expect((await callC(jar, "agentListChildren", {})).reason).toMatch(/^setup_required: /);
    expect((await callC(jar, "authConfirmTotp", { code: totpCode(secret) })).ok).toBe(true);
    const me = await callC(jar, "authMe", {});
    expect(me).toMatchObject({ ok: true, identity: "agent", name: "L3 合作伙伴", login: AGENT_EMAIL, totpBound: true, setup: "", scopes: ["agent"] });
    // cookie-only agent action
    const list = await callC(jar, "agentListChildren", {});
    expect(list.ok).toBe(true);
    // the old secret key still works without a cookie (links, jobs)
    expect((await s.call("agentListChildren", { secretKey: AGENT_KEY })).ok).toBe(true);
  });

  test("from then on the partner logs in with the password + TOTP; the old key is not a password", async () => {
    await callC(jar, "authLogout", {});
    expect((await callC(jar, "authLogin", { identity: "agent", login: AGENT_EMAIL, password: AGENT_KEY })).ok).toBe(false);
    const need = await callC(jar, "authLogin", { identity: "agent", login: AGENT_EMAIL, password: AGENT_PW });
    expect(need.needsTotp).toBe(true);
    const r = await callC(jar, "authLogin", { identity: "agent", login: AGENT_EMAIL.toUpperCase(), password: AGENT_PW, totp: freshCode(secret) });
    expect(r.ok).toBe(true);
    expect(r.setup).toBe("");
  });

  test("a partner session never counts as the owner", async () => {
    const r = await callC(jar, "adminDashboard", {});
    expect(r.ok).toBe(false);
  });

  test("the admin resets a partner's TOTP: sessions are revoked, next login binds again, audited", async () => {
    expect((await s.call("authAdminResetTotp", { apiKey: OWNER_KEY, identity: "agent", id: 999999 })).ok).toBe(false);
    const r = await s.call("authAdminResetTotp", { apiKey: OWNER_KEY, identity: "agent", id: agentId, reason: "换手机" });
    expect(r.ok).toBe(true);
    expect((await callC(jar, "authMe", {})).ok).toBe(false);
    const again = await callC(jar, "authLogin", { identity: "agent", login: AGENT_EMAIL, password: AGENT_PW });
    expect(again.ok).toBe(true);
    expect(again.setup).toBe("totp");
    secret = secretOf(again.setupTotp.otpauthUrl);
    expect((await callC(jar, "authConfirmTotp", { code: totpCode(secret) })).ok).toBe(true);
    const audit = s.db.query("SELECT detail_json AS d FROM audit_log WHERE action = 'auth.totp_reset_by_admin' AND target = ?").get(`agent:${agentId}`) as { d: string };
    expect(JSON.parse(audit.d).reason).toBe("换手机");
  });

  test("a wholesaler logs in with its contact email and old key, then sets up like a partner", async () => {
    const w = newJar();
    const r = await callC(w, "authLogin", { identity: "wholesaler", login: WH_CONTACT, password: WH_KEY });
    expect(r.ok).toBe(true);
    expect(r.setup).toBe("password");
    expect((await callC(w, "wholesalerGetBalance", {})).reason).toMatch(/^setup_required: /);
    const pw = await callC(w, "authSetPassword", { password: "wholesaler-pw-0001" });
    expect(pw.setup).toBe("totp");
    expect((await callC(w, "authConfirmTotp", { code: totpCode(secretOf(pw.setupTotp.otpauthUrl)) })).ok).toBe(true);
    const bal = await callC(w, "wholesalerGetBalance", {});
    expect(bal.ok).toBe(true);
    expect((await callC(w, "authMe", {})).identity).toBe("wholesaler");
    expect(wholesalerId).toBeGreaterThan(0);
  });
});

describe("rate limit", () => {
  test("wrong passwords from one IP are cut off with 429", async () => {
    const jar = newJar();
    let status = 200;
    for (let i = 0; i < 40 && status !== 429; i++) {
      status = (await rawC(jar, "authLogin", { identity: "owner", login: "owner", password: `guess-${i}-xxxxxx` })).status;
    }
    expect(status).toBe(429);
  });
});
