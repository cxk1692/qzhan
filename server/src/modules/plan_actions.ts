// 套餐开关 (B 端清单第 3 步): the shop's plan as the admin sees it, and pasting a signed state by hand.
// The rules themselves are in core/plan.ts.
import { audit, checkScope } from "../actions";
import { DEFAULT_BASE } from "../core/brand";
import { isSelfHosted } from "../core/hosted";
import { applyPlanState, currentPlan, featureAllowed, PLAN_FEATURES, PLAN_NAMES, PLANS, readBbpayRedeem, readPlatformAi, readPlatformMail, type Stage } from "../core/plan";
import { now, sq } from "../core/db";
import { sealSecret } from "../plugins/secrets";
import { stateGet, stateSet } from "../core/job_state";
import { bbpayRedeem } from "../plugins/adapters/payments";
import { bbpayAccountInstance } from "../plugins/registry";
import { acceptAup, AUP_CHANGED, aupState, AUP_TEXT, AUP_VERSION, reviewList } from "../core/platform";
import { defineAction, z, type Ctx } from "../space-sdk";

const STAGE_TEXT: Record<Stage, string> = {
  active: "正常",
  grace: "已到期，宽限期内照常使用",
  frozen: "已到期：前台停止下单，后台只能查看",
  closed: "已停店",
  suspended: "已被平台停用",
};

