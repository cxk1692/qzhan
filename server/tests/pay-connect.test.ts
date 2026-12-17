import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const SHOP = "cards";
let issued = Date.now();
function signed(plan: string, addons: string[] = []): string {
  const state = {
    payGateways: directory,
    shop: SHOP,
    plan,
    expiresAt: Date.now() + 30 * 86_400_000,
    suspended: false,
    released: [],
    addons,
    issuedAt: ++issued,
  };
  const body = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`;
}

import { signParams } from "../src/zpay";
const secret = "test-epay-only-4321";
let live = false,
  wrong = false;
let directory: unknown[] = [];
const fake = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const f = new URLSearchParams(await req.text());
    if (req.method !== "POST" || new URL(req.url).search || f.get("key") !== secret)
      return new Response("bad request", { status: 400 });
    const common = { code: 1, pid: "12345", type: "wxpay" };
    return Response.json(
      f.get("act") === "query"
        ? { ...common, active: 1, livemode: live, name: "张*" }
        : {
            ...common,
            status: 1,
            trade_no: "987",
            out_trade_no: wrong ? "other" : f.get("out_trade_no"),
            money: "30.00",
          },
    );
  },
});
let s: TestServer;
const specs: number[] = [];
let manual = 0;
beforeAll(async () => {
  s = await startServer({
    SA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    SA_HOSTED_SHOP: "1",
    SA_UPSTREAM_ALLOW_LOCAL: "1",
    SA_SHOP_ID: SHOP,
    SA_CONTROL_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString(),
  });
  expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("basic") })).reason).toBe("applied");
  const plan = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
  expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: plan.aupVersion })).ok).toBe(true);
  // three products: two with no payment methods yet, one still on its own old per-product payment option
  const cat = (await s.call("adminListCategories", { apiKey: OWNER_KEY })).categories[0];
  const brand = await s.call("adminUpsertBrand", {
    apiKey: OWNER_KEY,
    name: "会员",
    subtitle: "",
    description: "",
    accent: "gold",
    isFeatured: 0,
    sortOrder: 0,
    categoryId: cat.id,
  });
  manual = (s.db.query("SELECT id FROM fulfillment_methods WHERE name = '人工发货'").get() as { id: number }).id;
  for (const name of ["月卡", "季卡", "年卡"]) {
    const r = await s.call("adminSaveSpec", {
      apiKey: OWNER_KEY,
      spec: { brandId: brand.brandId, name, priceYuan: 30, inventoryMode: "unlimited" },
      fulfillment: [],
      payments: [],
      paymentMethodIds: [],
      fulfillmentMethodIds: [manual],
      automationFlowIds: [],
    });
    expect(r.ok).toBe(true);
    specs.push(r.specId);
  }
  s.db
    .query(
      "INSERT INTO payment_options (spec_id, name, description, method_key, sort_order) VALUES (?, '微信（旧）', '', 'wechat', 0)",
    )
    .run(specs[2]);
}, 60_000);
afterAll(async () => {
  await s?.stop();
  fake.stop(true);
});

const shopKeys = async (specId: number) => {
  const sf = await s.call("getStorefront", {});
  const spec = sf.brands.flatMap((b: any) => b.specs).find((x: any) => x.id === specId);
  return (spec?.payments ?? []).map((p: any) => p.methodKey) as string[];
};

const act = (op: string, extra = {}) => s.call("adminPayConnect", { apiKey: OWNER_KEY, op, ...extra });
test("approved scope, live check, recipient confirmation, checkout and signed callbacks", async () => {
  const creds = { provider: "demo", pid: "12345", secret, channel: "wxpay" };
  expect((await act("bind", creds)).ok).toBe(false);
  directory = [
    {
      id: "demo",
      name: "测试机构",
      domain: "shop.example",
      base: String(fake.url),
      apply: "https://example.com/apply",
      terms: "https://example.com/terms",
      conditions: "结算到本人",
      channels: ["wxpay", "alipay"],
      specIds: [specs[0]],
    },
  ];
  const push = () => s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed("basic") });
  expect((await push()).ok).toBe(true);
  expect((await act("bind", creds)).ok).toBe(false);
  live = true;
  expect((await act("bind", { ...creds, channel: "alipay" })).ok).toBe(false);
  const bound = await act("bind", creds);
  expect(bound).toMatchObject({ ok: true, recipient: "张*" });
  expect(JSON.stringify(bound)).not.toContain(secret);
  expect(await shopKeys(specs[0])).not.toContain("epay_wxpay");
  const confirm = { token: bound.token, specIds: [specs[0]], accepted: true };
  expect((await act("enable", { ...confirm, specIds: [specs[1]] })).ok).toBe(false);
  expect((await act("enable", confirm)).ok).toBe(true);
  expect((await act("enable", confirm)).ok).toBe(false);
  expect(await shopKeys(specs[0])).toContain("epay_wxpay");
  expect(await shopKeys(specs[1])).not.toContain("epay_wxpay");
  const row = s.db.query("SELECT id,bound_instance_key k FROM payment_methods WHERE method_key='epay_wxpay'").get() as {
    id: number;
    k: string;
  };
  expect(
    (
      await s.call("adminSavePaymentMethod", {
        apiKey: OWNER_KEY,
        method: { id: row.id, name: "篡改", methodKey: "usdt" },
      })
    ).ok,
  ).toBe(false);
  expect((await s.call("adminCopyInstance", { apiKey: OWNER_KEY, key: row.k })).ok).toBe(false);
  expect((await s.call("adminSetInstanceLifecycle", { apiKey: OWNER_KEY, key: row.k, action: "to_mock" })).ok).toBe(
    false,
  );
  expect(JSON.stringify(await s.call("adminPaymentDirectory", { apiKey: OWNER_KEY }))).not.toContain(secret);
  const email = uniqueEmail(),
    lookupPassword = "testing123";
  const o = await s.call("createOrder", {
    specId: specs[0],
    fulfillmentOptionId: manual,
    paymentOptionId: row.id,
    email,
    emailConfirm: email,
    lookupPassword,
  });
  expect(o.ok).toBe(true);
  const pay = (payType: string) =>
    s.call("zpayCreatePayment", { orderId: o.order.id, email, lookupPassword, payType, managed: true });
  expect((await pay("alipay")).ok).toBe(false);
  live = false;
  expect((await pay("wxpay")).ok).toBe(false);
  live = true;
  const created = await pay("wxpay");
  expect(created.ok).toBe(true);
  expect(created.payUrl).not.toContain(secret);
  const params = new URL(created.payUrl).searchParams;
  expect(params.get("type")).toBe("wxpay");
  expect(params.get("notify_url")).toBe("https://shop.example/pay/notify/" + row.k);
  const notify = async (type = "wxpay") => {
    const data = {
      pid: creds.pid,
      trade_no: "987",
      out_trade_no: params.get("out_trade_no")!,
      money: "30.00",
      type,
      trade_status: "TRADE_SUCCESS",
    };
    return (
      await fetch(
        s.url + "/pay/notify/" + row.k + "?" + new URLSearchParams({ ...data, sign: signParams(data, secret) }),
      )
    ).text();
  };
  expect(await notify("alipay")).not.toBe("success");
  wrong = true;
  expect(await notify()).not.toBe("success");
  wrong = false;
  directory = [];
  await push();
  expect(await shopKeys(specs[0])).not.toContain("epay_wxpay");
  expect((await pay("wxpay")).ok).toBe(false);
  expect((await act("disable", { methodId: row.id })).ok).toBe(true);
  expect(await notify()).toBe("success");
  expect(await notify()).toBe("success");
  expect((s.db.query("SELECT paid_source FROM orders WHERE id=?").get(o.order.id) as any).paid_source).toBe(
    "epay_wxpay",
  );
}, 60000);
