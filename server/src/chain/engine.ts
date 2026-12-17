// USDT 聚合收款 · 核验引擎 (phase5-usdt.md; 清单第 1、2、6 节).
//
// The payment row (core/payments.ts, 地基 B) IS the payment intent: this file
// adds the USDT facts to it (locked rate, base amount, chain, address, the
// amount the customer must send, what arrived) and reserves the exact amount
// in usdt_slots so that (chain, address, amount) belongs to one payment while
// it is open (+ grace). One payment can hold several slots: another network,
// a reopen after the lock ran out, the top-up after an underpayment.
//
// Money in:   scan → chain_deposits (seen) → finalized + verified (queued) →
//             matched to a slot → confirmPayment through the kind's confirmer.
// Fail closed: a node error, a timeout, a missing block time, two sources that
//             disagree → nothing is confirmed, it is retried (or held).
// Re-check:   10 minutes after a confirmation the transaction is looked up
//             again; gone → delivery frozen (payment_check hold) + Telegram.
// Breaker:    3 anomalies (sources disagree, a confirmed deposit vanished) in
//             24 h → read-only (scans and records, never confirms) until the
//             owner resets it.
//
// Owner (收钱方): 'platform' or 'agent:<id>' = payments.collector. Every address
// belongs to one owner; a deposit gets the owner of the address it went to, and
// a slot only takes an address of its payment's owner. The agent self-collect
// line (L5) plugs agent addresses in through requestAddressChange with
// owner 'agent:<id>' and opens intents exactly like the platform (see the
// interface notes at the end of docs/refactor/phase5-usdt.md).
import { createHash, createHmac, randomBytes } from "node:crypto";
import type { Ctx } from "../space-sdk";
import { auditRow, now, sq, tx, upsertTodo } from "../core/db";
import { settingValue } from "../core/settings_registry";
import { confirmPayment, ensurePayment as coreEnsurePayment, paymentById as corePaymentById, paymentItems, type PaymentRow as CorePaymentRow } from "../core/payments";
import type { SubOrderKind, SubOrderRef } from "../core/events";
import { emit as emitAlert } from "../core/alerts";
import { addHold } from "../core/holds";
import { stateGet, stateSet } from "../core/job_state";
import { pendingChanges, registerDelayedApplier, requestDelayedChange, type OwnerRef } from "../core/delayed_change";
import { CHAIN_KEYS, EVM_ADDRESS_RE, TXID_RE, USDT_CHAINS, isChainKey, type ChainKey } from "./constants";
import { atomicToMicro, ceilToCent, fmtUsdt, microToAtomic, parseUsdt, yuanToMicro } from "./amounts";
import { RpcError, finalizedHeight, getTransfer, listIncoming, type Transfer } from "./index";

// ---- the payment row with its USDT columns (migration 0260) ------------------------------------

export type PaymentRow = CorePaymentRow & {
  usdt_rate: string; usdt_base_micro: number; usdt_chain: string; usdt_address: string; usdt_due_micro: number;
  usdt_target_micro: number; usdt_received_micro: number; usdt_state: string; usdt_grace_until: number | null;
  usdt_hint_txid: string; usdt_hints: number;
};
const paymentById = (ctx: Ctx, id: string) => corePaymentById(ctx, id) as PaymentRow | null;
const ensurePayment = (ctx: Ctx, ref: SubOrderRef) => coreEnsurePayment(ctx, ref) as PaymentRow | null;

// ---- settings ----------------------------------------------------------------------------------

export const engineOn = (ctx: Ctx) => settingValue(ctx, "usdt_engine_enabled") === "1";
export const shadowOn = (ctx: Ctx) => settingValue(ctx, "usdt_engine_shadow") === "1";
const num = (ctx: Ctx, key: string, d: number) => {
  const v = Number(settingValue(ctx, key));
  return Number.isFinite(v) ? v : d;
};
export type EngineCfg = {
  lockMs: number; graceMs: number; tailStepMicro: number; tailMaxMicro: number;
  underTolMicro: number; refundMinMicro: number; overAcceptPct: number; dualMinCny: number; rateGuardPct: number;
};
export function engineCfg(ctx: Ctx): EngineCfg {
  const step = Math.max(10_000, Math.round(num(ctx, "usdt_tail_step", 0.01) * 1e6 / 10_000) * 10_000);
  return {
    lockMs: Math.max(5, num(ctx, "usdt_lock_minutes", 30)) * 60_000,
    graceMs: Math.max(0, num(ctx, "usdt_grace_minutes", 120)) * 60_000,
    tailStepMicro: step,
    tailMaxMicro: Math.max(step, Math.round(num(ctx, "usdt_tail_max", 0.3) * 1e6)),
    underTolMicro: Math.max(0, Math.round(num(ctx, "usdt_underpay_tolerance", 0) * 1e6)),
    refundMinMicro: Math.max(0, Math.round(num(ctx, "usdt_overpay_refund_min", 1) * 1e6)),
    overAcceptPct: Math.max(0, num(ctx, "usdt_overpay_accept_pct", 20)),
    dualMinCny: Math.max(0, num(ctx, "usdt_dual_source_min_cny", 1000)),
    rateGuardPct: Math.max(0, num(ctx, "usdt_rate_guard_pct", 2)),
  };
}
/** The product rate (CNY per USDT) — only to value a deposit in CNY for the dual-source threshold. */
function globalRate(ctx: Ctx): number {
  const r = Number(settingValue(ctx, "global_usdt_rate"));
  return r > 0 ? r : 7;
}
/** How long a slot stays reserved after its grace ends (a slow-finality chain still finds it). */
const SLOT_KEEP_MS = 6 * 3600_000;
const RECHECK_MS = 10 * 60_000;
const MAX_SLOTS_PER_PAYMENT = 8;
const MAX_HINTS = 10;
/** an underpayment smaller than this share of the amount is not taken as this order's (dust) */
const UNDERPAY_MIN_SHARE = 0.1;

// ---- chains and address pools ------------------------------------------------------------------

export type ChainRow = {
  chain: ChainKey; enabled: boolean; sort: number; recommended: boolean; more: boolean;
  feeText: string; feeTextEn: string; etaText: string; etaTextEn: string; minConfirmations: number;
};
export function chainRows(ctx: Ctx): ChainRow[] {
  const rows = sq(ctx).query("SELECT * FROM usdt_chains ORDER BY sort, chain").all() as Record<string, unknown>[];
  return rows.filter((r) => isChainKey(r.chain)).map((r) => ({
    chain: r.chain as ChainKey, enabled: Number(r.enabled) === 1, sort: Number(r.sort), recommended: Number(r.recommended) === 1, more: Number(r.more) === 1,
    feeText: String(r.fee_text ?? ""), feeTextEn: String(r.fee_text_en ?? ""), etaText: String(r.eta_text ?? ""), etaTextEn: String(r.eta_text_en ?? ""),
    minConfirmations: Number(r.min_confirmations) || 0,
  }));
}
export function chainRow(ctx: Ctx, chain: ChainKey): ChainRow | null {
  return chainRows(ctx).find((c) => c.chain === chain) ?? null;
}
export type AddressRow = { id: number; owner: string; chain: ChainKey; address: string; status: string; sort: number; created_at: number; activated_at: number | null; retired_at: number | null; scan_until: number | null };
export function ownerAddresses(ctx: Ctx, owner: string, chain: ChainKey): string[] {
  return (sq(ctx).query("SELECT address FROM usdt_addresses WHERE owner = ? AND chain = ? AND status = 'active' ORDER BY sort, id").all(owner, chain) as { address: string }[]).map((r) => r.address);
}
export function addressRows(ctx: Ctx, owner?: string): AddressRow[] {
  return (owner
    ? sq(ctx).query("SELECT * FROM usdt_addresses WHERE owner = ? ORDER BY chain, status, sort, id").all(owner)
    : sq(ctx).query("SELECT * FROM usdt_addresses ORDER BY owner, chain, status, sort, id").all()) as AddressRow[];
}
/** The chains a customer of this owner can pay on now: switched on, with at least one address. */
export function chainsForOwner(ctx: Ctx, owner: string): ChainRow[] {
  return chainRows(ctx).filter((c) => c.enabled && ownerAddresses(ctx, owner, c.chain).length > 0);
}
/** With the engine off a customer is simply shown an address: the first active one of each chain switched on. */
export function payableAddresses(ctx: Ctx, owner: string): { chain: ChainKey; label: string; address: string }[] {
  return chainsForOwner(ctx, owner).map((c) => ({ chain: c.chain, label: USDT_CHAINS[c.chain].label, address: ownerAddresses(ctx, owner, c.chain)[0]! }));
}
/** address → owner for everything a scan must look at: active, plus retired ones for 30 days. */
function watched(ctx: Ctx, chain: ChainKey): Map<string, string> {
  const rows = sq(ctx).query("SELECT address, owner FROM usdt_addresses WHERE chain = ? AND (status = 'active' OR (status = 'retired' AND scan_until > ?))").all(chain, now()) as { address: string; owner: string }[];
  return new Map(rows.map((r) => [r.address.toLowerCase(), r.owner] as const));
}

// ---- confirmers (one per sub-order kind; actions.ts-side code registers them) --------------------

