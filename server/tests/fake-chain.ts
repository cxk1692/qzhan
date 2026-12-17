// A fake EVM JSON-RPC node for the USDT engine tests (phase5-usdt.md).
//
// Every answer has the exact shape a real node returns (eth_getLogs entries,
// receipts and blocks as recorded from BSC / Polygon public nodes: hex strings,
// 32-byte topics, 0x-prefixed 64-hex data, removed:false), so the adapter is
// tested on the real format. One chain's data is shared by its two sources
// (A, B); each source can be switched to misbehave on its own:
//   down        HTTP 503 (a node error)
//   hang        answers after 2 s (the tests set a 300 ms timeout → node timeout)
//   wrongChain  eth_chainId answers another chain (a misconfigured / hostile node)
//   hide        txids this source does not know (two sources disagree)
//   amountOff   txids this source reports with another amount
import { createHash } from "node:crypto";

export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const pad = (a: string) => `0x${"0".repeat(24)}${a.toLowerCase().replace(/^0x/, "")}`;
const hex = (n: number | bigint) => `0x${n.toString(16)}`;
const h32 = (s: string) => `0x${createHash("sha256").update(s).digest("hex")}`;

export type FakeTransfer = { txid: string; logIndex: number; block: number; from: string; to: string; amount: bigint; contract: string; failed?: boolean };
export type SourceMode = { down?: boolean; hang?: boolean; wrongChain?: boolean; hide?: Set<string>; amountOff?: Set<string> };

export class FakeChain {
  latest = 1_000_000;
  finalized = 999_990;
  salt = "";
  transfers: FakeTransfer[] = [];
  a: SourceMode = {};
  b: SourceMode = {};
  private seq = 0;
  // block 1,000,000 is "now" when the chain is made; block 999,000 is t0
  readonly t0: number;
  constructor(readonly key: string, readonly chainId: number, readonly contract: string, readonly decimals: number, readonly blockSeconds = 3) {
    this.t0 = Math.floor(Date.now() / 1000) - 1000 * blockSeconds;
  }
  /** a transfer mined right now (not final yet): the block whose time is now */
  sendNow(to: string, usdt: string, opts: { contract?: string; txid?: string; failed?: boolean; atMs?: number } = {}): string {
    const b = Math.max(this.latest + 1, this.blockAt(opts.atMs ?? Date.now()));
    if (b > this.latest) { this.latest = b + 1; }
    return this.send(to, usdt, { ...opts, block: b });
  }
  /** make everything mined so far final (finalized tag and enough confirmations) */
  finalizeAll(minConf = 20) { this.latest += minConf + 2; this.finalized = this.latest; }

  blockHash(n: number) { return h32(`${this.key}:${n}:${this.salt}`); }
  blockTime(n: number) { return this.t0 + Math.floor((n - 999_000) * this.blockSeconds); }
  /** the block whose time is about `ms` (unix ms) */
  blockAt(ms: number) { return 999_000 + Math.ceil((Math.floor(ms / 1000) - this.t0) / this.blockSeconds); }
  atomic(usdt: string): bigint {
    const [i, f = ""] = usdt.split(".");
    return BigInt(i!) * 10n ** BigInt(this.decimals) + BigInt((f + "0".repeat(this.decimals)).slice(0, this.decimals) || "0");
  }
  /** a USDT transfer into `to` (amount as a decimal string), mined at `block` (default: the latest) */
  send(to: string, usdt: string, opts: { block?: number; contract?: string; from?: string; txid?: string; failed?: boolean; logIndex?: number } = {}): string {
    const txid = opts.txid ?? h32(`${this.key}:tx:${++this.seq}:${Math.random()}`);
    this.transfers.push({ txid, logIndex: opts.logIndex ?? 7 + this.seq, block: opts.block ?? this.latest, from: (opts.from ?? "0x8894e0a0c962cb723c1976a4421c95949be2d4e3").toLowerCase(), to: to.toLowerCase(), amount: this.atomic(usdt), contract: (opts.contract ?? this.contract).toLowerCase(), failed: opts.failed });
    return txid;
  }
  /** reorg: the transaction is gone from the chain */
  drop(txid: string) { this.transfers = this.transfers.filter((t) => t.txid !== txid); this.salt += "x"; }
  advance(blocks: number, finalizedLag = 10) { this.latest += blocks; this.finalized = this.latest - finalizedLag; }

