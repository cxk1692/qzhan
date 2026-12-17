//
//   - every gateway order of the episode (支付宝 alipay.trade.query / ZPay 查单 / 虎皮椒 查单) is asked
//     about once and compared with what the site recorded:
//       平台已收、站内未记 (platform_paid_site_unpaid)  money arrived, the site did not record it
//       站内已记、平台未收 (site_paid_platform_unpaid)  the site recorded money the gateway never got
//     USDT orders are listed for the chain scan (沿用链上扫描);
//   - payments confirmed during the episode, sub-orders the breaker paused, how long the unpaid-order
//     timeouts stood still, automatic rule hits and local breakers of the period.
// Read-only: nothing is confirmed or changed here (a lost Alipay callback is still picked up by the
import type { Ctx } from "../space-sdk";
import { PAYMENT_ADAPTERS, instanceInfo, loadInstance, paymentAdapterForMethod } from "../plugins/registry";
import type { InstanceInfo, PaymentQuery } from "../plugins/types";
import { auditRow, now, sq } from "./db";
import { currentEpisode, lastEpisode, type Episode } from "./breaker";
import { pausedMsBetween } from "./site_gate";
import { gatewayRefs } from "./gateway_refs";

export type ReconVerdict = "ok" | "platform_paid_site_unpaid" | "site_paid_platform_unpaid" | "unknown" | "usdt_chain";
export const VERDICT_LABELS: Record<ReconVerdict, string> = {
  ok: "一致", platform_paid_site_unpaid: "平台已收、站内未记", site_paid_platform_unpaid: "站内已记、平台未收", unknown: "查不到（要人工看）", usdt_chain: "USDT（链上扫描负责）",
};
export type ReconRow = { orderId: string; method: string; channel: string; instanceKey: string; siteStatus: string; sitePaid: boolean; siteAmount: string; platform: string; platformAmount: string; verdict: ReconVerdict; note: string };
export type ReconReport = {
  episodeId: number | null; from: number; to: number; generatedAt: number; by: string;
  counts: Record<ReconVerdict, number>;
  rows: ReconRow[];
  paymentsConfirmed: { count: number; amountYuan: number };
  breakerHolds: { created: number; stillOpen: number };
  timeouts: { pausedMinutes: number; expiredDuringPause: number };
  autoHits: { logged: number; alerted: number; pending: number; executed: number; cancelled: number };
  localBreakers: { tripped: number; stillOpen: number };
  truncated: boolean;
};
export type QueryFn = (adapterType: string, inst: InstanceInfo | null, orderId: string) => Promise<PaymentQuery>;
const defaultQuery = async (type: string, inst: InstanceInfo | null, orderId: string, refs: string[]): Promise<PaymentQuery> => {
  const a = PAYMENT_ADAPTERS[type];
  if (!a?.query) return { ok: false, reason: "no_query: 这个通道不能查单" };
  return a.query(inst, orderId, refs);
};

type OrderRow = { id: string; payment_method: string; payment_instance_key: string; status: string; payment_status: string; payable_yuan: number; gateway_payable: string; voided: number };
const SITE_PAID = new Set(["已支付", "已交付", "已退款"]);

/** The window a report covers: the episode (30 minutes before it, for payment pages opened just before). */
export function reconWindow(ctx: Ctx): { episode: Episode | null; from: number; to: number } {
  const ep = currentEpisode(ctx) ?? lastEpisode(ctx);
  if (!ep) return { episode: null, from: now() - 3600_000, to: now() };
  return { episode: ep, from: ep.started_at - 30 * 60_000, to: ep.ended_at ?? now() };
}

