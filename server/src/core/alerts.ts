// 地基 A · 提醒服务 alerts.emit (统一规范 第 6 条).
//
// ONE function for every alert to the owner, in both processes (web server and
// jobs). It replaces three paths that each had their own throttle and sender:
// jobs/notify.ts, sendRiskAlert (actions.ts) and adminSendAlert. Those keep
// their names and arguments and now call emit().
//
// Each alert kind is looked up in ALERT_EVENTS: how serious it is, where it
// goes (dashboard to-do / Telegram / email) and how often (throttle window;
// held-back ones are counted into the next). Unknown kinds use the default
// row, so an old call site never stops alerting.
//
// Where the keys come from (one place each):
//   Telegram  TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID (env of both processes)
//   email     the owner mailer registered by actions.ts (sendOwnerMail), which
//             takes the Resend key from the live email instance, else RESEND_API_KEY.
import type { Ctx } from "../space-sdk";
import { isMainSite, rebrand } from "./brand";
import { auditRow, now, settingRaw, sq, upsertTodo } from "./db";
import { randomBytes } from "node:crypto";

export type AlertSeverity = "urgent" | "warn" | "info";
export type AlertDestination = "todo" | "telegram" | "email";
export type AlertDef = {
  /** exact kind, or a prefix ending in "*" (e.g. "usdt_address_*") */
  key: string;
  title: string;
  severity: AlertSeverity;
  destinations: AlertDestination[];
  /** minutes between two sends of the same kind; 0 = no throttle */
  throttleMin: number;
  /** skip the throttle and the daily email cap (security alerts) */
  always?: boolean;
};

