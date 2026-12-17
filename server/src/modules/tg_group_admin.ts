// Telegram 群机器人: 店主把机器人拉进自己的 Telegram 群：进群人机验证、防广告、防冒充、管理指令、免费抽奖。
// 这家店没有机器人的钥匙：绑定、设置、抽奖和记录都在总控台（control/tg_group.ts，SA_CONTROL_URL + 自己的令牌 SA_CONTROL_TOKEN），总控台只让这家店碰它自己的群。
// 抽奖只负责展示和方便参加：免费，不和付款挂钩，奖品由店主自己发。
import { audit, checkScope } from "../actions";
import { isHostedShop } from "../core/hosted";
import { defineAction, z } from "../space-sdk";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
const plainReason = (r: unknown) => String(r ?? "").replace(/^refused:\s*/, "");

async function control(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const base = (process.env.SA_CONTROL_URL ?? "").trim().replace(/\/+$/, "");
  const shop = (process.env.SA_SHOP_ID ?? "").trim();
  const token = (process.env.SA_CONTROL_TOKEN ?? "").trim();
  if (!isHostedShop() || !base || !shop || !token) throw new Error("not_hosted: 这家店不是在 Q站 开的，没有这个功能");
  let res: Response;
  try {
    res = await fetch(`${base}/tg-group-api/${encodeURIComponent(shop)}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Error("control_unreachable: 平台暂时连不上，稍后再试");
  }
  if (!res.ok) throw new Error(`control_http: 平台暂时连不上（HTTP ${res.status}），稍后再试`);
  return (await res.json()) as Record<string, unknown>;
}
const settings = z.object({ captcha: z.boolean(), captchaSeconds: z.number(), linkBlockHours: z.number(), bannedWords: z.array(z.string()), protectedNames: z.array(z.string()), allowDomains: z.array(z.string()), welcome: z.string(), rules: z.string() });
const statusResponse = z.object({
  ok: z.boolean(), reason: z.string(), available: z.boolean(), botReady: z.boolean(), max: z.number(), username: z.string(),
  groups: z.array(z.object({ chatId: z.string(), title: z.string(), missing: z.string(), paused: z.boolean(), members: z.number(), waiting: z.number(), settings })),
  lotteries: z.array(z.object({ id: z.number(), chat_id: z.string(), prize: z.string(), winners: z.number(), ends_at: z.number(), max_entries: z.number(), status: z.string(), announced_at: z.number(), entries: z.number(), won: z.array(z.object({ name: z.string(), username: z.string(), won: z.number() })) })),
  log: z.array(z.object({ id: z.number(), chat_id: z.string(), at: z.number(), action: z.string(), user_id: z.string(), user_name: z.string(), user_username: z.string().default(""), by_name: z.string(), detail: z.string(), undone_at: z.number() })),
});
const emptyStatus = { available: false, botReady: false, max: 3, username: "", groups: [], lotteries: [], log: [] };
const answer = z.object({ ok: z.boolean(), reason: z.string() });
/** one change: owner or an operator with the right, the 总控台 decides, one line in this shop's log */
async function change(ctx: Parameters<typeof checkScope>[0], apiKey: string | undefined, action: string, auditAs: string, body: Record<string, unknown>, ownerOnly = false): Promise<{ ok: boolean; reason: string }> {
  const auth = await checkScope(ctx, apiKey, "settings:write", action);
  if (!auth.ok) return { ok: false, reason: auth.reason };
  if (ownerOnly && !auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有店主可以做这一步" };
  try {
    const r = await control(body);
    await audit(ctx, auth.caller.operatorType, auditAs, "owner_tg_group", { ok: r.ok === true }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
    return { ok: r.ok === true, reason: plainReason(r.reason) };
  } catch (e) {
    return { ok: false, reason: msg(e) };
  }
}

export const TgGroupAdminActions = {
  adminTgGroupStatus: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: statusResponse,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminTgGroupStatus");
      if (!auth.ok) return { ok: false, reason: auth.reason, ...emptyStatus };
      try {
        const r = await control({ op: "status" });
        return statusResponse.parse({ ...emptyStatus, ...r, ok: r.ok === true, reason: String(r.reason ?? "") });
      } catch (e) {
        return { ok: false, reason: msg(e), ...emptyStatus };
      }
    },
  }),
  /** a one-time link: it adds the bot to a group the owner picks, with the rights it needs */
  adminTgGroupBind: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), link: z.string(), code: z.string(), expiresAt: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminTgGroupBind");
      const none = { link: "", code: "", expiresAt: 0 };
      if (!auth.ok) return { ok: false, reason: auth.reason, ...none };
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有店主可以绑定", ...none };
      try {
        const r = await control({ op: "bind" });
        await audit(ctx, auth.caller.operatorType, "telegram.group_bind", "owner_tg_group", { ok: r.ok === true }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
        return { ok: r.ok === true, reason: String(r.reason ?? ""), link: String(r.link ?? ""), code: String(r.code ?? ""), expiresAt: Number(r.expiresAt ?? 0) || 0 };
      } catch (e) {
        return { ok: false, reason: msg(e), ...none };
      }
    },
  }),
  adminTgGroupSave: defineAction({
    request: z.object({ apiKey: z.string().optional(), chat: z.string().max(40), captcha: z.boolean(), captchaSeconds: z.number(), linkBlockHours: z.number(), bannedWords: z.string().max(20_000), protectedNames: z.string().max(5000), allowDomains: z.string().max(5000), welcome: z.string().max(2000), rules: z.string().max(5000) }),
    response: answer,
    handler: (ctx, { apiKey, ...a }) => change(ctx, apiKey, "adminTgGroupSave", "telegram.group_saved", { op: "settings", ...a, captcha: a.captcha ? "1" : "0" }),
  }),
  /** open on every plan: it only removes data */
  adminTgGroupUnbind: defineAction({
    request: z.object({ apiKey: z.string().optional(), chat: z.string().max(40), secondConfirm: z.boolean() }),
    response: answer,
    async handler(ctx, args) {
      if (!args.secondConfirm) return { ok: false, reason: "second_confirm_required: 解绑要再确认一次" };
      return change(ctx, args.apiKey, "adminTgGroupUnbind", "telegram.group_unbind", { op: "unbind", chat: args.chat }, true);
    },
  }),
  adminTgGroupUndo: defineAction({
    request: z.object({ apiKey: z.string().optional(), id: z.number().int() }),
    response: answer,
    handler: (ctx, args) => change(ctx, args.apiKey, "adminTgGroupUndo", "telegram.group_undo", { op: "undo", id: args.id }),
  }),
  adminTgDrawCreate: defineAction({
    request: z.object({ apiKey: z.string().optional(), chat: z.string().max(40), prize: z.string().max(100), winners: z.number().int(), endsAt: z.number(), maxEntries: z.number().int(), minMemberHours: z.number().int() }),
    response: answer,
    handler: (ctx, { apiKey, ...a }) => change(ctx, apiKey, "adminTgDrawCreate", "telegram.lottery_created", { op: "lottery", ...a }),
  }),
  adminTgDrawAgain: defineAction({
    request: z.object({ apiKey: z.string().optional(), id: z.number().int() }),
    response: answer,
    handler: (ctx, args) => change(ctx, args.apiKey, "adminTgDrawAgain", "telegram.lottery_redrawn", { op: "redraw", id: args.id }),
  }),
  /** open on every plan: it only stops one */
  adminTgDrawCancel: defineAction({
    request: z.object({ apiKey: z.string().optional(), id: z.number().int() }),
    response: answer,
    handler: (ctx, args) => change(ctx, args.apiKey, "adminTgDrawCancel", "telegram.lottery_cancelled", { op: "cancel", id: args.id }),
  }),
};
