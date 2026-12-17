// USDT (Plasma) jobs, ported from the Muse-side Python scripts:
//   scanPlasmaDeposits  ← starry-ai-ops/scan_plasma_deposits.py
//   patrolUsdtProofs    ← starry-ai-ops/patrol_usdt_v2.py
// Both only ever confirm through adminVerifyProof after an on-chain re-check,
// so the server's replay protection (stale tx, 1 h window, hash uniqueness)
// still applies. Anything ambiguous is left for manual review.
import { PLASMA_CONFIG, verifyUsdtOnChain } from "../usdt_realtime";
import { callAction, getSetting, loadState, saveState, now } from "./runtime";

const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const MIN_CONFIRMATIONS = 5;
const BLOCKS_PER_MIN = 60; // Plasma ~1 s blocks
const FIRST_RUN_WINDOW = 25 * BLOCKS_PER_MIN;
const OVERLAP = 5 * BLOCKS_PER_MIN;
const CHUNK = 1000;
const MAX_SEEN = 2000;
const ANOMALY_TRIP = 3;

// Superseded receiving addresses: detection only, never auto-confirm.
const RETIRED_ADDRS = [
  "0x1d659c8dc2dcf75098fe82e7110a23b0d71e15e6",
  "0x8db4e536a75c4ce6652ad8315e2dd9059f8de242",
];

export async function rpc(method: string, params: unknown[]): Promise<any> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const url of PLASMA_CONFIG.rpcs) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": BROWSER_UA },
          body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) throw new Error(`http ${res.status}`);
        const data: any = await res.json();
        if (data?.error) throw new Error(`rpc error ${data.error.code}: ${data.error.message}`);
        return data.result;
      } catch (e) {
        lastErr = e;
      }
    }
    await Bun.sleep(2000 * (attempt + 1));
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

type Proof = { id: number; orderId: string; txid: string; amountUsdt: string; status: string };

async function pendingProofs(limit: number): Promise<Proof[]> {
  const d = await callAction<{ ok: boolean; reason: string; proofs: Proof[] }>("adminListPaymentProofs", {});
  if (!d.ok) throw new Error(`adminListPaymentProofs: ${d.reason}`);
  return d.proofs.filter((p) => p.status === "待核验").slice(0, limit);
}

function receivingAddress(): string {
  return getSetting("usdt_address", "").trim().toLowerCase();
}

async function confirmProof(proofId: number, address: string, amount: number, confirmations: number, note: string) {
  return callAction<{ ok: boolean; reason: string }>("adminVerifyProof", {
    proofId,
    actualNetwork: "Plasma",
    actualAddress: address,
    actualAmountUsdt: String(amount),
    actualConfirmations: confirmations,
    disposition: "confirm",
    note,
    secondConfirm: true,
    auto: true, // the server leaves a payment that more than one unpaid order could own to a person (actions.ts usdtSameAmountOrders)
  });
}

export type JobResult = { status: "ok" | "noop" | "warn" | "error"; summary: string; detail?: Record<string, unknown> };

// ---------------------------------------------------------------------------

type ScanState = { cursor: number | null; seen: string[] };

export async function scanPlasmaDeposits(): Promise<JobResult> {
  const addr = receivingAddress();
  if (!addr) return { status: "warn", summary: "未配置 usdt_address，跳过扫链" };
  // Amount tolerance for matching a deposit to a pending proof. Amounts are
  // unique to 6 decimals (random per-order rate), so a tight default is safe:
  // a wider match only risks confirming the wrong order.
  const tolerance = Number(getSetting("usdt_scan_match_tolerance", "0.01")) || 0.01;

  const state = loadState<ScanState>("plasma_scan", { cursor: null, seen: [] });
  const latest = parseInt(await rpc("eth_blockNumber", []), 16);
  const toBlock = latest - MIN_CONFIRMATIONS;
  const fromBlock = state.cursor === null ? Math.max(0, toBlock - FIRST_RUN_WINDOW) : Math.max(0, state.cursor - OVERLAP);
  if (fromBlock > toBlock) return { status: "noop", summary: "没有新区块" };

  const toTopic = "0x000000000000000000000000" + addr.slice(2);
  const deposits: { txid: string; amount: number; block: number }[] = [];
  for (let start = fromBlock; start <= toBlock; start += CHUNK) {
    const end = Math.min(start + CHUNK - 1, toBlock);
    const logs: any[] = await rpc("eth_getLogs", [
      {
        fromBlock: "0x" + start.toString(16),
        toBlock: "0x" + end.toString(16),
        address: PLASMA_CONFIG.contract,
        topics: [TRANSFER_TOPIC, null, toTopic],
      },
    ]);
    for (const log of logs ?? []) {
      const raw = BigInt(log.data);
      deposits.push({
        txid: String(log.transactionHash).toLowerCase(),
        amount: Number(raw) / 10 ** PLASMA_CONFIG.decimals,
        block: parseInt(log.blockNumber, 16),
      });
    }
  }

  const seen = new Set(state.seen.map((s) => s.toLowerCase()));
  const fresh = deposits.filter((d) => !seen.has(d.txid));
  const outcome = { scanned: deposits.length, fresh: fresh.length, confirmed: 0, manual: 0, failed: 0, notes: [] as string[] };

  if (fresh.length > 0) {
    const proofs = await pendingProofs(50);
    for (const dep of fresh) {
      const cands = proofs.filter((p) => Math.abs(Number(p.amountUsdt) - dep.amount) <= tolerance);
      const tag = `${dep.amount.toFixed(6)} USDT ${dep.txid.slice(0, 14)}…`;
      if (cands.length !== 1) {
        outcome.manual++;
        outcome.notes.push(`${tag}：匹配到 ${cands.length} 个待核验单，留人工`);
        continue;
      }
      const proof = cands[0]!;
      const check = await verifyUsdtOnChain(dep.txid, Number(proof.amountUsdt), addr, MIN_CONFIRMATIONS, { chain: "plasma" });
      if (check.state !== "MATCH") {
        outcome.manual++;
        outcome.notes.push(`${tag}：链上复核 ${check.state}，留人工`);
        continue;
      }
      const kind = proof.txid?.trim().toLowerCase() === dep.txid ? "txid" : "amount";
      const r = await confirmProof(proof.id, addr, check.amountReceived, check.confirmations, `deposit-scanner auto-match (${kind}): ${dep.txid}`);
      if (r.ok) {
        outcome.confirmed++;
        outcome.notes.push(`${tag} → 订单 ${proof.orderId} 已确认`);
      } else {
        outcome.failed++;
        outcome.notes.push(`${tag} → 订单 ${proof.orderId} 确认失败：${r.reason}`);
      }
    }
  }

  // Advance the cursor only after a fully successful scan.
  for (const d of deposits) seen.add(d.txid);
  saveState("plasma_scan", { cursor: toBlock, seen: [...seen].slice(-MAX_SEEN) });

  const summary = `区块 ${fromBlock}..${toBlock}：入账 ${outcome.scanned} 笔，新 ${outcome.fresh}，确认 ${outcome.confirmed}，留人工 ${outcome.manual}，失败 ${outcome.failed}`;
  const status = outcome.failed > 0 || outcome.manual > 0 ? "warn" : outcome.fresh > 0 ? "ok" : "noop";
  return { status, summary, detail: outcome };
}

