// GPT 自动代充 · OrbitCard (2026-10-28, docs/plans/orbitcard/笔记本开发清单.md, owner-approved).
// Paid shop orders whose 办理方式 is the Orbitcard "gpt_subscription" step come
// here (executeStep / queryStepUpstream in actions.ts route them): pick the
// cheapest allowed region from measured prices, a card from our own pool, top
// the card up from the merchant account by the shortfall only, then submit the
// customer's session once. Guard rails, all from the checklist 「红线」:
// - master switch gpt_auto_enabled (default 0): off = no upstream call at all, the order goes to 待人工;
// - merchant balance gate before any money moves; short = the whole line pauses, paid orders queue, the
//   storefront shows 「暂时补货中」; a 5-minute task resumes first-come-first-served;
// - an unclear answer (timeout, 5xx, 59018 without "rejected") stops the order for a person: never another
//   card, never a new identity. Only submission_outcome=rejected or a card decline proven by cardTransaction
//   lets the order go again, with a new client_order_no / Idempotency-Key, at most gpt_max_cards_per_order cards;
// - a card declined twice in a row is deleted (refund comes back) and replaced; 3 different cards declined in
//   60 minutes pause everything and no more cards are opened;
// - the customer's session lives only in the sealed order fields until delivery; the session that
//   getSubscription sends back and the captcha link are never stored, logged or audited;
// - GPT cards never read the full card number (no reveal_sensitive; the API key needs no cards:sensitive).
// Foundation (merged 2026-10-30, docs/refactor/foundation-merge.md): the settings live in the settings registry
// (core/settings_registry.ts GPT_AUTO_DEFS; GPT_AUTO_SETTINGS below is built from it), alerts go through
// alerts.emit (kinds gpt_*), and before any money moves the order asks deliveryGate (site breaker level ≥ 2,
// local breakers, order_holds) besides the superwatchdog patrol breaker (now in job_state).
// 代充平台: the shared part here (switch, breakers, 上架, the pause of each
// platform, the session, the queue, the customer's page) runs every order; the platform's own part is a GptEngine (GPT_ENGINES at the
// bottom, one per core/gpt_platforms.ts row). OrbitCard is the first: its card pool, measured regions and reconciliation are its own.
// ZovoCard is in its own file, gpt_zovocard.ts.
// Owners connect a platform on the GPT page (adminGptAutoConnect, a key they paste, write-only), test it, and pick a plan per product
// (adminGptAutoBindSpec); a hosted shop's calls leave through the 中转.
import { and, asc, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import {
  audit, checkScope, decryptSecret, encryptSecret, executeStep, getSetting, GPT_RISK_NOTICE, orderFields,
  refreshTaskAndOrder, sendGptMail, upsertAnomaly, verifyOrderLookup,
} from "../actions";
import { stepUp } from "../auth";
import { emit as emitAlert } from "../core/alerts";
import { deliveryGate } from "../core/delivery_gate";
import { GPT_DEFAULT_PLATFORM, GPT_PLATFORMS, gptInstanceKey, gptPlatformDef } from "../core/gpt_platforms";
import { isHostedShop } from "../core/hosted";
import { currentPlan } from "../core/plan";
import { stateGet as runtimeStateGet } from "../core/job_state";
import { checkGptValue, GPT_AUTO_DEFS, type GptSettingKind } from "../core/settings_registry";
import { instanceInfo } from "../plugins/registry";
import { configSecret, redactConfig, sealSecret } from "../plugins/secrets";
import type { StepResult } from "../plugins/types";
import { classifyOrbit, microsToUsd, orbit, type OrbitPostResult } from "../providers/orbitcard";
import * as schema from "../schema";
import { defineAction, z, type Ctx } from "../space-sdk";
import { zovoEngine } from "./gpt_zovocard";

const now = () => Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
type DB = ReturnType<Ctx["db"]> & any;
type Step = typeof schema.fulfillmentSteps.$inferSelect;
type Order = typeof schema.orders.$inferSelect;
type Instance = typeof schema.apiInstances.$inferSelect;
type Row = typeof schema.gptAutoOrders.$inferSelect;
type PoolRow = typeof schema.gptCardPool.$inferSelect;
type Creds = { apiKey: string; secret: string; baseUrl: string };

// ------------------------------------------------------------------ settings

/** The GPT settings (key → default, label, kind), built from the settings registry (core/settings_registry.ts GPT_AUTO_DEFS). */
export const GPT_AUTO_SETTINGS: Record<string, { def: string; label: string; kind: GptSettingKind; min?: number; max?: number }> =
  Object.fromEntries(GPT_AUTO_DEFS.map(({ key, ...d }) => [key, d]));
/** "" when the value is fine, else a plain reason (the registry runs the same check in adminUpdateSetting). */
export function checkGptSetting(key: string, value: string): string {
  const d = GPT_AUTO_SETTINGS[key];
  return d ? checkGptValue(d, value) : "";
}
async function setting(ctx: Ctx, key: string): Promise<string> {
  return (await getSetting(ctx, key, GPT_AUTO_SETTINGS[key]?.def ?? "")).trim();
}
async function settingNum(ctx: Ctx, key: string): Promise<number> {
  const n = Number(await setting(ctx, key));
  return Number.isFinite(n) && n >= 0 ? n : Number(GPT_AUTO_SETTINGS[key]?.def ?? 0);
}
const usdMicros = (n: number) => Math.round(n * 1_000_000);
export async function gptAutoEnabled(ctx: Ctx): Promise<boolean> {
  return (await setting(ctx, "gpt_auto_enabled")) === "1";
}
async function allowlist(ctx: Ctx): Promise<string[]> {
  return (await setting(ctx, "gpt_region_allowlist")).split(",").map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z]{2}$/.test(s));
}

// ------------------------------------------------------------------ job_state

async function stateGet<T>(ctx: Ctx, key: string): Promise<T | null> {
  const db = ctx.db<typeof schema>() as DB;
  const row = (await db.select().from(schema.jobState).where(eq(schema.jobState.key, key)))[0];
  if (!row) return null;
  try { return JSON.parse(row.value) as T; } catch { return null; }
}
async function stateSet(ctx: Ctx, key: string, value: unknown): Promise<void> {
  const db = ctx.db<typeof schema>() as DB;
  const v = JSON.stringify(value ?? {});
  await db.insert(schema.jobState).values({ key, value: v }).onConflictDoUpdate({ target: schema.jobState.key, set: { value: v } });
}

// ------------------------------------------------------------------ pause (the whole line)

// Each platform has its own line: OrbitCard short of money doesn't stop a product sold through another platform. OrbitCard keeps
// the key it always had (a pause from before this release stays).
export type PauseReason = "merchant_balance" | "auth" | "orbit_paused" | "declines" | "no_card";
/** A platform's own words for a pause (GptEngine.pauseWords): what stopped it, what the owner does, and how often the same alert may go out. */
export type PauseWords = { label: string; todo: string; everyMin?: number };
type Pause = { reason: PauseReason; since: number; detail: string };
const pauseKey = (type: string) => (type === "orbitcard" ? "gpt_auto_paused" : `gpt_auto_paused:${type}`);
export const platformName = (type: string) => gptPlatformDef(type)?.name ?? type;
const pauseWords = (type: string, reason: PauseReason): PauseWords | undefined => GPT_ENGINES[type]?.pauseWords?.[reason];
export function pauseLabel(type: string, reason: PauseReason): string {
  const own = pauseWords(type, reason);
  if (own) return own.label;
  const n = platformName(type);
  return reason === "merchant_balance" ? `${n} 账户余额不够`
    : reason === "auth" ? `${n} 认证失败（检查钥匙和权限；钥匙不要设 IP 白名单）`
    : reason === "orbit_paused" ? `${n} 暂停接单`
    : reason === "no_card" ? `${n} 账户里没有能用的卡`
    : "1 小时内 3 张不同的卡被拒";
}
export async function gptPause(ctx: Ctx, type = "orbitcard"): Promise<Pause | null> {
  const p = await stateGet<Pause>(ctx, pauseKey(type));
  return p && p.reason ? p : null;
}
async function pauseLine(ctx: Ctx, type: string, reason: PauseReason, detail: string): Promise<void> {
  const cur = await gptPause(ctx, type);
  if (cur) return; // already paused: the first reason stays until resumed
  const n = platformName(type);
  await stateSet(ctx, pauseKey(type), { reason, since: now(), detail });
  await audit(ctx, "system", "gpt_auto.paused", "gpt_auto", { platform: type, reason, detail }, { operatorType: "system" });
  const own = pauseWords(type, reason);
  const tail = own ? own.todo
    : reason === "merchant_balance" ? `已付款的单在排队，${n} 余额补足后自动继续并恢复售卖。前台用 ${n} 的 GPT 商品显示「暂时补货中」。`
    : reason === "declines" ? `不再开新卡。请到 ${n} 后台看是什么问题，处理好后在后台「GPT 自动代充」点「恢复」。`
    : reason === "auth" ? `这不是卡的问题。请到 ${n} 检查钥匙是否有效、权限够不够、有没有设 IP 白名单（要留空），处理好后在后台「GPT 自动代充」点「恢复」。`
    : `${n} 恢复接单后自动继续。`;
  await gptAlert(ctx, "urgent", lineKind(type, `paused_${reason}`), `GPT 自动代充已暂停：${pauseLabel(type, reason)}`, `${detail}\n${tail}`, own?.everyMin);
}
async function resumeLine(ctx: Ctx, type: string, by: string, note: string): Promise<boolean> {
  const cur = await gptPause(ctx, type);
  if (!cur) return false;
  await stateSet(ctx, pauseKey(type), {});
  await audit(ctx, by === "system" ? "system" : "owner", "gpt_auto.resumed", "gpt_auto", { platform: type, was: cur.reason, by, note }, { operatorType: by === "system" ? "system" : "owner" });
  await gptAlert(ctx, "normal", lineKind(type, "resumed"), "GPT 自动代充已恢复", `${platformName(type)} 之前暂停的原因：${pauseLabel(type, cur.reason)}。${note}`);
  return true;
}

/** The alert kind of one platform's line: each has its own throttle, so one platform's alert never holds back another's. OrbitCard keeps the kind it always had. */
const lineKind = (type: string, kind: string) => (type === "orbitcard" ? kind : `${kind}_${type}`);

/** One GPT alert through alerts.emit (kind gpt_<kind>, see ALERT_EVENTS "gpt_*"): Telegram + email, same throttle as before. */
async function gptAlert(ctx: Ctx, level: "urgent" | "important" | "normal", kind: string, title: string, body: string, everyMin?: number): Promise<void> {
  const prefix = level === "urgent" ? "【AI基地·紧急】" : level === "important" ? "【AI基地·重要】" : "【AI基地】";
  await emitAlert(ctx, `gpt_${kind}`, { subject: `${prefix}${title}`, body, everyMin: everyMin ?? (level === "urgent" ? 10 : level === "important" ? 60 : 180), destinations: ["telegram", "email"], urgent: level === "urgent" });
}

// ------------------------------------------------------------------ which specs, storefront notice, daily cap

/** An OrbitCard plan code: gpt-plus, gpt-pro-5x … and the newer chatgpt… ones (Plus 半价 = chatgptplusplan-50pct-off, 2026-10-29). */
export const isGptPlanCode = (code: string | null | undefined): boolean => /^(gpt-|chatgpt)/i.test(code ?? "");

/** A type of api_instances that is a GPT 代充平台 we have the code for. */
export const isGptEngineType = (type: string | null | undefined): boolean => !!type && Object.prototype.hasOwnProperty.call(GPT_ENGINES, type);

/**
 * Specs sold through GPT 自动代充, and the platform each goes to: a plan code the platform knows, and a 办理方式 (library or the spec's
 * own option) bound to an instance of a GPT 代充平台.
 */
export async function gptAutoSpecs(ctx: Ctx): Promise<Map<number, { type: string; instanceKey: string; planCode: string }>> {
  const db = ctx.db<typeof schema>() as DB;
  const insts = new Map(((await db.select().from(schema.apiInstances)) as Instance[]).filter((i) => isGptEngineType(i.type)).map((i) => [i.key, i.type] as const));
  const out = new Map<number, { type: string; instanceKey: string; planCode: string }>();
  if (insts.size === 0) return out;
  const specs = ((await db.select({ id: schema.specs.id, code: schema.specs.upstreamCode }).from(schema.specs)) as { id: number; code: string }[]).filter((s) => (s.code ?? "").trim() !== "");
  if (specs.length === 0) return out;
  const methods = new Map(((await db.select().from(schema.fulfillmentMethods)) as (typeof schema.fulfillmentMethods.$inferSelect)[]).map((m) => [m.id, m.boundInstanceKey] as const));
  const links = (await db.select().from(schema.specFulfillmentMethods)) as (typeof schema.specFulfillmentMethods.$inferSelect)[];
  const opts = (await db.select().from(schema.fulfillmentOptions)) as (typeof schema.fulfillmentOptions.$inferSelect)[];
  for (const s of specs) {
    const key = links.filter((l) => l.specId === s.id).map((l) => methods.get(l.fulfillmentMethodId) ?? "").find((k) => insts.has(k))
      ?? opts.filter((o) => o.specId === s.id).map((o) => (o as { boundInstanceKey?: string }).boundInstanceKey ?? "").find((k) => insts.has(k));
    if (!key) continue;
    const type = insts.get(key)!;
    if (GPT_ENGINES[type]!.isPlanCode(s.code)) out.set(s.id, { type, instanceKey: key, planCode: s.code });
  }
  return out;
}
export async function gptAutoSpecIds(ctx: Ctx): Promise<Set<number>> {
  return new Set((await gptAutoSpecs(ctx)).keys());
}
/** 上架 in the 总控台 (the signed state's gptPlatforms); aiqq.io itself has no plan and has every platform. */
export function gptPlatformListed(ctx: Ctx, type: string): boolean {
  if (!isHostedShop()) return true;
  return (currentPlan(ctx).state?.gptPlatforms ?? []).includes(type);
}
/** The platform the page offers first: the owner's choice, else ours. Nothing is moved by it: a product stays with the platform it was given. */
async function defaultPlatform(ctx: Ctx): Promise<string> {
  const listed = GPT_PLATFORMS.map((p) => p.key).filter((k) => isGptEngineType(k) && gptPlatformListed(ctx, k));
  const own = await setting(ctx, "gpt_default_platform");
  return [own, GPT_DEFAULT_PLATFORM].find((k) => listed.includes(k)) ?? listed[0] ?? "";
}
const bjDayStart = (t: number) => Math.floor((t + 8 * HOUR) / (24 * HOUR)) * 24 * HOUR - 8 * HOUR;
const bjDate = (t: number) => new Date(t + 8 * HOUR).toISOString().slice(0, 10);
async function paidToday(ctx: Ctx, specIds: Set<number>): Promise<number> {
  if (specIds.size === 0) return 0;
  const db = ctx.db<typeof schema>() as DB;
  const r = (await db.select({ n: sql<number>`count(*)` }).from(schema.orders)
    .where(and(inArray(schema.orders.specId, [...specIds]), gte(schema.orders.paidAt, bjDayStart(now())), eq(schema.orders.voided, 0))))[0];
  return Number(r?.n ?? 0);
}
/**
 * What the storefront shows on each GPT spec instead of 「下单」, and why new orders are refused (one function for both sides):
 * no entry / "" = on sale. A paused platform (or one taken down in the 总控台) stops only its own products; the daily cap counts them all.
 */
export async function gptSaleNotices(ctx: Ctx, specs?: Map<number, { type: string }>): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!(await gptAutoEnabled(ctx))) return out;
  const all = specs ?? (await gptAutoSpecs(ctx));
  if (all.size === 0) return out;
  const cap = Math.floor(await settingNum(ctx, "gpt_daily_cap"));
  const soldOut = cap > 0 && (await paidToday(ctx, new Set(all.keys()))) >= cap;
  const stopped = new Map<string, boolean>();
  for (const [id, { type }] of all) {
    if (!stopped.has(type)) stopped.set(type, !gptPlatformListed(ctx, type) || !!(await gptPause(ctx, type)));
    out.set(id, stopped.get(type) ? "暂时补货中" : soldOut ? "今日已售完" : "");
  }
  return out;
}
/** The notice for the whole line: the first spec's that isn't on sale (the GPT page shows it). */
export async function gptSaleNotice(ctx: Ctx): Promise<string> {
  return [...(await gptSaleNotices(ctx)).values()].find((v) => v) ?? "";
}

// ------------------------------------------------------------------ per-spec limits

/** Default 预计扣款 / 上限 by plan when the spec leaves them empty. */
const DEFAULT_LIMITS: Record<string, { expect: number; max: number }> = { "gpt-plus": { expect: 21, max: 25 }, "gpt-go": { expect: 10, max: 13 } };
function specLimits(spec: { upstreamCode: string; gptExpectUsd?: string | null; gptMaxUsd?: string | null }): { expectMicros: number; maxMicros: number } | null {
  const e = Number(spec.gptExpectUsd ?? "");
  const m = Number(spec.gptMaxUsd ?? "");
  const d = DEFAULT_LIMITS[spec.upstreamCode];
  const expect = spec.gptExpectUsd && Number.isFinite(e) && e > 0 ? e : d?.expect;
  const max = spec.gptMaxUsd && Number.isFinite(m) && m > 0 ? m : d?.max;
  if (!expect || !max) return null;
  return { expectMicros: usdMicros(expect), maxMicros: usdMicros(max) };
}

