// starry-ai-v2 standalone server.
//
// A single Bun process that replaces the hosted artifact runtime:
//   - serves the built client statics from ../public
//   - exposes POST /actions, the exact RPC endpoint the built client calls
//     (see client/src/api.ts: createActionClient POSTs {action, args,
//     actionCallId} as JSON to "./actions" and reads `{data}` on success)
//
// DB: one SQLite file (env SA_DB_PATH). On boot, any not-yet-applied SQL
// files from ../drizzle (sorted 0001..NNNN) are applied in order; statements
// are split on the standard drizzle "--> statement-breakpoint" marker.
// Applied migrations are tracked in `__standalone_migrations`.
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, normalize } from "node:path";
import { Actions, migrateCardNumbers, migrateGptPlansToSpecs, migrateInstanceSecrets, migrateOrderSecrets, markPlatformMail, migrateStoredPlaintext, processGatewayNotify, resolveCaller, sendRiskAlert } from "./actions";
import { PAYMENT_ADAPTERS } from "./plugins/registry";
import { realClientIp } from "./client_ip";
import { JobsAdminActions } from "./jobs/admin_actions";
import { RestoredAdminActions } from "./modules/restored_admin";
import { FulfillmentAdminActions } from "./modules/fulfillment_admin";
import { GptAutoActions } from "./modules/gpt_auto";
import { AgentDomainActions, challengeBody } from "./modules/agent_domains";
// L3 账号安全 (2026-10-22): password + TOTP login, HttpOnly session cookie, step-up
import { AUTH_ACTION_NAMES, AuthActions, SESSION_ARG_BY_KIND, beginRequest, cookieSecure, fromBrowserPage, isSessionToken, keyLoginClosedReason, ownerSessionOf, runWithRequest, sessionGate, sessionTokenOf } from "./auth";
import { AiSupportActions } from "./ai_support";
import { LegalActions, PARTNER_GATED_ACTIONS, partnerLegalGate } from "./modules/legal";
import { AI_OPERATOR_KEY_PREFIX, AiOperatorActions, maskForOperator } from "./ai_operator";
import { operatorMcp } from "./modules/operator_mcp";
import { AiHostingActions, setManualRegistry } from "./modules/ai_hosting"; // AI 托管: 手册、待办、笔记
import { RichContentActions } from "./modules/rich_content"; // 商品富文本 + 横幅 (phase5-rich-content.md)
import { FoundationAdminActions } from "./modules/foundation_admin";
import { UsdtActions } from "./modules/usdt"; // USDT 聚合收款 (phase5-usdt.md)
import { SelfCollectActions } from "./modules/self_collect_actions"; // 合作伙伴自有收款 (phase5-self-collect.md)
import { AgentPermActions, withAgentPermissions } from "./modules/agent_perm"; // 合作后台权限和分级 (phase5-agent-perm.md)
import { setOpLogIpSource } from "./core/agent_perm";
import { currentRequest } from "./auth";
import { ReferralActions } from "./modules/referral"; // 推广员 L6 (phase5-referral.md)
import { LotteryActions } from "./modules/lottery"; // 抽奖转盘 L7 (phase5-lottery.md)
import { ShareActions, handleShareRoute, matchShareRoute } from "./modules/share"; // 商品分享 (phase5-share.md)
import { breakerLevel, configureSiteGate, gateCheck, gatePausedNow, maintenanceOn, notePauseState } from "./core/site_gate";
import { emit as emitAlert } from "./core/alerts";
import { DEFAULT_SITE_NAME, isMainSite, siteName } from "./core/brand";
import { settingRaw } from "./core/db";
import { SHOP_TEMPLATES } from "./core/settings_registry";
import { ensureHostedDefaults, ensureLegalTemplates, hostedRefusal, initHostedShop, isHostedShop, isSelfHosted } from "./core/hosted";
import { syncMainOperator } from "./core/main_operator";
import { syncLegalChanges } from "./core/legal_sync";
import { currentPlan, effectiveShopTemplate, kycPending, planRefusal } from "./core/plan";
import { repairSavedSupplyInstances } from "./core/upstream_hosts";
import { aupRefusal, enforcePlatformRules } from "./core/platform"; // 合规 (B 端清单第 6 步)
import { ACTION_CATEGORIES } from "./core/action_categories";
import { PlanActions } from "./modules/plan_actions"; // 套餐开关 (B 端清单第 3 步)
import { ShopSupplyActions } from "./modules/shop_supply"; // 店主之间批发
import { SupplyBindActions } from "./modules/supply_bind"; // 货源平台 › 用在哪些商品 (2026-11-10)
import { BriefActions } from "./modules/brief"; // 首页经营简报、开店清单、经营日报 (后台重整第 3 步)
import { PayCardActions } from "./modules/pay_cards"; // 收款卡片 (后台重整第 5 步)
import { CollectFieldActions } from "./modules/collect_fields"; // 顾客填账号发货 (功能挂件 collect_fields)
import { SiteAddressActions } from "./modules/site_address"; // 店主自己换网址前缀 (2026-11-03)
import { HomeScreenActions, homeIcons, type HomeIcons } from "./modules/home_screen"; // 添加到手机主屏幕 (2026-12-01)
import { TgAlertActions } from "./modules/tg_alerts"; // Telegram 提醒
import { TgGroupAdminActions } from "./modules/tg_group_admin"; // Telegram 群机器人
import { ShopExportActions } from "./modules/shop_export"; // 导出全部数据 (B 端清单第 2b 步)
import { ShopImportActions } from "./modules/shop_import"; // 单店版搬家：导入托管店的「导出全部数据」
import { retailClosedRefusal } from "./core/retail"; // 停止零售 (B 端清单第 0 步)
import { syncIdentities } from "./core/identity";
import { runWithSite, siteFromHost } from "./core/site";
import { createFloodShield } from "./core/flood_shield";
import { GuessGuard, deviceCookieHeader, deviceFor, deviceKey, loginAccount, lookupTargets, makeDeviceToken, type GuardEvent, type Ticket } from "./core/guess_guard"; // 防猜密码 (2026-11-09)
// L3 熔断 (phase5-breaker.md): the owner's panel, the per-request part of the gate, the rule engine's counters
import { BreakerActions } from "./modules/breaker_admin";
import { breakerRequestGate, noteActionResult } from "./modules/breaker_gate";
import { noteSignal } from "./core/breaker";
import { checkMonitorHeartbeat } from "./core/breaker_rules";

// All RPC actions: the main table plus the jobs admin page, pluggable fulfilment, auth and AI customer service.
// 合作权限 (phase5-agent-perm.md): every existing agent action goes through one agentCan() check (a pass-through while agent_perm_enabled = 0)
const AllActions: Record<string, ActionDef> = withAgentPermissions({ ...(Actions as Record<string, ActionDef>), ...(ShopSupplyActions as Record<string, ActionDef>), ...(SupplyBindActions as Record<string, ActionDef>), ...(CollectFieldActions as Record<string, ActionDef>), ...(AiHostingActions as Record<string, ActionDef>), ...(TgAlertActions as Record<string, ActionDef>), ...(TgGroupAdminActions as Record<string, ActionDef>), ...(JobsAdminActions as Record<string, ActionDef>), ...(FulfillmentAdminActions as Record<string, ActionDef>), ...(GptAutoActions as Record<string, ActionDef>), ...(AgentDomainActions as Record<string, ActionDef>), ...(RestoredAdminActions as Record<string, ActionDef>), ...(AuthActions as Record<string, ActionDef>), ...(AiSupportActions as Record<string, ActionDef>), ...(LegalActions as Record<string, ActionDef>), ...(AiOperatorActions as Record<string, ActionDef>), ...(FoundationAdminActions as Record<string, ActionDef>), ...(RichContentActions as Record<string, ActionDef>), ...(BreakerActions as Record<string, ActionDef>), ...(UsdtActions as Record<string, ActionDef>), ...(SelfCollectActions as Record<string, ActionDef>), ...(ReferralActions as Record<string, ActionDef>), ...(LotteryActions as Record<string, ActionDef>), ...(ShareActions as Record<string, ActionDef>), ...(AgentPermActions as Record<string, ActionDef>), ...(PlanActions as Record<string, ActionDef>), ...(ShopExportActions as Record<string, ActionDef>), ...(ShopImportActions as Record<string, ActionDef>), ...(BriefActions as Record<string, ActionDef>), ...(PayCardActions as Record<string, ActionDef>), ...(SiteAddressActions as Record<string, ActionDef>), ...(HomeScreenActions as Record<string, ActionDef>) });
setManualRegistry(AllActions);
setOpLogIpSource(() => currentRequest()?.ip ?? "");
const storefrontShield = createFloodShield({ hotPerSecond: 10, ttlMs: 5000, maxKeys: 32 });
import type { ActionDef, Ctx } from "./space-sdk";
import { getZPayConfig, verifyCallback, parseCallback, callbackParamsToRecord, zpayPayable } from "./zpay";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const RUNNER_ROOT = join(import.meta.dir, "..");
const PORT = Number(process.env.PORT ?? 3420);
const HOST = process.env.SA_HOST ?? "127.0.0.1";
const DB_PATH = process.env.SA_DB_PATH ?? join(RUNNER_ROOT, "app.db");
const DRIZZLE_DIR = process.env.SA_DRIZZLE_DIR ?? join(RUNNER_ROOT, "drizzle");
const PUBLIC_DIR = process.env.SA_PUBLIC_DIR ?? join(RUNNER_ROOT, "public");
const MAX_BODY_BYTES = 10 * 1024 * 1024;
/** 单店版搬家 (adminImportShopPack): the old shop's export with its pictures comes in one request */
const IMPORT_MAX_BODY_BYTES = 64 * 1024 * 1024;

