// ZovoCard open API (https://zovocard.com/openapi/v1): the calls GPT 自动代充 makes there. What to do with an answer is decided in
// modules/gpt_zovocard.ts; this file only sends, reads and names what went wrong.
// One key (App Secret, header X-API-Key). Every answer is {code, msg, data}; an error also has error_code. Decisions are made on the HTTP
// status and error_code only: msg is written for people and changes. It is shown to the shop owner after cleanText(), never kept as it came.
// The card list carries full card numbers: only the last four digits leave this file, and the card detail call (number, CVV) is not here.
import { gptPlatformFetch } from "../core/upstream_hosts";
import { toMicros } from "./orbitcard";

export type ZovoCreds = { apiKey: string; baseUrl: string };

/** Reads and the pre-check: as long as ZovoCard's own client waits (ZOVOCARD_TIMEOUT_MS overrides). */
export const ZOVOCARD_TIMEOUT_MS = 45_000;
/** The submit: longer, so a slow but accepted order is not mistaken for an unclear one (ZOVOCARD_SUBMIT_TIMEOUT_MS overrides). */
export const ZOVOCARD_SUBMIT_TIMEOUT_MS = 90_000;
const readTimeout = () => Number(process.env.ZOVOCARD_TIMEOUT_MS) || ZOVOCARD_TIMEOUT_MS;
const submitTimeout = () => Number(process.env.ZOVOCARD_SUBMIT_TIMEOUT_MS) || ZOVOCARD_SUBMIT_TIMEOUT_MS;

export type ZovoResult = {
  ok: boolean;
  data?: unknown;
  /** short and safe: the status and ZovoCard's error_code */
  error?: string;
  /** ZovoCard's own words for the owner, cleaned (cleanText) */
  detail?: string;
  /** the HTTP status, or the body's own 4xx / 5xx code when an error came with a 200 */
  status?: number;
  errorCode?: string;
  /** a 403 that is not ZovoCard's answer: the protection in front of it turned this server away */
  foreign?: boolean;
  /** certain that nothing went out */
  notSent?: boolean;
};

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Words that came from outside, fit to show and keep: no e-mail address, key, token or card number gets through. */
export function cleanText(raw: unknown, max = 160): string {
  return (typeof raw === "string" ? raw : "")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[邮箱]")
    .replace(/\b[as]k[_-]\S+/gi, "[钥匙]")
    .replace(/[\x21-\x7e]{24,}/g, "[略]") // a long run without spaces: a session, a token, a link
    .replace(/\d(?:[ -]?\d){8,}/g, "[略]") // nine digits and more, in groups too
    .replace(/\s+/g, " ").trim().slice(0, max);
}
const cleanCode = (raw: unknown): string => (typeof raw === "string" && /^[A-Za-z0-9_]{1,60}$/.test(raw) && !/^[as]k_/i.test(raw) ? raw : "");

async function call(c: ZovoCreds, method: "GET" | "POST", path: string, opts: { body?: Record<string, unknown>; idem?: string; timeoutMs?: number } = {}): Promise<ZovoResult> {
  const url = `${c.baseUrl.replace(/\/+$/, "")}${path}`;
  const timeoutMs = opts.timeoutMs ?? readTimeout();
  const init = {
    method,
    headers: {
      Accept: "application/json",
      "X-API-Key": c.apiKey,
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
      ...(opts.idem ? { "Idempotency-Key": opts.idem } : {}),
    } as Record<string, string>,
    ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
    redirect: "manual" as const, // the key and the customer's session never follow a redirect to another address
    signal: AbortSignal.timeout(timeoutMs),
  };
  try {
    const via = gptPlatformFetch(url);
    const resp = via ? await via(url, { ...init, timeoutMs }) : await fetch(url, init);
    const raw = (await resp.json().catch(() => null)) as unknown;
    const env = obj(raw);
    const code = num(env.code);
    if (resp.ok && code === 0) return { ok: true, data: env.data, status: resp.status };
    // the doc lists answers whose error is only in the body (HTTP 200 with code 404)
    const status = resp.ok && code != null && code >= 400 && code < 600 ? code : resp.status;
    const errorCode = cleanCode(env.error_code) || undefined;
    return { ok: false, status, errorCode, foreign: status === 403 && code == null, detail: cleanText(env.msg), error: `http ${status}${errorCode ? ` ${errorCode}` : ""}` };
  } catch (e) {
    if ((e as { code?: string } | null)?.code === "RELAY_NOT_SENT") return { ok: false, notSent: true, error: "not_sent" };
    const { name = "", code = "" } = (e ?? {}) as { name?: string; code?: unknown };
    // a short word like ECONNREFUSED; the runtime's own sentence says nothing to an owner
    return { ok: false, error: `network: ${name === "TimeoutError" || name === "AbortError" ? "timeout" : cleanCode(code) || "failed"}` };
  }
}

