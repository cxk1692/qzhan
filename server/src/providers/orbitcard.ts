// Card provider abstraction — swappable widgets, never hardcoded.
// Each provider implements CardProvider. v2 looks up the provider by the
// apiInstances.type field, so switching providers = changing the binding,
// not the code.

import { gptPlatformFetch } from "../core/upstream_hosts"; // a hosted shop's calls leave through the 中转 (2026-11-09)

export interface CardProvider {
  readonly type: string;
  createCard(args: {
    apiKey: string; secret: string; baseUrl: string;
    productCode: string; amount: string; quantity?: number;
    idempotencyKey: string;
  }): Promise<{ ok: boolean; cardId?: number; orderNo?: string; last4?: string; error?: string }>;
  rechargeCard(args: {
    apiKey: string; secret: string; baseUrl: string;
    cardId: number; amount: string; idempotencyKey: string;
  }): Promise<{ ok: boolean; orderNo?: string; error?: string }>;
  cardDetail(args: {
    apiKey: string; secret: string; baseUrl: string;
    cardId: number; revealSensitive?: boolean;
  }): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }>;
}

export interface SubscriptionProvider {
  readonly type: string;
  createSubscription(args: {
    apiKey: string; secret: string; baseUrl: string;
    clientOrderNo: string; planType: string; paymentRegion?: string;
    cardId: number; sessionJson: Record<string, unknown>;
    idempotencyKey: string;
  }): Promise<{ ok: boolean; taskNo?: string; status?: string; error?: string }>;
  getSubscription(args: {
    apiKey: string; secret: string; baseUrl: string; taskNo: string;
  }): Promise<{ ok: boolean; status?: string; succeeded?: boolean | null; data?: Record<string, unknown>; error?: string }>;
}

// ---------------------------------------------------------------------------
// Orbitcard HMAC-SHA256 signing (shared by Open API V1 + Subscription API V1)
// ---------------------------------------------------------------------------

function sha256Hex(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  // Use SubtleCrypto sync via Node's crypto would be async; use a simple sync impl.
  // For server-side Bun/Node we can use the built-in crypto module.
  // This file runs in Bun — use Bun.hash? No, need hex. Use node:crypto.
  // (Imported dynamically to keep the interface clean.)
  throw new Error("use orbitcardSign instead");
}

export async function orbitcardSign(
  secret: string,
  apiKey: string,
  method: string,
  host: string,
  path: string,
  rawBody: string,
  idempotencyKey: string,
): Promise<{ timestamp: string; nonce: string; signature: string }> {
  const { createHmac, createHash, randomBytes } = await import("node:crypto");
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(18).toString("base64url");
  const bodyHash = createHash("sha256").update(rawBody, "utf8").digest("hex");
  const canonical = [
    "ORBITCARD-HMAC-SHA256-V1",
    apiKey,
    timestamp,
    nonce,
    method.toUpperCase(),
    host,
    path,
    "",
    bodyHash,
    idempotencyKey || "",
  ].join("\n");
  const signature = createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
  return { timestamp, nonce, signature };
}

/** Most calls: ORBITCARD_TIMEOUT_MS, default 30 s. */
export const ORBITCARD_DEFAULT_TIMEOUT_MS = 30_000;
/**
 * createSubscription only (2026-10-28, docs/plans/orbitcard): the platform
 * answers after up to ~40 s (30 s create + 10 s saving), its own web client
 * waits 80 s. We wait 90 s (ORBITCARD_SUBSCRIBE_TIMEOUT_MS overrides), so a
 * slow but accepted order is not mistaken for an unclear one.
 */
export const ORBITCARD_SUBSCRIBE_TIMEOUT_MS = 90_000;
export function subscribeTimeoutMs(): number {
  return Number(process.env.ORBITCARD_SUBSCRIBE_TIMEOUT_MS) || ORBITCARD_SUBSCRIBE_TIMEOUT_MS;
}

export type OrbitPostResult = {
  ok: boolean;
  data?: unknown;
  /** Short, safe text: never the upstream's raw response (it may echo credentials). */
  error?: string;
  httpStatus?: number;
  /** Business code from the envelope (0 = ok). */
  code?: number;
  /** request_error.submission_outcome on a 59018 ("rejected" / "unknown" / …). */
  submissionOutcome?: string;
  /** Upstream code inside request_error / data (e.g. 40027 = log in to ChatGPT again). */
  upstreamCode?: string;
  retryAfterSec?: number;
  /** The 中转 (a hosted shop's calls) said for certain nothing went out: nothing happened upstream, try again later. */
  notSent?: boolean;
};

