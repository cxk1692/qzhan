// 第 9 次核对 H (2026-11-09): since the shared sending domain every shop's Resend key can send from any address on it (Resend limits a key by
// domain only). An owner could put another shop's or the platform's address on the instance the 总控台 set up, or in 告警发件人, and send as
// them, and the complaints would be counted on the shop whose address it was. The platform's address is now fixed (the owner names it);
// a restore never brings an old platform key back; and every mail carries the shop's id as a Resend tag for the 总控台 to count by.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
const owner = (action: string, args: Record<string, unknown> = {}) => s.call(action, { apiKey: OWNER_KEY, ...args });
type Row = { id: number; key: string; name: string; mode: string; provider_type: string; config_json: string; from_name: string; from_address: string; daily_limit: number };
const row = () => s.db.query("SELECT id, key, name, mode, provider_type, config_json, from_name, from_address, daily_limit FROM email_instances WHERE key = 'email-platform'").get() as Row;
const cfg = () => JSON.parse(row().config_json) as Record<string, unknown>;
/** what the 「保存邮箱实例」 form sends: the boxes as they are, the key box empty unless typed */
const save = (patch: Record<string, unknown> = {}, typedKey = "") => {
  const r = row();
  return owner("adminUpsertEmailInstance", { id: r.id, key: r.key, name: r.name, mode: r.mode, providerType: r.provider_type, configJson: JSON.stringify({ apiProvider: "Resend", apiBaseUrl: "", ...(typedKey ? { resend_api_key: typedKey } : {}) }), fromName: r.from_name, fromAddress: r.from_address, envRef: "", dailyLimit: r.daily_limit, status: "draft", ...patch });
};
/** as the 总控台 leaves it (plan_actions setPlatformMail) */
const platformSetUp = () => s.db.query("UPDATE email_instances SET mode = 'live', provider_type = 'api', config_json = ?, from_address = 'xiaodian@qzhanxx.test' WHERE key = 'email-platform'").run(JSON.stringify({ apiProvider: "Resend", platform: true, resend_api_key: "re_platformkey" }));
const lastSnapshot = () => (s.db.query("SELECT id FROM config_snapshots WHERE entity_type = 'email_instance' ORDER BY id DESC LIMIT 1").get() as { id: number }).id;

beforeAll(async () => {
  s = await startServer({});
  s.db.query("INSERT INTO email_instances (key, name, mode, provider_type, config_json, from_name, from_address, env_ref, daily_limit, status, last_test_ok, created_at) VALUES ('email-platform', '主发信', 'live', 'api', '{}', '小店', '', '', 300, 'enabled', 1, ?)").run(Date.now());
  platformSetUp();
}, 60_000);
afterAll(async () => { await s?.stop(); });

describe("the platform's mail instance", () => {
  test("its address cannot be changed while it sends with the platform's key; its name can", async () => {
    const r = await save({ fromAddress: "demo@qzhanxx.test" });
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("platform_from_fixed");
    expect(r.reason).toContain("xiaodian@qzhanxx.test");
    expect(row().from_address).toBe("xiaodian@qzhanxx.test");
    // the same address in another case is the same address
    expect((await save({ fromAddress: "XiaoDian@qzhanxx.test", fromName: "小店官方" })).ok).toBe(true);
    expect(row().from_name).toBe("小店官方");
    // the form never sends 「platform」: the instance stays the platform's, with its key
    expect(cfg().platform).toBe(true);
    expect(cfg().resend_api_key_enc).toBeTruthy();
    // a form that sends platform: true on an instance of the owner's own does not make it one
    expect((await owner("adminUpsertEmailInstance", { name: "自己的", providerType: "api", configJson: JSON.stringify({ platform: true }), fromAddress: "a@own.example" })).ok).toBe(true);
    expect(JSON.parse((s.db.query("SELECT config_json c FROM email_instances WHERE name = '自己的'").get() as { c: string }).c).platform).toBeUndefined();
  });

  test("with a key of the owner's own it is the owner's: any address, and no longer the platform's", async () => {
    const before = lastSnapshot();
    expect((await save({ fromAddress: "boss@own.example" }, "re_ownerkey")).ok).toBe(true);
    expect(row().from_address).toBe("boss@own.example");
    expect(cfg().platform).toBeUndefined();
    // a restore of the platform's old set-up brings back neither its key nor its mark (the 总控台 sets them again)
    expect(lastSnapshot()).toBeGreaterThan(before);
    expect((await owner("adminRestoreSnapshot", { snapshotId: lastSnapshot() })).ok).toBe(true);
    expect(cfg().platform).toBeUndefined();
    expect(cfg().resend_api_key_enc).toBeUndefined();
  });

  test("a restore while the platform's mail is on keeps its key and address", async () => {
    // a set-up of the owner's (no key) with another shop's address, saved once so a snapshot of it exists
    expect((await save({ fromAddress: "demo@qzhanxx.test" })).ok).toBe(true);
    expect((await save({ fromName: "随便" })).ok).toBe(true);
    const snap = lastSnapshot();
    platformSetUp();
    expect((await owner("adminRestoreSnapshot", { snapshotId: snap })).ok).toBe(true);
    expect(row().from_address).toBe("xiaodian@qzhanxx.test");
    expect(cfg().platform).toBe(true);
    expect(cfg().resend_api_key).toBe("re_platformkey");
  });
});