/** What an answer means for us. Only "unknown" may have reached the order book; every other one is a clear no. */
export type ZovoErrorKind =
  | "ok"
  | "rate" // 429, or nothing went out: later, with the same identity
  | "blocked" // the protection in front of ZovoCard turned this server away: later, with the same identity
  | "auth" // 401, or a 403 without a reason (= the key's IP 白名单): the owner looks at the key
  | "access" // this account may not use GPT 直充 through the API yet
  | "balance" // no money on the account
  | "paused" // ZovoCard takes no such orders now
  | "session" // the customer logs in to ChatGPT again and pastes a new session
  | "account" // this ChatGPT account can't take this plan
  | "price" // the quote is out of date
  | "card" // this card can't pay this order
  | "not_found"
  | "refused" // any other clear refusal
  | "unknown"; // timeout, 5xx, 408, 409, an answer that can't be read: it may have been accepted
const BY_CODE: Record<string, ZovoErrorKind> = {
  ACCOUNT_UNAVAILABLE: "auth",
  GPT_DIRECT_ACCESS_DENIED: "access", FORBIDDEN: "access",
  INSUFFICIENT_BALANCE: "balance", RECHARGE_REQUIRED: "balance",
  GPT_DIRECT_UNAVAILABLE: "paused", GPT_DIRECT_PAUSED: "paused", CHANNEL_UNAVAILABLE: "paused", DIRECT_PRODUCT_DISABLED: "paused",
  GPT_SESSION_INVALID: "session", SESSION_REQUIRED: "session",
  GPT_PLAN_ALREADY_ACTIVE: "account", PRECHECK_REJECTED: "account",
  GPT_PRICE_UNCONFIRMED: "price",
};
export function classifyZovo(r: ZovoResult): ZovoErrorKind {
  if (r.ok) return "ok";
  if (r.notSent) return "rate";
  const st = r.status ?? 0;
  const code = (r.errorCode ?? "").toUpperCase();
  if (st === 429) return "rate";
  if (r.foreign) return "blocked";
  if (st === 401) return "auth";
  if (BY_CODE[code]) return BY_CODE[code]!;
  if (st === 403) return "auth";
  if (st === 404) return "not_found";
  if (st >= 400 && st < 500 && st !== 408 && st !== 409) return code.startsWith("CARD_") ? "card" : "refused";
  return "unknown";
}

/** What the customer pasted, as ZovoCard takes it: the whole session when it has a sessionToken (it lasts longer), else the access token. */
export type ZovoCredential = { mode: "session"; session: string } | { mode: "access_token"; accessToken: string };
export function zovoCredential(session: Record<string, unknown>): ZovoCredential | null {
  if (typeof session.sessionToken === "string" && session.sessionToken.trim()) return { mode: "session", session: JSON.stringify(session) };
  if (typeof session.accessToken === "string" && session.accessToken.trim()) return { mode: "access_token", accessToken: session.accessToken.trim() };
  return null;
}

/** A plan of ChatGPT that can be bought now; the amounts are ZovoCard's reference in the smallest unit of `currency`, not the price. */
export type ZovoPlan = { key: string; name: string; currency: string; expectedMinor: number | null; maxMinor: number | null };
/**
 * The memberships on sale: listed in `registry`, `purchasable`, and switched on in `plans` (all three, as the doc says; an older version
 * sends no `purchasable`). Left out: Codex 点数 and the renewal of Pro 20x, which need an account that already pays. Both spellings of the
 * fields are read (ZovoCard's own client does the same).
 */
