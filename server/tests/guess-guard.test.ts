// 防猜密码 (2026-11-09, after the attack on another 发卡 shop): the per-IP limit alone let an attacker who rotates
// addresses guess forever. Now: one account locks after 5 wrong logins, the site pauses new logins after 40, a
// browser that logged in before still gets in; one email / order locks after 10 wrong 查单密码, the site goes strict
// after 200; the actions that check a 查单密码 without any limit are limited; 100 guesses sent at once are counted
// before they run. docs/refactor/guess-guard-2026-11-09.md
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";
import { totpCode } from "../src/totp";
import { GuessGuard, HitWindow, deviceFor, limitsFromEnv, loginAccount, lookupTargets, makeDeviceToken, type Outcome } from "../src/core/guess_guard";

const FAIL: Outcome = { ipFailed: true, loginFailed: true, loginOk: false, wrongSecret: true };
const OK: Outcome = { ipFailed: false, loginFailed: false, loginOk: true, wrongSecret: false };
const small = (over: Partial<ReturnType<typeof limitsFromEnv>> = {}) => ({ ...limitsFromEnv({}), ...over });

describe("the guard itself", () => {
  test("a window forgets old hits and gives back one reservation", () => {
    const w = new HitWindow(1000);
    w.add("a", 0); const s = w.add("a", 500);
    expect(w.count("a", 600)).toBe(2);
    expect(w.count("a", 1200)).toBe(1);
    w.removeOne("a", s);
    expect(w.count("a", 1200)).toBe(0);
  });

  test("one account: the 6th login is refused whatever the address; another account is not", () => {
    const g = new GuessGuard(small());
    for (let i = 0; i < 5; i++) {
      const t = g.begin({ ipKey: `authLogin|10.0.0.${i}`, reserveIp: true, login: { account: "owner:owner", device: "" } });
      expect(t.refusal).toBeNull();
      t.settle(FAIL); t.end();
    }
    const sixth = g.begin({ ipKey: "authLogin|10.0.0.99", reserveIp: true, login: { account: "owner:owner", device: "" } });
    expect(sixth.refusal).toEqual({ login: expect.stringMatching(/^account_locked: /) });
    expect(g.begin({ ipKey: "authLogin|10.0.0.99", reserveIp: true, login: { account: "promoter:a@b.c", device: "" } }).refusal).toBeNull();
  });

  test("a browser that logged in before still gets in, with its own limit", () => {
    const g = new GuessGuard(small({ loginDeviceMax: 2 }));
    for (let i = 0; i < 5; i++) { const t = g.begin({ ipKey: "", reserveIp: false, login: { account: "owner:owner", device: "" } }); t.settle(FAIL); t.end(); }
    expect(g.begin({ ipKey: "", reserveIp: false, login: { account: "owner:owner", device: "" } }).refusal).not.toBeNull();
    for (let i = 0; i < 2; i++) { const t = g.begin({ ipKey: "", reserveIp: false, login: { account: "owner:owner", device: "dev1" } }); expect(t.refusal).toBeNull(); t.settle(FAIL); t.end(); }
    expect(g.begin({ ipKey: "", reserveIp: false, login: { account: "owner:owner", device: "dev1" } }).refusal).not.toBeNull();
  });

  test("the whole site: after 40 wrong logins on any accounts new logins pause", () => {
    const g = new GuessGuard(small());
    for (let i = 0; i < 40; i++) { const t = g.begin({ ipKey: "", reserveIp: false, login: { account: `agent:x${i}@e.com`, device: "" } }); expect(t.refusal).toBeNull(); t.settle(FAIL); t.end(); }
    expect(g.begin({ ipKey: "", reserveIp: false, login: { account: "owner:owner", device: "" } }).refusal).toEqual({ login: expect.stringMatching(/^login_paused: /) });
    expect(g.begin({ ipKey: "", reserveIp: false, login: { account: "owner:owner", device: "trusted" } }).refusal).toBeNull();
  });

  test("guesses still running count: 20 at once on one account, only 5 run", () => {
    const g = new GuessGuard(small());
    const tickets = Array.from({ length: 20 }, (_, i) => g.begin({ ipKey: `authLogin|10.1.0.${i}`, reserveIp: true, login: { account: "owner:owner", device: "" } }));
    expect(tickets.filter((t) => !t.refusal).length).toBe(5);
    for (const t of tickets) { t.settle(FAIL); t.end(); }
  });

  test("a success gives the reservations back and clears the account", () => {
    const g = new GuessGuard(small());
    for (let i = 0; i < 4; i++) { const t = g.begin({ ipKey: "", reserveIp: false, login: { account: "owner:owner", device: "" } }); t.settle(FAIL); t.end(); }
    const ok = g.begin({ ipKey: "", reserveIp: false, login: { account: "owner:owner", device: "" } });
    ok.settle(OK); ok.end();
    expect(g.loginAccounts.count("owner:owner")).toBe(0);
  });

  test("查单: one email or order locks after 10 wrong; strict mode only stops addresses that already guessed wrong", () => {
    const g = new GuessGuard(small({ lookupSiteMax: 12 }));
    for (let i = 0; i < 10; i++) { const t = g.begin({ ipKey: "", reserveIp: false, lookup: { targets: ["e:v@x.com", "o:sa-1"], ip: `10.2.0.${i}` } }); expect(t.refusal).toBeNull(); t.settle(FAIL); t.end(); }
    expect(g.begin({ ipKey: "", reserveIp: false, lookup: { targets: ["e:v@x.com"], ip: "10.2.1.1" } }).refusal).toEqual({ http429: expect.stringContaining("1 小时") });
    expect(g.begin({ ipKey: "", reserveIp: false, lookup: { targets: ["o:sa-1"], ip: "10.2.1.1" } }).refusal).not.toBeNull();
    for (let i = 0; i < 2; i++) { const t = g.begin({ ipKey: "", reserveIp: false, lookup: { targets: [`e:other${i}@x.com`], ip: `10.3.0.${i}` } }); t.settle(FAIL); t.end(); }
    expect(g.begin({ ipKey: "", reserveIp: false, lookup: { targets: ["e:fresh@x.com"], ip: "10.3.0.0" } }).refusal).toEqual({ http429: expect.stringContaining("错过一次") });
    expect(g.begin({ ipKey: "", reserveIp: false, lookup: { targets: ["e:fresh@x.com"], ip: "10.9.9.9" } }).refusal).toBeNull();
    // the order page asks for normal and GPT orders at once: in strict mode the second is not refused because of the first
    const a = g.begin({ ipKey: "", reserveIp: false, lookup: { targets: ["e:busy@x.com"], ip: "10.8.8.8" } });
    const b = g.begin({ ipKey: "", reserveIp: false, lookup: { targets: ["e:busy@x.com"], ip: "10.8.8.8" } });
    expect([a.refusal, b.refusal]).toEqual([null, null]);
  });

  test("the trusted-browser cookie: right account only, not tampered, not too old", () => {
    const key = Buffer.alloc(32, 7);
    const tok = makeDeviceToken(key, "owner:owner", 1_000_000);
    expect(deviceFor(key, `x=1; sa_dev=${tok}`, "owner:owner", 1_000_100)).not.toBe("");
    expect(deviceFor(key, `sa_dev=${tok}`, "promoter:a@b.c", 1_000_100)).toBe("");
    expect(deviceFor(Buffer.alloc(32, 8), `sa_dev=${tok}`, "owner:owner", 1_000_100)).toBe("");
    expect(deviceFor(key, `sa_dev=${tok.slice(0, -2)}xx`, "owner:owner", 1_000_100)).toBe("");
    expect(deviceFor(key, `sa_dev=${tok}`, "owner:owner", 1_000_000 + 181 * 86_400_000)).toBe("");
  });

  test("what a guess is aimed at", () => {
    expect(loginAccount({ identity: "owner", login: " Owner " })).toBe("owner:owner");
    expect(loginAccount({ identity: "owner" })).toBe("");
    expect(lookupTargets({ email: "A@B.com", orderId: "SA-1" })).toEqual(["e:a@b.com", "o:sa-1"]);
    expect(lookupTargets({ currentEmail: "a@b.com", id: "X" })).toEqual(["e:a@b.com", "o:x"]);
  });
});