  private log(t: FakeTransfer, mode: SourceMode) {
    const amount = mode.amountOff?.has(t.txid) ? t.amount + 1n : t.amount;
    return {
      address: t.contract, topics: [TRANSFER_TOPIC, pad(t.from), pad(t.to)], data: `0x${amount.toString(16).padStart(64, "0")}`,
      blockNumber: hex(t.block), blockHash: this.blockHash(t.block), transactionHash: t.txid, transactionIndex: "0x3", logIndex: hex(t.logIndex), removed: false,
    };
  }
  private block(n: number) {
    return { number: hex(n), hash: this.blockHash(n), parentHash: this.blockHash(n - 1), timestamp: hex(this.blockTime(n)), transactions: [], miner: "0x0000000000000000000000000000000000000000", gasUsed: "0x0" };
  }

  answer(method: string, params: any[], which: "a" | "b"): unknown {
    const mode = which === "a" ? this.a : this.b;
    switch (method) {
      case "eth_chainId": return hex(mode.wrongChain ? this.chainId + 1 : this.chainId);
      case "eth_blockNumber": return hex(this.latest);
      case "eth_getBlockByNumber": {
        const tag = params[0];
        const n = tag === "latest" ? this.latest : tag === "finalized" || tag === "safe" ? this.finalized : parseInt(tag, 16);
        return n > this.latest ? null : this.block(n);
      }
      case "eth_getLogs": {
        const f = params[0];
        const from = parseInt(f.fromBlock, 16), to = parseInt(f.toBlock, 16);
        const want = new Set<string>((f.topics?.[2] ?? []).map((x: string) => x.toLowerCase()));
        return this.transfers
          .filter((t) => !t.failed && t.block >= from && t.block <= to && t.block <= this.latest && t.contract === String(f.address).toLowerCase() && want.has(pad(t.to)) && !mode.hide?.has(t.txid))
          .map((t) => this.log(t, mode));
      }
      case "eth_getTransactionReceipt": {
        const txid = String(params[0]).toLowerCase();
        const ts = this.transfers.filter((t) => t.txid === txid && t.block <= this.latest);
        if (ts.length === 0 || mode.hide?.has(txid)) return null;
        const t = ts[0]!;
        return {
          transactionHash: txid, blockNumber: hex(t.block), blockHash: this.blockHash(t.block), status: t.failed ? "0x0" : "0x1",
          from: t.from, to: t.contract, gasUsed: "0xb0f8", cumulativeGasUsed: "0x2f1b2", effectiveGasPrice: "0x3b9aca00", type: "0x0", contractAddress: null,
          logs: t.failed ? [] : ts.map((x) => this.log(x, mode)),
        };
      }
      default: throw new Error(`unsupported ${method}`);
    }
  }
}

/** One HTTP server for all fake chains: POST /<chain>/<a|b>. */
export function startFakeRpc(chains: Record<string, FakeChain>): { url: string; stop: () => void; calls: { chain: string; source: string; method: string }[] } {
  const calls: { chain: string; source: string; method: string }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const [, chain, source] = new URL(req.url).pathname.split("/");
      const c = chains[chain ?? ""];
      if (!c || (source !== "a" && source !== "b")) return new Response("no", { status: 404 });
      const mode = source === "a" ? c.a : c.b;
      const body = (await req.json()) as { id: number; method: string; params: any[] };
      calls.push({ chain: chain!, source, method: body.method });
      if (mode.down) return new Response("unavailable", { status: 503 });
      if (mode.hang) await Bun.sleep(2000);
      try {
        return Response.json({ jsonrpc: "2.0", id: body.id, result: c.answer(body.method, body.params, source) });
      } catch (e) {
        return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: String(e) } });
      }
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true), calls };
}

/** SA_CHAIN_RPC_* for the fake server (both the server process and this test process read them). */
export function rpcEnv(url: string, chains: string[]): Record<string, string> {
  const env: Record<string, string> = { SA_CHAIN_RPC_TIMEOUT_MS: "300" };
  for (const c of chains) {
    env[`SA_CHAIN_RPC_${c.toUpperCase()}_A`] = `${url}/${c}/a`;
    env[`SA_CHAIN_RPC_${c.toUpperCase()}_B`] = `${url}/${c}/b`;
  }
  return env;
}
