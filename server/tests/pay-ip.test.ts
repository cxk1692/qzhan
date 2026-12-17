// 下单和付款同一个网络. With the 总控台 switch on (it comes
// in the signed state), a buyer opens a gateway pay page or USDT 自动到账 for an order only from the network the order was made from:
// the same IPv4 /24 or IPv6 /64. Another network gets a plain refusal and nothing is opened at the gateway.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { join } from "node:path";
import { netLabel, PAY_IP_REASON, sameNetwork } from "../src/core/pay_ip";
import { readSignedState } from "../src/core/plan";
import { resolveWidgets } from "../src/core/widgets";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

describe("the same network", () => {
  test("IPv4: the same first three parts", () => {
    expect(sameNetwork("203.0.113.10", "203.0.113.10")).toBe(true);
    expect(sameNetwork("203.0.113.10", "203.0.113.250")).toBe(true);
    expect(sameNetwork("203.0.113.10", "198.51.100.10")).toBe(false);
    expect(sameNetwork("203.0.113.10", "198.51.100.7")).toBe(false);
    expect(sameNetwork("::ffff:203.0.113.10", "203.0.113.77")).toBe(true); // the socket's way of writing an IPv4 address
  });
  test("IPv6: the same first four groups (a phone's private addresses change only the rest)", () => {
    expect(sameNetwork("2408:8207:1850:1a2b:1111:2222:3333:4444", "2408:8207:1850:1a2b:aaaa::1")).toBe(true);
    expect(sameNetwork("2408:8207:1850:1a2b::1", "2408:8207:1850:1a2c::1")).toBe(false);
    expect(sameNetwork("2001:db8::1", "2001:0db8:0000:0000:ffff::9")).toBe(true); // written short or long
    expect(sameNetwork("fe80::1%eth0", "fe80::2")).toBe(true);
  });
  test("IPv4 against IPv6 is another network; an address we can't read only matches itself", () => {
    expect(sameNetwork("203.0.113.10", "2001:db8::1")).toBe(false);
    expect(sameNetwork("unknown", "unknown")).toBe(true);
    expect(sameNetwork("unknown", "203.0.113.10")).toBe(false);
  });
  test("the 操作记录 keeps the network, not the address", () => {
    expect(netLabel("203.0.113.10")).toBe("203.0.113.x");
    expect(netLabel("2408:8207:1850:1a2b:1111:2222:3333:4444")).toBe("2408:8207:1850:1a2b::/64");
    expect(netLabel("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(netLabel("")).toBe("");
    expect(netLabel("x")).toBe("?");
  });
  test("the refusal tells the buyer what to do, in words the page shows", () => {
    expect(PAY_IP_REASON).toStartWith("pay_ip_mismatch: ");
    expect(PAY_IP_REASON).toContain("重新下单");
    expect(PAY_IP_REASON).not.toContain("代理");
  });
});

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const SHOP = "payip";
let issued = Date.now();
function signed(extra: Record<string, unknown>): string {
  const state = { shop: SHOP, plan: "pro", expiresAt: Date.now() + 30 * 86_400_000, suspended: false, released: [], addons: [], features: [...new Set([...resolveWidgets("pro", [], {}, {}), "bbpay"])], issuedAt: ++issued, ...extra };
  const body = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`;
}

test("the signed state carries the switch only when it is on", () => {
  const saved = { shop: process.env.SA_SHOP_ID, key: process.env.SA_CONTROL_PUBLIC_KEY };
  process.env.SA_SHOP_ID = SHOP;
  process.env.SA_CONTROL_PUBLIC_KEY = publicKey.export({ type: "spki", format: "pem" }).toString();
  try {
    const on = readSignedState(signed({ payIpCheck: true }));
    const off = readSignedState(signed({}));
    const odd = readSignedState(signed({ payIpCheck: "yes" }));
    expect(on.ok).toBe(true);
    expect(on.ok && on.state.payIpCheck).toBe(true);
    expect(off.ok && off.state.payIpCheck).toBeUndefined();
    expect(odd.ok && odd.state.payIpCheck).toBeUndefined();
  } finally {
    for (const [k, v] of [["SA_SHOP_ID", saved.shop], ["SA_CONTROL_PUBLIC_KEY", saved.key]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

const created: string[] = [];
const fake = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method === "POST" && url.pathname === "/api/vibe/orders") {
      const body = (await req.json()) as Record<string, string>;
      created.push(body.out_trade_no ?? "");
      return Response.json({ out_trade_no: body.out_trade_no, pay_url: `https://bbpay.example/pay/${body.out_trade_no}`, livemode: false });
    }
    return new Response("{}", { status: 404 });
  },
});