export type ConfirmSource = "usdt_engine" | "usdt_admin_match" | "usdt_release_underpaid";
export type ConfirmInfo = { paymentId: string; txid: string; receivedMicro: number; source: ConfirmSource; by: string };
export type ConfirmOutcome = { ok: boolean; reason: string; manual?: boolean };
type Confirmer = (ctx: Ctx, lead: SubOrderRef, info: ConfirmInfo) => Promise<ConfirmOutcome>;
const confirmers = new Map<SubOrderKind, Confirmer>();
/** How a kind takes an engine-confirmed USDT payment (orders: enterPaid; GPT: verified, waits for a person). */
export function registerUsdtConfirmer(kind: SubOrderKind, fn: Confirmer): void {
  confirmers.set(kind, fn);
}
type OwnerGuard = (ctx: Ctx, pay: PaymentRow) => Promise<{ ok: boolean; reason: string }>;
const ownerGuards: { prefix: string; fn: OwnerGuard }[] = [];
/** L5 (agent self-collect): before a payment of owner `agent:*` is confirmed (e.g. the balance must freeze again). */
export function registerOwnerGuard(prefix: string, fn: OwnerGuard): void {
  ownerGuards.push({ prefix, fn });
}
type Mailer = (ctx: Ctx, event: "usdt_underpaid" | "usdt_overpay_refunded" | "usdt_seen", lead: SubOrderRef, vars: Record<string, string>) => Promise<void>;
let mailer: Mailer | null = null;
/** modules/usdt.ts registers the customer mailer (emitEmail, black-gold layout, the order's language). */
export function setUsdtMailer(fn: Mailer): void {
  mailer = fn;
}
async function mail(ctx: Ctx, event: Parameters<Mailer>[1], lead: SubOrderRef, vars: Record<string, string>) {
  try { await mailer?.(ctx, event, lead, vars); } catch (e) { console.error("[usdt] mail failed:", e); }
}

// ---- the sub-orders behind a payment ----------------------------------------------------------

type SubRow = { id: string; status: string; voided?: number; created_at: number; usdt_amount?: string | null; usdt_rate?: string | null; payable_yuan?: number; due_yuan?: string; email?: string; payment_method?: string };
const TABLE_OF: Record<string, string> = { order: "orders", card_application: "card_applications", card_recharge: "card_recharges", gpt: "gpt_subscriptions", wholesaler_recharge: "wholesaler_usdt_recharges" };
/** A wholesaler recharge (migration 0262) is credited with what arrived: no underpaid state, no refund list. */
export const WHOLESALER_RECHARGE = "wholesaler_recharge" as SubOrderKind;
function subRow(ctx: Ctx, ref: SubOrderRef): SubRow | null {
  const t = TABLE_OF[ref.kind];
  return t ? (sq(ctx).query(`SELECT * FROM ${t} WHERE id = ?`).get(ref.id) as SubRow | null) : null;
}
/** The sub-order that stands for the payment (a cart's lead; never a bundle follower). */
export function leadOf(ctx: Ctx, pay: PaymentRow): SubOrderRef | null {
  const items = paymentItems(ctx, pay.id).filter((i) => i.role !== "follower");
  if (pay.cart_id) {
    const lead = (sq(ctx).query("SELECT lead_order_id FROM carts WHERE id = ?").get(pay.cart_id) as { lead_order_id: string } | null)?.lead_order_id;
    if (lead) return { kind: "order", id: lead };
  }
  const first = items[0];
  return first ? { kind: first.ref_kind, id: first.ref_id } : null;
}
const UNPAID = new Set(["已提交", "待支付"]);
function leadUnpaid(ctx: Ctx, lead: SubOrderRef): SubRow | null {
  const r = subRow(ctx, lead);
  if (!r || (r.voided ?? 0) === 1 || !UNPAID.has(r.status)) return null;
  return r;
}

/** Rate and base amount, locked on the payment the first time (later rate changes do not touch it). */
function lockBase(ctx: Ctx, pay: PaymentRow, lead: SubOrderRef): { rate: string; baseMicro: number } | null {
  const p = sq(ctx).query("SELECT usdt_rate, usdt_base_micro FROM payments WHERE id = ?").get(pay.id) as { usdt_rate: string; usdt_base_micro: number };
  if (p.usdt_base_micro > 0) return { rate: p.usdt_rate, baseMicro: p.usdt_base_micro };
  const row = subRow(ctx, lead);
  if (!row) return null;
  let yuan = lead.kind === "order" ? Number(row.payable_yuan) : Number(row.due_yuan);
  let usdt = row.usdt_amount ?? null;
  let rateStr = row.usdt_rate ?? "";
  if (pay.cart_id) {
    const cart = sq(ctx).query("SELECT payable_yuan, usdt_amount, usdt_rate FROM carts WHERE id = ?").get(pay.cart_id) as { payable_yuan: number; usdt_amount: string | null; usdt_rate: string | null } | null;
    if (cart) { yuan = Number(cart.payable_yuan); usdt = cart.usdt_amount; rateStr = cart.usdt_rate ?? rateStr; }
  }
  const rate = Number(rateStr) > 0 ? Number(rateStr) : globalRate(ctx);
  const fromRow = parseUsdt(usdt);
  const micro = fromRow > 0 ? fromRow : yuanToMicro(yuan, rate);
  if (!(micro > 0)) return null;
  const baseMicro = ceilToCent(micro);
  sq(ctx).query("UPDATE payments SET usdt_rate = ?, usdt_base_micro = ?, updated_at = ? WHERE id = ? AND usdt_base_micro = 0").run(String(rate), baseMicro, now(), pay.id);
  const again = sq(ctx).query("SELECT usdt_rate, usdt_base_micro FROM payments WHERE id = ?").get(pay.id) as { usdt_rate: string; usdt_base_micro: number };
  return { rate: again.usdt_rate, baseMicro: again.usdt_base_micro };
}

// ---- view token (status polling without the lookup password) ----------------------------------

function viewSecret(ctx: Ctx): string {
  let s = stateGet(ctx, "usdt_view_secret", "");
  if (!s) { stateSet(ctx, "usdt_view_secret", randomBytes(32).toString("hex")); s = stateGet(ctx, "usdt_view_secret", ""); }
  return s;
}
export function viewToken(ctx: Ctx, paymentId: string): string {
  return `${paymentId}.${createHmac("sha256", viewSecret(ctx)).update(paymentId).digest("base64url").slice(0, 32)}`;
}
export function paymentOfToken(ctx: Ctx, token: string): PaymentRow | null {
  const [id, mac] = String(token ?? "").split(".");
  if (!id || !mac) return null;
  const want = viewToken(ctx, id).split(".")[1]!;
  if (createHash("sha256").update(mac).digest("hex") !== createHash("sha256").update(want).digest("hex")) return null;
  return paymentById(ctx, id);
}

// ---- slots: reserve an exact amount ----------------------------------------------------------

export type SlotRow = { id: number; payment_id: string; kind: "main" | "topup"; owner: string; chain: ChainKey; address: string; due_micro: number; tail_micro: number; expires_at: number; grace_until: number; active: number; deposit_id: number | null; created_at: number };

function allocate(ctx: Ctx, pay: PaymentRow, kind: "main" | "topup", chain: ChainKey, baseMicro: number): SlotRow | null {
  const cfg = engineCfg(ctx);
  const owner = pay.collector || "platform";
  const addresses = ownerAddresses(ctx, owner, chain);
  const t = now();
  for (const address of addresses) {
    for (let tail = cfg.tailStepMicro; tail <= cfg.tailMaxMicro; tail += cfg.tailStepMicro) {
      const r = sq(ctx).query(`INSERT OR IGNORE INTO usdt_slots (payment_id, kind, owner, chain, address, due_micro, tail_micro, expires_at, grace_until, active, deposit_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?)`).run(pay.id, kind, owner, chain, address, baseMicro + tail, tail, t + cfg.lockMs, t + cfg.lockMs + cfg.graceMs, t);
      if (r.changes === 1) return sq(ctx).query("SELECT * FROM usdt_slots WHERE id = last_insert_rowid()").get() as SlotRow;
    }
  }
  return null;
}
export function slotsOf(ctx: Ctx, paymentId: string): SlotRow[] {
  return sq(ctx).query("SELECT * FROM usdt_slots WHERE payment_id = ? ORDER BY id").all(paymentId) as SlotRow[];
}

export type OpenResult = { ok: true; token: string; status: IntentStatus } | { ok: false; reason: string };

/**
 * Open (or reopen) the USDT intent of a sub-order on a chain: lock the rate and
 * base amount, reserve base + the first free tail on one of the owner's
 * addresses, and return the exact amount to show. Reopening the same chain
 * while its lock runs returns the same slot.
 */
