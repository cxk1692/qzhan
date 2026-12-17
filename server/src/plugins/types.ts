// payment, fulfilment, supply and the card platforms are optional,
// swappable attachments. An adapter is code (one per upstream vendor); an
// instance is a row in api_instances (keys, switches) whose `type` names the
// adapter. Changing upstream = create an instance of another type and point
// the binding at it. No order code changes.

export interface InstanceInfo {
  key: string;
  type: string;
  name: string;
  mode: string; // "live" | "mock"
  baseUrl: string;
  apiKey: string;
  secret: string;
  config: Record<string, unknown>;
  /** Set when this instance's address isn't passed (core/upstream_hosts.ts): the adapter calls nobody, and baseUrl is empty. */
  blocked?: string;
  /** The 总控台's 禁售 word list for this shop (its signed state), for an adapter that checks a supplier's goods before buying (supplier_dialects.ts). */
  bannedWords?: string[];
  /** Persist config changes made by the adapter (e.g. a newly opened card added to its pool). */
  saveConfig: (patch: Record<string, unknown>) => Promise<void>;
}

// ---------------------------------------------------------------- fulfilment

/**
 * success  — done; the order may be delivered
 * pending  — accepted upstream; ask again later with query()
 * failed   — certainly NOT done (nothing was charged); may be retried
 * unknown  — may have been done (timeout, network, 5xx): never resent automatically
 * manual   — a person has to act (e.g. a captcha, or an adapter that only queues work)
 */
export type StepResult =
  | { outcome: "success"; externalId?: string; credential?: string; note?: string; data?: Record<string, unknown> }
  | { outcome: "pending"; externalId: string; note?: string; data?: Record<string, unknown> }
  | { outcome: "failed"; error: string; data?: Record<string, unknown> }
  | { outcome: "unknown"; error: string; externalId?: string; data?: Record<string, unknown> }
  | { outcome: "manual"; reason: string; customerAction?: "captcha" | "session"; data?: Record<string, unknown> }
  /** waiting in line (2026-10-28 GPT 自动代充: merchant balance, 5 in flight, paused); run again later, nothing was sent */
  | { outcome: "queued"; reason: string; data?: Record<string, unknown> };

export interface FulfillmentInput {
  instance: InstanceInfo;
  action: string;
  orderId: string;
  /** Stable per step: the same key on every retry, so the upstream can de-duplicate. */
  idempotencyKey: string;
  specName: string;
  /** The spec's upstream product code (e.g. "gpt-plus"), configured on the spec. */
  upstreamCode: string;
  amountYuan: number;
  /** Customer fields incl. decrypted secret ones (e.g. a ChatGPT session). Never log. */
  fields: Record<string, string>;
  /** Step parameters from the flow (automation_steps.field_mapping_json). */
  params: Record<string, unknown>;
  /** Audit trail for the adapter's own sub-steps (no secrets). */
  log: (event: string, detail: Record<string, unknown>) => Promise<void>;
}

export interface FulfillmentAction {
  key: string;
  label: string;
  description: string;
  /** Fields the customer must provide for this action. */
  requiredFields?: { key: string; label: string; secret?: boolean; placeholder?: string; multiline?: boolean }[];
}

export interface FulfillmentAdapter {
  type: string;
  label: string;
  actions: FulfillmentAction[];
  execute(input: FulfillmentInput): Promise<StepResult>;
  /** Ask about a "pending" (or "unknown") step. Must not create anything. */
  query?(input: FulfillmentInput & { externalId: string }): Promise<StepResult>;
}

// ---------------------------------------------------------------- card platform (卡台, own board)

export type CardIssueResult =
  | { outcome: "success"; providerCardId: string; cardNumber: string; last4: string; expiry?: string }
  | { outcome: "failed"; error: string }
  | { outcome: "unknown"; error: string };

export type CardTopUpResult =
  | { outcome: "success"; orderNo?: string }
  | { outcome: "failed"; error: string }
  | { outcome: "unknown"; error: string };

export interface CardAdapter {
  type: string;
  label: string;
  issueCard(input: { instance: InstanceInfo; applicationId: string; amountUsd: number; idempotencyKey: string }): Promise<CardIssueResult>;
  topUp(input: { instance: InstanceInfo; providerCardId: string; amountUsd: number; idempotencyKey: string }): Promise<CardTopUpResult>;
}

