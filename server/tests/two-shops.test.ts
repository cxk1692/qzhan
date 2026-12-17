// 第 7 步 · 两家店之间数据不串 (B 端清单, 2026-10-31): every shop is its own process with its own database, keys and
// upload folder. Two shops side by side, with the same product names, the same customer email at the same moment and
// the same agent code: each one sees only its own; one shop's owner key opens nothing in the other; an upload stays home.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
const B_KEY = "shop-b-owner-key-0123456789";
let a: TestServer, b: TestServer;
beforeAll(async () => {
  [a, b] = await Promise.all([startServer({ PAY_RETURN_BASE: "https://a.example" }), startServer({ PAY_RETURN_BASE: "https://b.example" })]);
  // each real shop has its own owner key (shopctl provision takes over the factory one)
  b.db.query("UPDATE api_keys SET key_hash = ? WHERE key_type = 'owner'").run(await Bun.password.hash(B_KEY));
}, 60_000);
afterAll(async () => { await Promise.all([a?.stop(), b?.stop()]); });

test("the same customer email orders in both shops at the same moment: each shop finds only its own order", async () => {
  const email = uniqueEmail();
  const args = { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 1, email, lookupPassword: "lookup-1234" };
  const [ra, rb] = await Promise.all([a.call("createOrder", args), b.call("createOrder", args)]);
  expect([ra.ok, rb.ok]).toEqual([true, true]);
  const la = (await a.call("lookupOrders", { email, lookupPassword: "lookup-1234" })).orders.map((o: { id: string }) => o.id);
  const lb = (await b.call("lookupOrders", { email, lookupPassword: "lookup-1234" })).orders.map((o: { id: string }) => o.id);
  expect(la).toEqual([ra.order.id]);
  expect(lb).toEqual([rb.order.id]);
  // the same product name in both, priced on its own
  a.db.query("UPDATE specs SET price_yuan = 11 WHERE id = 1").run();
  const nameA = (a.db.query("SELECT name FROM specs WHERE id = 1").get() as { name: string }).name;
  expect((b.db.query("SELECT name FROM specs WHERE id = 1").get() as { name: string }).name).toBe(nameA);
  expect((b.db.query("SELECT price_yuan p FROM specs WHERE id = 1").get() as { p: number }).p).not.toBe(11);
}, 60_000);

test("the same partner code in both shops belongs to two different partners", async () => {
  a.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, custom_domain, link_enabled) VALUES ('甲店的合作伙伴', '', '871', 'approved', ?, '', 1)").run(Date.now());
  b.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, custom_domain, link_enabled) VALUES ('乙店的合作伙伴', '', '871', 'approved', ?, '', 1)").run(Date.now());
  const find = async (s: TestServer, key: string) => ((await s.call("adminListAgents", { apiKey: key })).agents as { refCode: string; name: string; link: string }[]).find((x) => x.refCode === "871");
  const [ga, gb] = [await find(a, OWNER_KEY), await find(b, B_KEY)];
  expect([ga?.name, gb?.name]).toEqual(["甲店的合作伙伴", "乙店的合作伙伴"]);
  expect([ga?.link, gb?.link]).toEqual(["https://a.example/#/r/871", "https://b.example/#/r/871"]);
}, 60_000);

test("one shop's owner key opens nothing in the other; an upload stays in its own shop", async () => {
  expect((await b.call("adminListAgents", { apiKey: OWNER_KEY })).ok).toBe(false);
  expect((await a.call("adminListAgents", { apiKey: B_KEY })).ok).toBe(false);
  const up = await a.call("paymentUploadAlipayQr", { apiKey: OWNER_KEY, mime: "image/png", dataBase64: PNG.toString("base64"), which: "wechat" });
  expect(up.ok).toBe(true);
  expect([existsSync(join(a.dir, up.url)), existsSync(join(b.dir, up.url))]).toEqual([true, false]);
  const qb = await b.call("getPaymentInfo", { kind: "membership", methodKey: "wechat", specId: 1, payableYuan: 10 });
  expect(qb.wechatQrUrl).toBe("");
}, 60_000);
