// 托管店 (B 端清单第 5 步「剥离 aiqq.io 自己的东西」, 2026-10-31).
//
// A hosted shop is a customer's shop that we run. It is marked in the shop's own environment file
// (SA_HOSTED_SHOP=1), never by a setting the shop owner could change. In a hosted shop:
//   - 开卡 and 卡片充值 do not exist: the customer and admin actions answer as switched off (hostedRefusal,
//     asked by server.ts before anything else) and the pages hide them (the page gets <meta name="hosted-shop">).
//   - none of aiqq.io's own data comes along: initHostedShop runs once on the shop's first start and empties
//     what a new database is seeded with for aiqq.io (our USDT addresses, contacts, products, legal texts,
//     FAQ, upstreams, demo cards, our company details). GPT 代充, agents and wholesalers stay: their upstreams
//     and accounts are the shop owner's own, entered in the shop's admin.
// It only ever clears a new database: one with orders, card applications, GPT orders or payments in it is
// left alone (a misplaced SA_HOSTED_SHOP=1 on aiqq.io must not wipe it), and an alert says why.
import type { Ctx } from "../space-sdk";
import { emit } from "./alerts";
import { auditRow, now, sq } from "./db";
import { stateGet, stateSet } from "./job_state";
import { LEGAL_TEMPLATES, SELF_HOSTED_LEGAL_TEMPLATES, TEMPLATE_NOTE, TEMPLATE_UPDATE_NOTE } from "../legal_templates";

export function isHostedShop(): boolean {
  return (process.env.SA_HOSTED_SHOP ?? "").trim() === "1";
}
/**
 * 单店版: the owner runs this shop on their own server (docker/start.ts sets SA_HOSTED_SHOP=1 and SA_SELF_HOSTED=1). It is a shop
 * like a hosted one (the demo data cleared, 开卡 off), but nobody else runs it: no 总控台, no plan, every feature on, the
 * owner's own keys for mail and AI, and its calls to suppliers go out directly from the owner's own server.
 */
export function isSelfHosted(): boolean {
  return isHostedShop() && (process.env.SA_SELF_HOSTED ?? "").trim() === "1";
}
/** Where owner alerts go when the setting alert_email is empty: nowhere (the installer writes the e-mail it was given). */
export function defaultAlertEmail(): string {
  return "";
}

/** 开卡 / 卡片充值: the customer's side, and the admin's 开卡充值 center with its card platforms. */
export const HOSTED_OFF_ACTIONS = new Set([
  "applyForCard", "rechargeCard", "viewCard", "listCards", "confirmCardApplicationPaid", "confirmCardRechargePaid",
  "adminCardCenterOverview", "adminCardLedger", "adminCardLedgerDetail", "adminManualCardComplete", "adminManualIssueCard",
  "adminQuickVerifyCardProof", "adminRefundCardRecord", "adminRetryCardIssue", "adminSavePlatformKyc",
  "adminSetCardPlatformLifecycle", "adminTestCardPlatform", "adminUpsertCardPlatform",
]);
export const HOSTED_OFF_REASON = "feature_off: 本店没有开卡和卡片充值";
/** 2026-11-03 code check 4 (K): aiqq.io's own pages are out of a hosted shop's menu (adminPages.ts aiqqOnly); their actions are
 *  refused on the server too: 上线和自检、自动任务、故障演练、旧版 GPT 订单, and 合作伙伴自有收款 (paused in hosted shops). */
export const HOSTED_AIQQ_ONLY_ACTIONS = new Set([
  // 采购方管理: its key comes from an environment variable of the server, which an owner can't set. Shops connect a supplier in 货源
  "adminUpsertRestockProvider",
  "adminGetDeployment", "adminSetDeploymentCheck", "adminUpdateDeploymentProfile", "adminDeploymentPurgePreview", "adminPurgeDemoData", "adminPromoteDeployment",
  "adminListJobs", "adminRunJobNow", "adminUpdateJob",
  "adminListDrills", "adminRunDrills", "adminRepairDrillLeak",
  "adminListGptSubscriptions", "adminGetGptSubscription", "adminAnalyzeGptFulfillment", "adminCancelGptSubscription", "adminMarkGptSubscriptionComplete", "adminRetryGptSubscription",
]);
const SELF_COLLECT_ACTION = /^(admin|agent)Sc[A-Z]/;
/** Q站 自助开店 (modules/qzhan_sales.ts): the 官网 sells shops; a shop does not */
const QZHAN_SALES_ACTION = /^(admin)?[qQ]zhan[A-Z]/;
export const HOSTED_AIQQ_ONLY_REASON = "aiqq_only: 这是平台自己用的功能，本店没有";
/** The answer for an action a hosted shop does not have, or "" to go on. */
export function hostedRefusal(action: string): string {
  if (!isHostedShop()) return "";
  if (HOSTED_OFF_ACTIONS.has(action)) return HOSTED_OFF_REASON;
  return HOSTED_AIQQ_ONLY_ACTIONS.has(action) || SELF_COLLECT_ACTION.test(action) || QZHAN_SALES_ACTION.test(action) ? HOSTED_AIQQ_ONLY_REASON : "";
}

