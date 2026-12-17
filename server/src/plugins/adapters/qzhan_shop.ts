// 店主之间批发: another Q站 shop as the upstream. The instance holds that shop's address and the wholesale key it gave
// this shop; a paid order buys one code from it (wholesalerCreateOrder, charged to this shop's prepaid balance there). The money never
// passes through the platform: the balance is a number the supplier's shop keeps, paid to the supplier's own address.
// The call is idempotent by order number, so a timeout is asked about again (pending + query) instead of leaving 结果未知.
import type { FulfillmentAdapter, InstanceInfo, StepResult } from "../types";

export const QZHAN_SHOP_TYPE = "qzhan_shop";
/** what the supplier's answer means, for the owner (nothing was charged in any of these) */
const NOT_BOUGHT: Record<string, string> = {
  invalid_key: "上游的供货码失效了，请到「拿货」页重新接入",
  balance_below_minimum: "在上游的余额不够，请先充值",
  insufficient_balance: "在上游的余额不够，请先充值",
  insufficient_stock: "上游没货了",
  not_for_sale: "上游已经不卖这个商品了",
  invalid_spec: "上游已经不卖这个商品了",
  no_pool: "上游已经不卖这个商品了",
  price_pending: "上游这个商品的价格还在确认",
  rate_limited: "上游暂时限流，稍后重试",
  circuit_open: "上游暂停了发货，稍后重试",
  decrypt_failed: "上游读不出卡密，请联系上游",
};
export const upstreamReason = (reason: string) => NOT_BOUGHT[reason] ?? reason.replace(/^[a-z_]+:\s*/, "").slice(0, 160);

/** one question to the upstream shop; status 0 = no answer. Tests and the jobs use the same call. */
export async function upstreamCall(baseUrl: string, action: string, args: Record<string, unknown>, timeoutMs = 20_000): Promise<{ status: number; data: Record<string, any> }> {
  try {
    const r = await fetch(`${baseUrl.replace(/\/+$/, "")}/actions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, args }), signal: AbortSignal.timeout(timeoutMs) });
    const j = (await r.json().catch(() => ({}))) as { data?: Record<string, any> };
    return { status: r.status, data: j.data ?? {} };
  } catch {
    return { status: 0, data: {} };
  }
}
const unclear = (status: number) => status === 0 || status >= 500;

function fromOrder(i: InstanceInfo, idem: string, r: { status: number; data: Record<string, any> }): StepResult {
  if (unclear(r.status)) return { outcome: "pending", externalId: idem, note: "上游没有回应，过一会儿再查" };
  if (r.data.ok === true) {
    const codes = (r.data.codes ?? []) as string[];
    if (codes.length && codes.every(Boolean)) return { outcome: "success", credential: codes.join("\n"), externalId: String(r.data.orderId ?? r.data.order?.id ?? idem) };
    return { outcome: "pending", externalId: idem, note: "上游下单成功但还没给卡密" };
  }
  return { outcome: "failed", error: upstreamReason(String(r.data.reason ?? `HTTP ${r.status}`)) };
}

export const qzhanShopFulfillment: FulfillmentAdapter = {
  type: QZHAN_SHOP_TYPE,
  label: "别的 Q站 店铺（批发）",
  actions: [{ key: "buy_code", label: "下单即向上游买一张卡密", description: "顾客付款后，用你在上游的余额买一张卡密直接发给顾客。" }],
  async execute(input) {
    const specId = Number(input.upstreamCode);
    if (!Number.isInteger(specId) || specId <= 0) return { outcome: "manual", reason: "这个商品没有对应上游的商品，请到「拿货」页重新上架" };
    const r = await upstreamCall(input.instance.baseUrl, "wholesalerCreateOrder", { wholesalerKey: input.instance.apiKey, specId, quantity: 1, wholesalerOrderNo: input.idempotencyKey });
    return fromOrder(input.instance, input.idempotencyKey, r);
  },
  // only asks: the order number shows whether the upstream took it; not found = nothing was charged, retrying is safe
  async query(input) {
    const r = await upstreamCall(input.instance.baseUrl, "wholesalerGetOrder", { wholesalerKey: input.instance.apiKey, wholesalerOrderNo: input.idempotencyKey });
    if (!unclear(r.status) && r.data.ok !== true && r.data.reason === "not_found") return { outcome: "failed", error: "上游没有收到这一单，可以重试" };
    return fromOrder(input.instance, input.idempotencyKey, r);
  },
};
