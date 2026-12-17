// 推广员 L6 (2026-10-27, docs/refactor/phase5-referral.md): switch off = invisible, sign-up limits
// (device / IP once, 「操作频繁」), exclusion with agents, attribution (main site only, last click
// 30 days, an agent always wins), accrual only after delivery + 7-day cooling-off, self-referral and
// high risk excluded, refund reversal / clawback, the payout list (minimum, weekly cap, first payout).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { Ctx } from "../src/space-sdk";
import { advanceCooling, payableAdd } from "../src/core/ledgers";
import { buildWeeklyPayout, confirmOverCap, markLinePaid, payoutLines, payoutSettlementId, payoutWeekKey } from "../src/core/payouts";
import { runWithSite } from "../src/core/site";
import { attachIdentity } from "../src/core/identity";
import { attributeSubOrder, signupRefusal } from "../src/modules/referral";
import { totpCode } from "../src/totp";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
let ctx: Ctx;
const sha = (x: string) => createHash("sha256").update(x).digest("hex");
const setSetting = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
const enable = () => setSetting("referral_enabled", "1");
const disable = () => setSetting("referral_enabled", "0");

// a browser: cookie jar + a chosen client IP (X-Real-IP is what nginx sets)
type Jar = { cookie: string; ip: string };
async function callC(jar: Jar, action: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", "x-real-ip": jar.ip, ...(jar.cookie ? { cookie: `sa_session=${jar.cookie}` } : {}) }, body: JSON.stringify({ action, args }) });
  const set = res.headers.get("set-cookie") || "";
  const m = /sa_session=([^;]*);/.exec(set);
  if (m) jar.cookie = /Max-Age=0/.test(set) ? "" : m[1]!;
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
const jarAt = (ip: string): Jar => ({ cookie: "", ip });

let codeSeq = 0;
async function signUp(jar: Jar, email: string, device: string): Promise<any> {
  const sent = await callC(jar, "referralSendSignupCode", { email, deviceCode: device });
  if (!sent.ok) return sent;
  const code = String(100000 + codeSeq++);
  s.db.query("UPDATE promoter_signup_codes SET code_hash = ? WHERE id = (SELECT MAX(id) FROM promoter_signup_codes WHERE email_norm = ?)").run(sha(`${email.toLowerCase()}|${code}`), email.toLowerCase());
  return callC(jar, "referralSignup", { email, code, password: "promoter-pass-123", deviceCode: device, consent: { adult: true, agreed: true, versions: { referral: "2026-10-24", terms: "2026-10-24", privacy: "2026-10-24" } } });
}
async function adminPromoter(email = uniqueEmail()): Promise<{ id: number; code: string; email: string }> {
  const r = await s.call("adminCreatePromoter", { apiKey: OWNER_KEY, email, name: "测试推广员" });
  expect(r.ok).toBe(true);
  return { id: r.id, code: r.code, email };
}
async function click(code: string): Promise<string> {
  const r = await s.call("recordPromoterClick", { code });
  expect(r.ok).toBe(true);
  return r.token as string;
}
const place = async (extra: Record<string, unknown> = {}) => {
  const email = (extra.email as string) ?? uniqueEmail();
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, emailConfirm: email, lookupPassword: "lookup-1234", paymentProof: `RF-${Math.random()}`, ...extra });
  expect(r.ok).toBe(true);
  return r.order.id as string;
};
const pay = (id: string) => s.call("confirmPaid", { orderId: id, source: "admin", apiKey: OWNER_KEY });
const attr = (id: string) => s.db.query("SELECT * FROM referral_attributions WHERE ref_kind = 'order' AND ref_id = ?").get(id) as any;
const promoterRows = (pid: number) => s.db.query("SELECT kind, cny_fen, state, cooling_until, source_id FROM payables WHERE payee_kind = 'promoter' AND payee_id = ? ORDER BY id").all(String(pid)) as any[];
const addCodes = (n: number) => { const t = Date.now(); for (let i = 0; i < n; i++) s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, ?, ?, 'available', ?)").run(`plain:RF-${t}-${i}`, `RF-${t}-${i}`, t); };

