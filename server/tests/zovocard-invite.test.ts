// ZovoCard is the platform the GPT 自动代充 page offers first: its row carries the project author's invite link and says that small deposits are fine.
// 「默认」 is an offer and nothing more: the owner makes another platform the default, swaps or disconnects it whenever they like, and no product moves by it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";
import { GPT_DEFAULT_PLATFORM, GPT_PLATFORMS, ZOVOCARD_INVITE_CODE, ZOVOCARD_SIGNUP_URL, gptPlatformDef } from "../src/core/gpt_platforms";

const INVITE = "https://zovocard.com/register?invite=RSR37VBR";

test("the platform row carries the invite link, the code, 「支持小额充值」 and that no real order has proved it yet", () => {
  expect(ZOVOCARD_INVITE_CODE).toBe("RSR37VBR");
  expect(ZOVOCARD_SIGNUP_URL).toBe(INVITE);
  const p = gptPlatformDef("zovocard")!;
  expect(p).toMatchObject({ signup: INVITE, inviteCode: "RSR37VBR", site: "https://zovocard.com", tags: ["支持小额充值"], unproven: "新接入，未经真单验证", secretLabel: "" });
  expect(gptPlatformDef("orbitcard")!.unproven).toBe("");
  expect(p.howTo[0]).toContain("邀请码 RSR37VBR");
  expect(p.howTo.join("\n")).toContain("单笔最低 10 USDT");
  // what a new account still has to do before the test connection can pass
  for (const w of ["工单", "开一张卡", "IP 白名单"]) expect([w, p.howTo.join("\n").includes(w)]).toEqual([w, true]);
  expect(GPT_DEFAULT_PLATFORM).toBe("zovocard");
  expect(GPT_PLATFORMS.map((x) => x.key)).toEqual(["zovocard", "orbitcard"]);
});

test("README and the owner guide name it; whoever is given an invite code also reads whose it is and who gets the rebate", () => {
  const read = (p: string) => readFileSync(join(import.meta.dir, "../..", p), "utf8");
  expect(read("README.md")).toContain("默认接 ZovoCard（支持小额充值），也能接 OrbitCard，随时能切换、断开");
  const guide = read("docs/owner-guide.md");
  for (const w of ["**ZovoCard**（默认，支持小额充值）", "`RSR37VBR`", "`JZSCL6U8UE`", "本项目作者的邀请码", "会给作者一点返利", "用别人的邀请码、用已经有的账户也一样能接", "「新接入，未经真单验证」"]) expect([w, guide.includes(w)]).toEqual([w, true]);
  const page = read("web/src/GptAutoAdmin.tsx");
  for (const w of ["这是本项目作者的邀请码", "会给作者一点返利", "点它的「设为默认」就能改"]) expect([w, page.includes(w)]).toEqual([w, true]);
  expect(page).toMatch(/默认<\/span> : null\}\s*\{p\.unproven \? <span[^>]*>\{p\.unproven\}<\/span> : null\}/); // right beside 「默认」
});