export const PlanActions = {
  /** 后台顶部的套餐条: plan, paid-until, stage, whether the 总控台 was reached lately, each feature in or out. */
  adminPlanStatus: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({
      ok: z.boolean(), reason: z.string(), hosted: z.boolean(), selfHosted: z.boolean().default(false), selfRules: z.object({ words: z.array(z.string()), payIpCheck: z.boolean() }).optional(), plan: z.string(), planName: z.string(), stage: z.string(), stageText: z.string(),
      expiresAt: z.number(), stale: z.boolean(), fetchedAt: z.number(), hasState: z.boolean(),
      // 合规: the 禁售清单 to accept, and products waiting for the platform's review
      aupVersion: z.string(), aupAccepted: z.boolean(), aupText: z.string(), aupChanged: z.string(), review: z.array(z.object({ specId: z.number(), name: z.string(), words: z.array(z.string()) })),
      features: z.array(z.object({ key: z.string(), label: z.string(), allowed: z.boolean(), plan: z.string(), addon: z.string() })),
      // 官网自助开店 (2026-11-04): 实名 not yet approved (customers see 「即将开业」); where the owner renews on the Q站 官网
      kycPending: z.boolean(), renewUrl: z.string(), upgradeUrl: z.string().default(""),
      // 卖满 N 单再实名: the shop sold this many orders without 实名 — the owner is asked to get in touch (0 = nothing due)
      kycDue: z.number().default(0), kycDueYuan: z.number().default(0),
      // 预存 + 按单手续费 (2026-11-29): the shop pays a share of each order from its balance (on: false = 月费); next: a 月费 shop that
      // moves to fees when its paid time ends; topupUrl: where the owner tops up on the 官网
      fee: z.object({ on: z.boolean(), next: z.boolean(), rateBp: z.number(), balanceFen: z.number(), cumFen: z.number(), aiFen: z.number(), lowFen: z.number(), emptyAt: z.number(), topupUrl: z.string() }).default({ on: false, next: false, rateBp: 0, balanceFen: 0, cumFen: 0, aiFen: 0, lowFen: 0, emptyAt: 0, topupUrl: "" }),
    }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminPlanStatus");
      const empty = { hosted: false, plan: "", planName: "", stage: "", stageText: "", expiresAt: 0, stale: false, fetchedAt: 0, hasState: false, features: [], aupVersion: "", aupAccepted: true, aupText: "", aupChanged: "", review: [], kycPending: false, kycDue: 0, kycDueYuan: 0, renewUrl: "", upgradeUrl: "", fee: { on: false, next: false, rateBp: 0, balanceFen: 0, cumFen: 0, aiFen: 0, lowFen: 0, emptyAt: 0, topupUrl: "" } };
      if (!auth.ok) return { ok: false, reason: auth.reason, ...empty };
      const v = currentPlan(ctx);
      if (!v.hosted) return { ok: true, reason: "not_hosted", ...empty };
      // 单店版: no plan, no paid-until, nothing to renew, no 禁售清单 to accept; the review list is what hit the owner's own 禁售词
      if (isSelfHosted()) {
        return {
          ok: true, reason: "ok", ...empty, hosted: true, selfHosted: true, plan: v.plan, planName: "云兜 AI 订阅站", stage: v.stage, stageText: "所有功能都开着", hasState: true,
          aupAccepted: true, review: reviewList(ctx).map((r) => ({ specId: r.specId, name: r.name, words: r.words })),
          selfRules: { words: v.state?.blockedWords ?? [], payIpCheck: v.state?.payIpCheck === true },
          features: Object.entries(PLAN_FEATURES).map(([key, f]) => ({ key, label: f.label, allowed: featureAllowed(ctx, key), plan: "", addon: "" })),
        };
      }
      return {
        ok: true, reason: "ok", hosted: true, plan: v.plan, planName: PLAN_NAMES[v.plan], stage: v.stage, stageText: STAGE_TEXT[v.stage],
        expiresAt: v.state?.expiresAt ?? 0, stale: v.stale, fetchedAt: v.fetchedAt, hasState: !!v.state,
        aupVersion: AUP_VERSION, aupAccepted: aupState(ctx)?.version === AUP_VERSION, aupText: AUP_TEXT, aupChanged: (() => { const a = aupState(ctx); return a && a.version !== AUP_VERSION ? AUP_CHANGED : ""; })(), review: reviewList(ctx).map((r) => ({ specId: r.specId, name: r.name, words: r.words })),
        features: Object.entries(PLAN_FEATURES).map(([key, f]) => {
          // 功能挂件: the lowest tier that has it, as the 总控台 says now; "" = not in any tier
          const tiers = v.state?.tiers?.[key];
          const low = tiers ? (PLANS.find((p) => tiers.includes(p)) ?? null) : f.plan ?? null;
          // addon: sold on its own below that tier (AI 客服 is not since 2026-12-05: 专业版、旗舰版自带)
          return { key, label: f.label, allowed: featureAllowed(ctx, key), plan: low ? PLAN_NAMES[low] : "", addon: f.addon && f.addonFrom !== (low ?? f.plan) ? f.addon : "" };
        }),
        kycPending: v.state?.kycPending === true,
        kycDue: v.state?.kycPending === true ? 0 : v.state?.kycDue ?? 0,
        kycDueYuan: v.state?.kycPending === true || !v.state?.kycDue ? 0 : v.state?.kycDueYuan ?? 0,
        renewUrl: `${DEFAULT_BASE}/#/qzhan/renew?shop=${encodeURIComponent((process.env.SA_SHOP_ID ?? "").trim())}`,
        // 升级 / 加购 on the 官网 (第 3 步): the page takes &plan=… or &addon=…
        upgradeUrl: `${DEFAULT_BASE}/#/qzhan/upgrade?shop=${encodeURIComponent((process.env.SA_SHOP_ID ?? "").trim())}`,
        fee: (() => {
          const f = v.state?.fee, n = v.state?.feeNext;
          return { on: !!f, next: !!n, rateBp: f?.rateBp ?? 0, balanceFen: f?.balanceFen ?? n?.balanceFen ?? 0, cumFen: f?.cumFen ?? 0, aiFen: f?.aiFen ?? 0, lowFen: f?.lowFen ?? 0, emptyAt: f?.emptyAt ?? 0,
            topupUrl: `${DEFAULT_BASE}/#/qzhan/topup?shop=${encodeURIComponent((process.env.SA_SHOP_ID ?? "").trim())}` };
        })(),
      };
    },
  }),

  /** The 总控台 pushes a new state the moment it changes (renewal, suspension). The signature is the proof: anyone may
   *  send one, only a valid, newer state for this shop is taken. */
  planStatePush: defineAction({
    request: z.object({ signed: z.string().min(10).max(120_000) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const r = applyPlanState(ctx, args.signed, "push");
      if (r.ok) ctx.invalidateQueries();
      return { ok: r.ok, reason: r.reason };
    },
  }),

  /** BBpay 续期: the 总控台 hands over a renewal code it got from BBpay; the shop redeems it
 * with the owner's own BBpay key, so the owner does nothing. The signature is the proof; no key yet → the 总控台 mails
 * the code instead. A second push of the same code is BBpay's replay, never a second month. */
  bbpayRedeemPush: defineAction({
    request: z.object({ signed: z.string().min(10).max(4000) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), expiresAt: z.number(), months: z.number() }),
    async handler(ctx, args) {
      const m = readBbpayRedeem(args.signed);
      if (!m.ok) return { ok: false, reason: m.reason, expiresAt: 0, months: 0 };
      const inst = await bbpayAccountInstance(ctx);
      if (!inst) return { ok: false, reason: "no_bbpay_key: 店里还没填 BBpay 密钥", expiresAt: 0, months: 0 };
      const r = await bbpayRedeem(inst, m.code);
      await audit(ctx, "system", r.ok ? "bbpay.redeemed" : "bbpay.redeem_failed", "bbpay", { code: `…${m.code.slice(-4)}`, idem: m.idem, ...(r.ok ? { months: r.months, expiresAt: r.expiresAt, replayed: r.replayed } : { reason: r.reason }) }, { operatorType: "system" });
      if (!r.ok) return { ok: false, reason: r.reason, expiresAt: 0, months: 0 };
      if (r.expiresAt > Number(stateGet(ctx, "bbpay_paid_until", "0"))) stateSet(ctx, "bbpay_paid_until", String(r.expiresAt));
      return { ok: true, reason: r.replayed ? "replayed" : "redeemed", expiresAt: r.expiresAt, months: r.months };
    },
  }),

  /** 发信自动配好 (后台重整第 6 步): the 总控台 hands over this shop's sending address (<shop>.<our sending domain>) with a key that
   *  can only send from it, and/or pauses / resumes the shop's mail (too many bounces or complaints). The signature is the proof. */
  platformMailPush: defineAction({
    request: z.object({ signed: z.string().min(10).max(4000) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const m = readPlatformMail(args.signed);
      if (!m.ok) return { ok: false, reason: m.reason };
      let reason = "nothing";
      if (m.paused !== undefined) {
        stateSet(ctx, "mail_paused", m.paused);
        await audit(ctx, "system", m.paused ? "email.paused_by_platform" : "email.resumed_by_platform", "email", { reason: m.paused });
        reason = m.paused ? "paused" : "resumed";
      }
      if (m.from && (m.key || m.relay)) reason = await setPlatformMail(ctx, m.from, m.key, m.dailyLimit);
      return { ok: true, reason };
    },
  }),

  /** AI 客服由平台提供: the 总控台 hands over (or takes back) the platform's key; kept sealed, never shown to the owner */
  platformAiPush: defineAction({
    request: z.object({ signed: z.string().min(10).max(4000) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const m = readPlatformAi(args.signed);
      if (!m.ok) return { ok: false, reason: m.reason };
      const db = sq(ctx);
      const put = (k: string, v: string) => db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
      put("ai_platform_key", m.key ? sealSecret(m.key) : "");
      put("ai_platform_model", m.model);
      await audit(ctx, "system", m.key ? "ai_support.platform_key_set" : "ai_support.platform_key_removed", "ai_support", { model: m.model });
      return { ok: true, reason: m.key ? "set" : "removed" };
    },
  }),

  /** 合规: the owner accepts the current 禁售清单 (version, time and who are recorded). */
  adminAcceptAup: defineAction({
    request: z.object({ apiKey: z.string(), version: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminAcceptAup");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有店主（所有者）可以同意" };
      if (args.version !== AUP_VERSION) return { ok: false, reason: "aup_outdated: 禁售清单刚更新了，请刷新页面看新版本" };
      acceptAup(ctx, auth.caller.operatorId || auth.caller.operatorType);
      return { ok: true, reason: "accepted" };
    },
  }),

  /** The owner pastes a state the 总控台 signed (when the shop cannot reach it). Only a valid, newer state is taken. */
  adminApplyPlanState: defineAction({
    request: z.object({ apiKey: z.string(), signed: z.string().min(10).max(8000) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), turnedOff: z.array(z.string()) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminApplyPlanState");
      if (!auth.ok) return { ok: false, reason: auth.reason, turnedOff: [] };
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有店主（所有者）可以导入授权状态", turnedOff: [] };
      const r = applyPlanState(ctx, args.signed, "pasted");
      if (r.ok) await audit(ctx, auth.caller.operatorType, "plan.state_pasted", "plan", { reason: r.reason, turnedOff: r.turnedOff }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      ctx.invalidateQueries();
      return r;
    },
  }),
};

/** The shop's main email account (the one most 发信场景 use) becomes the platform's: Resend, live, from <from>, the key sealed.
 * An owner who switched to a mail service of their own keeps it (a live account that is not ours is left alone).
 * No key: the address only; the mail goes through the 总控台, and a Resend key the platform gave
 * before stays as the fallback. */
async function setPlatformMail(ctx: Ctx, from: string, key: string, dailyLimit: number): Promise<string> {
  const db = sq(ctx);
  type Row = { id: number; key: string; mode: string; provider_type: string; config_json: string; from_address: string };
  const top = db.query("SELECT instance_key k, COUNT(*) n FROM email_scenarios GROUP BY instance_key ORDER BY n DESC LIMIT 1").get() as { k: string } | null;
  let inst = (top ? db.query("SELECT id, key, mode, provider_type, config_json, from_address FROM email_instances WHERE key = ?").get(top.k) : null) as Row | null;
  inst ??= db.query("SELECT id, key, mode, provider_type, config_json, from_address FROM email_instances ORDER BY id LIMIT 1").get() as Row | null;
  let cfg: Record<string, unknown> = {};
  try { cfg = JSON.parse(inst?.config_json || "{}") as Record<string, unknown>; } catch { cfg = {}; }
  const host = (a: string) => (a.split("@")[1] ?? "").toLowerCase();
  const ours = cfg.platform === true || (!!inst?.from_address && host(inst.from_address) === host(from));
  if (inst && inst.mode === "live" && inst.provider_type !== "mock" && !ours) return "owner_own_mail";
  const siteName = ((db.query("SELECT value FROM settings WHERE key = 'site_name'").get() as { value: string } | null)?.value ?? "").trim() || "店铺";
  delete cfg.resend_api_key; delete cfg.mockNote;
  const keep = !key && ours && typeof cfg.resend_api_key_enc === "string" ? cfg.resend_api_key_enc : "";
  if (!key && !keep) delete cfg.resend_api_key_enc;
  const config = JSON.stringify({ ...cfg, apiProvider: key || keep ? "Resend" : "Cloudflare", platform: true, ...(key ? { resend_api_key_enc: sealSecret(key) } : {}) });
  const daily = dailyLimit > 0 ? dailyLimit : 300;
  if (inst) {
    db.query("UPDATE email_instances SET mode = 'live', provider_type = 'api', config_json = ?, from_name = ?, from_address = ?, status = 'enabled', last_test_ok = 1, daily_limit = ? WHERE id = ?").run(config, siteName, from, daily, inst.id);
  } else {
    db.query("INSERT INTO email_instances (key, name, mode, provider_type, config_json, from_name, from_address, env_ref, daily_limit, status, last_test_ok, created_at) VALUES ('email-platform', '主发信', 'live', 'api', ?, ?, ?, '', ?, 'enabled', 1, ?)").run(config, siteName, from, daily, now());
    db.query("UPDATE email_scenarios SET instance_key = 'email-platform'").run();
  }
  // 第 9 次核对 H: the shop knows the domain the platform's addresses are on (actions.ts ourMailAddress)
  stateSet(ctx, "platform_mail_domain", host(from));
  await audit(ctx, "system", "email.platform_mail_set", "email", { from, instance: inst?.key ?? "email-platform", resendKey: key ? "new" : keep ? "kept" : "none" });
  ctx.invalidateQueries();
  return "set";
}