describe("告警发件人 (alert_from)", () => {
  test("with the platform's mail: only the platform's address, under any name; empty is fine", async () => {
    const set = (value: string) => owner("adminUpdateSetting", { key: "alert_from", value });
    const r = await set("平台通知 <noreply@qzhanxx.test>");
    expect(r.ok).toBe(false);
    expect(r.reason).toStartWith("platform_from_fixed");
    expect((await set("demo@qzhanxx.test")).ok).toBe(false);
    expect((await set("小店提醒 <xiaodian@qzhanxx.test>")).ok).toBe(true);
    expect((await set("")).ok).toBe(true);
  });

  test("as sent: a value from before keeps its name and takes the platform's address", async () => {
    const { alertFromFor } = await import("../src/actions");
    const inst = { configJson: JSON.stringify({ platform: true }), fromAddress: "xiaodian@qzhanxx.test" };
    expect(alertFromFor("平台通知 <noreply@qzhanxx.test>", inst)).toBe("平台通知 <xiaodian@qzhanxx.test>");
    expect(alertFromFor("noreply@qzhanxx.test", inst)).toBe("");
    expect(alertFromFor("提醒 <xiaodian@qzhanxx.test>", inst)).toBe("提醒 <xiaodian@qzhanxx.test>");
    // the owner's own mail account: their own addresses
    expect(alertFromFor("提醒 <ops@own.example>", { configJson: "{}", fromAddress: "boss@own.example" })).toBe("提醒 <ops@own.example>");
  });
});

describe("the shop's id on every mail", () => {
  test("a Resend tag shop=<SA_SHOP_ID>; none for an id Resend would refuse, or none at all", async () => {
    const { shopMailTags } = await import("../src/actions");
    const was = process.env.SA_SHOP_ID;
    try {
      process.env.SA_SHOP_ID = "xiaodian";
      expect(shopMailTags()).toEqual([{ name: "shop", value: "xiaodian" }]);
      process.env.SA_SHOP_ID = "小店";
      expect(shopMailTags()).toEqual([]);
      delete process.env.SA_SHOP_ID;
      expect(shopMailTags()).toEqual([]);
    } finally {
      if (was === undefined) delete process.env.SA_SHOP_ID; else process.env.SA_SHOP_ID = was;
    }
  });
});

