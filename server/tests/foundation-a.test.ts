// 地基 A (2026-10-25): alerts.emit, settings registry, site gate, identities, site ownership.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Actions } from "../src/actions";
import { JobsAdminActions } from "../src/jobs/admin_actions";
import { FulfillmentAdminActions } from "../src/modules/fulfillment_admin";
import { RestoredAdminActions } from "../src/modules/restored_admin";
import { AuthActions } from "../src/auth";
import { AiSupportActions } from "../src/ai_support";
import { FoundationAdminActions } from "../src/modules/foundation_admin";
import { RichContentActions } from "../src/modules/rich_content";
import { ShopSupplyActions } from "../src/modules/shop_supply";
import { SupplyBindActions } from "../src/modules/supply_bind";
import { BreakerActions } from "../src/modules/breaker_admin"; // L3 熔断
import { UsdtActions } from "../src/modules/usdt"; // USDT 聚合收款 (phase5-usdt.md)
import { SelfCollectActions } from "../src/modules/self_collect_actions"; // 合作伙伴自有收款 (phase5-self-collect.md)
import { AgentPermActions } from "../src/modules/agent_perm";
import { ReferralActions } from "../src/modules/referral";
import { LotteryActions } from "../src/modules/lottery";
import { ShareActions } from "../src/modules/share";
// main since 10-22: GPT 自动代充, legal documents, AI operator keys
import { GptAutoActions } from "../src/modules/gpt_auto";
import { LegalActions } from "../src/modules/legal";
import { AiOperatorActions } from "../src/ai_operator";
import { AiHostingActions } from "../src/modules/ai_hosting";
import { AgentDomainActions } from "../src/modules/agent_domains";
import { PlanActions } from "../src/modules/plan_actions";
import { ShopExportActions } from "../src/modules/shop_export";
import { ShopImportActions } from "../src/modules/shop_import";
import { BriefActions } from "../src/modules/brief";
import { PayCardActions } from "../src/modules/pay_cards";
import { SiteAddressActions } from "../src/modules/site_address";
import { TgAlertActions } from "../src/modules/tg_alerts";
import { TgGroupAdminActions } from "../src/modules/tg_group_admin";
import { HomeScreenActions } from "../src/modules/home_screen";
import { HmdListingActions } from "../src/modules/hmd_listing";
import { ACTION_CATEGORIES, ACTION_CATEGORY_NAMES } from "../src/core/action_categories";
import { alertDef, captureTelegram, emit } from "../src/core/alerts";
import { editableSettingKeys, publicSettingKeys, SETTINGS } from "../src/core/settings_registry";
import { attachIdentity, breakerTotpConfirm, breakerTotpSetup, samePerson, verifyBreakerTotp } from "../src/core/identity";
import { handleTelegramUpdates } from "../src/core/telegram";
import { totpCode } from "../src/totp";
import type { Ctx } from "../src/space-sdk";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
let ctx: Ctx;
beforeAll(async () => {
  s = await startServer();
  const d = drizzle(s.db);
  ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
}, 60_000);
afterAll(async () => {
  await s?.stop();
});

describe("site gate: every action has a category", () => {
  test("no action is missing from ACTION_CATEGORIES (add yours when you add an action)", () => {
    const all = Object.keys({ ...Actions, ...ShopSupplyActions, ...SupplyBindActions, ...TgAlertActions, ...TgGroupAdminActions, ...JobsAdminActions, ...FulfillmentAdminActions, ...RestoredAdminActions, ...AuthActions, ...AiSupportActions, ...FoundationAdminActions, ...RichContentActions, ...BreakerActions, ...UsdtActions, ...SelfCollectActions, ...AgentPermActions, ...ReferralActions, ...LotteryActions, ...ShareActions, ...GptAutoActions, ...LegalActions, ...AiOperatorActions, ...AiHostingActions, ...AgentDomainActions, ...PlanActions, ...ShopExportActions, ...ShopImportActions, ...BriefActions, ...PayCardActions, ...SiteAddressActions, ...HomeScreenActions, ...HmdListingActions });
    const missing = all.filter((n) => !Object.hasOwn(ACTION_CATEGORIES, n));
    expect(missing).toEqual([]);
    const stale = Object.keys(ACTION_CATEGORIES).filter((n) => !all.includes(n));
    expect(stale).toEqual([]);
    for (const c of Object.values(ACTION_CATEGORIES)) expect(ACTION_CATEGORY_NAMES as readonly string[]).toContain(c);
  });
});