// ---------------------------------------------------------------- supply (货源 / 补货)

export type SupplyBuyResult =
  | { outcome: "success"; keys: string[] }
  | { outcome: "failed"; error: string }
  | { outcome: "unknown"; error: string };

/** One of the supplier's goods, as the owner picks it (货源平台 › 用在哪些商品, 2026-11-10). price: the supplier's own number and currency. */
export type SupplyProduct = { id: string; name: string; price: number | null; currency: string; stock: number | null; /** false: the supplier can't deliver it by itself (e.g. it needs an email activation) */ auto: boolean; /** the supplier's own description: only screened against the 禁售清单 (supplier_dialects.ts), never shown */ about?: string };

export interface SupplyAdapter {
  type: string;
  label: string;
  /** instance null = no admin instance yet: the adapter uses its legacy env credentials. */
  buy(input: { instance: InstanceInfo | null; productId: string; quantity: number; idempotencyKey: string }): Promise<SupplyBuyResult>;
  stock?(input: { instance: InstanceInfo | null; productId: string }): Promise<number | null>;
  /** The supplier's goods (reads only; never buys). Throws when it can't be reached or refuses the key. */
  list?(input: { instance: InstanceInfo | null }): Promise<SupplyProduct[]>;
}

// ---------------------------------------------------------------- helpers

/**
 * Network errors, timeouts and 5xx: the upstream may have acted. 2026-10-28
 * (OrbitCard docs): a 59018 "request failed" is unclear too unless it says
 * submission_outcome=rejected — it used to count as a clear refusal.
 */
export function isUncertainError(error: string | undefined | null): boolean {
  if (!error) return true;
  if (/^(network:|exception:|timeout|http 5\d\d)/i.test(error)) return true;
  return /(^api code |code )59018(?! rejected)/.test(error);
}

// ---------------------------------------------------------------- payment gateway (支付渠道)

/** A redirect gateway: we build a pay URL, the gateway calls us back (signed). */
export type PaymentNotify =
  | { ok: true; paid: boolean; status: string; orderId: string; amount: string; tradeNo: string }
  | { ok: false; reason: string; orderId?: string };

/** The gateway's answer about one order: paid or not (ok), or no usable answer (network, unsigned …). */
export type PaymentQuery =
  | { ok: true; paid: boolean; status: string; amount: string; tradeNo: string }
  | { ok: false; reason: string };

export interface PaymentAdapter {
  type: string;
  label: string;
  /** orders.payment_method values this gateway handles (e.g. "xunhu_wechat"). */
  methodKeys: string[];
  /** Fee rate when the instance doesn't set config.fee_rate (customer pays the fee). */
  defaultFeeRate: number;
  /** Credentials present (instance first, then the legacy env variables). */
  configured(inst: InstanceInfo | null): boolean;
  create(input: {
    inst: InstanceInfo | null; orderId: string; subject: string; payable: string; variant: string;
    notifyUrl: string; returnUrl: string;
    /** the shop's name, for a gateway that shows one on its cashier page */
    siteName?: string;
    /** minutes the gateway may still take the payment (shorter than our own unpaid-order cancel), for a gateway that can close a trade */
    timeoutMin?: number;
    /** the gateway's own ids for pages opened before for this order (newest last), for a gateway whose pages we must find again (Stripe) */
    refs?: string[];
  }): Promise<{ ok: true; payUrl: string; /** the gateway's id for this page, kept with the order (core/gateway_refs.ts) */ ref?: string } | { ok: false; reason: string }>;
  /** Verify the signature and read the callback. Must not touch the database. */
  parseNotify(inst: InstanceInfo | null, params: Record<string, string>): PaymentNotify;
  /** L3 熔断恢复对账: ask the gateway about one order (read-only; never confirms anything). Optional. */
  query?(inst: InstanceInfo | null, orderId: string, refs?: string[]): Promise<PaymentQuery>;
  /** the callback is a signed raw body (Stripe): handed over as params.__raw and params.__sig (its signature header) */
  rawBody?: boolean;
  /** What the gateway expects as the body when we accepted / refused the callback. */
  ackOk: string;
  ackFail: string;
}
