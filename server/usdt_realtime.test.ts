// Tests for runner/src/usdt_realtime.ts using mocked fetch.
import { expect, test } from "bun:test";
import { verifyUsdtOnChain, isTxidFormat, withTimeout, USDT0_CONTRACT, BSC_CONFIG, PLASMA_CONFIG, normalizeChain, getChainConfig, STANDARD_ERC20_TRANSFER_TOPIC } from "./src/usdt_realtime";

const TXID = "0x" + "ab".repeat(32);
const TO = "0x1d659c8dc2dcf75098fe82e7110a23b0d71e15e6";
const TO_BSC = "0x8db4e536a75c4ce6652ad8315e2dd9059f8de242";
const TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

function transferLog(to: string, usdt: number) {
  const wei = BigInt(Math.round(usdt * 1e6));
  return {
    address: USDT0_CONTRACT,
    topics: [TOPIC, "0x" + "00".repeat(32), "0x" + "0".repeat(24) + to.slice(2)],
    data: "0x" + wei.toString(16).padStart(64, "0"),
  };
}

// BSC transfer log: 18 decimals, standard ERC20 topic
function bscTransferLog(to: string, usdt: number) {
  const wei = BigInt(Math.round(usdt * 1e18));
  return {
    address: BSC_CONFIG.contract,
    topics: [STANDARD_ERC20_TRANSFER_TOPIC, "0x" + "00".repeat(32), "0x" + "0".repeat(24) + to.slice(2)],
    data: "0x" + wei.toString(16).padStart(64, "0"),
  };
}

function mockFetch(scenario: string): (url: string, init: RequestInit) => Promise<Response> {
  return async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    const json = (result: unknown) =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
    if (body.method === "eth_blockNumber") return json("0x1000"); // block 4096
    // eth_getTransactionReceipt
    switch (scenario) {
      case "match":
        return json({ status: "0x1", blockNumber: "0xffa", logs: [transferLog(TO, 0.71)] }); // 4090 -> 6 confs
      case "not_found":
        return json(null);
      case "failed":
        return json({ status: "0x0", blockNumber: "0xffa", logs: [] });
      case "no_transfer":
        return json({ status: "0x1", blockNumber: "0xffa", logs: [transferLog("0x0000000000000000000000000000000000000001", 0.71)] });
      case "wrong_amount":
        return json({ status: "0x1", blockNumber: "0xffa", logs: [transferLog(TO, 0.5)] });
      case "not_finalized":
        return json({ status: "0x1", blockNumber: "0xfff", logs: [transferLog(TO, 0.71)] }); // 1 conf
      case "rpc_error":
        throw new Error("connection refused");
      default:
        throw new Error("unknown scenario");
    }
  };
}

let passed = 0, failed = 0;
async function check(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}

await check("isTxidFormat valid", () => assert(isTxidFormat(TXID), "should be valid"));
await check("isTxidFormat invalid", () => assert(!isTxidFormat("0x123") && !isTxidFormat("hello"), "should be invalid"));

await check("MATCH", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO, 5, { fetchImpl: mockFetch("match") });
  assert(r.state === "MATCH" && r.ok, `got ${r.state}`);
  assert(r.confirmations === 6, `confs=${r.confirmations}`);
  assert(Math.abs(r.amountReceived - 0.71) < 1e-9, `amount=${r.amountReceived}`);
});

await check("NOT_FOUND", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO, 5, { fetchImpl: mockFetch("not_found") });
  assert(r.state === "NOT_FOUND" && !r.ok, `got ${r.state}`);
});

await check("ONCHAIN_FAILED", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO, 5, { fetchImpl: mockFetch("failed") });
  assert(r.state === "ONCHAIN_FAILED" && !r.ok, `got ${r.state}`);
});

await check("AMOUNT_MISMATCH (no transfer to us)", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO, 5, { fetchImpl: mockFetch("no_transfer") });
  assert(r.state === "AMOUNT_MISMATCH" && !r.ok, `got ${r.state}`);
});

await check("AMOUNT_MISMATCH (wrong amount)", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO, 5, { fetchImpl: mockFetch("wrong_amount") });
  assert(r.state === "AMOUNT_MISMATCH" && !r.ok, `got ${r.state}: ${r.reason}`);
});

await check("NOT_FINALIZED", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO, 5, { fetchImpl: mockFetch("not_finalized") });
  assert(r.state === "NOT_FINALIZED" && !r.ok, `got ${r.state}`);
});