describe("site gate: maintenance and breaker files", () => {
  test("maintenance by category: admin open, orders closed, the old open reads still open", async () => {
    const flag = join(s.dir, "MAINTENANCE");
    writeFileSync(flag, "");
    await Bun.sleep(3200);
    try {
      expect((await s.raw("createOrder", {})).status).toBe(503);
      expect((await s.raw("agentPortalLogin", {})).status).toBe(503);
      expect((await s.raw("getStorefront", {})).status).toBe(200);
      expect((await s.raw("listCards", {})).status).not.toBe(503);
      expect((await s.call("adminListJobs", { apiKey: OWNER_KEY })).ok).toBe(true);
      expect((await s.raw("confirmPaid", {})).status).not.toBe(503);
    } finally {
      rmSync(flag);
    }
    await Bun.sleep(3200);
  }, 20_000);

  test("breaker level 1 stops new orders, level 3 locks everything but the owner; a broken file keeps the last level", async () => {
    const file = join(s.dir, "BREAKER");
    try {
      writeFileSync(file, JSON.stringify({ level: 1, reason: "test", by: "test", at: Date.now() }));
      await Bun.sleep(2300);
      const r = await s.raw("createOrder", {});
      expect(r.status).toBe(503);
      expect(((await r.json()) as any).error).toBe("circuit_open");
      expect((await s.raw("getStorefront", {})).status).toBe(200);
      writeFileSync(file, JSON.stringify({ level: 3, reason: "test", by: "test", at: Date.now() }));
      await Bun.sleep(2300);
      expect((await s.raw("getStorefront", {})).status).toBe(503);
      expect((await fetch(`${s.url}/`)).status).toBe(503);
      expect((await s.call("adminListJobs", { apiKey: OWNER_KEY })).ok).toBe(true);
      writeFileSync(file, "{not json");
      await Bun.sleep(2300);
      expect((await s.raw("getStorefront", {})).status).toBe(503); // still level 3
    } finally {
      rmSync(file, { force: true });
    }
    await Bun.sleep(2300);
    expect((await s.raw("getStorefront", {})).status).toBe(200);
  }, 30_000);
});

