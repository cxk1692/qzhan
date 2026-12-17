// 全局核对第 3 条 (2026-11-05): in a hosted shop the owner key from the set-up email opens everything without a password or a
// code. Once the owner has a password and an authenticator that key is replaced (the new one shown once); changing how the
// shop is paid (收款码、收款卡片) needs a fresh authenticator code in a browser session and always mails the owner.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { totpCode } from "../src/totp";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

let s: TestServer;
type Jar = { cookie: string };
const jar: Jar = { cookie: "" };
async function callC(action: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", ...(jar.cookie ? { cookie: `sa_session=${jar.cookie}` } : {}), "user-agent": "test-browser/1.0" }, body: JSON.stringify({ action, args }) });
  const m = /sa_session=([^;]*);/.exec(res.headers.get("set-cookie") || "");
  if (m) jar.cookie = m[1]!;
  return ((await res.json()) as any).data;
}
const fresh = (secret: string) => { s.db.query("UPDATE auth_credentials SET totp_last_step = 0").run(); return totpCode(secret); };
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex").toString("base64");

beforeAll(async () => {
  s = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "xing" });
  for (const [k, v] of [["alert_email", "owner@shop.example"], ["site_name", "小星商店"]]) s.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
}, 60_000);
afterAll(async () => { await s?.stop(); });

describe("the owner key and the receiving set-up (hosted shop)", () => {
  let secret = "";
  let newKey = "";
  test("password + authenticator done: the emailed key stops working, a new one is shown once", async () => {
    expect((await s.call("authSetOwnerPassword", { apiKey: OWNER_KEY, password: "owner-password-123" })).ok).toBe(true);
    const login = await callC("authLogin", { identity: "owner", login: "owner", password: "owner-password-123" });
    expect(login.setup).toBe("totp");
    secret = new URL(login.setupTotp.otpauthUrl).searchParams.get("secret")!;
    const ok = await callC("authConfirmTotp", { code: totpCode(secret) });
    expect(ok.ok).toBe(true);
    newKey = ok.newOwnerKey;
    expect(newKey).toMatch(/^sk-owner-[A-Za-z0-9_-]{20,}$/);
    expect((await s.call("adminLogin", { apiKey: OWNER_KEY })).ok).toBe(false); // the emailed one
    expect((await s.call("adminLogin", { apiKey: newKey })).ok).toBe(true);
    expect((s.db.query("SELECT COUNT(*) n FROM audit_log WHERE action = 'auth.owner_key_replaced_after_setup'").get() as any).n).toBe(1);
    // the new key still resets a lost authenticator (it is the way back in)
    expect((await s.call("authResetOwnerTotp", { apiKey: newKey, confirmKey: newKey })).ok).toBe(true);
    // binding again later does not replace the key again
    const again = await callC("authLogin", { identity: "owner", login: "owner", password: "owner-password-123" });
    secret = new URL(again.setupTotp.otpauthUrl).searchParams.get("secret")!;
    const ok2 = await callC("authConfirmTotp", { code: fresh(secret) });
    expect(ok2.ok).toBe(true);
    expect(ok2.newOwnerKey).toBeUndefined();
  });
  test("a new 收款码 from a browser session needs a fresh code, and the owner is mailed every time", async () => {
    const aup = (await s.call("adminPlanStatus", { apiKey: newKey })).aupVersion;
    expect((await s.call("adminAcceptAup", { apiKey: newKey, version: aup })).ok).toBe(true);
    s.db.query("UPDATE sessions SET totp_verified_at = ? WHERE revoked = 0").run(Date.now() - 11 * 60_000);
    const refused = await callC("paymentUploadAlipayQr", { mime: "image/png", dataBase64: PNG });
    expect(refused.reason).toMatch(/^step_up_required/);
    expect((await callC("authStepUp", { code: fresh(secret) })).ok).toBe(true);
    const up = await callC("paymentUploadAlipayQr", { mime: "image/png", dataBase64: PNG });
    expect(up.ok).toBe(true);
    const mail = s.db.query("SELECT recipient, subject FROM email_logs WHERE template_key = 'payment_changed' ORDER BY id DESC").get() as any;
    expect(mail.recipient).toBe("owner@shop.example");
    expect(mail.subject).toContain("收款方式刚被修改");
    expect(mail.subject).toBe("【小星商店】收款方式刚被修改"); // under the shop's own name
    // a 收款卡片 change too
    const n = (s.db.query("SELECT COUNT(*) n FROM email_logs WHERE template_key = 'payment_changed'").get() as any).n;
    const saved = await callC("adminPayCardSave", { kind: "qr_alipay", receiver: "张三" });
    if (saved.ok) expect((s.db.query("SELECT COUNT(*) n FROM email_logs WHERE template_key = 'payment_changed'").get() as any).n).toBe(n + 1);
    else expect(saved.reason).not.toMatch(/^step_up_required/);
  });
  test("第 6 次核对 D: the same receiving details changed in 设置, or an external service changed, mail the owner too", async () => {
    const count = () => (s.db.query("SELECT COUNT(*) n FROM email_logs WHERE template_key = 'payment_changed'").get() as any).n;
    expect((await callC("authStepUp", { code: fresh(secret) })).ok).toBe(true);
    let n = count();
    for (const [key, value] of [["alipay_receiver", "李四"], ["wechat_receiver", "王五"], ["alipay_payment_url", "https://qr.alipay.com/abc123"]] as const) {
      const r = await callC("adminUpdateSetting", { key, value });
      expect(r.ok).toBe(true);
      expect(count()).toBe(++n);
    }
    // the same value again: nothing changed, no mail
    expect((await callC("adminUpdateSetting", { key: "alipay_receiver", value: "李四" })).ok).toBe(true);
    expect(count()).toBe(n);
    const made = await callC("adminUpsertInstance", { name: "测试收款平台", type: "payment", mode: "real", baseUrl: "https://bbpay.uk", authType: "none", envRef: "", timeoutSec: 10, retryCount: 0, configJson: "{}", notes: "" });
    expect(made.ok).toBe(true);
    expect(count()).toBe(n + 1);
    const last = s.db.query("SELECT subject FROM email_logs WHERE template_key = 'payment_changed' ORDER BY id DESC").get() as any;
    expect(last.subject).toBe("【小星商店】收款方式刚被修改");
  });
});
