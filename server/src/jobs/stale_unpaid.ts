// Auto-cancel orders left unpaid for more than `unpaid_order_cancel_hours`
//
// An order is only cancelled when ALL of these hold:
//   - status 已提交, payment 待核验, not voided, older than the limit
//   - no payment proof of any kind was submitted for it
//   - for USDT orders: no Plasma deposit to our address with a matching
//     amount (±0.05 USDT) since before the oldest candidate was placed
// Anything uncertain is left alone. BSC payments are only ever confirmed by
// hand with a submitted proof, so such orders are already excluded above.
//
// Deposits are indexed incrementally in job_state "usdt_deposit_index"; until
// the index has caught up with the chain head, nothing is cancelled.
import { PLASMA_CONFIG } from "../usdt_realtime";
import { callAction, ctx, getSetting, loadState, now, saveState, sqlite } from "./runtime";
import { rpc, TRANSFER_TOPIC, type JobResult } from "./usdt";
import { timeoutsPaused } from "../core/cancel";
import { engineKeepReason, engineOn } from "../chain/engine";

async function cancelWithEngine(list: Candidate[], hours: number): Promise<JobResult> {
  let cancelled = 0, keptPaidLike = 0, keptUncovered = 0;
  const notes: string[] = [];
  for (const c of list) {
    if (cancelled >= MAX_CANCELS_PER_RUN) break;
    let checked = "no proof submitted";
    if (isUsdt(c)) {
      const why = engineKeepReason(ctx, { kind: "order", id: c.id });
      if (why === "uncovered") { keptUncovered++; continue; }
      if (why) { keptPaidLike++; notes.push(`${c.id}：${why}，保留给人工核对`); continue; }
      checked = "no proof; the USDT engine saw no deposit for it on any chain";
    }
    const r = await callAction<{ ok: boolean; reason: string }>("cancelStaleUnpaidOrder", { orderId: c.id, hours, checked });
    if (r.ok) cancelled++;
  }
  const summary = `超过 ${hours} 小时未付款 ${list.length} 单：取消 ${cancelled}` + (keptPaidLike ? `，疑似已付保留 ${keptPaidLike}` : "") + (keptUncovered ? `，链上扫描没跟上暂留 ${keptUncovered}` : "");
  return { status: keptPaidLike > 0 ? "warn" : cancelled > 0 ? "ok" : "noop", summary, detail: { cancelled, keptPaidLike, keptUncovered, notes } };
}

const CHUNK = 1000; // blocks per eth_getLogs call
const MAX_CHUNKS_PER_RUN = 300; // ≈ 3.5 days of Plasma blocks per run
const MIN_CONFIRMATIONS = 5;
const AMOUNT_MATCH = 0.05; // wide on purpose: a false match only means "don't cancel"
const KEEP_DAYS = 45;
const MAX_CANCELS_PER_RUN = 200;

type Deposit = { txid: string; amount: number; block: number; at: number };
type Index = { fromBlock: number | null; fromTime: number | null; cursor: number | null; deposits: Deposit[] };

type Candidate = { id: string; created_at: number; payment_method: string; usdt_amount: string | null; payable_yuan: number };

function candidates(hours: number): Candidate[] {
  const cutoff = now() - hours * 3600 * 1000;
  return sqlite
    .query(
      `SELECT o.id, o.created_at, o.payment_method, o.usdt_amount, o.payable_yuan
         FROM orders o
        WHERE o.status = '已提交' AND o.payment_status = '待核验' AND o.voided = 0
          AND o.created_at < ?
          AND COALESCE(TRIM(o.payment_proof), '') = ''
          AND NOT EXISTS (SELECT 1 FROM payment_proofs p WHERE p.order_id = o.id)
        ORDER BY o.created_at`,
    )
    .all(cutoff) as Candidate[];
}

const isUsdt = (c: Candidate) => /usdt/i.test(c.payment_method) || Number(c.usdt_amount ?? 0) > 0;

/**
 * 第 14 次核对 M (2026-11-19): every address a checkout may have shown for USDT (usdtPayTo in actions.ts: the USDT method's networks,
 * its own address, usdt_address; the realtime check also takes usdt_bsc_address; 「USDT 收款」 rows when nothing else is set). The scan
 * below reads only the Plasma usdt_address, so an order is only ever "checked on-chain" when nothing else could have been paid to.
 */
export function usdtPayToAddresses(): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => { const a = String(v ?? "").trim().toLowerCase(); if (a) out.add(a); };
  try {
    const row = sqlite.query("SELECT config_json FROM payment_methods WHERE method_key = 'usdt' LIMIT 1").get() as { config_json: string | null } | null;
    const cfg = (JSON.parse(row?.config_json || "{}") ?? {}) as { address?: unknown; networks?: Record<string, { address?: unknown } | null> };
    for (const n of Object.values(cfg.networks ?? {})) add(n?.address);
    add(cfg.address);
  } catch { /* a broken config counts as empty */ }
  add(getSetting("usdt_address", ""));
  add(getSetting("usdt_bsc_address", ""));
  try {
    for (const r of sqlite.query("SELECT address FROM usdt_addresses WHERE status = 'active'").all() as { address: string }[]) add(r.address);
  } catch { /* no 「USDT 收款」 table yet */ }
  return [...out];
}

