// L3 熔断 (docs/plans/熔断-开发清单.md 第 16 条, phase5-breaker.md): the level × category matrix,
// callbacks still recorded at level 3, level 2 pauses delivery, lowering needs the breaker TOTP +
// the checklist + the recovery report, Telegram (whitelist, passphrase, raise only), local breakers,
// the paused-delivery queue, the rule engine (log only / live / cancel window), the score rules,
// recovery reconciliation and the gateway order queries.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { Ctx } from "../src/space-sdk";
import { Actions, resolveSpecOptions } from "../src/actions";
import { signParams } from "../src/zpay";
import { captureTelegram, type TelegramButton } from "../src/core/alerts";
import { ACTION_CATEGORIES } from "../src/core/action_categories";
import { BREAKER_ACTION_RULES, BREAKER_OPEN, breakerLevel, configureSiteGate, gateCheck, setBreaker } from "../src/core/site_gate";
import { breakerTotpConfirm, breakerTotpSetup } from "../src/core/identity";
import { handleTelegramUpdates } from "../src/core/telegram";
import { join } from "node:path";
import { flushServerAlerts, changeBreakerLevel, invalidateLocalBreakers, ownerLowerLevel, syncEpisode, tripLocal, releaseBreakerHold, breakerQueue, featureStopped, setTelegramPassphrase, RELEASE_CHECKLIST } from "../src/core/breaker";
import { evaluateRules, executeDuePending, looksGibberish, scorePaidOrder, ensureRuleRows, weeklyReport } from "../src/core/breaker_rules";
import { runRecon } from "../src/core/breaker_recon";
import { PAYMENT_ADAPTERS } from "../src/plugins/registry";
import { setPaymentQueryFetch } from "../src/plugins/adapters/payments";
import { xunhuSign } from "../src/xunhu";
import { totpCode } from "../src/totp";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const ZP_KEY = "zp-test-key-breaker";
let s: TestServer;
let ctx: Ctx;
let zpOpt = 0;
let totpSecret = "";
let backups: string[] = [];
const tg: { text: string; buttons?: TelegramButton[] }[] = [];

beforeAll(async () => {
  s = await startServer({ ZPAY_PID: "1001", ZPAY_KEY: ZP_KEY, PAY_NOTIFY_BASE: "https://aiqq.io" });
  const d = drizzle(s.db);
  ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
  configureSiteGate({ dir: s.dir }); // this process writes the same BREAKER file the server reads
  captureTelegram((text, buttons) => { tg.push({ text, buttons }); });
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.exec("DELETE FROM voucher_pools");
  for (let i = 0; i < 40; i++) s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, ?, ?, 'available', ?)").run(`plain:BRK-${i}`, `BRK-${i}`, Date.now());
  zpOpt = Number(s.db.query("INSERT INTO payment_methods (name, method_key, description, bound_instance_key, is_active, sort_order) VALUES ('ZPay', 'zpay', '', '', 1, 10)").run().lastInsertRowid);
  s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (1, ?, ?)").run(zpOpt, zpOpt);
  s.db.exec("UPDATE settings SET value = '1' WHERE key = 'breaker_manual_enabled'");
  ensureRuleRows(ctx);
}, 60_000);
afterAll(async () => {
  captureTelegram(null);
  setPaymentQueryFetch(null);
  await s?.stop();
});