// 2026-10-21 (risk plan phase 1): on the live server the deploy sets
// SA_FAIL_CLOSED=1. Without both encryption keys the server does not start
// (it used to store secrets in plain text and only warn in the log); orders
// also need the Turnstile secret (createOrder / createCart).
if (process.env.SA_FAIL_CLOSED === "1") {
  const key32 = (v: string | undefined) => {
    const s = (v ?? "").trim();
    return (/^[0-9a-fA-F]{64}$/.test(s) ? Buffer.from(s, "hex") : Buffer.from(s, "base64")).length === 32;
  };
  const missing = ["SA_ENCRYPTION_KEY", "VOUCHER_ENCRYPTION_KEY"].filter((k) => !key32(process.env[k]));
  if (missing.length > 0) {
    console.error(`[security] refusing to start: ${missing.join(", ")} missing or not 32 bytes (SA_FAIL_CLOSED=1)`);
    process.exit(1);
  }
}
// Release id = name of the releases/<id> folder this file runs from
// (dist/server.js → server/ → releases/<id>); "dev" when run from a checkout.
const RELEASE_ID = (() => {
  try {
    const real = realpathSync(join(import.meta.dir, "..", ".."));
    return basename(dirname(real)) === "releases" ? basename(real) : "dev";
  } catch {
    return "dev";
  }
})();

