// USDT 聚合收款 · EVM 适配器 (one adapter for BSC, Plasma, Polygon, Arbitrum, Ethereum).
//
// JSON-RPC only (eth_chainId, eth_blockNumber, eth_getBlockByNumber,
// eth_getLogs, eth_getTransactionReceipt). Every node is first asked its chain
// id: a node that answers for another chain (a misconfigured URL, a hostile
// node) is refused, so a transfer on chain X is never taken for chain Y.
// Logs are kept only when ALL of these hold: emitted by the official contract,
// topic0 = Transfer, exactly 3 topics, 32-byte data, not removed. Anything the
// node cannot answer throws: the caller treats it as "not known yet" (fail closed).
import { TRANSFER_TOPIC, type ChainDef } from "./constants";

export type Transfer = {
  txid: string;
  logIndex: number;
  blockNumber: number;
  blockHash: string;
  from: string;
  to: string;
  contract: string;
  amountAtomic: bigint;
};
export type BlockInfo = { number: number; hash: string; time: number };
export type Receipt = { status: "ok" | "failed"; blockNumber: number; blockHash: string; transfers: Transfer[] };

export class RpcError extends Error {
  constructor(message: string, readonly kind: "network" | "rpc" | "wrong_chain" | "bad_data" = "network") {
    super(message);
  }
}

/** The transport: POST one JSON-RPC body, return the parsed JSON. Tests replace it. */
export type RpcTransport = (url: string, body: unknown, timeoutMs: number) => Promise<unknown>;
const BROWSER_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const fetchTransport: RpcTransport = async (url, body, timeoutMs) => {
  const res = await fetch(url, {
    method: "POST",
    // some public nodes (rpc.plasma.to) drop requests without a browser User-Agent
    headers: { "content-type": "application/json", "user-agent": BROWSER_UA },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new RpcError(`http ${res.status}`);
  return res.json();
};
let transport: RpcTransport = fetchTransport;
/** Tests: replay recorded / fake node answers. null restores the network. */
export function setRpcTransport(t: RpcTransport | null): void {
  transport = t ?? fetchTransport;
  chainIdOk.clear();
}

const chainIdOk = new Map<string, number>(); // url → time it last answered the right chain id
const CHAIN_ID_TTL = 10 * 60_000;
let rpcSeq = 1;

async function rawCall(url: string, method: string, params: unknown[], timeoutMs: number): Promise<unknown> {
  let data: unknown;
  try {
    data = await transport(url, { jsonrpc: "2.0", id: rpcSeq++, method, params }, timeoutMs);
  } catch (e) {
    throw e instanceof RpcError ? e : new RpcError(e instanceof Error ? e.message : String(e));
  }
  const d = data as { result?: unknown; error?: { code?: number; message?: string } } | null;
  if (!d || typeof d !== "object") throw new RpcError("empty answer", "bad_data");
  if (d.error) throw new RpcError(`rpc ${d.error.code ?? ""}: ${d.error.message ?? ""}`, "rpc");
  if (!("result" in d)) throw new RpcError("no result", "bad_data");
  return d.result;
}

const hexNum = (v: unknown): number => {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]+$/.test(v)) throw new RpcError(`not a hex number: ${String(v)}`, "bad_data");
  return parseInt(v, 16);
};
const hex = (n: number) => `0x${n.toString(16)}`;
const addrFromTopic = (t: string) => `0x${t.slice(-40)}`.toLowerCase();
const topicOfAddr = (a: string) => `0x${"0".repeat(24)}${a.toLowerCase().replace(/^0x/, "")}`;

/** One data source (A or B) of one chain: a list of URLs tried in order. */
export class EvmSource {
  constructor(readonly def: ChainDef, readonly urls: string[], readonly name: "a" | "b", readonly timeoutMs = 10_000) {}

  private async ensureChain(url: string): Promise<void> {
    const at = chainIdOk.get(url);
    if (at && Date.now() - at < CHAIN_ID_TTL) return;
    const id = hexNum(await rawCall(url, "eth_chainId", [], this.timeoutMs));
    if (id !== this.def.chainId) throw new RpcError(`${url} answers chain ${id}, expected ${this.def.chainId}`, "wrong_chain");
    chainIdOk.set(url, Date.now());
  }