const PASSWORD = "lookup-1234";
const order = (id: string) => s.db.query("SELECT status, payment_status ps, fulfillment_status fs, hold_status hs, delivery_credential dc, risk_score rs FROM orders WHERE id = ?").get(id) as any;
const holds = (id: string) => s.db.query("SELECT source FROM order_holds WHERE ref_kind = 'order' AND ref_id = ? AND released_at IS NULL ORDER BY id").all(id).map((r: any) => r.source);
/** the server re-reads the BREAKER file and the local breakers every 2 s */
const settle = () => Bun.sleep(2300);
async function level(n: 0 | 1 | 2 | 3) {
  setBreaker(ctx, { level: n, reason: "test", by: "test", via: "server" });
  syncEpisode(ctx, "test");
  await settle();
}
async function placeProof(email = uniqueEmail()) {
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, emailConfirm: email, lookupPassword: PASSWORD, paymentProof: `BRK-${Math.random()}` });
  return { id: r.order.id as string, email };
}
async function placeZpay() {
  const email = uniqueEmail();
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: zpOpt, email, emailConfirm: email, lookupPassword: PASSWORD });
  expect(r.ok).toBe(true);
  const c = await s.call("zpayCreatePayment", { orderId: r.order.id, email, lookupPassword: PASSWORD, payType: "alipay" });
  expect(c.ok).toBe(true);
  return { id: r.order.id as string, email, money: c.payableYuan as string };
}
function zpCallback(id: string, money: string, key = ZP_KEY) {
  const p: Record<string, string> = { pid: "1001", out_trade_no: id, trade_no: `Z-${id}`, money, trade_status: "TRADE_SUCCESS", type: "alipay", name: "x" };
  p.sign = signParams(p, key);
  p.sign_type = "MD5";
  return fetch(`${s.url}/zpay/notify?${new URLSearchParams(p)}`);
}

describe("the level × category matrix", () => {
  test("every category at every level follows BREAKER_OPEN; unregistered actions are refused from level 1", async () => {
    const sample = new Map<string, string>();
    for (const [name, cat] of Object.entries(ACTION_CATEGORIES)) if (!sample.has(cat) && !Object.hasOwn(BREAKER_ACTION_RULES, name)) sample.set(cat, name);
    try {
      for (const lv of [1, 2, 3] as const) {
        setBreaker(ctx, { level: lv, reason: "matrix", by: "test", via: "server" });
        for (const [cat, name] of sample) expect([lv, name, gateCheck(name).ok]).toEqual([lv, name, BREAKER_OPEN[lv].has(cat as never)]);
        expect(gateCheck("noSuchActionAnywhere").ok).toBe(false);
        // level ≥ 2 single actions: refused, the owner may (checked once the caller is known)
        const refund = gateCheck("refundOrder");
        expect(refund.ok).toBe(lv < 2);
        if (!refund.ok) expect(refund.ownerMay).toBe(true);
        const agentCancel = gateCheck("agentCancelOrder");
        if (lv >= 2) expect(agentCancel.ok === false && !agentCancel.ownerMay && agentCancel.body.message === "平台临时维护").toBe(true);
      }
      setBreaker(ctx, { level: 0, reason: "matrix", by: "test", via: "server" });
      expect(gateCheck("noSuchActionAnywhere").ok).toBe(true);
    } finally {
      setBreaker(ctx, { level: 0, reason: "matrix", by: "test", via: "server" });
    }
  });
});

