// USDT 聚合收款 (phase5-usdt.md): the engine against fake nodes that answer in
// the real JSON-RPC format (tests/fake-chain.ts). Covers the plan's list:
// fake token contract, same hash two orders, under / over payment, expiry,
// grace, wrong EVM chain, node timeout, two sources disagree, reorg
// disappearance — plus the breaker, the shadow week, the address 24 h change,
// ≥ ¥200 USDT only, and that nothing changes while the switches are off.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { Ctx } from "../src/space-sdk";
import { FakeChain, rpcEnv, startFakeRpc } from "./fake-chain";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const BSC_USDT = "0x55d398326f99059ff775485246999027b3197955";
const POLY_USDT = "0xc2132d05d31c914a87c6611c10748aeb04b58e8f";
const ADDR = "0x7a16ff8270133f063aab6c9977183d9e72835428";
const ADDR2 = "0x4b20993bc481177ec7e8f571cecae8a9e22c02db";
const PASSWORD = "lookup-1234";

const bsc = new FakeChain("bsc", 56, BSC_USDT, 18, 3);
const polygon = new FakeChain("polygon", 137, POLY_USDT, 6, 2);
const rpc = startFakeRpc({ bsc, polygon });
const env = rpcEnv(rpc.url, ["bsc", "plasma", "polygon", "arbitrum", "ethereum"]);
Object.assign(process.env, env);

let s: TestServer;
let ctx: Ctx;
let engine: typeof import("../src/chain/engine");
let alerts: string[] = [];
let usdtOpt = 0, alipayOpt = 0;

beforeAll(async () => {
  s = await startServer(env);
  const d = drizzle(s.db);
  ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
  engine = await import("../src/chain/engine");
  await import("../src/modules/usdt"); // the confirmers and customer emails, as in the jobs process
  const { captureTelegram } = await import("../src/core/alerts");
  captureTelegram((t) => alerts.push(t));
  const { resolveSpecOptions } = await import("../src/actions");
  const opts = await resolveSpecOptions(ctx, { id: 1 });
  usdtOpt = opts.payments.find((p) => p.methodKey === "usdt")!.id;
  alipayOpt = opts.payments.find((p) => p.methodKey !== "usdt")!.id;
  // stock for spec 1, so a confirmed order is delivered at once
  s.db.exec("UPDATE specs SET inventory_mode = 'pool' WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.exec("DELETE FROM voucher_pools");
  for (let i = 0; i < 60; i++) s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, ?, ?, 'available', ?)").run(`plain:UE-${i}`, `UE-${i}`, Date.now());
  // only BSC and Polygon in these tests, on our own test addresses
  s.db.exec("UPDATE usdt_chains SET enabled = CASE WHEN chain IN ('bsc','polygon') THEN 1 ELSE 0 END");
  s.db.exec("DELETE FROM usdt_addresses");
  s.db.query("INSERT INTO usdt_addresses (owner, chain, address, status, sort, created_at, activated_at) VALUES ('platform', 'bsc', ?, 'active', 0, ?, ?)").run(ADDR, Date.now(), Date.now());
}, 120_000);
afterAll(async () => {
  rpc.stop();
  // Windows may keep the temp database busy for a moment after this process used it in-process
  try { await s?.stop(); } catch (e) { console.warn("[usdt-engine.test] temp dir not removed:", e instanceof Error ? e.message : e); }
});

const set = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
const payOf = (id: string) => s.db.query("SELECT p.* FROM payments p JOIN payment_items i ON i.payment_id = p.id WHERE i.ref_kind = 'order' AND i.ref_id = ?").get(id) as any;
const dep = (txid: string) => s.db.query("SELECT * FROM chain_deposits WHERE txid = ?").get(txid) as any;
const tick = () => engine.engineTick(ctx);
const place = async (opt = usdtOpt, extra: Record<string, unknown> = {}) => {
  const email = uniqueEmail();
  const r = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: opt, email, lookupPassword: PASSWORD, ...extra });
  return { id: r.order?.id as string, email, r };
};
const open = async (o: { id: string; email: string }, chain = "bsc", kind = "order") => s.call("usdtOpenIntent", { kind, id: o.id, email: o.email, secret: PASSWORD, chain });
/** only this payment's reservations are live (so under / over payment has one candidate) */
const isolate = (...ids: string[]) => {
  const keep = ids.map((i) => payOf(i).id);
  s.db.query(`UPDATE usdt_slots SET active = 0 WHERE payment_id NOT IN (${keep.map(() => "?").join(",")})`).run(...keep);
};

