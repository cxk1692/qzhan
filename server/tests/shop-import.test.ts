// 单店版搬家 (modules/shop_import.ts): the ZIP a hosted shop's 「导出全部数据」 makes goes into a new 单店版 shop in one go —
// products, 卡密 sealed again with this shop's key, orders, coupons, the settings an owner sets by hand — and nothing that moves money
// comes switched on. Only into a new shop, only the owner, a fresh code to write, never outside 单店版.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stepUpNeeded } from "../src/auth";
import { ACTION_CATEGORIES } from "../src/core/action_categories";
import { readZipFile, zipFiles } from "../src/zip";
import { readPack } from "../src/modules/shop_import";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

const SELF = { SA_HOSTED_SHOP: "1", SA_SELF_HOSTED: "1", SA_SHOP_ID: "self", PAY_RETURN_BASE: "https://shop.example" };
const n = (s: TestServer, sql: string) => (s.db.query(sql).get() as { n: number }).n;

describe("搬家 from a hosted shop's export", () => {
  let from: TestServer, to: TestServer, pack = "";
  beforeAll(async () => {
    // two shops, two different 卡密 keys: the export opens them with the old one, the import seals them with the new one
    [from, to] = await Promise.all([startServer({ VOUCHER_ENCRYPTION_KEY: "11".repeat(32) }), startServer({ ...SELF, VOUCHER_ENCRYPTION_KEY: "22".repeat(32) })]);
    expect((await from.call("adminImportVoucherCodes", { apiKey: OWNER_KEY, specId: 1, codes: [{ code: "MOVE-CODE-4411" }, { code: "MOVE-CODE-4412" }] })).ok).toBe(true);
    expect((await from.call("createOrder", { specId: 1, fulfillmentOptionId: 1, paymentOptionId: 1, email: uniqueEmail(), lookupPassword: "lookup-1234" })).ok).toBe(true);
    from.db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('site_name', '搬家测试店'), ('shop_template', 'show-white'), ('alipay_qr_url', '/payment-assets/qr.png'), ('production_domain', 'old.example'), ('turnstile_secret_key', 'TS-SECRET')");
    // pictures: one the export carries, one it can't (the file is gone)
    mkdirSync(join(from.dir, "logos"), { recursive: true });
    writeFileSync(join(from.dir, "logos", "cover-1-moved.png"), "PICTURE-BYTES");
    from.db.exec("UPDATE brands SET logo_url = '/logos/cover-1-moved.png', cover_url = '/logos/gone.png' WHERE id = 1");
    const r = await from.call("adminExportShopData", { apiKey: OWNER_KEY });
    expect(r.ok).toBe(true);
    pack = r.dataBase64;
  }, 120_000);
  afterAll(async () => { await Promise.all([from?.stop(), to?.stop()]); });

  test("looking first changes nothing and says what will come and what won't", async () => {
    const r = await to.call("adminImportShopPack", { apiKey: OWNER_KEY, fileBase64: pack, dryRun: true });
    expect([r.ok, r.reason]).toEqual([true, "ok"]);
    expect(r.plan.shop).toBe("搬家测试店");
    expect(r.plan.counts["商品"]).toBe(n(from, "SELECT COUNT(*) n FROM brands"));
    expect(r.plan.counts["卡密"]).toBe(n(from, "SELECT COUNT(*) n FROM voucher_codes"));
    expect(r.plan.counts["订单"]).toBe(1);
    expect(r.plan.counts["图片"]).toBe(1);
    expect(r.plan.warnings.join("\n")).toMatch(/收款方式都先关着[\s\S]*查单链接[\s\S]*有 1 张图片/);
    expect(n(to, "SELECT COUNT(*) n FROM brands")).toBe(0);
  }, 60_000);

  test("单店版 takes a bigger upload for 搬家 only; anything else stays at 10 MB", async () => {
    const zip = zipFiles([{ name: "全部数据.json", data: JSON.stringify({ shop: "大店", tables: {} }) }, { name: "图片/logos/big.png", data: randomBytes(11 * 1024 * 1024) }]);
    const args = { apiKey: OWNER_KEY, fileBase64: zip.toString("base64"), dryRun: true };
    const r = await to.call("adminImportShopPack", args);
    expect([r.ok, r.plan.counts["图片"]]).toEqual([true, 1]);
    expect((await to.raw("adminExportShopData", { apiKey: OWNER_KEY, padding: "x".repeat(11 * 1024 * 1024) })).status).toBe(413);
    expect((await from.raw("adminImportShopPack", args)).status).toBe(413); // not 单店版: the usual limit
  }, 60_000);

  test("moving brings the shop over with this shop's own key, nothing that moves money switched on", async () => {
    const r = await to.call("adminImportShopPack", { apiKey: OWNER_KEY, fileBase64: pack, dryRun: false });
    expect([r.ok, r.reason]).toEqual([true, "ok"]);
    for (const t of ["brands", "specs", "categories", "voucher_codes", "orders"]) expect(n(to, `SELECT COUNT(*) n FROM ${t}`)).toBe(n(from, `SELECT COUNT(*) n FROM ${t}`));
    const code = to.db.query("SELECT code, code_hash FROM voucher_codes WHERE code_hash = ?").get(createHash("sha256").update("MOVE-CODE-4411").digest("hex")) as { code: string } | null;
    expect(code).not.toBeNull();
    expect(code!.code.startsWith("enc:v1:")).toBe(true); // sealed again, with this shop's key
    const iv = Buffer.from(code!.code.slice(7), "base64");
    const key = await crypto.subtle.importKey("raw", Buffer.from("22".repeat(32), "hex"), { name: "AES-GCM" }, false, ["decrypt"]);
    expect(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv.subarray(0, 12) }, key, iv.subarray(12)))).toBe("MOVE-CODE-4411");
    expect(n(to, "SELECT COUNT(*) n FROM payment_methods WHERE is_active = 1")).toBe(0);
    const set = (k: string) => (to.db.query("SELECT value FROM settings WHERE key = ?").get(k) as { value: string } | null)?.value ?? null;
    expect([set("site_name"), set("shop_template")]).toEqual(["搬家测试店", "show-white"]);
    expect(set("alipay_qr_url")).not.toBe("/payment-assets/qr.png"); // receiving settings move money: set again by hand
    expect(set("production_domain")).not.toBe("old.example");
    expect(set("turnstile_secret_key")).not.toBe("TS-SECRET");
    const order = to.db.query("SELECT lookup_secret_hash h FROM orders").get() as { h: string };
    expect(order.h).toMatch(/^[0-9a-f]{48}$/); // an unknown value: the old lookup link can't open it here
    expect(readFileSync(join(to.dir, "logos", "cover-1-moved.png"), "utf8")).toBe("PICTURE-BYTES");
    expect(existsSync(join(to.dir, "logos", "gone.png"))).toBe(false);
    expect(n(to, "SELECT COUNT(*) n FROM audit_log WHERE action = 'shop.data_imported'")).toBe(1);
    // a second time: the shop isn't new any more
    const again = await to.call("adminImportShopPack", { apiKey: OWNER_KEY, fileBase64: pack, dryRun: false });
    expect([again.ok, again.reason.split(":")[0]]).toEqual([false, "shop_not_empty"]);
  }, 60_000);

  test("only in 单店版, only a Q站 export, a fresh code to write", async () => {
    const hosted = await from.call("adminImportShopPack", { apiKey: OWNER_KEY, fileBase64: pack, dryRun: true });
    expect(hosted.reason.split(":")[0]).toBe("self_hosted_only");
    expect(typeof readPack(Buffer.from("not a zip"))).toBe("string");
    expect(readPack(Buffer.from(JSON.stringify({ tables: { 商品: "x" } })))).toMatch(/^bad_pack/);
    expect(typeof readPack(Buffer.from(JSON.stringify({ shop: "s", tables: { 商品: [] } })))).toBe("object");
    // a picture name from the ZIP never leaves the upload folders, and only pictures come in (never a page or a script the shop would serve)
    const odd = readPack(zipFiles([{ name: "全部数据.json", data: '{"tables":{}}' }, { name: "图片/../app.db", data: "x" }, { name: "图片/logos/../../x.png", data: "x" }, { name: "图片/secret/x.png", data: "x" }, { name: "导出/图片/logos/ok.png", data: "x" }, { name: "图片/logos/page.html", data: "<script>" }, { name: "图片/content-assets/a.svg", data: "<svg/>" }, { name: "图片/logos/noext", data: "x" }]));
    expect(typeof odd === "object" ? [...odd.pictures.keys()] : odd).toEqual(["logos/ok.png"]);
    expect(stepUpNeeded("adminImportShopPack", { dryRun: true })).toBe(false);
    expect(stepUpNeeded("adminImportShopPack", { dryRun: false })).toBe(true);
    expect(stepUpNeeded("adminImportShopPack", {})).toBe(true);
    expect(ACTION_CATEGORIES.adminImportShopPack).toBe("owner_only");
  });
});

test("a ZIP made here reads back, also from inside a folder; a damaged one does not", () => {
  const zip = zipFiles([{ name: "说明.txt", data: "x" }, { name: "店/全部数据.json", data: '{"tables":{}}' }]);
  expect(readZipFile(zip, "说明.txt")?.toString()).toBe("x");
  expect(readZipFile(zip, "全部数据.json")?.toString()).toBe('{"tables":{}}');
  expect(readZipFile(zip, "没有.txt")).toBeNull();
  const bad = Buffer.from(zip);
  bad[40] = bad[40]! ^ 0xff; // inside the first file's packed bytes
  expect(readZipFile(bad, "说明.txt")).toBeNull();
});