export async function orbitcardPost(
  baseUrl: string,
  path: string,
  apiKey: string,
  secret: string,
  bodyObj: Record<string, unknown>,
  idempotencyKey = "",
  opts: { timeoutMs?: number } = {},
): Promise<OrbitPostResult> {
  const rawBody = JSON.stringify(bodyObj);
  const url = new URL(path, baseUrl.replace(/\/$/, ""));
  const { timestamp, nonce, signature } = await orbitcardSign(
    secret, apiKey, "POST", url.host, url.pathname, rawBody, idempotencyKey,
  );
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-API-Key": apiKey,
    "X-Timestamp": timestamp,
    "X-Nonce": nonce,
    "X-Signature": signature,
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const timeoutMs = opts.timeoutMs ?? (Number(process.env.ORBITCARD_TIMEOUT_MS) || ORBITCARD_DEFAULT_TIMEOUT_MS);
  try {
    // a timeout is reported as "network: …", i.e. an unclear outcome. Every OrbitCard call of a hosted shop (GPT 自动代充, and any
    // older path that finds its instance) leaves through the 中转, so OrbitCard never sees the server (2026-11-09).
    const via = gptPlatformFetch(url.toString());
    const resp = via
      ? await via(url.toString(), { method: "POST", headers, body: rawBody, signal: AbortSignal.timeout(timeoutMs), timeoutMs })
      : await fetch(url.toString(), { method: "POST", headers, body: rawBody, signal: AbortSignal.timeout(timeoutMs) });
    const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    const code = typeof body.code === "number" ? body.code : Number(body.code ?? NaN);
    const dataObj = (body.data && typeof body.data === "object" ? body.data : null) as Record<string, unknown> | null;
    const reqErr = (body.request_error ?? dataObj?.request_error ?? null) as Record<string, unknown> | null;
    const submissionOutcome = reqErr && typeof reqErr.submission_outcome === "string" ? reqErr.submission_outcome : undefined;
    const upCode = reqErr?.upstream_code ?? dataObj?.upstream_code;
    const upstreamCode = upCode != null && upCode !== "" ? String(upCode) : undefined;
    const ra = Number(resp.headers.get("retry-after") ?? reqErr?.retry_after_seconds ?? NaN);
    const retryAfterSec = Number.isFinite(ra) ? ra : undefined;
    const codeOut = Number.isFinite(code) ? code : undefined;
    if (!resp.ok) {
      // the upstream's message is not copied: it may contain credentials (subscription doc, 创建失败)
      const tail = codeOut != null && codeOut !== 0 ? ` code ${codeOut}${submissionOutcome ? ` ${submissionOutcome}` : ""}` : "";
      return { ok: false, error: `http ${resp.status}${tail}`, httpStatus: resp.status, code: codeOut, submissionOutcome, upstreamCode, retryAfterSec, data: body.data };
    }
    if (code !== 0) {
      return { ok: false, error: `api code ${codeOut ?? "?"}${submissionOutcome ? ` ${submissionOutcome}` : ""}`, httpStatus: resp.status, code: codeOut, submissionOutcome, upstreamCode, retryAfterSec, data: body.data };
    }
    return { ok: true, data: body.data, httpStatus: resp.status, code: 0 };
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    // the 中转 knows nothing reached the platform (the 总控台 refused or couldn't be reached): a clean "not now", never an unclear answer
    if ((e as { code?: string } | null)?.code === "RELAY_NOT_SENT") return { ok: false, error: `not_sent: ${(e instanceof Error ? e.message : "").slice(0, 120)}`, notSent: true };
    return { ok: false, error: `network: ${name === "TimeoutError" || name === "AbortError" ? "timeout" : (e instanceof Error ? e.message : String(e)).slice(0, 120)}` };
  }
}

/**
 * What an OrbitCard error means for us (docs 2026-10-28). Only "card" is the
 * card's fault; 59016, 59018 without "rejected", 5xx, timeouts are never a
 * reason to switch cards or open a new one.
 */