describe("switches off: nothing changes", () => {
  test("no intent, the old random rate, migration seeds", async () => {
    const o = await place();
    expect(Number(order(o.id).usdt_rate)).toBeGreaterThan(6.64);
    expect(Number(order(o.id).usdt_rate)).toBeLessThan(6.6501);
    const r = await open(o);
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("usdt_engine_off");
    expect((await s.call("usdtChains", {})).enabled).toBe(false);
    expect(await tick()).toEqual([]); // the scanner does nothing at all
    expect(rpc.calls.length).toBe(0);
    const chains = s.db.query("SELECT chain FROM usdt_chains ORDER BY sort").all().map((r: any) => r.chain);
    expect(chains).toEqual(["bsc", "plasma", "polygon", "arbitrum", "ethereum"]);
    expect((s.db.query("SELECT depends_on FROM ai_faq WHERE question = 'USDT 怎么付？' ORDER BY id LIMIT 1").get() as any).depends_on).toBe("usdt_engine_enabled=0");
    // the old manual confirm still works
    expect((await s.call("confirmPaid", { orderId: o.id, source: "admin", apiKey: OWNER_KEY })).ok).toBe(true);
  });
});

describe("engine on", () => {
  beforeAll(() => set("usdt_engine_enabled", "1"));

  test("an exact payment: seen → confirming → confirmed and delivered; re-checked after 10 minutes", async () => {
    const o = await place();
    expect(order(o.id).usdt_rate).toBe("7"); // no random rate with the engine
    const r = await open(o);
    expect(r.ok).toBe(true);
    expect(r.status.amount).toBe("25.16"); // 176 / 7 = 25.142857 → 25.15 + tail 0.01
    expect(r.status.address).toBe(ADDR);
    expect(r.status.state).toBe("awaiting");
    expect((await open(o)).status.amount).toBe("25.16"); // reopening keeps the same amount
    const o2 = await place();
    expect((await open(o2)).status.amount).toBe("25.17"); // the next order gets the next tail
    const txid = bsc.sendNow(ADDR, "25.16");
    await tick();
    expect(dep(txid).status).toBe("seen");
    const seen = await s.call("usdtIntentStatus", { token: r.token });
    expect(seen.status.state).toBe("seen");
    expect(order(o.id).status).toBe("已提交");
    bsc.finalizeAll();
    await tick();
    expect(dep(txid).status).toBe("matched");
    expect(order(o.id).status).toBe("已交付");
    const p = payOf(o.id);
    expect(p.status).toBe("paid");
    expect(p.paid_usdt_micro).toBe(25_160_000);
    expect(p.usdt_state).toBe("paid");
    expect((await s.call("usdtIntentStatus", { token: r.token })).status.state).toBe("paid");
    s.db.query("UPDATE chain_deposits SET recheck_at = ? WHERE txid = ?").run(Date.now() - 1, txid);
    await tick();
    expect(dep(txid).rechecked_at).toBeGreaterThan(0);
  });

  test("a fake token with the same amount is never seen; the same hash cannot pay a second order", async () => {
    const o = await place();
    const r = await open(o);
    const fake = bsc.sendNow(ADDR, r.status.amount, { contract: "0x00000000000000000000000000000000deadbeef" });
    bsc.finalizeAll();
    await tick();
    expect(dep(fake)).toBeNull();
    expect(order(o.id).status).toBe("已提交");
    const hint = await s.call("usdtSubmitHint", { token: r.token, txid: fake });
    expect(hint.found).toBe(0);
    // the hash that paid the first order, offered for this one
    const used = (s.db.query("SELECT txid FROM chain_deposits WHERE status = 'matched' ORDER BY id LIMIT 1").get() as any).txid;
    await s.call("usdtSubmitHint", { token: r.token, txid: used });
    await tick();
    expect(payOf(o.id).status).toBe("pending");
    const d = dep(used);
    const m = await s.call("adminUsdtMatchDeposit", { apiKey: OWNER_KEY, depositId: d.id, kind: "order", id: o.id });
    expect(m.ok).toBe(false);
    expect(m.reason).toStartWith("not_unmatched");
  });

  test("underpaid: 已收到 a，还差 b, an email, then the top-up completes it", async () => {
    const o = await place();
    const r = await open(o);
    isolate(o.id);
    const due = Number(r.status.amount);
    const t1 = bsc.sendNow(ADDR, "20");
    bsc.finalizeAll();
    await tick();
    expect(dep(t1).status).toBe("matched");
    let st = (await s.call("usdtIntentStatus", { token: r.token })).status;
    expect(st.state).toBe("underpaid");
    expect(st.received).toBe("20.00");
    expect(Number(st.remaining)).toBeCloseTo(due - 20, 6);
    expect(order(o.id).status).toBe("已提交");
    expect(s.db.query("SELECT 1 FROM email_logs WHERE template_key = 'usdt_underpaid' AND recipient = ?").get(o.email)).not.toBeNull();
    const top = await s.call("usdtRequestTopup", { token: r.token });
    expect(top.ok).toBe(true);
    expect(top.status.topup).toBe(true);
    expect(Number(top.status.amount)).toBeGreaterThan(due - 20);
    expect(Number(top.status.amount)).toBeLessThanOrEqual(Math.ceil((due - 20) * 100) / 100 + 0.3 + 1e-9);
    const t2 = bsc.sendNow(ADDR, top.status.amount);
    bsc.finalizeAll();
    await tick();
    expect(dep(t2).status).toBe("matched");
    expect(order(o.id).status).toBe("已交付");
    st = (await s.call("usdtIntentStatus", { token: r.token })).status;
    expect(st.state).toBe("paid");
  });

  test("overpaid: under 1 USDT is kept, 1 USDT or more goes to the refund list and is refunded", async () => {
    const a = await place();
    const ra = await open(a);
    isolate(a.id);
    const ta = bsc.sendNow(ADDR, (Number(ra.status.amount) + 0.5).toFixed(2));
    bsc.finalizeAll();
    await tick();
    expect(order(a.id).status).toBe("已交付");
    expect(dep(ta).overpaid_micro).toBe(500_000);
    expect(dep(ta).refund_status).toBe("none");
    const b = await place();
    const rb = await open(b);
    isolate(b.id);
    const tb = bsc.sendNow(ADDR, (Number(rb.status.amount) + 2).toFixed(2));
    bsc.finalizeAll();
    await tick();
    expect(order(b.id).status).toBe("已交付");
    expect(dep(tb).refund_status).toBe("pending");
    const list = await s.call("adminUsdtListDeposits", { apiKey: OWNER_KEY, filter: "refund" });
    expect(list.deposits.some((x: any) => x.txid === tb && x.overpaid === "2.00")).toBe(true);
    const refundTx = "0x" + "ab".repeat(32);
    expect((await s.call("adminUsdtMarkRefunded", { apiKey: OWNER_KEY, depositId: dep(tb).id, refundTxid: refundTx })).ok).toBe(true);
    expect(dep(tb).refund_status).toBe("done");
    expect(s.db.query("SELECT 1 FROM email_logs WHERE template_key = 'usdt_overpay_refunded' AND recipient = ?").get(b.email)).not.toBeNull();
  });

  test("two open orders and an amount that fits neither exactly → 待匹配; matched by hand after a chain re-check", async () => {
    const m1 = await place(), m2 = await place();
    const r1 = await open(m1);
    await open(m2);
    isolate(m1.id, m2.id);
    const t = bsc.sendNow(ADDR, (Number(r1.status.amount) + 0.37).toFixed(2));
    bsc.finalizeAll();
    await tick();
    expect(dep(t).status).toBe("unmatched");
    expect(alerts.some((a) => a.includes("没对上订单"))).toBe(true);
    const list = await s.call("adminUsdtListDeposits", { apiKey: OWNER_KEY, filter: "unmatched" });
    expect(list.deposits.some((x: any) => x.txid === t)).toBe(true);
    const m = await s.call("adminUsdtMatchDeposit", { apiKey: OWNER_KEY, depositId: dep(t).id, kind: "order", id: m1.id });
    expect(m.ok).toBe(true);
    expect(order(m1.id).status).toBe("已交付");
    expect(order(m2.id).status).toBe("已提交");
  });

  test("lock ran out: the page says expired; an exact transfer within the grace period still counts, after it → 待匹配", async () => {
    const e = await place();
    const r = await open(e);
    isolate(e.id);
    s.db.query("UPDATE usdt_slots SET expires_at = ? WHERE payment_id = ?").run(Date.now() - 1000, payOf(e.id).id);
    expect((await s.call("usdtIntentStatus", { token: r.token })).status.state).toBe("expired");
    bsc.sendNow(ADDR, r.status.amount);
    bsc.finalizeAll();
    await tick();
    expect(order(e.id).status).toBe("已交付");
    const late = await place();
    const rl = await open(late);
    isolate(late.id);
    s.db.query("UPDATE usdt_slots SET expires_at = ?, grace_until = ? WHERE payment_id = ?").run(Date.now() - 600_000, Date.now() - 300_000, payOf(late.id).id);
    const t = bsc.sendNow(ADDR, rl.status.amount);
    bsc.finalizeAll();
    await tick();
    expect(dep(t).status).toBe("unmatched");
    expect(order(late.id).status).toBe("已提交");
  });

  test("the right address on the wrong EVM chain → 待匹配, never this order", async () => {
    s.db.query("INSERT INTO usdt_addresses (owner, chain, address, status, sort, created_at, activated_at) VALUES ('platform', 'polygon', ?, 'active', 0, ?, ?)").run(ADDR, Date.now(), Date.now());
    const w = await place();
    const r = await open(w, "bsc");
    isolate(w.id);
    const t = polygon.sendNow(ADDR, r.status.amount);
    polygon.finalizeAll(40);
    await tick();
    expect(dep(t).chain).toBe("polygon");
    expect(dep(t).status).toBe("unmatched");
    expect(order(w.id).status).toBe("已提交");
  });

  test("a node that answers for another chain, a node that times out, a node that is down: nothing confirmed, retried", async () => {
    const o = await place();
    const r = await open(o);
    isolate(o.id);
    const t = bsc.sendNow(ADDR, r.status.amount);
    bsc.finalizeAll();
    const cursor = s.db.query("SELECT value FROM job_state WHERE key = 'usdt_cursor_bsc'").get() as any;
    const { setRpcTransport } = await import("../src/chain/evm");
    for (const mode of ["wrongChain", "hang", "down"] as const) {
      setRpcTransport(null); // forget which nodes answered the right chain id (normally kept 10 minutes)
      bsc.a = { [mode]: true };
      const rep = (await tick()).find((x) => x.chain === "bsc")!;
      expect(rep.ok).toBe(false);
      expect(dep(t)).toBeNull();
      expect(order(o.id).status).toBe("已提交");
      expect((s.db.query("SELECT value FROM job_state WHERE key = 'usdt_cursor_bsc'").get() as any).value).toBe(cursor.value);
    }
    bsc.a = {};
    await tick();
    expect(order(o.id).status).toBe("已交付");
  });

  test("above the threshold both sources must agree: B down → wait; B disagrees → held + alert; the owner releases it", async () => {
    set("usdt_dual_source_min_cny", "100");
    try {
      const o = await place();
      const r = await open(o);
      isolate(o.id);
      const t = bsc.sendNow(ADDR, r.status.amount);
      bsc.finalizeAll();
      bsc.b = { down: true };
      await tick();
      expect(dep(t).status).toBe("seen"); // not decided: retried
      expect(dep(t).finalized).toBe(0);
      bsc.b = { hide: new Set([t]) };
      alerts = [];
      await tick();
      expect(dep(t).status).toBe("held");
      expect(dep(t).source_b_ok).toBe(-1);
      expect(alerts.some((a) => a.includes("两个数据源不一致"))).toBe(true);
      expect(order(o.id).status).toBe("已提交");
      bsc.b = {};
      expect((await s.call("adminUsdtReleaseHeld", { apiKey: OWNER_KEY, depositId: dep(t).id })).ok).toBe(true);
      await tick();
      expect(order(o.id).status).toBe("已交付");
      // both agree from the start: straight through
      const o2 = await place();
      const r2 = await open(o2);
      isolate(o2.id);
      const t2 = bsc.sendNow(ADDR, r2.status.amount);
      bsc.finalizeAll();
      await tick();
      expect(dep(t2).source_b_ok).toBe(1);
      expect(order(o2.id).status).toBe("已交付");
    } finally {
      set("usdt_dual_source_min_cny", "1000");
    }
  });

  test("a confirmed deposit that vanishes (reorg): delivery frozen, alert; the third anomaly trips the breaker until reset", async () => {
    const o = await place();
    s.db.query("UPDATE orders SET risk_score = 90 WHERE id = ?").run(o.id); // held for review after payment, so not delivered yet
    const r = await open(o);
    isolate(o.id);
    const t = bsc.sendNow(ADDR, r.status.amount);
    bsc.finalizeAll();
    await tick();
    expect(order(o.id).status).toBe("已支付");
    bsc.drop(t);
    s.db.query("UPDATE chain_deposits SET recheck_at = ? WHERE txid = ?").run(Date.now() - 1, t);
    alerts = [];
    await tick();
    expect(dep(t).status).toBe("reorged");
    const holds = s.db.query("SELECT source FROM order_holds WHERE ref_kind = 'order' AND ref_id = ? AND released_at IS NULL").all(o.id).map((x: any) => x.source);
    expect(holds).toContain("payment_check");
    expect(alerts.some((a) => a.includes("链上消失"))).toBe(true);
    // anomalies so far: one disagreement + this one; a third trips the breaker
    expect(engine.engineBreaker(ctx).tripped).toBe(false);
    set("usdt_dual_source_min_cny", "100");
    const o3 = await place();
    const r3 = await open(o3);
    isolate(o3.id);
    const t3 = bsc.sendNow(ADDR, r3.status.amount);
    bsc.finalizeAll();
    bsc.b = { amountOff: new Set([t3]) };
    await tick();
    bsc.b = {};
    set("usdt_dual_source_min_cny", "1000");
    expect(dep(t3).status).toBe("held");
    expect(engine.engineBreaker(ctx).tripped).toBe(true);
    // tripped: read-only — an exact payment is recorded but not confirmed
    const o4 = await place();
    const r4 = await open(o4);
    isolate(o4.id);
    const t4 = bsc.sendNow(ADDR, r4.status.amount);
    bsc.finalizeAll();
    await tick();
    expect(dep(t4).status).toBe("queued");
    expect(order(o4.id).status).toBe("已提交");
    expect((await s.call("adminUsdtResetBreaker", { apiKey: OWNER_KEY })).ok).toBe(true);
    await tick();
    expect(order(o4.id).status).toBe("已交付");
  });

  test("a cart pays once (lead order) and every item is delivered", async () => {
    const email = uniqueEmail();
    const c = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 2 }], paymentOptionId: usdtOpt, email, lookupPassword: PASSWORD });
    expect(c.ok).toBe(true);
    const r = await open({ id: c.leadOrderId, email });
    expect(r.status.amount).toBe("50.30"); // 352 / 7 = 50.285714 → 50.29 + 0.01
    isolate(c.leadOrderId);
    bsc.sendNow(ADDR, r.status.amount);
    bsc.finalizeAll();
    await tick();
    for (const o of c.orders) expect(order(o.id).status).toBe("已交付");
  });

  test("with the engine on, USDT is never confirmed by hand; a pasted hash is only a hint", async () => {
    const o = await place();
    const c = await s.call("confirmPaid", { orderId: o.id, source: "admin", apiKey: OWNER_KEY });
    expect(c.ok).toBe(false);
    expect(c.reason).toStartWith("usdt_chain_only");
    const p = await s.call("submitPaymentProof", { orderId: o.id, email: o.email, lookupPassword: PASSWORD, paymentProof: "0x" + "cd".repeat(32) });
    expect(p.reason).toBe("hint_recorded");
    expect(p.autoConfirmed).toBe(false);
    expect(order(o.id).status).toBe("已提交");
  });

  test("admin overview and the chain settings", async () => {
    const ov = await s.call("adminUsdtOverview", { apiKey: OWNER_KEY });
    expect(ov.ok).toBe(true);
    expect(ov.engineOn).toBe(true);
    expect(ov.chains.find((c: any) => c.chain === "bsc").contract).toBe(BSC_USDT);
    expect(ov.chains.find((c: any) => c.chain === "bsc").head.latest).toBeGreaterThan(0);
    const saved = await s.call("adminUsdtSaveChain", { apiKey: OWNER_KEY, chain: "polygon", enabled: true, sort: 0, recommended: true, more: false, feeText: "很便宜", feeTextEn: "cheap", etaText: "1 分钟", etaTextEn: "1 min", minConfirmations: 40 });
    expect(saved.ok).toBe(true);
    const chains = (await s.call("usdtChains", {})).chains;
    expect(chains[0].chain).toBe("polygon");
    expect(chains.filter((c: any) => c.recommended).map((c: any) => c.chain)).toEqual(["polygon"]);
  });
});

