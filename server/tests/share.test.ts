// 商品分享 (2026-10-28, docs/refactor/phase5-share.md): switch off = invisible; who a share link
// carries (agent site → that agent, never a promoter; main site showing an agent → that agent;
// a logged-in promoter on the main site → their click-token link; anyone else → nothing);
// link-preview cards for crawlers (escaped, agent name and price on an agent's domain, English);
// people are redirected into the shop; maintenance keeps cards and closes pages; unknown products.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { escHtml, isCrawler, matchShareRoute, originOf, renderCardHtml } from "../src/modules/share";
import { ROUTE_CATEGORIES } from "../src/core/site_gate";
import { totpCode } from "../src/totp";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
const sha = (x: string) => createHash("sha256").update(x).digest("hex");
const setSetting = (k: string, v: string) => s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
const TG = "TelegramBot (like TwitterBot)";
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.40";
const AGENT_HOST = "shop-share.com";

type Jar = { cookie: string; ip: string; host?: string };
async function callC(jar: Jar, action: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", "x-real-ip": jar.ip, ...(jar.host ? { host: jar.host } : {}), ...(jar.cookie ? { cookie: `sa_session=${jar.cookie}` } : {}) }, body: JSON.stringify({ action, args }) });
  const set = res.headers.get("set-cookie") || "";
  const m = /sa_session=([^;]*);/.exec(set);
  if (m) jar.cookie = /Max-Age=0/.test(set) ? "" : m[1]!;
  const body: any = await res.json();
  if (!res.ok) throw new Error(`${action}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body.data;
}
const page = (path: string, ua: string, host = "aiqq.io") => fetch(`${s.url}${path}`, { headers: { "user-agent": ua, host }, redirect: "manual" });
const og = (html: string, prop: string) => new RegExp(`<meta (?:property|name)="${prop}" content="([^"]*)">`).exec(html)?.[1] ?? null;

let specId = 0, brandName = "", specName = "", price = 0;
let agentId = 0, childId = 0;
let promoter = { code: "", email: "", jar: { cookie: "", ip: "10.60.0.1" } as Jar };

beforeAll(async () => {
  s = await startServer();
  const row = s.db.query("SELECT s.id, s.name, s.price_yuan p, b.name bn FROM specs s JOIN brands b ON b.id = s.brand_id WHERE s.is_sellable = 1 AND s.id = 1").get() as any;
  specId = row.id; specName = row.name; brandName = row.bn; price = row.p;
  const t = Date.now();
  agentId = Number(s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, custom_domain, link_enabled, brand_store_name) VALUES ('分享合作伙伴', '', '761', 'approved', ?, ?, 1, '合作伙伴小店')").run(t, AGENT_HOST).lastInsertRowid);
  childId = Number(s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, link_enabled) VALUES ('分享二级', '', '762', 'approved', ?, 1)").run(t).lastInsertRowid);
  s.db.query("INSERT INTO agent_children (parent_agent_id, child_agent_id, share_percent, last_share_change_at, created_at) VALUES (?, ?, '5', 0, ?)").run(agentId, childId, t);
  s.db.query("INSERT INTO agent_spec_prices (agent_id, spec_id, custom_price_yuan, updated_at) VALUES (?, ?, ?, ?)").run(agentId, specId, price + 7, t);
}, 60_000);
afterAll(async () => { await s?.stop(); });

async function promoterLogin(): Promise<void> {
  setSetting("referral_enabled", "1");
  const email = uniqueEmail();
  const made = await s.call("adminCreatePromoter", { apiKey: OWNER_KEY, email, name: "分享推广员" });
  expect(made.ok).toBe(true);
  const jar: Jar = { cookie: "", ip: "10.60.0.1" };
  expect((await callC(jar, "referralSendSignupCode", { email, deviceCode: "dev-share-1" })).ok).toBe(true);
  s.db.query("UPDATE promoter_signup_codes SET code_hash = ? WHERE id = (SELECT MAX(id) FROM promoter_signup_codes WHERE email_norm = ?)").run(sha(`${email.toLowerCase()}|123456`), email.toLowerCase());
  const signed = await callC(jar, "referralSignup", { email, code: "123456", password: "promoter-pass-123", deviceCode: "dev-share-1", consent: { adult: true, agreed: true, versions: {} } });
  expect(signed.ok).toBe(true);
  const login = await callC(jar, "authLogin", { identity: "promoter", login: email, password: "promoter-pass-123" });
  const secret = new URL(login.setupTotp.otpauthUrl).searchParams.get("secret")!;
  expect((await callC(jar, "authConfirmTotp", { code: totpCode(secret) })).ok).toBe(true);
  promoter = { code: made.code, email, jar };
}