export function openIntent(ctx: Ctx, ref: SubOrderRef, chain: ChainKey): OpenResult {
  if (!engineOn(ctx)) return { ok: false, reason: "usdt_engine_off: USDT 自动收款还没打开" };
  const def = chainRow(ctx, chain);
  if (!def || !def.enabled) return { ok: false, reason: "chain_off: 这个网络暂时不能用，请换一个" };
  const pay0 = ensurePayment(ctx, ref);
  if (!pay0) return { ok: false, reason: "order_not_found" };
  const lead = leadOf(ctx, pay0) ?? ref;
  if (pay0.status === "paid") return { ok: true, token: viewToken(ctx, pay0.id), status: intentStatus(ctx, pay0.id) };
  if (pay0.status !== "pending") return { ok: false, reason: "payment_closed: 这笔订单已经取消或过期，请重新下单" };
  if (!leadUnpaid(ctx, lead)) return { ok: false, reason: "not_payable: 这笔订单现在不能付款" };
  if (pay0.usdt_state === "underpaid") return { ok: true, token: viewToken(ctx, pay0.id), status: intentStatus(ctx, pay0.id) };
  const owner = pay0.collector || "platform";
  if (ownerAddresses(ctx, owner, chain).length === 0) return { ok: false, reason: "chain_off: 这个网络暂时不能用，请换一个" };
  const out = tx(ctx, (): OpenResult => {
    const base = lockBase(ctx, pay0, lead);
    if (!base) return { ok: false, reason: "amount_unknown: 这笔订单的金额不对，请联系客服" };
    const db = sq(ctx);
    let slot = db.query("SELECT * FROM usdt_slots WHERE payment_id = ? AND kind = 'main' AND chain = ? AND active = 1 AND deposit_id IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1").get(pay0.id, chain, now()) as SlotRow | null;
    if (!slot) {
      const live = (db.query("SELECT COUNT(*) AS n FROM usdt_slots WHERE payment_id = ? AND active = 1").get(pay0.id) as { n: number }).n;
      if (live >= MAX_SLOTS_PER_PAYMENT) return { ok: false, reason: "too_many_switches: 切换网络次数太多，请稍后再试或联系客服" };
      slot = allocate(ctx, pay0, "main", chain, base.baseMicro);
      if (!slot) return { ok: false, reason: "busy: 这个网络现在付款的人太多，请换一个网络或稍后再试" };
      auditRow(ctx, "customer", "usdt.intent_opened", pay0.id, { chain, address: slot.address, due: fmtUsdt(slot.due_micro), rate: base.rate, slot: slot.id }, { operatorType: "customer" });
    }
    db.query("UPDATE payments SET usdt_chain = ?, usdt_address = ?, usdt_due_micro = ?, usdt_grace_until = ?, usdt_state = CASE WHEN usdt_state = '' THEN 'awaiting' ELSE usdt_state END, updated_at = ? WHERE id = ?")
      .run(chain, slot.address, slot.due_micro, slot.grace_until, now(), pay0.id);
    return { ok: true, token: viewToken(ctx, pay0.id), status: intentStatus(ctx, pay0.id) };
  });
  return out;
}

/** After an underpayment: reserve the difference (rounded up to a cent) + a tail, on the same network. */
export function requestTopup(ctx: Ctx, paymentId: string): OpenResult {
  if (!engineOn(ctx)) return { ok: false, reason: "usdt_engine_off: USDT 自动收款还没打开" };
  const pay = paymentById(ctx, paymentId);
  if (!pay) return { ok: false, reason: "order_not_found" };
  if (pay.usdt_state !== "underpaid" || pay.status !== "pending") return { ok: false, reason: "not_underpaid: 这笔订单不需要补差" };
  const remaining = pay.usdt_target_micro - pay.usdt_received_micro;
  if (remaining <= 0) return { ok: false, reason: "not_underpaid: 这笔订单不需要补差" };
  const chain = (isChainKey(pay.usdt_chain) ? pay.usdt_chain : null) as ChainKey | null;
  if (!chain) return { ok: false, reason: "chain_off" };
  return tx(ctx, (): OpenResult => {
    const db = sq(ctx);
    let slot = db.query("SELECT * FROM usdt_slots WHERE payment_id = ? AND kind = 'topup' AND active = 1 AND deposit_id IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1").get(pay.id, now()) as SlotRow | null;
    if (!slot) {
      slot = allocate(ctx, pay, "topup", chain, ceilToCent(remaining));
      if (!slot) return { ok: false, reason: "busy: 现在付款的人太多，请稍后再试" };
      auditRow(ctx, "customer", "usdt.topup_opened", pay.id, { chain, due: fmtUsdt(slot.due_micro), remaining: fmtUsdt(remaining) }, { operatorType: "customer" });
    }
    db.query("UPDATE payments SET usdt_chain = ?, usdt_address = ?, usdt_due_micro = ?, usdt_grace_until = ?, updated_at = ? WHERE id = ?").run(chain, slot.address, slot.due_micro, slot.grace_until, now(), pay.id);
    return { ok: true, token: viewToken(ctx, pay.id), status: intentStatus(ctx, pay.id) };
  });
}

// ---- status for the customer page -------------------------------------------------------------

export type IntentState = "awaiting" | "seen" | "underpaid" | "paid" | "expired" | "manual" | "closed" | "none";
export type IntentStatus = {
  state: IntentState; paymentId: string; chain: string; network: string; address: string;
  amount: string; tail: string; expiresAt: number; graceUntil: number; topup: boolean;
  confirmations: number; required: number; received: string; remaining: string;
  overpaid: string; overpaidRefund: boolean; delivery: string;
};
type Head = { latest: number; finalized: number; at: number };
export function chainHead(ctx: Ctx, chain: ChainKey): Head | null {
  try { const h = JSON.parse(stateGet(ctx, `usdt_head_${chain}`, "")) as Head; return h && h.latest > 0 ? h : null; } catch { return null; }
}

export function intentStatus(ctx: Ctx, paymentId: string): IntentStatus {
  const pay = paymentById(ctx, paymentId);
  const blank: IntentStatus = { state: "none", paymentId, chain: "", network: "", address: "", amount: "", tail: "", expiresAt: 0, graceUntil: 0, topup: false, confirmations: 0, required: 0, received: "0.00", remaining: "0.00", overpaid: "0.00", overpaidRefund: false, delivery: "" };
  if (!pay) return blank;
  const slots = slotsOf(ctx, pay.id);
  const slot = [...slots].reverse().find((s) => s.chain === pay.usdt_chain && s.address === pay.usdt_address && s.due_micro === pay.usdt_due_micro) ?? slots[slots.length - 1];
  const chain = (slot?.chain ?? pay.usdt_chain) as ChainKey;
  const deposits = sq(ctx).query("SELECT * FROM chain_deposits WHERE payment_id = ? ORDER BY id").all(pay.id) as DepositRow[];
  const over = deposits.reduce((s, d) => s + (d.overpaid_micro || 0), 0);
  const lead = leadOf(ctx, pay);
  const leadRow = lead ? subRow(ctx, lead) : null;
  const st: IntentStatus = {
    ...blank,
    chain: chain ?? "", network: isChainKey(chain) ? USDT_CHAINS[chain].label : "",
    address: slot?.address ?? "", amount: slot ? fmtUsdt(slot.due_micro) : "", tail: slot ? fmtUsdt(slot.tail_micro) : "",
    expiresAt: slot?.expires_at ?? 0, graceUntil: slot?.grace_until ?? 0, topup: slot?.kind === "topup",
    received: fmtUsdt(pay.usdt_received_micro), remaining: fmtUsdt(Math.max(0, pay.usdt_target_micro - pay.usdt_received_micro)),
    overpaid: fmtUsdt(over), overpaidRefund: deposits.some((d) => d.refund_status === "pending" || d.refund_status === "done"),
    delivery: leadRow ? leadRow.status : "",
  };
  if (pay.status === "paid") return { ...st, state: "paid" };
  if (pay.usdt_state === "verified_manual" || pay.usdt_state === "manual" || pay.usdt_state === "breaker_wait") return { ...st, state: "manual" };
  if (pay.status !== "pending") return { ...st, state: "closed" };
  if (!slot) return st;
  if (pay.usdt_state === "underpaid" && slot.kind !== "topup") return { ...st, state: "underpaid" };
  // a transfer that matches the open slot, not final yet: "已看到转账（确认中 n/N）"
  const seen = sq(ctx).query("SELECT * FROM chain_deposits WHERE chain = ? AND to_address = ? AND amount_micro = ? AND status IN ('seen','queued') AND created_at >= ? ORDER BY id DESC LIMIT 1")
    .get(slot.chain, slot.address, slot.due_micro, slot.created_at - 120_000) as DepositRow | null;
  if (seen) {
    const head = chainHead(ctx, slot.chain);
    const need = chainRow(ctx, slot.chain)?.minConfirmations ?? 0;
    const have = head ? Math.max(0, head.latest - seen.block_number + 1) : 0;
    return { ...st, state: "seen", confirmations: Math.min(have, Math.max(need, 1)), required: Math.max(need, 1) };
  }
  if (pay.usdt_state === "underpaid") return { ...st, state: "underpaid" };
  return { ...st, state: now() > slot.expires_at ? "expired" : "awaiting" };
}

// ---- deposits -------------------------------------------------------------------------------------

export type DepositRow = {
  id: number; chain: ChainKey; txid: string; log_index: number; to_address: string; from_address: string; token_contract: string;
  amount_atomic: string; amount_micro: number; block_number: number; block_hash: string; block_time: number; owner: string;
  finalized: number; source_a_ok: number; source_b_ok: number; status: string; matched_kind: string; matched_id: string;
  payment_id: string; slot_id: number | null; overpaid_micro: number; refund_status: string; refund_txid: string; note: string;
  hint_payment_id: string; confirmed_at: number | null; recheck_at: number | null; rechecked_at: number | null; shadow_json: string;
  created_at: number; updated_at: number;
};
export const DEPOSIT_STATUS: Record<string, string> = {
  seen: "已看到，等确认", queued: "已确认，正在对订单", matched: "已对上订单", unmatched: "没对上订单，要你处理", held: "两个数据来源说法不一样，先扣住",
  reorged: "链上消失了", refunded: "已退款", ignored: "已忽略", shadow: "只记日志（并行期）",
};

