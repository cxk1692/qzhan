// USDT 聚合收款 · 市场价护栏 (清单第 2 节): every 10 minutes the USDT/CNY buy
// price on OKX C2C and Binance C2C (what a customer pays for 1 USDT). When
// usdt_rate_guard_pct % against the reference, Telegram. Alert only: the price
// is never changed automatically. A source that does not answer is skipped.
import type { Ctx } from "../space-sdk";
import { auditRow, now } from "../core/db";
import { settingValue } from "../core/settings_registry";
import { stateGet, stateSet } from "../core/job_state";
import { emit as emitAlert } from "../core/alerts";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (url, init) => fetch(url, init);
/** Tests: fake exchanges. */
export function setRateFetch(f: FetchLike | null): void {
  fetchImpl = f ?? ((url, init) => fetch(url, init));
}

const median = (xs: number[]) => {
  const s = xs.filter((x) => x > 0 && Number.isFinite(x)).sort((a, b) => a - b).slice(0, 5);
  if (s.length === 0) return 0;
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};

async function okx(): Promise<number> {
  const r = await fetchImpl("https://www.okx.com/v3/c2c/tradingOrders/books?quoteCurrency=cny&baseCurrency=usdt&side=sell&paymentMethod=all&userType=all", { signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" } });
  if (!r.ok) throw new Error(`okx http ${r.status}`);
  const j = (await r.json()) as { data?: { sell?: { price?: string }[] } };
  return median((j.data?.sell ?? []).map((x) => Number(x.price)));
}
async function binance(): Promise<number> {
  const r = await fetchImpl("https://p2p.binance.com/bapi/c2c/v2/friendly/c2c/adv/search", {
    method: "POST", signal: AbortSignal.timeout(10_000), headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ fiat: "CNY", asset: "USDT", tradeType: "BUY", page: 1, rows: 10, payTypes: [] }),
  });
  if (!r.ok) throw new Error(`binance http ${r.status}`);
  const j = (await r.json()) as { data?: { adv?: { price?: string } }[] };
  return median((j.data ?? []).map((x) => Number(x.adv?.price)));
}

export type RateReference = { okx: number; binance: number; ours: number; reference: number; diffPct: number; at: number; alerted: boolean };
export function lastReference(ctx: Ctx): RateReference | null {
  try { const v = JSON.parse(stateGet(ctx, "usdt_rate_reference", "")) as RateReference; return v && v.at ? v : null; } catch { return null; }
}

export async function rateGuardTick(ctx: Ctx): Promise<RateReference | null> {
  const [a, b] = await Promise.all([okx().catch(() => 0), binance().catch(() => 0)]);
  const refs = [a, b].filter((x) => x > 0);
  if (refs.length === 0) return null; // 取不到就跳过
  const ours = Number(settingValue(ctx, "global_usdt_rate")) || 0;
  // the most favourable reference for the shop: alert only when even that one is beaten by more than X %
  const reference = Math.max(...refs);
  const diffPct = reference > 0 && ours > 0 ? ((ours - reference) / reference) * 100 : 0;
  const limit = Number(settingValue(ctx, "usdt_rate_guard_pct")) || 2;
  const alerted = diffPct > limit;
  const out: RateReference = { okx: a, binance: b, ours, reference, diffPct: Math.round(diffPct * 100) / 100, at: now(), alerted };
  stateSet(ctx, "usdt_rate_reference", JSON.stringify(out));
  if (alerted) {
    auditRow(ctx, "system", "usdt.rate_guard", "global_usdt_rate", out, { operatorType: "system" });
    await emitAlert(ctx, "usdt_rate_guard", { subject: `【AI基地】USDT 汇率比市场价对你不利 ${out.diffPct}%`, body: `你的汇率 ${ours}，市场参考价 ${reference}（OKX ${a || "取不到"}，币安 ${b || "取不到"}）。\n顾客按你的汇率付的 USDT 比市场少 ${out.diffPct}%（提醒线 ${limit}%）。只是提醒，没有自动改价。` });
  }
  return out;
}