beforeAll(async () => {
  s = await startServer();
  const d = drizzle(s.db);
  ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.exec("DELETE FROM voucher_pools");
  addCodes(40);
}, 60_000);
afterAll(async () => { await s?.stop(); });

describe("switch off = invisible", () => {
  test("defaults: off, rates 5 / 3 / 0 / 0, 7 days, ¥50, ¥2,000; nothing answers and nothing is attributed", async () => {
    const info = await s.call("referralPublicInfo", {});
    expect(info.enabled).toBe(false);
    expect(info.rates).toEqual({ card_code: 5, gpt: 3, open_card: 0, recharge: 0 });
    expect(info.rules).toEqual({ coolingDays: 7, attributionDays: 30, payoutMinYuan: 50, weeklyCapYuan: 2000 });
    expect((await s.call("recordPromoterClick", { code: "ABCDE" })).reason).toStartWith("not_enabled");
    expect((await s.call("referralSendSignupCode", { email: uniqueEmail(), deviceCode: "d-off" })).reason).toStartWith("not_enabled");
    expect((await s.call("referralMe", { promoterKey: "x" })).reason).toStartWith("not_enabled");
    // a promoter exists, but with the switch off an order carrying a (once valid) token is not attributed
    enable();
    const p = await adminPromoter();
    const token = await click(p.code);
    disable();
    const id = await place({ promoterToken: token });
    expect(attr(id)).toBeNull();
    // the storefront's public settings carry the switch (the web hides every entry while it is 0)
    const sf = await s.call("getStorefront", {});
    expect(sf.settings?.referral_enabled ?? "0").toBe("0");
  });
});