describe("the GPT page of a self-hosted shop", () => {
  let s: TestServer;
  const call = (action: string, args: Record<string, unknown> = {}) => s.call(action, { apiKey: OWNER_KEY, ...args });
  const shown = async () => ((await call("adminGptAutoOverview")).platforms as any[]).map((p) => [p.key, p.isDefault]);
  const makeDefault = (value: string) => call("adminUpdateSetting", { key: "gpt_default_platform", value });
  beforeAll(async () => {
    // HTTPS_PROXY: a closed port, so connecting (which tries the real address) stays on this machine
    s = await startServer({ SA_HOSTED_SHOP: "1", SA_SELF_HOSTED: "1", SA_SHOP_ID: "self", PAY_RETURN_BASE: "https://shop.example", SA_ENCRYPTION_KEY: randomBytes(32).toString("base64"), HTTPS_PROXY: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9" });
  }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("ZovoCard first and marked as the default, with the invite link; nothing is connected or switched on by it", async () => {
    const o = await call("adminGptAutoOverview");
    expect(o.ok).toBe(true);
    expect(o.platforms.map((p: any) => [p.key, p.isDefault, p.connected])).toEqual([["zovocard", true, null], ["orbitcard", false, null]]);
    expect(o.platforms[0]).toMatchObject({ signup: INVITE, inviteCode: "RSR37VBR", tags: ["支持小额充值"], unproven: "新接入，未经真单验证" });
    expect(o.platforms[1]).toMatchObject({ tags: [], unproven: "" });
    expect(o.settings).toMatchObject({ gpt_auto_enabled: "0", gpt_default_platform: "" });
    expect(o.products.filter((p: any) => p.platform)).toEqual([]);
  });

  test("the owner makes another platform the default, and back; only a platform that exists", async () => {
    expect((await makeDefault("orbitcard")).ok).toBe(true);
    expect(await shown()).toEqual([["orbitcard", true], ["zovocard", false]]);
    const bad = await makeDefault("somewhere-else");
    expect(bad.ok).toBe(false);
    expect(bad.reason).toContain("没有这个代充平台");
    expect(await shown()).toEqual([["orbitcard", true], ["zovocard", false]]);
    expect((await makeDefault("")).ok).toBe(true); // empty = ours
    expect(await shown()).toEqual([["zovocard", true], ["orbitcard", false]]);
  });

  test("a product stays with the platform it was given, whichever is the default", async () => {
    // a shop that had OrbitCard before ZovoCard came: connected, one product on it
    for (const platform of ["orbitcard", "zovocard"]) expect((await call("adminGptAutoConnect", { platform, key: `${platform === "zovocard" ? "sk_" : ""}demo-test-key`, secret: "demo-test-secret" })).ok).toBe(true);
    const cat = (await call("adminListCategories")).categories[0];
    const brandId = (await call("adminUpsertBrand", { name: "ChatGPT", categoryId: cat.id })).brandId;
    const pay = (await call("adminListPaymentMethods")).methods[0].id, manual = (await call("adminListFulfillmentMethods")).methods[0].id;
    const { specId } = await call("adminSaveSpec", { spec: { brandId, name: "ChatGPT Plus 一个月", priceYuan: 150, inventoryMode: "unlimited", isSellable: 1 }, fulfillment: [], payments: [], paymentMethodIds: [pay], fulfillmentMethodIds: [manual], automationFlowIds: [] });
    // (the plans a good 「测试连接」 would have read; the real address can't be reached from here)
    s.db.query("UPDATE api_instances SET config_json = json_set(config_json, '$.gpt_test', json(?)) WHERE key = 'gpt-orbitcard'")
      .run(JSON.stringify({ ok: true, at: Date.now(), note: "", balanceUsd: "50.00", plans: [{ code: "gpt-plus", name: "ChatGPT Plus" }] }));
    expect(await call("adminGptAutoBindSpec", { specId, platform: "orbitcard", planCode: "gpt-plus" })).toEqual({ ok: true, reason: "bound" });
    const product = async () => (await call("adminGptAutoOverview")).products.find((p: any) => p.specId === specId);
    for (const v of ["", "zovocard", "orbitcard", ""]) {
      expect((await makeDefault(v)).ok).toBe(true);
      expect(await product()).toMatchObject({ platform: "orbitcard", planCode: "gpt-plus" });
    }
    // and the default can simply be taken out again: its key goes, the other platform and its product stay
    expect((await call("adminGptAutoDisconnect", { platform: "zovocard" })).ok).toBe(true);
    const o = await call("adminGptAutoOverview");
    expect(o.platforms.map((p: any) => [p.key, p.connected === null])).toEqual([["zovocard", true], ["orbitcard", false]]);
    expect(s.db.query("SELECT config_json c FROM api_instances WHERE key = 'gpt-zovocard'").get()).not.toMatchObject({ c: expect.stringContaining("api_key") });
    expect(await product()).toMatchObject({ platform: "orbitcard", planCode: "gpt-plus" });
  });
});
