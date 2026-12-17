// 店铺网址：店里的「店铺资料 › 网址」只问总控台（带自己的令牌），
// 自己不碰证书和记录；换之前要再确认一次，申请记进操作记录；aiqq.io 自己没有这个功能。
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const seen: { method: string; path: string; auth: string; body: string }[] = [];
const control = Bun.serve({
  port: 0,
  async fetch(req) {
    const u = new URL(req.url);
    seen.push({ method: req.method, path: `${u.pathname}${u.search}`, auth: req.headers.get("authorization") ?? "", body: req.method === "POST" ? await req.text() : "" });
    if (req.headers.get("authorization") !== "Bearer shop-token-123") return new Response("not found", { status: 404 });
    if (u.pathname !== "/site-address/addrtest") return new Response("not found", { status: 404 });
    if (req.method === "POST") {
      const b = JSON.parse(seen.at(-1)!.body || "{}") as { own?: string; cancelOwn?: boolean; checkOwn?: boolean };
      if (b.cancelOwn) return Response.json({ ok: true, reason: "cancelled", domain: "shop.owner.com" });
      if (b.checkOwn) return Response.json({ ok: true, reason: "checked", domain: "shop.owner.com" });
      if (b.own) return Response.json({ ok: true, reason: "waiting", domain: b.own });
      return Response.json({ ok: true, reason: "queued", domain: "cha.qqai.app" });
    }
    const want = u.searchParams.get("prefix");
    return Response.json({ ok: true, domain: "addrtest.qqai.app", prefix: "addrtest", suffix: "qqai.app", ours: true, legacy: false, pending: "", error: "", nextChangeAt: 0, min: 3, max: 12, own: { domain: "", state: "", note: "", cname: "edge.qqai.app" },
      check: want ? { ok: want !== "ab", reason: want === "ab" ? "bad_prefix: 网址前缀：3-12 个小写字母、数字或 -" : "", domain: `${want}.qqai.app` } : null });
  },
});

let s: TestServer;
beforeAll(async () => {
  s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "addrtest", SA_CONTROL_URL: `http://127.0.0.1:${control.port}`, SA_CONTROL_TOKEN: "shop-token-123" });
  // a hosted shop's owner accepts the 禁售清单 before changing anything
  const plan = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
  expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: plan.aupVersion })).ok).toBe(true);
}, 60_000);
afterAll(async () => { await s?.stop(); control.stop(true); });

describe("店铺网址", () => {
  test("the owner sees the address and whether a prefix would do; the shop asks the 总控台 with its token", async () => {
    const r = await s.call("adminSiteAddress", { apiKey: OWNER_KEY });
    expect(r).toMatchObject({ ok: true, domain: "addrtest.qqai.app", prefix: "addrtest", suffix: "qqai.app", ours: true, check: null });
    expect(seen.at(-1)).toMatchObject({ method: "GET", path: "/site-address/addrtest", auth: "Bearer shop-token-123" });
    expect((await s.call("adminSiteAddress", { apiKey: OWNER_KEY, prefix: " Cha " })).check).toEqual({ ok: true, reason: "", domain: "cha.qqai.app" });
    expect(seen.at(-1)!.path).toBe("/site-address/addrtest?prefix=cha");
    expect((await s.call("adminSiteAddress", { apiKey: OWNER_KEY, prefix: "ab" })).check?.ok).toBe(false);
  });

  test("changing it needs a second yes; the request is logged; nobody without the owner's key may", async () => {
    expect((await s.call("adminSiteAddressChange", { apiKey: OWNER_KEY, prefix: "cha", secondConfirm: false })).reason).toStartWith("second_confirm_required");
    expect(seen.filter((x) => x.method === "POST")).toEqual([]);
    expect(await s.call("adminSiteAddressChange", { apiKey: OWNER_KEY, prefix: "cha", secondConfirm: true })).toEqual({ ok: true, reason: "queued", domain: "cha.qqai.app" });
    expect(JSON.parse(seen.at(-1)!.body)).toEqual({ prefix: "cha" });
    expect(s.db.query("SELECT action, target FROM audit_log WHERE action = 'shop.site_address_requested'").all()).toEqual([{ action: "shop.site_address_requested", target: "cha.qqai.app" }]);
    expect((await s.call("adminSiteAddressChange", { apiKey: "not-a-key", prefix: "cha", secondConfirm: true })).ok).toBe(false);
  });

  test("用自己的域名: start with a second yes, look again, give it up; each start / cancel logged", async () => {
    expect((await s.call("adminSiteAddress", { apiKey: OWNER_KEY })).own).toEqual({ domain: "", state: "", note: "", cname: "edge.qqai.app" });
    expect((await s.call("adminSiteAddressOwn", { apiKey: OWNER_KEY, hostname: "shop.owner.com" })).reason).toStartWith("second_confirm_required");
    expect(await s.call("adminSiteAddressOwn", { apiKey: OWNER_KEY, hostname: " Shop.Owner.com ", secondConfirm: true })).toEqual({ ok: true, reason: "waiting", domain: "shop.owner.com" });
    expect(JSON.parse(seen.at(-1)!.body)).toEqual({ own: "shop.owner.com" });
    expect((await s.call("adminSiteAddressOwn", { apiKey: OWNER_KEY, check: true })).reason).toBe("checked");
    expect(JSON.parse(seen.at(-1)!.body)).toEqual({ checkOwn: true });
    expect((await s.call("adminSiteAddressOwn", { apiKey: OWNER_KEY, cancel: true })).reason).toBe("cancelled");
    expect(s.db.query("SELECT action FROM audit_log WHERE action LIKE 'shop.own_domain%' ORDER BY id").all().map((r) => (r as { action: string }).action)).toEqual(["shop.own_domain_requested", "shop.own_domain_cancel_requested"]);
  });

  test("aiqq.io itself has no such thing", async () => {
    const main = await startServer();
    try {
      expect((await main.call("adminSiteAddress", { apiKey: OWNER_KEY })).reason).toStartWith("not_hosted");
    } finally {
      await main.stop();
    }
  }, 60_000);
});
