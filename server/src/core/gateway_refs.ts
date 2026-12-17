// The gateway's own ids for the pay pages opened for one order (Stripe's checkout sessions, 2026-11-27): a gateway that cannot be asked
// "is our order X paid?" by our order id is asked about these instead. Kept in job_state, newest last, at most 10 per order.
import type { Ctx } from "../space-sdk";
import { stateGet, stateSet } from "./job_state";

const key = (orderId: string) => `gw_refs:${orderId}`;
export function gatewayRefs(ctx: Ctx, orderId: string): string[] {
  try {
    const v = JSON.parse(stateGet(ctx, key(orderId), "[]"));
    return Array.isArray(v) ? v.map(String).filter(Boolean).slice(-10) : [];
  } catch {
    return [];
  }
}
export function addGatewayRef(ctx: Ctx, orderId: string, ref: string): void {
  if (!ref) return;
  const list = gatewayRefs(ctx, orderId).filter((r) => r !== ref);
  stateSet(ctx, key(orderId), JSON.stringify([...list, ref].slice(-10)));
}
