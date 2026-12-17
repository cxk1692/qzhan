// USDT 聚合收款 · 统一接口 (清单第 1 节):
//   listIncoming(chain, addresses, fromBlock, toBlock)  USDT transfers into our addresses
//   getTransfer(chain, txid, source)                    one transaction's USDT transfers (+ block time)
//   finalizedHeight(chain, minConfirmations)            the highest block a deposit may be in to count
// Every chain of this phase is EVM (evm.ts). A non-EVM chain later (TRC20,
// Solana, TON) adds an adapter with the same three functions and a key in
// constants.ts; the engine does not change.
import { USDT_CHAINS, sourceUrls, type ChainKey } from "./constants";
import { EvmSource, RpcError, type Receipt, type Transfer } from "./evm";

export { RpcError, setRpcTransport, type Transfer } from "./evm";

export function source(chain: ChainKey, which: "a" | "b" = "a"): EvmSource {
  // per-request timeout: 10 s; SA_CHAIN_RPC_TIMEOUT_MS overrides (tests, a slow paid node)
  const timeout = Number(process.env.SA_CHAIN_RPC_TIMEOUT_MS) > 0 ? Number(process.env.SA_CHAIN_RPC_TIMEOUT_MS) : 10_000;
  return new EvmSource(USDT_CHAINS[chain], sourceUrls(chain, which), which, timeout);
}

export async function listIncoming(chain: ChainKey, addresses: string[], fromBlock: number, toBlock: number, which: "a" | "b" = "a"): Promise<Transfer[]> {
  return source(chain, which).transfersTo(addresses, fromBlock, toBlock);
}

export type TransferLookup = { found: false } | { found: true; ok: boolean; blockNumber: number; blockHash: string; blockTime: number; transfers: Transfer[] };
/** A transaction as one source sees it now. Throws RpcError when the source cannot answer (≠ "not found"). */
export async function getTransfer(chain: ChainKey, txid: string, which: "a" | "b" = "a"): Promise<TransferLookup> {
  const src = source(chain, which);
  const r: Receipt | null = await src.receipt(txid.toLowerCase());
  if (!r) return { found: false };
  const b = await src.block(r.blockNumber);
  // the receipt and the block must agree (a node mid-reorg can answer with a stale receipt)
  if (r.blockHash && b.hash !== r.blockHash) throw new RpcError(`block hash moved under ${txid}`, "bad_data");
  if (!(b.time > 0)) throw new RpcError("block without a time", "bad_data");
  return { found: true, ok: r.status === "ok", blockNumber: r.blockNumber, blockHash: r.blockHash || b.hash, blockTime: b.time, transfers: r.transfers };
}

export type Heights = { latest: number; finalized: number; tag: number | null };
/**
 * The confirmation ceiling: min(the node's finalized tag — chains that have one —,
 * latest − minimum confirmations). A deposit counts only at or below it.
 */
export async function finalizedHeight(chain: ChainKey, minConfirmations: number, which: "a" | "b" = "a"): Promise<Heights> {
  const src = source(chain, which);
  const latest = await src.latest();
  let tag: number | null = null;
  if (USDT_CHAINS[chain].finalityTag) tag = (await src.block("finalized")).number;
  const byConf = latest - Math.max(0, minConfirmations);
  return { latest, finalized: Math.max(0, tag === null ? byConf : Math.min(tag, byConf)), tag };
}

export async function blockTime(chain: ChainKey, n: number, which: "a" | "b" = "a"): Promise<number> {
  return (await source(chain, which).block(n)).time;
}
