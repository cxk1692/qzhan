// Foundation merge (2026-10-30, docs/refactor/foundation-merge.md): every feature switch the merged
// branches brought starts OFF, and with all of them off the live shop's main flows behave as on main:
// an order is placed, paid and delivered, the feature tables stay empty, nothing is held, the site gate
// is idle. The other main flows have their own suites, which run unchanged on top of this merge:
// Alipay pay (alipay-flow, alipay, payment-gateways), delivery (core-flow, stock-linkage, manual-stock),
// GPT auto (gpt-auto, gpt-submit), agent site (agent-isolation, agent-alipay-handoff, agent-domains*),
// wholesaler (wholesale-pricing, wholesale-balance-race).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { settingDef } from "../src/core/settings_registry";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

// the switches the merged branches added (main's own switches keep their live values)
export const NEW_SWITCHES = [
  "alipay_page_pay_enabled", "rich_content_enabled", "banners_enabled", "uploads_enabled",
  "usdt_engine_enabled", "usdt_engine_shadow", "usdt_seen_email_enabled", "usdt_only_threshold_enabled",
  "delivery_floor_enabled", "receiving_change_delay_enabled",
  "agent_self_collect_enabled", "agent_perm_enabled", "agent_tiers_enabled",
  "referral_enabled", "lottery_enabled", "lottery_agent_sites", "share_enabled",
  "breaker_manual_enabled", "breaker_auto_enabled", "agent_domain_selfserve_enabled",
] as const;

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
}, 60_000);
afterAll(async () => {
  await s?.stop();
});

const value = (key: string) => (s.db.query("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | null)?.value;
const count = (sql: string) => (s.db.query(sql).get() as { n: number }).n;

describe("every new switch starts off", () => {
  test("registry default and the value after the migrations are 0 (or not set)", () => {
    for (const k of NEW_SWITCHES) {
      expect([k, settingDef(k)?.default]).toEqual([k, "0"]);
      expect([k, value(k) ?? "0"]).toEqual([k, "0"]);
    }
  });

  test("the storefront sees them off", async () => {
    const r = await s.call("getStorefront", {});
    for (const k of NEW_SWITCHES) expect([k, r.settings?.[k] ?? "0"]).toEqual([k, "0"]);
  });

  test("no breaker file, maintenance off, the patrol breaker not tripped", () => {
    expect(existsSync(join(s.dir, "BREAKER"))).toBe(false);
    expect(existsSync(join(s.dir, "MAINTENANCE"))).toBe(false);
    const wd = s.db.query("SELECT value FROM job_state WHERE key = 'superwatchdog_breaker_tripped'").get() as { value: string } | null;
    expect(wd?.value ?? "0").toBe("0");
  });
});

describe("with everything off the order flow is main's", () => {
  test("place → confirm → delivered, no holds, no feature rows", async () => {
    const email = uniqueEmail();
    const r = await s.call("createOrder", {
      specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, emailConfirm: email, lookupPassword: "lookup-1234",
      paymentProof: `ALIPAY-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    expect(r.ok).toBe(true);
    const id = r.order.id as string;
    const o = s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
    expect(o.status).toBe("已提交");
    expect(o.payable_yuan).toBe(146 + 30);
    expect(o.site_id).toBe("main");
    expect(o.collector).toBe("platform");
    const paid = await s.call("confirmPaid", { orderId: id, source: "admin", apiKey: OWNER_KEY });
    expect(paid.ok).toBe(true);
    const after = s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
    expect(["已支付", "已交付"]).toContain(after.status);
    expect(after.payment_status).toBe("已确认");
    // nothing new held it, and no switched-off feature touched it
    expect(count(`SELECT count(*) AS n FROM order_holds WHERE ref_id = '${id}' AND released_at IS NULL`)).toBe(0);
    expect(count("SELECT count(*) AS n FROM lottery_chances")).toBe(0);
    expect(count("SELECT count(*) AS n FROM referral_attributions")).toBe(0);
    expect(count("SELECT count(*) AS n FROM agent_sc_orders")).toBe(0);
    expect(count("SELECT count(*) AS n FROM payables WHERE kind != 'commission' AND kind != 'reversal'")).toBe(0);
  });

  test("USDT orders still get the random 6-decimal amount (the new engine is off)", async () => {
    const email = uniqueEmail();
    const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 1, email, emailConfirm: email, lookupPassword: "lookup-1234" });
    expect(r.ok).toBe(true);
    const o = s.db.query("SELECT usdt_amount, usdt_rate FROM orders WHERE id = ?").get(r.order.id) as any;
    expect(o.usdt_amount).toMatch(/^\d+\.\d{6}$/);
    expect(Number(o.usdt_rate)).toBeGreaterThan(6.64);
    expect(Number(o.usdt_rate)).toBeLessThanOrEqual(6.65);
  });

  test("the switched-off features refuse politely", async () => {
    expect((await s.call("lotteryPublicInfo", {})).enabled ?? false).toBe(false);
  });
});