describe("receiving addresses: TOTP + 24 h through the delayed-change module", () => {
  test("add waits 24 h (or the owner's early release); another owner cannot take the same address; retire keeps scanning", async () => {
    const r = await s.call("adminUsdtRequestAddress", { apiKey: OWNER_KEY, action: "add", chains: ["bsc"], address: ADDR2 });
    expect(r.ok).toBe(true);
    expect(r.effectiveAt).toBeGreaterThan(Date.now() + 23 * 3600_000);
    expect(s.db.query("SELECT 1 FROM usdt_addresses WHERE address = ? AND status = 'active'").get(ADDR2)).toBeNull();
    expect((await s.call("adminUsdtOverview", { apiKey: OWNER_KEY })).pending.some((p: any) => p.id === r.id)).toBe(true);
    expect((await s.call("adminReleaseDelayedChange", { apiKey: OWNER_KEY, confirmKey: OWNER_KEY, id: r.id })).ok).toBe(true);
    expect(s.db.query("SELECT 1 FROM usdt_addresses WHERE address = ? AND chain = 'bsc' AND status = 'active'").get(ADDR2)).not.toBeNull();
    const agent = await engine.requestAddressChange(ctx, { owner: "agent:1", chains: ["bsc"], address: ADDR2, action: "add" }, { requestedBy: "agent:1", totpVerified: true, notify: [] });
    expect(agent.ok).toBe(false);
    if (!agent.ok) expect(agent.reason).toStartWith("address_taken");
    const noTotp = await engine.requestAddressChange(ctx, { owner: "platform", chains: ["polygon"], address: ADDR2, action: "add" }, { requestedBy: "x", totpVerified: false, notify: [] });
    expect(noTotp.ok).toBe(false);
    const ret = await s.call("adminUsdtRequestAddress", { apiKey: OWNER_KEY, action: "retire", chains: ["bsc"], address: ADDR2 });
    await s.call("adminReleaseDelayedChange", { apiKey: OWNER_KEY, confirmKey: OWNER_KEY, id: ret.id });
    const row = s.db.query("SELECT status, scan_until FROM usdt_addresses WHERE address = ? AND chain = 'bsc'").get(ADDR2) as any;
    expect(row.status).toBe("retired");
    expect(row.scan_until).toBeGreaterThan(Date.now() + 29 * 86400_000);
  });
});

