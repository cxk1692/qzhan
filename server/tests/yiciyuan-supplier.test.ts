// 异次元发卡 店铺对接 as a supplier (supplier_dialects.ts yiciyuan): the address, their signature, the goods list, a purchase and every
// answer that decides whether money may have been taken. The upstream here is a stand-in that checks each call the way their own code does.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { dialectFor, yiciyuan, yiciyuanSign, type DialectConn } from "../src/plugins/adapters/supplier_dialects";

// two lines signed by their own PHP (Str::generateSignature: ksort, empty fields dropped, urldecode(http_build_query) . "&key=" . key, md5)
const VECTOR = { shared_code: "ABCD1234EFGH5678", race: "高级 版+1&x=y", num: "2", card_id: "0", device: "0", password: "", contact: "qz0123456789abcdef", request_no: "0123456789abcdef0123456789abcdef", app_id: "1024" };

const APP_ID = "1024", APP_KEY = "abcDEF123";
type Call = { path: string; form: Record<string, string>; raw: string };
let calls: Call[] = [];
let up: { balance: number; tradeMsg: string; deliveryStatus: number | null; taken: Map<string, string>; down: boolean; noQuery: boolean; noStock: boolean };
const ITEMS = [
  { id: 1, name: "AI 会员", children: [
    { code: "PLUS0000AAAA1111", name: "<b>ChatGPT Plus</b> 月卡", description: "<p>自动发货</p>", price: "120.00", user_price: "110.00", status: 1, delivery_way: 0, stock: 7, config: "", widget: "[]", minimum: 0, maximum: 0 },
    { code: "GROK0000BBBB2222", name: "SuperGrok", description: "", price: "90", user_price: "0", status: 1, delivery_way: 0, stock: 0, config: "[category]\n月卡=80\n季卡=220\n", widget: "", minimum: 2, maximum: 0 },
    { code: "HAND0000CCCC3333", name: "人工代开", description: "", price: "50", user_price: "45", status: 1, delivery_way: 1, stock: 0, config: "", widget: "[]", minimum: 0, maximum: 0 },
    { code: "FORM0000DDDD4444", name: "要填邮箱的", description: "", price: "30", user_price: "0", status: 1, delivery_way: 0, stock: 3, config: "", widget: JSON.stringify([{ name: "email", cn: "邮箱", type: "input", regex: "" }]), minimum: 0, maximum: 0 },
    { code: "SMS00000EEEE5555", name: "海外短信", description: "接码 一次", price: "5", user_price: "0", status: 1, delivery_way: 0, stock: 99, config: "", widget: "[]", minimum: 0, maximum: 0 },
    { code: "OFF00000FFFF6666", name: "下架了", description: "", price: "5", user_price: "0", status: 0, delivery_way: 0, stock: 9, config: "", widget: "[]", minimum: 0, maximum: 0 },
  ] },
];
const find = (code: string) => ITEMS[0]!.children.find((x) => x.code === code);
const answer = (data: unknown, code = 200, msg = "success") => new Response(JSON.stringify({ code, msg, data }), { headers: { "content-type": "application/json" } });

