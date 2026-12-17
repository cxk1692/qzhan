// Legal step 1 and product English (2026-10-22, storefront redesign):
// the server insists on 我已阅读并同意 and records the versions; the footer settings are public;
// product text is machine-translated once, redone when the Chinese changes, and a hand edit wins.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";
import { NEW_ADDRESS, NEW_COMPANY } from "../src/core/main_operator";

let s: TestServer;
let fake: ReturnType<typeof Bun.serve>;
let calls = 0;
beforeAll(async () => {
  // a stand-in for the Anthropic Messages API: answers every id with "EN:" + the Chinese
  fake = Bun.serve({
    port: 0,
    async fetch(req) {
      calls++;
      const body = (await req.json()) as { messages: { content: string }[] };
      const items = JSON.parse(body.messages[0]!.content) as { id: string; zh: string }[];
      const out = Object.fromEntries(items.map((it) => [it.id, `EN:${it.zh}`]));
      return Response.json({ content: [{ type: "text", text: JSON.stringify(out) }] });
    },
  });
  s = await startServer({ ANTHROPIC_API_BASE: `http://127.0.0.1:${fake.port}` });
  s.db.exec("UPDATE settings SET value = '1' WHERE key = 'legal_consent_required'");
  s.db.exec("UPDATE specs SET inventory_mode = 'unlimited'");
}, 180_000);
afterAll(async () => { await s?.stop(); fake?.stop(); });

const order = (extra: Record<string, unknown> = {}) => s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}`, ...extra });

test("an order without 我已阅读并同意 is refused by the server; with it the versions are kept", async () => {
  const no = await order();
  expect(no.ok).toBe(false);
  expect(no.reason).toStartWith("legal_required");
  const yes = await order({ legal: { agreed: true, versions: { terms: "2026-10-24", refund: "2026-10-24", privacy: "2026-10-24" } } });
  expect(yes.ok).toBe(true);
  const row = s.db.query("SELECT legal_agreed_at a, legal_versions v FROM orders WHERE id = ?").get(yes.order.id) as any;
  expect(row.a).toBeGreaterThan(0);
  expect(JSON.parse(row.v).terms).toBe("2026-10-24");
}, 120_000);

test("a cart needs the consent once, and every item records it", async () => {
  const items = [{ specId: 1, fulfillmentOptionId: 1, quantity: 2, fields: {} }];
  const no = await s.call("createCart", { items, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}` });
  expect(no.ok).toBe(false);
  expect(no.reason).toStartWith("legal_required");
  const yes = await s.call("createCart", { items, paymentOptionId: 3, email: uniqueEmail(), lookupPassword: "lookup-1234", paymentProof: `P-${Math.random()}`, legal: { agreed: true, versions: { terms: "2026-10-24" } } });
  expect(yes.ok).toBe(true);
  const rows = s.db.query("SELECT legal_agreed_at a FROM orders WHERE cart_id = ?").all(yes.cartId) as any[];
  expect(rows.length).toBe(2);
  expect(rows.every((r) => r.a > 0)).toBe(true);
}, 120_000);

test("the footer's company info is public in the storefront", async () => {
  const st = await s.call("getStorefront", {});
  // aiqq.io's operator since 2026-11-20 (core/main_operator.ts moves the seeded LLC on start)
  expect(st.settings.company_legal_name).toBe(NEW_COMPANY);
  expect(st.settings.company_address).toBe(NEW_ADDRESS);
}, 180_000);

test("product text is translated by the server, redone when the Chinese changes, and a hand edit wins", async () => {
  const noKey = await s.call("adminTranslateContent", { apiKey: OWNER_KEY });
  expect(noKey.ok).toBe(false);
  expect(noKey.reason).toStartWith("no_key");
  expect((await s.call("adminSetAiKeys", { apiKey: OWNER_KEY, anthropicApiKey: "test-key-not-real" })).ok).toBe(true);
  // the key is write-only
  const settings = await s.call("adminGetPaymentSettings", { apiKey: OWNER_KEY });
  expect(settings.settings.ai_anthropic_api_key).toBeUndefined();
  expect(settings.settings.ai_anthropic_api_key_set).toBe("1");
  let left = 1;
  for (let i = 0; i < 20 && left > 0; i++) left = (await s.call("adminTranslateContent", { apiKey: OWNER_KEY, limit: 25 })).pending;
  expect(left).toBe(0);
  const spec = s.db.query("SELECT id, name FROM specs WHERE id = 1").get() as any;
  let st = await s.call("getStorefront", {});
  const findSpec = (data: any) => data.brands.flatMap((b: any) => b.specs).find((x: any) => x.id === 1);
  expect(findSpec(st).en.name).toBe(`EN:${spec.name}`);
  // Chinese changed → translated again
  s.db.query("UPDATE specs SET name = ? WHERE id = 1").run(`${spec.name}（新）`);
  const before = calls;
  await s.call("adminTranslateContent", { apiKey: OWNER_KEY });
  expect(calls).toBe(before + 1);
  st = await s.call("getStorefront", {});
  expect(findSpec(st).en.name).toBe(`EN:${spec.name}（新）`);
  // a hand edit is kept even when the Chinese changes again
  expect((await s.call("adminSaveContentTranslation", { apiKey: OWNER_KEY, kind: "spec", refId: 1, field: "name", textEn: "Hand-written name" })).ok).toBe(true);
  s.db.query("UPDATE specs SET name = ? WHERE id = 1").run(`${spec.name}（再改）`);
  await s.call("adminTranslateContent", { apiKey: OWNER_KEY });
  st = await s.call("getStorefront", {});
  expect(findSpec(st).en.name).toBe("Hand-written name");
  const list = await s.call("adminListContentTranslations", { apiKey: OWNER_KEY });
  expect(list.rows.find((r: any) => r.kind === "spec" && r.refId === 1 && r.field === "name").manual).toBe(1);
}, 180_000);