describe("≥ ¥200 → USDT only (allowedMethods)", () => {
  beforeAll(() => set("usdt_only_threshold_enabled", "1"));
  afterAll(() => set("usdt_only_threshold_enabled", "0"));

  test("this payment, or it plus 24 h of Alipay / WeChat by the same email; whitelist; the page asks the same function", async () => {
    const small = await place(alipayOpt);
    expect(small.r.ok).toBe(true); // ¥176 < ¥200
    const email = uniqueEmail();
    const cart = await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 2 }], paymentOptionId: alipayOpt, email, lookupPassword: PASSWORD });
    expect(cart.ok).toBe(false);
    expect(cart.reason).toStartWith("usdt_only");
    expect((await s.call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 2 }], paymentOptionId: usdtOpt, email, lookupPassword: PASSWORD })).ok).toBe(true);
    // the same email paid ¥50 by Alipay an hour ago → 50 + 176 ≥ 200
    const prior = await place(alipayOpt);
    s.db.query("INSERT INTO payments (id, site_id, collector, channel, method_key, instance_key, amount_fen, usdt_micro, paid_fen, status, proof, paid_source, paid_at, created_at, updated_at) VALUES ('PAY-ACC-1', 'main', 'platform', 'alipay_wap', 'alipay_wap', '', 5000, 0, 5000, 'paid', '', 'test', ?, ?, ?)").run(Date.now() - 3600_000, Date.now(), Date.now());
    s.db.query("INSERT INTO payment_items (payment_id, ref_kind, ref_id, role, amount_fen, seq) VALUES ('PAY-ACC-1', 'order', ?, 'item', 5000, 0)").run(prior.id);
    const again = await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: alipayOpt, email: prior.email, lookupPassword: PASSWORD });
    expect(again.ok).toBe(false);
    expect(again.reason).toStartWith("usdt_only");
    set("usdt_only_whitelist", `someone@else.com, ${prior.email.toUpperCase()}`);
    expect((await s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: alipayOpt, email: prior.email, lookupPassword: PASSWORD })).ok).toBe(true);
    set("usdt_only_whitelist", "");
    const d = await s.call("getAllowedMethods", { methods: ["usdt", "alipay"], amountYuan: 250 });
    expect(d.usdtOnly).toBe(true);
    expect(d.allowed).toEqual(["usdt"]);
    expect((await s.call("getAllowedMethods", { methods: ["usdt", "alipay"], amountYuan: 150 })).allowed).toEqual(["usdt", "alipay"]);
    const { allowedMethods } = await import("../src/core/allowed_methods");
    expect((await allowedMethods(ctx, { methods: ["usdt", "alipay"], amountFen: 99_999, wholesaler: true })).allowed).toEqual(["usdt", "alipay"]);
  });
});