let s: TestServer;
let methodId = 0;
const PASSWORD = "lookup-1234";
/** an action from a buyer at this address (nginx's X-Real-IP, as on the server) */
async function from(ip: string, action: string, args: Record<string, unknown>) {
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", "x-real-ip": ip }, body: JSON.stringify({ action, args }) });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
async function place(ip: string) {
  const email = uniqueEmail();
  const r = await from(ip, "createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: methodId, email, emailConfirm: email, lookupPassword: PASSWORD });
  expect(r.reason).toBe("created");
  expect(r.ok).toBe(true);
  return { id: r.order.id as string, email };
}
const pay = (ip: string, o: { id: string; email: string }) => from(ip, "bbpayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: PASSWORD });
const refusals = (id: string) => s.db.query("SELECT detail_json d FROM audit_log WHERE action = 'order.pay_ip_refused' AND target = ?").all(id).map((r) => JSON.parse((r as { d: string }).d));

beforeAll(async () => {
  // a hosted shop that already has its products (its first-start clean-up done), as fake-notify-guards.test.ts sets one up
  const plain = await startServer();
  plain.db.query("INSERT INTO job_state (key, value) VALUES ('hosted_shop_initialized_at', ?)").run(String(Date.now()));
  const copy = join(process.env.TMPDIR || "/tmp", `aiqq-pay-ip-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  plain.db.exec(`VACUUM INTO '${copy}'`);
  await plain.stop();
  s = await startServer({ SA_HOSTED_SHOP: "1", SA_UPSTREAM_ALLOW_LOCAL: "1", SA_SHOP_ID: SHOP, SA_CONTROL_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString(), PAY_NOTIFY_BASE: "https://shop.example" }, copy);
  expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed({ payIpCheck: true }) })).reason).toBe("applied");
  expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: (await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).aupVersion })).ok).toBe(true);
  s.db.query("INSERT INTO api_instances (key, name, type, mode, enabled, base_url, config_json) VALUES ('bb-1', 'BBpay 测试', 'bbpay', 'live', 1, ?, ?)")
    .run(`http://127.0.0.1:${fake.port}`, JSON.stringify({ api_key: "bbp_test_abcdef", api_secret: "whsec_test_0123456789" }));
  methodId = Number(s.db.query("INSERT INTO payment_methods (name, method_key, description, bound_instance_key, is_active, sort_order) VALUES ('支付宝（BBpay）', 'bbpay', '', 'bb-1', 1, 9)").run().lastInsertRowid);
  s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (1, ?, 9)").run(methodId);
}, 60_000);
afterAll(async () => {
  await s?.stop();
  fake.stop(true);
});

describe("a hosted shop with the switch on", () => {
  test("the order keeps the buyer's address", async () => {
    const o = await place("203.0.113.10");
    expect((s.db.query("SELECT ip FROM orders WHERE id = ?").get(o.id) as { ip: string }).ip).toBe("203.0.113.10");
  });

  test("去支付 from another network: refused, nothing opened at BBpay, written down with the networks only", async () => {
    const o = await place("203.0.113.10");
    const before = created.length;
    const r = await pay("198.51.100.7", o);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe(PAY_IP_REASON);
    expect(r.payUrl).toBe("");
    expect(created.length).toBe(before);
    expect((s.db.query("SELECT gateway_payable g, payment_method m FROM orders WHERE id = ?").get(o.id) as { g: string | null }).g ?? "").toBe("");
    expect(refusals(o.id)).toEqual([{ via: "bbpay", orderNet: "203.0.113.x", nowNet: "198.51.100.x" }]);
    // the buyer back on the network the order was made from pays as usual
    const again = await pay("203.0.113.10", o);
    expect(again.ok).toBe(true);
    expect(created.at(-1)).toBe(`${SHOP}-${o.id}`);
  });

  test("the same network (another address in the same /24, as a phone's or a home's can move) pays", async () => {
    const o = await place("203.0.113.10");
    expect((await pay("203.0.113.99", o)).ok).toBe(true);
    expect(refusals(o.id)).toEqual([]);
  });

  test("IPv6: the same /64 pays, another one doesn't", async () => {
    const o = await place("2408:8207:1850:1a2b:1111:2222:3333:4444");
    expect((await pay("2408:8207:1850:1a2c::1", o)).reason).toBe(PAY_IP_REASON);
    expect((await pay("2408:8207:1850:1a2b:aaaa::9", o)).ok).toBe(true);
  });

  test("USDT 自动到账: the address and amount open only on the order's network", async () => {
    s.db.exec("INSERT INTO settings (key, value) VALUES ('usdt_engine_enabled', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
    const o = await place("203.0.113.10");
    const open = (ip: string) => from(ip, "usdtOpenIntent", { kind: "order", id: o.id, email: o.email, secret: PASSWORD, chain: "bsc" });
    const away = await open("198.51.100.7");
    expect(away).toMatchObject({ ok: false, reason: PAY_IP_REASON, token: "" });
    expect(refusals(o.id)).toEqual([{ via: "usdt", orderNet: "203.0.113.x", nowNet: "198.51.100.x" }]);
    // on the order's network the network check passes (whatever the chain setup then says)
    expect((await open("203.0.113.10")).reason).not.toBe(PAY_IP_REASON);
    // someone who does not own the order learns nothing about its network
    expect((await from("198.51.100.7", "usdtOpenIntent", { kind: "order", id: o.id, email: o.email, secret: "wrong-pass", chain: "bsc" })).reason).toBe("order_not_found");
    s.db.exec("UPDATE settings SET value = '0' WHERE key = 'usdt_engine_enabled'");
  });

  test("a stranger with the order id but not the lookup password gets 「order_not_found」, not the network refusal", async () => {
    const o = await place("203.0.113.10");
    expect((await from("198.51.100.7", "bbpayCreatePayment", { orderId: o.id, email: o.email, lookupPassword: "wrong-pass" })).reason).toBe("order_not_found");
  });

  test("an order with no address kept (from before, or made where the address is unknown) is not checked", async () => {
    const o = await place("203.0.113.10");
    s.db.query("UPDATE orders SET ip = '' WHERE id = ?").run(o.id);
    expect((await pay("198.51.100.7", o)).ok).toBe(true);
  });

  test("the owner's 收款 page says the check is on", async () => {
    expect((await s.call("adminPayCards", { apiKey: OWNER_KEY })).payIpCheck).toBe(true);
  });
});

describe("the switch off", () => {
  test("another network pays as before, and the 收款 page no longer says so", async () => {
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed({}) })).reason).toBe("applied");
    const o = await place("203.0.113.10");
    expect((await pay("198.51.100.7", o)).ok).toBe(true);
    expect(refusals(o.id)).toEqual([]);
    expect((await s.call("adminPayCards", { apiKey: OWNER_KEY })).payIpCheck).toBe(false);
  });
});

describe("the buyer's page", () => {
  test("shows the refusal (both languages) and, after 去支付 on the checkout, 「在这个网络下重新下单」 with the same product and quantity", async () => {
    const app = await Bun.file(new URL("../../web/src/App.tsx", import.meta.url)).text();
    const en = await Bun.file(new URL("../../web/src/i18n-en.ts", import.meta.url)).text();
    expect(app).toMatch(/coupon_used_up\|pay_ip_mismatch\)\/\.test\(reason\)/); // gatewayReasonText passes it through
    expect(en).toContain(`"${PAY_IP_REASON.slice("pay_ip_mismatch: ".length)}": "To stop scammers`);
    expect(en).toContain('"在这个网络下重新下单": "Order again from this network"');
    // each gateway's pay box: the refusal sets the flag, the box offers the button, the button runs the same checkout again
    for (const m of ["zpayMsg", "alipayWapMsg", "xunhuMsg"]) expect(app).toContain(`{payIpRetry && ${m} ? <button type="button" disabled={prepareOrderMut.isPending} onClick={reorderHere}`);
    expect(app.match(/setPayIpRetry\(!!result\?\.reason\?\.startsWith\("pay_ip_mismatch"\)\)/g)?.length).toBe(3);
    expect(app).toMatch(/const reorderHere = \(\) => \{\n[^\n]*\n\s*prepareOrderMut\.mutate\(\);/);
    const usdt = await Bun.file(new URL("../../web/src/UsdtPay.tsx", import.meta.url)).text();
    expect(usdt).toContain('reason.startsWith("pay_ip_mismatch") ? PAY_IP_EN');
  });
});
