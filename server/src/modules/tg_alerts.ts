// Telegram 提醒 (2026-11-06, 官网专业版起写的「Telegram 订单提醒」): 托管店的店主在后台绑定自己的 Telegram，新付款、待核对收款、待人工发货
// 每分钟最多一条，异常提醒马上发。这家店没有机器人的钥匙：绑定、谁绑了、发消息都在总控台（SA_CONTROL_URL，带自己的令牌 SA_CONTROL_TOKEN；
// control/telegram.ts）。店里交出去的只有笔数和固定的标题，所以一家店出了事，也碰不到别的店主，更没有卡密和顾客资料可发。
import { audit, checkScope, ownerOrderCounts, registerEmailTick } from "../actions";
import { OWNER_TG_PREFIX } from "../core/alerts";
import { now, settingRaw, sq } from "../core/db";
import { isHostedShop } from "../core/hosted";
import { stateGet, stateSet } from "../core/job_state";
import { featureAllowed, readTgStatusAsk } from "../core/plan";
import { defineAction, z, type Ctx } from "../space-sdk";
import { dropTgOpsRef, pruneTgOpsRefs, TG_MANAGE, tgCaps, tgSpentTodayFen, TgManageActions } from "./tg_manage";

const CLOCK = "owner_tg_digest_at";
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/** one call to the 总控台's /tg/<shop> with this shop's token */
async function control(method: "GET" | "POST", body?: unknown): Promise<Record<string, unknown>> {
  const base = (process.env.SA_CONTROL_URL ?? "").trim().replace(/\/+$/, "");
  const shop = (process.env.SA_SHOP_ID ?? "").trim();
  const token = (process.env.SA_CONTROL_TOKEN ?? "").trim();
  if (!isHostedShop() || !base || !shop || !token) throw new Error("not_hosted: 这家店不是在 Q站 开的，没有这个功能");
  let res: Response;
  try {
    res = await fetch(`${base}/tg/${encodeURIComponent(shop)}`, {
      method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("control_unreachable: 平台暂时连不上，稍后再试");
  }
  if (!res.ok) throw new Error(`control_http: 平台暂时连不上（HTTP ${res.status}），稍后再试`);
  return (await res.json()) as Record<string, unknown>;
}

/** The jobs' minute (emailTick): what is new goes to the 总控台. A failed call leaves the clock and the queue alone, so the next minute says it all. */
export async function tgMinute(ctx: Ctx): Promise<number> {
  if (!isHostedShop()) return 0;
  const db = sq(ctx);
  const t = now();
  const like = `${OWNER_TG_PREFIX}%`;
  if (!featureAllowed(ctx, "owner_telegram")) {
    // not on this plan: no backlog waits for the day it is
    stateSet(ctx, CLOCK, String(t));
    db.query("DELETE FROM job_state WHERE key LIKE ?").run(like);
    return 0;
  }
  const last = Number(stateGet(ctx, CLOCK, "0")) || 0;
  const items: Record<string, unknown>[] = [];
  if (last) {
    const c = ownerOrderCounts(ctx, last, t);
    if (c.paid || c.newChecks || c.newManual) items.push({ kind: "orders", paid: c.paid, checks: c.checks, manual: c.manual, silent: settingRaw(ctx, "owner_tg_silent", "0") === "1" });
    // 合作申请 (Telegram 管店 second batch): how many new ones, never who
    if (featureAllowed(ctx, "agents")) {
      let n = 0;
      try { n = (db.query("SELECT COUNT(*) n FROM agent_applications WHERE status = 'pending' AND created_at > ? AND created_at <= ?").get(last, t) as { n: number }).n; } catch { n = 0; }
      if (n) items.push({ kind: "partners", n });
    }
  }
  const queued = db.query("SELECT key, value FROM job_state WHERE key LIKE ? ORDER BY key LIMIT 20").all(like) as { key: string; value: string }[];
  for (const q of queued) {
    try {
      const a = JSON.parse(q.value) as { title?: unknown; urgent?: unknown };
      items.push({ kind: "alert", title: String(a.title ?? ""), urgent: a.urgent === true });
    } catch { /* a broken row goes with the others below */ }
  }
  if (items.length) {
    try {
      const r = await control("POST", { op: "notify", items });
      if (r.ok !== true) return 0;
    } catch {
      return 0;
    }
  }
  stateSet(ctx, CLOCK, String(t));
  for (const q of queued) db.query("DELETE FROM job_state WHERE key = ?").run(q.key);
  return items.length;
}
registerEmailTick("owner_telegram", tgMinute);

const chat = z.object({ ref: z.string(), name: z.string(), username: z.string(), boundAt: z.number(), lastOkAt: z.number() });
const empty = { available: false, botReady: false, username: "", max: 3, silent: false, chats: [] as z.infer<typeof chat>[], manage: false, ops: [] as string[], payCapYuan: 0, dayCapYuan: 0, spentTodayYuan: 0 };

export const TgAlertActions = {
  /** who is bound here (a person's name and @name; the chat's own number stays in the 总控台) */
  adminTgStatus: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), available: z.boolean(), botReady: z.boolean(), username: z.string(), max: z.number(), silent: z.boolean(), chats: z.array(chat),
      // Telegram 管店 (modules/tg_manage.ts): the widget, the accounts the owner let operate, the caps and what was used today
      manage: z.boolean(), ops: z.array(z.string()), payCapYuan: z.number(), dayCapYuan: z.number(), spentTodayYuan: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminTgStatus");
      if (!auth.ok) return { ok: false, reason: auth.reason, ...empty };
      try {
        const r = await control("GET");
        const list = Array.isArray(r.chats) ? (r.chats as Record<string, unknown>[]) : [];
        const ops = pruneTgOpsRefs(ctx, list.map((c) => String(c.ref ?? "")));
        const caps = tgCaps(ctx);
        return {
          manage: featureAllowed(ctx, TG_MANAGE) && r.manage === true, ops, payCapYuan: caps.pay, dayCapYuan: caps.day, spentTodayYuan: tgSpentTodayFen(ctx) / 100,
          ok: true, reason: "ok", available: featureAllowed(ctx, "owner_telegram") && r.feature === true, botReady: r.botReady === true, username: String(r.username ?? ""), max: Number(r.max ?? 3) || 3,
          silent: settingRaw(ctx, "owner_tg_silent", "0") === "1",
          chats: list.map((c) => ({ ref: String(c.ref ?? ""), name: String(c.name ?? ""), username: String(c.username ?? ""), boundAt: Number(c.boundAt ?? 0) || 0, lastOkAt: Number(c.lastOkAt ?? 0) || 0 })),
        };
      } catch (e) {
        return { ok: false, reason: msg(e), ...empty };
      }
    },
  }),

  /** a one-time link (10 minutes): the owner opens it in Telegram and presses 开始 */
  adminTgBind: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), link: z.string(), expiresAt: z.number() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminTgBind");
      if (!auth.ok) return { ok: false, reason: auth.reason, link: "", expiresAt: 0 };
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有店主可以绑定", link: "", expiresAt: 0 };
      try {
        const r = await control("POST", { op: "bind" });
        await audit(ctx, auth.caller.operatorType, "telegram.bind_link", "owner_telegram", { ok: r.ok === true }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
        return { ok: r.ok === true, reason: String(r.reason ?? ""), link: String(r.link ?? ""), expiresAt: Number(r.expiresAt ?? 0) || 0 };
      } catch (e) {
        return { ok: false, reason: msg(e), link: "", expiresAt: 0 };
      }
    },
  }),

  /** take one Telegram account off this shop (open on every plan: it only removes data) */
  adminTgUnbind: defineAction({
    request: z.object({ apiKey: z.string().optional(), ref: z.string().min(1).max(40), secondConfirm: z.boolean() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminTgUnbind");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有店主可以解绑" };
      if (!args.secondConfirm) return { ok: false, reason: "second_confirm_required: 解绑要再确认一次" };
      try {
        const r = await control("POST", { op: "unbind", ref: args.ref });
        dropTgOpsRef(ctx, args.ref); // bound again later, the account starts as 「只收提醒」
        await audit(ctx, auth.caller.operatorType, "telegram.unbind", "owner_telegram", { ok: r.ok === true }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
        return { ok: r.ok === true, reason: String(r.reason ?? "") };
      } catch (e) {
        return { ok: false, reason: msg(e) };
      }
    },
  }),

  adminTgTest: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminTgTest");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      try {
        const r = await control("POST", { op: "test" });
        return { ok: r.ok === true, reason: String(r.reason ?? "") };
      } catch (e) {
        return { ok: false, reason: msg(e) };
      }
    },
  }),

  /** the order counts without a sound (异常 still ring) */
  adminTgSilent: defineAction({
    request: z.object({ apiKey: z.string().optional(), silent: z.boolean() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminTgSilent");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      sq(ctx).query("INSERT INTO settings (key, value) VALUES ('owner_tg_silent', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(args.silent ? "1" : "0");
      await audit(ctx, auth.caller.operatorType, "setting.updated", "setting:owner_tg_silent", { value: args.silent ? "1" : "0" }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      return { ok: true, reason: "saved" };
    },
  }),

  /** the bot's /status: the 总控台 asks, signed. Counts only. */
  tgStatusPull: defineAction({
    request: z.object({ signed: z.string().min(10).max(1000) }),
    response: z.object({ ok: z.boolean(), reason: z.string(), paid: z.number(), checks: z.number(), manual: z.number() }),
    async handler(ctx, args) {
      const v = readTgStatusAsk(args.signed);
      if (!v.ok) return { ok: false, reason: v.reason, paid: 0, checks: 0, manual: 0 };
      const day = new Date(now() + 8 * 3600_000).toISOString().slice(0, 10);
      const c = ownerOrderCounts(ctx, Date.parse(`${day}T00:00:00+08:00`) - 1, now());
      return { ok: true, reason: "ok", paid: c.paid, checks: c.checks, manual: c.manual };
    },
  }),
  ...TgManageActions,
};