const payRef = (kind: string, id: string) => s.db.query("SELECT p.* FROM payments p JOIN payment_items i ON i.payment_id = p.id WHERE i.ref_kind = ? AND i.ref_id = ?").get(kind, id) as any;
const isolatePay = (pid: string) => s.db.query("UPDATE usdt_slots SET active = 0 WHERE payment_id != ?").run(pid);

describe("card application / card recharge pay through the sheet and confirm automatically", () => {
  beforeAll(() => set("usdt_engine_enabled", "1"));

  test("a card application: opened with its ID number, paid exactly → 已支付, queued for the card desk", async () => {
    const email = uniqueEmail();
    const id = `CARD-T-${Date.now()}`;
    s.db.query("INSERT INTO card_applications (id, holder_name, email, lookup_secret_hash, due_yuan, usdt_amount, usdt_rate, payment_method, payment_name, status, site_id, collector, created_at, updated_at) VALUES (?, 'ZHANG SAN', ?, ?, '100.00', '14.2857', '7', 'usdt', 'USDT', '已提交', 'main', 'platform', ?, ?)")
      .run(id, email, await Bun.password.hash("ID123456"), Date.now(), Date.now());
    expect((await s.call("usdtOpenIntent", { kind: "card_application", id, email, secret: "wrong", chain: "bsc" })).ok).toBe(false);
    const r = await s.call("usdtOpenIntent", { kind: "card_application", id, email, secret: "ID123456", chain: "bsc" });
    expect(r.ok).toBe(true);
    expect(r.status.amount).toBe("14.30"); // 14.2857 → 14.29 + 0.01
    isolatePay(payRef("card_application", id).id);
    const t = bsc.sendNow(ADDR, r.status.amount);
    bsc.finalizeAll();
    await tick();
    const row = s.db.query("SELECT status, fulfillment_status fs, payment_proof pp FROM card_applications WHERE id = ?").get(id) as any;
    expect(row.status).toBe("已支付");
    expect(row.fs).toBe("待人工");
    expect(row.pp).toBe(t);
    expect(dep(t).status).toBe("matched");
  });

  test("a card recharge: opened with its number + email, paid exactly → 已支付", async () => {
    const email = uniqueEmail();
    const id = `TOPUP-T-${Date.now()}`;
    s.db.query("INSERT INTO card_recharges (id, card_number, card_last4, email, amount_usd, amount_cny, due_yuan, usdt_amount, usdt_rate, payment_method, payment_name, status, site_id, collector, created_at, updated_at) VALUES (?, 'cn1:test', '1234', ?, '10', '70', '70.00', '10.0000', '7', 'usdt', 'USDT', '已提交', 'main', 'platform', ?, ?)")
      .run(id, email, Date.now(), Date.now());
    expect((await s.call("usdtOpenIntent", { kind: "card_recharge", id, email: "other@example.com", secret: id, chain: "bsc" })).ok).toBe(false);
    const r = await s.call("usdtOpenIntent", { kind: "card_recharge", id, email, secret: id, chain: "bsc" });
    expect(r.status.amount).toBe("10.01");
    isolatePay(payRef("card_recharge", id).id);
    bsc.sendNow(ADDR, r.status.amount);
    bsc.finalizeAll();
    await tick();
    expect((s.db.query("SELECT status FROM card_recharges WHERE id = ?").get(id) as any).status).toBe("已支付");
  });

  test("no proof needed for a USDT card order once the engine is on; other methods still need one", async () => {
    const base = { holderName: "LI SI", idNumber: "ID998877", phone: "13800000000", email: uniqueEmail(), firstTopupUsd: 10, paymentName: "x" };
    expect((await s.call("applyForCard", { ...base, paymentMethod: "alipay" })).reason).toContain("proof_required"); // main 10-23: the field check answers first (proof_required);
    expect((await s.call("applyForCard", { ...base, paymentMethod: "usdt" })).reason).not.toContain("proof_required");
    set("usdt_engine_enabled", "0");
    expect((await s.call("applyForCard", { ...base, paymentMethod: "usdt" })).reason).toContain("proof_required");
    set("usdt_engine_enabled", "1");
  });
});