describe("site level effects", () => {
  test("level 3: a payment callback is still recorded; level 2: it stops at 熔断暂停 with a breaker hold", async () => {
    const a = await placeZpay();
    const b = await placeZpay();
    await level(3);
    try {
      expect(await (await zpCallback(a.id, a.money)).text()).toBe("success");
      expect(order(a.id)).toMatchObject({ status: "已支付", ps: "已确认", fs: "熔断暂停" });
      expect(holds(a.id)).toEqual(["breaker"]);
      await level(2);
      expect(await (await zpCallback(b.id, b.money)).text()).toBe("success");
      expect(order(b.id)).toMatchObject({ status: "已支付", fs: "熔断暂停" });
      // a bad signature is noted, but not as the kind that can hide a channel: anyone can send one
      expect((await zpCallback(b.id, b.money, "wrong-key")).status).toBe(400);
      expect((s.db.query("SELECT COUNT(*) n FROM breaker_signals WHERE kind = 'callback_error' AND scope_id = 'zpay'").get() as any).n).toBeGreaterThan(0);
      expect((s.db.query("SELECT COUNT(*) n FROM breaker_signals WHERE kind = 'callback_bad' AND scope_id = 'zpay'").get() as any).n).toBe(0);
    } finally {
      await level(0);
    }
  }, 60_000);

  test("level 2: the owner may refund by hand, nobody else; partners see 平台临时维护; codes are hidden in 查订单", async () => {
    const o = await placeProof();
    await s.call("confirmPaid", { orderId: o.id, source: "admin", apiKey: OWNER_KEY });
    expect(order(o.id).status).toBe("已交付");
    expect((await s.call("lookupOrders", { email: o.email, lookupPassword: PASSWORD })).orders[0].deliveryCredential).toBeTruthy();
    await level(2);
    try {
      const anon = await s.raw("refundOrder", { orderId: o.id });
      expect(anon.status).toBe(503);
      expect(((await anon.json()) as any).error).toBe("circuit_open");
      const own = await s.raw("refundOrder", { orderId: o.id, apiKey: OWNER_KEY });
      expect(own.status).toBe(200); // through the gate; the handler answers (second confirm etc.)
      expect((s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'breaker.owner_override' AND target = 'refundOrder'").get() as any).n).toBeGreaterThan(0);
      const ag = await s.raw("agentCancelOrder", { secretKey: "whatever", orderId: o.id });
      expect(ag.status).toBe(503);
      expect(((await ag.json()) as any).message).toBe("平台临时维护");
      expect((await s.call("lookupOrders", { email: o.email, lookupPassword: PASSWORD })).orders[0].deliveryCredential).toBeNull();
      expect((await s.call("getSiteNotice", {})).level).toBe(2);
    } finally {
      await level(0);
    }
  }, 60_000);
});

describe("Telegram 「熔断」", () => {
  const send = (text: string, chat = "123") => {
    const replies: string[] = [];
    return handleTelegramUpdates(ctx, [{ update_id: 1, message: { chat: { id: chat }, text } }], "123", async (t) => { replies.push(t); }).then((r) => ({ ...r, reply: replies[0] ?? "" }));
  };
  test("only the owner's chat; the passphrase; raise only, never lower", async () => {
    expect((await send("熔断 1 whatever", "999")).ignored).toBe(1);
    expect((await send("熔断 1 whatever")).reply).toContain("还没设置 Telegram 暗号");
    expect((await setTelegramPassphrase(ctx, "short", "test")).ok).toBe(false);
    expect((await setTelegramPassphrase(ctx, "correct-horse-1", "test")).ok).toBe(true);
    expect((s.db.query("SELECT value FROM settings WHERE key = 'breaker_telegram_passphrase_hash'").get() as any).value).not.toContain("correct-horse-1");
    expect((await send("熔断 1 wrong-pass")).reply).toBe("暗号不对。");
    expect(breakerLevel()).toBe(0);
    const ok = await send("熔断 1 correct-horse-1");
    expect(ok.reply).toContain("已熔断");
    expect(breakerLevel()).toBe(1);
    expect((await send("熔断 0 correct-horse-1")).reply).toContain("只能升档");
    expect((await send("熔断 1 correct-horse-1")).reply).toContain("只能升档");
    expect(breakerLevel()).toBe(1);
    expect((await send("状态")).reply).toContain("熔断档位：1");
    await level(0);
  }, 30_000);
});

describe("lowering: owner, breaker TOTP, checklist, recovery report, one step", () => {
  test("refused without TOTP binding, incomplete checklist, or no recovery report; then one level at a time", async () => {
    const all = Object.fromEntries(RELEASE_CHECKLIST.map((c) => [c.key, true]));
    await changeBreakerLevel(ctx, { level: 2, reason: "test lower", by: "test", via: "owner" });
    expect((await ownerLowerLevel(ctx, { by: "test", totp: "123456", checklist: all, note: "" })).ok).toBe(false); // not bound
    const setup = breakerTotpSetup(ctx);
    totpSecret = new URL(setup.otpauthUrl).searchParams.get("secret")!;
    backups = setup.backupCodes;
    expect(breakerTotpConfirm(ctx, totpCode(totpSecret, Date.now() - 30_000))).toBe(true);
    const missing = await ownerLowerLevel(ctx, { by: "test", totp: totpCode(totpSecret), checklist: { ...all, keys_rotated: false }, note: "" });
    expect(missing.ok === false && missing.reason.startsWith("checklist_incomplete")).toBe(true);
    const noRecon = await ownerLowerLevel(ctx, { by: "test", totp: totpCode(totpSecret), checklist: all, note: "" });
    expect(noRecon.ok === false && noRecon.reason.startsWith("recon_not_viewed")).toBe(true);
    await runRecon(ctx, { by: "test", query: async () => ({ ok: true, paid: false, status: "WAIT", amount: "", tradeNo: "" }) });
    const bad = await ownerLowerLevel(ctx, { by: "test", totp: "000000", checklist: all, note: "" });
    expect(bad.ok === false && bad.reason.startsWith("bad_totp")).toBe(true);
    const r = await ownerLowerLevel(ctx, { by: "test", totp: totpCode(totpSecret), checklist: all, note: "修好了" });
    expect(r).toMatchObject({ ok: true, from: 2, to: 1 }); // one step only
    expect(breakerLevel()).toBe(1);
    // the same 30 s code cannot be used twice: the next step uses a backup code
    const r2 = await ownerLowerLevel(ctx, { by: "test", totp: setup.backupCodes[0]!, checklist: all, note: "" });
    expect(r2).toMatchObject({ ok: true, to: 0 });
    const ep = s.db.query("SELECT * FROM breaker_episodes ORDER BY id DESC LIMIT 1").get() as any;
    expect(ep.ended_at).toBeGreaterThan(0);
    expect(JSON.parse(ep.checklist_json).length).toBe(2);
    await settle();
  }, 30_000);

  test("the admin panel: raise needs the breaker TOTP once bound; lowering refuses a missing checklist", async () => {
    const noCode = await s.call("adminBreakerRaise", { apiKey: OWNER_KEY, level: 1, reason: "drill", totp: "" });
    expect(noCode.reason).toStartWith("bad_totp");
    await Bun.sleep(1000);
    const up = await s.call("adminBreakerRaise", { apiKey: OWNER_KEY, level: 1, reason: "drill", totp: backups[1]! });
    expect(up.ok).toBe(true);
    const down = await s.call("adminBreakerLower", { apiKey: OWNER_KEY, totp: "123456", checklist: {}, note: "" });
    expect(down.ok).toBe(false);
    expect(down.reason).toStartWith("checklist_incomplete");
    const ov = await s.call("adminBreakerOverview", { apiKey: OWNER_KEY });
    expect(ov).toMatchObject({ ok: true, level: 1, totpBound: true, passphraseSet: true, manualEnabled: true });
    await level(0);
  }, 30_000);
});

describe("local breakers and the paused-delivery queue", () => {
  test("a stopped spec: no new orders, deliveries paused; the owner releases one from the queue", async () => {
    const before = await placeProof();
    const t = await tripLocal(ctx, { scope: "spec", id: "1", reason: "test", source: "manual", by: "test" });
    expect(t.ok).toBe(true);
    await settle();
    try {
      const email = uniqueEmail();
      const r = await s.raw("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, emailConfirm: email, lookupPassword: PASSWORD, paymentProof: "X-1" });
      expect(r.status).toBe(503);
      await s.call("confirmPaid", { orderId: before.id, source: "admin", apiKey: OWNER_KEY });
      expect(order(before.id)).toMatchObject({ status: "已支付", fs: "熔断暂停" });
      expect(breakerQueue(ctx).some((q) => q.id === before.id)).toBe(true);
      // the local breaker still applies: released, then held again by the gate
      await releaseBreakerHold(ctx, { kind: "order", id: before.id }, "test");
      expect(holds(before.id)).toEqual(["breaker"]);
    } finally {
      s.db.exec("UPDATE circuit_breakers SET released_at = 1 WHERE released_at IS NULL");
      invalidateLocalBreakers();
      await settle();
    }
    // the owner's release from the queue (in the server process, where orders are registered for redelivery)
    const rel = await s.call("adminBreakerReleaseHold", { apiKey: OWNER_KEY, kind: "order", id: before.id });
    expect(rel.ok).toBe(true);
    expect(order(before.id).status).toBe("已交付");
  }, 60_000);

  test("feature stops: refunds (owner still may), AI chat; a hidden payment channel is not offered", async () => {
    expect((await resolveSpecOptions(ctx, { id: 1 })).payments.some((p) => p.methodKey === "zpay")).toBe(true);
    await tripLocal(ctx, { scope: "feature", id: "refund", reason: "test", source: "manual", by: "test" });
    await tripLocal(ctx, { scope: "feature", id: "ai_chat", reason: "test", source: "manual", by: "test" });
    await tripLocal(ctx, { scope: "payment_instance", id: "zpay", action: "hide", reason: "test", source: "manual", by: "test" });
    await settle();
    try {
      expect(featureStopped(ctx, "refund")).toBe(true);
      expect((await s.raw("refundOrder", { orderId: "x" })).status).toBe(503);
      expect((await s.raw("refundOrder", { orderId: "x", apiKey: OWNER_KEY })).status).toBe(200);
      expect((await s.raw("aiSupportAsk", { message: "hi" })).status).toBe(503);
      expect((await resolveSpecOptions(ctx, { id: 1 })).payments.some((p) => p.methodKey === "zpay")).toBe(false);
    } finally {
      s.db.exec("UPDATE circuit_breakers SET released_at = 1 WHERE released_at IS NULL");
      invalidateLocalBreakers();
      await settle();
    }
  }, 30_000);

  test("releasing a local breaker from the panel needs the breaker TOTP", async () => {
    const t = await tripLocal(ctx, { scope: "coupon", id: "SAVE10", reason: "test", source: "manual", by: "test" });
    if (!t.ok) throw new Error(t.reason);
    expect((await s.call("adminBreakerReleaseLocal", { apiKey: OWNER_KEY, id: t.id, totp: "000000" })).ok).toBe(false);
    await Bun.sleep(1000);
    const r = await s.call("adminBreakerReleaseLocal", { apiKey: OWNER_KEY, id: t.id, totp: backups[2]!, note: "ok" });
    expect(r.ok).toBe(true);
  }, 30_000);
});

describe("rule engine", () => {
  const setRule = (key: string, patch: Record<string, unknown>) => {
    const sets = Object.entries(patch).map(([k]) => `${k} = ?`).join(", ");
    s.db.query(`UPDATE breaker_rules SET ${sets} WHERE key = ?`).run(...(Object.values(patch) as any[]), key);
  };
  const hits = (key: string) => s.db.query("SELECT * FROM breaker_rule_hits WHERE rule_key = ? ORDER BY id").all(key) as any[];

  test("log mode only writes a hit; live (with the master switch) acts at once", async () => {
    await placeProof();
    setRule("order_surge", { alert_threshold: 0, action_threshold: 1 });
    await evaluateRules(ctx, "monitor");
    expect(hits("order_surge").map((h) => h.outcome)).toEqual(["logged"]);
    expect(featureStopped(ctx, "order_surge")).toBe(false);
    // live but the master switch off: still log only (and deduplicated inside the window)
    setRule("order_surge", { mode: "live" });
    await evaluateRules(ctx, "monitor");
    expect(hits("order_surge").length).toBe(1);
    s.db.exec("DELETE FROM breaker_rule_hits WHERE rule_key = 'order_surge'");
    s.db.exec("UPDATE settings SET value = '1' WHERE key = 'breaker_auto_enabled'");
    try {
      await evaluateRules(ctx, "monitor");
      expect(hits("order_surge").map((h) => h.outcome)).toEqual(["executed"]);
      invalidateLocalBreakers();
      expect(featureStopped(ctx, "order_surge")).toBe(true);
      await settle();
      // the surge limit: no Turnstile token → refused
      const email = uniqueEmail();
      expect((await s.raw("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, emailConfirm: email, lookupPassword: PASSWORD, paymentProof: "X-2" })).status).toBe(400);
    } finally {
      s.db.exec("UPDATE settings SET value = '0' WHERE key = 'breaker_auto_enabled'");
      setRule("order_surge", { mode: "log", alert_threshold: 50, action_threshold: 100 });
      s.db.exec("UPDATE circuit_breakers SET released_at = 1 WHERE released_at IS NULL");
      invalidateLocalBreakers();
      await settle();
    }
  }, 30_000);

  test("a cancel window: Telegram gets a 「取消」 button; cancelled → nothing; not cancelled → executed when due", async () => {
    await placeProof();
    s.db.exec("UPDATE settings SET value = '1' WHERE key = 'breaker_auto_enabled'");
    setRule("order_surge", { mode: "live", alert_threshold: 0, action_threshold: 1, cancel_window_sec: 120 });
    try {
      tg.length = 0;
      s.db.exec("DELETE FROM breaker_rule_hits WHERE rule_key = 'order_surge'"); // the last test's trip is inside the window
      await evaluateRules(ctx, "monitor");
      const h1 = hits("order_surge").at(-1);
      expect(h1.outcome).toBe("pending");
      const button = tg.flatMap((m) => m.buttons ?? []).find((b) => b.data === `brk_cancel:${h1.id}`);
      expect(button).toBeTruthy();
      const replies: string[] = [];
      await handleTelegramUpdates(ctx, [{ update_id: 9, callback_query: { id: "cq", data: button!.data, message: { chat: { id: "123" } } } }], "123", async (t) => { replies.push(t); });
      expect(replies[0]).toContain("已取消");
      expect(hits("order_surge").at(-1).outcome).toBe("cancelled");
      // a fresh hit (outside the cancelled one's window), not cancelled: executed when the window is over
      s.db.exec("DELETE FROM breaker_rule_hits WHERE rule_key = 'order_surge'");
      await evaluateRules(ctx, "monitor");
      const h2 = hits("order_surge").at(-1);
      expect(h2.outcome).toBe("pending");
      expect(await executeDuePending(ctx)).toBe(0); // not due yet
      s.db.query("UPDATE breaker_rule_hits SET execute_at = ? WHERE id = ?").run(Date.now() - 1, h2.id);
      expect(await executeDuePending(ctx)).toBe(1);
      invalidateLocalBreakers();
      expect(featureStopped(ctx, "order_surge")).toBe(true);
    } finally {
      s.db.exec("UPDATE settings SET value = '0' WHERE key = 'breaker_auto_enabled'");
      setRule("order_surge", { mode: "log", alert_threshold: 50, action_threshold: 100, cancel_window_sec: 0 });
      s.db.exec("UPDATE circuit_breakers SET released_at = 1 WHERE released_at IS NULL");
      invalidateLocalBreakers();
    }
  }, 30_000);

  test("an automatic site breaker goes to level 2 at most and is not lowered by the rules", async () => {
    s.db.exec("UPDATE settings SET value = '1' WHERE key = 'breaker_auto_enabled'");
    setRule("floor_hold_site", { mode: "live", alert_threshold: 0, action_threshold: 0 });
    try {
      // a measure of 0 ≥ threshold 0: the rule fires on the site
      await evaluateRules(ctx, "monitor");
      expect(breakerLevel()).toBe(2);
      expect(setBreaker(ctx, { level: 3, reason: "x", by: "rule", via: "auto" }).ok).toBe(false);
      expect(setBreaker(ctx, { level: 1, reason: "x", by: "rule", via: "auto" }).ok).toBe(false);
    } finally {
      s.db.exec("UPDATE settings SET value = '0' WHERE key = 'breaker_auto_enabled'");
      setRule("floor_hold_site", { mode: "log", alert_threshold: 1, action_threshold: 2 });
      await level(0);
    }
  }, 30_000);

  test("failed logins are counted; a live login rule locks that login for 30 minutes", async () => {
    for (let i = 0; i < 3; i++) await s.call("authLogin", { identity: "agent", login: "nobody-brk@example.com", password: "wrong-password" });
    expect((s.db.query("SELECT COUNT(*) n FROM breaker_signals WHERE kind = 'login_fail'").get() as any).n).toBeGreaterThanOrEqual(3);
    s.db.exec("UPDATE settings SET value = '1' WHERE key = 'breaker_auto_enabled'");
    setRule("login_fail", { mode: "live", action_threshold: 3 });
    try {
      await evaluateRules(ctx, "monitor");
      await settle();
      const r = await s.call("authLogin", { identity: "agent", login: "nobody-brk@example.com", password: "wrong-password" });
      expect(r.reason).toStartWith("account_locked");
      const other = await s.call("authLogin", { identity: "agent", login: "someone-else@example.com", password: "wrong-password" });
      expect(other.reason).toStartWith("bad_login");
    } finally {
      s.db.exec("UPDATE settings SET value = '0' WHERE key = 'breaker_auto_enabled'");
      setRule("login_fail", { mode: "log", action_threshold: 5 });
      s.db.exec("UPDATE circuit_breakers SET released_at = 1 WHERE released_at IS NULL");
      invalidateLocalBreakers();
    }
  }, 30_000);

  test("score rules: logged on the paid event without touching the score; live adds the points", async () => {
    expect(looksGibberish("a8f3kz91x@example.com")).toBe(true);
    expect(looksGibberish("alice.smith@example.com")).toBe(false);
    const a = await placeProof("q7x2k9m4z1@example.com");
    await s.call("confirmPaid", { orderId: a.id, source: "admin", apiKey: OWNER_KEY }); // the server's paid subscriber logs it
    expect((s.db.query("SELECT outcome FROM breaker_rule_hits WHERE rule_key = 'score_gibberish_email' AND scope_id = ?").get(a.id) as any)?.outcome).toBe("logged");
    expect(order(a.id).rs).toBe(0);
    s.db.exec("UPDATE settings SET value = '1' WHERE key = 'breaker_auto_enabled'");
    setRule("score_gibberish_email", { mode: "live", points: 60 });
    try {
      const b = await placeProof("z9k2q8w7x3@example.com");
      await s.call("confirmPaid", { orderId: b.id, source: "patrol", apiKey: OWNER_KEY });
      expect(order(b.id).rs).toBeGreaterThanOrEqual(60);
      expect(holds(b.id)).toContain("risk"); // 60 ≥ the review threshold: held for the owner
      expect(order(b.id).status).toBe("已支付");
      expect((await scorePaidOrder(ctx, "no-such-order")).added).toBe(0);
    } finally {
      s.db.exec("UPDATE settings SET value = '0' WHERE key = 'breaker_auto_enabled'");
      setRule("score_gibberish_email", { mode: "log", points: 10 });
    }
  }, 30_000);

  test("weekly report counts what would have triggered", () => {
    const r = weeklyReport(ctx);
    expect(r.rows.find((x) => x.key === "score_gibberish_email")!.logged).toBeGreaterThan(0);
    expect(r.text).toContain("本来会触发");
  });
});

describe("recovery reconciliation", () => {
  test("platform paid but site unpaid, and the reverse, are listed first; the report is kept on the episode", async () => {
    const unpaid = await placeZpay(); // site: 待支付 (placed just before the breaker: inside the report's window)
    const paid = await placeZpay();
    await changeBreakerLevel(ctx, { level: 1, reason: "recon", by: "test", via: "owner" });
    try {
      s.db.query("UPDATE orders SET status = '已支付', payment_status = '已确认', paid_at = ? WHERE id = ?").run(Date.now(), paid.id);
      const answers: Record<string, boolean> = { [unpaid.id]: true, [paid.id]: false };
      const report = await runRecon(ctx, { by: "test", query: async (_t, _i, id) => (id in answers ? { ok: true, paid: answers[id]!, status: answers[id] ? "1" : "0", amount: "", tradeNo: "" } : { ok: false, reason: "network: down" }) });
      const v = (id: string) => report.rows.find((r) => r.orderId === id)?.verdict;
      expect(v(unpaid.id)).toBe("platform_paid_site_unpaid");
      expect(v(paid.id)).toBe("site_paid_platform_unpaid");
      expect(report.rows[0]!.verdict).toBe("platform_paid_site_unpaid");
      expect(report.counts.platform_paid_site_unpaid).toBeGreaterThanOrEqual(1);
      const stored = (await s.call("adminBreakerGetRecon", { apiKey: OWNER_KEY })).report;
      expect(stored.generatedAt).toBe(report.generatedAt);
    } finally {
      await level(0);
    }
  }, 60_000);

  test("gateway order queries: ZPay 查单 and 虎皮椒 查单 read paid / not paid", async () => {
    setPaymentQueryFetch((async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("api.php")) {
        const no = new URL(u).searchParams.get("out_trade_no");
        return Response.json(no === "PAID-1" ? { code: 1, status: 1, out_trade_no: "PAID-1", money: "10.20", trade_no: "T1" } : { code: -1, msg: "订单不存在" });
      }
      const body = new URLSearchParams(String(init?.body ?? ""));
      const p = Object.fromEntries(body) as Record<string, string>;
      const { hash, ...rest } = p;
      if (hash !== xunhuSign(rest, "xh-secret")) return Response.json({ errcode: 1, errmsg: "bad hash" });
      return Response.json({ errcode: 0, data: { status: p.out_trade_order === "PAID-2" ? "OD" : "WP", total_amount: "3.09", transaction_id: "W1" } });
    }) as typeof fetch);
    const zp = { key: "z", type: "zpay", name: "", mode: "live", baseUrl: "https://zpay.example/", apiKey: "1001", secret: "k", config: {}, async saveConfig() {} };
    expect(await PAYMENT_ADAPTERS.zpay!.query!(zp, "PAID-1")).toMatchObject({ ok: true, paid: true, amount: "10.20" });
    expect(await PAYMENT_ADAPTERS.zpay!.query!(zp, "NOPE")).toMatchObject({ ok: true, paid: false });
    const xh = { ...zp, type: "xunhu", baseUrl: "https://xh.example/payment/do.html", apiKey: "appid", secret: "xh-secret" };
    expect(await PAYMENT_ADAPTERS.xunhu!.query!(xh, "PAID-2")).toMatchObject({ ok: true, paid: true });
    expect(await PAYMENT_ADAPTERS.xunhu!.query!(xh, "OTHER")).toMatchObject({ ok: true, paid: false });
    setPaymentQueryFetch(null);
  });
});

describe("server command (AWS 会话管理器后备)", () => {
  test("breaker.js set writes the file, the audit and the episode; the jobs process sends the alert", async () => {
    const script = join(import.meta.dir, "../scripts/breaker.ts");
    const run = (...a: string[]) => Bun.spawnSync(["bun", script, ...a, "--db", join(s.dir, "app.db")], { env: { ...process.env, TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "" } });
    expect(run("set", "1").exitCode).toBe(2); // a reason is required
    const up = run("set", "2", "--reason", "drill");
    expect(up.exitCode).toBe(0);
    configureSiteGate({ dir: s.dir }); // re-read the file now
    expect(breakerLevel()).toBe(2);
    expect(run("status").stdout.toString()).toContain("2（停出货）");
    tg.length = 0;
    expect(await flushServerAlerts(ctx)).toBe(1);
    expect(tg.some((m) => m.text.includes("服务器命令改了熔断档位"))).toBe(true);
    expect(run("set", "0", "--reason", "drill over").exitCode).toBe(0); // the last resort may lower
    configureSiteGate({ dir: s.dir });
    expect(breakerLevel()).toBe(0);
    await flushServerAlerts(ctx);
    await settle();
  }, 60_000);
});

describe("registration", () => {
  test("every breaker action has a category; the switches are in the settings registry and default off", async () => {
    const { BreakerActions } = await import("../src/modules/breaker_admin");
    for (const n of Object.keys(BreakerActions)) expect([n, Object.hasOwn(ACTION_CATEGORIES, n)]).toEqual([n, true]);
    const { settingDef } = await import("../src/core/settings_registry");
    expect(settingDef("breaker_manual_enabled")?.default).toBe("0");
    expect(settingDef("breaker_auto_enabled")?.default).toBe("0");
    expect((s.db.query("SELECT COUNT(*) n FROM breaker_rules WHERE mode != 'log'").get() as any).n).toBe(0);
    // the panel's reads answer within their schemas (the server runs with SA_STRICT_RESPONSES=1)
    for (const n of ["adminBreakerOverview", "adminBreakerQueue", "adminBreakerRules", "adminBreakerHits", "adminBreakerGetRecon"]) {
      const r = await s.call(n, { apiKey: OWNER_KEY });
      expect([n, r.ok]).toEqual([n, true]);
    }
    const rules = await s.call("adminBreakerRules", { apiKey: OWNER_KEY });
    expect(rules.rules.length).toBeGreaterThan(20);
    // editing a rule: owner only, validated, audited
    expect((await s.call("adminBreakerUpdateRule", { apiKey: OWNER_KEY, key: "ai_surge", actionThreshold: -1 })).ok).toBe(false);
    expect((await s.call("adminBreakerUpdateRule", { apiKey: OWNER_KEY, key: "ai_surge", actionThreshold: 600 })).ok).toBe(true);
    expect((s.db.query("SELECT action_threshold t FROM breaker_rules WHERE key = 'ai_surge'").get() as any).t).toBe(600);
    void Actions;
  });
});