// ------------------------------------------------------------------ measured prices and region choice

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length === 0 ? null : s.length % 2 ? s[(s.length - 1) / 2]! : Math.round((s[s.length / 2 - 1]! + s[s.length / 2]!) / 2); };
/** The real cost of one success: the card's settlement, else the payment snapshot when it is in USD. */
const costOf = (r: typeof schema.gptRegionResults.$inferSelect) => r.settledMicros ?? (r.paymentCurrency.toUpperCase() === "USD" ? r.paymentAmountMicros : null);
async function regionStats(ctx: Ctx, planType: string, region: string) {
  const db = ctx.db<typeof schema>() as DB;
  const rows = (await db.select().from(schema.gptRegionResults)
    .where(and(eq(schema.gptRegionResults.planType, planType), eq(schema.gptRegionResults.region, region), inArray(schema.gptRegionResults.outcome, ["succeeded", "failed"])))
    .orderBy(desc(schema.gptRegionResults.createdAt)).limit(20)) as (typeof schema.gptRegionResults.$inferSelect)[];
  const ok = rows.filter((r) => r.outcome === "succeeded");
  const costs = ok.slice(0, 10).map(costOf).filter((x): x is number => x != null);
  return {
    n: rows.length,
    successPct: rows.length ? Math.round((ok.length / rows.length) * 100) : null,
    medianMicros: median(costs),
    maxMicros: costs.length ? Math.max(...costs) : null,
  };
}
/** 预计扣款 = the highest recent real cost × 1.05; no history → the spec's value. */
async function expectedFor(ctx: Ctx, planType: string, region: string, lim: { expectMicros: number }): Promise<number> {
  const st = await regionStats(ctx, planType, region);
  return st.maxMicros != null ? Math.round(st.maxMicros * 1.05) : lim.expectMicros;
}
type RegionChoice = { ok: true; region: string | undefined; expectedMicros: number; skipped: string[] } | { ok: false; reason: string };
async function chooseRegion(ctx: Ctx, planType: string, available: { code: string }[], lim: { expectMicros: number; maxMicros: number }): Promise<RegionChoice> {
  const allow = await allowlist(ctx);
  if (allow.length === 0) {
    // empty allowlist: no payment_region, OrbitCard's default region
    const expected = await expectedFor(ctx, planType, "", lim);
    if (expected > lim.maxMicros) return { ok: false, reason: `预计扣款 $${microsToUsd(expected)} 超过这个套餐的上限 $${microsToUsd(lim.maxMicros)}` };
    return { ok: true, region: undefined, expectedMicros: expected, skipped: [] };
  }
  const codes = new Set(available.map((r) => r.code));
  const cands = allow.filter((a) => codes.has(a));
  if (cands.length === 0) return { ok: false, reason: `白名单里的地区（${allow.join(",")}）现在都不可用；OrbitCard 当前可用：${[...codes].join(",") || "无"}` };
  const minPct = await settingNum(ctx, "gpt_region_min_success_pct");
  const skipped: string[] = [];
  const stats = new Map<string, Awaited<ReturnType<typeof regionStats>>>();
  for (const code of cands) stats.set(code, await regionStats(ctx, planType, code));
  const lowRate = (code: string) => { const st = stats.get(code)!; return st.n >= 5 && (st.successPct ?? 100) < minPct; };
  // 2026-10-29: the success-rate rule only steers between regions. When every allowed region is below it
  // (Plus 半价 has PH only, and its failures were account eligibility / risk, not the region), the rule is
  // ignored instead of sending every order to a person.
  const rateApplies = cands.some((code) => !lowRate(code));
  const scored: { code: string; median: number | null; expected: number; order: number }[] = [];
  for (const [i, code] of cands.entries()) {
    const st = stats.get(code)!;
    if (rateApplies && lowRate(code)) { skipped.push(`${code}（最近 ${st.n} 单成功率 ${st.successPct}%）`); continue; }
    const expected = st.maxMicros != null ? Math.round(st.maxMicros * 1.05) : lim.expectMicros;
    if (expected > lim.maxMicros) { skipped.push(`${code}（预计 $${microsToUsd(expected)} 超过上限）`); continue; }
    scored.push({ code, median: st.medianMicros, expected, order: i });
  }
  if (scored.length === 0) return { ok: false, reason: `白名单地区都被跳过：${skipped.join("；")}` };
  // measured price, cheapest first; regions without data after them, in allowlist order
  scored.sort((a, b) => (a.median == null ? 1 : 0) - (b.median == null ? 1 : 0) || (a.median ?? 0) - (b.median ?? 0) || a.order - b.order);
  return { ok: true, region: scored[0]!.code, expectedMicros: scored[0]!.expected, skipped };
}

// ------------------------------------------------------------------ card pool

async function poolRows(ctx: Ctx): Promise<PoolRow[]> {
  const db = ctx.db<typeof schema>() as DB;
  return (await db.select().from(schema.gptCardPool).orderBy(asc(schema.gptCardPool.id))) as PoolRow[];
}
/** Once: the cards of the old settings (gpt_subscription_card_ids / instance card_ids) become pool rows. The old setting is left alone for a week. */
async function seedPool(ctx: Ctx, inst: Instance | null): Promise<void> {
  if (await stateGet(ctx, "gpt_pool_seeded")) return;
  const db = ctx.db<typeof schema>() as DB;
  const ids = new Set<number>();
  const add = (raw: unknown) => String(raw ?? "").split(",").map((x) => Math.floor(Number(x.trim()))).filter((n) => Number.isFinite(n) && n > 0).forEach((n) => ids.add(n));
  add(await getSetting(ctx, "gpt_subscription_card_ids", ""));
  try { const cfg = JSON.parse(inst?.configJson || "{}") as Record<string, unknown>; add(cfg.card_ids ?? cfg.gpt_subscription_card_ids); } catch { /* no config */ }
  for (const id of ids) await db.insert(schema.gptCardPool).values({ providerCardId: id, status: "active", createdAt: now(), updatedAt: now() }).onConflictDoNothing();
  await stateSet(ctx, "gpt_pool_seeded", { at: now(), cards: [...ids] });
}
async function syncPool(ctx: Ctx, cards: { cardId: number; status: string; balance: number | null; last4: string; expiresOn: string }[]): Promise<void> {
  const db = ctx.db<typeof schema>() as DB;
  const byId = new Map(cards.map((c) => [c.cardId, c] as const));
  const pool = await poolRows(ctx);
  for (const p of pool) {
    const c = p.providerCardId != null ? byId.get(p.providerCardId) : undefined;
    if (!c) continue;
    await db.update(schema.gptCardPool).set({ last4: c.last4 || p.last4, balanceMicros: c.balance != null ? usdMicros(c.balance) : p.balanceMicros, expiresOn: c.expiresOn || p.expiresOn, updatedAt: now() }).where(eq(schema.gptCardPool.id, p.id));
  }
  // 2026-10-29: an ACTIVE card on the GPT
  // account that the pool has never seen joins it. A card the pool retired stays out, and a card sold to a
  // customer (card_registry) is never used.
  if ((await setting(ctx, "gpt_pool_auto_adopt")) !== "1") return;
  const known = new Set(pool.map((p) => p.providerCardId));
  const fresh = cards.filter((c) => c.status === "ACTIVE" && !known.has(c.cardId));
  if (fresh.length === 0) return;
  const customer = new Set(((await db.select({ id: schema.cardRegistry.providerCardId }).from(schema.cardRegistry)) as { id: string | null }[]).map((r) => String(r.id ?? "").trim()).filter(Boolean));
  for (const c of fresh) {
    if (customer.has(String(c.cardId))) continue;
    await db.insert(schema.gptCardPool).values({ providerCardId: c.cardId, status: "active", last4: c.last4, balanceMicros: c.balance != null ? usdMicros(c.balance) : null, expiresOn: c.expiresOn, createdAt: now(), updatedAt: now() }).onConflictDoNothing();
    await audit(ctx, "system", "gpt_auto.card_adopted", `card:${c.cardId}`, { last4: c.last4 }, { operatorType: "system" });
  }
}
async function busyCardIds(ctx: Ctx, exceptOrder: string): Promise<Set<number>> {
  const db = ctx.db<typeof schema>() as DB;
  const rows = (await db.select().from(schema.gptAutoOrders).where(inArray(schema.gptAutoOrders.state, ["submitting", "submitted", "captcha", "queued"]))) as Row[];
  return new Set(rows.filter((r) => r.orderId !== exceptOrder && r.cardId != null && r.idemKey).map((r) => r.cardId!));
}
/** A good card nobody else is using, the balance closest to what this order needs. */
function pickCard(pool: PoolRow[], listed: Map<number, { status: string; balance: number | null }>, busy: Set<number>, tried: number[], expected: number): { cardId: number; balanceMicros: number } | null {
  const cands = pool
    .filter((p) => p.status === "active" && p.providerCardId != null && !busy.has(p.providerCardId) && !tried.includes(p.providerCardId))
    .map((p) => ({ p, l: listed.get(p.providerCardId!) }))
    .filter((x) => x.l && x.l.status === "ACTIVE")
    .map((x) => ({ cardId: x.p.providerCardId!, balanceMicros: x.l!.balance != null ? usdMicros(x.l!.balance) : 0 }));
  cands.sort((a, b) => Math.abs(a.balanceMicros - expected) - Math.abs(b.balanceMicros - expected));
  return cands[0] ?? null;
}
async function ledger(ctx: Ctx, e: { kind: string; amountMicros: number; feeMicros?: number; cardId?: number | null; orderId?: string; upstreamOrderNo?: string; idemKey: string; note?: string }): Promise<void> {
  const db = ctx.db<typeof schema>() as DB;
  await db.insert(schema.gptUpstreamLedger).values({ kind: e.kind, amountMicros: e.amountMicros, feeMicros: e.feeMicros ?? 0, cardId: e.cardId ?? null, orderId: e.orderId ?? "", upstreamOrderNo: e.upstreamOrderNo ?? "", idemKey: e.idemKey, note: e.note ?? "", createdAt: now() }).onConflictDoNothing();
}
async function hasLedger(ctx: Ctx, idemKey: string): Promise<boolean> {
  const db = ctx.db<typeof schema>() as DB;
  return ((await db.select({ id: schema.gptUpstreamLedger.id }).from(schema.gptUpstreamLedger).where(eq(schema.gptUpstreamLedger.idemKey, idemKey))) as unknown[]).length > 0;
}

type OpenResult = { ok: true; cardId: number; initialMicros: number } | { ok: false; unknown: boolean; reason: string };
/**
 * Open one pool card. Fixed idempotency key gpt-open-<date>-<n>, kept on an
 * "opening" row with the amount, so an unclear answer is retried with the same
 * key and amount (never a second card).
 */
async function openPoolCard(ctx: Ctx, c: Creds, why: string): Promise<OpenResult> {
  const db = ctx.db<typeof schema>() as DB;
  const productCode = await setting(ctx, "gpt_auto_card_product_code");
  if (!productCode) return { ok: false, unknown: false, reason: "没有设自动开卡产品码（gpt_auto_card_product_code）" };
  let row = (await poolRows(ctx)).find((p) => p.status === "opening");
  if (!row) {
    const pc = await orbit.productCodes(c);
    if (!pc.r.ok) return { ok: false, unknown: true, reason: `查开卡产品失败：${pc.r.error ?? ""}` };
    const prod = pc.products.find((p) => p.productCode === productCode);
    if (!prod) return { ok: false, unknown: false, reason: `开卡产品 ${productCode} 现在不可用` };
    if (prod.remaining != null && prod.remaining <= 0) return { ok: false, unknown: false, reason: `开卡产品 ${productCode} 没有开卡余量` };
    const initial = Math.max(usdMicros(await settingNum(ctx, "gpt_auto_card_initial_usd")), prod.minInitialMicros);
    const day = bjDate(now()).replace(/-/g, "");
    const n = ((await poolRows(ctx)).filter((p) => (p.openIdemKey ?? "").startsWith(`gpt-open-${day}-`))).length + 1;
    await db.insert(schema.gptCardPool).values({ status: "opening", openIdemKey: `gpt-open-${day}-${n}`, balanceMicros: initial, retiredReason: why, createdAt: now(), updatedAt: now() });
    row = (await poolRows(ctx)).find((p) => p.status === "opening")!;
  }
  const initial = row.balanceMicros ?? usdMicros(await settingNum(ctx, "gpt_auto_card_initial_usd"));
  const x = await orbit.createCard(c, productCode, microsToUsd(initial), row.openIdemKey!);
  const kind = classifyOrbit(x.r);
  if (x.r.ok && x.cardId) {
    await db.update(schema.gptCardPool).set({ status: "active", providerCardId: x.cardId, openOrderNo: x.orderNo, openFeeMicros: x.feeMicros, retiredReason: "", updatedAt: now() }).where(eq(schema.gptCardPool.id, row.id));
    await ledger(ctx, { kind: "card_open", amountMicros: -(x.totalDebitMicros ?? initial + x.feeMicros), feeMicros: x.feeMicros, cardId: x.cardId, upstreamOrderNo: x.orderNo, idemKey: row.openIdemKey!, note: why });
    await audit(ctx, "system", "gpt_auto.card_opened", `card:${x.cardId}`, { orderNo: x.orderNo, initial: microsToUsd(initial), fee: microsToUsd(x.feeMicros), why }, { operatorType: "system" });
    await gptAlert(ctx, "normal", "card_opened", "GPT 卡池开了一张新卡", `首充 $${microsToUsd(initial)}，开卡费 $${microsToUsd(x.feeMicros)}（OrbitCard 返回的数）。原因：${why}`, 1);
    return { ok: true, cardId: x.cardId, initialMicros: initial };
  }
  if (kind === "auth") await pauseLine(ctx, "orbitcard", "auth", `开卡时 OrbitCard 返回 ${x.r.error ?? ""}`);
  if (x.r.ok || kind === "unknown" || kind === "rate" || kind === "auth") {
    // kept as "opening": the next try uses the same key and amount
    return { ok: false, unknown: true, reason: `开卡没有明确结果（${x.r.error ?? "没有卡号"}），稍后用同一个幂等键再查` };
  }
  await db.update(schema.gptCardPool).set({ status: "retired", retiredReason: `开卡失败：${x.r.error ?? ""}`.slice(0, 200), retiredAt: now(), updatedAt: now() }).where(eq(schema.gptCardPool.id, row.id));
  return { ok: false, unknown: false, reason: `开卡失败：${x.r.error ?? ""}` };
}

// ------------------------------------------------------------------ declines

async function hadDeclinedAuth(c: Creds, cardId: number, aroundMs: number): Promise<boolean> {
  const iso = (t: number) => new Date(t).toISOString();
  const x = await orbit.cardTransactions(c, cardId, iso(aroundMs - 30 * MIN), iso(aroundMs + 30 * MIN), "Authorization");
  return x.items.some((t) => /declin|fail|reject|refus/i.test(t.status));
}
async function settledCost(c: Creds, cardId: number, fromMs: number): Promise<number | null> {
  const x = await orbit.cardTransactions(c, cardId, new Date(fromMs - 30 * MIN).toISOString(), new Date(now() + MIN).toISOString(), "Settlement");
  const amounts = x.items.map((t) => t.settleMicros ?? t.authMicros).filter((v): v is number => v != null && v !== 0).map(Math.abs);
  return amounts.length ? amounts.reduce((s, v) => s + v, 0) : null;
}
/** One proven decline on a card: its counters, then the two breakers (card retires at 2; 3 cards in 60 minutes pause all). */
async function recordDecline(ctx: Ctx, cardId: number, orderId: string, source: string): Promise<void> {
  const db = ctx.db<typeof schema>() as DB;
  const ins = await db.insert(schema.gptCardDeclines).values({ providerCardId: cardId, orderId, source, createdAt: now() }).onConflictDoNothing().returning({ id: schema.gptCardDeclines.id });
  if (ins.length === 0) return; // this decline was counted already
  await db.update(schema.gptCardPool).set({ consecutiveDeclines: sql`${schema.gptCardPool.consecutiveDeclines} + 1`, declineCount: sql`${schema.gptCardPool.declineCount} + 1`, updatedAt: now() }).where(eq(schema.gptCardPool.providerCardId, cardId));
  const card = (await db.select().from(schema.gptCardPool).where(eq(schema.gptCardPool.providerCardId, cardId)))[0] as PoolRow | undefined;
  if (card && card.status === "active" && card.consecutiveDeclines >= 2) {
    await db.update(schema.gptCardPool).set({ status: "retiring", retiredReason: "连续被拒 2 次", retireStartedAt: now(), updatedAt: now() }).where(eq(schema.gptCardPool.id, card.id));
  }
  const recent = (await db.select({ c: schema.gptCardDeclines.providerCardId }).from(schema.gptCardDeclines).where(gte(schema.gptCardDeclines.createdAt, now() - 60 * MIN))) as { c: number }[];
  const distinct = new Set(recent.map((r) => r.c));
  if (distinct.size >= 3) await pauseLine(ctx, "orbitcard", "declines", `60 分钟内 ${distinct.size} 张不同的卡被拒（尾号 ${(await lastFours(ctx, [...distinct])).join("、")}）。`);
}
async function lastFours(ctx: Ctx, ids: number[]): Promise<string[]> {
  const pool = await poolRows(ctx);
  return ids.map((id) => pool.find((p) => p.providerCardId === id)?.last4 || "????");
}

// ------------------------------------------------------------------ order rows

async function rowOf(ctx: Ctx, orderId: string): Promise<Row | null> {
  const db = ctx.db<typeof schema>() as DB;
  return ((await db.select().from(schema.gptAutoOrders).where(eq(schema.gptAutoOrders.orderId, orderId)))[0] as Row | undefined) ?? null;
}
async function patchRow(ctx: Ctx, orderId: string, patch: Partial<Row>): Promise<void> {
  const db = ctx.db<typeof schema>() as DB;
  await db.update(schema.gptAutoOrders).set({ ...patch, updatedAt: now() }).where(eq(schema.gptAutoOrders.orderId, orderId));
}
const tried = (r: Row): number[] => { try { return (JSON.parse(r.cardsTried || "[]") as number[]).filter((n) => Number.isFinite(n)); } catch { return []; } };
type Note = {
  fund?: { key: string; amount: string; cardId: number }; account?: string; fail?: { code: string; message: string; at: number };
  /** ZovoCard: the card the order is paid with (OrbitCard's is in the row, cardId), and a mark of the key it was sent with */
  card?: { id: number; last4: string }; key?: string;
};
const noteOf = (r: Row): Note => { try { return JSON.parse(r.note || "{}"); } catch { return {}; } };
/** a@b.com → a***@b.com (2026-10-30: the owner sees which ChatGPT account an order is for, never the full address) */
export function maskEmail(raw: unknown): string {
  const e = String(raw ?? "").trim();
  const at = e.indexOf("@");
  if (at < 1) return "";
  return `${e.slice(0, Math.min(2, at))}***${e.slice(at)}`;
}
async function mergeNote(ctx: Ctx, orderId: string, patch: Partial<Note>): Promise<void> {
  const r = await rowOf(ctx, orderId);
  if (r) await patchRow(ctx, orderId, { note: JSON.stringify({ ...noteOf(r), ...patch }) });
}
/** A new submission identity (new client_order_no + Idempotency-Key): only after rejected / a proven decline / a new session. */
function nextAttempt(r: Row, addTried: number | null): Partial<Row> {
  const t = tried(r);
  if (addTried != null && !t.includes(addTried)) t.push(addTried);
  return { attempt: r.attempt + 1, cardsTried: JSON.stringify(t), idemKey: "", clientOrderNo: "", cardId: null, region: "", regionSet: 0, taskNo: "", submittedAt: null, captchaId: "", note: "{}" };
}