await check("RPC_ERROR", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO, 5, { fetchImpl: mockFetch("rpc_error") });
  assert(r.state === "RPC_ERROR" && !r.ok, `got ${r.state}`);
});

await check("tolerance boundary (within 0.02)", async () => {
  // 0.70 received vs 0.71 expected -> diff 0.01 < 0.02 tolerance -> MATCH
  const fetchImpl = async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    if (body.method === "eth_blockNumber")
      return new Response(JSON.stringify({ result: "0x1000" }), { status: 200 });
    return new Response(JSON.stringify({ result: { status: "0x1", blockNumber: "0xffa", logs: [transferLog(TO, 0.7)] } }), { status: 200 });
  };
  const r = await verifyUsdtOnChain(TXID, 0.71, TO, 5, { fetchImpl });
  assert(r.state === "MATCH", `got ${r.state}: ${r.reason}`);
});

await check("withTimeout resolves fast path", async () => {
  const r = await withTimeout(Promise.resolve("fast"), 1000, () => "slow");
  assert(r === "fast", `got ${r}`);
});

await check("withTimeout fires on slow promise", async () => {
  const slow = new Promise<string>((res) => setTimeout(() => res("late"), 5000));
  const t0 = Date.now();
  const r = await withTimeout(slow, 200, () => "timed-out");
  assert(r === "timed-out", `got ${r}`);
  assert(Date.now() - t0 < 2000, "took too long");
});

// ---------- BSC ----------

await check("BSC config sanity", () => {
  assert(BSC_CONFIG.contract === "0x55d398326f99059ff775485246999027b3197955", "contract");
  assert(BSC_CONFIG.decimals === 18, "decimals");
  assert(BSC_CONFIG.defaultConfirmations === 15, "default confs");
  assert(BSC_CONFIG.transferTopics.has(STANDARD_ERC20_TRANSFER_TOPIC), "standard topic");
  assert(BSC_CONFIG.transferTopics.has("0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"), "nonstandard topic (chain-verified)");
  assert(BSC_CONFIG.rpcs.length >= 2, "rpcs");
  assert(PLASMA_CONFIG.decimals === 6, "plasma decimals unchanged");
});

await check("normalizeChain", () => {
  assert(normalizeChain("bsc") === "bsc", "bsc");
  assert(normalizeChain("BSC") === "bsc", "BSC");
  assert(normalizeChain("BSC 网络") === "bsc", "BSC 网络");
  assert(normalizeChain("BNB Chain") === "bsc", "BNB Chain");
  assert(normalizeChain("plasma") === "plasma", "plasma");
  assert(normalizeChain("Plasma") === "plasma", "Plasma");
  assert(normalizeChain("Plasma 网络") === "plasma", "Plasma 网络");
  assert(normalizeChain("") === "plasma", "empty->plasma");
  assert(normalizeChain(undefined) === "plasma", "undefined->plasma");
  assert(getChainConfig("bsc").chainId === 56, "bsc chain id");
  assert(getChainConfig("plasma").chainId === 9745, "plasma chain id");
});

function bscMockFetch(scenario: string): (url: string, init: RequestInit) => Promise<Response> {
  return async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    const json = (result: unknown) =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
    if (body.method === "eth_blockNumber") return json("0x100000"); // big block number
    switch (scenario) {
      case "match":
        // 20 confirmations >= 15 -> MATCH
        return json({ status: "0x1", blockNumber: "0xfffec", logs: [bscTransferLog(TO_BSC, 0.71)] });
      case "not_finalized":
        // 5 confirmations < 15 -> NOT_FINALIZED
        return json({ status: "0x1", blockNumber: "0xffffb", logs: [bscTransferLog(TO_BSC, 0.71)] });
      case "wrong_amount":
        return json({ status: "0x1", blockNumber: "0xfffec", logs: [bscTransferLog(TO_BSC, 0.5)] });
      case "no_transfer":
        return json({ status: "0x1", blockNumber: "0xfffec", logs: [bscTransferLog("0x0000000000000000000000000000000000000001", 0.71)] });
      case "not_found":
        return json(null);
      case "failed":
        return json({ status: "0x0", blockNumber: "0xfffec", logs: [] });
      case "rpc_error":
        throw new Error("connection refused");
      default:
        throw new Error("unknown scenario");
    }
  };
}

