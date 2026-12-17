// Telegram 管店.
// The owner presses a button in the 「Q站提醒」 bot; the 总控台 (control/telegram.ts, the only holder of the bot's key) signs what was pressed and asks
// this shop (tgOpPull). The shop answers with the words and the buttons; the 总控台 only shows them.
//
// What it may do is the ten everyday things of the plan, nothing else:
//   看今天 · 要处理 · 确认到账 · 放行 · 发货没成功再试 · 收款平台再查 · 查单 · 补发邮件 · 上下架和改价 · 紧急停止（只能停）· AI 客服开关
// Money: 确认到账 and 放行 have a per-order and a per-day cap (owner_tg_pay_cap_yuan / owner_tg_day_cap_yuan); USDT, a big order, a coupon hold,
// a mismatched payment, refunds, payment accounts, codes, passwords and partners stay in the web admin. A price can fall to half of what it was
// at the start of the day, no lower. Nothing here shows a code, a customer's email or a 查单密码.
// Second batch: 复制上架 (copy a product with a new name and price), 补卡密 (the owner pastes codes; the
// 总控台 deletes that message at once and passes the paste on, the shop only says how many went in), 合作申请 通过 / 拒绝 (the partner's
// login key is never in Telegram: the owner makes it in the web admin).
// Who: a bound account only answers when the owner switched it on in 店铺 › Telegram 提醒 (owner_tg_ops, by chat ref; the shop never sees a
// chat's number). Every press runs the same action the web admin runs, as the caller 「Telegram：name」 (TG_OP_KEY), after the same gates
// (site breaker, the plan, the 禁售清单, local breakers), so each change is in 操作记录 like any other.
import * as schema from "../schema";
import { eq } from "drizzle-orm";
import { Actions, BIG_ORDER_PREFIX, TG_OP_KEY, audit, availableCodeCounts, checkScope, siteTimezone, snapshot, type Caller } from "../actions";
import { currentRequest } from "../auth";
import { changeBreakerLevel, LEVEL_NAMES, manualBreakerOn } from "../core/breaker";
import { now, settingRaw, sq } from "../core/db";
import { isHostedShop } from "../core/hosted";
import { stateGet, stateSet } from "../core/job_state";
import { canonicalStatus, STATUS } from "../core/order_state";
import { currentPlan, featureAllowed, planRefusal, readTgOp, type TgOp } from "../core/plan";
import { aupRefusal, enforcePlatformRules } from "../core/platform";
import { breakerLevel, gateCheck } from "../core/site_gate";
import { defineAction, z, type ActionDef, type Ctx } from "../space-sdk";
import { breakerRequestGate } from "./breaker_gate";
import { computeBrief } from "./brief";
import { failedTaskOrders, gatewayUnchecked, orderTodo, type OrderTodo } from "./order_todo";
import { moreMenu } from "../core/menu_path";

export const TG_MANAGE = "owner_tg_manage";
const OPS_KEY = "owner_tg_ops";
const PAY_CAP_KEY = "owner_tg_pay_cap_yuan";
const DAY_CAP_KEY = "owner_tg_day_cap_yuan";
export const TG_PAY_CAP_DEFAULT = 500;
export const TG_DAY_CAP_DEFAULT = 3000;
const PAY_CAP_MAX = 2000; // the 大单 line: above it an order is held for the owner anyway
const DAY_CAP_MAX = 20000;
const NONCES_KEY = "tg_op_nonces";
const PRICE_BASE_KEY = "tg_price_base";
const PAGE = 6;
const TODO_SHOWN = 6;
const CODES_MAX = 500; // lines in one paste (a Telegram message holds about 4,000 characters anyway)

export type TgBtn = { text: string; op: string; arg?: string };
export type TgReply = { ok: boolean; reason: string; text: string; rows: TgBtn[][]; admin?: boolean; await?: string; close?: boolean };
const say = (text: string, rows: TgBtn[][] = [], more: Partial<TgReply> = {}): TgReply => ({ ok: true, reason: "ok", text, rows, ...more });
const no = (reason: string, text: string, more: Partial<TgReply> = {}): TgReply => ({ ok: false, reason, text, rows: [], ...more });
const plain = (reason: string) => reason.replace(/^[a-z_]+:\s*/, "");
const yuan = (v: number) => `¥${Number.isInteger(v) ? v : v.toFixed(2)}`;
const fen = (v: number) => Math.round(v * 100);

// ---- the owner's switches -------------------------------------------------------------------------------------

export function tgOpsRefs(ctx: Ctx): string[] {
  try {
    const v = JSON.parse(settingRaw(ctx, OPS_KEY, "[]")) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && /^[a-f0-9]{16}$/.test(x)).slice(0, 3) : [];
  } catch { return []; }
}
export function tgCaps(ctx: Ctx): { pay: number; day: number } {
  const n = (k: string, d: number, max: number) => { const v = Number(settingRaw(ctx, k, String(d))); return Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), max) : d; };
  return { pay: n(PAY_CAP_KEY, TG_PAY_CAP_DEFAULT, PAY_CAP_MAX), day: n(DAY_CAP_KEY, TG_DAY_CAP_DEFAULT, DAY_CAP_MAX) };
}
const putSetting = (ctx: Ctx, key: string, value: string) => sq(ctx).query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
/** a chat ref the owner unbound loses its right too (adminTgUnbind), so binding the same account again starts as 「只收提醒」 */
export function dropTgOpsRef(ctx: Ctx, ref: string): void {
  const refs = tgOpsRefs(ctx);
  if (refs.includes(ref)) putSetting(ctx, OPS_KEY, JSON.stringify(refs.filter((r) => r !== ref)));
}
/** rights only for accounts still bound (the 总控台's list) */
export function pruneTgOpsRefs(ctx: Ctx, bound: string[]): string[] {
  const refs = tgOpsRefs(ctx);
  const kept = refs.filter((r) => bound.includes(r));
  if (kept.length !== refs.length) putSetting(ctx, OPS_KEY, JSON.stringify(kept));
  return kept;
}

/** the shop's day for the day cap (Beijing time, like the bot's /status) */
const today = () => new Date(now() + 8 * 3600_000).toISOString().slice(0, 10);
const spentKey = () => `tg_ops_spent:${today()}`;
export function tgSpentTodayFen(ctx: Ctx): number { return Number(stateGet(ctx, spentKey(), "0")) || 0; }
/** take this much of today's cap, or say no: one SQL statement, so two presses at once cannot both pass */
function claimDay(ctx: Ctx, amountFen: number, capFen: number): boolean {
  const db = sq(ctx);
  const key = spentKey();
  db.query("INSERT OR IGNORE INTO job_state (key, value) VALUES (?, '0')").run(key);
  const r = db.query("UPDATE job_state SET value = CAST(CAST(value AS INTEGER) + ? AS TEXT) WHERE key = ? AND CAST(value AS INTEGER) + ? <= ?").run(amountFen, key, amountFen, capFen);
  return r.changes === 1;
}
function giveBack(ctx: Ctx, amountFen: number): void {
  sq(ctx).query("UPDATE job_state SET value = CAST(MAX(0, CAST(value AS INTEGER) - ?) AS TEXT) WHERE key = ?").run(amountFen, spentKey());
}

/** each signed press works once: the nonces of the last two minutes */
function freshNonce(ctx: Ctx, nonce: string): boolean {
  let seen: Record<string, number> = {};
  try { seen = JSON.parse(stateGet(ctx, NONCES_KEY, "{}")) as Record<string, number>; } catch { seen = {}; }
  const keep = Object.fromEntries(Object.entries(seen).filter(([, at]) => typeof at === "number" && at > now() - 2 * 60_000).slice(-500));
  if (keep[nonce]) return false;
  keep[nonce] = now();
  stateSet(ctx, NONCES_KEY, JSON.stringify(keep));
  return true;
}

