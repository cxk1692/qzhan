// 让货名单收录（只有装在店主自己服务器上的店有）。
//
// 货名单（https://hmd.ngo）是本项目作者做的免费比价网站：顾客在那里比各家卡网的价格，点「去看看」到店里买。它收一家自己建站的店，只读这家店根目录
// 下的一个文件 /bigejia.json（格式 bigejia.v1）。这里替店主做三件事：
//   1. 生成这个文件：店名，和店铺首页上本来就看得到的商品（名称、价格、有没有货、链接）。不写库存数、成本、合作伙伴价、订单、顾客。
//   2. 第一次有能买的商品时，把店铺网址提交给货名单（只发网址这一项），再问几次「收了没有」给店主看。
//   3. 关掉：文件变成 404，货名单下次来读就下架，不再提交。重新打开会再提交一次。
// 店主在货名单的站长后台认领这家店时，把那边给的验证码（hmd- 加 8 位）填在这里，写进文件最外层的 verify，不用改店名、不用改文件。
// 开关是设置 hmd_listing：新装的店在安装时问一句（直接回车 = 开），以前装好的店升级以后是空的（还没选）= 不生成、不提交，后台首页问店主一次。
//
// 文件暂时给不了（维护、整站锁定）答 503，从不答 404：对货名单来说 404 就是店主自己撤掉了。
import { Actions, audit, checkScope } from "../actions";
import { siteBase, siteName } from "../core/brand";
import { settingRaw, sq } from "../core/db";
import { isSelfHosted } from "../core/hosted";
import { stateGet, stateSet } from "../core/job_state";
import { siteFromHost } from "../core/site";
import { breakerLevel, maintenanceOn } from "../core/site_gate";
import { defineAction, z, type ActionDef, type Ctx } from "../space-sdk";
import { payCardStates } from "./pay_cards";

export const HMD_URL = "https://hmd.ngo";
const REPORT_URL = `${HMD_URL}/apply/shop`;
export const PRICE_FILE_PATH = "/bigejia.json";
export const PRICE_FILE_FORMAT = "bigejia.v1";
/** what 货名单 takes from one file */
const MAX_ITEMS = 500, MAX_TITLE = 120, MAX_NAME = 40;
const KEY = "hmd_listing", CODE_KEY = "hmd_verify", REPORT_KEY = "hmd_listing_report", READS_KEY = "hmd_listing_reads";
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

// ---------------------------------------------------------------------------
// The switch
// ---------------------------------------------------------------------------
/** "1" on, "0" off, "" the owner has not been asked yet (a shop from before this version) */
export function hmdChoice(ctx: Ctx): "1" | "0" | "" {
  const v = settingRaw(ctx, KEY, "").trim();
  return v === "1" || v === "0" ? v : "";
}
export const hmdListingOn = (ctx: Ctx): boolean => isSelfHosted() && hmdChoice(ctx) === "1";

/** the code 货名单's 站长后台 gives an owner who claims the shop; "" = none, and nothing that is not such a code ever gets into the file */
const CODE = /^hmd-[0-9a-f]{8}$/;
export function hmdCode(ctx: Ctx): string {
  const v = settingRaw(ctx, CODE_KEY, "").trim();
  return CODE.test(v) ? v : "";
}