// ---------------------------------------------------------------------------

type PatrolState = { tripped: boolean; reason: string; trippedAt: number | null; consecutiveAnomalies: number };
const PATROL_DEFAULT: PatrolState = { tripped: false, reason: "", trippedAt: null, consecutiveAnomalies: 0 };

export function usdtPatrolBreaker(): PatrolState {
  return loadState<PatrolState>("usdt_patrol", PATROL_DEFAULT);
}

export async function patrolUsdtProofs(): Promise<JobResult> {
  const state = usdtPatrolBreaker();
  if (state.tripped) {
    return { status: "warn", summary: `熔断中（${state.reason}），只读不确认，等你在后台复位`, detail: { breaker: state } };
  }
  const addr = receivingAddress();
  if (!addr) return { status: "warn", summary: "未配置 usdt_address，跳过巡查" };

  let proofs: Proof[];
  try {
    proofs = await pendingProofs(20);
  } catch (e) {
    state.consecutiveAnomalies++;
    if (state.consecutiveAnomalies >= ANOMALY_TRIP) Object.assign(state, { tripped: true, reason: "api_error", trippedAt: now() });
    saveState("usdt_patrol", state);
    throw e;
  }

  const out = { verified: 0, skipped: 0, anomalies: 0, retired: 0, notes: [] as string[] };
  for (const p of proofs) {
    const txid = (p.txid ?? "").trim();
    const expected = Number(p.amountUsdt);
    if (!txid || txid.startsWith("0xverifytxid") || !(expected > 0)) {
      out.skipped++;
      continue;
    }
    let check;
    try {
      check = await verifyUsdtOnChain(txid, expected, addr, MIN_CONFIRMATIONS, { chain: "plasma" });
    } catch (e) {
      out.anomalies++;
      out.notes.push(`凭证 ${p.id}：核验出错 ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (check.state === "MATCH") {
      const r = await confirmProof(p.id, addr, check.amountReceived, check.confirmations, `auto-verified on-chain: ${check.confirmations} confirmations`);
      if (r.ok) {
        out.verified++;
        state.consecutiveAnomalies = 0;
        out.notes.push(`订单 ${p.orderId} 已自动确认`);
      } else {
        out.anomalies++;
        out.notes.push(`订单 ${p.orderId} 确认接口失败：${r.reason}`);
      }
      continue;
    }
    let hitOld = "";
    for (const old of RETIRED_ADDRS) {
      if (old === addr) continue;
      const r2 = await verifyUsdtOnChain(txid, expected, old, MIN_CONFIRMATIONS, { chain: "plasma" }).catch(() => null);
      if (r2?.state === "MATCH") {
        hitOld = old;
        break;
      }
    }
    if (hitOld) {
      out.retired++;
      out.notes.push(`订单 ${p.orderId}：客户转到了已停用的旧地址 ${hitOld.slice(0, 10)}…，需人工处理`);
    } else {
      out.skipped++;
    }
  }

  if (out.anomalies > 0) {
    state.consecutiveAnomalies += out.anomalies;
    if (state.consecutiveAnomalies >= ANOMALY_TRIP) Object.assign(state, { tripped: true, reason: `${out.anomalies} anomalies`, trippedAt: now() });
  }
  saveState("usdt_patrol", state);

  const summary = `待核验 ${proofs.length}：确认 ${out.verified}，留人工 ${out.skipped}，异常 ${out.anomalies}，旧地址 ${out.retired}${state.tripped ? "，已熔断" : ""}`;
  const status = state.tripped || out.anomalies > 0 || out.retired > 0 ? "warn" : out.verified > 0 ? "ok" : "noop";
  return { status, summary, detail: { ...out, breaker: state } };
}