export type OrbitErrorKind =
  | "ok"
  | "auth" // 401 / 403: signature, timestamp, IP allowlist, nonce, missing scope → pause the whole line
  | "rate" // 429: wait Retry-After, same identity
  | "busy" // 59016: 5 orders already processing → queue, resubmit later with the same identity
  | "paused" // 59001 / 59013: OrbitCard stopped taking orders / no upstream key → pause the whole line
  | "rejected" // 59018 + submission_outcome=rejected: certainly not accepted, a new identity may be used
  | "session" // 59004 or upstream 40027: the customer logs in to ChatGPT again and pastes a new session
  | "card" // 59005: card unusable
  | "plan" // 59002
  | "fee" // 59015
  | "unauthorized" // 59007
  | "unknown" // 59018 (not rejected), HTTP 5xx / 502, network, timeout: the upstream may have acted
  | "refused"; // any other clear refusal (4xx, other business code)
export function classifyOrbit(r: OrbitPostResult): OrbitErrorKind {
  if (r.ok) return "ok";
  if (r.notSent) return "rate"; // nothing went out: wait and go again with the same identity
  const st = r.httpStatus ?? 0;
  if (st === 401 || st === 403) return "auth";
  if (st === 429) return "rate";
  if (r.upstreamCode === "40027") return "session";
  switch (r.code) {
    case 59016: return "busy";
    case 59001: case 59013: return "paused";
    case 59018: return r.submissionOutcome === "rejected" ? "rejected" : "unknown";
    case 59004: return "session";
    case 59005: return "card";
    case 59002: return "plan";
    case 59015: return "fee";
    case 59007: return "unauthorized";
  }
  if (!st || st >= 500) return "unknown";
  return "refused";
}

const numOf = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") { const n = Number(v); return Number.isFinite(n) ? n : null; }
  return null;
};
/** Decimal string / number of dollars → integer micro-dollars. */
export function toMicros(v: unknown): number | null {
  const n = numOf(v);
  return n == null ? null : Math.round(n * 1_000_000);
}
export const microsToUsd = (m: number) => (m / 1_000_000).toFixed(2);

/** getSubscriptionPaymentRegions → codes in the upstream's order (docs: data.payment_regions:[{code, default}], no prices). */
export function parsePaymentRegions(data: unknown): { code: string; isDefault: boolean }[] {
  const d = (data ?? {}) as Record<string, unknown>;
  const list = Array.isArray(d.payment_regions) ? (d.payment_regions as Record<string, unknown>[]) : [];
  return list
    .map((r) => ({ code: String(r.code ?? "").trim().toUpperCase(), isDefault: r.default === true }))
    .filter((r) => /^[A-Z]{2}$/.test(r.code));
}

