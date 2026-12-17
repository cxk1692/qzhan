// USDT 聚合收款 · 链常量 (phase5-usdt.md, 清单第 1 节).
//
// The official USDT contract of every chain is written HERE, in code, never in
// the admin or the database: a deposit counts only when its Transfer log was
// emitted by exactly this contract (a fake token with the same symbol is
// ignored). Checked on 2026-10-27 against Tether's site and each chain's
// explorer:
//   BEP20     0x55d398326f99059fF775485246999027B3197955  18 decimals
//   Plasma    0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb   6 (USDT0, the one the old code used)
//   Polygon   0xc2132D05D31c914a87C6611C10748AEb04B58e8F   6
//   Arbitrum  0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9   6 (USDT0)
//   ERC20     0xdAC17F958D2ee523a2206206994597C13D831ec7   6 (coded, switched off by default)
// TRC20 (Tron) is not in this phase; the adapter interface
// in chain/index.ts leaves room for it.
//
// Two data sources per chain (A and B: different providers). A answers every
// scan; B is asked as well when a deposit is at or above the dual-source
// threshold (usdt_dual_source_min_cny). The RPC lists can be replaced without a
// code change through the environment (SA_CHAIN_RPC_<CHAIN>_A / _B, comma
// separated) — e.g. a paid node later. Never from the admin: whoever sets the
// node decides what the engine believes.

export type ChainKey = "bsc" | "plasma" | "polygon" | "arbitrum" | "ethereum";
export const CHAIN_KEYS: readonly ChainKey[] = ["bsc", "plasma", "polygon", "arbitrum", "ethereum"] as const;

/** keccak256("Transfer(address,address,uint256)") */
export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export type ChainDef = {
  key: ChainKey;
  /** what the customer sees on the chip */
  label: string;
  /** the token standard name exchanges use when withdrawing */
  network: string;
  chainId: number;
  /** lower-case */
  contract: string;
  decimals: number;
  /**
   * "finalized": the node's finalized block tag is the ceiling (BSC fast finality,
   * Polygon milestones, Arbitrum L1-finalized batches, Ethereum). null: the chain
   * has single-slot BFT finality and no reliable tag (Plasma); only the minimum
   * confirmations count. The admin minimum confirmations always apply on top.
   */
  finalityTag: "finalized" | null;
  /** about how many seconds a block takes (first-run scan window, display) */
  blockSeconds: number;
  /** eth_getLogs block range per request */
  logChunk: number;
  sources: { a: string[]; b: string[] };
  explorerTx: string;
};

export const USDT_CHAINS: Record<ChainKey, ChainDef> = {
  bsc: {
    key: "bsc", label: "BSC (BEP20)", network: "BEP20", chainId: 56,
    contract: "0x55d398326f99059ff775485246999027b3197955", decimals: 18,
    finalityTag: "finalized", blockSeconds: 0.45, logChunk: 1000,
    // the bnbchain nodes answer heights and receipts but refuse eth_getLogs ("limit exceeded", checked 2026-11-07), so they can't scan
    sources: { a: ["https://bsc-rpc.publicnode.com"], b: ["https://bsc-dataseed.bnbchain.org", "https://bsc-dataseed1.bnbchain.org", "https://bsc.drpc.org"] },
    explorerTx: "https://bscscan.com/tx/",
  },
  plasma: {
    key: "plasma", label: "Plasma", network: "Plasma", chainId: 9745,
    contract: "0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb", decimals: 6,
    finalityTag: null, blockSeconds: 1, logChunk: 2000,
    sources: { a: ["https://rpc.plasma.to"], b: ["https://plasma.gateway.tenderly.co"] }, // plasma.drpc.org: 400, nullrpc.dev: gone (2026-11-07)
    explorerTx: "https://plasmascan.to/tx/",
  },
  polygon: {
    key: "polygon", label: "Polygon", network: "Polygon (POS)", chainId: 137,
    contract: "0xc2132d05d31c914a87c6611c10748aeb04b58e8f", decimals: 6,
    finalityTag: "finalized", blockSeconds: 2, logChunk: 1000,
    sources: { a: ["https://polygon-bor-rpc.publicnode.com"], b: ["https://polygon.drpc.org", "https://api.zan.top/polygon-mainnet"] }, // polygon-rpc.com: 401 (2026-11-07)
    explorerTx: "https://polygonscan.com/tx/",
  },
  arbitrum: {
    key: "arbitrum", label: "Arbitrum", network: "Arbitrum One", chainId: 42161,
    contract: "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9", decimals: 6,
    finalityTag: "finalized", blockSeconds: 0.25, logChunk: 5000,
    sources: { a: ["https://arb1.arbitrum.io/rpc"], b: ["https://arbitrum-one-rpc.publicnode.com", "https://arbitrum.drpc.org"] },
    explorerTx: "https://arbiscan.io/tx/",
  },
  ethereum: {
    key: "ethereum", label: "Ethereum (ERC20)", network: "ERC20", chainId: 1,
    contract: "0xdac17f958d2ee523a2206206994597c13d831ec7", decimals: 6,
    finalityTag: "finalized", blockSeconds: 12, logChunk: 1000,
    sources: { a: ["https://ethereum-rpc.publicnode.com"], b: ["https://eth.drpc.org"] },
    explorerTx: "https://etherscan.io/tx/",
  },
};

export function isChainKey(v: unknown): v is ChainKey {
  return typeof v === "string" && (CHAIN_KEYS as readonly string[]).includes(v);
}

/** The RPC URLs of one source: the environment override, else the list above. */
export function sourceUrls(chain: ChainKey, source: "a" | "b"): string[] {
  const env = process.env[`SA_CHAIN_RPC_${chain.toUpperCase()}_${source.toUpperCase()}`];
  if (env && env.trim()) return env.split(",").map((s) => s.trim()).filter(Boolean);
  return USDT_CHAINS[chain].sources[source];
}

export const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
export const TXID_RE = /^0x[0-9a-fA-F]{64}$/;