describe("small parts (no server)", () => {
  test("crawlers are recognised; in-app browsers and unknown partners are people", () => {
    for (const ua of [TG, "Discordbot/2.0", "Twitterbot/1.0", "WhatsApp/2.23.20 A", "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)", "Slackbot-LinkExpanding 1.0", "facebookexternalhit/1.1;line-poker/1.0"]) expect(isCrawler(ua)).toBe(true);
    for (const ua of [PHONE, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0", "Mozilla/5.0 Line/13.1.0", "", null]) expect(isCrawler(ua)).toBe(false);
  });
  test("routes, origins, escaping", () => {
    expect(matchShareRoute("/p/12")).toEqual({ code: "", specId: 12 });
    expect(matchShareRoute("/r/abcde/p/12/")).toEqual({ code: "ABCDE", specId: 12 });
    expect(matchShareRoute("/r/888/p/3")).toEqual({ code: "888", specId: 3 });
    for (const p of ["/p/", "/p/abc", "/r/toolong1/p/1", "/x/p/1", "/p/1/extra"]) expect(matchShareRoute(p)).toBeNull();
    expect(originOf("aiqq.io")).toBe("https://aiqq.io");
    expect(originOf("localhost:3420")).toBe("http://localhost:3420");
    expect(escHtml(`<a href="x">'&`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
    const html = renderCardHtml({ title: `</title><script>alert(1)</script>`, description: `" onload="x`, siteName: "S", url: "https://aiqq.io/p/1", image: "https://aiqq.io/a.png", target: `/#/p/1</script><script>alert(2)//`, lang: "zh" });
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;/title&gt;&lt;script&gt;");
    expect(html).toContain(`content="&quot; onload=&quot;x"`);
    expect(html).toContain("\\u003c/script\\u003e");
    expect(ROUTE_CATEGORIES.share_card).toBe("always_open");
    expect(ROUTE_CATEGORIES.share_redirect).toBe("page");
  });
});

describe("switch off = invisible", () => {
  test("default off: shareLink refuses, no card for crawlers, people go to the home page, the settings exist", async () => {
    expect((s.db.query("SELECT value FROM settings WHERE key = 'share_enabled'").get() as any).value).toBe("0");
    expect((s.db.query("SELECT value FROM settings WHERE key = 'share_poster_footer'").get() as any).value).toBe("正品保障 · 自动发货");
    const r = await s.call("shareLink", { specId });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("not_enabled");
    const sf = await s.call("getStorefront", {});
    expect(sf.settings.share_enabled).toBe("0");
    const bot = await page(`/p/${specId}`, TG);
    expect(bot.status).toBe(302);
    expect(bot.headers.get("location")).toBe("/");
    expect(await bot.text()).not.toContain("og:title");
    const person = await page(`/r/ABCDE/p/${specId}`, PHONE);
    expect(person.status).toBe(302);
    expect(person.headers.get("location")).toBe("/r/ABCDE");
    // other paths are untouched (the app shell, as before)
    expect((await page("/p/abc", PHONE)).status).toBe(200);
  });
  test("only the owner turns it on; 0 / 1 only; the poster line has a length limit", async () => {
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "share_enabled", value: "2" })).ok).toBe(false);
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "share_poster_footer", value: "" })).ok).toBe(false);
    expect((await s.call("adminUpdateSetting", { apiKey: "nope", key: "share_enabled", value: "1" })).ok).toBe(false);
    const st = await s.call("adminShareSettings", { apiKey: OWNER_KEY });
    expect(st).toMatchObject({ ok: true, enabled: false, footer: "正品保障 · 自动发货" });
    expect((await s.call("adminShareSettings", { apiKey: "nope" })).ok).toBe(false);
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "share_enabled", value: "1" })).ok).toBe(true);
    expect((await s.call("adminShareSettings", { apiKey: OWNER_KEY })).enabled).toBe(true);
  });
});

