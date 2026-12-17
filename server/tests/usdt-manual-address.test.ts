// 2026-11-07, 耄耋: USDT was on the page but with no address. The owner saved one in 「USDT 收款」 (usdt_addresses) with
// 「自动确认到账」 off, and the checkout read only the old places (the method's networks, the usdt_address setting); the
// back office card said it was set. 基础版 can't turn the engine on at all, and its guide sends owners to that page.
// Same day: the engine could not read Polygon (polygon-rpc.com answers 401) or BSC (the bnbchain nodes refuse
// eth_getLogs), and Plasma's second source was gone; the answers below are what those nodes really said that day.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { RpcError, EvmSource, setRpcTransport } from "../src/chain/evm";
import { CHAIN_KEYS, USDT_CHAINS } from "../src/chain/constants";
import { BSC_CONFIG, PLASMA_CONFIG } from "../src/usdt_realtime";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const BSC_ADDR = "0x7a16ff8270133f063aab6c9977183d9e72835428";
const POLY_ADDR = "0x4b20993bc481177ec7e8f571cecae8a9e22c02db";
const OLD_ADDR = "0x1d659c8dc2dcf75098fe82e7110a23b0d71e15e6";
const OTHER = "0x8db4e536a75c4ce6652ad8315e2dd9059f8de242";
const PASSWORD = "lookup-1234";

let s: TestServer;
beforeAll(async () => { s = await startServer({}); }, 60_000);
afterAll(async () => { await s?.stop(); });

const setting = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
const method = (cfg: object) => s.db.query("UPDATE payment_methods SET config_json = ?, is_active = 1 WHERE method_key = 'usdt'").run(JSON.stringify(cfg));
const address = (chain: string, addr: string, status = "active", owner = "platform") => s.db.query("INSERT INTO usdt_addresses (owner, chain, address, status, sort, created_at, activated_at) VALUES (?, ?, ?, ?, 0, ?, ?)").run(owner, chain, addr, status, Date.now(), Date.now());
const blank = () => {
  s.db.exec("DELETE FROM usdt_addresses");
  s.db.exec("UPDATE usdt_chains SET enabled = CASE WHEN chain = 'ethereum' THEN 0 ELSE 1 END");
  setting("usdt_address", ""); setting("usdt_engine_enabled", "0");
  method({});
};
const usdtOption = async () => {
  const sf = await s.call("getStorefront", {});
  const spec = sf.brands.flatMap((b: any) => b.specs).find((x: any) => x.id === 1);
  return (spec.payments as { id: number; methodKey: string }[]).find((p) => p.methodKey === "usdt") ?? null;
};
const quote = () => s.call("getPaymentInfo", { kind: "membership", methodKey: "usdt", specId: 1, payableYuan: 70 });

describe("the address a customer pays to", () => {
  test("with no address anywhere USDT is not offered at all", async () => {
    blank();
    expect(await usdtOption()).toBeNull();
    expect(await quote()).toMatchObject({ networks: [], usdtAddress: "" });
  });

  test("「自动确认到账」 off: the checkout shows what the owner saved in 「USDT 收款」", async () => {
    blank();
    address("bsc", BSC_ADDR);
    expect(await usdtOption()).not.toBeNull();
    expect(await quote()).toMatchObject({
      usdtAddress: BSC_ADDR, usdtNetwork: "BSC (BEP20)",
      networks: [{ key: "bsc", name: "BSC (BEP20)", address: BSC_ADDR, hint: "" }],
    });
  });

  test("one line per chain that is switched on; not a retired address, not somebody else's, not a chain switched off", async () => {
    blank();
    address("bsc", BSC_ADDR); address("bsc", OTHER);
    address("polygon", POLY_ADDR);
    address("arbitrum", OTHER, "retired");
    address("plasma", OTHER, "active", "agent:5");
    address("ethereum", OTHER); // ethereum is off in blank()
    const q = await quote();
    expect(q.networks.map((n: any) => [n.key, n.address])).toEqual([["bsc", BSC_ADDR], ["polygon", POLY_ADDR]]);
  });

  test("the only address is on a chain switched off: not offered, and the card says it isn't set up", async () => {
    blank();
    address("ethereum", OTHER);
    expect(await usdtOption()).toBeNull();
    const cards = (await s.call("adminPayCards", { apiKey: OWNER_KEY })).cards as { kind: string; ready: boolean }[];
    expect(cards.find((c) => c.kind === "usdt")!.ready).toBe(false);
  });

  test("the address in 收款方式库 (the method's one address) is shown too; the card already counted it", async () => {
    blank();
    method({ address: OLD_ADDR, network: "TRC20" });
    expect(await usdtOption()).not.toBeNull();
    expect(await quote()).toMatchObject({ usdtAddress: OLD_ADDR, usdtNetwork: "TRC20" });
  });

  test("older set-ups stay as they were: the method's networks first, then the usdt_address setting", async () => {
    blank();
    address("bsc", BSC_ADDR);
    setting("usdt_address", OLD_ADDR); setting("usdt_network", "Plasma 网络");
    expect(await quote()).toMatchObject({ networks: [], usdtAddress: OLD_ADDR, usdtNetwork: "Plasma 网络" });
    method({ networks: { plasma: { address: OTHER, label: "Plasma", hint: "x" } } });
    expect(await quote()).toMatchObject({ usdtAddress: OTHER, networks: [{ key: "plasma", name: "Plasma", address: OTHER, hint: "x" }] });
  });

  test("the page is told when nobody but the owner confirms: engine off and no old address the patrol reads", async () => {
    const byHand = async () => (await s.call("getStorefront", {})).settings.usdt_by_hand;
    blank();
    address("bsc", BSC_ADDR);
    expect(await byHand()).toBe("1");
    setting("usdt_engine_enabled", "1");
    expect(await byHand()).toBeUndefined();
    setting("usdt_engine_enabled", "0"); setting("usdt_address", OLD_ADDR);
    expect(await byHand()).toBeUndefined();
  });

  test("the whole way by hand: pay, paste the hash, nothing is confirmed by itself, the owner confirms", async () => {
    blank();
    address("polygon", POLY_ADDR);
    const opt = await usdtOption();
    const email = uniqueEmail();
    const placed = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: opt!.id, email, lookupPassword: PASSWORD });
    expect(placed.ok).toBe(true);
    const r = await s.call("submitPaymentProof", { orderId: placed.order.id, email, lookupPassword: PASSWORD, paymentProof: `0x${"ab".repeat(32)}`, network: "polygon" });
    expect(r).toMatchObject({ ok: true, reason: "submitted", autoConfirmed: false });
    expect((await s.call("confirmPaid", { orderId: placed.order.id, source: "admin", apiKey: OWNER_KEY })).ok).toBe(true);
  });
});

