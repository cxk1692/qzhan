// may only use payment types that pay straight into the shop owner's own account. Every type there is today does; a new type must be
// listed in PAYMENT_MONEY_TO, and one that would take the money into Q站 first waits for the 实名 (createGatewayPayment refuses it).
import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { kycUnverified } from "../src/core/plan";
import { KYC_PAYMENT_REASON, PAYMENT_ADAPTERS, PAYMENT_MONEY_TO, paymentKycRefusal } from "../src/plugins/registry";
import type { Ctx } from "../src/space-sdk";

const saved = process.env.SA_HOSTED_SHOP;
afterAll(() => { if (saved === undefined) delete process.env.SA_HOSTED_SHOP; else process.env.SA_HOSTED_SHOP = saved; });

test("every payment type says where its money goes, and today all of them pay the owner directly", () => {
  expect(Object.keys(PAYMENT_MONEY_TO).sort()).toEqual(Object.keys(PAYMENT_ADAPTERS).sort());
  for (const [type, to] of Object.entries(PAYMENT_MONEY_TO)) expect([type, to]).toEqual([type, "owner"]);
  // Q站's own Stripe (the 官网's fees, type "stripe") is not a shop payment type at all
  expect(PAYMENT_ADAPTERS.stripe).toBeUndefined();
});

test("a shop without its 实名 may use only the types that pay the owner directly; after the 实名, any", () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE job_state (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE audit_log (id INTEGER PRIMARY KEY, actor TEXT, action TEXT, target TEXT, detail_json TEXT, operator_type TEXT, operator_id TEXT, before_json TEXT, after_json TEXT, created_at INTEGER)");
  const d = drizzle(db);
  const ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} } as Ctx;
  const put = (state: Record<string, unknown>) => db.query("INSERT INTO job_state (key, value) VALUES ('plan_state', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify({ signed: "", state: { plan: "basic", expiresAt: Date.now() + 86_400_000, ...state }, fetchedAt: Date.now() }));
  process.env.SA_HOSTED_SHOP = "1";

  put({ kycLater: true });
  expect(kycUnverified(ctx)).toBe(true);
  for (const type of Object.keys(PAYMENT_ADAPTERS)) expect(paymentKycRefusal(ctx, type)).toBe("");
  expect(paymentKycRefusal(ctx, "via_qzhan")).toBe(KYC_PAYMENT_REASON); // a type not listed counts as going through Q站
  expect(KYC_PAYMENT_REASON).toStartWith("kyc_first: ");
  // still waiting for the 实名 (先实名): the same
  put({ kycPending: true });
  expect(paymentKycRefusal(ctx, "via_qzhan")).toBe(KYC_PAYMENT_REASON);
  // 实名 done (no mark in the state)
  put({});
  expect(kycUnverified(ctx)).toBe(false);
  expect(paymentKycRefusal(ctx, "via_qzhan")).toBe("");
  // aiqq.io itself (not a hosted shop): never
  delete process.env.SA_HOSTED_SHOP;
  put({ kycLater: true });
  expect(kycUnverified(ctx)).toBe(false);
  expect(paymentKycRefusal(ctx, "via_qzhan")).toBe("");
});

test("the gateway asks before it makes any payment", async () => {
  const src = await Bun.file(new URL("../src/actions.ts", import.meta.url)).text();
  const fn = src.slice(src.indexOf("async function createGatewayPayment("), src.indexOf("async function createGatewayPayment(") + 1200);
  expect(fn).toContain("const kycRefused = paymentKycRefusal(ctx, adapter.type);");
  expect(fn.indexOf("paymentKycRefusal")).toBeLessThan(fn.indexOf("db.select().from(schema.orders)"));
});
