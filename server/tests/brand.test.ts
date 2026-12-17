// 去品牌化 (B 端清单第 1 步, 2026-10-31): the shop's name, address and company come from 店铺资料 and
// PAY_RETURN_BASE. With nothing set (aiqq.io today) everything is as before; a hosted shop with its own
// address and name gets them in links, host checks, the page title, emails and owner alerts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { join } from "node:path";
import type { Ctx } from "../src/space-sdk";
import { isMainHost, rebrand, rebrandAll, siteBase, siteHost, siteName } from "../src/core/brand";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const PAGE = "<!doctype html><html><head><title>AI基地</title></head><body>app</body></html>";
const COMPANY = { company_legal_name: "小店科技有限公司", company_address: "香港中环 1 号", support_email: "help@shop.example", privacy_email: "privacy@shop.example", support_hours: "北京时间 10:00-22:00", copyright_year: "2026" };

describe("the helpers", () => {
  const ctxWith = (name: string | null): Ctx => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    if (name != null) db.query("INSERT INTO settings (key, value) VALUES ('site_name', ?)").run(name);
    const d = drizzle(db);
    return { db: (() => d) as Ctx["db"], invalidateQueries() {} };
  };

  test("the address: PAY_RETURN_BASE, else https://aiqq.io; subdomains count as the main site", () => {
    const before = process.env.PAY_RETURN_BASE;
    try {
      delete process.env.PAY_RETURN_BASE;
      expect([siteBase(), siteHost(), isMainHost("aiqq.io"), isMainHost("www.aiqq.io"), isMainHost("shop-a.com")]).toEqual(["https://aiqq.io", "aiqq.io", true, true, false]);
      process.env.PAY_RETURN_BASE = "https://www.Shop.example/";
      expect([siteBase(), siteHost(), isMainHost("shop.example:443"), isMainHost("edge.shop.example"), isMainHost("aiqq.io")]).toEqual(["https://www.Shop.example", "shop.example", true, true, false]);
    } finally {
      if (before === undefined) delete process.env.PAY_RETURN_BASE; else process.env.PAY_RETURN_BASE = before;
    }
  });

  test("the name: 店铺资料 › 站名, else AI基地; owner texts follow it", () => {
    expect(siteName(ctxWith(null))).toBe("AI基地");
    expect(rebrand(ctxWith(null), "【AI基地】高风险订单")).toBe("【AI基地】高风险订单");
    const shop = ctxWith("小店");
    expect(siteName(shop)).toBe("小店");
    expect(rebrand(shop, "【AI基地】高风险订单，AI基地日报")).toBe("【小店】高风险订单，小店日报");
    expect(rebrandAll(ctxWith('引号"小店'), { subject: "AI基地日报", todo: ["AI基地"] })).toEqual({ subject: '引号"小店日报', todo: ['引号"小店'] });
    // a name that contains the old one is left alone (a text may pass two senders)
    expect(rebrand(ctxWith("AI基地二号"), "【AI基地】x")).toBe("【AI基地】x");
  });
});

describe("aiqq.io as it is (nothing set)", () => {
  let s: TestServer;
  beforeAll(async () => { s = await startServer(); }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("the page, the company card and the partners' links are unchanged", async () => {
    await Bun.write(join(s.dir, "index.html"), PAGE);
    expect(await (await fetch(`${s.url}/`)).text()).toBe(PAGE); // served as it is
    expect((await fetch(`${s.url}/manifest.webmanifest`)).headers.get("content-type")).not.toContain("manifest"); // 添加到桌面 is for hosted shops only
    const ov = await s.call("adminLegalOverview", { apiKey: OWNER_KEY });
    expect([ov.company.site_name, ov.company.tech_provider_name, ov.company.site_logo_url]).toEqual(["AI基地", "", ""]);
    s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, custom_domain, link_enabled) VALUES ('无域名合作伙伴', '', '871', 'approved', ?, '', 1)").run(Date.now());
    const agents = (await s.call("adminListAgents", { apiKey: OWNER_KEY })).agents as { refCode: string; link: string }[];
    expect(agents.find((a) => a.refCode === "871")?.link).toBe("https://aiqq.io/#/r/871");
    s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, custom_domain, link_enabled) VALUES ('占主站', '', '872', 'approved', ?, '', 1)").run(Date.now());
    const id = (s.db.query("SELECT id FROM agents WHERE ref_code = '872'").get() as { id: number }).id;
    expect((await s.call("adminUpsertAgent", { apiKey: OWNER_KEY, id, name: "占主站", customDomain: "aiqq.io" })).reason).toStartWith("domain_reserved");
  }, 60_000);
});

