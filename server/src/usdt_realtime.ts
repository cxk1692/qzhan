// USDT 实时链上核验——供 submitPaymentProof / submitGptPaymentProof 在用户
// 提交交易哈希后立即验证。逻辑与 starry-ai-ops/usdt_verify.py 及 actions.ts 内卡台
// 快速核验（adminQuickVerifyCard）的链上部分保持一致：
//   - 同一笔交易内转给收款地址的 USDT 金额之和 == 应收（容差是后台设置 usdt_amount_tolerance，默认 0.01，按各链精度换算成最小单位比较，避免 18 位小数精度丢失）
//   - 需要 >= requiredConfirmations 个确认
// 支持的链：
//   - Plasma（chain id 9745）：USDT0 0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb（6 位小数），
//     接受 Plasma USDT0 的非标准 Transfer topic 与标准 ERC20 Transfer topic
//   - BSC（chain id 56）：USDT 0x55d398326f99059ff775485246999027b3197955（18 位小数），
//     接受非标准 Transfer topic（与 Plasma USDT0 同 topic，链上实测）与标准 ERC20 Transfer topic
// 注意：实时路径只核验当前收款地址；付到旧地址的交易不自动确认，留给巡查/人工处理。

import { USDT_CHAINS } from "./chain/constants";

export type UsdtVerifyState =
  | "MATCH"
  | "NOT_FOUND"
  | "ONCHAIN_FAILED"
  | "NOT_FINALIZED"
  | "AMOUNT_MISMATCH"
  | "RPC_ERROR"
  | "TIMEOUT"
  | "STALE_TRANSACTION";

export interface UsdtVerifyResult {
  state: UsdtVerifyState;
  ok: boolean;
  reason: string;
  amountReceived: number;
  expected: number;
  confirmations: number;
  matchedAddress: string;
}

export type UsdtChain = "plasma" | "bsc";

export interface UsdtChainConfig {
  chain: UsdtChain;
  chainId: number;
  label: string;
  rpcs: string[];
  contract: string;
  decimals: number;
  transferTopics: Set<string>;
  defaultConfirmations: number;
}

// keccak256("Transfer(address,address,uint256)"). Plasma's USDT0 emits this
// standard topic. (An earlier value here was a malformed 62-hex string.)
export const STANDARD_ERC20_TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export const PLASMA_CONFIG: UsdtChainConfig = {
  chain: "plasma",
  chainId: 9745,
  label: "Plasma",
  rpcs: [...USDT_CHAINS.plasma.sources.a, ...USDT_CHAINS.plasma.sources.b], // one list of nodes, chain/constants.ts (第 8 次核对 B)
  contract: "0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb",
  decimals: 6,
  transferTopics: new Set([
    STANDARD_ERC20_TRANSFER_TOPIC, // 标准 ERC20 Transfer（Plasma USDT0 使用的就是它）
  ]),
  defaultConfirmations: 5,
};

export const BSC_CONFIG: UsdtChainConfig = {
  chain: "bsc",
  chainId: 56,
  label: "BSC",
  rpcs: [...USDT_CHAINS.bsc.sources.a, ...USDT_CHAINS.bsc.sources.b],
  contract: "0x55d398326f99059ff775485246999027b3197955",
  decimals: 18,
  transferTopics: new Set([
    STANDARD_ERC20_TRANSFER_TOPIC, // 标准 ERC20 Transfer
  ]),
  defaultConfirmations: 15, // BSC 出块约 3s，15 个确认约 45s
};

export function getChainConfig(chain: UsdtChain): UsdtChainConfig {
  return chain === "bsc" ? BSC_CONFIG : PLASMA_CONFIG;
}

// 兼容旧导出（Plasma 默认值）
export const PLASMA_RPCS = PLASMA_CONFIG.rpcs;
export const USDT0_CONTRACT = PLASMA_CONFIG.contract;
export const USDT0_DECIMALS = PLASMA_CONFIG.decimals;