// ---- running an action of the web admin as 「Telegram：name」 ----------------------------------------------------

/** The gates server.ts puts in front of an action, for an action run from here. The Telegram caller is never the owner, so a step that only
 *  the owner may take past the breaker is refused. */
async function gates(ctx: Ctx, action: string, args: Record<string, unknown>): Promise<string> {
  const g = gateCheck(action);
  if (!g.ok) return g.why === "maintenance" ? "maintenance: 店铺在维护，等一下再来" : "breaker: 紧急停止开着，这一步现在不能做。到网页后台处理";
  const plan = planRefusal(ctx, action, args);
  if (plan) return plan;
  const aup = aupRefusal(ctx, action);
  if (aup) return aup;
  const stop = await breakerRequestGate(ctx, action, args, { ip: "", session: null, ownerMay: false });
  if (stop) {
    const msg = (stop.body as { message?: unknown })?.message;
    return `breaker: ${typeof msg === "string" && msg ? msg : "这一步现在被暂停了"}`;
  }
  return "";
}
async function run(ctx: Ctx, name: string, args: Record<string, unknown>): Promise<Record<string, any>> {
  const def = (Actions as unknown as Record<string, ActionDef>)[name];
  if (!def) return { ok: false, reason: "no_action" };
  const full = { ...args, apiKey: TG_OP_KEY };
  const why = await gates(ctx, name, full);
  if (why) return { ok: false, reason: why };
  const parsed = def.request.safeParse(full);
  if (!parsed.success) return { ok: false, reason: "bad_input: 参数不对" };
  const r = (await def.handler(ctx, parsed.data)) as Record<string, any>;
  try { enforcePlatformRules(ctx); } catch { /* the jobs do it again within minutes */ }
  return r;
}

// ---- reading the shop -----------------------------------------------------------------------------------------

type OrderRow = { id: string; brand_name: string; spec_name: string; payable_yuan: number; payment_name: string; payment_method: string; payment_proof: string | null; status: string; payment_status: string; fulfillment_status: string; email_status: string; hold_status: string | null; hold_reason: string | null; coupon_hold: number | null; voided: number | null; created_at: number; paid_at: number | null };
const ORDER_COLS = "id, brand_name, spec_name, payable_yuan, payment_name, payment_method, payment_proof, status, payment_status, fulfillment_status, email_status, hold_status, hold_reason, coupon_hold, voided, created_at, paid_at";
const getOrder = (ctx: Ctx, id: string) => sq(ctx).query(`SELECT ${ORDER_COLS} FROM orders WHERE id = ?`).get(id) as OrderRow | null;
const todoOf = (o: OrderRow, failed: Set<string>, unchecked?: Set<string>): OrderTodo =>
  orderTodo({ id: o.id, status: o.status, paymentStatus: o.payment_status, fulfillmentStatus: o.fulfillment_status, holdStatus: o.hold_status, couponHold: o.coupon_hold, voided: o.voided }, failed, unchecked);
const isUsdt = (o: OrderRow) => /usdt/i.test(o.payment_method) || /usdt/i.test(o.payment_name);
const tail = (proof: string | null) => { const p = (proof ?? "").trim(); return p.length >= 4 ? `，付款单号尾号 ${p.slice(-6)}` : ""; };

