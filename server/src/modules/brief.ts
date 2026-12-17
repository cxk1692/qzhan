// 首页经营简报 + 开店清单 + 经营日报（后台重整第 3 步，2026-11-02，交接清单 admin-rework/交接清单.md 第 3 步）。
// 钱的口径和「收入报表」一样（adminFinanceDashboard）：状态 已支付 / 已交付 / 已退款、付款 已确认、演练单（DEMO-）不算；
// 退款（已到账）单独扣一次。按天归到店铺时区（site_timezone）。所有数字都是真的：没有可比数据就不显示涨跌，
// 里程碑只在真的达到时出现。只读，不碰钱和发货的规则。
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { adminAlertEmail, availableCodeCounts, checkScope, dayKeyInTz, emitEmail, mailHoldReason, mainSite, registerEmailTick, siteTimezone } from "../actions";
import { activeLocalBreakers } from "../core/breaker";
import { now, sq } from "../core/db";
import { isHostedShop } from "../core/hosted";
import { stateGet, stateSet } from "../core/job_state";
import { currentPlan } from "../core/plan";
import { breakerState } from "../core/site_gate";
import { gatewayUnchecked } from "./order_todo";
import { payCardStates } from "./pay_cards";
import { defineAction, z, type Ctx } from "../space-sdk";
import { moreMenu } from "../core/menu_path";

const DAY = 86_400_000;
const PAID = "status IN ('已支付', '已交付', '已退款') AND payment_status = '已确认' AND id NOT LIKE 'DEMO-%'";

type Purchase = { key: string; email: string; fen: number; at: number };
type Refund = { fen: number; at: number };

/** paid orders, one purchase per cart (a cart counts once, like 收入报表's purchase count), oldest first */
function purchases(ctx: Ctx): Purchase[] {
  const rows = sq(ctx).query(`SELECT id, cart_id, email, payable_yuan, paid_at, created_at FROM orders WHERE ${PAID}`).all() as { id: string; cart_id: string | null; email: string; payable_yuan: number; paid_at: number | null; created_at: number }[];
  const byKey = new Map<string, Purchase>();
  for (const r of rows) {
    const key = r.cart_id || r.id;
    const at = r.paid_at ?? r.created_at;
    const p = byKey.get(key);
    if (p) { p.fen += Math.round(Number(r.payable_yuan) * 100); p.at = Math.min(p.at, at); }
    else byKey.set(key, { key, email: (r.email ?? "").trim().toLowerCase(), fen: Math.round(Number(r.payable_yuan) * 100), at });
  }
  return [...byKey.values()].sort((a, b) => a.at - b.at);
}
function refunds(ctx: Ctx): Refund[] {
  return (sq(ctx).query("SELECT r.amount_yuan a, r.created_at t FROM refund_records r JOIN orders o ON o.id = r.order_id WHERE r.status = '已到账' AND o.id NOT LIKE 'DEMO-%'").all() as { a: number; t: number }[])
    .map((r) => ({ fen: Math.round(Number(r.a) * 100), at: r.t }));
}

