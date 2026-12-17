// 套餐开关 (B 端清单第 3 步, 2026-10-31): a hosted shop runs on a state our 总控台 signs (Ed25519). Features outside
// the plan answer plan_locked and their switches stay off; past paid-until the shop has 7 days' grace, then 30 days
// with no new orders and a read-only admin, then it is closed; suspended closes it at once. aiqq.io has no plan.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { join } from "node:path";
import type { Ctx } from "../src/space-sdk";
import { syncPlanState, currentPlan } from "../src/core/plan";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const PEM = publicKey.export({ type: "spki", format: "pem" }).toString();
const other = generateKeyPairSync("ed25519");
const DAY = 86_400_000;
const SHOP = "shop-a";
let issued = Date.now();
type St = { plan: string; expiresAt?: number; suspended?: boolean; released?: string[]; addons?: string[]; shop?: string; issuedAt?: number };
function signed(s: St, key = privateKey): string {
  const state = { shop: SHOP, expiresAt: Date.now() + 30 * DAY, suspended: false, released: [], addons: [], issuedAt: ++issued, ...s };
  const body = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${body}.${edSign(null, Buffer.from(body), key).toString("base64url")}`;
}
const ENV = { SA_HOSTED_SHOP: "1", SA_SHOP_ID: SHOP, SA_CONTROL_PUBLIC_KEY: PEM, PAY_RETURN_BASE: "https://shop.example" };

describe("a hosted shop's plan", () => {
  let s: TestServer;
  const apply = (text: string) => s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: text });
  const newAgent = (name: string) => s.call("adminUpsertAgent", { apiKey: OWNER_KEY, name, status: "approved" });
  const setSetting = (key: string, value: string) => s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key, value });
  beforeAll(async () => {
    s = await startServer(ENV);
    expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: (await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).aupVersion })).ok).toBe(true); // 合规: before any change
  }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("before any state arrives it runs as 基础版 (全局核对第 11 条; 轻量版 is not sold any more), logged once a day: 合作伙伴 and 抽奖 are locked", async () => {
    const st = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
    expect([st.hosted, st.hasState, st.plan, st.stage]).toEqual([true, false, "basic", "active"]);
    await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
    expect((s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'plan.state_missing'").get() as { n: number }).n).toBe(1);
    expect((await newAgent("合作伙伴一")).reason).toBe("plan_locked: 「合作模式」是专业版的功能，升级后可用");
    expect((await setSetting("lottery_enabled", "1")).reason).toBe("plan_locked: 「抽奖」是旗舰版的功能，升级后可用");
    expect((await s.call("getStorefront", {})).settings).toBeDefined(); // the storefront itself is open
  }, 60_000);

  test("BBpay (2026-11-20, 「基础版79也带免费bbpay」): in every plan from 基础版; the old 轻量版 only with the add-on", async () => {
    const pay = () => s.call("bbpayCreatePayment", { orderId: "SA-NOPE", email: "a@b.cd", lookupPassword: "x" });
    expect((await apply(signed({ plan: "lite" }))).reason).toBe("applied");
    expect((await pay()).reason).toBe("plan_locked: 「BBpay 收款」是基础版起的功能，低一些的套餐可以单独开通");
    expect((await apply(signed({ plan: "basic" }))).reason).toBe("applied");
    expect((await pay()).reason).toBe("order_not_found"); // past the plan: the order itself is looked at (11-04 to 11-20 基础版 paid ¥38/月 for it)
    expect((await apply(signed({ plan: "basic", addons: ["bbpay"] }))).reason).toBe("applied");
    expect((await pay()).reason).toBe("order_not_found"); // a shop that bought the add-on keeps it
    expect((await apply(signed({ plan: "pro" }))).reason).toBe("applied");
    expect((await pay()).reason).toBe("order_not_found");
    expect((await apply(signed({ plan: "lite", addons: ["bbpay"] }))).reason).toBe("applied");
    expect((await pay()).reason).toBe("order_not_found");
  });

  test("only a state signed with our key, for this shop, newer than the last one is taken", async () => {
    expect((await apply(signed({ plan: "pro" }, other.privateKey))).reason).toStartWith("bad_signature");
    expect((await apply(signed({ plan: "pro", shop: "shop-b" }))).reason).toStartWith("wrong_shop");
    expect((await apply("not-a-state")).reason).toStartWith("bad_format");
    const older = signed({ plan: "flagship" });
    expect((await apply(signed({ plan: "basic" }))).reason).toBe("applied");
    expect((await apply(older)).reason).toStartWith("stale_state");
    expect((await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).plan).toBe("basic");
    // an agent or AI key cannot paste one: owner only
    const helper = await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "helper", scopes: ["settings:write"] });
    expect((await s.call("adminApplyPlanState", { apiKey: helper.plainKey, signed: signed({ plan: "flagship" }) })).reason).toStartWith("owner_only");
  }, 60_000);

  test("基础版: coupons yes, partners and themes no; 专业版 opens partners and themes, not 旗舰版's", async () => {
    // past the plan gate, the coupon action only refuses the empty form
    const coupon = await s.raw("adminUpsertCoupon", { apiKey: OWNER_KEY });
    expect([coupon.status, JSON.stringify(await coupon.json())]).toEqual([400, expect.stringContaining("invalid_input")]);
    expect((await newAgent("合作伙伴一")).reason).toStartWith("plan_locked");
    expect((await setSetting("site_theme", "starry")).reason).toBe("plan_locked: 商城版的这套配色是专业版的功能，升级后可用");
    expect((await apply(signed({ plan: "pro" }))).reason).toBe("applied");
    expect((await newAgent("合作伙伴一")).ok).toBe(true);
    expect((await setSetting("agent_perm_enabled", "1")).ok).toBe(true);
    expect((await setSetting("site_theme", "starry")).reason).not.toStartWith("plan_locked");
    expect((await setSetting("gpt_auto_enabled", "1")).reason).toBe("plan_locked: 「GPT 自动代充」是旗舰版的功能，升级后可用");
    // AI 客服: 专业版、旗舰版自带 since 2026-12-05 (「专业版直接带 AI 客服」); the old add-on never opens it on 基础版
    expect((await setSetting("ai_support_enabled", "1")).ok).toBe(true);
    expect((await apply(signed({ plan: "basic", addons: ["ai_support"] }))).reason).toBe("applied");
    expect((await setSetting("ai_support_enabled", "1")).reason).toBe("plan_locked: 「AI 客服」是专业版的功能，升级后可用");
    expect((await apply(signed({ plan: "pro" }))).reason).toBe("applied");
    expect((await setSetting("ai_support_enabled", "1")).ok).toBe(true);
    // the short 基础版 above switched these off; put them back for the downgrade test below
    expect((await setSetting("agent_perm_enabled", "1")).ok).toBe(true);
    expect((await setSetting("site_theme", "starry")).ok).toBe(true);
  }, 60_000);

  test("USDT 自动收款 (2026-11-04): the owner accepts the disclaimer first; the acceptance is kept and logged", async () => {
    expect((await apply(signed({ plan: "pro" }))).reason).toBe("applied");
    expect((await setSetting("usdt_engine_enabled", "1")).reason).toStartWith("usdt_disclaimer_required");
    const d = await s.call("adminUsdtAutoDisclaimer", { apiKey: OWNER_KEY });
    expect(d).toMatchObject({ ok: true, needed: true, accepted: false, title: "USDT 自动收款免责说明" });
    expect(d.text).toContain("不可抗力");
    expect((await s.call("adminAcceptUsdtAutoDisclaimer", { apiKey: OWNER_KEY, version: "1999-01-01" })).reason).toStartWith("stale_version");
    expect((await s.call("adminAcceptUsdtAutoDisclaimer", { apiKey: OWNER_KEY, version: d.version })).ok).toBe(true);
    expect((await s.call("adminUsdtAutoDisclaimer", { apiKey: OWNER_KEY })).accepted).toBe(true);
    expect((await setSetting("usdt_engine_enabled", "1")).reason).not.toStartWith("usdt_disclaimer_required");
    expect(s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'usdt.auto_disclaimer_accepted'").get()).toEqual({ n: 1 });
    s.db.exec("UPDATE settings SET value = '0' WHERE key = 'usdt_engine_enabled'");
  }, 60_000);

  test("专业版 has up to 50 partners; 旗舰版 has no limit; editing a partner is never counted", async () => {
    const t = Date.now();
    for (let i = 0; i < 60; i++) s.db.query("INSERT INTO agents (name, contact, ref_code, status, created_at, link_enabled) VALUES (?, '', ?, 'approved', ?, 1)").run(`批量${i}`, String(7000 + i), t);
    expect((await newAgent("第六十一个")).reason).toBe("plan_limit: 专业版最多 50 个合作伙伴，升级旗舰版不限");
    const one = s.db.query("SELECT id FROM agents WHERE ref_code = '7000'").get() as { id: number };
    expect((await s.call("adminUpsertAgent", { apiKey: OWNER_KEY, id: one.id, name: "改名" })).ok).toBe(true);
    expect((await apply(signed({ plan: "flagship" }))).reason).toBe("applied");
    expect((await newAgent("第六十一个")).ok).toBe(true);
  }, 60_000);

  test("a downgrade turns off what the new plan does not have", async () => {
    expect((await setSetting("lottery_enabled", "1")).ok).toBe(true);
    expect((await setSetting("ai_support_enabled", "1")).ok).toBe(true); // 旗舰版 has AI 客服 without the add-on
    const r = await apply(signed({ plan: "basic" }));
    expect(r.ok).toBe(true);
    expect([...r.turnedOff].sort()).toEqual(["agent_perm_enabled", "ai_support_enabled", "lottery_enabled", "site_theme"]); // 基础版 has no AI 客服
    const v = (k: string) => (s.db.query("SELECT value FROM settings WHERE key = ?").get(k) as { value: string }).value;
    expect([v("lottery_enabled"), v("agent_perm_enabled"), v("site_theme")]).toEqual(["0", "0", "blackgold"]);
    expect(s.db.query("SELECT 1 FROM audit_log WHERE action = 'plan.state_applied'").get()).toBeTruthy();
  }, 60_000);

  test("paid-until: 7 days' grace as normal, then no new orders and a read-only admin, then closed; suspended closes at once", async () => {
    await Bun.write(join(s.dir, "index.html"), "<!doctype html><title>x</title>app");
    // grace
    expect((await apply(signed({ plan: "pro", expiresAt: Date.now() - DAY }))).reason).toBe("applied");
    expect((await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).stage).toBe("grace");
    expect((await setSetting("contact_intro", "宽限期")).ok).toBe(true);
    // frozen
    expect((await apply(signed({ plan: "pro", expiresAt: Date.now() - 8 * DAY }))).reason).toBe("applied");
    expect((await setSetting("contact_intro", "冻结")).reason).toBe("plan_expired: 套餐已到期，续费后恢复（现在只能查看）");
    expect((await s.call("createOrder", {})).reason).toBe("plan_expired: 套餐已到期，续费后恢复（现在只能查看）");
    expect((await s.call("getStorefront", {})).settings).toBeDefined();
    expect((await fetch(`${s.url}/`)).status).toBe(200);
    // closed
    expect((await apply(signed({ plan: "pro", expiresAt: Date.now() - 40 * DAY }))).reason).toBe("applied");
    expect((await s.call("getStorefront", {})).reason).toBe("shop_closed: 本店已停用");
    const page = await fetch(`${s.url}/`);
    expect([page.status, (await page.text()).includes("本店已暂停营业")]).toEqual([503, true]);
    expect((await fetch(`${s.url}/admin`)).status).toBe(200);
    expect((await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).stage).toBe("closed");
    // renewed: back to normal; then suspended by the platform
    expect((await apply(signed({ plan: "pro" }))).reason).toBe("applied");
    expect((await fetch(`${s.url}/`)).status).toBe(200);
    expect((await apply(signed({ plan: "pro", suspended: true }))).reason).toBe("applied");
    expect((await s.call("createOrder", {})).reason).toBe("shop_suspended: 本店已被平台停用");
    expect((await apply(signed({ plan: "pro" }))).reason).toBe("applied");
  }, 60_000);

  test("the jobs process fetches the state from the 总控台 and takes it; a bad answer changes nothing", async () => {
    const copy = join(process.env.TMPDIR || "/tmp", `aiqq-plan-${Date.now()}.db`);
    s.db.exec(`VACUUM INTO '${copy}'`);
    const db = new Database(copy);
    const d = drizzle(db);
    const ctx: Ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
    let answer = signed({ plan: "flagship" });
    const control = Bun.serve({ port: 0, fetch: (req) => new URL(req.url).pathname === `/plan-state/${SHOP}` ? new Response(answer) : new Response("no", { status: 404 }) });
    const saved = Object.fromEntries(Object.keys({ ...ENV, SA_CONTROL_URL: "" }).map((k) => [k, process.env[k]]));
    Object.assign(process.env, ENV, { SA_CONTROL_URL: `http://127.0.0.1:${control.port}` });
    try {
      expect((await syncPlanState(ctx)).status).toBe("ok");
      expect(currentPlan(ctx).plan).toBe("flagship");
      answer = "garbage";
      expect((await syncPlanState(ctx)).status).toBe("error");
      expect(currentPlan(ctx).plan).toBe("flagship");
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      control.stop(true);
      db.close();
    }
  }, 60_000);
});