// what a new database brings for aiqq.io (checked on a fresh database, 2026-10-31)
const CLEARED_TABLES = [
  "usdt_addresses", "contact_methods", "legal_documents", "ai_faq", "articles", "banners",
  "spec_automations", "spec_fulfillment_methods", "spec_payment_methods", "coupons", "voucher_codes", "voucher_pools",
  "specs", "brands", "categories", "restock_providers", "card_registry", "card_platforms", "agents",
];
const CLEARED_SETTINGS = [
  "usdt_address", "alipay_receiver", "contact_email", "contact_intro", "deployment_domain", "production_domain",
  "company_legal_name", "company_address", "support_email", "privacy_email", "support_hours",
  "cf_saas_cname_target", "turnstile_site_key", "turnstile_secret_key",
  // seeded as https://www.alipay.com (0006): the 收款码 page then showed 「去支付宝支付」 with no link of the owner's
  "alipay_payment_url",
];
/** a database counts as new while none of these has a row */
const BUSINESS_TABLES = ["orders", "card_applications", "card_recharges", "gpt_subscriptions", "payments"];
const DONE_KEY = "hosted_shop_initialized_at";

export type HostedInit = { ran: boolean; reason: string; cleared: Record<string, number> };

/** Once, on a hosted shop's first start: empty aiqq.io's seeded data out of the new database. */
export function initHostedShop(ctx: Ctx): HostedInit {
  const cleared: Record<string, number> = {};
  if (!isHostedShop()) return { ran: false, reason: "not_hosted", cleared };
  if (stateGet(ctx, DONE_KEY)) return { ran: false, reason: "already_done", cleared };
  const db = sq(ctx);
  const has = (t: string) => !!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const busy = BUSINESS_TABLES.filter((t) => has(t) && db.query(`SELECT 1 FROM "${t}" LIMIT 1`).get());
  if (busy.length) {
    const reason = `not_new: 数据库里已经有 ${busy.join("、")}，没有清空`;
    console.error(`[hosted] ${reason}`);
    void emit(ctx, "hosted_init_refused", { subject: "【AI基地】托管店初始化没有执行", body: `SA_HOSTED_SHOP=1，但这个数据库不是新的（${busy.join("、")} 里有数据），没有清空任何东西。请确认这台服务器是不是放错了环境变量。`, always: true });
    return { ran: false, reason, cleared };
  }
  db.transaction(() => {
    // legal_documents is append-only (a trigger refuses deletes); a new shop must not keep aiqq.io's texts, so the
    // trigger is lifted for this one delete and put back exactly as it was
    const guard = db.query("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'legal_documents_no_delete'").get() as { sql: string } | null;
    if (guard) db.exec("DROP TRIGGER legal_documents_no_delete");
    for (const t of CLEARED_TABLES) if (has(t)) cleared[t] = db.query(`DELETE FROM "${t}"`).run().changes;
    if (guard) db.exec(guard.sql);
    cleared.legal_templates = insertLegalTemplates(ctx);
    const settings = db.query(`UPDATE settings SET value = '' WHERE key IN (${CLEARED_SETTINGS.map(() => "?").join(", ")})`).run(...CLEARED_SETTINGS).changes;
    cleared.settings = settings;
    // the email instances were seeded with aiqq.io's sender address
    if (has("email_instances")) cleared.email_instances = db.query("UPDATE email_instances SET from_address = '' WHERE from_address LIKE '%stargpt.org' OR from_address LIKE '%aiqq.io'").run().changes;
    // the per-product payment and delivery options of the products that went, and the drill payment method
    for (const t of ["payment_options", "fulfillment_options"]) if (has(t)) cleared[t] = db.query(`DELETE FROM "${t}" WHERE spec_id NOT IN (SELECT id FROM specs)`).run().changes;
    if (has("payment_methods")) cleared.payment_methods = db.query("DELETE FROM payment_methods WHERE name LIKE '%演练%'").run().changes;
    // aiqq.io's own delivery methods (2026-11-02: the demo shop still offered 开卡自付 and aiqq.io's 代付 wording); the
    // owner makes their own (e.g. 自动发货 for codes)
    if (has("fulfillment_methods")) cleared.fulfillment_methods = db.query("DELETE FROM fulfillment_methods WHERE name IN ('演练办理方式', '开卡自付', '登录信息代付')").run().changes;
    // the footer's technical-provider line (店铺资料): the shop is the customer's, the software is ours
    db.query("INSERT INTO settings (key, value) VALUES ('tech_provider_name', 'Q站') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    stateSet(ctx, DONE_KEY, String(now()));
    auditRow(ctx, "system", "hosted.initialized", "shop", { cleared }, { operatorType: "system" });
  })();
  console.log(`[hosted] new hosted shop: aiqq.io data cleared ${JSON.stringify(cleared)}`);
  return { ran: true, reason: "ok", cleared };
}

/** 法律页面模板: each document as version 1 when the shop has none of it (a new shop, or one opened before that template existed).
 *  A document still on our template (its newest version is ours) moves to the new text as a new version when the template
 *  changes. The moment an owner saves their own version, it is theirs and is never touched again. */
function insertLegalTemplates(ctx: Ctx): number {
  const db = sq(ctx);
  const at = now();
  const insert = db.query("INSERT INTO legal_documents (doc_type, version, effective_at, body_zh_md, body_en_md, change_note, is_major, created_by, created_at, published_at) VALUES (?, ?, ?, ?, ?, ?, 0, 'system', ?, ?)");
  let n = 0;
  // 单店版: the same documents in its own words (no technical provider in between)
  for (const [doc, t] of Object.entries(isSelfHosted() ? SELF_HOSTED_LEGAL_TEMPLATES : LEGAL_TEMPLATES)) {
    const last = db.query("SELECT version, created_by, body_zh_md, body_en_md FROM legal_documents WHERE doc_type = ? ORDER BY version DESC LIMIT 1").get(doc) as { version: number; created_by: string; body_zh_md: string; body_en_md: string } | null;
    if (last && (last.created_by !== "system" || (last.body_zh_md === t.zh && last.body_en_md === t.en))) continue;
    insert.run(doc, last ? last.version + 1 : 1, at, t.zh, t.en, last ? TEMPLATE_UPDATE_NOTE : TEMPLATE_NOTE, at, at);
    n++;
  }
  return n;
}
/**
 * Jobs a hosted shop always runs (JobDef.hostedOn): its owner has no 定时任务 page, so a job that starts off would stay off for good.
 * 2026-11-10: 卡密库存's 「自动补货」 switch did nothing in any shop because restock-run (off until someone checks the suppliers) was never
 * on; in a shop the owner's own switch on each 卡密库存 is that check. Every start; returns the jobs it switched on.
 */
export function hostedJobsOn(db: { query(sql: string): { run(...a: string[]): { changes: number } } }, keys: string[]): number {
  if (!isHostedShop()) return 0;
  let n = 0;
  for (const k of keys) n += db.query("UPDATE jobs SET enabled = 1 WHERE key = ? AND enabled = 0").run(k).changes;
  return n;
}
/** 后台重整第 4 步 (一页上架商品): the two ways to deliver that every hosted shop has; a code product is delivered from its
 *  卡密库存 (inventory mode pool), so 「自动发卡密」 needs no instance; 「人工发货」 puts the order in the 待人工 queue. */
export const HOSTED_DELIVERY_METHODS = [
  { name: "自动发卡密", description: "付款后自动从卡密库存发给顾客" },
  { name: "人工发货", description: "付款后由店主手动发货" },
] as const;
/** Every start of a hosted shop: the delivery methods above, a first category when there is none, and Beijing time when no
 *  time zone is set (a shop that opened before them gets them on its next start; what the owner already has is left alone). */
export function ensureHostedDefaults(ctx: Ctx): number {
  if (!isHostedShop()) return 0;
  try {
    const db = sq(ctx);
    let added = 0;
    for (const [i, m] of HOSTED_DELIVERY_METHODS.entries()) {
      if (db.query("SELECT 1 FROM fulfillment_methods WHERE name = ?").get(m.name)) continue;
      db.query("INSERT INTO fulfillment_methods (name, description, price_delta_yuan, bound_instance_key, required_fields_json, required_capability, is_active, sort_order) VALUES (?, ?, 0, '', '[]', '', 1, ?)").run(m.name, m.description, i);
      added++;
    }
    if (!db.query("SELECT 1 FROM categories LIMIT 1").get()) {
      db.query("INSERT INTO categories (name, icon, description, sort_order, is_active, show_empty) VALUES ('全部商品', '', '', 0, 1, 0)").run();
      added++;
    }
    // 后台重整第 6 步: a hosted shop's customers are in Asia; its days (首页、经营日报、结算) start in Beijing time unless the
    // owner picks another zone in 店铺资料. Once per shop: the seeded Europe/London (aiqq.io's own zone, never the owner's
    // choice before this page existed) or no zone at all becomes Asia/Shanghai; after that the owner's choice stays.
    if (stateGet(ctx, "hosted_tz_default") !== "1") {
      const tz = (db.query("SELECT value FROM settings WHERE key = 'site_timezone'").get() as { value: string } | null)?.value;
      if (!tz || tz === "Europe/London") {
        db.query("INSERT INTO settings (key, value) VALUES ('site_timezone', 'Asia/Shanghai') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
        added++;
      }
      stateSet(ctx, "hosted_tz_default", "1");
    }
    if (added) auditRow(ctx, "system", "hosted.defaults", "shop", { added }, { operatorType: "system" });
    return added;
  } catch (e) {
    console.error("[hosted] defaults:", e);
    return 0;
  }
}

/** Every start of a hosted shop: the templates of any of those documents it still lacks. */
export function ensureLegalTemplates(ctx: Ctx): number {
  if (!isHostedShop()) return 0;
  try {
    const n = insertLegalTemplates(ctx);
    if (n) auditRow(ctx, "system", "hosted.legal_templates", "legal", { added: n }, { operatorType: "system" });
    return n;
  } catch (e) {
    console.error("[hosted] legal templates:", e);
    return 0;
  }
}