/** The registry. Add a row here for every new alert kind (other lines: add yours). */
export const ALERT_EVENTS: AlertDef[] = [
  // money / delivery
  { key: "paid_out_of_stock", title: "已付款但缺货", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 10 },
  { key: "double_payment", title: "重复付款", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 10 },
  { key: "paid_after_cancel", title: "取消后收到付款", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 10 },
  { key: "card_issue_unknown", title: "开卡结果未知", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 10 },
  { key: "risk_hold", title: "高风险订单待审核", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 10 },
  { key: "delivery_floor", title: "实付低于成本，已扣住", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 0 },
  // 第 9 次核对 G: a payment we could not check with the gateway (the first notice is a to-do only; an hour without an answer tells the owner)
  { key: "gateway_unchecked", title: "付款还没核对上", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 10 },
  // 照别家被盗案例 (2026-11-14): a USDT hash that more than one unpaid order could own is left to a person (actions.ts usdtSameAmountOrders)
  { key: "usdt_same_amount", title: "USDT 付款分不清是哪张单的", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 10 },
  { key: "gpt_captcha", title: "GPT 代充需要验证", severity: "warn", destinations: ["telegram", "email"], throttleMin: 10 },
  // GPT 自动代充 (main 2026-10-28): pauses, card pool, balance; the caller passes its own throttle (10 / 60 / 180 min)
  // a cancelled, paid GPT order: a pending refund for the owner (one per order, never throttled away)
  { key: "gpt_cancel_refund", title: "GPT 代充取消待退款", severity: "warn", destinations: ["todo", "telegram", "email"], throttleMin: 0 },
  { key: "gpt_*", title: "GPT 自动代充", severity: "warn", destinations: ["telegram", "email"], throttleMin: 60 },
  // security (never throttled)
  { key: "usdt_address_*", title: "USDT 收款地址被修改", severity: "urgent", destinations: ["telegram", "email"], throttleMin: 0, always: true },
  { key: "receiving_account_change", title: "收款账号修改申请", severity: "urgent", destinations: ["telegram", "email"], throttleMin: 0, always: true },
  { key: "breaker", title: "熔断档位变化", severity: "urgent", destinations: ["telegram", "email"], throttleMin: 0, always: true },
  { key: "breaker_file_unreadable", title: "熔断文件读不出", severity: "urgent", destinations: ["telegram", "email"], throttleMin: 30 },
  // L3 熔断 (phase5-breaker.md): automatic trips and their cancel window are never throttled
  { key: "breaker_auto", title: "自动熔断", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 0, always: true },
  { key: "breaker_rule", title: "熔断规则提醒", severity: "warn", destinations: ["telegram", "email"], throttleMin: 30 },
  { key: "breaker_monitor_stale", title: "熔断巡检没在跑", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 60 },
  { key: "breaker_weekly", title: "熔断规则周报", severity: "info", destinations: ["telegram", "email"], throttleMin: 0 },
  { key: "breaker_passphrase", title: "Telegram 熔断暗号", severity: "urgent", destinations: ["telegram", "email"], throttleMin: 0, always: true },
  // USDT 聚合收款 (phase5-usdt.md)
  { key: "usdt_address_pool", title: "USDT 收款地址修改申请", severity: "urgent", destinations: ["telegram", "email"], throttleMin: 0, always: true },
  { key: "usdt_chain_down", title: "USDT 有条链读不了", severity: "urgent", destinations: ["telegram", "email"], throttleMin: 0, always: true },
  { key: "ai_request", title: "AI 的申请等你点头", severity: "warn", destinations: ["telegram", "email"], throttleMin: 5 },
  { key: "usdt_dual_source_mismatch", title: "USDT 两个数据源不一致", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 0, always: true },
  { key: "usdt_reorg", title: "USDT 已确认入账在链上消失", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 0, always: true },
  { key: "usdt_engine_breaker", title: "USDT 自动收款熔断", severity: "urgent", destinations: ["telegram", "email"], throttleMin: 0, always: true },
  { key: "usdt_unmatched", title: "USDT 入账待匹配", severity: "warn", destinations: ["todo", "telegram"], throttleMin: 30 },
  { key: "usdt_rate_guard", title: "USDT 汇率护栏", severity: "warn", destinations: ["telegram", "email"], throttleMin: 360 },
  // 合作伙伴自有收款 (phase5-self-collect.md): unfunded orders, complaints, anomalies, low balance
  { key: "agent_sc_*", title: "合作伙伴自有收款", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 0 },
  // 合作伙伴自有域名 (0207): a domain went live / failed / was disabled, the daily check, the migration deadline
  { key: "agent_domain_*", title: "合作伙伴域名", severity: "warn", destinations: ["telegram", "email"], throttleMin: 60 },
  // agents (合作后台权限, phase5-agent-perm.md)
  { key: "agent_perm_violation", title: "合作伙伴碰了不属于自己的单", severity: "urgent", destinations: ["todo", "telegram", "email"], throttleMin: 0, always: true },
  { key: "agent_perm_never", title: "合作伙伴想做永不开放的操作", severity: "urgent", destinations: ["telegram", "email"], throttleMin: 10 },
  { key: "agent_perm_denied", title: "合作伙伴越权尝试被拒绝", severity: "warn", destinations: ["telegram", "email"], throttleMin: 10 },
  { key: "agent_perm_request", title: "合作申请（退款 / 确认收款 / 补发）", severity: "info", destinations: ["todo", "telegram"], throttleMin: 0 },
  { key: "agent_tier_application", title: "合作伙伴升级申请", severity: "info", destinations: ["todo", "telegram"], throttleMin: 0 },
  { key: "agent_direct_resend", title: "合作级合作伙伴直接补发", severity: "info", destinations: ["todo", "telegram"], throttleMin: 0 },
  { key: "agent_resend_review_due", title: "合作伙伴补发 7 天复核到期", severity: "warn", destinations: ["todo", "telegram", "email"], throttleMin: 60 },
  { key: "agent_deposit_short", title: "合作保证金不足", severity: "warn", destinations: ["todo", "telegram"], throttleMin: 60 },
  // abuse / volume
  { key: "blacklist_email", title: "黑名单邮箱下单", severity: "warn", destinations: ["telegram", "email"], throttleMin: 10 },
  { key: "blacklist_domain", title: "黑名单域名下单", severity: "warn", destinations: ["telegram", "email"], throttleMin: 10 },
  { key: "email_flood_*", title: "发信暴涨", severity: "warn", destinations: ["telegram", "email"], throttleMin: 60 },
  { key: "email_quota_*", title: "邮件额度", severity: "warn", destinations: ["telegram", "email"], throttleMin: 60 },
  { key: "ai_support_*", title: "AI 客服", severity: "info", destinations: ["telegram", "email"], throttleMin: 10 },
  { key: "ledger_mismatch", title: "新旧账本不一致", severity: "warn", destinations: ["telegram", "email"], throttleMin: 60 },
  // 批发商单品定价 (main 2026-10-23): a wholesaler's fixed price below cost, one per wholesaler + product per 6 h
  { key: "wholesale_below_cost*", title: "批发专属价低于成本", severity: "warn", destinations: ["telegram", "email"], throttleMin: 360 },
  // 推广员 (L6): one promoter's orders from one IP, or an odd click → order rate
  { key: "referral_anomaly_*", title: "推广员订单异常", severity: "warn", destinations: ["todo", "telegram"], throttleMin: 60 },
  // 抽奖转盘 (L7): big prize to approve, budget 80 / 100%, many emails on one device / IP, a payout account
  // used by several emails, the cash win rate over N× (cash paused), a prize to take out of a refund
  { key: "lottery_*", title: "抽奖转盘", severity: "warn", destinations: ["todo", "telegram"], throttleMin: 60 },
  // jobs process (jobs/notify.ts dedupe keys)
  { key: "usdt-*", title: "USDT 核验", severity: "warn", destinations: ["telegram", "email"], throttleMin: 0 },
  { key: "watchdog-*", title: "订单看门狗", severity: "warn", destinations: ["telegram", "email"], throttleMin: 0 },
  { key: "job-failing-*", title: "定时任务连续失败", severity: "warn", destinations: ["telegram", "email"], throttleMin: 0 },
  { key: "*", title: "提醒", severity: "warn", destinations: ["telegram", "email"], throttleMin: 10 },
];

