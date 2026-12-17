// 合规 (B 端清单第 6 步, 2026-10-31): in a hosted shop the owner accepts the 禁售清单 before changing anything;
// products the platform takes down stay down; products that hit the platform's word list wait for review and pass
// once approved; the footer links to the platform's report form.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { join } from "node:path";
import { blockedWordsIn } from "../src/core/platform";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const PEM = publicKey.export({ type: "spki", format: "pem" }).toString();
let issued = Date.now();
function signed(extra: Record<string, unknown>): string {
  const state = { shop: "s1", plan: "flagship", expiresAt: Date.now() + 30 * 86_400_000, suspended: false, released: [], addons: [], issuedAt: ++issued, ...extra };
  const body = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${body}.${edSign(null, Buffer.from(body), privateKey).toString("base64url")}`;
}

test("the word check ignores case, full-width letters and spaces", () => {
  expect(blockedWordsIn("ＶＰＮ 机场 节点", ["vpn", "机 场", "跑分"])).toEqual(["vpn", "机 场"]);
  expect(blockedWordsIn("ChatGPT Plus 月卡", ["vpn"])).toEqual([]);
});

describe("a hosted shop", () => {
  let s: TestServer;
  const push = (extra: Record<string, unknown> = {}) => s.call("planStatePush", { signed: signed(extra) });
  const sellable = (id: number) => (s.db.query("SELECT is_sellable v FROM specs WHERE id = ?").get(id) as { v: number }).v;
  const addSpec = (name: string) => Number(s.db.query("INSERT INTO specs (brand_id, name, description, price_yuan, inventory_mode, inventory_qty, is_sellable, sort_order) VALUES (0, ?, '', 10, 'unlimited', 0, 1, 1)").run(name).lastInsertRowid);
  const anyChange = () => s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "contact_intro", value: `x${Date.now()}` });
  beforeAll(async () => {
    s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "s1", SA_CONTROL_PUBLIC_KEY: PEM, SA_REPORT_URL: "https://ctl.example/report?shop=s1" });
    expect((await push()).ok).toBe(true);
  }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("禁售清单: changes wait for the owner's acceptance; reading does not; the acceptance is recorded", async () => {
    expect((await anyChange()).reason).toStartWith("aup_required");
    // someone without a key isn't told whether the owner has accepted
    const stranger = await s.call("adminUpdateSetting", { apiKey: "not-a-real-key", key: "contact_intro", value: "x" });
    expect(stranger.ok).toBe(false);
    expect(stranger.reason).toStartWith("forbidden");
    const st = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
    expect([st.aupAccepted, st.aupVersion, st.aupText.includes("洗钱、跑分")]).toEqual([false, "v0.4", true]);
    expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: "v0.1" })).reason).toStartWith("aup_outdated");
    // what opening a shop does still works (shopctl provision: the jobs key, the Turnstile keys)
    expect((await s.call("adminCreateKey", { apiKey: OWNER_KEY, name: "定时任务", scopes: ["orders:read"] })).ok).toBe(true);
    expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: "v0.4" })).ok).toBe(true);
    expect((await anyChange()).ok).toBe(true);
    expect(s.db.query("SELECT 1 FROM audit_log WHERE action = 'platform.aup_accepted'").get()).toBeTruthy();
  }, 60_000);

  test("v0.4: AI 反代 and 破甲 are on the list, the old 「合作伙伴」 slip in item 17 is gone, and an owner on an older version is asked again and told what changed", async () => {
    const st = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
    for (const w of ["反代接口", "破甲、破限", "不得当作通用 AI 接口使用或转售", "获取它的钥匙"]) expect(st.aupText).toContain(w);
    expect(st.aupText).toContain("（VPN、网络中转、「机场」等）");
    expect(st.aupChanged).toBe(""); // accepted this version
    const row = s.db.query("SELECT value FROM job_state WHERE key = 'aup_accepted'").get() as { value: string };
    s.db.query("UPDATE job_state SET value = ? WHERE key = 'aup_accepted'").run(JSON.stringify({ ...JSON.parse(row.value), version: "v0.3" }));
    expect((await anyChange()).reason).toStartWith("aup_required");
    const again = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
    expect(again.aupAccepted).toBe(false);
    expect(again.aupChanged).toContain("AI 反代");
    expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: "v0.4" })).ok).toBe(true);
    expect((await anyChange()).ok).toBe(true);
    expect((await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).aupChanged).toBe("");
  }, 60_000);

  test("a new version doesn't stop what runs by itself: a customer can still read the shop, and the state still arrives", async () => {
    const row = s.db.query("SELECT value FROM job_state WHERE key = 'aup_accepted'").get() as { value: string };
    s.db.query("UPDATE job_state SET value = ? WHERE key = 'aup_accepted'").run(JSON.stringify({ ...JSON.parse(row.value), version: "v0.3" }));
    expect((await s.call("getStorefront", {})).ok).not.toBe(false);
    expect((await push()).ok).toBe(true);
    expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: "v0.4" })).ok).toBe(true);
  }, 60_000);

  test("a product the platform takes down goes off the shelf and stays off after the owner lists it again", async () => {
    const id = addSpec("普通商品 A");
    expect((await push({ takedown: [id] })).ok).toBe(true);
    expect(sellable(id)).toBe(0);
    s.db.query("UPDATE specs SET is_sellable = 1 WHERE id = ?").run(id); // the owner lists it again
    await anyChange();
    expect(sellable(id)).toBe(0);
    expect(s.db.query("SELECT 1 FROM audit_log WHERE action = 'platform.spec_taken_down'").get()).toBeTruthy();
  }, 60_000);

  test("a product with a word from the list waits for review; approved, it can be listed", async () => {
    const id = addSpec("跑分 代收代付 服务");
    expect((await push({ blockedWords: ["跑分", "机场"] })).ok).toBe(true);
    expect(sellable(id)).toBe(0);
    let st = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
    expect(st.review).toEqual([{ specId: id, name: "跑分 代收代付 服务", words: ["跑分"] }]);
    // a clean product is not touched
    const clean = addSpec("ChatGPT Plus 月卡");
    await anyChange();
    expect(sellable(clean)).toBe(1);
    // the platform approves it; the owner lists it again and it stays
    expect((await push({ blockedWords: ["跑分", "机场"], approved: [id] })).ok).toBe(true);
    s.db.query("UPDATE specs SET is_sellable = 1 WHERE id = ?").run(id);
    await anyChange();
    expect(sellable(id)).toBe(1);
    st = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
    expect(st.review).toEqual([]);
  }, 60_000);

  test("the footer's report link comes with the page", async () => {
    await Bun.write(join(s.dir, "index.html"), "<!doctype html><html><head><title>AI基地</title></head><body>app</body></html>");
    expect(await (await fetch(`${s.url}/`)).text()).toContain('<meta name="report-url" content="https://ctl.example/report?shop=s1" />');
  });

  test("the 单店版 owner's own 禁售词 and 防代付 settings are not for a hosted shop: the 总控台 sets those", async () => {
    for (const [key, value] of [["shop_blocked_words", "x"], ["pay_ip_check", "0"]]) {
      expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key, value })).reason).toContain("托管店的这一项由 Q站 设置");
    }
  }, 60_000);
});

describe("aiqq.io (not hosted)", () => {
  let s: TestServer;
  beforeAll(async () => { s = await startServer(); }, 60_000);
  afterAll(async () => { await s?.stop(); });
  test("no 禁售清单 gate, nothing taken down", async () => {
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "contact_intro", value: "x" })).ok).toBe(true);
    expect((await s.call("adminPlanStatus", { apiKey: OWNER_KEY })).aupAccepted).toBe(true);
  }, 60_000);
});