/** the shop's own https address, or "" when it has none 货名单 could open (localhost, an IP, http) */
export function publicSite(base = siteBase()): string {
  try {
    const u = new URL(base);
    const last = u.hostname.split(".").pop() ?? "";
    return u.protocol === "https:" && !u.port && u.hostname.includes(".") && /[a-z]/.test(last) && !["localhost", "test", "local", "internal", "invalid", "example"].includes(last) ? u.origin : "";
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------
export type PriceItem = { id: string; title: string; price: number; status: "in_stock" | "low_stock" | "out_of_stock"; url: string };
export type PriceFile = { format: string; name: string; currency: "CNY"; verify?: string; items: PriceItem[] };
type StoreSpec = { id: number; name: string; priceYuan: number; stockLevel: string; payments: { id: number }[] };
type Storefront = { brands: { name: string; specs: StoreSpec[] }[] };

const line = (s: string, max: number) => [...s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()].slice(0, max).join("");

/** can a customer order at all: the 人机验证 keys are in (without them every order is refused), and orders are not stopped (紧急停止) */
const keysIn = (ctx: Ctx) => process.env.SA_FAIL_CLOSED !== "1" || !!settingRaw(ctx, "turnstile_secret_key", "").trim();
const takesOrders = (ctx: Ctx) => keysIn(ctx) && breakerLevel() < 1;

/**
 * What the shop's own page shows, read the way the page reads it (getStorefront), so a hidden product, a closed category or a partner's price never
 * gets out here. A product no open 收款方式 can take is not for sale yet and is left out; while nobody can order, everything is 没货.
 */
export async function buildPriceFile(ctx: Ctx, site = siteBase()): Promise<PriceFile> {
  const sf = (await (Actions.getStorefront as unknown as ActionDef).handler(ctx, {})) as Storefront;
  const unready = new Set((await payCardStates(ctx)).unready);
  const open = takesOrders(ctx);
  const items: PriceItem[] = [];
  for (const b of sf.brands) for (const s of b.specs) {
    if (items.length >= MAX_ITEMS) break;
    if (!(s.priceYuan > 0) || !s.payments.some((p) => !unready.has(p.id))) continue;
    const brand = b.name.trim(), spec = s.name.trim();
    const title = line(!brand || spec.toLowerCase().includes(brand.toLowerCase()) ? spec : `${brand} ${spec}`, MAX_TITLE);
    if (!title) continue;
    const status = !open || s.stockLevel === "sold_out" ? "out_of_stock" : s.stockLevel === "low" ? "low_stock" : "in_stock";
    items.push({ id: String(s.id), title, price: Math.round(s.priceYuan * 100) / 100, status, url: `${site}/#/p/${s.id}` });
  }
  const verify = hmdCode(ctx);
  return { format: PRICE_FILE_FORMAT, name: line(siteName(ctx), MAX_NAME), currency: "CNY", ...(verify ? { verify } : {}), items };
}

// one minute: 货名单 comes about once an hour, and nobody else gets to make the server work for it
const FILE_CACHE_MS = MIN;
let cached: { at: number; body: string } | null = null;

/** GET /bigejia.json */
export async function handlePriceFile(ctx: Ctx, req: Request): Promise<Response> {
  const say = (body: string, status: number, type = "text/plain", more: Record<string, string> = {}) =>
    new Response(req.method === "HEAD" ? null : body, { status, headers: { "content-type": `${type}; charset=utf-8`, "cache-control": status === 200 ? "public, max-age=60" : "no-store", ...more } });
  // a partner's own domain is not this shop's address: its prices are the partner's
  if (!hmdListingOn(ctx) || siteFromHost(ctx, req.headers.get("host") ?? "").agentId !== null) return say("not found", 404);
  if (maintenanceOn() || breakerLevel() >= 3) return say("back soon", 503, "text/plain", { "retry-after": "600" });
  if (/\bBigejia\//.test(req.headers.get("user-agent") ?? "")) noteRead(ctx, Date.now());
  if (!cached || Date.now() - cached.at > FILE_CACHE_MS) cached = { at: Date.now(), body: JSON.stringify(await buildPriceFile(ctx)) };
  return say(cached.body, 200, "application/json");
}

/** when 货名单 came, the last three times (one visit may ask twice within a minute: counted once) */
export function reads(ctx: Ctx): number[] {
  try {
    const v = JSON.parse(stateGet(ctx, READS_KEY, "[]")) as unknown;
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : [];
  } catch {
    return [];
  }
}
export function noteRead(ctx: Ctx, at: number): void {
  const had = reads(ctx);
  if (at - (had.at(-1) ?? 0) < 5 * MIN) return;
  stateSet(ctx, READS_KEY, JSON.stringify([...had, at].slice(-3)));
}
/** it reads a shop it has in over and over; one or two visits are only it having a look at a new application */
export function readRegularly(ctx: Ctx, t: number): boolean {
  const r = reads(ctx);
  return r.length === 3 && t - r[0]! < 4 * DAY && t - r[2]! < 2 * DAY;
}

// ---------------------------------------------------------------------------
// Telling 货名单 where the shop is
// ---------------------------------------------------------------------------
/** what was sent for which address and what 货名单 last said about it */
type Report = { site: string; receipt: string; state: string; title: string; hint: string; tip: string; sentAt: number; askedAt: number; nextAt: number; tries: number };
const NOTHING = { receipt: "", state: "", title: "", hint: "", tip: "", sentAt: 0, askedAt: 0, nextAt: 0, tries: 0 };

export function reportOf(ctx: Ctx, site: string): Report {
  try {
    const r = JSON.parse(stateGet(ctx, REPORT_KEY, "{}")) as Partial<Report>;
    if (r.site === site) return { ...NOTHING, ...r, site };
  } catch { /* nothing usable: start again */ }
  return { ...NOTHING, site };
}
const save = (ctx: Ctx, r: Report) => stateSet(ctx, REPORT_KEY, JSON.stringify(r));

/** 货名单 has the shop */
const IN = new Set(["approved", "priced", "soldout", "unpriced"]);
/** it said no: never sent again by the program, only when the owner turns the switch off and on */
const NO = new Set(["refused", "rejected"]);
/** a shop that was in and has not been read for this long is sent in again */
const UNREAD_MS = 3 * DAY;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Answer = { status: number; retryMs: number; body: Record<string, unknown> };
async function post(call: Fetch, body: Record<string, string>): Promise<Answer> {
  // no version, no name, no count: the address of the shop (or the receipt for it) and nothing else
  const r = await call(REPORT_URL, { method: "POST", redirect: "error", headers: { "content-type": "application/json", "user-agent": "qzhan" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  const text = (await r.text()).slice(0, 20_000);
  let j: unknown = null;
  try { j = JSON.parse(text); } catch { /* not its answer */ }
  const wait = Number(r.headers.get("retry-after"));
  return { status: r.status, retryMs: Number.isFinite(wait) && wait > 0 ? Math.min(wait * 1000, DAY) : 0, body: j && typeof j === "object" ? (j as Record<string, unknown>) : {} };
}
const text = (v: unknown, max: number) => (typeof v === "string" ? line(v, max) : "");
function told(r: Report, b: Record<string, unknown>): Report {
  const steps = Array.isArray(b.steps) ? b.steps : [];
  return { ...r, state: text(b.state, 30), title: text(b.title, 60), hint: text(b.hint, 300), tip: text(steps[0], 300) };
}

/** every 10 minutes (jobs/definitions.ts); most rounds find nothing to do and send nothing */
export async function hmdListingTick(ctx: Ctx, call: Fetch = fetch, t = Date.now()): Promise<{ status: "ok" | "noop" | "warn"; summary: string }> {
  const noop = (summary: string) => ({ status: "noop" as const, summary });
  if (!hmdListingOn(ctx)) return noop("没打开");
  const site = publicSite();
  if (!site) return noop("店铺网址不是公开的 https 域名，不提交");
  const r = reportOf(ctx, site);
  if (NO.has(r.state)) return noop(`货名单：${r.title}`);
  if (t < r.nextAt) return noop("还没到时间");
  const reading = readRegularly(ctx, t);
  const failed = (why: string, waitMs = 0) => {
    const tries = r.tries + 1;
    save(ctx, { ...r, tries, nextAt: t + Math.max(waitMs, Math.min(DAY, HOUR * 2 ** Math.min(tries - 1, 5))) });
    return { status: "warn" as const, summary: `${why}，过一会儿再试` };
  };

  // sent already: ask how it went — once an hour on the first day, then twice a day, once a day when it is in
  if (r.receipt) {
    let a: Answer;
    try { a = await post(call, { receipt: r.receipt }); } catch { return failed("货名单没连上"); }
    if (a.status !== 200 || a.body.ok !== true) return failed(`货名单回了 ${a.status}`, a.retryMs);
    const now = { ...told(r, a.body), askedAt: t, tries: 0, nextAt: t + (t - r.sentAt < DAY ? HOUR : (IN.has(text(a.body.state, 30)) ? 24 : 12) * HOUR) };
    // a receipt lasts 30 days; and a shop that was in but is not read any more (its server was down for long, say) goes in again
    const over = now.state === "unknown" || (IN.has(now.state) && !reading && t - Math.max(r.sentAt, reads(ctx).at(-1) ?? 0) > UNREAD_MS);
    if (!over) {
      save(ctx, now);
      return { status: now.state === r.state ? "noop" : "ok", summary: `货名单：${now.title}` };
    }
  }
  if (reading) {
    // in already (its receipt is over, or it was sent in by hand): nothing to send
    save(ctx, { ...NOTHING, site, nextAt: t + DAY });
    return noop("货名单一直在读，不用提交");
  }

  const file = await buildPriceFile(ctx, site);
  if (!file.items.some((i) => i.status !== "out_of_stock")) return noop("还没有能买的商品，有了就提交");
  let a: Answer;
  try { a = await post(call, { url: site }); } catch { return failed("货名单没连上"); }
  if (a.status !== 200 || a.body.ok !== true || typeof a.body.receipt !== "string" || !/^[a-f0-9]{32}$/.test(a.body.receipt)) return failed(a.status === 429 ? "货名单让等一会儿" : `货名单回了 ${a.status}`, a.retryMs);
  save(ctx, { ...told({ ...NOTHING, site }, a.body), receipt: a.body.receipt, sentAt: t, askedAt: t, nextAt: t + 20 * MIN });
  return { status: "ok", summary: `店铺网址已提交给货名单：${site}` };
}

// ---------------------------------------------------------------------------
// The owner's page
// ---------------------------------------------------------------------------
type View = { tone: "ok" | "wait" | "bad" | "off"; title: string; text: string };
/** where things stand, in the owner's words */
export async function hmdView(ctx: Ctx, t = Date.now()): Promise<View> {
  const choice = hmdChoice(ctx);
  if (choice !== "1") return choice === "0" ? { tone: "off", title: "关着", text: "货名单不会收录你的店；以前收录过的，它下次来读的时候就下架。" } : { tone: "off", title: "还没打开", text: "打开以后自动办，不用填表。" };
  const site = publicSite();
  if (!site) return { tone: "bad", title: "网址不对", text: "店铺网址要是公开的 https 域名，货名单才打得开。" };
  const r = reportOf(ctx, site), reading = readRegularly(ctx, t);
  if (r.state === "unpriced") return { tone: "ok", title: "已收录，还没有能比价的商品", text: "货名单比的是 AI 会员、成品号、邮箱这些。商品名里写清楚是什么、多久（例如「ChatGPT Plus 1 个月 直充」），更容易认出来。" };
  if (reading || IN.has(r.state)) return { tone: "ok", title: "已收录", text: "货名单定时来读你的价格，改价、上架、卖完都会自动跟着变。" };
  if (r.state === "wait30" || r.state === "nodate") return { tone: "wait", title: "已提交，等域名满 30 天", text: "为了防骗子站，货名单只自动收域名注册满 30 天的店。到时候自动收，你不用做什么。" };
  if (["received", "queued", "pending"].includes(r.state)) return { tone: "wait", title: "已提交，等货名单处理", text: "一般几十分钟到一天。你不用做什么。" };
  if (r.state && r.state !== "unknown") return { tone: "bad", title: r.title || "暂时没收", text: [r.hint, r.tip].filter(Boolean).join("") };
  if (!keysIn(ctx)) return { tone: "wait", title: "等你开张", text: "先填好 Cloudflare 人机验证的两个钥匙（没填的话顾客下不了单），填好以后自动提交。" };
  const file = await buildPriceFile(ctx, site);
  if (!file.items.some((i) => i.status !== "out_of_stock")) return { tone: "wait", title: "等你上架", text: "店里有了能买的商品（有货、有打开的收款方式），就自动提交。" };
  return { tone: "wait", title: "马上提交", text: r.tries > 0 ? "刚才没提交成，过一会儿自动再试，你不用做什么。" : "几分钟之内自动提交，你不用做什么。" };
}

const EMPTY = { available: false, choice: "", tone: "off", title: "", text: "", fileUrl: "", lastReadAt: 0, code: "" };
export const HmdListingActions = {
  adminHmdListing: defineAction({
    request: z.object({ apiKey: z.string().optional() }),
    response: z.object({ ok: z.boolean(), reason: z.string(), available: z.boolean(), choice: z.string(), tone: z.string(), title: z.string(), text: z.string(), fileUrl: z.string(), lastReadAt: z.number(), code: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "dashboard:read", "adminHmdListing");
      if (!auth.ok) return { ok: false, reason: auth.reason, ...EMPTY };
      if (!isSelfHosted()) return { ok: true, reason: "ok", ...EMPTY };
      const choice = hmdChoice(ctx);
      return { ok: true, reason: "ok", available: true, choice, ...(await hmdView(ctx)), fileUrl: choice === "1" ? `${siteBase()}${PRICE_FILE_PATH}` : "", lastReadAt: reads(ctx).at(-1) ?? 0, code: hmdCode(ctx) };
    },
  }),
  /** the switch; turning it on again also sends the shop in again */
  adminHmdListingSet: defineAction({
    request: z.object({ apiKey: z.string().optional(), on: z.boolean() }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminHmdListingSet", `setting:${KEY}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!isSelfHosted()) return { ok: false, reason: "not_self_hosted: 只有装在自己服务器上的店有这个开关" };
      const before = hmdChoice(ctx), after = args.on ? "1" : "0";
      if (before === after) return { ok: true, reason: "nothing" };
      sq(ctx).query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(KEY, after);
      stateSet(ctx, REPORT_KEY, "{}");
      stateSet(ctx, READS_KEY, "[]");
      cached = null;
      await audit(ctx, auth.caller.operatorType, "setting.updated", `setting:${KEY}`, { value: after }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before: { value: before }, after: { value: after } });
      return { ok: true, reason: "saved" };
    },
  }),
  /** the code for claiming the shop in 货名单's 站长后台; "" takes it out of the file again */
  adminHmdListingCode: defineAction({
    request: z.object({ apiKey: z.string().optional(), code: z.string().max(100) }),
    response: z.object({ ok: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const auth = await checkScope(ctx, args.apiKey, "settings:write", "adminHmdListingCode", `setting:${CODE_KEY}`);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!isSelfHosted()) return { ok: false, reason: "not_self_hosted: 只有装在自己服务器上的店有这一格" };
      const after = args.code.trim().toLowerCase();
      if (after && !CODE.test(after)) return { ok: false, reason: "code_invalid: 验证码是 hmd- 开头、后面 8 位数字或字母，从货名单的站长后台整个复制过来" };
      const before = hmdCode(ctx);
      if (before === after) return { ok: true, reason: "nothing" };
      sq(ctx).query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(CODE_KEY, after);
      cached = null;
      await audit(ctx, auth.caller.operatorType, "setting.updated", `setting:${CODE_KEY}`, { value: after }, { operatorType: auth.caller.operatorType, operatorId: auth.caller.operatorId, before: { value: before }, after: { value: after } });
      return { ok: true, reason: "saved" };
    },
  }),
};