export function retailMuted(ctx: Ctx, kind: string): boolean {
  // 2026-11-04: once aiqq.io stopped retail it mails and messages nothing
  void kind;
  return mainSilenced(ctx);
}
/** aiqq.io after it stopped retail: it sends nobody any alert of its own */
export function mainSilenced(ctx: Ctx): boolean {
  if (!isMainSite()) return false;
  try { return settingRaw(ctx, "retail_closed", "0") === "1"; } catch { return false; }
}
/** what still concerns Q站 on aiqq.io: the USDT that pays for shops, the receiving addresses, Q站 orders, signing in */
const QZHAN_RELAY = /^(usdt|qzhan|paid_after_cancel|receiving_account|security|login|auth|admin_login)/;
/** keep it for the 总控台; the same subject twice in 10 minutes once */
export function relayToControl(ctx: Ctx, kind: string, subject: string, body: string): boolean {
  if (!QZHAN_RELAY.test(kind)) return false;
  try {
    const db = sq(ctx);
    if (db.query("SELECT 1 FROM qzhan_outbox WHERE subject = ? AND created_at > ?").get(subject, now() - 10 * 60_000)) return true;
    db.query("INSERT INTO qzhan_outbox (kind, subject, body, created_at) VALUES (?, ?, ?, ?)").run(kind, subject.slice(0, 300), body.slice(0, 4000), now());
    db.query("DELETE FROM qzhan_outbox WHERE created_at < ?").run(now() - 7 * 86_400_000);
    return true;
  } catch (e) {
    console.error("[alerts] relay failed:", e);
    return false;
  }
}

