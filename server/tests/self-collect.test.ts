// 合作分站自有收款 (L5, docs/refactor/phase5-self-collect.md): the switch off changes nothing;
// freeze at order time / deduct on payment / release on cancel; not enough balance → refused;
// the agent's own Alipay instance pays only that agent's orders (and agent A's keys never pay
// agent B's order); the USDT engine's owner guard (re-freeze fails → manual, no delivery);
// complaints paid from the deposit; the commission the agent kept is not owed again.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { Ctx } from "../src/space-sdk";
import { buildNotifySignContent, rsa2Sign } from "../src/alipay";
import { FakeChain, rpcEnv, startFakeRpc } from "./fake-chain";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const PASS = "lookup-1234";
const HOST_A = "sc-shop-a.test";
const HOST_B = "sc-shop-b.test";
const AGENT_ADDR = "0x1111111111111111111111111111111111111111";
const BSC_USDT = "0x55d398326f99059ff775485246999027b3197955";
const ali = generateKeyPairSync("rsa", { modulusLength: 2048 });
const appKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const aliPub = (ali.publicKey.export({ type: "spki", format: "pem" }) as string).replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
const appPriv = appKey.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const NOT_EXIST = `{"code":"40004","msg":"Business Failed","sub_code":"ACQ.TRADE_NOT_EXIST","sub_msg":"交易不存在"}`;
const gateway = Bun.serve({ port: 0, async fetch() { return new Response(`{"alipay_trade_query_response":${NOT_EXIST},"sign":"${rsa2Sign(NOT_EXIST, ali.privateKey)}"}`); } });
const GATEWAY = `http://127.0.0.1:${gateway.port}/gateway.do`;

const bsc = new FakeChain("bsc", 56, BSC_USDT, 18, 3);
const rpc = startFakeRpc({ bsc });
const env = rpcEnv(rpc.url, ["bsc", "plasma", "polygon", "arbitrum", "ethereum"]);
Object.assign(process.env, env);

let s: TestServer;
let ctx: Ctx;
let agentA = 0, agentB = 0;
let cookieA = "", cookieB = "";
let priceFen = 0;

const set = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
const order = (id: string) => s.db.query("SELECT * FROM orders WHERE id = ?").get(id) as any;
const scRow = (id: string) => s.db.query("SELECT * FROM agent_sc_orders WHERE order_id = ?").get(id) as any;
const bucket = (kind: string, id: number, b: string) => Number((s.db.query("SELECT COALESCE(SUM(cny_fen),0) AS f FROM balance_ledger WHERE account_kind = ? AND account_id = ? AND bucket = ?").get(kind, String(id), b) as any).f);
const avail = (id: number) => bucket("agent_prepay", id, "available");
const frozen = (id: number) => bucket("agent_prepay", id, "frozen");
const deposit = (id: number) => bucket("agent_deposit", id, "locked");

function session(agentId: number, totpAt: number | null = Date.now()): string {
  const raw = randomBytes(32).toString("base64url");
  const t = Date.now();
  s.db.query("INSERT INTO sessions (id_hash, identity_kind, identity_id, scopes, setup_state, totp_verified_at, created_at, expires_at, last_seen_at, ua_summary, ip_summary, revoked) VALUES (?, 'agent', ?, 'agent', '', ?, ?, ?, ?, 'test', '', 0)")
    .run(createHash("sha256").update(raw).digest("hex"), String(agentId), totpAt, t, t + 3600_000, t);
  return raw;
}
async function call(action: string, args: Record<string, unknown> = {}, opts: { cookie?: string; host?: string; ip?: string } = {}): Promise<any> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.cookie) headers.cookie = `sa_session=${opts.cookie}`;
  if (opts.host) headers.host = opts.host;
  if (opts.ip) headers["x-real-ip"] = opts.ip;
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers, body: JSON.stringify({ action, args }) });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
const asA = (action: string, args: Record<string, unknown> = {}) => call(action, args, { cookie: cookieA, host: HOST_A });
const place = async (choice: string | undefined, host = HOST_A, extra: Record<string, unknown> = {}) => {
  const email = uniqueEmail();
  const r = await call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 1, email, lookupPassword: PASS, ...(choice ? { selfCollect: choice } : {}), ...extra }, { host, ip: extra.ip as string | undefined });
  if (!r.ok) console.log(`[self-collect.test] createOrder(${choice ?? "platform"}@${host}) → ${r.reason}`);
  return { id: r.order?.id as string, email, r };
};
/** a QR order old enough not to count as "confirmed within seconds" */
const age = (id: string) => s.db.query("UPDATE orders SET created_at = created_at - 3600000 WHERE id = ?").run(id);
async function releaseAll(): Promise<void> {
  for (const c of s.db.query("SELECT id FROM delayed_changes WHERE status = 'pending'").all() as any[]) {
    const r = await s.call("adminReleaseDelayedChange", { apiKey: OWNER_KEY, confirmKey: OWNER_KEY, id: c.id });
    expect(r.ok).toBe(true);
  }
}
const PNG = (() => {
  const chunk = (type: string, data: number[]) => [0, 0, 0, data.length, ...type.split("").map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
  return Buffer.from(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]), ...chunk("IEND", [])])).toString("base64");
})();