/**
 * Claim the order for one run (executeStep calls this first): two runs (the
 * payment confirmation and the queue task) never both submit. A run that died
 * half-way after the identity was written is treated as unclear by the tick.
 */
export async function gptAutoClaim(ctx: Ctx, step: Step, order: Order, planType: string): Promise<boolean> {
  const db = ctx.db<typeof schema>() as DB;
  await db.insert(schema.gptAutoOrders).values({ orderId: order.id, stepId: step.id, planType, state: "new", createdAt: now(), updatedAt: now() }).onConflictDoNothing();
  const r = await db.update(schema.gptAutoOrders).set({ state: "submitting", stepId: step.id, updatedAt: now() })
    .where(and(eq(schema.gptAutoOrders.orderId, order.id), inArray(schema.gptAutoOrders.state, ["new", "queued", "manual", "failed", "session"]))).run();
  return Number((r as { changes?: number }).changes ?? 0) === 1;
}

const credsOf = (ctx: Ctx, inst: Instance): Creds => {
  const i = instanceInfo(ctx, inst);
  // a hosted shop's calls leave through the 中转 (providers/orbitcard.ts orbitcardPost → gptPlatformFetch)
  return { apiKey: i.apiKey, secret: i.secret, baseUrl: i.baseUrl || gptPlatformDef(inst.type)?.baseUrl || "https://orbitcard.cc" };
};

/** Queue = nothing was sent; the 5-minute task runs it again (first come, first served). */
async function queue(ctx: Ctx, orderId: string, reason: string, keepIdentity: boolean, extra: Partial<Row> = {}): Promise<StepResult> {
  const r = await rowOf(ctx, orderId);
  await patchRow(ctx, orderId, { state: "queued", queueReason: reason, queuedAt: r?.queuedAt ?? now(), ...(keepIdentity ? {} : { idemKey: "", clientOrderNo: "" }), ...extra });
  return { outcome: "queued", reason };
}
async function finish(ctx: Ctx, orderId: string, state: Row["state"], res: StepResult, extra: Partial<Row> = {}): Promise<StepResult> {
  await patchRow(ctx, orderId, { state, queueReason: "", ...extra });
  return res;
}

// ------------------------------------------------------------------ execute (submit)