describe("a hosted shop", () => {
  let h: TestServer;
  const call = (action: string, args: Record<string, unknown> = {}) => h.call(action, { apiKey: OWNER_KEY, ...args });
  const inst = () => h.db.query("SELECT id, key, name, mode, provider_type, config_json, from_name, from_address, daily_limit FROM email_instances WHERE key = 'email-platform'").get() as Row;
  const hsave = (patch: Record<string, unknown> = {}, typedKey = "") => {
    const r = inst();
    return call("adminUpsertEmailInstance", { id: r.id, key: r.key, name: r.name, mode: r.mode, providerType: r.provider_type, configJson: JSON.stringify({ apiProvider: "Resend", ...(typedKey ? { resend_api_key: typedKey } : {}) }), fromName: r.from_name, fromAddress: r.from_address, envRef: "", dailyLimit: r.daily_limit, status: "draft", ...patch });
  };
  beforeAll(async () => {
    // a live shop as it is now: an owner saved the platform's instance in the form once, which dropped the mark and kept the key
    const first = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "xiaodian" });
    first.db.query("INSERT INTO email_instances (key, name, mode, provider_type, config_json, from_name, from_address, env_ref, daily_limit, status, last_test_ok, created_at) VALUES ('email-platform', '主发信', 'live', 'api', ?, '小店', 'xiaodian@qzhanxx.com', '', 300, 'enabled', 1, ?)").run(JSON.stringify({ apiProvider: "Resend", resend_api_key: "re_platformkey" }), Date.now());
    first.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const copy = join(mkdtempSync(join(tmpdir(), "aiqq-platform-mail-")), "app.db");
    copyFileSync(join(first.dir, "app.db"), copy);
    await first.stop();
    h = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "xiaodian" }, copy);
    expect((await call("adminAcceptAup", { version: (await call("adminPlanStatus")).aupVersion })).ok).toBe(true);
  }, 90_000);
  afterAll(async () => { await h?.stop(); });

  test("at start the instance holding a key and our address is the platform's again", () => {
    expect(JSON.parse(inst().config_json).platform).toBe(true);
  });

  test("nobody types an address on our domains: not on the platform's instance (even with a key of their own), not on a new one", async () => {
    const was = inst().config_json;
    expect((await hsave({ fromAddress: "demo@qzhanxx.com" })).reason).toStartWith("platform_from_fixed");
    expect((await hsave({ fromAddress: "demo@qzhanxx.com" }, "re_ownerkey")).reason).toStartWith("platform_from_fixed");
    expect((await hsave({ fromAddress: "noreply@maodie.qzhanxx.com" }, "re_ownerkey")).reason).toStartWith("platform_from_fixed");
    expect((await call("adminUpsertEmailInstance", { name: "冒充", providerType: "api", configJson: JSON.stringify({ resend_api_key: "re_ownerkey" }), fromAddress: "Support@AIQQ.io" })).reason).toStartWith("platform_from_fixed");
    expect(inst().from_address).toBe("xiaodian@qzhanxx.com");
    expect(inst().config_json).toBe(was); // the platform's key, untouched
    // the name is the owner's
    expect((await hsave({ fromName: "小店客服" })).ok).toBe(true);
  });

  test("告警发件人: no address on our domains but the shop's own", async () => {
    const set = (value: string) => call("adminUpdateSetting", { key: "alert_from", value });
    expect((await set("Q站 <noreply@aiqq.io>")).reason).toStartWith("platform_from_fixed");
    expect((await set("demo@qzhanxx.com")).reason).toStartWith("platform_from_fixed");
    expect((await set("小店提醒 <xiaodian@qzhanxx.com>")).ok).toBe(true);
  });

  test("a restore never brings back an older key or address", async () => {
    expect((await hsave({ fromName: "旧名字" })).ok).toBe(true);
    const snap = (h.db.query("SELECT id FROM config_snapshots WHERE entity_type = 'email_instance' ORDER BY id DESC LIMIT 1").get() as { id: number }).id;
    // the 总控台 hands over a new key (moved to the shared domain, say)
    h.db.query("UPDATE email_instances SET config_json = ? WHERE key = 'email-platform'").run(JSON.stringify({ apiProvider: "Resend", platform: true, resend_api_key: "re_newkey" }));
    expect((await call("adminRestoreSnapshot", { snapshotId: snap })).ok).toBe(true);
    expect(JSON.parse(inst().config_json).resend_api_key).toBe("re_newkey");
    expect(inst().from_address).toBe("xiaodian@qzhanxx.com");
  });
});
