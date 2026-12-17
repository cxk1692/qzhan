// L3 · 熔断 (phase5-breaker.md): the owner's panel 「安全和系统 › 紧急熔断」 and the storefront notice.
// Every changing action is the owner's alone (店主专用); another admin key only reads.
//   level       adminBreakerRaise (TOTP) · adminBreakerLower (TOTP + checklist + recovery report, one step)
//   TOTP        adminBreakerTotpSetup / Confirm (熔断专用验证器, 10 backup codes)
//   Telegram    adminBreakerSetPassphrase (hash only)
//   local       adminBreakerTripLocal · adminBreakerReleaseLocal
//   queue       adminBreakerQueue · adminBreakerReleaseHold · adminBreakerReleaseAll
//   recovery    adminBreakerRunRecon · adminBreakerGetRecon
//   rules       adminBreakerRules · adminBreakerUpdateRule · adminBreakerHits · adminBreakerCancelHit
//   storefront  getSiteNotice (level → the neutral notice)
// Merged into the action table in server.ts; categories in core/action_categories.ts.
import { audit, checkScope } from "../actions";
import { stepUp } from "../auth";
import { defineAction, z, type Ctx } from "../space-sdk";
import { breakerTotpBound, breakerTotpConfirm, breakerTotpSetup, verifyBreakerTotp } from "../core/identity";
import { breakerLevel, gateStatus } from "../core/site_gate";
import { siteName } from "../core/brand";
import {
  FEATURE_LABELS, FEATURES, LEVEL_NAMES, LOCAL_ACTIONS, LOCAL_SCOPES, RELEASE_CHECKLIST, SCOPE_LABELS,
  breakerOverview, breakerQueue, cancelReleaseAll, ownerLowerLevel, ownerRaiseLevel, releaseBreakerHold,
  releaseLocal, requestReleaseAll, setTelegramPassphrase, tripLocal, type LocalAction, type LocalScope, manualBreakerOn,
} from "../core/breaker";
import { ACTION_LABELS, actionThreshold, cancelHit, loadRules, ruleDef, updateRule, weeklyReport, type HitRow } from "../core/breaker_rules";
import { runRecon, storedRecon, VERDICT_LABELS, type ReconReport } from "../core/breaker_recon";
import { sq } from "../core/db";

const okReason = z.object({ ok: z.boolean(), reason: z.string() });

