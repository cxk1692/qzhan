// 单店版 (open-source, 2026-12-16): SA_SELF_HOSTED=1 on top of SA_HOSTED_SHOP=1 is a shop on the owner's own server. It has no
// 总控台: no plan to buy or renew, every feature is on, nothing to sync, and supplier calls go straight out (only the server's own
// and private addresses are refused). The first start still empties the demo data like any new shop.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";
import { selfHostedUpstreamProblem, SELF_UPSTREAM_REFUSED } from "../src/core/upstream_hosts";
import { currentPlan, mailDailyCap, mailPromo, PLAN_FEATURES, SELF_HOSTED_OFF, SELF_HOSTED_WORDS, syncPlanState } from "../src/core/plan";
import { payIpCheckOn } from "../src/core/pay_ip";
import { settingValue } from "../src/core/settings_registry";
import { gptPlatformListed } from "../src/modules/gpt_auto";
import { usdtDisclaimerAccepted } from "../src/modules/usdt";
import { LEGAL_TEMPLATES, SELF_HOSTED_LEGAL_TEMPLATES } from "../src/legal_templates";
import { chainDownKey, chainHealth } from "../src/chain/health";
import { CHAIN_KEYS } from "../src/chain/constants";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { QZHAN_PROJECT_URL } from "../src/core/brand";
import { renderMailHtml, renderMailText } from "../src/email_layout";
import type { Ctx } from "../src/space-sdk";

// an address with a login in it, built here: written out, the secret scanners (CI) take it for a leaked password
const withLogin = (user: string, pass: string) => { const u = new URL("https://shop.example.com/"); u.username = user; u.password = pass; return u.toString(); };
const SELF = { SA_HOSTED_SHOP: "1", SA_SELF_HOSTED: "1", SA_SHOP_ID: "self", PAY_RETURN_BASE: "https://shop.example" };
const count = (s: TestServer, t: string) => (s.db.query(`SELECT COUNT(*) n FROM "${t}"`).get() as { n: number }).n;