/** what their SharedValidation + Shared\Commodity do with a call */
const fakeFetch: DialectConn["fetch"] = async (url, init) => {
  const u = new URL(url);
  if (up.down && u.pathname === "/shared/commodity/trade") throw new Error("The operation timed out."); // it may have got there
  const raw = String(init.body ?? "");
  const form = Object.fromEntries(new URLSearchParams(raw));
  calls.push({ path: u.pathname, form, raw });
  expect(new Headers(init.headers).get("content-type")).toBe("application/x-www-form-urlencoded");
  if (form.app_id !== APP_ID) return answer(null, 0, "商户ID不存在");
  if (form.sign !== yiciyuanSign(form, APP_KEY)) return answer(null, 0, "密钥错误");
  switch (u.pathname) {
    case "/shared/authentication/connect": return answer({ shopName: "上游小店", balance: up.balance });
    case "/shared/commodity/items": return answer(ITEMS);
    case "/shared/commodity/item": { const p = find(form.code ?? ""); return p ? answer(p) : answer(null, 0, "商品不存在"); }
    case "/shared/commodity/stock": {
      if (up.noStock) return new Response("<html>404</html>", { status: 404 });
      const p = find(form.code ?? "");
      return p ? answer({ stock: String(p.config && form.race === "季卡" ? 0 : p.stock || 5) }) : answer(null, 0, "商品不存在");
    }
    case "/shared/commodity/inventory": { const p = find(form.sharedCode ?? ""); return p ? answer({ count: p.stock, delivery_way: p.delivery_way }) : answer(null, 0, "商品不存在"); }
    case "/shared/commodity/trade": {
      if (up.tradeMsg) return answer(null, 0, up.tradeMsg);
      const req = form.request_no ?? "";
      if (!/^[A-Za-z0-9]{1,32}$/.test(req)) return answer(null, 0, "请求号不正确");
      if (up.taken.has(req)) return answer(null, 0, "The request ID already exists");
      const n = Number(form.num);
      const secret = Array.from({ length: n }, (_, i) => `CARD-${form.shared_code}-${form.race || "x"}-${i + 1}`).join("\n");
      up.taken.set(req, secret);
      return answer({ tradeNo: "182930000000000001", secret, ...(up.deliveryStatus === null ? {} : { delivery_status: up.deliveryStatus }) });
    }
    case "/shared/commodity/queryByRequest": {
      if (up.noQuery) return new Response("not found", { status: 404 });
      const s = up.taken.get(form.request_no ?? "");
      return answer(s ? { found: true, trade_no: "1", secret: s, status: 1, delivery_status: 1 } : { found: false });
    }
  }
  return new Response("not found", { status: 404 });
};
const conn = (over: Partial<DialectConn> = {}): DialectConn => ({ apiKey: APP_ID, secret: APP_KEY, baseUrl: "https://up.example.com/shared", fetch: fakeFetch, ...over });
const codeOf = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return `${(e as { code?: string }).code}: ${(e as Error).message}`; } };
const trades = () => calls.filter((x) => x.path === "/shared/commodity/trade");

const env = { ...process.env };
beforeEach(() => {
  calls = [];
  up = { balance: 100, tradeMsg: "", deliveryStatus: 1, taken: new Map(), down: false, noQuery: false, noStock: false };
  process.env.SA_HOSTED_SHOP = "1"; process.env.SA_SELF_HOSTED = "1"; process.env.SA_SHOP_ID = "self";
  process.env.SA_ENCRYPTION_KEY = randomBytes(32).toString("base64");
});
afterEach(() => { process.env = { ...env }; });