/**
 * 把前端/用户传入的 network 参数归一化成 "plasma" | "bsc"。
 * 接受：plasma / Plasma / Plasma 网络 / bsc / BSC / "BSC 网络" / bnb / "BNB Chain" 等。
 * 无法识别时回退到 Plasma（向后兼容）。
 */
export function normalizeChain(input: unknown): UsdtChain {
  const s = String(input ?? "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/网络/g, "");
  if (s.includes("bsc") || s.includes("bnb") || s.includes("binance")) return "bsc";
  return "plasma";
}

export function isTxidFormat(s: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test((s ?? "").trim());
}

type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;

const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

async function chainRpc(
  rpcs: string[],
  method: string,
  params: unknown[],
  perCallTimeoutMs: number,
  fetchImpl: FetchImpl,
): Promise<any> {
  let lastErr: unknown = null;
  for (const url of rpcs) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), perCallTimeoutMs);
      try {
        const res = await fetchImpl(url, {
          method: "POST",
          // rpc.plasma.to drops requests without a browser User-Agent
          // (root cause of the intermittent RPC_ERROR).
          headers: { "Content-Type": "application/json", "User-Agent": BROWSER_UA },
          body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
          signal: ctl.signal,
        });
        if (!res.ok) throw new Error(`http ${res.status}`);
        const data: any = await res.json();
        // JSON-RPC 错误（如免费套餐不支持该链）也视为该节点不可用，换下一个 RPC
        if (data && data.error) throw new Error(`rpc error ${data.error.code}: ${data.error.message}`);
        return data;
      } finally {
        clearTimeout(timer);
      }
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function verifyUsdtOnChain(
  txid: string,
  expectedUsdt: number,
  toAddr: string,
  requiredConf = 5,
  // toleranceUsdt (2026-10-22, USDT plan §0): the admin setting usdt_amount_tolerance, default 0.01
  opts: { perCallTimeoutMs?: number; fetchImpl?: FetchImpl; chain?: UsdtChain | string; minTxTimeSec?: number; maxTxAgeSec?: number; toleranceUsdt?: number } = {},
): Promise<UsdtVerifyResult> {
  const cfg = getChainConfig(normalizeChain(opts.chain));
  const perCallTimeoutMs = opts.perCallTimeoutMs ?? 8000;
  const fetchImpl: FetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  const to = toAddr.toLowerCase();
  const base = {
    expected: expectedUsdt,
    amountReceived: 0,
    confirmations: -1,
    matchedAddress: toAddr,
  };

  let receipt: any = null;
  try {
    receipt = (await chainRpc(cfg.rpcs, "eth_getTransactionReceipt", [txid], perCallTimeoutMs, fetchImpl))?.result ?? null;
  } catch (e) {
    return { ...base, state: "RPC_ERROR", ok: false, reason: `${cfg.label} RPC 不可用: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!receipt) {
    return { ...base, state: "NOT_FOUND", ok: false, reason: "链上未找到该交易（可能未上链或哈希错误）" };
  }
  if (receipt.status !== "0x1") {
    return { ...base, state: "ONCHAIN_FAILED", ok: false, reason: "该交易在链上执行失败" };
  }

  // 2026-10-19 防重放攻击：校验交易区块时间戳
  // 攻击者曾用几个月前的真实交易哈希重复提交（a@sigmang.dpdns.org 案，损失 ¥260）
  // 要求：交易时间必须晚于订单创建时间，且不能超过 maxTxAgeSec（默认 1 小时）
  if (opts.minTxTimeSec != null || opts.maxTxAgeSec != null) {
    try {
      const blockNum = receipt.blockNumber;
      const blockData = (await chainRpc(cfg.rpcs, "eth_getBlockByNumber", [blockNum, false], perCallTimeoutMs, fetchImpl))?.result ?? null;
      const blockTimeSec = blockData?.timestamp ? parseInt(blockData.timestamp, 16) : 0;
      // 2026-10-22 (USDT plan §0): no block time, no confirmation. It used to fall through
      // (fail-open), so a replayed old hash passed whenever the block query hiccupped.
      if (!(blockTimeSec > 0)) {
        return { ...base, state: "RPC_ERROR", ok: false, reason: `${cfg.label} 查不到交易的区块时间，稍后由巡查重试` };
      }
      if (opts.minTxTimeSec != null && blockTimeSec < opts.minTxTimeSec) {
        return { ...base, state: "STALE_TRANSACTION", ok: false, reason: `交易时间早于订单创建时间（疑似重放攻击），已拒绝` };
      }
      if (opts.maxTxAgeSec != null) {
        const nowSec = Math.floor(Date.now() / 1000);
        if (nowSec - blockTimeSec > opts.maxTxAgeSec) {
          return { ...base, state: "STALE_TRANSACTION", ok: false, reason: `交易距今超过 ${Math.floor(opts.maxTxAgeSec / 3600)} 小时（疑似重放攻击），已拒绝` };
        }
      }
    } catch (e) {
      return { ...base, state: "RPC_ERROR", ok: false, reason: `${cfg.label} 区块查询失败: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  // 按各链精度换算成最小单位，用 BigInt 比较（BSC 18 位小数下 Number 会丢精度）
  const factor = 10n ** BigInt(cfg.decimals);
  const factorNum = Number(factor);
  let receivedWei = 0n;
  for (const log of receipt.logs ?? []) {
    const topics: string[] = log.topics ?? [];
    if (
      (log.address ?? "").toLowerCase() === cfg.contract &&
      topics.length >= 3 &&
      cfg.transferTopics.has((topics[0] ?? "").toLowerCase())
    ) {
      if (("0x" + topics[2].slice(-40)).toLowerCase() === to) {
        receivedWei += BigInt(log.data ?? "0x0");
      }
    }
  }
  const received = Number(receivedWei) / factorNum;
  const expectedWei = BigInt(Math.round(expectedUsdt * factorNum));
  // 2026-10-22 (USDT plan §0): a fixed admin tolerance (default 0.01 USDT) instead of max(0.02, 0.5%),
  // under which a 1000 USDT order short by 5 USDT still counted as paid
  const toleranceUsdt = Number.isFinite(opts.toleranceUsdt) && (opts.toleranceUsdt as number) >= 0 ? (opts.toleranceUsdt as number) : 0.01;
  const toleranceWei = BigInt(Math.round(toleranceUsdt * factorNum));

  let confirmations = -1;
  try {
    const latest = parseInt((await chainRpc(cfg.rpcs, "eth_blockNumber", [], perCallTimeoutMs, fetchImpl)).result ?? "0x0", 16);
    confirmations = latest - parseInt(receipt.blockNumber ?? "0x0", 16);
  } catch {
    /* keep -1 */
  }

  const withAmounts = { ...base, amountReceived: Math.round(received * 1e6) / 1e6, confirmations };
  if (receivedWei <= 0n) {
    return { ...withAmounts, state: "AMOUNT_MISMATCH", ok: false, reason: "该交易中没有转给收款地址的 USDT" };
  }
  const diffWei = receivedWei > expectedWei ? receivedWei - expectedWei : expectedWei - receivedWei;
  if (diffWei > toleranceWei) {
    return { ...withAmounts, state: "AMOUNT_MISMATCH", ok: false, reason: `到账 ${withAmounts.amountReceived} vs 应收 ${expectedUsdt}` };
  }
  if (confirmations < requiredConf) {
    return { ...withAmounts, state: "NOT_FINALIZED", ok: false, reason: `确认数 ${confirmations}，需要 ${requiredConf}，稍后由巡查跟进` };
  }
  return { ...withAmounts, state: "MATCH", ok: true, reason: "链上核验通过" };
}

// 给 Promise 加总超时；超时后返回 onTimeout() 的值（底层请求继续跑完，但调用方不再等）。
export function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutP = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(onTimeout()), ms);
  });
  const wrapped = p.then(
    (v) => {
      if (timer) clearTimeout(timer);
      return v;
    },
    (e) => {
      if (timer) clearTimeout(timer);
      throw e;
    },
  );
  return Promise.race([wrapped, timeoutP]);
}