export function alertDef(kind: string): AlertDef {
  const exact = ALERT_EVENTS.find((d) => d.key === kind);
  if (exact) return exact;
  const pre = ALERT_EVENTS.filter((d) => d.key.endsWith("*") && d.key !== "*" && kind.startsWith(d.key.slice(0, -1)));
  pre.sort((a, b) => b.key.length - a.key.length);
  return pre[0] ?? ALERT_EVENTS.find((d) => d.key === "*")!;
}

// ---- senders -------------------------------------------------------------------------------------

export type OwnerMailer = {
  /** send one alert email to the owner; returns the email_logs status (已发 / 跳过 / 失败) */
  send(ctx: Ctx, kind: string, subject: string, body: string, urgent: boolean): Promise<string>;
  /** alert emails already sent today (the daily cap) */
  emailsToday(ctx: Ctx): Promise<number>;
};
let mailer: OwnerMailer | null = null;
/** actions.ts registers the owner mailer at load (both processes import actions.ts). */
export function setOwnerMailer(m: OwnerMailer): void {
  mailer = m;
}
export const ALERT_DAILY_EMAIL_MAX = 60;

/** A button under a Telegram message (callback_query data; L3 熔断's 「取消」 uses it). */
export type TelegramButton = { text: string; data: string };
export async function sendTelegram(text: string, buttons?: TelegramButton[]): Promise<boolean> {
  const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chat = (process.env.TELEGRAM_CHAT_ID ?? "").trim();
  if (!token || !chat) return false;
  try {
    const markup = buttons?.length ? { reply_markup: { inline_keyboard: [buttons.map((b) => ({ text: b.text, callback_data: b.data.slice(0, 64) }))] } } : {};
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text: text.slice(0, 3900), disable_web_page_preview: true, ...markup }),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** A hosted shop: a line for its owner's Telegram (modules/tg_alerts.ts takes it to the 总控台 within the minute). Fixed words only, never an
 * alert's body: an order, an address or an amount stays in the mail and the admin. It waits in job_state so a request never waits on anything. */
export const OWNER_TG_PREFIX = "tg_out:";
export function queueOwnerTelegram(ctx: Ctx, title: string, urgent: boolean): void {
  if ((process.env.SA_HOSTED_SHOP ?? "").trim() !== "1") return;
  try {
    sq(ctx).query("INSERT INTO job_state (key, value) VALUES (?, ?)").run(`${OWNER_TG_PREFIX}${String(now()).padStart(15, "0")}:${randomBytes(4).toString("hex")}`, JSON.stringify({ title: title.slice(0, 120), urgent }));
  } catch (e) {
    console.error("[alerts] owner telegram queue failed:", e);
  }
}

// test hook: capture instead of sending (tests never reach Telegram)
let telegramSink: ((text: string, buttons?: TelegramButton[]) => void) | null = null;
export function captureTelegram(sink: ((text: string, buttons?: TelegramButton[]) => void) | null): void {
  telegramSink = sink;
}

/** One throttle row per kind (alert_throttle); returns how many were held back, or -1 when this one is held back. */
function throttleClaim(ctx: Ctx, kind: string, everyMin: number): number {
  const db = sq(ctx);
  const k = kind.slice(0, 120);
  db.query("INSERT INTO alert_throttle (kind, last_sent_at, suppressed, every_min) VALUES (?, 0, 0, ?) ON CONFLICT(kind) DO UPDATE SET every_min = excluded.every_min").run(k, everyMin);
  const held = (db.query("SELECT suppressed FROM alert_throttle WHERE kind = ?").get(k) as { suppressed: number } | null)?.suppressed ?? 0;
  const claim = db.query("UPDATE alert_throttle SET last_sent_at = ?, suppressed = 0 WHERE kind = ? AND last_sent_at <= ?").run(now(), k, now() - everyMin * 60_000);
  if (claim.changes !== 1) {
    db.query("UPDATE alert_throttle SET suppressed = suppressed + 1 WHERE kind = ?").run(k);
    return -1;
  }
  return held;
}