describe("a self-hosted shop", () => {
  let s: TestServer;
  beforeAll(async () => { s = await startServer(SELF); }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("its first start empties the demo data, like a new hosted shop", () => {
    for (const t of ["usdt_addresses", "contact_methods", "specs", "card_platforms"]) expect([t, count(s, t)]).toEqual([t, 0]);
    expect(s.db.query("SELECT 1 FROM job_state WHERE key = 'hosted_shop_initialized_at'").get()).toBeTruthy();
  });

  test("the plan says 单店版: every feature on but the ones only Q站's 总控台 can run, no expiry, nothing to renew, upgrade or top up", async () => {
    const r = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
    expect(r.ok).toBe(true);
    expect([r.hosted, r.selfHosted, r.planName, r.stage]).toEqual([true, true, "云兜 AI 订阅站", "active"]);
    expect([r.renewUrl, r.upgradeUrl, r.fee.topupUrl, r.expiresAt]).toEqual(["", "", "", 0]);
    expect(r.features.length).toBe(Object.keys(PLAN_FEATURES).length);
    expect(r.features.filter((f: { allowed: boolean }) => !f.allowed).map((f: { key: string }) => f.key).sort()).toEqual([...SELF_HOSTED_OFF].sort());
    // what only Q站's own site ran is not in this repo at all
    for (const a of ["adminPeerFeed", "adminFeeBook", "adminHelperAsk", "adminPriceBoard", "adminAgentProgram"]) await expect(s.call(a, { apiKey: OWNER_KEY })).rejects.toThrow(`unknown_action: ${a}`);
    // no 禁售清单 agreement to accept
    expect([r.aupAccepted, r.aupVersion, r.aupText]).toEqual([true, "", ""]);
  });

  test("the page carries the 单店版 mark next to the hosted one (the footers say 「由 Q站 搭建」 from it)", async () => {
    await Bun.write(join(s.dir, "index.html"), "<!doctype html><html><head><title>x</title></head><body>app</body></html>");
    const html = await (await fetch(`${s.url}/`)).text();
    expect(html).toContain('<meta name="hosted-shop" content="1" />');
    expect(html).toContain('<meta name="self-hosted" content="1" />');
  });

  test("a chain the USDT scan can't read for 30 minutes is mailed to the owner, not sent to a 总控台", async () => {
    const copy = join(process.env.TMPDIR || "/tmp", `qzhan-self-${Date.now()}.db`);
    s.db.exec(`VACUUM INTO '${copy}'`);
    const db = new Database(copy);
    const ctx = { db: (() => drizzle(db)) as Ctx["db"], invalidateQueries() {} } as Ctx;
    const saved = { h: process.env.SA_HOSTED_SHOP, s: process.env.SA_SELF_HOSTED };
    Object.assign(process.env, { SA_HOSTED_SHOP: "1", SA_SELF_HOSTED: "1" });
    try {
      const chain = CHAIN_KEYS[0]!;
      await chainHealth(ctx, [{ chain, ok: false, error: "rpc down" }]);
      db.query("UPDATE job_state SET value = ? WHERE key = ?").run(JSON.stringify({ since: Date.now() - 31 * 60_000, error: "rpc down", told: false }), chainDownKey(chain));
      await chainHealth(ctx, [{ chain, ok: false, error: "rpc down" }]);
      expect(JSON.parse((db.query("SELECT value FROM job_state WHERE key = ?").get(chainDownKey(chain)) as { value: string }).value).told).toBe(true);
    } finally {
      if (saved.h === undefined) delete process.env.SA_HOSTED_SHOP; else process.env.SA_HOSTED_SHOP = saved.h;
      if (saved.s === undefined) delete process.env.SA_SELF_HOSTED; else process.env.SA_SELF_HOSTED = saved.s;
      db.close();
    }
  });

  const sellable = (id: number) => (s.db.query("SELECT is_sellable v FROM specs WHERE id = ?").get(id) as { v: number }).v;
  const addSpec = (name: string) => Number(s.db.query("INSERT INTO specs (brand_id, name, description, price_yuan, inventory_mode, inventory_qty, is_sellable, sort_order) VALUES (0, ?, '', 10, 'unlimited', 0, 1, 1)").run(name).lastInsertRowid);
  const setting = (key: string, value: string) => s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key, value });
  const anyChange = () => setting("contact_intro", `x${Date.now()}`);
  const status = () => s.call("adminPlanStatus", { apiKey: OWNER_KEY });

  test("no 禁售清单 to accept first: the owner changes things straight away", async () => {
    expect((await anyChange()).ok).toBe(true);
    expect(s.db.query("SELECT 1 FROM job_state WHERE key = 'aup_accepted'").get()).toBeNull();
  });

  test("the 禁售词 are the owner's own: the default list until they save theirs, then exactly theirs; empty = no check", async () => {
    expect((await status()).selfRules).toEqual({ words: SELF_HOSTED_WORDS, payIpCheck: true });
    const proxy = addSpec("Claude 反代 API");
    const vpn = addSpec("机场 节点 月付");
    await anyChange();
    expect([sellable(proxy), sellable(vpn)]).toEqual([0, 1]);
    expect((await status()).review).toEqual([{ specId: proxy, name: "Claude 反代 API", words: ["反代"] }]);
    // their own list: 机场 in, 反代 out (blank lines and spaces don't count)
    expect((await setting("shop_blocked_words", "机场\n 跑分 \n\n")).ok).toBe(true);
    let st = await status();
    expect(st.selfRules.words).toEqual(["机场", "跑分"]);
    expect(sellable(vpn)).toBe(0);
    // the 反代 product no longer hits the list, so it leaves the notice; it stays off until the owner lists it again, and then stays on
    expect(st.review.map((r: { specId: number }) => r.specId)).toEqual([vpn]);
    s.db.query("UPDATE specs SET is_sellable = 1 WHERE id = ?").run(proxy);
    await anyChange();
    expect(sellable(proxy)).toBe(1);
    // the 店铺简介 goes through the same list, and says where it is
    expect((await setting("shop_intro", "便宜机场")).reason).toContain("风控 › 禁售词");
    // all words removed: nothing is checked
    expect((await setting("shop_blocked_words", "")).ok).toBe(true);
    s.db.query("UPDATE specs SET is_sellable = 1 WHERE id = ?").run(vpn);
    await anyChange();
    expect(sellable(vpn)).toBe(1);
    st = await status();
    expect([st.selfRules.words, st.review]).toEqual([[], []]);
    expect((await setting("shop_intro", "便宜机场")).ok).toBe(true);
  });

  test("防代付 is the owner's switch: on until they turn it off", async () => {
    expect((await setting("pay_ip_check", "0")).ok).toBe(true);
    expect((await status()).selfRules.payIpCheck).toBe(false);
    expect((await setting("pay_ip_check", "2")).ok).toBe(false);
    expect((await setting("pay_ip_check", "1")).ok).toBe(true);
    expect((await status()).selfRules.payIpCheck).toBe(true);
  });

  test("BBpay is not offered at all (it stops on 2027-01-18): no 收款方式 card, its payment refused", async () => {
    const r = await s.call("adminPayCards", { apiKey: OWNER_KEY });
    const kinds = r.cards.map((c: { kind: string }) => c.kind);
    expect(kinds).not.toContain("bbpay");
    expect(kinds).toContain("usdt");
    expect(r.payIpCheck).toBe(true);
  });

  test("its 服务条款 / 隐私政策 templates say the shop runs the open-source software itself: no technical provider in between", async () => {
    for (const doc of ["terms", "privacy", "refund", "referral", "agent"]) {
      const d = await s.call("getLegalDocument", { doc });
      expect([doc, d.ok]).toEqual([doc, true]);
      for (const body of [d.bodyZh, d.bodyEn]) {
        expect(body).not.toContain("技术服务方");
        expect(body).not.toMatch(/provided by Q站|Q站 提供的建站系统|Q站 只提供技术服务/);
      }
    }
    const terms = await s.call("getLegalDocument", { doc: "terms" });
    expect(terms.bodyZh).toContain("本站用开源软件 Q站 自己搭建、自己运行");
    expect(terms.bodyEn).toContain("runs the open-source Q站 software on its own server");
    expect((await s.call("getLegalDocument", { doc: "privacy" })).bodyZh).toContain("Q站 的开发者收不到本站的数据");
  });

  test("a signed plan state is refused: there is no 总控台 to sign one", async () => {
    const r = await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: "x".repeat(40) });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("self_hosted");
    expect((await s.call("planStatePush", { signed: "x".repeat(40) })).ok).toBe(false);
  });
});