describe("wholesaler recharge on the engine (platform pool, not subject to ≥ ¥200)", () => {
  beforeAll(() => { set("usdt_engine_enabled", "1"); set("usdt_only_threshold_enabled", "1"); });
  afterAll(() => set("usdt_only_threshold_enabled", "0"));

  test("open an amount → exact amount on the platform's address → credited what arrived, once; the old hash path becomes a hint", async () => {
    const c = await s.call("adminCreateWholesaler", { apiKey: OWNER_KEY, name: `WH-USDT-${Date.now()}`, contact: "" });
    expect(c.ok).toBe(true);
    const key = c.apiKey as string;
    expect((await s.call("wholesalerGetRechargeInfo", { wholesalerKey: key })).engineOn).toBe(true);
    expect((await s.call("wholesalerOpenRecharge", { wholesalerKey: key, amountUsdt: "5", chain: "bsc" })).reason).toBe("below_min_recharge");
    expect((await s.call("wholesalerSubmitRechargeTx", { wholesalerKey: key, txid: "0x" + "ee".repeat(32), amountUsdt: "500" })).reason).toStartWith("use_open_recharge");
    const o = await s.call("wholesalerOpenRecharge", { wholesalerKey: key, amountUsdt: "500", chain: "bsc" });
    expect(o.ok).toBe(true);
    expect(o.status.address).toBe(ADDR); // the platform's pool
    expect(o.status.amount).toBe("500.01");
    expect((await s.call("wholesalerOpenRecharge", { wholesalerKey: key, amountUsdt: "500", chain: "bsc" })).rechargeId).toBe(o.rechargeId); // asked again: same one
    const hint = await s.call("wholesalerSubmitRechargeTx", { wholesalerKey: key, txid: "0x" + "ef".repeat(32), amountUsdt: "500" });
    expect(hint.reason).toBe("hint_recorded");
    isolatePay(payRef("wholesaler_recharge", o.rechargeId).id);
    const t = bsc.sendNow(ADDR, o.status.amount);
    bsc.finalizeAll();
    await tick();
    const st = await s.call("wholesalerRechargeStatus", { wholesalerKey: key, rechargeId: o.rechargeId });
    expect(st.rechargeStatus).toBe("已入账");
    expect(st.creditedUsdt).toBe("500.01");
    expect(st.status.state).toBe("paid");
    expect((s.db.query("SELECT balance_cents b FROM wholesalers WHERE id = ?").get(c.id) as any).b).toBe(500_010_000);
    expect(s.db.query("SELECT COUNT(*) n FROM wholesaler_ledger WHERE wholesaler_id = ? AND kind = 'recharge' AND ref_id = ?").get(c.id, t)).toEqual({ n: 1 });
    // overpaid within the limit: everything is credited, nothing goes to the refund list
    const o2 = await s.call("wholesalerOpenRecharge", { wholesalerKey: key, amountUsdt: "300", chain: "bsc" });
    isolatePay(payRef("wholesaler_recharge", o2.rechargeId).id);
    const t2 = bsc.sendNow(ADDR, "330");
    bsc.finalizeAll();
    await tick();
    expect((await s.call("wholesalerRechargeStatus", { wholesalerKey: key, rechargeId: o2.rechargeId })).creditedUsdt).toBe("330.00");
    expect(dep(t2).refund_status).toBe("");
    expect((s.db.query("SELECT balance_cents b FROM wholesalers WHERE id = ?").get(c.id) as any).b).toBe(830_010_000);
    // engine off: the new call says so, the old path is back
    set("usdt_engine_enabled", "0");
    expect((await s.call("wholesalerOpenRecharge", { wholesalerKey: key, amountUsdt: "500", chain: "bsc" })).reason).toStartWith("usdt_engine_off");
    expect((await s.call("wholesalerSubmitRechargeTx", { wholesalerKey: key, txid: "0x" + "ee".repeat(32), amountUsdt: "500" })).reason).not.toStartWith("use_open_recharge");
    set("usdt_engine_enabled", "1");
  });
});

