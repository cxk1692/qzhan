// 托管店 (B 端清单第 5 步「剥离 aiqq.io 自己的东西」, 2026-10-31): SA_HOSTED_SHOP=1 marks a shop we host for a
// customer. Its new database is emptied of aiqq.io's seeded data once; 开卡 / 卡片充值 do not exist there; owner
// (no mark) keeps everything.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";
import { ACTION_CATEGORIES } from "../src/core/action_categories";
import { HOSTED_AIQQ_ONLY_ACTIONS, HOSTED_OFF_ACTIONS } from "../src/core/hosted";

const HOSTED = { SA_HOSTED_SHOP: "1", PAY_RETURN_BASE: "https://shop.example" };
const PAGE = "<!doctype html><html><head><title>AI基地</title></head><body>app</body></html>";
const SCRATCH = () => join(process.env.TMPDIR || "/tmp", `aiqq-hosted-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
const count = (s: TestServer, t: string) => (s.db.query(`SELECT COUNT(*) n FROM "${t}"`).get() as { n: number }).n;
const setting = (s: TestServer, k: string) => (s.db.query("SELECT value FROM settings WHERE key = ?").get(k) as { value: string } | null)?.value;
const SEEDED = ["usdt_addresses", "contact_methods", "ai_faq", "articles", "specs", "brands", "coupons", "voucher_codes", "restock_providers", "card_registry", "card_platforms", "agents"];

// 2026-11-01 code check H: the off list is written by hand, so a new card action could be left on in hosted shops.
// Every action with card / recharge in its name is either off, or named here with the reason it stays.
const KEPT_IN_HOSTED_SHOPS: Record<string, string> = {
  adminUpstreamOpenRecharge: "拿货方给自己在上游的余额充值（U 转到上游自己的地址），不是卡片充值",
  wholesalerOpenRecharge: "批发商给自己的余额充值，不是卡片充值", wholesalerRechargeStatus: "同上", wholesalerGetRechargeInfo: "同上",
  wholesalerSubmitRechargeTx: "同上", adminRechargeWholesaler: "同上（店主给批发商加余额）",
  adminGptCardHealth: "GPT 自动代充的卡池（套餐功能，上游由店主自己填）", adminGptAutoRetireCard: "同上",
  adminPayCards: "收款方式的卡片（后台重整第 5 步），不是开卡", adminPayCardSave: "同上", adminPayCardSwitch: "同上",
};
test("every card / recharge action is off in a hosted shop or listed as kept on purpose; the off list names real actions", () => {
  const names = Object.keys(ACTION_CATEGORIES); // every action (tests/site-gate.test.ts keeps this list complete)
  const loose = names.filter((n) => /card|recharge/i.test(n) && !HOSTED_OFF_ACTIONS.has(n) && !(n in KEPT_IN_HOSTED_SHOPS));
  expect(loose).toEqual([]);
  expect([...HOSTED_OFF_ACTIONS].filter((n) => !(n in ACTION_CATEGORIES))).toEqual([]);
  expect([...HOSTED_AIQQ_ONLY_ACTIONS].filter((n) => !(n in ACTION_CATEGORIES))).toEqual([]); // code check 4 (K): real names only
  expect(Object.keys(KEPT_IN_HOSTED_SHOPS).filter((n) => !(n in ACTION_CATEGORIES))).toEqual([]);
});

describe("aiqq.io (no mark): nothing changes", () => {
  let s: TestServer;
  beforeAll(async () => { s = await startServer(); }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("its seeded data stays, the card actions answer, the page is served as it is", async () => {
    for (const t of ["usdt_addresses", "contact_methods", "legal_documents", "specs", "card_platforms"]) expect([t, count(s, t) > 0]).toEqual([t, true]);
    expect((s.db.query("SELECT COUNT(*) n FROM fulfillment_methods WHERE name IN ('演练办理方式', '开卡自付', '登录信息代付')").get() as { n: number }).n).toBe(3);
    // the seeded Alipay link stays here, and the owner may clear it (the admin page used to refuse an empty value)
    expect((await s.call("getPaymentInfo", { kind: "membership", methodKey: "alipay", payableYuan: 10 })).alipayUrl).toBe("https://www.alipay.com");
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "alipay_payment_url", value: "" })).ok).toBe(true);
    expect((await s.call("getPaymentInfo", { kind: "membership", methodKey: "alipay", payableYuan: 10 })).alipayUrl).toBe("");
    expect(setting(s, "usdt_address")).not.toBe("");
    const r = await s.call("listCards", { holderName: "李小明", idNumber: "x" });
    expect(Array.isArray(r.cards)).toBe(true);
    expect((await s.call("adminCardCenterOverview", { apiKey: OWNER_KEY })).reason ?? "").not.toStartWith("feature_off");
    await Bun.write(join(s.dir, "index.html"), PAGE);
    expect(await (await fetch(`${s.url}/`)).text()).toBe(PAGE);
  }, 60_000);
});

describe("a new hosted shop", () => {
  let s: TestServer;
  beforeAll(async () => {
    s = await startServer(HOSTED);
    expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: (await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).aupVersion })).ok).toBe(true); // 合规: before any change
  }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("its first start empties aiqq.io's data: our USDT address, contacts, products, legal texts, FAQ, upstream, demo cards", () => {
    for (const t of SEEDED) expect([t, count(s, t)]).toEqual([t, 0]);
    for (const k of ["usdt_address", "alipay_receiver", "contact_email", "production_domain", "deployment_domain", "company_legal_name", "support_email", "privacy_email"]) expect([k, setting(s, k) ?? ""]).toEqual([k, ""]);
    expect(setting(s, "tech_provider_name")).toBe("Q站"); // never our company
    expect(count(s, "payment_methods")).toBeGreaterThan(0); // the neutral payment types stay (the drill one goes)
    expect((s.db.query("SELECT COUNT(*) n FROM payment_methods WHERE name LIKE '%演练%'").get() as { n: number }).n).toBe(0);
    // aiqq.io's own delivery methods go too (2026-11-02: the demo shop still offered 开卡自付)
    expect((s.db.query("SELECT COUNT(*) n FROM fulfillment_methods WHERE name IN ('演练办理方式', '开卡自付', '登录信息代付')").get() as { n: number }).n).toBe(0);
    expect((s.db.query("SELECT COUNT(*) n FROM email_instances WHERE from_address LIKE '%stargpt.org'").get() as { n: number }).n).toBe(0);
    expect(s.db.query("SELECT 1 FROM job_state WHERE key = 'hosted_shop_initialized_at'").get()).toBeTruthy();
    expect(s.db.query("SELECT 1 FROM audit_log WHERE action = 'hosted.initialized'").get()).toBeTruthy();
  });

  test("aiqq.io's legal texts are replaced by the templates, filled in from 店铺资料 when shown", async () => {
    const docs = s.db.query("SELECT doc_type, version, change_note, body_zh_md || body_en_md AS body FROM legal_documents ORDER BY doc_type").all() as { doc_type: string; version: number; change_note: string; body: string }[];
    expect(docs.map((d) => [d.doc_type, d.version])).toEqual([["agent", 1], ["privacy", 1], ["referral", 1], ["refund", 1], ["terms", 1]]);
    expect(docs.every((d) => d.change_note.startsWith("Q站模板") && !d.body.includes("aiqq.io") && !d.body.includes("Wyoming"))).toBe(true);
    // the append-only guard is back
    expect(() => s.db.exec("DELETE FROM legal_documents")).toThrow("append-only");
    // nothing filled in yet: the page says so; once the company card is saved, the page shows it
    let t = await s.call("getLegalDocument", { doc: "terms" });
    expect(t.bodyZh).toContain("经营者：（未填写）");
    expect(t.bodyZh).toContain("本站使用 Q站 提供的建站系统");
    expect(`${t.bodyZh}${t.bodyEn}`).not.toContain("STARRY AI AGENT LLC");
    s.db.exec("DELETE FROM settings WHERE key IN ('company_legal_name', 'company_address')");
    const ov = (await s.call("adminLegalOverview", { apiKey: OWNER_KEY })).company;
    expect([ov.company_legal_name, ov.company_address]).toEqual(["", ""]);
    s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('company_legal_name', '小店科技有限公司'), ('support_email', 'help@shop.example')");
    t = await s.call("getLegalDocument", { doc: "terms" });
    expect([t.bodyZh.includes("经营者：小店科技有限公司"), t.bodyEn.includes("Operator: 小店科技有限公司"), t.bodyZh.includes("{{")]).toEqual([true, true, false]);
    expect(t.bodyZh).toContain("help@shop.example");
    expect(t.bodyZh).toContain("shop.example"); // {{site}}: the shop's own address
    const v = (await s.call("getLegalVersions", {})).versions;
    expect([v.terms, v.privacy, v.refund]).toEqual([1, 1, 1]); // the checkout box has documents to agree to
  }, 60_000);

  test("the 支付宝 收款码 page links to Alipay only when the owner typed a link (no alipay.com fallback)", async () => {
    const info = await s.call("getPaymentInfo", { kind: "membership", methodKey: "alipay", payableYuan: 10 });
    expect(info.alipayUrl).toBe("");
  });

  test("开卡 and 卡片充值 do not exist: customer and admin actions answer feature_off; the shop itself works", async () => {
    for (const [action, args] of [
      ["listCards", { holderName: "李小明", idNumber: "x" }],
      ["viewCard", { holderName: "李小明", idNumber: "x", last4: "4242" }],
      ["applyForCard", {}],
      ["rechargeCard", {}],
      ["adminCardCenterOverview", { apiKey: OWNER_KEY }],
      ["adminUpsertCardPlatform", { apiKey: OWNER_KEY }],
    ] as const) {
      expect([action, (await s.call(action, args)).reason]).toEqual([action, "feature_off: 本店没有开卡和卡片充值"]);
    }
    const st = await s.call("getStorefront", {});
    expect(st.settings.tech_provider_name).toBe("Q站");
    // a shop opened before 2026-11-04 still holds our company in the setting: its documents say Q站 all the same
    s.db.exec("UPDATE settings SET value = 'STARRY AI AGENT LLC' WHERE key = 'tech_provider_name'");
    expect((await s.call("getLegalDocument", { doc: "privacy" })).bodyZh).not.toContain("STARRY AI AGENT LLC");
    s.db.exec("UPDATE settings SET value = 'Q站' WHERE key = 'tech_provider_name'");
  }, 60_000);

  test("code check 4 (K): aiqq.io's own pages (上线和自检、自动任务、故障演练、旧版 GPT、合作伙伴自有收款) are refused on the server too", async () => {
    for (const action of ["adminGetDeployment", "adminPurgeDemoData", "adminListJobs", "adminRunJobNow", "adminListDrills", "adminRunDrills", "adminListGptSubscriptions", "adminRetryGptSubscription", "adminScOverview", "adminScFreeze", "agentScOverview"]) {
      const r = await (await s.raw(action, { apiKey: OWNER_KEY })).json() as { data?: { reason?: string }; error?: string };
      expect([action, r.data?.reason ?? r.error]).toEqual([action, "aiqq_only: 这是平台自己用的功能，本店没有"]);
    }
    expect((await s.call("adminGptAutoOverview", { apiKey: OWNER_KEY })).reason ?? "").not.toStartWith("aiqq_only"); // GPT 自动代充 is a plan feature, not these
  }, 60_000);

  test("the page carries the hosted mark (the app hides 虚拟卡 and 开卡充值)", async () => {
    await Bun.write(join(s.dir, "index.html"), PAGE);
    const html = await (await fetch(`${s.url}/`)).text();
    expect(html).toContain('<meta name="hosted-shop" content="1" />');
    expect(html).not.toContain("site-name"); // no name set yet
  });

  test("添加到桌面: the shop's own manifest (name, icon, colour) and the iPhone tags", async () => {
    s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('site_name', '小店 Shop'), ('site_logo_url', '/logos/x.png'), ('shop_template', 'lite-orange')");
    const m = await (await fetch(`${s.url}/manifest.webmanifest`)).json() as Record<string, unknown>;
    expect(m).toMatchObject({ name: "小店 Shop", short_name: "小店 Shop", start_url: "/", display: "standalone", theme_color: "#f26b1d", icons: [{ src: "/logos/x.png", type: "image/png" }] });
    await Bun.write(join(s.dir, "index.html"), PAGE);
    const html = await (await fetch(`${s.url}/`)).text();
    for (const tag of ['<link rel="manifest" href="/manifest.webmanifest" />', '<meta name="apple-mobile-web-app-capable" content="yes" />', '<link rel="apple-touch-icon" href="/logos/x.png" />', '<meta name="apple-mobile-web-app-title" content="小店 Shop" />']) expect(html).toContain(tag);
    s.db.exec("DELETE FROM settings WHERE key IN ('site_name', 'site_logo_url', 'shop_template')");
  });

  test("owner alerts never fall back to the operator's address; the owner's own address gets them", async () => {
    await s.call("adminSendAlert", { apiKey: OWNER_KEY, kind: "hosted_test", subject: "【AI基地】测试", text: "x" });
    expect(count(s, "email_logs")).toBeGreaterThan(0);
    expect((s.db.query("SELECT COUNT(*) n FROM email_logs WHERE recipient LIKE 'owner@%'").get() as { n: number }).n).toBe(0);
    expect((s.db.query("SELECT error FROM email_logs ORDER BY id DESC").get() as { error: string }).error).toStartWith("no_alert_email");
    s.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('alert_email', 'boss@shop.example')");
    await s.call("adminSendAlert", { apiKey: OWNER_KEY, kind: "hosted_test2", subject: "【AI基地】测试", text: "x" });
    expect((s.db.query("SELECT recipient FROM email_logs ORDER BY id DESC").get() as { recipient: string }).recipient).toBe("boss@shop.example");
  }, 60_000);

  test("it runs once: what the owner adds afterwards survives a restart", async () => {
    s.db.query("INSERT INTO contact_methods (name, content, link, is_enabled, sort_order) VALUES ('店主微信', 'boss', '', 1, 0)").run();
    const copy = SCRATCH();
    s.db.exec(`VACUUM INTO '${copy}'`);
    const again = await startServer(HOSTED, copy);
    try {
      expect((again.db.query("SELECT name FROM contact_methods").all() as { name: string }[]).map((r) => r.name)).toEqual(["店主微信"]);
      expect((again.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'hosted.initialized'").get() as { n: number }).n).toBe(1);
    } finally {
      await again.stop();
    }
  }, 60_000);
});

describe("SA_HOSTED_SHOP=1 on a database that is not new", () => {
  test("nothing is emptied (a misplaced mark must not wipe aiqq.io), and the owner is told", async () => {
    const plain = await startServer();
    plain.db.query("INSERT INTO orders (id, email, lookup_secret_hash, spec_id, brand_name, spec_name, fulfillment_name, fulfillment_option_id, payment_name, payment_method, base_yuan, payable_yuan, status, created_at, updated_at) VALUES ('SA-HOSTED-1', 'a@b.c', 'x', 1, 'b', 's', 'f', 1, 'p', 'alipay', 1, 1, '已提交', 0, 0)").run();
    const copy = SCRATCH();
    plain.db.exec(`VACUUM INTO '${copy}'`);
    await plain.stop();
    const s = await startServer(HOSTED, copy);
    try {
      expect(count(s, "usdt_addresses")).toBeGreaterThan(0);
      expect(count(s, "specs")).toBeGreaterThan(0);
      expect(s.db.query("SELECT 1 FROM job_state WHERE key = 'hosted_shop_initialized_at'").get()).toBeNull();
      expect(s.db.query("SELECT 1 FROM alert_throttle WHERE kind = 'hosted_init_refused'").get() ?? s.db.query("SELECT 1 FROM email_logs WHERE subject LIKE '%托管店初始化没有执行%'").get()).toBeTruthy();
    } finally {
      await s.stop();
    }
  }, 90_000);
});
