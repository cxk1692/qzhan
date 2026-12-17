// 店铺资料 (后台重整第 6 步, 2026-11-02): a hosted shop counts its days in Beijing time unless the owner picks another zone;
// the shop's name can be saved before the company details are filled in (a field that is sent still has to be right).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => {
  s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "profile" });
  const plan = await s.call("adminPlanStatus", { apiKey: OWNER_KEY });
  expect((await s.call("adminAcceptAup", { apiKey: OWNER_KEY, version: plan.aupVersion })).ok).toBe(true);
}, 60_000);
afterAll(async () => { await s?.stop(); });
const setting = (k: string) => (s.db.query("SELECT value FROM settings WHERE key = ?").get(k) as { value: string } | null)?.value;

describe("店铺资料", () => {
  test("a hosted shop starts in Beijing time; the owner's own choice stays", async () => {
    expect(setting("site_timezone")).toBe("Asia/Shanghai");
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "site_timezone", value: "Asia/Singapore" })).ok).toBe(true);
    expect(setting("site_timezone")).toBe("Asia/Singapore");
    // an owner who picks London keeps London after the next start (the change to Beijing time happens once per shop)
    expect((await s.call("adminUpdateSetting", { apiKey: OWNER_KEY, key: "site_timezone", value: "Europe/London" })).ok).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), "profile-restart-"));
    s.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    copyFileSync(join(s.dir, "app.db"), join(dir, "app.db"));
    const again = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "profile" }, join(dir, "app.db"));
    try { expect((again.db.query("SELECT value FROM settings WHERE key = 'site_timezone'").get() as { value: string }).value).toBe("Europe/London"); }
    finally { await again.stop(); }
  }, 60_000);

  test("the shop's name alone can be saved; company fields left out stay as they are; a wrong e-mail is refused", async () => {
    const r = await s.call("adminSaveCompanyInfo", { apiKey: OWNER_KEY, site_name: "小卡铺", support_email: "help@shop.example" });
    expect(r).toMatchObject({ ok: true, reason: "saved" });
    expect([setting("site_name"), setting("support_email"), setting("company_legal_name") ?? ""]).toEqual(["小卡铺", "help@shop.example", ""]);
    const bad = await s.raw("adminSaveCompanyInfo", { apiKey: OWNER_KEY, site_name: "小卡铺", privacy_email: "not-an-email" });
    expect(bad.ok).toBe(false);
    expect(setting("privacy_email") ?? "").toBe("");
  });
});
