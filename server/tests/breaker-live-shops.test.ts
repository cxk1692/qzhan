// counts only notices that passed the signature: anyone can send a bad signature, and five of them mustn't be able to switch off a shop's payments.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { ensureRuleRows, evaluateRules, executeDuePending } from "../src/core/breaker_rules";
import { invalidateLocalBreakers, noteSignal } from "../src/core/breaker";
import type { Ctx } from "../src/space-sdk";
import { startServer, type TestServer } from "./helpers";

let s: TestServer;
let ctx: Ctx;
const was = process.env.SA_HOSTED_SHOP;
const rule = (key: string) => s.db.query("SELECT mode, updated_by FROM breaker_rules WHERE key = ?").get(key) as { mode: string; updated_by: string };
const hits = (key: string) => s.db.query("SELECT outcome, scope_id FROM breaker_rule_hits WHERE rule_key = ? ORDER BY id").all(key) as { outcome: string; scope_id: string }[];
const stops = () => s.db.query("SELECT scope_type, scope_id, action FROM circuit_breakers WHERE released_at IS NULL").all() as { scope_type: string; scope_id: string; action: string }[];
/** the rows are looked at once a minute per connection: a fresh connection is a server that just started */
const startUp = () => { const c = new Database(s.db.filename); ensureRuleRows({ db: (() => drizzle(c)) as Ctx["db"], invalidateQueries() {} } as Ctx); c.close(); };

beforeAll(async () => {
  s = await startServer({});
  const d = drizzle(s.db);
  ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
}, 60_000);
afterAll(async () => {
  await s?.stop();
  if (was === undefined) delete process.env.SA_HOSTED_SHOP; else process.env.SA_HOSTED_SHOP = was;
});

describe("which rules", () => {
  test("aiqq.io isn't touched", async () => {
    delete process.env.SA_HOSTED_SHOP;
    s.db.exec("DELETE FROM breaker_rules");
    startUp();
    expect(rule("code_burst_spec").mode).toBe("log");
    expect(rule("callback_bad_channel").mode).toBe("log");
  });
  test("in a shop those two go live once, and nothing else does", () => {
    process.env.SA_HOSTED_SHOP = "1";
    s.db.exec("DELETE FROM breaker_rules");
    startUp();
    expect(rule("code_burst_spec").mode).toBe("live");
    expect(rule("callback_bad_channel").mode).toBe("live");
    const live = (s.db.query("SELECT key FROM breaker_rules WHERE mode = 'live' ORDER BY key").all() as { key: string }[]).map((r) => r.key);
    expect(live).toEqual(["callback_bad_channel", "code_burst_spec"]);
    expect((s.db.query("SELECT value FROM settings WHERE key = 'breaker_auto_enabled'").get() as { value: string }).value).toBe("0"); // the master switch stays off
  });
});

describe("回调对不上", () => {
  test("5 notices with a right signature that don't check out hide the channel", async () => {
    process.env.SA_HOSTED_SHOP = "1";
    s.db.exec("DELETE FROM breaker_signals; DELETE FROM breaker_rule_hits");
    for (let i = 0; i < 5; i++) noteSignal(ctx, "callback_bad", "bb-1", 1, "gateway_says_WAIT_BUYER_PAY");
    await evaluateRules(ctx, "monitor");
    expect(hits("callback_bad_channel").at(-1)).toEqual({ outcome: "executed", scope_id: "bb-1" });
    invalidateLocalBreakers();
    expect(stops()).toContainEqual(expect.objectContaining({ scope_type: "payment_instance", scope_id: "bb-1" }));
  });
  test("a flood of bad signatures doesn't: what is sent over HTTP is counted as the harmless kind", async () => {
    s.db.exec("DELETE FROM breaker_signals; DELETE FROM breaker_rule_hits");
    s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('bb-2', 'BBpay 2', 'bbpay', 'live', 1, 'http://127.0.0.1:1', ?)").run(JSON.stringify({ api_key: "bbp_test_abcdef", api_secret: "whsec_test_0123456789" }));
    for (let i = 0; i < 8; i++) {
      const res = await fetch(`${s.url}/pay/notify/bb-2`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ out_trade_no: "aiqq-SA-1", amount: "1.00", trade_status: "TRADE_SUCCESS", sign: "0".repeat(64), timestamp: String(Math.floor(Date.now() / 1000)) }) });
      expect(await res.text()).toBe("fail");
    }
    expect((s.db.query("SELECT COUNT(*) n FROM breaker_signals WHERE kind = 'callback_bad'").get() as { n: number }).n).toBe(0);
    await evaluateRules(ctx, "monitor");
    expect(hits("callback_bad_channel")).toEqual([]);
    expect(stops().filter((x) => x.scope_id === "bb-2")).toEqual([]);
  });
  test("an owner who sets it back to log stays on log", async () => {
    s.db.exec("DELETE FROM breaker_signals; DELETE FROM breaker_rule_hits");
    s.db.exec("UPDATE breaker_rules SET mode = 'log', updated_by = 'owner' WHERE key = 'callback_bad_channel'");
    startUp();
    expect(rule("callback_bad_channel").mode).toBe("log");
    for (let i = 0; i < 5; i++) noteSignal(ctx, "callback_bad", "bb-3", 1, "gateway_says_x");
    await evaluateRules(ctx, "monitor");
    expect(hits("callback_bad_channel").at(-1)?.outcome).toBe("logged");
    s.db.exec("UPDATE breaker_rules SET mode = 'live', updated_by = 'system-2026-11-07' WHERE key = 'callback_bad_channel'");
  });
});

describe("卡密暴涨", () => {
  test("past the line the owner gets 2 minutes to cancel, then the product stops, even with the master switch off", async () => {
    process.env.SA_HOSTED_SHOP = "1";
    s.db.exec("DELETE FROM breaker_rule_hits");
    const at = Date.now();
    const add = s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, used_at, created_at) VALUES ('', NULL, 1, ?, ?, 'used', ?, ?)");
    for (let i = 0; i < 25; i++) add.run(`plain:BURST-${i}`, `burst-${i}`, at, at);
    await evaluateRules(ctx, "monitor");
    const hit = hits("code_burst_spec").at(-1)!;
    expect(hit).toEqual({ outcome: "pending", scope_id: "1" });
    s.db.exec("UPDATE breaker_rule_hits SET execute_at = 1 WHERE rule_key = 'code_burst_spec'");
    await executeDuePending(ctx);
    expect(hits("code_burst_spec").at(-1)!.outcome).toBe("executed");
    invalidateLocalBreakers();
    expect(stops()).toContainEqual(expect.objectContaining({ scope_type: "spec", scope_id: "1" }));
  });
});
