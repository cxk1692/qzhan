// 主站停止零售以后的提醒: what only mattered while aiqq.io sold
// (GPT 代充日报, AI 客服, 熔断周报, 合作伙伴域名 …) stays on the dashboard and is neither emailed nor sent to Telegram nor counted
// into the 告警汇总; money and security alerts still go out. The order watchdog's breaker is reported once when it trips and
// then once a day, instead of every 15 minutes.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { captureTelegram, emit, retailMuted } from "../src/core/alerts";
import type { Ctx } from "../src/space-sdk";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
let ctx: Ctx;
beforeAll(async () => {
  s = await startServer();
  const d = drizzle(s.db);
  ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
}, 60_000);
afterAll(async () => { await s?.stop(); });

const retail = (v: "0" | "1") => s.db.query("INSERT INTO settings (key, value) VALUES ('retail_closed', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(v);
const state = (k: string) => (s.db.query("SELECT value v FROM job_state WHERE key = ?").get(k) as { v: string } | null)?.v ?? "";

test("once retail has stopped, aiqq.io mails and messages nothing itself; what concerns Q站 waits for the 总控台", async () => {
  const sent: string[] = [];
  captureTelegram((t) => sent.push(t));
  try {
    retail("1");
    s.db.exec("DELETE FROM qzhan_outbox");
    expect(retailMuted(ctx, "gpt_daily_2026-11-04")).toBe(true);
    expect(retailMuted(ctx, "double_payment")).toBe(true);
    const muted = await emit(ctx, "gpt_daily_test", { subject: "GPT 日报", body: "x", everyMin: 0 });
    expect([muted.telegram, muted.email]).toEqual([false, ""]);
    await emit(ctx, "gpt_upstream_x", { subject: "GPT 上游", body: "x", everyMin: 10, todo: { title: "GPT 上游出错" }, destinations: ["todo", "telegram", "email"] });
    expect((s.db.query("SELECT COUNT(*) AS n FROM anomalies WHERE kind = 'gpt_upstream_x'").get() as { n: number }).n).toBe(1); // still a to-do
    expect(s.db.query("SELECT kind FROM alert_throttle WHERE kind LIKE 'gpt_%'").all()).toEqual([]); // nothing to come back in a 告警汇总
    const money = await emit(ctx, "double_payment", { subject: "重复付款", body: "x", everyMin: 0 });
    expect([money.telegram, money.email]).toEqual([false, ""]);
    expect(sent).toEqual([]);
    // Q站's own (the USDT that pays for shops): kept for the 总控台, once per subject in 10 minutes; retail ones are not
    await emit(ctx, "usdt_reorg", { subject: "【AI基地】USDT 已确认的入账在链上消失了", body: "BSC 0xabc", everyMin: 0 });
    await emit(ctx, "usdt_reorg", { subject: "【AI基地】USDT 已确认的入账在链上消失了", body: "BSC 0xabc", everyMin: 0 });
    expect(s.db.query("SELECT kind, subject FROM qzhan_outbox").all()).toEqual([{ kind: "usdt_reorg", subject: "【AI基地】USDT 已确认的入账在链上消失了" }]);
    // while it still sells, alerts go out as before
    retail("0");
    expect(retailMuted(ctx, "gpt_daily_2026-11-04")).toBe(false);
    const again = await emit(ctx, "double_payment", { subject: "重复付款", body: "x", everyMin: 0 });
    expect(again.telegram || again.email !== "").toBe(true);
  } finally {
    captureTelegram(null);
    retail("0");
  }
});

test("the order watchdog's breaker: one alert when it trips, then one a day while it stays tripped", async () => {
  s.db.exec("INSERT OR REPLACE INTO job_state (key, value) VALUES ('superwatchdog_breaker_tripped', '1'), ('superwatchdog_breaker_reason', '1 anomalies at test'), ('superwatchdog_breaker_reminded_at', '0')");
  const first = await s.call("adminRunWatchdog", { apiKey: OWNER_KEY });
  expect(first).toMatchObject({ ok: true, breakerTripped: true, breakerAlert: "reminder", breakerReason: "1 anomalies at test" });
  for (let i = 0; i < 3; i++) expect((await s.call("adminRunWatchdog", { apiKey: OWNER_KEY })).breakerAlert).toBe("");
  s.db.exec("UPDATE job_state SET value = '0' WHERE key = 'superwatchdog_breaker_reminded_at'");
  expect((await s.call("adminRunWatchdog", { apiKey: OWNER_KEY })).breakerAlert).toBe("reminder");
  // a fresh trip is announced at once
  s.db.exec("INSERT OR REPLACE INTO job_state (key, value) VALUES ('superwatchdog_breaker_tripped', '0'), ('superwatchdog_consecutive_anomalies', '2')");
  s.db.query("INSERT INTO orders (id, email, lookup_secret_hash, spec_id, brand_name, spec_name, fulfillment_name, fulfillment_option_id, payment_name, payment_method, base_yuan, payable_yuan, status, payment_status, created_at, updated_at) VALUES ('SA-WD-ODD', 'odd@shop.cn', 'x', 1, 'b', 's', 'f', 1, 'p', 'alipay', 20000, 20000, '已提交', '待支付', ?, ?)").run(Date.now(), Date.now());
  const trip = await s.call("adminRunWatchdog", { apiKey: OWNER_KEY });
  expect(trip.breakerAlert).toBe("new");
  expect(state("superwatchdog_breaker_tripped")).toBe("1");
  expect((await s.call("adminRunWatchdog", { apiKey: OWNER_KEY })).breakerAlert).toBe("");
}, 120_000);

test("once retail has stopped, an empty card pool is no longer a watchdog item", async () => {
  s.db.exec("INSERT OR REPLACE INTO job_state (key, value) VALUES ('superwatchdog_breaker_tripped', '0'), ('superwatchdog_consecutive_anomalies', '0')");
  s.db.exec("UPDATE anomalies SET resolved_at = 1 WHERE kind = 'patrol_pool_empty'");
  const pools = (s.db.query("SELECT COUNT(*) n FROM voucher_pools").get() as { n: number }).n;
  retail("1");
  try {
    const r = await s.call("adminRunWatchdog", { apiKey: OWNER_KEY });
    expect(r.patrol.poolEmpty + r.patrol.poolLow).toBe(0);
  } finally {
    retail("0");
  }
  if (pools > 0) {
    const r = await s.call("adminRunWatchdog", { apiKey: OWNER_KEY });
    expect(r.patrol.poolEmpty + r.patrol.poolLow).toBeGreaterThan(0); // the seed's pools are watched while it sells
  }
}, 120_000);