  /** Try each URL; a wrong-chain node is never used, the last error is thrown when none answers. */
  async call(method: string, params: unknown[]): Promise<unknown> {
    if (this.urls.length === 0) throw new RpcError(`${this.def.key}/${this.name}: no node configured`);
    let last: unknown = null;
    for (const url of this.urls) {
      try {
        await this.ensureChain(url);
        return await rawCall(url, method, params, this.timeoutMs);
      } catch (e) {
        last = e;
      }
    }
    throw last instanceof RpcError ? last : new RpcError(String(last));
  }

  async latest(): Promise<number> {
    return hexNum(await this.call("eth_blockNumber", []));
  }
  async block(tag: number | "finalized" | "latest"): Promise<BlockInfo> {
    const b = (await this.call("eth_getBlockByNumber", [typeof tag === "number" ? hex(tag) : tag, false])) as { number?: string; hash?: string; timestamp?: string } | null;
    if (!b || !b.hash) throw new RpcError(`block ${String(tag)} not available`, "bad_data");
    return { number: hexNum(b.number), hash: String(b.hash).toLowerCase(), time: hexNum(b.timestamp) };
  }

  private parseLog(l: Record<string, unknown>): Transfer | null {
    const topics = (l.topics as string[] | undefined) ?? [];
    if (l.removed === true) return null;
    if (String(l.address ?? "").toLowerCase() !== this.def.contract) return null;
    if (topics.length !== 3 || String(topics[0]).toLowerCase() !== TRANSFER_TOPIC) return null;
    const data = String(l.data ?? "");
    if (!/^0x[0-9a-fA-F]{64}$/.test(data)) return null;
    const txid = String(l.transactionHash ?? "").toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(txid)) throw new RpcError("log without a transaction hash", "bad_data");
    return {
      txid,
      logIndex: hexNum(l.logIndex),
      blockNumber: hexNum(l.blockNumber),
      blockHash: String(l.blockHash ?? "").toLowerCase(),
      from: addrFromTopic(String(topics[1])),
      to: addrFromTopic(String(topics[2])),
      contract: this.def.contract,
      amountAtomic: BigInt(data),
    };
  }

  /** USDT transfers INTO any of `addresses` in [from, to] (inclusive). */
  async transfersTo(addresses: string[], from: number, to: number): Promise<Transfer[]> {
    if (addresses.length === 0 || to < from) return [];
    const logs = (await this.call("eth_getLogs", [{
      fromBlock: hex(from), toBlock: hex(to), address: this.def.contract,
      topics: [TRANSFER_TOPIC, null, addresses.map(topicOfAddr)],
    }])) as Record<string, unknown>[] | null;
    if (!Array.isArray(logs)) throw new RpcError("eth_getLogs: not a list", "bad_data");
    const want = new Set(addresses.map((a) => a.toLowerCase()));
    const out: Transfer[] = [];
    for (const l of logs) {
      const t = this.parseLog(l);
      if (t && want.has(t.to) && t.blockNumber >= from && t.blockNumber <= to) out.push(t);
    }
    return out;
  }

  /** null = the node does not know this transaction (not mined, wrong hash, or reorged away). */
  async receipt(txid: string): Promise<Receipt | null> {
    const r = (await this.call("eth_getTransactionReceipt", [txid])) as { status?: string; blockNumber?: string; blockHash?: string; logs?: Record<string, unknown>[] } | null;
    if (!r) return null;
    const transfers: Transfer[] = [];
    for (const l of r.logs ?? []) {
      const t = this.parseLog({ ...l, transactionHash: l.transactionHash ?? txid });
      if (t) transfers.push(t);
    }
    return { status: r.status === "0x1" ? "ok" : "failed", blockNumber: hexNum(r.blockNumber), blockHash: String(r.blockHash ?? "").toLowerCase(), transfers };
  }
}