describe("sign-up", () => {
  test("email code + password + consent → a 5-character code; each device or IP once, repeats get 「操作频繁」", async () => {
    enable();
    const a = jarAt("10.20.0.1");
    const r = await signUp(a, uniqueEmail(), "dev-signup-1");
    expect(r.ok).toBe(true);
    expect(r.code).toMatch(/^[A-Z0-9]{5}$/);
    expect(r.code).toMatch(/[A-Z]/);
    // same IP, other device → BUSY; same device, other IP → BUSY
    expect((await signUp(jarAt("10.20.0.1"), uniqueEmail(), "dev-signup-2")).reason).toBe("too_frequent: 操作频繁，请稍后再试");
    expect((await signUp(jarAt("10.20.0.2"), uniqueEmail(), "dev-signup-1")).reason).toBe("too_frequent: 操作频繁，请稍后再试");
    // other IP and device → fine
    expect((await signUp(jarAt("10.20.0.3"), uniqueEmail(), "dev-signup-3")).ok).toBe(true);
    // the welcome email went out (black-gold template, logged)
    expect((s.db.query("SELECT COUNT(*) AS n FROM email_logs WHERE template_key = 'referral_welcome'").get() as any).n).toBeGreaterThanOrEqual(2);
    // the reasons are only in the audit log, never shown
    expect((s.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'referral.signup_refused'").get() as any).n).toBeGreaterThanOrEqual(2);
  });

  test("consent is checked on the server; a wrong code fails", async () => {
    const jar = jarAt("10.20.1.1");
    const email = uniqueEmail();
    expect((await callC(jar, "referralSendSignupCode", { email, deviceCode: "dev-c-1" })).ok).toBe(true);
    const noConsent = await callC(jar, "referralSignup", { email, code: "000000", password: "promoter-pass-123", deviceCode: "dev-c-1", consent: { adult: false, agreed: true } });
    expect(noConsent.reason).toStartWith("consent_required");
    const bad = await callC(jar, "referralSignup", { email, code: "000000", password: "promoter-pass-123", deviceCode: "dev-c-1", consent: { adult: true, agreed: true } });
    expect(bad.reason).toStartWith("bad_code");
  });

  test("the same IP may try only a few times an hour", async () => {
    const jar = jarAt("10.20.2.1");
    const results: string[] = [];
    for (let i = 0; i < 6; i++) results.push((await callC(jar, "referralSendSignupCode", { email: uniqueEmail(), deviceCode: `dev-h-${i}` })).reason);
    expect(results.slice(0, 5).every((r) => r === "sent")).toBe(true);
    expect(results[5]).toBe("too_frequent: 操作频繁，请稍后再试");
  });

  test("the device / IP rule as a function (what both steps ask)", () => {
    expect(signupRefusal(ctx, { email: uniqueEmail(), ip: "10.20.0.1", device: "" })).toBe("ip_used");
    expect(signupRefusal(ctx, { email: uniqueEmail(), ip: "", device: "dev-signup-3" })).toBe("device_used");
    expect(signupRefusal(ctx, { email: uniqueEmail(), ip: "10.99.9.9", device: "dev-new" })).toBe("");
  });

  test("partners cannot also be promoters (and the other way round)", async () => {
    const agentEmail = uniqueEmail();
    const agentId = Number(s.db.query("INSERT INTO agents (name, contact, email, ref_code, status, created_at) VALUES ('互斥合作伙伴', '', ?, '931', 'approved', ?)").run(agentEmail, Date.now()).lastInsertRowid);
    attachIdentity(ctx, { email: agentEmail, kind: "agent", refId: agentId });
    expect((await signUp(jarAt("10.20.3.1"), agentEmail, "dev-agent-1")).reason).toBe("too_frequent: 操作频繁，请稍后再试");
    expect(signupRefusal(ctx, { email: agentEmail, ip: "", device: "" })).toBe("agent");
    const admin = await s.call("adminCreatePromoter", { apiKey: OWNER_KEY, email: agentEmail });
    expect(admin.reason).toStartWith("identity_conflict");
    // a promoter's account cannot take the agent identity either (core/identity EXCLUSIVE)
    const p = await adminPromoter();
    const both = attachIdentity(ctx, { email: p.email, kind: "agent", refId: 99999 });
    expect(both.ok).toBe(false);
    expect(both.ok ? "" : both.reason).toStartWith("identity_conflict");
  });

  test("a promoter opened by the admin sets the password with an email code, even behind a used IP / device", async () => {
    const p = await adminPromoter();
    expect(signupRefusal(ctx, { email: p.email, ip: "10.20.0.1", device: "dev-signup-1" })).toBe("");
    const r = await signUp(jarAt("10.20.0.1"), p.email, "dev-signup-1");
    expect(r.ok).toBe(true);
    expect(r.code).toBe(p.code);
    expect((s.db.query("SELECT password_hash FROM auth_credentials WHERE identity_kind = 'promoter' AND identity_id = ?").get(String(p.id)) as any).password_hash).not.toBe("");
  });
});

describe("login and the promoter page", () => {
  test("email + password → bind the authenticator → the page; the payout account waits 24 h", async () => {
    enable();
    const jar = jarAt("10.30.0.1");
    const email = uniqueEmail();
    expect((await signUp(jar, email, "dev-login-1")).ok).toBe(true);
    const login = await callC(jar, "authLogin", { identity: "promoter", login: email, password: "promoter-pass-123" });
    expect(login.ok).toBe(true);
    expect(login.setup).toBe("totp");
    expect((await callC(jar, "referralMe", {})).reason).toStartWith("setup_required");
    const secret = new URL(login.setupTotp.otpauthUrl).searchParams.get("secret")!;
    expect((await callC(jar, "authConfirmTotp", { code: totpCode(secret) })).ok).toBe(true);
    const me = await callC(jar, "referralMe", {});
    expect(me.ok).toBe(true);
    expect(me.me.link).toEndWith(`/r/${me.me.code}`);
    expect(me.me.account).toBeNull();
    // the payout account: fresh TOTP (just bound), 24 h later, an email to the promoter
    const bad = await callC(jar, "referralSetPayoutAccount", { kind: "usdt_evm", account: "nope" });
    expect(bad.reason).toStartWith("bad_account");
    const set = await callC(jar, "referralSetPayoutAccount", { kind: "alipay", account: "promoter@alipay.test", label: "张三" });
    expect(set.ok).toBe(true);
    expect(set.effectiveAt).toBeGreaterThan(Date.now() + 23 * 3600_000);
    const me2 = await callC(jar, "referralMe", {});
    expect(me2.me.account).toBeNull();
    expect(me2.me.pendingAccount.length).toBe(1);
    // an old step-up is refused
    s.db.query("UPDATE sessions SET totp_verified_at = ? WHERE identity_kind = 'promoter'").run(Date.now() - 11 * 60_000);
    expect((await callC(jar, "referralSetPayoutAccount", { kind: "alipay", account: "x@alipay.test", label: "张三" })).reason).toStartWith("step_up_required");
    // a promoter session is not an agent's or the owner's
    expect((await callC(jar, "adminReferralOverview", {})).ok).toBe(false);
  });
});

describe("attribution", () => {
  test("a valid click on the main site → the order is attributed with the rate of that moment", async () => {
    enable();
    const p = await adminPromoter();
    const id = await place({ promoterToken: await click(p.code) });
    const a = attr(id);
    expect(a.promoter_id).toBe(p.id);
    expect(a.status).toBe("attributed");
    expect(a.category).toBe("card_code");
    expect(a.rate_bp).toBe(500);
    // a bare code (no click token) never counts; nor does an unknown token
    expect(attr(await place({ promoterToken: "sa-ref-not-a-real-token" }))).toBeNull();
    expect(attr(await place({}))).toBeNull();
  });

  test("a partner always wins: the partner's /r/ link on the main site, and the partner's own domain", async () => {
    const p = await adminPromoter();
    s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, link_enabled) VALUES ('归属合作伙伴', '', '932', 'approved', ?, 1)").run(Date.now());
    const ag = await s.call("recordAgentClick", { refCode: "932" });
    expect(ag.ok).toBe(true);
    const id = await place({ agentRef: "932", attributionToken: ag.token, promoterToken: await click(p.code) });
    expect(attr(id)).toBeNull();
    // on an agent's domain: the click is refused and a sub-order is never attributed
    const token = await click(p.code);
    const mainId = await place({});
    const onAgent = runWithSite({ siteId: "agent:7", host: "shop.example", agentId: 7, clue: { promoterToken: token, ip: "", device: "" } }, () => attributeSubOrder(ctx, { kind: "order", id: mainId }));
    expect(onAgent).toBe("agent_site");
    expect(attr(mainId)).toBeNull();
    const onMain = runWithSite({ siteId: "main", host: "aiqq.io", agentId: null, clue: { promoterToken: token, ip: "", device: "" } }, () => attributeSubOrder(ctx, { kind: "order", id: mainId }));
    expect(onMain).toBe("");
    expect(attr(mainId).promoter_id).toBe(p.id);
  });

  test("30 days from the click; the last click (the token the browser holds) decides", async () => {
    const a = await adminPromoter();
    const b = await adminPromoter();
    const tokenA = await click(a.code);
    const tokenB = await click(b.code);
    expect(attr(await place({ promoterToken: tokenB })).promoter_id).toBe(b.id);
    // A's click 29 days ago still counts; once its 30 days are over it does not
    s.db.query("UPDATE promoter_clicks SET created_at = ?, expires_at = ? WHERE promoter_id = ?").run(Date.now() - 29 * 86400_000, Date.now() + 86400_000, a.id);
    expect(attr(await place({ promoterToken: tokenA })).promoter_id).toBe(a.id);
    s.db.query("UPDATE promoter_clicks SET expires_at = ? WHERE promoter_id = ?").run(Date.now() - 1000, a.id);
    expect(attr(await place({ promoterToken: tokenA }))).toBeNull();
    // the click window is 30 days by default
    const c = s.db.query("SELECT created_at, expires_at FROM promoter_clicks WHERE promoter_id = ?").get(b.id) as any;
    expect(Math.round((c.expires_at - c.created_at) / 86400_000)).toBe(30);
  });

  test("a cart: one attribution per sub-order", async () => {
    const p = await adminPromoter();
    const email = uniqueEmail();
    const r = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 2 }], paymentOptionId: 3, email, lookupPassword: "lookup-1234", promoterToken: await click(p.code) });
    expect(r.ok).toBe(true);
    expect(r.orders.length).toBe(2);
    for (const o of r.orders) expect(attr(o.id).promoter_id).toBe(p.id);
  });

  test("a frozen promoter's link stops working", async () => {
    const p = await adminPromoter();
    const token = await click(p.code);
    expect((await s.call("adminSetPromoterStatus", { apiKey: OWNER_KEY, id: p.id, status: "frozen", reason: "测试停用" })).ok).toBe(true);
    expect((await s.call("recordPromoterClick", { code: p.code })).ok).toBe(false);
    expect(attr(await place({ promoterToken: token }))).toBeNull();
    expect((s.db.query("SELECT COUNT(*) AS n FROM email_logs WHERE template_key = 'referral_frozen'").get() as any).n).toBeGreaterThanOrEqual(1);
  });
});