export function zovoPlans(data: unknown): ZovoPlan[] {
  const d = obj(data);
  const conf = obj(d.plans);
  return rows(d.registry)
    .filter((p) => {
      const product = str(p.product);
      const c = obj(conf[str(p.acc_plan_key) || str(p.key)]);
      return /^[a-z0-9_]{1,40}$/.test(str(p.key)) && (product === "" || product === "gpt") && p.purchasable !== false && c.enabled !== false
        && p.is_credit !== true && p.requires_active_subscription !== true && !/renew|^credit/.test(str(p.key));
    })
    .sort((a, b) => (num(a.sort_order) ?? 999) - (num(b.sort_order) ?? 999) || (num(a.tier) ?? 99) - (num(b.tier) ?? 99))
    .map((p) => {
      const c = obj(conf[str(p.acc_plan_key) || str(p.key)]);
      const max = num(c.maxAmountMinor ?? c.max_amount_minor);
      return {
        key: str(p.key),
        name: `ChatGPT ${cleanText(str(p.label) || str(c.label), 40) || str(p.key)}`,
        currency: (str(c.currency) || str(p.checkout_currency)).toUpperCase(),
        expectedMinor: num(c.expectedAmountMinor ?? c.expected_amount_minor) ?? num(p.checkout_amount_minor),
        maxMinor: max != null && max > 0 ? max : null,
      };
    });
}

export type ZovoCard = { id: number; last4: string; status: string; availableMicros: number };
export type ZovoQuote = { currency: string; amountMinor: number; exponent: number };
/** One 直充 order as ZovoCard tells it, without anything that belongs to the customer. */
export type ZovoOrder = {
  id: string; plan: string; status: string; stage: string; message: string; clientRequestId: string;
  cardId: number | null; last4: string; feeStatus: string; renewalStatus: string; finalMinor: number | null; quotedMinor: number | null; currency: string;
};
const last4Of = (v: unknown) => str(v).replace(/\D/g, "").slice(-4);
function readOrder(v: unknown): ZovoOrder | null {
  const o = obj(v);
  const id = str(o.id ?? o.order_id);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  return {
    id, plan: str(o.plan).slice(0, 40), status: str(o.status).trim().toLowerCase().slice(0, 40), stage: str(o.stage).trim().toLowerCase().slice(0, 60),
    message: cleanText(o.message), clientRequestId: str(o.client_request_id), cardId: num(o.card_id), last4: last4Of(o.card_last_four) || last4Of(o.card_number),
    feeStatus: str(o.service_fee_status).toLowerCase().slice(0, 40), renewalStatus: str(o.renewal_status).toLowerCase().slice(0, 40),
    finalMinor: num(o.final_amount_minor), quotedMinor: num(o.quoted_amount_minor), currency: str(o.currency).toUpperCase().slice(0, 8),
  };
}