/** The owner only (another admin key may read the panel, never change it). */
async function ownerOnly(ctx: Ctx, apiKey: string, action: string, target = ""): Promise<{ ok: true; by: string } | { ok: false; reason: string }> {
  const auth = await checkScope(ctx, apiKey, "settings:write", action, target);
  if (!auth.ok) return auth;
  if (!auth.caller.isOwner) {
    await audit(ctx, auth.caller.operatorType, "auth.denied", target || action, { action, reason: "owner_only" }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
    return { ok: false, reason: "owner_only: 熔断只有店主本人可以操作" };
  }
  return { ok: true, by: `owner#${auth.caller.operatorId || "?"}` };
}

const localOut = z.object({ id: z.number(), scope: z.string(), scopeLabel: z.string(), scopeId: z.string(), action: z.string(), reason: z.string(), source: z.string(), ruleKey: z.string(), trippedAt: z.number(), trippedBy: z.string(), expiresAt: z.number().nullable() });
const hitOut = z.object({ id: z.number(), ruleKey: z.string(), title: z.string(), mode: z.string(), stage: z.string(), scope: z.string(), value: z.number(), threshold: z.number(), outcome: z.string(), executeAt: z.number().nullable(), decidedBy: z.string(), createdAt: z.number(), detail: z.string() });
const toHit = (h: HitRow) => ({ id: h.id, ruleKey: h.rule_key, title: ruleDef(h.rule_key)?.title ?? h.rule_key, mode: h.mode, stage: h.stage, scope: h.scope_type === "site" ? "全站" : `${h.scope_type}:${h.scope_id}`, value: h.value, threshold: h.threshold, outcome: h.outcome, executeAt: h.execute_at, decidedBy: h.decided_by, createdAt: h.created_at, detail: h.detail_json });

export const BreakerActions = {
  // the storefront and the agent portal show the neutral notice while the level is ≥ 1
  getSiteNotice: defineAction({
    request: z.object({}),
    response: z.object({ level: z.number(), maintenance: z.boolean() }),
    async handler() {
      const g = gateStatus();
      return { level: g.breaker.level, maintenance: g.maintenance };
    },
  }),

  adminBreakerOverview: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), maintenance: z.boolean(), level: z.number(), levelName: z.string(), levelReason: z.string(), levelBy: z.string(), levelAt: z.number(),
      manualEnabled: z.boolean(), autoEnabled: z.boolean(), totpBound: z.boolean(), passphraseSet: z.boolean(),
      episode: z.object({ id: z.number(), startedAt: z.number(), maxLevel: z.number(), reason: z.string(), via: z.string(), endedAt: z.number().nullable(), reconAt: z.number().nullable() }).nullable(),
      locals: z.array(localOut), legacy: z.object({ usdtPatrol: z.object({ tripped: z.boolean(), reason: z.string(), trippedAt: z.number().nullable() }), superWatchdog: z.object({ tripped: z.boolean(), reason: z.string() }) }),
      queueCount: z.number(), releaseAll: z.boolean(), pendingHits: z.array(hitOut),
      checklist: z.array(z.object({ key: z.string(), label: z.string() })), levelNames: z.array(z.string()),
      scopes: z.array(z.object({ key: z.string(), label: z.string() })), features: z.array(z.object({ key: z.string(), label: z.string() })),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminBreakerOverview");
      const lists = { checklist: RELEASE_CHECKLIST.map((c) => ({ key: c.key, label: c.label })), levelNames: [...LEVEL_NAMES], scopes: LOCAL_SCOPES.map((k) => ({ key: k, label: SCOPE_LABELS[k] })), features: FEATURES.map((k) => ({ key: k, label: FEATURE_LABELS[k] })) };
      if (!auth.ok) return { ok: false, reason: auth.reason, maintenance: false, level: 0, levelName: "", levelReason: "", levelBy: "", levelAt: 0, manualEnabled: false, autoEnabled: false, totpBound: false, passphraseSet: false, episode: null, locals: [], legacy: { usdtPatrol: { tripped: false, reason: "", trippedAt: null }, superWatchdog: { tripped: false, reason: "" } }, queueCount: 0, releaseAll: false, pendingHits: [], ...lists };
      const o = breakerOverview(ctx);
      const pending = sq(ctx).query("SELECT * FROM breaker_rule_hits WHERE outcome = 'pending' ORDER BY id").all() as HitRow[];
      return {
        ok: true, reason: "ok", maintenance: o.maintenance, level: o.level, levelName: LEVEL_NAMES[o.level], levelReason: o.reason, levelBy: o.by, levelAt: o.at,
        manualEnabled: o.manualEnabled, autoEnabled: o.autoEnabled, totpBound: o.totpBound, passphraseSet: o.passphraseSet,
        episode: o.episode ? { id: o.episode.id, startedAt: o.episode.started_at, maxLevel: o.episode.max_level, reason: o.episode.reason, via: o.episode.via, endedAt: o.episode.ended_at, reconAt: o.episode.recon_at } : null,
        locals: o.locals.map((r) => ({ id: r.id, scope: r.scope_type, scopeLabel: SCOPE_LABELS[r.scope_type] ?? r.scope_type, scopeId: r.scope_type === "feature" ? `${r.scope_id}（${FEATURE_LABELS[r.scope_id as keyof typeof FEATURE_LABELS] ?? r.scope_id}）` : r.scope_id, action: r.action, reason: r.reason, source: r.source, ruleKey: r.rule_key, trippedAt: r.tripped_at, trippedBy: r.tripped_by, expiresAt: r.expires_at })),
        legacy: o.legacy, queueCount: o.queueCount, releaseAll: !!o.releaseAll, pendingHits: pending.map(toHit), ...lists,
      };
    },
  }),

  adminBreakerRaise: defineAction({
    request: z.object({ apiKey: z.string(), level: z.number().int().min(1).max(3), reason: z.string().min(1).max(300), totp: z.string().max(20).default("") }),
    response: okReason,
    async handler(ctx, args) {
      const own = await ownerOnly(ctx, args.apiKey, "adminBreakerRaise", `level:${args.level}`);
      if (!own.ok) return own;
      const su = breakerTotpBound(ctx) ? { ok: true as const } : await stepUp(ctx, args.apiKey);
      if (!su.ok) return su;
      const r = await ownerRaiseLevel(ctx, { level: args.level, reason: args.reason, by: own.by, totp: args.totp, stepUpOk: true });
      ctx.invalidateQueries();
      return r.ok ? { ok: true, reason: `raised: ${LEVEL_NAMES[r.from]} → ${LEVEL_NAMES[args.level]}` } : r;
    },
  }),

  adminBreakerLower: defineAction({
    request: z.object({ apiKey: z.string(), totp: z.string().min(1).max(20), checklist: z.record(z.string(), z.boolean()).default({}), note: z.string().max(300).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), level: z.number() }),
    async handler(ctx, args) {
      const own = await ownerOnly(ctx, args.apiKey, "adminBreakerLower");
      if (!own.ok) return { ...own, level: breakerLevel() };
      const r = await ownerLowerLevel(ctx, { by: own.by, totp: args.totp, checklist: args.checklist, note: args.note });
      ctx.invalidateQueries();
      return r.ok ? { ok: true, reason: `lowered: ${LEVEL_NAMES[r.from]} → ${LEVEL_NAMES[r.to]}`, level: r.to } : { ...r, level: breakerLevel() };
    },
  }),

  adminBreakerTotpSetup: defineAction({
    request: z.object({ apiKey: z.string(), currentCode: z.string().max(20).default("") }),
    response: z.object({ ok: z.boolean(), reason: z.string(), otpauthUrl: z.string(), backupCodes: z.array(z.string()) }),
    async handler(ctx, args) {
      const own = await ownerOnly(ctx, args.apiKey, "adminBreakerTotpSetup");
      if (!own.ok) return { ...own, otpauthUrl: "", backupCodes: [] };
      // binding a new one replaces the old: the old one (or a backup code) must be typed first
      if (breakerTotpBound(ctx)) {
        if (!verifyBreakerTotp(ctx, args.currentCode)) return { ok: false, reason: "bad_totp: 要换紧急停止专用验证器，先输入现在这个的 6 位码（或一个备份码）", otpauthUrl: "", backupCodes: [] };
      } else {
        const su = await stepUp(ctx, args.apiKey);
        if (!su.ok) return { ...su, otpauthUrl: "", backupCodes: [] };
      }
      const s = breakerTotpSetup(ctx);
      return { ok: true, reason: "pending_confirm", otpauthUrl: s.otpauthUrl, backupCodes: s.backupCodes };
    },
  }),

  adminBreakerTotpConfirm: defineAction({
    request: z.object({ apiKey: z.string(), code: z.string().min(6).max(8) }),
    response: okReason,
    async handler(ctx, args) {
      const own = await ownerOnly(ctx, args.apiKey, "adminBreakerTotpConfirm");
      if (!own.ok) return own;
      return breakerTotpConfirm(ctx, args.code) ? { ok: true, reason: "bound" } : { ok: false, reason: `bad_totp: 验证码不对，看手机验证器里「${siteName(ctx)} 紧急停止」那一条的 6 位数字` };
    },
  }),

  adminBreakerSetPassphrase: defineAction({
    request: z.object({ apiKey: z.string(), passphrase: z.string().min(1).max(200) }),
    response: okReason,
    async handler(ctx, args) {
      const own = await ownerOnly(ctx, args.apiKey, "adminBreakerSetPassphrase");
      if (!own.ok) return own;
      const su = await stepUp(ctx, args.apiKey);
      if (!su.ok) return su;
      return setTelegramPassphrase(ctx, args.passphrase, own.by);
    },
  }),

  adminBreakerTripLocal: defineAction({
    request: z.object({ apiKey: z.string(), scope: z.enum(LOCAL_SCOPES), id: z.string().min(1).max(200), action: z.enum(LOCAL_ACTIONS).default("stop"), reason: z.string().min(1).max(300) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), id: z.number() }),
    async handler(ctx, args) {
      const own = await ownerOnly(ctx, args.apiKey, "adminBreakerTripLocal", `${args.scope}:${args.id}`);
      if (!own.ok) return { ...own, id: 0 };
      if (!manualBreakerOn(ctx)) return { ok: false, reason: "breaker_manual_off: 手动熔断开关还没打开", id: 0 };
      const r = await tripLocal(ctx, { scope: args.scope as LocalScope, id: args.id, action: args.action as LocalAction, reason: args.reason, source: "manual", by: own.by });
      ctx.invalidateQueries();
      return r.ok ? { ok: true, reason: r.already ? "already_tripped" : "tripped", id: r.id } : { ...r, id: 0 };
    },
  }),

  adminBreakerReleaseLocal: defineAction({
    request: z.object({ apiKey: z.string(), id: z.number().int(), totp: z.string().max(20).default(""), note: z.string().max(300).default("") }),
    response: okReason,
    async handler(ctx, args) {
      const own = await ownerOnly(ctx, args.apiKey, "adminBreakerReleaseLocal", String(args.id));
      if (!own.ok) return own;
      if (breakerTotpBound(ctx)) {
        if (!verifyBreakerTotp(ctx, args.totp)) return { ok: false, reason: "bad_totp: 紧急停止验证码不对或已经用过" };
      } else {
        const su = await stepUp(ctx, args.apiKey);
        if (!su.ok) return su;
      }
      const done = await releaseLocal(ctx, args.id, own.by, args.note);
      ctx.invalidateQueries();
      return done ? { ok: true, reason: "released" } : { ok: false, reason: "not_open: 这条局部熔断已经解除或不存在" };
    },
  }),

  adminBreakerQueue: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), releaseAll: z.boolean(), perMinute: z.number(), rows: z.array(z.object({ holdId: z.number(), kind: z.string(), id: z.string(), reason: z.string(), heldAt: z.number(), specName: z.string(), email: z.string(), payableYuan: z.number(), paidAt: z.number().nullable(), riskScore: z.number(), floorProblem: z.string(), riskBand: z.string() })) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:read", "adminBreakerQueue");
      if (!auth.ok) return { ok: false, reason: auth.reason, releaseAll: false, perMinute: 0, rows: [] };
      const per = Number((sq(ctx).query("SELECT value FROM settings WHERE key = 'breaker_release_per_min'").get() as { value: string } | null)?.value ?? 10) || 10;
      return { ok: true, reason: "ok", releaseAll: !!breakerOverview(ctx).releaseAll, perMinute: per, rows: breakerQueue(ctx) };
    },
  }),

  adminBreakerReleaseHold: defineAction({
    request: z.object({ apiKey: z.string(), kind: z.enum(["order", "card_application", "card_recharge", "gpt"]).default("order"), id: z.string().min(1) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), delivered: z.boolean() }),
    async handler(ctx, args) {
      const own = await ownerOnly(ctx, args.apiKey, "adminBreakerReleaseHold", args.id);
      if (!own.ok) return { ...own, delivered: false };
      const r = await releaseBreakerHold(ctx, { kind: args.kind, id: args.id }, own.by);
      ctx.invalidateQueries();
      return r;
    },
  }),

  adminBreakerReleaseAll: defineAction({
    request: z.object({ apiKey: z.string(), cancel: z.boolean().default(false) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), queued: z.number() }),
    async handler(ctx, args) {
      const own = await ownerOnly(ctx, args.apiKey, "adminBreakerReleaseAll");
      if (!own.ok) return { ...own, queued: 0 };
      if (args.cancel) { cancelReleaseAll(ctx); await audit(ctx, "owner", "breaker.queue_release_all_stopped", "order_holds", {}, { operatorType: "owner", operatorId: own.by }); return { ok: true, reason: "stopped", queued: 0 }; }
      return requestReleaseAll(ctx, own.by);
    },
  }),

  adminBreakerRunRecon: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), report: z.custom<ReconReport>().nullable(), verdictLabels: z.record(z.string(), z.string()) }),
    async handler(ctx, args) {
      const own = await ownerOnly(ctx, args.apiKey, "adminBreakerRunRecon");
      if (!own.ok) return { ...own, report: null, verdictLabels: VERDICT_LABELS };
      const report = await runRecon(ctx, { by: own.by });
      return { ok: true, reason: "ok", report, verdictLabels: VERDICT_LABELS };
    },
  }),

  adminBreakerGetRecon: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), report: z.custom<ReconReport>().nullable(), verdictLabels: z.record(z.string(), z.string()) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:read", "adminBreakerGetRecon");
      if (!auth.ok) return { ok: false, reason: auth.reason, report: null, verdictLabels: VERDICT_LABELS };
      return { ok: true, reason: "ok", report: storedRecon(ctx), verdictLabels: VERDICT_LABELS };
    },
  }),

  adminBreakerRules: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), autoEnabled: z.boolean(), weeklyText: z.string(),
      rules: z.array(z.object({
        key: z.string(), kind: z.string(), group: z.string(), title: z.string(), desc: z.string(), unit: z.string(), enabled: z.boolean(), mode: z.string(),
        alertThreshold: z.number(), actionThreshold: z.number(), effectiveThreshold: z.number(), windowSec: z.number(), action: z.string(), actionLabel: z.string(),
        cancelWindowSec: z.number(), floor: z.number(), multiplier: z.number(), minCount: z.number(), points: z.number(),
        hits7d: z.object({ logged: z.number(), alerted: z.number(), executed: z.number(), cancelled: z.number() }), updatedBy: z.string(), updatedAt: z.number(),
      })),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminBreakerRules");
      if (!auth.ok) return { ok: false, reason: auth.reason, autoEnabled: false, weeklyText: "", rules: [] };
      const report = weeklyReport(ctx);
      const auto = (sq(ctx).query("SELECT value FROM settings WHERE key = 'breaker_auto_enabled'").get() as { value: string } | null)?.value === "1";
      return {
        ok: true, reason: "ok", autoEnabled: auto, weeklyText: report.text,
        rules: loadRules(ctx).map((r) => {
          const d = ruleDef(r.key);
          const h = report.rows.find((x) => x.key === r.key);
          return {
            key: r.key, kind: r.kind, group: d?.group ?? "", title: d?.title ?? r.title, desc: d?.desc ?? "（这条规则的代码已经不在了）", unit: d?.unit ?? "", enabled: r.enabled === 1, mode: r.mode,
            alertThreshold: r.alert_threshold, actionThreshold: r.action_threshold, effectiveThreshold: r.kind === "breaker" ? actionThreshold(ctx, r) : r.action_threshold, windowSec: r.window_sec,
            action: r.action, actionLabel: ACTION_LABELS[r.action] ?? r.action, cancelWindowSec: r.cancel_window_sec, floor: r.floor, multiplier: r.multiplier, minCount: r.min_count, points: r.points,
            hits7d: { logged: h?.logged ?? 0, alerted: h?.alerted ?? 0, executed: h?.executed ?? 0, cancelled: h?.cancelled ?? 0 }, updatedBy: r.updated_by, updatedAt: r.updated_at,
          };
        }),
      };
    },
  }),

  adminBreakerUpdateRule: defineAction({
    request: z.object({
      apiKey: z.string(), key: z.string().min(1).max(80),
      enabled: z.boolean().optional(), mode: z.enum(["log", "live"]).optional(),
      alertThreshold: z.number().optional(), actionThreshold: z.number().optional(), windowSec: z.number().int().optional(), cancelWindowSec: z.number().int().optional(),
      floor: z.number().optional(), multiplier: z.number().optional(), minCount: z.number().int().optional(), points: z.number().int().optional(),
    }),
    response: okReason,
    async handler(ctx, args) {
      const own = await ownerOnly(ctx, args.apiKey, "adminBreakerUpdateRule", args.key);
      if (!own.ok) return own;
      // switching a rule to 真执行 is a money-grade change: a fresh login TOTP
      if (args.mode === "live") { const su = await stepUp(ctx, args.apiKey); if (!su.ok) return su; }
      const why = updateRule(ctx, args.key, {
        enabled: args.enabled === undefined ? undefined : args.enabled ? 1 : 0, mode: args.mode,
        alert_threshold: args.alertThreshold, action_threshold: args.actionThreshold, window_sec: args.windowSec, cancel_window_sec: args.cancelWindowSec,
        floor: args.floor, multiplier: args.multiplier, min_count: args.minCount, points: args.points,
      }, own.by);
      return why ? { ok: false, reason: why } : { ok: true, reason: "saved" };
    },
  }),

  adminBreakerHits: defineAction({
    request: z.object({ apiKey: z.string(), ruleKey: z.string().max(80).default(""), limit: z.number().int().min(1).max(500).default(100) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), hits: z.array(hitOut) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminBreakerHits");
      if (!auth.ok) return { ok: false, reason: auth.reason, hits: [] };
      const rows = (args.ruleKey
        ? sq(ctx).query("SELECT * FROM breaker_rule_hits WHERE rule_key = ? ORDER BY id DESC LIMIT ?").all(args.ruleKey, args.limit)
        : sq(ctx).query("SELECT * FROM breaker_rule_hits ORDER BY id DESC LIMIT ?").all(args.limit)) as HitRow[];
      return { ok: true, reason: "ok", hits: rows.map(toHit) };
    },
  }),

  adminBreakerCancelHit: defineAction({
    request: z.object({ apiKey: z.string(), id: z.number().int() }),
    response: okReason,
    async handler(ctx, args) {
      const own = await ownerOnly(ctx, args.apiKey, "adminBreakerCancelHit", String(args.id));
      if (!own.ok) return own;
      const text = await cancelHit(ctx, args.id, own.by);
      return { ok: text.startsWith("已取消"), reason: text };
    },
  }),
};