// ---------------------------------------------------------------------------
// Database boot + migrations
// ---------------------------------------------------------------------------
// 2026-10-30 (foundation merge): SQLite has no "ADD COLUMN IF NOT EXISTS". A column that is already
// there (added by the boot safety net below, or by a migration that ran under its old file name before
// the renumbering to 0195+) is skipped instead of failing the whole migration. Every other error throws.
const ADD_COLUMN_RE = /^(?:\s*--[^\n]*\n)*\s*ALTER\s+TABLE\s+\S+\s+ADD\s+(?:COLUMN\s+)?/i;
function execMigrationStatement(sqlite: Database, file: string, stmt: string) {
  try {
    sqlite.exec(stmt);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (ADD_COLUMN_RE.test(stmt) && /duplicate column name/i.test(msg)) {
      console.log(`[migrate] ${file}: column already there, skipped (${msg})`);
      return;
    }
    throw err;
  }
}
function applyMigrations(sqlite: Database) {
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS __standalone_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)"
  );
  const files = readdirSync(DRIZZLE_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const applied = new Set(
    (sqlite.query("SELECT name FROM __standalone_migrations").all() as { name: string }[]).map(
      (r) => r.name
    )
  );
  // If this DB was created by the hosted runtime (app tables exist but no
  // tracking rows), backfill: treat every shipped migration as applied.
  if (applied.size === 0) {
    const hasAppTables =
      sqlite
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name='brands'")
        .all().length > 0;
    if (hasAppTables) {
      const ins = sqlite.prepare(
        "INSERT OR IGNORE INTO __standalone_migrations (name, applied_at) VALUES (?, ?)"
      );
      for (const f of files) ins.run(f, Date.now());
      console.log(
        `[migrate] existing DB detected; backfilled ${files.length} migrations as applied`
      );
      return;
    }
  }
  for (const f of files) {
    if (applied.has(f)) continue;
    const sql = readFileSync(join(DRIZZLE_DIR, f), "utf8");
    const statements = sql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
    sqlite.exec("BEGIN");
    try {
      for (const stmt of statements) execMigrationStatement(sqlite, f, stmt);
      sqlite
        .prepare("INSERT INTO __standalone_migrations (name, applied_at) VALUES (?, ?)")
        .run(f, Date.now());
      sqlite.exec("COMMIT");
      console.log(`[migrate] applied ${f} (${statements.length} statements)`);
    } catch (err) {
      sqlite.exec("ROLLBACK");
      throw new Error(`migration ${f} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

const sqlite = new Database(DB_PATH, { create: true });
// wait for another process's write (the jobs process has done the same from the start): without this any moment it was writing, a write here
// failed at once with 500 「database is locked」 (2026-11-07: aiqq.io 15 times in a day)
sqlite.exec("PRAGMA busy_timeout=5000;");
sqlite.exec("PRAGMA journal_mode=WAL;");
applyMigrations(sqlite);
// Idempotent safety net: ensure columns that newer code expects exist, no
// matter what state the migration files / tracking table are in on this
// machine. Only "duplicate column" is swallowed; any other error throws.
for (const ddl of [
  "ALTER TABLE agents ADD COLUMN notes TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE agent_applications ADD COLUMN contact_type TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE orders ADD COLUMN paid_at INTEGER",
  "ALTER TABLE orders ADD COLUMN delivered_at INTEGER",
  // 卡券池：券码类型、池子自动补货配置、订单交付凭证类型
  "ALTER TABLE voucher_codes ADD COLUMN code_type TEXT NOT NULL DEFAULT 'code'",
  "ALTER TABLE voucher_pools ADD COLUMN threshold INTEGER NOT NULL DEFAULT 10",
  "ALTER TABLE voucher_pools ADD COLUMN restock_qty INTEGER NOT NULL DEFAULT 30",
  "ALTER TABLE voucher_pools ADD COLUMN auto_restock INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE voucher_pools ADD COLUMN prodseller_product_id TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE orders ADD COLUMN delivery_credential_type TEXT NOT NULL DEFAULT ''",
  // 自动补货任务队列表（幂等建表；真采购由后续 ProdSeller 模块消费）
  "CREATE TABLE IF NOT EXISTS restock_tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, spec_id INTEGER NOT NULL, pool_id INTEGER NOT NULL, product_id TEXT NOT NULL DEFAULT '', qty INTEGER NOT NULL DEFAULT 30, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL)",
  // 补货任务执行次数与失败原因（processRestockTasks 回写）
  "ALTER TABLE restock_tasks ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE restock_tasks ADD COLUMN last_error TEXT NOT NULL DEFAULT ''",
  // 补货采购方可插拔：provider 名 + 对应商品 ID（0033 的 prodseller_product_id 保留不动）
  "ALTER TABLE voucher_pools ADD COLUMN restock_provider TEXT NOT NULL DEFAULT 'prodseller'",
  "ALTER TABLE voucher_pools ADD COLUMN restock_product_id TEXT NOT NULL DEFAULT ''",
  // 合作选品池：规格标记 + 默认平台抽成；绑定表状态
  "ALTER TABLE specs ADD COLUMN is_sourced INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE specs ADD COLUMN sourced_commission_rate TEXT NOT NULL DEFAULT '0'",
  "ALTER TABLE agent_sourced_products ADD COLUMN status TEXT NOT NULL DEFAULT 'active'",
  // 选品池下单链路：订单打标 + 结算单加选品池汇总列
  "ALTER TABLE orders ADD COLUMN is_sourced_order INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE agent_settlements ADD COLUMN sourced_total TEXT NOT NULL DEFAULT '0'",
  // 规格 Logo（adminUploadProductLogo，2026-10-20 补回）
  "ALTER TABLE specs ADD COLUMN logo_url TEXT NOT NULL DEFAULT ''",
  // 品牌 Logo：schema 里早就有 logoUrl，但表里从未建这一列；SQLite 把不存在的
  // "logo_url" 当成字符串常量返回，导致每个品牌的 Logo 都是 "logo_url"。
  "ALTER TABLE brands ADD COLUMN logo_url TEXT NOT NULL DEFAULT ''",
]) {
  try {
    sqlite.exec(ddl);
    console.log(`[ensure] column ensured: ${ddl.slice(0, 50)}...`);
  } catch (e) {
    if (!/duplicate column/i.test(e instanceof Error ? e.message : String(e))) throw e;
  }
}
const db = drizzle(sqlite);

// 2026-10-27 (0193): a 选品池 spec made before multi-spec products becomes a product with
// that one spec (same name, description, default platform cut; 卡券自动发货). Idempotent.
{
  const orphans = sqlite.query("SELECT id, name, description, sourced_commission_rate AS rate FROM specs WHERE is_sourced = 1 AND sourced_product_id IS NULL ORDER BY id").all() as { id: number; name: string; description: string; rate: string }[];
  for (const s of orphans) {
    const t = Date.now();
    const pid = Number(sqlite.query("INSERT INTO sourced_products (name, description, delivery_mode, fields_json, platform_commission_rate, sort_order, created_at, updated_at) VALUES (?, ?, 'voucher', '[]', ?, 0, ?, ?)").run(s.name, s.description ?? "", s.rate ?? "0", t, t).lastInsertRowid);
    sqlite.query("UPDATE specs SET sourced_product_id = ? WHERE id = ?").run(pid, s.id);
  }
  if (orphans.length) console.log(`[ensure] 选品池 specs → one-spec products: ${orphans.length}`);
}

// 2026-10-20: wholesaler keys are stored only as SHA-256; convert any
// plain-text keys left from before (the same as the first-use conversion).
{
  const rows = sqlite.query("SELECT id, api_key FROM wholesalers WHERE api_key NOT LIKE 'hashed:%' AND api_key != ''").all() as { id: number; api_key: string }[];
  for (const r of rows) {
    const h = new Bun.CryptoHasher("sha256").update(r.api_key.trim()).digest("hex");
    sqlite.query("UPDATE wholesalers SET api_key = ?, api_key_hash = ? WHERE id = ?").run(`hashed:${h.slice(0, 24)}`, h, r.id);
  }
  if (rows.length) console.log(`[ensure] hashed ${rows.length} wholesaler key(s)`);
}

const ctx: Ctx = {
  db: (() => db) as Ctx["db"],
  invalidateQueries: () => {
    /* client-cache hint only; no-op in the standalone server */
  },
};
// 托管店 (B 端清单第 5 步): a new hosted shop's database is emptied of aiqq.io's seeded data, once, before anything else runs
try { initHostedShop(ctx); ensureLegalTemplates(ctx); ensureHostedDefaults(ctx); } catch (e) { console.error("[hosted] init failed:", e); }
try { const r = syncMainOperator(ctx, PUBLIC_DIR); if (r.docs.length || r.settings.length) console.log(`[legal] operator moved: ${JSON.stringify(r)}`); } catch (e) { console.error("[legal] operator move failed:", e); }
// a clause changed in public/legal (卖满 N 单再实名, 2026-11-29): published as a new version, once (core/legal_sync.ts)
try { const d = syncLegalChanges(ctx, PUBLIC_DIR); if (d.length) console.log(`[legal] clauses published: ${d.join(", ")}`); } catch (e) { console.error("[legal] clause publish failed:", e); }
// one-off: move plain-text secret fields of older orders (see migrateOrderSecrets)
migrateGptPlansToSpecs(ctx).then((r) => { if (r.created) console.log(`[ensure] GPT plans → specs: ${r.created}`); }, (e) => console.error("[ensure] migrateGptPlansToSpecs failed:", e));
migrateInstanceSecrets(ctx).then((n) => { if (n) console.log(`[ensure] instance credentials sealed: ${n}`); }, (e) => console.error("[ensure] migrateInstanceSecrets failed:", e));
try { const n = repairSavedSupplyInstances(sqlite); if (n) console.log(`[ensure] ${n} saved supplier(s) back to the type the owner chose`); } catch (e) { console.error("[ensure] saved suppliers:", e); }
markPlatformMail(ctx).then((n) => { if (n) console.log(`[ensure] platform mail marked: ${n}`); }, (e) => console.error("[ensure] markPlatformMail failed:", e));
migrateStoredPlaintext(ctx).then((r) => { if (r.ledger || r.emails || r.keys) console.log(`[ensure] plaintext sealed: ledger ${r.ledger}, emails ${r.emails}, keys ${r.keys}`); }, (e) => console.error("[ensure] migrateStoredPlaintext failed:", e));
migrateOrderSecrets(ctx).then((r) => { if (r.moved || r.wiped) console.log(`[ensure] order secrets: encrypted ${r.moved}, wiped ${r.wiped}`); }, (e) => console.error("[ensure] migrateOrderSecrets failed:", e));
// 地基 A: every agent / wholesaler with an email has its account identity (idempotent catch-up)
try { const r = syncIdentities(ctx); if (r.attached || r.conflicts) console.log(`[ensure] identities: attached ${r.attached}, conflicts ${r.conflicts}`); } catch (e) { console.error("[ensure] syncIdentities failed:", e); }
migrateCardNumbers(ctx).then((r) => { if (r.cards || r.recharges) console.log(`[ensure] card numbers sealed: cards ${r.cards}, recharges ${r.recharges}`); }, (e) => console.error("[ensure] migrateCardNumbers failed:", e));


// ---------------------------------------------------------------------------
// Action dispatch — mirrors the hosted worker's contract:
//   request:  POST /actions  {"action": string, "args": object, "actionCallId"?: string}
//   success:  200 {"data": <handler result>}
//   errors:   400 {"error": "invalid_input", "issues": [...]}   (action's own zod schema)
//             404 {"error": "unknown_action: <name>"}
//             500 {"error": "<handler exception message>"}
// Business-level failures are NOT HTTP errors: actions return
// {ok:false, reason:"forbidden: ...", ...} in-band, exactly as hosted.
// ---------------------------------------------------------------------------
// Actions that only the server itself may call (payment callbacks are
// verified in their HTTP handlers; getProofState is an old debug readout).
const INTERNAL_ONLY_ACTIONS = new Set(["zpayProcessNotify", "xunhuProcessNotify", "alipayProcessNotify", "getProofState"]);

// Actions that check a password, key or ID number: limit wrong guesses per
// IP. Only failed attempts count, so normal use (the admin page re-checks
// its key on every tab focus) is never blocked.
const RATE_LIMITED_ACTIONS = new Set([
  "adminLogin", "adminClaimOwnerKey", "agentPortalLogin",
  "lookupOrders", "lookupGptSubscriptions", "getBundleDetail", "listCards",
  "submitPaymentProof", "submitGptPaymentProof", "customerNudgeOrder", "customerChangeOrderEmail",
  "customerGptCaptcha", "customerGptResubmitSession",
  // L3 账号安全: password / TOTP guesses
  "authLogin", "authConfirmTotp", "authStepUp", "authSetPassword", "authSetOwnerPassword", "authResetOwnerTotp",
  // 推广员 L6: email-code guesses at sign-up
  "referralSignup",
  // 抽奖 L7: email + lookup password, and the cash-claim email code
  "lotteryMine", "lotteryDraw", "lotteryClaimCash", "lotterySendClaimCode", "lotterySwapToCoupon",
]);
// 防猜密码 (2026-11-09, core/guess_guard.ts): the per-IP limit, plus per account / per order email / per site
const guard = new GuessGuard();
const DEVICE_KEY = deviceKey();
// the order lookup password (查单密码) or another customer secret is checked by these: counted per email, per order and
// per site on top of the per-IP limit. Added 2026-11-09: the payment actions, USDT, self-collect and the payment check,
// which used to answer "wrong password" without any limit.
const LOOKUP_SECRET_ACTIONS = new Set([
  "lookupOrders", "lookupGptSubscriptions", "getBundleDetail", "submitPaymentProof", "submitGptPaymentProof", "customerNudgeOrder",
  "customerGptCaptcha", "customerGptResubmitSession", "customerCheckPayment",
  "zpayCreatePayment", "xunhuCreatePayment", "bbpayCreatePayment", "alipayCreatePayment", "usdtOpenIntent",
  "scOrderPayInfo", "scSubmitPayerNote", "scFileComplaint",
  "lotteryMine", "lotteryDraw", "lotteryClaimCash", "lotterySendClaimCode", "lotterySwapToCoupon",
]);
// per-IP only, with their own idea of a failed guess: coupon codes, a shop address + owner email on the 官网
const GUESS_FAILED: Record<string, (r: { ok?: unknown; reason?: unknown }) => boolean> = {
  previewCoupon: (r) => r.ok === false && r.reason === "not_found",
  previewCartCoupon: (r) => r.ok === false && r.reason === "not_found",
  qzhanQuote: (r) => r.ok === false && typeof r.reason === "string" && r.reason.startsWith("coupon_invalid"),
  qzhanRenewInfo: (r) => r.ok === false && typeof r.reason === "string" && r.reason.startsWith("not_found"),
  qzhanTopupInfo: (r) => r.ok === false && typeof r.reason === "string" && r.reason.startsWith("not_found"),
  qzhanChangeInfo: (r) => r.ok === false && typeof r.reason === "string" && r.reason.startsWith("not_found"),
};
// the actions limited per IP before 2026-11-09 keep their old idea of a failure (looksFailed); the ones added now count
// only a wrong secret or "no such order", never a payment gateway that is down
const LIMITED_BEFORE = new Set(RATE_LIMITED_ACTIONS);
for (const a of [...LOOKUP_SECRET_ACTIONS, ...Object.keys(GUESS_FAILED)]) RATE_LIMITED_ACTIONS.add(a);
function guardAlert(e: GuardEvent): void {
  const mask = (v: string) => { const at = v.indexOf("@"); return at > 0 ? `${v.slice(0, Math.min(2, at))}***${v.slice(at)}` : v.length > 6 ? `${v.slice(0, 6)}***` : v; };
  const [subject, body, kind] =
    e.kind === "login_site_paused" ? ["【安全】有人在大量试后台密码，新设备登录已暂停", `10 分钟内后台登录错了 ${e.failures} 次（不只一个账号）。从现在起，没在这台浏览器登录过的设备要等最多 10 分钟才能登录；你以前登录过的浏览器照常能进。\n\n不用做什么。如果你自己也登不上，等 10 分钟再试。`, "guess_login_site"]
    : e.kind === "login_account_locked" ? ["【安全】后台账号连续登录失败，已暂时锁住", `账号 ${mask(e.account.slice(e.account.indexOf(":") + 1))}（${e.account.slice(0, e.account.indexOf(":"))}）30 分钟内登录错了 ${e.failures} 次，已锁住最长 30 分钟。以前登录成功过的浏览器照常能进。\n\n如果不是你本人在试，说明有人在猜这个账号的密码：请确认密码够长、不和别处重复。`, "guess_login_account"]
    : e.kind === "lookup_strict" ? ["【安全】有人在大量试查单密码", `1 小时内查单密码错了 ${e.failures} 次。已进入严格模式：错过一次的网络要等 1 小时才能再查；第一次就输对的顾客不受影响。`, "guess_lookup_site"]
    : ["【安全】有人在试某个订单的查单密码", `${e.target.startsWith("e:") ? `邮箱 ${mask(e.target.slice(2))}` : `订单 ${e.target.slice(2)}`} 1 小时内查单密码错了 ${e.failures} 次，已暂停查询 1 小时。顾客自己下单时收到的邮件不受影响。`, "guess_lookup_target"];
  void sendRiskAlert(ctx, subject, body, { kind, everyMin: 60 }).catch((err) => console.error("[guard] alert failed:", err));
}
function rawArgsPeek(body: { args?: unknown }): Record<string, unknown> {
  return isPlainObject(body.args) ? body.args : {};
}
/** A JSON object ({…}), not null, an array or a primitive. */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}
function looksKeyRejected(data: unknown): boolean {
  const reason = (data as { reason?: unknown } | null)?.reason;
  return typeof reason === "string" && /^(forbidden: missing or invalid API key|invalid_key)/.test(reason);
}
// A wrong password shows up as ok:false or as an empty result list.
function looksFailed(data: unknown): boolean {
  const d = data as Record<string, unknown> | null;
  if (!d || typeof d !== "object") return true;
  if (d.ok === false) return true;
  return ["orders", "cards", "subscriptions"].some((k) => Array.isArray(d[k]) && (d[k] as unknown[]).length === 0);
}
// 2026-10-21: CF-Connecting-IP only counts when the connection came from
// Cloudflare (see client_ip.ts); X-Forwarded-For is never trusted.
function clientIpOf(req: Request): string {
  return realClientIp(req.headers);
}

async function handleAction(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return Response.json({ error: "method_not_allowed" }, { status: 405 });
  }
  if (gatePausedNow()) {
    // Peek at the action name without consuming the original body.
    const name = await req.clone().json().then((b: any) => (typeof b?.action === "string" ? b.action : ""), () => "");
    const gate = gateCheck(name);
    // L3: a single action the owner may still do herself (refund, mark paid … at level ≥ 2) — checked once the caller is known
    // the owner logged in with password + authenticator in this browser sees the real shop during
    // maintenance (test orders before launch); a breaker still applies to her
    if (!gate.ok && gate.why === "maintenance" && (await ownerSessionOf(ctx.db(), req))) return dispatchAction(req);
    if (!gate.ok && gate.ownerMay) return dispatchAction(req, true);
    if (!gate.ok) return Response.json(gate.body, { status: gate.status, headers: { "cache-control": "no-store", "retry-after": "3600" } });
  }
  return dispatchAction(req);
}

/** ownerMay: the site gate refused this action at the current breaker level unless the caller is the owner (L3). */
async function dispatchAction(req: Request, ownerMay = false): Promise<Response> {
  const raw = await req.text();
  // a bigger body only in 单店版 and only for the 搬家 upload (checked again below, once the action is known)
  if (raw.length > (isSelfHosted() ? IMPORT_MAX_BODY_BYTES : MAX_BODY_BYTES)) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(raw || "{}");
  } catch {
    return Response.json({ error: "invalid_json_body" }, { status: 400 });
  }
  // 2026-10-23: a body of null / a string / an array, a non-string action, or args that are not a
  // plain object used to reach the code below and end as a 500 ("null is not an object",
  // "Attempted to assign to readonly property" when args was a string). Refused here with a 400.
  const badInput = (message: string) => Response.json({ error: "invalid_input", issues: [{ path: [], message }] }, { status: 400 });
  if (!isPlainObject(parsedBody)) return badInput("body must be a JSON object");
  const body = parsedBody as { action?: unknown; args?: unknown };
  if (typeof body.action !== "string" || !body.action) return badInput("action must be a non-empty string");
  if (raw.length > MAX_BODY_BYTES && body.action !== "adminImportShopPack" && body.action !== "adminImportFakaBackup") return Response.json({ error: "payload_too_large" }, { status: 413 });
  if (body.args !== undefined && body.args !== null && !isPlainObject(body.args)) return badInput("args must be a JSON object");
  const name = body.action;
  const def = Object.hasOwn(AllActions, name) && !INTERNAL_ONLY_ACTIONS.has(name) ? AllActions[name] : undefined;
  if (!def || typeof def.handler !== "function") {
    return Response.json({ error: `unknown_action: ${name}` }, { status: 404 });
  }
  // 托管店: 开卡 and 卡片充值 do not exist there
  const notHere = hostedRefusal(name);
  if (notHere) return Response.json({ data: { ok: false, reason: notHere } });
  // 停止零售 (B 端清单第 0 步): no new orders, carts, applications or sign-ups once the switch is on (core/retail.ts)
  const closedNo = retailClosedRefusal(ctx, name);
  if (closedNo) return Response.json({ data: { ok: false, reason: closedNo } });
  // 套餐开关: a feature outside the plan, or a shop past its paid-until date (core/plan.ts)
  const planNo = planRefusal(ctx, name, rawArgsPeek(body));
  if (planNo) return Response.json({ data: { ok: false, reason: planNo } });
  // Password-style actions are limited per action; every other call that
  // carries a key shares one per-IP budget for "invalid key" answers, so a
  // key cannot be guessed through some other action instead.
  const carriesKey = ["apiKey", "secretKey", "wholesalerKey"].some((k) => typeof rawArgsPeek(body)[k] === "string") || !!req.headers.get("authorization");
  const rateKey = RATE_LIMITED_ACTIONS.has(name) ? `${name}|${clientIpOf(req) || "unknown"}` : carriesKey ? `key|${clientIpOf(req) || "unknown"}` : "";
  // 防猜密码: checked and reserved in one step, so guesses sent all at once are counted before they run
  const peek = rawArgsPeek(body);
  const account = name === "authLogin" ? loginAccount(peek) : "";
  const ticket = guard.begin({
    ipKey: rateKey,
    reserveIp: RATE_LIMITED_ACTIONS.has(name),
    login: account ? { account, device: deviceFor(DEVICE_KEY, req.headers.get("cookie"), account) } : undefined,
    lookup: LOOKUP_SECRET_ACTIONS.has(name) ? { targets: lookupTargets(peek), ip: clientIpOf(req) } : undefined,
  });
  if (ticket.refusal) {
    if ("login" in ticket.refusal) return Response.json({ data: { ok: false, reason: ticket.refusal.login, needsTotp: false, setup: "" } });
    return Response.json({ error: "rate_limited", message: ticket.refusal.http429 || "操作太频繁，请稍后再试" }, { status: 429, headers: { "retry-after": ticket.refusal.http429 ? "3600" : "300" } });
  }
  try {
    return await dispatchGuarded(req, ownerMay, name, def, body, ticket, account);
  } finally {
    ticket.end();
  }
}

async function dispatchGuarded(req: Request, ownerMay: boolean, name: string, def: ActionDef, body: { action?: unknown; args?: unknown }, ticket: Ticket, account: string): Promise<Response> {
  // Accept API key via Authorization header as well as body args.apiKey.
  // Header takes precedence: standard bearer-token clients (e.g.
  // vault/connector surrogates, replaced with the real key at egress)
  // authenticate via header, while existing body-key clients keep working.
  // a fresh copy: the server adds clientIp / requestHost / keys to it
  const rawArgs: Record<string, unknown> = { ...((body.args ?? {}) as Record<string, unknown>) };
  const authz = req.headers.get("authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(authz.trim());
  if (m && m[1].trim()) {
    rawArgs.apiKey = m[1].trim();
  }
  // 客户端 IP：只从合作伙伴头取（Cloudflare 在最前），注入 args 供防滥用等逻辑使用。
  // 2026-10-20：以前客户自己在 args 里传 clientIp 就会被采信，可绕过同 IP 10 单限制。
  delete rawArgs.clientIp;
  const clientIp = clientIpOf(req);
  if (clientIp) rawArgs.clientIp = clientIp;
  // the site the request came in on (nginx passes Host through); only actions that declare it keep it
  delete rawArgs.requestHost;
  const host = (req.headers.get("host") || "").trim().toLowerCase();
  if (host) rawArgs.requestHost = host;
  // 推广员 L6: the promoter click token rides along with any create action; it is kept in the
  // request's site clue (core/site.ts) instead of being added to every action's arguments
  const promoterToken = typeof rawArgs.promoterToken === "string" ? rawArgs.promoterToken.slice(0, 120) : "";
  delete rawArgs.promoterToken;
  const clue = { promoterToken, ip: clientIp, device: typeof rawArgs.deviceCode === "string" ? rawArgs.deviceCode.slice(0, 120) : "" };
  // L3 账号安全 (2026-10-22): a valid `sa_session` cookie stands in for the key
  // of its identity (owner → apiKey, agent → secretKey, wholesaler →
  // wholesalerKey). Only the server mints "sess:" tokens; explicit keys in the
  // body keep working when there is no cookie (jobs, AI keys, tests).
  for (const k of Object.values(SESSION_ARG_BY_KIND)) if (isSessionToken(rawArgs[k])) delete rawArgs[k];
  const reqAuth = await beginRequest(ctx.db(), req, clientIp);
  reqAuth.action = name;
  reqAuth.operatorOnly = new URL(req.url).pathname === "/api/mcp";
  // AI 运营密钥 (2026-10-24): an explicit AI operator key wins over a cookie in the same browser, and so does any
  // explicit key over a session still stuck in password / authenticator setup (which can do nothing). Before,
  // such a cookie replaced the key and every call answered "setup_required" — an AI could never get in.
  if (reqAuth.session && !AUTH_ACTION_NAMES.includes(name)) {
    const explicit = ["apiKey", "secretKey", "wholesalerKey"].some((k) => typeof rawArgs[k] === "string" && (rawArgs[k] as string).trim().length >= 4);
    const operatorKey = typeof rawArgs.apiKey === "string" && rawArgs.apiKey.trim().startsWith(AI_OPERATOR_KEY_PREFIX);
    if (operatorKey || (explicit && reqAuth.session.setupState)) reqAuth.session = null;
  }
  if (reqAuth.session) {
    rawArgs[SESSION_ARG_BY_KIND[reqAuth.session.kind]] = sessionTokenOf(reqAuth);
    const refused = await sessionGate(ctx.db(), reqAuth, name, rawArgs);
    if (refused) return Response.json({ data: { ok: false, reason: refused } });
  }
  let deviceCookie = "";
  const withCookie = (res: Response) => { if (reqAuth.setCookie) res.headers.append("set-cookie", reqAuth.setCookie); if (deviceCookie) res.headers.append("set-cookie", deviceCookie); return res; };
  // 2026-10-23: web key login ends on partner_key_login_until (auth.ts). An agent key (agent
  // actions; agents have no machine API) or a wholesaler key sent from a web page is refused
  // with the reason; the wholesaler API (no Origin / Sec-Fetch-Site) and authLogin's first
  // password set-up with the old key keep working.
  const rawAgentKey = name.startsWith("agent") && typeof rawArgs.secretKey === "string" && !isSessionToken(rawArgs.secretKey);
  const rawWebWholesalerKey = typeof rawArgs.wholesalerKey === "string" && !isSessionToken(rawArgs.wholesalerKey) && fromBrowserPage(req);
  if (rawAgentKey || rawWebWholesalerKey) {
    const closed = await keyLoginClosedReason(ctx.db());
    if (closed) return withCookie(Response.json({ data: { ok: false, reason: closed } }));
  }
  // L3 熔断: the owner's own handling at level ≥ 2, local breakers (stopped spec / coupon / feature, paused
  // wholesaler, locked login, frozen admin key, order-surge limit). Fast when nothing is tripped.
  const breakerInfo = { ip: clientIp, session: reqAuth.session };
  const stop = await breakerRequestGate(ctx, name, rawArgs, { ...breakerInfo, ownerMay });
  if (stop) return withCookie(Response.json(stop.body, { status: stop.status, headers: stop.status === 503 ? { "cache-control": "no-store", "retry-after": "3600" } : {} }));
  const parsed = def.request.safeParse(rawArgs);
  if (!parsed.success) {
    // L3: the only problem is a missing key (no cookie / expired / other identity) → plain "not logged in" answer
    const keyArgs = Object.values(SESSION_ARG_BY_KIND) as string[];
    if (parsed.error.issues.every((i) => i.path.length === 1 && keyArgs.includes(String(i.path[0])) && rawArgs[String(i.path[0])] === undefined)) {
      return withCookie(Response.json({ data: { ok: false, reason: "not_logged_in: 还没登录或登录已失效，请重新登录" } }));
    }
    return Response.json(
      { error: "invalid_input", issues: parsed.error.issues },
      { status: 400 }
    );
  }
  try {
    // 禁售清单: only someone who really holds a key hears it; anyone else gets the action's own refusal (a made-up key used to learn whether the owner had accepted)
    const aupNo = aupRefusal(ctx, name);
    if (aupNo && (reqAuth.session || (await runWithRequest(reqAuth, () => resolveCaller(ctx, (parsed.data as { apiKey?: string }).apiKey))))) return withCookie(Response.json({ data: { ok: false, reason: aupNo } }));
    // legal step 2 (0100): an agent who has not accepted the current agent agreement can only look
    if (PARTNER_GATED_ACTIONS.has(name)) {
      const refused = await partnerLegalGate(ctx, parsed.data as Record<string, unknown>);
      if (refused) return withCookie(Response.json({ data: { ok: false, reason: refused } }));
    }
    // 地基 A: the site this request came in on (from Host), kept for the whole request (core/site.ts)
    const site = { ...siteFromHost(ctx, host), clue };
    const runAction = () => runWithRequest(reqAuth, () => runWithSite(site, () => def.handler(ctx, parsed.data)));
    // the 2026-11-06 flood (core/flood_shield.ts): the answer depends only on the site and the arguments, never on who asks
    if (name === "getStorefront" && storefrontShield.hit()) {
      const body = await storefrontShield.get(`${host}|${JSON.stringify(parsed.data)}`, async () => JSON.stringify({ data: await runAction() }));
      return withCookie(new Response(body, { headers: { "content-type": "application/json;charset=utf-8" } }));
    }
    const result = await runAction();
    // 防猜密码: what counts as a wrong guess (core/guess_guard.ts); the rest of the reservations are given back
    const r = (result ?? {}) as { ok?: unknown; reason?: unknown; setup?: unknown };
    const wrongSecret = (reqAuth.wrongSecret ?? 0) > 0;
    const loginFailed = name === "authLogin" && r.ok === false && typeof r.reason === "string" && /^(bad_login|bad_totp)/.test(r.reason);
    const loginOk = name === "authLogin" && r.ok === true;
    const noSuchOrder = r.ok === false && typeof r.reason === "string" && /^(order_not_found|auth_failed)/.test(r.reason);
    const ipFailed = GUESS_FAILED[name] ? GUESS_FAILED[name](r)
      : LIMITED_BEFORE.has(name) ? looksFailed(result) || wrongSecret
      : LOOKUP_SECRET_ACTIONS.has(name) ? wrongSecret || noSuchOrder
      : looksKeyRejected(result);
    for (const e of ticket.settle({ ipFailed, loginFailed, loginOk, wrongSecret })) guardAlert(e);
    // a browser that finished a login (password + authenticator) is trusted for this account (180 days)
    if (loginOk && r.setup === "" && account) deviceCookie = deviceCookieHeader(makeDeviceToken(DEVICE_KEY, account), cookieSecure());
    noteActionResult(ctx, name, rawArgs, result, breakerInfo);
    // 合规: after any admin change in a hosted shop, taken-down products stay down and the word list is checked
    if (isHostedShop() && ["admin_write", "owner_only"].includes(ACTION_CATEGORIES[name] ?? "")) {
      try { enforcePlatformRules(ctx); } catch (e) { console.error("[platform] enforce failed:", e); }
    }
    if (def.response) {
      const check = def.response.safeParse(result);
      if (!check.success) {
        // Hosted runtime would surface this as an action error; we log and
        // still return the handler result so a schema nit can't take the
        // storefront down. The warning makes the drift visible in logs.
        console.error(
          `[actions] ${name}: response failed its own schema (${check.error.issues.length} issues) — returning raw result`
        );
        // Tests run with SA_STRICT_RESPONSES=1 so these show up as failures.
        if (process.env.SA_STRICT_RESPONSES === "1") {
          return Response.json({ error: "response_schema_mismatch", issues: check.error.issues.slice(0, 5) }, { status: 500 });
        }
      }
    }
    // AI 托管: customers' details are masked on the way out, whatever the action (ai_operator.ts)
    return withCookie(Response.json({ data: reqAuth.operatorKeyId ? maskForOperator(result) : result }));
  } catch (err) {
    console.error(`[actions] ${name} threw:`, err);
    noteSignal(ctx, "http_5xx", name); // L3 熔断规则 server_5xx
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

// ---------------------------------------------------------------------------
// Maintenance switch: while the file MAINTENANCE exists
// next to the database, every storefront / agent / wholesaler request gets an
// "升级中" page or a 503. Still open: /healthz, payment callbacks (money in
// flight), static assets, and the admin console at /admin with admin actions.
//   on:  sudo touch /data/starry-ai-v2/MAINTENANCE
//   off: sudo rm /data/starry-ai-v2/MAINTENANCE
// No restart needed; the flag is re-checked every 3 seconds.
// ---------------------------------------------------------------------------
// 地基 A (2026-10-25): the switch files and the decision live in core/site_gate.ts (MAINTENANCE +
// BREAKER, by action category). server.ts only asks gateCheck() once per /actions call.
configureSiteGate({
  dir: dirname(DB_PATH),
  onProblem: (msg) => { void emitAlert(ctx, "breaker_file_unreadable", { subject: "【AI基地】熔断文件读不出", body: msg }); },
});
setInterval(() => notePauseState(ctx), 30_000).unref?.();
// L3 熔断: the jobs process's breaker-monitor writes a heartbeat; 5 minutes without one → alert
setInterval(() => { void checkMonitorHeartbeat(ctx); }, 60_000).unref?.();
const MAINTENANCE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>系统升级中</title>
<style>
:root{color-scheme:light dark;--bg:#f6f6f4;--fg:#1c1c1a;--muted:#6b6b66}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--fg:#ececea;--muted:#9a9a94}}
html,body{height:100%;margin:0}
body{background:var(--bg);color:var(--fg);font:16px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;display:flex;align-items:center;justify-content:center;padding:0 16px}
main{max-width:420px;text-align:center}
h1{font-size:26px;margin:0 0 12px}
p{margin:0 0 8px;color:var(--muted)}
.cs{margin-top:28px;padding-top:20px;border-top:1px solid color-mix(in srgb,var(--muted) 30%,transparent)}
.cs h2{font-size:17px;margin:0 0 10px}
.cs ul{list-style:none;margin:0;padding:0}
.cs li{display:flex;justify-content:space-between;gap:16px;padding:6px 0;word-break:break-all}
.cs b{font-weight:600;white-space:nowrap}
.cs a{color:inherit}
</style></head>
<body><main>
<h1>系统升级中</h1>
<p>我们正在升级系统，暂停接单。</p>
<p>已付款的订单不受影响，升级完成后会照常处理。</p>
<p lang="en">We are upgrading. Please check back later.</p>
<!--CONTACTS-->
</main></body></html>`;
const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
// Customer-service contacts, read from the same table the admin edits
// (联系方式管理). Only plain web / Telegram / mail links become clickable.
function maintenanceContacts(): string {
  let rows: { name: string; content: string | null; link: string | null }[] = [];
  try {
    rows = sqlite
      .query("SELECT name, content, link FROM contact_methods WHERE is_enabled = 1 ORDER BY sort_order, id")
      .all() as typeof rows;
  } catch {
    rows = [];
  }
  if (rows.length === 0) return "";
  const items = rows
    .map((r) => {
      const link = (r.link ?? "").trim();
      const text = esc((r.content ?? "").trim() || r.name);
      const value = /^(https?:\/\/|tg:\/\/|mailto:)/i.test(link)
        ? `<a href="${esc(link)}" target="_blank" rel="noopener">${text}</a>`
        : `<span>${text}</span>`;
      return `<li><b>${esc(r.name)}</b>${value}</li>`;
    })
    .join("");
  return `<section class="cs"><h2>联系客服</h2><ul>${items}</ul></section>`;
}
// 套餐开关 (core/plan.ts): a hosted shop that is closed (paid-until long past) or suspended by the platform
function closedShopPage(): Response {
  const html = MAINTENANCE_HTML.replace(/<title>[^<]*<\/title>/, "<title>本店已暂停营业</title>").replace(/<h1>[\s\S]*?<!--CONTACTS-->/, "<h1>本店已暂停营业</h1>\n<p>本店暂时不接新订单。</p>\n<p lang=\"en\">This shop is not taking orders at the moment.</p>\n<!--CONTACTS-->");
  return new Response(html.replace("<!--CONTACTS-->", ""), { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
/** 官网自助开店: opened, 实名 not yet approved — customers see this; the owner (signed in) sees the shop */
function comingSoonPage(): Response {
  const html = MAINTENANCE_HTML.replace(/<title>[^<]*<\/title>/, "<title>即将开业</title>").replace(/<h1>[\s\S]*?<!--CONTACTS-->/, "<h1>本店即将开业</h1>\n<p>店主正在准备商品，开业后就能下单。</p>\n<p lang=\"en\">This shop is opening soon.</p>\n<!--CONTACTS-->");
  return new Response(html.replace("<!--CONTACTS-->", ""), { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
function maintenancePage(): Response {
  return new Response(MAINTENANCE_HTML.replace("<!--CONTACTS-->", maintenanceContacts()), {
    status: 503,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "retry-after": "3600" },
  });
}

// ---------------------------------------------------------------------------
// HTTP server: statics + RPC + health
// ---------------------------------------------------------------------------
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".md": "text/markdown; charset=utf-8", // legal texts (0087)
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

// 商品富文本图片 (phase5-rich-content.md): uploaded images only; an exact image type, never
// sniffed, no app-shell fallback (a missing or odd name is a 404).
const CONTENT_ASSET_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };
function serveContentAsset(pathname: string): Response {
  const m = /^\/content-assets\/([A-Za-z0-9][A-Za-z0-9_-]{0,80})\.(png|jpg|webp)$/.exec(pathname);
  const file = m ? join(PUBLIC_DIR, "content-assets", `${m[1]}.${m[2]}`) : "";
  let isFile = false;
  try { isFile = !!file && statSync(file).isFile(); } catch { isFile = false; }
  if (!m || !isFile) return new Response("not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });
  return new Response(Bun.file(file), {
    headers: {
      "content-type": CONTENT_ASSET_TYPES[m[2]!]!,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}

// 添加到桌面 (B 端清单第 2d 步): a hosted shop is its own home-screen app — its name, its logo, its colour
const TEMPLATE_COLORS: Record<string, { theme: string; bg: string }> = {
  "lite-blue": { theme: "#2f6bff", bg: "#f4f5f8" }, "lite-orange": { theme: "#f26b1d", bg: "#fbf6f1" }, "lite-dark": { theme: "#0f1115", bg: "#0f1115" },
  // 橱窗版 / 价目单版 (2026-12-03): the page's own background, so the phone's bar matches it
  "show-white": { theme: "#f4f5f7", bg: "#f4f5f7" }, "show-black": { theme: "#0d0e11", bg: "#0d0e11" }, "show-color": { theme: "#f6f5f1", bg: "#f6f5f1" },
  "show-night": { theme: "#0b0b0c", bg: "#0b0b0c" }, "menu-paper": { theme: "#f3eee4", bg: "#f3eee4" }, "menu-night": { theme: "#15130f", bg: "#15130f" },
};
// 2026-12-01 (modules/home_screen.ts): the icons are the owner's own 180 / 192 / 512 PNGs when made, else the logo, else ours — Chrome
// offers 「安装应用」 only with a 192 and a 512
function shopLook(): { name: string; short: string; home: HomeIcons; theme: string; bg: string } {
  const name = siteName(ctx);
  const template = (() => { try { return effectiveShopTemplate(ctx, settingRaw(ctx, "shop_template", "").trim()); } catch { return ""; } })();
  const c = TEMPLATE_COLORS[template] ?? { theme: "#0b0b0d", bg: "#0b0b0d" };
  return { name, short: [...name].slice(0, 12).join(""), home: homeIcons(ctx, PUBLIC_DIR), ...c };
}
function shopManifest(): Response {
  const l = shopLook();
  return new Response(JSON.stringify({ id: "/", name: l.name, short_name: l.short, lang: "zh-CN", start_url: "/", scope: "/", display: "standalone", background_color: l.bg, theme_color: l.theme, icons: l.home.icons }), {
    headers: { "content-type": "application/manifest+json; charset=utf-8", "cache-control": "no-cache" },
  });
}
const QZHAN_URL = "https://aiqq.io";
const QZHAN_TITLE = "Q站 · 开一家自己的发卡店";
// 分享图: 原图 web/og-src/；图一换内容就换文件名，聊天软件按网址缓存图片
const QZHAN_IMAGE = `${QZHAN_URL}/og-qzhan-3.png`;
const QZHAN_DESC = "Q站帮你开一家自己的发卡网店：自己的网址和后台，接你自己的收款，付款后自动发货，有货源推荐。首月 ¥9.9 起，之后基础版 ¥79/月，官网自助开通，付完马上开店。";
/** robots.txt: everyone may look, not at the admin; the Q站 官网 names its sitemap */
function robotsTxt(qzhan: boolean): string {
  return `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /actions\nDisallow: /pay/\n${qzhan ? `\nSitemap: ${QZHAN_URL}/sitemap.xml\n` : ""}`;
}
/** the Q站 官网's pages a search engine can open (the rest are #/ routes inside the one page) */
function sitemapXml(): string {
  const day = new Date().toISOString().slice(0, 10);
  const urls = ["/", "/legal/terms", "/legal/privacy"].map((p) => `  <url><loc>${QZHAN_URL}${p}</loc><lastmod>${day}</lastmod></url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
/** index.html with the shop's own name (and the hosted-shop mark), or null when neither applies (aiqq.io: the file as it is). */
function withSiteName(filePath: string): string | null {
  const name = siteName(ctx);
  const hosted = isHostedShop();
  // 店铺模板 (B 端清单第 2c 步): the single-page shop is chosen before the app starts
  const template = (() => { try { return effectiveShopTemplate(ctx, settingRaw(ctx, "shop_template", "").trim()); } catch { return ""; } })();
  // Q站 官网 (2026-11-03): aiqq.io's home becomes the Q站 page once retail has stopped (web/src/QzhanHome.tsx)
  const qzhan = !hosted && isMainSite() && (() => { try { return settingRaw(ctx, "retail_closed", "0") === "1"; } catch { return false; } })();
  if (name === DEFAULT_SITE_NAME && !hosted && !template && !qzhan) return null;
  const esc = name.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  // 合规: a hosted shop's footer links to the platform's report form (SA_REPORT_URL, written when the shop was opened)
  const report = hosted ? (process.env.SA_REPORT_URL ?? "").trim() : "";
  const reportMeta = /^https:\/\/[^\s"<>]+$/.test(report) ? `\n    <meta name="report-url" content="${report.replace(/&/g, "&amp;")}" />` : "";
  // a style with a home page of its own (单页版, 橱窗版, 价目单版); "" = the 商城, which needs no mark
  const tplMeta = template && (SHOP_TEMPLATES as readonly string[]).includes(template) ? `\n    <meta name="shop-template" content="${template}" />` : "";
  // 添加到桌面: a hosted shop's manifest, its icon and name on iPhones too
  const look = hosted ? shopLook() : null;
  const homeScreen = look ? `\n    <link rel="manifest" href="/manifest.webmanifest" />\n    <meta name="theme-color" content="${look.theme}" />\n    <meta name="apple-mobile-web-app-capable" content="yes" />\n    <meta name="mobile-web-app-capable" content="yes" />\n    <meta name="apple-mobile-web-app-title" content="${esc}" />\n    <link rel="apple-touch-icon" href="${look.home.apple.replace(/&/g, "&amp;")}" />` : "";
  const metas = `${name === DEFAULT_SITE_NAME ? "" : `\n    <meta name="site-name" content="${esc}" />`}${hosted ? `\n    <meta name="hosted-shop" content="1" />` : ""}${isSelfHosted() ? `\n    <meta name="self-hosted" content="1" />` : ""}${reportMeta}${tplMeta}${homeScreen}${qzhan ? `\n    <meta name="qzhan-home" content="1" />` : ""}`;
  // 官网让人找得到 (2026-11-05): the Q站 官网's title, description and share card (Twitter / Telegram / WeChat read these, not the app)
  const title = qzhan ? QZHAN_TITLE : esc;
  const share = qzhan ? `\n    <link rel="icon" type="image/svg+xml" href="/qz-icon.svg" />\n    <meta name="theme-color" content="#E6E8EC" media="(prefers-color-scheme: light)" />\n    <meta name="theme-color" content="#0B0F1C" media="(prefers-color-scheme: dark)" />\n    <meta name="description" content="${QZHAN_DESC}" />\n    <link rel="canonical" href="${QZHAN_URL}/" />\n    <meta property="og:type" content="website" />\n    <meta property="og:site_name" content="Q站" />\n    <meta property="og:title" content="${QZHAN_TITLE}" />\n    <meta property="og:description" content="${QZHAN_DESC}" />\n    <meta property="og:url" content="${QZHAN_URL}/" />\n    <meta property="og:image" content="${QZHAN_IMAGE}" />\n    <meta property="og:image:width" content="1200" />\n    <meta property="og:image:height" content="630" />\n    <meta name="twitter:card" content="summary_large_image" />\n    <meta name="twitter:site" content="@yourname" />\n    <meta name="twitter:title" content="${QZHAN_TITLE}" />\n    <meta name="twitter:description" content="${QZHAN_DESC}" />\n    <meta name="twitter:image" content="${QZHAN_IMAGE}" />` : "";
  try {
    return readFileSync(filePath, "utf8").replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>${metas}${share}`);
  } catch {
    return null;
  }
}
function serveStatic(pathname: string): Response {
  if (pathname.startsWith("/content-assets/")) return serveContentAsset(pathname);
  const rel = normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  let filePath = join(PUBLIC_DIR, rel);
  // Only regular files are served; a directory (e.g. "/logos/") or anything
  // missing gets the app shell. Reading a directory used to throw EACCES.
  let isFile = false;
  try {
    isFile = statSync(filePath).isFile();
  } catch {
    isFile = false;
  }
  // 2026-10-20: a second-level agent's link is parent-domain/r/888. The app is built
  // with relative asset paths, so that page asks for /r/assets/x.js; it used to get
  // the HTML shell back and stayed blank. Serve the real file.
  // 2026-10-22: the legal pages (/legal/terms) are app routes with the same relative assets.
  // 2026-10-25: so is the Alipay payment page (/pay/<order id>).
  if (!isFile && /^\/(r|legal|pay)\//.test(pathname)) {
    // /r/assets/x.js (page /r/888) or /r/888/assets/x.js (page /r/888/); /legal/assets/x.js (page /legal/terms)
    for (const cand of [pathname.replace(/^\/(r|legal|pay)\//, "/"), pathname.replace(/^\/(r|legal|pay)\/[^/]+\//, "/")]) {
      const stripped = normalize(cand).replace(/^(\.\.[/\\])+/, "");
      if (stripped === "/" || stripped === pathname) continue;
      try {
        const alt = join(PUBLIC_DIR, stripped);
        if (statSync(alt).isFile()) { filePath = alt; isFile = true; break; }
      } catch { /* not a file */ }
    }
  }
  if (pathname === "/" || !isFile) {
    // SPA fallback: the client is hash-routed (#/admin etc.), so any
    // non-file path gets the app shell.
    filePath = join(PUBLIC_DIR, "index.html");
  }
  // 去品牌化: a shop with its own name (店铺资料 › 站名) has it in the tab title and a meta tag the app reads
  if (filePath.endsWith("index.html")) {
    const named = withSiteName(filePath);
    if (named) return new Response(named, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  const file = Bun.file(filePath);
  const ext = filePath.slice(filePath.lastIndexOf("."));
  return new Response(file, {
    headers: { "content-type": MIME[ext] ?? "application/octet-stream" },
  });
}

// L3 熔断: a refused callback is counted per channel (rules callback_bad_channel / callback_errors).
// "callback_bad" is a notice that passed the signature and still isn't right (every adapter checks the signature first): only someone holding the key can send
// one, so it can act. A bad signature is "callback_error" with everything else: anyone can send those, and they must not switch off a shop's payments.
function noteCallback(channel: string, reason: unknown): void {
  const r = String(reason ?? "");
  if (r.startsWith("ignored_status_")) return; // the gateway telling us about an unpaid order is not an error
  noteSignal(ctx, r !== "bad_sign" && !r.startsWith("confirm_failed") && /^gateway_|mismatch|amount/i.test(r) ? "callback_bad" : "callback_error", channel || "legacy", 1, r.slice(0, 80));
}

// ---------------------------------------------------------------------------
// ZPay 异步回调：GET /zpay/notify?pid=...&out_trade_no=...&sign=...
// 验签通过且金额对上后确认收款走履约；成功返回纯文本 "success"。
// ---------------------------------------------------------------------------
async function handleZPayNotify(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const params: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    params[k] = v;
  });
  try {
    const def = (Actions as Record<string, ActionDef>)["zpayProcessNotify"];
    if (!def || typeof def.handler !== "function") {
      return new Response("error", { status: 500 });
    }
    const result = await def.handler(ctx, { params });
    if (result && (result as { ok: boolean }).ok) {
      return new Response("success", { headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    console.error("[zpay] notify rejected:", (result as { reason?: string })?.reason);
    noteCallback("zpay", (result as { reason?: string })?.reason);
    return new Response("error", { status: 400 });
  } catch (err) {
    console.error("[zpay] notify threw:", err);
    noteCallback("zpay", "threw");
    return new Response("error", { status: 500 });
  }
}

// ---------------------------------------------------------------------------
// 支付宝手机网站支付异步通知：POST /alipay/notify（form 表单）
// RSA2 验签通过且金额对上后确认收款走履约；成功返回纯文本 "success"，否则 "fail"。
// ---------------------------------------------------------------------------
async function handleAlipayNotify(req: Request): Promise<Response> {
  const params: Record<string, string> = {};
  try {
    const ct = req.headers.get("content-type") ?? "";
    if (ct.includes("application/x-www-form-urlencoded") || req.method === "POST") {
      const form = await req.formData();
      form.forEach((v, k) => {
        params[k] = String(v);
      });
    } else {
      const url = new URL(req.url);
      url.searchParams.forEach((v, k) => {
        params[k] = v;
      });
    }
  } catch (err) {
    console.error("[alipay] notify parse failed:", err);
    return new Response("fail", { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  try {
    const def = (Actions as Record<string, ActionDef>)["alipayProcessNotify"];
    if (!def || typeof def.handler !== "function") {
      return new Response("fail", { status: 500 });
    }
    const result = await def.handler(ctx, { params });
    if (result && (result as { ok: boolean }).ok) {
      return new Response("success", { headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    console.error("[alipay] notify rejected:", (result as { reason?: string })?.reason);
    noteCallback("alipay_wap", (result as { reason?: string })?.reason);
    return new Response("fail", { headers: { "content-type": "text/plain; charset=utf-8" } });
  } catch (err) {
    console.error("[alipay] notify threw:", err);
    noteCallback("alipay_wap", "threw");
    return new Response("fail", { status: 500 });
  }
}

// ---------------------------------------------------------------------------
// 虎皮椒微信支付异步通知：POST /xunhu/notify（form 表单）
// 验 hash 签名通过且 status=OD、金额对上后确认收款走履约；成功返回纯文本 "success"，否则 "failed"。
// ---------------------------------------------------------------------------
async function handleXunhuNotify(req: Request): Promise<Response> {
  const params: Record<string, string> = {};
  try {
    const ct = req.headers.get("content-type") ?? "";
    if (ct.includes("application/x-www-form-urlencoded") || req.method === "POST") {
      const form = await req.formData();
      form.forEach((v, k) => {
        params[k] = String(v);
      });
    } else {
      const url = new URL(req.url);
      url.searchParams.forEach((v, k) => {
        params[k] = v;
      });
    }
  } catch (err) {
    console.error("[xunhu] notify parse failed:", err);
    return new Response("failed", { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  try {
    const def = (Actions as Record<string, ActionDef>)["xunhuProcessNotify"];
    if (!def || typeof def.handler !== "function") {
      return new Response("failed", { status: 500 });
    }
    const result = await def.handler(ctx, { params });
    if (result && (result as { ok: boolean }).ok) {
      return new Response("success", { headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    console.error("[xunhu] notify rejected:", (result as { reason?: string })?.reason);
    noteCallback("xunhu", (result as { reason?: string })?.reason);
    return new Response("failed", { headers: { "content-type": "text/plain; charset=utf-8" } });
  } catch (err) {
    console.error("[xunhu] notify threw:", err);
    noteCallback("xunhu", "threw");
    return new Response("failed", { status: 500 });
  }
}

// ---------------------------------------------------------------------------
// 通用支付回调：/pay/notify/<实例 key>（GET 查询参数或 POST 表单）。
// 后台新建的支付实例都走这个地址；旧的 /zpay /alipay /xunhu 地址保留。
// ---------------------------------------------------------------------------
async function handleGatewayNotify(req: Request, instanceKey: string): Promise<Response> {
  const text = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
  const row = sqlite.query("SELECT type FROM api_instances WHERE key = ?").get(instanceKey) as { type: string } | null;
  const adapter = row ? PAYMENT_ADAPTERS[row.type] : undefined;
  if (!row || !adapter) return text("fail", 404);
  const params: Record<string, string> = {};
  if (adapter.rawBody) {
    // Stripe (2026-11-27): the signature covers the raw body; nothing from the address counts
    if (req.method !== "POST") return text("fail", 405);
    params.__raw = await req.text();
    params.__sig = req.headers.get("stripe-signature") ?? "";
  } else new URL(req.url).searchParams.forEach((v, k) => { params[k] = v; });
  if (req.method === "POST" && !adapter.rawBody) {
    try {
      const form = await req.formData();
      form.forEach((v, k) => { params[k] = String(v); });
    } catch {
      /* query-string callbacks have no body */
    }
  }
  try {
    const r = await processGatewayNotify(ctx, row.type, instanceKey, params);
    if (r.ok) return text(adapter.ackOk);
    console.error(`[pay:${instanceKey}] notify rejected:`, r.reason);
    noteCallback(instanceKey, r.reason);
    return text(adapter.ackFail, 400);
  } catch (err) {
    console.error(`[pay:${instanceKey}] notify threw:`, err);
    noteCallback(instanceKey, "threw");
    return text(adapter.ackFail, 500);
  }
}

const server = Bun.serve({  hostname: HOST,
  port: PORT,
  // 2026-11-04 (found on the 总控台): never Bun's development error page — it shows source lines to whoever caused the error
  development: false,
  error(e) {
    console.error("[server] unhandled:", e);
    return Response.json({ error: "internal", message: "出错了，请稍后再试" }, { status: 500 });
  },
  async fetch(req) {
    // 2026-10-23: a request with a broken Host header (seen when the server is reached directly,
    // not through Cloudflare) gives a req.url that new URL() rejects ("TypeError: Invalid URL",
    // a 500). Answer 400 instead; every handler below parses req.url again, safely after this.
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      return Response.json({ error: "bad_request", message: "invalid Host header or URL" }, { status: 400 });
    }
    if (url.pathname === "/manifest.webmanifest" && isHostedShop() && (req.method === "GET" || req.method === "HEAD")) return shopManifest();
    // 外部监控 (全局核对第 6 条): the Cloudflare Worker cannot pass Cloudflare Access in front of ctl.aiqq.io, so aiqq.io (not a hosted
    // shop) hands its two questions to the 总控台 on this server: is it up, and which shops to look at (its own token, checked there)
    if (!isHostedShop() && req.method === "GET" && (url.pathname === "/monitor/ctl/healthz" || url.pathname === "/monitor/ctl/targets")) {
      const to = `${(process.env.SA_CONTROL_LOCAL_URL || "http://127.0.0.1:4100").replace(/\/+$/, "")}${url.pathname === "/monitor/ctl/healthz" ? "/healthz" : "/monitor/targets"}`;
      try {
        const r = await fetch(to, { headers: { authorization: req.headers.get("authorization") ?? "" }, signal: AbortSignal.timeout(10_000) });
        return new Response(await r.text(), { status: r.status, headers: { "content-type": r.headers.get("content-type") ?? "text/plain", "cache-control": "no-store" } });
      } catch {
        return Response.json({ ok: false, error: "control_unreachable" }, { status: 502, headers: { "cache-control": "no-store" } });
      }
    }
    // 货名单广告。仅转发固定路径和表单，鉴权在持有 Worker 密钥的总控台内完成。
    if (!isHostedShop() && url.pathname === "/hmd-ads") {
      const auth = req.headers.get("x-hmd-auth") ?? "", source = req.headers.get("x-hmd-source") ?? "";
      if (!["GET","POST"].includes(req.method) || !/^[a-f0-9]{64}$/.test(auth) || !/^[a-f0-9]{64}$/.test(source)) return new Response("not found", {status:404});
      const n = Number(req.headers.get("content-length"));
      if (req.method === "POST" && (!n || n > 12000 || !req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded"))) return new Response("bad form",{status:400});
      const to = (process.env.SA_CONTROL_LOCAL_URL || "http://127.0.0.1:4100").replace(/\/+$/, "") + "/hmd-ads" + (url.searchParams.get("return")==="1"?"?return=1":"");
      try {
        const body = req.method === "POST" ? await req.text() : undefined;
        if (body && body.length>12000) return new Response("bad form",{status:400});
        const r = await fetch(to, {method:req.method,body,redirect:"manual",signal:AbortSignal.timeout(10000),headers:{
          "x-hmd-auth":auth,"x-hmd-source":source,"content-type":"application/x-www-form-urlencoded"}});
        if (!r.ok) return new Response("not found",{status:404});
        return new Response(await r.text(), {headers:{"content-type":"text/html; charset=utf-8","cache-control":"private, no-store",
          "referrer-policy":"no-referrer","x-frame-options":"DENY","x-robots-tag":"noindex",
          "content-security-policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"}});
      } catch { return new Response("暂时打不开，请稍后再试。",{status:502}); }
    }
    // 每日行情 「不想收」: the link in each owner's mail opens here and is handed to the 总控台
    // on this server, which checks the link's key and answers the page; only the query and a small form body go through
    if (!isHostedShop() && url.pathname === "/digest" && (req.method === "GET" || req.method === "POST")) {
      const to = `${(process.env.SA_CONTROL_LOCAL_URL || "http://127.0.0.1:4100").replace(/\/+$/, "")}/digest${url.search.slice(0, 300)}`;
      try {
        const body = req.method === "POST" ? (await req.text()).slice(0, 2000) : undefined;
        const r = await fetch(to, { method: req.method, headers: body !== undefined ? { "content-type": "application/x-www-form-urlencoded" } : {}, body, redirect: "manual", signal: AbortSignal.timeout(10_000) });
        const h = new Headers({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        for (const k of ["content-security-policy", "x-frame-options", "referrer-policy"]) { const v = r.headers.get(k); if (v) h.set(k, v); }
        return new Response(await r.text(), { status: r.status === 404 ? 404 : r.ok ? 200 : 502, headers: h });
      } catch {
        return new Response("暂时打不开，请稍后再试。", { status: 502, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
      }
    }
    if (url.pathname === "/healthz") {
      // Used by the deploy script before/after switching releases.
      try {
        sqlite.query("SELECT 1").get();
        return Response.json({ ok: true, release: RELEASE_ID });
      } catch (e) {
        return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 503 });
      }
    }
    if (url.pathname === "/api/mcp") return operatorMcp(req, MAX_BODY_BYTES, handleAction);
    if (url.pathname === "/actions") return handleAction(req);
    if (url.pathname.startsWith("/pay/notify/")) {
      let key = "";
      try { key = decodeURIComponent(url.pathname.slice("/pay/notify/".length)); } catch { key = ""; }
      return handleGatewayNotify(req, key);
    }
    if (url.pathname === "/zpay/notify") {
      return handleZPayNotify(req);
    }
    if (url.pathname === "/alipay/notify") {
      return handleAlipayNotify(req);
    }
    if (url.pathname === "/xunhu/notify") {
      return handleXunhuNotify(req);
    }
    if ((req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith("/.well-known/") && !url.pathname.startsWith("/.well-known/acme-challenge/")) {
      // 合作伙伴域名迁移 (0207): Cloudflare's HTTP pre-validation of an old A-record domain (hostname ownership and the
      // certificate's HTTP DCV). Only an exact Host + path stored for a registered domain is answered; works in
      // maintenance too. certbot's /.well-known/acme-challenge/ is never touched.
      const body = await challengeBody(ctx, req.headers.get("host") ?? "", url.pathname).catch(() => null);
      if (body != null) return new Response(body, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
      if (url.pathname.startsWith("/.well-known/cf-custom-hostname-challenge/") || url.pathname.startsWith("/.well-known/pki-validation/")) return new Response("not found", { status: 404 });
    }
    if ((req.method === "GET" || req.method === "HEAD") && (url.pathname === "/robots.txt" || url.pathname === "/sitemap.xml")) {
      const qzhan = !isHostedShop() && isMainSite() && (() => { try { return settingRaw(ctx, "retail_closed", "0") === "1"; } catch { return false; } })();
      if (url.pathname === "/robots.txt") return new Response(robotsTxt(qzhan), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" } });
      if (qzhan) return new Response(sitemapXml(), { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" } });
      return new Response("not found", { status: 404 });
    }
    if (req.method === "GET" || req.method === "HEAD") {
      // legal pages (0087): /legal/terms etc. are app routes that payment providers and
      // customers must reach even in maintenance; the texts are files under /legal/*.md
      // the .md files are aiqq.io's own texts: a hosted shop only ever shows the documents in its own database
      if (isHostedShop() && /^\/legal\/[a-z]+\.md$/.test(url.pathname)) return new Response("not found", { status: 404 });
      if (/^\/legal\/[a-z]+\/?$/.test(url.pathname)) return serveStatic("/index.html");
      // the Alipay payment page for agent-site orders (2026-10-25) and its files work in maintenance too
      if (url.pathname.startsWith("/pay/")) {
        const page = /^\/pay\/[A-Za-z0-9_-]{1,80}\/?$/.test(url.pathname);
        let res = serveStatic(page ? "/index.html" : url.pathname);
        // agent-site customers land here: the tab must not flash the main site's name before the app sets 「安全支付」
        if (page && res.ok) {
          const html = (await res.text()).replace(/<title>[^<]*<\/title>/, "<title>安全支付</title>");
          res = new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
        }
        // the token in the address is not kept in caches nor sent on to other sites
        if (page) { res.headers.set("cache-control", "no-store"); res.headers.set("referrer-policy", "no-referrer"); }
        return res;
      }
      // 商品分享: /p/<id> and /r/<code>/p/<id> — a card for crawlers, a redirect into the shop for people
      const shareRoute = matchShareRoute(url.pathname);
      if (shareRoute) { const r = await handleShareRoute(ctx, req, url, shareRoute); if (r) return r; }
      // 套餐开关: a closed or suspended hosted shop shows a closed page; files and the admin at /admin still open
      const shopStage = currentPlan(ctx).stage;
      if ((shopStage === "closed" || shopStage === "suspended") && url.pathname !== "/admin") {
        let isFile = false;
        try {
          isFile = url.pathname !== "/" && url.pathname !== "/index.html" && statSync(join(PUBLIC_DIR, normalize(url.pathname).replace(/^(\.\.[/\\])+/, ""))).isFile();
        } catch {}
        if (!isFile) return closedShopPage();
      }
      // 官网自助开店: until the 实名 is approved customers see 「即将开业」; the owner signed in sees the shop to set it up
      if (kycPending(ctx) && url.pathname !== "/admin") {
        let isFile = false;
        try {
          isFile = url.pathname !== "/" && url.pathname !== "/index.html" && statSync(join(PUBLIC_DIR, normalize(url.pathname).replace(/^(\.\.[/\\])+/, ""))).isFile();
        } catch {}
        if (!isFile && !(await ownerSessionOf(ctx.db(), req))) return comingSoonPage();
      }
      const ownerPreview = maintenanceOn() && breakerLevel() < 3 && (await ownerSessionOf(ctx.db(), req));
      if ((maintenanceOn() || breakerLevel() >= 3) && !ownerPreview) {
        // Admin console stays reachable at /admin (the app opens its admin
        // view when the path ends in /admin). Real files (js, css, images)
        // are served; every page / SPA route gets the upgrade notice.
        if (url.pathname === "/admin") return serveStatic("/index.html");
        let isFile = false;
        try {
          isFile = url.pathname !== "/" && url.pathname !== "/index.html" && statSync(join(PUBLIC_DIR, normalize(url.pathname).replace(/^(\.\.[/\\])+/, ""))).isFile();
        } catch {}
        if (!isFile) return maintenancePage();
      }
      const res = serveStatic(url.pathname);
      // the shop page the owner previews during maintenance must never be cached for customers
      if (ownerPreview) res.headers.set("cache-control", "private, no-store");
      return res;
    }
    return new Response("not found", { status: 404 });
  },
});

console.log(
  `starry-ai-v2 standalone listening on http://${HOST}:${server.port} (db: ${DB_PATH})`
);