describe("self-hosted: the plan sync and supplier addresses", () => {
  const saved: Record<string, string | undefined> = {};
  beforeAll(() => { for (const k of ["SA_HOSTED_SHOP", "SA_SELF_HOSTED", "SA_UPSTREAM_ALLOW_LOCAL"]) saved[k] = process.env[k]; Object.assign(process.env, { SA_HOSTED_SHOP: "1", SA_SELF_HOSTED: "1" }); delete process.env.SA_UPSTREAM_ALLOW_LOCAL; });
  afterAll(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

  test("customer emails end with 「由 Q站 搭建」 and the project link, in both languages; nothing turns it off", () => {
    const ctx = { db: () => { throw new Error("no db needed"); }, invalidateQueries() {} } as unknown as Ctx;
    expect(mailPromo(ctx, "zh")).toEqual({ text: "由 Q站 搭建", url: QZHAN_PROJECT_URL });
    expect(mailPromo(ctx, "en")).toEqual({ text: "Built with Q站", url: QZHAN_PROJECT_URL });
    const content = { subject: "s", preheader: "p", title: "t" } as Parameters<typeof renderMailHtml>[0];
    const look = { brand: "小店", footer: "f", promo: mailPromo(ctx, "zh") };
    expect(renderMailHtml(content, look)).toContain(`<a href="${QZHAN_PROJECT_URL}"`);
    expect(renderMailText(content, look)).toContain(`由 Q站 搭建：${QZHAN_PROJECT_URL}`);
  });

  test("where the owner's rules are used: 防代付, 禁售词, no daily mail allowance, GPT 代充 platforms (switch still off), no USDT disclaimer", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const ctx = { db: (() => drizzle(db)) as Ctx["db"], invalidateQueries() {} } as Ctx;
    expect([payIpCheckOn(ctx), currentPlan(ctx).state?.blockedWords]).toEqual([true, SELF_HOSTED_WORDS]);
    db.query("INSERT INTO settings VALUES ('pay_ip_check', '0'), ('shop_blocked_words', '')").run();
    expect([payIpCheckOn(ctx), currentPlan(ctx).state?.blockedWords]).toEqual([false, []]);
    expect(mailDailyCap(ctx)).toBe(0);
    // every GPT 代充 platform we have code for can be connected; the master switch stays off until the owner turns it on
    expect(gptPlatformListed(ctx, "orbitcard")).toBe(true);
    expect(settingValue(ctx, "gpt_auto_enabled")).toBe("0");
    expect(usdtDisclaimerAccepted(ctx)).toBe(true);
    db.close();
  });

  test("every {{tech_provider}} line of the templates has its 单店版 words; nothing else changes", () => {
    for (const [doc, t] of Object.entries(LEGAL_TEMPLATES)) {
      const own = SELF_HOSTED_LEGAL_TEMPLATES[doc as keyof typeof LEGAL_TEMPLATES];
      for (const [hosted, self] of [[t.zh, own.zh], [t.en, own.en]] as const) {
        expect([doc, self.includes("{{tech_provider}}")]).toEqual([doc, false]);
        const a = hosted.split("\n"), b = self.split("\n");
        expect(b.length).toBe(a.length);
        // only the lines that named the provider differ
        a.forEach((line, i) => { if (!line.includes("{{tech_provider}}")) expect(b[i]).toBe(line); });
      }
    }
  });

  test("the jobs process has nothing to sync and never calls out", async () => {
    const ctx = { db: () => { throw new Error("no db needed"); }, invalidateQueries() {} } as unknown as Ctx;
    expect(await syncPlanState(ctx)).toEqual({ status: "noop", summary: "单店版没有总控台" });
  });

  test("any public http(s) supplier address is fine; the server itself and private networks never are", () => {
    for (const ok of ["https://shop.example.com/api", "http://supplier.example.org:8080/x", "https://8.8.8.8/api", "https://[2606:4700::1111]/"]) expect([ok, selfHostedUpstreamProblem(ok)]).toEqual([ok, ""]);
    for (const bad of [
      "ftp://shop.example.com/", "not a url", withLogin("user", "pw"), withLogin("user", ""), "https://intranet/", "http://localhost:3420/",
      "http://shop.local/", "http://db.internal/", "http://router.home.arpa/", "http://127.0.0.1/", "http://10.0.0.5/", "http://172.16.1.1/",
      "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data", "http://100.64.0.1/", "http://0.0.0.0/", "http://[::1]/", "http://[fd00::1]/", "http://[fe80::1]/",
    ]) expect([bad, selfHostedUpstreamProblem(bad)]).toEqual([bad, SELF_UPSTREAM_REFUSED]);
  });
});