describe("a hosted shop (its own address and name)", () => {
  let s: TestServer;
  beforeAll(async () => {
    s = await startServer({ PAY_RETURN_BASE: "https://shop.example" });
    s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('alert_email', 'owner@shop.example')");
  }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("店铺资料: owner saves name, logo and provider; bad logo addresses are refused; the storefront gets them", async () => {
    const bad = await s.raw("adminSaveCompanyInfo", { apiKey: OWNER_KEY, ...COMPANY, site_logo_url: "javascript:alert(1)" });
    expect(bad.ok).toBe(false);
    const r = await s.call("adminSaveCompanyInfo", { apiKey: OWNER_KEY, ...COMPANY, site_name: "小店", site_logo_url: "https://cdn.shop.example/logo.png", tech_provider_name: "STARRY AI AGENT LLC" });
    expect(r.ok).toBe(true);
    const st = (await s.call("getStorefront", {})).settings;
    expect([st.site_name, st.site_logo_url, st.tech_provider_name, st.company_legal_name]).toEqual(["小店", "https://cdn.shop.example/logo.png", "STARRY AI AGENT LLC", "小店科技有限公司"]);
    // a page that does not send the shop fields leaves them alone
    expect((await s.call("adminSaveCompanyInfo", { apiKey: OWNER_KEY, ...COMPANY, support_hours: "北京时间 09:00-21:00" })).ok).toBe(true);
    expect((await s.call("adminLegalOverview", { apiKey: OWNER_KEY })).company.site_name).toBe("小店");
  }, 60_000);

  test("the page carries the name (escaped) for the app; the /pay/ page keeps its own title", async () => {
    await Bun.write(join(s.dir, "index.html"), PAGE);
    s.db.exec("UPDATE settings SET value = '小店<b>' WHERE key = 'site_name'");
    const html = await (await fetch(`${s.url}/`)).text();
    expect(html).toContain("<title>小店&lt;b&gt;</title>");
    expect(html).toContain('<meta name="site-name" content="小店&lt;b&gt;" />');
    s.db.exec("UPDATE settings SET value = '小店' WHERE key = 'site_name'");
    // Q站 官网 is aiqq.io's own home: a hosted shop never gets it, even with the retail switch set in its database
    s.db.exec("INSERT INTO settings (key, value) VALUES ('retail_closed', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
    expect(await (await fetch(`${s.url}/`)).text()).not.toContain("qzhan-home");
    s.db.exec("UPDATE settings SET value = '0' WHERE key = 'retail_closed'");
  });

  test("店铺模板: the single page is chosen in the admin and announced in the page; other values are refused", async () => {
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "shop_template", value: "superniu" })).ok).toBe(false);
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "shop_template", value: "lite-orange" })).ok).toBe(true);
    await Bun.write(join(s.dir, "index.html"), PAGE);
    expect(await (await fetch(`${s.url}/`)).text()).toContain('<meta name="shop-template" content="lite-orange" />');
    expect((await s.call("getStorefront", {})).settings.shop_template).toBe("lite-orange");
    // 橱窗版 / 价目单版 (2026-12-03): announced the same way
    for (const v of ["show-black", "menu-paper"]) {
      expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "shop_template", value: v })).ok).toBe(true);
      expect(await (await fetch(`${s.url}/`)).text()).toContain(`<meta name="shop-template" content="${v}" />`);
    }
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "shop_template", value: "" })).ok).toBe(true);
    expect(await (await fetch(`${s.url}/`)).text()).not.toContain("shop-template");
  });

  test("links and host checks use the shop's address, not aiqq.io", async () => {
    s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, custom_domain, link_enabled) VALUES ('店里的合作伙伴', '', '881', 'approved', ?, '', 1)").run(Date.now());
    const agents = (await s.call("adminListAgents", { apiKey: OWNER_KEY })).agents as { id: number; refCode: string; link: string }[];
    const a = agents.find((x) => x.refCode === "881")!;
    expect(a.link).toBe("https://shop.example/#/r/881");
    expect((await s.call("adminUpsertAgent", { apiKey: OWNER_KEY, id: a.id, name: "店里的合作伙伴", customDomain: "www.shop.example" })).reason).toStartWith("domain_reserved");
    // aiqq.io is just another domain here
    expect((await s.call("adminUpsertAgent", { apiKey: OWNER_KEY, id: a.id, name: "店里的合作伙伴", customDomain: "aiqq.io" })).ok).toBe(true);
  }, 60_000);

  test("owner alerts and emails go out under the shop's name", async () => {
    const r = await s.call("adminSendAlert", { apiKey: OWNER_KEY, kind: "brand_test", subject: "【AI基地】测试提醒", text: "AI基地 的测试" });
    expect(r.ok).toBe(true);
    const log = s.db.query("SELECT subject FROM email_logs WHERE recipient = 'owner@shop.example' ORDER BY id DESC").get() as { subject: string } | null;
    expect(log?.subject).toBe("【小店】测试提醒");
    const todo = s.db.query("SELECT COUNT(*) n FROM email_logs WHERE subject LIKE '%AI基地%'").get() as { n: number };
    expect(todo.n).toBe(0);
  }, 60_000);
});