describe("the Alipay restricted period is one rule inside allowedMethods", () => {
  test("registered as alipay_limit; the checkout and the create actions get the same refusal alipayRefusal gives", async () => {
    const { allowedMethods, registeredRules, ruleRefusal } = await import("../src/core/allowed_methods");
    expect(registeredRules()).toContain("alipay_limit");
    // the test database has no Alipay account → alipay_not_configured, exactly as before
    const d = await allowedMethods(ctx, { methods: ["alipay_wap", "usdt"], amountFen: 10_000 });
    expect(d.allowed).toEqual(["usdt"]);
    expect(d.refused.alipay_wap).toStartWith("alipay_not_configured");
    expect(await ruleRefusal(ctx, "alipay_limit", { method: "alipay_wap", amountFen: 10_000, instanceKey: "" })).toStartWith("alipay_not_configured");
    expect(await ruleRefusal(ctx, "alipay_limit", { method: "usdt", amountFen: 10_000 })).toBeNull();
    expect(await ruleRefusal(ctx, "no_such_rule", { method: "alipay_wap", amountFen: 1 })).toStartWith("rule_missing");
    const page = await s.call("getAllowedMethods", { methods: ["alipay_wap", "usdt"], amountYuan: 100 });
    expect(page.allowed).toEqual(["usdt"]);
  });
});