async function clockOf(ctx: Ctx): Promise<(ms: number | null) => string> {
  const tz = await siteTimezone(ctx);
  return (ms) => {
    if (!ms) return "—";
    try {
      const f = (d: number) => new Intl.DateTimeFormat("zh-CN", { timeZone: tz, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(d));
      return f(ms).slice(0, 5) === f(now()).slice(0, 5) ? `今天 ${f(ms).slice(-5)}` : f(ms);
    } catch { return new Date(ms).toISOString().slice(5, 16).replace("T", " "); }
  };
}

const TODO_WORDS: Record<Exclude<OrderTodo, "">, string> = {
  pay: "等你确认到账", paycheck: "金额或付款人对不上：进网页后台核对", gwcheck: "收款平台说已付，还没核对上", risk: "钱收到了，被风控扣住没发货",
  confirm: "等顾客点确认链接才发货", coupon: "优惠券超过限制：进网页后台审核", manual: "要你手动发货：进网页后台发", unknown: "有一步结果不明：进网页后台查，别重做", failed: "自动发货没成功",
};

/** why 确认到账 / 放行 cannot be done from Telegram for this order, or "" */
function moneyRefusal(ctx: Ctx, o: OrderRow, todo: OrderTodo, extraFen = 0): string {
  if (todo === "pay" && isUsdt(o)) return "usdt: USDT 要核对链上的四项，请到网页后台确认";
  if ((todo === "risk" || todo === "confirm") && (o.hold_reason ?? "").startsWith(BIG_ORDER_PREFIX)) return "big_order: 大单要在网页后台一起放行";
  const caps = tgCaps(ctx);
  if (fen(o.payable_yuan) > caps.pay * 100) return `over_cap: 这一单 ${yuan(o.payable_yuan)}，超过了 Telegram 单笔上限 ${yuan(caps.pay)}，请到网页后台处理`;
  if (tgSpentTodayFen(ctx) + fen(o.payable_yuan) + extraFen > caps.day * 100) return `over_day: 今天在 Telegram 里已经处理了 ${yuan(tgSpentTodayFen(ctx) / 100)}，再处理这一单就超过每天上限 ${yuan(caps.day)}，请到网页后台处理`;
  return "";
}

/** the buttons an order gets in Telegram: only the things that can be done here */
function orderButtons(ctx: Ctx, o: OrderRow, todo: OrderTodo, label: string): TgBtn[] {
  if (todo === "pay" && !moneyRefusal(ctx, o, todo)) return [{ text: `确认到账${label}`, op: "pay", arg: o.id }];
  if ((todo === "risk" || todo === "confirm") && !moneyRefusal(ctx, o, todo)) return [{ text: `放行发货${label}`, op: "release", arg: o.id }];
  if (todo === "failed") return [{ text: `再试一次${label}`, op: "retry", arg: o.id }];
  if (todo === "gwcheck") return [{ text: `再查一次${label}`, op: "recheck", arg: o.id }];
  return [];
}
const pairs = (btns: TgBtn[]): TgBtn[][] => { const out: TgBtn[][] = []; for (let i = 0; i < btns.length; i += 2) out.push(btns.slice(i, i + 2)); return out; };
const MENU_ROW: TgBtn[] = [{ text: "菜单", op: "menu" }];

// ---- the ten things ------------------------------------------------------------------------------------------

async function menu(ctx: Ctx): Promise<TgReply> {
  const b = await computeBrief(ctx);
  const todo = todoList(ctx).length;
  const apps = featureAllowed(ctx, "agents") ? pendingApps(ctx) : -1;
  return say(`今天收入 ${yuan(b.todayFen / 100)}，订单 ${b.todayOrders} 笔。${todo ? `要处理 ${todo} 单。` : "没有要处理的单。"}${apps > 0 ? `合作申请 ${apps} 个。` : ""}\n\n点下面的按钮，或者直接发订单号查单。`, [
    [{ text: todo ? `要处理（${todo}）` : "要处理", op: "todo" }, { text: "今天", op: "today" }],
    [{ text: "查单", op: "find" }, { text: "商品和价格", op: "goods" }],
    [{ text: "AI 客服", op: "ai" }, { text: "紧急停止", op: "stop" }],
    ...(apps >= 0 ? [[{ text: apps ? `合作申请（${apps}）` : "合作申请", op: "partners" }]] : []),
  ], { admin: true });
}

async function today_(ctx: Ctx): Promise<TgReply> {
  const b = await computeBrief(ctx);
  const lines = [`今天收入 ${yuan(b.todayFen / 100)}，订单 ${b.todayOrders} 笔，顾客 ${b.customers} 位。`];
  if (b.todos.length) lines.push("", "要留意的：", ...b.todos.map((t) => `· ${t.text}`));
  else lines.push("", "没有要处理的事。");
  if (b.status.tone !== "ok") lines.push("", `店铺状态：${b.status.text}`, ...b.status.details.map((d) => `· ${d}`));
  return say(lines.join("\n"), [[{ text: "要处理", op: "todo" }, ...MENU_ROW]], { admin: true });
}

function todoList(ctx: Ctx): OrderRow[] {
  const failed = failedTaskOrders(ctx), unchecked = gatewayUnchecked(ctx);
  const rows = sq(ctx).query(`SELECT ${ORDER_COLS} FROM orders WHERE (voided = 0 AND status NOT IN ('已退款', '已取消', '被拒绝')) OR id IN (${[...unchecked].map(() => "?").join(",") || "''"}) ORDER BY created_at DESC`).all(...unchecked) as OrderRow[];
  return rows.filter((o) => todoOf(o, failed, unchecked) !== "");
}

async function todo(ctx: Ctx): Promise<TgReply> {
  const list = todoList(ctx);
  const gpt = (() => { try { return (sq(ctx).query("SELECT COUNT(*) n FROM gpt_subscriptions WHERE payment_status = '待核验'").get() as { n: number }).n; } catch { return 0; } })();
  if (!list.length && !gpt) return say("没有要处理的单。", [MENU_ROW]);
  const failed = failedTaskOrders(ctx), unchecked = gatewayUnchecked(ctx);
  const at = await clockOf(ctx);
  const lines: string[] = [`要处理 ${list.length} 单${list.length > TODO_SHOWN ? `，先看最新的 ${TODO_SHOWN} 单` : ""}：`];
  const btns: TgBtn[] = [];
  list.slice(0, TODO_SHOWN).forEach((o, i) => {
    const t = todoOf(o, failed, unchecked);
    if (!t) return;
    const n = ` ${i + 1}`;
    const why = (t === "pay" || t === "risk" || t === "confirm") ? moneyRefusal(ctx, o, t) : "";
    lines.push("", `${i + 1}. ${yuan(o.payable_yuan)} · ${o.brand_name} ${o.spec_name} · ${o.payment_name || o.payment_method} · ${at(o.created_at)}`, `   ${o.id}`, `   ${TODO_WORDS[t]}${t === "pay" ? tail(o.payment_proof) : ""}${(t === "risk" || t === "confirm") && o.hold_reason ? `（${o.hold_reason}）` : ""}`);
    if (why) lines.push(`   ${plain(why)}`);
    btns.push(...orderButtons(ctx, o, t, n));
  });
  if (gpt) lines.push("", `另外 ${gpt} 笔 GPT 代充等你确认到账，请到网页后台处理。`);
  return say(lines.join("\n"), [...pairs(btns), [{ text: "刷新", op: "todo" }, ...MENU_ROW]], { admin: true });
}

async function order(ctx: Ctx, idRaw: string): Promise<TgReply> {
  const id = idRaw.trim().toUpperCase();
  const o = id ? getOrder(ctx, id) : null;
  if (!o) return no("not_found", `没找到订单 ${idRaw.trim().slice(0, 40)}。订单号在订单邮件里，像 SA-20261112-AB12CD。`, { rows: [MENU_ROW] });
  const t = todoOf(o, failedTaskOrders(ctx), gatewayUnchecked(ctx));
  const at = await clockOf(ctx);
  const lines = [
    `订单 ${o.id}`, `商品：${o.brand_name} ${o.spec_name}`, `金额：${yuan(o.payable_yuan)}（${o.payment_name || o.payment_method}）`,
    `下单 ${at(o.created_at)}，付款 ${at(o.paid_at)}`, `状态：${o.status}，付款 ${o.payment_status || "—"}，发货 ${o.fulfillment_status || "—"}，邮件 ${o.email_status || "—"}`,
  ];
  if ((o.voided ?? 0) === 1) lines.push("这一单已作废。");
  if (t) lines.push(`要处理：${TODO_WORDS[t]}${t === "pay" ? tail(o.payment_proof) : ""}`);
  const why = t === "pay" || t === "risk" || t === "confirm" ? moneyRefusal(ctx, o, t) : "";
  if (why) lines.push(plain(why));
  const btns = t ? orderButtons(ctx, o, t, "") : [];
  if (canonicalStatus(o.status) === STATUS.order.delivered) btns.push({ text: "补发邮件", op: "mail", arg: o.id });
  return say(lines.join("\n"), [...pairs(btns), MENU_ROW], { admin: true });
}

/** what happens to the goods after 确认到账 / 放行: sent, on its way, held by 紧急停止, or waiting for a hand delivery */
function afterWords(ctx: Ctx, id: string, delivered: boolean): string {
  if (delivered) return "已经发货了。";
  const ful = canonicalStatus(getOrder(ctx, id)?.fulfillment_status ?? "");
  if (ful === STATUS.fulfillment.breakerPaused) return "紧急停止开着，这一单先不发，恢复后接着发。";
  if (ful === STATUS.fulfillment.manual || ful === STATUS.fulfillment.manualReview) return "这一单要你手动发货：进网页后台发。";
  return "正在发货。";
}

async function payAsk(ctx: Ctx, id: string, go: boolean, by: Caller): Promise<TgReply> {
  const o = getOrder(ctx, id);
  if (!o) return no("not_found", "没找到这一单。", { close: go });
  const t = todoOf(o, failedTaskOrders(ctx), gatewayUnchecked(ctx));
  if (t !== "pay") return no("not_waiting", `订单 ${o.id} 现在不用确认到账（${o.status}，付款 ${o.payment_status}）。`, { close: true });
  const why = moneyRefusal(ctx, o, t);
  if (why) return no(why.split(":")[0]!, plain(why), { admin: true, close: true });
  if (!go) return say(`确认到账？\n\n订单 ${o.id}\n${o.brand_name} ${o.spec_name}\n${yuan(o.payable_yuan)} · ${o.payment_name || o.payment_method}${tail(o.payment_proof)}\n\n在收款记录里看到这笔钱再点。确认后马上发货，不能撤回。`,
    [[{ text: `确认到账 ${yuan(o.payable_yuan)}`, op: "pay!", arg: o.id }, { text: "先不确认", op: "cancel" }]]);
  const amount = fen(o.payable_yuan);
  if (!claimDay(ctx, amount, tgCaps(ctx).day * 100)) return no("over_day", `今天在 Telegram 里处理的金额到上限 ${yuan(tgCaps(ctx).day)} 了，这一单请到网页后台确认。`, { admin: true, close: true });
  const r = await run(ctx, "confirmPaid", { orderId: o.id, source: "admin" });
  if (!r.ok) { giveBack(ctx, amount); return no(String(r.reason), `没确认成功：${plain(String(r.reason))}`, { admin: true, close: true }); }
  await audit(ctx, "telegram", "telegram.op_confirm_paid", o.id, { yuan: o.payable_yuan }, { operatorType: "telegram", operatorId: by.operatorId });
  return say(`已确认到账：${o.id} ${yuan(o.payable_yuan)}。${afterWords(ctx, o.id, !!r.delivered)}`, [[{ text: "要处理", op: "todo" }, ...MENU_ROW]], { close: true });
}

async function releaseAsk(ctx: Ctx, id: string, go: boolean, by: Caller): Promise<TgReply> {
  const o = getOrder(ctx, id);
  if (!o) return no("not_found", "没找到这一单。", { close: go });
  const t = todoOf(o, failedTaskOrders(ctx), gatewayUnchecked(ctx));
  if (t !== "risk" && t !== "confirm") return no("not_held", `订单 ${o.id} 现在没有被扣住。`, { close: true });
  const why = moneyRefusal(ctx, o, t);
  if (why) return no(why.split(":")[0]!, plain(why), { admin: true, close: true });
  if (!go) return say(`放行并发货？\n\n订单 ${o.id}\n${o.brand_name} ${o.spec_name} · ${yuan(o.payable_yuan)}\n扣住的原因：${o.hold_reason || TODO_WORDS[t]}\n\n核对付款人和订单没问题再放行，放行后马上发货。不放心就到网页后台退款。`,
    [[{ text: "放行发货", op: "release!", arg: o.id }, { text: "先不放", op: "cancel" }]]);
  const amount = fen(o.payable_yuan);
  if (!claimDay(ctx, amount, tgCaps(ctx).day * 100)) return no("over_day", `今天在 Telegram 里处理的金额到上限 ${yuan(tgCaps(ctx).day)} 了，这一单请到网页后台放行。`, { admin: true, close: true });
  const r = await run(ctx, "adminReleaseRiskHold", { orderId: o.id, note: "Telegram 放行", secondConfirm: true });
  if (!r.ok && /^not_held|^forbidden|^breaker|^maintenance|^plan|^aup/.test(String(r.reason))) giveBack(ctx, amount);
  if (!r.ok) return no(String(r.reason), `没放行：${plain(String(r.reason))}`, { admin: true, close: true });
  await audit(ctx, "telegram", "telegram.op_released", o.id, { yuan: o.payable_yuan }, { operatorType: "telegram", operatorId: by.operatorId });
  return say(`已放行：${o.id}。${afterWords(ctx, o.id, !!r.delivered)}`, [[{ text: "要处理", op: "todo" }, ...MENU_ROW]], { close: true });
}

async function retry(ctx: Ctx, id: string): Promise<TgReply> {
  const o = getOrder(ctx, id);
  if (!o) return no("not_found", "没找到这一单。", { close: true });
  if (todoOf(o, failedTaskOrders(ctx), gatewayUnchecked(ctx)) !== "failed") return no("not_failed", `订单 ${o.id} 现在不是「发货没成功」。`, { close: true });
  // only a step that clearly failed: a 结果未知 one is never done again from here
  const step = sq(ctx).query("SELECT id FROM fulfillment_steps WHERE order_id = ? AND status = 'failed' ORDER BY step_order LIMIT 1").get(o.id) as { id: string } | null;
  if (!step) return no("no_step", "这一单没有能直接再试的步骤，请到网页后台看。", { admin: true, close: true });
  const r = await run(ctx, "adminIntervene", { orderId: o.id, stepId: step.id, scope: "fulfillment", action: "retry_step", reason: "Telegram 再试一次", secondConfirm: true });
  if (!r.ok) return no(String(r.reason), `没能再试：${plain(String(r.reason))}`, { admin: true, close: true });
  const after = getOrder(ctx, o.id)!;
  const st = canonicalStatus(after.fulfillment_status);
  return say(st === STATUS.fulfillment.done ? `订单 ${o.id} 这次发货成功了。` : `订单 ${o.id} 又试了一次，现在是「${after.fulfillment_status}」。还不行就到网页后台看原因。`, [[{ text: "要处理", op: "todo" }, ...MENU_ROW]], { close: true });
}

async function recheck(ctx: Ctx, id: string): Promise<TgReply> {
  const o = getOrder(ctx, id);
  if (!o) return no("not_found", "没找到这一单。", { close: true });
  const r = await run(ctx, "adminGatewayRecheck", { orderId: o.id });
  return say(`订单 ${o.id}：${plain(String(r.reason ?? "")) || "已经再查了一次"}`, [[{ text: "要处理", op: "todo" }, ...MENU_ROW]], { close: true });
}

async function mailAsk(ctx: Ctx, id: string, go: boolean): Promise<TgReply> {
  const o = getOrder(ctx, id);
  if (!o) return no("not_found", "没找到这一单。", { close: go });
  if (canonicalStatus(o.status) !== STATUS.order.delivered) return no("not_delivered", `订单 ${o.id} 还没发货，没有交付邮件可以补发。`, { close: true });
  if (!go) return say(`把订单 ${o.id} 的交付邮件再发一次？\n发到顾客下单时填的邮箱。要改邮箱请到网页后台。`, [[{ text: "补发", op: "mail!", arg: o.id }, { text: "取消", op: "cancel" }]]);
  const r = await run(ctx, "adminResendDeliveryEmail", { orderId: o.id, reason: "Telegram 补发", secondConfirm: true });
  return r.ok ? say(`补发了：订单 ${o.id} 的交付邮件已经发到顾客的邮箱。`, [MENU_ROW], { close: true }) : no(String(r.reason), `没发出去：${plain(String(r.reason))}`, { admin: true, close: true });
}

type SpecRow = { id: number; name: string; brand: string; price_yuan: number; is_sellable: number; inventory_mode: string; inventory_qty: number };
const specOf = (ctx: Ctx, id: number) => sq(ctx).query("SELECT s.id, s.name, COALESCE(b.name, '') brand, s.price_yuan, s.is_sellable, s.inventory_mode, s.inventory_qty FROM specs s LEFT JOIN brands b ON b.id = s.brand_id WHERE s.id = ? AND s.is_sourced = 0").get(id) as SpecRow | null;

async function goods(ctx: Ctx, pageArg: string): Promise<TgReply> {
  const all = sq(ctx).query("SELECT s.id, s.name, COALESCE(b.name, '') brand, s.price_yuan, s.is_sellable, s.inventory_mode, s.inventory_qty FROM specs s LEFT JOIN brands b ON b.id = s.brand_id WHERE s.is_sourced = 0 ORDER BY s.is_sellable DESC, b.sort_order, b.id, s.sort_order, s.id").all() as SpecRow[];
  if (!all.length) return say("还没有商品。上架请到网页后台「商品」。", [MENU_ROW], { admin: true });
  const pages = Math.ceil(all.length / PAGE);
  const page = Math.min(Math.max(0, Number(pageArg) || 0), pages - 1);
  const codes = await availableCodeCounts(ctx);
  const lines = [`商品 ${all.length} 个${pages > 1 ? `（第 ${page + 1}/${pages} 页）` : ""}：`];
  const btns: TgBtn[][] = [];
  all.slice(page * PAGE, page * PAGE + PAGE).forEach((s, i) => {
    const n = page * PAGE + i + 1;
    const stock = s.inventory_mode === "pool" ? `，卡密 ${codes.get(s.id) ?? 0} 张` : s.inventory_mode === "manual" ? `，库存 ${s.inventory_qty}` : "";
    lines.push(`${n}. ${s.brand} ${s.name} · ${yuan(s.price_yuan)} · ${s.is_sellable ? "在卖" : "已下架"}${stock}`);
    btns.push([{ text: `${s.is_sellable ? "下架" : "上架"} ${n}`, op: "sell", arg: `${s.id}:${s.is_sellable ? 0 : 1}` }, { text: `改价 ${n}`, op: "price", arg: String(s.id) }, { text: `复制 ${n}`, op: "copy", arg: String(s.id) }]);
    if (s.inventory_mode === "pool") btns.push([{ text: `补卡密 ${n}（${codes.get(s.id) ?? 0} 张）`, op: "codes", arg: String(s.id) }]);
  });
  lines.push("", "改商品介绍、发货方式请到网页后台。");
  const nav: TgBtn[] = [];
  if (page > 0) nav.push({ text: "上一页", op: "goods", arg: String(page - 1) });
  if (page < pages - 1) nav.push({ text: "下一页", op: "goods", arg: String(page + 1) });
  return say(lines.join("\n"), [...btns, ...(nav.length ? [nav] : []), MENU_ROW], { admin: true });
}

async function sell(ctx: Ctx, arg: string, by: Caller): Promise<TgReply> {
  const [idS, onS] = arg.split(":");
  const s = specOf(ctx, Number(idS));
  if (!s) return no("not_found", "没找到这个商品。", { close: true });
  const on = onS === "1" ? 1 : 0;
  const label = `${s.brand} ${s.name}`.trim();
  if (s.is_sellable === on) return say(`「${label}」本来就${on ? "在卖" : "下架了"}。`, [[{ text: "商品和价格", op: "goods" }]], { close: true });
  if (on && (currentPlan(ctx).state?.takedown ?? []).includes(s.id)) return no("taken_down", `「${label}」被平台下架了，不能在这里重新上架。`, { close: true });
  const why = await gates(ctx, "adminSaveSpec", { spec: { id: s.id } });
  if (why) return no(why.split(":")[0]!, plain(why), { close: true });
  const db = ctx.db<typeof schema>();
  const before = (await db.select().from(schema.specs).where(eq(schema.specs.id, s.id)))[0]!;
  await snapshot(ctx, "spec", `spec:${s.id}`, { spec: before }, by.operatorType);
  sq(ctx).query("UPDATE specs SET is_sellable = ? WHERE id = ?").run(on, s.id);
  await audit(ctx, by.operatorType, "spec.updated", `spec:${s.id}`, { name: s.name, isSellable: on }, { operatorType: by.operatorType, operatorId: by.operatorId, before: { isSellable: s.is_sellable }, after: { isSellable: on } });
  try { enforcePlatformRules(ctx); } catch { /* again within minutes */ }
  const now1 = (sq(ctx).query("SELECT is_sellable v FROM specs WHERE id = ?").get(s.id) as { v: number }).v;
  if (on && !now1) return no("held", `「${label}」里有平台要审核的词，先没上架。到网页后台看看。`, { admin: true, close: true });
  return say(`「${label}」${on ? "上架了" : "下架了"}。`, [[{ text: "商品和价格", op: "goods" }, ...MENU_ROW]], { close: true });
}

/** the lowest price Telegram may set today: half of what it was at the first change of the day (so steps cannot add up) */
function priceBase(ctx: Ctx, s: SpecRow): number {
  let all: Record<string, { day: string; price: number }> = {};
  try { all = JSON.parse(stateGet(ctx, PRICE_BASE_KEY, "{}")) as typeof all; } catch { all = {}; }
  const kept = all[String(s.id)];
  return kept && kept.day === today() ? kept.price : s.price_yuan;
}
function keepBase(ctx: Ctx, s: SpecRow, base: number): void {
  let all: Record<string, { day: string; price: number }> = {};
  try { all = JSON.parse(stateGet(ctx, PRICE_BASE_KEY, "{}")) as typeof all; } catch { all = {}; }
  const fresh = Object.fromEntries(Object.entries(all).filter(([, v]) => v.day === today()));
  stateSet(ctx, PRICE_BASE_KEY, JSON.stringify({ ...fresh, [String(s.id)]: { day: today(), price: base } }));
}
function priceRefusal(ctx: Ctx, s: SpecRow, to: number): string {
  if (!Number.isInteger(to) || to < 1) return "bad_price: 价格要填整数，单位元，至少 1 元";
  const base = priceBase(ctx, s);
  if (to * 2 < base) return `too_low: 在 Telegram 里一天最多降一半：今天开始是 ${yuan(base)}，最低能改到 ${yuan(Math.ceil(base / 2))}。降更多请到网页后台`;
  if (base > 0 && to > base * 10) return `too_high: 一次最多涨到 10 倍（${yuan(base * 10)}）。真要这么改请到网页后台`;
  return "";
}

async function priceAsk(ctx: Ctx, arg: string, stage: "ask" | "check" | "go", by: Caller): Promise<TgReply> {
  const [idS, toS = ""] = arg.split(":");
  const s = specOf(ctx, Number(idS));
  if (!s) return no("not_found", "没找到这个商品。", { close: true });
  const label = `${s.brand} ${s.name}`.trim();
  if (stage === "ask") return say(`「${label}」现在 ${yuan(s.price_yuan)}。\n\n直接发新价格给我（整数，单位元），比如 ${Math.max(1, s.price_yuan - 1)}。`, [[{ text: "取消", op: "cancel" }]], { await: `price:${s.id}` });
  const to = Number(toS.trim().replace(/^¥/, ""));
  const why = priceRefusal(ctx, s, to);
  if (why) return no(why.split(":")[0]!, plain(why), { rows: [[{ text: "重新填", op: "price", arg: String(s.id) }, ...MENU_ROW]], close: stage === "go" });
  if (to === s.price_yuan) return say(`「${label}」本来就是 ${yuan(to)}。`, [MENU_ROW], { close: stage === "go" });
  if (stage === "check") return say(`把「${label}」从 ${yuan(s.price_yuan)} 改成 ${yuan(to)}？`, [[{ text: `改成 ${yuan(to)}`, op: "price!", arg: `${s.id}:${to}` }, { text: "取消", op: "cancel" }]]);
  const gate = await gates(ctx, "adminSaveSpec", { spec: { id: s.id } });
  if (gate) return no(gate.split(":")[0]!, plain(gate), { close: true });
  const db = ctx.db<typeof schema>();
  const before = (await db.select().from(schema.specs).where(eq(schema.specs.id, s.id)))[0]!;
  const base = priceBase(ctx, s);
  await snapshot(ctx, "spec", `spec:${s.id}`, { spec: before }, by.operatorType);
  const r = sq(ctx).query("UPDATE specs SET price_yuan = ? WHERE id = ? AND price_yuan = ?").run(to, s.id, s.price_yuan);
  if (r.changes !== 1) return no("changed", "价格刚被别人改过了，重新看一下。", { rows: [[{ text: "商品和价格", op: "goods" }]], close: true });
  keepBase(ctx, s, base);
  await audit(ctx, by.operatorType, "spec.updated", `spec:${s.id}`, { name: s.name, priceYuan: to }, { operatorType: by.operatorType, operatorId: by.operatorId, before: { priceYuan: s.price_yuan }, after: { priceYuan: to } });
  try { enforcePlatformRules(ctx); } catch { /* again within minutes */ }
  return say(`「${label}」改成 ${yuan(to)} 了。改错了可以在网页后台「操作记录」恢复。`, [[{ text: "商品和价格", op: "goods" }, ...MENU_ROW]], { close: true });
}

async function stopAsk(ctx: Ctx, arg: string, go: boolean, by: Caller): Promise<TgReply> {
  const level = breakerLevel();
  if (!manualBreakerOn(ctx)) return no("manual_off", `紧急停止还没打开。到网页后台「${moreMenu("安全 › 风控")}」的紧急停止页打开，以后这里就能用。`, { admin: true, close: go });
  if (!go) {
    if (level >= 2) return say(`现在已经是 ${LEVEL_NAMES[level]}。恢复只能在网页后台。`, [MENU_ROW], { admin: true });
    const rows: TgBtn[][] = [];
    if (level < 1) rows.push([{ text: "停接单（1 档）", op: "stop!", arg: "1" }]);
    rows.push([{ text: "停发货（2 档）", op: "stop!", arg: "2" }], [{ text: "取消", op: "cancel" }]);
    return say(`紧急停止？现在是 ${LEVEL_NAMES[level]}。\n\n停接单：顾客不能再下单。\n停发货：再停掉自动发货、退款和打款，付了钱的单先停住。\n\n出了事先停下来。这里只能停，恢复要到网页后台查清以后点。`, rows);
  }
  const to = Number(arg);
  if (to !== 1 && to !== 2) return no("bad_level", "只能选 1 档或 2 档。", { close: true });
  if (to <= level) return say(`现在已经是 ${LEVEL_NAMES[level]}，不用再停。`, [MENU_ROW], { close: true });
  const r = await changeBreakerLevel(ctx, { level: to as 1 | 2, reason: `Telegram：${by.row.name.replace(/^Telegram：/, "")}`, by: by.operatorId, via: "telegram" });
  if (!r.ok) return no("not_raised", `没停成：${plain(r.reason)}`, { close: true });
  await audit(ctx, "telegram", "telegram.op_breaker", `level:${to}`, { from: r.from }, { operatorType: "telegram", operatorId: by.operatorId });
  return say(`已紧急停止：${LEVEL_NAMES[r.from]} → ${LEVEL_NAMES[to]}。\n查清以后到网页后台「${moreMenu("安全 › 风控")}」恢复。`, [MENU_ROW], { admin: true, close: true });
}

async function ai(ctx: Ctx, arg: string, go: boolean): Promise<TgReply> {
  if (!featureAllowed(ctx, "ai_support")) return no("no_feature", "这家店现在的套餐没有 AI 客服。", { rows: [MENU_ROW], close: go });
  const on = settingRaw(ctx, "ai_support_enabled", "0").trim() === "1";
  if (!go) return say(`AI 客服现在${on ? "开着" : "关着"}。${on ? "关掉后网站上的 AI 入口马上消失。" : "打开后顾客马上就能看到。"}`, [[{ text: on ? "关掉 AI 客服" : "打开 AI 客服", op: "ai!", arg: on ? "0" : "1" }, ...MENU_ROW]]);
  const want = arg === "1";
  if (want === on) return say(`AI 客服本来就${on ? "开着" : "关着"}。`, [MENU_ROW], { close: true });
  const r = await run(ctx, "adminUpdateSetting", { key: "ai_support_enabled", value: want ? "1" : "0" });
  return r.ok ? say(`AI 客服${want ? "打开了" : "关掉了"}。`, [MENU_ROW], { close: true }) : no(String(r.reason), `没改成：${plain(String(r.reason))}`, { admin: true, close: true });
}

// ---- the second batch: 复制上架 · 补卡密 · 合作申请 ------------------------------------------------------------------

const upstreamBound = (ctx: Ctx, id: number) => !!sq(ctx).query("SELECT 1 FROM upstream_specs WHERE spec_id = ?").get(id);
const brandOf = (ctx: Ctx, id: number) => (sq(ctx).query("SELECT brand_id b FROM specs WHERE id = ?").get(id) as { b: number } | null)?.b ?? 0;

/** 复制上架: the same product (介绍, delivery, payment, stock way) under a new name and price, on sale at once. Codes are not copied. */
async function copyAsk(ctx: Ctx, arg: string, stage: "ask" | "check" | "go"): Promise<TgReply> {
  const [idS = "", priceS = "", ...rest] = arg.split(":");
  const s = specOf(ctx, Number(idS));
  if (!s) return no("not_found", "没找到这个商品。", { close: true });
  const label = `${s.brand} ${s.name}`.trim();
  if (upstreamBound(ctx, s.id)) return no("upstream_bound", `「${label}」是从上游拿货的，不能复制。要卖别的规格请到网页后台重新上架。`, { admin: true, close: stage !== "ask" });
  if (stage === "ask") {
    return say(`复制「${label}」（${yuan(s.price_yuan)}）。\n\n把新商品的名字和价格发给我，中间空一格，比如：\n${s.name}（新） ${s.price_yuan}\n\n介绍、发货方式、收款方式都和原来一样，复制好马上上架。${s.inventory_mode === "pool" ? "卡密不会复制，复制好以后点「补卡密」放。" : ""}`,
      [[{ text: "取消", op: "cancel" }]], { await: `copy:${s.id}` });
  }
  const name = rest.join(":").replace(/\s+/g, " ").trim();
  const to = Number(priceS);
  if (!name || name.length > 40) return no("bad_name", "名字要 1 到 40 个字。", { rows: [[{ text: "重新填", op: "copy", arg: String(s.id) }, ...MENU_ROW]], close: stage === "go" });
  const why = priceRefusal(ctx, s, to);
  if (why) return no(why.split(":")[0]!, plain(why).replace("改到", "定到"), { rows: [[{ text: "重新填", op: "copy", arg: String(s.id) }, ...MENU_ROW]], close: stage === "go" });
  const brandId = brandOf(ctx, s.id);
  // the same name twice (or the same button pressed twice) makes one product, not two
  if (sq(ctx).query("SELECT 1 FROM specs WHERE brand_id = ? AND name = ?").get(brandId, name)) return no("exists", `「${s.brand} ${name}」已经有了，换个名字。`, { rows: [[{ text: "重新填", op: "copy", arg: String(s.id) }, ...MENU_ROW]], close: stage === "go" });
  const newLabel = `${s.brand} ${name}`.trim();
  if (stage === "check") return say(`把「${label}」复制成「${newLabel}」，${yuan(to)}，马上上架？`, [[{ text: "复制并上架", op: "copy!", arg: `${s.id}:${to}:${name}` }, { text: "取消", op: "cancel" }]]);
  const src = await run(ctx, "adminGetSpec", { specId: s.id });
  if (!src.ok || !src.spec) return no(String(src.reason), `没复制成：${plain(String(src.reason))}`, { admin: true, close: true });
  const sp = src.spec as Record<string, any>;
  const strip = <T extends { id?: number }>(rows: T[]) => rows.map(({ id: _id, ...r }) => r);
  const r = await run(ctx, "adminSaveSpec", {
    spec: { brandId: sp.brandId, name, upstreamCode: sp.upstreamCode, mustReadAck: sp.mustReadAck, commissionStream: sp.commissionStream === "gpt_topup" ? "gpt_topup" : "goods", maxPerOrder: sp.maxPerOrder, description: sp.description, intro: sp.intro, mustRead: sp.mustRead,
      priceYuan: to, inventoryMode: sp.inventoryMode, inventoryQty: sp.inventoryMode === "pool" ? 0 : sp.inventoryQty, lowStockThreshold: sp.lowStockThreshold, usdtRule: sp.usdtRule, fixedRate: sp.fixedRate, isSellable: 1, isFeatured: 0, sortOrder: sp.sortOrder, allowCardAddOn: sp.allowCardAddOn },
    fulfillment: strip(src.fulfillment as { id?: number }[]), payments: strip(src.payments as { id?: number }[]), paymentMethodIds: src.paymentMethodIds, fulfillmentMethodIds: src.fulfillmentMethodIds, automationFlowIds: src.automationFlowIds,
  });
  if (!r.ok) return no(String(r.reason).split(":")[0]!, `没复制成：${plain(String(r.reason))}`, { admin: true, close: true });
  const on = (sq(ctx).query("SELECT is_sellable v FROM specs WHERE id = ?").get(r.specId) as { v: number } | null)?.v ?? 0;
  if (!on) return say(`复制好了「${newLabel}」，但里面有平台要审核的词，先没上架。到网页后台看看。`, [[{ text: "商品和价格", op: "goods" }]], { admin: true, close: true });
  return say(`复制好了，「${newLabel}」${yuan(to)} 已经上架。${sp.inventoryMode === "pool" ? "卡密还是空的，点下面「补卡密」放进去。" : ""}`,
    [...(sp.inventoryMode === "pool" ? [[{ text: "补卡密", op: "codes", arg: String(r.specId) }]] : []), [{ text: "商品和价格", op: "goods" }, ...MENU_ROW]], { close: true });
}

/** one line of a paste, read the way the web admin's 卡密库存 reads it (web/src/voucherParsing.ts): a link, 「账号 密码」, or one code */
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;
function codeLine(line: string): { code: string; codeType: "code" | "account" | "link" } | null {
  const v = line.trim();
  if (/^https?:\/\//i.test(v)) return { code: v, codeType: "link" };
  const pair = v.match(/^([^\s:：]+)\s*[:：]\s*([^\s:：]+)$/u) ?? v.match(/^(\S+)[ \t]+(\S+)$/u);
  if (pair?.[1] && pair[2]) return { code: `${pair[1]}\t${pair[2]}`, codeType: "account" };
  if (!/\s/u.test(v) && !CJK.test(v)) return { code: v, codeType: "code" };
  return null;
}

/** 补卡密: ask for the paste, then put it in. The answer never has a code in it, only how many. */
async function codes(ctx: Ctx, arg: string, paste: string | null): Promise<TgReply> {
  const s = specOf(ctx, Number(arg));
  if (!s) return no("not_found", "没找到这个商品。", { close: true });
  const label = `${s.brand} ${s.name}`.trim();
  if (s.inventory_mode !== "pool") return no("not_pool", `「${label}」不是自动发卡密的商品，不用放卡密。`, { close: true });
  const again: Partial<TgReply> = { await: `codes:${s.id}` };
  const doneRow: TgBtn[][] = [[{ text: "放好了", op: "done" }]];
  if (paste === null) return say(`把「${label}」的卡密发给我，一行一张：卡密、「账号 密码」或者链接都行。\n\n我收到就把你那条消息删掉，卡密不会在这里再出现。一条消息放不下就分几条发。`, doneRow, again);
  const lines = paste.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return no("empty", "没收到卡密。一行一张，再发一次。", { ...again, rows: doneRow });
  if (lines.length > CODES_MAX) return no("too_many", `一次最多 ${CODES_MAX} 张，这次一张都没放。分几条发，或者到网页后台「卡密库存」导入。`, { ...again, rows: doneRow });
  const parsed = lines.map(codeLine);
  const bad = parsed.findIndex((x) => !x);
  if (bad >= 0) return no("bad_line", `第 ${bad + 1} 行看不懂（一行只放一张：卡密、「账号 密码」或者链接）。这次一张都没放，改好再发。`, { ...again, rows: doneRow });
  const seen = new Set<string>();
  const list = (parsed as { code: string; codeType: "code" | "account" | "link" }[]).filter((c) => (seen.has(c.code) ? false : (seen.add(c.code), true)));
  if (!sq(ctx).query("SELECT 1 FROM voucher_pools WHERE spec_id = ?").get(s.id)) {
    const pool = await run(ctx, "adminCreateVoucherPool", { name: label, specId: s.id, lowStockThreshold: 3 });
    if (!pool.ok && !pool.poolId) return no(String(pool.reason).split(":")[0]!, `没放成：${plain(String(pool.reason))}`, { admin: true, close: true });
  }
  const r = await run(ctx, "adminImportVoucherCodes", { specId: s.id, codes: list });
  if (!r.ok) return no(String(r.reason).split(":")[0]!, `没放成：${plain(String(r.reason))}`, { admin: true, ...again, rows: doneRow });
  const left = (await availableCodeCounts(ctx)).get(s.id) ?? 0;
  const same = lines.length - list.length + Number(r.skipped ?? 0);
  return say(`「${label}」放进 ${r.imported} 张${same ? `，${same} 张重复了没放` : ""}。现在能卖 ${left} 张。\n\n还要放就接着发，放完点「放好了」。`, doneRow, again);
}

/** 合作申请 waiting for the owner */
function pendingApps(ctx: Ctx): number {
  try { return (sq(ctx).query("SELECT COUNT(*) n FROM agent_applications WHERE status = 'pending'").get() as { n: number }).n; } catch { return 0; }
}
type AppRow = { id: string; applicant_name: string; contact_type: string; channel_text: string; threshold_answer: string | null; created_at: number };
const appOf = (ctx: Ctx, id: string) => sq(ctx).query("SELECT id, applicant_name, contact_type, channel_text, threshold_answer, created_at FROM agent_applications WHERE id = ? AND status = 'pending'").get(id) as AppRow | null;
// the same as the web admin's 申请审核 starts with (AgentManagement.tsx): the owner changes them there
const APPROVE_DEFAULTS = { goodsRatePct: 10, openCardRatePct: 0, rechargeRatePct: 0, gptTopupRatePct: 3, attributionDays: 30 };
const REJECT_WORDS = "这次没有通过，谢谢你的申请。";

async function partners(ctx: Ctx): Promise<TgReply> {
  if (!featureAllowed(ctx, "agents")) return no("no_feature", "这家店现在的套餐没有合作伙伴。", { rows: [MENU_ROW] });
  const rows = sq(ctx).query("SELECT id, applicant_name, contact_type, channel_text, threshold_answer, created_at FROM agent_applications WHERE status = 'pending' ORDER BY created_at DESC LIMIT 5").all() as AppRow[];
  if (!rows.length) return say("没有等你审核的合作申请。", [MENU_ROW], { admin: true });
  const total = pendingApps(ctx);
  const at = await clockOf(ctx);
  const lines = [`合作申请 ${total} 个${total > rows.length ? `，先看最新的 ${rows.length} 个` : ""}：`];
  const btns: TgBtn[][] = [];
  rows.forEach((a, i) => {
    const n = i + 1;
    lines.push("", `${n}. ${a.applicant_name.slice(0, 30)} · ${at(a.created_at)}${a.contact_type ? ` · 用${a.contact_type.slice(0, 12)}联系` : ""}`, `   推广说明：${(a.channel_text || "没填").replace(/\s+/g, " ").slice(0, 100)}`);
    if (a.threshold_answer) lines.push(`   合作门槛：${a.threshold_answer === "accept" ? "接受" : "暂不接受"}`);
    btns.push([{ text: `通过 ${n}`, op: "agree", arg: a.id }, { text: `拒绝 ${n}`, op: "refuse", arg: a.id }]);
  });
  lines.push("", "对方的邮箱和联系方式在网页后台「合作伙伴 › 申请审核」。");
  return say(lines.join("\n"), [...btns, [{ text: "刷新", op: "partners" }, ...MENU_ROW]], { admin: true });
}

async function agreeAsk(ctx: Ctx, id: string, go: boolean): Promise<TgReply> {
  if (!featureAllowed(ctx, "agents")) return no("no_feature", "这家店现在的套餐没有合作伙伴。", { close: go });
  const a = appOf(ctx, id);
  if (!a) return no("not_pending", "这个申请已经处理过了。", { rows: [[{ text: "合作申请", op: "partners" }]], close: true });
  if (!go) return say(`通过「${a.applicant_name.slice(0, 30)}」的合作申请？\n\n按默认：商品分成 ${APPROVE_DEFAULTS.goodsRatePct}%，GPT 代充分成 ${APPROVE_DEFAULTS.gptTopupRatePct}%，归因 ${APPROVE_DEFAULTS.attributionDays} 天，专属码随机。要别的分成请到网页后台审核。\n\n通过后系统发邮件告诉对方。对方登录要用合作密钥，密钥不会出现在 Telegram 里：通过后到网页后台「合作伙伴 › 合作档案」点「重置密钥」，再发给对方。`,
    [[{ text: "通过", op: "agree!", arg: a.id }, { text: "取消", op: "cancel" }]]);
  const r = await run(ctx, "adminApproveAgentApplication", { applicationId: a.id, ...APPROVE_DEFAULTS, mode: "random", reason: "店主在 Telegram 里通过" });
  if (!r.ok) return no(String(r.reason).split(":")[0]!, `没通过成：${plain(String(r.reason))}`, { admin: true, close: true });
  return say(`已通过「${a.applicant_name.slice(0, 30)}」，专属码 ${r.refCode}。\n记得到网页后台「合作伙伴 › 合作档案」给对方生成合作密钥。`, [[{ text: "合作申请", op: "partners" }, ...MENU_ROW]], { admin: true, close: true });
}

async function refuseAsk(ctx: Ctx, id: string, go: boolean): Promise<TgReply> {
  if (!featureAllowed(ctx, "agents")) return no("no_feature", "这家店现在的套餐没有合作伙伴。", { close: go });
  const a = appOf(ctx, id);
  if (!a) return no("not_pending", "这个申请已经处理过了。", { rows: [[{ text: "合作申请", op: "partners" }]], close: true });
  if (!go) return say(`拒绝「${a.applicant_name.slice(0, 30)}」的合作申请？\n对方会收到邮件：${REJECT_WORDS}\n要写别的原因请到网页后台。`, [[{ text: "拒绝", op: "refuse!", arg: a.id }, { text: "取消", op: "cancel" }]]);
  const r = await run(ctx, "adminRejectAgentApplication", { applicationId: a.id, reason: REJECT_WORDS });
  if (!r.ok) return no(String(r.reason).split(":")[0]!, `没拒绝成：${plain(String(r.reason))}`, { admin: true, close: true });
  return say(`已拒绝「${a.applicant_name.slice(0, 30)}」的申请。`, [[{ text: "合作申请", op: "partners" }, ...MENU_ROW]], { close: true });
}

async function dispatch(ctx: Ctx, op: TgOp, by: Caller): Promise<TgReply> {
  switch (op.op) {
    case "menu": return menu(ctx);
    case "today": return today_(ctx);
    case "todo": return todo(ctx);
    case "find": return say("把订单号发给我（在订单邮件里，像 SA-20261112-AB12CD）。", [MENU_ROW], { await: "order" });
    case "order": return order(ctx, op.arg);
    // an owner of several shops sent an order number: the 总控台 asks each shop whether it is theirs (nothing about the order comes back)
    case "peek": return getOrder(ctx, op.arg.trim().toUpperCase()) ? say("") : no("not_found", "");
    case "pay": return payAsk(ctx, op.arg, false, by);
    case "pay!": return payAsk(ctx, op.arg, true, by);
    case "release": return releaseAsk(ctx, op.arg, false, by);
    case "release!": return releaseAsk(ctx, op.arg, true, by);
    case "retry": return retry(ctx, op.arg);
    case "recheck": return recheck(ctx, op.arg);
    case "mail": return mailAsk(ctx, op.arg, false);
    case "mail!": return mailAsk(ctx, op.arg, true);
    case "goods": return goods(ctx, op.arg);
    case "sell": return sell(ctx, op.arg, by);
    case "price": return priceAsk(ctx, op.arg, "ask", by);
    case "price?": return priceAsk(ctx, op.arg, "check", by);
    case "price!": return priceAsk(ctx, op.arg, "go", by);
    case "stop": return stopAsk(ctx, op.arg, false, by);
    case "stop!": return stopAsk(ctx, op.arg, true, by);
    case "ai": return ai(ctx, op.arg, false);
    case "ai!": return ai(ctx, op.arg, true);
    case "copy": return copyAsk(ctx, op.arg, "ask");
    case "copy?": return copyAsk(ctx, op.arg, "check");
    case "copy!": return copyAsk(ctx, op.arg, "go");
    case "codes": return codes(ctx, op.arg, null);
    // the paste itself: only from a message the owner typed (the 总控台 deleted it already), never from a button
    case "codes+": return codes(ctx, op.arg, op.text);
    case "partners": return partners(ctx);
    case "agree": return agreeAsk(ctx, op.arg, false);
    case "agree!": return agreeAsk(ctx, op.arg, true);
    case "refuse": return refuseAsk(ctx, op.arg, false);
    case "refuse!": return refuseAsk(ctx, op.arg, true);
    case "done": return say("好的。", [[{ text: "商品和价格", op: "goods" }, ...MENU_ROW]], { close: true });
    case "cancel": return say("好的，没有动。", [MENU_ROW], { close: true });
    default: return no("bad_op", "不认识这个按钮，发 /menu 重来。");
  }
}

const reply = z.object({ ok: z.boolean(), reason: z.string(), text: z.string(), rows: z.array(z.array(z.object({ text: z.string(), op: z.string(), arg: z.string().optional() }))), admin: z.boolean().optional(), await: z.string().optional(), close: z.boolean().optional() });

export const TgManageActions = {
  /** the owner: which bound accounts may operate here, and the caps (an account bound later starts as 「只收提醒」) */
  adminTgOpsSave: defineAction({
    request: z.object({ apiKey: z.string().optional(), ref: z.string().regex(/^[a-f0-9]{16}$/).optional(), on: z.boolean().optional(), payCapYuan: z.number().int().min(0).max(PAY_CAP_MAX).optional(), dayCapYuan: z.number().int().min(0).max(DAY_CAP_MAX).optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminTgOpsSave");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!auth.caller.isOwner) return { ok: false, reason: "owner_only: 只有店主本人可以改" };
      const opener = args.on === true || args.payCapYuan !== undefined || args.dayCapYuan !== undefined;
      if (opener && !featureAllowed(ctx, TG_MANAGE)) return { ok: false, reason: "no_feature: 这家店现在的套餐没有 Telegram 管店" };
      if (args.ref && args.on !== undefined) {
        const refs = tgOpsRefs(ctx);
        const next = args.on ? [...new Set([...refs, args.ref])].slice(-3) : refs.filter((r) => r !== args.ref);
        putSetting(ctx, OPS_KEY, JSON.stringify(next));
        await audit(ctx, auth.caller.operatorType, args.on ? "telegram.ops_on" : "telegram.ops_off", `tg:${args.ref}`, {}, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId });
      }
      const caps = tgCaps(ctx);
      if (args.payCapYuan !== undefined || args.dayCapYuan !== undefined) {
        const pay = args.payCapYuan ?? caps.pay, day = args.dayCapYuan ?? caps.day;
        if (day < pay) return { ok: false, reason: "bad_caps: 每天合计上限不能比单笔上限小" };
        putSetting(ctx, PAY_CAP_KEY, String(pay));
        putSetting(ctx, DAY_CAP_KEY, String(day));
        await audit(ctx, auth.caller.operatorType, "telegram.caps_saved", "telegram", { payCapYuan: pay, dayCapYuan: day }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before: caps, after: { pay, day } });
      }
      return { ok: true, reason: "saved" };
    },
  }),

  /** one press of a bound account, signed by the 总控台: the words and buttons to show */
  tgOpPull: defineAction({
    request: z.object({ signed: z.string().min(10).max(40_000) }), // 补卡密 carries the paste
    response: reply,
    async handler(ctx, args) {
      const v = readTgOp(args.signed);
      if (!v.ok) return no(v.reason.split(":")[0]!, plain(v.reason));
      if (!isHostedShop()) return no("not_hosted", "这家店不是在 Q站 开的");
      if (!freshNonce(ctx, v.nonce)) return no("replayed", "这个按钮已经按过了。");
      if (!featureAllowed(ctx, TG_MANAGE)) return no("no_feature", "这家店现在的套餐没有 Telegram 管店。");
      if (!tgOpsRefs(ctx).includes(v.ref)) return no("not_allowed", "这个 Telegram 账号只收提醒。要在这里操作，请店主登录网页后台「店铺 › Telegram 提醒」，给这个账号打开「可以在 Telegram 里操作」。", { admin: true });
      const name = v.name || "店主的账号";
      const by: Caller = {
        row: { id: 0, name: `Telegram：${name}`, keyHash: "", keyLookup: "", scopes: "", revoked: 0, keyType: "telegram", prefix: "", lastUsedAt: null, createdAt: 0, expiresAt: null, ipAllowlist: "", dailyCap: 0, dailyDay: "", dailyCount: 0, disabled: 0 },
        scopes: new Set(["orders:read", "orders:confirm_paid", "settings:write", "dashboard:read", "products:read", "products:write"]), isOwner: false, operatorType: "telegram", operatorId: `${name}（${v.ref.slice(0, 6)}）`,
      };
      const req = currentRequest();
      if (!req) return no("no_request", "店铺暂时处理不了，稍后再试");
      req.tgCaller = by;
      try {
        return await dispatch(ctx, v, by);
      } catch (e) {
        console.error("[tg_manage] op failed:", v.op, e instanceof Error ? e.message : e);
        return no("failed", "出了点问题，没做成。请到网页后台看看。", { admin: true });
      } finally {
        req.tgCaller = undefined;
      }
    },
  }),
};