const ORDER_MARKS = [1, 10, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
const REVENUE_MARKS = [1000, 5000, 10000, 50000, 100000, 500000, 1000000]; // yuan, money received (before refunds)
type Milestone = { title: string; at: number };
/** every milestone the shop really reached, with when */
export function milestones(list: Purchase[]): Milestone[] {
  const out: Milestone[] = [];
  for (const n of ORDER_MARKS) if (list.length >= n) out.push({ title: n === 1 ? "第一单" : `第 ${n} 单`, at: list[n - 1]!.at });
  let sum = 0, mark = 0;
  for (const p of list) {
    sum += p.fen;
    while (mark < REVENUE_MARKS.length && sum >= REVENUE_MARKS[mark]! * 100) out.push({ title: `累计收款满 ¥${REVENUE_MARKS[mark++]!.toLocaleString("en-US")}`, at: p.at });
  }
  const seen = new Set<string>();
  for (const p of list) {
    if (!p.email) continue;
    if (seen.has(p.email)) { out.push({ title: "第一位回头客", at: p.at }); break; }
    seen.add(p.email);
  }
  return out.sort((a, b) => a.at - b.at);
}
/** the next milestone: the next 累计收款 mark, or the first order */
function nextMilestone(list: Purchase[]): { title: string; remainingFen: number; progress: number } {
  if (!list.length) return { title: "第一单", remainingFen: 0, progress: 0 };
  const total = list.reduce((a, p) => a + p.fen, 0);
  const mark = REVENUE_MARKS.find((m) => m * 100 > total);
  if (mark === undefined) return { title: "", remainingFen: 0, progress: 1 };
  const prev = [...REVENUE_MARKS].reverse().find((m) => m * 100 <= total) ?? 0;
  return { title: `累计收款 ¥${mark.toLocaleString("en-US")}`, remainingFen: mark * 100 - total, progress: (total - prev * 100) / ((mark - prev) * 100) };
}

type Todo = { key: string; text: string; page: string; button: string; tone: "warn" | "bad" };
function todos(ctx: Ctx): Todo[] {
  const db = sq(ctx);
  const n = (sql: string) => (db.query(sql).get() as { n: number }).n;
  const out: Todo[] = [];
  // 第 9 次核对 G: the gateway said paid and its 查单 did not answer (asked again every few minutes; 「再查一次」 in 订单 › 要处理)
  const unchecked = [...gatewayUnchecked(ctx)].filter((id) => !id.startsWith("QZ-")).length;
  if (unchecked) out.push({ key: "gwcheck", text: `${unchecked} 笔付款收款平台说已付，还没核对上`, page: "trade_review", button: "去看", tone: "bad" });
  const pending = n("SELECT COUNT(*) n FROM orders WHERE payment_status = '待核验' AND voided = 0");
  if (pending) out.push({ key: "pay", text: `${pending} 笔付款等你确认到账`, page: "trade_review", button: "去确认", tone: "warn" });
  const held = n("SELECT COUNT(*) n FROM order_holds WHERE released_at IS NULL AND ref_kind = 'order'");
  if (held) out.push({ key: "hold", text: `${held} 单被风控或优惠券扣住，等你看一下`, page: "trade_review", button: "去看", tone: "bad" });
  const manual = n("SELECT COUNT(*) n FROM orders WHERE fulfillment_status = '待人工' AND status = '已支付' AND voided = 0");
  if (manual) out.push({ key: "manual", text: `${manual} 单要你手动发货`, page: "trade_review", button: "去发货", tone: "warn" });
  const asked = n("SELECT COUNT(*) n FROM ai_requests WHERE status = 'pending'");
  if (asked) out.push({ key: "ai_requests", text: `${asked} 件 AI 的申请等你点头`, page: isHostedShop() ? "aihosting" : "system", button: "去看", tone: "warn" });
  const failed = n("SELECT COUNT(*) n FROM fulfillment_tasks WHERE status = 'failed'");
  if (failed) out.push({ key: "failed", text: `${failed} 单自动发货没成功`, page: "trade_review", button: "去看", tone: "bad" });
  return out;
}
/** pool-mode specs on sale that are down to their low-stock line (the same rule as the old 首页 「库存少的面额」) */
async function lowStock(ctx: Ctx) {
  const counts = await availableCodeCounts(ctx);
  const specs = sq(ctx).query("SELECT id, inventory_mode m, inventory_qty q, low_stock_threshold t FROM specs WHERE is_sellable = 1 AND is_sourced = 0").all() as { id: number; m: string; q: number; t: number }[];
  return {
    pool: specs.filter(s => s.m === "pool" && (counts.get(s.id) ?? 0) <= s.t).length,
    manual: specs.filter(s => s.m === "manual" && s.q <= s.t).length,
  };
}
function mailLive(ctx: Ctx): boolean {
  return !!sq(ctx).query("SELECT 1 FROM email_instances WHERE mode = 'live' LIMIT 1").get();
}
export async function allTodos(ctx: Ctx): Promise<Todo[]> {
  const out = todos(ctx);
  const low = await lowStock(ctx);
  if (low.pool) out.push({ key: "stock", text: `${low.pool} 个商品需要补卡密`, page: "voucherpools", button: "补卡密", tone: "warn" });
  if (low.manual) out.push({ key: "manual_stock", text: `${low.manual} 个商品库存不足`, page: "products", button: "查看商品", tone: "warn" });
  if (isHostedShop() && !mailLive(ctx)) out.push({ key: "mail", text: "发信还是测试：顾客收不到卡密邮件", page: "email", button: "去设置", tone: "warn" });
  // 发信自动配好: the platform paused this shop's mail (too many bounces or complaints)
  if (isHostedShop() && stateGet(ctx, "mail_paused")) out.push({ key: "mailpaused", text: `发信被平台暂停了：${stateGet(ctx, "mail_paused")}`, page: "email", button: "去看看", tone: "bad" });
  // 发信额度 (后台重整第 6 步): the shop's own daily allowance is used up today
  if (isHostedShop() && stateGet(ctx, "mail_cap_hit_day") === new Date(now() + 8 * 3600_000).toISOString().slice(0, 10)) out.push({ key: "mailcap", text: "今天的发信额度用完了：后面的邮件今天不再发出", page: "email", button: "去看看", tone: "bad" });
  return out;
}

/** the dot at the top right: 一切运转正常, or what is wrong */
export function shopStatus(ctx: Ctx): { tone: "ok" | "warn" | "bad"; text: string; details: string[] } {
  const details: string[] = [];
  let tone: "ok" | "warn" | "bad" = "ok";
  const level = breakerState().level;
  if (level > 0) { tone = "bad"; details.push(`紧急停止开着：自动发货停了，查清后在「${moreMenu("安全 › 风控")}」的紧急停止里恢复`); }
  const local = activeLocalBreakers(ctx).length;
  if (local) { if (tone === "ok") tone = "warn"; details.push(`有 ${local} 项暂停中（某个商品、收款或服务）`); }
  if (isHostedShop()) {
    const v = currentPlan(ctx);
    if (v.stage === "grace") { if (tone === "ok") tone = "warn"; details.push("套餐已到期，宽限期内照常用，记得续费"); }
    if (v.stage === "frozen" || v.stage === "closed" || v.stage === "suspended") { tone = "bad"; details.push(v.stage === "suspended" ? "店铺已被平台停用" : "套餐已到期，店铺停止下单"); }
    if (!mailLive(ctx)) { if (tone === "ok") tone = "warn"; details.push("发信还是测试，顾客收不到邮件"); }
  }
  return { tone, text: tone === "ok" ? "一切运转正常" : tone === "warn" ? "有事要留意" : "有问题要处理", details };
}

/** 开店清单: every item checked from the shop's real state.
 * 2026-12-09: the words are the road map's; `note` says what was found (which way
 * to pay, how many products, how many codes); 「打开一种收款方式」 is done when a customer can really pay: a card that is on but not set up
 * (a new shop's 支付宝收款码 and USDT start on and empty) does not count, and before the first product a ready card is enough. */
export async function setupChecklist(ctx: Ctx, codeCounts: Map<number, number>): Promise<{ show: boolean; items: { key: string; label: string; done: boolean; page: string; note: string }[] }> {
  const db = sq(ctx);
  const setting = (k: string) => ((db.query("SELECT value FROM settings WHERE key = ?").get(k) as { value: string } | null)?.value ?? "").trim();
  const count = (sql: string) => (db.query(sql).get() as { n: number }).n;
  const sellable = "SELECT id FROM specs WHERE is_sellable = 1 AND is_sourced = 0";
  const poolSpecs = db.query("SELECT id FROM specs WHERE is_sellable = 1 AND is_sourced = 0 AND inventory_mode = 'pool'").all() as { id: number }[];
  const codesOk = poolSpecs.every((s) => (codeCounts.get(s.id) ?? 0) > 0);
  const codesLeft = poolSpecs.reduce((a, s) => a + (codeCounts.get(s.id) ?? 0), 0);
  const ownerLegal = (doc: string) => count(`SELECT COUNT(*) n FROM legal_documents WHERE doc_type = '${doc}' AND published_at IS NOT NULL AND created_by != 'system' AND created_by != ''`) > 0;
  const selling = count(`SELECT COUNT(*) n FROM (${sellable})`);
  const products = count(`SELECT COUNT(DISTINCT brand_id) n FROM specs WHERE is_sellable = 1 AND is_sourced = 0`);
  const pay = await payCardStates(ctx);
  const notReady = pay.unready.length ? ` AND pm.id NOT IN (${pay.unready.map((id) => Math.trunc(id)).join(",")})` : "";
  const payDone = selling > 0
    ? count(`SELECT COUNT(*) n FROM payment_methods pm JOIN spec_payment_methods spm ON spm.payment_method_id = pm.id WHERE pm.is_active = 1${notReady} AND spm.spec_id IN (${sellable})`) > 0
    : count(`SELECT COUNT(*) n FROM payment_methods pm WHERE pm.is_active = 1${notReady}`) > 0;
  // a way to reach the owner that customers see: the 客服邮箱, or a contact method shown in the shop (Telegram, 微信…) — the page offers both
  const contactShown = count("SELECT COUNT(*) n FROM contact_methods WHERE is_enabled = 1 AND TRIM(content) != ''") > 0;
  const items = [
    { key: "profile", label: "起店名、留客服联系方式", done: !!setting("site_name") && (!!setting("support_email") || !!setting("company_legal_name") || contactShown), page: "profile", note: "" },
    { key: "pay", label: "打开一种收款方式", done: payDone, page: "paylib", note: payDone ? pay.live.map((c) => c.name).slice(0, 2).join("、") : "" },
    { key: "product", label: "上架第一个商品", done: selling > 0, page: "products", note: selling > 0 ? `${products} 个商品在卖` : "" },
    { key: "codes", label: "放进卡密", done: selling > 0 && codesOk, page: "voucherpools", note: selling > 0 && codesOk && poolSpecs.length ? `还有 ${codesLeft} 张` : "" },
    { key: "legal", label: "看过并发布服务条款和退款政策", done: ownerLegal("terms") && ownerLegal("refund"), page: "legal", note: "" },
    { key: "order", label: "收到第一笔付款", done: count(`SELECT COUNT(*) n FROM orders WHERE ${PAID}`) > 0, page: "", note: "" },
  ];
  const dismissed = stateGet(ctx, "setup_checklist_dismissed", "") === "1";
  return { show: !dismissed && items.some((i) => !i.done), items };
}

const brief = z.object({
  ok: z.boolean(), reason: z.string(),
  windowLabel: z.string(), windowFen: z.number(), deltaPct: z.number().nullable(), series: z.array(z.number()),
  // 首页仪表盘 (2026-11-07): each day of the window on its own, for the small charts under 今天收入 / 今天订单
  dayFen: z.array(z.number()).default([]), dayOrders: z.array(z.number()).default([]),
  todayFen: z.number(), todayOrders: z.number(), customers: z.number(), repeatCustomers: z.number(), avgFen: z.number(), windowOrders: z.number(),
  openDays: z.number(), totalOrders: z.number(),
  milestone: z.object({ title: z.string(), at: z.number() }).nullable(),
  next: z.object({ title: z.string(), remainingFen: z.number(), progress: z.number() }),
  todos: z.array(z.object({ key: z.string(), text: z.string(), page: z.string(), button: z.string(), tone: z.string() })),
  status: z.object({ tone: z.string(), text: z.string(), details: z.array(z.string()) }),
  setup: z.object({ show: z.boolean(), items: z.array(z.object({ key: z.string(), label: z.string(), done: z.boolean(), page: z.string(), note: z.string().default("") })) }),
});
type Brief = z.infer<typeof brief>;
const EMPTY: Omit<Brief, "ok" | "reason"> = {
  windowLabel: "", windowFen: 0, deltaPct: null, series: [], dayFen: [], dayOrders: [], todayFen: 0, todayOrders: 0, customers: 0, repeatCustomers: 0, avgFen: 0, windowOrders: 0,
  openDays: 0, totalOrders: 0, milestone: null, next: { title: "", remainingFen: 0, progress: 0 }, todos: [], status: { tone: "ok", text: "", details: [] }, setup: { show: false, items: [] },
};

/** the numbers of the brief (shared by the 首页 and the 经营日报) */
export async function computeBrief(ctx: Ctx): Promise<Omit<Brief, "ok" | "reason">> {
  const tz = await siteTimezone(ctx);
  const t = now();
  const day = (ts: number) => dayKeyInTz(ts, tz);
  const list = purchases(ctx);
  const refs = refunds(ctx);
  const opened = Number(stateGet(ctx, "hosted_shop_initialized_at", "0")) || list[0]?.at || 0;
  const openDays = opened ? Math.max(1, Math.floor((t - opened) / DAY) + 1) : 0;
  const windowDays = opened && openDays < 30 ? openDays : 30;
  const keys = Array.from({ length: windowDays }, (_, i) => day(t - (windowDays - 1 - i) * DAY));
  const inWindow = new Set(keys);
  const byDay = new Map<string, number>();
  const byDayCount = new Map<string, number>();
  let windowFen = 0, windowOrders = 0, windowGross = 0;
  for (const p of list) {
    const k = day(p.at);
    if (!inWindow.has(k)) continue;
    byDay.set(k, (byDay.get(k) ?? 0) + p.fen);
    byDayCount.set(k, (byDayCount.get(k) ?? 0) + 1);
    windowFen += p.fen; windowGross += p.fen; windowOrders++;
  }
  for (const r of refs) if (inWindow.has(day(r.at))) windowFen -= r.fen;
  // the line only goes up: money received day by day, added up
  let run = 0;
  const series = keys.map((k) => (run += byDay.get(k) ?? 0));
  // change against the 30 days before, only when there is something to compare with
  let deltaPct: number | null = null;
  if (windowDays === 30 && openDays >= 60) {
    const prevKeys = new Set(Array.from({ length: 30 }, (_, i) => day(t - (59 - i) * DAY)));
    const prev = list.filter((p) => prevKeys.has(day(p.at))).reduce((a, p) => a + p.fen, 0) - refs.filter((r) => prevKeys.has(day(r.at))).reduce((a, r) => a + r.fen, 0);
    if (prev > 0) deltaPct = Math.round(((windowFen - prev) / prev) * 1000) / 10;
  }
  const today = day(t);
  const todays = list.filter((p) => day(p.at) === today);
  const perEmail = new Map<string, number>();
  for (const p of list) if (p.email) perEmail.set(p.email, (perEmail.get(p.email) ?? 0) + 1);
  const reached = milestones(list);
  return {
    windowLabel: windowDays === 30 ? "近 30 天营收" : `开店 ${openDays} 天营收`,
    windowFen, deltaPct, series, dayFen: keys.map((k) => byDay.get(k) ?? 0), dayOrders: keys.map((k) => byDayCount.get(k) ?? 0),
    todayFen: todays.reduce((a, p) => a + p.fen, 0), todayOrders: todays.length,
    customers: perEmail.size, repeatCustomers: [...perEmail.values()].filter((n) => n >= 2).length,
    avgFen: windowOrders ? Math.round(windowGross / windowOrders) : 0, windowOrders,
    openDays, totalOrders: list.length,
    milestone: reached.length ? reached[reached.length - 1]! : null,
    next: nextMilestone(list),
    todos: await allTodos(ctx),
    status: shopStatus(ctx),
    setup: await setupChecklist(ctx, await availableCodeCounts(ctx)),
  };
}

export const BriefActions = {
  /** 首页经营简报 (后台重整第 3 步): money in the shop's own day, what waits, the shop's state, the 开店清单 */
  adminBrief: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: brief,
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminBrief");
      if (!auth.ok) return { ok: false, reason: auth.reason, ...EMPTY };
      return { ok: true, reason: "ok", ...(await computeBrief(ctx)) };
    },
  }),

  /** 开店清单「收起」: the owner has seen it; it stays folded away */
  adminDismissSetupChecklist: defineAction({
    request: z.object({ apiKey: z.string() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminDismissSetupChecklist");
      if (!auth.ok) return { ok: false, reason: auth.reason };
      stateSet(ctx, "setup_checklist_dismissed", "1");
      ctx.invalidateQueries();
      return { ok: true, reason: "dismissed" };
    },
  }),
};