export async function runRecon(ctx: Ctx, opts: { by: string; query?: QueryFn; limit?: number; from?: number; to?: number }): Promise<ReconReport> {
  const w = reconWindow(ctx);
  const from = opts.from ?? w.from, to = opts.to ?? w.to;
  const limit = Math.max(1, Math.min(500, opts.limit ?? 200));
  const query: QueryFn = opts.query ?? ((type, inst, id) => defaultQuery(type, inst, id, gatewayRefs(ctx, id)));
  const db = sq(ctx);
  // a cart pays on its lead order: only leads (and single orders) are asked about
  const orders = db.query(
    `SELECT id, payment_method, payment_instance_key, status, payment_status, payable_yuan, gateway_payable, voided FROM orders o
      WHERE ((created_at BETWEEN ? AND ?) OR (paid_at BETWEEN ? AND ?) OR (updated_at BETWEEN ? AND ?))
        AND (o.cart_id IS NULL OR o.id = (SELECT lead_order_id FROM carts c WHERE c.id = o.cart_id))
      ORDER BY created_at LIMIT ?`).all(from, to, from, to, from, to, limit + 1) as OrderRow[];
  const truncated = orders.length > limit;
  const rows: ReconRow[] = [];
  const instCache = new Map<string, InstanceInfo | null>();
  for (const o of orders.slice(0, limit)) {
    const method = String(o.payment_method ?? "");
    const sitePaid = SITE_PAID.has(o.status) && o.payment_status === "已确认";
    const base = { orderId: o.id, method, instanceKey: o.payment_instance_key ?? "", siteStatus: `${o.status}/${o.payment_status}${o.voided ? "（已作废）" : ""}`, sitePaid, siteAmount: o.gateway_payable || String(o.payable_yuan) };
    if (/usdt/i.test(method)) { rows.push({ ...base, channel: "usdt", platform: "", platformAmount: "", verdict: "usdt_chain", note: "USDT 由链上扫描核对" }); continue; }
    const adapter = paymentAdapterForMethod(method);
    if (!adapter) continue; // manual proofs, wholesale balance, free orders: nothing to ask
    let inst: InstanceInfo | null = null;
    if (o.payment_instance_key) {
      if (!instCache.has(o.payment_instance_key)) {
        const row = await loadInstance(ctx, o.payment_instance_key);
        instCache.set(o.payment_instance_key, row && row.type === adapter.type ? instanceInfo(ctx, row) : null);
      }
      inst = instCache.get(o.payment_instance_key) ?? null;
    }
    let ans: PaymentQuery;
    try { ans = await query(adapter.type, inst, o.id); } catch (e) { ans = { ok: false, reason: `exception: ${e instanceof Error ? e.message : String(e)}` }; }
    if (!ans.ok) { rows.push({ ...base, channel: adapter.type, platform: "查询失败", platformAmount: "", verdict: "unknown", note: ans.reason.slice(0, 160) }); continue; }
    const verdict: ReconVerdict = ans.paid && !sitePaid ? "platform_paid_site_unpaid" : !ans.paid && sitePaid ? "site_paid_platform_unpaid" : "ok";
    const amountNote = ans.paid && sitePaid && ans.amount && base.siteAmount && Math.abs(Number(ans.amount) - Number(base.siteAmount)) > 0.01 ? `金额不一致：平台 ${ans.amount}，站内 ${base.siteAmount}` : "";
    rows.push({ ...base, channel: adapter.type, platform: ans.paid ? `已付（${ans.status}）` : `未付（${ans.status || "无"}）`, platformAmount: ans.amount, verdict: amountNote ? "unknown" : verdict, note: amountNote || (verdict === "platform_paid_site_unpaid" ? "钱到了但站内没记：核对后在订单页确认收款" : verdict === "site_paid_platform_unpaid" ? "站内记了已付但平台没收到：先别发货，查清楚" : "") });
  }
  const counts = { ok: 0, platform_paid_site_unpaid: 0, site_paid_platform_unpaid: 0, unknown: 0, usdt_chain: 0 } as Record<ReconVerdict, number>;
  for (const r of rows) counts[r.verdict]++;
  // order: the dangerous ones first
  const rank: Record<ReconVerdict, number> = { platform_paid_site_unpaid: 0, site_paid_platform_unpaid: 1, unknown: 2, usdt_chain: 3, ok: 4 };
  rows.sort((a, b) => rank[a.verdict] - rank[b.verdict]);

  const pay = db.query("SELECT COUNT(*) AS n, COALESCE(SUM(amount_fen), 0) AS fen FROM payments WHERE status = 'paid' AND paid_at BETWEEN ? AND ?").get(from, to) as { n: number; fen: number };
  const holds = db.query("SELECT COUNT(*) AS n, SUM(CASE WHEN released_at IS NULL THEN 1 ELSE 0 END) AS open FROM order_holds WHERE source = 'breaker' AND created_at BETWEEN ? AND ?").get(from, to) as { n: number; open: number | null };
  const expired = db.query("SELECT COUNT(*) AS n FROM payments WHERE status = 'pending' AND expires_at BETWEEN ? AND ?").get(from, to) as { n: number };
  const hits = db.query("SELECT outcome AS o, COUNT(*) AS n FROM breaker_rule_hits WHERE created_at BETWEEN ? AND ? GROUP BY outcome").all(from, to) as { o: string; n: number }[];
  const hit = (k: string) => hits.find((h) => h.o === k)?.n ?? 0;
  const locals = db.query("SELECT COUNT(*) AS n, SUM(CASE WHEN released_at IS NULL THEN 1 ELSE 0 END) AS open FROM circuit_breakers WHERE tripped_at BETWEEN ? AND ?").get(from, to) as { n: number; open: number | null };
  const report: ReconReport = {
    episodeId: w.episode?.id ?? null, from, to, generatedAt: now(), by: opts.by, counts, rows, truncated,
    paymentsConfirmed: { count: pay.n, amountYuan: Math.round(Number(pay.fen)) / 100 },
    breakerHolds: { created: holds.n, stillOpen: Number(holds.open ?? 0) },
    timeouts: { pausedMinutes: Math.round(pausedMsBetween(ctx, from, to) / 60_000), expiredDuringPause: expired.n },
    autoHits: { logged: hit("logged"), alerted: hit("alerted"), pending: hit("pending"), executed: hit("executed"), cancelled: hit("cancelled") },
    localBreakers: { tripped: locals.n, stillOpen: Number(locals.open ?? 0) },
  };
  if (w.episode && opts.from === undefined) {
    db.query("UPDATE breaker_episodes SET recon_json = ?, recon_at = ? WHERE id = ?").run(JSON.stringify(report), report.generatedAt, w.episode.id);
  }
  auditRow(ctx, opts.by, "breaker.recon_run", `episode:${w.episode?.id ?? "none"}`, { counts, rows: rows.length, truncated }, { operatorType: "owner", operatorId: opts.by });
  return report;
}

/** The last report of the current (or last) episode. */
export function storedRecon(ctx: Ctx): ReconReport | null {
  const ep = currentEpisode(ctx) ?? lastEpisode(ctx);
  if (!ep?.recon_json) return null;
  try { return JSON.parse(ep.recon_json) as ReconReport; } catch { return null; }
}
