// 地基 A + B (2026-10-25): the owner's handles on the foundation modules.
//   adminSiteGateStatus       maintenance + breaker state (the panel L3 builds on)
//   adminListDelayedChanges   receiving-account / address changes waiting for their 24 h
//   adminReleaseDelayedChange the owner lets one take effect now (owner key typed again)
//   adminRevokeDelayedChange  stop one before it takes effect
//   adminListHolds            open holds of a sub-order (order_holds)
// Merged into the action table in server.ts.
import { checkScope, ownerReauth } from "../actions";
import { defineAction, z } from "../space-sdk";
import { gateStatus } from "../core/site_gate";
import { pendingChanges, releaseEarly, revokeChange } from "../core/delayed_change";
import { openHolds } from "../core/holds";

export const FoundationAdminActions = {
  adminSiteGateStatus: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), maintenance: z.boolean(), breakerLevel: z.number(), breakerReason: z.string(), breakerBy: z.string(), breakerAt: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminSiteGateStatus");
      if (!auth.ok) return { ok: false, reason: auth.reason, maintenance: false, breakerLevel: 0, breakerReason: "", breakerBy: "", breakerAt: 0 };
      const g = gateStatus();
      return { ok: true, reason: "ok", maintenance: g.maintenance, breakerLevel: g.breaker.level, breakerReason: g.breaker.reason, breakerBy: g.breaker.by, breakerAt: g.breaker.at };
    },
  }),

  adminListDelayedChanges: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), changes: z.array(z.object({ id: z.string(), kind: z.string(), owner: z.string(), summary: z.string(), requestedBy: z.string(), requestedAt: z.number(), effectiveAt: z.number() })) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminListDelayedChanges");
      if (!auth.ok) return { ok: false, reason: auth.reason, changes: [] };
      return { ok: true, reason: "ok", changes: pendingChanges(ctx).map((r) => ({ id: r.id, kind: r.kind, owner: `${r.owner_kind}:${r.owner_id}`, summary: r.summary, requestedBy: r.requested_by, requestedAt: r.requested_at, effectiveAt: r.effective_at })) };
    },
  }),

  adminReleaseDelayedChange: defineAction({
    request: z.object({ apiKey: z.string(), confirmKey: z.string(), id: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      // only the owner, typing the key again (the same rule as switching an Alipay account)
      const re = await ownerReauth(ctx, args.apiKey, args.confirmKey, "adminReleaseDelayedChange", args.id);
      if (!re.ok) return { ok: false, reason: re.reason };
      const done = await releaseEarly(ctx, args.id, re.caller.operatorId || "owner");
      return done ? { ok: true, reason: "released" } : { ok: false, reason: "not_pending: 这条修改已经生效、撤销或不存在" };
    },
  }),

  adminRevokeDelayedChange: defineAction({
    request: z.object({ apiKey: z.string(), id: z.string(), reason: z.string().min(1).max(300) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminRevokeDelayedChange", args.id);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      return revokeChange(ctx, args.id, auth.caller.operatorId || auth.caller.operatorType, args.reason) ? { ok: true, reason: "revoked" } : { ok: false, reason: "not_pending: 这条修改已经生效、撤销或不存在" };
    },
  }),

  adminListHolds: defineAction({
    request: z.object({ apiKey: z.string(), kind: z.enum(["order", "card_application", "card_recharge", "gpt"]).default("order"), id: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), holds: z.array(z.object({ id: z.number(), source: z.string(), reason: z.string(), releaseBy: z.string(), createdAt: z.number() })) }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "orders:read", "adminListHolds", args.id);
      if (!auth.ok) return { ok: false, reason: auth.reason, holds: [] };
      return { ok: true, reason: "ok", holds: openHolds(ctx, { kind: args.kind, id: args.id }).map((h) => ({ id: h.id, source: h.source, reason: h.reason, releaseBy: h.release_by, createdAt: h.created_at })) };
    },
  }),
};