// ---- the nodes, against what they really answered on 2026-11-07 --------------------------------

describe("the chain nodes", () => {
  const TX = `0x${"cd".repeat(32)}`;
  const answers = (url: string, body: any, chainId: number) => {
    const m = body.method as string;
    if (url.includes("polygon-rpc.com")) throw new RpcError("http 401");
    if (url.includes("nullrpc.dev") || url.includes("plasma.drpc.org")) throw new RpcError("http 400");
    if (m === "eth_getLogs" && url.includes("bnbchain.org")) return { jsonrpc: "2.0", id: body.id, error: { code: -32005, message: "limit exceeded" } };
    const result = m === "eth_chainId" ? `0x${chainId.toString(16)}`
      : m === "eth_blockNumber" ? "0x64"
      : m === "eth_getBlockByNumber" ? { number: "0x60", hash: "0xaa", timestamp: "0x6000" }
      : m === "eth_getLogs" ? []
      : m === "eth_getTransactionReceipt" ? { status: "0x1", blockNumber: "0x60", blockHash: "0xaa", logs: [] }
      : null;
    return { jsonrpc: "2.0", id: body.id, result };
  };
  afterAll(() => setRpcTransport(null));

  for (const chain of ["bsc", "polygon", "arbitrum", "plasma"] as const) {
    const def = USDT_CHAINS[chain];
    test(`${chain}: the scanning source can read heights and logs, the second one can read a receipt`, async () => {
      setRpcTransport(async (url, body) => answers(url, body, def.chainId));
      const a = new EvmSource(def, def.sources.a, "a", 300);
      expect(await a.latest()).toBe(100);
      expect(await a.transfersTo([BSC_ADDR], 1, 10)).toEqual([]);
      const b = new EvmSource(def, def.sources.b, "b", 300);
      expect((await b.receipt(TX))?.status).toBe("ok");
    });
  }

  test("the older on-chain checks use the same nodes, not their own list of dead ones", () => {
    for (const cfg of [PLASMA_CONFIG, BSC_CONFIG]) for (const dead of ["plasma.drpc.org", "nullrpc.dev", "polygon-rpc.com"]) expect(cfg.rpcs.join(" ")).not.toContain(dead);
    expect(PLASMA_CONFIG.rpcs).toEqual([...USDT_CHAINS.plasma.sources.a, ...USDT_CHAINS.plasma.sources.b]);
    expect(BSC_CONFIG.rpcs[0]).toBe(USDT_CHAINS.bsc.sources.a[0]!);
  });

  test("the two sources of a chain never share a node (the second one is the check on the first)", () => {
    for (const k of CHAIN_KEYS) {
      const { a, b } = USDT_CHAINS[k].sources;
      expect(a.filter((u) => b.includes(u))).toEqual([]);
      expect(b.length).toBeGreaterThan(0);
    }
  });

  test("BSC really makes about two blocks a second now: an outage shorter than a day is scanned again, not skipped", () => {
    expect(USDT_CHAINS.bsc.blockSeconds).toBeLessThan(1);
  });
});