describe("accrual", () => {
  test("paid → pending (待生效); delivered → 7-day cooling-off; then settleable; 5% of what was paid", async () => {
    enable();
    const p = await adminPromoter();
    const id = await place({ promoterToken: await click(p.code) });
    // out of stock: paid, not delivered → pending
    const keep = s.db.query("SELECT id FROM voucher_codes WHERE status = 'available'").all() as any[];
    s.db.exec("UPDATE voucher_codes SET status = 'reserved_test' WHERE status = 'available'");
    await pay(id);
    let rows = promoterRows(p.id);
    const payable = Math.round(Number((s.db.query("SELECT payable_yuan FROM orders WHERE id = ?").get(id) as any).payable_yuan) * 100);
    expect((s.db.query("SELECT status FROM orders WHERE id = ?").get(id) as any).status).toBe("已支付");
    expect(rows).toEqual([{ kind: "referral", cny_fen: Math.floor(payable * 0.05), state: "pending", cooling_until: null, source_id: id }]);
    s.db.exec("UPDATE voucher_codes SET status = 'available' WHERE status = 'reserved_test'");
    expect(keep.length).toBeGreaterThan(0);
    // a fresh order that is delivered at once
    const id2 = await place({ promoterToken: await click(p.code) });
    await pay(id2);
    expect((s.db.query("SELECT status FROM orders WHERE id = ?").get(id2) as any).status).toBe("已交付");
    rows = promoterRows(p.id).filter((r) => r.source_id === id2);
    expect(rows.length).toBe(1);
    expect(rows[0].state).toBe("cooling_off");
    expect(Math.round((rows[0].cooling_until - Date.now()) / 86400_000)).toBe(7);
    expect(attr(id2).status).toBe("accrued");
    // not settleable before the cooling-off ends; the jobs tick moves it when due
    await advanceCooling(ctx);
    expect(promoterRows(p.id).find((r) => r.source_id === id2).state).toBe("cooling_off");
    s.db.query("UPDATE payables SET cooling_until = ? WHERE payee_kind = 'promoter' AND source_id = ?").run(Date.now() - 1, id2);
    await advanceCooling(ctx);
    expect(promoterRows(p.id).find((r) => r.source_id === id2).state).toBe("settleable");
    // agents keep their own cooling days (payable_cooling_days, default 0)
    expect((s.db.query("SELECT value FROM settings WHERE key = 'payable_cooling_days'").get() as any)?.value ?? "0").toBe("0");
  });

  test("self-referral (same email or same device) and risk score ≥ 30 earn nothing; the order itself goes on", async () => {
    const p = await adminPromoter();
    s.db.query("UPDATE promoters SET signup_device = 'dev-self-1' WHERE id = ?").run(p.id);
    const own = await place({ email: p.email, promoterToken: await click(p.code) });
    expect(attr(own).status).toBe("excluded");
    expect(attr(own).reason).toBe("self_email");
    const sameDevice = await place({ deviceCode: "dev-self-1", promoterToken: await click(p.code) });
    expect(attr(sameDevice).reason).toBe("self_device");
    await pay(sameDevice);
    expect((s.db.query("SELECT status FROM orders WHERE id = ?").get(sameDevice) as any).status).toBe("已交付");
    const risky = await place({ promoterToken: await click(p.code) });
    s.db.query("UPDATE orders SET risk_score = 40 WHERE id = ?").run(risky);
    await pay(risky);
    expect(attr(risky).status).toBe("excluded");
    expect(attr(risky).reason).toBe("risk_score");
    expect(promoterRows(p.id)).toEqual([]);
  });

  test("refund before payout: the reverse row nets to zero; after payout: taken back next week (or a debt)", async () => {
    const p = await adminPromoter();
    const id = await place({ promoterToken: await click(p.code) });
    await pay(id);
    expect((await s.call("refundOrder", { orderId: id, apiKey: OWNER_KEY, reason: "测试退款", secondConfirm: true })).ok).toBe(true);
    const rows = promoterRows(p.id);
    expect(rows.map((r) => r.kind)).toEqual(["referral", "reversal"]);
    expect(rows.reduce((t, r) => t + r.cny_fen, 0)).toBe(0);
    expect(new Set(rows.map((r) => r.state))).toEqual(new Set(["cooling_off"]));
    expect(rows[0].cooling_until).toBe(rows[1].cooling_until); // they leave cooling-off together
    expect(attr(id).status).toBe("reversed");

    // paid out first, refunded afterwards → a settleable reverse row; no other income → a debt, not listed
    const q = await adminPromoter();
    const id2 = await place({ promoterToken: await click(q.code) });
    await pay(id2);
    s.db.query("UPDATE payables SET state = 'paid', settlement_id = 'PO-OLD' WHERE payee_kind = 'promoter' AND payee_id = ?").run(String(q.id));
    expect((await s.call("refundOrder", { orderId: id2, apiKey: OWNER_KEY, reason: "打款后退款", secondConfirm: true })).ok).toBe(true);
    const back = promoterRows(q.id).find((r) => r.kind === "reversal");
    expect(back.state).toBe("settleable");
    expect(back.cny_fen).toBeLessThan(0);
    const built = buildWeeklyPayout(ctx, { by: "test" });
    expect(built.lines.find((l) => l.payeeId === String(q.id))).toBeUndefined();
    expect(built.skipped.find((k) => k.payeeId === String(q.id))?.reason).toStartWith("debt");
    expect((s.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'referral.clawback'").get() as any).n).toBeGreaterThanOrEqual(1);
  });
});

describe("the weekly payout list", () => {
  test("below ¥50 rolls over; ¥2,000 weekly cap waits for confirmation; first payout flagged; paid → email", async () => {
    const small = await adminPromoter();
    const big = await adminPromoter();
    const week = payoutWeekKey(Date.now() + 14 * 86400_000); // a week of its own
    const at = Date.now() + 14 * 86400_000;
    const sid = payoutSettlementId(week);
    payableAdd(ctx, { payeeKind: "promoter", payeeId: small.id, kind: "referral", sourceKind: "test", sourceId: "S-1", cnyFen: 4_000, state: "settleable" });
    let built = buildWeeklyPayout(ctx, { by: "test", at });
    expect(built.lines.find((l) => l.payeeId === String(small.id))).toBeUndefined();
    expect(built.skipped.find((k) => k.payeeId === String(small.id))?.reason).toStartWith("below_min");
    payableAdd(ctx, { payeeKind: "promoter", payeeId: small.id, kind: "referral", sourceKind: "test", sourceId: "S-2", cnyFen: 3_000, state: "settleable" });
    payableAdd(ctx, { payeeKind: "promoter", payeeId: big.id, kind: "referral", sourceKind: "test", sourceId: "B-1", cnyFen: 150_000, state: "settleable" });
    payableAdd(ctx, { payeeKind: "promoter", payeeId: big.id, kind: "referral", sourceKind: "test", sourceId: "B-2", cnyFen: 100_000, state: "settleable" });
    built = buildWeeklyPayout(ctx, { by: "test", at });
    const ls = built.lines.find((l) => l.payeeId === String(small.id))!;
    expect(ls.cnyFen).toBe(7_000);
    expect(ls.first).toBe(true);
    const lb = built.lines.find((l) => l.payeeId === String(big.id))!;
    expect(lb.cnyFen).toBe(150_000);
    expect(lb.heldFen).toBe(100_000);
    // the admin action does the same; confirming adds the held part
    expect((await s.call("adminConfirmPayoutOverCap", { apiKey: OWNER_KEY, settlementId: sid, payeeKind: "promoter", payeeId: String(big.id) })).addedFen).toBe(100_000);
    expect(payoutLines(ctx, sid).find((l) => l.payeeId === String(big.id))!.cnyFen).toBe(250_000);
    expect(confirmOverCap(ctx, sid, "promoter", String(big.id), "test").ok).toBe(false); // nothing held any more
    // paid: the payables are paid, an email to the promoter, a second click does nothing
    const paid = await s.call("adminMarkPayoutLinePaid", { apiKey: OWNER_KEY, settlementId: sid, payeeKind: "promoter", payeeId: String(small.id) });
    expect(paid.ok).toBe(true);
    expect((await markLinePaid(ctx, sid, "promoter", String(small.id), "test")).ok).toBe(false);
    expect(promoterRows(small.id).every((r) => r.state === "paid")).toBe(true);
    expect((s.db.query("SELECT COUNT(*) AS n FROM email_logs WHERE template_key = 'referral_payout_paid'").get() as any).n).toBeGreaterThanOrEqual(1);
    // next time: not first any more
    payableAdd(ctx, { payeeKind: "promoter", payeeId: small.id, kind: "referral", sourceKind: "test", sourceId: "S-3", cnyFen: 6_000, state: "settleable" });
    const next = buildWeeklyPayout(ctx, { by: "test", at: at + 7 * 86400_000 });
    expect(next.lines.find((l) => l.payeeId === String(small.id))!.first).toBe(false);
  });

  test("a frozen promoter is taken out of the list; the admin can decide not to pay", async () => {
    const p = await adminPromoter();
    const at = Date.now() + 35 * 86400_000;
    payableAdd(ctx, { payeeKind: "promoter", payeeId: p.id, kind: "referral", sourceKind: "test", sourceId: "F-1", cnyFen: 9_000, state: "settleable" });
    expect(buildWeeklyPayout(ctx, { by: "test", at }).lines.find((l) => l.payeeId === String(p.id))?.cnyFen).toBe(9_000);
    expect((await s.call("adminSetPromoterStatus", { apiKey: OWNER_KEY, id: p.id, status: "frozen", reason: "刷单" })).ok).toBe(true);
    expect(payoutLines(ctx, payoutSettlementId(payoutWeekKey(at))).find((l) => l.payeeId === String(p.id))).toBeUndefined();
    expect(buildWeeklyPayout(ctx, { by: "test", at }).skipped.find((k) => k.payeeId === String(p.id))?.reason).toStartWith("frozen");
    const f = await s.call("adminForfeitPromoterCommission", { apiKey: OWNER_KEY, id: p.id, note: "刷单不发" });
    expect(f.reversedFen).toBe(9_000);
    expect(promoterRows(p.id).reduce((t, r) => t + r.cny_fen, 0)).toBe(0);
  });

  test("admin overview and adjustments", async () => {
    const p = await adminPromoter();
    expect((await s.call("adminAdjustPromoter", { apiKey: OWNER_KEY, id: p.id, amountYuan: 12.5, note: "补发" })).ok).toBe(true);
    const ov = await s.call("adminReferralOverview", { apiKey: OWNER_KEY });
    expect(ov.ok).toBe(true);
    const row = ov.promoters.find((x: any) => x.id === p.id);
    expect(row.money.settleableFen).toBe(1250);
    const d = await s.call("adminPromoterDetail", { apiKey: OWNER_KEY, id: p.id });
    expect(d.promoter.code).toBe(p.code);
    const list = await s.call("adminPayoutList", { apiKey: OWNER_KEY });
    expect(list.ok).toBe(true);
  });

  test("the AI support FAQ gets the promoter questions only when the admin adds them (once)", async () => {
    const before = (s.db.query("SELECT COUNT(*) AS n FROM ai_faq").get() as any).n;
    expect((await s.call("adminReferralOverview", { apiKey: OWNER_KEY })).faqMissing).toBe(4);
    expect((await s.call("adminReferralAddFaq", { apiKey: OWNER_KEY })).added).toBe(4);
    expect((await s.call("adminReferralAddFaq", { apiKey: OWNER_KEY })).added).toBe(0);
    expect((s.db.query("SELECT COUNT(*) AS n FROM ai_faq").get() as any).n).toBe(before + 4);
    expect((await s.call("adminReferralOverview", { apiKey: OWNER_KEY })).faqMissing).toBe(0);
  });
});