beforeAll(async () => {
  s = await startServer(env);
  const d = drizzle(s.db);
  ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
  await import("../src/modules/usdt"); // the engine's confirmers, as in the jobs process
  await import("../src/modules/self_collect"); // the owner guard, the paid / cancel steps
  const t = Date.now();
  agentA = Number(s.db.query("INSERT INTO agents (name, contact, email, ref_code, status, secret_hash, created_at, custom_domain, goods_rate_pct) VALUES ('自收 A', '', 'sc-a@example.com', '731', 'approved', 'x', ?, ?, '10')").run(t, HOST_A).lastInsertRowid);
  agentB = Number(s.db.query("INSERT INTO agents (name, contact, email, ref_code, status, secret_hash, created_at, custom_domain, goods_rate_pct) VALUES ('自收 B', '', 'sc-b@example.com', '732', 'approved', 'x', ?, ?, '10')").run(t, HOST_B).lastInsertRowid);
  cookieA = session(agentA);
  cookieB = session(agentB);
  s.db.exec("UPDATE specs SET inventory_mode = 'pool', max_per_order = 10 WHERE id = 1");
  s.db.exec("DELETE FROM voucher_codes");
  s.db.exec("DELETE FROM voucher_pools");
  for (let i = 0; i < 100; i++) s.db.query("INSERT INTO voucher_codes (pool_name, pool_id, spec_id, code, code_hash, status, created_at) VALUES ('', NULL, 1, ?, ?, 'available', ?)").run(`plain:SC-${i}`, `SC-${i}`, t);
  priceFen = Math.round(Number((s.db.query("SELECT price_yuan FROM specs WHERE id = 1").get() as any).price_yuan) * 100);
  s.db.exec("UPDATE usdt_chains SET enabled = CASE WHEN chain = 'bsc' THEN 1 ELSE 0 END");
}, 120_000);
afterAll(async () => {
  rpc.stop();
  gateway.stop(true);
  try { await s?.stop(); } catch (e) { console.warn("[self-collect.test] temp dir not removed:", e instanceof Error ? e.message : e); }
});

describe("switch off: invisible, nothing changes", () => {
  test("no methods, no portal, orders refused with selfCollect, platform orders unchanged", async () => {
    expect(s.db.query("SELECT value FROM settings WHERE key = 'agent_self_collect_enabled'").get()).toEqual({ value: "0" });
    expect((await call("scCheckoutMethods", { items: [{ specId: 1, quantity: 1 }], amountFen: priceFen }, { host: HOST_A })).methods).toEqual([]);
    const ov = await asA("agentScOverview");
    expect(ov).toMatchObject({ ok: true, visible: false });
    const sc = await place("qr_alipay");
    expect(sc.r.ok).toBe(false);
    expect(sc.r.reason).toStartWith("self_collect_off");
    const normal = await place(undefined);
    expect(normal.r.ok).toBe(true);
    expect(order(normal.id).collector).toBe("platform");
    expect(scRow(normal.id)).toBeNull();
  });
});