describe("aiqq.io (not hosted)", () => {
  let s: TestServer;
  beforeAll(async () => { s = await startServer({ SA_SHOP_ID: SHOP, SA_CONTROL_PUBLIC_KEY: PEM }); }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("has no plan: a state is refused, nothing is locked", async () => {
    expect((await s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: signed({ plan: "lite", suspended: true }) })).reason).toStartWith("not_hosted");
    expect((await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).hosted).toBe(false);
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "lottery_enabled", value: "1" })).ok).toBe(true);
  }, 60_000);
});

describe("轻量版 (lite): a single page of up to 10 code products, paid by QR code or USDT", () => {
  let s: TestServer;
  const apply = (text: string) => s.call("adminApplyPlanState", { apiKey: OWNER_KEY, signed: text });
  const gate = async (action: string, args: Record<string, unknown>) => {
    const r = await s.raw(action, { apiKey: OWNER_KEY, ...args });
    const j = (await r.json()) as { data?: { reason?: string } };
    return j.data?.reason ?? `HTTP ${r.status}`;
  };
  const spec = (over: Record<string, unknown> = {}) => ({ spec: { brandId: 1, name: "卡密", inventoryMode: "pool", ...over }, fulfillment: [], payments: [{ name: "支付宝收款码", methodKey: "alipay" }] });
  beforeAll(async () => {
    s = await startServer(ENV);
    expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: (await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).aupVersion })).ok).toBe(true);
    expect((await apply(signed({ plan: "lite" }))).reason).toBe("applied");
  }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("codes only, the two payment kinds, 50 specs at most; no cart; the single page by default", async () => {
    expect(await gate("adminSaveSpec", spec({ inventoryMode: "unlimited" }))).toStartWith("plan_locked: 轻量版只卖卡密");
    expect(await gate("adminSaveSpec", { ...spec(), payments: [{ name: "官方支付宝", methodKey: "alipay_wap" }] })).toStartWith("plan_locked: 轻量版只能用收款码和 USDT");
    expect(await gate("adminSaveSpec", spec())).not.toStartWith("plan_"); // past the plan gate
    expect(await gate("adminSaveSpec", { ...spec(), payments: [{ name: "微信收款码", methodKey: "wechat" }] })).not.toStartWith("plan_"); // 2d: the WeChat code too
    // and the owner can upload the code (it used to count as the 合作模式 feature)
    expect(await gate("paymentUploadAlipayQr", { mime: "image/png", dataBase64: "", which: "wechat" })).not.toStartWith("plan_");
    const t = Date.now();
    const n = (s.db.query("SELECT COUNT(*) n FROM specs WHERE is_sourced = 0").get() as { n: number }).n;
    for (let i = n; i < 49; i++) s.db.query("INSERT INTO specs (brand_id, name, description, price_yuan, inventory_mode, inventory_qty, is_sellable, sort_order) VALUES (1, ?, '', 10, 'pool', 0, 1, 1)").run(`码${i}-${t}`);
    expect(await gate("adminSaveSpec", spec())).not.toStartWith("plan_"); // the 50th still goes
    s.db.query("INSERT INTO specs (brand_id, name, description, price_yuan, inventory_mode, inventory_qty, is_sellable, sort_order) VALUES (1, ?, '', 10, 'pool', 0, 1, 1)").run(`码49-${t}`);
    expect(await gate("adminSaveSpec", spec())).toBe("plan_limit: 轻量版最多 50 个商品规格，升级后不限");
    const unlimited = Number(s.db.query("INSERT INTO specs (brand_id, name, description, price_yuan, inventory_mode, inventory_qty, is_sellable, sort_order, is_sourced) VALUES (1, '旧的不限量', '', 10, 'unlimited', 0, 1, 1, 1)").run().lastInsertRowid);
    expect(await gate("createOrder", { specId: unlimited, paymentOptionId: 0 })).toStartWith("plan_locked: 轻量版只卖卡密");
    expect(await gate("createCart", {})).toBe("plan_locked: 「购物车」是专业版的功能，升级后可用");
    expect(await gate("adminUpdateSetting", { key: "shop_template", value: "" })).toBe("plan_locked: 商城版是专业版的功能，升级后可用");
    await Bun.write(join(s.dir, "index.html"), "<!doctype html><html><head><title>AI基地</title></head><body>app</body></html>");
    expect(await (await fetch(`${s.url}/`)).text()).toContain('<meta name="shop-template" content="lite-blue" />');
  }, 60_000);

  test("an order's payment is checked in the table the product really uses (收款方式库 or its own options)", async () => {
    const specId = Number(s.db.query("INSERT INTO specs (brand_id, name, description, price_yuan, inventory_mode, inventory_qty, is_sellable, sort_order, is_sourced) VALUES (1, '库里的收款', '', 10, 'pool', 0, 1, 1, 1)").run().lastInsertRowid);
    const method = (key: string) => Number(s.db.query("INSERT INTO payment_methods (name, method_key, description, config_json, bound_instance_key, is_active, sort_order) VALUES (?, ?, '', '{}', '', 1, 0)").run(key, key).lastInsertRowid);
    const wx = method("wechat"), wap = method("alipay_wap");
    // a payment_options row of another product with the same id must not decide it
    s.db.query("INSERT OR REPLACE INTO payment_options (id, spec_id, name, description, method_key, bound_instance_key, sort_order) VALUES (?, 1, '别的商品', '', 'xunhu', '', 0)").run(wx);
    s.db.query("INSERT INTO spec_payment_methods (spec_id, payment_method_id, sort_order) VALUES (?, ?, 0), (?, ?, 1)").run(specId, wx, specId, wap);
    expect(await gate("createOrder", { specId, paymentOptionId: wx })).not.toStartWith("plan_");
    expect(await gate("createOrder", { specId, paymentOptionId: wap })).toStartWith("plan_locked: 轻量版只能用收款码和 USDT");
  }, 60_000);

  test("upgraded to 基础版: the limits go, still the single page; 专业版 opens the full shop", async () => {
    expect((await apply(signed({ plan: "basic" }))).reason).toBe("applied");
    s.db.query("DELETE FROM specs WHERE id IN (SELECT id FROM specs WHERE is_sourced = 0 ORDER BY id DESC LIMIT 5)").run(); // the test above filled the shop up
    expect(await gate("adminSaveSpec", spec({ inventoryMode: "unlimited" }))).not.toStartWith("plan_");
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "shop_template", value: "" })).reason).toStartWith("plan_locked");
    expect((await apply(signed({ plan: "pro" }))).reason).toBe("applied");
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "shop_template", value: "" })).ok).toBe(true);
    expect(await (await fetch(`${s.url}/`)).text()).not.toContain("shop-template");
  }, 60_000);

  test("基础版 has 50 products at most: an old one can still be edited, goods from another shop count, 专业版 has no limit", async () => {
    expect((await apply(signed({ plan: "basic" }))).reason).toBe("applied");
    const count = () => (s.db.query("SELECT COUNT(*) n FROM specs WHERE is_sourced = 0").get() as { n: number }).n;
    const insert = s.db.query("INSERT INTO specs (brand_id, name, description, price_yuan, inventory_mode, inventory_qty, is_sellable, sort_order, is_sourced) VALUES (1, ?, '', 10, 'pool', 0, 1, 0, 0)");
    while (count() > 49) s.db.query("DELETE FROM specs WHERE id = (SELECT MAX(id) FROM specs WHERE is_sourced = 0)").run();
    for (let n = count(); n < 49; n++) insert.run(`填满 ${n}`);
    expect(await gate("adminSaveSpec", spec({ priceYuan: 10 }))).not.toStartWith("plan_");
    while (count() < 50) insert.run("填满");
    expect(await gate("adminSaveSpec", spec())).toBe("plan_limit: 基础版最多 50 个商品，升级专业版不限");
    const old = (s.db.query("SELECT id FROM specs WHERE is_sourced = 0 LIMIT 1").get() as { id: number }).id;
    expect(await gate("adminSaveSpec", spec({ id: old }))).not.toStartWith("plan_");
    expect(await gate("adminUpstreamImport", { instanceKey: "x", items: [{ specId: 1, priceYuan: 1 }] })).toBe("plan_limit: 基础版最多 50 个商品，升级专业版不限");
    s.db.query("DELETE FROM specs WHERE id = (SELECT MAX(id) FROM specs WHERE is_sourced = 0)").run();
    expect(await gate("adminUpstreamImport", { instanceKey: "x", items: [{ specId: 1, priceYuan: 1 }, { specId: 2, priceYuan: 1 }] })).toBe("plan_limit: 基础版最多 50 个商品，还能上架 1 个，升级专业版不限");
    expect(await gate("adminUpstreamImport", { instanceKey: "x", items: [{ specId: 1, priceYuan: 1 }] })).not.toStartWith("plan_");
    while (count() < 60) insert.run("填满");
    expect((await apply(signed({ plan: "pro" }))).reason).toBe("applied");
    expect(await gate("adminSaveSpec", spec())).not.toStartWith("plan_");
  }, 60_000);
});
