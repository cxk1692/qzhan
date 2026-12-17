// set-up when they tried to log in to the admin. An AI operator key now works on its own — no password, no
// authenticator, no step-up — for products, prices, logos, voucher import and read-only orders, and is refused
// for money, keys, settings, exports, legal and the breaker. Expiry, IP allowlist, daily cap, disable; audited.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
let opKey = "";
let opKeyId = 0;
let brandId = 0;
let specId = 0;

// like a browser connector: Origin + Sec-Fetch-Site, from an IP of our choosing
async function op(action: string, args: Record<string, unknown> = {}, opts: { key?: string; ip?: string; cookie?: string } = {}): Promise<any> {
  const headers: Record<string, string> = { "content-type": "application/json", origin: s.url, "sec-fetch-site": "same-origin", "x-real-ip": opts.ip ?? "203.0.113.7" };
  if (opts.cookie) headers.cookie = opts.cookie;
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers, body: JSON.stringify({ action, args: { apiKey: opts.key ?? opKey, ...args } }) });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

beforeAll(async () => {
  s = await startServer();
  const r = await s.call("adminCreateAiOperatorKey", { apiKey: OWNER_KEY, name: "Muse" });
  expect(r.ok).toBe(true);
  opKey = r.plainKey;
  opKeyId = r.keyId;
}, 60_000);
afterAll(async () => { await s?.stop(); });

describe("an AI operator key just works", () => {
  test("it is made by the owner with the operations preset and a daily cap of 500", () => {
    expect(opKey.startsWith("sk-op-")).toBe(true);
    const row = s.db.query("SELECT key_type, scopes, daily_cap, disabled, expires_at FROM api_keys WHERE id = ?").get(opKeyId) as any;
    expect(row).toMatchObject({ key_type: "ai_operator", daily_cap: 500, disabled: 0, expires_at: null });
    expect(row.scopes.split(",").sort()).toEqual(["dashboard:read", "orders:read", "products:read", "products:write", "settings:write", "vouchers:import"]);
  });

  test("key login: no password, no authenticator", async () => {
    // the owner has neither a password nor an authenticator in this database; the key alone is enough
    expect(s.db.query("SELECT count(*) AS n FROM auth_credentials").get()).toMatchObject({ n: 0 });
    const r = await op("adminLogin");
    expect(r).toMatchObject({ ok: true, keyType: "ai_operator", name: "Muse", isOwner: false });
  });

  test("list categories and brands, create a brand", async () => {
    const cats = await op("adminListCategories");
    expect(cats.ok).toBe(true);
    const catId = cats.categories[0].id;
    expect((await op("adminListBrands")).ok).toBe(true);
    const b = await op("adminUpsertBrand", { name: "Muse 品牌", categoryId: catId });
    expect(b).toMatchObject({ ok: true, reason: "created" });
    brandId = b.brandId;
    const c = await op("adminUpsertCategory", { name: "AI 新分类" });
    expect(c.ok).toBe(true);
  });

  test("create a spec with a price, then change the price", async () => {
    const spec = { brandId, name: "Muse 面额 100", priceYuan: 100, inventoryMode: "pool" };
    const r = await op("adminSaveSpec", { spec, fulfillment: [], payments: [] });
    expect(r).toMatchObject({ ok: true });
    specId = r.specId;
    // the owner picked a payment method for it; the AI's price change must not drop it
    const pm = s.db.query("SELECT id FROM payment_methods ORDER BY id LIMIT 1").get() as { id: number };
    s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (?, ?, 1)").run(specId, pm.id);
    const r2 = await op("adminSaveSpec", { spec: { ...spec, id: specId, priceYuan: 95 }, fulfillment: [], payments: [], paymentMethodIds: [] });
    expect(r2.ok).toBe(true);
    const got = await op("adminGetSpec", { specId });
    expect(got.spec.priceYuan).toBe(95);
    expect(got.paymentMethodIds).toEqual([pm.id]);
  });

  test("upload a brand logo and a spec image", async () => {
    const a = await op("adminUploadProductLogo", { entityType: "brand", entityId: brandId, mime: "image/png", dataBase64: PNG_1PX });
    expect(a).toMatchObject({ ok: true, reason: "uploaded" });
    const b = await op("adminUploadProductLogo", { entityType: "spec", entityId: specId, mime: "image/png", dataBase64: PNG_1PX });
    expect(b.ok).toBe(true);
  });

  test("import voucher codes and check the stock (codes shown masked)", async () => {
    // the pool itself is made by the owner (creating / changing pools is not part of the operator set)
    s.db.query("INSERT INTO voucher_pools (name, spec_id) VALUES ('Muse 库', ?)").run(specId);
    const r = await op("adminImportVoucherCodes", { specId, codes: [{ code: "MUSE-AAAA-1111" }, { code: "MUSE-BBBB-2222" }, { code: "MUSE-AAAA-1111" }] });
    expect(r).toMatchObject({ ok: true, imported: 2, skipped: 1 });
    const pools = await op("adminListVoucherPools");
    expect(pools.ok).toBe(true);
    expect(JSON.stringify(pools)).toContain("Muse 库");
    const codes = await op("adminListVoucherCodes", { specId });
    expect(codes.ok).toBe(true);
    expect(codes.total).toBe(2);
    for (const c of codes.codes) { expect(c.code).not.toContain("AAAA-1111"); expect(c.code).not.toContain("BBBB-2222"); expect(c.code).toContain("•"); }
    // stock per spec in one call
    const specs = await op("adminListSpecs", { brandId });
    expect(specs.ok).toBe(true);
    expect(specs.specs.find((x: any) => x.id === specId)).toMatchObject({ name: "Muse 面额 100", priceYuan: 95, availableCodes: 2, brandName: "Muse 品牌" });
    // the owner still sees them in full
    const full = await s.call("adminListVoucherCodes", { apiKey: OWNER_KEY, specId });
    expect(full.codes.map((c: any) => c.code).sort()).toEqual(["MUSE-AAAA-1111", "MUSE-BBBB-2222"]);
  });

  test("dashboard and orders, read-only; product page lists", async () => {
    for (const a of ["adminDashboard", "adminGetHealth", "adminListOrders", "adminListVerifyQueue", "adminProductHealth", "adminListInstances", "adminListPaymentMethods", "adminListFulfillmentMethods", "adminListFlows", "adminListPoolSpecs", "adminListSupplySources"]) {
      const r = await op(a);
      expect({ a, ok: r.ok, reason: r.reason }).toMatchObject({ a, ok: true });
    }
  });

  test("a half-set-up owner session cookie in the same browser does not get in the way", async () => {
    const rawId = "halfsetupcookie_0123456789abcdef";
    const t = Date.now();
    s.db.query("INSERT INTO sessions (id_hash, identity_kind, identity_id, scopes, setup_state, totp_verified_at, created_at, expires_at, last_seen_at, ua_summary, ip_summary, revoked) VALUES (?, 'owner', 'owner', '*', 'password', NULL, ?, ?, ?, '', '', 0)")
      .run(createHash("sha256").update(rawId).digest("hex"), t, t + 3600_000, t);
    const r = await op("adminListBrands", {}, { cookie: `sa_session=${rawId}` });
    expect(r.ok).toBe(true);
    // and the operator key does not borrow the cookie's identity either
    const k = await op("adminListKeys", {}, { cookie: `sa_session=${rawId}` });
    expect(k.ok).toBe(false);
    expect(k.reason).toStartWith("ai_operator_forbidden");
  });
});