describe("settings registry", () => {
  // main's hand-written list at the merge (2026-10-30): the company facts left it with the legal documents (main 10-23);
  // main added the GPT auto top-up, apply limits, wholesale spec price, sourced manual delivery, key-login end date
  const OLD_ALLOWED = ["black_gold_price_ratio_gpt", "wholesale_spec_price_enabled", "partner_key_login_until", "legal_partner_accept_required", "sourced_manual_delivery_enabled",
    "gpt_auto_enabled", "gpt_fee_buffer_usd", "gpt_balance_alert_usd", "gpt_max_inflight", "gpt_pool_target", "gpt_pool_auto_adopt", "gpt_card_max_success", "gpt_max_cards_per_order", "gpt_region_allowlist", "gpt_region_min_success_pct", "gpt_daily_cap",
    "card_apply_ip_per_hour", "card_apply_global_per_hour", "card_recharge_ip_per_hour", "card_recharge_global_per_hour", "agent_apply_ip_per_hour", "agent_apply_global_per_hour","global_usdt_rate", "usdt_address", "usdt_network", "alipay_receiver", "alipay_note", "alipay_payment_url", "alipay_qr_url", "agent_poster_url", "email_footer_text", "contact_email", "contact_intro", "watchdog_threshold_min", "watchdog_email_cooldown_hours", "nudge_cooldown_hours", "coupon_device_daily_limit", "site_timezone", "agent_markup_platform_cut_pct", "black_gold_price_ratio", "site_theme", "alipay_wap_fee_rate", "xunhu_fee_rate", "wholesaler_contact_twitter", "wholesaler_usdt_address", "wholesaler_usdt_network", "wholesaler_min_recharge_usdt", "gpt_auto_max_usd", "gpt_auto_balance_alert_usd", "gpt_auto_card_product_code", "gpt_auto_card_initial_usd", "risk_score_threshold", "alipay_daily_limit", "risk_refuse_score", "risk_refuse_enabled", "email_monthly_quota", "email_recipient_daily_max", "email_code_inline_max_yuan", "alert_from", "usdt_amount_tolerance", "usdt_bsc_address", "translate_enabled", "translate_model", "legal_effective_date", "legal_consent_required", "auth_session_hours", "auth_step_up_minutes", "risk_confirm_min", "risk_confirm_max", "ai_support_enabled", "ai_support_provider", "ai_support_daily_max", "ai_support_ip_per_10min", "ai_support_ip_per_day", "ai_support_max_chars", "ai_support_max_turns", "ai_support_use_articles", "ai_support_use_products", "ai_cf_model", "ai_anthropic_model"];
  test("every key the old hand-written list allowed is still editable", () => {
    const ed = editableSettingKeys();
    expect(OLD_ALLOWED.filter((k) => !ed.has(k))).toEqual([]);
    expect(new Set(SETTINGS.map((d) => d.key)).size).toBe(SETTINGS.length);
    expect(publicSettingKeys().has("site_theme")).toBe(true);
  });
  const set = (key: string, value: string) => s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key, value });
  test("validation comes from the registry", async () => {
    expect((await set("superwatchdog_breaker_tripped", "0")).reason).toStartWith("setting_not_editable");
    expect((await set("auth_session_hours", "200")).reason).toStartWith("setting_invalid");
    expect((await set("ai_support_enabled", "2")).reason).toBe("setting_invalid: 开关只能填 0 或 1");
    expect((await set("ai_support_daily_max", "1.5")).reason).toStartWith("setting_invalid");
    expect((await set("email_monthly_quota", "")).reason).toStartWith("setting_invalid");
    expect((await set("global_usdt_rate", "0")).reason).toStartWith("product_rate_invalid");
    expect((await set("site_theme", "nope")).reason).toStartWith("setting_invalid");
    expect((await set("alert_from", "bad from")).reason).toStartWith("setting_invalid");
    expect((await set("nudge_cooldown_hours", "0")).ok).toBe(true);
    expect((await set("ai_support_daily_max", "500")).ok).toBe(true);
    expect((await set("site_theme", "jelly")).ok).toBe(true);
  });
  test("secrets are write-only on the payment settings page", async () => {
    s.db.query("INSERT INTO settings (key, value) VALUES ('ai_cf_api_token', 'sealed-x') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    const r = await s.call("adminGetPaymentSettings", { apiKey: OWNER_KEY });
    expect(r.settings.ai_cf_api_token).toBeUndefined();
    expect(r.settings.ai_cf_api_token_set).toBe("1");
    expect(r.settings.turnstile_secret_key).toBeUndefined();
  });
  test("runtime state moved to job_state: the watchdog breaker reset writes there", async () => {
    s.db.query("INSERT INTO job_state (key, value) VALUES ('superwatchdog_breaker_tripped', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
    const r = await s.call("adminResetSuperWatchdogBreaker", { apiKey: OWNER_KEY });
    expect(r.ok).toBe(true);
    expect((s.db.query("SELECT value FROM job_state WHERE key = 'superwatchdog_breaker_tripped'").get() as any).value).toBe("0");
  });
});

describe("alerts.emit", () => {
  test("registry: exact, prefix and default rows", () => {
    expect(alertDef("risk_hold").severity).toBe("urgent");
    expect(alertDef("usdt_address_usdt_bsc_address").always).toBe(true);
    expect(alertDef("something-new").key).toBe("*");
  });
  test("one window per kind: the second is held back and counted into the next", async () => {
    const sent: string[] = [];
    captureTelegram((t) => sent.push(t));
    try {
      const a = await emit(ctx, "test_kind_x", { subject: "A", body: "first", everyMin: 10, destinations: ["telegram"] });
      const b = await emit(ctx, "test_kind_x", { subject: "B", body: "second", everyMin: 10, destinations: ["telegram"] });
      expect(a.throttled).toBe(false);
      expect(b.throttled).toBe(true);
      s.db.query("UPDATE alert_throttle SET last_sent_at = 0 WHERE kind = 'test_kind_x'").run();
      const c = await emit(ctx, "test_kind_x", { subject: "C", body: "third", everyMin: 10, destinations: ["telegram"] });
      expect(c.throttled).toBe(false);
      expect(sent.length).toBe(2);
      expect(sent[1]).toContain("另有 1 条");
      const d = await emit(ctx, "usdt_address_usdt_address", { subject: "D", body: "addr", destinations: ["telegram"] });
      const e = await emit(ctx, "usdt_address_usdt_address", { subject: "E", body: "addr", destinations: ["telegram"] });
      expect(d.throttled || e.throttled).toBe(false); // security alerts are never held back
    } finally {
      captureTelegram(null);
    }
  });
  test("a todo goes on the dashboard when the kind has that destination", async () => {
    captureTelegram(() => {});
    try {
      await emit(ctx, "delivery_floor", { subject: "floor", body: "b", todo: { orderId: "SA-T-1", title: "低于成本" }, destinations: ["todo"] });
      const row = s.db.query("SELECT kind, title FROM anomalies WHERE order_id = 'SA-T-1'").get() as any;
      expect(row.kind).toBe("delivery_floor");
    } finally {
      captureTelegram(null);
    }
  });
});