/** One paid order: the shared gates, then the platform's own part (GPT_ENGINES). Runs again (depth + 1) after a card was declined. */
export async function gptAutoExecute(ctx: Ctx, step: Step, order: Order, inst: Instance, spec: typeof schema.specs.$inferSelect | undefined, depth = 0): Promise<StepResult> {
  const id = order.id;
  const engine = GPT_ENGINES[inst.type];
  if (!engine) return finish(ctx, id, "manual", { outcome: "manual", reason: `没有「${inst.type}」这个代充平台的代码，这一单请人工办理` });
  if (!(await gptAutoEnabled(ctx))) {
    return finish(ctx, id, "manual", { outcome: "manual", reason: "GPT 自动代充总开关没开（后台「GPT 自动代充」），这一单请人工办理" });
  }
  // the patrol breaker (superwatchdog, runtime state in job_state since the foundation) stops every money move
  if (runtimeStateGet(ctx, "superwatchdog_breaker_tripped", "0") === "1") return queue(ctx, id, "熔断中，等复位后自动继续", true);
  // 发货闸门: site breaker level ≥ 2, a local breaker, or an open hold → nothing is paid out; the 5-minute task tries again
  const gate = await deliveryGate(ctx, { kind: "order", id }, { source: "gpt_auto", takeStock: false });
  if (!gate.ok) {
    if (gate.reason === "breaker" || gate.reason === "local_breaker") return queue(ctx, id, `熔断中（${gate.detail}），等复位后自动继续`, true);
    if (gate.reason === "held" || gate.reason === "below_floor") return queue(ctx, id, `订单被扣住（${gate.detail}），放行后自动继续`, true);
    return finish(ctx, id, "manual", { outcome: "manual", reason: `发货闸门没有放行（${gate.reason}：${gate.detail}），这一单请人工办理` });
  }
  // taken down in the 总控台: nothing new goes to it (an order already there still hears its result)
  if (!gptPlatformListed(ctx, inst.type)) return finish(ctx, id, "manual", { outcome: "manual", reason: `${platformName(inst.type)} 已被平台下架，这一单没有提交，请人工办理或在后台换一个代充平台` });
  const pause = await gptPause(ctx, inst.type);
  if (pause) return queue(ctx, id, `暂停中：${pauseLabel(inst.type, pause.reason)}，恢复后自动继续`, true);
  const planType = spec?.upstreamCode ?? "";
  if (!engine.isPlanCode(planType)) return finish(ctx, id, "manual", { outcome: "manual", reason: `商品还没选 ${platformName(inst.type)} 的套餐（后台「GPT 自动代充」第 2 步），这一单请人工办理` });

  // the customer's session: only in memory, from the sealed order fields
  let session: Record<string, unknown> | null = null;
  try {
    const f = await orderFields(order);
    const raw = f.session_json ?? f.session ?? "";
    const v = raw ? JSON.parse(raw) : null;
    session = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { session = null; }
  if (!session) return finish(ctx, id, "manual", { outcome: "manual", reason: "没有可用的 session（格式不对或已清除）" });
  { const u = session.user as Record<string, unknown> | undefined; const acct = maskEmail(u?.email); if (acct && noteOf((await rowOf(ctx, id))!).account !== acct) await mergeNote(ctx, id, { account: acct }); }
  return engine.execute(ctx, { step, order, inst, spec: spec!, planType, session, depth });
}

// ================================================================== OrbitCard (the first platform)

/** Paid orders on this platform's instances that are at the platform now (its own limit of orders in flight). */
async function inflightOn(ctx: Ctx, type: string): Promise<number> {
  const db = ctx.db<typeof schema>() as DB;
  const keys = new Set(((await db.select({ key: schema.apiInstances.key, type: schema.apiInstances.type }).from(schema.apiInstances)) as { key: string; type: string }[]).filter((i) => i.type === type).map((i) => i.key));
  const rows = (await db.select({ stepId: schema.gptAutoOrders.stepId }).from(schema.gptAutoOrders).where(inArray(schema.gptAutoOrders.state, ["submitted", "captcha"]))) as { stepId: string }[];
  if (rows.length === 0) return 0;
  const steps = (await db.select({ id: schema.fulfillmentSteps.id, k: schema.fulfillmentSteps.instanceKey }).from(schema.fulfillmentSteps).where(inArray(schema.fulfillmentSteps.id, rows.map((r) => r.stepId)))) as { id: string; k: string }[];
  const mine = new Map(steps.map((x) => [x.id, keys.has(x.k)] as const));
  // a row whose step can't be found counts against every platform: never more in flight than allowed
  return rows.filter((r) => mine.get(r.stepId) ?? true).length;
}

async function orbitExecute(ctx: Ctx, a: GptRun): Promise<StepResult> {
  const db = ctx.db<typeof schema>() as DB;
  const { step, order, inst, spec, planType, depth } = a;
  let session: Record<string, unknown> | null = a.session;
  const id = order.id;
  const lim = spec ? specLimits(spec) : null;
  if (!lim) return finish(ctx, id, "manual", { outcome: "manual", reason: `套餐 ${planType} 还没填预计扣款和上限（后台「GPT 自动代充」），这一单请人工办理` });
  const c = credsOf(ctx, inst);
  if (!c.apiKey || !c.secret) return finish(ctx, id, "manual", { outcome: "manual", reason: "OrbitCard 钥匙还没填（后台「GPT 自动代充」第 1 步）" });
  let row = (await rowOf(ctx, id))!;

  // max in flight (ours; OrbitCard also refuses a 6th with 59016)
  const maxIn = Math.max(1, Math.floor(await settingNum(ctx, "gpt_max_inflight")));
  if ((await inflightOn(ctx, "orbitcard")) >= maxIn) return queue(ctx, id, `处理中已满 ${maxIn} 单，排队`, true);

  const authStop = async (r: OrbitPostResult, what: string) => {
    await pauseLine(ctx, "orbitcard", "auth", `${what}时 OrbitCard 返回 ${r.error ?? ""}（401 = 签名 / 时间 / IP 白名单 / Nonce；403 = 密钥缺权限）。`);
    return queue(ctx, id, "OrbitCard 认证失败，整条线已暂停", true);
  };
  const readFail = async (r: OrbitPostResult, what: string) => {
    const k = classifyOrbit(r);
    if (k === "auth") return authStop(r, what);
    if (k === "paused") { await pauseLine(ctx, "orbitcard", "orbit_paused", `${what}时 OrbitCard 返回 ${r.error ?? ""}`); return queue(ctx, id, "OrbitCard 暂停接单", true); }
    // nothing was created by a read: try again later
    return queue(ctx, id, `${what}失败（${r.error ?? ""}），稍后再试`, true);
  };

  // 1. plans: enabled=false / 59001 / 59013 pause the line
  const plans = await orbit.subscriptionPlans(c);
  if (!plans.r.ok) return readFail(plans.r, "查询套餐");
  if (plans.enabled === false) { await pauseLine(ctx, "orbitcard", "orbit_paused", "getSubscriptionPlans 返回 enabled=false（OrbitCard 暂停接单或没配上游密钥）。"); return queue(ctx, id, "OrbitCard 暂停接单", true); }
  if (!plans.plans.some((p) => p.type === planType)) return finish(ctx, id, "manual", { outcome: "manual", reason: `OrbitCard 没有给你开放套餐 ${planType}` });

  const resuming = !!row.idemKey && row.cardId != null;
  let cardId: number;
  let region: string | undefined;
  let expected: number;
  if (resuming) {
    // same identity as before (59016 / 429 / pause): same card, same region; nothing re-chosen
    cardId = row.cardId!;
    region = row.regionSet ? row.region : undefined;
    expected = row.expectedMicros;
  } else {
    if (tried(row).length >= Math.max(1, Math.floor(await settingNum(ctx, "gpt_max_cards_per_order")))) {
      return manualRefund(ctx, order, row, `已经用过 ${tried(row).length} 张卡都没成功`);
    }
    // 2. region from measured prices (no prices in the regions answer)
    const rg = await orbit.paymentRegions(c, planType);
    if (!rg.r.ok) return readFail(rg.r, "查询地区");
    const choice = await chooseRegion(ctx, planType, rg.regions, lim);
    if (!choice.ok) return finish(ctx, id, "manual", { outcome: "manual", reason: choice.reason });
    if (choice.skipped.length) await gptAlert(ctx, "normal", `region_skipped_${planType}`, "GPT 自动代充跳过了地区", `${planType}：${choice.skipped.join("；")}`, 24 * 60);
    region = choice.region;
    expected = choice.expectedMicros;

    // 3. merchant balance gate + a card
    const bal = await orbit.accountBalance(c);
    if (!bal.r.ok || bal.availableMicros == null) return readFail(bal.r, "查询商户余额");
    await stateSet(ctx, "gpt_auto_balance", { availableMicros: bal.availableMicros, at: now() });
    const list = await orbit.cardList(c);
    if (!list.r.ok) return readFail(list.r, "查询卡列表");
    await seedPool(ctx, inst);
    await syncPool(ctx, list.cards);
    const listed = new Map(list.cards.map((x) => [x.cardId, x] as const));
    let card = pickCard(await poolRows(ctx), listed, await busyCardIds(ctx, id), tried(row), expected);
    const buffer = usdMicros(await settingNum(ctx, "gpt_fee_buffer_usd"));
    const initial = usdMicros(await settingNum(ctx, "gpt_auto_card_initial_usd"));
    // 2026-10-30: money already on the chosen card counts. The account only pays what the card is short
    // (plus the margin for fees); a new card needs its first top-up (it covers the order when it is at least that).
    const fromAccount = card ? Math.max(0, expected - card.balanceMicros) : Math.max(initial, expected);
    const required = fromAccount + buffer;
    const alertLine = usdMicros(await settingNum(ctx, "gpt_balance_alert_usd"));
    if (bal.availableMicros < alertLine) await gptAlert(ctx, "important", "balance_low", "OrbitCard 商户余额低于提醒线", `可用余额 $${microsToUsd(bal.availableMicros)}，提醒线 $${microsToUsd(alertLine)}。请尽快给商户账户充值。`, 6 * 60);
    if (bal.availableMicros < required) {
      await pauseLine(ctx, "orbitcard", "merchant_balance", `可用余额 $${microsToUsd(bal.availableMicros)}，订单 ${id} 需要 $${microsToUsd(required)}（要从账户出 $${microsToUsd(fromAccount)}（预计扣款 $${microsToUsd(expected)}${card ? `，卡上已有 $${microsToUsd(card.balanceMicros)}` : ""}）+ 余量 $${microsToUsd(buffer)}${card ? "" : "，要开新卡"}）。`);
      return queue(ctx, id, "商户余额不够，等待补款", false);
    }
    if (!card) {
      // 2026-10-30: five orders queued at once opened four $20 cards. A new card only when the pool has fewer
      // working cards than gpt_pool_target (at least 1); otherwise wait for a card to come free.
      const working = (await poolRows(ctx)).filter((p) => p.status === "active" && p.providerCardId != null && listed.get(p.providerCardId)?.status === "ACTIVE").length;
      if (working >= Math.max(1, Math.floor(await settingNum(ctx, "gpt_pool_target")))) return queue(ctx, id, "卡都在用，等空出来再办", false);
      const opened = await openPoolCard(ctx, c, `订单 ${id} 没有空闲的卡`);
      if (!opened.ok) return opened.unknown ? queue(ctx, id, opened.reason, false) : finish(ctx, id, "manual", { outcome: "manual", reason: `卡池没有可用的卡：${opened.reason}` });
      card = { cardId: opened.cardId, balanceMicros: opened.initialMicros };
    }
    cardId = card.cardId;
    // 4. top the card up by the shortfall only (no money parked on cards)
    if (card.balanceMicros < expected) {
      const shortfall = Math.ceil((expected - card.balanceMicros) / 10_000) * 10_000; // whole cents
      row = { ...row, note: JSON.stringify({ account: noteOf((await rowOf(ctx, id))!).account, fund: { key: `gpt-fund-${id}-a${row.attempt}-c${cardId}`, amount: microsToUsd(shortfall), cardId } }) };
    } else row = { ...row, note: JSON.stringify({ account: noteOf((await rowOf(ctx, id))!).account }) };
    // the identity is written before any money moves or the submit: a retry reuses it exactly
    const clientOrderNo = row.attempt === 1 ? id : `${id}-r${row.attempt}`;
    await patchRow(ctx, id, { cardId, region: region ?? "", regionSet: region ? 1 : 0, expectedMicros: expected, clientOrderNo, idemKey: `${step.idempotencyKey}-a${row.attempt}`, note: row.note, planType });
    row = (await rowOf(ctx, id))!;
  }

  // 4b. the top-up (same key and amount on every retry; booked from OrbitCard's answer)
  const fund = noteOf(row).fund;
  if (fund && fund.cardId === cardId && !(await hasLedger(ctx, fund.key))) {
    const rc = await orbit.rechargeCard(c, cardId, fund.amount, fund.key);
    const k = classifyOrbit(rc.r);
    if (rc.r.ok && !/processing|pending/i.test(rc.status)) {
      await ledger(ctx, { kind: "card_fund", amountMicros: -(rc.totalDebitMicros ?? usdMicros(Number(fund.amount)) + rc.feeMicros), feeMicros: rc.feeMicros, cardId, orderId: id, upstreamOrderNo: rc.orderNo, idemKey: fund.key });
      await audit(ctx, "system", "gpt_auto.card_funded", id, { cardId, amount: fund.amount, fee: microsToUsd(rc.feeMicros), orderNo: rc.orderNo }, { operatorType: "system" });
    } else if (rc.r.ok || k === "unknown" || k === "rate") {
      return queue(ctx, id, `划款到卡还在处理（${rc.status || rc.r.error || ""}），稍后用同一个幂等键再查`, true);
    } else if (k === "auth") {
      return authStop(rc.r, "划款到卡");
    } else {
      return finish(ctx, id, "manual", { outcome: "manual", reason: `划款到卡失败：${rc.r.error ?? ""}` });
    }
  }

  // 5. submit once
  await db.update(schema.gptCardPool).set({ lastUsedAt: now(), updatedAt: now() }).where(eq(schema.gptCardPool.providerCardId, cardId));
  const x = await orbit.createSubscription(c, { clientOrderNo: row.clientOrderNo, planType, paymentRegion: region, cardId, sessionJson: session, idem: row.idemKey });
  session = null;
  await audit(ctx, "system", "gpt_auto.submit", id, { cardId, region: region ?? "默认", attempt: row.attempt, result: x.kind, error: x.r.error ?? "" }, { operatorType: "system" });
  switch (x.kind) {
    case "ok":
      if (!x.taskNo) break;
      return finish(ctx, id, "submitted", { outcome: "pending", externalId: x.taskNo, data: { region: region ?? "", attempt: row.attempt } }, { taskNo: x.taskNo, submittedAt: now() });
    case "busy":
      return queue(ctx, id, "OrbitCard 处理中已满 5 单，排队稍后再提", true);
    case "rate":
      // the 中转 said for certain nothing went out (a hosted shop): the same identity goes again later
      return queue(ctx, id, x.r.notSent ? "中转这次没发出去（OrbitCard 没收到），稍后用同一个身份再提" : "OrbitCard 请求太多，稍后再提", true);
    case "auth":
      return authStop(x.r, "提交订单");
    case "paused":
      await pauseLine(ctx, "orbitcard", "orbit_paused", `提交订单时 OrbitCard 返回 ${x.r.error ?? ""}`);
      return queue(ctx, id, "OrbitCard 暂停接单", true);
    case "session": {
      await patchRow(ctx, id, nextAttempt(row, null));
      await sendGptMail(ctx, "gpt_session_invalid", { id, email: order.email, planName: order.specName, agentId: order.agentId });
      return finish(ctx, id, "session", { outcome: "manual", reason: "顾客的 ChatGPT session 已失效，等顾客在订单页重新提交", customerAction: "session" });
    }
    case "card":
      await recordDecline(ctx, cardId, id, "create_59005");
      await patchRow(ctx, id, nextAttempt(row, cardId));
      if (depth < 4) return gptAutoExecute(ctx, step, order, inst, spec, depth + 1);
      break;
    case "rejected":
      // certainly not accepted: a new identity is allowed (new client_order_no + key), next card
      if (await hadDeclinedAuth(c, cardId, now())) await recordDecline(ctx, cardId, id, "create_rejected");
      await patchRow(ctx, id, nextAttempt(row, cardId));
      if (depth < 4) return gptAutoExecute(ctx, step, order, inst, spec, depth + 1);
      break;
    case "plan":
      return finish(ctx, id, "manual", { outcome: "manual", reason: `OrbitCard 不支持套餐 ${planType}（59002）` });
    case "fee":
      return finish(ctx, id, "manual", { outcome: "manual", reason: "OrbitCard 服务费超过 0.15 上限（59015），没有下单" });
    case "unauthorized":
      return finish(ctx, id, "manual", { outcome: "manual", reason: "OrbitCard 说没确认支付授权（59007）" });
    case "refused":
      return finish(ctx, id, "manual", { outcome: "manual", reason: `OrbitCard 拒绝了这次提交：${x.r.error ?? ""}` });
    default:
      break;
  }
  if (x.kind === "card" || x.kind === "rejected") return manualRefund(ctx, order, (await rowOf(ctx, id))!, "换卡次数用完");
  // unclear (timeout, 5xx, 59018 without "rejected", accepted without a task number): stop, never resend
  await upsertAnomaly(ctx, { kind: "gpt_submit_unknown", orderId: id, instanceKey: inst.key, title: `GPT 代充提交结果不明 ${id}`, detail: `卡尾号 ${(await lastFours(ctx, [cardId]))[0]}：${x.r.error ?? "没有任务号"}。已停止，不换卡、不换幂等身份重提。请在订单详情点「查询原单」（按 client_order_no ${row.clientOrderNo} 查）。`, pinned: true, escalated: true });
  await gptAlert(ctx, "urgent", "submit_unknown", `GPT 代充提交结果不明 ${id}`, `${x.r.error ?? "没有任务号"}。上游可能已扣款，系统不会自动重提。请到后台订单详情「查询原单」。`);
  return finish(ctx, id, "unknown", { outcome: "unknown", error: `提交没有明确结果（${x.r.error ?? "没有任务号"}），上游可能已受理`, data: { attempt: row.attempt } }, { submittedAt: now() });
}

async function manualRefund(ctx: Ctx, order: Order, row: Row, why: string): Promise<StepResult> {
  await upsertAnomaly(ctx, { kind: "gpt_refund_todo", orderId: order.id, title: `GPT 代充没办成，待退款 ${order.id}`, detail: `${why}（用过的卡尾号：${(await lastFours(ctx, tried(row))).join("、") || "无"}）。顾客已付款 ¥${order.payableYuan}，请手动办理或退款。`, pinned: true, escalated: true });
  return finish(ctx, order.id, "manual", { outcome: "manual", reason: `${why}，转人工：请手动办理或退款` });
}

// ------------------------------------------------------------------ query (result)

/** What the customer reads when it is done, whichever platform did it. */
const GPT_DELIVERED = "已为你的 ChatGPT 账号开通会员。请在所有设备上退出 ChatGPT 再重新登录，新的会员状态才会生效。";

/** Ask the order's platform about it (GPT_ENGINES). Never creates anything; asked also after the platform was taken down. */
export async function gptAutoQuery(ctx: Ctx, step: Step, order: Order, inst: Instance, spec: typeof schema.specs.$inferSelect | undefined): Promise<StepResult | null> {
  const engine = GPT_ENGINES[inst.type];
  return engine ? engine.query(ctx, step, order, inst, spec) : null;
}

/** Ask about the order: by task number, or by client_order_no when the submit had no clear answer. Never creates anything. */
async function orbitQuery(ctx: Ctx, step: Step, order: Order, inst: Instance, spec: typeof schema.specs.$inferSelect | undefined): Promise<StepResult | null> {
  const db = ctx.db<typeof schema>() as DB;
  const row = await rowOf(ctx, order.id);
  const ref = step.externalId || row?.taskNo || "";
  const byClient = !ref && row?.clientOrderNo ? row.clientOrderNo : "";
  if (!ref && !byClient) return null;
  const c = credsOf(ctx, inst);
  if (!c.apiKey || !c.secret) return null;
  const x = await orbit.getSubscription(c, ref ? { taskNo: ref } : { clientOrderNo: byClient });
  if (!x.r.ok) {
    if (x.kind === "auth") await pauseLine(ctx, "orbitcard", "auth", `查单时 OrbitCard 返回 ${x.r.error ?? ""}`);
    return step.status === "结果未知" ? { outcome: "unknown", error: `查询失败：${x.r.error ?? ""}` } : { outcome: "pending", externalId: ref || byClient, note: `查询失败：${x.r.error ?? ""}` };
  }
  const taskNo = x.taskNo || ref;
  if (row && taskNo && row.taskNo !== taskNo) await patchRow(ctx, order.id, { taskNo });
  const cardId = row?.cardId ?? null;
  const submittedAt = row?.submittedAt ?? order.paidAt ?? now();
  const planType = row?.planType || spec?.upstreamCode || "";
  if (x.succeeded === true) {
    if (row) {
      const settled = cardId != null ? await settledCost(c, cardId, submittedAt) : null;
      await db.insert(schema.gptRegionResults).values({ orderId: order.id, attempt: row.attempt, planType, region: row.regionSet ? row.region : "", outcome: "succeeded", paymentAmountMicros: x.paymentAmountMicros, paymentCurrency: x.paymentCurrency, settledMicros: settled, cardId, createdAt: now() }).onConflictDoNothing();
      if (cardId != null) {
        await db.update(schema.gptCardPool).set({ successCount: sql`${schema.gptCardPool.successCount} + 1`, consecutiveDeclines: 0, updatedAt: now() }).where(eq(schema.gptCardPool.providerCardId, cardId));
        // 2026-10-29: a card succeeds at most N times; then it leaves the pool and the hourly
        // card check deletes it (the balance comes back to the account)
        const maxOk = Math.floor(await settingNum(ctx, "gpt_card_max_success"));
        if (maxOk > 0) await db.update(schema.gptCardPool).set({ status: "retiring", retiredReason: `成功满 ${maxOk} 次`, retireStartedAt: now(), updatedAt: now() })
          .where(and(eq(schema.gptCardPool.providerCardId, cardId), eq(schema.gptCardPool.status, "active"), gte(schema.gptCardPool.successCount, maxOk)));
        if (settled != null) await ledger(ctx, { kind: "subscription_settle", amountMicros: -settled, cardId, orderId: order.id, idemKey: `gpt-settle-${order.id}-a${row.attempt}`, note: `卡上清算（${x.paymentCurrency} ${x.paymentAmountMicros != null ? microsToUsd(x.paymentAmountMicros) : "?"}）` });
      }
      if (x.feeStatus === "settled" && x.serviceFeeMicros > 0) await ledger(ctx, { kind: "service_fee", amountMicros: -x.serviceFeeMicros, orderId: order.id, upstreamOrderNo: taskNo, idemKey: `auto-pay-success-fee:${taskNo}`, note: "OrbitCard 服务费" });
      await patchRow(ctx, order.id, { state: "success", result: "succeeded", subscriptionCancelled: x.subscriptionCancelled, feeStatus: x.feeStatus, captchaId: "" });
    }
    if (x.subscriptionCancelled !== "true") {
      const what = x.subscriptionCancelled === "false" ? "没有取消自动续费" : "不确定有没有取消自动续费";
      await upsertAnomaly(ctx, { kind: "gpt_renewal_check", orderId: order.id, title: `GPT 代充成功但${what} ${order.id}`, detail: `OrbitCard 返回 subscriptionCancelled=${x.subscriptionCancelled}。OrbitCard 之后不再监控续费，下个月可能再扣卡。请核对这张卡和顾客账号。`, pinned: true, escalated: false });
      await gptAlert(ctx, "important", `renewal_${order.id}`, `GPT 代充成功但${what}`, `订单 ${order.id}（${order.specName}）。请到后台待办核对。`);
    }
    return {
      outcome: "success", externalId: taskNo, data: { status: x.status },
      credential: GPT_DELIVERED,
    };
  }
  if (x.succeeded === false) {
    const declined = cardId != null && (await hadDeclinedAuth(c, cardId, submittedAt));
    if (row) await db.insert(schema.gptRegionResults).values({ orderId: order.id, attempt: row.attempt, planType, region: row.regionSet ? row.region : "", outcome: declined ? "declined" : "failed", paymentAmountMicros: x.paymentAmountMicros, paymentCurrency: x.paymentCurrency, cardId, createdAt: now() }).onConflictDoNothing();
    if (declined && row && cardId != null) {
      // the card was declined (an authorization refused in our window): count it, new identity, next card
      await recordDecline(ctx, cardId, order.id, "subscription_failed");
      const fresh = (await rowOf(ctx, order.id))!;
      const max = Math.max(1, Math.floor(await settingNum(ctx, "gpt_max_cards_per_order")));
      if (tried(fresh).length + 1 >= max) { await patchRow(ctx, order.id, nextAttempt(fresh, cardId)); return manualRefund(ctx, order, (await rowOf(ctx, order.id))!, `换了 ${tried(fresh).length + 1} 张卡都被拒`); }
      await patchRow(ctx, order.id, { ...nextAttempt(fresh, cardId), state: "queued", queueReason: "卡被拒，换卡重提", queuedAt: now() });
      return { outcome: "queued", reason: "卡被拒，换一张卡重新提交" };
    }
    // the order itself failed (account, plan, region …): the card is not blamed
    if (row) {
      await patchRow(ctx, order.id, { state: "failed", result: "failed", captchaId: "" });
      await mergeNote(ctx, order.id, { fail: { code: x.failureCode, message: x.failureMessage, at: now() }, ...(maskEmail(x.targetEmail) ? { account: maskEmail(x.targetEmail) } : {}) });
    }
    const why = [x.failureCode, x.failureMessage].filter(Boolean).join(" ");
    return { outcome: "failed", error: `上游拒绝：${why || x.status || "failed"}（不是卡被拒）`, data: { status: x.status } };
  }
  if (x.stage === "awaiting_captcha" && x.captcha && x.captcha.status === "pending") {
    // only the round id is kept (to tell a new round); the link is fetched again when someone opens it
    const isNew = !!row && row.captchaId !== x.captcha.id;
    if (row && isNew) {
      await patchRow(ctx, order.id, { state: "captcha", captchaId: x.captcha.id });
      if (step.status === "待人工") await sendGptMail(ctx, "gpt_captcha_required", { id: order.id, email: order.email, planName: order.specName, agentId: order.agentId });
    }
    return { outcome: "manual", reason: "需要完成人机验证", customerAction: "captcha", data: { captchaId: x.captcha.id } };
  }
  if (row && row.state === "captcha") await patchRow(ctx, order.id, { state: "submitted", captchaId: "" });
  // an unclear submit that OrbitCard did accept: it is in flight now
  if (row && row.state === "unknown" && x.taskNo) await patchRow(ctx, order.id, { state: "submitted", taskNo: x.taskNo, submittedAt: row.submittedAt ?? now() });
  if (step.status === "结果未知" && !x.taskNo) return { outcome: "unknown", error: "上游还没有这一单的记录" };
  return { outcome: "pending", externalId: taskNo, data: { status: x.status } };
}

type Captcha = { ok: boolean; reason: string; url: string; captchaId: string; expiresAt: string };
const noCaptcha = (reason: string): Captcha => ({ ok: false, reason, url: "", captchaId: "", expiresAt: "" });
/** The current captcha link, straight from the order's platform, only for this response (never stored, logged or cached). */
async function liveCaptcha(ctx: Ctx, orderId: string): Promise<Captcha> {
  const row = await rowOf(ctx, orderId);
  if (!row || !row.taskNo) return noCaptcha("not_waiting: 这一单现在不需要验证");
  const db = ctx.db<typeof schema>() as DB;
  const step = (await db.select().from(schema.fulfillmentSteps).where(eq(schema.fulfillmentSteps.id, row.stepId)))[0] as Step | undefined;
  const inst = step ? ((await db.select().from(schema.apiInstances).where(eq(schema.apiInstances.key, step.instanceKey)))[0] as Instance | undefined) : undefined;
  const engine = inst ? GPT_ENGINES[inst.type] : undefined;
  if (!inst || !engine) return noCaptcha("not_waiting: 这一单现在不需要验证");
  return engine.captcha(ctx, row, inst);
}
async function orbitCaptcha(ctx: Ctx, row: Row, inst: Instance): Promise<Captcha> {
  const none = noCaptcha;
  const x = await orbit.getSubscription(credsOf(ctx, inst), { taskNo: row.taskNo });
  if (!x.r.ok) return none("query_failed: 查询失败，请稍后再试");
  if (x.stage !== "awaiting_captcha" || !x.captcha || x.captcha.status !== "pending") return none("not_waiting: 这一单现在不需要验证，系统会继续办理");
  if (!x.captcha.url || !/^https:\/\//.test(x.captcha.url)) return none("no_link: 验证入口还没准备好，请稍后再试");
  return { ok: true, reason: "ok", url: x.captcha.url, captchaId: x.captcha.id, expiresAt: x.captcha.expiresAt };
}

/** What the customer's order page shows for a GPT order: "" | queued | captcha | session. */
export async function gptCustomerActions(ctx: Ctx, orderIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (orderIds.length === 0) return out;
  const db = ctx.db<typeof schema>() as DB;
  const rows = (await db.select().from(schema.gptAutoOrders).where(inArray(schema.gptAutoOrders.orderId, orderIds))) as Row[];
  for (const r of rows) {
    if (r.state === "queued") out.set(r.orderId, "queued");
    else if (r.state === "captcha") out.set(r.orderId, "captcha");
    else if (r.state === "session") out.set(r.orderId, "session");
  }
  return out;
}

// ------------------------------------------------------------------ tick: resume + queue (every 5 minutes)

/** The platform (instance type) each order row goes to, by its step's instance. */
async function rowTypes(ctx: Ctx, rows: Row[]): Promise<Map<string, string>> {
  const db = ctx.db<typeof schema>() as DB;
  if (rows.length === 0) return new Map();
  const steps = (await db.select({ id: schema.fulfillmentSteps.id, k: schema.fulfillmentSteps.instanceKey }).from(schema.fulfillmentSteps).where(inArray(schema.fulfillmentSteps.id, rows.map((r) => r.stepId)))) as { id: string; k: string }[];
  const types = new Map(((await db.select({ key: schema.apiInstances.key, type: schema.apiInstances.type }).from(schema.apiInstances)) as { key: string; type: string }[]).map((i) => [i.key, i.type] as const));
  const byStep = new Map(steps.map((x) => [x.id, types.get(x.k) ?? ""] as const));
  return new Map(rows.map((r) => [r.orderId, byStep.get(r.stepId) ?? ""] as const));
}
async function runQueued(ctx: Ctx): Promise<number> {
  const db = ctx.db<typeof schema>() as DB;
  const rows = (await db.select().from(schema.gptAutoOrders).where(eq(schema.gptAutoOrders.state, "queued")).orderBy(asc(schema.gptAutoOrders.queuedAt), asc(schema.gptAutoOrders.createdAt))) as Row[];
  const typeOf = await rowTypes(ctx, rows);
  // each platform keeps its own queue in order: once its line is paused or full, its later orders wait; another platform's go on
  const stopped = new Set<string>();
  let ran = 0;
  for (const r of rows) {
    const type = typeOf.get(r.orderId) ?? "";
    if (stopped.has(type)) continue;
    if (await gptPause(ctx, type)) { stopped.add(type); continue; }
    const order = (await db.select().from(schema.orders).where(eq(schema.orders.id, r.orderId)))[0] as Order | undefined;
    if (!order || order.status !== "已支付") { await patchRow(ctx, r.orderId, { state: "manual", queueReason: "订单已不是已支付" }); continue; }
    const res = await executeStep(ctx, r.stepId);
    await refreshTaskAndOrder(ctx, r.orderId);
    ran++;
    const after = await rowOf(ctx, r.orderId);
    if (after?.state === "queued" && /熔断/.test(after.queueReason)) break; // the whole site is stopped
    if (after?.state === "queued" && /已满|暂停|余额|卡都在用|连不上/.test(after.queueReason)) stopped.add(type); // this line is full, stopped or can't be reached: keep its order
    void res;
  }
  return ran;
}
/** The instance a platform runs on in this shop: the one the GPT page keeps (gpt-<platform>), else (aiqq.io's older setup) the first live, enabled one. */
export async function gptPlatformInstance(ctx: Ctx, type: string): Promise<Instance | null> {
  const db = ctx.db<typeof schema>() as DB;
  const rows = ((await db.select().from(schema.apiInstances).where(eq(schema.apiInstances.type, type))) as Instance[]).filter((i) => i.enabled === 1 && i.mode === "live");
  return rows.find((i) => i.key === gptInstanceKey(type)) ?? rows[0] ?? null;
}
async function platformInstances(ctx: Ctx): Promise<{ type: string; inst: Instance }[]> {
  const out: { type: string; inst: Instance }[] = [];
  for (const type of Object.keys(GPT_ENGINES)) { const inst = await gptPlatformInstance(ctx, type); if (inst) out.push({ type, inst }); }
  return out;
}
export async function gptAutoTick(ctx: Ctx): Promise<{ resumed: boolean; ran: number; summary: string }> {
  if (!(await gptAutoEnabled(ctx))) return { resumed: false, ran: 0, summary: "总开关没开" };
  const db = ctx.db<typeof schema>() as DB;
  // a run that died half-way: identity written → it may have been sent (unclear); else nothing went out
  for (const r of (await db.select().from(schema.gptAutoOrders).where(eq(schema.gptAutoOrders.state, "submitting"))) as Row[]) {
    if (now() - r.updatedAt < 10 * MIN) continue;
    if (r.idemKey) {
      await patchRow(ctx, r.orderId, { state: "unknown" });
      await db.update(schema.fulfillmentSteps).set({ status: "结果未知", lastError: "提交中途中断，上游可能已受理；请查询原单" }).where(eq(schema.fulfillmentSteps.id, r.stepId));
      await upsertAnomaly(ctx, { kind: "gpt_submit_unknown", orderId: r.orderId, title: `GPT 代充提交结果不明 ${r.orderId}`, detail: "提交中途中断，上游可能已受理。系统不会重提，请查询原单。", pinned: true, escalated: true });
      await refreshTaskAndOrder(ctx, r.orderId);
    } else await patchRow(ctx, r.orderId, { state: "queued", queueReason: "上次没跑完，重新排队", queuedAt: r.queuedAt ?? now() });
  }
  let resumed = false;
  const still: string[] = [];
  for (const { type, inst } of await platformInstances(ctx)) {
    const engine = GPT_ENGINES[type]!;
    const p = await gptPause(ctx, type);
    // auth and declines need a person: 「恢复」 on the admin page; the platform lifts what is over by itself
    if (p && engine.resume && (await engine.resume(ctx, inst, p))) resumed = true;
    if (!(await gptPause(ctx, type))) await engine.watch?.(ctx, inst);
    else still.push(platformName(type));
  }
  const ran = await runQueued(ctx);
  return { resumed, ran, summary: `${resumed ? "已恢复；" : ""}处理排队 ${ran} 单${still.length ? `（${still.join("、")} 仍在暂停）` : ""}` };
}
/** OrbitCard, every 5 minutes while paused: money back on the account, or OrbitCard taking orders again, lifts the pause. */
async function orbitResume(ctx: Ctx, inst: Instance, p: Pause): Promise<boolean> {
  const db = ctx.db<typeof schema>() as DB;
  const c = credsOf(ctx, inst);
  if (p.reason === "merchant_balance") {
    const bal = await orbit.accountBalance(c);
    if (!bal.r.ok || bal.availableMicros == null) return false;
    await stateSet(ctx, "gpt_auto_balance", { availableMicros: bal.availableMicros, at: now() });
    const queued = (await db.select().from(schema.gptAutoOrders).where(eq(schema.gptAutoOrders.state, "queued")).orderBy(asc(schema.gptAutoOrders.queuedAt))) as Row[];
    const types = await rowTypes(ctx, queued);
    const first = queued.find((r) => types.get(r.orderId) === "orbitcard");
    const buffer = usdMicros(await settingNum(ctx, "gpt_fee_buffer_usd"));
    const spec = first ? await specOfOrder(ctx, first.orderId) : undefined;
    const expectNext = first ? (first.expectedMicros || (spec ? specLimits(spec)?.expectMicros ?? 0 : 0)) : 0;
    // 2026-10-30: the richest working card counts, as in the gate (the run itself checks again)
    const bestCard = Math.max(0, ...(await poolRows(ctx)).filter((x) => x.status === "active").map((x) => x.balanceMicros ?? 0));
    const need = Math.max(0, expectNext - bestCard) + buffer;
    return bal.availableMicros >= need && resumeLine(ctx, "orbitcard", "system", `可用余额 $${microsToUsd(bal.availableMicros)} 够了，排队的单按先来先办继续，GPT 规格恢复售卖。`);
  }
  if (p.reason === "orbit_paused") {
    const pl = await orbit.subscriptionPlans(c);
    return pl.r.ok && pl.enabled === true && resumeLine(ctx, "orbitcard", "system", "OrbitCard 已恢复接单。");
  }
  return false;
}
/** OrbitCard, every 5 minutes when not paused: the merchant balance below the reminder line. */
async function orbitWatch(ctx: Ctx, _inst: Instance): Promise<void> {
  const bal = await stateGet<{ availableMicros: number; at: number }>(ctx, "gpt_auto_balance");
  const alertLine = usdMicros(await settingNum(ctx, "gpt_balance_alert_usd"));
  if (bal && bal.availableMicros < alertLine) await gptAlert(ctx, "important", "balance_low", "OrbitCard 商户余额低于提醒线", `可用余额 $${microsToUsd(bal.availableMicros)}，提醒线 $${microsToUsd(alertLine)}。`, 6 * 60);
}
async function specOfOrder(ctx: Ctx, orderId: string) {
  const db = ctx.db<typeof schema>() as DB;
  const o = (await db.select().from(schema.orders).where(eq(schema.orders.id, orderId)))[0] as Order | undefined;
  return o ? ((await db.select().from(schema.specs).where(eq(schema.specs.id, o.specId)))[0] as typeof schema.specs.$inferSelect | undefined) : undefined;
}

// ------------------------------------------------------------------ card health (hourly)

function expiresWithin(expiresOn: string, ms: number): boolean {
  const s = expiresOn.trim();
  if (!s) return false;
  let end: number | null = null;
  const mmyy = /^(\d{1,2})\s*\/\s*(\d{2,4})$/.exec(s);
  if (mmyy) {
    const y = Number(mmyy[2]!.length === 2 ? `20${mmyy[2]}` : mmyy[2]);
    end = Date.UTC(y, Number(mmyy[1]), 1); // first day of the next month
  } else if (/^\d{4}-\d{2}$/.test(s)) {
    const [y, m] = s.split("-").map(Number);
    end = Date.UTC(y!, m!, 1);
  } else {
    const t = Date.parse(s);
    end = Number.isFinite(t) ? t : null;
  }
  return end != null && end - now() < ms;
}
/** Hourly: each connected platform that looks after something of its own (OrbitCard: its card pool). */
export async function gptCardHealth(ctx: Ctx): Promise<{ retired: number; opened: number; summary: string }> {
  if (!(await gptAutoEnabled(ctx))) return { retired: 0, opened: 0, summary: "总开关没开" };
  const runs = (await platformInstances(ctx)).filter((x) => GPT_ENGINES[x.type]!.hourly);
  if (runs.length === 0) return { retired: 0, opened: 0, summary: "没有要检查的代充平台" };
  let retired = 0, opened = 0;
  const parts: string[] = [];
  for (const { type, inst } of runs) {
    const r = await GPT_ENGINES[type]!.hourly!(ctx, inst);
    retired += r.retired; opened += r.opened;
    parts.push(runs.length > 1 ? `${platformName(type)}：${r.summary}` : r.summary);
  }
  return { retired, opened, summary: parts.join("；") };
}
async function orbitCardHealth(ctx: Ctx, inst: Instance): Promise<{ retired: number; opened: number; summary: string }> {
  const c = credsOf(ctx, inst);
  const db = ctx.db<typeof schema>() as DB;
  await seedPool(ctx, inst);
  const list = await orbit.cardList(c);
  if (!list.r.ok) {
    if (classifyOrbit(list.r) === "auth") await pauseLine(ctx, "orbitcard", "auth", `卡池检查时 OrbitCard 返回 ${list.r.error ?? ""}`);
    return { retired: 0, opened: 0, summary: `卡列表查询失败：${list.r.error ?? ""}` };
  }
  await syncPool(ctx, list.cards);
  const listed = new Map(list.cards.map((x) => [x.cardId, x] as const));
  const busy = await busyCardIds(ctx, "");
  let retired = 0;
  for (const p of await poolRows(ctx)) {
    if (p.providerCardId == null || (p.status !== "active" && p.status !== "retiring")) continue;
    const l = listed.get(p.providerCardId);
    if (!l) { await db.update(schema.gptCardPool).set({ status: "retired", retiredReason: p.retiredReason || "OrbitCard 里已经没有这张卡", retiredAt: now(), updatedAt: now() }).where(eq(schema.gptCardPool.id, p.id)); retired++; continue; }
    let reason = p.status === "retiring" ? p.retiredReason || "被判坏卡" : "";
    if (!reason && l.status !== "ACTIVE") reason = `卡状态 ${l.status}`;
    if (!reason && expiresWithin(l.expiresOn || p.expiresOn, 30 * 24 * HOUR)) reason = "30 天内过期";
    if (!reason) continue;
    if (p.status === "active") await db.update(schema.gptCardPool).set({ status: "retiring", retiredReason: reason, retireStartedAt: now(), updatedAt: now() }).where(eq(schema.gptCardPool.id, p.id));
    if (busy.has(p.providerCardId)) continue; // an order on it is still open: next round
    const started = p.retireStartedAt ?? now();
    if (l.status === "CANCELLED") {
      // frozen: unfreeze first, then delete
      const f = await orbit.freezeCard(c, p.providerCardId, "ACTIVE", `gpt-unfreeze-${p.providerCardId}`);
      if (!f.r.ok) { await stuckAlert(ctx, p, started, `解冻失败：${f.r.error ?? ""}`); continue; }
    } else if (l.status !== "ACTIVE") {
      await stuckAlert(ctx, p, started, `卡状态 ${l.status}，不能删`);
      continue;
    }
    const d = await orbit.deleteCard(c, p.providerCardId, `gpt-retire-${p.providerCardId}`);
    if (d.r.ok) {
      await db.update(schema.gptCardPool).set({ status: "retired", refundedMicros: d.refundedMicros, retiredAt: now(), retiredReason: reason, updatedAt: now() }).where(eq(schema.gptCardPool.id, p.id));
      await ledger(ctx, { kind: "card_delete_refund", amountMicros: d.refundedMicros, cardId: p.providerCardId, idemKey: `gpt-retire-${p.providerCardId}`, note: reason });
      await audit(ctx, "system", "gpt_auto.card_retired", `card:${p.providerCardId}`, { reason, refunded: microsToUsd(d.refundedMicros) }, { operatorType: "system" });
      await gptAlert(ctx, "normal", "card_retired", `GPT 卡池退了一张卡（尾号 ${p.last4 || "????"}）`, `原因：${reason}。删卡退回 $${microsToUsd(d.refundedMicros)}。`, 1);
      retired++;
    } else {
      // open authorizations or a pending fund order: try again next hour
      await stuckAlert(ctx, p, started, `删卡被拒：${d.r.error ?? ""}`);
    }
  }
  // top the pool up to gpt_pool_target good cards (not while paused, not without money)
  let opened = 0;
  const target = Math.floor(await settingNum(ctx, "gpt_pool_target"));
  const opening = (await poolRows(ctx)).some((p) => p.status === "opening");
  let good = (await poolRows(ctx)).filter((p) => p.status === "active" && p.providerCardId != null && listed.get(p.providerCardId)?.status === "ACTIVE").length;
  if ((good < target || opening) && !(await gptPause(ctx, "orbitcard"))) {
    const bal = await orbit.accountBalance(c);
    const need = usdMicros(await settingNum(ctx, "gpt_auto_card_initial_usd")) + usdMicros(await settingNum(ctx, "gpt_fee_buffer_usd"));
    if (bal.r.ok && bal.availableMicros != null) await stateSet(ctx, "gpt_auto_balance", { availableMicros: bal.availableMicros, at: now() });
    for (let i = 0; i < 5 && (good < target || (await poolRows(ctx)).some((p) => p.status === "opening")); i++) {
      if (!bal.r.ok || bal.availableMicros == null || bal.availableMicros < need * (opened + 1)) break;
      const o = await openPoolCard(ctx, c, `卡池好卡 ${good} 张，少于 ${target} 张`);
      if (!o.ok) break;
      opened++; good++;
    }
  }
  return { retired, opened, summary: `退卡 ${retired} 张，开卡 ${opened} 张，好卡 ${good} 张` };
}
async function stuckAlert(ctx: Ctx, p: PoolRow, started: number, why: string): Promise<void> {
  const db = ctx.db<typeof schema>() as DB;
  if (!p.retireStartedAt) await db.update(schema.gptCardPool).set({ retireStartedAt: started, updatedAt: now() }).where(eq(schema.gptCardPool.id, p.id));
  if (now() - started >= 24 * HOUR) await gptAlert(ctx, "important", `card_stuck_${p.providerCardId}`, `GPT 卡尾号 ${p.last4 || "????"} 24 小时还删不掉`, `${why}。请到 OrbitCard 后台看这张卡有没有没关闭的授权或处理中的资金单。`, 24 * 60);
}

// ------------------------------------------------------------------ reconciliation + 09:00 summary (daily)

export async function gptReconcile(ctx: Ctx, force = false): Promise<{ ran: boolean; ok: boolean; notes: string[] }> {
  if (!(await gptAutoEnabled(ctx))) return { ran: false, ok: true, notes: ["总开关没开"] };
  const today = bjDate(now());
  const hourBj = new Date(now() + 8 * HOUR).getUTCHours();
  const last = await stateGet<{ date: string }>(ctx, "gpt_auto_daily");
  if (!force && (hourBj < 9 || last?.date === today)) return { ran: false, ok: true, notes: [] };
  const inst = await gptPlatformInstance(ctx, "orbitcard");
  if (!inst) return { ran: false, ok: true, notes: ["没有启用的 OrbitCard 实例"] };
  const c = credsOf(ctx, inst);
  const db = ctx.db<typeof schema>() as DB;
  const notes: string[] = [];
  let ok = true;
  // 1. our money moves vs OrbitCard's card flows (by order number)
  const since = now() - 3 * 24 * HOUR;
  const rows = (await db.select().from(schema.gptUpstreamLedger).where(gte(schema.gptUpstreamLedger.createdAt, since))) as (typeof schema.gptUpstreamLedger.$inferSelect)[];
  const cards = new Set(rows.filter((r) => r.cardId != null && (r.kind === "card_fund" || r.kind === "card_open")).map((r) => r.cardId!));
  for (const cardId of cards) {
    const fl = await orbit.cardFlow(c, cardId, "recharge");
    if (!fl.r.ok) { notes.push(`卡 ${cardId} 流水查不到：${fl.r.error ?? ""}`); ok = false; continue; }
    const theirs = new Map(fl.items.map((f) => [f.orderNo, f] as const));
    for (const r of rows.filter((x) => x.cardId === cardId && x.kind === "card_fund" && x.upstreamOrderNo)) {
      const f = theirs.get(r.upstreamOrderNo);
      if (!f) { notes.push(`划款单 ${r.upstreamOrderNo}（订单 ${r.orderId}）在 OrbitCard 卡流水里找不到`); ok = false; }
      else if (Math.abs(f.amountMicros + f.feeMicros + r.amountMicros) > 10_000 && Math.abs(f.amountMicros + r.amountMicros) > 10_000) { notes.push(`划款单 ${r.upstreamOrderNo} 金额对不上：我们记 $${microsToUsd(-r.amountMicros)}，OrbitCard $${microsToUsd(f.amountMicros)} + 费 $${microsToUsd(f.feeMicros)}`); ok = false; }
    }
  }
  // 2. successes without a settlement yet: fill the real cost in
  const open = (await db.select().from(schema.gptRegionResults).where(and(eq(schema.gptRegionResults.outcome, "succeeded"), gte(schema.gptRegionResults.createdAt, since)))) as (typeof schema.gptRegionResults.$inferSelect)[];
  for (const r of open.filter((x) => x.settledMicros == null && x.cardId != null)) {
    const s = await settledCost(c, r.cardId!, r.createdAt);
    if (s != null) {
      await db.update(schema.gptRegionResults).set({ settledMicros: s }).where(eq(schema.gptRegionResults.id, r.id));
      await ledger(ctx, { kind: "subscription_settle", amountMicros: -s, cardId: r.cardId, orderId: r.orderId, idemKey: `gpt-settle-${r.orderId}-a${r.attempt}`, note: "对账时补记的卡上清算" });
    }
  }
  // 3. account balance change vs our book
  const bal = await orbit.accountBalance(c);
  const prev = await stateGet<{ totalMicros: number; at: number }>(ctx, "gpt_auto_recon_balance");
  if (bal.r.ok && bal.totalMicros != null) {
    if (prev) {
      const booked = ((await db.select({ s: sql<number>`coalesce(sum(amount_micros), 0)` }).from(schema.gptUpstreamLedger).where(and(gte(schema.gptUpstreamLedger.createdAt, prev.at), inArray(schema.gptUpstreamLedger.kind, ["card_open", "card_fund", "card_delete_refund", "service_fee"]))))[0] as { s: number }).s;
      const delta = bal.totalMicros - prev.totalMicros;
      if (Math.abs(delta - Number(booked)) > 50_000) notes.push(`账户总额变化 $${microsToUsd(delta)}，我们记的动钱合计 $${microsToUsd(Number(booked))}（差额可能是你充值或 OrbitCard 其它扣费）`);
    }
    await stateSet(ctx, "gpt_auto_recon_balance", { totalMicros: bal.totalMicros, at: now() });
    await stateSet(ctx, "gpt_auto_balance", { availableMicros: bal.availableMicros ?? 0, at: now() });
  }
  await stateSet(ctx, "gpt_auto_recon", { at: now(), ok, notes });
  await stateSet(ctx, "gpt_auto_daily", { date: today });
  if (!ok) await gptAlert(ctx, "important", "recon_mismatch", "GPT 自动代充对账对不上", notes.join("\n"));
  // 4. the 09:00 summary
  const specIds = await gptAutoSpecIds(ctx);
  const ystart = bjDayStart(now()) - 24 * HOUR;
  const results = (await db.select().from(schema.gptRegionResults).where(gte(schema.gptRegionResults.createdAt, ystart))) as (typeof schema.gptRegionResults.$inferSelect)[];
  const okN = results.filter((r) => r.outcome === "succeeded").length;
  const byRegion = new Map<string, number[]>();
  for (const r of results.filter((x) => x.outcome === "succeeded")) { const v = costOf(r); if (v != null) byRegion.set(`${r.planType} ${r.region || "默认"}`, [...(byRegion.get(`${r.planType} ${r.region || "默认"}`) ?? []), v]); }
  const prices = [...byRegion.entries()].map(([k, v]) => `${k}：中位 $${microsToUsd(median(v)!)}（${v.length} 单）`).join("\n") || "没有成交";
  await gptAlert(ctx, "normal", `daily_${today}`, "GPT 自动代充每日总结", [
    `商户可用余额：${bal.availableMicros != null ? `$${microsToUsd(bal.availableMicros)}` : "查不到"}`,
    `昨天以来结果：${results.length} 单，成功 ${okN} 单${results.length ? `（${Math.round((okN / results.length) * 100)}%）` : ""}；今天已付款 ${await paidToday(ctx, specIds)} 单`,
    `各地区实测价格：\n${prices}`,
    `对账：${ok ? "对得上" : "有对不上的，见上一条提醒"}${notes.length && ok ? `（${notes.join("；")}）` : ""}`,
  ].join("\n"), 1);
  return { ran: true, ok, notes };
}

// ------------------------------------------------------------------ actions

const poolOut = z.object({ id: z.number(), last4: z.string(), status: z.string(), balanceUsd: z.string(), consecutiveDeclines: z.number(), declineCount: z.number(), successCount: z.number(), lastUsedAt: z.number().nullable(), retiredReason: z.string(), openFeeUsd: z.string(), refundedUsd: z.string() });
const regionOut = z.object({ planType: z.string(), region: z.string(), inAllowlist: z.boolean(), medianUsd: z.string(), successPct: z.number().nullable(), recent: z.number() });
const orderRowOut = z.object({ orderId: z.string(), specName: z.string(), state: z.string(), queueReason: z.string(), attempt: z.number(), region: z.string(), cardLast4: z.string(), since: z.number(), account: z.string().default(""), upstreamReason: z.string().default(""), lastError: z.string().default(""), hasSession: z.boolean().default(false) });
const platformOut = z.object({
  key: z.string(), name: z.string(), tags: z.array(z.string()), unproven: z.string(), desc: z.string(), kind: z.string(), keyLabel: z.string(), secretLabel: z.string(), howTo: z.array(z.string()), site: z.string(), signup: z.string(), inviteCode: z.string(),
  listed: z.boolean(), isDefault: z.boolean(),
  connected: z.object({ instanceKey: z.string(), enabled: z.boolean(), keySet: z.boolean(), secretSet: z.boolean(), testOk: z.boolean(), testAt: z.number().nullable(), testNote: z.string(), balanceUsd: z.string(), plans: z.array(z.object({ code: z.string(), name: z.string() })) }).nullable(),
});
const productOut = z.object({ specId: z.number(), name: z.string(), priceYuan: z.number(), sellable: z.boolean(), platform: z.string(), planCode: z.string(), mode: z.string() });
/** 测试连接's result as the GPT page shows it (the plans feed 第 2 步) */
const testOut = z.object({ ok: z.boolean(), at: z.number(), note: z.string(), balanceUsd: z.string(), plans: z.array(z.object({ code: z.string(), name: z.string() })) });
const specLimitOut = z.object({ specId: z.number(), name: z.string(), planType: z.string(), expectUsd: z.string(), maxUsd: z.string(), defaultExpectUsd: z.string(), defaultMaxUsd: z.string() });

export const GptAutoActions = {
  // 后台「GPT 自动代充」页：开关、暂停、余额、卡池（只有后 4 位）、地区、排队、今日单数、对账。不调上游。
  adminGptAutoOverview: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(),
      settings: z.record(z.string(), z.string()),
      pause: z.object({ reason: z.string(), label: z.string(), since: z.number(), detail: z.string() }).nullable(),
      /** 代充平台 (2026-11-09): each platform's own pause, the platforms this shop may use, and every product with the platform it goes to */
      pauses: z.array(z.object({ platform: z.string(), name: z.string(), reason: z.string(), label: z.string(), since: z.number(), detail: z.string() })).default([]),
      platforms: z.array(platformOut).default([]),
      products: z.array(productOut).default([]),
      saleNotice: z.string(),
      credentials: z.boolean(), instanceKey: z.string(),
      balance: z.object({ availableUsd: z.string(), at: z.number() }).nullable(),
      pool: z.array(poolOut), regions: z.array(regionOut), orders: z.array(orderRowOut), specs: z.array(specLimitOut),
      today: z.object({ paid: z.number(), cap: z.number() }),
      recon: z.object({ at: z.number(), ok: z.boolean(), notes: z.array(z.string()) }).nullable(),
      ledger: z.array(z.object({ kind: z.string(), amountUsd: z.string(), feeUsd: z.string(), orderId: z.string(), cardLast4: z.string(), createdAt: z.number() })),
    }),
    async handler(ctx, args) {
      const empty = { settings: {}, pause: null, pauses: [], platforms: [], products: [], saleNotice: "", credentials: false, instanceKey: "", balance: null, pool: [], regions: [], orders: [], specs: [], today: { paid: 0, cap: 0 }, recon: null, ledger: [] };
      const auth = await checkScope(ctx, args.apiKey, ["dashboard:read", "settings:write"], "adminGptAutoOverview");
      if (!auth.ok) return { ok: false, reason: auth.reason, ...empty };
      const db = ctx.db<typeof schema>() as DB;
      const settings: Record<string, string> = {};
      for (const k of Object.keys(GPT_AUTO_SETTINGS)) settings[k] = await setting(ctx, k);
      const pauses = [];
      for (const type of Object.keys(GPT_ENGINES)) { const x = await gptPause(ctx, type); if (x) pauses.push({ platform: type, name: platformName(type), reason: x.reason, label: pauseLabel(type, x.reason), since: x.since, detail: x.detail }); }
      const p = pauses[0] ?? null;
      const inst = await gptPlatformInstance(ctx, "orbitcard");
      const creds = inst ? credsOf(ctx, inst) : null;
      const bal = await stateGet<{ availableMicros: number; at: number }>(ctx, "gpt_auto_balance");
      const pool = await poolRows(ctx);
      const l4 = (id: number | null) => (id == null ? "" : pool.find((x) => x.providerCardId === id)?.last4 || "????");
      const allow = await allowlist(ctx);
      const pairs = new Map<string, { planType: string; region: string }>();
      for (const r of (await db.select({ planType: schema.gptRegionResults.planType, region: schema.gptRegionResults.region }).from(schema.gptRegionResults)) as { planType: string; region: string }[]) pairs.set(`${r.planType}|${r.region}`, r);
      const bound = await gptAutoSpecs(ctx);
      const specIds = new Set(bound.keys());
      const allSpecs = (await db.select().from(schema.specs)) as (typeof schema.specs.$inferSelect)[];
      // the OrbitCard sections (預计扣款, regions) are about the products that go to OrbitCard
      const specs = allSpecs.filter((s) => bound.get(s.id)?.type === "orbitcard");
      for (const s of specs) for (const a of allow) if (!pairs.has(`${s.upstreamCode}|${a}`)) pairs.set(`${s.upstreamCode}|${a}`, { planType: s.upstreamCode, region: a });
      const regions = [];
      for (const pr of pairs.values()) {
        const st = await regionStats(ctx, pr.planType, pr.region);
        regions.push({ planType: pr.planType, region: pr.region, inAllowlist: pr.region !== "" && allow.includes(pr.region), medianUsd: st.medianMicros != null ? microsToUsd(st.medianMicros) : "", successPct: st.successPct, recent: st.n });
      }
      const open = (await db.select().from(schema.gptAutoOrders).where(or(inArray(schema.gptAutoOrders.state, ["queued", "submitting", "submitted", "captcha", "session"]), and(inArray(schema.gptAutoOrders.state, ["failed", "manual"]), gte(schema.gptAutoOrders.updatedAt, now() - 7 * 24 * HOUR)))).orderBy(asc(schema.gptAutoOrders.createdAt))) as Row[];
      const orderNames = new Map(((open.length ? await db.select({ id: schema.orders.id, specName: schema.orders.specName }).from(schema.orders).where(inArray(schema.orders.id, open.map((o) => o.orderId))) : []) as { id: string; specName: string }[]).map((o) => [o.id, o.specName] as const));
      const stepErr = new Map(((open.length ? await db.select({ id: schema.fulfillmentSteps.id, e: schema.fulfillmentSteps.lastError }).from(schema.fulfillmentSteps).where(inArray(schema.fulfillmentSteps.id, open.map((o) => o.stepId))) : []) as { id: string; e: string | null }[]).map((r) => [r.id, r.e ?? ""] as const));
      const sessionLeft = new Set(((open.length ? await db.select({ id: schema.orders.id, s: schema.orders.secretFieldsEnc }).from(schema.orders).where(inArray(schema.orders.id, open.map((o) => o.orderId))) : []) as { id: string; s: string | null }[]).filter((r) => !!r.s).map((r) => r.id));
      const recon = await stateGet<{ at: number; ok: boolean; notes: string[] }>(ctx, "gpt_auto_recon");
      const led = (await db.select().from(schema.gptUpstreamLedger).orderBy(desc(schema.gptUpstreamLedger.id)).limit(20)) as (typeof schema.gptUpstreamLedger.$inferSelect)[];
      return {
        ok: true, reason: "ok", settings,
        pause: p ? { reason: p.reason, label: p.label, since: p.since, detail: p.detail } : null,
        pauses,
        platforms: await platformsOut(ctx),
        products: allSpecs.filter((s) => (s as { isSourced?: number }).isSourced !== 1).map((s) => ({ specId: s.id, name: s.name, priceYuan: s.priceYuan, sellable: s.isSellable === 1, platform: bound.get(s.id)?.type ?? "", planCode: bound.has(s.id) ? s.upstreamCode : "", mode: s.inventoryMode })),
        saleNotice: await gptSaleNotice(ctx),
        credentials: !!creds && !!creds.apiKey && !!creds.secret, instanceKey: inst?.key ?? "",
        balance: bal ? { availableUsd: microsToUsd(bal.availableMicros), at: bal.at } : null,
        pool: [...pool.filter((x) => x.status !== "retired"), ...pool.filter((x) => x.status === "retired").sort((a, b) => (b.retiredAt ?? 0) - (a.retiredAt ?? 0)).slice(0, 200)].map((x) => ({ id: x.id, last4: x.last4 || (x.status === "opening" ? "开卡中" : "????"), status: x.status, balanceUsd: x.balanceMicros != null && x.status !== "opening" ? microsToUsd(x.balanceMicros) : "", consecutiveDeclines: x.consecutiveDeclines, declineCount: x.declineCount, successCount: x.successCount, lastUsedAt: x.lastUsedAt, retiredReason: x.retiredReason, openFeeUsd: microsToUsd(x.openFeeMicros), refundedUsd: microsToUsd(x.refundedMicros) })),
        regions,
        orders: open.map((o) => ({ orderId: o.orderId, specName: orderNames.get(o.orderId) ?? "", state: o.state, queueReason: o.queueReason, attempt: o.attempt, region: o.regionSet ? o.region : (o.idemKey ? "默认" : ""), cardLast4: l4(o.cardId) || (noteOf(o).card?.last4 ?? ""), since: o.queuedAt ?? o.submittedAt ?? o.createdAt, account: noteOf(o).account ?? "", upstreamReason: [noteOf(o).fail?.code, noteOf(o).fail?.message].filter(Boolean).join(" "), lastError: stepErr.get(o.stepId) ?? "", hasSession: sessionLeft.has(o.orderId) })),
        specs: specs.map((s) => ({ specId: s.id, name: s.name, planType: s.upstreamCode, expectUsd: s.gptExpectUsd ?? "", maxUsd: s.gptMaxUsd ?? "", defaultExpectUsd: DEFAULT_LIMITS[s.upstreamCode] ? String(DEFAULT_LIMITS[s.upstreamCode]!.expect) : "", defaultMaxUsd: DEFAULT_LIMITS[s.upstreamCode] ? String(DEFAULT_LIMITS[s.upstreamCode]!.max) : "" })),
        today: { paid: await paidToday(ctx, specIds), cap: Math.floor(await settingNum(ctx, "gpt_daily_cap")) },
        recon: recon && recon.at ? recon : null,
        ledger: led.map((r) => ({ kind: r.kind, amountUsd: microsToUsd(r.amountMicros), feeUsd: microsToUsd(r.feeMicros), orderId: r.orderId, cardLast4: l4(r.cardId), createdAt: r.createdAt })),
      };
    },
  }),

  // 「刷新余额」：只读查一次 OrbitCard 商户余额（总开关关着也能查，店主手动点）。
  adminGptAutoBalance: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), availableUsd: z.string(), frozenUsd: z.string(), totalUsd: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, ["dashboard:read", "settings:write"], "adminGptAutoBalance");
      if (!auth.ok) return { ok: false, reason: auth.reason, availableUsd: "", frozenUsd: "", totalUsd: "" };
      const inst = await gptPlatformInstance(ctx, "orbitcard");
      if (!inst) return { ok: false, reason: "no_instance: 没有启用的 OrbitCard 正式实例（后台「供货平台」）", availableUsd: "", frozenUsd: "", totalUsd: "" };
      const b = await orbit.accountBalance(credsOf(ctx, inst));
      if (!b.r.ok || b.availableMicros == null) return { ok: false, reason: `query_failed: 查询失败（${b.r.error ?? ""}）`, availableUsd: "", frozenUsd: "", totalUsd: "" };
      await stateSet(ctx, "gpt_auto_balance", { availableMicros: b.availableMicros, at: now() });
      return { ok: true, reason: "ok", availableUsd: microsToUsd(b.availableMicros), frozenUsd: microsToUsd(b.frozenMicros ?? 0), totalUsd: microsToUsd(b.totalMicros ?? 0) };
    },
  }),

  // 「重新办理」：只给已付款、上游明确失败或转了人工的单；
  // 用新的提交身份（新 client_order_no / Idempotency-Key）重新排队，结果不明的单不在此列（要先查原单）。
  adminGptAutoRequeue: defineAction({
    request: z.object({ apiKey: z.string().optional(), orderId: z.string().min(1).max(64) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:confirm_paid", "adminGptAutoRequeue");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = ctx.db<typeof schema>() as DB;
      const row = await rowOf(ctx, args.orderId);
      if (!row) return { ok: false, reason: "not_found: 这一单不是 GPT 自动代充单" };
      if (row.state !== "failed" && row.state !== "manual") return { ok: false, reason: `not_retryable: 现在是「${row.state}」，只有失败或待人工的单能重新办理` };
      const order = (await db.select().from(schema.orders).where(eq(schema.orders.id, row.orderId)))[0] as Order | undefined;
      if (!order || order.status !== "已支付") return { ok: false, reason: "not_paid: 订单不是「已支付」（已交付、已退款或已取消的不能重办）" };
      await patchRow(ctx, row.orderId, { ...nextAttempt(row, null), state: "queued", queueReason: "店主点了重新办理", queuedAt: now(), result: "" });
      await db.update(schema.fulfillmentSteps).set({ status: "排队", lastError: "店主点了重新办理，等排队" }).where(eq(schema.fulfillmentSteps.id, row.stepId));
      await refreshTaskAndOrder(ctx, row.orderId);
      await audit(ctx, auth.caller.operatorType, "gpt_auto.requeued", row.orderId, { fromState: row.state, attempt: row.attempt + 1 }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok" };
    },
  }),

  // 「取消」：只给排队、失败、待人工、
  // 等重贴 session 的单；提交中 / 处理中 / 等人机验证 / 结果不明的不行（上游可能已受理）。取消不退款：
  // 订单留在「已支付」，退款照旧在交易中心办。顾客的 session 立即清除。
  adminGptAutoCancel: defineAction({
    request: z.object({ apiKey: z.string().optional(), orderId: z.string().min(1).max(64) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), refundId: z.string().default("") }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:confirm_paid", "adminGptAutoCancel");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = ctx.db<typeof schema>() as DB;
      const row = await rowOf(ctx, args.orderId);
      if (!row) return { ok: false, reason: "not_found: 这一单不是 GPT 自动代充单" };
      const cancellable = ["queued", "failed", "manual", "session", "new"];
      if (!cancellable.includes(row.state)) return { ok: false, reason: `not_cancellable: 现在是「${row.state}」，上游可能已受理，不能取消；等结果，或先去 ${platformName((await rowTypes(ctx, [row])).get(row.orderId) ?? "") || "代充平台"} 查原单` };
      const claim = await db.update(schema.gptAutoOrders).set({ state: "cancelled", queueReason: "店主取消", updatedAt: now() })
        .where(and(eq(schema.gptAutoOrders.orderId, row.orderId), inArray(schema.gptAutoOrders.state, cancellable))).run();
      if (Number((claim as { changes?: number }).changes ?? 0) !== 1) return { ok: false, reason: "changed: 这一单刚刚有变化，刷新后再试" };
      await db.update(schema.fulfillmentSteps).set({ status: "failed", lastError: "店主取消了自动代充" }).where(eq(schema.fulfillmentSteps.id, row.stepId));
      await db.update(schema.orders).set({ secretFieldsEnc: "" }).where(eq(schema.orders.id, row.orderId));
      await refreshTaskAndOrder(ctx, row.orderId);
      // the customer paid: a pending refund (待处理, the refund list in 交易中心) and an owner alert. No money moves by
      // itself; the owner pays it back and marks it 已到账, which runs the foundation refund pipeline (adminUpdateRefundStatus).
      const refundId = await openPendingRefund(ctx, row.orderId, auth.caller.operatorType);
      await audit(ctx, auth.caller.operatorType, "gpt_auto.cancelled", row.orderId, { fromState: row.state, refundId }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok", refundId };
    },
  }),

  // 「重贴 session」：只给失败、待人工、等重贴 session、
  // 排队中的单；存进订单的加密字段，用新的提交身份重新排队。session 不进日志、审计和返回。
  adminGptSetSession: defineAction({
    request: z.object({ apiKey: z.string().optional(), orderId: z.string().min(1).max(64), sessionJson: z.string().min(2).max(20000) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), account: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:confirm_paid", "adminGptSetSession");
      if (!auth.ok) return { ok: false, reason: auth.reason, account: "" };
      const db = ctx.db<typeof schema>() as DB;
      const row = await rowOf(ctx, args.orderId);
      if (!row) return { ok: false, reason: "not_found: 这一单不是 GPT 自动代充单", account: "" };
      if (!["failed", "manual", "session", "queued"].includes(row.state)) return { ok: false, reason: `not_now: 现在是「${row.state}」，上游可能已受理，不能换 session`, account: "" };
      const order = (await db.select().from(schema.orders).where(eq(schema.orders.id, row.orderId)))[0] as Order | undefined;
      if (!order || order.status !== "已支付") return { ok: false, reason: "not_paid: 订单不是「已支付」", account: "" };
      let parsed: Record<string, unknown> | null = null;
      try { const v = JSON.parse(args.sessionJson); parsed = v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { parsed = null; }
      if (!parsed || typeof parsed.accessToken !== "string" || parsed.accessToken.split(".").length !== 3) return { ok: false, reason: "bad_session: 内容不对。要贴 chatgpt.com/api/auth/session 页面的整段 JSON（里面有 accessToken）", account: "" };
      const exp = Date.parse(String(parsed.expires ?? ""));
      if (Number.isFinite(exp) && exp < now() + 30 * MIN) return { ok: false, reason: "expired: 这个 session 已经过期或马上过期，请顾客重新登录后再复制", account: "" };
      const account = maskEmail((parsed.user as Record<string, unknown> | undefined)?.email);
      let sec: Record<string, string> = {};
      try { sec = order.secretFieldsEnc ? (JSON.parse((await decryptSecret(order.secretFieldsEnc)) ?? "{}") as Record<string, string>) : {}; } catch { sec = {}; }
      sec.session_json = JSON.stringify(parsed);
      parsed = null;
      await db.update(schema.orders).set({ secretFieldsEnc: await encryptSecret(JSON.stringify(sec)), updatedAt: now() }).where(eq(schema.orders.id, order.id));
      await patchRow(ctx, row.orderId, { ...nextAttempt(row, null), state: "queued", queueReason: "店主换了 session，重新排队", queuedAt: now(), result: "", note: JSON.stringify({ account }) });
      await db.update(schema.fulfillmentSteps).set({ status: "排队", lastError: "店主换了 session，等排队" }).where(eq(schema.fulfillmentSteps.id, row.stepId));
      await refreshTaskAndOrder(ctx, row.orderId);
      await audit(ctx, auth.caller.operatorType, "gpt_auto.session_replaced", row.orderId, { fromState: row.state, account }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok", account };
    },
  }),

  // 「查可开的卡」：店主点一次才查 OrbitCard，只读。
  adminGptAutoProducts: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), current: z.string(), products: z.array(z.object({ productCode: z.string(), bin: z.string(), network: z.string(), area: z.string(), minInitialUsd: z.string(), remaining: z.number().nullable() })) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, ["dashboard:read", "settings:write"], "adminGptAutoProducts");
      const current = await setting(ctx, "gpt_auto_card_product_code");
      if (!auth.ok) return { ok: false, reason: auth.reason, current, products: [] };
      const inst = await gptPlatformInstance(ctx, "orbitcard");
      if (!inst) return { ok: false, reason: "no_instance: 没有启用的 OrbitCard 正式实例（后台「供货平台」）", current, products: [] };
      const pc = await orbit.productCodes(credsOf(ctx, inst));
      if (!pc.r.ok) return { ok: false, reason: `query_failed: 查询失败（${pc.r.error ?? ""}）`, current, products: [] };
      return { ok: true, reason: "ok", current, products: pc.products.map((p) => ({ productCode: p.productCode, bin: p.bin, network: p.network, area: p.area, minInitialUsd: microsToUsd(p.minInitialMicros), remaining: p.remaining })) };
    },
  }),

  // 「恢复」：解除暂停（要动态码，记审计）。余额暂停也会在余额够时自动解除。
  adminGptAutoResume: defineAction({
    request: z.object({ apiKey: z.string().optional(), note: z.string().max(200).default(""), platform: z.string().max(40).default("orbitcard") }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminGptAutoResume");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const su = await stepUp(ctx, args.apiKey);
      if (!su.ok) return { ok: false, reason: su.reason };
      if (!isGptEngineType(args.platform)) return { ok: false, reason: "bad_platform: 没有这个代充平台" };
      const done = await resumeLine(ctx, args.platform, `${auth.caller.operatorType}:${auth.caller.operatorId}`, args.note.trim() || "店主在后台点了恢复。");
      if (!done) return { ok: false, reason: "not_paused: 现在没有暂停" };
      await audit(ctx, auth.caller.operatorType, "gpt_auto.resume_clicked", "gpt_auto", { note: args.note, platform: args.platform }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok" };
    },
  }),

  // 「退出卡池」：这张卡不再用，下一次卡池检查时删卡（删卡会退回余额）。
  adminGptAutoRetireCard: defineAction({
    request: z.object({ apiKey: z.string().optional(), id: z.number().int() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminGptAutoRetireCard", `gpt_card:${args.id}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = ctx.db<typeof schema>() as DB;
      const r = await db.update(schema.gptCardPool).set({ status: "retiring", retiredReason: "店主手动退出卡池", retireStartedAt: now(), updatedAt: now() }).where(and(eq(schema.gptCardPool.id, args.id), eq(schema.gptCardPool.status, "active"))).run();
      if (Number((r as { changes?: number }).changes ?? 0) !== 1) return { ok: false, reason: "not_active: 这张卡不在用（已经在退出或已退出）" };
      await audit(ctx, auth.caller.operatorType, "gpt_auto.card_retire_requested", `gpt_card:${args.id}`, {}, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok" };
    },
  }),

  // 规格配置：按套餐的预计扣款和价格上限（美元，空 = 用默认）。
  adminGptAutoSaveSpecLimits: defineAction({
    request: z.object({ apiKey: z.string().optional(), specId: z.number().int(), expectUsd: z.string().max(12), maxUsd: z.string().max(12) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminGptAutoSaveSpecLimits", `spec:${args.specId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const e = args.expectUsd.trim(), m = args.maxUsd.trim();
      const okUsd = (v: string) => v === "" || (/^\d{1,4}(\.\d{1,2})?$/.test(v) && Number(v) > 0);
      if (!okUsd(e) || !okUsd(m)) return { ok: false, reason: "invalid: 要填美元金额（大于 0，最多两位小数），空着 = 用默认" };
      if (e && m && Number(e) > Number(m)) return { ok: false, reason: "invalid: 预计扣款不能比上限高" };
      const db = ctx.db<typeof schema>() as DB;
      const before = (await db.select().from(schema.specs).where(eq(schema.specs.id, args.specId)))[0] as typeof schema.specs.$inferSelect | undefined;
      if (!before) return { ok: false, reason: "not_found: 没有这个规格" };
      await db.update(schema.specs).set({ gptExpectUsd: e, gptMaxUsd: m }).where(eq(schema.specs.id, args.specId));
      await audit(ctx, auth.caller.operatorType, "gpt_auto.spec_limits", `spec:${args.specId}`, {}, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before: { expect: before.gptExpectUsd, max: before.gptMaxUsd }, after: { expect: e, max: m } });
      return { ok: true, reason: "ok" };
    },
  }),

  // 后台订单详情「完成人机验证」：现查 OrbitCard 拿链接，只放在这次回答里。
  adminGptCaptchaLink: defineAction({
    request: z.object({ apiKey: z.string().optional(), orderId: z.string().min(1) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), url: z.string(), captchaId: z.string(), expiresAt: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, ["orders:read", "orders:confirm_paid"], "adminGptCaptchaLink", args.orderId);
      if (!auth.ok) return { ok: false, reason: auth.reason, url: "", captchaId: "", expiresAt: "" };
      return liveCaptcha(ctx, args.orderId);
    },
  }),

  // 顾客订单页「完成人机验证」：邮箱 + 查询密码，现查链接，不存。
  customerGptCaptcha: defineAction({
    request: z.object({ orderId: z.string().min(1), email: z.string().email(), lookupPassword: z.string().min(1) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), url: z.string(), captchaId: z.string(), expiresAt: z.string() }),
    async handler(ctx, args) {
      const order = await customerOrder(ctx, args);
      if (!order) return { ok: false, reason: "auth_failed: 订单号、邮箱或查询密码不对", url: "", captchaId: "", expiresAt: "" };
      return liveCaptcha(ctx, order.id);
    },
  }),

  // 顾客订单页「重新贴 session」：session 失效（59004 / 40027）后，用新的 session 以新的身份重新提交。
  customerGptResubmitSession: defineAction({
    request: z.object({ orderId: z.string().min(1), email: z.string().email(), lookupPassword: z.string().min(1), sessionJson: z.string().min(2).max(20000) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const order = await customerOrder(ctx, args);
      if (!order) return { ok: false, reason: "auth_failed: 订单号、邮箱或查询密码不对" };
      const row = await rowOf(ctx, order.id);
      if (!row || row.state !== "session") return { ok: false, reason: "not_waiting: 这一单现在不需要重新提交 session" };
      let parsed: unknown = null;
      try { parsed = JSON.parse(args.sessionJson); } catch { parsed = null; }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !(parsed as Record<string, unknown>).accessToken) return { ok: false, reason: "bad_session: 内容不对。请登录 chatgpt.com 后打开 chatgpt.com/api/auth/session，把页面上的全部内容复制粘贴进来" };
      const db = ctx.db<typeof schema>() as DB;
      let sec: Record<string, string> = {};
      try { sec = order.secretFieldsEnc ? (JSON.parse((await decryptSecret(order.secretFieldsEnc)) ?? "{}") as Record<string, string>) : {}; } catch { sec = {}; }
      sec.session_json = JSON.stringify(parsed);
      await db.update(schema.orders).set({ secretFieldsEnc: await encryptSecret(JSON.stringify(sec)), updatedAt: now() }).where(eq(schema.orders.id, order.id));
      // nextAttempt() was applied when the session failed: this is a new identity
      await patchRow(ctx, order.id, { state: "queued", queueReason: "顾客重新提交了 session", queuedAt: now() });
      await db.update(schema.fulfillmentSteps).set({ status: "排队", lastError: "顾客重新提交了 session" }).where(eq(schema.fulfillmentSteps.id, row.stepId));
      await audit(ctx, "customer", "gpt_auto.session_resubmitted", order.id, {}, { operatorType: "customer" });
      await executeStep(ctx, row.stepId);
      await refreshTaskAndOrder(ctx, order.id);
      return { ok: true, reason: "ok" };
    },
  }),

  // jobs：每 5 分钟（恢复检查 + 先来先办排队的单）、每小时卡池检查、每天对账和 09:00 总结
  adminGptAutoTick: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), resumed: z.boolean(), ran: z.number(), summary: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:confirm_paid", "adminGptAutoTick");
      if (!auth.ok) return { ok: false, reason: auth.reason, resumed: false, ran: 0, summary: "" };
      const r = await gptAutoTick(ctx);
      ctx.invalidateQueries?.();
      return { ok: true, reason: "ok", ...r };
    },
  }),
  adminGptCardHealth: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), retired: z.number(), opened: z.number(), summary: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:confirm_paid", "adminGptCardHealth");
      if (!auth.ok) return { ok: false, reason: auth.reason, retired: 0, opened: 0, summary: "" };
      return { ok: true, reason: "ok", ...(await gptCardHealth(ctx)) };
    },
  }),
  adminGptReconcile: defineAction({
    request: z.object({ apiKey: z.string().optional(), force: z.boolean().default(false) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), ran: z.boolean(), balanced: z.boolean(), notes: z.array(z.string()) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:confirm_paid", "adminGptReconcile");
      if (!auth.ok) return { ok: false, reason: auth.reason, ran: false, balanced: true, notes: [] };
      const r = await gptReconcile(ctx, args.force);
      return { ok: true, reason: "ok", ran: r.ran, balanced: r.ok, notes: r.notes };
    },
  }),


  // 第 1 步「保存并测试连接」: the owner's own key for one platform (write-only: an empty box keeps what is saved), then a read-only test.
  adminGptAutoConnect: defineAction({
    request: z.object({ apiKey: z.string().optional(), platform: z.string().max(40), key: z.string().max(4000).default(""), secret: z.string().max(4000).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), instanceKey: z.string(), test: testOut.nullable() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminGptAutoConnect", `gpt_platform:${args.platform}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, instanceKey: "", test: null };
      const def = gptPlatformDef(args.platform);
      if (!def || !isGptEngineType(args.platform)) return { ok: false, reason: "bad_platform: 没有这个代充平台", instanceKey: "", test: null };
      if (!gptPlatformListed(ctx, args.platform)) return { ok: false, reason: `not_listed: ${def.name} 现在没有上架，选不了`, instanceKey: "", test: null };
      const db = ctx.db<typeof schema>() as DB;
      const prev = await platformRow(ctx, args.platform);
      const key = prev?.key ?? gptInstanceKey(args.platform);
      const prevCfg = parseJson(prev?.configJson);
      const typedKey = args.key.trim(), typedSecret = args.secret.trim();
      const apiKey = typedKey || configSecret(prevCfg, "api_key");
      const secret = typedSecret || configSecret(prevCfg, "api_secret");
      if (!apiKey || (def.secretLabel && !secret)) return { ok: false, reason: `missing: 请把 ${def.keyLabel}${def.secretLabel ? ` 和 ${def.secretLabel} 都` : ""}贴上`, instanceKey: "", test: null };
      const cfg: Record<string, unknown> = redactConfig(prevCfg);
      if (typedKey || typedSecret) delete cfg.gpt_test; // new keys: the last test was about the old ones
      cfg.api_key_enc = sealSecret(apiKey);
      if (secret) cfg.api_secret_enc = sealSecret(secret);
      // the platform's own address, always (a hosted shop's 中转 passes only these hosts); an older row keeps its name
      const row = { enabled: 1, mode: "live", baseUrl: def.baseUrl, configJson: JSON.stringify(cfg), status: "active" };
      if (prev) await db.update(schema.apiInstances).set(row).where(eq(schema.apiInstances.key, key));
      else await db.insert(schema.apiInstances).values({ key, name: `${def.name}（GPT 自动代充）`, type: def.key, notes: "后台「GPT 自动代充」接的代充平台", ...row });
      await audit(ctx, auth.caller.operatorType, prev ? "gpt_auto.platform_updated" : "gpt_auto.platform_connected", `instance:${key}`, { platform: def.key, keyChanged: !!typedKey, secretChanged: !!typedSecret }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      const test = await testPlatform(ctx, key);
      return { ok: true, reason: test.ok ? "connected" : `saved_test_failed: 钥匙已保存，但测试没通过：${test.note}`, instanceKey: key, test };
    },
  }),

  // 「测试连接」: read only (the balance there and the plans this key may buy); the plans are kept for 第 2 步.
  adminGptAutoTest: defineAction({
    request: z.object({ apiKey: z.string().optional(), platform: z.string().max(40) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), test: testOut.nullable() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminGptAutoTest", `gpt_platform:${args.platform}`);
      if (!auth.ok) return { ok: false, reason: auth.reason, test: null };
      if (!isGptEngineType(args.platform)) return { ok: false, reason: "bad_platform: 没有这个代充平台", test: null };
      const inst = await gptPlatformInstance(ctx, args.platform);
      if (!inst) return { ok: false, reason: `not_connected: 还没接 ${platformName(args.platform)}`, test: null };
      const test = await testPlatform(ctx, inst.key);
      return { ok: test.ok, reason: test.ok ? "ok" : `test_failed: ${test.note}`, test };
    },
  }),

  // 「断开」: the keys are removed and the platform is switched off. Not while a product still uses it or an order is still there.
  adminGptAutoDisconnect: defineAction({
    request: z.object({ apiKey: z.string().optional(), platform: z.string().max(40) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminGptAutoDisconnect", `gpt_platform:${args.platform}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!isGptEngineType(args.platform)) return { ok: false, reason: "bad_platform: 没有这个代充平台" };
      const db = ctx.db<typeof schema>() as DB;
      const inst = await platformRow(ctx, args.platform);
      if (!inst) return { ok: false, reason: `not_connected: 还没接 ${platformName(args.platform)}` };
      const using = [...(await gptAutoSpecs(ctx)).entries()].filter(([, b]) => b.instanceKey === inst.key).map(([id]) => id);
      if (using.length) {
        const names = ((await db.select({ id: schema.specs.id, name: schema.specs.name }).from(schema.specs).where(inArray(schema.specs.id, using))) as { name: string }[]).map((x) => x.name);
        return { ok: false, reason: `in_use: 这些商品还在用它，先在第 2 步改掉：${names.join("、")}` };
      }
      const open = (await db.select().from(schema.gptAutoOrders).where(inArray(schema.gptAutoOrders.state, ["new", "queued", "submitting", "submitted", "captcha", "session", "unknown"]))) as Row[];
      const types = await rowTypes(ctx, open);
      const busy = open.filter((r) => types.get(r.orderId) === args.platform).length;
      if (busy) return { ok: false, reason: `busy: 还有 ${busy} 单在 ${platformName(args.platform)} 办理中，办完（或在下面取消）再断开` };
      const cfg = redactConfig(parseJson(inst.configJson));
      delete cfg.gpt_test;
      await db.update(schema.apiInstances).set({ enabled: 0, configJson: JSON.stringify(cfg), lastTestOk: 0 }).where(eq(schema.apiInstances.key, inst.key));
      await audit(ctx, auth.caller.operatorType, "gpt_auto.platform_disconnected", `instance:${inst.key}`, { platform: args.platform }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "ok" };
    },
  }),

  // 第 2 步: one product goes to a platform with one of its plans (or back to 人工办理: platform ""). The product then asks the customer for the
  // ChatGPT session, shows the risk notice they must accept, and needs no stock (the daily cap limits it).
  adminGptAutoBindSpec: defineAction({
    request: z.object({ apiKey: z.string().optional(), specId: z.number().int(), platform: z.string().max(40).default(""), planCode: z.string().max(80).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "products:write", "adminGptAutoBindSpec", `spec:${args.specId}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      const db = ctx.db<typeof schema>() as DB;
      const spec = (await db.select().from(schema.specs).where(eq(schema.specs.id, args.specId)))[0] as typeof schema.specs.$inferSelect | undefined;
      if (!spec || (spec as { isSourced?: number }).isSourced === 1) return { ok: false, reason: "not_found: 没有这个商品" };
      const gptKeys = ((await db.select({ key: schema.apiInstances.key, type: schema.apiInstances.type }).from(schema.apiInstances)) as { key: string; type: string }[]).filter((i) => isGptEngineType(i.type)).map((i) => i.key);
      const before = (await gptAutoSpecs(ctx)).get(spec.id);
      const caller = { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId };
      if (!args.platform) {
        if (!before) return { ok: true, reason: "unchanged" };
        const manual = await ensureSessionMethod(ctx, "ChatGPT 代充（人工办理）", "", "顾客贴好 ChatGPT 登录信息，付款后店主手动办理");
        await linkOnly(ctx, spec.id, manual);
        if (gptKeys.length) await db.update(schema.fulfillmentOptions).set({ boundInstanceKey: "" }).where(and(eq(schema.fulfillmentOptions.specId, spec.id), inArray(schema.fulfillmentOptions.boundInstanceKey, gptKeys)));
        await audit(ctx, auth.caller.operatorType, "gpt_auto.spec_unbound", `spec:${spec.id}`, { from: before.type, plan: before.planCode }, caller);
        ctx.invalidateQueries();
        return { ok: true, reason: "manual" };
      }
      const def = gptPlatformDef(args.platform);
      const engine = GPT_ENGINES[args.platform];
      if (!def || !engine) return { ok: false, reason: "bad_platform: 没有这个代充平台" };
      if (!gptPlatformListed(ctx, args.platform)) return { ok: false, reason: `not_listed: ${def.name} 现在没有上架，选不了` };
      const inst = await gptPlatformInstance(ctx, args.platform);
      const info = inst ? instanceInfo(ctx, inst) : null;
      if (!inst || !info?.apiKey) return { ok: false, reason: `not_connected: 先在第 1 步接好 ${def.name}` };
      const plan = args.planCode.trim();
      if (!engine.isPlanCode(plan)) return { ok: false, reason: `bad_plan: 「${plan}」不是 ${def.name} 的套餐` };
      const offered = testOf(inst)?.plans ?? [];
      if (offered.length === 0) return { ok: false, reason: `no_plans: 先在第 1 步点「测试连接」，读出 ${def.name} 给你开通的套餐` };
      if (!offered.some((p) => p.code === plan)) return { ok: false, reason: `not_offered: ${def.name} 没有给你的钥匙开通「${plan}」` };
      const method = await ensureSessionMethod(ctx, `ChatGPT 自动代充（${def.name}）`, inst.key, "贴好 ChatGPT 登录信息，付款后自动开通会员");
      await linkOnly(ctx, spec.id, method);
      await db.update(schema.specs).set({ upstreamCode: plan, inventoryMode: "unlimited", mustReadAck: 1, ...(spec.mustRead.trim() ? {} : { mustRead: GPT_RISK_NOTICE }) }).where(eq(schema.specs.id, spec.id));
      await audit(ctx, auth.caller.operatorType, "gpt_auto.spec_bound", `spec:${spec.id}`, { platform: def.key, plan, from: before ? `${before.type}:${before.planCode}` : "" }, caller);
      ctx.invalidateQueries();
      return { ok: true, reason: "bound" };
    },
  }),
};

async function customerOrder(ctx: Ctx, args: { orderId: string; email: string; lookupPassword: string }): Promise<Order | null> {
  const db = ctx.db<typeof schema>() as DB;
  const order = (await db.select().from(schema.orders).where(eq(schema.orders.id, args.orderId.trim())))[0] as Order | undefined;
  if (!order || order.email.trim().toLowerCase() !== args.email.trim().toLowerCase()) return null;
  return (await verifyOrderLookup(db, order, args.lookupPassword)) ? order : null;
}

/**
 * A cancelled GPT order was paid: one pending refund record for what is not refunded yet (status 待处理, method
 * original), an owner alert with a to-do. Nothing is paid out here. "" when the order is not paid or nothing is left.
 */
async function openPendingRefund(ctx: Ctx, orderId: string, operatorType: string): Promise<string> {
  const db = ctx.db<typeof schema>() as DB;
  const o = (await db.select().from(schema.orders).where(eq(schema.orders.id, orderId)))[0] as Order | undefined;
  if (!o || (o.status !== "已支付" && o.status !== "已交付")) return "";
  const recs = (await db.select().from(schema.refundRecords).where(eq(schema.refundRecords.orderId, orderId))) as (typeof schema.refundRecords.$inferSelect)[];
  const open = recs.filter((r) => ["待处理", "已提交", "已到账"].includes(r.status)).reduce((s, r) => s + Number(r.amountYuan), 0);
  const left = Math.round((Number(o.payableYuan) - open) * 100) / 100;
  if (!(left > 0)) return "";
  const id = `RF-${now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  await db.insert(schema.refundRecords).values({ id, orderId, amountYuan: left, currency: "CNY", method: "original", status: "待处理", txRef: "", reason: "GPT 自动代充：店主取消，待退款", operatorType, createdAt: now(), updatedAt: now() });
  await emitAlert(ctx, "gpt_cancel_refund", {
    subject: `【AI基地】GPT 代充已取消，待退款 ${orderId}`,
    body: `订单 ${orderId} 的 GPT 自动代充被取消，顾客已付 ¥${o.payableYuan}，已开一条待退款 ¥${left}（${id}）。钱不会自动退：请原路退给顾客后，在「交易中心 › 退款」把这条标成「已到账」。`,
    todo: { orderId, title: `GPT 代充已取消，待退款 ${orderId}`, detail: `待退款 ¥${left}（${id}），原路退款后标「已到账」。` },
    destinations: ["todo", "telegram", "email"],
  });
  return id;
}

// ================================================================== 代充平台: the contract and the registry (2026-11-09)

/** What a platform's own part gets for one paid order, after the shared gates passed. */
export type GptRun = { step: Step; order: Order; inst: Instance; spec: typeof schema.specs.$inferSelect; planType: string; session: Record<string, unknown>; depth: number };
export type GptCheck = { ok: boolean; note: string; balanceUsd: string; plans: { code: string; name: string }[] };

/**
 * One GPT 代充平台's code (its name, hosts and the owner's steps are in core/gpt_platforms.ts under the same key). Rules every platform
 * keeps, as OrbitCard does (header of this file): an unclear answer is `unknown` and never sent again; the session is used once, in
 * memory, never stored, logged or sent anywhere but the platform; a captcha link is fetched when someone opens it and never kept; calls
 * go through gptPlatformFetch (the 中转 for a hosted shop). A new one: its row in core/gpt_platforms.ts, its code against this contract,
 * and a line in GPT_ENGINES.
 */
export interface GptEngine {
  /** a plan code this platform knows (a product with another code goes to a person) */
  isPlanCode(code: string): boolean;
  /** 测试连接: read only — the balance there and the plans this key may buy */
  check(ctx: Ctx, inst: Instance): Promise<GptCheck>;
  execute(ctx: Ctx, run: GptRun): Promise<StepResult>;
  query(ctx: Ctx, step: Step, order: Order, inst: Instance, spec: typeof schema.specs.$inferSelect | undefined): Promise<StepResult | null>;
  captcha(ctx: Ctx, row: Row, inst: Instance): Promise<Captcha>;
  /** its own words for a pause, where the general ones (pauseLabel, pauseLine) aren't right for it */
  pauseWords?: Partial<Record<PauseReason, PauseWords>>;
  /** every 5 minutes while its line is paused: lift a pause that is over (true = lifted) */
  resume?(ctx: Ctx, inst: Instance, pause: Pause): Promise<boolean>;
  /** every 5 minutes when not paused (e.g. a low-balance reminder) */
  watch?(ctx: Ctx, inst: Instance): Promise<void>;
  /** hourly: what it looks after itself (OrbitCard: the card pool) */
  hourly?(ctx: Ctx, inst: Instance): Promise<{ retired: number; opened: number; summary: string }>;
}

/** OrbitCard: 测试连接 = the merchant balance and the plans this key may buy (two reads, nothing created). */
async function orbitCheck(ctx: Ctx, inst: Instance): Promise<GptCheck> {
  const c = credsOf(ctx, inst);
  if (!c.apiKey || !c.secret) return { ok: false, note: "还没填钥匙", balanceUsd: "", plans: [] };
  const why = (r: OrbitPostResult) => {
    if (r.notSent) return `中转暂时不通（${(r.error ?? "").replace(/^not_sent:\s*/, "")}），过一会儿再试`;
    if (r.httpStatus === 401) return "OrbitCard 不认这把钥匙：检查 API Key 和 Secret 有没有贴错，钥匙的 IP 白名单要留空";
    if (r.httpStatus === 403) return "钥匙缺权限：创建钥匙时把说明里列的权限都勾上";
    if (/^network:/.test(r.error ?? "")) return `连不上 OrbitCard（${(r.error ?? "").replace(/^network:\s*/, "")}），过一会儿再试`;
    return `OrbitCard 回答 ${r.error ?? "出错"}`;
  };
  const bal = await orbit.accountBalance(c);
  if (!bal.r.ok || bal.availableMicros == null) return { ok: false, note: why(bal.r), balanceUsd: "", plans: [] };
  await stateSet(ctx, "gpt_auto_balance", { availableMicros: bal.availableMicros, at: now() });
  const pl = await orbit.subscriptionPlans(c);
  if (!pl.r.ok) return { ok: false, note: why(pl.r), balanceUsd: microsToUsd(bal.availableMicros), plans: [] };
  const plans = pl.plans.filter((p) => isGptPlanCode(p.type)).map((p) => ({ code: p.type, name: p.name || p.type }));
  if (pl.enabled === false || plans.length === 0) return { ok: false, note: "钥匙是对的，但 OrbitCard 还没给你开通 ChatGPT 代充套餐（或暂停接单）：去 OrbitCard 问一下", balanceUsd: microsToUsd(bal.availableMicros), plans: [] };
  return { ok: true, note: `连上了：可用余额 $${microsToUsd(bal.availableMicros)}，能开通 ${plans.map((p) => p.name).join("、")}`, balanceUsd: microsToUsd(bal.availableMicros), plans };
}

/** The shared part that a platform in its own file works with; handed to it, so that file never imports this one back. */
const tools = {
  credsOf, rowOf, patchRow, mergeNote, noteOf, nextAttempt, queue, finish, pauseLine, resumeLine, gptAlert, inflightOn, settingNum, stateGet, stateSet, maskEmail,
  audit, upsertAnomaly, sendGptMail, delivered: GPT_DELIVERED,
};
export type GptTools = typeof tools;

export const GPT_ENGINES: Record<string, GptEngine> = {
  orbitcard: {
    isPlanCode: isGptPlanCode,
    check: orbitCheck,
    execute: orbitExecute,
    query: orbitQuery,
    captcha: orbitCaptcha,
    resume: orbitResume,
    watch: orbitWatch,
    hourly: orbitCardHealth,
  },
  zovocard: zovoEngine(tools),
};

// ------------------------------------------------------------------ helpers of the GPT page's 代充平台 part

const parseJson = (raw: string | null | undefined): Record<string, unknown> => {
  try { const v = JSON.parse(raw || "{}"); return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}; } catch { return {}; }
};
type SavedTest = { ok: boolean; at: number; note: string; balanceUsd: string; plans: { code: string; name: string }[] };
const testOf = (inst: Instance): SavedTest | null => {
  const t = parseJson(inst.configJson).gpt_test as SavedTest | undefined;
  return t && typeof t === "object" && typeof t.at === "number" ? t : null;
};
/** A platform's row in this shop for the GPT page: the one it keeps (gpt-<platform>, whatever its state), else the live one an older setup runs on. */
async function platformRow(ctx: Ctx, platform: string): Promise<Instance | undefined> {
  const db = ctx.db<typeof schema>() as DB;
  return ((await db.select().from(schema.apiInstances).where(eq(schema.apiInstances.key, gptInstanceKey(platform))))[0] as Instance | undefined)
    ?? (await gptPlatformInstance(ctx, platform)) ?? undefined;
}
/** 测试连接 on an instance: the engine's read-only check, kept on the instance (the plans feed 第 2 步) */
async function testPlatform(ctx: Ctx, key: string): Promise<SavedTest> {
  const db = ctx.db<typeof schema>() as DB;
  const inst = (await db.select().from(schema.apiInstances).where(eq(schema.apiInstances.key, key)))[0] as Instance | undefined;
  const engine = inst ? GPT_ENGINES[inst.type] : undefined;
  if (!inst || !engine) return { ok: false, at: now(), note: "没有这个代充平台", balanceUsd: "", plans: [] };
  const r = await engine.check(ctx, inst);
  const t: SavedTest = { ok: r.ok, at: now(), note: r.note.slice(0, 300), balanceUsd: r.balanceUsd, plans: r.plans.slice(0, 50) };
  const fresh = (await db.select().from(schema.apiInstances).where(eq(schema.apiInstances.key, key)))[0] as Instance;
  // a failed test keeps the plans read before (the products bound to them stay as they are)
  const keep = !r.ok ? testOf(fresh)?.plans ?? [] : t.plans;
  await db.update(schema.apiInstances).set({ configJson: JSON.stringify({ ...parseJson(fresh.configJson), gpt_test: { ...t, plans: keep } }), lastTestAt: t.at, lastTestOk: r.ok ? 1 : 0, testStatus: r.ok ? "passed" : "failed" }).where(eq(schema.apiInstances.key, key));
  return { ...t, plans: keep };
}
async function platformsOut(ctx: Ctx) {
  const db = ctx.db<typeof schema>() as DB;
  const out = [];
  const first = await defaultPlatform(ctx);
  for (const def of [...GPT_PLATFORMS].sort((a, b) => Number(b.key === first) - Number(a.key === first))) {
    if (!isGptEngineType(def.key)) continue;
    const listed = gptPlatformListed(ctx, def.key);
    const inst = await platformRow(ctx, def.key);
    const connected = inst && (inst.enabled === 1 || configSecret(parseJson(inst.configJson), "api_key"));
    if (!listed && !connected) continue;
    const cfg = inst ? parseJson(inst.configJson) : {};
    const t = inst ? testOf(inst) : null;
    out.push({
      key: def.key, name: def.name, tags: [...def.tags], unproven: def.unproven, desc: def.desc, kind: def.kind, keyLabel: def.keyLabel, secretLabel: def.secretLabel, howTo: [...def.howTo], site: def.site, signup: def.signup, inviteCode: def.inviteCode, listed, isDefault: def.key === first,
      connected: connected && inst ? { instanceKey: inst.key, enabled: inst.enabled === 1, keySet: !!configSecret(cfg, "api_key"), secretSet: !!configSecret(cfg, "api_secret"), testOk: !!t?.ok, testAt: t?.at ?? null, testNote: t?.note ?? "", balanceUsd: t?.balanceUsd ?? "", plans: t?.plans ?? [] } : null,
    });
  }
  return out;
}
/** What the customer fills in for a GPT product: the ChatGPT session, sealed with the order and removed after delivery. */
const SESSION_FIELDS = JSON.stringify([{ key: "session_json", label: "ChatGPT 账号 Session", placeholder: "登录 chatgpt.com 后打开 chatgpt.com/api/auth/session，把页面上的全部内容复制粘贴到这里", required: true, secret: true, multiline: true }]);
/** The 办理方式 in the library for GPT products of one platform ("" = by hand), made once. */
async function ensureSessionMethod(ctx: Ctx, name: string, instanceKey: string, description: string): Promise<number> {
  const db = ctx.db<typeof schema>() as DB;
  const have = ((await db.select().from(schema.fulfillmentMethods).where(eq(schema.fulfillmentMethods.boundInstanceKey, instanceKey))) as (typeof schema.fulfillmentMethods.$inferSelect)[])
    .find((m) => m.flowId == null && (instanceKey ? true : m.name === name) && m.requiredFieldsJson.includes("\"session_json\""));
  if (have) {
    if (have.isActive !== 1) await db.update(schema.fulfillmentMethods).set({ isActive: 1 }).where(eq(schema.fulfillmentMethods.id, have.id));
    return have.id;
  }
  const sort = Number(((await db.select({ n: sql<number>`coalesce(max(sort_order), 0) + 1` }).from(schema.fulfillmentMethods))[0] as { n: number }).n);
  const ins = await db.insert(schema.fulfillmentMethods).values({ name, description, priceDeltaYuan: 0, boundInstanceKey: instanceKey, requiredFieldsJson: SESSION_FIELDS, requiredCapability: "", isActive: 1, sortOrder: sort }).returning({ id: schema.fulfillmentMethods.id });
  return ins[0]!.id;
}
/** The product offers this one 办理方式 (a GPT product has exactly one, so the customer never picks a wrong one). */
async function linkOnly(ctx: Ctx, specId: number, methodId: number): Promise<void> {
  const db = ctx.db<typeof schema>() as DB;
  await db.delete(schema.specFulfillmentMethods).where(eq(schema.specFulfillmentMethods.specId, specId));
  await db.insert(schema.specFulfillmentMethods).values({ specId, fulfillmentMethodId: methodId, sortOrder: 0 });
}