await check("BSC MATCH (18 decimals)", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO_BSC, 15, { chain: "bsc", fetchImpl: bscMockFetch("match") });
  assert(r.state === "MATCH" && r.ok, `got ${r.state}: ${r.reason}`);
  assert(r.confirmations === 20, `confs=${r.confirmations}`);
  assert(Math.abs(r.amountReceived - 0.71) < 1e-6, `amount=${r.amountReceived}`);
});

await check("BSC NOT_FINALIZED (< 15 confs)", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO_BSC, 15, { chain: "bsc", fetchImpl: bscMockFetch("not_finalized") });
  assert(r.state === "NOT_FINALIZED" && !r.ok, `got ${r.state}`);
});

await check("BSC AMOUNT_MISMATCH (wrong amount)", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO_BSC, 15, { chain: "bsc", fetchImpl: bscMockFetch("wrong_amount") });
  assert(r.state === "AMOUNT_MISMATCH" && !r.ok, `got ${r.state}`);
});

await check("BSC AMOUNT_MISMATCH (no transfer to us)", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO_BSC, 15, { chain: "bsc", fetchImpl: bscMockFetch("no_transfer") });
  assert(r.state === "AMOUNT_MISMATCH" && !r.ok, `got ${r.state}`);
});

await check("BSC NOT_FOUND", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO_BSC, 15, { chain: "bsc", fetchImpl: bscMockFetch("not_found") });
  assert(r.state === "NOT_FOUND" && !r.ok, `got ${r.state}`);
});

await check("BSC ONCHAIN_FAILED", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO_BSC, 15, { chain: "bsc", fetchImpl: bscMockFetch("failed") });
  assert(r.state === "ONCHAIN_FAILED" && !r.ok, `got ${r.state}`);
});

await check("BSC RPC_ERROR", async () => {
  const r = await verifyUsdtOnChain(TXID, 0.71, TO_BSC, 15, { chain: "bsc", fetchImpl: bscMockFetch("rpc_error") });
  assert(r.state === "RPC_ERROR" && !r.ok, `got ${r.state}`);
});

await check("BSC tolerance boundary (0.70 vs 0.71)", async () => {
  const fetchImpl = async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    if (body.method === "eth_blockNumber")
      return new Response(JSON.stringify({ result: "0x100000" }), { status: 200 });
    return new Response(JSON.stringify({ result: { status: "0x1", blockNumber: "0xfffec", logs: [bscTransferLog(TO_BSC, 0.7)] } }), { status: 200 });
  };
  const r = await verifyUsdtOnChain(TXID, 0.71, TO_BSC, 15, { chain: "bsc", fetchImpl });
  assert(r.state === "MATCH", `got ${r.state}: ${r.reason}`);
});

await check("BSC rejects Plasma-contract log", async () => {
  // A log on the Plasma USDT0 contract should not count for BSC
  const fetchImpl = async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    if (body.method === "eth_blockNumber")
      return new Response(JSON.stringify({ result: "0x100000" }), { status: 200 });
    return new Response(JSON.stringify({ result: { status: "0x1", blockNumber: "0xfffec", logs: [transferLog(TO_BSC, 0.71)] } }), { status: 200 });
  };
  const r = await verifyUsdtOnChain(TXID, 0.71, TO_BSC, 15, { chain: "bsc", fetchImpl });
  assert(r.state === "AMOUNT_MISMATCH" && !r.ok, `got ${r.state}`);
});

await check("BSC RPC fallback (first node down)", async () => {
  const seen: string[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    seen.push(url);
    if (url === BSC_CONFIG.rpcs[0]) throw new Error("first node down");
    return bscMockFetch("match")(url, init);
  };
  const r = await verifyUsdtOnChain(TXID, 0.71, TO_BSC, 15, { chain: "bsc", fetchImpl });
  assert(r.state === "MATCH" && r.ok, `got ${r.state}: ${r.reason}`);
  assert(seen.length >= 2, `no fallback happened: ${seen.join(",")}`);
});

await check("default chain is plasma (backward compat)", async () => {
  // no chain opt -> behaves exactly like before
  const r = await verifyUsdtOnChain(TXID, 0.71, TO, 5, { fetchImpl: mockFetch("match") });
  assert(r.state === "MATCH" && r.ok, `got ${r.state}`);
});

console.log(`\n${passed} passed, ${failed} failed`);
// Report through bun:test instead of process.exit, which used to end the
// whole run here so the other test files never ran (fixed 2026-10-20).
test("usdt_realtime checks", () => {
  expect(failed).toBe(0);
  expect(passed).toBeGreaterThan(0);
});