describe("who the link carries", () => {
  test("nobody logged in on the main site: the plain link; English adds ?l=en", async () => {
    setSetting("share_enabled", "1");
    const r = await callC({ cookie: "", ip: "10.61.0.1", host: "aiqq.io" }, "shareLink", { specId });
    expect(r.ok).toBe(true);
    expect(r.path).toBe(`/p/${specId}`);
    expect(r.url).toBe(`https://aiqq.io/p/${specId}`);
    expect(r.withPromoter).toBe(false);
    expect(r.card.priceYuan).toBe(price);
    expect(r.card.siteName).toBe("AI基地");
    expect(r.text).toContain(`¥${price} 起`);
    expect(r.footer).toBe("正品保障 · 自动发货");
    const en = await callC({ cookie: "", ip: "10.61.0.1", host: "aiqq.io" }, "shareLink", { specId, lang: "en" });
    expect(en.path).toBe(`/p/${specId}?l=en`);
    expect(en.card.priceLabel).toBe(`From ¥${price}`);
    expect(en.footer).toBe("Genuine products · Automatic delivery");
    expect((await s.call("shareLink", { specId: 999999 })).reason).toStartWith("not_found");
  });

  test("a logged-in promoter on the main site gets the click-token link; the click attributes the order", async () => {
    await promoterLogin();
    const jar = { ...promoter.jar, host: "aiqq.io" };
    const r = await callC(jar, "shareLink", { specId });
    expect(r.ok).toBe(true);
    expect(r.withPromoter).toBe(true);
    expect(r.path).toBe(`/r/${promoter.code}/p/${specId}`);
    // a person opening it is sent to the app on /r/<code> (the app records the click there) with the product open
    const person = await page(r.path, PHONE);
    expect(person.status).toBe(302);
    expect(person.headers.get("location")).toBe(`/r/${promoter.code}#/p/${specId}`);
    // what the app does on /r/<code>: one click → token → the order carries it
    const clicksBefore = (s.db.query("SELECT clicks FROM promoters WHERE code = ?").get(promoter.code) as any).clicks;
    const click = await callC({ cookie: "", ip: "10.62.0.9", host: "aiqq.io" }, "recordPromoterClick", { code: promoter.code, deviceCode: "dev-visitor-1" });
    expect(click.ok).toBe(true);
    expect((s.db.query("SELECT clicks FROM promoters WHERE code = ?").get(promoter.code) as any).clicks).toBe(clicksBefore + 1);
    s.db.exec("UPDATE specs SET inventory_mode = 'unlimited' WHERE id = 1");
    const email = uniqueEmail();
    const order = await callC({ cookie: "", ip: "10.62.0.9", host: "aiqq.io" }, "createOrder", { specId, fulfillmentOptionId: 1, paymentOptionId: 3, email, emailConfirm: email, lookupPassword: "lookup-1234", paymentProof: `SH-${Math.random()}`, deviceCode: "dev-visitor-1", promoterToken: click.token });
    expect(order.ok).toBe(true);
    const a = s.db.query("SELECT a.status, p.code FROM referral_attributions a JOIN promoters p ON p.id = a.promoter_id WHERE a.ref_kind = 'order' AND a.ref_id = ?").get(order.order.id) as any;
    expect(a).toMatchObject({ status: "attributed", code: promoter.code });
    // a crawler never records a click
    const bot = await page(r.path, TG);
    expect(bot.status).toBe(200);
    expect((s.db.query("SELECT clicks FROM promoters WHERE code = ?").get(promoter.code) as any).clicks).toBe(clicksBefore + 1);
  });

  test("the main site showing a partner's storefront: the partner's link, never the promoter's", async () => {
    const r = await callC({ ...promoter.jar, host: "aiqq.io" }, "shareLink", { specId, agentRef: "761" });
    expect(r.path).toBe(`/r/761/p/${specId}`);
    expect(r.withPromoter).toBe(false);
    expect(r.card.priceYuan).toBe(price + 7);
    expect(r.card.siteName).toBe("合作伙伴小店");
    // an agent whose link is switched off does not count: back to the promoter's link
    s.db.query("UPDATE agents SET link_enabled = 0 WHERE id = ?").run(childId);
    expect((await callC({ ...promoter.jar, host: "aiqq.io" }, "shareLink", { specId, agentRef: "762" })).path).toBe(`/r/${promoter.code}/p/${specId}`);
    s.db.query("UPDATE agents SET link_enabled = 1 WHERE id = ?").run(childId);
    const person = await page(`/r/761/p/${specId}`, PHONE);
    expect(person.headers.get("location")).toBe(`/r/761#/p/${specId}`);
  });

  test("a partner's domain: always that partner (its child by code), never a promoter code", async () => {
    const onAgent = { ...promoter.jar, host: AGENT_HOST };
    const r = await callC(onAgent, "shareLink", { specId });
    expect(r.ok).toBe(true);
    expect(r.path).toBe(`/p/${specId}`);
    expect(r.url).toBe(`https://${AGENT_HOST}/p/${specId}`);
    expect(r.withPromoter).toBe(false);
    expect(r.card.priceYuan).toBe(price + 7);
    expect(r.card.siteName).toBe("合作伙伴小店");
    // the browser claiming another agent changes nothing; its own second-level agent keeps its /r/ link
    expect((await callC(onAgent, "shareLink", { specId, agentRef: "999" })).path).toBe(`/p/${specId}`);
    expect((await callC(onAgent, "shareLink", { specId, agentRef: "762" })).path).toBe(`/r/762/p/${specId}`);
    // a promoter's link opened on an agent's domain loses the code
    const person = await page(`/r/${promoter.code}/p/${specId}`, PHONE, AGENT_HOST);
    expect(person.status).toBe(302);
    expect(person.headers.get("location")).toBe(`/#/p/${specId}`);
    expect((await page(`/p/${specId}`, PHONE, AGENT_HOST)).headers.get("location")).toBe(`/#/p/${specId}`);
  });

  test("not a promoter (frozen, or the switch off): no code", async () => {
    s.db.query("UPDATE promoters SET status = 'frozen' WHERE code = ?").run(promoter.code);
    expect((await callC({ ...promoter.jar, host: "aiqq.io" }, "shareLink", { specId })).path).toBe(`/p/${specId}`);
    s.db.query("UPDATE promoters SET status = 'active' WHERE code = ?").run(promoter.code);
    setSetting("referral_enabled", "0");
    expect((await callC({ ...promoter.jar, host: "aiqq.io" }, "shareLink", { specId })).withPromoter).toBe(false);
    setSetting("referral_enabled", "1");
    expect((await callC({ ...promoter.jar, host: "aiqq.io" }, "shareLink", { specId })).withPromoter).toBe(true);
  });
});