describe("the payment sheet's QR code (web/src/qr.ts)", () => {
  test("a 0x address is a version 3 code with finder patterns and valid level-M format bits in both copies", async () => {
    const { encodeQr } = await import("../../web/src/qr");
    const m = encodeQr(ADDR);
    expect(m.length).toBe(29);
    const size = m.length;
    for (const [x0, y0] of [[0, 0], [size - 7, 0], [0, size - 7]] as const) {
      for (let d = 0; d < 7; d++) {
        expect(m[y0]![x0 + d]).toBe(true); // finder outer ring
        expect(m[y0 + 6]![x0 + d]).toBe(true);
      }
      expect(m[y0 + 3]![x0 + 3]).toBe(true); // finder core
      expect(m[y0 + 1]![x0 + 1]).toBe(false);
    }
    const b = (x: number, y: number) => (m[y]![x] ? 1 : 0);
    let f1 = 0, f2 = 0;
    const first = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
    first.forEach(([x, y], i) => { f1 |= b(x!, y!) << i; });
    for (let i = 0; i < 8; i++) f2 |= b(size - 1 - i, 8) << i;
    for (let i = 8; i < 15; i++) f2 |= b(8, size - 15 + i) << i;
    expect(f1).toBe(f2);
    const raw = f1 ^ 0x5412;
    let rem = raw >>> 10;
    const data = rem;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    expect(((data << 10) | (rem & 0x3ff)) ^ 0x5412).toBe(f1); // BCH(15,5) checks out
    expect(data >>> 3).toBe(0); // error correction level M
    expect(b(8, size - 8)).toBe(1); // the dark module
  });
});

describe("shadow week (engine off, log only) and the rate guard", () => {
  test("old-flow orders are matched in the log only, compared with what the old flow did", async () => {
    set("usdt_engine_enabled", "0");
    set("usdt_engine_shadow", "1");
    try {
      const o = await place();
      const amount = order(o.id).usdt_amount as string; // random-rate amount, 6 decimals
      const t = bsc.sendNow(ADDR, amount);
      bsc.finalizeAll();
      await tick();
      expect(dep(t).status).toBe("shadow");
      expect(JSON.parse(dep(t).shadow_json).would.map((w: any) => w.id)).toEqual([o.id]);
      expect(order(o.id).status).toBe("已提交"); // nothing confirmed
      let rep = engine.shadowReport(ctx);
      expect(rep.rows.find((r) => r.txid === t)!.agree).toBe(false);
      s.db.query("UPDATE orders SET payment_proof = ? WHERE id = ?").run(t, o.id); // the old flow confirmed it with this hash
      rep = engine.shadowReport(ctx);
      expect(rep.rows.find((r) => r.txid === t)!.agree).toBe(true);
    } finally {
      set("usdt_engine_shadow", "0");
    }
  });

  test("the operator's rate against OKX / Binance C2C: alert only above the limit, skipped when both fail", async () => {
    const { rateGuardTick, setRateFetch } = await import("../src/chain/rate_guard");
    set("global_usdt_rate", "7");
    const okx = (p: string) => new Response(JSON.stringify({ data: { sell: [{ price: p }, { price: p }, { price: p }] } }));
    const bn = (p: string) => new Response(JSON.stringify({ data: [{ adv: { price: p } }, { adv: { price: p } }] }));
    setRateFetch(async (url) => (url.includes("okx") ? okx("6.80") : bn("6.75")));
    alerts = [];
    const r = await rateGuardTick(ctx);
    expect(r!.reference).toBe(6.8);
    expect(r!.alerted).toBe(true);
    expect(alerts.some((a) => a.includes("汇率"))).toBe(true);
    setRateFetch(async (url) => (url.includes("okx") ? okx("7.05") : bn("6.9")));
    expect((await rateGuardTick(ctx))!.alerted).toBe(false);
    setRateFetch(async () => { throw new Error("offline"); });
    expect(await rateGuardTick(ctx)).toBeNull();
    setRateFetch(null);
  });
});