export type EmitOptions = {
  subject: string;
  body: string;
  /** a dashboard to-do (only when the kind's destinations include "todo") */
  todo?: { orderId?: string | null; instanceKey?: string | null; title?: string; detail?: string; pinned?: boolean; escalated?: boolean };
  /** override the registry's window (minutes) */
  everyMin?: number;
  /** override: no throttle, no daily cap */
  always?: boolean;
  /** override the registry's destinations */
  destinations?: AlertDestination[];
  /** override the email's 紧急 / 提醒 chip */
  urgent?: boolean;
  /** buttons under the Telegram message (e.g. 熔断's 「取消」) */
  telegramButtons?: TelegramButton[];
};
export type EmitResult = { throttled: boolean; telegram: boolean; email: string };

/** alerts.emit: the one way to tell the owner something. Never throws. */
export async function emit(ctx: Ctx, kind: string, given: EmitOptions): Promise<EmitResult> {
  // 去品牌化: 「AI基地」 in a subject or body goes out under the shop's own name
  const opts = { ...given, subject: rebrand(ctx, given.subject), body: rebrand(ctx, given.body) };
  const def = alertDef(kind);
  const dest = new Set(opts.destinations ?? def.destinations);
  const always = opts.always ?? def.always ?? false;
  const everyMin = opts.everyMin ?? def.throttleMin;
  const out: EmitResult = { throttled: false, telegram: false, email: "" };
  try {
    if (dest.has("todo") && opts.todo) {
      upsertTodo(ctx, { kind: kind.replace(/[-]\d{10,}$/, ""), orderId: opts.todo.orderId ?? null, instanceKey: opts.todo.instanceKey ?? null, title: opts.todo.title ?? opts.subject, detail: opts.todo.detail ?? opts.body, pinned: opts.todo.pinned ?? true, escalated: opts.todo.escalated ?? def.severity === "urgent" });
    }
  } catch (e) {
    console.error("[alerts] todo failed:", e);
  }
  if (mainSilenced(ctx)) { relayToControl(ctx, kind, opts.subject, opts.body); return out; } // a to-do here; Q站 matters via the 总控台
  let body = opts.body;
  if (!always && everyMin > 0) {
    let held = 0;
    try {
      held = throttleClaim(ctx, kind, everyMin);
    } catch {
      held = 0; // no throttle table yet: send
    }
    if (held < 0) return { ...out, throttled: true };
    if (held > 0) body += `\n\n（前 ${everyMin} 分钟内另有 ${held} 条同类告警已合并，详情见后台审计日志。）`;
  }
  if (dest.has("telegram")) {
    const text = `${opts.subject}\n\n${body}`;
    if (telegramSink) { telegramSink(text, opts.telegramButtons); out.telegram = true; }
    else { out.telegram = !!(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID); void sendTelegram(text, opts.telegramButtons); } // never wait on Telegram in a request
    queueOwnerTelegram(ctx, def.key === "*" ? "后台有一条新提醒" : def.title, def.severity === "urgent");
  }
  if (dest.has("email") && mailer) {
    try {
      if (!always && (await mailer.emailsToday(ctx)) >= ALERT_DAILY_EMAIL_MAX) {
        auditRow(ctx, "system", "risk.alert_email_capped", opts.subject, { subject: opts.subject, limit: ALERT_DAILY_EMAIL_MAX }, { operatorType: "system" });
        out.email = "capped";
      } else {
        out.email = await mailer.send(ctx, kind, opts.subject, body, opts.urgent ?? (def.severity === "urgent" || opts.subject.includes("紧急")));
      }
    } catch (e) {
      console.error("[alerts] email failed:", e);
      out.email = "失败";
    }
  }
  return out;
}