/** 免费店休眠 (shopctl.ts sleepShop leaves this file next to the database): a sleeping shop's jobs wake 15 minutes a week for the off-site */
const asleep = () => existsSync(join(dirname(process.env.SA_DB_PATH ?? ""), "SLEEPING"));

/** 经营日报: every morning at 09:00 in the shop's time zone, yesterday's money, orders, customers, what waits and the
 *  milestone, to the owner (emitEmail, digest tier; the owner can switch it off in 店铺 › 邮件). No codes, no customer
 *  emails, no order details. A hosted shop only (aiqq.io keeps its operations summary). */
export async function maybeSendDailyBrief(ctx: Ctx): Promise<boolean> {
  if (!isHostedShop() || asleep()) return false;
  const tz = await siteTimezone(ctx);
  const t = now();
  let hour = 0;
  try { hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(new Date(t))); } catch { hour = new Date(t).getUTCHours(); }
  if (hour < 9) return false;
  const today = dayKeyInTz(t, tz);
  const kind = `daily_brief:${today}`;
  const claim = sq(ctx).query("INSERT OR IGNORE INTO alert_throttle (kind, last_sent_at, suppressed, every_min) VALUES (?, ?, 0, 0)").run(kind, t);
  if (claim.changes !== 1) return false;
  const to = (await adminAlertEmail(ctx)).trim();
  if (!to || (await mailHoldReason(ctx, "digest", to))) return false;
  const yesterday = dayKeyInTz(t - DAY, tz);
  const list = purchases(ctx);
  const y = list.filter((p) => dayKeyInTz(p.at, tz) === yesterday);
  const yRefunds = refunds(ctx).filter((r) => dayKeyInTz(r.at, tz) === yesterday);
  const seenBefore = new Set(list.filter((p) => dayKeyInTz(p.at, tz) < yesterday).map((p) => p.email));
  const yEmails = new Set(y.map((p) => p.email).filter(Boolean));
  const newCustomers = [...yEmails].filter((e) => !seenBefore.has(e)).length;
  const revenue = y.reduce((a, p) => a + p.fen, 0) - yRefunds.reduce((a, r) => a + r.fen, 0);
  const yuan = (fen: number) => `¥${(fen / 100).toFixed(2)}`;
  const hit = milestones(list).filter((m) => dayKeyInTz(m.at, tz) === yesterday);
  const next = nextMilestone(list);
  const todo = await allTodos(ctx);
  const rows: [string, string, boolean?][] = [
    ["营收", yuan(revenue), true],
    ["付款订单", `${y.length} 笔`],
    ["顾客", `${yEmails.size} 位${newCustomers ? `（新顾客 ${newCustomers} 位）` : ""}`],
  ];
  if (yRefunds.length) rows.push(["退款", `${yRefunds.length} 笔 · ${yuan(yRefunds.reduce((a, r) => a + r.fen, 0))}`]);
  if (hit.length) rows.push(["里程碑", hit.map((m) => m.title).join("、")]);
  if (next.title) rows.push(["下一站", next.remainingFen ? `${next.title}，还差 ${yuan(next.remainingFen)}` : next.title]);
  const vars = { day: yesterday.slice(5), revenue: (revenue / 100).toFixed(2), orders: String(y.length), customers: String(yEmails.size), todo_count: String(todo.length) };
  await emitEmail(ctx, "owner_daily_brief", to, vars, kind, { rows, todo: todo.map((x) => x.text), buttonUrl: `${mainSite()}/#/admin`, admin: true });
  return true;
}
registerEmailTick("owner_daily_brief", maybeSendDailyBrief);