// ---- through the server ----------------------------------------------------------------------------------
const PASSWORD = "lookup-1234";
const OWNER_PW = "owner-password-123";
let s: TestServer;
let seq = 0;
const ip = () => `198.51.100.${(seq++ % 250) + 1}`;
async function rawAt(at: string, action: string, args: Record<string, unknown>, cookie = ""): Promise<Response> {
  return fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", "x-real-ip": at, "user-agent": "test-browser/1.0", ...(cookie ? { cookie } : {}) }, body: JSON.stringify({ action, args }) });
}
async function callAt(at: string, action: string, args: Record<string, unknown>, cookie = ""): Promise<{ status: number; data: any; body: any }> {
  const res = await rawAt(at, action, args, cookie);
  const body: any = await res.json();
  return { status: res.status, data: body?.data, body };
}
async function place(email = uniqueEmail()): Promise<{ id: string; email: string }> {
  const r = await callAt(ip(), "createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, emailConfirm: email, lookupPassword: PASSWORD, paymentProof: `ALIPAY-${Date.now()}-${Math.random().toString(36).slice(2)}` });
  expect(r.data?.ok).toBe(true);
  return { id: r.data.order.id, email };
}

beforeAll(async () => {
  s = await startServer({ SA_RATE_LIMIT_MAX: "3", SA_LOGIN_ACCOUNT_MAX: "5", SA_LOGIN_SITE_MAX: "1000", SA_LOOKUP_KEY_MAX: "4", SA_LOOKUP_SITE_MAX: "1000" });
}, 30_000);
afterAll(async () => { await s?.stop(); });

describe("查单密码 through the server", () => {
  test("customerCheckPayment answered wrong passwords without any limit; now the same address stops after 3", async () => {
    const o = await place();
    const at = ip();
    for (let i = 0; i < 3; i++) expect((await callAt(at, "customerCheckPayment", { orderId: o.id, email: o.email, lookupPassword: `wrong-${i}` })).data.reason).toBe("order_not_found");
    const fourth = await callAt(at, "customerCheckPayment", { orderId: o.id, email: o.email, lookupPassword: `wrong-x` });
    expect(fourth.status).toBe(429);
  });

  test("one order: wrong passwords from new addresses each time lock it, the right one included", async () => {
    const o = await place();
    for (let i = 0; i < 4; i++) expect((await callAt(ip(), "scOrderPayInfo", { orderId: o.id, email: o.email, lookupPassword: `guess-${i}` })).data.reason).toBe("order_not_found");
    const right = await callAt(ip(), "lookupOrders", { email: o.email, lookupPassword: PASSWORD });
    expect(right.status).toBe(429);
    expect(right.body.message).toContain("1 小时");
    // another customer is not touched
    const other = await place();
    const theirs = await callAt(ip(), "lookupOrders", { email: other.email, lookupPassword: PASSWORD });
    expect(theirs.data.orders.map((x: any) => x.id)).toEqual([other.id]);
  });

  test("a customer who keeps looking with the right password is never locked (empty GPT list is not a wrong guess)", async () => {
    const o = await place();
    for (let i = 0; i < 8; i++) {
      const at = ip();
      expect((await callAt(at, "lookupOrders", { email: o.email, lookupPassword: PASSWORD })).data.orders.length).toBe(1);
      expect((await callAt(at, "lookupGptSubscriptions", { email: o.email, lookupPassword: PASSWORD })).status).toBe(200);
    }
  });

  test("an email with no orders is not a wrong guess for that email", async () => {
    const email = uniqueEmail();
    for (let i = 0; i < 6; i++) expect((await callAt(ip(), "lookupOrders", { email, lookupPassword: `whatever-${i}` })).status).toBe(200);
  });

  test("new orders need a 查单密码 of at least 6 characters", async () => {
    const email = uniqueEmail();
    const r = await callAt(ip(), "createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, emailConfirm: email, lookupPassword: "12345", paymentProof: `ALIPAY-${Date.now()}` });
    expect(r.status).toBe(400);
  });

  test("attemptDirectDeliver no longer says whether an order exists or what state it is in", async () => {
    const o = await place();
    const known = await callAt(ip(), "attemptDirectDeliver", { orderId: o.id });
    const unknown = await callAt(ip(), "attemptDirectDeliver", { orderId: "SA-20990101-NOPE00" });
    expect(known.data).toEqual(unknown.data);
    expect(known.data.status).toBe("");
    expect(s.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'order.illegal_transition_rejected'").get()).toEqual({ n: 0 });
  });

  test("coupon codes: the same address stops after 3 wrong codes", async () => {
    const at = ip();
    for (let i = 0; i < 3; i++) expect((await callAt(at, "previewCoupon", { specId: 1, code: `NOPE${i}`, subtotalYuan: 100 })).data.reason).toBe("not_found");
    expect((await callAt(at, "previewCoupon", { specId: 1, code: "NOPE9", subtotalYuan: 100 })).status).toBe(429);
  });
});

describe("后台登录 through the server", () => {
  let secret = "";
  let deviceCookie = "";
  test("set up the owner: password, authenticator, one full login from this browser", async () => {
    expect((await s.call("authSetOwnerPassword", { apiKey: OWNER_KEY, password: OWNER_PW })).ok).toBe(true);
    const first = await rawAt(ip(), "authLogin", { identity: "owner", login: "owner", password: OWNER_PW });
    const sess = /sa_session=([^;]+);/.exec(first.headers.get("set-cookie") ?? "")![1]!;
    const r = (await first.json()).data;
    secret = new URL(r.setupTotp.otpauthUrl).searchParams.get("secret")!;
    expect((await callAt(ip(), "authConfirmTotp", { code: totpCode(secret) }, `sa_session=${sess}`)).data.ok).toBe(true);
    s.db.query("UPDATE auth_credentials SET totp_last_step = 0").run();
    const full = await rawAt(ip(), "authLogin", { identity: "owner", login: "owner", password: OWNER_PW, totp: totpCode(secret) });
    expect((await full.json()).data.ok).toBe(true);
    const m = /sa_dev=([^;]+);[^,]*HttpOnly/.exec(full.headers.get("set-cookie") ?? "");
    expect(m).not.toBeNull();
    deviceCookie = `sa_dev=${m![1]}`;
  });

  test("5 wrong passwords from 5 addresses lock the owner account for everyone else", async () => {
    for (let i = 0; i < 5; i++) expect((await callAt(ip(), "authLogin", { identity: "owner", login: "owner", password: `guess-${i}-xxxx` })).data.reason).toMatch(/^bad_login: /);
    const sixth = await callAt(ip(), "authLogin", { identity: "owner", login: "owner", password: OWNER_PW });
    expect(sixth.data.ok).toBe(false);
    expect(sixth.data.reason).toMatch(/^account_locked: /);
  });

  test("the owner's own browser still gets in", async () => {
    s.db.query("UPDATE auth_credentials SET totp_last_step = 0").run();
    const r = await callAt(ip(), "authLogin", { identity: "owner", login: "owner", password: OWNER_PW, totp: totpCode(secret) }, deviceCookie);
    expect(r.data.ok).toBe(true);
  });

  test("20 wrong guesses sent at once on another account: at most 5 reach the password check", async () => {
    const email = uniqueEmail();
    s.db.query("INSERT INTO agents (name, contact, email, ref_code, status, secret_hash, created_at) VALUES ('并发测试', '', ?, ?, 'approved', ?, ?)").run(email, `GG${Date.now().toString(36).toUpperCase()}`, await Bun.password.hash("agent-key-xyz-000"), Date.now());
    const all = await Promise.all(Array.from({ length: 20 }, (_, i) => callAt(ip(), "authLogin", { identity: "agent", login: email, password: `burst-${i}` })));
    const checked = all.filter((r) => /^bad_login/.test(r.data?.reason ?? "")).length;
    expect(checked).toBeLessThanOrEqual(5);
    expect(all.filter((r) => /^account_locked/.test(r.data?.reason ?? "")).length).toBeGreaterThanOrEqual(15);
  });
});

describe("the site-wide login pause", () => {
  let s2: TestServer;
  beforeAll(async () => { s2 = await startServer({ SA_LOGIN_SITE_MAX: "4", SA_LOGIN_ACCOUNT_MAX: "100", SA_RATE_LIMIT_MAX: "100" }); }, 30_000);
  afterAll(async () => { await s2?.stop(); });
  test("wrong logins on many accounts pause new logins for all", async () => {
    expect((await s2.call("authSetOwnerPassword", { apiKey: OWNER_KEY, password: OWNER_PW })).ok).toBe(true);
    const at = (i: number) => fetch(`${s2.url}/actions`, { method: "POST", headers: { "content-type": "application/json", "x-real-ip": `203.0.113.${i}` }, body: JSON.stringify({ action: "authLogin", args: { identity: "agent", login: `nobody${i}@example.com`, password: "whatever-123" } }) }).then((r) => r.json() as Promise<any>);
    for (let i = 1; i <= 4; i++) expect((await at(i)).data.reason).toMatch(/^bad_login/);
    const owner = await fetch(`${s2.url}/actions`, { method: "POST", headers: { "content-type": "application/json", "x-real-ip": "203.0.113.200" }, body: JSON.stringify({ action: "authLogin", args: { identity: "owner", login: "owner", password: OWNER_PW } }) }).then((r) => r.json() as Promise<any>);
    expect(owner.data.reason).toMatch(/^login_paused: /);
  });
});