describe("link-preview cards", () => {
  test("main site: title, lowest price, site name, absolute image and url; the card sends a person on", async () => {
    setSetting("share_enabled", "1");
    const res = await page(`/p/${specId}`, TG);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(og(html, "og:title")).toBe(escHtml(specName.startsWith(brandName) ? specName : `${brandName} ${specName}`));
    expect(og(html, "og:description")).toBe(escHtml(`¥${price} 起 · AI基地 · 正品保障 · 自动发货`));
    expect(og(html, "og:site_name")).toBe("AI基地");
    expect(og(html, "og:url")).toBe(`https://aiqq.io/p/${specId}`);
    expect(og(html, "og:image")).toStartWith("https://");
    expect(og(html, "twitter:card")).toBe("summary");
    expect(html).toContain(`location.replace("/#/p/${specId}")`);
    expect(html).not.toMatch(/库存|inventory|stock/i);
  });

  test("a partner's domain: the partner's store name and price, its own logo, never AI基地", async () => {
    s.db.query("UPDATE agents SET brand_logo_key = '/agent-logos/share-test.png' WHERE id = ?").run(agentId);
    s.db.query("UPDATE brands SET logo_url = '' WHERE id = (SELECT brand_id FROM specs WHERE id = ?)").run(specId);
    const html = await (await page(`/p/${specId}`, "Discordbot/2.0", AGENT_HOST)).text();
    expect(og(html, "og:site_name")).toBe("合作伙伴小店");
    expect(og(html, "og:description")).toContain(`¥${price + 7} 起`);
    expect(og(html, "og:image")).toBe(`https://${AGENT_HOST}/agent-logos/share-test.png`);
    expect(og(html, "og:url")).toBe(`https://${AGENT_HOST}/p/${specId}`);
    expect(html).not.toContain("AI基地");
  });

  test("English (?l=en) uses the product's English name; names are escaped", async () => {
    s.db.query("INSERT INTO content_translations (kind, ref_id, field, source_hash, text_en, manual, updated_at) VALUES ('spec', ?, 'name', 'manual', 'Gift <Card> \"X\"', 1, ?) ON CONFLICT(kind, ref_id, field) DO UPDATE SET text_en = excluded.text_en").run(specId, Date.now());
    const html = await (await page(`/p/${specId}?l=en`, TG)).text();
    expect(html).toContain(`<html lang="en">`);
    expect(og(html, "og:title")).toContain("Gift &lt;Card&gt; &quot;X&quot;");
    expect(og(html, "og:description")).toStartWith(`From ¥${price} · `);
    expect(og(html, "og:url")).toBe(`https://aiqq.io/p/${specId}?l=en`);
    const brandId = (s.db.query("SELECT brand_id FROM specs WHERE id = ?").get(specId) as any).brand_id;
    const oldName = (s.db.query("SELECT name FROM brands WHERE id = ?").get(brandId) as any).name;
    s.db.query("UPDATE brands SET name = ? WHERE id = ?").run(`<script>alert("x")</script>&'`, brandId);
    const evil = await (await page(`/p/${specId}`, TG)).text();
    expect(evil).not.toContain(`<script>alert("x")`);
    expect(evil).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;");
    s.db.query("UPDATE brands SET name = ? WHERE id = ?").run(oldName, brandId);
  });

  test("unknown or unsold product: a plain site card for crawlers, the home page for people (no error)", async () => {
    const bot = await page("/p/999999", TG);
    expect(bot.status).toBe(200);
    const html = await bot.text();
    expect(og(html, "og:url")).toBe("https://aiqq.io/");
    expect(og(html, "og:title")).toBe("AI基地");
    expect((await page("/p/999999", PHONE)).headers.get("location")).toBe("/");
    s.db.query("UPDATE specs SET is_sellable = 0 WHERE id = ?").run(specId);
    expect((await page(`/p/${specId}`, PHONE)).headers.get("location")).toBe("/");
    expect((await page(`/r/761/p/${specId}`, PHONE)).headers.get("location")).toBe("/r/761");
    expect(og(await (await page(`/p/${specId}`, TG)).text(), "og:url")).toBe("https://aiqq.io/");
    s.db.query("UPDATE specs SET is_sellable = 1 WHERE id = ?").run(specId);
  });

  test("maintenance: crawlers still get the card, people get the upgrade page", async () => {
    const flag = join(s.dir, "MAINTENANCE");
    writeFileSync(flag, "");
    try {
      await Bun.sleep(3200); // the flag is re-read every 3 s
      const bot = await page(`/p/${specId}`, TG);
      expect(bot.status).toBe(200);
      expect(og(await bot.text(), "og:title")).not.toBeNull();
      const person = await page(`/p/${specId}`, PHONE);
      expect(person.status).toBe(503);
      expect(await person.text()).toContain("系统升级中");
    } finally {
      rmSync(flag, { force: true });
      await Bun.sleep(3200);
    }
    expect((await page(`/p/${specId}`, PHONE)).status).toBe(302);
  }, 30_000);
});