test("every shop footer (商城, 单页版, 橱窗版 / 价目单版) says it through one component, so it can't be left out of one", () => {
  const web = join(import.meta.dir, "..", "..", "web", "src");
  for (const f of ["Legal.tsx", "LiteShop.tsx", "ShowcaseShop.tsx"]) expect([f, readFileSync(join(web, f), "utf8").includes("<BuiltWith")]).toEqual([f, true]);
  // the hosted shop's old line is written only there (the 店铺资料 hint names both)
  const loose = readdirSync(web).filter((f) => f.endsWith(".tsx") && f !== "BuiltWith.tsx" && readFileSync(join(web, f), "utf8").includes("Q站提供技术服务支持"));
  expect(loose).toEqual([]);
  expect(readFileSync(join(web, "BuiltWith.tsx"), "utf8")).toContain("由 Q站 搭建");
});

// 单店版 店主手册 (docs/owner-guide.md): the admin's 「店主手册」 opens it, not the hosted shops' page on the 官网
describe("the 单店版 owner guide", () => {
  const root = join(import.meta.dir, "../..");
  const guide = readFileSync(join(root, "docs/owner-guide.md"), "utf8");
  // 代充和收款踩过的坑 (docs/pitfalls.md): how to guard only, never how to get round anyone's checks
  const pitfalls = readFileSync(join(root, "docs/pitfalls.md"), "utf8");
  test("every 「A › B」 it names is a page a 单店版 owner can open", async () => {
    const { ADMIN_GROUPS, visiblePages } = await import("../../web/src/adminPages");
    const features = Object.keys(PLAN_FEATURES).filter((k) => !SELF_HOSTED_OFF.includes(k));
    const open = visiblePages({ hosted: true, plan: "flagship", has: (f) => features.includes(f) });
    const groups = ADMIN_GROUPS as readonly { title: string; pages: readonly { key: string; label: string; subLabel?: string }[] }[];
    const paths = [...(guide + pitfalls).matchAll(/「([^「」]+ › [^「」]+)」/g)].map((m) => m[1]!.split(" › "));
    expect(paths.length).toBeGreaterThan(20);
    const bad = paths.filter((p) => {
      const last = p[p.length - 1]!;
      return !groups.some((g) => p.includes(g.title) && g.pages.some((pg) => open.has(pg.key as never) && (pg.label === last || pg.subLabel === last)))
        || !["更多功能", ...groups.map((g) => g.title)].includes(p[0]!);
    });
    expect(bad.map((p) => p.join(" › "))).toEqual([]);
  });
  test("it leaves out what only a Q站-hosted shop has", () => {
    // the one place 推特 may appear: the maintainer's own contact for feedback (README 「反馈和交流」, 关于 page)
    const contact = "到推特找 Q站 的作者：[@starry2023](https://x.com/starry2023)";
    expect(guide.split(contact).length).toBe(2);
    // …and what doesn't come along from a hosted shop is said once, where its owner reads how to move
    const left = guide.split("\n").filter((l) => l.includes("不会跟过来："));
    expect(left.length).toBe(1);
    for (const w of ["Telegram 订单提醒", "Telegram 管店", "全网比价", "每日行情", "同行动态", "拿货", "BBpay"]) expect([w, left[0]!.includes(w)]).toEqual([w, true]);
    const rest = guide.split(contact).join("").split(left[0]!).join("");
    for (const w of ["问助手", "实名认证", "qqai.app", "BBpay", "推特", "按单付费", "Telegram 提醒", "全网比价", "拿货", "今日行情", "同行动态", "工作人员"]) expect(rest).not.toContain(w);
    expect(guide).not.toMatch(/(?<!手)续费/); // 手续费 is a payment's own fee
    expect(guide).toContain("## Stripe 开通说明");
    for (const w of ["问助手", "实名认证", "qqai.app", "BBpay", "推特", "工作人员"]) expect(pitfalls).not.toContain(w);
    // every pitfall says how it happened and how to guard against it
    const items = pitfalls.split(/\n### /).slice(1);
    expect(items.length).toBeGreaterThanOrEqual(16);
    for (const it of items) { expect(it).toContain("**怎么出事：**"); expect(it).toMatch(/\*\*(Q站 怎么防|你要做的)：\*\*/); }
    expect(guide).toContain("(pitfalls.md)");
  });
  test("README and the guide speak of the shop and what it does, not of an edition that lacks something", () => {
    const readme = readFileSync(join(root, "README.md"), "utf8");
    expect(readme.startsWith("# Q站 卡网\n")).toBe(true);
    for (const [f, text] of [["README.md", readme], ["docs/owner-guide.md", guide], ["docs/pitfalls.md", pitfalls]] as const) expect([f, text.includes("单店版")]).toEqual([f, false]);
    const what = readme.slice(readme.indexOf("## 都有什么"), readme.indexOf("## 装一家店"));
    expect(what).toContain("装好就是全部功能：不分档、不到期");
    // nothing in the list of features that only Q站's own servers could do
    for (const w of ["Telegram 订单提醒", "Telegram 管店", "全网比价", "每日行情", "同行动态", "拿货", "BBpay"]) expect([w, what.includes(w)]).toEqual([w, false]);
  });
  test("the admin links to it", () => {
    const web = join(import.meta.dir, "../../web/src");
    const src = readFileSync(join(web, "QzhanGuide.tsx"), "utf8");
    expect(src).toContain("`${QZHAN_SOURCE_URL}/blob/main/docs/owner-guide.md`");
    expect(src).toContain("#stripe-开通说明");
    for (const f of ["AdminShell.tsx", "admin/PayCardsPage.tsx"]) expect(readFileSync(join(web, f), "utf8")).not.toMatch(/href=\{(STRIPE_)?GUIDE_URL\}/);
    expect(readFileSync(join(root, "README.md"), "utf8")).toContain("(docs/owner-guide.md)");
  });
});