describe("异次元发卡 店铺对接", () => {
  test("known by https and the path exactly /shared, on any host", () => {
    for (const u of ["https://shop.example.com/shared", "https://shop.example.com/shared/", "https://a.b.example.org/shared"]) expect(dialectFor(u)?.name).toBe("异次元发卡");
    for (const u of ["http://shop.example.com/shared", "https://shop.example.com/shared/commodity", "https://shop.example.com/shared?x=1", "https://shop.example.com/", "https://shop.example.com/api/v1/upstream"]) expect(dialectFor(u)?.name).not.toBe("异次元发卡");
  });
  test("the signature is the one their PHP makes (a + in the key counts as a space there)", () => {
    expect(yiciyuanSign(VECTOR, "abcDEF123")).toBe("dc40394e262ae69163395ab17afb67ce");
    expect(yiciyuanSign(VECTOR, "k3y&secret=+中")).toBe("5c3b230b0ea4fde5cea0677d6e2fb94a");
    expect(yiciyuanSign({ ...VECTOR, sign: "whatever" }, "abcDEF123")).toBe("dc40394e262ae69163395ab17afb67ce");
  });
  test("the list: one line per 种类, 会员价 first; manual, form or stopped goods can't be bought by themselves; the key never leaves", async () => {
    const list = await yiciyuan.list(conn());
    expect(list.map(({ about: _a, ...p }) => p)).toEqual([
      { id: "PLUS0000AAAA1111", name: "ChatGPT Plus 月卡", price: 110, currency: "CNY", stock: 7, auto: true },
      { id: "GROK0000BBBB2222:月卡", name: "SuperGrok（月卡）", price: 80, currency: "CNY", stock: 0, auto: true },
      { id: "GROK0000BBBB2222:季卡", name: "SuperGrok（季卡）", price: 220, currency: "CNY", stock: 0, auto: true },
      { id: "HAND0000CCCC3333", name: "人工代开", price: 45, currency: "CNY", stock: 0, auto: false },
      { id: "FORM0000DDDD4444", name: "要填邮箱的", price: 30, currency: "CNY", stock: 3, auto: false },
      { id: "SMS00000EEEE5555", name: "海外短信", price: 5, currency: "CNY", stock: 99, auto: true },
    ]);
    expect(calls.map((x) => x.path)).toEqual(["/shared/authentication/connect", "/shared/commodity/items"]);
    for (const x of calls) { expect(x.raw).not.toContain(APP_KEY); expect(Object.keys(x.form)).not.toContain("app_key"); }
  });
  test("a wrong 商户ID or 密钥 is said plainly; no 密钥 at all is asked for before anything is sent", async () => {
    expect(await codeOf(yiciyuan.list(conn({ secret: "wrong" })))).toStartWith("BAD_API_KEY: 商户密钥不对");
    expect(await codeOf(yiciyuan.list(conn({ apiKey: "9" })))).toStartWith("BAD_API_KEY: 商户 ID 不对");
    calls = [];
    expect(await codeOf(yiciyuan.list(conn({ secret: "" })))).toStartWith("MISSING_API_KEY");
    expect(calls).toHaveLength(0);
  });
  test("a purchase: looks first, then one trade with a request number of ours; the cards come back one per line", async () => {
    const cards = await yiciyuan.buy(conn(), { productId: "PLUS0000AAAA1111", quantity: 3, idempotencyKey: "restock-7" });
    expect(cards).toEqual(["CARD-PLUS0000AAAA1111-x-1", "CARD-PLUS0000AAAA1111-x-2", "CARD-PLUS0000AAAA1111-x-3"]);
    expect(calls.map((x) => x.path)).toEqual(["/shared/commodity/item", "/shared/commodity/stock", "/shared/commodity/trade"]);
    const t = trades()[0]!.form;
    expect(t).toMatchObject({ shared_code: "PLUS0000AAAA1111", num: "3", card_id: "0", request_no: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(t.contact!.length).toBeLessThanOrEqual(32);
    // a 种类 goes as race
    expect(await yiciyuan.buy(conn(), { productId: "GROK0000BBBB2222:月卡", quantity: 2, idempotencyKey: "restock-8" })).toEqual(["CARD-GROK0000BBBB2222-月卡-1", "CARD-GROK0000BBBB2222-月卡-2"]);
    expect(trades()[1]!.form.race).toBe("月卡");
  });
  test("asked again with the same order: the order there is fetched back, never bought twice", async () => {
    const a = await yiciyuan.buy(conn(), { productId: "PLUS0000AAAA1111", quantity: 1, idempotencyKey: "order-42" });
    const b = await yiciyuan.buy(conn(), { productId: "PLUS0000AAAA1111", quantity: 1, idempotencyKey: "order-42" });
    expect(b).toEqual(a);
    expect(up.taken.size).toBe(1);
    expect(calls.at(-1)!.path).toBe("/shared/commodity/queryByRequest");
    // an older version can't find it again: 结果未知
    up.noQuery = true;
    expect(await codeOf(yiciyuan.buy(conn(), { productId: "PLUS0000AAAA1111", quantity: 1, idempotencyKey: "order-42" }))).toStartWith("UNCLEAR");
  });
  test("two open-source shops on one supplier account don't share request numbers", async () => {
    await yiciyuan.buy(conn(), { productId: "PLUS0000AAAA1111", quantity: 1, idempotencyKey: "restock-1" });
    process.env.SA_ENCRYPTION_KEY = randomBytes(32).toString("base64"); // another install, also "self"
    await yiciyuan.buy(conn(), { productId: "PLUS0000AAAA1111", quantity: 1, idempotencyKey: "restock-1" });
    const [x, y] = trades().map((t) => t.form.request_no);
    expect(x).not.toBe(y);
    expect(up.taken.size).toBe(2);
  });
  test("refused before anything is bought: 禁售清单, manual / form goods, a missing 种类, under the minimum, out of stock", async () => {
    expect(await codeOf(yiciyuan.buy(conn(), { productId: "SMS00000EEEE5555", quantity: 1, idempotencyKey: "a" }))).toContain("禁售清单（接码）");
    expect(await codeOf(yiciyuan.buy(conn(), { productId: "HAND0000CCCC3333", quantity: 1, idempotencyKey: "b" }))).toStartWith("NEEDS_EMAIL_ACTIVATION");
    expect(await codeOf(yiciyuan.buy(conn(), { productId: "FORM0000DDDD4444", quantity: 1, idempotencyKey: "c" }))).toStartWith("NEEDS_EMAIL_ACTIVATION");
    expect(await codeOf(yiciyuan.buy(conn(), { productId: "GROK0000BBBB2222", quantity: 2, idempotencyKey: "d" }))).toStartWith("PRODUCT_NOT_FOUND");
    expect(await codeOf(yiciyuan.buy(conn(), { productId: "GROK0000BBBB2222:月卡", quantity: 1, idempotencyKey: "e" }))).toContain("最少买 2 个");
    expect(await codeOf(yiciyuan.buy(conn(), { productId: "GROK0000BBBB2222:季卡", quantity: 2, idempotencyKey: "f" }))).toBe("OUT_OF_STOCK: 异次元这个商品没货了");
    expect(await codeOf(yiciyuan.buy(conn(), { productId: "OFF00000FFFF6666", quantity: 1, idempotencyKey: "g" }))).toStartWith("PRODUCT_NOT_FOUND");
    expect(await codeOf(yiciyuan.buy(conn(), { productId: "bad id!", quantity: 1, idempotencyKey: "h" }))).toStartWith("PRODUCT_NOT_FOUND");
    expect(trades()).toHaveLength(0);
  });
  test("older versions without the stock call: the cards left come from their inventory answer", async () => {
    up.noStock = true;
    expect(await yiciyuan.stock(conn(), "PLUS0000AAAA1111")).toBe(7);
    expect(calls.map((x) => x.path)).toEqual(["/shared/commodity/stock", "/shared/commodity/inventory"]);
  });
  test("money: only their own before-payment refusals say nothing was taken; anything else is 结果未知", async () => {
    const buy = () => codeOf(yiciyuan.buy(conn(), { productId: "PLUS0000AAAA1111", quantity: 1, idempotencyKey: `k${Math.random()}` }));
    up.tradeMsg = "余额不足";
    expect(await buy()).toStartWith("INSUFFICIENT_BALANCE");
    up.tradeMsg = "库存不足";
    expect(await buy()).toStartWith("OUT_OF_STOCK");
    up.tradeMsg = "本商品单次最多购买1个";
    expect(await buy()).toStartWith("REFUSED");
    up.tradeMsg = "调用方 IP 不在该账号的对接白名单内";
    expect(await buy()).toContain("白名单");
    up.tradeMsg = "系统繁忙";
    expect(await buy()).toStartWith("UNCLEAR");
    up.tradeMsg = "";
    up.deliveryStatus = 0; // taken, still being delivered
    expect(await buy()).toStartWith("UNCLEAR");
    up.deliveryStatus = null; // an older version says nothing about it: the cards are what counts
    expect(await buy()).toBe("ok");
    up.down = true;
    expect(await buy()).toStartWith("UNCLEAR");
  });
});
