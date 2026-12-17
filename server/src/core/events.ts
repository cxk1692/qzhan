// 地基 B · 事件 (统一规范 第 14 条「事件优先」).
//
// Features subscribe to what happened to a sub-order instead of adding an `if`
// inside somebody else's function. The six events:
//   paid             a payment was confirmed for this sub-order (confirmPayment)
//   deliverable      every hold released and the gate passed (deliveryGate)
//   delivered        the goods went out
//   refunded         money went back (refund pipeline)
//   cancelled        an unpaid sub-order was cancelled (cancel pipeline)
//   cooling_off_ended  a payable left its cooling-off period (payables ledger)
//
// Each emit is written to `domain_events` (append-only, for audits and for the
// other process to look at) and then handed to the subscribers of THIS process
// one after another. A subscriber that throws is logged and does not stop the
// others, nor the caller: an event never undoes the fact it reports.
import type { Ctx } from "../space-sdk";
import { now, sq } from "./db";

export const EVENT_NAMES = ["paid", "deliverable", "delivered", "refunded", "cancelled", "cooling_off_ended"] as const;
export type EventName = (typeof EVENT_NAMES)[number];

/** What a sub-order is: orders / card_applications / card_recharges / gpt_subscriptions / wholesaler_orders. */
export type SubOrderKind = "order" | "card_application" | "card_recharge" | "gpt" | "wholesaler_order";
export type SubOrderRef = { kind: SubOrderKind; id: string };

export type EventPayload = {
  ref?: SubOrderRef;
  paymentId?: string;
  source?: string;
  amountFen?: number;
  reason?: string;
  [k: string]: unknown;
};

type Handler = (ctx: Ctx, payload: EventPayload) => Promise<void> | void;
const handlers = new Map<EventName, { name: string; fn: Handler }[]>();

/** Subscribe. `name` identifies the subscriber in logs; subscribing twice with one name replaces it. */
export function on(event: EventName, name: string, fn: Handler): void {
  const list = (handlers.get(event) ?? []).filter((h) => h.name !== name);
  list.push({ name, fn });
  handlers.set(event, list);
}

export function subscribers(event: EventName): string[] {
  return (handlers.get(event) ?? []).map((h) => h.name);
}

/** Record the event and run this process's subscribers. Returns the event row id. */
export async function emitEvent(ctx: Ctx, event: EventName, payload: EventPayload): Promise<number> {
  let id = 0;
  try {
    const row = sq(ctx)
      .query("INSERT INTO domain_events (event, ref_kind, ref_id, payment_id, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id")
      .get(event, payload.ref?.kind ?? "", payload.ref?.id ?? "", payload.paymentId ?? "", JSON.stringify(payload), now()) as { id: number } | null;
    id = row?.id ?? 0;
  } catch (e) {
    console.error(`[events] ${event}: could not record`, e);
  }
  for (const h of handlers.get(event) ?? []) {
    try {
      await h.fn(ctx, payload);
    } catch (e) {
      console.error(`[events] ${event} → ${h.name} failed:`, e);
      try {
        sq(ctx).query("INSERT INTO audit_log (actor, action, target, detail_json, operator_type, operator_id, before_json, after_json, created_at) VALUES ('system', 'event.subscriber_failed', ?, ?, 'system', '', '', '', ?)")
          .run(`${event}:${h.name}`, JSON.stringify({ ref: payload.ref, error: e instanceof Error ? e.message : String(e) }), now());
      } catch { /* logging must not throw */ }
    }
  }
  return id;
}
