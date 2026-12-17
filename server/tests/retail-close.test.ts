// 停止零售 (B 端清单第 0 步, 2026-10-31): a date first only shows a banner; the switch then refuses every new way in
// (orders, carts, GPT top-ups, card applications and recharges, wholesale orders and recharges, agent applications,
// promoter sign-ups) with the notice, while lookups, paying an order placed before and its delivery go on.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { stepUpNeeded } from "../src/auth";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer(); }, 60_000);
afterAll(async () => { await s?.stop(); });

const PASSWORD = "lookup-1234";
const order = (email = uniqueEmail()) => s.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 1, email, lookupPassword: PASSWORD });
const set = (key: string, value: string) => s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key, value });
const reason = async (action: string) => ((await (await s.raw(action, {})).json()) as { data?: { reason?: string } }).data?.reason ?? "";

test("a closing date is only a banner: orders go on, the storefront knows the date; a bad date is refused", async () => {
  expect((await set("retail_closing_at", "2026-12-01")).ok).toBe(true);
  expect((await set("retail_closing_at", "12/01")).reason).toContain("YYYY-MM-DD");
  expect((await s.call("getStorefront", {})).settings.retail_closing_at).toBe("2026-12-01");
  expect((await order()).ok).toBe(true);
}, 60_000);

test("switched off: every new way in is refused with the notice; lookups, an earlier order's payment and delivery go on", async () => {
  const email = uniqueEmail();
  const before = await order(email); // placed before the switch
  expect(before.ok).toBe(true);
  expect(stepUpNeeded("adminUpdateSetting", { key: "retail_closed" })).toBe(true);
  expect((await set("retail_closed", "1")).ok).toBe(true);
  for (const a of ["createOrder", "createCart", "createGptSubscriptionOrder", "applyForCard", "rechargeCard", "wholesalerCreateOrder", "wholesalerOpenRecharge", "submitAgentApplication", "referralSignup"]) {
    expect([a, await reason(a)]).toEqual([a, "retail_closed: 本站已停止零售，不再接新订单。已有订单照常查询、发货和售后。"]);
  }
  expect((await set("retail_closed_notice", "我们已转型做建站服务，谢谢你一直以来的支持。")).ok).toBe(true);
  expect(await reason("createOrder")).toBe("retail_closed: 我们已转型做建站服务，谢谢你一直以来的支持。");
  // the customer still finds the order, pays it and it is confirmed
  expect((await s.call("lookupOrders", { email, lookupPassword: PASSWORD })).orders.map((o: { id: string }) => o.id)).toContain(before.order.id);
  expect((await s.call("submitPaymentProof", { orderId: before.order.id, email, lookupPassword: PASSWORD, paymentProof: `0x${"ab".repeat(32)}` })).ok).toBe(true);
  const paid = await s.call("confirmPaid", { apiKey: OWNER_KEY, orderId: before.order.id, source: "admin" });
  expect([paid.ok, paid.reason]).toEqual([true, "paid"]);
  expect((await s.call("getStorefront", {})).settings.retail_closed).toBe("1");
}, 60_000);

test("Q站 官网 (2026-11-03): once retail has stopped, aiqq.io's page carries the mark the app opens the Q站 page with", async () => {
  const PAGE = "<!doctype html><html><head><title>AI基地</title></head><body>app</body></html>";
  await Bun.write(join(s.dir, "index.html"), PAGE);
  expect(await (await fetch(`${s.url}/`)).text()).toContain('<meta name="qzhan-home" content="1" />');
  expect((await set("retail_closed", "0")).ok).toBe(true);
  expect(await (await fetch(`${s.url}/`)).text()).toBe(PAGE); // before the switch: the page as it is
  expect((await set("retail_closed", "1")).ok).toBe(true);
});

test("switched back on: orders are taken again", async () => {
  expect((await set("retail_closed", "0")).ok).toBe(true);
  expect((await order()).ok).toBe(true);
}, 60_000);

test("the owner's 收款码 upload is an admin change, not the 合作模式 feature (轻量版 / 基础版 shops can upload)", async () => {
  const { ACTION_CATEGORIES } = await import("../src/core/action_categories");
  expect(ACTION_CATEGORIES.paymentUploadAlipayQr).toBe("admin_write");
});