describe("Telegram commands (jobs process)", () => {
  test("only the owner's chat counts; 状态 answers the gate state", async () => {
    const replies: string[] = [];
    const r = await handleTelegramUpdates(ctx, [
      { update_id: 1, message: { chat: { id: 999 }, text: "状态" } },
      { update_id: 2, message: { chat: { id: 123 }, text: "状态" } },
      { update_id: 3, message: { chat: { id: 123 }, text: "随便说说" } },
    ], "123", async (t) => { replies.push(t); });
    expect(r).toEqual({ handled: 1, ignored: 2 });
    expect(replies[0]).toContain("熔断档位");
  });
});

describe("accounts and identities", () => {
  test("one account per email; partner and promoter exclude each other", () => {
    const email = uniqueEmail();
    const a = attachIdentity(ctx, { email, kind: "agent", refId: 90001 });
    expect(a.ok).toBe(true);
    const w = attachIdentity(ctx, { email: email.toUpperCase(), kind: "wholesaler", refId: 90001 });
    expect(w.ok && a.ok && w.accountId === a.accountId).toBe(true);
    const p = attachIdentity(ctx, { email, kind: "promoter", refId: 90001 });
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reason).toStartWith("identity_conflict");
  });
  test("samePerson by email, account, device, IP or payout account", () => {
    expect(samePerson(ctx, { email: "A@x.com" }, { email: "a@x.com" }).by).toEqual(["email"]);
    expect(samePerson(ctx, { device: "d1", ip: "1.1.1.1" }, { device: "d1", ip: "198.51.100.2" }).by).toEqual(["device"]);
    expect(samePerson(ctx, { payoutAccountHash: "h" }, { payoutAccountHash: "h" }).same).toBe(true);
    expect(samePerson(ctx, { email: "x@y.com" }, { email: "z@y.com" }).same).toBe(false);
  });
  test("breaker TOTP: its own seed, each code once, backup codes once", () => {
    const setup = breakerTotpSetup(ctx);
    expect(setup.backupCodes.length).toBe(10);
    const secret = new URL(setup.otpauthUrl).searchParams.get("secret")!;
    expect(verifyBreakerTotp(ctx, totpCode(secret))).toBe(false); // not bound yet
    expect(breakerTotpConfirm(ctx, totpCode(secret, Date.now() - 30_000))).toBe(true);
    const code = totpCode(secret);
    expect(verifyBreakerTotp(ctx, code)).toBe(true);
    expect(verifyBreakerTotp(ctx, code)).toBe(false); // replay
    expect(verifyBreakerTotp(ctx, setup.backupCodes[0]!)).toBe(true);
    expect(verifyBreakerTotp(ctx, setup.backupCodes[0]!)).toBe(false);
  });
});

describe("site ownership", () => {
  test("a new order is stamped with its site and collector once", async () => {
    const email = uniqueEmail();
    const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email, emailConfirm: email, lookupPassword: "lookup-1234", paymentProof: `ALIPAY-${Date.now()}` });
    expect(r.ok).toBe(true);
    const o = s.db.query("SELECT site_id, collector FROM orders WHERE id = ?").get(r.order.id) as any;
    expect(o).toEqual({ site_id: "main", collector: "platform" });
  });
});