describe("switch on", () => {
  beforeAll(async () => {
    set("agent_self_collect_enabled", "1");
    set("agent_sc_fast_confirm_seconds", "30");
    set("alert_email", "owner-alerts@example.com"); // 单店版: no built-in alert address, the owner sets one
    const r = await s.call("adminScSaveAgent", { apiKey: OWNER_KEY, agentId: agentA, enabled: true, methods: ["qr_alipay", "usdt", "alipay"] });
    expect(r.ok).toBe(true);
    expect((await s.call("adminScSaveAgent", { apiKey: OWNER_KEY, agentId: agentB, enabled: true, methods: ["alipay"] })).ok).toBe(true);
  });

  test("a top-up fills the ¥1,000 deposit first; methods stay hidden until the details take effect (24 h, released early)", async () => {
    const t = await s.call("adminScRecordTopup", { apiKey: OWNER_KEY, agentId: agentA, amountYuan: 1000, note: "银行转账" });
    expect(t).toMatchObject({ ok: true, depositFen: 100000, prepayFen: 0 });
    expect(deposit(agentA)).toBe(100000);
    expect(avail(agentA)).toBe(0);
    // the old browser key cannot change where money goes
    s.db.query("UPDATE agents SET secret_hash = ? WHERE id = ?").run(await Bun.password.hash("agent-a-key-0001"), agentA);
    const byKey = await call("agentScUploadQr", { secretKey: "agent-a-key-0001", kind: "qr_alipay", payeeName: "张三", mime: "image/png", dataBase64: PNG }, { host: HOST_A });
    expect(byKey.reason).toStartWith("session_required");
    const up = await asA("agentScUploadQr", { kind: "qr_alipay", payeeName: "张三", mime: "image/png", dataBase64: PNG });
    expect(up).toMatchObject({ ok: true, reason: "requested" });
    expect(up.effectiveAt - Date.now()).toBeGreaterThan(23 * 3600_000);
    const mails = s.db.query("SELECT recipient FROM email_logs WHERE subject LIKE '%收款账号修改%'").all() as any[];
    expect(mails.map((m) => m.recipient)).toContain("sc-a@example.com");
    expect(mails.map((m) => m.recipient)).toContain("owner-alerts@example.com");
    let ov = await asA("agentScOverview");
    expect(ov.readiness.methods.find((m: any) => m.method === "qr_alipay").ready).toBe(false);
    await releaseAll();
    ov = await asA("agentScOverview");
    expect(ov.qr[0]).toMatchObject({ kind: "qr_alipay", payeeName: "张三" });
    expect(ov.readiness.usable).toContain("qr_alipay");
  });

  test("not enough prepaid balance: the method is not offered and an order is refused", async () => {
    expect(avail(agentA)).toBe(0);
    expect((await call("scCheckoutMethods", { items: [{ specId: 1, quantity: 1 }], amountFen: priceFen }, { host: HOST_A })).methods).toEqual([]);
    const r = await place("qr_alipay");
    expect(r.r.ok).toBe(false);
    expect(r.r.reason).toStartWith("agent_balance_low");
    expect(frozen(agentA)).toBe(0);
    // never on the main site or another agent's site
    s.db.query("INSERT INTO balance_ledger (account_kind, account_id, bucket, cny_fen, usdt_micro, kind, ref, note, created_by, created_at) VALUES ('agent_prepay', ?, 'available', 500000, 0, 'credit', 't', 'test', 'test', ?)").run(String(agentA), Date.now());
    expect((await place("qr_alipay", "aiqq.io")).r.reason).toStartWith("self_collect_site");
    expect((await place("qr_alipay", HOST_B)).r.reason).toStartWith("self_collect_unavailable");
    const m = await call("scCheckoutMethods", { items: [{ specId: 1, quantity: 1 }], amountFen: priceFen }, { host: HOST_A });
    expect(m.methods.map((x: any) => x.method)).toEqual(["qr_alipay"]);
    expect((await call("scCheckoutMethods", { items: [{ specId: 1, quantity: 1 }], amountFen: priceFen }, { host: "aiqq.io" })).methods).toEqual([]);
  });

  test("freeze at order time, release on cancel, deduct on the partner's confirmation; the kept commission is not owed again", async () => {
    const before = avail(agentA);
    const a = await place("qr_alipay");
    expect(a.r.ok).toBe(true);
    const payFen = Math.round(Number(order(a.id).payable_yuan) * 100);
    const share = payFen - Math.round(payFen * 0.1); // agent rate 10 %
    expect(order(a.id)).toMatchObject({ collector: `agent:${agentA}`, payment_method: "agent_qr_alipay", payment_status: "待合作伙伴确认", status: "已提交" });
    expect(scRow(a.id)).toMatchObject({ state: "frozen", platform_share_fen: share, agent_share_fen: payFen - share });
    expect(frozen(agentA)).toBe(share);
    expect(avail(agentA)).toBe(before - share);
    // the customer sees the agent's QR code
    const info = await call("scOrderPayInfo", { orderId: a.id, email: a.email, lookupPassword: PASS });
    expect(info).toMatchObject({ selfCollect: true, payeeName: "张三", waiting: true });
    expect(info.imageUrl).toStartWith("/agent-qr/");
    // the agent did not get the money: cancel → the freeze goes back
    expect((await asA("agentScCancel", { orderId: a.id, reason: "没收到" })).ok).toBe(true);
    expect(scRow(a.id).state).toBe("released");
    expect(frozen(agentA)).toBe(0);
    expect(avail(agentA)).toBe(before);
    // a second order, confirmed by the agent
    const b = await place("qr_alipay");
    age(b.id);
    const c = await asA("agentScConfirm", { orderId: b.id, payerNote: "张*四 尾号 1234" });
    expect(c).toMatchObject({ ok: true, reason: "confirmed" });
    expect(order(b.id).status).toBe("已交付");
    expect(scRow(b.id).state).toBe("deducted");
    expect(frozen(agentA)).toBe(0);
    expect(avail(agentA)).toBe(before - share);
    // the agent kept its share at the till: no commission row, no payable for agent A
    expect(s.db.query("SELECT COUNT(*) n FROM agent_commissions WHERE source_id = ? AND agent_id = ?").get(b.id, agentA)).toEqual({ n: 0 });
    expect(s.db.query("SELECT COUNT(*) n FROM payables WHERE source_id = ? AND payee_id = ?").get(b.id, String(agentA))).toEqual({ n: 0 });
    // the formula matches the platform's: a platform order of the same agent accrues exactly the agent's share
    const { ownCommissionYuan } = await import("../src/modules/self_collect");
    expect(Math.round(ownCommissionYuan(ctx, agentA, { payableYuan: payFen / 100, baseYuan: payFen / 100, markupYuan: 0, parentMarkupYuan: 0 }) * 100)).toBe(payFen - share);
    // the report counts only what was deducted
    const rep = await s.call("adminScOrders", { apiKey: OWNER_KEY, agentId: agentA });
    expect(rep.totals.receivedFen).toBe(share);
  });

  test("manual confirmation: payer note, too fast, the daily TOTP, the limits, the operator's override", async () => {
    const o1 = await place("qr_alipay");
    expect((await asA("agentScConfirm", { orderId: o1.id, payerNote: "" })).reason).toStartWith("payer_note_required");
    // first confirmation of the day needs a TOTP from today
    const stale = session(agentA, Date.now() - 2 * 86400_000);
    const r0 = await call("agentScConfirm", { orderId: o1.id, payerNote: "李四" }, { cookie: stale, host: HOST_A });
    expect(r0.reason).toStartWith("step_up_required");
    // limits: one order a day
    expect((await s.call("adminScSaveAgent", { apiKey: OWNER_KEY, agentId: agentA, enabled: true, methods: ["qr_alipay", "usdt", "alipay"], limitOrdersDay: 2 })).ok).toBe(true);
    age(o1.id);
    expect((await asA("agentScConfirm", { orderId: o1.id, payerNote: "李四" })).ok).toBe(true); // 2nd of today (the one above was 1st)
    const o2 = await place("qr_alipay");
    age(o2.id);
    const lim = await asA("agentScConfirm", { orderId: o2.id, payerNote: "王五" });
    expect(lim.reason).toStartWith("limit_orders");
    expect(order(o2.id).status).toBe("已提交");
    const ov = await s.call("adminScConfirmManual", { apiKey: OWNER_KEY, orderId: o2.id, note: "店主截图核对过" });
    expect(ov.ok).toBe(true);
    expect(scRow(o2.id)).toMatchObject({ state: "deducted", confirmed_by: expect.stringMatching(/^owner:/) });
    // confirmed seconds after the order → the agent's manual collection pauses itself
    expect((await s.call("adminScSaveAgent", { apiKey: OWNER_KEY, agentId: agentA, enabled: true, methods: ["qr_alipay", "usdt", "alipay"], limitOrdersDay: 50 })).ok).toBe(true);
    const o3 = await place("qr_alipay");
    const fast = await asA("agentScConfirm", { orderId: o3.id, payerNote: "赵六" });
    expect(fast.reason).toStartWith("too_fast");
    expect((s.db.query("SELECT manual_paused FROM agent_sc_profiles WHERE agent_id = ?").get(agentA) as any).manual_paused).toBe(1);
    expect((await call("scCheckoutMethods", { items: [{ specId: 1, quantity: 1 }], amountFen: priceFen }, { host: HOST_A })).methods).toEqual([]);
    expect((await s.call("adminScUnfreeze", { apiKey: OWNER_KEY, agentId: agentA })).ok).toBe(true);
    // a QR order not confirmed in time is cancelled by the tick and its freeze goes back
    s.db.query("UPDATE orders SET created_at = created_at - 25 * 3600000 WHERE id = ?").run(o3.id);
    const tick = await s.call("adminScTick", { apiKey: OWNER_KEY });
    expect(tick.cancelled).toBeGreaterThanOrEqual(1);
    expect(order(o3.id).voided).toBe(1);
    expect(scRow(o3.id).state).toBe("released");
  });

  test("the partner's own Alipay: its callback pays only that partner's orders; partner B's keys cannot pay partner A's order", async () => {
    // agent A adds its Alipay account (TOTP, emails, 24 h), released early, then self-checks
    const g = await asA("agentScSaveGateway", { type: "alipay_wap", appId: "2021000000000777", alipayPublicKey: aliPub, privateKey: appPriv, gateway: GATEWAY });
    expect(g).toMatchObject({ ok: true, reason: "requested" });
    await releaseAll();
    const instA = (s.db.query("SELECT key, owner_agent_id FROM api_instances WHERE owner_agent_id = ?").get(agentA) as any);
    expect(instA.owner_agent_id).toBe(agentA);
    expect((await asA("agentScOverview")).readiness.usable).not.toContain("alipay");
    expect((await asA("agentScSelfTest", { instanceKey: instA.key })).ok).toBe(true);
    expect((await asA("agentScOverview")).readiness.usable).toContain("alipay");
    // agent B too (its own keys on another instance)
    const gb = await call("agentScSaveGateway", { type: "alipay_wap", appId: "2021000000000888", alipayPublicKey: aliPub, privateKey: appPriv, gateway: GATEWAY }, { cookie: cookieB, host: HOST_B });
    expect(gb.ok).toBe(true);
    await releaseAll();
    const instB = (s.db.query("SELECT key FROM api_instances WHERE owner_agent_id = ?").get(agentB) as any).key;
    // an agent's account never becomes the platform's current account
    expect((await s.call("adminSwitchAlipayAccount", { apiKey: OWNER_KEY, confirmKey: OWNER_KEY, instanceKey: instA.key })).reason).toStartWith("agent_owned");

    const o = await place("alipay");
    expect(o.r.ok).toBe(true);
    expect(order(o.id)).toMatchObject({ payment_method: "alipay_wap", payment_instance_key: instA.key, status: "待支付", collector: `agent:${agentA}` });
    const p = await call("alipayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASS }, { host: HOST_A });
    expect(p.ok).toBe(true);
    const url = new URL(p.payUrl);
    expect(url.searchParams.get("app_id")).toBe("2021000000000777");
    expect(url.searchParams.get("notify_url")).toContain(`/pay/notify/${instA.key}`);
    const notify = async (instanceKey: string, appId: string) => {
      const f: Record<string, string> = { app_id: appId, trade_status: "TRADE_SUCCESS", sign_type: "RSA2", out_trade_no: o.id, total_amount: p.payableYuan, trade_no: `T${Date.now()}${Math.random().toString().slice(2, 6)}` };
      f.sign = rsa2Sign(buildNotifySignContent(f), ali.privateKey);
      return (await fetch(`${s.url}/pay/notify/${encodeURIComponent(instanceKey)}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(f).toString() })).text();
    };
    // agent B's instance signs agent A's order: refused, nothing paid
    await notify(instB, "2021000000000888");
    expect(order(o.id).status).toBe("待支付");
    expect(s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'order.alipay_wap_instance_mismatch' AND target = ?").get(o.id)).toEqual({ n: 1 });
    // a platform order can never be paid by an agent's instance either
    const plat = await place(undefined);
    s.db.query("UPDATE orders SET payment_method = 'alipay_wap', status = '待支付', payment_status = '待支付', gateway_payable = ? WHERE id = ?").run((priceFen / 100).toFixed(2), plat.id);
    const fPlat: Record<string, string> = { app_id: "2021000000000777", trade_status: "TRADE_SUCCESS", sign_type: "RSA2", out_trade_no: plat.id, total_amount: (priceFen / 100).toFixed(2), trade_no: `TP${Date.now()}` };
    fPlat.sign = rsa2Sign(buildNotifySignContent(fPlat), ali.privateKey);
    await fetch(`${s.url}/pay/notify/${encodeURIComponent(instA.key)}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fPlat).toString() });
    expect(order(plat.id).status).toBe("待支付");
    // agent A's own instance: confirmed, deducted, delivered
    const okText = await notify(instA.key, "2021000000000777");
    expect(okText).toBe("success");
    expect(order(o.id).status).toBe("已交付");
    expect(scRow(o.id).state).toBe("deducted");
  });

  test("USDT to the partner's address: when the share cannot be frozen again the engine does not confirm, nothing is delivered", async () => {
    set("usdt_engine_enabled", "1");
    s.db.query("INSERT INTO usdt_addresses (owner, chain, address, status, sort, created_at, activated_at) VALUES (?, 'bsc', ?, 'active', 0, ?, ?)").run(`agent:${agentA}`, AGENT_ADDR, Date.now(), Date.now());
    expect((await asA("agentScOverview")).readiness.usable).toContain("usdt");
    const o = await place("usdt");
    expect(o.r.ok).toBe(true);
    expect(order(o.id).collector).toBe(`agent:${agentA}`);
    const it = await call("usdtOpenIntent", { kind: "order", id: o.id, email: o.email, secret: PASS, chain: "bsc" }, { host: HOST_A });
    expect(it.ok).toBe(true);
    expect(it.status.address).toBe(AGENT_ADDR);
    // the freeze went back (e.g. a slow page) and the agent spent its balance meanwhile
    const { selfCollectRelease } = await import("../src/modules/self_collect");
    selfCollectRelease(ctx, [o.id], "test");
    const left = avail(agentA);
    expect((await s.call("adminScAdjust", { apiKey: OWNER_KEY, agentId: agentA, account: "prepay", amountYuan: -left / 100, note: "提现" })).ok).toBe(true);
    expect(avail(agentA)).toBe(0);
    bsc.sendNow(AGENT_ADDR, it.status.amount);
    bsc.finalizeAll();
    const engine = await import("../src/chain/engine");
    await engine.engineTick(ctx);
    const pay = s.db.query("SELECT p.* FROM payments p JOIN payment_items i ON i.payment_id = p.id WHERE i.ref_kind = 'order' AND i.ref_id = ?").get(o.id) as any;
    expect(pay.usdt_state).toBe("manual");
    expect(order(o.id).status).toBe("已提交");
    expect(s.db.query("SELECT COUNT(*) n FROM anomalies WHERE kind = 'usdt_manual' AND order_id = ? AND resolved_at IS NULL").get(o.id)).toEqual({ n: 1 });
    // the agent tops up; the next USDT order goes through on its own
    expect((await s.call("adminScRecordTopup", { apiKey: OWNER_KEY, agentId: agentA, amountYuan: 500, note: "补充" })).prepayFen).toBe(50000);
    const o2 = await place("usdt");
    const it2 = await call("usdtOpenIntent", { kind: "order", id: o2.id, email: o2.email, secret: PASS, chain: "bsc" }, { host: HOST_A });
    bsc.sendNow(AGENT_ADDR, it2.status.amount);
    bsc.finalizeAll();
    await engine.engineTick(ctx);
    expect(order(o2.id).status).toBe("已交付");
    expect(scRow(o2.id).state).toBe("deducted");
    set("usdt_engine_enabled", "0");
  });

  test("a complaint the partner leaves unanswered is paid from the deposit and pauses the partner", async () => {
    const o = await place("qr_alipay");
    age(o.id);
    expect((await asA("agentScConfirm", { orderId: o.id, payerNote: "孙七" })).ok).toBe(true);
    const c = await call("scFileComplaint", { orderId: o.id, email: o.email, lookupPassword: PASS, reason: "卡密用不了，店主不回复" });
    expect(c).toMatchObject({ ok: true, reason: "filed" });
    expect((s.db.query("SELECT COUNT(*) n FROM email_logs WHERE recipient = 'sc-a@example.com' AND subject LIKE '%投诉%'").get() as any).n).toBeGreaterThanOrEqual(1);
    // 48 h pass
    s.db.query("UPDATE agent_sc_complaints SET due_at = ? WHERE id = ?").run(Date.now() - 1000, c.id);
    expect((await s.call("adminScTick", { apiKey: OWNER_KEY })).escalated).toBe(1);
    expect((await s.call("adminScComplaints", { apiKey: OWNER_KEY })).complaints[0]).toMatchObject({ id: c.id, status: "escalated", depositFen: 100000 });
    // more than the deposit holds: refused
    expect((await s.call("adminScCompensate", { apiKey: OWNER_KEY, complaintId: c.id, amountYuan: 2000, note: "全额" })).reason).toStartWith("deposit_insufficient");
    const r = await s.call("adminScCompensate", { apiKey: OWNER_KEY, complaintId: c.id, amountYuan: 50, note: "退一张卡的钱" });
    expect(r.ok).toBe(true);
    expect(deposit(agentA)).toBe(95000);
    expect((s.db.query("SELECT frozen FROM agent_sc_profiles WHERE agent_id = ?").get(agentA) as any).frozen).toBe(1);
    expect((await call("scCheckoutMethods", { items: [{ specId: 1, quantity: 1 }], amountFen: priceFen }, { host: HOST_A })).methods).toEqual([]);
    expect((s.db.query("SELECT COUNT(*) n FROM email_logs WHERE recipient = ? AND template_key = 'agent_sc_compensated'").get(o.email) as any).n).toBe(1);
    // deposit below the requirement: methods stay hidden even after unfreezing, until topped up
    expect((await s.call("adminScUnfreeze", { apiKey: OWNER_KEY, agentId: agentA })).ok).toBe(true);
    expect((await asA("agentScOverview")).readiness.depositOk).toBe(false);
    expect((await s.call("adminScRecordTopup", { apiKey: OWNER_KEY, agentId: agentA, amountYuan: 50, note: "补保证金" })).depositFen).toBe(5000);
    expect((await asA("agentScOverview")).readiness.depositOk).toBe(true);
  });

  test("a cart: every item freezes its share; a cart that cannot be built puts them back; one confirmation pays all", async () => {
    // a mixed cart (an item that is not a card-code product) shows no seller methods
    const other = s.db.query("SELECT id FROM specs WHERE id != 1 ORDER BY id LIMIT 1").get() as { id: number } | null;
    if (other) {
      s.db.query("UPDATE specs SET inventory_mode = 'unlimited' WHERE id = ?").run(other.id);
      const mixed = await call("scCheckoutMethods", { items: [{ specId: 1, quantity: 1 }, { specId: other.id, quantity: 1 }], amountFen: priceFen }, { host: HOST_A });
      expect(mixed.methods).toEqual([]);
      expect(Object.keys(mixed.notes)).toEqual([String(other.id)]);
    }
    const cartCall = (email: string) => call("createCart", { items: [{ specId: 1, fulfillmentOptionId: 1, quantity: 2 }], paymentOptionId: 1, email, lookupPassword: PASS, selfCollect: "qr_alipay" }, { host: HOST_A });
    // room for one item's share only: the second freeze fails, the first is put back
    const share = Number((s.db.query("SELECT platform_share_fen AS f FROM agent_sc_orders ORDER BY created_at DESC LIMIT 1").get() as any).f);
    const keep = avail(agentA);
    expect((await s.call("adminScAdjust", { apiKey: OWNER_KEY, agentId: agentA, account: "prepay", amountYuan: -(keep - share - 100) / 100, note: "测试" })).ok).toBe(true);
    const bad = await cartCall(uniqueEmail());
    expect(bad.ok).toBe(false);
    expect(bad.reason).toStartWith("agent_balance_low");
    expect(frozen(agentA)).toBe(0);
    expect(avail(agentA)).toBe(share + 100);
    // enough balance: two frozen shares, the lead waits for the agent, the other item follows it
    expect((await s.call("adminScRecordTopup", { apiKey: OWNER_KEY, agentId: agentA, amountYuan: 1000, note: "补充" })).ok).toBe(true);
    const email = uniqueEmail();
    const c = await cartCall(email);
    expect(c.ok).toBe(true);
    const ids = (c.orders as any[]).map((o) => o.id);
    expect(ids.length).toBe(2);
    expect(frozen(agentA)).toBe(2 * share);
    const lead = c.leadOrderId as string;
    const follower = ids.find((x: string) => x !== lead)!;
    expect(order(lead).payment_status).toBe("待合作伙伴确认");
    expect(order(follower).payment_status).toBe("随主单付款");
    expect((await asA("agentScConfirm", { orderId: follower, payerNote: "吴九" })).reason).toStartWith("confirm_on_lead");
    for (const id of ids) age(id);
    expect((await asA("agentScConfirm", { orderId: lead, payerNote: "吴九" })).ok).toBe(true);
    for (const id of ids) {
      expect(order(id).status).toBe("已交付");
      expect(scRow(id).state).toBe("deducted");
    }
    expect(frozen(agentA)).toBe(0);
  });

  test("a refund before delivery gives the platform's share back; the operator sees everything in the overview", async () => {
    // no stock → paid but not delivered → refunded: the share goes back to the balance
    const o = await place("qr_alipay");
    age(o.id);
    s.db.exec("UPDATE voucher_codes SET status = 'hold_test' WHERE spec_id = 1");
    const before = avail(agentA);
    expect((await asA("agentScConfirm", { orderId: o.id, payerNote: "周八" })).ok).toBe(true);
    expect(order(o.id).status).toBe("已支付");
    expect(scRow(o.id).state).toBe("deducted");
    const rf = await s.call("refundOrder", { apiKey: OWNER_KEY, orderId: o.id, reason: "缺货", secondConfirm: true });
    expect(rf.ok).toBe(true);
    expect(scRow(o.id).state).toBe("returned");
    expect(avail(agentA)).toBe(before + scRow(o.id).platform_share_fen);
    s.db.exec("UPDATE voucher_codes SET status = 'available' WHERE status = 'hold_test'");
    const ov = await s.call("adminScOverview", { apiKey: OWNER_KEY });
    const a = ov.agents.find((x: any) => x.agentId === agentA);
    expect(a).toMatchObject({ enabled: true, depositFen: 100000 });
    expect(ov.on).toBe(true);
  });
});