function ingest(ctx: Ctx, chain: ChainKey, t: Transfer, owner: string, hint = ""): number | null {
  const def = USDT_CHAINS[chain];
  const r = sq(ctx).query(`INSERT OR IGNORE INTO chain_deposits (chain, txid, log_index, to_address, from_address, token_contract, amount_atomic, amount_micro, block_number, block_hash, block_time, owner, finalized, status, hint_payment_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 'seen', ?, ?, ?)`).run(chain, t.txid, t.logIndex, t.to, t.from, t.contract, t.amountAtomic.toString(), atomicToMicro(t.amountAtomic, def.decimals), t.blockNumber, t.blockHash, owner, hint, now(), now());
  if (r.changes !== 1) {
    if (hint) sq(ctx).query("UPDATE chain_deposits SET hint_payment_id = ? WHERE chain = ? AND txid = ? AND log_index = ? AND hint_payment_id = ''").run(hint, chain, t.txid, t.logIndex);
    return null;
  }
  return Number((sq(ctx).query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
}
export function depositById(ctx: Ctx, id: number): DepositRow | null {
  return sq(ctx).query("SELECT * FROM chain_deposits WHERE id = ?").get(id) as DepositRow | null;
}
const setDep = (ctx: Ctx, id: number, fields: Record<string, unknown>) => {
  const keys = Object.keys(fields);
  sq(ctx).query(`UPDATE chain_deposits SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...(keys.map((k) => fields[k]) as never[]), now(), id);
};

function cnyValue(ctx: Ctx, micro: number): number {
  return (micro / 1e6) * globalRate(ctx);
}
function sameTransfer(t: Transfer, d: DepositRow): boolean {
  return t.logIndex === d.log_index && t.to === d.to_address && t.amountAtomic.toString() === d.amount_atomic && t.contract === d.token_contract;
}

type VerifyOutcome = "ok" | "retry" | "gone" | "failed" | "moved" | "disagree";
/**
 * Look the deposit up again (source A; and B when it is worth the threshold or more).
 * "retry": a source could not answer — nothing is decided (fail closed).
 */
async function verifyDeposit(ctx: Ctx, d: DepositRow, finalized: number | null): Promise<{ outcome: VerifyOutcome; blockTime?: number; blockHash?: string; blockNumber?: number; b?: boolean; note?: string }> {
  let a;
  try { a = await getTransfer(d.chain, d.txid, "a"); } catch (e) { return { outcome: "retry", note: e instanceof Error ? e.message : String(e) }; }
  if (!a.found) return { outcome: "gone", note: "source A no longer knows the transaction" };
  if (!a.ok) return { outcome: "failed", note: "transaction failed on chain" };
  const tA = a.transfers.find((t) => sameTransfer(t, d));
  if (!tA) return { outcome: "gone", note: "the transfer is not in the receipt any more" };
  if (finalized !== null && a.blockNumber > finalized) return { outcome: "moved", blockNumber: a.blockNumber };
  if (d.block_hash && a.blockHash && d.block_hash !== a.blockHash && d.finalized === 1) return { outcome: "gone", note: `block hash changed ${d.block_hash} → ${a.blockHash}` };
  if (!(a.blockTime > 0)) return { outcome: "retry", note: "no block time" };
  const needB = cnyValue(ctx, d.amount_micro) >= engineCfg(ctx).dualMinCny;
  if (needB) {
    let b;
    try { b = await getTransfer(d.chain, d.txid, "b"); } catch (e) { return { outcome: "retry", note: `source B: ${e instanceof Error ? e.message : String(e)}` }; }
    const tB = b.found && b.ok ? b.transfers.find((t) => sameTransfer(t, d)) : undefined;
    if (!b.found || !b.ok || !tB || b.blockHash !== a.blockHash) return { outcome: "disagree", blockTime: a.blockTime, blockHash: a.blockHash, blockNumber: a.blockNumber, note: `source B: ${!b.found ? "not found" : !b.ok ? "failed" : !tB ? "no such transfer" : "other block"}` };
    return { outcome: "ok", blockTime: a.blockTime, blockHash: a.blockHash, blockNumber: a.blockNumber, b: true };
  }
  return { outcome: "ok", blockTime: a.blockTime, blockHash: a.blockHash, blockNumber: a.blockNumber, b: false };
}

// ---- breaker -----------------------------------------------------------------------------------

type BreakerState = { tripped: boolean; reason: string; at: number; recent: number[] };
const BREAKER_KEY = "usdt_engine_breaker";
const ANOMALY_TRIP = 3;
export function engineBreaker(ctx: Ctx): BreakerState {
  try { return { tripped: false, reason: "", at: 0, recent: [], ...(JSON.parse(stateGet(ctx, BREAKER_KEY, "{}")) as Partial<BreakerState>) }; } catch { return { tripped: false, reason: "", at: 0, recent: [] }; }
}
async function noteAnomaly(ctx: Ctx, reason: string): Promise<void> {
  const b = engineBreaker(ctx);
  const recent = [...b.recent.filter((t) => t > now() - 86400_000), now()];
  const trip = !b.tripped && recent.length >= ANOMALY_TRIP;
  stateSet(ctx, BREAKER_KEY, JSON.stringify({ ...b, recent, ...(trip ? { tripped: true, reason, at: now() } : {}) }));
  auditRow(ctx, "system", "usdt.anomaly", reason.slice(0, 120), { reason, count24h: recent.length, tripped: trip || b.tripped }, { operatorType: "system" });
  if (trip) await emitAlert(ctx, "usdt_engine_breaker", { subject: "【AI基地】USDT 自动收款已熔断（只读）", body: `24 小时内异常 ${recent.length} 次，最后一次：${reason}\n现在只记录入账、不确认付款。请到后台「钱 › USDT 收款」核对后点「复位」。` });
}
export function resetEngineBreaker(ctx: Ctx, by: string): void {
  stateSet(ctx, BREAKER_KEY, JSON.stringify({ tripped: false, reason: "", at: 0, recent: [] }));
  auditRow(ctx, by, "usdt.breaker_reset", "usdt_engine", {}, { operatorType: "owner", operatorId: by });
}

// ---- matching ------------------------------------------------------------------------------------

/** Find the payment a final, verified deposit belongs to and apply it. */
export async function matchDeposit(ctx: Ctx, depositId: number): Promise<string> {
  const d = depositById(ctx, depositId);
  if (!d || d.status !== "queued") return "skip";
  const cfg = engineCfg(ctx);
  const bt = d.block_time * 1000;
  const cands = sq(ctx).query("SELECT s.*, p.status AS pay_status FROM usdt_slots s JOIN payments p ON p.id = s.payment_id WHERE s.chain = ? AND s.address = ? AND s.active = 1 AND s.deposit_id IS NULL AND s.created_at - 120000 <= ? AND s.grace_until >= ?")
    .all(d.chain, d.to_address, bt, bt) as (SlotRow & { pay_status: string })[];
  // an exact amount may still hit a payment that is already paid (→ double payment, refund list);
  // under / over payment only ever goes to the one payment that is still open
  const open = cands.filter((s) => s.pay_status === "pending");
  const dec = USDT_CHAINS[d.chain].decimals;
  const amount = BigInt(d.amount_atomic);
  const dueAt = (s: SlotRow) => microToAtomic(s.due_micro, dec);
  const tol = microToAtomic(cfg.underTolMicro, dec);
  let slot = cands.find((s) => amount <= dueAt(s) && amount + tol >= dueAt(s)) ?? null;
  let mode: "exact" | "over" | "under" = "exact";
  if (!slot && open.length === 1) {
    const s = open[0]!;
    const due = dueAt(s);
    if (amount > due && amount * 100n <= due * BigInt(100 + Math.round(cfg.overAcceptPct))) { slot = s; mode = "over"; }
    else if (amount < due && Number(amount) >= Number(due) * UNDERPAY_MIN_SHARE) { slot = s; mode = "under"; }
  }
  if (!slot) {
    setDep(ctx, d.id, { status: "unmatched", note: open.length > 1 ? `同地址有 ${open.length} 个待付订单，金额对不上，需要人工匹配` : open.length === 0 ? "没有对应的待付订单（金额、时间或地址对不上）" : "金额差太多，需要人工匹配" });
    await emitAlert(ctx, "usdt_unmatched", { subject: `【AI基地】USDT 到账没对上订单 ${fmtUsdt(d.amount_micro)} USDT`, body: `${USDT_CHAINS[d.chain].label} ${d.txid}\n到 ${d.to_address}${d.owner === "platform" ? "" : `（${d.owner}）`}\n请到后台「收款 › 收款方式 › USDT 收款 › 没对上订单」处理。`, todo: { title: "USDT 到账没对上订单", detail: `${USDT_CHAINS[d.chain].label} ${fmtUsdt(d.amount_micro)} USDT`, instanceKey: "usdt_unmatched" } });
    return "unmatched";
  }
  return applyDeposit(ctx, d, slot, mode, { source: "usdt_engine", by: "system" });
}

/** Attach a deposit to a payment (through a slot, or by hand) and settle what that means. */
async function applyDeposit(ctx: Ctx, d: DepositRow, slot: SlotRow | null, mode: string, who: { source: ConfirmSource; by: string; paymentId?: string }): Promise<string> {
  const paymentId = slot?.payment_id ?? who.paymentId!;
  const pay0 = paymentById(ctx, paymentId);
  if (!pay0) return "skip";
  if (pay0.status === "paid") {
    // paid already (another network, a second transfer): money in, nothing to deliver → refund list
    setDep(ctx, d.id, { status: "unmatched", refund_status: "pending", overpaid_micro: d.amount_micro, note: `付款单 ${paymentId} 已经付过（重复付款），这笔待退` });
    if (slot) sq(ctx).query("UPDATE usdt_slots SET active = 0 WHERE id = ?").run(slot.id);
    await emitAlert(ctx, "double_payment", { subject: `【AI基地】USDT 重复付款 ${fmtUsdt(d.amount_micro)} USDT`, body: `付款单 ${paymentId} 已付过，又收到 ${USDT_CHAINS[d.chain].label} ${d.txid}。已放进「待退多付」。`, todo: { title: `USDT 重复付款 ${paymentId}`, detail: d.txid } });
    return "double_payment";
  }
  const claimed = tx(ctx, () => {
    const c = sq(ctx).query("UPDATE chain_deposits SET status = 'matched', payment_id = ?, slot_id = ?, matched_kind = ?, matched_id = ?, note = ?, updated_at = ? WHERE id = ? AND status IN ('queued','unmatched') AND payment_id = ''");
    const lead = leadOf(ctx, pay0);
    if (c.run(paymentId, slot?.id ?? null, lead?.kind ?? "", lead?.id ?? "", mode === "exact" ? "" : mode === "over" ? "多付" : mode === "under" ? "少付" : mode, now(), d.id).changes !== 1) return false;
    if (slot) sq(ctx).query("UPDATE usdt_slots SET deposit_id = ? WHERE id = ? AND deposit_id IS NULL").run(d.id, slot.id);
    const target = slot && slot.kind === "main" ? slot.due_micro : pay0.usdt_target_micro || pay0.usdt_base_micro || slot?.due_micro || 0;
    sq(ctx).query("UPDATE payments SET usdt_received_micro = usdt_received_micro + ?, usdt_target_micro = CASE WHEN usdt_target_micro = 0 THEN ? ELSE usdt_target_micro END, usdt_chain = CASE WHEN usdt_chain = '' THEN ? ELSE usdt_chain END, updated_at = ? WHERE id = ?")
      .run(d.amount_micro, target, d.chain, now(), paymentId);
    return true;
  });
  if (!claimed) return "skip";
  auditRow(ctx, who.by, "usdt.deposit_matched", paymentId, { deposit: d.id, chain: d.chain, txid: d.txid, amount: fmtUsdt(d.amount_micro), mode, slot: slot?.id ?? null, source: who.source }, { operatorType: who.by === "system" ? "system" : "owner", operatorId: who.by });
  return settle(ctx, paymentId, d, who);
}

/** Enough arrived → confirm; not enough → underpaid (customer page + email). */
async function settle(ctx: Ctx, paymentId: string, d: DepositRow, who: { source: ConfirmSource; by: string }): Promise<string> {
  const cfg = engineCfg(ctx);
  const pay = paymentById(ctx, paymentId)!;
  const lead = leadOf(ctx, pay);
  if (!lead) return "skip";
  const received = pay.usdt_received_micro;
  const target = pay.usdt_target_micro;
  // a wholesaler recharge tops up a balance: whatever arrived (matched under the same rules) is credited
  if (lead.kind === WHOLESALER_RECHARGE) return confirmNow(ctx, pay, lead, d.txid, received, who);
  if (received + cfg.underTolMicro < target) {
    sq(ctx).query("UPDATE payments SET usdt_state = 'underpaid', updated_at = ? WHERE id = ?").run(now(), pay.id);
    const row = subRow(ctx, lead);
    await mail(ctx, "usdt_underpaid", lead, { order_id: lead.id, received: fmtUsdt(received), due: fmtUsdt(target), remaining: fmtUsdt(target - received), email: row?.email ?? "" });
    auditRow(ctx, "system", "usdt.underpaid", pay.id, { received: fmtUsdt(received), target: fmtUsdt(target) }, { operatorType: "system" });
    return "underpaid";
  }
  const over = received - target;
  if (over > 0) setDep(ctx, d.id, { overpaid_micro: over, refund_status: over >= cfg.refundMinMicro ? "pending" : "none" });
  return confirmNow(ctx, pay, lead, d.txid, received, who);
}

async function confirmNow(ctx: Ctx, pay: PaymentRow, lead: SubOrderRef, txid: string, received: number, who: { source: ConfirmSource; by: string }): Promise<string> {
  if (engineBreaker(ctx).tripped && who.source === "usdt_engine") {
    // read-only while tripped: the money is recorded; it is confirmed after the owner resets the breaker
    sq(ctx).query("UPDATE payments SET usdt_state = 'breaker_wait', updated_at = ? WHERE id = ?").run(now(), pay.id);
    return "breaker";
  }
  for (const g of ownerGuards) {
    if (!(pay.collector || "platform").startsWith(g.prefix)) continue;
    const r = await g.fn(ctx, pay);
    if (!r.ok) {
      sq(ctx).query("UPDATE payments SET usdt_state = 'manual', updated_at = ? WHERE id = ?").run(now(), pay.id);
      upsertTodo(ctx, { kind: "usdt_manual", orderId: lead.id, title: `USDT 已到账但不能自动确认 ${lead.id}`, detail: r.reason, pinned: true, escalated: true });
      return "guard_refused";
    }
  }
  const info: ConfirmInfo = { paymentId: pay.id, txid, receivedMicro: received, source: who.source, by: who.by };
  const fn = confirmers.get(lead.kind);
  let out: ConfirmOutcome;
  try {
    out = fn ? await fn(ctx, lead, info) : await (async () => { const r = await confirmPayment(ctx, lead, { source: who.source, proof: txid, paidUsdtMicro: received }); return { ok: r.ok, reason: r.reason }; })();
  } catch (e) {
    out = { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
  const t = now();
  sq(ctx).query("UPDATE chain_deposits SET confirmed_at = ?, recheck_at = ?, updated_at = ? WHERE payment_id = ? AND status = 'matched' AND confirmed_at IS NULL").run(t, t + RECHECK_MS, t, pay.id);
  sq(ctx).query("UPDATE payments SET usdt_state = ?, updated_at = ? WHERE id = ?").run(out.ok ? (out.manual ? "verified_manual" : "paid") : "manual", t, pay.id);
  if (!out.ok) {
    upsertTodo(ctx, { kind: "usdt_manual", orderId: lead.id, title: `USDT 已到账但没能自动确认 ${lead.id}`, detail: out.reason, pinned: true, escalated: true });
    auditRow(ctx, "system", "usdt.confirm_failed", pay.id, { lead, reason: out.reason }, { operatorType: "system" });
    return `confirm_failed:${out.reason}`;
  }
  sq(ctx).query("UPDATE payments SET paid_usdt_micro = ? WHERE id = ? AND status = 'paid'").run(received, pay.id);
  auditRow(ctx, who.by, "usdt.confirmed", pay.id, { lead, txid, received: fmtUsdt(received), manual: !!out.manual, source: who.source }, { operatorType: who.by === "system" ? "system" : "owner", operatorId: who.by });
  return out.manual ? "verified_manual" : "confirmed";
}

/**
 * 清单第 4 节: once the engine is on, a USDT payment is confirmed only through an
 * on-chain deposit (engine match, or 「匹配到订单」) — never by a person looking at a
 * screenshot or a pasted hash. The one exception: a GPT top-up the engine has
 * already verified waits for a person to accept it.
 */
export function manualConfirmRefusal(ctx: Ctx, ref: SubOrderRef, methodKey: string | null | undefined): string | null {
  if (!engineOn(ctx) || !String(methodKey ?? "").toLowerCase().includes("usdt")) return null;
  if (ref.kind === "gpt") {
    const p = sq(ctx).query("SELECT p.usdt_state FROM payments p JOIN payment_items i ON i.payment_id = p.id WHERE i.ref_kind = 'gpt' AND i.ref_id = ?").get(ref.id) as { usdt_state: string } | null;
    if (p?.usdt_state === "verified_manual") return null;
  }
  return "usdt_chain_only: 自动确认打开时，USDT 付款只能靠链上到账确认（到后台「收款 › 收款方式 › USDT 收款 › 没对上订单」把转账对到这个订单）";
}

// ---- shadow (log-only week): what would the new engine have matched? -------------------------

function shadowMatch(ctx: Ctx, d: DepositRow): void {
  const bt = d.block_time * 1000;
  const would: { kind: string; id: string }[] = [];
  for (const [kind, table] of [["order", "orders"], ["card_application", "card_applications"], ["card_recharge", "card_recharges"]] as const) {
    const rows = sq(ctx).query(`SELECT id, usdt_amount FROM ${table} WHERE lower(payment_method) LIKE '%usdt%' AND usdt_amount IS NOT NULL AND created_at BETWEEN ? AND ?`).all(bt - 24 * 3600_000, bt + 5 * 60_000) as { id: string; usdt_amount: string }[];
    for (const r of rows) if (parseUsdt(r.usdt_amount) === d.amount_micro) would.push({ kind, id: r.id });
  }
  setDep(ctx, d.id, { status: "shadow", shadow_json: JSON.stringify({ would, at: now() }) });
  auditRow(ctx, "system", "usdt.shadow_match", d.txid, { chain: d.chain, amount: fmtUsdt(d.amount_micro), would }, { operatorType: "system" });
}
export type ShadowRow = { depositId: number; chain: string; txid: string; amount: string; would: string[]; oldFlow: string; agree: boolean; at: number };
export function shadowReport(ctx: Ctx, limit = 100): { total: number; agree: number; rows: ShadowRow[] } {
  const deps = sq(ctx).query("SELECT * FROM chain_deposits WHERE status = 'shadow' ORDER BY id DESC LIMIT ?").all(limit) as DepositRow[];
  const rows = deps.map((d) => {
    let would: { kind: string; id: string }[] = [];
    try { would = (JSON.parse(d.shadow_json || "{}") as { would?: { kind: string; id: string }[] }).would ?? []; } catch { would = []; }
    const old = [
      ...(sq(ctx).query("SELECT id FROM orders WHERE lower(trim(payment_proof)) = ?").all(d.txid) as { id: string }[]),
      ...(sq(ctx).query("SELECT id FROM card_applications WHERE lower(trim(payment_proof)) = ?").all(d.txid) as { id: string }[]),
      ...(sq(ctx).query("SELECT id FROM card_recharges WHERE lower(trim(payment_proof)) = ?").all(d.txid) as { id: string }[]),
    ].map((r) => r.id);
    const agree = (would.length === 1 && old.length === 1 && would[0]!.id === old[0]) || (would.length === 0 && old.length === 0);
    return { depositId: d.id, chain: d.chain, txid: d.txid, amount: fmtUsdt(d.amount_micro), would: would.map((w) => w.id), oldFlow: old.join(","), agree, at: d.created_at };
  });
  return { total: rows.length, agree: rows.filter((r) => r.agree).length, rows };
}

// ---- the tick (jobs process, every 15 s) -------------------------------------------------------

export type TickReport = { chain: ChainKey; ok: boolean; error?: string; scanned?: [number, number]; seen: number; finalized: number; matched: number; unmatched: number; held: number; reorged: number; rechecked: number };
const cursorKey = (c: ChainKey) => `usdt_cursor_${c}`;
const MAX_CHUNKS = 24; // a whole first run in one tick on every chain (3 h of BSC is 24 chunks at about 0.45 s a block)
const PEEK_MAX = 3000;
const FIRST_RUN_MS = 3 * 3600_000;

export async function engineTick(ctx: Ctx): Promise<TickReport[]> {
  const on = engineOn(ctx), shadow = shadowOn(ctx);
  if (!on && !shadow) return [];
  const out: TickReport[] = [];
  for (const c of chainRows(ctx).filter((r) => r.enabled)) out.push(await tickChain(ctx, c, on));
  if (on) {
    // reservations end some hours after their grace (slow-finality chains still find them)
    sq(ctx).query("UPDATE usdt_slots SET active = 0 WHERE active = 1 AND grace_until < ?").run(now() - SLOT_KEEP_MS);
    // payments whose money arrived while the breaker was tripped: confirmed once it is reset
    if (!engineBreaker(ctx).tripped) {
      for (const p of sq(ctx).query("SELECT id FROM payments WHERE usdt_state = 'breaker_wait' AND status = 'pending' LIMIT 20").all() as { id: string }[]) {
        const pay = paymentById(ctx, p.id)!;
        const lead = leadOf(ctx, pay);
        const first = sq(ctx).query("SELECT txid FROM chain_deposits WHERE payment_id = ? AND status = 'matched' ORDER BY id LIMIT 1").get(pay.id) as { txid: string } | null;
        if (lead && first && pay.usdt_received_micro + engineCfg(ctx).underTolMicro >= pay.usdt_target_micro) await confirmNow(ctx, pay, lead, first.txid, pay.usdt_received_micro, { source: "usdt_engine", by: "system" });
      }
    }
  }
  return out;
}

async function tickChain(ctx: Ctx, c: ChainRow, on: boolean): Promise<TickReport> {
  const chain = c.chain;
  const rep: TickReport = { chain, ok: true, seen: 0, finalized: 0, matched: 0, unmatched: 0, held: 0, reorged: 0, rechecked: 0 };
  const addrMap = watched(ctx, chain);
  const addrs = [...addrMap.keys()];
  if (addrs.length === 0) return rep;
  let h;
  try { h = await finalizedHeight(chain, c.minConfirmations, "a"); } catch (e) {
    return { ...rep, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  stateSet(ctx, `usdt_head_${chain}`, JSON.stringify({ latest: h.latest, finalized: h.finalized, at: now() }));
  // 1) final range: the cursor moves only over chunks the node answered
  let cursor = Number(stateGet(ctx, cursorKey(chain), ""));
  const window = Math.ceil(FIRST_RUN_MS / 1000 / USDT_CHAINS[chain].blockSeconds);
  if (!Number.isFinite(cursor) || cursor <= 0) cursor = Math.max(0, h.finalized - window);
  else if (h.finalized - cursor > window * 8) {
    // off for a day or more (the old flow handled that time): start again 3 hours back, and say so
    auditRow(ctx, "system", "usdt.cursor_jump", chain, { from: cursor, to: h.finalized - window }, { operatorType: "system" });
    cursor = h.finalized - window;
  }
  const chunk = USDT_CHAINS[chain].logChunk;
  const startedAt = cursor;
  for (let i = 0; i < MAX_CHUNKS && cursor < h.finalized; i++) {
    const to = Math.min(h.finalized, cursor + chunk);
    let found: Transfer[];
    try { found = await listIncoming(chain, addrs, cursor + 1, to, "a"); } catch (e) {
      rep.ok = false; rep.error = e instanceof Error ? e.message : String(e);
      break;
    }
    for (const t of found) if (ingest(ctx, chain, t, addrMap.get(t.to) ?? "platform") !== null) rep.seen++;
    cursor = to;
    stateSet(ctx, cursorKey(chain), String(cursor));
  }
  rep.scanned = [startedAt + 1, cursor];
  // 2) not final yet: shown to the customer as 已看到（确认中）, never matched from here
  if (h.latest > h.finalized && h.latest - h.finalized <= PEEK_MAX) {
    try {
      for (const t of await listIncoming(chain, addrs, h.finalized + 1, h.latest, "a")) {
        if (ingest(ctx, chain, t, addrMap.get(t.to) ?? "platform") !== null) { rep.seen++; await maybeSeenMail(ctx, chain, t); }
      }
    } catch { /* the peek is only a courtesy */ }
  }
  // 3) final + verified (A, and B above the threshold) → queued, then matched
  const due = sq(ctx).query("SELECT * FROM chain_deposits WHERE chain = ? AND finalized = 0 AND status = 'seen' AND block_number <= ? ORDER BY id LIMIT 50").all(chain, h.finalized) as DepositRow[];
  for (const d of due) {
    const v = await verifyDeposit(ctx, d, h.finalized);
    if (v.outcome === "retry") { rep.ok = false; rep.error = v.note; continue; }
    if (v.outcome === "moved") { setDep(ctx, d.id, { block_number: v.blockNumber }); continue; }
    if (v.outcome === "gone") { setDep(ctx, d.id, { status: "reorged", note: v.note ?? "" }); rep.reorged++; auditRow(ctx, "system", "usdt.deposit_vanished", d.txid, { chain, before: "unconfirmed", note: v.note }, { operatorType: "system" }); continue; }
    if (v.outcome === "failed") { setDep(ctx, d.id, { status: "ignored", note: "链上交易失败" }); continue; }
    if (v.outcome === "disagree") {
      setDep(ctx, d.id, { status: "held", source_a_ok: 1, source_b_ok: -1, block_time: v.blockTime ?? 0, block_hash: v.blockHash ?? d.block_hash, note: v.note ?? "" });
      rep.held++;
      await emitAlert(ctx, "usdt_dual_source_mismatch", { subject: `【AI基地】USDT 两个数据源不一致，已扣住 ${fmtUsdt(d.amount_micro)} USDT`, body: `${USDT_CHAINS[chain].label} ${d.txid}\n${v.note ?? ""}\n不会自动确认。请到后台「钱 › USDT 收款」核对。`, todo: { title: "USDT 两个数据源不一致", detail: d.txid } });
      await noteAnomaly(ctx, `数据源不一致 ${chain} ${d.txid}`);
      continue;
    }
    setDep(ctx, d.id, { finalized: 1, block_time: v.blockTime, block_hash: v.blockHash, source_a_ok: 1, source_b_ok: v.b ? 1 : 0, status: on ? "queued" : "seen" });
    rep.finalized++;
    if (!on) { const fresh = depositById(ctx, d.id)!; shadowMatch(ctx, fresh); }
  }
  if (!on) return rep;
  // 4) match (not while the engine breaker is tripped: read-only)
  if (!engineBreaker(ctx).tripped) {
    for (const d of sq(ctx).query("SELECT id FROM chain_deposits WHERE chain = ? AND status = 'queued' ORDER BY id LIMIT 50").all(chain) as { id: number }[]) {
      const r = await matchDeposit(ctx, d.id);
      if (r === "unmatched") rep.unmatched++;
      else if (r !== "skip") rep.matched++;
    }
  }
  // 5) 10 minutes after a confirmation: is it still there?
  for (const d of sq(ctx).query("SELECT * FROM chain_deposits WHERE chain = ? AND status = 'matched' AND recheck_at IS NOT NULL AND recheck_at <= ? AND rechecked_at IS NULL ORDER BY id LIMIT 20").all(chain, now()) as DepositRow[]) {
    const v = await verifyDeposit(ctx, d, null);
    if (v.outcome === "retry") continue;
    if (v.outcome === "ok") { setDep(ctx, d.id, { rechecked_at: now() }); rep.rechecked++; continue; }
    await vanishedAfterConfirm(ctx, d, v.note ?? v.outcome);
    rep.reorged++;
  }
  return rep;
}

async function vanishedAfterConfirm(ctx: Ctx, d: DepositRow, note: string): Promise<void> {
  setDep(ctx, d.id, { status: "reorged", rechecked_at: now(), note: `确认后链上消失：${note}` });
  const items = d.payment_id ? paymentItems(ctx, d.payment_id) : [];
  const frozen: string[] = [];
  for (const it of items) {
    if (it.ref_kind === WHOLESALER_RECHARGE) { frozen.push(`批发充值 ${it.ref_id}（已入账，请人工核对余额）`); continue; }
    const row = subRow(ctx, { kind: it.ref_kind, id: it.ref_id });
    if (!row || row.status === "已交付" || row.status === "已退款") continue;
    addHold(ctx, { kind: it.ref_kind, id: it.ref_id }, { source: "payment_check", reason: `USDT 入账复查时链上找不到了（${d.txid}）`, by: "system" });
    frozen.push(it.ref_id);
  }
  if (d.payment_id) sq(ctx).query("UPDATE payments SET usdt_state = 'manual', updated_at = ? WHERE id = ?").run(now(), d.payment_id);
  await emitAlert(ctx, "usdt_reorg", { subject: "【AI基地】USDT 已确认的入账在链上消失了", body: `${USDT_CHAINS[d.chain].label} ${d.txid}（${fmtUsdt(d.amount_micro)} USDT），付款单 ${d.payment_id}。\n已冻结发货：${frozen.join("、") || "（已发出，无法冻结）"}。请核对。`, todo: { title: "USDT 入账复查失败", detail: d.txid, orderId: d.matched_id || null } });
  await noteAnomaly(ctx, `确认后消失 ${d.chain} ${d.txid}`);
}

async function maybeSeenMail(ctx: Ctx, chain: ChainKey, t: Transfer): Promise<void> {
  if (settingValue(ctx, "usdt_seen_email_enabled") !== "1") return;
  const micro = atomicToMicro(t.amountAtomic, USDT_CHAINS[chain].decimals);
  const slot = sq(ctx).query("SELECT * FROM usdt_slots WHERE chain = ? AND address = ? AND due_micro = ? AND active = 1 AND deposit_id IS NULL").get(chain, t.to, micro) as SlotRow | null;
  if (!slot) return;
  const claim = sq(ctx).query("UPDATE payments SET usdt_state = 'seen', updated_at = ? WHERE id = ? AND usdt_state = 'awaiting'").run(now(), slot.payment_id);
  if (claim.changes !== 1) return;
  const pay = paymentById(ctx, slot.payment_id);
  const lead = pay ? leadOf(ctx, pay) : null;
  if (lead) await mail(ctx, "usdt_seen", lead, { order_id: lead.id, amount: fmtUsdt(micro) });
}

// ---- customer hint (我已付款但没变化) ---------------------------------------------------------

/** Look a customer's transaction hash up now (only to find it sooner: every rule still applies). */
export async function submitHint(ctx: Ctx, paymentId: string, txid: string): Promise<{ ok: boolean; reason: string; found: number }> {
  if (!engineOn(ctx)) return { ok: false, reason: "usdt_engine_off", found: 0 };
  const t = txid.trim().toLowerCase();
  if (!TXID_RE.test(t)) return { ok: false, reason: "bad_txid: 交易哈希格式不对（0x 开头，66 位）", found: 0 };
  const pay = paymentById(ctx, paymentId);
  if (!pay) return { ok: false, reason: "order_not_found", found: 0 };
  const c = sq(ctx).query("UPDATE payments SET usdt_hints = usdt_hints + 1, usdt_hint_txid = ?, updated_at = ? WHERE id = ? AND usdt_hints < ?").run(t, now(), pay.id, MAX_HINTS);
  if (c.changes !== 1) return { ok: false, reason: "too_many_hints: 提交次数太多了，请联系客服", found: 0 };
  auditRow(ctx, "customer", "usdt.hint", pay.id, { txid: t }, { operatorType: "customer" });
  const chains = [...new Set(slotsOf(ctx, pay.id).map((s) => s.chain))];
  let found = 0;
  for (const chain of chains.length ? chains : (CHAIN_KEYS as ChainKey[]).filter((k) => chainRow(ctx, k)?.enabled)) {
    const addrMap = watched(ctx, chain);
    let lookup;
    try { lookup = await getTransfer(chain, t, "a"); } catch { continue; }
    if (!lookup.found || !lookup.ok) continue;
    for (const tr of lookup.transfers) {
      if (!addrMap.has(tr.to)) continue;
      found++;
      ingest(ctx, chain, { ...tr, blockNumber: lookup.blockNumber, blockHash: lookup.blockHash }, addrMap.get(tr.to)!, pay.id);
    }
  }
  return { ok: true, reason: found ? "found" : "not_found_yet", found };
}

// ---- admin: manual match, release, refund, ignore -------------------------------------------------

function proofTaken(ctx: Ctx, txid: string, paymentId: string): string | null {
  const p = sq(ctx).query("SELECT id FROM payments WHERE lower(proof) = ? AND id != ? LIMIT 1").get(txid, paymentId) as { id: string } | null;
  if (p) return `付款单 ${p.id}`;
  for (const t of ["orders", "card_applications", "card_recharges", "gpt_subscriptions"]) {
    const r = sq(ctx).query(`SELECT id FROM ${t} WHERE lower(trim(payment_proof)) = ? LIMIT 1`).get(txid) as { id: string } | null;
    if (r && !paymentItems(ctx, paymentId).some((i) => i.ref_id === r.id)) return `订单 ${r.id}`;
  }
  return null;
}

/** 「匹配到订单」: the chain is asked again; amount, time and uniqueness must all pass. */
export async function adminMatchDeposit(ctx: Ctx, depositId: number, ref: SubOrderRef, by: string): Promise<{ ok: boolean; reason: string }> {
  const d = depositById(ctx, depositId);
  if (!d) return { ok: false, reason: "not_found" };
  if (d.status !== "unmatched" || d.payment_id || d.refund_status === "pending") return { ok: false, reason: `not_unmatched: 这笔入账现在是「${DEPOSIT_STATUS[d.status] ?? d.status}」，不能匹配` };
  const pay = ensurePayment(ctx, ref);
  if (!pay) return { ok: false, reason: "order_not_found: 找不到这个订单" };
  if ((pay.collector || "platform") !== d.owner) return { ok: false, reason: "owner_mismatch: 这笔钱打到的地址不是这个订单的收款方" };
  if (pay.status === "paid") return { ok: false, reason: "already_paid: 这个订单已经付过了" };
  const lead = leadOf(ctx, pay) ?? ref;
  const row = leadUnpaid(ctx, lead);
  if (!row) return { ok: false, reason: "not_payable: 订单不在待付款状态（已取消的单请走退款或重新下单）" };
  if (d.block_time * 1000 < row.created_at - 120_000) return { ok: false, reason: "too_old: 这笔转账早于下单时间，不能用来付这个订单" };
  const taken = proofTaken(ctx, d.txid, pay.id);
  if (taken) return { ok: false, reason: `proof_used: 这个交易哈希已用于${taken}` };
  const v = await verifyDeposit(ctx, d, null);
  if (v.outcome === "retry") return { ok: false, reason: `chain_unavailable: 链上查询失败，请稍后再试（${v.note ?? ""}）` };
  if (v.outcome !== "ok") return { ok: false, reason: `chain_check_failed: 链上复查没通过（${v.note ?? v.outcome}）` };
  if (!lockBase(ctx, pay, lead)) return { ok: false, reason: "amount_unknown" };
  const fresh = paymentById(ctx, pay.id)!;
  if (fresh.usdt_target_micro === 0) sq(ctx).query("UPDATE payments SET usdt_target_micro = usdt_base_micro WHERE id = ?").run(pay.id);
  const r = await applyDeposit(ctx, d, null, "人工匹配", { source: "usdt_admin_match", by, paymentId: pay.id });
  return r.startsWith("confirm_failed") ? { ok: false, reason: r } : { ok: true, reason: r };
}

/** 「按实收放行」: confirm an underpaid payment with what arrived. */
export async function releaseUnderpaid(ctx: Ctx, paymentId: string, by: string, note: string): Promise<{ ok: boolean; reason: string }> {
  const pay = paymentById(ctx, paymentId);
  if (!pay || pay.usdt_state !== "underpaid" || pay.status !== "pending") return { ok: false, reason: "not_underpaid: 这笔不是少付待处理的单" };
  const lead = leadOf(ctx, pay);
  if (!lead) return { ok: false, reason: "not_found" };
  const first = sq(ctx).query("SELECT txid FROM chain_deposits WHERE payment_id = ? ORDER BY id LIMIT 1").get(pay.id) as { txid: string } | null;
  auditRow(ctx, by, "usdt.release_underpaid", pay.id, { received: fmtUsdt(pay.usdt_received_micro), target: fmtUsdt(pay.usdt_target_micro), note }, { operatorType: "owner", operatorId: by });
  const r = await confirmNow(ctx, pay, lead, first?.txid ?? "", pay.usdt_received_micro, { source: "usdt_release_underpaid", by });
  return r === "confirmed" || r === "verified_manual" ? { ok: true, reason: r } : { ok: false, reason: r };
}

export async function markRefunded(ctx: Ctx, depositId: number, refundTxid: string, by: string): Promise<{ ok: boolean; reason: string }> {
  const t = refundTxid.trim().toLowerCase();
  if (!TXID_RE.test(t)) return { ok: false, reason: "bad_txid: 退款交易哈希格式不对" };
  const d = depositById(ctx, depositId);
  if (!d) return { ok: false, reason: "not_found" };
  if (d.status === "unmatched" && d.refund_status !== "pending") {
    setDep(ctx, d.id, { status: "refunded", refund_status: "done", refund_txid: t });
  } else if (d.refund_status === "pending") {
    setDep(ctx, d.id, { refund_status: "done", refund_txid: t, ...(d.status === "unmatched" ? { status: "refunded" } : {}) });
    const pay = d.payment_id ? paymentById(ctx, d.payment_id) : null;
    const lead = pay ? leadOf(ctx, pay) : null;
    if (lead) await mail(ctx, "usdt_overpay_refunded", lead, { order_id: lead.id, amount: fmtUsdt(d.overpaid_micro), refund_txid: t });
  } else return { ok: false, reason: "nothing_to_refund: 这笔入账不在待退列表" };
  auditRow(ctx, by, "usdt.refunded", String(d.id), { txid: d.txid, refundTxid: t, amount: fmtUsdt(d.refund_status === "pending" ? d.overpaid_micro : d.amount_micro) }, { operatorType: "owner", operatorId: by });
  return { ok: true, reason: "refunded" };
}

export function ignoreDeposit(ctx: Ctx, depositId: number, reason: string, by: string): { ok: boolean; reason: string } {
  const d = depositById(ctx, depositId);
  if (!d || !["unmatched", "held", "reorged"].includes(d.status)) return { ok: false, reason: "not_ignorable: 只有待匹配、扣住或消失的入账能忽略" };
  setDep(ctx, d.id, { status: "ignored", note: reason.slice(0, 300) });
  auditRow(ctx, by, "usdt.ignored", String(d.id), { txid: d.txid, reason }, { operatorType: "owner", operatorId: by });
  return { ok: true, reason: "ignored" };
}

/** A held deposit (sources disagreed) that the owner checked by hand: queue it for matching again. */
export function releaseHeld(ctx: Ctx, depositId: number, by: string): { ok: boolean; reason: string } {
  const d = depositById(ctx, depositId);
  if (!d || d.status !== "held") return { ok: false, reason: "not_held" };
  setDep(ctx, d.id, { status: "queued", finalized: 1, note: `${d.note}（${by} 人工核对后放回匹配）` });
  auditRow(ctx, by, "usdt.held_released", String(d.id), { txid: d.txid }, { operatorType: "owner", operatorId: by });
  return { ok: true, reason: "queued" };
}

// ---- receiving addresses through the 24 h delayed-change module --------------------------------

export type AddressChange = { owner: string; chains: ChainKey[]; address: string; action: "add" | "replace" | "retire"; replaceAddress?: string };
const ownerRef = (owner: string): OwnerRef => owner.startsWith("agent:") ? { kind: "agent", id: Number(owner.slice(6)) } : { kind: "platform", id: "main" };
const MAX_POOL = 3;

function addressProblem(ctx: Ctx, c: AddressChange): string {
  const a = c.address.trim().toLowerCase();
  if (!EVM_ADDRESS_RE.test(a)) return "bad_address: 地址格式不对（0x 开头，42 位）";
  if (c.chains.length === 0 || !c.chains.every(isChainKey)) return "bad_chain: 请选择网络";
  if (c.owner !== "platform" && !/^agent:\d+$/.test(c.owner)) return "bad_owner";
  for (const chain of c.chains) {
    const taken = sq(ctx).query("SELECT owner FROM usdt_addresses WHERE chain = ? AND address = ? AND status = 'active'").get(chain, a) as { owner: string } | null;
    if (c.action !== "retire" && taken && taken.owner !== c.owner) return `address_taken: 这个地址已经是别的收款方（${taken.owner}）在用，不能共用`;
    if (c.action === "add" && taken) return `already_active: ${USDT_CHAINS[chain].label} 已经有这个地址`;
    if (c.action === "add" && ownerAddresses(ctx, c.owner, chain).length >= MAX_POOL) return `pool_full: ${USDT_CHAINS[chain].label} 最多 ${MAX_POOL} 个地址，请用「替换」`;
    if (c.action !== "add") {
      const old = (c.action === "retire" ? a : (c.replaceAddress ?? "").trim().toLowerCase());
      if (!ownerAddresses(ctx, c.owner, chain).includes(old)) return `not_in_pool: ${USDT_CHAINS[chain].label} 没有要${c.action === "retire" ? "停用" : "替换"}的地址`;
    }
  }
  return "";
}

/** Ask for an address change: TOTP checked by the caller, emails + Telegram, effective 24 h later (the owner can release early). */
export async function requestAddressChange(ctx: Ctx, c: AddressChange, opts: { requestedBy: string; totpVerified: boolean; notify: string[] }): Promise<{ ok: true; id: string; effectiveAt: number } | { ok: false; reason: string }> {
  const why = addressProblem(ctx, c);
  if (why) return { ok: false, reason: why };
  const a = c.address.trim().toLowerCase();
  const mask = (s: string) => `${s.slice(0, 6)}…${s.slice(-4)}`;
  const nets = c.chains.map((k) => USDT_CHAINS[k].label).join("、");
  const summary = c.action === "add" ? `USDT 收款地址（${c.owner}）新增：${nets} ${mask(a)}`
    : c.action === "replace" ? `USDT 收款地址（${c.owner}）替换：${nets} ${mask(c.replaceAddress ?? "")} → ${mask(a)}`
    : `USDT 收款地址（${c.owner}）停用：${nets} ${mask(a)}`;
  const r = await requestDelayedChange(ctx, { kind: "usdt_address", owner: ownerRef(c.owner), payload: { ...c, address: a, replaceAddress: (c.replaceAddress ?? "").toLowerCase() }, summary, requestedBy: opts.requestedBy, totpVerified: opts.totpVerified, notify: opts.notify,
    // one alert for one change; the subject names the change,
    // so two different changes within the relay's 10-minute same-subject window are both mailed
    alertSubject: `【AI基地】${summary}（24 小时后生效）` });
  return r;
}
export function pendingAddressChanges(ctx: Ctx, owner?: string) {
  return pendingChanges(ctx).filter((r) => r.kind === "usdt_address" && (!owner || (owner === "platform" ? r.owner_kind === "platform" : `agent:${r.owner_id}` === owner)));
}

registerDelayedApplier("usdt_address", (ctx, p) => {
  const c: AddressChange = { owner: String(p.owner ?? ""), chains: (p.chains as ChainKey[]) ?? [], address: String(p.address ?? ""), action: (p.action as AddressChange["action"]) ?? "add", replaceAddress: String(p.replaceAddress ?? "") };
  const why = addressProblem(ctx, c);
  if (why) throw new Error(why);
  tx(ctx, () => {
    const t = now();
    for (const chain of c.chains) {
      const retire = c.action === "retire" ? c.address : c.action === "replace" ? (c.replaceAddress ?? "") : "";
      if (retire) sq(ctx).query("UPDATE usdt_addresses SET status = 'retired', retired_at = ?, scan_until = ? WHERE owner = ? AND chain = ? AND address = ? AND status = 'active'").run(t, t + 30 * 86400_000, c.owner, chain, retire);
      if (c.action !== "retire") sq(ctx).query("INSERT INTO usdt_addresses (owner, chain, address, status, sort, created_at, activated_at) VALUES (?, ?, ?, 'active', ?, ?, ?)").run(c.owner, chain, c.address, ownerAddresses(ctx, c.owner, chain).length, t, t);
    }
  });
  auditRow(ctx, "system", "usdt.address_applied", c.owner, { chains: c.chains, action: c.action, address: c.address }, { operatorType: "system" });
});

// ---- the 24 h unpaid cancel asks the engine first ----

/**
 * Why an unpaid USDT order must NOT be auto-cancelled yet, or null when the
 * engine has looked at every chain recently and seen nothing that could be its
 * money. "uncovered": some switched-on chain was not scanned in the last 10 minutes.
 */
export function engineKeepReason(ctx: Ctx, ref: SubOrderRef): string | null {
  for (const c of chainRows(ctx).filter((r) => r.enabled && ownerAddresses(ctx, "platform", r.chain).length > 0)) {
    const h = chainHead(ctx, c.chain);
    if (!h || now() - h.at > 10 * 60_000) return "uncovered";
  }
  const pay = sq(ctx).query("SELECT p.* FROM payments p JOIN payment_items i ON i.payment_id = p.id WHERE i.ref_kind = ? AND i.ref_id = ?").get(ref.kind, ref.id) as PaymentRow | null;
  if (!pay) return null;
  if (["underpaid", "manual", "breaker_wait", "seen", "verified_manual"].includes(pay.usdt_state)) return `USDT 状态：${pay.usdt_state}`;
  const linked = sq(ctx).query("SELECT txid FROM chain_deposits WHERE payment_id = ? OR hint_payment_id = ? LIMIT 1").get(pay.id, pay.id) as { txid: string } | null;
  if (linked) return `有关联入账 ${linked.txid.slice(0, 12)}…`;
  // anything unmatched or still confirming near one of its amounts (wide on purpose: a false hit only keeps the order)
  for (const s of slotsOf(ctx, pay.id)) {
    const near = sq(ctx).query("SELECT txid, amount_micro FROM chain_deposits WHERE chain = ? AND to_address = ? AND status IN ('seen','queued','unmatched','held') AND ABS(amount_micro - ?) <= 50000 AND created_at >= ? LIMIT 1").get(s.chain, s.address, s.due_micro, s.created_at - 120_000) as { txid: string; amount_micro: number } | null;
    if (near) return `链上有金额相近的入账 ${fmtUsdt(near.amount_micro)} USDT（${near.txid.slice(0, 12)}…）`;
  }
  return null;
}

// ---- counts for the dashboard ------------------------------------------------------------------

export function engineCounts(ctx: Ctx): { unmatched: number; refundPending: number; underpaid: number; held: number } {
  const n = (sql: string) => (sq(ctx).query(sql).get() as { n: number }).n;
  return {
    unmatched: n("SELECT COUNT(*) AS n FROM chain_deposits WHERE status = 'unmatched' AND refund_status != 'pending'"),
    refundPending: n("SELECT COUNT(*) AS n FROM chain_deposits WHERE refund_status = 'pending'"),
    underpaid: n("SELECT COUNT(*) AS n FROM payments WHERE usdt_state = 'underpaid' AND status = 'pending'"),
    held: n("SELECT COUNT(*) AS n FROM chain_deposits WHERE status = 'held' OR (status = 'reorged' AND payment_id != '')"),
  };
}

export { RpcError };