export const zovo = {
  async balance(c: ZovoCreds) {
    const r = await call(c, "GET", "/balance");
    const d = obj(r.data);
    return { r, spendableMicros: r.ok ? toMicros(d.spendable_balance ?? d.balance) : null };
  },
  async plans(c: ZovoCreds) {
    const r = await call(c, "GET", "/gpt-direct/plans?product=gpt");
    return { r, version: num(obj(r.data).version), plans: r.ok ? zovoPlans(r.data) : [] };
  },
  /** The owner's cards, at most 500 (the full number in the answer is cut to its last four digits here). */
  async cards(c: ZovoCreds) {
    const cards: ZovoCard[] = [];
    let seen = 0;
    let r: ZovoResult = { ok: true };
    for (let page = 1; page <= 5; page++) {
      r = await call(c, "GET", `/cards?page=${page}&page_size=100`);
      if (!r.ok) return { r, cards };
      const d = obj(r.data);
      const list = rows(d.list);
      seen += list.length;
      for (const x of list) {
        const id = num(x.id);
        if (id != null && id > 0) cards.push({ id, last4: last4Of(x.card_number), status: str(x.status).toUpperCase(), availableMicros: toMicros(x.available_amount) ?? 0 });
      }
      if (list.length === 0 || seen >= (num(d.total) ?? 0)) break;
    }
    return { r: { ...r, data: undefined }, cards };
  },
  /** How many more orders a card takes: -1 = no limit, null = ZovoCard didn't say. */
  async usage(c: ZovoCreds, cardId: number) {
    const r = await call(c, "GET", `/gpt-direct/cards/${cardId}/usage?product=gpt`);
    const d = obj(r.data);
    return { r, remaining: r.ok ? num(d.remaining ?? obj(d.usage).remaining ?? obj(d.card_usage).remaining) : null };
  },
  /** May this account use 直充 at all? A pre-check without a credential: an account without the permission is refused for that first. */
  async mayOrder(c: ZovoCreds): Promise<ZovoResult> {
    const r = await call(c, "POST", "/gpt-direct/preflight", { body: { product: "gpt", credential: { mode: "session", session: "" } } });
    return { ...r, data: undefined };
  },
  /** Asks ZovoCard to look at the ChatGPT account: its plan now, and today's price for each plan. Nothing is bought. */
  async preflight(c: ZovoCreds, credential: ZovoCredential) {
    const r = await call(c, "POST", "/gpt-direct/preflight", { body: { product: "gpt", credential } });
    const d = obj(r.data);
    const quotes = obj(d.quotes);
    return {
      // the raw answer is not handed on: it has the customer's address and the one-time token
      r: { ...r, data: undefined } as ZovoResult,
      token: str(d.preflight_token),
      email: str(d.email),
      currentPlan: cleanText(d.currentPlan ?? d.current_plan, 40).toLowerCase(),
      quoteError: r.ok ? cleanText(d.quote_error) || (d.quote_error ? "没有报价" : "") : "",
      quote(plan: string): ZovoQuote | null {
        const q = obj(quotes[plan]);
        const amountMinor = num(q.amountMinor ?? q.amount_minor);
        return amountMinor != null && amountMinor > 0 ? { currency: str(q.currency).toUpperCase(), amountMinor, exponent: Math.min(4, Math.max(0, Math.floor(num(q.minorUnitExponent ?? q.minor_unit_exponent) ?? 2))) } : null;
      },
    };
  },
  /** One POST. HTTP 202 means "taken into the queue", not "done". `product` is always spelled out: an unknown one is sold as GPT. */
  async createOrder(c: ZovoCreds, a: { cardId: number; plan: string; credential: ZovoCredential; preflightToken: string; clientRequestId: string; pricingVersion: number | null; idem: string }) {
    const r = await call(c, "POST", "/gpt-direct/orders", {
      body: {
        product: "gpt", plan: a.plan, card_id: a.cardId, credential: a.credential, client_request_id: a.clientRequestId,
        ...(a.preflightToken ? { preflight_token: a.preflightToken } : {}), ...(a.pricingVersion != null ? { pricing_version: a.pricingVersion } : {}),
      },
      idem: a.idem, timeoutMs: submitTimeout(),
    });
    return { r: { ...r, data: undefined } as ZovoResult, kind: classifyZovo(r), order: r.ok ? readOrder(r.data) : null };
  },
  async getOrder(c: ZovoCreds, id: string) {
    const r = await call(c, "GET", `/gpt-direct/orders/${encodeURIComponent(id)}`);
    const d = obj(r.data);
    // the last event that says something the owner can use
    const last = rows(d.events).map((e) => ({ code: cleanCode(e.public_code), message: cleanText(e.public_message) })).filter((e) => e.code || e.message).pop();
    return { r: { ...r, data: undefined } as ZovoResult, kind: classifyZovo(r), order: r.ok ? readOrder(d.order ?? r.data) : null, event: last ?? null };
  },
  /**
   * The order with our number, looked for in the list (there is no look-up by client_request_id). `complete` = the list was read to its
   * end and every order in it says its number, so "not there" is an answer; without that nobody knows.
   */
  async findOrder(c: ZovoCreds, clientRequestId: string): Promise<{ r: ZovoResult; order: ZovoOrder | null; complete: boolean }> {
    let seen = 0, numbered = true;
    for (let page = 1; page <= 10; page++) {
      const r = await call(c, "GET", `/gpt-direct/orders?page=${page}&page_size=100`);
      if (!r.ok) return { r, order: null, complete: false };
      const d = obj(r.data);
      const list = rows(d.list);
      const hit = list.find((x) => str(x.client_request_id) === clientRequestId);
      const order = hit ? readOrder(hit) : null;
      if (order) return { r: { ok: true }, order, complete: true };
      numbered &&= list.every((x) => str(x.client_request_id) !== "");
      seen += list.length;
      const total = num(d.total);
      if (list.length === 0 || (total != null && seen >= total)) return { r: { ok: true }, order: null, complete: !hit && numbered && (total != null ? seen >= total : list.length === 0) };
    }
    return { r: { ok: true }, order: null, complete: false };
  },
  /** Asks ZovoCard to switch the account's automatic renewal off (it already tries once by itself). The plan that was paid stays. */
  async cancelRenewal(c: ZovoCreds, id: string) {
    const r = await call(c, "POST", `/gpt-direct/orders/${encodeURIComponent(id)}/cancel-renewal`, { body: {} });
    const d = obj(r.data);
    return { r: { ...r, data: undefined } as ZovoResult, renewalStatus: r.ok ? str(d.renewal_status ?? obj(d.order).renewal_status).toLowerCase().slice(0, 40) : "" };
  },
};