export async function cancelStaleUnpaid(): Promise<JobResult> {
  // 地基 B: no timeout cancels while the site is closed (maintenance / breaker); the clock resumes after
  if (timeoutsPaused()) return { status: "noop", summary: "网站维护或熔断中，超时取消暂停" };
  const hours = Number(getSetting("unpaid_order_cancel_hours", "24")) || 24;
  const list = candidates(hours);
  // USDT 聚合收款 (phase5-usdt.md): with the new engine on, its own deposit records are the on-chain check
  if (engineOn(ctx)) return cancelWithEngine(list, hours);
  const addr = getSetting("usdt_address", "").trim().toLowerCase();
  const index = loadState<Index>("usdt_deposit_index", { fromBlock: null, fromTime: null, cursor: null, deposits: [] });

  // ---- bring the deposit index up to the chain head --------------------
  // 2026-11-14: only with a Plasma address. Without one no USDT order is ever covered (kept below), so the chain has nothing to
  // tell: most hosted shops (BBpay, or USDT addresses in 「USDT 收款」 with the engine off) would otherwise fail the whole run on a
  // node that is down or out of reach, and their other unpaid orders would never be cancelled either.
  let caughtUp = false;
  let chunks = 0;
  if (addr) {
    const head = parseInt(await rpc("eth_blockNumber", []), 16) - MIN_CONFIRMATIONS;
    const oldestUsdt = list.find(isUsdt);
    if (index.cursor === null) {
      // Measure the real block rate instead of assuming one: a wrong guess
      // could leave old orders outside the scanned range.
      const blockTime = async (n: number) => parseInt((await rpc("eth_getBlockByNumber", ["0x" + n.toString(16), false])).timestamp, 16) * 1000;
      const sample = 20_000;
      const tHead = await blockTime(head);
      const perMs = sample / Math.max(1, tHead - (await blockTime(head - sample)));
      const wantFrom = (oldestUsdt ? oldestUsdt.created_at : now()) - 2 * 3600 * 1000; // 2 h before the oldest order
      index.fromBlock = Math.max(0, head - Math.ceil((tHead - wantFrom) * perMs * 1.1));
      index.fromTime = await blockTime(index.fromBlock);
      index.cursor = index.fromBlock - 1;
    }
    const toTopic = "0x000000000000000000000000" + addr.slice(2);
    while (index.cursor! < head && chunks < MAX_CHUNKS_PER_RUN) {
      const start = index.cursor! + 1;
      const end = Math.min(start + CHUNK - 1, head);
      const logs: any[] = await rpc("eth_getLogs", [
        { fromBlock: "0x" + start.toString(16), toBlock: "0x" + end.toString(16), address: PLASMA_CONFIG.contract, topics: [TRANSFER_TOPIC, null, toTopic] },
      ]);
      for (const l of logs ?? []) {
        index.deposits.push({ txid: String(l.transactionHash).toLowerCase(), amount: Number(BigInt(l.data)) / 10 ** PLASMA_CONFIG.decimals, block: parseInt(l.blockNumber, 16), at: now() });
      }
      index.cursor = end;
      chunks++;
    }
    index.deposits = index.deposits.filter((d) => now() - d.at < KEEP_DAYS * 86400_000);
    saveState("usdt_deposit_index", index);
    caughtUp = index.cursor! >= head - 600; // within ~10 minutes of the head
  }
  // An order is covered only if the index started at least 1 h before it was placed.
  const coveredSince = (index.fromTime ?? Number.MAX_SAFE_INTEGER) + 3600 * 1000;
  // 第 14 次核对 M: a customer may have been shown another address (a BSC network, the method's own address, 「USDT 收款」): the Plasma scan
  // can't say they didn't pay there, so no USDT order is cancelled until the scanned address is the only one
  const onlyScanned = !!addr && usdtPayToAddresses().every((a) => a === addr);

  let cancelled = 0;
  let keptPaidLike = 0;
  let keptUncovered = 0;
  const notes: string[] = [];
  for (const c of list) {
    if (cancelled >= MAX_CANCELS_PER_RUN) break;
    let checked = "no proof submitted";
    if (isUsdt(c)) {
      const covered = caughtUp && onlyScanned && c.created_at > coveredSince;
      if (!covered) {
        keptUncovered++;
        continue;
      }
      const want = Number(c.usdt_amount ?? 0);
      const hit = want > 0 && index.deposits.find((d) => Math.abs(d.amount - want) <= AMOUNT_MATCH);
      if (hit) {
        keptPaidLike++;
        notes.push(`${c.id}：链上有金额相近的入账 ${hit.amount} USDT（${hit.txid.slice(0, 12)}…），保留给人工核对`);
        continue;
      }
      checked = `no proof; no Plasma deposit within ±${AMOUNT_MATCH} of ${want} USDT`;
    }
    const r = await callAction<{ ok: boolean; reason: string }>("cancelStaleUnpaidOrder", { orderId: c.id, hours, checked });
    if (r.ok) cancelled++;
  }

  const summary =
    `超过 ${hours} 小时未付款 ${list.length} 单：取消 ${cancelled}` +
    (keptPaidLike ? `，疑似已付保留 ${keptPaidLike}` : "") +
    (keptUncovered ? `，链上记录未扫完暂留 ${keptUncovered}` : "") +
    (chunks ? `（本轮扫链 ${chunks} 段）` : "");
  const status = keptPaidLike > 0 ? "warn" : cancelled > 0 ? "ok" : "noop";
  return { status, summary, detail: { cancelled, keptPaidLike, keptUncovered, chunks, notes } };
}