/** One card from getCardList; field names are not all in the docs (第 0 步 confirms them), so several spellings are read. */
export type OrbitCard = { cardId: number; status: string; balance: number | null; last4: string; expiresOn: string };
export function parseCardList(data: unknown): OrbitCard[] {
  const d = (data ?? {}) as Record<string, unknown>;
  const items = (Array.isArray(d.list) ? d.list : Array.isArray(d.items) ? d.items : []) as Record<string, unknown>[];
  const out: OrbitCard[] = [];
  for (const it of items) {
    const id = numOf(it.card_id ?? it.id ?? it.cardId);
    if (id == null) continue;
    const masked = String(it.last4 ?? it.card_last4 ?? it.masked_card_number ?? it.card_no_masked ?? it.card_number_masked ?? it.masked_pan ?? it.card_no ?? it.card_number ?? "");
    out.push({
      cardId: Math.floor(id),
      status: String(it.status ?? it.card_status ?? "").toUpperCase(),
      balance: numOf(it.available_amount ?? it.balance ?? it.available_balance ?? it.card_balance), // 2026-10-29: getCardList really sends available_amount
      last4: masked.replace(/\D/g, "").slice(-4),
      expiresOn: String(it.expire ?? it.expiry ?? it.expire_date ?? it.expired_at ?? it.valid_thru ?? ""),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Orbitcard Open API V1 (card issuing) — implements CardProvider
// ---------------------------------------------------------------------------

type Creds = { apiKey: string; secret: string; baseUrl: string };
const post = (c: Creds, path: string, body: Record<string, unknown>, idem = "", opts: { timeoutMs?: number } = {}) =>
  orbitcardPost(c.baseUrl, path, c.apiKey, c.secret, body, idem, opts);

export const orbitcardCardProvider: CardProvider = {
  type: "orbitcard",

  async createCard(args) {
    const r = await post(args, "/api/open/v1/createCard", { product_code: args.productCode, amount: args.amount, quantity: args.quantity ?? 1 }, args.idempotencyKey);
    if (!r.ok) return { ok: false, error: r.error };
    const d = (r.data ?? {}) as Record<string, unknown>;
    // Single-card response has card_id directly; batch has items[]
    const cardId = typeof d.card_id === "number" ? d.card_id : (d.items as Array<Record<string, unknown>>)?.[0]?.card_id as number | undefined;
    return { ok: true, cardId, orderNo: String(d.order_no ?? ""), error: undefined };
  },

  async rechargeCard(args) {
    const r = await post(args, "/api/open/v1/rechargeCard", { card_id: args.cardId, amount: args.amount }, args.idempotencyKey);
    if (!r.ok) return { ok: false, error: r.error };
    const d = (r.data ?? {}) as Record<string, unknown>;
    return { ok: true, orderNo: String(d.order_no ?? "") };
  },

  async cardDetail(args) {
    const r = await post(args, "/api/open/v1/cardDetail", { card_id: args.cardId, reveal_sensitive: args.revealSensitive ?? false });
    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true, data: r.data as Record<string, unknown> };
  },
};

// ---------------------------------------------------------------------------
// GPT 自动代充 calls (2026-10-28). Each returns the raw post result plus the
// fields we book; money amounts come from the upstream's answer, never our sums.
// GPT cards never read the full card number (no reveal_sensitive, no cards:sensitive).
// ---------------------------------------------------------------------------
export const orbit = {
  async accountBalance(c: Creds) {
    const r = await post(c, "/api/open/v1/getAccountBalance", {});
    const d = (r.data ?? {}) as Record<string, unknown>;
    return { r, availableMicros: r.ok ? toMicros(d.available_balance) : null, totalMicros: r.ok ? toMicros(d.total_balance) : null, frozenMicros: r.ok ? toMicros(d.frozen_balance) : null };
  },
  async productCodes(c: Creds) {
    const r = await post(c, "/api/open/v1/getProductCode", {});
    const list = r.ok ? ((((r.data ?? {}) as Record<string, unknown>).list ?? []) as Record<string, unknown>[]) : [];
    return {
      r,
      products: list.map((p) => ({
        productCode: String(p.product_code ?? ""),
        minInitialMicros: toMicros(p.min_initial_amount) ?? 0,
        minRetainedMicros: toMicros(p.min_retained_balance) ?? 0,
        remaining: p.remaining_open_card_num == null ? null : Number(p.remaining_open_card_num),
        bin: String(p.bin ?? ""),
        network: String(p.network ?? ""),
        area: String(p.issuing_area ?? ""),
      })),
    };
  },
  async cardList(c: Creds) {
    const cards: OrbitCard[] = [];
    let last: OrbitPostResult = { ok: true };
    for (let page = 1; page <= 10; page++) {
      last = await post(c, "/api/open/v1/getCardList", { page, page_size: 100 });
      if (!last.ok) return { r: last, cards };
      const got = parseCardList(last.data);
      cards.push(...got);
      const total = Number(((last.data ?? {}) as Record<string, unknown>).total ?? 0);
      if (got.length < 100 || cards.length >= total) break;
    }
    return { r: last, cards };
  },
  async subscriptionPlans(c: Creds) {
    const r = await post(c, "/api/open/v1/getSubscriptionPlans", {});
    const d = (r.data ?? {}) as Record<string, unknown>;
    const plans = (Array.isArray(d.plans) ? d.plans : []) as Record<string, unknown>[];
    return { r, enabled: r.ok ? d.enabled === true : null, plans: plans.map((p) => ({ type: String(p.type ?? ""), name: String(p.name ?? ""), serviceFee: String(p.service_fee ?? "") })) };
  },
  async paymentRegions(c: Creds, planType: string) {
    const r = await post(c, "/api/open/v1/getSubscriptionPaymentRegions", { plan_type: planType });
    return { r, regions: r.ok ? parsePaymentRegions(r.data) : [] };
  },
  async createCard(c: Creds, productCode: string, amount: string, idem: string) {
    const r = await post(c, "/api/open/v1/createCard", { product_code: productCode, amount, quantity: 1 }, idem);
    const d = (r.data ?? {}) as Record<string, unknown>;
    const item = (Array.isArray(d.items) ? (d.items as Record<string, unknown>[])[0] : d) ?? {};
    const cardId = Number(item.card_id ?? NaN);
    return {
      r, cardId: Number.isFinite(cardId) && cardId > 0 ? cardId : null, orderNo: String(item.order_no ?? d.order_no ?? ""),
      feeMicros: toMicros(item.fee_amount ?? d.fee_amount) ?? 0,
      totalDebitMicros: toMicros(item.total_debit_amount ?? d.total_debit_amount ?? item.debit_amount ?? d.debit_amount),
      status: String(item.status ?? d.status ?? ""),
    };
  },
  async rechargeCard(c: Creds, cardId: number, amount: string, idem: string) {
    const r = await post(c, "/api/open/v1/rechargeCard", { card_id: cardId, amount }, idem);
    const d = (r.data ?? {}) as Record<string, unknown>;
    return { r, orderNo: String(d.order_no ?? ""), feeMicros: toMicros(d.fee_amount) ?? 0, totalDebitMicros: toMicros(d.total_debit_amount), status: String(d.status ?? "") };
  },
  async freezeCard(c: Creds, cardId: number, status: "ACTIVE" | "CANCELLED", idem: string) {
    return { r: await post(c, "/api/open/v1/freezeCard", { card_id: cardId, status }, idem) };
  },
  async deleteCard(c: Creds, cardId: number, idem: string) {
    const r = await post(c, "/api/open/v1/deleteCard", { card_id: cardId }, idem);
    const d = (r.data ?? {}) as Record<string, unknown>;
    const item = (Array.isArray(d.items) ? (d.items as Record<string, unknown>[])[0] : d) ?? {};
    return { r, refundedMicros: toMicros(item.refunded_amount) ?? 0, status: String(item.status ?? "") };
  },
  /** cardTransaction for one card in a time window (RFC 3339). */
  async cardTransactions(c: Creds, cardId: number, startIso: string, endIso: string, type?: string) {
    const r = await post(c, "/api/open/v1/cardTransaction", { card_id: cardId, page: 1, page_size: 100, start_time: startIso, end_time: endIso, ...(type ? { transaction_type: type } : {}) });
    const list = r.ok ? (((((r.data ?? {}) as Record<string, unknown>).list ?? []) as Record<string, unknown>[])) : [];
    return {
      r,
      items: list.map((t) => ({
        id: String(t.transaction_id ?? t.id ?? ""),
        type: String(t.transaction_type ?? t.type ?? ""),
        status: String(t.status ?? t.transaction_status ?? ""),
        authMicros: toMicros(t.auth_amount ?? t.authorization_amount ?? t.amount),
        settleMicros: toMicros(t.settle_amount ?? t.settlement_amount ?? t.clearing_amount),
        settleCurrency: String(t.settle_currency ?? t.settlement_currency ?? t.currency ?? ""),
        merchant: String(t.merchant ?? t.merchant_name ?? ""),
      })),
    };
  },
  async cardFlow(c: Creds, cardId: number, type: "recharge" | "refund") {
    const r = await post(c, "/api/open/v1/getCardFlow", { card_id: cardId, type, page: 1, page_size: 100 });
    const list = r.ok ? (((((r.data ?? {}) as Record<string, unknown>).list ?? []) as Record<string, unknown>[])) : [];
    return { r, items: list.map((x) => ({ orderNo: String(x.order_no ?? ""), amountMicros: toMicros(x.amount) ?? 0, feeMicros: toMicros(x.fee_amount ?? x.fee) ?? 0, status: String(x.status ?? "") })) };
  },
  /** createSubscription: one POST, long timeout, max service fee 0.15. */
  async createSubscription(c: Creds, a: { clientOrderNo: string; planType: string; paymentRegion?: string; cardId: number; sessionJson: Record<string, unknown>; idem: string }) {
    const r = await post(c, "/api/open/v1/createSubscription", {
      client_order_no: a.clientOrderNo,
      plan_type: a.planType,
      ...(a.paymentRegion ? { payment_region: a.paymentRegion } : {}),
      card_id: a.cardId,
      session_json: a.sessionJson,
      authorized: true,
      max_service_fee: "0.15",
    }, a.idem, { timeoutMs: subscribeTimeoutMs() });
    const d = (r.data ?? {}) as Record<string, unknown>;
    return { r, kind: classifyOrbit(r), taskNo: String(d.task_no ?? ""), status: String(d.upstream_status ?? d.status ?? "") };
  },
  /**
   * getSubscription: the answer's `session` (the customer's newest full
   * session) is dropped here and never returned; the captcha link is handed
   * back only for the caller to use in memory (never stored or logged).
   */
  async getSubscription(c: Creds, ref: string | { taskNo?: string; clientOrderNo?: string }) {
    // one of task_no / client_order_no (docs: three-way choice, only one may be sent)
    const q = typeof ref === "string" ? { task_no: ref } : ref.taskNo ? { task_no: ref.taskNo } : { client_order_no: ref.clientOrderNo ?? "" };
    const r = await post(c, "/api/open/v1/getSubscription", q);
    const raw = (r.data ?? {}) as Record<string, unknown>;
    const { session: _dropped, captcha: cap, ...d } = raw;
    void _dropped;
    const capObj = (cap && typeof cap === "object" ? cap : null) as Record<string, unknown> | null;
    const succeeded = d.subscription_succeeded === true ? true : d.subscription_succeeded === false ? false : null;
    const payment = (d.payment && typeof d.payment === "object" ? d.payment : null) as Record<string, unknown> | null;
    const cancelled = d.subscriptionCancelled === true ? "true" : d.subscriptionCancelled === false ? "false" : "null";
    return {
      // the raw answer is not handed on: it carries the session (and the captcha link)
      r: { ...r, data: undefined } as OrbitPostResult,
      kind: classifyOrbit(r),
      status: String(d.status ?? ""),
      taskNo: String(d.task_no ?? d.orderId ?? ""),
      succeeded,
      stage: String(d.stage ?? ""),
      captcha: capObj ? { id: String(capObj.id ?? ""), status: String(capObj.status ?? ""), url: typeof capObj.url === "string" ? capObj.url : null, expiresAt: String(capObj.expires_at ?? "") } : null,
      paymentRegion: String(d.paymentRegion ?? d.payment_region ?? ""),
      paymentAmountMicros: payment ? toMicros(payment.amount) : null,
      paymentCurrency: payment ? String(payment.currency ?? "") : "",
      subscriptionCancelled: cancelled as "true" | "false" | "null",
      feeStatus: String(d.fee_status ?? ""),
      serviceFeeMicros: toMicros(d.service_fee) ?? 0,
      // 2026-10-30: what OrbitCard says went wrong (already redacted upstream) and the account it was for
      failureCode: String(d.failureCode ?? d.failure_code ?? "").slice(0, 80),
      failureMessage: String(d.failureMessage ?? d.failure_message ?? d.upstream_message ?? "").replace(/eyJ[A-Za-z0-9_.-]{20,}/g, "[token]").slice(0, 300),
      targetEmail: String(d.targetEmail ?? d.target_email ?? ""),
    };
  },
};

// ---------------------------------------------------------------------------
// Orbitcard Subscription API V1 (GPT subscriptions) — implements SubscriptionProvider
// (the old GPT 代充 table still uses this; new orders go through modules/gpt_auto.ts)
// ---------------------------------------------------------------------------

export const orbitcardSubscriptionProvider: SubscriptionProvider = {
  type: "orbitcard",

  async createSubscription(args) {
    const x = await orbit.createSubscription(args, { clientOrderNo: args.clientOrderNo, planType: args.planType, paymentRegion: args.paymentRegion, cardId: args.cardId, sessionJson: args.sessionJson, idem: args.idempotencyKey });
    if (!x.r.ok) return { ok: false, error: x.r.error };
    return { ok: true, taskNo: x.taskNo, status: x.status };
  },

  async getSubscription(args) {
    const x = await orbit.getSubscription(args, args.taskNo);
    if (!x.r.ok) return { ok: false, error: x.r.error };
    // no session and no captcha link in what is handed on
    return { ok: true, status: x.status, succeeded: x.succeeded, data: { status: x.status, stage: x.stage, subscription_succeeded: x.succeeded } };
  },
};

// Provider registry — add new providers here; v2 resolves by type string.
export const cardProviders: Record<string, CardProvider> = {
  orbitcard: orbitcardCardProvider,
};
export const subscriptionProviders: Record<string, SubscriptionProvider> = {
  orbitcard: orbitcardSubscriptionProvider,
};