describe("refused for anything sensitive, with a clear reason", () => {
  const cases: [string, string, Record<string, unknown>][] = [
    ["money: confirm paid", "confirmPaid", { orderId: "ORD-X", source: "admin" }],
    ["money: refund", "refundOrder", { orderId: "ORD-X", secondConfirm: true }],
    ["money: create refund", "adminCreateRefund", { orderId: "ORD-X", amountYuan: 1 }],
    ["money: settlement paid", "adminMarkSettlementPaid", { settlementId: "S-1" }],
    ["money: card recharge paid", "confirmCardRechargePaid", { rechargeId: "R-1", source: "admin" }],
    ["money: wholesaler balance", "adminRechargeWholesaler", { id: 1, amountUsdt: "10" }],
    ["money: spec payment option", "adminSavePaymentOption", { specId: 1, name: "x", methodKey: "usdt" }],
    ["keys: create key", "adminCreateKey", { name: "x", scopes: ["products:read"] }],
    ["keys: list keys", "adminListKeys", {}],
    ["keys: new AI operator key", "adminCreateAiOperatorKey", { name: "Grok" }],
    ["accounts: reset partner key", "adminResetAgentKey", { agentId: 1 }],
    ["settings", "adminUpdateSetting", { key: "store_name", value: "x" }],
    ["export / reveal", "adminRevealOrderFields", { orderId: "ORD-X", reason: "look" }],
    ["legal publishing", "adminPublishLegalDocument", { doc: "terms", bodyZh: "x", bodyEn: "x", changeNote: "x", effectiveDate: "2026-11-01" }],
    ["breaker", "adminResetSuperWatchdogBreaker", {}],
    ["delete", "adminDeleteBrand", { id: 1 }],
    ["restock purchase", "adminTriggerRestock", { specId: 1 }],
  ];
  for (const [label, action, args] of cases) {
    test(label, async () => {
      const r = await op(action, args);
      expect(r.ok).toBe(false);
      expect(r.reason).toStartWith("ai_operator_forbidden: AI 运营密钥不能做这个操作");
    });
  }

  test("saving a spec with payment options is refused (prices are fine)", async () => {
    const r = await op("adminSaveSpec", { spec: { id: specId, brandId, name: "Muse 面额 100", priceYuan: 90, inventoryMode: "pool" }, fulfillment: [], payments: [{ name: "x", methodKey: "usdt", boundInstanceKey: "evil" }] });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("ai_operator_forbidden");
  });

  test("refusals are audited with the key name", () => {
    const rows = s.db.query("SELECT target, detail_json FROM audit_log WHERE action = 'ai_operator.denied'").all() as any[];
    expect(rows.length).toBeGreaterThanOrEqual(10);
    expect(rows.some((r) => r.target === "confirmPaid" && JSON.parse(r.detail_json).keyName === "Muse")).toBe(true);
  });
});

describe("limits", () => {
  test("every allowed call is audited with the key name", () => {
    const rows = s.db.query("SELECT target, detail_json, operator_type, operator_id FROM audit_log WHERE action = 'ai_operator.call'").all() as any[];
    const actions = new Set(rows.map((r) => r.target));
    for (const a of ["adminLogin", "adminUpsertBrand", "adminSaveSpec", "adminUploadProductLogo", "adminImportVoucherCodes", "adminListOrders"]) expect(actions.has(a)).toBe(true);
    for (const r of rows) { expect(JSON.parse(r.detail_json).keyName).toBe("Muse"); expect(r.operator_type).toBe("ai"); expect(r.operator_id).toBe(String(opKeyId)); }
  });

  test("one-click disable, and enable again", async () => {
    expect((await s.call("adminUpdateAiOperatorKey", { apiKey: OWNER_KEY, keyId: opKeyId, disabled: true })).ok).toBe(true);
    const r = await op("adminListBrands");
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("ai_operator_disabled");
    expect((await op("adminLogin")).reason).toStartWith("ai_operator_disabled");
    expect((await s.call("adminUpdateAiOperatorKey", { apiKey: OWNER_KEY, keyId: opKeyId, disabled: false })).ok).toBe(true);
    expect((await op("adminListBrands")).ok).toBe(true);
    const list = await s.call("adminListAiOperatorKeys", { apiKey: OWNER_KEY });
    expect(list.keys.find((k: any) => k.id === opKeyId)).toMatchObject({ name: "Muse", disabled: 0 });
  });

  test("an operator key cannot switch itself back on or change its own limits", async () => {
    const r = await op("adminUpdateAiOperatorKey", { keyId: opKeyId, dailyCap: 100000 });
    expect(r.ok).toBe(false);
  });

  test("expiry", async () => {
    const bad = await s.call("adminCreateAiOperatorKey", { apiKey: OWNER_KEY, name: "Grok", expiresOn: "2026-02-31" });
    expect(bad.reason).toStartWith("bad_date");
    const g = await s.call("adminCreateAiOperatorKey", { apiKey: OWNER_KEY, name: "Grok", expiresOn: "2099-12-31" });
    expect(g.ok).toBe(true);
    expect((await op("adminListBrands", {}, { key: g.plainKey })).ok).toBe(true);
    s.db.query("UPDATE api_keys SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, g.keyId);
    const r = await op("adminListBrands", {}, { key: g.plainKey });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("ai_operator_expired");
  });

  test("IP allowlist", async () => {
    const bad = await s.call("adminCreateAiOperatorKey", { apiKey: OWNER_KEY, name: "IP", ipAllowlist: "1.2.3.999" });
    expect(bad.reason).toStartWith("bad_ip");
    const k = await s.call("adminCreateAiOperatorKey", { apiKey: OWNER_KEY, name: "IP", ipAllowlist: "198.51.100.5, 192.0.2.0/24" });
    expect(k.ok).toBe(true);
    expect((await op("adminListBrands", {}, { key: k.plainKey, ip: "198.51.100.5" })).ok).toBe(true);
    expect((await op("adminListBrands", {}, { key: k.plainKey, ip: "192.0.2.77" })).ok).toBe(true);
    const r = await op("adminListBrands", {}, { key: k.plainKey, ip: "203.0.113.9" });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("ai_operator_ip");
  });

  test("daily cap", async () => {
    const k = await s.call("adminCreateAiOperatorKey", { apiKey: OWNER_KEY, name: "Cap", dailyCap: 3 });
    for (let i = 0; i < 3; i++) expect((await op("adminListBrands", {}, { key: k.plainKey })).ok).toBe(true);
    const r = await op("adminListBrands", {}, { key: k.plainKey });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("ai_operator_daily_cap");
    // the next Beijing day starts again
    s.db.query("UPDATE api_keys SET daily_day = '2000-01-01' WHERE id = ?").run(k.keyId);
    expect((await op("adminListBrands", {}, { key: k.plainKey })).ok).toBe(true);
    // a refused call does not use up the cap: Cap is at 1 now
    expect((s.db.query("SELECT daily_count AS n FROM api_keys WHERE id = ?").get(k.keyId) as any).n).toBe(1);
  });

  test("ordinary AI keys and the owner key are not affected", async () => {
    const plain = await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "old ai", scopes: ["products:read", "settings:write"] });
    expect((await s.call("adminListBrands", { apiKey: plain.plainKey })).ok).toBe(true);
    expect((await s.call("adminImportVoucherCodes", { apiKey: plain.plainKey, specId, codes: [{ code: "OLD-KEY-CODE-1" }] })).ok).toBe(true);
    expect((await s.call("adminListKeys", { apiKey: OWNER_KEY })).ok).toBe(true);
    const n = s.db.query("SELECT count(*) AS n FROM audit_log WHERE action = 'ai_operator.call' AND operator_id = ?").get(String(plain.keyId)) as any;
    expect(n.n).toBe(0);
  });
});
